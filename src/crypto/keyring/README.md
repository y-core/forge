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
**Never reuse the auth secret** — see [Gotchas](#gotchas). `parseKeyRingSecrets` splits the variable into the list `importKeyRing` takes:

```ts
import { importKeyRing, parseKeyRingSecrets } from "@y-core/forge/crypto/keyring";

const ring = await importKeyRing(parseKeyRingSecrets(c.env.APP_SEAL_KEY_RING));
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

Import the ring once per `env`, and pass the same ring to every function below. [Resolving the ring once per env](#resolving-the-ring-once-per-env)
shows how.

---

## Resolving the ring once per env

**Every subkey and imported key is cached on the ring object**, so a ring rebuilt on every request derives and imports every key again. Build a
resolver at module scope with `createKeyRingResolver`, and call it inside the handler:

```ts
import { createKeyRingResolver, importKeyRing, parseKeyRingSecrets } from "@y-core/forge/crypto/keyring";

const appRing = createKeyRingResolver<Env>((env) => importKeyRing(parseKeyRingSecrets(env.APP_SEAL_KEY_RING)));

// inside a handler
const ring = await appRing(c);
```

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

**The purpose is a name your app chooses**, and each one gets its own subkey. Give every kind of stored value its own purpose: a webhook secret and
an API token sealed under one purpose share a key they have no reason to share.

**The context is mandatory, and it is what binds a frame to its row.** It is authenticated with the ciphertext without being stored in it, so
build it from what identifies the row — the table and the primary key. A frame copied into another row does not open there, which is what stops a
database write from moving a working secret between accounts. `sealAtRest` and `openAtRest` throw on an empty purpose or an empty context.

### What a frame is

A frame is `kid(6) ‖ nonce(12) ‖ ciphertext‖tag(16)`, so an empty plaintext still seals to 34 bytes, and anything shorter is damaged. Store it as a
blob.

**The frame carries no version byte, and it never will.** A version byte would be a second frame format for every reader to accept. The key id
already names the algorithms: it is derived from the root secret under a key-id label, and today's labels stand for AES-256-GCM, HMAC-SHA-256 and
HKDF-SHA-256. The same holds for every value that carries a key id — a frame, a signature, a CSRF token, a signed cookie, a signed URL, and
`auth`'s tokens and TOTP secrets. `auth` seals its TOTP secrets in this same frame format, under labels of its own, so `openAtRest` never opens
one.

**A successor cipher suite arrives as a new key-id label, and it migrates as a rotation.** Forge gives a new suite a new key-id label and new
subkey labels, and never reuses a label. A value made under the old suite keeps opening or verifying while the ring still accepts that suite. Rows
move by [re-sealing on open](#re-sealing-on-open) and by the sweep in [Retiring an old secret](#retiring-an-old-secret); [`AUTH_MOUNTING.md`][am-7]
§7 says how `auth` and signed cookies move. Known answers pin today's labels, so a changed label fails a test before it ships:
`src/crypto/keyring/seal.test.ts` "the keyring/v1 known answer", `src/crypto/keyring/signature.test.ts` "answers the pinned signature for a fixed
secret, purpose and value", and `src/session/cookie.test.ts` "wire format — golden vectors".

**Some values carry no key id, and each meets a suite change its own way:**

- **A pseudonym** changes as it does on a rotation, and the pin under [Gotchas](#gotchas) keeps the old one.
- **`auth`'s access-token, session and recovery-code hashes** are bare SHA-256, held to 32 bytes by a `CHECK` on each column in
  `src/auth/schema.sql`. A different hash is a migration of its own, not a rotation.
- **A TOTP code and a webhook signature** follow external standards, RFC 6238 and Standard Webhooks, and the standard sets the algorithm.
- **A passkey credential** stores its COSE algorithm in a column of its own row.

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

That write is how rows migrate to a new secret: every row read after a rotation moves itself.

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

**Give every use its own purpose**, as with sealing: two purposes answer unrelated pseudonyms for one id, so a store name cannot be joined against
an analytics key. Pseudonyms are derived under subkeys of their own, so a purpose name you also seal under shares nothing with it. `derivePseudonym`
throws on an empty purpose and on a ring that `importKeyRing` did not build.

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
`verifyKeyRingValue` parses it, compares in constant time, and answers `"forged"` for anything it cannot parse. A string value is signed as its
UTF-8 bytes, and a `Uint8Array` as given.

**A signature keeps verifying across a rotation** until its secret leaves the ring, because it names the key that made it. Then it answers
`"no-key"`, and so does a signature naming a key id somebody made up. **Refuse `"no-key"` exactly as you refuse `"forged"`**: it says nothing
about the value, so never re-sign the bytes that came back with it. To carry a signature across a retirement, re-sign the value your own store
holds before the old secret leaves the ring.

**Signatures are derived under subkeys of their own.** No purpose you choose — `csrf` included — reaches the subkeys forge signs its CSRF tokens
or cookies under, so a signature from your app is never one of forge's. Give every use its own purpose, as with sealing. Both functions throw on
an empty purpose and on a ring that `importKeyRing` did not build.

---

## Sharing the ring with CSRF, cookies and URLs

**CSRF tokens, signed cookies and R2 signed URLs take this ring too.** Pass the same `KeyRing` to the CSRF policy, `createSignedCookie` and
`createSignedObjectUrl`: each derives an HMAC subkey for a purpose of its own, so none of them shares a key with a sealed frame, a pseudonym, a
signature or each other. Each carries the ring's key id on the wire, so a rotation keeps what was signed before it verifying until the old secret
leaves the ring. Each refuses the auth key ring, as `sealAtRest` and `derivePseudonym` do.

How each is wired is its own document's: [`INPUT_VALIDATION.md`][iv-3b] §3b for CSRF, [`src/session/README.md`][session-readme] for signed
cookies, and [`STORAGE_BINDINGS.md`][sb-3c] §3c for signed URLs.

---

## Rotating the root secret

**A rotation is prepending a secret, never replacing one.** The ring variable holds hex root secrets comma-joined, newest first; the first seals,
and every one opens:

```bash
APP_SEAL_KEY_RING=9c1e…,ab3f…
```

`parseKeyRingSecrets` trims each entry and throws on an empty value or an empty entry. If you replace the secret instead of prepending one,
every stored row becomes unopenable. **Mark the ring `# forge:ring`** in `.dev.vars`: then
`forge cf sync --commit --local --rotate APP_SEAL_KEY_RING` prepends a new key there and keeps the old ones. The deployed ring is rotated by hand,
never pushed from `.dev.vars`. The mechanism for both is
[`src/tooling/cf/README.md`][cf-readme-rotate]'s "Rotating a key ring".

**Rotate on a schedule, not only on suspicion.** Every seal spends the random-nonce budget of its `(key, purpose)` subkey. The bound, the
cadence it sets and why forge counts nothing are [`AUTH_MOUNTING.md`][am-7] §7's, and they hold for this ring unchanged.

---

## Retiring an old secret

An old secret can leave the ring once no row is sealed under it. `atRestKeyId(frame)` reads the key id off a frame without a ring, so you can
count the rows whose frame names a key other than `ring.activeKeyId`. Drop the secret only when that count is zero.

**Re-sealing on open only moves the rows somebody reads.** A row nobody opens keeps the old key id forever, and the count never reaches zero. A
sweep that finishes the job is yours to write and to schedule, the same way `auth` leaves `purgeStaleTotpSecrets` to you. Open every row still
under an old key and write it back sealed under the active one. Build the binding with the same function your app reads the row with, so the
sweep cannot open under a binding the app never uses:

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

**The sweep never clears a row.** It re-seals what opens, stops on `no-key` so you can put the old secret back and run it again, and reports the
rows that answer `unopenable`. Clearing those is a separate decision: first confirm the binding by opening a row the app reads successfully. If
every row is unopenable, suspect the binding, not the data. Drop the old secret only once a run finishes with nothing left under it.

The refusals tell you which mistake you made:

- **`no-key`** — the frame names a key the ring does not hold. Put the secret back and the row opens again.
- **`unopenable`** — the frame did not authenticate under this binding: a wrong purpose or context, or damaged bytes. Under the binding your app
  reads with, the row is lost; under a mistyped one, it is not.

---

## Gotchas

**Rotating the ring changes every pseudonym.** A pseudonym is derived under the active key, so prepending a secret gives every id a new one, and
a lookup by the old pseudonym finds nothing. To keep the old value, derive it with the active key pinned to the old one:
`derivePseudonym({ ...ring, activeKeyId: oldKeyId }, request)`. Keep that pin until you have moved what the old pseudonym names, and only then
drop it.

**Import the ring you seal under from a secret of its own** ([`NAMESPACES.md`][namespaces-5k] §5k). `authKeysRetirable` counts only TOTP factors, so
it answers true while your rows are still sealed under the auth secret — and retiring that secret on its word destroys them. `sealAtRest` refuses a
ring `importKeyRing` did not build, so passing it the auth key ring throws. It cannot tell that the hex you gave `importKeyRing` is the auth secret,
so keeping the two secrets apart is still yours.

**Never use `encodeAuthToken` with a long TTL as an at-rest cipher.** A token is built to expire, and its key is retired on the auth schedule, not
on yours.

**`atRestKeyId` is unauthenticated.** It reads the frame's first bytes and trusts nothing else. Use it to count rows, never to decide whether one
is genuine.

---

## See also

- [`docs/NAMESPACES.md`][namespaces-5k] §5k — what belongs here rather than in `auth`
- [`src/auth/README.md`][auth-readme] — the auth key ring, which this namespace never shares a secret with
- [`src/crypto/README.md`][crypto-readme] — the `crypto` container this namespace sits in

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[app-readme-bindings]: ../../app/README.md#validating-bindings-before-anything-reads-them
[auth-readme]: ../../auth/README.md
[cf-readme-rotate]: ../../tooling/cf/README.md#rotating-a-key-ring
[crypto-readme]: ../README.md
[iv-3b]: ../../../docs/INPUT_VALIDATION.md#3b-the-csrf-key-ring--import-and-rotation
[namespaces-5k]: ../../../docs/NAMESPACES.md#5k-cryptokeyring--values-signed-or-sealed-under-the-apps-own-root-secret
[sb-3c]: ../../../docs/STORAGE_BINDINGS.md#3c-signed-urls-for-secure-object-access
[session-readme]: ../../session/README.md
