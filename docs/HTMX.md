---
title: HTMX Integration
description: "The trust posture governing server-side HTMX attribute emission: which values shall be developer-supplied, and why none of them are sanitized."
audience: consumer
---

# HTMX integration

> Owns the rulings behind forge's server-side HTMX surface — the trust posture on emitted attribute values, the ruling that `isHxRequest` is **not**
> a security boundary (§7), which attribute forge marks as inherited (§9), how a handler tells a page request from a fragment request (§10), and why
> a response that read an htmx header varies on it (§11). The exports, their signatures, and every usage example are owned by
> `src/render/htmx/README.md`.
>
> Reader: a developer who emits `hx-*` attributes from a handler or a component, or who reviews whether one is safe.
>
> Defers to: [`SECURITY_HARDENING.md`][sh-3e] §3e and §2d for the guards that shall accompany it and for automatic URL sanitization;
> [`SECURITY_HARDENING.md`][sh-2g] §2g for the `forge-htmx` Trusted Types policy; [`UI_SSR_COMPONENTS.md`][usc] for the components these attributes
> land on.

---

## 0. Quick Reference

- §7 Trust posture — developers supply selectors and JSON values: why trust is the only defense for them
- §7a URL-valued hx attributes are never rewritten: why `"#"` is the wrong refusal here, why the renderer and `bindAttr` remove a request attribute
  carrying a script URL instead, and the runtime layers beneath that reason
- §7b Evaluated htmx attributes run as script: `hx-on:*`, `js:`-prefixed values and trigger filters — the construction rule, why the renderer drops
  every `hx-on` spelling, and the CSP and Trusted Types beneath it
- §8 The form-independent sync default: why `closest form` is not a safe default
- §9 Inheritance is explicit — createHxAttrs emits hx-boost:inherited: the one attribute forge marks as reaching descendants
- §10 A page or a fragment — `isPartial` reads `HX-Request-Type`: why a history restore needs a page, and what an absent value means
- §11 Responses vary on the htmx headers they read: why every htmx accessor queues `Vary` for the headers it reads

---

## 7. Trust posture — developers supply selectors and JSON values

<!-- rule:forge-htmx-trusted-selectors --> The **selector- and JSON-valued** htmx attributes are client-side behavioral directives that escaping
cannot neutralize: an escaped selector is merely a broken one. So trust is the only defense for each one that `createHxAttrs` and the pattern
helpers produce:

- **A CSS selector**, such as `hx-target` or `hx-include`. A user-controlled value can retarget a swap to overwrite arbitrary DOM, or exfiltrate
  other form fields via `hx-include`.
- **A trigger or sync expression**, such as `hx-trigger` or `hx-sync`, each with its own mini-syntax.
- **JSON**, such as `hx-vals` (`values`) or `hx-headers` (`headers`), injected into every request. A user-controlled value can forge request
  parameters or headers.
- **An `hx-swap-oob` selector** from `createOobSwapAttrs`/`createOobAppendAttrs`, which picks the swap target client-side.

`HxAttrsProps` in `src/render/htmx/types.ts` owns which props `createHxAttrs` accepts, and so which attributes fall in each kind.

This applies to the pattern helpers too, which forward their `target`/`select`/`trigger` arguments verbatim into `createHxAttrs`. Build these values
from route definitions and static configuration, not from request data. A signal is request data in this sense, since it is seeded from
`data-island-state`: `bindAttr` refuses to bind any of these attributes, and `hx-swap`, whose `show:` and `scroll:` modifiers carry a
selector, by `isBindAttrRefused` (`src/ui/contracts/bind-contract.ts`).

The URL-valued props those same helpers forward — `get`, `post` and the rest — are a **disjoint set** governed by §7a, which reaches the same
obligation for a different reason.

**`isHxRequest` is a UX routing hint and never a security boundary**, because `HX-Request` is a header any caller can set: it decides _how to
render_, never _whether the caller is allowed_. Neither it nor the attribute values substitute for
`createOriginProtection`/`createCrossOriginProtection` and the app's CSRF policy on mutation routes.

### 7a. URL-valued hx attributes are never rewritten

The URL-valued htmx props — the request verbs, `pushUrl` and `replaceUrl` — carry addresses rather than selectors, so §7's argument does not reach
them: escaping a URL does not break it, and a sanitizer would not corrupt a legitimate value. They are nonetheless emitted verbatim or not at all.
The attribute names the JSX renderer routes through `sanitizeUrl` are owned by `src/render/jsx/render-to-string.ts`, and no `hx-*` name is among
them. **That is a decision, not an oversight, and the reason is what `sanitizeUrl` does on rejection.**

**`sanitizeUrl` maps a rejected URL to `"#"`, and `"#"` is not inert on an `hx-*` attribute**: on an `hx-get` it names the current page, so htmx
would issue a real request and swap the response, turning a loud refusal into a silent wrong success.

**A request attribute whose value is a script URL is removed, and never collapsed to `"#"`.** The JSX renderer drops one at render time, and
`bindAttr` removes one driven by a signal, because a signal seeded from `data-island-state` is as reachable as a request parameter. Both apply
`isBoundScriptUrl` (`src/ui/contracts/bind-contract.ts`), which owns the test: every spelling of a request verb, `data-hx-` and the `:inherited`
and `:append` suffixes included, whose value begins `js:` or `javascript:` once whitespace and control characters are stripped. `hx-push-url` and
`hx-replace-url` are outside it and render verbatim. Removal fails closed where `"#"` would fail open, and the next safe value writes a bound
attribute back.

**`createHxHeaders` removes a refused URL the same way.** Its `redirect`, `pushUrl` and `replaceUrl` become `HX-Redirect`, `HX-Push-Url` and
`HX-Replace-Url`, which htmx navigates to or writes into history with no attribute renderer in between. A value that `sanitizeUrl` would collapse
to `"#"` (any scheme but http, https, mailto and tel, and a protocol-relative `//host`) is omitted, never collapsed and never thrown on: a `"#"`
would push or navigate to the current page, and omission leaves the other directives and the response intact, as the renderer leaves the element.

Further runtime layers sit **underneath** that removal. Neither is the control, and neither would justify the attributes being unsanitized on its
own:

- **`forge-htmx` refuses a request URL that begins `js:` or `javascript:`.** htmx 4 evaluates such a URL as script instead of fetching it, so the
  pseudo-URL that makes an `href` dangerous would execute from an `hx-get` too. The `forge-htmx` extension that `ui/client/htmx` registers cancels
  the request before htmx reaches that step, and logs the element it refused. It applies the same prefix test that htmx applies, on every page,
  whether or not Trusted Types is enforced ([`SECURITY_HARDENING.md`][sh-2g] §2g).
- **The runtime and the CSP each refuse a cross-origin fetch.** htmx 4 passes `config.mode`, `"same-origin"` by default, to every `fetch`, and no
  element's `hx-config` can override it. A consumer's `connect-src` directive ([`SECURITY_HARDENING.md`][sh-2a] §2a) bounds where a request may go
  at all.

The caller's obligation is therefore identical to §7's even though the argument differs. What changes is the remedy available when that obligation
is broken. For a selector no remedy exists. For a URL the reason above rejects `"#"`, and removal reaches only a script URL, so a hostile
same-origin path still reaches the request builder.

<!-- rule:forge-render-url-attrs-no-hx --> `src/render/jsx/render-to-string.test.ts` pins the exclusion: an element that carries one value on both
`href` and `hx-push-url` renders `href="#"` beside an unchanged `hx-push-url`. The assertion fails the moment the two are treated alike.

### 7b. Evaluated htmx attributes run as script

What htmx evaluates is the exception to both sections above. htmx does not match these as a selector (§7) or hand them to a request builder (§7a) —
it **evaluates** them as JavaScript. So unlike an `hx-target` the value is not merely uncheckable, and unlike an `hx-get` it is not merely a string:
it is script, and the only thing that decides whether it is safe is who wrote it.

- **`hx-on:*`**, whose whole value is an event-handler body.
- **`hx-vals` and `hx-headers` whose value begins `js:`** (`javascript:` is the accepted alias). The rest of the attribute is then an expression
  that htmx evaluates per request rather than the JSON it otherwise parses. `src/render/jsx/types.ts` types both as a raw `string`, so nothing in
  the type surface tells the two forms apart.
- **An `hx-trigger` filter in square brackets, and an `hx-confirm` whose value begins `js:`.** Each is an expression that htmx evaluates when the
  trigger fires.
- **An `hx-boost` or `hx-config` value carrying a `js:` string**, such as `confirm:"js:…"` or `action:"js:…"`. htmx merges the value into
  the request it builds, so the string runs as the confirmation or request URL it replaces.
- **A verb attribute whose URL begins `js:` or `javascript:`.** The renderer drops it and `forge-htmx` refuses it before htmx evaluates it (§7a),
  so the rule below is not the only thing standing in front of it.

<!-- rule:forge-htmx-evaluated-literal --> Literal authorship is the one control, and it is the same for each. It is not a stronger version of §7's
trust obligation. It is the same obligation at the point where it carries the most weight, because here a broken obligation is direct evaluation
rather than a misrouted swap.

**Which layer drops each form.** `createHxAttrs` (`src/render/htmx/htmx-attrs.ts`) drops what a typed prop could carry, and the JSX renderer
(`src/render/jsx/render-to-string.ts`) drops what a hand-written attribute could. Where neither does, literal authorship is the only control:

| Evaluated form | `createHxAttrs` | The renderer |
| --- | --- | --- |
| `hx-on:*` | has no prop for one | drops every spelling, below |
| a `js:` `hx-vals` or `hx-headers` | cannot emit one: it JSON-encodes `values` and `headers` | none: it emits a hand-written one as written |
| a `js:` or `javascript:` `hx-confirm` | drops it | drops it, in either prefix and with any modifier suffix, under any `metaCharacter` |
| a bracketed `hx-trigger` filter | drops any `trigger` that contains `[` | none: it emits a hand-written one as written |
| a `js:` string in `hx-boost` or `hx-config` | cannot emit one: `boost` is a boolean | drops it, read as htmx's config parser reads it |
| a `js:` or `javascript:` verb URL | passes it on, and the renderer drops it | drops it (§7a) |

Both drop a confirmation through the one `isScriptConfirm` (`src/ui/contracts/bind-contract.ts`), which matches the scheme in any casing after
trimming. `createHxAttrs` drops a bracketed selector in a trigger's `from:` with a filter, because it does not parse htmx's trigger grammar to
tell the two apart. Markup written through `markSafeHtml` or `SafeHtml` passes every layer. `<Form>` likewise refuses to merge a CSRF token into an
`hx-headers` value it cannot parse as JSON (`src/ui/core/form.tsx`). The renderer's raw emission of a hand-written `js:` `hx-vals` or `hx-headers`,
and of a bracketed trigger filter written in markup, such as `click[ctrlKey]`, is listed in [`FORGE_REVIEW.md`][fr-6] §6, the other half of
the record that [`BOUNDARIES.md`][b-5c] §5c requires. A trigger built from request data goes through `createHxAttrs`, never into a
hand-written `hx-trigger`.

**The renderer drops every `hx-on` spelling, as it drops a bare `on*` name.** `hx-on:click`, `hx-on-click`, `hx-on::load`, `hx-on_click`, a bare
`hx-on` and each `data-hx-on` form are dropped in any casing, by the same `isHandlerAttr` (`src/ui/contracts/bind-contract.ts`) through which
`bindAttr` refuses them. Escaping could not make an emitted one safe, because htmx reads the attribute after the parser decodes entities, so the
name is all a renderer can judge. No prop or option restores one: markup written through `markSafeHtml` or `SafeHtml` is the trusted bypass, and an
`hx-on` handler there answers to the construction rule above alone. A custom htmx `config.prefix` other than `data-hx-` is outside the drop.

A CSP without `'unsafe-eval'` is the **second** layer — a backstop, not a permission model. htmx compiles an `hx-on:*` body with `new Function`,
which only `'unsafe-eval'` permits. By default, forge's emitted policy carries that source in no directive. The **string** `'unsafe-eval'` is
refused in every directive ([`SECURITY_HARDENING.md`][sh-2e] §2e), so no directive list assembled from config, an env var or a pasted snippet can
widen the policy into permitting it.

**A consumer that imports `unsafeEval` removes this layer, by design**: naming that `@y-core/forge/security` symbol in `scriptSrc` is an import
that a reviewer reads in the diff, and forge owns only that the trade is visible. The layer also exists only on a route that reaches
`createSecurityHeaders` or `applySecurityHeaders`; the construction rule above depends on neither.

**htmx 4 has no switch of its own for the evaluated forms or for a swapped `<script>`, so the CSP and Trusted Types are the only layers beneath the
construction rule.** Every evaluated form compiles through the native `Function` constructor. That constructor is refused without `'unsafe-eval'`.
Under enforced Trusted Types it is refused even with `unsafeEval`, because `forge-htmx` gives htmx no policy for it
([`SECURITY_HARDENING.md`][sh-2g] §2g). A `<script>` in swapped content passes through the policy's `createScript`, and the default CSP refuses it
unless nonced.

<!-- rule:forge-jsx-no-hx-on-type --> **The JSX attribute types leave `hx-on` out, because the renderer drops it.** TypeScript does not check a JSX
attribute whose name contains a hyphen (§9), so `hx-on:click` still compiles on any element; typing it would advertise an attribute that never
renders. `src/render/jsx/render-to-string.test.ts` asserts that every `hx-on` spelling is dropped.

---

## 8. The form-independent sync default

<!-- rule:forge-htmx-default-selector-safe --> `createInlineValidationAttrs`'s `sync` defaults to `this:abort`,
because htmx resolves `closest form` at request time without a null check and throws silently for a field with no enclosing `<form>`.

---

## 9. Inheritance is explicit — createHxAttrs emits hx-boost:inherited

**htmx 4 applies an attribute only to the element that carries it, unless the name ends `:inherited`.** Its `implicitInheritance` setting defaults
to off, and forge leaves it off. So an `hx-boost="true"` on `<body>` or `<nav>` boosts that element alone, and no link inside it — a silent loss of
boosted navigation rather than an error.

**`createHxAttrs({ boost })` therefore emits `hx-boost:inherited`**, because boost is the one htmx attribute whose ordinary home is a container
reaching its descendants. `src/render/htmx/htmx-attrs.ts` owns which attributes take the suffix.

**`src/render/jsx/types.ts` types `hx-boost:inherited` and not a bare `hx-boost`, but a bare `hx-boost` is not a type error.** TypeScript does not
check a JSX attribute whose name contains a hyphen against the element's props, so a hand-written `hx-boost` compiles, as does a misspelled `hx-*`
name. The guard is `createHxAttrs`, and `src/render/htmx/htmx-attrs.test.ts` pins the name it emits. A hand-written bare `hx-boost` on a container
is the defect, and review is what catches it.

---

## 10. A page or a fragment — `isPartial` reads `HX-Request-Type`

<!-- rule:forge-htmx-partial-by-request-type --> `isPartial` reads `HX-Request-Type` rather than `HX-Request`, because htmx 4 sends `HX-Request:
true` on every request it issues, a boosted navigation and a history restore included, and htmx needs a whole page back for both. A history restore
answered with a fragment puts that fragment where the body was. `HX-Request-Type` is htmx's own statement of what it will do with the response. So
only `partial` reads as a fragment, and an absent or unrecognized value reads as the page that every client can use.
`src/render/htmx/htmx-headers.test.ts` pins each case.

**`isPartial` is a rendering hint on the same terms as `isHxRequest`** (§7). `HX-Request-Type` is a header the client sets, so it decides how to
render and never whether the caller is allowed.

---

## 11. Responses vary on the htmx headers they read

**Every htmx accessor queues `Vary` for the htmx headers it reads**, because one URL answers both a page and a fragment, and a cache keyed on the
URL alone serves whichever it stored. A `private` page is still kept by the browser's HTTP cache and back-forward cache, so the default page
`scope` does not prevent it. Each accessor queues on every call, an htmx-less request included, because the page it answers is a variant too. The
value rides the pending-header channel, which appends a queued `Vary` to the response's own ([`SECURITY_HARDENING.md`][sh-2a] §2a), so it
reaches the response whichever builder made it. A name already queued or already set is not repeated.

A `definePage` with `cache` adds `HX-Request` and `HX-Request-Type` on its own, so a cached page varies even when its view reads the headers
directly. `src/render/htmx/htmx-headers.test.ts`, `src/context/pending-headers.test.ts` and `src/app/forge-app.test.ts` pin the behavior.

---

[b-5c]: ../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception
[fr-6]: ./FORGE_REVIEW.md#6-valid-patterns--do-not-flag
[sh-2a]: ./SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern
[sh-2e]: ./SECURITY_HARDENING.md#2e-default-header-set
[sh-2g]: ./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-3e]: ./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[usc]: ./UI_SSR_COMPONENTS.md
