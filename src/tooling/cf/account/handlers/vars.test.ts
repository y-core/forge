import { describe, expect, it } from "bun:test";

import type { WranglerConfig } from "../../types";
import type { HandlerContext } from "./types";
import { createVarsHandler } from "./vars";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

function ok(result: unknown): Response {
  return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }));
}

function cfError(code: number, message: string, status: number): Response {
  return new Response(JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null }), { status });
}

function makeFetch(remoteBindings: unknown[]): typeof globalThis.fetch {
  return async () => ok({ bindings: remoteBindings });
}

const handler = createVarsHandler();

describe("varsHandler.extract()", () => {
  it("returns empty when no vars", () => {
    expect(handler.extract({ name: "t" } as WranglerConfig)).toEqual([]);
  });

  it("keeps a non-string var's value as written", () => {
    const config: WranglerConfig = { name: "t", vars: { PORT: 8080, FLAGS: { beta: true } } };
    expect(handler.extract(config)).toEqual([
      { name: "PORT", value: 8080 },
      { name: "FLAGS", value: { beta: true } },
    ]);
  });

  it("converts vars object to entries", () => {
    const config: WranglerConfig = { name: "t", vars: { EMAIL: "x@y.com", DEBUG: "true" } };
    const entries = handler.extract(config);
    expect(entries).toHaveLength(2);
    expect(entries.find((e) => e.name === "EMAIL")?.value).toBe("x@y.com");
  });
});

describe("varsHandler.reconcile() — worker script", () => {
  it("reports in-sync when the value matches remotely", async () => {
    const fetchFn = makeFetch([{ type: "plain_text", name: "EMAIL", text: "x@y.com" }]);
    const res = await handler.reconcile([{ name: "EMAIL", value: "x@y.com" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.detail).toBe("");
  });

  it("reports a var absent remotely as pending the next deploy", async () => {
    const res = await handler.reconcile([{ name: "NEW_VAR", value: "val" }], makeCtx({ fetch: makeFetch([]) }));
    expect(res.results[0]?.action).toBe("deploy-pushes");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
  });

  it("reports drift with both values, and leaves the push to the deploy", async () => {
    const fetchFn = makeFetch([{ type: "plain_text", name: "BASE_URL", text: "https://old.test" }]);
    const res = await handler.reconcile([{ name: "BASE_URL", value: "https://new.test" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("drift");
    expect(res.results[0]?.detail).toBe('"https://old.test" → "https://new.test"');
  });

  it("reads a non-string var from its json binding, whatever the key order", async () => {
    const fetchFn = makeFetch([
      { type: "json", name: "PORT", json: 8080 },
      { type: "json", name: "LIMITS", json: { burst: 2, rate: 1 } },
    ]);
    const entries = [
      { name: "PORT", value: 8080 },
      { name: "LIMITS", value: { rate: 1, burst: 2 } },
    ];
    const res = await handler.reconcile(entries, makeCtx({ fetch: fetchFn }));
    expect(res.results.map((r) => [r.binding, r.action, r.detail])).toEqual([
      ["PORT", "in-sync", ""],
      ["LIMITS", "in-sync", ""],
    ]);
  });

  it("reports a json binding whose value differs as drift, and a string var that became a number", async () => {
    const fetchFn = makeFetch([
      { type: "json", name: "DEBUG", json: false },
      { type: "plain_text", name: "PORT", text: "8080" },
    ]);
    const entries = [
      { name: "DEBUG", value: true },
      { name: "PORT", value: 8080 },
    ];
    const res = await handler.reconcile(entries, makeCtx({ fetch: fetchFn }));
    expect(res.results.map((r) => [r.binding, r.action, r.detail])).toEqual([
      ["DEBUG", "drift", "false → true"],
      ["PORT", "drift", '"8080" → 8080'],
    ]);
  });

  it("abbreviates a value too long for a table cell", async () => {
    const long = "x".repeat(60);
    const fetchFn = makeFetch([{ type: "plain_text", name: "BLOB", text: "old" }]);
    const res = await handler.reconcile([{ name: "BLOB", value: long }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.detail).toContain(`${"x".repeat(40)}…`);
    expect(res.results[0]?.detail).not.toContain("x".repeat(41));
  });

  it("issues no write at all, with or without --commit", async () => {
    const methods: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (_url, init) => {
      methods.push((init?.method ?? "GET").toUpperCase());
      return ok({ bindings: [{ type: "plain_text", name: "DRIFTED", text: "old" }] });
    };

    const entries = [
      { name: "DRIFTED", value: "new" },
      { name: "ABSENT", value: "v" },
    ];
    await handler.reconcile(entries, makeCtx({ fetch: fetchFn, dryRun: false }));
    await handler.reconcile(entries, makeCtx({ fetch: fetchFn, dryRun: true }));

    expect(methods).toEqual(["GET", "GET"]);
  });
});

describe("varsHandler.reconcile() — a malformed settings read", () => {
  it("reports a binding with no name as an error naming the settings read", async () => {
    const res = await handler.reconcile([{ name: "V", value: "v" }], makeCtx({ fetch: makeFetch([{ type: "plain_text", text: "v" }]) }));
    expect([res.results[0]?.action, res.results[0]?.detail]).toEqual([
      "error",
      'worker script · GET /accounts/{account_id}/workers/scripts/{script_name}/settings: unexpected response shape at bindings.0.name (expected "name")',
    ]);
  });
});

describe("varsHandler.reconcile() — a missing target is not an auth failure", () => {
  const entries = [{ name: "V", value: "v" }];

  it("reports a missing worker script as unavailable, naming it", async () => {
    const notFound: typeof globalThis.fetch = async () => cfError(7003, "Could not route", 404);
    const res = await handler.reconcile(entries, makeCtx({ fetch: notFound }));
    expect(res.results[0]?.action).toBe("unavailable");
    expect(res.results[0]?.detail).toBe("worker script · worker script not found: worker");
  });

  it("reports a rejected token as an error", async () => {
    const badAuth: typeof globalThis.fetch = async () => cfError(9106, "Authentication failed", 400);
    const res = await handler.reconcile(entries, makeCtx({ fetch: badAuth }));
    expect(res.results[0]?.action).toBe("error");
    expect(res.results[0]?.detail).toBe(
      'worker script · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers Scripts" (Read to report, Edit to change) · code 9106',
    );
  });

  it("distinguishes the two in action, not merely in prose", async () => {
    const notFound: typeof globalThis.fetch = async () => cfError(7003, "Could not route", 404);
    const badAuth: typeof globalThis.fetch = async () => cfError(9106, "Authentication failed", 400);

    const missing = await handler.reconcile(entries, makeCtx({ fetch: notFound }));
    const auth = await handler.reconcile(entries, makeCtx({ fetch: badAuth }));
    expect(missing.results[0]?.action).not.toBe(auth.results[0]?.action);
  });
});

describe("varsHandler — a plain-text var only the remote knows about", () => {
  it("is reported, because the next deploy silently removes it", async () => {
    const fetchFn = makeFetch([
      { type: "plain_text", name: "DECLARED", text: "v" },
      { type: "plain_text", name: "LEGACY_FLAG", text: "on" },
    ]);
    const res = await handler.reconcile([{ name: "DECLARED", value: "v" }], makeCtx({ fetch: fetchFn }));

    const orphan = res.results.find((r) => r.binding === "LEGACY_FLAG");
    expect(orphan?.action).toBe("remote-only");
    expect([orphan?.local, orphan?.remote]).toEqual([false, true]);
    expect(orphan?.detail).toBe("not declared in wrangler.jsonc — the next deploy removes it");
  });

  it("is found even when the config declares no vars at all", async () => {
    expect(handler.reportsEmpty).toBe(true);
    const res = await handler.reconcile([], makeCtx({ fetch: makeFetch([{ type: "plain_text", name: "LEGACY_FLAG", text: "on" }]) }));
    expect(res.results.map((r) => r.binding)).toEqual(["LEGACY_FLAG"]);
  });

  it("does not mistake a remote secret for an orphaned var", async () => {
    const fetchFn = makeFetch([{ type: "secret_text", name: "A_SECRET" }]);
    const res = await handler.reconcile([], makeCtx({ fetch: fetchFn }));
    expect(res.results).toEqual([]);
  });
});
