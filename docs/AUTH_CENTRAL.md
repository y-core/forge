---
title: Auth Central
description: "Central mode: one auth host signs every app in — the two channels, child sessions, step-up and sign-out, failing closed, deletions, the RP ID and form-action hops."
audience: consumer
defers:
  - src/auth/issuer/README.md
  - src/auth/relying/README.md
  - docs/AUTH_FLOWS.md
  - docs/AUTH_MOUNTING.md
  - docs/NAMESPACES.md
---

# Auth central mode

## 1. Central mode authenticates every app from one Worker

**Central mode is opt-in, and embedded mode stays the default.** In central mode one Worker, the _auth host_, holds the accounts and runs every
flow. Each _app_ sends its visitors there to sign in. An app registered with the auth host is a _client_, named by its `client_id`.

**The auth host decides who is signed in and which apps they may use, and each app decides what they may do there.** A _grant_ admits one user to
one client with one role. Permissions finer than that role belong to the app and are never stored on the auth host.

**The two halves ship as `@y-core/forge/auth/issuer` and `@y-core/forge/auth/relying`.** The auth host and every app run in one Cloudflare account,
and the apps may sit on several registrable domains. An app mounts with the `createAuthRelying` kit by default, which states `issuer` once.

<!-- rule:forge-auth-web-no-central-import --> Both halves build on `auth/web`, which holds what every deployment mounts
([`NAMESPACES.md` §5h](./NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it)).

**Each mode composes its own auth schema.** The auth host composes `@y-core/forge/auth/schema.sql` and `@y-core/forge/auth/issuer/schema.sql`, which
holds the clients, the grants, the invitations and the child sessions (§4). A central-mode app composes only
`@y-core/forge/auth/relying/schema.sql`, the deletion cursor (§7), because it holds no accounts and any other auth table would be an empty copy.

## 2. The front channel is a code with PKCE

**An app starts a sign-in by sending the browser to the auth host's `/authorize`.** A visitor who is not signed in, or who owes an enrollment or a
step-up, clears it on the auth host first ([`AUTH_FLOWS.md` §2c](./AUTH_FLOWS.md#2c-where-a-resolution-sends-the-visitor)) and returns to the same
request. `prompt=create`, OpenID Connect's "Initiating User Registration", sends a visitor who is not signed in to sign-up instead.

<!-- rule:forge-auth-pkce-s256-only --> `plain` sends the verifier itself through the browser, which is the value PKCE exists to keep out of it.

<!-- rule:forge-auth-redirect-uri-exact --> A prefix or a pattern match lets an attacker pick a URL under the registered one that leaks the code to
them.

**Each side builds its URIs on its `publicOrigin`, an https origin with no path.** Behind a proxy or a custom route the Worker sees an origin the
visitor never used. Without it an app sends a `redirect_uri` no client registered, and an auth host sends an `iss` no app states.

<!-- rule:forge-auth-callback-state-iss-first --> The `state` ties the answer to the browser that asked, and the `iss` stops a code from another
issuer being redeemed here.

**A code is single-use and lives `AUTH_CODE_TTL_SECONDS`.**

### 2a. A sign-in is a full-page redirect

**A sign-in, a sign-up and a step-up each leave the app's page for the auth host and come back to it.** A page starts one with a plain link to the
kit's route carrying its return-to, as `requireAuth` and `requireFreshStepUp` do when they redirect.

<!-- rule:forge-auth-signin-unframed --> A framed auth host's `__Host-session` would be a third-party cookie, which browsers block or partition. A
passkey ceremony in a cross-origin frame needs a permissions-policy grant that browsers support unevenly.

**Forge runs no sign-in in a popup.** The auth host's COOP `same-origin` severs the opener's handle, so a popup's outcome could reach the app only
over a channel any script on the origin may post to.

**A browser holds up to three pending sign-ins, newest first, in one `__Host-auth-signin` cookie that lasts an hour**, so sign-ins started in
several tabs each finish. The callback consumes only the entry its `state` matches. A pending `state` is no credential without the code.
`src/auth/relying/state.test.ts` and `src/auth/relying/signin.test.ts` pin each race; none fails open.

### 2b. A client admits invitees or anyone signed in

**Each client admits under one access policy: `invite`, the default, or `open`.** An `invite` client admits only an account holding a grant. An
`open` client admits any account signed in to the auth host and grants its `default_role` on the first sign-in. A row that names no policy reads as
`invite`, so the default fails closed.

<!-- rule:forge-auth-open-client-default-role --> An open client grants that role on an account's first sign-in, so without one it would admit an
account it has no role to give.

**`/authorize` writes the default-role grant only on a miss at a client that is still open when the write runs.** A switch to `invite`, a disable or
a role change that lands mid-request wins. The grant is written before the `max_age` step-up (§5).

**Removing a grant on an open client is undone at that account's next `/authorize`.** To keep one person out, make the client `invite` and then
remove their grant. There is no blocked-grant state, because a row that withholds an admission would be a second policy to keep consistent.

**A client may list the roles it knows, and then no write gives a role outside the list.** The write itself reads the list, so a grant, a default
role or an invitation cannot race a change to it. An empty list, the default, accepts any role. A role that a grant, a live invitation or the
default role still holds cannot leave the list, because the app would then meet a role it does not know.

**An _invitation_ admits a person before they have an account.** An administrator names an address and a role, and the invitation lasts
`AUTH_CLIENT_INVITATION_TTL_MS`. It becomes a grant in that role at the first `/authorize` by an account whose verified address it names, before an
open client's default role is tried. It is never claimed at sign-up, when the address is not proven yet.

**The claim's own statement checks the verified address, the expiry and that the client is enabled**, so none of them can change between a check
and the write. Expiry is judged at each read, never left to the purge, and two claims at once leave one grant.

**Giving or removing a grant directly deletes that account's invitation to the client in the same batch.** Otherwise a person invited, granted
access and then removed would be let back in by the invitation left behind.

**An administrator deleting an account with a verified address deletes every invitation to that address in the same batch**, so the person cannot
sign up again and claim one. An unverified account never proved the address, so deleting or purging it leaves the invitation to whoever holds the
address. The delete reaches the invitations through `AuthWebOptions.console` (§12). A host that mounts the admin pages without a console passes
`alongside` to `AdminUserStore.remove` itself, or cancels the invitations first.

**Forge sends no email for an invitation.** The administrator tells the person, and the page says so.

### 2c. The sign-in pages name a registered app only

**The auth host's journey pages say "Continue to {name}" only for its own `/authorize`, with an enabled client and an exact `redirect_uri`.**
`AuthWebOptions.journey` is set to `createAuthIssuerJourney`, so `auth/web` reads a resolver and never imports `auth/issuer`. Anything else shows no
name and is never echoed. Only an administrator sets the name, and it is escaped as text.

**The client is read at most once per rendered page that carries a return-to.** The same read gives the origin the page adds to its `form-action`
(§10). A store failure shows no name and adds no origin rather than failing the page, so the form's chain stops closed at the hop to the app.

### 2d. A failed callback answers through the app's renderer

**A callback that cannot finish its sign-in answers through the app's `onFailure`, or with forge's recovery page in the app's shell.** The callback
is a handler, not a guard, so it may answer in the app's own page
([`ROUTING_AND_MIDDLEWARE.md` §6a](./ROUTING_AND_MIDDLEWARE.md#6a-registering-a-shell)). `AuthRelyingFailure` lists the reasons.

**The status is forge's, and the response is never cached.** Forge replaces the hook's status and sets `cache-control: no-store`, because a failed
sign-in answered `200` would tell a cache or a monitor that it worked.

**The reason is for the app's logs and branching, never for the visitor**, so
[`FORGE_ERRORS.md` §3e](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard)'s rule binds the hook as it binds every default.

**Only the matched pending sign-in is consumed**, so a forged callback cannot cancel a sign-in this browser really started. "Sign in again" carries
the matched sign-in's `next`, and no other entry's, because another entry's `next` is one this callback never carried.

**Every refusal is logged, with or without the hook.** `issuer-mismatch` is a warning, since it means a misconfigured `issuer` or a forged callback;
an expired or replaced sign-in is ordinary.

### 2e. Account and denied pages link to the app

**The auth host's account and access-denied pages link back to a registered app named by `?client=`.** The kit's `accountUrl` carries the app's own
`client_id` ([`src/auth/web/README.md`](../src/auth/web/README.md#linking-back-to-the-app)).

**The account pages remember the client in `__Host-auth-return` until sign-out.** The cookie holds only the client id and is unsigned, because a
forged id can only name another registered client, which `resolveReturn` vets on every read.

**The link goes to the origin of the client's first registered redirect URI, which only an administrator sets.** It never follows the request's
`redirect_uri`. A disabled, unknown or malformed `client` renders no link and is never echoed, and only a serialized https origin is drawn.

### 2f. The auth host paints in the app's theme

**A visitor who chose dark on the app sees the auth host dark from its first paint, with no script.** A link carrying `AUTH_THEME_LINK_SCOPE` adds
the `AUTH_THEME_PARAM` query parameter when the visitor follows it. The app forwards it onto `/authorize` and keeps it out of its pending sign-in,
which has no use for it.

**`resolveThemeHint` takes the request's own parameter, then the one inside its `/authorize` return-to, then `__Host-theme`, then `system`.** Every
`auth/web` page remembers a hint in that cookie. It is unsigned because a planted value only repaints a page, and `__Host-` keeps a subdomain from
planting one. The auth host's shell takes the resolver as `createPageShell({ theme })`.

### 2g. A recovery code still reaches the app

**A sign-in finished with a recovery code shows the repair page first, then continues to the app.** The step-up lands on the factors page
([`AUTH_FLOWS.md` §9d](./AUTH_FLOWS.md#9d-a-code-lands-on-the-repair-page)) carrying its return-to as `next`, so the app's `/authorize` request is
not lost. Its "Continue to {name}" button reads the client as §2c does.

## 3. The back channel runs over a service binding

**Every call from an app to the auth host is a Workers RPC call over a service binding, never the public internet.** A call crosses no HTTP layer,
so it carries no header, cookie or body for the auth host to parse.

<!-- rule:forge-auth-back-channel-binding-only --> A leaked client secret is useless to anyone without code running in the same account.

**The host passes its own `WorkerEntrypoint` in**, because forge imports no `cloudflare:workers`
([`LIBRARY_ARCHITECTURE.md` §1d](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1d-web-apis-only-in-runtime-code)).

**Each call authenticates the client with its id and a 256-bit secret before anything else is read.** The auth host stores only the secret's
SHA-256, as the token store does ([`AUTH_FLOWS.md` §10](./AUTH_FLOWS.md#10-personal-access-tokens)), in two slots so a new secret deploys before the
old one goes. The size is [`SECURITY_HARDENING.md` §8](./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret)'s rule.

**Every call answers a result with one stable error code, never a throw**, because a thrown error loses its type over RPC.

**Each side reads what crosses the binding through a schema.** The two deploy separately, so either may run a version the other was not built
against. An app counts an unparsable result, or one still unsettled at its own deadline, as the auth host being down (§6).

**`revoke` ends the app's child, or with `scope: "parent"` the parent and every app's child of it.** It acts only through a child the calling client
holds, so no app can end a parent it holds no child of.

<!-- rule:forge-auth-revoke-false-not-signout --> `revoked: false` means no held child matched, so the parent may still be live (§5).

## 4. Each app holds a child session

**The session on the auth host is the parent, and each app holds a child of it.** The app mints its own session token and sends only its SHA-256, so
the token never leaves the app ([`AUTH_FLOWS.md` §7](./AUTH_FLOWS.md#7-sessions-and-security-events)).

**A child resolves only for the client that holds it, and only while its parent is live.** A child has no expiry of its own, and the back channel
judges the parent by the auth host's own session bounds ([`AUTH_MOUNTING.md` §5](./AUTH_MOUNTING.md#5-what-mounting-costs-you)).

**Step-up and the idle lifetime are the parent's**, so one step-up covers every app in that browser and activity in any one keeps them all alive. An
app that needs a fresher step-up asks for one (§5).

**The app's guards are the embedded ones, unchanged.** Its session store resolves over the binding, so every guard in
[`AUTH_MOUNTING.md` §2](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards) reads it as a local one. An app's administrator is a user whose
grant carries the role `admin`.

**The security record names no client, and the admin pages write no security event.** Every security change happens on the auth host, so the record
of [`AUTH_FLOWS.md` §7](./AUTH_FLOWS.md#7-sessions-and-security-events) is the same in both modes. An app's registration or a grant is the fleet's
configuration, not a change to the account, so it records a client event (§11).

## 5. Step-up and sign-out act on the parent

**An app asks for a step-up by sending `max_age`, its own window in seconds, to `/authorize`.** The step-up lands on the parent, so every app sees
it (§4).

**`requireFreshStepUp` hands its own `onRefuse` the refusal and its `returnTo`, so an app may answer on its own page.**

**Signing out of an app deletes that app's child only, and `createAuthRelying` therefore signs out globally by default.** An app-only sign-out is
undone by the next `/authorize`, which reuses the parent session silently.

**`signOut: { global: "back-channel" }` revokes the parent over the binding and answers in place.** A revoke that answers `revoked: false`, or
fails, falls back to the auth host's `/signout`. A failed revoke keeps the app's session, because its child may still resolve, so the sign-out fails
closed rather than answering success over a live parent.

**Signing out at the auth host's `/signout` deletes the parent, and every child goes with it.** Revoking a grant deletes every child that user holds
for that client.

## 6. An app resolves live and fails closed

**An app resolves the session over the binding on every request, and may cache it for `cacheMs`.**

<!-- rule:forge-auth-relying-cache-ceiling --> That bound is how long a revocation can lag. An app's own sign-out evicts only its own isolate's
cache, so `cacheMs` stays the bound everywhere else.

<!-- rule:forge-auth-relying-outage-503 --> Signed in past `cacheMs` would be a guess too, so a central-mode app holds to the rule
[`AUTH_FLOWS.md` §2c](./AUTH_FLOWS.md#2c-where-a-resolution-sends-the-visitor) applies to a failed D1 read.

**A public page that shows who is signed in fails closed too.** A signed-in visitor's page behind `resolveSignedIn()` answers 503, while an
anonymous visitor holds no token and never reaches the back channel.

## 7. Deletions are pulled from a tombstone feed

**An app's tables keep the user's id as a plain `user_id`, with no foreign key to any auth table**, because the accounts live in another database.

**An `AFTER DELETE ON auth_users` trigger in `@y-core/forge/auth/schema.sql` writes each tombstone.** The database writes it, so every path that
deletes an account writes one. A trigger belongs in the file that declares its table, so the base schema holds the log.

**Each app pulls the feed from its own cursor, and the auth host never calls an app.** Any enabled client reads the whole feed, because the feed
hands out only an id and an instant, never the administrator the log names, and every client is code the operator deployed behind the binding.

**The purge removes tombstones older than `AUTH_USER_TOMBSTONE_TTL_MS`.**

<!-- rule:forge-auth-tombstone-purge-keeps-newest --> A tombstone's `seq` is the rowid. Deleting the newest would let the next tombstone reuse a
`seq` at or below an app's cursor, and that app would never see the deletion.

<!-- rule:forge-auth-deletion-gap-reported --> A cursor reported caught up would skip the deletions the purge took, and the app would keep those
users' rows for good. After a restore of the auth host the feed hands out the same `seq` values again, even to the same user, so the app's cursor
also holds the instant of the deletion it stands on.

**The recovery from a gap is a full reconcile against `userExists`, then `markAuthDeletionGapReconciled`**, which moves the cursor back after a
restore. An outage is never a `false`, so a user the app could not ask about keeps their rows. The kit moves the cursor only when the app's
`reconcileGap` resolves `true`.

**A deleted account's session cached in an app resolves for at most `cacheMs` in each isolate**, because a pull evicts nothing from any cache.

## 8. Central mode signs no token

**Forge is no public OIDC provider.** Central mode holds no signing key, and an access token names no audience.

<!-- rule:forge-auth-no-oidc-provider --> Every check is a live call over the binding (§6), so nothing needs to be verified offline.

**An app of a third party, or in another Cloudflare account, is out of scope.** It has no binding to call, and serving it would need a signed token.
That needs an asymmetric key, which [`CRYPTOGRAPHY.md` §4](./CRYPTOGRAPHY.md#4-rules-for-a-new-primitive) refuses, so a future need for one starts a
fresh decision.

## 9. Passkeys are bound to the auth host's name

**The passkey RP ID is the auth host's own hostname, not its registrable parent.** The apps sit on several registrable domains, so a parent RP ID
would cover only some of them. It would also let every other host under that parent run ceremonies against these credentials.

**Changing the RP ID strands every passkey made under the old one**, because a passkey is bound to the RP ID it was made under.

## 10. Every page declares its form destinations

**Each central-mode page lists in `form-action` every origin its forms may end on, by
[`SECURITY_HARDENING.md` §2h](./SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination)'s rule.** The chains and who declares each:

| Chain | Declared by |
| --- | --- |
| 1. An app's global sign-out, 303 to the auth host's `/signout` | `createAuthRelyingGuards` (the kit's `contribution`) |
| 2. The auth host's sign-out confirm, 303 to the client's post-logout URI | The confirm page, once the URI matched the client's registration |
| 3. A sign-in or sign-up verify, 303 to `/authorize`, 302 to the client's `redirect_uri` | `auth/web`, whenever the return-to resolves to a client (§2c) |
| 4. An app form to a `requireAuth` route with no session, via `/auth/signin` | `createAuthRelyingGuards` |
| 5. The same form with a step-up owed, via `/auth/step-up` | `createAuthRelyingGuards` |

`src/auth/relying/form-action.browser.ts` pins the chains with script disabled; WebKit's run of chains 1 and 2 is not pinned, because Playwright's
WebKit closes the context on the confirm page's cross-origin 303.

The return links of §2e are navigation, not forms, so they add nothing.

**An htmx submission is outside `form-action`, so the no-script path decides.** htmx navigates from script on `HX-Redirect`, which no `form-action`
check sees. A page that works without script works under htmx too, and the reverse does not hold.

## 11. Every client, grant and invitation write is recorded

**Every write that changes a client, a grant or an invitation records one `auth_client_events` row**, and a repeated or stale submission that asks
for what is already held records none and moves no stamp. The exceptions are removals, named below. The table is `auth/issuer`'s own, because a
client write has no subject account and `auth_security_events` holds a row per account. `user_id` and `admin_id` are soft references, so the record
outlives the account and the administrator it names. A `NULL` `admin_id` means no administrator acted.

**An event row holds no secret, hash, URI or address**, only that one changed. An invitation's event therefore names the client and the
administrator, and only its claim names an account.

**A claim records no administrator**, because none acted at that moment. The event of the invitation names who made it. A grant given or removed
directly that takes an invitation with it records the canceled invitation beside its own event.

**`purgeAuthClientEvents` and `purgeAuthClientInvitations` are not part of `purgeAuthEphemera`**, because `auth/stores` sits below `auth/issuer` and
cannot name an issuer table. An auth host schedules all three.

**Account deletion and expiry record no event.** A deleted account takes its grants, and the invitations to its verified address (§2b), without one,
because the tombstone already records the deletion (§7). The purge deletes an expired invitation without one, because its expiry already ended it.
An invitation's event can therefore stand with no claim or cancellation after it.

## 12. The auth host builds the admin console

**`AuthWebOptions.console` puts the admin pages under one navigation bar and adds what only the auth host can read.** `createAuthIssuerConsole`
builds it, for the reason `journey` arrives as an option (§2c), so an embedded app carries neither the bar nor an app column. Without it the admin
pages stand alone.

**The overview, session and activity pages read across the whole deployment**, so they are `auth/issuer` pages under the `admin.users` guards, not
`auth/web` ones. None of them has a write of its own.

**A session is listed and counted only where a resolve would admit it.** The console store therefore takes its bounds from the resolver the pages
use, as the back channel does. A filter by app chooses which browsers are listed, never what ending one reaches.

**Activity is three logs, not one merged list.** Events page on a time-ordered id and deletions on `seq` (§7), so they share no cursor. An
account that is gone is shown by its id in the app and deletion logs, and an administrator who is gone in all three. The accounts log keeps nothing
of a deleted account, whose events go with it ([`AUTH_FLOWS.md`](./AUTH_FLOWS.md#7-sessions-and-security-events) §7).

**The frame wraps a full page only.** An htmx fragment never carries it, and neither does `/admin/elevate`, whose visitor is not an administrator
yet.

**A page whose read fails answers `503`**, never an empty section, because an administrator would act on "no sessions" as a fact.

**An account's apps are its grants.** An open app admits an account that holds none and writes the grant at its first sign-in (§2b), so an empty
list never means locked out, and the page says so.

**Ending a session ends the whole browser session**, on the auth host and in every app under it (§4). Keeping one person out of one app is a change
of access instead (§2b), and the page says so beside the sessions.
