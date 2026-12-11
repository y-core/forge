---
title: The Asset Build Pipeline
description: "Turns a typed asset config into hashed, cache-busted static output plus a generated, fully-typed asset module."
audience: consumer
---

# `@y-core/forge/tooling/assets`

One config file names every asset your app ships. `forge assets build` turns it into hashed, cache-busted static output plus `.forge/assets.ts` —
a generated module that maps each logical name to the path it was actually written to, and gives each sprite group a typed icon component.

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";
```

**Bun only.** Everything here reads and writes the filesystem, spawns build tools and fetches over the network, and the font stage imports
`bun`. Do not import it into a Cloudflare Worker or a client bundle — the two request-time lookups the generated module calls live in
[`@y-core/forge/assets`][assets-readme], which imports no Node built-in.

The architecture, the stage order and the artifact contract are [`ASSET_PIPELINE.md`][ap-1]'s.

---

## Getting started

Write `config/assets.config.ts`, exporting `assetsConfig = defineAssetsConfig(…)`:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  paths: { sourceDir: "src/static", publicDir: "public/assets", publicPrefix: "/assets" },
  css: [{ tool: "tailwindcss", input: "src/assets/tailwind.css", output: "styles.css" }],
  js: { bundles: [{ entry: "src/client/main.ts", outdir: "js" }] },
});
```

Each section needs its optional peer installed. A `css` entry runs the `tailwindcss` binary, which Tailwind v4 ships in `@tailwindcss/cli`
rather than in `tailwindcss` itself, so install both; a build without the binary is refused before it starts, naming the entry:

```bash
bun add -d @tailwindcss/cli tailwindcss
```

Build it, then read paths out of the generated module:

```bash
forge assets build --minify
```

```ts
import { assets } from "@assets";

const cssHref = assets.path("styles.css"); // "/assets/styles.abc12345.css"
```

`@assets` is a `tsconfig.json` path alias for `.forge/assets.ts`. That file is a build artifact — git-ignore it, and see
[Typechecking and testing without a full build](#typechecking-and-testing-without-a-full-build) for the cheap way to make it resolve on a clean
checkout.

---

## Declaring what to build

Every top-level block is optional, and each one you add is a stage the build runs; `AssetsConfigSchema` in `src/tooling/assets/types.ts` is the
whole shape. A malformed config fails at the command, not at the stage that reads it. The `site` block renders `robots.txt` and `sitemap.xml` from a
[`@y-core/forge/site`][site-readme] config.

Choices worth making deliberately:

**`paths` decides the URL, not only the directory.** `publicDir` is where files land, `publicPrefix` is what the manifest prepends at runtime, and
the `_headers` cache rule is written for that same prefix. A field left unset takes the default that `loadConfig` sets in
`src/tooling/assets/config.ts`.

**`site.outDir` is the asset-tree root, not `publicDir`.** `robots.txt` and `sitemap.xml` are only meaningful at the origin root, so that block
names its own directory. `icons.outDir` works the same way.

**`fonts.subsets` and `fonts.emit` build the faces a PDF embeds.** [Choosing fonts][pdf-fonts] in the `render/pdf` README teaches both.

**A `define` value may be deferred to the build environment.** Write a literal for a constant that never varies, `createBuildEnvRef("NAME")` for a
string read at `loadConfig` time, and `createBuildFlagRef("NAME")` for a boolean — `"true"` or `"1"` is `true`, anything else is `false`:

```ts
import { createBuildEnvRef, createBuildFlagRef, defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  js: {
    bundles: [
      {
        entry: "src/client/main.ts",
        outdir: "js",
        format: "esm",
        splitting: true,
        define: { "import.meta.env.DEBUG": createBuildFlagRef("DEBUG"), "import.meta.env.API_URL": createBuildEnvRef("API_URL") },
      },
    ],
  },
});
```

An unset `createBuildEnvRef()` variable substitutes `undefined` rather than failing, so a bundle can branch on its absence.

A bundle's own `minify` overrides `--minify` for that bundle's code; content hashing still follows the build-wide flag.

**A program compiled under `"types": []` — a Worker app's tests — takes the config types from `@y-core/forge/tooling/assets/types`.** The barrel
pulls in Node-only modules, so importing a type from it fails that program's typecheck.

```ts
import type { AssetsConfig } from "@y-core/forge/tooling/assets/types";
import type { SiteConfig } from "@y-core/forge/site";

type AssetsSiteBlock = (site: SiteConfig) => AssetsConfig;
```

---

## Building a service-worker bundle

Declare the worker as `js.serviceWorker`, not as one more bundle. The build writes it to `sw.js` at the deploy root, so it is served from `/sw.js`
and controls the whole origin, and it never hashes the name: a worker's URL is its identity, and a new one would register a second worker.

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({
  js: {
    bundles: [{ entry: "src/client/main.ts", outdir: "js", splitting: true, format: "esm" }],
    serviceWorker: { entry: "src/client/sw.ts", conditions: ["worker"] },
  },
});
```

The worker imports two constants the build fills in. `PRECACHE_URLS` is the app shell, and `PRECACHE_VERSION` changes whenever any file
under `publicDir` changes. `attachPrecache` names its cache after the version, so a deploy that changes anything installs a new worker, which
drops the old cache:

```ts
import { attachPrecache } from "@y-core/forge/assets/client";
import type { ServiceWorkerScope } from "@y-core/forge/assets/client";
import { PRECACHE_URLS, PRECACHE_VERSION } from "@y-core/forge/assets/precache";

declare const self: ServiceWorkerScope;

attachPrecache(self, { urls: PRECACHE_URLS, version: PRECACHE_VERSION, fallback: "/offline" });
```

A precached URL is served from the cache, and anything else is left to the network. `fallback` is precached with the shell and answers a
navigation the network cannot reach; leave it out and an offline navigation fails as it would with no worker. **`ServiceWorkerScope` declares
only what `attachPrecache` uses**, so the worker typechecks under the app's own `tsconfig`, and `ServiceWorkerGlobalScope` satisfies it where the
`WebWorker` library is loaded.

**The shell is what a first page needs.** It holds every `css` output, every sprite sheet, and each `js.bundles` entry together with every chunk
and stylesheet it statically imports. A chunk reached only through `import()` is left out. Set `precache: false` on a bundle a first visit does
not need, such as an admin bundle, and none of its files are precached.

**An app meant to work offline sets `precache: "all"` on its bundle.** The list then also holds every chunk the entry can reach through
`import()`, and everything those chunks import, so a lazily loaded feature such as an editor works offline though it never loaded online. The
default, `"shell"`, keeps the first install small for an app whose lazy code is optional offline.

**Nothing outside the list is cached.** Fonts, `copy` entries, rasters and, under `"shell"`, every lazily imported chunk always come from the
network, so none of them works offline, even after a page has loaded it.

`PRECACHE_URLS` is empty and `PRECACHE_VERSION` is `""` everywhere else, including in a test that imports the worker and in any other bundle. The
worker is built after the manifest is written, so it may import `@assets` too.

It is a classic script: register it with `navigator.serviceWorker.register("/sw.js")`. Its `/sw.js` URL sits outside the `publicPrefix` rule in
`_headers`, so the asset CSP, under which a worker can fetch nothing, never reaches it, and a `publicPrefix` of `/` fails the build for that
reason. Only `forge assets build` builds it;
`build js` builds `js.bundles` alone. Remove `js.serviceWorker` and the next build deletes the `sw.js` it wrote, leaving a
hand-written one in place.

`minify`, `define` and `conditions` work as they do on a bundle. A bundle resolves package exports with esbuild's browser conditions, and some
packages point their `browser` export at code that touches `document` when the module loads, which a worker does not have. `conditions: ["worker"]`
resolves those packages to their worker entry instead. The `browser` condition stays active alongside yours, so a package's own export order
decides between them. Declaring `conditions` replaces esbuild's default `module` condition, so if a dependency needs it, list `module` too.

---

## Running the build

```bash
forge assets build              # every stage, and write .forge/assets.ts
forge assets build --minify     # production: minified, content-hashed, immutable _headers
forge assets build css          # one stage alone, unhashed
forge assets sprites            # the sprite sheets alone, unhashed — a sibling of build, not a stage under it
forge assets gen types          # the generated module from config alone — no network, and no toolchain but harfbuzzjs under fonts.emit
```

**A single stage refuses to run over a hashed build.** It would delete the hashed files the generated module and `_headers` name, and only `forge
assets build --minify` writes those again, so a stage refuses while its hashed outputs are present, and `sprites --minify` is refused outright.
Rerun the whole build, hashed or not. `--help` at any level lists the stages and the flags each one takes. `--root` falls back to `FORGE_APP_ROOT`,
then to the root derived from forge's install path.

**`--minify` switches content hashing.** Without it every emitted file keeps its logical name, the manifest maps each key to itself, and the
`_headers` rule is `no-cache`. With it each CSS, sprite and JS file gets an 8-character stem — `styles.abc12345.css` — and `_headers` gives each
hashed file a rule of its own that marks it immutable. A copied file, raster or font keeps its name, so it keeps the platform's revalidating
`public, max-age=0, must-revalidate`. Use it for
production and leave it off in dev, where a stable filename is easier to reason about.

---

## Using the generated module

`.forge/assets.ts` exports an `assets` manifest, and one typed icon component plus a glyph-name union per sprite group. A group named `ui` yields
`UiIcon` and `UiIconName`, and `ui-x` yields `UiXIcon`. The config refuses a group key that does not start with a letter, and two keys, such as
`ui-x` and `ui_x`, that yield the same names:

```ts
import { assets, UiIcon, type UiIconName } from "@assets";

assets.path("sprites/ui.svg"); // the hashed public path
```

Pass the union wherever a component is generic over the glyph names it accepts — `Toolbar<MyActions, UiIconName>`. The union is what makes handing a
component a glyph its sprite does not carry a compile error, so prefer it over a bare `string`.

A configured `icons` block also exports `ICON_LINKS`, the head `<link>` set derived from `icons.outputs`. Rendering that array is how the files, the
markup and the Worker's bypass rules stay derived from one list.

---

## Typechecking and testing without a full build

On a fresh clone nothing has written `.forge/assets.ts`, so `@assets` does not resolve and typecheck fails before a single test runs. A full build
closes the hole but pays with the whole toolchain — `tailwindcss`, `esbuild`, optionally `sharp`, and the network for font and remote-sprite
fetches — none of which decides whether TypeScript compiles.

`forge assets gen types` is the cheap half. It needs no toolchain unless the config sets `fonts.emit`, whose faces module it builds in full
with the optional `harfbuzzjs` peer. Make it a precondition of the steps that only need the module to resolve, and keep the full build for
dev and deploy:

```json
{
  "scripts": {
    "build:assets": "forge assets build --minify",
    "dev:assets": "forge assets build",
    "typecheck": "forge assets gen types && bun check",
    "test": "forge assets gen types && bun test"
  }
}
```

The emitted module is shape-identical to a real build; only the values are placeholders, with unhashed logical paths and an empty `viewBox`
([`ASSET_PIPELINE.md`][ap-4b] §4b owns the contract).

Consequences to plan around:

- **A build always wins.** `gen types` keeps an existing build artifact that still fits the config, and rewrites only when the shape stops
  matching — a bundle or a glyph added, a sprite target or prefix renamed. The command prints which it did.
- **Never assert an asset digest or a rendered `viewBox` in a test** — assert the logical name ([`ASSET_PIPELINE.md`][ap-4b] §4b).

---

## Building sprite sheets

A group names its target sheet and lists every file that goes into it. There is no glob — the symbol set is stated, so the generated glyph union
changes only when a human edits the list:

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

**Spread `listForgeUiSpriteSources()` first in any group your forge components draw from.** It returns absolute paths to every forge UI glyph, so a
forge upgrade that adds icons never requires editing a hand-written `node_modules/` path — see [src/ui/README.md][ui-readme].

A bare filename takes its basename as the symbol key; a `{ key, file }` pair names the key itself. The symbol id is `<prefix><key>`, where `prefix`
defaults to `icon-`. A local `path` is read from disk, and a file the config names but disk does not have fails the build — the generated name union
comes from the config, so a skipped symbol would typecheck and render blank.

**A remote `path` is a supply-chain edge, so the build refuses any file under one that does not pin its bytes**: `{ key, file, sha256 }`, with
a full 64-character SHA-256. It also refuses a bare filename under a remote source and a URL that is not `https://`, and a digest that does not
match what the host served fails the build rather than being cached. The fetched bytes land in `node_modules/.cache/forge-assets/sprites`,
named by digest — **never under `publicDir`**, which a build deploys whole and `_headers` serves `immutable` for a year. Pass `cacheDir` to
`buildSprites` to put them somewhere else.

```ts
sources: [{ path: "https://cdn.example.com/icons/", files: [{ key: "arrow", file: "arrow.svg", sha256: "9f64…806a" }] }];
```

A font download pins its bytes the same way, under the same rules:

```ts
fonts: { downloads: [{ url: "https://fonts.example.com/inter.woff2", to: "fonts/inter.woff2", sha256: "06df…c9b3" }] }
```

Each source SVG is normalized on the way in, so an icon set authored at mixed origins still lines up, and a root presentation attribute such as
`fill` or `stroke` becomes one a child can override.

### Choosing which SVGs to trust

Sanitization is an allowlist: it keeps only what an icon draws with and drops every element and attribute it does not know, so `script`,
`foreignObject`, `on*` handlers and an external `href` never reach the sprite. What it writes is always well-formed XML, so one bad icon cannot
break a standalone sprite. The allowlists are `sanitizeSpriteSvg`'s, in `src/ui/assets/build/svg-symbols.ts`.

The kept references decide what an icon can point at. An `href` or `xlink:href` stays only when it names a `#fragment`, so a `use` that points
at another file loses its `href`. A `url()` in any attribute stays only when it names a `#fragment` too.

A cursor's root attributes pass the same check before its `viewBox`, `data-cursor-*` values and presentation attributes are read.

**If an SVG is untrusted or user-supplied, this sanitization is not sufficient.** Run a full DOM-based sanitizer such as DOMPurify before the file
reaches the config. The production CSP remains the primary runtime control.

---

## Placing favicons and PWA icons

One master SVG produces every icon output. The choice that matters is where they land:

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
      { kind: "png", file: "icon-192.png", size: 192, manifest: true },
      { kind: "ico", file: "favicon.ico", sizes: [16, 32, 48], root: true },
      { kind: "manifest", file: "manifest.json" },
    ],
  },
});
```

**`publicPrefix` buys you one Worker rule instead of one per filename**, which is why it is worth setting even for three icons:

```jsonc
"run_worker_first": ["/*", "!/static/*", "!/favicon.ico"]
```

**`root: true` pins one output to the asset root, and `favicon.ico` is the one that needs it.** A browser probes `/favicon.ico` whenever there is no
HTML head to read, and Safari probes `/apple-touch-icon.png` on the same condition. Everything else is reached only through a tag you emit, so its
path is yours to choose.

`favicon.svg` fills every path, circle, ellipse, polygon, polyline and rect with `lightColor`, and with `darkColor` under a dark color scheme. A
master with no `<svg>` root holding content is refused.

A `png` earns a head `<link>` only when it declares a `rel`; one marked `manifest: true` is already declared by the web-app manifest. `sharp` is
loaded only when a `png` or `ico` output is configured, so an icon set of `svg` and `manifest` alone needs no optional peer.

To make an installed app a target of the system share sheet, declare `shareTarget` on `app`. Each name in `params` is the query or form field the
shared title, text or URL arrives in:

```ts
import type { AssetsConfig } from "@y-core/forge/tooling/assets";

const app: NonNullable<AssetsConfig["icons"]>["app"] = {
  name: "My App",
  shortName: "App",
  backgroundColor: "#ffffff",
  shareTarget: { action: "/capture", params: { title: "title", text: "text", url: "url" } },
};
```

The build rejects an `action` that is not a path on your own origin. `method` defaults to `GET`. A `POST` target may also set
`enctype` to `application/x-www-form-urlencoded` or `multipart/form-data`. The route behind `action` is yours to write, and it receives the shared
values as untrusted input.

---

## Baking themed cursors

A `cursors` block turns a directory of cursor SVGs into a `CURSOR_BAKES` export on the generated module —
`Record<cursorKey, Record<themeKey, cssValue>>`, where each value is a complete CSS `cursor` property:

```text
url("data:image/svg+xml,<encoded-svg>") <hx> <hy>, auto
```

Each source declares its own template SVG, so filled arrow cursors and thin snap-indicator cursors can use different wrappers. A template is the
outer wrapper, and receives these placeholders:

| Placeholder | Replaced with |
| --- | --- |
| `{{viewBox}}` | The cursor SVG's `viewBox` value |
| `{{markup}}` | The cursor SVG's sanitized inner geometry |
| `{{signal}}` | The resolved hex for that cursor's `data-cursor-token` in the theme being baked |

`{{signal}}` is the only color placeholder, because the token _name_ varies per cursor. Every fixed color in a template is written as
`cssvar(--name)` instead, which resolves against the theme's tokens — the compiled stylesheet's custom properties plus the `vars` overlay — and is
baked to a hex literal. A token that is missing, or present but unparseable as a color, **throws** rather than baking a black cursor.

`data-cursor-token` and `data-cursor-hotspot` on the cursor SVG's root `<svg>` drive the bake: the token names the custom property `{{signal}}`
resolves, and the hotspot carries `"<x> <y>"` as two non-negative integers; any other hotspot fails the build, naming the cursor and its file. Both
are optional — without a token `{{signal}}` bakes `#000000`, and without a hotspot the cursor anchors at `0 0`.

**Declare a color in `vars` when it is a cursor-only value**, and in CSS when the theme already owns it. A flat string applies to every theme, a
nested record maps theme keys, a `var(--x)` reference is followed as CSS would follow it, and a config value wins over a CSS-declared one of the
same name:

```ts
import type { CursorsConfig } from "@y-core/forge/tooling/assets";

const vars: CursorsConfig["vars"] = {
  "--cursor-outline": "#ffffff",
  "--cursor-shadow": { light: "rgb(0 0 0 / 0.28)", dark: "rgb(0 0 0 / 0.45)" },
};
```

Alpha survives the bake: a resolved color carrying alpha — `rgb(0 0 0 / 0.28)`, `rgba(…, 0.28)`, `oklch(L C H / a)` or `#rrggbbaa` — becomes an
8-digit hex, so one token carries color and opacity with no separate `fill-opacity`. An opaque color bakes to 6 digits.

A token written `light-dark(a, b)` bakes `b` for a theme whose stylesheet block declares `color-scheme: dark`, and `a` for every other theme,
including one that declares no `color-scheme`.

Comment freely in templates and cursor SVGs: XML comments are stripped before `cssvar()` resolution, so they never reach the data URI and a
commented-out `cssvar(--x)` neither resolves nor throws. Stripping also removes a hazard: a `--` inside a comment is ill-formed XML, and browsers
drop the whole cursor image without reporting an error.

---

## Rasterizing an SVG for non-vector surfaces

`rasters` is for the places a vector will not do, such as an email signature:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({ rasters: [{ from: "src/svg/logo-lockup.svg", to: "email/logo@2x.png", width: 630 }] });
```

Give `width`, `height`, or both; an entry with neither is rejected by the schema. Set one and the other follows the source's intrinsic ratio, so a
non-square lockup scales rather than squashes. Raster outputs are **not** content-hashed and never enter the manifest — like `copy`, because a URL
pasted into a mail client has to keep working. `currentColor` is not substituted, so give the source an explicit fill.

---

## Converting an SVG to drawable paths

`marks` converts an SVG into the paths a renderer draws, so a Worker never parses XML to put a logo on a page. Its output is what
`@y-core/forge/render/pdf` takes as a letterhead's mark:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";

export const assetsConfig = defineAssetsConfig({ marks: [{ from: "src/svg/logo-lockup.svg", to: "marks/letterhead.json" }] });
```

The artifact carries the source's `viewBox` as its coordinate space and one entry per shape, each with its commands and its paint as device-RGB
fractions. `<path>`, `<circle>`, `<ellipse>`, `<rect>` and `<polygon>` convert; **every curve comes out cubic**, because that is the only curve
PDF's own operators draw.

Some inputs are refused by name rather than converted badly: an elliptical arc (`A`) — export the mark with its arcs flattened; a color written
as anything but `#rgb` or `#rrggbb`; a `stroke-width` with a unit, such as `1.5px`, or one that is not a number; a coordinate that is not a finite
number, such as `1e999`; and an SVG declaring neither a `viewBox` nor a width and height, or one whose `viewBox`, width or height is not above 0,
which has no coordinate space to scale out of.

---

## Driving the pipeline from your own code

Pair `loadConfig` with `buildAll` to run the pipeline outside the CLI:

```ts
import { buildAll, loadConfig } from "@y-core/forge/tooling/assets";

const config = await loadConfig({ root: process.cwd(), env: process.env });
await buildAll(config, { minify: true, assetsPath: "src/generated/assets.ts" });
```

`root` is required. `configPath` resolves against `root`, and an omitted `configPath` is `config/assets.config.ts`. `env` is the source that
`createBuildEnvRef()` and `createBuildFlagRef()` read; it defaults to an empty record rather than to `process.env`, so a caller states what the
build may see.

**The paths the config reads from come back absolute.** A CSS `input`, a bundle `entry`, a copy, raster, font subset or mark `from`, and a
local sprite or cursor source are resolved against `root`, so a build run from a
subdirectory reads the tree `--root` names rather than its own working directory; an already-absolute path — what `listForgeUiSpriteSources()`
returns — and a remote sprite source are left alone. The directories `paths.sourceDir`, `paths.publicDir`, `icons.outDir` and `site.outDir` come
back absolute too. An output path inside the asset tree — a CSS `output`, a bundle `outdir`, a raster or mark `to` — stays relative to `publicDir`.

Each stage is also exported on its own, taking its own slice of the config rather than the whole config
([`ASSET_PIPELINE.md`][ap-2a] §2a). `createAssetsCommands` returns the `forge assets` subtree, for registering inside a CLI of your own.

For a watch loop, `hashFile` plus `loadState`/`hasChanged`/`markBuilt`/`saveState` track per-file hashes against a state file **you** name. Nothing
in the pipeline calls them, and forge keeps no watch state of its own ([`ASSET_PIPELINE.md`][ap-2b] §2b).

---

## Serving assets without the Worker

The `publicPrefix` rule and every icon rule carry the request-independent security headers, so a file can skip the Worker without losing
them. Pass the options your app gives `createSecurityHeaders`, so both read from one value:

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";
import { securityHeaders } from "../src/security-headers";

export const assetsConfig = defineAssetsConfig({ securityHeaders /* , paths, css, js … */ });
```

```text
/assets/*
  strict-transport-security: max-age=63072000; includeSubDomains; preload
  x-content-type-options: nosniff
  cross-origin-resource-policy: same-origin
  content-security-policy: default-src 'none'; frame-ancestors 'none'; sandbox

/assets/css/app.abc12345.css
  Cache-Control: public, max-age=31536000, immutable
```

A hashed file's own rule sets `Cache-Control` alone, because Cloudflare applies every matching rule and comma-joins a header that two of them set.

Then exclude the prefix from the Worker:

```jsonc
"run_worker_first": ["/*", "!/assets/*", "!/static/*", "!/favicon.ico"]
```

Left out, `securityHeaders` is forge's defaults, so `hsts` and `crossOriginResourcePolicy` are the options that change these lines. The page's CSP
never reaches a file: a script or stylesheet takes its policy from the document that loads it. The fixed policy above stops one thing — an SVG
opened as a page running script. **It also applies to a dedicated worker loaded from the prefix**, whose script takes its CSP from its own
response, so such a worker can fetch nothing; serve it from outside the prefix, as `/sw.js` is.

---

## Gotchas

**Generated directories are cleaned on every run**, so never keep a hand-authored file beside generated output: `buildJS` removes its own bundles'
outputs and the `chunks/` directory in each `outdir`, and `buildCSS` and `buildSprites` remove the files matching their own output stem.

**`_headers` is written wholesale**, beside `publicDir` and truncated on every build, so a second writer cannot add a rule to it — the generated
`robots.txt` and `sitemap.xml` included. Icons are revalidated rather than pinned, because their filenames are not content-hashed.

**A missing optional peer fails with a sentence, not a resolution stack trace.** `sharp` and `esbuild` are imported only when the config asks for
what they do, and the error names the config key that demanded the package, the package, and the command that installs it:

```text
[forge-assets] icons.outputs asks for a rasterized PNG, which needs the optional peer "sharp". Install it: bun add -d sharp
```

A peer that is installed but fails as it loads, such as a `sharp` built for another platform, is not reported as missing: the error names the
config key and the peer, and carries the load error's own message instead of the install command.

**Output paths are contained; local source paths are not.** `joinWithinBase` throws when a config-supplied output path resolves outside the asset
root, or `fonts.emit.to` outside the root, while a local read is deliberately unrestricted. **A remote read is not**: the build refuses a font
`url` or a remote sprite source that is not `https://` or pins no full SHA-256, and it re-verifies a cached copy against that digest on every
build.

---

## See also

- [`@y-core/forge/assets`][assets-readme] — the two request-time lookups the generated module calls, and the only asset code a Worker may import
- [`@y-core/forge/tooling/cli`][cli-readme] — the command framework `createAssetsCommands` builds on
- [`@y-core/forge/render/pdf`][pdf-fonts] — the font subsets and emitted faces that `fonts.subsets` and `fonts.emit` build
- [`src/ui/README.md`][ui-readme] — `listForgeUiSpriteSources`, `buildCursors` and the rest of the compute half this namespace orchestrates
- [`ASSET_PIPELINE.md`][ap-1] §1, §2 and §4 — the rulings behind the config, the pipeline and the generated module

[ap-1]: ../../../docs/ASSET_PIPELINE.md#1-declaring-the-assets-config
[ap-2a]: ../../../docs/ASSET_PIPELINE.md#2a-build-functions--orchestration
[ap-2b]: ../../../docs/ASSET_PIPELINE.md#2b-hash-and-change-detection
[ap-4b]: ../../../docs/ASSET_PIPELINE.md#4b-build-and-types-artifacts-are-shape-identical
[assets-readme]: ../../assets/README.md
[cli-readme]: ../cli/README.md
[pdf-fonts]: ../../render/pdf/README.md#choosing-fonts
[site-readme]: ../../site/README.md
[ui-readme]: ../../ui/README.md
