import { describe, expect, it } from "bun:test";

import type { KVListResult, KVNamespace } from "../storage/kv/types";
import { createFakeKV } from "../testing/fakes";
import { createKvLogChannel } from "./kv-channel";
import type { KvLogMetadata } from "./types";

interface StubEntry {
  value: string;
  metadata?: unknown;
  expirationTtl?: number;
}

function createFakeKv(): KVNamespace & { _store: Map<string, StubEntry> } {
  const _store = new Map<string, StubEntry>();

  const ns = {
    get(key: string, _opts: { type: string }): Promise<string | null> {
      return Promise.resolve(_store.get(key)?.value ?? null);
    },
    getWithMetadata(key: string, _opts: { type: string }): Promise<{ value: string | null; metadata: unknown }> {
      const entry = _store.get(key);
      return Promise.resolve({ value: entry?.value ?? null, metadata: entry?.metadata ?? null });
    },
    put(key: string, value: string | ArrayBuffer, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void> {
      const entry: StubEntry = { value: value as string };
      if (opts?.metadata !== undefined) entry.metadata = opts.metadata;
      if (opts?.expirationTtl !== undefined) entry.expirationTtl = opts.expirationTtl;
      _store.set(key, entry);
      return Promise.resolve();
    },
    delete(key: string): Promise<void> {
      _store.delete(key);
      return Promise.resolve();
    },
    list<M = unknown>(opts?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult<M>> {
      const pfx = opts?.prefix ?? "";
      const keys = [..._store.keys()]
        .filter((k) => k.startsWith(pfx))
        .sort()
        .map((name) => ({ name, metadata: _store.get(name)?.metadata as M }));
      return Promise.resolve({ keys, list_complete: true });
    },
    _store,
  } as unknown as KVNamespace & { _store: Map<string, StubEntry> };

  return ns;
}

function createFakeDeferredDeleteKv(): KVNamespace & { _store: Map<string, StubEntry>; calls: string[]; releaseDeletes: () => void } {
  const base = createFakeKv();
  const calls: string[] = [];
  const parked: Array<() => void> = [];

  return {
    ...base,
    put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void> {
      calls.push("put");
      return base.put(key, value, opts);
    },
    list<M = unknown>(opts?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult<M>> {
      calls.push("list");
      return base.list<M>(opts);
    },
    delete(key: string): Promise<void> {
      calls.push("delete");
      return new Promise<void>((resolve) => {
        parked.push(() => {
          void base.delete(key);
          resolve();
        });
      });
    },
    releaseDeletes(): void {
      for (const release of parked.splice(0)) release();
    },
    calls,
  } as unknown as KVNamespace & { _store: Map<string, StubEntry>; calls: string[]; releaseDeletes: () => void };
}

function flushMicrotasks(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function makeRecord(
  overrides?: Partial<{
    level: "debug" | "info" | "warn" | "error";
    prefix: string;
    message: string;
    timestamp: string;
    data: Record<string, unknown>;
  }>,
) {
  return { level: "info" as const, prefix: "test", message: "hello", timestamp: "2026-05-31T10:00:00.000Z", ...overrides };
}

class RedactingSession {
  readonly id: string;
  readonly token: string;

  constructor(id: string, token: string) {
    this.id = id;
    this.token = token;
  }

  toJSON(): Record<string, unknown> {
    return { id: this.id };
  }
}

function makeMeta(overrides?: Partial<KvLogMetadata>): KvLogMetadata {
  return { level: "info", prefix: "svc", message: "test message", timestamp: "2026-05-31T10:00:00.000Z", ...overrides };
}

function logKey(iso: string, rand: string, prefix = "logs"): string {
  return `${prefix}||${String(999_999_999_999_999 - Date.parse(iso)).padStart(15, "0")}||${rand}`;
}

describe("createKvLogChannel — write", () => {
  it("stores a time-ordered key under the prefix", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord());

    const keys = [...stub._store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^logs\|\|998219778399999\|\|[0-9a-f]{8}$/);
  });

  it("stores the serialized LogRecord as the value", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const record = makeRecord({ message: "stored" });

    await channel.write(record);

    const entry = [...stub._store.values()][0]!;
    expect(JSON.parse(entry.value)).toMatchObject({ message: "stored", level: "info" });
  });

  it("applies expirationTtl from defaultTtl option", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", defaultTtl: 300, purgeProbability: 0 });

    await channel.write(makeRecord());

    const entry = [...stub._store.values()][0]!;
    expect(entry.expirationTtl).toBe(300);
  });

  it("expires a record after seven days by default", async () => {
    const stub = createFakeKv();
    await createKvLogChannel(stub, { purgeProbability: 0 }).write(makeRecord());
    expect([...stub._store.values()].map((entry) => entry.expirationTtl)).toEqual([604_800]);
  });

  it("stores metadata with level, prefix, message, timestamp", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ level: "warn", prefix: "svc", message: "watch out" }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(meta.level).toBe("warn");
    expect(meta.prefix).toBe("svc");
    expect(meta.message).toBe("watch out");
    expect(meta.timestamp).toBe("2026-05-31T10:00:00.000Z");
  });

  it("includes requestId in metadata when present in record.data", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ data: { requestId: "req-abc", other: 1 } }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(meta.requestId).toBe("req-abc");
  });

  it("keeps metadata inside KV's 1024 serialized bytes when every character expands sixfold", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ message: "\u0001".repeat(256), prefix: "\u0001".repeat(128), data: { requestId: "\u0001".repeat(64) } }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(new TextEncoder().encode(JSON.stringify(meta)).length).toBeLessThanOrEqual(1024);
    expect(meta.message?.length ?? 0).toBeLessThan(256);
  });

  it("empties the message before it shortens the prefix, and keeps the request id and timestamp whole", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const wide = (count: number) => "\u0001".repeat(count);

    await channel.write(makeRecord({ message: wide(256), prefix: wide(128), timestamp: wide(64), data: { requestId: wide(64) } }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(meta.message).toBe("");
    expect(meta.prefix).toBe(wide(30));
    expect(meta.requestId).toBe(wide(64));
    expect(meta.timestamp).toBe(wide(64));
  });

  it("keeps an oversized timestamp to its first 64 code points, never splitting an astral character", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ timestamp: "😀a".repeat(1000) }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(new TextEncoder().encode(JSON.stringify(meta)).length).toBeLessThanOrEqual(1024);
    expect(meta.timestamp).toBe("😀a".repeat(32));
  });

  it("omits requestId from metadata when absent in record.data", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord());

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect("requestId" in meta).toBe(false);
  });
});

describe("createKvLogChannel — purge", () => {
  it("keeps the newest maxLogs by exact surviving-key set", async () => {
    const stub = createFakeKv();
    for (let i = 1; i <= 6; i++) {
      stub._store.set(logKey(`2026-05-31T0${i}:00:00.000Z`, "aaa"), { value: "{}" });
    }

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 3, highWater: 4, purgeProbability: 1 });
    await channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" }));

    const remaining = [...stub._store.keys()].sort();
    expect(remaining).toHaveLength(3);
    expect(remaining.slice(1)).toEqual([logKey("2026-05-31T06:00:00.000Z", "aaa"), logKey("2026-05-31T05:00:00.000Z", "aaa")]);
  });

  it("purges past the 1000-key list page when maxLogs is 1000, keeping the newest", async () => {
    const t0 = Date.parse("2026-05-31T00:00:00.000Z");
    const seeded = Array.from({ length: 1250 }, (_, i) => logKey(new Date(t0 + i * 1000).toISOString(), "aaa"));
    const kv = createFakeKV(Object.fromEntries(seeded.map((key) => [key, "{}"])));

    const channel = createKvLogChannel(kv, { prefix: "logs", maxLogs: 1000, purgeProbability: 1 });
    await channel.write(makeRecord({ timestamp: new Date(t0 + 1250 * 1000).toISOString() }));

    const first = await kv.list({ prefix: "logs||" });
    const rest = first.list_complete ? [] : (await kv.list({ prefix: "logs||", cursor: (first as { cursor: string }).cursor })).keys;
    const remaining = [...first.keys, ...rest].map((k) => k.name);
    expect(remaining.length).toBeLessThanOrEqual(1001);
    expect(remaining).not.toContain(seeded[0]);
    expect(remaining).toContain(seeded[1249]);
  });

  it("keeps every entry at exactly highWater, and purges down to maxLogs at one more", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 2, highWater: 4, purgeProbability: 1 });
    const sizes: number[] = [];
    for (let hour = 1; hour <= 5; hour++) {
      await channel.write(makeRecord({ timestamp: `2026-05-31T0${hour}:00:00.000Z` }));
      sizes.push(stub._store.size);
    }
    expect(sizes).toEqual([1, 2, 3, 4, 2]);
  });

  it("purges past 600 entries down to 500 by default", async () => {
    const t0 = Date.parse("2026-05-31T00:00:00.000Z");
    const stub = createFakeKv();
    for (let i = 0; i < 599; i++) stub._store.set(logKey(new Date(t0 + i * 1000).toISOString(), "aaa"), { value: "{}" });
    const channel = createKvLogChannel(stub, { purgeProbability: 1 });
    const sizes: number[] = [];
    for (const i of [599, 600]) {
      await channel.write(makeRecord({ timestamp: new Date(t0 + i * 1000).toISOString() }));
      sizes.push(stub._store.size);
    }
    expect(sizes).toEqual([600, 500]);
  });

  it("passes a numeric limit to kv.list during purge (bounded page)", async () => {
    let capturedListOpts: { prefix?: string; limit?: number } | undefined;

    const baseStub = createFakeKv();
    for (let i = 1; i <= 6; i++) {
      const ts = `2026-05-31T0${i}:00:00.000Z`;
      baseStub._store.set(logKey(ts, "aaa"), { value: "{}" });
    }

    const originalList = baseStub.list.bind(baseStub);
    const trackingKv = {
      ...baseStub,
      list(opts?: { prefix?: string; limit?: number; cursor?: string }) {
        capturedListOpts = opts;
        return originalList(opts);
      },
    } as unknown as KVNamespace & { _store: Map<string, StubEntry> };

    const channel = createKvLogChannel(trackingKv, { prefix: "logs", maxLogs: 3, highWater: 4, purgeProbability: 1 });
    await channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" }));

    expect(typeof capturedListOpts?.limit).toBe("number");
    expect(capturedListOpts?.limit).toBe(1000);
  });

  it("write does not settle until a selected purge settles", async () => {
    const stub = createFakeDeferredDeleteKv();
    for (let i = 1; i <= 6; i++) {
      stub._store.set(logKey(`2026-05-31T0${i}:00:00.000Z`, "aaa"), { value: "{}" });
    }

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 3, highWater: 4, purgeProbability: 1 });

    let settled = false;
    const write = Promise.resolve(channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" }))).then(() => {
      settled = true;
    });

    await flushMicrotasks();
    expect(stub.calls).toStrictEqual(["put", "list", "delete", "delete", "delete", "delete"]);
    expect(settled).toBe(false);

    stub.releaseDeletes();
    await write;

    expect(settled).toBe(true);
    const remaining = [...stub._store.keys()].sort();
    expect(remaining).toHaveLength(3);
    expect(remaining[0]).toMatch(new RegExp(`^${logKey("2026-05-31T07:00:00.000Z", "[0-9a-f]{8}").replaceAll("|", "\\|")}$`));
    expect(remaining[1]).toBe(logKey("2026-05-31T06:00:00.000Z", "aaa"));
    expect(remaining[2]).toBe(logKey("2026-05-31T05:00:00.000Z", "aaa"));
  });

  it("a failing put still covers the purge, then rejects with the put's own error", async () => {
    const base = createFakeDeferredDeleteKv();
    const stub = {
      ...base,
      put(): Promise<void> {
        base.calls.push("put");
        return Promise.reject(new Error("kv down"));
      },
    } as unknown as typeof base;
    for (let i = 1; i <= 6; i++) {
      stub._store.set(logKey(`2026-05-31T0${i}:00:00.000Z`, "aaa"), { value: "{}" });
    }

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 3, highWater: 4, purgeProbability: 1 });

    const write = Promise.resolve(channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" })));
    let settled = false;
    const watched = write.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    await flushMicrotasks();
    expect(stub.calls).toStrictEqual(["put", "list", "delete", "delete", "delete"]);
    expect(settled).toBe(false);

    stub.releaseDeletes();
    await watched;

    expect(settled).toBe(true);
    await expect(write).rejects.toThrow("kv down");
    expect([...stub._store.keys()].sort()).toStrictEqual([
      logKey("2026-05-31T06:00:00.000Z", "aaa"),
      logKey("2026-05-31T05:00:00.000Z", "aaa"),
      logKey("2026-05-31T04:00:00.000Z", "aaa"),
    ]);
  });

  it("runs every batch past a failed delete, then rejects the write with an AggregateError naming the key", async () => {
    const base = createFakeKv();
    const seeded = Array.from({ length: 25 }, (_, minute) => logKey(`2026-05-01T00:${String(minute).padStart(2, "0")}:00.000Z`, "aaa"));
    for (const key of seeded) base._store.set(key, { value: "{}" });
    const stuck = seeded[24] as string;
    const refusal = new Error("KV delete failed");
    const stub = {
      ...base,
      delete(key: string): Promise<void> {
        return key === stuck ? Promise.reject(refusal) : base.delete(key);
      },
    } as unknown as typeof base;

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 1, highWater: 2, purgeProbability: 1 });
    const outcome = await Promise.resolve(channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" }))).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(outcome).toBeInstanceOf(AggregateError);
    expect((outcome as AggregateError).errors).toEqual([refusal]);
    expect((outcome as AggregateError).message).toBe(`createKvLogChannel: purge could not delete ${stuck}`);
    const remaining = [...base._store.keys()].sort();
    expect(remaining).toHaveLength(2);
    expect(remaining[0]).toMatch(new RegExp(`^${logKey("2026-05-31T07:00:00.000Z", "[0-9a-f]{8}").replaceAll("|", "\\|")}$`));
    expect(remaining[1]).toBe(stuck);
  });

  it("collects a failed delete from each batch into one AggregateError", async () => {
    const base = createFakeKv();
    const seeded = Array.from({ length: 25 }, (_, minute) => logKey(`2026-05-01T00:${String(minute).padStart(2, "0")}:00.000Z`, "aaa"));
    for (const key of seeded) base._store.set(key, { value: "{}" });
    const stuck = [seeded[24] as string, seeded[0] as string];
    const stub = {
      ...base,
      delete(key: string): Promise<void> {
        return stuck.includes(key) ? Promise.reject(new Error(`KV delete failed: ${key}`)) : base.delete(key);
      },
    } as unknown as typeof base;

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 1, highWater: 2, purgeProbability: 1 });
    const outcome = await Promise.resolve(channel.write(makeRecord({ timestamp: "2026-05-31T07:00:00.000Z" }))).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(outcome).toBeInstanceOf(AggregateError);
    expect((outcome as AggregateError).errors.map((error: Error) => error.message)).toEqual(stuck.map((key) => `KV delete failed: ${key}`));
    expect(stuck.map((key) => (outcome as AggregateError).message.includes(key))).toEqual([true, true]);
    expect([...base._store.keys()].filter((key) => seeded.includes(key)).sort()).toEqual([...stuck].sort());
  });

  it("does not purge when purgeProbability is 0", async () => {
    const stub = createFakeKv();
    for (let i = 1; i <= 10; i++) {
      stub._store.set(logKey(`2026-05-31T0${i}:00:00.000Z`, "x"), { value: "{}" });
    }

    const channel = createKvLogChannel(stub, { prefix: "logs", maxLogs: 2, highWater: 3, purgeProbability: 0 });

    await channel.write(makeRecord());

    expect(stub._store.size).toBe(11);
  });
});

describe("createKvLogChannel — read", () => {
  it("returns all rows from KV metadata", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa", "logs"), { value: "{}", metadata: makeMeta({ message: "first" }) });
    stub._store.set(logKey("2026-05-31T11:00:00.000Z", "bbb", "logs"), { value: "{}", metadata: makeMeta({ message: "second" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!();

    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]!.message).toBe("second");
    expect(result.rows[1]!.message).toBe("first");
  });

  it("returns empty rows when KV has no entries", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub);
    const result = await channel.read!();
    expect(result.rows).toHaveLength(0);
    expect(result.complete).toBe(true);
  });

  it("maps KV metadata fields onto LogRow", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa", "logs"), {
      value: "{}",
      metadata: makeMeta({ level: "warn", prefix: "api", message: "slow request", requestId: "req-xyz" }),
    });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!();
    const row = result.rows[0]!;

    expect(row.level).toBe("warn");
    expect(row.prefix).toBe("api");
    expect(row.message).toBe("slow request");
    expect(row.requestId).toBe("req-xyz");
    expect(row.timestamp).toBe("2026-05-31T10:00:00.000Z");
  });

  it("leaves out an entry that carries no metadata", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa"), { value: "{}", metadata: makeMeta({ message: "kept" }) });
    stub._store.set(logKey("2026-05-31T11:00:00.000Z", "bbb"), { value: "{}" });
    stub._store.set(logKey("2026-05-31T12:00:00.000Z", "ccc"), { value: "{}", metadata: null });
    const { rows } = await createKvLogChannel(stub).read!();
    expect(rows.map((row) => row.message)).toEqual(["kept"]);
  });

  it("filters rows by exact level", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ level: "info" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ level: "error" }) });
    stub._store.set(logKey("2026-05-31T10:00:02.000Z", "c", "logs"), { value: "{}", metadata: makeMeta({ level: "warn" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({ level: "error" });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.level).toBe("error");
  });

  it("returns all rows when level is not specified", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ level: "debug" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ level: "error" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({});

    expect(result.rows).toHaveLength(2);
  });

  it("filters by message substring (case-insensitive)", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ message: "Email delivery failed" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ message: "Contact form submitted" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({ q: "email" });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.message).toBe("Email delivery failed");
  });

  it("filters by prefix substring", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ prefix: "contact" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ prefix: "email" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({ q: "contact" });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.prefix).toBe("contact");
  });

  it("filters by requestId substring", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ requestId: "cf-ray-12345" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ requestId: "cf-ray-99999" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({ q: "12345" });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.requestId).toBe("cf-ray-12345");
  });

  it("combines level and text filters", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "logs"), { value: "{}", metadata: makeMeta({ level: "error", message: "failed" }) });
    stub._store.set(logKey("2026-05-31T10:00:01.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ level: "info", message: "failed" }) });
    stub._store.set(logKey("2026-05-31T10:00:02.000Z", "c", "logs"), { value: "{}", metadata: makeMeta({ level: "error", message: "ok" }) });

    const channel = createKvLogChannel(stub);
    const result = await channel.read!({ level: "error", q: "failed" });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.level).toBe("error");
    expect(result.rows[0]!.message).toBe("failed");
  });

  it("read uses the channel's configured prefix (not the default 'logs')", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "a", "app-logs"), { value: "{}", metadata: makeMeta({ message: "in prefix" }) });
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "b", "logs"), { value: "{}", metadata: makeMeta({ message: "outside" }) });

    const channel = createKvLogChannel(stub, { prefix: "app-logs" });
    const result = await channel.read!();

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.message).toBe("in prefix");
  });
});

describe("createKvLogChannel — readEntry", () => {
  it("returns the full stored record for a listed key, including data.stack", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0, persistStack: true });
    await channel.write(makeRecord({ level: "error", message: "client crash", data: { stack: "Error: boom\n  at main.ts:1" } }));

    const key = [...stub._store.keys()][0]!;
    const record = await channel.readEntry!(key);

    expect(record?.level).toBe("error");
    expect(record?.message).toBe("client crash");
    expect(record?.data?.stack).toBe("Error: boom\n  at main.ts:1");
  });

  it("returns null for a missing key", async () => {
    const channel = createKvLogChannel(createFakeKv(), { prefix: "logs" });
    expect(await channel.readEntry!(logKey("2026-05-31T10:00:00.000Z", "none"))).toBeNull();
  });

  it("returns null for a key outside the channel prefix", async () => {
    const stub = createFakeKv();
    stub._store.set("secrets||token", { value: '{"level":"info"}' });

    const channel = createKvLogChannel(stub, { prefix: "logs" });

    expect(await channel.readEntry!("secrets||token")).toBeNull();
  });

  it("returns null when the stored value is not valid JSON", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "bad", "logs"), { value: "not-json" });

    const channel = createKvLogChannel(stub, { prefix: "logs" });

    expect(await channel.readEntry!(logKey("2026-05-31T10:00:00.000Z", "bad"))).toBeNull();
  });
});

describe("createKvLogChannel — oversized message truncation", () => {
  it("truncates message in metadata to 256 characters when message exceeds 256 chars", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const longMessage = "x".repeat(300);

    await channel.write(makeRecord({ message: longMessage }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(meta.message?.length).toBe(256);
    expect(meta.message).toBe("x".repeat(256));
  });

  it("stores the full message in the KV value body even when metadata is truncated", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const longMessage = "y".repeat(300);

    await channel.write(makeRecord({ message: longMessage }));

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { message: string };
    expect(stored.message).toBe(longMessage);
  });

  it("keeps message intact in metadata when message is exactly 256 chars", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const exactMessage = "a".repeat(256);

    await channel.write(makeRecord({ message: exactMessage }));

    const meta = [...stub._store.values()][0]!.metadata as KvLogMetadata;
    expect(meta.message?.length).toBe(256);
    expect(meta.message).toBe(exactMessage);
  });
});

describe("createKvLogChannel — purge error isolation", () => {
  it("write rejects with the listing error when kv.list throws during purge", async () => {
    const throwingKv = {
      ...createFakeKv(),
      async put(_k: string, _v: string, _o: unknown): Promise<void> {
        return Promise.resolve();
      },
      async list(_opts: unknown): Promise<never> {
        throw new Error("KV list failed");
      },
    } as unknown as KVNamespace & { _store: Map<string, StubEntry> };

    const channel = createKvLogChannel(throwingKv, { prefix: "logs", purgeProbability: 1 });

    await expect(channel.write(makeRecord())).rejects.toThrow("KV list failed");
  });
});

describe("createKvLogChannel — stack stripping", () => {
  it("strips a nested data.thrown.stack from the stored JSON by default", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ level: "error", data: { thrown: { type: "Error", detail: "boom", stack: "Error: boom\n  at main.ts:1" } } }));

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { data?: { thrown?: Record<string, unknown> } };
    expect(stored.data?.thrown).toStrictEqual({ type: "Error", detail: "boom" });
    expect(entry.value).not.toContain("stack");
  });

  it("strips a top-level data.stack from the stored JSON by default", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ data: { stack: "Error: boom", requestId: "req-1" } }));

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { data?: Record<string, unknown> };
    expect(stored.data).toStrictEqual({ requestId: "req-1" });
  });

  it("strips stack keys nested inside arrays by default", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(
      makeRecord({
        data: {
          errors: [
            { message: "a", stack: "s1" },
            { message: "b", stack: "s2" },
          ],
        },
      }),
    );

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { data?: { errors?: Array<Record<string, unknown>> } };
    expect(stored.data?.errors).toStrictEqual([{ message: "a" }, { message: "b" }]);
  });

  it("retains data.stack in the stored JSON when persistStack is true", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0, persistStack: true });

    await channel.write(makeRecord({ data: { error: { message: "boom", stack: "Error: boom\n  at main.ts:1" } } }));

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { data?: { error?: Record<string, unknown> } };
    expect(stored.data?.error?.stack).toBe("Error: boom\n  at main.ts:1");
  });

  it("does not mutate the caller's record when stripping stacks", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const record = makeRecord({ data: { error: { message: "boom", stack: "trace" } } });

    await channel.write(record);

    expect((record.data!.error as Record<string, unknown>).stack).toBe("trace");
  });

  it("keeps `stackDepth` and `Stack`, because the strip matches the SerializedError field exactly", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ data: { stackDepth: 3, Stack: "kept" } }));

    const entry = [...stub._store.values()][0]!;
    const stored = JSON.parse(entry.value) as { data?: Record<string, unknown> };
    expect(stored.data).toStrictEqual({ stackDepth: 3, Stack: "kept" });
  });
});

describe("createKvLogChannel — structured value serialization", () => {
  async function storedData(data: Record<string, unknown>, options?: { persistStack?: boolean }): Promise<Record<string, unknown>> {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0, ...options });
    await channel.write(makeRecord({ data }));
    const entry = [...stub._store.values()][0]!;
    return (JSON.parse(entry.value) as { data: Record<string, unknown> }).data;
  }

  it("serializes a Date to its ISO 8601 string", async () => {
    expect(await storedData({ at: new Date("2026-05-31T10:00:00.000Z") })).toStrictEqual({ at: "2026-05-31T10:00:00.000Z" });
  });

  it("serializes an invalid Date to null rather than throwing", async () => {
    expect(await storedData({ at: new Date("not-a-date") })).toStrictEqual({ at: null });
  });

  it("serializes a Map to a tagged entry list", async () => {
    expect(await storedData({ counts: new Map([["a", 1]]) })).toStrictEqual({ counts: { type: "Map", entries: [["a", 1]] } });
  });

  it("serializes a Set to a tagged value list", async () => {
    expect(await storedData({ tags: new Set(["a", "b"]) })).toStrictEqual({ tags: { type: "Set", values: ["a", "b"] } });
  });

  it("serializes Date, Map and Set nested inside objects and arrays", async () => {
    const data = {
      outer: { at: new Date("2026-01-02T03:04:05.000Z"), inner: [new Set([1]), { m: new Map<string, unknown>([["k", new Date(0)]]) }] },
    };
    expect(await storedData(data)).toStrictEqual({
      outer: {
        at: "2026-01-02T03:04:05.000Z",
        inner: [{ type: "Set", values: [1] }, { m: { type: "Map", entries: [["k", "1970-01-01T00:00:00.000Z"]] } }],
      },
    });
  });

  it("walks Map keys as well as values", async () => {
    const data = { m: new Map<unknown, unknown>([[new Set(["k"]), new Date("2026-05-31T10:00:00.000Z")]]) };
    expect(await storedData(data)).toStrictEqual({ m: { type: "Map", entries: [[{ type: "Set", values: ["k"] }, "2026-05-31T10:00:00.000Z"]] } });
  });

  it("strips a stack nested inside a Map value", async () => {
    const data = { m: new Map([["e", { message: "boom", stack: "trace" }]]) };
    expect(await storedData(data)).toStrictEqual({ m: { type: "Map", entries: [["e", { message: "boom" }]] } });
  });

  it("leaves plain objects, arrays and primitives unchanged", async () => {
    const data = { s: "text", n: 1, b: true, nul: null, arr: [1, "two", { deep: [3] }], obj: { nested: { flag: false } } };
    expect(await storedData(data)).toStrictEqual({
      s: "text",
      n: 1,
      b: true,
      nul: null,
      arr: [1, "two", { deep: [3] }],
      obj: { nested: { flag: false } },
    });
  });

  it("does not mutate the caller's Date, Map or Set values", async () => {
    const at = new Date("2026-05-31T10:00:00.000Z");
    const counts = new Map([["a", 1]]);
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const record = makeRecord({ data: { at, counts } });

    await channel.write(record);

    expect(record.data?.at).toBe(at);
    expect(record.data?.counts).toBe(counts);
  });

  it("replaces a self-referential object with the circular marker instead of hanging", async () => {
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic.self = cyclic;
    expect(await storedData({ cyclic })).toStrictEqual({ cyclic: { name: "root", self: "[circular]" } });
  });

  it("cuts a cycle that runs through an array and a Map", async () => {
    const branch: Record<string, unknown> = {};
    branch.items = [branch];
    branch.lookup = new Map([["back", branch]]);
    expect(await storedData({ branch })).toStrictEqual({
      branch: { items: ["[circular]"], lookup: { type: "Map", entries: [["back", "[circular]"]] } },
    });
  });

  it("keeps a repeated sibling reference intact — only ancestors count as a cycle", async () => {
    const shared = { id: 1 };
    expect(await storedData({ a: shared, b: shared })).toStrictEqual({ a: { id: 1 }, b: { id: 1 } });
  });

  it("honors a redacting toJSON rather than persisting the raw own properties", async () => {
    expect(await storedData({ session: new RedactingSession("s1", "SECRET") })).toStrictEqual({ session: { id: "s1" } });
  });

  it("strips a stack carried by a toJSON result under the persistStack default", async () => {
    const failure = { toJSON: () => ({ message: "boom", stack: "trace" }) };
    expect(await storedData({ failure })).toStrictEqual({ failure: { message: "boom" } });
  });

  it("marks a toJSON that returns its own holder as circular instead of recursing forever", async () => {
    const looping: Record<string, unknown> = { id: 1 };
    looping.toJSON = () => looping;
    expect(await storedData({ looping })).toStrictEqual({ looping: "[circular]" });
  });

  it("persists a URL as origin and path, so a query-string token reaches no record", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ data: { target: new URL("https://app.example.com/reset?token=SECRET#frag") } }));

    const entry = [...stub._store.values()][0]!;
    expect((JSON.parse(entry.value) as { data: Record<string, unknown> }).data).toStrictEqual({ target: "https://app.example.com/reset" });
    expect(entry.value).not.toContain("SECRET");
  });

  it("prefers a Map's own toJSON over the tagged entry form, as JSON.stringify does", async () => {
    const counts = new Map([["a", 1]]);
    (counts as unknown as { toJSON: () => unknown }).toJSON = () => ({ kind: "counts", a: 1 });
    expect(await storedData({ counts })).toStrictEqual({ counts: { kind: "counts", a: 1 } });
  });

  it("serializes Date, Map and Set when persistStack is true as well", async () => {
    const data = { at: new Date("2026-05-31T10:00:00.000Z"), tags: new Set(["x"]), error: { message: "boom", stack: "trace" } };
    expect(await storedData(data, { persistStack: true })).toStrictEqual({
      at: "2026-05-31T10:00:00.000Z",
      tags: { type: "Set", values: ["x"] },
      error: { message: "boom", stack: "trace" },
    });
  });
});

describe("createKvLogChannel and createConsoleChannel — one value, one meaning", () => {
  async function bothSinks(data: Record<string, unknown>): Promise<{ console: Record<string, unknown>; kv: Record<string, unknown> }> {
    const captured: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => captured.push(args.map(String).join(" "));
    const stub = createFakeKv();
    try {
      const { createLogger } = await import("./logger");
      const { createConsoleChannel } = await import("./channels");
      const log = createLogger("agreement", { channels: [createConsoleChannel(), createKvLogChannel(stub, { purgeProbability: 0 })] });
      log.info("both sinks", data);
      await log.flush();
    } finally {
      console.log = originalLog;
    }
    return {
      console: JSON.parse(captured[0]!) as Record<string, unknown>,
      kv: (JSON.parse([...stub._store.values()][0]!.value) as { data: Record<string, unknown> }).data,
    };
  }

  it("agree on a redacting toJSON, so a console-verified shape is the shape KV keeps", async () => {
    const seen = await bothSinks({ visit: new RedactingSession("s1", "SECRET") });

    expect(seen.console.visit).toStrictEqual(seen.kv.visit);
    expect(seen.kv.visit).toStrictEqual({ id: "s1" });
  });

  it("disagree on a stack alone, which the console keeps for local debugging and KV never persists", async () => {
    const seen = await bothSinks({ error: { message: "boom", stack: "trace" } });

    expect(seen.console.error).toStrictEqual({ message: "boom", stack: "trace" });
    expect(seen.kv.error).toStrictEqual({ message: "boom" });
  });

  it("agree on a URL, narrowing both records to origin and path", async () => {
    const seen = await bothSinks({ target: new URL("https://app.example.com/reset?token=SECRET#frag") });

    expect(seen.console.target).toStrictEqual(seen.kv.target);
    expect(seen.kv.target).toBe("https://app.example.com/reset");
  });
});

describe("createKvLogChannel — flush (via createLogger)", () => {
  it("the put promise lands in pending and flush awaits it", async () => {
    const order: string[] = [];
    const slowKv = {
      ...createFakeKv(),
      put(_k: string, _v: string, _o: unknown): Promise<void> {
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            order.push("put-done");
            resolve();
          }, 10);
        });
      },
    } as unknown as KVNamespace & { _store: Map<string, StubEntry> };

    const { createLogger } = await import("./logger");
    const log = createLogger("flush-kv", { channels: [createKvLogChannel(slowKv, { purgeProbability: 0 })] });

    log.info("trigger");
    order.push("before-flush");
    await log.flush();
    order.push("after-flush");

    expect(order).toStrictEqual(["before-flush", "put-done", "after-flush"]);
  });
});

describe("createKvLogChannel — newest-first ordering", () => {
  it("writes the exact inverted key segments", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs" });
    await channel.write(makeRecord({ timestamp: "2026-05-31T10:00:00.000Z" }));

    const key = [...stub._store.keys()][0]!;
    const segments = key.split("||");
    expect(segments[0]).toBe("logs");
    expect(segments[1]).toBe("998219778399999");
    expect(segments[2]).toMatch(/^[0-9a-f]{8}$/);
  });

  it("sorts two records one millisecond apart newest first", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa"), { value: "{}", metadata: makeMeta({ message: "older" }) });
    stub._store.set(logKey("2026-05-31T10:00:00.001Z", "bbb"), { value: "{}", metadata: makeMeta({ message: "newer" }) });

    const result = await createKvLogChannel(stub, { prefix: "logs" }).read!();
    expect(result.rows.map((r) => r.message)).toEqual(["newer", "older"]);
  });

  it("does not sort a pre-1970 record above every real record", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs" });
    await channel.write(makeRecord({ timestamp: "1969-07-20T20:17:00.000Z", message: "ancient" }));
    await channel.write(makeRecord({ timestamp: "2026-05-31T10:00:00.000Z", message: "recent" }));

    const result = await channel.read!();
    expect(result.rows.map((r) => r.message)).toEqual(["recent", "ancient"]);
  });

  it("clamps an instant past the key width to the newest segment rather than a negative one", async () => {
    const stub = createFakeKv();
    const channel = createKvLogChannel(stub, { prefix: "logs" });
    await channel.write(makeRecord({ timestamp: "+040000-01-01T00:00:00.000Z", message: "far future" }));
    await channel.write(makeRecord({ timestamp: "2026-05-31T10:00:00.000Z", message: "recent" }));

    expect([...stub._store.keys()].map((key) => key.split("||")[1])).toContain("000000000000000");
    expect((await channel.read!()).rows.map((r) => r.message)).toEqual(["far future", "recent"]);
  });

  it("files an unparseable timestamp under the instant it was written", async () => {
    const stub = createFakeKv();
    const before = Date.now();
    await createKvLogChannel(stub, { prefix: "logs" }).write(makeRecord({ timestamp: "not a date" }));
    const after = Date.now();

    const segment = Number([...stub._store.keys()][0]!.split("||")[1]);
    expect(segment).toBeGreaterThanOrEqual(999_999_999_999_999 - after);
    expect(segment).toBeLessThanOrEqual(999_999_999_999_999 - before);
  });
});

describe("createKvLogChannel — metadata byte cap", () => {
  function createFakeStrictKv(): KVNamespace & { _store: Map<string, StubEntry> } {
    const stub = createFakeKv();
    const put = stub.put.bind(stub);
    return Object.assign(Object.create(Object.getPrototypeOf(stub) as object) as typeof stub, stub, {
      put(key: string, value: string, opts?: { expirationTtl?: number; metadata?: unknown }): Promise<void> {
        const bytes = opts?.metadata === undefined ? 0 : new TextEncoder().encode(JSON.stringify(opts.metadata)).length;
        if (bytes > 1024) return Promise.reject(new Error(`KV put: metadata is ${bytes} bytes, over the 1024-byte limit`));
        return put(key, value, opts);
      },
    });
  }

  function metaOf(stub: KVNamespace & { _store: Map<string, StubEntry> }): KvLogMetadata {
    return [...stub._store.values()][0]!.metadata as KvLogMetadata;
  }

  function metaBytes(meta: KvLogMetadata): number {
    return new TextEncoder().encode(JSON.stringify(meta)).length;
  }

  it("writes a 256-control-character message within the byte limit", async () => {
    const stub = createFakeStrictKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ message: "\u0001".repeat(256) }));

    expect(metaBytes(metaOf(stub))).toBeLessThanOrEqual(1024);
  });

  it("caps an oversized prefix", async () => {
    const stub = createFakeStrictKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ prefix: "p".repeat(4000), message: "short" }));

    const meta = metaOf(stub);
    expect(metaBytes(meta)).toBeLessThanOrEqual(1024);
    expect((meta.prefix ?? "").length).toBeLessThanOrEqual(128);
  });

  it("truncates astral code points on a code-point boundary, never mid-pair", async () => {
    const stub = createFakeStrictKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });

    await channel.write(makeRecord({ message: "𝄞".repeat(300) }));

    const message = metaOf(stub).message ?? "";
    expect(message).toBe("𝄞".repeat([...message].length));
    expect([...message].length).toBeGreaterThan(0);
    expect(metaBytes(metaOf(stub))).toBeLessThanOrEqual(1024);
  });

  it("shrinks the message and caps the prefix when both are hostile", async () => {
    const stub = createFakeStrictKv();
    const channel = createKvLogChannel(stub, { prefix: "\u0001".repeat(4000), purgeProbability: 0 });

    await channel.write(makeRecord({ message: "\u0001".repeat(4000) }));

    const meta = metaOf(stub);
    expect([...(meta.message ?? "")].length).toBeLessThan(256);
    expect([...(meta.prefix ?? "")].length).toBeLessThanOrEqual(128);
    expect(metaBytes(meta)).toBeLessThanOrEqual(1024);
    expect(meta.level).toBe("info");
    expect(meta.timestamp).toBe("2026-05-31T10:00:00.000Z");
  });

  it("keeps the full message in the KV value even when the preview floors", async () => {
    const stub = createFakeStrictKv();
    const channel = createKvLogChannel(stub, { prefix: "logs", purgeProbability: 0 });
    const message = "\u0001".repeat(4000);

    await channel.write(makeRecord({ message }));

    const stored = JSON.parse([...stub._store.values()][0]!.value) as { message: string };
    expect(stored.message).toBe(message);
  });
});

describe("createKvLogChannel — level narrowing at the trust boundary", () => {
  it("narrows an unknown stored level to info", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa"), { value: "{}", metadata: { ...makeMeta({}), level: "fatal" } });

    const result = await createKvLogChannel(stub, { prefix: "logs" }).read!();
    expect(result.rows[0]!.level).toBe("info");
  });

  it("narrows a differently-cased stored level to its own level", async () => {
    const stub = createFakeKv();
    stub._store.set(logKey("2026-05-31T10:00:00.000Z", "aaa"), { value: "{}", metadata: { ...makeMeta({}), level: "ERROR" } });

    const result = await createKvLogChannel(stub, { prefix: "logs" }).read!();
    expect(result.rows[0]!.level).toBe("error");
  });
});
