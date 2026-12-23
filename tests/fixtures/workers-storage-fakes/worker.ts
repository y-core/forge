import type { KVNamespace } from "../../../src/storage/kv/types";
import type { R2BucketLike, R2ObjectBodyLike } from "../../../src/storage/r2/types";
import { createFakeKV, createFakeR2 } from "../../../src/testing/fakes";

interface Env {
  CACHE: KVNamespace;
  MEDIA: R2BucketLike;
}

type Row = (bucket: R2BucketLike) => Promise<unknown>;

const LONG_KEY = "k".repeat(1025);

const ranged =
  (key: string, range: { offset?: number; length?: number; suffix?: number }): Row =>
  async (bucket) =>
    (await bucket.get(key, { range }))?.text() ?? null;

const readAfter =
  (first: (object: R2ObjectBodyLike) => unknown): Row =>
  async (bucket) => {
    const object = await bucket.get("f");
    if (object === null) throw new Error("the row's object was not seeded");
    await first(object);
    return object.text();
  };

const R2_ROWS: Record<string, Row> = {
  "stream of unknown length": (bucket) => bucket.put("f", new Blob(["x"]).stream().pipeThrough(new TransformStream())),
  "number value": (bucket) => bucket.put("f", 42 as unknown as string),
  "object value": (bucket) => bucket.put("f", { a: 1 } as unknown as string),
  "number value on a long key": (bucket) => bucket.put(LONG_KEY, 42 as unknown as string),
  "malformed digest on a long key": (bucket) => bucket.put(LONG_KEY, "v", { sha256: "0" }),
  "malformed digest of a stream": (bucket) => bucket.put("f", new Blob(["x"]).stream().pipeThrough(new TransformStream()), { sha256: "0" }),
  "null value": async (bucket) => (await bucket.put("n", null)).size,
  "put long key": (bucket) => bucket.put(LONG_KEY, "v"),
  "put long key in fewer characters": (bucket) => bucket.put("é".repeat(513), "v"),
  "put 1024-byte key": async (bucket) => (await bucket.put("k".repeat(1024), "v")).size,
  "get long key": (bucket) => bucket.get(LONG_KEY),
  "head long key": (bucket) => bucket.head(LONG_KEY),
  "delete long key": (bucket) => bucket.delete(["n", LONG_KEY]),
  "metadata 9000": (bucket) => bucket.put("m", "v", { customMetadata: { a: "x".repeat(9000) } }),
  "metadata 8193": (bucket) => bucket.put("m", "v", { customMetadata: { a: "x".repeat(8192) } }),
  "metadata 8192": async (bucket) => (await bucket.put("m", "v", { customMetadata: { a: "x".repeat(8191) } })).size,
  "metadata over the limit in two-byte characters": (bucket) => bucket.put("m", "v", { customMetadata: { a: "ж".repeat(4096) } }),
  "metadata at the limit in two-byte characters": async (bucket) => (await bucket.put("m", "v", { customMetadata: { ab: "ж".repeat(4095) } })).size,
  "range zero length": ranged("f", { offset: 0, length: 0 }),
  "range zero suffix": ranged("f", { suffix: 0 }),
  "range negative offset": ranged("f", { offset: -1 }),
  "range negative length": ranged("f", { offset: 0, length: -1 }),
  "range negative suffix": ranged("f", { suffix: -1 }),
  "range NaN offset": ranged("f", { offset: Number.NaN }),
  "range fractional offset": ranged("f", { offset: 1.5 }),
  "range fractional length": ranged("f", { length: 2.5 }),
  "range fractional suffix": ranged("f", { suffix: 2.5 }),
  "range suffix with offset": ranged("f", { suffix: 2, offset: 1 }),
  "range suffix with length": ranged("f", { suffix: 2, length: 1 }),
  "range past the end": ranged("f", { offset: 10 }),
  "range overrun": ranged("f", { offset: 8, length: 100 }),
  "range suffix overrun": ranged("f", { suffix: 100 }),
  "range infinite length": ranged("f", { offset: 0, length: Number.POSITIVE_INFINITY }),
  "range infinite offset": ranged("f", { offset: Number.POSITIVE_INFINITY }),
  "range infinite suffix": ranged("f", { suffix: Number.POSITIVE_INFINITY }),
  "range malformed on a missing key": ranged("missing", { offset: -1 }),
  "range past the end of a missing key": ranged("missing", { offset: 50 }),
  "range offset on an empty object": ranged("empty", { offset: 0 }),
  "range suffix on an empty object": ranged("empty", { suffix: 1 }),
  "range naming nothing on an empty object": ranged("empty", {}),
  "text after text": readAfter((object) => object.text()),
  "text after arrayBuffer": readAfter((object) => object.arrayBuffer()),
  "text after blob": readAfter((object) => object.blob()),
  "text after reading body": readAfter((object) => new Response(object.body).text()),
  "text after canceling body": readAfter((object) => object.body.cancel()),
  "text after looking at body": readAfter((object) => object.body.locked),
  "text while a reader holds body": readAfter((object) => object.body.getReader()),
  "object kept after every refusal": async (bucket) => (await bucket.get("f"))?.text(),
};

async function answerOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { answer: await run() };
  } catch (thrown) {
    return String(thrown);
  }
}

async function runR2(bucket: R2BucketLike): Promise<Record<string, unknown>> {
  await bucket.put("f", "abcdefghij");
  await bucket.put("empty", "");
  const answers: Record<string, unknown> = {};
  for (const [name, row] of Object.entries(R2_ROWS)) answers[name] = await answerOf(() => row(bucket));
  return answers;
}

async function runKV(kv: KVNamespace): Promise<Record<string, unknown>> {
  const now = Math.floor(Date.now() / 1000);
  const kept = async (key: string, options: { expiration: number; expirationTtl: number }) => {
    await kv.put(key, "v", options);
    const { expiration = 0 } = (await kv.list({ prefix: key })).keys[0] ?? {};
    // The write's clock may tick past `now`, so the expiry is named by the option it is nearest to.
    return Math.abs(expiration - now - options.expirationTtl) <= 5 ? "expirationTtl" : "expiration";
  };
  return {
    "ttl shorter than expiration": await answerOf(() => kept("shorter", { expiration: now + 9000, expirationTtl: 120 })),
    "ttl longer than expiration": await answerOf(() => kept("longer", { expiration: now + 120, expirationTtl: 9000 })),
    "ttl beside a past expiration": await answerOf(() => kept("past", { expiration: now - 60, expirationTtl: 120 })),
  };
}

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    return Response.json({
      r2: { real: await runR2(env.MEDIA), fake: await runR2(createFakeR2()) },
      kv: { real: await runKV(env.CACHE), fake: await runKV(createFakeKV()) },
    });
  },
};
