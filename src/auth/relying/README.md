---
title: Central auth app
description: "An app's half of central mode: the sign-in, callback, step-up and sign-out routes, the services that resolve its sessions over the `AUTH` binding, role guards and the deletion pull."
audience: consumer
---

# `@y-core/forge/auth/relying`

Your app signs its visitors in at the fleet's auth host rather than holding accounts itself, central mode in [`AUTH_CENTRAL.md`][ac-1] §1. A
sign-in starts with a PKCE pair: the app keeps the verifier and sends only its challenge to `/authorize`, then proves the code it gets back with
the verifier. This subpath mounts the routes that do that, resolves each request's session over the `AUTH` service binding so the embedded guards
admit it, gates a route on the grant's role, and pulls the auth host's account deletions for a cron.

```ts
import { createAuthRelyingServices, syncAuthDeletions, registerAuthRelying, requireClientRole } from "@y-core/forge/auth/relying";
```

---

## Getting started

A central-mode app composes only `@y-core/forge/auth/relying/schema.sql`, which holds the deletion cursor, and no other auth table
([`AUTH_CENTRAL.md`][ac-1] §1). Register the app as a client on the auth host with its callback, `https://<your origin>/auth/callback`, as a
redirect URI, and the page a sign-out lands on as a post-logout URI. Then mount the routes and guard your pages with the embedded guards, as below.

`registerAuthRelying` generates the PKCE pair itself. `generatePkceVerifier` and `derivePkceChallenge` stay exported for an app that drives
`/authorize` by hand; the challenge method is always `S256`, and the auth host refuses `plain` ([`AUTH_CENTRAL.md`][ac-2] §2).

**`auth/web` imports nothing from this subpath, and neither does `auth`.** An embedded app never loads it ([`NAMESPACES.md`][n-5h] §5h).

## Mounting the sign-in routes

`defineAuthRelyingRoutes` builds the routes under a base path, `registerAuthRelying` mounts them, and `createAuthRelyingGuards` is the
contribution that guards them. An app mounts them as the auth host mounts its front channel:

```ts nocheck
import { createAuthRelyingGuards, createAuthRelyingServices, defineAuthRelyingRoutes, registerAuthRelying } from "@y-core/forge/auth/relying";

const relying = {
  binding: (c) => c.env.AUTH,
  clientId: "01920000-0000-7000-8000-0000000000c1",
  clientSecret: (c) => c.env.AUTH_CLIENT_SECRET,
};
const services = createAuthRelyingServices<Env>(relying);
const authRoutes = defineAuthRelyingRoutes("/auth");

applyMiddlewareChain<Env>(app, {
  // …the session and the CSRF policy you already mount
  contributions: [
    createAuthRelyingGuards<Env>({ routes: authRoutes, origin: { allowedOrigins: ["https://notes.example.com"] }, rateLimit: { binding: "LIMITER" } }),
  ],
});
registerAuthRelying(app, authRoutes, { issuer: "https://auth.example.com", services });
```

- **`GET /auth/signin`** starts a sign-in. It keeps a fresh `state`, the PKCE verifier and the sanitized `next` in a `__Host-auth-signin`
  cookie (httpOnly, Secure, `SameSite=Lax`, 15 minutes), and sends the browser to `issuer` + `/authorize` with your `client_id`, the exact
  `redirect_uri` (this origin and the callback path), the `state` and the `S256` challenge. No `nonce` is sent, because no ID token carries one
  ([`AUTH_CENTRAL.md`][ac-8] §8).
- **`GET /auth/callback`** is where the auth host returns. It refuses with 400, before the code is spent, a `state` that is not the one this
  browser's cookie holds and an `iss` that is not `issuer` character for character ([`AUTH_CENTRAL.md`][ac-2] §2). It then mints the app's own
  32-byte session token, as embedded auth mints one, and redeems the code with its SHA-256 over the binding, so the token never leaves the app
  ([`AUTH_CENTRAL.md`][ac-4] §4). The token goes into your session, which your session middleware writes as `__Host-session` with the same
  attributes as in embedded mode, and the visitor lands on the `next` the sign-in started with, sanitized to a same-origin path. A code the auth
  host refuses answers 400, and an auth host that is down, hangs or refuses your client secret answers 503. A child this browser held before is
  revoked.
- **`GET /auth/step-up`** sends the browser to `/authorize` with `max_age` set to `stepUpMaxAgeMs` in whole seconds, so the auth host demands a
  step-up on the parent session unless one already falls inside that window ([`AUTH_CENTRAL.md`][ac-5] §5). It defaults to the 15-minute window
  `requireFreshStepUp` measures. Keep it within the window of the guard that sends visitors there, or a step-up the guard calls stale comes
  straight back; `0` demands a fresh ceremony every time.
- **`POST /auth/signout`** deletes this app's child session over the binding, then clears your session and lands on `signedOutPath`. Every
  other app, and the auth host, stays signed in. With `signOut: { global: true }` it sends the browser on to the auth host's `/signout` with
  `client_id` and `post_logout_redirect_uri` set to this origin plus `signedOutPath`, which must be registered exactly. That sign-out ends the
  parent session and every app's child with it. It answers 503 and keeps the session when the auth host cannot revoke the child. Render the
  sign-out as a form posting a CSRF token minted for its path; the group refuses one without it, or from another origin, with 403.

The routes reuse the `services` your guards read, the same `createAuthRelyingServices` instance: they call the auth host over its `client` and
evict a session they revoked from its cache, so they cannot call as another client or evict from another cache. Every other option is
[`AuthRelyingRouteOptions`](./types.ts)'s TSDoc; a value no request could be served with throws at registration.

The guards contribution limits every request to these routes per IP, puts the sign-out behind the origin check and CSRF, and holds the
session cookie to outlive `AUTH_SESSION_MAX_MS`.

## Guarding routes with the auth host's sessions

`createAuthRelyingServices` builds what `requireAuth` and `resolveAuth` read, so your guards are the embedded ones, unchanged
([`AUTH_CENTRAL.md`][ac-4] §4). Its session store sends the SHA-256 of the session cookie's token to `resolve` over the binding, with your
client's id and secret, and the auth host answers only while the parent session lives, your client is enabled and the user
holds a grant for it:

```ts nocheck
import { authGrantCtx } from "@y-core/forge/auth/relying";
import { requireAuth } from "@y-core/forge/auth/web";

// services: the instance the routes were registered with
app.use("/notes/*", requireAuth({ services, factors: services.factors, signinPath: authRoutes.signin.href(), stepUpPath: authRoutes.stepUp.href() }));
// In a handler: authCtx.get(c).isAdmin, and authGrantCtx.get(c).role
```

Passed to `createAuthRelyingServices`, which hands `binding`, `clientId` and `clientSecret` to the routes through `services`:

- **`binding`** is the service binding to the auth host's back-channel entrypoint, `AUTH` by convention, called over Workers RPC
  ([`src/auth/issuer/README.md`][issuer-readme]). Type it as `AuthBackChannelBinding`, the entrypoint's methods. A request that finds no binding
  throws, because that is a deployment defect.
- **`clientId`** is your client's UUID on the auth host, never its slug. **`clientSecret`** is read per request; declare it as a provided secret
  and set it with `forge cf secret set`, so it never sits in source or in `vars`.
- **`isAdmin` is `true` exactly when the grant's role is `admin`.** The auth host's own administrator flag never reaches an app. The role itself is
  on `authGrantCtx` for any other check you make.
- **`services.factors` owes nothing**, because every sign-in and step-up runs on the auth host; pass it as `factors`. `requireAuth` then never
  demands a step-up, but `requireFreshStepUp` does on a stale mark, so point `stepUpPath` at the step-up route. The session cookie is held to
  outlive `AUTH_SESSION_MAX_MS`, the longest a parent session can live.

**Each request resolves live by default.** A session the auth host revoked, or a grant it withdrew, is refused on the next request. `cacheMs` reuses
a resolved session for up to that many milliseconds, never past its expiry, at most `30_000`; a larger value throws at construction, because it is
how long a revocation may lag in your app ([`AUTH_CENTRAL.md`][ac-6] §6). A sign-out or re-sign-in evicts the session it revoked only in the isolate
that served it: another isolate may serve that session until its own entry lapses, so `cacheMs` stays the lag.

**When the auth host cannot answer, the guard answers 503.** A call that rejects, a call still unsettled after `timeoutMs`, any refusal code, or
an answer that does not parse is logged by its kind and code, never with the token or the address, and the request is neither signed out nor
admitted on a cached session past `cacheMs`. Only a `resolve` that answers `null` signs the visitor out. Every answer is read through a schema,
because the auth host may run a version your app was not built against.

**Every back-channel call is bounded by `timeoutMs`**: 5 seconds by default, from 100 milliseconds to 10 seconds. An RPC call takes no
`AbortSignal`, so the call is raced against the deadline. An auth host that hangs is treated as one that is down, so a request fails closed with
503 rather than holding the visitor's page.

## Requiring a role

`requireClientRole(roles)` admits a request whose grant carries one of `roles`, and refuses any other with 403. Mount it after `requireAuth`,
which resolves the grant; without it the guard throws. The refusal is the one `requireAdmin` gives, `{ guard: "admin", status: 403 }`, so an
`onRefuse` hook that renders one renders both:

```ts nocheck
import { requireClientRole } from "@y-core/forge/auth/relying";

app.use("/billing/*", requireClientRole(["admin", "billing"]));
```

Permissions finer than the role are your app's own; the auth host stores only the role ([`AUTH_CENTRAL.md`][ac-1] §1).

## Removing a deleted user's rows

Your tables keep a user's id as a plain `user_id` with no foreign key, so nothing in your database sees an account go
([`AUTH_CENTRAL.md`][ac-7] §7). `syncAuthDeletions` reads the auth host's deletion feed from your cursor in `auth_deletion_cursor`, hands each
page to `onDeletions`, and moves the cursor past a page only once `onDeletions` returned for it. Call it from a cron:

```ts nocheck
import { syncAuthDeletions } from "@y-core/forge/auth/relying";

export default {
  async scheduled(_event, env, ctx) {
    const report = await syncAuthDeletions({
      binding: env.AUTH,
      clientId: "01920000-0000-7000-8000-0000000000c1",
      clientSecret: env.AUTH_CLIENT_SECRET,
      db: createD1Client(env.DB),
      onDeletions: async (deletions) => removeNotesOf(deletions.map((deletion) => deletion.userId)),
    });
    if (report.status === "failed") console.error("deletion pull failed at", report.failedAt);
  },
};
```

- **A page is handed over at least once.** A throw from `onDeletions`, or a run that dies before the cursor is written, hands the same page over
  on the next run, so make the removal idempotent.
- **The report** says whether the run `caught-up`, stopped at `maxPages` with `more` to read, or `failed`, and at which stage: reading the
  cursor, reading the feed, a `gap`, `onDeletions`, or writing the cursor. It carries the cursor as the run left it and how many pages and
  deletions it handed over. A failure is logged by its stage and kind, never with a user id.
- **A cursor more than 90 days behind fails at `gap`.** The auth host keeps a tombstone for 90 days, so a cursor below the oldest one it still
  holds has missed deletions, and the run hands nothing over rather than skip them. The report carries `oldest`. Reconcile every user id your
  tables hold against the back channel's `userExists`, remove the rows of each that does not exist, then set `last_seq` in
  `auth_deletion_cursor` to `oldest - 1` ([`AUTH_CENTRAL.md`][ac-7] §7).
- **`maxPages`** bounds one run, 20 pages by default, from 1 to 1000; the next run continues from the cursor. The cursor never moves backwards,
  so two overlapping runs cannot rewind each other.

---

## See also

- [`docs/AUTH_CENTRAL.md`][ac-1] §1 — what central mode does, channel by channel
- [`src/auth/issuer/README.md`][issuer-readme] — the auth host's half of central mode
- [`src/auth/README.md`][auth-readme] — embedded mode, the default

[ac-1]: ../../../docs/AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-2]: ../../../docs/AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-4]: ../../../docs/AUTH_CENTRAL.md#4-each-app-holds-a-child-session
[ac-5]: ../../../docs/AUTH_CENTRAL.md#5-step-up-and-sign-out-act-on-the-parent
[ac-6]: ../../../docs/AUTH_CENTRAL.md#6-an-app-resolves-live-and-fails-closed
[ac-7]: ../../../docs/AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[ac-8]: ../../../docs/AUTH_CENTRAL.md#8-central-mode-signs-no-token
[auth-readme]: ../README.md
[issuer-readme]: ../issuer/README.md
[n-5h]: ../../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
