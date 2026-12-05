import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { createSecretCommand } from "./commands";
import type { SecretCommandDeps } from "./types";

const SECRETS_SOURCE = join(import.meta.dir, "../../../config/secrets.ts");
const VALIDATION_SOURCE = join(import.meta.dir, "../../../validation/validation.ts");

const GOOD = "real-api-key-7731";
const OTHER = "other-provided-4410";
const FIXTURE = "fixture-api-key-0000";
const TOKEN = "edit-token-v4";
const EDIT_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(SECRETS_SOURCE)};
import { v } from ${JSON.stringify(VALIDATION_SOURCE)};

export default defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.pipe(v.string(), v.minLength(12)) },
  OTHER_KEY: { kind: "provided", source: "another dashboard", schema: v.string() },
});
`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const secrets = join(root, ".forge", "secrets");
    if (existsSync(secrets)) chmodSync(secrets, 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

/** An app with a staging and a dev environment, the declaration above and a fixture for API_KEY; nothing under `.forge`. */
function freshApp(declared = true): string {
  const app = mkdtempSync(join(tmpdir(), "forge-secret-set-"));
  roots.push(app);
  writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "app", compatibility_date: "2026-01-01", env: { dev: {}, staging: {} } }));
  if (declared) {
    mkdirSync(join(app, "src", "app"), { recursive: true });
    writeFileSync(join(app, "src", "app", "secrets.ts"), DECLARATION);
    writeFileSync(join(app, "src", "app", "secrets.fixtures.ts"), `export default { API_KEY: ${JSON.stringify(FIXTURE)} };\n`);
  }
  return app;
}

/** Every path under `dir`, so a test can pin that a run wrote nothing. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true }).sort();
}

const success = () => Response.json({ success: true, errors: [], messages: [], result: null });
const failure = (code: number, status = 400, message = `cloudflare error ${code}`) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

interface Sent {
  method: string;
  url: string;
  body: string;
}

function cloudflare(...replies: Response[]): { fetch: typeof globalThis.fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(input), body: typeof init?.body === "string" ? init.body : "" });
    return replies.shift() ?? success();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

function piped(value: string): PassThrough {
  const input = new PassThrough();
  input.end(value);
  return input;
}

class ExitSignal extends Error {}

/** Runs `forge cf secret set` through the real parser, keeping what precedes the first exit; `input` stays unread unless the run reads it. */
async function runSet(
  app: string,
  argv: string[],
  deps: Omit<SecretCommandDeps, "cwd"> = {},
): Promise<{ exits: number[]; out: string[]; err: string[]; unread: boolean }> {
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
  const input = deps.input ?? piped(`${GOOD}\n`);
  try {
    await execute(createSecretCommand({ cwd: app, ...deps, input }), ["set", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, out, err, unread: (input as PassThrough).readableLength > 0 };
}

const leaked = (printed: readonly string[]) => [GOOD, OTHER, FIXTURE, TOKEN, "too-short"].filter((value) => printed.join("\n").includes(value));

describe("forge cf secret set — local", () => {
  it("writes the value read from stdin to .forge/secrets/provided.json, mode 0600, naming no value", async () => {
    const app = freshApp();
    const { exits, out, err } = await runSet(app, ["API_KEY"]);
    const file = join(app, ".forge", "secrets", "provided.json");
    expect([exits, out, err, JSON.parse(readFileSync(file, "utf-8")), statSync(file).mode & 0o777, leaked([...out, ...err])]).toEqual([
      [],
      ["set API_KEY in .forge/secrets/provided.json"],
      [],
      { API_KEY: GOOD },
      0o600,
      [],
    ]);
  });

  it("keeps the other provided values the file holds", async () => {
    const app = freshApp();
    await runSet(app, ["OTHER_KEY"], { input: piped(OTHER) });
    await runSet(app, ["API_KEY"]);
    expect(JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))).toEqual({ OTHER_KEY: OTHER, API_KEY: GOOD });
  });

  it("writes locally inside a workspace", async () => {
    const app = freshApp();
    const { exits } = await runSet(app, ["API_KEY"], { env: { IS_SANDBOX: "1" } });
    expect([exits, existsSync(join(app, ".forge", "secrets", "provided.json"))]).toEqual([[], true]);
  });

  it("prompts on a terminal with no echo, naming the app", async () => {
    const app = freshApp();
    const modes: boolean[] = [];
    const input = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode(mode: boolean) {
        modes.push(mode);
        if (mode) queueMicrotask(() => input.write(`${GOOD}\r`));
      },
    });
    const written: string[] = [];
    await runSet(app, ["API_KEY"], { input, output: { write: (data: string) => written.push(data) > 0 } as unknown as typeof process.stderr });
    const name = app.split("/").at(-1);
    expect([modes, written, JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))]).toEqual([
      [true, false],
      [`API_KEY for ${name} (not echoed): `, "\n"],
      { API_KEY: GOOD },
    ]);
  });

  it("refuses a provided.json readable beyond its owner, leaving it as it was", async () => {
    const app = freshApp();
    const dir = join(app, ".forge", "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "provided.json"), JSON.stringify({ OTHER_KEY: OTHER }), { encoding: "utf-8", mode: 0o644 });
    chmodSync(join(dir, "provided.json"), 0o644);
    const { exits, err } = await runSet(app, ["API_KEY"]);
    expect([exits, err, readFileSync(join(dir, "provided.json"), "utf-8"), leaked(err)]).toEqual([
      [1],
      [
        "Error: nothing was written: .forge/secrets/provided.json is readable beyond its owner (mode 644): `chmod 600 .forge/secrets/provided.json`",
      ],
      JSON.stringify({ OTHER_KEY: OTHER }),
      [],
    ]);
  });
});

describe("forge cf secret set — refused, naming no value and writing nothing", () => {
  const cases: { case: string; argv: string[]; value?: string; declared?: boolean; unread: boolean; message: string }[] = [
    {
      case: "a value given as an argument",
      argv: ["API_KEY", GOOD],
      unread: true,
      message: "Error: `forge cf secret set` takes the value on stdin only, never as an argument: pipe it in, or type it at the prompt",
    },
    {
      case: "an undeclared name",
      argv: ["NOPE"],
      unread: true,
      message: "Error: NOPE is not a provided secret the declaration holds; it declares API_KEY, OTHER_KEY",
    },
    {
      case: "a key root",
      argv: ["APP_KEY"],
      unread: true,
      message:
        "Error: APP_KEY belongs to the key root APP_KEY, which forge generates and nobody enters: `forge cf dev` locally, `forge cf sync --commit` on a deployed Worker",
    },
    {
      case: "a root's slot",
      argv: ["APP_KEY_B"],
      unread: true,
      message:
        "Error: APP_KEY_B belongs to the key root APP_KEY, which forge generates and nobody enters: `forge cf dev` locally, `forge cf sync --commit` on a deployed Worker",
    },
    {
      case: "an app with no declaration",
      argv: ["API_KEY"],
      declared: false,
      unread: true,
      message: "Error: no secrets declaration at src/app/secrets.ts beside the config, so no provided secret is declared",
    },
    {
      case: "a value failing its schema",
      argv: ["API_KEY"],
      value: "too-short\n",
      unread: false,
      message: "Error: API_KEY fails its declared schema; nothing was written",
    },
    { case: "an empty value", argv: ["API_KEY"], value: "\n", unread: false, message: "Error: API_KEY was given no value; nothing was written" },
    {
      case: "the committed fixture",
      argv: ["API_KEY"],
      value: `${FIXTURE}\n`,
      unread: false,
      message: "Error: API_KEY equals its committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written",
    },
  ];

  for (const { case: name, argv, value, declared, unread, message } of cases) {
    it(`refuses ${name}${unread ? " before reading stdin" : ""}`, async () => {
      const app = freshApp(declared ?? true);
      const before = tree(app);
      const { fetch, sent } = cloudflare();
      const run = await runSet(app, argv, { fetch, env: EDIT_ENV, ...(value === undefined ? {} : { input: piped(value) }) });
      expect([run.exits, run.out, run.err, run.unread, tree(app), sent, leaked([...run.out, ...run.err])]).toEqual([
        [1],
        [],
        [message],
        unread,
        before,
        [],
        [],
      ]);
    });
  }

  it("refuses an invalid value bound for a deployed Worker before any request", async () => {
    const app = freshApp();
    const { fetch, sent } = cloudflare();
    const { exits, err } = await runSet(app, ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped("too-short") });
    expect([exits, err, sent]).toEqual([[1], ["Error: API_KEY fails its declared schema; nothing was written"], []]);
  });
});

describe("forge cf secret set --env — a deployed Worker", () => {
  it("sends the value in one bulk write to that environment's Worker and touches no disk", async () => {
    const app = freshApp();
    const before = tree(app);
    const { fetch, sent } = cloudflare();
    const { exits, out, err } = await runSet(app, ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV });
    expect([exits, out, err, sent.map((s) => [s.method, s.url, JSON.parse(s.body)]), tree(app)]).toEqual([
      [],
      ["set API_KEY on app-staging"],
      [],
      [["PATCH", `${SCRIPTS}/app-staging/secrets-bulk`, { secrets: { API_KEY: { name: "API_KEY", text: GOOD, type: "secret_text" } } }]],
      before,
    ]);
  });

  it("sends it to the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare();
    const { out } = await runSet(freshApp(), ["API_KEY", "--remote"], { fetch, env: EDIT_ENV });
    expect([out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([["set API_KEY on app"], [`PATCH ${SCRIPTS}/app/secrets-bulk`]]);
  });

  it("drafts a Worker that does not exist yet, then writes the value", async () => {
    const { fetch, sent } = cloudflare(failure(10007, 404), success(), success(), success());
    const { exits, out } = await runSet(freshApp(), ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV });
    expect([exits, out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [],
      ["set API_KEY on app-staging, drafting it first as a deny-all stub, workers.dev and previews off"],
      [
        `PATCH ${SCRIPTS}/app-staging/secrets-bulk`,
        `PUT ${SCRIPTS}/app-staging`,
        `POST ${SCRIPTS}/app-staging/subdomain`,
        `PATCH ${SCRIPTS}/app-staging/secrets-bulk`,
      ],
    ]);
  });

  it("reports a refused write without the upstream message, which can echo the value", async () => {
    const { fetch } = cloudflare(failure(10021, 400, `rejected ${GOOD}`));
    const { exits, err } = await runSet(freshApp(), ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV });
    expect([exits, err]).toEqual([
      [1],
      [
        "Error: API_KEY was not set on app-staging: writing the secrets failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
      ],
    ]);
  });

  const refusals: { case: string; argv: string[]; env: Record<string, string>; message: string }[] = [
    {
      case: "--env staging inside a workspace",
      argv: ["--env", "staging"],
      env: { ...EDIT_ENV, IS_SANDBOX: "1" },
      message:
        "Error: a deployed Worker's provided value is set on the host or in the dashboard, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs",
    },
    {
      case: "--env dev inside a workspace",
      argv: ["--env", "dev"],
      env: { ...EDIT_ENV, IS_SANDBOX: "1" },
      message:
        "Error: a deployed Worker's provided value is set on the host or in the dashboard, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs",
    },
    {
      case: "--remote inside a workspace",
      argv: ["--remote"],
      env: { ...EDIT_ENV, IS_SANDBOX: "1" },
      message:
        "Error: a deployed Worker's provided value is set on the host or in the dashboard, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs",
    },
    {
      case: "--env with --remote",
      argv: ["--env", "staging", "--remote"],
      env: EDIT_ENV,
      message: "Error: --env names an environment's Worker and --remote the top level's; pass one",
    },
    {
      case: "an environment the config does not declare",
      argv: ["--env", "nope"],
      env: EDIT_ENV,
      message: "Error: `nope` is not an environment the wrangler config declares",
    },
    {
      case: "unset credentials, naming the Workers Scripts Edit scope",
      argv: ["--env", "staging"],
      env: {},
      message:
        "Error: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are not set. Export both; the token needs Account → Workers Scripts → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
    },
  ];

  for (const { case: name, argv, env, message } of refusals) {
    it(`refuses ${name} before reading stdin or sending anything`, async () => {
      const app = freshApp();
      const before = tree(app);
      const { fetch, sent } = cloudflare();
      const run = await runSet(app, ["API_KEY", ...argv], { fetch, env });
      expect([run.exits, run.err, run.unread, sent, tree(app)]).toEqual([[1], [message], true, [], before]);
    });
  }
});
