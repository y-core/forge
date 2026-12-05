---
title: HTMX Integration
description: "The trust posture governing server-side HTMX attribute emission: which values shall be developer-supplied, and why none of them are sanitized."
audience: consumer
---

# HTMX integration

> Owns the rulings behind forge's server-side HTMX surface — the trust posture on emitted attribute values, the ruling that `isHxRequest` is **not**
> a security boundary (§7), which attribute forge marks as inherited (§9), and how a handler tells a page request from a fragment request (§10). The
> exports, their signatures, and every usage example are owned by `src/render/htmx/README.md`.
>
> Reader: a developer who emits `hx-*` attributes from a handler or a component, or who reviews whether one is safe.
>
> Defers to: [`SECURITY_HARDENING.md`][sh-3e] §3e and §2d for the guards that shall accompany it and for automatic URL sanitization;
> [`SECURITY_HARDENING.md`][sh-2g] §2g for the `forge-htmx` Trusted Types policy; [`UI_SSR_COMPONENTS.md`][usc] for the components these attributes
> land on.

---

## 0. Quick Reference

- §7 Trust posture — developers supply selectors and JSON values: why trust is the only defense for them
- §7a URL-valued hx attributes are deliberately unsanitized: why `"#"` is the wrong refusal here, why `bindAttr` removes a request attribute bound
  to a script URL instead, and the runtime layers beneath that reason
- §7b Evaluated htmx attributes run as script: `hx-on:*`, `js:`-prefixed values and trigger filters — the construction rule, the CSP and
  Trusted Types beneath it, and why `hx-on:*` stays untyped
- §8 The form-independent sync default: why `closest form` is not a safe default
- §9 Inheritance is explicit — hxAttrs emits hx-boost:inherited: the one attribute forge marks as reaching descendants
- §10 A page or a fragment — `isPartial` reads `HX-Request-Type`: why a history restore needs a page, and what an absent value means

---

## 7. Trust posture — developers supply selectors and JSON values

<!-- rule:forge-htmx-trusted-selectors --> The **selector- and JSON-valued** htmx attributes are client-side behavioral directives that escaping
cannot neutralize: an escaped selector is merely a broken one. So trust is the only defense for each one that `hxAttrs` and the pattern helpers
produce:

- **A CSS selector**, such as `hx-target` or `hx-include`. A user-controlled value can retarget a swap to overwrite arbitrary DOM, or exfiltrate
  other form fields via `hx-include`.
- **A trigger or sync expression**, such as `hx-trigger` or `hx-sync`, each with its own mini-syntax.
- **JSON**, such as `hx-vals` (`values`) or `hx-headers` (`headers`), injected into every request. A user-controlled value can forge request
  parameters or headers.
- **An `hx-swap-oob` selector** from `oobSwap`/`oobAppend`, which picks the swap target client-side.

`HxAttrsProps` in `src/render/htmx/types.ts` owns which props `hxAttrs` accepts, and so which attributes fall in each kind.

This applies to the pattern helpers too, which forward their `target`/`select`/`trigger` arguments verbatim into `hxAttrs`. Build these values from
route definitions and static configuration, not from request data.

The URL-valued props those same helpers forward — `get`, `post` and the rest — are a **disjoint set** governed by §7a, which reaches the same
obligation for a different reason.

**`isHxRequest` is a UX routing hint and never a security boundary**, because `HX-Request` is a header any caller can set: it decides _how to
render_, never _whether the caller is allowed_. Neither it nor the attribute values substitute for `originProtection`/`crossOriginProtection` and
the app's CSRF policy on mutation routes.

### 7a. URL-valued hx attributes are deliberately unsanitized

The URL-valued htmx props — the request verbs, `pushUrl` and `replaceUrl` — carry addresses rather than selectors, so §7's argument does not reach
them: escaping a URL does not break it, and a sanitizer would not corrupt a legitimate value. They are nonetheless emitted verbatim. The attribute
names the JSX renderer routes through `safeUrl` are owned by `src/render/jsx/render-to-string.ts`, and no `hx-*` name is among them. **That is a
decision, not an oversight, and the reason is what `safeUrl` does on rejection.**

**`safeUrl` maps a rejected URL to `"#"`, and `"#"` is not inert on an `hx-*` attribute**: on an `hx-get` it names the current page, so htmx would
issue a real request and swap the response, turning a loud refusal into a silent wrong success.

**A request attribute driven by a signal is removed while its value is a script URL, and never collapsed to `"#"`**, because a signal seeded from
`data-island-state` is as reachable as a request parameter. `bindAttr` owns which attributes and spellings it tests. Removal fails closed where
`"#"` would fail open, and the next safe value writes the attribute back.

Further runtime layers sit **underneath** that reason. Neither is the control, and neither would justify the attributes being unsanitized on its
own:

- **`forge-htmx` refuses a request URL that begins `js:` or `javascript:`.** htmx 4 evaluates such a URL as script instead of fetching it, so the
  pseudo-URL that makes an `href` dangerous would execute from an `hx-get` too. The `forge-htmx` extension that `ui/client/htmx` registers cancels
  the request before htmx reaches that step, and logs the element it refused. It applies the same prefix test that htmx applies, on every page,
  whether or not Trusted Types is enforced ([`SECURITY_HARDENING.md`][sh-2g] §2g).
- **The runtime and the CSP each refuse a cross-origin fetch.** htmx 4 passes `config.mode`, `"same-origin"` by default, to every `fetch`, and no
  element's `hx-config` can override it. A consumer's `connect-src` directive ([`SECURITY_HARDENING.md`][sh-2a] §2a) bounds where a request may go
  at all.

The caller's obligation is therefore identical to §7's even though the argument differs. What changes is the remedy available when that obligation
is broken. For a selector no remedy exists. For a URL a remedy exists, and the reason above rejects it.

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
- **A verb attribute whose URL begins `js:` or `javascript:`.** `forge-htmx` refuses it before htmx evaluates it (§7a), so the rule below is not the
  only thing standing in front of it.

<!-- rule:forge-htmx-evaluated-literal --> Literal authorship is the one control, and it is the same for each. It is not a stronger version of §7's
trust obligation. It is the same obligation at the point where it carries the most weight, because here a broken obligation is direct evaluation
rather than a misrouted swap.

**`hxAttrs` cannot emit a `js:` value** — its `values` and `headers` are JSON-encoded (`src/render/htmx/htmx-attrs.ts`) — so the exposure is a
hand-written attribute. `<Form>` likewise refuses to merge a CSRF token into an `hx-headers` value it cannot parse as JSON (`src/ui/core/form.tsx`).

**The renderer emits `hx-on:*` verbatim.** The JSX renderer's `on*` filter drops attributes whose lowercased name begins `on`, and `hx-on:click`
deliberately falls outside it. Escaping does not help, because htmx reads the attribute after the parser decodes entities. The exemption is listed
in [`FORGE_REVIEW.md`][fr-6] §6, the other half of the record that [`BOUNDARIES.md`][b-5c] §5c requires.

A CSP without `'unsafe-eval'` is the **second** layer — a backstop, not a permission model. htmx compiles an `hx-on:*` body with `new Function`,
which only `'unsafe-eval'` permits. By default, forge's emitted policy carries that source in no directive. The **string** `'unsafe-eval'` is
refused in every directive ([`SECURITY_HARDENING.md`][sh-2e] §2e), so no directive list assembled from config, an env var or a pasted snippet can
widen the policy into permitting it.

**A consumer that imports `UNSAFE_EVAL` removes this layer, by design**: naming that `@y-core/forge/security` symbol in `scriptSrc` is an import
that a reviewer reads in the diff, and forge owns only that the trade is visible. The layer also exists only on a route that reaches
`createSecurityHeaders` or `applySecurityHeaders`; the construction rule above depends on neither.

**htmx 4 has no switch of its own for the evaluated forms or for a swapped `<script>`, so the CSP and Trusted Types are the only layers beneath the
construction rule.** Every evaluated form compiles through the native `Function` constructor. That constructor is refused without `'unsafe-eval'`.
Under enforced Trusted Types it is refused even with `UNSAFE_EVAL`, because `forge-htmx` gives htmx no policy for it
([`SECURITY_HARDENING.md`][sh-2g] §2g). A `<script>` in swapped content passes through the policy's `createScript`, and the default CSP refuses it
unless nonced.

<!-- rule:forge-jsx-no-hx-on-type --> **The absence from the JSX attribute types is not a guard.** TypeScript does not check a JSX attribute whose
name contains a hyphen (§9), so `hx-on:click` compiles on any element today. Typing it would add autocomplete and no check.
`src/render/jsx/render-to-string.test.ts` asserts that `hx-on:click` renders verbatim.

---

## 8. The form-independent sync default

<!-- rule:forge-htmx-default-selector-safe --> `inlineValidation`'s `sync` defaults to `this:abort`,
because htmx resolves `closest form` at request time without a null check and throws silently for a field with no enclosing `<form>`.

---

## 9. Inheritance is explicit — hxAttrs emits hx-boost:inherited

**htmx 4 applies an attribute only to the element that carries it, unless the name ends `:inherited`.** Its `implicitInheritance` setting defaults
to off, and forge leaves it off. So an `hx-boost="true"` on `<body>` or `<nav>` boosts that element alone, and no link inside it — a silent loss of
boosted navigation rather than an error.

**`hxAttrs({ boost })` therefore emits `hx-boost:inherited`**, because boost is the one htmx attribute whose ordinary home is a container reaching
its descendants. `src/render/htmx/htmx-attrs.ts` owns which attributes take the suffix.

**`src/render/jsx/types.ts` types `hx-boost:inherited` and not a bare `hx-boost`, but a bare `hx-boost` is not a type error.** TypeScript does not
check a JSX attribute whose name contains a hyphen against the element's props, so a hand-written `hx-boost` compiles, as does a misspelled `hx-*`
name. The guard is `hxAttrs`, and `src/render/htmx/htmx-attrs.test.ts` pins the name it emits. A hand-written bare `hx-boost` on a container is the
defect, and review is what catches it.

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

[b-5c]: ../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception
[fr-6]: ./FORGE_REVIEW.md#6-valid-patterns--do-not-flag
[sh-2a]: ./SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern
[sh-2e]: ./SECURITY_HARDENING.md#2e-default-header-set
[sh-2g]: ./SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-3e]: ./SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[usc]: ./UI_SSR_COMPONENTS.md
