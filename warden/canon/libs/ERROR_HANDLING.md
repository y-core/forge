---
title: Error Handling
description: "The one Result primitive and its narrowing rule, how failures cross module and HTTP boundaries, the fail-closed posture, and the error taxonomy."
defers:
  - warden/canon/shared/CODE_RULES.md
  - warden/canon/libs/BOUNDARIES.md
  - warden/canon/libs/TESTING.md
---

# Error handling

## 1. Predictable failures return a `Result`

### 1a. The unified `Result` primitive

There is exactly one result primitive, published from one namespace and discriminated on `ok`. **Return it from any function that can fail
predictably.** The repository's `docs/` error-handling document names its subpath.

<!-- rule:libs-error-handling-alias-reuses-result --> Every alias then keeps the one failure field, `error`; a second field name is how a codebase
ends up with half-honored conventions.

<!-- rule:libs-error-handling-result-literal --> `ok()` and `err()` are the documented exception to the `create*` rule
(`NAMESPACE_DESIGN.md` §4a), because they construct values, not configured objects.

### 1b. Narrowing a result

Narrow with one `if (!r.ok)` guard and return early, keeping the happy path at the left margin. **A cast after the guard is a defect**: rewrite
the guard in a shape the compiler can follow.

### 1c. Domain aliases narrow the failure type

A domain alias narrows only the failure type `E`. A validation result carries one formatted message per failing field, so a response can show
every failure at once. A guard result serves predicate checks with no success value, such as origin or CSRF.

## 2. Failures crossing a module boundary

### 2a. Never return a bare nullable

A public function that can fail does not return `T | null` or `T | undefined`. Its caller cannot tell "not found" from "malformed", and `??`
turns the failure into a default. `undefined` stays correct for a legitimately optional value.

### 2b. Never throw across a namespace boundary

A throw is invisible in a signature, so a caller gets no compiler pressure to handle it. The exceptions are programming errors (§5a) and startup
invariants (§5d), which no caller could handle.

## 3. Rendering a failure to a client

### 3a. Fragment versus full page

**What the client will do with the response decides its shape, not the error's severity.** A response swapped into an existing page is a
fragment, so the page survives. A response that is the navigation is a full page with the application's full header policy.

Set the status on the response builder, not the renderer, so one renderer serves every status.

### 3b. What a client never receives

- **A stack trace**, under any flag or header: it names internal paths and often argument values.
- **A guard reason code**: it tells an attacker which check failed.
- **An internal identifier**, unless it is opaque and safe to quote, such as a request id.

A message derived from an exception is sent only under an explicit debug predicate, HTML-escaped, since it may embed the client's own input.

## 4. Fail-closed posture on the error path

`BOUNDARIES.md` §5 owns the fail-closed rule. On the error path, **an error response carries the hardening a success response would.**

An error thrown inside the middleware chain unwinds through whatever queues security headers. One thrown outside it, in router internals or config
resolution, does not, so its handler emits a self-contained baseline: no sniffing, a maximally restrictive content policy, no referrer.

A queued header beats one a handler baked into its own `Response`, or a handler could downgrade the application's policy. An error page is the
response most likely to carry attacker-influenced content.

## 5. Error tiers and how each is handled

### 5a. Expected errors — return `Result`

Validation failures, missing resources and business-rule violations are expected outcomes. **Services return `Result<T, E>` and handlers render
the failure; neither throws.**

The one throw in this tier is a programming error, such as an argument shape the contract forbids. Middleware meant to degrade gracefully
returns rather than throws (`BOUNDARIES.md` §5b).

### 5b. Unexpected errors and the error boundary

**An application writes no per-route `try/catch`**: the router installs error boundaries at more than one depth, and the repository's `docs/`
names each depth's guarantee.

The boundary logs every error with structured context and no PII (`BOUNDARIES.md` §4); §3b governs what it sends.

### 5c. Infrastructure errors — log and fail closed

An external service failure is expected sometimes, but the user cannot act on it. **Catch it, log the service, operation and sanitized
identifiers, and return `503`.**

### 5d. Startup invariants — resolvers throw

A missing or malformed binding is a deployment defect, so environment validation, config access and binding resolvers throw a plain `Error`.
**Resolving a binding throws; operating on a resolved store returns `Result`**, because resolution fails identically for every request.

Environment and config failures throw one normalized shape from a shared formatter, since deployment is where a developer meets them most.

An HTTP-boundary method whose whole job is producing a `Response` may return one instead. That is a ratified exception recorded in the owning
`docs/` document, not a license to widen the rule.
