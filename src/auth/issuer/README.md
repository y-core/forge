---
title: Central auth host
description: "The auth host's half of central mode: the client, grant, code, child-session and deletion-feed stores, and the checks a client is verified with."
audience: consumer
---

# `@y-core/forge/auth/issuer`

You run the one Worker that signs in every app of the fleet, the _auth host_ of central mode ([`AUTH_CENTRAL.md`][ac-1] §1). This subpath holds
what that Worker keeps and checks: the apps registered with it, which users each app admits, the one-shot codes, the session each app holds under
a browser's own, and the feed of deleted accounts, with the `/authorize` and sign-out pages a browser is sent to and the back channel each app
calls over its service binding.

```ts
import { createAuthClientStore, registerAuthIssuer } from "@y-core/forge/auth/issuer";
```

---

## Getting started

The auth host composes two schemas: `@y-core/forge/auth/schema.sql`, which every auth deployment holds, and
`@y-core/forge/auth/issuer/schema.sql`, which adds the clients, the grants, the child sessions and the client events
([`AUTH_CENTRAL.md`][ac-1] §1). Each store takes the same D1 client the base stores do:

```ts
import { createAuthClientEventStore, createAuthClientGrantStore, createAuthClientStore } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const clients = createAuthClientStore(db);
const grants = createAuthClientGrantStore(db);
const events = createAuthClientEventStore(db);
```

Every client and grant write takes a stamp of `{ at, adminId }` and records a client event in its own batch, with `adminId: null` where no
administrator acted ([`AUTH_CENTRAL.md`][ac-11] §11).

**Client events are purged on the security events' terms, by a call of their own.** `purgeAuthEphemera` names no issuer table, so the auth
host's scheduled handler calls `purgeAuthClientEvents` beside it. It keeps a row a year by default, refuses under thirty days, and answers
`{ deleted, complete }`:

```ts nocheck
import { purgeAuthClientEvents } from "@y-core/forge/auth/issuer";
import { purgeAuthEphemera } from "@y-core/forge/auth";

const db = createD1Client(env.DB);
await purgeAuthEphemera(db, Date.now());
await purgeAuthClientEvents(db, Date.now());
```

`createAuthClientSessionStore` requires both bounds, `absoluteLifetimeMs` and `idleTimeoutMs`, and a child session is held to its parent's
bounds only when they are the ones the `AuthSessionStore` over the same rows holds. `createAuthBackChannelService` reads them from the auth
host's `createAuthRequestServices` resolver, so a child session it serves never outlives the bounds its parent is held to
([`AUTH_CENTRAL.md`][ac-4] §4). A store built by hand is held to that only by passing the same two values.

---

## Mounting the front channel

An app sends the browser to the auth host's `/authorize` to sign in, and to its `/signout` to sign out of every app at once
([`AUTH_CENTRAL.md`][ac-2] §2, [§5][ac-5]). `defineAuthIssuerRoutes` builds the two, `createAuthIssuerGuards` is the contribution that guards
them, and `registerAuthIssuer` mounts them, through the same chain as the auth host's own pages ([`AUTH_MOUNTING.md`][am-1] §1):

```ts nocheck
import { createAuthClientGrantStore, createAuthClientStore, createAuthCodeStore } from "@y-core/forge/auth/issuer";
import { createAuthIssuerGuards, createAuthIssuerJourney, defineAuthIssuerRoutes, registerAuthIssuer } from "@y-core/forge/auth/issuer";

const issuerMap = defineAuthIssuerRoutes("/");
const stores = (c: AppContext<Env>) => {
  const db = createD1Client(c.env.DB);
  return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db), codes: createAuthCodeStore(db) };
};
// Names the registered app on the sign-in pages; `options` is the auth host's own `AuthWebOptions`.
const options: AuthWebOptions<Env> = { ...webOptions, journey: createAuthIssuerJourney({ routes: issuerMap, stores }) };

applyMiddlewareChain<Env>(app, {
  // session, csrf, rateLimits, trustCfHeaders: true and `limit`, as the auth mount has them
  contributions: [
    createAuthGuards<Env>({
      routes: { auth: authMap, account: accountMap },
      auth,
      enrollment,
      origin,
      web: options,
      rateLimit: { auth: limit, account: limit },
    }),
    createAuthIssuerGuards<Env>({ routes: issuerMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ISSUER_LIMITER" } }),
  ],
});

registerAuth(app, authMap, options);
// The origin every app states as its `issuer`, sent as `iss`; the request's origin without it.
registerAuthIssuer(app, issuerMap, { auth: options, stores, publicOrigin: "https://auth.example.com" });
```

**`journey` names the requesting app on the auth host's sign-in, sign-up, verify and enrollment pages** as "Continue to {name}", and only for
the issuer's own `/authorize` with an enabled client and its exact `redirect_uri`; anything else names nothing ([`AUTH_CENTRAL.md`][ac-2c] §2c).
It reads the client once per rendered page, a refused submission's re-render included, and adds the client's origin to that page's
`form-action`, so the sign-in's last redirect reaches the app ([`AUTH_CENTRAL.md`][ac-10] §10).
Its `resolveReturn` turns a `?client=` naming an enabled client into a "‹ Back to {name}" top-bar link to the origin of the client's first
registered redirect URI, which forge's account home, `registerAccount`'s `/account`, draws; the `__Host-auth-return` cookie remembers the client
across account pages until sign-out ([`AUTH_CENTRAL.md`][ac-2e] §2e).

**`/authorize` first signs the visitor in, and clears any enrollment or step-up they owe**, then resumes the same request
([`AUTH_CENTRAL.md`][ac-2] §2). A visitor who is not signed in goes to the sign-in page, or to the sign-up page, `web.paths.auth.signup()`,
when `prompt` lists `create`. It then answers in this order:

1. **A request no address in it is trusted for is refused on the auth host's own page**, with 400 and no redirect: one failing the query schema or
   repeating a parameter, one naming an unknown or disabled client, and one whose `redirect_uri` is not registered character for character. The
   page never echoes the address.
2. **A visitor whose account holds no grant for an invite-only client sees the access-denied page**, with 403 and a link to sign out and
   switch account, and a "‹ Back to {name}" top-bar link to the origin of the client's first registered redirect URI, whatever `redirect_uri` the
   request named ([`AUTH_CENTRAL.md`][ac-2e] §2e). An override names the app through `clientName` and links back through `returnTo`. At an
   open client the account is granted the client's default role instead, once, by `grantOpenDefault`, which re-reads the policy, the disabled
   state and the role as it writes. A client switched to invite
   or disabled while the request was in flight writes no grant, and the visitor sees the access-denied page ([`AUTH_CENTRAL.md`][ac-2b] §2b).
3. **A `max_age` the session's last step-up is not inside sends the visitor to the verify page**, returning to the same `/authorize` without
   `max_age`, since the step-up just made satisfies it. A session that never stepped up is outside every `max_age`, and `max_age=0` always asks.
4. **Otherwise the visitor is sent to the `redirect_uri` with a fresh `code`, the `state` and `iss`**, the auth host's `publicOrigin`, or the
   request's origin without one. Set it behind a proxy or a custom route, or every app refuses the callback ([`AUTH_CENTRAL.md`][ac-2] §2).

A store that cannot answer is a 503 at any step, and nobody is redirected.

**`/signout` is a confirm page and its form**, and its submission signs the browser out of every app ([`AUTH_CENTRAL.md`][ac-5] §5). It
then lands on `post_logout_redirect_uri` when `client_id` names an enabled client that registered that address exactly, and on the auth
host's sign-in page when the request named neither. The confirm page adds that address's origin to its `form-action` once it matched. Any
other pairing is refused on the auth host's own page and the session is kept.
Sign-out carries no `requireAuth`, because an app may send a browser the auth host has already signed out. It keeps `options.auth.signOut`,
and does not send `Clear-Site-Data`.

**The per-IP limit is required, and both routes spend it.** `rateLimit` is keyed by the client IP unless it names a `key` of its own, so the
chain needs `trustCfHeaders: true` and throws at registration without it. The sign-out form is covered by the chain's CSRF policy and the
`origin` allowlist.

---

## Serving the back channel

`createAuthBackChannelService` builds the back channel's calls as a plain service, and `createAuthBackChannelEntrypoint` builds the
`WorkerEntrypoint` that serves them. forge imports no `cloudflare:workers`, so you pass it the base class ([`AUTH_CENTRAL.md`][ac-3] §3). The
class it returns has one method per call of the service, each handing its input, `env` and `waitUntil` to the service, and no `fetch`. A call
forge adds to the service reaches your apps when you upgrade, with nothing to add. Pass as `services` the resolver `createAuthRequestServices`
built for the auth host's own pages: the back channel has no session bounds of its own, and holds every parent to that resolver's
([`AUTH_MOUNTING.md`][am-5] §5).

```ts nocheck
import { WorkerEntrypoint } from "cloudflare:workers";
import { createAuthBackChannelEntrypoint, createAuthBackChannelService } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const backChannel = createAuthBackChannelService<Env>({ db: (env) => createD1Client(env.DB), services: resolveServices });

export const AuthBackChannel = createAuthBackChannelEntrypoint(WorkerEntrypoint<Env>, backChannel);
```

Which export name to keep is [`AUTH_MOUNTING.md`][am-9a] §9a's.

An app binds it with `services = [{ binding = "AUTH", service = "auth-forge", entrypoint = "AuthBackChannel" }]` and calls
`env.AUTH.resolve({ clientId, clientSecret, tokenHash })`.

What each call checks and answers is [`AUTH_CENTRAL.md`][ac-3] §3. **Watch the logs for store failures and caught throws**: the service logs
each by its kind alone, and never logs a refusal such as `invalid_client`. An app resolves its sessions through `createAuthRelyingServices`
([`src/auth/relying/README.md`][relying-readme]).

---

## Mounting the admin pages

An administrator of the auth host registers each app and decides who may use it. `defineAuthIssuerAdminRoutes` builds those pages,
`createAuthIssuerAdminGuards` is the contribution that guards them, and `registerAuthIssuerAdmin` mounts them, beside the auth host's own admin
map and through the same chain ([`AUTH_MOUNTING.md`][am-1] §1):

```ts nocheck
import { createAuthClientEventStore, createAuthClientGrantStore, createAuthClientStore } from "@y-core/forge/auth/issuer";
import { createAuthIssuerAdminGuards, defineAuthIssuerAdminRoutes, registerAuthIssuerAdmin } from "@y-core/forge/auth/issuer";

const issuerAdminMap = defineAuthIssuerAdminRoutes("/admin");

applyMiddlewareChain<Env>(app, {
  contributions: [
    createAuthGuards<Env>({
      routes: { auth: authMap, account: accountMap, admin: adminMap },
      auth,
      enrollment,
      origin,
      web: options,
      rateLimit: { auth: limit, account: limit, admin: limit },
    }),
    createAuthIssuerAdminGuards<Env>({ routes: issuerAdminMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ADMIN_LIMITER" } }),
  ],
});

registerAdmin(app, adminMap, options);
registerAuthIssuerAdmin(app, issuerAdminMap, {
  auth: options,
  stores: (c) => {
    const db = createD1Client(c.env.DB);
    return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db), events: createAuthClientEventStore(db) };
  },
});
```

`createAuthIssuerAdminGuards` takes the same `auth`, `enrollment`, `origin` and `web` options `createAuthGuards` does.
It puts every page behind the stack the embedded `admin.users` pages carry: `requireAuth`, `requireEnrollment`, `requireAdmin` and
`requireFreshStepUp`. A signed-in account that is not an administrator is answered 403. A write on a step-up older than the fresh window is
sent to the verify page with 303 and changes nothing, while the pages themselves stay readable. Every write is covered by the chain's CSRF
policy and the `origin` allowlist, and spends the `rateLimit` the host names.

| Page | Path | What it does |
| --- | --- | --- |
| Apps | `GET /admin/clients` | lists the registered apps by slug, with each one's status |
| Register an app | `GET /admin/clients/new`, `POST /admin/clients` | takes a name, a slug, the address lists and who can sign in, and shows the client id and a fresh secret once |
| One app | `GET /admin/clients/:id` | edits the sign-in and sign-out return addresses, sets who can sign in (`POST /admin/clients/:id/access`), issues a new secret, retires the previous one, disables or enables the app, and shows its history: every change recorded on it, newest first, with who made it |
| Members | `GET /admin/clients/:id/members` | lists who holds a grant and in what role, and grants an account access by its email address |
| One account's access | `GET /admin/users/:id/grants` | lists every app against the account, and grants, changes the role of, or revokes each |

**A secret is shown on the response that made it and never again.** A new secret takes the old one's place in the previous slot
([`AUTH_CENTRAL.md`][ac-3] §3), and is refused with 409 until that previous secret is retired on the app's page;
[`forge auth client rotate`][auth-cli-readme] rotates it from the command line. Revoking a grant signs the account out of that app
([`AUTH_CENTRAL.md`][ac-5] §5); on an app anyone with an account can sign in to, the account's next sign-in grants the default role again, as
the app page says ([`AUTH_CENTRAL.md`][ac-2b] §2b).

**The admin pages and `forge auth client` refuse the same registrations**, because both check through `isClientSlug`, `checkClientName`,
`checkClientUris` and `isClientRole`, which `@y-core/forge/auth` exports. `isClientRole` also holds every granted role, and
`src/auth/clients/registration.ts` holds the limits. A return address must be https with no fragment and no user name, and is matched
character for character ([`AUTH_CENTRAL.md`][ac-2] §2).

---

## Replacing the markup of the issuer pages

`AuthIssuerOptions.views` and `AuthIssuerAdminOptions.views` take one override per page, as `AuthWebOptions.views` does for the auth host's
own pages ([`src/auth/README.md`][auth-views]). Each entry receives exactly the props forge's own view does, typed by `AuthIssuerViewProps` and
`AuthIssuerAdminViewProps`, so an entry typed for the wrong page is a compile error rather than a view reading `undefined`:

```tsx
import { registerAuthIssuer, type AuthIssuerDeniedViewProps } from "@y-core/forge/auth/issuer";
import { AuthLayout, AuthStep } from "@y-core/forge/auth/web";

const BrandDenied = ({ clientName, email, signoutPath, returnTo, brand }: AuthIssuerDeniedViewProps) => (
  <AuthLayout
    id='issuer-denied'
    topBar={{ brand, link: returnTo === null ? undefined : { href: returnTo.href, label: `Back to ${returnTo.name}`, kind: "app" } }}>
    <AuthStep heading={`You do not have access to ${clientName}`} description={`You are signed in as ${email}.`}>
      <a href={signoutPath}>Sign in with another account</a>
    </AuthStep>
  </AuthLayout>
);

registerAuthIssuer(app, issuerMap, { auth: authOptions, stores, views: { denied: BrandDenied } });
```

`refused` and `denied` receive `brand`, the `brand` of the `auth` options, for the top bar `AuthLayout` draws.

| Entry | Option | Props | Status |
| --- | --- | --- | --- |
| `refused` | `AuthIssuerOptions.views` | `AuthIssuerRefusedViewProps` | 400 |
| `denied` | `AuthIssuerOptions.views` | `AuthIssuerDeniedViewProps` | 403 |
| `clients` | `AuthIssuerAdminOptions.views` | `AuthIssuerClientsViewProps` | 200 |
| `clientNew` | `AuthIssuerAdminOptions.views` | `AuthIssuerClientNewViewProps` | 200; 413 or 422 for a refused form, 409 for a slug in use |
| `clientSecret` | `AuthIssuerAdminOptions.views` | `AuthIssuerClientSecretViewProps` | 200 |
| `client` | `AuthIssuerAdminOptions.views` | `AuthIssuerClientViewProps` | 200; 413 or 422 for a refused address list or access form, 409 for a refused new secret |
| `members` | `AuthIssuerAdminOptions.views` | `AuthIssuerMembersViewProps` | 200; 413 or 422 for a refused form, 404 for an address no account uses |
| `userGrants` | `AuthIssuerAdminOptions.views` | `AuthIssuerUserGrantsViewProps` | 200; 413 or 422 for a refused form, 404 for an app or grant gone |

**An override supplies markup only.** Forge keeps each page's status, title and headers, and renders the override in the auth mount's
document as it renders its own view.

**The CSRF tokens arrive in the props**: `csrfToken`, `tokens`, `putToken` and `revokeToken`, each minted for its form's own action, with
`csrfHeader` beside them. Put each into the form posting to that action — `Form` from `@y-core/forge/ui/core` does it from `csrfToken` and
`csrfHeader` — or the chain's CSRF policy refuses the submission.

**An admin view is shown an app as an `AuthIssuerClientSummary`**: its id, slug, name, `disabledAt` and `access`, never its secret hashes. The
app page reads its address lists, as typed, from `values`, who can sign in, as typed, from `access`, and whether a previous secret still works
from `previousSecretLive`.

---

## See also

- [`docs/AUTH_CENTRAL.md`][ac-1] §1 — what central mode does, channel by channel
- [`docs/NAMESPACES.md`][n-5h] §5h — why `auth` and `auth/web` never import this subpath
- [`src/auth/relying/README.md`][relying-readme] — the app's half of central mode
- [`src/auth/README.md`][auth-readme] — the identity domain both halves build on

[ac-1]: ../../../docs/AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-10]: ../../../docs/AUTH_CENTRAL.md#10-every-page-declares-its-form-destinations
[ac-11]: ../../../docs/AUTH_CENTRAL.md#11-every-client-and-grant-write-is-recorded
[ac-2]: ../../../docs/AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-2b]: ../../../docs/AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in
[ac-2c]: ../../../docs/AUTH_CENTRAL.md#2c-the-sign-in-pages-name-a-registered-app-only
[ac-2e]: ../../../docs/AUTH_CENTRAL.md#2e-account-and-denied-pages-link-to-the-app
[ac-3]: ../../../docs/AUTH_CENTRAL.md#3-the-back-channel-runs-over-a-service-binding
[ac-4]: ../../../docs/AUTH_CENTRAL.md#4-each-app-holds-a-child-session
[ac-5]: ../../../docs/AUTH_CENTRAL.md#5-step-up-and-sign-out-act-on-the-parent
[am-1]: ../../../docs/AUTH_MOUNTING.md#1-the-mount-in-order
[am-5]: ../../../docs/AUTH_MOUNTING.md#5-what-mounting-costs-you
[am-9a]: ../../../docs/AUTH_MOUNTING.md#9a-mounting-the-auth-host
[auth-cli-readme]: ../../tooling/auth/README.md#rotating-a-secret
[auth-readme]: ../README.md
[auth-views]: ../README.md#replacing-the-markup-of-a-shipped-page
[n-5h]: ../../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[relying-readme]: ../relying/README.md
