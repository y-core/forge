---
title: Development Relaxations for an App
description: "Giving an app's own code a development-only behavior that an armed build turns on and a deploy never bundles."
audience: consumer
---

# `@y-core/forge/relax`

Some of your own code behaves differently while you develop: a debug banner, a live-reload hash in the CSP, a local tooling origin. This
namespace tells that code whether the build is armed ([`src/tooling/cf/README.md`][cf-local] lists the armed builds).
The development behavior then stays out of every deployed Worker.

```ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";
```

Import it only from a `*.dev.ts` module. A Worker no armed build produced cannot resolve it.

---

## Getting started

Your app has one relaxation alias, `#app/relax`, backed by one pair of files. Map it in your `package.json`:

```json
{
  "imports": {
    "#app/relax": {
      "forge-dev": "./src/app/relax.dev.ts",
      "default": "./src/app/relax.strict.ts"
    }
  }
}
```

The strict file holds the production answer:

```ts
// src/app/relax.strict.ts
export const debugBanner = (): string | undefined => undefined;
```

The dev file wraps it. `whenArmed` answers with the relaxed function in an armed build and with the strict one otherwise:

```ts
// src/app/relax.dev.ts
import { isDevBuildArmed, whenArmed } from "@y-core/forge/relax";

import { debugBanner as strictDebugBanner } from "./relax.strict";

export const developmentBanner = (): string => "development build";

export const debugBanner: typeof strictDebugBanner = whenArmed(isDevBuildArmed, developmentBanner, strictDebugBanner);
```

Shared code imports the alias, never either file; `validate-dev-boundary` fails a production module that imports the dev file, or a value from the
strict file, by path:

```ts
import { debugBanner } from "#app/relax";
```

Run the app with `forge cf dev` ([`src/tooling/cf/README.md`][cf-local]). A deploy resolves `default`, so the dev file never reaches the bundle.

---

## Adding another relaxation

Add an export to both files of the pair. Do not add a second alias or a second pair of files: one pair is the list of everything a development
build loosens ([`BUILD_TOOLING.md`][bt-8a] §8a).

**Annotate each dev export with `typeof` its strict twin.** `bun check` types the code importing `#app/relax` against the `default` target only, so
a dev export that changed shape would go unnoticed. `validate-dev-boundary` fails a dev export of a strict name that is not a `const` annotated this
way. A dev export that is missing altogether fails the `forge cf dev` build with esbuild's `No matching export`, never the deploy. Add both halves
together.

---

## Testing a relaxation

`bun test` resolves `@y-core/forge/relax`, and nothing in a test run arms it, so a test of `src/app/relax.dev.ts` sees the strict answer. To test
the development behavior, export the relaxed function by name. Then call it directly:

```ts
// src/app/relax.dev.test.ts
import { describe, expect, it } from "bun:test";

import { debugBanner, developmentBanner } from "./relax.dev";

describe("debugBanner", () => {
  it("shows no banner in a run that does not arm the development build", () => {
    expect(debugBanner()).toBeUndefined();
  });
});

describe("developmentBanner", () => {
  it("names the development build", () => {
    expect(developmentBanner()).toBe("development build");
  });
});
```

---

## Gotchas

- **A plain `wrangler dev` answers strict.** Only the armed builds both select `relax.dev.ts` and arm it
  ([`src/tooling/cf/README.md`][cf-local] lists them). A build that selects the dev file without arming it still gets the strict answer.
- **Importing `@y-core/forge/relax` from a production module fails twice.** `validate-dev-boundary` fails a value import of it outside a `*.dev.ts`
  ([`src/tooling/gate/README.md`][gate-preset]), and a Worker no armed build produced fails to resolve it.
- **A fake binding is not a relaxation.** Stand one in with `@y-core/forge/testing` instead.

---

## See also

- [`docs/NAMESPACES.md`][n-5i] §5i — why a development relaxation is a module the build selects
- [`docs/BUILD_TOOLING.md`][bt-8] §8 — why an app has one alias for it
- [`docs/CLOUDFLARE_TOOLING.md`][ct-2] §2 — why an armed build is never deployed
- [`src/tooling/cf/README.md`][cf-local] — running the app under `forge cf dev`
- [`src/security/README.md`][security-dev] — a dev-only CSP source on the same pair

[bt-8]: ../../docs/BUILD_TOOLING.md#8-an-apps-development-relaxations
[bt-8a]: ../../docs/BUILD_TOOLING.md#8a-one-alias-pair-holds-every-relaxation
[cf-local]: ../tooling/cf/README.md#running-the-app-locally
[ct-2]: ../../docs/CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[gate-preset]: ../tooling/gate/README.md#starting-from-a-preset
[n-5i]: ../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[security-dev]: ../security/README.md#keeping-dev-only-sources-out-of-the-production-policy
