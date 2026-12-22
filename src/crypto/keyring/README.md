---
title: The App Key Ring
description: "How to hold your app's APP_KEY root as one key ring — seal a stored secret, derive a keyed stand-in for an id, sign a value and check it later, and rotate and retire its keys safely."
audience: consumer
---

# `@y-core/forge/crypto/keyring`

Use this subpath to hold the two keys of your app's `APP_KEY` root as one key ring. With the ring you seal a stored secret, derive a pseudonym for
an id, sign a value, and rotate and retire the keys.

```ts
import { importKeyRing, openAtRest, sealAtRest } from "@y-core/forge/crypto/keyring";
```

## Getting started

Declare the `APP_KEY` root in your secrets declaration ([`src/config/README.md`](../../config/README.md#declaring-your-secrets)), and read it
through a config store. Fill `APP_KEY_A` and `APP_KEY_B` with `openssl rand -hex 32`; the var `APP_KEY_ACTIVE` names the slot that seals.

```ts
import { createKeyRingResolver, importKeyRing } from "@y-core/forge/crypto/keyring";

const appRing = createKeyRingResolver<Env>((env) => importKeyRing(appKeys.get(env).appKey)); // at module scope; appKeys reads secret("APP_KEY")
const ring = await appRing(c); // inside a handler
```

Build the resolver at module scope: it keeps one ring per `env`, and the ring caches every subkey it derives. Where forge takes a `KeyRingResolver`,
such as the CSRF policy's `ring`, pass the plain function instead; those options throw on the wrapper.

## Sealing a stored secret

Seal the value under a purpose and a context, and store the frame as a blob:

```ts
import { sealAtRest } from "@y-core/forge/crypto/keyring";
import { sql } from "@y-core/forge/storage/db";

const binding = { purpose: "webhook-secret", context: new TextEncoder().encode(`webhooks ${webhookId}`) };
const frame = await sealAtRest(ring, binding, new TextEncoder().encode(secret));
const written = await db.execute(sql`UPDATE webhooks SET secret = ${frame} WHERE id = ${webhookId}`);
if (!written.ok) throw written.error;
```

- Name one purpose for each kind of value you store ([`CRYPTOGRAPHY.md`](../../../docs/CRYPTOGRAPHY.md#7a-one-subkey-for-each-purpose) §7a).
- Bind the context to the row by its table and primary key
  ([`CRYPTOGRAPHY.md`](../../../docs/CRYPTOGRAPHY.md#7b-a-frame-carries-no-version-byte) §7b).

Open the frame with the same binding. `openAtRest` answers a `Result`:

```ts
import { openAtRest } from "@y-core/forge/crypto/keyring";

async function readSecret() {
  const opened = await openAtRest(ring, binding, row.secret);
  if (!opened.ok) return refuse(opened.error); // "no-key" or "unopenable"
  return new TextDecoder().decode(opened.data.plaintext);
}
```

### Re-sealing on open

When `opened.data.kid !== ring.activeKeyId`, seal `opened.data.plaintext` again and write it back, so every row read after a rotation moves itself.

## Signing a value

When your app hands out bytes and later checks they came back unaltered, sign them:

```ts
import { signKeyRingValue, verifyKeyRingValue } from "@y-core/forge/crypto/keyring";

const signature = await signKeyRingValue(ring, { purpose: "answers-export", value: bytes });

// …later, with the bytes and signature as they came back
async function checkReturned() {
  const verdict = await verifyKeyRingValue(ring, { purpose: "answers-export", value: bytes }, signature);
  if (verdict !== "verified") return refuse(verdict); // "no-key" or "forged"
}
```

Store or send the signature whole. Refuse `"no-key"` exactly as you refuse `"forged"`, and never re-sign the bytes that came back with it.

## Sharing the ring with CSRF, cookies and URLs

Pass the ring to `createSignedCookie` and `createSignedObjectUrl`, and the function that imports it as the CSRF policy's `ring`. Each signs under
its own subkey. See [`src/form/README.md`](../../form/README.md), [`src/session/README.md`](../../session/README.md) and
[`src/storage/r2/README.md`](../../storage/r2/README.md).

## Rotating the root's keys

Run the rotation with `forge cf secret rotate` ([`src/tooling/cf/README.md`](../../tooling/cf/README.md#rotating-a-key-root)).

Every guard you declare has to pass, judged from the deployment that made the current selector live:

- `ttl` passes once its longest lifetime has elapsed.
- `at-rest` passes on `swept`, the instant your sweep last finished with no row under the inactive key
  ([Retiring an old secret](#retiring-an-old-secret)). For `AUTH_KEY`, see [`src/auth/README.md`](../../auth/README.md#rotating-the-signing-secret).
- `pseudonym` passes on `reindexed`, the instant you finished moving what the old pseudonyms name.

Key each instant by the Worker's script name, as in `{ kind: "at-rest", swept: { "my-app-staging": instant } }`, where `instant` is an ISO-8601 time
with a zone. Record a fresh one before each rotation.

Rotate on the schedule [`AUTH_MOUNTING.md`](../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring) §7 sets. `forge cf secret rotate --check`
fails once a root outlives its `maxAgeMs` ([`src/tooling/cf/README.md`](../../tooling/cf/README.md#checking-key-age-on-a-schedule)).

## Retiring an old secret

Rotate again only once no row is sealed under the old key. A row nobody opens is never re-sealed, so schedule a sweep. Build the binding with the
function your app reads the row with:

```ts
import { deriveAtRestKeyId, openAtRest, sealAtRest } from "@y-core/forge/crypto/keyring";
import { createD1Client, sql } from "@y-core/forge/storage/db";

const db = createD1Client(c.env.DB);
const unopenable: string[] = [];
const rows = await db.query<{ id: string; secret: number[] }>(sql`SELECT id, secret FROM webhooks WHERE secret IS NOT NULL`);
if (!rows.ok) throw rows.error; // a failed read is not "nothing left": never record `swept` from it
for (const row of rows.data) {
  const frame = new Uint8Array(row.secret); // a BLOB reads back from D1 as number[]
  if (deriveAtRestKeyId(frame) === ring.activeKeyId) continue;
  const opened = await openAtRest(ring, webhookBinding(row.id), frame); // the binding your app reads the row with
  if (!opened.ok && opened.error === "no-key") throw new Error(`webhooks ${row.id}: its key is off the ring — put it back first`);
  if (!opened.ok) { unopenable.push(row.id); continue; } // never clear these before checking the binding
  const resealed = await sealAtRest(ring, webhookBinding(row.id), opened.data.plaintext);
  const written = await db.execute(sql`UPDATE webhooks SET secret = ${resealed} WHERE id = ${row.id}`);
  if (!written.ok) throw written.error;
}
```

- `no-key`: the ring does not hold the frame's key. Put the key back in its slot and run the sweep again.
- `unopenable`: the frame did not authenticate under this binding. If every row answers it, suspect the binding, not the data.

When a run finishes without throwing and with nothing left under the old key, record the time as `swept` in the root's `at-rest` guard.

## Gotchas

- Rotating changes every pseudonym. To find an old one, pin the old key: `derivePseudonym({ ...ring, activeKeyId: oldKeyId }, request)`.
- Import the ring from `APP_KEY`, never `AUTH_KEY` ([`CRYPTOGRAPHY.md`](../../../docs/CRYPTOGRAPHY.md#7a-one-subkey-for-each-purpose) §7a).

## See also

- [`docs/CRYPTOGRAPHY.md`](../../../docs/CRYPTOGRAPHY.md#7-the-app-key-ring) §7 — purposes, frames, rotation and retirement
