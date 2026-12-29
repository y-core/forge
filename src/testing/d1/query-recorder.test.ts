import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openBunD1 } from "./bun";
import { createQueryRecorder } from "./query-recorder";
import type { QueryRecorder, TestD1 } from "./types";

let root: string;
let d1: TestD1;
let recorder: QueryRecorder;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-query-recorder-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "1_shelf.sql"), "CREATE TABLE shelf (id INTEGER PRIMARY KEY, name TEXT);");
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(async () => {
  d1 = await openBunD1({ root, migrations: "migrations" });
  recorder = createQueryRecorder(d1.binding);
});

afterEach(() => d1.dispose());

const sent = () => {
  const { calls, statements } = recorder.recording();
  return { calls, statements: statements.map(({ text, params, call, rows }) => ({ text, params, call, rows })) };
};

describe("createQueryRecorder()", () => {
  it("counts one batch as one call and keeps each statement's text, params and rows", async () => {
    const { binding } = recorder;
    await binding.batch([binding.prepare("SELECT ? AS n").bind("a"), binding.prepare("SELECT 2 AS n")]);
    await binding.prepare("SELECT 3 AS n").all();

    expect(sent()).toEqual({
      calls: 2,
      statements: [
        { text: "SELECT ? AS n", params: ["a"], call: 1, rows: [{ n: "a" }] },
        { text: "SELECT 2 AS n", params: [], call: 1, rows: [{ n: 2 }] },
        { text: "SELECT 3 AS n", params: [], call: 2, rows: [{ n: 3 }] },
      ],
    });
  });

  it("records a write sent through run() with the engine's own meta", async () => {
    const answered = await recorder.binding.prepare("INSERT INTO shelf (name) VALUES (?), (?)").bind("a", "b").run();

    expect(await d1.rows("SELECT name FROM shelf ORDER BY id")).toEqual([{ name: "a" }, { name: "b" }]);
    expect([answered.meta.rows_written, recorder.recording().statements.map(({ meta }) => meta)]).toEqual([2, [answered.meta]]);
  });

  it("hands the caller what the database answered, from a statement and from a batch", async () => {
    const { binding } = recorder;
    const one = await binding.prepare("SELECT 1 AS n").all();
    const many = await binding.batch([binding.prepare("SELECT 2 AS n"), binding.prepare("SELECT 3 AS n")]);

    expect([one.results, many.map(({ results }) => results)]).toEqual([[{ n: 1 }], [[{ n: 2 }], [{ n: 3 }]]]);
  });

  it("keeps the params of each binding of one prepared statement apart", async () => {
    const prepared = recorder.binding.prepare("SELECT ? AS n");
    await prepared.bind(1).all();
    await prepared.bind(2).all();

    expect(sent().statements.map(({ params, call }) => ({ params, call }))).toEqual([
      { params: [1], call: 1 },
      { params: [2], call: 2 },
    ]);
  });

  it("counts a statement and a batch that threw, and records no statement for either", async () => {
    const { binding } = recorder;
    await expect(binding.prepare("SELECT missing").all()).rejects.toThrow("no such column: missing");
    await expect(binding.batch([binding.prepare("SELECT 1"), binding.prepare("SELECT missing")])).rejects.toThrow("no such column: missing");

    expect(sent()).toEqual({ calls: 2, statements: [] });
  });

  it("refuses a batched statement its binding did not prepare, sending nothing", async () => {
    const foreign = d1.binding.prepare("INSERT INTO shelf (name) VALUES ('a')");

    await expect(recorder.binding.batch([foreign])).rejects.toThrow("a recorded batch takes only statements its own binding prepared");
    expect([sent(), await d1.rows("SELECT name FROM shelf")]).toEqual([{ calls: 0, statements: [] }, []]);
  });

  it("answers a recording that later calls do not change", async () => {
    await recorder.binding.prepare("SELECT 1 AS n").all();
    const before = recorder.recording();
    await recorder.binding.prepare("SELECT 2 AS n").all();

    expect([before.calls, before.statements.length, recorder.recording().calls]).toEqual([1, 1, 2]);
  });
});
