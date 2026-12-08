---
title: The App Key Ring
description: "How to hold your app's APP_KEY root as one key ring — seal a stored secret, derive a keyed stand-in for an id, sign a value and check it later, and rotate and retire its keys safely."
audience: consumer
---

# `@y-core/forge/crypto/keyring`

This namespace holds the two keys of your app's `APP_KEY` root as one key ring. Use the ring to seal a value your app stores and reads back
later, such as a webhook signing secret or a third-party API token. Use it to derive a pseudonym: a keyed stand-in for an id that nobody without
the secret can reverse. Use it to sign a value, so that a later request can tell the value was yours and unaltered. Forge's CSRF tokens, signed
cookies and R2 signed URLs sign under the same ring, each with a subkey of its own.

```ts
import { importKeyRing, openAtRest, sealAtRest } from "@y-core/forge/crypto/keyring";
```

---

## Getting started

Declare the `APP_KEY` root once, in your app's secrets declaration ([`src/config/README.md`][config-secrets]), and read it through a config
store. Its slots `APP_KEY_A` and `APP_KEY_B` each hold 32 random bytes of hex, the shape `openssl rand -hex 32` produces, and the var
`APP_KEY_ACTIVE` names the slot that seals. **Never use `AUTH_KEY`** — see [Gotchas](#gotchas).

```ts
import { createConfig, defineSecrets } from "@y-core/forge/config";
import { CSRF_MAX_AGE_MS_DEFAULT } from "@y-core/forge/form";
import { v } from "@y-core/forge/validation";

const { secret } = defineSecrets({
  APP_KEY: { kind: "root", domain: "app", guards: [{ kind: "ttl", ttlMs: [CSRF_MAX_AGE_MS_DEFAULT] }, { kind: "at-rest" }] },
});
const appKey = secret("APP_KEY");
const appKeys = createConfig({ appKey }, v.object({ appKey: appKey.schema }));
```

`appKeys.get(env).appKey` answers the two keys, the active one first. A missing slot, a short, non-hex or uniform key, two equal slots, or a
selector other than `"A"` or `"B"` throws `Invalid environment:` naming the binding and never its value. Build the resolver at module scope, and
call it inside the handler:

```ts
import { createKeyRingResolver, importKeyRing } from "@y-core/forge/crypto/keyring";

const appRing = createKeyRingResolver<Env>((env) => importKeyRing(appKeys.get(env).appKey));

// inside a handler
const ring = await appRing(c);
```

Pass the same ring to every function below. [Resolving the ring once per env](#resolving-the-ring-once-per-env) says why the resolver sits at
module scope.

---

## Resolving the ring once per env

**Every subkey and imported key is cached on the ring object**, so a ring rebuilt on every request derives and imports every key again. That is
why [Getting started](#getting-started) builds the resolver with `createKeyRingResolver` at module scope.

The resolver keeps one ring for each `env` object, and every request a Worker isolate serves shares that object. A secret change is a new
deployment: it arrives with a new `env`, and the resolver resolves a new ring for it. Concurrent calls on a cold `env` share one resolve. If a
resolve throws, the resolver does not cache the failure, and the next request retries it.

Anywhere forge takes a `KeyRingResolver` — the CSRF policy's `ring`, `defineApproval`'s, `createAnonymousSession`'s — pass the plain function,
and forge caches its ring per `env` for you. Those options throw on the wrapper `createKeyRingResolver` returns, so never pass `appRing` there.

---

## Sealing a stored secret

Seal the value, and store the result, a frame, as a blob. Each frame is AES-256-GCM under a subkey derived for the purpose you name, bound to the
row it is stored in:

```ts
import { sealAtRest } from "@y-core/forge/crypto/keyring";
import { sql } from "@y-core/forge/storage/db";

const binding = { purpose: "webhook-secret", context: new TextEncoder().encode(`webhooks ${webhookId}`) };
const frame = await sealAtRest(ring, binding, new TextEncoder().encode(secret));
await db.execute(sql`UPDATE webhooks SET secret = ${frame} WHERE id = ${webhookId}`);
```

Open the frame with the same binding. `openAtRest` answers a refusal as a `Result`, never as a throw:

```ts
import { openAtRest } from "@y-core/forge/crypto/keyring";

async function readSecret() {
  const opened = await openAtRest(ring, binding, row.secret);
  if (!opened.ok) return refuse(opened.error); // "no-key" or "unopenable"
  return new TextDecoder().decode(opened.data.plaintext);
}
```

### Choosing a purpose and a context

**Name a purpose for each kind of value you store**, such as `webhook-secret`, and seal every value of that kind under it
([`CRYPTOGRAPHY.md`][c-7a] §7a).

**Build the context from what identifies the row: the table and the primary key.** A frame copied into another row then does not open there
([`CRYPTOGRAPHY.md`][c-7b] §7b). `sealAtRest` and `openAtRest` throw on an empty purpose or an empty context.

### Storing a frame

A frame is `kid(6) ‖ nonce(12) ‖ ciphertext‖tag(16)`, so an empty plaintext still seals to 34 bytes, and anything shorter is damaged. Store it as a
blob. It carries no version byte: the key id names the cipher suite ([`CRYPTOGRAPHY.md`][c-7b] §7b).

### Re-sealing on open

`openAtRest` answers the key id the frame was sealed under. Compare it with the ring's active key id, and when they differ, seal the plaintext
again and write the new frame back:

```ts
import { sealAtRest } from "@y-core/forge/crypto/keyring";
import { sql } from "@y-core/forge/storage/db";

if (opened.data.kid !== ring.activeKeyId) {
  const resealed = await sealAtRest(ring, binding, opened.data.plaintext);
  await db.execute(sql`UPDATE webhooks SET secret = ${resealed} WHERE id = ${webhookId}`);
}
```

That write is how rows migrate to a new secret, or to a new cipher suite: every row read after a rotation moves itself.

---

## Deriving a pseudonym

When an id has to appear somewhere you do not trust with the id itself — a browser storage name, an analytics key, a log field — derive a
pseudonym for it instead:

```ts
import { derivePseudonym } from "@y-core/forge/crypto/keyring";

const storeName = `notes-v1:${await derivePseudonym(ring, { purpose: "notes-store", value: userId })}`;
```

The answer is 64 characters of lowercase hex: HMAC-SHA-256 of the value under a subkey derived for the purpose. The same ring, purpose and value
always answer the same pseudonym, so it works as a lookup key, and nobody without the root secret can compute one or reverse one. A string value
is keyed as its UTF-8 bytes, and a `Uint8Array` as given.

**Give every use its own purpose**, as with sealing ([`CRYPTOGRAPHY.md`][c-7a] §7a). `derivePseudonym` throws on an empty purpose
and on a ring that `importKeyRing` did not build.

---

## Signing a value

When your app hands out bytes and later checks that they came back unaltered — an export a user uploads again, a payload attached to a PDF — sign
them, and check the signature when they return:

```ts
import { signKeyRingValue, verifyKeyRingValue } from "@y-core/forge/crypto/keyring";

const signature = await signKeyRingValue(ring, { purpose: "answers-export", value: bytes });

// …later, with the bytes and signature as they came back
async function checkReturned() {
  const verdict = await verifyKeyRingValue(ring, { purpose: "answers-export", value: bytes }, signature);
  if (verdict !== "verified") return refuse(verdict); // "no-key" or "forged"
}
```

A signature is one string, `<kid>.<mac>`: the signing key's id, a dot, and HMAC-SHA-256 of the value in base64url. Store or send it whole —
`verifyKeyRingValue` parses it and compares in constant time. It answers `"forged"` for a signature with no key id or a MAC that does not decode as
unpadded base64url in its one canonical spelling — padding, whitespace or spare low bits included — and `"no-key"` for one naming a key that is not
on the ring. A string value is signed as its UTF-8 bytes, and a `Uint8Array` as given.

**A signature keeps verifying across a rotation** until the next rotation overwrites its key, because it names the key that made it. Then it answers
`"no-key"`. **Refuse `"no-key"` exactly as you refuse `"forged"`**, and never re-sign the bytes that came back with it; to carry a signature
across a retirement, re-sign the value your own store holds first ([`CRYPTOGRAPHY.md`][c-7c] §7c).

Give every use its own purpose, as with sealing. Both functions throw on an empty purpose and on a ring that `importKeyRing` did not build.

---

## Sharing the ring with CSRF, cookies and URLs

**CSRF tokens, signed cookies and R2 signed URLs take this ring too.** Pass the ring to `createSignedCookie` and `createSignedObjectUrl`, and the
function that imports it as the CSRF policy's `ring`. Each signs under a subkey of its own ([`CRYPTOGRAPHY.md`][c-7a] §7a), so a rotation keeps what
was signed before it verifying until the next rotation overwrites the old key. Each refuses the auth key ring, as `sealAtRest`, `openAtRest` and
`derivePseudonym` do.

How each is wired is its own document's: [`INPUT_VALIDATION.md`][iv-3b] §3b for CSRF, [`src/session/README.md`][session-readme] for signed
cookies, and [`STORAGE_BINDINGS.md`][sb-3c] §3c for signed URLs.

---

## Rotating the root's keys

**A rotation writes a fresh key into the inactive slot and flips `APP_KEY_ACTIVE`, never replacing the active key**
([`CRYPTOGRAPHY.md`][c-7c] §7c). The fresh key verifies and opens at once, and seals and signs once the flipped selector deploys. The old key
stays in the other slot and keeps opening what it sealed. Rotate a deployed environment on the host or in its deploy pipeline, never in an agent
workspace:

1. Rotate the root on that environment's Worker, with a Workers Scripts Edit token:

   ```bash
   forge cf secret rotate APP_KEY --env staging
   ```

   Expected result: forge writes a fresh value to the slot the deployed `APP_KEY_ACTIVE` does not name, and flips `APP_KEY_ACTIVE` in
   `env.staging.vars` in `wrangler.jsonc`. It never reads or prints a value. If a guard has not passed, it names each one and writes nothing.
2. Commit `wrangler.jsonc`.
3. Push it to the branch the staging Worker's Workers Builds connection deploys.
   Expected result: once that build deploys, the fresh key seals and signs.

Pass `--remote` in place of `--env` for the top-level Worker. With no target, the command rotates your local values instead
([`src/tooling/cf/README.md`][cf-rotate]).

**The guards you declare decide when step 1 passes, and every one of them must pass.** Each is judged from the deployment that made the current
selector live, which forge reads from Cloudflare, never from your commit:

- **`ttl`** lists the lifetime of each value the root signs, imported from the constant that sets it, such as `CSRF_MAX_AGE_MS_DEFAULT`. It passes
  once the longest has elapsed since that deployment.
- **`at-rest`** passes on `swept`: the instant your sweep last finished with no row under the inactive key in that Worker
  ([Retiring an old secret](#retiring-an-old-secret)). For `AUTH_KEY`, that is when `checkAuthKeysRetirable` answered true there
  ([`src/auth/README.md`][auth-rotate]).
- **`pseudonym`** passes on `reindexed`: the instant you finished moving what the old pseudonyms name in that Worker ([Gotchas](#gotchas)).

Key each instant by the Worker's script name, as the refusal prints it, and give it a zone:

```ts
import { defineSecrets } from "@y-core/forge/config";
import { CSRF_MAX_AGE_MS_DEFAULT } from "@y-core/forge/form";

const secrets = defineSecrets({
  APP_KEY: {
    kind: "root",
    domain: "app",
    guards: [
      { kind: "ttl", ttlMs: [CSRF_MAX_AGE_MS_DEFAULT] },
      { kind: "at-rest", swept: { "my-app-staging": "2027-03-02T09:00:00Z" } },
    ],
  },
});

export const { secret } = secrets;
export default secrets;
```

An instant passes only when it is at or after the deployment that made the current selector live, and not in the future. The next rotation's
deploy leaves it behind, so record a fresh one before each rotation.

**A second rotation waits for the first one's deploy.** Until the flip deploys, `forge cf secret rotate` refuses that root, `--force` included.
Deploy the flip, or revert it in `wrangler.jsonc`.

**After a leak, `--force` overrides an unmet `ttl` guard and no other.** Every token still in flight under the overwritten key stops verifying,
and the command says so. Your `at-rest` and `pseudonym` guards still have to pass. If the leaked key is the inactive one, one forced rotation
overwrites it. If it is the active one, rotate and deploy first, so that a fresh key signs, and then rotate again with `--force`.

**Rotate on a schedule, not only on suspicion**, at the cadence [`AUTH_MOUNTING.md`][am-7] §7 sets. `maxAgeMs` on the root defaults to one year,
and `defineSecrets` refuses a longer one. `forge cf secret rotate --check` fails once a root has been live longer than that
([`src/tooling/cf/README.md`][cf-rotate-check]).

---

## Retiring an old secret

Rotate again only once no row is sealed under the old key, because the next rotation overwrites it ([`CRYPTOGRAPHY.md`][c-7c] §7c).
`deriveAtRestKeyId(frame)` reads the key id off a frame without a ring, so you can count the rows whose frame names a key other than
`ring.activeKeyId`.

A row nobody opens is never re-sealed on open, so write a sweep and schedule it. Open every row still under an old key and write it back sealed
under the active one. Build the binding with the same function your app reads the row with, so the sweep cannot open under a binding the app
never uses:

```ts
import { deriveAtRestKeyId, openAtRest, sealAtRest } from "@y-core/forge/crypto/keyring";
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const webhookBinding = (id: string) => ({ purpose: "webhook-secret", context: new TextEncoder().encode(`webhooks ${id}`) });

const unopenable: string[] = [];
const rows = await db.query<{ id: string; secret: number[] }>(sql`SELECT id, secret FROM webhooks WHERE secret IS NOT NULL`);
if (!rows.ok) throw rows.error;
for (const row of rows.data) {
  const frame = new Uint8Array(row.secret); // a BLOB reads back from D1 as number[]
  if (deriveAtRestKeyId(frame) === ring.activeKeyId) continue;
  const opened = await openAtRest(ring, webhookBinding(row.id), frame);
  if (opened.ok) {
    const secret = await sealAtRest(ring, webhookBinding(row.id), opened.data.plaintext);
    await db.execute(sql`UPDATE webhooks SET secret = ${secret} WHERE id = ${row.id}`);
  } else if (opened.error === "no-key") {
    throw new Error(`webhooks ${row.id}: its key is off the ring — put the secret back first`);
  } else {
    unopenable.push(row.id);
  }
}
```

The sweep re-seals what opens, stops on `no-key` so you can put the old key back in its slot and run it again, and collects the rows that answer
`unopenable` without clearing them. Before you clear those, confirm the binding by opening a row the app reads successfully. If every row is
unopenable, suspect the binding, not the data. Rotate again only once a run finishes with nothing left under the old key, and record when it
finished as `swept` in the root's `at-rest` guard.

The refusals tell you which mistake you made:

- **`no-key`** — the frame names a key the ring does not hold. Put the key back in its slot and the row opens again.
- **`unopenable`** — the frame did not authenticate under this binding: a wrong purpose or context, or damaged bytes. Under the binding your app
  reads with, the row is lost; under a mistyped one, it is not.

---

## Gotchas

**Rotating the ring changes every pseudonym, and so does a new cipher suite.** A pseudonym is derived under the active key, so flipping the
selector gives every id a new one, and a lookup by the old pseudonym finds nothing. To keep the old value, derive it with the active key pinned to
the old one: `derivePseudonym({ ...ring, activeKeyId: oldKeyId }, request)`. Keep that pin until you have moved what the old pseudonym names,
and only then drop it.

**If you import the ring from `AUTH_KEY`, rotating that root destroys your rows.** `sealAtRest` and `openAtRest` throw on the auth key ring,
but they cannot tell that the hex you gave `importKeyRing` is an auth key. Import it from `APP_KEY` ([`CRYPTOGRAPHY.md`][c-7a] §7a).

**Never use `encodeAuthToken` with a long TTL as an at-rest cipher.** A token is built to expire, and its key is retired on the auth schedule, not
on yours.

**`deriveAtRestKeyId` is unauthenticated.** Use it to count rows, never to decide whether one is genuine ([`CRYPTOGRAPHY.md`][c-7c] §7c).

---

## See also

- [`docs/CRYPTOGRAPHY.md`][c-7] §7 — the decisions behind purposes, frames, rotation and retirement
- [`docs/NAMESPACES.md`][n-5k] §5k — what belongs here rather than in `auth`
- [`src/auth/README.md`][auth-readme] — the auth key ring, which this namespace never shares a key with
- [`src/config/README.md`][config-secrets] — declaring the root and reading its keys
- [`src/crypto/README.md`][crypto-readme] — the `crypto` container this namespace sits in

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[auth-readme]: ../../auth/README.md
[auth-rotate]: ../../auth/README.md#rotating-the-signing-secret
[c-7]: ../../../docs/CRYPTOGRAPHY.md#7-the-app-key-ring
[c-7a]: ../../../docs/CRYPTOGRAPHY.md#7a-one-subkey-for-each-purpose
[c-7b]: ../../../docs/CRYPTOGRAPHY.md#7b-a-frame-carries-no-version-byte
[c-7c]: ../../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[cf-rotate]: ../../tooling/cf/README.md#rotating-a-key-root
[cf-rotate-check]: ../../tooling/cf/README.md#checking-key-age-on-a-schedule
[config-secrets]: ../../config/README.md#declaring-your-secrets
[crypto-readme]: ../README.md
[iv-3b]: ../../../docs/INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation
[n-5k]: ../../../docs/NAMESPACES.md#5k-cryptokeyring-signs-or-seals-under-the-apps-secret
[sb-3c]: ../../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access
[session-readme]: ../../session/README.md
