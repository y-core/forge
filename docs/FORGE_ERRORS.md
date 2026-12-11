---
title: Error Handling
description: "The published Result signatures, the render/htmx fragment renderers, and the router error boundary's header guarantees."
audience: consumer
---

# Error handling

> Owns forge's published `Result` signatures and domain aliases, the `render/htmx` fragment renderers, the refusal contract every guard answers
> through, and the router error boundary's header guarantees. The primitive's _rules_ — narrowing, the single failure channel, the taxonomy — are
> the canon's; this document owns the surface forge publishes for them.
>
> Reader: a developer who returns, renders or refuses a failure in a forge app, or who reviews how one is answered.
>
> Defers to: [`ERROR_HANDLING.md`][eh] for the `Result` rules and the error taxonomy; [`BOUNDARIES.md`][b-5] §5 for the fail-closed
> posture; [`INPUT_VALIDATION.md`][iv] for the validation pipeline that produces a `ValidationResult`; [`ROUTING_AND_MIDDLEWARE.md`][ram] for
> where handlers sit in the chain; [`STORAGE_BINDINGS.md`][sb] for the resolver pattern §5e references.

---

## 0. Quick Reference

- §1 Predictable failures return a `Result`: the single failure channel and its constructors
- §1a One `Result` primitive and its helpers: `Result<T,E>`, `ok`/`err`, `captureResult`, `convertToError`
- §1c `GuardResult` and `ValidationResult` domain aliases: domain shapes that narrow only `E`
- §2 Fragment Renderers: `SafeHtml` in, status on the response
- §2a `renderError` — error fragment: a single-message failure
- §2b `renderSuccess` — success fragment: the success banner and its status
- §2c `renderValidationErrors` — validation error fragment: the per-field message list
- §2d Fragment options and escaping: presentation only; option values are escaped
- §3 createHtmlResponse, html Tag, and escapeHtml: full-page and raw-string render paths
- §3a `createHtmlResponse` for a full page: full-page render with a fixed content-type
- §3b `html` tagged template: `SafeHtml` from a raw string fragment
- §3c `escapeHtml` where nothing auto-escapes: manual escaping outside the auto-escaping render paths
- §3d Guards in plain text, handlers in markup: who answers in what medium
- §3e One refusal contract for every guard: the `onRefuse` hook, its media, its log line and statuses, and the alternatives rejected
- §5 Error tiers and how each is handled: expected, unexpected, and infrastructure failures
- §5b Unexpected errors — the router error boundary: in-chain vs out-of-chain headers, and cancellation
- §5c Infrastructure errors — log and fail closed: `createLogger`, and retry left to the consumer
- §5d `defineAction` and `definePage` error recovery: the intentional divergence
- §5e Startup invariants — env validation and binding resolvers throw: operations return `Result`
- §5f Configuration knobs — asserted where they are accepted: the message shapes and the `operation` label

---

## 1. Predictable failures return a `Result`

### 1a. One `Result` primitive and its helpers

forge has exactly **one** result primitive, `Result<T, E>` from `@y-core/forge/result`. **`src/result/mod.ts` holds every signature** beside it,
and `src/result/README.md` shows them in use.

**Return `Result` from any function that can fail predictably** ([`ERROR_HANDLING.md`][eh-5a] §5a). **Its one failure field is `error`**, which
every domain alias reuses.

**Build a `Result` with `ok()` and `err()`, never as an object literal** ([`ERROR_HANDLING.md`][eh-1a] §1a). They are the one documented
exception to the `create*` factory-naming rule ([`NAMESPACES.md`][n-5e] §5e): they construct values, not configured objects.

### 1c. `GuardResult` and `ValidationResult` domain aliases

Both are aliases of §1a, exported from `src/result/mod.ts`.

**`ValidationResult`'s `error` is a list of formatted per-field messages, never one collapsed `Error`**: the list feeds
`renderValidationErrors` (§2c), so every failing field surfaces at once.

**`GuardResult` is for a predicate check with no success value** (origin, CSRF, Turnstile), and **its reason code is a server diagnostic, never
sent to a client** ([`ERROR_HANDLING.md`][eh-3b] §3b).

---

## 2. Fragment renderers (`render/htmx` namespace)

Each renders HTMX-compatible partial HTML — never a full `<html>` document — and returns `SafeHtml`, not a `Response`. Import from
`@y-core/forge/render/htmx`.

**Set the status on `createFragmentResponse`, not on the renderer.** It owns the `content-type`, and throws on one passed in rather than ignore it.

### 2a. `renderError` — error fragment

Use `renderError` for a single-message failure with no field attribution, such as a service-unavailable or a generic handler error. **It is not
the rate-limit answer:** `createRateLimiter` refuses with a plain-text `429` unless the refusal hook answers otherwise, as every guard does (§3d,
§3e).

**The banner carries `ANNOUNCE_FAILURE_ATTR` holding the message**, as `refuseAsFragment`'s panel does (§3e), so forge's client runtime speaks it
once, assertively, on the `failure` channel when it arrives. `defineAction`'s `413`, `400` and `500` fragments are this banner, so an app announces
none of them itself ([`10-accessibility.md`][accessibility-5a] §5a). **The `500` also carries `FAILURE_FRAGMENT_HEADER`**, the marker that makes
forge's client runtime swap a 5xx, so it lands in the request's target like the 4xx fragments ([`UI_CLIENT_RUNTIME.md`][ucr-4a] §4a). The error
page's banner (§5b) is marked for the announcer too, so it is spoken when the page loads, but it carries no swap marker.

### 2b. `renderSuccess` — success fragment

Success uses the `createFragmentResponse` default status `200` so HTMX swaps the target instead of triggering error handling.

### 2c. `renderValidationErrors` — validation error fragment

Pass the `error` list from a `ValidationResult` (§1c) directly.

**The banner carries `ANNOUNCE_FAILURE_ATTR` holding its lead, "Please correct the following fields."**, not the list, so a failed submission is
announced in one sentence rather than message by message. `defineAction`'s `422` is this banner (§5d).

### 2d. Fragment options and escaping

`FragmentOptions` controls presentation only.

**Every option _class_ value is HTML-escaped before interpolation**, so a hostile class string cannot break out of the attribute.

<!-- rule:forge-htmx-success-attr-literal --> **`successAttr` is inserted verbatim as an attribute name**, which `renderSuccess` checks only against
the HTML identifier form, so it bounds the name's shape and nothing about where the name came from.

---

## 3. `createHtmlResponse`, `html` tag, and `escapeHtml`

`createHtmlResponse` is `@y-core/forge/http`'s; the `html` tag, `markSafeHtml`, `isSafeHtml` and `escapeHtml` are `@y-core/forge/html`'s.

### 3a. `createHtmlResponse` for a full page

`createHtmlResponse` is the full-page return: it adds the `<!DOCTYPE html>` and, like `createFragmentResponse`, owns the `content-type`. **A partial
uses `createFragmentResponse` (§2), which adds no DOCTYPE.**

### 3b. `html` tagged template

`html` escapes interpolated strings; `markSafeHtml(...)` opts a pre-trusted fragment out.

<!-- rule:forge-jsx-over-html-tag --> **A component's props and children are type-checked, and a template's markup is not.** The tag checks only
what it escapes, so a misspelt attribute or an unclosed element in its literal text ships as written.

### 3c. `escapeHtml` where nothing auto-escapes

<!-- rule:forge-rawhtml-escaped --> The JSX runtime and the `html` tag auto-escape, so a string on those paths needs no `escapeHtml`; `markSafeHtml`
and raw concatenation skip that pass, so the escape is the caller's.

**For URL attribute values use `sanitizeUrl`, not `escapeHtml`** — see [`SECURITY_HARDENING.md`][sh-2d] §2d.

Rendered HTML holds the encoded form, so a test assertion against it matches that form — [`TEST_RUNNERS.md`][tr-3a] §3a owns the encoding map.

### 3d. Guards in plain text, handlers in markup

**A guard refuses in plain text; a handler refuses in a fragment or a page.** Every transport guard under `src/security/` answers with a bare
string body — `Forbidden` for a 403, and the status's own phrase or a short sentence for the rest. The handler tiers answer in markup: a fragment
renderer (§2) for `defineAction`, a full page for `definePage` and the boundary (§5b).

**Why: a guard has no page context.** It runs before any handler, so it knows neither the shell nor the route's render mode, and it stands in front
of API routes and HTML ones alike. Rendering a document there would be a guess.

**The consequence to design for: a guard's plain text is not markup for a swap target.** forge's client runtime speaks it on the failure channel
rather than swapping it ([`UI_CLIENT_RUNTIME.md`][ucr-4a] §4a), and without that runtime htmx discards it. Where an app wants a fragment or a JSON
body instead, it answers through the refusal hook (§3e) rather than expecting forge to guess one.

**`auth/web`'s guards are the documented exception, and mostly are not refusals at all.** They route through `refuse()`, which redirects an HTML
request to the remedy page and answers a JSON one with a JSON body. `requireAdmin`'s 403 is a refusal like any other guard's and answers through the
same hook (§3e). Their `503`, for a session or factor store that cannot be read, cannot redirect, because every remedy page asks the same
unavailable store and the redirect would loop. It is a refusal, answered through the same hook, and a `json` group answers it in JSON, asking no
hook and logging nothing.

### 3e. One refusal contract for every guard

**Every guard the chain places refuses through one hook, `onRefuse(c, refusal)`, declared once on the chain and overridable per guard group.
forge's own answers stay plain text (§3d), every refusal is logged as `security.<guard>.refused`, and the statuses are fixed.**

**A refusal is a value narrowed by `guard`.** The hook receives the app context and a `Refusal`:

| `guard` | `status` | What else it carries | forge's default body |
| --- | --- | --- | --- |
| `csrf` | `403` | `reason`: the token failure, `unbound-subject`, or `no-policy` (a chain with no `csrf` policy, [`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f) | `Forbidden` |
| `csrf` | `413` | `reason: "too-large"` | `Payload Too Large` |
| `csrf` | `400` | `reason: "unreadable-body"` | `Bad Request` |
| `origin` | `403` | `reason`: the `OriginRefusal` | `Forbidden` |
| `rate-limit` | `429` | `retryAfter`, in seconds | `Too many requests. Please try again later.` |
| `rate-limit` | `503` | `reason`: `binding-absent`, `key-failed` or `binding-failed` | `Service Unavailable` |
| `admin` | `403` | nothing more | `Forbidden` |
| `auth` | `503` | `reason: "unavailable"`: the session or factor store could not be read. A `json` medium answers `{ "error": "Service Unavailable" }` and asks no hook | `Service Unavailable` |

<!-- rule:forge-refusal-reason-not-sent --> **A reason names the check that failed, which is what a client probing the guard wants to learn.** No
default writes it into a body or a header, and a hook that echoes it breaks [`ERROR_HANDLING.md`][eh-3b] §3b.

**Where the hook is declared.** `applyMiddlewareChain` takes `onRefuse` once, and a guard group may take its own, which answers for the stages that
group expands: its origin check, its rate limit and its CSRF verify. A CSRF refusal at a group's verify stage is answered by the last-registered
group that matches the request outside its `exclude`, carries a verify stage and declares a hook, whichever group's stage ran the check; with none,
and at the router's final verify stage, the chain's answers. The chain publishes its hook on the request context, so a `createRateLimiter` or
`createOriginProtection` mounted on a route with no hook of its own answers through the chain's, and so do `requireAdmin` and the `auth/web` guards'
`503` given none. Where no hook is declared anywhere, the guard answers with the default body above.

**A hook may decline a refusal by returning `undefined`.** The refusal then falls through to the next hook out: a stage's own, then its
group's, which on an `auth/web` HTML group is the `onRefuse` passed to `createAuthGuards`, then the chain's, and past the last to the default
body above.
`Retry-After` is set whichever of them answers. A hook that renders only the guards it owns declines the rest:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createHtmlResponse } from "@y-core/forge/http";

applyMiddlewareChain(app, {
  securityHeaders,
  onRefuse: (_c, refusal) =>
    refusal.guard === "csrf" || refusal.guard === "origin" ? createHtmlResponse(refusedPage(refusal.status), refusal.status) : undefined,
});
```

**A path that answers its CSRF refusal its own way needs a group that verifies it** — one with an origin check, a rate limit or `guards[]`
([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f); an override on any other group never runs. A staff-only sign-out redirect is such an override on the
staff paths.

**The hook picks the representation, never the outcome.** It has no `next`, so it answers the refusal's status in another medium or redirects to a
remedy page, as the sign-out confirm does ([`AUTH_MOUNTING.md`][am-1] §1); `isHxRequest` may choose a fragment or a page, never whether to refuse.

**forge ships one answer per medium for an app to pass as its hook:**

- **`refuseAsFragment({ target, render })`** answers `text/html` with the panel `render` returns, marked with `ANNOUNCE_FAILURE_ATTR` so the
  announcer speaks it, and under htmx sets `HX-Retarget` to `target` and `HX-Reswap`. The retarget is needed because the request's own target is the
  form it submitted. Every answer also carries `FAILURE_FRAGMENT_HEADER`, so forge's client runtime swaps the `503` panel as it swaps a 4xx one
  ([`UI_CLIENT_RUNTIME.md`][ucr-4a] §4a). An app without that runtime configures htmx to swap these statuses itself. The panel adds no live region
  of its own ([`10-accessibility.md`][accessibility-5a] §5a).
- **`refuseAsProblem()`** answers RFC 9457 `application/problem+json`: `type` `about:blank`, the status phrase as `title`, the `status`, and no
  `detail`. It carries no reason, for the reason above.

**`auth/web`'s JSON groups answer in JSON.** The `ceremony` and `passkeyCeremony` groups answer a rate-limit or CSRF refusal with
`refuseAsProblem`, and the passkey client reads that shape, so a JSON client never receives plain text it cannot parse.

**A `429` carries `Retry-After`, and nothing else about the limit.** Its value is the binding's `period` in seconds, read from wrangler's
`ratelimits` entry through the generated table ([`SECURITY_HARDENING.md`][sh-4e] §4e). forge sets it on whatever answers the `429`, unless the
hook's response already carries one. The binding reports nothing more, so the period is an honest upper bound. A `createRateLimiter` on a request no
chain published `rateLimits` for knows no period, so its refusal carries no `retryAfter` and its `429` no `Retry-After`, rather than a guessed one.

**Every refusal is logged once, as `security.<guard>.refused`** — `security.csrf.refused`, `security.origin.refused`, `security.rate-limit.refused`,
`security.auth.refused`, `security.admin.refused` — at `warn` for a 4xx and `error` for a 5xx ([`STRUCTURED_LOGGING.md`][sl-4a] §4a). It records the
guard as `refusedBy`, `status`, the reason as `refusal`, the matched `routePattern` and the `requestId`, and never a token, a session id, a client
address or a rate-limit key. Identical `429` lines — the same guard, reason and route — collapse within a window, per guard instance and so per
isolate: the first is written, and the count collapsed into it rides on the next one written. The `503` for an absent binding is logged like every
other. The one refusal never logged is the auth `503` a `json` group answers in JSON (§3d).

**A CSRF body problem is not a token failure.** A body over the policy's `maxBytes` is refused `413` with reason `too-large`, and a body the
policy cannot parse `400` with reason `unreadable-body`, each through the hook ([`INPUT_VALIDATION.md`][iv-3a] §3a).

**"Rate limit" and "attempt budget" name different things.** A rate limit is the Workers binding `createRateLimiter` spends. An attempt budget is
`auth`'s D1 counter on codes and passwords. A spent attempt budget the visitor is told about answers `429` with the same re-rendered page and
its failure panel, and `Retry-After` where the window is known: the status is set on the response builder and the page stays usable
([`ERROR_HANDLING.md`][eh-3a] §3a). Where the throttle is folded into "that did not match" to close the membership oracle — the primary sign-in
path — its status folds with it, because a distinct status is the same oracle ([`AUTH_FLOWS.md`][af-2b] §2b). The known window is the factor's
`attemptWindowMs` — an emailed code's `guessWindowMs`, an authenticator app's or a recovery code's `lockoutMs` — and a factor that reports none
answers `429` with no `Retry-After`.

**The statuses are fixed, so a client may branch on them:** `403` for origin and CSRF, `413` and `400` for a CSRF body, `429` for the limit,
and `503` for an absent binding, a key that failed and a limiter that failed. Each `503` goes through the hook and never becomes a `500`. An
origin mode for callers that are not browsers is [`SECURITY_HARDENING.md`][sh-3e] §3e's.

These alternatives were rejected:

- **A hook per guard, each with its own signature.** The CSRF hook received the bare request context and no status, the limiter's received no
  reason, and the `413` bypassed the hook entirely, so a JSON client could not tell a size failure from a token failure and an app wrote its
  answer once per guard.
- **One app-wide hook with no group override.** It can answer a staff sign-out with a confirm redirect and a JSON API with problem+json only by
  testing the path inside the hook — a second copy of the groups' paths, which drifts from them.
- **The hook of the group whose verify stage ran the check.** The check runs in the first matching group that verifies, often a broad one
  registered first, such as a root `/api/*` group. A slice's own group on a narrower path then answered its origin, `429` and `503` refusals but
  never its CSRF refusal. Where the check runs stays first, for the order [`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f holds; only which hook
  answers moved.
- **Defaults that render a fragment or problem+json.** A guard has no page context (§3d), and a generic plain-text answer is correct in front of
  every route. The media are helpers an app chooses.
- **The `RateLimit` and `RateLimit-Policy` headers.** They are an IETF draft, not an RFC, and need a remaining count the binding cannot give.
- **Keeping a reported spent attempt budget at `422`.** Where the visitor is told they are throttled, `422` tells them their input was wrong
  instead. RFC 6585 defines `429` for exactly this case.
- **Answering `429` on the folded primary sign-in path too.** A `429` there would tell an attacker the address has an account, where an
  unknown address gets "that did not match". That is the membership oracle [`AUTH_FLOWS.md`][af-2b] §2b closes, so the folded throttle keeps
  `422`.

---

## 5. Error tiers and how each is handled

### 5b. Unexpected errors — the router error boundary

This tier holds the programming mistakes that the call site cannot recover from. **The app needs no per-route `try/catch`**: the router installs
an error boundary as a global middleware, at two depths: one innermost, one wrapped around the path-scoped guard stack.

<!-- rule:forge-error-response-hardened --> The paths carry different header guarantees, and one entry below is not an error at all:

- **In-chain errors** (thrown by a route handler or route-level middleware) — the innermost `errorBoundary` catches the throw; the response flows
  back out through the path-scoped guards and the outermost `applyHeaders` flush, so error pages carry the consumer's full CSP.
- **Guard errors** (thrown by an `app.use` middleware) — the outer boundary catches them, so the response still reaches `applyHeaders` and carries
  whatever headers were already queued. The guards downstream of the throw never ran, so their headers are not among them. `createSecurityHeaders`
  queues **before** `next()` ([`SECURITY_HARDENING.md`][sh-2a] §2a), so a guard throwing after it still yields a fully hardened error page; a
  guard that queues on the way out — `session`, `flash` — does not, which is what the innermost boundary depth still protects.

**Queued-header precedence** is _last writer wins per name_, and inner middleware queues after outer, so an overlapping name resolves
**inner-wins**. That is distinct from the pending-vs-Response rule below: pending always beats a header the handler baked into its own `Response`.

- **Out-of-chain errors** (thrown in router internals, or by env/config resolution before routing) never reach the consumer's security middleware,
  so the handler emits a self-contained **baseline-hardened 500**:

  | Header | Value |
  | --- | --- |
  | `X-Content-Type-Options` | `nosniff` |
  | `Content-Security-Policy` | `default-src 'none'` |
  | `Referrer-Policy` | `no-referrer` |
  | `X-Request-Id` | this request's id — **only when `createRequestIdMiddleware` already ran** |

  On the in-chain path the boundary leaves off each of the three the chain has already queued, so the queued header alone answers it; a
  baseline `default-src 'none'` never stacks under the consumer's policy. An `onError` page, `createErrorPage` included, gets each of the
  remaining three it does not set itself, so a CSP of its own survives, stacked after a queued one. `createErrorPage` sets
  `default-src 'none'; style-src 'self'`, so its stylesheet loads from the app's own origin. No error path ships an unprotected response.

- **The `404` and, under `methodMismatch: "advertise"`, the `405`** are not errors, but they are forge-built responses carrying the baseline headers
  above. Both are built in-chain — the `405` by the innermost middleware, which replaces the one fetch-router would otherwise return unhardened
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-1e] §1e) — so each leaves off a baseline name the consumer's chain has queued, and the queued header
  answers it. A handler that rewrites `context.url`, in place or by assigning a new `URL`, and returns a `405` gets neither: the
  method-mismatch check refuses the rewrite, and the boundary answers and logs a `500` ([`ROUTING_AND_MIDDLEWARE.md`][ram-3a] §3a).

**Both error pages quote the request id when there is one to quote.** The default page and `createErrorPage` render a short `Reference: <id>` line
from `requestIdCtx`, escaped — the opaque internal identifier [`ERROR_HANDLING.md`][eh-3b] §3b permits, and what a user can paste into a support
ticket. **Neither generates one:** without `createRequestIdMiddleware` there is no id, and the line is omitted. On the out-of-chain path no
middleware ran, so a throw before `createRequestIdMiddleware` carries neither the line nor the header.

- **Cancellation** (the client disconnected before the handler finished) — **not an error.** The boundary checks `request.signal.aborted` first and
  answers a bodyless **499**: no `onError` override is called, no error page is rendered, and nothing is logged — not by the boundary, and not by
  `createRequestLogger`, whose own error record is suppressed on the same condition. There is no client left to receive a page, and a disconnect is
  not a defect to page anyone about. `definePage` and `defineAction` rethrow on the same condition, so neither an `onError` page nor the generic
  fragment is built for a gone client — **this is the one case `defineAction` rethrows** (§5d).

The boundary logs to the request logger when one is on the context. Otherwise it logs to `createApp`'s `logger`: a fixed `Logger`, or
`(env) => Logger` called with the request's env so a throw before the chain reaches the env's channels, and `createLogger("app")` by default.
It includes the escaped `err.message` only in an armed Worker ([armed builds][cf-armed]), whose
`#relax/error-page` module discloses it to both the fallback 500 and `createErrorPage` ([`NAMESPACES.md`][n-5i] §5i). There is no option
and no other switch, so every other build prints the fixed sentence. **The client never receives a stack trace.** Consumers may override the page
with `onError` on `createApp`, `definePage`, or `defineAction`.

**The boundary records; a `createApp` `onError` override renders.** The boundary writes its `Unhandled error` record, carrying
`serializeError(err)` under `thrown`, before it calls the override, so the override owns only the `Response`, and a log call in it records the error
a second time. `onError: createErrorPage(...)` therefore yields exactly one error record.

### 5c. Infrastructure errors — log and fail closed

See [`ERROR_HANDLING.md`][eh-5c] §5c for the tier, the catch-log-`503` rule, and what a log line may and may not carry. What is local: the log goes
through `createLogger` rather than `console`, so a Worker's structured output carries the request context the canon calls for.

**`Network connection lost` is one of these**, not a special case. Cloudflare lists it among the runtime errors a `fetch` or a binding call can
throw ([Workers runtime errors](https://developers.cloudflare.com/workers/observability/errors/)); forge's answer is the same catch-log-`503`.
**Retry is the consumer's decision, never the storage client's.** The D1 client retries only a `transient` failure of a call the consumer marked
`{ idempotent: true }`, with the backoff `D1ClientOptions.retry` tunes; it cannot know on its own whether a call is safe to run twice. The policy is
[`STORAGE_BINDINGS.md`][sb-1g] §1g's.

### 5d. `defineAction` and `definePage` error recovery

`defineAction` centralizes action error handling: an oversized body surfaces **413**, an otherwise unparseable body **400**, validation failures
`renderValidationErrors` (unless `onValidationError` is supplied), and a throw from `handle` a generic **500** fragment logged via
`createLogger("action")` (unless `onError` is supplied).

`definePage` accepts `onError(error, c)`; with no hook the error **re-throws** so the boundary (§5b) handles it.

**The divergence is intentional.** A full-page `definePage` GET is part of a navigable document, so an unhandled failure shall bubble to the
full-page boundary. A `defineAction` HTMX call swaps a fragment into an existing page, so it stays self-contained. The difference is only in what
the client receives, never in whether the error is recorded.

**One error, one record, written by the layer that terminates it.** A `definePage` with no `onError` logs nothing and re-throws — the boundary is
the terminating layer and reports it there, and it stays the one that reports when a `createApp` `onError` renders the answer (§5b). A builder that
recovers the error itself logs it, because the boundary never will: `definePage` with an `onError` at error level, `defineAction` at **warn** when
its `onError` recovers and at error when it renders the generic 500. Every one of those records carries `serializeError(error)`, so the shape is the
same wherever it was written. `createRequestLogger`'s per-request summary is a separate record by design — it carries the `method`, `path` and
`duration` the error record does not.

**A throwing `onError` is attributed to the hook, not folded into the original.** Every hook — `createApp`'s, `definePage`'s and `defineAction`'s —
logs its own failure with the original error alongside it, then falls through as if no hook had been supplied. For `createApp`'s that is a second
record beside the boundary's `Unhandled error`, which was written before the hook ran.

**These hooks are the per-route recovery**, so a route needs no `try/catch` of its own (§5b).

### 5e. Startup invariants — env validation and binding resolvers throw

A missing or malformed binding is a **deployment defect**, not a runtime condition to degrade around. These surfaces `throw` a plain `Error` instead
of returning `Result`:

- `Config.get` and config `resolve` (`config`)
- `validateEnv` and the `validateBindings` middleware (`context`)
- `resolveKVStore`, `resolveD1Client`, `resolveObjectStore` (`storage/*`)
- `Forge.fetch` on a missing `executionCtx` (`app`)

**`Forge.fetch`'s `executionCtx` check is the one that throws out of `fetch` itself.** It is raised before the `try`, so it escapes uncaught and the
runtime renders its own error page rather than the app's — deliberate: the two-argument export form discards every `waitUntil`, and a handled
response would hide a defect that costs the deployment its request logs, its D1 schema observation and its audit writes.

<!-- rule:forge-env-error-format --> The normalized shape is `Invalid environment: <field>: <reason>; …`, and `formatEnvIssues`
(`src/validation/format-issues.ts`, `@internal`) is its one producer, so every failing field reads alike ([`INPUT_VALIDATION.md`][iv-1b] §1b).

**The dividing line: resolving a binding throws ([`BOUNDARIES.md`][b-5a] §5a); operating on a resolved store returns `Result`
([`ERROR_HANDLING.md`][eh-5a] §5a).** See
[`STORAGE_BINDINGS.md`][sb-4a] §4a.

**The free `serveObject(backend, …)` (`storage/r2`) is the one ratified exception to "operating returns `Result`."** It sits on the HTTP boundary
and returns a `Response`, which the handler returns as it is.

**The bound `store.serveObject` is not the exception, and returns `Result<Response>`** — a rejected key and a backend fault are failures, not
rendered ones, and the store's other operations already say so ([`STORAGE_BINDINGS.md`][sb-3b] §3b).

### 5f. Configuration knobs — asserted where they are accepted

A configuration knob is asserted by **the function that accepts it, synchronously, before that function returns** — so a misconfiguration throws in
the same stack frame as the mistake, and a function typed `Promise<Result<…>>` never carries a second failure channel beside its per-request one
([`ERROR_HANDLING.md`][eh-5a] §5a). A misconfiguration is a deployment defect, and belongs with the invariants of §5e.

**The message shapes, which are §5e's normalized shape for this surface:**

    ${operation}: ${knob} is ${value}, below the ${min}-${unit} floor — ${why}.
    ${operation}: ${knob} is ${value}, above the ${max}-${unit} ceiling — ${why}.
    ${operation}: ${knob} is ${value}, which is not a whole number.

`unit` is omitted where the number has none, giving `below the 1 floor`. `why` states the reason the bound exists, not the bound again —
`below a minute a mailed code can lapse before it arrives and is typed`, never `the minimum is 60000`.

**`operation` is the function the consumer called** — `createEmailOtpFactor`, not `auth/passkey`. Helpers wrapping `resolveAuthLimit` take the
label as a parameter and never supply their own (`resolvePasskeyTtlSeconds(operation, requested)`), because the wrapper's name is not one a
consumer has ever typed.

**`createAuthGuards` asserts that its group table covers every route its maps hold**, because a group's stack covers only its own map's direct
leaves and a route outside every group mounts with no guard ([`AUTH_MOUNTING.md`][am-2] §2). The two shapes, each naming the first route found:

```text
createAuthGuards: the route `${map}.${leaf}` (`${pattern}`) sits in `${map}`, which no group in the table names, so it would mount with no guard at all — add a group with `path: [...]` to `groups`, or move the route into a grouped map.
createAuthGuards: the admin route `${map}.${leaf}` (`${pattern}`) falls in group `${map}`, which lists no `require-admin`, so a non-administrator reaches it — move it into a group listing `require-admin`, or set `admitsNonAdmins: true` on `${map}` if non-administrators are meant to.
```

[accessibility-5a]: ../src/ui/design/reference/10-accessibility.md#5a-one-live-region-toast-is-not-one
[af-2b]: ./AUTH_FLOWS.md#2b-what-the-visitor-is-told
[am-1]: ./AUTH_MOUNTING.md#1-the-mount-in-order
[am-2]: ./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[b-5]: ../warden/canon/libs/BOUNDARIES.md#5-security-dependencies-fail-closed
[b-5a]: ../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context
[cf-armed]: ../src/tooling/cf/README.md#running-the-app-locally
[eh]: ../warden/canon/libs/ERROR_HANDLING.md
[eh-1a]: ../warden/canon/libs/ERROR_HANDLING.md#1a-the-unified-result-primitive
[eh-3a]: ../warden/canon/libs/ERROR_HANDLING.md#3a-fragment-versus-full-page
[eh-3b]: ../warden/canon/libs/ERROR_HANDLING.md#3b-what-a-client-never-receives
[eh-5a]: ../warden/canon/libs/ERROR_HANDLING.md#5a-expected-errors--return-result
[eh-5c]: ../warden/canon/libs/ERROR_HANDLING.md#5c-infrastructure-errors--log-and-fail-closed
[iv]: ./INPUT_VALIDATION.md
[iv-1b]: ./INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly
[iv-3a]: ./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[n-5e]: ./NAMESPACES.md#5e-exported-factory-and-type-naming-convention
[n-5i]: ./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[ram]: ./ROUTING_AND_MIDDLEWARE.md
[ram-1e]: ./ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url
[ram-3a]: ./ROUTING_AND_MIDDLEWARE.md#3a-global-vs-route-level-middleware
[ram-3f]: ./ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
[sb]: ./STORAGE_BINDINGS.md
[sb-1g]: ./STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sb-3b]: ./STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend
[sb-4a]: ./STORAGE_BINDINGS.md#4a-resolve-and-validate-are-separate-functions
[sh-2a]: ./SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern
[sh-2d]: ./SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
[sh-3e]: ./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[sh-4e]: ./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[sl-4a]: ./STRUCTURED_LOGGING.md#4a-level-mapping-convention
[tr-3a]: ./TEST_RUNNERS.md#3a-the-encoding-map
[ucr-4a]: ./UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx
