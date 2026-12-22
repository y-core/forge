---
title: Runtime Asset Lookup
description: "Pure helpers that resolve a logical asset or sprite name to its content-hashed public URL, against a mapping baked in at build time."
audience: consumer
---

# `@y-core/forge/assets`

Use this subpath to turn a logical asset name, such as `styles.css`, into its content-hashed public URL at request time.

```ts
import { createManifest, createSpriteRegistry } from "@y-core/forge/assets";
```

## Getting started

The generated `.forge/assets.ts` builds the manifest for you. Import it through its `@assets` alias:

```tsx
import { assets } from "@assets";

<link rel='stylesheet' href={assets.path("styles.css")} />;
```

## Building a lookup over your own mapping

In a test, or where the generated module does not fit, call the two functions yourself:

```ts
import { createManifest, createSpriteRegistry } from "@y-core/forge/assets";

const assets = createManifest({ "styles.css": "styles.abc12345.css" }, "/assets");
assets.path("styles.css"); // "/assets/styles.abc12345.css"
assets.path("unknown.png"); // "/assets/unknown.png" — pass-through fallback

const sprites = createSpriteRegistry({ ui: "sprites/ui.svg" }, assets);
sprites.get("ui"); // "/assets/sprites/ui.svg"
```

## Precaching the build in a service worker

A service worker declared as `js.serviceWorker` imports the URLs to precache and the cache version from its own subpath:

```ts
import { PRECACHE_URLS, PRECACHE_VERSION } from "@y-core/forge/assets/precache";
```

[Building a service-worker bundle](../tooling/assets/README.md#building-a-service-worker-bundle) shows a worker that uses both.

## Gotchas

- An unmapped asset name passes through as a plausible URL, so a typo fails in the browser, not at render. An unknown sprite group throws.

## See also

- [`@y-core/forge/tooling/assets`](../tooling/assets/README.md) — authoring `assets.config.ts`, running the build, and the generated module
