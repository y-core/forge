import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { getPlatformProxy } from "wrangler";

import type { AssetsFetcher } from "../../src/app/types";
import type { KVNamespace } from "../../src/storage/kv/types";
import type { R2BucketLike } from "../../src/storage/r2/types";
import { answerD1Cases, d1CaseAnswers, D1_CASE_TABLE } from "../../src/testing/d1/d1-cases.fixture";
import { openTestD1 } from "../../src/testing/d1/open";
import { createFakeAssetsFetcher, createFakeD1, createFakeKV, createFakeR2 } from "../../src/testing/fakes";
import { serveWorker } from "../../src/testing/harness";
import { expect, harnessTest } from "./harness.fixture";

const test = harnessTest({ config: new URL("../fixtures/workers-storage-fakes/wrangler.jsonc", import.meta.url).pathname });

interface Answers {
  real: Record<string, unknown>;
  fake: Record<string, unknown>;
}

const UNKNOWN_LENGTH = "TypeError: Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)";
const NOT_A_VALUE =
  "TypeError: Failed to execute 'put' on 'R2Bucket': parameter 2 is not of type 'JsReadableStream or ArrayBuffer or ArrayBufferView or string or Blob'.";
const METADATA = "Error: put: Your metadata headers exceed the maximum allowed metadata size. (10012)";
const UNSATISFIABLE = "Error: get: The requested range is not satisfiable (10039)";
const USED = "TypeError: Body has already been used. It can only be used once. Use tee() first if you need to read it twice.";
const badKey = (operation: string): string => `Error: ${operation}: The specified object name is not valid. (10020)`;

const R2_ANSWERS = {
  "stream of unknown length": UNKNOWN_LENGTH,
  "number value": NOT_A_VALUE,
  "object value": NOT_A_VALUE,
  "number value on a long key": NOT_A_VALUE,
  "malformed digest on a long key": "TypeError: SHA-256 is 64 hex characters, not 1",
  "malformed digest of a stream": "TypeError: SHA-256 is 64 hex characters, not 1",
  "null value": { answer: 0 },
  "put long key": badKey("put"),
  "put long key in fewer characters": badKey("put"),
  "put 1024-byte key": { answer: 1 },
  "get long key": badKey("get"),
  "head long key": badKey("head"),
  "delete long key": badKey("delete"),
  "metadata 9000": METADATA,
  "metadata 8193": METADATA,
  "metadata 8192": { answer: 1 },
  "metadata over the limit in two-byte characters": METADATA,
  "metadata at the limit in two-byte characters": { answer: 1 },
  "range zero length": UNSATISFIABLE,
  "range zero suffix": UNSATISFIABLE,
  "range negative offset": "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
  "range negative length": "RangeError: Invalid range. Length (-1) must be greater than or equal to 0.",
  "range negative suffix": "RangeError: Invalid suffix. Suffix (-1) must be greater than or equal to 0.",
  "range NaN offset": "RangeError: Invalid range. Starting offset (nan) must be greater than or equal to 0.",
  "range fractional offset": "RangeError: Invalid range. Starting offset (1.5) must be an integer, not floating point.",
  "range fractional length": "RangeError: Invalid range. Length (2.5) must be an integer, not floating point.",
  "range fractional suffix": "RangeError: Invalid range. Suffix (2.5) must be an integer, not floating point.",
  "range suffix with offset": "TypeError: Suffix is incompatible with offset.",
  "range suffix with length": "TypeError: Suffix is incompatible with length.",
  "range past the end": UNSATISFIABLE,
  "range overrun": { answer: "ij" },
  "range suffix overrun": { answer: "abcdefghij" },
  "range infinite length": { answer: "abcdefghij" },
  "range infinite offset": { answer: "abcdefghij" },
  "range infinite suffix": { answer: "abcdefghij" },
  "range malformed on a missing key": "RangeError: Invalid range. Starting offset (-1) must be greater than or equal to 0.",
  "range past the end of a missing key": { answer: null },
  "range offset on an empty object": UNSATISFIABLE,
  "range suffix on an empty object": UNSATISFIABLE,
  "range naming nothing on an empty object": UNSATISFIABLE,
  "text after text": USED,
  "text after arrayBuffer": USED,
  "text after blob": USED,
  "text after reading body": USED,
  "text after canceling body": USED,
  "text after looking at body": { answer: "abcdefghij" },
  "text while a reader holds body": "TypeError: This ReadableStream is currently locked to a reader.",
  "object kept after every refusal": { answer: "abcdefghij" },
};

const KV_ANSWERS = {
  "ttl shorter than expiration": { answer: "expirationTtl" },
  "ttl longer than expiration": { answer: "expirationTtl" },
  "ttl beside a past expiration": { answer: "expirationTtl" },
};

test("the R2 and KV fakes answer each row as the real bindings do", async ({ served }) => {
  const { r2, kv } = (await (await fetch(served.origin)).json()) as { r2: Answers; kv: Answers };
  expect(r2.real).toEqual(R2_ANSWERS);
  expect(r2.fake).toEqual(R2_ANSWERS);
  expect(kv.real).toEqual(KV_ANSWERS);
  expect(kv.fake).toEqual(KV_ANSWERS);
});

async function answerOf(run: () => unknown): Promise<unknown> {
  try {
    return (await run()) ?? null;
  } catch (thrown) {
    return String(thrown);
  }
}

const answersOf = async <B>(binding: B, rows: Record<string, (binding: B) => unknown>): Promise<Record<string, unknown>> => {
  const answers: Record<string, unknown> = {};
  for (const [name, row] of Object.entries(rows)) answers[name] = await answerOf(() => row(binding));
  return answers;
};

const as = (value: unknown): string => value as string;
const readText = (kv: KVNamespace, key: string) => kv.get(key, { type: "text" });
const stores = (value: unknown) => async (kv: KVNamespace) => {
  await kv.put("v", as(value));
  return readText(kv, "v");
};
const keepsMetadata = (metadata: unknown) => async (kv: KVNamespace) => {
  await kv.put("m", "v", { metadata });
  return [(await kv.getWithMetadata("m", { type: "text" })).metadata, (await kv.list({ prefix: "m" })).keys[0]];
};
const continuesFrom = (cursor: string) => async (kv: KVNamespace) => (await kv.list({ prefix: "p/", cursor })).keys.map(({ name }) => name);

const VALUE_REFUSAL = "TypeError: KV put() accepts only strings, ArrayBuffers, ArrayBufferViews, and ReadableStreams as values.";
const TYPE_REFUSAL = 'TypeError: Unknown response type. Possible types are "text", "arrayBuffer", "json", and "stream".';
const prefixRefusal = (bytes: number) => `Error: KV GET failed: 414 UTF-8 encoded length of ${bytes} exceeds key length limit of 512.`;

const KV_ROWS: Record<string, [(kv: KVNamespace) => unknown, unknown]> = {
  number: [stores(5), "5"],
  boolean: [stores(true), "true"],
  null: [stores(null), "null"],
  undefined: [stores(undefined), "undefined"],
  bigint: [stores(7n), "7"],
  object: [stores({ a: 1 }), VALUE_REFUSAL],
  array: [stores([1]), VALUE_REFUSAL],
  date: [stores(new Date(0)), VALUE_REFUSAL],
  "25 MiB": [(kv) => kv.put("v", new Uint8Array(26_214_400)), null],
  "25 MiB and a byte": [
    (kv) => kv.put("v", new Uint8Array(26_214_401)),
    "Error: KV PUT failed: 413 Value length of 26214401 exceeds limit of 26214400.",
  ],
  "512-byte prefix": [async (kv) => (await kv.list({ prefix: "x".repeat(512) })).keys, []],
  "513-byte prefix": [(kv) => kv.list({ prefix: "x".repeat(513) }), prefixRefusal(513)],
  "514-byte prefix in fewer characters": [(kv) => kv.list({ prefix: "é".repeat(257) }), prefixRefusal(514)],
  "unknown read type": [(kv) => kv.get("v", { type: "blob" as "text" }), TYPE_REFUSAL],
  "unknown read type with metadata": [(kv) => kv.getWithMetadata("v", { type: "blob" as "text" }), TYPE_REFUSAL],
  "unknown read type of a missing key": [(kv) => kv.get("missing", { type: "blob" as "text" }), null],
  "date in metadata": [
    keepsMetadata({ d: new Date(0), u: undefined }),
    [{ d: "1970-01-01T00:00:00.000Z" }, { name: "m", metadata: { d: "1970-01-01T00:00:00.000Z" } }],
  ],
  "null metadata": [keepsMetadata(null), [null, { name: "m" }]],
  "zero metadata": [keepsMetadata(0), [0, { name: "m", metadata: 0 }]],
  "name order": [
    async (kv) => {
      for (const name of ["\u{1F600}", "\uFF21", "b", "B"]) await kv.put(`o/${name}`, "v");
      return (await kv.list({ prefix: "o/" })).keys.map(({ name }) => name);
    },
    ["o/B", "o/b", "o/\uFF21", "o/\u{1F600}"],
  ],
  "a page deleted before the next": [
    async (kv) => {
      for (const name of ["a", "b", "c", "d"]) await kv.put(`p/${name}`, "v");
      const { keys, cursor } = await kv.list({ prefix: "p/", limit: 2 });
      for (const { name } of keys) await kv.delete(name);
      return [cursor, await continuesFrom(cursor ?? "")(kv)];
    },
    [btoa("p/b"), ["p/c", "p/d"]],
  ],
  "an empty cursor": [continuesFrom(""), ["p/c", "p/d"]],
};

const listed = async (bucket: R2BucketLike, options: object) => {
  const { objects, delimitedPrefixes, truncated, cursor } = await bucket.list(options);
  return { keys: objects.map(({ key }) => key), prefixes: delimitedPrefixes, truncated, cursor };
};

const R2_ROWS: Record<string, [(bucket: R2BucketLike) => unknown, unknown]> = {
  "absent metadata": [
    async (bucket) => {
      const objects = [await bucket.put("p/a", "v"), await bucket.head("p/a"), await bucket.get("p/a"), (await bucket.list()).objects[0]];
      return objects.map((object) => [object?.httpMetadata, object?.customMetadata]);
    },
    Array.from({ length: 4 }, () => [{}, {}]),
  ],
  "a delimited listing by two": [
    async (bucket) => {
      for (const key of ["p/b/1", "p/b/2", "p/c", "p/d/1"]) await bucket.put(key, "v");
      const first = await listed(bucket, { prefix: "p/", delimiter: "/", limit: 2 });
      return [first, await listed(bucket, { prefix: "p/", delimiter: "/", limit: 2, cursor: first.cursor })];
    },
    [
      { keys: ["p/a"], prefixes: ["p/b/"], truncated: true, cursor: btoa("p/b/2") },
      { keys: ["p/c"], prefixes: ["p/d/"], truncated: false, cursor: undefined },
    ],
  ],
  "a page deleted before the next": [
    async (bucket) => {
      const { keys, cursor } = await listed(bucket, { prefix: "p/", limit: 2 });
      await bucket.delete(keys);
      return [(await listed(bucket, { prefix: "p/", cursor })).keys, (await listed(bucket, { prefix: "p/", cursor: "" })).keys];
    },
    [
      ["p/b/2", "p/c", "p/d/1"],
      ["p/b/2", "p/c", "p/d/1"],
    ],
  ],
  "name order": [
    async (bucket) => {
      for (const name of ["\u{1F600}", "\uFF21", "b", "B"]) await bucket.put(`o/${name}`, "v");
      return (await listed(bucket, { prefix: "o/" })).keys;
    },
    ["o/B", "o/b", "o/\uFF21", "o/\u{1F600}"],
  ],
};

const callsOf = <B>(rows: Record<string, [(binding: B) => unknown, unknown]>) =>
  Object.fromEntries(Object.entries(rows).map(([name, [run]]) => [name, run]));
const expectedOf = (rows: Record<string, [unknown, unknown]>) =>
  Object.fromEntries(Object.entries(rows).map(([name, [, expected]]) => [name, expected]));

let home: string;

test.beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "forge-storage-fakes-"));
});

test.afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

test("the KV and R2 fakes store, refuse and list as the real bindings do", async () => {
  const configPath = join(home, "bindings.jsonc");
  const bindings = { kv_namespaces: [{ binding: "KV", id: "fakes" }], r2_buckets: [{ binding: "R2", bucket_name: "forge-storage-fakes" }] };
  writeFileSync(configPath, JSON.stringify({ name: "forge-storage-fakes", compatibility_date: "2026-01-01", ...bindings }));
  const proxy = await getPlatformProxy<{ KV: KVNamespace; R2: R2BucketLike }>({ configPath, persist: false, remoteBindings: false, envFiles: [] });
  try {
    expect(await answersOf(proxy.env.KV, callsOf(KV_ROWS))).toEqual(expectedOf(KV_ROWS));
    expect(await answersOf(createFakeKV(), callsOf(KV_ROWS))).toEqual(expectedOf(KV_ROWS));
    expect(await answersOf(proxy.env.R2, callsOf(R2_ROWS))).toEqual(expectedOf(R2_ROWS));
    expect(await answersOf(createFakeR2(), callsOf(R2_ROWS))).toEqual(expectedOf(R2_ROWS));
  } finally {
    await proxy.dispose();
  }
});

test("D1 answers every case src/testing/d1/bun.test.ts holds openBunD1 to, and an empty batch as createFakeD1 does", async () => {
  mkdirSync(join(home, "migrations"));
  writeFileSync(join(home, "migrations", "0001_t.sql"), D1_CASE_TABLE);
  const db = await openTestD1({ migrations: join(home, "migrations") });
  try {
    expect(await answerD1Cases(db.binding)).toEqual(d1CaseAnswers);
    const refusal = "Error: D1_ERROR: No SQL statements detected.";
    expect([await answerOf(() => db.binding.batch([])), await answerOf(() => createFakeD1().batch([]))]).toEqual([refusal, refusal]);
  } finally {
    await db.dispose();
  }
});

test("the assets fake answers each method with the status the real binding does", async () => {
  const site = join(home, "site");
  mkdirSync(join(site, "public"), { recursive: true });
  writeFileSync(join(site, "public", "a.css"), "a{}");
  writeFileSync(join(site, "worker.js"), "export default { fetch: (request, env) => env.ASSETS.fetch(request) };");
  const assets = { directory: "public", binding: "ASSETS", run_worker_first: true };
  const config = join(site, "wrangler.jsonc");
  writeFileSync(config, JSON.stringify({ name: "forge-assets-fake", main: "worker.js", compatibility_date: "2026-01-01", assets }));
  const served = await serveWorker({ config });
  const statuses = async (assetsFetch: AssetsFetcher["fetch"]) => {
    const answers: Record<string, number> = {};
    for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"]) {
      for (const path of ["/a.css", "/missing.css"])
        answers[`${method} ${path}`] = (await assetsFetch(`${served.origin}${path}`, { method })).status;
    }
    return answers;
  };
  try {
    expect(await statuses(createFakeAssetsFetcher({ "/a.css": "a{}" }).fetch)).toEqual(await statuses(fetch));
  } finally {
    await served.harness.close();
  }
});
