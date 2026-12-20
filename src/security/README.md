---
title: Transport-Layer Hardening
description: "Transport-layer hardening for a Forge app: CSP nonces, cross-origin guards, CORS, rate limiting, request identity, a shared-secret check, webhooks, and Web Bot Auth signatures."
audience: consumer
---

# `@y-core/forge/security`

Hardening at the HTTP layer: which scripts the browser may run, which origins may talk to you, how often one client may send requests, and what to
call this request in the logs — all decided before your handler sees the request. Webhooks are the exception, because they are signed on the way out
and verified inside the handler that receives them. So is the shared-secret check, which a deep health route runs as its `access`, and so is Web
Bot Auth signature verification, which you call where you act on its result.

This namespace works on the raw HTTP layer only; it knows nothing about users, sessions or application state ([`BOUNDARIES.md`][b-2] §2).

```ts
import { createCors, createSecurityHeaders, getNonce, nonceKey, createOriginProtection, createRateLimiter, createRequestIdMiddleware } from "@y-core/forge/security";
```

**CSRF tokens are not here.** Minting and verifying them is `@y-core/forge/form`'s work; the origin guards below are a complementary defense, not a
token mechanism. See [Combining the guards against CSRF][sec-anchor].

---

## Getting started

A request id and the security headers belong at app level, on every route.

```ts
import { createSecurityHeaders, nonceKey, createRequestIdMiddleware } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware());
app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey] }));
```

`createSecurityHeaders` mints a fresh nonce per request, substitutes it wherever the `nonceKey` placeholder appears in your directives, and
queues the whole header set onto the response. Which headers are in that set, and why each default is what it is, are
[`SECURITY_HARDENING.md`][sh-2e] §2e's.

Where `createSecurityHeaders` goes relative to `createRequestIdMiddleware` and to anything that reads the nonce is
[`ROUTING_AND_MIDDLEWARE.md`][ram-3d] §3d's.

Everything else is route-scoped. Compose the chain with `applyMiddlewareChain` (`@y-core/forge/app`), which registers `createRequestIdMiddleware`
and the security headers in the canonical order for you ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e) and replaces the two `app.use` lines above. Put
a mutating route's origin check on a guard group, and register `createCors` after the chain:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createCors, nonceKey } from "@y-core/forge/security";

applyMiddlewareChain(app, {
  securityHeaders: { scriptSrc: ["'self'", nonceKey] },
  csrf: { ring: csrfRing, subject: false },
  guards: [{ paths: ["/form/*"], origin: { allowedOrigins: config.allowedOrigins } }],
});
app.use("/api/*", createCors({ origins: ["https://app.example.com"] }));
```

---

## Putting the nonce on a script tag

The emitted policy carries no `'unsafe-inline'`, so a `<script>` runs only if it carries this request's nonce. `getNonce(c)` is how markup gets it.

```tsx
import type { AppContext } from "@y-core/forge/context";
import { getNonce } from "@y-core/forge/security";

export function Page(c: AppContext) {
  const nonce = getNonce(c);
  return <script nonce={nonce} src='/assets/js/main.js' />;
}
```

Header and markup cannot disagree: the `nonceKey` placeholder resolves to exactly the value `getNonce` returns. `nonceKey` itself is never
emitted to a client, so `getNonce(c)` is the only source of the request's nonce.

A response built **outside** the middleware chain — an error page raised before the chain runs, say — was never seen by `createSecurityHeaders`.
Mint the nonce yourself, render with it, then harden the response with that same value:

```ts
import { createHtmlResponse } from "@y-core/forge/http";
import { applySecurityHeaders } from "@y-core/forge/security";

function errorPage(): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return applySecurityHeaders(createHtmlResponse(renderErrorPage(nonce)), { nonce });
}
```

`applySecurityHeaders` takes every option `createSecurityHeaders` takes, plus that optional `nonce`, and mints a fresh one when you omit it. The
app's last-resort `500` already ships baseline-hardened on its own — that path is [`FORGE_ERRORS.md`][fe-5b] §5b's.

**`getNonce` never throws; it answers `""`.** A forgotten `createSecurityHeaders` registration therefore shows up as scripts silently blocked — the
empty attribute satisfies no policy, so the script fails closed rather than running unnonced. When a script is not running, check middleware order
first ([`ROUTING_AND_MIDDLEWARE.md`][ram-3d] §3d).

---

## Widening the policy for a third-party origin

A directive you pass replaces its default outright, so name `'self'` and `nonceKey` again when you widen one. `scriptSrc`, `connectSrc`, `frameSrc`,
`imgSrc`, `styleSrc` and `fontSrc` all have defaults; `workerSrc` and `childSrc` have none and are emitted only when you pass them.

For Cloudflare Turnstile, `TURNSTILE_CSP` is the CDN origin as a constant, so the string is never spelled out in the app:

```ts
import { createSecurityHeaders, nonceKey, TURNSTILE_CSP } from "@y-core/forge/security";

app.use(
  "*",
  createSecurityHeaders({
    scriptSrc: ["'self'", nonceKey, TURNSTILE_CSP],
    connectSrc: ["'self'", TURNSTILE_CSP],
    frameSrc: ["'self'", TURNSTILE_CSP],
  }),
);
```

**`script-src` has a second route.** `mountTurnstile` copies the page's own nonce onto the `api.js` tag it injects, reading it off an already-nonced
`<script>`'s `nonce` **property**, so `scriptSrc: ["'self'", nonceKey, "'strict-dynamic'"]` covers Cloudflare's script and everything it loads in
turn, with no CDN origin in `script-src`. `frameSrc` and `connectSrc` still need `TURNSTILE_CSP`: `strict-dynamic` governs script loading only, and
the challenge itself runs in an iframe. A page that sets no nonce gets a bare tag and needs the first shape.

To widen a directive on top of an options object you already have, `mergeSecurityHeaders` concatenates each source list, backfilling a directive the
base never mentioned with its default before the concatenation:

```ts
import { mergeSecurityHeaders } from "@y-core/forge/security";

const withCdnSheet = mergeSecurityHeaders(baseHeaders, { styleSrc: ["https://cdn.example.com"] });
// style-src 'self' https://cdn.example.com — the app's own stylesheet survives
```

**For web fonts, self-host rather than widen.** The asset pipeline's `fonts.downloads` fetches at build time and serves same-origin, needing no CSP
change ([`src/tooling/assets/README.md`][assets-readme]); why a font CDN is the wrong default is [`SECURITY_HARDENING.md`][sh-2e] §2e's.

---

## Opting out of a CSP restriction

Every unsafe CSP keyword stays reachable, but only as a symbol you import by name. The string spelling throws in every directive,
case-insensitively, at both entry points — `createSecurityHeaders` at construction and `applySecurityHeaders` per call. So a weakening is greppable
as an `UNSAFE_` import; why that asymmetry is the control is [`SECURITY_HARDENING.md`][sh-2e] §2e's.

The choice you are making is how much you hand back:

| Import | Hands back |
| --- | --- |
| `wasmUnsafeEval` | WebAssembly compilation, and no JavaScript `eval` — the narrowest, and what a Wasm consumer needs |
| `unsafeHashes` | Hashed inline event handlers (`onclick="…"`), without admitting an inline `<script>` block |
| `unsafeEval` | `eval` and `new Function` — which re-opens htmx's compilation of a `js:` value and of an `hx-on` handler in `markSafeHtml` markup ([`HTMX.md`][h-7b] §7b) |
| `unsafeInline` | Every inline `<script>` and `<style>` — the whole nonce contract |

The table runs from narrowest to widest. Take the first row that covers your need, never a wider one.

```ts
import { createSecurityHeaders, nonceKey, wasmUnsafeEval } from "@y-core/forge/security";

// script-src 'self' 'nonce-<base64url>' 'wasm-unsafe-eval'
app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey, wasmUnsafeEval] }));

// Throws, and the message names wasmUnsafeEval as the way to say it deliberately.
createSecurityHeaders({ scriptSrc: ["'self'", "'wasm-unsafe-eval'"] });
```

A symbol goes in any source list and renders as its token in that directive alone; `mergeSecurityHeaders` carries one through like any other
source. `UnsafeCspSource` names the union type.

**`unsafeInline` beside a nonce or a hash throws.** CSP Level 3 has the browser ignore `'unsafe-inline'` in any directive that also carries a nonce
or a hash source, so that pair is an opt-out which cannot take effect; the validator refuses it at construction. State the directive without the
nonce instead: `scriptSrc: ["'self'", unsafeInline]`.

That bites through a merge too. `scriptSrc` defaults to `["'self'", nonceKey]` and `mergeSecurityHeaders` backfills that default, so merging
`{ scriptSrc: [unsafeInline] }` onto a base that never mentioned `scriptSrc` yields `'self'`, the nonce and `unsafeInline` together — and throws.
Name the whole directive in the merge, nonce omitted, when that is the policy you want.

---

## Rolling out a stricter policy in report-only first

A tightened policy that breaks a page breaks it for every visitor at once. Ship the candidate as `Content-Security-Policy-Report-Only` first: the
browser enforces nothing from it and reports every load it would have blocked. Trusted Types is the usual candidate:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";

app.use(
  "*",
  createSecurityHeaders({
    scriptSrc: ["'self'", nonceKey],
    reporting: { endpoint: "/csp-reports" },
    reportOnly: { trustedTypes: { policies: ["app"] } },
  }),
);
// reporting-endpoints: csp-endpoint="/csp-reports"
// content-security-policy-report-only: … require-trusted-types-for 'script'; trusted-types app; report-uri …; report-to csp-endpoint
```

**`reportOnly` states only what differs from the enforced policy.** Each field you put in it replaces the enforced one for the report-only policy;
each field you leave out is inherited. So the candidate above reports under the same `script-src` the page already enforces, plus Trusted Types.
Stating `scriptSrc` in `reportOnly` replaces the list outright, so name `'self'` and `nonceKey` again there as you would at the top level. Both
policies share the request's nonce.

**Read the reports at `endpoint`.** Give it a root-relative path, such as `/csp-reports`, and serve that route in the same app: the browser
resolves the path against the page, so every deployment reports to its own origin. An absolute `https` URL also works but names one origin, and
reports from any other deployment are then lost cross-origin. Anything else, `//host/path` and `csp-reports` included, throws at construction.

The browser posts a violation there by one of two routes: `report-to` names the `Reporting-Endpoints` group (`csp-endpoint` unless you set
`group`), and a `report-uri` fallback carrying the same value covers browsers that do not support `report-to` yet. Both go on the enforced
policy too, so a real block is reported as well.

**Promote the candidate once the reports go quiet.** Move `trustedTypes` to the top level and delete `reportOnly`:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";

createSecurityHeaders({
  scriptSrc: ["'self'", nonceKey],
  reporting: { endpoint: "/csp-reports" },
  trustedTypes: { policies: ["app"] },
});
```

Keep `reporting` after the promotion, so a regression still reaches you. `trustedTypes: { policies: [] }` allows no policy at all, and
`require: false` drops `require-trusted-types-for` while keeping the list of allowed names.

---

## Enforcing trusted types on an htmx page

A page that loads `ui/client/htmx` under Trusted Types swaps nothing until `forge-htmx` is on the list. A page that renders `<Turnstile>` also
needs `forge-turnstile`. Import both names from `ui/contracts`, because `security` does not re-export them:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";
import { HTMX_TRUSTED_TYPES_POLICY, TURNSTILE_TRUSTED_TYPES_POLICY } from "@y-core/forge/ui/contracts";

app.use(
  "*",
  createSecurityHeaders({
    scriptSrc: ["'self'", nonceKey],
    trustedTypes: { policies: [HTMX_TRUSTED_TYPES_POLICY, TURNSTILE_TRUSTED_TYPES_POLICY] },
  }),
);
```

What each policy may write, how a missing name fails, and what enforcing Trusted Types forbids on an htmx page are
[`SECURITY_HARDENING.md`][sh-2g] §2g's.

---

## Loosening the policy on one route

Some routes need a source the rest of the app should not have. A Web Worker script that compiles WebAssembly needs `wasmUnsafeEval`, and a page
should not carry it. `createRouteSecurityHeaders` widens the CSP on one route only:

```ts
import { createRouteSecurityHeaders, createSecurityHeaders, nonceKey, wasmUnsafeEval } from "@y-core/forge/security";

app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey] }));
app.use("/workers/*", createRouteSecurityHeaders({ scriptSrc: [wasmUnsafeEval] }));
// on /workers/* only: script-src 'self' 'nonce-<base64url>' 'wasm-unsafe-eval'
```

The route's options are laid over the app's by the same rules as `mergeSecurityHeaders`: each source list is added to the app's, not substituted
for it, and the route shares the request's nonce. It takes CSP options only, so `trustedTypes`, `reporting` and `reportOnly` are welcome but
`hsts`, `referrerPolicy` and the cross-origin policies are not.

**Register it after `createSecurityHeaders` on the same request.** Otherwise it throws, because it has no app policy to widen. A combination the
validator refuses, such as `unsafeInline` merged onto the default nonce, throws on the route's first request rather than at startup, so request
the route once in development after you add it.

---

## Declaring where a form may end

The browser checks every redirect after a form submission against the `form-action` of the page that submitted it, so a form whose redirect
leaves your origin must name the destination on that page ([`SECURITY_HARDENING.md`][sh-2h] §2h). `form-action` defaults to `'self'`. List a
destination your app always has in `formAction`:

```ts
import { createSecurityHeaders } from "@y-core/forge/security";

app.use("*", createSecurityHeaders({ formAction: ["'self'", "https://pay.example.com"] }));
// form-action 'self' https://pay.example.com
```

**`formAction` takes only `'self'` and serialized https origins.** An origin has no path and no trailing slash, so `https://pay.example.com/`
throws, and so do `*`, `https:`, a keyword and an empty list. `mergeSecurityHeaders` and `createRouteSecurityHeaders` append to the list and
collapse duplicates.

**A destination you learn only on the request is added with `addFormActionOrigin(c, origin)`**, once your code has verified it. It re-queues the
CSP and its Report-Only candidate with the origin added for this request alone, and adding the same origin again does nothing:

```ts
import { addFormActionOrigin } from "@y-core/forge/security";

// In a handler, after `checkout` is matched against your own configuration:
addFormActionOrigin(c, new URL(checkout.returnUrl).origin);
```

It throws when `createSecurityHeaders` has not run on the request, and when `origin` is not a serialized https origin, `'self'` included: both are
mistakes in your code, not in the visitor's request. A slice declares its destinations as a contribution's `formAction` instead
([`src/app/README.md`][app-contributions]).

---

## Keeping dev-only sources out of the production policy

Compute dev-only CSP sources — a live-reload hash, a local tooling origin — as one more export on your app's `#app/relax` pair
([`SECURITY_HARDENING.md`][sh-2c] §2c, [`src/relax/README.md`][relax-readme]). The strict file answers `{}`:

```ts
// src/app/relax.strict.ts
import type { SecurityHeadersOptions } from "@y-core/forge/security";

export const devCspSources = (): Partial<SecurityHeadersOptions> => ({});
```

The dev file answers with the extra sources only in an armed build ([`src/tooling/cf/README.md`][cf-dev] lists them):

```ts
// src/app/relax.dev.ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";
import type { SecurityHeadersOptions } from "@y-core/forge/security";

import { devCspSources as strictDevCspSources } from "./relax.strict";

const WRANGLER_LIVE_RELOAD_HASH = "'sha256-g5a3SrOYIecCloZ8S7M4xdT1pbYi6e7mjHrmwphRxfE='";

export const liveReloadSources = (): Partial<SecurityHeadersOptions> => ({ scriptSrc: [WRANGLER_LIVE_RELOAD_HASH] });

export const devCspSources: typeof strictDevCspSources = whenArmed(isDevBuildArmed, liveReloadSources, strictDevCspSources);
```

```ts
// the shared app module
import { createSecurityHeaders, mergeSecurityHeaders } from "@y-core/forge/security";

import { devCspSources } from "#app/relax";

app.use("*", createSecurityHeaders(mergeSecurityHeaders(baseHeaders, devCspSources())));
```

A deploy bundles the strict file, so the hash never reaches production. The containment guarantee is [`SECURITY_HARDENING.md`][sh-2c] §2c's.

---

## Shaping strict-transport-security

The default is a two-year policy with `includeSubDomains` and `preload`. `hsts` changes any part of it, and `hsts: false` drops the header:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";

// strict-transport-security: max-age=31536000; includeSubDomains
app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey], hsts: { maxAge: 31536000, preload: false } }));
```

**Unless you mean to submit the domain to the browsers' preload list, turn `preload` off**: a listing takes months to undo. Why that is, is
[`SECURITY_HARDENING.md`][sh-2e] §2e's.

**HSTS is on in development too, so pick the dev hostname with it in mind.** Reach development at a per-project hostname or at `127.0.0.1`: a
browser stores no policy for an IP address. Avoid bare `localhost`, where a stored policy forces https on every local project. If a policy is
already stored for a hostname, clear it in the browser's HSTS settings. Why the policy follows the hostname is
[`SECURITY_HARDENING.md`][sh-3f] §3f's.

---

## Securing files the Worker never serves

A file served straight from the asset binding never meets the middleware. `listAssetSecurityHeaders(options)` returns the headers that still matter
on such a file, under the same options, and the asset pipeline writes them into `_headers` for you
([Serving assets without the Worker][assets-serving]):

```ts
import { listAssetSecurityHeaders } from "@y-core/forge/security";

listAssetSecurityHeaders({ hsts: false });
// [["x-content-type-options", "nosniff"], ["cross-origin-resource-policy", "same-origin"],
//  ["content-security-policy", "default-src 'none'; frame-ancestors 'none'; sandbox"]]
```

---

## Keeping your URLs out of other sites' referer

By default a link to another site sends your origin, never the path. When a path itself is private, such as a document id in the URL, send no
Referer to other sites at all:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";

// referrer-policy: same-origin
app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey], referrerPolicy: "same-origin" }));
```

The option only tightens the default, so a value that would leak more is a type error. `no-referrer` is refused too, and why is
[`SECURITY_HARDENING.md`][sh-2e] §2e's. Set it at app level, beside the cross-origin policies; a route cannot change it.

---

## Guarding a mutating route

Use `createOriginProtection` by default: it applies Fetch Metadata **and** an `Origin`/`Referer` allowlist, exempting safe methods
(`GET`, `HEAD`, `OPTIONS`, `TRACE`) before either.

Put it on a guard group's `origin`, which runs ahead of the group's CSRF verify:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  guards: [
    { paths: ["/form/*"], origin: { allowedOrigins: config.allowedOrigins } },
    // Or resolve per request, so a config change reaches the guard without a redeploy of the route table:
    { paths: ["/api/*"], origin: { allowedOrigins: (c) => originsFor(c.env) } },
  ],
});
```

An app with no chain mounts the middleware itself. Mounted with `app.use` after a chain, it runs after every matching group's CSRF verify
([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f):

```ts
import { createOriginProtection } from "@y-core/forge/security";

app.use("/form/*", createOriginProtection({ allowedOrigins: config.allowedOrigins }));
```

> **List the app's own origin in `allowedOrigins`**, or its own same-origin mutations are refused.

Pass `onRefuse(c, refusal)` to answer a refusal your own way; which hook answers without one, and the log line, are the guard policy table's
([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e). `refusal.reason` is `cross-site`, `same-site`, `disallowed` or `missing`, for the operator's log
([`FORGE_ERRORS.md`][fe-3e] §3e).

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createHtmlResponse } from "@y-core/forge/http";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  guards: [
    {
      paths: ["/form/*"],
      origin: { allowedOrigins: config.allowedOrigins, onRefuse: (_c, refusal) => createHtmlResponse(refusedPage(), refusal.status) },
    },
  ],
});
```

**An endpoint called by a server or a tool, not a browser, is admitted by name: `missing: "allow"`.** An MCP endpoint or a CSP report
receiver sends no `Origin`, `Referer` or `Sec-Fetch-Site`, and the default refuses that request `403` with reason `missing`. Under
`missing: "allow"` it passes, and every signal that is present still refuses as before. Use it only on a path that never authenticates by cookie:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false, exclude: ["/mcp", "/csp-report"] },
  guards: [{ paths: ["/mcp", "/csp-report"], origin: { allowedOrigins: ["https://example.com"], missing: "allow" } }],
});
```

The single-signal tiers `createOriginProtection` is built from are exported too — `createCrossOriginProtection` (Fetch Metadata only) and
`createOriginGuard` (the allowlist only, taking a plain `string[]`). Which to reach for, why `same-site` is refused alongside `cross-site`, and why
`Sec-Fetch-Site` is a veto rather than a pass are [`SECURITY_HARDENING.md`][sh-3e] §3e's. **Pick one tier per route; do not stack them.**

`createCrossOriginProtection()` fails closed on a request carrying no `Sec-Fetch-Site` at all. Under [`forge cf dev`][cf-dev] it accepts one
instead, so a local tool that sends no Fetch Metadata can still post; it takes no option for this.

For a one-off check inside a handler rather than a route-wide middleware, the pure predicates behind the middleware take plain inputs and return
plain results:

```ts
import { verifyOrigin } from "@y-core/forge/security";

function refuseForeign(request: Request): Response | undefined {
  const result = verifyOrigin(request, allowedOrigins);
  if (!result.ok) return new Response("Forbidden", { status: 403 });
}
```

`checkCrossOriginProtection` is the Fetch-Metadata equivalent. Both answer a `GuardResult` from `@y-core/forge/result`, so the reason code is in
`.error`. `same-site` is reported apart from `cross-site`, so a handler can tell a sibling subdomain from an unrelated origin.

**A WebSocket route takes the same guard, and the chain applies it for you.** A `GET` carrying `Upgrade: websocket` is never exempt, because the
handshake opens a cookie-bearing channel a foreign page could otherwise hold open. `applyMiddlewareChain` checks every upgrade against the
request's own origin, in a guard group or not; list any other origin the socket serves in `upgradeOrigin`:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  upgradeOrigin: config.allowedOrigins,
});
```

The handshake is judged on `Origin` alone: a browser always sends one there, so an upgrade without it is refused even beside a matching `Referer`
or a `Sec-Fetch-Site: same-origin`. A plain `GET` on the same route stays exempt.

An HTML form endpoint needs one more guard. `requireFormContentType()` answers `415` to a body that is not a form's. Apply
it on form routes only — never on a JSON API.

```ts
import { requireFormContentType } from "@y-core/forge/security";

app.use("/form/*", requireFormContentType());
```

**Safe methods (`GET`, `HEAD`, `OPTIONS`, `TRACE`) pass unchecked**, because they carry no form body. One path can serve a page and its form
`POST` behind the guard, so it can sit in a guard group's `shape` ahead of the CSRF verify. `isSafeMethod(method)` is the same test, exported for
a guard of your own.

---

## Opening an API to another origin

```ts
import { createCors } from "@y-core/forge/security";

app.use("/api/*", createCors({ origins: ["https://app.example.com", "https://*.preview.example.com"] }));
```

Register it with `app.use` after `applyMiddlewareChain`, where it works behind any guard group ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).
`createCors` answers preflights with `204` and adds the CORS headers to allowed responses. An `origins` entry is either an exact origin or a
single-label subdomain wildcard: `*` expands to one DNS label and stops at `.`, `/`, `:`, `@`, `?` and `#`, so `https://a/b.example.com` does not
match `https://*.example.com`. `matchOrigin(origin, patterns)` is the same test, exported for custom origin logic.

Where the allowlist comes from validated config, pass a resolver of `env` instead of a list. It may be sync or async.

```ts
import { createCors } from "@y-core/forge/security";

app.use("/api/*", createCors<Bindings>({ origins: (env) => configStore.get(env).site.url.allowedOrigins }));
```

A cross-origin script reads only the CORS-safelisted response headers unless you name the others:

```ts
import { createCors } from "@y-core/forge/security";

app.use("/api/*", createCors({ origins: ["https://app.example.com"], exposedHeaders: ["ETag", "X-Total-Count"] }));
```

The rest of the options are the trade-offs you are choosing between: `methods` and `allowedHeaders` (what the preflight advertises),
`exposedHeaders` (what a script may read from an allowed response; never sent on a preflight), `maxAge` (how long a browser may cache that
preflight, default `86400` seconds), and `credentials` (off by default, and what both interlocks below hang on).
**`credentials: true` with a `"*"` origin, or with `"*"` in `exposedHeaders`, throws at construction** — or, for a `"*"` a resolver returns, at
its first resolution, which answers that request with a `500`. The CORS spec makes the first pair mutually exclusive, and a
credentialed response reads the second `*` as a header literally named `*`. An `allowedHeaders` or `exposedHeaders` entry that is not a header-name
token throws too.

**Mount `createCors` per route.** How it marks `Vary: Origin`, and why it offers no Private Network Access, are [`SECURITY_HARDENING.md`][sh-3a]
§3a's.

---

## Rate limiting a route

```ts
import { createRateLimiter } from "@y-core/forge/security";

const rateLimitGuard = createRateLimiter<AppEnv>({ binding: "RATE_LIMITER" }); // keyed by CF-Connecting-IP under the chain's trustCfHeaders
```

Declare the binding in `wrangler.jsonc`:

```jsonc
"ratelimits": [
  { "name": "RATE_LIMITER", "namespace_id": "1001", "simple": { "limit": 5, "period": 60 } }
]
```

`binding` names the binding on `env`, typed as the exported `RateLimit`. Under `applyMiddlewareChain`, also make the name a key of the
chain's `rateLimits`, the `RATELIMITS` table `forge cf gen env` generates; a name missing from it throws. `methods: ["POST"]` counts only the
methods listed, and a request by any other passes without spending. An absent binding answers `503`, except under
[`forge cf dev`][cf-dev], which skips the guard and logs a warning instead. The `429` and `503`s, `Retry-After`, the hook that answers them and
the log line are the guard policy table's ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e); `refusal.retryAfter` carries the period a hook needs.

### Choosing the key

The key decides _what_ is throttled. Pick it for the abuse you are defending against.

| Strategy | Key | When |
| --- | --- | --- |
| Per-IP — the default, under the chain's `trustCfHeaders: true` | `CF-Connecting-IP`: the IPv4 address, or the IPv6 /64 prefix | Anonymous endpoints behind Cloudflare. Coarse: NAT users share an IP, one /64 shares a budget, and botnets rotate them |
| Per-session | `(c) => sessionCtx.get(c).id` | Session-bearing apps — throttles the actor rather than the network |
| Route-scoped composite | `keySuffix: (c) => new URL(c.request.url).pathname`, keyed `<ip>:<pathname>` | One binding shared across several routes, each with an independent budget per client |
| Per-route pattern | `keySuffix: deriveRouteKeySuffix`, keyed `<ip>:<pattern>` | A route with ids in its URL, where a per-pathname key would mint a budget per id |

```ts
import { createRateLimiter } from "@y-core/forge/security";
import { sessionCtx } from "@y-core/forge/session";

const perSession = createRateLimiter<AppEnv>({
  binding: "RATE_LIMITER",
  key: (c) => sessionCtx.get(c).id, // register createSessionMiddleware BEFORE this guard
});
```

That import couples _your app_ to `@y-core/forge/session`; forge's own `security` namespace does not depend on it. A custom `key` always wins,
whatever the chain's trust.

To keep the client-IP key and extend it, pass `keySuffix` rather than reading `CF-Connecting-IP` yourself:

```ts
import { createRateLimiter } from "@y-core/forge/security";

const perRoute = createRateLimiter<AppEnv>({
  binding: "RATE_LIMITER",
  keySuffix: (c) => new URL(c.request.url).pathname, // keyed "<ip>:<pathname>"
});
```

`createRateLimiter` throws at construction when `keySuffix` comes with a `key`.

`deriveRouteKeySuffix` keys on the matched route's pattern instead — `/admin/users/:id`, never `/admin/users/1` — so a client cannot mint a fresh
budget by varying an id, and every request no route matches shares the one suffix `"<unmatched>"`. Forge resolves the pattern before the first
`app.use` middleware runs, so the guard sees it.

**Every keying failure is closed, with `503`** — a throwing `key`, such as `sessionCtx.get` before the session middleware ran, included. Which
failures those are is [`SECURITY_HARDENING.md`][sh-4d] §4d's; why the flag exists, and how `applyMiddlewareChain` publishes its one value to every
rate limit, are [§5c][sh-5c]'s.

---

## Correlating requests in logs

```ts
import { createRequestIdMiddleware, requestIdCtx } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware({ trustCfHeaders: true })); // behind Cloudflare — adopt CF-Ray

const id = requestIdCtx.getOptional(c); // string | undefined
```

`createRequestIdMiddleware` assigns an id, stores it under `requestIdCtx`, and queues `x-request-id` onto the response. Register it at the top of
the stack so everything downstream — `createRequestLogger` above all — can correlate by it.

By default it always mints a `crypto.randomUUID()` and **ignores** any inbound `CF-Ray`, because off Cloudflare that header is whatever the client
sent. With `trustCfHeaders: true` it adopts `CF-Ray`, falling back to a UUID when the header is absent, empty or whitespace-only.

---

## Deriving allowed origins from `SITE_ORIGIN`

One env var can feed every origin-aware guard. `BaseUrlConfigSchema` validates `SITE_ORIGIN` at boot and transforms it into a `BaseUrlConfig` — the
parsed origin, hostname and protocol, plus the derived `allowedOrigins`. It refuses anything that is not `https:`, excepting `http://localhost` and
`http://127.0.0.1` for local development.

```ts
import { BaseUrlConfigSchema, createCors } from "@y-core/forge/security";
import { v } from "@y-core/forge/validation";

function mountApi(env: Bindings): void {
  const config = v.parse(BaseUrlConfigSchema, env.SITE_ORIGIN);
  app.use("/api/*", createCors({ origins: config.allowedOrigins }));
}
```

Feed the same `config.allowedOrigins` into `createOriginGuard` and `createOriginProtection` and one env change moves all three together.

Without the schema, `parseUrl(input)` gives the `ParsedUrl` and `deriveAllowedOrigins(parsed, options?)` the list. `{ includeWww: true }` adds the
`www.` variant of a non-`www` hostname, carrying the base origin's port — so a `SITE_ORIGIN` on a non-default port grants the `www` host on that
same port and nothing else.

```ts
import { deriveAllowedOrigins, parseUrl } from "@y-core/forge/security";

deriveAllowedOrigins(parseUrl("https://example.com:8443"), { includeWww: true });
// ["https://example.com:8443", "https://www.example.com:8443"]
```

**Only an armed build can admit more origins.** In one ([`src/tooling/cf/README.md`][cf-dev] lists the armed builds),
`createOriginProtection` and `createOriginGuard` admit, beside their allowlist, the origins the `FORGE_DEV_ORIGINS` binding lists, comma-separated.
Set it in `.forge/settings.json`, which `forge cf dev` passes to wrangler as a `--var`:

```json
{ "dev": { "vars": { "FORGE_DEV_ORIGINS": "https://localhost:8787" } } }
```

Your `dev` script stays `forge assets build && forge cf dev`. It serves the browser at `https://localhost:8787` with no proxy in front.

Write each entry as a normalized origin — exactly what a browser puts in an `Origin` header, so no path, no trailing slash, no credentials, no
redundant default port — and `https:` or an `http://localhost` / `http://127.0.0.1` loopback, the same rule the schema applies. Anything else
throws on the guarded request, so a typo answers 500 rather than quietly admitting nothing. A deployed Worker ignores the binding even when one is
set, and `deriveAllowedOrigins` never reads it. Under the standard posture none is needed; what the binding may hold, and how the set
reaches the guards, are [`SECURITY_HARDENING.md`][sh-3f] §3f's.

---

## Admitting an uptime monitor with a shared secret

`createSharedSecretCheck(name, secret)` returns an access check that admits a request whose `name` header equals the secret, compared in
constant time. A missing header, a different value and a repeated header are each refused. It is the `access` a deep health route takes
([Reporting whether the app is healthy][app-health]), and any uptime monitor that can send a custom header satisfies it.

```ts
import { createSharedSecretCheck } from "@y-core/forge/security";

const monitorAccess = createSharedSecretCheck<Env>("x-health-secret", (env) => keys.get(env).healthSecret);
```

**The secret is read from `env` on every request and held to [`SECURITY_HARDENING.md`][sh-8] §8's strength rule** —
`openssl rand -hex 32` gives one. Declare it in `src/app/secrets.ts` and read it through a config store ([Declaring your
secrets][config-secrets]). A secret that fails the rule throws on every request that reaches the check, so a misconfigured deployment fails
loudly instead of refusing everyone. A `name` that is not a header-name token throws when the check is built.

**It names no caller.** Everyone holding the secret is admitted alike, and rotating it means updating every monitor at once. A credential
issued per caller is an API key, which is `@y-core/forge/auth`'s ([`NAMESPACES.md`][n-5n] §5n).

---

## Signing and verifying webhooks

Both sides follow [Standard Webhooks](https://www.standardwebhooks.com): three headers, an HMAC-SHA256 over `id.timestamp.body`, and
`whsec_`-prefixed secrets held to [`SECURITY_HARDENING.md`][sh-8] §8's strength rule — `whsec_$(openssl rand -base64 32)` gives one, stored in a
Worker secret.

**That rule is stricter than the spec.** Standard Webhooks allows a secret of 24 to 64 bytes; forge refuses one under 32, as it refuses every
secret under 32. A 24-to-31-byte secret issued by another sender fails at the resolver's call, so have that sender issue a 32-byte one.

Both sides start from one signer per `env`. Build a resolver at module scope with `createWebhookSigningResolver`, and call it inside the handler:

```ts
import { createWebhookSigningResolver, parseWebhookSecrets } from "@y-core/forge/security";

const resolveWebhooks = createWebhookSigningResolver<Env>((env) => ({ secrets: parseWebhookSecrets(env.WEBHOOK_SECRETS) }));

// inside a handler
const webhooks = await resolveWebhooks(c);
```

**Never call `createWebhookSigning` inside a handler** ([`NAMESPACES.md`][n-5l] §5l).

**A configuration mistake rejects the resolver's call, before any request body is read** — a malformed secret, an empty `secrets` list, or a
`toleranceSeconds` or `maxBytes` that is not a whole number of at least 1. It is a deployment defect, not a refused webhook.

To catch a malformed or short secret at startup instead, make `WebhookSecretSchema` the variable's field in your app's env schema. It accepts the
comma-joined rotation form, each entry `whsec_` followed by base64 of at least 32 bytes, and a bad value fails validation with
`Invalid environment: WEBHOOK_SECRETS: <reason>`:

```ts
import { WebhookSecretSchema } from "@y-core/forge/security";
import { v } from "@y-core/forge/validation";

const EnvSchema = v.object({ WEBHOOK_SECRETS: WebhookSecretSchema /* , …the rest of your bindings */ });
```

Pass that schema to `validateBindings` or `validateEnv` — [Validating bindings before anything reads them][app-readme-bindings] shows where each
one goes. The schema checks length only; the rest of §8's rule runs when the signer is built.

### Sending a webhook

```ts
const body = JSON.stringify(payload);
const headers = await webhooks.sign({ id: payload.id, body });
await fetch(endpoint, { method: "POST", body, headers: { ...headers, "content-type": "application/json" } });
```

**Reuse the `id` on every retry of the same message.** It is how a receiver tells a retry from a new event. An empty id, or one containing `.`,
throws, because the receiver could not deduplicate on it or the signed content would be ambiguous.

### Receiving a webhook

Verification runs inside the handler rather than as middleware, and hands back the exact bytes that were signed. Parse only after it succeeds:

```ts
async function receive(request: Request): Promise<Response> {
  const verified = await webhooks.verify(request);
  if (!verified.ok) return new Response("Unauthorized", { status: 401 });
  const event: unknown = JSON.parse(new TextDecoder().decode(verified.data.body));
  /* … validate `event`, then act on it */
  return new Response(null, { status: 204 });
}
```

**`verify` consumes the request body.** `verified.data.body` is the only copy. Validate the parsed value before trusting its shape — a valid
signature proves who sent it, not what it contains. Deduplicate on `verified.data.id`.

The reason for a refusal is in `.error`, for your log ([`FORGE_ERRORS.md`][fe-3e] §3e). A `webhook-id` containing `.` is refused as
`"invalid-signature"` before any signature is computed, as `sign` refuses to mint one.

The defaults are a five-minute skew window (`toleranceSeconds: 300`) and a 1 MiB body (`maxBytes: 1_048_576`); return either from
the resolver's options to change it. An oversized body is refused from its `Content-Length` before any byte is read, and metered as it streams in
case that header is absent or wrong.

### Rotating a secret

Put every secret that is currently valid in `WEBHOOK_SECRETS`, comma-joined. The sender emits one signature per secret, and the receiver
accepts a match against any of them:

```bash
WEBHOOK_SECRETS=whsec_<next>,whsec_<current>
```

Add the new secret on both sides, move the sender to it, then remove the old one. Each step is a secret change, which arrives with a new `env`, so
the resolver builds a fresh signer with the new list.

---

## Verifying a signed agent's request

`verifyWebBotAuth(request, { lookupKey })` checks the Web Bot Auth signatures on a request, per
[draft-ietf-webbotauth-httpsig-protocol-01](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/).
It answers one result for each signature label, and judges each label on its own, so one bad label does not spoil a good one. A request with no
`Signature-Input` and no `Signature` answers an empty list. This namespace has no Web Bot Auth guard; call `verifyWebBotAuth` where you act on
its result.

```ts
import { deriveJwkThumbprint, verifyWebBotAuth } from "@y-core/forge/security";
import type { WebBotAuthSignature } from "@y-core/forge/security";

const AGENT = "https://agent.example/";

async function pinKeys(jwks: readonly JsonWebKey[]): Promise<Map<string, JsonWebKey>> {
  const keys = new Map<string, JsonWebKey>();
  for (const jwk of jwks) {
    const keyid = await deriveJwkThumbprint(jwk);
    if (keyid.ok) keys.set(`${AGENT} ${keyid.data}`, jwk);
  }
  return keys;
}

async function findSigner(request: Request, keys: Map<string, JsonWebKey>): Promise<WebBotAuthSignature | undefined> {
  const labels = await verifyWebBotAuth(request, { lookupKey: ({ agent, keyid }) => Promise.resolve(keys.get(`${agent} ${keyid}`)) });
  if (!labels.ok) return undefined;
  return labels.data.find((label) => label.outcome === "verified")?.signature;
}
```

**Each label comes back with one of three outcomes:**

| `outcome` | When | What it carries |
| --- | --- | --- |
| `verified` | The signature checks against the key your lookup answered | `signature` |
| `unverified` | The label is well formed, but no usable key decides it | `signature` and a `reason` |
| `invalid` | The label is malformed, lies outside its validity window, covers what it may not, or its signature does not match | a `reason`, and a `detail` for some reasons |

An `unverified` label is `unknown-key` when your lookup answers `undefined`, `unsupported-key` when the key is not a usable Ed25519 key, and
`key-mismatch` when the key's thumbprint is not the label's `keyid`. Only Ed25519 keys are used. If `Signature-Input` or `Signature` is not a
structured-field Dictionary, the whole call answers a `StructuredFieldError`, whose `message` names the header and the member.

**`verified` says who signed, not whether to admit them.** Trust is yours: an agent is trusted when your lookup answers its keys.

**A label outside its validity window is `invalid`, and costs no lookup.** It is `expired` when its `expires` is more than `toleranceSeconds`
before the clock, and `not-yet-valid` when its `created` is more than `toleranceSeconds` after it. `toleranceSeconds` defaults to 300 and is a
whole number of at least 1; any other value makes the call reject. `now` answers milliseconds since the epoch and defaults to `Date.now`. Every
label in a call is judged at the same instant. A label whose `expires` comes before its `created` is `expires-before-created`.

**Your lookup gets `{ agent, keyid }`, and it indexes keys by both.** A keyid alone does not identify a key, because two agents can publish the
same one. `agent` is the label's Signature-Agent URL with its query and fragment dropped, as `URL.href` writes it, so a bare origin gains a
trailing `/`. `deriveJwkThumbprint(jwk)` answers the keyid an Ed25519 JWK signs under, and `unsupported-key` for any other key.

**`verifyWebBotAuth` fetches nothing.** Your lookup resolves every key, so fetching, caching and bounding an agent's key directory are yours. If a
directory cannot be fetched, answer `undefined`, and the label comes back `unverified`. If your lookup rejects, `verifyWebBotAuth` rejects with the
same error. Each call asks your lookup once per distinct `agent` and `keyid`, however many labels name them.

**One call decides at most eight labels**, in wire order: `Signature-Input`'s, then any found only in `Signature`. Each label past the eighth is
`invalid` with the reason `too-many-labels`, and costs no signature base and no lookup.

**Both Signature-Agent forms are accepted:**

| Form | Signature-Agent header | Covered component |
| --- | --- | --- |
| Dictionary (draft -01) | `Signature-Agent: sig1="https://agent.example"` | `"signature-agent";key="sig1"`, keyed to the label |
| String (earlier drafts) | `Signature-Agent: "https://agent.example"` | `"signature-agent"` |

The Signature-Agent URL is an absolute `https` URL, or the label is `invalid`.

**A label covers only these components:** `@authority`, `@target-uri`, `@method`, `@path`, `@query` and `signature-agent`. It covers
`signature-agent`, and at least one of `@authority` and `@target-uri`. Its parameters carry `tag="web-bot-auth"`, a `keyid`, `created` and
`expires`, and an `alg`, if present, is `ed25519`. A label that misses any of these, or covers any other component, such as `@query-param` or
another header, is `invalid`.

**Every `reason`, and a `StructuredFieldError`'s `message`, is for your log, never for the response**
([`ERROR_HANDLING.md`][eh-1c] §1c).

---

## Combining the guards against CSRF

**CSRF defense lives in two places, and this namespace holds only one of them.**

| Layer | Mechanism | Where |
| --- | --- | --- |
| Token-based CSRF | Per-session token mint and verify | `@y-core/forge/form` — `createCsrfMintStage`, `issueCsrfToken` |
| Origin-based CSRF | Fetch Metadata and the origin allowlist | Here — `createOriginProtection`, `createCrossOriginProtection`, `createOriginGuard` |
| Content-type defense | Refuse a non-form body on a form route | Here — `requireFormContentType` |

A typical form route combines all three: `requireFormContentType()`, one origin tier, and the form namespace's CSRF verify. The origin guards
inspect browser-sent headers and do not substitute for the token ([`SECURITY_HARDENING.md`][sh-3d] §3d).

---

## Gotchas

**Every write 403s locally while production is fine — the dev transport is the cause.** The origin guards compare origins by exact string, so a dev
server speaking `http` behind a TLS-terminating proxy refuses the browser's `https` origin, its own forms included. The fix is the dev transport
posture, [`WORKERS_PLATFORM.md`][wp-4e] §4e; `FORGE_DEV_ORIGINS` covers only the proxy-less case
([Deriving allowed origins from `SITE_ORIGIN`][security-origins]).

**`isHxRequest` is not a security boundary.** The `@y-core/forge/render/htmx` check is a UX hint. What else is routinely looked for here and
lives elsewhere is [`SECURITY_HARDENING.md`][sh-1] §1's list.

**A pure predicate is not middleware.** `matchOrigin`, `verifyOrigin` and `checkCrossOriginProtection` reach a route only through the factory that
wraps them.

**A malformed CSP source throws rather than shipping.** Write every string source as a single CSP source token — non-empty, and free of whitespace,
`;`, `,` and control characters — because a malformed entry silently breaks the whole policy instead of one directive.

**A handler's own `Content-Security-Policy` can tighten the app's policy, never loosen it.** A CSP your handler sets is sent alongside the app's,
not in place of it, and the browser enforces both. That is how `serveObject`'s `sandbox` survives. To loosen the policy on a route, use
`createRouteSecurityHeaders`, never a header in the handler. A handler's `Content-Security-Policy-Report-Only` is different: the app's replaces it
when the app sends one. Why the two headers behave differently is [`SECURITY_HARDENING.md`][sh-2f] §2f's.

---

## See also

- [`src/form/README.md`][form-readme] — CSRF tokens, and form parsing with byte caps
- [`src/session/README.md`][session-readme] — session cookies and the middleware that persists them
- [`src/html/README.md`][html-readme] — `sanitizeUrl` sanitization and the other escaping primitives
- [`src/http/README.md`][http-readme] — response builders and typed headers
- [`docs/SECURITY_HARDENING.md`][sh] — the header set and nonce contract (§2), route policies and a handler's own CSP (§2f), origin-guard
  tiering (§3e), `allowedOrigins` in dev (§3f), rate-limit key selection (§4d), and the Cloudflare header trust boundary (§5c)
- [`docs/NAMESPACES.md`][n-5p] §5p — why Web Bot Auth verification is in this namespace and not in `auth`
- [`WORKERS_PLATFORM.md`][wp-4e] §4e — the https-everywhere dev transport posture the origin guards depend on

[app-contributions]: ../app/README.md#wiring-the-middleware-chain
[app-health]: ../app/README.md#reporting-whether-the-app-is-healthy
[app-readme-bindings]: ../app/README.md#validating-bindings-before-anything-reads-them
[assets-readme]: ../tooling/assets/README.md
[assets-serving]: ../tooling/assets/README.md#serving-assets-without-the-worker
[b-2]: ../../warden/canon/libs/BOUNDARIES.md#2-transport-versus-application-security-layer
[cf-dev]: ../tooling/cf/README.md#running-the-app-locally
[config-secrets]: ../config/README.md#declaring-your-secrets
[eh-1c]: ../../warden/canon/apps/ERROR_HANDLING.md#1c-domain-aliases-narrow-the-failure-type
[fe-3e]: ../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5b]: ../../docs/FORGE_ERRORS.md#5b-unexpected-errors--the-router-error-boundary
[form-readme]: ../form/README.md
[h-7b]: ../../docs/HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[html-readme]: ../html/README.md
[http-readme]: ../http/README.md
[n-5l]: ../../docs/NAMESPACES.md#5l-security--webhook-message-authentication-by-local-ruling
[n-5n]: ../../docs/NAMESPACES.md#5n-security--a-shared-secret-header-check-by-local-ruling
[n-5p]: ../../docs/NAMESPACES.md#5p-security--bot-signature-verification-by-local-ruling
[ram-3d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3d-security-middleware-placement
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3f]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
[relax-readme]: ../relax/README.md
[sec-anchor]: #combining-the-guards-against-csrf
[security-origins]: #deriving-allowed-origins-from-site_origin
[session-readme]: ../session/README.md
[sh]: ../../docs/SECURITY_HARDENING.md
[sh-1]: ../../docs/SECURITY_HARDENING.md#1-what-is-not-in-security
[sh-2c]: ../../docs/SECURITY_HARDENING.md#2c-mergesecurityheaders-for-devprod-split
[sh-2e]: ../../docs/SECURITY_HARDENING.md#2e-default-header-set
[sh-2f]: ../../docs/SECURITY_HARDENING.md#2f-createroutesecurityheaders-and-the-handler-set-csp
[sh-2g]: ../../docs/SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-2h]: ../../docs/SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[sh-3a]: ../../docs/SECURITY_HARDENING.md#3a-createcors-middleware-for-api-routes
[sh-3d]: ../../docs/SECURITY_HARDENING.md#3d-createcrossoriginprotection--fetch-metadata
[sh-3e]: ../../docs/SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[sh-3f]: ../../docs/SECURITY_HARDENING.md#3f-deriving-allowedorigins-in-dev
[sh-4d]: ../../docs/SECURITY_HARDENING.md#4d-rate-limit-key-selection
[sh-5c]: ../../docs/SECURITY_HARDENING.md#5c-cloudflare-header-trust-boundary--trustcfheaders
[sh-8]: ../../docs/SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[wp-4e]: ../../warden/canon/apps/WORKERS_PLATFORM.md#4e-development-transport-posture
