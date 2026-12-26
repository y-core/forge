import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import type { SecretCommandDeps } from "../secrets/types";
import { createMaintenanceCommand } from "./commands";

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const maintenanceSource = join(import.meta.dir, "../../../app/maintenance.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

const TOKEN = "edit-token-v4";
const EDIT_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";
const startedAt = Date.parse("2027-01-31T17:00:00Z");
const UNTIL = "2027-01-31T18:00:00Z";

const declare = (entry: string) => `import { MAINTENANCE_SECRET } from ${JSON.stringify(maintenanceSource)};
import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
  ${entry}
});
`;

const declaredModule = declare("MAINTENANCE_MODE: MAINTENANCE_SECRET,");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface AppFiles {
  readonly declaration?: string | null;
  readonly module?: string;
  readonly config?: string | null;
}

function freshApp({ declaration = declaredModule, module = "src/app/secrets.ts", config = "wrangler.jsonc" }: AppFiles = {}): string {
  const app = mkdtempSync(join(tmpdir(), "forge-maintenance-"));
  roots.push(app);
  if (config !== null) {
    writeFileSync(join(app, config), JSON.stringify({ name: "app", compatibility_date: "2026-01-01", env: { dev: {}, test: {}, staging: {} } }));
  }
  if (declaration !== null) {
    mkdirSync(dirname(join(app, module)), { recursive: true });
    writeFileSync(join(app, module), declaration);
  }
  return app;
}

const success = () => Response.json({ success: true, errors: [], messages: [], result: null });
const failure = (code: number, status = 400, message = `cloudflare error ${code}`) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });
const listed = (...names: string[]) =>
  Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });

interface Sent {
  method: string;
  url: string;
  body: unknown;
}

function cloudflare(...replies: Response[]): { fetch: typeof globalThis.fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(input), body });
    const reply = replies.shift();
    if (reply === undefined) throw new Error(`unscripted request: ${init?.method ?? "GET"} ${String(input)}`);
    return reply;
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

class ExitSignal extends Error {}

async function run(
  argv: string[],
  deps: Omit<SecretCommandDeps, "cwd">,
  app = freshApp(),
): Promise<{ exits: number[]; out: string[]; err: string[] }> {
  const exits: number[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let exited = false;
  const io: CliIO = {
    stdout: (message) => {
      if (!exited) out.push(message);
    },
    stderr: (message) => {
      if (!exited) err.push(message);
    },
    exit: (code) => {
      if (!exited) exits.push(code);
      exited = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createMaintenanceCommand({ cwd: app, env: EDIT_ENV, now: () => startedAt, ...deps }), argv, io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, out, err };
}

const read = (script: string): Sent => ({ method: "GET", url: `${SCRIPTS}/${script}/secrets`, body: null });
const write = (script: string, text: string): Sent => ({
  method: "PATCH",
  url: `${SCRIPTS}/${script}/secrets-bulk`,
  body: { secrets: { MAINTENANCE_MODE: { name: "MAINTENANCE_MODE", text, type: "secret_text" } } },
});
const remove = (script: string): Sent => ({
  method: "PATCH",
  url: `${SCRIPTS}/${script}/secrets-bulk`,
  body: { secrets: { MAINTENANCE_MODE: null } },
});

const CONFIRM =
  "A deployed version whose applyMiddlewareChain passes no `maintenance` ignores the switch, and this command cannot see whether it does: confirm a closed route answers 503";
const NOT_DECLARED =
  "Error: the app does not declare MAINTENANCE_MODE as an optional provided secret: add `MAINTENANCE_MODE: MAINTENANCE_SECRET`, from @y-core/forge/app, to defineSecrets, and deploy a version whose applyMiddlewareChain passes `maintenance`; nothing was written";
const describeUndeployed = (script: string) =>
  `${script}'s latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again`;
const describeGradual = (script: string) =>
  `${script} is part-way through a gradual deployment (Cloudflare error 10214), and a secret write would deploy over the split. Nothing was written; finish it in the dashboard by sending 100% of traffic to the version that should serve, never to the latest upload by default, then run again`;

describe("forge cf maintenance on", () => {
  it("reads the Worker's names, then writes `on` to the environment's Worker in one bulk write", async () => {
    const { fetch, sent } = cloudflare(listed("API_KEY"), success());
    expect([await run(["on", "--env", "staging"], { fetch }), sent]).toEqual([
      { exits: [], out: ["app-staging is under maintenance; `forge cf maintenance off` reopens it", CONFIRM], err: [] },
      [read("app-staging"), write("app-staging", "on")],
    ]);
  });

  it("writes the --until instant to the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare(listed(), success());
    expect([await run(["on", "--remote", "--until", UNTIL], { fetch }), sent]).toEqual([
      { exits: [], out: [`app is under maintenance, expected to end at ${UNTIL}; \`forge cf maintenance off\` reopens it`, CONFIRM], err: [] },
      [read("app"), write("app", UNTIL)],
    ]);
  });

  it("writes again over a switch already set, so --until can move", async () => {
    const { fetch, sent } = cloudflare(listed("MAINTENANCE_MODE"), success());
    const { exits } = await run(["on", "--remote", "--until", UNTIL], { fetch });
    expect([exits, sent]).toEqual([[], [read("app"), write("app", UNTIL)]]);
  });

  it("reads the declaration --secrets names, and the config --config names", async () => {
    const app = freshApp({ module: "worker/keys.ts", config: "other.jsonc" });
    const { fetch, sent } = cloudflare(listed(), success());
    const { exits, err } = await run(["on", "--remote", "--secrets", "worker/keys.ts", "--config", "other.jsonc"], { fetch }, app);
    expect([exits, err, sent]).toEqual([[], [], [read("app"), write("app", "on")]]);
  });

  it("refuses a Worker that does not exist, writing nothing and drafting none", async () => {
    const { fetch, sent } = cloudflare(failure(10007, 404));
    expect([await run(["on", "--remote"], { fetch }), sent]).toEqual([
      { exits: [1], out: [], err: ["Error: app does not exist, so there is nothing to close; deploy it first"] },
      [read("app")],
    ]);
  });
});

describe("forge cf maintenance off", () => {
  it("deletes the switch from the environment's Worker, reading no declaration", async () => {
    const { fetch, sent } = cloudflare(listed("API_KEY", "MAINTENANCE_MODE"), success());
    expect([await run(["off", "--env", "staging"], { fetch }, freshApp({ declaration: null })), sent]).toEqual([
      { exits: [], out: ["app-staging is open again"], err: [] },
      [read("app-staging"), remove("app-staging")],
    ]);
  });

  it("deletes the switch from the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare(listed("MAINTENANCE_MODE"), success());
    expect([await run(["off", "--remote"], { fetch }), sent]).toEqual([
      { exits: [], out: ["app is open again"], err: [] },
      [read("app"), remove("app")],
    ]);
  });

  it.each([
    { name: "the switch is not set", reply: () => listed("API_KEY"), out: "app is not under maintenance; nothing to reopen" },
    { name: "the Worker does not exist", reply: () => failure(10007, 404), out: "app does not exist; nothing to reopen" },
  ])("sends no write when $name", async ({ reply, out }) => {
    const { fetch, sent } = cloudflare(reply());
    expect([await run(["off", "--remote"], { fetch }), sent]).toEqual([{ exits: [], out: [out], err: [] }, [read("app")]]);
  });
});

describe("forge cf maintenance status", () => {
  const cases = [
    { name: "on", reply: () => listed("API_KEY", "MAINTENANCE_MODE"), out: "maintenance is on for app-staging" },
    { name: "off", reply: () => listed("API_KEY"), out: "maintenance is off for app-staging" },
    { name: "a missing Worker", reply: () => failure(10007, 404), out: "app-staging does not exist" },
  ];

  it.each(cases)("reports $name from one read, in a workspace too", async ({ reply, out }) => {
    const { fetch, sent } = cloudflare(reply());
    expect([await run(["status", "--env", "staging"], { fetch, env: { ...EDIT_ENV, IS_SANDBOX: "1" } }), sent]).toEqual([
      { exits: [], out: [out], err: [] },
      [read("app-staging")],
    ]);
  });

  it("reads the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare(listed("MAINTENANCE_MODE"));
    expect([await run(["status", "--remote"], { fetch }), sent]).toEqual([
      { exits: [], out: ["maintenance is on for app"], err: [] },
      [read("app")],
    ]);
  });
});

describe("forge cf maintenance — a write Cloudflare refuses", () => {
  const withheld = (status: number, code: number) => `Cloudflare error ${code} — HTTP ${status} (message withheld: it can echo the request body)`;
  const verbs = [
    { verb: "on", names: [], sentWrite: write("app", "on"), unchanged: "app was not put under maintenance" },
    { verb: "off", names: ["MAINTENANCE_MODE"], sentWrite: remove("app"), unchanged: "app was not reopened" },
  ];
  const refusals = [
    { code: 10214, status: 400, why: describeGradual("app") },
    { code: 10215, status: 400, why: describeUndeployed("app") },
    { code: 10021, status: 400, why: `writing the secrets failed: request failed — ${withheld(400, 10021)}` },
  ];
  const cases = verbs.flatMap((verb) => refusals.map((refusal) => ({ ...verb, ...refusal })));

  it.each(cases)("exits 1 from $verb on error $code, claiming no change", async ({ verb, names, sentWrite, unchanged, code, status, why }) => {
    const { fetch, sent } = cloudflare(listed(...names), failure(code, status, `echoed ${TOKEN}`));
    expect([await run([verb, "--remote"], { fetch }), sent]).toEqual([
      { exits: [1], out: [], err: [`Error: ${unchanged}: ${why}`] },
      [read("app"), sentWrite],
    ]);
  });

  it.each(verbs)("never drafts a Worker that vanished before $verb's write", async ({ verb, names, sentWrite, unchanged }) => {
    const { fetch, sent } = cloudflare(listed(...names), failure(10007, 404));
    const { exits, out, err } = await run([verb, "--remote"], { fetch });
    expect([exits, out, sent]).toEqual([[1], [], [read("app"), sentWrite]]);
    expect(err.join("\n")).toStartWith(`Error: ${unchanged}: writing the secrets failed: `);
  });
});

describe("forge cf maintenance — a read Cloudflare refuses", () => {
  it.each([{ verb: "on" }, { verb: "off" }, { verb: "status" }])("exits 1 from $verb, writing nothing and reporting no state", async ({ verb }) => {
    const { fetch, sent } = cloudflare(failure(10000, 403, `echoed ${TOKEN}`));
    const { exits, out, err } = await run([verb, "--remote"], { fetch });
    expect([exits, out, sent, err.join("\n").includes(TOKEN)]).toEqual([[1], [], [read("app")], false]);
    expect(err.join("\n")).toStartWith("Error: reading the secret names of app failed: ");
  });
});

describe("forge cf maintenance — refused before any request", () => {
  const until = (value: string) =>
    `Error: --until takes an ISO-8601 instant with a zone, such as 2027-01-31T18:00:00Z, and ${JSON.stringify(value)} is not one; nothing was written`;
  const untargeted = (verb: string) =>
    `Error: \`forge cf maintenance ${verb}\` addresses a deployed Worker: pass --env X, or --remote for the top level. Locally, \`forge cf secret set MAINTENANCE_MODE\` switches it on`;
  const missing = (scope: string) =>
    `Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs ${scope}. Make it at https://dash.cloudflare.com/profile/api-tokens`;
  const sandboxed = { ...EDIT_ENV, IS_SANDBOX: "1" };

  const cases: { name: string; argv: string[]; env?: Record<string, string>; files?: AppFiles; message: string }[] = [
    ...["on", "off", "status"].flatMap((verb) => [
      { name: `${verb} with neither --env nor --remote`, argv: [verb], message: untargeted(verb) },
      {
        name: `${verb} with both --env and --remote`,
        argv: [verb, "--env", "staging", "--remote"],
        message: "Error: --env names an environment's Worker and --remote the top level's; pass one",
      },
      {
        name: `${verb} on an environment the config does not declare`,
        argv: [verb, "--env", "prod"],
        message: "Error: `prod` is not an environment the wrangler config declares",
      },
      {
        name: `${verb} on the local dev environment`,
        argv: [verb, "--env", "dev"],
        message:
          "Error: `dev` is served only by `forge cf dev` and never deployed; name a deployed environment with --env, or drop it for the top level",
      },
    ]),
    {
      name: "on in a workspace",
      argv: ["on", "--env", "staging"],
      env: sandboxed,
      message: "Error: a deployed Worker is put under maintenance on the host, never in a workspace (IS_SANDBOX=1)",
    },
    {
      name: "off in a workspace",
      argv: ["off", "--env", "staging"],
      env: sandboxed,
      message: "Error: a deployed Worker is reopened on the host, never in a workspace (IS_SANDBOX=1)",
    },
    ...["tomorrow", "", "2027-01-31T18:00:00", "2027-02-30T00:00:00Z"].map((value) => ({
      name: `--until ${JSON.stringify(value)}`,
      argv: ["on", "--remote", `--until=${value}`],
      message: until(value),
    })),
    ...["2027-01-31T16:59:59Z", "2027-01-31T17:00:00Z", "2027-01-31T18:30:00+02:00"].map((value) => ({
      name: `--until ${value}, not after now`,
      argv: ["on", "--remote", "--until", value],
      message: `Error: --until ${value} has already passed; nothing was written`,
    })),
    { name: "on where MAINTENANCE_MODE is undeclared", argv: ["on", "--remote"], files: { declaration: declare("") }, message: NOT_DECLARED },
    {
      name: "on where MAINTENANCE_MODE is a required secret",
      argv: ["on", "--remote"],
      files: { declaration: declare('MAINTENANCE_MODE: { kind: "provided", source: "the operator", schema: v.string() },') },
      message: NOT_DECLARED,
    },
    {
      name: "on where MAINTENANCE_MODE is a key root",
      argv: ["on", "--remote"],
      files: { declaration: declare('MAINTENANCE_MODE: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },') },
      message: NOT_DECLARED,
    },
    {
      name: "on where no declaration exists",
      argv: ["on", "--remote"],
      files: { declaration: null },
      message: "Error: no secrets declaration at src/app/secrets.ts beside the config, so MAINTENANCE_MODE is not declared; nothing was written",
    },
    {
      name: "on with no token",
      argv: ["on", "--remote"],
      env: { CLOUDFLARE_ACCOUNT_ID: "acc" },
      message: missing("Account → Workers Scripts → Edit"),
    },
    {
      name: "off with no token",
      argv: ["off", "--remote"],
      env: { CLOUDFLARE_ACCOUNT_ID: "acc" },
      message: missing("Account → Workers Scripts → Edit"),
    },
    {
      name: "status with no token",
      argv: ["status", "--remote"],
      env: { CLOUDFLARE_ACCOUNT_ID: "acc" },
      message: missing("Account → Workers Scripts → Read"),
    },
  ];

  it.each(cases)("refuses $name, sending nothing", async ({ argv, env, files, message }) => {
    const { fetch, sent } = cloudflare();
    expect([await run(argv, { fetch, ...(env === undefined ? {} : { env }) }, freshApp(files)), sent]).toEqual([
      { exits: [1], out: [], err: [message] },
      [],
    ]);
  });

  it.each([{ verb: "on" }, { verb: "off" }, { verb: "status" }])(
    "refuses $verb where no wrangler config exists, sending nothing",
    async ({ verb }) => {
      const { fetch, sent } = cloudflare();
      const { exits, out } = await run([verb, "--remote"], { fetch }, freshApp({ config: null }));
      expect([exits, out, sent]).toEqual([[1], [], []]);
    },
  );
});
