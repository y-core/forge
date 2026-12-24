import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { INVENTORY_SELECT } from "../../../storage/db/schema";
import type { SchemaObject } from "../../../storage/db/types";
import { CfApiClientError } from "../../cf/api/types";
import type { WranglerConfig } from "../../cf/types";
import { CliError } from "../../cli/errors";
import { stylePlain } from "../../term/color";
import { cfEnvelope, cfRefusal, composed, createFakeDbIo, onStdin, REMOTE_AUTH, schemaModelRows } from "../db.fixture";
import type { FakeDbIo, FakeRestCall } from "../db.fixture";
import { appHome } from "../home";
import { formatComposeHeader } from "../schema/header";
import type { DbConfig, DbRunContext, Home, LintFinding, Place } from "../types";
import { lintPendingMigrations, readWranglerHistory, runMigrate } from "./apply";
import { RECORDED_CHECKSUM_SELECT, recordMigrationSql } from "./checksum";
import { migrationChecksum, migrationsDigest } from "./files";
import { schemaFingerprint } from "./fingerprint";
import type { TargetFacts } from "./types";

const fixedNow = new Date("2026-09-11T10:00:00Z");
const MIGRATIONS = "/app/config/db/migrations";
const LOCK = "/app/.forge/db-apply.lock";

const fixedInit = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;");
const fixedNext = composed("CREATE TABLE notes (id INTEGER PRIMARY KEY) STRICT;");
const fixedDrop = composed("DROP TABLE users;");
const initSha = migrationChecksum(fixedInit);
const wrongSha = migrationChecksum(stamped(fixedNext, "wrong"));
const dropSha = migrationChecksum(fixedDrop);

function wranglerConfig(): WranglerConfig {
  return {
    name: "app",
    compatibility_date: "2026-01-01",
    d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" }],
  } as WranglerConfig;
}

function dbConfig(place: Place): DbConfig {
  return {
    root: "/app",
    configPath: "/app/wrangler.jsonc",
    config: wranglerConfig(),
    env: null,
    entry: {
      binding: "DB",
      databaseName: "app-db",
      databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
      previewDatabaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5b",
    },
    target: { place, database: null },
  };
}

function context(files: Record<string, string>, place: Place = "local"): { run: DbRunContext; io: FakeDbIo; out: string[] } {
  const config = dbConfig(place);
  const home = appHome(config, REMOTE_AUTH);
  const io = createFakeDbIo(files, { now: fixedNow, homes: [home] });
  const out: string[] = [];
  const run: DbRunContext = { config, home, io, host: {}, json: false, yes: true, style: stylePlain, print: (line) => out.push(line) };
  return { run, io, out };
}

const OPTIONS = { dryRun: false, bookmark: true, rehearse: false };

const INVENTORY = [{ type: "table", name: "users", tbl_name: "users", sql: fixedInit }];
const actualFingerprint = schemaFingerprint([{ type: "table", name: "users", tblName: "users", sql: fixedInit }]);

function sentSql(body: string | null): { batch: string[] | null; sql: string | null } {
  const parsed = JSON.parse(body ?? "{}") as { sql?: string; batch?: { sql: string }[] };
  return { batch: parsed.batch?.map((statement) => statement.sql) ?? null, sql: parsed.sql ?? null };
}

function refuseOverRest(io: FakeDbIo, matches: (sql: string) => boolean, reply: () => Response): void {
  io.restRules.unshift({
    match: (url, init) => {
      if (!url.endsWith("/query")) return false;
      const sent = sentSql(typeof init?.body === "string" ? init.body : null);
      return (sent.batch ?? [sent.sql ?? ""]).some(matches);
    },
    reply,
  });
}

const isFileApply = (file: string) => (sql: string) => sql.includes(file);

function stamped(body: string, baseline: string): string {
  return `${formatComposeHeader({ desired: {}, baseline, forge: "test" }, body)}${body}`;
}

const stampedInit = stamped(fixedInit, migrationsDigest([]));

const noTable = () => {
  throw new Error("no such table: _forge_migrations");
};

function wire(io: FakeDbIo, recorded: Record<string, unknown>[] | null = null): void {
  io.d1Rules.push(
    { match: (statement) => statement === RECORDED_CHECKSUM_SELECT, reply: () => recorded ?? (noTable() as never) },
    { match: (statement) => statement === INVENTORY_SELECT, reply: INVENTORY },
  );
  io.restRules.push({
    match: (url) => url.includes("/time_travel/bookmark"),
    reply: () => cfEnvelope({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1" }),
  });
}

const targetCalls = (io: FakeDbIo) => io.d1Calls.filter((call) => !call.home.startsWith("scratch:"));

function verbOf(statements: readonly string[], source: string | null): string {
  if (source !== null) return `stage:${source.split("/").at(-1)}`;
  if (statements[0] === RECORDED_CHECKSUM_SELECT) return "read-recorded";
  if (statements[0] === INVENTORY_SELECT) return "read-inventory";
  if (statements[0]?.startsWith("SELECT name FROM ")) return "read-history";
  return "write";
}

const apiCalls = (io: FakeDbIo) => io.restCalls.filter((call) => call.url.startsWith("https://api.cloudflare.com/"));

function restVerb(io: FakeDbIo, call: FakeRestCall): string {
  if (call.url.includes("/time_travel/bookmark")) return "bookmark";
  const sent = sentSql(call.body);
  if (sent.batch !== null) return verbOf(sent.batch, null);
  const staged = [...io.files].find(([path, text]) => path.includes("/.forge/scratch/") && text === sent.sql)?.[0];
  return staged === undefined ? "write" : `stage:${staged.split("/").at(-1)}`;
}

function trace(io: FakeDbIo): string[] {
  return [...apiCalls(io).map((call) => restVerb(io, call)), ...targetCalls(io).map((call) => verbOf(call.statements, call.source))];
}

const writes = (io: FakeDbIo) => [
  ...apiCalls(io)
    .filter((call) => restVerb(io, call) === "write")
    .map((call) => sentSql(call.body).sql ?? ""),
  ...targetCalls(io)
    .filter((call) => verbOf(call.statements, call.source) === "write")
    .map((call) => call.statements.join("\n")),
];

describe("runMigrate()", () => {
  it("applies every pending migration, then records the checksum and certifies the fingerprint", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome.applied).toEqual(["0001_init", "0002_next"]);
    expect(outcome.skipped).toEqual([]);
    expect(outcome.dryRun).toBe(false);
    expect(outcome.bookmark).toBe(undefined);
    expect(trace(io)).toEqual([
      "read-recorded",
      "read-inventory",
      "write",
      "stage:0001_init.sql",
      "stage:0002_next.sql",
      "read-inventory",
      "write",
    ]);
    expect(out).toEqual([]);
  });

  it("stages each migration's SQL with its own INSERT into _forge_migrations, in one file", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);

    await runMigrate(run, OPTIONS);

    const migration = { name: "0001_init", version: 1, path: "", sha256: migrationChecksum(fixedInit), sql: fixedInit, stamp: null };
    expect(io.files.get("/app/.forge/scratch/migrate/0001_init.sql")).toBe(
      `${fixedInit.trimEnd()}\n${recordMigrationSql(migration, fixedNow.getTime())}`,
    );
  });

  it("terminates a body whose last statement omits its semicolon before appending the history row", async () => {
    const unterminated = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT");
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: unterminated });
    wire(io);

    await runMigrate(run, OPTIONS);

    const staged = io.files.get("/app/.forge/scratch/migrate/0001_init.sql") ?? "";
    expect(staged.startsWith(`${unterminated.trimEnd()}\n;\nINSERT INTO _forge_migrations`)).toBe(true);
  });

  it("creates the companion tables in one write before staging the first migration", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);

    await runMigrate(run, OPTIONS);

    const [companions] = writes(io);
    expect((companions ?? "").includes("CREATE TABLE IF NOT EXISTS _forge_migrations")).toBe(true);
    expect((companions ?? "").includes("CREATE TABLE IF NOT EXISTS _forge_seed_history")).toBe(true);
    expect(writes(io).at(-1)?.startsWith("UPDATE _forge_migrations SET fingerprint")).toBe(true);
  });

  it("reads the applied names out of _forge_migrations when it exists", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null }]);

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
  });

  it("says the database is up to date and writes only the companion tables when nothing is pending", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: actualFingerprint }]);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome).toEqual({ applied: [], skipped: [], dryRun: false });
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "write"]);
    expect(out).toEqual(["app-db (local) is up to date — 1 migration(s) applied"]);
  });

  it("lists what a dry run would apply and writes nothing, not even the lock", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);

    const outcome = await runMigrate(run, { ...OPTIONS, dryRun: true });

    expect(outcome).toEqual({ applied: [], skipped: [], pending: ["0001_init"], dryRun: true });
    expect(trace(io)).toEqual(["read-recorded", "read-inventory"]);
    expect(out).toEqual(["would apply 1 to app-db (local): 0001_init"]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  for (const place of ["local", "standby", "remote", "preview"] as const) {
    it(`refuses a lint finding on ${place} before it writes anything, with no option that passes it`, async () => {
      const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedDrop }, place);
      wire(io);

      await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
        "1 lint finding(s) in the pending migrations, so nothing was applied:\n/app/config/db/migrations/0001_init.sql:3 drop-no-if-exists [forge-db-drop-if-exists] — DROP without IF EXISTS fails the whole migration when the object is already gone — write DROP … IF EXISTS",
      );
      expect(trace(io)).toEqual(["read-recorded", "read-inventory"]);
    });
  }

  it("lints only the pending files, so a rule added since cannot abort an apply over an applied one", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedDrop, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: dropSha, applied_at: 1, fingerprint: null }]);

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
  });

  const uncomposed: [string, string][] = [
    ["with no compose stamp", "CREATE TABLE strays (id INTEGER PRIMARY KEY) STRICT;\n"],
    ["whose body digest fails", `${fixedInit}SELECT 1;\n`],
  ];
  for (const [what, sql] of uncomposed) {
    it(`refuses a pending migration ${what} before anything is staged`, async () => {
      const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: sql });
      wire(io);

      const refusal = runMigrate(run, OPTIONS);
      await expect(refusal).rejects.toThrow("app-db (local) has 1 pending migration(s) compose did not write");
      await expect(refusal).rejects.toThrow(
        /\/app\/config\/db\/migrations\/0001_init\.sql:\d generated-edited \[forge-db-migration-composed\] — .*compose/,
      );
      expect(trace(io).filter((step) => step.startsWith("stage:"))).toEqual([]);
    });
  }

  it("applies over an unstamped migration the target already holds, judging it by its recorded checksum", async () => {
    const raw = "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;\n";
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: raw, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: migrationChecksum(raw), applied_at: 1, fingerprint: null }]);

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
  });

  it("refuses the same unstamped migration on a fresh target, with no exemption for an early file", async () => {
    const raw = "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;\n";
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: raw, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow("0001_init.sql:1 generated-edited");
    expect(trace(io).filter((step) => step.startsWith("stage:"))).toEqual([]);
  });

  it("refuses to apply over an applied migration whose file is gone, naming it", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: dropSha, applied_at: 1, fingerprint: null }]);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow("app-db (local) has applied migrations that are no longer on disk:\n  0001_init");
    expect(trace(io).filter((step) => step === "write" || step.startsWith("stage:"))).toEqual([]);
  });

  it("refuses an applied migration whose file was edited since, before any write, releasing the lock", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [{ name: "0001_init", sha256: "old-hash", applied_at: 1, fingerprint: null }]);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      "app-db (local) has applied migrations whose files were edited after they were applied:\n  0001_init\nRestore each file from version control to the bytes _forge_migrations recorded, or reset the database; forge will not apply over an edited history.",
    );
    expect(trace(io)).not.toContain("stage:0001_init.sql");
    expect(io.files.has(LOCK)).toBe(false);
  });

  const STALE = [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: "stale" }];
  const DRIFT_REFUSAL = (place: Place) =>
    `app-db (${place}) schema fingerprint ${actualFingerprint} is not the stale the last apply certified — either the schema was changed outside the migrations, or an earlier batch part-applied, which no apply resumes. Inspect with \`forge db migrate status\`, then restore the database to the schema its migrations describe — \`forge db bookmark restore\` on a deployed one, \`forge db reset\` and \`forge db restore\` on a local one — and run again; nothing passes this check.`;

  for (const place of ["local", "remote"] as const) {
    it(`refuses a schema fingerprint that moved since the last apply certified it on ${place}, with a migration pending or not`, async () => {
      for (const files of [
        { [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext },
        { [`${MIGRATIONS}/0001_init.sql`]: fixedInit },
      ]) {
        const { run, io } = context(files, place);
        wire(io, STALE);

        await expect(runMigrate(run, OPTIONS)).rejects.toThrow(DRIFT_REFUSAL(place));
        expect(trace(io).filter((step) => step === "write" || step.startsWith("stage:"))).toEqual([]);
      }
    });
  }

  it("applies over a fingerprint that matches the last one certified", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: actualFingerprint }]);

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
  });

  it("certifies a fingerprint never certified before when there is nothing to apply", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null }]);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome).toEqual({ applied: [], skipped: [], dryRun: false });
    expect(writes(io).at(-1)).toBe(
      `UPDATE _forge_migrations SET fingerprint = '${actualFingerprint}' WHERE id = (SELECT id FROM _forge_migrations ORDER BY id DESC LIMIT 1)`,
    );
    expect(out).toEqual([`certified the schema fingerprint as ${actualFingerprint}`, "app-db (local) is up to date — 1 migration(s) applied"]);
  });

  it("certifies nothing when no migration is applied, since the fingerprint rides on the last one", async () => {
    const { run, io, out } = context({}, "local");
    io.mkdir(MIGRATIONS);
    wire(io, []);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome).toEqual({ applied: [], skipped: [], dryRun: false });
    expect(writes(io).filter((sql) => sql.includes("SET fingerprint"))).toEqual([]);
    expect(out).toEqual(["app-db (local) is up to date — 0 migration(s) applied"]);
  });

  it("passes the fingerprint check when none was ever certified", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null }]);

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
  });

  it("refuses a pending generated migration stamped against another history, and names the restamp", async () => {
    const wrong = stamped(fixedNext, "wrong");
    const digest = migrationsDigest([{ name: "0001_init", sha256: initSha }]);
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_schema.sql`]: wrong });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null }]);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      `app-db (local): 1 pending generated migration(s) were composed against a different migration history than is now on disk:\n  0002_schema (stamped wrong, on disk ${digest.slice(0, 12)})\nCompose again, or once the files before it are correct, restamp with \`forge db migrate compose --restamp 0002_schema\`.`,
    );
    expect(trace(io)).not.toContain("stage:0002_schema.sql");
  });

  it("applies a generated migration stamped against the history on disk, and one with no baseline", async () => {
    const digest = migrationsDigest([{ name: "0001_init", sha256: initSha }]);
    for (const sql of [stamped(fixedNext, digest), stamped(fixedNext, "")]) {
      const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_schema.sql`]: sql });
      wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null }]);

      expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_schema"]);
    }
  });

  it("warns, and does not refuse, when the mis-stamped migration is already applied", async () => {
    const wrong = stamped(fixedNext, "wrong");
    const digest = migrationsDigest([{ name: "0001_init", sha256: initSha }]);
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_schema.sql`]: wrong });
    wire(io, [
      { name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null },
      { name: "0002_schema", sha256: wrongSha, applied_at: 1, fingerprint: actualFingerprint },
    ]);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome).toEqual({ applied: [], skipped: [], dryRun: false });
    expect(io.logs).toEqual([
      `warning: 0002_schema (stamped wrong, on disk ${digest.slice(0, 12)}) was composed against a different migration history than is now on disk, and is already applied here`,
    ]);
  });

  it("leaves a mis-stamped migration past the --to cut unchecked", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit, [`${MIGRATIONS}/0002_schema.sql`]: stamped(fixedNext, "wrong") });
    wire(io);

    const outcome = await runMigrate(run, { ...OPTIONS, to: "0001" });

    expect(outcome.applied).toEqual(["0001_init"]);
    expect(outcome.skipped).toEqual(["0002_schema"]);
    expect(io.logs).toEqual([]);
  });

  it("stops applying at the --to cut and reports the rest as skipped", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext });
    wire(io);

    const outcome = await runMigrate(run, { ...OPTIONS, to: "0001" });

    expect(outcome.applied).toEqual(["0001_init"]);
    expect(outcome.skipped).toEqual(["0002_next"]);
    expect(trace(io)).not.toContain("stage:0002_next.sql");
  });

  it("takes the apply lock against the app's own home", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    let heldDuringApply = false;
    io.d1Rules.push(
      { match: (statement) => statement === RECORDED_CHECKSUM_SELECT, reply: () => noTable() as never },
      { match: (statement) => statement === INVENTORY_SELECT, reply: [] },
      {
        match: (statement) => statement.includes("CREATE TABLE users"),
        reply: () => {
          heldDuringApply = io.files.has(LOCK);
          return [];
        },
      },
    );

    await runMigrate(run, OPTIONS);

    expect(heldDuringApply).toBe(true);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("captures a Time Travel bookmark before a deployed apply and prints the undo", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);

    const outcome = await runMigrate(run, OPTIONS);

    expect(outcome.bookmark).toEqual({
      bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1",
      restoreCommand:
        "forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
    });
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "write", "bookmark", "stage:0001_init.sql", "read-inventory", "write"]);
    expect(out).toEqual([
      "undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
    ]);
  });

  it("skips the bookmark when the run said not to capture one", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);

    expect((await runMigrate(run, { ...OPTIONS, bookmark: false })).bookmark).toBe(undefined);
    expect(trace(io)).not.toContain("bookmark");
    expect(out).toEqual([]);
  });

  it("never captures a bookmark for a local database, which has no Time Travel", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);

    await runMigrate(run, OPTIONS);

    expect(trace(io)).not.toContain("bookmark");
  });

  it("releases the lock and repeats the undo when the apply fails part way", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);
    refuseOverRest(io, isFileApply("INSERT INTO _forge_migrations"), () => cfRefusal(7500, "boom"));

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      "loading /app/.forge/scratch/migrate/0001_init.sql against remote (app-db) failed: HTTP 400, Cloudflare error 7500",
    );
    expect(io.files.has(LOCK)).toBe(false);
    expect(out).toEqual([
      "undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
      "the database may be part-migrated — undo with: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
    ]);
  });

  it("prints no part-migrated line when the companion tables are refused, since the bookmark is not yet taken", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);
    refuseOverRest(
      io,
      (sql) => sql.includes("CREATE TABLE IF NOT EXISTS _forge_migrations"),
      () => cfRefusal(10000, "Authentication error"),
    );

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      "the API token cannot write D1 — add Account → D1 → Edit to it, then run again. Nothing was applied.",
    );
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "write"]);
    expect(out).toEqual([]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("repeats the undo when a later migration fails after an earlier one applied under the bookmark", async () => {
    const { run, io, out } = context(
      { [`${MIGRATIONS}/0001_init.sql`]: stampedInit, [`${MIGRATIONS}/0002_next.sql`]: stamped(fixedNext, "") },
      "remote",
    );
    wire(io);
    refuseOverRest(io, isFileApply("CREATE TABLE notes"), () => cfRefusal(7500, "boom"));

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      "loading /app/.forge/scratch/migrate/0002_next.sql against remote (app-db) failed: HTTP 400, Cloudflare error 7500",
    );
    expect(trace(io)).toContain("stage:0001_init.sql");
    expect(out).toEqual([
      "undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
      "the database may be part-migrated — undo with: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
    ]);
  });

  it("claims the target's lock as `apply`", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);

    await runMigrate(run, OPTIONS);
    expect(io.lockVerbs).toContain("apply");
  });

  it("refuses to start while another apply holds the lock", async () => {
    const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() });
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [LOCK]: held });
    wire(io);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(`Another forge db command holds ${LOCK} (pid 4242, since 2026-09-11T10:00:00.000Z)`);
  });

  it("writes nothing to stdout in JSON mode, sending the undo line to stderr", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    run.json = true;
    wire(io);

    await runMigrate(run, OPTIONS);

    expect({ out, logs: io.logs }).toEqual({
      out: [],
      logs: [
        "undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
      ],
    });
  });

  it("names the undo on stderr in JSON mode when a later migration fails after an earlier one applied", async () => {
    const { run, io, out } = context(
      { [`${MIGRATIONS}/0001_init.sql`]: stampedInit, [`${MIGRATIONS}/0002_next.sql`]: stamped(fixedNext, "") },
      "remote",
    );
    run.json = true;
    wire(io);
    refuseOverRest(io, isFileApply("CREATE TABLE notes"), () => cfRefusal(7500, "boom"));

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow("0002_next.sql against remote (app-db) failed: HTTP 400, Cloudflare error 7500");
    expect({ out, logs: io.logs }).toEqual({
      out: [],
      logs: [
        "undo: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
        "the database may be part-migrated — undo with: forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'",
      ],
    });
  });

  it("rehearses before the deployed confirmation and every write, so a refused rehearsal leaves the target untouched", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    run.yes = false;
    wire(io);

    await expect(onStdin(run.io, false, "", () => runMigrate(run, { ...OPTIONS, rehearse: true }))).rejects.toThrow(
      "--rehearse restores a dump into a local scratch database, and remote is deployed",
    );
    expect(trace(io)).toEqual(["read-recorded", "read-inventory"]);
  });

  it("does not rehearse on a dry run, and says so", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);

    const outcome = await runMigrate(run, { ...OPTIONS, dryRun: true, rehearse: true });

    expect({ dryRun: outcome.dryRun, out, trace: trace(io) }).toEqual({
      dryRun: true,
      out: ["would apply 1 to app-db (remote): 0001_init", "--rehearse restores a dump and applies to it, so a dry run does not rehearse"],
      trace: ["read-recorded", "read-inventory"],
    });
  });

  it("refuses a deployed apply that was not confirmed and has no terminal to ask at", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    run.yes = false;
    wire(io);

    await expect(onStdin(run.io, false, "", () => runMigrate(run, OPTIONS))).rejects.toThrow(
      "Refusing to migrate app-db (remote) without a terminal to confirm at: 0001_init.\nMigrations are forward-only; the undo is `forge db bookmark restore`. Pass --yes to say so deliberately.",
    );
  });

  it("names the local undo when the deployed database is not the one being migrated", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit }, "standby");
    run.yes = false;
    wire(io);

    await expect(onStdin(run.io, false, "", () => runMigrate(run, OPTIONS))).rejects.toThrow(
      "Refusing to migrate app-db (standby) without a terminal to confirm at: 0001_init.\nMigrations are forward-only; the undo is `forge db reset` and `forge db restore`. Pass --yes to say so deliberately.",
    );
  });

  it("writes nothing and releases the lock when the deployed confirmation is declined", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    run.yes = false;
    wire(io);

    await expect(onStdin(run.io, false, "", () => runMigrate(run, OPTIONS))).rejects.toThrow(
      "Refusing to migrate app-db (remote) without a terminal to confirm at: 0001_init.",
    );
    expect(writes(io)).toEqual([]);
    expect(trace(io)).not.toContain("stage:0001_init.sql");
    expect(trace(io)).not.toContain("bookmark");
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("holds the lock over every write, the companion tables included, and removes it after", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io);
    const heldWhileWriting: boolean[] = [];
    io.d1Rules.unshift({
      match: (statement) => statement.includes("CREATE TABLE IF NOT EXISTS _forge_migrations") || statement.includes("UPDATE _forge_migrations"),
      reply: () => {
        heldWhileWriting.push(io.files.has(LOCK));
        return [];
      },
    });

    await runMigrate(run, OPTIONS);

    expect(heldWhileWriting).toEqual([true, true]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("refuses a generated migration edited since compose, naming the file", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_schema.sql`]: `${stamped(fixedInit, "")}SELECT 1;` });
    wire(io);

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
      "app-db (local) has 1 pending migration(s) compose did not write, or that were edited after it wrote them, so nothing was applied:\n/app/config/db/migrations/0001_schema.sql:2 generated-edited [forge-db-migration-composed] — a generated migration was edited after compose wrote it — edit schema.sql and compose again",
    );
    expect(trace(io)).not.toContain("stage:0001_schema.sql");
  });

  it("asks nothing before a local apply", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    run.yes = false;
    wire(io);

    expect((await onStdin(run.io, false, "", () => runMigrate(run, OPTIONS))).value.applied).toEqual(["0001_init"]);
  });
});

const ANALYSIS = "scratch:compose-analysis";
const APPLIED_INIT = { name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: null };
const DROP_USERS = "DROP TABLE IF EXISTS users;";
const REBUILD_USERS = [
  'CREATE TABLE "_forge_new_users" (id INTEGER PRIMARY KEY) STRICT;',
  'INSERT INTO "_forge_new_users" (id) SELECT id FROM "users";',
  'DROP TABLE "users";',
  'ALTER TABLE "_forge_new_users" RENAME TO "users";',
].join("\n");

function usersRows(columns: readonly string[]) {
  return {
    inventory: [
      {
        type: "table",
        name: "users",
        tbl_name: "users",
        sql: `CREATE TABLE users (${columns.map((name) => `${name} ${name === "id" ? "INTEGER PRIMARY KEY" : "TEXT"}`).join(", ")}) STRICT`,
      },
    ],
    columns: columns.map((name, cid) => ({
      tbl: "users",
      cid,
      name,
      type: name === "id" ? "INTEGER" : "TEXT",
      notnull: 0,
      dflt_value: null,
      pk: name === "id" ? 1 : 0,
      hidden: 0,
    })),
  };
}

function analyzedAs(io: FakeDbIo, marker: string, before: ReturnType<typeof usersRows> | null, after: ReturnType<typeof usersRows> | null): void {
  const staged = () => io.d1Calls.some((call) => call.home === ANALYSIS && call.statements.some((statement) => statement.includes(marker)));
  io.d1Rules.unshift({
    match: (_statement, home) => home.label === ANALYSIS,
    reply: (statement) => schemaModelRows(statement, (staged() ? after : before) ?? {}),
  });
}

function answerOn(db: Database, statement: string): Record<string, unknown>[] {
  if (/^\s*(?:SELECT|WITH)\b/i.test(statement)) return db.query(statement).all() as Record<string, unknown>[];
  db.exec(statement);
  return [];
}

const stagedForApply = (io: FakeDbIo) => [...io.files.keys()].filter((path) => path.startsWith("/app/.forge/scratch/migrate/"));

describe("runMigrate() — the migration analysis", () => {
  const files = (next: string) => ({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: next });
  const unapproved = "0002_next does not match the lines compose wrote for it on app-db";

  for (const place of ["local", "remote"] as const) {
    it(`refuses a drop no line approves on ${place}, before any bookmark, staged migration or history row`, async () => {
      const { run, io } = context(files(composed(DROP_USERS)), place);
      wire(io, [APPLIED_INIT]);
      analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

      await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
        `${unapproved} (${place}), so nothing was applied:\n  drops table "users" — no \`-- forge:drops table "users"\` line approves it`,
      );
      expect(trace(io)).toEqual(["read-recorded", "read-inventory"]);
      expect(io.restCalls.some((call) => call.url.includes("/time_travel/"))).toBe(false);
      expect(stagedForApply(io)).toEqual([]);
    });

    it(`applies the same drop on ${place} once its line approves it`, async () => {
      const { run, io } = context(files(composed(`-- forge:drops table "users"\n${DROP_USERS}`)), place);
      wire(io, [APPLIED_INIT]);
      analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

      expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
    });
  }

  for (const place of ["local", "remote"] as const) {
    it(`refuses a rebuild that drops a column with no line on ${place}, and applies it with one`, async () => {
      const refused = context(files(composed(REBUILD_USERS)), place);
      wire(refused.io, [APPLIED_INIT]);
      analyzedAs(refused.io, "_forge_new_users", usersRows(["id", "nickname"]), usersRows(["id"]));
      await expect(runMigrate(refused.run, OPTIONS)).rejects.toThrow(
        `${unapproved} (${place}), so nothing was applied:\n  drops column "users"."nickname" — no \`-- forge:drops column "users"."nickname"\` line approves it`,
      );
      expect(trace(refused.io)).toEqual(["read-recorded", "read-inventory"]);
      expect(stagedForApply(refused.io)).toEqual([]);

      const approved = context(files(composed(`-- forge:drops column "users"."nickname"\n${REBUILD_USERS}`)), place);
      wire(approved.io, [APPLIED_INIT]);
      analyzedAs(approved.io, "_forge_new_users", usersRows(["id", "nickname"]), usersRows(["id"]));
      expect((await runMigrate(approved.run, OPTIONS)).applied).toEqual(["0002_next"]);
    });
  }

  it("lists each pending file in the deployed confirmation with the approved drops it makes, and a file that makes none by name alone", async () => {
    const { run, io } = context(
      { ...files(composed(`-- forge:drops table "users"\n${DROP_USERS}`)), [`${MIGRATIONS}/0003_notes.sql`]: fixedNext },
      "remote",
    );
    run.yes = false;
    wire(io, [APPLIED_INIT]);
    analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

    await expect(onStdin(run.io, false, "", () => runMigrate(run, OPTIONS))).rejects.toThrow(
      'Refusing to migrate app-db (remote) without a terminal to confirm at: 0002_next (drops table "users"), 0003_notes.\nMigrations are forward-only; the undo is `forge db bookmark restore`. Pass --yes to say so deliberately.',
    );
    expect(stagedForApply(io)).toEqual([]);
    expect(io.restCalls.some((call) => call.url.includes("/time_travel/"))).toBe(false);
  });

  it("refuses the same unapproved drop under --dry-run, as the real run would", async () => {
    const { run, io } = context(files(composed(DROP_USERS)));
    wire(io, [APPLIED_INIT]);
    analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

    await expect(runMigrate(run, { ...OPTIONS, dryRun: true })).rejects.toThrow(`${unapproved} (local), so nothing was applied`);
  });

  it("builds no copy when nothing is pending", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [APPLIED_INIT]);

    await runMigrate(run, OPTIONS);

    expect(io.d1Calls.some((call) => call.home === ANALYSIS)).toBe(false);
  });

  it("refuses a remote target whose inventory D1 cannot read, with the refusal's status and code, building no copy", async () => {
    const { run, io } = context(files(composed(DROP_USERS)), "remote");
    wire(io, [APPLIED_INIT]);
    refuseOverRest(
      io,
      (sql) => sql === INVENTORY_SELECT,
      () => cfRefusal(7500, "D1_ERROR: not authorized: SQLITE_AUTH"),
    );

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow("failed: HTTP 400, Cloudflare error 7500");
    expect(io.d1Calls.some((call) => call.home === ANALYSIS)).toBe(false);
  });

  it("refuses a local target it cannot open, with the open error, building no copy", async () => {
    const { run, io } = context(files(composed(DROP_USERS)));
    io.d1 = () => Promise.reject(new Error("SQLITE_CANTOPEN: unable to open database file"));

    await expect(runMigrate(run, OPTIONS)).rejects.toThrow("SQLITE_CANTOPEN");
    expect(stagedForApply(io)).toEqual([]);
  });
});

describe("lintPendingMigrations()", () => {
  const files = (next: string) => ({ [`${MIGRATIONS}/0001_init.sql`]: composed("DELETE FROM users;"), [`${MIGRATIONS}/0002_next.sql`]: next });

  it("judges only the files the target does not hold, so an applied one a rule now fails is not reported", async () => {
    const { run, io } = context(files(fixedNext));
    wire(io, [{ ...APPLIED_INIT, sha256: migrationChecksum(composed("DELETE FROM users;")) }]);

    expect(await lintPendingMigrations(run)).toEqual({ pending: ["0002_next"], findings: [], approved: [] });
    expect(io.lockVerbs).toEqual(["migration analysis"]);
  });

  it("returns the lint findings without analyzing", async () => {
    const { run, io } = context(files(composed("UPDATE users SET id = 1;")));
    wire(io, [APPLIED_INIT]);

    const outcome = await lintPendingMigrations(run);

    expect(outcome.findings.map((finding) => finding.rule)).toEqual(["unbounded-update"]);
    expect(outcome.approved).toEqual([]);
    expect(io.d1Calls.some((call) => call.home === ANALYSIS)).toBe(false);
  });

  it("refuses a drop no line approves", async () => {
    const { run, io } = context(files(composed(DROP_USERS)));
    wire(io, [APPLIED_INIT]);
    analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

    await expect(lintPendingMigrations(run)).rejects.toThrow("0002_next does not match the lines compose wrote for it on app-db (local)");
  });

  it("hands back each finding its line approves", async () => {
    const { run, io } = context(files(composed(`-- forge:drops table "users"\n${DROP_USERS}`)));
    wire(io, [APPLIED_INIT]);
    analyzedAs(io, DROP_USERS.slice(0, -1), usersRows(["id"]), null);

    expect(await lintPendingMigrations(run)).toEqual({
      pending: ["0002_next"],
      findings: [],
      approved: [{ migration: "0002_next", severity: "destructive", change: { action: "drops", object: { type: "table", name: "users" } } }],
    });
  });

  describe("auth-key-without-auth-schema", () => {
    const NOTES =
      "CREATE TABLE notes (\n  id INTEGER PRIMARY KEY,\n  user_id BLOB NOT NULL REFERENCES auth_users (id) ON DELETE CASCADE\n) STRICT;";
    const SCHEMA = "/app/config/db/schema.sql";
    const declaring = (auth: string, schema = "CREATE TABLE notes (id INTEGER PRIMARY KEY, user_id BLOB NOT NULL) STRICT;") => {
      const { run, io } = context({
        [`${MIGRATIONS}/0001_init.sql`]: fixedInit,
        [`${MIGRATIONS}/0002_next.sql`]: composed(NOTES),
        [SCHEMA]: schema,
      });
      wire(io, [APPLIED_INIT]);
      return { ...run, host: { schemas: [auth, "config/db/schema.sql"] } };
    };
    const located = (outcome: { findings: readonly LintFinding[] }) => outcome.findings.map((f) => [f.rule, f.file, f.line]);

    it("flags a key to auth_users in a pending migration of an app composing the relying schema, by file and line", async () => {
      const outcome = await lintPendingMigrations(declaring("@y-core/forge/auth/relying/schema.sql"));
      expect({ located: located(outcome), approved: outcome.approved }).toEqual({
        located: [["auth-key-without-auth-schema", `${MIGRATIONS}/0002_next.sql`, 5]],
        approved: [],
      });
    });

    it("flags the same key in the app's own schema file", async () => {
      const run = declaring("@y-core/forge/auth/relying/schema.sql", `-- notes\n${NOTES}`);
      expect(located(await lintPendingMigrations(run))).toEqual([
        ["auth-key-without-auth-schema", SCHEMA, 4],
        ["auth-key-without-auth-schema", `${MIGRATIONS}/0002_next.sql`, 5],
      ]);
    });

    it("passes the same key in an app composing ./auth/schema.sql", async () => {
      const run = declaring("@y-core/forge/auth/schema.sql", NOTES);
      expect((await lintPendingMigrations(run)).findings).toEqual([]);
    });

    it("refuses the apply, naming the rule", async () => {
      const run = declaring("@y-core/forge/auth/relying/schema.sql");
      await expect(runMigrate(run, OPTIONS)).rejects.toThrow(
        `${MIGRATIONS}/0002_next.sql:5 auth-key-without-auth-schema [forge-db-auth-key-central]`,
      );
    });

    const EMBEDDED = composed(`CREATE TABLE auth_users (id BLOB PRIMARY KEY) STRICT;\n${NOTES}`);
    const SWITCH = composed(
      [
        '-- forge:drops table "auth_users"',
        'CREATE TABLE "_forge_new_notes" (id INTEGER PRIMARY KEY, user_id BLOB NOT NULL) STRICT;',
        'INSERT INTO "_forge_new_notes" (id, user_id) SELECT id, user_id FROM "notes";',
        'DROP TABLE "notes";',
        'ALTER TABLE "_forge_new_notes" RENAME TO "notes";',
        "DROP TABLE IF EXISTS auth_users;",
      ].join("\n"),
    );
    function switching(): { run: DbRunContext; io: FakeDbIo; close: () => void } {
      const scratch = new Database(":memory:");
      const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: EMBEDDED, [`${MIGRATIONS}/0002_switch.sql`]: SWITCH, [SCHEMA]: "" });
      io.d1Rules.push(
        { match: (_statement, home) => home.label === ANALYSIS, reply: (statement) => answerOn(scratch, statement) },
        { match: (statement) => statement === RECORDED_CHECKSUM_SELECT, reply: () => noTable() as never },
        { match: (statement) => statement === INVENTORY_SELECT, reply: [] },
      );
      return {
        run: { ...run, host: { schemas: ["@y-core/forge/auth/relying/schema.sql", "config/db/schema.sql"] } },
        io,
        close: () => scratch.close(),
      };
    }

    it("lints an embedded chain followed by the composed drop clean on an empty target", async () => {
      const { run, close } = switching();
      try {
        expect(await lintPendingMigrations(run)).toEqual({
          pending: ["0001_init", "0002_switch"],
          findings: [],
          approved: [
            { migration: "0002_switch", severity: "destructive", change: { action: "drops", object: { type: "table", name: "auth_users" } } },
          ],
        });
      } finally {
        close();
      }
    });

    it("applies the embedded chain and the composed drop to an empty target", async () => {
      const { run, close } = switching();
      try {
        expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0001_init", "0002_switch"]);
      } finally {
        close();
      }
    });

    it("refuses --to 0001, which leaves the key with no later drop to supersede it", async () => {
      const { run, io, close } = switching();
      try {
        await expect(runMigrate(run, { ...OPTIONS, to: "0001" })).rejects.toThrow(
          `${MIGRATIONS}/0001_init.sql:6 auth-key-without-auth-schema [forge-db-auth-key-central]`,
        );
        expect(stagedForApply(io)).toEqual([]);
      } finally {
        close();
      }
    });
  });

  it("runs while another apply holds the target's lock, since it writes only the analysis scratch", async () => {
    const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() });
    const { run, io } = context({ ...files(fixedNext), [LOCK]: held });
    wire(io, [APPLIED_INIT]);

    expect((await lintPendingMigrations(run)).pending).toEqual(["0002_next"]);
    expect(io.files.get(LOCK)).toBe(held);
  });

  it("refuses while another run holds the analysis scratch, which it would otherwise clear under that run", async () => {
    const scratchLock = "/app/.forge/scratch/compose/analysis/.forge/db-apply.lock";
    const held = JSON.stringify({ pid: 4242, startedAt: fixedNow.getTime() });
    const { run, io } = context({ ...files(fixedNext), [scratchLock]: held });
    wire(io, [APPLIED_INIT]);

    await expect(lintPendingMigrations(run)).rejects.toThrow(`Another forge db command holds ${scratchLock} (pid 4242`);
    expect([io.d1Calls.filter((call) => call.home === "scratch:compose-analysis"), io.files.get(scratchLock)]).toEqual([[], held]);
  });
});

const formatHistorySelect = (table: string) => `SELECT name FROM "${table}" ORDER BY id`;
const HISTORY_ROW = {
  type: "table",
  name: "d1_migrations",
  tbl_name: "d1_migrations",
  sql: "CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
};
const WITH_HISTORY = [...INVENTORY, HISTORY_ROW];
const formatDropFix = (table: string) => `Drop ${table} before bringing the database under forge`;
const RESTORE_FIX: Record<Place, string> = {
  local: "Restore the database to a point before that run with `forge db reset` and `forge db restore`",
  standby: "Restore the database to a point before that run with `forge db reset` and `forge db restore`",
  remote: "Restore the database to a point before that run with `forge db bookmark restore`",
  preview: "Restore the database to a point before that run with `forge db bookmark restore`",
};

function historyRefusal(place: Place, table: string, names: readonly string[], fix: string): string {
  return `app-db (${place}) has migrations ${table} records that forge never applied — \`wrangler d1 migrations apply\` ran against it:\n  ${names.join("\n  ")}\n${fix}; forge will not apply over a history it did not write.`;
}

const isTarget = (home: Home) => !home.label.startsWith("scratch:");

function withHistory(io: FakeDbIo, inventory: readonly Record<string, unknown>[], history: Record<string, readonly string[]>): void {
  for (const [table, names] of Object.entries(history)) {
    const rows = names.map((name) => ({ name }));
    io.d1Rules.unshift({ match: (statement, home) => isTarget(home) && statement === formatHistorySelect(table), reply: rows });
  }
  io.d1Rules.unshift({ match: (statement, home) => isTarget(home) && statement === INVENTORY_SELECT, reply: [...inventory] });
}

function withMigrationsTable(run: DbRunContext, table: string): void {
  const [entry] = wranglerConfig().d1_databases ?? [];
  run.config = { ...run.config, config: { ...wranglerConfig(), d1_databases: [{ ...entry, migrations_table: table }] } as WranglerConfig };
}

const rejection = (pending: Promise<unknown>) =>
  pending.then(
    () => "resolved",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

describe("runMigrate() — a history wrangler wrote", () => {
  const files = { [`${MIGRATIONS}/0001_init.sql`]: fixedInit, [`${MIGRATIONS}/0002_next.sql`]: fixedNext };

  for (const place of ["local", "remote"] as const) {
    it(`refuses on ${place} a migration wrangler recorded into a database forge never migrated, naming the drop, before anything is written`, async () => {
      const { run, io } = context(files, place);
      wire(io);
      withHistory(io, WITH_HISTORY, { d1_migrations: ["0001_init.sql"] });

      expect(await rejection(runMigrate(run, OPTIONS))).toBe(historyRefusal(place, "d1_migrations", ["0001_init"], formatDropFix("d1_migrations")));
      expect(trace(io)).toEqual(["read-recorded", "read-inventory", "read-history"]);
      expect(io.files.has(LOCK)).toBe(false);
    });
  }

  for (const place of ["local", "standby", "remote", "preview"] as const) {
    it(`refuses on ${place} a migration wrangler recorded over forge's history, a pending one included, naming that place's restore`, async () => {
      const { run, io } = context(files, place);
      wire(io, [APPLIED_INIT]);
      withHistory(io, WITH_HISTORY, { d1_migrations: ["0001_init.sql", "0002_next.sql"] });

      expect(await rejection(runMigrate(run, OPTIONS))).toBe(historyRefusal(place, "d1_migrations", ["0002_next"], RESTORE_FIX[place]));
      expect(trace(io)).toEqual(["read-recorded", "read-inventory", "read-history"]);
      expect(io.files.has(LOCK)).toBe(false);
    });
  }

  it("predicts the wrangler-history refusal under --dry-run, as the real run would, printing no plan", async () => {
    const { run, io, out } = context(files);
    wire(io, [APPLIED_INIT]);
    withHistory(io, WITH_HISTORY, { d1_migrations: ["0001_init.sql", "0002_next.sql"] });

    expect(await rejection(runMigrate(run, { ...OPTIONS, dryRun: true }))).toBe(
      historyRefusal("local", "d1_migrations", ["0002_next"], RESTORE_FIX.local),
    );
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "read-history"]);
    expect(out).toEqual([]);
  });

  it("applies when wrangler's history names only migrations forge applied, matching them without their .sql suffix", async () => {
    const { run, io } = context(files);
    wire(io, [APPLIED_INIT]);
    withHistory(io, WITH_HISTORY, { d1_migrations: ["0001_init.sql"] });

    expect((await runMigrate(run, OPTIONS)).applied).toEqual(["0002_next"]);
    expect(trace(io).slice(0, 3)).toEqual(["read-recorded", "read-inventory", "read-history"]);
  });

  it("reads the history from the entry's migrations_table, refusing a migration it records even with no certified fingerprint", async () => {
    const { run, io } = context(files);
    withMigrationsTable(run, "schema_migrations");
    wire(io);
    const schemaMigrations = {
      type: "table",
      name: "schema_migrations",
      tbl_name: "schema_migrations",
      sql: "CREATE TABLE schema_migrations(id INTEGER PRIMARY KEY, name TEXT)",
    };
    withHistory(io, [...WITH_HISTORY, schemaMigrations], { schema_migrations: ["0001_init.sql"], d1_migrations: [] });

    expect(await rejection(runMigrate(run, OPTIONS))).toBe(
      historyRefusal("local", "schema_migrations", ["0001_init"], formatDropFix("schema_migrations")),
    );
    expect(io.d1Calls.flatMap((call) => call.statements).filter((statement) => statement.includes('"d1_migrations"'))).toEqual([]);
  });

  it("names wrangler's history rather than the moved fingerprint when a hand-applied migration moved both", async () => {
    const hand = { type: "table", name: "hand", tbl_name: "hand", sql: "CREATE TABLE hand (id INTEGER PRIMARY KEY)" };
    const handApplied = [...WITH_HISTORY, hand];
    const moved = schemaFingerprint(handApplied.map(({ type, name, tbl_name, sql }) => ({ type, name, tblName: tbl_name, sql })));
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [{ ...APPLIED_INIT, fingerprint: actualFingerprint }]);
    withHistory(io, handApplied, { d1_migrations: ["0001_init.sql", "0002_hand.sql"] });

    expect(moved).not.toBe(actualFingerprint);
    expect(await rejection(runMigrate(run, OPTIONS))).toBe(historyRefusal("local", "d1_migrations", ["0002_hand"], RESTORE_FIX.local));
  });
});

describe("runMigrate() — a deployed write that fails", () => {
  const undo =
    "forge db bookmark restore --target remote --bookmark 00000085-0000024c-00004c6d-8e61117bf38d7ab1 --root '/app' --config '/app/wrangler.jsonc' --db 'DB'";

  it("reports a token refused on the bookmark read as a failed read with nothing applied, not as a refused write", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    io.restRules.push({ match: (url) => url.includes("/time_travel/bookmark"), reply: () => cfRefusal(10000, "Authentication error") });
    wire(io);

    expect(await rejection(runMigrate(run, OPTIONS))).toBe(
      "time-travel info against remote (app-db) failed: Cloudflare refused CLOUDFLARE_API_TOKEN — it is invalid, or lacks Account → D1 → Edit · code 10000\nNothing was applied.",
    );
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "write", "bookmark"]);
    expect(out).toEqual([]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("names the D1 permission without claiming nothing was applied when the token is refused on a later file", async () => {
    const { run, io, out } = context(
      { [`${MIGRATIONS}/0001_init.sql`]: stampedInit, [`${MIGRATIONS}/0002_next.sql`]: stamped(fixedNext, "") },
      "remote",
    );
    wire(io);
    refuseOverRest(io, isFileApply("CREATE TABLE notes"), () => cfRefusal(10000, "Authentication error"));

    expect(await rejection(runMigrate(run, OPTIONS))).toBe(
      "the API token cannot write D1 — add Account → D1 → Edit to it, then run again. The migrations before the refused write may be applied.",
    );
    expect(trace(io)).toEqual(["read-recorded", "read-inventory", "write", "bookmark", "stage:0001_init.sql", "stage:0002_next.sql"]);
    expect(out).toEqual([`undo: ${undo}`, `the database may be part-migrated — undo with: ${undo}`]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("names a companion-table write failure by its status and code when it carries no auth code, naming no D1 permission", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);
    refuseOverRest(
      io,
      (sql) => sql.includes("CREATE TABLE IF NOT EXISTS _forge_migrations"),
      () => cfRefusal(7500, "D1_ERROR: database is locked"),
    );

    const message = await rejection(runMigrate(run, OPTIONS));

    expect(message).toMatch(
      /^execute `CREATE TABLE IF NOT EXISTS _forge_migrations[^`]*` against remote \(app-db\) failed: HTTP 400, Cloudflare error 7500$/,
    );
    expect(message).not.toContain("D1 → Edit");
    expect([trace(io), out]).toEqual([["read-recorded", "read-inventory", "write"], []]);
  });
});

describe("runMigrate() — which refusals are restated as the missing D1 permission", () => {
  const COMPANION = (sql: string) => sql.includes("CREATE TABLE IF NOT EXISTS _forge_migrations");
  const RESTATED = "the API token cannot write D1 — add Account → D1 → Edit to it, then run again. Nothing was applied.";

  async function refusedCompanion(reply: () => Response): Promise<{ error: unknown; io: FakeDbIo }> {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    wire(io);
    refuseOverRest(io, COMPANION, reply);
    const error = await runMigrate(run, OPTIONS).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    return { error, io };
  }

  it("restates an auth code however Cloudflare words it, keeping the refusal as the cause", async () => {
    const { error } = await refusedCompanion(() => cfRefusal(9109, "boom"));
    expect(error).toBeInstanceOf(CliError);
    expect([(error as CliError).kind, (error as CliError).message]).toEqual(["invalid-args", RESTATED]);
    expect(((error as CliError).cause as CliError).cause).toBeInstanceOf(CfApiClientError);
  });

  it("restates a 403 that carries no code", async () => {
    const { error } = await refusedCompanion(() => Response.json({ success: false, errors: [], result: null }, { status: 403 }));
    expect((error as Error).message).toBe(RESTATED);
  });

  it("names a SQL refusal whose text reads like an auth error by its code alone, since only the cause classifies it", async () => {
    const worded = "Authentication error [code: 10000]: CLOUDFLARE_API_TOKEN lacks Account → D1 → Edit";
    const { error } = await refusedCompanion(() => cfRefusal(7500, worded));
    expect((error as Error).message).toMatch(/^execute `CREATE TABLE IF NOT EXISTS _forge_migrations[^`]*` against remote \(app-db\) failed: /);
    expect((error as Error).message).toEndWith("failed: HTTP 400, Cloudflare error 7500");
    expect((error as Error).message).not.toContain("the API token cannot write D1");
  });
});

describe("runMigrate() — the deployed confirmation", () => {
  const pending = () => {
    const ctx = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    ctx.run.yes = false;
    wire(ctx.io);
    return ctx;
  };

  it("asks at a terminal, and applies on y", async () => {
    const { run, out } = pending();

    const { prompted, value } = await onStdin(run.io, true, "y", () => runMigrate(run, OPTIONS));

    expect(value.applied).toEqual(["0001_init"]);
    expect(out).toContain("About to migrate app-db (remote): 0001_init");
    expect(prompted).toBe("Continue? [y/N] ");
  });

  it("cancels on n before any bookmark, staged migration or write, and releases the lock", async () => {
    const { run, io } = pending();

    const { prompted, value } = await onStdin(run.io, true, "n", () => rejection(runMigrate(run, OPTIONS)));

    expect([value, prompted]).toEqual(["Migration canceled; the database is unchanged.", "Continue? [y/N] "]);
    expect(writes(io)).toEqual([]);
    expect(trace(io)).toEqual(["read-recorded", "read-inventory"]);
    expect(io.files.has(LOCK)).toBe(false);
  });

  it("asks nothing when nothing is pending, even without --yes or a terminal", async () => {
    const { run, io } = context({ [`${MIGRATIONS}/0001_init.sql`]: stampedInit }, "remote");
    run.yes = false;
    wire(io, [{ ...APPLIED_INIT, sha256: migrationChecksum(stampedInit), fingerprint: actualFingerprint }]);

    const { prompted, value } = await onStdin(run.io, false, "", () => runMigrate(run, OPTIONS));

    expect([value, prompted]).toEqual([{ applied: [], skipped: [], dryRun: false }, ""]);
  });

  it("never asks under --dry-run, even at a terminal that would decline", async () => {
    const { run, out } = pending();

    const { prompted, value } = await onStdin(run.io, true, "n", () => runMigrate(run, { ...OPTIONS, dryRun: true }));

    expect([value, prompted, out]).toEqual([
      { applied: [], skipped: [], pending: ["0001_init"], dryRun: true },
      "",
      ["would apply 1 to app-db (remote): 0001_init"],
    ]);
  });
});

describe("runMigrate() — a dry run with nothing pending", () => {
  it("says the database is up to date, reading only", async () => {
    const { run, io, out } = context({ [`${MIGRATIONS}/0001_init.sql`]: fixedInit });
    wire(io, [{ name: "0001_init", sha256: initSha, applied_at: 1, fingerprint: actualFingerprint }]);

    expect(await runMigrate(run, { ...OPTIONS, dryRun: true })).toEqual({ applied: [], skipped: [], pending: [], dryRun: true });
    expect([out, trace(io)]).toEqual([["app-db (local) is up to date"], ["read-recorded", "read-inventory"]]);
  });
});

describe("readWranglerHistory()", () => {
  const table = (name: string, type = "table"): SchemaObject => ({ type, name, tblName: name, sql: null });
  const facts = (inventory: SchemaObject[], applied: readonly string[] = []): TargetFacts => ({
    recorded: applied.map((appliedName) => ({ appliedName, sha256: "", appliedAt: 1, fingerprint: null })),
    inventory,
  });
  const answering = (rows: Record<string, readonly string[]>) => {
    const ctx = context({});
    for (const [name, names] of Object.entries(rows)) {
      ctx.io.d1Rules.push({ match: (statement) => statement === formatHistorySelect(name), reply: names.map((n) => ({ name: n })) });
    }
    return ctx;
  };

  const unread: [string, SchemaObject[]][] = [
    ["holds no history table", [table("users")]],
    ["holds only a view by the history table's name", [table("users"), table("d1_migrations", "view")]],
  ];
  for (const [what, inventory] of unread) {
    it(`finds nothing and reads nothing when the target ${what}`, async () => {
      const { run, io } = answering({ d1_migrations: ["0001_init.sql"] });

      expect(await readWranglerHistory(run, facts(inventory))).toEqual({ table: "d1_migrations", unapplied: [] });
      expect(io.d1Calls).toEqual([]);
    });
  }

  it("keeps the names forge never applied in wrangler's order, each without its .sql suffix", async () => {
    const { run, io } = answering({ d1_migrations: ["0001_init.sql", "0003_late.sql", "0002_early"] });

    expect(await readWranglerHistory(run, facts([table("d1_migrations")], ["0001_init"]))).toEqual({
      table: "d1_migrations",
      unapplied: ["0003_late", "0002_early"],
    });
    expect(io.d1Calls.map((call) => call.statements)).toEqual([['SELECT name FROM "d1_migrations" ORDER BY id']]);
  });

  it("finds the history table whatever case the inventory spells it in, as SQLite does", async () => {
    const { run } = answering({ d1_migrations: ["0001_init.sql"] });

    expect(await readWranglerHistory(run, facts([table("D1_Migrations")]))).toEqual({ table: "d1_migrations", unapplied: ["0001_init"] });
  });

  it("reads the entry's migrations_table in place of d1_migrations", async () => {
    const { run } = answering({ d1_migrations: ["0009_other.sql"], schema_migrations: ["0001_init.sql"] });
    withMigrationsTable(run, "schema_migrations");

    expect(await readWranglerHistory(run, facts([table("d1_migrations"), table("schema_migrations")]))).toEqual({
      table: "schema_migrations",
      unapplied: ["0001_init"],
    });
  });
});
