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
import { createAuthClientStore, verifyClientSecret } from "@y-core/forge/auth/issuer";
```

---

## Getting started

The auth host composes two schemas: `@y-core/forge/auth/schema.sql`, which every auth deployment holds, and
`@y-core/forge/auth/issuer/schema.sql`, which adds the clients, the grants and the child sessions ([`AUTH_CENTRAL.md`][ac-1] §1). Each store
takes the same D1 client the base stores do:

```ts
import { createAuthClientGrantStore, createAuthClientStore } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const clients = createAuthClientStore(db);
const grants = createAuthClientGrantStore(db);
```

`createAuthClientSessionStore` takes an `AuthSessionStoreOptions`, and a child session is held to its parent's bounds only when that is the
same options the `AuthSessionStore` over the same rows was given. Every field is optional and takes its default when omitted, so `{}` type-checks
and holds a child to the default bounds whatever the parent's are. `createAuthBackChannelService` reads the options from the auth host's
`createAuthRequestServices` resolver, so a child session it serves never outlives the bounds its parent is held to
([`AUTH_CENTRAL.md`][ac-4] §4). A store built by hand is held to that only by passing the same options.

---

## Verifying a client

A client authenticates with its 256-bit secret, stored only as its SHA-256 in two slots, so a rotation keeps the old secret valid until every app
holds the new one. `generateClientSecret` mints one, `hashClientSecret` is the only form a slot stores, and `verifyClientSecret` names the slot a
presented secret matched. `createAuthorizeQuerySchema` reads an `/authorize` query, `matchClientRedirectUri` admits a redirect URI only when it
equals a registered one, and `verifyPkceProof` checks a verifier against the stored `S256` challenge ([`AUTH_CENTRAL.md`][ac-2] §2).

**`auth/web` imports nothing from this subpath, and neither does `auth`.** An embedded app never loads it ([`NAMESPACES.md`][n-5h] §5h).

---

## Mounting the front channel

An app sends the browser to the auth host's `/authorize` to sign in, and to its `/signout` to sign out of every app at once
([`AUTH_CENTRAL.md`][ac-2] §2, [§5][ac-5]). `defineAuthIssuerRoutes` builds the two, `createAuthIssuerGuards` is the contribution that guards
them, and `registerAuthIssuer` mounts them, through the same chain as the auth host's own pages ([`AUTH_MOUNTING.md`][am-1] §1):

```ts nocheck
import { createAuthClientGrantStore, createAuthClientStore, createAuthCodeStore } from "@y-core/forge/auth/issuer";
import { createAuthIssuerGuards, defineAuthIssuerRoutes, registerAuthIssuer } from "@y-core/forge/auth/issuer";

const issuerMap = defineAuthIssuerRoutes("/");

applyMiddlewareChain<Env>(app, {
  // session, csrf, rateLimits and trustCfHeaders: true, as the auth mount has them
  contributions: [
    createAuthGuards<Env>({ routes: { auth: authMap, account: accountMap }, auth, enrollment, origin, web: options }),
    createAuthIssuerGuards<Env>({ routes: issuerMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ISSUER_LIMITER" } }),
  ],
});

registerAuth(app, authMap, options);
registerAuthIssuer(app, issuerMap, {
  auth: options,
  stores: (c) => {
    const db = createD1Client(c.env.DB);
    return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db), codes: createAuthCodeStore(db) };
  },
});
```

**`/authorize` sits behind the auth host's own `requireAuth` and `requireEnrollment`**, so a visitor who is not signed in signs in first, and one
who owes an enrollment enrolls first, after a step-up if they hold another factor. Either way they return to the same request, query included,
before any code is issued.
It then answers in this order:

1. **A request no address in it is trusted for is refused on the auth host's own page**, with 400 and no redirect: one failing the query schema or
   repeating a parameter, one naming an unknown or disabled client, and one whose `redirect_uri` is not registered character for character. The
   page never echoes the address.
2. **A visitor whose account holds no grant for the client sees the access-denied page**, with 403 and a link to sign out and switch account.
3. **A `max_age` the session's last step-up is not inside sends the visitor to the verify page**, returning to the same `/authorize` without
   `max_age`, since the step-up just made satisfies it. A session that never stepped up is outside every `max_age`, and `max_age=0` always asks.
4. **Otherwise the visitor is sent to the `redirect_uri` with a fresh 256-bit `code`, the `state` and `iss`**, the auth host's own origin. The code
   is bound to the client, the `redirect_uri`, the PKCE challenge and the parent session's id, and is redeemable once within 60 seconds.

A store that cannot answer is a 503 at any step, and nobody is redirected.

**`/signout` is a confirm page and its form.** The submission deletes the parent session, and the schema's cascade deletes every app's child
session with it ([`AUTH_CENTRAL.md`][ac-5] §5). It then lands on `post_logout_redirect_uri` when `client_id` names an enabled client that
registered that address exactly, and on the auth host's sign-in page when the request named neither. Any other pairing is refused on the
auth host's own page and the session is kept. Sign-out carries no `requireAuth`, because an app may send a browser the auth host has already
signed out. It keeps `options.auth.signOut`, and does not send `Clear-Site-Data`.

**The per-IP limit is required, and both routes spend it.** `rateLimit` is keyed by the client IP unless it names a `key` of its own, so the
chain needs `trustCfHeaders: true` and throws at registration without it. The sign-out form is covered by the chain's CSRF policy and the
`origin` allowlist.

---

## Serving the back channel

Every call an app makes to the auth host is a Workers RPC call over its `AUTH` service binding ([`AUTH_CENTRAL.md`][ac-3] §3).
`createAuthBackChannelService` builds the back channel's calls as a plain service. forge imports no `cloudflare:workers`, so the Worker declares the
`WorkerEntrypoint` itself, and each method hands its input, `env` and `waitUntil` to the service. The class declares no `fetch`, so nothing
reaches it over HTTP, and the Worker keeps its public `fetch` for the pages. Pass as `services` the resolver `createAuthRequestServices` built
for the auth host's own pages: the back channel has no session bounds of its own, and holds every parent to that resolver's
([`AUTH_MOUNTING.md`][am-5] §5).

```ts nocheck
import { WorkerEntrypoint } from "cloudflare:workers";
import { createAuthBackChannelService } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const backChannel = createAuthBackChannelService<Env>({ db: (env) => createD1Client(env.DB), services: resolveServices });

export class AuthBackChannel extends WorkerEntrypoint<Env> {
  token(input: unknown) {
    return backChannel.token(input, this.#call());
  }
  resolve(input: unknown) {
    return backChannel.resolve(input, this.#call());
  }
  revoke(input: unknown) {
    return backChannel.revoke(input, this.#call());
  }
  deletions(input: unknown) {
    return backChannel.deletions(input, this.#call());
  }
  userExists(input: unknown) {
    return backChannel.userExists(input, this.#call());
  }
  #call() {
    return { env: this.env, waitUntil: (work: Promise<unknown>) => this.ctx.waitUntil(work) };
  }
}
```

An app binds it with `services = [{ binding = "AUTH", service = "auth-forge", entrypoint = "AuthBackChannel" }]` and calls
`env.AUTH.resolve({ clientId, clientSecret, tokenHash })`.

Every call carries the client's id and secret, checked against both secret slots before the rest of the input is read. An unknown, disabled or
wrong client is refused `invalid_client`. The input is typed as `unknown` and read through a schema, because the app may have been built against
another version.

| Call | Input besides `clientId` and `clientSecret` | Answer |
| --- | --- | --- |
| `token` | `code`, `codeVerifier`, `redirectUri`, `tokenHash` | the child session |
| `resolve` | `tokenHash` | the child session, or `null` |
| `revoke` | `tokenHash` | `{ revoked }` |
| `deletions` | `after`, and an optional `limit` | `{ deletions, cursor, more, oldest }` |
| `userExists` | `userId` | `{ exists }` |

`tokenHash` is the 32 bytes of the SHA-256 of the token the app minted, which never leaves the app ([`AUTH_CENTRAL.md`][ac-4] §4).
A child session answers `{ user: { id, email }, role, session, clientSession }`: the grant's role, the parent's lifetimes and step-up, and the
child's own row. The auth host's own `isAdmin` is not sent, because an app's administrator is a grant whose role is `admin`.

`token` spends the code before it checks anything, so a wrong verifier, redirect URI or client fails with `invalid_grant` and the code is gone.
The code is stored only as its SHA-256, so a read of D1 yields no code anyone could redeem. `deletions` pages forward from the last `seq` the
app read; `more` is `true` while a full page came back, `cursor` is where the next pull starts, and `oldest` is the lowest `seq` the feed still
holds, so an app whose cursor sits below `oldest - 1` knows the purge took tombstones it never read ([`AUTH_CENTRAL.md`][ac-7] §7).

Every call answers a result and never throws, because an exception crossing RPC loses its type. A refusal is `{ ok: false, error }` with one
stable code, the `AuthBackChannelErrorCode` type: `invalid_client`, `invalid_grant`, `invalid_request`, `server_error` for a throw the service
caught, and `unavailable` for a store failure. The service logs only store failures and caught throws, each by its kind alone, never a refusal
such as `invalid_client`. An app fails closed because its client reads every refusal, an unreadable result and a timeout as a 503
([`AUTH_CENTRAL.md`][ac-6] §6).

The inputs' schemas and the answers' types are defined once, in `src/auth/clients/`, and `@y-core/forge/auth/relying` builds its calls from the
same definition, so the two halves cannot drift. An app resolves its sessions through `createAuthRelyingServices`
([`src/auth/relying/README.md`][relying-readme]).

---

## Mounting the admin pages

An administrator of the auth host registers each app and decides who may use it. `defineAuthIssuerAdminRoutes` builds those pages,
`createAuthIssuerAdminGuards` is the contribution that guards them, and `registerAuthIssuerAdmin` mounts them, beside the auth host's own admin
map and through the same chain ([`AUTH_MOUNTING.md`][am-1] §1):

```ts nocheck
import { createAuthClientGrantStore, createAuthClientStore } from "@y-core/forge/auth/issuer";
import { createAuthIssuerAdminGuards, defineAuthIssuerAdminRoutes, registerAuthIssuerAdmin } from "@y-core/forge/auth/issuer";

const issuerAdminMap = defineAuthIssuerAdminRoutes("/admin");

applyMiddlewareChain<Env>(app, {
  contributions: [
    createAuthGuards<Env>({ routes: { auth: authMap, account: accountMap, admin: adminMap }, auth, enrollment, origin, web: options }),
    createAuthIssuerAdminGuards<Env>({ routes: issuerAdminMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ADMIN_LIMITER" } }),
  ],
});

registerAdmin(app, adminMap, options);
registerAuthIssuerAdmin(app, issuerAdminMap, {
  auth: options,
  stores: (c) => {
    const db = createD1Client(c.env.DB);
    return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db) };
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
| Register an app | `GET /admin/clients/new`, `POST /admin/clients` | takes a name, a slug and the address lists, and shows the client id and a fresh secret once |
| One app | `GET /admin/clients/:id` | edits the sign-in and sign-out return addresses, issues a new secret, retires the previous one, and disables or enables the app |
| Members | `GET /admin/clients/:id/members` | lists who holds a grant and in what role, and grants an account access by its email address |
| One account's access | `GET /admin/users/:id/grants` | lists every app against the account, and grants, changes the role of, or revokes each |

**A secret is shown on the response that made it and never again**, since only its SHA-256 is stored. A new secret moves the old one into the
previous slot, so the app keeps working until every deployment holds the new one. The previous secret is then retired on the app's page; until
it is, a new secret is refused with 409, so a secret a deployment still holds is never discarded. Revoking a grant signs that account out
of that app everywhere ([`AUTH_CENTRAL.md`][ac-4] §4).

**One set of registration rules holds here and in `forge auth client`**, defined once in `isClientSlug`, `checkClientName` and
`checkClientUris`, so neither path registers a client the other refuses. A slug is 1 to 64 lowercase letters, digits and hyphens, neither
starting nor ending with a hyphen. A name is 1 to 100 characters. Each address list holds at most 10 addresses, none repeated and each at most
2048 characters. A return address must be https, carry no fragment and no user name, and is matched character for character.

---

## See also

- [`docs/AUTH_CENTRAL.md`][ac-1] §1 — what central mode does, channel by channel
- [`src/auth/relying/README.md`][relying-readme] — the app's half of central mode
- [`src/auth/README.md`][auth-readme] — the identity domain both halves build on

[ac-1]: ../../../docs/AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-2]: ../../../docs/AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-3]: ../../../docs/AUTH_CENTRAL.md#3-the-back-channel-runs-over-a-service-binding
[ac-4]: ../../../docs/AUTH_CENTRAL.md#4-each-app-holds-a-child-session
[ac-5]: ../../../docs/AUTH_CENTRAL.md#5-step-up-and-sign-out-act-on-the-parent
[ac-6]: ../../../docs/AUTH_CENTRAL.md#6-an-app-resolves-live-and-fails-closed
[ac-7]: ../../../docs/AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[am-1]: ../../../docs/AUTH_MOUNTING.md#1-the-mount-in-order
[am-5]: ../../../docs/AUTH_MOUNTING.md#5-what-mounting-costs-you
[auth-readme]: ../README.md
[n-5h]: ../../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[relying-readme]: ../relying/README.md
