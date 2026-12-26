import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";

import { createFakeBackupBucket } from "../../../storage/backup/backup.fixture";
import type { D1BackupSidecar } from "../../../storage/backup/types";
import type { WranglerConfig } from "../../cf/types";
import { CliError } from "../../cli/errors";
import { stylePlain } from "../../term/color";
import { createFakeDbIo, r2RestRules, REMOTE_AUTH } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { appHome, createStandbyHome } from "../home";
import type { DbConfig, DbRunContext, Home } from "../types";
import { exportReply, createFakeDatabase } from "./backup.fixture";
import { compareRowCounts, dumpHome, loadLocalDump, openBackupPorts, readLocalDump, resolveDumpSource } from "./dumps";

function config(r2: unknown[] | undefined, env: string | null = null, envR2?: unknown[], databaseId: string | null = "db-id"): DbConfig {
  return {
    configPath: "/app/wrangler.jsonc",
    env,
    config: { name: "app", r2_buckets: r2, env: envR2 === undefined ? {} : { staging: { r2_buckets: envR2 } } } as unknown as WranglerConfig,
    entry: { binding: "DB", databaseName: "app-db", databaseId, previewDatabaseId: null },
  } as unknown as DbConfig;
}

const at = (c: DbConfig) => ({ config: c, home: { databaseId: null } as unknown as Home });

const bucket = (binding: string) => ({ binding, bucket_name: binding.toLowerCase() });

describe("resolveDumpSource()", () => {
  it("takes BACKUPS among several, and --bucket over it", () => {
    expect(resolveDumpSource(at(config([bucket("MEDIA"), bucket("BACKUPS")])), {}).binding).toBe("BACKUPS");
    expect(resolveDumpSource(at(config([bucket("BACKUPS")])), { bucket: "OTHER" }).binding).toBe("OTHER");
    expect(resolveDumpSource(at(config([bucket("UPLOADS")])), { bucket: "UPLOADS" }).binding).toBe("UPLOADS");
  });

  it("reads an environment's own buckets, which wrangler does not inherit", () => {
    const staging = at(config([bucket("BACKUPS")], "staging", [{ binding: "BACKUPS", bucket_name: "staging-backups" }]));
    expect(resolveDumpSource(staging, {}).bucketName).toBe("staging-backups");
    expect(() => resolveDumpSource(at(config([bucket("BACKUPS")], "staging", [bucket("STAGING_DUMPS")])), {})).toThrow(
      "binds no R2 bucket named BACKUPS (it binds STAGING_DUMPS)",
    );
  });

  it("keys the dumps by the binding's database_id, else its name, under d1-backups unless --prefix says otherwise", () => {
    expect(resolveDumpSource(at(config([bucket("BACKUPS")])), {})).toEqual({
      binding: "BACKUPS",
      bucketName: "backups",
      prefix: "d1-backups",
      databaseId: "db-id",
    });
    expect(resolveDumpSource(at(config([bucket("BACKUPS")], null, undefined, null)), { prefix: "ops" })).toEqual({
      binding: "BACKUPS",
      bucketName: "backups",
      prefix: "ops",
      databaseId: "app-db",
    });
  });

  it("drops a --prefix's trailing slashes, as listD1Backups does, so a push checks its key against the prefix the listing reads", () => {
    expect(resolveDumpSource(at(config([bucket("BACKUPS")])), { prefix: "ops//" }).prefix).toBe("ops");
  });

  it("refuses a config with no BACKUPS binding, the only other bucket included, naming what it binds and both fixes", () => {
    const fix = "— declare one in r2_buckets to keep the dumps apart from other data, or pass --bucket";
    expect(() => resolveDumpSource(at(config(undefined)), {})).toThrow(`binds no R2 bucket named BACKUPS ${fix}`);
    expect(() => resolveDumpSource(at(config([bucket("UPLOADS")])), {})).toThrow(`binds no R2 bucket named BACKUPS (it binds UPLOADS) ${fix}`);
    expect(() => resolveDumpSource(at(config([bucket("A"), bucket("B")])), {})).toThrow(`binds no R2 bucket named BACKUPS (it binds A, B) ${fix}`);
  });
});

describe("resolveDumpSource() — the bucket and the database", () => {
  it("names the bucket the binding declares, and a --bucket no binding declares as the bucket itself", () => {
    expect(resolveDumpSource(at(config([{ binding: "BACKUPS", bucket_name: "app-backups" }])), {}).bucketName).toBe("app-backups");
    expect(resolveDumpSource(at(config([bucket("BACKUPS")])), { bucket: "loose-bucket" }).bucketName).toBe("loose-bucket");
  });

  it("keys a deployed target's dumps by the id its home addresses, a preview's own included", () => {
    const preview = { config: config([bucket("BACKUPS")]), home: { databaseId: "preview-id" } as unknown as Home };
    expect(resolveDumpSource(preview, {}).databaseId).toBe("preview-id");
  });
});

describe("compareRowCounts()", () => {
  const sidecar = { rows: { tasks: 2, gone: 1 } } as unknown as D1BackupSidecar;

  it("names each table whose count moved and each the database no longer declares, an empty table matching an absent count", () => {
    expect(
      compareRowCounts(
        sidecar,
        new Map([
          ["tasks", 3],
          ["empty", 0],
        ]),
      ),
    ).toEqual(["gone is in the dump and this database no longer declares it", "tasks: the dump holds 2 row(s) and the database now holds 3"]);
  });

  it("finds nothing when every count agrees", () => {
    expect(
      compareRowCounts(
        sidecar,
        new Map([
          ["tasks", 2],
          ["gone", 1],
        ]),
      ),
    ).toEqual([]);
  });

  it("holds the dump's sqlite_stat1, which an ANALYZE leaves and the live count never takes, to nothing, while an app table's drift still reports", () => {
    const analyzed = { rows: { tasks: 2, sqlite_sequence: 1, sqlite_stat1: 21 } } as unknown as D1BackupSidecar;
    const live = (tasks: number) =>
      new Map([
        ["tasks", tasks],
        ["sqlite_sequence", 1],
      ]);

    expect([compareRowCounts(analyzed, live(2)), compareRowCounts(analyzed, live(3))]).toEqual([
      [],
      ["tasks: the dump holds 2 row(s) and the database now holds 3"],
    ]);
  });
});

describe("openBackupPorts()", () => {
  const DB_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
  const AT = new Date("2026-11-02T03:00:00Z");
  const ACCOUNT = "https://api.cloudflare.com/client/v4/accounts/acct";

  function ported(place: "local" | "remote", databaseId: string | null = DB_ID): { run: DbRunContext; io: FakeDbIo; reachedLocally: string[] } {
    const declared: DbConfig = {
      ...config([{ binding: "BACKUPS", bucket_name: "app-backups" }]),
      root: "/app",
      entry: { binding: "DB", databaseName: "app-db", databaseId, previewDatabaseId: null },
      target: { place, database: null },
    } as DbConfig;
    const home = appHome(declared, REMOTE_AUTH);
    const io = createFakeDbIo({}, { homes: [home] });
    const reachedLocally: string[] = [];
    const localBucket = io.bucket.bind(io);
    const localDatabase = io.database.bind(io);
    io.bucket = (reached, binding) => (reachedLocally.push(`bucket ${binding}`), localBucket(reached, binding));
    io.database = (reached, binding) => (reachedLocally.push(`database ${binding}`), localDatabase(reached, binding));
    return { run: { config: declared, home, io, host: {}, json: false, yes: true, style: stylePlain, print: () => {} }, io, reachedLocally };
  }

  it("goes over REST for a remote target: the deployed bucket, D1's query for the census, D1's export, and a streamed upload", async () => {
    const { run, io, reachedLocally } = ported("remote");
    io.restRules.push(...r2RestRules(createFakeBackupBucket()), {
      match: (url) => url.endsWith("/export"),
      reply: () => exportReply({ status: "active", at_bookmark: "00000085-0000024c-00004c6d-8e61117bf38d7ad3" }),
    });
    io.d1Rules.push({ match: (statement) => statement === "SELECT 7 AS n", reply: [{ n: 7 }] });
    const ports = await openBackupPorts(run, resolveDumpSource(run, {}));

    expect(await ports.bucket.list({ prefix: "d1-backups/" })).toEqual({ objects: [], truncated: false });
    expect(await ports.database.prepare("SELECT 7 AS n").all()).toEqual({ results: [{ n: 7 }] });
    expect(await ports.transfer.startExport(AT)).toBe("00000085-0000024c-00004c6d-8e61117bf38d7ad3");
    expect(ports.upload).toBe("stream");
    expect(io.restCalls.map((call) => [call.method, call.url.split("?")[0], call.body === null ? null : JSON.parse(call.body)])).toEqual([
      ["GET", `${ACCOUNT}/r2/buckets/app-backups/objects`, null],
      ["POST", `${ACCOUNT}/d1/database/${DB_ID}/query`, { batch: [{ sql: "SELECT 7 AS n" }] }],
      ["POST", `${ACCOUNT}/d1/database/${DB_ID}/export`, { output_format: "polling" }],
    ]);
    expect(reachedLocally).toEqual([]);
  });

  it("goes through the dev session's own bindings for a local target, uploading the dump whole and sending nothing to Cloudflare", async () => {
    const { run, io, reachedLocally } = ported("local");
    const backups = createFakeBackupBucket();
    const source = createFakeDatabase();
    const standby = createFakeDatabase("CREATE TABLE marker (n INTEGER); INSERT INTO marker VALUES (7);");
    io.buckets.set("BACKUPS", backups);
    io.databases.set("DB", source);
    io.databases.set("STANDBY", standby);
    const ports = await openBackupPorts(run, resolveDumpSource(run, {}));
    const reachedOpening = [...reachedLocally];
    const target = await ports.transfer.openTarget({ standby: "STANDBY" });

    expect(reachedOpening).toEqual(["bucket BACKUPS", "database DB"]);
    expect(ports.bucket).toBe(backups);
    expect(ports.database).toBe(source);
    expect(ports.upload).toBe("whole");
    expect(await ports.transfer.startExport(AT)).toBe(`local-${AT.getTime()}`);
    expect(await ports.transfer.query(target, "SELECT n FROM marker")).toEqual([{ n: 7 }]);
    expect(io.restCalls).toEqual([]);
  });

  it.each(["eu", "atlantis", undefined])(
    "reaches a deployed bucket in the jurisdiction its binding declares, here %p, on every call",
    async (jurisdiction) => {
      const { run, io } = ported("remote");
      const declared = { binding: "BACKUPS", bucket_name: "held-data", ...(jurisdiction === undefined ? {} : { jurisdiction }) };
      Object.assign(run.config.config, { r2_buckets: [declared] });
      io.restRules.push(...r2RestRules(createFakeBackupBucket()));
      const { bucket: dumps } = await openBackupPorts(run, resolveDumpSource(run, {}));
      await dumps.put("d1-backups/a.sql", "x");
      await dumps.list();
      await dumps.get("d1-backups/a.sql");
      await dumps.delete("d1-backups/a.sql");
      expect(io.restCalls.map((call) => [call.method, call.headers["cf-r2-jurisdiction"]])).toEqual([
        ["PUT", jurisdiction],
        ["GET", jurisdiction],
        ["GET", jurisdiction],
        ["DELETE", jurisdiction],
      ]);
    },
  );

  it("refuses a remote target with no D1 id to address, before any request", async () => {
    const { run, io, reachedLocally } = ported("remote", null);
    const error = await openBackupPorts(run, resolveDumpSource(run, {})).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(CliError);
    expect(error).toMatchObject({ kind: "invalid-args", message: "remote (app-db) has no D1 id to address" });
    expect([io.restCalls, reachedLocally]).toEqual([[], []]);
  });
});

describe("the dump bucket on a standby target", () => {
  const APP_CONFIG = "/app/wrangler.jsonc";
  const STANDBY_CONFIG = "/app/.forge/standby/app-db-standby/wrangler.jsonc";
  const KEY = "d1-backups/db-id/2026-09-10T03:00:00.000Z-B1.sql";

  function placed(place: "local" | "standby"): { run: DbRunContext; io: FakeDbIo } {
    const declared = {
      ...config([{ binding: "BACKUPS", bucket_name: "app-backups" }]),
      root: "/app",
      target: { place, database: null },
    } as DbConfig;
    const io = createFakeDbIo();
    io.buckets.set("BACKUPS", createFakeBackupBucket());
    io.databases.set("DB", createFakeDatabase());
    const home = place === "standby" ? createStandbyHome(declared, io) : appHome(declared);
    return { run: { config: declared, home, io, host: {}, json: false, yes: true, style: stylePlain, print: () => {} }, io };
  }

  it("opens the bucket through the app's own config, whose r2_buckets the standby's generated config lacks, and the database through the standby's", async () => {
    const { run, io } = placed("standby");

    await openBackupPorts(run, resolveDumpSource(run, {}));

    expect(io.bindingCalls).toEqual([
      { kind: "bucket", binding: "BACKUPS", home: "standby", configPath: APP_CONFIG },
      { kind: "database", binding: "DB", home: "standby", configPath: STANDBY_CONFIG },
    ]);
  });

  it("opens both through the app's own config on a local target", async () => {
    const { run, io } = placed("local");

    await openBackupPorts(run, resolveDumpSource(run, {}));

    expect(io.bindingCalls).toEqual([
      { kind: "bucket", binding: "BACKUPS", home: "local", configPath: APP_CONFIG },
      { kind: "database", binding: "DB", home: "local", configPath: APP_CONFIG },
    ]);
  });

  it("reads a named dump's sidecar from the app's bucket on standby", async () => {
    const { run, io } = placed("standby");

    await expect(readLocalDump(run, resolveDumpSource(run, {}), KEY)).rejects.toThrow(
      `${KEY} has no sidecar in BACKUPS, so its backup never finished`,
    );
    expect(io.bindingCalls).toEqual([{ kind: "bucket", binding: "BACKUPS", home: "standby", configPath: APP_CONFIG }]);
  });

  it("loads a dump from the app's bucket into the standby home", async () => {
    const { run, io } = placed("standby");
    const dump = "CREATE TABLE notes (id INTEGER);\nINSERT INTO notes VALUES (1);";
    await (io.buckets.get("BACKUPS") as ReturnType<typeof createFakeBackupBucket>).put(KEY, dump);

    await loadLocalDump(
      run,
      resolveDumpSource(run, {}),
      { key: KEY, size: dump.length, md5: createHash("md5").update(dump).digest("hex") } as D1BackupSidecar,
      run.home,
    );

    expect(io.bindingCalls).toEqual([{ kind: "bucket", binding: "BACKUPS", home: "standby", configPath: APP_CONFIG }]);
    expect(io.d1Calls.map((call) => [call.home, call.statements])).toEqual([
      ["standby", ["CREATE TABLE notes (id INTEGER)", "INSERT INTO notes VALUES (1)"]],
    ]);
  });

  it("hands over statements SQLite accepts for a dump that clears sqlite_sequence and declares no AUTOINCREMENT table", async () => {
    const { run, io } = placed("standby");
    const dump = "CREATE TABLE notes (id INTEGER);\nDELETE FROM sqlite_sequence;";
    await (io.buckets.get("BACKUPS") as ReturnType<typeof createFakeBackupBucket>).put(KEY, dump);

    await loadLocalDump(
      run,
      resolveDumpSource(run, {}),
      { key: KEY, size: dump.length, md5: createHash("md5").update(dump).digest("hex") } as D1BackupSidecar,
      run.home,
    );

    const db = new Database(":memory:");
    for (const statement of io.d1Calls.flatMap((call) => call.statements)) db.exec(statement);
    expect(db.query("SELECT name FROM sqlite_master ORDER BY name").all()).toEqual([{ name: "notes" }, { name: "sqlite_sequence" }]);
  });
});

describe("dumpHome()", () => {
  it("is the run's own home for every place but standby", () => {
    for (const place of ["local", "remote", "preview"] as const) {
      const home = { label: `${place}-home` } as Home;
      expect(dumpHome({ config: { ...config([]), target: { place, database: null } } as DbConfig, home })).toBe(home);
    }
  });
});
