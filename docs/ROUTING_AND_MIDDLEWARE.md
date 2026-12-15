---
title: Routing and Middleware
description: "Declarative route maps, controllers, the page and action pipeline builders, middleware composition order, and the context namespace."
audience: consumer
---

# Routing and middleware

> Owns forge's declarative route configuration, the `definePage` / `defineAction` builders, middleware ordering, how a slice's contributions reach
> the app root, the `context` namespace's typed accessors, and the crawler files and edge rules the `site` namespace derives from the routes (§7).
>
> Reader: a developer who declares routes, builds a page or an action, orders an app's middleware, or derives a site's edge rules from its routes.
>
> Defers to: [`SECURITY_HARDENING.md`][sh] for what the security middleware does; [`FORGE_ERRORS.md`][fe-2] §2 and §5d for response helpers and
> handler error recovery; [`INPUT_VALIDATION.md`][iv-1d] §1d for the submission pipeline's validation steps.

---

## 0. Quick Reference

- §1 Router namespace exports: what `router` ships and how routes register
- §1a Declarative route map pattern: one `routes.ts`, name → method + pattern
- §1b Controller — mapping route names to actions: where a route's own guards live
- §1c Registering Routes with app.map: ordering against global middleware
- §1d No `head` verb export: why a HEAD route could never match
- §1e The unmatched URL: one `notFound` hook, and the `methodMismatch` choice between hiding a route and advertising it
- §1f Matcher resource budgets: the limits forge sets for every matcher, and where each failure lands
- §2 Page and action route patterns: the handler factories
- §2a Full-Page Routes with definePage: loader, view, the render state, and the optional schema
- §2b Action-Only Routes with defineAction: the handle terminal step and the derive-only drop rule
- §2c Health routes — serveLiveness and createHealthCheck: the public liveness route, the deep route's required access, and its 30-second hold
- §2d The shared submission pipeline: one sequence, two terminal steps, and where the builders diverge
- §2e A page or action names its route: the handler factory's route argument, and why the builders come only from the factory
- §3 Middleware composition and ordering: global versus route-level
- §3a Global vs route-level middleware: `app.use` scoping, registration order, and a read-only `context.url`
- §3b Middleware handler type: the contract every middleware obeys
- §3c Route middleware array ordering: only the checks that need the route matched
- §3d Security middleware placement: why the nonce provider goes first
- §3e applyMiddlewareChain Canonical Chain Builder: the encoded order, and the guard policy at a glance
- §3f One CSRF policy per app, verified once: the ruling, what holds the single check, and the alternatives rejected
- §3g A slice exports its contribution as data: the list the app root passes each factory, keys not labels, and the alternatives rejected
- §3h The session is a typed chain slot: the asserted slot, `subject: "session"`, the root-owned CSRF policy, auth sessions, cookies
- §4 `context` is a public subpath: the public typed-accessor surface
- §4a createContextVar Typed Accessor: building a namespace's own accessor, and the published ones
- §5 Loader, action and view lifecycle: loader, action, and view shapes
- §5a Loader — definePage GET Data Source: data or a short-circuit Response
- §5b Action — the mutation terminal step: both builders' shapes and the validate-before-side-effect rule
- §5c View — definePage Render Function: no I/O in a view
- §5d The AppContext Surface: what a handler reads from `c`
- §6 The page shell: one registered document shell, and why a mountable takes no chrome options
- §6a Registering a shell: `createApp({ shell })`, `createPageShell`, and the bare floor
- §6b A mountable takes no Chrome options: the ruling, and the generics it removes
- §6c Fragments never reach the shell: the rule `renderShell` makes structural
- §6d The meta descriptor: a typed shape rather than a merged tag array, and what renders it
- §7 The site surface derived from routes: what `site` decides about crawler files and the edge allow-list
- §7a The served surface is derived: from the router, as pure transforms, and what the sitemap leaves out
- §7b The edge allow-list and its deploy order: why it fails toward real routes, the order that avoids that, and what it always admits
- §7c The apex is stated once: where the host comes from, and what a redirect may name

---

## 1. Router namespace exports

The export list and every signature belong to `src/router/mod.ts` and `src/router/README.md`.

**Routes register only through `app.map(routes, controller)` on the app object.** There is no `applyRoutes`, `prefix`, `index` or `layout` export,
and **no imperative `app.get(...)` / `app.post(...)`**.

### 1a. Declarative route map pattern

**Routes are declared in one `routes.ts` as a name → `{ method, pattern }` map, and the map carries no handlers.** Each name becomes an addressable
`Route` with a typed `.href()`. Handlers bind separately (§1b), so the URL surface and the behavior stay independently inspectable.

### 1b. Controller — mapping route names to actions

<!-- rule:forge-controller-actions-match-routes --> `createController(routes, { actions })` binds each route name to an action; an action's own
middleware runs only for that route. **A route's own guards — the checks that need the route matched — live in the action object**; checks needing
only the request sit on a chain guard group covering the route, split per §3f. A controller-level `middleware` array applies to all its actions.

### 1c. Registering routes with `app.map`

**`app.use` middleware wraps every matched route, whichever of `app.use` and `app.map` is called first** (§3): the app builds its router once, at
the first `fetch`, and an `app.use` after that throws. **The HTTP method comes from the map entry — no method is inferred from the handler.**

### 1d. No `head` verb export

**`router` exports no `head` verb.** `Forge.fetch` rewrites a `HEAD` request into a derived `GET` before dispatch. `dispatchMatches` compares
`route.method` strictly, so Forge can never reach a route declared `head(...)`. **A `HEAD` branch inside a middleware or a unit is
still correct**: it encodes HTTP method semantics, and the unit may be composed onto a bare `createRouter`, where no rewrite happens.

### 1e. The unmatched URL

**One hook answers a URL that matches no route: `createApp({ notFound })`**, given the resolved app config as its second argument. It is the
router's `defaultHandler`. The asset catch-all renders it on a miss: an `ASSETS` `404`, an absent binding, or a non-`GET`/`HEAD` method.
Configuring `assets` therefore changes the code path to the hook, never what a client sees. **If the hook is omitted, forge answers a hardened
plain-text `404 Not Found`** with `nosniff`, `default-src 'none'` and `no-referrer`, and **never echoes the request path**, which fetch-router's own
default does.

**A matched URL with no route for the method reaches the same hook by default; `createApp({ methodMismatch })` decides.** Forge's innermost
middleware replaces fetch-router's `405` — a body echoing the method, `Allow` naming every method registered at the URL — because disclosure is the
app's decision:

| `methodMismatch` | A method mismatch answers | What a prober learns |
| --- | --- | --- |
| `"notFound"` (default) | whatever the `notFound` hook renders, or forge's hardened `404` | nothing — identical to a URL matching no pattern |
| `"advertise"` | hardened plain-text `405` with `Allow` | the URL exists, and which methods it serves |

**The default closes an enumeration oracle.** Under `"advertise"`, `GET /internal/webhook` answering `405` beside `GET /internal/no-such-hook`
answering `404` tells an unauthenticated caller which route is real. `Allow` then names the method to forge a body for. **Choose `"advertise"` where
the routes are not a secret**, as for most JSON APIs: RFC 9110, section 15.5.6 asks for it, and clients and proxies expect it. Either way the
disclosure stops at the guard line: an `app.use` guard that answers without calling `next()` means no `405` is built.

**Under `"advertise"` only the mismatch `405` is rebuilt, hardened rather than forwarded**: the `404`'s baseline headers, the fixed body
`Method Not Allowed` that **never echoes the method**, and `Allow` as the router computed it, `HEAD` included wherever `GET` is. A `405` a handler
or `notFound` hook returns is untouched, and the rebuild runs inside the router chain, so global middleware headers land on it as on a `404`. **An
`ANY` catch-all is its limit:** with `assets` configured it matches the mismatched method first and renders `notFound` — a route matching every
method has answered.

**A mutation without a valid token answers the CSRF `403` before routing, on real and unreal paths alike.** The router's final verify runs ahead of
the mismatch answer and `defaultHandler`, so under the default `paths: ["*"]` and in either mode a tokenless `POST` answers the same `403 Forbidden`
whether its path has no route, serves only `GET`, or is mounted only in development. A `404` or `405` beside a `403` would tell a prober which
paths exist. **`methodMismatch` decides only a safe-method mismatch and a mutation carrying a valid token**; a path outside the policy's `paths`, or
inside its `exclude`, reaches the answers above unverified (§3e).

A no-match flows through the pending-header flush and both error-boundary depths as a matched route does ([`FORGE_ERRORS.md`][fe-5b] §5b).

### 1f. Matcher resource budgets

**Forge builds every matcher, so forge sets the budget.** The route matcher and each `app.use` guard matcher share one `limits` — a per-pattern
ceiling, a whole-matcher ceiling and a per-match work budget — whose values `src/app/forge-app.ts` owns. They are tighter than route-pattern's
defaults, because a consumer cannot reach the matcher to set them and an unbounded default is a budget nobody chose.

**The two failures land in different places.** A pattern over the per-pattern ceiling throws `MatcherResourceError` at registration; a URL that
exhausts the work budget throws during matching, and the error boundary answers `500` ([`FORGE_ERRORS.md`][fe-5b] §5b).

<!-- rule:forge-router-matcher-error-import --> `router` re-exports `MatcherResourceError` and `MatcherResourceErrorDetails`, so an import survives
a route-pattern upgrade.

**Raise the work budget only for a measured match**: 500 routes against a 32 KB URL, twice what Cloudflare delivers, cost about half of it.

**The budget's `500` is logged at `error` level, and a client chooses the URL.** That is accepted because the calibration above keeps a URL
Cloudflare delivers under the budget for an app of hundreds of routes, so the record marks an app that outgrew its budget rather than a request a
client can repeat at will. An app served off Cloudflare's edge, or one with thousands of routes, loses that ceiling: there, each over-budget URL
a client sends is one `error` record, written before `onError` runs.

---

## 2. Page and action route patterns

A route's handler comes from `@y-core/forge/app` — `definePage` and `defineAction` from the app's `createHandlerFactory` (§2e), or `serveLiveness`
and `createHealthCheck` — or is any plain `(c: AppContext<Bindings>) => Response`.

### 2a. Full-page routes with `definePage`

`definePage` runs the optional `action` on an unsafe request, then the optional `loader`, then renders `view`; `PageDefinition`
(`src/app/types.ts`) holds the options. Both return values reach the view through render state, and either may instead return a `Response` to
short-circuit. **The view returns a `Response`, not a bare JSX element**, and **`definePage` accepts no `middleware` field** (§1b).

**`action` is skipped on a `GET`**, leaving `state.actionData` undefined and `state.method` `"GET"`; a `HEAD` arrives as that `GET`. **Any other
safe method — `OPTIONS`, `TRACE` — runs neither `action` nor `loader`.** On a page mapped to one method, the router never dispatches it to the
page, so it gets the app's method-mismatch answer (§1e): the `404` by default, a `405` under `"advertise"`. On a page mapped to `ANY`, the page
answers its own `405` with `Allow`, in either mode. Each `405` is plain text with the baseline hardening headers, the `404` is the app's `notFound`
answer, and none carries the page's `cache` or `headers`. The guards in front of a page admit
every safe method unchecked: `createOriginProtection` and `requireFreshStepUp` read the shared set in `http/method`. The CSRF policy, deliberately
stricter, exempts only `GET` and `HEAD`. A page treating `OPTIONS` as a mutation would therefore run its action past the origin and step-up checks.

**Declaring a `schema` puts `action` behind the shared submission pipeline (§2d), with no way around it.** Only a passing body reaches `action`, as
its **third** argument — `(c, config, data)`, matching `view(c, config, state)`. A refused body becomes a `422` fragment carrying the page's `cache`
and `headers`, with `action`, `loader` and `view` unrun. A `schema` without an `action` is refused at registration, naming the page, rather
than guarding nothing. **A page with no `schema` runs no pipeline**: `action` gets the unparsed context and `data` is `undefined`, so nothing
validates the body unless the action does ([`BOUNDARIES.md`][b-3a] §3a).

**`cache` is a default; `headers` is an override.** `cache` is set only on a response with no `cache-control` of its own, so a redirect, or a
refusal that answered `no-store`, keeps what it stated and is never made publicly cacheable by the page's policy. `headers` is applied last and
wins, the escape hatch for a route that does want to overwrite.

### 2b. Action-only routes with `defineAction`

`defineAction(route, def)` is the shared pipeline (§2d) ending in `handle`, so **`handle` is unreachable except through a passing `v.safeParse`**.
`ActionDefinition` (`src/app/types.ts`) owns the options, and [`INPUT_VALIDATION.md`][iv-1d] §1d the schema contract and failure statuses. **There
is no `middleware` field**: a route's guards go in a covering guard group or the controller action (§1b), and the pipeline's body-content guards on
`def`.

**The dropped-field set is derived, never declared.** The pipeline drops a body field only because something on that request consumed it: the
`turnstile` option supplies its `tokenField`, and the CSRF policy publishes its token field on `csrfFieldCtx` (§4a). No option names a field to
drop, and a schema-bearing page derives the names the same way; a second declaration of a guard's name is an unenforced invariant that fails
silently, only in production — the form stops submitting under a status that reads as success. **Deriving makes ordering load-bearing**: the guard
shall run before the handler. The controller action's array is ordered (§3c) and every `app.use` registration, the CSRF mint stage included,
completes before the handler (§3a), so ordinary composition holds it; a hand-built chain that defers the guard does not.

**Absent `csrfFieldCtx` means the CSRF policy did not cover the request, so nothing is dropped.** A `_csrf` field there is an ordinary undeclared
field, which a strict schema refuses, pointing at the missing middleware instead of absorbing its absence. Rejected: **a permissive default** that
always drops the default field name makes an unguarded route look guarded and still breaks a route that renamed the field; **a blanket `403`** on
the variable's absence refuses routes that legitimately run no CSRF guard, and claims a token was checked and rejected when none was.

### 2c. Health routes — `serveLiveness` and `createHealthCheck`

**A health check is two routes, each a bare handler with no route middleware.** `serveLiveness` answers a constant `200` and runs no check,
so the public route costs nothing and reveals nothing. `createHealthCheck` runs the deep checks behind a required `access`, and a request it
refuses gets `403` before any check runs. Their TSDoc holds the responses they answer.

**On Workers nothing acts on a health check**: no orchestrator restarts an isolate or drains a location on a failed probe. The deep checks
serve external monitoring and post-deploy smoke tests, which can authenticate, and nothing needs the public route to check anything.

**`access` is typed as `loadLogViewer`'s is, for the same reason**: a deep check spends D1, KV or R2 calls and tells a stranger how fresh the
backups are. Leaving it out fails to type-check and throws when the handler is built, and `"allow-unauthenticated"` is the explicit opt-out.
`createSharedSecretCheck` from `security` is the access an uptime monitor can satisfy ([`NAMESPACES.md`][n-5n] §5n).

**The deep result is held for 30 seconds per `env`, in the handler's closure.** Requests racing on a cold entry share one run, and the first
request after the window starts the next. `access` runs on every request before the hold is read, so a held result never answers a request
it refuses. A failing result is held as long as a passing one, since nothing acts on it before a monitor's next poll. **A run whose request
ended first is dropped, not held:** workerd settles a promise only in the request that created it, so a later request that finds the run
rejected drops it and runs the checks itself, rather than answering `500` for the rest of the window.

Rejected: **`caches.default`**, whose entry is shared per data center by URL and outlives a deploy, so a post-deploy smoke test could read
the previous version's verdict. **HMAC request signing**, which a monitor could only satisfy by running code, where a static header is what
any uptime monitor can send.

### 2d. The shared submission pipeline

**There is one submission sequence, and both builders are terminal steps over it** — `handle` for `defineAction`, `action` for `definePage`. Its
steps are [`INPUT_VALIDATION.md`][iv-1d] §1d's. This section owns two facts: neither builder has a copy, and no path to either goes around it.
Those two facts make validate-before-side-effect structural (§5b). **The sequence is internal to `app`, not exported**; declaring a `schema`
composes it.

**Its options are shared too.** `PageDefinition` inherits the `PIPELINE_ONLY_KEYS` options from the projection of `ActionDefinition` the pipeline
consumes, so the builders cannot drift, and a route picks its builder by what it answers with — a fragment or a page — never by the guards it needs.
**`schema` is the one member a page states for itself**, being optional there.

<!-- rule:forge-action-builder-steps --> **CSRF is the one guard the builders do not run.** The app's one policy is verified once, by the chain,
before any route handler (§3f), so a builder that verified again would be a second verify site with a body parse and a `maxBytes` of its own,
the shape §3f rejects. The sequence only reads what the policy published on `csrfFieldCtx`, to drop the token field (§2b).

**A pipeline option without a `schema` is refused, by `PageDefinition`'s type and by a throw at registration**, because it would configure
nothing — a bot guard that never ran. Both read one key list, `PIPELINE_ONLY_KEYS` in `pipeline.ts`, so a new option is refused by both.

**The recovery arm is not shared: a throw from inside the sequence lands on the builder's own, deliberately.** The sequence answers what it can — a
refused body, a tripped guard, an oversized body — and lets a throw escape to the builders' ratified recovery: a `defineAction` throw becomes a
logged `500` fragment, a `definePage` throw reaches `onError` or re-throws to the router boundary ([`FORGE_ERRORS.md`][fe-5d] §5d). A shared answer
would have a page render a bare fragment where its every other failure renders a page. **A page's refusal also carries the page's headers, and an
action's does not**: it goes through the view's header pass, so `cache` and `headers` apply — above all `no-store`, without which a `422` would be
the one response on the route a cache could keep.

**A page's `query` is parsed ahead of the sequence, on every method, and is not part of it.** Its reader, its `400` and `onQueryError`
are [`INPUT_VALIDATION.md`][iv-1d] §1d's. The loader receives the output as its **third** argument, `(c, config, query)`, and a refused query goes
through the page's header pass with nothing after it run. `onQueryError` refuses a different input from `onValidationError`, so `PIPELINE_ONLY_KEYS`
does not list it. `defineAction` takes no `query`.

### 2e. A page or action names its route

**A page or action names its route as its first argument, and an app takes `definePage` and `defineAction` from `createHandlerFactory`.** The app
binds its bindings and config types once, with `createHandlerFactory<AppEnv, AppConfig>()` from `@y-core/forge/app`. `c.params` is typed from the
named route's pattern (§5d) and the handler's type carries those params, so `createController` refuses it on a route whose params differ — the shape
fetch-router's own `createAction(route, action)` already has.

**That is also why the `app` barrel exports no standalone `definePage` or `defineAction`.** A standalone builder is called with explicit type
arguments, as in `definePage<AppEnv, AppConfig, Data>`, and TypeScript infers no type parameter of a call that states any explicitly, so its route
argument would never be inferred; the factory gives the explicit arguments a call of their own. Also rejected:

- **An optional `route` field in the definition** keeps a second way to define a handler, and fails the same inference once a type argument is
  stated.
- **No route at all** leaves `c.params` loose: apps write `c.params.x ?? ""`, and a param renamed in `routes.ts` still compiles in every handler.

**A handler mapped to several routes takes a route whose params are identical on all of them**, and one built on a route with no params fits any of
them. A helper shared across routes whose params differ types its context on the params they share
([`src/router/README.md`][router-readme] teaches the typing).

---

## 3. Middleware composition and ordering

### 3a. Global vs route-level middleware

Global middleware registers with `app.use(path, ...middleware)` and runs for every request whose URL matches `path` — `"*"` for all, `"/api/*"` for
a subtree, and a path with no `*` for that path alone, so `"/"` guards the root and nothing under it. Route-level middleware is declared in a
controller action and runs only for that route, **after every matching `app.use` middleware has completed.** The global order is stated once, in
§3e; `applyMiddlewareChain` produces it, and a hand-written chain shall reproduce it.

**The route is resolved before the first `app.use` middleware runs**, so global middleware reads `matchedRoutePattern` before `next()`. It is unset
when no route matches the URL and method. An `app.use` method override runs after resolution, so the pattern reflects the request's original method.

**`context.url` is read-only once forge has the request.** If a middleware changes its `href` in place, the fragment included, or assigns it a new
`URL`, forge runs no further `app.use` middleware, route middleware or handler: it throws an error naming both paths, and the error boundary
answers `500`. A handler's rewrite is refused only when the handler then returns a `405`. That request answers `500`, never `405` or `404`, under
either `methodMismatch` mode: the method-mismatch answer (§1e) refuses the rewrite before it re-matches the URL, and the error boundary logs it. A
prefix strip or a subpath mount therefore belongs in the Worker's `fetch` export ([`src/app/README.md`][app-subpath]).

### 3b. Middleware handler type

**A middleware either calls `next()` to continue or returns a `Response` to short-circuit.** fetch-router throws on a middleware that does neither,
and the error boundary answers `500` ([`FORGE_ERRORS.md`][fe-5b] §5b).

### 3c. Route middleware array ordering

An action's `middleware` array **runs left to right** before the handler. **It holds only the checks that need the route matched, in §3f's order**;
an origin check, an address-keyed rate limit and CSRF verification belong to a covering guard group, where they run before the verify.

### 3d. Security middleware placement

<!-- rule:forge-security-headers-first --> `createSecurityHeaders` sets the per-request CSP nonce, and `getNonce` reads `""` before it has run. Only
request identity (`createRequestIdMiddleware`) precedes it; `createRequestLogger` follows it (apps `BOUNDARIES.md` §2a).

**Middleware adds response headers through the pending-header channel** (or by returning a `Response`), never by mutating an already-sent response.
The app's outermost header pass flushes them once.

### 3e. `applyMiddlewareChain` canonical chain builder

`applyMiddlewareChain(app, options)` is the primary way to register the global chain. **It encodes the canonical order once, and this is the
normative statement of that order; every other page defers here**:

    before[] → createRequestIdMiddleware() → createSecurityHeaders(securityHeaders) → createRequestLogger(logging)
      → validateBindings(bindings) → upgrade origin (a WebSocket upgrade only) → session
      → csrf mint (the policy's paths, outside its exclude) → globals[]
      → every matching group's shape[] → origin → rateLimit
      → csrf verify (in the first matching group with an origin check, a rate limit or guards) → every matching group's guards[]
      → [Forge] csrf verify of anything still armed

**The guard policy at a glance** — where each concern is declared, what holds when nothing more is said, and how it refuses:

| Concern | Declared on | Default | Refusal | Log line |
| --- | --- | --- | --- | --- |
| Session | `session`, the root's or one contribution's | no slot | throws: `500` | `Unhandled error` |
| CSRF | the root's `csrf` alone; `false` opts out | omitted: every mutation refused; a policy: `paths: ["*"]`; all but `GET`, `HEAD`, a CORS preflight; 24 h token | `403`; `413`/`400` for the body | `security.csrf.refused` |
| Origin | a group's `origin` | off; safe methods pass; no signal refused | `403` | `security.origin.refused` |
| Upgrade origin | the root's `upgradeOrigin` | on: a WebSocket upgrade from the request's own origin only | `403` | `security.origin.refused` |
| Rate limit, by address | a group's `rateLimit` | off; every method; by client IP | `429`, `Retry-After`; `503` | `security.rate-limit.refused` |
| Rate limit, by user or param | the builders' `rateLimit` (§2d) | off; every method | `429`, `Retry-After`; `503` | `security.rate-limit.refused` |
| Administrator | `requireAdmin` in `guards[]` or `middleware` | off | `403` | `security.admin.refused` |
| Authentication outage | `resolveAuth`, `requireAuth` and the enrollment guards, in `guards[]` or `middleware` | on | `503`; JSON for a `json` medium | `security.auth.refused`; none for a `json` medium |

- **Each rule has one owner.** The session is §3h's and CSRF §3f's. Origin is [`SECURITY_HARDENING.md`][sh-3e] §3e's, and a rate limit — by
  `binding:` name, one or an array, `methods` — is [`SECURITY_HARDENING.md`][sh-4e] §4e's. The statuses, reasons and log fields
  are [`FORGE_ERRORS.md`][fe-3e] §3e's, and a missing session is that document's error boundary ([`FORGE_ERRORS.md`][fe-5b] §5b).
- **Every refusal but the session's goes through one hook**, resolved from the guard's own outward to its group's, the chain's and forge's plain
  text ([`FORGE_ERRORS.md`][fe-3e] §3e).
- **What throws at registration:** a contribution carrying `csrf`; a second session; `subject: "session"` with no session slot; a slot whose cookie
  `maxAge` is unset or shorter than a contribution's `sessionMaxAgeAtLeastMs`; a contribution's or guard group's `csrfCovers` path under no `csrf`
  policy, outside its `paths` or inside its `exclude`; a `maxAgeMs` that is not a whole number of at least one millisecond; a group's binding
  missing from `bindings` or `rateLimits`; a group's limit with no `key` under a chain that does not set `trustCfHeaders`
  ([`SECURITY_HARDENING.md`][sh-4d] §4d); a binding contributed twice; a CSRF `ring` that `assertCsrfRing` refuses; a contributed `formAction`
  entry that is not a serialized https origin ([`SECURITY_HARDENING.md`][sh-2h] §2h); and a guard or policy path that is neither `"*"` nor a
  `/prefix/*` suffix.
- <!-- rule:forge-action-validation-order --> **The guard order** is the chain's above, continued after the router's final verify by the route's
  `middleware`, then a submission's `rateLimit` stage, Turnstile and schema. A group's limit therefore spends before the token and every guard are
  checked, so its `key` runs before anything a guard sets. Identity for a key comes from `globals[]` middleware such as `resolveAuth`; a limit keyed
  by what a guard establishes, or by a route param, goes on the route (§3f).
- **Where the policy arms.** Under the default `paths: ["*"]` every request but a `GET`, a `HEAD` or a CORS preflight is armed, a URL no route
  matches included (§1e), and verified as §3f gives. A group's `exclude` does not reach the router's final stage, and `unboundPaths` still demands a
  token, so an endpoint taking a tokenless mutation — one a server or tool calls, such as an MCP or JSON API endpoint, or a state-free `POST` such
  as a preview — goes on the policy's `exclude`, where nothing is minted or armed, or it answers `403`. On a page that a narrowed `paths` or an
  `exclude` leaves uncovered, `renderAuthNav` gives a signed-in viewer a link to the sign-out confirm page in place of the form.
- **Every WebSocket upgrade is origin-checked, in a guard group or not.** The stage runs `createOriginProtection` on an upgrade alone, allowing the
  request's own origin and the dev build's extra origins; a plain request passes it untouched. `upgradeOrigin` adds origins, as an array or a
  per-request resolver, and `false` drops the stage. An upgrade inside a group with `origin` meets both checks, so an origin that group admits
  still needs `upgradeOrigin` ([`SECURITY_HARDENING.md`][sh-3e] §3e).
- **`createCors` answers a preflight from where [`SECURITY_HARDENING.md`][sh-3a] §3a places it**: an `OPTIONS` carrying both `Origin` and
  `Access-Control-Request-Method` gets its answer without `next` being called. The CSRF policy never arms a preflight and a group's `origin` check
  passes it, but a group's rate limit counts it and its `guards` run on it, so a guard that refuses uncredentialed requests blocks every preflighted
  cross-origin request unless it passes the preflight: a browser sends a preflight without cookies.

**`contributions[]` fills the same slots and has no position of its own.** Each contribution's `globals` and `guards` join their slot after the
options' own, in array order, and its `bindings` are validated right after the options' `bindings`. Its `formAction` origins are merged into
`securityHeaders` before `createSecurityHeaders` builds it, into the Report-Only policy too where the app states one. **`validateBindings` sits
after `createSecurityHeaders` because a shape refusal throws**, and a throw ahead of the header factory strips the error page of every header it
would have set, `Strict-Transport-Security` and `X-Request-Id` among them; "validate first" is the wrong reading ([`FORGE_ERRORS.md`][fe-5b]
§5b).

**A guard group registers its whole chain once, for all of its `paths`**, compiled into one matcher for `app.use(paths, ...chain)`; per-path
registration would give each path its own `rateLimit`, so overlapping patterns (`/api/*` and `/api/users`) would spend a request's budget twice and
halve the effective limit. **A group's `exclude`, a `globals` entry written as `{ middleware, exclude }`, and the CSRF policy's `exclude` skip every
URL they match**, even where the `paths` beside them match. Each takes `app.use`'s syntax and compiles into one matcher, so the route audit
([`BOUNDARIES.md`][b-2b] §2b) reads a skipped subtree off the chain declaration, not a path test inside the middleware.

**Every slot except `securityHeaders` is optional**, and omitting one leaves the order of the rest alone. `before[]`, `globals[]` and a group's
`shape[]` and `guards[]` take prebuilt `Middleware`, keeping `app` free of route-specific dependencies. **A consumer's own global middleware goes in
`before[]` or `globals[]`**, so the chain stays the builder's to register: `before[]` for tracing that wraps everything,
`createRequestIdMiddleware()` included (§3d permits it), `globals[]` for whatever needs the session. Only `trustCfHeaders`, `onRefuse` and
`rateLimits` are published ahead of `before[]`, so a rate limit there behaves as one anywhere else.

**A group's `shape[]` holds its request-shape guards**, such as method and content-type checks, ahead of `origin`. **A group's `origin` and
`rateLimit` are policy data, not middleware**: the chain expands each group into the order above, and spreading `group.guards` alone silently drops
both. Hand-written `app.use` chains remain valid for layouts the builder cannot express (§3a).

**An approval's guards are a chain contribution.** `approval.contribution` carries the prompt's origin check and rate limit as a guard group, so
they run in the chain's first pass with the token verified after them, whichever chain group also covers the prompt's path, and its limit keys under
the chain's `trustCfHeaders`. `registerApproval` maps only the prompt, which answers `500` on a request its guards did not run on.

### 3f. One CSRF policy per app, verified once

**An app has one CSRF policy, supplied by the chain: it is minted after the session, armed on a mutation, and verified exactly once — at the first
verify stage after the request's origin check and rate limit, or at the router's final stage — and there is no inline verifier.**

**Exactly once is held by the armed slot, not by where the verify stages sit.** The mint stage arms a mutation with its own verification and each
verify stage clears that slot before it checks, so later stages find nothing armed. One policy means one mint stage and a request armed at most
once, which lets every group with an origin check, a rate limit or `guards[]` carry a verify stage. **Where it lands is
[`BOUNDARIES.md`][b-2c] §2c's order**, origin and rate limit before CSRF: a group with neither, and no `guards[]`, has nothing to
verify after and could run ahead of a group registered later, so it carries none and the router's final stage covers it. An app wiring `app.use` by
hand mounts `createCsrfMintStage` after its session, and the final stage is its verify.

**A chain with no `csrf` policy refuses every mutation, and `csrf: false` is the only opt-out.** `applyMiddlewareChain` without the option marks
each request, and the router's final stage answers a request that is not a `GET`, `HEAD` or CORS preflight, and that no mint stage recorded,
with the `csrf` refusal whose reason is `no-policy` (`403`). A request a mint stage recorded is the policy's to verify, so a
`createCsrfMintStage` mounted by hand still verifies its token, and the refusal never stacks on the mint stage's own throw. A policy is the
whole of the check: a path outside its `paths`, or inside its `exclude`, stays unchecked, and only an app with no policy at all is refused.
**A policy that would check no path is refused at registration**: an empty `paths`, or an `exclude` entry `*` or `/*`, throws naming
`csrf: false`, and so does a guard group with an empty `paths` or a bare `app.use([])`, so a computed list that comes back empty never drops a
check silently. A guard group's or a `globals` entry's `exclude` holding `*` or `/*` throws too, telling the caller to drop the group or entry.
`csrf: false` states that the app takes no form posts, or verifies them another way. A forge app wired with `app.use` and no chain is unchanged:
the mark comes only from `applyMiddlewareChain`.

**A method rewrite after the mint stage fails closed.** The mint stage records `context.method` in the armed slot, on a `GET`, `HEAD` or CORS
preflight as on a mutation, and every verify stage, the router's final one included, compares it with `context.method` now. When the rewrite
changed whether the request owes a token, the stage throws an error naming both methods and the app answers `500`, as it does for a
`context.url` rewrite (§3a): a `GET` turned into a `POST` by a later `app.use` would otherwise reach the `POST` handler with no token checked. A
rewrite that keeps the request exempt, `GET` to `HEAD`, passes. A method override is supported only ahead of the chain's `csrf` policy, or in the
Worker's `fetch` export.

**A mint stage with no verify after it throws on a mutation.** On a bare `createRouter`, or in a route's own `middleware`, which runs after the
final stage (§3a), `createCsrfMintStage` throws on every request it would arm, so the handler never runs: a forge app answers `500`, and a bare
router's `router.fetch` rejects. A router built outside the app passes `verifiedInRoute: true` and checks the token with `verifyCsrfToken` in
the route. A forge app refuses that option, because its router is the verifier.

**A route with checks of its own splits them at the verify.** A guard group on the chain's `guards[]`, whose `paths` cover the route, holds what
exists before routing: `origin` and an address-keyed `rateLimit`, with the verify after them. The route holds what needs the route matched: in its
`middleware` array the identity check and a membership check reading `c.params`, then the `createRateLimiter` keyed by that identity or param — the
`defineAction` or `definePage` stage on a submission route, `middleware` on any other ([`SECURITY_HARDENING.md`][sh-4e] §4e). CSRF therefore runs
before the membership check's store read; an origin check or address-keyed limit left on the route would run after the final verify, too late.

The ruling has two consequences an app lives with:

- **One `maxBytes` per app.** A route that needs a larger CSRF body parse raises the policy's `maxBytes`. Each later `parseFormData` caller
  re-checks the bytes read against its own cap ([`INPUT_VALIDATION.md`][iv-2c] §2c), so the route's `defineAction` `maxBytes` stays its tighter cap.
  The cost: a tokenless request to any covered path can make the CSRF parse read up to the raised cap before its 403.
- **More groups verify ahead of a late-mounted check.** Every chain group with an origin check, a rate limit or `guards[]` verifies, so an origin
  check or rate limit mounted after the chain with `app.use` keeps its place before the verify only on a path none of them matches.

Rejected:

- **Keeping `csrfProtection` as a route-inline escape hatch.** It left two APIs for one policy and three verify sites: inline, a group's, and the
  router's final stage. The chain kept the inline verifier out of its own slots by recognizing the function `csrfProtection` returned, which a
  one-line wrapper defeated. Every route that reached for it is a guard group, which verifies in order without its author placing it.
- **Several path-scoped policies, refused when their `paths` could match one URL.** A request is minted and verified under one policy either way, so
  a second policy bought per-path options at the price of an overlap check over route-pattern syntax, which had to refuse whatever it did not model.
  One policy's `paths` and `exclude` say everything the disjoint policies said.
- **An opt-in route verify inside the app.** `verifiedInRoute` would let a route skip the router's verify, so §3f's one verify site holds only if
  the app refuses the option.

### 3g. A slice exports its contribution as data

**A slice exports what it contributes as a plain value, and the app root passes the list to each factory — `applyMiddlewareChain`'s `contributions`,
`createHealthChecks`, `createContributionSlots` and `createPrimaryNav` — which throws on a duplicate key and returns a frozen result.**

**The app's composition is one array the root writes**, so which slices contribute, and in what order, is read off that list rather than off import
order; a contribution cannot arrive after the route that reads it is mapped, and a test builds the same result from it. **A duplicate is a wiring
mistake, so the factory throws when it is built** — letting the later one win, or rendering both, hides it — and the frozen result lets nothing
added later past that check. Each factory's README says what counts as a duplicate. **Identity is a key the code chooses, never a display label**:
bar-level menus sharing a `key` merge, which is how independent slices fill one menu, and the same `key` under a different `label` throws.

Rejected:

- **A module-scope `contribute()` on a factory the app creates first.** The factory's state then depends on import order, and a health handler
  reading it per request answered differently after a late import. [`WORKERS_PLATFORM.md`][wp-1b] §1b allows a module-level constant and refuses
  module-level mutable state; [`CODE_RULES.md`][cr-1a] §1a's remedy is to inject state as a factory parameter, which is what the list is.
- **Identity by display label.** Rewording one menu split it from the menu it joined, and two unrelated menus sharing a label merged.
- **An umbrella `Slice` type carrying every kind of contribution.** The lists composed at the root express every case; a bundling type would be one
  more shape to learn, tying `app` to `ui/chrome` for nothing the lists cannot do.

### 3h. The session is a typed chain slot

**The chain's `session` slot takes only a `SessionMiddleware`, the branded value `createAnonymousSession` and `createSessionMiddleware` return, and
after it runs the chain checks that a session is on the context. The CSRF policy binds to that session with `subject: "session"`, the app root owns
the policy, and nothing else is derived from the session.**

**"Session" means the visitor's `Session` on `sessionCtx`.** The auth session is the D1 row its token names, a flash is a one-read message, and a D1
bookmark is replica state; none of them is the slot.

<!-- rule:forge-form-no-session-import --> **A slot that sets no session is a wiring error, caught on the first request.** A middleware that forgets
the session, or a hand-rolled one in its place, would otherwise surface later, far from the cause, as a CSRF `unbound-subject` refusal or a guard's
`NO_SESSION` throw. The check is one context lookup per request, and the reason `app` imports `session` at all, through an edge in
`config/namespaces.ts` ([`SOURCE_OF_TRUTH.md`][sot-3b] §3b).

**`subject: "session"` binds every token to the chain session's id, and a chain given it with no session
slot throws at registration.** `subject` stays required, and its other choices are [`INPUT_VALIDATION.md`][iv-3a] §3a's.
A path the policy leaves unbound stays path-only beside `"session"`, so one page can carry a bound sign-out token and an unbound contact token.
**The app root owns the policy**: it is an option of `applyMiddlewareChain`, never a contribution's, so a slice independent of the auth slice never
inherits a policy from it, and the one policy has one author.

**Auth's session rules — cookie storage, one store per request, a cookie outliving the auth session, sign-out destroying the session — follow from
the slot, and [`AUTH_MOUNTING.md`][am-1] §1 holds them.**
**With the database down, a request with no sign-in token serves public pages, and one with a token answers `503`, never treated as anonymous.**
The session, CSRF, auth and app key rings rotate independently, and the slot derives none of them from another.

**Cookie primitives live in `http`, which owns headers:** `createUnsignedCookie` and the shared attribute defaults, which `createSignedCookie`,
`createD1Sessions` and the flash cookie build on. `createSignedCookie` stays in `session`, because it needs `crypto/keyring`.

Rejected:

- **An untyped slot, trusted to set the session.** Every consumer then guards the session's absence its own way, and the first guard to read it
  finds a miswired slot.
- **The CSRF subject defaulting to the session id.** Omitting `subject` stops being a decision anyone made, against [`INPUT_VALIDATION.md`][iv-3a]
  §3a, and an app with no session would get a refusal at the first mutation instead of a type error.
- **KV as the auth session backend.** Identity is the D1 row, so revocation never depended on the cookie; KV adds a read per request and a write per
  change under a per-key write limit, and its deletes reach other locations up to a minute late.
- **Keeping visitor data by default at sign-out.** It leaves a previous visitor's state on a shared device, and buys nothing for open tabs, whose
  tokens already fail because sign-in and sign-out both regenerate the id.

---

## 4. `context` is a public subpath

`@y-core/forge/context` is a **public subpath**: consumers need its `Middleware` and `AppContext` types and the `createContextVar` accessor, which
sit over fetch-router's `RequestContext`. It is also the canonical home of `validateBindings`, `validateEnv` and `ConfigKey`.

### 4a. `createContextVar` typed accessor

**Consumer code reads a namespace's published accessor — `requestIdCtx` from `security`, `csrfMinterCtx` from `form` — never an ad-hoc context
slot**; `createContextVar` is what a namespace builds its own with.

**`csrfFieldCtx` (from `form`) is a published accessor with a rule attached.** The CSRF policy's mint stage sets it to the token's field before it
arms anything, so it is present on every request the policy covers, refused or not.

<!-- rule:forge-csrf-context-get-optional --> **Absence is meaningful, not an error** — the honest answer that no guard ran on this request, which
§2b depends on.

---

## 5. Loader, action and view lifecycle

### 5a. Loader — `definePage` GET data source

A loader returns a plain object, exposed to the view through render state, or a `Response` directly for a redirect or a stream.

<!-- rule:forge-loader-no-header-mutation --> Per-page headers belong in the definition's `headers` and `cache`, and security headers in `app.use`
middleware, so each header is set in one place rather than in every loader that remembers it.

### 5b. Action — the mutation terminal step

`src/app/types.ts` owns both terminal steps' shapes; a `definePage` `action`'s return reaches the view as `state.actionData` unless it is a
`Response`. **Input validation shall occur before any side effect** — structural with a `schema` (§2d), the action's own duty without one (§2a).

### 5c. View — `definePage` render function

<!-- rule:forge-view-no-io --> A view builds a `Response` — typically `renderToString` over a JSX tree wrapped with `createHtmlResponse` — and reads
the nonce with `getNonce(c)`.

### 5d. The `AppContext` surface

The context is `AppContext<Bindings, Params>`, whose type holds its members. **Inside a `definePage` or `defineAction` hook, `c.params` is typed
from the route the handler names (§2e); outside one it is a plain record**, so any route's context reaches such code, and a helper that needs a
`string` names its params with `RouteParams` (§2e).

<!-- rule:forge-context-typed-accessor --> **Read the request through the standard Web API surface**, bindings through `c.env`, and resolved config
through `c.config`. **Build responses with the `http` helpers** ([`FORGE_ERRORS.md`][fe-2] §2, §3), and read form bodies with `parseFormData(c)`
([`INPUT_VALIDATION.md`][iv-2c] §2c).

---

## 6. The page shell

**Every page forge mounts renders into one shell the app registers, resolved per request.** `src/app/shell.tsx` is authoritative for the `PageShell`
type and its neighbors. It mirrors `Config` — `definePage` takes no config option but reads `ConfigKey` off the request context (§5d) — because a
document shell is the same kind of fact: one app-wide decision, needed per request, irrelevant to the contract of the page that needs it.

### 6a. Registering a shell

`createApp({ shell })` registers it, or `app.setShell(shell)` after construction; **`setShell` is the single writer of that slot**, and a later call
replaces an earlier one. The shell is provisioned onto the request context beside `ConfigKey`, so no route, controller or mount passes it. The
shell is a closure, so it keeps **the app's per-request context and layout inside it**; forge sees only `JSXNode` in and `JSXNode` out. Writing one
is [`src/app/README.md`][app-readme]'s.

**`createPageShell({ stylesheet, script, lang })` is the form for a deployment whose whole chrome is a stylesheet**, so reaching for the shell does
not mean writing a layout component. **It loads each `script` as a module in `<head>`, never in `<body>`**, because a `<script src>` in a body that
a boosted navigation swaps in breaks that navigation under Trusted Types ([`SECURITY_HARDENING.md`][sh-2g] §2g).

**`colorScheme: "system"` makes it follow the operating system's color scheme** with no theme script: it stamps the `system` theme preference on
`<html>` and declares `<meta name="color-scheme" content="light dark">`, and forge's stylesheet darkens that root under a dark preference
([`UI_CLASS_COMPOSITION.md`][ucc-2] §2). Absent or `"light"`, the page paints light, as a page with no theme toggle always did.

**`theme: (c) => ThemePref` renders this request's theme on the server, with no script, and overrides `colorScheme`.** It stamps the
preference on `<html data-theme-preference>`, adds `class="dark"` for `dark`, and declares `<meta name="color-scheme">` as `light`, `dark` or
`light dark`, so `system` follows the OS as `colorScheme: "system"` does. An auth host passes `resolveThemeHint`, which reads the app's theme off
the request ([`AUTH_CENTRAL.md`][ac-2f] §2f).

**An app that registers no shell renders a bare document** — doctype, `<head>`, the slot's title, content in `<body>`. That is the floor, not a
placeholder: handing a mount's content straight to `renderPage` would leave the page no `<head>`, and so no title and no stylesheet.

### 6b. A mountable takes no Chrome options

**A mountable that renders a full document takes no chrome options — no `layout`, no `context`, no `document`.** It calls
`renderShell(c, content, slot)` and names itself in the slot. `loadLogViewer` and `auth/web` both go through that one seam, and the next mountable
is held to it. **That is also why none of them carries a `Ctx` type parameter**: a `context`/`layout` pair would thread the consumer's config and
context types through every signature that might reach a render, where a closure holds both and forge's option types stay one-parameter.

**`slot.mount` is an open string.** A closed union of mount names would make every mountable forge adds later a breaking change for every shell a
consumer has already written — so a shell that branches on `mount` gets no type error for a name it does not handle, and only its default arm
answers one.

### 6c. Fragments never reach the shell

**A fragment response is swapped into a document that already exists, so it is never wrapped.** `renderShell` is the only path that writes `<html>`,
which makes the rule structural: an htmx partial (`isPartial`, `isHxRequest`) and a refusal like the log viewer's `403` answer without calling it.

### 6d. The meta descriptor

**A slot carries a `PageMeta`, not a title** — `{ mount, page, meta }`, where `meta.title` is required and everything else is optional, because a
title beside a descriptor that also holds one is two spellings of a fact that can disagree.

**It is a typed shape, not an array of tag descriptors merged by key.** React Router merges meta down a route hierarchy of arbitrary depth, so tag
identity is all a merge can key on. Forge has two levels — the site-wide base in the shell's closure, and one page — so a field does the job and
settles what a key-identity merge leaves open: `og.image` is one field, so a second one overrides rather than joins. **The decisive case is forge's
own mounts:** `auth/web` states `{ title, robots: "noindex" }` from inside the library, where a tag array would need a forge-owned dedupe function
to keep its tag from colliding with a consumer's base. **Every page forge mounts is `noindex`**: a sign-in, account or admin page and a log viewer
each say who a deployment's users are, and none is a page a search result should land on.

**`renderMetaTags(meta, { nonce })` turns a descriptor into markup** and `createPageShell` calls it, so the bare floor and a consumer's shell render
the same tags in the same order and no shell re-implements the escaping. **`mergeMeta(base, page)` merges a page over the site's base**, shallow at
the top and one level deep for `og` and `twitter`, since a plain spread drops a base `og` whole once a page states one of its fields; `extra` is
concatenated base-first.

What the descriptor deliberately does not do:

- **`extra` is appended verbatim and never deduplicated** against the typed tags. It is the escape hatch for a tag `PageMeta` has no field for, in
  the same `{ name, content }` / `{ property, content }` / `{ tagName: "link", rel, href }` vocabulary React Router uses — not a second one.
- **forge derives neither `canonical` nor `og.image`, and renders each as given**, so a relative value reaches the crawler unresolved. A Worker
  behind a proxy sees a `c.url` that is not the public URL, so
  a derived canonical would be wrong in exactly the deployments where it matters. The shell's closure knows the site's origin; forge does not.
- **`canonical` is not rendered beside `noindex`.** `renderMetaTags` drops it when `robots` is or includes `noindex`, so a site canonical merged
  under a `noindex` page sends crawlers no conflicting signal; `mergeMeta` stays a plain merge. A robots tag in `extra` does not count.
- **`jsonLd` is a field rather than an `extra` entry**, so its payload goes through `serializeScriptJson` and cannot close the element early.
  The `application/ld+json` element is a data block: the HTML "prepare the script element" algorithm returns for a non-JavaScript type
  before its CSP check, so `script-src` never governs it. It carries the nonce `renderMetaTags` is handed in `options` where there is one
  ([`SECURITY_HARDENING.md`][sh-2d] §2d), and renders without one otherwise.

---

## 7. The site surface derived from routes

The `site` namespace turns a route map into `robots.txt`, `sitemap.xml` and a Cloudflare edge allow-list. [`src/site/README.md`][site-readme]
teaches the calls, and `forge cf sync zone` writes the rules ([`CLOUDFLARE_TOOLING.md`][ct-1f] §1f).

### 7a. The served surface is derived

**What a crawler may index, what a sitemap advertises and what the edge lets through are derived from the route map, never kept by hand beside
it.** A route map already knows the entire served surface, so a second list is one that drifts from it. A site config takes its pages from
`listRoutePaths`, and `pages` is a plain `string[]`, which keeps `site` a leaf whose schema validates plain data.

**Every function in `site` is a pure transform of strings and data, with no `fs` and no `fetch`**, so the same code serves a build step, a Worker
route and a CLI.

**The sitemap drops a parameterized or wildcard route**, because no single URL stands for it.

### 7b. The edge allow-list and its deploy order

**An allow-list fails in the opposite direction to a deny-list.** It needs no maintenance, but it blocks a real route the edge has not been told
about, which is a `403` to a genuine user rather than a probe getting through. Allowing a path that does not exist yet is harmless. So the zone
is synced first, then the code is pushed, then it is deployed.

**A new allow-list starts on `managed_challenge`, not `block`.** A legitimate path caught by mistake then gets a challenge a person can pass.
Cloudflare's `log` action is Enterprise-only, so this is the available shakedown, and either action ends the request at the edge, so the saved
Worker invocation is the same from the first day.

**Every allow-list admits `RESERVED_PREFIXES` (`/cdn-cgi/` and `/.well-known/`), whether the config names them or not.** Neither is application
surface, so neither appears in a route table. `/cdn-cgi/` is Cloudflare's own path, and Turnstile's challenge platform is served from it, so a
rule that filtered it would take down every form on the site.

**Expression length is the ceiling that binds first.** Cloudflare caps the length of a rule expression on every plan and refuses one over it
rather than truncating it, so `buildAllowExpression` checks the length before the request, and its error names the ways out. Rule count does not
bind, since a generated allow-list is a single rule.

### 7c. The apex is stated once

**`zone.apex` defaults to the origin's hostname.** Stating the host twice is how the two drift, and no zone serves a site from a host other than
the one it declares.

**Every redirect source is a subdomain of the apex.** `buildRedirectRule` consolidates a zone onto one hostname and is not a general URL
forwarder: a source outside the apex could never fire, since the rule is deployed to the apex's own zone, and a source equal to the apex is a
loop. Both are refused when the rule is built.

**The apex host clause in the allow-list is defense in depth, not what makes the `www` redirect work.** The expression scopes to the apex
because that is the only host whose surface was enumerated. The dynamic-redirect phase runs several phases before the custom firewall phase, so a
`www` request is answered with its `301` and never reaches the allow-list.

[ac-2f]: ./AUTH_CENTRAL.md#2f-the-auth-host-paints-in-the-apps-theme
[am-1]: ./AUTH_MOUNTING.md#1-the-mount-in-order
[app-readme]: ../src/app/README.md#wrapping-pages-in-a-document-shell
[app-subpath]: ../src/app/README.md#serving-the-app-under-a-subpath
[b-2b]: ../warden/canon/apps/BOUNDARIES.md#2b-guards-are-declared-never-inline
[b-2c]: ../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route
[b-3a]: ../warden/canon/libs/BOUNDARIES.md#3a-the-boundary-rule
[cr-1a]: ../warden/canon/shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[ct-1f]: ./CLOUDFLARE_TOOLING.md#1f-forge-owns-only-its-marked-rules
[fe-2]: ./FORGE_ERRORS.md#2-fragment-renderers-renderhtmx-namespace
[fe-3e]: ./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5b]: ./FORGE_ERRORS.md#5b-unexpected-errors--the-router-error-boundary
[fe-5d]: ./FORGE_ERRORS.md#5d-defineaction-and-definepage-error-recovery
[iv-1d]: ./INPUT_VALIDATION.md#1d-defineaction--the-schema-contract
[iv-2c]: ./INPUT_VALIDATION.md#2c-parseformdata--body-read-with-size-limit
[iv-3a]: ./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[n-5n]: ./NAMESPACES.md#5n-security--a-shared-secret-header-check-by-local-ruling
[router-readme]: ../src/router/README.md#typing-a-helper-from-a-routes-params
[sh]: ./SECURITY_HARDENING.md
[sh-2d]: ./SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
[sh-2g]: ./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-2h]: ./SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[sh-3a]: ./SECURITY_HARDENING.md#3a-createcors-middleware-for-api-routes
[sh-3e]: ./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[sh-4d]: ./SECURITY_HARDENING.md#4d-rate-limit-key-selection
[sh-4e]: ./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[site-readme]: ../src/site/README.md
[sot-3b]: ./SOURCE_OF_TRUTH.md#3b-the-namespace-graph-rows
[ucc-2]: ./UI_CLASS_COMPOSITION.md#2-color-scheme-declaration-contract
[wp-1b]: ../warden/canon/apps/WORKERS_PLATFORM.md#1b-safe-and-unsafe-module-scope
