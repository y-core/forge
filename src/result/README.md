---
title: The Result Primitive
description: "How to capture a throw as data, return a typed failure from your own code, and read the domain aliases forge's pipeline hands back."
audience: consumer
---

# `@y-core/forge/result`

When your operation can fail predictably, you return its failure as a value instead of throwing it. This namespace gives you the type for that
value and the functions that build it. It uses no platform API, so it behaves the same in a Worker, a test or a build script.

```ts
import { err, ok, captureResult, convertToError, type GuardResult, type Result, type ValidationResult } from "@y-core/forge/result";
```

[`FORGE_ERRORS.md`][fe-1a] §1a owns the contract, and §1c owns the aliases.

---

## Getting started

`captureResult()` runs your function and returns the outcome as a value. One `if (!r.ok)` guard narrows the union, so no cast is needed after it.

```ts
import { captureResult } from "@y-core/forge/result";

function readUrl(input: string) {
  const parsed = captureResult(() => new URL(input));
  if (!parsed.ok) {
    return new Response("Invalid URL", { status: 400 }); // log `parsed.error`; never send it
  }
  const url = parsed.data; // URL
}
```

If you pass an async function or a promise, `captureResult()` returns a promise. Put `await` in front of the call; nothing else changes.

```ts
import { captureResult } from "@y-core/forge/result";

async function load(id: string) {
  const remote = await captureResult(async () => fetchRemote(id));
  if (!remote.ok) return new Response("Upstream unavailable", { status: 502 });

  const response = await captureResult(fetch("https://example.com"));
}
```

`captureResult()` converts any thrown or rejected value to an `Error` on `error`. In a hand-written `catch`, the caught value has the type
`unknown`; `convertToError()` applies the same conversion there. Log a static message and put the error in a field, where redaction reaches
it ([`STRUCTURED_LOGGING.md`][sl-6] §6).

```ts
import { convertToError } from "@y-core/forge/result";

try {
  doRiskyThing();
} catch (thrown) {
  log.error("risky thing failed", { error: convertToError(thrown).message });
}
```

---

## Returning a failure from your own function

When your code detects the failure itself, build the result with `ok()` and `err()`. `err()` accepts any value that describes the failure: an
`Error`, a reason code or a list of messages.

```ts
import { err, ok, type Result } from "@y-core/forge/result";

function parsePort(raw: string): Result<number, string> {
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 ? ok(port) : err("port must be a positive integer");
}
```

Choose the error type `E` for the caller. If the caller logs or shows the message, keep the default `Error`. A union of string literals suits a
caller that branches on the failure, because the compiler can check a `switch` over that union for exhaustiveness.

If a caller cannot handle a failure, return the failure unchanged. When every step does this, the success path stays at the left margin and
does not nest.

```ts
import { ok, captureResult } from "@y-core/forge/result";

function readContact(raw: string) {
  const parsed = captureResult(() => JSON.parse(raw));
  if (!parsed.ok) return parsed;

  const validated = validateContact(parsed.data);
  if (!validated.ok) return validated;

  return ok(validated.data);
}
```

---

## Returning a pass or a reason from a check

Forge's own signatures use two aliases, and your code can return them too. Each alias narrows `Result` and adds nothing to it, so the
`if (!r.ok)` guard is the whole API.

**A check that passes or fails with a reason returns `GuardResult<R>`**, for example an origin, CSRF or Turnstile check. It has no success value.
A passing check returns `ok()`. A failing check puts the reason on `.error`, usually as a union of string literals.

```ts
import { err, ok, type GuardResult } from "@y-core/forge/result";

function verifyOrigin(origin: string | null, allowed: string[]): GuardResult<"missing" | "disallowed"> {
  if (!origin) return err("missing");
  return allowed.includes(origin) ? ok() : err("disallowed");
}

function guard(request: Request, allowed: string[]) {
  const origin = verifyOrigin(request.headers.get("Origin"), allowed);
  if (!origin.ok) return new Response("Forbidden", { status: 403 }); // log `origin.error`; never send it
}
```

---

## Returning every failing field from a parser

**Use `ValidationResult<T>` as the return type of your own input-parsing function.** Forge exports the type only, not a function that returns
one. Its `error` is a `readonly string[]` of formatted field messages, so a UI can show every failing field at once, not one at a time.
`renderValidationErrors()` from `@y-core/forge/render/htmx` accepts that list directly.

```ts
import { createFragmentResponse } from "@y-core/forge/http";
import { renderValidationErrors } from "@y-core/forge/render/htmx";

function submit(form: FormData) {
  const contact = validateContact(form);
  if (!contact.ok) return createFragmentResponse(renderValidationErrors(contact.error), 422);
}
```

---

## Gotchas

**Only a throw or a rejection produces a failure.** `captureResult()` returns `0`, `""`, `false`, `null` and `undefined` as successes on `data`. It
does not test truthiness.

**A sync function gives a sync result.** For a function that returns a plain value, `captureResult(() => …)` returns the `Result` itself, not a
promise. An `await` on it is harmless. If you leave out the `await` on an async call, `r` is a promise and `r.ok` is a type error. The
return type shows which one you have.

**`convertToError()` converts any value that is not an `Error` with `String()`.** An `Error` passes through unchanged. Any other value becomes
`new Error(String(thrown))`, so a thrown plain object gives the message `[object Object]`. A value `String()` itself refuses, such as a
null-prototype object, becomes an `Error` with a fixed message and the value as its `cause`. To keep the message, throw an `Error`.

---

## See also

- [`docs/FORGE_ERRORS.md`][fe] — the governing rules: the primitive, its aliases, and which failures are expected, unexpected or
  infrastructural
- [`src/render/htmx/README.md`][htmx-readme] — turning a failure into a response fragment
- [`src/validation/README.md`][validation-readme] — the schemas and issue formatting a `ValidationResult` of your own is usually built from

[fe]: ../../docs/FORGE_ERRORS.md
[fe-1a]: ../../docs/FORGE_ERRORS.md#1a-one-result-primitive-and-its-helpers
[htmx-readme]: ../render/htmx/README.md
[sl-6]: ../../docs/STRUCTURED_LOGGING.md#6-no-pii-rule-and-structured-fields
[validation-readme]: ../validation/README.md
