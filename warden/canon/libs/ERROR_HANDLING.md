---
title: Error Handling
description: "The one Result primitive and its narrowing rule, how failures cross module and HTTP boundaries, the fail-closed posture, and the error taxonomy."
---

# Error handling

> Owns the `Result` primitive, its domain aliases, and the error taxonomy every namespace classifies against. Other documents link here rather than
> restating the primitive.
>
> Reader: a contributor about to write a function that can fail, or a response that reports a failure.
>
> Defers to: [`CODE_RULES.md`][cr-2b] §2b for per-route recovery hooks; [`BOUNDARIES.md`][b-5] §5 for the fail-closed posture;
> [`BOUNDARIES.md`][b-3] §3 for the validation pipeline that produces a validation failure; [`TESTING.md`][t-5] §5 for the tests an
> error path requires.

---

## 0. Quick Reference

- §1 Predictable failures return a `Result`: the single failure channel and its constructors
- §1a The unified `Result` primitive: one primitive, one failure field, constructed not literalled
- §1b Narrowing a result: the single guard and the early return
- §1c Domain aliases narrow the failure type: shapes that narrow only the failure type
- §2 Failures crossing a module boundary: what a public signature may say
- §2a Never return a bare nullable: why `null | T` loses the reason
- §2b Never throw across a namespace boundary: the caller cannot see it
- §3 Rendering a failure to a client: fragment, page, and what is never sent
- §3a Fragment versus full page: the swap target decides
- §3b What a client never receives: stacks, reason codes, internal identifiers
- §4 Fail-closed posture on the error path: the pointer, and the baseline-hardened error response
- §4a Where the posture is owned: the single home for the rule
- §4b No error path ships an unprotected response: the out-of-chain baseline
- §5 Error tiers and how each is handled: expected, unexpected, and infrastructure failures
- §5a Expected errors — return `Result`: return it, never throw
- §5b Unexpected errors and the error boundary: depth and header guarantees
- §5c Infrastructure errors — log and fail closed: log with context, then refuse
- §5d Startup invariants — resolvers throw: operations still return a `Result`

---

## 1. Predictable failures return a `Result`

### 1a. The unified `Result` primitive

There is exactly **one** result primitive, published from a single namespace, discriminated on an `ok` boolean. The repository's own
error-handling document in `docs/` names where its signatures live and the subpath they are imported from; this section carries only the rules
they obey.

**Return `Result` from any function that can fail predictably.**

<!-- rule:libs-error-handling-alias-reuses-result --> `Result`'s type owns the shape; **every domain alias reuses its one failure field, `error`**,
because a second one is how a codebase ends up with half-honored conventions.

<!-- rule:libs-error-handling-result-literal --> `ok()` and `err()` are the one documented exception to the `create*` naming rule
([`NAMESPACE_DESIGN.md`][nd-4a] §4a): they construct values, not configured objects.

### 1b. Narrowing a result

**Narrow with a single `if (!r.ok)` guard and return early.** Chaining by early return keeps the happy path at the left margin; nesting does not.
After the guard, the success branch is narrowed by the discriminant alone.

**A cast after a `Result` check is a defect**: it means the guard was written in a shape the compiler cannot follow, and the fix is to rewrite the
guard.

### 1c. Domain aliases narrow the failure type

A domain alias narrows **only** the failure type `E`; the `ValidationResult` and `GuardResult` declarations own their shapes.

**A validation result carries a flat list of already-formatted messages, one per failing field**, never a single `Error`, so a response can surface
every failing field at once.

**A guard result is for predicate checks that produce no success value** — origin, CSRF, challenge verification.

**Never echo a guard's reason code to a client**: it names which check failed, which is exactly what an attacker probes for.

---

## 2. Failures crossing a module boundary

### 2a. Never return a bare nullable

**A public function that can fail does not return `T | null` or `T | undefined`**: its caller cannot tell "not found" from "malformed" from "the
binding was missing", and it invites `??`, which turns a failure into a default.

`undefined` remains correct for a value that is _legitimately optional_, where absence is not a failure and carries no reason worth reporting.

### 2b. Never throw across a namespace boundary

**A throw is invisible in a signature.** A caller reading the type learns nothing about it, gets no compiler pressure to handle it, and discovers it
in production. Within a single module a throw caught two lines later is a control-flow choice; across a published boundary it is a missing part of
the contract.

The exceptions are programming errors (§5a) and startup invariants (§5d). Both are conditions no caller could have handled.

---

## 3. Rendering a failure to a client

### 3a. Fragment versus full page

**What the client receives is decided by what it will do with the response, not by the severity of the error.**

- A response that will be **swapped into an existing page** returns a _fragment_ — partial HTML with no document wrapper — so the surrounding page
  survives.
- A response that **is** the navigation returns a _full page_, with the document wrapper and the application's full header policy.

**Set the status on the response builder, not on the renderer.** A renderer returns markup; a status is a property of the HTTP response, and
splitting them means one renderer serves every status instead of one renderer per status.

### 3b. What a client never receives

**A client never receives a stack trace**, in production, behind a header, or as a one-off: a stack names internal paths, module structure, and
often argument values.

**A client never receives a guard reason code** (§1c). **A client receives an internal identifier only when it is opaque and deliberately safe to
expose**, such as a request id a user can quote in a support ticket.

An error message derived from an exception is permitted **only under an explicit debug predicate**, and it is HTML-escaped on the way out like any
other untrusted string — the message may embed input the client itself supplied.

---

## 4. Fail-closed posture on the error path

### 4a. Where the posture is owned

[`BOUNDARIES.md`][b-5] §5 owns the fail-closed rule, the `required: false` asymmetry, and the conditions under which a fail-open exception
may be ratified; this section owns only what is specific to the _error path_.

### 4b. No error path ships an unprotected response

**An error response carries the same hardening a success response would**, and where it cannot, it carries a self-contained baseline instead.

The distinction is depth. An error thrown _inside_ the middleware chain unwinds through the chain, so the response still reaches whatever queues
security headers. An error thrown _outside_ it — in router internals, or during config resolution before routing — never reaches the application's
middleware. So the handler emits its own **baseline-hardened** response: no sniffing, a maximally restrictive content policy, no referrer.

**A pending queued header always beats one the handler baked into its own `Response`** — otherwise a handler could silently downgrade the
application's policy. The repository's own error-handling document in `docs/` states the precedence rule among queued headers and the exact
baseline header set.

**An error page is the response most likely to be rendered with attacker-influenced content**, so it is the response where a missing header
policy costs the most.

---

## 5. Error tiers and how each is handled

### 5a. Expected errors — return `Result`

Expected errors are predictable outcomes of valid interactions: validation errors, not-found resources, business rule violations. They are not
exceptional.

**Return `Result<T, E>` from service and utility functions**, and a rendered failure from handlers, **never a `throw`**, which hides the error path
from the type system.

The one throw that belongs in this tier is a **programming error**: an argument shape the API contract forbids, an invariant a caller violated. That
is a bug being surfaced, not a runtime condition being handled, and no caller could have done anything with a `Result` for it.

**Never throw from middleware whose whole purpose is to degrade gracefully** — a non-security feature that cannot reach its binding returns rather
than throwing ([`BOUNDARIES.md`][b-5b] §5b).

### 5b. Unexpected errors and the error boundary

Unexpected errors are mistakes that cannot be recovered at the call site. **The application needs no per-route `try/catch`**: the router installs an
error boundary as middleware at more than one depth. A route-handler throw and an application-guard throw unwind through different amounts of the
chain, and so carry different headers. The repository's own error-handling document in `docs/` names the depths and the guarantee each one
gives.

The portable consequence: **middleware that queues headers before calling next still protects an error page; middleware that queues on the way out
does not**, because the guards downstream of a throw never ran.

The boundary **logs** every error it catches, with a structured context and no PII ([`BOUNDARIES.md`][b-4] §4). §3b governs what it
_sends_.

### 5c. Infrastructure errors — log and fail closed

External service failures sit between expected and unexpected: the call is expected to fail sometimes, but the user cannot act on the specific
error.

**Catch, log with context, return `503`.**

Log enough to diagnose — service, operation, sanitized identifiers — and never user-supplied content that may carry PII.

### 5d. Startup invariants — resolvers throw

A missing or malformed binding is a **deployment defect**, not a runtime condition to degrade around. These surfaces `throw` a plain `Error` rather
than returning `Result`: environment validation, config access, and request-time binding resolvers.

**The dividing line: resolving a binding throws; operating on a resolved store returns `Result`.** Resolution failure is unrecoverable and identical
for every request; an operation failure is per-request and often handleable.

**Environment and config failures throw one normalized shape**, produced by a shared formatter rather than hand-rolled per call site — otherwise
the one error a developer sees most often during deployment is the one with the least consistent text.

**An HTTP-boundary method may return a `Response` instead**, where its entire job is to produce one and the caller hands its return value straight
back. That is a ratified exception, recorded in the owning `docs/` doc, not a license to widen the rule.

[b-3]: ./BOUNDARIES.md#3-validate-at-the-boundary
[b-4]: ./BOUNDARIES.md#4-no-pii-in-logs
[b-5]: ./BOUNDARIES.md#5-security-dependencies-fail-closed
[b-5b]: ./BOUNDARIES.md#5b-required-false--non-security-features-only
[cr-2b]: ../shared/CODE_RULES.md#2b-per-route-recovery-hooks
[nd-4a]: ./NAMESPACE_DESIGN.md#4a-factory-and-accessor-verbs
[t-5]: ./TESTING.md#5-security-test-requirements
