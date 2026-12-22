---
title: Cryptography
description: "Sign, seal and derive values under the app's own root secret — every cryptographic capability an app imports lives under `crypto`."
audience: consumer
---

# `@y-core/forge/crypto`

`crypto` holds the app's cryptography. It has no barrel; import the child:

- [`@y-core/forge/crypto/keyring`](./keyring/README.md) — the app's root secrets as a key ring: sealing, keyed pseudonyms, rotation and retirement.

`crypto/primitives` has no import path; the namespaces you import build on it.

## See also

- [`docs/NAMESPACES.md`](../../docs/NAMESPACES.md#5k-cryptokeyring-signs-or-seals-under-the-apps-secret) §5k — what belongs under `crypto`
