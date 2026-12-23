import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openBunD1 } from "./bun";
import { explainPlan, hasIndexLookup, hasIndexScan, hasTableScan } from "./plan";
import type { PlanStep, TestD1 } from "./types";

const step = (detail: string): PlanStep => ({ id: 2, parent: 0, detail });

describe("hasIndexLookup()", () => {
  it("matches a search and a scan through the named index, covering or not", () => {
    expect(hasIndexLookup([step("SEARCH c USING COVERING INDEX c_p (p=?)")], "c_p")).toBe(true);
    expect(hasIndexLookup([step("SEARCH users USING INDEX users_email (email=?)")], "users_email")).toBe(true);
    expect(hasIndexLookup([step("SCAN posts USING INDEX posts_created")], "posts_created")).toBe(true);
  });

  it("does not match another index whose name the first one prefixes", () => {
    expect(hasIndexLookup([step("SEARCH c USING INDEX c_p_2 (p=?)")], "c_p")).toBe(false);
  });

  it("does not match a full scan or the primary key", () => {
    expect(hasIndexLookup([step("SCAN p"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)")], "c_p")).toBe(false);
  });
});

describe("hasTableScan()", () => {
  it("matches a step that reads every row of the table, by the name the query gives it", () => {
    expect(hasTableScan([step("SCAN p")], "p")).toBe(true);
    // `SELECT * FROM users u` plans as `SCAN u`: the alias is all D1 names.
    expect([hasTableScan([step("SCAN u")], "u"), hasTableScan([step("SCAN u")], "users")]).toEqual([true, false]);
  });

  it("does not match a scan through an index, a search, or another table", () => {
    expect(hasTableScan([step("SCAN p USING INDEX p_name"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)"), step("SCAN posts")], "p")).toBe(
      false,
    );
  });
});

describe("hasIndexScan()", () => {
  it("matches a scan of the named index, covering or not, and joined or not", () => {
    expect(
      ["SCAN p USING INDEX p_name", "SCAN p USING COVERING INDEX p_name", "SCAN p USING COVERING INDEX p_name LEFT-JOIN"].map((detail) =>
        hasIndexScan([step(detail)], "p_name"),
      ),
    ).toEqual([true, true, true]);
  });

  it("does not match a search, a scan of the table, or an index whose name the first one prefixes", () => {
    const plan = [step("SEARCH p USING INDEX p_name (name=?)"), step("SCAN p"), step("SCAN p USING INDEX p_name_2")];
    expect(hasIndexScan(plan, "p_name")).toBe(false);
  });
});

describe("the three helpers over a real plan", () => {
  let root: string;
  let db: TestD1;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "forge-d1-plan-"));
    mkdirSync(join(root, "migrations"));
    writeFileSync(
      join(root, "migrations", "1_posts.sql"),
      "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, body TEXT);\nCREATE INDEX posts_user ON posts (user_id);",
    );
    db = await openBunD1({ root, migrations: "migrations" });
  });

  afterAll(async () => {
    await db.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ["a keyed read", "SELECT id FROM posts WHERE user_id = ?", { lookup: true, indexScan: false, tableScan: false }],
    ["a key the index cannot narrow by", "SELECT user_id FROM posts WHERE user_id + 0 = ?", { lookup: true, indexScan: true, tableScan: false }],
    ["an ORDER BY the index serves", "SELECT * FROM posts WHERE body = ? ORDER BY user_id", { lookup: true, indexScan: true, tableScan: false }],
    ["an unindexed read", "SELECT id FROM posts WHERE body = ?", { lookup: false, indexScan: false, tableScan: true }],
    [
      "an unindexed left join",
      "SELECT a.id, posts.body FROM posts a LEFT JOIN posts ON posts.body || '' = a.body WHERE a.id = ?",
      { lookup: false, indexScan: false, tableScan: true },
    ],
  ])("tell %s from the others", async (_label, query, expected) => {
    const plan = await explainPlan(db, query, [1]);
    expect({
      lookup: hasIndexLookup(plan, "posts_user"),
      indexScan: hasIndexScan(plan, "posts_user"),
      tableScan: hasTableScan(plan, "posts"),
    }).toEqual(expected);
  });
});
