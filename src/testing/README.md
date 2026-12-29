---
title: Test Fixtures for Forge Apps
description: "The fixtures a consumer would otherwise hand-roll: a loaded request context, real CSRF minting, in-memory storage fakes, and an SSR render helper."
audience: consumer
---

# `@y-core/forge/testing`

Use this namespace for a forge app's test fixtures, from test files only. A fixture that runs under node has its own subpath, named in its
section.

```ts
import { buildRequest, createTestContext, createFakeD1, createFakeKV, issueTestCsrfToken, render } from "@y-core/forge/testing";
```

## Getting started

Dispatch through the app when the assertion is about wiring, and pass the fake bindings as the third argument of `app.request`:

```ts
import { createFakeKV } from "@y-core/forge/testing";

const res = await app.request("/settings", { method: "POST", body: new URLSearchParams({ theme: "dark" }) }, { SETTINGS_KV: createFakeKV() });
```

Build a context when the assertion is about one handler or middleware:

```ts
import { buildRequest, createTestContext, createFakeKV } from "@y-core/forge/testing";

const c = createTestContext<AppEnv, AppConfig>(buildRequest("/settings"), { env: { SETTINGS_KV: createFakeKV() }, config: testConfig });
const res = await settingsHandler(c);
```

Pass a `createTestContext` field only when the assertion touches it; the rest get inert stand-ins. Related helpers:

- `buildRequest("/settings", { formData: { theme: "dark" } })` builds a request against `http://test`; `json` and `body` are the other bodies.
- `captureLogs()` returns a `logger` to pass as `logger`, and the `records` it wrote.
- `collectExecutionContext()` holds `waitUntil` work in `pending` until `drain()`; `createFakeExecutionContext()` drops it.

## Driving the whole app through a route

`mapHandler` registers one route on a real app, so a test of one endpoint needs no route map. To test the registration path itself, bind a
`route()` map through `createController` instead.

```ts
import { createApp } from "@y-core/forge/app";
import { mapHandler } from "@y-core/forge/testing";

const app = createApp<AppEnv>();
mapHandler(app, "POST", "/settings", { middleware: [requireSignIn], handler: settingsHandler });
```

## Quieting or capturing the app's own logs

Forge has no process-wide log channel to swap ([`STRUCTURED_LOGGING.md`][sl-3d] §3d), so have the composition root take its channels:

```ts
import { applyMiddlewareChain, createApp } from "@y-core/forge/app";
import { createConsoleChannel, type LogChannel } from "@y-core/forge/logging";
import { nonceKey } from "@y-core/forge/security";

export function buildApp(logChannels: () => LogChannel[] = () => [createConsoleChannel()]) {
  return createApp<Bindings>({
    middleware: (app) => applyMiddlewareChain(app, { logging: { channels: logChannels }, securityHeaders: { scriptSrc: ["'self'", nonceKey] } }),
    routes: registerRoutes,
  });
}
```

A spec passes `() => [createQuietChannel()]` to drop every record, or `() => [captureLogs().channel]` to assert on them.

## Standing in for a Workers binding

Each fake goes directly into an `env` and takes a seed keyed by name or path. The fakes refuse what the real binding refuses
([`TEST_RUNNERS.md`][tr-7b] §7b):

```ts
import { createFakeAssetsFetcher, createFakeKV, createFakeR2 } from "@y-core/forge/testing";

const TEST_ENV = {
  SETTINGS_KV: createFakeKV({ "user:1": JSON.stringify({ theme: "dark" }) }),
  MEDIA: createFakeR2({ "logo.svg": "<svg/>" }),
  ASSETS: createFakeAssetsFetcher({ "/logo.png": PNG_BYTES, "/site.webmanifest": { body: "{}", type: "application/manifest+json" } }),
};
```

- `createFakeKV({}, { now: () => now })` judges expiry against your clock, so a test advances `now` rather than sleeps.
- `createFakeR2()` answers a refusal with R2's own error. It reads one object's body once, and refuses a malformed range or one that selects
  nothing. A `put` is held to R2's limits on the key, the custom metadata and the value's type.
- `createFakeR2(seed, { streamsHaveKnownLength: true })` accepts a `ReadableStream`. R2 takes only a stream of known length, such as
  `file.stream()` or a request body, and the fake cannot tell one apart, so it refuses every stream by default. Leave the option off where your
  code pipes the body through a transform: that `put` fails in production.
- `createFakeCacheStorage({ fetch })` stands in for `caches`, fetching through the `fetch` you give it.
- `createFakeRateLimit({ limit, period, now })` stands in for a `ratelimits` binding.

`createFakeD1` answers rows for a statement and records every bound statement on `calls`:

```ts
import { createD1Client, sql } from "@y-core/forge/storage/db";
import { createFakeD1, nullLogger } from "@y-core/forge/testing";

const db = createFakeD1((text) => (text.includes("users") ? [{ id: 1, email: "ada@example.com" }] : []));
await createD1Client(db, { logger: nullLogger }).query(sql`SELECT * FROM users WHERE id = ${1}`);
expect(db.calls[0]).toEqual({ sql: "SELECT * FROM users WHERE id = ?", params: [1] });
```

Return an `Error` from the `failOn` option to reach an error path. An empty `batch` is refused, as on D1. A write reports zero rows by default, so a
batch behind a `requireRowsWritten()` guard sets `rowsWritten`.

## Running queries against real D1 in tests

`openTestD1` starts wrangler's local D1 and applies the migrations `config/db.config.ts` names, for a test of what your SQL does to your schema:

```ts
import { expect, test } from "@playwright/test";
import { openTestD1, type TestD1 } from "@y-core/forge/testing/d1";

let db: TestD1;
test.beforeAll(async () => (db = await openTestD1()));
test.afterAll(() => db.dispose());
test.beforeEach(() => db.reset());

test("deleting a user removes their posts", async () => {
  await db.binding.prepare("DELETE FROM users WHERE id = ?").bind(1).run();
  expect(await db.rows("SELECT id FROM posts WHERE user_id = 1")).toEqual([]);
});
```

Open one handle per test file. The spec runs under node, in the workerd set
([`TEST_RUNNERS.md`][tr-7f] §7f). Under `bun test`, `openBunD1()` from `@y-core/forge/testing/d1/bun` returns the same `TestD1` on
`bun:sqlite`. It binds a number as `REAL`, runs every statement of one text, and refuses what D1 refuses. An empty batch and a wrong
count of bound values throw. So does a statement length, a column count, a bound-value count or a compound `SELECT` past D1's limit, and so do
transaction statements, temporary and `_cf_` objects, and most pragmas.

It still differs from D1 in these ways:

- An error SQLite raises carries SQLite's message, without D1's `D1_ERROR:` prefix. `classifyD1Error` reads both.
- A `LIKE` or `GLOB` pattern is measured only where literals and bound values spell it, and is refused even where no row reaches it.
- A string or BLOB over D1's 2,000,000-byte limit is accepted.
- SQLite's own limits hold for expression depth, function arguments and `ORDER BY` terms, and a function D1 denies, such as
  `sqlite_version()`, runs.
- `exec` takes a statement that spans lines, which D1 cuts at each line.
- The binding has no `withSession`, and `rows_read` counts the rows answered, not the rows scanned.

The app's `config/db.config.ts` imports `defineDbConfig` from `@y-core/forge/tooling/db/host` ([declaring what forge
reads][db-host-config]).

To fail a test when a query loses its index, assert on its plan. Assert both index helpers, as below. Pass `hasTableScan` the name the query reads
the table by, such as an alias:

```ts
import { explainPlan, hasIndexLookup, hasIndexScan, hasTableScan } from "@y-core/forge/testing/d1";

const plan = await explainPlan(db, "SELECT id FROM posts WHERE user_id = ? ORDER BY id", [userId]);
expect(hasIndexLookup(plan, "posts_user")).toBe(true);
expect(hasIndexScan(plan, "posts_user")).toBe(false);
expect(hasTableScan(plan, "posts")).toBe(false);
```

## Holding each operation to a query budget

A query budget fails an operation whose D1 work grows with your data, such as a scan, a call per item or a list with no limit. Declare each
operation in `tests/query-budget.ts`, where the gate's `db:queries` row looks ([turning it on][gate-queries]):

```ts
// tests/query-budget.ts
import { err } from "@y-core/forge/result";
import { defineQueryBudgets } from "@y-core/forge/testing/d1";

import { createPostStore } from "../src/posts/store";

export const queryBudgets = defineQueryBudgets({
  maxBytes: 20_000,
  wideColumns: ["body"],
  async seed(db, size) {
    const each = { small: 5, large: 50 }[size];
    const post = db.prepare("INSERT INTO posts (id, user_id, title, body) VALUES (?, ?, ?, ?)");
    await db.batch([
      db.prepare("INSERT INTO users (id, email) VALUES (1, 'ada@example.com'), (2, 'bob@example.com')"),
      ...Array.from({ length: each * 2 }, (_, at) => post.bind(at + 1, (at % 2) + 1, `Post ${at}`, "Text")),
    ]);
  },
  operations: [
    {
      name: "posts.find",
      run: async ({ db }) => {
        const found = await createPostStore(db).find(1);
        return found.ok && found.data === null ? err("post 1 was not found") : found;
      },
    },
    { name: "posts.firstPage", budget: { maxRowsRead: 20 }, run: ({ db }) => createPostStore(db).listPage(1) },
    {
      name: "posts.export",
      budget: { maxRowsRead: 50, allow: { unbounded: "A user downloads all of their own posts." } },
      run: ({ db }) => createPostStore(db).listAll(1),
    },
    {
      name: "posts.publish",
      items: { few: 2, many: 20 },
      budget: { maxRowsRead: 60, maxRowsWritten: 20 },
      run: ({ db, items }) => createPostStore(db).publish(Array.from({ length: items }, (_, at) => at + 1)),
    },
  ],
});
```

Each operation runs once over the `small` seed and once over the `large` one, each time on a database emptied and seeded again. In `large`, grow
both the rows the operation asks for and everybody else's, because a cost shows only where the two sizes differ.

Give `items` only to an operation that takes a list. It then runs a third time, over `large` with `many` items in place of `few`, so `many`
must be the larger. Without `items`, `run` receives 0.

Each finding opens with the operation and the rule it broke:

| Rule | Fails when | To accept it, declare |
| --- | --- | --- |
| `scan:<name>` | the plan reads a whole table or index, unless the statement filters nothing and an outer `LIMIT` kept the rows read to the rows returned | `allow`, with the name the query gives the table, such as its alias |
| `sort` | SQLite builds a temporary B-tree to sort, group or remove duplicates | `allow` |
| `round-trips` | the number of calls to D1 grows with the rows stored or the items sent | `allow` |
| `repeat` | one statement text goes out in two or more calls of a run; a `batch` is one call | `allow` |
| `unbounded` | a statement with no outer `LIMIT` returns more rows from the larger seed | `allow` |
| `fields` | a statement selects `*` | `allow` |
| `fields:<column>` | a result of two or more rows carries a column that `wideColumns` names | `allow` |
| `rows-read`, `rows-written` | a run's total grows with the rows stored or the items sent, or passes its cap | `maxRowsRead`, `maxRowsWritten` |
| `bytes` | a run returns more than `maxBytes` | `maxBytes` in the operation's `budget` |
| `refused` | `run` answers an `err` or throws | nothing: seed what the operation needs to succeed |
| `items` | `many` is not above `few`, so the third run could show no growth | nothing: raise `many` |
| `silent` | a run sends no statement | nothing: make `run` reach D1 |

Each `allow` entry holds the reason you accept it, and a blank reason fails. A declaration the operation does not need fails too, so remove it when
the query improves:

- an `allow` entry that nothing violates
- a `maxRowsRead` or `maxRowsWritten` on a cost that does not grow
- a `maxBytes` raised over the declaration's, when the result fits without it

For a cap, leave it out at first and start from the total the finding reports.

**Answer `err` yourself where a store reports a refusal as a success**, as `posts.find` does above. A lookup that finds nothing is otherwise
measured as though it had worked.

**Measure on `openTestD1`, which the declaration opens by default.** On `openBunD1`, a count that reads more rows as the table grows
passes ([why][bun-rows-read]). Set `open` when `openTestD1` needs options, such as another migrations folder.

To run the declaration in a spec, assert that `await measureQueryBudgets(queryBudgets)` equals `[]`. To judge calls you record yourself, wrap the
binding in `createQueryRecorder` and pass `evaluateQueryBudget` a plan for each statement:

```ts
import { createQueryRecorder, explainPlan, evaluateQueryBudget, type PlanStep } from "@y-core/forge/testing/d1";

async function record(size: "small" | "large") {
  await db.reset();
  await queryBudgets.seed(db.binding, size);
  const recorder = createQueryRecorder(db.binding);
  await app.request("/posts", {}, { ...TEST_ENV, DB: recorder.binding });
  return recorder.recording();
}

const runs = { small: await record("small"), large: await record("large") };
const plans = new Map<string, PlanStep[]>();
for (const { text, params } of [...runs.small.statements, ...runs.large.statements]) plans.set(text, await explainPlan(db, text, params));

expect(evaluateQueryBudget({ operation: "GET /posts", budget: { maxRowsRead: 20 }, maxBytes: 20_000, runs, plans })).toEqual([]);
```

## Seeding an account for an auth test

`createFakeAuthD1` is `createFakeD1` with forge's auth schema modeled. Only `id` and `email` are required; every other field defaults to a
verified, active, non-admin account with no factors. A write that breaks a unique index or names an unknown user fails as it does on D1:

```ts
import { createFakeAuthD1 } from "@y-core/forge/testing";

const DB = createFakeAuthD1([{ id: ADA, email: "ada@example.com", isAdmin: true, factors: [{ kind: "passkey" }] }]);
```

[`src/auth/web/README.md`][web-testing] shows how to mount a full auth app and seed a signed-in session.

## Holding an auth store of your own to its rules

`describeAuthStoreConformance` holds an auth store backed by something other than D1 to the rules the shipped adapters keep:

```ts
import { describeAuthStoreConformance } from "@y-core/forge/testing/auth-stores";

describeAuthStoreConformance("the KV auth stores", async () => {
  const backend = await openEmptyBackend();
  return {
    stores: createKvAuthStores(backend),
    sessionOptions: { absoluteLifetimeMs: 604_800_000, idleTimeoutMs: 86_400_000 },
    failWrites: (failing) => backend.setWritesFailing(failing),
    referenceUser: (userId) => backend.insertAppRowFor(userId),
    ageEphemera: (ms) => backend.moveExpiriesEarlier(ms),
    dispose: () => backend.close(),
  };
});
```

Pass `{ issuer: true }` as the third argument, and an `issuer` field on the fixture, to hold the auth host's client, grant, invitation and
child-session stores too. The subpath runs under `bun test` only. `src/testing/auth-stores.test.ts` runs it against forge's own D1 adapters.

## Registering a client in a workerd spec

`registerTestAuthClient` registers an app with the auth host, as `forge auth client add` does. Choose the secret yourself, since the app
Worker reads it before the client exists, then bind the returned `id` with `setVars`:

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
  slug: "books", name: "Books", access: { policy: "invite" }, secret: CLIENT_SECRET,
  redirectUris: [`${served.origin}/auth/callback`], postLogoutUris: [`${served.origin}/`],
});
await served.setVars({ books: { AUTH_CLIENT_ID: client.id } });
```

`await createPkcePair()`, on the same subpath, answers a fresh PKCE `verifier` and its `S256` `challenge`.

## Standing in for the auth host's back channel

`createFakeAuthBackChannel` is the auth host's back channel for an app in central mode, so a sign-in round trip runs without a second Worker:

```ts
import { createAuthRelying } from "@y-core/forge/auth/relying";
import { createFakeAuthBackChannel } from "@y-core/forge/testing";

const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, role: "editor" });
const relying = createAuthRelying<Env>({ ...kitOptions, binding: () => fake.binding, clientSecret: () => CLIENT_SECRET });
```

Change `fake.state` between requests, and set `fake.state.faults.resolve` to `"unavailable"` or `"hang"` to reach the app's error and timeout
paths. `fake.calls` records every call.

To hold a code to the right PKCE verifier, record the challenge the app sent `/authorize`: `fake.state.codeChallenges.set(code, challenge)`. To test
a deleted account, push its tombstone to `fake.state.tombstones`.

## Posting through CSRF protection

`issueTestCsrfToken` mints a token with the production minter from the hex key in the app's active `APP_KEY` slot, for the path you post to:

```ts
import { issueTestCsrfToken } from "@y-core/forge/testing";

const token = await issueTestCsrfToken("8550c394c93600988d55fda7027f24b3e0dc61e81530df3b9ba5c0e0f3012059", "/api/contact");
const res = await app.request("/api/contact", { method: "POST", body: new URLSearchParams({ _csrf: token, name: "Jane" }) }, TEST_ENV);
```

If the app's CSRF policy has a subject resolver, pass `{ subject }`. `readCsrfSubject(renderedToken)` reads it out of a rendered token.

## Signing an agent's request

`signWebBotAuth` signs a request with the base `verifyWebBotAuth` checks, so a test can reach `verified`. `WEB_BOT_AUTH_TEST_KEY` is the
RFC 9421 test key; answer its `publicJwk` from your lookup:

```ts
import { verifyWebBotAuth } from "@y-core/forge/security";
import { signWebBotAuth, WEB_BOT_AUTH_TEST_KEY } from "@y-core/forge/testing";

const created = Math.floor(Date.now() / 1000);
const request = await signWebBotAuth(new Request("https://app.example/"), {
  label: "sig1",
  key: WEB_BOT_AUTH_TEST_KEY,
  agent: "https://agent.example",
  created,
  expires: created + 60,
});
const labels = await verifyWebBotAuth(request, {
  lookupKey: ({ keyid }) => Promise.resolve(keyid === WEB_BOT_AUTH_TEST_KEY.keyid ? WEB_BOT_AUTH_TEST_KEY.publicJwk : undefined),
});
```

The label covers `@authority` and the Signature-Agent member, the least the verifier accepts. To reach a refusal, sign a window outside the
clock, or spread the key with another `keyid`.

## Answering an authenticator-app prompt

`deriveTotpCodes` from `@y-core/forge/testing/totp` returns the `current` and `previous` codes for an `otpauth://` URI. Sign-up asks for
one code. In a test that enrolls and then signs in again, enroll with `previous` and answer the sign-in with `current`, so both prompts pass without
waiting for the clock:

```ts
import { deriveTotpCodes } from "@y-core/forge/testing/totp";

const secret = await page.getByRole("button", { name: "Copy key" }).getAttribute("data-copy-value");
const totp = await deriveTotpCodes(`otpauth://totp/app?secret=${secret}`, Date.now());
await page.getByLabel("Enter the 6-digit code from the app").fill(totp.previous);
```

## Stepping up with a provisioned recovery code

`await deriveRecoveryCodes(TOTP_SECRET)` derives the recovery codes of an account `forge auth user add --tests --totp` wrote
([`src/tooling/auth/README.md`][auth-tooling-provision]). Each code redeems once per run, so give each spec its own index. A restart of
`forge cf dev --tests` clears the account ([`src/tooling/cf/README.md`][cf-run-locally]), so provision it again before the specs.

## Driving a passkey prompt in Chromium

`addVirtualAuthenticator(page)` from `@y-core/forge/testing/webauthn` attaches a virtual authenticator, and returns the CDP `session` and
`authenticatorId` for later `WebAuthn.*` calls. Pass `{ prf: true }` for the PRF extension. It runs in Chromium only, so keep a passkey spec
out of the cross-engine subset ([`TEST_RUNNERS.md`][tr-1g] §1g).

## Submitting through Turnstile in a remote browser

`serveTurnstileStandIn` serves a browser context a stand-in for Cloudflare's Turnstile script. Wait for its readiness marker before you press
submit:

```ts
import { expect, test } from "@playwright/test";
import { serveTurnstileStandIn, TURNSTILE_STAND_IN_RENDERED } from "@y-core/forge/testing/turnstile";

test("signs in", async ({ context, page }) => {
  await serveTurnstileStandIn(context);
  await page.goto("/auth/signin");
  await expect(page.locator(`[${TURNSTILE_STAND_IN_RENDERED}="rendered"]`)).toBeAttached();
});
```

It solves only a widget rendered with `challenge="submit"` ([`src/ui/core/README.md`][core-captcha]). Its default token passes only in an
armed build whose `TURNSTILE_SECRET_KEY` is `TURNSTILE_TEST_KEYS.secret.pass`; pass `token` when your Worker answers siteverify itself, with
`{nonce}` in it if that answer takes each token once.

## Asserting rendered markup

`render` turns a JSX element into the exact HTML string; assert it with one `toBe` ([`TEST_RUNNERS.md`][tr-3c] §3c), in a `.test.tsx` file:

```tsx
import { render } from "@y-core/forge/testing";

expect(await render(<p class="lead">Save & Exit</p>)).toBe('<p class="lead">Save &amp; Exit</p>');
```

## Asserting on one element of a page

A whole page is too long to `toBe`, so cut one element out and assert it whole ([`TESTING.md`][t-3a] §3a):

```ts
import { readAttribute, findElement } from "@y-core/forge/testing";

const html = await (await app.request("/account", { headers: { cookie } }, TEST_ENV)).text();
expect(findElement(html, "span", 'data-ref="account-email"')).toBe('<span data-ref="account-email">a&amp;b@example.com</span>');
expect(readAttribute(findElement(html, "form"), "action")).toBe("/auth/signout");
```

The selector is an attribute spelled as rendered. The same family holds `readInnerMarkup`, `readAttributes`, `readClasses`, `diffClasses`
and the plural `findTags`, `findElements` and `readAttributeValues`. A node spec imports them from `@y-core/forge/testing/markup`.

## Testing a zone allow-list

`matchesAllowExpression(buildAllowExpression(zone), "/admin/users/1")`, from `@y-core/forge/testing/zone`, answers whether the predicate admits
a path, so an app tests its `zone.allow` surface against forge's own output.

## Running a suite in the real Workers runtime

`serveWorker` starts a Worker under wrangler's `createTestHarness`, with `wrangler` as an optional peer. Run the suite under node, never under
`bun test` ([`TEST_RUNNERS.md`][tr-1f] §1f):

```ts
import { serveWorker } from "@y-core/forge/testing/harness";

const { harness, origin } = await serveWorker({ config: "./wrangler.jsonc", secrets: { APP_KEY_A: "…" } });
await harness.getWorker().applyD1Migrations("DB");
const res = await fetch(`${origin}/api/health`);
await harness.close();
```

Storage is empty at every start. A config that declares `env.test` is served from that block. `ServeWorkerOptions` documents each option; the common
ones:

- `dev: true` serves an armed build, as `forge cf dev` does, for a journey through a relaxation such as the Turnstile testing keys.
- `entry` serves a test-only Worker, and `compatibilityFlags` replaces the config's flag list.
- `with` serves companion Workers, as [Registering a client in a workerd spec](#registering-a-client-in-a-workerd-spec) does. Reach each by
  its served name through `harness.getWorker(name)` and `setVars({ [name]: vars })`, then read `getEnv()` again.
- `secrets` and `vars` bind over your committed `secrets.fixtures.ts` and the config's vars ([`src/config/README.md`][config-fixtures]).
- `protocol: "https"` serves a `Secure` cookie journey; reach the Worker through `served.fetchWorker(name, path, init)` and set
  `ignoreHTTPSErrors: true` on the Playwright project. `siteHost: "localhost"` suits a WebAuthn test.

To post a form to a served Worker, `@y-core/forge/testing/form` carries `issueTestCsrfToken`, `CSRF_HEADER_DEFAULT` and
`TURNSTILE_TEST_KEYS`. Mint the token under the fixture of the slot `APP_KEY_ACTIVE` names, such as `fixtures.APP_KEY_A`.

## Comparing text against a committed fixture

`matchTextSnapshot`, node-only, compares a string against a file and reports the differing lines. Assert on the report:

```ts
import { expect, test } from "bun:test";
import { matchTextSnapshot } from "@y-core/forge/testing/snapshot";

test("the declaration lays out where it did", async () => {
  const outcome = await matchTextSnapshot(actual, "tests/fixtures/declaration.txt", { ci: process.env.CI === "true" });
  expect(outcome.ok ? "" : outcome.error.report).toBe("");
});
```

A missing fixture is written unless `ci` is `true`, and `{ update: true }` rewrites one.

## Checking that every component is demonstrated

`coverageComponents`, from `@y-core/forge/testing/coverage`, lists every component forge's UI barrels export, keyed as `core/Button`
([`TEST_RUNNERS.md`][tr-7i] §7i). Compare your catalog against it:

```ts
import { coverageComponents } from "@y-core/forge/testing/coverage";

const missing = coverageComponents.filter((entry) => !demonstrated.has(entry.key)).map((entry) => entry.key);
expect(missing).toEqual([]);
```

## Typing node and bun in tests

A forge app compiles under `"types": []`, so `node:*`, `bun:test` and `bun:sqlite` take their declarations from types-only subpaths.
Every program references `./testing/bun`, and `tests/` references `./testing/node` once ([`CONFIG_BASELINE.md`][cb-1] §1):

```ts
// .types/forge.d.ts
/// <reference types="@y-core/forge/testing/bun" />
// tests/forge-node.d.ts
/// <reference types="@y-core/forge/testing/node" />
```

## Gotchas

- `app.request` takes a `RequestInit` and silently loses a `Request`'s body. Pass a `buildRequest` result to `createTestContext` or `app.fetch`.
- `createFakeD1` records a call at `bind`, so a statement you `prepare` and never bind is not on `calls`.
- A `SELECT` that `createFakeAuthD1` does not model answers no rows, which reads as "absent", not "failed". A write it does not model throws, and
  a store answers that as `unavailable`: count the write through `rowsWritten`, or run the test on `openBunD1`.
- A Worker under `serveWorker` carries `FORGE_HARNESS_GENERATION` in its env; allow it when comparing a whole `getEnv()` result.
- A workerd or Playwright spec imports only forge's `forge.node` subpaths, so a shared helper importing `@y-core/forge/testing` breaks it.
- A program that loads both `@y-core/forge/testing/node` and `@types/node` sees two conflicting `Buffer` types. Reference one of them.
- Under `tsconfig.app.json`, a `types` array resolves only `@y-core/forge/tooling/build-time`, because the base's `typeRoots` keep
  `@types/node` out. Load any other package with `/// <reference types="…" />` in a `.d.ts` file the program includes.

## See also

- [`TEST_RUNNERS.md`][tr-7] §7 — the rulings behind these fixtures
- [`src/auth/web/README.md`][web-testing] — testing an auth mount
- [`src/auth/relying/README.md`][relying-readme] — central mode, which `createFakeAuthBackChannel` stands behind

[auth-tooling-provision]: ../tooling/auth/README.md#provisioning-an-integration-run
[cb-1]: ../../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cf-run-locally]: ../tooling/cf/README.md#running-the-app-locally
[config-fixtures]: ../config/README.md#giving-tests-a-value-for-each-secret
[core-captcha]: ../ui/core/README.md#put-a-captcha-on-a-form
[db-host-config]: ../tooling/db/README.md#declaring-what-forge-reads
[bun-rows-read]: #running-queries-against-real-d1-in-tests
[gate-queries]: ../tooling/gate/README.md#gating-what-each-operations-queries-cost
[relying-readme]: ../auth/relying/README.md
[sl-3d]: ../../docs/STRUCTURED_LOGGING.md#3d-forges-own-records-follow-the-request-logger
[t-3a]: ../../warden/canon/libs/TESTING.md#3a-assert-the-escaped-form
[tr-1f]: ../../docs/TEST_RUNNERS.md#1f-the-workerd-set
[tr-1g]: ../../docs/TEST_RUNNERS.md#1g-the-cross-engine-subset
[tr-3c]: ../../docs/TEST_RUNNERS.md#3c-render-once-assert-once
[tr-7]: ../../docs/TEST_RUNNERS.md#7-testing-namespace-utilities-y-coreforgetesting
[tr-7b]: ../../docs/TEST_RUNNERS.md#7b-in-memory-fakes--each-refuses-what-the-platform-refuses
[tr-7f]: ../../docs/TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[tr-7i]: ../../docs/TEST_RUNNERS.md#7i-the-expected-coverage-set--y-coreforgetestingcoverage
[web-testing]: ../auth/web/README.md#testing-a-mount
