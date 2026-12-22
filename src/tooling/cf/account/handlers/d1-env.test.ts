import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadWranglerConfig } from "../../config/parse";
import { writeWranglerConfig } from "../../config/write";
import type { D1DatabaseConfig, WranglerConfig } from "../../types";
import { filterPendingRows, isRunFailing, summarizeCommit } from "../commands";
import { syncBindings } from "../engine";
import { createD1Handler } from "./d1";
import { createD1EnvironmentPass } from "./d1-env";
import type { HandlerContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };
const ACCOUNT = [
  { uuid: "db-prod", name: "app-db" },
  { uuid: "db-staging", name: "app-db-staging" },
  { uuid: "db-preview", name: "app-db-preview" },
];

function account(databases: Record<string, unknown>[] = ACCOUNT): typeof globalThis.fetch {
  return async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: databases }));
}

function ctx(dryRun: boolean, fetch = account()): HandlerContext {
  return { auth: AUTH, scriptName: "app", prefix: "", dryRun, fetch };
}

const TOP = { binding: "DB", database_name: "app-db", database_id: "db-prod" };

function config(env: Record<string, unknown>, top: D1DatabaseConfig[] = [TOP]): WranglerConfig {
  return { name: "app", d1_databases: top, env } as WranglerConfig;
}

const reconcileD1Environments = createD1EnvironmentPass();

const brief = (rows: { binding: string; action: string; detail?: string | undefined }[]) =>
  rows.map((row) => [row.binding, row.action, row.detail]);

describe("reconcileD1Environments()", () => {
  const TEST_ENV = { test: { d1_databases: [{ binding: "DB", database_name: "app-db-test", database_id: "app-db-test-local" }] } };
  const DEV_ENV = { dev: { d1_databases: [{ binding: "DB", database_name: "app-db-dev", database_id: "app-db-dev-local" }] } };

  it.each([
    { local: "test", env: TEST_ENV },
    { local: "dev", env: DEV_ENV },
  ])("never lists the account for env.$local, nor rewrites its database_id, on --commit", async ({ env }) => {
    let listed = 0;
    const counting: typeof globalThis.fetch = async (input, init) => {
      listed += 1;
      return account()(input, init);
    };
    const pass = await reconcileD1Environments(config(env), ctx(false, counting));
    expect([listed, pass.results, pass.config.env]).toEqual([0, [], env]);
  });

  it("reconciles every other environment beside env.test, leaving env.test as stated and in place", async () => {
    const env = { ...TEST_ENV, staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging" }] } };
    const pass = await reconcileD1Environments(config(env), ctx(false));
    expect(brief(pass.results)).toEqual([["env.staging.DB", "updated", "database_id is unset; app-db-staging is db-staging"]]);
    expect(pass.config.env).toEqual({
      ...TEST_ENV,
      staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging", database_id: "db-staging" }] },
    });
    expect(Object.keys(pass.config.env ?? {})).toEqual(["test", "staging"]);
  });

  it("reports an environment that restates no D1 entry, since wrangler inherits none, and writes nothing", async () => {
    const pass = await reconcileD1Environments(config({ qa: { vars: {} } }), ctx(false));
    expect(brief(pass.results)).toEqual([
      [
        "env.qa",
        "drift",
        "declares no d1_databases, and wrangler gives an environment none it does not restate — `wrangler --env qa` runs without DB",
      ],
    ]);
    expect(pass.config.env).toEqual({ qa: { vars: {} } });
  });

  it("writes back each environment as stated, never gaining a key it inherits from the top level", async () => {
    const env = { staging: { d1_databases: [{ ...TOP, database_name: "app-db-staging", database_id: "db-staging" }] }, qa: { vars: {} } };
    const pass = await reconcileD1Environments(
      { ...config(env), workers_dev: false, compatibility_flags: ["no_nodejs_compat"] } as WranglerConfig,
      ctx(true),
    );
    expect(pass.config.env).toEqual(env);
  });

  it("reports a binding the top level declares and an environment leaves out", async () => {
    const top = [TOP, { binding: "LOGS", database_name: "app-db", database_id: "db-prod" }];
    const pass = await reconcileD1Environments(
      config({ staging: { d1_databases: [{ ...TOP, database_id: "db-staging", database_name: "app-db-staging" }] } }, top),
      ctx(true),
    );
    expect(brief(pass.results)).toEqual([["env.staging", "drift", "has no LOGS entry, which the top level declares"]]);
  });

  it("resolves a missing database_id by the entry's own database_name: drift on a dry run, written back on --commit", async () => {
    const env = { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging" }] } };
    const dry = await reconcileD1Environments(config(env), ctx(true));
    expect(brief(dry.results)).toEqual([
      ["env.staging.DB", "drift", "database_id is unset; app-db-staging is db-staging — --commit writes it back"],
    ]);
    expect((dry.config.env as typeof env).staging.d1_databases[0]).toEqual({ binding: "DB", database_name: "app-db-staging" });

    const committed = await reconcileD1Environments(config(env), ctx(false));
    expect(committed.results.map((row) => row.action)).toEqual(["updated"]);
    expect((committed.config.env as typeof env).staging.d1_databases[0]).toEqual({
      binding: "DB",
      database_name: "app-db-staging",
      database_id: "db-staging",
    });
  });

  it("reports an id that resolves to nothing and a name that matches nothing, without guessing", async () => {
    const env = { staging: { d1_databases: [{ binding: "DB", database_name: "nowhere", database_id: "db-gone" }] } };
    const pass = await reconcileD1Environments(config(env), ctx(false));
    expect(brief(pass.results)).toEqual([
      ["env.staging.DB", "unavailable", "database_id db-gone names no database on this account, and no database answers to its database_name"],
    ]);
    expect(pass.config.env).toEqual(env);
  });

  it("writes back an unresolved preview_database_id from <name>-preview, at the top level and in an environment", async () => {
    const top = [{ ...TOP, preview_database_id: "db-stale" }];
    const env = { qa: { d1_databases: [{ ...TOP, preview_database_id: "db-stale" }] } };
    const pass = await reconcileD1Environments(config(env, top), ctx(false));
    expect(brief(pass.results)).toEqual([
      ["DB", "updated", "preview_database_id db-stale names no database on this account; app-db-preview is db-preview"],
      ["env.qa.DB", "updated", "preview_database_id db-stale names no database on this account; app-db-preview is db-preview"],
    ]);
    expect(pass.config.d1_databases?.[0]?.preview_database_id).toBe("db-preview");
    expect((pass.config.env as typeof env).qa.d1_databases[0]?.preview_database_id).toBe("db-preview");
  });

  it("reports an unresolved preview_database_id with no <name>-preview to take", async () => {
    const top = [{ ...TOP, preview_database_id: "db-stale" }];
    const pass = await reconcileD1Environments(config({ qa: { d1_databases: [TOP] } }, top), ctx(true, account(ACCOUNT.slice(0, 2))));
    expect(brief(pass.results)).toEqual([["DB", "drift", "preview_database_id db-stale names no database on this account"]]);
  });

  it("does nothing, and asks nothing, for a config with no environment", async () => {
    let asked = false;
    const fetch: typeof globalThis.fetch = async () => {
      asked = true;
      return new Response("{}");
    };
    const pass = await reconcileD1Environments({ name: "app", d1_databases: [TOP] } as WranglerConfig, ctx(false, fetch));
    expect([pass.results, asked]).toEqual([[], false]);
  });
});

describe("reconcileD1Environments() under --check", () => {
  const staging = (entry: D1DatabaseConfig) => config({ staging: { d1_databases: [entry] } });

  it.each([
    { case: "an id and a name that resolve to nothing", entry: { binding: "DB", database_name: "nowhere", database_id: "deleted-id" } },
    { case: "a name that disagrees with its id", entry: { binding: "DB", database_name: "app-db", database_id: "db-staging" } },
    { case: "an unresolved preview id", entry: { ...TOP, preview_database_id: "gone", database_name: "zzz" } },
  ])("keeps $case pending, so --check fails", async ({ entry }) => {
    const pass = await reconcileD1Environments(staging(entry), ctx(true));
    expect(pass.results).not.toEqual([]);
    expect(filterPendingRows(pass.results)).toEqual(pass.results);
  });

  it("keeps an environment that drops a top-level binding pending", async () => {
    const pass = await reconcileD1Environments(config({ qa: { vars: {} } }), ctx(true));
    expect(filterPendingRows(pass.results)).toEqual(pass.results);
  });

  it("counts an id --commit writes back as an update, not as nothing to change", async () => {
    const pass = await reconcileD1Environments(staging({ binding: "DB", database_name: "app-db-staging" }), ctx(true));
    expect(isRunFailing(pass.results)).toBe(false);
    expect(summarizeCommit(pass.results)).toBe("(status only — nothing was written. --commit would update 1. Re-run with --commit to apply.)");
  });

  it("does not count a drift --commit cannot settle as an update", async () => {
    const pass = await reconcileD1Environments(config({ qa: { vars: {} } }), ctx(true));
    expect(summarizeCommit(pass.results)).toBe("(status only — nothing was written, and --commit would change nothing here.)");
  });
});

describe("reconcileD1Environments() — a refused list", () => {
  it("names the D1 permission and the D1 list, never the Worker script", async () => {
    const refused: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "nope" }], messages: [], result: null }), { status: 403 });
    const pass = await reconcileD1Environments(config({ staging: { d1_databases: [TOP] } }), ctx(true, refused));
    expect(brief(pass.results)).toEqual([
      [
        "env.*",
        "error",
        'D1 Databases · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "D1" (Read to report, Edit to create or prune) · code 10000',
      ],
    ]);
  });
});

describe("cf sync over a config whose environments restate D1", () => {
  it("runs the environment pass after the top-level reconcile, and still runs it when only an environment declares D1", async () => {
    const env = { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging" }] } };
    const output = await syncBindings(config(env, []), { auth: AUTH, dryRun: false }, [createD1Handler()], account());
    expect(brief(output.results)).toEqual([["env.staging.DB", "updated", "database_id is unset; app-db-staging is db-staging"]]);
    expect([
      output.configChanged,
      (output.updatedConfig.env as { staging: { d1_databases: D1DatabaseConfig[] } }).staging.d1_databases[0]?.database_id,
    ]).toEqual([true, "db-staging"]);
  });
});

describe("reconcileD1Environments() — a mismatched entry", () => {
  it("reports an entry whose database_id and database_name name two different databases, writing nothing", async () => {
    const env = { staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging", database_id: "db-prod" }] } };
    const pass = await reconcileD1Environments(config(env), ctx(false));
    expect(brief(pass.results)).toEqual([
      [
        "env.staging.DB",
        "drift",
        "database_id db-prod is app-db, but database_name says app-db-staging — one of them is wrong, and only you know which",
      ],
    ]);
    expect(pass.config.env).toEqual(env);
  });

  it("names a preview with no database_name by the prefixed rule", async () => {
    const env = { qa: { d1_databases: [{ binding: "DB", database_id: "db-prod", preview_database_id: "db-stale" }] } };
    const pass = await reconcileD1Environments(config(env), {
      ...ctx(false, account([...ACCOUNT, { uuid: "db-app-preview", name: "APP_DB-preview" }])),
      prefix: "APP",
    });
    expect((pass.config.env as typeof env).qa.d1_databases[0]?.preview_database_id).toBe("db-app-preview");
  });
});

describe("cf sync --commit over a JSONC wrangler config", () => {
  it("writes the resolved id into env.staging and keeps every comment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-cf-env-"));
    try {
      const path = join(dir, "wrangler.jsonc");
      writeFileSync(
        path,
        `{
  // the app
  "name": "app",
  "d1_databases": [{ "binding": "DB", "database_name": "app-db", "database_id": "db-prod" }],
  "env": {
    // staging keeps its own database
    "staging": { "d1_databases": [{ "binding": "DB", "database_name": "app-db-staging" }] }
  }
}
`,
      );
      const loaded = loadWranglerConfig(path);
      const output = await syncBindings(loaded.config, { auth: AUTH, dryRun: false }, [createD1Handler()], account());
      const written = writeWranglerConfig(loaded, output.updatedConfig);

      expect(written.ok).toBe(true);
      const text = readFileSync(path, "utf-8");
      expect(text).toContain("// the app");
      expect(text).toContain("// staging keeps its own database");
      expect(loadWranglerConfig(path).config.env).toEqual({
        staging: { d1_databases: [{ binding: "DB", database_name: "app-db-staging", database_id: "db-staging" }] },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("cf sync over a stale top-level preview_database_id", () => {
  it("a stale top-level preview id is reported once, from the env pass", async () => {
    const original = config({ qa: { d1_databases: [TOP] } }, [{ ...TOP, preview_database_id: "db-stale" }]);
    const output = await syncBindings(original, { auth: AUTH, dryRun: true }, [createD1Handler()], account());
    expect(brief(output.results)).toEqual([
      ["DB", "in-sync", undefined],
      ["DB", "drift", "preview_database_id db-stale names no database on this account; app-db-preview is db-preview — --commit writes it back"],
    ]);
    expect([output.configChanged, output.updatedConfig]).toEqual([false, original]);
  });

  it("reports it on a config with no env block, and --commit writes back the preview database's id", async () => {
    const original = { name: "app", d1_databases: [{ ...TOP, preview_database_id: "db-stale" }] } as WranglerConfig;
    const dry = await syncBindings(original, { auth: AUTH, dryRun: true }, [createD1Handler()], account());
    expect(brief(dry.results)).toEqual([
      ["DB", "in-sync", undefined],
      ["DB", "drift", "preview_database_id db-stale names no database on this account; app-db-preview is db-preview — --commit writes it back"],
    ]);
    const committed = await syncBindings(original, { auth: AUTH, dryRun: false }, [createD1Handler()], account());
    expect([committed.configChanged, committed.updatedConfig]).toEqual([
      true,
      { name: "app", d1_databases: [{ ...TOP, preview_database_id: "db-preview" }] },
    ]);
  });

  it("asks the account nothing for a config with no env block and no preview id", async () => {
    let requests = 0;
    const counted: typeof globalThis.fetch = async (...args) => {
      requests++;
      return account()(...args);
    };
    const pass = await reconcileD1Environments({ name: "app", d1_databases: [TOP] } as WranglerConfig, ctx(true, counted));
    expect([requests, pass.results]).toEqual([0, []]);
  });
});
