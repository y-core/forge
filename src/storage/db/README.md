---
title: D1 database client
description: "Query and write a D1 database through `sql` fragments, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/db`

You read and write a D1 database from a Worker without building SQL from strings and without a thrown error on every failed query. The client
takes only fragments that the `sql` tag builds, binds every interpolated value as a parameter, and answers each call with a `Result`.

```ts
import { defineD1Binding, sql } from "@y-core/forge/storage/db";
```

---

## Getting started

Declare the binding once at app level, reach the client inside the handler, and branch on `result.ok`. `defineD1Binding` hands back every piece
the app mounts ([Mounting a D1 database](#mounting-a-d1-database)):

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createBindingSetSchema } from "@y-core/forge/context";
import { defineD1Binding, sql } from "@y-core/forge/storage/db";

const db = defineD1Binding<Bindings>({ name: "DB" });
applyMiddlewareChain(app, { securityHeaders, bindings: createBindingSetSchema([db.spec]), globals: [...db.globals] });

async function showUser() {
  const found = await db.client(c).queryOne<{ id: string; email: string }>(sql`SELECT id, email FROM users WHERE id = ${userId}`);

  if (!found.ok) return new Response("Storage unavailable", { status: 503 });
  if (found.data === null) return new Response("Not found", { status: 404 });
  return Response.json(found.data);
}
```

`db.client(c)` **throws** when the binding is absent, while every query returns a `Result`, because a missing binding is a deployment defect while
a failed read is not — [`FORGE_ERRORS.md`][fe-5e] §5e owns that split, and [`STORAGE_BINDINGS.md`][sb-4a] §4a owns the lifecycle and the fact
that the binding check is a shape check, not a presence check.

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

With no `logger`, a client writes only `warn` records and drops the per-call `debug` record. Any client raises a `d1.query` record to `warn`
past `slowQueryMs`. A client that `resolveD1Client` or `defineD1Binding` builds also counts the request's calls, and writes a `d1.request.budget`
warning when one statement repeats past the budget or the request nears D1's per-invocation query cap; tune both thresholds with the
`queryBudget` option (`D1QueryBudget`). A client that `resolveD1Client` or `defineD1Binding` builds writes these records to the request logger;
any other client writes them to the console. Pass `{ logger }` as `createD1Client`'s second argument, or as `resolveD1Client`'s `client` option,
to log one `d1.query` record per call with the SQL text, cost and placement. The record never carries a bound value; why that matters is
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

With read replication on, a read can land on a replica that has not yet seen the request's own write. Mount `createD1Sessions` and every query the
request makes goes through one session, and the response hands the client a bookmark that keeps its next request no further behind:

```ts
import { createD1Sessions } from "@y-core/forge/storage/db";

app.use("*", createD1Sessions<Bindings>({ binding: (c) => c.env.DB, bookmark: { cookie: "d1b" } }));
```

A write starts on the primary; a read starts from the bookmark the client sent, or from any replica when it sent none. **Without a `bookmark`
carrier, every session starts on the primary**, so mounting `createD1Sessions` alone never reads a replica. The cookie carries the bookmark across a
form post and its redirect. `bookmark: { header: "x-d1-bookmark" }` is for a client that echoes the header, such as a `fetch` from your own script:
a browser following a redirect sends no custom header, so a POST → 303 → GET journey needs the cookie. Without read replication on the database,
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

## Loading rows by key without a query per item

When each item of a list needs its own row, a query per item spends one call of the invocation's budget on each. `createRowLoader` collects
every `load` made in the same microtask tick and answers them with one `query`, binding the distinct keys as one JSON array for `json_each`:

```ts
import { createD1Client, createRowLoader, sql } from "@y-core/forge/storage/db";

const authors = createRowLoader<string, User>(createD1Client(c.env.DB), {
  select: (keysJson) => sql`SELECT id, email FROM users WHERE id IN (SELECT value FROM json_each(${keysJson}))`,
  keyOf: (row) => row.id,
});

const found = await Promise.all(posts.map((post) => authors.load(post.authorId))); // one query; each is User | null
```

Each `load` answers a `Result` of the row, or `null` when no row has that key. A failed query fails every `load` it was answering.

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

`generateUuidv7()` gives a primary key that is unique, non-sequential and still lexicographically ordered by creation time, so `ORDER BY id` doubles
as creation order and keyset paging needs no separate timestamp index.

```ts
import { sql, generateUuidv7 } from "@y-core/forge/storage/db";

await db.execute(sql`INSERT INTO orders (id, customer_id) VALUES (${generateUuidv7()}, ${customerId})`);
```

```sql
-- Page forward with no OFFSET scan.
SELECT * FROM orders WHERE id > ?1 ORDER BY id LIMIT 50;
```

**`TEXT` is the default.** `generateUuidv7Bytes()` mints the same ordered value as raw octets for a `BLOB` column; the trade, and why a UUIDv7 is
never a secret, are [`STORAGE_BINDINGS.md`][sb-1e] §1e's. Take it per table, not schema-wide.

```ts
import { createD1Client, sql, convertBytesToUuid, convertUuidToBytes, generateUuidv7Bytes } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
await db.execute(sql`INSERT INTO events (id, kind) VALUES (${generateUuidv7Bytes()}, ${kind})`);

// D1's JSON transport has no binary type, so a BLOB column reads back as number[].
const row = await db.queryOne<{ id: number[]; kind: string }>(sql`SELECT id, kind FROM events LIMIT 1`);
if (row.ok && row.data) console.log(convertBytesToUuid(row.data.id)); // "0192f8a1-b2c3-7d4e-…"

// Bind a string id from a request against the BLOB column.
await db.queryOne(sql`SELECT * FROM events WHERE id = ${convertUuidToBytes(id)}`);
```

`convertUuidToBytes` is an **encoder, not a validator**: it throws on anything that is not a canonical 36-character UUID, which is a 500 unless a
request-supplied id was already validated at the boundary with `v.pipe(v.string(), v.uuid())`. For a deterministic clock in a test, build a private
generator with `createUuidv7({ now })` — or `createUuidv7Bytes({ now })` for the byte form — instead of the shared default.

`compareCodePoints(a, b)` orders two strings the way SQLite's `BINARY` collation does, by code point rather than by UTF-16 code unit. Reach for it
when JavaScript has to reproduce an `ORDER BY` it did not run.

---

## Mounting a D1 database

Declare the database once. `defineD1Binding` hands back each piece for the seam that mounts it: the binding check, the schema-health monitor, the
health checks and a client.

The binding check and the monitor mount as [Getting started](#getting-started) shows; the health checks spread into a `createHealthCheck`:

```ts
import { createHealthCheck } from "@y-core/forge/app";

const health = createHealthCheck<Bindings>({ ...db.health }, { access: monitorAccess }); // checks `DB` and `DB:schema` behind `access`
```

The boot check refuses every request while `DB` is missing or is not a D1 binding. The monitor logs one `d1.schema.health` record per isolate, and
another each time `recheckMs` has passed (`SCHEMA_RECHECK_MS` in [`health.ts`](health.ts) by default). The health route answers 503 while the
schema differs from the one `forge db migrate` certified, and re-reads it on the same interval, so drift that starts mid-isolate shows up within one
interval. Every part reads the binding by `name`; pass `client` for the client's options and `logger` for the monitor's records and the client's,
unless `client.logger` names another. The monitor and the health route share that read, so polling the health route adds no D1 reads while the
schema matches. A shared read whose request ended before it settled is one workerd will never settle elsewhere, so the next reader drops it and
reads again.

Which schema states fail the check, what the monitor logs at which level, and why nothing here ever repairs the schema are
[`STORAGE_BINDINGS.md`][sb-1f] §1f's. The repair is `forge db migrate` on the CLI ([`DATABASE_MANAGEMENT.md`][dm]). The low-level pieces
`defineD1Binding` is built from are exported beside it, for a mount it cannot express.

---

## Testing against a fake database

The client is written against `D1DatabaseLike`, a structural contract that describes only the surface forge calls, so a stub implementing that
much is accepted with no cast ([`STORAGE_BINDINGS.md`][sb-4c] §4c). `createFakeD1` from `@y-core/forge/testing` is one:

```ts
import { createD1Client } from "@y-core/forge/storage/db";
import { createFakeD1 } from "@y-core/forge/testing";

const db = createD1Client(createFakeD1((text, params) => [{ id: params[0] }]));
```

`createFakeD1` records every statement it was handed on `.calls`, which is how a test asserts that a value was bound rather than concatenated. The
fakes themselves are [`TEST_RUNNERS.md`][tr-7b] §7b's.

---

## Gotchas

- **The client retries only on your word.** It tries a `transient` failure again only on a call marked `{ idempotent: true }`, with the backoff
  `D1ClientOptions.retry` tunes ([`STORAGE_BINDINGS.md`][sb-1g] §1g).
- **`rowsWritten` is D1's `changes`, not its `rows_written`.** It counts the rows the statement matched, which is the signal a guard rests on. It
  is not an IO counter that also counts index rows.

---

## See also

- [`docs/STORAGE_BINDINGS.md`][sb] §1 — the rulings on the D1 client: the fragment brand, the batch boundary, the UUIDv7 trade and D1's limits
- [`docs/FORGE_ERRORS.md`][fe] — the `Result` every query returns, and why resolving the binding throws instead
- [`docs/DATABASE_MANAGEMENT.md`][dm] — migrations, the schema fingerprint, and the `forge db` verbs the health report points at
- [`src/tooling/lint/README.md`][lint-readme] — `forge/sql-explicit-transaction`, the rule that refuses a runtime `BEGIN`
- [`src/storage/README.md`][storage-readme] — the KV, R2 and backup clients beside this one

[dm]: ../../../docs/DATABASE_MANAGEMENT.md
[fe]: ../../../docs/FORGE_ERRORS.md
[fe-5e]: ../../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[lint-readme]: ../../tooling/lint/README.md
[sb]: ../../../docs/STORAGE_BINDINGS.md
[sb-1a]: ../../../docs/STORAGE_BINDINGS.md#1a-created1client-logs-each-query-without-values
[sb-1b]: ../../../docs/STORAGE_BINDINGS.md#1b-sql-tagged-template-for-queries
[sb-1e]: ../../../docs/STORAGE_BINDINGS.md#1e-generateuuidv7--time-ordered-primary-keys
[sb-1f]: ../../../docs/STORAGE_BINDINGS.md#1f-checkschemahealth-compares-the-stored-fingerprint
[sb-1g]: ../../../docs/STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sb-1h]: ../../../docs/STORAGE_BINDINGS.md#1h-d1s-limits-and-long-lists
[sb-4a]: ../../../docs/STORAGE_BINDINGS.md#4a-resolve-and-validate-are-separate-functions
[sb-4c]: ../../../docs/STORAGE_BINDINGS.md#4c-structural-contracts--cast-free-platform-bindings
[storage-readme]: ../README.md
[tr-7b]: ../../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
