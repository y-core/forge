import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { openTestD1 } from "../../src/testing/d1/open";
import { type TestD1 } from "../../src/testing/d1/types";

let root: string;
let db: TestD1;

test.describe.configure({ timeout: 120_000 });

test.beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-d1-changes-"));
  mkdirSync(join(root, "config", "db", "migrations"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(root, "config", "db.config.ts"), 'export const dbConfig = { migrations: "config/db/migrations" };\n');
  const write = (name: string, sql: string) => writeFileSync(join(root, "config", "db", "migrations", name), sql);
  write("1_parents.sql", "CREATE TABLE parents (id INTEGER PRIMARY KEY);");
  write("2_children.sql", "CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parents (id) ON DELETE CASCADE);");
  write(
    "3_audit.sql",
    "CREATE TABLE audit (parent_id INTEGER NOT NULL);\nCREATE TRIGGER parents_audit AFTER INSERT ON parents BEGIN INSERT INTO audit (parent_id) VALUES (NEW.id); END;",
  );
  db = await openTestD1({ root });
});

test.afterAll(async () => {
  await db?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test("an insert whose trigger writes a second row counts both rows in meta.changes, as openBunD1 does", async () => {
  const { meta } = await db.binding.prepare("INSERT INTO parents (id) VALUES (1)").run();
  expect(await db.rows("SELECT parent_id FROM audit WHERE parent_id = 1")).toEqual([{ parent_id: 1 }]);
  expect([meta.changes, meta.rows_written]).toEqual([2, 2]);
});

test("a delete that cascades to two children counts all three rows in meta.changes, as openBunD1 does", async () => {
  await db.binding.prepare("INSERT INTO parents (id) VALUES (2)").run();
  await db.binding.prepare("INSERT INTO children (id, parent_id) VALUES (10, 2), (11, 2)").run();
  const { meta } = await db.binding.prepare("DELETE FROM parents WHERE id = 2").run();
  expect(await db.rows("SELECT id FROM children")).toEqual([]);
  expect([meta.changes, meta.rows_written]).toEqual([3, 3]);
});
