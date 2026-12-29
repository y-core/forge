import { describe, expect, it } from "bun:test";

import { judgeAlterations } from "./judge";
import { alterationOf, GUARD } from "./red-proof.fixture";
import type { AlterationVerdict, TestFileOutcome, TestRunner } from "./types";

describe("judgeAlterations()", () => {
  const alteration = alterationOf("guard.ts", GUARD, "n < 0");
  type Outcomes = Partial<Record<string, TestFileOutcome>>;
  type Run = { tests: readonly string[]; altered: boolean; deadlineMs: number | undefined };

  async function judged(
    asked: readonly string[][],
    altered: Outcomes,
    options: { baseline?: Outcomes; timedOut?: boolean; baselineMs?: number; workers?: number; abortAt?: number } = {},
  ): Promise<{ verdicts: AlterationVerdict[]; runs: Run[] }> {
    const runs: Run[] = [];
    const stop = new AbortController();
    const run: TestRunner = async (tests, change, deadlineMs) => {
      runs.push({ tests, altered: change !== undefined, deadlineMs });
      if (runs.length === options.abortAt) stop.abort();
      const said = change === undefined ? (options.baseline ?? {}) : altered;
      return {
        timedOut: change !== undefined && options.timedOut === true,
        ms: options.baselineMs ?? 10,
        outcomes: new Map(tests.map((test) => [test, said[test] ?? "passed"])),
      };
    };
    const verdicts = await judgeAlterations(
      run,
      asked.map((tests) => ({ alteration, tests })),
      { workers: options.workers ?? 1, signal: stop.signal },
    );
    return { verdicts, runs };
  }

  const alteredRuns = (runs: readonly Run[]): (readonly string[])[] => runs.filter((run) => run.altered).map((run) => run.tests);

  it("is caught by a failing test and by a run past its deadline", async () => {
    expect([(await judged([["a"]], { a: "failed" })).verdicts, (await judged([["a"]], {}, { timedOut: true })).verdicts]).toEqual([
      ["caught"],
      ["caught"],
    ]);
  });

  it("survives when every test passes, and is unproved when a test file no longer loads", async () => {
    expect([(await judged([["a", "b"]], {})).verdicts, (await judged([["a", "b"]], { b: "unloaded" })).verdicts]).toEqual([
      ["survived"],
      ["unproved"],
    ]);
  });

  it("never counts a test that fails with nothing altered", async () => {
    const failing: Outcomes = { a: "failed", b: "failed" };
    const none = await judged([["a", "b"]], failing, { baseline: failing });
    const one = await judged([["b", "a"]], failing, { baseline: { b: "failed" } });
    const passed = await judged([["a", "b"]], {}, { baseline: { b: "failed" } });
    expect([none.verdicts, one.verdicts, alteredRuns(one.runs), passed.verdicts]).toEqual([["broken"], ["caught"], [["a"]], ["survived"]]);
  });

  it("runs the nearest test alone, then the rest eight at a time, and stops at the first that notices", async () => {
    const tests = Array.from({ length: 18 }, (_, at) => `t${at}`);
    const sizes = async (altered: Outcomes): Promise<number[]> => alteredRuns((await judged([tests], altered)).runs).map((run) => run.length);
    expect([await sizes({ t3: "failed" }), await sizes({})]).toEqual([
      [1, 8],
      [1, 8, 8, 1],
    ]);
  });

  it("meets every nearest test before any other", async () => {
    const { runs } = await judged([["a", "x"], ["b"]], {});
    expect(alteredRuns(runs)).toEqual([["a"], ["b"], ["x"]]);
  });

  it("runs the same tests unaltered once for every alteration, and allows five times as long, at least five seconds", async () => {
    const slow = await judged([["a"], ["a"]], {}, { baselineMs: 2_000, workers: 2 });
    const quick = await judged([["a"]], {});
    expect([slow.runs.filter((run) => !run.altered).length, slow.runs.at(-1)?.deadlineMs, quick.runs.at(-1)?.deadlineMs]).toEqual([
      1, 10_000, 5_000,
    ]);
  });

  it("leaves unreached what an abort stops before its other tests ran, though its nearest passed", async () => {
    expect((await judged([["a", "b"]], {}, { abortAt: 3 })).verdicts).toEqual(["unreached"]);
  });

  it("leaves unreached what an abort cuts short, whatever the cut run reported", async () => {
    const { verdicts, runs } = await judged([["a"], ["a"], ["a"]], { a: "failed" }, { abortAt: 3 });
    expect([verdicts, runs.length]).toEqual([["caught", "unreached", "unreached"], 3]);
  });
});
