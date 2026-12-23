---
title: HTMX Integration
description: "The trust posture governing server-side HTMX attribute emission: which values shall be developer-supplied, and why none of them are sanitized."
audience: consumer
defers:
  - src/render/htmx/README.md
  - docs/SECURITY_HARDENING.md
  - docs/UI_SSR_COMPONENTS.md
---

# HTMX integration

## 7. Trust posture — developers supply selectors and JSON values

<!-- rule:forge-htmx-trusted-selectors --> Escaping cannot neutralize a selector, a trigger or sync expression, or a JSON value: an escaped selector
is only a broken one. A hostile `hx-target` or `hx-swap-oob` retargets a swap over arbitrary DOM, `hx-include` exfiltrates other fields, and
`hx-vals` or `hx-headers` forge request parameters. Trust in the author is therefore the only defense. `HxAttrsProps` (`src/render/htmx/types.ts`)
owns which props fall in each kind. A signal is request input too, since `data-island-state` seeds it, so `bindAttr` refuses these attributes and
`hx-swap` through `isBindAttrRefused` (`src/ui/contracts/bind-contract.ts`).

**`isHxRequest` is a UX routing hint and never a security boundary.** Any caller can set `HX-Request`, so it decides how to render, never whether
the caller is allowed. A mutation route still needs `createOriginProtection` or `createCrossOriginProtection` and the CSRF policy
([`SECURITY_HARDENING.md` §3e](./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when)).

### 7a. URL-valued hx attributes are never rewritten

<!-- rule:forge-render-url-attrs-no-hx --> A URL-valued `hx-*` attribute is emitted verbatim or not at all, because `sanitizeUrl` answers a refused
URL with `"#"`. On `hx-get`, `"#"` names the current page: htmx would issue a real request and swap the answer, which turns a loud refusal into a
silent wrong success. `src/render/jsx/render-to-string.test.ts` pins the exclusion on one value carried by both `href` and `hx-push-url`.

**A script URL is removed instead, which fails closed.** The renderer, `bindAttr` and `createHxAttrs` remove a request verb whose value
`isBoundScriptUrl` (`src/ui/contracts/bind-contract.ts`) matches. `createHxHeaders` omits an `HX-Redirect`, `HX-Push-Url` or `HX-Replace-Url` value
that `sanitizeUrl` refuses, because htmx navigates to those with no renderer in between.

**Runtime layers sit beneath the removal, and none is the control.** The `forge-htmx` extension (`src/ui/client/htmx-security.ts`) cancels a request
whose URL begins `js:` or `javascript:`, which htmx 4 would evaluate as script
([`SECURITY_HARDENING.md` §2g](./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy)). Fetches use `same-origin` mode in
htmx 4, and the app's `connect-src` bounds where a request may go. A hostile same-origin path still reaches the request builder, so the caller's
obligation is §7's.

### 7b. Evaluated htmx attributes run as script

**htmx evaluates these values as JavaScript**, so the only question of safety is who wrote them:

- `hx-on:*`, whose whole value is an event-handler body;
- an `hx-vals` or `hx-headers` value that begins `js:` or `javascript:`, which `src/render/jsx/types.ts` types as the same `string` as JSON;
- a bracketed `hx-trigger` filter, and an `hx-confirm` that begins `js:`;
- a `js:` string inside an `hx-boost` or `hx-config` value;
- a request verb whose URL begins `js:` or `javascript:` (§7a).

<!-- rule:forge-htmx-evaluated-literal --> This is §7's trust obligation at the point where it weighs most: a broken obligation here is direct
evaluation, not a misrouted swap. `createHxAttrs` and the renderer drop most of these forms, and the tests in `src/render/htmx/htmx-attrs.test.ts`
and `src/render/jsx/render-to-string.test.ts` pin each drop. Neither drops a hand-written `js:` `hx-vals` or `hx-headers`, or a bracketed trigger
filter written in markup. [`FORGE_REVIEW.md` §6](./FORGE_REVIEW.md#6-valid-patterns--do-not-flag) records that residual. A trigger built from
request data therefore goes through `createHxAttrs`, never into a hand-written `hx-trigger`. That drop covers any `[`, an attribute selector such as
`from:[name=q]` included, because telling a selector from a filter would mean parsing the trigger as htmx does.

**The renderer drops every `hx-on` spelling by name, as it drops a bare `on*`.** htmx reads the attribute after the parser decodes entities, so
escaping cannot make one safe. Markup written through `markSafeHtml` or `SafeHtml` is the trusted bypass, and an `hx-on` there answers to the rule
above alone. A custom htmx `config.prefix` other than `data-hx-` is outside the drop.

**A CSP without `'unsafe-eval'` is the second layer, a backstop and not a permission model.** htmx compiles every evaluated form through the
`Function` constructor, which only `'unsafe-eval'` permits. The string `'unsafe-eval'` is refused in every directive
([`SECURITY_HARDENING.md` §2e](./SECURITY_HARDENING.md#2e-default-header-set)), so only an import of `unsafeEval` removes the layer, where a
reviewer reads it in the diff. Under enforced Trusted Types the constructor stays refused even then, because `forge-htmx` gives htmx no policy for
it. The layer exists only on a route that `createSecurityHeaders` or `applySecurityHeaders` reaches; the rule above depends on neither.

<!-- rule:forge-jsx-no-hx-on-type --> TypeScript does not check a JSX attribute whose name contains a hyphen (§9), so `hx-on:click` compiles on any
element anyway. Typing it would advertise an attribute that never renders.

## 8. The form-independent sync default

<!-- rule:forge-htmx-default-selector-safe --> `createInlineValidationAttrs`'s `sync` defaults to `this:abort`, because htmx resolves `closest form`
at request time without a null check and throws silently for a field with no enclosing `<form>`.

## 9. Inheritance is explicit — createHxAttrs emits hx-boost:inherited

**`createHxAttrs({ boost })` emits `hx-boost:inherited`, because htmx 4 applies an attribute only to the element that carries it.** Its
`implicitInheritance` setting is off, and forge leaves it off. A bare `hx-boost` on `<body>` or `<nav>` therefore boosts no link inside it, a silent
loss rather than an error. Boost is the one attribute whose ordinary home is a container.

**A hand-written bare `hx-boost` on a container is a defect that only review catches.** `src/render/jsx/types.ts` types `hx-boost:inherited`, but
TypeScript does not check a hyphenated JSX attribute name, so a bare or misspelled `hx-*` name compiles.

## 10. A page or a fragment — `isPartial` reads `HX-Request-Type`

<!-- rule:forge-htmx-partial-by-request-type --> htmx 4 sends `HX-Request: true` on every request, a boosted navigation and a history restore
included, and both need a whole page back. A history restore answered with a fragment puts that fragment where the body was. `HX-Request-Type` is
htmx's own statement of what it will do with the response, so only `partial` reads as a fragment. An absent or unknown value reads as the page
every client can use.

**`isPartial` is a rendering hint on the same terms as `isHxRequest` (§7).** The client sets `HX-Request-Type`, so it never decides whether the
caller is allowed.

## 11. Responses vary on the htmx headers they read

**Every htmx accessor queues `Vary` for the headers it reads, on every call.** One URL answers both a page and a fragment, and a cache keyed on the
URL alone serves whichever it stored. A `private` page is still kept by the browser's HTTP cache and back-forward cache. A `definePage` with `cache`
adds both htmx request headers on its own, so a view that reads the headers directly still varies. `src/render/htmx/htmx-headers.test.ts` and
`src/app/page.test.ts` pin the behavior.
