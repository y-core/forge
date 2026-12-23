import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readDeployment } from "../cf/config/environment";
import type { D1DatabaseConfig, WranglerConfig } from "../cf/types";
import { CliError } from "../cli/errors";
import {
  createUndeclaredEnvError,
  d1Entries,
  platformProxyConfig,
  resolveDbConfig,
  selectD1Entry,
  sharedD1Databases,
  toD1Entry,
  wranglerHistoryTable,
} from "./config";
import { minimalWranglerConfig } from "./db.fixture";

const roots: string[] = [];

function appRoot(over: Record<string, unknown> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "forge-db-config-"));
  roots.push(root);
  const { path, text } = minimalWranglerConfig(root, over);
  writeFileSync(path, text, "utf-8");
  return root;
}

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const CONFIG_PATH = "/app/wrangler.jsonc";

const DB: D1DatabaseConfig = { binding: "DB", database_name: "app-db", database_id: "id-1" };
const REPORTS: D1DatabaseConfig = { binding: "REPORTS", database_name: "reports-db", database_id: "id-2" };

describe("selectD1Entry()", () => {
  it("takes the only entry when the caller named none", () => {
    expect(selectD1Entry([DB], null, CONFIG_PATH)).toEqual(DB);
  });

  it("refuses a config with no d1_databases", () => {
    expect(() => selectD1Entry([], null, CONFIG_PATH)).toThrow("/app/wrangler.jsonc declares no d1_databases — nothing for forge db to manage");
  });

  it("refuses an ambiguous choice rather than taking the first, listing what --db accepts", () => {
    expect(() => selectD1Entry([DB, REPORTS], null, CONFIG_PATH)).toThrow(
      "/app/wrangler.jsonc declares 2 d1_databases — name one with --db <binding|database_name>: DB (app-db), REPORTS (reports-db)",
    );
  });

  it("lists a bare binding without parentheses when the entry has no database_name", () => {
    expect(() => selectD1Entry([{ binding: "DB" }, REPORTS], null, CONFIG_PATH)).toThrow(
      "/app/wrangler.jsonc declares 2 d1_databases — name one with --db <binding|database_name>: DB, REPORTS (reports-db)",
    );
  });

  it("matches --db against the binding and against the database_name", () => {
    expect(selectD1Entry([DB, REPORTS], "REPORTS", CONFIG_PATH)).toEqual(REPORTS);
    expect(selectD1Entry([DB, REPORTS], "reports-db", CONFIG_PATH)).toEqual(REPORTS);
  });

  it("refuses a --db that names one entry's binding and another's database_name, naming both", () => {
    const crossed: D1DatabaseConfig = { binding: "reports-db", database_name: "ledger-db" };
    expect(() => selectD1Entry([REPORTS, crossed], "reports-db", CONFIG_PATH)).toThrow(
      new CliError("invalid-args", "--db reports-db matches 2 d1_databases in /app/wrangler.jsonc: REPORTS (reports-db), reports-db (ledger-db)"),
    );
  });

  it("refuses a --db that matches neither field", () => {
    expect(() => selectD1Entry([DB, REPORTS], "ledger", CONFIG_PATH)).toThrow(
      "--db ledger matches no d1_databases binding or database_name in /app/wrangler.jsonc",
    );
  });
});

describe("sharedD1Databases()", () => {
  it("gathers the top level and every environment, since one local state directory holds them all", () => {
    const config = {
      name: "app",
      d1_databases: [DB],
      env: { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging" }] }, prod: { vars: { TIER: "prod" } } },
    } as unknown as WranglerConfig;
    expect(sharedD1Databases(config)).toEqual(["app-db", "app-db-staging"]);
  });

  it("reads an env-only declaration, and names a bare binding after itself", () => {
    const config = { name: "app", env: { staging: { d1_databases: [{ binding: "DB" }, REPORTS] } } } as unknown as WranglerConfig;
    expect(sharedD1Databases(config)).toEqual(["DB", "reports-db"]);
  });

  it("counts one database once however many environments declare it, and one name under two ids as two, naming each id", () => {
    const config = {
      name: "app",
      d1_databases: [DB],
      env: { staging: { d1_databases: [{ ...DB, database_id: "id-staging" }] }, prod: { d1_databases: [DB] } },
    } as unknown as WranglerConfig;
    expect(sharedD1Databases(config)).toEqual([`app-db (${DB.database_id})`, "app-db (id-staging)"]);
    expect(sharedD1Databases({ name: "app", d1_databases: [DB], env: { prod: { d1_databases: [DB] } } } as unknown as WranglerConfig)).toEqual([
      "app-db",
    ]);
  });

  it("tells two databases apart by the id wrangler keeps local state under: the preview id, else the id, else the binding", () => {
    const names = (staging: Record<string, unknown>) =>
      sharedD1Databases({ name: "app", d1_databases: [DB], env: { staging: { d1_databases: [staging] } } } as unknown as WranglerConfig).length;
    expect([names({ ...DB, preview_database_id: "p" }), names({ ...DB, database_id: undefined }), names({ ...DB })]).toEqual([2, 2, 1]);
  });

  it("leaves env.test out, whose state directory is its own, and reads it alone for a tests run", () => {
    const config = {
      name: "app",
      d1_databases: [DB],
      env: { test: { d1_databases: [{ ...DB, database_id: "id-test" }] } },
    } as unknown as WranglerConfig;
    expect([sharedD1Databases(config), sharedD1Databases(config, true)]).toEqual([["app-db"], ["app-db"]]);
  });

  it("is empty for a config declaring no database anywhere", () => {
    expect(sharedD1Databases({ name: "app" } as unknown as WranglerConfig)).toEqual([]);
  });
});

describe("d1Entries()", () => {
  it("reads the top level's entries with no --env, and none when it declares none", () => {
    expect([d1Entries({ name: "app", d1_databases: [DB] }, null), d1Entries({ name: "app" }, null)]).toEqual([[DB], []]);
  });

  it("refuses an undeclared --env on a config with no env table, where wrangler itself falls back to the top level", () => {
    const config: WranglerConfig = { name: "app", d1_databases: [DB] };
    expect(readDeployment(config, "ghost")).toMatchObject({ ok: true, data: { effective: { d1_databases: [DB] } } });
    expect(() => d1Entries(config, "ghost")).toThrow("--env ghost names no `env.ghost` block in the wrangler config");
  });

  it("reads a declared environment's own entries and never the top level's", () => {
    const config: WranglerConfig = { name: "app", d1_databases: [DB], env: { staging: { d1_databases: [REPORTS] } } };
    expect(d1Entries(config, "staging")).toEqual([REPORTS]);
  });
});

describe("platformProxyConfig()", () => {
  const WIRED: WranglerConfig = {
    name: "app",
    main: "src/worker.ts",
    compatibility_date: "2026-01-01",
    compatibility_flags: ["nodejs_compat"],
    d1_databases: [{ ...DB, preview_database_id: "preview-1", migrations_dir: "config/db/migrations", migrations_table: "history" }],
    r2_buckets: [{ binding: "BACKUPS", bucket_name: "app-backups" }],
    durable_objects: { bindings: [{ name: "NOTEBOOK", class_name: "NotebookDO" }] },
    queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    services: [{ binding: "AUTH", service: "auth-worker" }],
    workflows: [{ binding: "FLOW", name: "flow", class_name: "Flow" }],
  };

  it("keeps the D1 entries whole but for their config-relative paths, the R2 entries, and nothing that needs the Worker's code", () => {
    expect(platformProxyConfig(WIRED, null)).toEqual({
      name: "app",
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
      d1_databases: [{ ...DB, preview_database_id: "preview-1", migrations_table: "history" }],
      r2_buckets: [{ binding: "BACKUPS", bucket_name: "app-backups" }],
    });
  });

  it("flattens an environment's own entries to the top level, under the name and flags wrangler gives that environment", () => {
    const config: WranglerConfig = { ...WIRED, env: { staging: { compatibility_flags: ["staging_flag"], d1_databases: [REPORTS] } } };
    expect(platformProxyConfig(config, "staging")).toEqual({
      name: "app-staging",
      compatibility_date: "2026-01-01",
      compatibility_flags: ["staging_flag"],
      d1_databases: [REPORTS],
    });
  });

  it("refuses an undeclared environment rather than reaching the top level's database", () => {
    expect(() => platformProxyConfig(WIRED, "ghost")).toThrow("--env ghost names no `env.ghost` block in the wrangler config");
  });
});

describe("createUndeclaredEnvError()", () => {
  it("is an invalid-args refusal naming the env block the --env asked for", () => {
    const error = createUndeclaredEnvError("qa");
    expect([error instanceof CliError, error.kind, error.message]).toEqual([
      true,
      "invalid-args",
      "--env qa names no `env.qa` block in the wrangler config",
    ]);
  });
});

describe("toD1Entry()", () => {
  it("names the database after the binding and nulls both ids when the config gives none", () => {
    expect(toD1Entry({ binding: "DB" }, CONFIG_PATH)).toEqual({ binding: "DB", databaseName: "DB", databaseId: null, previewDatabaseId: null });
  });

  it("refuses a database_name that is not one, naming the config and the binding", () => {
    const refused = ["--remote", "a b", "", "-leading", "x".repeat(65), "app/db", "app;drop"];
    for (const name of refused) {
      expect(() => toD1Entry({ binding: "DB", database_name: name }, CONFIG_PATH)).toThrow(
        `/app/wrangler.jsonc declares database_name ${JSON.stringify(name)} on binding DB, which is not a database name`,
      );
    }
  });

  it("refuses a field of the wrong type by name, at the top level and inside an env block", () => {
    const root = appRoot({ d1_databases: [{ binding: "DB", database_name: 5 }] });
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" })).toThrow(
      `${join(root, "wrangler.jsonc")}: d1_databases[0].database_name: Invalid type: Expected string but received 5`,
    );

    const scoped = appRoot({ env: { staging: { d1_databases: [{ binding: "DB", database_name: "app-db", database_id: 7 }] } } });
    expect(() => resolveDbConfig({ root: scoped, config: "wrangler.jsonc", env: "staging", target: "local" })).toThrow(
      `${join(scoped, "wrangler.jsonc")}: env.staging.d1_databases[0].database_id: Invalid type: Expected string but received 7`,
    );
  });

  it("refuses a binding that is not a database name either, since the binding is the fallback", () => {
    expect(() => toD1Entry({ binding: "-DB" }, CONFIG_PATH)).toThrow('declares database_name "-DB" on binding -DB');
  });

  it("accepts the names a D1 database may carry", () => {
    for (const name of ["app-db", "app_db", "APPDB", "0db", "x".repeat(64)]) {
      expect(toD1Entry({ binding: "DB", database_name: name }, CONFIG_PATH).databaseName).toBe(name);
    }
  });

  it("carries both database ids through", () => {
    expect(toD1Entry({ binding: "DB", database_name: "app-db", database_id: "id-1", preview_database_id: "id-2" }, CONFIG_PATH)).toEqual({
      binding: "DB",
      databaseName: "app-db",
      databaseId: "id-1",
      previewDatabaseId: "id-2",
    });
  });
});

describe("resolveDbConfig()", () => {
  it("resolves the root, the config path, the entry and the target", () => {
    const root = appRoot();
    const resolved = resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" });
    expect({ root: resolved.root, configPath: resolved.configPath, env: resolved.env, target: resolved.target, entry: resolved.entry }).toEqual({
      root,
      configPath: join(root, "wrangler.jsonc"),
      env: null,
      target: { place: "local", database: null },
      entry: { binding: "DB", databaseName: "app-db", databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", previewDatabaseId: null },
    });
  });

  it("refuses a target spec that is not one, naming the grammar", () => {
    expect(() => resolveDbConfig({ root: appRoot(), config: "wrangler.jsonc", target: "prod" })).toThrow(
      "--target prod is not a target — use place[:database], place being local, standby, remote, preview",
    );
  });

  it("refuses an --env that names no env block, even with no env table, where wrangler would fall back to the top level", () => {
    for (const root of [appRoot(), appRoot({ env: { production: { d1_databases: [{ binding: "DB", database_name: "app-db-production" }] } } })]) {
      expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", env: "staging", target: "local" })).toThrow(
        "--env staging names no `env.staging` block in the wrangler config",
      );
    }
  });

  it("refuses an --env naming a prototype member rather than falling through to the top-level entry", () => {
    const root = appRoot({ env: { staging: { vars: { TIER: "staging" } } } });
    for (const name of ["toString", "constructor", "hasOwnProperty", "valueOf"]) {
      expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", env: name, target: "remote" })).toThrow(
        `--env ${name} names no \`env.${name}\` block in the wrangler config`,
      );
    }
  });

  it("reads the env block's own d1_databases when it declares them", () => {
    const root = appRoot({ env: { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging", database_id: "id-staging" }] } } });
    const resolved = resolveDbConfig({ root, config: "wrangler.jsonc", env: "staging", target: "local" });
    expect([resolved.env, resolved.entry.databaseName, resolved.entry.databaseId]).toEqual(["staging", "app-db-staging", "id-staging"]);
  });

  it("refuses an --env whose block declares no d1_databases, since wrangler does not inherit the top level's", () => {
    const root = appRoot({ env: { staging: { vars: { TIER: "staging" } } } });
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", env: "staging", target: "local" })).toThrow(
      "--env staging names an environment that declares no d1_databases, and wrangler does not inherit the top level's — restate the entries under `env.staging.d1_databases`",
    );
  });

  it("refuses a remote target while the id is a placeholder, and allows it on a D1 id", () => {
    const placeholder = appRoot({ d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "app-db-local" }] });
    expect(() => resolveDbConfig({ root: placeholder, config: "wrangler.jsonc", target: "remote" })).toThrow(
      "remote is refused while wrangler.jsonc's database_id is the placeholder app-db-local — run `forge cf sync --commit` to provision it, then retry",
    );
    expect(resolveDbConfig({ root: appRoot(), config: "wrangler.jsonc", target: "remote" }).target).toEqual({ place: "remote", database: null });
  });

  it("judges a preview target by preview_database_id, which the local entry does not carry", () => {
    expect(() => resolveDbConfig({ root: appRoot(), config: "wrangler.jsonc", target: "preview" })).toThrow(
      "preview is refused while wrangler.jsonc has no preview_database_id — create it with `wrangler d1 create` and set its id as preview_database_id, then retry",
    );
  });

  it("takes the database named in the target when the config declares more than one", () => {
    const root = appRoot({ d1_databases: [{ binding: "DB", database_name: "app-db" }, REPORTS] });
    expect(resolveDbConfig({ root, config: "wrangler.jsonc", target: "local:reports-db" }).entry.binding).toBe("REPORTS");
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" })).toThrow(
      "declares 2 d1_databases — name one with --db <binding|database_name>: DB (app-db), REPORTS (reports-db)",
    );
  });

  it("refuses a --db naming a different entry from the target's, rather than acting on either", () => {
    const root = appRoot({ d1_databases: [DB, REPORTS] });
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", db: "DB", target: "remote:reports-db" })).toThrow(
      `--target remote:reports-db and --db DB name different d1_databases entries in ${join(root, "wrangler.jsonc")} — name the database once, or the same one in both`,
    );
  });

  it("accepts a --db naming the target's entry by its other field", () => {
    const root = appRoot({ d1_databases: [DB, REPORTS] });
    expect(resolveDbConfig({ root, config: "wrangler.jsonc", db: "REPORTS", target: "local:reports-db" }).entry.binding).toBe("REPORTS");
  });
});

describe("resolveDbConfig() — tests", () => {
  const TEST_DB = { binding: "DB", database_name: "app-db-test", database_id: "id-test" };

  it("picks env.test's D1 entry, not the top level's", () => {
    const root = appRoot({ env: { test: { d1_databases: [TEST_DB] } } });
    const resolved = resolveDbConfig({ root, config: "wrangler.jsonc", target: "local", tests: true });
    expect([resolved.env, resolved.entry.databaseName, resolved.entry.databaseId]).toEqual(["test", "app-db-test", "id-test"]);
  });

  const NO_TEST_ENVIRONMENT =
    "--tests acts on the database `env.test` binds, which the wrangler config does not declare: declare `env.test`, as `forge cf dev --tests` requires";

  it("refuses a config with no env table rather than act on its top level", () => {
    expect(() => resolveDbConfig({ root: appRoot(), config: "wrangler.jsonc", target: "local", tests: true })).toThrow(NO_TEST_ENVIRONMENT);
  });

  it("refuses a config that declares environments but no env.test", () => {
    const root = appRoot({ env: { dev: { d1_databases: [TEST_DB] } } });
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target: "local", tests: true })).toThrow(NO_TEST_ENVIRONMENT);
  });

  it("refuses an --env other than test, naming it", () => {
    const root = appRoot({ env: { dev: { d1_databases: [TEST_DB] }, test: { d1_databases: [TEST_DB] } } });
    expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", env: "dev", target: "local", tests: true })).toThrow(
      "--tests acts on the database `env.test` binds, which `forge cf dev --tests` serves; drop --env dev",
    );
  });

  it("accepts --env test", () => {
    const root = appRoot({ env: { test: { d1_databases: [TEST_DB] } } });
    expect(resolveDbConfig({ root, config: "wrangler.jsonc", env: "test", target: "local", tests: true }).entry.databaseId).toBe("id-test");
  });

  it("refuses a remote or preview target on env.test, though both of its ids are real", () => {
    const deployed = {
      ...TEST_DB,
      database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
      preview_database_id: "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
    };
    const root = appRoot({ env: { test: { d1_databases: [deployed] } } });
    for (const target of ["remote", "preview", "remote:app-db-test"]) {
      expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target, env: "test" })).toThrow(
        `--target ${target} is refused for \`env.test\`, which only \`forge cf dev --tests\` serves and nothing deploys — use --tests (local) instead`,
      );
      expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target, tests: true })).toThrow(
        `--tests names the local database \`forge cf dev --tests\` serves; drop --target ${target}`,
      );
    }
  });

  it("refuses a remote or preview target on env.dev, though both of its ids are real", () => {
    const deployed = {
      ...TEST_DB,
      database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
      preview_database_id: "1f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a",
    };
    const root = appRoot({ env: { dev: { d1_databases: [deployed] } } });
    for (const target of ["remote", "preview", "remote:app-db-test"]) {
      expect(() => resolveDbConfig({ root, config: "wrangler.jsonc", target, env: "dev" })).toThrow(
        `--target ${target} is refused for \`env.dev\`, which only \`forge cf dev\` serves and nothing deploys — use --target local instead`,
      );
    }
    expect(resolveDbConfig({ root, config: "wrangler.jsonc", target: "local", env: "dev" }).env).toBe("dev");
  });

  it("refuses --tests beside a standby target before reading the config", () => {
    expect(() => resolveDbConfig({ root: "/nonexistent", config: "wrangler.jsonc", target: "standby", tests: true })).toThrow(
      "--tests names the local database `forge cf dev --tests` serves; drop --target standby",
    );
  });

  it("opens env.test locally, with --env test or --tests", () => {
    const root = appRoot({ env: { test: { d1_databases: [TEST_DB] } } });
    for (const request of [{ env: "test" }, { tests: true }]) {
      expect(resolveDbConfig({ root, config: "wrangler.jsonc", target: "local", ...request }).target.place).toBe("local");
    }
  });

  it("leaves the top level to a run without tests on a config that declares env.test", () => {
    const root = appRoot({ env: { test: { d1_databases: [TEST_DB] } } });
    const resolved = resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" });
    expect([resolved.env, resolved.entry.databaseName]).toEqual([null, "app-db"]);
  });
});

describe("resolveDbConfig() — standby", () => {
  it("reads standby:<name> as the standby database's name, not as a config entry", () => {
    const root = mkdtempSync(join(tmpdir(), "forge-db-config-"));
    roots.push(root);
    const { path, text } = minimalWranglerConfig(root);
    writeFileSync(path, text);
    const resolved = resolveDbConfig({ root, config: "wrangler.jsonc", target: "standby:ledger-copy" });
    expect([resolved.entry.binding, resolved.target]).toEqual(["DB", { place: "standby", database: "ledger-copy" }]);
  });
});

describe("wranglerHistoryTable()", () => {
  const entry = { binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" };

  it("is d1_migrations when the entry names no migrations_table", () => {
    expect(wranglerHistoryTable(resolveDbConfig({ root: appRoot(), config: "wrangler.jsonc", target: "local" }))).toBe("d1_migrations");
  });

  it("is the entry's own migrations_table when it names one", () => {
    const root = appRoot({ d1_databases: [{ ...entry, migrations_table: "schema_history" }] });
    expect(wranglerHistoryTable(resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" }))).toBe("schema_history");
  });

  it("reads the environment's entry under --env", () => {
    const root = appRoot({ d1_databases: [entry], env: { staging: { d1_databases: [{ ...entry, migrations_table: "staging_history" }] } } });
    expect(wranglerHistoryTable(resolveDbConfig({ root, config: "wrangler.jsonc", env: "staging", target: "local" }))).toBe("staging_history");
  });

  it("refuses under an --env whose block declares no d1_databases, rather than reading the top level's table", () => {
    const root = appRoot({ d1_databases: [{ ...entry, migrations_table: "schema_history" }], env: { staging: { vars: { TIER: "staging" } } } });
    const resolved = { ...resolveDbConfig({ root, config: "wrangler.jsonc", target: "local" }), env: "staging" };
    expect(() => wranglerHistoryTable(resolved)).toThrow("--env staging names an environment that declares no d1_databases");
  });
});
