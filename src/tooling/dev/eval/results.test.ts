import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readRound, roundPath, serializeRound, writeTaskResult } from "./results";
import { metrics, roundFile, roundHeader, runRecord, taskResult } from "./round.fixture";
import { removeAll } from "./task.fixture";
import type { RoundFile } from "./types";
import { callsTo, createFakeWorld } from "./world.fixture";

const fixedRecorded = roundHeader("r1");

const roots: string[] = [];
afterAll(() => removeAll(roots));

function world(): ReturnType<typeof createFakeWorld> {
  const made = createFakeWorld();
  roots.push(made.root);
  return made;
}

function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .reverse()
      .map((key) => [key, reversedKeys((value as Record<string, unknown>)[key])]),
  );
}

describe("serializeRound()", () => {
  it("is byte-stable for equal input, whatever order its keys were built in", () => {
    const round = roundFile("r1", { b: taskResult(), a: taskResult() });
    expect(serializeRound(reversedKeys(round) as RoundFile)).toBe(serializeRound(round));
    expect(serializeRound(round)).toBe(serializeRound(structuredClone(round)));
  });

  it("sorts keys at every depth and keeps array order", () => {
    const text = serializeRound(roundFile("r1", { b: taskResult(), a: taskResult() }));
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(text.indexOf('"round"')).toBeLessThan(text.indexOf('"snapshot"'));
    const parsed = JSON.parse(text) as RoundFile;
    expect(parsed.tasks.a?.runs.map((run) => run.rep)).toEqual([1, 2, 3]);
  });
});

describe("writeTaskResult()", () => {
  it("writes tests/evals/results/<round>.json and formats it with bun fmt", () => {
    const w = world();
    const path = writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    expect(path).toBe(join(w.env.evalsDir, "results", "r1.json"));
    expect(readRound(path)).toEqual(roundFile("r1"));
    expect(callsTo(w.spawn, "bun")).toContainEqual(["fmt", "--no-script", path]);
  });

  it("keeps the other tasks already in the round", () => {
    const w = world();
    writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    const path = writeTaskResult(w.env, fixedRecorded, "u", taskResult({ model: "sonnet" }));
    expect(Object.keys(readRound(path).tasks)).toEqual(["t", "u"]);
  });

  it("refuses to add to a round recorded on another snapshot", () => {
    const w = world();
    writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    expect(() => writeTaskResult(w.env, { ...fixedRecorded, snapshot: "b".repeat(64) }, "u", taskResult())).toThrow(/name a new round/);
  });

  it("adds to a round whose base commit differs, since the base is never compared", () => {
    const w = world();
    writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    const path = writeTaskResult(w.env, { ...fixedRecorded, base: null }, "u", taskResult());
    expect(Object.keys(readRound(path).tasks)).toEqual(["t", "u"]);
  });

  it("records the setting sources, and refuses to add to a round recorded under others", () => {
    const w = world();
    const path = writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    expect(readRound(path).settingSources).toEqual(["user", "project"]);
    expect(() => writeTaskResult(w.env, { ...fixedRecorded, settingSources: ["user", "project", "local"] }, "u", taskResult())).toThrow(
      /recorded under settingSources user,project, not user,project,local — name a new round/,
    );
  });

  it("records the claude version, and refuses to add to a round recorded under another", () => {
    const w = world();
    const path = writeTaskResult(w.env, { ...fixedRecorded, claudeVersion: "2.1.330" }, "t", taskResult());
    expect(readRound(path).claudeVersion).toBe("2.1.330");
    expect(() => writeTaskResult(w.env, { ...fixedRecorded, claudeVersion: "2.1.331" }, "u", taskResult())).toThrow(
      /recorded under claudeVersion 2.1.330, not 2.1.331 — name a new round/,
    );
  });

  it("records the session mode and Code Mode, and refuses to add to a round recorded under either other one", () => {
    const w = world();
    const path = writeTaskResult(w.env, { ...fixedRecorded, mode: "interactive", codeMode: true }, "t", taskResult());
    expect(readRound(path)).toMatchObject({ mode: "interactive", codeMode: true });
    expect(() => writeTaskResult(w.env, { ...fixedRecorded, mode: "print", codeMode: true }, "u", taskResult())).toThrow(
      /recorded under mode interactive, not print — name a new round/,
    );
    expect(() => writeTaskResult(w.env, { ...fixedRecorded, mode: "interactive", codeMode: false }, "u", taskResult())).toThrow(
      /recorded under codeMode true, not false — name a new round/,
    );
  });

  it("writes the same bytes for the same results", () => {
    const w = world();
    const path = writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    const first = readFileSync(path, "utf-8");
    writeTaskResult(w.env, fixedRecorded, "t", taskResult());
    expect(readFileSync(path, "utf-8")).toBe(first);
  });
});

describe("readRound() and roundPath()", () => {
  it("refuses a schema it does not write", () => {
    const w = world();
    const path = roundPath(w.env, "old");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    writeFileSync(path, JSON.stringify({ ...roundFile("old"), schema: 4 }), "utf-8");
    expect(() => readRound(path)).toThrow(/schema 3/);
  });

  it("refuses a schema-1 round, written before records carried `invalid` and the round `settingSources`", () => {
    const w = world();
    const path = roundPath(w.env, "old");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    const { settingSources: _sources, ...round } = roundFile("old");
    const task = round.tasks.t!;
    const runs = task.runs.map(({ invalid: _invalid, ...run }) => run);
    const calibration = task.calibration.map(({ invalid: _invalid, ...record }) => record);
    writeFileSync(path, JSON.stringify({ ...round, schema: 1, tasks: { t: { ...task, runs, calibration } } }), "utf-8");
    expect(() => readRound(path)).toThrow(`${path} is schema 1, and this harness reads schema 3`);
  });

  it("loads a schema-3 round with no base, and one whose base is null", () => {
    const w = world();
    const path = roundPath(w.env, "new");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    const { base: _base, ...round } = roundFile("new");
    writeFileSync(path, JSON.stringify(round), "utf-8");
    expect(readRound(path)).toEqual(round);
    writeFileSync(path, JSON.stringify({ ...round, base: null }), "utf-8");
    expect(readRound(path).base).toBeNull();
  });

  it.each(["claudeVersion", "mode", "codeMode", "settingSources"] as const)("refuses a round file with no %s, naming the field", (field) => {
    const w = world();
    const path = roundPath(w.env, "old");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    const { [field]: _dropped, ...round } = roundFile("old");
    writeFileSync(path, JSON.stringify(round), "utf-8");
    expect(() => readRound(path)).toThrow(`${path}: ${field}: `);
  });

  it("refuses a round file whose session metrics lack ToolSearch calls, naming the field", () => {
    const w = world();
    const path = roundPath(w.env, "old");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    const { toolSearchCalls: _dropped, ...author } = metrics();
    writeFileSync(
      path,
      JSON.stringify(roundFile("old", { t: taskResult({ runs: [runRecord({ author: author as ReturnType<typeof metrics> })] }) })),
      "utf-8",
    );
    expect(() => readRound(path)).toThrow(`${path}: tasks.t.runs.0.author.toolSearchCalls: `);
  });

  it("refuses a round file carrying a figure the harness no longer records", () => {
    const w = world();
    const path = roundPath(w.env, "old");
    mkdirSync(join(w.env.evalsDir, "results"), { recursive: true });
    const author = { ...metrics(), wardenBeforeFirstEdit: 4 };
    writeFileSync(path, JSON.stringify(roundFile("old", { t: taskResult({ runs: [runRecord({ author })] }) })), "utf-8");
    expect(() => readRound(path)).toThrow(`${path}: tasks.t.runs.0.author.wardenBeforeFirstEdit: `);
  });

  it("names a round file that is missing", () => {
    expect(() => readRound(roundPath(world().env, "absent"))).toThrow(/no round file/);
  });

  it("refuses a round name that is not a safe file name", () => {
    expect(() => roundPath(world().env, "../x")).toThrow(/must be lowercase/);
  });
});
