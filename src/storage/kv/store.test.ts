import { describe, expect, it, spyOn } from "bun:test";

import { createLogger } from "../../logging/logger";
import type { LogRecord } from "../../logging/types";
import type { Result } from "../../result/types";
import { createFakeKV } from "../../testing/fakes";
import { createBytesCodec, createTextCodec } from "./codec";
import { createKVStore } from "./store";
import type { KVListResult, KVNamespace, KVStore, KVCodec } from "./types";

function copyOut(value: string | ArrayBuffer): string | ArrayBuffer {
  return typeof value === "string" ? value : value.slice(0);
}

function createFakeCopyingKV(): KVNamespace & { _store: Map<string, { value: string | ArrayBuffer; metadata?: unknown }> } {
  const _store = new Map<string, { value: string | ArrayBuffer; metadata?: unknown }>();

  const ns = {
    get(key: string, opts: { type: "text" | "arrayBuffer" }): Promise<string | ArrayBuffer | null> {
      const entry = _store.get(key);
      if (!entry) return Promise.resolve(null);
      if (opts.type === "arrayBuffer") return Promise.resolve(copyOut(entry.value) as ArrayBuffer);
      return Promise.resolve(entry.value as string);
    },
    getWithMetadata(key: string, _opts: { type: "text" | "arrayBuffer" }): Promise<{ value: string | ArrayBuffer | null; metadata: unknown }> {
      const entry = _store.get(key);
      if (!entry) return Promise.resolve({ value: null, metadata: null });
      return Promise.resolve({ value: copyOut(entry.value), metadata: entry.metadata ?? null });
    },
    put(key: string, value: string | ArrayBuffer, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void> {
      _store.set(key, { value, metadata: opts?.metadata });
      return Promise.resolve();
    },
    delete(key: string): Promise<void> {
      _store.delete(key);
      return Promise.resolve();
    },
    list(opts?: { prefix?: string }): Promise<KVListResult> {
      const pfx = opts?.prefix ?? "";
      const keys = [..._store.keys()].filter((k) => k.startsWith(pfx)).map((name) => ({ name, metadata: _store.get(name)?.metadata }));
      return Promise.resolve({ keys, list_complete: true });
    },
    _store,
  } as unknown as KVNamespace & { _store: typeof _store };

  return ns;
}

describe("createKVStore — basic get/set/delete", () => {
  it("returns null for a missing key", async () => {
    const store = createKVStore(createFakeCopyingKV());
    const res = await store.get("missing");
    expect(res).toEqual({ ok: true, data: null });
  });

  it("stores and retrieves a JSON value", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore<{ name: string }>(stub);
    await store.set("u1", { name: "Alice" });
    const res = await store.get("u1");
    expect(res).toEqual({ ok: true, data: { name: "Alice" } });
  });

  it("deletes a key", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore(stub);
    await store.set("k", "v");
    await store.delete("k");
    const res = await store.get("k");
    expect(res).toEqual({ ok: true, data: null });
  });
});

describe("createKVStore — prefix round-trip", () => {
  it("prepends prefix to stored keys", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore(stub, { prefix: "sess" });
    await store.set("abc", "data");
    expect(stub._store.has("sess||abc")).toBe(true);
  });

  it("refuses an empty prefix, which would silently write bare keys into a shared keyspace", () => {
    expect(() => createKVStore(createFakeCopyingKV(), { prefix: "" })).toThrow("createKVStore: `prefix` must not be an empty string");
  });

  it("strips prefix from list results", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore(stub, { prefix: "sess" });
    await store.set("a", "1");
    await store.set("b", "2");
    const res = await store.list();
    expect(res.ok ? res.data.keys.map((k) => k.name).sort() : null).toEqual(["a", "b"]);
  });
});

describe("createKVStore — a prefixed store beside another's keys", () => {
  const SEEDED = { "a||1": '"a1"', "a||2": '"a2"', "a||3": '"a3"', "ab||1": '"ab1"', "b||1": '"b1"', loose: '"loose"' };

  it("lists its own keys alone", async () => {
    const res = await createKVStore(createFakeKV(SEEDED), { prefix: "a" }).list();
    expect(res.ok && [res.data.keys.map((key) => key.name), res.data.complete]).toEqual([["1", "2", "3"], true]);
  });

  it("pages by the caller's limit and the cursor it answered", async () => {
    const store = createKVStore(createFakeKV(SEEDED), { prefix: "a" });
    const first = await store.list({ limit: 2 });
    if (!first.ok) throw first.error;
    expect([first.data.keys.map((key) => key.name), first.data.complete]).toEqual([["1", "2"], false]);
    expect(first.data.cursor).toBeString();
    const rest = await store.list({ limit: 2, cursor: first.data.cursor! });
    expect(rest.ok && [rest.data.keys.map((key) => key.name), rest.data.complete]).toEqual([["3"], true]);
  });

  it("lists the metadata a key was written with", async () => {
    const store = createKVStore<string>(createFakeKV(SEEDED), { prefix: "a" });
    await store.set("new", "x", { metadata: { owner: "u1" } });
    const res = await store.list({ prefix: "new" });
    expect(res.ok && res.data.keys).toEqual([{ name: "new", metadata: { owner: "u1" } }]);
  });

  it("deletes its own key and leaves another store's of the same name", async () => {
    const kv = createFakeKV(SEEDED);
    expect((await createKVStore(kv, { prefix: "a" }).delete("1")).ok).toBe(true);
    expect((await kv.list()).keys.map((key) => key.name)).toEqual(["ab||1", "a||2", "a||3", "b||1", "loose"]);
  });
});

describe("createKVStore — getOrSet (cache-aside)", () => {
  it("calls factory only on a miss, not on a hit", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore<number>(stub);
    let calls = 0;
    const factory = async () => {
      calls++;
      return 99;
    };

    const first = await store.getOrSet("counter", factory, { ttl: 60 });
    expect(first).toEqual({ ok: true, data: 99 });
    expect(calls).toBe(1);

    const second = await store.getOrSet("counter", factory, { ttl: 60 });
    expect(second).toEqual({ ok: true, data: 99 });
    expect(calls).toBe(1);
  });
});

describe("createKVStore — getOrSet when the cache write fails", () => {
  const recording = (): { logger: ReturnType<typeof createLogger>; records: LogRecord[] } => {
    const records: LogRecord[] = [];
    return { records, logger: createLogger("storage/kv", { minLevel: "warn", channels: [{ write: (record) => void records.push(record) }] }) };
  };
  const logged = (records: LogRecord[]) => records.map(({ level, message, data }) => ({ level, message, data }));

  it("answers the factory's value, and logs one record without the key or the value", async () => {
    const { logger, records } = recording();
    const kv = createFakeKV();
    kv.put = () => Promise.reject(new Error("KV PUT failed: 429 Too Many Requests for sess_7f3a"));

    expect(await createKVStore<string>(kv, { logger }).getOrSet("sess_7f3a", () => "made")).toEqual({ ok: true, data: "made" });
    expect(logged(records)).toEqual([{ level: "warn", message: "kv.write-error", data: { thrown: "Error" } }]);
  });

  it("answers a value its codec cannot encode, and logs that write too", async () => {
    const { logger, records } = recording();

    expect(await createKVStore<unknown>(createFakeKV(), { logger }).getOrSet("k", () => 1n)).toEqual({ ok: true, data: 1n });
    expect(logged(records)).toEqual([{ level: "warn", message: "kv.write-error", data: { thrown: "TypeError" } }]);
  });

  it("still answers an error, and writes nothing, when the factory throws", async () => {
    const { logger, records } = recording();
    const kv = createFakeKV();
    const answer = await createKVStore<string>(kv, { logger }).getOrSet("k", () => {
      throw new Error("origin down");
    });

    expect(answer).toMatchObject({ ok: false, error: { message: "origin down" } });
    expect([records, (await kv.list()).keys]).toEqual([[], []]);
  });
});

describe("createKVStore — expiry and metadata reach the binding", () => {
  const START_MS = 1_800_000_000_000;

  function clockedStore(options?: { defaultTtl?: number }): { store: KVStore<string>; advance: (seconds: number) => void } {
    let now = START_MS;
    const store = createKVStore<string>(createFakeKV(undefined, { now: () => now }), { prefix: "app", ...options });
    return { store, advance: (seconds) => (now += seconds * 1000) };
  }

  async function readAt(seconds: number, options: { defaultTtl?: number }, write: (store: KVStore<string>) => Promise<unknown>) {
    const { store, advance } = clockedStore(options);
    await write(store);
    advance(seconds - 1);
    const before = await store.get("k");
    advance(1);
    return { before, after: await store.get("k") };
  }

  it("expires a write after its ttl", async () => {
    expect(await readAt(120, {}, (store) => store.set("k", "v", { ttl: 120 }))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("expires a write that names no ttl after the store's defaultTtl", async () => {
    expect(await readAt(300, { defaultTtl: 300 }, (store) => store.set("k", "v"))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("lets a write's own ttl win over the store's defaultTtl", async () => {
    expect(await readAt(90, { defaultTtl: 3600 }, (store) => store.set("k", "v", { ttl: 90 }))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("expires a write at its absolute expiration", async () => {
    const expiration = START_MS / 1000 + 600;
    expect(await readAt(600, {}, (store) => store.set("k", "v", { expiration }))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("lets a write's own expiration win over a longer defaultTtl", async () => {
    const expiration = START_MS / 1000 + 600;
    expect(await readAt(600, { defaultTtl: 2_592_000 }, (store) => store.set("k", "v", { expiration }))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("sends the binding an expiration alone where the store has a defaultTtl", async () => {
    const kv = createFakeKV(undefined, { now: () => START_MS });
    const put = spyOn(kv, "put");
    const store = createKVStore<string>(kv, { defaultTtl: 3600 });
    const expiration = START_MS / 1000 + 600;
    await store.set("a", "v", { expiration });
    await store.getOrSet("b", () => "v", { expiration });
    expect(put.mock.calls.map(([, , options]) => options)).toEqual([{ expiration }, { expiration }]);
  });

  it("refuses a write that names both ttl and expiration, storing nothing and running no factory", async () => {
    const { store } = clockedStore();
    const both = { ttl: 120, expiration: START_MS / 1000 + 600 };
    let made = 0;
    const factory = (): string => `made ${++made}`;
    for (const res of [await store.set("k", "v", both), await store.getOrSet("k", factory, both)]) {
      expect(res).toMatchObject({ ok: false, error: { message: expect.stringMatching(/`ttl`.*`expiration`/) } });
    }
    expect({ made, stored: await store.get("k") }).toEqual({ made: 0, stored: { ok: true, data: null } });
  });

  it("expires a getOrSet fill after its ttl", async () => {
    expect(await readAt(75, {}, (store) => store.getOrSet("k", () => "v", { ttl: 75 }))).toEqual({
      before: { ok: true, data: "v" },
      after: { ok: true, data: null },
    });
  });

  it("stores a write's metadata beside its value", async () => {
    const { store } = clockedStore();
    await store.set("k", "v", { metadata: { source: "admin" } });

    expect(await store.getWithMeta<{ source: string }>("k")).toEqual({ ok: true, data: { value: "v", metadata: { source: "admin" } } });
  });
});

describe("createKVStore — session use-case smoke test", () => {
  it("sets, reads, and deletes a session entry", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore<{ userId: string }>(stub, { prefix: "session" });

    await store.set("sid-1", { userId: "u42" }, { ttl: 3600 });
    const hit = await store.get("sid-1");
    expect(hit).toEqual({ ok: true, data: { userId: "u42" } });

    await store.delete("sid-1");
    const miss = await store.get("sid-1");
    expect(miss).toEqual({ ok: true, data: null });
  });
});

describe("createKVStore — log-sink write smoke test", () => {
  it("appends a log entry as a text-codec value", async () => {
    const stub = createFakeCopyingKV();
    const store = createKVStore<string>(stub, { codec: createTextCodec() });
    await store.set("log:2026-01-01", "event happened");
    const res = await store.get("log:2026-01-01");
    expect(res).toEqual({ ok: true, data: "event happened" });
  });
});

describe("createKVStore — createBytesCodec round-trip", () => {
  it("stores only the subarray window, not its backing buffer", async () => {
    const store = createKVStore<Uint8Array>(createFakeKV(), { codec: createBytesCodec() });
    await store.set("blob", new Uint8Array([1, 2, 3, 4, 5, 6]).subarray(2, 4));
    const res = await store.get("blob");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Array.from(res.data ?? [])).toEqual([3, 4]);
  });

  it("stores a whole-buffer Uint8Array unchanged", async () => {
    const store = createKVStore<Uint8Array>(createFakeKV(), { codec: createBytesCodec() });
    await store.set("blob", new Uint8Array([1, 2, 3, 4, 5, 6]));
    const res = await store.get("blob");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Array.from(res.data ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  for (const [label, makeNs] of [
    ["makeKVStub", createFakeCopyingKV],
    ["createFakeKV", createFakeKV],
  ] as const) {
    it(`${label}: mutating a retrieved value does not change what the next read returns`, async () => {
      const store = createKVStore<Uint8Array>(makeNs(), { codec: createBytesCodec() });
      await store.set("blob", new Uint8Array([1, 2, 3]));

      const first = await store.get("blob");
      expect(first.ok).toBe(true);
      if (!first.ok || !first.data) return;
      first.data[0] = 99;

      const second = await store.get("blob");
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(Array.from(second.data ?? [])).toEqual([1, 2, 3]);
    });
  }
});

describe("createKVStore() logging", () => {
  it("keeps the debug miss off the console when no logger is passed", async () => {
    const written = spyOn(console, "log").mockImplementation(() => {});
    try {
      const store = createKVStore(createFakeCopyingKV());
      await store.getOrSet("absent", () => "value");
      expect(written).not.toHaveBeenCalled();
    } finally {
      written.mockRestore();
    }
  });

  it("writes a decode failure to the console at warn when no logger is passed", async () => {
    const written = spyOn(console, "log").mockImplementation(() => {});
    try {
      const kv = createFakeCopyingKV();
      await kv.put("broken", "{not json");
      await createKVStore(kv).get("broken");
      const lines = written.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
      expect(lines.map(({ level, prefix, message }) => ({ level, prefix, message }))).toEqual([
        { level: "warn", prefix: "storage/kv", message: "kv.decode-error" },
      ]);
    } finally {
      written.mockRestore();
    }
  });

  it("records the miss on a logger the caller passes", async () => {
    const records: LogRecord[] = [];
    const logger = createLogger("storage/kv", { channels: [{ write: (record) => void records.push(record) }] });
    const store = createKVStore(createFakeCopyingKV(), { logger });

    await store.getOrSet("absent", () => "value");

    expect(records.map((record) => record.message)).toEqual(["kv.miss"]);
  });

  it("records a decode failure by the error's name alone", async () => {
    const records: LogRecord[] = [];
    const logger = createLogger("storage/kv", { channels: [{ write: (record) => void records.push(record) }] });
    const kv = createFakeCopyingKV();
    await kv.put("broken", "{not json");
    const store = createKVStore(kv, { logger });

    const res = await store.get("broken");

    expect(res.ok).toBe(false);
    expect(records.map(({ message, data }) => ({ message, data }))).toEqual([{ message: "kv.decode-error", data: { thrown: "SyntaxError" } }]);
  });

  for (const [read, call] of [
    ["getWithMeta", (store: KVStore<unknown>) => store.getWithMeta("broken")],
    ["getOrSet", (store: KVStore<unknown>) => store.getOrSet("broken", () => "unused")],
  ] as const) {
    it(`records a decode failure through ${read}, as through get`, async () => {
      const records: LogRecord[] = [];
      const logger = createLogger("storage/kv", { channels: [{ write: (record) => void records.push(record) }] });
      const kv = createFakeCopyingKV();
      await kv.put("broken", "{not json");

      const res = await call(createKVStore(kv, { logger }));

      expect(res.ok).toBe(false);
      expect(records.map(({ message, data }) => ({ message, data }))).toEqual([{ message: "kv.decode-error", data: { thrown: "SyntaxError" } }]);
    });
  }

  it("keeps the key and every fragment of the stored value out of the miss and decode-error records", async () => {
    const sessionKey = "sess_7f3a9c2e4b1d";
    const storedValue = "{secret-token-QX81";
    const records: LogRecord[] = [];
    const logger = createLogger("storage/kv", { channels: [{ write: (record) => void records.push(record) }] });
    const kv = createFakeCopyingKV();
    // Quotes its input in the error message, as V8's JSON.parse does and Bun's does not.
    const quotingCodec: KVCodec<string> = {
      type: "text",
      encode: (value) => value,
      decode: (raw) => {
        throw new SyntaxError(`Unexpected token in "${String(raw)}"`);
      },
    };
    const store = createKVStore(kv, { logger, prefix: "sessions", codec: quotingCodec });

    await store.getOrSet("sess_absent_5e6f", () => "value");
    await kv.put(`sessions||${sessionKey}`, storedValue);
    await store.get(sessionKey);

    expect(records.map((record) => record.message)).toEqual(["kv.miss", "kv.decode-error"]);
    const serialized = JSON.stringify(records);
    for (const fragment of [sessionKey, "sess_absent_5e6f", "secret", "token", "QX81"]) {
      expect(serialized).not.toContain(fragment);
    }
  });
});

describe("createKVStore — a key and a prefix cannot meet across the || separator", () => {
  const leadingPipe = 'KV key must not start with "|"';
  const badPrefix = (prefix: string) => `createKVStore: \`prefix\` must not contain "||" or end with "|": ${prefix}`;

  async function storedNames(kv: KVNamespace): Promise<string[]> {
    return (await kv.list()).keys.map((key) => key.name);
  }

  it("refuses the prefix `a|` that would let store `a` read store `a|`'s key `x` back as its own `|x`", async () => {
    const kv = createFakeKV();
    const outer = createKVStore(kv, { prefix: "a" });
    expect(() => createKVStore(kv, { prefix: "a|" })).toThrow(badPrefix("a|"));
    await kv.put("a||x", '"secret"');
    const read = await outer.get("|x");
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.message).toBe(leadingPipe);
  });

  const REFUSED_PREFIXES: { prefix: string; shape: string }[] = [
    { prefix: "a|", shape: "ends with a single |" },
    { prefix: "|", shape: "is a lone |" },
    { prefix: "a||b", shape: "holds the separator inside" },
    { prefix: "||", shape: "is the separator alone" },
    { prefix: "a|||", shape: "ends with the separator and one more |" },
  ];

  for (const { prefix, shape } of REFUSED_PREFIXES) {
    it(`refuses at construction a prefix that ${shape}: ${JSON.stringify(prefix)}`, () => {
      expect(() => createKVStore(createFakeKV(), { prefix })).toThrow(badPrefix(prefix));
    });
  }

  const ADMITTED_PREFIXES: { prefix: string; stored: string }[] = [
    { prefix: "sess", stored: "sess||k" },
    { prefix: "tenant:42", stored: "tenant:42||k" },
    { prefix: "a|b", stored: "a|b||k" },
    { prefix: "|a", stored: "|a||k" },
  ];

  for (const { prefix, stored } of ADMITTED_PREFIXES) {
    it(`admits the prefix ${JSON.stringify(prefix)} and stores its key under ${JSON.stringify(stored)}`, async () => {
      const kv = createFakeKV();
      const store = createKVStore<string>(kv, { prefix });
      expect(await store.set("k", "v")).toEqual({ ok: true, data: undefined });
      expect(await storedNames(kv)).toEqual([stored]);
      expect(await store.get("k")).toEqual({ ok: true, data: "v" });
    });
  }

  const OPERATIONS: { op: string; run: (store: KVStore<string>, key: string) => Promise<Result<unknown>> }[] = [
    { op: "get", run: (store, key) => store.get(key) },
    { op: "getWithMeta", run: (store, key) => store.getWithMeta(key) },
    { op: "set", run: (store, key) => store.set(key, "v") },
    { op: "delete", run: (store, key) => store.delete(key) },
    { op: "getOrSet", run: (store, key) => store.getOrSet(key, () => "made") },
  ];

  const unreachable = new Proxy({} as KVNamespace, {
    get: (_target, method) => () => {
      throw new Error(`the binding's ${String(method)} was called`);
    },
  });

  for (const { op, run } of OPERATIONS) {
    for (const prefix of ["a", undefined]) {
      it(`${op} refuses a key starting with | or holding || ${prefix ? "under a prefix" : "with no prefix"}, without calling the binding`, async () => {
        const store = createKVStore<string>(unreachable, prefix ? { prefix } : undefined);
        const refusals = [await run(store, "|x"), await run(store, "x||y")].map((res) => (res.ok ? null : res.error.message));
        expect(refusals).toEqual([leadingPipe, 'KV key must not contain "||"']);
      });
    }
  }

  it("getOrSet never runs the factory for a refused key", async () => {
    let calls = 0;
    const res = await createKVStore<string>(createFakeKV(), { prefix: "a" }).getOrSet("|x", () => {
      calls += 1;
      return "made";
    });
    expect(res.ok).toBe(false);
    expect(calls).toBe(0);
  });

  it("admits a key holding a single | that does not lead, and one ending with |", async () => {
    const kv = createFakeKV();
    const store = createKVStore<string>(kv, { prefix: "a" });
    await store.set("x|y", "1");
    await store.set("y|", "2");
    expect(await storedNames(kv)).toEqual(["a||x|y", "a||y|"]);
    expect(await store.get("x|y")).toEqual({ ok: true, data: "1" });
    expect(await store.get("y|")).toEqual({ ok: true, data: "2" });
  });

  const REFUSED_LIST_PREFIXES: { listPrefix: string; message: string }[] = [
    { listPrefix: "|x", message: leadingPipe },
    { listPrefix: "|", message: leadingPipe },
    { listPrefix: "x||y", message: 'KV key must not contain "||"' },
  ];

  for (const { listPrefix, message } of REFUSED_LIST_PREFIXES) {
    for (const prefix of ["a", undefined]) {
      it(`list refuses the prefix ${JSON.stringify(listPrefix)} ${prefix ? "under a store prefix" : "with no store prefix"}`, async () => {
        const kv = createFakeKV({ "a||x": '"1"', "a|||x": '"2"' });
        const res = await createKVStore(kv, prefix ? { prefix } : undefined).list({ prefix: listPrefix });
        expect(res.ok).toBe(false);
        if (res.ok) return;
        expect(res.error.message).toBe(message);
      });
    }
  }

  it("list with prefix `|x` under store `a` no longer reaches a name another store wrote as `a|||x...`", async () => {
    const kv = createFakeKV({ "a|||xsecret": '"theirs"', "a||xmine": '"mine"' });
    const store = createKVStore(kv, { prefix: "a" });
    expect((await store.list({ prefix: "|x" })).ok).toBe(false);
    const mine = await store.list({ prefix: "x" });
    expect(mine.ok && mine.data.keys.map((key) => key.name)).toEqual(["xmine"]);
  });

  it("list admits an ordinary prefix, and one ending with | since a key may end with one", async () => {
    const kv = createFakeKV();
    const store = createKVStore<string>(kv, { prefix: "a" });
    await store.set("y|", "1");
    await store.set("y|z", "2");
    await store.set("yz", "3");
    const piped = await store.list({ prefix: "y|" });
    expect(piped.ok && piped.data.keys.map((key) => key.name)).toEqual(["y|", "y|z"]);
    const plain = await store.list({ prefix: "y" });
    expect(plain.ok && plain.data.keys.map((key) => key.name)).toEqual(["yz", "y|", "y|z"]);
  });
});
