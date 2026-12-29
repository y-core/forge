import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { getPlatformProxy } from "wrangler";

import { checkSchemaHealth } from "../../src/storage/db/health";
import type { R2Bucket } from "../../src/storage/r2/types";
import { takeD1Census } from "../../src/tooling/db/backup/census";
import { dumpRowCounter } from "../../src/tooling/db/backup/meter";
import { backupKey, writeSidecar } from "../../src/tooling/db/backup/store";
import type { WritableBackupBucket } from "../../src/tooling/db/backup/types";
import type { BackupDatabase } from "../../src/tooling/db/backup/types";
import { formatComposeHeader } from "../../src/tooling/db/schema/header";
import { schemaModelSelects } from "../../src/tooling/db/schema/introspect";
import { runForgeDb, runWrangler } from "./cli";
import { type D1Handle, openD1, type WorkerdD1 } from "./d1";

const forgeRoot = fileURLToPath(new URL("../..", import.meta.url));
const fixturePath = join(forgeRoot, "tests", "fixtures", "db-migrate");

let root: string;
let migrations: string;

async function withD1<T>(use: (db: D1Handle) => Promise<T>): Promise<T> {
  // Closed before any `forge db` or `wrangler` call starts: two workerd processes on one database file can
  // meet SQLITE_BUSY, and copying a file a live handle holds open can copy it torn.
  const db = await openD1(root);
  try {
    return await use(db);
  } finally {
    await db.dispose();
  }
}

async function seedLocalDump(): Promise<void> {
  const proxy = await getPlatformProxy<{ DB: WorkerdD1; BACKUPS: R2Bucket }>({
    configPath: join(root, "wrangler.jsonc"),
    persist: { path: join(root, ".wrangler", "state", "v3") },
    remoteBindings: false,
    envFiles: [],
  });
  try {
    const database = proxy.env.DB as unknown as BackupDatabase;
    const bucket = proxy.env.BACKUPS as unknown as WritableBackupBucket;
    const [statements] = await proxy.env.DB.prepare("PRAGMA miniflare_d1_export(?,?,?);").bind(0, 0).raw<string[]>();
    const dump = (statements ?? []).join("\n");
    const bytes = new TextEncoder().encode(dump);
    const counter = dumpRowCounter();
    counter.push(bytes);
    const at = new Date();
    const key = backupKey({ databaseId: "db-migrate-local", at, bookmark: `local-${at.getTime()}` });
    await proxy.env.BACKUPS.put(key, dump);
    await writeSidecar(bucket, {
      key,
      databaseId: "db-migrate-local",
      bookmark: `local-${at.getTime()}`,
      takenAt: at.toISOString(),
      size: bytes.byteLength,
      md5: createHash("md5").update(dump).digest("hex"),
      sha256: createHash("sha256").update(dump).digest("hex"),
      rows: counter.finish(),
      ...(await takeD1Census(database)),
    });
  } finally {
    await proxy.dispose();
  }
}

test.describe.configure({ timeout: 240_000 });

test.beforeAll(async () => {
  test.setTimeout(240_000);
  root = mkdtempSync(join(tmpdir(), "forge-db-migrate-"));
  migrations = join(root, "config", "db", "migrations");
  cpSync(join(fixturePath, "wrangler.jsonc"), join(root, "wrangler.jsonc"));
  mkdirSync(join(root, "config"));
  writeFileSync(
    join(root, "config", "db.config.ts"),
    `export const dbConfig = { schemas: ${JSON.stringify([join(forgeRoot, "src", "auth", "schema.sql")])} };\n`,
  );
  // Exit status first: it carries the command's own error, where the output assertion reports only
  // that a string is absent and throws the diagnostic away.
  const compose = await runForgeDb(root, ["migrate", "compose", "init"]);
  expect(compose.code, `compose init failed\n${compose.stdout}\n${compose.stderr}`).toBe(0);
  expect(`${compose.stdout}\n${compose.stderr}`.includes("create table auth_users")).toBe(true);
  const migrate = await runForgeDb(root, ["migrate", "--target", "local", "--yes"]);
  expect(migrate.code, `migrate failed\n${migrate.stdout}\n${migrate.stderr}`).toBe(0);
  expect(`${migrate.stdout}\n${migrate.stderr}`.includes("0001_init")).toBe(true);
});

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

test.describe("forge db migrate --target local against real D1", () => {
  test("creates the auth tables and both companion tables, and neither the wrangler history table nor the deleted meta table", async () => {
    const tables = await withD1(async (db) =>
      (await db.rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((row) => row.name),
    );
    for (const name of ["auth_users", "auth_credentials", "_forge_migrations", "_forge_seed_history"]) {
      expect(tables.includes(name)).toBe(true);
    }
    for (const name of ["d1_migrations", "forge_migrations", "forge_schema_meta"]) {
      expect(tables.includes(name)).toBe(false);
    }
  });

  test("records the applied migration under its checksum, with the fingerprint it certified on the same row", async () => {
    const applied = await withD1((db) =>
      db.rows<{ name: string; sha256: string; applied_at: number; fingerprint: string | null }>(
        "SELECT name, sha256, applied_at, fingerprint FROM _forge_migrations ORDER BY id",
      ),
    );
    expect(applied.map((m) => m.name)).toEqual(["0001_init"]);
    expect(applied[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(applied[0]?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(applied[0]?.applied_at)).toBe(true);
  });

  test("is a no-op the second time, and status --check exits 0", async () => {
    const again = await runForgeDb(root, ["migrate", "--target", "local", "--yes"]);
    expect(again.code).toBe(0);
    const status = await runForgeDb(root, ["migrate", "status", "--check", "--target", "local"]);
    expect(status.stderr).toBe("");
    expect(status.code).toBe(0);
  });

  test("lets migrate through a stamp edit and a restamp, since a migration's sha256 is over stamp-blanked bytes", async () => {
    const file = join(migrations, "0001_init.sql");
    const composed = readFileSync(file, "utf-8");
    writeFileSync(
      file,
      composed.replace(/"baseline":"[0-9a-f]*"/, '"baseline":"0000000000000000000000000000000000000000000000000000000000000000"'),
    );
    expect(readFileSync(file, "utf-8")).not.toBe(composed);
    const edited = await runForgeDb(root, ["migrate", "status", "--check", "--target", "local"]);
    expect(edited.stderr).toBe("");
    expect(edited.code).toBe(0);

    const restamp = await runForgeDb(root, ["migrate", "compose", "--restamp", "0001_init"]);
    expect(restamp.stderr).toBe("");
    expect(restamp.code).toBe(0);
    expect(readFileSync(file, "utf-8")).toBe(composed);
    const status = await runForgeDb(root, ["migrate", "status", "--check", "--target", "local"]);
    expect(status.stderr).toBe("");
    expect(status.code).toBe(0);
    expect(status.stdout.includes("mismatch")).toBe(false);

    const migrate = await runForgeDb(root, ["migrate", "--target", "local", "--yes"]);
    expect(migrate.stderr.includes("edited after they were applied")).toBe(false);
    expect(migrate.code).toBe(0);
  });

  test("makes status --check exit 1 when an applied migration's file has been edited", async () => {
    const tampered = mkdtempSync(join(tmpdir(), "forge-db-tampered-"));
    cpSync(root, tampered, { recursive: true });
    const file = join(tampered, "config", "db", "migrations", "0001_init.sql");
    writeFileSync(file, `${readFileSync(file, "utf-8")}\n-- edited after apply\n`);
    try {
      const status = await runForgeDb(tampered, ["migrate", "status", "--check", "--target", "local"]);
      expect(status.code).toBe(1);
      expect(`${status.stdout}\n${status.stderr}`.includes("0001_init")).toBe(true);
    } finally {
      rmSync(tampered, { recursive: true, force: true });
    }
  });

  test("makes migrate refuse the edited history, naming the file and the repair", async () => {
    const tampered = mkdtempSync(join(tmpdir(), "forge-db-tampered-"));
    cpSync(root, tampered, { recursive: true });
    const file = join(tampered, "config", "db", "migrations", "0001_init.sql");
    writeFileSync(file, `${readFileSync(file, "utf-8")}\n-- edited after apply\n`);
    try {
      const migrate = await runForgeDb(tampered, ["migrate", "--target", "local", "--yes"]);
      expect(migrate.code).toBe(1);
      expect(
        migrate.stderr.includes(
          "has applied migrations whose files were edited after they were applied:\n  0001_init\nRestore each file from version control to the bytes _forge_migrations recorded, or reset the database; forge will not apply over an edited history.",
        ),
      ).toBe(true);
    } finally {
      rmSync(tampered, { recursive: true, force: true });
    }
  });

  test("finds the composed migration to be exactly what every declared schema builds", async () => {
    const compose = await runForgeDb(root, ["migrate", "compose", "--dry-run"]);
    expect(compose.stderr).toBe("");
    expect(compose.code).toBe(0);
    expect(compose.stdout.trim()).toBe(`no changes — ${migrations} already produces every declared schema`);
    const check = await runForgeDb(root, ["schema", "check", "--replay"]);
    expect(check.code).toBe(0);
  });

  test("reports match through the schema health read", async () => {
    const health = await withD1((db) => checkSchemaHealth(db.binding));
    expect(health.state).toBe("match");
    expect(health.actual).toMatch(/^[0-9a-f]{64}$/);
    expect(health.actual).toBe(health.recorded);
    expect(Object.keys(health).sort()).toEqual(["actual", "recorded", "state"]);
  });

  test("refuses a migration that only fails on data, on a copy restored from an R2 dump, leaving the target alone", async () => {
    const user = (id: string, key: string) =>
      `INSERT INTO auth_users (id, email, email_key, is_admin, created_at, updated_at) VALUES (X'${id}', 'ada@example.com', '${key}', 0, 1, 1)`;
    await withD1(async (db) => {
      await db.exec(user("01010101010101010101010101010101", "one@example.com"));
      await db.exec(user("02020202020202020202020202020202", "two@example.com"));
    });

    await seedLocalDump();

    const rehearsed = mkdtempSync(join(tmpdir(), "forge-db-rehearse-"));
    cpSync(root, rehearsed, { recursive: true });
    const body = "CREATE UNIQUE INDEX auth_users_email ON auth_users (email);\n";
    writeFileSync(
      join(rehearsed, "config", "db", "migrations", "0002_email_unique.sql"),
      `${formatComposeHeader({ desired: {}, baseline: "", forge: "0.0.0" }, body)}${body}`,
    );
    let copy: D1Handle | null = null;
    try {
      const migrate = await runForgeDb(rehearsed, ["migrate", "--target", "local", "--yes", "--rehearse"]);
      expect(migrate.code).toBe(1);
      expect(migrate.stderr.includes("the rehearsal failed on 0002_email_unique")).toBe(true);

      copy = await openD1(rehearsed);
      const indexes = await copy.rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'auth_users_email'");
      expect(indexes.length).toBe(0);
    } finally {
      await copy?.dispose();
      rmSync(rehearsed, { recursive: true, force: true });
    }
  });

  test("refuses a local migration whose deferred foreign key fails at commit, naming the child and the parent, and applies nothing", async () => {
    const orphaned = mkdtempSync(join(tmpdir(), "forge-db-orphan-"));
    cpSync(root, orphaned, { recursive: true });
    const body =
      "PRAGMA defer_foreign_keys = true;\n" +
      "CREATE TABLE parent (id INTEGER PRIMARY KEY);\n" +
      "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent (id));\n" +
      "INSERT INTO child (id, parent_id) VALUES (1, 99);\n";
    writeFileSync(
      join(orphaned, "config", "db", "migrations", "0002_orphan.sql"),
      `${formatComposeHeader({ desired: {}, baseline: "", forge: "0.0.0" }, body)}${body}`,
    );
    let copy: D1Handle | null = null;
    try {
      const migrate = await runForgeDb(orphaned, ["migrate", "--target", "local", "--yes"]);
      expect(migrate.code, migrate.stderr).toBe(1);
      expect(migrate.stderr).toContain("FOREIGN KEY constraint failed: child first held a row with no match in parent after `INSERT INTO child");

      const status = await runForgeDb(orphaned, ["migrate", "status", "--check", "--target", "local"]);
      expect(status.code).toBe(1);
      copy = await openD1(orphaned);
      expect({
        applied: (await copy.rows<{ name: string }>("SELECT name FROM _forge_migrations ORDER BY id")).map((row) => row.name),
        tables: await copy.rows("SELECT name FROM sqlite_master WHERE name IN ('parent', 'child')"),
      }).toEqual({ applied: ["0001_init"], tables: [] });
    } finally {
      await copy?.dispose();
      rmSync(orphaned, { recursive: true, force: true });
    }
  });

  async function inFreshApp(use: (app: string, compose: (name: string, body: string) => void) => Promise<void>): Promise<void> {
    const app = mkdtempSync(join(tmpdir(), "forge-db-batch-"));
    const dir = join(app, "config", "db", "migrations");
    mkdirSync(dir, { recursive: true });
    cpSync(join(fixturePath, "wrangler.jsonc"), join(app, "wrangler.jsonc"));
    try {
      await use(app, (name, body) =>
        writeFileSync(join(dir, `${name}.sql`), `${formatComposeHeader({ desired: {}, baseline: "", forge: "0.0.0" }, body)}${body}`),
      );
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }

  async function execOn(app: string, sql: string): Promise<void> {
    const db = await openD1(app);
    try {
      await db.exec(sql);
    } finally {
      await db.dispose();
    }
  }

  const migrateLocal = (app: string) => runForgeDb(app, ["migrate", "--target", "local", "--yes"]);
  const NOTES = "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);\n";
  const UNIQUE_BODY = "CREATE UNIQUE INDEX notes_body ON notes (body);\n";
  const TAGS = "CREATE TABLE tags (id INTEGER PRIMARY KEY);\n";
  const DUPLICATES = "INSERT INTO notes (id, body) VALUES (1, 'a'), (2, 'a');\n";

  test("resumes a first apply that stopped part-way, once the rows its next file refuses are gone", async () => {
    await inFreshApp(async (app, compose) => {
      await execOn(app, NOTES + DUPLICATES);
      compose("0001_tags", TAGS);
      compose("0002_unique", UNIQUE_BODY);
      const stopped = await migrateLocal(app);
      expect([stopped.code, stopped.stderr.includes("UNIQUE constraint failed")]).toEqual([1, true]);
      await execOn(app, "DELETE FROM notes WHERE id = 2");
      const resumed = await migrateLocal(app);
      expect([resumed.code, resumed.stdout.includes("0001_tags"), resumed.stdout.includes("0002_unique")]).toEqual([0, false, true]);
    });
  });

  test("refuses to resume a part-applied batch over a certified schema, until a reset lets every migration run again", async () => {
    await inFreshApp(async (app, compose) => {
      compose("0001_notes", NOTES);
      const certified = await migrateLocal(app);
      expect(certified.code, certified.stderr).toBe(0);
      await execOn(app, DUPLICATES);
      compose("0002_tags", TAGS);
      compose("0003_unique", UNIQUE_BODY);
      const stopped = await migrateLocal(app);
      expect([stopped.code, stopped.stderr.includes("UNIQUE constraint failed")]).toEqual([1, true]);

      await execOn(app, "DELETE FROM notes WHERE id = 2");
      const retried = await migrateLocal(app);
      expect([retried.code, retried.stderr.includes("an earlier batch part-applied")]).toEqual([1, true]);

      const reset = await runForgeDb(app, ["reset", "--expect", "db-migrate-fixture", "--skip-backup-check", "--yes"]);
      expect(reset.code, reset.stderr).toBe(0);
      const rerun = await migrateLocal(app);
      expect(rerun.code, rerun.stderr).toBe(0);
    });
  });

  test("names each column holding a value D1's dumper would not reproduce, and none whose escape it writes intact", async () => {
    await withD1(async (db) => {
      await db.exec(
        "CREATE TABLE probe_hazard (id INTEGER PRIMARY KEY, crlf, lflf, plain, num);" +
          "INSERT INTO probe_hazard VALUES (1, 'a\\ry' || char(13), 'a\\ny' || char(10), 'a\\ny', 1.0);",
      );
      try {
        const hazards = (await takeD1Census(db.binding as unknown as BackupDatabase)).hazards.filter((hazard) => hazard.table === "probe_hazard");
        expect(hazards).toEqual([
          { table: "probe_hazard", column: "crlf", kind: "escape", count: 1 },
          { table: "probe_hazard", column: "lflf", kind: "escape", count: 1 },
          { table: "probe_hazard", column: "num", kind: "real", count: 1 },
        ]);
        const dump = await db.binding.prepare("PRAGMA miniflare_d1_export(?,?,?);").bind(1, 0, "probe_hazard").raw<string[]>();
        expect(dump[0]?.find((line) => line.startsWith("INSERT"))).toContain(",'a\\ny',");
      } finally {
        await db.exec("DROP TABLE probe_hazard");
      }
    });
  });

  test("reports mismatch once DDL is run by hand", async () => {
    const args = ["d1", "execute", "db-migrate-fixture", "--local", "--persist-to", join(root, ".wrangler", "state"), "--yes"];
    const stray = await runWrangler([...args, "--command", "CREATE TABLE stray (id INTEGER)"], root);
    expect(stray.code).toBe(0);
    await withD1(async (db) => {
      expect((await checkSchemaHealth(db.binding)).state).toBe("mismatch");
      // The CLI and the handle are one database, and the handle reads the table the CLI wrote — which
      // cannot hold if the handle's persist path has lost the `v3` segment wrangler wrote under.
      expect((await db.rows("SELECT name FROM sqlite_master WHERE name = 'stray'")).length).toBe(1);
    });
  });

  test("reads nothing through a handle pointed at the `--persist-to` parent of the state wrangler wrote", async () => {
    const parent = await openD1(root, join(root, ".wrangler", "state"));
    try {
      await expect(parent.rows("SELECT name FROM _forge_migrations")).rejects.toThrow(/no such table/i);
    } finally {
      await parent.dispose();
    }
  });

  test("lets D1's authorizer describe a table named with a leading underscore", async () => {
    await withD1(async (db) => {
      await db.exec(
        "CREATE TABLE IF NOT EXISTS _forge_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at INTEGER NOT NULL, fingerprint TEXT) STRICT;",
      );

      const columns = await db.rows<{ name: string }>("SELECT name FROM pragma_table_info('_forge_migrations') ORDER BY cid");
      expect(columns.map((column) => column.name)).toEqual(["id", "name", "sha256", "applied_at", "fingerprint"]);

      const rows = await db.rows<{ tbl: string }>(
        "SELECT m.name AS tbl, x.name FROM sqlite_master m JOIN pragma_table_xinfo(m.name) x WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND m.name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY m.name, x.cid",
      );
      expect(rows.some((row) => row.tbl === "_forge_migrations")).toBe(true);
    });
  });

  test("filters _forge_migrations out of the model read and leaves a decoy named xforge_decoy in it", async () => {
    await withD1(async (db) => {
      await db.exec("CREATE TABLE IF NOT EXISTS xforge_decoy (id INTEGER PRIMARY KEY) STRICT;");
      const selects = schemaModelSelects();

      const read = await Promise.all(Object.values(selects).map((select) => db.rows<Record<string, unknown>>(select)));
      const tables = (await db.rows<{ tbl: string }>(selects.columns)).map((row) => row.tbl);
      const inventory = (await db.rows<{ name: string }>(selects.inventory)).map((row) => row.name);
      expect([read.length, tables.includes("_forge_migrations"), tables.includes("xforge_decoy")]).toEqual([5, false, true]);
      expect([inventory.includes("_forge_migrations"), inventory.includes("xforge_decoy")]).toEqual([false, true]);
    });
  });
});
