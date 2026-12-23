import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { v } from "../../../validation/validation";
import { execute } from "../../cli/execute";
import type { CliIO } from "../../cli/types";
import { createSecretCommand } from "./commands";
import { findDeleteRefusal } from "./delete";
import type { SecretCommandDeps } from "./types";

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");

const TOKEN = "edit-token-v4";
const EDIT_ENV = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: TOKEN };
const SCRIPTS = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";

const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
  ADMIN_APPROVAL_CODE: { kind: "provided", source: "the operator", schema: v.string(), optional: true },
});
`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function freshApp(declared = true): string {
  const app = mkdtempSync(join(tmpdir(), "forge-secret-delete-"));
  roots.push(app);
  writeFileSync(
    join(app, "wrangler.jsonc"),
    JSON.stringify({ name: "app", compatibility_date: "2026-01-01", env: { dev: {}, test: {}, staging: {} } }),
  );
  if (declared) {
    mkdirSync(join(app, "src", "app"), { recursive: true });
    writeFileSync(join(app, "src", "app", "secrets.ts"), DECLARATION);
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
    return replies.shift() ?? success();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

class ExitSignal extends Error {}

async function runDelete(
  app: string,
  argv: string[],
  deps: Omit<SecretCommandDeps, "cwd"> = {},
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
    await execute(createSecretCommand({ cwd: app, ...deps }), ["delete", ...argv], io);
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  }
  return { exits, out, err };
}

describe("forge cf secret delete — a declared optional secret on a deployed Worker", () => {
  it("reads the Worker's names, then deletes the one name in a bulk write that sends null, touching no disk", async () => {
    const app = freshApp();
    const before = readdirSync(app, { recursive: true }).sort();
    const { fetch, sent } = cloudflare(listed("APP_KEY_A", "APP_KEY_B", "API_KEY", "ADMIN_APPROVAL_CODE"));
    const run = await runDelete(app, ["ADMIN_APPROVAL_CODE", "--env", "staging"], { fetch, env: EDIT_ENV });

    expect([run.exits, run.out, run.err, sent, readdirSync(app, { recursive: true }).sort()]).toEqual([
      [],
      ["deleted ADMIN_APPROVAL_CODE from app-staging; `forge cf secret status` now reports it optional absent"],
      [],
      [
        { method: "GET", url: `${SCRIPTS}/app-staging/secrets`, body: null },
        { method: "PATCH", url: `${SCRIPTS}/app-staging/secrets-bulk`, body: { secrets: { ADMIN_APPROVAL_CODE: null } } },
      ],
      before,
    ]);
  });

  it("deletes from the top-level Worker under --remote", async () => {
    const { fetch, sent } = cloudflare(listed("ADMIN_APPROVAL_CODE"));
    const run = await runDelete(freshApp(), ["ADMIN_APPROVAL_CODE", "--remote"], { fetch, env: EDIT_ENV });

    expect([run.out, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      ["deleted ADMIN_APPROVAL_CODE from app; `forge cf secret status` now reports it optional absent"],
      [`GET ${SCRIPTS}/app/secrets`, `PATCH ${SCRIPTS}/app/secrets-bulk`],
    ]);
  });

  it("is a no-op, sending no write, when the Worker does not hold the name or does not exist", async () => {
    for (const reply of [listed("API_KEY"), failure(10007, 404)]) {
      const { fetch, sent } = cloudflare(reply);
      const run = await runDelete(freshApp(), ["ADMIN_APPROVAL_CODE", "--remote"], { fetch, env: EDIT_ENV });

      expect([run.exits, run.out, sent.map((s) => s.method)]).toEqual([[], ["ADMIN_APPROVAL_CODE is not set on app; nothing to delete"], ["GET"]]);
    }
  });

  it("reports a refused write as not deleted, withholding the upstream message", async () => {
    const { fetch } = cloudflare(listed("ADMIN_APPROVAL_CODE"), failure(10021, 400, "upstream detail"));
    const run = await runDelete(freshApp(), ["ADMIN_APPROVAL_CODE", "--remote"], { fetch, env: EDIT_ENV });

    expect([run.exits, run.err]).toEqual([
      [1],
      [
        "Error: ADMIN_APPROVAL_CODE was not deleted from app: writing the secrets failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
      ],
    ]);
  });
});

describe("forge cf secret delete — a write that did not land", () => {
  for (const { name, code, status, reason } of [
    { name: "a Worker gone between the read and the write", code: 10007, status: 404, reason: "writing the secrets failed: " },
    {
      name: "a latest version that is not the deployed one",
      code: 10215,
      status: 400,
      reason: "app's latest uploaded version is not the one deployed",
    },
  ]) {
    it(`exits with an error over ${name}, never as deleted`, async () => {
      const { fetch, sent } = cloudflare(listed("ADMIN_APPROVAL_CODE"), failure(code, status));
      const run = await runDelete(freshApp(), ["ADMIN_APPROVAL_CODE", "--remote"], { fetch, env: EDIT_ENV });

      expect([run.exits, run.out, sent.map((s) => s.method)]).toEqual([[1], [], ["GET", "PATCH"]]);
      expect(run.err.join("\n")).toStartWith(`Error: ADMIN_APPROVAL_CODE was not deleted from app: ${reason}`);
    });
  }
});

describe("forge cf secret delete — refused before any request", () => {
  const cases: { case: string; argv: string[]; env?: Record<string, string>; declared?: boolean; message: string }[] = [
    {
      case: "a required provided secret",
      argv: ["API_KEY", "--remote"],
      message:
        "Error: API_KEY is a required secret, and its Worker fails to resolve it once deleted; declare it `optional: true` first, then delete it; nothing was deleted",
    },
    {
      case: "a declared key root's slot",
      argv: ["APP_KEY_A", "--remote"],
      message:
        "Error: APP_KEY_A is a slot of the key root APP_KEY, and deleting it leaves every value sealed or signed under it unreadable: `forge cf secret rotate APP_KEY` replaces it; nothing was deleted",
    },
    {
      case: "a declared key root",
      argv: ["APP_KEY", "--remote"],
      message:
        "Error: APP_KEY is a key root, whose slots are key material: `forge cf secret rotate APP_KEY` replaces one, and nothing deletes a declared root's slot; nothing was deleted",
    },
    {
      case: "an undeclared root's slot, sent to --prune-key",
      argv: ["OLD_A", "--remote"],
      message:
        "Error: OLD_A is key material no declaration holds; once nothing sealed or signed under it remains, `forge cf sync --commit --prune-key OLD_A` deletes it; nothing was deleted",
    },
    {
      case: "an undeclared key ring, sent to --prune-key under its environment",
      argv: ["LEGACY_KEY_RING", "--env", "staging"],
      message:
        "Error: LEGACY_KEY_RING is key material no declaration holds; once nothing sealed or signed under it remains, `forge cf sync --env staging --commit --prune-key LEGACY_KEY_RING` deletes it; nothing was deleted",
    },
    {
      case: "an undeclared name",
      argv: ["OLD_KEY", "--env", "staging"],
      message:
        "Error: OLD_KEY is not a secret the declaration holds; once nothing reads it, `forge cf sync --env staging --commit --prune OLD_KEY` deletes it; nothing was deleted",
    },
    {
      case: "no deployed target",
      argv: ["ADMIN_APPROVAL_CODE"],
      message:
        "Error: `forge cf secret delete` removes a deployed Worker's secret: pass --env X, or --remote for the top level. Locally, remove the key from .forge/secrets/provided.json",
    },
    {
      case: "both --env and --remote",
      argv: ["ADMIN_APPROVAL_CODE", "--env", "staging", "--remote"],
      message: "Error: --env names an environment's Worker and --remote the top level's; pass one",
    },
    {
      case: "a workspace",
      argv: ["ADMIN_APPROVAL_CODE", "--remote"],
      env: { ...EDIT_ENV, IS_SANDBOX: "1" },
      message: "Error: a deployed Worker's secret is deleted on the host or in the dashboard, never in a workspace (IS_SANDBOX=1)",
    },
    {
      case: "an environment the config does not declare",
      argv: ["ADMIN_APPROVAL_CODE", "--env", "prod"],
      message: "Error: `prod` is not an environment the wrangler config declares",
    },
    {
      case: "the local test environment, before any credential read",
      argv: ["ADMIN_APPROVAL_CODE", "--env", "test"],
      env: {},
      message:
        "Error: `test` is served only by `forge cf dev --tests` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      case: "the local dev environment, before any credential read",
      argv: ["ADMIN_APPROVAL_CODE", "--env", "dev"],
      env: {},
      message:
        "Error: `dev` is served only by `forge cf dev` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      case: "no secrets declaration",
      argv: ["ADMIN_APPROVAL_CODE", "--remote"],
      declared: false,
      message: "Error: no secrets declaration at src/app/secrets.ts beside the config, so no optional secret is declared",
    },
  ];

  it.each(cases)("refuses $case, sending nothing", async ({ argv, env, declared, message }) => {
    const { fetch, sent } = cloudflare();
    const run = await runDelete(freshApp(declared ?? true), argv, { fetch, env: env ?? EDIT_ENV });

    expect([run.exits, run.err, sent]).toEqual([[1], [message], []]);
  });
});

describe("findDeleteRefusal()", () => {
  const definitions = {
    APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
    CODE: { kind: "provided", source: "operator", schema: v.string(), optional: true },
  } as const;

  it("allows a declared optional provided secret", () => {
    expect(findDeleteRefusal("CODE", definitions, null)).toBeUndefined();
  });

  it("refuses a name only Object.prototype lends, `constructor`, as undeclared rather than as a required secret", () => {
    expect(findDeleteRefusal("constructor", definitions, null)).toBe(
      "constructor is not a secret the declaration holds; once nothing reads it, `forge cf sync --commit --prune constructor` deletes it",
    );
  });

  it("refuses a declared root's slot as key material, naming the rotate that replaces it", () => {
    expect(findDeleteRefusal("APP_KEY_B", definitions, "staging")).toBe(
      "APP_KEY_B is a slot of the key root APP_KEY, and deleting it leaves every value sealed or signed under it unreadable: `forge cf secret rotate APP_KEY` replaces it",
    );
  });
});
