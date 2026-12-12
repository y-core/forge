import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CliContext } from "../cli/types";
import { createColorize, stylePlain } from "../term/color";
import { resolveConfirmPrinter, resolveDbContext, SHARED_DB_FLAGS, withDbRun } from "./context";
import { createFakeDbIo, minimalWranglerConfig } from "./db.fixture";
import { DEFAULT_DB_CONFIG } from "./declared";
import type { SharedDbFlags } from "./types";

const roots: string[] = [];

function appRoot(hostConfig?: string, over: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-context-"));
  roots.push(root);
  const { path, text } = minimalWranglerConfig(root, over);
  writeFileSync(path, text, "utf-8");
  if (hostConfig !== undefined) {
    mkdirSync(join(root, "config"), { recursive: true });
    writeFileSync(join(root, DEFAULT_DB_CONFIG), hostConfig, "utf-8");
  }
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function flags(over: Partial<SharedDbFlags> & { root: string }): SharedDbFlags {
  return { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, json: false, yes: false, ...over };
}

describe("resolveDbContext()", () => {
  it("resolves the config and the home of the target, and prints through the context's stdout", async () => {
    const root = appRoot();
    const io = createFakeDbIo();
    const printed: string[] = [];
    const ctx: CliContext = {
      io: { stdout: (msg) => printed.push(msg), stderr: () => undefined, exit: (() => undefined) as unknown as (code: number) => never },
      out: stylePlain,
      err: stylePlain,
      width: 80,
    };
    const run = await resolveDbContext(flags({ root }), ctx, { io });
    run.print("one line");
    expect([run.config.root, run.home.label, run.home.dir, run.io === io, printed]).toEqual([root, "local", root, true, ["one line"]]);
  });

  it("resolves env.test's D1 entry and the tests home under --tests", async () => {
    const entry = { binding: "DB", database_name: "app-db-test", database_id: "id-test", migrations_dir: "config/db/migrations" };
    const root = appRoot(undefined, { env: { test: { d1_databases: [entry] } } });
    const run = await resolveDbContext(flags({ root, tests: true }), undefined, { io: createFakeDbIo() });
    expect([run.home.label, run.config.env, run.config.entry.databaseId]).toEqual(["tests", "test", "id-test"]);
  });

  it("refuses a remote target on env.test before any request, so every withDbRun verb inherits it", async () => {
    const entry = { binding: "DB", database_name: "app-db-test", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" };
    const root = appRoot(undefined, { env: { test: { d1_databases: [entry] } } });
    const io = createFakeDbIo();
    const body = () => Promise.resolve("ran");
    await expect(withDbRun(flags({ root, env: "test", target: "remote" }), undefined, { io }, body)).rejects.toThrow(
      "--target remote is refused for `env.test`",
    );
    expect(io.restCalls).toEqual([]);
  });

  it("styles a --json run plainly, whatever the terminal supports", async () => {
    const root = appRoot();
    const colored = createColorize(3);
    const ctx: CliContext = {
      io: { stdout: () => undefined, stderr: () => undefined, exit: (() => undefined) as unknown as (code: number) => never },
      out: colored,
      err: colored,
      width: 80,
    };
    const json = await resolveDbContext(flags({ root, json: true }), ctx, { io: createFakeDbIo() });
    const report = await resolveDbContext(flags({ root, json: false }), ctx, { io: createFakeDbIo() });
    expect([json.json, json.style === stylePlain, report.json, report.style === colored]).toEqual([true, true, false, true]);
  });

  it("styles plainly when there is no terminal context at all", async () => {
    const run = await resolveDbContext(flags({ root: appRoot() }), undefined, { io: createFakeDbIo() });
    expect(run.style === stylePlain).toBe(true);
  });

  it("carries --yes through, so a destructive verb knows it was permitted", async () => {
    const root = appRoot();
    const permitted = await resolveDbContext(flags({ root, yes: true }), undefined, { io: createFakeDbIo() });
    const asked = await resolveDbContext(flags({ root }), undefined, { io: createFakeDbIo() });
    expect([permitted.yes, asked.yes]).toEqual([true, false]);
  });

  it("gives a standby target a generated home, written through the injected I/O", async () => {
    const root = appRoot();
    const io = createFakeDbIo();
    const run = await resolveDbContext(flags({ root, target: "standby" }), undefined, { io });
    expect([run.home.label, run.home.database, run.home.dir, run.home.synthesized]).toEqual([
      "standby",
      "app-db-standby",
      join(root, ".forge", "standby", "app-db-standby"),
      true,
    ]);
    expect(io.files.has(join(root, ".forge", "standby", "app-db-standby", "wrangler.jsonc"))).toBe(true);
  });

  it("loads the host config from config/db.config.ts under the root", async () => {
    const run = await resolveDbContext(flags({ root: appRoot('export const dbConfig = { seeds: ["fixtures/seeds"] };\n') }), undefined, {
      io: createFakeDbIo(),
    });
    expect(run.host).toEqual({ seeds: ["fixtures/seeds"] });
  });

  it("refuses a host config whose field is the wrong shape, naming the file and the field", async () => {
    const bare = appRoot('export const dbConfig = { schemas: "schema.sql" };\n');
    await expect(resolveDbContext(flags({ root: bare }), undefined, { io: createFakeDbIo() })).rejects.toThrow(
      'config/db.config.ts: schemas: Invalid type: Expected Array but received "schema.sql"',
    );

    const typo = appRoot('export const dbConfig = { seedsDir: "fixtures/seeds" };\n');
    await expect(resolveDbContext(flags({ root: typo }), undefined, { io: createFakeDbIo() })).rejects.toThrow(
      "config/db.config.ts: seedsDir: Invalid key",
    );
  });

  it("is an empty host config when the app declares none", async () => {
    const run = await resolveDbContext(flags({ root: appRoot() }), undefined, { io: createFakeDbIo() });
    expect(run.host).toEqual({});
  });

  it("takes the host config an override supplies instead of reading the file", async () => {
    const root = appRoot('export const dbConfig = { seedsDir: "fixtures/seeds" };\n');
    const run = await resolveDbContext(flags({ root }), undefined, { io: createFakeDbIo(), host: { snapshot: "db/schema.snapshot.json" } });
    expect(run.host).toEqual({ snapshot: "db/schema.snapshot.json" });
  });

  it("resolves the root before anything is read from it", async () => {
    const root = appRoot();
    const run = await resolveDbContext(flags({ root: join(root, "migrations", "..") }), undefined, { io: createFakeDbIo() });
    expect([run.config.root, run.config.configPath]).toEqual([root, join(root, "wrangler.jsonc")]);
  });

  it("refuses a target the config cannot serve", async () => {
    const root = appRoot();
    await expect(resolveDbContext(flags({ root, target: "preview" }), undefined, { io: createFakeDbIo() })).rejects.toThrow(
      "preview is refused while wrangler.jsonc has no preview_database_id — create it with `wrangler d1 create` and set its id as preview_database_id, then retry",
    );
  });
});

describe("withDbRun()", () => {
  it("releases every local handle after the body returns, and after it throws", async () => {
    const root = appRoot();
    const io = createFakeDbIo();
    const seen = await withDbRun(flags({ root }), undefined, { io }, async () => io.closed.length);
    expect([seen, io.closed]).toEqual([0, ["*"]]);

    const failing = withDbRun(flags({ root }), undefined, { io }, () => Promise.reject(new Error("the body failed")));
    await expect(failing).rejects.toThrow("the body failed");
    expect(io.closed).toEqual(["*", "*"]);
  });
});

describe("resolveConfirmPrinter()", () => {
  it("sends a confirmation to stderr under --json, so stdout stays the one JSON document, and to stdout otherwise", async () => {
    const root = appRoot();
    const io = createFakeDbIo();
    const printed: string[] = [];
    const ctx: CliContext = {
      io: { stdout: (msg) => printed.push(msg), stderr: () => undefined, exit: (() => undefined) as unknown as (code: number) => never },
      out: stylePlain,
      err: stylePlain,
      width: 80,
    };
    resolveConfirmPrinter(await resolveDbContext(flags({ root, json: true }), ctx, { io }))("About to restore");
    resolveConfirmPrinter(await resolveDbContext(flags({ root }), ctx, { io }))("About to reset");
    expect([io.logs, printed]).toEqual([["About to restore"], ["About to reset"]]);
  });
});

describe("SHARED_DB_FLAGS", () => {
  it("defaults the target to the app's own local database and the config to wrangler.jsonc", () => {
    expect([SHARED_DB_FLAGS.target.default, SHARED_DB_FLAGS.config.default, SHARED_DB_FLAGS.target.short, SHARED_DB_FLAGS.config.short]).toEqual([
      "local",
      "wrangler.jsonc",
      "t",
      "c",
    ]);
  });

  it("declares json and yes as boolean flags, and db, env and root as strings", () => {
    expect([
      SHARED_DB_FLAGS.json.type,
      SHARED_DB_FLAGS.yes.type,
      SHARED_DB_FLAGS.db.type,
      SHARED_DB_FLAGS.env.type,
      SHARED_DB_FLAGS.root.type,
    ]).toEqual(["boolean", "boolean", "string", "string", "string"]);
  });
});
