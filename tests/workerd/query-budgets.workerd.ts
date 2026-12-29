// The half of the query budgets only D1's own `rows_read` and `rows_written` can show, through the `openTestD1` a declaration opens by default.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { ok } from "../../src/result/result";
import type { D1Database } from "../../src/storage/db/types";
import { measureQueryBudgets } from "../../src/testing/d1/query-measure";
import type { QueryBudget, QueryOperation } from "../../src/testing/d1/types";

const SIZES = { small: 5, large: 50 } as const;

let root: string;

test.describe.configure({ timeout: 120_000 });

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "forge-query-budgets-"));
  mkdirSync(join(root, "config", "db", "migrations"), { recursive: true });
  writeFileSync(
    join(root, "config", "db", "migrations", "0001_shelf.sql"),
    "CREATE TABLE shelf (id INTEGER PRIMARY KEY, owner INTEGER NOT NULL, name TEXT NOT NULL);\nCREATE INDEX shelf_owner ON shelf (owner);",
  );
});

test.afterAll(() => rmSync(root, { recursive: true, force: true }));

const seed = async (db: D1Database, size: "small" | "large"): Promise<void> => {
  const insert = db.prepare("INSERT INTO shelf (id, owner, name) VALUES (?, 1, ?)");
  await db.batch(Array.from({ length: SIZES[size] }, (_, at) => insert.bind(at + 1, `n${at + 1}`)));
};

const sends = (name: string, text: string, budget: QueryBudget = {}): QueryOperation => ({
  name,
  budget,
  run: async ({ db }) => ok(await db.prepare(text).all()),
});

const measured = (operations: readonly QueryOperation[]): Promise<string[]> =>
  measureQueryBudgets({ maxBytes: 10_000, operations, seed }, { root });

const COUNT = "SELECT count(*) AS n FROM shelf WHERE owner = 1";
const RENAME = "UPDATE shelf SET name = 'x' WHERE owner = 1";
const NONE = "SELECT id FROM shelf WHERE name = 'zz' LIMIT 2";

test("an index seek that returns one row fails on the rows it reads as they grow, until it is capped", async () => {
  expect(await measured([sends("count", COUNT), sends("capped", COUNT, { maxRowsRead: 50 })])).toEqual([
    "count — rows-read: 5 rows read became 50 with more rows stored — declare `maxRowsRead`",
  ]);
});

test("a write fails on the rows it writes as they grow, until it is capped", async () => {
  const reads = { maxRowsRead: 100 };
  expect(await measured([sends("rename", RENAME, reads), sends("capped", RENAME, { ...reads, maxRowsWritten: 50 })])).toEqual([
    "rename — rows-written: 5 rows written became 50 with more rows stored — declare `maxRowsWritten`",
  ]);
});

test("a first page over the key passes with no budget, and a LIMIT that reads every row to find none is a scan", async () => {
  expect(
    await measured([
      sends("page", "SELECT id, name FROM shelf ORDER BY id LIMIT 2"),
      sends("lastPage", "SELECT id, name FROM shelf ORDER BY id DESC LIMIT 2"),
      sends("none", NONE, { maxRowsRead: 50 }),
    ]),
  ).toEqual([`none — scan:shelf: SCAN shelf — in: ${NONE}`]);
});
