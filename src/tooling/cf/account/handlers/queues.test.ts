import { describe, expect, it } from "bun:test";

import { ok } from "../../../../result/result";
import type { WranglerConfig } from "../../types";
import { queuesHandler } from "./queues";
import type { HandlerContext, OrphanContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

function makeFetch(queues: unknown[], createResult?: unknown): typeof globalThis.fetch {
  let count = 0;
  return async (_url, init) => {
    if ((init?.method ?? "GET") === "POST") {
      count++;
      return new Response(
        JSON.stringify({ success: true, errors: [], messages: [], result: createResult ?? { queue_id: `q-${count}`, queue_name: "created" } }),
      );
    }
    return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: queues }));
  };
}

describe("queuesHandler.extract()", () => {
  it("returns empty when no queues", () => {
    expect(queuesHandler.extract({ name: "t" } as WranglerConfig)).toEqual([]);
  });

  it("returns producers from queues.producers", () => {
    const config: WranglerConfig = { name: "t", queues: { producers: [{ binding: "Q", queue: "my-q" }] } };
    expect(queuesHandler.extract(config)).toHaveLength(1);
  });
});

describe("queuesHandler.reconcile()", () => {
  it("reports in-sync when the queue is found", async () => {
    const fetchFn = makeFetch([{ queue_id: "q-1", queue_name: "my-queue" }]);
    const res = await queuesHandler.reconcile([{ binding: "MY_QUEUE", queue: "my-queue" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("q-1");
    expect(res.results[0]?.remoteName).toBe("my-queue");
  });

  it("creates queue when not found", async () => {
    const fetchFn = makeFetch([], { queue_id: "new-q", queue_name: "my-queue" });
    const res = await queuesHandler.reconcile([{ binding: "MY_QUEUE" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("created");
    expect(res.results[0]?.remoteId).toBe("new-q");
  });

  it("writes back only the queue name after a create — wrangler rejects queue_id", async () => {
    const fetchFn = makeFetch([], { queue_id: "new-q", queue_name: "my-queue" });
    const res = await queuesHandler.reconcile([{ binding: "MY_QUEUE" }], makeCtx({ fetch: fetchFn }));
    expect(res.entries[0]).toEqual({ binding: "MY_QUEUE", queue: "my-queue" });
  });

  it("skips in dry-run", async () => {
    const res = await queuesHandler.reconcile([{ binding: "Q" }], makeCtx({ fetch: makeFetch([]), dryRun: true }));
    expect(res.results[0]?.action).toBe("would-create");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
    expect(res.results[0]?.remoteName).toBe("q");
  });
});

describe("queuesHandler.reconcile() — the queue_id is the identity", () => {
  it("matches by queue_id whatever the queue is named", async () => {
    const fetchFn = makeFetch([{ queue_id: "q-legacy", queue_name: "hand-made-queue" }]);
    const res = await queuesHandler.reconcile([{ binding: "JOBS", queue_id: "q-legacy" }], makeCtx({ fetch: fetchFn, prefix: "PROJ" }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteName).toBe("hand-made-queue");
    expect(res.entries[0]).toEqual({ binding: "JOBS", queue_id: "q-legacy" });
  });

  it("treats an explicit queue name as the remote it means", async () => {
    const fetchFn = makeFetch([{ queue_id: "q-2", queue_name: "existing-queue" }]);
    const res = await queuesHandler.reconcile(
      [{ binding: "JOBS", queue: "existing-queue" }],
      makeCtx({ fetch: fetchFn, prefix: "PROJ", projectPrefix: "WORKER" }),
    );
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteId).toBe("q-2");
  });

  it("writes back only the queue name after a name match — wrangler rejects queue_id", async () => {
    const fetchFn = makeFetch([{ queue_id: "q-2", queue_name: "existing-queue" }]);
    const res = await queuesHandler.reconcile([{ binding: "JOBS", queue: "existing-queue" }], makeCtx({ fetch: fetchFn, prefix: "PROJ" }));
    expect(res.entries[0]).toEqual({ binding: "JOBS", queue: "existing-queue" });
  });

  it("names a stale queue_id on the row it falls back to", async () => {
    const fetchFn = makeFetch([{ queue_id: "q-current", queue_name: "jobs" }]);
    const res = await queuesHandler.reconcile([{ binding: "JOBS", queue_id: "q-gone" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.remoteId).toBe("q-current");
    expect(res.results[0]?.detail).toBe("local id q-gone not found on this account");
  });
});

describe("queuesHandler.reconcile() — a list that failed", () => {
  const failing =
    (code: number, status: number): typeof globalThis.fetch =>
    async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code, message: "nope" }], messages: [], result: null }), { status });

  it("names the Queues permission, not Workers Scripts, on a refused list", async () => {
    const res = await queuesHandler.reconcile([{ binding: "JOBS" }], makeCtx({ fetch: failing(10000, 403) }));
    expect(res.results[0]?.detail).toBe(
      'Queues · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Queues" (Read to report, Edit to create or prune) · code 10000',
    );
  });

  it("names the surface it was compared against on a rejected list", async () => {
    const res = await queuesHandler.reconcile([{ binding: "JOBS" }], makeCtx({ fetch: failing(1, 409) }));
    expect(res.results[0]?.action).toBe("error");
    expect(res.results[0]?.detail).toBe("Queues · nope");
  });

  it("reports a list that 404s as unavailable rather than as an error", async () => {
    const res = await queuesHandler.reconcile([{ binding: "JOBS" }], makeCtx({ fetch: failing(7003, 404) }));
    expect(res.results[0]?.action).toBe("unavailable");
  });
});

function recordingAccount(queues: { queue_id: string; queue_name: string }[]) {
  const calls: { method: string; path: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, path: new URL(String(input)).pathname });
    return Response.json({ success: true, errors: [], messages: [], result: method === "GET" ? queues : null });
  };
  return { calls, fetch };
}

const orphanInputs = (prune: string[] = [], over: Partial<OrphanContext> = {}): OrphanContext => ({
  prune,
  pruneData: false,
  sandboxed: false,
  ...over,
});

const shop = { prefix: "SHOP", projectPrefix: "SHOP", scriptName: "shop", workerScripts: () => Promise.resolve(ok([{ id: "shop", tag: "t" }])) };

describe("queuesHandler.reconcile() — adoption", () => {
  it("asks for --adopt on a queue computed under --no-prefix, and creates nothing", async () => {
    const account = recordingAccount([{ queue_id: "q-1", queue_name: "jobs" }]);
    const res = await queuesHandler.reconcile([{ binding: "JOBS" }], makeCtx({ fetch: account.fetch, prefix: "", projectPrefix: "WORKER" }));
    expect(res.results[0]?.action).toBe("would-adopt");
    expect(account.calls.filter((call) => call.method === "POST")).toEqual([]);
  });
});

describe("queuesHandler.reconcileConfig() — orphans", () => {
  it("treats a queue named only as a consumer's dead_letter_queue as declared", async () => {
    const account = recordingAccount([{ queue_id: "q-dlq", queue_name: "shop-dlq" }]);
    const config: WranglerConfig = { name: "shop", queues: { consumers: [{ queue: "other-in", dead_letter_queue: "shop-dlq" }] } };
    const res = await queuesHandler.reconcileConfig(config, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs() }));
    expect(res.results).toEqual([]);
  });

  it("treats a consumer queue, a producer queue_id and the derived producer name as declared", async () => {
    const account = recordingAccount([
      { queue_id: "q-in", queue_name: "shop-in" },
      { queue_id: "q-x", queue_name: "shop-x-renamed" },
      { queue_id: "q-jobs", queue_name: "shop-jobs" },
      { queue_id: "q-old", queue_name: "shop-old" },
    ]);
    const config: WranglerConfig = {
      name: "shop",
      queues: { producers: [{ binding: "JOBS" }, { binding: "X", queue_id: "q-x" }], consumers: [{ queue: "shop-in" }] },
    };
    const res = await queuesHandler.reconcileConfig(config, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs() }));
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([["shop-old", "remote-only"]]);
  });

  it("deletes a pruned orphan by its queue_id under --prune-data", async () => {
    const account = recordingAccount([{ queue_id: "q-old", queue_name: "shop-old" }]);
    const res = await queuesHandler.reconcileConfig(
      { name: "shop" },
      makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"], { pruneData: true }) }),
    );
    expect(res.results.map((r) => r.action)).toEqual(["deleted"]);
    expect(account.calls.filter((call) => call.method === "DELETE")).toEqual([{ method: "DELETE", path: "/client/v4/accounts/acc/queues/q-old" }]);
  });

  it("refuses a pruned queue without --prune-data, or in a workspace (IS_SANDBOX=1), sending no DELETE", async () => {
    for (const over of [{}, { pruneData: true, sandboxed: true }]) {
      const account = recordingAccount([{ queue_id: "q-old", queue_name: "shop-old" }]);
      const ctx = makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"], over) });
      const res = await queuesHandler.reconcileConfig({ name: "shop" }, ctx);
      expect(res.results.map((r) => r.action)).toEqual(["refused"]);
      expect(account.calls.filter((call) => call.method === "DELETE")).toEqual([]);
    }
  });
});
