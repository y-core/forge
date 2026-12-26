---
title: Forge Error Contracts
description: "The published Result signatures, the render/htmx fragment renderers, the guard refusal contract, and the router error boundary's header guarantees."
audience: consumer
defers:
  - warden/canon/libs/ERROR_HANDLING.md
  - warden/canon/libs/BOUNDARIES.md
  - docs/INPUT_VALIDATION.md
  - docs/ROUTING_AND_MIDDLEWARE.md
  - docs/STORAGE_BINDINGS.md
---

# Forge error contracts

## 1. Predictable failures return a `Result`

### 1a. One `Result` primitive and its helpers

forge has one result primitive, `Result<T, E>` from `@y-core/forge/result`. `src/result/mod.ts` holds every signature, and `src/result/README.md`
shows them in use. Its one failure field is `error`, which every domain alias reuses.

`ok()` and `err()` are the one exception to the `create*` factory-naming rule
([`NAMESPACES.md`](./NAMESPACES.md#5e-exported-factory-and-type-naming-convention) §5e), because they construct values, not configured objects.

### 1c. `GuardResult` and `ValidationResult` domain aliases

`ValidationResult`'s `error` is a list of per-field messages, never one collapsed `Error`, so `renderValidationErrors` (§2) shows every failing
field at once.

`GuardResult` is for a predicate check with no success value, such as origin, CSRF or Turnstile. Its reason code is a server diagnostic, never sent
to a client ([`ERROR_HANDLING.md`](../warden/canon/libs/ERROR_HANDLING.md#3b-what-a-client-never-receives) §3b).

## 2. Fragment renderers (`render/htmx` namespace)

Each renderer returns `SafeHtml`, never a `Response` or a full document. The status goes on `createFragmentResponse`, which owns the `content-type`.

### 2a. `renderError` — error fragment

`renderError` is for a single-message failure with no field attribution. Its banner carries `ANNOUNCE_FAILURE_ATTR`, so forge's client runtime
announces it and an app announces none of `defineAction`'s `413`, `400` and `500` fragments itself
([`10-accessibility.md`](../src/ui/design/reference/10-accessibility.md#5a-one-live-region-toast-is-not-one) §5a). `defineAction`'s `500` also
carries `FAILURE_FRAGMENT_HEADER`, so the client runtime swaps it like a 4xx
([`UI_CLIENT_RUNTIME.md`](./UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx) §4a).

### 2d. Fragment options and escaping

`FragmentOptions` controls presentation only, and every class value in it is escaped before interpolation.

<!-- rule:forge-htmx-success-attr-literal --> `renderSuccess` checks `successAttr` only against the HTML identifier form and inserts it verbatim as
an attribute name. That check bounds the name's shape and says nothing about where the name came from.

## 3. `createHtmlResponse`, `html` tag, and `escapeHtml`

`createHtmlResponse` (`@y-core/forge/http`) is the full-page return and adds the DOCTYPE; a partial uses `createFragmentResponse`. The `html` tag,
`markSafeHtml` and `escapeHtml` are `@y-core/forge/html`'s.

### 3b. `html` tagged template

<!-- rule:forge-jsx-over-html-tag --> A component's props and children are type-checked, and a template's markup is not. The tag checks only what it
escapes, so a misspelt attribute or an unclosed element in its literal text ships as written.

### 3c. `escapeHtml` where nothing auto-escapes

<!-- rule:forge-rawhtml-escaped --> The JSX runtime and the `html` tag auto-escape, so a string on those paths needs no `escapeHtml`. `markSafeHtml`
and raw concatenation skip that pass, so the escape is the caller's.

A URL attribute value takes `sanitizeUrl`, not `escapeHtml`
([`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization) §2d). The encoding map a test asserts against is
[`TEST_RUNNERS.md`](./TEST_RUNNERS.md#3a-the-encoding-map) §3a's.

### 3e. One refusal contract for every guard

A guard refuses in plain text; a handler refuses in markup. A guard runs before any handler and stands in front of API and HTML routes alike, so it
knows no shell or render mode. A rendered document there would be a guess. An app that wants a fragment or JSON answers through the hook below.
Without forge's client runtime, htmx discards a guard's plain text
([`UI_CLIENT_RUNTIME.md`](./UI_CLIENT_RUNTIME.md#4a-which-responses-swap-html-4xx-and-marked-5xx) §4a).

**Every refusal, its default answer and its log line.** The hook receives the app context and a `Refusal` narrowed by `guard`
(`src/context/types.ts`). The default body applies where no hook answers. The log line is written once, at `warn` for a 4xx or a `maintenance`
refusal and `error` for any other 5xx ([`STRUCTURED_LOGGING.md`](./STRUCTURED_LOGGING.md#4a-level-mapping-convention) §4a):

| `guard` | Status | Reason | Default answer | Log line |
| --- | --- | --- | --- | --- |
| `csrf` | `403` | a token failure; `unbound-subject`; `no-policy` (no `csrf` policy) | `Forbidden` | `security.csrf.refused` |
| `csrf` | `413` / `400` | `too-large` / `unreadable-body` | `Payload Too Large` / `Bad Request` | `security.csrf.refused` |
| `origin` | `403` | the `OriginRefusal`, from every origin guard and the WebSocket upgrade check | `Forbidden` | `security.origin.refused` |
| `rate-limit` | `429` | none; carries `retryAfter` where the period is known | `Too many requests. Please try again later.` | `security.rate-limit.refused`, collapsed |
| `rate-limit` | `503` | `binding-absent`, `key-failed`, `binding-failed` | `Service Unavailable` | `security.rate-limit.refused` |
| `admin` | `403` | none | `Forbidden`; problem+json in a `json` group | `security.admin.refused` |
| `maintenance` | `503` | none; carries `retryAfter` | `Down for maintenance. Please try again later.` | `security.maintenance.refused`, collapsed |
| `auth` | `503` | `unavailable`: a session or factor store could not be read | `Service Unavailable`; a `json` group answers JSON and asks no hook | `security.auth.refused`; none for a `json` group |
| `step-up` | `403` | `stale`, with `returnTo` | a `303` to the step-up page; `403` JSON in a `json` group | none |

A missing session slot is not a refusal: it throws, and the error boundary answers `500` (§5b). A `step-up` refusal asks only `requireFreshStepUp`'s
own `onRefuse`, so a chain hook never replaces its redirect.

<!-- rule:forge-refusal-reason-not-sent --> A reason names the check that failed, which is what a client probing the guard wants to learn. No
default puts it in a body or a header, and a hook that echoes it breaks
[`ERROR_HANDLING.md`](../warden/canon/libs/ERROR_HANDLING.md#3b-what-a-client-never-receives) §3b.

**Which hook answers.** `applyMiddlewareChain` takes `onRefuse` once, and a guard group may declare its own for the stages it expands. A hook that
returns `undefined` declines, and the refusal falls outward from the stage's hook through its group's and the chain's to the default answer. The
chain publishes its hook on the request, so a guard with no hook of its own answers through it. `src/app/middleware-chain.refusal.test.ts`,
`src/app/middleware-chain.test.ts` and `src/security/refusal.test.ts` pin the order. A path that answers its CSRF refusal its own way needs a group
that verifies it ([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once) §3f).

**The hook picks the representation, never the outcome.** It has no `next`: it answers the refusal's status in another medium, or redirects to a
remedy page ([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1). forge ships two hooks. `refuseAsFragment` is a panel for the
announcer that carries `FAILURE_FRAGMENT_HEADER` and retargets under htmx. `refuseAsProblem` is RFC 9457 problem+json with no `detail`. Every
`json`-medium group of `createAuthGuards` answers with `refuseAsProblem`, so a JSON client never receives plain text it cannot parse.

**A `429` carries `Retry-After` and nothing else about the limit.** Its value is the binding's `period`, read from wrangler's `ratelimits` entry
([`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit) §4e), and forge sets it unless the answer already has one. A
limiter with no published period sends none rather than a guess. `RateLimit` and `RateLimit-Policy` are not sent, because they need a remaining
count the binding cannot give.

**The refusal line carries** `refusedBy`, `status`, `refusal` (the reason), `routePattern`, `requestId` and, where a failure caused it, `thrown`. It
never carries a token, a session id, a client address or a rate-limit key. Identical `429` and `maintenance` lines collapse per guard instance
within a window, and the next line written carries the count.

**An open page that fails during maintenance answers the maintenance refusal, never a `500`**, because its store may be mid-migration. An app whose
build throws answers the same `503` on every path, from the default text, because no chain exists to hold a hook (§5b).

**An attempt budget is not a rate limit.** A rate limit is the Workers binding `createRateLimiter` spends; an attempt budget is `auth`'s D1 counter
on codes and passwords. A spent budget the visitor is told about answers `429` on the same re-rendered page, with `Retry-After` from the factor's
`attemptWindowMs` where it reports one ([`ERROR_HANDLING.md`](../warden/canon/libs/ERROR_HANDLING.md#3a-fragment-versus-full-page) §3a). Where the
primary sign-in path folds the throttle into "that did not match", it keeps `422`, because a distinct status would reopen the membership oracle
([`AUTH_FLOWS.md`](./AUTH_FLOWS.md#2b-what-the-visitor-is-told) §2b).

**The statuses are fixed, so a client may branch on them.** Each `503` goes through the hook and never becomes a `500`. An origin mode for callers
that are not browsers is [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when) §3e's.

## 5. Error tiers and how each is handled

### 5b. Unexpected errors — the router error boundary

The router installs an error boundary at two depths, so a route needs no `try/catch`: one innermost, and one around the path-scoped guard stack.

<!-- rule:forge-error-response-hardened --> Each path an error takes keeps the hardening it can reach:

- **A handler or route-middleware throw** is caught innermost, and the response flows back out through the guards and the header flush, so the error
  page carries the consumer's full CSP.
- **A guard throw** is caught by the outer boundary and carries the headers already queued, not those of the guards after it.
  `createSecurityHeaders` queues before `next()` ([`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern) §2a),
  so a throw after it is still hardened.
- **An out-of-chain throw**, in router internals or env resolution, never reaches the consumer's middleware, so the answer is a self-contained `500`
  carrying the baseline set `src/app/hardened-response.ts` owns. The boundary leaves off a baseline name the chain already queued, so the baseline
  CSP never stacks under the consumer's.
- **A failed app build** under `createWorkerModule` is an out-of-chain throw, so it carries the same baseline. It answers `500`, or the
  maintenance `503` while `MAINTENANCE_MODE` is set (§3e), and logs the error either way. The build is synchronous, because a request cannot await a
  promise another request started.
- **The `404` and an advertised `405`** are not errors, but they carry the same baseline
  ([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url) §1e).
- **A canceled request** is not an error. Once the running handler settles, the boundary answers a bodyless `499`, calls no `onError` and logs
  nothing, because no client is left to read a page. The router waits for that handler, so pass `request.signal` to work that should stop. A form
  or webhook body that stops arriving counts as a canceled request even where the runtime leaves `request.signal` unaborted, so the CSRF check
  refuses nothing.
- **A body `parseFormData` refuses** is the submission's fault. Thrown past a handler that catches nothing, it answers a plain `400`, or `413` over
  the cap, calls no `onError` and writes no error record. No other error's `status` is read.

**The client never receives a stack trace.** The error message reaches the page only in an armed Worker, through `#relax/error-page`
([`NAMESPACES.md`](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax) §5i). Both error pages quote the request id where
`createRequestIdMiddleware` ran, as the opaque identifier
[`ERROR_HANDLING.md`](../warden/canon/libs/ERROR_HANDLING.md#3b-what-a-client-never-receives) §3b permits.

**The boundary records; a `createApp` `onError` renders.** The boundary writes its `Unhandled error` record before it calls the override, so a log
call in the override records the error a second time. Forge's own `500` page answers when the override throws or returns no usable `Response`, and
a second record names why. A `Response` kept at module scope is unusable from its second use, because its body was already sent. A supplied logger
that throws moves the record to the console and never replaces the answer.

### 5c. Infrastructure errors — log and fail closed

The tier and its catch-log-`503` rule are
[`ERROR_HANDLING.md`](../warden/canon/libs/ERROR_HANDLING.md#5c-infrastructure-errors--log-and-fail-closed) §5c's; the log goes through
`createLogger`, never `console`. Retry is the consumer's decision, never the storage client's. The D1 client retries only a call marked
`{ idempotent: true }`, because only the caller knows a call is safe to run twice
([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary) §1g).

### 5d. `defineAction` and `definePage` error recovery

`defineAction` answers every failure itself, with a fragment; `definePage` with no `onError` re-throws to the boundary. A page is a navigable
document, so its failure belongs to the full-page boundary; an action swaps a fragment into a page that already exists, so it stays self-contained.

**One error, one record, written by the layer that terminates it.** A re-throwing `definePage` logs nothing, because the boundary will. A builder
that recovers the error logs after `onError` returns, because the boundary never will, and logs at `warn`, because the client received a
normal response. Every such record carries `serializeError(error)`. A throwing `onError` is logged
as the hook's own failure, with the original beside it, and the builder falls through as if no hook were supplied.

### 5e. Startup invariants — env validation and binding resolvers throw

A missing or malformed binding is a deployment defect, not a runtime condition to degrade around. These surfaces throw a plain `Error` instead of
returning a `Result`:

- `Config.get` and config `resolve` (`config`)
- `validateEnv` and the `validateBindings` middleware (`context`)
- `resolveKVStore`, `resolveD1Client` and `resolveObjectStore` (`storage/*`)
- `Forge.fetch` on a missing `executionCtx` (`app`)

`Forge.fetch`'s check throws out of `fetch` itself, uncaught, because the two-argument export form discards every `waitUntil`. A handled response
would hide a defect that costs the deployment its request logs and its audit writes.

<!-- rule:forge-env-error-format --> `formatEnvIssues` (`src/validation/format-issues.ts`) is the one producer of the `Invalid environment:` shape,
so every failing field reads alike ([`INPUT_VALIDATION.md`](./INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly) §1b).

Resolving a binding throws ([`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context) §5a); operating on a
resolved store returns a `Result` ([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#4a-resolve-and-validate-are-separate-functions) §4a). The free
`serveObject(backend, …)` is the one exception: it sits on the HTTP boundary and returns a `Response`. The bound `store.serveObject` returns
`Result<Response>` ([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend) §3b).

### 5f. Configuration knobs — asserted where they are accepted

The function that accepts a knob asserts it synchronously, before it returns. A misconfiguration then throws in the stack frame of the mistake, and
a function typed `Promise<Result<…>>` never carries a second failure channel. The messages take this shape:

```text
${operation}: ${knob} is ${value}, below the ${min}-${unit} floor — ${why}.
${operation}: ${knob} is ${value}, above the ${max}-${unit} ceiling — ${why}.
${operation}: ${knob} is ${value}, which is not a whole number.
```

`unit` is omitted where the number has none. `why` states the reason the bound exists, never the bound again. `operation` is the function the
consumer called, such as `createEmailOtpFactor`: a helper wrapping `resolveAuthLimit` takes it as a parameter, because the helper's name is not one
a consumer has typed.

A table that leaves a route unguarded is a knob too: `createAuthGuards` throws at registration on the first such route, naming it and the fix
([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards) §2).
