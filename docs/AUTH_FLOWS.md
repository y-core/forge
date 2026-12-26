---
title: Auth Flows
description: "What each auth flow does once mounted — signup, sign-in, factors, email change, admin, sessions, recovery — and this release's limits."
audience: consumer
defers:
  - docs/AUTH_MOUNTING.md
  - docs/AUTH_CENTRAL.md
  - docs/NAMESPACES.md
  - docs/FORGE_ERRORS.md
  - docs/UI_CLIENT_RUNTIME.md
  - src/auth/README.md
---

# Auth flows

A visitor is whoever is at a page, signed in or not. A user is the holder of an account.

## 1. Sign-up challenges an address, never refuses it

**An address that already has an account is challenged, not refused.** "That email is taken" is the account-enumeration answer this flow exists not
to give, and a code sent to the real owner is harmless. Both branches issue a real challenge after the response, so their timing matches.

**A code is bound to the browser that asked for it**, so knowing an address is not enough to spend or cancel the owner's pending code. The
account-wide budget is §8a.

**An account whose address never answers is deleted**, because sign-up writes an account for any address it is given. The purge spares an unverified
administrator, whom the last-admin guard (§6) counts.

## 2. Sign-in is a request, then a verification

**An address with no account gets a decoy**: the same token work and the same response, so the two cases differ neither in timing nor in what comes
back. Delivery is the one step the decoy skips, because matching it would mail an address nobody asked about. The decoy's write fails on the foreign
key and is logged only at `debug` under `storage/db`, so keep that level off in production.

### 2a. What each requirement demands

**The emailed code is the only way in.** Only `email-otp` identifies a visitor; the authenticator app and the passkey are second factors (§3b). The
developer sets each offered second factor mandatory or optional, for every user alike: there is no "any one of the user's choosing" and no role
scoping.

| `requirement` | What it demands of a user |
| --- | --- |
| `"mandatory"` | A confirmed factor of this kind. A user without one owes its enrollment before reaching anything else. |
| `"optional"` | Nothing. A factor of this kind the user did add is still asked for at every sign-in. |

**The minimum is read per factor.** A mandatory kind's last confirmed factor cannot be removed, and an optional kind's can (§3c). Recovery codes
count toward neither (§9c), and only the administrator's reset goes below it (§9e). An optional factor is added only from the account pages, because
the enrollment pages open only for an owed kind.

### 2b. What the visitor is told

**The notices are a closed set: unavailable, throttled, or that did not match.** Every other reason folds into "that did not match", because telling
them apart is the enumeration oracle the decoy closes. The unredacted reason is for logs and branching
([`FORGE_ERRORS.md`](./FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases) §1c).

**On the primary path, throttled and locked fold in too, status included.** A known address answering differently from an unknown one gives the same
membership answer, so the folded reason keeps the `422` of an unrecognized code. A request for an account whose emailed codes are locked answers
what every request answers (§8a).

**A step-up keeps the true reason**, because only a signed-in user reaches one, and no membership is left to leak. Being told to wait, or that a
method is locked or cannot be checked, makes the refusal comprehensible. Its statuses and `Retry-After` are
[`FORGE_ERRORS.md`](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e's.

### 2c. Where a resolution sends the visitor

**A resolution that is not `satisfied` is a successful sign-in, not a refusal**, so it redirects to a page rather than answering a 4xx.

<!-- rule:forge-auth-web-redirect-helper --> Any of those redirects can answer an htmx request. `fetch` follows a 3xx without telling htmx, so the
next page is swapped into the form and the address bar stays behind.

**The step-up mark lives on the session's D1 row, and a step-up moves the row onto a new token**, so a token read before it carries no mark. A fresh
sign-in marks the new row only where the resolution is `satisfied`, because proving the primary factor again proves nothing about the second.
Nothing compares factor kinds: a recovery-code step-up satisfies a demand as a passkey step-up of the same age does. Arriving at the verify page
mails nothing, because a cross-site navigation can trigger a `GET`. Such a navigation can end one kind of session: a stale sign-in that
still owes its first second factor (§9b).

**Confirming a mandatory enrollment marks the row too**, because it has just proved that factor, on a fresh proof (§9b). An enrollment from the
account pages does not, so a session cannot renew itself with a factor it just added.

<!-- rule:forge-auth-d1-outage-503 --> A redirect on an unknown demand loops, and a page drawn as though nothing were held offers what the minimum
would refuse. Code issuance runs after the response, for §1's equal timing, so its failures are logged and the page does not change.

## 3. Passkey ceremonies take two endpoints

**Each ceremony has two endpoints and a CSRF token for each**, because the app's CSRF policy binds a token to one path.

### 3a. Enrollment covers every owed factor

**Nothing is chosen, because every owed kind is enrolled**, in `offered` order. An owed step-up cannot be enrolled around (§9b), and enrollment
starts no session: it runs inside one an emailed code opened (§2c). **Registration offers only what the deployment can verify:** the configured
algorithms, `none` attestation and required user verification. A browser then never enrolls a key the account cannot sign in with, and forge
implements no other attestation format. **A settled user adds a passkey from the account pages, behind a fresh step-up the handler checks.** The
`account` group need not mount `require-fresh-step-up` ([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards) §2).

<!-- rule:forge-auth-origin-session-lives --> A request held open across a reset (§9e) or a sign-out would otherwise still change the account.

### 3b. A passkey never starts a sign-in

**A primary factor identifies the visitor, and a passkey identifies nobody**, so no configuration makes one start a sign-in. The sign-in page
renders no passkey trigger, and no discoverable endpoint answers.

<!-- rule:forge-auth-passkey-user-verification --> A passkey only ever runs as a step-up or an enrollment, and a fresh human gesture is the point of
one.

### 3c. Managing passkeys from the account page

<!-- rule:forge-auth-passkey-delete-owner-scoped --> The credential id arrives in a form field, so an ownership check left to the caller is one a
caller can forget.

**The store holds the second-factor minimum (§2a) in the batch that deletes.** Of two concurrent removals of a user's last two mandatory passkeys,
exactly one lands; a check in the page alone would admit both.

**Replacing the authenticator app in place is not a removal**, so the minimum never comes into it. The new secret overwrites the old row, so the
user never holds no second factor. Nothing changes until a code from the new app commits, so an abandoned replacement costs nothing.

**Every change to how the account steps up signs every other session out**, in the batch of the change and only where it landed. Otherwise a session
on a device this request cannot see keeps the access the change meant to end. What also signs out the acting session is §7.

### 3d. PRF output stays in the page

**The PRF output is handed to the page and nowhere else.** An app derives a key from it that its server never holds. It never reaches the server or
`PASSKEY_OUTCOME_EVENT`, whose DOM event bubbles to every listener.

<!-- rule:forge-auth-prf-by-output --> `prf.enabled` and `getClientCapabilities()` both misreport: an authenticator can claim PRF and return
nothing. A `null` output lets a page tell "this passkey has no PRF" from "nothing ran" before navigation tears it down. **Step-up salts are keyed
per credential and sent only for listed credentials**, because the browser throws on `evalByCredential` with an empty `allowCredentials` or a key
outside it.

## 4. Authenticator app (TOTP)

**TOTP is step-up only**: an authenticator app proves possession, not identity. **Opening either page writes nothing**; a `POST` creates the secret,
so a cross-site link cannot rotate it.

**A guess is spent before it is compared**, in the statement that admits it, so parallel attempts each spend one. A spent per-window budget reopens
after `lockoutMs`, so a run of typos is not a permanent lock; `MAX_LOCKOUT_MS` caps the window for the same reason
([`src/auth/factors/totp-app.ts`](../src/auth/factors/totp-app.ts)).

**Wrong codes also add up across windows, and a confirmed factor locks at `AUTH_FACTOR_GUESS_CEILING`.** The window bounds how fast a factor is
guessed, not for how long. The ceiling is a constant, because it is the bound that keeps the configurable budget safe. **The lock starts on the
first guess refused at the ceiling, never on the last one admitted**, because that guess may carry the right code. The lock does not lapse; the user
steps up another way (§9). An administrator's `clearLocks` counts a confirmed factor at the ceiling as locked, though no guess has started the lock
yet, because the user's next code would.

## 5. Email change takes two links

**The first link goes to the address the account already holds**, so whoever owns the current mailbox authorizes the move, not whoever holds the
session. Otherwise a stolen cookie moves the account to the thief's inbox and, with email-OTP as the primary factor, locks the owner out. An
unverified address has proved nothing, so the new address gets the only link.

**Only the second link moves the account, and it marks the new address verified.** Every verified address is then one that answered a link sent to
it; a single stage would make an unread mailbox a verified primary factor. The new address is never looked up before the mail goes out, because
"that address is taken" is the oracle sign-in refuses to give. The unique index refuses a collision at the move instead.

**The confirm link only reads; only its `POST` acts**, because mail scanners and prefetchers open a link before its owner does. The nonce store
makes the `POST` single-use. The token is encrypted, not merely signed, because a URL lands in history, `Referer`, link scanners and proxy logs.

**A newer request or a completed move retires every earlier link**, so an old mail cannot undo or repeat a change. The link is burned before the
address is written: a failure between the two costs the visitor a new link, never a change applied twice. **A completed move signs every session
out, the acting one included, and revokes every access token** (§10). The address is the account's identity, and the confirming browser need not be
one the account was signed in on.

## 6. Administrators manage accounts under guards

**An administrator cannot deactivate, demote or delete their own account**, which the last-admin guard misses where two admins exist. Search is
prefix-matched, so the unique index on `email_key` answers it rather than a table scan.

<!-- rule:forge-auth-last-admin-atomic --> Two concurrent demotions then leave one admin standing rather than none; the count the page displays is
never what a write is trusted against.

<!-- rule:forge-auth-acting-admin-atomic --> The guards ahead of a write read the role before the request body arrives, so a body held open past a
demotion would otherwise still land. The auth host's client, grant and invitation writes hold the rule too.

**A write that cannot be undone asks first, in a native `<dialog>`**: deleting an account, resetting its factors and ending all its sessions. The
visible button submits nothing, so where a browser cannot open the dialog the write is not made. Every form on these pages posts to its own route
without script.

**Deleting a user cascades through every forge row that names the account, and an app table's reference refuses it**, so the app's records go
first. An invitation names an address instead, and goes as [`AUTH_CENTRAL.md`](./AUTH_CENTRAL.md#2b-a-client-admits-invitees-or-anyone-signed-in)
§2b says. Forge keeps only a
tombstone of the user id, the time and the administrator who deleted the account, never its address. The administrator is empty where none acted, as
in the purge of unverified accounts, and the record lasts as long as the tombstone
([`AUTH_CENTRAL.md`](./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed) §7). An app that needs more writes it before the delete, to a
table with no reference to the user.

**Elevation claims the first administrator role**, which is why it is not admin-gated
([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards) §2). The no-admin count is re-read at write time, which stops two
simultaneous visitors becoming two first admins. The claim moves the session onto a new token, so the token held before it is never elevated.

**The claim needs an administrator approval first.** A wrong code and a failed challenge get the same `422` and copy, so a script cannot tell which
it must defeat. An approval lives in the session, not on the signed-in row, because an anonymous sign-up can be held behind one. Signing in or out
clears it. Ending a sign-in from elsewhere ends the approval only where the route also runs `require-auth`. How the approval is defined is
[`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#3-what-forge-does-not-ship) §3.

## 7. Sessions and security events

**A session row is keyed by the SHA-256 of its token**, so a read of the table or a backup opens no session. Revoking a session deletes the row,
which is how a change reaches a device the current request cannot see. The device is a coarse label from a fixed table; neither the user agent nor
an IP address is stored.

**An administrator cannot end their own sessions as an administrator**, because `/account/sessions` ends those and spares the acting one.

**A token that names no live row leaves the session cookie as it is**, and every request carrying it is anonymous. A step-up moves the row onto a
new token, so a request that overlapped it arrives with the old one. An answer that cleared that token would replace the cookie of the session just
verified. The dead token goes at the next sign-in or sign-out.

**Each sign-in, step-up and security change writes one `auth_security_events` row, in the batch of the change**, so a row exists exactly where its
change landed. It never holds an address, an IP address, a user agent, a code or a token. `AuthSecurityEventType` in
[`src/auth/types.ts`](../src/auth/types.ts) is the list. Rows expire and go with the account; an administrator's factor reset keeps them.

**The account holder is told about changes, not about sign-ins**; `AuthNotifiedEventType` is the list. An address change is told to the old address,
because the new one belongs to whoever moved the account. A lock on emailed codes is told by the `otp-unlock` message, which carries the unlock link
(§8a). A notice is best-effort, and the event row is the durable record. **A code accepted after at least `maxAttempts` wrong ones writes
`factor-guesses` and tells the holder**, so guessing below the ceiling stays visible though the count resets on success.

**Some changes sign out every session, the acting one included:** a completed address change (§5), a deactivation (§6) and the administrator's reset
(§9e). A factor change spares the acting session (§3c).

**A session, an access token and an address change are written only while the account is active**, and a sign-in by code only while its address is
still the account's. The write itself carries the condition, because a check before it leaves a gap in which a deactivation can land.

## 8. Limits in this release

- **Rate limiting is yours to configure, and forge ships no numbers.** The attempt budgets bound guesses against one identity, not requests across
  identities. An unlimited group leaves its outbound mail open to anyone ([`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#1-the-mount-in-order) §1).
- **No mutation is held across a re-authentication.** The visitor steps up and repeats the action.
- **Whether a synced passkey is acceptable is your policy.** Read `backupEligible` and `backedUp` off `CredentialStore` and decide.
- **Forge ships no federation provider.** One an app adds lists its origin in `formAction`, or browsers stop the submission
  ([`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination) §2h).
- **Under D1 read replication, a revocation can lag on another device** until its replica sees the delete
  ([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary) §1g).
- **A passkey step-up or a spent recovery code measures the app's wrong codes against `AUTH_TOTP_MAX_ATTEMPTS`**, not a configured `maxAttempts`.
  Neither path holds the authenticator-app factor's options.

### 8a. Emailed codes lock at an account ceiling

**Each browser's code has its own guess window, and the account's count bounds the attacker**, because a fresh browser gets a fresh window. The
values are the `AUTH_OTP_*` constants in [`src/auth/config.ts`](../src/auth/config.ts), and the arithmetic is asserted in
[`src/auth/stores/otp-state.test.ts`](../src/auth/stores/otp-state.test.ts).

**At `AUTH_OTP_GUESS_CEILING` the account is sent no new code.** The ceiling is a constant, and a store cap above it bounds the guesses one lock
admits, whatever the factor is configured with. The lock starts on the first request at the ceiling, never on a guess, so a correct code is never
recorded as a lock. That request mails a single-use unlock link in place of a code, and looks like any other (§2b).

**The unlock link opens a page, and only its button unlocks**, because a mail scanner opens a link before its owner does (§5). The token rides in
the query, never the path, because a request log records the path. The unlock signs nobody in.

**The ceiling trades an unbounded guessing attack for a lock an attacker can force.** Anyone who knows an address can lock its codes, each guess
behind a Turnstile solve. The owner is mailed each time and is one click from recovery. Success is therefore bounded by how often the owner unlocks,
not by how long the attack runs. **One account's codes share one cooldown and one pending cap, whichever browser asks**, so no number of sessions
sends more mail than one. An attacker who knows the address can hold either refusal on the owner's behalf; a rate limit on the sign-in group narrows
that.

## 9. Recovery never locks out or weakens an account

**No lost key, device or code may lock an account out, or let it in on less than it needed before.** Every way back passes through a second factor
the user still holds, except the administrator's reset (§9e).

| What was lost | How the user gets back in |
| --- | --- |
| The ring key an authenticator-app secret is sealed under | Step up another way, then replace the app (§3c). Restoring the key revives the old enrollment |
| An authenticator app locked by wrong codes (§4) | Step up with a passkey or a recovery code, which clears the lock, or ask an administrator (§9e) |
| The account's emailed codes, locked (§8a) | Answer the unlock link, then ask for a code. An administrator's clear-lock or reset also clears it |
| The phone or security key itself | Step up with a recovery code, then replace the factor from the repair page (§9d) |
| Every second factor and every recovery code | An administrator resets the account (§9e) |

### 9a. Choosing a factor at step-up

**The verify page offers every confirmed second factor and recovery codes**, and presents a named kind only if this user's resolution offers it. A
locked app is passed over for another held second factor, never for recovery codes, which are not one (§9c). A factor whose secret will not open
answers `unusable` and costs no guess, so restoring the key makes it work again
([`src/auth/README.md`](../src/auth/README.md#recovering-a-user-whose-factor-stopped-working)).

### 9b. A held factor is passed before any enrollment

**A user who owes an enrollment while holding a second factor or recovery codes passes one first.** Otherwise holding the mailbox would be enough to
enroll an authenticator of one's own. While an enrollment is owed, verify asks again once either window has passed, so the two never bounce a user.
**`purgeStaleTotpSecrets` is the ordinary way a user comes to owe an enrollment while holding a factor.** It runs only where the app is mandatory,
and drops a row only from a user holding another way to step up.

<!-- rule:forge-auth-last-verified-stamp --> The purge measures staleness by `last_verified_at`: left NULL, the first run drops every long-standing
user's factor; stamped on a merely spent guess, it reaches no one. **The enrollment pages take only an owed kind, and only on a fresh proof**,
checked in the handler. Without this, a stolen cookie could enroll the thief's own passkey or app while an enrollment is owed. A user who holds
nothing to step up with has only the sign-in as proof, so a stale one ends the session and is never renewed in place.

### 9c. Recovery codes sit beside second factors

**Recovery codes are required beside the second factors and are not one of them**, because a lost device would otherwise lock its users out. They
pass a step-up, but no minimum counts them (§2a). **Codes are issued only to a holder of a confirmed second factor, on a fresh step-up the handler
checks.** Otherwise holding the mailbox would mint a way past the second factor. The handler uses the guard's configured window, never one of its
own. A user may briefly hold a second factor without confirmed codes, between enrollment and saving the first set; such a user recovers through the
administrator (§9e).

**A new set replaces the old one only when the user confirms saving it**, so a set never saved costs nothing. The confirmation names the set the
page showed, so a set staged since in another tab is refused rather than confirmed unseen.

<!-- rule:forge-auth-recovery-codes-no-file --> No endpoint ever serves the codes, so no log, cache or proxy holds them. Only each code's SHA-256 is
stored.

**Each code works once, and spending one revokes every access token** (§10), because a spent code is how a user takes an account back. Codes share
the app's guess window but never lock. A code is too long to guess, so a ceiling protects nothing.

<!-- rule:forge-auth-fixture-recovery-codes-confined --> **A derived code set is for a fixture alone.** Recovery codes exist to survive the loss of
the authenticator app, and a set derived from the app's secret falls with it. Whoever reads the secret off a lost phone holds the codes too, so a
real account's set comes from the factor's random mint.

### 9d. A code lands on the repair page

**A step-up by recovery code always lands on the account's factors page**, carrying the original return path as `next`. The repair is the next thing
the user sees, because the code was spent on getting in ([`AUTH_CENTRAL.md`](./AUTH_CENTRAL.md#2g-a-recovery-code-still-reaches-the-app) §2g).

### 9e. The administrator's reset is the last resort

**The clear-lock control lifts a lock and keeps every factor**, for a user who was locked out rather than lost the factor. **The reset deletes every
factor, recovery code and session, revokes every access token, and clears the emailed-code lock, in one batch.** It is the one path below the
second-factor minimum, and the one that lets an account in on less than before. The user signs in on the mailbox alone and enrolls each mandatory
kind, which is why the reset takes an administrator. An administrator cannot reset their own account or clear its locks.

## 10. Personal access tokens

**There is no timing-safe compare, and none is missing.** A token is looked up by the SHA-256 of the whole token. Lookup time therefore tells an
attacker about the hash of a value they chose, and nothing about a token they do not hold. **Every token is revoked in the batch of a confirmed
address change, a spent recovery code, a deactivation or the administrator's reset.** A token stolen before the change would otherwise outlive it,
and one a deactivation left live would work again on reactivation. The change's own event and notice stand for the revocation.
