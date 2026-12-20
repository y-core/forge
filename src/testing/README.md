---
title: Test Fixtures for Forge Apps
description: "The fixtures a consumer would otherwise hand-roll: a loaded request context, real CSRF minting, in-memory storage fakes, and an SSR render helper."
audience: consumer
---

# `@y-core/forge/testing`

Every suite for your forge app needs the same fixtures: a request context the production accessors accept, storage bindings that behave the way
the real ones do, a CSRF token that verifies, and a way to turn a component into the string you assert against. This namespace ships them.

```ts
import { buildRequest, createTestContext, createFakeD1, createFakeKV, issueTestCsrfToken, render } from "@y-core/forge/testing";
```

Import it from test files only. A fixture that runs under node, or that loads every UI barrel, has its own subpath, named in the section that
uses it, and is deliberately not re-exported ([`TEST_RUNNERS.md`][tr-7f] §7f).

---

## Getting started

Reach the code under test in one of two ways: dispatch through the app, or build a context. The choice decides which fixtures you need.

**Dispatch through the app** when the assertion is about wiring — routing, middleware order, headers, status. `app.request` runs the real
chain. The fake bindings go in its third argument.

```ts
import { createFakeKV } from "@y-core/forge/testing";

const res = await app.request("/settings", { method: "POST", body: new URLSearchParams({ theme: "dark" }) }, { SETTINGS_KV: createFakeKV() });
```

**Build a context** when the assertion is about one function. `createTestContext` hands a handler or a middleware the context the router would have
built for it, with no app in the way.

```ts
import { buildRequest, createTestContext, createFakeKV } from "@y-core/forge/testing";

const c = createTestContext<AppEnv, AppConfig>(buildRequest("/settings"), { env: { SETTINGS_KV: createFakeKV() }, config: testConfig });
const res = await settingsHandler(c);
```

---

## Exercising one handler or middleware

`createTestContext` takes the request and, optionally, anything else the router injects. Each field you leave out gets an inert stand-in: an empty
`env`, an `ExecutionContext` whose members do nothing, no config, and `nullLogger`. Pass a field only when the assertion touches it.

```ts
import { buildRequest, createTestContext, createFakeKV } from "@y-core/forge/testing";

const c = createTestContext(buildRequest("/settings", { formData: { theme: "dark" } }), { env: { SETTINGS_KV: createFakeKV() } });
```

`definePage`, `defineAction` and `createRateLimiter` write their records to the context's request logger, so under that default they log nothing.

Pass `logger` when the assertion is about what was logged. `captureLogs()` returns a `logger` whose records collect in `records`. They are redacted
the way a production logger's are, and the records of child loggers are included:

```ts
import { buildRequest, captureLogs, createTestContext } from "@y-core/forge/testing";

const capture = captureLogs();

await auditMiddleware(createTestContext(buildRequest("/admin"), { logger: capture.logger }), next);
expect(capture.records.map((record) => record.message)).toEqual(["admin.viewed"]);
```

A logger the app builds for itself, such as `createD1Client`'s, takes `capture.logger` through its own `logger` option. `capture.channel` is
the same sink as a bare `LogChannel`, for `createRequestLogger({ channels: () => [capture.channel] })`.

Pass `executionCtx` when the assertion is about `waitUntil`: `collectExecutionContext()` keeps each deferred promise in `pending` and awaits
them through `drain()`, which waits for every one to settle before it rejects with the first failure. `createFakeExecutionContext()` drops
them, so pass it only when the test ignores deferred work.

`buildRequest` exists so that no test writes `new Request(…)` or hardcodes an origin. A relative path resolves against `http://test`,
the method is inferred from whether there is a body, and `formData`/`json` set their own content-type. Supply at most one body helper: passing
more than one throws, naming them.

`mode` and `credentials` are set only when you pass them, and they are for a suite under Bun only. A service-worker test makes a navigation with
`buildRequest("/settings", { mode: "navigate" })`, which a browser's `Request` constructor refuses. Bun reports `"include"` for any `credentials`,
so `buildRequest` pins the value you pass on the returned request.

---

## Driving the whole app through a route

`mapHandler` registers a single route on a real `Forge` app, so a test exercising one endpoint does not need a route map and a controller.

```ts
import { createApp } from "@y-core/forge/app";
import { mapHandler } from "@y-core/forge/testing";

const app = createApp<AppEnv>();
mapHandler(app, "POST", "/settings", { middleware: [requireSignIn], handler: settingsHandler });

const res = await app.request("/settings", { method: "POST", body: new URLSearchParams({ theme: "dark" }) }, TEST_ENV);
```

The action is either a bare handler or a `{ middleware, handler }` object — the same shapes a real controller accepts. Use `mapHandler` for a
namespace's own unit tests. When the test is about the production registration path itself, build a `route()` map bound through
`createController` instead ([`TEST_RUNNERS.md`][tr-5a] §5a).

---

## Quieting or capturing the app's own logs

A spec that goes through the app's composition root logs through the request logger that the app built. Forge has no process-wide channel to swap
([`STRUCTURED_LOGGING.md`][sl-3d] §3d). Have the composition root take its channels as a parameter, with production's channels as the default:

```ts
import { applyMiddlewareChain, createApp } from "@y-core/forge/app";
import { createConsoleChannel, type LogChannel } from "@y-core/forge/logging";
import { nonceKey } from "@y-core/forge/security";

export function buildApp(logChannels: () => LogChannel[] = () => [createConsoleChannel()]) {
  return createApp<Bindings>({
    middleware: (app) =>
      applyMiddlewareChain(app, {
        logging: { channels: logChannels },
        securityHeaders: { scriptSrc: ["'self'", nonceKey] },
      }),
    routes: registerRoutes,
  });
}

export default buildApp();
```

A spec then passes `createQuietChannel()` to drop every record, or `captureLogs().channel` to assert on them:

```ts
import { captureLogs, createQuietChannel } from "@y-core/forge/testing";

const res = await buildApp(() => [createQuietChannel()]).request("/orders", {}, TEST_ENV);
expect(res.status).toBe(200);

const capture = captureLogs();
await buildApp(() => [capture.channel]).request("/orders", {}, TEST_ENV);
expect(capture.records.map((record) => record.message)).toContain("request.completed");
```

The app chooses the parameter's name and shape. Build any other logger the app constructs, such as the one it hands `createD1Client`, from the same
channels. `createAuthRequestServices` logs its flows through the request logger, so these channels reach its records too.

---

## Standing in for a Workers binding

The fakes implement the structural contracts that the `storage`, `app` and `security` namespaces consume, so they go directly into an `env`. Each
takes a seed keyed by name or path:

```ts
import { createFakeAssetsFetcher, createFakeKV, createFakeR2 } from "@y-core/forge/testing";

const TEST_ENV = {
  SETTINGS_KV: createFakeKV({ "user:1": JSON.stringify({ theme: "dark" }) }),
  MEDIA: createFakeR2({ "logo.svg": "<svg/>" }),
  ASSETS: createFakeAssetsFetcher({
    "/assets/app.css": "body{margin:0}",
    "/logo.png": PNG_BYTES,
    "/site.webmanifest": { body: "{}", type: "application/manifest+json" },
  }),
};
```

`createFakeAssetsFetcher` accepts a string, a `URL` or a `Request`, as the real binding does. It sets the content type from the entry's `type`, or
else from the extension, and answers `HEAD` with headers and no body. Every path it was asked for is recorded on `requests`, in order.

`createFakeCacheStorage` stands in for `caches` when a test drives `attachPrecache` from `@y-core/forge/assets/client`. Its `addAll` fetches through
the `fetch` you give it. Like a real `Cache`, it stores nothing unless every response is ok. If you give no `fetch`, the network is unreachable and
`addAll` rejects:

```ts
import { createFakeAssetsFetcher, createFakeCacheStorage } from "@y-core/forge/testing";

const caches = createFakeCacheStorage({ fetch: createFakeAssetsFetcher({ "/assets/app.css": "body{margin:0}" }).fetch });
const cache = await caches.open("v1");
await cache.addAll(["/assets/app.css"]);
expect(await (await cache.match("/assets/app.css"))?.text()).toBe("body{margin:0}");
```

`createFakeRateLimit({ limit, period, now })` stands in for a `ratelimits` binding. `period` is 10 or 60 and `limit` a positive integer, as the
wrangler config requires. Each key counts in fixed windows aligned to the clock, as the binding's are, and an over-limit call is not counted. Pass
`now` so a test crosses a window without waiting. `keys` records every key asked, in order:

```ts
import { createFakeRateLimit } from "@y-core/forge/testing";

let at = 0;
const LIMITER = createFakeRateLimit({ limit: 1, period: 60, now: () => at });
expect(await LIMITER.limit({ key: "ada" })).toEqual({ success: true });
expect(await LIMITER.limit({ key: "ada" })).toEqual({ success: false });
at = 60_000;
expect(await LIMITER.limit({ key: "ada" })).toEqual({ success: true });
expect(LIMITER.keys).toEqual(["ada", "ada", "ada"]);
```

`createFakeD1` does two jobs. Its first argument answers the rows for a statement, and every bound statement is recorded on `calls`, so one fake
covers the arrange and the assert:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";
import { createFakeD1, nullLogger } from "@y-core/forge/testing";

const db = createFakeD1((text) => (text.includes("users") ? [{ id: 1, email: "ada@example.com" }] : []));
const found = await createD1Client(db, { logger: nullLogger }).query(sql`SELECT * FROM users WHERE id = ${1}`);

expect(found).toMatchObject({ ok: true, data: [{ id: 1, email: "ada@example.com" }] });
expect(db.calls[0]).toEqual({ sql: "SELECT * FROM users WHERE id = ?", params: [1] });
```

Its options bag sets the database's behavior, not its data. `failOn` is how a test reaches an error path: return an `Error` for the statement that
should fail, and `null` for every other. `rowsWritten` is how a write claims to have changed something. The default is zero, which makes a
`requireRowsWritten()` guard fire, so a test whose batch is meant to commit sets `rowsWritten` to say so.

```ts
import { createFakeD1 } from "@y-core/forge/testing";

const db = createFakeD1(() => [], { rowsWritten: (text) => (text.startsWith("UPDATE") ? 1 : 0) });
```

**These fakes refuse what the real binding refuses** — a too-short TTL, a KV key over 512 bytes, a list limit over 1,000, a range wholly outside
an object, a bound value D1 cannot store, a cache list naming one request twice, a rate-limit period other than 10 or 60, a rate-limit `limit`
that is not a positive integer, a limit call's key that is not a string, and an unknown limit option. The rate-limit fake also refuses a call that
overrides the window (`limit`, `period` or `delta`), which forge's `RateLimit` does not declare. When a test fails against one of those, the fake
shows what production would do.
[`TEST_RUNNERS.md`][tr-7b] §7b has the reasoning, and [`TESTING.md`][t-4] §4 has the standing ban on mock libraries.

---

## Running queries against real D1 in tests

`createFakeD1` runs no SQL: it injects failures and records calls. When the test is about what your SQL does to your schema — a constraint, a
cascade, a batch rolling back — open a real database instead. `openTestD1` starts wrangler's local D1 and applies every migration in the order
wrangler would. It reads the migrations from the directory that `config/db.config.ts` names:

```ts
import { expect, test } from "@playwright/test";
import { openTestD1, type TestD1 } from "@y-core/forge/testing/d1";

let db: TestD1;
test.beforeAll(async () => (db = await openTestD1()));
test.afterAll(() => db.dispose());
test.beforeEach(() => db.reset());

test("deleting a user removes their posts", async () => {
  const { binding } = db;
  await binding.batch([
    binding.prepare("INSERT INTO users (id) VALUES (?)").bind(1),
    binding.prepare("INSERT INTO posts (id, user_id) VALUES (?, ?)").bind(1, 1),
  ]);
  await binding.prepare("DELETE FROM users WHERE id = ?").bind(1).run();
  expect(await db.rows("SELECT id FROM posts")).toEqual([]);
});
```

Open one handle per test file and `reset()` it between cases. `reset` drops everything the migrations made and applies them again on the running
process, which is cheaper than a new handle. Each handle has its own database, so files running side by side never share one. `root`, `hostConfig`
and `migrations` point it elsewhere than the current directory's `config/db.config.ts`. The host config is loaded and refused exactly as `forge db`
loads it.

It runs under node, so the file belongs to the Playwright workerd set, not `bun test` ([`TEST_RUNNERS.md`][tr-7f] §7f). A node spec, and
every app module it imports, imports forge only through subpaths node can load. `@y-core/forge/storage/db` is one, so the spec can hand
`db.binding` to the app's own service built on `createD1Client`. The app's `config/db.config.ts` imports `defineDbConfig` from
`@y-core/forge/tooling/db/host` ([declaring what forge reads][db-host-config]).

### Under `bun test`

`openBunD1` from `@y-core/forge/testing/d1/bun` takes the same options and returns the same `TestD1`, on an in-memory `bun:sqlite` database with no
workerd process. Migrations apply in wrangler's order, foreign keys are on, and a `batch` rolls back whole:

```ts
import { afterAll, beforeAll, beforeEach } from "bun:test";
import { openBunD1, type TestD1 } from "@y-core/forge/testing/d1/bun";

let db: TestD1;
beforeAll(async () => {
  db = await openBunD1();
});
afterAll(() => db.dispose());
beforeEach(() => db.reset());
```

The engine is SQLite, not D1, so a limit D1 enforces is still the workerd set's to assert.

### Asserting that a query uses its index

`explainPlan` asks the test database how it would run a query, and binds its parameters as the client would. Assert on the plan, and a query that
loses its index fails a test instead of showing up later as rows read on the bill:

```ts
import { explainPlan, hasTableScan, hasIndexLookup } from "@y-core/forge/testing/d1";

const plan = await explainPlan(db, "SELECT id FROM posts WHERE user_id = ? ORDER BY id", [userId]);
expect(hasIndexLookup(plan, "posts_user")).toBe(true);
expect(hasTableScan(plan, "posts")).toBe(false);
```

`hasIndexLookup` matches a search or scan through the named index, covering or not. `hasTableScan` matches a step that reads every row of a table
with no index to narrow it. Pass it the name that the query reads the table by: for `FROM users AS u` that is `u`, because D1's plan names the alias
and nothing else. For anything the two do not cover, each step's `detail` is SQLite's own text.

---

## Asserting an expiry without waiting for one

`createFakeKV` judges every write's expiry against the clock you give it: advance that clock rather than sleep ([`TEST_RUNNERS.md`][tr-7b] §7b).

```ts
import { createFakeKV } from "@y-core/forge/testing";

let now = Date.UTC(2026, 0, 1);
const kv = createFakeKV({}, { now: () => now });

await kv.put("otp:ada", "123456", { expirationTtl: 300 });
now += 301_000;

expect(await kv.get("otp:ada", { type: "text" })).toBeNull();
```

The clock is milliseconds and defaults to `Date.now`. An expired key is gone from `get`, `getWithMetadata` and `list` alike, as it is in a real
namespace.

---

## Seeding an account for an auth test

`createFakeAuthD1` is `createFakeD1` with forge's auth schema already modeled. State the accounts in domain terms, and it answers the statements of
the user, factor and admin stores. It binds each id as the 16 `BLOB` bytes for you. It also holds the challenge, nonce and session rows written to
it, so a taken challenge is spent, a replayed nonce loses, and a signed-out or revoked session stays gone. Deactivating an account through the admin
store deletes its session rows, and reactivating it revives none of them. It holds each account's email-change cooldown claim, so a second request
inside the cooldown is refused as `too-soon`.

```ts
import { createFakeAuthD1 } from "@y-core/forge/testing";

const DB = createFakeAuthD1([{ id: ADA, email: "ada@example.com", isAdmin: true, factors: [{ kind: "passkey" }] }]);
```

Only `id` and `email` are required. Every other field defaults to the ordinary case — a verified, active, non-admin account with no factors — so
each field you write is a departure from it. `deactivatedAt` gives the suspended account, and `confirmedAt: null` on a factor gives an enrollment
that was begun and never finished, which reaches the pending-enrollment and step-up paths.

It takes the same options as `createFakeD1`. A `rowsWritten` you supply is asked first; return `null` from it to fall through to the modeled tables.

[`src/auth/README.md`][auth-readme] shows how to mount a full auth app, seed a signed-in session, and make the CSRF round trip through it.

---

## Registering a client in a workerd spec

`registerTestAuthClient` registers an app with the auth host, as `forge auth client add` does, and returns its `id` and plaintext `secret`. Pass
it the auth host's D1 binding and the client as `AuthClientInput` states it, with a plaintext `secret` in place of the hash. A workerd spec runs
under node, so it imports the prebuilt `@y-core/forge/testing/auth-client`; a `bun test` suite imports the same function from this barrel.

The app Worker reads its secret when the harness starts, before the client exists. Choose the secret yourself, serve the app with it over https,
since a client's URIs must be https, and pass it to `registerTestAuthClient`. Then bind the returned `id` with `setVars`:

```ts
import { registerTestAuthClient } from "@y-core/forge/testing/auth-client";
import { serveWorker } from "@y-core/forge/testing/harness";

const CLIENT_SECRET = "Ym9va3MtZml4dHVyZS1jbGllbnQtc2VjcmV0LTMyYnk";

const served = await serveWorker({
  config: "./wrangler.jsonc",
  protocol: "https",
  secrets: { AUTH_CLIENT_SECRET: CLIENT_SECRET },
  with: [{ config: "../auth-worker/wrangler.jsonc" }],
});
const auth = served.harness.getWorker<{ DB: D1Database }>("auth-worker");
await auth.applyD1Migrations("DB");
const client = await registerTestAuthClient((await auth.getEnv()).DB, {
  slug: "books",
  name: "Books",
  redirectUris: [`${served.origin}/auth/callback`],
  postLogoutUris: [`${served.origin}/`],
  access: { policy: "invite" },
  secret: CLIENT_SECRET,
});
await served.setVars({ books: { AUTH_CLIENT_ID: client.id } });
```

`getWorker` and `setVars` take each Worker's served name, the primary's included: `auth-worker` and `books` here, from configs that declare
no `env.test` ([Running a suite in the real Workers runtime](#running-a-suite-in-the-real-workers-runtime) says which name a Worker is served
under).

Leave out `secret` when no Worker needs to know it in advance, and a fresh one is generated. `registerTestAuthClient` refuses what
`forge auth client add --tests` refuses, before it writes anything: a bad `slug` or `name`, a redirect or post-logout URI that is not https or is
malformed, an `access` policy and default role that do not pair, an `id` that is not a UUID, and a `secret` that is not 32 bytes as canonical
base64url. Each throws an `Error` whose message names the field and the reason. If the store refuses the client, for example because its `slug` is
taken, it throws the store's `AuthStoreError`.

**`createPkcePair` answers a fresh RFC 7636 `verifier` and its `S256` `challenge`**, as the relying kit sends them, for a spec that drives
`/authorize` and the token endpoint itself. It resolves to a promise, since the challenge is a WebCrypto digest, and the same node subpath carries
it:

```ts
import { createPkcePair } from "@y-core/forge/testing/auth-client";

const { verifier, challenge } = await createPkcePair();
```

---

## Standing in for the auth host's back channel

`createFakeAuthBackChannel` is the auth host's back channel for an app in central mode: hand its `binding` to the relying kit, and a sign-in
round trip runs through it without a second Worker. It holds one client, so state the id and secret the app is configured with.

```ts
import { createAuthRelying } from "@y-core/forge/auth/relying";
import { createFakeAuthBackChannel } from "@y-core/forge/testing";

const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, role: "editor" });
const relying = createAuthRelying<Env>({ ...kitOptions, binding: () => fake.binding, clientSecret: () => CLIENT_SECRET });
```

**`state` is read on every call**, so change it between requests rather than building a second fake. Set `role`, `stepUpAt` or `user` and the next
`resolve` answers with it. Set `faults.resolve = "unavailable"` and the next `resolve` is refused with that code; `"hang"` never settles, which is
how a test reaches the app's timeout. Clear the fault with `undefined`.

`sessions` holds the base64url token hash of every child session the fake has issued and not revoked. `calls` records every call in order: its
`method`, its input as sent, credentials included, and its `tokenHash` as base64url, or `null` for a call that carries none.

**It refuses what the auth host refuses, with the host's error code**, so a test of a failure path sees the answer production gives;
[`TEST_RUNNERS.md`][tr-7b] §7b lists each refusal. The secret you pass must be one the host could hold, 32 bytes as canonical base64url, or the
constructor throws.

The deletion feed is `state.tombstones`, and `oldest` is the least `seq` among them. To make a gap, remove the earliest tombstones: the feed then
answers an `oldest` past the app's cursor, as a purged feed does. `userExists` answers `true` for an id in `state.accounts` without a tombstone.

---

## Posting through CSRF protection

`issueTestCsrfToken` mints a token with the production minter, so a POST test needs no prior GET and nothing is mocked
([`TESTING.md`][t-5c] §5c). The secret is the hex key in the app's active `APP_KEY` slot — the same one the app under test is configured with.

```ts
import { issueTestCsrfToken } from "@y-core/forge/testing";

const TEST_APP_KEY_A = "8550c394c93600988d55fda7027f24b3e0dc61e81530df3b9ba5c0e0f3012059";

const token = await issueTestCsrfToken(TEST_APP_KEY_A, "/api/contact");
const res = await app.request(
  "/api/contact",
  { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ _csrf: token, name: "Jane" }) },
  TEST_ENV,
);
```

A token is bound to the path it was minted for, so mint it for the path you post to. If the app's CSRF policy has a subject resolver, pass the same
subject — usually the session id — as `{ subject }`. Otherwise verification answers `subject-mismatch`.

**`readCsrfSubject` reads that subject back out of a token the app rendered**, `""` for a path-only one, without verifying it, so a spec can
mint a token for another path under the same session without reading the token's layout. It throws on a string that is not a CSRF token, and
`@y-core/forge/testing/form` carries it for a spec running under node:

```ts
import { issueTestCsrfToken, readCsrfSubject } from "@y-core/forge/testing/form";

const token = await issueTestCsrfToken(fixtures.APP_KEY_A, "/account/delete", { subject: readCsrfSubject(renderedToken) });
```

---

## Answering an authenticator-app prompt

`deriveTotpCodes` reads an `otpauth://` URI. It returns the code an authenticator app would display, by the URI's own algorithm, digits and
period. It also returns the code for the step before, and both come from one clock reading. A spec reads the enrollment page's URI off the
`href` of its "Open in authenticator app" link, or builds it from the key the page's "Copy key" button carries, as below, adding `algorithm`,
`digits` or `period` where the factor departs from SHA-1, six digits and thirty seconds. A Playwright spec runs under node, which strips no
types under `node_modules`, so it imports the prebuilt `@y-core/forge/testing/totp` rather than this barrel.

```ts
import { deriveTotpCodes } from "@y-core/forge/testing/totp";

const secret = await page.getByRole("button", { name: "Copy key" }).getAttribute("data-copy-value");
const totp = await deriveTotpCodes(`otpauth://totp/app?secret=${secret}`, Date.now());
await page.getByLabel("Enter the 6-digit code from the app").fill(totp.previous);
// … and at the step-up that follows:
await page.getByLabel("Verification code").fill(totp.current);
```

Enroll with `previous` and step up with `current`. Forge's authenticator-app factor accepts one step of drift and refuses a step it has already
seen, so this order passes both prompts without waiting for the clock to move on.

---

## Stepping up with a provisioned recovery code

An account that `forge auth user add --tests --totp` writes holds a confirmed set of recovery codes derived from its authenticator secret
([`src/tooling/auth/README.md`][auth-tooling-provision]). `deriveRecoveryCodes` derives the same set, so a spec can redeem a code that the
command never printed. Pass it the base32 secret you piped to `--totp`, or that secret's `otpauth://` URI, and await the set. It is on the
prebuilt `@y-core/forge/testing/totp` subpath, beside `deriveTotpCodes`.

```ts
import { deriveRecoveryCodes } from "@y-core/forge/testing/totp";

const [code = ""] = await deriveRecoveryCodes(TOTP_SECRET);
await page.getByRole("link", { name: "Use a recovery code instead" }).click();
await page.getByLabel("Recovery code").fill(code);
```

Each code redeems once, so give each spec that spends a code its own index. A spent code stays spent for the whole run. When
`forge cf dev --tests` starts again, it clears the whole tests state, the account included ([`src/tooling/cf/README.md`][cf-run-locally]),
so run `forge auth user add --tests --totp` again before the specs.

A step-up by recovery code lands on the account's factors page, not the page it began from ([`AUTH_FLOWS.md`][af-9d] §9d).

---

## Driving a passkey prompt in Chromium

`addVirtualAuthenticator` attaches a virtual authenticator to a Playwright page, so a spec can enroll a passkey and use it without a device. Import
it from `@y-core/forge/testing/webauthn`, a prebuilt node subpath that is not on this barrel. Its types come from `@playwright/test`, an optional
peer ([`TEST_RUNNERS.md`][tr-7f] §7f).

```ts
import { expect, test } from "@playwright/test";
import { addVirtualAuthenticator } from "@y-core/forge/testing/webauthn";

test("enrolls a passkey", async ({ page }) => {
  const { session, authenticatorId } = await addVirtualAuthenticator(page);
  // … drive the enrollment, then read what the authenticator holds:
  const { credentials } = await session.send("WebAuthn.getCredentials", { authenticatorId });
  expect(credentials).toHaveLength(1);
});
```

The authenticator is a resident, user-verifying CTAP2 platform key. Pass `{ prf: true }` to add the PRF extension. Use the returned `session` and
`authenticatorId` for any later `WebAuthn.*` call.

It runs in Chromium only, because Firefox and WebKit expose no CDP WebAuthn domain. Keep a passkey spec out of the cross-engine subset
([`TEST_RUNNERS.md`][tr-1g] §1g).

---

## Submitting through Turnstile in a remote browser

`serveTurnstileStandIn` lets a Playwright spec submit a Turnstile-guarded form without Cloudflare's widget. A remote browser cannot load
Cloudflare's Turnstile script from `challenges.cloudflare.com`, and a page served with a placeholder site key would be refused by the real widget
anyway. The function serves every page of a browser context a stand-in script in place of Cloudflare's. Import it from
`@y-core/forge/testing/turnstile`, a prebuilt node subpath that is not on this barrel. Its types come from `@playwright/test`, an optional peer
([`TEST_RUNNERS.md`][tr-7f] §7f).

```ts
import { expect, test } from "@playwright/test";
import { serveTurnstileStandIn, TURNSTILE_STAND_IN_RENDERED } from "@y-core/forge/testing/turnstile";

test.beforeEach(async ({ context }) => {
  await serveTurnstileStandIn(context);
});

test("signs in", async ({ page }) => {
  await page.goto("/auth/signin");
  await expect(page.locator(`[${TURNSTILE_STAND_IN_RENDERED}="rendered"]`)).toBeAttached();
  // … fill the form and press submit.
});
```

**Wait for the readiness marker before you press submit.** The stand-in sets the attribute `TURNSTILE_STAND_IN_RENDERED` names to `"rendered"` on
each widget element it renders. Before that, the form has no widget to solve.

**The stand-in solves a submit-mode widget only**, one rendered with `challenge="submit"` ([`src/ui/README.md`][ui-captcha]). It hands back a token
when the controller calls `execute` at the press, and a widget that challenges at render never calls it.

**The default token is `TURNSTILE_TEST_KEYS.token`, and siteverify accepts it only when three conditions hold:**

- The Worker's `TURNSTILE_SECRET_KEY` is `TURNSTILE_TEST_KEYS.secret.pass`.
- The Worker is an armed build: served with `serveWorker({ dev: true })` or by `forge cf dev`. Any other build throws on a testing secret before it
  calls siteverify ([running a suite in the real Workers runtime](#running-a-suite-in-the-real-workers-runtime)).
- The Worker reaches siteverify. The stand-in replaces only the browser's script, and the Worker still calls Cloudflare.

**Pass `token` when your Worker answers siteverify itself.** The stand-in hands the string back with `{action}` replaced by the widget's
`action` (empty when it names none) and `{hostname}` by the page's hostname:

```ts
import { test } from "@playwright/test";
import { serveTurnstileStandIn } from "@y-core/forge/testing/turnstile";

test.beforeEach(async ({ context }) => {
  await serveTurnstileStandIn(context, { token: "stand-in:{action}@{hostname}" });
});
```

---

## Asserting rendered markup

`render` turns a JSX element into the exact HTML string. One render, one `toBe` on the whole output. A file that writes JSX is a `.test.tsx`:

```tsx
import { render } from "@y-core/forge/testing";

expect(await render(<p class="lead">Save & Exit</p>)).toBe('<p class="lead">Save &amp; Exit</p>');
```

The entity encoding is the reason to assert the whole string, and `toContain` is banned rather than discouraged. [`TEST_RUNNERS.md`][tr-3c] §3c
owns the shape, including the one whole-element assertion that a `ui/core` component file is allowed.

---

## Asserting on one element of a page

A page served through `app.request` is too long to `toBe`, and a nonce makes it different on every render. The rule does not relax for that
([`TESTING.md`][t-3a] §3a). Cut the element out and assert it whole, so a substring never stands in for the markup.

```ts
import { readAttribute, findElement, readInnerMarkup } from "@y-core/forge/testing";

const html = await (await app.request("/account", { headers: { cookie } }, TEST_ENV)).text();

expect(findElement(html, "title")).toBe("<title>Your account — Forge Studio</title>");
expect(findElement(html, "span", 'data-ref="account-email"')).toBe('<span data-ref="account-email">a&amp;b@example.com</span>');
expect(readAttribute(findElement(html, "form"), "action")).toBe("/auth/signout");
```

`findElement` is the whole first element of the tag it is given, children included. Given a selector, it is the first element whose opening
tag carries that attribute spelled exactly as rendered, matched only where an attribute starts, never inside another attribute's value. A
selector whose quote is left open, such as `class="lead`, matches the start of that attribute's value. A void element such as `<meta>` is
its opening tag. Children run to the closing tag that matches the opening one, so an element nested inside another of its own kind is read
whole within the outer one. An element whose closing tag never comes answers `""`.

Use `readInnerMarkup` when the case is about an element's children. Use `readAttribute`, `readAttributes` or `readClasses` when it is about one
attribute, every attribute or the class list. Use `diffClasses` when it is about which class tokens one render added and dropped against another.
Each answers `""` or an empty record for an element the page never rendered, and a `toBe` against the expected markup turns that into a failure.
`findTags`, `findElements` and `readAttributeValues` are the plural forms of `findTag`, `findElement` and `readAttribute`. Each returns every match
in document order, with a nested element of the same name as an entry of its own, and an empty list when nothing matches.

A spec that node runs, such as a Playwright or workerd spec, imports the same helpers from their prebuilt subpath:

```ts
import { readAttribute, findElement, readInnerMarkup } from "@y-core/forge/testing/markup";
```

---

## Testing a zone allow-list

`matchesAllowExpression` from `@y-core/forge/testing/zone` answers whether a `buildAllowExpression` predicate admits a request path. An app
tests its `zone.allow` surface against forge's own output, not against a parser of its own:

```ts
import { buildAllowExpression } from "@y-core/forge/site";
import { matchesAllowExpression } from "@y-core/forge/testing/zone";

const expression = buildAllowExpression(zone);
expect(matchesAllowExpression(expression, "/admin/users/1")).toBe(true);
expect(matchesAllowExpression(expression, "/admin/users/1/unknown")).toBe(false);
```

It evaluates the path clauses that `buildAllowExpression` emits. On any other syntax, including the `http.host` of a `buildAllowRule` expression, it
throws rather than answering either way.

---

## Running a suite in the real Workers runtime

`@y-core/forge/testing/harness` starts a Worker under wrangler's `createTestHarness` (`wrangler` is an optional peer of forge). Run that suite under
node — Playwright or `node --test`. Never run it under `bun test`, where the harness answers no request ([`TEST_RUNNERS.md`][tr-1f] §1f). It is
off the `./testing` barrel, so import it by name ([`TEST_RUNNERS.md`][tr-7f] §7f).

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const { harness, origin } = await serveWorker({ config: "./wrangler.jsonc", secrets: { APP_KEY_A: "…" } });
const res = await fetch(`${origin}/api/health`);
await harness.close();
```

To serve a test-only Worker instead of the app's, pass `entry`. It runs in place of the config's `main`, under the same bindings:

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({ config: "./wrangler.jsonc", entry: "./tests/workerd/probe.ts", vars: { MODE: "test" } });
```

The Worker is served strict, as it deploys. Every `#relax/*` import resolves to its strict module, so an absent rate limiter answers 503 and
Turnstile throws on Cloudflare's testing secrets. A spec that drives a journey through a relaxation — a sign-in or a contact form submitted with the
testing sitekey — passes `dev: true` to serve the Worker as `forge cf dev` builds it. Opt in per harness, only where the spec needs it:

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({ config: "./wrangler.jsonc", dev: true });
```

The Worker runs under the config's `compatibility_flags`. Pass `compatibilityFlags` to run it under that list instead — the config's list is
replaced, not extended, as a wrangler `env` block's is — so one config serves a spec with a flag and without it:

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({ config: "./wrangler.jsonc", compatibilityFlags: ["webcrypto_modern_algorithms"] });
```

**A config that declares `env.test` is served from that block**, as `forge cf dev --tests` serves it, so a workerd spec and the browser set run
on the same committed vars and bindings. Wrangler builds the block as it does for any environment: `vars`, `secrets` and every binding come from
`env.test` alone, and the Worker is named `<name>-test` unless the block sets its own `name`. `entry`, `dev` and `compatibilityFlags` apply to the
served block. A config without `env.test` is served from its top level.

To serve another Worker beside yours — an auth host your app reaches through a service binding, say — pass it under `with`, as `forge cf dev`'s
`with` setting does. Each companion runs from its own config, with its own `secrets.fixtures.ts` (beside `src/app/secrets.ts` or the module its
`secretsModule` names, resolved from its config's directory), `secrets` and `vars`. `origin` and `SITE_ORIGIN` are the primary's, and `entry`,
`dev` and `compatibilityFlags` apply to the primary alone. `protocol` applies to every Worker, so each sees one scheme on every request. Reach a
companion by its served name, which the paragraph above states:

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({
  config: "./wrangler.jsonc",
  with: [{ config: "../auth-worker/wrangler.jsonc", secrets: { AUTH_KEY_A: "…" } }],
});
const authEnv = await served.harness.getWorker<{ DB: D1Database }>("auth-worker").getEnv();
await served.setVars({ "task-app": { AUTH_CLIENT_ID: clientId } });
```

The set of Workers is fixed at the start: wrangler refuses to add or drop one from a started harness. `setVars` binds vars over each Worker's
current ones, keyed by its served name, the primary's included, and throws on a name the harness
does not serve. It reloads every Worker on the storage it already holds, so read each `getEnv()`
binding again after it. You can run files that serve companions in parallel: each update resolves only once every served Worker runs it.

Within one process, harness starts run one at a time, because the build conditions are read from the shared process environment. A dev harness and a
strict harness can therefore be started together.

**Every secret the Worker gets is a fixture from your committed `secrets.fixtures.ts`**, the one beside `src/app/secrets.ts` or beside the module
`secretsModule` names ([`src/config/README.md`][config-fixtures]). `secrets` binds over the fixtures key by key, and `vars` over the config's own
vars, with or without `entry`. A name in the served block's `secrets.required` that neither the fixtures nor `secrets` supplies throws, naming
it. A `.dev.vars`, `.forge/secrets/` and your shell's environment reach neither the secrets nor the vars, so a test never runs on a developer's
local value.

The origin is plain http unless you pass `protocol: "https"`; the config's `dev.local_protocol` is ignored either way. Under `https` the Worker
is served on miniflare's own certificate for `localhost` and `127.0.0.1`, which node's `fetch` refuses, so reach a Worker from node through
`served.fetchWorker(name, input, init)` and set `ignoreHTTPSErrors: true` on the Playwright project or spec. `origin` and `SITE_ORIGIN` are https.

Pass it for a browser journey whose session rides a `Secure` or `__Host-` cookie, because WebKit keeps no `Secure` cookie on `http://localhost`:

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({ config: "./wrangler.jsonc", siteHost: "localhost", protocol: "https" });
await served.fetchWorker("my-app", "/__reset", { method: "POST" });
```

`fetchWorker` dispatches to the Worker served as `name`, whatever host `input` names. It resolves a path against `origin` and
returns a standard `Response` whose body stays readable until you read or cancel it, however long the test waits first. It throws naming a
Worker the harness does not serve. Like the harness, it answers only under node.

The harness serves a copy of the config from a temp directory of its own, its relative paths made absolute, and `harness.close()` deletes the
directory. A run killed before `close()` leaves the copy in the system temp directory, never in your tree.

The Worker reads its own origin as `SITE_ORIGIN`, which is set to `origin` over any var of that name, so an `Origin` check passes for the requests a
test sends. Pass `siteHost: "localhost"` for a WebAuthn test, because WebAuthn refuses an IP address as an RP ID.

Storage is empty at every start. To run the config's D1 migrations, call `await harness.getWorker().applyD1Migrations("DB")` before the first
request. `harness.getLogs()` returns what the Worker logged, and `harness.close()` stops the runtime.

**Submitting a form** needs a CSRF token. `@y-core/forge/testing/form` carries `issueTestCsrfToken` with the form defaults that a spec posts
against; mint the token under the fixture of the slot `APP_KEY_ACTIVE` names, here `A`:

```ts
import { CSRF_HEADER_DEFAULT, issueTestCsrfToken } from "@y-core/forge/testing/form";

import { fixtures } from "./src/app/secrets.fixtures";

const token = await issueTestCsrfToken(fixtures.APP_KEY_A, "/api/contact");
const res = await fetch(`${origin}/api/contact`, { method: "POST", headers: { [CSRF_HEADER_DEFAULT]: token }, body: new FormData() });
```

**Submitting through Turnstile** takes Cloudflare's testing keys. `TURNSTILE_TEST_KEYS` carries them by the outcome each forces: `site` holds
`pass`, `block`, `invisible` and `interactive`; `secret` holds `pass`, `fail` and `spent`; `token` is the dummy token that siteverify accepts under
a testing secret. Import it from `@y-core/forge/testing/form` or `@y-core/forge/testing`:

```ts
import { TURNSTILE_TEST_KEYS } from "@y-core/forge/testing/form";
import { serveWorker } from "@y-core/forge/testing/harness";

const served = await serveWorker({ config: "./wrangler.jsonc", dev: true, secrets: { TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret.pass } });
```

Node refuses forge's TypeScript source under `node_modules`. A workerd spec may therefore import only forge's node subpaths — the ones the
`forge.node` list in forge's `package.json` names, such as `testing/harness`, `testing/form` and `testing/d1` — and modules of its own that import
nothing else from forge. A shared helper that imports `@y-core/forge/testing` stops every spec that imports it from loading.

---

## Comparing text against a committed fixture

`@y-core/forge/testing/snapshot` compares a string against a file on disk and reports the lines on which they disagree. It is node-only: a suite
under `tests/` imports it by name, where the node program's one reference to the types shim covers it, and needs no `exclude` and no `node`
entry in its `types` array
([`TEST_RUNNERS.md`][tr-7f] §7f). It takes a string, so anything that renders to text can use it: a PDF layout description, a generated schema,
a CLI transcript.

```ts
import { expect, test } from "bun:test";
import { matchTextSnapshot } from "@y-core/forge/testing/snapshot";

test("the declaration lays out where it did", async () => {
  const outcome = await matchTextSnapshot(actual, "tests/fixtures/declaration.txt", { ci: process.env.CI === "true" });
  expect(outcome.ok ? "" : outcome.error.report).toBe("");
});
```

**A fixture that does not exist yet is written, and the run passes**, unless you pass `ci: true`. With `ci: true`, it reports `reason: "missing"`
and writes nothing. **`ci` overrides `update`**, so a stale script's `update` rewrites nothing in CI.

**Rewriting fixtures is an argument, never an environment variable.** `{ update: true }` regenerates them, and nothing in the module reads the
environment. Wire `ci` and `update` to what your suite already knows, as above.

**It returns a `Result` and never throws.** `outcome.error.report` is the line-numbered text for a reviewer, and `outcome.error.diff` is the same as
data. An unreadable or unwritable path is a `reason`, with the original `Error` as `cause`.

**Assert on the report, not on `ok`.** `expect(outcome.ok).toBe(true)` tells a reviewer only that something differed. The shape above puts the
differing lines in the failure message.

**Read a report that looks like a rewrite as a possible insertion.** The comparison trims the identical lines at each end and pairs the rest by
position, so a line inserted next to a changed one reads as rewritten lines rather than as one insertion. The report's header gives both line
counts, which is how you tell the two apart. Every line in the report is quoted, so a trailing space, a tab or a stray `\r` shows.

---

## Checking that every component is demonstrated

`@y-core/forge/testing/coverage` publishes `coverageComponents`: every component that forge's UI barrels export, each with a `key` of the form
`core/Button`. Compare your catalog's own list against it. A component that a forge upgrade adds then fails the test until you demonstrate it
([`TEST_RUNNERS.md`][tr-7i] §7i).

```ts
import { expect, test } from "bun:test";
import { coverageComponents } from "@y-core/forge/testing/coverage";

test("the catalog demonstrates every forge component", () => {
  const demonstrated = new Set(CATALOG_DEMOS.map((demo) => `${demo.barrel}/${demo.name}`));
  expect(coverageComponents.filter((entry) => !demonstrated.has(entry.key)).map((entry) => entry.key)).toEqual([]);
});
```

**Qualify every name by its barrel.** `Input` is a component in both `core` and `controls`, so a list of bare names would count one demo for both.

---

## Typing node and bun in tests

A forge app compiles its Worker program and its node program under `"types": []`, so `node:*`, `bun:test` and `bun:sqlite` need declarations
that add no global to the Worker. The types-only subpaths `./testing/node` and `./testing/bun` hold them, and each is referenced once, from the
program that needs it ([`CONFIG_BASELINE.md`][cb-1] §1). `tsconfig.json` compiles `src/` and `.types/`, and every program reads the bun reference:

```ts
// .types/forge.d.ts
/// <reference types="@y-core/forge/testing/bun" />
```

`tsconfig.node.json` extends it and compiles `tests/`, so a suite that calls node — `testing/snapshot`, `testing/d1`, `testing/harness`, a
Playwright spec — lives there, and one file in it references the node shim:

```json
{ "extends": "./tsconfig.json", "include": ["tests/**/*.ts", "tests/**/*.tsx", ".types/**/*.d.ts"] }
```

```ts
// tests/forge-node.d.ts
/// <reference types="@y-core/forge/testing/node" />
```

The reference reaches every file of the program that holds it, so `validate-config-files` fails one that the Worker program reaches
([`TEST_RUNNERS.md`][tr-7f] §7f).

Build-time code takes its types from `tsconfig.config.json`, not from these shims ([`CONFIG_BASELINE.md`][cb-1] §1).

`./testing/node` declares the node modules that the fleet's tests call. `./testing/bun` declares `bun:test` and `bun:sqlite`. Both are `declare
module` only. Keep a local stub for a module that neither declares. A call that neither stub types is a forge change, not a local widening
([`TEST_RUNNERS.md`][tr-1b] §1b).

---

## Gotchas

**`app.request` takes a `RequestInit`, not a `Request`.** Pass a `buildRequest` result to `createTestContext`, or to `app.fetch(request, env, ctx)`
when you want the whole chain. If you pass it as the second argument of `app.request`, the body is silently lost. `app.fetch` takes an execution
context: pass `createFakeExecutionContext()`, or `collectExecutionContext()` when the assertion is about the deferred work itself. Its `pending`
shows that work was handed over, and `drain()` lets the work finish, so a test can assert the in-between state that `app.request` never exposes.

**`createFakeD1.calls` records at `bind`, not at `prepare`.** Everything that `createD1Client` issues binds. This affects only a test that drives
`db.prepare(…)` by hand, or one that asserts on an `exec()` that was never a prepared statement.

**`createD1Client` logs slow statements at warn** through a logger of its own unless you pass one. Pass `captureLogs().logger` to assert on
them, or `nullLogger` to drop them. A bare `createD1Client` counts no query budget; only a client `resolveD1Client` or `defineD1Binding` builds
writes `d1.request.budget` ([`src/storage/db/README.md`][db-querying]).

**A statement that `createFakeAuthD1` does not model answers no rows** rather than throwing, which reads as "absent", not "failed". If a test needs
a value to survive a round trip through an unmodeled table, hand the code a store of the test's own ([`src/auth/README.md`][auth-readme]).

**Each Worker `serveWorker` serves carries `FORGE_HARNESS_GENERATION` in its env**, the number of the harness update it runs. A test that compares
a whole `getEnv()` result must allow that var. `serveWorker` refuses the name in `vars`, a companion's `vars`, a served config's own `vars` and
any Worker's secrets; `setVars` refuses it too. A direct `harness.update` call does not refuse it: the harness writes its own
value over yours.

---

## See also

- [`docs/TEST_RUNNERS.md`][tr-7] §7 — the rulings behind every fixture here, and why `testing` may import `app` and `render/jsx`
- [`docs/TEST_RUNNERS.md`][tr-3c] §3c — render once, assert once
- [`src/auth/README.md`][auth-readme] — testing an auth mount: sessions, challenges, and the CSRF round trip
- [`src/auth/relying/README.md`][relying-readme] — mounting central mode, which `createFakeAuthBackChannel` stands behind
- [`src/storage/README.md`][storage-readme] — the D1, KV and R2 clients these fakes stand in for
- [`TESTING.md`][t-4] §4 — fakes over mocks, and the no-mock-library ban

[af-9d]: ../../docs/AUTH_FLOWS.md#9d-a-code-lands-on-the-repair-page
[auth-readme]: ../auth/README.md
[auth-tooling-provision]: ../tooling/auth/README.md#provisioning-an-integration-run
[cb-1]: ../../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cf-run-locally]: ../tooling/cf/README.md#running-the-app-locally
[config-fixtures]: ../config/README.md#giving-tests-a-value-for-each-secret
[db-host-config]: ../tooling/db/README.md#declaring-what-forge-reads
[db-querying]: ../storage/db/README.md#querying-d1
[relying-readme]: ../auth/relying/README.md
[sl-3d]: ../../docs/STRUCTURED_LOGGING.md#3d-forges-own-records-follow-the-request-logger
[storage-readme]: ../storage/README.md
[t-3a]: ../../warden/canon/libs/TESTING.md#3a-assert-the-escaped-form
[t-4]: ../../warden/canon/libs/TESTING.md#4-fakes-over-mocks
[t-5c]: ../../warden/canon/libs/TESTING.md#5c-no-mocking-of-security-primitives
[tr-1b]: ../../docs/TEST_RUNNERS.md#1b-custom-buntest-stub--no-bun-types
[tr-1f]: ../../docs/TEST_RUNNERS.md#1f-the-workerd-set
[tr-1g]: ../../docs/TEST_RUNNERS.md#1g-the-cross-engine-subset
[tr-3c]: ../../docs/TEST_RUNNERS.md#3c-render-once-assert-once
[tr-5a]: ../../docs/TEST_RUNNERS.md#5a-both-pass-and-fail-cases-required
[tr-7]: ../../docs/TEST_RUNNERS.md#7-testing-namespace-utilities-y-coreforgetesting
[tr-7b]: ../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
[tr-7f]: ../../docs/TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[tr-7i]: ../../docs/TEST_RUNNERS.md#7i-the-expected-coverage-set--y-coreforgetestingcoverage
[ui-captcha]: ../ui/README.md#put-a-captcha-on-a-form
