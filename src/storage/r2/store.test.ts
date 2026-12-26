import { describe, expect, it } from "bun:test";

import { hexToBytes } from "../../crypto/primitives/bytes";
import type { Result } from "../../result/types";
import { createFakeR2 } from "../../testing/fakes";
import { createR2Backend } from "./r2-backend";
import { createObjectStore } from "./store";
import type {
  ListObjectsResult,
  ObjectBody,
  ObjectStorageBackend,
  ObjectStore,
  StoredObject,
  StoreGetOptions,
  StoreListOptions,
  StorePutOptions,
} from "./types";

function brokenR2(message: string): ReturnType<typeof createFakeR2> {
  const bucket = createFakeR2({ "doc.txt": "hello" });
  return { ...bucket, get: () => Promise.reject(new Error(message)) } as ReturnType<typeof createFakeR2>;
}

function makeMemoryBackend(name = "memory"): ObjectStorageBackend & { _store: Map<string, StoredObject & { _body?: string }> } {
  const _store = new Map<string, StoredObject & { _body?: string }>();

  function makeBody(_key: string, entry: StoredObject & { _body?: string }): ObjectBody {
    const bodyText = entry._body ?? "";
    return {
      ...entry,
      body: new ReadableStream(),
      bodyUsed: false,
      arrayBuffer: () => Promise.resolve(new TextEncoder().encode(bodyText).buffer as ArrayBuffer),
      text: () => Promise.resolve(bodyText),
      blob: () => Promise.resolve(new Blob([bodyText])),
    };
  }

  const backend: ObjectStorageBackend = {
    name,
    async put(key, value, opts?: StorePutOptions): Promise<StoredObject> {
      const body = typeof value === "string" ? value : "";
      const entry: StoredObject & { _body?: string } = {
        key,
        size: body.length,
        etag: `etag-${key}`,
        httpEtag: `"etag-${key}"`,
        uploaded: new Date("2026-01-01"),
        ...(opts?.contentType !== undefined ? { contentType: opts.contentType } : {}),
        _body: body,
      };
      _store.set(key, entry);
      return entry;
    },
    async get(key, _opts?: StoreGetOptions): Promise<ObjectBody | null> {
      const entry = _store.get(key);
      return entry ? makeBody(key, entry) : null;
    },
    async head(key): Promise<StoredObject | null> {
      return _store.get(key) ?? null;
    },
    async delete(key): Promise<void> {
      if (Array.isArray(key)) for (const k of key) _store.delete(k);
      else _store.delete(key);
    },
    async list(opts?: StoreListOptions): Promise<ListObjectsResult> {
      const pfx = opts?.prefix ?? "";
      const objects = [..._store.values()].filter((o) => o.key.startsWith(pfx));
      return { objects, truncated: false };
    },
  };

  return Object.assign(backend, { _store });
}

function runStoreContract(makeBackend: () => ObjectStorageBackend) {
  it("put returns a StoredObject", async () => {
    const store = createObjectStore(makeBackend());
    const res = await store.put("doc.txt", "hello");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.key).toBe("doc.txt");
      expect(typeof res.data.etag).toBe("string");
    }
  });

  it("get returns null for missing key", async () => {
    const store = createObjectStore(makeBackend());
    const res = await store.get("nope.txt");
    expect(res).toEqual({ ok: true, data: null });
  });

  it("get returns content after put", async () => {
    const store = createObjectStore(makeBackend());
    await store.put("hello.txt", "world");
    const res = await store.get("hello.txt");
    expect(res.ok && res.data !== null ? await res.data.text() : null).toBe("world");
  });

  it("head returns null for missing key", async () => {
    const store = createObjectStore(makeBackend());
    expect(await store.head("nope.txt")).toEqual({ ok: true, data: null });
  });

  it("delete removes the key", async () => {
    const store = createObjectStore(makeBackend());
    await store.put("tmp.txt", "x");
    await store.delete("tmp.txt");
    expect(await store.get("tmp.txt")).toEqual({ ok: true, data: null });
  });

  it("list returns stored keys", async () => {
    const store = createObjectStore(makeBackend());
    await store.put("a.txt", "1");
    await store.put("b.txt", "2");
    const res = await store.list();
    expect(res.ok ? res.data.objects.map((o) => o.key).sort() : null).toEqual(["a.txt", "b.txt"]);
  });
}

describe("createObjectStore — over the memory backend", () => {
  runStoreContract(() => makeMemoryBackend());
});

describe("createObjectStore — over createR2Backend(createFakeR2())", () => {
  runStoreContract(() => createR2Backend(createFakeR2()));
});

describe("createObjectStore — prefix namespacing", () => {
  it("prepends prefix to stored keys", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend, { prefix: "tenant-1" });
    await store.put("logo.png", "data");
    expect(backend._store.has("tenant-1/logo.png")).toBe(true);
  });

  it("strips prefix from returned keys", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend, { prefix: "tenant-1" });
    await store.put("logo.png", "data");
    const res = await store.get("logo.png");
    expect(res.ok && res.data?.key).toBe("logo.png");
  });

  it("refuses an empty prefix, which would silently scope the store to the whole bucket", async () => {
    const backend = makeMemoryBackend();
    expect(() => createObjectStore(backend, { prefix: "" })).toThrow(
      "createObjectStore: `prefix` must not be an empty string — omit it for an unscoped store, which is what an empty string silently becomes.",
    );
  });

  it("exposes the backend reference", () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    expect(store.backend).toBe(backend);
  });
});

describe("createObjectStore — key normalization (traversal prevention)", () => {
  function countingBackend(): { backend: ObjectStorageBackend; calls: string[] } {
    const calls: string[] = [];
    const inner = makeMemoryBackend();
    const backend: ObjectStorageBackend = {
      name: inner.name,
      put: (...args) => (calls.push("put"), inner.put(...args)),
      get: (...args) => (calls.push("get"), inner.get(...args)),
      head: (...args) => (calls.push("head"), inner.head(...args)),
      delete: (...args) => (calls.push("delete"), inner.delete(...args)),
      list: (...args) => (calls.push("list"), inner.list(...args)),
    };
    return { backend, calls };
  }

  const KEYED: { op: string; run: (store: ObjectStore, key: string) => Promise<Result<unknown>> }[] = [
    { op: "put", run: (store, key) => store.put(key, "x") },
    { op: "get", run: (store, key) => store.get(key) },
    { op: "head", run: (store, key) => store.head(key) },
    { op: "delete", run: (store, key) => store.delete(key) },
    { op: "delete of an array", run: (store, key) => store.delete(["valid.txt", key]) },
    { op: "list", run: (store, key) => store.list({ prefix: key }) },
    { op: "serveObject", run: (store, key) => store.serveObject(new Request("https://example.com/file"), key) },
  ];

  for (const { op, run } of KEYED) {
    it(`${op} refuses a traversal or rooted key without calling the backend`, async () => {
      for (const prefix of ["tenant-a", undefined]) {
        const { backend, calls } = countingBackend();
        const store = createObjectStore(backend, prefix ? { prefix } : undefined);
        for (const key of ["../x", "a/../../x", "./x", "a/./b", "/x"]) {
          expect({ key, ok: (await run(store, key)).ok, calls: [...calls] }).toEqual({ key, ok: false, calls: [] });
        }
      }
    });
  }

  it("allows a valid nested path", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend, { prefix: "tenant" });
    await store.put("a/b/c.txt", "data");
    expect(backend._store.has("tenant/a/b/c.txt")).toBe(true);
  });
});

describe("createObjectStore — serveObject", () => {
  it("refuses a key with a leading slash the same way `get` does, before touching the backend", async () => {
    let backendCalled = false;
    const backend = {
      ...makeMemoryBackend(),
      get: async () => {
        backendCalled = true;
        return null;
      },
    } as unknown as ReturnType<typeof makeMemoryBackend>;
    const store = createObjectStore(backend);
    const res = await store.serveObject(new Request("https://example.com/file"), "/etc/passwd");
    expect(res).toEqual({ ok: false, error: new Error("Object key must not start with '/'") });
    expect(backendCalled).toBe(false);
  });

  it("refuses a key with a '..' path segment", async () => {
    const store = createObjectStore(makeMemoryBackend());
    const res = await store.serveObject(new Request("https://example.com/file"), "../secret");
    expect(res).toEqual({ ok: false, error: new Error("Object key must not contain '.' or '..' segments") });
  });

  it("names the backend fault instead of answering a bare 500", async () => {
    const store = createObjectStore(createR2Backend(brokenR2("backend exploded")));
    const res = await store.serveObject(new Request("https://example.com/file"), "doc.txt");
    expect(res).toEqual({ ok: false, error: new Error("backend exploded") });
  });

  it("serves a stored object on the happy path", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    await store.put("doc.txt", "hello");
    const res = await store.serveObject(new Request("https://example.com/file"), "doc.txt");
    expect(res.ok).toBe(true);
    expect(res.ok && res.data.status).toBe(200);
  });
});

describe("createObjectStore — content-type inference on put", () => {
  it("infers content-type from key extension when not provided", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    await store.put("style.css", "body{}");
    const obj = backend._store.get("style.css");
    expect(obj?.contentType).toBe("text/css; charset=utf-8");
  });

  it("uses explicit content-type when provided", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    await store.put("data", "...", { contentType: "application/octet-stream" });
    const obj = backend._store.get("data");
    expect(obj?.contentType).toBe("application/octet-stream");
  });

  it("stores a user-named upload as an inert type, whatever extension the name carries", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    for (const key of ["avatar.svg", "resume.html", "feed.xml", "boot.js"]) {
      await store.put(key, "<svg onload=alert(1)/>");
      expect(backend._store.get(key)?.contentType).toBe("application/octet-stream");
    }
  });

  it("treats an empty content-type as absent and infers the type from the key", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    await store.put("photo.png", "...", { contentType: "" });
    await store.put("page.html", "<script/>", { contentType: "" });
    expect(backend._store.get("photo.png")?.contentType).toBe("image/png");
    expect(backend._store.get("page.html")?.contentType).toBe("application/octet-stream");
  });

  for (const contentType of ["text/plain, text/html", "text/html,", "image/png, image/svg+xml"]) {
    it(`serves an upload stored as ${JSON.stringify(contentType)} as a sandboxed octet-stream download`, async () => {
      const backend = makeMemoryBackend();
      const store = createObjectStore(backend);
      await store.put("upload.txt", "<script>alert(1)</script>", { contentType });

      const served = await store.serveObject(new Request("http://x/upload.txt"), "upload.txt");
      expect(served.ok).toBe(true);
      if (!served.ok) return;
      expect(served.data.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(served.data.headers.get("Content-Security-Policy")).toBe("sandbox");
      expect(served.data.headers.get("Content-Disposition")).toBe(`attachment; filename="upload.txt"; filename*=UTF-8''upload.txt`);
    });
  }

  it("still honors an explicit active content-type, and serves it as a sandboxed download", async () => {
    const backend = makeMemoryBackend();
    const store = createObjectStore(backend);
    await store.put("avatar.svg", "<svg/>", { contentType: "image/svg+xml" });
    expect(backend._store.get("avatar.svg")?.contentType).toBe("image/svg+xml");

    const served = await store.serveObject(new Request("http://x/avatar.svg"), "avatar.svg");
    expect(served.ok).toBe(true);
    if (!served.ok) return;
    expect(served.data.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(served.data.headers.get("Content-Disposition")).toBe(`attachment; filename="avatar.svg"; filename*=UTF-8''avatar.svg`);
  });
});

describe("createObjectStore — listing and body identity", () => {
  function listingBackend(res: ListObjectsResult): ObjectStorageBackend & { seen: { options?: StoreListOptions | undefined } } {
    const seen: { options?: StoreListOptions | undefined } = {};
    const backend = makeMemoryBackend();
    return Object.assign(
      {
        ...backend,
        async list(options?: StoreListOptions): Promise<ListObjectsResult> {
          seen.options = options;
          return res;
        },
      },
      { seen },
    );
  }

  it("strips the store prefix from delimitedPrefixes as well as from keys", async () => {
    const backend = listingBackend({
      objects: [{ key: "tenant-a/report.txt", size: 1, etag: "e", httpEtag: '"e"', uploaded: new Date("2026-01-01") }],
      truncated: false,
      delimitedPrefixes: ["tenant-a/invoices/", "tenant-a/logs/"],
    });
    const store = createObjectStore(backend, { prefix: "tenant-a" });
    const res = await store.list({ delimiter: "/" });
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.objects.map((o) => o.key)).toEqual(["report.txt"]);
    expect(res.data.delimitedPrefixes).toEqual(["invoices/", "logs/"]);
  });

  it("forwards the caller's list options", async () => {
    const backend = listingBackend({ objects: [], truncated: false });
    const store = createObjectStore(backend);
    await store.list({ delimiter: "/", limit: 10 });
    expect(backend.seen.options?.delimiter).toBe("/");
    expect(backend.seen.options?.limit).toBe(10);
  });
});

describe("createObjectStore — a prefixed store beside another's keys, over createR2Backend(createFakeR2())", () => {
  const SEEDED = { "tenant-a/1.txt": "a1", "tenant-a/2.txt": "a2", "tenant-a/sub/3.txt": "a3", "tenant-ab/1.txt": "ab1", "tenant-b/1.txt": "b1" };
  const openTenant = () => {
    const bucket = createFakeR2(SEEDED);
    return { bucket, store: createObjectStore(createR2Backend(bucket), { prefix: "tenant-a" }) };
  };

  it("lists its own keys alone, with and without a caller's prefix", async () => {
    const { store } = openTenant();
    const all = await store.list();
    expect(all.ok && all.data.objects.map((o) => o.key)).toEqual(["1.txt", "2.txt", "sub/3.txt"]);
    const nested = await store.list({ prefix: "sub/" });
    expect(nested.ok && nested.data.objects.map((o) => o.key)).toEqual(["sub/3.txt"]);
  });

  it("pages by the caller's limit and the cursor it answered", async () => {
    const { store } = openTenant();
    const first = await store.list({ limit: 2 });
    if (!first.ok) throw first.error;
    expect([first.data.objects.map((o) => o.key), first.data.truncated]).toEqual([["1.txt", "2.txt"], true]);
    expect(first.data.cursor).toBeString();
    const rest = await store.list({ limit: 2, cursor: first.data.cursor! });
    expect(rest.ok && [rest.data.objects.map((o) => o.key), rest.data.truncated]).toEqual([["sub/3.txt"], false]);
  });

  it("answers the unprefixed key from put and head, and keeps the metadata", async () => {
    const { bucket, store } = openTenant();
    const put = await store.put("new.txt", "x", { metadata: { owner: "u1" } });
    expect(put.ok && [put.data.key, put.data.metadata]).toEqual(["new.txt", { owner: "u1" }]);
    expect((await bucket.head("tenant-a/new.txt"))?.customMetadata).toEqual({ owner: "u1" });
    const head = await store.head("new.txt");
    expect(head.ok && [head.data?.key, head.data?.metadata]).toEqual(["new.txt", { owner: "u1" }]);
  });

  it("deletes its own key and leaves another store's of the same name", async () => {
    const { bucket, store } = openTenant();
    expect((await store.delete("1.txt")).ok).toBe(true);
    expect((await bucket.list()).objects.map((o) => o.key)).toEqual(["tenant-a/2.txt", "tenant-a/sub/3.txt", "tenant-ab/1.txt", "tenant-b/1.txt"]);
  });
});

describe("createObjectStore — get re-keying does not consume the body", () => {
  function bodyBackend(key: string): { backend: ObjectStorageBackend; reads: { body: number } } {
    const reads = { body: 0 };
    let used = false;
    const stream = new ReadableStream();
    const obj: ObjectBody = {
      key,
      size: 5,
      etag: "e",
      httpEtag: '"e"',
      uploaded: new Date("2026-01-01"),
      get body() {
        reads.body += 1;
        return stream;
      },
      get bodyUsed() {
        return used;
      },
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      text: () => {
        used = true;
        return Promise.resolve("hello");
      },
      blob: () => Promise.resolve(new Blob([])),
    };
    const backend: ObjectStorageBackend = {
      ...makeMemoryBackend(),
      async get() {
        return obj;
      },
    };
    return { backend, reads };
  }

  it("reports bodyUsed after a read, with a store prefix set", async () => {
    const { backend } = bodyBackend("tenant-a/file.txt");
    const store = createObjectStore(backend, { prefix: "tenant-a" });
    const res = await store.get("file.txt");
    if (!res.ok || res.data === null) throw new Error("expected an object");
    expect(res.data.key).toBe("file.txt");
    expect(res.data.bodyUsed).toBe(false);
    expect(await res.data.text()).toBe("hello");
    expect(res.data.bodyUsed).toBe(true);
  });

  it("reports bodyUsed after a read with no prefix", async () => {
    const { backend } = bodyBackend("file.txt");
    const store = createObjectStore(backend);
    const res = await store.get("file.txt");
    if (!res.ok || res.data === null) throw new Error("expected an object");
    expect(await res.data.text()).toBe("hello");
    expect(res.data.bodyUsed).toBe(true);
  });

  it("reads the body getter zero times while re-keying", async () => {
    const { backend, reads } = bodyBackend("tenant-a/file.txt");
    const store = createObjectStore(backend, { prefix: "tenant-a" });
    const res = await store.get("file.txt");
    if (!res.ok) throw new Error("expected ok");
    expect(reads.body).toBe(0);
  });
});

describe("createObjectStore — sha256 upload verification over createR2Backend(createFakeR2())", () => {
  const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

  it("refuses a body whose digest does not match and leaves the key absent", async () => {
    const store = createObjectStore(createR2Backend(createFakeR2()));
    const res = await store.put("doc.txt", "hellO", { sha256: HELLO_SHA256 });
    if (res.ok) throw new Error("expected the mismatching body to be refused");
    expect({ name: res.error.name, code: (res.error as Error & { code?: unknown }).code }).toEqual({ name: "R2Error", code: 10037 });
    expect(await store.head("doc.txt")).toEqual({ ok: true, data: null });
  });

  it("keeps the prior object when a mismatching body targets an existing key", async () => {
    const store = createObjectStore(createR2Backend(createFakeR2({ "doc.txt": "original" })));
    const res = await store.put("doc.txt", "hellO", { sha256: HELLO_SHA256 });
    expect(res.ok).toBe(false);
    const got = await store.get("doc.txt");
    if (!got.ok || got.data === null) throw new Error("expected the original object");
    expect(await got.data.text()).toBe("original");
  });

  const matching: { label: string; sha256: string | Uint8Array }[] = [
    { label: "lowercase hex", sha256: HELLO_SHA256 },
    { label: "uppercase hex", sha256: HELLO_SHA256.toUpperCase() },
    { label: "Uint8Array", sha256: hexToBytes(HELLO_SHA256) },
  ];

  for (const { label, sha256 } of matching) {
    it(`stores a body whose digest matches, given as ${label}`, async () => {
      const store = createObjectStore(createR2Backend(createFakeR2()));
      const res = await store.put("doc.txt", "hello", { sha256 });
      expect(res.ok).toBe(true);
      const got = await store.get("doc.txt");
      if (!got.ok || got.data === null) throw new Error("expected the stored object");
      expect(await got.data.text()).toBe("hello");
    });
  }
});

describe("createObjectStore — a delete past R2's 1,000 keys", () => {
  const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);

  function countingBucket(failAt?: number) {
    const inner = createFakeR2(Object.fromEntries(keys.map((key) => [key, ""])));
    const sizes: number[] = [];
    const bucket = {
      ...inner,
      delete: async (named: string | string[]) => {
        sizes.push(named.length);
        if (sizes.length === failAt) throw new Error("R2 is unavailable");
        await inner.delete(named);
      },
    } as ReturnType<typeof createFakeR2>;
    return { bucket, sizes, store: createObjectStore(createR2Backend(bucket)) };
  }

  it("sends batches of at most 1,000 and leaves no key", async () => {
    const { bucket, sizes, store } = countingBucket();
    expect((await store.delete(keys)).ok).toBe(true);
    expect([sizes, (await bucket.list()).objects]).toEqual([[1000, 1000, 500], []]);
  });

  it("answers a later batch's failure as the error, and the same call then finishes", async () => {
    const { bucket, sizes, store } = countingBucket(2);
    const failed = await store.delete(keys);
    expect([failed.ok, failed.ok ? "" : failed.error.message, sizes]).toEqual([false, "R2 is unavailable", [1000, 1000]]);
    expect((await store.delete(keys)).ok).toBe(true);
    expect((await bucket.list()).objects).toEqual([]);
  });
});
