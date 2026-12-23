---
title: The Asset Build Pipeline
description: "Turns a typed asset config into hashed, cache-busted static output plus a generated, fully-typed asset module."
audience: consumer
---

# `@y-core/forge/tooling/assets`

Use this subpath to declare every asset your app ships in one config. `forge assets build` writes hashed static output and `.forge/assets.ts`,
a generated module that maps each logical name to its built path. It runs under Bun only; a Worker imports the request-time lookups from
[`@y-core/forge/assets`][assets-readme].

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";
```

## Getting started

Write `config/assets.config.ts`:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  paths: { sourceDir: "src/static", publicDir: "public/assets", publicPrefix: "/assets" },
  css: [{ tool: "tailwindcss", input: "src/assets/tailwind.css", output: "styles.css" }],
  js: { bundles: [{ entry: "src/client/main.ts", outdir: "js" }] },
});
```

Install the Tailwind binary, build, and read paths from the generated module through an `@assets` path alias in `tsconfig.json`. Git-ignore
`.forge/assets.ts`:

```bash
bun add -d @tailwindcss/cli tailwindcss
forge assets build --minify
```

```ts
import { assets } from "@assets";

const cssHref = assets.path("styles.css"); // "/assets/styles.abc12345.css"
```

## Declaring what to build

Each top-level block you add is a stage the build runs. `AssetsConfigSchema` in `src/tooling/assets/types.ts` documents every block and
option, and `loadConfig` sets each default. The blocks not shown below:

- `site` renders `robots.txt` and `sitemap.xml` from a [`@y-core/forge/site`][site-readme] config.
- `fonts.subsets` and `fonts.emit` build the faces a PDF embeds ([choosing fonts][pdf-fonts]); `fonts.downloads` fetches a font.
- `rasters` writes a PNG, such as `{ from: "src/svg/logo-lockup.svg", to: "email/logo@2x.png", width: 630 }`, never content-hashed.
- `marks` converts an SVG to the paths `@y-core/forge/render/pdf` draws, such as `{ from: "src/svg/logo.svg", to: "marks/letterhead.json" }`.
- `copy` copies files unhashed.

A bundle's `define` value may come from the build environment: `createBuildEnvRef("NAME")` for a string, `createBuildFlagRef("NAME")` for a
boolean. A program compiled under `"types": []` imports the config types from `@y-core/forge/tooling/assets/types`.

## Building a service-worker bundle

Declare the worker as `js.serviceWorker`. The build writes it unhashed to `/sw.js`; register it with `navigator.serviceWorker.register("/sw.js")`:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  js: {
    bundles: [{ entry: "src/client/main.ts", outdir: "js", splitting: true, format: "esm" }],
    serviceWorker: { entry: "src/client/sw.ts", conditions: ["worker"] },
  },
});
```

The worker hands the precache list and version the build fills in to `attachPrecache`:

```ts
import { attachPrecache } from "@y-core/forge/assets/client";
import type { ServiceWorkerScope } from "@y-core/forge/assets/client";
import { PRECACHE_URLS, PRECACHE_VERSION } from "@y-core/forge/assets/precache";

declare const self: ServiceWorkerScope;

attachPrecache(self, { urls: PRECACHE_URLS, version: PRECACHE_VERSION, fallback: "/offline" });
```

The list holds the app shell. On a bundle, `precache: false` leaves it out, and `precache: "all"` adds its lazy chunks for an app meant to work
offline. Declaring `conditions` replaces esbuild's default `module` condition, so list `module` too if a dependency needs it.

## Running the build

```bash
forge assets build              # every stage, and write .forge/assets.ts
forge assets build --minify     # production: minified, content-hashed, immutable _headers
forge assets build css          # one stage alone, unhashed
forge assets sprites            # the sprite sheets alone, unhashed
forge assets gen types          # the generated module from the config alone
```

`--help` at any level lists the stages and their flags. `build css`, `build js` and `sprites` refuse to run over a hashed build, so rerun the
whole build.

## Using the generated module

`.forge/assets.ts` exports an `assets` manifest and, per sprite group, a typed icon component and glyph-name union; a group named `ui`
yields `UiIcon` and `UiIconName`. Pass the union where a component is generic over its glyphs, as in `Toolbar<MyActions, UiIconName>`. An
`icons` block also exports `ICON_LINKS`, the head `<link>` set to render.

## Typechecking and testing without a full build

`forge assets gen types` writes `.forge/assets.ts` from the config alone, so `@assets` resolves on a fresh clone without a toolchain. Make it a
precondition of the steps that only need the module:

```json
{
  "scripts": {
    "build:assets": "forge assets build --minify",
    "typecheck": "forge assets gen types && bun check",
    "test": "forge assets gen types && bun test"
  }
}
```

Its values are placeholders, so assert a logical name in a test, never a digest or a `viewBox` ([`ASSET_PIPELINE.md`][ap-4b] §4b).

## Building sprite sheets

A group names its target sheet and lists every file in it. Spread `listForgeUiSpriteSources()` first in any group your forge components draw
from ([`src/ui/assets/build/README.md`][build-ui]):

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";
import { listForgeUiSpriteSources } from "@y-core/forge/ui/assets/build";

export const assetsConfig = defineAssetsConfig({
  sprites: {
    ui: {
      target: "sprites/ui.svg",
      sources: [...listForgeUiSpriteSources(), { path: "src/assets/svg/", files: ["arrow-right.svg", { key: "x", file: "close.svg" }] }],
    },
  },
});
```

A file under a remote `https://` path, and a font download, pins its bytes: `{ key: "arrow", file: "arrow.svg", sha256: "<64 hex>" }`.

### Choosing which SVGs to trust

The build's `sanitizeSpriteSvg` sanitizes each sprite SVG against the allowlists in `src/ui/assets/svg-sanitize.ts`, which drop `hx-*` and
every `data-*` but the two cursor attributes. That is not enough for
an untrusted or user-supplied SVG: run a DOM-based sanitizer such as DOMPurify before the file reaches the config.

## Placing favicons and PWA icons

One master SVG produces every icon output:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  icons: {
    src: "src/assets/favicon.svg",
    outDir: "public",
    publicPrefix: "/static",
    lightColor: "#111827",
    darkColor: "#f9fafb",
    app: { name: "My App", shortName: "App", backgroundColor: "#ffffff" },
    outputs: [
      { kind: "svg", file: "favicon.svg" },
      { kind: "png", file: "apple-touch-icon.png", size: 180, rel: "apple-touch-icon" },
      { kind: "ico", file: "favicon.ico", sizes: [16, 32, 48], root: true },
      { kind: "manifest", file: "manifest.json" },
    ],
  },
});
```

Set `publicPrefix` so one Worker rule covers every icon, and `root: true` on `favicon.ico`, which a browser probes at the origin root. To make
an installed app a share target, add `shareTarget: { action, params }` to `app`; the route behind `action` receives untrusted input.

## Baking themed cursors

A `cursors` block turns cursor SVGs into a `CURSOR_BAKES` export of CSS `cursor` values per theme. Each source's template SVG receives
`{{viewBox}}`, `{{markup}}` and `{{signal}}`, and writes a fixed color as `cssvar(--name)`. On the cursor SVG's root, `data-cursor-token`
names the property `{{signal}}` resolves and `data-cursor-hotspot` carries `"<x> <y>"`. Declare a cursor-only color in `vars`, flat or per
theme.

## Driving the pipeline from your own code

```ts
import { buildAll, loadConfig } from "@y-core/forge/tooling/assets";

const config = await loadConfig({ root: process.cwd(), env: process.env });
await buildAll(config, { minify: true, assetsPath: "src/generated/assets.ts" });
```

`env` defaults to an empty record, not `process.env`. Each stage is also exported on its own ([`ASSET_PIPELINE.md`][ap-2a] §2a), and
`createAssetsCommands` returns the `forge assets` subtree for a CLI of your own.

## Serving assets without the Worker

Pass `securityHeaders`, the options your app gives `createSecurityHeaders`, to `defineAssetsConfig`, so the `_headers` rules carry the same
headers. Then exclude the prefix from the Worker: `"run_worker_first": ["/*", "!/assets/*", "!/static/*", "!/favicon.ico"]`. A worker script
under the prefix can fetch nothing, so serve it from outside, as `/sw.js` is.

To serve assets from a CDN, set `publicPrefix` to its origin, such as `"https://cdn.example.com"`, with no path. The build then writes no asset
rule, so set the cache and security headers at the CDN.

## Gotchas

- The build deletes only its own earlier outputs, plus each bundle directory's `chunks/`, so keep no file of your own in `chunks/`. It rewrites
  `_headers` whole, so keep no hand-authored rule there.

## See also

- [`@y-core/forge/assets`][assets-readme] — the request-time lookups the generated module calls
- [`src/ui/assets/build/README.md`][build-ui] — the sprite and cursor builders this namespace orchestrates
- [`ASSET_PIPELINE.md`][ap-1] — the rulings behind the config, the pipeline and the generated module

[ap-1]: ../../../docs/ASSET_PIPELINE.md#1-declaring-the-assets-config
[ap-2a]: ../../../docs/ASSET_PIPELINE.md#2a-build-functions--orchestration
[ap-4b]: ../../../docs/ASSET_PIPELINE.md#4b-build-and-types-artifacts-are-shape-identical
[assets-readme]: ../../assets/README.md
[build-ui]: ../../ui/assets/build/README.md
[pdf-fonts]: ../../render/pdf/README.md#choosing-fonts
[site-readme]: ../../site/README.md
