---
title: Stylesheets and glyphs
description: "How to import forge's stylesheets, pick and author a color scheme, override component styling, and read forge's icon glyphs."
audience: consumer
---

# `@y-core/forge/ui/assets`

You paint forge's components with the stylesheets under `ui/assets/css/*.css`, and read forge's icon glyphs from this subpath.

```ts
import { forgeUiIconNames, parseSpriteGlyphs } from "@y-core/forge/ui/assets";
```

## Getting started

In your app's stylesheet, import forge and name your sources, relative to that file:

```css
@import "@y-core/forge/ui/assets/css/tailwind.css";
@source "../src";
```

A file no `@source` names gets no CSS. Setting `design` on `createCloudflareWorkerSteps` adds `validate-css-coverage`, which names the missing line.

## Import forge's stylesheet one way only

To pass Tailwind options such as a prefix, write `@import "tailwindcss" source(none) prefix(tw);` followed by
`@import "@y-core/forge/ui/assets/css/forge.css";` instead. Never import Tailwind twice. Another namespace's markup is scanned through its own
`sources.css`, such as `@import "@y-core/forge/render/htmx/sources.css";`.

## Pick a color scheme and a shape

Import `theme-stone.css`, `theme-gray.css` or `theme-slate.css` after `forge.css` to replace the default `theme-neutral.css`, and
`shape-compact.css` for the compact shape. `:root { --elevation: 0; }` gives a flat theme.

## Write a scheme or re-point a token

A scheme file re-declares the gray scale's steps as `oklch()` values in one `:root` block, with `light-dark()` for a step that differs by mode. To
re-point one token, declare it in a single place, such as `--primary` for a brand hue. Use the `--status-*` tokens for status colors. To generate a
scheme, use [`ui/contracts/theme`](../contracts/theme/README.md).

## Name a new scale step or font face

```css
@theme {
  --text-size-hero: 3.5rem;
  --font-face-display: "Literata", serif;
}
```

Use the `--text-size-*` and `--font-face-*` roots, never `--text-*` or `--font-*`, or `cn` drops the class against a color or weight.

## Style rendered markdown

Import `@y-core/forge/ui/assets/css/markdown.css` after forge, and wrap [`render/markdown`](../../render/markdown/README.md)'s output in
`<article class="markdown">`. Override it through the `--markdown-*` properties. To keep your overrides in a layer, import it with `layer(app)`.

## Override a component's own styling

Pass a utility at the call site, as in `<Dialog class="max-w-sm">`. Put your own rules in `@layer app;`, declared after the forge imports.

## Retime or remove open and close motion

Set `--forge-motion-enter` and `--forge-motion-exit` on `:root`, or put `transition-none` or `duration-*` on one component. A custom
`transition-property` lists `display` and `overlay` with `transition-discrete`.

## Get dark mode

Components follow `.dark` on `<html>`, and so do your `dark:` utilities. To use `prefers-color-scheme` instead, re-declare
`@custom-variant dark` after the forge imports.

## Add forge's glyphs to your sprite build

Add `listForgeUiSpriteSources()` from [`ui/assets/build`](./build/README.md) to your sprite's sources. Validate an outside glyph name against
`forgeUiIconNames`.

## Read a glyph's markup at runtime

```ts
import { parseSpriteGlyphs } from "@y-core/forge/ui/assets";

const sprite = await env.ASSETS.fetch(new URL(assets.path("sprites/ui.svg"), request.url));
const glyphs = parseSpriteGlyphs(sprite.ok ? await sprite.text() : "");
```

`loadSpriteGlyphs(url)` reads a sprite on another origin; pass an absolute URL, and guard on an empty map.

## See also

- [`UI_CLASS_COMPOSITION.md`](../../../docs/UI_CLASS_COMPOSITION.md) — the scheme and layer contract.
