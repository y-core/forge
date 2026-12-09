import { afterAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFakeBackupBucket } from "../../../storage/backup/backup.fixture";
import type { WranglerConfig } from "../../cf/types";
import { writeFileAtomic } from "../../cf/write-atomic";
import { execute } from "../../cli/execute";
import { stylePlain } from "../../term/color";
import { createDbCommands } from "../commands";
import { bufferedIO, createFakeDbIo, onStdin, r2RestRules } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { appHome } from "../home";
import type { DbConfig, DbRunContext } from "../types";
import { describePromotion, executePromotion } from "./promote";
import { restoreReportKey } from "./report";
import type { D1RestoreReport } from "./types";
import type { PromotionPlan } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const OLD_ID = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

const CONFIG = `{
  // The app's own Worker.
  "name": "app",
  "compatibility_date": "2026-01-01",
  "d1_databases": [
    { "binding": "LOGS", "database_name": "log-db", "database_id": "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" },
    {
      "binding": "DB",
      "database_name": "app-db", // the live database
      "database_id": "${OLD_ID}",
      "migrations_dir": "config/db/migrations",
    },
  ],
  "r2_buckets": [{ "binding": "BACKUPS", "bucket_name": "backups" }],
}
`;

const REPORT: D1RestoreReport = {
  databaseId: "9f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
  name: "app-db-restore-1",
  key: `d1-backups/${OLD_ID}/2026-11-02T03:00:00.000Z-B1.sql`,
  bookmark: "B9",
  queries: 4,
  mismatches: [],
};

const reportKey = restoreReportKey({ databaseId: OLD_ID, restoredId: REPORT.databaseId });

function appRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-promote-"));
  roots.push(root);
  writeFileSync(join(root, "wrangler.jsonc"), CONFIG);
  return root;
}

function diskIo(report: unknown): FakeDbIo {
  const io = createFakeDbIo();
  io.readText = (path) => readFileSync(path, "utf-8");
  io.writeText = (path, text) => writeFileSync(path, text);
  io.writeTextKeepingMode = (path, text) => writeFileAtomic(path, text, "preserve");
  const bucket = createFakeBackupBucket();
  if (report !== null) bucket.objects.set(reportKey, { bytes: new TextEncoder().encode(JSON.stringify(report)) });
  io.restRules.push(...r2RestRules(bucket));
  return io;
}

async function runCli(io: FakeDbIo, argv: string[]): Promise<{ out: string[]; err: string[]; code: number | null }> {
  const buffer = bufferedIO();
  try {
    await execute(createDbCommands({ io }), argv, buffer);
  } catch {
    // `bufferedIO().exit` throws so a failing run stops here rather than ending the process.
  }
  return buffer;
}

const REMOTE = ["--target", "remote", "--db", "DB"];

describe("forge db promote", () => {
  it("points the binding at the restored database the report in R2 names, changing nothing else in the file", async () => {
    const root = appRoot();
    const buffer = await runCli(diskIo(REPORT), ["promote", "--root", root, ...REMOTE, "--restored", REPORT.databaseId, "--yes"]);

    expect(buffer.err).toEqual([]);
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toBe(
      CONFIG.replace(`"database_name": "app-db", // the live database`, `"database_name": "app-db-restore-1", // the live database`).replace(
        `"database_id": "${OLD_ID}"`,
        `"database_id": "${REPORT.databaseId}"`,
      ),
    );
    expect(readdirSync(root)).toEqual(["wrangler.jsonc"]);
    expect(buffer.out).toEqual([
      `✓ DB names app-db-restore-1 (${REPORT.databaseId}) in ${join(root, "wrangler.jsonc")}`,
      `  app-db (${OLD_ID}) is kept as it was — swap back with: forge db promote --root '${root}' --config '${join(root, "wrangler.jsonc")}' --target remote --db 'DB' --database-id '${OLD_ID}' --database-name 'app-db'`,
      "  the deployed app still reads the old database until you deploy",
    ]);
  });

  it("keeps a 0644 config at 0644, since the file is committed and read by every tool in the checkout", async () => {
    const root = appRoot();
    chmodSync(join(root, "wrangler.jsonc"), 0o644);

    const buffer = await runCli(diskIo(REPORT), ["promote", "--root", root, ...REMOTE, "--restored", REPORT.databaseId, "--yes"]);

    expect([buffer.err, statSync(join(root, "wrangler.jsonc")).mode & 0o777]).toEqual([[], 0o644]);
  });

  it("refuses a restore whose report holds a mismatch, writing nothing", async () => {
    const root = appRoot();
    const report = { ...REPORT, mismatches: ["notes holds 1 rows, but the dump holds 2"] };
    const buffer = await runCli(diskIo(report), ["promote", "--root", root, ...REMOTE, "--restored", REPORT.databaseId, "--yes"]);

    expect(buffer.err.join("\n")).toContain(
      "app-db-restore-1 differs from the dump it was restored from, so it is not promoted:\n  notes holds 1 rows",
    );
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toBe(CONFIG);
  });

  it("refuses, writing nothing, a restore of another database's dump and a report whose id is not a D1 id", async () => {
    for (const [report, message] of [
      [
        { ...REPORT, key: "d1-backups/1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a/2026-11-02T03:00:00.000Z-B1.sql" },
        "was restored from a dump of database 1f8c2a5e",
      ],
      [{ ...REPORT, databaseId: "x; rm -rf /" }, `${reportKey} reports a restore into x; rm -rf /, not ${REPORT.databaseId}`],
      [{ ...REPORT, name: "a b" }, `names database "a b", which is not a D1 database name`],
    ] as const) {
      const root = appRoot();
      const buffer = await runCli(diskIo(report), ["promote", "--root", root, ...REMOTE, "--restored", REPORT.databaseId, "--yes"]);
      expect([buffer.err.join("\n").includes(message), readFileSync(join(root, "wrangler.jsonc"), "utf-8")]).toEqual([true, CONFIG]);
    }
  });

  it("refuses a report whose databaseId is not --restored, writing nothing", async () => {
    const root = appRoot();
    const other = "2f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
    const buffer = await runCli(diskIo({ ...REPORT, databaseId: other }), [
      "promote",
      "--root",
      root,
      ...REMOTE,
      "--restored",
      REPORT.databaseId,
      "--yes",
    ]);

    expect([buffer.err, readFileSync(join(root, "wrangler.jsonc"), "utf-8")]).toEqual([
      [`Error: ${reportKey} reports a restore into ${other}, not ${REPORT.databaseId}`],
      CONFIG,
    ]);
  });

  it("refuses a --restored that is not a D1 id before it asks R2 for anything, and edits nothing", async () => {
    const root = appRoot();
    const io = diskIo(REPORT);
    const buffer = await runCli(io, ["promote", "--root", root, ...REMOTE, "--restored", "i-7", "--yes"]);

    expect([buffer.err, io.restCalls, readFileSync(join(root, "wrangler.jsonc"), "utf-8")]).toEqual([
      [`Error: --restored "i-7" is not a D1 id`],
      [],
      CONFIG,
    ]);
  });

  it("refuses a --restored with no report in R2, editing nothing", async () => {
    const root = appRoot();
    const missing = "2f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";
    const buffer = await runCli(diskIo(REPORT), ["promote", "--root", root, ...REMOTE, "--restored", missing, "--yes"]);

    expect([buffer.err, readFileSync(join(root, "wrangler.jsonc"), "utf-8")]).toEqual([
      [
        `Error: BACKUPS holds no restore report at ${restoreReportKey({ databaseId: OLD_ID, restoredId: missing })} — restore with \`forge db restore --from\` first`,
      ],
      CONFIG,
    ]);
  });

  it("reads the report under --prefix", async () => {
    const root = appRoot();
    const io = diskIo(null);
    const bucket = createFakeBackupBucket();
    await bucket.put(restoreReportKey({ prefix: "ops/backups", databaseId: OLD_ID, restoredId: REPORT.databaseId }), JSON.stringify(REPORT));
    io.restRules.unshift(...r2RestRules(bucket));
    const buffer = await runCli(io, ["promote", "--root", root, ...REMOTE, "--prefix", "ops/backups/", "--restored", REPORT.databaseId, "--yes"]);

    expect([buffer.err, readFileSync(join(root, "wrangler.jsonc"), "utf-8").includes(`"database_id": "${REPORT.databaseId}"`)]).toEqual([[], true]);
  });

  it("writes nothing when the confirmation is declined", async () => {
    const root = appRoot();
    const io = diskIo(REPORT);
    await onStdin(true, "n", () => runCli(io, ["promote", "--root", root, ...REMOTE, "--restored", REPORT.databaseId]));
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toBe(CONFIG);
  });

  it("swaps back to a named database without a report", async () => {
    const root = appRoot();
    const argv = [
      "promote",
      "--root",
      root,
      ...REMOTE,
      "--database-id",
      "2f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
      "--database-name",
      "app-db-old",
      "--yes",
    ];
    const buffer = await runCli(diskIo(null), argv);
    expect(buffer.err).toEqual([]);
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toContain(`"database_id": "2f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a"`);
  });

  it("refuses a local target, both sources or neither, half an explicit database, and the database the binding already names", async () => {
    for (const [argv, message] of [
      [["--db", "DB", "--restored", REPORT.databaseId], "local has no binding to promote onto"],
      [[...REMOTE], "promote takes --restored <database id>, or --database-id and --database-name"],
      [[...REMOTE, "--restored", REPORT.databaseId, "--database-id", "x"], "promote takes --restored <database id>"],
      [[...REMOTE, "--database-id", "x"], "--database-id and --database-name go together"],
      [[...REMOTE, "--database-id", "x", "--database-name", "y"], `names database id "x", which is not a D1 id`],
      [[...REMOTE, "--database-id", OLD_ID, "--database-name", "app-db"], `DB already points at app-db (${OLD_ID})`],
    ] as const) {
      const root = appRoot();
      const buffer = await runCli(diskIo(null), ["promote", "--root", root, ...argv, "--yes"]);
      expect([buffer.err.join("\n").includes(message), readFileSync(join(root, "wrangler.jsonc"), "utf-8")]).toEqual([true, CONFIG]);
    }
  });

  it("refuses, leaving the file untouched, an edit that would not point the binding at the promoted database", () => {
    const io = createFakeDbIo();
    const configPath = "/app/wrangler.jsonc";
    io.writeText(configPath, CONFIG);
    const config: DbConfig = {
      root: "/app",
      configPath,
      config: { name: "app", compatibility_date: "2026-01-01" } as WranglerConfig,
      env: null,
      entry: { binding: "DB", databaseName: "app-db", databaseId: OLD_ID, previewDatabaseId: null },
      target: { place: "remote", database: null },
    };
    const run: DbRunContext = { config, home: appHome(config), io, host: {}, json: false, yes: true, style: stylePlain, print: () => {} };
    const to = { databaseId: REPORT.databaseId, name: REPORT.name };
    const plan: PromotionPlan = {
      configPath,
      binding: "DB",
      env: null,
      from: { databaseId: OLD_ID, name: "app-db" },
      to,
      edits: [
        { path: ["d1_databases", 0, "database_id"], value: to.databaseId },
        { path: ["d1_databases", 0, "database_name"], value: to.name },
      ],
    };

    expect(() => executePromotion(run, plan)).toThrow(`would not point DB at ${to.name} (${to.databaseId}), so it is left as it was`);
    expect(io.readText(configPath)).toBe(CONFIG);
  });
});

describe("describePromotion", () => {
  it("quotes every value in the swap-back command, so a pasted command runs as printed", () => {
    const target = (name: string, databaseId: string) => ({ name, databaseId });
    const plan: PromotionPlan = {
      configPath: "/app/wrangler.jsonc",
      binding: "DB; rm -rf x",
      env: "it's",
      from: target("app db; rm -rf ~", "0f8c2a5e $(id)"),
      to: target("app-db-restore-1", REPORT.databaseId),
      edits: [],
    };
    expect(describePromotion(plan, "/app")[1]).toBe(
      "  app db; rm -rf ~ (0f8c2a5e $(id)) is kept as it was — swap back with: forge db promote --root '/app' --config '/app/wrangler.jsonc' --target remote --db 'DB; rm -rf x' -e 'it'\\''s' --database-id '0f8c2a5e $(id)' --database-name 'app db; rm -rf ~'",
    );
  });
});
