---
title: Schema Validation
description: "Declaring a schema against the pinned valibot, picking the right shape for a form field, and turning a parse failure into a safe refusal."
audience: consumer
---

# `@y-core/forge/validation`

Declare a schema with valibot, imported as one `v` from here and never from `valibot`, beside forge's own form-field and issue helpers.

```ts
import { describeValidationIssue, createFormMultilineText, createFormText, v } from "@y-core/forge/validation";
```

## Getting started

Declare the schema with `v.strictObject`, parse it with `v.safeParse`, and turn the issues into a [`ValidationResult`][result-readme]:

```ts
import { describeValidationIssue, createFormMultilineText, createFormText, v } from "@y-core/forge/validation";
import { err, ok, type ValidationResult } from "@y-core/forge/result";

const ContactSchema = v.strictObject({
  name: v.pipe(createFormText(), v.minLength(2)),
  email: v.pipe(createFormText(), v.email()),
  message: v.pipe(createFormMultilineText(), v.minLength(10)),
});

export function validateContact(fields: unknown): ValidationResult<v.InferOutput<typeof ContactSchema>> {
  const parsed = v.safeParse(ContactSchema, fields, { abortEarly: true });
  if (!parsed.success) return err(parsed.issues.map(describeValidationIssue));
  return ok(parsed.output);
}
```

A route built with `defineAction` needs no such function: give it the schema, and it parses the body and renders the refusal. When to omit
`abortEarly` is [`INPUT_VALIDATION.md`][iv-1b] §1b's.

## Picking a shape for a form field

A form value reaches the schema untrimmed. Start each field with the primitive for its control, then compose the bound you mean:

- `createFormText()` for an `<input>`: it trims, so `"   "` fails `v.minLength(1)`.
- `createFormMultilineText()` for a `<textarea>`: a CRLF counts as one character.
- `createFormDigits()` for a number with cosmetic separators: `v.pipe(createFormDigits(), v.length(16))` accepts `"4111 1111 1111 1111"`.

## Writing an env rule's message for deployers

Env validation shows a plain `v.check` as the bare word `check`. Use `createVouchedCheck` to show your message, written as the requirement
and never naming the variable or its value:

```ts
import { createVouchedCheck, v } from "@y-core/forge/validation";

const EnvSchema = v.object({
  SITE_ORIGIN: v.pipe(v.string(), v.url(), createVouchedCheck((url) => url.startsWith("https://"), "must use https")),
});
// Invalid environment: SITE_ORIGIN: must use https
```

## Gotchas

- If you show `issue.message` to a caller, you echo the rejected value. Use `describeValidationIssue` ([`INPUT_VALIDATION.md`][iv-1b] §1b).
- If a field's value depends on a leading `+`, an extension's `x` or a letter, `createFormDigits()` drops it. Use `createFormText()` there.
- `createFormDigits()` reduces a separators-only value to `""`, so a required field needs `v.minLength(1)` or a `+`-quantified `v.regex`;
  `/^\d*$/` accepts `""`. A length bound after it counts digits only.

## See also

- [`docs/INPUT_VALIDATION.md`][iv] §1 — the facade, issue formatting and the `defineAction` schema contract
- [`src/result/README.md`][result-readme] — the `Result` primitive that `ValidationResult` narrows

[iv]: ../../docs/INPUT_VALIDATION.md#1-validation-namespace-valibot-facade
[iv-1b]: ../../docs/INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly
[result-readme]: ../result/README.md
