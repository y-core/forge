import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { CliError } from "../../cli/errors";
import type { CliContext, SpawnOptions, SpawnOutcome } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { flagValue, createFakeBuild } from "../dev/built-upload.fixture";
import { runApply } from "./runner";
import { createApplySteps } from "./steps";
import type { ApplyCommandDeps, ApplyInput, ApplyMigrateInput, ApplyMigrateOutcome, ApplyStep, ApplyStepName } from "./types";

class ExitSignal extends Error {}

const roots: string[] = [];

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function appRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "forge-cf-apply-steps-"));
  roots.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const WORKER = { "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts" }), "src/index.ts": "export default {};\n" };

interface Printed {
  out: string[];
  err: string[];
}

function context(printed: Printed): CliContext {
  return {
    io: {
      stdout: (msg) => printed.out.push(msg),
      stderr: (msg) => printed.err.push(msg),
      exit: () => {
        throw new ExitSignal();
      },
    },
    out: stylePlain,
    err: stylePlain,
    width: 120,
  };
}

function inputFor(root: string, overrides: Partial<ApplyInput> = {}): ApplyInput {
  return {
    commit: false,
    root,
    config: join(root, "wrangler.jsonc"),
    secrets: undefined,
    site: undefined,
    processEnv: {},
    style: stylePlain,
    ctx: undefined,
    ...overrides,
  };
}

function stepNamed(steps: readonly ApplyStep[], name: ApplyStepName): ApplyStep {
  const found = steps.find((step) => step.name === name);
  if (found === undefined) throw new Error(`no ${name} step`);
  return found;
}

let deployStatus = 0;

function wranglerRun(_cmd: string, args: string[], _opts: SpawnOptions): SpawnOutcome {
  if (!args.includes("--dry-run")) return { status: deployStatus };
  createFakeBuild(args);
  return { status: 0 };
}

const spawn = mock(wranglerRun);
const spawned = (): string[][] => spawn.mock.calls.map((call) => call[1]);

beforeEach(() => {
  deployStatus = 0;
  spawn.mockClear();
  spawn.mockImplementation(wranglerRun);
});

describe("createApplySteps — the steps and their order", () => {
  it("keeps a migrate step whether or not a runner is injected", () => {
    const migrate = async (): Promise<ApplyMigrateOutcome> => ({ kind: "skipped", reason: "x" });
    expect([createApplySteps({}).map((step) => step.name), createApplySteps({ migrate }).map((step) => step.name)]).toEqual([
      ["secrets", "sync", "zone", "migrate", "deploy"],
      ["secrets", "sync", "zone", "migrate", "deploy"],
    ]);
  });

  it("names each step by the command it stands for", () => {
    const migrate = async (): Promise<ApplyMigrateOutcome> => ({ kind: "skipped", reason: "x" });
    expect(createApplySteps({ migrate }).map((step) => step.command)).toEqual([
      "forge cf secret status --remote --check",
      "forge cf sync --commit",
      "forge cf sync zone --commit",
      "forge db migrate --target remote --yes",
      "forge cf deploy",
    ]);
  });
});

describe("the sync step", () => {
  it("stops the run before migrating or deploying when another Worker holds a configured rate-limit id", async () => {
    const root = appRoot({
      ...WORKER,
      "wrangler.jsonc": JSON.stringify({
        name: "t",
        main: "src/index.ts",
        ratelimits: [{ name: "LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } }],
      }),
    });
    const held = [{ type: "ratelimit", name: "RATE_LIMITER", namespace_id: "1001", simple: { limit: 120, period: 60 } }];
    const reply = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname;
      const result = path.endsWith("/workers/scripts")
        ? [{ id: "task-forge", tag: "a" }]
        : path.endsWith("/task-forge/settings")
          ? { bindings: held }
          : path.endsWith("/settings")
            ? { bindings: [] }
            : [];
      return Response.json({ success: true, errors: [], messages: [], result });
    }) as unknown as typeof globalThis.fetch;
    const remote = { fetch: reply, env: { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" } };
    const migrate = mock(async (): Promise<ApplyMigrateOutcome> => ({ kind: "skipped", reason: "x" }));

    const report = await runApply(inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" } }), createApplySteps({ spawn, remote, migrate }));

    expect([report.stoppedAt, report.steps.find((step) => step.step === "sync")?.detail, migrate.mock.calls.length, spawned()]).toEqual([
      "sync",
      "a row above reads error, refused, or adopt on --commit --adopt, and apply never passes --adopt",
      0,
      [],
    ]);
  });
});

describe("the secrets step", () => {
  const SECRETS = `import { defineSecrets } from ${JSON.stringify(join(import.meta.dir, "../../../config/secrets.ts"))};
export const secrets = defineSecrets({ APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] } });
`;
  const reply = (async () =>
    Response.json({
      success: true,
      errors: [],
      messages: [],
      result: ["APP_KEY_A", "APP_KEY_B"].map((name) => ({ name, type: "secret_text" })),
    })) as unknown as typeof globalThis.fetch;
  const remote = { fetch: reply, env: { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" } };

  it("stops the run at its first step on a selector sync cannot settle, saying why", async () => {
    const root = appRoot({
      ...WORKER,
      "wrangler.jsonc": JSON.stringify({ name: "t", secrets: { required: ["APP_KEY_A", "APP_KEY_B"] }, vars: { APP_KEY_ACTIVE: "C" } }),
      "src/app/secrets.ts": SECRETS,
    });
    const report = await runApply(inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" } }), createApplySteps({ spawn, remote }));
    expect([report.stoppedAt, report.steps[0]?.status, report.steps[0]?.detail]).toEqual([
      "secrets",
      "failed",
      "1 row above needs a person before sync can run: a provided value missing on the deployed Worker, or a config edit `forge cf sync` cannot make",
    ]);
  });
});

describe("the deploy step — refused outside Workers Builds", () => {
  const deploy = stepNamed(createApplySteps({ spawn }), "deploy");

  it("refuses --commit in a process Workers Builds does not run, and only WORKERS_CI=1 counts", () => {
    const root = appRoot(WORKER);
    const refusals = [{}, { WORKERS_CI: "1" }, { WORKERS_CI: "true" }].map((processEnv) =>
      deploy.preflight?.(inputFor(root, { commit: true, processEnv })),
    );
    expect(refusals[0]).toContain("WORKERS_CI=1");
    expect(refusals[0]).toContain("Workers Builds");
    expect([refusals[1], typeof refusals[2]]).toEqual([null, "string"]);
  });

  it("refuses the whole --commit run before any step, spawning nothing", async () => {
    const root = appRoot(WORKER);
    const steps = createApplySteps({ spawn, remote: { env: {} } });
    await expect(runApply(inputFor(root, { commit: true }), steps)).rejects.toThrow("at step 5, `forge cf deploy`");
    expect(spawned()).toEqual([]);
  });
});

describe("the deploy step — the dry run", () => {
  it("judges the bundle, writing the judgment to stderr, and never runs wrangler's deploy", async () => {
    const root = appRoot(WORKER);
    const printed: Printed = { out: [], err: [] };
    const deploy = stepNamed(createApplySteps({ spawn, remote: { env: {} } }), "deploy");
    const outcome = await deploy.run(inputFor(root, { ctx: context(printed) }));
    expect([outcome.kind, spawned().map((args) => args.includes("--dry-run")), spawn.mock.calls[0]?.[2].stdio]).toEqual([
      "done",
      [true],
      ["ignore", 2, 2],
    ]);
    expect([printed.out, printed.err.join("\n").includes("nothing armed in the bundle")]).toEqual([[], true]);
  });

  it("says --commit is refused here outside Workers Builds, and judges the bundle before migrating within it", async () => {
    const root = appRoot(WORKER);
    const footers = await Promise.all(
      [{}, { WORKERS_CI: "1" }].map(async (env) => {
        const deploy = stepNamed(createApplySteps({ spawn, remote: { env } }), "deploy");
        const outcome = await deploy.run(inputFor(root, { processEnv: env, ctx: context({ out: [], err: [] }) }));
        return outcome.kind === "skipped" ? "" : (outcome.sections[0]?.footers ?? []).join("\n");
      }),
    );
    expect(footers[0]).toContain("refused here");
    expect(footers[1]).toContain("judges the bundle before the migrate step");
  });

  it("blocks when the bundle judgment refuses, as --commit would stop before migrating", async () => {
    const root = appRoot({
      ...WORKER,
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", build: { command: "forge cf build --dev" } }),
    });
    const deploy = stepNamed(createApplySteps({ spawn, remote: { env: {} } }), "deploy");
    const outcome = await deploy.run(inputFor(root, { ctx: context({ out: [], err: [] }) }));
    expect([outcome.kind, outcome.kind === "failing" ? outcome.reason : "", spawned()]).toEqual([
      "failing",
      "refused to deploy: 1 finding above, so wrangler uploaded nothing",
      [],
    ]);
  });
});

describe("the deploy step — under --commit in Workers Builds", () => {
  it("maps wrangler's exit code to the step's outcome", async () => {
    const root = appRoot(WORKER);
    const deploy = stepNamed(createApplySteps({ spawn, remote: { env: { WORKERS_CI: "1" } } }), "deploy");
    const input = inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" }, ctx: context({ out: [], err: [] }) });
    await deploy.judge?.(input);
    const passed = await deploy.run(input);
    deployStatus = 3;
    const failed = await deploy.run(input);
    expect([passed, failed]).toEqual([
      { kind: "done", sections: [], report: { code: 0 } },
      { kind: "failing", reason: "wrangler exited 3", sections: [], report: { code: 3 } },
    ]);
  });

  it("fails without a judged build, building and uploading nothing", async () => {
    const deploy = stepNamed(createApplySteps({ spawn, remote: { env: { WORKERS_CI: "1" } } }), "deploy");
    const outcome = await deploy.run(inputFor(appRoot(WORKER), { commit: true, processEnv: { WORKERS_CI: "1" } }));
    expect([outcome, spawned()]).toEqual([
      { kind: "failing", reason: "no judged build to upload, and an unjudged one is never deployed", sections: [], report: undefined },
      [],
    ]);
  });

  for (const migrates of [true, false]) {
    it(`builds once, ${migrates ? "uploads that build after the migration" : "uploads nothing after a failed migration"}, and removes it`, async () => {
      const root = appRoot(WORKER);
      const events: string[] = [];
      spawn.mockImplementation((cmd, args, opts) => {
        const built = args.includes("--dry-run");
        events.push(
          built ? "build" : `upload ${args[1] === join(flagValue(spawned()[0] ?? [], "--outdir"), "index.js")} ${args.includes("--no-bundle")}`,
        );
        return wranglerRun(cmd, args, opts);
      });
      const migrate = async (): Promise<ApplyMigrateOutcome> => {
        events.push("migrate");
        if (!migrates) throw new CliError("external", "migration failed");
        return { kind: "applied", database: "app-db", target: "remote", applied: ["0001_init"] };
      };
      const real = createApplySteps({ spawn, migrate, remote: { env: { WORKERS_CI: "1" } } });
      const input = inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" }, ctx: context({ out: [], err: [] }) });
      const report = await runApply(input, [stepNamed(real, "migrate"), stepNamed(real, "deploy")]);
      expect([events, report.stoppedAt, existsSync(dirname(flagValue(spawned()[0] ?? [], "--outdir")))]).toEqual([
        migrates ? ["build", "migrate", "upload true true"] : ["build", "migrate"],
        migrates ? undefined : "migrate",
        false,
      ]);
    });
  }

  it("migrates nothing when the bundle judged before the migrate step is refused", async () => {
    const root = appRoot({
      ...WORKER,
      "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", build: { command: "forge cf build --dev" } }),
    });
    const migrated: ApplyMigrateInput[] = [];
    const migrate = async (input: ApplyMigrateInput): Promise<ApplyMigrateOutcome> => {
      migrated.push(input);
      return { kind: "applied", database: "app-db", target: "remote", applied: ["0001_init"] };
    };
    const real = createApplySteps({ spawn, migrate, remote: { env: { WORKERS_CI: "1" } } });
    const passing = (name: ApplyStepName): ApplyStep => ({
      name,
      command: name,
      run: async () => ({ kind: "done", sections: [], report: undefined }),
    });
    const steps = [passing("secrets"), passing("sync"), passing("zone"), stepNamed(real, "migrate"), stepNamed(real, "deploy")];
    const report = await runApply(inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" }, ctx: context({ out: [], err: [] }) }), steps);
    expect([migrated, report.stoppedAt, report.steps.map((step) => step.status), spawned()]).toEqual([
      [],
      "deploy",
      ["passed", "passed", "passed", "not-run", "failed"],
      [],
    ]);
  });
});

describe("the sync step — a D1 id the account does not hold", () => {
  const MISSING = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

  it("fails under --commit creating no database, so neither migrate nor deploy runs", async () => {
    const d1 = [{ binding: "DB", database_name: "T_DB", database_id: MISSING }];
    const root = appRoot({ ...WORKER, "wrangler.jsonc": JSON.stringify({ name: "t", main: "src/index.ts", d1_databases: d1 }) });
    const creates: string[] = [];
    const fetchEmpty = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if ((init?.method ?? "GET") !== "GET" && pathname.endsWith("/d1/database")) creates.push(pathname);
      return Response.json({ success: true, errors: [], messages: [], result: [] });
    }) as unknown as typeof globalThis.fetch;
    const migrated: ApplyMigrateInput[] = [];
    const migrate = async (input: ApplyMigrateInput): Promise<ApplyMigrateOutcome> => {
      migrated.push(input);
      return { kind: "applied", database: "T_DB", target: "remote", applied: [] };
    };
    const env = { CLOUDFLARE_API_TOKEN: "token", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", WORKERS_CI: "1" };
    const steps = createApplySteps({ spawn, migrate, remote: { fetch: fetchEmpty, env } });

    const report = await runApply(inputFor(root, { commit: true, processEnv: env, ctx: context({ out: [], err: [] }) }), steps);

    expect([report.stoppedAt, report.steps.map((step) => step.status)]).toEqual(["sync", ["skipped", "failed", "not-run", "not-run", "not-run"]]);
    expect([creates, migrated, spawned().filter((args) => !args.includes("--dry-run"))]).toEqual([[], [], []]);
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toContain(MISSING);
  });
});

const SITE_BASE = `origin: "https://example.com", pages: ["/"], robots: { rules: [{ userAgent: "*" }] }`;

describe("the zone step — skipped without a zone", () => {
  it("skips a site config with no `zone`, and a missing one, before any request or token check", async () => {
    const fetchSpy = mock((async () => Response.json({})) as unknown as typeof globalThis.fetch);
    const zone = stepNamed(createApplySteps({ remote: { fetch: fetchSpy, env: {} } }), "zone");
    const zoneless = appRoot({ ...WORKER, "config/site.config.ts": `export const siteConfig = { ${SITE_BASE} };\n` });
    const missing = appRoot(WORKER);
    const outcomes = [await zone.run(inputFor(zoneless)), await zone.run(inputFor(missing))];
    expect([outcomes.map((outcome) => outcome.kind), fetchSpy.mock.calls.length]).toEqual([["skipped", "skipped"], 0]);
    expect(outcomes.map((outcome) => ("reason" in outcome ? outcome.reason : undefined))).toEqual([
      "config/site.config.ts declares no `zone`",
      "no site config at config/site.config.ts",
    ]);
  });
});

describe("the migrate step with no runner wired", () => {
  it("fails a config that declares D1 under --commit, so apply stops before the deploy instead of shipping unmigrated", async () => {
    const real = createApplySteps({ spawn, remote: { env: { WORKERS_CI: "1" } } });
    const passing = (name: ApplyStepName): ApplyStep => ({
      name,
      command: name,
      run: async () => ({ kind: "done", sections: [], report: undefined }),
    });
    const d1 = JSON.stringify({ name: "t", main: "src/index.ts", d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "x" }] });
    const root = appRoot({ ...WORKER, "wrangler.jsonc": d1 });
    const steps = [passing("secrets"), passing("sync"), passing("zone"), stepNamed(real, "migrate"), stepNamed(real, "deploy")];

    const report = await runApply(inputFor(root, { commit: true, processEnv: { WORKERS_CI: "1" }, ctx: context({ out: [], err: [] }) }), steps);

    expect([report.stoppedAt, report.steps.map((step) => step.status), spawned().filter((args) => !args.includes("--dry-run"))]).toEqual([
      "migrate",
      ["passed", "passed", "passed", "failed", "not-run"],
      [],
    ]);
    expect(report.steps[3]?.detail).toContain("declares d1_databases, and this `forge cf` has no migration runner");
  });

  it("skips a config that declares no D1 database", async () => {
    const migrate = stepNamed(createApplySteps({}), "migrate");
    expect(await migrate.run(inputFor(appRoot(WORKER)))).toEqual({
      kind: "skipped",
      reason: `${join(roots.at(-1) ?? "", "wrangler.jsonc")} declares no d1_databases`,
    });
  });
});

describe("the zone step — an explicit --site that names no file", () => {
  it("is refused rather than skipped, and under --commit no later step runs", async () => {
    const real = createApplySteps({});
    const ran: ApplyStepName[] = [];
    const recording = (name: ApplyStepName): ApplyStep => ({
      name,
      command: name,
      run: async () => {
        ran.push(name);
        return { kind: "done", sections: [], report: undefined };
      },
    });
    const steps = [recording("secrets"), recording("sync"), stepNamed(real, "zone"), recording("migrate"), recording("deploy")];
    const report = await runApply(inputFor(appRoot(WORKER), { commit: true, site: "config/site.ts" }), steps);
    expect([ran, report.stoppedAt, report.steps.map((step) => step.status), report.steps[2]?.detail]).toEqual([
      ["secrets", "sync"],
      "zone",
      ["passed", "passed", "failed", "not-run", "not-run"],
      "No site config at config/site.ts, the path --site names",
    ]);
  });
});

describe("the zone step — runs whenever the loaded site config declares a zone", () => {
  it("runs a zone declared in shorthand, which carries no literal `zone:`", async () => {
    const zone = stepNamed(createApplySteps({ remote: { env: {} } }), "zone");
    const shorthand = appRoot({
      ...WORKER,
      "config/site.config.ts": `const zone = { allow: { action: "managed_challenge", paths: ["/"] } };\nexport const siteConfig = { ${SITE_BASE}, zone };\n`,
    });
    await expect(zone.run(inputFor(shorthand))).rejects.toThrow("CLOUDFLARE_ZONE_ID is not set. Export it, or pass --zone-id");
  });

  it("reads the zone through deps.remote's fetch and credentials, never the process's", async () => {
    const requests: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      requests.push(new URL(String(input)).pathname);
      return Response.json({ success: true, errors: [], messages: [], result: { rules: [] } });
    }) as unknown as typeof globalThis.fetch;
    const zone = stepNamed(createApplySteps({ remote: { fetch, env: { CLOUDFLARE_ZONE_ID: "zid", CLOUDFLARE_API_TOKEN: "tok" } } }), "zone");
    const root = appRoot({
      ...WORKER,
      "config/site.config.ts": `const zone = { allow: { action: "managed_challenge", paths: ["/"] } };\nexport const siteConfig = { ${SITE_BASE}, zone };\n`,
    });
    await zone.run(inputFor(root));
    expect(requests.length > 0 && requests.every((path) => path.startsWith("/client/v4/zones/zid/rulesets/phases/"))).toBe(true);
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");
const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: { kind: "provided", source: "the Turnstile widget's settings page", schema: v.pipe(v.string(), v.minLength(1)) },
});
`;
const SETTLED = { name: "app", secrets: { required: ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };

function cloudflare(names: readonly string[]): typeof globalThis.fetch {
  return (async () =>
    Response.json({
      success: true,
      errors: [],
      messages: [],
      result: names.map((name) => ({ name, type: "secret_text" })),
    })) as unknown as typeof globalThis.fetch;
}

describe("the secrets step", () => {
  it("skips an app with no secrets declaration, naming the module it looked for", async () => {
    const secrets = stepNamed(createApplySteps({ remote: { env: {} } }), "secrets");
    const outcome = await secrets.run(inputFor(appRoot({ "wrangler.jsonc": JSON.stringify({ name: "app" }) })));
    expect([outcome.kind, outcome.kind === "skipped" ? outcome.reason : ""]).toEqual([
      "skipped",
      "no secrets declaration at src/app/secrets.ts beside the config",
    ]);
  });

  it("fails while the deployed Worker lacks a provided secret, with the deployed secrets as its section", async () => {
    const root = appRoot({ "wrangler.jsonc": JSON.stringify(SETTLED), "src/app/secrets.ts": DECLARATION });
    const remote = { fetch: cloudflare(["APP_KEY_A", "APP_KEY_B"]), env: { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" } };
    const secrets = stepNamed(createApplySteps({ remote }), "secrets");
    const outcome = await secrets.run(inputFor(root));
    expect(outcome.kind).toBe("failing");
    expect(outcome.kind === "skipped" ? "" : outcome.sections[0]?.title).toStartWith("Deployed secrets — ");
  });
});

describe("the deploy step — a plan over slots the sync step would generate", () => {
  const files = { ...WORKER, "wrangler.jsonc": JSON.stringify({ ...SETTLED, main: "src/index.ts" }), "src/app/secrets.ts": DECLARATION };
  const remote = {
    fetch: cloudflare(["TURNSTILE_SECRET_KEY"]),
    env: { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok", WORKERS_CI: "1" },
  };

  it("judges the bundle alone, since --commit judges it only after sync has generated the missing root slots", async () => {
    const outcome = await stepNamed(createApplySteps({ spawn, remote }), "deploy").run(
      inputFor(appRoot(files), { ctx: context({ out: [], err: [] }) }),
    );
    expect([outcome.kind, spawned().map((args) => args.includes("--dry-run"))]).toEqual(["done", [true]]);
  });

  it("still refuses on them in the judgment --commit runs before the migrate step", async () => {
    const deploy = stepNamed(createApplySteps({ spawn, remote }), "deploy");
    const input = inputFor(appRoot(files), { commit: true, processEnv: { WORKERS_CI: "1" }, ctx: context({ out: [], err: [] }) });
    const judged = await deploy.judge?.(input);
    expect([judged?.kind, judged?.kind === "failing" ? judged.reason : "", spawned()]).toEqual([
      "failing",
      "refused to deploy: 2 secret rows above not ready, so wrangler built and uploaded nothing",
      [],
    ]);
  });
});

describe("the sync step — production alone, through the injected remote", () => {
  it("reads only the top-level Worker's secrets, through deps.remote's fetch and credentials", async () => {
    const config = { ...SETTLED, env: { staging: { name: "app-staging", secrets: SETTLED.secrets, vars: SETTLED.vars } } };
    const root = appRoot({ "wrangler.jsonc": JSON.stringify(config), "src/app/secrets.ts": DECLARATION });
    const requests: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
      return Response.json({ success: true, errors: [], messages: [], result: [] });
    }) as unknown as typeof globalThis.fetch;
    const remote = { fetch, env: { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" } };
    await stepNamed(createApplySteps({ remote }), "sync").run(inputFor(root));
    expect(requests.filter((request) => request.endsWith("/secrets"))).toEqual(["GET /client/v4/accounts/acc/workers/scripts/app/secrets"]);
  });
});

describe("the sync step — a name the project does not derive", () => {
  const CONFIG = { name: "proj", d1_databases: [{ binding: "DB", database_name: "legacy-db" }] };

  async function runSync(
    commit: boolean,
  ): Promise<{ kind: string; reason: string; db: string | undefined; posts: string[]; file: string; before: string }> {
    const root = appRoot({ "wrangler.jsonc": `${JSON.stringify(CONFIG, null, 2)}\n` });
    const before = readFileSync(join(root, "wrangler.jsonc"), "utf-8");
    const requests: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const url = new URL(String(input));
      requests.push(`${method} ${url.pathname}`);
      const result = method !== "GET" ? null : url.pathname.endsWith("/d1/database") ? [{ uuid: "db-l", name: "legacy-db" }] : [];
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
    }) as unknown as typeof globalThis.fetch;
    const sync = stepNamed(createApplySteps({ remote: { fetch, env: { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" } } }), "sync");
    const outcome = await sync.run(inputFor(root, { commit }));
    const report = outcome.kind === "skipped" ? undefined : (outcome.report as { results: { binding: string; action: string }[] });
    return {
      kind: outcome.kind,
      reason: outcome.kind === "done" ? "" : outcome.reason,
      db: report?.results.find((row) => row.binding === "DB")?.action,
      posts: requests.filter((request) => request.startsWith("POST") && request.includes("/d1/")),
      file: readFileSync(join(root, "wrangler.jsonc"), "utf-8"),
      before,
    };
  }

  it("blocks a dry run, since apply never passes --adopt", async () => {
    const run = await runSync(false);
    expect([run.kind, run.db, run.reason.includes("--adopt")]).toEqual(["failing", "would-adopt", true]);
  });

  it("fails a commit, creating nothing for it and writing no id back", async () => {
    const run = await runSync(true);
    expect([run.kind, run.db, run.posts, run.file === run.before]).toEqual(["failing", "would-adopt", [], true]);
  });
});

describe("the migrate step", () => {
  function withMigrate(outcome: ApplyMigrateOutcome): { deps: ApplyCommandDeps; calls: ApplyMigrateInput[] } {
    const calls: ApplyMigrateInput[] = [];
    return {
      deps: {
        migrate: async (input) => {
          calls.push(input);
          return outcome;
        },
      },
      calls,
    };
  }

  it("hands the migrate step the mode, the root, the config's absolute path and the context", async () => {
    const { deps, calls } = withMigrate({ kind: "skipped", reason: "wrangler.jsonc declares no d1_databases" });
    const input = inputFor("/app", { commit: true });
    await stepNamed(createApplySteps(deps), "migrate").run(input);
    expect(calls).toEqual([{ commit: true, root: "/app", config: "/app/wrangler.jsonc", ctx: undefined }]);
  });

  it("lists each pending migration as a row of its section", async () => {
    const { deps } = withMigrate({ kind: "planned", database: "app-db", target: "remote", pending: ["0002_x"] });
    const outcome = await stepNamed(createApplySteps(deps), "migrate").run(inputFor("/app"));
    expect(outcome).toEqual({
      kind: "done",
      sections: [
        {
          title: "Migrations — app-db (remote)",
          note: "applied in order by --commit, forward-only, under a Time Travel bookmark",
          rows: [{ Migration: "0002_x" }],
          footers: [],
        },
      ],
      report: { kind: "planned", database: "app-db", target: "remote", pending: ["0002_x"] },
    });
  });

  it("says the database is up to date when nothing is pending", async () => {
    const { deps } = withMigrate({ kind: "planned", database: "app-db", target: "remote", pending: [] });
    const outcome = await stepNamed(createApplySteps(deps), "migrate").run(inputFor("/app"));
    expect(outcome.kind === "skipped" ? [] : outcome.sections[0]?.footers).toEqual(["app-db is up to date"]);
  });

  it("skips with the migrate step's own reason", async () => {
    const { deps } = withMigrate({ kind: "skipped", reason: "wrangler.jsonc declares no d1_databases" });
    expect(await stepNamed(createApplySteps(deps), "migrate").run(inputFor("/app"))).toEqual({
      kind: "skipped",
      reason: "wrangler.jsonc declares no d1_databases",
    });
  });
});

describe("each step's outcome on the branch it ends by", () => {
  const CREDENTIALS = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "tok" };

  function answering(result: (method: string, path: string) => unknown): typeof globalThis.fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      return Response.json({ success: true, errors: [], messages: [], result: result(method, new URL(String(input)).pathname) });
    }) as unknown as typeof globalThis.fetch;
  }

  it("passes the secrets step when the deployed Worker holds every declared secret", async () => {
    const root = appRoot({ "wrangler.jsonc": JSON.stringify(SETTLED), "src/app/secrets.ts": DECLARATION });
    const remote = { fetch: cloudflare(["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"]), env: CREDENTIALS };
    const outcome = await stepNamed(createApplySteps({ remote }), "secrets").run(inputFor(root));
    expect([outcome.kind, outcome.kind === "skipped" ? [] : outcome.sections.map((section) => section.title)]).toEqual([
      "done",
      ["Deployed secrets — app"],
    ]);
  });

  it("closes a committed sync with the section naming the config it wrote", async () => {
    const root = appRoot({ "wrangler.jsonc": `${JSON.stringify({ name: "proj", kv_namespaces: [{ binding: "KV" }] }, null, 2)}\n` });
    const fetch = answering((method) => (method === "POST" ? { id: "ns-new", title: "PROJ_KV" } : []));
    const outcome = await stepNamed(createApplySteps({ remote: { fetch, env: CREDENTIALS } }), "sync").run(inputFor(root, { commit: true }));
    expect([outcome.kind, outcome.kind === "skipped" ? undefined : outcome.sections.at(-1)]).toEqual([
      "done",
      { title: `Updated ${join(root, "wrangler.jsonc")}`, rows: [], footers: ["1 value spliced in; every other byte is unchanged"] },
    ]);
  });

  it("writes the id the account holds over a stale one under --commit, and leaves the config's bytes alone in a plan", async () => {
    const before = `${JSON.stringify({ name: "proj", kv_namespaces: [{ binding: "KV", id: "ns-stale" }] }, null, 2)}\n`;
    const fetch = answering((_method, path) => (path.endsWith("/namespaces") ? [{ id: "ns-live", title: "PROJ_KV" }] : []));
    const sync = stepNamed(createApplySteps({ remote: { fetch, env: CREDENTIALS } }), "sync");
    const configAfter = async (commit: boolean): Promise<string> => {
      const root = appRoot({ "wrangler.jsonc": before });
      await sync.run(inputFor(root, { commit }));
      return readFileSync(join(root, "wrangler.jsonc"), "utf-8");
    };
    expect([await configAfter(false), await configAfter(true)]).toEqual([before, before.replace("ns-stale", "ns-live")]);
  });

  it("fails a committed sync whose write-back the config cannot take, leaving the file as it was", async () => {
    const before = `{\n  // a comment the write would lose\n  "name": "proj",\n  "secrets": { "required": "APP_KEY_A" }\n}\n`;
    const root = appRoot({ "wrangler.jsonc": before, "src/app/secrets.ts": DECLARATION });
    const fetch = answering(() => []);
    const outcome = await stepNamed(createApplySteps({ remote: { fetch, env: CREDENTIALS } }), "sync").run(inputFor(root, { commit: true }));
    expect([outcome.kind, outcome.kind === "failing" && outcome.reason.startsWith(`Refusing to write ${join(root, "wrangler.jsonc")}`)]).toEqual([
      "failing",
      true,
    ]);
    expect(readFileSync(join(root, "wrangler.jsonc"), "utf-8")).toBe(before);
  });

  it("fails the zone step when a phase cannot be read", async () => {
    const root = appRoot({
      ...WORKER,
      "config/site.config.ts": `const zone = { allow: { action: "managed_challenge", paths: ["/"] } };\nexport const siteConfig = { ${SITE_BASE}, zone };\n`,
    });
    const fetch = (async () =>
      Response.json(
        { success: false, errors: [{ code: 20021, message: "bad" }], messages: [], result: null },
        { status: 400 },
      )) as unknown as typeof globalThis.fetch;
    const remote = { fetch, env: { CLOUDFLARE_ZONE_ID: "zid", CLOUDFLARE_API_TOKEN: "tok" } };
    const outcome = await stepNamed(createApplySteps({ remote }), "zone").run(inputFor(root));
    expect([outcome.kind, outcome.kind === "failing" ? outcome.reason : ""]).toEqual(["failing", "a phase above could not be read or written"]);
  });
});
