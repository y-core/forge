---
title: Library Boundaries
description: "The recurring boundary rulings: SSR versus browser, transport versus application security, validate-at-boundary, no-PII logging, and fail-closed."
defers:
  - warden/canon/libs/NAMESPACE_DESIGN.md
  - warden/canon/libs/ERROR_HANDLING.md
  - warden/canon/libs/TESTING.md
---

# Library boundaries

## 1. SSR versus browser — the hard runtime boundary

Browser-only exports reference `document`, `window` and `localStorage`, none of which exists in a Worker. Importing one from Worker-executed code
throws at runtime, with no DOM to degrade to.

### 1a. What may be imported where

Every published subpath sits in exactly one tier, legible from the path alone:

| Subpath shape | Where it may be imported |
| --- | --- |
| A component, chrome, or server-render namespace | Worker-safe — SSR views, handlers, routers |
| A `…/client` namespace | **Browser only** — the bundled client entry and code it bundles |
| A `…/*/client` side-effect registration entry | **Browser only** — controller and scope registration |
| A vendored browser bundle | **Browser only** — a side-effect import, no exported surface |

**The boundary is kept by import path, not a runtime guard.** A guard reports the violation inside a live request; a path shows it at review, and
in the module graph whether or not the code path runs.

### 1b. Splitting a component across the boundary

Render a component's markup from the SSR namespace and wire its behavior from the bundled client entry.

<!-- rule:libs-boundaries-split-contract --> A contract published as data turns a renamed attribute into a type error in both halves; a string
spelled on each side fails silently in the browser.

<!-- rule:libs-boundaries-client-import --> Such an import typechecks and passes a unit test, then fails in production on the first request.

## 2. Transport versus application security layer

**A security namespace is strictly transport-layer**: it acts on the raw request and response before application logic runs, and knows nothing of
users, sessions or application state.

### 2a. What belongs at the transport layer

The list is closed; each item reads or writes only the HTTP envelope:

- HTTP security headers and CSP nonce injection
- CORS policy
- origin and cross-origin verification
- request rate limiting
- request identity
- content-type enforcement on incoming requests

### 2b. What does not

| Concern | Correct home |
| --- | --- |
| CSRF token minting and verification | a form-parsing namespace — it reads the body |
| Session management and cookie storage | a session namespace |
| Authentication — JWT, OAuth, magic links, login | a dedicated identity namespace |
| Permissions and RBAC | the same identity namespace |
| Timing-safe comparison and other primitives | a sealed-internal crypto module |
| Input sanitization and schema validation | the form-parsing and validation namespaces |

A feature that reads session data or user identity belongs in a higher-level namespace, however short the code.

### 2c. Why identity is application-layer

A transport guard is a pure function of the request, testable against a hand-built `Request` with no session or user fixture. It also keeps "what
can reject this request before the handler" readable in one namespace.

CSRF runs in the chain like a transport guard yet lives with the form namespace (§2b): placement in the chain and ownership of the code are
separate questions.

## 3. Validate at the boundary

### 3a. The boundary rule

<!-- rule:libs-boundaries-typed-service-input --> The handler is the last point where raw input has one owner; a check placed later covers only
the callers that pass through it.

A service signature accepting `FormData` or `Record<string, string>` is therefore a defect on its face.

### 3b. Ordered validation steps

A mutating handler validates in this order, each step cheaper than the next and rejecting what the next would otherwise parse:

1. **Read the body with a size limit.** An unbounded read is a denial-of-service surface.
2. **Verify CSRF** in the middleware chain, before the handler is entered.
3. **Where configured, verify the CAPTCHA or challenge.**
4. **Parse the whole body against the schema**, producing typed output or an issue list.
5. **Pass the typed output to the service.**

A declarative handler builder supplies steps 1, 3, 4 and 5 from configuration. CSRF stays middleware, where a reader auditing the route map sees
it.

### 3c. Trust boundaries on inbound headers

**A request header is untrusted input.** A platform-injected header, such as client IP or country, is trustworthy only when the request provably
came through the edge that sets it.

A namespace that reads such a header exposes trust as an explicit option that defaults to not trusting. A default of trust is a silent spoofing
surface in every deployment that never thought about it.

## 4. No PII in logs

### 4a. The prohibited field classes

<!-- rule:libs-boundaries-log-pii --> Console output is retained and searchable like a persisted channel, so no channel is exempt.

These classes are never in a log record:

- email addresses, display names, or any user identifier beyond an opaque request id
- passwords, API keys, tokens, or secrets
- request body content
- the credential headers `Authorization`, `Cookie` and `Set-Cookie`

To reference a user, log an opaque internal id that cannot be reverse-mapped without database access. A persisting channel also strips stack
traces by default, since a stack embeds argument values and paths.

**Redact every channel by default, once, logger-wide, before the fan-out.** A per-channel opt-in is the configuration nobody writes, which is how
the leak happens. An application gets two controls, add a field class or allow one back, plus one greppable literal that disables the pass. A
per-channel wrapper may tighten the floor, never relax it.

### 4b. Structured fields over string interpolation

<!-- rule:libs-boundaries-log-fields --> A static message stays greppable and the fields stay filterable. Interpolation also puts a sensitive
value inside one opaque string that no redaction pass can reach.

## 5. Security dependencies fail closed

### 5a. Fail closed on missing critical context

<!-- rule:libs-boundaries-fail-closed --> A guard skipped for want of its key looks, from outside, exactly like a guard that passed.

```ts
// BAD — the guard is skipped when the signing key is absent
if (signingKey) await verifyRequest(c);

// GOOD — refuse rather than degrade
if (!signingKey) return new Response("Service Unavailable", { status: 503 });
await verifyRequest(c, signingKey);
```

This covers authentication tokens, signing keys and origin-validation secrets. At startup, a missing binding is a deployment defect, so its
resolver throws (`ERROR_HANDLING.md` §5d).

### 5b. `required: false` — non-security features only

A storage resolver's `required: false` option degrades gracefully for a non-security feature, such as a log store whose absence drops one channel.

<!-- rule:libs-boundaries-required-false --> A dropped log channel is an observability gap; a bypassed CSRF check is an integrity breach. One
option spanning both would hide that difference at the call site.

### 5c. Recording a fail-open exception

A fail-open behavior is occasionally correct: a class-name conflict resolver meeting an unknown utility cannot refuse without breaking every
consumer. **An exception holds only when all three are true:**

- the surface is provably outside the security boundary;
- the open failure degrades presentation, never authorization;
- the exception is written into the owning `docs/` document and listed in `CODE_REVIEW.md` §6.

An exception that is not written down does not exist, and the next reviewer is right to flag it.
