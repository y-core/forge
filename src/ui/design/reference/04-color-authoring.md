---
title: Color Scale Authoring
description: "What a scale step means, and how to author twelve for a brand hue so they survive the semantic mapping written against them."
---

# Color scale authoring

Read this file when a brief brings a brand hue or a per-mode value has to change; picking a pair is [`04-color.md`](./04-color.md)'s.

## 1. The scale, and what a step means

### 1a. Tokens name steps; steps hold values

A semantic token names a **step**, and the step holds one value for both modes:

```css
--muted-foreground: var(--gray-11);
--gray-11: light-dark(oklch(50.32% 0 0), oklch(76.99% 0 0));
```

There is no `.dark` block (`forge-theme-dark-one-site`, `UI_CLASS_COMPOSITION.md` §2).

### 1b. The scale positions and their published roles

The numbering and every step's **lightness** are Radix's twelve-step scale. Radix publishes a role per position:

| Step | Role | Step | Role |
| --- | --- | --- | --- |
| 1 | App background | 7 | UI element border and focus rings |
| 2 | Subtle background | 8 | Hovered UI element border |
| 3 | UI element background | 9 | Solid backgrounds |
| 4 | Hovered UI element background | 10 | Hovered solid backgrounds |
| 5 | Active or selected UI element background | 11 | Low-contrast text |
| 6 | Subtle borders and separators | 12 | High-contrast text |

The table is Radix's vocabulary, not forge's mapping, which departs at the borders ([`04-color.md`](./04-color.md) §1c); `theme-base.css` owns the
mapping. **Steps 1 and 2 swap in the light branch only**, so `--card` is lighter than `--background` and forge's cards read as raised.

### 1c. The namespaces the scale runs in

- `--gray-1` … `--gray-12`: every neutral surface, border and text color.
- `--black-a1` … `--black-a12` and `--white-a1` … `--white-a12`: absolute alphas, declared once because a scrim darkens whatever is behind it in
  both modes.
- `--accent-1` … `--accent-12` and `--accent-contrast`: the accent ramp that `--primary` reads. An app supplies its brand by authoring this ramp
  (§2), or by re-pointing `--primary` alone.
- `--red-*`, `--blue-*`, `--emerald-*` and `--yellow-*`, each with a `-contrast` foreground for its step 9: the fixed status hues.

Why a step 9 fill is held across modes, with step 11 carrying the hue as text, is `THEME_GENERATION.md` §4's. `--yellow-contrast` stays near-black,
because near-white does not clear `--yellow-9`.

### 1d. Overriding a per-mode value on the step

<!-- rule:forge-ui-color-scale-override-step --> The token is declared once, so overriding it sets both modes; the light mode keeps working and only
the dark half goes wrong, silently.

## 2. Authoring a scale for a brand hue

The steps are operands of a mapping `theme-base.css` has already written, so a value is right only when it survives that mapping.

### 2a. Author in a space that carries lightness

<!-- rule:forge-ui-color-ramp-author-lightness --> Every repair here moves one step's lightness and nothing else, which a notation that entangles
lightness with hue cannot express.

### 2b. Tinting the ends and the middle

- <!-- rule:forge-ui-color-ramp-author-endpoint-tint --> A scale that bleaches its ends spends the brand on steps nobody looks at, and publishes a
  gray page.
- <!-- rule:forge-ui-color-ramp-author-tinted-neutrals --> The tint is the only thing that separates the shipped schemes, whose lightnesses are one
  decision.

### 2c. How far a scheme leans

A neutral under a saturated accent only leans toward it, while a scheme that carries the identity alone leans further. Forge's tinted schemes take
the second case, because the shipped accent is a placeholder. Lightness sets nearly every contrast measurement, so moving hue and chroma shifts
ratios by hundredths. `SCHEME_PRESETS` in `src/ui/contracts/theme/theme-contract.ts` holds each scheme's dial, and `color.test.ts` beside it
rebuilds every shipped scheme from it.

### 2d. Measuring the authored scale

<!-- rule:forge-ui-color-ramp-author-audit-pairs --> Draining chroma fixes the one pair and turns the brand scale gray everywhere else, so a local
failure becomes a global one.

## 3. Sources of the scheme values

### 3a. Radix lightness, Tailwind chroma and hue

**Radix Colors** (`@radix-ui/colors` 3.0.0, MIT) supplies the lightness of every step and every value in `theme-neutral.css`, its `gray` with the
light-mode 1↔2 swap. **Tailwind CSS** supplies the chroma and hue of `theme-stone.css`, `theme-gray.css` and `theme-slate.css`, resampled at each
Radix lightness. The fixed status hues resolve through the color variables of the consuming app's Tailwind build, so forge copies no value for them.

<!-- rule:forge-ui-no-color-package --> A copied value changes only with a release, and a package would resolve through `node_modules`, the
fragility the `@source` comment in `forge.css` records.
