---
title: Cryptography
description: "Forge's algorithm ruling and post-quantum posture: the threat, each primitive and its status, what Cloudflare owns, the rules a new primitive meets, and signatures under third-party keys."
audience: consumer
defers:
  - src/crypto/keyring/README.md
  - src/auth/README.md
  - docs/SECURITY_HARDENING.md
  - docs/NAMESPACES.md
  - docs/BUILD_TOOLING.md
---

# Cryptography

## 1. What threatens cryptography in use

**A large quantum computer and AI-accelerated cryptanalysis both threaten cryptography in use.** Shor's algorithm breaks RSA and elliptic-curve keys
outright. Grover's algorithm at best halves the security of a symmetric key or a hash. The ONCD, NSA and CISA joint statement says AI cryptanalysis
affects "some cryptography currently in use" without naming which. The quantum timeline is therefore not the only clock, which is why forge supports
ML-DSA early (§5) and keeps algorithms replaceable (§4a).

## 2. Primitives and their quantum status

**Every key forge owns is symmetric, and a quantum attacker gains too little against it to matter.** HMAC-SHA-256, HKDF-SHA-256, AES-256-GCM and
SHA-256 each keep a 128-bit margin under Grover, and each file in `src/crypto/primitives/` owns its algorithm and size. A value sealed today stays
sealed against a later quantum attacker. Forge meets RSA and elliptic-curve keys only in the two signatures it verifies under a third party's key
(§5): a passkey's belongs to the authenticator, and a Web Bot Auth key to the bot's operator.

**Forge verifies no JWT or JWS.** No token forge issues or reads carries a public-key signature, so those two checks are forge's only
asymmetric verification.

## 3. What Cloudflare owns

**Forge does no key exchange, and it does not duplicate what Cloudflare protects.** Visitor TLS, the edge-to-origin leg, the internal service legs
and Access JWTs are Cloudflare's. Its
[post-quantum status page](https://developers.cloudflare.com/ssl/post-quantum-cryptography/pqc-cloudflare-products/) for each product is the live
record.

## 4. Rules for a new primitive

<!-- rule:forge-crypto-symmetric-256 --> Against a symmetric primitive, Grover's halving is all that a quantum attacker gains, so 256 bits keeps a
128-bit margin after a large quantum computer exists.
[`SECURITY_HARDENING.md` §8](./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret) already holds every imported secret to that size.
This rule extends it to each derived key and each hash.

<!-- rule:forge-crypto-asymmetric-post-quantum --> Forge holds no asymmetric key of its own. A classical one added now would be the first thing a
quantum computer breaks, and a signature made under it cannot be protected again after the fact. The standards are NIST FIPS 203 (ML-KEM) and FIPS
204 (ML-DSA).

**Forge prefers a hybrid scheme to a post-quantum one alone.** A hybrid holds while either half holds, so it keeps a classical floor if research
against the lattice problems behind ML-KEM and ML-DSA succeeds.

<!-- rule:forge-crypto-jws-accepts-ml-dsa --> A verifier limited to classical signatures would be one more exposure beside the two in §5.

<!-- rule:forge-crypto-no-js-post-quantum --> A JavaScript implementation ships in every Worker bundle, and forge would have to audit it for
constant-time behavior itself. Where the runtime lacks a primitive, forge refuses the configuration that needs it (§5) instead.

### 4a. Every key identifies its algorithm

**Each stored public key carries its algorithm.** The passkey credential row stores the COSE algorithm beside the key (`src/auth/schema.sql`), so a
new algorithm joins without a migration and an old credential stays verifiable. Forge's symmetric formats name their algorithms through the key id
instead (§7b).

## 5. Signatures under third-party keys — the two exposures

**Each signature is a forgery risk, not a harvest-now-decrypt-later risk.** A signature protects no secret, so a recorded one reveals nothing later.
An attacker who breaks the algorithm derives the private key from the public key, and then signs as its owner.

| Check | Algorithm | What a forged signature gains |
| --- | --- | --- |
| Passkey sign-in, `src/auth/passkey/` | ECDSA, RSA, Ed25519 or ML-DSA, as configured | That user's passkey factor, which never starts a sign-in ([`AUTH_FLOWS.md` §3b](./AUTH_FLOWS.md#3b-a-passkey-never-starts-a-sign-in)) |
| `verifyWebBotAuth`, `src/security/web-bot-auth/` | Ed25519 only | A request that passes as that bot, with whatever the app grants it |

The rest of this section is about passkeys. `AUTH_SUPPORTED_ALGORITHMS` (`src/auth/config.ts`) holds the default set, and Ed25519 is opt-in.

**ML-DSA is the post-quantum answer, and a deployment opts in to it.** `src/auth/passkey/cose.ts` holds the ML-DSA ids forge verifies. They join the
default only once authenticators emit them: until then a default that lists them gains no user and fails every deployment without the flag below. A
composite ML-DSA with ECDSA signature joins once COSE registers it and authenticators emit it, for the reason §4 prefers a hybrid.

**A non-minimal DER encoding of an ECDSA signature is accepted.** `unwrapEcdsaSignature` strips redundant leading zeros rather than refusing them. A
re-encoded copy replays nothing, because its challenge is spent on first use and a counter that goes back is refused
([`AUTH_FLOWS.md` §3b](./AUTH_FLOWS.md#3b-a-passkey-never-starts-a-sign-in)).

**ML-DSA needs the workerd compatibility flag `webcrypto_modern_algorithms`.** Without it `crypto.subtle` does not recognize ML-DSA, and
`resolveAuthServices` refuses a configuration that lists an ML-DSA id, so no credential the runtime cannot verify is advertised. If a wrangler `env`
block lists its own `compatibility_flags`, that list replaces the top-level one, so repeat the flag in each such block
([`BUILD_TOOLING.md` §3a](./BUILD_TOOLING.md#3a-what-the-check-reads-and-its-trap)).

## 6. What this ruling leaves unchanged

**The symmetric primitives stay as they are**, because each is resistant at its size (§2) and a replacement buys no quantum margin.

**TOTP stays on HMAC-SHA-1.** SHA-1 is RFC 6238's default and the one algorithm every authenticator app implements. HMAC does not rely on the
collision resistance SHA-1 lacks, a code lives for one period, and its secret is sealed at rest under AES-256-GCM.

## 7. The app key ring

`crypto/keyring` holds the two keys of an app's `APP_KEY` root as one ring, and seals, derives pseudonyms and signs under it.
[`NAMESPACES.md` §5k](./NAMESPACES.md#5k-cryptokeyring-signs-or-seals-under-the-apps-secret) rules on what belongs in it rather than in `auth`.

### 7a. One subkey for each purpose

**Each purpose derives a subkey of its own, so every kind of value takes its own purpose.** A webhook secret and an API token sealed under one
purpose would share a key for no reason. Different purposes give unrelated pseudonyms for one id, so a store name cannot be joined against an
analytics key. No purpose an app chooses, `csrf` included, reaches a subkey forge signs its own CSRF tokens, cookies or signed URLs under.

**The ring an app seals under is imported from the `APP_KEY` root, never from `AUTH_KEY`.** `checkAuthKeysRetirable` counts only auth's own factor
secrets, so it answers true while the app's rows are still sealed under an auth key. Overwriting that key on its word destroys them. Each keyring
function refuses the auth key ring, but none can tell that the hex given to `importKeyRing` is an auth key.

### 7b. A frame carries no version byte

**A sealed frame is bound to the row it is stored in.** The context is built from the table and the primary key, so a frame copied into another row
does not open. A database write therefore cannot move a working secret between accounts.

**The frame carries no version byte, and it never will.** A version byte would be a second frame format for every reader to accept. The key id
already names the suite, since it is derived from the root secret under a key-id label that stands for AES-256-GCM, HMAC-SHA-256 and HKDF-SHA-256.
That holds for every value that carries a key id. An auth token's layout version byte names no algorithm.

**A successor cipher suite arrives as a new key-id label and new subkey labels, and migrates as a rotation.** No label is ever reused. An old value
keeps opening while the ring still accepts its suite, and rows move by re-sealing (§7c). The known-answer tests in
`src/crypto/keyring/seal.test.ts`, `src/crypto/keyring/signature.test.ts` and `src/session/cookie.test.ts` fail on a changed label.

**A value with no key id meets a suite change its own way.** A pseudonym changes as on a rotation. `auth`'s token and recovery-code hashes are bare
SHA-256, held to 32 bytes by a `CHECK` in `src/auth/schema.sql`, so a different hash is a migration. TOTP and webhook signatures follow their
standards, and a passkey stores its algorithm (§4a).

### 7c. Slotted key roots, retired behind a guard

**A key root is two fixed secrets and one selector, never a list that grows.** `APP_KEY` is `APP_KEY_A`, `APP_KEY_B` and the plain var
`APP_KEY_ACTIVE`, and `secret("APP_KEY")` answers `[active, inactive]`. Every name is fixed and required, so a deploy that lacks a slot fails, and
no step reads back a value Cloudflare never returns.

**A rotation writes a fresh key into the inactive slot and flips the selector, never replacing the active key.** The previous key keeps opening what
it sealed, and flipping back undoes one rotation. The seal budget that sets the cadence is
[`AUTH_MOUNTING.md` §7](./AUTH_MOUNTING.md#7-rotating-the-key-ring)'s; `SECRET_ROOT_MAX_AGE_MS` (`src/config/secrets.ts`) is a root's default and
ceiling.

**The next rotation overwrites the old key, so each root declares the guards that must all pass first.** `RootGuard` (`src/config/types.ts`) holds
the kinds. `ttl` waits out the longest lifetime the root signs, `at-rest` waits until no row is sealed under the old key, and `pseudonym` waits
until the app has re-indexed. `defineSecrets` caps a `ttl` lifetime below `maxAgeMs`, so routine rotation has a window without `--force`.

**Every guard is measured from the deployed flip, never from a commit.** A committed selector says nothing about when its key started signing, so
`forge cf secret rotate` reads Cloudflare's deployment history. Tooling cannot count rows under a key, so an `at-rest` or `pseudonym` guard passes
on a `swept` or `reindexed` instant the app records per Worker. Each rotation needs a fresh instant.

<!-- rule:forge-cf-rotate-one-pending --> **A rotation is finished only when its flip deploys.** Until then the fresh key signs nothing and the
history every guard reads shows no flip, so a second rotation would overwrite the fresh key on older evidence. Deploying or reverting the flip
settles the state, so no flag waives this.

<!-- rule:forge-cf-rotate-force-ttl-only --> **`--force` exists for leak recovery, and a leak voids only what a `ttl` wait protects.** Tokens under
a leaked key may be forged, so ending them early is part of the recovery. An `at-rest` or `pseudonym` guard protects rows and indexes that the
overwrite would make unreadable for good, and a leak does not make those worth losing.

**The sweep that empties the old key is the app's to write and schedule**, because re-sealing on open moves only the rows somebody reads. A sweep
never clears a row. It stops on `no-key` so the old key can go back, and reports each `unopenable` row, since a mistyped binding makes a sound row
unopenable. Clearing is a separate decision; `purgeStaleTotpSecrets` is that decision for authenticator-app rows.

**A signature answering `"no-key"` is refused exactly as a forged one.** A made-up key id answers it too, so bytes that came back with it are never
re-signed. A signature crosses a retirement only when the app re-signs the value its own store holds.

**`deriveAtRestKeyId` is unauthenticated**, so it counts rows and never decides whether one is genuine.
