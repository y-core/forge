---
title: Color Scale Authoring
description: "What a scale step means, and how to author twelve for a brand hue so they survive the semantic mapping written against them."
---

# Color scale authoring

[`04-color.md`][color] says how a surface picks a pair. This file says where the pairs come from: what a numbered step of the scale means, and what
it takes to author twelve of them for a brand hue rather than inheriting a shipped scheme's.

Read it when a brief introduces a brand hue, or when a per-mode value has to change. Everything else about color is the other file's.

---

## 0. Quick Reference

- §1 The scale, and what a step means: the step model, the roles of the positions, the namespaces, and the per-mode override
- §1a Tokens name steps; steps hold values: one declaration, both modes, no `.dark` block
- §1b The scale positions and their published roles: Radix's vocabulary, and where forge's mapping differs
- §1c The namespaces the scale runs in: the greys, the absolute alphas, the accent ramp, the fixed status hues
- §1d Overriding a per-mode value on the step: why overriding the semantic token fails silently
- §2 Authoring a scale for a brand hue: the steps are operands of a mapping already written
- §2a Author in a space that carries lightness: why every repair is a lightness move
- §2b Tinting the ends and the middle: a scale that bleaches its ends publishes a gray page
- §2c How far a scheme leans: the ladder of tint strength the shipped schemes sit on, and the free dial
- §2d Measuring the authored scale: the pairs `theme-base.css` consumes, and the repair that is not chroma
- §3 Sources of the scheme values: the texts these two files' values and reasoning rest on
- §3a Radix lightness, Tailwind chroma and hue: numbers taken, not packages, in both directions
- §3b Re-derived reasoning and claims without an id: the claims read and deliberately not given one

---

## 1. The scale, and what a step means

### 1a. Tokens name steps; steps hold values

A semantic token does not name a color. It names a **step**, and the step holds the value:

```css
--muted-foreground: var(--gray-11); /* declared once, for both modes */
--gray-11: light-dark(oklch(50.32% 0 0), oklch(76.99% 0 0)); /* also declared once — the branch is */
/* picked by `color-scheme` */
```

A step is a single declaration whichever mode is showing. There is no second block. A `.dark` rule weighs the same 0-1-0 as `:root` and matches the
same element, so a scheme imported after forge's would beat one half and silently keep the other. The ruling that keeps every custom property out of
`.dark` is `forge-theme-dark-one-site`, in [`UI_CLASS_COMPOSITION.md`][ucc-2] §2.

### 1b. The scale positions and their published roles

The numbering is Radix's twelve-step scale, and so is the **lightness** of every step in every scheme. `theme-neutral.css` is achromatic, so its
steps are Radix's `gray` unchanged. `theme-stone.css`, `theme-gray.css` and `theme-slate.css` keep those same lightnesses and take their chroma and
hue from Tailwind's `stone`, `gray` and `slate`, resampled at each one (§3). Each position carries a stated meaning rather than a habit:

| Step | Role | Step | Role |
| --- | --- | --- | --- |
| 1 | App background | 7 | UI element border and focus rings |
| 2 | Subtle background | 8 | Hovered UI element border |
| 3 | UI element background | 9 | Solid backgrounds |
| 4 | Hovered UI element background | 10 | Hovered solid backgrounds |
| 5 | Active / selected UI element background | 11 | Low-contrast text |
| 6 | Subtle borders and separators | 12 | High-contrast text |

That table is **Radix's published vocabulary, not forge's mapping**. The two agree everywhere except the borders, for the measured reason
[`04-color.md`][color-1c] §1c gives. A surface reaches for `--border`, `--input`, `--track` and `--ring` by name, and `theme-base.css`, not this
table, owns the step that each one resolves through.

**Steps 1 and 2 are swapped in the light branch, and only there.** Radix reads step 2 as one shade _toward_ the foreground, so a light-mode panel
recedes. Forge's cards are raised, and `--card` has always been lighter than `--background`. The swap lives in the scale rather than in the semantic
layer, because the scale is where a mode-specific value belongs. It is also what lets `--background: var(--gray-1)` stay a single declaration for
both modes. In dark, "toward the foreground" already means lighter, so no swap is needed and none is applied.

### 1c. The namespaces the scale runs in

The scale runs in these namespaces:

- `--gray-1` … `--gray-12` — every neutral surface, border and text color, declared in full under `forge-ui-color-scale-gray-complete` in
  [`../floor.md`][floor] §2a.
- `--black-a1` … `--black-a12` and `--white-a1` … `--white-a12` — absolute alphas. They are declared once because a scrim has to darken whatever is
  behind it in both modes, so it cannot be a gray step.
- `--accent-1` … `--accent-12` and `--accent-contrast` — the accent ramp, declared in `theme-neutral.css` at hue 267 and left in place by every
  other shipped scheme. `--primary` reads step 9, and the soft family reads steps 3, 6 and 12. An application supplies its brand by authoring the
  ramp (§2), or by re-pointing `--primary` alone, which then holds in both modes.
- the fixed status hues — `--red-*`, `--blue-*`, `--emerald-*`, `--yellow-*` — plus the functional `--red-contrast`, `--blue-contrast`,
  `--emerald-contrast` and `--yellow-contrast`, Radix's name for the foreground that sits on step 9. `theme-colors.css` declares each status
  hue only at the steps that `theme-base.css` reads. Only the greys took Radix's lightness: the status hues are still Tailwind stops, because
  forge owns them and no scheme swap or brand re-point moves them.

Step 9 is the fill, and it is **held** across modes. Its foreground therefore has to be near-white in both modes:
`light-dark(var(--gray-1), var(--gray-12))`, the shape of `--accent-contrast`. Step 11 carries the hue as text where the fill cannot
([`THEME_GENERATION.md`][tg-4] §4). `--yellow-contrast` inverts instead: near-white does not clear `--yellow-9`, so its foreground stays near-black
in both modes.

The text weights that forge's light mode distinguishes sit on steps that carry a Radix role. `--primary-foreground` resolves through
`--accent-contrast` to `--gray-1`, and `--secondary-foreground` and `--accent-foreground` are `--gray-12`. No step is parked.

### 1d. Overriding a per-mode value on the step

<!-- rule:forge-ui-color-scale-override-step --> Overriding the token instead sets it in _both_ modes, because the token is declared once and the
mode difference is entirely below it. That failure is silent: the light mode keeps working, and only the dark half is wrong.

## 2. Authoring a scale for a brand hue

Everything above this point assumes that a twelve-step scale already exists. A consumer whose product has a brand hue has to author its own, and
forge gives that job a shape. The steps are not decoration; they are the operands of a mapping that `theme-base.css` has already written. A value is
right only when it survives that mapping.

The shipped schemes are worked examples of the _shape_: a twelve-step scale, each step declared once, and nothing else. They are not examples of the
authoring, because each of them sidesteps the hard half the same way. Every step's lightness is Radix's, so no lightness in them was chosen against
forge's mapping; only the hue was chosen.

### 2a. Author in a space that carries lightness

<!-- rule:forge-ui-color-ramp-author-lightness --> That space is chosen for the repair it allows, not for fashion. Every repair in this section is
"move one step's lightness and leave everything else alone". In a notation where lightness is entangled with the other two coordinates, that edit
cannot be expressed. It is then made by eye, and the scale drifts in hue as it descends.

### 2b. Tinting the ends and the middle

<!-- rule:forge-ui-color-ramp-author-endpoint-tint --> A scale that bleaches its ends spends its brand on the steps nobody looks at and publishes a
gray page.

<!-- rule:forge-ui-color-ramp-author-tinted-neutrals --> The tint is the _only_ thing that separates the shipped schemes from one another:
`theme-stone.css` is warm, `theme-gray.css` cool and `theme-slate.css` strongly cool, and `theme-neutral.css` sits at no tint at all. Their
lightnesses are otherwise the same decision. A brief usually fixes untinted greys because a second brand color has to sit beside them without
either one bending.

### 2c. How far a scheme leans

**How much tint is a question of what else carries the identity.** A neutral calibrated to sit under a saturated accent only has to lean toward it,
because the accent does the work. A scheme that is _all_ there is has to carry the identity itself: a lean that reads as deliberate under an accent
reads as a rendering artifact without one. Forge's tinted schemes are calibrated as the second case, because the accent ramp is a placeholder that
an application replaces. The shipped schemes therefore form a ladder of tint strength: `theme-neutral.css` at none, then `theme-stone.css`,
`theme-gray.css` and `theme-slate.css` leaning progressively further. Rungs that sit close together read as one scheme rather than as a choice
between them.

**How far a scheme leans is a dial, and turning it is nearly free.** A scheme need not take the Tailwind ramp at full strength. `theme-gray.css`
scales its chroma down to half, `grayChroma` 23 of a full 46, because full-strength Tailwind `gray` reads too blue for a scheme called gray. Across
that range, at gray hue 252, no audited ratio moves by more than 0.05, and across the shipped presets the chroma dial moves one by up to 0.07. Hue
and chroma are close to free parameters in this construction, because the lightness ramp is shared and lightness sets nearly all of every contrast
measurement. Re-tuning a scheme's character therefore moves its ratios by hundredths, and adding a scheme costs no new contract row. Each
scheme's dial position is `SCHEME_PRESETS` in `src/ui/contracts/theme/theme-contract.ts`, and `color.test.ts` beside it rebuilds every shipped
scheme file from it.

### 2d. Measuring the authored scale

<!-- rule:forge-ui-color-ramp-author-audit-pairs --> Where a pair misses, the repair is to move the lightness of that one _step_. It is **not** to
lower the chroma of the scale until the numbers pass. Draining chroma raises contrast for the pair under repair and turns the brand scale back into
gray everywhere else, which converts a local failure into a global one. `--muted-foreground` on `--muted` is where this bites first, for the reason
`forge-ui-color-theme-muted-pair` gives.

## 3. Sources of the scheme values

### 3a. Radix lightness, Tailwind chroma and hue

**Radix Colors** supplies the **lightness** of every step in every scheme, and every value in `theme-neutral.css`. It is `@radix-ui/colors` 3.0.0,
MIT-licensed. The default scheme is achromatic, so its solid steps are Radix's `gray` verbatim, except for the light-mode 1↔2 swap that §1b
describes. `theme-stone.css`, `theme-gray.css` and `theme-slate.css` keep those lightnesses and replace the chroma and hue.

**Tailwind CSS** supplies the **chroma and hue** of the tinted schemes: `theme-stone.css` takes Tailwind's `stone`, `theme-gray.css` its `gray` and
`theme-slate.css` its `slate`. Each is resampled at the Radix lightness of the step it lands on, because Tailwind's eleven stops are not spaced for
the twelve-step scale. The fixed status hues are Tailwind's too, but by reference rather than by value. `--red-9` and its siblings resolve through
the Tailwind color variables that the consuming app's own build declares, so forge copies no number for them.

<!-- rule:forge-ui-no-color-package --> Forge takes numbers and not packages in both directions: the values never change without a release, and a
dependency would have to resolve through `node_modules`, which is the fragility that the `@source` comment in `forge.css` documents. The step
_values_ come from those two sources. **Which role reaches for which step is forge's own decision**, and the border tokens are where forge and Radix
deliberately disagree.

### 3b. Re-derived reasoning and claims without an id

The color reasoning re-derived here draws on _Refactoring UI_ by Adam Wathan and Steve Schoger: a finite scale of neutrals rather than shades
invented per component, roles named before values, and color as reinforcement of a signal that text already carries. Every rule was rewritten
against forge's own system. That system is the twelve-step scale in the scheme files, the semantic layer in `theme-base.css`, the `color-scheme`
that picks each step's mode, and the `--status-*` family that the `Badge`, `Alert` and `Toast` tones render. The scale-authoring section draws on
the same book's account of building a palette before building screens, re-derived here against the steps `theme-base.css` consumes.

Forge read these claims from that account and deliberately gave them **no** rule id:

- **"Prefer HSL to hex."** Forge's own scales are written in `oklch()`. Publishing the preference would have the corpus contradict the values it
  ships. So `forge-ui-color-ramp-author-lightness` (§2a) states what the notation has to _do_, which is to carry lightness as its own coordinate,
  and leaves the form to the author.
- **A count of shades per hue.** [`04-color.md`][color-1a] §1a already states it, where the step count is argued for. A second id would be a
  second citation anchor for one sentence.
- **Rotating hue to keep perceived brightness even as lightness changes.** True, and general color theory: it terminates in no forge token,
  primitive or utility, so it fails the admission test this corpus applies to every rule. It is worth knowing while authoring a scale; it is not a
  rule a finding could cite.

[color]: ./04-color.md
[color-1a]: ./04-color.md#1a-why-twelve-steps-and-never-a-generated-shade
[color-1c]: ./04-color.md#1c-where-forges-role-mapping-departs-from-radixs
[floor]: ../floor.md
[tg-4]: ../../../../docs/THEME_GENERATION.md#4-a-status-hue-holds-its-fill
[ucc-2]: ../../../../docs/UI_CLASS_COMPOSITION.md#2-color-scheme-declaration-contract
