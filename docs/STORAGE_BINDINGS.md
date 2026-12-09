---
title: Storage Bindings
description: "The D1, KV, and R2 namespaces: typed clients, codecs, object serving, the resolve/validate binding pattern, and dev degradation."
audience: consumer
---

# Storage bindings

> Owns forge's storage namespaces — D1, KV, and R2 — their typed clients, the binding resolve/validate pattern, and the absent-binding policy.
> Owns the functional-shape check (§4a).
>
> Reader: a developer who reads or writes D1, KV or R2 from a forge app, or who reviews how a binding is resolved.
>
> Defers to: [`BOUNDARIES.md`][b-5a] §5a and §5b for the fail-closed posture and the `required: false` asymmetry;
> [`STRUCTURED_LOGGING.md`][sl] §2d for the KV channel-selection pattern; the `db`, `kv`, `r2` and `backup`
> READMEs under `src/storage/` for worked usage.

---

## 0. Quick Reference

- §1 storage/db — D1 database client: typed queries over a D1 binding
- §1a `createD1Client` logs each query without values: wrapping the raw binding
- §1b `sql` tagged template for queries: the only injection-safe query form
- §1c resolveD1Client — from the request context: binding selector at request time
- §1d validateD1Binding — binding validation middleware: first-request shape check
- §1e generateUuidv7 — time-ordered primary keys: the monotonic counter, the frozen Workers clock, and the TEXT-versus-BLOB trade
- §1f `checkSchemaHealth` compares the stored fingerprint: detect and report, never heal
- §1g Transactions — batch() is the boundary: one batch, one transaction; children go by cascade; the zero-rows trap and `requireRowsWritten()`
- §1h D1's limits and long lists: what the client refuses before sending, binding a long list as one parameter, and keeping a bulk write
  under the caps
- §2 storage/kv — KV store: codec-aware key-value access
- §2a `createKVStore` wraps a KV namespace: the codec to pass explicitly
- §2c `KVStore` operations and TTL limits: the async surface and TTL floor
- §3 storage/r2 — object store: object storage and HTTP serving
- §3a `createObjectStore` wraps a backend, not a bucket: backend in, typed store out
- §3b serveObject — direct response from a backend: statuses and Content-Disposition
- §3c Signed URLs for secure object access: the key ring, length-prefixed HMAC, the verdict and retention
- §3d createR2Backend — storage backend adapter: the testable seam
- §3e Binding validation for R2: the R2 form of the pattern
- §4 Binding resolve/validate pattern: the shared lifecycle contract
- §4a Resolve and validate are separate functions: validate as middleware, resolve at request time
- §4b Registering binding checks: where the middleware goes
- §4c Structural contracts — cast-free platform bindings: why the `*Like` supertypes exist
- §5 Storage degrades when bindings are absent: absent bindings in local development
- §5a Absent bindings in local dev: the permitted guard patterns
- §5b Never degrade security: what shall fail closed

---

## 1. storage/db — D1 database client

This section owns the client a Worker reads a D1 database through at runtime, and the read-only report of whether the schema it serves is the one
recorded (§1f). The schema itself — migrations, backups, seeds, the `forge db` verbs and the fingerprint _rules_ — is
[`DATABASE_MANAGEMENT.md`][dm]; `src/storage/db/schema.ts` is where those rules are spelled at runtime, and `src/tooling/db` imports that spelling
rather than keeping its own.

### 1a. `createD1Client` logs each query without values

`createD1Client` wraps a raw `D1Database`, and each call through the client writes one `d1.query` record, at `warn` once D1's duration passes
`slowQueryMs`; the internal `call()` in `src/storage/db/client.ts` builds the record's fields, and `createCountingClient` there picks the default
logger.

**A bound value never reaches the record, and that is the PII rule for SQL text.** The `sql` tag keeps every value a parameter, so the text holds
only `?`. D1's own query insights keep that text as well — a value spliced into it would sit in Cloudflare's dashboard — so a value belongs in a
binding, never in the SQL. `wrangler d1 insights` lists the top queries by time, reads or writes; forge does not wrap it, since the command is
experimental and would only pass through.

**`meta.cost.rowsWritten` is what D1 bills, index rows included, so it is not the change count**; `execute` returns the change count as
`rowsWritten` on the data.

### 1b. `sql` tagged template for queries

The `sql` tag produces a `SqlFragment` — the parameterized query string plus its bound values.

<!-- rule:forge-sql-fragment-only --> `D1Client.query` / `queryOne` / `execute` / `batch` accept a `SqlFragment` only.

`isSqlFragment(value)` is the type guard a generic helper uses to reject raw strings. It is a **provenance** check, not a structural one:
`sql` mints each fragment frozen and records it, and only a recorded object passes. A hand-built `{text, params}` literal, anything
`JSON.parse` returns, a spread copy of a minted fragment and a copy carrying its brand key are all rejected, and each gets bound as a parameter
rather than spliced into the statement text.

<!-- rule:forge-sql-tag-called-directly --> **The brand cannot see the one shape that still needs judgment: an identifier carried as text.** A bind
parameter is a _value_ position, so interpolating a column into `ORDER BY ${column}` yields `ORDER BY ?`, which does not name a column at all — and
calling the tag directly (`sql(["ORDER BY " + column] as unknown as TemplateStringsArray)`) types as a `SqlFragment` at every call site downstream.

Where a caller chooses a column, a sort direction or a table, an input matching none of the fixed fragments fails closed:

```ts
import { sql } from "@y-core/forge/storage/db";

const ORDER = { name: sql`ORDER BY name`, created: sql`ORDER BY created_at DESC` } as const;
const order = ORDER[input] ?? ORDER.name;
```

### 1c. resolveD1Client — from the request context

`resolveD1Client` reads the binding out of the request context via a caller-supplied selector and builds the typed client, so a binding reference is
never threaded through the call graph.

**It throws when the binding is absent** (§4a); pass `required: false` to receive `null`.

**Given no `client.logger`, the client it builds writes to the request logger**, at `warn` and above, with `data.source` `"storage/db"`, so its
`d1.query` and `d1.request.budget` records carry the request's bindings and reach the app's channels. Without a request logger it falls back to the
console, at the same floor.

### 1d. validateD1Binding — binding validation middleware

`validateD1Binding` is D1's binding check; §4 owns the rule and the registration every storage namespace shares.

### 1e. generateUuidv7 — time-ordered primary keys

`generateUuidv7()` mints a row id sortable by creation time, so inserts append to the primary-key B-tree's right edge and `ORDER BY id` is a free
cursor.

**The 12-bit `rand_a` field carries a monotonic counter, not randomness** (RFC 9562 Method 1, Section 6.2), and on Workers that is load-bearing
rather than an optimization. `Date.now()` does not advance during synchronous execution — it is frozen at the time of the last I/O as a
timing-attack mitigation — so _every_ ID minted between two awaits reads the same millisecond. A textbook UUIDv7 with a random `rand_a` therefore
emits a batch in random order, losing the single property it was chosen for.

**The module-level default generator is a deliberate exception to [`CODE_RULES.md`][cr-1a] §1a.** That rule prohibits _request-scoped_ data in
module scope, and its rationale is bleed between recycled isolates. The retained state is a timestamp and a counter — nothing request-derived — and
the cross-request bleed is what stops two requests sharing an isolate from colliding inside one frozen millisecond. Code needing isolated or
clock-injected state calls `createUuidv7` instead.

**A UUIDv7 is not a secret.** It discloses its creation time and its mint rate by construction. It is a primary key, never a session token or an
unguessable URL component.

**`TEXT` is the default; `BLOB` is a per-table density trade.** `generateUuidv7Bytes()` mints the same value as its raw 16 octets, most-significant
first, which is the order SQLite's `memcmp` sorts a `BLOB` by — so ordering is identical either way. Storing 16 octets in place of 36 characters
saves roughly a quarter of the combined table-and-index footprint, and costs readable output in every console query, log line, `wrangler d1 execute`
result and `json_object()` projection. Take it on tables you do not hand-query, not as a schema-wide default. Both forms come from **one shared
generator**, so an application mixing them still gets a single global ordering.

<!-- rule:forge-no-without-rowid --> In an ordinary rowid table every secondary index entry carries the implicit integer rowid, not the primary
key, so a 36-character id costs two fixed copies per row regardless of how many indexes the table has. `WITHOUT ROWID` makes the id the table key,
which appends it to _every_ secondary index entry — past one index it is a net loss.

### 1f. `checkSchemaHealth` compares the stored fingerprint

`checkSchemaHealth(db)` reads the newest certified `fingerprint` in `_forge_migrations`, recomputes the fingerprint from `sqlite_master` under the
same rules `forge db migrate status --check` applies, and reports the state. The report carries both fingerprints and nothing else.

| State | When |
| --- | --- |
| `unavailable` | There is no `_forge_migrations` table — forge has never migrated this database |
| `unrecorded` | The table is there with no rows, **or** rows exist but none was ever certified — applied, never certified |
| `match` / `mismatch` | A fingerprint is certified, and it is or is not the schema as it now stands |

**Which table the history lives in is not configurable**: the health surfaces take how often to read, never where.

**The read is defined only against a `_forge_migrations` table.** A Worker pointed at a database that holds no `_forge_migrations` table reads
`unavailable` on every request — a loud but truthful report, since the fingerprint it would compare against does not exist. The fix is a
`forge db migrate` against that database; pre-1.0 ships no shim for any other companion-table layout ([`DATABASE_MANAGEMENT.md`][dm-4a] §4a).

**It writes nothing and gates nothing.** A Worker cannot repair a mismatch correctly: overwriting the fingerprint blesses the drift, applying
migrations needs files, wrangler, the apply lock and the undo, and refusing to serve turns a stray `CREATE INDEX` into an outage. The repair is
`forge db migrate` on the CLI; the Worker's part is to be loud about it.

These surfaces build on the read:

- `createSchemaHealthMonitor({ binding })` is middleware that observes once per isolate and again once `recheckMs` (default `SCHEMA_RECHECK_MS` in
  `src/storage/db/health.ts`) has passed, keyed on the env object the way `validateBindings` is, and logs one `d1.schema.health` record per
  observation — `warn` on `mismatch` and on `unavailable`, `info` otherwise — with `{ state, recorded, actual }`. An absent binding logs
  `d1.schema.health.skipped`, a thrown read logs `d1.schema.health.failed`; every path calls `next()`. **The observation is handed to
  `executionCtx.waitUntil` and the request is never held for it**, so the record may land after the response — it gates nothing, and the first
  request of an isolate shall not pay for two D1 reads and a hash. Read the log as "this isolate saw this", not as a fact about one request. **Drift
  beginning after an observation is seen at the next one:** a `CREATE INDEX` run against the database mid-life is logged within `recheckMs` by every
  isolate that keeps serving. Between observations a request costs one clock comparison.
- `createSchemaHealthCheck(binding)` is a `createHealthCheck` predicate that fails only on `mismatch`; `unrecorded` and `unavailable` pass,
  mirroring the `status --check` clause ([`DATABASE_MANAGEMENT.md`][dm-6c] §6c). A healthy verdict is held for `recheckMs` and then read again, so
  later drift fails the check within that window; a `mismatch` is never cached, so a repair lands on the next poll that runs the check, which
  `createHealthCheck` makes at most every 30 seconds ([`ROUTING_AND_MIDDLEWARE.md`][ram-2c] §2c).
- `defineD1Binding({ name })` assembles both, with the binding check and a client, for one database bound under `name`. Its health checks are
  `<name>` (the binding is present) and `<name>:schema`. Its monitor and its `<name>:schema` check share one read per binding: the monitor reuses
  any verdict for `recheckMs`, and the check reuses only a healthy one, so it reads again on the next poll after a `mismatch`.
  **Declared with no `logger`, its monitor and client write to the request logger** of the request they run in (the client as §1c says), so a
  binding declared once at module scope needs no logger for its records to reach the channels the composition root takes. A `logger` given at
  definition takes both instead, and `client.logger` takes the client's.

**Schema health is whole-schema only; no check scoped to a table or a feature slice is offered.** The value a check compares against is the one
fingerprint `forge db migrate` certifies over the whole schema ([`DATABASE_MANAGEMENT.md`][dm-4a] §4a), and a fingerprint over a subset of tables
can never match it. A scoped check would need a scoped recorded value: either per-table fingerprints in `_forge_migrations`, which changes forge's
companion table and needs a migration of its own, or an expected schema the app ships, a second judge of one schema that §4a refuses. Neither is
worth it.

`<name>:schema` already fails on drift in any table, a slice's included, and a curated copy re-certifies its fingerprint when it migrates, so the
one check stays correct whichever slices a copy keeps.

An app adds no second whole-schema check for a slice: it would fail on every other slice's drift too. `forge db migrate status` reports the same
mismatch on the CLI; neither it nor the check names which object drifted.

### 1g. Transactions — batch() is the boundary

**One `batch()` is one SQL transaction.** D1 runs the statements in order inside a single implicit transaction; when a later one fails, every
earlier write is undone and the call rejects — proved on workerd by `tests/workerd/auth-schema.workerd.ts`. Each entry of the resolved
`D1BatchResult[]` carries its statement's rows and the same `rowsWritten` that `execute` reports. There is no second verb: a `transaction()` wrapper
would name the same thing twice.

<!-- rule:forge-sql-explicit-transaction --> D1 already holds the transaction, so a nested one fails — the rule the migrate lint's
`explicit-transaction` states for migration files, and `forge/sql-explicit-transaction` enforces on runtime source
([`src/tooling/lint/README.md`][lint-readme]).

**A fragment that holds two statements runs both.** The client sends a fragment's text to `prepare` whole, and workerd's D1 executes every
statement in it, the bound values reaching whichever statement holds the `?`. So a nested `BEGIN` can follow a first statement as well as lead
one; the lint reads only the first, and the runtime is what refuses a later one: D1 fails the call, and the statement before it does not commit.
Both are pinned by `tests/workerd/d1-multi-statement.workerd.ts`. Write one statement per fragment, and put several in one `batch()`.

**Repositories return fragments; the use case owns the batch.** A store function that other stores compose with returns a `SqlFragment` and
never executes it, so the caller decides what is atomic. `remove` in `src/auth/stores/factors.ts` is the shipped form: its own delete, batched with
the security-event, session-revocation and recovery-code fragments that other stores return.

**Pre-generate ids with `generateUuidv7()` (§1e).** Every statement in a batch is prepared before any runs, so a child row cannot wait on the
parent's `last_row_id`; a key minted in the Worker is bound into both.

**Invariants live in the schema.** `CHECK`, `NOT NULL`, `UNIQUE` and a foreign key are evaluated inside the transaction, and a violation is what
aborts the batch. valibot validates the input and words the error for the caller; it never stands in for a constraint.

**A parent's children go by `ON DELETE CASCADE`, never by deletes of their own.** D1 always enforces foreign keys, so deleting the parent row
removes every cascading child in the same statement — proved on workerd by the same `tests/workerd/auth-schema.workerd.ts`. `remove` in
`src/auth/stores/admin-users.ts` is the shipped form: a probe that names the refusal, then the guarded delete of the user row alone. A child table
that references the parent without a cascade refuses that delete, and the batch rolls back; for an app's key to an `auth_` table, the migration
lint's `auth-key-blocks-delete` refuses such a key before it is applied ([`DATABASE_MANAGEMENT.md`][dm-5] §5).

<!-- rule:forge-sql-delete-authorised --> A removed row is gone for good, so the authority is written where the statement is.
`forge/sql-delete-authorized` is opt-in, and forge's consumer baseline turns it on over runtime source
([`src/tooling/lint/README.md`][lint-readme]).

**The zero-rows trap.** An `UPDATE … WHERE id = ? AND balance >= ?` that matches no row is a success, and the batch commits around it. The answers,
in order of preference: a `CHECK` such as `quantity >= 0`, so the write itself fails; and `requireRowsWritten()` appended directly after the write
it protects, for an invariant the schema cannot express or a consumer cannot change. The guard reads `changes()`, which reports the statement
immediately before it, so it is one guard per protected write and a guard after a non-write is a bug. When a guard fires the batch rolls back and
the call fails with a `D1Failure` of kind `guard`, the D1 error as its `cause`; D1 does not say which statement failed, so neither does forge.

<!-- rule:forge-d1-branch-on-kind --> **Every failure carries a kind, and only a `transient` one is retried.** D1 errors carry message text and no
code, so `classifyD1Error` is the one place forge reads that text, and every `D1Client` call fails with a `D1Failure` whose `kind` a caller branches
on:

| Kind | What D1 said | Retried |
| --- | --- | --- |
| `constraint` | A `UNIQUE`, `NOT NULL`, `CHECK` or foreign key refused the write; `constraint` names the rule and, where D1 gives it, the column, index or expression | Never |
| `transient` | A lost connection, a reset storage object, a code update, a replica cut off from its primary | Only on a call marked `{ idempotent: true }` |
| `overloaded` | The database's request queue is full or too slow | Never — retrying adds load |
| `limit` | A memory, CPU, size, parameter, statement-length or compound-`SELECT` limit | Never |
| `timeout` | A storage operation ran past its time | Never |
| `guard` | A `requireRowsWritten()` guard fired | Never |
| `unavailable` | Anything else, an unknown message included | Never |

**`{ idempotent: true }` is the caller's promise that running the call twice does no harm** — an upsert, or an update to a fixed value. Only
`execute` and `batch` take it; a read is retried by D1 itself, up to twice. A marked call that fails `transient` is retried under
`D1ClientOptions.retry`'s policy. An `INSERT` of a fresh row is not idempotent: a retry after a commit whose answer was lost writes it twice, or
fails `constraint`. Every outcome's `meta.attempts` counts the dispatches, D1's own read retries included.

**Crossing D1 is never atomic.** A Queue send, an R2 put or an email after the batch can succeed while the batch rolled back, or the reverse. The
outbox that bridges the two is a few lines a consumer owns, not a forge helper ([`src/storage/db/README.md`][db-readme-atomic]).

**`withSession()` is not a transaction.** It pins reads to a replica's bookmark for read-your-writes consistency; atomicity comes only from
`batch()`.

**`createD1Sessions` opens one session per request, and it pays off only once read replication is on.** Read replication is set per database, in
the Cloudflare dashboard or through the D1 REST API; without it every query reaches the primary and a session changes nothing. With it, a read may
land on a replica that has not yet seen a write.

The middleware starts a write on the primary (`first-primary`). Only where `bookmark` names a carrier does a read start from the bookmark the client
sent back, or from any replica (`first-unconstrained`) when it sent none; with no carrier every session starts `first-primary`, because nothing
would carry a write's bookmark to the next request. Every query the request makes through `resolveD1Client` or `defineD1Binding`'s client goes
through that session, so a request reads its own writes. The session's bookmark returns in the header or cookie named in `bookmark`, so the client's
next request starts no earlier than the point this one left — read-your-writes across requests.

**The header carrier holds read-your-writes only for a client that echoes the header; a browser following a 303 sends none, so for navigation only
the cookie carrier holds it.**

A bookmark not in D1's four-hex-group shape is ignored rather than passed to D1. **A bookmark D1 refuses fails the request, and no query is sent
again on another session**, because a write whose outcome is unknown could run twice. Where every query of a resumed read failed, the response
returns no bookmark and the cookie carrier clears its cookie, so the client's next read starts on any replica. A binding with no `withSession` — a
fake, an older runtime — passes through untouched.

**The cookie carrier costs a covered response its shared caching whenever the bookmark moves.** The middleware queues the bookmark for Forge to
merge rather than rebuilding the response, so a WebSocket `101` keeps its socket. A cookie carries it only when the session's bookmark differs from
the one the request sent, and an unchanged bookmark sets no cookie. When it does set one, Forge turns that response's `Cache-Control: public` into
`private`, as it does for any response that sets a cookie. The header carrier sets no cookie and leaves `Cache-Control` alone.

### 1h. D1's limits and long lists

**`D1_LIMITS` holds the per-statement and per-table limits forge enforces before D1 does**: bound parameters and bytes of UTF-8 per statement,
and columns per table (`src/storage/db/limits.ts`). The client refuses a statement over either statement limit with a `D1Failure` of kind
`limit` and `meta.attempts` of 0 — nothing is sent. `forge db lint` refuses a `CREATE TABLE` wider than `D1_LIMITS.columns` (`table-too-wide`,
[`DATABASE_MANAGEMENT.md`][dm-5] §5), and `forge db migrate compose` refuses a declared table that wide, which is what catches an `ADD COLUMN`.

<!-- rule:forge-sql-in-loop --> `json_each` reads the list inside the statement, whatever its length, so the statement stays one statement, atomic,
with its `ORDER BY` and `LIMIT` over the whole list. Both forms, a TEXT key and a BLOB UUID key, are in
[`src/storage/db/README.md`][db-readme-list].

The BLOB form is for forge's BLOB UUID keys, where the list holds UUID strings: `unhex` with `'-'` skips the dashes, and the key's index is still
used.
`json_each` yields only TEXT, INTEGER and REAL, and `JSON.stringify` of a `Uint8Array` is an object, so a BLOB key travels as its UUID string and is
converted by `unhex`. An empty array matches no row, so there is nothing to special-case. The client still refuses a statement over
`D1_LIMITS.boundParams`, with nothing sent; a list spelled out as one `?` per value is how a statement gets there.

**A bulk write stays under the per-invocation query cap** — 1,000 queries per Worker invocation on a paid plan, 50 on free. A single `UPDATE` or
`DELETE` over hundreds of thousands of rows exceeds D1's execution limits however it is batched. Rows per statement, spreading a job over
invocations and key-range steps are [`src/storage/db/README.md`][db-readme-bulk]'s.

**`purgeAuthEphemera` in `src/auth/stores/ephemera.ts` is the shipped bounded-step form.** Each step is one
`DELETE … WHERE rowid IN (SELECT rowid … ORDER BY <indexed column> LIMIT ?) RETURNING rowid`, each table has a ceiling of steps, and no transaction
spans them, so a step a constraint refuses undoes only itself and the next run carries on. The steps are counted by the rows `RETURNING` answers,
because D1's change count also counts the rows a cascade removes. A step a foreign-key, `NOT NULL` or `CHECK` constraint refuses stops that
table alone and the run goes on to the next; the deletes write no value, so only an app key's `ON DELETE` action can raise one. The steps per
table are capped so the whole run stays under the free plan's 50 queries.

---

## 2. storage/kv — KV store

### 2a. `createKVStore` wraps a KV namespace

`createKVStore` wraps a raw `KVNamespace`; `KVStoreOptions` holds its options.

<!-- rule:forge-kv-codec-explicit --> Select the codec that matches the format already stored in the namespace, or the format you intend to write:
the `createJsonCodec()` fallback is a default for the common case and never a reading of what the namespace already holds.

### 2c. `KVStore` operations and TTL limits

Every operation is async, and a missing key reads as `null` rather than throwing.

**`expirationTtl` is in seconds, and the platform enforces a 60-second minimum** — KV itself rejects a shorter TTL.

---

## 3. storage/r2 — object store

### 3a. `createObjectStore` wraps a backend, not a bucket

`createObjectStore` wraps an `ObjectStorageBackend` — **not a raw `R2Bucket`**. Adapt a bucket with `createR2Backend` first (§3d).

**The R2 store logs nothing per operation**: log object access at the call site or through a logging channel.

### 3b. serveObject — direct response from a backend

`serveObject` returns a fully-formed `Response` for the handler to return. `X-Content-Type-Options: nosniff` is set unconditionally, because it is
what stops an object being sniffed _into_ a type its bytes merely resemble.

**No `null` check is needed** — a missing object yields a `404` `Response`, never an unhandled rejection.

**`Cache-Control` comes from the `cacheControl` option, else from the stored object, and is otherwise absent.** `serveObject` cannot tell a
guarded object from a public one, so it has no default of its own. A route that guards an object, behind a signed URL, a session or
`createSignedObjectGuard`, passes `cacheControl: "private, no-store"`, which also overrides a `public` value stored with the object.

**Preconditions are evaluated in the RFC 9110 section 13.2.2 order**, and the first one that decides the request ends it:

1. **`If-Match`** — a strong comparison, so a weak `W/` tag never matches; `*` matches any object. A miss is a `412`.
2. **`If-Unmodified-Since`** — only when `If-Match` is absent. An object uploaded after the date is a `412`.
3. **`If-None-Match`** — a weak comparison, so a `W/` tag an edge produced by compressing the response still matches. A match is a `304`, even when
   the request also carries a `Range`. **`If-Modified-Since`** is read only when `If-None-Match` is absent; an object not uploaded after the date is
   a `304`.
4. **`Range`, gated by `If-Range`** — when `If-Range` names a stale ETag or date, the range is dropped and the whole object is served with `200`.

**A `412` and a `304` both carry `ETag` and `Last-Modified`**, so a client can update its cached validators without a second request. **A `304`
also carries the `Cache-Control` the `200` would**, the option else the stored value, as RFC 9110 section 15.4.5 requires, so a revalidating
cache learns a changed freshness policy.

**The preconditions are judged on a `head`, and the bytes come from a separate `get`, so the two must name one version.** A `get` whose ETag differs
from the judged `head` was overwritten in between: its body is canceled and the request is judged again on a fresh `head`. A second race answers
`503` with `Retry-After: 1` rather than serve bytes the client's `If-Match` or `If-Range` never named.

**A `HEAD` reads metadata only.** It is answered from one `head` — the one its preconditions were judged on, when it carries any — with the
headers and `Content-Length` a `GET` would send, and no `get`.

**Only a single `bytes` range on a `GET` is honored.** A malformed `Range`, a multi-range request, an unknown unit, or a `Range` on any other
method, `HEAD` included, is ignored, not refused: the response is the whole object with `200` (RFC 9110 section 14.2). A well-formed range the
object cannot satisfy is a `416` whose `Content-Range` is `bytes */<size>`.

**A satisfiable ranged read is one round trip.** `serveObject` never heads an object to size a range in advance; the extra `head` is spent only
after a backend has refused the range, which it signals by throwing `UnsatisfiableRangeError` (`@y-core/forge/storage/r2`). `serveObject` catches
**only** that type — a third-party `ObjectStorageBackend` therefore has an importable thing to throw, where a message convention would not have been
an API — and answers `416` with `bytes */<size>`, or with no `Content-Range` when the head returns nothing: RFC 9110 section 14.4 gives an
unsatisfied range only a complete length, so `bytes */*` is not a value it can send.

**A `Range` is bounded before it reaches the backend** (RFC 9110, section 14.1.1): a first-byte-pos beyond `Number.MAX_SAFE_INTEGER` can satisfy no
object, so it is a `416` with **no** backend call and no `Content-Range`, while an oversized last-byte-pos or suffix **clamps** to the whole object.
A non-safe number shall never reach `R2GetOptions`: R2 answers it with a `TypeError` — a 500 for what is a client's malformed header.

**With no `contentDisposition` option, the object's stored `Content-Disposition` is used** — but only when it is printable ASCII. A stored value
carrying a non-Latin-1 byte is dropped rather than set, for the same reason the ASCII fallback exists: `Headers.set` throws on it, turning a
legitimate download into a 500. The stored `Content-Encoding`, `Content-Language` and `Cache-Control` are held to the same test.

**An active content type is neutralized at both ends, and neither end is the caller's to remember.** `nosniff` does nothing once the declared type
already _is_ `text/html`:

- **`put` never infers one.** `inferContentType` returns `application/octet-stream` for every extension in `ACTIVE_CONTENT_EXTENSIONS` — `html`,
  `htm`, `svg`, `xml`, `js`, `mjs` — because a key is routinely a user-chosen filename. `MIME_MAP` holds the honest mapping and the inference
  declines to act on it. An explicit `contentType` on `put` wins, which is how a trusted asset keeps its real type; an empty one counts as
  absent, so the type is inferred from the key.
- **`serveObject` downloads one.** When the _stored_ type is active (`isActiveContentType`, matched on the essence so casing and a `charset`
  parameter cannot hide one), or the whole value does not parse as one RFC 9110 media type, parameters included — a comma list such as
  `text/plain; charset=utf-8, text/html`, from which a browser renders the last valid entry, an empty value, or a stray quote — the response
  carries `Content-Security-Policy: sandbox` and, unless the caller passed a `contentDisposition`, `Content-Disposition: attachment`, overriding a
  stored `inline`. This is what closes the case the put-side default cannot see: an app that stored an attacker-supplied MIME type explicitly.
  Inside a Forge app, or under `applySecurityHeaders`, the `sandbox` is combined with the app's CSP rather than replaced by it
  ([`SECURITY_HARDENING.md`][sh-2f] §2f).
- **The stored string is never sent.** The outgoing `Content-Type` is the lowercased essence, plus `charset` only when its value is a bare token.
  An absent or unparseable stored type is sent as `application/octet-stream`, and so is any WHATWG JavaScript MIME type: a `<script src>` runs
  a response under one whatever its sandbox or disposition says, and under `nosniff` it refuses an octet-stream.

Serving untrusted uploads from a separate origin is still the stronger arrangement, and `contentDisposition: "attachment"` is still available for
types forge does not class as active.

**When a disposition is set, `Content-Disposition` carries an RFC 5987 `filename*=UTF-8''…` parameter with the exact name plus an ASCII
`filename="…"` fallback** for clients that ignore it. The fallback is an approximation, never a strip: accents fold to their base letter, every
other run of non-printable-ASCII collapses to a single `_` — which keeps the extension and guarantees a non-empty fallback for a wholly non-ASCII
name — and quotes and backslashes are emitted as quoted-pairs, so a crafted object key cannot break out of the quoted string. A non-Latin-1
character shall never reach the `filename=` parameter: `Headers.set` throws on it, turning a legitimate download into a 500.

**The bound method is deliberately not the same.** `store.serveObject(c.request, key, options?)` returns `Promise<Result<Response>>`, through the
same `captureResult()` wrapper as the store's other operations — the caller maps the failure to HTTP and logs it. The free function keeps returning
a bare `Response`, because a `404` or a `416` is a _rendered failure_, not an absent value.

What that settles:

- **A rejected key carries the same failure shape as every other operation.** `normalizeKey` throws on a leading `/` or a `.` or `..` segment, and
  the caller reads that as `{ ok: false, error }` — not as a bare `400` with a `null` body.
- **A backend fault is named.** A bucket outage reaches the caller as its `Error`, so it is distinguishable from a bug in forge.

§3a's rule stands for the bound method too — no `logger` option; a store reports a fault by returning it, as [`FORGE_ERRORS.md`][fe-5e] §5e
requires of every operation: resolving a binding throws, operating on a resolved store returns `Result`.

### 3c. Signed URLs for secure object access

`createSignedObjectUrl` signs under a `KeyRing` from `@y-core/forge/crypto/keyring`: the active key signs, both verify, and the URL's `kid`
names the signer. **The ring is the app's `APP_KEY` root**, which CSRF, flash, sessions and seals share ([`INPUT_VALIDATION.md`][iv-3b] §3b), so
all of them rotate together.

**Every URL is signed under the ring's `signed-url` subkey, never a root secret,** so a CSRF signature made under the same ring does not verify as
a signed URL. Both functions throw on the auth key ring, which `importKeyRing` did not build.

**A lifetime is a whole number of seconds from 1 up to `MAX_SIGNED_URL_LIFETIME`.** Signing throws on anything else — a fraction
included, since it would mint an `exp` that verification refuses (`src/storage/r2/signing.ts`).

**The HMAC covers the key id, the object key, the expiry and the link's context, each length-prefixed**, so a `|` in an object key cannot shift a
field boundary and a `kid` moved onto another ring member fails the signature. The context is the URL's path, or the caller's `scope` where one is
passed, so two routes sharing the ring refuse each other's links. `verifySignedObjectUrl` returns a `SignedUrlVerdict` whose `data` is the object
key and whose `error` names the first check that failed.

**The reason is for the operator, not the client** ([`FORGE_ERRORS.md`][fe-1c] §1c): echoing which check failed tells a caller what to change
next.

**A retired secret stays on the ring for `MAX_SIGNED_URL_LIFETIME` after the deploy that demoted it.** No link outlives that window, so removing
the secret any earlier turns every unexpired link it signed into `"unknown-key"`. A leaked secret is the exception: remove it at once and accept
that its links die.

**The verdict is the only access check on a signed-URL path**: a route that serves an object without `verifySignedObjectUrl` or
`createSignedObjectGuard` in front of it serves that object to anyone who knows its key.

### 3d. createR2Backend — storage backend adapter

**`createObjectStore` and `serveObject` take a backend, never a raw bucket, so `createR2Backend` adapts one** — which is what keeps the storage
layer testable against an in-memory backend.

### 3e. Binding validation for R2

`validateR2Binding` and `resolveObjectStore` follow §4's pattern. The resolver wraps the bucket with `createR2Backend` itself.

---

## 4. Binding resolve/validate pattern

### 4a. Resolve and validate are separate functions

Every storage namespace provides two functions with distinct lifecycle roles:

| Function | Role |
| --- | --- |
| `validateXBinding(name)` | Returns a `Middleware`; register via `app.use` to shape-check the binding on first request |
| `resolveX(c, opts)` | Request time: read the binding off `c` via a `binding` selector and build the typed client |

**The validation is a functional-shape check, not a presence check.** KV and R2 require `typeof binding.get` and `typeof binding.put` to be
`"function"`; D1 requires `typeof binding.prepare`. **A string or number mistakenly bound to the name is rejected at the boundary**, rather than
failing deep inside a handler. Every `validate*` and `resolve*` in §1–§3 uses this one rule.

**Resolver error policy — resolution throws (fail closed); operations return `Result`.** A missing binding is a deployment defect, so `resolve*`
**throws**. Once resolved, store and client _operations_ return `Result<T, E>`, because runtime storage failures are expected errors.

The `required: false` escape hatch produces `null` instead of a throw, and is for non-security-critical features only (§5b,
[`BOUNDARIES.md`][b-5b] §5b).

### 4b. Registering binding checks

<!-- rule:forge-binding-check-app-wide --> On `"*"` the check covers every path, and the Worker never serves a request with a broken binding.
`Forge.use` places every registered middleware ahead of the route handlers whatever its order against `app.map`, and throws once the app has served
its first request (`src/app/forge-app.ts`).

**Each middleware caches the validated env reference**, so the shape check runs once per env, not per request.

For arbitrary non-storage env fields, `validateBindings(schema)` builds a `Middleware` from any valibot schema — the storage helpers are thin
wrappers over it. Its canonical home is `@y-core/forge/context`.

**`createBindingSchema(name, methods, label, { optional })` declares one binding; `createBindingSetSchema(specs)` declares several in one pass.**
Both build from the same entry, so the two forms cannot diverge, and an app validates its whole env with one middleware rather than one per binding.

**`optional: true` means an absent binding passes and a present one of the wrong shape still fails.** It relaxes presence, never shape (§4a) — the
schema-side statement of what `createRateLimiter` under `forge cf dev` and the optional resolvers already do at runtime (§5a). A security-critical
binding is never declared optional (§5b).

**A rate-limit binding is named in `bindings` like any other**; its window and what required or optional decides are
[`SECURITY_HARDENING.md`][sh-4e] §4e's.

### 4c. Structural contracts — cast-free platform bindings

Each storage namespace publishes _neutral_ interfaces (`R2Bucket`, `KVNamespace`, `D1Database`) so consumers do not couple to
`@cloudflare/workers-types`. But pinning a binding selector to the exact neutral type conflates what the resolver **accepts** (the platform binding
off `c.env.X`) with what the adapter **exposes**, and would force an `as unknown as R2Bucket` cast at every R2 call site.

**The fix is a structural contract typed to exactly the consumed surface, paired with a generic resolver constrained to it.** Each namespace
publishes one — `D1DatabaseLike`, `KVNamespaceLike`, `R2BucketLike` and R2's object and list satellites — and each resolver is generic in its
binding type and constrained to the matching contract.

The `*Like` interfaces are a structural **supertype** of both forge's neutral type and the platform's runtime type. Because the binding return is
_constrained to_ the contract rather than _pinned to_ the neutral type, the compiler infers the concrete type and proves it satisfies the contract —
**no cast at any call site.**

**A pass-through option bag is typed `unknown` on the contract.** `R2BucketLike`'s `get` and `list` options go straight to the binding and forge
never reads a field of them, so naming a shape would pin the supertype to one platform's spelling and stop a real `R2Bucket` from satisfying it.
`put` is typed (`R2PutLike`) because the adapter _constructs_ that object.

**Testing without a real platform binding is the second thing the supertype buys, and it is why the contract is written to the consumed surface
rather than mirroring the platform's.** An in-memory stub implementing only what forge calls satisfies the contract, so it can be handed to
`createR2Backend`, `createKVStore` or `createD1Client` directly — no `@cloudflare/workers-types` value in a test, and no fake obliged to implement a
whole platform interface to be accepted. A contract widened to mirror the platform type would silently take that away.

<!-- rule:forge-storage-cast-in-adapter --> The adapter is the one place a platform brand that genuinely forces a cast is absorbed.

---

## 5. Storage degrades when bindings are absent

### 5a. Absent bindings in local dev

Running tests or `wrangler dev` without a full binding configuration leaves storage bindings `undefined`. **For a non-critical feature, each
namespace has its own explicit handling:**

- **KV logging** — select channels per request and fall back to console-only ([`STRUCTURED_LOGGING.md`][sl-2d] §2d).
- **Rate limiting** — run the app with `forge cf dev`, under which `createRateLimiter` skips an absent binding (§5b).
- **D1** — provide in-memory fakes in tests rather than branching in production code paths.
- <!-- rule:forge-session-memory-dev-only --> **Sessions** — an isolate's memory is neither shared nor kept, so a session there is lost.
- **Optional resolvers** — pass `required: false` to receive `null` instead of a throw.

**Declare such a binding `optional: true` in the schema (§4b)** so the registered check states the same thing the resolver does, rather than
demanding a binding the code survives without.

### 5b. Never degrade security

**Graceful degradation is acceptable only for features that are non-critical to correctness and security:** structured logging (drop the KV
channel), rate limiting (a missing limiter answers `503` on every request it guards, never admits it, and is skipped only in an armed build
([`src/tooling/cf/README.md`][cf-armed]; [`SECURITY_HARDENING.md`][sh-4b] §4b), analytics (skip the write).

**A security-critical binding fails closed when it is missing** — a CSRF token store, an auth session store, or the database backing user data
**throws** rather than serving ([`BOUNDARIES.md`][b-5a] §5a owns the posture). `validateBindings` (§4b) checks that those bindings
exist before any route handler runs.

[b-5a]: ../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context
[b-5b]: ../warden/canon/libs/BOUNDARIES.md#5b-required-false--non-security-features-only
[cf-armed]: ../src/tooling/cf/README.md#running-the-app-locally
[cr-1a]: ../warden/canon/shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[db-readme-atomic]: ../src/storage/db/README.md#writing-several-statements-atomically
[db-readme-bulk]: ../src/storage/db/README.md#writing-many-rows-in-bulk
[db-readme-list]: ../src/storage/db/README.md#querying-with-a-long-list-of-values
[dm]: ./DATABASE_MANAGEMENT.md
[dm-4a]: ./DATABASE_MANAGEMENT.md#4a-_forge_migrations--the-migration-history
[dm-5]: ./DATABASE_MANAGEMENT.md#5-the-migration-lint-rules
[dm-6c]: ./DATABASE_MANAGEMENT.md#6c-status---check-exit-conditions
[fe-1c]: ./FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases
[fe-5e]: ./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[iv-3b]: ./INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation
[lint-readme]: ../src/tooling/lint/README.md
[ram-2c]: ./ROUTING_AND_MIDDLEWARE.md#2c-health-routes--serveliveness-and-createhealthcheck
[sh-2f]: ./SECURITY_HARDENING.md#2f-createroutesecurityheaders-and-the-handler-set-csp
[sh-4b]: ./SECURITY_HARDENING.md#4b-a-missing-binding-under-forge-cf-dev
[sh-4e]: ./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[sl]: ./STRUCTURED_LOGGING.md
[sl-2d]: ./STRUCTURED_LOGGING.md#2d-channel-selection-by-environment
