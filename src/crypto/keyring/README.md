---
title: The App Key Ring
description: "How to hold your app's root secrets as one key ring — seal a stored secret, derive a keyed stand-in for an id, sign a value and check it later, and rotate and retire the secrets safely."
audience: consumer
---

# `@y-core/forge/crypto/keyring`

This namespace holds your app's root secrets as one key ring. Use the ring to seal a value your app stores and reads back later, such as a webhook
signing secret or a third-party API token. Use it to derive a pseudonym: a keyed stand-in for an id that nobody without the secret can reverse. Use
it to sign a value, so that a later request can tell the value was yours and unaltered. Forge's CSRF tokens, signed cookies and R2 signed URLs sign
under the same ring, each with a subkey of its own.

```ts
import { importKeyRing, openAtRest, parseKeyRingSecrets, sealAtRest } from "@y-core/forge/crypto/keyring";
```

---

## Getting started

Give the ring a variable of its own, such as `APP_SEAL_KEY_RING`, holding 32 random bytes of hex — the shape `openssl rand -hex 32` produces.
**Never reuse the auth secret** — see [Gotchas](#gotchas). `parseKeyRingSecrets` splits the variable into the list `importKeyRing` takes.
Build the resolver at module scope, and call it inside the handler:

```ts
import { createKeyRingResolver, importKeyRing, parseKeyRingSecrets } from "@y-core/forge/crypto/keyring";

const appRing = createKeyRingResolver<Env>((env) => importKeyRing(parseKeyRingSecrets(env.APP_SEAL_KEY_RING)));

// inside a handler
const ring = await appRing(c);
```

Make `KeyRingSecretSchema` the variable's field in your app's env schema. It accepts the comma-joined rotation form, with each secret at least 32
bytes of hex. A short or mistyped secret fails validation with `Invalid environment: APP_SEAL_KEY_RING: <reason>`:

```ts
import { KeyRingSecretSchema } from "@y-core/forge/crypto/keyring";
import { v } from "@y-core/forge/validation";

const EnvSchema = v.object({ APP_SEAL_KEY_RING: KeyRingSecretSchema /* , …the rest of your bindings */ });
```

Pass that schema to `validateBindings` or `validateEnv` — [Validating bindings before anything reads them][app-readme-bindings] shows where
each one goes.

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
`verifyKeyRingValue` parses it and compares in constant time. It answers `"forged"` for a signature with no key id or a MAC that does not
decode, and `"no-key"` for one naming a key that is not on the ring. A string value is signed as its
UTF-8 bytes, and a `Uint8Array` as given.

**A signature keeps verifying across a rotation** until its secret leaves the ring, because it names the key that made it. Then it answers
`"no-key"`. **Refuse `"no-key"` exactly as you refuse `"forged"`**, and never re-sign the bytes that came back with it; to carry a signature
across a retirement, re-sign the value your own store holds first ([`CRYPTOGRAPHY.md`][c-7c] §7c).

Give every use its own purpose, as with sealing. Both functions throw on an empty purpose and on a ring that `importKeyRing` did not build.

---

## Sharing the ring with CSRF, cookies and URLs

**CSRF tokens, signed cookies and R2 signed URLs take this ring too.** Pass the ring to `createSignedCookie` and `createSignedObjectUrl`, and the
function that imports it as the CSRF policy's `ring`. Each signs under a subkey of its own ([`CRYPTOGRAPHY.md`][c-7a] §7a), so a rotation keeps what
was signed before it verifying until the old secret leaves the ring. Each refuses the auth key ring, as `sealAtRest`, `openAtRest` and
`derivePseudonym` do.

How each is wired is its own document's: [`INPUT_VALIDATION.md`][iv-3b] §3b for CSRF, [`src/session/README.md`][session-readme] for signed
cookies, and [`STORAGE_BINDINGS.md`][sb-3c] §3c for signed URLs.

---

## Rotating the root secret

**Rotate by prepending a secret, never by replacing one** ([`CRYPTOGRAPHY.md`][c-7c] §7c). The ring variable holds hex root secrets
comma-joined, newest first; the first seals, and every one opens:

```bash
APP_SEAL_KEY_RING=9c1e…,ab3f…
```

`parseKeyRingSecrets` trims each entry and throws on an empty value or an empty entry. **Mark the ring `# forge:ring`** in `.dev.vars`: then
`forge cf sync --commit --local --rotate APP_SEAL_KEY_RING` prepends a new key there and keeps the old ones. Rotate the deployed ring by hand, as
[`src/tooling/cf/README.md`][cf-readme-rotate]'s "Rotating a key ring" shows.

**Rotate on a schedule, not only on suspicion**, at the cadence [`AUTH_MOUNTING.md`][am-7] §7 sets.

---

## Retiring an old secret

Drop an old secret only once no row is sealed under it ([`CRYPTOGRAPHY.md`][c-7c] §7c). `atRestKeyId(frame)` reads the key id off a
frame without a ring, so you can count the rows whose frame names a key other than `ring.activeKeyId`.

A row nobody opens is never re-sealed on open, so write a sweep and schedule it. Open every row still under an old key and write it back sealed
under the active one. Build the binding with the same function your app reads the row with, so the sweep cannot open under a binding the app
never uses:

```ts
import { atRestKeyId, openAtRest, sealAtRest } from "@y-core/forge/crypto/keyring";
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const webhookBinding = (id: string) => ({ purpose: "webhook-secret", context: new TextEncoder().encode(`webhooks ${id}`) });

const unopenable: string[] = [];
const rows = await db.query<{ id: string; secret: number[] }>(sql`SELECT id, secret FROM webhooks WHERE secret IS NOT NULL`);
if (!rows.ok) throw rows.error;
for (const row of rows.data) {
  const frame = new Uint8Array(row.secret); // a BLOB reads back from D1 as number[]
  if (atRestKeyId(frame) === ring.activeKeyId) continue;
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

The sweep re-seals what opens, stops on `no-key` so you can put the old secret back and run it again, and collects the rows that answer
`unopenable` without clearing them. Before you clear those, confirm the binding by opening a row the app reads successfully. If every row is
unopenable, suspect the binding, not the data. Drop the old secret only once a run finishes with nothing left under it.

The refusals tell you which mistake you made:

- **`no-key`** — the frame names a key the ring does not hold. Put the secret back and the row opens again.
- **`unopenable`** — the frame did not authenticate under this binding: a wrong purpose or context, or damaged bytes. Under the binding your app
  reads with, the row is lost; under a mistyped one, it is not.

---

## Gotchas

**Rotating the ring changes every pseudonym, and so does a new cipher suite.** A pseudonym is derived under the active key, so prepending a
secret gives every id a new one, and a lookup by the old pseudonym finds nothing. To keep the old value, derive it with the active key pinned to
the old one: `derivePseudonym({ ...ring, activeKeyId: oldKeyId }, request)`. Keep that pin until you have moved what the old pseudonym names,
and only then drop it.

**If you import the ring from the auth secret, retiring that secret destroys your rows.** `sealAtRest` and `openAtRest` throw on the auth key
ring, but they cannot tell that the hex you gave `importKeyRing` is the auth secret. Give the ring a secret of its own
([`CRYPTOGRAPHY.md`][c-7a] §7a).

**Never use `encodeAuthToken` with a long TTL as an at-rest cipher.** A token is built to expire, and its key is retired on the auth schedule, not
on yours.

**`atRestKeyId` is unauthenticated.** Use it to count rows, never to decide whether one is genuine ([`CRYPTOGRAPHY.md`][c-7c] §7c).

---

## See also

- [`docs/CRYPTOGRAPHY.md`][c-7] §7 — the decisions behind purposes, frames, rotation and retirement
- [`docs/NAMESPACES.md`][n-5k] §5k — what belongs here rather than in `auth`
- [`src/auth/README.md`][auth-readme] — the auth key ring, which this namespace never shares a secret with
- [`src/crypto/README.md`][crypto-readme] — the `crypto` container this namespace sits in

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[app-readme-bindings]: ../../app/README.md#validating-bindings-before-anything-reads-them
[auth-readme]: ../../auth/README.md
[c-7]: ../../../docs/CRYPTOGRAPHY.md#7-the-app-key-ring
[c-7a]: ../../../docs/CRYPTOGRAPHY.md#7a-one-subkey-for-each-purpose
[c-7b]: ../../../docs/CRYPTOGRAPHY.md#7b-a-frame-carries-no-version-byte
[c-7c]: ../../../docs/CRYPTOGRAPHY.md#7c-rotation-prepends-and-retirement-waits-for-zero
[cf-readme-rotate]: ../../tooling/cf/README.md#rotating-a-key-ring
[crypto-readme]: ../README.md
[iv-3b]: ../../../docs/INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation
[n-5k]: ../../../docs/NAMESPACES.md#5k-cryptokeyring-signs-or-seals-under-the-apps-secret
[sb-3c]: ../../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access
[session-readme]: ../../session/README.md
