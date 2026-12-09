import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { createFakeDbIo } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { appHome } from "../home";
import { recordSeedSql } from "../seed/plan";
import type { DbConfig, Home, Migration, Seed } from "../types";
import { RECORDED_CHECKSUM_SELECT, recordMigrationSql, toRecordedChecksums } from "./checksum";
import { ensureCompanionTables, FORGE_MIGRATIONS_DDL, FORGE_SEED_HISTORY_DDL } from "./companions";

function dbConfig(): DbConfig {
  return {
    root: "/app",
    configPath: "/app/wrangler.jsonc",
    config: { name: "app", d1_databases: [] } as never,
    env: null,
    entry: { binding: "DB", databaseName: "app-db", databaseId: null, previewDatabaseId: null },
    target: { place: "local", database: null },
  };
}

const home: Home = appHome(dbConfig());

const database = (): FakeDbIo => createFakeDbIo();

const written = (io: FakeDbIo) => io.d1Calls.flatMap((call) => call.statements);

describe("ensureCompanionTables()", () => {
  it("creates both tables in one batch", async () => {
    const io = database();
    await ensureCompanionTables(io, home);

    const batch = written(io).join("\n");
    expect(batch.includes("CREATE TABLE IF NOT EXISTS _forge_migrations")).toBe(true);
    expect(batch.includes("CREATE UNIQUE INDEX IF NOT EXISTS _forge_seed_history_source_name")).toBe(true);
    expect(batch.includes("CREATE TABLE IF NOT EXISTS _forge_seed_history")).toBe(true);
    expect(batch.includes("RENAME TO")).toBe(false);
  });

  it("reaches the database once, with the two DDL constants and no read of any kind", async () => {
    const io = database();
    await ensureCompanionTables(io, home);

    expect(io.d1Calls.length).toBe(1);
    expect(io.d1Calls[0]?.persistTo).toBe("/app/.wrangler/state/v3");
    const declared = [FORGE_MIGRATIONS_DDL, FORGE_SEED_HISTORY_DDL].join("\n");
    expect(written(io).length).toBe(4);
    expect(written(io).every((statement) => declared.includes(statement))).toBe(true);
  });

  it("writes no cleanup of any older forge's rows, because pre-1.0 ships none", async () => {
    const io = database();
    await ensureCompanionTables(io, home);

    expect(written(io).join("\n").includes("DELETE")).toBe(false);
  });
});

describe("the companion DDL, run by SQLite", () => {
  function companions(): Database {
    const db = new Database(":memory:");
    db.exec([FORGE_MIGRATIONS_DDL, FORGE_SEED_HISTORY_DDL].join("\n"));
    return db;
  }

  const migration = (name: string, sha256: string): Migration => ({ name, version: 1, path: `/m/${name}.sql`, sha256, sql: "", stamp: null });
  const seed = (sha256: string): Seed => ({
    source: "config/db/seeds",
    name: "0001_users",
    path: "/s/0001_users.sql",
    sha256,
    sql: "",
    places: null,
  });

  it("refuses a second record of one migration name", () => {
    const db = companions();
    db.exec(recordMigrationSql(migration("0001_init", "aa"), 1));
    expect(() => db.exec(recordMigrationSql(migration("0001_init", "bb"), 2))).toThrow("UNIQUE constraint failed: _forge_migrations.name");
    expect(toRecordedChecksums(db.query(RECORDED_CHECKSUM_SELECT).all() as Record<string, unknown>[])).toEqual([
      { appliedName: "0001_init", sha256: "aa", appliedAt: 1, fingerprint: null },
    ]);
  });

  it("reads the records back in the order they were applied, whatever their names sort as", () => {
    const db = companions();
    for (const name of ["0002_b", "0001_a", "0003_c"]) db.exec(recordMigrationSql(migration(name, name), 0));
    const read = toRecordedChecksums(db.query(RECORDED_CHECKSUM_SELECT).all() as Record<string, unknown>[]);
    expect(read.map((record) => record.appliedName)).toEqual(["0002_b", "0001_a", "0003_c"]);
  });

  it("keeps one history row per seed, the re-run's replacing the first", () => {
    const db = companions();
    db.exec(recordSeedSql(seed("aa"), 1));
    db.exec(recordSeedSql(seed("bb"), 2));
    expect(db.query("SELECT source, name, sha256, applied_at FROM _forge_seed_history").all()).toEqual([
      { source: "config/db/seeds", name: "0001_users", sha256: "bb", applied_at: 2 },
    ]);
  });
});
