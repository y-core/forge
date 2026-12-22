---
title: Typography
description: "The decisions that separate type that reads well from type that reads as machine-composed: sizes, weights, measure and rhythm."
---

# Typography

Type reads as generated when its sizes, weights, measure and leading are picked one at a time.

## 1. Pick sizes that are obviously different

- <!-- rule:forge-ui-type-scale-jump --> Tailwind's small-end steps sit close, `text-base` to `text-lg` is 12.5%, so neighbors on one surface read
  as an inconsistency.
- <!-- rule:forge-ui-type-min-body-size --> Small text needs more contrast than it gets, so it fails the reader `forge-ui-contrast-floor` protects.
- <!-- rule:forge-ui-type-scale-viewport-ratio --> Body copy keeps one size at every width, so a headline sized to outrank it at 1280px wraps to
  several lines at 375px. The responsive pair counts as the one step it resolves to.

## 2. At most two weights

- <!-- rule:forge-ui-type-two-weights --> The primitives already set the heavier weight, so taking `font-semibold` for emphasis adds none.
- <!-- rule:forge-ui-type-weight-over-size --> A larger size inside body copy adds a step to the scale and raises its line box, breaking the leading
  of §4.

### 2a. Before / after — a card heading

A third weight and a 2px size gap make the description compete with the title:

```tsx
import { Card } from "@y-core/forge/ui/core";

<Card.Header>
  <Card.Title class='text-lg font-bold'>Billing history</Card.Title>
  <Card.Description class='text-base font-semibold'>Invoices from the past year</Card.Description>
</Card.Header>;
```

With no classes added, `<Card.Title>` and `<Card.Description>` already differ in weight, size and color.

## 3. Measure targets a readable line

`forge-ui-measure-cap` ([`floor.md`](../floor.md#1b-measure-and-contrast) §1b) sets the band, and `max-w-prose` lands inside it at the default font
size.

## 4. Leading runs inverse to size

<!-- rule:forge-ui-type-leading-inverse --> The larger the text, the less distance the eye travels back relative to the letterforms.

| Text | Leading | Where forge already sets it |
| --- | --- | --- |
| A large heading | `leading-none` or `leading-tight` | `Card.Title` |
| A label or a compact line | `leading-snug` | `fieldLabelClasses` |
| Body copy | `leading-normal` | `FormField.Description` |
| A paragraph read through | `leading-relaxed` | `Alert.Description` |

## 5. Tighten tracking at large sizes

- <!-- rule:forge-ui-type-tracking-large --> Default spacing suits body sizes and runs slightly loose at large ones.
- <!-- rule:forge-ui-type-tracking-body --> Letterspaced paragraph text reads more slowly, not more clearly.

## 6. Numerals that align

<!-- rule:forge-ui-type-tabular-numerals --> Proportional digits differ in width, so a live value jitters and a column misaligns.

### 6a. Before / after — a stat row

As `count` ticks from 1,199 to 1,200, proportional digits shift the value sideways on every update:

```tsx
import { Field } from "@y-core/forge/ui/core";

<Field label='Requests' orientation='horizontal'>
  <span class='text-2xl font-semibold tabular-nums tracking-tight text-foreground'>{count}</span>
</Field>;
```

## 7. Labels reuse `fieldLabelClasses`

<!-- rule:forge-ui-type-label-class --> A bespoke element that applies the constant reads as the same label, and `cn` lets an added class replace
only the property it names:

```tsx
import { cn, fieldLabelClasses } from "@y-core/forge/ui/core";

<span class={cn(fieldLabelClasses, "text-muted-foreground")}>Delivery window</span>;
```

`Label` takes `required` and renders its own marker, so a hand-written asterisk duplicates it.
