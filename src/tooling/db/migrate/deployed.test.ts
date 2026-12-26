import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INVENTORY_SELECT } from "../../../storage/db/schema";
import { createSyncAccountCommand } from "../../cf/account/commands";
import { DEPLOY_VERB_FLAGS } from "../../cf/dev/deploy";
import { createSyncZoneCommand } from "../../cf/zone/commands";
import type { CliContext } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { resolveDbConfig } from "../config";
import { SHARED_DB_FLAGS } from "../context";
import { bufferedIO, cfEnvelope, composed, createFakeDbIo, minimalWranglerConfig, REMOTE_AUTH } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { formatComposeHeader } from "../schema/header";
import { isReadOnlyBatch } from "../sql";
import type { Home } from "../types";
import { RECORDED_CHECKSUM_SELECT } from "./checksum";
import { createDeployedMigrate } from "./deployed";
import { migrationsDigest } from "./files";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const fixedNow = new Date("2026-09-11T10:00:00Z");
const init = composed("CREATE TABLE users (id INTEGER PRIMARY KEY) STRICT;");
const GENERATED_INIT = `${formatComposeHeader({ desired: {}, baseline: migrationsDigest([]), forge: "test" }, init)}${init}`;
const INVENTORY = [{ type: "table", name: "users", tbl_name: "users", sql: init }];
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
  const io = createFakeDbIo(
    { [join(root, "config", "db", "migrations", "0001_init.sql")]: GENERATED_INIT },
    { now: fixedNow, homes: [REMOTE_HOME] },
  );
  io.d1Rules.push(
    {
      match: (statement) => statement === RECORDED_CHECKSUM_SELECT,
      reply: () => {
        throw new Error("no such table: _forge_migrations");
      },
    },
    { match: (statement) => statement === INVENTORY_SELECT, reply: INVENTORY },
  );
  io.restRules.push({
    match: (url) => url.includes("/time_travel/bookmark"),
    reply: () => cfEnvelope({ bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ab1" }),
  });
  return io;
}

function context(): { ctx: CliContext; out: string[] } {
  const io = bufferedIO();
  return { ctx: { io, out: stylePlain, err: stylePlain, width: 100 }, out: io.out };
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
    const sentToDeployed = io.restCalls.flatMap((call) => {
      const body = JSON.parse(call.body ?? "{}") as { sql?: string; batch?: { sql: string }[] };
      return body.batch?.map((statement) => statement.sql) ?? (body.sql === undefined ? [] : [body.sql]);
    });
    expect([io.d1Calls.filter((call) => call.place !== "local"), sentToDeployed.length > 0, isReadOnlyBatch(sentToDeployed)]).toEqual([
      [],
      true,
      true,
    ]);
  });

  it("applies them under --commit without asking, since apply runs with --yes", async () => {
    const root = appRoot();
    const io = remoteIo(root);
    const { ctx } = context();
    const outcome = await createDeployedMigrate({ io, host: HOST })({ commit: true, root, config: join(root, "wrangler.jsonc"), ctx });
    expect(outcome).toEqual({ kind: "applied", database: "app-db", target: "remote", applied: ["0001_init"] });
  });

  const REAL_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
  const AUDIT = { binding: "AUDIT", database_name: "audit-db", database_id: "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" };
  const APP = { binding: "DB", database_name: "app-db", database_id: REAL_ID };

  async function refusalOf(root: string, file = "wrangler.jsonc"): Promise<string> {
    const migrate = createDeployedMigrate({ io: remoteIo(root), host: HOST });
    return migrate({ commit: false, root, config: join(root, file), ctx: undefined }).then(
      () => "",
      (error: Error) => error.message,
    );
  }

  const targetsIn = (refusal: string) => [...refusal.matchAll(/forge db migrate --target (\S+)/g)].map((match) => match[1] ?? "");

  it("refuses a config declaring two D1 databases, naming the steps to run by hand", async () => {
    const refusal = await refusalOf(appRoot({ d1_databases: [APP, AUDIT] }));
    expect(refusal).toContain("declares 2 d1_databases, and `forge cf apply` migrates one: DB (app-db), AUDIT (audit-db)");
    expect(targetsIn(refusal)).toEqual(["remote:app-db", "remote:audit-db"]);
    expect(refusal).toEndWith("then `forge cf deploy`");
  });

  it("prints one migrate command per database, whose target resolves to one entry when two bindings share it", async () => {
    const root = appRoot({ d1_databases: [APP, { ...APP, binding: "READER" }, AUDIT] });
    const resolved = targetsIn(await refusalOf(root)).map((target) => resolveDbConfig({ root, config: "wrangler.jsonc", target }).entry.databaseId);
    expect(resolved).toEqual([REAL_ID, AUDIT.database_id]);
  });

  it.each(["TBD", ""])("prints a migrate command for each of two databases that share the placeholder id %p", async (database_id) => {
    const root = appRoot({
      d1_databases: [
        { ...APP, database_id },
        { ...AUDIT, database_id },
      ],
    });
    expect(targetsIn(await refusalOf(root))).toEqual(["remote:app-db", "remote:audit-db"]);
  });

  it.each([
    ["other.jsonc", "wrangler.jsonc"],
    ["wrangler.jsonc", "wrangler.json"],
  ])("names %s on each command that takes a config, beside a %s, and prints no flag a command lacks", async (file, beside) => {
    const root = appRoot({ d1_databases: [APP, AUDIT] });
    const text = readFileSync(join(root, "wrangler.jsonc"), "utf-8");
    for (const name of [file, beside]) writeFileSync(join(root, name), text);
    const refusal = await refusalOf(root, file);

    const declared: [string, object][] = [
      ["forge cf sync zone", createSyncZoneCommand().flags],
      ["forge cf sync", createSyncAccountCommand().flags],
      ["forge db migrate", SHARED_DB_FLAGS],
      ["forge cf deploy", DEPLOY_VERB_FLAGS.deploy],
    ];
    const steps = refusal.slice(refusal.indexOf("by hand instead"));
    const commands = [...steps.matchAll(/`(forge [^`]+)`/g)].map((match) => match[1] ?? "");
    const undeclared = commands.flatMap((command) => {
      const flags = declared.find(([name]) => command.startsWith(name))?.[1] ?? {};
      return [...command.matchAll(/--([a-z-]+)/g)].map((match) => match[1] ?? "").filter((flag) => !(flag in flags));
    });
    expect([commands.length, undeclared]).toEqual([5, []]);
    expect(commands.filter((command) => command.includes(file))).toHaveLength(4);
    expect(refusal).toEndWith(`\`forge cf deploy\`, once ${file} is the config it finds, since it takes no other`);
  });
});
