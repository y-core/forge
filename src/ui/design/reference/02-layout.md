---
title: Layout and Spacing
description: "Why most wrong-looking layouts are wrong in their distances rather than their structure, and the spacing scale that relates them."
---

# Layout and spacing

A layout that looks wrong is usually wrong in its distances, picked one at a time and related to nothing, rather than in its structure.

## 1. The scale is the vocabulary

- <!-- rule:forge-ui-layout-scale-step --> Every multiple of Tailwind's `0.25rem` unit is a legal utility, so the constraint is restraint rather
  than legality. The arbitrary lengths the Floor refuses are `forge-ui-spacing-scale-only`'s ([`floor.md`](../floor.md) §2c).
- <!-- rule:forge-ui-layout-step-distance --> Two values that close cannot both be deliberate, so the reader sees a slip rather than a second level.

## 2. Ambiguous spacing hides group boundaries

<!-- rule:forge-ui-layout-group-gap-ratio --> When the gap around a group equals the gap within it, the reader has to parse the content to find the
boundary.

### 2a. Worked example — a form

`FormField.Group` and `FormField.Set` set the gap between fields, and `FormField.Content` the gap within one; `src/ui/core/field-layout.tsx` owns
both. A `class='gap-2'` on both puts a field's description as close to the next field's label as to its own input, so leave the gaps alone.

<!-- rule:forge-ui-layout-field-gap-ladder --> The ratio between the two gaps tells fields apart from their parts, and moving one gap alone erases
it.

### 2b. Worked example — a card

- <!-- rule:forge-ui-layout-card-section-rhythm --> Each section brings its own padding, so the header and content sit apart while the title and its
  description sit close; padding the root flattens that into one distance.
- <!-- rule:forge-ui-layout-gap-over-margin --> A gap belongs to the parent and holds when a child is added, removed or reordered, where a margin
  travels with its child.

## 3. Stacking a pile with `Stack`

<!-- rule:forge-ui-layout-stack-depth --> A `Stack` is for a pile the reader will open, where the offset says "there is more" and the top item says
what.

## 4. Width and the measure

<!-- rule:forge-ui-layout-measure-container --> A container that spans the viewport is the absence of a layout decision.

| Region | Reach for |
| --- | --- |
| A body-copy column | `max-w-prose` |
| A centered form or settings panel | `max-w-md` to `max-w-xl` |
| A page's main content column | `max-w-5xl` to `max-w-7xl`, with `mx-auto` |
| A data table | no ceiling; bound the scroll instead |

## 5. Tables and lists

<!-- rule:forge-ui-table-not-list --> A `<table>` around one value per record hands assistive technology a grid to navigate for no gain, and gives
up the responsive collapse a list gets free.

## 6. Grouping without borders

<!-- rule:forge-ui-layout-border-budget --> A border around everything is the commonest mark of a machine-composed layout, and it is the loudest way
to say "these belong together".

| Force | Device | When |
| --- | --- | --- |
| Lightest | A `gap-*` ratio | Most groupings |
| Middle | A `--muted` panel, or a `Separator` between runs | The boundary matters, but the group is not an object |
| Heaviest | A `Card` | The group is an object the user acts on as a unit |

- <!-- rule:forge-ui-layout-separator-over-border --> A `Separator` sits between rows, so the last row has no stray line.
- <!-- rule:forge-ui-layout-muted-panel --> Inside a card, the `--muted` panel is the grouping that `forge-ui-no-nested-card` leaves open.

### 6a. Before / after — the bordered list

A `Card` per item inside `Card.Content` draws a second border inside the first, so the card dissolves into small ones. Separate the rows instead:

```tsx
import { Card, Separator } from "@y-core/forge/ui/core";

<Card.Content class='flex flex-col'>
  {items.map((item, index) => (
    <>
      {index > 0 ? <Separator /> : null}
      <div class='py-3 text-sm text-card-foreground'>{item.name}</div>
    </>
  ))}
</Card.Content>;
```

## 7. Bounding a region that grows

<!-- rule:forge-ui-layout-scroll-area-bound --> A list driven by data eventually outgrows its slot, which the main column absorbs and a sidebar or
panel beside it does not.

```tsx
import { ScrollArea } from "@y-core/forge/ui/core";

<ScrollArea class='h-72'>
  <ScrollArea.Viewport label='Rows' class='pe-3'>{rows}</ScrollArea.Viewport>
</ScrollArea>;
```

`ScrollArea.Viewport` keeps the platform's scrolling and scrollbar. Its height comes from the scale like any other distance.
