---
title: Application Boundaries
description: "SSR versus browser, middleware ordering and guard placement, validate-at-boundary, no-PII logging, the fail-closed posture, and what a shared cache may store."
defers:
  - warden/canon/apps/APP_ARCHITECTURE.md
  - warden/canon/apps/ERROR_HANDLING.md
  - warden/canon/apps/TESTING.md
---

# Application boundaries

## 1. SSR versus browser — the hard runtime boundary

Browser-only code references `document`, `window` or `localStorage`, none of which exists in a Worker, so importing it from Worker code throws on
the first real request. The import path keeps the boundary:

| Import | Where it may appear |
| --- | --- |
| SSR components, layouts, server-render helpers | Views, controllers, routers |
| The app's browser entry and anything it bundles | Browser only |
| A library's `…/client` subpath or a side-effect controller registration | Browser only |

Everything browser-only is reachable from the one browser entry the asset pipeline bundles, and from nowhere else. A path convention reports a
crossing at review time and in the module graph; a runtime guard reports it inside a live request.

### 1b. Splitting a component across the boundary

Render the markup with the SSR components and wire the behavior from the browser entry. The halves agree through a declared DOM contract
(attribute, scope and selector names), never hand-matched strings. A browser-only import inlined in a view typechecks and passes a test that never
renders in a Worker, then fails in production.

## 2. Middleware ordering and guard placement

### 2a. The global chain order

The chain is a security boundary, and its order is part of it. The composition root
([`APP_ARCHITECTURE.md` §1](./APP_ARCHITECTURE.md#1-the-composition-root)) registers it once:

1. **Request identity**, so every later record correlates.
2. **Security headers**, queued before the downstream chain runs
   ([`ERROR_HANDLING.md` §4b](./ERROR_HANDLING.md#4b-no-error-path-ships-an-unprotected-response)).
3. **Logging**, after identity and around everything else.
4. **Cross-origin policy**, scoped to the path prefix it governs.

### 2b. Guards are declared, never inline

A reviewer answers "which routes are protected" from the chain declaration and the route map, so a guard inside a handler is invisible. Two
declarations count:

- **A guard group on the chain whose paths cover the route** holds §2c steps 1–4, which need only the request, so a hostile request is refused
  before routing.
- **The route's own middleware list** holds step 5, which needs the matched route.

An origin check or address-keyed limit in the route's list runs after CSRF, out of §2c's order. A state-changing route guarded by neither is a
finding without reading the handler; an empty route list under a covering group is not.

### 2c. Guard order within a route

Cheapest and most transport-shaped first:

1. Request shape: method, content type, expected client hints.
2. Origin and cross-origin verification.
3. Rate limit keyed by client address.
4. CSRF verification, which reads the body.
5. The route's checks: identity, then membership by route parameter, then a rate limit keyed by either.

A guard that makes a network call or verifies a signature never runs before
one that only inspects a header.

**Looking up who sent a request is not a check.** A lookup that admits an anonymous visitor may run once step 3 has passed, ahead of CSRF; the
check that refuses one stays at step 5.

### 2d. Rejection status discipline

A policy violation returns `403`, never `400`: `400` means malformed, `403` means forbidden, and conflating them hides an attack among bugs in edge
logs and rate-limit rules.

| Refusal | Status |
| --- | --- |
| Malformed or bot-shaped body | `400` |
| Oversized body | `413` |
| Wrong content type | `415` |
| Failed schema validation | `422` |

### 2e. A route answers only the method it declares

No method override (a `_method` field, an `X-HTTP-Method-Override` header, a query parameter): every guard and cache keyed on the method judged the
one the request arrived with. A `GET` never changes state, because links, prefetches and crawlers send it unasked. A form that cannot send the
route's method posts, and the route accepts `POST`.

## 3. Validate at the boundary

### 3a. The boundary rule

The handler validates all untrusted input before it reaches a service, domain logic or storage, so a service takes typed domain objects. A service
parameter typed as raw form data, a query string or headers is a defect on its face: it makes the boundary unlocatable.

### 3b. Ordered validation steps

A mutating handler rejects cheapest first. It reads the body with a size limit and lets the chain's CSRF check run (§2b). It then verifies a
challenge where configured, schema-parses the whole body and passes the typed output to the service. A declarative handler builder supplies
every step but CSRF from the route's configuration.

### 3c. Trust boundaries on inbound headers

A header is untrusted input. Platform-injected headers (client IP, country, TLS metadata) are trustworthy only when the request provably came
through the edge that sets them. A guard that reads one takes an explicit trust option that defaults to off, because a default of trust is a
spoofing surface in every deployment that never considered it.

## 4. No PII in logs

### 4a. The prohibited field classes

<!-- rule:apps-boundaries-log-pii --> Console output is retained and searchable like persisted storage, so no channel is exempt. The classes:
email addresses, display names and any identifier beyond an opaque request id; passwords, keys, tokens and secrets; request bodies; and the
`Authorization`, `Cookie` and `Set-Cookie` headers. To reference a user while debugging, log an opaque internal id.

<!-- rule:apps-boundaries-log-stack --> A stack embeds argument values and file paths, and a persisted record outlives a console line.

<!-- rule:apps-boundaries-log-redaction --> A hand-rolled deny list beside the default is a second copy free to disagree; a per-channel wrapper may
only be stricter. The default carries only field names safe for every consumer, so extend it with the app's own sensitive keys.

### 4b. Structured fields over string interpolation

<!-- rule:apps-boundaries-log-fields --> A static message stays grep-friendly, and a value interpolated into it is out of every redaction pass's
reach.

```ts
logger.error("contact: process failed", { requestId, error: error.message }); // not `Failed for ${userId}: …`
```

## 5. Security dependencies fail closed

### 5a. Fail closed on missing critical context

When a security-critical dependency is absent, refuse with an error response or a throw; never continue degraded. Every guard rejects on any check
it cannot confirm, with no fallback, retry or skip path. Read a key root through declared config, which throws when it is absent, never a raw
binding behind an `if`. Startup follows the same posture
([`ERROR_HANDLING.md` §5d](./ERROR_HANDLING.md#5d-startup-invariants--config-and-resolvers-throw)).

### 5b. `required: false` — non-security features only

A storage resolver's `required: false` lets a non-security feature, such as a log store, degrade.

<!-- rule:apps-boundaries-required-false --> A dropped log channel is an observability gap; a skipped CSRF check is an integrity breach, and one
option spanning both hides the difference at the call site.

### 5c. No silent error swallowing

Never catch a verification step's exception and continue; catch, log and return a refusal, or let it reach the error boundary as a `500`. A failed
challenge surfaced as an outage gets fixed; one silently bypassed is a control that quietly stopped existing.

### 5d. Recording a fail-open exception

A fail-open exception needs three things. The surface is provably outside the security boundary. The failure degrades presentation, never
authorization. And the app's own record names it (`AGENT_GUIDE.md` §8), which a reviewer reads beside
[`CODE_REVIEW.md` §6](./CODE_REVIEW.md#6-valid-patterns--do-not-flag). An unrecorded exception does not exist, and the next reviewer is right to
flag it.

## 6. Shared caches and per-visitor responses

### 6a. A per-visitor response is never `public`

<!-- rule:apps-boundaries-private-cache --> A shared cache keys on the URL, not the visitor. So a `public` response that reads the session, names
the visitor or sets a cookie is served to the next visitor. The library demotes `public` beside a `Set-Cookie`, but a response that only reads the
session is invisible to that check. So the author makes the claim and the reviewer tests it.
