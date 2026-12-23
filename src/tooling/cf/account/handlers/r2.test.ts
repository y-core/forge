import { describe, expect, it } from "bun:test";

// warden-allow code-rules-import-alias — the test's own `ok` builds a Cloudflare API response
import { ok as okResult } from "../../../../result/result";
import type { WranglerConfig } from "../../types";
import { r2Handler } from "./r2";
import type { HandlerContext, OrphanContext } from "./types";

const AUTH = { apiToken: "tok", accountId: "acc" };

function makeCtx(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return { auth: AUTH, scriptName: "worker", prefix: "", dryRun: false, fetch: globalThis.fetch, ...overrides };
}

const ok = (result: unknown, result_info?: unknown): Response =>
  new Response(JSON.stringify({ success: true, errors: [], messages: [], result, ...(result_info ? { result_info } : {}) }));

function makeFetch(buckets: string[], putOk = true): typeof globalThis.fetch {
  return pagedFetch({ "": { buckets } }, putOk).fetchFn;
}

function pagedFetch(
  pages: Record<string, { buckets?: string[]; next?: string; info?: boolean }>,
  putOk = true,
): { fetchFn: typeof globalThis.fetch; cursors: (string | null)[]; puts: string[] } {
  const cursors: (string | null)[] = [];
  const puts: string[] = [];
  const fetchFn: typeof globalThis.fetch = async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PUT") {
      puts.push(String(url));
      if (!putOk)
        return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: "fail" }], messages: [], result: null }), {
          status: 400,
        });
      return ok(null);
    }
    const cursor = new URL(String(url)).searchParams.get("cursor");
    cursors.push(cursor);
    const page = pages[cursor ?? ""];
    const result = page?.buckets === undefined ? {} : { buckets: page.buckets.map((name) => ({ name })) };
    const info = page?.next !== undefined ? { cursor: page.next, per_page: 100 } : page?.info ? { per_page: 100 } : undefined;
    return ok(result, info);
  };
  return { fetchFn, cursors, puts };
}

describe("r2Handler.extract()", () => {
  it("returns empty when no r2_buckets", () => {
    expect(r2Handler.extract({ name: "t" } as WranglerConfig)).toEqual([]);
  });
});

describe("r2Handler.reconcile()", () => {
  it("reports in-sync when the bucket is found", async () => {
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET", bucket_name: "my-bucket" }], makeCtx({ fetch: makeFetch(["my-bucket"]) }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteName).toBe("my-bucket");
  });

  it("creates bucket when not found", async () => {
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: makeFetch([]) }));
    expect(res.results[0]?.action).toBe("created");
  });

  it("skips in dry-run", async () => {
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: makeFetch([]), dryRun: true }));
    expect(res.results[0]?.action).toBe("would-create");
    expect([res.results[0]?.local, res.results[0]?.remote]).toEqual([true, false]);
    expect(res.results[0]?.remoteName).toBe("my-bucket");
  });

  it("reports error on creation failure", async () => {
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: makeFetch([], false) }));
    expect(res.results[0]?.action).toBe("error");
  });
});

describe("r2Handler.reconcile() — an entry that declares a jurisdiction", () => {
  const entry = { binding: "EU", bucket_name: "eu-data", jurisdiction: "eu" };

  it.each([true, false])("is refused with the wrangler command, creating nothing, when dryRun is %p", async (dryRun) => {
    const { fetchFn, puts } = pagedFetch({ "": { buckets: [] } });
    const res = await r2Handler.reconcile([entry, { binding: "LOGS", bucket_name: "logs" }], makeCtx({ fetch: fetchFn, dryRun }));
    expect(res.results.map((row) => [row.binding, row.action])).toEqual([
      ["EU", "refused"],
      ["LOGS", dryRun ? "would-create" : "created"],
    ]);
    expect(res.results[0]?.detail).toContain("`wrangler r2 bucket create eu-data --jurisdiction eu`");
    expect(puts.filter((url) => url.includes("eu-data"))).toEqual([]);
    expect(res.entries[0]).toEqual(entry);
  });

  it("is not read as the bucket of the same name in the default jurisdiction", async () => {
    const res = await r2Handler.reconcile([entry], makeCtx({ fetch: makeFetch(["eu-data"]) }));
    expect(res.results[0]?.action).toBe("refused");
  });
});

describe("r2Handler.reconcile() — an explicit bucket_name is the identity", () => {
  it("uses bucket_name even when a prefix is in force", async () => {
    const fetchFn = makeFetch(["existing-bucket"]);
    const res = await r2Handler.reconcile(
      [{ binding: "ASSETS", bucket_name: "existing-bucket" }],
      makeCtx({ fetch: fetchFn, prefix: "PROJ", projectPrefix: "WORKER" }),
    );
    expect(res.results[0]?.action).toBe("in-sync");
    expect(res.results[0]?.remoteName).toBe("existing-bucket");
  });

  it("asks for --adopt on a bucket computed under a custom prefix, and creates nothing", async () => {
    const { fetchFn, puts } = pagedFetch({ "": { buckets: ["custom-assets"] } });
    const res = await r2Handler.reconcile([{ binding: "ASSETS" }], makeCtx({ fetch: fetchFn, prefix: "CUSTOM", projectPrefix: "WORKER" }));
    expect([res.results[0]?.action, puts]).toEqual(["would-adopt", []]);
  });
});

describe("r2Handler.reconcile() — listing follows the cursor", () => {
  it("finds a bucket on the third page by following every cursor", async () => {
    const { fetchFn, cursors } = pagedFetch({
      "": { buckets: ["a"], next: "c1" },
      c1: { buckets: ["b"], next: "c2" },
      c2: { buckets: ["my-bucket"], info: true },
    });
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET", bucket_name: "my-bucket" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("in-sync");
    expect(cursors).toEqual([null, "c1", "c2"]);
  });

  it("reads a result without buckets as an empty account rather than throwing", async () => {
    const { fetchFn } = pagedFetch({ "": {} });
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: fetchFn, dryRun: true }));
    expect(res.results[0]?.action).toBe("would-create");
  });

  it("gives an in-sync bucket its name as its remote id, with no id step to report", async () => {
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET", bucket_name: "my-bucket" }], makeCtx({ fetch: makeFetch(["my-bucket"]) }));
    expect([res.results[0]?.remoteId, res.results[0]?.detail]).toEqual(["my-bucket", undefined]);
  });

  it("reports an error and creates nothing when a full first page carries no paging metadata", async () => {
    const full = Array.from({ length: 100 }, (_, i) => `bucket-${i}`);
    const { fetchFn, puts } = pagedFetch({ "": { buckets: full } });
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: fetchFn }));
    expect(res.results[0]?.action).toBe("error");
    expect(puts).toEqual([]);
  });
});

function bucketAccount(buckets: string[], objects: unknown[] | "fail" = []) {
  const calls: { method: string; path: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = new URL(String(input));
    calls.push({ method, path: `${url.pathname}${url.search}` });
    if (method !== "GET") return ok(null);
    if (!url.pathname.endsWith("/objects")) return ok({ buckets: buckets.map((name) => ({ name })) });
    if (objects === "fail") {
      return new Response(JSON.stringify({ success: false, errors: [{ code: 1, message: "boom" }], messages: [], result: null }), { status: 400 });
    }
    return ok(objects);
  };
  const deletes = () => calls.filter((call) => call.method === "DELETE");
  return { calls, deletes, fetch };
}

const orphanInputs = (prune: string[] = [], pruneData = false): OrphanContext => ({ prune, pruneData, sandboxed: false });

const shop = {
  prefix: "SHOP",
  projectPrefix: "SHOP",
  scriptName: "shop",
  workerScripts: () => Promise.resolve(okResult([{ id: "shop", tag: "t" }])),
};

describe("r2Handler.reconcileConfig() — orphans", () => {
  it("treats bucket_name, the derived DNS name and preview_bucket_name as declared", async () => {
    const account = bucketAccount(["shop-a1", "shop-assets", "shop-b", "shop-b-preview", "shop-old"]);
    const config: WranglerConfig = {
      name: "shop",
      r2_buckets: [
        { binding: "A", bucket_name: "shop-a1" },
        { binding: "ASSETS" },
        { binding: "B", bucket_name: "shop-b", preview_bucket_name: "shop-b-preview" },
      ],
    };
    const res = await r2Handler.reconcileConfig(config, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs() }));
    expect(res.results.map((r) => [r.binding, r.action])).toEqual([["shop-old", "remote-only"]]);
  });

  it("reads the prefix in its DNS form", async () => {
    const account = bucketAccount(["shop-old", "shopold"]);
    const res = await r2Handler.reconcileConfig({ name: "shop" }, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs() }));
    expect(res.results.map((r) => r.binding)).toEqual(["shop-old"]);
  });

  it("refuses a pruned bucket without --prune-data", async () => {
    const account = bucketAccount(["shop-old"]);
    const res = await r2Handler.reconcileConfig({ name: "shop" }, makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"]) }));
    expect([res.results.map((r) => r.action), account.deletes()]).toEqual([["refused"], []]);
  });

  it("refuses a bucket that still holds objects, sending no DELETE", async () => {
    const account = bucketAccount(["shop-old"], [{ key: "a", size: 1 }]);
    const ctx = makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"], true) });
    const res = await r2Handler.reconcileConfig({ name: "shop" }, ctx);
    expect(res.results.map((r) => [r.action, r.detail])).toEqual([
      ["refused", "it still holds objects, and Cloudflare deletes only an empty bucket; empty it, then prune it — nothing was sent"],
    ]);
    expect(account.calls).toContainEqual({ method: "GET", path: "/client/v4/accounts/acc/r2/buckets/shop-old/objects?per_page=1" });
    expect(account.deletes()).toEqual([]);
  });

  it("deletes an empty bucket with one DELETE", async () => {
    const account = bucketAccount(["shop-old"], []);
    const ctx = makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"], true) });
    const res = await r2Handler.reconcileConfig({ name: "shop" }, ctx);
    expect([res.results.map((r) => r.action), account.deletes()]).toEqual([
      ["deleted"],
      [{ method: "DELETE", path: "/client/v4/accounts/acc/r2/buckets/shop-old" }],
    ]);
  });

  it("reports an objects read that failed as an error row, sending no DELETE", async () => {
    const account = bucketAccount(["shop-old"], "fail");
    const ctx = makeCtx({ ...shop, fetch: account.fetch, orphans: orphanInputs(["shop-old"], true) });
    const res = await r2Handler.reconcileConfig({ name: "shop" }, ctx);
    expect([res.results.map((r) => r.action), account.deletes()]).toEqual([["error"], []]);
  });

  it("reads no objects on a dry run", async () => {
    const account = bucketAccount(["shop-old"], [{ key: "a", size: 1 }]);
    const ctx = makeCtx({ ...shop, fetch: account.fetch, dryRun: true, orphans: orphanInputs(["shop-old"], true) });
    const res = await r2Handler.reconcileConfig({ name: "shop" }, ctx);
    expect(res.results.map((r) => r.action)).toEqual(["would-delete"]);
    expect(account.calls.filter((call) => call.path.includes("/objects"))).toEqual([]);
  });
});

describe("r2Handler.reconcile() — a list that failed", () => {
  it("names the Workers R2 Storage permission, not Workers Scripts, on a refused list", async () => {
    const refused: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "nope" }], messages: [], result: null }), { status: 403 });
    const res = await r2Handler.reconcile([{ binding: "MY_BUCKET" }], makeCtx({ fetch: refused }));
    expect(res.results[0]?.detail).toBe(
      'R2 Buckets · auth failed — CLOUDFLARE_API_TOKEN is rejected or lacks "Workers R2 Storage" (Read to report, Edit to create or prune) · code 10000',
    );
  });
});
