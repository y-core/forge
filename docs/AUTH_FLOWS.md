---
title: Auth Flows
description: "What each auth flow does once mounted — signup, sign-in, factors, email change, admin, sessions, recovery — and this release's limits."
audience: consumer
---

# Auth flows

> Owns what each flow does once the capability is mounted — the credential each one issues, what the visitor is told, and where a resolution sends
> them. Owns what a user can see of their sessions and what an account's security record holds (§7), the limits this release carries (§8), and how
> an account recovers when a key, a device or a code is lost (§9), and how a personal access token is checked (§10). How central mode signs
> every app in from one Worker is [`AUTH_CENTRAL.md`][ac].
>
> A visitor is whoever is at a page, signed in or not. A user is the holder of an account.
>
> Reader: a developer who has mounted forge's auth and needs to know what each flow does for a visitor, or who reviews a change to one.
>
> Defers to: [`AUTH_MOUNTING.md`][am] for the mount itself — the builders, the guard table, the seams forge ships no implementation for, and
> embedding a single view; [`NAMESPACES.md`][n-5h] §5h for the `auth` / `auth/web` / `auth/client` split and the one-way edge;
> [`src/auth/README.md`][auth-readme] for how each of these is called, task by task; [`FORGE_ERRORS.md`][fe-5e] §5e for why resolution throws and
> operations return a `Result`; [`UI_CLIENT_RUNTIME.md`][ucr-3c] §3c for `resume()` and scope registration.

---

## 0. Quick Reference

- §1 Sign-up challenges an address, never refuses it: address in, code out, and when an unanswered account is deleted
- §2 Sign-in is a request, then a verification: the request/verify pair and what each second factor's requirement demands
- §2a What each requirement demands: one way in, each second factor mandatory or optional, and the minimum read per factor
- §2b What the visitor is told: the closed set of notices, the reasons folded into them, the status each answers, and a locked account's
  unchanged request
- §2c Where a resolution sends the visitor: the first owed enrollment page, step-up, or the return path, and a 503 for a failed read
- §3 Passkey ceremonies take two endpoints: a CSRF token for each, and the contract the browser half reads
- §3a Enrollment covers every owed factor: offer order, the registration ceremony, the pending-enrollment gate, and the account's own ceremony
- §3b A passkey never starts a sign-in: no configuration offers it as primary, and the step-up it runs instead
- §3c Managing passkeys from the account page: a mandatory kind's last factor stays, replacing the app in place, which changes end other sessions
- §3d PRF output stays in the page: never posted, judged by a real result, salted per credential
- §4 Authenticator app (TOTP): the begin step, the secret, the URI, and the confirm step
- §5 Email change takes two links: the two sealed links, the stage each one carries, and the confirm route forge mounts
- §6 Administrators manage accounts under guards: the user pages, the last-admin guard, and the first-admin bootstrap
- §7 Sessions and security events: the session list, what each event row holds, who is told, and how long rows are kept
- §8 Limits in this release: what does not work yet, stated plainly
- §9 Recovery never locks out or weakens an account: what the user sees, and the way back from each loss
- §9a Choosing a factor at step-up: every confirmed second factor is offered, a locked app is passed over, and the URL names the one presented
- §9b A held factor is passed before any enrollment: why an owed enrollment waits for a step-up, and the purge that keeps it rare
- §9c Recovery codes sit beside second factors: who may be issued them, shown once with a download, copy and print, the staged set, single use
- §9d A code lands on the repair page: what a step-up by recovery code shows the user
- §9e The administrator's reset is the last resort: the clear-lock that keeps every factor, what the reset clears, and why it is the one path
  below the minimum
- §10 Personal access tokens: why a bearer token is checked with no timing-safe compare, and what revokes every token a user holds

---

## 1. Sign-up challenges an address, never refuses it

`defineAuthRoutes`' `signupSubmit` takes one field: an address. The address is normalized, and the response is a 303 to `verify.show` with the
address kept in the session — never in the URL, which lands in history, `Referer` and proxy logs.

**The sign-up form has a schema of its own.** `createAuthSignupSchema` reads the same single field as `createAuthSigninSchema` today. It stays
separate so that sign-up can take a field sign-in does not, without changing the sign-in form.

**An address that already has an account is challenged, not refused.** "That email is taken" is the account-enumeration answer this flow exists not
to give, and a code delivered to the address's real owner is harmless. So both branches issue a real challenge, both render the same page, and the
timing is the same because the issue is deferred either way.

The credential is the primary factor's: the visitor is emailed a short-lived code (`AUTH_OTP_DIGITS` and `AUTH_OTP_TTL_MS` in `src/auth/config.ts`).

**The code is stored only sealed, in `auth_otp_state`, and bound to the browser that asked for it.** Each code is keyed by the account and the
SHA-256 of a random value the requesting browser's session keeps, and holds the sealed token the code is checked against. A guess from any other
browser matches no code and spends nothing. Asking from another browser gives that browser a code of its own and leaves the first browser's code
working, so knowing an address is not enough to cancel the owner's pending code. The guess window is the browser's and lives on its code's row, so
another browser's wrong guesses spend none of its window; they refuse it only as §8 bounds, once the account's count reaches the ceiling. The
cooldown and the count of wrong guesses are the account's and live in `auth_otp_budget` (§8).

**An account whose address never answers is deleted.** Sign-up writes an account for any new address it is given, so `purgeAuthEphemera` deletes one
still unverified `AUTH_UNVERIFIED_USER_TTL_MS` after it was created. It spares an administrator: the last-admin guard (§6) counts an unverified
admin, so deleting one would leave a deployment with none through a write the guard never saw. Accounts go last, so an app table's foreign key that
refuses their delete costs only the accounts: the report names `users` in `blocked` ([`src/auth/README.md`][auth-readme]'s "Clearing expired
challenges, nonces and sessions").

---

## 2. Sign-in is a request, then a verification

Sign-in is a request and a verification, and they are separate requests. `defineAuthRoutes`' `signinSubmit` defers the issue and redirects to
`verify.show`; `verify.submit` completes it. **An address with no account gets a decoy** — the same token work, the same shape of response, nothing
delivered — so the two cases cannot be told apart by timing or by what comes back. The delivery is the one step the decoy does not match,
because matching it would mean mailing an address nobody asked about.

**The decoy's write fails, and nothing at the default log level says so.** `auth_otp_state.user_id` references `auth_users`, and the decoy's user
id names no row, so where D1 enforces foreign keys its batch is refused. The sign-in flow logs only a thrown issue, and the D1 client records a
failed statement as `d1.query` at `debug`, below the `warn` its default logger keeps. A deployment that keeps `debug` for `storage/db` sees one
failed `d1.query` per unknown-address sign-in and none for a known one, so keep that level off in production.

A request for a deactivated account is still challenged, so its owner is mailed a code that completion will refuse. Completion refuses a
deactivated user at the same point it refuses an unknown one, and on success resolves the offered factors before deciding where the visitor goes.

### 2a. What each requirement demands

**The emailed code is the only way in.** `AuthFactorsOptions.primary` takes a factor that identifies the visitor, and only `email-otp` does. The
authenticator app and the passkey are second factors only, offered under `second`: neither identifies anyone, so neither starts a sign-in (§3b).

**Each offered second factor is mandatory or optional, and the developer sets which.** `second.offered` lists the second factors as `{ service,
requirement }`, in the order every page shows them and owed kinds are enrolled in.

| `requirement` | What it demands of a user |
| --- | --- |
| `"mandatory"` | A confirmed factor of this kind. A user without one owes its enrollment before reaching anything else. |
| `"optional"` | Nothing. A factor of this kind the user did add is still asked for at every sign-in. |

**A requirement holds for every user, and nothing beyond the per-factor pair can be expressed.** There is no "at least one second factor, of the
user's choosing": a deployment that wants every user to hold a second factor names the kind that is mandatory. There is no role scoping: a factor is
mandatory for everyone or optional, and `resolve` takes the user's id alone. An offering carrying a requirement of its own, rather than one per
offer, is a type error, and `createFactorRegistry` throws on it for a caller casting past the type.

**`resolve` answers in order.** A user missing a mandatory kind is `enrollment-required`: its `kinds` are the mandatory kinds they lack, in
`offered` order, and its `stepUpKinds` are the offered second factors they hold, with `recovery-code` where they hold codes (§9b). Otherwise a user
holding any offered second factor is `step-up-required`. Anyone else is `satisfied`, and a deployment with no `second` is `satisfied` without a
store read.

**The minimum is read per factor: a mandatory kind's last confirmed factor cannot be removed, and an optional kind's can** (§3c). Recovery codes
count toward neither (§9c), **replacing a factor in place is not a removal** (§3c), and only the administrator's reset goes below it (§9e).

**An optional factor is added from the account pages.** `require-pending-enrollment` admits only a visitor who owes a mandatory kind, so where
nothing is mandatory the `defineAuthRoutes` `enroll` pages never open. A user adds a passkey from `defineAccountRoutes`' `passkeys` page (§3a) and
an authenticator app from its `totp` page (§4); without `defineAccountRoutes` mounted, there is nowhere to add an optional one.

### 2b. What the visitor is told

The notices are a closed set: the service is unavailable, you are throttled, or that did not match. Every other reason — expired, consumed, not
enrolled, deactivated, unrecognized — folds into **that did not match**, because telling them apart is the account-enumeration oracle the decoy
closes. The unredacted reason is for your logs and your branching, never for the page ([`FORGE_ERRORS.md`][fe-1c] §1c). `redactSigninReason`
maps a sign-in reason to its notice. A reason the other flows and the stores hand back, such as an `AuthEmailChangeReason`, an `AuthFactorReason`,
an `AuthTokenReason`, an `AccessTokenReason` or an `AuthStoreError`, has no notice, so it is never rendered at all.

**A step-up adds one notice: that method cannot be checked right now.** It is the `unusable` reason, answered when a factor's stored secret will not
open, and it tells the user to choose another method (§9a). It says nothing about membership, because only a signed-in user reaches a step-up.

**A step-up adds a second notice: that method is locked.** It covers the `locked` and `lock-started` reasons, answered once an authenticator app
(§4) has reached its guess ceiling, and tells the user to choose another method, or to ask an administrator if they have none (§9). Verify
re-renders at `422` with no `Retry-After`, because the lock does not lapse with time. An emailed code never answers either reason: the lock on
emailed codes stops new codes, not a guess at a live one (§8).

**On the primary path, throttled and locked fold in too.** A known-but-throttled address answering "you are throttled" where an unknown one answers
"that did not match" is the same membership answer, so `complete` reports `too-many-attempts`, `too-soon`, `locked` and `lock-started` as
`unrecognized` there. `stepUp` and `requestStepUp` keep the true reason: the visitor is already signed in, so there is no membership left to leak,
and being told to wait is what makes a lockout comprehensible.

**A sign-in or step-up request for an account whose emailed codes are locked answers exactly what every request answers.** It issues no code and,
under the cooldown, mails the unlock link again instead (§8). The visitor gets the usual redirect and "we sent you a code" page, and the decoy for
an unknown address runs the same statements, so a lock tells an observer nothing about the account.

**A throttle the visitor is told about answers `429`; one folded into "that did not match" answers what that notice answers.** The status is part of
the membership answer as much as the copy is, so the primary path's folded throttle keeps the `422` an unrecognized code gets. The step-up's
reported throttle answers `429` with the same re-rendered page and `Retry-After` set from the factor's `attemptWindowMs` ([`FORGE_ERRORS.md`][fe-3e]
§3e): an emailed code's `guessWindowMs`, which a resend to the same browser does not reopen, or an authenticator app's or recovery code's
`lockoutMs`.

**A step-up's resend reports what its request met; a sign-in's does not.** A signed-in visitor asking for another code is told they are throttled
at `429`. `Retry-After` comes from the factor's `reissueAfterMs` for a cooldown (`too-soon`), and from its `attemptWindowMs` otherwise. Any other
refusal re-renders the page at `422` with its notice. A store outage answers `503` and logs `auth.resend.unavailable` at warn with the factor's
kind. Locked emailed codes still get the usual redirect, as above. A resend on the sign-in path answers every outcome with that redirect, because
only a real account can be inside the reissue window.

### 2c. Where a resolution sends the visitor

A resolution that is not `satisfied` is **a successful outcome of a correct sign-in**, not a refusal of one, so it is a page to visit rather than a
4xx. `enrollment-required` redirects to the enrollment page of the first kind it names — or to the verify page first, while the user holds a second
factor or recovery codes they have not yet passed (§9b). Once that kind is confirmed, the next owed kind's page follows, in `offered` order.
`step-up-required` goes back to the verify page, and `satisfied` to the return path: the `?next=` value reduced to a same-origin path, or your
`settledPath`. The guards and the sign-in actions both pick the page from the resolution's `kinds`.

<!-- rule:forge-auth-web-redirect-helper --> Any of those redirects can answer an htmx request, and `fetch` follows a 3xx without telling htmx, so
the next page is swapped into the form and the address bar stays behind. `createAuthRedirect` (`src/auth/web/redirect.ts`) answers htmx with a `204`
carrying `HX-Redirect`, which navigates the window, and a plain request with a `303`; `.oxlintrc.json` refuses the bare helper in `src/auth/web/`.

The step-up mark lives on the signed-in session's D1 row. A step-up verification writes it by moving the row onto a new token, so a token read
before the step-up does not carry it. A fresh sign-in creates a new row and deletes the one the session held, with no mark where a second factor is
owed — proving the primary factor again proves nothing about the second — and marked at sign-in where the resolution is `satisfied`, since for that
user the primary factor is the whole proof.

**A step-up records the factor kind it was verified with, and nothing compares kinds.** The sessions page shows the kind (§7). No guard ranks one
kind above another, so a step-up by recovery code satisfies a demand exactly as a passkey step-up of the same age does.

**A user owing no second factor re-proves with an emailed code, and arriving at the verify page mails nothing.** When `require-fresh-step-up` sends
them to verify, the page offers a code, and only that `POST` sends one: a `GET` with a side effect is one a cross-site navigation can trigger.

<!-- rule:forge-auth-d1-outage-503 --> A failed D1 read is an outage everywhere in auth, never a guess: the session, the factor store, where the
user stands after a sign-in, step-up or enrollment, and the user's enrollments. A redirect on an unknown demand loops, and a page drawn as though
nothing were held offers what the minimum would refuse. Issuing a sign-up or sign-in code runs after the response, for the equal timing §1 and §2
owe, so it has no response to answer with. A failed account lookup there is logged as `auth.signup.issue.failed` or `auth.signin.issue.failed`. A
failure inside the email-OTP factor is logged as `auth.email-otp.<step>.failed`. Either way the visitor's page does not change.

---

## 3. Passkey ceremonies take two endpoints

Every ceremony is two endpoints and two CSRF tokens. The server half stamps a contract onto the scope root; the browser half reads it off that
element and runs the ceremony ([`NAMESPACES.md`][n-5h] §5h). **A token each, because the app's CSRF policy binds a token to one path** — a
ceremony spanning `begin` and `finish` cannot share one, and naming them apart stops either reaching the wrong endpoint.

The controller checks WebAuthn support **at mount, not at the press**: an unsupported browser reveals the fallback line and disables the trigger,
rather than failing after the visitor has committed.

### 3a. Enrollment covers every owed factor

`defineAuthRoutes`' `enroll.passkey` and `enroll.totp` pages are guarded by `require-pending-enrollment`, which admits **only** a visitor who owes
an enrollment. **Nothing is chosen, because every owed kind is enrolled**, in `offered` order (§2c). An owed step-up cannot be enrolled around, so a
visitor who owes one, or holds a factor they have not passed (§9b), is sent to verify first; one who owes nothing goes to the settled path.

The ceremony posts to `enroll.ceremony.begin` for options and `enroll.ceremony.finish` with the credential. Registration excludes the credentials
the user already has, so re-enrolling one authenticator is refused by the browser, not by a later database conflict. `finish` writes no session
state: enrollment does not sign anyone in.

**Registration offers only what the deployment can verify.** Its `pubKeyCredParams` are the configured algorithms, so a browser never enrolls a key
the account could then not sign in with. It asks for `none` attestation, because every other format is a verification path forge does not implement.
It requires user verification unless the deployment sets `userVerification`, matching `verifyPasskeyRegistration`'s default: a ceremony that only
prefers it can produce a presence-only credential the verifier then refuses.

**A settled user adds a passkey through the account, never through `enroll.passkey`.** `defineAccountRoutes`' `passkeyEnroll` page runs the same
ceremony against `passkeyCeremony.begin` and `passkeyCeremony.finish`, behind the `account` guards instead of the pending-enrollment one
([`AUTH_MOUNTING.md`][am-2] §2). When the last step-up has fallen outside the fresh window — single-factor users included — the page sends them to
verify and back before it renders, because `require-fresh-step-up` admits every `GET`, and both ceremony endpoints answer `403`. The page and both
endpoints measure the step-up in the handler too, so where no fresh window was set, because the `account` group does not mount
`require-fresh-step-up`, they refuse it as stale rather than run. `finish` lands on the `passkeys` list, or on the recovery-codes page when the
user holds no unused codes (§9c). A user who still owes an enrollment is sent to the `enroll` pages instead (§2c), because `require-enrollment`
refuses them the whole `account` group.

### 3b. A passkey never starts a sign-in

**A primary factor identifies the visitor, and a passkey identifies nobody — so no configuration makes one start a sign-in.**
`AuthFactorsOptions.primary` takes only a service whose kind is drawn from `AUTH_IDENTIFYING_FACTORS`: offering the passkey as primary is a type
error, and `createFactorRegistry` refuses it at runtime for a consumer casting past the type. The sign-in page therefore renders no passkey trigger
in any deployment, and no discoverable endpoint answers.

<!-- rule:forge-auth-passkey-user-verification --> A passkey only ever runs as a step-up or an enrollment, and a fresh human gesture is the point of
one. The second half of a sign-in runs the same step-up pair as any other step-up (§2c).

**A signature counter that goes back is refused.** A stored counter above zero followed by a presented zero is refused as `sign-count-reused`,
before anything is written, because a counter that went back is the cloned-authenticator signal. Only both counters at zero means the
authenticator keeps no counter.

### 3c. Managing passkeys from the account page

<!-- rule:forge-auth-passkey-delete-owner-scoped --> `defineAccountRoutes`' `passkeys` page lists the user's credentials with their labels, creation
and last-use times, a rename link and a remove control whose ownership check no caller can forget. Its enroll link, and the one in its empty state,
open the account ceremony (§3a). While the visitor holds exactly one passkey, the page also prompts them to add a backup on another device or a
security key — losing the only one leaves a recovery code as the way back in — and links to the same ceremony.

**The last confirmed factor of a mandatory kind is never removed, and the store holds the line (§2a).** `FactorStore.remove` and
`CredentialStore.removeForUser` take the floor — the mandatory kinds — and answer `second-factor-required` for a removal that would take a user's
last confirmed factor of one. An optional kind's last factor goes like any other. The check runs in the batch that deletes, so where passkeys are
mandatory, of two concurrent removals of a user's last two passkeys exactly one lands, and a refusal writes no event and signs nobody out.

Where the authenticator app is mandatory, the `totp` page disables its remove control and points to replacing it instead; where passkeys are
mandatory, the `passkeys` page disables removing a user's only passkey and tells them to add another first. A removal that arrives anyway re-renders
the page at **409** and sends no notice. Each page reads the user's enrollments once (§2c).

**Replacing the authenticator app in place is not a removal, so the minimum never comes into it.** The new secret is written over the old one on the
same row, which is never deleted, so at no instant does the user hold no second factor. A user who loses the app steps up with another second factor
or a recovery code and replaces it; the administrator's reset (§9e) is left for a user holding neither.

- **Where it starts.** The `totp` page links to `defineAccountRoutes`' `totpReplace` page, and opening that page writes nothing. It shows a button
  whose `POST` to `totpReplaceBegin` holds a new secret; the page then shows it, and the code from it posts to `totpReplaceConfirm`. The link
  appears only on the account mount, and only where the offered authenticator-app factor can replace.
- **A fresh step-up, checked in the handler.** The page and both `POST`s measure the step-up against the `require-fresh-step-up` window the way the
  recovery-code `POST`s do (§9c), the page included, because it hands out a secret. A stale one is sent to verify and brought back, where the
  current app or a recovery code satisfies it.
- **Nothing changes until a code from the new app commits.** The old secret keeps verifying until then, so an abandoned replacement costs nothing.
  The pending secret is held sealed in the challenge store, bound to the session that asked, for the lifetime `src/auth/factors/totp-app.ts` gives
  it.
- **Wrong codes spend the pending secret's own budget**, `maxAttempts`, never the live row's. At the limit, or once it lapses, the pending secret is
  dropped, and the page offers to start again and tells the user to remove the entry they added.
- **The commit is one batch:** the new secret, the confirming step and a cleared budget on the row, a `factor-replaced` event, and every other
  session signed out. The user lands on the `totp` page and is sent a notice (§7).
- **A row removed before the commit is not recreated.** Where another session or an administrator's reset took it first, the user lands on the
  `totp` page, which says so, and no notice is sent.

A passkey needs no such path: a user may hold several, so a new one is enrolled beside the old before the old is removed.

**Removing one signs every other session out, and so does every other change to how the account steps up.** Adding or removing a passkey, adding,
removing or replacing the authenticator app, confirming a new set of recovery codes and spending a recovery code each delete every session row the
account holds except the acting one. The delete runs in the batch of the change and only where the change landed, so a wrong code or a refused write
signs nobody out. A session on a device this request cannot see is anonymous on its own next request, and the visitor stays where they are. What
signs out every session, the acting one included, is §7.

### 3d. PRF output stays in the page

A passkey factor given `prf` salts asks the authenticator to evaluate its PRF during the ceremony. The result is a 32-byte secret an app uses to
derive a key its server never holds.

**The output is handed to the page and nowhere else.** The controller gives it to the handler `registerPasskeyPrfHandler` registered, after the
server has verified the ceremony and before the page navigates. It never reaches the server, nor `PASSKEY_OUTCOME_EVENT`, whose DOM event bubbles to
every listener on the page.

<!-- rule:forge-auth-prf-by-output --> `prf.enabled` and `getClientCapabilities()` both misreport: an authenticator can claim PRF and return
nothing. So the handler is called whenever the options asked for PRF, with `output` set to `null` when no 32-byte result arrived. That lets a page
tell "this passkey has no PRF" from "nothing ran" before navigation tears it down.

**Step-up salts are keyed per credential, and none are sent when the user has no listed credential.** The browser matches each salt against
`allowCredentials`. It throws `NotSupportedError` on `evalByCredential` with an empty `allowCredentials`, and `SyntaxError` on a key that list does
not hold. So the factor asks for step-up salts only when the user has credentials, and drops any salt keyed to an id outside the list.

**A registration's output equals later assertions with the same salt.** An app can wrap its key at enrollment, without waiting for a first step-up.

---

## 4. Authenticator app (TOTP)

TOTP is **step-up only**: an authenticator app proves possession, not who you are, so the registry refuses it as a primary factor at construction.

The page is mounted **twice**, and the two are not interchangeable. `defineAuthRoutes`' `enroll.totp` is where a visitor who _owes_ the enrollment
clears it (§3a). `defineAccountRoutes`' `totp` is the settled user's management page, and only it offers removal (`totpRemove`) and replacement
(`totpReplace`, §3c), because there is nothing to remove or replace until something is enrolled.

**Opening either page writes nothing.** It shows a pending secret this account already holds, and otherwise a button whose `POST`
(`enroll.totpBegin` or `totpBegin`) creates one, so a cross-site link cannot rotate it. Either mount offers the secret three ways: a QR code of
its `otpauth://` URI to scan (`data-ref="totp-qr"`); the base32 key to type, grouped in fours, beside a "Copy key" button that copies it
ungrouped; and an "Open in authenticator app" link (`data-ref="totp-open-app"`) whose `href` is that `otpauth://` URI, rendered only for a URI
of the factor's shape. A test reads the URI off that link's `href`, or the key off the button's value (`src/testing/README.md`, "Answering an
authenticator-app prompt"). Submitting the code
(`enroll.totpEnroll` or `totpEnroll`) confirms the enrollment, accepting one step of clock drift either way and advancing the stored counter so a
code cannot be replayed inside its own step. A code sent after the pending secret has lapsed finds nothing to confirm, so the page offers to start
again and tells the user to remove the entry they added, as the replacement page does (§3c).

**A wrong code costs a guess, spent before it is compared.** `failed_attempts` is incremented by the statement that admits the guess, so parallel
attempts each spend one rather than all comparing against a count none has written; past `maxAttempts` even a correct code is refused.
`src/auth/factors/totp-app.ts` owns its default and bounds, and `lockoutMs`' below.

**A spent budget reopens on its own, and the window is why a run of typos is not a permanent lock.** An accepted code clears the count, and so does
the first guess made more than `lockoutMs` after the one that hit the cap — the same `UPDATE` that admits it resets the count to 1. The default is
`AUTH_TOTP_LOCKOUT_MS`, configurable on `TotpAppFactorOptions` up to `MAX_LOCKOUT_MS`, because a longer window is the permanent lock this exists to
prevent. A refused guess writes nothing, so the window runs from the moment the cap was hit rather than from the last attempt, and hammering the
factor cannot hold it shut. Without the window a user who mistypes `maxAttempts` times loses the factor for good — and, as their only second factor,
the whole account. The cap holds on the enrollment ceremony too, which answers the same secret.

**Wrong codes also add up across windows, and a confirmed factor locks at `AUTH_FACTOR_GUESS_CEILING` (`src/auth/config.ts`).** The window bounds
how fast a factor is guessed, not for how long, so an attacker with a session that owes a step-up could otherwise guess again every window, unseen.
Each spent guess adds one to `failed_total` in the statement that spends it. Only an accepted code, a replacement (§3c), a step-up by passkey, a
spent recovery code (§9c), and the administrator's clear-lock or reset (§9e) clear the count. A count that reached `maxAttempts` is recorded as it
clears (§7). The ceiling is a constant, not an option, because it is the bound that keeps the configurable `maxAttempts` and `lockoutMs` safe. It
sits above the widest budget one window can grant (`MAX_MAX_ATTEMPTS` in `src/auth/factors/totp-app.ts`), so typos inside one window never lock the
factor.

**The lock starts on the first guess refused at the ceiling, never on the last one admitted**, because that guess may carry the right code. That
refusal stamps `locked_at`, writes one `factor-locked` event and sends the account holder a notice (§7); later refusals write nothing. While the
factor is locked, every code is refused, a correct one too, and the lock does not lapse: the user steps up another way (§9). An unconfirmed
enrollment at the ceiling is refused as throttled and never locked. A begin from another session replaces it at once, and any begin replaces it
after its pending secret lapses. Either replacement removes the pending row only while it is still unconfirmed, so a begin racing another
session's confirm answers `already-enrolled` and leaves the confirmed factor and its sessions in place.

The secret is stored sealed under a per-purpose subkey with the user's own identity as associated data, so a secret lifted from one row cannot be
replanted on another.

**Re-opening an unfinished enrollment shows the same secret again, not a new one, in the session that began it.** A mistyped code re-renders the
page, and a page that rotated the secret would hand back one the visitor's authenticator does not hold. The row is rebuilt only when the stored
secret will not open, which is a rotated key rather than an abandoned attempt. Any other session of the account sees no secret and may not
confirm it, so it spends none of that session's guesses; its begin mints a new secret that replaces the pending one. A step-up moves the session
onto a new token, so after re-verifying a session starts again too. On the account's `totp` page, a session whose step-up is outside the fresh
window is sent to verify while an enrollment is pending, whoever began it.

**The code width and step follow the factor**, read off `codeDigits` and `codePeriodSeconds` rather than assumed, so a configured `digits` or
`period` is what the enrollment page states, what the `otpauth://` URI carries, and what the verify page sizes its field and schema to.

---

## 5. Email change takes two links

**A change of address takes two links, and only the second one moves the account.** `defineAccountRoutes`' `emailChangeSubmit` mints a sealed,
short-lived token and defers delivery of a link built by your `confirmUrl`. The page then says a confirmation has been sent — a 200 with a notice,
not a redirect, because nothing has changed yet.

**An account may ask for a change once per cooldown.** A request inside `AuthEmailChangeOptions.cooldownMs` of the account's last one —
`AUTH_EMAIL_CHANGE_COOLDOWN_MS` unless set — is refused as `too-soon` and sends nothing, and the page asks the visitor to try again in a few
minutes. The cooldown is the one bound on how much mail an account can have sent to an address it names.

**The first link goes to the address the account already holds**, whenever that address is verified, so the move is authorized by whoever owns the
current mailbox rather than by whoever holds the session. Otherwise a stolen cookie moves the account to the thief's inbox and, with email-OTP as
the primary factor, locks the owner out for good. An unverified address has proved nothing, so the new address gets the link instead.

**The token carries a stage, and only a `move` token changes the row.** A link mailed to the address the account already holds carries `approve`:
answering it writes nothing and instead forwards a second link, carrying `move`, to the new address. Answering _that_ one moves the account. An
unverified account has one stage rather than two — its single link already went to the new address, and already carries `move`.

**The stages are split, because marking an address verified that nobody answered verifies nothing.** `changeEmail` stamps the verification in the
same statement that writes the address, so with the stages split, the address it marks is always one that has answered a link sent to it. Under a
single stage the _old_ address answered and the _new_ one became a verified primary factor unread — an account's whole sign-in resting on a mailbox
no one had proved they could open.

**The new address is deliberately never looked up before the email goes out.** Answering "that address is taken" here is the same enumeration oracle
sign-in refuses to give. The unique index refuses the collision at the `move` stage instead, folded into the same refusal an unknown account gets.

**forge mounts the confirm route, as a `GET` that reads and a `POST` that acts.** `defineAccountRoutes`' `emailChangeConfirm.show` calls
`inspect`, which decodes the token and answers its stage and the new address, touching neither the nonce store nor the account.
`emailChangeConfirm.submit` calls `confirm`, which decodes the token, burns it through the nonce store — a second post of the same token answers
`consumed` — and only then acts on the stage it read. An `approve` token defers the second mail and answers `forwarded`, whose `sentTo` names
the new address the second link went to. A `move` token writes the address and marks it verified in one statement, answering `moved`.

Why the route asks for no session is [`AUTH_MOUNTING.md`][am-2] §2's.

**Each link names the request it belongs to, so a newer request or a completed change retires it.** The token carries, beside its stage, user and
address, the address key the account held and the `email_change_requested_at` stamp the request's cooldown claim wrote, each field base64url-encoded
so no value can shift another. An `approve` token is refused as `stale` unless the account still holds both, and the `move` stage's `changeEmail`
writes only `WHERE email_key = ? AND email_change_requested_at = ?`, so a row that has moved on changes nothing and answers `stale` too. A newer
request rewrites the stamp, and a completed move rewrites the key; either one retires every link minted before it, with the same mails and the same
clicks. A completed move also drops every sign-in code still pending for the account, so a code mailed to the old address signs nobody in. Like
every reason, `stale` is internal: the confirm page tells the visitor to use the latest email.

**The page renders every answer through one view.** `EmailChangeConfirmView` shows the form for the stage `inspect` read, the `forwarded` and
`moved` answers, and the refusal, under the auth mount's document shell. What each answer renders, and with which status, is
[`src/auth/README.md`][auth-readme-email-change]'s state table.

**The link only reads, because a link scanner opens it before its owner does.** Mail scanners, prefetchers and preview panes issue the `GET` a
mailed link carries; a `GET` that burned the token let the scanner approve or complete the move and left the owner's own click answering `consumed`.
**The route acts only from the `POST`**, a step only a person takes, and needs no idempotency of its own: the nonce store makes it single-use.

**A `forwarded` answer is not a finished change.** Nothing has changed until the link now in the new inbox is answered, so a page that does not
say one step is left reads approval as completion, and the visitor never opens the second link.

**The token is encrypted, not merely signed.** The confirmation carries an address in a URL, and a URL lands in browser history, the `Referer`
header, corporate link scanners and proxy logs; a signed cleartext token hands the address to every one of them.

**A completed move signs every session out, this one included.** The address is the account's identity, so the `move` stage deletes every session
row the account holds, and revokes every personal access token it holds (§10), in the batch that writes the address. It spares no session: the
confirmation link is opened from whatever browser answered the mail, which is not necessarily one the account was signed in on. Render the `moved`
page as a page that asks the visitor to sign in again.

---

## 6. Administrators manage accounts under guards

`defineAdminRoutes`' `users.list` lists and searches accounts by cursor; `users.edit` carries the role, status and delete controls. Each control is
disabled with its own reason when the guard would refuse it, and a refusal that happens anyway comes back as a **409** naming which guard fired.

**An administrator cannot deactivate or delete their own account.** The last-admin guard does not catch it — a deployment with two admins would
admit it — so both controls are disabled on the page with their own reason, and a request that arrives anyway comes back **409** with the outcome
`self`. Reactivating your own account is still allowed, since it locks nobody out.

**Search is prefix-matched**, so the unique index on `email_key` answers it rather than a full table scan. A substring in the middle of an address
— the domain, say — matches nothing.

<!-- rule:forge-auth-last-admin-atomic --> Two concurrent demotions then leave one admin standing rather than none; the count the page displays is
never what a write is trusted against.

Deleting a user is one `DELETE` on `auth_users`, guarded so that it never takes the last active admin. Every forge row that names the user goes with
it through `ON DELETE CASCADE`. A row in an app table that still references the user refuses the delete, which then removes nothing, and the page
answers **409** with the outcome `referenced`: the app's own records go first.

**A deletion leaves no record in forge, and that is accepted.** The account's security events go with it (§7), and no row names the administrator
who deleted it, because an event row references its user and goes in the same delete. An app that needs that record writes it before the
delete, to a table of its own that holds no reference to the user.

**An account's factors page carries the reset control (§9e)**, the last resort for a user who has lost every second factor and every recovery code.
**It also carries the clear-lock control (§9e)**, which lifts a lock and keeps every factor.

**Elevation is the first-admin bootstrap, which is why it is not admin-gated.** A signed-in, enrollment-satisfied visitor may claim the role only
while there is no admin at all, and the count is re-read **at write time**. The check on the page is a courtesy, and the one at the write is what
stops two simultaneous visitors becoming two first admins. **The claim moves the claimant's session onto a new token in the same batch**, and only
where the claim landed, so the token held before the claim never ends up elevated.

**The claim is two steps: an administrator approval, then the confirmation.** A visitor whose session holds no approval inside the window is sent to
the approval prompt to present the administrator code, then returned to the claim page. Only after that do they confirm. The claim form asks for the
confirmation alone, because the code is held by the approval and not by the form. On the prompt, a wrong code and a failed challenge get the same
**422** on the code field, so a script cannot tell which of the two it has to defeat, and its copy names neither, so an administrator whose
challenge fails is not told their code is wrong. How the approval is defined and passed to the guards is [`AUTH_MOUNTING.md`][am-3] §3.

**Signing in and signing out both clear the approval.** A sign-in never inherits an approval granted before it, including one granted to the
anonymous session that became it. A visitor who presented the code during sign-up is therefore asked for it again at the claim, after they sign in.
The same holds for an approval granted while another user was signed in on the same browser.

**An approval lives in the session for every visitor, signed in or not, and not on the signed-in session's row.** It lives there because an
anonymous sign-up can be held behind one. So ending a sign-in from elsewhere — another device's revoke, a deactivation — ends the approval only
where the route also runs `require-auth`, as `admin.elevate` does. On a route without it, the approval holds until its window runs out.

---

## 7. Sessions and security events

**`defineAccountRoutes`' `sessions` page lists the user's live sessions, and signs any other one out.** Each row shows the device, when it signed
in, when it was last used and the factor it last stepped up with, and marks the session the page is read from, which it lists first. A row's
sign-out posts the session's public id to `sessionRevoke` as a form field, so one CSRF token serves every row. "Sign out other sessions" posts to
`sessionsRevokeOthers`, and both `POST`s sit in the `account` group behind `require-fresh-step-up`. An id the user does not hold answers 404, and
so does the current session's own id, which only sign-out ends. The factors page links the list, and adding it to your app's navbar is yours
([`AUTH_MOUNTING.md`][am-5] §5).

**The device is a coarse label, never the client's own words.** A label such as "Firefox on macOS" is read off `User-Agent` at sign-in against a
fixed table of browser and platform names, and is absent where neither is recognized. Neither the user agent nor an IP address is stored.

**Sign-ins, step-ups and changes to an account's security each write one `auth_security_events` row.** `AuthSecurityEventType` in
`src/auth/types.ts` is the list: a sign-in, a step-up, sessions signed out, every change to a factor, the recovery codes, the address, the
administrator role or the account's status, a code accepted after many wrong ones (`factor-guesses`, below), and the lock on the account's
emailed codes (`otp-locked`) and its clearing (`locks-cleared`, §8, §9e).
`createSecurityEventStore` reads an account's rows, newest first, and `defineAccountRoutes`' `activity` page shows them 25 to a page.

**A row holds the event type, the factor kind, the acting session's public id, the acting administrator and the time.** It never holds an address,
an IP address, a user agent, a code, a token or a token's hash.

**The row is written in the same batch as the change it records.** A refused write leaves no row, and a failed batch rolls the row back with the
change, so a row exists exactly where its change landed.

**The account holder is told about changes, not about sign-ins.** After a factor is added, removed, replaced or locked (§4), a code is accepted
after many wrong ones (below), a lock is cleared (§8, §9e), recovery codes are issued or one is spent, the administrator role is granted or revoked,
the factors are reset, or the account is deactivated or reactivated, the account's address is sent a `security-event` message through your
`AuthNotifier`. A sign-in, a step-up and a sessions sign-out send nothing; `AuthNotifiedEventType` is the list. **An address change is told to the
old address**, because the new one belongs to whoever moved the account.

**A lock on the account's emailed codes is told by the `otp-unlock` message, not by a `security-event` notice**, because the message carries the
unlock link (§8). That is why `AuthNotifiedEventType` excludes `otp-locked`.

**A code accepted after many wrong ones is recorded and told.** When an authenticator-app code or an emailed code is accepted after at least the
factor's `maxAttempts` wrong ones since its last success, the batch that clears the count writes one `factor-guesses` row. The account holder is
sent a `factor-guesses` notice, which alone carries the number, as `guesses`. A step-up by passkey and a spent recovery code clear the
authenticator app's count too, and record it the same way (§8). Fewer wrong codes write nothing, and neither does confirming an enrollment. The
count still resets on the success, so typos never add up to a lock (§4); the row is how guessing below the ceiling stays visible.

**A notice is best-effort, and the event row is the durable record.** The notice is sent after the response through your `AuthDeferral`. A delivery
that fails is logged as `auth.security-notice.failed`, and is neither retried nor thrown. No notice is sent for a write whose row did not land.

**Rows expire, and go with the account.** `purgeAuthEphemera` deletes a row older than `AUTH_SECURITY_EVENT_TTL_MS` (`src/auth/config.ts`);
`AuthEphemeraPurgeOptions.securityEventTtlMs` changes that, but never below `MIN_SECURITY_EVENT_TTL_MS` (`src/auth/stores/ephemera.ts`). Each run
deletes a bounded number, so a backlog clears over several. Deleting the account deletes its rows; an administrator's factor reset keeps them.

**Revoking a session deletes its row, and the row is keyed by the SHA-256 of the token its cookie carries.** Deleting the row is how a change
reaches a session on a device the current request cannot see, whichever session storage the app chose. The token itself is never stored, so a
read of the table, or of a backup of it, opens no session.

**Some changes sign out every session, the acting one included:** a completed address change (§5), a deactivation (§6) and the administrator's reset
(§9e). A factor change spares the acting session (§3c). Signing out destroys the session and the visitor's data with it, unless the app passes
`signOut: { keepVisitorData: true }` ([`AUTH_MOUNTING.md`][am-1] §1).

---

## 8. Limits in this release

**Rate limiting is yours to configure, and forge ships no numbers.** `AuthGuardChainOptions.rateLimit` is required and keyed by group path
([`AUTH_MOUNTING.md`][am-1] §1). The OTP and TOTP attempt budgets bound the guesses against one identity and say nothing about how often a caller
may ask across identities, so a group set to `false` leaves its outbound email triggerable by anyone.

**No mutation is held across a re-authentication.** When `requireFreshStepUp` refuses a state-changing request, the visitor steps up and repeats
the action. An htmx request returns them to the page that sent it, and a plain one lands them on the settled page. Either way forge keeps no pending
write to replay for them.

**The email-change link is burned before the address is written.** A store failure between the two spends the link and changes nothing, so the
visitor asks for another — the deliberate side to fail on, since burning after the write would let one link apply the same change twice.

**Whether a synced passkey is acceptable is your policy, not forge's.** `backupEligible` is fixed for a credential's life and is checked against the
enrolled value on every assertion, so a changed one is refused as the misreporting it is; `backedUp` moves and is kept current. Refusing a synced
credential outright is right for a high-assurance tenant and wrong for a consumer product. Read both off `CredentialStore` and decide.

**A new set of recovery codes is printed from the codes page itself.** It has no print view of its own, and the page's one file is the `.txt`
its `DownloadButton` builds in the browser (§9c).

**Central mode serves only apps in the auth host's Cloudflare account.** An app outside it has no service binding to call, and neither half is a
public OIDC relying party or OAuth2 provider ([`AUTH_CENTRAL.md`][ac-8] §8).

**forge ships no federation provider, and one an app adds declares its origin.** A sign-in form that posts to an external identity provider, or
redirects there, ends on that provider's origin. The slice adding it lists that origin in its contribution's `MiddlewareContribution.formAction`,
or Chromium and WebKit stop the submission at the first hop ([`SECURITY_HARDENING.md`][sh-2h] §2h).

**Each browser's code has its own guess window.** A code is bound to the browser that asked for it (§1), and so is its attempt budget:
`AUTH_OTP_MAX_ATTEMPTS` guesses per `AUTH_OTP_GUESS_WINDOW_MS` from that browser's first guess, kept across a resend to the same browser and ended
with its code. An attacker who asks for a code for someone else's address spends only the window of the code bound to the attacker's browser, and
the owner's pending code keeps its own. A fresh browser gets a fresh window, so the windows bound no attacker; the account's count does.

**Wrong codes add up across every browser and window, and at `AUTH_OTP_GUESS_CEILING` the account is sent no new code.** Each admitted guess adds
one to `failed_total` in `auth_otp_budget`, whichever browser guessed and across new codes. Only a correct code, the unlock link, and the
administrator's clear-lock or reset (§9e) clear the count; withdrawing a code whose mail failed does not. A code already live when the count reaches
the ceiling keeps what its current window has left, or its first window if it has not been guessed, but opens no new window once that one lapses.
An account holds at most `AUTH_OTP_MAX_PENDING` live codes, and each spends at most one window past the ceiling. The store backs that with a
hard cap one window higher, `AUTH_OTP_GUESS_CEILING + (AUTH_OTP_MAX_PENDING + 1) × maxAttempts` guesses, 48 under the defaults, which it
enforces whatever the factor is configured with. A guess matches a code of `AUTH_OTP_DIGITS` digits with a chance of one
in 10 to that power, so an attacker's chance of success per lock is at most that cap times that chance. A correct code after at least the email
factor's `maxAttempts` wrong ones also records `factor-guesses` (§7). The ceiling is a constant, not an option.

**The lock starts on the first request at the ceiling**, so a guess never starts it, and a correct code that brings the count to the ceiling is
never recorded as a lock. That sign-in or step-up request, whoever sends it, stamps `locked_at`, writes one `otp-locked` event (§7) and mails the
owner a single-use unlock link, valid for `AUTH_OTP_UNLOCK_TTL_MS` and bound to that lock, in place of a code. While the codes are locked, no
browser is sent a code, its own resend included, and the lock does not lapse. A request mails the link again in place of a code, at most once per
cooldown, and looks like any other request (§2b). A code already live keeps what its window has left, and no other browser's code can renew its
window to spend the owner's share of the cap, so the owner's code in flight still signs them in. Past the ceiling, a live code whose window is
spent or lapsed is refused as `expired`, as no window reopens before an unlock: sign-in answers it as any wrong code, and a step-up with the
did-not-match notice at `422`, so the visitor asks for a new code, and that request mails the unlock link. Below the ceiling, a full window is
refused as `too-many-attempts`: sign-in answers it as any wrong code, and a step-up with `429` and a `Retry-After` of the guess window.

**The unlock link opens a page, and only its button unlocks.** `defineAuthRoutes`' `unlock` page reads the link and spends nothing, because a mail
scanner opens a link before its owner does (§5). A link with no token or one the flow refuses shows no button and answers `422`, as its `POST`
would. Its `POST` to `unlockSubmit` spends the link, clears `failed_total` and `locked_at`, writes one `locks-cleared` event and tells the owner
where it cleared a lock, and sends the visitor to sign-in to ask for a code. It signs nobody in. A link from an earlier lock clears nothing. The
link carries its token as the `token` query parameter, never in the path, because a request log records the path. The unlock leaves each browser's
guess window as it is, so a browser that spent its window can meet that throttle once more on its live code.

**A passkey step-up or a spent recovery code measures the authenticator app's wrong codes against the default budget.** Each clears the app's
count (§4), and records `factor-guesses` (§7) where the count reached `AUTH_TOTP_MAX_ATTEMPTS` (`src/auth/config.ts`), the factor's default
`maxAttempts`. Neither path holds the options the authenticator-app factor was built with. So where that factor is built with another
`maxAttempts`, a code the factor accepts is measured against that value, and these two paths against the default.

**The ceiling trades an unbounded guessing attack for a lock an attacker can force.** Anyone who knows an address can lock its codes with
`AUTH_OTP_GUESS_CEILING` wrong guesses, each behind its own Turnstile solve, and can lock them again after every unlock. Each lock admits at most 48
guesses under the defaults, the ceiling and the cap above. The owner is mailed each time and is one click from recovery. An attacker's chance of
success is therefore bounded by how often the owner unlocks, not by how long the attack runs.

**One account's codes share one cooldown and one cap, whichever browser asks.** A request inside the cooldown (`AUTH_OTP_COOLDOWN_MS` by default)
of the account's last code is refused from every browser, so no number of sessions sends more mail than one. A request from a new browser is also
refused while `AUTH_OTP_MAX_PENDING` other browsers hold a live code, and a browser's own resend never is. Both are refusals an attacker who knows
the address can hold on the owner's behalf: the cooldown by asking once per cooldown, the cap by keeping that many codes alive. Under the default
lifetime and cooldown the cap never refuses what the cooldown admits; an app that lengthens the one or shortens the other can reach it. A rate
limit on the sign-in group (above) narrows how often one caller can do either.

**Under D1 read replication, a revocation can lag on another device.** A session ended from one device is a deleted row, and a read on another
device can land on a replica that has not seen the delete yet. With `createD1Sessions` and a bookmark carrier, that device's reads start from its
own last bookmark or from any replica, so it can stay signed in until the replica catches up. Without read replication every read reaches the
primary, and a revocation holds on the next request. How the bookmark carrier routes a read is [`STORAGE_BINDINGS.md`][sb-1g] §1g.

---

## 9. Recovery never locks out or weakens an account

**No missing key, device or code may lock an account out, and none may let it in on less than it needed before.** Every way back below passes
through a second factor the user still holds. The one exception is the administrator's reset (§9e), by design.

| What was lost | What the user sees | How they get back in |
| --- | --- | --- |
| The ring key an authenticator-app secret is sealed under, or a secret that will not open under it | The verify page says the method cannot be checked right now, and offers their other methods | Step up with a passkey or a recovery code, then replace the app in place (§3c). Putting the key back in the ring instead makes the old enrollment work again |
| An authenticator app locked by repeated wrong codes (§4) | The verify page says the method is locked, and offers their other methods | Step up with a passkey or a recovery code, which clears the lock. If the user did not enter the wrong codes, they replace the app in place (§3c). With neither, an administrator clears the lock (§9e) |
| The account's emailed codes, locked by repeated wrong codes (§8) | Sign-in and step-up requests look as usual, and the email holds an unlock link instead of a code. A step-up's verify page says codes are locked once a code is submitted | Open the link and press its button, which signs nobody in, then ask for a code. If the link lapsed, ask for a code to be mailed a new link. An administrator's clear-lock or reset also clears it (§9e) |
| An authenticator-app row `purgeStaleTotpSecrets` dropped | The verify page, not the enrollment page | Step up with another second factor or a recovery code, then enroll the app again, since the purge runs only where it is mandatory (§9b) |
| The phone or security key itself | The verify page | Choose a recovery code, then replace the lost factor from the repair page (§9d) |
| The session secret | A signed-out session | Sign in again with the address and the second factor |
| The CSRF secret | A 403 on a form already on screen | Reload the page and submit again |
| Every second factor and every recovery code | No way to step up | An administrator resets the account (§9e) |

### 9a. Choosing a factor at step-up

**The verify page offers every second factor the user has confirmed, recovery codes included.** It presents the first in `offered` order that is not
locked, and links each of the others. The link names the kind as `?factor=<kind>` and keeps the return path, and the form posts to the same query.
The server presents the named kind only when it is one this user's resolution offers, so a forged value falls back to the default.

**An authenticator app its wrong codes locked (§4) is passed over for another held second factor**, never for recovery codes, which are not one
(§9c). Asked for by name, or held as the only second factor, it is presented with the notice that it is locked, before any code is sent, beside
the other choices. A submitted code still answers 422 `locked`. If the read of the user's factors fails, the page answers 503.

**A factor whose stored secret cannot be opened answers `unusable`, and costs no guess.** The authenticator-app factor opens the secret before it
spends an attempt, and the enrollment stays confirmed, so a key put back in the ring makes it work again. Verify re-renders at 422 with the notice
of §2b and the other methods, and logs `auth.factor.unusable` at warn with the factor's kind. That log is the operator's cue; what to do on it is
[`src/auth/README.md`][auth-readme]'s.

### 9b. A held factor is passed before any enrollment

**A user who owes an enrollment while holding a second factor or recovery codes passes one first.** `resolve` answers `enrollment-required` with
`stepUpKinds`, which names the offered second factors this user holds, and `recovery-code` when they hold codes. While that list is not empty and
the session holds no step-up mark inside `stepUpMaxAgeMs`, sign-in, verify, `require-auth` and `require-pending-enrollment` all send the user to
verify. A mark dated in the future counts as none. Verify measures the mark against the same window as the guards, so the two cannot bounce a user
between them. After the step-up they go on to the enrollment page.

Without this, holding the mailbox would be enough to enroll an authenticator of your own. The ordinary way to reach it is `purgeStaleTotpSecrets`.
The purge runs only where `totp-app` is offered as mandatory. It drops a stale row only from a user who holds another confirmed offered second
factor or an unused recovery code, and keeps the row of anyone who holds neither. It answers a `TotpSecretPurgeReport` counting both. A replacement
(§3c) seals the new secret under the active key, so a user the purge was keeping leaves its `kept` count by replacing the app.

<!-- rule:forge-auth-last-verified-stamp --> The purge measures staleness by `last_verified_at`: left NULL, the first run drops every long-standing
user's factor; stamped on a merely spent guess, it reaches no one.

**The enrollment pages take only an owed kind, and only on a fresh proof.** Every `/auth/enroll/*` page, begin and confirmation, the passkey
ceremony included, checks both in the handler. A kind the account does not owe is a 404, or a refusal in the ceremony's JSON. A user holding a
factor must have stepped up inside the window `require-fresh-step-up` measures the account pages with, `AUTH_FRESH_STEP_UP_MS` by default. A user
holding none has no step-up to give, so their sign-in must fall inside that window instead. `require-pending-enrollment` records the window, so both
mounts use the same one. A stale proof is sent to verify, or to sign in for a user holding no factor, and brought back to the page. Without this, a
stolen cookie could enroll the thief's own passkey or app while an enrollment is owed.

### 9c. Recovery codes sit beside second factors

**Recovery codes are required beside the second factors, and are not one of them.** `AuthSecondFactorOffering` takes them as `recovery`, apart from
`offered`, because a lost device or key would otherwise lock its users out. So an offering without codes, codes offered as the primary or among
`offered`, and a requirement set on codes are each a type error, and `createFactorRegistry` throws on the same shapes for a caller casting past the
types. Codes pass a step-up, but the user does not elect them, and they are neither mandatory nor optional: no minimum counts them (§2a).

**Codes are issued only to a user who holds a confirmed second factor and has stepped up inside the `require-fresh-step-up` window.** Both code
`POST`s check this in the handler, not through `require-fresh-step-up` alone, which a mount can turn off with `null`. Without it, holding the
mailbox would be enough to mint a way past the second factor. A user holding no such factor gets a 409, and a stale step-up is redirected to verify
and brought back to the codes page.

**The handler measures the step-up against the window the guard is configured with, never a window of its own.** A tightened `freshStepUpMaxAgeMs`
tightens code issuance with it, and `null` still demands a step-up in this session, of any age. Where `require-fresh-step-up` did not run, no
window exists and the handler sends the user to verify every time. The window is set at the mount ([`AUTH_MOUNTING.md`][am-2] §2).

**A new set replaces the old one only when the user selects "I have saved my recovery codes" and continues.** Generating a set stages it, and the
old set keeps working until the confirmation, so a set the user never saved costs them nothing. The handler refuses a confirmation without the box
at 422, showing no code again, and the form posts one code of the set back in a hidden field. That code names the set the page showed, so a set
staged since, in another tab, is refused rather than confirmed unseen. The user is not asked to type a code: the box is the confirmation.

**A confirming code outside the staged set spends the new set's own budget**, `maxAttempts`, held in the challenge store beside it, and never the
live codes'. A run of them cannot lock the user out of the codes they still hold. The confirmation that reaches the limit drops the new set, and so
does the lifetime `src/auth/factors/recovery-code.ts` gives a staged set running out. The page then says the new codes were not saved, and the user
generates a set again.

<!-- rule:forge-auth-recovery-codes-no-file --> **A set is shown once, with a download, copy and print.** The codes page presents a new set in a
grid, and tells the user to keep it somewhere safe now, because it will not be shown again. Its `DownloadButton` saves the set as a `.txt`, one
code per line, named after the auth host; the browser builds the file from the page, so no endpoint ever serves the codes. Only the SHA-256 of
each code is stored, and the page is sent `no-store`.

**Each code works once.** Using one spends it and, in the same batch, clears the user's spent guesses and any authenticator-app lock (§4). It also
revokes every personal access token the user holds (§10), in that batch, since a spent code is how a user takes an account back. A wrong code
spends a guess, against the same `maxAttempts` and `lockoutMs` budget the authenticator app uses. Spaces, dashes and letter case are ignored.

**Codes share the app's window but not its guess ceiling, and never lock.** A code is too long to guess, so a ceiling would protect nothing. A
lockable code would let whoever holds the mailbox and a session shut the way back too, leaving only the administrator's reset (§9e).

**A user who holds no unused codes is sent to generate them.** After every step-up or enrollment, a user holding a confirmed second factor and no
unused codes is redirected to the codes page. Enrolling is not a step-up, so after a first enrollment the user proves the new factor once on verify
before the codes page lets them generate.

**A user can hold a second factor without confirmed recovery codes**, between the enrollment and the first step-up that sends them to the codes
page, or after leaving it unconfirmed. That is accepted. Such a user who loses or locks the factor recovers through the administrator's
clear-lock or reset (§9e).

**A tests-state fixture account is written complete, never through the flow**: `forge auth user add --tests --totp` writes the codes confirmed
beside the app, derived from the app's secret ([`src/tooling/auth/README.md`][auth-tooling-provision]).

<!-- rule:forge-auth-fixture-recovery-codes-confined --> **A derived code set is for a fixture alone.** Recovery codes exist to survive the loss
of the authenticator app, and a set derived from the app's secret falls with it: whoever reads the secret off a lost phone holds the codes
too. A real account's set therefore comes from the factor's random mint.

**Removing the last second factor removes the codes with it**, in the same batch, so no account is left holding codes alone.

### 9d. A code lands on the repair page

**A step-up by recovery code always lands on the account's factors page with `?recovered=1`**, whatever return path the step-up began with, and
carries that path as `next` unless it is the factors page itself. The page says how many unused codes are left and to replace the sign-in method
that was lost, or to continue and do it later. A user holding an authenticator app the factor can replace is linked to replace it in place (§3c),
because a second app row is impossible. Where `next` was carried, a "Continue" button leads to it, naming the registered app it reaches in central
mode ([`AUTH_CENTRAL.md`][ac-2g] §2g). A code is spent on getting in, so the repair is the next thing the user is shown, and the way
on is beside it.

### 9e. The administrator's reset is the last resort

**The reset deletes the user's factors, passkeys, recovery codes and sessions, revokes every bearer token they hold, and clears the lock on their
emailed codes (§8), in one batch.** The control is on the account's admin factors page and posts to `defineAdminRoutes`'
`users.resetFactors`, which sits in `admin.users`, so `require-fresh-step-up` admits only an administrator who stepped up recently.

**The clear-lock control lifts a lock and keeps everything else.** It sits on the same page and posts to `defineAdminRoutes`' `users.clearLocks`,
in `admin.users` behind `require-fresh-step-up` as the reset is. In one batch it clears `failed_total` and `locked_at` on a locked authenticator
app, and on emailed codes that are locked or whose `failed_total` reached `AUTH_OTP_GUESS_CEILING`, writes one `locks-cleared` event naming the
administrator, and tells the account holder. It writes nothing where nothing is locked or at the ceiling, and leaves a count below the ceiling as
it is. A user who lost the factor itself, rather than had it locked, still needs the
reset. This is also the way back for a user holding a second factor without confirmed recovery codes (§9c).

**This is the one path below the second-factor minimum (§3c), and the one that lets an account in on less than it needed before.** It is for a user
who has lost every device and every code; a user with a recovery code left replaces a lost authenticator app in place instead (§3c). They sign in
with the address alone. Where a second factor is mandatory, they reach nothing until they enroll each mandatory kind, on the strength of the
mailbox, and are then sent to generate codes. Where none is, zero is already the minimum, and they are signed in. That is why the reset takes an
administrator rather than anything the user can do.

**An administrator cannot reset their own account or clear its locks.** The request answers 409 with the outcome `self`, and an unknown user
answers 404.

---

## 10. Personal access tokens

**There is no timing-safe compare, and none is missing.** A token is looked up by the SHA-256 of the whole token, and the stored row holds only that
hash. Each token carries `ACCESS_TOKEN_SECRET_BYTES` random bytes ([`src/auth/tokens/codec.ts`](../src/auth/tokens/codec.ts)), so how long the
lookup takes tells an attacker about the hash of a value they chose, and nothing about any token they do not already hold.

**A confirmed address change, a spent recovery code and the administrator's reset each revoke every token the user holds.** Each revokes them in the
batch of the change (§5, §9c, §9e), and only where the change landed, so a refused move or a wrong code revokes nothing. A token stolen before the
change would otherwise outlive it. No event or notice of its own records the revocation: the change's `email-changed`, `recovery-code-used` or
`factors-reset` row and notice stand for it, so notice copy for those types may say the tokens were revoked.

[ac]: ./AUTH_CENTRAL.md
[ac-2g]: ./AUTH_CENTRAL.md#2g-a-recovery-code-still-reaches-the-app
[ac-8]: ./AUTH_CENTRAL.md#8-central-mode-signs-no-token
[am]: ./AUTH_MOUNTING.md
[am-1]: ./AUTH_MOUNTING.md#1-the-mount-in-order
[am-2]: ./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[am-3]: ./AUTH_MOUNTING.md#3-what-forge-does-not-ship
[am-5]: ./AUTH_MOUNTING.md#5-what-mounting-costs-you
[auth-readme]: ../src/auth/README.md
[auth-readme-email-change]: ../src/auth/README.md#completing-an-address-change
[auth-tooling-provision]: ../src/tooling/auth/README.md#provisioning-an-integration-run
[fe-1c]: ./FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases
[fe-3e]: ./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5e]: ./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[n-5h]: ./NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[sb-1g]: ./STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sh-2h]: ./SECURITY_HARDENING.md#2h-form-action-lists-every-form-destination
[ucr-3c]: ./UI_CLIENT_RUNTIME.md#3c-resume-hydrates-registered-scopes-only
