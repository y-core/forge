---
title: Storage Bindings
description: "The D1, KV, and R2 namespaces: typed clients, codecs, object serving, the resolve/validate binding pattern, and dev degradation."
audience: consumer
defers:
  - warden/canon/libs/BOUNDARIES.md
  - docs/DATABASE_MANAGEMENT.md
  - docs/STRUCTURED_LOGGING.md
  - src/storage/db/README.md
  - src/storage/kv/README.md
  - src/storage/r2/README.md
  - src/testing/README.md
---

# Storage bindings

## 1. storage/db — D1 database client

`src/storage/db/schema.ts` spells the fingerprint rules of [`DATABASE_MANAGEMENT.md`](./DATABASE_MANAGEMENT.md) once at runtime, and
`src/tooling/db` imports that spelling rather than keeping a second one.

### 1a. `createD1Client` logs each query without values

**No bound value reaches a `d1.query` record, and that is the PII rule for SQL text.** D1's query insights keep the statement text as well, so a
value spliced into it would sit in Cloudflare's dashboard. Forge does not wrap `wrangler d1 insights`: the command is experimental, and a wrapper
would only pass it through.

### 1b. `sql` tagged template for queries

<!-- rule:forge-sql-fragment-only --> A string can carry a value inside its text and a minted fragment cannot, so the client's signature turns an
injection into a compile error rather than a review finding.

**`isSqlFragment` checks provenance, not shape.** `sql` records each fragment it mints, so a look-alike from `JSON.parse`, a spread copy or a
hand-built literal binds as one parameter instead of reaching the statement text.

<!-- rule:forge-sql-tag-called-directly --> **The brand cannot judge an identifier carried as text.** A bind parameter holds a value, so
`ORDER BY ${column}` sends `ORDER BY ?`, which names no column. A direct call of the tag types as a `SqlFragment` at every call site downstream, so
no type check catches it either. A column, a sort direction or a table that the caller picks is looked up in a closed table of literal fragments.
An input that names none of them takes the default.

### 1c. resolveD1Client — from the request context

`resolveD1Client` reads the binding through a selector, so no binding reference is threaded through the call graph. Its absent-binding policy is
§4a's.

**With no `client.logger`, its client writes `warn` and above to the request logger**, with `data.source` `"storage/db"`, so `d1.query` and
`d1.request.budget` carry the request's bindings and reach the app's channels. Outside a request it writes to the console at the same floor.

### 1e. generateUuidv7 — time-ordered primary keys

`generateUuidv7()` mints an id that sorts by creation time, so an insert appends at the primary-key B-tree's right edge and `ORDER BY id` is a free
cursor.

**The 12-bit `rand_a` field holds a monotonic counter (RFC 9562 Method 1), because Workers freeze `Date.now()` between I/O.** Every id minted
between two awaits reads the same millisecond, so a random `rand_a` would order a batch at random and lose the property the format was chosen for.

**The module-level default generator is a deliberate exception to
[`CODE_RULES.md` §1a](../warden/canon/shared/CODE_RULES.md#1a-no-module-level-mutable-variables).** It keeps a timestamp and a counter, nothing
request-derived, and sharing them across requests is what stops two requests in one isolate from colliding inside a frozen millisecond.
`createUuidv7` gives isolated or clock-injected state.

**A UUIDv7 discloses when it was minted and how fast, so it is a key, never a session token or an unguessable URL part.**

**`TEXT` is the default, and `BLOB` (`generateUuidv7Bytes()`) is a per-table density trade.** SQLite compares a `BLOB` by `memcmp` over the
big-endian octets, so both forms sort alike, and one shared generator keeps a mix of the two in one order. Take the 16-octet form on a table nobody
queries by hand, because it costs a readable id in every console query and log line.

<!-- rule:forge-no-without-rowid --> A rowid table's secondary indexes carry the integer rowid, so a 36-character id is stored twice per row however
many indexes there are. `WITHOUT ROWID` makes the id the table key and appends it to every secondary index entry, which loses past one index.

### 1f. `checkSchemaHealth` compares the stored fingerprint

`checkSchemaHealth` recomputes the fingerprint under the rules `forge db migrate status --check` applies, and reports it against the newest
certified one in `_forge_migrations` as a `SchemaHealthState`. The history table is fixed, so the health surfaces take how often to read, never
where. No shim reads another companion-table layout
([`DATABASE_MANAGEMENT.md` §4a](./DATABASE_MANAGEMENT.md#4a-_forge_migrations--the-migration-history)).

**It writes nothing and gates nothing**, because refusing to serve would turn a stray `CREATE INDEX` into an outage. The repair is
`forge db migrate` on the CLI, and the Worker's part is to report loudly.

**The monitor hands its read to `executionCtx.waitUntil` and never holds the request**, so an isolate's first request does not pay for two D1 reads
and a hash. Its record says what an isolate saw, not a fact about one request.

**Schema health is whole-schema only.** The value compared is the one fingerprint `forge db migrate` certifies over the whole schema, and a
fingerprint over a subset of tables can never match it. The `<name>:schema` check already fails on drift in any table, so an app adds no second
check for a slice.

### 1g. Transactions — batch() is the boundary

**One `batch()` is one SQL transaction.** A `transaction()` wrapper would name the same thing twice, so there is none.

<!-- rule:forge-sql-explicit-transaction --> D1 already holds the transaction, so a nested one fails. The migrate lint's `explicit-transaction`
holds migration files to the same, and `forge/sql-explicit-transaction` checks runtime source
([`src/tooling/lint/README.md`](../src/tooling/lint/README.md)).

**Write one statement per fragment.** D1 runs every statement in a fragment's text, and the lint reads only the first, so a `BEGIN` after a first
statement reaches the runtime.

**Repositories return fragments, and the use case owns the batch.** A store function that other stores compose with returns a `SqlFragment`, so the
caller decides what is atomic. `remove` in `src/auth/stores/factors.ts` is the shipped form.

**Mint ids in the Worker with `generateUuidv7()` (§1e).** Every statement in a batch is prepared before any runs, so a child row cannot wait on its
parent's `last_row_id`.

**Invariants live in the schema.** A `CHECK`, `NOT NULL`, `UNIQUE` or foreign key is evaluated inside the transaction and aborts the batch. valibot
words the error for the caller and never stands in for a constraint.

**A parent's children go by `ON DELETE CASCADE`, never by deletes of their own.** D1 always enforces foreign keys, so the parent's delete removes
every cascading child in one statement. `remove` in `src/auth/stores/admin-users.ts` is the shipped form. The migration lint's
`auth-key-blocks-delete` refuses an app key into an `auth_` table that would block such a delete
([`DATABASE_MANAGEMENT.md` §5](./DATABASE_MANAGEMENT.md#5-the-migration-lint-rules)).

<!-- rule:forge-sql-delete-authorised --> A removed row is gone for good, so the authority is written where the statement is.
`forge/sql-delete-authorized` is opt-in; forge's consumer baseline, `src/tooling/config/oxlint.base.json`, turns it on.

**A write that matches no row succeeds, and the batch commits around it.** Prefer a `CHECK` such as `quantity >= 0`, so the write itself fails.
Where the schema cannot express the invariant, put `requireRowsWritten()` directly after the write it protects: it reads `changes()`, which reports
only the statement before it. D1 does not say which statement failed, so neither does forge.

<!-- rule:forge-d1-branch-on-kind --> **D1 errors carry message text and no code**, so `classifyD1Error` is the one place forge reads that text, and
every failure carries a `D1FailureKind`. **Only `transient` is retried, and only on a call marked `{ idempotent: true }`.** `overloaded` is never
retried, because a retry adds load to a full queue. The mark is the caller's promise that a second run does no harm: an upsert, or an update to a
fixed value. An `INSERT` of a fresh row is not idempotent, because a retry after a commit whose answer was lost writes it twice. A read takes no
mark, because D1 retries reads itself.

**Crossing D1 is never atomic.** A Queue send, an R2 put or an email after the batch can succeed while the batch rolled back. The outbox that
bridges the two is a few lines the consumer owns, not a forge helper
([`src/storage/db/README.md`](../src/storage/db/README.md#writing-several-statements-atomically)).

**`withSession()` is not a transaction**: it pins reads to a bookmark for read-your-writes, and atomicity comes only from `batch()`.

**`createD1Sessions` pays off only once read replication is on for the database**, set in the dashboard or through the D1 REST API; without it every
query reaches the primary. Only the cookie carrier holds read-your-writes across a navigation, because a browser following a `303` sends no custom
header. **A bookmark D1 refuses fails the request, and nothing is sent again on another session**, because a write whose outcome is unknown could
run twice.

### 1h. D1's limits and long lists

**`D1_LIMITS` (`src/storage/db/limits.ts`) holds the limits forge enforces before D1 does**, so an oversized statement fails as a `limit` with
nothing sent. A table wider than `D1_LIMITS.columns` is refused by `forge db lint` and by `forge db migrate compose`, which is what catches an
`ADD COLUMN` ([`DATABASE_MANAGEMENT.md` §5](./DATABASE_MANAGEMENT.md#5-the-migration-lint-rules)).

<!-- rule:forge-sql-in-loop --> `json_each` reads the list inside the statement, whatever its length, so it stays one atomic statement with its
`ORDER BY` and `LIMIT` over the whole list. A list spelled as one `?` per value is how a statement reaches `D1_LIMITS.boundParams`. The TEXT-key and
BLOB-key forms are in [`src/storage/db/README.md`](../src/storage/db/README.md#querying-with-a-long-list-of-values).

**`forge/sql-in-loop` judges the syntax of one file and never follows a call into a repository method**, because the client call it looks for sits
in another file. The `repeat` and `round-trips` rules of a query budget count the calls D1 receives, so they catch such a loop in every operation
the app declares ([`src/testing/README.md`](../src/testing/README.md#holding-each-operation-to-a-query-budget)).

**A bulk write stays under the per-invocation query cap: 1,000 queries per Worker invocation on a paid plan, 50 on the free plan.** No batching
keeps one `UPDATE` or `DELETE` across a very large table inside D1's execution limits
([`src/storage/db/README.md`](../src/storage/db/README.md#writing-many-rows-in-bulk)). `purgeAuthEphemera` in `src/auth/stores/ephemera.ts` is the
shipped bounded-step form.

## 2. storage/kv — KV store

### 2a. `createKVStore` wraps a KV namespace

<!-- rule:forge-kv-codec-explicit --> The codec has to match the format the namespace already holds or is about to hold. The `createJsonCodec()`
fallback is a default for the common case and never a reading of what is stored.

### 2c. `KVStore` operations and TTL limits

**`expirationTtl` is in seconds, and KV refuses one under 60.**

**`getOrSet` answers the value its factory made even when the cache write fails.** The origin has already answered, so the failure is logged as
`kv.write-error` and never returned. `set` returns its failure, because storing is all it was asked to do.

## 3. storage/r2 — object store

### 3a. `createObjectStore` wraps a backend, not a bucket

**`createObjectStore` and `serveObject` take an `ObjectStorageBackend`, never a raw `R2Bucket`**, so the storage layer runs against an in-memory
backend in tests. `createR2Backend` adapts a bucket, and `resolveObjectStore` does so itself. **The store logs nothing per operation**: it reports a
fault by returning it ([`FORGE_ERRORS.md` §5e](./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw)), and object
access is logged at the call site.

### 3b. serveObject — direct response from a backend

The statuses and headers `serveObject` answers follow RFC 9110. These are its decisions:

- **`X-Content-Type-Options: nosniff` is set on every response**, because it stops an object being sniffed into a type its bytes resemble.
- **`Cache-Control` has no default.** `serveObject` cannot tell a guarded object from a public one, so the value comes from the `cacheControl`
  option or the stored object. A route behind a signed URL, a session or `createSignedObjectGuard` passes `"private, no-store"`, which also
  overrides a stored `public`.
- **A satisfiable ranged read is one round trip.** A backend refuses a range by throwing `UnsatisfiableRangeError`, and `serveObject` catches only
  that type, so a third-party backend has an importable error to throw, not a message convention.
- **A header value that `Headers.set` would refuse is never set.** A non-safe integer never reaches `R2GetOptions`, a stored header carrying a
  non-Latin-1 byte is dropped, and the `filename=` fallback is ASCII. Each would otherwise turn a client's request or a legitimate download into a
  500.
- **An object stored with a `Content-Encoding` is sent as stored, through forge's middleware too.** workerd would otherwise compress it again. A
  middleware of your own that builds a new `Response` from this body passes `encodeBody: "manual"` itself, because a `Response` does not show it.
  **Forge recognizes only the response `serveObject` answered and that response's body.** Cloning it and returning the original is safe. The copy,
  a new `Response` built from either body after the `clone()`, and a body your own handler encoded are not recognized, so workerd compresses them
  again once a forge middleware adds headers.
- **The bound `store.serveObject` returns `Result<Response>`, and the free function a bare `Response`.** On the store, a rejected key and a backend
  fault reach the caller in the shape every other operation returns. For the free function a `404` or a `416` is a rendered failure, not an absent
  value.

**An active content type is neutralized at both ends, because `nosniff` does nothing once the declared type is already `text/html`.** `put` never
infers a type in `ACTIVE_CONTENT_EXTENSIONS`, since a key is routinely a filename someone else chose. `serveObject` downloads a stored active type,
or one that does not parse as exactly one media type, under `Content-Security-Policy: sandbox`, which covers an app that stored an attacker's
type. It sends a normalized type, never the stored string, and serves any JavaScript type as an octet-stream, because a
`<script src>` runs a JavaScript response whatever its sandbox says. Serving untrusted uploads from a separate origin is still the stronger
arrangement.

### 3c. Signed URLs for secure object access

**A signed URL is signed under the `signed-url` subkey of the `APP_KEY` ring**, which CSRF, flash, sessions and seals share
([`INPUT_VALIDATION.md` §3b](./INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation)). All of them rotate together, and a signature made
for one purpose never verifies for another.

**The HMAC covers the key id, the object key, the expiry and the link's path or `scope`, each length-prefixed.** Length prefixes stop a `|` in a key
from shifting a field, and the path or `scope` makes two routes sharing the ring refuse each other's links.

**A link grants a read, so `createSignedObjectGuard` admits GET and HEAD only.** The signature does not cover the method. A route that calls
`verifySignedObjectUrl` itself checks the method itself.

**The verdict's reason is for the operator, not the client**
([`FORGE_ERRORS.md` §1c](./FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases)): echoing which check failed tells a caller what to
change next.

**A retired secret stays on the ring for `MAX_SIGNED_URL_LIFETIME` after the deploy that demoted it**, because removing it earlier turns each
unexpired link it signed into `"unknown-key"`. A leaked secret is removed at once, and its links die.

**The verdict is the only access check on a signed-URL path.** A route that serves an object without `verifySignedObjectUrl` or
`createSignedObjectGuard` in front serves it to anyone who knows its key.

## 4. Binding resolve/validate pattern

### 4a. Resolve and validate are separate functions

Each storage namespace ships `validateXBinding(name)`, a `Middleware` that checks the binding on the first request, and `resolveX(c, opts)`, which
reads it through a selector at request time and builds the client.

**Both check function shape, not presence**: a `get` and a `put` for KV and R2, a `prepare` for D1. A string or number bound to the name fails at
the boundary rather than deep inside a handler.

**Resolving throws, and operations return `Result`.** A missing binding is a deployment defect, so it fails closed; a runtime storage failure is an
expected error. `required: false` returns `null` instead, for a feature that is not security-critical only (§5b,
[`BOUNDARIES.md` §5b](../warden/canon/libs/BOUNDARIES.md#5b-required-false--non-security-features-only)).

### 4b. Registering binding checks

<!-- rule:forge-binding-check-app-wide --> On `"*"` the check covers every path, so the Worker never serves a request against a broken binding.
`Forge.use` places middleware ahead of the route handlers whatever its order against `app.map`.

**`validateBindings(schema)`**, from `@y-core/forge/context`, takes any valibot schema, and the storage checks are thin wrappers over it.
`createBindingSchema` and `createBindingSetSchema` build from one entry, so an app checks its whole env in one middleware.

**`optional: true` relaxes presence and never shape**: an absent binding passes, and a present one of the wrong shape still fails. It states in the
schema what the optional resolvers already do at runtime (§5a), and a security-critical binding is never optional (§5b). A rate-limit binding is
declared like any other ([`SECURITY_HARDENING.md` §4e](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit)).

### 4c. Structural contracts — cast-free platform bindings

**Each namespace publishes a `*Like` contract typed to exactly the surface forge consumes** (`D1DatabaseLike`, `KVNamespaceLike`, `R2BucketLike`),
and each resolver is generic over a binding constrained to it. The contract is a supertype of both forge's neutral type and the platform's, so the
compiler proves a real binding satisfies it with no cast at any call site. Pinning the selector to the neutral type would force a cast.

**A pass-through option bag is typed `unknown` on the contract.** Forge never reads a field of `R2BucketLike`'s `get` or `list` options, and naming
a shape would stop a real `R2Bucket` from satisfying it. `put` is typed because the adapter builds that object.

<!-- rule:forge-storage-cast-in-adapter --> The adapter is the one place a platform brand that genuinely forces a cast is absorbed.

## 5. Storage degrades when bindings are absent

### 5a. Absent bindings in local dev

Tests or `wrangler dev` without a full binding configuration leave storage bindings `undefined`. A non-critical feature handles that per namespace:

- **KV logging** falls back to console-only channels ([`STRUCTURED_LOGGING.md` §2d](./STRUCTURED_LOGGING.md#2d-channel-selection-by-environment)).
- **Rate limiting** runs under `forge cf dev`, where `createRateLimiter` skips an absent binding (§5b).
- **D1** takes an in-memory fake in tests, never a branch in production code.
- <!-- rule:forge-session-memory-dev-only --> **Sessions**: an isolate's memory is neither shared nor kept, so a session held there is lost.
- **An optional resolver** takes `required: false` and receives `null`.

Declare such a binding `optional: true` (§4b), so the registered check says what the resolver does.

### 5b. Never degrade security

**Only a feature non-critical to correctness and security may degrade.** Logging drops the KV channel, analytics skips the write, and a missing rate
limiter answers `503` on every request it guards, skipped only in an armed build
([`SECURITY_HARDENING.md` §4b](./SECURITY_HARDENING.md#4b-a-missing-binding-under-forge-cf-dev)).

**A security-critical binding fails closed**: a CSRF token store, an auth session store or the database behind user data throws rather than serves
([`BOUNDARIES.md` §5a](../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context)). `validateBindings` (§4b) checks those
bindings before any route handler runs.
