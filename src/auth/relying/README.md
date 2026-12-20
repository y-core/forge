---
title: Central auth app
description: "An app's half of central mode: the sign-in, sign-up, callback, step-up and sign-out routes, the services that resolve its sessions over the `AUTH` binding, role guards and the deletion pull."
audience: consumer
---

# `@y-core/forge/auth/relying`

Your app signs its visitors in at the fleet's auth host rather than holding accounts itself, central mode in [`AUTH_CENTRAL.md`][ac-1] §1. This
subpath mounts the sign-in routes, resolves each request's session over the `AUTH` service binding so the embedded guards admit it, gates a route
on the grant's role, and pulls the auth host's account deletions for a cron.

```ts
import { createAuthRelying } from "@y-core/forge/auth/relying";
```

---

## Getting started

A central-mode app composes only `@y-core/forge/auth/relying/schema.sql`, which holds the deletion cursor, and no other auth table
([`AUTH_CENTRAL.md`][ac-1] §1). Register the app as a client on the auth host with its callback, `https://<your origin>/auth/callback`, as a
redirect URI, and the page a sign-out lands on as a post-logout URI. Then mount central mode with `createAuthRelying`, as below.

`registerAuthRelying` generates the PKCE pair itself. For an app that drives `/authorize` by hand, `@y-core/forge/auth` exports
`generatePkceVerifier` and `derivePkceChallenge`; the challenge method is always `S256`, and the auth host refuses `plain`
([`AUTH_CENTRAL.md`][ac-2] §2).

## Mounting central mode with `createAuthRelying`

`createAuthRelying` builds everything an app mounts from one set of options: the guards' contribution, the sign-in routes, the guards for your
pages, the navbar state and the deletion cron. State `issuer` once; the kit hands the same value to the routes and to the guards, which list it in
every page's `form-action` ([`AUTH_CENTRAL.md`][ac-10] §10). The back channel is read off the Worker's `env`, so the same options serve a request
and a cron run:

```ts nocheck
import { createAuthRelying, defineAuthRelyingRoutes } from "@y-core/forge/auth/relying";

const authRoutes = defineAuthRelyingRoutes("/auth");

const relying = createAuthRelying<Env>({
  issuer: "https://auth.example.com",
  clientId: "01920000-0000-7000-8000-0000000000c1",
  binding: (env) => env.AUTH,
  clientSecret: (env) => env.AUTH_CLIENT_SECRET,
  routes: authRoutes,
  origin: { allowedOrigins: ["https://notes.example.com"] },
  rateLimit: { binding: "LIMITER" },
  nav: { signout: { label: "Sign out everywhere" } },
  deletions: {
    db: (env) => createD1Client(env.DB),
    onDeletions: (deletions, env) => removeNotesOf(env, deletions.map((deletion) => deletion.userId)),
  },
});

applyMiddlewareChain<Env>(app, {
  // …the session and the CSRF policy you already mount
  contributions: [relying.contribution],
});
app.use("*", relying.resolveSignedIn());
relying.register(app);
app.use("/notes/*", relying.requireSignedIn());
app.use("/billing/*", relying.requireSignedIn(), relying.requireRole(["admin", "billing"]));

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async scheduled(_event, env) {
    const report = await relying.scheduled(env);
    if (report.status === "failed") throw new Error(`deletion pull failed at ${report.failedAt}`);
  },
};
```

- **`contribution`** is `createAuthRelyingGuards`' contribution: pass it in `contributions`. It guards the sign-in routes and adds `issuer` to
  every page's `form-action`.
- **`register(app)`** mounts the routes [Mounting the parts by hand](#mounting-the-parts-by-hand) lists. Your pages link to them
  ([Linking to the sign-in](#linking-to-the-sign-in)).
- **`resolveSignedIn()`** is `resolveAuth` over the kit's services, so a public page shows a signed-in viewer. An anonymous visitor costs no call to
  the auth host, and a signed-in one a resolve per request, or none within `cacheMs`; `requireSignedIn()` behind it reuses that identity, with no
  second read. It admits no one, so `requireRole` still needs `requireSignedIn()`. When the auth host cannot answer for a signed-in visitor, it
  answers 503 ([`AUTH_CENTRAL.md`][ac-6] §6), through the `onRefuse` you pass it, else the chain's, so a public page can render the outage in its
  shell.
- **`requireSignedIn()`** is `requireAuth` over the kit's services, sending an anonymous request to the sign-in route and an owed step-up to the
  step-up route. Pass `{ medium: "json" }` for an API group, and `{ onRefuse }` to render its 503.
- **`requireRole(roles)`** is `requireClientRole`; mount it after `requireSignedIn()` ([Requiring a role](#requiring-a-role)).
- **`nav`** is `renderAuthNav` with the sign-out path set to the kit's route and an account link to `accountUrl` in the
  `AUTH_NAV_ACCOUNT_SLOT` slot, shown to a signed-in viewer only ([`src/auth/README.md`][auth-readme]). It shows the signed-in state only behind
  `resolveSignedIn()` or `requireSignedIn()`. `nav` takes the rest of `AuthNavOptions`.
- **`accountUrl`** is the auth host's account page, `issuer` plus `issuerPaths.account`, `/account` by default, with `?client=` naming this
  app's `clientId`, so an auth host that renders the return link offers the way back here ([`AUTH_CENTRAL.md`][ac-2e] §2e). Link to it
  directly; an app needs no account route of its own.
- **`scheduled(env)`** runs `syncAuthDeletions` for a cron, and recovers a gap through `reconcileGap` when you pass one
  ([Removing a deleted user's rows](#removing-a-deleted-users-rows)).

**The kit signs out globally by default.** Its sign-out sends the browser on to the auth host's `/signout`, which ends the parent session and
every app's child with it, because an app-only sign-out is undone by the next sign-in silently reusing the parent session
([`AUTH_CENTRAL.md`][ac-5] §5). Register `publicOrigin` plus `signedOutPath` as the client's post-logout URI. Pass
`signOut: { global: "back-channel" }` to end every app's session over the binding instead, leaving the visitor on your page, or
`signOut: { global: false }` to sign out of this app alone.

Every other option is [`AuthRelyingKitOptions`](./types.ts)'s TSDoc, each the same as on the part it is handed to. Anything the kit cannot
express stays reachable through the parts, which remain exported.

## Mounting the parts by hand

`defineAuthRelyingRoutes` builds the routes under a base path, `registerAuthRelying` mounts them, and `createAuthRelyingGuards` is the
contribution that guards them. `issuer` is stated once, to `createAuthRelyingServices`: the routes send a sign-in to it, and the guards list it in
every page's `form-action`, both read off the `services` you hand them. An app mounts them as the auth host mounts its front channel:

```ts nocheck
import { createAuthRelyingGuards, createAuthRelyingServices, defineAuthRelyingRoutes, registerAuthRelying } from "@y-core/forge/auth/relying";

const relying = {
  issuer: "https://auth.example.com",
  binding: (c) => c.env.AUTH,
  clientId: "01920000-0000-7000-8000-0000000000c1",
  clientSecret: (c) => c.env.AUTH_CLIENT_SECRET,
};
const services = createAuthRelyingServices<Env>(relying);
const authRoutes = defineAuthRelyingRoutes("/auth");

applyMiddlewareChain<Env>(app, {
  // …the session and the CSRF policy you already mount
  contributions: [
    createAuthRelyingGuards<Env>({
      routes: authRoutes,
      services,
      origin: { allowedOrigins: ["https://notes.example.com"] },
      rateLimit: { binding: "LIMITER" },
    }),
  ],
});
registerAuthRelying(app, authRoutes, { services });
```

- **`GET /auth/signin`** starts a sign-in: it sends the browser to `issuer` + `/authorize` with your `client_id`, the callback as `redirect_uri`
  and a PKCE challenge ([`AUTH_CENTRAL.md`][ac-2] §2).
- **`GET /auth/signup`** starts the same sign-in with `prompt=create`, so the auth host shows a visitor who is
  not signed in there its sign-up page rather than its sign-in page, and the new account lands back on the callback
  ([`AUTH_CENTRAL.md`][ac-2] §2). A visitor already signed in at the auth host is signed in to the app as by `/auth/signin`.
- **`GET /auth/callback`** is where the auth host returns. A `state` or `iss` that does not match is refused with 400 before the code is spent
  ([`AUTH_CENTRAL.md`][ac-2] §2). On success your session holds the app's own token, which never leaves the app ([`AUTH_CENTRAL.md`][ac-4] §4),
  and the visitor lands on the `next` the sign-in started with. A code the auth host refuses answers 400, and an auth host that is down, hangs or
  refuses your client secret answers 503, each through `onFailure` when you pass one ([`AUTH_CENTRAL.md`][ac-2d] §2d). A browser holds a
  bounded list of sign-ins in progress, so sign-ins started in several tabs each finish; one started past the bound drops the oldest, whose
  callback is then refused with 400 ([`AUTH_CENTRAL.md`][ac-2a] §2a).
- **`GET /auth/step-up`** sends the browser to `/authorize` with `stepUpMaxAgeMs` as `max_age`, so the auth host demands a step-up on the parent
  session unless one already falls inside that window ([`AUTH_CENTRAL.md`][ac-5] §5). Keep it within the window of the guard that sends visitors
  there, or a step-up the guard calls stale comes straight back.
- **`POST /auth/signout`** deletes this app's child session over the binding, then clears your session and lands on `signedOutPath`. Every
  other app, and the auth host, stays signed in. With `signOut: { global: true }` it sends the browser on to the auth host's `/signout` with
  `client_id` and `post_logout_redirect_uri` set to `publicOrigin` plus `signedOutPath`, which must be registered exactly. That sign-out ends the
  parent session and every app's child with it. Each of your pages lists the auth host in its `form-action`, so the form reaches the auth
  host in every engine ([`AUTH_CENTRAL.md`][ac-10] §10). With `signOut: { global: "back-channel" }` it revokes the parent session over the
  binding instead, every app's child with it, and answers in place: a 204 with `HX-Refresh: true` to an htmx request, and otherwise a 303 to the
  page the form was on, read off a same-origin `Referer`, else to `signedOutPath`. A parent revoke that answers `revoked: false` clears your
  session, and one that fails keeps it; either then sends the browser on to the auth host's `/signout`, whose confirm ends the parent and every
  child. An app-only or front-channel sign-out answers 503 and keeps the session when the auth host cannot revoke.
  Render the sign-out as a form posting a CSRF token minted for its path; the group refuses a body that is not form-encoded with 415, and one
  without the token, or from another origin, with 403.

**Register the routes with the `services` instance your guards read**, so a sign-out evicts the session from the cache the guards resolve
through. Every other option is [`AuthRelyingRouteOptions`](./types.ts)'s TSDoc; a value no request could be served with throws at registration.

**Pass `publicOrigin` when the Worker can see another origin than your visitors use**, behind a proxy or a custom route. Every redirect URI the
routes send the auth host is built on it: the callback for a sign-in, a sign-up, a step-up and the code's redemption, and a global
sign-out's post-logout URI ([`AUTH_CENTRAL.md`][ac-2] §2). It is a string or `(c) => string`, and must be an https origin with no path; without
it the request's own origin is used.

**Pass `onFailure` to render a failed callback in your own page.** It receives an `AuthRelyingFailure`, whose `reason` is an
`AuthRelyingFailureReason` and whose `status` is `400` or `503`; return `undefined` to keep forge's own failure page, which links to the
sign-in route, carrying the failed sign-in's `next` once the callback matched it. forge keeps your body and headers, replaces the status with
its own and sets `cache-control: no-store`. Log or branch on the reason, but never show it to the visitor
([`AUTH_CENTRAL.md`][ac-2d] §2d):

```ts nocheck
registerAuthRelying(app, authRoutes, {
  services,
  publicOrigin: (c) => siteConfig.get(c.env).origin,
  onFailure: (c, failure) => renderPage(c, <SigninFailed retryHref={authRoutes.signin.href()} />, failure.status),
});
```

## Linking to the sign-in

Every sign-in, sign-up and step-up is a full-page redirect to the auth host and back ([`AUTH_CENTRAL.md`][ac-2a] §2a). Start one with a plain
link to the route, carrying the page to return to under `returnParam` (`next` by default). Put the `auth-theme-link` scope on the link, and
load `@y-core/forge/auth/client`, to take the page's theme along ([`AUTH_CENTRAL.md`][ac-2f] §2f):

```ts nocheck
import { AUTH_THEME_LINK_SCOPE } from "@y-core/forge/auth";

const back = encodeURIComponent("/dash");
const markup = `
<a href="${authRoutes.signin.href()}?next=${back}" data-scope="${AUTH_THEME_LINK_SCOPE}">Sign in</a>
<a href="${authRoutes.signup.href()}?next=${back}" data-scope="${AUTH_THEME_LINK_SCOPE}">Create an account</a>`;
```

```ts nocheck
// your client entry
import "@y-core/forge/auth/client";
```

- **The pages render in your app's shell.** forge's failure page renders in the shell `createApp({ shell })` registers, as the slot
  `{ mount: "auth", page: "signinFailure" }`, so your stylesheet and theme paint it. The page is an `AuthLayout`, which brings its own
  `<main>`: a shell that wraps content in a `<main>` of its own leaves it out for the `auth` mount. Its text is fixed English, as the routes'
  other answers are.
- **A step-up may start from a page you render for the refusal.** `requireFreshStepUp` redirects a stale mutation to `/auth/step-up`; pass it
  `onRefuse` and it hands that hook the refusal `{ guard: "step-up", status: 403, reason: "stale", returnTo }` first, `returnTo` being the
  same-origin path the step-up would return to, or `null` for a plain form's post. Answer a page linking the step-up route with
  `returnTo ?? "/"` as its return-to, or `undefined` to redirect. Only the guard's own hook is asked, so a chain hook that answers every
  refusal never replaces the redirect:

```ts nocheck
requireFreshStepUp<Env>({
  stepUpPath: authRoutes.stepUp.href(),
  onRefuse: (c, refusal) =>
    refusal.guard === "step-up"
      ? renderStepUpPage(c, `${authRoutes.stepUp.href()}?next=${encodeURIComponent(refusal.returnTo ?? "/")}`)
      : undefined,
});
```

## Guarding routes with the auth host's sessions

`createAuthRelyingServices` builds what `requireAuth` and `resolveAuth` read, so your guards are the embedded ones, unchanged
([`AUTH_CENTRAL.md`][ac-4] §4). A session resolves only while its parent session lives, your client is enabled and the user holds a grant for
it:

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
  demands a step-up, but `requireFreshStepUp` does on a stale mark, so point `stepUpPath` at the step-up route. If you set the kit's
  `returnParam`, pass the same value to `requireFreshStepUp`, or an htmx action's return-to is written under `next` and lost. The session cookie
  is held to outlive `AUTH_SESSION_MAX_MS`, the longest a parent session can live.

**Each request resolves live by default.** A session the auth host revoked, or a grant it withdrew, is refused on the next request. `cacheMs` reuses
a resolved session for up to that many milliseconds, never past its expiry, at most `30_000`; a larger value throws at construction, because it is
how long a revocation may lag in your app ([`AUTH_CENTRAL.md`][ac-6] §6). A sign-out or re-sign-in evicts the session it revoked only in the isolate
that served it: another isolate may serve that session until its own entry lapses, so `cacheMs` stays the lag.

**When the auth host cannot answer, the guard answers 503.** A call that rejects, a call still unsettled after `timeoutMs`, any refusal code, or
an answer that does not parse is logged by its kind and code, never with the token or the address, and the request is neither signed out nor
admitted on a cached session past `cacheMs`. Only a `resolve` that answers `null` signs the visitor out.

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
([`AUTH_CENTRAL.md`][ac-7] §7). The kit's `scheduled(env)` runs `syncAuthDeletions`, which reads the auth host's deletion feed from your cursor
in `auth_deletion_cursor`, hands each page to `deletions.onDeletions`, and moves the cursor past a page only once `onDeletions` returned for it.
Call it from a cron, and pass `reconcileGap` to recover a gap in the same run:

```ts nocheck
deletions: {
  db: (env) => createD1Client(env.DB),
  onDeletions: (deletions, env) => removeNotesOf(env, deletions.map((deletion) => deletion.userId)),
  reconcileGap: async ({ env, userExists }) => {
    for (const userId of await listNoteOwners(env)) {
      const exists = await userExists(userId);
      if (!exists.ok) return false;
      if (!exists.data) await removeNotesOf(env, [userId]);
    }
    return true;
  },
},
```

**The kit marks a gap reconciled only when all of these hold**, and otherwise answers the gap report unchanged:

- the run failed at `gap` and its report carries `oldest`;
- you passed `reconcileGap`, and it resolved exactly `true` — any other value leaves the cursor where it was, and a throw propagates out of
  `scheduled`;
- `markAuthDeletionGapReconciled(db, oldest)` then answered `ok`, whether it moved the cursor to `oldest - 1` or found it there already.

It then runs `syncAuthDeletions` once more and answers that report; it never loops. Answer `true` only once every user id your tables hold has
an answer: a failed `userExists` is an outage, not a deleted user ([`AUTH_CENTRAL.md`][ac-7] §7).

An app that pulls the feed without the kit calls `syncAuthDeletions` itself:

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
- **Branch on the report's `status`**, and on `failedAt` for a failed run. A failure is logged by its stage and kind, never with a user id.
- **A cursor more than 90 days behind fails at `gap`.** The auth host keeps a tombstone for 90 days, so a cursor below the oldest one it still holds
  has missed deletions, and the run hands nothing over rather than skip them. The report carries `oldest`. Ask `checkAuthUserExists` about every
  user id your tables hold and remove the rows of each it answers `ok(false)`. Once every id has an answer, call
  `markAuthDeletionGapReconciled(db, oldest)`, which moves the cursor to `oldest - 1` and never backwards, answering `ok(true)` when it
  moved. It runs no reconcile itself. A failed check is an outage, not a deleted user, so retry it before you move the cursor
  ([`AUTH_CENTRAL.md`][ac-7] §7).
- **`maxPages`** bounds one run, and the next run continues from the cursor. Overlapping runs cannot rewind each other's cursor.

---

## See also

- [`docs/AUTH_CENTRAL.md`][ac-1] §1 — what central mode does, channel by channel
- [`docs/NAMESPACES.md`][n-5h] §5h — why `auth` and `auth/web` never import this subpath
- [`src/auth/issuer/README.md`][issuer-readme] — the auth host's half of central mode
- [`src/auth/README.md`][auth-readme] — embedded mode, the default
- [`src/testing/README.md`][testing-back-channel] — a fake back channel for a seam test of central mode

[ac-1]: ../../../docs/AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-10]: ../../../docs/AUTH_CENTRAL.md#10-every-page-declares-its-form-destinations
[ac-2]: ../../../docs/AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-2a]: ../../../docs/AUTH_CENTRAL.md#2a-a-sign-in-is-a-full-page-redirect
[ac-2d]: ../../../docs/AUTH_CENTRAL.md#2d-a-failed-callback-answers-through-the-apps-renderer
[ac-2e]: ../../../docs/AUTH_CENTRAL.md#2e-account-and-denied-pages-link-to-the-app
[ac-2f]: ../../../docs/AUTH_CENTRAL.md#2f-the-auth-host-paints-in-the-apps-theme
[ac-4]: ../../../docs/AUTH_CENTRAL.md#4-each-app-holds-a-child-session
[ac-5]: ../../../docs/AUTH_CENTRAL.md#5-step-up-and-sign-out-act-on-the-parent
[ac-6]: ../../../docs/AUTH_CENTRAL.md#6-an-app-resolves-live-and-fails-closed
[ac-7]: ../../../docs/AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[auth-readme]: ../README.md
[issuer-readme]: ../issuer/README.md
[n-5h]: ../../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[testing-back-channel]: ../../testing/README.md#standing-in-for-the-auth-hosts-back-channel
