---
title: Identity and Credentials
description: "The identity domain and the tiers over it: key rings, the AES-GCM token codec, stores, factors and ceremonies; the mountable routes, guards and views; and the browser passkey controller."
audience: consumer
---

# `@y-core/forge/auth`

Your Workers app needs to know who a visitor is, which credential proves it, and what their session may then do. This namespace gives you
sign-in, passkeys, an authenticator app, address changes and an administrative console: a domain you can call directly, and a set of pages you
can mount over it.

```ts
import { importAuthKeyRing } from "@y-core/forge/auth";
```

Which subpath you reach for is decided by what you are building:

| Subpath | Reach for it when you are… |
| --- | --- |
| `@y-core/forge/auth` | calling the domain — key rings, stores, factors, flows. It builds no `Response`, touches no `Session`, renders nothing |
| `@y-core/forge/auth/web` | mounting pages, guarding routes, or replacing forge's markup |
| `@y-core/forge/auth/client` | bundling the browser half of the passkey ceremony, of `signoutClearsSiteData`, or of `auth-theme-link` (`AUTH_THEME_LINK_SCOPE`, adding `AUTH_THEME_PARAM` to the kit's account link and to an app's links to the relying sign-in routes ([Linking to the sign-in][relying-links]), [`AUTH_CENTRAL.md` §2f][ac-2f]) — a side-effect import, and `registerPasskeyPrfHandler` for a page that derives a key from a passkey |
| `@y-core/forge/auth/issuer` | running the central auth host that signs in every app ([`src/auth/issuer/README.md`][issuer-readme]) |
| `@y-core/forge/auth/relying` | building an app that signs in at that auth host ([`src/auth/relying/README.md`][relying-readme]) |

`auth/web` imports `auth`, never the other way round ([`NAMESPACES.md`][n-5h] §5h). The order you mount in, the route groups and the
seams you supply are [`AUTH_MOUNTING.md`][am] §1 to §3, and what each flow then does is [`AUTH_FLOWS.md`][af].

---

## Getting started

Everything the auth pages run against is built **per request** — a passkey ceremony is bound to this request's session, and every store needs a
binding off `c.env`. `createAuthRequestServices` builds all of it from one D1 client and the seams only you can supply:

```ts
import { AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS, importAuthKeyRing } from "@y-core/forge/auth";
import { createAuthRequestServices } from "@y-core/forge/auth/web";
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { createD1Client } from "@y-core/forge/storage/db";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS] }, { kind: "at-rest" }] },
});
const authKey = secret("AUTH_KEY");
const authKeys = createConfig({ authKey }, v.object({ authKey: authKey.schema }));

// Module scope: each call holds its own per-request memo, so build it once per option set.
const resolveServices = createAuthRequestServices<Env>({
  auth: { ring: (env) => importAuthKeyRing(authKeys.get(env).authKey) },
  db: (c) => createD1Client(c.env.DB),
  notifier: () => notifier,
  defer: (c) => (work) => c.executionCtx.waitUntil(work),
  confirmUrl: (c, token) => `${c.env.ORIGIN}/account/email-change/confirm?token=${token}`,
  unlockUrl: (c, token) => `${c.env.ORIGIN}/auth/unlock?token=${token}`,
  secondFactors: {
    "totp-app": { issuer: "Example", requirement: "mandatory" },
    passkey: { rpId: "example.com", rpName: "Example", origin: "https://example.com", requirement: "optional" },
  },
});
```

Hand `resolveServices` to `AuthWebOptions.resolveServices` and mount the pages as [Mounting the auth pages](#mounting-the-auth-pages) shows.
However many guards, loaders and actions ask for it, it builds each request's services once.

**The `ttl` guard lists every lifetime auth signs a token under**, so a rotation waits until nothing mailed under the old key can still be
opened: the emailed code's `AUTH_OTP_TTL_MS`, and the hour that an unlock link and an email-change link each live, `AUTH_OTP_UNLOCK_TTL_MS`. An
email-change flow you build yourself with `createEmailChangeFlow` and a `ttlMs` of up to 24 hours adds that lifetime to the list.

The seams with no default are `notifier` (next section), `defer`, `confirmUrl` and `unlockUrl`. Pass `executionCtx.waitUntil` or an equivalent as
`defer`; never run the work inline. `confirmUrl` names forge's own `emailChangeConfirm.show` route, on your origin and under the path you mount
`defineAccountRoutes` at, with the token as its `token` query parameter. `unlockUrl` names forge's own `unlock` route, on your origin and under
the path you mount `defineAuthRoutes` at, with the token as its `token` query parameter.

**`secondFactors` lists what a user may enroll after the emailed code**, in the order the pages list them and owed factors are enrolled in.
Any entry brings recovery codes with it. Leave it out and every sign-in is the emailed code alone. Where the host or the env varies, `rpId`,
`rpName`, `origin` and `issuer` also take a function of the request. An invalid `rpName` or `issuer` throws where it is
read. The next section is what each `requirement` demands.

**`address` defaults to the account's email**: the address a code goes to, the label an authenticator app shows and the name a passkey is saved
under. Pass `address` to read it from somewhere else.

**Hand `resolveServices` to the guards** as `services`, in `resolveAuth`'s options and `createAuthGuards`' `auth`, and pass what `createAuthGuards`
returns in `applyMiddlewareChain`'s `contributions`. The services set a new session's expiry, and the guards decide whether a request is still
signed in. Both go through the one store it builds per request, so one lifetime holds everywhere. To shorten it, pass `sessionOptions: {
absoluteLifetimeMs, idleTimeoutMs }` once; which values reach AAL2 is [`AUTH_MOUNTING.md`][am-5] §5.

`createAuthRequestServices` is the supported way to build the services: the store and flow constructors it calls are exported, and their TSDoc is
their only documentation.

**Back the session with `storage: "cookie"`.** A signed-in identity lives in D1, so the session only carries that row's token beside the visitor's
own state. Give the cookie a `maxAge` of at least the session's absolute lifetime — `createAnonymousSession`'s default `maxAge` passes, and the
chain throws at registration on one shorter or unset. [`AUTH_MOUNTING.md`][am-1] §1 has why, and what shortening the idle bound owes the visitor.

**An unusable key ring rejects the services rather than answering a `Result`**: resolving a binding throws, and operating on a resolved store
answers a `Result` ([`FORGE_ERRORS.md`][fe-5e] §5e).

---

## Mounting the auth pages

Build each route map once, turn the maps into href builders with `createAuthPaths`, put the guards into the middleware chain, then register the
pages. This is the common case:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import {
  defineAccountRoutes,
  defineAdminRoutes,
  listAuthEnrollmentPaths,
  createAuthPaths,
  defineAuthRoutes,
  createAuthGuards,
  registerAccount,
  registerAdmin,
  registerAuth,
  type AuthWebOptions,
} from "@y-core/forge/auth/web";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import { createAnonymousSession } from "@y-core/forge/session";

const csrfRing = (bindings: object) => importKeyRing(appKeys.get(bindings).appKey);

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

const options: AuthWebOptions<Env> = { resolveServices, paths, icon, turnstile: {} };
const limit = { binding: "LIMITER" }; // a `ratelimits` binding in wrangler.jsonc, declared in EnvSchema

applyMiddlewareChain<Env>(app, {
  securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
  trustCfHeaders: true, // a limit with no `key` counts per client IP
  bindings: EnvSchema,
  rateLimits: RATELIMITS, // generated beside EnvSchema by `forge cf gen env`
  session: createAnonymousSession<Env>({ ring: (env) => importKeyRing(appKeys.get(env).appKey), storage: "cookie" }),
  csrf: { ring: csrfRing, subject: "session" },
  contributions: [
    createAuthGuards<Env>({
      routes: { auth: authMap, account: accountMap, admin: adminMap },
      auth: { services: resolveServices, signinPath: paths.auth.signin() },
      web: options,
      enrollment: {
        factors: async (c) => (await resolveServices(c)).factors,
        enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
        stepUpPath: paths.auth.verify.show(),
        settledPath: paths.account.passkeys(),
      },
      origin: { allowedOrigins: ["https://example.com"] },
      rateLimit: { auth: limit, account: limit, admin: limit },
    }),
  ],
});

registerAuth(app, authMap, options);
registerAccount(app, accountMap, options);
registerAdmin(app, adminMap, options);
```

**Leave out a builder to leave out its pages.** Each of `defineAuthRoutes`, `defineAccountRoutes` and `defineAdminRoutes` is optional, and its
`register*` call goes with it. Why the chain comes before the routes, and the one order that works, is [`AUTH_MOUNTING.md`][am-1] §1.

**Name a `settledPath` your deployment serves.** The passkeys page answers 404 where no passkey factor is offered (see
[Choosing which factors a deployment offers](#choosing-which-factors-a-deployment-offers)).

**The `register*` calls map one loader and one action factory per page**: the `load*` loaders, the `create*Actions` factories and the
`auth*Schema` schemas their actions parse with, all exported from `@y-core/forge/auth/web`. Their TSDoc is their only documentation. To put a
shipped page inside a page of your own, use `resolveAuthView`
([Placing one auth page inside a page of your own](#placing-one-auth-page-inside-a-page-of-your-own)).

---

## Choosing which factors a deployment offers

The emailed code is the way in, and is all `primary` takes. `second` is the policy: which second factors a user may enroll, whether each one is
mandatory or optional, and the recovery codes beside them. A deployment that signs in by emailed code, makes everyone hold an authenticator
app, and lets them add passkeys as well looks like this:

```ts
import { createFactorRegistry } from "@y-core/forge/auth";

const factors = createFactorRegistry(enrollments, {
  primary: emailOtp,
  second: {
    offered: [
      { service: totpApp, requirement: "mandatory" },
      { service: passkey, requirement: "optional" },
    ],
    recovery: recoveryCodes,
  },
});
```

**Each `requirement` is the choice you are making: what the deployment demands of every user for that second factor.** `"mandatory"` demands that
every user hold that kind, and enroll it before they reach anything else; `"optional"` demands nothing, lets them add it if they want it, and asks
for it at sign-in once they have. There is no "any one of these" and no per-role requirement — [`AUTH_FLOWS.md`][af-2a] §2a is the ruling.
Consequences worth knowing before you pick:

- **A mandatory factor cannot be removed once it is the user's last of its kind.** The `totp` page offers replacing the app in place instead,
  and the `passkeys` page asks for another passkey first ([`AUTH_FLOWS.md`][af-3c] §3c). An optional factor can always be removed.
- **Optional factors are added from the account pages**, so mount `defineAccountRoutes`. Only a mandatory factor sends anyone to the enrollment
  pages.
- **`offered` order is the order owed factors are enrolled in**, and the listing order on the verify page and the account pages. Two
  mandatory kinds are enrolled one after the other, never chosen between.
- **Sign-up tells the visitor a second factor follows** wherever any offered factor is mandatory.
- **`recovery` is not optional.** A lost device would otherwise lock its users out ([`AUTH_FLOWS.md`][af-9c] §9c).

Leave `second` out and the deployment has no second factor: every sign-in is the emailed code alone. Offering a passkey or an authenticator app
as `primary` is a type error, and `createFactorRegistry` refuses it at construction for a caller casting past the type.

**Where `second` offers no passkey, set both `settledPath`s to a page the deployment serves**, such as the account root:
`AuthWebOptions.settledPath` and `createAuthGuards`' `enrollment.settledPath`. Otherwise a settled visitor lands on the passkey page, which answers
404 there ([`AUTH_MOUNTING.md`][am-1] §1).

Each shipped factor is built per request alongside the stores. The email-OTP, passkey and authenticator-app factors each take one seam that is a
`UserStore` read and is easy to miss: `EmailOtpOptions.address`, `PasskeyFactorOptions.subject`, `TotpAppFactorOptions.account`. The passkey factor
additionally takes **this request's session id**, which is what its challenge is bound to — a registry built once at bootstrap issues challenges
bound to nobody.

The recovery-code factor takes the factor store, a code store of its own, and the challenge store that counts a new set's confirmation guesses
apart from the live codes':

```ts
import { createChallengeStore, createRecoveryCodeFactor, createRecoveryCodeStore } from "@y-core/forge/auth";

const recoveryCodes = createRecoveryCodeFactor({ factors: enrollments, codes: createRecoveryCodeStore(db), challenges: createChallengeStore(db) });
```

Every numeric knob on a factor's options is optional, and each is bounded at construction with a message naming the bound it broke. Omit one
for the matching `AUTH_*` constant.

---

## Sending the codes and links yourself

**`createMailAuthNotifier` is the notifier to reach for.** It mails each code, link and notice through a `MailTransport` from
[`@y-core/forge/services/mail`][mail-readme], as plain text in forge's copy:

```ts
import { createMailAuthNotifier } from "@y-core/forge/auth";
import { createCloudflareEmailTransport } from "@y-core/forge/services/mail";

const notifier = createMailAuthNotifier(createCloudflareEmailTransport(env.EMAIL, { from: "auth@example.com" }), {
  timeZone: "Africa/Johannesburg",
});
```

`timeZone` (default `UTC`) is the zone expiry and notice times are written in, and an unknown zone throws when the notifier is built. `copy`
replaces the subject and text for the messages you switch on, and `render` adds an html part, which is only ever yours: `auth` renders no
markup. A failed send answers `AuthStoreError("unavailable", "notifier.send")`, logged as `auth.notify.failed` with the message kind and the
failure class alone. In development, hand it the logging transport from `@y-core/forge/services/mail/dev`.

To deliver some other way, implement the one method yourself:

```ts
import { AuthStoreError, type AuthMessage, type AuthNotifier, type AuthStoreResult } from "@y-core/forge/auth";
import { err, ok } from "@y-core/forge/result";

function mailFor(message: AuthMessage): Mail {
  switch (message.kind) {
    case "otp":
      return codeMail(message.code, message.expiresAt);
    case "email-change":
      return linkMail(message.url, message.expiresAt);
    case "otp-unlock":
      return linkMail(message.url, message.expiresAt);
    case "security-event": {
      const { notice } = message;
      return noticeMail(notice.type, notice.factorKind, notice.at, notice.type === "factor-guesses" ? notice.guesses : null);
    }
  }
}

const notifier: AuthNotifier = {
  async send(message: AuthMessage, signal: AbortSignal): Promise<AuthStoreResult<void>> {
    const delivered = await myMailer(message.to, mailFor(message), signal);
    return delivered ? ok() : err(new AuthStoreError("unavailable", "notifier.send"));
  },
};
```

**Switch on `message.kind` before reading a field.** A code carries `code`, an address change and an unlock link `url`, and a security notice
`notice` — which change happened, the factor it touched, and when — with no expiry. A `factor-guesses` notice also carries `guesses`, the wrong
codes entered since the factor in `factorKind` last worked: say so, as "N wrong codes were entered since you last used it". After a step-up by
passkey or recovery code, that factor is the authenticator app, so name it. An `otp-unlock` mail goes out when too many wrong codes have
locked the account's emailed codes, in place of a code: say so, and say that the link unlocks them and does not sign anyone in
([`AUTH_FLOWS.md`][af-8] §8). Write the notice as "this happened to your account; if it was not you, act", because
it is sent after the change, never to approve one. Which changes send one, and to which address, is [`AUTH_FLOWS.md`][af-7] §7.

**Key your notice copy by `AuthNotifiedEventType`, so a notice type you have not written fails to compile.** A forge release that adds one —
`factor-replaced`, for a replaced authenticator app — then breaks your build instead of mailing a blank:

```ts
import type { AuthNotifiedEventType } from "@y-core/forge/auth";

const NOTICE_SUBJECTS: Record<AuthNotifiedEventType, string> = {
  "factor-replaced": "Your authenticator app was replaced",
  ...OTHER_SUBJECTS, // …one entry for every other member of the union
};
```

Return `ok()` on success — not `undefined` — and `err(new AuthStoreError("unavailable", "notifier.send"))` on failure. For a code, the flows read
**any** failure as unavailable and refuse the attempt. An address-change link is mailed after the request has answered, so its failure, thrown or
returned, is logged as `auth.email-change.deliver.failed` and the user's next request after the cooldown mails a new one. For an unlock link, the
failure is logged and the next request after the cooldown mails it again. For a notice, the failure is logged as `auth.security-notice.failed` and
the change it reports stands.

**A code nobody could receive costs no cooldown.** When `send` fails, the email-OTP factor rolls the claimed cooldown back.

Forge aborts `signal` once its delivery deadline passes, and a `send` that rejects is read like one that returns an error, so the cooldown is still
rolled back. **Watch `auth.email-otp.deliver.failed`:** the factor logs it at `error`, with what `send` answered, whenever a code could not be
delivered. Nobody else sees that failure, because sign-in and sign-up send their codes after the response. Every store failure the factor meets is
logged the same way, as `auth.email-otp.<step>.failed`, an unlock link that could not be sent as `auth.email-otp.unlock.failed`, and a flow's own
deferred failure as `auth.signin.issue.failed` or `auth.signup.issue.failed`. `createAuthRequestServices` sends all of them, and the notices'
failures, to the request logger, or to the console without one; its `logger` option chooses another. A factor or flow built by hand takes
`logger` in its own options.

**Deferred work flushes its logger before it settles**, so the promise handed to `defer` also covers the writes of an asynchronous channel such
as `createKvLogChannel`. A flow flushes only its own logger, so give a hand-built factor the same logger as the flows that call it. Otherwise the
lines the factor writes during their deferred work are not awaited. `createMailAuthNotifier` flushes its own logger too, so its
`auth.notify.failed` line is written even when it does not share the flows' logger.

---

## Signing a visitor in without forge's pages

The flows are callable on their own, and `auth/web`'s actions are thin wrappers over these calls. Sign-in is two requests: a request that
defers the issue, and a completion.

```ts
import { redactSigninReason } from "@y-core/forge/auth";

const caller = { binding: browserBinding(session), sessionTokenHash: null }; // the same browser must present the same binding
const challenge = services.signin.request(email, Date.now(), caller); // returns immediately; the code is deferred
// …later, with what the visitor typed:
async function complete(code: string) {
  const outcome = await services.signin.complete(email, code, Date.now(), caller);
  if (!outcome.ok) return page(redactSigninReason(outcome.error));
  switch (outcome.data.resolution.status) {
    case "enrollment-required": {
      const { kinds, stepUpKinds } = outcome.data.resolution;
      return redirect(stepUpKinds.length > 0 ? verifyPath : enrollmentPageFor(kinds));
    }
    case "step-up-required":
      return redirect(verifyPath);
    default:
      return establish(outcome.data.user);
  }
}
```

**Every call that issues or checks an emailed code takes `caller`, an `AuthFactorCaller`.** Its `binding` is a value only this browser holds —
mint 32 random bytes once, keep them base64url-encoded in the visitor's session, and pass the same string on every call from that browser. The
code is bound to it, so a code typed into any other browser does not match. A `null` binding issues nothing and verifies nothing.
`sessionTokenHash` is the SHA-256 of the signed-in session's token, which a factor change spares when it signs other sessions out; it is `null`
before sign-in.

**A resolution that is not `satisfied` is a success, not a refusal** — a page to visit rather than a 4xx, and [`AUTH_FLOWS.md`][af-2c] §2c is
where each one sends the visitor. **An `enrollment-required` with a non-empty `stepUpKinds` goes to step-up first**, or a mailbox alone is enough to
enroll ([`AUTH_FLOWS.md`][af-9b] §9b). `requestStepUp` and `stepUp` run the second factor for a session that is already signed in.

**Pass every sign-in refusal through `redactSigninReason` before it reaches a page.** It folds `AuthSigninReason` into the notices a
visitor may be shown; the unredacted reason is for your logs and your branching ([`AUTH_FLOWS.md`][af-2b] §2b, [`FORGE_ERRORS.md`][fe-1c] §1c).
No other reason has a redactor, so render none of them.

Signup is one call — `services.signup.request(email, at, caller)` — and answers the same `AuthFlowChallenge` whether the address is new or already
registered ([`AUTH_FLOWS.md`][af-1] §1).

**The WebAuthn functions `@y-core/forge/auth` exports are the passkey factor's building blocks**: the `createPasskey*Options` builders, the
`verifyPasskey*` checks, `verifyAuthData` and `verifyClientData`. This README teaches no passkey ceremony outside the factor, and their TSDoc is
their only documentation.

---

## Completing an address change

**`registerAccount` mounts the page an email-change link opens.** `defineAccountRoutes` declares `emailChangeConfirm.show`, a `GET`, and
`emailChangeConfirm.submit`, a `POST`, both at `/email-change/confirm` under the account mount, and `registerAccount` maps them with
`loadEmailChangeConfirm` and `createEmailChangeConfirmActions`. Point `confirmUrl` at the `GET`, on your origin:

```ts
import { createAuthRequestServices } from "@y-core/forge/auth/web";

const resolveServices = createAuthRequestServices<Env>({
  ...servicesOptions,
  confirmUrl: (c, token) => `${c.url.origin}${paths.account.emailChangeConfirm.show(null, { searchParams: { token } })}`,
});
```

Its group, `account.emailChangeConfirm`, asks for no sign-in ([`AUTH_MOUNTING.md`][am-2] §2).

**The `GET` reads the link and spends nothing**, so a link scanner's prefetch changes nothing. The `POST` spends it. What the page renders
is an `EmailChangeConfirmState`, discriminated on `status`:

| `status` | When | HTTP status |
| --- | --- | --- |
| `confirming` | The `GET` of a link that reads; the page links to the account | 200 |
| `forwarded` | An `approve` link answered; the page says one step is left and links to the account | 200 |
| `moved` | The address changed and every session was signed out; the page links to sign-in | 200 |
| `replaced` | The `POST` of a link a newer request or a completed change retired | 422 |
| `unusable` | A missing, expired, reused or unreadable link | 422 |

A store outage answers 503. **A `GET` cannot tell a reused or replaced link from a fresh one**, because only the `POST` reads the store, so it
shows the form and the `POST` says why the link cannot be used. Why the change takes an approving link and a moving one, why the `GET` only
reads and why a move signs every session out are [`AUTH_FLOWS.md`][af-5] §5's.

**Replace the page through `AuthWebOptions.views.accountEmailChangeConfirm`.** The override receives `EmailChangeConfirmViewProps` and renders
each `state`; in `confirming` it posts `state.token` with the CSRF token to `submitPath`
([Replacing the markup of a shipped page](#replacing-the-markup-of-a-shipped-page)).

On the request side, render `AuthEmailChangeRequest.sentTo` and never the address the visitor typed: which address was mailed
depends on whether the account's own is verified.

---

## Managing accounts from an admin page

`createAuthRequestServices` resolves an **`AdminUserStore`** as `admin`, over the same D1 binding, and forge builds the `AdminUserService` over it
per request — the read-and-write surface the admin routes hold. A resolver you write yourself returns the store, never a service of its own.

**`UserStore` and `AdminUserStore` are two contracts.** A sign-in service given a `UserStore` cannot delete a user or set the admin flag, because
neither method is on the type it was given. Build the administrative one only where an administrative route needs it.

Every write answers an `AdminUserOutcome` rather than a boolean, so a refusal says which guard fired; `isLastAdminRefusal(outcome)` groups the
last-admin refusals. What each refusal means to a visitor, the prefix-only search, and the first-admin bootstrap are [`AUTH_FLOWS.md`][af-6] §6.

**The first-admin claim needs an administrator approval, and both halves answer 404 without one.** Setting it up is the next section.

**Deactivation takes effect on the next request, not the next sign-in.** Deactivating deletes every session the user holds, and
`resolveAuthIdentity` refuses a deactivated owner besides — so reactivating the account revives none of them, and the visitor signs in again. A
store outage denies without signing anyone out.

**An account a key of yours blocks is not removed.** Where an app table's key to `auth_users` is neither `ON DELETE CASCADE` nor `ON DELETE SET
NULL` on a column that can hold `NULL`, `remove` answers `referenced` and deletes nothing — the account's factors and credentials included — and the
admin page shows it as a 409 refusal. The migration lint refuses that key ([Applying the auth schema to your
database](#applying-the-auth-schema-to-your-database)); for one already in your database, delete or transfer the rows that reference the user, or
change the key, then call `remove`.

---

## Requiring administrator approval on a route

An approval holds a route until the visitor's session has presented a code you configured, such as an administrator code kept as a Worker
secret. Define one per deployment at module scope, then hand that same value to every place that uses it:

```ts
import { applyMiddlewareChain } from "@y-core/forge/app";
import { createAuthGuards, defineApproval, registerApproval, requireApproval } from "@y-core/forge/auth/web";
import { importKeyRing } from "@y-core/forge/crypto/keyring";

const csrfRing = (bindings: object) => importKeyRing(appKeys.get(bindings).appKey);

const approval = defineApproval<Env>({
  path: "/approve",
  code: (c) => c.env.ADMIN_APPROVAL_CODE,
  origin: { allowedOrigins: ["https://app.example"] },
  rateLimit: { binding: "APPROVAL_LIMITER" },
  ring: csrfRing,
  turnstile: {},
  icon,
  brand: authOptions.brand,
});

const authGuards = createAuthGuards<Env>({ ...guardOptions, approval });
applyMiddlewareChain<Env>(app, { ...chainOptions, trustCfHeaders: true, contributions: [authGuards, approval.contribution] });
registerApproval(app, approval);
app.use("/reports/*", requireApproval(approval));
```

**`approval.contribution` guards the prompt, and `registerApproval` maps it.** Without `registerApproval`, `requireApproval` sends visitors to
a path that answers nothing. Without the contribution in the chain, the prompt answers 500 rather than serving without its origin check and
rate limit. The contribution's limit keys under the chain's `trustCfHeaders`: without it, and without a `key` on the approval's `rateLimit`,
`applyMiddlewareChain` throws at registration. A correct code sends the visitor back to the page they were stopped on.

**Read `code` off `c.env` on every request.** If it returns `undefined` or `""`, every approved route and the prompt itself answer 404. A
deployment that has no code configured therefore has no approved routes, rather than open ones. Changing the code ends every approval granted
under the old one: the session holds a digest of the code signed with `ring`, never the code itself.

**Passing `approval` to `createAuthGuards` is what turns the first-admin claim on.** The `admin.elevate` group ends with `require-approval`, so the
visitor presents the code and then confirms the claim. If you leave `approval` out, a signed-in visitor gets 404 from both elevate routes.
`createAdminElevateActions` and `loadAdminElevate` also answer 404 on a route you mount yourself unless `requireApproval` runs ahead of them. Any
group of your own can also list `require-approval`, and it does not need `require-auth` before it.

**Decide the window and the bot defense when you define the approval.** `ttlMs` is how long a presented code holds; leave it out and the window is
`APPROVAL_TTL_MS`. The window runs on `Date.now`: `ApprovalOptions` takes no clock. `rateLimit` shall be given, because the prompt is open to
anyone and answers guesses at a shared code; forge picks no numbers. `turnstile` shall be given too, `{}` for every default: it reads its keys
and pins its token as `AuthWebOptions.turnstile` does, and takes the same `keys` and `verify` overrides. `view` replaces the prompt's markup with
your own component, which receives `ApprovalViewProps`.

**A route that answers JSON gets a 403 instead of a redirect.** Pass `requireApproval(approval, { medium: "json" })` for it.

**Signing in or out clears the approval.** A visitor who presented the code before signing in is asked for it again afterwards
([`AUTH_FLOWS.md`][af-6] §6).

**List `require-auth` ahead of `require-approval` where you want a revoked sign-in to end the approval too.** An approval rides the session rather
than the sign-in, so on a group without `require-auth` it holds until `ttlMs` runs out ([`AUTH_FLOWS.md`][af-6] §6).

---

## Guarding a route you wrote yourself

`createAuthGuards` builds the stack for every group in one call and is what a mount uses (`AUTH_ROUTE_GROUPS` is the table it cuts them from, and
[`AUTH_MOUNTING.md`][am-2] §2 says why each group is guarded as it is). How its `rateLimit` keys each group is [`AUTH_MOUNTING.md`][am-1] §1's. The
guard primitives, `resolveAuth`, `requireAuth`, `requireAdmin`, `requireEnrollment`, `requirePendingEnrollment` and `requireFreshStepUp`, are
exported from `@y-core/forge/auth/web` for a page you route yourself; each one's TSDoc says whom it admits.

**Every `auth`, `account` or `admin` map that holds a route needs a group of its own in the group table, the shipped one or the one you pass as
`groups`.** A group guards only its own map's direct routes, so `createAuthGuards` throws at registration on a route whose map no group names, and
on an `admin` route whose group lists no `require-admin`. A route added to a map the table already names, such as the `auth` or `account` root,
needs nothing new. Put an admin page in a nested map with a group listing the guards it needs, such as `["admin", "reports"]` with `admin.users`'
guards. An `admin` group non-administrators are meant to reach sets `admitsNonAdmins: true`.

**Every html group answers a non-form request with 415.** `createAuthGuards` puts `requireFormContentType` (`@y-core/forge/security`) in the
`shape` slot of each html group, ahead of the origin check, so a POST or PATCH to an auth, account or admin form route whose `Content-Type` is not
`application/x-www-form-urlencoded` or `multipart/form-data`, or that has none, never reaches CSRF or the action. The issuer's sign-out and
admin groups and an approval's `contribution` carry the same guard. The json ceremony groups have no `shape`; their action answers a non-JSON body
with its own 415. A removal is a `POST` to a `/remove` path (`passkeyRemove`, `totpRemove`, `users.remove`), so the body htmx sends with it
carries a form type, and an override's remove form uses `hx-post`.

**Mount `requireAuth` before any other guard except `resolveAuth`.** It puts the identity on `authCtx`, and every guard after it reads that
identity, so a wrong order fails on the first request rather than at construction.

**Answer a non-administrator with a page by passing `onRefuse`.** It receives the request and a `Refusal` whose `guard` is `"admin"`. On your own
route, hand it to the guard:

```ts
import { requireAdmin } from "@y-core/forge/auth/web";
import { createHtmlResponse } from "@y-core/forge/http";

requireAdmin({ onRefuse: (c, refusal) => createHtmlResponse(renderAdminOnlyPage(c), refusal.status) });
```

On a mount, pass it as `onRefuse` to `createAuthGuards`, answer the `admin` refusal, and return `undefined` for the rest. Which refusals
reach that hook, and where a declined one goes, is [`AUTH_MOUNTING.md`][am-1] §1:

```ts
import { createAuthGuards } from "@y-core/forge/auth/web";
import { createHtmlResponse } from "@y-core/forge/http";

createAuthGuards({
  ...guardOptions,
  onRefuse: (c, refusal) => (refusal.guard === "admin" ? createHtmlResponse(renderAdminOnlyPage(c), refusal.status) : undefined),
});
```

Which hook answers, and the log line, are the guard policy table's ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e). The admin pages and their
actions re-check the role themselves and answer through the same hook.

Read the identity through `authCtx` — `authCtx.get(c)` where a guard has run, `authCtx.getOptional(c)` otherwise. The store is read once per
request however many guards run, so mounting `resolveAuth` globally costs the guarded routes nothing extra.

**`resolveAuth` is not a gate, and an identity on `authCtx` is not a finished sign-in.** A visitor who proved one factor of two carries a full
identity while the step-up is still owed. Put anything that renders member data behind `requireAuth`; use `resolveAuth` for a nav that greets a
visitor by name, or a page whose anonymous and signed-in renders differ. A page mixing the two needs `requireAuth` on the half that is not public,
or its own check of `authCtx.get(c).stepUpAt`.

**Set the step-up window with `freshStepUpMaxAgeMs`, or pass `null` to turn `requireFreshStepUp` off.** The default window, and whom the
guard asks, are [`AUTH_MOUNTING.md`][am-2] §2. Recovery codes, and every account and admin action that changes something, are measured in their
handler against the same window, and under `null` still need a step-up in the session ([`AUTH_FLOWS.md`][af-9c] §9c).

**Pass `medium: "json"` to a guard on a route that a browser controller posts to**, so that it refuses in JSON rather than by redirect. What each
guard answers in that medium is [`AUTH_MOUNTING.md`][am-2] §2.

**An htmx request is redirected by navigation, not by a 3xx.** Every redirect auth sends — a guard's refusal, or an auth page's or action's
redirect — answers an htmx request with a 204 carrying `HX-Redirect`, so htmx loads the page rather than swapping it into the target. Your htmx
forms and links need nothing extra.

**After sign-in, an owed or stale step-up or an owed enrollment, the guards return the visitor to the page they were on.** `requireAuth`,
`requireEnrollment` and `requireFreshStepUp` record that page in the `next` parameter of the sign-in, verify or enrollment URL, or under
`AuthWebOptions.returnParam`, which `createAuthGuards` reads from the `web` option you pass it, the same options the pages are registered with.
Verify, each enrollment page and the recovery codes page carry it onward, and `requirePendingEnrollment` hands on the one its page was given. A
`next` on another origin is dropped at every hop:

- An htmx request records the page named by its `HX-Current-URL` header, whatever its method, so a visitor whose session expired mid-save lands
  back on the page holding the form. A header on another origin, or no header, records nothing.
- A request without htmx records its own URL when it is a GET or HEAD, and nothing otherwise, because a POST's URL has no page to return to.

**`resolveAuth` and `requireAuth` take `services`, the `createAuthRequestServices` resolver.** An anonymous request never asks it for the session
store, so a page view with no one signed in reads nothing from D1. A guard built without one throws rather than admit every visitor as anonymous.

**A store that cannot be read is answered 503, through the refusal hook.** `resolveAuth`, `requireAuth`, `requireEnrollment` and
`requirePendingEnrollment` take `onRefuse`, which receives `{ guard: "auth", status: 503, reason: "unavailable" }`. Without one, the chain's hook
answers, else plain-text `Service Unavailable`. A `json` medium answers `{ "error": "Service Unavailable" }` and asks no hook
([`FORGE_ERRORS.md`][fe-3e] §3e).

Between requests, a sign-in is written in one place per fact: `establishAuthSession`, `markAuthStepUp`, `revokeOtherAuthSessions`,
`clearAuthSession`, and `markAuthSigninPending` / `resolveAuthSigninPending`. Each of the first four writes to D1 and answers an
`AuthStoreResult`; on a failure the session is left as it was, so answer 503 and let the visitor retry.

`clearAuthSession` takes the same `{ keepVisitorData: true }` as `AuthWebOptions.signOut`, which keeps visitor data across sign-out
([`AUTH_MOUNTING.md`][am-1] §1).

---

## Issuing API tokens and guarding an API

A personal access token lets a script or another service call your API as one of your users. Build the service per request, over the store's D1
adapter:

```ts
import { createAccessTokenService, createAccessTokenStore } from "@y-core/forge/auth";
import type { AppContext } from "@y-core/forge/context";
import { createD1Client } from "@y-core/forge/storage/db";

const tokensFor = (c: AppContext<Env>) =>
  createAccessTokenService({
    store: createAccessTokenStore(createD1Client(c.env.DB)),
    prefix: "nt_",
    scopes: ["notes:read", "notes:write"],
  });
```

The scope list is typed from the literal you pass, so a scope you never configured is a compile error wherever the service or its guard is
asked for one. `prefix` is what a secret scanner keys on: a lowercase letter, then 1 to 15 lowercase letters or digits, then one underscore,
such as `nt_`; any other throws. **Every token expires**: `maxLifetimeMs` defaults to `AUTH_ACCESS_TOKEN_MAX_LIFETIME_MS`, and passing `null` is
the only way to admit a token that never does.

**Show the token once.** `issue` answers the plaintext and the stored record together, and only the SHA-256 of the plaintext is kept, so a
token the user did not copy is gone and they issue another:

```ts
const now = Date.now();
const issued = await tokensFor(c).issue({ userId, label: "Laptop CLI", scopes: ["notes:read"], expiresAt: now + 90 * 86_400_000 }, now);
// issued.data.token is the plaintext — render it on this response and never again.
```

A refusal is an `AccessTokenIssueReason`, or the store's `AuthStoreError`. An `expiresAt` shall fall in `(now, now + maxLifetimeMs]`.

`list(userId)` answers the user's tokens for a settings page, and `revoke(id, userId, at)` carries the owner, so a token id belonging to somebody
else revokes nothing.

**Guard the API routes with `requireBearer`, and read the token off `accessTokenCtx`:**

```ts
import { accessTokenCtx, requireBearer } from "@y-core/forge/auth/web";

app.use("/api/*", requireBearer({ tokens: tokensFor, scopes: ["notes:read"] }));
// …in a handler:
const { userId, id } = accessTokenCtx.get(c);
```

It reads the `Authorization` header and nothing else — a session cookie or an `?access_token=` query parameter is not a credential here — and
the token shall hold every listed scope. The refusals follow RFC 6750:

| Request | Status | `WWW-Authenticate` |
| --- | --- | --- |
| No `Bearer` credentials | 401 | `Bearer` |
| A token that is malformed, fails its checksum, is unknown, revoked or expired | 401 | `Bearer error="invalid_token"` |
| A valid token missing a scope | 403 | `Bearer error="insufficient_scope", scope="…"` |
| The store cannot be read | 503 | none |

**Rate-limit by token, after the guard.** A limit keyed on the token belongs at the route ([`SECURITY_HARDENING.md`][sh-4e] §4e). A
`defineAction` or `definePage` submission declares it as `rateLimit`, whose stage runs after `requireBearer` has admitted the token:

```ts
import { accessTokenCtx, requireBearer } from "@y-core/forge/auth/web";

import { defineAction } from "../handlers";

app.use("/api/*", requireBearer({ tokens: tokensFor, scopes: ["notes:write"] }));

export const createNote = defineAction(routes.createNote, {
  schema: NoteSchema,
  rateLimit: { binding: "API_LIMITER", key: (c) => accessTokenCtx.get(c).id },
  handle: async (data, c) => saveNote(accessTokenCtx.get(c).userId, data),
});
```

A `GET` route or one without a `schema` mounts `createRateLimiter` from `@y-core/forge/security` in its controller `middleware` with the same
options. A guard group's own `rateLimit` cannot do this: it runs before the group's guards, when no token has been admitted yet.

**Restrict a token to some of your own records in your own table**, keyed by the token's `id` — a notebook allowlist, say. Forge's table holds
only what verifying the token needs.

**A token is `{prefix}{secret}{checksum}`**: 39 base32 characters of secret, then 7 of checksum, the base32 of the big-endian CRC-32 of
everything before it. A scanner matches the prefix followed by 46 characters of the RFC 4648 base32 alphabet, and confirms a hit offline by
recomputing the CRC over all but the checksum, without ever calling you.

**A deactivated owner's tokens stop verifying at once** and verify again on reactivation; deleting the user removes their tokens in the same batch.

**A confirmed address change, a spent recovery code and the administrator's reset revoke every token the user holds**, and a script that held
one needs a new one ([`AUTH_FLOWS.md`][af-10] §10).

---

## Showing a navbar that knows the viewer

`renderAuthNav` answers what a per-request navbar needs — the filter tokens this viewer holds, and a sign-out control carrying a token minted
through the app's CSRF policy (`issueCsrfToken`) — as a `NavState` (`@y-core/forge/ui/chrome`), shaped to spread straight onto `Navbar`:

```tsx
import { renderAuthNav } from "@y-core/forge/auth/web";
import { Navbar } from "@y-core/forge/ui/chrome";

const nav = renderAuthNav({ signoutPath: paths.auth.signout() });
// …per request, in the layout:
<Navbar config={primaryNav} resolveHref={resolveNavHref} icon={AppIcon} {...(await nav(context))} />;
```

Mark each item in your own nav definition with the tokens that may see it — `filters: [AUTH_NAV_FILTERS.anonymous]` on sign-in,
`[AUTH_NAV_FILTERS.admin]` on an admin destination — and `activeFilters` does the rest. An administrator holds `signedIn` **and** `admin`, so an
item marked for members does not vanish for them. Which items carry which tokens is yours to decide.

**Marking an item does not gate the route.** `filters` only decides what the bar paints — the item's `href` is in the delivered HTML whatever the
viewer holds. The destination still needs its own guard (`requireAuth`, `requireAdmin`).

`renderAuthNav` returns a **factory**, so call it at module scope and reuse the resolver it hands back per request. On a request the app's CSRF
policy does not cover — one under its `exclude`, or outside narrowed `paths` — a signed-in viewer's slot is a link to the sign-out confirm page,
which mints the token, in place of the form. **Keep the policy's default `paths: ["*"]`** so sign-out takes one step: it already covers every page
the bar renders on, the 404 page included, where a list of the bound auth targets leaves pages uncovered. Under it a mutation to a URL no route
matches answers `403` before the `404`, which is deliberate ([`ROUTING_AND_MIDDLEWARE.md`][ram-1e] §1e). It reads the identity off `authCtx`, so
`resolveAuth` or a `requireAuth` shall run before the layout renders. An anonymous request gets `activeFilters` and an empty slot map. On a bar
composed with `createPrimaryNav`, export the resolver as the `state` of a contribution in the list the app root passes it, and spread
`resolveNavState(nav, c)` instead, which merges it with every other contribution's state.

The sign-out slot is a function of where the bar places it: inside a menu the button is `role="menuitem"`, and at bar level or in the collapsed
copy it is a plain button. `signout.menuitem` overrides that in every place. To put the control somewhere other than a `Navbar`, call the slot
yourself. A `NavState` slot may also be a plain node, so narrow it first:

```tsx
import { AUTH_NAV_SIGNOUT_SLOT } from "@y-core/forge/auth/web";

const slot = (await nav(context)).slots[AUTH_NAV_SIGNOUT_SLOT];
const signout = typeof slot === "function" ? slot({ inMenu: false }) : slot;
```

**Pass `accountHref` to link the viewer's account page.** The link takes the `AUTH_NAV_ACCOUNT_SLOT` slot, `account`, beside the sign-out, and
is shown to a signed-in viewer only: an anonymous request still gets an empty slot map. Inside a menu it is `role="menuitem"`, as the sign-out
is. A `slot` that names the account slot while `accountHref` is set throws at construction, because the sign-out would replace the account
link. `createAuthRelying` sets `accountHref` to the auth host's account page ([`src/auth/relying/README.md`][relying-readme]).

---

## Showing an account's recent security activity

No shipped page lists an account's security events, so render `SecurityEventListView` from a page of your own, with the rows
`createSecurityEventStore` reads:

```tsx
import { createSecurityEventStore } from "@y-core/forge/auth";
import { SecurityEventListView } from "@y-core/forge/auth/web";

const events = await createSecurityEventStore(db).listByUser(identity.userId, { limit: 20 });
if (!events.ok) throw events.error;
<SecurityEventListView rows={events.data} olderPath={null} newestPath={null} icon={icon} level={2} />;
```

Each row names the event, then on one muted line the factor it concerned and "by an administrator" where one made it, beside the UTC date and
minute. It never shows a session id or an administrator's id. The labels are forge's, so a new `AuthSecurityEventType` arrives labeled. The view
does not read: pass the page you read, and `olderPath` and `newestPath` where an older or a first page exists, which it links as "Older" and
"Newest". Its root carries `AUTH_SECURITY_EVENT_LIST_ID`.

---

## Replacing the markup of a shipped page

`AuthWebOptions.views` takes one override per page name, and each entry receives exactly the props forge's own view receives:

```tsx
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = {
  resolveServices,
  paths,
  icon,
  turnstile: {},
  views: { signin: (props) => <MySignin {...props} /> },
};
```

An entry typed for the wrong page is a **compile** error rather than a view reading `undefined`. Each shipped view also accepts `class` and
`level` for placement. The factors page swapped into the admin edit page as an htmx fragment resolves at `level` 2, under that page's `<h1>`; if
you render the edit page at another level, set the fragment's in a `views.adminUserFactors` override.

To put one page inside a page of your own rather than replacing it, see
[Placing one auth page inside a page of your own](#placing-one-auth-page-inside-a-page-of-your-own).

Some shipped views take props an override shall supply as well: `PasskeyEnrollView` needs `exit` and `csrfHeader`,
`AdminUserEditView` needs `self`, and `TotpEnrollView` needs `codeDigits` and `codePeriodSeconds` — read off the factor, never hard-coded.

**The sign-in, sign-up, verify, passkey-enroll, authenticator-app and recovery-codes views receive `appName`** through `AuthJourneyProps`: the
registered app the sign-in continues to, set on every render, a refused submission's re-render included, where `AuthWebOptions.journey` resolved the
return-to to one. Render it as forge's own views do, or leave it out; an override that ignores it still compiles.

**Name your auth host with `AuthWebOptions.brand`**, `{ name, logo? }`. The top bar of every page forge frames in `AuthLayout` draws the
name at its left, beside the `logo` image URL where you give one: the auth pages, and the issuer's refusal and access-denied pages. The
approval prompt draws it where you hand `defineApproval` the same value as `brand`. The admin pages are not on the frame and draw no brand. The
image is decorative, since the name already says whose sign-in it is. Without `brand` the left of the bar stays empty and the bar keeps its
place:

```ts
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = { resolveServices, paths, icon, turnstile: {}, brand: { name: "Acme ID", logo: "/assets/logo.svg" } };
```

**Lay an override out with `AuthLayout`, `AuthStep` and `AuthStepIndicator`** from `@y-core/forge/auth/web`. `AuthLayout` renders one
phone-width column: it fills a small screen, and from `sm:` up it sits in a thin frame on a muted backdrop, under a top bar holding your brand at
the left and one ghost link at the right. Hand it the `topBar` your view receives and the bar draws what `resolveAuthView` resolved. `AuthStep`
renders one task: its `heading`, `description`, body, a full-width `action` and a row of `links`, with an `AuthStepIndicator` in its `progress`
slot where the journey has several steps:

```tsx
import { AuthLayout, AuthStep, AuthStepIndicator, type SigninViewProps } from "@y-core/forge/auth/web";
import { Button, Form, Link } from "@y-core/forge/ui/core";

const MySignin = ({ topBar, submitPath, signupPath, csrfToken, csrfHeader }: SigninViewProps) => (
  <AuthLayout topBar={topBar}>
    <AuthStep
      heading='Sign in'
      progress={<AuthStepIndicator steps={["Email", "Code"]} current={0} label='Sign-in steps' />}
      action={
        <Button type='submit' form='signin'>
          Send a code
        </Button>
      }
      links={<Link href={signupPath}>Create an account</Link>}>
      <Form id='signin' action={submitPath} csrfToken={csrfToken} csrfHeader={csrfHeader}>
        {/* the email field */}
      </Form>
    </AuthStep>
  </AuthLayout>
);
```

`AuthStep`'s heading is an `<h1>` unless `level` says otherwise, and its `action` sits outside the form, so a submit there names the form with
`form`. `AuthStepIndicator` needs its `label`, since the list names nothing by its contents.

Forge's own views are built this way. Each puts its root id on the `<main>` (`AuthLayoutProps` takes `id`), which its htmx form swaps the
re-rendered view over. At a `level` below 1 each renders the bare `AuthStep`, carrying the id and your `class`, and no `<main>` or top bar, so it
nests in a page of yours that holds its own.

**Some views update themselves in place.** Their htmx forms swap the action's answer, which is the whole view re-rendered, over the view's root
with `outerHTML`. `PasskeyListView`, `PasskeyEditView`, `TotpEnrollView` and `AdminUserEditView` do, and each root id is a constant exported from
`@y-core/forge/auth/web` beside its view, such as `AUTH_PASSKEY_LIST_ID`. The action answers with your override when you have one, so an
override of one of these pages that submits by htmx does the same: it puts the id on its own root and targets it.

```tsx
import { AUTH_PASSKEY_LIST_ID, type PasskeyListViewProps } from "@y-core/forge/auth/web";
import { Button, Card, Form } from "@y-core/forge/ui/core";

const MyPasskeys = ({ rows, paths, csrfHeader }: PasskeyListViewProps) => (
  <Card id={AUTH_PASSKEY_LIST_ID}>
    <Card.Header>
      <Card.Title>
        <h1>Your passkeys</h1>
      </Card.Title>
    </Card.Header>
    <Card.Content>
      {rows.map(({ credential, csrfToken }) => (
        <Form
          csrfToken={csrfToken}
          csrfHeader={csrfHeader}
          hx-post={paths.passkeyRemove({ id: credential.id })}
          hx-target={`#${AUTH_PASSKEY_LIST_ID}`}
          hx-swap='outerHTML'>
          <Button type='submit'>Remove</Button>
        </Form>
      ))}
    </Card.Content>
  </Card>
);
```

A page of your own that embeds one of these views renders a single copy of it, and gives no other element its id. The swap replaces the first
element carrying the id, which is not always the view that sent the request.

**Render `choices` in a `verify` override.** They are the links to the user's other confirmed factors, and without them a user whose first factor
cannot be checked has no way to pick another.

The pages render into the shell your app registers, the same one every other mount renders into ([`ROUTING_AND_MIDDLEWARE.md`][ram-6] §6).

---

## Placing one auth page inside a page of your own

`resolveAuthView` resolves one auth page against this request the way forge's own loader does, and hands back its props and the node built from
them. Forge's own route would answer the same paths, the same CSRF token and the same refusals:

```tsx
import { AdminUsersView, AUTH_VIEW_GUARDS, resolveAuthView } from "@y-core/forge/auth/web";

// A page of yours whose route runs the admin.users guards:
async function usersPanel() {
  const view = await resolveAuthView(c, authOptions, { name: "adminUsers", guarded: AUTH_VIEW_GUARDS.adminUsers });
  if (!view.ok) return view.error; // the redirect, 404 or 503 forge's own route would answer
  return page(<AdminUsersView {...view.data.props} class='mt-8' level={2} />, view.data.status);
}
```

**Return `view.error` as it stands.** It is a `Response`, already the refusal forge's own route would give.

**Place `view.data.node` as it is when forge's placement suits.** It is `props` applied to your `views` override for that page, or to forge's
own view where you have none. Render a view from `props` yourself to place it differently, or to compose markup of your own.

**Place the view with `class` and `level`.** Every view accepts both. `class` is composed onto the root after the view's own classes, so your
width or margin wins. `level` sets the heading tag from the view's place in your document, never from its size: a page with its own `<h1>` passes
`level={2}`. A view built on `AuthLayout` drops its `<main>` at that level too. Pass neither and the markup is byte-identical to forge's own route.

**Pass `guarded` for a guarded page, and run those guards on your route.** `AUTH_VIEW_GUARDS` names them per page, and a guarded page called
without `guarded` throws. Your route also sits under the same `csrf` policy as the path the form posts to. Why both hold, and which guards the
call checks again, is [`AUTH_MOUNTING.md`][am-6] §6.

---

## The account pages

**The account home is the hub.** `registerAccount` serves it as the `home` route of `defineAccountRoutes`, the `accountHome` view: who is signed
in, then one full-width row per account page, split by separators, each opening it: Sign-in methods, Passkeys, Authenticator app, Recovery
codes, Sessions, Recent activity and Email. The passkey, authenticator-app and recovery-code rows show only where the deployment offers that
factor. The home has no primary button on an ordinary visit.

**Every account subpage's top bar goes up one level.** The sign-in methods, passkeys, authenticator-app, recovery-code, sessions, activity and
email pages link "‹ Account"; a passkey's own page, its rename page and the passkey enrollment link "‹ Passkeys"; the authenticator-app
replacement links "‹ Authenticator app". A journey page (sign-in, sign-up, verify, an owed enrollment, the recovery codes that end an onboarding)
has no top-bar link: its Continue is the way on.

**A settled account write sends the visitor to the parent page, which confirms it in a toast.** Renaming or removing a passkey lands on the
passkey list, adding, replacing or removing an authenticator app lands on the account home or, for a replacement, the authenticator-app page,
confirming recovery codes lands on the account home, and signing sessions out stays on the session list. The write leaves an `AuthNotice` in the
session's flash, and the page it redirects to draws it as a success `Toast` above its column. An htmx form gets `HX-Redirect` instead of a 303.
A write inside a journey keeps its journey's target and flashes nothing: a recovery-code confirmation carrying `next`, or ending an onboarding,
and an authenticator app added while recovery codes are still owed.

**`/account/activity` lists the account's security events** in a table, newest first and 25 to a page, as the `accountActivity` view behind
the account section's guards. "Older" pages on by `?after=` the last event's id, "Newest" returns to the first page, and a cursor that is not
a UUID redirects to the plain path. It reads `AuthRequestServices.events`, which `createAuthRequestServices` builds with
`createSecurityEventStore`; a `resolveServices` of your own adds it. A failed read answers 503.

### Linking back to the app

On a central auth host, an app's account link carries `?client=` with its client id. The account home's top bar then shows a ghost "‹ Back to
{name}" linking to that app, and no Continue. **The account pages remember the app in the `__Host-auth-return` cookie**, so a visitor who moves
from the home to a subpage and back still has the way out. The cookie holds only the client id, unsigned, host-only, `Secure`, `HttpOnly`,
`SameSite=Lax`, for `AUTH_SESSION_MAX_MS`, and sign-out clears it. Every read goes through `journey.resolveReturn` again, so a client disabled
since the visit links nowhere.

A page of your own renders the same way back with `resolveAuthReturn`, handing the link to `AuthLayout`'s top bar:

```tsx
import { AuthLayout, AuthStep, requireAuth, resolveAuthReturn } from "@y-core/forge/auth/web";
import { getAppContext } from "@y-core/forge/context";
import { renderToString } from "@y-core/forge/render/jsx";
import { get } from "@y-core/forge/router";

app.map(get("/help"), {
  middleware: [requireAuth<Env>({ services, signinPath, factors, stepUpPath })],
  handler: async (context) => {
    const returnTo = await resolveAuthReturn(getAppContext<Env>(context), authOptions);
    const link = returnTo === null ? undefined : { href: returnTo.href, label: `Back to ${returnTo.name}`, kind: "app" as const };
    const page = await renderToString(
      <AuthLayout topBar={{ brand: authOptions.brand, link }}>
        <AuthStep heading='Help' />
      </AuthLayout>,
    );
    return new Response(String(page), { headers: { "content-type": "text/html; charset=utf-8" } });
  },
});
```

**`resolveAuthReturn` asks for the `client` of a `GET` carrying exactly one well-formed one, and otherwise for the client the cookie names.** It
calls `AuthWebOptions.journey.resolveReturn` once, and remembers a client that resolver vouched for. An auth host without `journey`, a repeated,
empty or non-UUID `client` with no cookie behind it, and a cookie holding no UUID answer `null` without a read. `createAuthIssuerJourney` from
`@y-core/forge/auth/issuer` implements `resolveReturn` over its stores: an enabled client links to the origin of its first registered redirect
URI, and an unknown or disabled client, a store failure or an origin that is not https links nowhere. `AuthLayout` draws no `app` link whose
`href` is not a serialized https origin, whatever resolver produced it, and the query value is never echoed ([`AUTH_CENTRAL.md`][ac-2e] §2e).

---

## Including the auth views in your CSS

`forge.css` does not scan the auth views, so an app that mounts them imports the namespace's own `@source` lines into its stylesheet:

```css
@import "@y-core/forge/auth/sources.css";
```

Those paths are relative to the file that declares them, so they resolve wherever the package landed — a hoisted install, pnpm, a workspace or a git
dependency. **Do not judge the import by comparing built stylesheets**: forge's `ui` scan set can already produce every class the auth views use, so
both builds may come out the same. Keep the import even when they match. The file also registers the `--spacing-auth-frame` token, the
minimum height of the frame `AuthLayout` draws from `sm:` up; without it the frame shrinks to its content.

The views also draw their glyphs from **your** sprite rather than a bundled one. `AuthWebOptions.icon` is a `ForgeIcon<AuthIconName>`, and that
union names every symbol your sprite shall cover; where to get them is [`AUTH_MOUNTING.md`][am-3] §3.

---

## Running the passkey ceremony in the browser

Import the controller for its side effect, before `resume()`:

```ts
import "@y-core/forge/auth/client"; // registers the auth scopes, and every scope ui/core markup names
import { resume } from "@y-core/forge/ui/client";

resume();
```

**Without that import the ceremony buttons render correctly and do nothing.**

The controller speaks each outcome through `announce()`, so **the page needs `<Announcer />` from `@y-core/forge/ui/core`** in its layout: a
refusal interrupts, a success does not. Without one the ceremony still works and says nothing to a screen reader.

When you render a ceremony root yourself, take every attribute name and default from the `PASSKEY_*` constants in `@y-core/forge/auth`
([`NAMESPACES.md`][n-5h] §5h).

**A token per endpoint, never one shared** — the app's CSRF policy binds a token to a path, and a ceremony spans two ([`AUTH_FLOWS.md`][af-3] §3).

To react to a ceremony from your own code, listen for `PASSKEY_OUTCOME_EVENT` on the scope root: its `detail` is a `PasskeyOutcomeDetail`, whose
`reason` is absent exactly when the ceremony succeeded. When a guard refused a step with `application/problem+json`, `status` carries that
status — `429` for a spent rate limit, say — and the body is never shown. The scope root is hand-rendered rather than wrapped in `Resumable`
([`UI_CLIENT_RUNTIME.md`][ucr-2a] §2a).

---

## Deriving an in-page key from a passkey

Give `createPasskeyFactor` a `prf` option, and the ceremony asks the authenticator for a 32-byte secret that only the page ever sees:

```ts
import { createPasskeyFactor } from "@y-core/forge/auth";

createPasskeyFactor({
  ...passkeyOptions, // …the factor's other options
  prf: {
    registration: (userId) => saltFor(userId),
    stepUp: async (userId, credentialIds) => new Map(await saltsFor(userId, credentialIds)),
  },
});
```

`registration` returns the salt a new passkey is first evaluated with, or `null` to ask nothing of this user. `stepUp` returns a salt per
credential id, and an id you leave out is asked for nothing. A salt is any non-empty `Uint8Array`, and it need not be secret.

Take the output in the page, before the ceremony navigates:

```ts
import { registerPasskeyPrfHandler } from "@y-core/forge/auth/client";

registerPasskeyPrfHandler(async ({ credentialId, output }) => {
  if (output === null) return; // this passkey returned no PRF result — fall back
  await unlockWith(credentialId, output);
});
```

**Test `output` for `null`**, the one signal [`AUTH_FLOWS.md`][af-3d] §3d trusts, which also says why the output never reaches your server. A
registration already returns the bytes a later step-up with the same salt will, so you can wrap a key at once.

A handler that throws does not stop the ceremony succeeding or navigating. Only the last handler registered is called, and
`registerPasskeyPrfHandler` returns the function that removes it.

---

## Sealing a value into a link of your own

`encodeAuthToken` seals a payload under AES-256-GCM with a per-purpose subkey, and `decodeAuthToken` opens it again, answering a `Result`. Use
them where a value has to survive a round trip through an email or a URL and shall not be readable on the way.

A token is authenticated before it is judged expired, so a reason is trustworthy when you get one. `AuthTokenReason` is for your logs and your
branching, never for a client.

**`AuthTokenPurpose` is `"identity" | "verify"`, both are taken, and `identity` in particular is not a spare** — it is the email-change
purpose. A new use needs a purpose of its own, which is a change to this namespace rather than a call you can make. The ring's other subkeys,
`totpWrap` for sealed TOTP secrets, `unlock` for the links that unlock emailed codes and `nonce` for `deriveAuthNonceKey`, are forge's own:
`encodeAuthToken` and `decodeAuthToken` throw on each, so no key bytes serve two uses.

A value you store rather than send belongs in [`@y-core/forge/crypto/keyring`][keyring-readme], not in a token with a long TTL.

---

## Applying the auth schema to your database

`src/auth/schema.sql` is the **desired state**. **This library ships no SQL that runs**, and nothing is generated beside it. Your app names the
file in its own host config with `deriveForgeSchemaSpecifier`, alongside its own:

```ts
// config/db.config.ts
import { defineDbConfig, deriveForgeSchemaSpecifier } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({ schemas: [deriveForgeSchemaSpecifier("auth"), "config/db/schema.sql"] });
```

Then compose the migration from every file named there, and apply it:

```bash
forge db migrate compose   # writes the app's next migration
forge db migrate
```

The forward-only policy, what the snapshot records, and the undo for each target are [`DATABASE_MANAGEMENT.md`][dm]'s. A change here that needs a
backfill is announced in forge's `CHANGELOG.md` with the fill your seed or app writes, in the order [`DATABASE_MANAGEMENT.md`][dm] §7a gives.

**An upgrade that adds a table reaches your database only through a migration you compose**: run `forge db migrate compose` after upgrading,
and apply it before you deploy. Forge's `CHANGELOG.md` names each table an upgrade adds, and where an upgrade also drops a column, the order the
two shall go out in.

For a database that will never be migrated, the desired state is also the one-shot build:

```bash
wrangler d1 execute <DATABASE> --file node_modules/@y-core/forge/src/auth/schema.sql
```

The tables carry rulings that change what you write against them. **The `auth_` prefix is fixed.** And **case-insensitive addresses are a column,
not a collation**: every write feeds `email_key` with `normalizeEmail(email)`, and a `CHECK` refuses an address that expands past 254
characters. Plus tags and dots in the local part are **kept** — `aurora+news@` is a different mailbox from
`aurora@` everywhere except Gmail.

**Declare every key of yours to an `auth_` table `ON DELETE CASCADE`, or `ON DELETE SET NULL` on a nullable column.** Forge deletes auth rows
itself — the scheduled purge and an administrator's `remove` — and D1 refuses a delete that any other key still points at. The migration lint
refuses such a key as `auth-key-blocks-delete`, before every apply and under `forge db lint`, and [`DATABASE_MANAGEMENT.md`][dm-5] §5 names the
keys it cannot see. At runtime such a key puts the table in the purge's `blocked` and makes `remove` answer `referenced`. Clear the rows it
names, or change the key.

---

## Rotating the signing secret

**The auth key is the `AUTH_KEY` root: the slots `AUTH_KEY_A` and `AUTH_KEY_B`, and the var `AUTH_KEY_ACTIVE` naming the active one.**
`importAuthKeyRing` takes the two keys `secret("AUTH_KEY")` resolves to, active first, as [Getting started](#getting-started) declares them. It
derives each key id from the key material rather than taking one you type:

```ts
import { importAuthKeyRing } from "@y-core/forge/auth";

const keys = await importAuthKeyRing(authKeys.get(c.env).authKey);
```

A rotation writes a fresh key into the inactive slot and flips `AUTH_KEY_ACTIVE`. The steps are those of
[`src/crypto/keyring/README.md`][keyring-rotate], with `AUTH_KEY` in place of `APP_KEY`.

**Rotate on a schedule, not only on suspicion.** Every seal spends part of a bounded per-key budget, and crossing it costs the integrity of
everything already sealed under that key — the bound, the failure mode and the cadence to hold to are [`AUTH_MOUNTING.md`][am-7] §7.

Tokens minted under the old key keep opening for as long as it stays in its slot, so rotate again no sooner than the longest TTL a token of yours
carries. A key that ever wrapped a TOTP secret stays until `checkAuthKeysRetirable` says otherwise, which is why the root lists an `at-rest` guard
beside its `ttl` one; what dropping it early costs is [`AUTH_MOUNTING.md`][am-7] §7. Once `checkAuthKeysRetirable` answers true in a deployed
Worker, record that instant as the guard's `swept`, keyed by the Worker's script name; `purgeStaleTotpSecrets` bounds the wait. A token consumed
before a rotation stays consumed after one, because its nonce key is derived from the **token's own** key id.

**Each key is held to [`SECURITY_HARDENING.md`][sh-8] §8's strength rule**, which `importAuthKeyRing` applies and `resolveAuthServices`
applies again to a ring built by hand. Generate each with `openssl rand -hex 32`, and source them from Worker secrets.

---

## Replacing a user's authenticator app

A user whose phone is lost or replaced swaps the app for a new one from the account pages, without removing it first. That matters wherever the app
is mandatory, because removing it would be refused. Mount `defineAccountRoutes` and the `totp` page links to the replacement page. The one thing
the factor needs from you is a `ChallengeStore`, which holds the new secret until a code from it confirms the swap, and binds a pending enrollment
to the session that began it:

```ts
import { createChallengeStore, createTotpAppFactor } from "@y-core/forge/auth";

const totpApp = createTotpAppFactor({
  keys,
  factors: enrollments,
  challenges: createChallengeStore(db),
  issuer: "Example",
  account: async (userId) => {
    const found = await users.findById(userId);
    return found.ok && found.data ? found.data.email : userId;
  },
});
```

**The pages demand a fresh step-up, unless `freshStepUpMaxAgeMs: null` turns `requireFreshStepUp` off.** A user who signed in a while ago is
sent to verify first and brought back. A user who has lost the app steps up with a recovery code or another second factor, so the replacement is
also how they recover. What the flow guarantees, and why it is not a removal, is [`AUTH_FLOWS.md`][af-3c] §3c.

**Your notifier is sent `factor-replaced`** once the swap commits, so a renderer covering every notice type shall cover it
([Sending the codes and links yourself](#sending-the-codes-and-links-yourself)).

---

## Recovering a user whose factor stopped working

What a user sees when a key, a device or their codes go missing, and their way back from each, is [`AUTH_FLOWS.md`][af-9] §9. What falls to you
is noticing a lost key, clearing a lock, and resetting an account nothing else can reach.

**Treat `auth.factor.unusable` as a key to put back.** The verify page logs it at warn, with the factor's `kind`, when an authenticator-app
secret will not open under the ring — in practice, a secret dropped from the ring while enrollments were still sealed under it. It is written
through `requestLog`, so it reaches your logs only where `createRequestLogger` from `@y-core/forge/logging` is mounted. Write the dropped key back
into the inactive slot, the one `AUTH_KEY_ACTIVE` does not name, and every enrollment still under it works again, with nobody re-enrolling. That
overwrites the key the slot held, so first check that the root's guards would let a rotation overwrite it ([`CRYPTOGRAPHY.md`][c-7c] §7c).

**Reset an account only for a user who has nothing left to step up with.** Once every second factor and every recovery code is gone, only an
administrator can let them back in. A user who lost their authenticator app but can still step up replaces it themselves
([Replacing a user's authenticator app](#replacing-a-users-authenticator-app)). The admin factors page, `defineAdminRoutes`'
`users.factors`, carries the reset control. From a route of your own the same write is `resetFactors` on the `admin` store `resolveServices`
answers.

**Clear a lock instead of resetting, where the user still holds the factor.** An authenticator app or emailed codes that too many wrong codes
locked come back through the same page's "Clear locks" button, which keeps every factor and tells the holder ([`AUTH_FLOWS.md`][af-9e] §9e). From
a route of your own the same write is `clearLocks` on that `admin` store; refuse the administrator's own account there too.

**Confirm who is asking before you reset.** The user signs back in on their address alone, which makes the reset the one path that admits an account
on less than it needed before ([`AUTH_FLOWS.md`][af-9e] §9e). The shipped action refuses an administrator's own account; refuse it on a route of
your own too, because the store does not.

---

## Clearing expired challenges, nonces and sessions

Challenges, one-shot nonces and signed-in sessions live on the same D1 binding every durable store does, and SQLite keeps an expired row. The same
purge deletes the accounts that never verified their address, the security events past their retention, the access tokens revoked or
expired past theirs, and the deleted accounts' tombstones older than `AUTH_USER_TOMBSTONE_TTL_MS`, 90 days. Call it from your Worker's scheduled
handler:

```ts
import { purgeAuthEphemera } from "@y-core/forge/auth";
import { createD1Client } from "@y-core/forge/storage/db";

export default {
  async scheduled(event, env) {
    const purged = await purgeAuthEphemera(createD1Client(env.DB), Date.now());
    if (!purged.ok) throw purged.error;
    const { deleted, complete, blocked } = purged.data;
    console.log(JSON.stringify({ event: "auth.purge", deleted, complete, blocked }));
  },
};
```

**Schedule it even where expired rows do no harm.** Nothing else deletes an account that sign-up created for an address that never answered, or
a security event, so without the purge both build up for good ([`AUTH_MOUNTING.md`][am-3] §3).

**One run deletes a bounded amount, so a backlog clears over several runs.** Its queries count against your plan's per-invocation query
limit, so leave it little company in its invocation.

**The tombstones' 90 days have no option**: an app that pulls the deletion feed less often than that misses the deletions swept before its next
pull ([`AUTH_CENTRAL.md`][ac-7] §7).

**Schedule it more often while `complete` is `false`.** The rows it did not reach wait for the next run.

**A table in `blocked` is held by a key of yours to an auth table**, or by a trigger of yours that fails the delete with a constraint error. The
other tables still purge. Clear the rows the key names, or change the key
([Applying the auth schema to your database](#applying-the-auth-schema-to-your-database)).

**Any other failure stops the run where it is** and answers an `AuthStoreError` whose `operation` names the table, such as `ephemera.purge.users` —
a `UNIQUE` refusal, an outage and a trigger's `RAISE(ABORT)` included. The rows earlier steps deleted stay deleted. A retention option under its
floor throws before any query is sent.

**Choose how long each is kept with `AuthEphemeraPurgeOptions`**, omitting any for its `AUTH_*` default. Keeping security events two years:

```ts
import { purgeAuthEphemera } from "@y-core/forge/auth";
import { createD1Client } from "@y-core/forge/storage/db";

async function purgeKeepingTwoYears(env: Env) {
  await purgeAuthEphemera(createD1Client(env.DB), Date.now(), { securityEventTtlMs: 2 * 31_536_000_000 });
}
```

### Bounding how long a key rotation waits

A `totpWrap` secret is droppable once no factor is sealed under it, and a verification re-seals a stale one on its own — but only for users who sign
in. `purgeStaleTotpSecrets` closes the window on the ones who do not:

```ts
import { purgeStaleTotpSecrets } from "@y-core/forge/auth";
import { listAuthSecondFactorKinds } from "@y-core/forge/auth/web";
import { createD1Client } from "@y-core/forge/storage/db";

async function sweepStaleTotpSecrets(env: Env) {
  const swept = await purgeStaleTotpSecrets(createD1Client(env.DB), Date.now(), {
    keys: ring,
    idleForMs: 90 * 86_400_000,
    factors: listAuthSecondFactorKinds(secondFactors),
  });
  if (!swept.ok) throw swept.error;
  console.log(JSON.stringify({ event: "auth.totp-purge", ...swept.data }));
}
```

**`factors` is plain values, not the registry**, because a scheduled handler has no request to build factor services from. Derive it with
`listAuthSecondFactorKinds` from the same `AuthSecondFactorOffers` you pass `createAuthRequestServices` as `secondFactors`. It lists the kinds
in the order you wrote them and the ones marked `"mandatory"`, so a kind you add to the offers is purged without a second edit.

**A stale row is `kept` while its owner has nothing else to step up with**, because deleting it would let a mailbox enroll a new one
([`AUTH_FLOWS.md`][af-9b] §9b); a later run purges it when they hold another second factor or an unused recovery code. **Pass the ring, not a
key id** ([`AUTH_MOUNTING.md`][am-7] §7).

**It throws unless `totp-app` is offered and mandatory**, for the reason [`AUTH_MOUNTING.md`][am-7] §7 gives.

Whether the key is droppable at all is `checkAuthKeysRetirable(factors, "totp-app", ring)`.

---

## Backing a store contract yourself

Every store is a contract with a shipped D1 adapter ([`NAMESPACES.md`][n-5h] §5h). To back one with something else, implement the
contract. **Its methods carry rules the caller does none of**: what each method's statement shall decide, and the rules every method keeps, are
[`AUTH_MOUNTING.md`][am-3a] §3a. Read them before you write the first statement.

`AuthStoreError` carries `code`, `operation`, and `constraint` where the backend named an index. Branch on `code`, an `AuthStoreErrorCode`.
**Answer `invalid` as the visitor's mistake, not as an outage**: it means the caller's own value was refused, such as an address that is too
long.

---

## Testing a mount

**Use `createFakeAuthD1` for the durable side.** State an account in domain terms and the fake answers the user, factor and session stores' own
statements, binding each id as its `BLOB` bytes, and holds the session rows a sign-in writes:

```ts
import { createFakeAuthD1 } from "@y-core/forge/testing";

const env = { DB: createFakeAuthD1([{ id: ADA, email: "ada@example.com", isAdmin: true, factors: [{ kind: "passkey" }] }]) };
```

An enrollment is confirmed by default; `confirmedAt: null` gives the unconfirmed row that makes a user owe an enrollment, which is how the
pending-enrollment and step-up paths are reached. A statement the fake does not model answers no rows, so a test needing a challenge to survive a
round trip hands the ceremony a `ChallengeStore` of its own.

**Build a UUID with `convertUuidToBytes` from [`@y-core/forge/storage/db`][db-readme], not from `crypto`.** `createFakeAuthD1` converts for you, so
you need it only when asserting against a bound parameter.

**A signed-in session is built, not faked.** Mount the same `createAnonymousSession` the app mounts, then sign the user in from a middleware
ahead of the guards: call `establishAuthSession` on the session `sessionCtx` holds, with `await resolveServices.sessions(c)` — the store the
guards read, over that `createFakeAuthD1` — and `markAuthStepUp` after it for a session that has already stepped up. For an anonymous
mutation, seed nothing: carry the cookie from the page `GET` to the `POST` as a browser does, and the id the CSRF token was minted under is the
id the `POST` is verified against.

**Every sign-in, sign-up, verify, resend and email-change `POST` carries a Turnstile token**, and so does the approval prompt's. A test answers for
siteverify itself and never reaches Cloudflare: give the mount ordinary keys through `turnstile.keys`, replace `fetch` with one that answers
`{ success: true, hostname, action }` for the form's own action and the request's hostname, post any non-empty `cf-turnstile-response`, and
restore `fetch` after the test.

**The CSRF check answers before the auth guards do**, in the order the guard policy table gives ([`ROUTING_AND_MIDDLEWARE.md`][ram-3e] §3e), so an
anonymous, tokenless `POST` to a ceremony endpoint answers **`403` as plain text**, not the `401` JSON that group's medium implies. Assert the 403
for a tokenless request and the 401 only for one carrying a valid token, or the test asserts the wrong layer.

---

## Wiping the browser's data at sign-out

An app that keeps a signed-in user's data in the browser — a service-worker cache, IndexedDB, `localStorage` — can have the sign-out response
clear it, so the next person at the machine finds nothing:

```ts
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = { ...rest, signoutClearsSiteData: true };
```

The sign-out response then carries `Clear-Site-Data: "cache"`, on the `303` and on the htmx `204` alike, and the sign-in page it lands on posts to
`auth.signoutSiteData()` for `Clear-Site-Data: "storage"`. It clears only once per sign-out, so a link to the endpoint wipes nothing.
`"storage"` also unregisters the origin's service workers, so the next page load registers yours afresh.

**The `"storage"` half needs the auth pages to import `@y-core/forge/auth/client` before `resume()` and to run JavaScript**, the same import the
passkey ceremony takes, even in an app with no passkeys. Without it nothing fails: sign-out still sends `"cache"`, but IndexedDB, `localStorage`,
Cache Storage and the service workers survive it for the next person at the machine.

**It is off by default** because it wipes the whole origin, including anything the app has not yet synced: warn about unsynced work before the form
posts. The header is honored only over HTTPS and on `localhost`, and the endpoint is under the auth prefix, so it carries the same CSRF and origin
protection as every other auth `POST`.

---

## Signing out after the CSRF token expires, or signing in or up from a stale tab

A sign-out form carries a CSRF token minted when the page rendered, and the app's CSRF policy refuses a token older than its `maxAgeMs`,
`CSRF_MAX_AGE_MS_DEFAULT` by default. Without recovery, a sign-out pressed on a page left open that long answers `403` and the session stays signed
in. **Under `createAuthGuards` you add nothing**: it sends the refused sign-out to the confirm page, `auth.signoutConfirm()`, whose fresh token
signs out. How it recovers, and where every other refusal on its groups goes, is [`AUTH_MOUNTING.md`][am-1] §1.

A sign-in or sign-up form left open in a second tab fails the same way once the first tab signs in or out, or the session lapses: each replaces
the session id its token was minted for, so the policy refuses it as `subject-mismatch`. **Under `createAuthGuards` you add nothing here either**:
whatever the session now holds, it sends that `POST` back to the form's own page with its return-to. That page forwards a signed-in visitor on to
the return-to, and renders a fresh form to anyone else. Every other refusal of a sign-in or sign-up still answers `403`.

**A refused token never ends the session.** Only the confirm page's own `POST` does, so a cross-site sign-out attempt lands the visitor on a page
that changes nothing.

To answer the other refusals your own way, see [Answering a refusal yourself][form-readme-refusal].

**Where a sign-out, sign-in or sign-up route sits outside `createAuthGuards`, put the same recovery in a hook with `createAuthCsrfRecovery`.** It
answers a CSRF-refused sign-out `POST` and a stale sign-in or sign-up `POST`, and declines everything else, so chain your own answer after it.
It does not check the origin: give that route an origin policy, as `createAuthGuards` does, so a cross-site `POST` is refused before the hook runs.
Pass your `AuthWebOptions` as the second argument, so it carries the return-to under the same `returnParam`:

```ts
import { createAuthCsrfRecovery } from "@y-core/forge/auth/web";
import type { RefuseHook } from "@y-core/forge/context";

const authRecovery = createAuthCsrfRecovery(paths.auth, web);
const onRefuse: RefuseHook = async (c, refusal) => (await authRecovery(c, refusal)) ?? refusedPage(c, refusal);
```

The confirm page is replaceable like any other, through `views.signoutConfirm`.

---

## Challenging bots on the sign-in and sign-up forms

Every auth mount sets `turnstile`. The sign-in, sign-up, verify and email-change pages carry an invisible Cloudflare Turnstile challenge and refuse
a submission that arrives without a token solved for that form. `{}` takes every default:

```ts
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = { ...rest, turnstile: {} };
```

Forge reads `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` off the request's bindings, and a missing or blank one answers 500 naming it rather
than leaving a form unguarded. It pins each token to the request's own hostname, sends `CF-Connecting-IP` as the remote address when the chain sets
`trustCfHeaders: true` and the request carries one, and picks each form's action and token field itself ([`INPUT_VALIDATION.md`][iv-4a] §4a).
The page needs the client imports and the CSP in [`AUTH_MOUNTING.md`][am-3] §3, or every guarded form is refused.

**Override a default only where a deployment differs.** `keys` replaces the bindings read, and `verify` is merged over the defaults — a site served
on more than one hostname pins the one its widget is registered for:

```ts
import type { AuthWebOptions } from "@y-core/forge/auth/web";

const options: AuthWebOptions<Env> = { ...rest, turnstile: { verify: () => ({ expectedHostname: "example.com" }) } };
```

**Run the app with [`forge cf dev`][cf-dev] to submit against Cloudflare's testing keys.** Those keys answer a fixed hostname and no action, so
under any other build every local submission is refused. Declare `TURNSTILE_SECRET_KEY` as a provided secret
([`src/config/README.md`][config-secrets]) and put the always-passes testing secret in `.forge/secrets/provided.json` with
`forge cf secret set TURNSTILE_SECRET_KEY`, which accepts it even where it is also the committed fixture:

```json
{ "TURNSTILE_SECRET_KEY": "1x0000000000000000000000000000000AA" }
```

The site key is not a secret, so set the testing one in `.forge/settings.json`, which `forge cf dev` passes to wrangler as a `--var`. Your `dev`
script stays `forge assets build && forge cf dev`, and nothing changes in `turnstile`:

```json
{ "dev": { "vars": { "TURNSTILE_SITE_KEY": "1x00000000000000000000AA" } } }
```

Where your app declares `TURNSTILE_SITE_KEY` as a provided secret, set it with `forge cf secret set TURNSTILE_SITE_KEY` instead, never in
`dev.vars`, and give it a fake fixture such as `"test-site-key"`: tests only need a value present.

Code that needs these keys reads them from `TURNSTILE_TEST_KEYS`, exported by `@y-core/forge/testing/form`, rather than copying them. A test
posting a guarded form uses ordinary keys and stubs siteverify instead, as "Testing a mount" says.

In an armed Worker ([armed builds][cf-dev]), the hostname, action and cdata checks are skipped for a testing secret and for
nothing else, so a real secret in `provided.json` is still checked in full. Any other build throws on a testing secret before calling siteverify,
so a guarded form answers 500 until the Worker has its real secret key, and `forge cf secret set` refuses a testing secret for a deployed Worker
([`INPUT_VALIDATION.md`][iv-4a] §4a).

**A view you replace through `views` renders the widget itself.** Its props carry `turnstile`, and on the verify page `resendTurnstile` whenever
the page offers a resend. A replacement whose forms swap a refusal into the view the way the shipped ones do gives its root `AUTH_SIGNIN_ID`,
`AUTH_SIGNUP_ID`, `AUTH_VERIFY_ID` or `AUTH_EMAIL_CHANGE_ID`, and a prompt passed as `defineApproval`'s `view` gives its root
`AUTH_APPROVAL_ID`. Which forms are guarded, and what a refusal answers, is [`AUTH_MOUNTING.md`][am-8] §8.

---

## Gotchas

**Every store method is total, including on input you never validated.** An id that is not a canonical UUID answers what that method calls no
such row — `null`, `false`, or `"not-found"` — and binds no statement at all, so a crafted `?after=u9` is an empty page and not a 500. An insert
is the one shape with no in-band answer of that kind, so a malformed owner id comes back as `reference`, the refusal the foreign key would give.

**`list` and `search` answer at most 200 rows a page, 50 when `limit` is absent.** A larger `limit` is not an error: it is read as 200, and one
below 1 as 1.

**Deleting a user removes its auth rows through the schema's `ON DELETE CASCADE`.** D1 always enforces foreign keys, so the cascade needs no
`PRAGMA`.

**`AuthFactorService` is a union discriminated on `enrollment`, at the top level.** Write `if (service.enrollment === "explicit")` to reach
`beginEnrollment` and `completeEnrollment`.

**If you route a page that serves auth content yourself, set `Cache-Control: no-store` and `robots: "noindex"` on it.** Forge's own auth pages
default to both ([`AUTH_MOUNTING.md`][am-6] §6).

**An attempt budget is not a rate limit.** The budget is `auth`'s D1 counter on emailed codes, authenticator-app codes and recovery
codes, and forge ships no rate-limit numbers for
the Workers binding ([`FORGE_ERRORS.md`][fe-3e] §3e, [`AUTH_FLOWS.md`][af-8] §8).

**Pass CSRF as the chain's `csrf` policy**, in the order [`AUTH_MOUNTING.md`][am-1] §1 gives.

---

## See also

- [`docs/AUTH_MOUNTING.md`][am] — the mount: the builders, the order, the guard table, the seams forge does not ship, and embedding one view
- [`docs/AUTH_FLOWS.md`][af] — every flow end to end, and its limits
- [`docs/NAMESPACES.md`][n-5h] §5h — the rule binding every `auth` subpath, and why identity is not `security`'s
- [`warden/canon/libs/BOUNDARIES.md`][b-2c] §2c — why identity is application-layer, and what that buys in testability
- [`src/session/README.md`][session-readme] — the session the identity rides on, and the cookie under it
- [`src/form/README.md`][form-readme] — the CSRF policy, and the token every auth mutation carries
- [`src/storage/db/README.md`][db-readme] — the `D1Client` every adapter is built over, and the UUIDv7 set
- [`src/crypto/README.md`][crypto-readme] — the `crypto` container, and the key ring this namespace signs and seals under
- [`docs/AUTH_FLOWS.md`][af-7] §7 — how a session ends and is revoked, and why its row holds only a hash of the token
- [`docs/CRYPTOGRAPHY.md`][c-5] §5 — the passkey algorithms, their post-quantum exposure, and the ML-DSA opt-in

[ac-2e]: ../../docs/AUTH_CENTRAL.md#2e-account-and-denied-pages-link-to-the-app
[ac-2f]: ../../docs/AUTH_CENTRAL.md#2f-the-auth-host-paints-in-the-apps-theme
[ac-7]: ../../docs/AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed
[af]: ../../docs/AUTH_FLOWS.md
[af-1]: ../../docs/AUTH_FLOWS.md#1-sign-up-challenges-an-address-never-refuses-it
[af-10]: ../../docs/AUTH_FLOWS.md#10-personal-access-tokens
[af-2a]: ../../docs/AUTH_FLOWS.md#2a-what-each-requirement-demands
[af-2b]: ../../docs/AUTH_FLOWS.md#2b-what-the-visitor-is-told
[af-2c]: ../../docs/AUTH_FLOWS.md#2c-where-a-resolution-sends-the-visitor
[af-3]: ../../docs/AUTH_FLOWS.md#3-passkey-ceremonies-take-two-endpoints
[af-3c]: ../../docs/AUTH_FLOWS.md#3c-managing-passkeys-from-the-account-page
[af-3d]: ../../docs/AUTH_FLOWS.md#3d-prf-output-stays-in-the-page
[af-5]: ../../docs/AUTH_FLOWS.md#5-email-change-takes-two-links
[af-6]: ../../docs/AUTH_FLOWS.md#6-administrators-manage-accounts-under-guards
[af-7]: ../../docs/AUTH_FLOWS.md#7-sessions-and-security-events
[af-8]: ../../docs/AUTH_FLOWS.md#8-limits-in-this-release
[af-9]: ../../docs/AUTH_FLOWS.md#9-recovery-never-locks-out-or-weakens-an-account
[af-9b]: ../../docs/AUTH_FLOWS.md#9b-a-held-factor-is-passed-before-any-enrollment
[af-9c]: ../../docs/AUTH_FLOWS.md#9c-recovery-codes-sit-beside-second-factors
[af-9e]: ../../docs/AUTH_FLOWS.md#9e-the-administrators-reset-is-the-last-resort
[am]: ../../docs/AUTH_MOUNTING.md
[am-1]: ../../docs/AUTH_MOUNTING.md#1-the-mount-in-order
[am-2]: ../../docs/AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[am-3]: ../../docs/AUTH_MOUNTING.md#3-what-forge-does-not-ship
[am-3a]: ../../docs/AUTH_MOUNTING.md#3a-what-a-store-of-your-own-shall-do
[am-5]: ../../docs/AUTH_MOUNTING.md#5-what-mounting-costs-you
[am-6]: ../../docs/AUTH_MOUNTING.md#6-embedding-an-auth-view-in-your-own-page
[am-7]: ../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[am-8]: ../../docs/AUTH_MOUNTING.md#8-turnstile-on-the-auth-forms
[b-2c]: ../../warden/canon/libs/BOUNDARIES.md#2c-why-identity-is-application-layer
[c-5]: ../../docs/CRYPTOGRAPHY.md#5-passkey-signatures--the-one-exposure
[c-7c]: ../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[cf-dev]: ../tooling/cf/README.md#running-the-app-locally
[config-secrets]: ../config/README.md#declaring-your-secrets
[crypto-readme]: ../crypto/README.md
[db-readme]: ../storage/db/README.md
[dm]: ../../docs/DATABASE_MANAGEMENT.md
[dm-5]: ../../docs/DATABASE_MANAGEMENT.md#5-the-migration-lint-rules
[fe-1c]: ../../docs/FORGE_ERRORS.md#1c-guardresult-and-validationresult-domain-aliases
[fe-3e]: ../../docs/FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard
[fe-5e]: ../../docs/FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[form-readme]: ../form/README.md
[form-readme-refusal]: ../form/README.md#answering-a-refusal-yourself
[issuer-readme]: issuer/README.md
[iv-4a]: ../../docs/INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha
[keyring-readme]: ../crypto/keyring/README.md
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[mail-readme]: ../services/mail/README.md
[n-5h]: ../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[ram-1e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#1e-the-unmatched-url
[ram-3e]: ../../docs/ROUTING_AND_MIDDLEWARE.md#3e-applymiddlewarechain-canonical-chain-builder
[ram-6]: ../../docs/ROUTING_AND_MIDDLEWARE.md#6-the-page-shell
[relying-links]: relying/README.md#linking-to-the-sign-in
[relying-readme]: relying/README.md
[session-readme]: ../session/README.md
[sh-4e]: ../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[sh-8]: ../../docs/SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[ucr-2a]: ../../docs/UI_CLIENT_RUNTIME.md#2a-state-only-islands-versus-contract-bearing-scopes
