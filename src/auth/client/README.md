---
title: Auth browser controllers
description: "The browser half of the auth pages: the passkey ceremony, the PRF handler, the sign-out storage wipe and the theme link."
audience: consumer
---

# `@y-core/forge/auth/client`

Use this subpath in your client bundle to run the browser half of the auth pages: the passkey ceremony, the sign-out storage wipe and the
`auth-theme-link` scope.

```ts
import { registerPasskeyPrfHandler } from "@y-core/forge/auth/client";
```

## Getting started

Import the subpath for its side effect, before `resume()`:

```ts
import "@y-core/forge/auth/client"; // registers the auth scopes, and every scope ui/core markup names
import { resume } from "@y-core/forge/ui/client";

resume();
```

- **Without that import the ceremony buttons render and do nothing.** The `signoutClearsSiteData` storage wipe also needs it
  ([`src/auth/web/README.md`][web-site-data]).
- **Put `<Announcer />` from `@y-core/forge/ui/core` in the layout**, or the ceremony says nothing to a screen reader.

## Rendering a passkey ceremony yourself

- **Take attribute names from the `PASSKEY_*` constants** in `@y-core/forge/auth`.
- **Mint a CSRF token per endpoint**, since a ceremony spans two ([`AUTH_FLOWS.md`][af] §3).
- **Listen for `PASSKEY_OUTCOME_EVENT` on the scope root.** Its `detail` is a `PasskeyOutcomeDetail`: no `reason` means success, and `status`
  carries a guard's refusal status, such as 429.

## Deriving an in-page key from a passkey

Give `createPasskeyFactor` a `prf` option, and the ceremony asks the authenticator for a 32-byte secret only the page sees:

```ts
import { createPasskeyFactor } from "@y-core/forge/auth";
import { registerPasskeyPrfHandler } from "@y-core/forge/auth/client";

createPasskeyFactor({
  ...passkeyOptions,
  prf: {
    registration: (userId) => saltFor(userId),
    stepUp: async (userId, credentialIds) => new Map(await saltsFor(userId, credentialIds)),
  },
});

// In the page, before the ceremony navigates:
registerPasskeyPrfHandler(async ({ credentialId, output }) => {
  if (output === null) return; // this passkey returned no PRF result: fall back
  await unlockWith(credentialId, output);
});
```

A salt is any non-empty `Uint8Array`. `registration` returning `null`, or a credential id `stepUp` leaves out, asks for nothing. Test `output` for
`null` ([`AUTH_FLOWS.md`][af] §3d). Only the last handler registered is called, and `registerPasskeyPrfHandler` returns its remover.

## Carrying the page's theme to the auth host

Put `AUTH_THEME_LINK_SCOPE` from `@y-core/forge/auth` on a link to the auth host, and the scope adds `AUTH_THEME_PARAM` to it when it is
followed. The app side is [`src/auth/relying/README.md`][relying-links], and the ruling is [`AUTH_CENTRAL.md`][ac] §2f.

## See also

[`docs/UI_CLIENT_RUNTIME.md`][ucr-2a] §2a says why a ceremony root is hand-rendered rather than wrapped in `Resumable`.

[ac]: ../../../docs/AUTH_CENTRAL.md
[af]: ../../../docs/AUTH_FLOWS.md
[relying-links]: ../relying/README.md#linking-to-the-sign-in
[ucr-2a]: ../../../docs/UI_CLIENT_RUNTIME.md#2a-state-only-islands-versus-contract-bearing-scopes
[web-site-data]: ../web/README.md#wiping-the-browsers-data-at-sign-out
