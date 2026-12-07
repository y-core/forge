import { describe, expect, it } from "bun:test";

import { ok } from "../../../result/result";
import type { ResourceType, SyncConfig, WranglerConfig } from "../types";
import { syncBindings } from "./engine";
import { createProvisionedHandler } from "./handlers/provisioned";
import type { HandlerContext, ResourceHandler } from "./handlers/types";

const AUTH = { apiToken: "tok", accountId: "acc" };

type KvEntry = { binding: string; id?: string };

function makeKvHandler(action: "in-sync" | "created" | "error"): ResourceHandler {
  return {
    type: "kv_namespaces",
    displayName: "KV",
    extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
    reconcile: async (entries) => ({
      entries: (entries as KvEntry[]).map((e) => ({ ...e, id: action === "created" ? "new-id" : e.id })),
      results: (entries as KvEntry[]).map((e) => ({ resourceType: "kv_namespaces" as const, binding: e.binding, action })),
    }),
  };
}

describe("syncBindings()", () => {
  const baseConfig: WranglerConfig = { name: "my-worker", kv_namespaces: [{ binding: "MY_KV" }] };

  it("returns results from handler", async () => {
    const syncConfig: SyncConfig = { auth: AUTH };
    const out = await syncBindings(baseConfig, syncConfig, [makeKvHandler("in-sync")]);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.action).toBe("in-sync");
    expect(out.results[0]?.binding).toBe("MY_KV");
  });

  it("reports the Worker script it compared against", async () => {
    const out = await syncBindings(baseConfig, { auth: AUTH, scriptName: "override" }, [makeKvHandler("in-sync")]);
    expect(out.scriptName).toBe("override");
  });

  it("carries a handler's notes out, tagged with the type that raised them", async () => {
    // A note is about a resource type, not a binding — so the engine attributes it
    // rather than the handler, which would otherwise have to repeat its own name.
    const noting: ResourceHandler = {
      type: "secrets",
      displayName: "Secrets",
      reportsEmpty: true,
      extract: () => [],
      reconcile: async () => ({ entries: [], results: [], notes: ["no .dev.vars here"] }),
    };
    const out = await syncBindings({ name: "w" }, { auth: AUTH }, [noting]);
    expect(out.results).toEqual([]);
    expect(out.notes).toEqual([{ resourceType: "secrets", message: "no .dev.vars here" }]);
  });

  it("reports no notes when no handler raised one", async () => {
    const out = await syncBindings(baseConfig, { auth: AUTH }, [makeKvHandler("in-sync")]);
    expect(out.notes).toEqual([]);
  });

  it("marks configChanged when IDs are written back", async () => {
    const syncConfig: SyncConfig = { auth: AUTH };
    const out = await syncBindings(baseConfig, syncConfig, [makeKvHandler("created")]);
    expect(out.configChanged).toBe(true);
    expect((out.updatedConfig.kv_namespaces as KvEntry[])[0]?.id).toBe("new-id");
  });

  it("configChanged is false when nothing changed", async () => {
    const config: WranglerConfig = { name: "w", kv_namespaces: [{ binding: "KV", id: "existing" }] };
    const handler = makeKvHandler("in-sync");
    const out = await syncBindings(config, { auth: AUTH }, [handler]);
    expect(out.configChanged).toBe(false);
  });

  it("skips handlers for types not in resources filter", async () => {
    const syncConfig: SyncConfig = { auth: AUTH, resources: ["d1_databases"] };
    const out = await syncBindings(baseConfig, syncConfig, [makeKvHandler("created")]);
    expect(out.results).toHaveLength(0);
  });

  it("skips handlers with no entries", async () => {
    const config: WranglerConfig = { name: "w" };
    const out = await syncBindings(config, { auth: AUTH }, [makeKvHandler("in-sync")]);
    expect(out.results).toHaveLength(0);
  });

  it("resolves prefix from project name by default", async () => {
    let capturedPrefix = "";
    const handler: ResourceHandler = {
      type: "kv_namespaces",
      displayName: "KV",
      extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
      reconcile: async (entries, ctx) => {
        capturedPrefix = ctx.prefix;
        return { entries, results: [] };
      },
    };
    await syncBindings({ name: "my-worker", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH }, [handler]);
    expect(capturedPrefix).toBe("MY_WORKER");
  });

  it("sanitises a project name that is not an identifier", async () => {
    // Replacing only `-` left `MY.APP_KV` — not a legal name once it is lowercased
    // into DNS form for a bucket or a queue.
    let capturedPrefix = "";
    const handler: ResourceHandler = {
      type: "kv_namespaces",
      displayName: "KV",
      extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
      reconcile: async (entries, ctx) => {
        capturedPrefix = ctx.prefix;
        return { entries, results: [] };
      },
    };
    await syncBindings({ name: "my.app worker", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH }, [handler]);
    expect(capturedPrefix).toBe("MY_APP_WORKER");
  });

  it("resolves custom prefix", async () => {
    let capturedPrefix = "";
    const handler: ResourceHandler = {
      type: "kv_namespaces",
      displayName: "KV",
      extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
      reconcile: async (entries, ctx) => {
        capturedPrefix = ctx.prefix;
        return { entries, results: [] };
      },
    };
    await syncBindings({ name: "w", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH, prefix: { kind: "custom", prefix: "MYPREFIX" } }, [
      handler,
    ]);
    expect(capturedPrefix).toBe("MYPREFIX");
  });

  it("resolves no prefix with kind=none", async () => {
    let capturedPrefix = "NOT_EMPTY";
    const handler: ResourceHandler = {
      type: "kv_namespaces",
      displayName: "KV",
      extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
      reconcile: async (entries, ctx) => {
        capturedPrefix = ctx.prefix;
        return { entries, results: [] };
      },
    };
    await syncBindings({ name: "w", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH, prefix: { kind: "none" } }, [handler]);
    expect(capturedPrefix).toBe("");
  });
});

describe("syncBindings() — deployment target", () => {
  function captureTarget(): { handler: ResourceHandler; seen: () => string | undefined } {
    let captured: string | undefined;
    return {
      seen: () => captured,
      handler: {
        type: "kv_namespaces",
        displayName: "KV",
        extract: (c: WranglerConfig) => c.kv_namespaces ?? [],
        reconcile: async (entries, ctx) => {
          captured = ctx.scriptName;
          return { entries, results: [] };
        },
      },
    };
  }

  it("refuses a Cloudflare Pages config before any handler runs", async () => {
    const { handler, seen } = captureTarget();
    const pages: WranglerConfig = { name: "engine-fixture", pages_build_output_dir: "./public", kv_namespaces: [{ binding: "KV" }] };
    await expect(syncBindings(pages, { auth: AUTH }, [handler])).rejects.toThrow("forge supports Workers only");
    expect(seen()).toBeUndefined();
  });

  it("threads the config's name to the handlers when main is present", async () => {
    const { handler, seen } = captureTarget();
    await syncBindings({ name: "w", main: "src/index.ts", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH }, [handler]);
    expect(seen()).toBe("w");
  });

  it("threads an overridden scriptName in place of the config's name", async () => {
    const { handler, seen } = captureTarget();
    await syncBindings({ name: "config-name", kv_namespaces: [{ binding: "KV" }] }, { auth: AUTH, scriptName: "override" }, [handler]);
    expect(seen()).toBe("override");
  });
});

describe("syncBindings() — reportsEmpty", () => {
  const emptyReporter: ResourceHandler = {
    type: "secrets",
    displayName: "Secrets",
    reportsEmpty: true,
    extract: () => [],
    reconcile: async () => ({
      entries: [],
      results: [{ resourceType: "secrets" as const, binding: "(none)", action: "unavailable" as const, detail: "looked, found nothing" }],
    }),
  };

  it("runs a reportsEmpty handler even with no entries", async () => {
    const out = await syncBindings({ name: "w" }, { auth: AUTH }, [emptyReporter]);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]?.detail).toBe("looked, found nothing");
  });

  it("still skips handlers that do not opt in", async () => {
    const out = await syncBindings({ name: "w" }, { auth: AUTH }, [makeKvHandler("in-sync")]);
    expect(out.results).toHaveLength(0);
  });
});

describe("syncBindings() — the orphan inputs", () => {
  /** A provisioned handler whose account holds `W_OLD`, which a config named `w` carries the prefix of and declares nowhere. */
  const orphaned = (type: ResourceType): ResourceHandler =>
    createProvisionedHandler<{ binding: string }>({
      type,
      displayName: type,
      permission: { name: "Test Storage", grants: "Read" },
      extract: () => [],
      list: () => Promise.resolve(ok([{ id: `${type}-old`, name: "W_OLD" }])),
      create: (_client, _accountId, name) => Promise.resolve(ok({ name })),
      naming: (prefix, binding) => `${prefix}_${binding}`,
      writeback: (entry) => entry,
      hasWritableId: true,
      destroysData: false,
      nameHead: (prefix) => `${prefix}_`,
      declared: () => [],
      remove: () => Promise.resolve(ok(null)),
    });

  function recordingContext(): { handler: ResourceHandler; seen: () => HandlerContext | undefined } {
    let captured: HandlerContext | undefined;
    return {
      seen: () => captured,
      handler: {
        type: "kv_namespaces",
        displayName: "KV",
        reportsEmpty: true,
        extract: () => [],
        reconcile: async (entries, ctx) => {
          captured = ctx;
          return { entries, results: [] };
        },
      },
    };
  }

  it("lists the account's Worker scripts once per run, however many handlers have an orphan", async () => {
    let scriptLists = 0;
    const fetchFn: typeof globalThis.fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith("/workers/scripts")) scriptLists += 1;
      return Response.json({ success: true, errors: [], messages: [], result: [{ id: "w", tag: "t" }] });
    };
    const out = await syncBindings({ name: "w" }, { auth: AUTH, dryRun: true }, [orphaned("kv_namespaces"), orphaned("queues")], fetchFn);
    expect([out.results.map((r) => [r.resourceType, r.action]), scriptLists]).toEqual([
      [
        ["kv_namespaces", "remote-only"],
        ["queues", "remote-only"],
      ],
      1,
    ]);
  });

  it("lists the account's Worker scripts once in a full run, across orphans, service presence and both Workers Builds handlers", async () => {
    const paths: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (input) => {
      const path = new URL(String(input)).pathname;
      paths.push(path);
      const result = path.endsWith("/workers/scripts")
        ? [
            { id: "shop", tag: "t-shop" },
            { id: "billing", tag: "t-billing" },
          ]
        : path.endsWith("/storage/kv/namespaces")
          ? [{ id: "ns-old", title: "SHOP_OLD" }]
          : path.endsWith("/builds/workers/t-shop")
            ? { production_settings: { deploy_command: "bun run deploy" }, previews_enabled: false }
            : [];
      return Response.json({ success: true, errors: [], messages: [], result, result_info: { page: 1, per_page: 100, total_pages: 1 } });
    };
    const config: WranglerConfig = { name: "shop", services: [{ binding: "SVC", service: "billing" }] };
    const out = await syncBindings(config, { auth: AUTH, dryRun: true }, undefined, fetchFn);
    expect([
      paths.filter((path) => path.endsWith("/workers/scripts")).length,
      paths.filter((path) => path.endsWith("/builds/workers/t-shop")).length,
      out.results.filter((r) => r.resourceType === "kv_namespaces" || r.resourceType === "services").map((r) => [r.binding, r.action]),
    ]).toEqual([
      1,
      2,
      [
        ["SHOP_OLD", "remote-only"],
        ["SVC", "in-sync"],
      ],
    ]);
  });

  it("carries a config pass's notes out, tagged with the handler's type", async () => {
    const noting: ResourceHandler = {
      type: "r2_buckets",
      displayName: "R2",
      extract: () => [],
      reconcile: async () => ({ entries: [], results: [] }),
      reconcileConfig: async (config) => ({ config, results: [], notes: ["n"] }),
    };
    const out = await syncBindings({ name: "w" }, { auth: AUTH }, [noting]);
    expect(out.notes).toContainEqual({ resourceType: "r2_buckets", message: "n" });
  });

  it("derives the project prefix from the config name whatever prefix the run uses", async () => {
    const { handler, seen } = recordingContext();
    await syncBindings({ name: "my.app worker" }, { auth: AUTH, prefix: { kind: "custom", prefix: "X" } }, [handler]);
    expect([seen()?.projectPrefix, seen()?.prefix]).toEqual(["MY_APP_WORKER", "X"]);
  });

  it("passes --adopt through to the handlers", async () => {
    const { handler, seen } = recordingContext();
    await syncBindings({ name: "w" }, { auth: AUTH, adopt: true }, [handler]);
    expect(seen()?.adopt).toBe(true);
  });

  it("reads the workspace flag from the environment it is given", async () => {
    const sandboxed = recordingContext();
    await syncBindings({ name: "w" }, { auth: AUTH, processEnv: { IS_SANDBOX: "1" } }, [sandboxed.handler]);
    const host = recordingContext();
    await syncBindings({ name: "w" }, { auth: AUTH, processEnv: {} }, [host.handler]);
    expect([sandboxed.seen()?.orphans?.sandboxed, host.seen()?.orphans?.sandboxed]).toEqual([true, false]);
  });
});
