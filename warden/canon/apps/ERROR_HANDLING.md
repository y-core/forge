---
title: Error Handling
description: "The one Result primitive, how failures cross a layer boundary, the fragment-versus-page rendering decision, and the error taxonomy."
---

# Error handling

> Owns the `Result` primitive, the rendering decision for a failed request, and the error taxonomy every layer classifies against. Other documents
> link here rather than restating them.
>
> Reader: a developer who writes code that can fail, or decides what a failed request renders, in an application.
>
> Defers to: [`CODE_RULES.md`][cr-2b] §2b for per-route recovery hooks; [`BOUNDARIES.md`][b-5] §5 for the fail-closed posture;
> [`BOUNDARIES.md`][b-2d] §2d for rejection status discipline; [`APP_ARCHITECTURE.md`][aa-2] §2 for the layers a failure crosses.

---

## 0. Quick Reference

- §1 Predictable failures return a `Result`: the single failure channel and its constructors
- §1a The unified `Result` primitive: `Result<T,E>`, `ok`/`err`, `captureResult`, `convertToError`
- §1b Narrowing a result: the single guard and the early return
- §1c Domain aliases narrow the failure type: shapes that narrow only the failure type
- §2 Failures crossing a layer boundary: what each layer may return
- §2a Never return a bare nullable: why absence loses the reason
- §2b Services return results, not responses: rendering is the handler's
- §2c Never throw across a layer boundary: the caller cannot see it
- §3 Rendering a failure to a client: fragment, page, and what is never sent
- §3a Fragment versus full page: the swap target decides
- §3b What a client never receives: stacks, reason codes, internal detail
- §3c Status codes are part of the contract: pointer to the discipline
- §4 Fail-closed posture on the error path: the pointer, and the protected error response
- §4a Where the posture is owned: the single home for the rule
- §4b No error path ships an unprotected response: chain depth and headers
- §5 Error tiers and how each is handled: expected, unexpected, and infrastructure failures
- §5a Expected errors — user input and business rules: predictable outcomes, not exceptions
- §5b Unexpected errors — programming defects: let them reach the boundary, then fix them
- §5c Infrastructure errors — external service failures: log with the request id, then fail closed
- §5d Startup invariants — config and resolvers throw: resolving a binding throws, operating on a store returns

---

## 1. Predictable failures return a `Result`

### 1a. The unified `Result` primitive

There is exactly **one** result primitive. Take it from the shared library; do not redefine it per application:

```ts
import { ok, err, captureResult, convertToError, type Result } from "@y-core/forge/result";
```

`Result`'s type declaration owns its shape. **Return `Result` from any function that can fail predictably** — a service call, a parse, a lookup.

<!-- rule:apps-error-handling-one-failure-field --> A second field, such as `errors`, `reason` or `message`, leaves two half-honored
conventions.

<!-- rule:apps-error-handling-result-literal --> `ok` and `err` are the one documented exception to the `create*` naming rule
([`CODE_RULES.md`][cr-1d] §1d): they construct values, not configured objects.

### 1b. Narrowing a result

**Narrow with a single `if (!r.ok)` guard and return early.** Chaining by early return keeps the happy path at the left margin; nesting does not.

```ts
const parsed = validateContact(formData);
if (!parsed.ok) return createFragmentResponse(renderValidationErrors(parsed.error), 422);
const contact = parsed.data; // narrowed — no cast
```

<!-- rule:apps-error-handling-no-cast-after-check --> The discriminant exists so the narrowing is free; reaching for `as` means the guard was
written in a shape the compiler cannot follow.

### 1c. Domain aliases narrow the failure type

A domain alias narrows **only** the failure type; `ValidationResult`'s and `GuardResult`'s declarations own their shapes. **Never collapse a
validation result's per-field messages into one error**, because the list lets a response surface every failing field at once.

**Never echo a guard's reason code to a client**: it names the check that failed, which is what a probing client tries to learn.

---

## 2. Failures crossing a layer boundary

### 2a. Never return a bare nullable

**A function that can fail shall not return `T | null` or `T | undefined`**: its caller cannot tell "not found" from "malformed" from "the binding
was missing", and it invites `??`, which turns a failure into a default.

`undefined` remains correct for a value that is _legitimately optional_, where absence is not a failure and carries no reason worth reporting.

### 2b. Services return results, not responses

<!-- rule:apps-error-handling-service-returns-result --> A service reports what happened; the handler decides what the user sees. One that takes
the handler's job is unusable from a second route that would present the same failure differently.

This is the error-path half of the layer rule in [`APP_ARCHITECTURE.md`][aa-2c] §2c, and it fails the same way: the first reuse reveals it.

### 2c. Never throw across a layer boundary

**A throw is invisible in a signature.** A caller that reads the type learns nothing about it and gets no compiler pressure to handle it. The
caller discovers it in production.

The exceptions are programming errors (§5b) and startup invariants (§5d). No caller could have handled either condition.

---

## 3. Rendering a failure to a client

### 3a. Fragment versus full page

**What the client will do with the response decides what it receives. The severity of the error does not.**

- A response the client will **swap into an existing page** returns a _fragment_ — partial markup with no document wrapper — so the surrounding page
  survives and the user keeps their input.
- A response that **is** the navigation returns a _full page_, with the document wrapper and the application's full header policy.

<!-- rule:apps-error-handling-status-on-builder --> A renderer returns markup; the status is a property of the HTTP response. Splitting
them means one renderer serves every status instead of one renderer per status.

**A fragment shall target the element the client asked it to replace**, because one rendered into the wrong target looks like it worked.

### 3b. What a client never receives

<!-- rule:apps-error-handling-no-stack-to-client --> A stack names internal paths, module structure and often argument
values.

**A client never receives a guard reason code** (§1c) **or a raw exception message from an external service.** Such a message routinely embeds
request URLs, keys and account identifiers.

A message derived from an exception is permitted **only in a development build**, through a relaxation module the build selects
([`APP_ARCHITECTURE.md`][aa-1c] §1c) rather than a runtime flag. That message is escaped on output like any other untrusted string, because it may
embed input the client itself supplied.

### 3c. Status codes are part of the contract

[`BOUNDARIES.md`][b-2d] §2d owns which status each class of refusal returns. It is cited rather than restated because a fail-case test
asserts the exact number ([`TESTING.md`][t-5] §5), and two copies of a status table is how that test starts asserting the wrong one.

---

## 4. Fail-closed posture on the error path

### 4a. Where the posture is owned

[`BOUNDARIES.md`][b-5] §5 owns the fail-closed rule, the `required: false` asymmetry, the no-silent-swallowing rule, and the conditions
under which a fail-open exception may be ratified. This section restates none of it and owns only what is specific to the error path.

### 4b. No error path ships an unprotected response

**An error response shall carry the same hardening a success response would, or else a self-contained baseline.**

The distinction is chain depth. An error thrown _inside_ the middleware chain unwinds through it, so the response still reaches whatever queues
security headers. An error thrown _outside_ it — during config resolution, before routing — never reaches the application's middleware, so the
platform handler emits a **baseline-hardened** response: no sniffing, a maximally restrictive content policy, no referrer.

This is why the global chain queues headers **before** calling downstream ([`BOUNDARIES.md`][b-2a] §2a). Middleware that queues on the way
out contributes nothing to a response that never comes back through it.

**An error page is the response most likely to be rendered with attacker-influenced content**, so a missing header policy does the most harm there.

---

## 5. Error tiers and how each is handled

### 5a. Expected errors — user input and business rules

Expected errors are predictable outcomes of valid interactions: a missing required field, a malformed email, a message below the minimum length, a
duplicate submission. **They are not exceptional and shall not be logged at error level.** They are user-generated, and logging them at error level
drowns the signal that matters.

**Return a `Result` from the validating or deciding function and render the failure from the handler (§3a), never throw**: a throw hides the
error path from the type system.

### 5b. Unexpected errors — programming defects

Unexpected errors are programming defects: type errors, null dereferences, unreachable branches actually reached. **Let them propagate.**
The framework's error boundary catches them, returns a `500` that exposes nothing (§3b), and logs them at error level with a stack.

**Do not handle them defensively in application code**: a defensive catch turns a loud, fixable failure into a quiet, permanent one, in a state
the half-executed operation left unknown.

The one throw that _belongs_ in application code is a **contract violation by a caller** — an argument shape the function forbids. That is a bug
being surfaced, not a condition being handled.

### 5c. Infrastructure errors — external service failures

Infrastructure errors are the transient or permanent unavailability of an external service: an upstream API returning `5xx`, a storage write
timing out, a verification endpoint unreachable.

**Catch at the service call site and log at error level with the request id.**

```ts
const sent = await emailService.send(contact);
if (!sent.ok) {
  requestLog.get(c).error("email: send failed", { error: sent.error.message });
  return createFragmentResponse(renderError("Service temporarily unavailable. Please try again later."), 503);
}
```

<!-- rule:apps-error-handling-infrastructure-503 --> The distinction is actionable: `500` says fix the code, `503` says retry or check the
dependency. Log enough to diagnose — service, operation, sanitized identifiers — and never user-supplied content ([`BOUNDARIES.md`][b-4]
§4).

### 5d. Startup invariants — config and resolvers throw

A missing or malformed binding is a **deployment defect**, not a runtime condition to degrade around. Config access, environment validation, and
request-time binding resolvers **throw** a plain error rather than returning a `Result`.

**The dividing line: resolving a binding throws; operating on a resolved store returns `Result`.** Resolution failure is unrecoverable and identical
for every request; an operation failure is per-request and often handleable.

**Environment failures throw one normalized shape**, produced by the shared formatter rather than hand-rolled per call site. Otherwise the error
a developer sees most often during deployment is the one with the least consistent text ([`WORKERS_PLATFORM.md`][wp-4d] §4d).

[aa-1c]: ./APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects
[aa-2]: ./APP_ARCHITECTURE.md#2-the-layer-stack
[aa-2c]: ./APP_ARCHITECTURE.md#2c-no-layer-skipping
[b-2a]: ./BOUNDARIES.md#2a-the-global-chain-order
[b-2d]: ./BOUNDARIES.md#2d-rejection-status-discipline
[b-4]: ./BOUNDARIES.md#4-no-pii-in-logs
[b-5]: ./BOUNDARIES.md#5-security-dependencies-fail-closed
[cr-1d]: ../shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors
[cr-2b]: ../shared/CODE_RULES.md#2b-per-route-recovery-hooks
[t-5]: ./TESTING.md#5-security-and-fail-closed-expectations
[wp-4d]: ./WORKERS_PLATFORM.md#4d-environments-validate-config-on-first-access
