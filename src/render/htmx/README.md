---
title: Server-Side HTMX Utilities
description: "Read the inbound HX-* headers to decide what to render, emit hx-* attributes into SSR JSX, and answer with HX-* directives and status banners."
audience: consumer
---

# `@y-core/forge/render/htmx`

When your Worker answers htmx, you read the `HX-*` headers it sends, emit the `hx-*` attributes it reads back, and return the `HX-*` response
directives and status banners that answer a swap. This namespace is that server half; the htmx client library is the browser half. Everything
here runs inside the Worker during SSR, and nothing in it works in the browser.

```ts
import { hxAttrs, hxHeaders, isPartial, liveSearch, SWAP } from "@y-core/forge/render/htmx";
```

---

## Getting started

A typical htmx route answers the same URL two ways: a whole page for a navigation, a fragment for a swap. Ask `isPartial` which one the request
wants, render, and then attach any response directives:

```ts
import { hxHeaders, isPartial } from "@y-core/forge/render/htmx";
import { fragmentResponse, htmlResponse } from "@y-core/forge/http";

export async function search(c) {
  const results = await runSearch(c);

  if (!isPartial(c)) return htmlResponse(await renderResultsPage(results));

  return fragmentResponse(await renderResults(results), 200, hxHeaders({ replaceUrl: c.request.url }));
}
```

On the markup side, build the attributes with `hxAttrs` or with one of the interaction patterns, and spread them onto the element:

```tsx
import { hxAttrs, liveSearch } from "@y-core/forge/render/htmx";

function SearchBox() {
  return (
    <form {...hxAttrs({ get: "/search", target: "#results" })}>
      <input name='q' {...liveSearch({ get: "/search", target: "#results" })} />
      <div id='results' />
    </form>
  );
}
```

---

## Deciding what to render

**Choose between a page and a fragment with `isPartial(c)`.** It is true only for an htmx request that asked for a fragment. htmx also sends
`HX-Request: true` when it needs a whole page back: for a boosted navigation, and for the request that restores a page when the reader goes back. A
route that checks only `isHxRequest` answers those requests with a fragment, and htmx puts the fragment where the body was. Why `isPartial` reads
`HX-Request-Type` is [`HTMX.md`][h-10] §10's.

```ts
import { fragmentResponse, htmlResponse } from "@y-core/forge/http";
import { isPartial } from "@y-core/forge/render/htmx";

async function respond(c) {
  if (isPartial(c)) return fragmentResponse(await renderFragment(data));
  return htmlResponse(await renderFullPage(data));
}
```

The other two predicates answer narrower questions:

- `isHxRequest(c)` — the request came from htmx at all, whatever it will do with the response.
- `isBoosted(c)` — the request came from a boosted link or form, when that case needs handling of its own.

When the response depends on more than a yes or no, `readHxRequest(c)` returns every inbound header in one `HxRequest` object. The `HxRequest`
type is the reference for its fields. htmx names the `source` and `target` elements as `tag#id`: `button#save`, or a bare `form` when the
element has no id. Match on that shape, not on a bare id. When you need only one header, the accessors `hxSource`, `hxTarget` and `hxCurrentUrl`
each read one.

**`isHxRequest` and `isPartial` mark the response `Vary` on the header they read**, so a browser or shared cache keeps the page and the fragment
apart without your setting it. A handler that branches on another htmx header sets `Vary` for it itself ([`HTMX.md`][h-11] §11).

**None of these is an authorization check**, because `HX-Request` is a header that the client sets. The ruling, and what guards a mutation route
instead, is [`HTMX.md`][h-7] §7's. The guard order is in [Guarding an htmx mutation route](#guarding-an-htmx-mutation-route).

---

## Driving the browser from the response

`hxHeaders` turns typed directives into the `HX-*` response headers that htmx acts on after the swap. Pass the result to a response builder:

```ts
import { hxHeaders } from "@y-core/forge/render/htmx";
import { fragmentResponse } from "@y-core/forge/http";

function done(body: string) {
  return fragmentResponse(body, 200, hxHeaders({ pushUrl: "/results?q=hello", trigger: "resultsLoaded" }));
}
```

The directives fall into these decisions:

- **Leave the page, or stay on it.** `redirect` navigates the browser. `refresh: true` reloads the whole page and discards the swap that you would
  otherwise have sent.
- **Set what the back button does.** `pushUrl` adds a history entry, and `replaceUrl` rewrites the current one. Use `replaceUrl` for a
  live-search route. Use `pushUrl` for a route that the user should be able to navigate back out of.
- **Tell client code that the response has landed.** `trigger` names events that htmx fires after the swap, so a listener already sees the new
  DOM.
- **Override what the element asked for.** `retarget` sends the swap to another selector, and `reswap` changes the strategy. Use them to put an
  error response somewhere other than the element that submitted.

---

## Attaching htmx behavior to an element

`hxAttrs` takes a typed, camelCased props object and returns a flat attribute map to spread. Each prop names the htmx attribute that it becomes:
`post` becomes `hx-post`, and `selectOob` becomes `hx-select-oob`.

```tsx
import { hxAttrs } from "@y-core/forge/render/htmx";

<form {...hxAttrs({ post: "/api/contact", target: "#result", swap: "outerHTML" })} />
// → hx-post="/api/contact" hx-target="#result" hx-swap="outerHTML"
```

A few props are not plain strings, because the attributes that they produce are not. `values` and `headers` take a `Record<string, string>`,
which is JSON-encoded into `hx-vals` and `hx-headers`. `boost` takes a boolean.

**`disable` names the elements that htmx disables while the request runs.** Its value is a selector, with `this` for the element itself. It becomes
`hx-disable`.

**`boost` works on a container as well as on a link or form.** It emits `hx-boost:inherited`, so `hxAttrs({ boost: true })` spread on `<body>` or
`<nav>` boosts every link and form inside it. htmx 4 applies a bare attribute only to the element that carries it. A hand-written `hx-boost`
still compiles, because TypeScript does not check a hyphenated JSX attribute, so spread `hxAttrs` rather than write it ([`HTMX.md`][h-9] §9).

To make another attribute reach descendants, write the `:inherited` suffix by hand, for example `hx-target:inherited`.

Use `SWAP` for the swap strategy instead of a bare string, so that a typo is a compile error:

```ts
import { hxAttrs, SWAP } from "@y-core/forge/render/htmx";

hxAttrs({ get: "/rows", target: "#list", swap: SWAP.beforeEnd });
```

---

## Starting from a ready-made interaction

Each pattern returns the same attribute map that `hxAttrs` returns, with the defaults for that interaction already set. Most defaults have a
matching prop that overrides them; `infiniteScroll`'s `revealed` trigger has none:

- `formSubmit({ post, target })` — a submitting form. It disables the form itself while the request is in flight.
- `liveSearch({ get, target })` — an input that searches as it is typed, debounced, swapping inner HTML.
- `inlineValidation({ get, target })` — a field validated on change and blur. It aborts its own in-flight request.
- `infiniteScroll({ get, target })` — appends the next page when the element is revealed.
- `paginatedTableLink({ get, target, page })` — a pagination link. It adds `?page=N` to the URL and keeps any query string that the URL has.
- `dependentSelect({ get, target })` — a `<select>` that reloads another region when its value changes.
- `asyncDialogTrigger({ get, target, dialogId })` — a button that opens a dialog and loads its content. It emits `command="show-modal"`,
  `commandfor` and the ARIA wiring next to the htmx attributes. **Spread it on a `<button type="button">`.** On an `<a>`, or on a typeless button
  inside a form, htmx cancels the click and the dialog never opens.

```tsx
import { formSubmit, paginatedTableLink } from "@y-core/forge/render/htmx";

<>
  <form {...formSubmit({ post: "/api/contact", target: "#contact-result" })} />
  <a {...paginatedTableLink({ get: "/items", target: "#table", page: 3 })} />
</>
```

By default, `inlineValidation` aborts only the field's own request, not the form's. Inside a form, and only there, pass
`sync: "closest form:abort"`. Why that is not the default is [`HTMX.md`][h-8] §8's.

---

## Updating a region the request did not target

An out-of-band swap lets one response also update another place in the document, such as a cart count, a notification list or a flash message.
`oobSwap` produces the attribute for the fragment that does the update. `oobAppend(selector)` is the shorthand for appending instead of replacing:

```tsx
import { oobAppend, oobSwap } from "@y-core/forge/render/htmx";

<>
  <span id='cart-count' {...oobSwap({ selector: "#cart-count" })}>{count}</span>
  <li {...oobAppend("#notifications")}>New message</li>
</>
```

When you give a `selector`, the default strategy becomes `outerHTML`, which replaces the matched element. Pass `strategy` for any other htmx swap
value.

---

## Answering an htmx submission with a status banner

`renderSuccess`, `renderError` and `renderValidationErrors` return pre-styled banner markup as `SafeHtml`, not as a `Response`. **The status goes
on `fragmentResponse`, not on the renderer** ([`FORGE_ERRORS.md`][fe-2] §2).

```ts
import { fragmentResponse } from "@y-core/forge/http";
import { renderSuccess, renderValidationErrors } from "@y-core/forge/render/htmx";

async function updateProfile(context) {
  const errors = validate(context.body);
  if (errors.length > 0) {
    return fragmentResponse(renderValidationErrors(errors), 422);
  }
  await saveProfile(context.body);
  return fragmentResponse(renderSuccess("Profile updated."));
}
```

The renderers escape every dynamic message, so the error strings can come straight from a validator.

`renderError` and `renderValidationErrors` mark their banner with `data-announce-failure`, which carries the message. For the validation banner,
the message is "Please correct the following fields." When the banner is swapped in, `ui/client`'s htmx runtime announces that message on the
`failure` channel. Do not announce the failure again from app code ([`FORGE_ERRORS.md`][fe-2] §2).

### Choosing how the banners are styled

`FragmentOptions` decides one question: whose classes win. If you leave `class` and `ulClass` unset, the banners use forge's status-token
styling. That styling works only if Tailwind scans this directory, and `forge.css` does not scan `src/render/htmx` by design. Import the
directory's own `@source` lines into your stylesheet:

```css
@import "@y-core/forge/render/htmx/sources.css";
```

If you pass your own `class` and `ulClass`, you need no import, because the banners then emit none of the default classes.

`successAttr` is the marker attribute on the success wrapper, so that client code and tests can find it. Its default is `data-success`. It is the
one option that is inserted verbatim instead of escaped. Write it as a literal in your source; why the two option kinds differ is
[`FORGE_ERRORS.md`][fe-2d] §2d's. `renderSuccess` throws on a name that is not a valid HTML identifier.

---

## Guarding an htmx mutation route

`isPartial` and its siblings decide _how to render_, never _whether the caller is allowed_ ([`HTMX.md`][h-7] §7). Put a real guard on a
mutation route first, and check the htmx predicate only after it:

```ts
import { fragmentResponse, htmlResponse } from "@y-core/forge/http";
import { isPartial } from "@y-core/forge/render/htmx";
import { createOriginProtection } from "@y-core/forge/security";

app.use("/form/*", createOriginProtection({ allowedOrigins: config.allowedOrigins }));
// plus the app's CSRF policy, the `csrf` slot of applyMiddlewareChain, on routes that accept a form body

export const handler = (c) => (isPartial(c) ? fragmentResponse(fragment) : htmlResponse(page));
```

Which origin guard to reach for is [`SECURITY_HARDENING.md`][sh-3e] §3e's; the token half is the `form` namespace's.

## Allowing Turnstile through the CSP

If an htmx form posts to a route that Cloudflare Turnstile protects, permit the widget and its challenge endpoint in your Content-Security-Policy.
Otherwise the browser blocks the iframe and its verification calls, and the submission fails the challenge with nothing in the response to say so.
Add `TURNSTILE_CSP` to each directive that it needs, which are `scriptSrc`, `connectSrc` and `frameSrc`:

```ts
import { createSecurityHeaders, NONCE, TURNSTILE_CSP } from "@y-core/forge/security";

createSecurityHeaders({ scriptSrc: ["'self'", NONCE, TURNSTILE_CSP], connectSrc: ["'self'", TURNSTILE_CSP], frameSrc: ["'self'", TURNSTILE_CSP] });
```

---

## Gotchas

**Every value you pass to `hxAttrs` and the pattern helpers is emitted exactly as written, except that `paginatedTableLink` adds its page
parameter to `get`.** Build selectors, trigger and `sync` expressions, the
JSON in `values` and `headers`, and the verbs' URLs from route definitions and static configuration, never from request data
([`HTMX.md`][h-7] §7, [`HTMX.md`][h-7a] §7a).

**The JSX renderer drops every `hx-on` attribute, so write an `hx-on` handler only inside `rawHtml` markup, and it and any `js:` value of `hx-vals`
or `hx-headers` as literal source of your own**, because htmx runs them as JavaScript ([`HTMX.md`][h-7b] §7b). `hxAttrs` JSON-encodes `values` and
`headers`, so it cannot emit a `js:` value.

**An empty string is the same as omitting a prop.** Both `hxAttrs` and `hxHeaders` drop `undefined` and `""`, so a value computed as empty produces
no attribute and no header, not an empty one.

**`refresh` emits a header only when it is `true`.** `refresh: false` does not suppress a refresh. It emits nothing.

**Absent request headers read as `""`, not `undefined`.** The string fields of `HxRequest` and the individual accessors default to the empty string.
Test them with a truthiness check or an equality check, not with `??`.

**`paginatedTableLink` keeps an absolute URL absolute.** A `get` with its own scheme and host keeps them. Only a relative `get` is reduced to a
path and a query.

---

## See also

- [`src/form/README.md`][form-readme] — CSRF token minting and verification, the other half of guarding a mutation route
- [`src/http/README.md`][http-readme] — `fragmentResponse`, `htmlResponse` and the redirect builders these headers and banners ride on
- [`src/render/jsx/README.md`][jsx-readme] — the SSR renderer these attributes are spread into
- [`src/security/README.md`][security-readme] — origin protection, CSP headers and `TURNSTILE_CSP`
- [`docs/FORGE_ERRORS.md`][fe] — the banner renderers' contract and the option-escaping split
- [`docs/HTMX.md`][h] — the trust posture on emitted values, and the rulings behind `isPartial`, the `sync` default and explicit inheritance

[fe]: ../../../docs/FORGE_ERRORS.md
[fe-2]: ../../../docs/FORGE_ERRORS.md#2-fragment-renderers-renderhtmx-namespace
[fe-2d]: ../../../docs/FORGE_ERRORS.md#2d-fragment-options-and-escaping
[form-readme]: ../../form/README.md
[h]: ../../../docs/HTMX.md
[h-10]: ../../../docs/HTMX.md#10-a-page-or-a-fragment--ispartial-reads-hx-request-type
[h-11]: ../../../docs/HTMX.md#11-responses-vary-on-the-htmx-headers-they-read
[h-7]: ../../../docs/HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values
[h-7a]: ../../../docs/HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten
[h-7b]: ../../../docs/HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[h-8]: ../../../docs/HTMX.md#8-the-form-independent-sync-default
[h-9]: ../../../docs/HTMX.md#9-inheritance-is-explicit--hxattrs-emits-hx-boostinherited
[http-readme]: ../../http/README.md
[jsx-readme]: ../jsx/README.md
[security-readme]: ../../security/README.md
[sh-3e]: ../../../docs/SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
