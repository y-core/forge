---
title: Marketing Surfaces
description: "Where a marketing page may depart from forge's product-UI defaults under a written brief, and which Floor rules hold there unchanged."
---

# Marketing surfaces

This file applies only to a marketing page that a written brief names (`forge-ui-marketing-brief-required`). A visitor sees a landing page once,
before deciding anything, so variance earns attention there instead of costing recognition. The brief raises the dials to the "A public landing
page" row of [`12-density.md` §1](./12-density.md#1-inferring-the-dials-from-the-brief).

## 1. What changes on a marketing surface

<!-- rule:forge-ui-marketing-authenticated-stays-app --> A signed-in user is mid-task, and a hero on an upgrade prompt breaks the rhythm of the
screens around it. Only the brief knows that a surface is meant to sell.

A marketing page changes these levers and composes everything else as the app does.

| Lever | App default | Marketing |
| --- | --- | --- |
| Type steps | `text-sm` body, `text-2xl` page headings | `text-base` body, `text-4xl` and up for the hero line |
| Vertical rhythm | `p-6`, `gap-6` between sections | `py-16` or more per section, `gap-8` or more inside one |
| The hero | none | one plain section at the top, with no `Card` |
| The accent moment | none | one `bg-primary text-primary-foreground` element |

<!-- rule:forge-ui-marketing-hero-once --> A second hero asks a stranger to pick a message before reading one, and the page reads as starting over.

<!-- rule:forge-ui-marketing-type-step-jump --> A headline one step above its supporting line reads as a larger paragraph, not a different voice.

<!-- rule:forge-ui-marketing-vertical-rhythm --> The space between bands tells a scanning stranger where one claim ends.

<!-- rule:forge-ui-marketing-one-accent --> A second filled `--primary` surface makes the visitor compare two calls before taking either.

## 2. Building from existing components

Forge ships no marketing components, and a landing page needs none.

| Section | Component | Use |
| --- | --- | --- |
| Feature group | `Card` | `Card.Title` and `Card.Description`, no footer button |
| Category label | `Badge` | `appearance="outline"`; `tone="primary"` only for the one new thing |
| FAQ | `Accordion` | native `<details>`, so it works with no JavaScript |
| Notice bar | `Alert` | `neutral` or `info`; never `warning` |
| Email or trial capture | `Dialog` | opened by `Dialog.Trigger` |
| Section separation | `Separator` | between bands, instead of a border on each `Card` |

<!-- rule:forge-ui-marketing-card-feature-group --> A `Button` on every card turns a scannable grid into competing calls, most pointing at one
place.

<!-- rule:forge-ui-marketing-accordion-faq --> A reader comes to an FAQ for one answer, and stacked cards make them scroll past the rest.

<!-- rule:forge-ui-marketing-alert-notice --> A notice bar's tone is read before its words, and a warning tone tells a stranger the product is
broken.

<!-- rule:forge-ui-marketing-dialog-capture --> A dialog the visitor did not ask for interrupts their reading, and they dismiss the form unread.

```tsx
import { Button } from "@y-core/forge/ui/core";

<section class='flex flex-col items-center gap-8 px-6 py-24 text-center'>
  <h1 class='max-w-prose text-3xl font-semibold tracking-tight text-balance text-foreground md:text-5xl'>Ship faster</h1>
  <p class='max-w-prose text-lg text-pretty text-muted-foreground'>Deploy on every merge, with a rollback that takes one click.</p>
  <div class='flex gap-3'>
    <Button size='lg'>Start free trial</Button>
    <Button tone='neutral' appearance='ghost' size='lg'>
      Read the docs
    </Button>
  </div>
</section>;
```

## 3. What does not change

Every Floor rule holds on a marketing page, and no brief reaches it. The ones a marketing page most often breaks:

- `forge-ui-color-token-only`: a brand hue overrides `--primary` in the stylesheet, never a hex literal in a hero's `class`.
- `forge-ui-contrast-floor`: low-contrast display type fails in both themes.
- `forge-ui-reduced-motion`: motion 5 is where a scroll-triggered animation first appears without a `motion-reduce:` path.
- `forge-ui-heading-order`: the hero `<h1>` is the only one, and section headings descend from it.
- `forge-ui-one-radius`: a marketing page adds no second corner radius.

<!-- rule:forge-ui-marketing-no-invented-proof --> "Trusted by 12,000 teams", a quote from a fictional VP and a stock face in an `Avatar` each break
`forge-ui-no-fabricated-data`, and a marketing surface is a claim to a stranger.

<!-- rule:forge-ui-marketing-avatar-real-person --> A face beside a claim is read as the person making it.

<!-- rule:forge-ui-marketing-omit-unfilled-section --> A stranger cannot tell sample content from a claim, and an omitted section costs nothing they
notice.

## 4. Motion at 5

<!-- rule:forge-ui-marketing-motion-ceiling --> The raised dial buys entrance transitions on scroll and longer state transitions, never motion the
user did not cause.
