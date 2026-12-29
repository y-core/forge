---
title: Auth pages and guards
description: "The mountable auth, account and admin pages, the guards and their route groups, the approval prompt, the bearer-token guard, the navbar state and the view overrides."
audience: consumer
---

# `@y-core/forge/auth/web`

Use this subpath to mount the sign-in, account and admin pages, guard your own routes, and replace forge's markup. The domain under it is
[`src/auth/README.md`][auth-readme].

```ts
import { createAuthGuards, registerAuth } from "@y-core/forge/auth/web";
```

## Getting started

Build the per-request services once, at module scope, with the `ring` that [`src/auth/README.md`][auth-getting-started] declares:

```ts
import { createAuthRequestServices } from "@y-core/forge/auth/web";
import { createD1Client } from "@y-core/forge/storage/db";

const resolveServices = createAuthRequestServices<Env>({
  auth: { ring },
  db: (c) => createD1Client(c.env.DB),
  notifier: () => notifier, // src/auth/README.md, "Sending the codes and links yourself"
  defer: (c) => (work) => c.executionCtx.waitUntil(work),
  confirmUrl: (c, token) => `${c.url.origin}${paths.account.emailChangeConfirm.show(null, { searchParams: { token } })}`,
  unlockUrl: (c, token) => `${c.url.origin}${paths.auth.unlock(null, { searchParams: { token } })}`,
  secondFactors: {
    "totp-app": { issuer: "Example", requirement: "mandatory" },
    passkey: { rpId: "example.com", rpName: "Example", origin: "https://example.com", requirement: "optional" },
  },
});
```

- **Hand `resolveServices` to** `AuthWebOptions.resolveServices`, `resolveAuth`'s `services` and `createAuthGuards`' `auth.services`.
- **Never run `defer`'s work inline.** Pass `executionCtx.waitUntil` or an equivalent.
- **`secondFactors` lists what a user may enroll after the emailed code** ([`src/auth/README.md`][auth-factors]). Leave it out for code-only
  sign-in. Its `rpId`, `rpName`, `origin` and `issuer` also take a function of the request.
- **Pass `address`** to send codes and label factors with something other than the account's email.
- **Shorten the session with `sessionOptions: { absoluteLifetimeMs, idleTimeoutMs }`** ([`AUTH_MOUNTING.md`][am] §5).

## Mounting the auth pages

Build each route map once, put the guards in the chain, then register the pages:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createAuthGuards, createAuthPaths, defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "@y-core/forge/auth/web";
import { listAuthEnrollmentPaths, registerAccount, registerAdmin, registerAuth, type AuthWebOptions } from "@y-core/forge/auth/web";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

const appRing = (bindings: object) => importKeyRing(appKeys.get(bindings).appKey);
const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };
const options: AuthWebOptions<Env> = { resolveServices, paths, icon, turnstile: {} };
const limit = { binding: "LIMITER" }; // a `ratelimits` binding in wrangler.jsonc, declared in EnvSchema

applyMiddlewareChain<Env>(app, {
  securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
  trustCfHeaders: true, // a limit with no `key` counts per client IP
  bindings: EnvSchema,
  rateLimits: RATELIMITS, // generated beside EnvSchema by `forge cf gen env`
  session: createAnonymousSession<Env>({ ring: appRing, storage: "cookie" }), // maxAge at least the absolute lifetime
  csrf: { ring: appRing, subject: "session" },
  contributions: [
    createAuthGuards<Env>({
      routes: { auth: authMap, account: accountMap, admin: adminMap },
      auth: { services: resolveServices, signinPath: paths.auth.signin() },
      web: options,
      enrollment: {
        factors: async (c) => (await resolveServices(c)).factors,
        enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
        stepUpPath: paths.auth.verify.show(),
        settledPath: paths.account.passkeys(),
      },
      origin: { allowedOrigins: ["https://example.com"] },
      rateLimit: { auth: limit, account: limit, admin: limit },
    }),
  ],
});

registerAuth(app, authMap, options);
registerAccount(app, accountMap, options);
registerAdmin(app, adminMap, options);
```

- **Leave out a builder and its `register*` call to leave out its pages.** Keep `defineAccountRoutes` wherever a factor is optional.
- **Where no passkey is offered, point both `settledPath`s at a page you serve**: `AuthWebOptions.settledPath` and `enrollment.settledPath`.
- **Import the views' styles** as [`src/auth/README.md`][auth-css] shows.
- **Add `events` to a `resolveServices` of your own**, for the `/account/activity` page.
- **Render `AuthEmailChangeRequest.sentTo`** after an address change request, never the typed address ([`AUTH_FLOWS.md`][af] §5).

## Requiring administrator approval on a route

An approval holds a route until the session has presented a code you configured, such as a Worker secret. Define one per deployment:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createAuthGuards, defineApproval, registerApproval, requireApproval } from "@y-core/forge/auth/web";

const approval = defineApproval<Env>({
  path: "/approve",
  code: (c) => c.env.ADMIN_APPROVAL_CODE,
  origin: { allowedOrigins: ["https://app.example"] },
  rateLimit: { binding: "APPROVAL_LIMITER" },
  ring: appRing,
  turnstile: {},
  icon,
  brand: authOptions.brand,
});

const authGuards = createAuthGuards<Env>({ ...guardOptions, approval }); // turns the first-admin claim on
applyMiddlewareChain<Env>(app, { ...chainOptions, trustCfHeaders: true, contributions: [authGuards, approval.contribution] });
registerApproval(app, approval);
app.use("/reports/*", requireApproval(approval));
```

- **Read `code` per request.** An empty code turns every approved route into a 404, and a changed code ends every approval.
- **Configure 1 to 512 characters with no line break and no space at either end.** The prompt can never accept any other code, so the approved
  routes and the prompt answer 500 and the logged error names `code`.
- **Set `ttlMs`** for the window, and `view` to replace the prompt with a component taking `ApprovalViewProps`.
- **Pass `{ medium: "json" }` to `requireApproval` on a JSON route**, which then gets a 403 instead of a redirect.
- **List `require-auth` before `require-approval`** where a revoked sign-in also ends the approval ([`AUTH_ADMIN.md`][aa] §1).

## Guarding a route you wrote yourself

`createAuthGuards` builds every group's stack from `AUTH_ROUTE_GROUPS` ([`AUTH_MOUNTING.md`][am] §2). For a page you route yourself, use
`resolveAuth`, `requireAuth`, `requireAdmin`, `requireEnrollment`, `requirePendingEnrollment` and `requireFreshStepUp`, with `requireAuth` first.

- **Where a factor is mandatory, put `requireEnrollment` after `requireAuth`**, on your own admin pages too. `requireAuth` and `requireAdmin` both
  admit a user who has not enrolled it yet ([`AUTH_FLOWS.md`][af-2a] §2a).
- **Key `rateLimit` by a group's dotted path**, such as `account.passkeyCeremony`. How a keyless group inherits is
  [`SECURITY_HARDENING.md`][sh-4e] §4e.
- **Give each map that holds a route a group** in the table or your `groups`, or `createAuthGuards` throws. An admin page goes in a nested map,
  such as `["admin", "reports"]`, with `require-admin`, or `admitsNonAdmins: true` where non-administrators reach it.
- **Keep `resolve-auth` on `auth` and `auth.verify` in a `groups` table of your own.** Without it the sign-in pages stop forwarding a signed-in
  visitor, and verify breaks as [`AUTH_MOUNTING.md`][am] §2 describes.
- **Post forms as `application/x-www-form-urlencoded` or `multipart/form-data`**, or an html group answers 415. A removal posts to a `/remove`
  path, so an override's remove form uses `hx-post`.
- **Pass `medium: "json"` on a route a browser controller posts to**, so a guard refuses in JSON rather than by redirect.
- **Pass `web` to `createAuthGuards`**, so the guards return a visitor to their page under your `returnParam`.
- **Set `freshStepUpMaxAgeMs`** for the step-up window, or `null` to turn `requireFreshStepUp` off. Wiring guards by hand, give `resolveAuth`,
  `requireAuth` and `requirePendingEnrollment` the same value, or verify and the enrollment pages can redirect to each other.

Answer a refusal with your own page through `onRefuse`, on one guard or on `createAuthGuards`. Return `undefined` to decline
([`FORGE_ERRORS.md`][fe-3e] §3e):

```ts
import { createAuthGuards, requireAdmin } from "@y-core/forge/auth/web";
import { createHtmlResponse } from "@y-core/forge/http";

requireAdmin({ onRefuse: (c, refusal) => createHtmlResponse(renderAdminOnlyPage(c), refusal.status) });
createAuthGuards({ ...guardOptions, onRefuse: (c, refusal) => (refusal.guard === "admin" ? adminOnly(c, refusal) : undefined) });
```

Read the identity with `authCtx.get(c)` behind a guard, or `authCtx.getOptional(c)` otherwise. Put member data behind `requireAuth`: an identity
from `resolveAuth` may still owe its step-up. Between requests, write a sign-in with `establishAuthSession`, `markAuthStepUp`,
`revokeOtherAuthSessions` and `clearAuthSession`, and answer 503 on a failed `AuthStoreResult`.

## Guarding an API with a bearer token

Guard the API with `requireBearer` over the token service ([`src/auth/README.md`][auth-tokens]). `scopes` lists what a token must hold; pass
`"any"` to admit every valid token. Rate-limit per token in the action, after the
guard has admitted it:

```ts
import { accessTokenCtx, requireBearer } from "@y-core/forge/auth/web";

import { defineAction } from "../handlers";

app.use("/api/*", requireBearer({ tokens: tokensFor, scopes: ["notes:write"] }));

export const createNote = defineAction(routes.createNote, {
  schema: NoteSchema,
  rateLimit: { binding: "API_LIMITER", key: (c) => accessTokenCtx.get(c).id },
  handle: async (data, c) => saveNote(accessTokenCtx.get(c).userId, data),
});
```

A `GET` route, or one without a `schema`, mounts `createRateLimiter` from
`@y-core/forge/security` in its `middleware` instead ([`SECURITY_HARDENING.md`][sh-4e] §4e).

## Showing a navbar that knows the viewer

`renderAuthNav` builds a per-request `NavState` to spread onto `Navbar`. Call it at module scope:

```tsx
import { AUTH_NAV_SIGNOUT_SLOT, renderAuthNav } from "@y-core/forge/auth/web";
import { Navbar } from "@y-core/forge/ui/chrome";

const nav = renderAuthNav({ signoutPath: paths.auth.signout(), accountHref: paths.account.home() });
<Navbar config={primaryNav} resolveHref={resolveNavHref} icon={AppIcon} {...(await nav(context))} />;

const slot = (await nav(context)).slots[AUTH_NAV_SIGNOUT_SLOT]; // to place the sign-out control yourself
const signout = typeof slot === "function" ? slot({ inMenu: false }) : slot;
```

- **Mark items with `filters`**, such as `[AUTH_NAV_FILTERS.anonymous]` or `[AUTH_NAV_FILTERS.admin]`, and still guard each destination.
- **Run `resolveAuth` or `requireAuth` before the layout renders.**
- **Keep the CSRF policy's default `paths: ["*"]`**, or sign-out takes a second step on an uncovered page.
- **Add a Sessions item yourself**, as for passkeys, the authenticator app and recovery codes.
- **On a bar built with `createPrimaryNav`**, export the resolver as a contribution's `state` and spread `resolveNavState(nav, c)`.

## Showing an account's recent security activity

Render `SecurityEventListView` with a page of rows you read, and `olderPath` or `newestPath` where that page exists:

```tsx
import { createSecurityEventStore } from "@y-core/forge/auth";
import { SecurityEventListView } from "@y-core/forge/auth/web";

const events = await createSecurityEventStore(db).listByUser(identity.userId, { limit: 20 });
if (!events.ok) throw events.error;
<SecurityEventListView rows={events.data} olderPath={null} newestPath={null} icon={icon} level={2} />;
```

## Replacing the markup of a shipped page

`AuthWebOptions.views` takes one override per page, typed with the props forge's own view receives. Build one with `AuthLayout` and `AuthStep`:

```tsx
import { AuthLayout, AuthStep, type AuthWebOptions, type SigninViewProps } from "@y-core/forge/auth/web";
import { Button, Form } from "@y-core/forge/ui/core";

const MySignin = ({ topBar, submitPath, csrfToken, csrfHeader }: SigninViewProps) => (
  <AuthLayout topBar={topBar}>
    <AuthStep heading='Sign in' action={<Button type='submit' form='signin'>Send a code</Button>}>
      <Form id='signin' action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader}>
        {/* the email field */}
      </Form>
    </AuthStep>
  </AuthLayout>
);

const options: AuthWebOptions<Env> = { ...rest, brand: { name: "Acme ID", logo: "/assets/logo.svg" }, views: { signin: MySignin } };
```

- **Name the form from `action`'s button with `form`.** `AuthStep` renders `action` outside the form.
- **Hand `defineApproval` the same `brand`**, so the approval prompt's top bar matches.
- **Pass the props some views require**: `exit` and `csrfHeader` to `PasskeyEnrollView`, `self` to `AdminUserEditView`, and `codeDigits` and
  `codePeriodSeconds`, read off the factor, to `TotpEnrollView`.
- **Post `state.token` from an `accountEmailChangeConfirm` override** while its `EmailChangeConfirmState` is `confirming`.
- **Render `choices` in a `verify` override**, or a user whose first factor fails has no other way in.
- **Render the widget from the `turnstile` prop**, and `resendTurnstile` on verify.
- **Keep the root id an htmx form swaps over**, such as `AUTH_PASSKEY_LIST_ID`, and render one copy per page.

The pages render in your registered shell ([`ROUTING_AND_MIDDLEWARE.md`][ram-6] §6).

## Placing one auth page inside a page of your own

`resolveAuthView` resolves one auth page against this request as forge's own route does:

```tsx
import { AdminUsersView, AUTH_VIEW_GUARDS, resolveAuthView } from "@y-core/forge/auth/web";

// A page of yours whose route runs the admin.users guards:
async function usersPanel() {
  const view = await resolveAuthView(c, authOptions, { name: "adminUsers", guarded: AUTH_VIEW_GUARDS.adminUsers });
  if (!view.ok) return view.error; // the redirect, 404 or 503 forge's own route would answer
  return page(<AdminUsersView {...view.data.props} class='mt-8' level={2} />, view.data.status);
}
```

Return `view.error` as it stands. Place `view.data.node` as it is, or render from `props`. Pass `guarded` for a guarded page, and run those
guards on your route under the same `csrf` policy as the form's target ([`AUTH_MOUNTING.md`][am] §6).

## Linking back to the app

On a central auth host, the account pages offer a "‹ Back to {name}" link to the app that sent the visitor ([`AUTH_CENTRAL.md`][ac] §2e).
Render it on a page of your own with `resolveAuthReturn`:

```tsx
import { AuthLayout, resolveAuthReturn } from "@y-core/forge/auth/web";
import { getAppContext } from "@y-core/forge/context";

const returnTo = await resolveAuthReturn(getAppContext<Env>(context), authOptions);
const link = returnTo === null ? undefined : { href: returnTo.href, label: `Back to ${returnTo.name}`, kind: "app" as const };
<AuthLayout topBar={{ brand: authOptions.brand, link }}>{body}</AuthLayout>;
```

It answers `null` without `AuthWebOptions.journey`, which `createAuthIssuerJourney` from `@y-core/forge/auth/issuer` supplies.

## Wiping the browser's data at sign-out

Set `signoutClearsSiteData: true` in `AuthWebOptions` to clear the origin's cache and storage at sign-out. The storage half needs
[`@y-core/forge/auth/client`][client-readme] on the auth pages. It also wipes unsynced work, so warn before the form posts.

## Signing out after the CSRF token expires, or signing in or up from a stale tab

Under `createAuthGuards` you add nothing: an expired sign-out lands on `auth.signoutConfirm()`, and a stale sign-in goes back to its page.
Outside it, chain `createAuthCsrfRecovery` before your own refusal answer, behind an origin policy:

```ts
import { createAuthCsrfRecovery } from "@y-core/forge/auth/web";
import type { RefuseHook } from "@y-core/forge/context";

const authRecovery = createAuthCsrfRecovery(paths.auth, web);
const onRefuse: RefuseHook = async (c, refusal) => (await authRecovery(c, refusal)) ?? refusedPage(c, refusal);
```

## Challenging bots on the sign-in and sign-up forms

Every auth mount sets `turnstile`. `{}` takes every default, and `verify` pins the hostname on a site served under several:

```ts
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = { ...rest, turnstile: { verify: () => ({ expectedHostname: "example.com" }) } };
```

- **Bind `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`**, or every guarded page answers 500.
- **Import `@y-core/forge/ui/client/htmx` before `resume()`**, or no token reaches the server.
- **Admit the widget in your CSP**: `nonceKey` with `'strict-dynamic'`, or `TURNSTILE_CSP` from `@y-core/forge/security`, in `scriptSrc`, and
  `TURNSTILE_CSP` in `frameSrc` and `connectSrc` ([`src/security/README.md`][security-widen]).
- **Under Trusted Types, list `TURNSTILE_TRUSTED_TYPES_POLICY`** from `@y-core/forge/ui/contracts`.

Which forms are guarded is [`AUTH_MOUNTING.md`][am] §8, and what a refusal answers is [`INPUT_VALIDATION.md`][iv-4b] §4b.

**To submit locally, use Cloudflare's testing keys under [`forge cf dev`][cf-dev].** Declare `TURNSTILE_SECRET_KEY` as a provided secret
([`src/config/README.md`][config-secrets]), and set the always-passes secret with `forge cf secret set TURNSTILE_SECRET_KEY`. Set the testing
site key as `dev.vars.TURNSTILE_SITE_KEY` in `.forge/settings.json`, or with `forge cf secret set` where it is a provided secret. Take both from
`TURNSTILE_TEST_KEYS` in `@y-core/forge/testing/form`. Only an armed Worker accepts them ([`INPUT_VALIDATION.md`][iv-4a] §4a).

## Testing a mount

Seed accounts with `createFakeAuthD1`. `confirmedAt: null` on a factor reaches the pending-enrollment and step-up paths:

```ts
import { createFakeAuthD1 } from "@y-core/forge/testing";

const env = { DB: createFakeAuthD1([{ id: ADA, email: "ada@example.com", isAdmin: true, factors: [{ kind: "passkey" }] }]) };
```

- **Sign the user in from a middleware ahead of the guards**: `establishAuthSession` with `await resolveServices.sessions(c)`, then
  `markAuthStepUp` for a stepped-up session.
- **Carry the cookie from the page `GET` to the `POST`**, so the CSRF token matches.
- **Hand the ceremony its own `ChallengeStore`** where a challenge has to survive a round trip.
- **Stub siteverify**: give `turnstile.keys` ordinary keys, and replace `fetch` with one answering `{ success: true, hostname, action }`.
- **Expect CSRF to answer first**: a tokenless `POST` to a ceremony endpoint is refused before the group's 401.

## Gotchas

- If a `csrf` `exclude` names an auth route at one value, such as `/members/account/passkeys/abc`, that page answers 500. Exclude whole
  subtrees outside the auth maps.
- If you route a page that serves auth content yourself, set `Cache-Control: no-store` and `robots: "noindex"`
  ([`ROUTING_AND_MIDDLEWARE.md`][ram-6d] §6d).

## See also

[`docs/AUTH_MOUNTING.md`][am] holds the mount order, the guard table and the seams forge does not ship.

[aa]: ../../../docs/AUTH_ADMIN.md
[ac]: ../../../docs/AUTH_CENTRAL.md
[af]: ../../../docs/AUTH_FLOWS.md
[af-2a]: ../../../docs/AUTH_FLOWS.md#2a-what-each-requirement-demands
[am]: ../../../docs/AUTH_MOUNTING.md
[auth-css]: ../README.md#including-the-auth-views-in-your-css
[auth-factors]: ../README.md#choosing-which-factors-a-deployment-offers
[auth-getting-started]: ../README.md#getting-started
[auth-readme]: ../README.md
[auth-tokens]: ../README.md#issuing-api-tokens
[cf-dev]: ../../tooling/cf/README.md#running-the-app-locally
[client-readme]: ../client/README.md
[config-secrets]: ../../config/README.md#insisting-an-integration-is-configured
[fe-3e]: ../../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[iv-4a]: ../../../docs/INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha
[iv-4b]: ../../../docs/INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle
[ram-6]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#6-the-page-shell
[ram-6d]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#6d-the-meta-descriptor
[security-widen]: ../../security/README.md#widening-the-policy-for-a-third-party-origin
[sh-4e]: ../../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
