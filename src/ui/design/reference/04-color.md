---
title: Color
description: "The two layers of forge's color system, and how a surface picks a pair rather than a shade."
---

# Color

This file is for an author choosing color for a forge surface. Forge's color system is two layers, and a surface picks a pair from the upper one
rather than a shade from the lower one.

Underneath is the **scale** in a scheme file — a twelve-step ramp, `--gray-1` through `--gray-12` — alongside the fixed status hues in
`theme-colors.css`. Each step holds a **literal value** covering both modes, and names a _position in the system_: the app background, a subtle
border, a low-contrast text color.

On top is the semantic layer in `theme-base.css`, which maps a step onto a name describing a _use_: `--background`, `--foreground`, `--card`,
`--muted`, `--primary`, `--border`, and the rest. That file declares the mapping, the `color-scheme` that picks each step's mode, and nothing else
— no scale, and no color value at all.

**A theme file re-declares every step, once each, and nothing else.** No scheme is mandatory. `theme-neutral.css` is the default, which
`forge.css` imports, so forge renders correctly with no theme file of the application's own. `theme-stone.css` (warm), `theme-gray.css` (cool) and
`theme-slate.css` (strongly cool) override the steps to change the tint. Tailwind's ramp named `gray` is blue-tinted, so the achromatic scheme is
`theme-neutral.css` rather than `theme-gray.css` — the names invite the opposite reading.

Everything in this file follows from that split. Authoring a scale of your own — what a step means, and how to pick twelve values that survive the
mapping — is [`04-color-authoring.md`][color-authoring]'s, which also carries the palette attribution for both files.

## 0. Quick Reference

- §1 The scale is finite on purpose: twelve steps with published meanings, looked up rather than eyeballed
- §1a Why twelve steps, and never a generated shade: enough for every role, few enough to agree on
- §1b Decorative lines against affordances: which borders have a contrast floor and which do not
- §1c Where forge's role mapping departs from Radix's: the measured reason the border tokens moved
- §1d One scale step, never an opacity tint: what compositing costs, and the absolute alpha ramps
- §2 What each semantic token is for: the pair table, and interactive state on `--accent`
- §3 Color supports meaning; it never carries it: every state distinguished by a word, an icon or a position
- §3a Before / after — status in a table: two reds and an `aria-hidden` dot, against a labeled badge
- §4 Dark mode is the argument for tokens: `.dark` sets `color-scheme` and re-declares nothing
- §4a Why a raw utility is a defect: it survives the theme switch, and surviving is the failure
- §4b Before / after — a status panel: three fixed greys inverting under `.dark`
- §5 Contrast is per scheme, per mode: one lightness ramp, so one set of measurements describes all four
- §5a Auditing pairs, schemes and theme files: both modes, every scheme, and the pair with least headroom
- §6 `--destructive` pairs like every other surface token: the fill, the border, and the separate text token
- §7 Forge owns status color, apps own fills: the intents and their roles, and who may re-point what
- §7a The ownership split: why a failure panel that follows the brand stops meaning "failed"
- §7b Why no `dark:` twin is written: a step that resolves in both modes
- §8 Tone by intent, appearance by emphasis: what the message is, and how loudly this surface says it
- §9 Radius is one decision, not four: one `--radius`, and the whole family computed from it

---

## 1. The scale is finite on purpose

### 1a. Why twelve steps, and never a generated shade

<!-- rule:forge-ui-color-scale-ramp-only --> A neutral scale needs enough steps that every surface, border and text role has a defensible one, and
few enough that two designers reaching for "a light gray" land on the same value. Forge ships twelve, and each carries a published meaning, so a
step is looked up rather than eyeballed.

A hover shade mixed from its own token is built on a step, not generated beside one: `resolveToneClasses` mixes each tone's hover from that
tone's own color, which is `forge-ui-platform-color-mix` in [`16-platform.md`][platform]. What the rule refuses is the intermediate grey that no
token names.

<!-- rule:forge-ui-color-scale-adjacent-stops -->

### 1b. Decorative lines against affordances

The carve-out is **decoration, not borders as a category**:

- A **decorative** line separates or encloses. A `Card` hairline, a `Separator`, a `Dialog` edge, the rule between two table rows. Nothing about it
  identifies a control or reports a state, so WCAG 1.4.11 does not bind and a whisper-quiet line is the correct design.
- An **affordance** tells the reader something is operable, or what state it is in. A text field's outline, a `Switch` track, a `Slider` track, a
  focus ring. These are non-text contrast under WCAG 1.4.11, so `forge-ui-contrast-floor` holds them to its UI-boundary ratio against the surface
  behind them — adjacent step or not.

### 1c. Where forge's role mapping departs from Radix's

**Forge's role mapping is deliberately not Radix's, and the border tokens are where the two part.** Radix names step 6 "subtle borders and
separators", step 7 "UI element border and focus rings" and step 8 "hovered UI element border". Measured against the surfaces they sit on, all
three fall **well under 3:1** in light. WCAG 1.4.11 asks 3:1 of anything that identifies a control, and `--input` is the sole boundary a text
field has. Radix's own contrast guarantee is explicit about its scope: steps **11 and 12**, to APCA Lc 60 and Lc 90 on a step 2 background. It
says nothing about 7.

So the decorative token keeps Radix's step and the affordances move to steps that clear the floor. `--border` is step 6, which is what a hairline
should be and where Radix puts it; `--input` and `--track` are step 10 and `--ring` is step 11, preserving the one-step gap that keeps
`focus:border-ring` from being a no-op. Their rows in `src/ui/contracts/theme/contrast-pairs.ts` name those steps, and `validate-contrast`
measures each one in both modes. Adopting step 7 because it is _called_ the UI element border puts a
text field's sole boundary back under the floor.

**Steps 7 and 8 keep Radix's values**, because Radix's guarantee is about text at steps 11 and 12, stated in APCA, while 1.4.11 is a WCAG 2.x ratio
Radix never put step 7 under. **Radix's own text-field pattern does not reach 3:1 either.** On a near-white page a 3:1 identifier has to be step 10
or darker, so forge's mapping is the stricter line rather than a workaround. `theme-base.css` holds it. The accepted cost is an input border visibly
heavier than a Radix-based UI's.

Where a control has a fill to be identified by, none of this binds — `Switch` and `Slider` are read by their track, and `CheckboxGroup` and
`RadioGroup` are painted so that a checked box is a filled box. It is the text field, whose interior is the page color, that leaves its border
carrying the whole identification.

### 1d. One scale step, never an opacity tint

<!-- rule:forge-ui-color-scale-no-adhoc-tint --> Opacity tinting looks equivalent and is not: it composites against whatever is behind, so the same
class produces a different result on `--background` than on `--card`, and a different result again under `.dark`.

**The absolute alpha ramps are the sanctioned form of translucency, and a per-scheme one cannot be.** `--black-a1` through `--black-a12` and
`--white-a1` through `--white-a12` are identical in both modes. A per-scheme alpha step composites over its own scheme's step 1, so it inverts with
the mode, and a scrim has to darken whatever is behind it in both. `--overlay` is `--black-a6`, the dialog backdrop.

The `--cast-*` and `--rim-*` families in `theme-colors.css` are the sanctioned mode-swapping composition of those two ramps: each is a
`light-dark()` that selects one absolute step against `transparent`, so a single shadow value can carry ink in light and a rim in dark. See
`05-depth.md` for what they express; anything else built this way is held to `forge-ui-color-alpha-swap-step` in [`../floor.md`][floor] §2a.

## 2. What each semantic token is for

| Token pair | Use for |
| --- | --- |
| `--background` / `--foreground` | The page itself, and its default text; `Tooltip` inverts the pair, on `bg-foreground` with `text-background` |
| `--card` / `--card-foreground` | A raised object — `Card` sets both |
| `--popover` / `--popover-foreground` | Layered surfaces: `Menu`, `Popover` |
| `--primary` / `--primary-foreground` | The one primary action; see `01-hierarchy.md` |
| `--secondary` / `--secondary-foreground` | A filled but subordinate surface |
| `--muted` / `--muted-foreground` | A recessed panel, and every line of supporting text |
| `--accent` / `--accent-foreground` | Interactive state — hover, open, selected |
| `--destructive` / `--destructive-foreground` / `--destructive-text` | A destructive fill and the text on it; `-text` is the tone read as text on a page. The app's color to re-point |
| `--success` / `--success-foreground` / `--success-text` | A confirmed outcome, as a fill and as text. The app's color to re-point |
| `--warning` / `--warning-foreground` / `--warning-text` | A caution. The fill pair inverts — dark text on yellow. The app's color to re-point |
| `--border` | Decorative separation only — hairlines, dividers, surface edges. No contrast floor |
| `--input` | A control's boundary — text fields, `Select`, `Textarea`, and every `border-input`. UI-boundary floor |
| `--track` | The off-state fill of a `Switch` or `Slider` track. Its own token on the same step as `--input`, not an alias of it. UI-boundary floor |
| `--ring` | The focus indicator, drawn inside the control. One step beyond `--input`, so a focused control advances. UI-boundary floor |
| `--overlay` | The modal scrim, on an absolute alpha step so it darkens whatever is behind it in either mode |

The `--status-*` tokens are the other half of the semantic layer, and they answer a different question — see §7.

<!-- rule:forge-ui-color-semantic-accent-interactive -->

<!-- rule:forge-ui-color-semantic-pairing --> `forge-ui-foreground-pairing` is the Floor that makes this non-negotiable. This rule is the positive
form of it, and the table is where you look up which partner is correct.

## 3. Color supports meaning; it never carries it

<!-- rule:forge-ui-color-semantic-support-only --> A red badge means "failed" only to a reader who can see red, is not looking at the screen in
sunlight, and already knows the convention. Everyone else needs the word.

### 3a. Before / after — status in a table

```tsx
import { Badge } from "@y-core/forge/ui/core";

<Badge tone={job.failed ? "destructive" : "primary"} appearance='solid' aria-hidden='true'>
  ●
</Badge>;
```

The first version costs the column its meaning for anyone who cannot resolve the two reds, and `aria-hidden` removes the state from the
accessibility tree entirely, so a screen reader announces an empty cell.

```tsx
import { Badge } from "@y-core/forge/ui/core";

<Badge tone={job.failed ? "destructive" : "neutral"} appearance='outline'>
  {job.failed ? "Failed" : "Complete"}
</Badge>;
```

## 4. Dark mode is the argument for tokens

`.dark` does not add a second stylesheet, and it does not re-declare a single semantic token. It sets `color-scheme: dark`, which picks the dark
branch of every **step** those tokens resolve through. `theme-neutral.css` declares each step below, which is what an app gets with no theme file of
its own, and `PAINTED` in `src/tooling/gate/checks/color.test.ts` pins the color each branch paints:

| Token | Step |
| --- | --- |
| `--background` | `--gray-1` |
| `--foreground` | `--gray-12` |
| `--card` | `--gray-2` |
| `--muted` | `--gray-3` |
| `--muted-foreground` | `--gray-11` |
| `--primary` | `--accent-9` |
| `--border` | `--gray-6` |
| `--input` | `--gray-10` |
| `--ring` | `--gray-11` |

A step's two branches are the _step's_ one declaration, not the token's value. Each token in the first column is declared exactly once and means
the same thing in both modes — `--background` is the app background whichever mode is on. That is why no mode-varying decision exists at the
semantic layer, and why the override point for a per-mode value is the step. `--primary` is the one row that resolves through
the accent ramp rather than the greys, so it is the one that carries a hue.

### 4a. Why a raw utility is a defect

Because `@theme inline` resolves each Tailwind color utility through `var()`, `bg-card` means whatever `--card` currently means. Toggling `.dark`
on the document element moves every one of them at once, with no recompile — the class changes `color-scheme`, and the browser re-picks each branch.

<!-- rule:forge-ui-color-theme-no-raw-utility --> This is the whole case for `forge-ui-color-token-only`: a raw utility **survives** the theme
switch, and that is the failure. `bg-gray-100` stays light gray when the page goes dark, so the element it was applied to becomes a bright rectangle
in the middle of a dark surface. `bg-card` moves with the theme. The rule is not stylistic tidiness — an untokenized color is a visible defect the
moment a user flips the theme.

The exemption is the `dark:` counterpart, not the fixed hue: a raw utility with no dark half survives the theme switch.

The exemption is not the ordinary case. The `--status-*` family covers every status surface, so the paired form is what is left for a hue outside
the token set — a brand's own signal color, not "failed" or "succeeded".

### 4b. Before / after — a status panel

```tsx
<div class='rounded-lg border border-gray-200 bg-gray-50 p-4'>
  <p class='text-sm text-gray-500'>No deployments in the last 24 hours.</p>
</div>
```

The first version costs the panel its theme: the greys are fixed values, so under `.dark` this renders as a near-white block with gray text on a
`--gray-1` page — high contrast in the wrong direction, and unreadable at a glance.

```tsx
<div class='rounded-lg bg-muted p-4'>
  <p class='text-sm text-muted-foreground'>No deployments in the last 24 hours.</p>
</div>
```

The second version drops the border as well — see `forge-ui-layout-muted-panel` in `02-layout.md`.

## 5. Contrast is per scheme, per mode

`forge-ui-contrast-floor` fixes the ratios. What that Floor does not say, and what the layering makes easy to forget, is that a passing ratio is a
property of _one scale in one mode_.

**Every shipped scheme is built on one lightness ramp and differs only in hue.** So every audited ratio agrees across the schemes by construction,
and a scheme swap cannot move a pair across its floor. `src/ui/contracts/theme/contrast-pairs.ts` owns the audited pairs, and `validate-contrast`
measures them.

That guarantee is a property of the construction, not of theming in general. A scheme an application authors itself is on its own ramp and is bound
by no such distance, which is what the rules below are for.

The `--status-*` pairs are the exception, and only because no neutral step participates in them: both halves of a status pair come from the fixed
hue itself, so those ratios are the same under every scheme. Everything a gray step touches is per scheme.

### 5a. Auditing pairs, schemes and theme files

<!-- rule:forge-ui-color-theme-both-modes -->

<!-- rule:forge-ui-color-theme-muted-pair --> That pair matters disproportionately because it is where most of the text on any forge surface lands:
`Card.Description`, `FormField.Description`, `Field`'s label span, and `FormField.Separator`'s content all sit on it.

<!-- rule:forge-ui-color-theme-per-theme-audit --> `theme-stone.css`, `theme-gray.css` and `theme-slate.css` are the worked example of that
carve-out rather than exceptions to the rule: they rotate the hue of `theme-neutral.css`'s ramp and change no step's lightness, which is exactly the
case the exemption names.

## 6. `--destructive` pairs like every other surface token

`--destructive` pairs with `--destructive-foreground`, in both modes, exactly as `--success` and `--warning` do. It reads three ways: as a fill, as
a border and as text. As a fill, the pair supplies the foreground, so no call site has to choose one. As text, it is a **different token**:
`--destructive-text`.

`--destructive` is held across modes so a near-white foreground clears it in both; a held dark red is unreadable as text on a dark page, which is
what `--destructive-text` exists for. The same holds for `--info`, `--success` and `--warning` ([`THEME_GENERATION.md`][tg-4] §4).

Which class or prop to reach for is in [`../../README.md`][readme-tone].

Which foreground the destructive fill takes, and which token its text takes, is Floor: `forge-ui-color-semantic-destructive-pair`, in
`floor.md`.

## 7. Forge owns status color, apps own fills

The intents — `danger`, `warning`, `success`, `info` — each carry the roles below, and together they make up the `--status-*` family:

| Role | Use for |
| --- | --- |
| `--status-danger-subtle` / `--status-danger-subtle-foreground` | The panel tier: `Alert`, `Toast`, and the banners `src/render/htmx/fragment.ts` renders |
| `--status-danger-strong` / `--status-danger-strong-foreground` | The chip tier, one stop in because a filled chip sits on a tinted surface rather than a panel's. No component reads it; `validate-contrast` measures it for a chip of your own |
| `--status-danger-border` | The edge of either tier |

The other intents take the same roles, spelled `--status-warning-*`, `--status-success-*` and `--status-info-*`. The info intent has no
_solid_ pair — a saturated fill with a foreground sitting on it, the way `--destructive` and `--success` do — because no component renders one, and
a token with no consumer is a token nobody checks.

### 7a. The ownership split

<!-- rule:forge-ui-color-semantic-variant-fixed --> `--destructive`, `--success` and `--warning` are **fills the application owns**: an app may
re-point them to its brand. `--status-*` are **fixed status hues forge owns**, which no scheme swap and no brand re-point moves. No shipped scheme
moves anything else either, since a theme file re-declares the gray steps and nothing more. So `bg-destructive text-destructive-foreground` on a
failure panel is still the wrong reach: a panel that follows the brand stops meaning "failed". The right reach is a `--status-*` token.

### 7b. Why no `dark:` twin is written

A fixed light surface is not theme-independent under `.dark` — it is a near-white rectangle on a near-black page — so expressing one takes a
hand-written twin. A step answers it structurally instead: `--status-danger-subtle` resolves through `--red-2`, which is
`light-dark(red-50, red-950)`, so the panel is a tinted region in either mode and nothing at the call site says so. Forge's own
source holds to `forge-ui-color-no-dark-utility` in [`../floor.md`][floor] §2a.

The measured ratios are not written here, and are not written in the components either. The pairs they measure are contract rows in
`src/ui/contracts/theme/contrast-pairs.ts`, and `validate-contrast` re-measures them on every gate run.

`forge.css` declares the `dark:` variant itself, so a consuming app does not add it, and that declaration reconfigures the _app's_ own `dark:`
utilities too. [`UI_CLASS_COMPOSITION.md`][ucc-2d] §2d is the ruling, and `src/ui/README.md` teaches the setup.

## 8. Tone by intent, appearance by emphasis

<!-- rule:forge-ui-tone-by-intent --> `tone` and `appearance` are two questions, not one: what the message _is_, and how loudly this surface has to
say it. `Button`, `Badge`, `Alert` and `Toast` all paint from the same tone table, so the same word means the same thing wherever it is passed.

A tone chosen for how it looks rather than for what it means is how a page ends up with three primary buttons and a green chip reporting a failure.

<!-- rule:forge-ui-soft-vs-solid --> Emphasis is relative: a second filled panel does not double the urgency, it halves the first one's. `Badge`,
`Alert` and `Toast` default to `soft`, so the shipped default is the rule and passing `appearance='solid'` is the decision that has to be worth
making.

## 9. Radius is one decision, not four

There is one `--radius`. `--radius-sm`, `--radius-md`, `--radius-lg` and `--radius-xl` are all computed from it, so changing the one value moves the
whole system together. `forge-ui-one-radius` is the Floor; the practical consequence is that a hand-typed corner radius anywhere in application
markup is a value that will not move when the theme does.

[color-authoring]: ./04-color-authoring.md
[floor]: ../floor.md
[platform]: ./16-platform.md#3f-the-one-modern-answer-forge-refuses
[readme-tone]: ../../README.md#choose-tone-appearance-and-size
[tg-4]: ../../../../docs/THEME_GENERATION.md#4-a-status-hue-holds-its-fill
[ucc-2d]: ../../../../docs/UI_CLASS_COMPOSITION.md#2d-the-dark-variant-follows-the-theme-class
