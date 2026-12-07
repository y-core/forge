import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RESOURCE_TYPES } from "../../types";
import type { ResourceType, WranglerConfig } from "../../types";
import { UNVERIFIED_DETAIL } from "./declarative";
import { buildHandlers, defaultHandlers, findHandler } from "./registry";
import type { ResourceHandler } from "./types";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("defaultHandlers", () => {
  it("serves every resource type with a handler of that type, in RESOURCE_TYPES order", () => {
    expect(defaultHandlers.map((handler) => handler.type)).toEqual([...RESOURCE_TYPES]);
  });

  it("contains at least one handler per resource-creating type", () => {
    const types = defaultHandlers.map((h) => h.type);
    const requiredTypes: ResourceType[] = [
      "kv_namespaces",
      "d1_databases",
      "r2_buckets",
      "queues",
      "vars",
      "secrets",
      "build_vars",
      "build_commands",
    ];
    for (const t of requiredTypes) {
      expect(types).toContain(t);
    }
  });

  it("checks the Workers Builds deploy commands right after it sets the Workers Builds variables", () => {
    const types = defaultHandlers.map((h) => h.type);
    expect(types.indexOf("build_commands")).toBe(types.indexOf("build_vars") + 1);
  });

  it("contains declarative handlers", () => {
    const types = defaultHandlers.map((h) => h.type);
    const declarativeTypes: ResourceType[] = ["ratelimits", "durable_objects", "hyperdrive", "vectorize", "ai"];
    for (const t of declarativeTypes) {
      expect(types).toContain(t);
    }
  });

  it("has no duplicate types", () => {
    const types = defaultHandlers.map((h) => h.type);
    expect(new Set(types).size).toBe(types.length);
  });
});

describe("findHandler()", () => {
  it("finds kv handler", () => {
    const h = findHandler("kv_namespaces");
    expect(h?.type).toBe("kv_namespaces");
  });

  it("returns undefined for unknown type", () => {
    expect(findHandler("unknown_type" as ResourceType)).toBeUndefined();
  });
});

describe("buildHandlers()", () => {
  it("builds the same set as defaultHandlers", () => {
    const built = buildHandlers({ configPath: "wrangler.jsonc" });
    expect(built.map((h) => h.type)).toEqual(defaultHandlers.map((h) => h.type));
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

  // A config declaring one binding of every type the registry handles, so that each
  // handler has something to report on.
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

  it("every `in-sync` row was earned by a query", async () => {
    const failures: string[] = [];

    for (const handler of defaultHandlers) {
      let calls = 0;
      const countingFetch: typeof globalThis.fetch = async () => {
        calls++;
        // An empty-but-successful envelope: no handler finds its resource, so any
        // `exists` here cannot have come from a match.
        return new Response(
          JSON.stringify({
            success: true,
            errors: [],
            messages: [],
            result: [],
            result_info: { page: 1, per_page: 100, count: 0, total_count: 0 },
          }),
        );
      };

      const entries = handler.extract(CONFIG);
      if (entries.length === 0 && !handler.reportsEmpty) continue;

      const { results } = await (handler as ResourceHandler<unknown>).reconcile(entries, {
        auth: AUTH,
        scriptName: "proj",
        prefix: "",
        dryRun: true,
        fetch: countingFetch,
      });

      for (const row of results) {
        if (row.action !== "in-sync") continue;
        if (calls > 0) continue; // it looked; the claim is earned
        failures.push(`${handler.type}/${row.binding}: in-sync with no query (detail: ${row.detail ?? "none"})`);
      }
    }

    expect(failures).toEqual([]);
  });

  it("no handler still uses the old blanket wording", async () => {
    for (const handler of defaultHandlers) {
      const entries = handler.extract(CONFIG);
      if (entries.length === 0) continue;
      const { results } = await (handler as ResourceHandler<unknown>).reconcile(entries, {
        auth: AUTH,
        scriptName: "proj",
        prefix: "",
        dryRun: true,
        fetch: async () => new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [] })),
      });
      for (const row of results) {
        expect(row.detail ?? "").not.toBe("declarative — no provisioning needed");
      }
    }
  });

  it("no shipped handler emits the unverified note", async () => {
    const unverified: string[] = [];
    for (const handler of defaultHandlers) {
      const entries = handler.extract(CONFIG);
      if (entries.length === 0) continue;
      const { results } = await (handler as ResourceHandler<unknown>).reconcile(entries, {
        auth: AUTH,
        scriptName: "proj",
        prefix: "",
        dryRun: true,
        fetch: async () =>
          Response.json({ success: true, errors: [], messages: [], result: [], result_info: { page: 1, per_page: 100, count: 0, total_count: 0 } }),
      });
      for (const row of results) {
        if (row.detail === UNVERIFIED_DETAIL) unverified.push(`${handler.type}/${row.binding}`);
      }
    }
    expect(unverified).toEqual([]);
  });
});
