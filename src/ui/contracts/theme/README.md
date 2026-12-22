---
title: Color scheme generation
description: "How to generate a forge color scheme from dials, write it as a theme file, and measure its contrast against the pairs forge audits."
audience: consumer
---

# `@y-core/forge/ui/contracts/theme`

You generate a forge color scheme from dials and measure its contrast against the pairs forge's gate audits.

```ts
import { buildTheme, formatSchemeCss } from "@y-core/forge/ui/contracts/theme";
```

## Getting started

```ts
import { buildTheme, formatSchemeCss, listLiveRatios } from "@y-core/forge/ui/contracts/theme";

const dials = { accentHue: 160 };
const theme = buildTheme(dials);
const css = formatSchemeCss(theme, dials);
const ratios = listLiveRatios(theme);
```

Save `css` as a theme file and import it after `forge.css`.

## Share or measure a scheme

`formatDialQuery(dials)` encodes the dials as a query string; clamp each dial to its range in `DIALS`. `computeContrastRatio(a, b)` measures two
`#rrggbb` colors, and `CONTRAST_PAIRS` lists the pairs the gate audits.

## See also

- [`THEME_GENERATION.md`](../../../../docs/THEME_GENERATION.md) — the dial model and the contrast audit.
