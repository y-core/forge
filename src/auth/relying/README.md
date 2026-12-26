---
title: Central auth app
description: "An app's half of central mode: the sign-in, sign-up, callback, step-up and sign-out routes, the services that resolve its sessions over the `AUTH` binding, role guards and the deletion pull."
audience: consumer
---

# `@y-core/forge/auth/relying`

Use this subpath when your app signs its visitors in at the fleet's auth host rather than holding accounts itself, central mode in
[`AUTH_CENTRAL.md`][ac] §1.

```ts
import { createAuthRelying } from "@y-core/forge/auth/relying";
```

## Getting started

1. **Compose only `deriveForgeSchemaSpecifier("auth/relying")`** beside your own schema. Keep a user's id as a plain `user_id`: `forge db lint`
   refuses a foreign key to any `auth_` table as `auth-key-without-auth-schema`.
2. **Bind the auth host's entrypoint as `AUTH`**, typed as `AuthBackChannelBinding` in your `Env` ([`src/tooling/cf/README.md`][cf-entrypoint]):

   ```jsonc
   { "services": [{ "binding": "AUTH", "service": "auth-forge", "entrypoint": "AuthBackChannel" }] }
   ```

3. **Declare `AUTH_CLIENT_SECRET` as a provided secret**, and register the app with [`forge auth client add`][auth-cli]. Its redirect URI is
   `https://<your origin>/auth/callback`.
4. **Mount central mode with `createAuthRelying`**, as the next section shows.

## Mounting central mode with `createAuthRelying`

`createAuthRelying` builds everything an app mounts from one set of options, read off the Worker's `env` for a request and a cron alike:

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
  nav: { signout: { label: "Sign out everywhere" }, account: { newTab: true } },
  deletions: { db: (env) => createD1Client(env.DB), onDeletions: (deletions, env) => removeNotesOf(env, deletions.map((d) => d.userId)) },
});

applyMiddlewareChain<Env>(app, { ...chainOptions, contributions: [relying.contribution] });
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

- **`resolveSignedIn()`** shows a signed-in viewer on a public page and admits everyone. Pass `onRefuse` to render its 503 in your shell.
- **`requireSignedIn()`** sends an anonymous visitor to sign in. Pass `{ medium: "json" }` for an API.
- **`nav`** is `renderAuthNav` with the sign-out route and the auth host's account page set. `account: { newTab: true }` opens it in a new tab.
- **Link to `accountUrl`**, the auth host's account page carrying `?client=`. You need no account route.
- **Register `publicOrigin` plus `signedOutPath` as the post-logout URI.** The kit signs out everywhere by default ([`AUTH_CENTRAL.md`][ac] §5).
  `signOut: { global: "back-channel" }` stays on your page, and `signOut: { global: false }` signs out of this app alone.

Every other option is in [`AuthRelyingKitOptions`](./types.ts)'s TSDoc.

## Mounting the parts by hand

Where the kit cannot express your mount, compose its parts. Register the routes with the `services` your guards read:

```ts nocheck
import { createAuthRelyingGuards, createAuthRelyingServices, defineAuthRelyingRoutes, registerAuthRelying } from "@y-core/forge/auth/relying";

const services = createAuthRelyingServices<Env>({ issuer, clientId, binding: (c) => c.env.AUTH, clientSecret: (c) => c.env.AUTH_CLIENT_SECRET });
const authRoutes = defineAuthRelyingRoutes("/auth");
const guards = createAuthRelyingGuards<Env>({ routes: authRoutes, services, origin, rateLimit: { binding: "LIMITER" } });
applyMiddlewareChain<Env>(app, { ...chainOptions, contributions: [guards] });
registerAuthRelying(app, authRoutes, {
  services,
  publicOrigin: (c) => siteConfig.get(c.env).origin,
  onFailure: (c, failure) => renderPage(c, <SigninFailed retryHref={authRoutes.signin.href()} />, failure.status),
});
```

What each route sends and checks is [`AUTH_CENTRAL.md`][ac] §2.

- **Pass `publicOrigin` when the Worker sees another origin than your visitors use**: an https origin with no path, or `(c) => string`.
- **Branch on `failure.reason` in `onFailure`, but never show it** ([`AUTH_CENTRAL.md`][ac] §2d). Return `undefined` for forge's page, which
  renders in your shell as `{ mount: "auth", page: "signinFailure" }` and brings its own `<main>`.
- **Keep `stepUpMaxAgeMs` within your step-up guard's window**, or a step-up comes straight back.
- **Render the sign-out as a form** posting a CSRF token minted for its path.
- **Drive `/authorize` without the routes** with `generatePkceVerifier` and `derivePkceChallenge` from `@y-core/forge/auth`.

## Answering a visitor who has no access

The auth host shows its own access-denied page to a visitor it holds no grant for. Set `returnDenials: true` to answer in your app instead:

```ts nocheck
const switchAccount = new URL("https://auth.example.com/signout");
switchAccount.searchParams.set("client_id", clientId);
switchAccount.searchParams.set("post_logout_redirect_uri", "https://notes.example.com/");

createAuthRelying<Env>({
  ...relyingOptions,
  returnDenials: true,
  onFailure: (c, failure) =>
    failure.reason === "access-denied" ? renderPage(c, <NoAccess switchAccountHref={switchAccount.href} />, failure.status) : undefined,
});
```

- **Offer the link yourself.** The auth host's page lets the visitor switch account, and forge's failure page on your app does not. A plain
  "Sign in again" comes straight back, because the auth host still holds the session.
- **Send only a post-logout URI you registered**, or the auth host refuses the link.

## Linking to the sign-in

Link to the route with the page to return to under `returnParam`, `next` by default. The `auth-theme-link` scope, with
`@y-core/forge/auth/client` loaded, carries the page's theme along ([`AUTH_CENTRAL.md`][ac] §2f):

```ts nocheck
import { AUTH_THEME_LINK_SCOPE } from "@y-core/forge/auth";

const signin = `<a href="${authRoutes.signin.href()}?next=%2Fdash" data-scope="${AUTH_THEME_LINK_SCOPE}">Sign in</a>`;
```

To render a page of your own before a step-up, answer the `step-up` refusal in `requireFreshStepUp`'s `onRefuse`. Return `undefined` to redirect:

```ts nocheck
requireFreshStepUp<Env>({
  stepUpPath: authRoutes.stepUp.href(),
  onRefuse: (c, refusal) => (refusal.guard === "step-up" ? renderStepUpPage(c, refusal.returnTo ?? "/") : undefined),
});
```

## Guarding routes with the auth host's sessions

`createAuthRelyingServices` builds what `requireAuth` and `resolveAuth` read, so your guards are the embedded ones ([`AUTH_CENTRAL.md`][ac] §4):

```ts nocheck
import { authGrantCtx } from "@y-core/forge/auth/relying";
import { requireAuth } from "@y-core/forge/auth/web";

app.use("/notes/*", requireAuth({ services, factors: services.factors, signinPath: authRoutes.signin.href(), stepUpPath: authRoutes.stepUp.href() }));
// In a handler: authCtx.get(c).isAdmin, and authGrantCtx.get(c).role
```

- **`clientId` is your client's UUID, never its slug.**
- **`isAdmin` is `true` exactly when the grant's role is `admin`.** Read the role from `authGrantCtx`.
- **Pass the kit's `returnParam` to `requireFreshStepUp` too**, if you set one.
- **Set `cacheMs` to reuse a resolved session.** A revocation may lag that long ([`AUTH_CENTRAL.md`][ac] §6).

## Requiring a role

Mount `requireClientRole(roles)` after `requireAuth`. Its refusal is `requireAdmin`'s, so one `onRefuse` renders both:

```ts nocheck
import { requireClientRole } from "@y-core/forge/auth/relying";

app.use("/billing/*", requireClientRole(["admin", "billing"]));
```

## Removing a deleted user's rows

Pull the auth host's deletion feed from a cron, since nothing in your database sees an account go ([`AUTH_CENTRAL.md`][ac] §7). The kit's
`scheduled(env)` does it. Pass `reconcileGap` to recover a cursor that a purge or a restore
of the auth host's database left without a matching feed:

```ts nocheck
reconcileGap: async ({ env, userExists }) => {
  for (const userId of await listNoteOwners(env)) {
    const exists = await userExists(userId);
    if (!exists.ok) return false; // an outage, not a deleted user
    if (!exists.data) await removeNotesOf(env, [userId]);
  }
  return true;
},
```

Without the kit, call `syncAuthDeletions` with `binding`, `clientId`, `clientSecret`, `db` and `onDeletions`, and recover a `gap` with
`checkAuthUserExists` and `markAuthDeletionGapReconciled(db, oldest)`.

- **Make the removal idempotent.** A page is handed over at least once, and again after a restore.
- **Branch on the report's `status`**, and on `failedAt` for a failed run.
- **Set `maxPages`** to bound one run; the next continues from the cursor.

## See also

[`docs/AUTH_MOUNTING.md`][am] §9b covers mounting a central-mode app, and [`src/testing/README.md`][testing-back-channel] a fake back channel.

[ac]: ../../../docs/AUTH_CENTRAL.md
[am]: ../../../docs/AUTH_MOUNTING.md
[auth-cli]: ../../tooling/auth/README.md
[cf-entrypoint]: ../../tooling/cf/README.md#binding-another-workers-entrypoint
[testing-back-channel]: ../../testing/README.md#standing-in-for-the-auth-hosts-back-channel
