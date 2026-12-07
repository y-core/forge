---
title: Workers KV store
description: "Read and write a Workers KV namespace through a codec you choose, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/kv`

You keep a value that outlives the request — a cached response, a flag set, a session — in a Workers KV namespace. The store reads and writes it
through a codec you choose, keeps several logical stores apart in one namespace with a prefix, and answers each call with a `Result`.

```ts
import { createKVStore, createJsonCodec } from "@y-core/forge/storage/kv";
```

---

## Getting started

Check the binding at app level, then resolve the store in the handler with its options. The `| null` in the resolver's return type belongs to
`required: false` alone; under the default it throws, so the non-null assertion is correct here:

```ts
import { createJsonCodec, resolveKVStore, validateKVBinding } from "@y-core/forge/storage/kv";

app.use("*", validateKVBinding("SESSIONS_KV"));

const sessions = resolveKVStore<Bindings, StoredSession>(c, {
  binding: (c) => c.env.SESSIONS_KV,
  store: { codec: createJsonCodec<StoredSession>() },
})!;
```

Why the resolver throws on an absent binding while every read answers a `Result` is [`FORGE_ERRORS.md`][fe-5e] §5e's; the two-step lifecycle is
[`STORAGE_BINDINGS.md`][sb-4a] §4a's.

---

## Caching values in KV

```ts
import { createKVStore, createJsonCodec } from "@y-core/forge/storage/kv";

const cache = createKVStore<Flags>(c.env.CACHE, { codec: createJsonCodec<Flags>(), prefix: "flags", defaultTtl: 3600 });

// Read-through: returns the cached value, or computes it, writes it, and returns it.
const flags = await cache.getOrSet("v1", () => fetchFlagsFromOrigin(), { ttl: 300 });
if (flags.ok) applyFlags(flags.data);

await cache.set("v1", next, { metadata: { source: "admin" } });
const entry = await cache.getWithMeta<{ source: string }>("v1"); // { value, metadata }
const page = await cache.list({ limit: 100 }); // { keys, cursor?, complete }
```

Each option shaping the store is a decision rather than a default to copy. **`prefix`** is what lets one namespace host several logical
stores: it is added on write and stripped from every read and every key `list` returns, so the keys you see are the keys you wrote. **`defaultTtl`**
is the fallback for a write that names no `ttl`; a per-write `ttl` wins. **`logger`** takes the `get` decode-error record and the `getOrSet`
cache-miss record, which are the only things the store logs. TTLs are seconds and the platform enforces a floor —
[`STORAGE_BINDINGS.md`][sb-2c] §2c.

---

## Storing something other than JSON in KV

The codec is the one choice `createKVStore` makes you think about: it selects both the KV `get` overload the store calls and the type that flows
through every operation.

```ts
import { createBytesCodec, createKVStore, createTextCodec } from "@y-core/forge/storage/kv";

const tokens = createKVStore<string>(c.env.TOKENS, { codec: createTextCodec() }); // strings on the wire, unchanged
const blobs = createKVStore<Uint8Array>(c.env.BLOBS, { codec: createBytesCodec() }); // Uint8Array here, ArrayBuffer there
```

`createJsonCodec<T>()` is the default, for records and arrays. Which to pick for a given namespace is [`STORAGE_BINDINGS.md`][sb-2a] §2a's.

The store reads with the wire form that a custom codec's `type` names, so `decode` receives that form and no other.

---

## Running without a binding in development

`required: false` turns an absent binding into `null` instead of a throw, for a feature the app can serve without. `resolveObjectStore` in
`@y-core/forge/storage/r2` takes the same option.

```ts
import { createJsonCodec, resolveKVStore } from "@y-core/forge/storage/kv";

const logStore = resolveKVStore<Bindings>(c, {
  binding: (c) => c.env.LOGS_KV,
  required: false, // null when absent — drop the KV log channel locally
  store: { codec: createJsonCodec() },
});
```

Declare the same binding `optional: true` in the env schema so the registered check states what the code already does
([`STORAGE_BINDINGS.md`][sb-4b] §4b). Which features may degrade this way, and which shall keep `required` at its default and fail closed, are
[§5a][sb-5a] and [§5b][sb-5b].

---

## Testing against a fake namespace

The store is written against `KVNamespaceLike`, a structural contract that describes only the surface forge calls, so a stub implementing that
much is accepted with no cast ([`STORAGE_BINDINGS.md`][sb-4c] §4c). `createFakeKV` from `@y-core/forge/testing` is one:

```ts
import { createKVStore, createJsonCodec } from "@y-core/forge/storage/kv";
import { createFakeKV } from "@y-core/forge/testing";

const kv = createKVStore<StoredSession>(createFakeKV({ "sess||abc": JSON.stringify(session) }), { codec: createJsonCodec<StoredSession>(), prefix: "sess" });
```

Seed the fake in the **stored** key space, not the store's: its keys carry the `prefix||` join, because that is what the store writes. The fakes
themselves are [`TEST_RUNNERS.md`][tr-7b] §7b's.

---

## Gotchas

- **KV is eventually consistent and globally cached.** A write is not immediately visible everywhere it can be read. Data a reader expects to see
  the moment it is written belongs in D1.
- **A `prefix` is a namespace, not a permission.** It keeps two logical stores from colliding inside one namespace; it does nothing to stop a
  handler reading another prefix. Gate a sensitive read in the handler.
- **`getOrSet` is not a lock.** Two concurrent misses both run the factory and both write — fine for a cache, wrong for anything that is safe to
  run only once.
- **An empty-string `prefix` throws at `createKVStore`**, because it is a programming error that would silently mean "no prefix". Omit
  `prefix` for an unprefixed store.
- **A `prefix` containing `||` or ending with `|` throws at `createKVStore`.** Either would let a prefix and a key join into another store's
  name.
- **A key containing the reserved `||` separator, or starting with `|`, fails the call.** The operation answers `{ ok: false, error }` and does
  not reach KV. A `list` prefix is checked the same way.

---

## See also

- [`docs/STORAGE_BINDINGS.md`][sb] §2 — the rulings on the KV store: codecs, TTLs and the store's operations
- [`docs/STORAGE_BINDINGS.md`][sb-5a] §5 — which bindings may be absent in development
- [`docs/STRUCTURED_LOGGING.md`][sl-2d] §2d — choosing the KV log channel by environment
- [`src/storage/README.md`][storage-readme] — the D1, R2 and backup clients beside this one

[fe-5e]: ../../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[sb]: ../../../docs/STORAGE_BINDINGS.md
[sb-2a]: ../../../docs/STORAGE_BINDINGS.md#2a-createkvstore-wraps-a-kv-namespace
[sb-2c]: ../../../docs/STORAGE_BINDINGS.md#2c-kvstore-operations-and-ttl-limits
[sb-4a]: ../../../docs/STORAGE_BINDINGS.md#4a-resolve-and-validate-are-separate-functions
[sb-4b]: ../../../docs/STORAGE_BINDINGS.md#4b-registering-binding-checks
[sb-4c]: ../../../docs/STORAGE_BINDINGS.md#4c-structural-contracts--cast-free-platform-bindings
[sb-5a]: ../../../docs/STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev
[sb-5b]: ../../../docs/STORAGE_BINDINGS.md#5b-never-degrade-security
[sl-2d]: ../../../docs/STRUCTURED_LOGGING.md#2d-channel-selection-by-environment
[storage-readme]: ../README.md
[tr-7b]: ../../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
