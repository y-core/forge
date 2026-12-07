import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INVENTORY_SELECT } from "../../../storage/db/schema";
import type { CliContext } from "../../cli/types";
import { PLAIN } from "../../term/color";
import { bufferedIO, cfEnvelope, composed, fakeDbIo, minimalWranglerConfig, REMOTE_AUTH } from "../db.fixture";
import { formatComposeHeader } from "../schema/header";
import type { FakeDbIo, Home } from "../types";
import { RECORDED_CHECKSUM_SELECT } from "./checksum";
import { createDeployedMigrate } from "./deployed";
import { migrationsDigest } from "./files";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const NOW = new Date("2026-09-11T10:00:00Z");
const INIT = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;");
const GENERATED_INIT = `${formatComposeHeader({ desired: {}, baseline: migrationsDigest([]), forge: "test" }, INIT)}${INIT}`;
const INVENTORY = [{ type: "table", name: "users", tbl_name: "users", sql: INIT }];
const HOST = { schemas: ["schema.sql"], seeds: ["seeds"] };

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

function appRoot(over: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-deployed-"));
  roots.push(root);
  const config = minimalWranglerConfig(root, over);
  writeFileSync(config.path, config.text, "utf-8");
  return root;
}

function remoteIo(root: string): FakeDbIo {
  const io = fakeDbIo({ [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT }, { now: NOW, homes: [REMOTE_HOME] });
  io.d1Rules.push(
    {
      match: (statement) => statement === RECORDED_CHECKSUM_SELECT,
      reply: () => {
        throw new Error("no such table: _forge_migrations");
      },
    },
    { match: (statement) => statement === INVENTORY_SELECT, reply: INVENTORY },
  );
  io.restRules.push({ match: (url) => url.includes("/time_travel/bookmark"), reply: () => cfEnvelope({ bookmark: "bm-1" }) });
  return io;
}

function context(): { ctx: CliContext; out: string[] } {
  const io = bufferedIO();
  return { ctx: { io, out: PLAIN, err: PLAIN, width: 100 }, out: io.out };
}

describe("createDeployedMigrate", () => {
  it("skips a config with no top-level d1_databases, touching no database", async () => {
    const root = appRoot({ d1_databases: [] });
    const io = remoteIo(root);
    const outcome = await createDeployedMigrate({ io, host: HOST })({ commit: false, root, config: join(root, "wrangler.jsonc"), ctx: undefined });
    expect([outcome.kind, outcome.kind === "skipped" ? outcome.reason.endsWith("declares no d1_databases") : false, io.restCalls]).toEqual([
      "skipped",
      true,
      [],
    ]);
  });

  it("plans the pending migrations of the deployed database without a word on stdout or a write", async () => {
    const root = appRoot();
    const io = remoteIo(root);
    const { ctx, out } = context();
    const outcome = await createDeployedMigrate({ io, host: HOST })({ commit: false, root, config: join(root, "wrangler.jsonc"), ctx });
    expect([outcome, out, io.restCalls.some((call) => call.url.includes("/time_travel/bookmark"))]).toEqual([
      { kind: "planned", database: "app-db", target: "remote", pending: ["0001_init"] },
      [],
      false,
    ]);
  });

  it("applies them under --commit without asking, since apply runs with --yes", async () => {
    const root = appRoot();
    const io = remoteIo(root);
    const { ctx } = context();
    const outcome = await createDeployedMigrate({ io, host: HOST })({ commit: true, root, config: join(root, "wrangler.jsonc"), ctx });
    expect(outcome).toEqual({ kind: "applied", database: "app-db", target: "remote", applied: ["0001_init"] });
  });

  it("refuses a config declaring two D1 databases with the verb's own --db refusal", async () => {
    const second = { binding: "AUDIT", database_name: "audit-db", database_id: "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" };
    const root = appRoot({ d1_databases: [...(JSON.parse(minimalWranglerConfig("/").text) as { d1_databases: unknown[] }).d1_databases, second] });
    const migrate = createDeployedMigrate({ io: remoteIo(root), host: HOST });
    await expect(migrate({ commit: false, root, config: join(root, "wrangler.jsonc"), ctx: undefined })).rejects.toThrow("name one with --db");
  });
});
