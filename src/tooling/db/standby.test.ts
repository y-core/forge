import { describe, expect, it } from "bun:test";

import type { WranglerConfig } from "../cf/types";
import { stylePlain } from "../term/color";
import { composed, createFakeDbIo, schemaModelRows } from "./db.fixture";
import type { FakeDbIo } from "./db.fixture";
import { resolveHome } from "./home";
import { RECORDED_CHECKSUM_SELECT } from "./migrate/checksum";
import { migrationChecksum } from "./migrate/files";
import { acquireApplyLock, applyLockPath } from "./migrate/lock";
import { runStandbyReset } from "./standby";
import type { DbConfig, DbRunContext, Place } from "./types";

const STATE = "/app/.forge/standby/app-db-standby/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/db.sqlite";
const init = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;");
const SEED = "-- forge:places standby\nINSERT OR IGNORE INTO users (id) VALUES (1);";

function dbConfig(place: Place): DbConfig {
  return {
    root: "/app",
    configPath: "/app/wrangler.jsonc",
    config: { name: "app", compatibility_date: "2026-01-01" } as WranglerConfig,
    env: null,
    entry: { binding: "DB", databaseName: "app-db", databaseId: null, previewDatabaseId: null },
    target: { place, database: null },
  };
}

function context(place: Place = "standby"): { run: DbRunContext; io: FakeDbIo } {
  const io = createFakeDbIo({ "/app/config/db/migrations/0001_init.sql": init, "/app/seeds/0001_users.sql": SEED, [STATE]: "" });
  const config = dbConfig(place);
  const run: DbRunContext = {
    config,
    home: resolveHome(config, io, null),
    io,
    host: { seeds: ["seeds"] },
    json: false,
    yes: true,
    style: stylePlain,
    print: () => {},
  };
  return { run, io };
}

const noTable = () => {
  throw new Error("no such table: _forge_migrations");
};

function wire(io: FakeDbIo): void {
  const applied = () => staged(io).some((file) => file.startsWith("migrate/"));
  io.d1Rules.push({
    match: (statement) => statement === RECORDED_CHECKSUM_SELECT,
    reply: () => (applied() ? [{ name: "0001_init", sha256: migrationChecksum(init), applied_at: 1, fingerprint: null }] : (noTable() as never)),
  });
}

function staged(io: FakeDbIo): string[] {
  return io.d1Calls.flatMap((call) =>
    call.source === null || call.home.startsWith("scratch:") ? [] : [call.source.replace("/app/.forge/scratch/", "")],
  );
}

const OPTIONS = { seed: true };

describe("runStandbyReset()", () => {
  it("refuses a target that is not standby, before anything is removed", async () => {
    const { run, io } = context("local");
    wire(io);

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow(
      "standby reset only builds a standby database, and --target names local — pass --target standby[:<database>]",
    );
    expect(io.d1Calls).toEqual([]);
  });

  it("refuses a deployed target too, naming the place rather than the generated home", async () => {
    const { run, io } = context("remote");
    wire(io);

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow("--target names remote");
  });

  it("wipes the state, applies the migrations, then applies the seeds, in that order", async () => {
    const { run, io } = context();
    wire(io);

    const outcome = await runStandbyReset(run, OPTIONS);

    expect(io.exists(STATE)).toBe(false);
    expect(staged(io)).toEqual(["migrate/0001_init.sql", "seed/seeds/0001_users.sql"]);
    expect(outcome).toEqual({ database: "app-db-standby", applied: ["0001_init"], seeded: ["seeds:0001_users"], excluded: [] });
  });

  for (const empty of [false, true]) {
    it(`refuses while another run holds the standby's lock, before anything is removed, under empty: ${empty}`, async () => {
      const { run, io } = context();
      wire(io);
      acquireApplyLock(io, run.home);

      await expect(runStandbyReset(run, { ...OPTIONS, empty })).rejects.toThrow(`Another apply holds ${applyLockPath(run.home)}`);
      expect([io.exists(STATE), io.closed, io.d1Calls]).toEqual([true, [], []]);
    });
  }

  it("holds one lock from before the state is removed until the last seed ran, and then gives it back", async () => {
    const { run, io } = context();
    wire(io);
    const lock = applyLockPath(run.home);
    const claims: string[] = [];
    const held: boolean[] = [];
    const [createExclusive, remove, d1] = [io.createExclusive, io.remove, io.d1];
    io.createExclusive = (path, text) => {
      if (path === lock) claims.push(path);
      return createExclusive(path, text);
    };
    io.remove = (path) => {
      if (path.endsWith("miniflare-D1DatabaseObject")) held.push(io.exists(lock));
      remove(path);
    };
    io.d1 = (home, statements) => {
      if (home === run.home) held.push(io.exists(lock));
      return d1(home, statements);
    };

    await runStandbyReset(run, OPTIONS);

    expect(io.lockVerbs[0]).toBe("standby reset");
    expect([claims, new Set(held), io.exists(lock)]).toEqual([[lock], new Set([true]), false]);
  });

  it("stops after the migrations under seed: false", async () => {
    const { run, io } = context();
    wire(io);

    const outcome = await runStandbyReset(run, { seed: false });

    expect(staged(io)).toEqual(["migrate/0001_init.sql"]);
    expect(outcome.seeded).toEqual([]);
  });

  describe("empty: true", () => {
    const EMPTIED = { database: "app-db-standby", applied: [], seeded: [], excluded: [] };

    for (const seed of [true, false]) {
      it(`wipes the state and stops, staging no migration and no seed, under seed: ${seed}`, async () => {
        const { run, io } = context();
        wire(io);

        const outcome = await runStandbyReset(run, { seed, empty: true });

        expect([io.exists(STATE), io.closed, io.d1Calls, outcome]).toEqual([
          false,
          ["/app/.forge/standby/app-db-standby/.wrangler/state/v3"],
          [],
          EMPTIED,
        ]);
      });
    }

    it("needs no seed to be found, since it applies none", async () => {
      const { run, io } = context();
      wire(io);
      run.host = { seeds: ["nowhere"] };

      expect([await runStandbyReset(run, { ...OPTIONS, empty: true }), io.exists(STATE)]).toEqual([EMPTIED, false]);
    });

    it("still refuses a target that is not standby, before anything is removed", async () => {
      const { run, io } = context("local");

      await expect(runStandbyReset(run, { seed: false, empty: true })).rejects.toThrow("--target names local");
      expect([io.exists(STATE), io.closed]).toEqual([true, []]);
    });
  });

  it("refuses before anything is removed when no seed is found, naming --no-seed", async () => {
    const { run, io } = context();
    wire(io);
    run.host = { seeds: ["nowhere"] };

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow(
      "standby reset found no seeds in any directory config/db.config.ts names — add one, or pass --no-seed to build the standby database with every table empty",
    );
    expect([io.exists(STATE), io.d1Calls]).toEqual([true, []]);
  });

  it("names the directory --dir gave when that one holds no seed", async () => {
    const { run, io } = context();
    wire(io);
    run.host = { seeds: ["config/db/seeds", "nowhere"] };
    await expect(runStandbyReset(run, { ...OPTIONS, dir: "nowhere" })).rejects.toThrow("standby reset found no seeds in nowhere");
  });

  it("runs no seed when the migrations fail", async () => {
    const { run, io } = context();
    io.d1Rules.push(
      { match: (statement) => statement === RECORDED_CHECKSUM_SELECT, reply: () => noTable() as never },
      {
        match: (statement, home) => !home.label.startsWith("scratch:") && statement.includes("CREATE TABLE users"),
        reply: () => {
          throw new Error("SQLITE_ERROR");
        },
      },
    );

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow("SQLITE_ERROR");
    expect(staged(io)).toEqual(["migrate/0001_init.sql"]);
  });

  it("refuses a pending migration with no compose stamp before any migration is staged", async () => {
    const { run, io } = context();
    io.files.set("/app/config/db/migrations/0001_init.sql", "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;\n");
    wire(io);

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow("0001_init.sql:1 generated-edited");
    expect(staged(io)).toEqual([]);
  });

  it("refuses a lint finding in a pending migration before any migration is staged", async () => {
    const { run, io } = context();
    io.files.set("/app/config/db/migrations/0001_init.sql", composed("DELETE FROM users;"));
    wire(io);

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow(
      "1 lint finding(s) in the pending migrations, so nothing was applied:\n/app/config/db/migrations/0001_init.sql:3 unbounded-delete",
    );
    expect(staged(io)).toEqual([]);
  });

  it("refuses a lint finding in a seed after the migrations, staging no seed", async () => {
    const { run, io } = context();
    io.files.set("/app/seeds/0001_users.sql", "-- forge:places standby\nINSERT INTO users (id) VALUES (1);");
    wire(io);

    await expect(runStandbyReset(run, OPTIONS)).rejects.toThrow(
      "1 lint finding(s) in the seeds, so nothing was seeded:\n/app/seeds/0001_users.sql:2 seed-insert-not-idempotent",
    );
    expect(staged(io)).toEqual(["migrate/0001_init.sql"]);
  });

  describe("a pending migration that drops the table the one before it creates", () => {
    const DROP = "DROP TABLE IF EXISTS users;";
    const USERS = {
      inventory: [{ type: "table", name: "users", tbl_name: "users", sql: "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT" }],
      columns: [{ tbl: "users", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 }],
    };

    function dropping(sql: string): { run: DbRunContext; io: FakeDbIo } {
      const { run, io } = context();
      io.files.set("/app/config/db/migrations/0002_drop.sql", sql);
      wire(io);
      const ran = (text: string) =>
        io.d1Calls.some((call) => call.home === "scratch:compose-analysis" && call.statements.some((statement) => statement.includes(text)));
      io.d1Rules.unshift({
        match: (_statement, home) => home.label === "scratch:compose-analysis",
        reply: (statement) => schemaModelRows(statement, ran("CREATE TABLE users") && !ran(DROP.slice(0, -1)) ? USERS : {}),
      });
      return { run, io };
    }

    it("refuses it with no line approving the drop, before any migration is staged", async () => {
      const { run, io } = dropping(composed(DROP));

      await expect(runStandbyReset(run, { seed: false })).rejects.toThrow(
        '0002_drop does not match the lines compose wrote for it on app-db-standby (standby), so nothing was applied:\n  drops table "users"',
      );
      expect(staged(io)).toEqual([]);
    });

    it("applies it once its line approves the drop", async () => {
      const { run, io } = dropping(composed(`-- forge:drops table "users"\n${DROP}`));

      await runStandbyReset(run, { seed: false });

      expect(staged(io)).toEqual(["migrate/0001_init.sql", "migrate/0002_drop.sql"]);
    });
  });
});
