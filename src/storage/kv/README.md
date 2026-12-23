---
title: Workers KV store
description: "Read and write a Workers KV namespace through a codec you choose, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/kv`

Use this subpath to read and write a Workers KV namespace through a codec you choose, with each call answering a `Result`.

```ts
import { createKVStore, createJsonCodec } from "@y-core/forge/storage/kv";
```

## Getting started

Check the binding at app level, then resolve the store in the handler:

```ts
import { createJsonCodec, resolveKVStore, validateKVBinding } from "@y-core/forge/storage/kv";

app.use("*", validateKVBinding("SESSIONS_KV"));

const sessions = resolveKVStore<Bindings, StoredSession>(c, {
  binding: (c) => c.env.SESSIONS_KV,
  store: { codec: createJsonCodec<StoredSession>() },
});
```

## Caching values in KV

```ts
import { createKVStore, createJsonCodec } from "@y-core/forge/storage/kv";

const cache = createKVStore<Flags>(c.env.CACHE, { codec: createJsonCodec<Flags>(), prefix: "flags", defaultTtl: 3600 });

const flags = await cache.getOrSet("v1", () => fetchFlagsFromOrigin(), { ttl: 300 }); // read-through
if (flags.ok) applyFlags(flags.data);

await cache.set("v1", next, { metadata: { source: "admin" } });
const entry = await cache.getWithMeta<{ source: string }>("v1"); // { value, metadata }
const page = await cache.list({ limit: 100 }); // { keys, cursor?, complete }
```

`prefix` lets one namespace host several stores; keys you read back are the keys you wrote. `defaultTtl`, in seconds,
applies to a write that names neither `ttl` nor `expiration`. A write that names both is refused, and nothing is stored. `logger` takes the
decode-error, cache-miss and write-error records.

## Storing something other than JSON in KV

The codec sets both the KV `get` overload and the value type: `createTextCodec()` for `string`, `createBytesCodec()` for `Uint8Array`, and
`createJsonCodec<T>()` by default. A custom codec's `decode` receives the wire form its `type` names.

## Running without a binding in development

`required: false` resolves an absent binding to `null`, for a feature the app can serve without. `resolveObjectStore` in `@y-core/forge/storage/r2`
takes the same option.

```ts
import { createJsonCodec, resolveKVStore } from "@y-core/forge/storage/kv";

const logStore = resolveKVStore<Bindings>(c, {
  binding: (c) => c.env.LOGS_KV,
  required: false, // null when absent — drop the KV log channel locally
  store: { codec: createJsonCodec() },
});
```

Declare the binding `optional: true` in the env schema too. Which features may degrade this way is
[`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#5-storage-degrades-when-bindings-are-absent) §5's.

## Gotchas

- KV is eventually consistent. Keep data a reader needs the moment it is written in D1.
- A `prefix` is a namespace, not a permission. Gate a sensitive read in the handler.
- `getOrSet` is not a lock: two concurrent misses both run the factory.
- `getOrSet` answers the factory's value even when the KV write fails, and logs `kv.write-error` at `warn`. A write that always fails, such as
  a `ttl` under 60 seconds, shows only in that log and as a factory run on every call.
- In a test, the store accepts `createFakeKV` from `@y-core/forge/testing`. Seed the fake under the stored key, `prefix||key`
  ([`src/testing/README.md`](../../testing/README.md#standing-in-for-a-workers-binding)).
- A key or prefix containing `||` or starting with `|` is refused, and an empty `prefix` throws. Omit `prefix` for an unprefixed store.

## See also

- [`docs/STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#2-storagekv--kv-store) §2 — the rulings on the KV store
