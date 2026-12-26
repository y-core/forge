---
title: Identity and Credentials
description: "The identity domain: the auth key ring, stores, factors, flows, API tokens and the scheduled purges."
audience: consumer
---

# `@y-core/forge/auth`

Use this subpath to call the identity domain directly: key rings, stores, factors, sign-in flows and API tokens. It builds no `Response` and
renders nothing.

```ts
import { importAuthKeyRing } from "@y-core/forge/auth";
```

| Subpath | Use it to… |
| --- | --- |
| `@y-core/forge/auth` | call the domain (this README) |
| `@y-core/forge/auth/web` | mount the pages, guard routes, or replace forge's markup ([`src/auth/web/README.md`][web-readme]) |
| `@y-core/forge/auth/client` | run the browser half of the pages ([`src/auth/client/README.md`][client-readme]) |
| `@y-core/forge/auth/issuer` | run the central auth host ([`src/auth/issuer/README.md`][issuer-readme]) |
| `@y-core/forge/auth/relying` | build an app that signs in at that host ([`src/auth/relying/README.md`][relying-readme]) |

## Getting started

Declare the `AUTH_KEY` root and import its ring. The `ttl` guard lists every lifetime a mailed token lives:

```ts
import { AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS, importAuthKeyRing } from "@y-core/forge/auth";
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  AUTH_KEY: { kind: "root", domain: "auth", guards: [{ kind: "ttl", ttlMs: [AUTH_OTP_TTL_MS, AUTH_OTP_UNLOCK_TTL_MS] }, { kind: "at-rest" }] },
});
const authKey = secret("AUTH_KEY");
const authKeys = createConfig({ authKey }, v.object({ authKey: authKey.schema }));

const ring = (env: Env) => importAuthKeyRing(authKeys.get(env).authKey);
```

Hand `ring` to `createAuthRequestServices`, which builds every store, factor and flow per request ([`src/auth/web/README.md`][web-start]). An
email-change flow you build with a longer `ttlMs` adds that lifetime to the guard.

## Choosing which factors a deployment offers

The emailed code is the only `primary`. `second` lists each second factor as `mandatory` or `optional`, beside the recovery codes:

```ts
import { createChallengeStore, createFactorRegistry, createRecoveryCodeFactor, createRecoveryCodeStore } from "@y-core/forge/auth";

const recoveryCodes = createRecoveryCodeFactor({ factors: enrollments, codes: createRecoveryCodeStore(db), challenges: createChallengeStore(db) });
const offered = [
  { service: totpApp, requirement: "mandatory" },
  { service: passkey, requirement: "optional" },
] as const;
const factors = createFactorRegistry(enrollments, { primary: emailOtp, second: { offered, recovery: recoveryCodes } });
```

- **`mandatory` makes every user enroll that kind first**; `optional` lets them add it from the account pages ([`AUTH_FLOWS.md`][af] §2a).
- **`offered` order is the enrollment order and the listing order.**
- **Build the passkey factor per request with this request's session id**, which its challenge is bound to.
- **These seams read the `UserStore`**: `EmailOtpOptions.address`, `PasskeyFactorOptions.subject` and `TotpAppFactorOptions.account`.
- **Omit a numeric option for its `AUTH_*` default.**

With `createAuthRequestServices`, pass the same choice as `secondFactors` instead.

## Sending the codes and links yourself

`createMailAuthNotifier` mails each code, link and notice through a `MailTransport` from [`@y-core/forge/services/mail`][mail-readme]. `copy`
replaces a message's text, and `render` adds an html part:

```ts
import { createMailAuthNotifier } from "@y-core/forge/auth";
import { createCloudflareEmailTransport } from "@y-core/forge/services/mail";

const notifier = createMailAuthNotifier(createCloudflareEmailTransport(env.EMAIL, { from: "auth@example.com" }), { timeZone: "Africa/Johannesburg" });
```

To deliver another way, implement `send`, switch on `message.kind`, and key your notice copy by `AuthNotifiedEventType`:

```ts
import { AuthStoreError, type AuthMessage, type AuthNotifiedEventType, type AuthNotifier } from "@y-core/forge/auth";
import { err, ok } from "@y-core/forge/result";

const NOTICE_SUBJECTS: Record<AuthNotifiedEventType, string> = { "factor-replaced": "Your authenticator app was replaced", ...OTHER_SUBJECTS };

const mailFor = (message: AuthMessage): Mail =>
  message.kind === "otp" ? codeMail(message.code, message.expiresAt)
  : message.kind === "security-event" ? noticeMail(NOTICE_SUBJECTS[message.notice.type], message.notice)
  : linkMail(message.url, message.expiresAt); // "email-change" and "otp-unlock"

const notifier: AuthNotifier = {
  async send(message, signal) {
    return (await myMailer(message.to, mailFor(message), signal)) ? ok() : err(new AuthStoreError("unavailable", "notifier.send"));
  },
};
```

- **Return `ok()`, not `undefined`**, and pass `signal` on: forge aborts it at its delivery deadline.
- **Word a notice as "this happened to your account; if it was not you, act."** It is sent after the change.
- **Say what a `factor-guesses` notice counts**: `guesses` wrong codes since the factor in `factorKind` last worked.
- **Say an `otp-unlock` link unlocks the emailed codes and signs nobody in** ([`AUTH_FLOWS.md`][af] §8a).
- **Watch `auth.email-otp.deliver.failed`**, the only sign a code was lost. Give a factor built by hand the flows' `logger`.

## Signing a visitor in without forge's pages

Sign-in is two calls: `request` defers the code, and `complete` checks it.

```ts
import { redactSigninReason } from "@y-core/forge/auth";

const caller = { binding: browserBinding(session), sessionTokenHash: null }; // the same browser must present the same binding
services.signin.request(email, Date.now(), caller);
// …later, with what the visitor typed:
async function complete(code: string) {
  const outcome = await services.signin.complete(email, code, Date.now(), caller);
  if (!outcome.ok) return page(redactSigninReason(outcome.error));
  const { resolution } = outcome.data;
  if (resolution.status === "satisfied") return establish(outcome.data.user);
  if (resolution.status === "enrollment-required" && resolution.stepUpKinds.length === 0) return redirect(enrollmentPageFor(resolution.kinds));
  return redirect(verifyPath);
}
```

- **Mint `caller.binding` once per browser**: 32 random bytes, base64url, kept in the session.
- **Set `sessionTokenHash` to the SHA-256 of the signed-in session's token**, or `null` before sign-in.
- **Treat a resolution other than `satisfied` as a page to visit**, not a refusal ([`AUTH_FLOWS.md`][af] §2c, §9b).
- **Pass every sign-in refusal through `redactSigninReason`**, and show no other reason ([`AUTH_FLOWS.md`][af] §2b).
- **Sign up with `services.signup.request(email, at, caller)`.** `requestStepUp` and `stepUp` serve a signed-in session.

## Managing accounts from an admin page

`createAuthRequestServices` resolves an `AdminUserStore` as `admin`. Give a sign-in service a `UserStore` instead, which cannot delete users or
set the admin flag.

- **Branch on the `AdminUserOutcome` every write answers.** `isLastAdminRefusal(outcome)` groups the last-admin refusals.
- **`actor-not-admin` means the `adminId` you passed is no active administrator**, and nothing was written. Answer 403, not the admin page.
- **If `remove` answers `referenced`, a key of yours blocks the delete** ([Applying the auth schema](#applying-the-auth-schema-to-your-database)).
- **Deactivation signs the user out on their next request and revokes their access tokens**, and reactivation revives neither.

The auth host of central mode adds a console over these pages, with every app, session and activity log
([`src/auth/issuer/README.md`][issuer-console]).

The first-admin claim needs an administrator approval ([`src/auth/web/README.md`][web-approval], [`AUTH_ADMIN.md`][aa] §1).

## Issuing API tokens

Build the token service per request, and show a new token once:

```ts
import { createAccessTokenService, createAccessTokenStore } from "@y-core/forge/auth";
import type { AppContext } from "@y-core/forge/context";
import { createD1Client } from "@y-core/forge/storage/db";

const tokensFor = (c: AppContext<Env>) =>
  createAccessTokenService({ store: createAccessTokenStore(createD1Client(c.env.DB)), prefix: "nt_", scopes: ["notes:read", "notes:write"] });

const now = Date.now();
const issued = await tokensFor(c).issue({ userId, label: "Laptop CLI", scopes: ["notes:read"], expiresAt: now + 90 * 86_400_000 }, now);
// issued.data.token is the plaintext: render it on this response and never again.
```

- **`prefix` is what a secret scanner keys on**, so make it unique to your app.
- **Pass `maxLifetimeMs: null`** to admit a token that never expires.
- **Back a settings page with `list(userId)` and `revoke(id, userId, at)`.** Keep per-token permissions in your own table, keyed by `id`.

A scanner matches the prefix and 46 base32 characters; the last 7 are the base32 of the big-endian CRC-32 of the rest. Guarding the API is
[`src/auth/web/README.md`][web-bearer], and what revokes a token is [`AUTH_FLOWS.md`][af] §10.

## Applying the auth schema to your database

`src/auth/schema.sql` is the desired state. Name it in your host config beside your own schema, then run `forge db migrate compose` and
`forge db migrate`, after every forge upgrade too:

```ts
// config/db.config.ts
import { defineDbConfig, deriveForgeSchemaSpecifier } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({ schemas: [deriveForgeSchemaSpecifier("auth"), "config/db/schema.sql"] });
```

- **Declare every key of yours to an `auth_` table `ON DELETE CASCADE`**, or `ON DELETE SET NULL` on a nullable column
  ([`DATABASE_MANAGEMENT.md`][dm] §5).
- **Write `email_key` as `normalizeEmail(email)`.**
- **Read forge's `CHANGELOG.md` on upgrade** for a backfill owed ([`DATABASE_MANAGEMENT.md`][dm] §7a).

## Rotating the signing secret

Rotate `AUTH_KEY` as [`src/crypto/keyring/README.md`][keyring-rotate] rotates `APP_KEY`, with keys from `openssl rand -hex 32`
([`SECURITY_HARDENING.md`][sh-8] §8). Rotate on a schedule ([`AUTH_MOUNTING.md`][am] §7), and no sooner than the longest token TTL you mail.

Keep a key that wrapped a TOTP secret until `checkAuthKeysRetirable(factors, "totp-app", ring)` answers true in a deployed Worker. Then record
that instant as the `at-rest` guard's `swept`, keyed by the script name.

### Bounding how long a key rotation waits

A user who never signs in keeps a TOTP secret sealed under the old key. Drop those rows from a scheduled handler:

```ts
import { purgeStaleTotpSecrets } from "@y-core/forge/auth";
import { listAuthSecondFactorKinds } from "@y-core/forge/auth/web";
import { createD1Client } from "@y-core/forge/storage/db";

const factors = listAuthSecondFactorKinds(secondFactors); // the offers you pass createAuthRequestServices
const swept = await purgeStaleTotpSecrets(createD1Client(env.DB), Date.now(), { keys: ring, idleForMs: 90 * 86_400_000, factors });
```

Pass the ring, not a key id, and offer `totp-app` as `mandatory` ([`AUTH_MOUNTING.md`][am] §7).

## Replacing a user's authenticator app

The account pages let a user swap the app without removing it first. Give the factor a `ChallengeStore` to hold the new secret:

```ts
import { createChallengeStore, createTotpAppFactor } from "@y-core/forge/auth";

const totpApp = createTotpAppFactor({ keys, factors: enrollments, challenges: createChallengeStore(db), issuer: "Example", account: emailOf });
```

A user without the app steps up by recovery code first. Your notifier is sent `factor-replaced` ([`AUTH_FLOWS.md`][af] §3c).

## Recovering a user whose factor stopped working

What the user sees is [`AUTH_FLOWS.md`][af] §9 and §9e. Your part:

- **Treat `auth.factor.unusable` as a key to put back** into the inactive slot, once the root's guards allow it ([`CRYPTOGRAPHY.md`][c-7c] §7c).
  It is logged only under `createRequestLogger` from `@y-core/forge/logging`.
- **Clear a lock where the user still holds the factor**: "Clear locks" on the admin factors page, or `clearLocks` on the `admin` store.
- **Reset an account only when the user has nothing left to step up with**: the admin factors page, or `resetFactors`. Confirm who is asking.
- **On a route of your own, refuse the administrator's own account** for both writes. The store does not.

## Clearing expired challenges, nonces and sessions

Call `purgeAuthEphemera` from your scheduled handler. Nothing else deletes unverified accounts or old security events:

```ts
import { purgeAuthEphemera } from "@y-core/forge/auth";
import { createD1Client } from "@y-core/forge/storage/db";

const purged = await purgeAuthEphemera(createD1Client(env.DB), Date.now(), { securityEventTtlMs: 2 * 31_536_000_000 });
if (!purged.ok) throw purged.error;
const { deleted, complete, blocked } = purged.data;
```

- **Schedule it more often while `complete` is `false`**, and give it an invocation of its own.
- **A table in `blocked` is held by a key or trigger of yours.** Clear the rows, or change the key.
- **Omit an `AuthEphemeraPurgeOptions` field for its `AUTH_*` default.**

## Backing a store contract yourself

To back a store with something other than D1, implement its contract after reading [`AUTH_MOUNTING.md`][am] §3a. Hold it to the shipped
adapters' rules with `describeAuthStoreConformance` from `@y-core/forge/testing/auth-stores` ([`src/testing/README.md`][testing-conformance]).
Answer `invalid` for the caller's own refused value, never for an outage.

## Including the auth views in your CSS

Import the auth views' `@source` lines into your stylesheet, and keep the import even when the built stylesheets match without it:

```css
@import "@y-core/forge/auth/sources.css";
```

The views draw glyphs from **your** sprite, which covers `AuthIconName`. Lucide covers it, but map its `triangle-alert.svg` to `alert`
([`src/ui/core/README.md`][core-sprite]).

## Gotchas

- If an id is not a canonical UUID, a store method answers "no such row" and runs no statement. An insert answers `reference`.
- If you need `beginEnrollment`, narrow `AuthFactorService` first: `if (service.enrollment === "explicit")`.
- If you need request rate limits, set them yourself. The attempt budget on codes is not one ([`AUTH_FLOWS.md`][af] §8).

## See also

[`docs/AUTH_FLOWS.md`][af] holds every flow end to end, [`docs/AUTH_ADMIN.md`][aa] what an administrator may change, and
[`docs/NAMESPACES.md`][n-5h] §5h the rule binding every `auth` subpath.

[aa]: ../../docs/AUTH_ADMIN.md
[af]: ../../docs/AUTH_FLOWS.md
[am]: ../../docs/AUTH_MOUNTING.md
[c-7c]: ../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[client-readme]: client/README.md
[core-sprite]: ../ui/core/README.md#bind-the-icon-sprite-once
[dm]: ../../docs/DATABASE_MANAGEMENT.md
[issuer-readme]: issuer/README.md
[keyring-rotate]: ../crypto/keyring/README.md#rotating-the-roots-keys
[mail-readme]: ../services/mail/README.md
[n-5h]: ../../docs/NAMESPACES.md#5h-auth--identity-and-only-the-domain-of-it
[relying-readme]: relying/README.md
[sh-8]: ../../docs/SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[testing-conformance]: ../testing/README.md#holding-an-auth-store-of-your-own-to-its-rules
[issuer-console]: issuer/README.md#giving-the-admin-pages-one-console
[web-approval]: web/README.md#requiring-administrator-approval-on-a-route
[web-bearer]: web/README.md#guarding-an-api-with-a-bearer-token
[web-readme]: web/README.md
[web-start]: web/README.md#getting-started
