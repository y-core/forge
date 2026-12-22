---
title: Sprite and cursor builders
description: "How to compute forge's UI assets at build time: the glyph sources for a sprite, sanitized sprite symbols and themed cursor values."
audience: consumer
---

# `@y-core/forge/ui/assets/build`

You compute forge's sprite glyphs and themed cursors from a build script; never import this subpath from Worker code.

```ts
import { listForgeUiSpriteSources } from "@y-core/forge/ui/assets/build";
```

## Getting started

```ts
import { defineAssetsConfig } from "@y-core/forge/tooling/assets";
import { listForgeUiSpriteSources } from "@y-core/forge/ui/assets/build";

export const assetsConfig = defineAssetsConfig({
  sprites: { ui: { target: "sprites/ui.svg", sources: listForgeUiSpriteSources() } },
});
```

## Assemble a sprite or bake a cursor

`convertSvgToSymbol` and `sanitizeSpriteSvg` take SVGs you already trust. `readThemeTokens`, `resolveToken` and `buildCursors` turn compiled CSS
into themed `cursor` values.

## See also

- [`src/tooling/assets/README.md`](../../../tooling/assets/README.md) — the asset pipeline that calls these builders.
