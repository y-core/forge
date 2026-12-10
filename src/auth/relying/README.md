---
title: Central auth app
description: "An app's half of central mode: the sign-in, callback, step-up and sign-out routes, the services that resolve its sessions over the `AUTH` binding, role guards and the deletion pull."
audience: consumer
---

# `@y-core/forge/auth/relying`

Your app signs its visitors in at the fleet's auth host rather than holding accounts itself, central mode in [`AUTH_CENTRAL.md`][ac-1] §1. This
subpath mounts the sign-in routes, resolves each request's session over the `AUTH` service binding so the embedded guards admit it, gates a route
on the grant's role, and pulls the auth host's account deletions for a cron.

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

- **`GET /auth/signin`** starts a sign-in: it sends the browser to `issuer` + `/authorize` with your `client_id`, the callback as `redirect_uri`
  and a PKCE challenge ([`AUTH_CENTRAL.md`][ac-2] §2).
- **`GET /auth/signin/popup`** starts the same sign-in for a popup, which [Signing in in a popup](#signing-in-in-a-popup) opens. Its
  callback answers a page that signals your opener rather than redirecting ([`AUTH_CENTRAL.md`][ac-2a] §2a).
- **`GET /auth/callback`** is where the auth host returns. A `state` or `iss` that does not match is refused with 400 before the code is spent
  ([`AUTH_CENTRAL.md`][ac-2] §2). On success your session holds the app's own token, which never leaves the app ([`AUTH_CENTRAL.md`][ac-4] §4),
  and the visitor lands on the `next` the sign-in started with. A code the auth host refuses answers 400, and an auth host that is down, hangs or
  refuses your client secret answers 503. A browser holds one sign-in in progress, so one started in a second tab replaces the first, whose
  callback is then refused with 400.
- **`GET /auth/step-up`** sends the browser to `/authorize` with `stepUpMaxAgeMs` as `max_age`, so the auth host demands a step-up on the parent
  session unless one already falls inside that window ([`AUTH_CENTRAL.md`][ac-5] §5). Keep it within the window of the guard that sends visitors
  there, or a step-up the guard calls stale comes straight back.
- **`POST /auth/signout`** deletes this app's child session over the binding, then clears your session and lands on `signedOutPath`. Every
  other app, and the auth host, stays signed in. With `signOut: { global: true }` it sends the browser on to the auth host's `/signout` with
  `client_id` and `post_logout_redirect_uri` set to this origin plus `signedOutPath`, which must be registered exactly. That sign-out ends the
  parent session and every app's child with it. It answers 503 and keeps the session when the auth host cannot revoke the child. Render the
  sign-out as a form posting a CSRF token minted for its path; the group refuses one without it, or from another origin, with 403.

**Register the routes with the `services` instance your guards read**, so a sign-out evicts the session from the cache the guards resolve
through. Every other option is [`AuthRelyingRouteOptions`](./types.ts)'s TSDoc; a value no request could be served with throws at registration.

## Signing in in a popup

Your page can stay in view, dimmed, while the visitor signs in on the auth host in a popup ([`AUTH_CENTRAL.md`][ac-2a] §2a). Hand-render the
scope root with the names `@y-core/forge/auth` exports, put a `<dialog>` in it (forge's `Dialog` works), and load the controller:

```ts nocheck
import { SIGNIN_POPUP, SIGNIN_POPUP_PATH_ATTR, SIGNIN_POPUP_SCOPE } from "@y-core/forge/auth";

const markup = `
<div data-scope="${SIGNIN_POPUP_SCOPE}" ${SIGNIN_POPUP_PATH_ATTR}="/auth/signin/popup?next=%2Fdash">
  <a data-ref="${SIGNIN_POPUP.trigger}" href="/auth/signin?next=%2Fdash">Sign in</a>
  <dialog data-ref="${SIGNIN_POPUP.dialog}" aria-labelledby="signin-title">
    <h2 id="signin-title">Finish signing in in the other window</h2>
    <button type="button" data-ref="${SIGNIN_POPUP.retry}">Open the sign-in window again</button>
    <form method="dialog"><button>Cancel</button></form>
  </dialog>
</div>`;
```

```ts nocheck
// your client entry
import "@y-core/forge/auth/client";
```

- **The trigger is a plain link to the full-page sign-in.** Without script, on a modified or middle click, and when the browser blocks the popup,
  it is followed as written. The path attribute names the popup route on your own origin; a value that is not a same-origin path mounts nothing.
- **The dialog dims the page and makes it inert while the popup runs.** Closing it in any way, by Cancel, Escape or a backdrop click, cancels:
  focus returns to the trigger. The optional retry button opens a fresh popup, which starts a new sign-in.
- **The scope root dispatches `SIGNIN_POPUP_OUTCOME_EVENT`**, `auth-signin-popup:outcome`, with `detail.outcome` set to `signed-in`,
  `canceled` or `blocked`. A `signed-in` event reloads the page unless you call `preventDefault()` on it, so an app that updates itself in place
  opts out with one line. A `blocked` event is followed by the full-page sign-in. A refused or failed sign-in sends no event: the popup shows the
  refusal, and the visitor cancels the dialog.
- **The popup's page needs your CSP nonce.** Its script carries the request's `getNonce` nonce. If your `script-src` drops the nonce, the script
  is blocked: the popup shows "You're signed in" with a link back, and the opener stays dimmed until the visitor cancels.
- **Where the browser refuses to close the popup**, it stays on that page, telling the visitor they may close it, with a link to `next`. The
  opener has already been signaled.
- **The popup's text is fixed English**, as the routes' other answers are.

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
  demands a step-up, but `requireFreshStepUp` does on a stale mark, so point `stepUpPath` at the step-up route. The session cookie is held to
  outlive `AUTH_SESSION_MAX_MS`, the longest a parent session can live.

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
- **Branch on the report's `status`**, and on `failedAt` for a failed run. A failure is logged by its stage and kind, never with a user id.
- **A cursor more than 90 days behind fails at `gap`.** The auth host keeps a tombstone for 90 days, so a cursor below the oldest one it still holds
  has missed deletions, and the run hands nothing over rather than skip them. The report carries `oldest`. Ask `checkAuthUserExists` about every
  user id your tables hold and remove the rows of each it answers `ok(false)`. Once every id has an answer, set `last_seq` in `auth_deletion_cursor`
  to `oldest - 1`; a failed check is an outage, not a deleted user, so retry it before you move the cursor ([`AUTH_CENTRAL.md`][ac-7] §7).
- **`maxPages`** bounds one run, and the next run continues from the cursor. Overlapping runs cannot rewind each other's cursor.

---

## See also

- [`docs/AUTH_CENTRAL.md`][ac-1] §1 — what central mode does, channel by channel
- [`docs/NAMESPACES.md`][n-5h] §5h — why `auth` and `auth/web` never import this subpath
- [`src/auth/issuer/README.md`][issuer-readme] — the auth host's half of central mode
- [`src/auth/README.md`][auth-readme] — embedded mode, the default

[ac-1]: ../../../docs/AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ac-2]: ../../../docs/AUTH_CENTRAL.md#2-the-front-channel-is-a-code-with-pkce
[ac-2a]: ../../../docs/AUTH_CENTRAL.md#2a-a-sign-in-may-run-in-a-popup
[ac-4]: ../../../docs/AUTH_CENTRAL.md#4-each-app-holds-a-child-session
[ac-5]: ../../../docs/AUTH_CENTRAL.md#5-step-up-and-sign-out-act-on-the-parent
[ac-6]: ../../../docs/AUTH_CENTRAL.md#6-an-app-resolves-live-and-fails-closed
[ac-7]: ../../../docs/AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[auth-readme]: ../README.md
[issuer-readme]: ../issuer/README.md
[n-5h]: ../../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
