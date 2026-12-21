---
title: Auth Central
description: "Central mode: one auth host signs every app in — the two channels, child sessions, step-up and sign-out, failing closed, deletions, the RP ID and form-action hops."
audience: consumer
---

# Auth central mode

> Owns what central mode does once mounted: how one Worker, the auth host, signs every app in, the code-with-PKCE front channel and the public
> origin its URIs are built on (§2), the full-page sign-in and the sign-ins a browser holds pending (§2a), who may sign in to each app (§2b), which
> app the sign-in pages name (§2c), how a failed callback answers (§2d), which app the account and denied pages link back to (§2e), how the auth
> host takes the app's theme (§2f), the service-binding back channel (§3), the child session each app holds (§4), step-up and sign-out (§5), how an
> app fails closed (§6), the deletion feed (§7), why no token is signed (§8), the passkey RP ID (§9), how each page declares its form destinations
> in `form-action` (§10), and the client events every client and grant write records (§11).
>
> Reader: a developer who runs an auth host or an app in central mode and needs to know what each flow does across the two, or who reviews a
> change to one.
>
> Defers to: [`AUTH_FLOWS.md`][af] for every flow the auth host runs and the limits this release carries;
> [`AUTH_MOUNTING.md`][am-9] §9 for the two mounts; [`NAMESPACES.md`][n-5h] §5h for the `auth/issuer` / `auth/relying` split and the one-way edge.

---

## 0. Quick Reference

- §1 Central mode authenticates every app from one Worker: opt-in, the terms, the two subpaths, `createAuthRelying` as an app's default mount,
  and each mode's schema
- §2 The front channel is a code with PKCE: `S256` only, `prompt=create` for sign-up, an exact `redirect_uri` built on the app's
  `publicOrigin`, `state` and `iss` checked, `iss` from the auth host's `publicOrigin`, a 60-second code
- §2a A sign-in is a full-page redirect: why not a frame or a popup, linking the kit's routes with a return-to, the one-hour pending sign-in,
  up to three held side by side, and the races they decide
- §2b A client admits invitees or anyone signed in: `invite` by default, an `open` client's default role, the auto-grant on a miss that
  re-reads the policy at write time, and why removing a grant on an open client does not keep the account out
- §2c The sign-in pages name a registered app only: `createAuthIssuerJourney`, an exact `redirect_uri` on the auth host's own `/authorize`,
  nothing echoed otherwise, one read per rendered page, and the origin it adds to `form-action`
- §2d A failed callback answers through the app's renderer: `onFailure`, each reason and its status, forge's status and `no-store`, the
  reason kept out of the response, and the "Sign in again" link's return-to
- §2e Account and denied pages link to the app: `?client=`, the first registered redirect URI's origin, enabled clients only, nothing
  echoed, the https and scheme checks, one read on a `GET` with one well-formed `client`, and the kit's `accountUrl`
- §2f The auth host paints in the app's theme: `theme=` read at the click, forwarded onto `/authorize` and out of the state cookie, the
  hint's precedence, `__Host-theme`, and the shell's server-rendered `theme`
- §2g A recovery code still reaches the app: the repair page carrying the return-to, and its "Continue to {name}" button
- §3 The back channel runs over a service binding: Workers RPC to an entrypoint with no `fetch`, a two-slot client secret, results not throws,
  and the revoke's two scopes
- §4 Each app holds a child session: the app's own token, client-scoped resolve, every lifetime on the parent, no client on security events
- §5 Step-up and sign-out act on the parent: the app's `max_age` window, the step-up refusal an app answers in place, an app's sign-out, the
  global sign-out as the kit's default, the back-channel sign-out that answers in place, and grant revocation
- §6 An app resolves live and fails closed: the `cacheMs` bound, the 503, and a public page showing who is signed in
- §7 Deletions are pulled from a tombstone feed: the soft `user_id`, the trigger, the app's cursor, the 90-day window and its gap,
  `markAuthDeletionGapReconciled`, the kit's `reconcileGap` and when it marks a gap, and a deleted account's cached session
- §8 Central mode signs no token: no public OIDC, no ID token, JWKS, signing key or audience, and what reopening it takes
- §9 Passkeys are bound to the auth host's name: why the RP ID is the host, and why it never changes
- §10 Every page declares its form destinations: the rule, each chain and the page that declares it, why route-only widening fails, and
  htmx
- §11 Every client and grant write is recorded: the table and its actions, the stamp's administrator, one batch per change and none
  for an idempotent write, the History block, `purgeAuthClientEvents`, and a deleted account's grants

---

## 1. Central mode authenticates every app from one Worker

**Central mode is opt-in, and embedded mode stays the default.** In embedded mode each app mounts auth itself and holds its own accounts. In
central mode one Worker, the _auth host_, holds the accounts and runs every flow of [`AUTH_FLOWS.md`][af]. Each _app_ sends its
visitors there to sign in. An app registered with the auth host is a _client_, named by its `client_id`.

**The auth host decides who is signed in and which apps they may use, and each app decides what they may do there.** A _grant_ admits one user to
one client with one role. Permissions finer than that role belong to the app and are never stored on the auth host.

**The two halves ship as `@y-core/forge/auth/issuer` for the auth host and `@y-core/forge/auth/relying` for an app.** `auth/web` shall
import neither, under the one-way rule of [`NAMESPACES.md`][n-5h] §5h. The auth host and every app run in one Cloudflare account, and the apps may
sit on several registrable domains.

**An app mounts central mode with `createAuthRelying` by default.** The kit composes the parts `auth/relying` exports, the services, the routes, the
guards, the soft identity, the role guard, the nav and the deletion pull, from one set of options that states `issuer` once. The parts stay exported
for a mount the kit cannot express, and there too `issuer` is stated once, to `createAuthRelyingServices`, whose services the routes and the guards
both read ([`AUTH_MOUNTING.md`][am-9] §9).

**Each mode shall compose its own auth schema.** An embedded app composes `@y-core/forge/auth/schema.sql`. The auth host composes
`@y-core/forge/auth/schema.sql` and `@y-core/forge/auth/issuer/schema.sql`, which adds the clients, the grants and the child sessions (§4). A
central-mode app composes `@y-core/forge/auth/relying/schema.sql`, which holds only the deletion cursor (§7), and no other auth table. An app
holds no accounts, so any other auth table there would be an empty copy of one on the auth host. Central mode changes the base schema in two ways
that serve every mode: `auth_sessions` declares `UNIQUE (id)` as a table constraint, so a child session's reference to its parent survives a rebuild
of `auth_sessions`, and the account-deletion log of §7 lives beside `auth_users`.

## 2. The front channel is a code with PKCE

**An app starts a sign-in by sending the browser to the auth host's `/authorize`.** The request names the `client_id`, the `redirect_uri`, a
`state` and a PKCE `code_challenge`, and may add `max_age` (§5). `/authorize` sits behind the auth host's own `require-auth` and
`require-enrollment`, so a visitor who is not signed in there signs in through [`AUTH_FLOWS.md`][af-2] §2 first, and one who owes an enrollment or a
step-up clears it through [`AUTH_FLOWS.md`][af-2c] §2c first. Either way the visitor returns to the same `/authorize` request, query included,
before any code is issued.

**An app asks for the sign-up page with `prompt=create`, OpenID Connect's "Initiating User Registration".** A visitor who is not signed in at
the auth host and whose `prompt` lists `create` is sent to the auth host's sign-up page instead of its sign-in page, with the same return-to.
The sign-up's verify, any enrollment it owes and the recovery codes return to that `/authorize` request, which issues the code. A visitor
already signed in there is issued a code as without the prompt, and no other `prompt` value changes anything. The relying kit's `/signup` sends
it.

**The auth host shall accept only the `S256` challenge method.** `plain` sends the verifier itself through the browser, which is the value PKCE
exists to keep out of it.

**The `redirect_uri` shall equal one the client registered, character for character.** A prefix or a pattern match lets an attacker pick a URL
under the registered one that leaks the code to them.

**An app builds every URI it sends the auth host on its public origin.** The sign-in, sign-up and step-up routes send their callback as
`redirect_uri`, the callback sends the same one when it redeems the code, and a global sign-out sends `post_logout_redirect_uri`. Behind a proxy
or a custom route the Worker can see an origin the visitor never used, which no client registered, so the auth host would refuse it. An app sets
`publicOrigin` on `registerAuthRelying`, a string or `(c) => string`, to the https origin it registered. A string is checked once at registration
and a function on every call, and either fails unless it is an https origin with no path. Without it the request's own origin is used.

**A visitor with a grant is sent to the `redirect_uri` with a code, the `state` and the auth host's `iss`.** The app shall check the `state`
against the one it sent and the `iss` against the auth host it uses before it redeems the code. The `state` ties the answer to the browser that
asked, and the `iss` stops a code from another issuer being redeemed here. A visitor without a grant to an invite-only client sees an
access-denied page on the auth host and is not redirected; at an open client the grant is written first (§2b).

**The auth host sends its public origin as `iss`.** `registerAuthIssuer` takes `publicOrigin`, a string or `(c) => string`, held to the same
rules as an app's: a string is checked once at registration and a function on every call, and either fails unless it is an https origin with no
path. It shall be the origin each app states as its `issuer`. Without it the request's own origin is used, and behind a proxy or a custom route
that origin is one no app states, so every callback is refused as `issuer-mismatch` (§2d).

**A code is single-use and lives `AUTH_CODE_TTL_SECONDS` (60 seconds), in `auth_challenges`.** A second redemption of the same code fails, and
so does one after that lifetime.

### 2a. A sign-in is a full-page redirect

**A sign-in, a sign-up and a step-up each leave the app's page for the auth host and come back to it.** The kit's `GET /signin`, `GET /signup`
and `GET /step-up` send the browser to `/authorize` (§2, §5), and the callback lands on the `next` the route was given. A page starts one with a
plain link to the route carrying its return-to, `/auth/signin?next=%2Fnotes` under the default `returnParam`; `requireAuth` and
`requireFreshStepUp` build the same link when they redirect. A link that also carries the `auth-theme-link` scope takes the page's theme along
(§2f).

**A sign-in shall never run in a frame.** The auth host answers every page with `frame-ancestors 'none'` and `X-Frame-Options: DENY` against
clickjacking. A framed auth host's `__Host-session` would be a third-party cookie, which browsers block or partition. A passkey ceremony in a
cross-origin frame needs a permissions-policy grant from the app, and browser support for one is uneven. A frame also hides the address bar
from the person signing in, which RFC 8252 advises against. A full page keeps the auth host's own origin in view, and with it the passkey RP ID
(§9).

**Forge runs no sign-in in a popup.** The auth host's COOP `same-origin` severs an opener's handle on the popup, so a popup's outcome can reach
the app's page only over a channel any script on the origin may post to. A browser that blocks the popup still needs the full-page route. One
path the app already has is the smaller surface, and it leaves the auth host unchanged.

**The pending sign-in lasts one hour.** The `__Host-auth-signin` cookie that holds it has a `Max-Age` of 3600 seconds, long enough for a visitor
who pauses on the auth host's sign-in page; a callback after it expired is refused as `unknown-state` (§2d), and "Sign in again" starts afresh
from a live auth host session.

**A browser holds up to three pending sign-ins, newest first, so sign-ins started in several tabs each finish.** Each start adds its `state`,
PKCE verifier and `next` to the front of the list in `__Host-auth-signin`. The callback matches its `state` against every entry, consumes that
entry alone and rewrites the cookie with the rest, or clears it when none is left. A fourth start drops the oldest, and so does a start whose
list would outgrow the bytes a browser keeps for the cookie, which stays under 4 KB. A `next` too long to fit even alone is replaced by
`settledPath`. A cookie that does not parse as that list is treated as missing. Each write renews the cookie's hour, so an entry may outlive its
own hour while newer sign-ins keep starting, until newer ones push it out; its `state` is no credential without the code the auth host issues,
which lives 60 seconds (§2).

**The pending sign-ins decide every race, and none fails open:**

| Sequence | Result |
| --- | --- |
| Several tabs each start a sign-in, and their callbacks arrive in any order | Each matches its own entry and lands on its own `next` |
| A fourth sign-in starts while three are pending | The oldest is dropped, and its callback is refused as `state-mismatch` before the code is spent |
| A callback is replayed after it landed | Its entry was consumed, so it is refused as `state-mismatch`, or `unknown-state` once none is left, before the code is spent |
| A forged callback names a `state` no entry holds | Refused before the code is spent (§2), and every pending sign-in stays in place |
| A sign-in outlives the one-hour cookie | Its callback is refused as `unknown-state`; "Sign in again" starts afresh |
| A sign-in page is submitted after another tab signed in | The CSRF policy refuses it as `subject-mismatch`, and `createAuthGuards` answers with a `303` back to the sign-in page carrying its `next`, which forwards on through `/authorize` to the app ([`AUTH_MOUNTING.md`][am-1] §1). Nothing starts a sign-in |
| A sign-up page is submitted after another tab signed in | Refused as `subject-mismatch` the same way, and answered with a `303` back to the sign-up page carrying its `next`, which forwards on through `/authorize?prompt=create` to the app ([`AUTH_MOUNTING.md`][am-1] §1). Nothing creates an account or sends a code |
| A sign-in page is submitted after another tab signed out, or after the session lapsed and an anonymous one replaced it | Refused as `subject-mismatch` the same way, and answered with a `303` back to the sign-in page carrying its `next`, which renders a fresh form with a fresh token ([`AUTH_MOUNTING.md`][am-1] §1). Nothing starts a sign-in |
| A signed-in visitor opens the sign-in or sign-up page | It forwards to its `next`, the pending `/authorize`, or to `settledPath` when it names none or names either of those pages, rather than showing the form again ([`AUTH_MOUNTING.md`][am-2] §2) |

### 2b. A client admits invitees or anyone signed in

**Each client admits under one access policy: `invite`, the default, or `open`.** An `invite` client admits only an account holding a grant,
and every other account sees the access-denied page (§2). An `open` client admits any account signed in to the auth host, and grants its
`default_role` the first time an account signs in to it. A client row that names no policy reads as `invite`, the column's default, so the
default fails closed.

**An open client shall hold a default role, held to the rule a granted role is.** The schema refuses an `open` row without `default_role`. The
admin form and `forge auth client add --policy open --default-role <role>` refuse a role `isClientRole` refuses, and
`src/auth/clients/registration.ts` holds its shape. An `invite` client keeps no default role.

**`/authorize` reads the grant first, and writes one only on a miss at an open client, and only while that client is still open.** The common
path is that one read. On a miss at an open client, `AuthClientGrantStore.grantOpenDefault` inserts the grant from the client row
itself: `INSERT … SELECT … FROM auth_clients WHERE access_policy = 'open' AND disabled_at IS NULL … ON CONFLICT (user_id, client_id) DO NOTHING`,
and reads it back in the same batch. The policy, the disabled state and the default role are re-read at write time, never taken from the read at
the start of the request. A switch to `invite`, a disable or a default-role change that lands while a request is in flight therefore wins over
it, and a miss after the switch renders the access-denied page. A replayed or concurrent request writes nothing more, and a grant already held
keeps its role. A disabled client is refused before its policy is read. The grant is written before the `max_age` step-up (§5), so an account
sent to step up returns holding it. The `grant-auto` client event (§11) is recorded only when the insert writes a row, and no security event is
(§4).

**Removing a grant on an open client is undone at that account's next `/authorize`.** The revoke still signs the account out of that client
everywhere (§5), but its next sign-in grants the default role again. To keep one person out, make the client `invite` and then remove their
grant: the switch keeps every grant already written, so everyone who has signed in keeps their access. There is no blocked-grant state. A grant
is an admission, and a row that withholds one would be a second policy to keep consistent with the first.

### 2c. The sign-in pages name a registered app only

**The auth host's sign-in, sign-up, verify and enrollment pages say "Continue to {name}" when the return-to is a registered app.** The auth host
sets `AuthWebOptions.journey` to `createAuthIssuerJourney({ routes, stores })`, over the same stores `registerAuthIssuer` is given. `auth/web`
reads only that resolver, never `auth/issuer`, and hands the name to each of those views as `appName` (`AuthJourneyProps`). A `views` override
receives the same prop. An access-denied override (§2) names the app through `clientName`.

**A name shall show only for the auth host's own `/authorize` with an enabled client and an exact `redirect_uri`.** The resolver parses `next`
against the auth host's origin and resolves nothing unless its path is the issuer's own `authorize` route. The `client_id` must name a client
that is not disabled, and the `redirect_uri` must equal one it registered, character for character (§2). Anything else (an unregistered,
mismatched, disabled or unparsable value) shows no name, and the page never echoes the value it was given. The name is the client's registered
name, which only an administrator sets, and it is escaped as text.

**The client is read once per rendered page that carries a return-to, with at most one primary-key read.** A `POST` that re-renders a page, such
as a wrong code, reads it again, so the name stays on the page; a submission answered with a redirect reads nothing. The same read gives the
client's origin, which the page adds to its `form-action` (§10), so every auth page rendered with a return-to reads it, and only the journey
pages and the factors page's Continue button (§2g) show the name. A `next` that is not `/authorize` is refused before the stores are built, so it
makes no read at all, and an auth host without `journey` makes none on any page. A store failure shows no name and adds no origin rather than
failing the page, so the chain its form starts then stops closed at the hop to the app.

### 2d. A failed callback answers through the app's renderer

**A callback that cannot finish its sign-in answers through the app's `onFailure`, or with forge's recovery page without one.**
`registerAuthRelying` takes `onFailure(c, failure)`, where `failure` is an `AuthRelyingFailure`. The callback is a handler, not a guard, so it
may answer in the app's own page. A hook that returns `undefined` declines, and forge answers its own page: a heading, "Sign-in didn't finish"
for a `400` or "Sign-in is unavailable" for a `503`, and a "Sign in again" button to the app's sign-in route. The page runs no script.

**"Sign in again" returns to where the failed sign-in started, once the callback matched it.** After an `issuer-mismatch`, an `invalid-grant` or
an `unavailable`, the callback holds the pending sign-in its `state` matched, so the button links the sign-in route with that sign-in's `next`
under `returnParam`, sanitized again as a same-origin path, or `settledPath` in its place. A `missing-params`, `unknown-state` or
`state-mismatch` failure matched no pending sign-in, and a `next` read from any other entry would be one this callback never carried, so the
button links the bare sign-in route, which lands on `settledPath`.

**forge's failure page renders through the app's own document shell**, the one `createApp({ shell })` registers, so the app's stylesheet and
theme paint it. It is one `AuthLayout` step, its title repeating its heading, in the slot `{ mount: "auth", page: "signinFailure" }`
([`ROUTING_AND_MIDDLEWARE.md`][ram-6a] §6a). An app that registers no shell gets forge's bare document.

| `reason` | `status` | When |
| --- | --- | --- |
| `missing-params` | `400` | `code`, `state` or `iss` is absent, empty or repeated |
| `unknown-state` | `400` | This browser holds no pending sign-in, or one that does not parse |
| `state-mismatch` | `400` | No pending sign-in was started under this `state` |
| `issuer-mismatch` | `400` | `iss` is not the auth host's origin |
| `invalid-grant` | `400` | The auth host refused the code as spent, expired or mismatched |
| `unavailable` | `503` | The auth host could not redeem the code: an outage, a timeout, an unreadable answer or any other refusal |

**The status is forge's, and the response is never cached.** forge keeps the hook's body and headers, replaces its status with the one above
and sets `cache-control: no-store`. A failed sign-in answered with a `200` would tell a cache or a monitor that it worked.

**The reason is for the app's logs and branching, never for the visitor.** It names the check that failed, so the rule of
[`FORGE_ERRORS.md`][fe-3e] §3e holds here too: no default writes it into a body or a header, and a hook shall not either.

**The matched pending sign-in is consumed before the hook runs.** The others stay pending (§2a). A `missing-params`, `unknown-state` or
`state-mismatch` failure leaves every one alone, so a forged callback cannot cancel a sign-in this browser really started.

**Every refusal is logged, with or without the hook.** `issuer-mismatch` is logged as a warning, since it means a misconfigured `issuer` or a
forged callback. `missing-params`, `unknown-state`, `state-mismatch` and `invalid-grant` are logged at info, as `auth relying callback refused`
with `{ operation: "callback", reason }`, because an expired or replaced sign-in is ordinary. `unavailable` logs the back-channel failure that
caused it.

### 2e. Account and denied pages link to the app

**The auth host's account page and its access-denied page link back to a registered app.** A request whose `client` query names an enabled
client draws a ghost "‹ Back to {name}" in the page's top bar, the client's registered name, linking to that client's origin. The auth host sets
`resolveReturn` on its `journey`, which `createAuthIssuerJourney` does over the same stores as §2c. `registerAccount` serves the account page
itself, as the `home` route of `defineAccountRoutes` and the `accountHome` view, behind the account section's guards, the fresh step-up among
them. A host page elsewhere hands `AuthLayout` the link `resolveAuthReturn(c, options)` answers ([`src/auth/README.md`][auth-readme]). The kit's
`accountUrl` carries `?client=` with the app's own `client_id` (§1), so the nav's account link brings the visitor back to it.

**The account pages remember the client in `__Host-auth-return` until sign-out.** A visitor who moves from the account home to a subpage and back
keeps the way out without the app's link in every URL. The cookie holds only the client id, never a URL; it is unsigned, since a forged id can
only name another registered client, which `resolveReturn` vets on every read as it vets the query. Only the account home draws the link; every
subpage's top bar goes up a level instead.

**The link goes to the origin of the client's first registered redirect URI, and only an administrator sets it.** A client with several origins
links to the first, whatever the request asked for, and the access-denied page does the same regardless of the request's `redirect_uri`. A
disabled, unknown or malformed `client` renders no link, and the page never echoes the value it was given. The origin shall be a serialized
https origin: the resolver answers no link otherwise, and `AuthLayout` draws no `app` link for any other `href` a resolver hands it.

**The client is read once, by primary key, from a `GET` that carries exactly one well-formed `client`, or else from the cookie.** A repeated,
empty or non-UUID value with no cookie behind it, or an auth host without `journey`, reads nothing. A store failure is logged and renders no link
rather than failing the page. The access-denied page reads nothing more: `/authorize` already holds the client.

### 2f. The auth host paints in the app's theme

**A visitor who chose dark on the app sees the auth host dark from its first paint, with no script.** The app's page names its preference on
`<html data-theme-preference>`, and the auth host renders that preference on the server, so a sign-in started from a dark app never flashes
light.

**The theme travels as a `theme` query parameter (`AUTH_THEME_PARAM`), read when the visitor follows the link, not when the page rendered.**
A link carrying the `auth-theme-link` scope (`AUTH_THEME_LINK_SCOPE`) adds it on a click or a middle click: the kit's account link carries it,
and an app puts it on its own links to the sign-in, sign-up and step-up routes. A value that is not `light`, `dark` or `system`
(`THEME_PREFS`, `isThemePref` in `@y-core/forge/ui/contracts`) is dropped, so the page carries no theme rather than a wrong one.

**The app forwards it onto `/authorize` and keeps it out of its pending sign-in.** `/signin`, `/signup` and `/step-up` copy a valid `theme` onto
the `/authorize` URL. Each entry of the `__Host-auth-signin` cookie holds `state`, the verifier and `next` only: the callback has no use for the
theme. `/authorize` ignores a parameter it does not name (§2), so an auth host that does not read it is unaffected.

**The auth host resolves the theme in one order, and remembers a hint.** `resolveThemeHint(c)` in `@y-core/forge/auth/web` answers:

1. the request's own `theme` parameter;
2. the `theme` inside the same-origin URL its `next` returns to, which is the `/authorize` request a sign-in journey carries;
3. the `__Host-theme` cookie;
4. `system`.

An invalid value at any step falls to the next. Every page `auth/web` renders, the issuer's front-channel and admin pages included, sets
`__Host-theme` from a valid hint (steps 1 and 2): `Secure`, `HttpOnly`, `Path=/`, `SameSite=Lax`, for a year. So the theme holds on every later
auth-host page, an account page opened directly among them. The cookie is unsigned: a planted value repaints a page and does nothing else, and
`__Host-` keeps a subdomain from planting one. Step 2 reads `next`; a host whose `AuthWebOptions` name another `returnParam` passes
`createThemeHintResolver(webOptions)` instead, which reads the return-to under that name. The pages the loaders render remember the hint under
the same `returnParam`; a page rendered without the web options, such as the issuer's admin pages, carries no return-to and reads `next`.

**The auth host hands the resolver to its shell, which renders the theme with no script.** `createPageShell({ theme: resolveThemeHint })`
renders `<html data-theme-preference="…">`, with `class="dark"` for `dark`, and `<meta name="color-scheme">` of `light`, `dark` or
`light dark`. `theme` overrides `colorScheme` ([`ROUTING_AND_MIDDLEWARE.md`][ram-6a] §6a). The shell option is the only wiring: the cookie is set
where `auth/web` renders.

### 2g. A recovery code still reaches the app

**A sign-in finished with a recovery code shows the repair page first, then continues to the app.** The step-up lands on the account's factors
page with `?recovered=1` ([`AUTH_FLOWS.md`][af-9d] §9d) and carries the return-to it began with as `next`, so the `/authorize` request the app's
redirect started is not lost. `next` is the same-origin path the step-up would have returned to, and it is left off when that path is the factors
page itself.

**The repair page offers the way on as a primary button.** It reads "Continue to {name}" when `next` resolves to a registered app through
`journey.resolveClient` (§2c), from the page's one client read, and "Continue" otherwise; following it reaches `/authorize`, which issues the
code to the client's `redirect_uri`. The notice above it reads "You signed in with a recovery code" and counts the unused codes left, so the
visitor may repair now or continue and do it later from their account. The access-denied and account pages' link (§2e) uses the same wording.

## 3. The back channel runs over a service binding

**Every call from an app to the auth host is a Workers RPC call over a service binding, never the public internet.** The app holds the binding
as `AUTH`, bound to a named `WorkerEntrypoint` on the auth host, and makes each call as one of its methods. A call crosses no HTTP layer, so it
carries no header, cookie or body for the auth host to parse.

**The back channel shall be served only over the service binding, so its entrypoint has no `fetch` handler.** Nothing reaches the entrypoint
over HTTP, and the auth host's public Worker serves no back-channel route, so a request to the auth host is refused even with a valid client
secret. A leaked secret is therefore useless to anyone without code running in the same account.

**forge builds the entrypoint over the host's own `WorkerEntrypoint`.** forge imports no `cloudflare:workers`
([`LIBRARY_ARCHITECTURE.md`][la-1d] §1d), so the host passes the base class to `createAuthBackChannelEntrypoint`. The class it returns hands
each call, with its `env` and `waitUntil`, to the service `createAuthBackChannelService` builds, and the host exports it under the name its
apps bind to.

**Each call authenticates the client with its id and a secret of 256 bits.** The call carries both, and the auth host checks them against both
slots before it reads anything else. It stores only the SHA-256 of the secret, as the token store does ([`AUTH_FLOWS.md`][af-10] §10), and holds two
slots per client so that a new secret can be deployed before the old one is removed. The size is the rule of [`SECURITY_HARDENING.md`][sh-8] §8.

**Every call answers a result, never a throw.** A refusal is `{ ok: false, error }` with one stable code: `invalid_client`, `invalid_grant`,
`invalid_request`, `unavailable` or `server_error`. A thrown error loses its type over RPC, so the app could not tell a refusal from an outage.

**Each side reads what crosses the binding through a schema.** The auth host and each app deploy separately, so either may run a version the other
was not built against, and a TypeScript type holds only at compile time. The auth host validates every call's input, and the app validates every
result and counts one that does not parse as the auth host being down (§6).

**The app bounds each call by racing it against its own deadline.** An RPC call takes no `AbortSignal`, and a call still unsettled at the deadline
counts as the auth host being down (§6).

**The back channel answers exactly these calls:** `token` redeems a code, `resolve` and `revoke` act on a session, `deletions` reads the deletion
feed (§7), and `userExists` asks whether a user exists.

**`revoke` ends the app's child, or with `scope: "parent"` the parent it belongs to.** The default scope, `child`, deletes the child alone. The
parent scope deletes the parent session and with it every app's child, in one store batch that records `sessions-revoked` on the account,
naming that parent, only where a parent went ([`AUTH_MOUNTING.md`][am-3a] §3a). It acts only through a child the calling client holds, so no
app can end a parent it holds no child of. `revoked: false` means the call ended nothing: no child the client holds matched the hash, so the
auth host could not reach the parent through it, and that parent may still be live, as may every other app's child of it. An app shall not
read a parent-scope `false` as a sign-out (§5).

## 4. Each app holds a child session

**The session on the auth host is the parent, and each app holds a child of it.** The app mints its own session token and sets it in its own
`__Host-session` cookie. It sends only the SHA-256 of the token, together with the code and the PKCE verifier, when it redeems the code. The auth
host writes the child as an `auth_client_sessions` row that names the client and the parent `auth_sessions` row. The token itself never leaves the
app, just as [`AUTH_FLOWS.md`][af-7] §7 never stores one.

**A child resolves only for the client that holds it, and only while its parent is live.** A hash that one app presents never resolves another app's
child. A child has no expiry of its own, so the parent's end ends every child. The back channel judges the parent by the bounds on the auth host's
own services resolver, never by bounds of its own ([`AUTH_MOUNTING.md`][am-5] §5), which is why `createAuthClientSessionStore` takes them. So a
parent the auth host has expired resolves for no app, and no app's request moves its `last_seen_at`. Deleting the parent or the client deletes the
child with it.

**Step-up and the idle lifetime are the parent's, and every app in that browser shares them.** A touch through any child moves the parent's idle
deadline and records the child's `last_seen_at`, which bounds nothing. So one step-up covers every app the browser is signed in to, and activity in
any one app keeps them all alive. An app that needs a fresher step-up asks for one (§5) rather than holding a window of its own.

**The app's guards are the embedded ones, unchanged.** The app plugs a session store that resolves over the binding into `services.sessions`, so
every guard in [`AUTH_MOUNTING.md`][am-2] §2 reads it as it reads a local one. An app's administrator is a user whose grant carries the role
`admin`, and a guard on the grant's role gates any other role.

**The security record names no client.** `auth_security_events` gains no client column in central mode. Every sign-in, step-up and change to an
account's security happens on the auth host, whichever app sent the visitor there, so the record of [`AUTH_FLOWS.md`][af-7] §7 is the same in both
modes.

**The auth host's admin pages record no security event; their writes go to the client events instead.** Registering an app, issuing or retiring
its secret, disabling it, and granting or revoking access each write no `auth_security_events` row. That record is the account holder's own: it
shows a user what changed about their account's security ([`AUTH_FLOWS.md`][af-7] §7), and an app's registration or a grant is the fleet's
configuration, not a change to the account. Each of those writes records an `auth_client_events` row naming the acting administrator (§11), and
so does the grant an open client writes at `/authorize` (§2b), with no administrator.

## 5. Step-up and sign-out act on the parent

**An app asks for a step-up by sending the browser to `/authorize` with `max_age` set to its own step-up window, in seconds.** The auth host
demands a step-up on the parent unless the parent's last one falls inside that window, then returns a new code. `max_age=0` demands a fresh
ceremony every time. The step-up lands on the parent, so every app sees it (§4).

**An app may answer a step-up refusal on its own page, so the visitor chooses when to step up.** `requireFreshStepUp` redirects a state-changing
request outside its window to the step-up route. Given `onRefuse`, it first hands that hook
`{ guard: "step-up", status: 403, reason: "stale", returnTo }`, where `returnTo` is the same-origin path the step-up would return to, or `null`
where it returns to none, as for a plain form's post. A page the hook answers replaces the redirect, and can link the step-up route with
`returnTo` as its return-to (§2a); `undefined` keeps the redirect. Only the guard's own hook is asked, so a chain hook that answers every
refusal never turns a step-up into an error page, and a `json` medium answers JSON.

**Signing out of an app deletes that app's child only.** The visitor stays signed in to the auth host and to every other app.

**An app mounted with `createAuthRelying` signs out globally by default.** Its sign-out deletes the child, then sends the browser on to the auth
host's `/signout`, because an app-only sign-out is undone by the next `/authorize`, which reuses the parent session silently. An app passes
`signOut: { global: false }` to keep the app-only sign-out; one that mounts `registerAuthRelying` by hand opts in with `signOut: { global: true }`.

**`signOut: { global: "back-channel" }` ends every app's session over the binding, and navigates to the auth host only when the revoke did not end
the parent.** The sign-out revokes the parent over the binding (§3) and clears the app's session. It answers an htmx request with a 204 carrying
`HX-Refresh: true`, and a plain form with a 303 to the page it was on: the `Referer`'s path on the app's public origin, else `signedOutPath`. A
revoke that answers `revoked: false` ended no parent (§3), and one that fails may have ended none, so either falls back to the front channel: a
redirect to the auth host's `/signout`, with no `client_id` or post-logout URI, whose confirm deletes the parent and every child with it and lands
on the auth host's sign-in page. On `revoked: false` the app's child is already gone, so the app's session is cleared first. A failed revoke keeps
the app's session, because its child may still resolve, and the cookie is cleared only once the revoke went. The sign-out thus fails closed rather
than answering success over a parent still live. It needs no post-logout URI, and its form leaves the app's origin only on that fallback, which the
auth host's entry in every page's `form-action` admits (§10). The auth host's `/signout` confirm page serves an app that signs out on the front
channel, and this fallback.

**Signing out at the auth host's `/signout` deletes the parent, and every child goes with it.** This is the one way to sign a browser out of every
app at once. Both this sign-out and an app's `signOut.global` leave their origin by a redirect after a form, which each page's `form-action`
declares (§10).

**Revoking a user's grant deletes every child that user holds for that client.** The user is signed out of that app on every browser, and stays
signed in to the others. On an open client the next `/authorize` grants the default role again (§2b).

## 6. An app resolves live and fails closed

**An app resolves the session over the binding on every request.** A revoked session or grant is therefore seen on the next request.

**An app may cache a resolved session for `cacheMs`, which shall not exceed 30 seconds.** That bound is how long a revocation can lag in the app.

**An app's own revocation evicts the session from the cache of the isolate that made it.** A sign-out and a re-sign-in each evict the child they
revoked once the revoke settles, whatever its outcome. Every other isolate may serve that session until its own entry lapses, so `cacheMs` stays
the bound.

**If the auth host cannot answer, the app shall answer 503.** It never treats the visitor as signed out, and never as signed in past `cacheMs`.
This is the rule [`AUTH_FLOWS.md`][af-2c] §2c applies to a failed D1 read.

**A public page that shows who is signed in fails closed too.** Behind the kit's `resolveSignedIn()`, a signed-in visitor's page answers 503 when
the auth host cannot answer. An anonymous visitor holds no session token, so the request never reaches the back channel, and the page stays up for
them. That 503 is the refusal `{ guard: "auth", status: 503, reason: "unavailable" }`: an `onRefuse` passed to `resolveSignedIn()` or
`requireSignedIn()`, else the chain's, may render it in the app's shell with the status kept, and with neither the answer is plain text
([`FORGE_ERRORS.md`][fe-3e] §3e).

## 7. Deletions are pulled from a tombstone feed

**An app's tables keep the user's id as a plain `user_id`, with no foreign key to any auth table.** The accounts live in the auth host's
database, so nothing in the app's database can refuse or cascade a delete.

**An `AFTER DELETE ON auth_users` trigger in `./auth/schema.sql` writes each tombstone to `auth_user_tombstones`.** The database writes it, not the
code that deleted the account, so every path that deletes an account writes its tombstone, and no tombstone is written for an account that stayed.
The log is the base schema's, not the issuer's: that an account ceased to exist is a fact about `auth_users`, and an embedded app that keeps
per-user data outside D1 reads the same log. A trigger belongs in the file that declares its table, so the issuer schema could not hold it.

**Each app pulls the feed from the last tombstone it read, with a `deletions` call, and removes its own rows for each user listed.** The app keeps
that position in the deletion cursor of `@y-core/forge/auth/relying/schema.sql`. The auth host never calls an app. An app that was down up to
90 days catches up from where it stopped on its next pull. Any enabled client reads the whole feed, users it never held a grant for included: a
tombstone carries only an id and an instant, and every client is code the operator deployed behind the service binding (§3).

**The base purge that drops tombstones older than 90 days shall never delete the newest one.** A tombstone's `seq` is the table's rowid, allocated
one above the highest left, and the migration lint refuses `AUTOINCREMENT`. Deleting the newest would let the next tombstone reuse a `seq` at or
below an app's position, and that app would never see the deletion.

**An app whose cursor fell more than 90 days behind shall be told of the gap, never reported caught up.** A tombstone is kept for 90 days
(`AUTH_USER_TOMBSTONE_TTL_MS`), so a cursor left behind longer than that, a broken cron or an app first pulling a feed already purged, sits below
tombstones it never read. Each `deletions` answer carries `oldest`, the lowest `seq` the feed still holds. A cursor below `oldest - 1` has missed
purged tombstones, and `syncAuthDeletions` fails at the `gap` stage without handing any page over or moving the cursor. The report carries
`oldest`. `oldest` is read after the page, so a purge between the two reports a gap that was not there, never hides one.

**The recovery from a gap is a full reconcile against `userExists`.** The app asks `checkAuthUserExists` for every user id its tables hold, removes
the rows of each the auth host answers does not exist, and then calls `markAuthDeletionGapReconciled(db, oldest)`, which moves the cursor to
`oldest - 1` and never backwards. The helper runs no reconcile, so the app calls it only once every user id has an answer. An outage, a refusal or
an unreadable answer is a failure and never a `false`, so a user the app could not ask about keeps their rows and the cursor waits for the next
attempt. Every tombstone below `oldest` was written before the gap was reported, so the reconcile sees its account as gone. Every tombstone from
`oldest` on is still in the feed, and the next pull hands it over. An app that holds no user rows yet has nothing to reconcile and calls
`markAuthDeletionGapReconciled` alone.

**`createAuthRelying`'s `scheduled` marks a gap reconciled only on the app's word.** It calls the app's `reconcileGap` with `oldest` and a
`userExists` check only when a run failed at `gap`, its report carries `oldest`, and the app passed `reconcileGap`. It calls
`markAuthDeletionGapReconciled` only when `reconcileGap` resolved exactly `true`, and pulls once more only when that call answered `ok`. Any other
outcome answers the gap report and leaves the cursor where it was, and a throw from `reconcileGap` propagates. Without `reconcileGap` the kit
never moves the cursor past a gap.

**A deleted account's session cached in an app resolves for at most `cacheMs` in each isolate.** The delete reaches the app's child sessions at
once on the auth host, but a pull evicts nothing from any app's cache, so the bound is §6's, not the feed's.

## 8. Central mode signs no token

**Forge shall not be a public OIDC provider.** Central mode issues no ID token, publishes no JWKS and holds no signing key, and an access token
names no audience. Every check is a live call over the binding (§6), so nothing needs to be verified offline.

**An app of a third party, or in another Cloudflare account, is out of scope.** It has no binding to call, and serving it would need a signed
token. A signed token needs an asymmetric key, which [`CRYPTOGRAPHY.md`][c-4] §4 refuses, so a future need for one starts a fresh decision that
revisits that rule.

## 9. Passkeys are bound to the auth host's name

**The passkey RP ID is the auth host's own hostname, such as `auth.example.com`, not its registrable parent.** Passkey ceremonies run on the auth
host only, and an app never runs one. The apps sit on several registrable domains, so a parent RP ID would cover only some of them. It would also
let every other host under that parent run ceremonies against these credentials.

**The RP ID shall not change once a passkey exists.** A passkey is bound to the RP ID it was made under, so a change leaves every passkey unusable.

## 10. Every page declares its form destinations

**Each central-mode page lists in `form-action` every origin its forms may end on, by [`SECURITY_HARDENING.md`][sh-2h] §2h's rule.** Chromium
and WebKit check every redirect after a form against the policy of the page that submitted it, so each chain that leaves its origin is declared
on the page its form is on, from configuration forge has already validated:

| Chain | Submitting page | Declared by |
| --- | --- | --- |
| 1. An app's front-channel global sign-out: its POST answers 303 to the auth host's `/signout`; a back-channel one stays on the app unless its revoke ended no parent | Any app page with the sign-out form | `createAuthRelyingGuards` (the kit's `contribution`) |
| 2. The auth host's sign-out: its POST answers 303 to the client's registered post-logout URI | The auth host's sign-out confirm page | The confirm page, which adds the post-logout URI's origin once it matched the client's registration |
| 3. A sign-in or a sign-up: a POST to `/auth/verify` or the recovery-code confirm answers 303 to `/authorize`, which answers 302 to the client's `redirect_uri` | An auth host page carrying the return-to, a refused re-render included | `auth/web`, which adds the journey client's origin whenever the return-to resolves to a client (§2c) |
| 4. An app's form to a `requireAuth` route with no session: 303 to the app's `/auth/signin`, which answers 302 to the auth host | Any app page with a form | `createAuthRelyingGuards` (the kit's `contribution`) |
| 5. The same form with a step-up owed: 303 to the app's `/auth/step-up`, which answers 302 to the auth host | Any app page with a form | `createAuthRelyingGuards` (the kit's `contribution`) |

A sign-up's form
posts to `/auth/signup`, which answers 303 on the auth host's own origin, so it adds no chain. Each 302 and 303 is the plain redirect its route
answers, and only the submitting page's `form-action` header admits it. `src/auth/relying/form-action.browser.ts` pins the chains with script
disabled, over
`tests/fixtures/auth-central`: chains 3 to 5 in Chromium, Firefox and WebKit, and chains 1 and 2 in Chromium and Firefox only. WebKit's run of
chains 1 and 2 is not pinned: Playwright's WebKit closes the context on the confirm page's cross-origin 303. The same spec pins a back-channel
sign-out's return to its own page, in all three engines.

**Widening only the route that answers the redirect fixes nothing.** The browser checks the submitting page's policy, not the policy on the 303,
so a `form-action` added to `/auth/signout`'s own response never reaches the check. A handoff page answered in place of each redirect would
cover chains 1 to 3 at most. Chains 4 and 5 start from any form on the app, and their hops are reached by links too, where a handoff would add a
page to every sign-in.

**The return links of §2e are navigation, not forms, so they add nothing to `form-action`.** A link is not a form submission, and no
`form-action` check applies to it. No form on the auth host's account page leaves the auth host.

**An htmx submission is outside `form-action`, so the no-script path decides.** `createAuthRedirect` (`src/auth/web/redirect.ts`) answers an htmx
request with `HX-Redirect`, and htmx navigates by setting `location.href` from script. That navigation, and every redirect after it, is not a
form's. A page that works without script works under htmx too, and the reverse does not hold.

## 11. Every client and grant write is recorded

**Every write to a client or a grant records one `auth_client_events` row.** The table is `auth/issuer`'s own, in `src/auth/issuer/schema.sql`,
because a client write has no subject account and `auth_security_events` holds a row per account. Each row names the client, the action, the
instant, the account a grant event is about, and the administrator who acted. The actions are a closed `CHECK` set: `client-created`,
`client-updated`, `client-disabled`, `client-enabled`, `client-access-changed`, `secret-rotated`, `secret-retired`, `grant-added`,
`grant-role-changed`, `grant-revoked` and `grant-auto`. `client_id` cascades with its client. `user_id` and `admin_id` are soft references, so
the record outlives the account and the administrator it names.

**`admin_id` is the stamp's `adminId`, and `NULL` means no administrator acted.** Every `AuthClientStore` and `AuthClientGrantStore` write takes
an `AuthClientWriteStamp` of `{ at, adminId }`. The admin pages stamp the signed-in administrator. `forge auth client` stamps `null`, as the
system does for `grant-auto`, which the schema refuses to carry an administrator.

**The event is written in the batch of the change it records, and only where that change wrote a row.** A failed write records nothing, and an
event never exists without its change. An idempotent write records no event: a `grantOpenDefault` whose insert did nothing, a `put`
of the role already held, a `revoke` of no grant, or an update that matched no client. An update that matches a client records its event even
when it sets what the client already holds; the admin pages' address, access and status forms and `forge auth client update` skip such a save.
The row holds no secret, hash or URI, only that one changed.

**`AuthClientEventStore.listByClient` reads newest first, paged on the time-ordered id.** The admin client page shows one page of it as its
History block, after Status. Each entry names the action, the instant, and who acted: the administrator's address, "the system" where none
did, or "a removed administrator" once that account is gone. A grant event also names the account's address, or "a deleted account".

**`purgeAuthClientEvents` deletes client events on the security events' terms.** It keeps a row `AUTH_SECURITY_EVENT_TTL_MS` by default, refuses
a retention under thirty days, and deletes in the same bounded steps on the UUIDv7 floor of the id, answering `{ deleted, complete }`. It is not
part of `purgeAuthEphemera`, because `auth/stores` sits below `auth/issuer` and cannot name an issuer table; an auth host schedules both.

**A deleted account's grants are removed without an event.** The grant cascades with its `auth_users` row, and the deletion is already recorded
in the tombstone feed (§7). The account's earlier grant events stay, and render "a deleted account".

[af]: ./AUTH_FLOWS.md
[af-10]: ./AUTH_FLOWS.md#10-personal-access-tokens
[af-2]: ./AUTH_FLOWS.md#2-sign-in-is-a-request-then-a-verification
[af-2c]: ./AUTH_FLOWS.md#2c-where-a-resolution-sends-the-visitor
[af-7]: ./AUTH_FLOWS.md#7-sessions-and-security-events
[af-9d]: ./AUTH_FLOWS.md#9d-a-code-lands-on-the-repair-page
[am-1]: ./AUTH_MOUNTING.md#1-the-mount-in-order
[am-2]: ./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[am-3a]: ./AUTH_MOUNTING.md#3a-what-a-store-of-your-own-shall-do
[am-5]: ./AUTH_MOUNTING.md#5-what-mounting-costs-you
[am-9]: ./AUTH_MOUNTING.md#9-central-mode-one-auth-host-for-every-app
[auth-readme]: ../src/auth/README.md#linking-back-to-the-app
[c-4]: ./CRYPTOGRAPHY.md#4-rules-for-a-new-primitive
[fe-3e]: ./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[la-1d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1d-web-apis-only-in-runtime-code
[n-5h]: ./NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[ram-6a]: ./ROUTING_AND_MIDDLEWARE.md#6a-registering-a-shell
[sh-2h]: ./SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
