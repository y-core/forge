---
title: Safe-Markup Primitives
description: "Escape a value into markup, admit only safe URL schemes, and build HTML strings that escape every interpolation by default."
audience: consumer
---

# `@y-core/forge/html`

Build a markup string by hand with every value escaped, and put a user-supplied URL in an attribute safely. JSX from
[`@y-core/forge/render/jsx`][jsx-readme] already does both for you.

```ts
import { escapeHtml, html, markSafeHtml, sanitizeUrl } from "@y-core/forge/html";
```

## Getting started

The `html` tag escapes every value it interpolates, and [`@y-core/forge/http`][http-readme] sends the `SafeHtml` it returns:

```ts
import { html } from "@y-core/forge/html";
import { createFragmentResponse } from "@y-core/forge/http";

const greeting = (name: string) => createFragmentResponse(html`<p>Welcome, ${name}</p>`);
```

## Composing templates

A `SafeHtml` interpolated into another template is inlined, not escaped again, and an array is joined with no separator.
`markSafeHtml(s)` marks a string you already trust, and emits it byte for byte:

```ts
import { html, markSafeHtml } from "@y-core/forge/html";

const list = html`<ul>${items.map((item) => html`<li>${item.label}</li>`)}</ul>`;
html`<div>${markSafeHtml(trustedMarkupFromAnotherRenderer)} ${userInput}</div>`; // only userInput is escaped
```

Outside a template, such as a mail body, `escapeHtml(s)` applies the same escaping as a function.

## Filling a script or style element

A `<script>` or `<style>` element holds raw text, so neither escaping nor `markSafeHtml` fits. Use `serializeScriptJson` or `styleText`:

```tsx
import { serializeScriptJson, styleText } from "@y-core/forge/html";

<script type='application/json'>{serializeScriptJson(payload)}</script>;
<style>{styleText(generatedCss)}</style>;
```

## Putting a user-supplied URL in an attribute

Escaping does not stop `javascript:alert(1)`. Pass the value through `sanitizeUrl`, which collapses a disallowed scheme to `"#"`, then escape it:

```ts
import { escapeHtml, sanitizeUrl } from "@y-core/forge/html";

const href = escapeHtml(sanitizeUrl(userSuppliedUrl));
```

For an authenticator-app link, `parseOtpauthTotpUri` admits an `otpauth://totp/` URI that the factor built, never one from a request
([`SECURITY_HARDENING.md`][sh-2d] §2d).

## Gotchas

- If you write `${cond && markup}`, a false `cond` prints `false`. Write `${cond ? markup : null}`.
- If you call a string method on a `SafeHtml`, it fails: it is a class. Read it with `String(value)`.
- If two copies of this module are bundled, `isSafeHtml` answers `false` across them, because it is an `instanceof` check.
- If a value goes in an unquoted attribute, `escapeHtml` is not enough. Quote every attribute.

## See also

- [`docs/SECURITY_HARDENING.md`][sh-2d] §2d — what the JSX renderer sanitizes, and why no `hx-*` attribute is covered
- [`docs/FORGE_ERRORS.md`][fe-3b] §3b — when to write the `html` tag rather than JSX

[fe-3b]: ../../docs/FORGE_ERRORS.md#3b-html-tagged-template
[http-readme]: ../http/README.md
[jsx-readme]: ../render/jsx/README.md
[sh-2d]: ../../docs/SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
