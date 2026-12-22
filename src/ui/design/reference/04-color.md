---
title: Color
description: "The two layers of forge's color system, and how a surface picks a pair rather than a shade."
---

# Color

A forge surface picks a pair of semantic tokens, never a shade. Underneath, a scheme file declares a twelve-step ramp, `--gray-1` through
`--gray-12`, and `theme-colors.css` declares the fixed status hues; each step holds one `light-dark()` value for both modes. On top,
`theme-base.css` maps each step to a use such as `--background`, `--card` or `--muted`. `theme-neutral.css` is the default scheme;
`theme-stone.css`, `theme-gray.css` and `theme-slate.css` change only the tint. Authoring a scale of your own is
[`04-color-authoring.md`](./04-color-authoring.md)'s.

## 1. The scale is finite on purpose

### 1a. Why twelve steps, and never a generated shade

- <!-- rule:forge-ui-color-scale-ramp-only --> Twelve steps with published meanings give every role a defensible step, so two authors reaching for
  "a light gray" land on the same one. A hover mixed from its own token is built on a step, as `forge-ui-platform-color-mix` in
  [`16-platform.md`](./16-platform.md#3f-the-one-modern-answer-forge-refuses) shows.
- <!-- rule:forge-ui-color-scale-adjacent-stops --> Adjacent steps differ by the least lightness the scale has, enough for a hairline and too little
  for text.

### 1b. Decorative lines against affordances

A **decorative** line separates or encloses, such as a `Card` hairline, a `Separator` or a table rule, and WCAG 1.4.11 does not bind it. An
**affordance** says that something is operable or what state it is in, such as a text field's outline, a `Switch` or `Slider` track, or a focus
ring. `forge-ui-contrast-floor` holds every affordance to its UI-boundary ratio.

### 1c. Where forge's role mapping departs from Radix's

**`--border` keeps Radix's step for subtle borders, and `--input`, `--track` and `--ring` sit on darker steps than Radix's "UI element border".**
Radix's border steps fall well under 3:1 in light mode, and Radix guarantees contrast only for its text steps. A text field's interior is the page
color, so `--input` carries the whole identification. `theme-base.css` owns the mapping, and `validate-contrast` measures each pair in
`src/ui/contracts/theme/contrast-pairs.ts`. Do not re-point `--input` to Radix's step 7 because Radix names it the UI element border. The accepted
cost is an input border heavier than a Radix-based UI's.

### 1d. One scale step, never an opacity tint

<!-- rule:forge-ui-color-scale-no-adhoc-tint --> An opacity tint composites against whatever is behind it, so one class renders differently on
`--background`, on `--card` and under `.dark`.

The absolute alpha ramps, `--black-a1` … `--black-a12` and `--white-a1` … `--white-a12`, are the sanctioned translucency, identical in both modes;
`--overlay` is one of them. The `--cast-*` and `--rim-*` families in `theme-colors.css` swap between those ramps by mode, for the shadows
[`05-depth.md`](./05-depth.md) describes.

## 2. What each semantic token is for

| Token pair | Use for |
| --- | --- |
| `--background` / `--foreground` | The page and its default text; `Tooltip` inverts the pair |
| `--card` / `--card-foreground` | A raised object, as `Card` sets |
| `--popover` / `--popover-foreground` | Layered surfaces: `Menu`, `Popover` |
| `--primary` / `--primary-foreground` | The one primary action |
| `--secondary` / `--secondary-foreground` | A filled but subordinate surface |
| `--muted` / `--muted-foreground` | A recessed panel, and every line of supporting text |
| `--accent` / `--accent-foreground` | Interactive state: hover, open, selected |
| `--destructive`, `--info`, `--success`, `--warning`, each with `-foreground` and `-text` | A fill the app owns, the text on it, and the tone as text on a page |
| `--border` | Decorative separation only; no contrast floor |
| `--input` | A control's boundary; UI-boundary floor |
| `--track` | The off-state fill of a `Switch` or `Slider` track; its own token, not an alias of `--input` |
| `--ring` | The focus indicator, one step beyond `--input` so focus reads as a change |
| `--overlay` | The modal scrim |

<!-- rule:forge-ui-color-semantic-accent-interactive --> One wash for every hover lets a reader learn once what a pointer over a control looks like.

## 3. Color supports meaning; it never carries it

`forge-ui-not-color-alone` ([`floor.md`](../floor.md) §1c) is the rule. A solid `Badge` dot that only switches `tone`, marked `aria-hidden`, leaves
the column empty for a screen reader and meaningless to anyone who cannot tell the tones apart. Put the word in the badge:

```tsx
import { Badge } from "@y-core/forge/ui/core";

<Badge tone={job.failed ? "destructive" : "neutral"} appearance='outline'>
  {job.failed ? "Failed" : "Complete"}
</Badge>;
```

## 4. Dark mode is the argument for tokens

### 4a. Why a raw utility is a defect

<!-- rule:forge-ui-color-theme-no-raw-utility --> A raw utility survives the theme switch, which is the failure: `bg-gray-100` stays light on a dark
page, where `bg-card` moves. A `dark:` counterpart is what exempts it, and only for a hue no token covers, such as a brand's own signal color.

### 4b. Before / after — a status panel

Under `.dark`, `border-gray-200 bg-gray-50` and `text-gray-500` render a near-white block on a near-black page. `bg-muted` with
`text-muted-foreground` moves with the theme, and needs no border (`forge-ui-layout-muted-panel`).

## 5. Contrast is per scheme, per mode

Every shipped scheme shares one lightness ramp and differs only in hue, so a scheme swap cannot move an audited pair across its floor. A scheme an
application authors has its own ramp and no such guarantee. The `--status-*` pairs hold under every scheme, because no gray step takes part in them.

### 5a. Auditing pairs, schemes and theme files

- <!-- rule:forge-ui-color-theme-both-modes --> Each mode resolves a pair to different steps, so one mode's ratio says nothing about the other's.
- <!-- rule:forge-ui-color-theme-muted-pair --> Most text on a forge surface lands on this pair: `Card.Description`, `FormField.Description` and
  `Field`'s label all sit on it.
- <!-- rule:forge-ui-color-theme-per-theme-audit --> The shipped tinted schemes are that carve-out at work: they rotate the hue of
  `theme-neutral.css`'s ramp and keep every lightness.

## 7. Forge owns status color, apps own fills

Each intent — `danger`, `warning`, `success`, `info` — carries these roles; the danger roles stand for all four:

| Role | Use for |
| --- | --- |
| `--status-danger-subtle` / `-foreground` | The panel tier: `Alert`, `Toast` and the htmx fragment banners |
| `--status-danger-strong` / `-foreground` | The chip tier, for a chip of your own on a tinted surface |
| `--status-danger-border` | The edge of either tier |

### 7a. The ownership split

<!-- rule:forge-ui-color-semantic-variant-fixed --> `--destructive`, `--info`, `--success` and `--warning` are fills the app may re-point to its
brand, while `--status-*` are hues no scheme or brand moves. A failure panel that follows the brand stops meaning "failed".

### 7b. Why no `dark:` twin is written

A status step is a `light-dark()` value, so `bg-status-danger-subtle` is a tinted panel in either mode with no `dark:` utility at the call site. How
`forge.css` declares the `dark:` variant is `UI_CLASS_COMPOSITION.md` §2d's, and [Get dark mode](../../assets/README.md#get-dark-mode) teaches the
setup.

## 8. Tone by intent, appearance by emphasis

- <!-- rule:forge-ui-tone-by-intent --> `Button`, `Badge`, `Alert` and `Toast` paint from one tone table, so a tone chosen for its look misstates
  the message everywhere it is passed.
- <!-- rule:forge-ui-soft-vs-solid --> A second solid panel halves the first one's urgency rather than doubling it.
