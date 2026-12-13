import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSecrets } from "../../../../config/secrets";
import type { SecretDefinitions } from "../../../../config/types";
import { v } from "../../../../validation/validation";
import { createSyncAccountCommand, filterPendingRows, isRunFailing } from "../commands";
import { syncBindings } from "../engine";
import { createSecretsHandler } from "./secrets";

const AUTH = { apiToken: "tok", accountId: "acc" };
const BASE = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";
const LOCAL_VALUE = "provided-value-from-a-local-file";
const CONFIG = { name: "app", env: { dev: {}, staging: {} } };

const { definitions } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const success = (result: unknown = null) => Response.json({ success: true, errors: [], messages: [], result });
const failure = (code: number, status: number, message = `cloudflare error ${code}`) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

interface Sent {
  method: string;
  url: string;
  body: string;
}

function createFakeAccount(
  deployed: Record<string, readonly string[] | null | "unreadable">,
  write?: () => Response,
): { fetch: typeof globalThis.fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    sent.push({ method, url, body: typeof init?.body === "string" ? init.body : "" });
    if (method !== "GET") return write?.() ?? success();
    const script = /\/workers\/scripts\/([^/]+)\/secrets$/.exec(new URL(url).pathname)?.[1] ?? "";
    const names = deployed[decodeURIComponent(script)];
    if (names === "unreadable") return failure(10021, 400);
    return names === null || names === undefined ? failure(10007, 404) : success(names.map((name) => ({ name, type: "secret_text" })));
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

async function reconcile(
  dryRun: boolean,
  deployed: Record<string, readonly string[] | null | "unreadable">,
  options: {
    env?: string | null;
    write?: () => Response;
    processEnv?: Record<string, string>;
    prune?: readonly string[];
    definitions?: SecretDefinitions;
  } = {},
) {
  const { fetch, sent } = createFakeAccount(deployed, options.write);
  const handler = createSecretsHandler({
    definitions: options.definitions ?? definitions,
    env: options.env,
    processEnv: options.processEnv ?? {},
    ...(options.prune ? { prune: options.prune } : {}),
  });
  const output = await syncBindings(CONFIG, { auth: AUTH, dryRun, resources: ["secrets"] }, [handler], fetch);
  return { results: output.results, notes: output.notes.map((note) => note.message), sent };
}

const writes = (sent: readonly Sent[]) => sent.filter((s) => s.method !== "GET").map((s) => [s.method, s.url, JSON.parse(s.body || "null")]);

const SET_UP = { app: ["APP_KEY_A", "APP_KEY_B", "API_KEY"], "app-staging": ["APP_KEY_A", "OLD_KEY"] };

describe("createSecretsHandler — what each target reports", () => {
  it("sends no request without a declaration", async () => {
    const { fetch, sent } = createFakeAccount({});
    const output = await syncBindings({ name: "worker" }, { auth: AUTH, dryRun: false, resources: ["secrets"] }, [createSecretsHandler()], fetch);
    expect([sent, output.results]).toEqual([[], []]);
  });

  it("reports each environment's Worker separately, skipping dev, and writes nothing without --commit", async () => {
    const { results, notes, sent } = await reconcile(true, SET_UP);
    expect([results, notes, sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      [
        {
          resourceType: "secrets",
          remoteName: "app",
          binding: "APP_KEY",
          action: "in-sync",
          detail: "APP_KEY_A and APP_KEY_B set",
          local: true,
          remote: true,
        },
        {
          resourceType: "secrets",
          remoteName: "app",
          binding: "API_KEY",
          action: "unverified",
          detail: "Cloudflare never returns a value to compare; `forge cf secret set API_KEY --remote` replaces it",
          local: true,
          remote: true,
        },
        {
          resourceType: "secrets",
          remoteName: "app-staging",
          binding: "APP_KEY",
          action: "would-create",
          detail: "missing APP_KEY_B; --commit generates it remotely, in memory",
          local: true,
          remote: false,
        },
        {
          resourceType: "secrets",
          remoteName: "app-staging",
          binding: "API_KEY",
          action: "missing",
          detail: "run `forge cf secret set API_KEY --env staging` on the host or in the dashboard; sync never pushes it",
          local: true,
          remote: false,
        },
        {
          resourceType: "secrets",
          remoteName: "app-staging",
          binding: "OLD_KEY",
          action: "stale",
          detail: "no declaration holds it; kept: name it with --prune OLD_KEY to delete it",
          local: false,
          remote: true,
        },
      ],
      [],
      [`GET ${BASE}/app/secrets`, `GET ${BASE}/app-staging/secrets`],
    ]);
  });

  it("reports a pruned stale name as would-delete and an unpruned one as kept, naming the flag each takes, on a dry run", async () => {
    const { results, sent } = await reconcile(
      true,
      { app: ["APP_KEY_A", "APP_KEY_B", "OLD_KEY", "OTHER", "OLD_ROOT_A", "OLD_ROOT_B", "APP_KEY_RING"] },
      { env: null, prune: ["OLD_KEY", "OLD_ROOT_A"] },
    );
    expect([results.filter((row) => row.local === false).map((row) => [row.binding, row.action, row.detail, row.remote]), writes(sent)]).toEqual([
      [
        ["OLD_KEY", "would-delete", "no declaration holds it; --commit deletes it, as --prune names it", true],
        ["OTHER", "stale", "no declaration holds it; kept: name it with --prune OTHER to delete it", true],
        ["OLD_ROOT_A", "would-delete", "no declaration holds it; --commit deletes it, as --prune-key names it", true],
        ["OLD_ROOT_B", "stale", "no declaration holds it; kept: name it with --prune-key OLD_ROOT_B to delete it", true],
        ["APP_KEY_RING", "stale", "no declaration holds it; kept: name it with --prune-key APP_KEY_RING to delete it", true],
      ],
      [],
    ]);
  });

  it("notes each pruned name no reconciled Worker holds", async () => {
    const { notes } = await reconcile(true, SET_UP, { prune: ["OLD_KEY", "GONE"] });
    expect(notes).toEqual(["--prune named GONE, which no reconciled Worker holds; nothing to delete"]);
  });

  it("notes a pruned name as unmatched when the Worker it would sit on does not exist yet", async () => {
    const { notes } = await reconcile(true, { app: null }, { env: null, prune: ["GONE"] });
    expect(notes).toEqual([
      "app does not exist yet: --commit drafts a deny-all stub, workers.dev and previews off, first",
      "--prune named GONE, which no reconciled Worker holds; nothing to delete",
    ]);
  });

  it("gives no unmatched-prune note when one target's names could not be read", async () => {
    const { results, notes } = await reconcile(true, { app: ["APP_KEY_A", "APP_KEY_B"], "app-staging": "unreadable" }, { prune: ["GONE"] });
    expect([results.filter((row) => row.action === "error").map((row) => [row.remoteName, row.binding]), notes]).toEqual([
      [
        ["app-staging", "APP_KEY"],
        ["app-staging", "API_KEY"],
      ],
      [],
    ]);
  });

  it("reports a root missing both slots as would-create naming each", async () => {
    const { results } = await reconcile(true, { app: ["API_KEY"] }, { env: null });
    expect(results.find((row) => row.binding === "APP_KEY")?.detail).toBe(
      "missing APP_KEY_A and APP_KEY_B; --commit generates them remotely, in memory",
    );
  });

  it("never reports a present provided secret in-sync: Cloudflare returns no value to compare", async () => {
    const { results } = await reconcile(false, SET_UP, { env: null });
    expect(results.filter((row) => row.binding === "API_KEY").map((row) => row.action)).toEqual(["unverified"]);
  });

  it("reports an absent optional provided secret as settled, naming no step to set it", async () => {
    const { definitions: withOptional } = defineSecrets({
      ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },
    });
    const { results } = await reconcile(true, { app: [] }, { env: null, definitions: withOptional });
    expect([results.map((row) => [row.action, row.detail]), filterPendingRows(results)]).toEqual([
      [["in-sync", "optional and not set; sync never pushes it"]],
      [],
    ]);
  });

  it("narrows to the one environment --env names", async () => {
    const { results, sent } = await reconcile(true, SET_UP, { env: "staging" });
    expect([[...new Set(results.map((row) => row.remoteName))], sent.map((s) => s.url)]).toEqual([
      ["app-staging"],
      [`${BASE}/app-staging/secrets`],
    ]);
  });

  it.each(["dev", "test"])("reaches no Worker when --env names the local %s", async (env) => {
    const { results, sent } = await reconcile(false, { [`app-${env}`]: [] }, { env });
    expect([results, sent]).toEqual([[], []]);
  });

  it("reports an error row per declared secret, withholding the upstream message, when the names cannot be read", async () => {
    const failing = (async () => failure(10021, 400, "upstream-text")) as unknown as typeof globalThis.fetch;
    const output = await syncBindings(
      CONFIG,
      { auth: AUTH, dryRun: true, resources: ["secrets"] },
      [createSecretsHandler({ definitions, env: null })],
      failing,
    );
    const detail = "request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)";
    expect(output.results).toEqual([
      { resourceType: "secrets", binding: "APP_KEY", remoteName: "app", action: "error", detail },
      { resourceType: "secrets", binding: "API_KEY", remoteName: "app", action: "error", detail },
    ]);
  });
});

describe("createSecretsHandler — under --commit", () => {
  it("sends one bulk write per environment that needs one, generating missing slots and deleting the pruned stale names", async () => {
    const { results, sent } = await reconcile(
      false,
      { app: ["API_KEY"], "app-staging": ["APP_KEY_A", "APP_KEY_B", "OLD_KEY"] },
      { prune: ["OLD_KEY"] },
    );
    const [first, second] = writes(sent);
    const generated = (first?.[2] as { secrets: Record<string, { name: string; text: string; type: string }> } | undefined)?.secrets ?? {};
    expect([
      sent.map((s) => `${s.method} ${s.url}`),
      Object.entries(generated).map(([key, secret]) => [key, secret.name, secret.type, /^[0-9a-f]{64}$/.test(secret.text)]),
      second?.[2],
      results.map((row) => [row.remoteName, row.binding, row.action]),
    ]).toEqual([
      [`GET ${BASE}/app/secrets`, `PATCH ${BASE}/app/secrets-bulk`, `GET ${BASE}/app-staging/secrets`, `PATCH ${BASE}/app-staging/secrets-bulk`],
      [
        ["APP_KEY_A", "APP_KEY_A", "secret_text", true],
        ["APP_KEY_B", "APP_KEY_B", "secret_text", true],
      ],
      { secrets: { OLD_KEY: null } },
      [
        ["app", "APP_KEY", "created"],
        ["app", "API_KEY", "unverified"],
        ["app-staging", "APP_KEY", "in-sync"],
        ["app-staging", "API_KEY", "missing"],
        ["app-staging", "OLD_KEY", "deleted"],
      ],
    ]);
  });

  it("deletes nothing without --prune, keeping each stale name and sending no write", async () => {
    const { results, sent } = await reconcile(false, { app: ["APP_KEY_A", "APP_KEY_B", "OLD_KEY", "APP_KEY_RING"] }, { env: null });
    expect([writes(sent), results.filter((row) => row.local === false).map((row) => [row.binding, row.action, row.detail])]).toEqual([
      [],
      [
        ["OLD_KEY", "stale", "no declaration holds it; kept: name it with --prune OLD_KEY to delete it"],
        ["APP_KEY_RING", "stale", "no declaration holds it; kept: name it with --prune-key APP_KEY_RING to delete it"],
      ],
    ]);
  });

  it("deletes only the pruned name in one write, keeping the other stale name", async () => {
    const { results, sent } = await reconcile(false, { app: ["APP_KEY_A", "APP_KEY_B", "OLD_KEY", "OTHER"] }, { env: null, prune: ["OLD_KEY"] });
    expect([writes(sent), results.filter((row) => row.local === false).map((row) => [row.binding, row.action, row.remote])]).toEqual([
      [["PATCH", `${BASE}/app/secrets-bulk`, { secrets: { OLD_KEY: null } }]],
      [
        ["OLD_KEY", "deleted", false],
        ["OTHER", "stale", true],
      ],
    ]);
  });

  it("deletes a renamed root's two old slots when both are pruned", async () => {
    const { results, sent } = await reconcile(
      false,
      { app: ["APP_KEY_A", "APP_KEY_B", "OLD_ROOT_A", "OLD_ROOT_B"] },
      { env: null, prune: ["OLD_ROOT_A", "OLD_ROOT_B"] },
    );
    expect([writes(sent), results.filter((row) => row.local === false).map((row) => [row.binding, row.action])]).toEqual([
      [["PATCH", `${BASE}/app/secrets-bulk`, { secrets: { OLD_ROOT_A: null, OLD_ROOT_B: null } }]],
      [
        ["OLD_ROOT_A", "deleted"],
        ["OLD_ROOT_B", "deleted"],
      ],
    ]);
  });

  it("never writes a declared slot that exists, nor any provided secret, nor to a settled Worker", async () => {
    const { sent } = await reconcile(false, { app: ["APP_KEY_A", "APP_KEY_B"], "app-staging": ["APP_KEY_A", "APP_KEY_B", "API_KEY"] });
    expect(writes(sent)).toEqual([]);
  });

  it("drafts a Worker that does not exist yet before generating its slots, and says so", async () => {
    const replies = [failure(10007, 404), success(), success(), success()];
    const { results, notes, sent } = await reconcile(false, { "app-staging": null }, { env: "staging", write: () => replies.shift() ?? success() });
    expect([sent.map((s) => `${s.method} ${s.url}`), results.map((row) => [row.binding, row.action]), notes]).toEqual([
      [
        `GET ${BASE}/app-staging/secrets`,
        `PATCH ${BASE}/app-staging/secrets-bulk`,
        `PUT ${BASE}/app-staging`,
        `POST ${BASE}/app-staging/subdomain`,
        `PATCH ${BASE}/app-staging/secrets-bulk`,
      ],
      [
        ["APP_KEY", "created"],
        ["API_KEY", "missing"],
      ],
      ["drafted app-staging as a deny-all stub, workers.dev and previews off, then wrote its secrets"],
    ]);
  });

  it("says a dry run against a missing Worker would draft it first", async () => {
    const { notes } = await reconcile(true, { "app-staging": null }, { env: "staging" });
    expect(notes).toEqual(["app-staging does not exist yet: --commit drafts a deny-all stub, workers.dev and previews off, first"]);
  });

  it("marks only the pending rows failed when the write is refused, an unpruned stale name not among them", async () => {
    const { results } = await reconcile(
      false,
      { app: ["APP_KEY_A", "API_KEY", "OLD_KEY", "OTHER"] },
      { env: null, prune: ["OLD_KEY"], write: () => failure(10214, 400) },
    );
    const detail =
      "app is part-way through a gradual deployment (Cloudflare error 10214), and a secret write would deploy over the split. Nothing was written; finish it in the dashboard by sending 100% of traffic to the version that should serve, never to the latest upload by default, then run again";
    expect(results.map((row) => [row.binding, row.action, row.action === "error" ? row.detail : ""])).toEqual([
      ["APP_KEY", "error", detail],
      ["API_KEY", "unverified", ""],
      ["OLD_KEY", "error", detail],
      ["OTHER", "stale", ""],
    ]);
  });
});

const IN_WORKSPACE =
  "a deployed Worker's secrets are written on the host or in its deploy pipeline, never in a workspace (IS_SANDBOX=1); nothing was sent: run `forge cf sync --commit` there";
const SANDBOX = { IS_SANDBOX: "1" };

describe("createSecretsHandler — under --commit inside a workspace (IS_SANDBOX=1)", () => {
  it("writes to no Worker, reporting each pending row of each target as an error that fails the run", async () => {
    const { results, notes, sent } = await reconcile(
      false,
      { app: ["API_KEY"], "app-staging": ["APP_KEY_A", "APP_KEY_B", "OLD_KEY"] },
      { processEnv: SANDBOX, prune: ["OLD_KEY"] },
    );
    expect([
      sent.map((s) => `${s.method} ${s.url}`),
      results.map((row) => [row.remoteName, row.binding, row.action, row.action === "error" ? row.detail : ""]),
      notes,
      isRunFailing(results),
    ]).toEqual([
      [`GET ${BASE}/app/secrets`, `GET ${BASE}/app-staging/secrets`],
      [
        ["app", "APP_KEY", "error", IN_WORKSPACE],
        ["app", "API_KEY", "unverified", ""],
        ["app-staging", "APP_KEY", "in-sync", ""],
        ["app-staging", "API_KEY", "missing", ""],
        ["app-staging", "OLD_KEY", "error", IN_WORKSPACE],
      ],
      [],
      true,
    ]);
  });

  it("treats an unpruned stale name as nothing to write: no error row, and the run does not fail", async () => {
    const { results, sent } = await reconcile(false, { app: ["APP_KEY_A", "APP_KEY_B", "OLD_KEY"] }, { env: null, processEnv: SANDBOX });
    expect([writes(sent), results.map((row) => [row.binding, row.action]), isRunFailing(results)]).toEqual([
      [],
      [
        ["APP_KEY", "in-sync"],
        ["API_KEY", "missing"],
        ["OLD_KEY", "stale"],
      ],
      false,
    ]);
  });

  it("drafts no missing Worker and turns off no subdomain", async () => {
    const { results, notes, sent } = await reconcile(false, { "app-staging": null }, { env: "staging", processEnv: SANDBOX });
    expect([sent.map((s) => `${s.method} ${s.url}`), results.map((row) => [row.binding, row.action]), notes]).toEqual([
      [`GET ${BASE}/app-staging/secrets`],
      [
        ["APP_KEY", "error"],
        ["API_KEY", "missing"],
      ],
      [],
    ]);
  });

  it("is no exception for a named environment", async () => {
    const { results, sent } = await reconcile(false, { "app-staging": [] }, { env: "staging", processEnv: SANDBOX });
    expect([writes(sent), results.filter((row) => row.action === "error").map((row) => [row.remoteName, row.binding, row.detail])]).toEqual([
      [],
      [["app-staging", "APP_KEY", IN_WORKSPACE]],
    ]);
  });

  it("reports a settled Worker as it does outside a workspace, since nothing would be written", async () => {
    const settled = { app: ["APP_KEY_A", "APP_KEY_B"], "app-staging": ["APP_KEY_A", "APP_KEY_B", "API_KEY"] };
    const inside = await reconcile(false, settled, { processEnv: SANDBOX });
    const outside = await reconcile(false, settled);
    expect([writes(inside.sent), inside.results]).toEqual([[], outside.results]);
  });

  it("leaves the dry run's plan as it is outside a workspace", async () => {
    const inside = await reconcile(true, SET_UP, { processEnv: SANDBOX });
    const outside = await reconcile(true, SET_UP);
    expect([inside.results, inside.notes, inside.sent]).toEqual([outside.results, outside.notes, outside.sent]);
  });
});

const secretsSource = join(import.meta.dir, "../../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../../validation/validation.ts");

function appWithLocalValue(): string {
  const root = mkdtempSync(join(tmpdir(), "forge-secrets-handler-"));
  roots.push(root);
  const app = join(root, "sub");
  mkdirSync(join(app, "src", "app"), { recursive: true });
  mkdirSync(join(app, ".forge", "secrets"), { recursive: true, mode: 0o700 });
  writeFileSync(join(app, "wrangler.jsonc"), JSON.stringify({ name: "app" }));
  writeFileSync(
    join(app, "src", "app", "secrets.ts"),
    `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};
export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`,
  );
  writeFileSync(join(app, ".forge", "secrets", "provided.json"), JSON.stringify({ API_KEY: LOCAL_VALUE }), { encoding: "utf-8", mode: 0o600 });
  return app;
}

async function runSyncCommit(app: string, sandbox: string | undefined) {
  const { fetch, sent } = createFakeAccount({ app: [] });
  const names = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "IS_SANDBOX"] as const;
  const saved = { fetch: globalThis.fetch, log: console.log, exitCode: process.exitCode, env: names.map((name) => process.env[name]) };
  const printed: string[] = [];
  globalThis.fetch = fetch;
  console.log = (message: string) => printed.push(message);
  const values = ["acc", "tok", sandbox];
  names.forEach((name, i) => {
    const value = values[i];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
  process.exitCode = 0;
  const cmd = createSyncAccountCommand();
  let exitCode: typeof process.exitCode;
  try {
    await cmd.run?.([], { config: join(app, "wrangler.jsonc"), resources: ["secrets"], commit: true, json: true } as Parameters<
      NonNullable<typeof cmd.run>
    >[1]);
  } finally {
    exitCode = process.exitCode;
    globalThis.fetch = saved.fetch;
    console.log = saved.log;
    process.exitCode = saved.exitCode ?? 0;
    names.forEach((name, i) => {
      const value = saved.env[i];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
  return { sent, printed, exitCode };
}

describe("forge cf sync --commit — no secret value comes from a local file", () => {
  it("sends no provided value, even with one in provided.json beside the config it was given, and writes no secrets file", async () => {
    const app = appWithLocalValue();
    const { sent } = await runSyncCommit(app, undefined);
    expect([
      sent.filter((s) => s.url.includes(LOCAL_VALUE) || s.body.includes(LOCAL_VALUE)),
      writes(sent).map(([method, url, body]) => [method, url, Object.keys((body as { secrets: object }).secrets)]),
      readdirSync(join(app, ".forge", "secrets")),
      readdirSync(app).sort(),
    ]).toEqual([[], [["PATCH", `${BASE}/app/secrets-bulk`, ["APP_KEY_A", "APP_KEY_B"]]], ["provided.json"], [".forge", "src", "wrangler.jsonc"]]);
  });
});

describe("forge cf sync --commit — inside a workspace (IS_SANDBOX=1)", () => {
  it("sends no secrets write, reports the refusal on the pending row and exits 1", async () => {
    const { sent, printed, exitCode } = await runSyncCommit(appWithLocalValue(), "1");
    const report = JSON.parse(printed.at(-1) ?? "null") as { results: { binding: string; action: string; detail?: string }[] };
    expect([writes(sent), report.results.map((row) => [row.binding, row.action, row.action === "error" ? row.detail : ""]), exitCode]).toEqual([
      [],
      [
        ["APP_KEY", "error", IN_WORKSPACE],
        ["API_KEY", "missing", ""],
      ],
      1,
    ]);
  });
});
