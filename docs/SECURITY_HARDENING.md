---
title: Security Hardening
description: "The security namespace: CSP nonce headers, CORS, origin-guard tiering, rate limiting, request identity, and the Cloudflare-header trust boundary."
audience: consumer
---

# Security hardening

> Owns the `security` namespace — transport-layer request and response hardening only — and the `trustCfHeaders` trust boundary. It covers CSP,
> CORS, origin verification, rate limiting and request identity, the one strength rule every secret forge imports is held to (§8), and the
> hardening of the session cookie and its store (§9), which the separate `session` namespace implements.
>
> Reader: a developer who hardens a forge app's requests and responses, or who reviews a change to `security`.
>
> Defers to: [`BOUNDARIES.md`][b-2] §2 for what a transport-layer namespace may hold, and why authentication, sessions and roles are
> application-layer; [`INPUT_VALIDATION.md`][iv] for CSRF, Turnstile, and the form body cap; [`ROUTING_AND_MIDDLEWARE.md`][ram] for middleware
> placement; [`FORGE_ERRORS.md`][fe-2d] §2d and §5b for fragment-option escaping and the baseline-hardened 500;
> [`STORAGE_BINDINGS.md`][sb-3b] §3b, §3c, §4a for R2 serving, signed URLs, and binding shape checks.

---

## 0. Quick Reference

- §1 What is not in security: the symbols routinely looked for here
- §2 createSecurityHeaders and CSP nonce: the header factory and its nonce contract
- §2a createSecurityHeaders factory pattern: per-request nonce, queued headers
- §2c mergeSecurityHeaders for dev/prod split: layering the live-reload hash from a dev-only module
- §2d getNonce and automatic URL sanitization: reading the nonce; `sanitizeUrl` at render time; the vetted `otpauth://totp/` link
- §2e Default header set: which headers are emitted, which are opt-in, and which are a route concern
- §2f createRouteSecurityHeaders and the handler-set CSP: why a response's own CSP combines with the app's, and how a route loosens it instead
- §2g Trusted types and htmx — the forge-htmx policy: the name to list, why a pass-through policy is acceptable, how it fails closed, and what
  enforcement forbids
- §2h Form-action lists every form destination: the measured engine behavior, where the list comes from, and why no interstitial
- §3 CORS and origin protection: the cross-origin guards
- §3a createCors middleware for API routes: scoped application and response rebuild
- §3b createOriginGuard — strict origin allowlist: the Origin/Referer tier
- §3d createCrossOriginProtection — fetch metadata: the `Sec-Fetch-Site` tier
- §3e Origin-guard tiering — which guard when: pick one, never stack; how a refusal is answered; the `missing` mode for callers that are not
  browsers
- §3f Deriving allowedOrigins in dev: `SITE_ORIGIN` as the source, the `FORGE_DEV_ORIGINS` binding as the sole escape hatch
- §4 Rate limiting with Workers binding: the limiter middleware
- §4a createRateLimiter middleware factory: high-risk paths, and where a limit is applied
- §4b A missing binding under `forge cf dev`: the availability trade, the armed builds that alone may take it, and required versus optional
- §4c What the binding counts: approximate, per location, `{ success }` only — a brake, not a quota
- §4d Rate-limit key selection: the default key and its trust precondition
- §4e One declaration per rate limit: the binding by name, the window from wrangler, one type, trust once, the group and route placements, the
  entry points, and the alternatives rejected
- §5 Every request carries an id: request-id generation and the CF trust boundary
- §5a `createRequestIdMiddleware` runs ahead of its readers: generation and placement
- §5b Logs correlate through the request id: correlation through `requestIdCtx`
- §5c Cloudflare Header Trust Boundary — trustCfHeaders: the single owner of the flag
- §6 Content type guards: incoming-body enforcement
- §6a `requireFormContentType` belongs on form endpoints: the 415 guard
- §8 Secret strength — one rule for every secret: the floor and the variety check, how each kind of secret is measured, and how to generate one
- §9 Session cookies and their storage: what `session` decides about the cookie, its expiry, its store and when it is written
- §9a The session cookie's attributes are fixed: signed, `httpOnly`, `Secure`, `SameSite`, the `__Host-` scope and the size cap
- §9b Every signed cookie expires: the signed expiry, what it bounds, and what it does not
- §9c Choosing where session data lives: one backend named, cookie for identity, and what KV storage cannot promise
- §9d When the middleware writes a cookie: the payload, the signing key, the id read, and the cache on `env`

---

## 1. What is not in security

`src/security/mod.ts` is authoritative for what this namespace exports, and `src/security/README.md` teaches how to use them.

These symbols are often looked for in `security` but live elsewhere:

| Looked for here | Actually in |
| --- | --- |
| `timingSafeEqual` / `timingSafeEqualBytes` | internal `src/crypto/primitives/` (`@internal`) |
| `createCsrfMintStage`, `issueCsrfToken` | `@y-core/forge/form` |
| `createSessionMiddleware` | `@y-core/forge/session` |
| `isHxRequest` | `@y-core/forge/render/htmx` — a UX hint, not a boundary ([`HTMX.md`][h-7] §7) |

---

## 2. createSecurityHeaders and CSP nonce

### 2a. createSecurityHeaders factory pattern

`createSecurityHeaders` generates a fresh nonce per request, injects it into the CSP `script-src`, and stores it on the request context for
`getNonce(c)`. That pairing is what lets an inline `<script>` run under a policy carrying no `'unsafe-inline'`: the script tag
names the nonce, the header names the same nonce, and nothing else in the document executes.

**Every request gets a fresh nonce** — a static nonce defeats nonce enforcement entirely.

**Only the nonce and any added form-action origin are per request.** Every header is rendered once at factory time, each CSP into a template
whose nonce and `form-action` placeholders no valid source token can contain, so a caller cannot reach them. Validation therefore throws from the
factory, before the first request, never from a render. `addFormActionOrigin` (§2h) renders the same templates again with one more origin.

**Computed headers are queued on the per-request pending-header channel** and flushed once by the app's outermost `applyHeaders` pass, rather than
each middleware rebuilding its own `Response`.

**They are queued _before_ `next()`, alongside the nonce.** Both consequences are intended:

- **Error pages always carry them.** A guard registered downstream that throws still yields a 500 with CSP and HSTS, because the headers were on
  the channel before it ran.
- **Header-name conflicts resolve inner-wins.** `setPendingHeader` is last-writer-wins per name and a deeper middleware queues later, so a consumer
  middleware's overlapping name overrides the security default. Nothing inside forge overlaps — session, `createD1Sessions` and flash each touch
  only their own `set-cookie` (or the bookmark header the app names), and `createRequestIdMiddleware` owns `x-request-id` — so this is observable
  only from consumer middleware. `src/security/headers.test.ts` pins this.

A header baked into the handler's own `Response` is resolved in the channel's favor: `mergePendingHeaders` set-overwrites onto the response.
**`Content-Security-Policy` and `Vary` combine instead of overwriting.** The queued policy is set and the response's own is appended after it, so a
handler's CSP can only tighten the app's (§2f). A queued `Vary` is appended to the response's own, so `createCors()`'s `Origin` (§3a) and an htmx
header a predicate read ([`HTMX.md`][h-11] §11) both key the cache.

<!-- rule:forge-security-headers-app-wide --> One app-level registration means every route inherits the headers.

### 2c. mergeSecurityHeaders for dev/prod split

`mergeSecurityHeaders(base, override)` deep-merges two `SecurityHeadersOptions`, concatenating directive arrays.

<!-- rule:forge-dev-csp-behind-relax --> It exists to layer the Wrangler live-reload inline-script hash onto the production CSP from a dev-only
module. That module sits behind the app's own `imports` alias, whose `default` target layers nothing, so a deploy bundles no module that names
the hash ([`NAMESPACES.md`][n-5i] §5i).

### 2d. getNonce and automatic URL sanitization

`getNonce(c)` reads the per-request nonce for inline `<script nonce={…}>` attributes.

**It never throws: when the middleware has not run it returns `""`**, which renders an empty `nonce` the CSP will not honor. Where
`createSecurityHeaders` sits relative to a nonce consumer is [`ROUTING_AND_MIDDLEWARE.md`][ram-3d] §3d's.

**URL attributes in JSX are sanitized automatically at render time.** The renderer routes each attribute in `URL_ATTRS`
(`src/render/jsx/render-to-string.ts`) through `sanitizeUrl` (`@y-core/forge/html`), which admits an allow-list of schemes and collapses everything
else — `javascript:`, `vbscript:`, `data:` — to `"#"`. **`<object data>` is in that set, and the values an SVG `<set>` or `<animate>` writes into
`href` or `xlink:href` take the same pass** — `to`, `from` and each `;`-separated entry of `values` — so a `javascript:` pseudo-URL in either is
neutralized by the renderer, not left to `object-src` or to the animation. Before matching the scheme it strips control characters and whitespace,
so `java\tscript:` and a leading-newline variant are caught. **It does not decode HTML entities**, and has no reason to: the same pass escapes the
value, so an entity-encoded payload is emitted with its `&` escaped and never re-decodes into a scheme in the browser. `sanitizeUrl` picks the
scheme; escaping is what closes the entity route.

<!-- rule:forge-safe-url-renderer-only --> Together they are the render-layer complement to the nonce: a user-controlled URL cannot become script
execution even if it reaches an attribute.

**One scheme passes the URL pass, and only as a link's destination: a vetted `otpauth://totp/` URI.** `parseOtpauthTotpUri`
(`@y-core/forge/html`) answers an `OtpauthTotpUri` for a string in exactly the shape the authenticator-app factor emits — the label, then
`secret`, `issuer`, `algorithm=SHA1`, `digits` and `period` in that order, the label's issuer equal to the parameter, every component
percent-encoded — and `null` for anything else. The renderer emits that value unchanged, escaped, on an `<a href>` and nowhere else; on any other
URL attribute it is collapsed like a string. A plain string `otpauth:` URL is still collapsed on every link, so `sanitizeUrl` is not widened.
The exception exists for the authenticator setup's "Open in authenticator app" link. **It is safe because of where the URI comes from**: the
factor builds it on the server from its own enrollment secret, for the signed-in holder who began that enrollment, and renders it on a page that
already shows the same secret as text and as a QR code, a page every auth render answers `no-store` and `noindex`. It is never built from request
input. An `otpauth:` URL runs no script; the browser hands it to whichever app registered the scheme. **Do not admit another scheme through this
path**, and do not pass a URI to the parser that a request supplied.

**A handler drop and a double escape sit beside the URL pass.** An attribute whose lowercased name begins `on` is dropped outright, as every `hx-on`
spelling and `style` are. A **string** `srcdoc` is escaped twice, because the browser decodes the attribute once before parsing the frame document,
so a single escape would cancel and the payload would parse as markup on the parent's origin. A `SafeHtml` `srcdoc` is escaped once, so trusted
markup reaches the frame as a document. `data-bind-attr` refuses `srcdoc` outright.

**Beyond the `hx-on` drop and the script-URL drop, no `hx-*` attribute is covered by this.** Selector and JSON values cannot be sanitized
([`HTMX.md`][h-7] §7), and a URL-valued `hx-*` is never collapsed to `"#"`, because `"#"` is a live same-origin request once htmx fetches it. A
request verb whose value begins `js:` or `javascript:` is dropped instead ([`HTMX.md`][h-7a] §7a). A `js:`-prefixed
`hx-vals` or `hx-headers` is held by who wrote the value ([`HTMX.md`][h-7b] §7b), and refused under Trusted Types (§2g).

### 2e. Default header set

`src/security/headers.ts` owns the emitted values. What this section owns is which headers are in the set and why:

- **Emitted with a hardened default:** `Content-Security-Policy` (strict, per-request nonce), `Strict-Transport-Security`, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`.
- **`Strict-Transport-Security` defaults to a `max-age` of `HSTS_DEFAULT_MAX_AGE` with `includeSubDomains` and `preload`, shaped by one option,
  `hsts`.** `hsts: false` omits it; an object sets `maxAge` (a non-negative integer of seconds) or turns a token off, and keeps the default for
  each field it omits. `mergeSecurityHeaders` merges two objects field by field, and `false` on either side replaces.
  **Decide `preload` on purpose:** it is the consent `hstspreload.org` requires before listing a domain, and leaving the list takes months. If an
  app will never submit its domain, or cannot promise https on every subdomain, it sets `preload: false`.
- **`X-Frame-Options` is emitted although `frame-ancestors` already covers it** — the redundancy is deliberate, for user agents that honor only the
  legacy header.
- **`Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy` each have a named override** (`crossOriginOpenerPolicy`,
  `crossOriginResourcePolicy`), because a popup-based OAuth or payment flow and an intentionally embeddable resource each need a looser value than
  the default.
- **`Referrer-Policy` has an override, `referrerPolicy`, that can tighten the default and never loosen it.** Its type admits only values at least
  as strict as the default, and it is app-level only, like the cross-origin policies. `no-referrer` is stricter still and is excluded all the same:
  `verifyOrigin` in `src/security/origin.ts` falls back to `Referer` when a request carries no `Origin`, and `no-referrer` strips the same-origin
  `Referer` too, so that fallback would become a 403.
- **`Cross-Origin-Embedder-Policy` is opt-in** (`crossOriginEmbedderPolicy`): `require-corp` breaks every subresource lacking a CORP or CORS
  opt-in, a site-wide change rather than a header default.
- <!-- rule:forge-csp-first-party-fonts --> **`style-src` and `font-src` default to `'self'` and are configurable** (`styleSrc`, `fontSrc`), so a
  route can name a font CDN without a string literal in the app. Widening them never adds `'unsafe-inline'`. A CDN font is never a shared cache hit
  under cache partitioning, so it costs two connections and a visitor-IP disclosure for nothing. Self-hosting through the asset pipeline's
  `fonts.downloads` needs no widening.
- **Every unsafe CSP keyword is refused as a string and admitted only as an imported symbol.** `'unsafe-inline'`, `'unsafe-eval'`,
  `'unsafe-hashes'` and `'wasm-unsafe-eval'` throw when named as a string, case-insensitively, in every directive, at construction and in
  `applySecurityHeaders`. The opt-out is a `unique symbol` per keyword (`unsafeInline`, `unsafeEval`, `unsafeHashes`, `wasmUnsafeEval`) placed
  where the string would go — the seam `nonceKey` rides. It is not a `#relax` module ([`NAMESPACES.md`][n-5i] §5i), because
  `'wasm-unsafe-eval'` is legitimate in production.

  **They are separate flags because each costs something different.** `'unsafe-inline'` discards §2a's contract; `'unsafe-eval'` re-enables the
  `new Function` path that otherwise stops `hx-on:*` ([`HTMX.md`][h-7b] §7b); `'unsafe-hashes'` admits only hashed handler attributes;
  `'wasm-unsafe-eval'` admits WebAssembly compilation and no JavaScript. The practical cost of each, and the pairing CSP Level 3 would ignore, are
  `src/security/README.md`'s.
- **`form-action` defaults to `'self'` and takes `formAction`, validated strictly.** An entry is `'self'` or a serialized https origin such as
  `https://auth.example.com`, with no path or trailing slash. A wildcard, a bare scheme, a keyword, a path, a placeholder symbol and an empty list
  each throw, because a destination the browser may submit a form to is never broader than one origin. Merging appends the extra's origins to the
  base list, or to `'self'` where the base states none, and collapses duplicates. Why the list exists is §2h.
- **Trusted Types, violation reporting and a Report-Only policy are opt-in**, each with its own merge rule in `mergeSecurityHeaders`.

  `trustedTypes` adds `require-trusted-types-for 'script'` and a `trusted-types` list of grammar-checked policy names; `require: false` omits the
  first, so an app can restrict policies before requiring them. Merging concatenates the lists, and the extra's `allowDuplicates` and `require`
  win. An app loading `ui/client/htmx` lists its policy, or no swap succeeds (§2g).

  `reporting` emits `Reporting-Endpoints` and adds `report-to` to every CSP, with a `report-uri` fallback. The endpoint is an absolute https URL or
  a root-relative path (`/…`, never `//…`), emitted verbatim; anything else throws. Merging replaces it: an app has one report destination.
  **Prefer the root-relative path:** the browser resolves it against the reporting page, so one configuration reports to whichever deployment
  served the page, where an absolute URL sends every other deployment's reports cross-origin and loses them.

  `reportOnly` emits `Content-Security-Policy-Report-Only` from the same builder and nonce. A field it states replaces the enforced one and a field
  it omits is inherited, so a candidate is written as its difference from the enforced policy; it never carries `upgrade-insecure-requests`.
  Merging concatenates its lists, and backfills a directive the base never stated from the merged enforced list.
- **`Cache-Control` is not a blanket default.** Caching is a page's `cache` option, and `cache.scope` defaults to `"private"`, so a personalized
  page that states only a `maxAge` is never shared-cacheable. Edge caching is opted into with `scope: "public"`.

### 2f. createRouteSecurityHeaders and the handler-set CSP

**A response's own `Content-Security-Policy` is combined with the app's, never replaced by it.** `mergePendingHeaders` and
`applySecurityHeaders` set the app's policy and append the response's, and a browser enforces both, so a handler's CSP can only tighten the
app's. That makes combining safe for every response, a proxied upstream one included.

**The case this protects is `serveObject`'s `sandbox`.** Whether an object is active content is known only after the backend read, inside
`storage/r2`, which has no request context ([`STORAGE_BINDINGS.md`][sb-3b] §3b). Were the handler's policy overwritten, an uploaded HTML or SVG
object served `inline` would render on the app's origin instead of in a sandbox.

**`Content-Security-Policy-Report-Only` still overwrites**, because a report-only policy enforces nothing.

**Loosening a route is `createRouteSecurityHeaders(extra)`'s job, because a handler's header cannot do it.** The middleware lays `extra` over the
options `createSecurityHeaders` recorded on the request, by `mergeSecurityHeaders`' rules (§2c, §2e), and queues the CSP family again under the
request's nonce. It is registered deeper than the app-level factory, so its queue wins per name (§2a).

- **It throws when `createSecurityHeaders` has not run on the request.** Without the app's options it has nothing to widen and no nonce to render
  with, and a policy built from defaults alone would silently drop every directive the app declared.
- **It takes `CspOptions`, not `SecurityHeadersOptions`.** The CSP family is the only part of the header set rendered against the request's nonce,
  so it is the only part whose route variant is built from the app's options and this request together. The rest of the set is origin-wide
  posture: HSTS, for one, is stored per hostname, so a per-route value is not one a browser can hold.
- **The merged policy is rendered once per app options object**, so a request on the route pays what an app-level request does.
- **An origin added for the request survives the route's render.** The route's template is rendered with every origin `addFormActionOrigin`
  added earlier on the request, and an addition after the route middleware renders onto the route's template, the last one queued.
- **An invalid merge throws at the route's first request, not at construction.** `extra` is validated alone when the middleware is built, but the
  app's options exist only on a request. A combination the validator refuses — `unsafeInline` merged onto a backfilled nonce (§2e) — is never
  cached, so it throws on every request to the route.

### 2g. Trusted types and htmx — the forge-htmx policy

**An app that enforces Trusted Types and loads `ui/client/htmx` lists `forge-htmx` in its `trusted-types` directive.** The entry creates a policy by
that name when it loads and hands it to htmx. htmx then routes its one HTML parse, and the text of every script in swapped content, through it. The
name is exported as `HTMX_TRUSTED_TYPES_POLICY` from `@y-core/forge/ui/contracts`. A page that renders `<Turnstile>` also lists
`forge-turnstile`, exported beside it as `TURNSTILE_TRUSTED_TYPES_POLICY`. The README shows the call
([Enforcing Trusted Types on an htmx page][security-trusted-types]). `security` re-exports neither, which would add a
`security → ui/contracts` dependency for names the app already imports.

**Each policy has one sink and fails visibly.** When the browser refuses a policy or a write, its owner logs a `console.error` naming the
`trusted-types` fix:

- **`forge-turnstile`** writes only `TURNSTILE_SCRIPT_URL` into the `src` of the script the Turnstile controller injects; any other URL throws.
  Refused, the widget shows its fallback message.
- **`forge-markdown`** (`MARKDOWN_TRUSTED_TYPES_POLICY`, from `@y-core/forge/render/markdown`, importable without the editor) writes the
  markdown viewport's own container `innerHTML`, and only what the app's `dialect.html` returns — `renderMarkdownHtml` output under the app's
  schema. Refused, it writes nothing and marks the container `data-viewport-html="refused"`.

**`forge-htmx` returns its input unchanged, which is acceptable because of what reaches it.** htmx fetches only from the page's own origin
([`HTMX.md`][h-7a] §7a), and every body forge renders is escaped server markup. Everything else — an app `innerHTML` write, a third-party
script, `eval` — has no policy and is refused. Only htmx holds `forge-htmx`, and forge creates no `default` policy.

**It fails closed.** When the browser refuses to create it — the name is missing from `trusted-types`, or it exists already without
`'allow-duplicates'` — htmx gets a policy that throws on every call, so it reports `htmx:error` and swaps nothing. That holds under
`require: false` too.

**What enforcing Trusted Types forbids in an htmx page:**

- **No `hx-on:*` attribute and no `js:` value.** htmx compiles them with the native `Function` constructor, which no policy covers, so they are
  refused even under `unsafeEval` ([`HTMX.md`][h-7b] §7b). A `js:` request URL is refused by `forge-htmx` itself, with or without Trusted
  Types.
- **No `<script src>` in swapped content, a boosted page's `<body>` included.** htmx copies script attributes with `setAttribute`, outside the
  policy, so the write throws and the whole swap is lost, back navigation too. `createPageShell` puts its scripts in `<head>` for this reason
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-6a] §6a); a hand-written shell with a `<script src>` in `<body>` loses a boosted swap the same way. Inline
  script text goes through the policy and runs.
- **An htmx `extensions` allowlist, if set, names `forge-htmx`**, or htmx keeps its own pass-through object and every sink write is refused.

**A browser without the Trusted Types API enforces none of this**; `script-src` (§2e) is the only layer, and the `js:` URL refusal still applies.

`src/ui/client/htmx-security.browser.ts` pins the swap, both refusals, the lost `<script src>` swap and the `js:` refusal.
`src/ui/client/turnstile.browser.ts` pins the script load and its CSP fallback, against a stand-in for Cloudflare's `api.js`.

### 2h. Form-action lists every form destination

<!-- rule:forge-csp-form-action-declared --> **The submitting page's policy governs the whole redirect chain.** Measured over
`tests/fixtures/auth-central` with JavaScript off, Chromium and WebKit check every redirect that follows a form submission against the
`form-action` of the page that submitted the form, not against the policy a hop carries. A `303` that leaves the origin stops at its first
cross-origin hop unless the submitting page listed the destination, and widening the policy on the route that answers the redirect changes
nothing. Firefox did not block the measured chains, so a Firefox-only check proves nothing.

**The list is read from configuration forge already validates, in one of these places:**

- **The app's `formAction`**, app-wide or merged per route (§2e, §2f), for destinations the app itself knows.
- **A contribution's `formAction`** (`MiddlewareContribution`, [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e), merged into the app's options before
  `createSecurityHeaders` builds them. `createAuthRelyingGuards` declares the auth host here, so a sign-out, or a guarded submission sent to sign
  in, reaches it from any page of the app.
- **`addFormActionOrigin(c, origin)`**, for one request, where the destination is known only once the request is read and its target verified:
  the registered client a sign-in journey returns to, or the post-logout URI an auth host's sign-out confirm page sends to. It throws when
  `createSecurityHeaders` has not run, or when the origin is not a serialized https origin; either is a deployment defect, never a visitor's.

**An embedded app declares its external destinations in its own `formAction` or a contribution's** — a payment provider, or a federation
provider an app adds ([`AUTH_FLOWS.md`][af-8] §8). `addFormActionOrigin` is for a destination verified on the request itself.

**No form is answered with an interstitial instead.** A page the visitor leaves by a link would get past the check, but it adds a step to every
sign-in and a click to every sign-out, and it would cover only the hops it was built for.

**Every `302` and `303` stays as it is.** No status, `Location` or route changes; only the submitting page's header names where its chain may end.
`src/auth/relying/form-action.browser.ts` pins the central-mode chains: a sign-in and a guarded submission sent to sign in or to step up in
Chromium, Firefox and WebKit, and the global sign-out round trip in Chromium and Firefox only. WebKit's run of the global sign-out round trip is
not pinned: Playwright's WebKit closes the context on the confirm page's cross-origin 303.

---

## 3. CORS and origin protection

### 3a. createCors middleware for API routes

<!-- rule:forge-cors-per-route --> **`createCors` has one placement: `app.use("/api/*", createCors(...))`, registered after
`applyMiddlewareChain`.** It answers a preflight without calling `next`, so a preflight meets the group's checks first; which of them arm on an
`OPTIONS` is [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e's.

Derive `allowedOrigins` from `BaseUrlConfig` so the list matches the deployed environment automatically.

**`createCors()` rebuilds the downstream `Response` rather than mutating it in place.** A downstream response may carry immutable headers, where
in-place mutation would throw or silently no-op; rebuilding with a fresh `Headers` clone is correct by construction.

**Every response whose content depends on `Origin` is marked `Vary: Origin` — the refusal and the no-`Origin` request included.** An unmarked
refusal is one a shared cache may store and replay to an allowed origin. The price is that a non-wildcard `createCors()` rebuilds every response.
**The exception is `origins: ["*"]` without credentials**, whose ACAO is the constant `"*"`, so `Vary` would only shred the cache key.

**`createCors()` and the public `matchOrigin` share one compiled matcher**, so the origin-matching rules have a single implementation.

**`exposedHeaders` is sent on an allowed actual response, never on a preflight or a refusal.** `Access-Control-Expose-Headers` governs which headers
a script may read from the response it arrives on, so it means something only where the read is permitted. Each entry is checked as an RFC 9110
header-name token when `createCors()` is constructed, so a name with whitespace, a comma or a control character throws rather than splitting the
list. `"*"` with `credentials: true` throws as well, matching the wildcard-origin interlock: on a credentialed request the browser reads `*` as a
header named `*`, so the option would expose nothing while appearing to expose everything.

**Private Network Access is not offered.** Chrome 142 replaced the PNA preflight with the Local Network Access permission, and a Worker is
never the private-network target `Access-Control-Allow-Private-Network` was for.

### 3b. createOriginGuard — strict origin allowlist

**`createOriginGuard` is for a privileged endpoint a browser calls, never a webhook receiver**: a delivery carries no origin signal, so the guard
refuses it. A receiver checks the signature instead ([Signing and verifying webhooks][security-webhooks]).

**It fails closed on no signal at all.** `Origin` decides, else the `Referer`'s origin, and a mutating request carrying neither is refused with
`403` — a `curl` `POST`, not a same-origin navigation, since safe methods are exempt (§3e).

### 3d. createCrossOriginProtection — fetch metadata

**`createCrossOriginProtection()` refuses a mutating request whose `Sec-Fetch-Site` is `cross-site` or absent, with `403`.** The only builds that
accept it are the armed ones ([`src/tooling/cf/README.md`][cf-armed] lists them), whose `#relax/cop` module admits a request carrying no Fetch
Metadata ([`NAMESPACES.md`][n-5i] §5i). The middleware takes no options, so no production call site can ask for the same.

`checkCrossOriginProtection` is the same check for logic that branches on the result.

**The origin guards inspect browser-sent headers — they are not a CSRF token mechanism.** CSRF minting and verification live in
`@y-core/forge/form`.

### 3e. Origin-guard tiering — which guard when

The middleware below defend against cross-origin mutation. They form a deliberate tiering: **pick one per route rather than stacking them.**

| Guard | Signal | When the signal is absent | Use when |
| --- | --- | --- | --- |
| `createOriginProtection(options)` | `Sec-Fetch-Site` **and** the `Origin`/`Referer` allowlist, both applied | Falls back to Fetch Metadata vouching; fails closed with no signal at all | **The default.** Broadest coverage — modern browsers plus older user agents |
| `createCrossOriginProtection()` | `Sec-Fetch-Site` only | Fails closed (`403`), except in an armed Worker ([list][cf-armed]) | Stricter, no allowlist |
| `createOriginGuard(allowed)` | `Origin`/`Referer` only | Fails closed (`403`) — no signal is refused like a disallowed one | Privileged browser-called endpoints keyed purely on an origin allowlist (§3b) |

**`createOriginProtection` is the recommended default** — the others are the single-signal tiers it is built from.

All of them exempt safe methods (`GET`/`HEAD`/`OPTIONS`/`TRACE`) first. **A `GET` carrying `Upgrade: websocket` is not exempt**: the handshake
opens a cookie-bearing channel, so a foreign page holding one is cross-site WebSocket hijacking. It is judged on `Origin` alone, which a browser
always sends on a handshake (RFC 6455 §4.1), with no `Referer` or Fetch Metadata fallback.

`createOriginProtection` treats `Sec-Fetch-Site` as a **veto, not a pass**: any value but `same-origin`/`none` refuses — `same-site` too, since any
sibling subdomain produces it — and a good value does _not_ skip the allowlist, because any non-browser client can forge it. **On a WebSocket
upgrade an `Origin` in `allowedOrigins` admits the handshake before the veto**, because a browser sets that `Origin` itself and sends
`Sec-Fetch-Site: cross-site` from every other origin. `allowedOrigins` (a
`string[]` or a per-request resolver) is consulted on every mutating request carrying `Origin` or `Referer`; only with both absent does
Fetch Metadata vouch, and with no signal at all the guard fails closed. **An app that leaves its own origin out of `allowedOrigins` has its own
mutations refused.**

Only `createOriginProtection` reports why it refused: its `OriginRefusal` reason is `cross-site` or `same-site` from the Fetch Metadata veto, and
`disallowed` or `missing` from the allowlist. How it is answered and logged is the guard policy table's
([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e).

**A caller that is not a browser is admitted by name: `createOriginProtection({ missing: "allow" })`.** Under it a mutating request carrying neither
`Origin`, `Referer` nor `Sec-Fetch-Site` passes, while a present `Origin` that is disallowed and a `cross-site` or `same-site` Fetch Metadata value
are still refused. A browser sends `Origin` on every cross-origin `POST`, so a request with no signal at all is not a browser carrying the
visitor's cookies. **The default stays `missing: "refuse"`**, the fail-closed posture for a cookie-authenticated group, and the option is a named
value, not a boolean, so every admitting group is greppable ([`NAMESPACES.md`][n-5i] §5i). It is for an endpoint called by a server or
a tool — an MCP endpoint, a CSP report receiver — that also sits under a group's origin check; such an endpoint never authenticates by cookie.

`applyMiddlewareChain` wires `createOriginProtection` for each guard group's `origin` option, so apps using the canonical chain get the recommended
tier by default.

**The chain also checks every WebSocket upgrade, whichever group its route sits in.** A `GET` is exempt from the CSRF policy, upgrades included, so
a handshake on a route under no group's `origin` would otherwise be judged by nothing. The chain runs `createOriginProtection` on each upgrade with
the request's own origin allowed, plus the dev build's extra origins: a cross-site or same-site `Sec-Fetch-Site`, or a missing or foreign `Origin`,
is refused with `403`. An app serving its socket to another origin lists that origin in the chain's `upgradeOrigin`, an array or a per-request
resolver, and a listed `Origin` admits the handshake as above. `upgradeOrigin: false` drops the check, for an app whose handshake
authenticates without a cookie.

### 3f. Deriving allowedOrigins in dev

**The development transport posture is canon's** ([`WORKERS_PLATFORM.md`][wp-4e] §4e). This section holds only how `allowedOrigins` reaches the
guards of §3.

**HSTS is on in development too, so choose the dev hostname for it.** A browser stores the policy per hostname, every port and, with
`includeSubDomains`, every name below; stored for bare `localhost`, it forces https on every local project there. A certificate error does
not reliably prevent storage: the header is ignored only while the certificate is untrusted (RFC 6797, section 8.1). Which hostname to use, and
how to clear a stored policy, are in [Shaping Strict-Transport-Security][security-hsts].

**`SITE_ORIGIN` is the derivation source.** `deriveAllowedOrigins` (`src/security/url.ts`) builds the allowed-origin set from it, and
`BaseUrlConfigSchema` validates it at boot. Under `forge cf dev` it is the served origin, `https://127.0.0.1:8787` by default, which forge sets
itself.

**The `FORGE_DEV_ORIGINS` binding is the only escape hatch, and only an armed Worker ([armed builds][cf-armed]) reads it.** It exists for the
proxy-less fallback — the dev server on a bare machine with the browser at `https://localhost:8787` — and for a browser that reaches the app
through a proxy, whose origin it admits. The binding is a comma-separated list the developer sets in `dev.vars` in `.forge/settings.json`, which
`forge cf dev` passes as a wrangler `--var`, and each entry shall be a normalized origin, https or loopback. A bad entry throws on the guarded
request that reads it, with no partial list applied. `validate-deploy-unarmed` refuses it as a deployed var, and the deploy commands take no
`--var`.

**The origin guards apply them, per request:** `createOriginProtection` and `createOriginGuard` admit them beside their own allowlist.
`deriveAllowedOrigins` does not — it runs at config parse, with no request whose bindings it could read. There is no `extraOrigins` option. The
reader is the `#relax/origin` module, whose default target admits no extra origin whatever the bindings carry, so a deployed Worker ignores the
binding even if one is set. This is the same containment as the live-reload CSP hash (§2c), and a check enforces it ([`NAMESPACES.md`][n-5i] §5i).

Forge's own browser set serves no origin at all, so the canon's loopback-https rule for a browser suite does not reach it (`playwright.config.ts`
owns why).

**A session cookie's `Secure` flag has no off switch**, as `httpOnly` has none: development is https, and an in-process test harness is not a
browser that would withhold the cookie, so an option could only ship a relaxation computed from a mistyped env check.

---

## 4. Rate limiting with Workers binding

### 4a. createRateLimiter middleware factory

<!-- rule:forge-rate-limit-per-route --> `createRateLimiter` wraps the Workers Rate Limiting binding, and a limit spends its budget on whatever it
covers. The high-risk paths are form submissions and API mutations; whether on a guard group or the route is §4e's.

### 4b. A missing binding under `forge cf dev`

**An absent binding returns `503` per request, and only an armed Worker ([armed builds][cf-armed]) skips it instead.** There the
`#relax/rate-limit` module
logs a warning and admits the request; in every other build a misconfigured binding fails closed rather than silently disabling the limit, and
`validate-deploy-unarmed` refuses a deploy that would ship an armed one ([armed builds][cf-armed]). `createRateLimiter` takes no option for it.

**This is the graceful degradation [`BOUNDARIES.md`][b-5b] §5b scopes to rate limiting** — bypassed rate limiting costs availability,
bypassed CSRF costs integrity — with the call site made unreachable: the build selects the module, so no production code can set it
([`NAMESPACES.md`][n-5i] §5i), and `validate-dev-bundle` proves `src/security/rate-limit.dev.ts` is absent from the production bundle.

**Whether an absent binding is a deploy failure or a per-path `503` is the `bindings` declaration's to say, not `createRateLimiter`'s.** A binding
declared required fails `validateBindings`, which serves no path at all. One declared `optional` passes it, and its limiter answers `503` with
reason `binding-absent` on its own paths while the rest of the site serves — the mode an app chooses so that a missing limiter does not take
the site down. That `503` is answered and logged like any rate-limit refusal ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e), in every build.

**The `503` covers only the methods the limit counts.** `createRateLimiter` passes a request whose method is outside its `methods` (§4e) before it
looks for the binding, so under `methods: ["POST"]` a `GET` on the same path is served with the binding absent.

### 4c. What the binding counts

**The binding is an abuse brake, not a quota: its count is approximate, kept per Cloudflare location, and reported only as `{ success }`.** Per
[Cloudflare's Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/):

- **Counts are local to a location and eventually consistent.** A request served in another location spends a separate count, and a burst can
  pass `limit` before the background update arrives.
- **`period` is `10` or `60` seconds**, declared in `wrangler.jsonc`'s `ratelimits` beside `limit`.
- **`limit()` answers `{ success }` and nothing else** — no remaining count and no reset time.

So size a limit as a brake on a hostile rate; an exact quota is a Durable Object counter the app builds. How a `429` reports the
window is [`FORGE_ERRORS.md`][fe-3e] §3e's.

### 4d. Rate-limit key selection

**The chain's `trustCfHeaders` decides whether the default key may read `CF-Connecting-IP`; `createRateLimiter` takes no trust option of its own**
(§5c):

- **The chain trusts the CF headers** — the default key is the `CF-Connecting-IP` address: an IPv4 address as sent, an IPv6 address as its
  canonical `/64` prefix (`2001:db8:0:1::/64`), since one client holds a whole `/64`, and an IPv4-mapped IPv6 address as its IPv4 address. A
  missing header, or one holding a colon that is not a well-formed IPv6 address, fails closed with `503`, reason `key-failed`.
- **A guard group's limit with no custom `key` under a chain that does not trust them** — the chain **throws at registration**, naming the
  group's paths, rather than key on a forgeable header.
- **A route-level limit with no custom `key` where no chain trust is published** — it cannot see the chain when it is built, so it answers `503`
  with reason `key-failed` on each request, logged.
- **A custom `key` always overrides**, whatever the trust. Supply one for non-Cloudflare deployments. A throwing `key` function likewise
  fails closed with `503`, reason `key-failed`.
- **`keySuffix` extends the default key** to `<IPv4 address or IPv6 /64 prefix>:<suffix>`, keeping the missing-header `503`. It is refused
  alongside `key`.

**§5c owns the trust rationale** and how `applyMiddlewareChain` threads one flag to every surface. Binding configuration and key-selection strategy
are `src/security/README.md`'s.

### 4e. One declaration per rate limit

**A rate limit names its binding, takes its window from wrangler and keys under the chain's one trust declaration. It is declared on a guard group
when its key exists before routing, and at the route when identity or route params key it.** An absent binding stays §4b's per-path `503`.

**The binding is named, and the chain checks the name.** `rateLimit: { binding: "MAIN_LIMITER", key?, keySuffix?, methods? }` replaces a
resolver over `c.env`. When the chain is built, a group's binding shall be declared in `bindings` or in a contribution's binding specs — required or
optional — and present in the chain's `rateLimits` table, so a typo throws at registration, naming the group. Required or optional is decided
there, as §4b states; `createRateLimiter` has no boot check of its own, and `#relax/rate-limit` still skips an absent one in an armed build.

<!-- rule:forge-rate-limit-window-generated --> `forge cf gen env` emits a typed `RATELIMITS` constant, `{ NAME: { limit, period }
}`, from `wrangler.jsonc`'s `ratelimits`, and the app passes it to `applyMiddlewareChain` as `rateLimits`. The chain publishes it on the request
context, so a route-level limit reads it too, and a name missing from it is a wiring error thrown where it is read. `validate-env-schema` holds
the generated file to `wrangler.jsonc`, so the period a `429`'s `Retry-After` reports ([`FORGE_ERRORS.md`][fe-3e] §3e) is the one Cloudflare
enforces.

<!-- rule:forge-ratelimit-one-period --> `RATELIMITS` carries one `period` per binding, and the runtime reads only that value, as the `Retry-After`
a `429` sends, so an environment enforcing another window would have the header name one Cloudflare does not hold there.

**One type: `RateLimit`**, Cloudflare's own shape and the name `wrangler types` and `forge cf gen env` emit. Trust is the chain's alone (§4d, §5c).

**A limit whose key exists before routing goes on the group; one keyed by identity or route params goes on the route.** A chain group runs before
params resolve and before its `guards[]` establish identity, so it holds the address-keyed limit [`BOUNDARIES.md`][b-2c] §2c orders
ahead of CSRF; it takes one options object or an array, so such limits stack. A limit keyed by a user, a token or a route param is a `rateLimit`
stage in `definePage`'s or `defineAction`'s guard step, or `createRateLimiter` on the route: it runs after CSRF and identity, as a second limit
behind the group's. The bearer-token limit behind `requireBearer` is this case.

**`methods?: readonly string[]` filters what a limit counts**, every method by default, so a `GET` flood is counted unless the app says otherwise.

**A nested auth group inherits its parent's limit, keyed per route.** `createAuthGuards({ rateLimit })` gives a keyless group the nearest keyed
ancestor's options with the route pattern appended (`deriveRouteKeySuffix`), so routes never share a budget and a request never spends two. `false`
opts out; a group with a route and no keyed ancestor still throws.

**The entry points, each with one job:** raw `createRateLimiter` for a route or guard step; a guard group's `rateLimit`;
`createAuthGuards({ rateLimit })`, sugar over groups; and an approval's limit, a chain contribution. `buildGuardChain` is internal. Statuses are
[`FORGE_ERRORS.md`][fe-3e] §3e's.

Forge rejected these alternatives:

- **Failing at boot for every named binding.** `validateBindings` sits on `*`, so the whole site would go down for a limiter on a few paths,
  against §4b. A required binding already fails at boot, and the name check catches a misspelling.
- **A window declared in forge beside wrangler's.** The two drift, and `Retry-After` would name a period Cloudflare does not enforce.
- **A chain slot after `guards[]`.** It still runs before the router, so it cannot see the route params a notebook- or bundle-keyed limit needs.
- **A `trustCfHeaders` on each surface.** A surface that disagreed with the chain silently flipped which header keyed the limit (§5c).
- **The `RateLimit` / `RateLimitBinding` pair.** One shape under two names makes an app cast between its generated type and forge's.

---

## 5. Every request carries an id

### 5a. `createRequestIdMiddleware` runs ahead of its readers

**`createRequestIdMiddleware` runs ahead of everything that reads `requestIdCtx`**, at the position [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e gives
it. It adopts `CF-Ray` only under `trustCfHeaders` (§5c).

### 5b. Logs correlate through the request id

`createRequestLogger` correlates a request's entries through `requestIdCtx`, which §5a guarantees is set; what it does with the id is
[`STRUCTURED_LOGGING.md`][sl-3c] §3c's.

### 5c. Cloudflare header trust boundary — `trustCfHeaders`

`CF-Ray` and `CF-Connecting-IP` are trustworthy **only when the request transited Cloudflare's edge**. A Worker reachable directly receives
whatever a client sent, so adopting them unconditionally lets a client forge its own request id or rate-limit key. **Forge therefore distrusts
them unless `trustCfHeaders: true`**, and every surface defaults to `false`:

| Surface | With `trustCfHeaders: true` | Default |
| --- | --- | --- |
| `createRequestIdMiddleware({ trustCfHeaders })` | Adopt `CF-Ray` as the id (UUID fallback) | Always mint a UUID; ignore `CF-Ray` |
| `MiddlewareChainOptions.trustCfHeaders` | Threaded to `createRequestIdMiddleware()`, and published on the request context for every rate limit — a group's, a route's, an approval's (§4d) | Both distrust the CF headers |

**`applyMiddlewareChain` takes a single `trustCfHeaders`, and it is the only place an app declares it**, so the trust posture is stated once and
no surface can disagree with it. `createRateLimiter`, an approval and a hand-mounted group take no trust option of their own (§4e).

**A Cloudflare-deployed app keys its rate limits on the client address with `trustCfHeaders: true`, or its own way with a custom rate-limit
`key`**; what each limit does with neither is §4d's.

---

## 6. Content type guards

### 6a. `requireFormContentType` belongs on form endpoints

<!-- rule:forge-form-content-type-not-api --> `requireFormContentType` belongs on HTML form endpoints. Its `415` stops a JSON-bodied cross-site
request that same-site cookies do not, and on a JSON API it refuses every legitimate client too.

**Forge's auth form routes carry it by default.** `createAuthGuards` sets it as the `shape` of every html group, and `createAuthIssuerGuards`
(sign-out), `createAuthIssuerAdminGuards` and `defineApproval`'s `contribution` set it on theirs. A non-safe request to one with no form
`Content-Type` is answered 415 before the origin check, CSRF or the action reads it. The json ceremony groups carry no `shape`: their action
refuses a non-JSON body at 415 itself. The removals (`passkeyRemove`, `totpRemove`, `users.remove`) are `POST`s to a `/remove` path, and the
site-data beacon posts an empty urlencoded body, so every request forge's own pages send passes.

---

## 8. Secret strength — one rule for every secret

**Every secret forge imports is held to one rule. A secret that fails it throws where it is imported, naming the call that refused it; for a
session secret, that is where the cookie is created.** The rule is
`assertSecretStrength` in `src/crypto/primitives/strength.ts`, which is the source of truth:

- **At least 32 bytes** — HMAC-SHA-256's full security margin, and HKDF's floor for input keying material.
- **Not one byte value repeated** throughout.
- **At least eight distinct byte values.** A CSPRNG's 32 bytes clear this by a wide margin; a placeholder drawn from seven byte values or fewer
  does not.

The variety check refuses a secret that was plainly never generated. It does not measure entropy: a typed passphrase or a patterned hex string
passes it, so passing proves nothing about a secret chosen by hand.

**The bytes measured depend on the kind of secret:**

| Secret | Imported by | Measured as |
| --- | --- | --- |
| Each slot of a key root, `APP_KEY` or `AUTH_KEY` | `importKeyRing`, `importAuthKeyRing`, and a hand-built `KeyRing` when `resolveAuthServices` checks it | the hex-decoded bytes, so 64 hex characters is the floor |
| Webhook secret | `createWebhookSigning` | the base64-decoded bytes after `whsec_` |
| Shared header secret | `createSharedSecretCheck`, on each request it checks | its UTF-8 bytes, so 32 characters of ASCII is the floor |

<!-- rule:forge-secret-from-binding --> A secret in a binding is replaced without a code change; a literal ships in every bundle and every clone of
the repository.

**The rule assumes a secret generated from a CSPRNG**, which the variety check cannot confirm. `forge cf dev` generates each local slot of a key
root ([`CLOUDFLARE_TOOLING.md`][ct-1i] §1i). `forge cf sync --commit` generates each missing slot of a deployed Worker in memory and writes it
straight to Cloudflare ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d). `forge cf secret rotate` generates the fresh value for a slot that holds a key in
the same way ([Rotating the root's keys][keyring-rotate]), and generating a webhook secret is [Signing and verifying webhooks][security-webhooks]'s.

**`secret()` checks a key root's slots earlier**, when the app resolves its config ([`INPUT_VALIDATION.md`][iv-5a] §5a). It refuses a slot
that is not one even-length hex key of at least 64 characters carrying at least eight distinct byte values, as `isHexKey` in
`src/crypto/primitives/strength.ts` decides. It shares its variety check with `assertSecretStrength`, so `forge cf secret set --adopt`,
`forge cf secret status` and the fixtures check refuse what importing the ring would.

---

## 9. Session cookies and their storage

**Sessions are application-layer, so `session` is a namespace of its own and not part of `security`** ([`BOUNDARIES.md`][b-2] §2,
[`NAMESPACES.md`][n-5a] §5a). This section holds the hardening rulings on the session cookie and its store. Where the session sits in the
chain is [`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h, and the one session middleware a request passes through is [`AUTH_MOUNTING.md`][am-1] §1.
[`src/session/README.md`][session-readme] teaches the calls.

### 9a. The session cookie's attributes are fixed

**The session cookie is signed, and that is enforced rather than advised.** `createSessionMiddleware` accepts a `SignedCookie` and nothing else, so
an unsigned session cookie is a compile error rather than a review note. `createSignedCookie` guarantees three things `createUnsignedCookie` does
not: `httpOnly`, so script cannot read it after an XSS; `secure`; and an HMAC signature, so a tampered value is rejected on parse. An unsigned
cookie holds only a value a client may forge, such as a theme or a locale.

**`httpOnly`, `secure` and `sameSite: "None"` are not options.** `SignedCookieAttributes` omits them from `serialize` too, so a caller that tries
to relax one gets a compile error rather than a line that is accepted and quietly discarded. The signed `serialize` re-forces `httpOnly` and
`secure` at runtime, and `createSignedCookie` and `serialize` both throw on a `sameSite` other than `"Strict"` or `"Lax"`, which catches an
`as any` or a decorating wrapper the type never saw. `Secure` is not configurable for the reason §3f gives:
a cookie that loses it fails silently, and anyone on the path replays the session. Development is https at every hop
([`WORKERS_PLATFORM.md`][wp-4e] §4e).

**A `__Host-` name is held to the scope the prefix promises.** The browser stores a `__Host-` cookie only when it is `Secure`, has `Path=/` and
carries no `Domain`, and in return refuses one planted from a sibling subdomain. Both cookie factories throw on a `__Host-` name given a `domain`
or a `path` other than `/`, at construction and on a per-call override, so the cookie cannot be written in a shape the browser would silently
drop. A `__Secure-` or `__Host-` name is `Secure` by default under `createUnsignedCookie` too, and `secure: false` on one throws. The session
cookie is `__Host-session` unless the app names another, and a name of its own keeps that protection only with the prefix.

**`SameSite` is defense in depth, not a CSRF defense.** `createSignedCookie` defaults to `"Lax"` and refuses `"None"`, so a session cookie cannot
ride a cross-site request. A state-changing route still answers to the app's CSRF policy, with the token bound to the session id
([`ROUTING_AND_MIDDLEWARE.md`][ram-3h] §3h).

**Each cookie name signs under a subkey of its own.** `createSignedCookie` derives a `signed-cookie/<name>` subkey from the ring, so a value
minted for one cookie never verifies as another, nor as a CSRF token signed under the same ring. It refuses the auth key ring.

**A `Set-Cookie` over 4096 bytes throws where it is built.** RFC 6265 §6.1 measures name, value and attributes together. A browser discards a
larger header without a word: the client loses its session, and the next mutation answers `403` from the CSRF policy with nothing in the logs to
connect the two. The throw puts the failure at the write.

### 9b. Every signed cookie expires

**Every signed cookie carries an expiry, enforced by the signature rather than announced by `Max-Age`.** `createSignedCookie` takes exactly one
of `maxAge`, `expires` or `lifetime`: none, or more than one, is a type error and throws at construction, so no value it signs verifies for as
long as its key stays on the ring. The expiry is embedded in the value and covered by the HMAC, so a captured cookie stops verifying on the server
at the instant it was given. `Max-Age` alone is a request that a client may ignore, and a cookie lifted out of a proxy log or a browser profile
ignores it by construction. `lifetime` is the browser-session form: the expiry is signed into the value, but no `Max-Age` or `Expires` is sent.

**There is no clock-skew grace and no legacy format.** A value carrying no expiry is not a value of the cookie, and `parse` answers `null` for it,
as for a tampered one. This is what makes cookie storage's revocation story finite rather than "never". A lifetime that would bind nothing throws
instead of minting an unbounded value: a `maxAge` or `lifetime` under one second, an already-elapsed `expires`, and a per-call override that
zeroes the expiry for a non-empty value. Clearing the cookie with `maxAge: 0` is unaffected.

**The enforced expiry is absolute from the last emit, not from sign-in.** It is re-armed on exactly the events that re-arm `Max-Age`, a session
write or `reissue: true`, so an active visitor is never signed out mid-session. Bounding a session from the moment it was created is a different
guarantee, which an app that needs one stores and checks itself.

**A privilege change regenerates the session id** ([`AUTH_MOUNTING.md`][am-1] §1), which prevents session fixation. Under cookie storage there
is no old record to delete, so the enforced expiry is what bounds the old value, and a shorter `maxAge` shortens the window in which it still
verifies.

### 9c. Choosing where session data lives

**Exactly one of `kv` and `storage` is given, and `createAnonymousSession` throws at mount otherwise.** Naming `storage: "cookie"` is the only
way to reach cookie storage, so a developer who forgot a KV binding gets the throw rather than the weaker backend in silence.

**Cookie storage holds identity and small visitor state, and KV holds only visitor state too large for a cookie.** An auth session's identity is
its D1 row, and the cookie holds only the token naming it, so revoking a sign-in never depends on the cookie. KV costs a read on every request
and a write on every change, under a per-key write limit and, on the free plan, a small daily write allowance. Cookie storage signs the payload,
which prevents tampering but not reading, so the cookie holds an opaque id rather than a user object, and nothing a visitor may not read.

**A validly signed id with no KV record is adopted, not replaced.** KV storage restores it as an empty session under the same id, so a client
holding a signed id from an expired or deleted record keeps that id. The signature is what stops a forged one.

**A KV sign-out is not instant everywhere.** KV is eventually consistent, so for up to about 60 seconds after a record is deleted, another
location can still read it and serve the old session to a cookie that names it. Where a sign-out shall hold at once, the app records the
revocation somewhere strongly consistent and checks it.

**A store's `save` deletes the record `session.deleteId` names.** `regenerateId(true)` gives the session a new id and leaves the old one there,
and `auth`'s sign-in and sign-out both call it. A store that skips the delete leaves the pre-sign-in record readable by anyone still holding the
old cookie.

### 9d. When the middleware writes a cookie

**A `Set-Cookie` is written only when the session changed**, because one on every response stops the edge from caching anything. An unchanged
payload means the client already holds what would be written. **Under rotation, the signing key decides instead:** a cookie still naming an older
key is re-issued on any request it makes, under either storage, so a rotation upgrades every active client. The decision uses no re-signing and
no byte comparison, which an embedded expiry would make useless. A cookie that fails to parse is never re-signed back into validity.
Suppressing the re-issue with `rotating: false` is the deliberate act, because the step that drops the old secret would then sign every remaining
holder out.

**Reading `session.id` marks the session dirty when the presented value would not reproduce that id**, as on a first visit. Without that, a CSRF
policy given `subject: "session"` would mint a token under a throwaway id that no cookie carried forward, and every anonymous mutation would
answer `403`.

**`createAnonymousSession` caches its middleware on the `env` object's identity, not on the cookie name and the ring.** The cached middleware
closes over the KV namespace that `kv(env)` returned for the env that built it. A cache keyed on those values would give two tenants that share
a cookie name, a secure flag and a ring one slot and one KV namespace, so tenant B would read and write tenant A's sessions.

[af-8]: ./AUTH_FLOWS.md#8-limits-in-this-release
[am-1]: ./AUTH_MOUNTING.md#1-the-mount-in-order
[b-2]: ../warden/canon/libs/BOUNDARIES.md#2-transport-versus-application-security-layer
[b-2c]: ../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route
[b-5b]: ../warden/canon/libs/BOUNDARIES.md#5b-required-false--non-security-features-only
[cf-armed]: ../src/tooling/cf/README.md#running-the-app-locally
[ct-1d]: ./CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed
[ct-1i]: ./CLOUDFLARE_TOOLING.md#1i-local-secrets-have-fixed-paths-and-one-delivery
[fe-2d]: ./FORGE_ERRORS.md#2d-fragment-options-and-escaping
[fe-3e]: ./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[h-11]: ./HTMX.md#11-responses-vary-on-the-htmx-headers-they-read
[h-7]: ./HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values
[h-7a]: ./HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten
[h-7b]: ./HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[iv]: ./INPUT_VALIDATION.md
[iv-5a]: ./INPUT_VALIDATION.md#5a-the-csrf-key-is-checked-where-config-resolves
[keyring-rotate]: ../src/crypto/keyring/README.md#rotating-the-roots-keys
[n-5a]: ./NAMESPACES.md#5a-security--transport-layer-hardening-only
[n-5i]: ./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[ram]: ./ROUTING_AND_MIDDLEWARE.md
[ram-3d]: ./ROUTING_AND_MIDDLEWARE.md#3d-security-middleware-placement
[ram-3e]: ./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-3h]: ./ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot
[ram-6a]: ./ROUTING_AND_MIDDLEWARE.md#6a-registering-a-shell
[sb-3b]: ./STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend
[security-hsts]: ../src/security/README.md#shaping-strict-transport-security
[security-trusted-types]: ../src/security/README.md#enforcing-trusted-types-on-an-htmx-page
[security-webhooks]: ../src/security/README.md#signing-and-verifying-webhooks
[session-readme]: ../src/session/README.md
[sl-3c]: ./STRUCTURED_LOGGING.md#3c-ordering-createrequestidmiddleware-before-createrequestlogger
[wp-4e]: ../warden/canon/apps/WORKERS_PLATFORM.md#4e-development-transport-posture
