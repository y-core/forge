import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineSecrets } from "../../../config/secrets";
import { v } from "../../../validation/validation";
import { CliError } from "../../cli/errors";
import { createCfClient } from "../api/client";
import { CfApiClientError } from "../api/types";
import {
  applySecretsPlan,
  describeSecretsTargetError,
  describeSecretsWriteFailure,
  loadDeclaredSecrets,
  loadRemoteSecretStatus,
  planSecrets,
  readRemoteSecretNames,
  readRemoteSecretStatus,
  resolvePruneNames,
  resolveSecretsTargets,
  writeSecrets,
} from "./remote";
import type { SecretsPlan, SecretsTarget } from "./types";

const { definitions } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});

const BASE = "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts";
const STAGING: SecretsTarget = {
  env: "staging",
  prefix: "env.staging.",
  scriptName: "app-staging",
  compatibilityDate: "2026-01-01",
  accountId: undefined,
};
const TOP: SecretsTarget = { env: null, prefix: "", scriptName: "app", compatibilityDate: undefined, accountId: undefined };

interface Sent {
  method: string;
  url: string;
  contentType: string | null;
  body: unknown;
}

type Answer = (method: string, url: string) => Response;

const success = (result: unknown = null) => Response.json({ success: true, errors: [], messages: [], result });
const failure = (code: number, status = 400, message = `cloudflare error ${code}`) =>
  Response.json({ success: false, errors: [{ code, message }], messages: [], result: null }, { status });

async function readBody(body: RequestInit["body"]): Promise<unknown> {
  if (body instanceof FormData) {
    const parts: Record<string, { type: string; filename: string | null; text: string }> = {};
    for (const [key, value] of body.entries()) {
      if (typeof value === "string") continue;
      // The media type without the charset parameter the runtime appends to a text blob.
      parts[key] = { type: value.type.split(";")[0] ?? "", filename: (value as Partial<File>).name ?? null, text: await value.text() };
    }
    return parts;
  }
  return typeof body === "string" ? JSON.parse(body) : body;
}

function createFakeCloudflare(answer: Answer = (method) => (method === "GET" ? success([]) : success())): {
  fetch: typeof globalThis.fetch;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    sent.push({ method, url, contentType: new Headers(init?.headers).get("Content-Type"), body: await readBody(init?.body) });
    return answer(method, url);
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const clientFor = (fetch: typeof globalThis.fetch) => createCfClient({ apiToken: "tok" }, fetch);

function inTurn(...replies: Response[]): Answer {
  let next = 0;
  return () => replies[next++] ?? failure(0, 500, "no reply scripted");
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

describe("resolveSecretsTargets", () => {
  const config = { name: "app", compatibility_date: "2026-01-01", env: { dev: {}, staging: {}, production: { name: "app-live" } } };

  it("addresses every environment but the local dev and test when none is named", () => {
    const targets = resolveSecretsTargets({ name: "app", env: { dev: {}, test: {}, staging: {}, production: {} } }, undefined);
    expect(targets.ok && targets.data.map((target) => [target.env, target.scriptName])).toEqual([
      [null, "app"],
      ["staging", "app-staging"],
      ["production", "app-production"],
    ]);
  });

  it.each([
    {
      env: "staging",
      expected: { env: "staging", prefix: "env.staging.", scriptName: "app-staging", compatibilityDate: "2026-01-01", accountId: undefined },
    },
    {
      env: "production",
      expected: { env: "production", prefix: "env.production.", scriptName: "app-live", compatibilityDate: "2026-01-01", accountId: undefined },
    },
    { env: null, expected: { env: null, prefix: "", scriptName: "app", compatibilityDate: "2026-01-01", accountId: undefined } },
  ])("addresses the one Worker `$env` names", ({ env, expected }) => {
    expect(resolveSecretsTargets(config, env)).toEqual({ ok: true, data: [expected] });
  });

  it("reads an environment the config states no block for under the top level's keys, with no prefix", () => {
    expect(resolveSecretsTargets({ name: "app" }, "staging")).toEqual({
      ok: true,
      data: [{ env: "staging", prefix: "", scriptName: "app-staging", compatibilityDate: undefined, accountId: undefined }],
    });
  });

  it("carries each Worker's account_id, inherited from the top level or stated by its own block", () => {
    const targets = resolveSecretsTargets(
      { name: "app", account_id: "acct-top", env: { staging: {}, production: { account_id: "acct-own" } } },
      undefined,
    );
    expect(targets.ok && targets.data.map((target) => [target.env, target.accountId])).toEqual([
      [null, "acct-top"],
      ["staging", "acct-top"],
      ["production", "acct-own"],
    ]);
  });

  it("refuses an environment the config does not declare", () => {
    expect(resolveSecretsTargets({ name: "app", env: { staging: {} } }, "nope")).toEqual({ ok: false, error: "undeclared-environment" });
  });

  it.each([
    { label: "declared", wrangler: { name: "app", env: { test: {}, production: {} } } },
    { label: "undeclared", wrangler: { name: "app", env: { production: {} } } },
    { label: "with no env table", wrangler: { name: "app" } },
  ])("refuses `test` as local, $label", ({ wrangler }) => {
    expect(resolveSecretsTargets(wrangler, "test")).toEqual({ ok: false, error: "local-environment" });
  });

  it.each([
    { label: "declared", wrangler: { name: "app", env: { dev: {}, production: {} } } },
    { label: "undeclared", wrangler: { name: "app", env: { production: {} } } },
    { label: "with no env table", wrangler: { name: "app" } },
  ])("refuses `dev` as local, $label", ({ wrangler }) => {
    expect(resolveSecretsTargets(wrangler, "dev")).toEqual({ ok: false, error: "local-environment" });
  });
});

describe("describeSecretsTargetError", () => {
  it.each([
    { env: "nope", error: "undeclared-environment" as const, expected: "`nope` is not an environment the wrangler config declares" },
    {
      env: "test",
      error: "local-environment" as const,
      expected:
        "`test` is served only by `forge cf dev --tests` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      env: "dev",
      error: "local-environment" as const,
      expected: "`dev` is served only by `forge cf dev` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
  ])("names why `$env` has no deployed Worker: $error", ({ env, error, expected }) => {
    expect(describeSecretsTargetError(env, error)).toBe(expected);
  });
});

describe("readRemoteSecretNames", () => {
  it("answers the deployed names from one GET of the Worker's secrets", async () => {
    const { fetch, sent } = createFakeCloudflare(() =>
      success([
        { name: "APP_KEY_A", type: "secret_text" },
        { name: "API_KEY", type: "secret_text" },
      ]),
    );
    expect([await readRemoteSecretNames(clientFor(fetch), "acc", "app-staging"), sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      { ok: true, data: ["APP_KEY_A", "API_KEY"] },
      [`GET ${BASE}/app-staging/secrets`],
    ]);
  });

  it("answers null when the Worker does not exist yet (10007)", async () => {
    const { fetch } = createFakeCloudflare(() => failure(10007, 404));
    expect(await readRemoteSecretNames(clientFor(fetch), "acc", "app")).toEqual({ ok: true, data: null });
  });

  it("passes any other failure through", async () => {
    const { fetch } = createFakeCloudflare(() => failure(10000, 403));
    const read = await readRemoteSecretNames(clientFor(fetch), "acc", "app");
    expect([read.ok, !read.ok && read.error.cfErrors?.map((e) => e.code)]).toEqual([false, [10000]]);
  });
});

describe("planSecrets", () => {
  it.each([
    {
      case: "a Worker that does not exist yet: both slots missing, the provided secret absent, nothing stale",
      remote: null,
      prune: undefined,
      expected: {
        workerExists: false,
        rows: [
          { kind: "root", name: "APP_KEY", missing: ["APP_KEY_A", "APP_KEY_B"] },
          { kind: "provided", name: "API_KEY", present: false, optional: false },
        ],
        generate: ["APP_KEY_A", "APP_KEY_B"],
        remove: [],
      },
    },
    {
      case: "a Worker holding one slot and an undeclared name: the name is listed stale and kept, as no prune names it",
      remote: ["APP_KEY_A", "OLD_KEY"],
      prune: undefined,
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: ["APP_KEY_B"] },
          { kind: "provided", name: "API_KEY", present: false, optional: false },
          { kind: "stale", name: "OLD_KEY" },
        ],
        generate: ["APP_KEY_B"],
        remove: [],
      },
    },
    {
      case: "two undeclared names with one pruned: only the pruned name is removed, both listed stale",
      remote: ["APP_KEY_A", "APP_KEY_B", "OLD_KEY", "OTHER"],
      prune: ["OLD_KEY"],
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: [] },
          { kind: "provided", name: "API_KEY", present: false, optional: false },
          { kind: "stale", name: "OLD_KEY" },
          { kind: "stale", name: "OTHER" },
        ],
        generate: [],
        remove: ["OLD_KEY"],
      },
    },
    {
      case: "a pruned name the Worker does not hold: nothing is removed",
      remote: ["APP_KEY_A", "APP_KEY_B", "OTHER"],
      prune: ["OLD_KEY"],
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: [] },
          { kind: "provided", name: "API_KEY", present: false, optional: false },
          { kind: "stale", name: "OTHER" },
        ],
        generate: [],
        remove: [],
      },
    },
    {
      case: "a Worker holding every declared name: nothing to generate and no declared slot removed, even when pruned",
      remote: ["APP_KEY_A", "APP_KEY_B", "API_KEY"],
      prune: ["APP_KEY_A", "API_KEY"],
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: [] },
          { kind: "provided", name: "API_KEY", present: true, optional: false },
        ],
        generate: [],
        remove: [],
      },
    },
    {
      case: "a renamed root: the old root's slots are stale and kept, the new root's missing",
      remote: ["OLD_ROOT_A", "OLD_ROOT_B", "API_KEY"],
      prune: undefined,
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: ["APP_KEY_A", "APP_KEY_B"] },
          { kind: "provided", name: "API_KEY", present: true, optional: false },
          { kind: "stale", name: "OLD_ROOT_A" },
          { kind: "stale", name: "OLD_ROOT_B" },
        ],
        generate: ["APP_KEY_A", "APP_KEY_B"],
        remove: [],
      },
    },
    {
      case: "a renamed root with both old slots pruned: both are removed",
      remote: ["OLD_ROOT_A", "OLD_ROOT_B", "API_KEY"],
      prune: ["OLD_ROOT_A", "OLD_ROOT_B"],
      expected: {
        workerExists: true,
        rows: [
          { kind: "root", name: "APP_KEY", missing: ["APP_KEY_A", "APP_KEY_B"] },
          { kind: "provided", name: "API_KEY", present: true, optional: false },
          { kind: "stale", name: "OLD_ROOT_A" },
          { kind: "stale", name: "OLD_ROOT_B" },
        ],
        generate: ["APP_KEY_A", "APP_KEY_B"],
        remove: ["OLD_ROOT_A", "OLD_ROOT_B"],
      },
    },
  ])("plans $case", ({ remote, prune, expected }) => {
    expect(planSecrets({ definitions, target: STAGING, remote, ...(prune ? { prune } : {}) })).toEqual({
      target: STAGING,
      ...expected,
    } as SecretsPlan);
  });
});

describe("planSecrets and resolvePruneNames — an optional provided secret", () => {
  const withOptional = defineSecrets({
    API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
    ADMIN_APPROVAL_CODE: { kind: "provided", optional: true, source: "the operator", schema: v.string() },
  }).definitions;

  it("plans it absent as an optional row, and deployed as declared rather than stale, even when pruned", () => {
    const absent = planSecrets({ definitions: withOptional, target: STAGING, remote: ["API_KEY"] });
    const deployed = planSecrets({
      definitions: withOptional,
      target: STAGING,
      remote: ["API_KEY", "ADMIN_APPROVAL_CODE"],
      prune: ["ADMIN_APPROVAL_CODE"],
    });
    expect([absent.rows, deployed.rows, deployed.remove]).toEqual([
      [
        { kind: "provided", name: "API_KEY", present: true, optional: false },
        { kind: "provided", name: "ADMIN_APPROVAL_CODE", present: false, optional: true },
      ],
      [
        { kind: "provided", name: "API_KEY", present: true, optional: false },
        { kind: "provided", name: "ADMIN_APPROVAL_CODE", present: true, optional: true },
      ],
      [],
    ]);
  });

  it("refuses to prune it, as it is declared", () => {
    expect(resolvePruneNames(withOptional, { prune: ["ADMIN_APPROVAL_CODE"], pruneKeys: [] })).toEqual({
      ok: false,
      error: ["ADMIN_APPROVAL_CODE is declared, and --prune deletes only a name no declaration holds"],
    });
  });
});

describe("resolvePruneNames", () => {
  it.each([
    { case: "no name at all, with no declaration", definitions: undefined, prune: [], pruneKeys: [], expected: { ok: true, data: [] } },
    { case: "a plain stale name under --prune", definitions, prune: ["OLD_KEY"], pruneKeys: [], expected: { ok: true, data: ["OLD_KEY"] } },
    {
      case: "a name given twice, deduplicated",
      definitions,
      prune: ["OLD_KEY", "OLD_KEY"],
      pruneKeys: [],
      expected: { ok: true, data: ["OLD_KEY"] },
    },
    { case: "a slot-shaped name under --prune-key", definitions, prune: [], pruneKeys: ["OLD_A"], expected: { ok: true, data: ["OLD_A"] } },
    {
      case: "a key ring under --prune-key, alongside a plain name under --prune",
      definitions,
      prune: ["OLD_KEY"],
      pruneKeys: ["APP_KEY_RING"],
      expected: { ok: true, data: ["OLD_KEY", "APP_KEY_RING"] },
    },
    {
      case: "any name with no declaration",
      definitions: undefined,
      prune: ["OLD_KEY"],
      pruneKeys: [],
      expected: { ok: false, error: ["no secrets declaration beside the config, so --prune has no declaration to judge a name against"] },
    },
    {
      case: "a declared provided name and a declared slot",
      definitions,
      prune: ["API_KEY"],
      pruneKeys: ["APP_KEY_B"],
      expected: {
        ok: false,
        error: [
          "API_KEY is declared, and --prune deletes only a name no declaration holds",
          "APP_KEY_B is declared, and --prune deletes only a name no declaration holds",
        ],
      },
    },
    {
      case: "a slot-shaped name under --prune",
      definitions,
      prune: ["OLD_ROOT_A"],
      pruneKeys: [],
      expected: {
        ok: false,
        error: [
          "OLD_ROOT_A is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key OLD_ROOT_A once nothing sealed under it remains",
        ],
      },
    },
    {
      case: "a key ring under --prune",
      definitions,
      prune: ["APP_KEY_RING"],
      pruneKeys: [],
      expected: {
        ok: false,
        error: [
          "APP_KEY_RING is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key APP_KEY_RING once nothing sealed under it remains",
        ],
      },
    },
    {
      case: "a plain name under --prune-key",
      definitions,
      prune: [],
      pruneKeys: ["OLD_TOKEN"],
      expected: { ok: false, error: ["OLD_TOKEN is not a key slot or key ring; name it with --prune"] },
    },
    {
      case: "several faults at once, each reported",
      definitions,
      prune: ["OLD_KEY", "OLD_ROOT_B"],
      pruneKeys: ["OLD_TOKEN"],
      expected: {
        ok: false,
        error: [
          "OLD_ROOT_B is key material (a key root's slot or a key ring): deleting it leaves every value sealed or signed under it unreadable. Name it with --prune-key OLD_ROOT_B once nothing sealed under it remains",
          "OLD_TOKEN is not a key slot or key ring; name it with --prune",
        ],
      },
    },
  ])("answers $case", ({ definitions: declared, prune, pruneKeys, expected }) => {
    expect(resolvePruneNames(declared, { prune, pruneKeys })).toEqual(expected);
  });
});

describe("writeSecrets", () => {
  it("sends one merge-patch PATCH holding every entry, a null deleting a name", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const written = await writeSecrets(clientFor(fetch), "acc", STAGING, { APP_KEY_B: "generated-b", OLD_KEY: null });
    expect([written, sent]).toEqual([
      { ok: true, data: { drafted: false } },
      [
        {
          method: "PATCH",
          url: `${BASE}/app-staging/secrets-bulk`,
          contentType: "application/merge-patch+json",
          body: { secrets: { APP_KEY_B: { name: "APP_KEY_B", text: "generated-b", type: "secret_text" }, OLD_KEY: null } },
        },
      ],
    ]);
  });

  it("sends 100 entries, the most one bulk write takes, in one request", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const secrets = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`S${index}`, null]));
    expect([await writeSecrets(clientFor(fetch), "acc", TOP, secrets), sent.length]).toEqual([{ ok: true, data: { drafted: false } }, 1]);
  });

  it("refuses more than 100 entries before any request", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const secrets = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`S${index}`, null]));
    expect([await writeSecrets(clientFor(fetch), "acc", TOP, secrets), sent]).toEqual([
      { ok: false, error: { kind: "over-limit", count: 101 } },
      [],
    ]);
  });

  it("drafts a missing Worker as a deny-all stub with workers.dev and previews off, then writes once more (10007)", async () => {
    const { fetch, sent } = createFakeCloudflare(inTurn(failure(10007, 404), success(), success(), success()));
    const written = await writeSecrets(clientFor(fetch), "acc", STAGING, { APP_KEY_A: "generated-a" });
    const patch = {
      method: "PATCH",
      url: `${BASE}/app-staging/secrets-bulk`,
      contentType: "application/merge-patch+json",
      body: { secrets: { APP_KEY_A: { name: "APP_KEY_A", text: "generated-a", type: "secret_text" } } },
    };
    expect([written, sent]).toEqual([
      { ok: true, data: { drafted: true } },
      [
        patch,
        {
          method: "PUT",
          url: `${BASE}/app-staging`,
          contentType: null,
          body: {
            metadata: {
              type: "application/json",
              filename: null,
              text: JSON.stringify({ main_module: "stub.js", compatibility_date: "2026-01-01" }),
            },
            "stub.js": {
              type: "application/javascript+module",
              filename: "stub.js",
              text: "export default { fetch() { return new Response(null, { status: 404 }); } };",
            },
          },
        },
        {
          method: "POST",
          url: `${BASE}/app-staging/subdomain`,
          contentType: "application/json",
          body: { enabled: false, previews_enabled: false },
        },
        patch,
      ],
    ]);
  });

  it("drafts a stub that answers every request 404 with no body", async () => {
    const { fetch, sent } = createFakeCloudflare(inTurn(failure(10007, 404), success(), success(), success()));
    await writeSecrets(clientFor(fetch), "acc", TOP, { APP_KEY_A: "generated-a" });
    const parts = sent[1]?.body as Record<string, { text: string }>;
    const module = join(tempDir("forge-stub-"), "stub.js");
    writeFileSync(module, parts["stub.js"]?.text ?? "");
    const stub = ((await import(module)) as { default: { fetch(request: Request): Response } }).default;
    const answers = await Promise.all(
      [new Request("https://app.example/"), new Request("https://app.example/admin", { method: "POST" })].map(async (request) => {
        const response = stub.fetch(request);
        return [response.status, response.body, await response.text()];
      }),
    );
    expect(answers).toEqual([
      [404, null, ""],
      [404, null, ""],
    ]);
  });

  it.each([
    { step: "draft", replies: [failure(10007, 404), failure(10000, 403)], sentMethods: ["PATCH", "PUT"] },
    { step: "subdomain", replies: [failure(10007, 404), success(), failure(10000, 403)], sentMethods: ["PATCH", "PUT", "POST"] },
  ])("stops at a failed $step step without writing the secrets", async ({ step, replies, sentMethods }) => {
    const { fetch, sent } = createFakeCloudflare(inTurn(...replies));
    const written = await writeSecrets(clientFor(fetch), "acc", TOP, { APP_KEY_A: "generated-a" });
    expect([
      written.ok,
      !written.ok && written.error.kind,
      !written.ok && "step" in written.error && written.error.step,
      sent.map((s) => s.method),
    ]).toEqual([false, "api", step, sentMethods]);
  });

  it.each([{ code: 10214 }, { code: 10215 }])("reports a version not fully deployed ($code)", async ({ code }) => {
    const { fetch, sent } = createFakeCloudflare(() => failure(code));
    expect([await writeSecrets(clientFor(fetch), "acc", TOP, { OLD_KEY: null }), sent.length]).toEqual([
      { ok: false, error: { kind: "version-not-deployed", code } },
      1,
    ]);
  });

  it("reports a version not fully deployed found on the retry after a draft", async () => {
    const { fetch } = createFakeCloudflare(inTurn(failure(10007, 404), success(), success(), failure(10215)));
    expect(await writeSecrets(clientFor(fetch), "acc", TOP, { OLD_KEY: null })).toEqual({
      ok: false,
      error: { kind: "version-not-deployed", code: 10215 },
    });
  });

  it("reports any other write failure as an api failure of the write step, without drafting", async () => {
    const { fetch, sent } = createFakeCloudflare(() => failure(10000, 403));
    const written = await writeSecrets(clientFor(fetch), "acc", TOP, { OLD_KEY: null });
    expect([!written.ok && written.error.kind, !written.ok && "step" in written.error && written.error.step, sent.length]).toEqual([
      "api",
      "write",
      1,
    ]);
  });
});

describe("writeSecrets without drafting", () => {
  it("answers a missing Worker (10007) as a failed write, sending no upload and no route", async () => {
    const { fetch, sent } = createFakeCloudflare(inTurn(failure(10007, 404)));
    const written = await writeSecrets(clientFor(fetch), "acc", STAGING, { APP_KEY_B: "generated-b" }, { draft: false });
    expect([
      written.ok ? null : { kind: written.error.kind, step: "step" in written.error ? written.error.step : null },
      sent.map((s) => `${s.method} ${s.url}`),
    ]).toEqual([{ kind: "api", step: "write" }, [`PATCH ${BASE}/app-staging/secrets-bulk`]]);
  });

  it("writes in one call to a Worker that exists", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const written = await writeSecrets(clientFor(fetch), "acc", STAGING, { APP_KEY_B: "generated-b" }, { draft: false });
    expect([written, sent.length]).toEqual([{ ok: true, data: { drafted: false } }, 1]);
  });
});

describe("applySecretsPlan", () => {
  const plan = (remote: readonly string[] | null, prune?: readonly string[]) =>
    planSecrets({ definitions, target: STAGING, remote, ...(prune ? { prune } : {}) });

  it("sends nothing when no slot is missing and nothing is stale", async () => {
    const { fetch, sent } = createFakeCloudflare();
    expect([await applySecretsPlan(clientFor(fetch), "acc", plan(["APP_KEY_A", "APP_KEY_B", "API_KEY"])), sent]).toEqual([
      { ok: true, data: { drafted: false, generated: [], removed: [] } },
      [],
    ]);
  });

  it("sends nothing when every slot is set and the stale names are not pruned", async () => {
    const { fetch, sent } = createFakeCloudflare();
    expect([await applySecretsPlan(clientFor(fetch), "acc", plan(["APP_KEY_A", "APP_KEY_B", "OLD_KEY", "APP_KEY_RING"])), sent]).toEqual([
      { ok: true, data: { drafted: false, generated: [], removed: [] } },
      [],
    ]);
  });

  it("generates each missing slot and deletes each pruned stale name in one write, leaving declared slots, the provided secret and an unpruned stale name out", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const values = ["generated-one", "generated-two"];
    const applied = await applySecretsPlan(
      clientFor(fetch),
      "acc",
      plan(["APP_KEY_A", "API_KEY", "OLD_KEY", "OTHER"], ["OLD_KEY"]),
      () => values.shift() ?? "",
    );
    expect([applied, sent.map((s) => [s.method, s.body])]).toEqual([
      { ok: true, data: { drafted: false, generated: ["APP_KEY_B"], removed: ["OLD_KEY"] } },
      [["PATCH", { secrets: { APP_KEY_B: { name: "APP_KEY_B", text: "generated-one", type: "secret_text" }, OLD_KEY: null } }]],
    ]);
  });

  it("generates each slot as 32 CSPRNG bytes in hex by default, a fresh value per slot", async () => {
    const { fetch, sent } = createFakeCloudflare();
    await applySecretsPlan(clientFor(fetch), "acc", plan([]));
    const secrets = (sent[0]?.body as { secrets: Record<string, { text: string }> } | undefined)?.secrets ?? {};
    const texts = Object.values(secrets).map((secret) => secret.text);
    expect([Object.keys(secrets), texts.every((text) => /^[0-9a-f]{64}$/.test(text)), new Set(texts).size]).toEqual([
      ["APP_KEY_A", "APP_KEY_B"],
      true,
      2,
    ]);
  });

  it("drafts a Worker that does not exist yet before generating its slots", async () => {
    const { fetch, sent } = createFakeCloudflare(inTurn(failure(10007, 404), success(), success(), success()));
    const applied = await applySecretsPlan(clientFor(fetch), "acc", plan(null), () => "generated");
    expect([applied, sent.map((s) => s.method)]).toEqual([
      { ok: true, data: { drafted: true, generated: ["APP_KEY_A", "APP_KEY_B"], removed: [] } },
      ["PATCH", "PUT", "POST", "PATCH"],
    ]);
  });
});

describe("describeSecretsWriteFailure", () => {
  const LEAKED = "value-the-upstream-echoed";

  it.each([
    {
      failure: { kind: "over-limit", count: 101 } as const,
      expected: "101 secrets in one write is over the 100 Cloudflare takes at once; nothing was sent",
    },
    {
      failure: { kind: "version-not-deployed", code: 10214 } as const,
      expected:
        "app is part-way through a gradual deployment (Cloudflare error 10214), and a secret write would deploy over the split. Nothing was written; finish it in the dashboard by sending 100% of traffic to the version that should serve, never to the latest upload by default, then run again",
    },
    {
      failure: { kind: "version-not-deployed", code: 10215 } as const,
      expected:
        "app's latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again",
    },
    {
      failure: {
        kind: "api",
        step: "write",
        error: new CfApiClientError("api", `rejected ${LEAKED}`, { statusCode: 400, cfErrors: [{ code: 10021, message: `rejected ${LEAKED}` }] }),
      } as const,
      expected: "writing the secrets failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
    },
    {
      failure: { kind: "api", step: "draft", error: new CfApiClientError("network", `socket closed ${LEAKED}`) } as const,
      expected: "drafting the deny-all stub Worker failed: network error",
    },
    {
      failure: {
        kind: "api",
        step: "subdomain",
        error: new CfApiClientError("api", `denied ${LEAKED}`, { statusCode: 500, cfErrors: [{ code: 10013, message: `denied ${LEAKED}` }] }),
      } as const,
      expected:
        "turning off the stub's workers.dev route and preview URLs failed: request failed — Cloudflare error 10013 — HTTP 500 (message withheld: it can echo the request body)",
    },
  ])("describes $failure.kind without the upstream message", ({ failure: writeFailure, expected }) => {
    expect(describeSecretsWriteFailure(writeFailure, { scriptName: "app", env: null })).toBe(expected);
  });
  it("names the Workers Builds deploy, never a local command, for 10215 on an environment's Worker", () => {
    expect(describeSecretsWriteFailure({ kind: "version-not-deployed", code: 10215 }, { scriptName: "app-staging", env: "staging" })).toBe(
      "app-staging's latest uploaded version is not the one deployed (Cloudflare error 10215): it may be a preview build's upload, and promoting the latest upload would put it in production. Nothing was written; deploy the production commit: push the commit to the branch its Workers Builds connection deploys, or retry that build in the dashboard, then run again",
    );
  });
});

const secretsSource = join(import.meta.dir, "../../../config/secrets.ts");
const validationSource = join(import.meta.dir, "../../../validation/validation.ts");
const DECLARATION = `import { defineSecrets } from ${JSON.stringify(secretsSource)};
import { v } from ${JSON.stringify(validationSource)};

export const secrets = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "at-rest" }] },
  API_KEY: { kind: "provided", source: "the provider's dashboard", schema: v.string() },
});
`;

const CONFIG = { name: "app", env: { staging: {} } };
const READ_CREDENTIALS = { CLOUDFLARE_ACCOUNT_ID: "acc", CLOUDFLARE_API_TOKEN: "read-only-token" };

describe("loadRemoteSecretStatus", () => {
  function app(declared: boolean): string {
    const dir = tempDir("forge-remote-status-");
    writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify(CONFIG));
    if (declared) {
      mkdirSync(join(dir, "src", "app"), { recursive: true });
      writeFileSync(join(dir, "src", "app", "secrets.ts"), DECLARATION);
    }
    return join(dir, "wrangler.jsonc");
  }

  it("answers undefined, asking Cloudflare nothing, when no declaration sits beside the config", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const report = await loadRemoteSecretStatus({ configPath: app(false), config: CONFIG, env: "staging", fetch, credentials: READ_CREDENTIALS });
    expect([report, sent]).toEqual([undefined, []]);
  });

  it("reads the Worker's names with one GET and nothing else, so a Workers Scripts Read token suffices", async () => {
    const { fetch, sent } = createFakeCloudflare(() => success([{ name: "APP_KEY_A", type: "secret_text" }]));
    const report = await loadRemoteSecretStatus({ configPath: app(true), config: CONFIG, env: "staging", fetch, credentials: READ_CREDENTIALS });
    expect([report?.target, report?.rows.map((row) => [row.name, row.state]), sent.map((s) => `${s.method} ${s.url}`)]).toEqual([
      { kind: "remote", env: "staging", scriptName: "app-staging", workerExists: true },
      [
        ["APP_KEY_A", "ok"],
        ["APP_KEY_B", "missing"],
        ["API_KEY", "missing"],
        ["secrets", "drift"],
        ["APP_KEY_ACTIVE", "drift"],
      ],
      [`GET ${BASE}/app-staging/secrets`],
    ]);
  });

  it("refuses unset credentials naming the Workers Scripts Read scope, before any request", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const load = loadRemoteSecretStatus({ configPath: app(true), config: CONFIG, env: "staging", fetch, credentials: {} });
    await expect(load).rejects.toThrow("CLOUDFLARE_API_TOKEN is not set. Export it; the token needs Account → Workers Scripts → Read.");
    expect(sent).toEqual([]);
  });

  it("addresses the config's account_id even when CLOUDFLARE_ACCOUNT_ID names another", async () => {
    const config = { name: "app", account_id: "acct-config", env: { staging: {} } };
    const { fetch, sent } = createFakeCloudflare(() => success([]));
    await loadRemoteSecretStatus({ configPath: app(true), config, env: "staging", fetch, credentials: READ_CREDENTIALS });
    expect(sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      "GET https://api.cloudflare.com/client/v4/accounts/acct-config/workers/scripts/app-staging/secrets",
    ]);
  });

  it("refuses an environment the config does not declare, before any request", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const load = loadRemoteSecretStatus({ configPath: app(true), config: CONFIG, env: "nope", fetch, credentials: READ_CREDENTIALS });
    await expect(load).rejects.toThrow("`nope` is not an environment the wrangler config declares");
    expect(sent).toEqual([]);
  });

  it("refuses a failed read as external, withholding the upstream message", async () => {
    const { fetch } = createFakeCloudflare(() => failure(10021, 400, "upstream-text-that-could-echo"));
    const load = loadRemoteSecretStatus({ configPath: app(true), config: CONFIG, env: "staging", fetch, credentials: READ_CREDENTIALS });
    const error = await load.catch((caught: unknown) => caught);
    expect([error instanceof CliError && error.kind, (error as Error).message]).toEqual([
      "external",
      "reading the secret names of app-staging failed: request failed — Cloudflare error 10021 — HTTP 400 (message withheld: it can echo the request body)",
    ]);
  });
});

describe("readRemoteSecretStatus", () => {
  const sentLines = (sent: Sent[]) => sent.map((s) => `${s.method} ${s.url}`);

  it("reads the Worker the config's environment names", async () => {
    const { fetch, sent } = createFakeCloudflare(() => success([]));
    const report = await readRemoteSecretStatus({ definitions, config: CONFIG, env: "staging", fetch, credentials: READ_CREDENTIALS });
    expect([report.target, sentLines(sent)]).toEqual([
      { kind: "remote", env: "staging", scriptName: "app-staging", workerExists: true },
      [`GET ${BASE}/app-staging/secrets`],
    ]);
  });

  it("addresses the config's account_id", async () => {
    const config = { name: "app", account_id: "acct-config", env: { staging: {} } };
    const { fetch, sent } = createFakeCloudflare(() => success([]));
    await readRemoteSecretStatus({ definitions, config, env: "staging", fetch, credentials: READ_CREDENTIALS });
    expect(sentLines(sent)).toEqual(["GET https://api.cloudflare.com/client/v4/accounts/acct-config/workers/scripts/app-staging/secrets"]);
  });

  it("refuses an environment the config does not declare, before any request", async () => {
    const { fetch, sent } = createFakeCloudflare();
    const read = readRemoteSecretStatus({ definitions, config: CONFIG, env: "nope", fetch, credentials: READ_CREDENTIALS });
    await expect(read).rejects.toThrow("`nope` is not an environment the wrangler config declares");
    expect(sent).toEqual([]);
  });

  it.each([
    {
      env: "test",
      message:
        "`test` is served only by `forge cf dev --tests` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
    {
      env: "dev",
      message: "`dev` is served only by `forge cf dev` and never deployed; name a deployed environment with --env, or drop it for the top level",
    },
  ])("refuses `$env`, which only forge cf dev serves, before any request", async ({ env, message }) => {
    const { fetch, sent } = createFakeCloudflare();
    const config = { name: "app", env: { dev: {}, test: {}, staging: {} } };
    const error = await readRemoteSecretStatus({ definitions, config, env, fetch, credentials: READ_CREDENTIALS }).catch(
      (caught: unknown) => caught,
    );
    expect([error instanceof CliError && error.kind, (error as Error).message, sent]).toEqual(["invalid-args", message, []]);
  });
});

describe("loadDeclaredSecrets", () => {
  function app(module?: string): string {
    const dir = tempDir("forge-declared-secrets-");
    writeFileSync(join(dir, "wrangler.jsonc"), JSON.stringify(CONFIG));
    if (module !== undefined) {
      mkdirSync(join(dir, module, ".."), { recursive: true });
      writeFileSync(join(dir, module), DECLARATION);
    }
    return join(dir, "wrangler.jsonc");
  }

  it("answers undefined when the default module is absent", async () => {
    expect(await loadDeclaredSecrets(app(), undefined)).toBeUndefined();
  });

  it("refuses a named module that does not exist as invalid arguments", async () => {
    const error = await loadDeclaredSecrets(app(), "src/missing.ts").catch((caught: unknown) => caught);
    expect([error instanceof CliError && error.kind, (error as Error).message]).toEqual([
      "invalid-args",
      "No secrets declaration at `src/missing.ts` — --secrets names a module that does not exist.",
    ]);
  });

  it("loads the definitions of the module it names", async () => {
    const loaded = await loadDeclaredSecrets(app("src/secrets.ts"), "src/secrets.ts");
    expect(Object.keys(loaded ?? {})).toEqual(["APP_KEY", "API_KEY"]);
  });
});
