---
title: The Result Primitive
description: "How to capture a throw as data, return a typed failure from your own code, and read the domain aliases forge's pipeline hands back."
audience: consumer
---

# `@y-core/forge/result`

Use this subpath to return a predictable failure as a value instead of throwing it.

```ts
import { err, ok, captureResult, convertToError, type GuardResult, type Result, type ValidationResult } from "@y-core/forge/result";
```

## Getting started

`captureResult()` runs your function and returns the outcome as a value. One `if (!r.ok)` guard narrows it.

```ts
import { captureResult } from "@y-core/forge/result";

async function load(input: string, id: string) {
  const parsed = captureResult(() => new URL(input)); // sync in, sync out
  if (!parsed.ok) return new Response("Invalid URL", { status: 400 }); // log `parsed.error`; never send it
  const url = parsed.data; // URL

  const remote = await captureResult(async () => fetchRemote(id)); // async in, promise out
  if (!remote.ok) return new Response("Upstream unavailable", { status: 502 });
}
```

Only a throw or a rejection is a failure: `0`, `""`, `false`, `null` and `undefined` succeed on `data`.

## Converting a caught value

In a hand-written `catch`, `convertToError()` turns the `unknown` value into an `Error`. Log a static message, and put the error in a field.

```ts
import { convertToError } from "@y-core/forge/result";

try {
  doRiskyThing();
} catch (thrown) {
  log.error("risky thing failed", { error: convertToError(thrown).message });
}
```

A thrown plain object becomes the message `[object Object]`, so throw an `Error` to keep the message.

## Returning a failure from your own function

Build the result with `ok()` and `err()`. Use a union of string literals as `E` when the caller branches on the failure, and `Error` when it only
logs it.

```ts
import { err, ok, type Result } from "@y-core/forge/result";

function parsePort(raw: string): Result<number, string> {
  const port = Number(raw);
  return Number.isInteger(port) && port > 0 ? ok(port) : err("port must be a positive integer");
}
```

Return a failure unchanged when the caller cannot handle it: `if (!parsed.ok) return parsed;`.

## Returning every failing field from a parser

Type your own input parser as `ValidationResult<T>`. Its `error` is a `readonly string[]` of field messages, which `renderValidationErrors()` from
`@y-core/forge/render/htmx` takes as is.

```ts
import { createFragmentResponse } from "@y-core/forge/http";
import { renderValidationErrors } from "@y-core/forge/render/htmx";

function submit(form: FormData) {
  const contact = validateContact(form);
  if (!contact.ok) return createFragmentResponse(renderValidationErrors(contact.error), 422);
}
```

## See also

- [`docs/FORGE_ERRORS.md`](../../docs/FORGE_ERRORS.md) — the primitive, its aliases, and which failures are expected
