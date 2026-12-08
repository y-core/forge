---
title: Typography
description: "The decisions that separate type that reads well from type that reads as machine-composed: sizes, weights, measure and rhythm."
---

# Typography

This reference is for an author or reviewer who sets type on a forge surface. Type carries most of a product UI: almost all of it is text, and the
difference between a screen that reads well and one that reads as machine-composed is usually four decisions — which sizes, which weights, how
wide, and how tight.

---

## 0. Quick Reference

- §1 Pick sizes that are obviously different: three or four steps with distance between them, and the responsive headline
- §2 At most two weights: normal and `font-semibold` for text, and the control layer's `font-medium` the budget leaves out
- §2a Before / after — a card heading: three weights and a 2px gap, against the untouched pair
- §3 Measure targets a readable line: the 45–75 character band `max-w-prose` lands inside
- §4 Leading runs inverse to size: which leading each size takes, and where forge already sets it
- §5 Tighten tracking at large sizes: `tracking-tight` above `text-2xl`, and none at all on body copy
- §6 Numerals that align: why a value without `tabular-nums` jitters, and where `tabular-nums` is owed
- §6a Before / after — a stat row: a count that shifts sideways on every update
- §7 Labels reuse `FIELD_LABEL_CLASSES`: `FIELD_LABEL_CLASSES` through `cn`, and the properties that drift when retyped

---

## 1. Pick sizes that are obviously different

<!-- rule:forge-ui-type-scale-jump --> Tailwind's adjacent steps at the small end are close together: `text-base` to `text-lg` is a 12.5% jump.
Sizes that close together on one surface read as an inconsistency rather than a hierarchy.

<!-- rule:forge-ui-type-min-body-size --> Undersized UI text is a tell of unconsidered work: `text-xs` used for a paragraph reads as a screenshot
shrunk to fit. It also fails the same reader that `forge-ui-contrast-floor` protects.

<!-- rule:forge-ui-type-scale-viewport-ratio --> Body copy is one size at every viewport width. A headline chosen to outrank it on a wide screen
also renders on a 375px screen, and there a ratio that reads as hierarchy at 1280px wraps the headline to four lines.

The responsive pair is a size decision, not a hierarchy decision. `forge-ui-type-scale-jump` still governs how many steps the surface uses, and at
any width the pair counts as the one step it resolves to.

## 2. At most two weights

<!-- rule:forge-ui-type-two-weights --> Forge's primitives already choose the heavier weights. `resolveButtonClasses`, `Badge`,
`FIELD_LABEL_CLASSES` and `Alert.Title` set `font-medium` for the control layer, which the budget does not count, and `Card.Title` sets
`font-semibold`. A surface that adopts `font-semibold` as its emphasis weight adds no weight that the primitives do not already set.

<!-- rule:forge-ui-type-weight-over-size --> A larger size inside a run of body copy adds a step to the surface's scale, which
`forge-ui-type-scale-jump` counts, and it raises the line box of the line it sits on, which breaks the leading that §4 sets. Weight and
`--muted-foreground` change how the words read without changing either.

### 2a. Before / after — a card heading

```tsx
import { Card } from "@y-core/forge/ui/core";

<Card.Header>
  <Card.Title class='text-lg font-bold'>Billing history</Card.Title>
  <Card.Description class='text-base font-semibold'>Invoices from the past year</Card.Description>
</Card.Header>;
```

The first version costs the header its hierarchy. Its text carries three weights — `bold`, `semibold`, and the body's normal weight — and a 2px
size difference, so the description competes with the title instead of supporting it.

```tsx
import { Card } from "@y-core/forge/ui/core";

<Card.Header>
  <Card.Title>Billing history</Card.Title>
  <Card.Description>Invoices from the past year</Card.Description>
</Card.Header>;
```

In the second version, with no classes added, `Card.Title` is `font-semibold` on `--card-foreground` and `Card.Description` is `text-sm` on
`--muted-foreground`. The weights differ, the colors differ, and the relationship is already correct.

## 3. Measure targets a readable line

<!-- rule:forge-ui-type-measure-target --> `forge-ui-measure-cap` is the Floor that requires _some_ ceiling. This rule sets the aesthetic target
inside that ceiling. A column much narrower than 45 characters breaks the reading rhythm as badly as a column much wider than 75 loses the eye's
return to the next line.

## 4. Leading runs inverse to size

<!-- rule:forge-ui-type-leading-inverse --> The larger the text, the less leading it needs, because the eye has less horizontal distance to travel
back across relative to the letterforms.

| Text | Leading | Where forge already does this |
| --- | --- | --- |
| A large heading | `leading-none` or `leading-tight` | `Card.Title` sets `leading-none` |
| A label or a compact line | `leading-snug` | `FIELD_LABEL_CLASSES` sets `leading-snug` |
| Body copy | `leading-normal` | `FormField.Description` sets `leading-normal` |
| A paragraph the user reads through | `leading-relaxed` | `Alert.Description` sets `leading-relaxed` |

## 5. Tighten tracking at large sizes

<!-- rule:forge-ui-type-tracking-large --> Type is spaced for body sizes by default. At large sizes that spacing is slightly too loose; at every
other size it is correct.

<!-- rule:forge-ui-type-tracking-body --> Letterspacing paragraph text reduces readability rather than raising it.

## 6. Numerals that align

<!-- rule:forge-ui-type-tabular-numerals --> Proportional digits have different widths. A number that updates in place therefore jitters, and a
column of numbers fails to line up under its own decimal point.

### 6a. Before / after — a stat row

```tsx
import { Field } from "@y-core/forge/ui/core";

<Field label='Requests' orientation='horizontal'>
  <span class='text-2xl font-semibold text-foreground'>{count}</span>
</Field>;
```

The first version costs the row its stability. As `count` ticks from 1,199 to 1,200, the digits change width. The whole value shifts horizontally
on every update, and each shift pulls the eye back to it.

```tsx
import { Field } from "@y-core/forge/ui/core";

<Field label='Requests' orientation='horizontal'>
  <span class='text-2xl font-semibold tabular-nums tracking-tight text-foreground'>{count}</span>
</Field>;
```

## 7. Labels reuse `FIELD_LABEL_CLASSES`

<!-- rule:forge-ui-type-label-class --> `Label` and `FormField.Label` render `FIELD_LABEL_CLASSES`, so a bespoke element that
applies the constant reads as the same label. `cn` resolves a conflict in favor of the later class: in the sample, the added color replaces
the constant's own color and every other property stays.

```tsx
import { cn, FIELD_LABEL_CLASSES } from "@y-core/forge/ui/core";

<span class={cn(FIELD_LABEL_CLASSES, "text-muted-foreground")}>Delivery window</span>;
```

<!-- rule:forge-ui-label-classes-spelled-once --> Once the class string is retyped, the size, the weight, the leading, the icon gap and the
disabled-state opacity each drift independently.

`Label` also takes `required`, which renders its own marker. A hand-written asterisk duplicates that decision. Color alone does not carry the
required state (`forge-ui-not-color-alone`).
