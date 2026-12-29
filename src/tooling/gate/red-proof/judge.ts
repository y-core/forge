import type { Alteration, AlterationVerdict, TestRun, TestRunner } from "./types";

const TESTS_PER_RUN = 8;

const LEAST_DEADLINE_MS = 5_000;

const DEADLINE_FACTOR = 5;

/** The longest the tests may run with nothing altered. @internal */
export const BASELINE_DEADLINE_MS = 300_000;

function splitRuns(tests: readonly string[]): string[][] {
  const rest = tests.slice(1);
  const chunks = Array.from({ length: Math.ceil(rest.length / TESTS_PER_RUN) }, (_, at) =>
    rest.slice(at * TESTS_PER_RUN, (at + 1) * TESTS_PER_RUN),
  );
  return [tests.slice(0, 1), ...chunks];
}

/** Judges each alteration by `run`, against what the same tests do with nothing altered, `workers` at a time until `signal` aborts. @internal */
export async function judgeAlterations<T extends { alteration: Alteration; tests: readonly string[] }>(
  run: TestRunner,
  asked: readonly T[],
  options: { workers: number; signal: AbortSignal; onVerdict: (entry: T, verdict: AlterationVerdict, timedOut: boolean) => void },
): Promise<void> {
  const baselines = new Map<string, Promise<TestRun>>();
  const baselineOf = (tests: readonly string[]): Promise<TestRun> => {
    const key = tests.join("\n");
    const known = baselines.get(key) ?? run(tests, undefined, BASELINE_DEADLINE_MS);
    baselines.set(key, known);
    return known;
  };

  const judge = async (alteration: Alteration, chunk: readonly string[]): Promise<"caught" | "timed-out" | "unproved" | "survived" | "broken"> => {
    const baseline = await baselineOf(chunk);
    const passing = chunk.filter((test) => baseline.outcomes.get(test) === "passed");
    if (baseline.timedOut || passing.length === 0) return "broken";
    const altered = await run(passing, alteration, Math.max(LEAST_DEADLINE_MS, baseline.ms * DEADLINE_FACTOR));
    const outcomes = passing.map((test) => altered.outcomes.get(test));
    if (altered.timedOut) return "timed-out";
    if (outcomes.includes("failed")) return "caught";
    return outcomes.every((outcome) => outcome === "passed") ? "survived" : "unproved";
  };

  // Every alteration meets its nearest test before any meets the rest, so one that nothing notices holds back no other.
  const queue = asked.map((entry) => ({ entry, chunks: splitRuns(entry.tests), survived: false }));
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { entry, chunks } = next;
      const [chunk = [], ...rest] = chunks;
      const verdict = await judge(entry.alteration, chunk);
      // A run cut short reports whatever its killed tests left.
      if (options.signal.aborted) return;
      const survived = next.survived || verdict === "survived";
      if (verdict === "timed-out") options.onVerdict(entry, "caught", true);
      else if (verdict === "caught" || verdict === "unproved") options.onVerdict(entry, verdict, false);
      else if (rest.length > 0) queue.push({ entry, chunks: rest, survived });
      else options.onVerdict(entry, survived ? "survived" : "broken", false);
    }
  };
  await Promise.all(Array.from({ length: options.workers }, work));
}
