---
title: Server-Side HTMX Utilities
description: "Read the inbound HX-* headers to decide what to render, emit hx-* attributes into SSR JSX, and answer with HX-* directives and status banners."
audience: consumer
---

# `@y-core/forge/render/htmx`

You answer htmx from a Worker: read the `HX-*` request headers, emit `hx-*` attributes during SSR, and return `HX-*` response directives and status
banners.

```ts
import { createHxAttrs, createHxHeaders, isPartial } from "@y-core/forge/render/htmx";
```

## Getting started

Answer one URL two ways: a whole page for a navigation, a fragment for a swap. `isPartial` says which the request wants.

```ts
import { createHxHeaders, isPartial } from "@y-core/forge/render/htmx";
import { createFragmentResponse, createHtmlResponse } from "@y-core/forge/http";

export async function search(c) {
  const results = await runSearch(c);
  if (!isPartial(c)) return createHtmlResponse(await renderResultsPage(results));

  return createFragmentResponse(await renderResults(results), 200, createHxHeaders({ replaceUrl: c.request.url }));
}
```

## Deciding what to render

Use `isPartial(c)` to choose between a page and a fragment, not `isHxRequest`: a boosted navigation and a history restore also send `HX-Request`
and need a whole page ([`HTMX.md`][h-10] §10). The accessors add `Vary` for the headers they read ([`HTMX.md`][h-11] §11).

`readHxRequest(c)` returns every inbound header as one `HxRequest`; `isBoosted`, `readHxSource`, `readHxTarget` and `readHxCurrentUrl` read one
each.

## Driving the browser from the response

`createHxHeaders` turns typed directives into `HX-*` response headers for a response builder, as Getting started shows. Use `replaceUrl` for a
live search and `pushUrl` for a step the reader can go back from. Use `retarget` and `reswap` to put an error somewhere other than the
element that submitted. A `redirect` read from the request is an open redirect until `sanitizeRedirectPath` from `@y-core/forge/http` reduces it
to a same-origin path.

## Attaching htmx behavior to an element

`createHxAttrs` takes camelCased props and returns the `hx-*` attributes to spread: `post` becomes `hx-post`. Use `SWAP` for the swap strategy, so
a typo fails to compile. A pattern builder, such as `createFormSubmitAttrs`, returns the same map with that interaction's defaults set.

```tsx
import { createFormSubmitAttrs, createHxAttrs, createPaginatedTableLinkAttrs, SWAP } from "@y-core/forge/render/htmx";

<>
  <div {...createHxAttrs({ get: "/rows", target: "#list", swap: SWAP.beforeEnd })} />
  <form {...createFormSubmitAttrs({ post: "/api/contact", target: "#contact-result", disable: "find [type=submit]" })} />
  <a {...createPaginatedTableLinkAttrs({ get: "/items", target: "#table", page: 3 })} />
</>
```

`values` and `headers` take a `Record<string, string>` and are JSON-encoded. `createHxAttrs({ boost: true })` on `<body>` or `<nav>` boosts every
link and form inside it ([`HTMX.md`][h-9] §9). For any other inherited attribute, write the `:inherited` suffix yourself. Inside a form, pass
`sync: "closest form:abort"` to `createInlineValidationAttrs` ([`HTMX.md`][h-8] §8).

## Updating a region the request did not target

`createOobSwapAttrs` marks a fragment element that updates another place on the page. `createOobAppendAttrs(selector)` marks a wrapper instead: htmx
drops it and appends its children. Both take a selector that holds a colon, such as `#rows > tr:last-child`, which a hand-written
`beforeend:<selector>` can split in the wrong place.

```tsx
import { createOobAppendAttrs, createOobSwapAttrs } from "@y-core/forge/render/htmx";

<>
  <span id='cart-count' {...createOobSwapAttrs({ selector: "#cart-count" })}>{count}</span>
  <ul {...createOobAppendAttrs("#notifications")}>
    <li>New message</li>
  </ul>
</>
```

## Answering an htmx submission with a status banner

`renderSuccess`, `renderError` and `renderValidationErrors` return escaped banner markup. Put the status on `createFragmentResponse`
([`FORGE_ERRORS.md`][fe-2] §2). The client runtime announces a failure banner, so do not announce it again.

```ts
import { createFragmentResponse } from "@y-core/forge/http";
import { renderSuccess, renderValidationErrors } from "@y-core/forge/render/htmx";

async function updateProfile(context) {
  const errors = validate(context.body);
  if (errors.length > 0) return createFragmentResponse(renderValidationErrors(errors), 422);
  await saveProfile(context.body);
  return createFragmentResponse(renderSuccess("Profile updated."));
}
```

### Choosing how the banners are styled

To use forge's default banner classes, import this directory's sources so Tailwind scans them. If you pass your own `class` and `ulClass` in
`FragmentOptions`, skip the import.

```css
@import "@y-core/forge/render/htmx/sources.css";
```

Write `successAttr` as a literal in your source, because it is inserted unescaped ([`FORGE_ERRORS.md`][fe-2d] §2d).

## Guarding an htmx mutation route

Put the origin guard and CSRF in the middleware chain, and check the htmx predicate only in the handler ([`HTMX.md`][h-7] §7).
[`SECURITY_HARDENING.md`][sh-3e] §3e says which origin guard to use.

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createFragmentResponse, createHtmlResponse } from "@y-core/forge/http";
import { isPartial } from "@y-core/forge/render/htmx";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  guards: [{ paths: ["/form/*"], origin: { allowedOrigins: config.allowedOrigins } }],
});

export const handler = (c) => (isPartial(c) ? createFragmentResponse(fragment) : createHtmlResponse(page));
```

## Gotchas

- If a selector, trigger, `sync` expression, URL or `values` JSON comes from request data, htmx acts on it as written. Build them from routes and
  static configuration ([`HTMX.md`][h-7] §7).
- If a `trigger` holds a `[`, `createHxAttrs` omits it, whether the bracket is a filter or an attribute selector such as `from:[name=q]`. Scope the
  trigger by id or class instead, as in `from:#query`.
- If a value is `""`, `createHxAttrs` and `createHxHeaders` omit it, as they do `undefined`.
- If a request header is absent, its accessor returns `""`, not `undefined`. Test it with a truthiness check, not `??`.
- If you spread `createAsyncDialogTriggerAttrs` on an `<a>` or a typeless button in a form, the dialog never opens. Use
  `<button type="button">`.

## See also

- [`docs/HTMX.md`][h] — the trust posture on emitted values, and the rulings behind `isPartial`, the `sync` default and inheritance

[fe-2]: ../../../docs/FORGE_ERRORS.md#2-fragment-renderers-renderhtmx-namespace
[fe-2d]: ../../../docs/FORGE_ERRORS.md#2d-fragment-options-and-escaping
[h]: ../../../docs/HTMX.md
[h-10]: ../../../docs/HTMX.md#10-a-page-or-a-fragment--ispartial-reads-hx-request-type
[h-11]: ../../../docs/HTMX.md#11-responses-vary-on-the-htmx-headers-they-read
[h-7]: ../../../docs/HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values
[h-8]: ../../../docs/HTMX.md#8-the-form-independent-sync-default
[h-9]: ../../../docs/HTMX.md#9-inheritance-is-explicit--createhxattrs-emits-hx-boostinherited
[sh-3e]: ../../../docs/SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
