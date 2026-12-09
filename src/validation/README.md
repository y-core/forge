---
title: Schema Validation
description: "Declaring a schema against the pinned valibot, picking the right shape for a form field, and turning a parse failure into a safe refusal."
audience: consumer
---

# `@y-core/forge/validation`

This namespace is forge's [valibot](https://valibot.dev) facade for anyone who declares a schema: the whole library under one `v`, with a few
forge-owned helpers beside it. Import `v` from here, never from `valibot` ([`CODE_RULES.md`][cr-3b] §3b).

```ts
import { describeValidationIssue, createFormMultilineText, createFormText, v, type ValidationResult } from "@y-core/forge/validation";
```

**Only what is under `v.` is valibot.** Every other name this namespace exports is forge's own, and never inside `v`.

---

## Getting started

Declare the schema with `v.strictObject`, parse with `v.safeParse`, and turn the issues into a [`ValidationResult`][result-readme] at the boundary.

```ts
import { describeValidationIssue, createFormMultilineText, createFormText, v, type ValidationResult } from "@y-core/forge/validation";
import { err, ok } from "@y-core/forge/result";

const ContactSchema = v.strictObject({
  name: v.pipe(createFormText(), v.minLength(2)),
  email: v.pipe(createFormText(), v.email()),
  message: v.pipe(createFormMultilineText(), v.minLength(10)),
});

type ContactInput = v.InferOutput<typeof ContactSchema>;

export function validateContact(fields: unknown): ValidationResult<ContactInput> {
  const parsed = v.safeParse(ContactSchema, fields, { abortEarly: true });
  if (!parsed.success) return err(parsed.issues.map(describeValidationIssue));
  return ok(parsed.output);
}
```

`v.strictObject`, unlike `v.object`, **refuses** an undeclared field instead of dropping it silently ([`INPUT_VALIDATION.md`][iv-1d] §1d). With
`abortEarly: true`, the refusal names one failing field at a time ([`INPUT_VALIDATION.md`][iv-1b] §1b says when to omit it).

**A route built with `defineAction` needs none of this code.** Give it the same `ContactSchema`, and the pipeline reads the body, parses it and
renders the refusal itself. Write a function like the one above for a service that validates its own input, or for a handler outside that pipeline.

---

## Picking a shape for a form field

A form body reaches the schema exactly as submitted, and nothing trims it on the way in. The schema therefore decides the shape of a field. These
primitives cover the cases where the raw value would make a later check mean the wrong thing.

| Reach for | When the control is | Because |
| --- | --- | --- |
| `createFormText()` | a single-line `<input>` | it trims, so `"   "` fails a required-field check |
| `createFormMultilineText()` | a `<textarea>` | a CRLF line break should cost one character against a length bound, not two |
| `createFormDigits()` | a number whose separators are cosmetic | `"4111 1111 1111 1111"` and `"4111111111111111"` are the same card |

```ts
import { createFormDigits, createFormMultilineText, v } from "@y-core/forge/validation";

const PaymentSchema = v.strictObject({
  card: v.pipe(createFormDigits(), v.length(16)), // accepts "4111 1111 1111 1111"
  note: v.pipe(createFormMultilineText(), v.maxLength(2000)),
});
```

Each primitive normalizes and never refuses. Compose the bound you mean after it. [`INPUT_VALIDATION.md`][iv-1d] §1d owns this split, which
normalizes in the schema and not in the body reader, and gives the reasons that normalizing is not the reader's job.

**`createFormDigits()` is the one primitive that discards characters.** It removes a leading `+`, an `x` before an extension and a letter in an
alphanumeric code. If the value of a field depends on any of these characters, use `createFormText()` for that field.

---

## Writing an env rule's message for deployers

Every `v.check` in a schema has the same issue type, `check`. Env validation renders the issue type, not the message. A rule message written for a
deployer therefore shows as the bare word `check`. `createVouchedCheck` brings the message back.

```ts
import { createVouchedCheck, v } from "@y-core/forge/validation";

const EnvSchema = v.object({
  SITE_ORIGIN: v.pipe(
    v.string(),
    v.url(),
    createVouchedCheck((url) => url.startsWith("https://"), "must use https"),
  ),
});
// Invalid environment: SITE_ORIGIN: must use https
```

Call `createVouchedCheck` only with a message that describes the requirement and never interpolates the value. No static check confirms this. A
plain `v.check` still renders as `check` ([`INPUT_VALIDATION.md`][iv-1b] §1b).

**Write the requirement, not the variable.** Write `must use https`, not `SITE_ORIGIN must use https` ([`INPUT_VALIDATION.md`][iv-1b] §1b gives
the reason).

---

## Gotchas

**Use `describeValidationIssue`, never `issue.message`.** The valibot message embeds the rejected value. `issue.expected` can be the source text
of your own `v.regex`, and `issue.input` is the submission itself. `describeValidationIssue` names the failing field and nothing else
([`INPUT_VALIDATION.md`][iv-1b] §1b).

**A length bound counts what the shape before it left.** After `createFormDigits()`, `v.maxLength(10)` bounds the digits. After `createFormText()`,
the same bound also counts the punctuation and refuses `"(555) 123-4567"`. A character-class `v.regex` composed after `createFormDigits()` can never
fail: it looks like a check, but it checks nothing.

**`createVouchedCheck` registers the message against the predicate reference.** If you pass a vouched predicate to a plain `v.check`, the issue
still resolves to the vouched message. If you vouch for the same predicate twice, the second message replaces the first.

---

## See also

- [`docs/INPUT_VALIDATION.md`][iv] — the governing doctrine: the facade, `abortEarly`, issue formatting, `createVouchedCheck`, and the
  `defineAction` schema contract
- [`src/result/README.md`][result-readme] — the `Result` primitive `ValidationResult` narrows
- [`src/tooling/cf/README.md`][cf-readme] — `forge cf gen env`, which emits the env schema this namespace's `v` then types

[cf-readme]: ../tooling/cf/README.md
[cr-3b]: ../../warden/canon/shared/CODE_RULES.md#3b-the-validation-facade
[iv]: ../../docs/INPUT_VALIDATION.md
[iv-1b]: ../../docs/INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly
[iv-1d]: ../../docs/INPUT_VALIDATION.md#1d-defineaction--the-schema-contract
[result-readme]: ../result/README.md
