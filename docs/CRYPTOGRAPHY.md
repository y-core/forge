---
title: Cryptography
description: "Forge's algorithm ruling and post-quantum posture: the threat, each primitive and its status, what Cloudflare owns, the rules a new primitive meets, and passkey signatures."
audience: consumer
---

# Cryptography

> Owns forge's ruling on algorithm choice and its post-quantum posture: what threatens today's cryptography, the primitive behind each
> capability, what Cloudflare protects instead of forge, the rules a new primitive meets, and passkey signatures, the one exposure. The canon has
> no rule on algorithm choice, so this ruling is forge's own.
>
> Defers to: [`SECURITY_HARDENING.md`][sh-8] §8 for the strength rule every imported secret meets; [`NAMESPACES.md`][namespaces-5k] §5k for
> where cryptographic code goes; [`BUILD_TOOLING.md`][bt-3a] §3a for how wrangler merges compatibility flags; [`src/auth/README.md`][auth-readme]
> for configuring passkeys; [`src/session/README.md`][session-security] for the signed cookie's expiry;
> [`src/crypto/keyring/README.md`][keyring-frame] for how a key id names its cipher suite.

---

## 0. Quick Reference

- §1 What Threatens Cryptography in Use: a large quantum computer, and AI-accelerated cryptanalysis
- §2 Primitives and Their Quantum Status: what each primitive does, the file that owns it, and what an attacker gains
- §3 What Cloudflare Owns: TLS, the internal service legs and Access, which forge does not duplicate
- §4 Rules for a New Primitive: 256-bit symmetric keys, hybrid before post-quantum alone, ML-DSA in any JWS, no JavaScript implementation
- §4a Crypto-Agility: each stored public key carries its algorithm; a symmetric key id names its suite
- §5 Passkey Signatures — the One Exposure: a forgery risk, ML-DSA as an opt-in, and the compatibility flag it needs
- §6 What This Ruling Leaves Unchanged: the symmetric primitives, and SHA-1 in TOTP

---

## 1. What Threatens Cryptography in Use

**A large quantum computer and AI-accelerated cryptanalysis both threaten cryptography in use, and this ruling answers both.** Against a
quantum computer, Shor's algorithm breaks RSA and elliptic-curve keys outright. Grover's algorithm at best halves
the security of a symmetric key or a hash, so a 256-bit key keeps 128 bits.

**AI-accelerated cryptanalysis has no named target.** The joint statement from ONCD, NSA and CISA on it says that it affects "some cryptography
currently in use", without naming which, and that it is "not an immediate and widespread threat". The industry statement that accompanied it
backs a move to the NIST post-quantum standards as soon as possible. The quantum timeline is therefore not the only clock, which is why forge
supports ML-DSA before authenticators emit it (§5) and why §4a keeps algorithms replaceable.

---

## 2. Primitives and Their Quantum Status

**Every key forge owns is symmetric, and a quantum attacker gains too little against it to matter.** A key forge owns is one whose algorithm
forge chooses. A passkey's key belongs to the authenticator, and the apps that read a TOTP secret set its algorithm. Forge meets RSA and
elliptic-curve keys only in passkey signatures (§5).

The file in each row owns the algorithm and its size. The row says which primitive it is and why it holds.

| Primitive | Owned by | Used for | Quantum status |
| --- | --- | --- | --- |
| HMAC-SHA-256 | `src/crypto/primitives/hmac.ts` | Key-ring signatures (`src/crypto/keyring/sign.ts`), auth tokens (`src/auth/keys/token.ts`), webhook signing (`src/security/webhook.ts`) | Resistant: every key meets the 256-bit floor |
| HKDF-SHA-256 | `src/crypto/primitives/hkdf.ts` | One 256-bit subkey per purpose from a key-ring root secret (`src/crypto/keyring/subkey.ts`) | Resistant |
| AES-256-GCM | `src/crypto/primitives/aead.ts` | Values sealed at rest, TOTP secrets included (`src/crypto/keyring/seal.ts`) | Resistant: a row copied today stays sealed against a later quantum attacker |
| SHA-256 | `src/crypto/primitives/digest.ts` | Key ids, and the hashes `auth` stores in place of session tokens, API tokens and recovery codes | Resistant: 256 bits of output |
| HOTP and TOTP | `src/crypto/primitives/hotp.ts` | Authenticator-app codes over HMAC-SHA-1 (`src/auth/factors/totp-app.ts`); the primitive also takes SHA-256 and SHA-512 | Resistant in use: a code is accepted for one period either side of its own, and HMAC does not rely on the collision resistance SHA-1 lacks |
| Root-secret floor | `src/crypto/primitives/strength.ts` | 256 bits for every secret forge imports ([`SECURITY_HARDENING.md`][sh-8] §8) | The floor every keyed row above depends on |
| ES256, RS256, Ed25519 | `src/auth/passkey/signature.ts` | Passkey assertions, COSE `-7`, `-257` and `-8` | Classical: a large quantum computer breaks them (§5) |

**Forge verifies no JWT or JWS.** No token forge issues or reads carries a public-key signature, so the only asymmetric verification in forge is
the passkey one.

**A signed cookie's HMAC covers its expiry as well as its value**, so a key that stays on the ring never extends a cookie's life;
[`src/session/README.md`][session-security] owns that rule.

---

## 3. What Cloudflare Owns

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

## 4. Rules for a New Primitive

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

### 4a. Crypto-Agility

**Each stored public key carries the identity of its algorithm.** The passkey credential row stores the COSE algorithm beside the key
(`src/auth/schema.sql`), so a new algorithm joins without a migration and an old credential stays verifiable.

**Forge's symmetric formats name their algorithms through the key id, never through a marker.** [`src/crypto/keyring/README.md`][keyring-frame]
"What a frame is" owns that ruling and the values it exempts, and [`AUTH_MOUNTING.md`][am-7] §7 owns how `auth` migrates on a suite change.

---

## 5. Passkey Signatures — the One Exposure

**A passkey signature is a forgery risk, not a harvest-now-decrypt-later risk.** A signature protects no secret, so a recorded sign-in reveals
nothing later. The risk is that an attacker who can break the algorithm derives an authenticator's private key from its public key, which forge
stores with the credential. The attacker can then sign an assertion as that user. ES256 and RS256 are the default set,
`AUTH_SUPPORTED_ALGORITHMS` in `src/auth/config.ts`. Ed25519 (COSE `-8`) is opt-in.

**ML-DSA is the post-quantum answer, and a deployment opts in to it.** Forge verifies ML-DSA-44, ML-DSA-65 and ML-DSA-87, COSE `-48`, `-49` and
`-50` as RFC 9964 assigns them, for a deployment that lists them in auth's `algorithms` option. Forge supports them before authenticators emit
them, because the threat does not wait on a quantum computer alone (§1). They join `AUTH_SUPPORTED_ALGORITHMS` once authenticators emit them. Until
then, a default that lists them gains no user, and it would fail every deployment that lacks the compatibility flag below.

**A composite ML-DSA with ECDSA signature joins once COSE registers it and authenticators emit it**, for the reason §4 prefers a hybrid.

**ML-DSA needs the workerd compatibility flag `webcrypto_modern_algorithms`.** Without the flag, `crypto.subtle` does not recognize ML-DSA. If
`algorithms` lists an ML-DSA id and the runtime lacks it, then `resolveAuthServices` refuses the configuration before any ceremony runs. It
refuses COSE `-8` in the same way where the runtime cannot import an Ed25519 key. So a credential that the runtime cannot verify is never
advertised.

**If a wrangler `env` block lists its own `compatibility_flags`, that list replaces the top-level one.** Repeat
`webcrypto_modern_algorithms` in each such block, or that environment refuses its ML-DSA configuration ([`BUILD_TOOLING.md`][bt-3a] §3a).

---

## 6. What This Ruling Leaves Unchanged

**The symmetric primitives stay as they are.** §2 shows each one resistant at its size, so a replacement buys no quantum margin.

**TOTP stays on HMAC-SHA-1.** SHA-1 is RFC 6238's default and the one algorithm every authenticator app implements. A code lives for one
period, and its secret is sealed at rest under AES-256-GCM (§2).

[am-7]: ./AUTH_MOUNTING.md#7-rotating-the-key-ring
[auth-readme]: ../src/auth/README.md
[bt-3a]: ./BUILD_TOOLING.md#3a-what-the-check-reads-and-its-trap
[keyring-frame]: ../src/crypto/keyring/README.md#what-a-frame-is
[namespaces-5k]: ./NAMESPACES.md#5k-cryptokeyring--values-signed-or-sealed-under-the-apps-own-root-secret
[session-security]: ../src/session/README.md#security
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
