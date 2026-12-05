---
title: Library Boundaries
description: "The recurring boundary rulings: SSR versus browser, transport versus application security, validate-at-boundary, no-PII logging, and fail-closed."
---

# Library boundaries

> Owns the boundaries that every namespace is judged against. Each is a rule about _where_ a concern is allowed to live, not about how to
> implement it — the owning document supplies the mechanism, this one supplies the line.
>
> Reader: a contributor who decides where a concern lives in the library, or who reviews that decision.
>
> Defers to: [`NAMESPACE_DESIGN.md`][nd-3] §3 for the leaf/integration split these boundaries are enforced within; [`ERROR_HANDLING.md`][eh-1] §1
> for the `Result` primitive §5 relies on; [`TESTING.md`][t-5] §5 for the tests each boundary requires.

---

## 0. Quick Reference

- §1 SSR versus browser — the hard runtime boundary: kept by import path, not a runtime check
- §1a What may be imported where: the subpath tiers
- §1b Splitting a component across the boundary: markup here, behavior there
- §1c Why a path convention, not a guard: the failure mode each catches
- §2 Transport versus application security layer: what a security namespace may know
- §2a What belongs at the transport layer: the closed list
- §2b What does not: identity, sessions, permissions
- §2c Why identity is application-layer: composability and the test cost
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
- §5c Recording a fail-open exception: how the rare carve-out is ratified

---

## 1. SSR versus browser — the hard runtime boundary

**Browser-only exports run only in the browser, after the page is delivered.** They reference `document`, `window`, and `localStorage`, none of
which exists in a Worker. **Importing one from Worker-executed code throws at runtime** — there is no DOM to degrade to.

### 1a. What may be imported where

The boundary is kept by **import path**. Every published subpath sits in exactly one tier, and the tier is legible from the path without opening the
module:

| Subpath shape | Where it may be imported |
| --- | --- |
| A component, chrome, or server-render namespace | Worker-safe — SSR views, handlers, routers |
| A `…/client` namespace | **Browser only** — the bundled client entry and code it bundles |
| A `…/*/client` side-effect registration entry | **Browser only** — controller and scope registration |
| A vendored browser bundle | **Browser only** — a side-effect import, no exported surface |

Each namespace's README says which tier it is on; this section owns only the rule that the tier is a property of the path.

### 1b. Splitting a component across the boundary

**When a component needs both SSR markup and client behavior, render the markup from the SSR namespace and wire the behavior from the bundled
client entry.**

<!-- rule:libs-boundaries-split-contract --> Published as pure data, the contract turns a renamed attribute into a type error in both halves
at once. A string spelled on each side keeps compiling when one side changes, and fails silently in the browser.

<!-- rule:libs-boundaries-client-import --> A browser-only import outside a client entry typechecks, passes a unit test that never renders in a
Worker, and fails in production on the first request.

### 1c. Why a path convention, not a guard

A runtime guard would report the violation at the moment it is least recoverable — inside a live request, after the route matched. The path
convention reports it at review time, to a reader who can see both the import and the file it sits in.

The convention also survives bundling. A guard fires only when it runs; an import that should never have crossed the tier is visible in the
module graph whether or not the code path executes.

---

## 2. Transport versus application security layer

**A security namespace is strictly transport-layer.** It operates on the raw HTTP request and response, before any application logic runs, and it
**does not know about users, sessions, or application state**.

### 2a. What belongs at the transport layer

The list is closed. Each item reads or writes the HTTP envelope and nothing else:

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

Each namespace's README says which concerns it owns; this table owns only which side of the line a concern falls on.

**Any feature that requires reading session data or user identity belongs in a higher-level namespace.** Adding one to the security namespace is a
layering violation even when the code is short and the import resolves.

### 2c. Why identity is application-layer

The split is held for the consequences that follow from it:

- **Composability.** A transport guard is a pure function of the request. It can be unit-tested against a hand-built `Request` with no storage
  binding, no session, and no user fixture. The moment it reads identity, every test of it needs an authenticated world.
- **Auditability.** A reviewer auditing "what can reject this request before the handler runs" reads one namespace. Identity checks scattered into
  transport code make that list unknowable.

CSRF is the boundary case: it is a _transport_ guard by placement in the middleware chain — it rejects before the body's contents
matter — but it lives with the form namespace because it reads a body field. Placement in the chain and ownership of the code are different
questions.

---

## 3. Validate at the boundary

### 3a. The boundary rule

<!-- rule:libs-boundaries-typed-service-input --> The handler is the last point at which raw input has one locatable owner. Past it, a value
travels through services, domain logic and storage, and a check placed anywhere along that path covers only the callers that pass through it.

The corollary makes the rule enforceable: a service signature that accepts `FormData` or `Record<string, string>` is a defect on its face, because
it makes the boundary unlocatable.

### 3b. Ordered validation steps

This is the canonical sequence for a mutating handler. **The order is the rule** — each step is cheaper than the one after it, and each rejects a
class of request the next would otherwise have to parse:

1. **Read the body with a size limit.** An unbounded read is a denial-of-service surface.
2. **Verify CSRF** in the middleware chain, so it rejects before the handler is entered at all.
3. **Where configured, verify the CAPTCHA or challenge.**
4. **Parse the whole body against the schema**, producing typed output or an issue list.
5. **Pass the typed output to the service.**

Steps 1–3 reject invalid requests before schema validation runs; steps 4–5 produce the typed domain object services consume.

**A declarative handler builder should supply steps 1, 3, 4 and 5 from configuration**, so a route names its schema and its guard fields and nothing
else. Step 2 stays middleware, because a transport guard belongs in the chain where a reader auditing the route map can see it.

### 3c. Trust boundaries on inbound headers

**A request header is untrusted input until something makes it otherwise.** Platform-injected headers — client IP, country, TLS metadata — are
trustworthy only when the request provably arrived through the platform edge that sets them; a direct-to-origin request can carry any value a client
chose.

**A namespace that reads such a header exposes the trust decision as an explicit option**, and the option defaults to _not trusting_. A default of
trust is a silent spoofing surface in every deployment that has not thought about it, which is most of them.

---

## 4. No PII in logs

### 4a. The prohibited field classes

<!-- rule:libs-boundaries-log-pii --> Console output is retained and searchable exactly as a persisted channel is, so no channel is exempt.

These classes are never present in a log record:

- Email addresses, display names, or any user identifier beyond an opaque request id
- Passwords, API keys, tokens, or secrets
- Request body content — it may carry passwords, national identifiers, or free-text PII
- Headers that carry credentials: `Authorization`, `Cookie`, `Set-Cookie`

Where a handler references a user for debugging, `libs-boundaries-log-pii` leaves it one identifier: an **opaque internal id** that cannot be
reverse-mapped without database access.

A persisting channel additionally strips stack traces by default — a stack embeds argument values and file paths, and a persisted log is a
longer-lived artifact than a console line.

**Redact every channel by default, and make the relaxation the visible thing.** A per-channel opt-in is the shape that produced the leak this rule
exists to stop, because it is configuration nobody has to write. Apply the policy once, logger-wide, before the channel fan-out, so no channel is
dirtier than another and an internal logger the application never configures is covered too; give an application two controls — add a field class,
allow a specific one back — and one greppable literal that turns the pass off. A per-channel wrapper may **tighten** what one sink keeps, never
relax the floor.

### 4b. Structured fields over string interpolation

<!-- rule:libs-boundaries-log-fields --> The message is a static, grep-friendly label; variable data belongs in the fields object where it can be
filtered independently. The rule is also a PII control: interpolation is how a sensitive value ends up adjacent to a benign one inside a single
opaque string that no redaction pass can reach into.

---

## 5. Security dependencies fail closed

### 5a. Fail closed on missing critical context

<!-- rule:libs-boundaries-fail-closed --> A guard skipped for want of its key looks, from outside, exactly like a guard that passed: the request
proceeds, the response is ordinary, and nothing records that the check never ran.

```ts
// BAD — the guard is skipped entirely when the signing key is absent
if (signingKey) await verifyRequest(c);

// GOOD — refuse rather than degrade
if (!signingKey) return new Response("Service Unavailable", { status: 503 });
await verifyRequest(c, signingKey);
```

This covers authentication tokens, signing keys, and origin validation secrets: an absent binding returns `503`.

The same posture governs startup: a missing or malformed binding is a **deployment defect**, not a runtime condition to degrade around, so a binding
resolver throws rather than returning a `Result` ([`ERROR_HANDLING.md`][eh-5d] §5d).

### 5b. `required: false` — non-security features only

A storage resolver accepts a `required: false` option for graceful degradation. **It is scoped to non-security features only** — a log store, say,
whose absence drops one log channel rather than any check.

<!-- rule:libs-boundaries-required-false --> The asymmetry is deliberate: a dropped log channel is an observability gap; a bypassed CSRF check is
an integrity breach. A single option name spanning both would make the difference invisible at the call site, which is exactly where it needs to be
visible.

### 5c. Recording a fail-open exception

A fail-open behavior is ratifiable, and occasionally correct. For example, a class-name conflict resolver that meets an unrecognized utility has no
safe way to refuse: refusing would break every consumer for a token the resolver merely did not know about.

**A fail-open exception holds only when all three of these are true:**

- The surface is provably outside the security boundary.
- The open failure degrades presentation and never authorization.
- The exception is written into the owning `docs/` document and listed in [`CODE_REVIEW.md`][cr-6] §6, so a reviewer meets it as a known
  pattern rather than as a finding.

**An exception that is not written down does not exist**: the next reviewer is right to flag it.

[cr-6]: ./CODE_REVIEW.md#6-valid-patterns--do-not-flag
[eh-1]: ./ERROR_HANDLING.md#1-predictable-failures-return-a-result
[eh-5d]: ./ERROR_HANDLING.md#5d-startup-invariants--resolvers-throw
[nd-3]: ./NAMESPACE_DESIGN.md#3-classifying-a-namespace-as-leaf-or-integration
[t-5]: ./TESTING.md#5-security-test-requirements
