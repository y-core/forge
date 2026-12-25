---
title: Input Validation
description: "The valibot facade, form parsing and its byte cap, CSRF protection, Turnstile bot defense, and the validate-at-boundary rule."
audience: consumer
defers:
  - src/validation/README.md
  - src/form/README.md
  - warden/canon/libs/BOUNDARIES.md
  - docs/FORGE_ERRORS.md
  - docs/SECURITY_HARDENING.md
  - docs/ROUTING_AND_MIDDLEWARE.md
---

# Input validation

## 1. Validation namespace (valibot facade)

### 1a. `v` namespace — complete valibot re-export

The facade keeps the valibot version single-sourced and lets forge bound its surface
([`CODE_RULES.md` §3b](../warden/canon/shared/CODE_RULES.md#3b-the-validation-facade) holds the import rule).

**A forge helper sits beside `v`, never inside it, and only while it carries behavior the pinned valibot does not.** `src/validation/mod.ts` lists
the helpers. Where valibot covers a behavior itself, forge ships no second name: the unknown-key guarantee of §1d is `v.strictObject`'s own.

### 1b. `v.safeParse` with `abortEarly`

**Form validation uses `abortEarly: true`, and `defineAction` passes it unconditionally (§1d).** One issue reaches the response however many fields
a caller breaks, so a submission cannot multiply the refusal it receives. Omit it only where a response is meant to enumerate every failing field,
as an API's may, and accept that a caller can then lengthen the refusal.

<!-- rule:forge-validation-issue-message --> Each part of an issue other than its path is a disclosure. `issue.message` embeds the rejected value,
`issue.expected` can be the source of the schema's own `v.regex`, and `issue.input` is the submission. `describeValidationIssue` therefore names the
failing field alone, bounded in depth and length, so the refusal varies only with which field failed. A log is no safe home for a rejected value
either ([`BOUNDARIES.md` §4a](../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes)), and the env validator's throw reaches the logger
and the debug `500` body. Env validation renders `field: reason` from `issue.type`, a closed vocabulary.

**`createVouchedCheck` is the one message that survives, because its author vouched for it.** Every `v.check` shares the issue type `check`, so the
type alone tells an operator nothing. Only the author knows whether a message interpolates its input, and a forgotten vouch costs detail, not
disclosure.

<!-- rule:forge-vouched-message-env-key --> The schema validates a value, and which key supplies it is the consuming app's choice. A message that
names one key sends an operator whose repo uses another looking for a variable that does not exist, and the `<field>:` prefix already locates it.

### 1d. `defineAction` — the schema contract

`defineAction` ([`ROUTING_AND_MIDDLEWARE.md` §2e](./ROUTING_AND_MIDDLEWARE.md#2e-a-page-or-action-names-its-route)) reads the body, runs the route's
body-content guards, validates against the schema and hands `handle` the schema's output.

**The schema is the only way in.** A `parse`/`validate` callback pair is refused because it guarantees only the order the two run in, and a
`validate` returning its argument would pass.

**Forge hands the schema every entry exactly as submitted, and offers no named-field reader.** Every entry reaches the schema, which gives
`v.strictObject` something to refuse. An absent field stays absent, which keeps `v.optional` reachable. A repeated key arrives as an array.

**A guard that consumes a field removes it, and nothing is dropped on a guess.** A CSRF or CAPTCHA token is not part of what the request asserts, so
a strict schema has no reason to declare it. Each is dropped only because its guard read it there; the derive-only rule is
[`ROUTING_AND_MIDDLEWARE.md` §2b](./ROUTING_AND_MIDDLEWARE.md#2b-action-only-routes-with-defineaction)'s.

<!-- rule:forge-body-schema-strict --> A `v.object` silently strips an undeclared field, so the route never learns a caller sent it.
`v.strictObject` refuses every key a caller can send, `__proto__` and `constructor` included, nested and behind a `v.union` alike. A page's `query`
schema meets the same contract, read through `convertFormToObject`. `src/validation/validation.test.ts` pins the guarantee.

**Normalizing form text is the schema's job, not the reader's.** The reader never sees which control produced a value, so it cannot tell a
`<textarea>` from an `<input>`, and a normalization the schema cannot see is written down nowhere. `createFormMultilineText` and `createFormDigits`
make a later length check mean one thing. Each only removes and never throws, because a throwing pipe action is a route defect answered `500` rather
than the `422` a bad value has earned.

**A refused body answers `422`, an oversized one `413`, a refused query `400`, and a throwing schema, hook or `handle` `500`.** A `422` is a
well-formed request the server understood and declined, carrying one `<li>` that names the failing field (§1b). `src/app/action.test.ts` and
`src/app/page.test.ts` pin each status.

**`onValidationError` receives the issues, not formatted strings.** How much of a caller's text travels back is a decision only the consuming app
can make, and the default chooses the field name alone (§1b).

**Transport guards attach as controller middleware; body-content guards live inside `defineAction`.** A transport guard decides from the envelope,
such as an origin, a header or a token it minted, and needs nothing from this route's form. A body-content guard decides from a field the form was
designed to carry, so it belongs where the body is read and the field is dropped. A rate limit keyed by identity or a route param is the one
transport guard inside, as `defineAction`'s `rateLimit` stage
([`SECURITY_HARDENING.md` §4e](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit)).

## 2. Form namespace — body parsing

### 2c. `parseFormData` — body read with size limit

**`parseFormData` memoizes the parse per request**, so CSRF verification and the action handler share one body read.

**The cap is enforced twice, and neither replaces the other.** A `Content-Length` check refuses an over-declared body before reading it. A streaming
byte counter caps a body whose `Content-Length` is absent or lies. Either refusal carries `413`.

**Every later call re-checks the bytes read against its own `maxBytes`.** A body is readable once, so a stricter caller gets its own `413` off the
shared parse rather than a re-read.

<!-- rule:forge-csrf-cap-matches-action --> The CSRF policy parses first under its app-wide cap (§3a). A route cap above it is a strict-first,
generous-second ordering, and the stream is already gone when the generous caller asks. `parseFormData` therefore throws a wiring error naming both
caps, which `isFormCapConflict` identifies, rather than a `413` that blames the uploader. The CSRF policy, the submission pipeline and
`readAuthSubmission` rethrow it to the error boundary, and a body that stops arriving because the client left with it.

**An uncaught refusal is the submission's fault, not the app's.** The boundary answers it a plain `400`, or `413` over the cap
([`FORGE_ERRORS.md`](./FORGE_ERRORS.md) §5b).

A body that is not a form is read with `readRequestBody` from `@y-core/forge/http`, which returns its refusal as a `Result`.

## 3. CSRF protection — the policy, keys, token minting

### 3a. The CSRF policy — guard mutating routes

**An app's CSRF protection is its one policy, the chain's `csrf`.**
[`ROUTING_AND_MIDDLEWARE.md` §3f](./ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once) owns why there is one, and the guard policy
table ([`ROUTING_AND_MIDDLEWARE.md` §3e](./ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder)) owns where its check runs.
The token is read from the `X-CSRF-Token` header, else the form field. The `Refusal` type (`src/context/types.ts`) lists every reason the policy
answers `403`.

<!-- rule:forge-csrf-field-name-derived --> `tokenField` renames the field per policy, so a module that spells the default reads a field the policy
may not write. `csrfFieldCtx` carries the name the policy in force chose
([`ROUTING_AND_MIDDLEWARE.md` §4a](./ROUTING_AND_MIDDLEWARE.md#4a-createcontextvar-typed-accessor)).

**An oversized body answers `413` and an unreadable one `400`, never a token `403`.** A size or parse failure reported as a token failure sends the
client after a problem that does not exist. RFC 9110 section 15.5.1 makes `400` the honest status for a request the server cannot read.

**A token lives `CSRF_MAX_AGE_MS_DEFAULT` (`src/form/config.ts`) unless `maxAgeMs` says otherwise.** WCAG 2.2.1 Timing Adjustable exempts only
limits over 20 hours, so the default sits above that. It also equals the auth session's idle bound, `AUTH_SESSION_IDLE_MS`, so a form left open in a
live session is not refused for its age alone. Below 20 hours, meeting WCAG 2.2.1 falls to the app: a warning before expiry and a way to extend it.

**`subject` is mandatory in the type, so every app decides how tokens bind.** A path-only token is minted on the public `GET`, so an attacker can
obtain one and plant it in a victim's request. Binding to the session scopes a token to one identity. `"session"` binds the chain session's id and
is the idiom for an app with a session; a resolver remains for another subject.

**The session goes on the context before the mint stage.** The chain registers `session` ahead of the policy, so `applyMiddlewareChain` holds this
by construction. An app that wires `app.use` by hand mounts `createCsrfMintStage` after its session middleware. Neither `form` nor `session` imports
the other: `app` resolves `"session"` and hands `form` the subject.

**A resolver that answers `undefined` or `""` is a refusal, never a path-only fallback.** Dropping the binding silently is the fixation risk above,
and a wiring error never buys an attacker the opt-out. A path-only token carries the empty subject, so binding to `""` would accept the token any
visitor can mint.

**`subject: false` is the only policy-wide path-only opt-out**, and as a literal it keeps every deliberately unbound policy greppable.
`unboundPaths` leaves the tokens of the paths it names path-only, judged by the token's target path. A path that takes a mutation with no token at
all stays on `exclude`.

### 3b. The CSRF key ring — import and rotation

**CSRF tokens are signed under the ring `importKeyRing` builds from the `APP_KEY` root (§5a), never under the auth key ring.** A rotation overwrites
the old key only once the token lifetime has elapsed, so the root's `ttl` guard lists that lifetime
([`CRYPTOGRAPHY.md` §7c](./CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard)). Every token is signed under the ring's `csrf` subkey, so a
ring shared with signed URLs or at-rest sealing shares no key with them.

### 3c. `issueCsrfToken` — token minting for form injection

**Each form render mints its own token, scoped to one action URL.** The token carries the minting request's timestamp and subject, so a token cached
across requests ages from the first render and fails under another session.

### 3d. `createCsrfToken` and `verifyCsrfToken` — lower-level API

**Use this API only for a route the chain's policy cannot cover**, such as a JSON API with its own token transport. Its `CsrfResult` reason is never
sent to a client ([`FORGE_ERRORS.md` §1c](./FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases)).

**A token is signed, not encrypted, so its path and `subject` are readable in the page.** The session id is not a credential: the cookie that
presents it is signed, and the id alone opens nothing. Readable claims keep the wire format fixed. A `subject` passed by hand obeys the same rule:
bind an id, never a bearer token or an email address.

## 4. Bot protection — Turnstile

### 4a. `verifyTurnstile` — Cloudflare Turnstile CAPTCHA

**A `defineAction` route names `turnstile: { action }` and does not call `verifyTurnstile`.** The pipeline verifies the token and drops its field in
one step (§1d). `tokenField` is fixed when the route is defined, because the field is dropped whether or not verification reaches the network. The
secret and the constraints resolve per request, because a secret lives in a binding and the expected hostname is usually the request's own. `action`
is checked against Turnstile's action format when the route is defined, and a token solved on another form's widget is refused as `action-mismatch`.
`auth`'s forms reach the same step through `AuthWebOptions.turnstile` ([`AUTH_MOUNTING.md` §8](./AUTH_MOUNTING.md#8-turnstile-on-the-auth-forms)).

**Forge supplies every per-request piece, and an override never sets the token field or the action.** `remoteIp` is `CF-Connecting-IP` only when the
chain declared `trustCfHeaders: true`, since a request that did not transit Cloudflare writes that header itself. A missing or blank
`TURNSTILE_SECRET_KEY` throws, so the guarded page answers `500`, never an unguarded form.

**`expectedHostname` is mandatory in the type, and an empty one is a refusal.** It is the anti-replay pin: a token minted on an attacker's site
carries that site's hostname.

**Cloudflare's testing secrets are honored only in an armed Worker, and every other build throws on one.** They make siteverify answer a fixed
hostname, so an app pinning its own would refuse every local submission.
[`src/tooling/cf/README.md`](../src/tooling/cf/README.md#running-the-app-locally) lists the builds that arm one. A deployed Worker left on a testing
secret answers `500` rather than verifying against a key anyone can solve.

**No env var and no option turns the relaxation on.** It lives in `src/form/turnstile.dev.ts`, reached only through the `#relax/turnstile` import,
so a deployed bundle holds no skip ([`NAMESPACES.md` §5i](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax)). `TURNSTILE_TEST_KEYS` ships from
`@y-core/forge/testing/form` alone, so no production Worker carries them by accident, and `forge cf secret set` refuses a testing secret for a
deployed Worker.

**`expectedAction`, `expectedCData` and `tokenField` each have a widget half**, named in
[`UI_CLIENT_RUNTIME.md` §2f](./UI_CLIENT_RUNTIME.md#2f-turnstile--the-token-its-messages-and-the-theme). Set one half without the other and every
token is refused, or a token minted on one form verifies at another endpoint.

**An unverifiable CAPTCHA fails closed.** A siteverify call that timed out says nothing about the caller, so the submission is refused.
`onBotDetected` receives the reason so an app can tell an outage from an attack.

<!-- rule:forge-turnstile-secret-server-only --> `siteKey` is the client-side half. The secret authenticates the app to siteverify, so a browser
that received it could call siteverify as the app.

### 4b. Guard refusal shape and its residual oracle

**A tripped guard answers in the shape of a validation refusal**, naming a declared field and never the token field. A bot cannot tell a Turnstile
rejection from a failed field.

**The named field is the schema's first declared field, and that is an accepted residual.** A caller who knows its body would have validated can
still infer a guard refused it. Closing that means synthesizing a plausible field, which manufactures a richer signal. An app that must hide the
distinction supplies `onBotDetected`.

**Every trip is logged at `warn`, naming the guard and, for Turnstile, the reason.** The caller cannot tell a trip from a validation failure, so
without the log line the operator could not either. A CAPTCHA that cannot pass would read as every submission failing its first field.

## 5. Config schemas for CSRF and Turnstile

`TurnstileConfigSchema` is the shape an `AuthTurnstileOptions.keys` override returns.

### 5a. The CSRF key is checked where config resolves

**`Config.get` checks each `APP_KEY` slot and the selector when the app resolves its config**. A short, mistyped or uniform key fails there,
naming the slot, rather than as a `500` on the first request that mints a token. `SLOT_REFUSAL` (`src/config/secrets.ts`) states the floor, and
[`SECURITY_HARDENING.md` §8](./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret) owns it.
