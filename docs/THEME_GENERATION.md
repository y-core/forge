---
title: Theme Generation Contracts
description: "The dial model a generated color scheme is produced from, the emission contract, and the contrast-audit data the gate and a customizer both consume."
audience: consumer
defers:
  - src/ui/contracts/theme/theme-contract.ts
  - src/ui/contracts/theme/color.ts
  - src/ui/contracts/theme/contrast-pairs.ts
  - src/ui/contracts/theme/contrast-accepted.ts
  - config/steps.config.ts
  - docs/UI_CLASS_COMPOSITION.md
---

# Theme generation contracts

## 1. One declaration, three consumers

**The theme data lives in `ui/contracts/theme`, a leaf, because three readers that cannot see each other consume it.** They are a customizer's
Worker page, the browser scope that repaints it, and the gate. A copied value drifts silently, so the gate imports the data into
`config/steps.config.ts` rather than re-declaring it.

### 1a. The dial declaration and its units

**A dial is one row of `DIALS`**, which carries its field, query parameter, range, step, fallback and unit, so adding a dial is a data edit. A
dial's label and grouping are a customizer's copy, declared in its own app.

**A chroma dial carries thousandths.** A reader who takes the dial value for the OKLCh chroma is off by a factor of a thousand, and the scheme still
renders.

### 1b. The query string is the whole state

**Every dial travels in the query string**, so a loader needs no storage, cookie, session or pre-paint script
([`UI_CLIENT_RUNTIME.md` §2b](./UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention)), and a scheme is a shareable link. `formatDialQuery`
returns the link as a string and never navigates, so a drag costs no history entry and no request.

### 1c. Presets: fitted aliases, not a second source

- **The preset parameter is input-only, and an explicit dial beside it wins**, so no state has two spellings.
- **Picking a preset is a command that writes both gray dials, not a binding**, so the picker holds no state of its own.
- **The current preset is derived by matching the dials against `SCHEME_PRESETS`, never stored.**

The preset values are fitted to the shipped scheme files, and `src/ui/contracts/theme/color.test.ts` re-derives the fit.

### 1d. Shape tokens are not a scheme

<!-- rule:forge-theme-scheme-no-shape --> The contrast audit treats every `theme-*.css` outside the declared token files as color steps and nothing
else (§3a). A radius in one would either be restated by every scheme or hand the audit a token it cannot measure. The shape tokens are declared
once in `theme-base.css`; `src/ui/core/shape-radius.test.ts` owns the raw spellings `ui` does not use.

**The alternate shape file ships as proof, not as a catalog.** `shape-compact.css` re-declares the shape tokens after `forge.css`, and its name does
not start with `theme-`, the prefix the audit reads as a scheme. `--elevation` scales the `--shadow-*` lengths and not the focus ring, so a flat
shape keeps it.

**`border-field` is an `@utility`, not a theme token**, because a `--border-width-*` token would compile to a `border-*` utility, a namespace
[`UI_CLASS_COMPOSITION.md` §2f](./UI_CLASS_COMPOSITION.md#2f-a-reserved-root-separates-two-concerns) names as overloaded.

**`SHAPE_PROPERTIES` owns which shape tokens a dial drives.** `--radius-selector`, `--border-width` and `--elevation` are not dialled, because each
is a look a shape file chooses rather than a quantity for a slider.

## 2. Building a theme from the dials

### 2a. Dials to both families in both modes

**Each step is kept in two representations**: the OKLCh string a scheme file declares, and the byte-quantized sRGB that ratios and swatches are
computed from. That sRGB value is the color a reader sees.

**Every emitted coordinate is gamut-mapped, and its chroma is truncated, never rounded up, to the printed places.** A chroma rounded up can
leave the gamut, and the browser's clip then paints a color a byte off the readout.

### 2b. One OKLab conversion, two gamut policies

**`src/ui/contracts/theme/color.ts` owns the conversion and the chroma-reducing gamut map**, and `ui/assets/build` and the gate import them. A third
copy is where the readers would drift while every test passed.

<!-- rule:forge-theme-contract-leaf --> A leaf may be imported by every namespace and imports none, so it is the only one of those involved that can
hold the shared function.

**The gate clips per channel instead, because a browser clips**, and a conformance measurement is valid only when it matches what is painted.
`src/tooling/gate/checks/color.test.ts` pins both policies and the gamma-encoded compositing of a translucent foreground. That compositing models
the engine, so a pair passing only by a rounding margin passes on the model, not on every screen.

### 2c. The emitter meets the declaration contract

**The generator is held to [`UI_CLASS_COMPOSITION.md` §2](./UI_CLASS_COMPOSITION.md#2-color-scheme-declaration-contract), not exempted from it.**
`--accent-contrast` is derived from the audit's own `ACCENT_CONTRAST` side, so the steps the file declares are the steps the live measurement reads.

**Shape is emitted as a second block only once a dial moves it off `theme-base.css`**, so the scheme block stays color steps alone (§1d).
`src/ui/contracts/theme/theme-contract.test.ts` pins the block's units and fallbacks.

### 2d. No generated color reaches markup

**A page showing a generated scheme paints it through CSSOM**, because
[`UI_SSR_COMPONENTS.md` §1a](./UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes) drops `style`. Its server markup carries the
preview's structure and the keys the painter writes into, and the color arrives once the scope resumes.

## 3. Contrast audit contract

### 3a. Audited pairs and criteria

**Every pair forge measures is one row of `contrast-pairs.ts`**, recording the token, its role, its step, each side and the WCAG criterion whose
floor applies. `config/steps.config.ts` hands that list to the contrast step, which owns what it asserts
([`SOURCE_OF_TRUTH.md` §2b](./SOURCE_OF_TRUTH.md#2b-checks-own-the-rules-they-enforce)).

**A foreground may record its opacity, and is measured composited over its background** (§2b). A translucent background is refused, because it has
no single color without the surface beneath. A fade that `validate-faded-text` judges
([`UI_DESIGN_GUIDANCE.md` §4b](./UI_DESIGN_GUIDANCE.md#4b-what-a-rule-reads-picks-its-mechanism)) is held only when an audited foreground carries
that color at that alpha.

<!-- rule:forge-contrast-refuses-empty --> This keeps a deleted audit from being mistaken for a satisfied one.

### 3b. Exemptions are recorded, not omitted

A pair no criterion binds is a row of `contrast-accepted.ts`, with its pinned value per mode, its worst-case ratio and its reason.

- <!-- rule:forge-contrast-exemption-reason --> An exemption is a decision, and one with no stated reason cannot be reviewed.
- **The pinned value is checked against the stylesheet**, so a changed step invalidates the exemption rather than leaving a stale claim.
- **A pair is audited or accepted, with no third state**: a pair in neither list is one nobody decided about.

### 3c. The live readout reuses the audit

**`listLiveRatios` measures the gate's pairs from the same declaration**, and both compare the unrounded ratio, so a pair that fails by less than
the displayed rounding fails on both sides. Only pairs whose two sides are steps of a generated scale can be measured live, and `listScalePairs`
draws that boundary in data.

### 3d. Focus rings read against their surface

**The audit measures `--ring` against `--muted`**, the surface an untoned control's ring sits on. On a solid fill the inset ring reads against the
fill, where `--ring` fails every floor. **The remedy is per appearance, not a second audited row**: each appearance in
`src/ui/core/utils/tone.ts` names its own `--focus-ring`. A ring-on-fill pair resolves through the semantic layer, outside the generated scales §3c
can measure.

## 4. A status hue holds its fill

**A status hue's solid fill is held across modes; only its text step flips**, the shape the accent ramp already has. A step light enough to read as
text on a dark page is a pale slab as a fill. `--tone` and `--tone-text` therefore resolve to different tokens for every intent, `warning` included.
A held fill differs between modes by a contrast nudge at most, and the contrast step proves each held value clears its floor in both modes.

**Each intent's fill, `-foreground` and `-text` tokens mirror primary**, because the status tokens are fills
([`04-color.md` §7a](../src/ui/design/reference/04-color.md#7a-the-ownership-split)). No status pair is live-measured, so the contrast step is the
only detector of a regression here.

**Success is one hue**: the emerald ramp carries every success step, and no green step serves a status.
