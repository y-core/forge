import { afterEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { defineSecrets, resolveSecret } from "../../../config/secrets";
import { importKeyRing } from "../../../crypto/keyring/ring";
import { openAtRest, sealAtRest } from "../../../crypto/keyring/seal";
import { TURNSTILE_TESTING_SECRETS } from "../../../form/turnstile-testing-secrets";
import { v } from "../../../validation/validation";
import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { gitWorkTree } from "../../cli/worktree.fixture";
import { createSecretCommand } from "./commands";
import { syncGenerated } from "./local";
import type { SecretCommandDeps } from "./types";

const SECRETS_SOURCE = join(import.meta.dir, "../../../config/secrets.ts");
const VALIDATION_SOURCE = join(import.meta.dir, "../../../validation/validation.ts");

const GOOD = "real-api-key-7731";
const OTHER = "other-provided-4410";
const FIXTURE = "fixture-api-key-0000";
const TOKEN = "edit-token-v4";
const FIXTURE_REFUSAL =
  'Error: API_KEY equals its committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written. Set the real value, or, for Turnstile, follow "Challenging bots on the sign-in and sign-up forms" in src/auth/README.md';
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

const KEY_1 = "0123456789abcdef".repeat(4);
const KEY_2 = "fedcba9876543210".repeat(4);
const KEY_3 = "a1b2c3d4e5f60718".repeat(4);
const FIXTURE_A = "13579bdf02468ace".repeat(4);
const FIXTURE_B = "02468ace13579bdf".repeat(4);
const UNIFORM = "0".repeat(64);
const SEVEN_BYTE_VALUES = "01020304050607".repeat(5);

const leaked = (printed: readonly string[]) =>
  [GOOD, OTHER, FIXTURE, TOKEN, "too-short", KEY_1, KEY_2, KEY_3, FIXTURE_A, FIXTURE_B, UNIFORM, SEVEN_BYTE_VALUES].filter((value) =>
    printed.join("\n").includes(value),
  );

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
        "Error: APP_KEY belongs to the key root APP_KEY, which forge generates and nobody enters: `forge cf dev` locally, `forge cf sync --commit` on a deployed Worker; to carry an existing key into an absent slot, `forge cf secret set APP_KEY_A --adopt`",
    },
    {
      case: "a root's slot",
      argv: ["APP_KEY_B"],
      unread: true,
      message:
        "Error: APP_KEY_B belongs to the key root APP_KEY, which forge generates and nobody enters: `forge cf dev` locally, `forge cf sync --commit` on a deployed Worker; to carry an existing key into an absent slot, `forge cf secret set APP_KEY_A --adopt`",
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
    { case: "the committed fixture", argv: ["API_KEY"], value: `${FIXTURE}\n`, unread: false, message: FIXTURE_REFUSAL },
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
        "Error: CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Edit. Make it at https://dash.cloudflare.com/profile/api-tokens",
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

const listed = (...names: string[]) =>
  Response.json({ success: true, errors: [], messages: [], result: names.map((name) => ({ name, type: "secret_text" })) });
const UNIGNORED_REFUSAL =
  "Error: nothing was written: .forge/secrets/generated.json is not ignored by git, so `git add -A` would commit it: add `.forge/` to .gitignore; .forge/secrets/provided.json is not ignored by git, so `git add -A` would commit it: add `.forge/` to .gitignore";

describe("forge cf secret set — a Cloudflare Turnstile testing secret", () => {
  const refusal = (scriptName: string) =>
    `Error: API_KEY is one of Cloudflare's Turnstile testing secrets, refused for ${scriptName}: a deployed Worker runs the strict build, where verifyTurnstile throws on a testing secret, so every form it guards would answer 500. Set the widget's real secret key from the Turnstile dashboard; nothing was written`;

  for (const [outcome, secret] of Object.entries(TURNSTILE_TESTING_SECRETS)) {
    it(`refuses the ${outcome} testing secret for an environment's deployed Worker, sending nothing and naming no value`, async () => {
      const { fetch, sent } = cloudflare();
      const { exits, err } = await runSet(freshApp(), ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(`${secret}\n`) });
      expect([exits, err, sent]).toEqual([[1], [refusal("app-staging")], []]);
    });
  }

  it("refuses one for the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare();
    const { exits, err } = await runSet(freshApp(), ["API_KEY", "--remote"], {
      fetch,
      env: EDIT_ENV,
      input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`),
    });
    expect([exits, err, sent]).toEqual([[1], [refusal("app")], []]);
  });

  it("sets one in .forge/secrets/provided.json, which only `forge cf dev`'s armed build reads", async () => {
    const app = freshApp();
    const { exits, out } = await runSet(app, ["API_KEY"], { input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`) });
    expect([exits, out, JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))]).toEqual([
      [],
      ["set API_KEY in .forge/secrets/provided.json"],
      { API_KEY: TURNSTILE_TESTING_SECRETS.pass },
    ]);
  });

  it("sets a value that only resembles a testing secret on an environment's deployed Worker", async () => {
    const { fetch, sent } = cloudflare();
    const { exits, out } = await runSet(freshApp(), ["API_KEY", "--env", "staging"], {
      fetch,
      env: EDIT_ENV,
      input: piped("1x0000000000000000000000000000000AB\n"),
    });
    expect([exits, out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [],
      ["set API_KEY on app-staging"],
      [`PATCH ${SCRIPTS}/app-staging/secrets-bulk`],
    ]);
  });

  it("sets one on the `dev` environment's Worker, which `forge cf dev` serves and nothing deploys", async () => {
    const { fetch, sent } = cloudflare();
    const { exits, out } = await runSet(freshApp(), ["API_KEY", "--env", "dev"], {
      fetch,
      env: EDIT_ENV,
      input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`),
    });
    expect([exits, out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [],
      ["set API_KEY on app-dev"],
      [`PATCH ${SCRIPTS}/app-dev/secrets-bulk`],
    ]);
  });

  describe("equal to its committed fixture", () => {
    /** An app whose fixture for API_KEY is the always-passes testing secret, as `forge cf dev --tests` serves it. */
    function testingFixtureApp(secret: string = TURNSTILE_TESTING_SECRETS.pass): string {
      const app = freshApp();
      const fixture = { API_KEY: secret };
      writeFileSync(join(app, "src", "app", "secrets.fixtures.ts"), `export default ${JSON.stringify(fixture)};\n`);
      return app;
    }

    it("sets it in .forge/secrets/provided.json", async () => {
      const app = testingFixtureApp();
      const { exits, out } = await runSet(app, ["API_KEY"], { input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`) });
      expect([exits, out, JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))]).toEqual([
        [],
        ["set API_KEY in .forge/secrets/provided.json"],
        { API_KEY: TURNSTILE_TESTING_SECRETS.pass },
      ]);
    });

    it("sets it on the `dev` environment's Worker", async () => {
      const { fetch, sent } = cloudflare();
      const { exits, out } = await runSet(testingFixtureApp(), ["API_KEY", "--env", "dev"], {
        fetch,
        env: EDIT_ENV,
        input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`),
      });
      expect([exits, out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
        [],
        ["set API_KEY on app-dev"],
        [`PATCH ${SCRIPTS}/app-dev/secrets-bulk`],
      ]);
    });

    it("refuses it for an environment's deployed Worker, sending nothing", async () => {
      const { fetch, sent } = cloudflare();
      const { exits, err } = await runSet(testingFixtureApp(), ["API_KEY", "--env", "staging"], {
        fetch,
        env: EDIT_ENV,
        input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`),
      });
      expect([exits, err, sent]).toEqual([[1], [FIXTURE_REFUSAL], []]);
    });

    for (const outcome of ["fail", "spent"] as const) {
      it(`sets the ${outcome} testing secret in .forge/secrets/provided.json too`, async () => {
        const secret = TURNSTILE_TESTING_SECRETS[outcome];
        const app = testingFixtureApp(secret);
        const { exits } = await runSet(app, ["API_KEY"], { input: piped(`${secret}\n`) });
        expect([exits, JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))]).toEqual([[], { API_KEY: secret }]);
      });
    }

    it("refuses it for the top-level Worker under --remote, sending nothing", async () => {
      const { fetch, sent } = cloudflare();
      const { exits, err } = await runSet(testingFixtureApp(), ["API_KEY", "--remote"], {
        fetch,
        env: EDIT_ENV,
        input: piped(`${TURNSTILE_TESTING_SECRETS.pass}\n`),
      });
      expect([exits, err, sent]).toEqual([[1], [FIXTURE_REFUSAL], []]);
    });

    for (const [where, argv] of [
      ["locally", ["API_KEY"]],
      ["on the `dev` environment's Worker", ["API_KEY", "--env", "dev"]],
    ] as const) {
      it(`still refuses an ordinary fixture-equal value ${where}, writing and sending nothing`, async () => {
        const app = freshApp();
        const before = tree(app);
        const { fetch, sent } = cloudflare();
        const { exits, err } = await runSet(app, [...argv], { fetch, env: EDIT_ENV, input: piped(`${FIXTURE}\n`) });
        expect([exits, err, sent, tree(app)]).toEqual([[1], [FIXTURE_REFUSAL], [], before]);
      });
    }
  });
});

describe("forge cf secret set — a file git could commit", () => {
  it("refuses in a work tree that does not ignore `.forge/`, before reading stdin, writing nothing", async () => {
    const app = freshApp();
    gitWorkTree(app, { ignore: "node_modules/\n" });
    const before = tree(app);
    const run = await runSet(app, ["API_KEY"]);
    expect([run.exits, run.out, run.err, run.unread, tree(app), leaked([...run.out, ...run.err])]).toEqual([
      [1],
      [],
      [UNIGNORED_REFUSAL],
      true,
      before,
      [],
    ]);
  });

  it("refuses while git tracks provided.json, naming the untrack step, leaving the file as it was", async () => {
    const app = freshApp();
    const file = join(app, ".forge", "secrets", "provided.json");
    mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify({ OTHER_KEY: OTHER }), { encoding: "utf-8", mode: 0o600 });
    gitWorkTree(app, { ignore: ".forge/\n", track: [".forge/secrets/provided.json"] });
    const run = await runSet(app, ["API_KEY"]);
    expect([run.exits, run.err, run.unread, readFileSync(file, "utf-8"), leaked(run.err)]).toEqual([
      [1],
      [
        "Error: nothing was written: .forge/secrets/provided.json is tracked by git, so its values would be committed: `git rm --cached .forge/secrets/provided.json`, then add `.forge/` to .gitignore",
      ],
      true,
      JSON.stringify({ OTHER_KEY: OTHER }),
      [],
    ]);
  });

  it("writes in a work tree that ignores `.forge/`", async () => {
    const app = freshApp();
    gitWorkTree(app, { ignore: ".forge/\n" });
    const { exits, out } = await runSet(app, ["API_KEY"]);
    expect([exits, out, JSON.parse(readFileSync(join(app, ".forge", "secrets", "provided.json"), "utf-8"))]).toEqual([
      [],
      ["set API_KEY in .forge/secrets/provided.json"],
      { API_KEY: GOOD },
    ]);
  });

  it("still sets a deployed Worker's value from a work tree that does not ignore `.forge/`, which it never writes", async () => {
    const app = freshApp();
    gitWorkTree(app, { ignore: "node_modules/\n" });
    const { fetch, sent } = cloudflare();
    const { exits, out } = await runSet(app, ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV });
    expect([exits, out, sent.map((s) => `${s.method} ${s.url}`), existsSync(join(app, ".forge"))]).toEqual([
      [],
      ["set API_KEY on app-staging"],
      [`PATCH ${SCRIPTS}/app-staging/secrets-bulk`],
      false,
    ]);
  });
});

describe("forge cf secret set --env — after `forge cf upload` left a preview as the latest version (10215)", () => {
  it("refuses, naming the preview risk and the production deploy, never a local deploy command to run", async () => {
    const { fetch, sent } = cloudflare(failure(10215));
    const { exits, out, err } = await runSet(freshApp(), ["API_KEY", "--env", "staging"], { fetch, env: EDIT_ENV });
    expect([exits, out, err, sent.map((s) => `${s.method} ${s.url}`), leaked([...out, ...err])]).toEqual([
      [1],
      [],
      [
        "Error: API_KEY was not set on app-staging: app-staging's latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again",
      ],
      [`PATCH ${SCRIPTS}/app-staging/secrets-bulk`],
      [],
    ]);
  });
});

describe("forge cf secret set --adopt — local", () => {
  const { secret, definitions } = defineSecrets({
    APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
    API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.pipe(v.string(), v.minLength(12)) },
    OTHER_KEY: { kind: "provided", source: "another dashboard", schema: v.string() },
  });
  const binding = { purpose: "totp", context: new TextEncoder().encode("user:42") };
  const generatedOf = (app: string) =>
    JSON.parse(readFileSync(join(app, ".forge", "secrets", "generated.json"), "utf-8")) as Record<string, string>;

  async function openedUnderSlots(app: string, frame: Uint8Array<ArrayBuffer>): Promise<string | null> {
    const keys = resolveSecret({ ...generatedOf(app), APP_KEY_ACTIVE: "A" }, secret("APP_KEY")) as [string, string];
    const opened = await openAtRest(await importKeyRing(keys), binding, frame);
    return opened.ok ? new TextDecoder().decode(opened.data.plaintext) : null;
  }

  it("carries a key from before the migration into APP_KEY_A, so a value sealed under the old ring still opens", async () => {
    const app = freshApp();
    const sealed = await sealAtRest(await importKeyRing([KEY_1]), binding, new TextEncoder().encode("sealed before the migration"));
    const { exits, out, err } = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(`${KEY_1}\n`) });
    const synced = syncGenerated(join(app, "wrangler.jsonc"), definitions);
    const values = generatedOf(app);
    expect([
      exits,
      out,
      err,
      synced.ok && synced.data.generated,
      values.APP_KEY_A === KEY_1,
      /^[0-9a-f]{64}$/.test(values.APP_KEY_B ?? "") && values.APP_KEY_B !== KEY_1,
      statSync(join(app, ".forge", "secrets", "generated.json")).mode & 0o777,
      await openedUnderSlots(app, sealed),
      leaked([...out, ...err]),
    ]).toEqual([
      [],
      ["adopted APP_KEY_A into .forge/secrets/generated.json"],
      [],
      ["APP_KEY_B"],
      true,
      true,
      0o600,
      "sealed before the migration",
      [],
    ]);
  });

  it("carries a 2-key ring's keys into APP_KEY_A and APP_KEY_B, one run each, so values sealed under either open", async () => {
    const app = freshApp();
    const underFirst = await sealAtRest(await importKeyRing([KEY_1, KEY_2]), binding, new TextEncoder().encode("under the first"));
    const underSecond = await sealAtRest(await importKeyRing([KEY_2]), binding, new TextEncoder().encode("under the second"));
    const first = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(KEY_1) });
    const second = await runSet(app, ["APP_KEY_B", "--adopt"], { input: piped(KEY_2) });
    const synced = syncGenerated(join(app, "wrangler.jsonc"), definitions);
    expect([
      [...first.exits, ...second.exits],
      [...first.out, ...second.out],
      synced.ok && synced.data.generated,
      generatedOf(app),
      await openedUnderSlots(app, underFirst),
      await openedUnderSlots(app, underSecond),
    ]).toEqual([
      [],
      ["adopted APP_KEY_A into .forge/secrets/generated.json", "adopted APP_KEY_B into .forge/secrets/generated.json"],
      [],
      { APP_KEY_A: KEY_1, APP_KEY_B: KEY_2 },
      "under the first",
      "under the second",
    ]);
  });

  it("refuses a slot generated.json already holds, before reading stdin, leaving the file as it was", async () => {
    const app = freshApp();
    const dir = join(app, ".forge", "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const content = JSON.stringify({ APP_KEY_A: KEY_3 });
    writeFileSync(join(dir, "generated.json"), content, { encoding: "utf-8", mode: 0o600 });
    const run = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(KEY_1) });
    expect([run.exits, run.out, run.err, run.unread, readFileSync(join(dir, "generated.json"), "utf-8"), leaked([...run.out, ...run.err])]).toEqual(
      [
        [1],
        [],
        [
          "Error: APP_KEY_A already holds a key in .forge/secrets/generated.json; --adopt fills only an absent slot and never overwrites a key, so nothing was written",
        ],
        true,
        content,
        [],
      ],
    );
  });

  it("refuses a key equal to the other slot's, leaving the file as it was", async () => {
    const app = freshApp();
    const dir = join(app, ".forge", "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const content = JSON.stringify({ APP_KEY_B: KEY_1 });
    writeFileSync(join(dir, "generated.json"), content, { encoding: "utf-8", mode: 0o600 });
    const run = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(KEY_1.toUpperCase()) });
    expect([run.exits, run.err, readFileSync(join(dir, "generated.json"), "utf-8"), leaked(run.err)]).toEqual([
      [1],
      ["Error: APP_KEY_A would equal APP_KEY_B, and a root's two slots must differ; nothing was written"],
      content,
      [],
    ]);
  });

  it("refuses a generated.json readable beyond its owner, before reading stdin", async () => {
    const app = freshApp();
    const dir = join(app, ".forge", "secrets");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "generated.json"), "{}", { encoding: "utf-8", mode: 0o644 });
    chmodSync(join(dir, "generated.json"), 0o644);
    const run = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(KEY_1) });
    expect([run.exits, run.err, run.unread, readFileSync(join(dir, "generated.json"), "utf-8")]).toEqual([
      [1],
      [
        "Error: nothing was written: .forge/secrets/generated.json is readable beyond its owner (mode 644): `chmod 600 .forge/secrets/generated.json`",
      ],
      true,
      "{}",
    ]);
  });

  it("refuses in a work tree that does not ignore `.forge/`, before reading stdin, writing nothing", async () => {
    const app = freshApp();
    gitWorkTree(app, { ignore: "node_modules/\n" });
    const before = tree(app);
    const run = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(KEY_1) });
    expect([run.exits, run.err, run.unread, tree(app)]).toEqual([[1], [UNIGNORED_REFUSAL], true, before]);
  });

  it("refuses a committed fixture of either slot, writing nothing", async () => {
    const app = freshApp();
    writeFileSync(
      join(app, "src", "app", "secrets.fixtures.ts"),
      `export default ${JSON.stringify({ API_KEY: FIXTURE, APP_KEY_A: FIXTURE_A, APP_KEY_B: FIXTURE_B })};\n`,
    );
    const before = tree(app);
    const own = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(FIXTURE_A) });
    const sibling = await runSet(app, ["APP_KEY_A", "--adopt"], { input: piped(FIXTURE_B) });
    const message = "Error: APP_KEY_A equals a committed fixture in secrets.fixtures.ts, a value anyone can read; nothing was written";
    expect([own.exits, own.err, sibling.exits, sibling.err, tree(app), leaked([...own.err, ...sibling.err])]).toEqual([
      [1],
      [message],
      [1],
      [message],
      before,
      [],
    ]);
  });
});

/** Each path under `dir` with its mode, and each file's bytes, so a test can pin that a run changed nothing there. */
function contents(dir: string): [string, number, string | null][] {
  return tree(dir).map((path): [string, number, string | null] => {
    const full = join(dir, path);
    return [path, statSync(full).mode & 0o777, statSync(full).isFile() ? readFileSync(full, "utf-8") : null];
  });
}

/** Writes an owner-only file, creating its owner-only folder. */
function plantFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { encoding: "utf-8", mode: 0o600 });
}

const PLANTED_GENERATED = JSON.stringify({ APP_KEY_B: KEY_2 });
const PLANTED_PROVIDED = JSON.stringify({ API_KEY: OTHER });
const FOLDER_LINK = "is a symbolic link; forge keeps its local files in a real folder, so replace the link with a directory";
const FILE_LINK = "is a symbolic link; forge keeps its local files as real files, so replace the link with the file itself";

/** Each layout links one local secrets path of `app` to a folder or file under `elsewhere` holding planted values, answering the link and its refusal. */
const LINKED: { name: string; link: (app: string, elsewhere: string) => { path: string; reason: string } }[] = [
  {
    name: "`.forge`",
    link: (app, elsewhere) => {
      plantFile(join(elsewhere, "secrets", "generated.json"), PLANTED_GENERATED);
      plantFile(join(elsewhere, "secrets", "provided.json"), PLANTED_PROVIDED);
      symlinkSync(elsewhere, join(app, ".forge"));
      return { path: join(app, ".forge"), reason: FOLDER_LINK };
    },
  },
  {
    name: "`.forge/secrets`",
    link: (app, elsewhere) => {
      plantFile(join(elsewhere, "generated.json"), PLANTED_GENERATED);
      plantFile(join(elsewhere, "provided.json"), PLANTED_PROVIDED);
      mkdirSync(join(app, ".forge"), { mode: 0o700 });
      symlinkSync(elsewhere, join(app, ".forge", "secrets"));
      return { path: join(app, ".forge", "secrets"), reason: FOLDER_LINK };
    },
  },
  {
    name: "generated.json",
    link: (app, elsewhere) => {
      plantFile(join(elsewhere, "generated.json"), PLANTED_GENERATED);
      mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
      symlinkSync(join(elsewhere, "generated.json"), join(app, ".forge", "secrets", "generated.json"));
      return { path: join(app, ".forge", "secrets", "generated.json"), reason: FILE_LINK };
    },
  },
  {
    name: "provided.json",
    link: (app, elsewhere) => {
      plantFile(join(elsewhere, "provided.json"), PLANTED_PROVIDED);
      mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
      symlinkSync(join(elsewhere, "provided.json"), join(app, ".forge", "secrets", "provided.json"));
      return { path: join(app, ".forge", "secrets", "provided.json"), reason: FILE_LINK };
    },
  },
];

const RUNS: { name: string; argv: string[]; input: string }[] = [
  { name: "set API_KEY", argv: ["API_KEY"], input: `${GOOD}\n` },
  { name: "set APP_KEY_A --adopt", argv: ["APP_KEY_A", "--adopt"], input: `${KEY_1}\n` },
];

describe("forge cf secret set — a linked local secrets path, refused before reading stdin", () => {
  for (const { name: layout, link } of LINKED) {
    for (const { name, argv, input } of RUNS) {
      it(`refuses \`${name}\` through a linked ${layout}, naming the link, leaving its target byte-identical`, async () => {
        const app = freshApp();
        const elsewhere = mkdtempSync(join(tmpdir(), "forge-secret-set-elsewhere-"));
        roots.push(elsewhere);
        const { path, reason } = link(app, elsewhere);
        const before = contents(elsewhere);
        const run = await runSet(app, argv, { input: piped(input) });
        expect([run.exits, run.out, run.err, run.unread, contents(elsewhere), leaked([...run.out, ...run.err])]).toEqual([
          [1],
          [],
          [`Error: ${path} ${reason}`],
          true,
          before,
          [],
        ]);
      });
    }
  }

  for (const { name: layout, link } of LINKED.filter(({ name }) => name.endsWith(".json"))) {
    for (const { name, argv, input } of RUNS) {
      it(`refuses \`${name}\` through a linked ${layout} before git reports it unignored, in a work tree that does not ignore \`.forge/\``, async () => {
        const app = freshApp();
        const elsewhere = mkdtempSync(join(tmpdir(), "forge-secret-set-elsewhere-"));
        roots.push(elsewhere);
        gitWorkTree(app, { ignore: "node_modules/\n" });
        const { path, reason } = link(app, elsewhere);
        const run = await runSet(app, argv, { input: piped(input) });
        expect([run.exits, run.err, run.unread]).toEqual([[1], [`Error: ${path} ${reason}`], true]);
      });
    }
  }
});

describe("forge cf secret set --adopt — refused, naming no value and writing nothing", () => {
  const cases: { case: string; argv: string[]; value: string; unread: boolean; message: string }[] = [
    {
      case: "a key ring of 2 keys",
      argv: ["APP_KEY_A", "--adopt"],
      value: `${KEY_1},${KEY_2}`,
      unread: false,
      message:
        "Error: APP_KEY_A was given a key ring of 2 keys, and --adopt takes one key: pipe the ring's first key into APP_KEY_A and its second into APP_KEY_B, one run each; nothing was written",
    },
    {
      case: "a key ring of 3 keys",
      argv: ["APP_KEY_B", "--adopt"],
      value: `${KEY_1}, ${KEY_2}, ${KEY_3}`,
      unread: false,
      message:
        "Error: APP_KEY_B was given a key ring of 3 keys, and a root holds two: on the deployment that still reads the ring, re-seal every value sealed under a key after the second and drop those keys, then adopt the first key into APP_KEY_A and the second into APP_KEY_B; nothing was written",
    },
    {
      case: "a key ring of 4 keys",
      argv: ["APP_KEY_A", "--adopt"],
      value: [KEY_1, KEY_2, KEY_3, FIXTURE_A].join(","),
      unread: false,
      message:
        "Error: APP_KEY_A was given a key ring of 4 keys, and a root holds two: on the deployment that still reads the ring, re-seal every value sealed under a key after the second and drop those keys, then adopt the first key into APP_KEY_A and the second into APP_KEY_B; nothing was written",
    },
    {
      case: "a key one hex character short of 64",
      argv: ["APP_KEY_A", "--adopt"],
      value: KEY_1.slice(0, 63),
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "a key of an odd number of hex characters",
      argv: ["APP_KEY_A", "--adopt"],
      value: `${KEY_1}a`,
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "a key that is not hex",
      argv: ["APP_KEY_A", "--adopt"],
      value: "z".repeat(64),
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "a key of one repeated byte",
      argv: ["APP_KEY_A", "--adopt"],
      value: UNIFORM,
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "a key of seven distinct byte values",
      argv: ["APP_KEY_A", "--adopt"],
      value: SEVEN_BYTE_VALUES,
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "one key with a trailing comma",
      argv: ["APP_KEY_A", "--adopt"],
      value: `${KEY_1},`,
      unread: false,
      message:
        "Error: APP_KEY_A must be one hex key of an even number of hex characters, at least 64, carrying at least 8 distinct byte values; nothing was written",
    },
    {
      case: "an empty value",
      argv: ["APP_KEY_A", "--adopt"],
      value: "\n",
      unread: false,
      message: "Error: APP_KEY_A was given no value; nothing was written",
    },
    {
      case: "a provided secret's name",
      argv: ["API_KEY", "--adopt"],
      value: KEY_1,
      unread: true,
      message: "Error: --adopt fills one slot of a key root, {ROOT}_A or {ROOT}_B; API_KEY is not one the declaration holds",
    },
    {
      case: "a slot of a root the declaration does not hold",
      argv: ["OLD_ROOT_A", "--adopt"],
      value: KEY_1,
      unread: true,
      message: "Error: --adopt fills one slot of a key root, {ROOT}_A or {ROOT}_B; OLD_ROOT_A is not one the declaration holds",
    },
    {
      case: "the root's own name",
      argv: ["APP_KEY", "--adopt"],
      value: KEY_1,
      unread: true,
      message: "Error: APP_KEY is a key root; --adopt fills one of its slots: APP_KEY_A or APP_KEY_B",
    },
  ];

  for (const { case: name, argv, value, unread, message } of cases) {
    it(`refuses ${name}${unread ? " before reading stdin" : ""}`, async () => {
      const app = freshApp();
      const before = tree(app);
      const { fetch, sent } = cloudflare();
      const run = await runSet(app, argv, { fetch, env: EDIT_ENV, input: piped(value) });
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

  it("refuses a 3-key ring bound for a deployed Worker after reading its names, sending no write", async () => {
    const { fetch, sent } = cloudflare(listed("API_KEY"));
    const run = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], {
      fetch,
      env: EDIT_ENV,
      input: piped([KEY_1, KEY_2, KEY_3].join(",")),
    });
    expect([run.exits, sent.map((s) => s.method), leaked(run.err)]).toEqual([[1], ["GET"], []]);
  });

  it("refuses --adopt --env inside a workspace before reading stdin or sending anything", async () => {
    const app = freshApp();
    const before = tree(app);
    const { fetch, sent } = cloudflare();
    const run = await runSet(app, ["APP_KEY_A", "--adopt", "--env", "staging"], {
      fetch,
      env: { ...EDIT_ENV, IS_SANDBOX: "1" },
      input: piped(KEY_1),
    });
    expect([run.exits, run.err, run.unread, sent, tree(app)]).toEqual([
      [1],
      [
        "Error: a deployed Worker's provided value is set on the host or in the dashboard, never in a workspace (IS_SANDBOX=1); here only the local `forge cf secret set NAME` runs",
      ],
      true,
      [],
      before,
    ]);
  });
});

describe("forge cf secret set --adopt --env — a deployed Worker", () => {
  it("reads the Worker's names before and after the key, then writes the key into the absent slot alone, touching no disk", async () => {
    const app = freshApp();
    const before = tree(app);
    const { fetch, sent } = cloudflare(listed("APP_KEY_B", "API_KEY"), listed("APP_KEY_B", "API_KEY"));
    const { exits, out, err } = await runSet(app, ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([exits, out, err, sent.map((s) => [s.method, s.url, s.body === "" ? null : JSON.parse(s.body)]), tree(app)]).toEqual([
      [],
      ["adopted APP_KEY_A on app-staging"],
      [],
      [
        ["GET", `${SCRIPTS}/app-staging/secrets`, null],
        ["GET", `${SCRIPTS}/app-staging/secrets`, null],
        ["PATCH", `${SCRIPTS}/app-staging/secrets-bulk`, { secrets: { APP_KEY_A: { name: "APP_KEY_A", text: KEY_1, type: "secret_text" } } }],
      ],
      before,
    ]);
  });

  it("drafts a Worker that does not exist yet, then writes the key", async () => {
    const { fetch, sent } = cloudflare(failure(10007, 404), failure(10007, 404), failure(10007, 404), success(), success(), success());
    const { exits, out } = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--remote"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([exits, out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [],
      ["adopted APP_KEY_A on app, drafting it first as a deny-all stub, workers.dev and previews off"],
      [
        `GET ${SCRIPTS}/app/secrets`,
        `GET ${SCRIPTS}/app/secrets`,
        `PATCH ${SCRIPTS}/app/secrets-bulk`,
        `PUT ${SCRIPTS}/app`,
        `POST ${SCRIPTS}/app/subdomain`,
        `PATCH ${SCRIPTS}/app/secrets-bulk`,
      ],
    ]);
  });

  it("refuses a slot the Worker already holds, before reading stdin, sending no write", async () => {
    const { fetch, sent } = cloudflare(listed("APP_KEY_A", "API_KEY"));
    const run = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([run.exits, run.err, run.unread, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [1],
      ["Error: APP_KEY_A already exists on app-staging; --adopt fills only an absent slot and never overwrites a key, so nothing was written"],
      true,
      [`GET ${SCRIPTS}/app-staging/secrets`],
    ]);
  });

  it("refuses a slot that appeared on the Worker while the key was being read, sending no write and naming no value", async () => {
    const input = piped(KEY_1);
    const sent: Sent[] = [];
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push({ method, url: String(url), body: typeof init?.body === "string" ? init.body : "" });
      if (method !== "GET") return success();
      return input.readableLength === 0 ? listed("APP_KEY_A", "API_KEY") : listed("API_KEY");
    }) as typeof globalThis.fetch;
    const run = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input });
    expect([run.exits, run.out, run.err, run.unread, sent.map((s) => `${s.method} ${s.url}`), leaked([...run.out, ...run.err])]).toEqual([
      [1],
      [],
      ["Error: APP_KEY_A already exists on app-staging; --adopt fills only an absent slot and never overwrites a key, so nothing was written"],
      false,
      [`GET ${SCRIPTS}/app-staging/secrets`, `GET ${SCRIPTS}/app-staging/secrets`],
      [],
    ]);
  });

  it("refuses when the names cannot be read again after the key, sending no write and naming no value", async () => {
    const { fetch, sent } = cloudflare(listed("API_KEY"), failure(10021, 400, `upstream-text ${KEY_1}`));
    const run = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([run.exits, run.err, run.unread, sent.map((s) => s.method), leaked(run.err)]).toEqual([
      [1],
      [
        "Error: reading the secret names of app-staging failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
      ],
      false,
      ["GET", "GET"],
      [],
    ]);
  });

  it("refuses when the Worker's names cannot be read, before reading stdin, withholding the upstream message", async () => {
    const { fetch, sent } = cloudflare(failure(10021, 400, "upstream-text-that-could-echo"));
    const run = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([run.exits, run.err, run.unread, sent.length]).toEqual([
      [1],
      [
        "Error: reading the secret names of app-staging failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
      ],
      true,
      1,
    ]);
  });

  it("reports a refused write as not adopted, naming the production deploy for 10215 and no value", async () => {
    const { fetch } = cloudflare(listed("API_KEY"), listed("API_KEY"), failure(10215, 400, `rejected ${KEY_1}`));
    const { exits, err } = await runSet(freshApp(), ["APP_KEY_A", "--adopt", "--env", "staging"], { fetch, env: EDIT_ENV, input: piped(KEY_1) });
    expect([exits, err, leaked(err)]).toEqual([
      [1],
      [
        "Error: APP_KEY_A was not adopted on app-staging: app-staging's latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again",
      ],
      [],
    ]);
  });
});
