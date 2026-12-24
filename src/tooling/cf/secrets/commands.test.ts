import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { stylePlain } from "../../term/color";
import { readTerminalWidth } from "../../term/terminal";
import { createSecretCommand, readDeployedSecretStatus } from "./commands";
import { assessLocalSecrets, renderSecretStatus } from "./status";
import type { SecretCommandDeps, SecretStatusReport } from "./types";

describe("createSecretCommand", () => {
  it("is the `secret` group, holding the `status`, `set`, `rotate` and `delete` verbs", () => {
    const group = createSecretCommand();
    expect([group.name, group.commands.map((command) => command.name)]).toEqual(["secret", ["status", "set", "rotate", "delete"]]);
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

const KEY_A = "0123456789abcdef".repeat(4);
const KEY_B = "fedcba9876543210".repeat(4);
const TURNSTILE = "turnstile-dev-value-q7";
const DEV_VARS_VALUE = "dev-vars-value-zz9";
const VALUES = [KEY_A, KEY_B, TURNSTILE, DEV_VARS_VALUE];

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  TURNSTILE_SECRET_KEY: {
    kind: "provided",
    source: "the Turnstile widget's settings page",
    schema: v.pipe(v.string(), v.minLength(1)),
    host: "challenges.cloudflare.com",
  },
});
`;

const APP_CONFIG = { name: "app", secrets: { required: ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    const secrets = join(root, "app", ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

function freshApp(module = "src/app/secrets.ts"): { app: string; config: string; secrets: string } {
  const root = mkdtempSync(join(tmpdir(), "forge-secret-command-"));
  roots.push(root);
  const app = join(root, "app");
  mkdirSync(join(app, module, ".."), { recursive: true });
  writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify(APP_CONFIG), "utf-8");
  writeFileSync(join(app, module), DECLARATION, "utf-8");
  return { app, config: join(app, "wrangler.jsonc"), secrets: join(app, ".forge", "secrets") };
}

function plant(path: string, content: string, mode = 0o600): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { encoding: "utf-8", mode });
  chmodSync(path, mode);
}

function setAll(secrets: string): void {
  plant(join(secrets, "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
  plant(join(secrets, "provided.json"), JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }));
}

class ExitSignal extends Error {}

async function runStatus(
  cwd: string,
  argv: string[] = [],
  deps: SecretCommandDeps = {},
): Promise<{ exits: number[]; out: string[]; err: string[] }> {
  const exits: number[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let pastFirstExit = false;
  const io: CliIO = {
    stdout: (message) => {
      if (!pastFirstExit) out.push(message);
    },
    stderr: (message) => {
      if (!pastFirstExit) err.push(message);
    },
    exit: (code) => {
      if (!pastFirstExit) exits.push(code);
      pastFirstExit = true;
      throw new ExitSignal();
    },
  };
  try {
    await execute(createSecretCommand({ cwd, ...deps }), ["status", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, out, err };
}

const leaked = (printed: readonly string[]): string[] => VALUES.filter((value) => printed.join("\n").includes(value));

describe("forge cf secret status — exit status", () => {
  it("exits 0 and prints the ready verdict when every declared value is set", async () => {
    const { app, secrets } = freshApp();
    setAll(secrets);
    const { exits, out, err } = await runStatus(app);
    expect([exits, err, out.join("\n").split("\n").at(-1), leaked(out)]).toEqual([[], [], "ready: every declared secret is set locally", []]);
  });

  it("exits 0 on a fresh clone whose only gaps are the slots `forge cf dev` generates", async () => {
    const { app, secrets } = freshApp();
    plant(join(secrets, "provided.json"), JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }));
    expect((await runStatus(app)).exits).toEqual([]);
  });

  it("exits 1 while a provided value is missing, printing the report with its source, sandbox note and egress step", async () => {
    const { app } = freshApp();
    const { exits, out } = await runStatus(app);
    const report = assessLocalSecrets({
      configPath: join(app, "wrangler.jsonc"),
      definitions: (await import(join(app, "src/app/secrets.ts"))).secrets.definitions,
      config: APP_CONFIG,
      served: { required: new Set(APP_CONFIG.secrets.required), local: false },
    });
    expect([exits, out, report.rows.find((row) => row.name === "TURNSTILE_SECRET_KEY")?.next]).toEqual([
      [1],
      [renderSecretStatus(report, { width: readTerminalWidth() })],
      [
        "source: the Turnstile widget's settings page",
        "run `forge cf secret set TURNSTILE_SECRET_KEY`",
        "use a sandbox or least-scope key: any agent in this workspace can read a dev value",
        "devctl egress allow --for app --apply challenges.cloudflare.com",
      ],
    ]);
  });

  it("exits 1 on an invalid slot, and names no value", async () => {
    const { app, secrets } = freshApp();
    plant(join(secrets, "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_A }));
    plant(join(secrets, "provided.json"), JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE }));
    const { exits, out } = await runStatus(app);
    expect([exits, out.join("\n").split("\n").at(-1), leaked(out)]).toEqual([[1], "1 step remains before `forge cf dev` will start", []]);
  });

  it("exits 1 on a group-readable provided.json, naming the file", async () => {
    const { app, secrets } = freshApp();
    setAll(secrets);
    chmodSync(join(secrets, "provided.json"), 0o640);
    const { exits, out } = await runStatus(app, ["--json"]);
    const parsed = JSON.parse(out.join("\n")) as SecretStatusReport;
    expect([exits, parsed.rows.filter((row) => row.kind === "file"), leaked(out)]).toEqual([
      [1],
      [
        {
          name: ".forge/secrets/provided.json",
          kind: "file",
          root: null,
          state: "loose-permissions",
          next: ["chmod 600 .forge/secrets/provided.json: it is 640, readable beyond its owner"],
        },
      ],
      [],
    ]);
  });

  it("exits 1 on a stray .dev.vars beside an otherwise ready app, naming the file and none of its values", async () => {
    const { app, secrets } = freshApp();
    setAll(secrets);
    writeFileSync(join(app, ".dev.vars"), `TURNSTILE_SECRET_KEY=${DEV_VARS_VALUE}\n`);
    const { exits, out } = await runStatus(app, ["--json"]);
    const parsed = JSON.parse(out.join("\n")) as SecretStatusReport;
    expect([exits, parsed.rows.filter((row) => row.kind === "file"), leaked(out)]).toEqual([
      [1],
      [
        {
          name: ".dev.vars",
          kind: "file",
          root: null,
          state: "stray",
          next: ["move each provided value it holds to .forge/secrets/provided.json", "delete .dev.vars: forge never reads it"],
        },
      ],
      [],
    ]);
  });
});

describe("forge cf secret status --json", () => {
  it("prints the same rows the table renders, as one JSON document with no value", async () => {
    const { app, secrets } = freshApp();
    plant(join(secrets, "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    const json = await runStatus(app, ["--json"]);
    const table = await runStatus(app);
    const parsed = JSON.parse(json.out.join("\n")) as SecretStatusReport;
    expect([json.exits, parsed.rows.map((row) => [row.name, row.kind, row.state]), parsed.remaining, table.out, leaked(json.out)]).toEqual([
      [1],
      [
        ["APP_KEY_A", "root", "ok"],
        ["APP_KEY_B", "root", "ok"],
        ["TURNSTILE_SECRET_KEY", "provided", "missing"],
      ],
      1,
      [renderSecretStatus(parsed, { width: readTerminalWidth() })],
      [],
    ]);
  });

  it("carries name, kind, root, state and next on each row, and nothing else", async () => {
    const { app, secrets } = freshApp();
    setAll(secrets);
    const parsed = JSON.parse((await runStatus(app, ["--json"])).out.join("\n")) as SecretStatusReport;
    expect([Object.keys(parsed), parsed.rows.map((row) => Object.keys(row))]).toEqual([
      ["target", "rows", "steps", "remaining", "blocking"],
      parsed.rows.map(() => ["name", "kind", "root", "state", "next"]),
    ]);
  });
});

describe("forge cf secret status — flags and refusals", () => {
  it("reads the config --config names, relative to the working directory", async () => {
    const { app, secrets } = freshApp();
    setAll(secrets);
    const { exits, out } = await runStatus(join(app, ".."), ["--config", "app/wrangler.jsonc", "--json"]);
    expect([exits, (JSON.parse(out.join("\n")) as SecretStatusReport).remaining]).toEqual([[], 0]);
  });

  it("reads the declaration --secrets names", async () => {
    const { app, secrets } = freshApp("lib/declared.ts");
    setAll(secrets);
    const { exits, out } = await runStatus(app, ["--secrets", "lib/declared.ts", "--json"]);
    expect([exits, (JSON.parse(out.join("\n")) as SecretStatusReport).rows.map((row) => row.name)]).toEqual([
      [],
      ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"],
    ]);
  });

  it("refuses a --secrets module that does not exist, naming it", async () => {
    const { app } = freshApp();
    expect(await runStatus(app, ["--secrets", "src/app/missing.ts"])).toEqual({
      exits: [1],
      out: [],
      err: ["Error: No secrets declaration at `src/app/missing.ts` — --secrets names a module that does not exist."],
    });
  });

  it("refuses a directory holding no wrangler config, printing no report", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-secret-command-empty-"));
    roots.push(root);
    const { exits, out, err } = await runStatus(root);
    expect([exits, out, err.length, err[0]?.startsWith("Error: ")]).toEqual([[1], [], 1, true]);
  });

  it("with no declaration at all, reports nothing declared and exits 0", async () => {
    const { app } = freshApp("src/other/secrets.ts");
    expect(await runStatus(app)).toEqual({ exits: [], out: ["no secret is declared\nready: every declared secret is set locally"], err: [] });
  });
});

const READ_TOKEN = "read-only-token-v4";
const READ_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: READ_TOKEN };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";
const SETTLED_BLOCK = { secrets: { required: ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] }, vars: { APP_KEY_ACTIVE: "A" } };

function deployedApp(): string {
  const { app, secrets } = freshApp();
  writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "app", ...SETTLED_BLOCK, env: { dev: {}, staging: SETTLED_BLOCK } }));
  setAll(secrets);
  return app;
}

function cloudflare(names: readonly string[] | null): { fetch: typeof globalThis.fetch; sent: string[] } {
  const sent: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push(`${(init?.method ?? "GET").toUpperCase()} ${String(input)}`);
    if (names === null)
      return Response.json({ success: false, errors: [{ code: 10007, message: "no such script" }], messages: [], result: null }, { status: 404 });
    return Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const ALL = ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"];
const remoteLeaked = (printed: readonly string[]): string[] => [...VALUES, READ_TOKEN].filter((value) => printed.join("\n").includes(value));

describe("forge cf secret status — the block forge cf dev serves", () => {
  const CODE = "c".repeat(32);
  const OPTIONAL_DECLARATION = DECLARATION.replace(
    "});\n",
    '  ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.pipe(v.string(), v.minLength(32)) },\n});\n',
  );

  function servedApp(devRequired: readonly string[]): { app: string; secrets: string } {
    const { app, secrets } = freshApp();
    const config = { ...APP_CONFIG, env: { dev: { secrets: { required: devRequired }, vars: APP_CONFIG.vars } } };
    writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify(config), "utf-8");
    writeFileSync(join(app, "src/app/secrets.ts"), OPTIONAL_DECLARATION, "utf-8");
    plant(join(secrets, "generated.json"), JSON.stringify({ APP_KEY_A: KEY_A, APP_KEY_B: KEY_B }));
    plant(join(secrets, "provided.json"), JSON.stringify({ TURNSTILE_SECRET_KEY: TURNSTILE, ADMIN_APPROVAL_CODE: CODE }));
    return { app, secrets };
  }

  const stateOf = (out: readonly string[]) =>
    (JSON.parse(out.join("\n")) as SecretStatusReport).rows.find((row) => row.name === "ADMIN_APPROVAL_CODE")?.state;

  it("exits 0 with an optional value set that env.dev lists, showing it ok", async () => {
    const { app } = servedApp([...APP_CONFIG.secrets.required, "ADMIN_APPROVAL_CODE"]);
    const { exits, out } = await runStatus(app, ["--json"]);
    expect([exits, stateOf(out)]).toEqual([[], "ok"]);
  });

  it("exits 1 with an optional value set that env.dev leaves out, showing it unbound and printing no value", async () => {
    const { app } = servedApp(APP_CONFIG.secrets.required);
    const json = await runStatus(app, ["--json"]);
    const text = await runStatus(app);
    expect([json.exits, stateOf(json.out), text.exits, [...leaked(text.out), ...(text.out.join("\n").includes(CODE) ? [CODE] : [])]]).toEqual([
      [1],
      "unbound",
      [1],
      [],
    ]);
  });

  it("refuses a dev.env in .forge/settings.json naming an environment the config does not declare, as forge cf dev does", async () => {
    const { app } = servedApp(APP_CONFIG.secrets.required);
    mkdirSync(join(app, ".forge"), { recursive: true });
    writeFileSync(join(app, ".forge", "settings.json"), JSON.stringify({ dev: { env: "qa" } }));
    const { exits, out, err } = await runStatus(app);
    expect([exits, out, err]).toEqual([
      [1],
      [],
      [
        "Error: `qa` is not an environment the wrangler config declares — declare `env.qa`, or name one it declares as `dev.env` in .forge/settings.json",
      ],
    ]);
  });
});

describe("forge cf secret status --env — a deployed Worker", () => {
  const exitCases: { case: string; names: readonly string[] | null; argv: string[]; exits: number[] }[] = [
    { case: "every secret set", names: ALL, argv: [], exits: [] },
    { case: "a slot missing", names: ["APP_KEY_A", "TURNSTILE_SECRET_KEY"], argv: [], exits: [1] },
    { case: "a provided value missing", names: ["APP_KEY_A", "APP_KEY_B"], argv: [], exits: [1] },
    { case: "no Worker yet", names: null, argv: [], exits: [1] },
    { case: "--check with only slots missing, which sync fixes", names: ["TURNSTILE_SECRET_KEY"], argv: ["--check"], exits: [] },
    { case: "a stale name, kept and blocking nothing", names: [...ALL, "OLD_KEY"], argv: [], exits: [] },
    { case: "a stale key ring, kept and blocking nothing", names: [...ALL, "APP_KEY_RING"], argv: [], exits: [] },
    { case: "--check with a stale name, which blocks nothing", names: [...ALL, "OLD_KEY"], argv: ["--check"], exits: [] },
    { case: "--check with a provided value missing", names: ["APP_KEY_A", "APP_KEY_B"], argv: ["--check"], exits: [1] },
    { case: "--check on a Worker that does not exist yet", names: null, argv: ["--check"], exits: [1] },
  ];

  for (const { case: name, names, argv, exits } of exitCases) {
    it(`exits ${exits.length === 0 ? 0 : 1} with ${name}`, async () => {
      const { fetch } = cloudflare(names);
      expect((await runStatus(deployedApp(), ["--env", "staging", ...argv], { fetch, env: READ_ENV })).exits).toEqual(exits);
    });
  }

  const checkCases: { case: string; vars: Record<string, string>; exits: number[] }[] = [
    { case: "a selector that is neither A nor B", vars: { APP_KEY_ACTIVE: "C" }, exits: [1] },
    { case: "a var that takes a secret's name", vars: { APP_KEY_ACTIVE: "A", TURNSTILE_SECRET_KEY: "plain" }, exits: [1] },
    { case: "a missing selector, which sync adds", vars: {}, exits: [] },
  ];

  for (const { case: name, vars, exits } of checkCases) {
    it(`exits ${exits.length === 0 ? 0 : 1} under --check with ${name}`, async () => {
      const app = deployedApp();
      writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "app", ...SETTLED_BLOCK, env: { staging: { ...SETTLED_BLOCK, vars } } }));
      const { fetch } = cloudflare(ALL);
      expect((await runStatus(app, ["--env", "staging", "--check"], { fetch, env: READ_ENV })).exits).toEqual(exits);
    });
  }

  it("exits 0 when the provided value is only unverified, and prints the ready verdict with the deploy step", async () => {
    const { fetch } = cloudflare(ALL);
    const { exits, out } = await runStatus(deployedApp(), ["--env", "staging"], { fetch, env: READ_ENV });
    expect([exits, out.join("\n").split("\n").slice(-2)]).toEqual([
      [],
      [
        "1. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
        "ready: every declared secret is set on app-staging",
      ],
    ]);
  });

  it("prints the ordered steps on a Worker that does not exist yet, naming no value and no token", async () => {
    const { fetch } = cloudflare(null);
    const { out, err } = await runStatus(deployedApp(), ["--env", "staging"], { fetch, env: READ_ENV });
    expect([out.join("\n").split("\n").slice(-4), remoteLeaked([...out, ...err])]).toEqual([
      [
        "1. TURNSTILE_SECRET_KEY — source: the Turnstile widget's settings page; then run `forge cf secret set TURNSTILE_SECRET_KEY --env staging` on the host or in the dashboard, never in a workspace; this drafts the Worker, which does not exist yet",
        "2. run `forge cf sync --env staging --commit`",
        "3. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
        "3 rows stand between app-staging and a deploy, 1 of them only a person can settle",
      ],
      [],
    ]);
  });

  it("prints the ready verdict on a Worker holding a stale name, naming the deploy step alone", async () => {
    const { fetch } = cloudflare([...ALL, "OLD_KEY"]);
    const { exits, out } = await runStatus(deployedApp(), ["--env", "staging"], { fetch, env: READ_ENV });
    expect([exits, out.join("\n").split("\n").slice(-2)]).toEqual([
      [],
      [
        "1. deploy it: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard",
        "ready: every declared secret is set on app-staging",
      ],
    ]);
  });

  it("reads the Worker with one GET, so a Workers Scripts Read token suffices", async () => {
    const { fetch, sent } = cloudflare(["APP_KEY_A"]);
    await runStatus(deployedApp(), ["--env", "staging"], { fetch, env: READ_ENV });
    expect(sent).toEqual([`GET ${SCRIPTS}/app-staging/secrets`]);
  });

  it("addresses the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare(ALL);
    const { exits, out } = await runStatus(deployedApp(), ["--remote"], { fetch, env: READ_ENV });
    expect([exits, sent, out.join("\n").split("\n").at(-1)]).toEqual([
      [],
      [`GET ${SCRIPTS}/app/secrets`],
      "ready: every declared secret is set on app",
    ]);
  });

  it("--json prints the same rows the table renders, a stale name not counted remaining, with no value or token", async () => {
    const { fetch } = cloudflare(["APP_KEY_A", "OLD_KEY"]);
    const app = deployedApp();
    const json = await runStatus(app, ["--env", "staging", "--json"], { fetch, env: READ_ENV });
    const table = await runStatus(app, ["--env", "staging"], { fetch, env: READ_ENV });
    const parsed = JSON.parse(json.out.join("\n")) as SecretStatusReport;
    expect([
      json.exits,
      parsed.target,
      parsed.rows.map((row) => [row.name, row.kind, row.state]),
      [parsed.remaining, parsed.blocking],
      table.out,
      remoteLeaked([...json.out, ...table.out]),
    ]).toEqual([
      [1],
      { kind: "remote", env: "staging", scriptName: "app-staging", workerExists: true },
      [
        ["APP_KEY_A", "root", "ok"],
        ["APP_KEY_B", "root", "missing"],
        ["TURNSTILE_SECRET_KEY", "provided", "missing"],
        ["OLD_KEY", "deployed", "stale"],
      ],
      [2, 1],
      [renderSecretStatus(parsed, { style: stylePlain, width: readTerminalWidth() })],
      [],
    ]);
  });

  it("refuses unset credentials naming the Workers Scripts Read scope, before any request", async () => {
    const { fetch, sent } = cloudflare(ALL);
    const { exits, out, err } = await runStatus(deployedApp(), ["--env", "staging"], { fetch, env: {} });
    expect([exits, out, err, sent]).toEqual([
      [1],
      [],
      [
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Read. Make it at https://dash.cloudflare.com/profile/api-tokens",
      ],
      [],
    ]);
  });

  const refusals: { case: string; argv: string[]; message: string }[] = [
    {
      case: "--env with --remote",
      argv: ["--env", "staging", "--remote"],
      message: "Error: --env names an environment's Worker and --remote the top level's; pass one",
    },
    {
      case: "--check on the local files",
      argv: ["--check"],
      message: "Error: --check judges a deployed Worker; pass --env X, or --remote for the top level",
    },
    {
      case: "an environment the config does not declare",
      argv: ["--env", "nope"],
      message: "Error: `nope` is not an environment the wrangler config declares",
    },
  ];

  for (const { case: name, argv, message } of refusals) {
    it(`refuses ${name} before any request`, async () => {
      const { fetch, sent } = cloudflare(ALL);
      expect([await runStatus(deployedApp(), argv, { fetch, env: READ_ENV }), sent]).toEqual([{ exits: [1], out: [], err: [message] }, []]);
    });
  }

  it("refuses a deployed check with no declaration beside the config, before any request", async () => {
    const { app } = freshApp("src/other/secrets.ts");
    const { fetch, sent } = cloudflare(ALL);
    expect([await runStatus(app, ["--env", "staging"], { fetch, env: READ_ENV }), sent]).toEqual([
      {
        exits: [1],
        out: [],
        err: ["Error: no secrets declaration at src/app/secrets.ts beside the config, so no deployed secret is declared to check"],
      },
      [],
    ]);
  });

  it("reads no deployed status where status --remote refuses, with no declaration beside the config", async () => {
    const { app } = freshApp("src/other/secrets.ts");
    const { fetch, sent } = cloudflare(ALL);
    const report = await readDeployedSecretStatus(app, { config: undefined, secrets: undefined, env: undefined }, { fetch, env: READ_ENV });
    expect([report, sent]).toEqual([undefined, []]);
    expect((await runStatus(app, ["--remote"], { fetch, env: READ_ENV })).err).toEqual([
      "Error: no secrets declaration at src/app/secrets.ts beside the config, so no deployed secret is declared to check",
    ]);
  });
});
