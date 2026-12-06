---
title: Application Boundaries
description: "SSR versus browser, middleware ordering and guard placement, validate-at-boundary, no-PII logging, the fail-closed posture, and what a shared cache may store."
---

# Application boundaries

> Owns the boundaries every request path is judged against. Each is a rule about _where_ a concern is allowed to live, not how to implement it
> — the owning document supplies the mechanism, this one supplies the line.
>
> Reader: a developer who writes or reviews an application's request path.
>
> Defers to: [`APP_ARCHITECTURE.md`][aa-2] §2 for the layer stack these boundaries sit inside; [`ERROR_HANDLING.md`][eh-1] §1 for the `Result`
> primitive §5 relies on; [`TESTING.md`][t-5] §5 for the tests each boundary requires; [`AGENT_GUIDE.md`][ag-8a] §8a for the normative
> words.

---

## 0. Quick Reference

- §1 SSR versus browser — the hard runtime boundary: kept by import path, not a runtime check
- §1a What may be imported where: the tiers
- §1b Splitting a component across the boundary: markup here, behavior there
- §1c Why a path convention, not a guard: the failure mode each catches
- §2 Middleware ordering and guard placement: the chain is the security boundary
- §2a The global chain order: identity, headers, logging, policy
- §2b Guards are declared, never inline: a covering chain group, or the route's middleware list
- §2c Guard order within a route: cheapest and most transport-shaped first, the chain's before the route's
- §2d Rejection status discipline: what each refusal returns
- §2e A route answers only the method it declares: no override, no state-changing GET
- §3 Validate at the boundary: untrusted input stops at the handler
- §3a The boundary rule: services receive typed domain objects
- §3b Ordered validation steps: reject cheaply before parsing expensively
- §3c Trust boundaries on inbound headers: a header is input until proven otherwise
- §4 No PII in logs: what a log record may never carry
- §4a The prohibited field classes: the enumerated ban
- §4b Structured fields over string interpolation: static messages, filterable data
- §5 Security dependencies fail closed: a missing security dependency is an error, never a downgrade
- §5a Fail closed on missing critical context: absent binding means refuse
- §5b `required: false` — non-security features only: the deliberate asymmetry
- §5c No silent error swallowing: a caught exception is not a passed check
- §5d Recording a fail-open exception: how the rare carve-out is ratified
- §6 Shared caches and per-visitor responses: what a cache may store for everyone
- §6a A per-visitor response is never `public`: `public` means identical for every reader

---

## 1. SSR versus browser — the hard runtime boundary

**Browser-only code runs only in the browser, after the page is delivered.** It references `document`, `window`, and `localStorage`, none of which
exists in a Worker. **Importing it from Worker-executed code throws at runtime** — there is no DOM to degrade to.

### 1a. What may be imported where

The boundary is kept by **import path**, and the tier is legible from the path without opening the module:

| Import | Where it may appear |
| --- | --- |
| SSR components, layouts, server-render helpers | Worker-safe — views, controllers, routers |
| The application's own browser entry and anything it bundles | **Browser only** |
| A library's `…/client` subpath, or a side-effect controller registration | **Browser only** |

The application's browser entry is a single module the asset pipeline bundles. **Everything browser-only shall be reachable from it and from nowhere
else.**

### 1b. Splitting a component across the boundary

**When a component needs both SSR markup and client behavior, render the markup with the SSR components and wire the behavior from the browser
entry.** The two halves agree through a declared DOM contract — attribute names, scope names, selectors — rather than hand-matched strings.

**Never inline a browser-only import in a view or a controller**: it typechecks, passes a test that never renders in a Worker, and fails on the
first real request, which is the mistake the path convention makes visible.

### 1c. Why a path convention, not a guard

A runtime guard reports the violation at the moment it is least recoverable — inside a live request, after the route matched. The path convention
reports it at review time, to a reader who can see both the import and the file it sits in.

The convention also survives bundling: an import that should never have crossed the tier is visible in the module graph whether or not the code path
executes.

---

## 2. Middleware ordering and guard placement

### 2a. The global chain order

**The middleware chain is a security boundary, and its order is part of the boundary.** The global chain is registered once, in the composition root
([`APP_ARCHITECTURE.md`][aa-1b] §1b), in this order:

1. **Request identity** — a request id, so every later record and error can be correlated.
2. **Security headers** — queued _before_ the downstream chain runs, so a later throw still yields a hardened error page
   ([`ERROR_HANDLING.md`][eh-4b] §4b).
3. **Logging** — after identity, so the id is available; around everything, so failures are recorded.
4. **Cross-origin policy** — scoped to the path prefix it applies to, never applied globally by accident.

**Middleware that queues on the way out is not a substitute for one that queues on the way in.** The difference is invisible on a successful request
and decisive on a failing one.

### 2b. Guards are declared, never inline

**A route's guards shall be declared where a reviewer auditing the routes can see them, never inline inside the handler.** Two declarations count,
and each holds what it can check:

- **A guard group on the middleware chain whose paths cover the route** holds the checks that need nothing but the request: its shape, its origin,
  a rate limit keyed by client address, and the CSRF verification after them. They run before routing, so a hostile request is refused before a
  route is matched.
- **The route's own middleware list** holds the checks that need the route matched: the identity check, a membership check reading the route's
  parameters, and a rate limit keyed by that identity or parameter.

An origin check or an address-keyed limit placed in the route's middleware list runs after the chain's CSRF verification, out of §2c's order; it
belongs in a covering group. An inline guard is invisible to anyone auditing the chain declaration and the route map, which are the artifacts a
reviewer reads to answer "which routes are protected".

The corollary: **a state-changing route that neither a covering guard group nor its own middleware list guards is a finding on its face**, without
reading the handler at all. The chain declaration and the route's binding are read together; an empty middleware list under a covering group is
not a finding.

### 2c. Guard order within a route

Order guards **cheapest and most transport-shaped first**, so a hostile request is refused before anything expensive runs:

1. **Request-shape guards** — method, content type, expected client hints.
2. **Origin and cross-origin verification.**
3. **Rate limiting** keyed by client address.
4. **CSRF verification** — it reads the body, so it comes after the shape checks that make a body worth reading.
5. **The route's own checks** — identity, then membership, then a rate limit keyed by either.

Steps 1 to 4 are the covering guard groups', in the chain's order; step 5 is the route's middleware list (§2b). A guard that performs a network call
or a cryptographic verification shall not run before one that inspects a header.

### 2d. Rejection status discipline

**A policy violation shall return `403`, not `400`.** The distinction is load-bearing for edge logging and for rate-limit rules: `400` says the
client sent something malformed, `403` says the client sent something it was not allowed to send, and conflating them makes an attack
indistinguishable from a bug.

The other refusals return these statuses:

| Refusal | Status |
| --- | --- |
| A malformed or bot-shaped body | `400` |
| An oversized body | `413` |
| A wrong content type | `415` |
| A failed schema validation | `422` |

Consistency here is what makes a fail-case test assertable ([`TESTING.md`][t-5] §5).

### 2e. A route answers only the method it declares

**A state-changing handler shall be reached by its own method and by no other.** A method override — a `_method` form field, an
`X-HTTP-Method-Override` header, a query parameter — lets a request arrive as one method and be routed as another, while every guard that keys on
the method, and every cache that stores by it, judged the method the request arrived with.

**A `GET` shall not change state.** It is the method a link, a prefetch and a crawler send without asking anyone, so a write behind it is a write
any page on the web can trigger. An HTML form that cannot send the method a route wants posts, and the route accepts `POST`; the method shall not be
rewritten before routing.

---

## 3. Validate at the boundary

### 3a. The boundary rule

**All untrusted input shall be validated at the boundary — the handler — before it reaches services, domain logic, or storage**, so a service
receives typed domain objects and never raw form data, query strings or headers.

The corollary is what makes the rule enforceable: **a service signature that accepts raw form data is a defect on its face**, because it makes the
boundary unlocatable. Type the parameter to the domain shape and validation has nowhere to hide.

### 3b. Ordered validation steps

The canonical sequence for a mutating handler. **The order is the rule** — each step is cheaper than the next, and each rejects a class of request
the next would otherwise have to parse:

1. **Read the body with a size limit.** An unbounded read is a denial-of-service surface.
2. **CSRF verification** — already applied by the chain (§2b), so it rejects a request before the handler is entered.
3. **Challenge or CAPTCHA verification**, where configured.
4. **Schema parse** of the whole body, producing typed output or an issue list.
5. **Pass the typed output to the service.**

**A declarative handler builder should supply steps 1, 3, 4 and 5 from configuration**, so a route names its schema and its guard fields and nothing
else. Step 2 stays in the chain, because a transport guard belongs where a reader auditing the routes can see it.

### 3c. Trust boundaries on inbound headers

**A request header is untrusted input until something makes it otherwise.** Platform-injected headers — client IP, country, TLS metadata — are
trustworthy only when the request provably arrived through the platform edge that sets them; a direct-to-origin request can carry any value a client
chose.

**Where a guard reads such a header, the trust decision shall be an explicit option that defaults to not trusting.** A default of trust is a silent
spoofing surface in every deployment that has not thought about it, which is most of them.

---

## 4. No PII in logs

### 4a. The prohibited field classes

<!-- rule:apps-boundaries-log-pii --> Console output is retained and searchable exactly as persisted storage is, so no channel is exempt.

No log record carries these field classes:

- Email addresses, display names, or any user identifier beyond an opaque request id
- Passwords, API keys, tokens, or secrets
- Request body content — it may carry passwords, national identifiers, or free-text PII
- Headers that carry credentials: `Authorization`, `Cookie`, `Set-Cookie`

Where a handler references a user for debugging, use an **opaque internal id** that cannot be reverse-mapped without database access.

<!-- rule:apps-boundaries-log-stack --> A stack embeds argument values and file paths, and a persisted record is a far longer-lived
artifact than a console line.

<!-- rule:apps-boundaries-log-redaction --> A relaxation is an allowed-back field class or the opt-out that disables the pass. A hand-rolled deny
list reimplementing the default beside it is a second copy free to disagree with it. A per-channel wrapper holds one sink to a **stricter** standard
than the default, never a looser one.

**A default set is not §4a compliance, and the application owns the gap.** A platform carries only the field names it can name for every consumer,
so one that collides with a general-purpose key is left to the application that knows its own fields are spelled that way. Extending the default is
the sanctioned mechanism: it adds rather than restates, so the two cannot disagree.

### 4b. Structured fields over string interpolation

<!-- rule:apps-boundaries-log-fields --> The message is a static, grep-friendly label; variable data belongs in the fields object where it can be
filtered independently. This is also a PII control: interpolation is how a sensitive value ends up inside a single opaque string that no redaction
pass can reach into.

```ts
// BAD: interpolating values into a message string
logger.error(`Failed to process request for ${userId}: ${error.message}`)

// GOOD: structured key-value fields on the record
logger.error("contact: process failed", { requestId, error: error.message })
```

---

## 5. Security dependencies fail closed

### 5a. Fail closed on missing critical context

**When a security-critical dependency is absent, refuse immediately**, with an error response or a throw, never continue with degraded behavior.

```ts
// BAD — reads a raw binding, and silently skips CSRF when the key is absent
const key = c.env.APP_KEY_A;
if (key) await verifyCsrf(c, await importKeyRing([key]));

// GOOD — fail closed: APP_KEY is a declared key root read through `secret()`, so config access throws when it is absent
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));
applyMiddlewareChain(app, { csrf: { ring: (bindings) => importKeyRing(appKeys.get(bindings).appKey), subject: "session" } });
```

**Every guard shall reject on any check it cannot confirm** — no fallback, no retry, no skip path.

The same posture governs startup — a missing or malformed binding is a **deployment defect**, so config access and binding resolution shall throw
rather than default ([`ERROR_HANDLING.md`][eh-5d] §5d).

### 5b. `required: false` — non-security features only

A storage resolver accepts a `required: false` option for graceful degradation. **It is scoped to non-security features only** — a log store, say,
whose absence drops one log channel rather than any check.

<!-- rule:apps-boundaries-required-false --> The asymmetry is deliberate: a dropped log channel is an observability gap, bypassed CSRF is an
integrity breach. A single option name spanning both would make the difference invisible at the call site, the one place it is meant to show.

### 5c. No silent error swallowing

**Never catch an exception from a verification step and continue**; the permitted shape is to catch, **log**, and **return a refusal**.

```ts
// WRONG — swallows the error and silently succeeds
try {
  await verifyChallenge(token);
} catch {
  // continue anyway
}
```

If verification throws unexpectedly, let it reach the error boundary and become a `500`. **A failed challenge surfaced as a 500 is strictly better
than one silently bypassed**: the first is an outage that gets fixed, the second is a control that quietly stopped existing.

### 5d. Recording a fail-open exception

A fail-open behavior is occasionally correct, and is ratifiable. **A fail-open exception shall meet all of these conditions:** the surface is
provably outside the security boundary; the open failure degrades presentation and never authorization; and the exception is written into the
application's `docs/` and listed in [`CODE_REVIEW.md`][cr-6] §6, so a reviewer meets it as a known pattern rather than as a finding.

**An exception that is not written down does not exist.** The next reviewer is right to flag it, and the argument starts again from scratch.

---

## 6. Shared caches and per-visitor responses

### 6a. A per-visitor response is never `public`

<!-- rule:apps-boundaries-private-cache --> That covers a response that reads the session, names the signed-in visitor, or sets a cookie. A shared
cache keys on the URL rather than on the visitor, so a `public` per-visitor response is served to the next visitor who asks for the same URL — one
visitor's page, token or cookie handed to another.

**`public` is a claim that the response is identical for every reader**, and shall be written only where that holds. The library may enforce part of
it — demoting `public` on a response that sets a cookie — but a response that reads the session and sets nothing is invisible to that check, so the
claim stays the author's to make and the reviewer's to test.

[aa-1b]: ./APP_ARCHITECTURE.md#1b-createapp-runs-steps-in-fixed-order
[aa-2]: ./APP_ARCHITECTURE.md#2-the-layer-stack
[ag-8a]: ../shared/AGENT_GUIDE.md#8a-normative-words-and-their-meanings
[cr-6]: ./CODE_REVIEW.md#6-valid-patterns--do-not-flag
[eh-1]: ./ERROR_HANDLING.md#1-predictable-failures-return-a-result
[eh-4b]: ./ERROR_HANDLING.md#4b-no-error-path-ships-an-unprotected-response
[eh-5d]: ./ERROR_HANDLING.md#5d-startup-invariants--config-and-resolvers-throw
[t-5]: ./TESTING.md#5-security-and-fail-closed-expectations
