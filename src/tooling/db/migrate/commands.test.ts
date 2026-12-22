import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INVENTORY_SELECT } from "../../../storage/db/schema";
import { execute } from "../../cli/execute";
import { createDbCommands } from "../commands";
import { bufferedIO, cfEnvelope, composed, createFakeDbIo, minimalWranglerConfig, schemaModelRows, REMOTE_AUTH } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { formatComposeHeader } from "../schema/header";
import type { DbHostConfig, Home } from "../types";
import { RECORDED_CHECKSUM_SELECT } from "./checksum";
import { migrationChecksum, migrationsDigest } from "./files";
import { schemaFingerprint } from "./fingerprint";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixedNow = new Date("2026-09-11T10:00:00Z");
const fixedInit = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;");
const GENERATED_INIT = `${formatComposeHeader({ desired: {}, baseline: migrationsDigest([]), forge: "test" }, fixedInit)}${fixedInit}`;
const INVENTORY = [{ type: "table", name: "users", tbl_name: "users", sql: fixedInit }];
const fixedFingerprint = schemaFingerprint([{ type: "table", name: "users", tblName: "users", sql: fixedInit }]);

const REMOTE_HOME: Home = {
  label: "remote",
  database: "app-db",
  binding: "DB",
  dir: "",
  configPath: "",
  persistTo: null,
  place: "remote",
  env: null,
  databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
  auth: REMOTE_AUTH,
  synthesized: false,
};

const sentBatches = (io: FakeDbIo) =>
  io.restCalls.flatMap((call) => (JSON.parse(call.body ?? "{}") as { batch?: { sql: string }[] }).batch?.map((statement) => statement.sql) ?? []);

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-migrate-"));
  roots.push(root);
  const config = minimalWranglerConfig(root);
  writeFileSync(config.path, config.text, "utf-8");
  return root;
}

function testsAppRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-migrate-"));
  roots.push(root);
  const { d1_databases } = JSON.parse(minimalWranglerConfig(root).text) as { d1_databases: unknown[] };
  const config = minimalWranglerConfig(root, { env: { test: { d1_databases } } });
  writeFileSync(config.path, config.text, "utf-8");
  return root;
}

function wire(io: FakeDbIo, over: { recorded?: Record<string, unknown>[] } = {}): void {
  io.d1Rules.push(
    { match: (statement) => statement === RECORDED_CHECKSUM_SELECT, reply: () => over.recorded ?? (noTable() as never) },
    { match: (statement) => statement === INVENTORY_SELECT, reply: INVENTORY },
  );
  io.restRules.push({
    match: (url) => url.includes("/time_travel/bookmark"),
    reply: () => cfEnvelope({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1" }),
  });
}

const noTable = () => {
  throw new Error("no such table: _forge_migrations");
};

async function drive(
  io: FakeDbIo,
  argv: string[],
  host: DbHostConfig = { schemas: ["schema.sql"], seeds: ["seeds"] },
): Promise<{ out: string[]; err: string[]; code: number | null }> {
  const buffer = bufferedIO();
  try {
    await execute(createDbCommands({ io, host }), argv, buffer);
  } catch {
    // `bufferedIO().exit` throws so an in-process run stops where the real CLI would.
  }
  return { out: [...buffer.out], err: [...buffer.err], code: buffer.code };
}

describe("forge db migrate", () => {
  it("mounts the three verbs under migrate", () => {
    const migrate = createDbCommands().commands.find((c) => c.name === "migrate");
    expect(migrate?.commands.map((c) => c.name)).toEqual(["apply", "compose", "status"]);
  });

  it("applies the pending migrations and names them", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "apply", "--root", root, "--yes"]);

    expect(result.out).toEqual(["applied 1: 0001_init"]);
    expect(result.code).toBe(null);
  });

  it("applies from the bare verb too, which is `migrate apply` under another name", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes"]);

    expect(result.out).toEqual(["applied 1: 0001_init"]);
    expect(result.code).toBe(null);
  });

  it("prints one JSON document and nothing else under --json", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--json"]);

    expect(result.out.length).toBe(1);
    expect(JSON.parse(result.out[0] ?? "")).toEqual({ target: "local", database: "app-db", applied: ["0001_init"], skipped: [], dryRun: false });
  });

  it("changes nothing under --dry-run", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--dry-run"]);

    expect(result.out).toEqual(["would apply 1 to app-db (local): 0001_init"]);
    expect(io.d1Calls.some((call) => call.home === "local" && call.source !== null)).toBe(false);
  });

  it("reports what a --to cut left behind", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      {
        [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit,
        [join(root, "config", "db", "migrations", "0002_next.sql")]: "CREATE TABLE notes (id) STRICT;",
      },
      { now: fixedNow },
    );
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--to", "0001"]);

    expect(result.out).toEqual(["applied 1: 0001_init", "left for a later run: 0002_next"]);
  });

  it("exits 1 and says why when a migration will not lint", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: composed("DROP TABLE users;") }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes"]);

    expect(result.code).toBe(1);
    expect(result.err[0]?.startsWith("Error: 1 lint finding(s) in the pending migrations, so nothing was applied:")).toBe(true);
  });

  for (const flag of ["--no-lint", "--allow-warnings", "--allow-drift"]) {
    it(`rejects ${flag} as an unknown flag, applying nothing`, async () => {
      const root = appRoot();
      const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: composed("DROP TABLE users;") }, { now: fixedNow });
      wire(io);

      const result = await drive(io, ["migrate", "--root", root, "--yes", flag]);

      expect(result.code).toBe(1);
      expect(result.err[0]?.startsWith(`Error: Unknown flag: ${flag}.`)).toBe(true);
      expect(result.out).toEqual([]);
      expect(io.d1Calls).toEqual([]);
    });
  }

  const unresolvable: [string, Record<string, unknown>[], string[], string][] = [
    [
      "a config declaring two databases when the run names neither",
      [
        { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", migrations_dir: "config/db/migrations" },
        { binding: "REPORTS", database_name: "reports-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5c" },
      ],
      [],
      "declares 2 d1_databases — name one with --db <binding|database_name>",
    ],
    [
      "--target remote while the database_id is a placeholder",
      [{ binding: "DB", database_name: "app-db", database_id: "app-db-local", migrations_dir: "config/db/migrations" }],
      ["--target", "remote"],
      "remote is refused while wrangler.jsonc's database_id is the placeholder app-db-local",
    ],
  ];
  for (const [what, databases, extra, reason] of unresolvable) {
    it(`refuses ${what}, reading and applying nothing`, async () => {
      const root = appRoot();
      const config = minimalWranglerConfig(root, { d1_databases: databases });
      writeFileSync(config.path, config.text, "utf-8");
      const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
      wire(io);

      const result = await drive(io, ["migrate", "--root", root, "--yes", ...extra]);

      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain(reason);
      expect(io.d1Calls).toEqual([]);
    });
  }
});

describe("forge db migrate --tests", () => {
  const appliedTo = (io: FakeDbIo) =>
    io.d1Calls
      .filter((call) => call.source?.endsWith("0001_init.sql") && !call.home.startsWith("scratch:"))
      .map((call) => [call.home, call.persistTo]);
  const targetStates = (io: FakeDbIo) => [...new Set(io.d1Calls.filter((call) => !call.home.startsWith("scratch:")).map((call) => call.persistTo))];

  it("applies into the tests state forge cf dev --tests serves, never .wrangler/state", async () => {
    const root = testsAppRoot();
    const file = join(root, "config", "db", "migrations", "0001_init.sql");
    const io = createFakeDbIo({ [file]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--tests"]);

    const state = join(root, ".wrangler", "test-state", "v3");
    expect([result.code, result.out, appliedTo(io), targetStates(io)]).toEqual([null, ["applied 1: 0001_init"], [["tests", state]], [state]]);
  });

  it("applies into the dev state without --tests", async () => {
    const root = testsAppRoot();
    const file = join(root, "config", "db", "migrations", "0001_init.sql");
    const io = createFakeDbIo({ [file]: fixedInit }, { now: fixedNow });
    wire(io);

    await drive(io, ["migrate", "--root", root, "--yes"]);

    expect(appliedTo(io)).toEqual([["local", join(root, ".wrangler", "state", "v3")]]);
  });

  it("applies into the tests.persistTo .forge/settings.json names", async () => {
    const root = testsAppRoot();
    mkdirSync(join(root, ".forge"));
    writeFileSync(join(root, ".forge", "settings.json"), JSON.stringify({ tests: { persistTo: ".wrangler/e2e" } }));
    const file = join(root, "config", "db", "migrations", "0001_init.sql");
    const io = createFakeDbIo({ [file]: fixedInit }, { now: fixedNow });
    wire(io);

    await drive(io, ["migrate", "--root", root, "--yes", "--tests"]);

    expect([appliedTo(io), targetStates(io)]).toEqual([[["tests", join(root, ".wrangler", "e2e", "v3")]], [join(root, ".wrangler", "e2e", "v3")]]);
  });

  it("reports the tests state's status under migrate status --tests", async () => {
    const root = testsAppRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "status", "--root", root, "--check", "--tests"]);

    expect([result.code, targetStates(io)]).toEqual([1, [join(root, ".wrangler", "test-state", "v3")]]);
  });

  it.each([
    ["--rehearse", ["--rehearse"]],
    ["--dump", ["--dump", "d1-backups/x/y.sql"]],
  ])("refuses %s beside --tests, touching no database", async (_flag, extra) => {
    const root = testsAppRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--tests", ...extra]);

    expect([result.code, result.err, result.out, io.d1Calls, io.restCalls]).toEqual([
      1,
      ["Error: --rehearse restores a dump of the dev database; it never rehearses the tests state"],
      [],
      [],
      [],
    ]);
  });

  it.each([
    ["standby", "--tests names the local database `forge cf dev --tests` serves; drop --target standby"],
    ["remote", "--tests names the local database `forge cf dev --tests` serves; drop --target remote"],
    ["preview", "--tests names the local database `forge cf dev --tests` serves; drop --target preview"],
  ])("refuses --tests with --target %s, touching no database", async (target, message) => {
    const root = testsAppRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow, homes: [REMOTE_HOME] });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--tests", "--target", target]);

    expect([result.code, result.err, io.d1Calls, io.restCalls]).toEqual([1, [`Error: ${message}`], [], []]);
  });

  it("refuses a .forge/settings.json forge cf dev refuses, with its text, touching no database", async () => {
    const root = testsAppRoot();
    mkdirSync(join(root, ".forge"));
    writeFileSync(join(root, ".forge", "settings.json"), "{ not json");
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--yes", "--tests"]);

    expect([result.code, result.err, io.d1Calls]).toEqual([
      1,
      ["Error: `.forge/settings.json` cannot be read as JSON: fix it, or delete it to serve forge's defaults"],
      [],
    ]);
  });
});

describe("forge db migrate against the deployed database", () => {
  async function recordingGlobalFetch<T>(body: () => Promise<T>): Promise<{ sent: string[]; value: T }> {
    const sent: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(`${init?.method ?? "GET"} ${String(input)}`);
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { uuid: "x", name: "" } }));
    }) as typeof globalThis.fetch;
    try {
      return { sent, value: await body() };
    } finally {
      globalThis.fetch = original;
    }
  }

  for (const [flag, last] of [
    ["--yes", "applied 1: 0001_init"],
    ["--dry-run", "would apply 1 to app-db (remote): 0001_init"],
  ] as const) {
    it(`reaches the database under ${flag} only through DbIo.fetch, never the global fetch`, async () => {
      const root = appRoot();
      const io = createFakeDbIo(
        { [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT },
        { now: fixedNow, homes: [REMOTE_HOME] },
      );
      wire(io);

      const { sent, value: result } = await recordingGlobalFetch(() => drive(io, ["migrate", "--root", root, "--target", "remote", flag]));

      expect([result.code, result.err, result.out.at(-1), sent]).toEqual([null, [], last, []]);
      expect(io.restCalls.length).toBeGreaterThan(0);
    });
  }

  it("prints the pending list in the --dry-run --json document", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      { [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT },
      { now: fixedNow, homes: [REMOTE_HOME] },
    );
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--target", "remote", "--dry-run", "--json"]);

    expect(result.out).toEqual(['{"target":"remote","database":"app-db","applied":[],"skipped":[],"pending":["0001_init"],"dryRun":true}']);
  });

  it("rehearses under --dump alone, which names the dump --rehearse restores", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      { [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT },
      { now: fixedNow, homes: [REMOTE_HOME] },
    );
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--target", "remote", "--yes", "--dump", "d1-backups/x/y.sql"]);

    expect({ code: result.code, out: result.out, writes: sentBatches(io).filter((sql) => !sql.startsWith("SELECT")) }).toEqual({
      code: 1,
      out: [],
      writes: [],
    });
    expect(result.err.join("\n")).toContain("--rehearse restores a dump into a local scratch database, and remote is deployed");
  });

  it("refuses before any request when CLOUDFLARE_API_TOKEN is not set", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      { [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT },
      { now: fixedNow, homes: [REMOTE_HOME], env: { CLOUDFLARE_ACCOUNT_ID: "acct" } },
    );
    wire(io);

    const result = await drive(io, ["migrate", "--root", root, "--target", "remote", "--yes"]);

    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("CLOUDFLARE_API_TOKEN is not set.");
    expect(io.restCalls).toEqual([]);
  });
});

describe("forge db migrate compose", () => {
  it("refuses --custom as a flag it does not know, writing nothing", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "compose", "add_notes", "--custom", "--root", root]);

    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("--custom");
    expect(io.files.has(join(root, "config", "db", "migrations", "0002_add_notes.sql"))).toBe(false);
  });

  it("takes --allow-destructive as a digest, and refuses the bare flag", async () => {
    const compose = createDbCommands()
      .commands.find((c) => c.name === "migrate")
      ?.commands.find((c) => c.name === "compose");
    expect(compose?.flags["allow-destructive"]?.type).toBe("string");

    const root = appRoot();
    const io = createFakeDbIo({}, { now: fixedNow });
    wire(io);
    const result = await drive(io, ["migrate", "compose", "x", "--allow-destructive", "--root", root]);
    expect(result.code).toBe(1);
    expect(result.err).toEqual(["Error: Flag --allow-destructive requires a value"]);
  });

  it("refuses to compose when a declared schema's file is missing, and names it", async () => {
    const root = appRoot();
    const io = createFakeDbIo({}, { now: fixedNow });
    wire(io);
    const result = await drive(io, ["migrate", "compose", "--root", root]);
    expect(result).toEqual({ out: [], err: ["Error: schema.sql is declared in config/db.config.ts and no file is there to read"], code: 1 });
  });

  it("refuses to compose when one of two declared schemas is missing, names only that one, and writes nothing", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "a.sql")]: "CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;\n" }, { now: fixedNow });
    wire(io);
    const before = [...io.files.keys()];
    const result = await drive(io, ["migrate", "compose", "--root", root], { schemas: ["a.sql", "b.sql"] });
    expect(result).toEqual({ out: [], err: ["Error: b.sql is declared in config/db.config.ts and no file is there to read"], code: 1 });
    expect([...io.files.keys()]).toEqual(before);
  });

  it("exits 0 with nothing to compose when config/db.config.ts names no schemas and there is no history", async () => {
    const root = appRoot();
    const io = createFakeDbIo({}, { now: fixedNow });
    wire(io);
    const result = await drive(io, ["migrate", "compose", "--root", root], {});
    expect(result).toEqual({
      out: [
        "config/db.config.ts names no `schemas`, and there is no snapshot and no migration — nothing to compose",
        `wrote ${join(root, "config", "db", "tables.ts")}`,
      ],
      err: [],
      code: null,
    });
  });

  describe("refreshing the row types", () => {
    const USERS_DDL = "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT";
    const NOTES_DDL = "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT) STRICT";
    const USERS_COLUMNS = [{ tbl: "users", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 }];
    const NOTES_COLUMNS = [
      { tbl: "notes", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
      { tbl: "notes", cid: 1, name: "body", type: "TEXT", notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
    ];
    const tableRow = (name: string, sql: string) => ({ type: "table", name, tbl_name: name, sql });
    const BOTH = { inventory: [tableRow("users", USERS_DDL), tableRow("notes", NOTES_DDL)], columns: [...USERS_COLUMNS, ...NOTES_COLUMNS] };
    const USERS_ONLY = { inventory: [tableRow("users", USERS_DDL)], columns: USERS_COLUMNS };
    const BOTH_SCHEMAS = { schemas: ["users.sql", "notes.sql"] };
    const USERS_SCHEMA = { schemas: ["users.sql"] };

    function composeIo(root: string): FakeDbIo {
      const io = createFakeDbIo(
        {
          [join(root, "config", "db", "migrations", "0001_init.sql")]: `${USERS_DDL};\n${NOTES_DDL};\n`,
          [join(root, "users.sql")]: `${USERS_DDL};\n`,
          [join(root, "notes.sql")]: `${NOTES_DDL};\n`,
        },
        { now: fixedNow },
      );
      const ran = (file: string) => io.d1Calls.some((call) => call.source?.endsWith(file) === true);
      const declared = () => {
        const loads = io.d1Calls.filter((call) => call.home === "scratch:compose-desired" && call.source !== null);
        return loads.at(-1)?.source?.endsWith("notes.sql") === true ? BOTH : USERS_ONLY;
      };
      io.d1Rules.push(
        { match: (_statement, home) => home.label === "scratch:compose-desired", reply: (statement) => schemaModelRows(statement, declared()) },
        { match: (statement, home) => home.label === "scratch:compose-baseline" && statement.startsWith("INSERT"), reply: [] },
        {
          match: (statement, home) => home.label === "scratch:compose-baseline" && statement.startsWith("SELECT quote("),
          reply: (statement) => [Object.fromEntries([...statement.matchAll(/ AS "([^"]+)"/g)].map(([, column]) => [column, "'forge-seed'"]))],
        },
        {
          match: (_statement, home) => home.label === "scratch:compose-baseline",
          reply: (statement) => schemaModelRows(statement, ran("proof.sql") ? USERS_ONLY : BOTH),
        },
      );
      return io;
    }

    it("writes the row types `forge db types` generates, so its --check passes", async () => {
      const root = appRoot();
      const io = composeIo(root);
      const tables = join(root, "config", "db", "tables.ts");

      const written = await drive(io, ["migrate", "compose", "--root", root], BOTH_SCHEMAS);
      const checked = await drive(io, ["types", "--check", "--root", root], BOTH_SCHEMAS);

      expect([written.code, written.out.at(-1)]).toEqual([null, `wrote ${tables}`]);
      expect(io.files.get(tables)).toContain("export interface NotesRow {");
      expect([checked.code, checked.out]).toEqual([null, [`${tables} matches users.sql, notes.sql`]]);
    });

    it("rewrites the row types without a table whose schema is no longer declared", async () => {
      const root = appRoot();
      const io = composeIo(root);
      const tables = join(root, "config", "db", "tables.ts");
      await drive(io, ["migrate", "compose", "--root", root], BOTH_SCHEMAS);

      const refused = await drive(io, ["migrate", "compose", "--root", root], USERS_SCHEMA);
      const digest = /--allow-destructive (\S+) to compose/.exec(refused.err.join("\n"))?.[1] ?? "";
      const dropped = await drive(io, ["migrate", "compose", "--root", root, "--allow-destructive", digest], USERS_SCHEMA);

      expect([dropped.code, dropped.err]).toEqual([null, []]);
      expect(io.files.has(join(root, "config", "db", "migrations", "0002_schema.sql"))).toBe(true);
      expect(io.files.get(tables)).not.toContain("NotesRow");
      expect(io.files.get(tables)).toContain("export interface UsersRow {");
    });

    it("writes no row types under --dry-run", async () => {
      const root = appRoot();
      const io = composeIo(root);

      const result = await drive(io, ["migrate", "compose", "--dry-run", "--root", root], BOTH_SCHEMAS);

      expect(result.code).toBe(null);
      expect(io.files.has(join(root, "config", "db", "tables.ts"))).toBe(false);
    });
  });

  it("exits 1 when config/db.config.ts names no schemas and a migration is on disk", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);
    const result = await drive(io, ["migrate", "compose", "--root", root], {});
    expect(result.code).toBe(1);
    expect(result.err[0]).toStartWith(
      "Error: the migrations reach 0001_init — there is history to hold in step, so composing from no schema is refused:",
    );
  });
});

describe("forge db migrate status", () => {
  it("reports a pending migration and exits 0 without --check", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "status", "--root", root]);

    expect(result.code).toBe(null);
    expect(result.out[0]?.split("\n").at(-1)).toBe("1 pending — apply with `forge db migrate`");
  });

  it("exits 1 under --check while anything is pending", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "status", "--root", root, "--check"]);

    expect(result.code).toBe(1);
    expect(result.err).toEqual(["Error: app-db (local) is not in step with its migrations — see the report above."]);
  });

  it("exits 0 under --check when every migration is applied and its fingerprint certified", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io, { recorded: [{ name: "0001_init", sha256: migrationChecksum(fixedInit), applied_at: 1, fingerprint: fixedFingerprint }] });

    const result = await drive(io, ["migrate", "status", "--root", root, "--check"]);

    expect(result.code).toBe(null);
    expect(result.err).toEqual([]);
  });

  it("exits 1 under --check when the schema fingerprint has moved since it was certified", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io, { recorded: [{ name: "0001_init", sha256: migrationChecksum(fixedInit), applied_at: 1, fingerprint: "ff" }] });

    const result = await drive(io, ["migrate", "status", "--root", root, "--check"]);

    expect(result.code).toBe(1);
  });

  it("exits 1 under --check on an applied history no apply ever certified, every row's fingerprint NULL", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io, { recorded: [{ name: "0001_init", sha256: migrationChecksum(fixedInit), applied_at: 1, fingerprint: null }] });

    const result = await drive(io, ["migrate", "status", "--root", root, "--check"]);

    expect([result.code, result.err]).toEqual([1, ["Error: app-db (local) is not in step with its migrations — see the report above."]]);
    expect(result.out[0]?.split("\n").at(-1)).toBe("applied, but no schema fingerprint was ever certified — the next apply certifies one");
  });

  it("exits 1 under --check when an applied file was edited since", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io, { recorded: [{ name: "0001_init", sha256: "stale-hash", applied_at: 1, fingerprint: fixedFingerprint }] });

    const result = await drive(io, ["migrate", "status", "--root", root, "--check"]);

    expect(result.code).toBe(1);
  });

  describe("over a history wrangler wrote", () => {
    const HISTORY_ROW = {
      type: "table",
      name: "d1_migrations",
      tbl_name: "d1_migrations",
      sql: "CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT)",
    };
    const WITH_HISTORY = [...INVENTORY, HISTORY_ROW];
    const certified = schemaFingerprint(WITH_HISTORY.map(({ type, name, tbl_name, sql }) => ({ type, name, tblName: tbl_name, sql })));

    function historyIo(root: string, names: readonly string[]): FakeDbIo {
      const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
      wire(io, { recorded: [{ name: "0001_init", sha256: migrationChecksum(fixedInit), applied_at: 1, fingerprint: certified }] });
      io.d1Rules.unshift(
        { match: (statement) => statement === INVENTORY_SELECT, reply: WITH_HISTORY },
        { match: (statement) => statement === 'SELECT name FROM "d1_migrations" ORDER BY id', reply: names.map((name) => ({ name })) },
      );
      return io;
    }

    it("exits 1 under --check when wrangler's history records a migration forge never applied, and names it in the report", async () => {
      const root = appRoot();

      const checked = await drive(historyIo(root, ["0001_init.sql", "0002_hand.sql"]), ["migrate", "status", "--root", root, "--check"]);
      const report = JSON.parse(
        (await drive(historyIo(root, ["0001_init.sql", "0002_hand.sql"]), ["migrate", "status", "--root", root, "--json"])).out[0] ?? "",
      );

      expect([checked.code, checked.err]).toEqual([1, ["Error: app-db (local) is not in step with its migrations — see the report above."]]);
      expect(checked.out[0]?.split("\n").at(-1)).toBe(
        "d1_migrations records 0002_hand, which forge never applied — `wrangler d1 migrations apply` ran against this database",
      );
      expect([report.pending, report.fingerprint.matches, report.wranglerHistory]).toEqual([
        0,
        true,
        { table: "d1_migrations", unapplied: ["0002_hand"] },
      ]);
    });

    it("exits 0 under --check when wrangler's history records only migrations forge applied", async () => {
      const root = appRoot();

      const checked = await drive(historyIo(root, ["0001_init.sql"]), ["migrate", "status", "--root", root, "--check"]);

      expect([checked.code, checked.err]).toEqual([null, []]);
    });
  });

  it("prints the report as one JSON document under --json", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["migrate", "status", "--root", root, "--json"]);

    expect(result.out.length).toBe(1);
    const report = JSON.parse(result.out[0] ?? "");
    expect(report.target).toBe("local");
    expect(report.database).toBe("app-db");
    expect(report.pending).toBe(1);
    expect(report.rows).toEqual([{ name: "0001_init", state: "pending", appliedAt: null }]);
    expect(report.fingerprint.recorded).toBe(null);
  });
});

describe("forge db lint", () => {
  const migration = (root: string, name: string) => join(root, "config", "db", "migrations", `${name}.sql`);
  const APPLIED_INIT = { name: "0001_init", sha256: migrationChecksum(fixedInit), applied_at: 1, fingerprint: null };

  it("lints the migrations the local database does not hold yet, failing on a finding", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [migration(root, "0001_init")]: composed("DELETE FROM users;") }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["lint", "--root", root]);

    expect(result.out).toEqual([
      `${migration(root, "0001_init")}:3 unbounded-delete [forge-db-delete-bounded] — DELETE with no WHERE empties the table`,
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toEqual(["Error: lint found 1 finding(s) in the migrations app-db (local) does not hold yet."]);
  });

  it("judges only the files absent from the target's history", async () => {
    const root = appRoot();
    const applied = composed("DELETE FROM users;");
    const io = createFakeDbIo({ [migration(root, "0001_init")]: applied, [migration(root, "0002_next")]: GENERATED_INIT }, { now: fixedNow });
    wire(io, { recorded: [{ ...APPLIED_INIT, sha256: migrationChecksum(applied) }] });

    const result = await drive(io, ["lint", "--root", root]);

    expect([result.code, result.out]).toEqual([null, ["1 pending migration(s) on app-db (local) — no findings"]]);
  });

  const uncomposed: [string, string][] = [
    ["with no compose stamp", "CREATE TABLE strays (id INTEGER PRIMARY KEY) STRICT;\n"],
    ["whose body digest fails", `${fixedInit}SELECT 1;\n`],
  ];
  for (const [what, sql] of uncomposed) {
    it(`fails on a migration ${what}, naming the file and telling the developer to compose it`, async () => {
      const root = appRoot();
      const path = migration(root, "0001_init");
      const io = createFakeDbIo({ [path]: sql }, { now: fixedNow });
      wire(io);

      const result = await drive(io, ["lint", "--root", root]);

      expect(result.code).toBe(1);
      expect(result.out).toHaveLength(1);
      expect(result.out[0]).toStartWith(`${path}:`);
      expect(result.out[0]).toContain(" generated-edited [forge-db-migration-composed] — ");
      expect(result.out[0]).toContain("compose");
    });
  }

  for (const [what, extra] of [
    ["a file argument", ["sql/one.sql"]],
    ["--strict", ["--strict"]],
  ] as const) {
    it(`refuses ${what}, as the CLI refuses any input a verb does not take, reading nothing`, async () => {
      const root = appRoot();
      const io = createFakeDbIo({ [migration(root, "0001_init")]: fixedInit }, { now: fixedNow });
      wire(io);

      const result = await drive(io, ["lint", ...extra, "--root", root]);

      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toStartWith("Error: ");
      expect(io.d1Calls).toEqual([]);
    });
  }

  it("refuses a config declaring two databases when the run names neither", async () => {
    const root = appRoot();
    const config = minimalWranglerConfig(root, {
      d1_databases: [
        { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", migrations_dir: "config/db/migrations" },
        { binding: "REPORTS", database_name: "reports-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5c" },
      ],
    });
    writeFileSync(config.path, config.text, "utf-8");
    const io = createFakeDbIo({ [migration(root, "0001_init")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["lint", "--root", root]);

    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("declares 2 d1_databases — name one with --db <binding|database_name>");
    expect(io.d1Calls).toEqual([]);
  });

  it("refuses --target remote while the database_id is a placeholder", async () => {
    const root = appRoot();
    const config = minimalWranglerConfig(root, {
      d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "app-db-local", migrations_dir: "config/db/migrations" }],
    });
    writeFileSync(config.path, config.text, "utf-8");
    const io = createFakeDbIo({ [migration(root, "0001_init")]: fixedInit }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--target", "remote"]);

    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("remote is refused while wrangler.jsonc's database_id is the placeholder app-db-local");
  });

  it("reads a remote target over the D1 REST API", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [migration(root, "0001_init")]: GENERATED_INIT }, { now: fixedNow, homes: [REMOTE_HOME] });
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--target", "remote"]);

    expect([result.code, result.out]).toEqual([null, ["1 pending migration(s) on app-db (remote) — no findings"]]);
    expect(sentBatches(io)).toContain(INVENTORY_SELECT);
  });

  it("refuses a drop its file does not approve, and names each one it does", async () => {
    const root = appRoot();
    const drop = "DROP TABLE IF EXISTS users;";
    const users = {
      inventory: [{ type: "table", name: "users", tbl_name: "users", sql: "CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT" }],
      columns: [{ tbl: "users", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 }],
    };
    const lintWith = async (sql: string) => {
      const io = createFakeDbIo({ [migration(root, "0001_init")]: fixedInit, [migration(root, "0002_drop")]: sql }, { now: fixedNow });
      wire(io, { recorded: [APPLIED_INIT] });
      const staged = () =>
        io.d1Calls.some(
          (call) => call.home === "scratch:compose-analysis" && call.statements.some((statement) => statement.includes(drop.slice(0, -1))),
        );
      io.d1Rules.unshift({
        match: (_statement, home) => home.label === "scratch:compose-analysis",
        reply: (statement) => schemaModelRows(statement, staged() ? {} : users),
      });
      return drive(io, ["lint", "--root", root]);
    };

    const refused = await lintWith(composed(drop));
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("0002_drop does not match the lines compose wrote for it on app-db (local), so nothing was applied");

    const approved = await lintWith(composed(`-- forge:drops table "users"\n${drop}`));
    expect([approved.code, approved.out]).toEqual([
      null,
      ["1 pending migration(s) on app-db (local) — no findings", 'approved 0002_drop: drops table "users"'],
    ]);
  });

  it("prints one JSON document naming the target, the pending files, the findings and the approved ones", async () => {
    const root = appRoot();
    const io = createFakeDbIo({ [migration(root, "0001_init")]: composed("DELETE FROM users;") }, { now: fixedNow });
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--json"]);

    expect(result.out.length).toBe(1);
    const outcome = JSON.parse(result.out[0] ?? "") as Record<string, unknown>;
    expect(Object.keys(outcome)).toEqual(["target", "database", "pending", "findings", "approved"]);
    expect(outcome).toMatchObject({ target: "local", database: "app-db", pending: ["0001_init"], approved: [] });
    expect(result.code).toBe(1);
  });

  it("checks the seeds instead of the migrations under --seeds, and exits 1 on a finding", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      {
        [join(root, "config", "db", "migrations", "0001_init.sql")]: "DELETE FROM users;",
        [join(root, "seeds", "0001_users.sql")]: "INSERT INTO users (id) VALUES (1);",
      },
      { now: fixedNow },
    );
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--seeds"]);

    expect(result.out).toEqual([
      `${join(root, "seeds", "0001_users.sql")}:1 seed-insert-not-idempotent [forge-db-seed-insert-idempotent] — INSERT without OR IGNORE, OR REPLACE or ON CONFLICT is not safe to run twice — a re-run duplicates the row or fails on its key`,
    ]);
    expect(result.err).toEqual(["Error: lint found 1 finding(s) in the seeds."]);
    expect(result.code).toBe(1);
  });

  it("refuses an unbounded DELETE in a seed, and prints one JSON document holding only the findings", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      { [migration(root, "0001_init")]: fixedInit, [join(root, "seeds", "0001_wipe.sql")]: "DELETE FROM users;" },
      { now: fixedNow },
    );
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--seeds"]);
    expect(result.out).toEqual([
      `${join(root, "seeds", "0001_wipe.sql")}:1 unbounded-delete [forge-db-delete-bounded] — DELETE with no WHERE empties the table`,
    ]);
    expect(result.code).toBe(1);

    const json = await drive(io, ["lint", "--root", root, "--seeds", "--json"]);
    const outcome = JSON.parse(json.out[0] ?? "") as Record<string, unknown>;
    expect(Object.keys(outcome)).toEqual(["findings"]);
    expect(json.code).toBe(1);
  });

  it("lints a seed holding an unset variable with no environment at all", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      {
        [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit,
        [join(root, "seeds", "0001_users.sql")]: "INSERT OR IGNORE INTO users (id, email) VALUES (1, '${UNSET}');",
      },
      { now: fixedNow },
    );
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--seeds"]);

    expect(result.out).toEqual(["no findings"]);
    expect(result.code).toBe(null);
  });

  it("passes a seed whose INSERT is safe to run twice", async () => {
    const root = appRoot();
    const io = createFakeDbIo(
      {
        [join(root, "config", "db", "migrations", "0001_init.sql")]: fixedInit,
        [join(root, "seeds", "0001_users.sql")]: "INSERT INTO users (id) VALUES (1) ON CONFLICT DO NOTHING;",
      },
      { now: fixedNow },
    );
    wire(io);

    const result = await drive(io, ["lint", "--root", root, "--seeds"]);

    expect(result.out).toEqual(["no findings"]);
    expect(result.code).toBe(null);
  });
});
