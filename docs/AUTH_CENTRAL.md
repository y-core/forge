---
title: Auth Central
description: "Central mode: one auth host signs every app in — the two channels, child sessions, step-up and sign-out, failing closed, deletions and the RP ID."
audience: consumer
---

# Auth central mode

> Owns what central mode does once mounted: how one Worker, the auth host, signs every app in, the code-with-PKCE front channel (§2) and its
> popup sign-in (§2a), the service-binding back channel (§3), the child session each app holds (§4), step-up and sign-out (§5), how an app
> fails closed (§6), the deletion feed (§7), why no token is signed (§8), and the passkey RP ID (§9).
>
> Reader: a developer who runs an auth host or an app in central mode and needs to know what each flow does across the two, or who reviews a
> change to one.
>
> Defers to: [`AUTH_FLOWS.md`][af] for every flow the auth host runs and the limits this release carries;
> [`AUTH_MOUNTING.md`][am-9] §9 for the two mounts; [`NAMESPACES.md`][n-5h] §5h for the `auth/issuer` / `auth/relying` split and the one-way edge.

---

## 0. Quick Reference

- §1 Central mode authenticates every app from one Worker: opt-in, the terms, the two subpaths, and each mode's schema
- §2 The front channel is a code with PKCE: `S256` only, an exact `redirect_uri`, `state` and `iss` checked, a 60-second code
- §2a A sign-in may run in a popup: why not a frame, the mode bound to `state` in the app's cookie, the payload-free `BroadcastChannel` signal,
  the full-page fallback, and the ratified fail-open of a forged signal
- §3 The back channel runs over a service binding: Workers RPC to an entrypoint with no `fetch`, a two-slot client secret, results not throws
- §4 Each app holds a child session: the app's own token, client-scoped resolve, every lifetime on the parent, no client on events
- §5 Step-up and sign-out act on the parent: the app's `max_age` window, an app's sign-out, the global sign-out, and grant revocation
- §6 An app resolves live and fails closed: the `cacheMs` bound and the 503
- §7 Deletions are pulled from a tombstone feed: the soft `user_id`, the trigger, the app's cursor, the 90-day window and its gap, and a
  deleted account's cached session
- §8 Central mode signs no token: no public OIDC, no ID token, JWKS, signing key or audience, and what reopening it takes
- §9 Passkeys are bound to the auth host's name: why the RP ID is the host, and why it never changes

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

**The auth host shall accept only the `S256` challenge method.** `plain` sends the verifier itself through the browser, which is the value PKCE
exists to keep out of it.

**The `redirect_uri` shall equal one the client registered, character for character.** A prefix or a pattern match lets an attacker pick a URL
under the registered one that leaks the code to them.

**A visitor with a grant is sent to the `redirect_uri` with a code, the `state` and the auth host's `iss`.** The app shall check the `state`
against the one it sent and the `iss` against the auth host it uses before it redeems the code. The `state` ties the answer to the browser that
asked, and the `iss` stops a code from another issuer being redeemed here. A visitor without a grant sees an access-denied page on the auth host
and is not redirected.

**A code is single-use and lives `AUTH_CODE_TTL_SECONDS` (60 seconds), in `auth_challenges`.** A second redemption of the same code fails, and
so does one after that lifetime.

### 2a. A sign-in may run in a popup

**An app may run the same front channel in a popup, so its page stays in view, dimmed, while the visitor signs in on the auth host.** The app
mounts `GET /signin/popup` beside `GET /signin` and hand-renders the `auth-signin-popup` scope that `@y-core/forge/auth/client` drives. The
full-page sign-in stays the default, and it is also the fallback when the browser blocks the popup.

**A sign-in shall never run in a frame.** The auth host answers every page with `frame-ancestors 'none'` and `X-Frame-Options: DENY` against
clickjacking. A framed auth host's `__Host-session` would be a third-party cookie, which browsers block or partition. A passkey ceremony in a
cross-origin frame needs a permissions-policy grant from the app, and browser support for one is uneven. A frame also hides the address bar
from the person signing in, which RFC 8252 advises against. A popup keeps the auth host's own origin, and with it the passkey RP ID (§9).

**The auth host keeps its COOP `same-origin`, and changes nothing for a popup.** `/authorize` takes no `display` or `prompt` parameter, and the
`redirect_uri` shall still match the registration exactly (§2). So the mode is not sent to the auth host at all. The app keeps it in its own
pending sign-in cookie, in the same value as the `state` its callback must match. A callback therefore runs in the mode its own start chose,
and no request can choose another.

**The callback signals the opener over a same-origin `BroadcastChannel`, with no payload.** COOP cuts the opener's handle on the popup once the
popup reaches the auth host, so `window.opener` and `postMessage` are gone. A popup-mode callback that succeeds answers a page whose
nonce-carrying script posts `{ kind: "signed-in" }` on `forge:auth-signin-popup` and closes the window. Where the browser refuses to close it, the
page tells the visitor they may close it and links to `next`. Every refusal keeps its plain answer (§2), and nothing is posted for one. The
opener's controller closes its dialog and dispatches `auth-signin-popup:outcome`, whose default for `signed-in` reloads the page.

**One pending sign-in per browser decides every race, and none fails open:**

| Sequence | Result |
| --- | --- |
| A popup sign-in starts, then a full-page one in another tab | The popup's callback is refused with 400 and posts nothing; the full-page sign-in lands |
| A full-page sign-in starts, then a popup one | The full-page callback is refused with 400; the popup's lands and signals every opener on the origin |
| Several openers each start a popup | The latest start wins. Its signal reaches every opener, which is correct: the browser is signed in |
| A forged or replayed callback | Refused on its `state` before the code is spent (§2); the mode comes only from the app's own cookie |

**A forged signal is a ratified fail-open.** Any script on the app's origin can post `{ kind: "signed-in" }` and make a pending opener reload or
dispatch its outcome. That degrades presentation only: the session is set by the callback alone, every route still decides access through its
guards, and script on the app's origin already owns the session. The surface is outside the security boundary, as
[`BOUNDARIES.md`][b-5c] §5c requires.

## 3. The back channel runs over a service binding

**Every call from an app to the auth host is a Workers RPC call over a service binding, never the public internet.** The app holds the binding
as `AUTH`, bound to a named `WorkerEntrypoint` on the auth host, and makes each call as one of its methods. A call crosses no HTTP layer, so it
carries no header, cookie or body for the auth host to parse.

**The back channel shall be served only over the service binding, so its entrypoint has no `fetch` handler.** Nothing reaches the entrypoint
over HTTP, and the auth host's public Worker serves no back-channel route, so a request to the auth host is refused even with a valid client
secret. A leaked secret is therefore useless to anyone without code running in the same account.

**The auth host declares the entrypoint, and forge supplies what each method delegates to.** forge imports no `cloudflare:workers`
([`LIBRARY_ARCHITECTURE.md`][la-1d] §1d), so the host's own class hands each call, with its `env` and `waitUntil`, to the service
`createAuthBackChannelService` builds.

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

**The auth host's admin pages record no security event.** Registering an app, issuing or retiring its secret, disabling it, and granting or revoking
access each write no `auth_security_events` row and name no acting administrator. That record is the account holder's own: it shows a user what
changed about their account's security ([`AUTH_FLOWS.md`][af-7] §7), and an app's registration or a grant is the fleet's configuration, not a change
to the account. An operator who wants an audit trail of these writes logs them from the admin group's own middleware.

## 5. Step-up and sign-out act on the parent

**An app asks for a step-up by sending the browser to `/authorize` with `max_age` set to its own step-up window, in seconds.** The auth host
demands a step-up on the parent unless the parent's last one falls inside that window, then returns a new code. `max_age=0` demands a fresh
ceremony every time. The step-up lands on the parent, so every app sees it (§4).

**Signing out of an app deletes that app's child only.** The visitor stays signed in to the auth host and to every other app.

**Signing out at the auth host's `/signout` deletes the parent, and every child goes with it.** This is the one way to sign a browser out of every
app at once.

**Revoking a user's grant deletes every child that user holds for that client.** The user is signed out of that app on every browser, and stays
signed in to the others.

## 6. An app resolves live and fails closed

**An app resolves the session over the binding on every request.** A revoked session or grant is therefore seen on the next request.

**An app may cache a resolved session for `cacheMs`, which shall not exceed 30 seconds.** That bound is how long a revocation can lag in the app.

**An app's own revocation evicts the session from the cache of the isolate that made it.** A sign-out and a re-sign-in each evict the child they
revoked once the revoke settles, whatever its outcome. Every other isolate may serve that session until its own entry lapses, so `cacheMs` stays
the bound.

**If the auth host cannot answer, the app shall answer 503.** It never treats the visitor as signed out, and never as signed in past `cacheMs`.
This is the rule [`AUTH_FLOWS.md`][af-2c] §2c applies to a failed D1 read.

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
the rows of each the auth host answers does not exist, and then writes `oldest - 1` to `last_seq` in `auth_deletion_cursor`. An outage, a refusal or
an unreadable answer is a failure and never a `false`, so a user the app could not ask about keeps their rows and the cursor waits for the next
attempt. Every tombstone below `oldest` was written before the gap was reported, so the reconcile sees its account as gone. Every tombstone from
`oldest` on is still in the feed, and the next pull hands it over. An app that holds no user rows yet has nothing to reconcile and writes the cursor
alone.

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

[af]: ./AUTH_FLOWS.md
[af-10]: ./AUTH_FLOWS.md#10-personal-access-tokens
[af-2]: ./AUTH_FLOWS.md#2-sign-in-is-a-request-then-a-verification
[af-2c]: ./AUTH_FLOWS.md#2c-where-a-resolution-sends-the-visitor
[af-7]: ./AUTH_FLOWS.md#7-sessions-and-security-events
[am-2]: ./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[am-5]: ./AUTH_MOUNTING.md#5-what-mounting-costs-you
[am-9]: ./AUTH_MOUNTING.md#9-central-mode-one-auth-host-for-every-app
[b-5c]: ../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception
[c-4]: ./CRYPTOGRAPHY.md#4-rules-for-a-new-primitive
[la-1d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1d-web-apis-only-in-runtime-code
[n-5h]: ./NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
