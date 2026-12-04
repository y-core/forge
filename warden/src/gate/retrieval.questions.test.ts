import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { DEFAULT_APPS_ROOT } from "../cli/bench";
import { parseId } from "../corpus/ident";
import { discover } from "../corpus/source";
import { build } from "../index/build";
import { openDatabase } from "../index/db";
import { WARDEN_ROOT } from "../paths";
import { readSection } from "../search/read";
import type { Kind } from "../types";
import { RETRIEVAL_QUESTIONS } from "./retrieval.questions";

const ROOT = resolve(WARDEN_ROOT, "..");
const scratch = mkdtempSync(join(tmpdir(), "warden-retrieval-questions-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function missing(kind: Kind): string[] {
  const sources = kind === "libs" ? discover(ROOT, "libs") : discover(resolve(ROOT, DEFAULT_APPS_ROOT), "apps", { dependencyRoot: ROOT });
  const db = openDatabase(join(scratch, `${kind}.sqlite`));
  try {
    build(db, sources, "test", undefined, new Map());
    const expected = RETRIEVAL_QUESTIONS.filter((entry) => entry.kind === kind).flatMap((entry) => entry.expect);
    return [...new Set(expected)].filter((id) => readSection(db, id).length === 0);
  } finally {
    db.close();
  }
}

describe("RETRIEVAL_QUESTIONS", () => {
  it("expects only chunk ids that resolve in the tree the question is asked in, so a moved section fails here rather than as a miss", () => {
    expect([...missing("libs"), ...missing("apps")]).toEqual([]);
  });

  it("gives every entry a parseable primary id, which is what its corpus row is read from", () => {
    expect(RETRIEVAL_QUESTIONS.filter((entry) => parseId(entry.expect[0] ?? "")?.section === undefined).map((entry) => entry.question)).toEqual([]);
  });

  it("asks no question twice in one tree", () => {
    const keys = RETRIEVAL_QUESTIONS.map((entry) => `${entry.kind}\n${entry.question}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names no expected id twice within one question", () => {
    expect(RETRIEVAL_QUESTIONS.filter((entry) => new Set(entry.expect).size !== entry.expect.length).map((entry) => entry.question)).toEqual([]);
  });

  it("traces every cited question to the ledger task it came from, and no other question to one", () => {
    expect(
      RETRIEVAL_QUESTIONS.filter((entry) => (entry.source === "cited") !== /^bug-\d{6}-\d+$/.test(entry.from ?? "")).map((entry) => entry.question),
    ).toEqual([]);
  });

  it("gives every benchmark question a source, so each is counted in a source row", () => {
    expect(RETRIEVAL_QUESTIONS.filter((entry) => entry.source === undefined).map((entry) => entry.question)).toEqual([]);
  });

  it("asks from both trees and every source, so no rollup row can vanish without a test saying so", () => {
    expect(new Set(RETRIEVAL_QUESTIONS.map((entry) => entry.kind))).toEqual(new Set(["libs", "apps"]));
    expect(new Set(RETRIEVAL_QUESTIONS.map((entry) => entry.source))).toEqual(new Set(["starter", "trap", "blind", "cited"]));
  });
});
