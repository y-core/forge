---
title: Auth Mounting
description: "Why forge's auth capability mounts as it does: order, guard groups, unshipped seams, store contracts, session costs, embedding, key rotation, Turnstile and central mode."
audience: consumer
defers:
  - src/auth/README.md
  - src/auth/web/README.md
  - docs/AUTH_FLOWS.md
  - docs/AUTH_CENTRAL.md
  - docs/ROUTING_AND_MIDDLEWARE.md
---

# Auth mounting

## 1. The mount, in order

**One order works: the session, then the `csrf` policy, then `globals`, then the guard groups, then the routes.** `applyMiddlewareChain` produces it
with the chain's single `csrf` policy
([`ROUTING_AND_MIDDLEWARE.md` §3e](./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder)), and
[`src/auth/web/mount.test.ts`](../src/auth/web/mount.test.ts) is the whole mount.

**`createAuthGuards` recovers two CSRF refusals itself**, because a bare 403 strands the visitor. An expired sign-out token would leave the session
alive, and a stale sign-in or sign-up form names a session id another tab replaced. Every other refusal reaches the hooks in the order
[`FORGE_ERRORS.md` §3e](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) sets.

**Every store and the factor registry are resolvers, built per request**, because a store needs `c.env` and a passkey challenge binds this request's
session id. The guards and `resolveServices` share one `second` offering, or `requireEnrollment` refuses a page the flow calls settled.

<!-- rule:forge-session-single-mount --> The identity lives in the `auth_sessions` row that the session's token names, so one cookie-backed
`createAnonymousSession` serves anonymous and signed-in paths alike.

<!-- rule:forge-no-cookie-header-log --> Under cookie storage, the typed address stays readable in the signed cookie until sign-in completes. Forge
does not encrypt it, because the verify page prints it to the cookie's holder anyway. A log of `Cookie` headers would hold that address and the
session's bearer token.

**The cookie's `maxAge` covers the session's absolute lifetime**, because the idle touch writes only D1, and a shorter cookie ends an active session
before its row does. An idle bound shortened below the 20 hours that WCAG 2.2.1 exempts owes the visitor a warning before expiry and a way to
extend.

<!-- rule:forge-session-regenerate-on-privilege --> Sign-out deletes the row and destroys the whole session, so the next visitor on a shared device
gets nothing of the last one's. `signOut: { keepVisitorData: true }` keeps visitor data and still changes the id.

<!-- rule:forge-session-anonymous-on-worker --> `createSessionMiddleware` takes its storage eagerly, and a KV binding exists only per request.
`createAnonymousSession` resolves both from `env` and caches the result per `env`.

**`origin` and `rateLimit` are required, and forge picks neither.** Forge cannot know your origins, and a window right for the sign-in POST is wrong
for the admin console. `rateLimit` is keyed by group path, so the group table stays the one description of a group; how a keyless group spends is
[`SECURITY_HARDENING.md` §4e](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit).

## 2. The route groups and their guards

**`AUTH_ROUTE_GROUPS` in [`src/auth/web/routes.ts`](../src/auth/web/routes.ts) is the one table of groups, guards and media.** A nested group exists
only where its guards, its step-up exemption or its medium differ from its parent's, so "these routes answer JSON" is structure rather than a
comment. A group covers only its own map's direct leaves (§4), and a nested group inherits nothing, so it names every guard again.

**The elevation pair and the email-change confirmation skip their parent's gate on purpose.** The elevation pair carries `require-approval` instead
of `require-admin`: it creates the first administrator, so the claim belongs to whoever holds the administrator code, not to whoever posts first.
`account.emailChangeConfirm` carries no guard, because the mailbox authorizes it: the link opens in whatever browser reads the new inbox, often with
no session ([`AUTH_FLOWS.md` §5](./AUTH_FLOWS.md#5-email-change-takes-two-links)).

**`auth` and `auth.verify` carry `resolve-auth`.** On `auth`, it lets the sign-in and sign-up pages forward a signed-in visitor. On `auth.verify`,
it tells a sign-in's second half from an owed step-up; without it, `markAuthStepUp` never runs and the enrollment guard loops.

**`require-fresh-step-up` gates only state-changing methods, and only `freshStepUpMaxAgeMs: null` turns it off.** It stands between a long-lived
session and removing a factor, moving the address or changing a role, and a `GET` is not the action. The handlers measure the step-up too
([`AUTH_FLOWS.md` §3c](./AUTH_FLOWS.md#3c-managing-passkeys-from-the-account-page)).

## 3. What forge does not ship

Each item is a seam with a contract and no implementation; [`src/auth/web/README.md`](../src/auth/web/README.md) shows how to supply it.

| You supply | Why forge does not |
| --- | --- |
| An `AuthNotifier` | Forge ships the delivery contract and no mailer. |
| An `AuthDeferral`, such as `executionCtx.waitUntil` | Signup and sign-in return before the credential is issued; doing the work inline reopens the timing oracle that the decoy closes. |
| `confirmUrl` and `unlockUrl` | Both links are absolute, and forge does not know your origin. |
| A D1 binding and the applied auth schema | The package publishes `src/auth/schema.sql` and runs no SQL ([`DATABASE_MANAGEMENT.md`](./DATABASE_MANAGEMENT.md)). |
| A scheduled call to `purgeAuthEphemera` | An expired row is inert but stays, and nothing else deletes an unverified account or an expired security event. |
| The `AUTH_KEY` root | Each key meets [`SECURITY_HARDENING.md` §8](./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret), and rotating it is an ongoing obligation (§7). |
| An `Approval`, to claim the first admin through the page | The claim grants the administrator role, so with no approval or an empty code, both elevate routes answer a signed-in visitor 404. |
| `EmailOtpOptions.address` and `PasskeyFactorOptions.subject` | Each is a `UserStore` read, so the factor is built per request. |
| Session middleware: `createAnonymousSession` with `storage: "cookie"` | An action with no session throws rather than write an identity that nothing can read back. |
| A `csrf` policy on the chain | Without it, no auth form can mint a token. |
| The `auth/client` import before `resume()` | Without it, every passkey button renders and does nothing. |
| `AuthWebOptions.turnstile`, the `ui/client/htmx` import, its two key bindings and a CSP admitting Cloudflare's challenge | Every form that mails a code or spends a guess is challenged (§8), and forge holds none of your keys or policy. |
| The `@y-core/forge/auth/sources.css` import | `forge.css` does not scan the auth views. |
| A `ForgeIcon<AuthIconName>` | The views draw from your sprite. `AuthIconName` in [`src/auth/web/types.ts`](../src/auth/web/types.ts) is the only list of the names. |

### 3a. What a store of your own shall do

**A store decides its own rules, each in one statement or batch, and the caller checks none of them.** Each flow relies on that, so an adapter that
splits one reopens the race it closes. The rules are the cases of `describeAuthStoreConformance` in
[`src/testing/auth-stores.ts`](../src/testing/auth-stores.ts); run it against your adapter
([`src/testing/README.md`](../src/testing/README.md#holding-an-auth-store-of-your-own-to-its-rules)).

## 4. Why guards are wired separately from routes

**`register*` mounts handlers, and `createAuthGuards` wires the guards, both from `AUTH_ROUTE_GROUPS`.** A second copy of that table would drift,
and a drifted copy is an unguarded admin page that looks guarded. The public credential POSTs carry no identity, so they refuse a request that no
group admitted; `guards: false` is the opt-out for an app that guards them itself.

**Each stack mounts with `app.use` on its group's route patterns, not as route middleware.** A route registered at a guarded pattern outside
`register*` is then still guarded. Route middleware runs only after a method match, so an anonymous `PUT` to an admin path would get the 404 or 405
of [`ROUTING_AND_MIDDLEWARE.md` §1e](./ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url) instead of the sign-in redirect.

**Mounting the session middleware is yours.** `createAuthGuards` takes no `session` option, because an option can only be checked for presence, and
a middleware other than the mounted one would pass that check while protecting nothing.

## 5. What mounting costs you

**The session bounds are set for AAL1, not AAL2.**

| Bound | Default | Set with |
| --- | --- | --- |
| Absolute lifetime, from sign-in | `AUTH_SESSION_MAX_MS` | `sessionOptions.absoluteLifetimeMs` on `createAuthRequestServices` |
| Idle bound, from the last request | `AUTH_SESSION_IDLE_MS` | `sessionOptions.idleTimeoutMs`; `null` for none |
| How long a step-up satisfies a second-factor demand | `AUTH_STEP_UP_MAX_MS` | `stepUpMaxAgeMs` on the guards; `null` lasts the session |
| How recent a step-up a state-changing request needs | `AUTH_FRESH_STEP_UP_MS` | `freshStepUpMaxAgeMs` (§2) |
| The session cookie, from its last write | `createAnonymousSession`'s default `maxAge` | `maxAge`; at least the absolute lifetime (§1) |

Activity does not extend the absolute lifetime, because a stolen session could otherwise be kept alive forever. The defaults meet the 30 days NIST
SP 800-63B-4 allows AAL1; AAL2's 24 hours and one idle hour need the first two rows set.

**Set the bounds once, on `createAuthRequestServices`, and hand its resolver to the guards and to `createAuthBackChannelService`.** Its one store
per request sets a session's expiry and decides whether a request is signed in, so no second store can split the two.

## 6. Embedding an auth view in your own page

**`resolveAuthView` runs the same resolution as forge's own loader**, so an embedded view serves the same paths, CSRF token and refusals
([`src/auth/web/README.md`](../src/auth/web/README.md#placing-one-auth-page-inside-a-page-of-your-own)). Its failure channel is a `Response`,
because a node has nowhere to put a redirect, a 404 or a 503. The heading cannot be suppressed, because it is the accessible name of the surface.

**`guarded` is a claim that your route runs the page's guards.** `require-auth`, `require-admin` and `require-approval` are checked again against
what the admitting guard set on the context. The others are taken on trust: `resolve-auth` and a safe-method `require-fresh-step-up` admit every
request, and the enrollment guards would cost a registry round trip per render. The embedding route sits under the same `csrf` policy as the form's
action path, because the token is bound to that subject and path.

## 7. Rotating the key ring

**Every seal draws a random 96-bit nonce, so one key is good for fewer than 2^32 seals** (NIST SP 800-38D §8.3). The budget is spent per
`(kid, purpose)` subkey. A repeated nonce leaks the GCM authentication subkey, which forfeits forgery resistance for every message under that key.

**Rotate at 2^32 seals under any one purpose, or annually, whichever comes first.** Forge does not count seals: a Worker isolate is stateless, so
any count would reset silently. The calendar leg carries the obligation in practice, and a deployment that wants the seal bound enforced counts
seals in a durable store of its own.

<!-- rule:forge-cf-rotate-check-max-age --> The Worker keeps no record of when its selector last changed, and Cloudflare's deployment history does.
The calendar leg is therefore checked from a scheduled pipeline, where a failure becomes an alert.

**A retired secret stays in the ring until nothing is sealed under it.** For a token purpose, that is the longest TTL a token carries. A wrapped
TOTP secret has no TTL, so it is droppable only once `checkAuthKeysRetirable` answers true. Dropping one early costs each affected user a recovery
code and a replacement app, not the account ([`AUTH_FLOWS.md` §9](./AUTH_FLOWS.md#9-recovery-never-locks-out-or-weakens-an-account)).

**`purgeStaleTotpSecrets` bounds the wait, and runs only where `totp-app` is mandatory**, because where it is optional nothing asks a purged user to
enroll again. It takes the ring rather than a key id, because it deletes the complement of the active key, and a wrong id would take the live
enrollments.

<!-- rule:forge-cf-sync-secrets-create-only --> Cloudflare never returns a secret's value, so forge cannot tell whether an overwrite drops a key
that something still needs ([`CLOUDFLARE_TOOLING.md` §1d](./CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed)).

<!-- rule:forge-cf-adopt-absent-slot-only --> A key's id is derived from its bytes, so a pre-migration key in an empty slot opens everything sealed
under it. Adopting over a filled slot would drop the key that slot held.

<!-- rule:forge-cf-rotate-writes-inactive-slot --> The deployed Worker, not `wrangler.jsonc`, says which slot is safe to overwrite, because a
committed file can name a flip that never deployed.

<!-- rule:forge-cf-sync-deletes-only-undeclared --> An emptied slot is a key dropped too, so no pipeline deletes one unattended
([`CRYPTOGRAPHY.md` §7c](./CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard)).

## 8. Turnstile on the auth forms

**`AuthWebOptions.turnstile` is required, and challenges every auth form that mails a code or spends a guess.** Anyone who knows an address could
otherwise re-issue its code or lock its sign-in. A per-address or per-IP limit is no substitute: Cloudflare's binding counts per location and
approximately, and an IP is cheap to rotate. The forms are the keys of `AUTH_TURNSTILE_ACTIONS` in
[`src/auth/web/options.ts`](../src/auth/web/options.ts), and no option narrows them.

**Sign-out, the passkey ceremonies and every page behind `require-auth` are exempt.** Sign-out sends nothing, WebAuthn's user-presence check already
proves a person, and a signed-in page mails only notices to an address the account holds.

**It is a field of `AuthWebOptions`, not middleware.** That object reaches both the loader that renders the widget and the action that verifies it,
and a token is a form field ([`INPUT_VALIDATION.md` §1d](./INPUT_VALIDATION.md#1d-defineaction--the-schema-contract)). Forge names each form's
action and the token field, because a widget's `action` and the server's `expectedAction` work only as a pair
([`INPUT_VALIDATION.md` §4a](./INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha)). A refused token gets the challenge's own copy
rather than the field's, because the visitor typed nothing wrong
([`INPUT_VALIDATION.md` §4b](./INPUT_VALIDATION.md#4b-guard-refusal-shape-and-its-residual-oracle)).

**The covered forms submit over htmx**, because `challenge="submit"` holds the press at an htmx request, and each keeps its native `action`
([`UI_CLIENT_RUNTIME.md` §2h](./UI_CLIENT_RUNTIME.md#2h-turnstile--what-submit-mode-does-not-hold)).

## 9. Central mode: one auth host for every app

Choose central mode when apps in one Cloudflare account share one set of accounts; no service binding joins apps in different accounts
([`AUTH_CENTRAL.md` §1](./AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker)). The working mount is
`tests/fixtures/auth-central/`, driven by `tests/workerd/auth-central.workerd.ts`.

### 9a. Mounting the auth host

The auth host is an embedded mount plus the issuer's channels and admin pages ([`src/auth/issuer/README.md`](../src/auth/issuer/README.md)). **The
back channel entrypoint's export name is part of every app's binding**, so it stays fixed once an app binds to it.

### 9b. Mounting a central-mode app

An app keeps a user's id as a plain `user_id`, because the auth rows live on the auth host
([`src/auth/relying/README.md`](../src/auth/relying/README.md)).

### 9c. Registering an app with the auth host

Registering is [`src/tooling/auth/README.md`](../src/tooling/auth/README.md).

### 9d. Running both Workers locally and in tests

**Under `forge cf dev`, the auth host and each app run as separate processes, and neither sits in the other's `with`.** Wrangler gives a `with`
Worker no port, and forge arms only the primary, so an auth host there is unreachable and refuses the Turnstile testing keys
([`src/tooling/cf/README.md`](../src/tooling/cf/README.md#overriding-a-profile-in-forgesettingsjson)).
