---
title: Error Handling
description: "The one Result primitive, how failures cross a layer boundary, the fragment-versus-page rendering decision, and the error taxonomy."
defers:
  - warden/canon/shared/CODE_RULES.md
  - warden/canon/apps/BOUNDARIES.md
  - warden/canon/apps/APP_ARCHITECTURE.md
---

# Error handling

## 1. Predictable failures return a `Result`

### 1a. The unified `Result` primitive

There is one result primitive, `@y-core/forge/result`; an application never redefines it. Any function that can fail predictably (a service call,
a parse, a lookup) returns it.

<!-- rule:apps-error-handling-one-failure-field --> A second field such as `errors` or `reason` leaves two half-honored conventions.

<!-- rule:apps-error-handling-result-literal --> `ok` and `err` are the documented exception to the `create*` naming rule
([`CODE_RULES.md` §1d](../shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors)): they construct values, not configured objects.

### 1b. Narrowing a result

Narrow with one `if (!r.ok)` guard and return early, which keeps the happy path at the left margin.

<!-- rule:apps-error-handling-no-cast-after-check --> Reaching for `as` means the guard is written in a shape the compiler cannot follow.

### 1c. Domain aliases narrow the failure type

A domain alias such as `ValidationResult` or `GuardResult` narrows only the failure type. Keep a validation result's per-field messages as a list,
so a response can surface every failing field at once.

## 2. Failures crossing a layer boundary

A function that can fail never returns `T | null` or `T | undefined`: the caller cannot tell "not found" from "malformed" from "binding missing".
And `??` turns the failure into a default. `undefined` stays right for a legitimately optional value. Nothing throws across a layer boundary except
a programming defect (§5b) or a startup invariant (§5d), because a throw is invisible in the signature its caller reads.

<!-- rule:apps-error-handling-service-returns-result --> The service reports what happened and the handler decides what the user sees, so a second
route can present the same failure differently. This is the error-path half of
[`APP_ARCHITECTURE.md` §2c](./APP_ARCHITECTURE.md#2c-no-layer-skipping).

## 3. Rendering a failure to a client

What the client does with the response decides its shape, not the error's severity. A response swapped into an existing page is a fragment
targeting the element the client asked to replace, so the page and the user's input survive. A response that is the navigation is a full page with
the app's full header policy.

<!-- rule:apps-error-handling-status-on-builder --> A renderer returns markup and the status belongs to the HTTP response, so one renderer
serves every status.

<!-- rule:apps-error-handling-no-stack-to-client --> A stack names internal paths, module structure and often argument values. A guard reason code
tells a probing client which check failed. An external service's raw exception message embeds URLs, keys and account ids. Neither reaches the
client. A message
derived from an exception is allowed only in a development build, through a relaxation module the build selects
([`APP_ARCHITECTURE.md` §1c](./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects)), and is escaped like any input.

## 4. Fail-closed posture on the error path

### 4b. No error path ships an unprotected response

An error response carries the same hardening as a success response, since an error page is the response most likely to hold
attacker-influenced content. Headers queued before calling downstream still reach a page a later throw produces, while middleware that queues on
the way out adds nothing to it ([`BOUNDARIES.md` §2a](./BOUNDARIES.md#2a-the-global-chain-order)). A throw before routing, such as config
resolution, gets the library's baseline-hardened response instead.

## 5. Error tiers and how each is handled

### 5a. Expected errors — user input and business rules

A missing field, a malformed email or a duplicate submission is a predictable outcome, not an exception. Return a `Result` and render it from the
handler (§3); never throw, and never log it at error level, where user-generated noise drowns the real signal.

### 5b. Unexpected errors — programming defects

A type error, a null dereference or an unreachable branch reached propagates to the error boundary, which answers a `500` that exposes nothing and
logs the stack. A defensive catch turns a loud, fixable failure into a quiet one in an unknown half-executed state. The one throw application code
owns is a caller's contract violation, such as an argument shape the function forbids.

### 5c. Infrastructure errors — external service failures

An upstream `5xx`, a storage timeout or an unreachable verification endpoint is caught at the service call site. Log it at error level with the
request id, the service, the operation and sanitized identifiers, never user content
([`BOUNDARIES.md` §4](./BOUNDARIES.md#4-no-pii-in-logs)).

<!-- rule:apps-error-handling-infrastructure-503 --> `500` says fix the code; `503` says retry or check the dependency.

### 5d. Startup invariants — config and resolvers throw

A missing or malformed binding is a deployment defect, so config access, environment validation and binding resolvers throw rather than return a
`Result`. Resolving a binding throws; an operation on a resolved store returns a `Result`, because its failure is per-request and often handleable.
Environment failures throw the shared formatter's one normalized message, never a per-call-site one.
