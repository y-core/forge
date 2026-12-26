import { describe, expect, it } from "bun:test";

import { hexToBytes } from "../crypto/primitives/bytes";
import { createD1Client } from "../storage/db/client";
import { requireRowsWritten, sql } from "../storage/db/sql";
import { createKVStore } from "../storage/kv/store";
import { isUnsatisfiableRange, UnsatisfiableRangeError } from "../storage/r2/errors";
import { nullLogger } from "./context";
import { createFakeAssetsFetcher, createFakeCacheStorage, createFakeD1, createFakeKV, createFakeR2, createFakeRateLimit } from "./fakes";

describe("createFakeKV", () => {
  it("reads a value as json and as a stream, in the string form and the options form", async () => {
    const kv = createFakeKV({ user: '{"id":1}' });
    expect(await kv.get<{ id: number }>("user", "json")).toEqual({ id: 1 });
    expect(await kv.get("user", { type: "json" })).toEqual({ id: 1 });
    expect(await new Response(await kv.get("user", "stream")).text()).toBe('{"id":1}');
    expect((await kv.getWithMetadata<{ id: number }>("user", "json")).value).toEqual({ id: 1 });
  });

  it("round-trips put/get in text mode", async () => {
    const kv = createFakeKV();
    await kv.put("k1", "hello");
    expect(await kv.get("k1", { type: "text" })).toBe("hello");
  });

  it("returns null for a missing key", async () => {
    const kv = createFakeKV();
    expect(await kv.get("missing", { type: "text" })).toBeNull();
  });

  it("supports arrayBuffer mode", async () => {
    const kv = createFakeKV();
    await kv.put("k1", "bytes");
    const buf = await kv.get("k1", { type: "arrayBuffer" });
    expect(buf).not.toBeNull();
    expect(new TextDecoder().decode(buf as ArrayBuffer)).toBe("bytes");
  });

  it("stores and returns metadata via getWithMetadata", async () => {
    const kv = createFakeKV();
    await kv.put("k1", "v", { metadata: { tag: "t" } });
    const { value, metadata } = await kv.getWithMetadata("k1", { type: "text" });
    expect(value).toBe("v");
    expect(metadata).toEqual({ tag: "t" });
  });

  it("deletes keys", async () => {
    const kv = createFakeKV({ gone: "soon" });
    await kv.delete("gone");
    expect(await kv.get("gone", { type: "text" })).toBeNull();
  });

  it("lists keys sorted, with prefix filtering and limit", async () => {
    const kv = createFakeKV({ "b||2": "x", "a||1": "x", "c||3": "x" });
    const all = await kv.list();
    expect(all.keys.map((k) => k.name)).toEqual(["a||1", "b||2", "c||3"]);
    expect(all.list_complete).toBe(true);

    const prefixed = await kv.list({ prefix: "a||" });
    expect(prefixed.keys.map((k) => k.name)).toEqual(["a||1"]);

    const limited = await kv.list({ limit: 2 });
    expect(limited.keys).toHaveLength(2);
  });

  it("paginates by a cursor naming the last key listed", async () => {
    const kv = createFakeKV({ a: "1", b: "2", c: "3", d: "4", e: "5" });
    const first = await kv.list({ limit: 2 });
    expect(first.list_complete).toBe(false);
    expect(first.cursor).toBe(btoa("b"));
    expect(first.keys.map((k) => k.name)).toEqual(["a", "b"]);

    const second = await kv.list({ limit: 2, cursor: first.cursor as string });
    expect(second.list_complete).toBe(false);
    expect(second.cursor).toBe(btoa("d"));
    expect(second.keys.map((k) => k.name)).toEqual(["c", "d"]);

    const third = await kv.list({ limit: 2, cursor: second.cursor as string });
    expect(third.list_complete).toBe(true);
    expect(third.cursor).toBeUndefined();
    expect(third.keys.map((k) => k.name)).toEqual(["e"]);
  });

  it("surfaces expiration on listed keys when set", async () => {
    const kv = createFakeKV(undefined, { now: () => 0 });
    await kv.put("k1", "v", { expiration: 1234 });
    const listed = await kv.list();
    expect(listed.keys[0]).toEqual({ name: "k1", metadata: undefined, expiration: 1234 });
  });

  it("round-trips a non-UTF-8 byte sequence byte-identically", async () => {
    const kv = createFakeKV();
    const original = new Uint8Array([0xff, 0xfe, 0x00, 0x80]);
    await kv.put("bin", original.buffer as ArrayBuffer);
    const raw = await kv.get("bin", { type: "arrayBuffer" });
    expect(raw).not.toBeNull();
    expect([...new Uint8Array(raw as ArrayBuffer)]).toEqual([0xff, 0xfe, 0x00, 0x80]);
  });

  it("returns a detached copy so mutating a read result cannot reach the store", async () => {
    const kv = createFakeKV();
    await kv.put("bin", new Uint8Array([1, 2, 3]).buffer as ArrayBuffer);
    const first = new Uint8Array((await kv.get("bin", { type: "arrayBuffer" })) as ArrayBuffer);
    first[0] = 9;
    const second = await kv.get("bin", { type: "arrayBuffer" });
    expect([...new Uint8Array(second as ArrayBuffer)]).toEqual([1, 2, 3]);
  });

  it("records expirationTtl as an absolute expiration surfaced on list", async () => {
    const kv = createFakeKV();
    const before = Math.floor(Date.now() / 1000);
    await kv.put("k1", "v", { expirationTtl: 60 });
    const after = Math.floor(Date.now() / 1000);
    const entry = (await kv.list()).keys[0];
    expect(entry?.name).toBe("k1");
    expect(entry?.expiration).toBeGreaterThanOrEqual(before + 60);
    expect(entry?.expiration).toBeLessThanOrEqual(after + 60);
  });

  it("lets expirationTtl win over an expiration beside it, even one already past, as KV does", async () => {
    const kv = createFakeKV(undefined, { now: () => 1_000_000 });
    await kv.put("future", "v", { expiration: 9_000, expirationTtl: 60 });
    await kv.put("past", "v", { expiration: 5, expirationTtl: 60 });
    expect((await kv.list()).keys.map(({ name, expiration }) => ({ name, expiration }))).toEqual([
      { name: "future", expiration: 1_060 },
      { name: "past", expiration: 1_060 },
    ]);
  });

  it("serves a value written with a TTL until the injected clock passes its expiry", async () => {
    let now = 1_000_000;
    const kv = createFakeKV(undefined, { now: () => now });
    await kv.put("k1", "v", { expirationTtl: 60, metadata: { m: 1 } });

    now += 59_000;
    expect(await kv.get("k1", { type: "text" })).toBe("v");

    now += 1_000;
    expect(await kv.get("k1", { type: "text" })).toBeNull();
  });

  it("reports an expired key as absent through getWithMetadata and list alike", async () => {
    let now = 1_000_000;
    const kv = createFakeKV(undefined, { now: () => now });
    await kv.put("k1", "v", { expirationTtl: 60, metadata: { m: 1 } });
    await kv.put("k2", "w");

    now += 60_000;
    expect(await kv.getWithMetadata("k1", { type: "text" })).toEqual({ value: null, metadata: null });
    expect((await kv.list()).keys.map((k) => k.name)).toEqual(["k2"]);
  });

  it("expires a write given an absolute expiration, in unix seconds", async () => {
    let now = 1_000_000;
    const kv = createFakeKV(undefined, { now: () => now });
    await kv.put("k1", "v", { expiration: 1_100 });

    expect(await kv.get("k1", { type: "text" })).toBe("v");
    now = 1_100_000;
    expect(await kv.get("k1", { type: "text" })).toBeNull();
  });

  it("keeps a value written without a TTL however far the clock advances", async () => {
    let now = 1_000_000;
    const kv = createFakeKV({ seeded: "s" }, { now: () => now });
    await kv.put("k1", "v");

    now += 86_400_000;
    expect(await kv.get("k1", { type: "text" })).toBe("v");
    expect(await kv.get("seeded", { type: "text" })).toBe("s");
  });

  it("refuses a key over 512 UTF-8 bytes on every keyed operation, as KV does", async () => {
    const kv = createFakeKV();
    const long = "é".repeat(257);
    await expect(kv.put(long, "v")).rejects.toThrow("UTF-8 encoded length of 514 exceeds key length limit of 512");
    await expect(kv.get(long, { type: "text" })).rejects.toThrow("exceeds key length limit");
    await expect(kv.getWithMetadata(long, { type: "text" })).rejects.toThrow("exceeds key length limit");
    await expect(kv.delete(long)).rejects.toThrow("exceeds key length limit");
    await kv.put("k".repeat(512), "v");
    expect(await kv.get("k".repeat(512), { type: "text" })).toBe("v");
  });

  it("refuses an empty key and the dot names, as KV does", async () => {
    const kv = createFakeKV();
    await expect(kv.put("", "v")).rejects.toThrow("must not be empty");
    await expect(kv.put(".", "v")).rejects.toThrow('illegal key name "."');
    await expect(kv.put("..", "v")).rejects.toThrow('illegal key name ".."');
  });

  it("refuses metadata over 1024 serialized bytes, as KV does", async () => {
    const kv = createFakeKV();
    await expect(kv.put("k", "v", { metadata: { note: "x".repeat(1020) } })).rejects.toThrow("metadata length of 1031 exceeds limit of 1024");
    await kv.put("k", "v", { metadata: { note: "x".repeat(1013) } });
    expect((await kv.getWithMetadata("k", { type: "text" })).metadata).toEqual({ note: "x".repeat(1013) });
  });

  it("refuses an absolute expiration less than 60 seconds ahead of the injected clock, as KV does", async () => {
    const kv = createFakeKV(undefined, { now: () => 1_000_000 });
    await expect(kv.put("k", "v", { expiration: 1_059 })).rejects.toThrow("expiration must be at least 60 seconds in the future");
    await expect(kv.put("k", "v", { expiration: 999 })).rejects.toThrow("expiration must be at least 60 seconds in the future");
    await kv.put("k", "v", { expiration: 1_060 });
    expect(await kv.get("k", { type: "text" })).toBe("v");
  });

  it("lists at most 1000 keys by default and refuses a limit above 1000, as KV does", async () => {
    const kv = createFakeKV(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`k${String(i).padStart(4, "0")}`, "v"])));
    const first = await kv.list();
    expect([first.keys.length, first.list_complete]).toEqual([1000, false]);
    const rest = await kv.list({ cursor: (first as { cursor: string }).cursor });
    expect([rest.keys.map((k) => k.name), rest.list_complete]).toEqual([["k1000"], true]);
    await expect(kv.list({ limit: 1001 })).rejects.toThrow("limit must be an integer from 1 to 1000, received 1001");
    await expect(kv.list({ limit: 0 })).rejects.toThrow("limit must be an integer from 1 to 1000, received 0");
  });
});

describe("createFakeR2", () => {
  it("round-trips put/get with body accessors", async () => {
    const bucket = createFakeR2();
    const put = await bucket.put("logo.svg", "<svg/>");
    expect(put.key).toBe("logo.svg");
    expect(put.size).toBe(6);

    const obj = await bucket.get("logo.svg");
    expect(obj).not.toBeNull();
    if (!obj) return;
    expect(obj.bodyUsed).toBe(false);
    expect(await obj.text()).toBe("<svg/>");
    expect(obj.bodyUsed).toBe(true);
    expect(new TextDecoder().decode(await (await bucket.get("logo.svg"))?.arrayBuffer())).toBe("<svg/>");
    expect(await (await bucket.get("logo.svg"))?.blob().then((blob) => blob.text())).toBe("<svg/>");
  });

  it("derives the etag from the stored bytes alone, and quotes it as httpEtag", async () => {
    const bucket = createFakeR2({ seeded: "same bytes" });
    const same = await bucket.put("put", "same bytes");
    const other = await bucket.put("other", "other bytes");
    const seeded = await bucket.head("seeded");

    expect({ seeded: seeded?.etag, otherMatches: other.etag === same.etag, httpEtag: same.httpEtag }).toEqual({
      seeded: same.etag,
      otherMatches: false,
      httpEtag: `"${same.etag}"`,
    });
  });

  it("returns null from get and head for a missing key", async () => {
    const bucket = createFakeR2();
    expect(await bucket.get("missing")).toBeNull();
    expect(await bucket.head("missing")).toBeNull();
  });

  it("stores and reflects http/custom metadata on put and head", async () => {
    const bucket = createFakeR2();
    await bucket.put("f", "body", { httpMetadata: { contentType: "text/plain" }, customMetadata: { owner: "u1" } });
    const head = await bucket.head("f");
    expect(head?.httpMetadata).toEqual({ contentType: "text/plain" });
    expect(head?.customMetadata).toEqual({ owner: "u1" });
  });

  it("deletes single and multiple keys", async () => {
    const bucket = createFakeR2({ a: "1", b: "2", c: "3" });
    await bucket.delete("a");
    await bucket.delete(["b", "c"]);
    expect(await bucket.head("a")).toBeNull();
    expect(await bucket.head("b")).toBeNull();
    expect(await bucket.head("c")).toBeNull();
  });

  it("refuses a delete naming more than 1,000 keys, and deletes none of them", async () => {
    const bucket = createFakeR2({ k0: "1" });
    const keys = (count: number) => Array.from({ length: count }, (_, i) => `k${i}`);
    await expect(bucket.delete(keys(1001))).rejects.toThrow("1001 keys");
    expect(await bucket.head("k0")).not.toBeNull();
    await bucket.delete(keys(1000));
    expect(await bucket.head("k0")).toBeNull();
  });

  it("lists with prefix, limit and cursor pagination", async () => {
    const bucket = createFakeR2({ "img/a": "1", "img/b": "2", "doc/c": "3" });
    const prefixed = await bucket.list({ prefix: "img/" });
    expect(prefixed.objects.map((o) => o.key)).toEqual(["img/a", "img/b"]);
    expect(prefixed.truncated).toBe(false);

    const first = await bucket.list({ limit: 1 });
    expect(first.truncated).toBe(true);
    expect(first.cursor).toBe(btoa("doc/c"));
    const second = await bucket.list({ limit: 1, cursor: first.cursor });
    expect(second.objects[0]?.key).toBe("img/a");
  });

  it("lists at most 1000 objects by default and refuses a limit above 1000, as R2 does", async () => {
    const bucket = createFakeR2(Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`k${String(i).padStart(4, "0")}`, "v"])));
    const first = await bucket.list();
    expect([first.objects.length, first.truncated]).toEqual([1000, true]);
    const rest = await bucket.list({ cursor: first.cursor });
    expect([rest.objects.map((o) => o.key), rest.truncated]).toEqual([["k1000"], false]);
    await expect(bucket.list({ limit: 1001 })).rejects.toThrow("limit must be an integer from 1 to 1000, received 1001");
  });

  it("seeds from a record", async () => {
    const bucket = createFakeR2({ seeded: "hi" });
    const obj = await bucket.get("seeded");
    expect(await obj?.text()).toBe("hi");
  });

  it("returns exactly the requested slice for an offset+length range", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const range = { offset: 2, length: 3 };
    expect(await (await bucket.get("file", { range }))?.text()).toBe("cde");
    const bytes = await (await bucket.get("file", { range }))?.arrayBuffer();
    expect([...new Uint8Array(bytes as ArrayBuffer)]).toEqual([0x63, 0x64, 0x65]);
  });

  it("runs an offset-only range to the end of the object", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const obj = await bucket.get("file", { range: { offset: 7 } });
    expect(await obj?.text()).toBe("hij");
  });

  it("counts a suffix range back from the end of the object", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const obj = await bucket.get("file", { range: { suffix: 4 } });
    expect(await obj?.text()).toBe("ghij");
  });

  it("clamps a range that overruns the object, as R2 does", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    expect(await (await bucket.get("file", { range: { offset: 8, length: 100 } }))?.text()).toBe("ij");
    expect(await (await bucket.get("file", { range: { suffix: 100 } }))?.text()).toBe("abcdefghij");
  });

  it("refuses a range that lies wholly outside the object with R2's own error, which forge's R2 store recognizes", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const thrown = await bucket.get("file", { range: { offset: 50 } }).then(
      () => null,
      (error: unknown) => error,
    );
    expect({ forgeType: thrown instanceof UnsatisfiableRangeError, recognized: isUnsatisfiableRange(thrown) }).toEqual({
      forgeType: false,
      recognized: true,
    });
  });

  it("honors a delimiter, collapsing keys into de-duplicated prefixes", async () => {
    const bucket = createFakeR2({ "a/1.txt": "1", "a/2.txt": "2", "b/1.txt": "3", "top.txt": "4" });
    const res = await bucket.list({ delimiter: "/" });
    expect(res.objects.map((o) => o.key)).toEqual(["top.txt"]);
    expect(res.delimitedPrefixes).toEqual(["a/", "b/"]);
  });

  it("honors a delimiter under a prefix", async () => {
    const bucket = createFakeR2({ "a/x/1.txt": "1", "a/y/1.txt": "2", "a/top.txt": "3" });
    const res = await bucket.list({ prefix: "a/", delimiter: "/" });
    expect(res.objects.map((o) => o.key)).toEqual(["a/top.txt"]);
    expect(res.delimitedPrefixes).toEqual(["a/x/", "a/y/"]);
  });

  it("lists metadata only where include names it, as R2 does", async () => {
    const bucket = createFakeR2();
    await bucket.put("a.txt", "x", { httpMetadata: { contentType: "text/plain" }, customMetadata: { owner: "jane" } });
    const metadataOf = async (options: Parameters<typeof bucket.list>[0]) => {
      const [object] = (await bucket.list(options)).objects;
      return { httpMetadata: object?.httpMetadata, customMetadata: object?.customMetadata };
    };
    expect({
      unnamed: await metadataOf({}),
      empty: await metadataOf({ include: [] }),
      custom: await metadataOf({ include: ["customMetadata"] }),
      both: await metadataOf({ include: ["httpMetadata", "customMetadata"] }),
    }).toEqual({
      unnamed: { httpMetadata: {}, customMetadata: {} },
      empty: { httpMetadata: {}, customMetadata: {} },
      custom: { httpMetadata: {}, customMetadata: { owner: "jane" } },
      both: { httpMetadata: { contentType: "text/plain" }, customMetadata: { owner: "jane" } },
    });
  });

  it("round-trips an ArrayBufferView and a ReadableStream of declared length byte-exactly", async () => {
    const bucket = createFakeR2(undefined, { streamsHaveKnownLength: true });
    const view = new Uint8Array([0, 159, 146, 150]);
    await bucket.put("view.bin", view);
    expect(new Uint8Array(await (await bucket.get("view.bin"))!.arrayBuffer())).toEqual(view);

    await bucket.put(
      "stream.bin",
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3]));
          controller.close();
        },
      }),
    );
    expect(new Uint8Array(await (await bucket.get("stream.bin"))!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("reports the full object size on a ranged read", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const obj = await bucket.get("file", { range: { offset: 2, length: 3 } });
    expect(obj?.size).toBe(10);
  });

  it("streams only the ranged bytes through body", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const obj = await bucket.get("file", { range: { offset: 1, length: 2 } });
    expect(obj).not.toBeNull();
    if (!obj) return;
    expect(await new Response(obj.body).text()).toBe("bc");
  });

  it("returns the whole object when no range is given", async () => {
    const bucket = createFakeR2({ file: "abcdefghij" });
    const obj = await bucket.get("file");
    expect(await obj?.text()).toBe("abcdefghij");
  });
});

describe("createFakeD1", () => {
  it("returns configured rows for all()", async () => {
    const db = createFakeD1((query) => (query.includes("users") ? [{ id: 1 }, { id: 2 }] : []));
    const res = await db.prepare("SELECT * FROM users").bind().all<{ id: number }>();
    expect(res.success).toBe(true);
    expect(res.results).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("returns default meta from run()", async () => {
    const db = createFakeD1();
    const res = await db.prepare("INSERT INTO t VALUES (?)").bind(1).run();
    expect(res).toEqual({ results: [], success: true, meta: { rows_written: 0, changes: 0, last_row_id: 0, duration: 0 } });
  });

  it("reports the rows a supplied responder says a write touched", async () => {
    const db = createFakeD1(() => [], { rowsWritten: (statement, params) => (statement.startsWith("UPDATE") && params[0] === 1 ? 1 : 0) });
    const matched = await db.prepare("UPDATE t SET a = ? WHERE id = ?").bind(1, 2).run();
    const missed = await db.prepare("UPDATE t SET a = ? WHERE id = ?").bind(0, 2).run();
    expect([matched.meta.rows_written, matched.meta.changes, missed.meta.rows_written]).toEqual([1, 1, 0]);
  });

  it("records bound calls with sql and params", async () => {
    const db = createFakeD1();
    await db.prepare("SELECT * FROM t WHERE id = ?").bind(42).all();
    expect(db.calls).toEqual([{ sql: "SELECT * FROM t WHERE id = ?", params: [42] }]);
  });

  it("answers a client query with the responder's rows as data, beside the client's meta, and records the bound call", async () => {
    const db = createFakeD1((text) => (text.includes("users") ? [{ id: 1, email: "ada@example.com" }] : []));
    const found = await createD1Client(db, { logger: nullLogger }).query(sql`SELECT * FROM users WHERE id = ${1}`);

    expect(found).toMatchObject({ ok: true, data: [{ id: 1, email: "ada@example.com" }] });
    expect(found).not.toEqual({ ok: true, data: [{ id: 1, email: "ada@example.com" }] });
    expect(db.calls[0]).toEqual({ sql: "SELECT * FROM users WHERE id = ?", params: [1] });
  });

  it("returns per-statement results from batch()", async () => {
    const db = createFakeD1(() => [{ ok: true }]);
    const statements = [db.prepare("A").bind(), db.prepare("B").bind()];
    const results = await db.batch<{ ok: boolean }>(statements);
    expect(results.map((r) => r.results)).toEqual([[{ ok: true }], [{ ok: true }]]);
  });

  it("never fails when no failure injector is configured", async () => {
    const db = createFakeD1(() => [{ id: 1 }]);
    const client = createD1Client(db, { logger: nullLogger });
    expect(await client.query(sql`SELECT 1`)).toEqual({
      ok: true,
      data: [{ id: 1 }],
      meta: { attempts: 1, cost: { rowsRead: 1, rowsWritten: 0, durationMs: 0 } },
    });
    expect(await client.execute(sql`INSERT INTO t VALUES (${1})`)).toEqual({
      ok: true,
      data: { rowsWritten: 0, lastRowId: 0 },
      meta: { attempts: 1, cost: { rowsRead: 0, rowsWritten: 0, durationMs: 0 } },
    });
  });

  it("drives a client's error branch through failOn", async () => {
    const failure = new Error("D1_ERROR: no such table: users");
    const db = createFakeD1(() => [], { failOn: (sqlText) => (sqlText.includes("users") ? failure : null) });
    const client = createD1Client(db, { logger: nullLogger });

    const failed = await client.query(sql`SELECT * FROM users`);
    expect(failed.ok ? null : failed.error.cause).toBe(failure);

    const passed = await client.query(sql`SELECT * FROM sessions`);
    expect(passed).toEqual({ ok: true, data: [], meta: { attempts: 1, cost: { rowsRead: 0, rowsWritten: 0, durationMs: 0 } } });
  });

  it("injects failures into execute, queryOne and batch", async () => {
    const failure = new Error("D1_ERROR: database is locked");
    const db = createFakeD1(() => [{ id: 1 }], { failOn: () => failure });
    const client = createD1Client(db, { logger: nullLogger });

    const causes = await Promise.all([
      client.execute(sql`INSERT INTO t VALUES (${1})`),
      client.queryOne(sql`SELECT 1`),
      client.batch([sql`SELECT 1`]),
    ]).then((outcomes) => outcomes.map((outcome) => (outcome.ok ? null : outcome.error.cause)));
    expect(causes).toEqual([failure, failure, failure]);
  });

  it("passes the executed sql and bound params to failOn", async () => {
    const seen: { sql: string; params: unknown[] }[] = [];
    const db = createFakeD1(() => [], {
      failOn: (sqlText, params) => {
        seen.push({ sql: sqlText, params });
        return null;
      },
    });
    await createD1Client(db, { logger: nullLogger }).query(sql`SELECT * FROM t WHERE id = ${42}`);
    expect(seen).toEqual([{ sql: "SELECT * FROM t WHERE id = ?", params: [42] }]);
  });

  it("works as the binding behind a real createKVStore", async () => {
    const store = createKVStore<{ theme: string }>(createFakeKV(), { prefix: "settings" });
    const set = await store.set("user-1", { theme: "dark" });
    expect(set.ok).toBe(true);
    const got = await store.get("user-1");
    expect(got.ok).toBe(true);
    if (got.ok) expect(got.data).toEqual({ theme: "dark" });
  });
});

describe("createFakeAssetsFetcher", () => {
  it("serves a known path with 200 and the exact body", async () => {
    const assets = createFakeAssetsFetcher({ "/assets/css/main.css": "body{color:red}" });
    const res = await assets.fetch(new Request("http://test/assets/css/main.css"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("body{color:red}");
  });

  it("returns 404 with a Not Found body for unknown paths", async () => {
    const assets = createFakeAssetsFetcher({});
    const res = await assets.fetch(new Request("http://test/missing.js"));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
  });

  it("serves the same body for a string, a URL and a Request", async () => {
    const assets = createFakeAssetsFetcher({ "/app.css": "body{margin:0}" });
    const url = "http://test/app.css";
    const bodies = await Promise.all([url, new URL(url), new Request(url)].map(async (input) => (await assets.fetch(input)).text()));
    expect(bodies).toEqual(["body{margin:0}", "body{margin:0}", "body{margin:0}"]);
  });

  it("answers HEAD with headers and no body", async () => {
    const assets = createFakeAssetsFetcher({ "/app.css": "body{margin:0}" });
    const viaRequest = await assets.fetch(new Request("http://test/app.css", { method: "HEAD" }));
    const viaInit = await assets.fetch("http://test/app.css", { method: "HEAD" });
    for (const res of [viaRequest, viaInit]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/css; charset=utf-8");
      expect(res.body).toBeNull();
    }
  });

  it("serves bytes with the content type their extension maps to", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const assets = createFakeAssetsFetcher({ "/logo.png": png });
    const res = await assets.fetch("http://test/logo.png");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
  });

  it("serves a script with its active content type rather than the storage downgrade", async () => {
    const assets = createFakeAssetsFetcher({ "/sw.js": "self.skipWaiting()" });
    const res = await assets.fetch("http://test/sw.js");
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
  });

  it("prefers an entry's explicit type over its extension", async () => {
    const assets = createFakeAssetsFetcher({ "/manifest.json": { body: "{}", type: "application/manifest+json" } });
    const res = await assets.fetch("http://test/manifest.json");
    expect(res.headers.get("content-type")).toBe("application/manifest+json");
    expect(await res.text()).toBe("{}");
  });

  it("serves an extension the table does not map, or one spelling an Object prototype key, as octet-stream", async () => {
    const assets = createFakeAssetsFetcher({ "/LICENSE": "MIT", "/data.constructor": "x", "/notes.__proto__": "y" });
    const types = await Promise.all(
      ["/LICENSE", "/data.constructor", "/notes.__proto__"].map(async (path) =>
        (await assets.fetch(`http://test${path}`)).headers.get("content-type"),
      ),
    );
    expect(types).toEqual(["application/octet-stream", "application/octet-stream", "application/octet-stream"]);
  });

  it("serves a byte body under an entry's explicit type", async () => {
    const font = new Uint8Array([0x77, 0x4f, 0x46, 0x32]);
    const assets = createFakeAssetsFetcher({ "/fonts/body": { body: font, type: "font/woff2" } });
    const res = await assets.fetch(new Request("http://test/fonts/body"));
    expect({ type: res.headers.get("content-type"), body: new Uint8Array(await res.arrayBuffer()) }).toEqual({ type: "font/woff2", body: font });
  });

  it("answers a HEAD for a missing path 404", async () => {
    const res = await createFakeAssetsFetcher({}).fetch("http://test/missing.css", { method: "HEAD" });
    expect(res.status).toBe(404);
  });

  it("records every requested path in order, missing ones included", async () => {
    const assets = createFakeAssetsFetcher({ "/a.css": "a" });
    await assets.fetch("http://test/a.css");
    await assets.fetch(new URL("http://test/missing.js"));
    await assets.fetch(new Request("http://test/a.css?v=2"));
    expect(assets.requests).toEqual(["/a.css", "/missing.js", "/a.css"]);
  });
});

describe("createFakeKV — platform refusals", () => {
  it("refuses an expirationTtl below the 60-second floor", async () => {
    const kv = createFakeKV();
    await expect(kv.put("k", "v", { expirationTtl: 59 })).rejects.toThrow("KV put: expirationTtl must be at least 60 seconds, received 59");
  });

  it("accepts an expirationTtl of exactly 60", async () => {
    const kv = createFakeKV();
    await kv.put("k", "v", { expirationTtl: 60 });
    expect(await kv.get("k", { type: "text" })).toBe("v");
  });

  it("round-trips an ArrayBufferView and a ReadableStream byte-exactly", async () => {
    const kv = createFakeKV();
    const view = new Uint8Array([0, 159, 146, 150]);
    await kv.put("view", view);
    expect(new Uint8Array((await kv.get("view", { type: "arrayBuffer" })) as ArrayBuffer)).toEqual(view);

    await kv.put(
      "stream",
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2]));
          controller.enqueue(new Uint8Array([3]));
          controller.close();
        },
      }),
    );
    expect(new Uint8Array((await kv.get("stream", { type: "arrayBuffer" })) as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe("createFakeR2 — platform refusals", () => {
  const UNSATISFIABLE = "Error: get: The requested range is not satisfiable (10039)";
  const USED = "TypeError: Body has already been used. It can only be used once. Use tee() first if you need to read it twice.";
  const NOT_A_VALUE =
    "TypeError: Failed to execute 'put' on 'R2Bucket': parameter 2 is not of type 'JsReadableStream or ArrayBuffer or ArrayBufferView or string or Blob'.";
  const UNKNOWN_LENGTH =
    "TypeError: Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)";
  const LONG_KEY = "k".repeat(1025);
  type Bucket = ReturnType<typeof createFakeR2>;

  const answerOf = (pending: Promise<unknown>): Promise<string> =>
    pending.then(
      () => "resolved",
      (thrown: unknown) => String(thrown),
    );

  const refusals: { name: string; run: (bucket: Bucket) => Promise<unknown>; error: string }[] = [
    { name: "a stream of unknown length", run: (b) => b.put("f", new Blob(["x"]).stream()), error: UNKNOWN_LENGTH },
    { name: "a number as the value", run: (b) => b.put("f", 42 as unknown as string), error: NOT_A_VALUE },
    { name: "a plain object as the value", run: (b) => b.put("f", { a: 1 } as unknown as string), error: NOT_A_VALUE },
    { name: "a put to a 1,025-byte key", run: (b) => b.put(LONG_KEY, "v"), error: "Error: put: The specified object name is not valid. (10020)" },
    {
      name: "a key over 1,024 bytes in fewer characters",
      run: (b) => b.put("é".repeat(513), "v"),
      error: "Error: put: The specified object name is not valid. (10020)",
    },
    { name: "a get of a 1,025-byte key", run: (b) => b.get(LONG_KEY), error: "Error: get: The specified object name is not valid. (10020)" },
    { name: "a head of a 1,025-byte key", run: (b) => b.head(LONG_KEY), error: "Error: head: The specified object name is not valid. (10020)" },
    {
      name: "a delete naming a 1,025-byte key",
      run: (b) => b.delete(["f", LONG_KEY]),
      error: "Error: delete: The specified object name is not valid. (10020)",
    },
    {
      name: "custom metadata of 8,193 bytes",
      run: (b) => b.put("f", "v", { customMetadata: { a: "x".repeat(8192) } }),
      error: "Error: put: Your metadata headers exceed the maximum allowed metadata size. (10012)",
    },
    { name: "a zero length", run: (b) => b.get("f", { range: { offset: 0, length: 0 } }), error: UNSATISFIABLE },
    { name: "a zero suffix", run: (b) => b.get("f", { range: { suffix: 0 } }), error: UNSATISFIABLE },
    {
      name: "a negative offset",
      run: (b) => b.get("f", { range: { offset: -1 } }),
      error: "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
    },
    {
      name: "a negative length",
      run: (b) => b.get("f", { range: { length: -1 } }),
      error: "RangeError: Invalid range. Length (-1) must be greater than or equal to 0.",
    },
    {
      name: "a negative suffix",
      run: (b) => b.get("f", { range: { suffix: -1 } }),
      error: "RangeError: Invalid suffix. Suffix (-1) must be greater than or equal to 0.",
    },
    {
      name: "a fractional offset",
      run: (b) => b.get("f", { range: { offset: 1.5 } }),
      error: "RangeError: Invalid range. Starting offset (1.5) must be an integer, not floating point.",
    },
    {
      name: "a fractional length",
      run: (b) => b.get("f", { range: { length: 2.5 } }),
      error: "RangeError: Invalid range. Length (2.5) must be an integer, not floating point.",
    },
    {
      name: "a fractional suffix",
      run: (b) => b.get("f", { range: { suffix: 2.5 } }),
      error: "RangeError: Invalid range. Suffix (2.5) must be an integer, not floating point.",
    },
    {
      name: "suffix with offset",
      run: (b) => b.get("f", { range: { suffix: 2, offset: 1 } }),
      error: "TypeError: Suffix is incompatible with offset.",
    },
    {
      name: "suffix with length",
      run: (b) => b.get("f", { range: { suffix: 2, length: 1 } }),
      error: "TypeError: Suffix is incompatible with length.",
    },
    {
      name: "a malformed range on a missing key",
      run: (b) => b.get("missing", { range: { offset: -1 } }),
      error: "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
    },
    { name: "an offset on an empty object", run: (b) => b.get("empty", { range: { offset: 0 } }), error: UNSATISFIABLE },
    { name: "a suffix on an empty object", run: (b) => b.get("empty", { range: { suffix: 1 } }), error: UNSATISFIABLE },
    { name: "a range naming nothing on an empty object", run: (b) => b.get("empty", { range: {} }), error: UNSATISFIABLE },
  ];

  for (const { name, run, error } of refusals) {
    it(`refuses ${name} with R2's error and keeps the stored object`, async () => {
      const bucket = createFakeR2({ f: "abcdefghij", empty: "" });
      expect(await answerOf(run(bucket))).toBe(error);
      expect(await (await bucket.get("f"))?.text()).toBe("abcdefghij");
    });
  }

  it("accepts a 1,024-byte key, 8,192 bytes of metadata, a null value and a whole read of an empty object", async () => {
    const bucket = createFakeR2();
    await bucket.put("k".repeat(1024), null, { customMetadata: { a: "x".repeat(8191) } });
    expect(await (await bucket.get("k".repeat(1024)))?.text()).toBe("");
    expect(await bucket.get("missing", { range: { offset: 50 } })).toBeNull();
  });

  it("reads one object's body once, whichever way it was read first", async () => {
    const bucket = createFakeR2({ f: "abc" });
    const firstReads: Record<string, (object: NonNullable<Awaited<ReturnType<Bucket["get"]>>>) => Promise<unknown>> = {
      text: (o) => o.text(),
      arrayBuffer: (o) => o.arrayBuffer(),
      blob: (o) => o.blob(),
      body: (o) => new Response(o.body).text(),
      cancel: (o) => o.body.cancel(),
    };
    const seen: Record<string, unknown> = {};
    for (const [name, read] of Object.entries(firstReads)) {
      const object = await bucket.get("f");
      if (!object) throw new Error("expected the seeded object");
      await read(object);
      seen[name] = [object.bodyUsed, await answerOf(object.text()), await answerOf(object.arrayBuffer()), await answerOf(object.blob())];
    }
    const refused = [true, USED, USED, USED];
    expect(seen).toEqual({ text: refused, arrayBuffer: refused, blob: refused, body: refused, cancel: refused });
  });

  it("leaves a body that was only looked at readable, and refuses one a reader holds", async () => {
    const bucket = createFakeR2({ f: "abc" });
    const looked = await bucket.get("f");
    expect([looked?.body === looked?.body, looked?.bodyUsed, await looked?.text()]).toEqual([true, false, "abc"]);

    const held = await bucket.get("f");
    held?.body.getReader();
    expect(await answerOf(held?.text() ?? Promise.resolve())).toBe("TypeError: This ReadableStream is currently locked to a reader.");
  });
});

describe("createFakeR2 — sha256 checksum refusals", () => {
  const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

  async function refusalOf(pending: Promise<unknown>): Promise<{ isError: boolean; name: unknown; code: unknown }> {
    try {
      await pending;
    } catch (thrown) {
      const error = thrown as Error & { code?: unknown };
      return { isError: thrown instanceof Error, name: error.name, code: error.code };
    }
    throw new Error("expected put to reject");
  }

  const mismatches: { label: string; body: string; sha256: string | Uint8Array }[] = [
    { label: "a hex digest of a different body", body: "hellO", sha256: HELLO_SHA256 },
    { label: "a byte digest of a different body", body: "hellO", sha256: hexToBytes(HELLO_SHA256) },
  ];

  for (const { label, body, sha256 } of mismatches) {
    it(`rejects ${label} as R2Error 10037 and stores nothing`, async () => {
      const bucket = createFakeR2();
      expect(await refusalOf(bucket.put("k", body, { sha256 }))).toEqual({ isError: true, name: "R2Error", code: 10037 });
      expect(await bucket.head("k")).toBeNull();
    });
  }

  const malformed: { label: string; sha256: string | Uint8Array; message: string }[] = [
    { label: "a truncated hex digest", sha256: HELLO_SHA256.slice(0, -2), message: "SHA-256 is 64 hex characters, not 62" },
    { label: "an empty hex digest", sha256: "", message: "SHA-256 is 64 hex characters, not 0" },
    { label: "a truncated byte digest", sha256: hexToBytes(HELLO_SHA256).subarray(1), message: "SHA-256 is 32 bytes, not 31" },
    { label: "a non-hex digest", sha256: `${HELLO_SHA256.slice(0, -1)}g`, message: "Provided SHA-256 wasn't a valid hex string" },
  ];

  for (const { label, sha256, message } of malformed) {
    it(`rejects ${label} as a TypeError with no code and stores nothing`, async () => {
      const bucket = createFakeR2();
      const thrown = await bucket.put("k", "hello", { sha256 }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(thrown).toBeInstanceOf(TypeError);
      expect((thrown as TypeError).message).toBe(message);
      expect(thrown).not.toHaveProperty("code");
      expect(await bucket.head("k")).toBeNull();
    });
  }

  it("leaves an existing object untouched when the replacement is refused", async () => {
    const bucket = createFakeR2({ k: "original" });
    await refusalOf(bucket.put("k", "hellO", { sha256: HELLO_SHA256 }));
    expect(await (await bucket.get("k"))?.text()).toBe("original");
  });

  it("verifies a streamed body against its digest", async () => {
    const bucket = createFakeR2(undefined, { streamsHaveKnownLength: true });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("hel"));
        controller.enqueue(new TextEncoder().encode("lo"));
        controller.close();
      },
    });
    await bucket.put("k", stream, { sha256: HELLO_SHA256.toUpperCase() });
    expect(await (await bucket.get("k"))?.text()).toBe("hello");
  });

  it("verifies the viewed bytes of an offset ArrayBufferView, not its whole buffer", async () => {
    const bucket = createFakeR2();
    const backing = new TextEncoder().encode("xxhelloyy");
    await bucket.put("k", backing.subarray(2, 7), { sha256: HELLO_SHA256 });
    expect(await (await bucket.get("k"))?.text()).toBe("hello");
  });
});

describe("createFakeD1 — platform refusals", () => {
  it("refuses at bind an undefined and a plain object, as D1 does, and takes every value D1 takes", () => {
    const statement = createFakeD1().prepare("select ?");
    expect(() => statement.bind(undefined)).toThrow(new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'"));
    expect(() => statement.bind({ id: 1 })).toThrow(new Error("D1_TYPE_ERROR: Type 'object' not supported for value '[object Object]'"));
    expect(() => statement.bind(null, 1, "a", true, [0, 255], new ArrayBuffer(1), new Uint8Array(1))).not.toThrow();
  });

  it("rolls back a guarded batch whose write matched no row", async () => {
    const client = createD1Client(
      createFakeD1(() => []),
      { logger: nullLogger },
    );
    const outcome = await client.batch([sql`UPDATE t SET a = ${1} WHERE id = ${2}`, requireRowsWritten()]);
    expect(outcome).toMatchObject({
      ok: false,
      error: { message: "a guarded statement in this batch wrote no row, so the batch was rolled back" },
    });
  });

  it("commits the same guarded batch once the write reports a row", async () => {
    const db = createFakeD1(() => [], { rowsWritten: () => 1 });
    const client = createD1Client(db, { logger: nullLogger });
    const outcome = await client.batch([sql`UPDATE t SET a = ${1} WHERE id = ${2}`, requireRowsWritten()]);
    expect(outcome.ok).toBe(true);
  });

  it("leaves a guard behind a non-write inert", async () => {
    const client = createD1Client(
      createFakeD1(() => []),
      { logger: nullLogger },
    );
    expect((await client.batch([sql`SELECT 1`, requireRowsWritten()])).ok).toBe(true);
  });
});

describe("createFakeCacheStorage", () => {
  const server = createFakeAssetsFetcher({ "/a.css": "a", "/b.js": "b" });

  it("stores what addAll fetched and answers each match with a fresh body", async () => {
    const cache = await createFakeCacheStorage({ fetch: server.fetch }).open("v1");
    await cache.addAll(["/a.css", "http://test/b.js"]);
    expect(await (await cache.match("http://test/a.css"))?.text()).toBe("a");
    expect(await (await cache.match(new Request("http://test/a.css")))?.text()).toBe("a");
    expect(await (await cache.match("/b.js"))?.text()).toBe("b");
  });

  it("refuses the whole addAll when any response is not ok, as a real Cache does", async () => {
    const cache = await createFakeCacheStorage({ fetch: server.fetch }).open("v1");
    await expect(cache.addAll(["/a.css", "/missing"])).rejects.toThrow(TypeError);
    expect(await cache.match("/a.css")).toBeUndefined();
  });

  it("refuses the whole addAll with an InvalidStateError when two requests name one URL, as a real Cache does", async () => {
    const cache = await createFakeCacheStorage({ fetch: server.fetch }).open("v1");
    const refusal = await cache.addAll(["/a.css", "http://test/a.css"]).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(DOMException);
    expect((refusal as DOMException).name).toBe("InvalidStateError");
    expect(await cache.match("/a.css")).toBeUndefined();
  });

  it("rejects addAll with no network, and matches no non-GET request", async () => {
    const storage = createFakeCacheStorage();
    const cache = await storage.open("v1");
    await expect(cache.addAll(["/a.css"])).rejects.toThrow("Failed to fetch");
    expect(await cache.match(new Request("http://test/a.css", { method: "POST" }))).toBeUndefined();
  });

  it("matches and stores without regard to a fragment, as a real Cache does", async () => {
    const cache = await createFakeCacheStorage({ fetch: server.fetch }).open("v1");
    await cache.addAll(["/a.css#x"]);
    expect(await (await cache.match("/a.css"))?.text()).toBe("a");
    expect(await (await cache.match(new Request("http://test/a.css#y")))?.text()).toBe("a");
    const refusal = await cache.addAll(["/b.js", "/b.js#x"]).catch((error: unknown) => error);
    expect((refusal as DOMException).name).toBe("InvalidStateError");
  });

  it("lists, keeps and deletes caches by name", async () => {
    const storage = createFakeCacheStorage();
    await storage.open("v1");
    await storage.open("v2");
    expect(await storage.keys()).toEqual(["v1", "v2"]);
    expect(await storage.delete("v1")).toBe(true);
    expect(await storage.delete("v1")).toBe(false);
    expect(await storage.keys()).toEqual(["v2"]);
  });
});

type LimitOptions = Parameters<ReturnType<typeof createFakeRateLimit>["limit"]>[0];

describe("createFakeRateLimit", () => {
  const admits = async (limiter: ReturnType<typeof createFakeRateLimit>, keys: readonly string[]): Promise<boolean[]> => {
    const results: boolean[] = [];
    for (const key of keys) results.push((await limiter.limit({ key })).success);
    return results;
  };

  it("admits limit calls for a key within a window and refuses the next", async () => {
    const limiter = createFakeRateLimit({ limit: 2, period: 60, now: () => 0 });
    expect(await admits(limiter, ["a", "a", "a"])).toEqual([true, true, false]);
  });

  it("counts each key apart", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    expect(await admits(limiter, ["a", "b", "a"])).toEqual([true, true, false]);
  });

  it("does not count a refused call, so the next window admits once and refuses again", async () => {
    let at = 0;
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => at });
    const first = await admits(limiter, ["a", "a", "a"]);
    at = 60_000;
    expect({ first, next: await admits(limiter, ["a", "a"]) }).toEqual({ first: [true, false, false], next: [true, false] });
  });

  it("aligns a 10-second window to the clock, not to the first call", async () => {
    let at = 9_999;
    const limiter = createFakeRateLimit({ limit: 1, period: 10, now: () => at });
    const results = await admits(limiter, ["a", "a"]);
    at = 10_000;
    results.push(...(await admits(limiter, ["a"])));
    expect(results).toEqual([true, false, true]);
  });

  it("aligns a 60-second window to the clock, not to the first call", async () => {
    let at = 59_999;
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => at });
    const results = await admits(limiter, ["a"]);
    at = 60_000;
    results.push(...(await admits(limiter, ["a"])));
    at = 119_999;
    results.push(...(await admits(limiter, ["a"])));
    expect(results).toEqual([true, true, false]);
  });

  it("records every key asked on keys, in order, refused ones included and invalid calls excluded", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    await admits(limiter, ["a", "a"]);
    await limiter.limit({ key: 1 } as unknown as LimitOptions).catch(() => undefined);
    await admits(limiter, ["b"]);
    expect(limiter.keys).toEqual(["a", "a", "b"]);
  });

  it("counts an absent key under the empty key", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    const results = [(await limiter.limit({} as LimitOptions)).success, (await limiter.limit({} as LimitOptions)).success];
    expect({ results, keys: limiter.keys }).toEqual({ results: [true, false], keys: ["", ""] });
  });

  it("admits a first call on the wall clock when no clock is given", async () => {
    expect(await createFakeRateLimit({ limit: 1, period: 10 }).limit({ key: "a" })).toEqual({ success: true });
  });
});

describe("createFakeRateLimit — platform refusals", () => {
  it("refuses a period other than 10 or 60", () => {
    expect(() => createFakeRateLimit({ limit: 1, period: 30 as never })).toThrow("createFakeRateLimit: period must be 10 or 60, got 30");
  });

  it.each([
    [0, "0"],
    [-1, "-1"],
    [1.5, "1.5"],
    [Number.NaN, "null"],
  ])("refuses a limit of %p, which is not a positive integer", (limit, shown) => {
    expect(() => createFakeRateLimit({ limit, period: 60 })).toThrow(`createFakeRateLimit: limit must be a positive integer, got ${shown}`);
  });

  it.each([
    [null, "invalid rate limit options"],
    ["a", "invalid rate limit options"],
    [{ key: "a", foo: 1, bar: 2 }, "bad rate limit options: [foo,bar]"],
    [{ key: "a", delta: 2 }, "createFakeRateLimit: `delta` overrides the binding's window, which forge's RateLimit does not declare"],
    [
      { key: "a", limit: 5, period: 10 },
      "createFakeRateLimit: `limit`, `period` overrides the binding's window, which forge's RateLimit does not declare",
    ],
    [{ key: 1 }, "invalid key: 1"],
    [{ key: null }, "invalid key: null"],
  ])("rejects limit(%p)", async (options, message) => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    await expect(limiter.limit(options as unknown as LimitOptions)).rejects.toThrow(message);
  });

  it("does not count a rejected call, so the next valid call is admitted and the one after refused", async () => {
    const limiter = createFakeRateLimit({ limit: 1, period: 60, now: () => 0 });
    const rejected = await limiter.limit({ key: "a", delta: 2 } as unknown as LimitOptions).catch((error: unknown) => error);
    const results = [(await limiter.limit({ key: "a" })).success, (await limiter.limit({ key: "a" })).success];
    expect({ rejected: rejected instanceof Error, results }).toEqual({ rejected: true, results: [true, false] });
  });
});

describe("createFakeKV — values and listings as KV stores them", () => {
  const NOT_A_VALUE = "KV put() accepts only strings, ArrayBuffers, ArrayBufferViews, and ReadableStreams as values.";

  it.each([
    [5, "5"],
    [true, "true"],
    [null, "null"],
    [undefined, "undefined"],
    [7n, "7"],
  ])("stores %p as its text, as KV does", async (value, stored) => {
    const kv = createFakeKV();
    await kv.put("k", value as unknown as string);
    expect(await kv.get("k", { type: "text" })).toBe(stored);
  });

  it.each([
    ["a plain object", { a: 1 }],
    ["an array", [1]],
    ["a Date", new Date(0)],
    ["a Blob", new Blob(["x"])],
    ["a function", () => 1],
  ])("refuses %s as a value, keeping what was stored", async (_name, value) => {
    const kv = createFakeKV({ k: "before" });
    await expect(kv.put("k", value as unknown as string)).rejects.toThrow(new TypeError(NOT_A_VALUE));
    expect(await kv.get("k", { type: "text" })).toBe("before");
  });

  it("takes a value of 25 MiB and refuses one byte more", async () => {
    const kv = createFakeKV();
    await kv.put("k", new Uint8Array(26_214_400));
    await expect(kv.put("k", new Uint8Array(26_214_401))).rejects.toThrow(
      new Error("KV PUT failed: 413 Value length of 26214401 exceeds limit of 26214400."),
    );
  });

  it("measures a list prefix in UTF-8 bytes, taking 512 and refusing 513", async () => {
    const kv = createFakeKV({ a: "1" });
    expect((await kv.list({ prefix: "é".repeat(256) })).keys).toEqual([]);
    for (const [prefix, bytes] of [
      ["x".repeat(513), 513],
      ["é".repeat(257), 514],
    ] as const) {
      const refusal = `KV GET failed: 414 UTF-8 encoded length of ${bytes} exceeds key length limit of 512.`;
      await expect(kv.list({ prefix })).rejects.toThrow(new Error(refusal));
    }
  });

  it("refuses an unknown read type of a key it holds, and answers null for one it does not", async () => {
    const kv = createFakeKV({ k: "v" });
    const type = "blob" as unknown as "stream";
    const refusal = new TypeError('Unknown response type. Possible types are "text", "arrayBuffer", "json", and "stream".');
    await expect(kv.get("k", type)).rejects.toThrow(refusal);
    await expect(kv.getWithMetadata("k", { type })).rejects.toThrow(refusal);
    expect(await kv.get("missing", type)).toBeNull();
  });

  it.each([
    ["a Date", { d: new Date(0) }, { d: "1970-01-01T00:00:00.000Z" }],
    ["an undefined member", { a: undefined, b: 1 }, { b: 1 }],
    ["zero", 0, 0],
  ])("answers metadata holding %s as its JSON, from both reads", async (_name, metadata, stored) => {
    const kv = createFakeKV();
    await kv.put("k", "v", { metadata });
    expect((await kv.getWithMetadata("k", { type: "text" })).metadata).toStrictEqual(stored);
    expect((await kv.list()).keys).toStrictEqual([{ name: "k", metadata: stored }]);
  });

  it("keeps the bytes a buffer held at the put, not what the caller writes to it later", async () => {
    const kv = createFakeKV();
    const bytes = new Uint8Array([1, 2]);
    const held = [kv.put("view", bytes), kv.put("buffer", bytes.buffer)];
    bytes[0] = 9;
    await Promise.all(held);
    for (const key of ["view", "buffer"]) expect([...new Uint8Array((await kv.get(key, { type: "arrayBuffer" })) as ArrayBuffer)]).toEqual([1, 2]);
  });

  it("lists keys in UTF-8 byte order", async () => {
    const kv = createFakeKV({ "\u{1F600}": "", "\uFF21": "", b: "", B: "" });
    expect((await kv.list()).keys.map(({ name }) => name)).toEqual(["B", "b", "\uFF21", "\u{1F600}"]);
  });

  it("continues past a page deleted since it was listed, and reads an empty cursor as the start", async () => {
    const kv = createFakeKV({ a: "", b: "", c: "", d: "" });
    const first = await kv.list({ limit: 2 });
    for (const { name } of first.keys) await kv.delete(name);
    const rest = await kv.list({ limit: 2, cursor: first.cursor as string });
    expect([rest.keys.map(({ name }) => name), rest.list_complete]).toEqual([["c", "d"], true]);
    expect((await kv.list({ cursor: "" })).keys.map(({ name }) => name)).toEqual(["c", "d"]);
  });
});

describe("createFakeR2 — listings as R2 answers them", () => {
  const pagesOf = async (bucket: ReturnType<typeof createFakeR2>, limit: number) => {
    const pages: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await bucket.list({ prefix: "p/", delimiter: "/", limit, ...(cursor === undefined ? {} : { cursor }) });
      pages.push([page.objects.map(({ key }) => key), page.delimitedPrefixes]);
      cursor = page.cursor;
    } while (cursor !== undefined);
    return pages;
  };

  it("pages a delimited listing with its keys and prefixes in one name order", async () => {
    const bucket = createFakeR2({ "p/a": "", "p/b/1": "", "p/b/2": "", "p/c": "", "p/d/1": "" });
    expect(await pagesOf(bucket, 2)).toEqual([
      [["p/a"], ["p/b/"]],
      [["p/c"], ["p/d/"]],
    ]);
    expect(await pagesOf(bucket, 1)).toEqual([
      [["p/a"], []],
      [[], ["p/b/"]],
      [["p/c"], []],
      [[], ["p/d/"]],
    ]);
  });

  it("continues past a page deleted since it was listed, and reads an empty cursor as the start", async () => {
    const bucket = createFakeR2({ a: "", b: "", c: "", d: "" });
    const first = await bucket.list({ limit: 2 });
    await bucket.delete(first.objects.map(({ key }) => key));
    const rest = await bucket.list({ limit: 2, cursor: first.cursor });
    expect([rest.objects.map(({ key }) => key), rest.truncated]).toEqual([["c", "d"], false]);
    expect((await bucket.list({ cursor: "" })).objects.map(({ key }) => key)).toEqual(["c", "d"]);
  });

  it("answers absent metadata as an empty object on every read", async () => {
    const bucket = createFakeR2();
    const answers = [await bucket.put("k", "v"), await bucket.head("k"), await bucket.get("k"), (await bucket.list()).objects[0]];
    expect(answers.map((object) => [object?.httpMetadata, object?.customMetadata])).toEqual(Array.from({ length: 4 }, () => [{}, {}]));
  });

  it("lists keys in UTF-8 byte order", async () => {
    const bucket = createFakeR2({ "\u{1F600}": "", "\uFF21": "", b: "", B: "" });
    expect((await bucket.list()).objects.map(({ key }) => key)).toEqual(["B", "b", "\uFF21", "\u{1F600}"]);
  });

  it("keeps the bytes and the metadata held at the put, not what the caller writes to them later", async () => {
    const bucket = createFakeR2();
    const bytes = new Uint8Array([1, 2]);
    const customMetadata = { owner: "jane" };
    const put = bucket.put("k", bytes, { customMetadata });
    bytes[0] = 9;
    customMetadata.owner = "mallory";
    await put;
    const object = await bucket.get("k");
    expect([[...new Uint8Array((await object?.arrayBuffer()) as ArrayBuffer)], object?.customMetadata]).toEqual([[1, 2], { owner: "jane" }]);
  });
});

describe("createFakeAssetsFetcher — platform refusals", () => {
  it.each(["POST", "DELETE", "PUT", "OPTIONS"])("answers %s of an asset it holds with 405", async (method) => {
    const assets = createFakeAssetsFetcher({ "/a.css": "a" });
    const answers = [await assets.fetch("http://x/a.css", { method }), await assets.fetch(new Request("http://x/a.css", { method }))];
    expect(answers.map(({ status }) => status)).toEqual([405, 405]);
    expect((await assets.fetch("http://x/missing.css", { method })).status).toBe(404);
  });
});

describe("createFakeCacheStorage — platform refusals", () => {
  it("refuses the whole addAll for a partial response, and for a response that varies on *", async () => {
    for (const answer of [
      { status: 206, headers: {} },
      { status: 200, headers: { vary: "Accept, *" } },
    ]) {
      const cache = await createFakeCacheStorage({
        fetch: async (request) => (request.url.endsWith("/bad") ? new Response("x", answer) : new Response("ok")),
      }).open("v1");
      await expect(cache.addAll(["/good", "/bad"])).rejects.toBeInstanceOf(TypeError);
      expect(await cache.match("/good")).toBeUndefined();
    }
  });

  it("refuses a non-GET request before it fetches anything", async () => {
    let fetched = 0;
    const cache = await createFakeCacheStorage({ fetch: async () => new Response(`${++fetched}`) }).open("v1");
    await expect(cache.addAll(["/good", new Request("http://test/a", { method: "POST" })])).rejects.toBeInstanceOf(TypeError);
    expect([fetched, await cache.match("/good")]).toEqual([0, undefined]);
  });
});

describe("createFakeD1 — an empty batch", () => {
  it("refuses it as D1 does, from the database and from a session", async () => {
    const db = createFakeD1();
    const refusal = new Error("D1_ERROR: No SQL statements detected.");
    await expect(db.batch([])).rejects.toThrow(refusal);
    await expect(db.withSession?.("first-primary").batch([])).rejects.toThrow(refusal);
    expect(await createD1Client(db, { logger: nullLogger }).batch([])).toMatchObject({ ok: false, error: { kind: "unavailable" } });
  });
});
