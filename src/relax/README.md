---
title: Development Relaxations for an App
description: "Giving an app's own code a development-only behavior that an armed build turns on and a deploy never bundles."
audience: consumer
---

# `@y-core/forge/relax`

Give your app's own code a development-only behavior, such as a debug banner or a live-reload hash in the CSP, that a deploy never bundles.

```ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";
```

## Getting started

Map the `#app/relax` alias to one pair of files in your `package.json`:

```json
{ "imports": { "#app/relax": { "forge-dev": "./src/app/relax.dev.ts", "default": "./src/app/relax.strict.ts" } } }
```

Put the production answer in the strict file, and wrap it in the dev file. `whenArmed` answers with the relaxed function in an armed build
and with the strict one otherwise:

```ts
// src/app/relax.strict.ts
export const debugBanner = (): string | undefined => undefined;
```

```ts
// src/app/relax.dev.ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";

import { debugBanner as strictDebugBanner } from "./relax.strict";

export const developmentBanner = (): string => "development build";
export const debugBanner: typeof strictDebugBanner = whenArmed(isDevBuildArmed, developmentBanner, strictDebugBanner);
```

Import the alias from shared code, never either file, and run the app with `forge cf dev` ([`src/tooling/cf/README.md`][cf-local]):

```ts
import { debugBanner } from "#app/relax";
```

## Adding another relaxation

Add an export to both files of the one pair ([`BUILD_TOOLING.md`][bt-8a] §8a). Annotate each dev export as a `const` typed `typeof` its
strict twin, because `bun check` types the importers against the strict file only.

## Gotchas

- If you run a plain `wrangler dev`, you get the strict answer. Only the armed builds that [`src/tooling/cf/README.md`][cf-local] lists arm it.
- If the dev file lacks an export the strict file has, the `forge cf dev` build fails with `No matching export` and the deploy does not. Add
  both halves together.
- If a production module imports `@y-core/forge/relax`, `validate-dev-boundary` fails it ([`src/tooling/gate/README.md`][gate-preset]). Import
  it from a `*.dev.ts` module only.
- If you test the dev file, it answers strict, because a test run never arms the build. Import the relaxed function by name and test that.
- A fake binding is not a relaxation. Stand one in with `@y-core/forge/testing`.

## See also

- [`docs/NAMESPACES.md`][n-5i] §5i — why a development relaxation is a module the build selects
- [`docs/CLOUDFLARE_TOOLING.md`][ct-2] §2 — why an armed build is never deployed
- [`src/security/README.md`][security-dev] — a dev-only CSP source on the same pair

[bt-8a]: ../../docs/BUILD_TOOLING.md#8a-one-alias-pair-holds-every-relaxation
[cf-local]: ../tooling/cf/README.md#running-the-app-locally
[ct-2]: ../../docs/CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[gate-preset]: ../tooling/gate/README.md#starting-from-a-preset
[n-5i]: ../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[security-dev]: ../security/README.md#keeping-dev-only-sources-out-of-the-production-policy
