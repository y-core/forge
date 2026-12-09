---
title: Cryptography
description: "Forge's algorithm ruling and post-quantum posture: the threat, each primitive and its status, what Cloudflare owns, the rules a new primitive meets, and passkey signatures."
audience: consumer
---

# Cryptography

> Owns forge's ruling on algorithm choice and its post-quantum posture: what threatens today's cryptography, the primitive behind each
> capability, what Cloudflare protects instead of forge, the rules a new primitive meets, passkey signatures, the one exposure, and the app key
> ring's frame, purposes and rotation (§7). The canon has no rule on algorithm choice, so this ruling is forge's own.
>
> Reader: a contributor who adds or changes a cryptographic primitive, a developer who seals, signs or rotates under the app key ring, or anyone
> asking how forge stands against a quantum adversary.
>
> Defers to: [`SECURITY_HARDENING.md`][sh-8] §8 for the strength rule every imported secret meets; [`NAMESPACES.md`][n-5k] §5k for
> where cryptographic code goes; [`BUILD_TOOLING.md`][bt-3a] §3a for how wrangler merges compatibility flags; [`src/auth/README.md`][auth-readme]
> for configuring passkeys; [`SECURITY_HARDENING.md`][sh-9b] §9b for the signed cookie's expiry; [`src/crypto/keyring/README.md`][keyring-readme]
> for how the key ring is called.

---

## 0. Quick Reference

- §1 What threatens cryptography in use: a large quantum computer, and AI-accelerated cryptanalysis
- §2 Primitives and their quantum status: what each primitive does, the file that owns it, and what an attacker gains
- §3 What Cloudflare owns: TLS, the internal service legs and Access, which forge does not duplicate
- §4 Rules for a new primitive: 256-bit symmetric keys, hybrid before post-quantum alone, ML-DSA in any JWS, no JavaScript implementation
- §4a Every key identifies its algorithm: each stored public key carries its algorithm; a symmetric key id names its suite
- §5 Passkey signatures — the one exposure: a forgery risk, ML-DSA as an opt-in, and the compatibility flag it needs
- §6 What this ruling leaves unchanged: the symmetric primitives, and SHA-1 in TOTP
- §7 The app key ring: what `crypto/keyring` decides about purposes, frames, slots and rotation
- §7a One subkey for each purpose: why every use names its own purpose, and why the ring never takes an auth key
- §7b A frame carries no version byte: the row binding, the key id as the suite marker, and how a successor suite arrives
- §7c Slotted key roots, retired behind a guard: the slots and selector, the rotation, the guards and the deployed flip they measure
  from, one pending rotation, `--force`, the sweep, and the refusals

---

## 1. What threatens cryptography in use

**A large quantum computer and AI-accelerated cryptanalysis both threaten cryptography in use, and this ruling answers both.** Against a
quantum computer, Shor's algorithm breaks RSA and elliptic-curve keys outright. Grover's algorithm at best halves
the security of a symmetric key or a hash, so a 256-bit key keeps 128 bits.

**AI-accelerated cryptanalysis has no named target.** The joint statement from ONCD, NSA and CISA on it says that it affects "some cryptography
currently in use", without naming which, and that it is "not an immediate and widespread threat". The industry statement that accompanied it
backs a move to the NIST post-quantum standards as soon as possible. The quantum timeline is therefore not the only clock, which is why forge
supports ML-DSA before authenticators emit it (§5) and why §4a keeps algorithms replaceable.

---

## 2. Primitives and their quantum status

**Every key forge owns is symmetric, and a quantum attacker gains too little against it to matter.** A key forge owns is one whose algorithm
forge chooses. A passkey's key belongs to the authenticator, and the apps that read a TOTP secret set its algorithm. Forge meets RSA and
elliptic-curve keys only in passkey signatures (§5).

The file in each row owns the algorithm and its size. The row says which primitive it is and why it holds.

| Primitive | Owned by | Used for | Quantum status |
| --- | --- | --- | --- |
| HMAC-SHA-256 | `src/crypto/primitives/hmac.ts` | Key-ring signatures (`src/crypto/keyring/sign.ts`), auth nonce keys (`src/auth/keys/token.ts`), webhook signing (`src/security/webhook.ts`) | Resistant: every key meets the 256-bit floor |
| HKDF-SHA-256 | `src/crypto/primitives/hkdf.ts` | One 256-bit subkey per purpose from a key-ring root secret (`src/crypto/keyring/subkey.ts`) | Resistant |
| AES-256-GCM | `src/crypto/primitives/aead.ts` | Values sealed at rest, TOTP secrets included (`src/crypto/keyring/seal.ts`), and auth tokens (`src/auth/keys/token.ts`) | Resistant: a row copied today stays sealed against a later quantum attacker |
| SHA-256 | `src/crypto/primitives/digest.ts` | Key ids, and the hashes `auth` stores in place of session tokens, API tokens and recovery codes | Resistant: 256 bits of output |
| HOTP and TOTP | `src/crypto/primitives/hotp.ts` | Authenticator-app codes over HMAC-SHA-1 (`src/auth/factors/totp-app.ts`); the primitive also takes SHA-256 and SHA-512 | Resistant in use: a code is accepted for one period either side of its own, and HMAC does not rely on the collision resistance SHA-1 lacks |
| Root-secret floor | `src/crypto/primitives/strength.ts` | 256 bits for every secret forge imports ([`SECURITY_HARDENING.md`][sh-8] §8) | The floor every keyed row above depends on |
| ES256, RS256, Ed25519 | `src/auth/passkey/signature.ts` | Passkey assertions, COSE `-7`, `-257` and `-8` | Classical: a large quantum computer breaks them (§5) |

**Forge verifies no JWT or JWS.** No token forge issues or reads carries a public-key signature, so the only asymmetric verification in forge is
the passkey one.

**A signed cookie's HMAC covers its expiry as well as its value**, so a key that stays on the ring never extends a cookie's life;
[`SECURITY_HARDENING.md`][sh-9b] §9b owns that rule.

---

## 3. What Cloudflare owns

**Forge does no key exchange, and it does not duplicate what Cloudflare protects.** Each leg below is Cloudflare's:

| Leg | Post-quantum status |
| --- | --- |
| Visitor to edge (TLS) | Hybrid X25519MLKEM768 key agreement today; post-quantum Merkle Tree Certificates from Q1 2027 |
| Edge to origin | Within the 2027 target; no date of its own here |
| Internal service legs (D1, KV, R2, Durable Objects) | Migrating |
| Access JWTs | Post-quantum by Q2 2027 |

Cloudflare's target is a fully post-quantum platform in 2027. Its
[post-quantum status page for each product](https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-cloudflare-products/) is the live record, and it supersedes the dates in this table.

---

## 4. Rules for a new primitive

<!-- rule:forge-crypto-symmetric-256 --> Against a symmetric primitive, Grover's halving is all that a quantum attacker gains. At 256 bits, a key
or a hash keeps a 128-bit margin after a large quantum computer exists. [`SECURITY_HARDENING.md`][sh-8] §8 already holds every imported secret
to that size. This rule extends the size to each derived key and to each hash that a primitive runs over.

<!-- rule:forge-crypto-asymmetric-post-quantum --> Forge holds no asymmetric key of its own. A classical one added now would be the first thing a
quantum computer breaks, and a signature or a key agreement made under it cannot be protected again after the fact. The post-quantum standards
are NIST FIPS 203 (ML-KEM) and FIPS 204 (ML-DSA).

**Forge prefers a hybrid scheme to a post-quantum one alone.** A hybrid pairs a classical algorithm with a post-quantum one, so it holds while
either of the two holds. Research already probes the lattice problems behind ML-KEM and ML-DSA, and a hybrid keeps a classical floor if that
research succeeds.

**A JWT or JWS verifier that forge adds shall accept ML-DSA.** A verifier that accepts only classical signatures would become a second exposure
beside the passkey one (§5).

<!-- rule:forge-crypto-no-js-post-quantum --> A JavaScript implementation ships in every Worker bundle, and forge would have to audit it for
constant-time behavior itself. Where the runtime lacks a primitive, forge refuses the configuration that needs it (§5) and does not supply its
own.

### 4a. Every key identifies its algorithm

**Each stored public key carries the identity of its algorithm.** The passkey credential row stores the COSE algorithm beside the key
(`src/auth/schema.sql`), so a new algorithm joins without a migration and an old credential stays verifiable.

**Forge's symmetric formats name their algorithms through the key id, never through a marker.** §7b owns that ruling and the values it
exempts, and [`AUTH_MOUNTING.md`][am-7] §7 owns how `auth` migrates on a suite change.

---

## 5. Passkey signatures — the one exposure

**A passkey signature is a forgery risk, not a harvest-now-decrypt-later risk.** A signature protects no secret, so a recorded sign-in reveals
nothing later. The risk is that an attacker who can break the algorithm derives an authenticator's private key from its public key, which forge
stores with the credential. The attacker can then sign an assertion as that user. ES256 and RS256 are the default set,
`AUTH_SUPPORTED_ALGORITHMS` in `src/auth/config.ts`. Ed25519 (COSE `-8`) is opt-in.

**ML-DSA is the post-quantum answer, and a deployment opts in to it.** Forge verifies ML-DSA-44, ML-DSA-65 and ML-DSA-87, COSE `-48`, `-49` and
`-50` as RFC 9964 assigns them, for a deployment that lists them in auth's `algorithms` option. Forge supports them before authenticators emit
them, because the threat does not wait on a quantum computer alone (§1). They join `AUTH_SUPPORTED_ALGORITHMS` once authenticators emit them. Until
then, a default that lists them gains no user, and it would fail every deployment that lacks the compatibility flag below.

**A composite ML-DSA with ECDSA signature joins once COSE registers it and authenticators emit it**, for the reason §4 prefers a hybrid.

**An ECDSA signature is accepted in non-minimal DER, and that malleability is accepted.** `unwrapEcdsaSignature` strips redundant leading zeros
off each integer rather than refusing them, so one assertion has more than one encoding that verifies. A re-encoded copy replays nothing: the
challenge it signs is taken on first use, and a counter that goes back is refused ([`AUTH_FLOWS.md`][af-3b] §3b).

**ML-DSA needs the workerd compatibility flag `webcrypto_modern_algorithms`.** Without the flag, `crypto.subtle` does not recognize ML-DSA. If
`algorithms` lists an ML-DSA id and the runtime lacks it, then `resolveAuthServices` refuses the configuration before any ceremony runs. It
refuses COSE `-8` in the same way where the runtime cannot import an Ed25519 key. So a credential that the runtime cannot verify is never
advertised.

**If a wrangler `env` block lists its own `compatibility_flags`, that list replaces the top-level one.** Repeat
`webcrypto_modern_algorithms` in each such block, or that environment refuses its ML-DSA configuration ([`BUILD_TOOLING.md`][bt-3a] §3a).

---

## 6. What this ruling leaves unchanged

**The symmetric primitives stay as they are.** §2 shows each one resistant at its size, so a replacement buys no quantum margin.

**TOTP stays on HMAC-SHA-1.** SHA-1 is RFC 6238's default and the one algorithm every authenticator app implements. A code lives for one
period, and its secret is sealed at rest under AES-256-GCM (§2).

---

## 7. The app key ring

`crypto/keyring` holds the two keys of an app's `APP_KEY` root as one ring, and seals values at rest, derives pseudonyms and signs values under
it. What belongs in it rather than in `auth` is [`NAMESPACES.md`][n-5k] §5k. [`src/crypto/keyring/README.md`][keyring-readme] teaches the calls.

### 7a. One subkey for each purpose

**Each purpose an app names derives a subkey of its own, so every kind of value takes its own purpose.** A webhook secret and an API token sealed
under one purpose share a key they have no reason to share, and two purposes give unrelated pseudonyms for one id, so a store name cannot be
joined against an analytics key. Sealing, pseudonyms and signatures derive under labels of their own, and no purpose an app chooses, `csrf`
included, reaches a subkey that forge signs its CSRF tokens, cookies or signed URLs under.

**The ring an app seals under is imported from the `APP_KEY` root, never from `AUTH_KEY`.** `checkAuthKeysRetirable` counts only TOTP factors, so it
answers true while the app's rows are still sealed under an auth key, and overwriting that key on its word destroys them. Each keyring function
refuses the auth key ring, but none can tell that the hex given to `importKeyRing` is an auth key.

### 7b. A frame carries no version byte

**A sealed frame is bound to the row it is stored in.** The context is authenticated with the ciphertext without being stored in it, so it is
built from what identifies the row: the table and the primary key. A frame copied into another row does not open there, which stops a database
write from moving a working secret between accounts. An empty purpose or context throws.

**The frame carries no version byte, and it never will.** A version byte would be a second frame format for every reader to accept. The key id
already names the algorithms: it is derived from the root secret under a key-id label, and today's labels stand for AES-256-GCM, HMAC-SHA-256 and
HKDF-SHA-256. It names them in every value that carries a key id: a frame, a signature, a CSRF token, a signed cookie, a signed URL, and `auth`'s
tokens and TOTP secrets. An auth token alone also carries a layout version byte, which names no algorithm. `auth` seals its TOTP secrets in the same
frame format under labels of its own, so `openAtRest` never opens one.

**A successor cipher suite arrives as a new key-id label, and it migrates as a rotation.** Forge gives a new suite a new key-id label and new
subkey labels, and never reuses a label. A value made under the old suite keeps opening or verifying while the ring still accepts that suite,
and rows move by re-sealing (§7c). Known answers pin today's labels, so a changed label fails a test before it ships:
`src/crypto/keyring/seal.test.ts` "the keyring/v1 known answer", `src/crypto/keyring/signature.test.ts` "answers the pinned signature for a fixed
secret, purpose and value", and `src/session/cookie.test.ts` "wire format — golden vectors".

**Some values carry no key id, and each meets a suite change its own way:**

- **A pseudonym** changes as it does on a rotation.
- **`auth`'s access-token, session and recovery-code hashes** are bare SHA-256, held to 32 bytes by a `CHECK` on each column in
  `src/auth/schema.sql`. A different hash is a migration of its own, not a rotation.
- **A TOTP code and a webhook signature** follow RFC 6238 and Standard Webhooks, and the standard sets the algorithm.
- **A passkey credential** stores its COSE algorithm in its own row (§4a).

### 7c. Slotted key roots, retired behind a guard

**A key root is two fixed secrets and one selector, never a list that grows.** The root `APP_KEY` is the secrets `APP_KEY_A` and `APP_KEY_B`,
both in `secrets.required`, and the plain var `APP_KEY_ACTIVE`, which names the active slot. `secret("APP_KEY")` answers the two keys as
`[active, inactive]`, and the app's ring resolver hands them to `importKeyRing`, or to `importAuthKeyRing` for `AUTH_KEY`. The active key seals and
signs, and both keys open and verify. Every name a root uses is fixed and required, so a deploy that lacks a slot fails, and no step reads back a
value Cloudflare never returns.

**A rotation writes a fresh key into the inactive slot and flips the selector.** It never replaces the active key. The deploy that carries the
flipped selector makes the fresh key the active one, and the previous active key stays in the other slot and keeps opening what it sealed. Flipping
the selector back undoes one rotation. The seal budget that sets the cadence is [`AUTH_MOUNTING.md`][am-7] §7's; a root's `maxAgeMs` holds it, and
`SECRET_ROOT_MAX_AGE_MS` in `src/config/secrets.ts` is both its default and its ceiling.

**The next rotation overwrites the old key, so each root declares the guards that must all pass first.** A root lists one or more, each kind at most
once, and `RootGuard` in `src/config/types.ts` holds the kinds. A `ttl` guard waits out the longest lifetime among the values the root signs, an
`at-rest` guard waits until no row is sealed under the inactive key, and a `pseudonym` guard waits until the app has re-indexed what its pseudonyms
name. Every guard the root lists must pass before the inactive slot is overwritten.

**A `ttl` guard's longest lifetime is at most eleven twelfths of the root's `maxAgeMs`, and `defineSecrets` refuses a longer one.** The guard
passes once that lifetime has elapsed since the flip, and the root is overdue once `maxAgeMs` has, so the remaining twelfth (about 30 days of a
year) is the window in which `forge cf secret rotate` runs without `--force`. A lifetime equal to `maxAgeMs` would leave no such window, and the
leak-response override would become the routine way to rotate.

**Every guard is measured from the deployed flip, never from a commit.** `forge cf secret rotate` reads the serving version's selector, and the
deployment that made it live, from Cloudflare's deployment history, because a committed selector says nothing about when its key started signing.
Tooling cannot count rows under a key, since a key id is derived from the key and Cloudflare never returns a secret. So an `at-rest` or
`pseudonym` guard passes on an instant the app records for each Worker in the declaration, `swept` or `reindexed`, once its sweep or re-index has
finished there. An instant earlier than the deployed flip, or later than now, does not pass, so each rotation needs a fresh one.

<!-- rule:forge-cf-rotate-one-pending --> **A rotation is finished only when its flip deploys.** Until then the fresh key verifies and opens but
signs nothing, and the deployment history that every guard reads does not show the flip. A second rotation in that window would overwrite the
fresh key on evidence older than that key. Deploying the flip or reverting it settles the state, so no flag waives the refusal.

<!-- rule:forge-cf-rotate-force-ttl-only --> **`--force` exists for leak recovery, and a leak voids only what a `ttl` wait protects.** A `ttl`
guard waits for tokens still in flight under the old key, and once that key has leaked, those tokens may be forged, so ending them early is part
of the recovery. An `at-rest` or `pseudonym` guard protects rows and indexes that the overwrite would make unreadable for good, and a leak does not
make those worth losing.

**An `at-rest` guard passes only once no row is sealed under the old key.** Re-sealing on open moves only the rows somebody reads, so a row
nobody opens keeps the old key id and the count never reaches zero. The sweep that finishes the job is the app's to write and schedule.
**A re-sealing sweep never clears a row**: it re-seals what opens, stops on `no-key` so the old key can go back in its slot, and reports each row
that answers `unopenable`. Clearing is a separate decision, because a mistyped binding makes a sound row unopenable. `purgeStaleTotpSecrets` is
that decision for authenticator-app rows: it deletes, without opening, those under an old key id and idle past a window the app names.

**A signature answering `"no-key"` is refused exactly as a forged one.** `"no-key"` says nothing about the value, since a made-up key id answers
it too, so bytes that came back with it are never re-signed. A signature crosses a retirement only when the app re-signs the value its own store
holds, before the next rotation overwrites the old key.

**`deriveAtRestKeyId` is unauthenticated.** It reads the frame's first bytes and trusts nothing else, so it counts rows and never decides whether
one is genuine.

[af-3b]: ./AUTH_FLOWS.md#3b-a-passkey-never-starts-a-sign-in
[am-7]: ./AUTH_MOUNTING.md#7-rotating-the-key-ring
[auth-readme]: ../src/auth/README.md
[bt-3a]: ./BUILD_TOOLING.md#3a-what-the-check-reads-and-its-trap
[keyring-readme]: ../src/crypto/keyring/README.md
[n-5k]: ./NAMESPACES.md#5k-cryptokeyring-signs-or-seals-under-the-apps-secret
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[sh-9b]: ./SECURITY_HARDENING.md#9b-every-signed-cookie-expires
