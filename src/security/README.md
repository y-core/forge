---
title: Transport-Layer Hardening
description: "Transport-layer hardening for a Forge app: CSP nonces, cross-origin guards, CORS, rate limiting, request identity, a shared-secret check, webhooks, and Web Bot Auth signatures."
audience: consumer
---

# `@y-core/forge/security`

Harden a forge app at the HTTP layer: the CSP and its nonce, origin guards, CORS, rate limits, request ids, a shared-secret check, webhook
signatures and Web Bot Auth. CSRF tokens are [`@y-core/forge/form`][form-readme]'s, and sessions are [`@y-core/forge/session`][session-readme]'s.

```ts
import { createCors, createSecurityHeaders, getNonce, nonceKey, createOriginProtection, createRateLimiter } from "@y-core/forge/security";
```

## Getting started

`applyMiddlewareChain` from `@y-core/forge/app` registers the request id and the security headers in order. Put a mutating route's origin
check on a guard group, and register `createCors` after the chain:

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

The chain's order is [`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e's. Without a chain, register `createRequestIdMiddleware()` and then
`createSecurityHeaders(options)` with `app.use("*", …)`.

## Putting the nonce on a script tag

A `<script>` runs only if it carries this request's nonce. Read it with `getNonce(c)`:

```tsx
import type { AppContext } from "@y-core/forge/context";
import { getNonce } from "@y-core/forge/security";

export function Page(c: AppContext) {
  return <script nonce={getNonce(c)} src='/assets/js/main.js' />;
}
```

For a response built outside the chain, mint the nonce, render with it, and harden the response with the same value:

```ts
import { createHtmlResponse } from "@y-core/forge/http";
import { applySecurityHeaders } from "@y-core/forge/security";

function errorPage(): Response {
  const nonce = crypto.randomUUID().replaceAll("-", "");
  return applySecurityHeaders(createHtmlResponse(renderErrorPage(nonce)), { nonce });
}
```

## Widening the policy for a third-party origin

A directive you pass replaces its default, so name `'self'` and `nonceKey` again. For Cloudflare Turnstile, use `TURNSTILE_CSP`:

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

On a nonced page, `scriptSrc: ["'self'", nonceKey, "'strict-dynamic'"]` also covers Turnstile's script, because `mountTurnstile` copies the
nonce onto it. `frameSrc` and `connectSrc` still need `TURNSTILE_CSP`.

To add sources to an options object you already have, `mergeSecurityHeaders(base, { styleSrc: ["https://cdn.example.com"] })` appends to each
list and keeps its defaults.

For web fonts, self-host through the asset pipeline's `fonts.downloads` instead of widening the policy
([`src/tooling/assets/README.md`][assets-readme]).

## Opting out of a CSP restriction

An unsafe CSP keyword is an imported symbol; its string spelling throws. Take the narrowest one that covers your need:

| Import | Hands back |
| --- | --- |
| `wasmUnsafeEval` | WebAssembly compilation, without JavaScript `eval` |
| `unsafeHashes` | Hashed inline event handlers, without an inline `<script>` block |
| `unsafeEval` | `eval` and `new Function`, which re-opens htmx's `js:` and `hx-on` evaluation ([`HTMX.md`][h-7b] §7b) |
| `unsafeInline` | Every inline `<script>` and `<style>` |

```ts
import { createSecurityHeaders, nonceKey, wasmUnsafeEval } from "@y-core/forge/security";

app.use("*", createSecurityHeaders({ scriptSrc: ["'self'", nonceKey, wasmUnsafeEval] }));
```

To use `unsafeInline`, state the directive without the nonce: `scriptSrc: ["'self'", unsafeInline]`. Put it in the base options, never in a
merge's extra: a merge appends to the base's directive, or to the nonce-bearing default when the base states none.

## Rolling out a stricter policy in report-only first

Ship the candidate in `reportOnly`, which lists only what differs from the enforced policy, and read the reports at `endpoint`:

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
```

Give `endpoint` a root-relative path and serve it in the same app, so each deployment reports to its own origin. When the reports go quiet,
move `trustedTypes` to the top level and delete `reportOnly`. Keep `reporting`.

## Enforcing trusted types on an htmx page

List the policy of each forge client module the page loads. Import the names from `ui/contracts`:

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

What enforcing Trusted Types forbids on an htmx page is [`SECURITY_HARDENING.md`][sh-2g] §2g's.

## Loosening the policy on one route

`createRouteSecurityHeaders` adds CSP sources on one route, after `createSecurityHeaders` has run on the request:

```ts
import { createRouteSecurityHeaders, wasmUnsafeEval } from "@y-core/forge/security";

app.use("/workers/*", createRouteSecurityHeaders({ scriptSrc: [wasmUnsafeEval] }));
```

It takes CSP options only. A refused combination throws on the route's first request, so request the route once in development.

## Declaring where a form may end

A form whose redirect leaves your origin names the destination in `formAction` ([`SECURITY_HARDENING.md`][sh-2h] §2h). Give it `'self'` and
serialized https origins, with no path or trailing slash:

```ts
import { addFormActionOrigin, createSecurityHeaders } from "@y-core/forge/security";

app.use("*", createSecurityHeaders({ formAction: ["'self'", "https://pay.example.com"] }));

addFormActionOrigin(c, new URL(checkout.returnUrl).origin); // in a handler, for a destination you verified on this request
```

A slice declares its destinations as a contribution's `formAction` instead ([`src/app/README.md`][app-contributions]).

## Keeping dev-only sources out of the production policy

Export dev-only CSP sources from the relaxation pair ([`src/relax/README.md`][relax-readme]). The strict file answers `{}`, and the dev
file adds the sources in an armed build:

```ts
// src/app/relax.dev.ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";
import type { SecurityHeadersOptions } from "@y-core/forge/security";

import { devCspSources as strictDevCspSources } from "./relax.strict";

const WRANGLER_LIVE_RELOAD_HASH = "'sha256-g5a3SrOYIecCloZ8S7M4xdT1pbYi6e7mjHrmwphRxfE='";

export const liveReloadSources = (): Partial<SecurityHeadersOptions> => ({ scriptSrc: [WRANGLER_LIVE_RELOAD_HASH] });
export const devCspSources: typeof strictDevCspSources = whenArmed(isDevBuildArmed, liveReloadSources, strictDevCspSources);
```

Shared code imports `devCspSources` from `#app/relax` and passes `mergeSecurityHeaders(baseHeaders, devCspSources())` to
`createSecurityHeaders`.

## Shaping strict-transport-security and the referrer policy

`hsts` changes the default policy, and `hsts: false` drops it. Turn `preload` off unless you will submit the domain to the preload list
([`SECURITY_HARDENING.md`][sh-2e] §2e). `referrerPolicy` only tightens the default:

```ts
import { createSecurityHeaders, nonceKey } from "@y-core/forge/security";

app.use(
  "*",
  createSecurityHeaders({ scriptSrc: ["'self'", nonceKey], hsts: { maxAge: 31536000, preload: false }, referrerPolicy: "same-origin" }),
);
```

`listAssetSecurityHeaders(options)` returns the headers for a file the Worker never serves; the asset pipeline writes them into `_headers`
([`src/tooling/assets/README.md`][assets-serving]).

## Guarding a mutating route

Put `createOriginProtection` on a guard group's `origin`. List the app's own origin, or its own mutations are refused:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createHtmlResponse } from "@y-core/forge/http";
import { requireFormContentType } from "@y-core/forge/security";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false },
  guards: [
    { paths: ["/form/*"], shape: [requireFormContentType()], origin: { allowedOrigins: config.allowedOrigins } },
    { paths: ["/api/*"], origin: { allowedOrigins: (c) => originsFor(c.env) } }, // resolved per request
    {
      paths: ["/account/*"],
      origin: { allowedOrigins: config.allowedOrigins, onRefuse: (_c, refusal) => createHtmlResponse(refusedPage(), refusal.status) },
    },
  ],
});
```

Without a chain, mount it with `app.use("/form/*", createOriginProtection({ allowedOrigins }))`. `onRefuse` answers a refusal your own way;
which hook answers otherwise, each `refusal.reason` and the log line are [`FORGE_ERRORS.md`][fe-3e] §3e's.

An endpoint that a server calls, not a browser, sends no origin signal. Admit it with `missing: "allow"`, on a path that never authenticates
by cookie:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, {
  securityHeaders: {},
  csrf: { ring: csrfRing, subject: false, exclude: ["/mcp", "/csp-report"] },
  guards: [{ paths: ["/mcp", "/csp-report"], origin: { allowedOrigins: ["https://example.com"], missing: "allow" } }],
});
```

`createCrossOriginProtection()` and `createOriginGuard(allowed)` are the single-signal tiers; pick one tier per route
([`SECURITY_HARDENING.md`][sh-3e] §3e). For a one-off check in a handler, `verifyOrigin(request, allowedOrigins)` and
`checkCrossOriginProtection` answer a `GuardResult`.

### Writing an origin allowlist

Write each entry as the browser sends it in `Origin`: `https://app.example.com`, `http://localhost:8787` or `chrome-extension://<id>`, with no
path or trailing slash, and never `null` ([`SECURITY_HARDENING.md`][sh-3e] §3e). An origin guard does not check the list a resolver returns per
request, so build that one from `BaseUrlConfigSchema`.

### Guarding a WebSocket upgrade

The chain checks every upgrade against the request's own origin. List any other origin the socket serves in `upgradeOrigin`:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";

applyMiddlewareChain(app, { securityHeaders: {}, csrf: { ring: csrfRing, subject: false }, upgradeOrigin: config.allowedOrigins });
```

An upgrade under a guard group with an `origin` check meets both, so name the group's extra origins in `upgradeOrigin` too.

### Refusing a non-form body

`requireFormContentType()` answers `415` to a body that is not a form's. Put it in a form route's group `shape`, as `/form/*` above, and
never on a JSON API. `isSafeMethod(method)` is the safe-method test it uses, for a guard of your own.

## Opening an API to another origin

Register `createCors` after `applyMiddlewareChain` ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e):

```ts
import { createCors } from "@y-core/forge/security";

app.use("/api/*", createCors({ origins: ["https://app.example.com", "https://*.preview.example.com"], exposedHeaders: ["ETag"] }));
app.use("/v2/*", createCors<Bindings>({ origins: (env) => configStore.get(env).site.url.allowedOrigins }));
```

A `*` in an origin matches one DNS label. A malformed entry in a resolver's list answers `500` to every request on the mount until it is
corrected ([`SECURITY_HARDENING.md`][sh-3a] §3a). Name each response header a cross-origin script may read in `exposedHeaders`.

## Rate limiting a route

Declare the binding in `wrangler.jsonc`, and name it in `createRateLimiter`:

```jsonc
"ratelimits": [{ "name": "RATE_LIMITER", "namespace_id": "1001", "simple": { "limit": 5, "period": 60 } }]
```

```ts
import { createRateLimiter } from "@y-core/forge/security";

const rateLimitGuard = createRateLimiter<AppEnv>({ binding: "RATE_LIMITER", methods: ["POST"] });
```

Under `applyMiddlewareChain`, also pass the name in the chain's `rateLimits`, the `RATELIMITS` table that `forge cf gen env` generates.
`methods` limits which methods spend. A refusal answers through the chain's hook, with `refusal.retryAfter` on a `429`
([`FORGE_ERRORS.md`][fe-3e] §3e).

### Choosing the key

The key decides what is throttled ([`SECURITY_HARDENING.md`][sh-4d] §4d):

| Strategy | Option | When |
| --- | --- | --- |
| Per IP, the default | none, under the chain's `trustCfHeaders: true` | Anonymous endpoints behind Cloudflare |
| Per session | `key: (c) => sessionCtx.get(c).id` | A session-bearing app, on a route's `rateLimit` ([§4e][sh-4e]) |
| Per path | `keySuffix: (c) => new URL(c.request.url).pathname` | One binding shared by routes, each with its own budget |
| Per route pattern | `keySuffix: deriveRouteKeySuffix` | A route with ids in its URL, so an id cannot mint a budget |

Pass `key` or `keySuffix`, not both. A `key` that throws answers `503`.

## Correlating requests in logs

`createRequestIdMiddleware` stores an id under `requestIdCtx` and sends it as `x-request-id`. Behind Cloudflare, adopt `CF-Ray`:

```ts
import { createRequestIdMiddleware, requestIdCtx } from "@y-core/forge/security";

app.use("*", createRequestIdMiddleware({ trustCfHeaders: true }));

const id = requestIdCtx.getOptional(c); // string | undefined
```

Under `applyMiddlewareChain`, set the chain's one `trustCfHeaders` instead ([`SECURITY_HARDENING.md`][sh-5c] §5c).

## Deriving allowed origins from `SITE_ORIGIN`

`BaseUrlConfigSchema` validates `SITE_ORIGIN` and derives the `allowedOrigins` that every origin-aware guard takes:

```ts
import { BaseUrlConfigSchema, createCors } from "@y-core/forge/security";
import { v } from "@y-core/forge/validation";

function mountApi(env: Bindings): void {
  const config = v.parse(BaseUrlConfigSchema, env.SITE_ORIGIN);
  app.use("/api/*", createCors({ origins: config.allowedOrigins }));
}
```

Without the schema, `deriveAllowedOrigins(parseUrl(input), { includeWww: true })` gives the list, with the `www.` host on the same port.

In an armed build, the origin guards also admit the comma-separated origins of `FORGE_DEV_ORIGINS`
([`SECURITY_HARDENING.md`][sh-3f] §3f). Set it in `.forge/settings.json`, which `forge cf dev` passes to wrangler
([`src/tooling/cf/README.md`][cf-dev]):

```json
{ "dev": { "vars": { "FORGE_DEV_ORIGINS": "https://localhost:8787" } } }
```

Write each entry as a browser's `Origin` value: an https origin, or `http://localhost` or `http://127.0.0.1`, with no path or trailing slash.

## Admitting an uptime monitor with a shared secret

`createSharedSecretCheck(name, secret)` admits a request whose `name` header equals the secret. Use it as a deep health route's `access`
([`src/app/README.md`][app-health]):

```ts
import { createSharedSecretCheck } from "@y-core/forge/security";

const monitorAccess = createSharedSecretCheck<Env>("x-health-secret", (env) => keys.get(env).healthSecret);
```

Generate the secret with `openssl rand -hex 32`, and declare it through a config store ([`src/config/README.md`][config-secrets]). Every
holder is admitted alike; a credential per caller is an API key from `@y-core/forge/auth`.

## Signing and verifying webhooks

Both sides follow [Standard Webhooks](https://www.standardwebhooks.com). Build one signer per `env` with a resolver at module scope, and call
it inside the handler:

```ts
import { createWebhookSigningResolver, parseWebhookSecrets } from "@y-core/forge/security";

const resolveWebhooks = createWebhookSigningResolver<Env>((env) => ({ secrets: parseWebhookSecrets(env.WEBHOOK_SECRETS) }));

const webhooks = await resolveWebhooks(c); // inside a handler
```

Generate each secret with `whsec_$(openssl rand -base64 32)`. To refuse a short secret at startup, give the env schema
`WEBHOOK_SECRETS: WebhookSecretSchema` and pass it to `validateBindings` ([`src/app/README.md`][app-readme-bindings]).

### Sending a webhook

Reuse the `id` on every retry of the same message, so the receiver can deduplicate:

```ts
const body = JSON.stringify(payload);
const headers = await webhooks.sign({ id: payload.id, body });
await fetch(endpoint, { method: "POST", body, headers: { ...headers, "content-type": "application/json" } });
```

### Receiving a webhook

`verify` consumes the body and hands back the signed bytes. Parse them only after it succeeds, and validate the result:

```ts
async function receive(request: Request): Promise<Response> {
  const verified = await webhooks.verify(request);
  if (!verified.ok) return new Response("Unauthorized", { status: 401 });
  const event: unknown = JSON.parse(new TextDecoder().decode(verified.data.body));
  return new Response(null, { status: 204 });
}
```

Deduplicate on `verified.data.id`. Return `toleranceSeconds` or `maxBytes` from the resolver's options to change the skew window or the body cap.

### Rotating a webhook secret

Put every valid secret in `WEBHOOK_SECRETS`, comma-joined: `whsec_<next>,whsec_<current>`. Add the new secret on both sides, move the sender
to it, then remove the old one.

## Verifying a signed agent's request

`verifyWebBotAuth(request, { lookupKey })` checks a request's Web Bot Auth signatures and answers one result per signature label. Call it
where you act on the result:

```ts
import { verifyWebBotAuth } from "@y-core/forge/security";
import type { WebBotAuthSignature } from "@y-core/forge/security";

async function findSigner(request: Request, keys: Map<string, JsonWebKey>): Promise<WebBotAuthSignature | undefined> {
  const labels = await verifyWebBotAuth(request, { lookupKey: ({ agent, keyid }) => Promise.resolve(keys.get(`${agent} ${keyid}`)) });
  if (!labels.ok) return undefined;
  return labels.data.find((label) => label.outcome === "verified")?.signature;
}
```

`verified` says who signed, not whether to admit them: an agent is trusted when your lookup answers its keys. Index keys by `agent` and
`keyid` together, because two agents can publish one key. `verifyWebBotAuth` fetches nothing, so your lookup fetches and caches the agent's
key directory; `deriveJwkThumbprint(jwk)` answers an Ed25519 key's keyid. Log a `reason`, and never send it in the response
([`ERROR_HANDLING.md`][eh-1c] §1c).

## Gotchas

- If every write answers `403` locally while production is fine, your dev transport is the cause. Follow
  [`WORKERS_PLATFORM.md`][wp-4e] §4e; `FORGE_DEV_ORIGINS` covers only the proxy-less case.
- If scripts are silently blocked, check that `createSecurityHeaders` runs before the markup: `getNonce` answers `""` without it
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-3d] §3d).
- If HSTS is stored for bare `localhost`, every local project is forced onto https. Develop at a per-project hostname or `127.0.0.1`.
- If a handler sets its own `Content-Security-Policy`, it can only tighten the app's policy. Loosen one route with
  `createRouteSecurityHeaders` ([`SECURITY_HARDENING.md`][sh-2f] §2f).
- If a handler answers its own `304`, change the page's `ETag` when its CSP changes, or the cached page keeps the old one
  ([`SECURITY_HARDENING.md`][sh-2a] §2a).

## See also

- [`docs/SECURITY_HARDENING.md`][sh] — the rulings on headers, origin guards, rate limits, secrets and the Cloudflare trust boundary

[app-contributions]: ../app/README.md#wiring-the-middleware-chain
[app-health]: ../app/README.md#reporting-whether-the-app-is-healthy
[app-readme-bindings]: ../app/README.md#validating-bindings-before-anything-reads-them
[assets-readme]: ../tooling/assets/README.md
[assets-serving]: ../tooling/assets/README.md#serving-assets-without-the-worker
[cf-dev]: ../tooling/cf/README.md#running-the-app-locally
[config-secrets]: ../config/README.md#declaring-your-secrets
[eh-1c]: ../../warden/canon/apps/ERROR_HANDLING.md#1c-domain-aliases-narrow-the-failure-type
[fe-3e]: ../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[form-readme]: ../form/README.md
[h-7b]: ../../docs/HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[ram-3d]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3d-security-middleware-placement
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[relax-readme]: ../relax/README.md
[session-readme]: ../session/README.md
[sh]: ../../docs/SECURITY_HARDENING.md
[sh-2a]: ../../docs/SECURITY_HARDENING.md#2a-createsecurityheaders-factory-pattern
[sh-2e]: ../../docs/SECURITY_HARDENING.md#2e-default-header-set
[sh-2f]: ../../docs/SECURITY_HARDENING.md#2f-createroutesecurityheaders-and-the-handler-set-csp
[sh-2g]: ../../docs/SECURITY_HARDENING.md#2g-trusted-types-and-htmx--the-forge-htmx-policy
[sh-2h]: ../../docs/SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[sh-3a]: ../../docs/SECURITY_HARDENING.md#3a-createcors-middleware-for-api-routes
[sh-3e]: ../../docs/SECURITY_HARDENING.md#3e-origin-guard-tiering--which-guard-when
[sh-3f]: ../../docs/SECURITY_HARDENING.md#3f-deriving-allowedorigins-in-dev
[sh-4d]: ../../docs/SECURITY_HARDENING.md#4d-rate-limit-key-selection
[sh-4e]: ../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[sh-5c]: ../../docs/SECURITY_HARDENING.md#5c-cloudflare-header-trust-boundary--trustcfheaders
[wp-4e]: ../../warden/canon/apps/WORKERS_PLATFORM.md#4e-development-transport-posture
