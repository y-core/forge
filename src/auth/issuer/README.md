---
title: Central auth host
description: "The auth host's half of central mode: the client, grant, invitation, code, child-session and deletion-feed stores, the front channel, the back channel and the admin pages."
audience: consumer
---

# `@y-core/forge/auth/issuer`

Use this subpath to run the one Worker that signs in every app of the fleet, the _auth host_ of central mode ([`AUTH_CENTRAL.md`][ac] §1).

```ts
import { createAuthClientStore, registerAuthIssuer } from "@y-core/forge/auth/issuer";
```

## Getting started

The auth host is an embedded mount ([`src/auth/web/README.md`][web-readme]) plus this subpath. List `deriveForgeSchemaSpecifier("auth")`
and `deriveForgeSchemaSpecifier("auth/issuer")` in your `schemas`, and purge the client events and expired invitations beside the auth ephemera:

```ts
import { purgeAuthEphemera } from "@y-core/forge/auth";
import { purgeAuthClientEvents, purgeAuthClientInvitations } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const db = createD1Client(env.DB);
await purgeAuthEphemera(db, Date.now());
await purgeAuthClientEvents(db, Date.now());
await purgeAuthClientInvitations(db, Date.now());
```

- **Register the shell with `theme: resolveThemeHint`** from `@y-core/forge/auth/web`, so each page paints in the app's theme
  ([`AUTH_CENTRAL.md`][ac] §2f). Where your `AuthWebOptions` name a `returnParam`, pass `createThemeHintResolver(webOptions)` instead.
- **Name the host with `AuthWebOptions.brand`**, `{ name, logo? }`, and hand `defineApproval` the same value.
- **Stamp every client, grant and invitation write with `{ at, adminId }`**, `adminId: null` where no administrator acted. An `adminId`
  that is no active administrator answers an `AuthStoreError` with code `forbidden` ([`AUTH_ADMIN.md`][aa] §2).
- **Give `createAuthClientSessionStore` the parent session store's `absoluteLifetimeMs` and `idleTimeoutMs`.**

## Mounting the front channel

An app sends the browser to the auth host's `/authorize` to sign in, and to its `/signout` to sign out everywhere ([`AUTH_CENTRAL.md`][ac] §2).
Mount both through the same chain as the auth host's own pages:

```ts nocheck
import { createAuthClientGrantStore, createAuthClientStore, createAuthCodeStore, createAuthIssuerGuards } from "@y-core/forge/auth/issuer";
import { createAuthIssuerJourney, defineAuthIssuerRoutes, registerAuthIssuer } from "@y-core/forge/auth/issuer";

const issuerMap = defineAuthIssuerRoutes("/");
const stores = (c: AppContext<Env>) => {
  const db = createD1Client(c.env.DB);
  return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db), codes: createAuthCodeStore(db) };
};
const options: AuthWebOptions<Env> = { ...webOptions, journey: createAuthIssuerJourney({ routes: issuerMap, stores }) };

applyMiddlewareChain<Env>(app, {
  // session, csrf, rateLimits, trustCfHeaders: true and `limit`, as the auth mount has them
  contributions: [
    createAuthGuards<Env>({ ...guardOptions, routes: { auth: authMap, account: accountMap }, web: options }),
    createAuthIssuerGuards<Env>({ routes: issuerMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ISSUER_LIMITER" } }),
  ],
});

registerAuth(app, authMap, options);
registerAuthIssuer(app, issuerMap, { auth: options, stores, publicOrigin: "https://auth.example.com" });
```

- **Set `publicOrigin` to the origin every app states as its `issuer`**, behind a proxy or custom route, or every app refuses the callback.
- **Pass `journey`** so the sign-in pages name the requesting app and the account pages link back to it ([`AUTH_CENTRAL.md`][ac] §2c).
- **Set `trustCfHeaders: true` on the chain**, since `rateLimit` is keyed by client IP unless it names a `key`. What the routes check is
  [`AUTH_CENTRAL.md`][ac] §2 and §5.

An app that asks for its denials gets them on its callback, and your access-denied page is not shown to its visitors
([`src/auth/relying/README.md`][relying-denied]).

## Serving the back channel

Build the service and the `WorkerEntrypoint` that serves it. Forge imports no `cloudflare:workers`, so you pass the base class:

```ts nocheck
import { WorkerEntrypoint } from "cloudflare:workers";
import { createAuthBackChannelEntrypoint, createAuthBackChannelService } from "@y-core/forge/auth/issuer";
import { createD1Client } from "@y-core/forge/storage/db";

const backChannel = createAuthBackChannelService<Env>({ db: (env) => createD1Client(env.DB), services: resolveServices });

export const AuthBackChannel = createAuthBackChannelEntrypoint(WorkerEntrypoint<Env>, backChannel);
```

- **Pass as `services` the resolver your own pages use**, so a child session never outlives its parent's bounds.
- **Keep the export name once an app binds to it.** Each app's binding names it as `entrypoint` ([`src/auth/relying/README.md`][relying-readme]).
- **Watch the logs for store failures and caught throws**, logged by kind alone. Refusals such as `invalid_client` are not logged.

## Mounting the admin pages

Register apps, grant access, invite people, and see the deployment's sessions and activity, from admin pages mounted beside the auth host's own
admin map:

```ts nocheck
import {
  createAuthClientEventStore,
  createAuthClientInvitationStore,
  createAuthIssuerAdminGuards,
  createAuthIssuerConsoleStore,
  createAuthUserTombstoneStore,
  defineAuthIssuerAdminRoutes,
  registerAuthIssuerAdmin,
} from "@y-core/forge/auth/issuer";

const issuerAdminMap = defineAuthIssuerAdminRoutes("/admin");

applyMiddlewareChain<Env>(app, {
  contributions: [
    createAuthGuards<Env>({ ...guardOptions, routes: { auth: authMap, account: accountMap, admin: adminMap }, web: options }),
    createAuthIssuerAdminGuards<Env>({ routes: issuerAdminMap, auth, enrollment, origin, web: options, rateLimit: { binding: "ADMIN_LIMITER" } }),
  ],
});

registerAdmin(app, adminMap, options);
registerAuthIssuerAdmin(app, issuerAdminMap, {
  auth: options,
  stores: (c) => {
    const db = createD1Client(c.env.DB);
    return {
      ...stores(c),
      invitations: createAuthClientInvitationStore(db),
      events: createAuthClientEventStore(db),
      tombstones: createAuthUserTombstoneStore(db),
      console: createAuthIssuerConsoleStore(db, resolveServices),
    };
  },
  icon,
});
```

- **Pass the console store the resolver your own pages use**, so it lists exactly the sessions they admit.
- **Your sprite needs the glyphs of `AuthIssuerAdminIcon`**, `chevron-down` among them, which the list of an app's roles draws.
- **List an app's roles on its page** once you know them, so a role mistyped in a grant is refused ([`AUTH_CENTRAL.md`][ac] §2b).

The pages carry the embedded `admin.users` guards. [`forge auth client`][auth-cli-rotate] does the same work from the command line, and both
check a registration with `isClientSlug`, `checkClientName`, `checkClientUris`, `checkClientRoles` and `isClientRole` from `@y-core/forge/auth`.

## Giving the admin pages one console

Put every admin page under one navigation bar, and show each account's apps, sessions, locks and activity:

```ts nocheck
import { createAuthIssuerConsole, createAuthIssuerConsoleStore } from "@y-core/forge/auth/issuer";

const options: AuthWebOptions<Env> = {
  ...webOptions,
  console: createAuthIssuerConsole({
    routes: issuerAdminMap,
    paths,
    store: (c) => createAuthIssuerConsoleStore(createD1Client(c.env.DB), resolveServices),
    icon,
  }),
};
```

- **Pass these options to every `register*` call**, the account pages included, whose home then links an administrator to the console.
- **Your sprite needs the bar's glyphs**, `NavGlyph`, and your stylesheet its classes ([`src/ui/chrome/README.md`][chrome]).

What the console shows and refuses is [`AUTH_ADMIN.md`][aa] §3.

## Replacing the markup of the issuer pages

`AuthIssuerOptions.views` and `AuthIssuerAdminOptions.views` take one override per page, as `AuthWebOptions.views` does
([`src/auth/web/README.md`][web-views]):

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

- **Supply markup only.** Forge keeps each page's status, title and headers. The props are `AuthIssuerViewProps` and `AuthIssuerAdminViewProps`.
- **Put each CSRF token into the form posting to its action**: `csrfToken`, `cancelToken`, `tokens`, `putToken` or `revokeToken`, with `csrfHeader`.
  `Form` from `@y-core/forge/ui/core` does it.

## See also

[`docs/AUTH_MOUNTING.md`][am] §9a covers mounting the auth host, and [`src/auth/relying/README.md`][relying-readme] the app's half.

[aa]: ../../../docs/AUTH_ADMIN.md
[ac]: ../../../docs/AUTH_CENTRAL.md
[am]: ../../../docs/AUTH_MOUNTING.md
[auth-cli-rotate]: ../../tooling/auth/README.md#rotating-a-secret
[chrome]: ../../ui/chrome/README.md
[relying-denied]: ../relying/README.md#answering-a-visitor-who-has-no-access
[relying-readme]: ../relying/README.md
[web-readme]: ../web/README.md
[web-views]: ../web/README.md#replacing-the-markup-of-a-shipped-page
