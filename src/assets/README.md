---
title: Runtime Asset Lookup
description: "Pure helpers that resolve a logical asset or sprite name to its content-hashed public URL, against a mapping baked in at build time."
audience: consumer
---

# `@y-core/forge/assets`

A view wants to write `styles.css`; the browser needs `/assets/styles.abc12345.css`. This subpath is the lookup between the two — a logical name in,
a public content-hashed URL out — at request time, in a Worker.

```ts
import { createManifest, createSpriteRegistry } from "@y-core/forge/assets";
```

---

## Getting started

You will rarely call `createManifest` yourself. The generated `.forge/assets.ts` does it for you, with the mapping the build emitted and the
configured `publicPrefix`. Import that module through its `@assets` alias and ask it for a path:

```tsx
import { assets } from "@assets";

<link rel='stylesheet' href={assets.path("styles.css")} />;
```

---

## Building a lookup over your own mapping

Call the two functions yourself in a test, or wherever the generated module does not fit:

```ts
import { createManifest, createSpriteRegistry } from "@y-core/forge/assets";

const assets = createManifest({ "styles.css": "styles.abc12345.css" }, "/assets");
assets.path("styles.css"); // "/assets/styles.abc12345.css"
assets.path("unknown.png"); // "/assets/unknown.png" — pass-through fallback

const sprites = createSpriteRegistry({ ui: "sprites/ui.svg" }, assets);
sprites.get("ui"); // "/assets/sprites/ui.svg"
```

The prefix is a public URL prefix, and `createManifest` trims a trailing slash from it. `path` strips a leading `/` from the key before lookup,
so `path("/x.css")` and `path("x.css")` agree.

---

## Precaching the build in a service worker

A service worker declared as `js.serviceWorker` imports two values from its own subpath: the URLs to precache and the version to name its cache
by. The build fills them for that bundle alone:

```ts
import { PRECACHE_URLS, PRECACHE_VERSION } from "@y-core/forge/assets/precache";
```

[Building a service-worker bundle][tooling-assets-sw] documents what goes into them, what they hold in any other bundle or test, and a worker
that uses both.

---

## Gotchas

**An unmapped asset passes through; an unregistered sprite throws.** A name the build did not emit still yields a plausible URL rather than
`undefined`, so it fails in the browser and not mid-render. `sprites.get` on an unknown group throws.

---

## See also

- [`@y-core/forge/tooling/assets`][tooling-assets-readme] — authoring `assets.config.ts`, running the build, and the generated module these
  functions are called from
- [`ASSET_PIPELINE.md`][ap-3] §3 — the runtime lookup contract as a ruling

[ap-3]: ../../docs/ASSET_PIPELINE.md#3-assets--the-runtime-namespace
[tooling-assets-readme]: ../tooling/assets/README.md
[tooling-assets-sw]: ../tooling/assets/README.md#building-a-service-worker-bundle
