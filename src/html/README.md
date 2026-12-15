---
title: Safe-Markup Primitives
description: "Escape a value into markup, admit only safe URL schemes, and build HTML strings that escape every interpolation by default."
audience: consumer
---

# `@y-core/forge/html`

When markup carries a request's values unescaped, a user's name can become a `<script>` tag. This namespace holds the primitives that every forge
renderer escapes through. Its tagged template escapes by default, so you opt out of safety rather than into it. Beneath the template are the
functions it escapes with.

```ts
import { escapeHtml, html, markSafeHtml, sanitizeUrl } from "@y-core/forge/html";
```

**If you are rendering JSX you rarely call any of these** — [`@y-core/forge/render/jsx`][jsx-readme] escapes every child and routes URL attributes
through `sanitizeUrl` for you. Reach for this namespace when you are building a markup string by hand.
[`@y-core/forge/http`][http-readme] sends that string: `createHtmlResponse` and `createFragmentResponse` take the `SafeHtml` these primitives
produce.

---

## Getting started

Build a fragment with the `html` tag and send it. Every interpolated value is escaped:

```ts
import { html } from "@y-core/forge/html";
import { createFragmentResponse } from "@y-core/forge/http";

const greeting = (name: string) => createFragmentResponse(html`<p>Welcome, ${name}</p>`);
```

---

## Interpolating a value into markup safely

The `html` tagged template escapes every `${…}` it interpolates, so a value that arrives from a request cannot close a tag or open a script.

```ts
import { html } from "@y-core/forge/html";

const body = html`<h1>Welcome, ${user.name}</h1>`; // user.name is escaped, whatever it contains
```

The result is a `SafeHtml`, and interpolating one into another `html` template inlines it verbatim rather than double-escaping it. That is what lets
templates compose:

```ts
import { html } from "@y-core/forge/html";

const rows = items.map((item) => html`<li>${item.label}</li>`); // an array is flattened and joined with no separator
const list = html`<ul>${rows}</ul>`;
```

`markSafeHtml(s)` marks a string you already trust as `SafeHtml`, and it is the **only** producer of one that escapes nothing. Anything you hand it
is emitted byte for byte, so hand it markup you control and nothing else.

```ts
import { html, markSafeHtml } from "@y-core/forge/html";

html`<div>${markSafeHtml(trustedMarkupFromAnotherRenderer)} ${userInput}</div>`; // only userInput is escaped
```

**Inside a `<script>` or `<style>` element, reach for `serializeScriptJson` or `styleText` rather than `markSafeHtml`.** Those two elements hold
_raw text_, so escaping a child corrupts it and `JSON.parse(el.textContent)` throws. `markSafeHtml` has the opposite problem: it emits a `</script>`
in your data byte for byte and ends the element early.

```tsx
import { serializeScriptJson, styleText } from "@y-core/forge/html";

<script type='application/json'>{serializeScriptJson(payload)}</script>; // every `<` becomes `\u003c`
<style>{styleText(generatedCss)}</style>; // every `<` becomes the CSS hex escape `\3c `
```

`serializeScriptJson` also escapes U+2028 and U+2029, which are legal inside a JSON string but are line terminators to a script parser, and
**throws** on a value `JSON.stringify` cannot represent — a function or `undefined`.

Outside a template — an error page assembled by hand, a mail body, a string you are concatenating — `escapeHtml` does the same escaping as a plain
function. `isSafeHtml` tells you whether a value came from this toolkit. `escapeHtml` covers HTML text nodes and quoted attribute values;
`src/html/escape.ts` owns the character map it applies.

**The tag builds raw string fragments to splice into existing HTML strings**; markup a component can render is written as JSX
([`FORGE_ERRORS.md`][fe-3b] §3b).

---

## Putting a user-supplied URL in an attribute

Escaping is not enough for `href`, `src` or `action`: `javascript:alert(1)` contains no character `escapeHtml` touches. Run the value through
`sanitizeUrl` first, then escape the result for the attribute.

```ts
import { escapeHtml, sanitizeUrl } from "@y-core/forge/html";

const href = escapeHtml(sanitizeUrl(userSuppliedUrl));
```

`sanitizeUrl` admits `http:`, `https:`, `mailto:`, `tel:` and a scheme-less value — a relative path, a fragment, a query. It collapses everything
else to `"#"`, and that includes the protocol-relative forms `//host` and `/\host`. It strips control characters and whitespace before reading the
scheme, so `java\tscript:` and a leading-newline variant are caught too.

Inside JSX you do not call either one: the renderer already routes URL-bearing attributes through `sanitizeUrl` and escapes the result. The full
account, including why no `hx-*` attribute is covered, is [`SECURITY_HARDENING.md`][sh-2d] §2d.

**An `otpauth://totp/` link takes `parseOtpauthTotpUri`.** It answers an `OtpauthTotpUri` for a provisioning URI of the authenticator-app
factor's own shape, or `null`, and the JSX renderer emits that value on an `<a href>` alone. Hand it the URI the factor built, never a request's
value; [`SECURITY_HARDENING.md`][sh-2d] §2d records why the exception is safe.

---

## Gotchas

**`html` renders `false` as the text `false`.** Only `null` and `undefined` become the empty string. The JSX habit of writing `${cond && markup}` to
render nothing therefore prints `false` into the page. Write `${cond ? markup : null}` instead.

**`SafeHtml` is a class, not a string.** Read the markup out with `String(value)` or by interpolating it; `String.prototype` methods are not on it.
The barrel exports it as a **type only**. You get one from `html`, `markSafeHtml`, `serializeScriptJson` or `styleText`, or from a renderer that
returns one, such as `renderToString` from `@y-core/forge/render/jsx`.

**Calling `html(value)` as a plain function throws a `TypeError`** rather than emitting its argument unescaped.

**`isSafeHtml` is an `instanceof` check**, so it answers `false` across two copies of this module. Forge ships raw TypeScript and a bundler produces
one copy per build, so this matters only when two forge versions are bundled together.

**`escapeHtml` is text-node and quoted-attribute grade.** It is not sufficient inside an unquoted attribute, inside `<script>` or `<style>`, or for
a URL. Quote your attributes. Use `sanitizeUrl` for URLs.

---

## See also

- [`docs/FORGE_ERRORS.md`][fe] — the `html` / `escapeHtml` render paths
- [`docs/SECURITY_HARDENING.md`][sh-2d] §2d — automatic `sanitizeUrl` sanitization at JSX render time, and why no `hx-*` attribute is covered
- [`docs/NAMESPACES.md`][n-5m] §5m — why the primitives are a namespace of their own, below both `http` and `render`
- [`src/http/README.md`][http-readme] — the response builders that send what these primitives build
- [`src/render/jsx/README.md`][jsx-readme] — the SSR renderer that escapes through them

[fe]: ../../docs/FORGE_ERRORS.md
[fe-3b]: ../../docs/FORGE_ERRORS.md#3b-html-tagged-template
[http-readme]: ../http/README.md
[jsx-readme]: ../render/jsx/README.md
[n-5m]: ../../docs/NAMESPACES.md#5m-html--safe-markup-primitives
[sh-2d]: ../../docs/SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization
