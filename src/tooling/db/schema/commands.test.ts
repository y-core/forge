import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { execute } from "../../cli/execute";
import { OXLINT_BASE } from "../../gate/checks/config-files";
import { createDbCommands } from "../commands";
import { bufferedIO, createFakeDbIo, minimalWranglerConfig, schemaModelRows } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { sha256 } from "../digest";
import { migrationsDigest } from "../migrate/files";
import type { DbHostConfig } from "../types";
import { buildSchemaSnapshot, formatSchemaSnapshot } from "./snapshot";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixedNow = new Date("2026-09-11T10:00:00Z");

const USERS_DDL = "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL) STRICT";
const APP_MIGRATION = `${USERS_DDL};\n`;
const LIB_SCHEMA_TEXT = "CREATE TABLE acme_things (id INTEGER PRIMARY KEY) STRICT;\n";
const SCHEMA_TEXT = `${USERS_DDL};\n`;

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-schema-"));
  roots.push(root);
  const config = minimalWranglerConfig(root);
  writeFileSync(config.path, config.text, "utf-8");
  return root;
}

interface Paths {
  readonly root: string;
  readonly schema: string;
  readonly snapshot: string;
  readonly libSchema: string;
}

function paths(root: string): Paths {
  const lib = join(root, "node_modules", "acme-lib");
  return {
    root,
    schema: join(root, "schema.sql"),
    snapshot: join(root, "config", "db", "schema.snapshot.json"),
    libSchema: join(lib, "schema.sql"),
  };
}

function twoSchemaFiles(root: string): Record<string, string> {
  return {
    [join(root, "node_modules", "acme-lib", "schema.sql")]: LIB_SCHEMA_TEXT,
    [join(root, "config", "db", "migrations", "0001_init.sql")]: APP_MIGRATION,
  };
}

const libDeclared = join("node_modules", "acme-lib", "schema.sql");
const HOST: DbHostConfig = { schemas: [libDeclared, "schema.sql"] };

function snapshotFile(desiredText: string, migrations: readonly { name: string; sql: string }[]): string {
  return formatSchemaSnapshot(
    buildSchemaSnapshot({
      desired: { [libDeclared]: sha256(LIB_SCHEMA_TEXT), "schema.sql": sha256(desiredText) },
      declared: {},
      migrationsDigest: migrationsDigest(migrations.map((m) => ({ name: m.name, sha256: sha256(m.sql) }))),
    }),
  );
}

async function drive(io: FakeDbIo, argv: string[], host: DbHostConfig = HOST): Promise<{ out: string[]; err: string[]; code: number | null }> {
  const buffer = bufferedIO();
  try {
    await execute(createDbCommands({ io, host }), argv, buffer);
  } catch {
    // `bufferedIO().exit` throws so an in-process run stops where the real CLI would.
  }
  return { out: [...buffer.out], err: [...buffer.err], code: buffer.code };
}

describe("forge db schema", () => {
  it("mounts check under schema, which the bare verb runs too", async () => {
    const schema = createDbCommands().commands.find((c) => c.name === "schema");
    expect(schema?.commands.map((c) => c.name)).toEqual(["check"]);

    const p = paths(appRoot());
    const files = {
      ...twoSchemaFiles(p.root),
      [p.schema]: SCHEMA_TEXT,
      [p.snapshot]: snapshotFile(SCHEMA_TEXT, [{ name: "0001_init", sql: APP_MIGRATION }]),
    };
    const bare = await drive(createFakeDbIo(files, { now: fixedNow }), ["schema", "--root", p.root]);
    expect(bare).toEqual(await drive(createFakeDbIo(files, { now: fixedNow }), ["schema", "check", "--root", p.root]));
    expect(bare.out).toEqual([`${libDeclared}, schema.sql match ${p.snapshot}`]);
  });

  it("exits 0 when every declared schema is in step with the snapshot", async () => {
    const p = paths(appRoot());
    const io = createFakeDbIo(
      { ...twoSchemaFiles(p.root), [p.schema]: SCHEMA_TEXT, [p.snapshot]: snapshotFile(SCHEMA_TEXT, [{ name: "0001_init", sql: APP_MIGRATION }]) },
      { now: fixedNow },
    );

    const result = await drive(io, ["schema", "check", "--root", p.root]);

    expect(result.out).toEqual([`${libDeclared}, schema.sql match ${p.snapshot}`]);
    expect(result.err).toEqual([]);
    expect(result.code).toBe(null);
  });

  it("exits 1 when a declared schema was edited after the last compose", async () => {
    const p = paths(appRoot());
    const io = createFakeDbIo(
      {
        ...twoSchemaFiles(p.root),
        [p.schema]: `${SCHEMA_TEXT}\nCREATE TABLE notes (id INTEGER PRIMARY KEY) STRICT;\n`,
        [p.snapshot]: snapshotFile(SCHEMA_TEXT, [{ name: "0001_init", sql: APP_MIGRATION }]),
      },
      { now: fixedNow },
    );

    const result = await drive(io, ["schema", "check", "--root", p.root]);

    expect(result.out).toEqual([`${p.snapshot}:`, "  schema.sql moved since the last compose"]);
    expect(result.err).toEqual(["Error: the declared schemas, the snapshot and the migrations are not in step — see above."]);
    expect(result.code).toBe(1);
  });

  it("prints the report as one JSON document under --json", async () => {
    const p = paths(appRoot());
    const io = createFakeDbIo(
      { ...twoSchemaFiles(p.root), [p.schema]: SCHEMA_TEXT, [p.snapshot]: snapshotFile(SCHEMA_TEXT, [{ name: "0001_init", sql: APP_MIGRATION }]) },
      { now: fixedNow },
    );

    const result = await drive(io, ["schema", "check", "--root", p.root, "--json"]);

    expect(result.out.length).toBe(1);
    expect(JSON.parse(result.out[0] ?? "")).toEqual({ snapshotPath: p.snapshot, schemas: [libDeclared, "schema.sql"], problems: [] });
    expect(result.code).toBe(null);
  });
});

describe("forge db types", () => {
  const HOST_APP: DbHostConfig = { schemas: ["schema.sql"] };
  const USERS_ROWS = {
    inventory: [{ type: "table", name: "users", tbl_name: "users", sql: USERS_DDL }],
    columns: [
      { tbl: "users", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
      { tbl: "users", cid: 1, name: "email", type: "TEXT", notnull: 1, dflt_value: null, pk: 0, hidden: 0 },
    ],
  };
  const USERS_TEXT = [
    "/** GENERATED by `forge db types` from the declared schemas — do not edit; run `forge db types` again. */",
    "",
    "export interface UsersRow {",
    "  id: number;",
    "  email: string;",
    "}",
    "",
    "export interface Tables {",
    "  users: UsersRow;",
    "}",
    "",
  ].join("\n");

  function typesIo(root: string, files: Record<string, string> = {}): FakeDbIo {
    const io = createFakeDbIo({ [join(root, "schema.sql")]: SCHEMA_TEXT, ...files }, { now: fixedNow });
    io.d1Rules.unshift({
      match: (_statement, home) => home.label === "scratch:compose-desired",
      reply: (statement) => schemaModelRows(statement, USERS_ROWS),
    });
    return io;
  }

  const typesPath = (root: string): string => join(root, "config", "db", "tables.ts");

  it("is a forge db verb", () => {
    expect(createDbCommands().commands.map((c) => c.name)).toContain("types");
  });

  it("writes the row types and says where", async () => {
    const root = appRoot();
    const io = typesIo(root);

    const result = await drive(io, ["types", "--root", root], HOST_APP);

    expect(result.out).toEqual([`wrote ${typesPath(root)}`]);
    expect(io.files.get(typesPath(root))).toBe(USERS_TEXT);
    expect(result.code).toBe(null);
  });

  it("exits 1 under --check when the file is not what the declared schemas generate", async () => {
    const root = appRoot();
    const io = typesIo(root, { [typesPath(root)]: `${USERS_TEXT}\n` });

    const result = await drive(io, ["types", "--check", "--root", root], HOST_APP);

    expect(result.out).toEqual([`${typesPath(root)} is not what schema.sql generate — run \`forge db types\``]);
    expect(result.err).toEqual(["Error: the row types are not what the declared schemas generate — see above."]);
    expect(result.code).toBe(1);
  });

  it("exits 1 under --check when the file is absent", async () => {
    const root = appRoot();

    const result = await drive(typesIo(root), ["types", "--check", "--root", root], HOST_APP);

    expect(result.out).toEqual([`${typesPath(root)} does not exist — run \`forge db types\` to write it`]);
    expect(result.code).toBe(1);
  });

  it("exits 0 under --check when the file is current", async () => {
    const root = appRoot();

    const result = await drive(typesIo(root, { [typesPath(root)]: USERS_TEXT }), ["types", "--check", "--root", root], HOST_APP);

    expect(result.out).toEqual([`${typesPath(root)} matches schema.sql`]);
    expect(result.code).toBe(null);
  });

  it("exits 0 under --check when config/db.config.ts names no schemas", async () => {
    const root = appRoot();

    const result = await drive(createFakeDbIo({}, { now: fixedNow }), ["types", "--check", "--root", root], {});

    expect(result.out).toEqual(["config/db.config.ts names no `schemas` — no row types to generate"]);
    expect(result.code).toBe(null);
  });

  describe("for declared schemas that create no tables", () => {
    const EMPTY_TEXT = [
      "/** GENERATED by `forge db types` from the declared schemas — do not edit; run `forge db types` again. */",
      "",
      "export interface Tables extends Record<never, never> {}",
      "",
    ].join("\n");

    function emptyIo(root: string): FakeDbIo {
      const io = createFakeDbIo({ [join(root, "schema.sql")]: "" }, { now: fixedNow });
      io.d1Rules.unshift({
        match: (_statement, home) => home.label === "scratch:compose-desired",
        reply: (statement) => schemaModelRows(statement, {}),
      });
      return io;
    }

    const FORGE = resolve(import.meta.dir, "../../../..");
    const forgeName = (JSON.parse(readFileSync(join(FORGE, "package.json"), "utf-8")) as { name: string }).name;

    function presetLint(text: string): { status: number | null; stdout: string } {
      const app = mkdtempSync(join(tmpdir(), "forge-db-types-lint-"));
      roots.push(app);
      mkdirSync(join(app, "node_modules", "@y-core"), { recursive: true });
      symlinkSync(FORGE, join(app, "node_modules", forgeName));
      mkdirSync(join(app, "config", "db"), { recursive: true });
      writeFileSync(join(app, ".oxlintrc.json"), JSON.stringify({ extends: [OXLINT_BASE] }));
      writeFileSync(join(app, "config", "db", "tables.ts"), text);
      const run = spawnSync(join(FORGE, "node_modules/.bin/oxlint"), ["--format", "unix", "-c", ".oxlintrc.json", "config"], {
        cwd: app,
        encoding: "utf8",
      });
      return { status: run.status, stdout: run.stdout };
    }

    it("writes a Tables map that extends Record<never, never>", async () => {
      const root = appRoot();
      const io = emptyIo(root);

      const result = await drive(io, ["types", "--root", root], HOST_APP);

      expect(result.out).toEqual([`wrote ${typesPath(root)}`]);
      expect(io.files.get(typesPath(root))).toBe(EMPTY_TEXT);
      expect(result.code).toBe(null);
    });

    it("writes a file the shipped lint preset passes, where a bare empty Tables interface fails no-empty-object-type", async () => {
      const root = appRoot();
      const io = emptyIo(root);
      await drive(io, ["types", "--root", root], HOST_APP);

      const written = presetLint(io.files.get(typesPath(root)) ?? "");
      const bare = presetLint(EMPTY_TEXT.replace(" extends Record<never, never>", ""));

      expect(written).toEqual({ status: 0, stdout: "" });
      const flagged = bare.stdout
        .split("\n")
        .filter((line) => line.endsWith("/typescript(no-empty-object-type)]"))
        .map((line) => line.slice(0, line.indexOf(":")));
      expect(flagged).toEqual(["config/db/tables.ts"]);
      expect(bare.status).toBe(1);
    });
  });

  it("prints the report as one JSON document under --check --json", async () => {
    const root = appRoot();

    const result = await drive(typesIo(root, { [typesPath(root)]: USERS_TEXT }), ["types", "--check", "--json", "--root", root], HOST_APP);

    expect(result.out.length).toBe(1);
    expect(JSON.parse(result.out[0] ?? "")).toEqual({ path: typesPath(root), schemas: ["schema.sql"], state: "current" });
    expect(result.code).toBe(null);
  });
});
