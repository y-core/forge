import { describe, expect, it } from "bun:test";

import type { WranglerConfig } from "../../cf/types";
import { stylePlain } from "../../term/color";
import { createFakeDbIo, schemaModelRows } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { sha256 } from "../digest";
import { appHome } from "../home";
import { migrationsDigest } from "../migrate/files";
import type { DbConfig, DbHostConfig, DbRunContext } from "../types";
import { checkSchemaDrift, formatSchemaCheck } from "./check";
import { buildSchemaSnapshot, formatSchemaSnapshot } from "./snapshot";

const ROOT = "/app";
const MIGRATIONS = `${ROOT}/config/migrations`;
const SCHEMA = "config/schema.sql";
const LIB = "node_modules/acme/schema.sql";
const SNAPSHOT = `${ROOT}/config/db/schema.snapshot.json`;
const BASELINE_STATE = `${ROOT}/.forge/scratch/compose/baseline/.wrangler/state`;

const INIT = "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL) STRICT;\n";

interface Shape {
  readonly name: string;
  readonly columns: readonly (readonly [string, string])[];
}

const USERS: Shape = {
  name: "users",
  columns: [
    ["id", "INTEGER PRIMARY KEY"],
    ["email", "TEXT NOT NULL"],
  ],
};
const USERS_WITH_NICKNAME: Shape = { name: "users", columns: [...USERS.columns, ["nickname", "TEXT"]] };

function ddl(shape: Shape): string {
  return `CREATE TABLE ${shape.name} (${shape.columns.map(([name, rest]) => `${name} ${rest}`).join(", ")}) STRICT`;
}

function schemaText(shapes: readonly Shape[]): string {
  return `${shapes.map((shape) => `${ddl(shape)};`).join("\n\n")}\n`;
}

function shapeRows(shapes: readonly Shape[]) {
  return {
    inventory: shapes.map((shape) => ({ type: "table", name: shape.name, tbl_name: shape.name, sql: ddl(shape) })),
    columns: shapes.flatMap((shape) =>
      shape.columns.map(([name, rest], cid) => ({
        tbl: shape.name,
        cid,
        name,
        type: rest.split(" ")[0],
        notnull: /\bNOT NULL\b/.test(rest) ? 1 : 0,
        dflt_value: null,
        pk: /\bPRIMARY KEY\b/.test(rest) ? 1 : 0,
        hidden: 0,
      })),
    ),
    indexList: [],
    indexColumns: [],
    foreignKeys: [],
  };
}

function snapshotText(fields: { desired: Record<string, string>; migrationsDigest: string }): string {
  return formatSchemaSnapshot(buildSchemaSnapshot({ ...fields, declared: {} }));
}

function dbConfig(): DbConfig {
  return {
    root: ROOT,
    configPath: `${ROOT}/wrangler.jsonc`,
    config: { name: "app", compatibility_date: "2026-01-01", d1_databases: [{ binding: "DB", database_name: "app-db" }] } as WranglerConfig,
    env: null,
    entry: { binding: "DB", databaseName: "app-db", databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", previewDatabaseId: null },
    target: { place: "local", database: null },
  };
}

function context(files: Record<string, string>, host: DbHostConfig = { schemas: [SCHEMA] }): { run: DbRunContext; io: FakeDbIo } {
  const io = createFakeDbIo(files, { now: new Date("2026-09-11T10:00:00Z") });
  const config = dbConfig();
  const run: DbRunContext = {
    config,
    home: appHome(config),
    io,
    host: { migrations: "config/migrations", ...host },
    json: false,
    yes: true,
    style: stylePlain,
    print: () => undefined,
  };
  return { run, io };
}

function introspectRows(shapes: readonly Shape[], statement: string): Record<string, unknown>[] {
  const rows = shapeRows(shapes);
  return schemaModelRows(statement, { inventory: rows.inventory, columns: rows.columns });
}

function wire(io: FakeDbIo, sides: { baseline: readonly Shape[]; desired: readonly Shape[] }): void {
  io.d1Rules.push({
    match: () => true,
    reply: (statement, home) => introspectRows(home.persistTo === BASELINE_STATE ? sides.baseline : sides.desired, statement),
  });
}

const DIGESTS: { desired: Record<string, string>; migrationsDigest: string } = {
  desired: { [SCHEMA]: sha256(schemaText([USERS])) },
  migrationsDigest: migrationsDigest([{ name: "0001_init", sha256: sha256(INIT) }]),
};

const NO_REPLAY = { replay: false, cache: true };

describe("checkSchemaDrift()", () => {
  const migration = { [`${MIGRATIONS}/0001_init.sql`]: INIT };
  const schemaAt = (path: string, shapes: readonly Shape[]) => ({ [`${ROOT}/${path}`]: schemaText(shapes) });

  it("has nothing to hold in step when config/db.config.ts names no schemas and no snapshot exists", async () => {
    const { run } = context(migration, {});

    expect(await checkSchemaDrift(run, NO_REPLAY)).toEqual({ snapshotPath: SNAPSHOT, schemas: [], problems: null });
  });

  it("reports a schema config/db.config.ts declares with no file behind it, rather than reporting clean", async () => {
    const { run } = context(migration);

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([
      `${SCHEMA} is declared in config/db.config.ts and no file is there to read`,
    ]);
  });

  it("names the compose that writes the first snapshot when a schema is declared and none exists", async () => {
    const { run } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]) });

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([
      `${SNAPSHOT} does not exist — run \`forge db migrate compose\` once to write it`,
    ]);
  });

  it("reports a declared schema edited since the last compose, by the path config/db.config.ts names", async () => {
    const { run } = context({ ...migration, ...schemaAt(SCHEMA, [USERS_WITH_NICKNAME]), [SNAPSHOT]: snapshotText(DIGESTS) });

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([`${SCHEMA} moved since the last compose`]);
  });

  it("reports an upgraded library by the same rule, which is what replaces the schema lock", async () => {
    const libText = "CREATE TABLE acme_things (id INTEGER PRIMARY KEY) STRICT;\n";
    const { run } = context(
      {
        ...migration,
        ...schemaAt(SCHEMA, [USERS]),
        [`${ROOT}/${LIB}`]: `${libText}ALTER TABLE acme_things ADD COLUMN note TEXT;\n`,
        [SNAPSHOT]: snapshotText({ ...DIGESTS, desired: { ...DIGESTS.desired, [LIB]: sha256(libText) } }),
      },
      { schemas: [LIB, SCHEMA] },
    );

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([`${LIB} moved since the last compose`]);
  });

  it("reports a schema the snapshot has never seen, and one the snapshot holds that is no longer declared", async () => {
    const { run } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText({ ...DIGESTS, desired: { [LIB]: "x" } }) });

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([
      `${SCHEMA} is declared and the snapshot has never seen it`,
      `${LIB} is in the snapshot and config/db.config.ts no longer declares it, or the file is absent`,
    ]);
  });

  it("reports migrations changed since the last compose, naming the latest", async () => {
    const { run } = context({
      ...migration,
      [`${MIGRATIONS}/0002_notes.sql`]: "CREATE TABLE notes (id INTEGER PRIMARY KEY) STRICT;\n",
      ...schemaAt(SCHEMA, [USERS]),
      [SNAPSHOT]: snapshotText(DIGESTS),
    });

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([
      "the migrations changed after the last compose (latest: 0002_notes) — run `forge db migrate compose`",
    ]);
  });

  it("finds nothing wrong when every digest matches the snapshot", async () => {
    const { run } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS) });

    expect((await checkSchemaDrift(run, NO_REPLAY)).problems).toEqual([]);
  });

  it("compares the replayed migrations against the declared schema when --replay asks, though the digests agree", async () => {
    const { run, io } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS) });
    wire(io, { baseline: [USERS], desired: [USERS_WITH_NICKNAME] });

    expect((await checkSchemaDrift(run, { replay: true, cache: true })).problems).toEqual([
      "table users: differs between the replayed migrations and the declared schema",
    ]);
  });

  it("replays and finds nothing when the replayed migrations agree with the loaded declarations", async () => {
    const { run, io } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS) });
    wire(io, { baseline: [USERS], desired: [USERS] });

    expect((await checkSchemaDrift(run, { replay: true, cache: true })).problems).toEqual([]);
  });

  it("matches a replayed name to the declared one as SQLite resolves it, so a case-only difference is none", async () => {
    const { run, io } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS) });
    wire(io, { baseline: [{ ...USERS, name: "Users" }], desired: [USERS] });

    expect((await checkSchemaDrift(run, { replay: true, cache: true })).problems).toEqual([]);
  });

  const HELD = JSON.stringify({ pid: 4242, startedAt: Date.parse("2026-09-11T09:59:00Z") });
  const scratchLock = (side: string) => `${ROOT}/.forge/scratch/compose/${side}/.forge/db-apply.lock`;

  for (const side of ["baseline", "desired"]) {
    it(`refuses a --replay while another run holds the ${side} scratch, running nothing on it`, async () => {
      const { run, io } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS), [scratchLock(side)]: HELD });
      wire(io, { baseline: [USERS], desired: [USERS] });

      await expect(checkSchemaDrift(run, { replay: true, cache: false })).rejects.toThrow(
        `Another forge db command holds ${scratchLock(side)} (pid 4242, since 2026-09-11T09:59:00.000Z)`,
      );
      expect([io.d1Calls, io.files.get(scratchLock(side))]).toEqual([[], HELD]);
    });
  }

  it("refuses a --replay of a checkout that composes nothing while another run holds the desired scratch", async () => {
    const { run, io } = context({ ...schemaAt(SCHEMA, [USERS]), [scratchLock("desired")]: HELD });

    await expect(checkSchemaDrift(run, { replay: true, cache: true })).rejects.toThrow(`Another forge db command holds ${scratchLock("desired")}`);
    expect(io.d1Calls).toEqual([]);
  });

  it("gives the scratch locks back once a --replay is done", async () => {
    const { run, io } = context({ ...migration, ...schemaAt(SCHEMA, [USERS]), [SNAPSHOT]: snapshotText(DIGESTS) });
    wire(io, { baseline: [USERS], desired: [USERS] });

    await checkSchemaDrift(run, { replay: true, cache: false });
    expect([io.files.has(scratchLock("baseline")), io.files.has(scratchLock("desired"))]).toEqual([false, false]);
    expect(io.lockVerbs).toEqual(["schema check", "schema check"]);
  });

  it("checks that the declarations execute, and holds nothing to a snapshot, for a checkout that composes nothing", async () => {
    const { run, io } = context(schemaAt(SCHEMA, [USERS]));
    wire(io, { baseline: [], desired: [USERS] });

    const report = await checkSchemaDrift(run, { replay: true, cache: true });

    expect(report.problems).toEqual([]);
    expect(report.snapshotPath).toBe(null);
  });

  it("refuses a declaration that does not execute under replay, for a checkout that composes nothing, and runs nothing without it", async () => {
    const { run, io } = context(schemaAt(SCHEMA, [USERS]));
    io.d1Rules.push({
      match: (statement) => statement.startsWith("CREATE TABLE"),
      reply: () => {
        throw new Error("near STRICT: syntax error");
      },
    });

    expect(await checkSchemaDrift(run, NO_REPLAY)).toEqual({ snapshotPath: null, schemas: [SCHEMA], problems: [] });
    expect(io.d1Calls).toEqual([]);
    await expect(checkSchemaDrift(run, { replay: true, cache: true })).rejects.toMatchObject({
      message: `${ROOT}/${SCHEMA} does not execute against an empty database:\nloading ${ROOT}/.forge/scratch/compose/desired/files/config_schema_sql.sql against scratch:compose-desired (app-db-compose-desired) failed:\nnear STRICT: syntax error`,
    });
  });
});

describe("formatSchemaCheck()", () => {
  it("says there is nothing to hold in step when nothing is declared", () => {
    expect(formatSchemaCheck({ snapshotPath: SNAPSHOT, schemas: [], problems: null })).toEqual([
      "config/db.config.ts names no `schemas`, and there is no snapshot — nothing to hold in step",
    ]);
  });

  it("names every declared schema when they match", () => {
    expect(formatSchemaCheck({ snapshotPath: SNAPSHOT, schemas: [LIB, SCHEMA], problems: [] })).toEqual([`${LIB}, ${SCHEMA} match ${SNAPSHOT}`]);
  });

  it("prints the snapshot path and an indented problem each", () => {
    expect(formatSchemaCheck({ snapshotPath: SNAPSHOT, schemas: [SCHEMA], problems: ["edited", "and renumbered"] })).toEqual([
      `${SNAPSHOT}:`,
      "  edited",
      "  and renumbered",
    ]);
  });
});
