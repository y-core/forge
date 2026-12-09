import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resourceTypes } from "../../types";
import type { WranglerConfig } from "../../types";
import { buildHandlers } from "./registry";
import type { ResourceHandler } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("buildHandlers()", () => {
  const handlers = buildHandlers({ configPath: "wrangler.jsonc" });
  const types = handlers.map((handler) => handler.type);

  it("serves every resource type with a handler of that type, in RESOURCE_TYPES order", () => {
    expect(types).toEqual([...resourceTypes]);
  });

  it("checks the Workers Builds deploy commands right after it sets the Workers Builds variables", () => {
    expect(types.indexOf("build_commands")).toBe(types.indexOf("build_vars") + 1);
  });

  it("builds a D1 handler that sends no POST on --commit for a database the account already holds", async () => {
    const sent: string[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ uuid: "db-1", name: "app-db" }] }));
    };
    const d1 = buildHandlers({ configPath: "wrangler.jsonc" }).find((h) => h.type === "d1_databases") as ResourceHandler<unknown>;

    await d1.reconcile([{ binding: "DB", database_id: "db-1" }], {
      auth: { apiToken: "tok", accountId: "acc" },
      scriptName: "worker",
      prefix: "",
      dryRun: false,
      fetch,
    });

    expect(sent).toEqual(["GET /client/v4/accounts/acc/d1/database"]);
  });

  it("threads configPath into the build variables handler's package.json lookup", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-registry-build-"));
    roots.push(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ packageManager: "bun@0.0.1" }), "utf-8");

    const build = buildHandlers({ configPath: join(dir, "wrangler.jsonc") }).find((h) => h.type === "build_vars");
    expect(build?.extract({ name: "t" })).toEqual([{ kind: "exact", version: "0.0.1" }]);
  });
});

describe("registry-wide invariant: no `in-sync` without a query", () => {
  const AUTH = { apiToken: "tok", accountId: "acc" };

  const CONFIG: WranglerConfig = {
    name: "proj",
    main: "src/index.ts",
    vars: { A_VAR: "v" },
    kv_namespaces: [{ binding: "KV" }],
    d1_databases: [{ binding: "D1" }],
    r2_buckets: [{ binding: "R2" }],
    queues: { producers: [{ binding: "Q" }] },
    ratelimits: [{ name: "LIMITER", namespace_id: "1001", simple: { limit: 60, period: 60 } }],
    durable_objects: { bindings: [{ name: "DO", class_name: "C" }] },
    hyperdrive: [{ binding: "HD", id: "hd" }],
    vectorize: [{ binding: "VEC", index_name: "i" }],
    ai: { binding: "AI" },
    browser: { binding: "BROWSER" },
    analytics_engine_datasets: [{ binding: "AE" }],
    services: [{ binding: "SVC", service: "other" }],
    send_email: [{ name: "EMAIL" }],
    dispatch_namespaces: [{ binding: "DISPATCH", namespace: "ns" }],
    mtls_certificates: [{ binding: "MTLS", certificate_id: "c" }],
    workflows: [{ binding: "WF", name: "wf", class_name: "C" }],
    pipelines: [{ binding: "PIPE", pipeline: "p" }],
  };

  it("reports no binding in-sync when every query the handler sends fails", async () => {
    const inSync: string[] = [];
    const failingFetch: typeof globalThis.fetch = async () =>
      Response.json({ success: false, errors: [{ code: 10000, message: "unavailable" }], messages: [], result: null }, { status: 400 });

    for (const handler of buildHandlers({ configPath: "wrangler.jsonc" })) {
      const entries = handler.extract(CONFIG);
      if (entries.length === 0 && !handler.reportsEmpty) continue;
      const { results } = await (handler as ResourceHandler<unknown>).reconcile(entries, {
        auth: AUTH,
        scriptName: "proj",
        prefix: "",
        dryRun: true,
        fetch: failingFetch,
      });
      inSync.push(...results.filter((row) => row.action === "in-sync").map((row) => `${handler.type}/${row.binding}`));
    }

    expect(inSync).toEqual([]);
  });
});
