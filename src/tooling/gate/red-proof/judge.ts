import type { Alteration, AlterationVerdict, TestRun, TestRunner } from "./types";

const TESTS_PER_RUN = 8;

const LEAST_DEADLINE_MS = 5_000;

const DEADLINE_FACTOR = 5;

function splitRuns(tests: readonly string[]): string[][] {
  const rest = tests.slice(1);
  const chunks = Array.from({ length: Math.ceil(rest.length / TESTS_PER_RUN) }, (_, at) =>
    rest.slice(at * TESTS_PER_RUN, (at + 1) * TESTS_PER_RUN),
  );
  return [tests.slice(0, 1), ...chunks];
}

/** Judges each alteration by `run`, against what the same tests do with nothing altered, `workers` at a time until `signal` aborts. @internal */
export async function judgeAlterations(
  run: TestRunner,
  asked: readonly { alteration: Alteration; tests: readonly string[] }[],
  options: { workers: number; signal: AbortSignal },
): Promise<AlterationVerdict[]> {
  const baselines = new Map<string, Promise<TestRun>>();
  const baselineOf = (tests: readonly string[]): Promise<TestRun> => {
    const key = tests.join("\n");
    const known = baselines.get(key) ?? run(tests);
    baselines.set(key, known);
    return known;
  };

  const judge = async (alteration: Alteration, chunk: readonly string[]): Promise<"caught" | "unproved" | "survived" | "broken"> => {
    const baseline = await baselineOf(chunk);
    const passing = chunk.filter((test) => baseline.outcomes.get(test) === "passed");
    if (passing.length === 0) return "broken";
    const altered = await run(passing, alteration, Math.max(LEAST_DEADLINE_MS, baseline.ms * DEADLINE_FACTOR));
    const outcomes = passing.map((test) => altered.outcomes.get(test));
    if (altered.timedOut || outcomes.includes("failed")) return "caught";
    return outcomes.every((outcome) => outcome === "passed") ? "survived" : "unproved";
  };

  const verdicts = asked.map((): AlterationVerdict => "unreached");
  // Every alteration meets its nearest test before any meets the rest, so one that nothing notices holds back no other.
  const queue = asked.map(({ alteration, tests }, index) => ({ index, alteration, chunks: splitRuns(tests), survived: false }));
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { index, alteration, chunks } = next;
      const [chunk = [], ...rest] = chunks;
      const verdict = await judge(alteration, chunk);
      // A run cut short reports whatever its killed tests left.
      if (options.signal.aborted) return;
      const survived = next.survived || verdict === "survived";
      if (verdict === "caught" || verdict === "unproved") verdicts[index] = verdict;
      else if (rest.length > 0) queue.push({ index, alteration, chunks: rest, survived });
      else verdicts[index] = survived ? "survived" : "broken";
    }
  };
  await Promise.all(Array.from({ length: options.workers }, work));
  return verdicts;
}
