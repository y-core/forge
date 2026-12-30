import { describe, expect, it } from "bun:test";

import { judgeAlterations } from "./judge";
import { alterationOf, GUARD } from "./red-proof.fixture";
import type { AlterationVerdict, NoticingTest, TestFileOutcome, TestRunner } from "./types";

describe("judgeAlterations()", () => {
  const alteration = alterationOf("guard.ts", GUARD, "n < 0");
  type Outcomes = Partial<Record<string, TestFileOutcome>>;
  type Run = { tests: readonly string[]; altered: boolean; deadlineMs: number | undefined };

  async function judged(
    asked: readonly string[][],
    altered: Outcomes,
    options: { baseline?: Outcomes; timedOut?: boolean; baselineMs?: number; hangs?: string; workers?: number; abortAt?: number } = {},
  ): Promise<{ verdicts: AlterationVerdict[]; runs: Run[]; told: [number, AlterationVerdict][]; by: (string | undefined)[] }> {
    const runs: Run[] = [];
    const told: [number, AlterationVerdict][] = [];
    const by: (string | undefined)[] = [];
    const stop = new AbortController();
    const run: TestRunner = async (tests, change, deadlineMs) => {
      runs.push({ tests, altered: change !== undefined, deadlineMs });
      if (runs.length === options.abortAt) stop.abort();
      const said = change === undefined ? (options.baseline ?? {}) : altered;
      const failed = tests.find((test) => said[test] === "failed");
      return {
        timedOut: change === undefined ? tests.includes(options.hangs ?? "") : options.timedOut === true,
        ms: options.baselineMs ?? 10,
        outcomes: new Map(tests.map((test) => [test, said[test] ?? "passed"])),
        ...(failed === undefined ? {} : { failed: { test: failed, name: "notices" } }),
      };
    };
    const entries = asked.map((tests) => ({ alteration, tests }));
    await judgeAlterations(run, entries, {
      workers: options.workers ?? 1,
      signal: stop.signal,
      onVerdict: (entry, verdict, noticing) => {
        told.push([entries.indexOf(entry), verdict]);
        by.push(noticing && `${noticing.test} ${noticing.name}`);
      },
    });
    const verdicts = entries.map((_entry, index): AlterationVerdict => told.find(([at]) => at === index)?.[1] ?? "unreached");
    return { verdicts, runs, told, by };
  }

  const alteredRuns = (runs: readonly Run[]): (readonly string[])[] => runs.filter((run) => run.altered).map((run) => run.tests);

  it("is caught by a failing test, which it names, and by a run past its deadline, which names none", async () => {
    const [failed, late] = [await judged([["a", "b"]], { b: "failed" }), await judged([["a"]], {}, { timedOut: true })];
    expect([failed.verdicts, failed.by, late.verdicts, late.by]).toEqual([["caught"], ["b notices"], ["caught"], [undefined]]);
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

  it("gives the unaltered run five minutes, and calls broken what only tests past them could prove", async () => {
    const alone = await judged([["a"]], { a: "failed" }, { hangs: "a" });
    const beside = await judged([["a", "b"]], { b: "failed" }, { hangs: "a" });
    expect([alone.verdicts, alone.runs, beside.verdicts]).toEqual([
      ["broken"],
      [{ tests: ["a"], altered: false, deadlineMs: 300_000 }],
      ["caught"],
    ]);
  });

  it("tells each verdict once, as it settles, and never one an abort cut short", async () => {
    const settled = await judged([["a", "b"], ["c"], ["d"]], { c: "failed", d: "unloaded" });
    const cut = await judged([["a"], ["a"]], { a: "failed" }, { abortAt: 3 });
    expect([settled.told, cut.told]).toEqual([
      [
        [1, "caught"],
        [2, "unproved"],
        [0, "survived"],
      ],
      [[0, "caught"]],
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

describe("judgeAlterations() with the test that noticed before", () => {
  const alteration = alterationOf("guard.ts", GUARD, "n < 0");
  type Said = TestFileOutcome | "no such test" | "late";
  const before: NoticingTest = { test: "z", name: "refuses" };

  // The run of the test `z` alone answers by `alone`, and the one of the nearest test `a` by `rest` once altered.
  async function retried(
    hints: readonly NoticingTest[],
    alone: { unaltered: Said; altered: Said },
    options: { rest?: TestFileOutcome; abortAt?: number } = {},
  ): Promise<{ told: [AlterationVerdict, NoticingTest | undefined][]; runs: string[] }> {
    const runs: string[] = [];
    const told: [AlterationVerdict, NoticingTest | undefined][] = [];
    const stop = new AbortController();
    const run: TestRunner = async (tests, change, _deadlineMs, name) => {
      runs.push([...tests, name ?? "whole", ...(change === undefined ? [] : ["altered"])].join(" "));
      if (runs.length === options.abortAt) stop.abort();
      const ofAll = change === undefined ? "passed" : (options.rest ?? "passed");
      const said = tests.includes("z") ? alone[change === undefined ? "unaltered" : "altered"] : ofAll;
      const outcomes = new Map(said === "no such test" || said === "late" ? [] : tests.map((test) => [test, said] as const));
      return {
        timedOut: said === "late",
        ms: 1,
        outcomes,
        ...(said === "failed" ? { failed: { test: tests[0] ?? "", name: name ?? "found" } } : {}),
      };
    };
    await judgeAlterations(
      run,
      hints.map((hint) => ({ alteration, tests: ["a"], hint })),
      { workers: 1, signal: stop.signal, onVerdict: (_entry, verdict, by) => void told.push([verdict, by]) },
    );
    return { told, runs };
  }

  it("is caught by that test alone, which passes with nothing altered, and runs no other", async () => {
    expect(await retried([before], { unaltered: "passed", altered: "failed" })).toEqual({
      told: [["caught", before]],
      runs: ["z refuses", "z refuses altered"],
    });
  });

  it("runs the whole file where no one test noticed", async () => {
    expect(await retried([{ test: "z" }], { unaltered: "passed", altered: "failed" })).toEqual({
      told: [["caught", { test: "z", name: "found" }]],
      runs: ["z whole", "z whole altered"],
    });
  });

  it.each<[string, { unaltered: Said; altered: Said }, string[]]>([
    ["no longer notices", { unaltered: "passed", altered: "passed" }, ["z refuses", "z refuses altered"]],
    ["no longer loads once altered", { unaltered: "passed", altered: "unloaded" }, ["z refuses", "z refuses altered"]],
    ["only passes its deadline once altered", { unaltered: "passed", altered: "late" }, ["z refuses", "z refuses altered"]],
    ["fails alone with nothing altered", { unaltered: "failed", altered: "failed" }, ["z refuses"]],
    ["is no longer there", { unaltered: "no such test", altered: "failed" }, ["z refuses"]],
    ["passes its deadline with nothing altered", { unaltered: "late", altered: "failed" }, ["z refuses"]],
  ])("asks the nearest tests, whose answer counts, where that test %s", async (_name, alone, first) => {
    const runs = [...first, "a whole", "a whole altered"];
    expect([await retried([before], alone, { rest: "failed" }), await retried([before], alone, { rest: "passed" })]).toEqual([
      { told: [["caught", { test: "a", name: "found" }]], runs },
      { told: [["survived", undefined]], runs },
    ]);
  });

  it("runs each test unaltered once for all the alterations it noticed, apart from another test of its file", async () => {
    const { runs } = await retried([before, before, { test: "z", name: "accepts" }], { unaltered: "passed", altered: "failed" });
    expect([...runs].sort()).toEqual(["z accepts", "z accepts altered", "z refuses", "z refuses altered", "z refuses altered"]);
  });

  it("leaves unreached what an abort cuts short, whatever the cut run of that test reported", async () => {
    expect(await retried([before], { unaltered: "passed", altered: "failed" }, { abortAt: 2 })).toEqual({
      told: [],
      runs: ["z refuses", "z refuses altered"],
    });
  });
});
