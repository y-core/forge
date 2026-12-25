---
title: Security Hardening
description: "The security namespace: CSP nonce headers, CORS, origin-guard tiering, rate limiting, request identity, and the Cloudflare-header trust boundary."
audience: consumer
defers:
  - src/security/README.md
  - src/session/README.md
  - warden/canon/libs/BOUNDARIES.md
  - docs/INPUT_VALIDATION.md
  - docs/ROUTING_AND_MIDDLEWARE.md
  - docs/FORGE_ERRORS.md
  - docs/STORAGE_BINDINGS.md
---

# Security hardening

## 1. What is not in security

`src/security/mod.ts` is the authority on this namespace's exports. These symbols are looked for here and live elsewhere:

| Looked for here | Actually in |
| --- | --- |
| `timingSafeEqual` / `timingSafeEqualBytes` | internal `src/crypto/primitives/` (`@internal`) |
| `createCsrfMintStage`, `issueCsrfToken` | `@y-core/forge/form` |
| `createSessionMiddleware` | `@y-core/forge/session` |
| `isHxRequest` | `@y-core/forge/render/htmx` — a UX hint, not a boundary ([`HTMX.md`](./HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values) §7) |

## 2. createSecurityHeaders and CSP nonce

### 2a. createSecurityHeaders factory pattern

**Every request gets a fresh nonce.** A static nonce defeats nonce enforcement. **Every header is rendered when the factory is built**, so an
invalid option throws at construction, never on a request.

**The headers are queued before `next()`.** A guard that throws further down still yields an error page with CSP and HSTS. A header the handler set
on its own `Response` is overwritten, except `Content-Security-Policy` (§2f) and `Vary`, which is appended so every reader's header keys the cache.

**A `304` carries no CSP, not even the handler's own.** The browser updates its cached headers from a `304` but keeps the cached body, so a fresh
nonce would block that body's scripts. A handler's policy alone would replace the stored combined one. Both CSP headers are dropped and every
other header still goes out. A changed policy therefore reaches a cached page only with its next `200`.

<!-- rule:forge-security-headers-app-wide --> One registration at app level is what lets every route, error pages included, inherit the set.

### 2c. mergeSecurityHeaders for dev/prod split

<!-- rule:forge-dev-csp-behind-relax --> The `#relax` alias's `default` target layers nothing, so no deployed bundle names the live-reload hash
([`NAMESPACES.md`](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax) §5i).

### 2d. getNonce and automatic URL sanitization

<!-- rule:forge-safe-url-renderer-only --> The renderer passes each URL attribute in `URL_ATTRS` (`src/render/jsx/render-to-string.ts`) through
`sanitizeUrl`. A user-controlled URL then cannot become script even if it reaches an attribute. `sanitizeUrl` decodes no HTML entities, because the
same pass escapes the value.

<!-- rule:forge-safe-url-otpauth-only --> The authenticator setup's "Open in authenticator app" link needs an `otpauth://totp/` URI, and a type only
the parser builds keeps every other string on the sanitized path.

<!-- rule:forge-otpauth-server-built --> The URI is safe because the server derives it from the secret it is enrolling, on a `no-store` page that
already shows that secret.

**No `hx-*` attribute is sanitized beyond the `hx-on` and script-URL drops.** Why a URL-valued `hx-*` is never collapsed to `"#"` is
[`HTMX.md`](./HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten) §7a's.

### 2e. Default header set

`src/security/headers.ts` owns the emitted headers and values.

- **`X-Frame-Options` stays beside `frame-ancestors`** for user agents that honor only the legacy header.
- **HSTS `preload` is a decision.** It is the consent `hstspreload.org` requires, and leaving the list takes months. An app that will not submit its
  domain, or cannot promise https on every subdomain, sets `preload: false`.
- **The cross-origin opener and resource policies have app-level overrides** for popup sign-in or payment flows and embeddable resources.
- **`Referrer-Policy` can only tighten, and `no-referrer` is refused.** `verifyOrigin` falls back to `Referer` when `Origin` is absent, and
  `no-referrer` would turn that fallback into a `403`.
- **`Cross-Origin-Embedder-Policy` is opt-in**, because `require-corp` breaks every subresource that lacks a CORP or CORS opt-in.
- <!-- rule:forge-csp-first-party-fonts --> Under cache partitioning a CDN font is never a shared hit. It costs two connections and a visitor-IP
  disclosure for nothing, while the asset pipeline's `fonts.downloads` needs no widening.
- **An unsafe CSP keyword is admitted only as an imported symbol, never as a string**, so a weakening is greppable as an import. It is no `#relax`
  module, because `'wasm-unsafe-eval'` is legitimate in production.
- **`form-action` takes only `'self'` and serialized https origins**, because a form destination is never broader than one origin.

### 2f. createRouteSecurityHeaders and the handler-set CSP

**A response's own `Content-Security-Policy` is combined with the app's, never replaced.** The browser enforces both, so a handler's policy can only
tighten the app's. This protects `serveObject`'s `sandbox`, which only `storage/r2` can decide
([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#3b-serveobject--direct-response-from-a-backend) §3b). A report-only policy enforces nothing, so the
app's replaces a handler's.

**A route loosens the policy only through `createRouteSecurityHeaders`.** It takes CSP options alone, because the rest of the set is origin-wide
posture: a browser stores HSTS per hostname, not per route.

### 2g. Trusted types and htmx — the forge-htmx policy

**An app that enforces Trusted Types lists the policy of each forge client module it loads.** `security` re-exports none of the names, which would
add a `security → ui/contracts` dependency. Each policy has one sink:

| Policy | Exported as | Its one sink |
| --- | --- | --- |
| `forge-htmx` | `HTMX_TRUSTED_TYPES_POLICY` (`ui/contracts`) | htmx's HTML parse, and the text of each script in swapped content |
| `forge-turnstile` | `TURNSTILE_TRUSTED_TYPES_POLICY` (`ui/contracts`) | `TURNSTILE_SCRIPT_URL` as the injected script's `src` |
| `forge-markdown` | `MARKDOWN_TRUSTED_TYPES_POLICY` (`render/markdown`) | the viewport container's `innerHTML`, from the app's `dialect.html` only |

**`forge-htmx` returns its input unchanged, which is acceptable because of what reaches it.** htmx fetches only from the page's own origin
([`HTMX.md`](./HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten) §7a), and forge renders only escaped server markup. Forge creates no
`default` policy, so every other sink write is refused.

**`forge-markdown` also returns its input unchanged, and its one control is the app's `dialect.html`.** The policy cannot tell `dialect.html`'s
output from any other string, so an app whose `dialect.html` does not sanitize hands one reader's `<img onerror>` to another reader's `innerHTML`
under an enforcing policy. Write `dialect.html` as `renderMarkdownHtml` under an allowlist schema, which escapes raw HTML and refuses unsafe URLs.

**An htmx page under Trusted Types carries no `hx-on:*` attribute or `js:` value**, which htmx compiles outside any policy
([`HTMX.md`](./HTMX.md#7b-evaluated-htmx-attributes-run-as-script) §7b). **It carries no `<script src>` in swapped content**, a boosted body
included, because htmx copies script attributes outside the policy and loses the swap. `createPageShell` puts its scripts in `<head>` for this
reason ([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#6a-registering-a-shell) §6a). An htmx `extensions` allowlist names `forge-htmx`.

### 2h. Form-action lists every form destination

<!-- rule:forge-csp-form-action-declared --> Chromium and WebKit check each redirect after a form submission against the submitting page's
`form-action`, not the policy a hop carries. A cross-origin `303` stops at its first hop unless that page listed the destination. Widening the
redirecting route's policy changes nothing. Firefox did not block the measured chains, so a Firefox-only check proves nothing.

**The list comes from validated configuration, and no redirect changes.** A destination the app always has goes in its `formAction`. A slice's
destination, such as the auth host or a payment provider, goes in a contribution's `formAction`
([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder) §3e). A destination verified on the
request goes through `addFormActionOrigin`.

## 3. CORS and origin protection

### 3a. createCors middleware for API routes

<!-- rule:forge-cors-per-route --> Every CORS grant widens who may read a response, so it belongs only where a cross-origin caller reads.
`createCors` answers a preflight without calling `next`, so it is registered after `applyMiddlewareChain`, where a preflight meets the group's
checks first ([`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder) §3e).

**Every response that depends on `Origin` carries `Vary: Origin`, refusals included**, or a shared cache could replay a refusal to an allowed
origin. `origins: ["*"]` without credentials is exempt, because its answer never depends on `Origin`: a request with no `Origin` gets the same
headers, so a cached copy serves a later cross-origin read.

**An option a browser would misread throws at construction**, because the browser reports the failure only in the caller's console.

**Private Network Access is not offered.** Chrome 142 replaced its preflight with the Local Network Access permission, and a Worker is never the
private-network target it was for.

### 3d. createCrossOriginProtection — fetch metadata

**`createCrossOriginProtection()` takes no options**, so no production call site can admit a request without Fetch Metadata. Only an armed build's
`#relax/cop` module does ([`NAMESPACES.md`](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax) §5i). Where it sits among the origin guards is
§3e.

### 3e. Origin-guard tiering — which guard when

**Pick one origin guard per route; never stack them.** `createOriginProtection` is the default. The other two are its single-signal tiers:

| Guard | Signal | Use when |
| --- | --- | --- |
| `createOriginProtection(options)` | `Sec-Fetch-Site` and the `Origin`/`Referer` allowlist | The default, for modern and older browsers alike |
| `createCrossOriginProtection()` | `Sec-Fetch-Site` only | No allowlist is wanted (§3d) |
| `createOriginGuard(allowed)` | `Origin`/`Referer` only | A privileged browser-called endpoint, never a webhook receiver, which carries no origin signal |

**Every tier logs each refusal and asks the chain's `onRefuse`**, so choosing a tier never costs the record or the app's own page. Only
`createOriginProtection` takes a hook of its own ([`FORGE_ERRORS.md`](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e).

**The origin guards read browser-sent headers; they are not a CSRF token**, which is `@y-core/forge/form`'s. **`Sec-Fetch-Site` is a veto, not a
pass.** `same-site` is refused, because any sibling subdomain produces it. A good value does not skip the allowlist, because a client that is not a
browser can forge it.

**A WebSocket upgrade is never exempt**, because the handshake opens a cookie-bearing channel. It is judged on `Origin` alone, which a browser
always sends on a handshake (RFC 6455 §4.1). The chain checks every upgrade, since no CSRF policy judges a `GET`. `upgradeOrigin` names any other
origin a socket serves.

**A caller that is not a browser is admitted by name, with `missing: "allow"`.** A browser sends `Origin` on every cross-origin `POST`, so a request
with no signal carries no visitor's cookies. A named value keeps every admitting group greppable
([`NAMESPACES.md`](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax) §5i). It suits an endpoint that never authenticates by cookie.

**`null` is never an allowed origin.** Every sandboxed iframe and local file sends `Origin: null`, so listing it would admit any page that can
frame itself.

### 3f. Deriving allowedOrigins in dev

The development transport posture is the canon's
([`WORKERS_PLATFORM.md`](../warden/canon/apps/WORKERS_PLATFORM.md#4e-development-transport-posture) §4e). Within it:

- **HSTS is on in development too.** A browser stores it per hostname, for every port and every subdomain, so a policy stored for bare `localhost`
  forces https on every local project.
- **`SITE_ORIGIN` is the only source of `allowedOrigins`, and `FORGE_DEV_ORIGINS` the only escape hatch.** Only an armed Worker reads the binding,
  through `#relax/origin`, the same containment as §2c. `validate-deploy-unarmed` refuses it as a deployed var.
- **A session cookie's `Secure` flag has no off switch.** Development is https, so an option could only ship a relaxation computed from a mistyped
  env check.

## 4. Rate limiting with Workers binding

### 4a. createRateLimiter middleware factory

<!-- rule:forge-rate-limit-per-route --> A limit spends its budget on whatever it covers, so it belongs on form submissions and API mutations. Where
it is declared is §4e's.

### 4b. A missing binding under `forge cf dev`

**An absent binding answers `503`; only an armed Worker skips the limit.** This is the graceful degradation
[`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#5b-required-false--non-security-features-only) §5b allows rate limiting. The build selects
`#relax/rate-limit`, so no production code can ask for it, and `validate-dev-bundle` proves the dev module is absent from production.

**The `bindings` declaration decides what an absent binding costs.** A required one fails `validateBindings`, so no path serves. An optional one
fails only its limiter's paths, with `503`.

**The binding is an abuse brake, not a quota.** Its count is approximate, kept per Cloudflare location, and reported only as `{ success }`
([Cloudflare's Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)). An exact quota is a Durable
Object counter the app builds.

### 4d. Rate-limit key selection

**The chain's `trustCfHeaders` decides whether the default key may read `CF-Connecting-IP`** (§5c). Without that trust, a keyless group limit throws
at registration rather than key on a forgeable header. A custom `key` always overrides. **An IPv6 address keys as its `/64`**, because one client
holds a whole `/64`. Every keying failure fails closed with `503`, reason `key-failed`.

### 4e. One declaration per rate limit

**A rate limit names its binding, takes its window from wrangler, and keys under the chain's one trust declaration.** The chain checks the name when
it is built, so a typo throws at registration, naming the group.

<!-- rule:forge-rate-limit-window-generated --> `validate-env-schema` holds `RATELIMITS` to `wrangler.jsonc`, so the period a `429`'s `Retry-After`
reports ([`FORGE_ERRORS.md`](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e) is the one Cloudflare enforces.

<!-- rule:forge-ratelimit-one-period --> The runtime sends one `period` per binding as `Retry-After`, so another environment's window would make the
header wrong there.

**A limit keyed before routing goes on a guard group; one keyed by identity or a route param goes on the route.** A group's limit runs before
params resolve and before the session or any identity exists. It holds the address-keyed limit that
[`BOUNDARIES.md`](../warden/canon/apps/BOUNDARIES.md#2c-guard-order-within-a-route) §2c orders ahead of CSRF. A route limit runs after CSRF and
identity; the limit behind `requireBearer` is one.

- **The one type is `RateLimit`**, the name `wrangler types` emits, so an app never casts between its generated type and forge's.
- **A limit counts every method unless `methods` narrows it**, so a `GET` flood is counted.
- **A nested auth group with no key of its own inherits its nearest keyed ancestor's limit, keyed per route**, so its routes never share one budget.

## 5. Every request carries an id

### 5c. Cloudflare header trust boundary — `trustCfHeaders`

**`CF-Ray` and `CF-Connecting-IP` are trustworthy only when the request transited Cloudflare's edge.** A Worker reachable directly gets whatever a
client sent, so a client could forge its request id or rate-limit key. Forge distrusts both unless `trustCfHeaders: true`. **`applyMiddlewareChain`
holds the app's only `trustCfHeaders`** and publishes it to the request id and every rate limit, so no surface can disagree.

## 6. Content type guards

### 6a. `requireFormContentType` belongs on form endpoints

<!-- rule:forge-form-content-type-not-api --> Its `415` stops a JSON-bodied cross-site request that same-site cookies do not. On a JSON API it
refuses every legitimate client too. Forge's auth html groups carry it; its json ceremony actions refuse a non-JSON body themselves.

## 8. Secret strength — one rule for every secret

**Every secret forge imports meets `assertSecretStrength` (`src/crypto/primitives/strength.ts`), and one that fails throws where it is imported.**
The floor is 256 bits, HMAC-SHA-256's full margin and HKDF's floor for input keying material. The variety check refuses a secret plainly never
generated. It does not measure entropy, so passing proves nothing about a hand-chosen secret.

**The bytes measured follow the encoding:** hex-decoded for a key-root slot, base64-decoded after `whsec_` for a webhook, UTF-8 for a shared header
secret.

<!-- rule:forge-secret-from-binding --> A secret in a binding is replaced without a code change; a literal ships in every bundle and clone.

**The rule assumes a CSPRNG secret**, which the forge commands generate
([`CLOUDFLARE_TOOLING.md`](./CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed) §1d). `secret()` checks a key root earlier
([`INPUT_VALIDATION.md`](./INPUT_VALIDATION.md#5a-the-csrf-key-is-checked-where-config-resolves) §5a) through `isHexKey`, which shares the variety
check, so the CLI refuses what importing the ring would.

## 9. Session cookies and their storage

Sessions are application-layer ([`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#2-transport-versus-application-security-layer) §2). The
session's chain slot is [`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot) §3h's.

### 9a. The session cookie's attributes are fixed

- **The session cookie is signed by type**: `createSessionMiddleware` accepts only a `SignedCookie`. An unsigned cookie holds only a value a client
  may forge, such as a theme.
- **`httpOnly`, `Secure` and `SameSite=None` are not options**, so relaxing one is a compile error, not a silently discarded line. A cookie that
  loses `Secure` fails silently, and anyone on the path replays the session.
- **`SameSite` is defense in depth, not a CSRF defense.** A state-changing route still answers to the app's CSRF policy.
- **An oversized `Set-Cookie` throws where it is built.** A browser drops it without a word, and the next mutation answers `403` with nothing in the
  logs to connect the two.

### 9b. Every signed cookie expires

- **The expiry is inside the signed value.** `Max-Age` is a request a client may ignore, and a cookie lifted from a proxy log ignores it. With no
  legacy format and no clock-skew grace, cookie storage's revocation window stays finite.
- **The expiry runs from the last emit, not from sign-in**, so an active visitor is never signed out mid-session. A bound from sign-in is the app's
  to store and check.
- **A privilege change regenerates the session id**, which prevents fixation ([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1).
  Cookie storage has no old record to delete, so a shorter `maxAge` shortens the window in which the old value verifies.

### 9c. Choosing where session data lives

- **An app names its backend, `kv` or `storage: "cookie"`**, so a forgotten KV binding throws instead of falling back to the weaker backend.
- **Cookie storage holds identity and small visitor state; KV holds only visitor state too large for a cookie.** An auth session's identity is its
  D1 row, so revocation never depends on the cookie. KV costs a read per request and a write per change. A signed cookie can be read, so it holds an
  opaque id.
- **A validly signed id with no KV record is kept.** The signature is what stops a forged one.
- **A KV sign-out is eventually consistent.** Where a sign-out has to hold at once, the app records the revocation somewhere strongly consistent.
- **A store's `save` deletes the record `session.deleteId` names**, or the pre-sign-in record stays readable to anyone holding the old cookie.

### 9d. When the middleware writes a cookie

- **A `Set-Cookie` is written only when the session changed**, because one on every response stops the edge from caching anything. Every change
  writes one, even where the cookie holds only an id, so the cookie's `maxAge` restarts together with the KV record's TTL.
- **With `rotating: false`, dropping the old key signs every remaining holder out**, because only rotation re-issues a cookie that names an older
  key.
- **Reading `session.id` marks the session dirty when the cookie would not reproduce that id.** Otherwise a session-keyed CSRF token would name an
  id no cookie carried, and every anonymous mutation would answer `403`.
- **`createAnonymousSession` caches its middleware on the `env` object's identity.** A cache keyed on cookie name and ring would let two tenants
  that share both read each other's sessions from one KV namespace.
