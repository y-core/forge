import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createD1Client } from "../../src/storage/db/client";
import { sql } from "../../src/storage/db/sql";
import { nullLogger } from "../../src/testing/context";
import { openTestD1 } from "../../src/testing/d1/open";
import { type TestD1 } from "../../src/testing/d1/types";

let root: string;
let db: TestD1;

test.describe.configure({ timeout: 120_000 });

test.beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "forge-d1-multi-"));
  mkdirSync(join(root, "config", "db", "migrations"), { recursive: true });
  writeFileSync(join(root, "package.json"), '{ "type": "module" }\n');
  writeFileSync(join(root, "config", "db.config.ts"), 'export const dbConfig = { migrations: "config/db/migrations" };\n');
  writeFileSync(join(root, "config", "db", "migrations", "1_notes.sql"), "CREATE TABLE notes (body TEXT NOT NULL);");
  db = await openTestD1({ root });
});

test.afterAll(async () => {
  await db?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test("a client query whose fragment holds a second statement runs both, the bound value reaching the second", async () => {
  const client = createD1Client(db.binding, { logger: nullLogger });
  const outcome = await client.query(sql`SELECT body FROM notes; INSERT INTO notes (body) VALUES (${"second"})`);
  expect(outcome.ok).toBe(true);
  expect(await db.rows("SELECT body FROM notes")).toEqual([{ body: "second" }]);
  await db.binding.prepare("DELETE FROM notes").run();
});

test("a client execute whose fragment opens a transaction after its first statement fails, and its first statement does not commit", async () => {
  const client = createD1Client(db.binding, { logger: nullLogger });
  const outcome = await client.execute(sql`INSERT INTO notes (body) VALUES (${"first"}); BEGIN TRANSACTION`);
  expect(outcome.ok).toBe(false);
  expect(await db.rows("SELECT body FROM notes")).toEqual([]);
});
