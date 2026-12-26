import { describe, expect, it } from "bun:test";

import { ok } from "../../../../result/result";
import type { WranglerConfig } from "../../types";
import { kvHandler } from "./kv";
import type { HandlerContext, OrphanContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "my-worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

function makeFetch(namespaces: unknown[], createResult?: unknown): typeof globalThis.fetch {
  let callCount = 0;
  return async (_url: string | URL | Request, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") {
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: namespaces }));
    }
    callCount++;
    return new Response(
      JSON.stringify({ success: true, errors: [], messages: [], result: createResult ?? { id: `new-id-${callCount}`, title: "created" } }),
    );
  };
}

describe("kvHandler.extract()", () => {
  it("returns empty array when kv_namespaces absent", () => {
    const config = { name: "test" } as WranglerConfig;
    expect(kvHandler.extract(config)).toEqual([]);
  });

  it("returns kv_namespaces array", () => {
    const config: WranglerConfig = { name: "test", kv_namespaces: [{ binding: "MY_KV" }] };
    expect(kvHandler.extract(config)).toEqual([{ binding: "MY_KV" }]);
  });
});

describe("kvHandler.reconcile()", () => {
  it("returns empty results for empty entries", async () => {
    const ctx = makeCtx();
    const res = await kvHandler.reconcile([], ctx);
    expect(res.results).toHaveLength(0);
  });

  it("reports in-sync when the remote namespace is found", async () => {
    const fetchFn = makeFetch([{ id: "ns-1", title: "MY_KV" }]);
    const ctx = makeCtx({ fetch: fetchFn });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], ctx);
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("ns-1");
    expect(res.results[0]?.remoteName).toBe("MY_KV");
  });

  it("creates namespace when not found", async () => {
    const fetchFn = makeFetch([], { id: "new-ns", title: "MY_KV" });
    const ctx = makeCtx({ fetch: fetchFn });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], ctx);
    expect(res.results[0]?.action).toBe("created");
    expect(res.results[0]?.remoteId).toBe("new-ns");
    expect(res.entries[0]?.id).toBe("new-ns");
  });

  it("skips creation in dry-run mode", async () => {
    const fetchFn = makeFetch([]);
    const ctx = makeCtx({ fetch: fetchFn, dryRun: true });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], ctx);
    expect(res.results[0]?.action).toBe("would-create");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
    expect(res.results[0]?.remoteName).toBe("MY_KV");
  });

  it("applies prefix to remote name", async () => {
    let capturedBody: string | null = null;
    const fetchFn: typeof globalThis.fetch = async (_url, init) => {
      if ((init?.method ?? "GET") === "POST") {
        capturedBody = init?.body as string;
        return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: { id: "x", title: "PROJ_MY_KV" } }));
      }
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [] }));
    };
    const ctx = makeCtx({ fetch: fetchFn, prefix: "PROJ" });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], ctx);
    expect(JSON.parse(capturedBody!).title).toBe("PROJ_MY_KV");
    expect(res.results[0]?.remoteName).toBe("PROJ_MY_KV");
  });

  it("reports error when list API fails", async () => {
    const errFetch: typeof globalThis.fetch = async () => {
      return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: "auth failed" }], messages: [], result: null }), {
        status: 403,
      });
    };
    const ctx = makeCtx({ fetch: errFetch });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], ctx);
    expect(res.results[0]?.action).toBe("error");
    expect(res.results[0]?.detail).toBe(
      'KV Namespaces · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers KV Storage" (Read to report, Edit to create or prune) · code 1',
    );
  });

  it("reports a list that 404s as unavailable, not as an error", async () => {
    const notFound: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "Could not route" }], messages: [], result: null }), {
        status: 404,
      });
    const res = await kvHandler.reconcile([{ binding: "MY_KV" }], makeCtx({ fetch: notFound }));
    expect(res.results[0]?.action).toBe("unavailable");
  });
});

describe("kvHandler.reconcile() — the id is the identity", () => {
  it("matches by id even when the namespace is titled something else", async () => {
    const fetchFn = makeFetch([{ id: "ns-legacy", title: "hand-made-cache" }]);
    const ctx = makeCtx({ fetch: fetchFn, prefix: "PROJ" });

    const res = await kvHandler.reconcile([{ binding: "CACHE", id: "ns-legacy" }], ctx);

    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("ns-legacy");
    expect(res.results[0]?.remoteName).toBe("hand-made-cache");
  });

  it("creates nothing when the id resolves", async () => {
    const methods: string[] = [];
    const fetchFn: typeof globalThis.fetch = async (_url, init) => {
      methods.push((init?.method ?? "GET").toUpperCase());
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: [{ id: "ns-1", title: "other" }] }));
    };
    const res = await kvHandler.reconcile([{ binding: "CACHE", id: "ns-1" }], makeCtx({ fetch: fetchFn, prefix: "PROJ" }));
    expect(methods).toEqual(["GET"]);
    expect(res.entries[0]).toEqual({ binding: "CACHE", id: "ns-1" });
  });

  it("prefers the id over a namespace whose title happens to match", async () => {
    const fetchFn = makeFetch([
      { id: "ns-bound", title: "unrelated" },
      { id: "ns-namesake", title: "MY_KV" },
    ]);
    const res = await kvHandler.reconcile([{ binding: "MY_KV", id: "ns-bound" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.remoteId).toBe("ns-bound");
    expect(res.entries[0]?.id).toBe("ns-bound");
  });

  it("falls back to the name when the id is stale, and says so", async () => {
    const fetchFn = makeFetch([{ id: "ns-current", title: "MY_KV" }]);
    const res = await kvHandler.reconcile([{ binding: "MY_KV", id: "ns-deleted" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("ns-current");
    expect(res.results[0]?.detail).toBe("local id ns-deleted not found on this account");
    expect(res.entries[0]?.id).toBe("ns-current");
  });

  it("refuses a namespace id the account does not hold, sending no create", async () => {
    const id = "0f8c2a5e1b2c4d3e8f9a0b1c2d3e4f5a";
    const res = await kvHandler.reconcile([{ binding: "MY_KV", id }], makeCtx({ fetch: makeFetch([], { id: "ns-new", title: "MY_KV" }) }));
    expect([res.results[0]?.action, res.entries]).toEqual(["refused", [{ binding: "MY_KV", id }]]);
  });

  it("names a placeholder id on the row that creates its namespace", async () => {
    const fetchFn = makeFetch([], { id: "ns-new", title: "MY_KV" });
    const res = await kvHandler.reconcile([{ binding: "MY_KV", id: "ns-deleted" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("created");
    expect(res.results[0]?.detail).toBe("local id ns-deleted not found on this account");
  });
});

describe("kvHandler.reconcile() — a listing it cannot trust creates nothing", () => {
  const LISTING = "KV Namespaces · GET /accounts/{account_id}/storage/kv/namespaces";
  const others = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `ns-${i}`, title: `OTHER_${i}` }));

  for (const { label, page, detail } of [
    {
      label: "a full page with no paging metadata",
      page: () => ({ result: others(100) }),
      detail: `${LISTING}: page 1 came back full with no paging metadata, so the listing may be incomplete`,
    },
    {
      label: "an empty page before the declared last",
      page: (n: number) => ({ result: n === 1 ? others(1) : [], result_info: { per_page: 1, total_pages: 3 } }),
      detail: `${LISTING}: page 2 of 3 came back empty`,
    },
    { label: "a null result", page: () => ({ result: null }), detail: `${LISTING}: unexpected response shape at result (expected Array)` },
  ]) {
    it(`reports ${label} as an error and sends no POST`, async () => {
      const posts: string[] = [];
      const fetchFn: typeof globalThis.fetch = async (url, init) => {
        if ((init?.method ?? "GET").toUpperCase() === "POST") {
          posts.push(String(url));
          return Response.json({ success: true, errors: [], messages: [], result: { id: "new", title: "MY_KV" } });
        }
        return Response.json({ success: true, errors: [], messages: [], ...page(Number(new URL(String(url)).searchParams.get("page"))) });
      };
      const res = await kvHandler.reconcile([{ binding: "MY_KV" }], makeCtx({ fetch: fetchFn }));
      expect([res.results[0]?.action, res.results[0]?.detail, posts]).toEqual(["error", detail, []]);
    });
  }
});

function recordingAccount(namespaces: unknown[]) {
  const calls: { method: string; path: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path: new URL(String(input)).pathname });
    return Response.json({ success: true, errors: [], messages: [], result: method === "GET" ? namespaces : null });
  };
  return { calls, fetch };
}

const orphanInputs = (prune: string[] = [], over: Partial<OrphanContext> = {}): OrphanContext => ({
  prune,
  pruneData: false,
  sandboxed: false,
  ...over,
});

describe("kvHandler.reconcile() — adoption", () => {
  it("asks for --adopt on a namespace the project name does not derive, and binds it under --adopt", async () => {
    const account = recordingAccount([{ id: "ns-9", title: "CACHE" }]);
    const base = { fetch: account.fetch, prefix: "", projectPrefix: "MY_WORKER" };
    const plain = await kvHandler.reconcile([{ binding: "CACHE" }], makeCtx(base));
    const adopted = await kvHandler.reconcile([{ binding: "CACHE" }], makeCtx({ ...base, adopt: true }));
    expect([plain.results[0]?.action, plain.entries[0]?.id]).toEqual(["would-adopt", undefined]);
    expect([adopted.results[0]?.action, adopted.entries[0]?.id]).toEqual(["adopted", "ns-9"]);
    expect(account.calls.filter((call) => call.method === "POST")).toEqual([]);
  });
});

describe("kvHandler.reconcileConfig() — orphans", () => {
  const shop = { prefix: "SHOP", projectPrefix: "SHOP", scriptName: "shop", workerScripts: () => Promise.resolve(ok([{ id: "shop", tag: "t" }])) };

  it("treats an id, a preview_id and the derived title as declared", async () => {
    const account = recordingAccount([
      { id: "ns-a", title: "SHOP_X1" },
      { id: "ns-bp", title: "SHOP_X2" },
      { id: "ns-c", title: "SHOP_C" },
      { id: "ns-old", title: "SHOP_OLD" },
    ]);
    const config: WranglerConfig = {
      name: "shop",
      kv_namespaces: [{ binding: "A", id: "ns-a" }, { binding: "B", preview_id: "ns-bp" }, { binding: "C" }],
    };
    const res = await kvHandler.reconcileConfig(config, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs() }));
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([["SHOP_OLD", "remote-only"]]);
  });

  it("deletes a pruned orphan by its id under --prune-data", async () => {
    const account = recordingAccount([{ id: "ns-old", title: "SHOP_OLD" }]);
    const res = await kvHandler.reconcileConfig(
      { name: "shop" },
      makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["SHOP_OLD"], { pruneData: true }) }),
    );
    expect(res.results.map((r) => r.action)).toEqual(["deleted"]);
    expect(account.calls.filter((call) => call.method === "DELETE")).toEqual([
      { method: "DELETE", path: "/client/v4/accounts/acc/storage/kv/namespaces/ns-old" },
    ]);
  });

  it("refuses a pruned namespace without --prune-data, or in a workspace (IS_SANDBOX=1), sending no DELETE", async () => {
    for (const over of [{}, { pruneData: true, sandboxed: true }]) {
      const account = recordingAccount([{ id: "ns-old", title: "SHOP_OLD" }]);
      const ctx = makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["SHOP_OLD"], over) });
      const res = await kvHandler.reconcileConfig({ name: "shop" }, ctx);
      expect(res.results.map((r) => r.action)).toEqual(["refused"]);
      expect(account.calls.filter((call) => call.method === "DELETE")).toEqual([]);
    }
  });
});
