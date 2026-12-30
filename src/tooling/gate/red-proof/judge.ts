import type { Alteration, AlterationVerdict, NoticingTest, TestRun, TestRunner } from "./types";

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

/** Judges each alteration by `run`, against what the same tests do with nothing altered, `workers` at a time until `signal` aborts; its `hint` runs alone first, and settles it only by failing. @internal */
export async function judgeAlterations<T extends { alteration: Alteration; tests: readonly string[]; hint?: NoticingTest }>(
  run: TestRunner,
  asked: readonly T[],
  options: { workers: number; signal: AbortSignal; onVerdict: (entry: T, verdict: AlterationVerdict, by?: NoticingTest) => void },
): Promise<void> {
  const baselines = new Map<string, Promise<TestRun>>();
  const baselineOf = (tests: readonly string[], name?: string): Promise<TestRun> => {
    const key = JSON.stringify([name, ...tests]);
    const known = baselines.get(key) ?? run(tests, undefined, BASELINE_DEADLINE_MS, name);
    baselines.set(key, known);
    return known;
  };

  const judge = async (
    alteration: Alteration,
    chunk: readonly string[],
    name?: string,
  ): Promise<{ said: "caught" | "timed-out" | "unproved" | "survived" | "broken"; by?: NoticingTest | undefined }> => {
    const baseline = await baselineOf(chunk, name);
    const passing = chunk.filter((test) => baseline.outcomes.get(test) === "passed");
    if (baseline.timedOut || passing.length === 0) return { said: "broken" };
    const altered = await run(passing, alteration, Math.max(LEAST_DEADLINE_MS, baseline.ms * DEADLINE_FACTOR), name);
    const outcomes = passing.map((test) => altered.outcomes.get(test));
    if (altered.timedOut) return { said: "timed-out" };
    if (outcomes.includes("failed")) return { said: "caught", by: altered.failed };
    return { said: outcomes.every((outcome) => outcome === "passed") ? "survived" : "unproved" };
  };

  // Every alteration meets its nearest test before any meets the rest, so one that nothing notices holds back no other.
  const queue = asked.map((entry) => ({ entry, chunks: splitRuns(entry.tests), hint: entry.hint, survived: false }));
  const work = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const { entry, chunks, hint } = next;
      const hinted = hint && (await judge(entry.alteration, [hint.test], hint.name));
      // A run cut short reports whatever its killed tests left.
      if (options.signal.aborted) return;
      if (hinted?.said === "caught") {
        options.onVerdict(entry, "caught", hinted.by);
        continue;
      }
      const [chunk = [], ...rest] = chunks;
      const { said, by } = await judge(entry.alteration, chunk);
      if (options.signal.aborted) return;
      const survived = next.survived || said === "survived";
      if (said === "caught" || said === "timed-out") options.onVerdict(entry, "caught", by);
      else if (said === "unproved") options.onVerdict(entry, said);
      else if (rest.length > 0) queue.push({ entry, chunks: rest, hint: undefined, survived });
      else options.onVerdict(entry, survived ? "survived" : "broken");
    }
  };
  await Promise.all(Array.from({ length: options.workers }, work));
}
