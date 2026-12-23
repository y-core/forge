---
title: D1 database client
description: "Query and write a D1 database through `sql` fragments, with every call answering a `Result`."
audience: consumer
---

# `@y-core/forge/storage/db`

Use this subpath to query and write a D1 database through `sql` fragments, with every value bound as a parameter and every call answering a
`Result`.

```ts
import { defineD1Binding, sql } from "@y-core/forge/storage/db";
```

## Getting started

Declare the binding once at app level, reach the client inside the handler, and branch on `result.ok`:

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

`db.client(c)` throws when the binding is absent; every query answers a `Result`. The lifecycle is
[`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#4a-resolve-and-validate-are-separate-functions) §4a's.

## Querying D1

Every read and write takes a fragment built by the `sql` tag. Every interpolated value becomes a `?` bind parameter, and a fragment interpolated
into another merges into it:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const rows = await db.query<User>(sql`SELECT id, email FROM users WHERE status = ${status} LIMIT ${limit}`);
const one = await db.queryOne<User>(sql`SELECT id, email FROM users WHERE id = ${id}`); // User | null
const written = await db.execute(sql`INSERT INTO users (id, email) VALUES (${id}, ${email})`); // { rowsWritten, lastRowId? }

const active = sql`status = ${"active"}`;
const page = await db.query<User>(sql`SELECT * FROM users WHERE ${active} ORDER BY created_at DESC`);
page.meta.cost; // { rowsRead, rowsWritten, durationMs }; page.meta.servedBy is { region, primary }
```

`rowsWritten` counts the rows the statement matched, so a single write learns whether it matched. `isSqlFragment(value)` is the runtime guard for a
helper that receives `unknown`.

### Choosing a column or sort order from input

A column, a sort direction or a table the caller picks cannot be a bind parameter. Map the choice onto literal fragments, and fall back to a default
for any input that names none:

```ts
import { sql } from "@y-core/forge/storage/db";

const ORDER = { name: sql`ORDER BY name`, created: sql`ORDER BY created_at DESC` } as const;
const order = Object.hasOwn(ORDER, input) ? ORDER[input as keyof typeof ORDER] : ORDER.name;
```

### Logging queries

With no `logger`, a client writes only `warn` records: a slow `d1.query` past `slowQueryMs`, and a `d1.request.budget` warning tuned by
`queryBudget`. Pass `{ logger }` to `createD1Client`, or as `resolveD1Client`'s `client` option, to log every call.

## Handling a failed query

A failed call carries a `D1Failure`; branch on its `kind`:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const created = await createD1Client(c.env.DB).execute(sql`INSERT INTO users (id, email) VALUES (${id}, ${email})`);
if (!created.ok && created.error.kind === "constraint" && created.error.constraint?.rule === "unique") conflict("that email is taken");
else if (!created.ok && (created.error.kind === "overloaded" || created.error.kind === "transient")) retryLater();
```

Pass `{ idempotent: true }` to `execute` for a write safe to run twice, and the client retries a `transient` failure with backoff. Which kinds are
retried, and what makes a write idempotent, are
[`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary) §1g's.

## Reading your own writes from a replica

With read replication on, mount `createD1Sessions` so every query in the request shares one session, and the client carries a bookmark to its next
request:

```ts
import { createD1Sessions } from "@y-core/forge/storage/db";

app.use("*", createD1Sessions<Bindings>({ binding: (c) => c.env.DB, bookmark: { cookie: "d1b" } }));
```

Without a `bookmark` carrier, every session starts on the primary. Use the cookie for a form post and its redirect. Use
`bookmark: { header: "x-d1-bookmark" }` only for a client that echoes the header, such as your own `fetch`.

## Querying with a long list of values

D1 caps the parameters one statement binds at `D1_LIMITS.boundParams`. Bind a list as one JSON parameter and read it with `json_each`; for a BLOB
UUID key, select `unhex(value, '-')` instead of `value`:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const read = await db.query<User>(sql`SELECT id, email FROM users WHERE email IN (SELECT value FROM json_each(${JSON.stringify(emails)}))`);
```

## Loading rows by key without a query per item

`createRowLoader` answers every `load` made in the same microtask tick with one `query`:

```ts
import { createD1Client, createRowLoader, sql } from "@y-core/forge/storage/db";

const authors = createRowLoader<string, User>(createD1Client(c.env.DB), {
  select: (keysJson) => sql`SELECT id, email FROM users WHERE id IN (SELECT value FROM json_each(${keysJson}))`,
  keyOf: (row) => row.id,
});

const found = await Promise.all(posts.map((post) => authors.load(post.authorId))); // one query; each is User | null
```

## Writing many rows in bulk

A Worker invocation can send only so many queries, so write about 1,000 rows per statement, bound as one JSON parameter:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const written = await db.execute(
  sql`INSERT INTO users (id, email)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.email') FROM json_each(${JSON.stringify(chunk)})`,
);
```

- Spread a job larger than one invocation over a Queue, one chunk per message.
- Run an `UPDATE` or `DELETE` over a very large table in key-range steps, as `purgeAuthEphemera` does.

## Writing several statements atomically

`batch` is the transaction boundary: a later statement's failure undoes every earlier write in the call. A guarded write that matches no row still
succeeds, so append `requireRowsWritten()` directly after it:

```ts
import { requireRowsWritten, sql } from "@y-core/forge/storage/db";

const outcome = await db.batch([
  sql`UPDATE accounts SET balance = balance - ${amount} WHERE id = ${from} AND balance >= ${amount}`,
  requireRowsWritten(),
  sql`UPDATE accounts SET balance = balance + ${amount} WHERE id = ${to}`,
]);
```

An empty batch answers `unavailable`, because D1 refuses one. Skip the call where a mapped list holds nothing.

A Queue send, an R2 put or an email is outside the batch. To make one follow it, write an outbox row in the same batch and drain it from a scheduled
handler.

## Minting record identifiers

`generateUuidv7()` gives a primary key ordered by creation time, so `ORDER BY id` is creation order and keyset paging needs no timestamp index:

```ts
import { sql, generateUuidv7 } from "@y-core/forge/storage/db";

await db.execute(sql`INSERT INTO orders (id, customer_id) VALUES (${generateUuidv7()}, ${customerId})`);
```

`TEXT` is the default. For a `BLOB` column, mint with `generateUuidv7Bytes()`, bind a string id with `convertUuidToBytes(id)`, and read the
`number[]` D1 returns with `convertBytesToUuid`.

`convertUuidToBytes` throws on anything but a canonical UUID, so validate a request-supplied id with `v.pipe(v.string(), v.uuid())` first. For a
fixed clock in a test, use `createUuidv7({ now })` or `createUuidv7Bytes({ now })`. `compareCodePoints(a, b)` orders strings as SQLite's `BINARY`
collation does.

## Mounting a D1 database

`defineD1Binding` hands back the binding check and schema-health monitor, mounted as [Getting started](#getting-started) shows, a client, and
`db.health`, which you spread into `createHealthCheck({ ...db.health }, { access })`. Which schema states fail the health route is
[`STORAGE_BINDINGS.md`](../../../docs/STORAGE_BINDINGS.md#1f-checkschemahealth-compares-the-stored-fingerprint) §1f's; the repair is
`forge db migrate`.

## See also

- [`src/testing/README.md`](../../testing/README.md#standing-in-for-a-workers-binding) — `createFakeD1`, which records every statement it is handed
