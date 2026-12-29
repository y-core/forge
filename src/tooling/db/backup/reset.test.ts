import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFakeBackupBucket } from "../../../storage/backup/backup.fixture";
import type { D1BackupSidecar } from "../../../storage/backup/types";
import { CliError } from "../../cli/errors";
import { resolveDbContext } from "../context";
import { createFakeDbIo, minimalWranglerConfig } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import type { DbRunContext, SharedDbFlags } from "../types";
import { executeReset, localDatabaseFile, prepareReset, RESET_DUMP_MAX_AGE_MS } from "./reset";
import { backupKey, writeSidecar } from "./store";
import type { ResetOptions, ResetOutcome } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const STATE = ["v3", "d1", "miniflare-D1DatabaseObject"];

const DB_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

const fixedNow = new Date("2026-09-11T10:00:00Z");

const INVENTORY = [
  { type: "table", name: "tasks", tbl_name: "tasks", sql: "CREATE TABLE tasks (uuid TEXT PRIMARY KEY, lane TEXT)" },
  { type: "table", name: "_forge_migrations", tbl_name: "_forge_migrations", sql: "CREATE TABLE _forge_migrations (name TEXT PRIMARY KEY)" },
  { type: "table", name: "_cf_KV", tbl_name: "_cf_KV", sql: "CREATE TABLE _cf_KV (key TEXT)" },
];

const dumpBytes = new Uint8Array(10);

function sidecar(over: Partial<D1BackupSidecar> = {}): D1BackupSidecar {
  const takenAt = over.takenAt ?? "2026-09-11T09:00:00.000Z";
  return {
    key: backupKey({ databaseId: DB_ID, at: new Date(takenAt), bookmark: "local-1" }),
    databaseId: DB_ID,
    bookmark: "local-1",
    takenAt,
    size: dumpBytes.byteLength,
    md5: createHash("md5").update(dumpBytes).digest("hex"),
    sha256: "1".repeat(64),
    schemaDigest: "2".repeat(64),
    migrationHead: "0001_init.sql",
    rows: { tasks: 2, _forge_migrations: 1 },
    hazards: [],
    ...over,
  };
}

function appRoot(over: Record<string, unknown> = { r2_buckets: [{ binding: "BACKUPS", bucket_name: "app-backups" }] }): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-reset-unit-"));
  roots.push(root);
  const config = minimalWranglerConfig(root, over);
  writeFileSync(config.path, config.text);
  return root;
}

function flags(root: string, over: Partial<SharedDbFlags> = {}): SharedDbFlags {
  return { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root, json: false, yes: true, ...over };
}

function context(root: string, io: FakeDbIo, over: Partial<SharedDbFlags> = {}): Promise<DbRunContext> {
  return resolveDbContext(flags(root, over), undefined, { io, host: {} });
}

async function database(root: string, rows: Readonly<Record<string, number>>, dumps: readonly D1BackupSidecar[] = []): Promise<FakeDbIo> {
  const io = createFakeDbIo({ [join(root, ".wrangler", "state", ...STATE, "db.sqlite")]: "" }, { now: fixedNow });
  io.d1Rules.push({
    match: () => true,
    reply: (statement) => {
      if (statement.includes("sqlite_master")) return INVENTORY;
      const count = /^SELECT COUNT\(\*\) AS rows FROM "([^"]+)"$/.exec(statement);
      return count === null ? [] : [{ rows: rows[count[1] ?? ""] ?? 0 }];
    },
  });
  const bucket = createFakeBackupBucket();
  for (const dump of dumps) {
    bucket.objects.set(dump.key, { bytes: dumpBytes });
    await writeSidecar(bucket, dump);
  }
  io.buckets.set("BACKUPS", bucket);
  return io;
}

async function refusal(run: () => unknown): Promise<{ kind: string; message: string }> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliError) return { kind: error.kind, message: error.message };
    throw error;
  }
  throw new Error("expected a CliError, and the call returned");
}

const runReset = async (run: DbRunContext, options: ResetOptions): Promise<ResetOutcome> => executeReset(run, await prepareReset(run, options));

const LIVE = { tasks: 2, _forge_migrations: 1 };

const UNBACKED = "Run `forge db backup` first, or pass --skip-backup-check if this database is genuinely disposable";

describe("prepareReset + executeReset — the pair the CLI confirms between", () => {
  it("refuses a deployed database, naming the bookmark verb that does reach one", async () => {
    const run = await context(appRoot(), createFakeDbIo(), { target: "remote" });
    expect(await refusal(() => runReset(run, { expect: "app-db", skipBackupCheck: false }))).toEqual({
      kind: "invalid-args",
      message:
        "remote cannot be reset from here — return a deployed database to a point in time with `forge db bookmark restore`, or replace it with `wrangler d1 create`",
    });
  });

  it("refuses an expect that does not name this target, removing nothing", async () => {
    const root = appRoot();
    const io = await database(root, LIVE);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "other-db", skipBackupCheck: false }))).message).toBe(
      "--expect other-db does not name this target, which is app-db",
    );
    expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
  });

  it("returns without querying the database when there is no state directory", async () => {
    const io = createFakeDbIo();
    expect(await runReset(await context(appRoot(), io), { expect: "app-db", skipBackupCheck: false })).toEqual({
      database: "app-db",
      rows: 0,
      removed: null,
      backedUpBy: null,
    });
    expect(io.d1Calls).toEqual([]);
  });

  it("removes the state, after releasing its handle, and names the dump whose census matches the live rows", async () => {
    const root = appRoot();
    const state = join(root, ".wrangler", "state", ...STATE);
    const io = await database(root, LIVE, [sidecar()]);
    const run = await context(root, io);

    expect(await runReset(run, { expect: "app-db", skipBackupCheck: false })).toEqual({
      database: "app-db",
      rows: 2,
      removed: state,
      backedUpBy: sidecar().key,
    });
    expect([io.exists(join(state, "db.sqlite")), io.closed.at(-1)]).toEqual([false, join(root, ".wrangler", "state", "v3")]);
  });

  it("counts only the app's own rows toward needing a dump, and reads none of Cloudflare's tables", async () => {
    const root = appRoot();
    const io = await database(root, { _forge_migrations: 3 });
    expect((await runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).backedUpBy).toBeNull();
    expect(io.d1Calls.flatMap((call) => call.statements).some((statement) => statement.includes("_cf_KV"))).toBe(false);
  });

  it("counts every app table in one batch after reading the table list, matching the dump's census", async () => {
    const root = appRoot();
    const io = await database(root, LIVE, [sidecar()]);
    expect(await prepareReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).toMatchObject({
      rows: 2,
      backedUpBy: sidecar().key,
    });
    expect(io.d1Calls.length).toBe(2);
    expect(io.d1Calls[1]?.statements).toEqual(['SELECT COUNT(*) AS rows FROM "_forge_migrations"', 'SELECT COUNT(*) AS rows FROM "tasks"']);
  });

  it("carries what the dump will not reproduce into the plan the confirmation reads", async () => {
    const root = appRoot();
    const hazards = [{ table: "tasks", column: "lane", kind: "escape", count: 1 }] as const;
    const io = await database(root, LIVE, [sidecar({ hazards })]);
    expect((await prepareReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).hazards).toEqual(hazards);
  });

  it("refuses a dump holding a row too long for D1 to restore, and removes nothing", async () => {
    const root = appRoot();
    const dump = sidecar({ hazards: [{ table: "tasks", column: null, kind: "oversized", count: 1 }] });
    const io = await database(root, LIVE, [dump]);
    expect(await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).toEqual({
      kind: "invalid-args",
      message: `${dump.key} does not prove these 2 rows are recoverable:\n  tasks: 1 row(s) whose INSERT is over D1's 100000-byte statement limit, so a restore of this dump should fail\nShorten or split those rows and run \`forge db backup\` again, or pass --skip-backup-check if this database is genuinely disposable`,
    });
    expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
  });

  it("reads only the table list when the database declares no app table, dispatching no count batch", async () => {
    const root = appRoot();
    const io = await database(root, LIVE);
    io.d1Rules.unshift({ match: (statement) => statement.includes("sqlite_master"), reply: INVENTORY.filter((row) => row.name === "_cf_KV") });
    expect(await prepareReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).toMatchObject({ rows: 0, backedUpBy: null });
    expect(io.d1Calls.length).toBe(1);
  });

  it("refuses to reset when the count batch fails, naming both counts, and removes nothing", async () => {
    const root = appRoot();
    const io = await database(root, LIVE, [sidecar()]);
    io.d1Rules.unshift({
      match: (statement) => statement.startsWith("SELECT COUNT(*)"),
      reply: () => {
        throw new Error("D1_ERROR: database is locked");
      },
    });
    expect(await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).toEqual({
      kind: "external",
      message:
        'query `SELECT COUNT(*) AS rows FROM "_forge_migrations"\nSELECT COUNT(*) AS rows FROM "tasks"` against local (app-db) failed:\nD1_ERROR: database is locked',
    });
    expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
  });

  it("refuses to empty a database holding rows when no complete dump exists, naming where it looked", async () => {
    const root = appRoot();
    const io = await database(root, LIVE);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).message).toBe(
      `app-db holds 2 rows and no complete dump of app-db under BACKUPS:d1-backups/${DB_ID}/ — run \`forge db backup\` first`,
    );
    expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
  });

  it("refuses a dump whose census no longer describes the database, naming each table", async () => {
    const root = appRoot();
    const io = await database(root, { tasks: 3, _forge_migrations: 1 }, [sidecar()]);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).message).toBe(
      `${sidecar().key} no longer describes app-db, so it does not prove these 3 rows are recoverable:\n  tasks: the dump holds 2 row(s) and the database now holds 3\n${UNBACKED}`,
    );
  });

  it("refuses a dump older than the window even when its census matches", async () => {
    const root = appRoot();
    const old = sidecar({ takenAt: new Date(fixedNow.getTime() - RESET_DUMP_MAX_AGE_MS - 60_000).toISOString() });
    const io = await database(root, LIVE, [old]);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).message).toContain(
      `it was taken ${old.takenAt}, more than 24 hours ago`,
    );
  });

  it("refuses a dump whose takenAt is not an instant, or lies in the future, even when its census matches", async () => {
    for (const takenAt of ["", "2026-09-11T11:00:00.000Z"]) {
      const root = appRoot();
      const io = await database(root, LIVE, [{ ...sidecar(), takenAt }]);
      expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).message).toContain(
        `its takenAt ${JSON.stringify(takenAt)} is not an instant in the past`,
      );
    }
  });

  it("refuses a sidecar whose dump object is gone, or holds other bytes than it recorded, removing nothing", async () => {
    const bucketOf = (io: FakeDbIo) => io.buckets.get("BACKUPS") as ReturnType<typeof createFakeBackupBucket>;
    for (const [what, alter, reason] of [
      ["gone", (io: FakeDbIo) => bucketOf(io).objects.delete(sidecar().key), `${sidecar().key} is gone from BACKUPS`],
      [
        "truncated",
        (io: FakeDbIo) => bucketOf(io).objects.set(sidecar().key, { bytes: new Uint8Array(4) }),
        `${sidecar().key} holds 4 bytes, but its sidecar recorded 10`,
      ],
      [
        "rewritten",
        (io: FakeDbIo) => bucketOf(io).objects.set(sidecar().key, { bytes: new Uint8Array(10).fill(1) }),
        "the dump's bytes hash to md5",
      ],
    ] as const) {
      const root = appRoot();
      const io = await database(root, LIVE, [sidecar()]);
      alter(io);
      const message = (
        await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false, dump: sidecar().key }))
      ).message;
      expect([what, message.startsWith(`${sidecar().key} no longer describes app-db`), message.includes(reason)]).toEqual([what, true, true]);
      expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
    }
  });

  it("relies on the newest complete dump, passing over one with no sidecar", async () => {
    const root = appRoot();
    const io = await database(root, LIVE, [sidecar()]);
    const newer = backupKey({ databaseId: DB_ID, at: new Date("2026-09-11T09:30:00Z"), bookmark: "local-2" });
    (io.buckets.get("BACKUPS") as ReturnType<typeof createFakeBackupBucket>).objects.set(newer, { bytes: new Uint8Array(1) });
    expect((await runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).backedUpBy).toBe(sidecar().key);
  });

  it("takes the dump --dump names, and refuses one taken from another database", async () => {
    const root = appRoot();
    const named = sidecar({ takenAt: "2026-09-11T08:00:00.000Z" });
    const foreign = sidecar({
      databaseId: "other",
      key: backupKey({ databaseId: "other", at: new Date("2026-09-11T09:00:00Z"), bookmark: "local-3" }),
    });
    const io = await database(root, LIVE, [sidecar(), named, foreign]);
    const run = await context(root, io);

    expect((await prepareReset(run, { expect: "app-db", skipBackupCheck: false, dump: named.key })).backedUpBy).toBe(named.key);
    expect((await refusal(() => prepareReset(run, { expect: "app-db", skipBackupCheck: false, dump: foreign.key }))).message).toBe(
      `app-db holds 2 rows and ${foreign.key} was taken from database other and this target is ${DB_ID}`,
    );
  });

  describe("a standby's dumps, kept apart from the live database's", () => {
    const STANDBY_ID = "standby:app-db-standby";
    const standbyDump = sidecar({
      databaseId: STANDBY_ID,
      key: backupKey({ databaseId: STANDBY_ID, at: new Date("2026-09-11T09:30:00Z"), bookmark: "local-9" }),
    });

    async function both(dumps: readonly D1BackupSidecar[]): Promise<{ root: string; io: FakeDbIo }> {
      const root = appRoot();
      const io = await database(root, LIVE, dumps);
      io.writeText(join(root, ".forge", "standby", "app-db-standby", ".wrangler", "state", ...STATE, "db.sqlite"), "");
      return { root, io };
    }

    it("refuses a standby reset that only the live database's dump would back", async () => {
      const { root, io } = await both([sidecar()]);
      const run = await context(root, io, { target: "standby" });

      expect((await refusal(() => prepareReset(run, { expect: "app-db-standby", skipBackupCheck: false }))).message).toBe(
        `app-db-standby holds 2 rows and no complete dump of app-db-standby under BACKUPS:d1-backups/${STANDBY_ID}/ — run \`forge db backup\` first`,
      );
      expect((await refusal(() => prepareReset(run, { expect: "app-db-standby", skipBackupCheck: false, dump: sidecar().key }))).message).toBe(
        `app-db-standby holds 2 rows and ${sidecar().key} was taken from database ${DB_ID} and this target is ${STANDBY_ID}`,
      );
    });

    it("refuses a live reset that only the standby's dump would back, and relies on it for the standby", async () => {
      const { root, io } = await both([standbyDump]);

      expect((await refusal(async () => prepareReset(await context(root, io), { expect: "app-db", skipBackupCheck: false }))).message).toBe(
        `app-db holds 2 rows and no complete dump of app-db under BACKUPS:d1-backups/${DB_ID}/ — run \`forge db backup\` first`,
      );
      const standby = await context(root, io, { target: "standby" });
      expect((await prepareReset(standby, { expect: "app-db-standby", skipBackupCheck: false })).backedUpBy).toBe(standbyDump.key);
    });
  });

  it("reads the dumps from the bucket --bucket names, and refuses when none is BACKUPS", async () => {
    const root = appRoot({
      r2_buckets: [
        { binding: "ARCHIVE", bucket_name: "a" },
        { binding: "MEDIA", bucket_name: "m" },
      ],
    });
    const io = await database(root, LIVE, [sidecar()]);
    io.buckets.set("ARCHIVE", io.buckets.get("BACKUPS") ?? createFakeBackupBucket());
    io.buckets.delete("BACKUPS");
    const run = await context(root, io);

    expect((await prepareReset(run, { expect: "app-db", skipBackupCheck: false, bucket: "ARCHIVE" })).backedUpBy).toBe(sidecar().key);
    expect((await refusal(() => prepareReset(run, { expect: "app-db", skipBackupCheck: false }))).message).toBe(
      `${join(root, "wrangler.jsonc")} binds no R2 bucket named BACKUPS (it binds ARCHIVE, MEDIA) — declare one in r2_buckets to keep the dumps apart from other data, or pass --bucket`,
    );
  });

  it("refuses a local reset when another environment's database shares the state directory", async () => {
    const root = appRoot({
      env: { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging", database_id: "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" }] } },
    });
    const io = await database(root, LIVE);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: true }))).message).toBe(
      `${join(root, "wrangler.jsonc")} declares 2 d1 databases across its environments (app-db, app-db-staging) and the miniflare state filename is a hash — this tool cannot reset one of several`,
    );
  });

  it("refuses a local reset when an environment binds the same database_name under another id", async () => {
    const root = appRoot({ env: { staging: { d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "id-staging" }] } } });
    const io = await database(root, LIVE);
    expect((await refusal(async () => runReset(await context(root, io), { expect: "app-db", skipBackupCheck: true }))).message).toContain(
      `declares 2 d1 databases across its environments (app-db (${DB_ID}), app-db (id-staging))`,
    );
    expect(io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite"))).toBe(true);
  });

  describe("a second database file in the state directory", () => {
    let own = "";
    beforeAll(async () => {
      own = await localDatabaseFile(DB_ID);
    });
    const secondFile = (state: string) =>
      `${state} holds 2 database files, and a reset removes them all though only app-db was counted, so nothing was removed — ${own} is app-db, and the rest may hold rows, such as those of an earlier database_id: move or delete old.sqlite. Then run \`forge db reset\` again`;

    async function counted(rows: Readonly<Record<string, number>>, dumps: readonly D1BackupSidecar[] = []) {
      const root = appRoot();
      const state = join(root, ".wrangler", "state", ...STATE);
      const io = await database(root, rows, dumps);
      io.remove(join(state, "db.sqlite"));
      io.writeText(join(state, own), "");
      return { root, state, io };
    }

    it("names a local database's file as miniflare does", async () => {
      expect([await localDatabaseFile("id-one"), await localDatabaseFile("id-two")].sort()).toEqual([
        "1c3be7c85ef908bfeef9e993a2fffb51ae482fce70a0c55ed69ef247c939ab55.sqlite",
        "d92668aa867c2e7bec579e57c1100bdd49aa1567912e5a5c0bf85eb6cd99776a.sqlite",
      ]);
    });

    it("says it cannot tell the files apart when none has the expected name", async () => {
      const root = appRoot();
      const io = await database(root, {});
      io.writeText(join(root, ".wrangler", "state", ...STATE, "old.sqlite"), "");
      expect((await refusal(async () => prepareReset(await context(root, io), { expect: "app-db", skipBackupCheck: true }))).message).toContain(
        "none of them has the name expected for app-db, so check what each holds before you move or delete one: db.sqlite, old.sqlite",
      );
    });

    it("refuses before the prompt, whatever --skip-backup-check says, naming the files and removing none", async () => {
      const { root, state, io } = await counted({});
      io.writeText(join(state, "old.sqlite"), "");
      const run = await context(root, io);

      expect(await refusal(() => prepareReset(run, { expect: "app-db", skipBackupCheck: true }))).toEqual({
        kind: "invalid-args",
        message: secondFile(state),
      });
      expect(io.exists(join(state, "old.sqlite"))).toBe(true);
    });

    it("sees the file the count itself creates for a changed database_id beside the old one", async () => {
      const { root, state, io } = await counted({});
      io.remove(join(state, own));
      io.writeText(join(state, "old.sqlite"), "");
      io.d1Rules.unshift({
        match: (statement) => {
          if (statement.includes("sqlite_master")) io.writeText(join(state, own), "");
          return false;
        },
        reply: [],
      });
      const run = await context(root, io);
      expect((await refusal(() => prepareReset(run, { expect: "app-db", skipBackupCheck: false }))).message).toBe(secondFile(state));
    });

    it("refuses under the lock when the file appears after the check, removing nothing and giving the lock back", async () => {
      const { root, state, io } = await counted(LIVE, [sidecar()]);
      const run = await context(root, io);
      const plan = await prepareReset(run, { expect: "app-db", skipBackupCheck: false });
      io.writeText(join(state, "old.sqlite"), "");

      expect((await refusal(() => executeReset(run, plan))).message).toBe(secondFile(state));
      expect([io.exists(join(state, own)), io.exists(join(state, "old.sqlite")), io.exists(join(root, ".forge", "db-apply.lock"))]).toEqual([
        true,
        true,
        false,
      ]);
    });

    it("counts neither miniflare's own metadata file nor a database's -wal and -shm files", async () => {
      const root = appRoot();
      const state = join(root, ".wrangler", "state", ...STATE);
      const io = await database(root, {});
      for (const name of ["db.sqlite-wal", "db.sqlite-shm", "metadata.sqlite", "metadata.sqlite-wal"]) io.writeText(join(state, name), "");
      expect((await runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false })).removed).toBe(state);
    });
  });

  it("refuses to remove the state when the row count moved after the check, between the pair, removing nothing", async () => {
    const root = appRoot();
    const live = { ...LIVE };
    const io = await database(root, live, [sidecar()]);
    const run = await context(root, io);
    const plan = await prepareReset(run, { expect: "app-db", skipBackupCheck: false });
    live.tasks = 3;

    expect(await refusal(() => executeReset(run, plan))).toEqual({
      kind: "invalid-args",
      message: "app-db holds 3 rows where 2 were checked before the confirmation, so nothing was removed — run `forge db reset` again",
    });
    expect([io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite")), io.exists(join(root, ".forge", "db-apply.lock"))]).toEqual([
      true,
      false,
    ]);
  });

  it("refuses to remove the state while another run holds the apply lock, counting and removing nothing", async () => {
    const root = appRoot();
    const io = await database(root, LIVE, [sidecar()]);
    const run = await context(root, io);
    const plan = await prepareReset(run, { expect: "app-db", skipBackupCheck: false });
    const lock = join(root, ".forge", "db-apply.lock");
    const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() });
    io.files.set(lock, held);
    const calls = io.d1Calls.length;

    expect((await refusal(() => executeReset(run, plan))).message).toStartWith(`Another forge db command holds ${lock} (pid 4242`);
    expect([io.exists(join(root, ".wrangler", "state", ...STATE, "db.sqlite")), io.d1Calls.length, io.files.get(lock)]).toEqual([
      true,
      calls,
      held,
    ]);
  });

  it("claims the apply lock as `reset`, and gives it back once the state is removed", async () => {
    const root = appRoot();
    const io = await database(root, LIVE, [sidecar()]);
    await runReset(await context(root, io), { expect: "app-db", skipBackupCheck: false });
    expect([io.lockVerbs, io.exists(join(root, ".forge", "db-apply.lock"))]).toEqual([["reset"], false]);
  });

  it("empties an unbacked database when skipBackupCheck says so, and reports no dump", async () => {
    const root = appRoot();
    const io = await database(root, LIVE);
    expect(await runReset(await context(root, io), { expect: "app-db", skipBackupCheck: true })).toEqual({
      database: "app-db",
      rows: 2,
      removed: join(root, ".wrangler", "state", ...STATE),
      backedUpBy: null,
    });
  });
});
