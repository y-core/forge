---
title: Routing and Middleware
description: "Declarative route maps, controllers, the page and action pipeline builders, middleware composition order, and the context namespace."
audience: consumer
defers:
  - docs/SECURITY_HARDENING.md
  - docs/FORGE_ERRORS.md
  - docs/INPUT_VALIDATION.md
---

# Routing and middleware

## 1. Router namespace exports

Routes register only through `app.map(routes, controller)`, and the router ships no imperative `app.get` or `app.post`, so every route is in the
map.

### 1a. Declarative route map pattern

A `routes.ts` maps each name to `{ method, pattern }` and binds no handler, so the URL surface and the behavior stay separately inspectable.

### 1b. Controller — mapping route names to actions

<!-- rule:forge-controller-actions-match-routes --> Binding by route name makes a missing action, a misspelled one, or one built for other params a
compile error.

A route's own guards, the checks that need the route matched, live in its controller action, since neither builder takes a `middleware` field. A
check that needs only the request sits on a guard group covering the route (§3f).

### 1c. Registering routes with `app.map`

Registration order does not decide coverage: the app builds its router at the first `fetch`, so `app.use` middleware wraps every matched route.

### 1d. No `head` verb export

`router` exports no `head` verb. `Forge.fetch` rewrites a `HEAD` into a derived `GET` and dispatch compares `route.method` strictly, so a
`head(...)` route could never match. A `HEAD` branch in a middleware stays correct, because the unit may run on a bare `createRouter`.

### 1e. The unmatched URL

One hook, `createApp({ notFound })`, answers every URL that matches no route, an asset miss included. `methodMismatch` defaults to `"notFound"`, so
a method mismatch answers as an unknown URL does. A `405` beside a `404` tells a prober which routes are real, and `Allow` names the method to forge
a body for. Choose `"advertise"` where the routes are no secret, as for most JSON APIs.

**An asset route answers the mismatches on the paths it covers.** It matches every method, so under the `"*"` that `assets: true` mounts,
`"advertise"` never gives a `405`. Mount the assets under a prefix with `applyAssets(app, "/static/*")` to keep it.

A tokenless mutation answers the CSRF `403` before routing on every path, so no `404` or `405` beside it maps the paths that exist. A path outside
the policy reaches the answers above unverified (§3e).

### 1f. Matcher resource budgets

Forge builds every matcher, so forge sets its budgets in `src/app/forge-app.ts`: a consumer cannot reach the matcher, and an unbounded default is a
budget nobody chose. An over-budget URL answers `500` and logs at `error`, though a client chose the URL. That is accepted because any URL
Cloudflare delivers stays inside the budget for an app of hundreds of routes.

<!-- rule:forge-router-matcher-error-import --> `router` re-exports `MatcherResourceError`, so an import survives a route-pattern upgrade.

## 2. Page and action route patterns

### 2a. Full-page routes with `definePage`

`definePage` treats only `GET` and `HEAD` as reads, and any other safe method runs neither `action` nor `loader`. The guards in front of a page
admit every safe method unchecked, so an action run on `OPTIONS` would bypass the origin and step-up checks. A `schema` puts `action` behind the
submission pipeline (§2d). A page with no `schema` runs no pipeline, so nothing validates its body unless the action does (§5b).

### 2b. Action-only routes with `defineAction`

The set of body fields the pipeline drops is derived, never declared: a field is dropped only because a guard consumed it on that request. Those are
Turnstile's `tokenField` and the CSRF field on `csrfFieldCtx` (§4a). A second declaration of a guard's field name would fail silently, in production
only. Deriving makes order load-bearing, and ordinary composition holds it (§3a, §3c). Where `csrfFieldCtx` is absent nothing is dropped, so a
strict schema refuses `_csrf` and points at the missing middleware.

### 2c. Health routes — `serveLiveness` and `createHealthCheck`

A health check is two routes: the public `serveLiveness` checks nothing, because on Workers nothing restarts an isolate on a failed probe. The deep
`createHealthCheck` serves monitors and smoke tests, which can authenticate. Its `access` is required, as `loadLogViewer`'s is: a deep check spends
binding calls and tells a stranger how fresh the backups are. An uptime monitor satisfies `createSharedSecretCheck`
([`NAMESPACES.md`](./NAMESPACES.md#5n-security--a-shared-secret-header-check-by-local-ruling) §5n). The result is held per `env` in the handler's
closure. `caches.default` is shared per data center and outlives a deploy, so a smoke test could read the previous version's verdict.

### 2d. The shared submission pipeline

There is one submission sequence, internal to `app`, and both builders are terminal steps over it. No path reaches `handle` or a page's `action`
around it, so validation before a side effect is structural. The steps are
[`INPUT_VALIDATION.md`](./INPUT_VALIDATION.md#1d-defineaction--the-schema-contract) §1d's. The builders share its options, so a route picks its
builder by what it answers with, a fragment or a page, never by the guards it needs. The recovery arm is not shared, so a page never renders a bare
fragment where its other failures render a page ([`FORGE_ERRORS.md`](./FORGE_ERRORS.md#5d-defineaction-and-definepage-error-recovery) §5d).

<!-- rule:forge-action-builder-steps --> The chain verifies the one CSRF policy before any handler (§3f). A builder that verified again would be a
second verify site, with a body parse and a `maxBytes` of its own.

### 2e. A page or action names its route

A page or action takes its route first, and an app takes both builders from `createHandlerFactory<AppEnv, AppConfig>()`. The route types `c.params`,
so `createController` refuses a handler on a route whose params differ. The `app` barrel exports no standalone builder. TypeScript infers no type
parameter of a call that states any, so a standalone builder's route would never be inferred.

## 3. Middleware composition and ordering

### 3a. Global vs route-level middleware

Route-level middleware runs after every matching `app.use` middleware completes. The global order is §3e's.

<!-- rule:forge-chain-hand-written-order --> Each stage reads what an earlier one set, such as the nonce, the request id or the session a CSRF token
binds to.

The route is resolved before the first `app.use` middleware runs. `context.url` is read-only once forge has the request, and a rewrite answers
`500`. A rewrite would re-match after the guards chose, so a prefix strip belongs in the Worker's `fetch` export
([`src/app/README.md`](../src/app/README.md#serving-the-app-under-a-subpath)).

### 3c. Route middleware array ordering

A controller action's `middleware` array runs left to right and holds only the checks that need the route matched (§3f). An origin check, an
address-keyed rate limit and CSRF verification belong to a covering guard group.

### 3d. Security middleware placement

<!-- rule:forge-security-headers-first --> `createSecurityHeaders` sets the per-request nonce, and `getNonce` reads `""` before it runs. Only
request identity precedes it ([`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2a-the-global-chain-order) §2a).

Middleware adds response headers through the pending-header channel, which the outermost header pass flushes once.

### 3e. `applyMiddlewareChain` canonical chain builder

`applyMiddlewareChain` encodes the global order once, and every other page defers here:

```text
before[] → createRequestIdMiddleware() → createSecurityHeaders(securityHeaders) → createRequestLogger(logging)
  → the maintenance gate (maintenance) → validateBindings(bindings) → upgrade origin (a WebSocket upgrade only)
  → every matching group's shape[] → origin → rateLimit
  → session → csrf mint (the policy's paths, outside its exclude) → globals[]
  → csrf verify (in the first matching group with an origin check, a rate limit or guards) → every matching group's guards[]
  → [Forge] csrf verify of anything still armed
```

A request refused on its headers or address costs no session or identity lookup
([`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route) §2c). The maintenance gate precedes `validateBindings`, so a
closed route reads no store that an upgrade may have broken.

<!-- rule:forge-action-validation-order --> After the router's final verify come the route's `middleware`, then a submission's `rateLimit`,
Turnstile and schema. Which limit goes on a group and which on the route is
[`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit) §4e's.

Each concern has one declaration site. Every refusal but the session's goes through one hook, and each status, reason and log field is
[`FORGE_ERRORS.md`](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e's.

| Concern | Declared on | Owner |
| --- | --- | --- |
| Session | `session`, the root's or one contribution's | §3h |
| CSRF | the root's `csrf`; `false` opts out | §3f |
| Origin, upgrade origin | a group's `origin`; the root's `upgradeOrigin` | [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when) §3e |
| Rate limit by address | a group's `rateLimit` | [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit) §4e |
| Rate limit by user or param | the builders' `rateLimit`, or route `middleware` | [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit) §4e |
| Visitor lookup | `resolveAuth` in `globals`, or in `guards[]` or `middleware` where only some routes need it | [`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1 |
| Administrator, authentication | `requireAdmin`, `requireAuth` in `guards[]` or `middleware` | [`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1 |

`validateBindings` sits after `createSecurityHeaders`, not first. A binding refusal throws, and a throw ahead of the header factory strips the error
page of `Strict-Transport-Security`, `X-Request-Id` and the other headers it would set.

A guard group registers its chain once for all its `paths`, because per-path registration would spend a budget twice on overlapping patterns. Every
`exclude` compiles into an `app.use` matcher, so the route audit
([`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2b-guards-are-declared-never-inline) §2b) reads a skipped subtree off the declaration. A
group's `origin` and `rateLimit` are policy data, not middleware, so spreading `group.guards` alone drops both.

### 3f. One CSRF policy per app, verified once

**An app has one CSRF policy, supplied by the chain and minted after the session. It is armed on a mutation and verified exactly once: at the first
verify stage after the origin check and rate limit, or at the router's final stage. There is no inline verifier.**

Each verify stage clears the armed slot before it checks, so "exactly once" holds wherever the stages sit. Every group with an origin check, a rate
limit or `guards[]` can then verify, keeping [`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route) §2c's order of
origin and rate limit before CSRF. A chain with no `csrf` option refuses every mutation, and `csrf: false` is the only opt-out, so a forgotten
policy fails closed. A policy that would check no path throws at registration, so a computed list that comes back empty never drops the check
silently.

A route with checks of its own splits them at the verify. A covering guard group holds what exists before routing: `origin` and an address-keyed
`rateLimit`. The route holds the identity and membership checks, then any limit keyed by identity or param, so CSRF runs before their store reads.

One policy, verified once, has two costs. An app has one `maxBytes`, so raising it for one route lets a tokenless request to any covered path read
that much before its `403` ([`INPUT_VALIDATION.md`](./INPUT_VALIDATION.md#2c-parseformdata--body-read-with-size-limit) §2c). An origin check or rate
limit added with `app.use` after the chain precedes the verify only on a path no chain group matches.

**The verify follows `globals`, so a CSRF refusal can render the signed-in visitor.** `globals` looks the visitor up and `guards[]` refuses
([`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route) §2c), so no identity check runs ahead of the token.

### 3g. A slice exports its contribution as data

**A slice exports what it contributes as a plain value. The app root passes the list to each factory, which throws on a duplicate key and returns a
frozen result.** The factories are `applyMiddlewareChain`'s `contributions`, `createHealthChecks`, `createContributionSlots` and `createPrimaryNav`.

The composition is one array the root writes, not an import order. A module-scope `contribute()` would be the mutable module state
[`WORKERS_PLATFORM.md`](../warden/canon/apps/WORKERS_PLATFORM.md#1b-safe-and-unsafe-module-scope) §1b refuses. Identity is a key the code chooses,
never a label, so rewording a label never splits a merged menu.

### 3h. The session is a typed chain slot

**The chain's `session` slot takes only a `SessionMiddleware`, and the chain checks that a session is on the context after it runs. The CSRF policy
binds to it with `subject: "session"`. The app root owns the policy, and nothing else is derived from the session.** "Session" means the visitor's
`Session` on `sessionCtx`. The auth session is the D1 row its token names, and it is not the slot.

<!-- rule:forge-form-no-session-import --> `app` imports `session` for the slot check, so `app` resolves `subject: "session"`
([`SOURCE_OF_TRUTH.md`](./SOURCE_OF_TRUTH.md#3b-the-namespace-graph-rows) §3b). The check names a miswired slot on the first request, not later as a
CSRF `unbound-subject` refusal far from the cause.

The policy is never a contribution's, so a slice never inherits one from another slice. `subject` stays required, with the choices
[`INPUT_VALIDATION.md`](./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes) §3a gives. Auth's session rules follow from the slot, and
[`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1 holds them. The session, CSRF, auth and app key rings rotate independently, and the
slot derives none from another. Cookie primitives live in `http`, which owns headers. `createSignedCookie` stays in `session`, because it needs
`crypto/keyring`.

## 4. `context` is a public subpath

`@y-core/forge/context` is public, because consumers need its `Middleware` and `AppContext` types and `createContextVar`.

### 4a. `createContextVar` typed accessor

Consumer code reads a namespace's published accessor, never an ad hoc slot (§5d). The mint stage sets `csrfFieldCtx` on every request the policy
covers that no earlier stage refused (§3e).

<!-- rule:forge-csrf-context-get-optional --> Its absence is the honest answer that no CSRF guard ran, which §2b depends on.

## 5. Loader, action and view lifecycle

### 5a. Loader — `definePage` GET data source

<!-- rule:forge-loader-no-header-mutation --> Page headers belong in `headers` and `cache`, and security headers in middleware, so each header is
set in one place.

### 5b. Action — the mutation terminal step

Validation before a side effect is [`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#3a-the-boundary-rule) §3a's rule. A `schema` makes it
structural (§2d), and without one it is the action's duty.

### 5c. View — `definePage` render function

<!-- rule:forge-view-no-io --> The loader is the one place a page reads, so a view is a function of the state it is handed.

### 5d. The `AppContext` surface

<!-- rule:forge-context-typed-accessor --> A raw string key has no type and no owner, and an accessor gives a slot both. Inside a builder hook
`c.params` is typed from the named route (§2e), and elsewhere it is a plain record.

## 6. The page shell

**Every page forge mounts renders into one shell the app registers, resolved per request.** Like `Config`, a shell is one app-wide decision needed
per request, and no part of a page's contract. `src/app/shell.tsx` owns the `PageShell` type.

### 6a. Registering a shell

`setShell` is the single writer of the shell slot, which `createApp({ shell })` also fills. The shell is a closure that keeps the app's context and
layout inside it, so forge sees only `JSXNode` in and out. `createPageShell` loads each `script` as a module in `<head>`. A `<script src>` in a body
that a boosted navigation swaps in breaks that navigation under Trusted Types
([`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy) §2g).

### 6b. A mountable takes no Chrome options

**A mountable that renders a full document takes no `layout`, `context` or `document` option.** It calls `renderShell(c, content, slot)`, so no
mountable threads a consumer's `Ctx` type through its signatures. `slot.mount` is an open string, because a closed union would make each new forge
mountable a breaking change for every shell.

### 6c. Fragments never reach the shell

A fragment is swapped into a document that already exists, so it is never wrapped. `renderShell` is the only path that writes `<html>`.

### 6d. The meta descriptor

**A slot carries a typed `PageMeta`, not a tag array merged by key.** Forge has two levels, the site base and one page, so a field settles what a
key merge leaves open. Every page forge mounts is `noindex`, because a sign-in, account or admin page and a log viewer each reveal who a
deployment's users are. Forge derives neither `canonical` nor `og.image`. Behind a proxy `c.url` is not the public URL, and only the shell's closure
knows the site's origin.

## 7. The site surface derived from routes

`site` turns a route map into `robots.txt`, `sitemap.xml` and an edge allow-list ([`src/site/README.md`](../src/site/README.md)).

### 7a. The served surface is derived

**What a crawler indexes, what a sitemap lists and what the edge admits derive from the route map.** A second list would drift from the map. `pages`
is a plain `string[]`, so `site` stays a leaf. Every function in `site` is a pure transform with no `fs` and no `fetch`, so it serves a build step,
a Worker route and a CLI alike.

### 7b. The edge allow-list and its deploy order

An allow-list fails toward real routes: a path the edge does not know answers `403` to a genuine user. Allowing a path that does not exist yet is
harmless, so the zone is synced first, then the code is pushed, then deployed. `/cdn-cgi/` and `/.well-known/` are always admitted. Neither is in a
route table, and Turnstile's challenge platform is served from `/cdn-cgi/`.

### 7c. The apex is stated once

`zone.apex` defaults to the origin's hostname, because a host stated twice drifts. A redirect consolidates a zone onto its apex, so each source is a
subdomain of it. The allow-list's apex clause is defense in depth, since the redirect phase answers `www` before the firewall phase runs.
