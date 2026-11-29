---
title: Cloudflare Storage Clients
description: "Typed, codec-aware, injection-safe clients for D1, Workers KV and R2, each returning a Result and resolving its binding the same way."
audience: consumer
---

# `@y-core/forge/storage`

D1, Workers KV and R2, each behind a typed client that answers with a `Result` instead of throwing, and each reached from the request context by the
same pair of functions. Reach for it whenever a Worker has to read or write something that outlives the request.

**There is no top-level `storage` barrel.** Import from the subpath for the service you are using:

- `@y-core/forge/storage/db` — the D1 SQL database, queried through `sql` fragments and nothing else
- `@y-core/forge/storage/kv` — a Workers KV namespace, through a codec you choose
- `@y-core/forge/storage/r2` — an R2 bucket, through a swappable object-storage backend
- `@y-core/forge/storage/backup` — the D1 dumps `forge db backup` keeps in R2, listed and read from a Worker

---

## Getting started

Declare each binding once at app level, reach a client inside the handler, and branch on `result.ok`. For D1, `defineD1Binding` hands back every
piece the app mounts ([Mounting a D1 database](#mounting-a-d1-database)):

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { bindingSetSchema } from "@y-core/forge/context";
import { defineD1Binding, sql } from "@y-core/forge/storage/db";

const db = defineD1Binding<Bindings>({ name: "DB" });
applyMiddlewareChain(app, { securityHeaders, bindings: bindingSetSchema([db.spec]), globals: [...db.globals] });

async function showUser() {
  const found = await db.client(c).queryOne<{ id: string; email: string }>(sql`SELECT id, email FROM users WHERE id = ${userId}`);

  if (!found.ok) return new Response("Storage unavailable", { status: 503 });
  if (found.data === null) return new Response("Not found", { status: 404 });
  return Response.json(found.data);
}
```

`db.client(c)` **throws** when the binding is absent, while every query returns a `Result`, because a missing binding is a deployment defect while
a failed read is not — [`FORGE_ERRORS.md`][eh-5e] §5e owns that split, and [`STORAGE_BINDINGS.md`][sb-4a] §4a owns the lifecycle and the fact
that the binding check is a shape check, not a presence check.

KV and R2 take two steps — a binding check at app level and a resolver in the handler — with the store's own options passed through. The `| null`
in a resolver's return type belongs to `required: false` alone; under the default it throws, so the non-null assertion is correct there:

```ts
import { jsonCodec, resolveKVStore, validateKVBinding } from "@y-core/forge/storage/kv";
import { resolveObjectStore, validateR2Binding } from "@y-core/forge/storage/r2";

app.use("*", validateKVBinding("SESSIONS_KV"));
app.use("*", validateR2Binding("ASSETS"));

const sessions = resolveKVStore<Bindings, StoredSession>(c, {
  binding: (c) => c.env.SESSIONS_KV,
  store: { codec: jsonCodec<StoredSession>() },
})!;
const assets = resolveObjectStore<Bindings>(c, { binding: (c) => c.env.ASSETS, store: { prefix: "uploads" } })!;
```

---

## Querying D1

Every read and write takes a fragment built by the `sql` tag and resolves to a `Result`.

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const rows = await db.query<User>(sql`SELECT id, email FROM users WHERE status = ${status} LIMIT ${limit}`);
const one = await db.queryOne<User>(sql`SELECT id, email FROM users WHERE id = ${id}`); // User | null
const written = await db.execute(sql`INSERT INTO users (id, email) VALUES (${id}, ${email})`); // { rowsWritten, lastRowId? }
```

Every interpolated value becomes a `?` bind parameter, and a fragment interpolated into another fragment merges its text and concatenates its
params — so a filter can be built once and reused:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const active = sql`status = ${"active"}`;
const page = await db.query<User>(sql`SELECT * FROM users WHERE ${active} ORDER BY created_at DESC`);
```

Because the client accepts a `SqlFragment` and nothing else, a concatenated string is a compile error rather than an injection. What the fragment's
brand does and does not cover — notably an identifier such as a column name, which no bind parameter can carry — is [`STORAGE_BINDINGS.md`][sb-1b]
§1b's. In a generic helper that receives `unknown` and rejects look-alikes, `isSqlFragment(value)` is the runtime guard.

`rowsWritten` is the number of rows the statement changed, so a single write needs no `batch` to learn whether it matched. Every outcome's `meta`
also says what D1 billed and where the call ran:

```ts
import { sql } from "@y-core/forge/storage/db";

const read = await db.query(sql`SELECT id FROM users WHERE status = ${status}`);
read.meta.cost; // { rowsRead, rowsWritten, durationMs }, as D1 reported it
read.meta.servedBy; // { region, primary }
```

With no `logger`, a client writes only `warn` records — the `d1.request.budget` warnings and a `d1.query` raised by `slowQueryMs` — and drops
the per-call `debug` record. A client that `resolveD1Client` or `defineD1Binding` builds writes them to the request logger; any other client
writes them to the console. Pass `{ logger }` as `createD1Client`'s second argument, or as `resolveD1Client`'s `client` option, to log one
`d1.query` record per call with the SQL text, cost and placement. The record never carries a bound value; why that matters is
[`STORAGE_BINDINGS.md`][sb-1a] §1a's.

---

## Handling a failed query

A failed call carries a `D1Failure`, whose `kind` is what to branch on ([`STORAGE_BINDINGS.md`][sb-1g] §1g):

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

async function createUser() {
  const created = await createD1Client(c.env.DB).execute(sql`INSERT INTO users (id, email) VALUES (${id}, ${email})`);
  if (!created.ok) {
    const { kind, constraint } = created.error;
    if (kind === "constraint" && constraint?.rule === "unique") return conflict("that email is taken");
    if (kind === "overloaded" || kind === "transient") return new Response("Try again shortly", { status: 503 });
    throw created.error;
  }
}
```

A write that is safe to run twice can be retried for you. Mark it, and a `transient` failure is tried again with a jittered backoff; no other kind
ever is:

```ts
import { sql } from "@y-core/forge/storage/db";

await db.execute(sql`UPDATE users SET last_seen = ${now} WHERE id = ${id}`, { idempotent: true });
```

The kinds, what makes a write idempotent, and the retry policy are [`STORAGE_BINDINGS.md`][sb-1g] §1g's.

---

## Reading your own writes from a replica

With read replication on, a read can land on a replica that has not yet seen the request's own write. Mount `d1Sessions` and every query the
request makes goes through one session, and the response hands the client a bookmark that keeps its next request no further behind:

```ts
import { d1Sessions } from "@y-core/forge/storage/db";

app.use("*", d1Sessions<Bindings>({ binding: (c) => c.env.DB, bookmark: { cookie: "d1b" } }));
```

A write starts on the primary; a read starts from the bookmark the client sent, or from any replica when it sent none. **Without a `bookmark`
carrier, every session starts on the primary**, so mounting `d1Sessions` alone never reads a replica. The cookie carries the bookmark across a form
post and its redirect. `bookmark: { header: "x-d1-bookmark" }` is for a client that echoes the header, such as a `fetch` from your own script: a
browser following a redirect sends no custom header, so a POST → 303 → GET journey needs the cookie. Without read replication on the database,
every query reaches the primary anyway and the middleware changes nothing; when it pays off is [`STORAGE_BINDINGS.md`][sb-1g] §1g's.

---

## Querying with a long list of values

D1 caps the parameters one statement binds at `D1_LIMITS.boundParams`, and the client refuses a statement over that cap before sending it. So
bind a list as **one** JSON parameter and read it with `json_each`:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const read = await db.query<User>(
  sql`SELECT id, email FROM users WHERE email IN (SELECT value FROM json_each(${JSON.stringify(emails)}))`,
);
```

A BLOB UUID key, such as forge's own, takes its UUID strings through `unhex(value, '-')`:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const read = await createD1Client(c.env.DB).query<User>(
  sql`SELECT id, email FROM auth_users WHERE id IN (SELECT unhex(value, '-') FROM json_each(${JSON.stringify(ids)}))`,
);
```

An empty list reads no rows. The limits are [`STORAGE_BINDINGS.md`][sb-1h] §1h's.

---

## Writing many rows in bulk

A Worker invocation can send only so many queries ([`STORAGE_BINDINGS.md`][sb-1h] §1h names the cap), so one statement per row runs out long
before a large import does. Write about 1,000 rows per statement, bound as one JSON parameter:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const written = await db.execute(
  sql`INSERT INTO users (id, email)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.email') FROM json_each(${JSON.stringify(chunk)})`,
);
```

**Spread a job larger than one invocation over several.** A Queue consumer that takes one chunk per message keeps each invocation under the cap.

**Run an `UPDATE` or `DELETE` over a very large table in steps.** One statement over hundreds of thousands of rows exceeds D1's execution
limits however it is batched. Bound each statement with a key range and run the steps one after another; `purgeAuthEphemera` is forge's own
stepped delete, and its form is [`STORAGE_BINDINGS.md`][sb-1h] §1h's.

---

## Writing several statements atomically

`batch` is the transaction boundary. A later statement's failure undoes every earlier write in the same call, and each entry of the resolved array
carries its statement's rows plus the same `rowsWritten` that `execute` reports.

```ts
import { requireRowsWritten, sql } from "@y-core/forge/storage/db";

const outcome = await db.batch([
  sql`UPDATE accounts SET balance = balance - ${amount} WHERE id = ${from} AND balance >= ${amount}`,
  requireRowsWritten(),
  sql`UPDATE accounts SET balance = balance + ${amount} WHERE id = ${to}`,
]);
```

A guarded write that matches no row still commits as a success — the trap `requireRowsWritten()` exists for, appended directly after the write it
protects. That, the ban on writing `BEGIN`/`COMMIT` at runtime, and where a repository's fragments should stop and a use case's batch should start
are [`STORAGE_BINDINGS.md`][sb-1g] §1g's.

**A Queue send, an R2 put or an email is outside the batch.** To make one follow the batch's outcome, write an outbox row in the same batch and
let a scheduled handler drain it. Forge ships no helper for this; why is [`STORAGE_BINDINGS.md`][sb-1g] §1g's.

---

## Minting record identifiers

`uuidv7()` gives a primary key that is unique, non-sequential and still lexicographically ordered by creation time, so `ORDER BY id` doubles as
creation order and keyset paging needs no separate timestamp index.

```ts
import { sql, uuidv7 } from "@y-core/forge/storage/db";

await db.execute(sql`INSERT INTO orders (id, customer_id) VALUES (${uuidv7()}, ${customerId})`);
```

```sql
-- Page forward with no OFFSET scan.
SELECT * FROM orders WHERE id > ?1 ORDER BY id LIMIT 50;
```

**`TEXT` is the default.** `uuidv7Bytes()` mints the same ordered value as raw octets for a `BLOB` column; the trade, and why a UUIDv7 is never a
secret, are [`STORAGE_BINDINGS.md`][sb-1e] §1e's. Take it per table, not schema-wide.

```ts
import { createD1Client, sql, uuidFromBytes, uuidToBytes, uuidv7Bytes } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
await db.execute(sql`INSERT INTO events (id, kind) VALUES (${uuidv7Bytes()}, ${kind})`);

// D1's JSON transport has no binary type, so a BLOB column reads back as number[].
const row = await db.queryOne<{ id: number[]; kind: string }>(sql`SELECT id, kind FROM events LIMIT 1`);
if (row.ok && row.data) console.log(uuidFromBytes(row.data.id)); // "0192f8a1-b2c3-7d4e-…"

// Bind a string id from a request against the BLOB column.
await db.queryOne(sql`SELECT * FROM events WHERE id = ${uuidToBytes(id)}`);
```

`uuidToBytes` is an **encoder, not a validator**: it throws on anything that is not a canonical 36-character UUID, which is a 500 unless a
request-supplied id was already validated at the boundary with `v.pipe(v.string(), v.uuid())`. For a deterministic clock in a test, build a private
generator with `createUuidv7({ now })` — or `createUuidv7Bytes({ now })` for the byte form — instead of the shared default.

`compareCodePoints(a, b)` orders two strings the way SQLite's `BINARY` collation does, by code point rather than by UTF-16 code unit. Reach for it
when JavaScript has to reproduce an `ORDER BY` it did not run.

---

## Mounting a D1 database

Declare the database once. `defineD1Binding` hands back each piece for the seam that mounts it: the binding check, the schema-health monitor, the
health checks and a client.

The binding check and the monitor mount as [Getting started](#getting-started) shows; the health checks spread into a `healthCheck`:

```ts
import { healthCheck } from "@y-core/forge/app";

const health = healthCheck<Bindings>({ ...db.health }); // checks `DB` and `DB:schema`; map it to a route like any handler
```

The boot check refuses every request while `DB` is missing or is not a D1 binding. The monitor logs one `d1.schema.health` record per isolate, and
another each time `recheckMs` has passed (`SCHEMA_RECHECK_MS` in [`db/health.ts`](db/health.ts) by default). The health route answers 503 while the
schema differs from the one `forge db migrate` certified, and re-reads it on the same interval, so drift that starts mid-isolate shows up within one
interval. Every part reads the binding by `name`; pass `client` for the client's options and `logger` for the monitor's records and the client's,
unless `client.logger` names another. The monitor and the health route share that read, so polling the health route adds no D1 reads while the
schema matches.

Which schema states fail the check, what the monitor logs at which level, and why nothing here ever repairs the schema are
[`STORAGE_BINDINGS.md`][sb-1f] §1f's. The repair is `forge db migrate` on the CLI ([`DATABASE_MANAGEMENT.md`][dm]). The low-level pieces
`defineD1Binding` is built from are exported beside it, for a mount it cannot express.

---

## Caching values in KV

```ts
import { createKVStore, jsonCodec } from "@y-core/forge/storage/kv";

const cache = createKVStore<Flags>(c.env.CACHE, { codec: jsonCodec<Flags>(), prefix: "flags", defaultTtl: 3600 });

// Read-through: returns the cached value, or computes it, writes it, and returns it.
const flags = await cache.getOrSet("v1", () => fetchFlagsFromOrigin(), { ttl: 300 });
if (flags.ok) applyFlags(flags.data);

await cache.set("v1", next, { metadata: { source: "admin" } });
const entry = await cache.getWithMeta<{ source: string }>("v1"); // { value, metadata }
const page = await cache.list({ limit: 100 }); // { keys, cursor?, complete }
```

Each option shaping the store is a decision rather than a default to copy. **`prefix`** is what lets one namespace host several logical
stores: it is added on write and stripped from every read and every key `list` returns, so the keys you see are the keys you wrote. **`defaultTtl`**
is the fallback for a write that names no `ttl`; a per-write `ttl` wins. **`logger`** takes the decode-error and cache-miss records, which are the
only things the store logs. TTLs are seconds and the platform enforces a floor — [`STORAGE_BINDINGS.md`][sb-2c] §2c.

---

## Storing something other than JSON in KV

The codec is the one choice `createKVStore` makes you think about: it selects both the KV `get` overload the store calls and the type that flows
through every operation.

```ts
import { bytesCodec, createKVStore, textCodec } from "@y-core/forge/storage/kv";

const tokens = createKVStore<string>(c.env.TOKENS, { codec: textCodec() }); // strings on the wire, unchanged
const blobs = createKVStore<Uint8Array>(c.env.BLOBS, { codec: bytesCodec() }); // Uint8Array here, ArrayBuffer there
```

`jsonCodec<T>()` is the default, for records and arrays. Which to pick for a given namespace is [`STORAGE_BINDINGS.md`][sb-2b] §2b's. Pick the one
that matches the format already stored there: a codec is not a migration.

The store reads with the wire form that a custom codec's `type` names, so `decode` receives that form and no other.

---

## Storing and serving files from R2

`createObjectStore` takes an `ObjectStorageBackend`, not a bucket; `r2Backend` adapts one. Serving is built in, so a download route is two calls.

```ts
import { createObjectStore, r2Backend } from "@y-core/forge/storage/r2";

const assets = createObjectStore(r2Backend(c.env.ASSETS), { prefix: "uploads" });

async function uploadAndServe() {
  const put = await assets.put("avatars/42.png", imageBytes, { contentType: "image/png" });
  if (!put.ok) return new Response("Upload failed", { status: 503 });

  const served = await assets.serveObject(c.request, "avatars/42.png", { cacheControl: "public, max-age=3600" });
  return served.ok ? served.data : new Response("Unavailable", { status: 503 });
}
```

A key that starts with `/` or carries a `.` or `..` segment is rejected, and reaches the caller as `{ ok: false, error }` like any other failure —
so an untrusted key goes to the store, never straight to the backend.

**When `contentType` is omitted, `put` infers it from the key's extension** — **except for the extensions a browser would execute**
(`ACTIVE_CONTENT_EXTENSIONS`), which infer `application/octet-stream` because a key is routinely a filename someone else chose
([`STORAGE_BINDINGS.md`][sb-3b] §3b). Pass an explicit `contentType` for an asset you trust, and it is used unchanged.

**Pass `sha256` to have R2 check the body before it stores it.** Give the digest you expect, as a hex string or as raw bytes; a body that does
not match is refused, nothing is written, and `put` returns `{ ok: false, error }`:

```ts
const put = await assets.put("reports/q3.pdf", pdfBytes, { contentType: "application/pdf", sha256: expectedDigestHex });
```

This covers a single `put` only. R2's multipart upload accepts no checksum for a part, and a completed multipart object carries no SHA-256.

**A stored active type is neutralised on the way out too.** `serveObject` serves any object whose stored `Content-Type` is active as
`Content-Disposition: attachment` under `Content-Security-Policy: sandbox`, unless you passed a `contentDisposition` of your own — so an app that
deliberately stored `image/svg+xml` still cannot have it rendered as a document on its own origin by a direct navigation. The rest of that posture,
and the statuses and headers `serveObject` produces, are [`STORAGE_BINDINGS.md`][sb-3b] §3b's.

The free `serveObject(backend, request, key, options?)` is the same machinery without the `Result` wrapper — a bare `Response`:

```ts
import { r2Backend, serveObject } from "@y-core/forge/storage/r2";

const download = () => serveObject(r2Backend(c.env.ASSETS), c.request, key, { contentDisposition: "attachment" });
```

---

## Handing out a temporary download link

A signed URL delegates GET access to one object for a fixed window without exposing the bucket. The ring's secret is a binding of its own,
checked by `KeyRingSecretSchema` as a field of the env schema you hand to `validateBindings` or `validateEnv`
([Validating bindings before anything reads them][app-readme-bindings]).

```ts
import { importKeyRing, KeyRingSecretSchema, parseKeyRingSecrets } from "@y-core/forge/crypto/keyring";
import { createSignedObjectUrl, r2Backend, serveObject, verifySignedObjectUrl } from "@y-core/forge/storage/r2";
import { v } from "@y-core/forge/validation";

const EnvSchema = v.object({ SIGNED_URL_KEY_RING: KeyRingSecretSchema /* , …the rest of your bindings */ });

const ring = await importKeyRing(parseKeyRingSecrets(c.env.SIGNED_URL_KEY_RING)); // a secret binding — never a literal

const url = await createSignedObjectUrl(ring, c.request.url, "avatars/42.png", { expiresInSeconds: 600 });

// On the receiving route:
async function receive() {
  const verdict = await verifySignedObjectUrl(ring, c.request.url);
  if (!verdict.ok) return new Response("Forbidden", { status: 403 }); // log verdict.error; do not echo it
  return serveObject(r2Backend(c.env.ASSETS), c.request, verdict.data);
}
```

`expiresInSeconds` takes its default from [`r2/signing.ts`](r2/signing.ts) and shall be a whole number of seconds from 1 up to
`MAX_SIGNED_URL_LIFETIME`, or signing throws. The refusal reasons, what the HMAC covers, the order the checks run in, and why the reason belongs in
your logs rather than in the response are [`STORAGE_BINDINGS.md`][sb-3c] §3c's.

To guard a whole download route, mount `signedObjectLink` in front of it. It verifies the request URL, refuses a bad link with a bare 403 and
logs the reason, and hands the handler the verified key through `signedObjectKey`. Pass `onRefuse` to answer a refusal another way.

```ts
import { importKeyRing, parseKeyRingSecrets } from "@y-core/forge/crypto/keyring";
import { r2Backend, serveObject, signedObjectKey, signedObjectLink } from "@y-core/forge/storage/r2";

app.use("/download/*", signedObjectLink<Bindings>({ ring: (env) => importKeyRing(parseKeyRingSecrets(env.SIGNED_URL_KEY_RING)) }));
// In the handler:
const download = () => serveObject(r2Backend(c.env.ASSETS), c.request, signedObjectKey.get(c));
```

**Signed URLs sign under a secret of their own** ([`STORAGE_BINDINGS.md`][sb-3c] §3c): reusing the CSRF secret would tie the two rotations together.
The ring signs under a `signed-url` subkey, and both functions throw on the auth key ring.

---

## Rotating the signed-URL secret

Prepend the new secret to the ring variable, comma-joined, and deploy:

```bash
SIGNED_URL_KEY_RING=9c1e…,ab3f…
```

Links minted after the deploy carry the new secret's key id; links already handed out keep verifying against the old one.

**Remove the old secret only once `MAX_SIGNED_URL_LIFETIME` has passed since the deploy.** No link outlives that, so nothing still
valid depends on the old secret. Remove it earlier and every unexpired link it signed answers `"unknown-key"`.

**A leaked secret is removed at once, not after the wait.** Every link it signed dies with it — that is the point, and the price. Re-issue the
links you still need under the new secret. The retention rule is [`STORAGE_BINDINGS.md`][sb-3c] §3c's.

---

## Testing against a fake binding

Every client is written against a structural contract — `D1DatabaseLike`, `KVNamespaceLike`, `R2BucketLike` — that describes only the surface forge
calls, so a stub implementing that much is accepted with no cast and no `@cloudflare/workers-types` value in the test
([`STORAGE_BINDINGS.md`][sb-4c] §4c). `@y-core/forge/testing` ships one fake per service.

```ts
import { createD1Client } from "@y-core/forge/storage/db";
import { createKVStore, jsonCodec } from "@y-core/forge/storage/kv";
import { createObjectStore, r2Backend } from "@y-core/forge/storage/r2";
import { fakeD1, fakeKV, fakeR2 } from "@y-core/forge/testing";

const db = createD1Client(fakeD1((text, params) => [{ id: params[0] }]));
const kv = createKVStore<StoredSession>(fakeKV({ "sess||abc": JSON.stringify(session) }), { codec: jsonCodec<StoredSession>(), prefix: "sess" });
const store = createObjectStore(r2Backend(fakeR2({ "uploads/a.txt": "hello" })));
```

A fake is seeded in the **stored** key space, not the store's: `fakeKV` keys carry the `prefix||` join and `fakeR2` keys carry the `prefix/` join,
because that is what the store writes. `fakeD1` also records every statement it was handed on `.calls`, which is how a test asserts that a value was
bound rather than concatenated. The fakes themselves are [`TEST_RUNNERS.md`][tr-7b] §7b's.

---

## Running without a binding in development

`required: false` turns an absent binding into `null` instead of a throw, for a feature the app can serve without:

```ts
import { jsonCodec, resolveKVStore } from "@y-core/forge/storage/kv";

const logStore = resolveKVStore<Bindings>(c, {
  binding: (c) => c.env.LOGS_KV,
  required: false, // null when absent — drop the KV log channel locally
  store: { codec: jsonCodec() },
});
```

Declare the same binding `optional: true` in the env schema so the registered check states what the code already does
([`STORAGE_BINDINGS.md`][sb-4b] §4b). Which features may degrade this way, and which shall keep `required` at its default and fail closed, are
[§5a][sb-5a] and [§5b][sb-5b].

## Listing backups from an admin page

`forge db backup` keeps D1 dumps in an R2 bucket, each beside a `.json` sidecar; taking one, restoring one and scheduling them are
[`src/tooling/db/README.md`][db-backup]'s. From a Worker you read them. `listD1Backups` answers every dump of one database, newest first, paging
through the listing for you:

```ts
import { listD1Backups } from "@y-core/forge/storage/backup";

const dumps = await listD1Backups(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const page = Response.json(dumps);
```

Pass the same `prefix` the backup was given, if it was given one; both default to `DEFAULT_BACKUP_PREFIX` ([`backup/list.ts`](backup/list.ts)).
`databaseId` is the deployed database's id, the one the backup filed its dumps under.

**A dump marked `complete: false` never finished.** Its sidecar was never written, so nothing relies on it. Show it, but do not offer it as a
backup.

Mount the page in your admin route group, so the admin guard runs first ([`AUTH_MOUNTING.md`][am-2] §2). Starting a backup or a restore is not
something a Worker can do; both stay with `forge db` ([`DATABASE_BACKUPS.md`][db-6] §6).

## Alerting on a stale backup

`latestD1Backup` answers the newest complete dump, or `null` when there is none, so a health check compares its `takenAt` with the schedule:

```ts
import { latestD1Backup } from "@y-core/forge/storage/backup";

const latest = await latestD1Backup(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const stale = latest === null || Date.now() - Date.parse(latest.takenAt) > 26 * 60 * 60 * 1000;
```

## Reading what a dump holds

`readD1Backup` answers a dump's sidecar, or `null` for a dump that has none:

```ts
import { readD1Backup } from "@y-core/forge/storage/backup";

const sidecar = await readD1Backup(c.env.BACKUPS, key);
if (sidecar !== null) for (const hazard of sidecar.hazards) console.warn(hazard.table, hazard.column, hazard.kind, hazard.count);
```

The sidecar carries the dump's size and checksums, its rows per table, the schema digest, the last migration and the hazards: the values D1's
dumper will not reproduce, by table and column. Why each hazard exists, and what a restore of such a dump changes, is
[`DATABASE_BACKUPS.md`][db-2] §2.

**A sidecar `forge db backup` did not write is refused, not answered.** `readD1Backup` throws a `D1BackupError` whose `kind` is `"malformed"`
when the `.json` beside a dump is not one, so catch it where a stray object in the bucket shall not break the page.

---

## Gotchas

**No client here accepts an `AbortSignal`, because no binding forge wraps does.** `StoreGetOptions` carries a `range` and nothing else; KV's and
D1's methods take no such option at all. A cancelled request therefore does not stop storage I/O already in flight — the platform decides when that
work ends. **A storage client retries only on the consumer's word**: the D1 client tries a `transient` failure again only on a call marked
`{ idempotent: true }`, with the backoff `D1ClientOptions.retry` tunes ([`STORAGE_BINDINGS.md`][sb-1g] §1g), and no other client retries.
What is left is the failure answer: catch it, log it, fail closed as a `503` ([`FORGE_ERRORS.md`][eh-5c] §5c), Cloudflare's `Network connection
lost` included.

**KV is eventually consistent and globally cached.** A write is not immediately visible everywhere it can be read. Data a reader expects to see
the moment it is written belongs in D1.

**A KV `prefix` is a namespace, not a permission.** It keeps two logical stores from colliding inside one namespace; it does nothing to stop a
handler reading another prefix. Gate a sensitive read in the handler.

**`getOrSet` is not a lock.** Two concurrent misses both run the factory and both write — fine for a cache, wrong for anything
that is safe to run only once.

**`rowsWritten` is D1's `changes`, not its `rows_written`** — the number of rows the statement matched, which is the signal a guard rests on, rather
than an IO counter that also counts index rows.

**Some inputs throw rather than returning a `Result`, because each is a programming error, not a storage failure**: a KV key containing the
reserved `||` separator, and an empty-string `prefix` on `createKVStore` (it would silently mean "no prefix").

---

## See also

- [`docs/STORAGE_BINDINGS.md`][sb] — the rulings behind every section here: the fragment brand (§1b), the batch boundary (§1g), the UUIDv7 trade
  (§1e), serving (§3b), signed URLs (§3c), the resolve/validate lifecycle (§4) and dev degradation (§5)
- [`docs/FORGE_ERRORS.md`][eh] — the `Result` every operation returns, and why resolving a binding throws instead
- [`docs/DATABASE_MANAGEMENT.md`][dm] — migrations, the schema fingerprint, and the `forge db` verbs the health report points at
- [`docs/TEST_RUNNERS.md`][tr-7b] §7b — `fakeD1`, `fakeKV` and `fakeR2`
- [`src/tooling/lint/README.md`][lint-readme] — `forge/sql-explicit-transaction`, the rule that refuses a runtime `BEGIN`

[am-2]: ../../docs/AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[app-readme-bindings]: ../app/README.md#validating-bindings-before-anything-reads-them
[db-2]: ../../docs/DATABASE_BACKUPS.md#2-what-a-dump-cannot-carry
[db-6]: ../../docs/DATABASE_BACKUPS.md#6-what-an-app-may-expose-over-http
[db-backup]: ../tooling/db/README.md#backing-up-and-restoring
[dm]: ../../docs/DATABASE_MANAGEMENT.md
[eh]: ../../docs/FORGE_ERRORS.md
[eh-5c]: ../../docs/FORGE_ERRORS.md#5c-infrastructure-errors--log-and-fail-closed
[eh-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[lint-readme]: ../tooling/lint/README.md
[sb]: ../../docs/STORAGE_BINDINGS.md
[sb-1a]: ../../docs/STORAGE_BINDINGS.md#1a-created1client-factory
[sb-1b]: ../../docs/STORAGE_BINDINGS.md#1b-sql-tagged-template-for-queries
[sb-1e]: ../../docs/STORAGE_BINDINGS.md#1e-uuidv7--time-ordered-primary-keys
[sb-1f]: ../../docs/STORAGE_BINDINGS.md#1f-schema-health
[sb-1g]: ../../docs/STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sb-1h]: ../../docs/STORAGE_BINDINGS.md#1h-d1s-limits-and-long-lists
[sb-2b]: ../../docs/STORAGE_BINDINGS.md#2b-codecs--jsoncodec-textcodec-bytescodec
[sb-2c]: ../../docs/STORAGE_BINDINGS.md#2c-kvstore-operations
[sb-3b]: ../../docs/STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend
[sb-3c]: ../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access
[sb-4a]: ../../docs/STORAGE_BINDINGS.md#4a-two-function-pattern
[sb-4b]: ../../docs/STORAGE_BINDINGS.md#4b-registering-binding-checks
[sb-4c]: ../../docs/STORAGE_BINDINGS.md#4c-structural-contracts--cast-free-platform-bindings
[sb-5a]: ../../docs/STORAGE_BINDINGS.md#5a-absent-bindings-in-local-dev
[sb-5b]: ../../docs/STORAGE_BINDINGS.md#5b-never-degrade-security
[tr-7b]: ../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
