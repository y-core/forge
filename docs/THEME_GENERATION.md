---
title: Theme Generation Contracts
description: "The dial model a generated color scheme is produced from, the emission contract, and the contrast-audit data the gate and a customizer both consume."
audience: consumer
---

# Theme generation contracts

> Owns the shared data a color scheme is _generated_ and _audited_ against: the dials a scheme is produced from, the pipeline that turns them into
> a scheme file, and the audited pair list the verification gate and a customizer read from one declaration. Forge ships the generator and no
> customizer page; the demonstrator, forge-starter, carries the customizer that consumes it.
>
> It does not own how a scheme file is _declared_ — that is [`UI_CLASS_COMPOSITION.md`][ucc-2] §2.
>
> Reader: a contributor who changes the scheme generator or the contrast audit, or who builds a customizer on them.
>
> Defers to: `src/ui/contracts/theme/theme-contract.ts`, `src/ui/contracts/theme/color.ts`, `src/ui/contracts/theme/contrast-pairs.ts` and
> `src/ui/contracts/theme/contrast-accepted.ts` for every value; `config/steps.config.ts` for the gate's configuration.

---

## 0. Quick Reference

- §1 One declaration, three consumers: why this data sits in `ui/contracts` rather than beside any one reader
- §1a The dial declaration and its units: what `DIALS` owns, and the one unit convention a reader cannot derive
- §1b The query string is the whole state: no storage, and therefore no second pre-paint script
- §1c Presets: fitted aliases, not a second source: input-only parameter, explicit dial wins, and a command rather than a binding
- §1d Shape tokens are not a scheme: the non-color tokens, where they are declared, and why a scheme file never carries one
- §2 Building a theme from the dials: from the dials to a complete scheme
- §2a Dials to both families in both modes: what `buildTheme` produces and why two representations are kept
- §2b One OKLab conversion, two gamut policies: who owns the arithmetic, and why the gate clips where the generator reduces chroma
- §2c The emitter meets the declaration contract: one declaration site per step, and standalone-completeness
- §2d No generated color reaches markup: the CSP constraint that forces CSSOM painting
- §3 Contrast audit contract: the pair list forge measures itself against
- §3a Audited pairs and criteria: the declaration the gate consumes, and what a pair records
- §3b Exemptions are recorded, not omitted: a mandatory reason, a pinned value, and no third state
- §3c The live readout reuses the audit: why `listLiveRatios` measures the same pairs, and what it cannot measure
- §3d Focus rings read against their surface: the audited row, the fill the gray step fails, and why the choice is per-appearance
- §4 A status hue holds its fill: the accent ramp's shape applied to the status intents
- §4a One value cannot be fill and text: the defect the hold fixes, and what flips instead
- §4b The token set per intent: the naming that follows, and the rows the audit gains
- §4c Success unifies on emerald: one hue per intent

---

## 1. One declaration, three consumers

The theme data has three readers that cannot see each other: a customizer's Worker-side page, the browser scope that repaints it, and the
verification gate that runs in neither. Forge ships the gate's reader and neither half of the customizer, which forge-starter carries with its own
copy, scope names and DOM keys. A value duplicated across them drifts silently — the page keeps rendering, the browser keeps painting, and only the
number a reader is shown becomes wrong.

That is the argument [`STATE_ATTRIBUTES.md`][sa-1] §1 makes for state attributes, applied to a third reader. The data therefore lives in
`ui/contracts`, which is a leaf namespace ([`NAMESPACES.md`][n-4a] §4a), and the gate reaches it by importing it into
`config/steps.config.ts` rather than by re-declaring it.

**Nothing in this document enumerates a dial, a pair, or a ramp.** The declaring modules named in the blockquote above are authoritative over any
prose here; [`SOURCE_OF_TRUTH.md`][sot-2d] §2d registers the dial contract and the contrast pairs and exemptions among them.

### 1a. The dial declaration and its units

**A dial is declared once, in `DIALS`, and carries its value's whole contract**: its field, query parameter, range, step, fallback and unit. So
`formatDialQuery`, `buildTheme` and a customizer's loader, sliders and browser scope all read one row, and adding a dial is a data edit rather than
a change in each of them. A dial's label and grouping are a customizer's copy, declared in its own app.

**One unit convention is not derivable and is therefore stated: a chroma dial carries thousandths.** A dial steps in whole numbers, and
`buildTheme` divides on the way in. A reader who assumes the dial value is the OKLCh chroma is out by three orders of magnitude, and the scheme
still renders.

### 1b. The query string is the whole state

**Every dial travels in the query string, so a loader needs nothing else.** Each dial declares its own parameter and `formatDialQuery` writes all of
them, an absent or non-finite value as the dial's fallback. A loader that reads the dials from the query string alone needs no storage, no cookie
and no server-side session. A scheme is therefore a link: sharing one is sharing the URL, and reloading is reproducing it exactly.

**This is why a customizer built on it needs no pre-paint script**: [`UI_CLIENT_RUNTIME.md`][ucr-2b] §2b reserves one for state the server cannot
know, and every dial arrives in the request.

**Nothing in the contract navigates.** `formatDialQuery` returns the equivalent link as a string, so a browser half can repaint in place and
_publish_ that link rather than write it into the address bar — a drag then costs no history entry and no request.

### 1c. Presets: fitted aliases, not a second source

A shipped scheme is reproducible from two gray dials, and a preset is that pair under a name. These properties keep the alias from becoming a second
source of truth:

- **The preset parameter is input-only, and an explicit dial beside it wins**, so no state can be expressed two ways at once.
- **Picking a preset is a command, not a binding.** A pick fires a scope action that writes both dials; the painter then reacts as it does to a
  drag. A binding would make the picker a second holder of the scheme's state.
- **Which preset the dials name is derived, never stored**, by matching the two gray dials against `SCHEME_PRESETS`, so a picker never names
  `slate` beside dials that have drifted off it.

**The preset values are fitted to the shipped scheme files, not transcribed from them**, and the fit is re-derived against those files by
`src/ui/contracts/theme/color.test.ts` rather than asserted here.

### 1d. Shape tokens are not a scheme

<!-- rule:forge-theme-scheme-no-shape --> The shape tokens — the radii, the control heights, `--border-width` and `--elevation` — are declared once
in `theme-base.css`, and every component reads them through the bridged utilities (`rounded-field`, `h-control-*`, `border-field` and their kin)
rather than a raw Tailwind size. `src/ui/core/shape-radius.test.ts` owns the list of raw spellings that a `ui` source shall not use.

**`--elevation` multiplies every length in the `--shadow-*` scale**, which is how a shape file reaches a scale that stays in `@theme inline`: `0`
paints no elevation and `1` is the default. The focus ring is an `inset-ring` outside that scale, so a flat shape keeps it.

**Why not a scheme file**: the contrast audit walks every `theme-*.css` that is not a declared token file on the assumption that it holds color
steps and nothing else (§3a), so a radius in one would either be restated by every scheme or hand the audit a token it cannot measure.

**The alternate ships as proof, not as a catalog.** `shape-compact.css` re-declares exactly those tokens and is imported after `forge.css`,
the same cascade a scheme uses. Its name deliberately does not start with `theme-`, which is the prefix the audit takes as "a scheme".

**`border-field` is an `@utility`, not a theme token.** A `--border-width-*` token would compile to a `border-*` utility, the namespace
[`UI_CLASS_COMPOSITION.md`][ucc-2f] §2f names as overloaded between color and width, so the width recipe is declared as a static utility in
`forge-ui.css` where `cn` reads its compiled signature unambiguously.

**The shape dials in `DIALS` drive these tokens directly**, as `--radius` is (§2c); `SHAPE_PROPERTIES` and `listShapeVars` own which are dialled.
`--radius-selector`, `--border-width` and `--elevation` are not, because each is a look a shape file chooses rather than a quantity a slider should
move.

---

## 2. Building a theme from the dials

### 2a. Dials to both families in both modes

`buildTheme` produces both families, in both modes, from the dials alone. The fixed half of a scale is a per-step lightness with a chroma shape over
it (`src/ui/contracts/theme/color.ts`); the dials supply the hue and the peak chroma the shape is scaled by, which is what makes a scheme a handful
of dial numbers rather than a written-out palette.

**Each step is kept in two representations, and the second is not redundant.** The OKLCh string is what a scheme file declares
([`UI_CLASS_COMPOSITION.md`][ucc-2a] §2a); the byte-quantized sRGB value beside it is what the contrast ratios and the preview swatches are computed
in, because that is the color a reader is shown. Deriving one from the other at measurement time would measure a color no display paints.

**Every emitted coordinate is gamut-mapped**, for the same reason: an audited ratio is meant to describe the color that renders. **Its chroma is
then cut toward zero to the places the file prints, never rounded up, and the sRGB value is measured from that printed coordinate.** A chroma
rounded up can leave the gamut it was mapped to, and a browser clips it where the generator would reduce chroma (§2b), so the readout would describe
a color a byte off what renders.

### 2b. One OKLab conversion, two gamut policies

**`src/ui/contracts/theme/color.ts` owns the arithmetic** — `convertOklabToLinearSrgb` and the `applySrgbGamma` transfer function, both `@public`.
`src/ui/assets/build/color.ts` and the gate's `src/tooling/gate/checks/color.ts` import them; a third copy is where the three would drift
apart while every test kept passing.

<!-- rule:forge-theme-contract-leaf --> **The direction is forced, not chosen.** `ui/contracts/theme` is a LEAF namespace, and LEAF constrains
_outgoing_ edges only: other namespaces can import it, and it imports from none. That leaves it as the only namespace of those involved that can
hold the shared function, which `@y-core/forge/ui/contracts/theme` publishes.

**Both gamut policies exist, and only one of them is a policy of its own.** Reducing chroma at constant lightness and hue, as CSS Color 4 specifies,
is what any emitted coordinate needs, so it lives once in `convertToSrgbGamut` beside the arithmetic; `ui/assets/build`'s `convertOklchToSrgb`
composes over it and converts the mapped coordinate rather than restating the bisection. The gate's `convertOklchToPaintedHex` **clips per
channel**, because a browser clips and a conformance measurement is valid only when it matches what is painted. That is the one separate policy.
`src/tooling/gate/checks/color.test.ts` pins both: the two agree on the conversion, and `convertOklchToPaintedHex(0.505, 0.213, 27.518)` is asserted
to be `#c10007` and explicitly _not_ the chroma-reduced `#bf000f`.

**A translucent foreground is blended the way a browser composites it, and the result is a model rather than a pixel match.** The gate's
`computeCompositeColor` blends in gamma-encoded sRGB, not in linear light, and `color.test.ts` pins that. An engine rounds an opacity layer on its
own terms, so a painted pixel can differ slightly from the gate's figure; a pair that passes only by that margin passes on the model, not on every
screen.

### 2c. The emitter meets the declaration contract

**The generator is held to the declaration contract rather than exempted from it.** [`UI_CLASS_COMPOSITION.md`][ucc-2] §2 owns both halves — one
declaration site per step, and standalone-completeness — and what is local here is how the emitter satisfies them: a step whose two modes agree
collapses to a bare value and every other step is wrapped, and `--accent-contrast` is **derived from the audit's own `ACCENT_CONTRAST` side** rather
than written out, so the steps the file declares are provably the ones the live measurement reads.

**The corner radius is driven directly rather than through a scale**, because it is not a color and has no scale of steps; it is a dial whose whole
output is one custom property.

**Shape is emitted as a second block, under its own comment, and only once a dial moves it off `theme-base.css`**, so the scheme block stays color
steps alone (§1d) and a block restating the default never shadows it. **The block is written in `theme-base.css`'s own units** — control heights in
rem, each radius as an offset from `--radius`, which heads the block so the radii follow the previewed corner rather than the app's.

### 2d. No generated color reaches markup

**A page showing a generated scheme paints it through CSSOM, never through a rendered `style` attribute** — the same pair `openPopoverAt` runs
into ([`UI_CLIENT_RUNTIME.md`][ucr-2i] §2i), owned by [`UI_SSR_COMPONENTS.md`][usc-1a] §1a.

**The consequence is a real constraint on that page, not an implementation detail.** Server-rendered markup carries the _structure_ of the preview
and the _keys_ the painter writes into, such as each live ratio's `key`, and the color arrives only once the scope resumes.

---

## 3. Contrast audit contract

### 3a. Audited pairs and criteria

**Every pair forge measures is declared in one list, and each row records what it is and what binds it** — the token, the role it plays in the
library, the step it resolves through, each side of the measurement, and the WCAG criterion whose floor applies. The criteria and their floors
are declared beside it.

**A side may record the opacity it is painted at.** A foreground with one is measured composited over its background (§2b), so a control drawn
at half strength is judged at the contrast it has. A background with one is refused as unresolved: a translucent surface has no single
color without the surface beneath it. A fade `validate-faded-text` judges ([`UI_DESIGN_GUIDANCE.md`][udg-4b] §4b) is held only when an
audited pair's foreground carries that color at that alpha. An `opacity-*` names no color, so the step holds it only when its class string names
one under the same variants.

**The gate consumes that list rather than restating it.** `config/steps.config.ts` imports the pairs, the criteria and the exemptions and hands them
to the contrast step, which resolves each token through the stylesheets and measures it. What the check asserts, in what order, with what message,
is the check's own — [`SOURCE_OF_TRUTH.md`][sot-2b] §2b names the files, and this section names no assertion.

<!-- rule:forge-contrast-refuses-empty --> This keeps a deleted audit from being mistaken for a satisfied one.

### 3b. Exemptions are recorded, not omitted

A pair the criteria do not bind is **recorded, not omitted**: an exemption row names the token, the step and its pinned value in each mode, the
worst-case ratio, and the reason no criterion applies.

These properties make the list a contract rather than a suppression list:

- <!-- rule:forge-contrast-exemption-reason --> An exemption is a decision someone made, and one with no stated reason cannot be reviewed, so the
  gate fails it.
- **The pinned value is checked against the stylesheet.** The exemption states what its number measures, so a changed step value invalidates it and
  the gate fails rather than carrying a stale claim.
- **There is no third state.** A token pair is audited or accepted; a pair in neither list is one nobody decided about, which is the outcome both
  lists exist to prevent.

### 3c. The live readout reuses the audit

**`listLiveRatios` measures the same pairs the gate does**, from the same declaration, so a generated scheme is judged by the criteria forge
enforces on its own. **Both compare the ratio unrounded** and round only the displayed number, so a pair failing by less than the shown rounding
fails on both sides.

**A side names the family it is a step of, and may name a step per mode.** Both families are generated, so a side resolves as
`theme[family][mode].solid[resolveSideStep(side, mode)]` and nothing else reads `.step`. `--accent-contrast` takes the per-mode form —
`--gray-1` in light and `--gray-12` in dark — and that asymmetry is why dark carries less headroom than light at any given step 9.
`ACCENT_RAMP.dark.lightness[8]` sits just below the light ramp's, so `--accent-9` is a held fill nudged per mode (§4): the shipped scheme
declares it with `light-dark()`, as it does every accent step.

**Only the pairs whose two sides are both steps of a generated scale can be measured live**, and that boundary is in the data rather than in a
comment: a pair resolving through a fixed token has no generated value to measure, because `buildTheme` generates scales and not the semantic layer
above them. **A translucent side is measured by the gate only**: `listLiveRatios` reads a scale step as opaque, so no scale pair carries an
opacity, and `color.test.ts` holds that.

**The readout's key carries the background as well as the token**, because one token is audited against two backgrounds; a `LiveRatio` carries the
one text a Worker render and a browser repaint both print.

### 3d. Focus rings read against their surface

**The audit measures `--ring` against `--muted`**, which is the surface an untoned control's focus ring is read against. `focus-ring` draws the ring
_inside_ the element ([`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e), so on a solid fill the ring is read against that fill instead — and the gray step
does not clear it: **`--ring` against `--primary` in light is far below any floor.**

**The remedy is per-appearance rather than a second audited row.** Every appearance recipe in `src/ui/core/utils/tone.ts` names its own
`--focus-ring` — `--tone-fg` on the solid fill, `--ring` on the appearances that paint none — so none inherits a solid ancestor's choice. No row is
added because a ring-on-fill pair resolves through the semantic layer rather than a generated scale, which is the boundary §3c draws, and the choice
is a per-appearance token rather than a step the audit can name.

---

## 4. A status hue holds its fill

**A status hue's solid fill is held across modes; only its text step flips.** `--red-9`, `--blue-9`, `--emerald-9` and `--yellow-9` resolve to one
palette step in both modes, and the near-white that clears them is written `light-dark(var(--gray-1), var(--gray-12))` — the same shape
`--accent-contrast` already has.

**The accent ramp is the precedent, not a new idea.** `--accent-9` is effectively held — `ACCENT_RAMP.dark.lightness[8]` differs from light's by a
contrast nudge rather than an inversion (§3c) — while `--accent-11` flips, and `--accent-contrast` is near-white in both modes because the
gray ramp's first step in light and last in dark are both near-white.

A held fill differs between modes by a nudge at most, never by an inversion. A held value is the step that clears its floor in **both** modes when
the contrast step runs, as `ACCENT_RAMP.dark.lightness[8]` was chosen; this document enumerates none.

### 4a. One value cannot be fill and text

**One token cannot be both a fill and text across both modes**: a step light enough to read as text on a dark page is, as a fill, a pale slab its
near-white does not clear. So `--tone` and `--tone-text` resolve to different tokens for every intent, `warning` included.

### 4b. The token set per intent

Each intent owns three tokens, mirroring primary:

| token | role |
| --- | --- |
| `--X` | the solid fill |
| `--X-foreground` | text on that fill |
| `--X-text` | the tone as text on a page surface |

[`UI_CLASS_COMPOSITION.md`][ucc-2c] §2c already rules that `--destructive` / `--success` / `--warning` **are** fills, so the naming follows from a
decision already taken. Every call site that paints error or status text reads the `-text` token, through `--tone-text` or directly.

The audit follows the tokens: the "as text on a page surface" rows measure `--destructive-text` / `--info-text` / `--success-text` on step 11, and
`--warning-text` carries one of its own. No status pair is live-measured — `listScalePairs()` keeps only pairs with both sides on a generated scale,
and every status side is fixed — so the contrast step is the sole detector of a regression here.

### 4c. Success unifies on emerald

Success is one hue: the emerald ramp carries the subtle, strong and border steps alongside the fill and its contrast step, and no green step
serves a status.

[n-4a]: ./NAMESPACES.md#4a-leaf-namespace-rules
[sa-1]: ./STATE_ATTRIBUTES.md#1-state-attribute-contract
[sot-2b]: ./SOURCE_OF_TRUTH.md#2b-checks-own-the-rules-they-enforce
[sot-2d]: ./SOURCE_OF_TRUTH.md#2d-ui-contracts-and-data-tables
[ucc-1e]: ./UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer
[ucc-2]: ./UI_CLASS_COMPOSITION.md#2-color-scheme-declaration-contract
[ucc-2a]: ./UI_CLASS_COMPOSITION.md#2a-oklch-the-space-steps-are-written-in
[ucc-2c]: ./UI_CLASS_COMPOSITION.md#2c-forge-owns-status-hues-apps-own-fills
[ucc-2f]: ./UI_CLASS_COMPOSITION.md#2f-a-reserved-root-separates-two-concerns
[ucr-2b]: ./UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention
[ucr-2i]: ./UI_CLIENT_RUNTIME.md#2i-openpopoverat--coordinate-placement
[udg-4b]: ./UI_DESIGN_GUIDANCE.md#4b-what-a-rule-reads-picks-its-mechanism
[usc-1a]: ./UI_SSR_COMPONENTS.md#1a-dropped-and-unsanitized-pass-through-attributes
