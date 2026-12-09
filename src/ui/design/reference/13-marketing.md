---
title: Marketing Surfaces
description: "Where a marketing page may depart from forge's product-UI defaults under a written brief, and which Floor rules hold there unchanged."
---

# Marketing surfaces

**This file is conditional: it covers forge's secondary target, the marketing page.** Forge's primitives, its dial defaults and every other file in
this corpus are tuned for product and app UI — surfaces that a user visits repeatedly to finish a task. A landing page is the opposite case. A
visitor sees it on a single visit, before deciding anything, so variance earns attention rather than costing recognition. The reader is an
author composing a marketing surface.

Read this file as a **standing case for a written brief**, in the sense of `docs/UI_DESIGN_GUIDANCE.md` §2c. The case raises the dials of
`12-density.md` from their ratified app-UI defaults (`UI_DESIGN_GUIDANCE.md` §8) toward the values set by the "A public landing page" row of
`12-density.md` §1.

## 0. Quick Reference

- §1 What changes on a marketing surface: type steps, vertical rhythm, the hero, the one accent moment
- §2 Building from existing components: which primitive serves which marketing section
- §2a Before / after — the hero: a card framing the thesis as one item, against a plain section
- §3 What does not change: every Floor rule, and the fabrication rule most of all
- §4 Motion at 5: one entrance per section, and nothing that moves without the reader

---

## 1. What changes on a marketing surface

A Floor rule, `forge-ui-marketing-brief-required` in `floor.md`, decides whether these levers apply at all.

<!-- rule:forge-ui-marketing-authenticated-stays-app --> A signed-in user is in the middle of a task, so a page behind authentication reads
as part of the app. A hero and marketing type steps on an upgrade prompt or a feature announcement break the rhythm of the screens around it
and pull attention from the work the user came for. Only the brief knows that a surface is meant to sell, which is why the brief has to say so.

A marketing page changes the levers below and nothing else. Everything else on the page is
composed exactly as it would be in the app.

| Lever | App default | Marketing | Terminates in |
| --- | --- | --- | --- |
| Type steps | `text-sm` body, `text-base` titles set apart by weight, `text-2xl` page headings | `text-base` body, `text-4xl`+ for the hero line | Tailwind type scale |
| Vertical rhythm | `p-6`, `gap-6` between sections | `py-16` or more per section, `gap-8` or more inside one | Tailwind spacing scale |
| The hero | none — a page starts at its content | one, at the top, carrying the single message | `Card`-free plain section |
| The accent moment | none | exactly one element using `--primary` as a surface | `bg-primary text-primary-foreground` |

<!-- rule:forge-ui-marketing-hero-once --> A second hero asks a stranger to pick a message before they have read one, and it reads as the page
starting over.

<!-- rule:forge-ui-marketing-type-step-jump --> A headline one step above its supporting line reads as a larger paragraph. The wider jump is what
reads as a different voice, and keeping the large steps to the hero keeps that voice its own.

<!-- rule:forge-ui-marketing-vertical-rhythm --> A stranger scans a marketing page band by band, and the space between bands is what tells them
where one claim ends. At app density the bands close up and the page reads as one long claim.

<!-- rule:forge-ui-marketing-one-accent --> A filled `--primary` surface says "this is the action". A second one makes the visitor compare two
calls before taking either.

## 2. Building from existing components

Forge ships no marketing-specific components, and a landing page needs none. A landing page is built from the existing primitives at a different
rhythm.

| Section | Component | How it is used |
| --- | --- | --- |
| Feature group | `Card` | One `Card` per feature, `Card.Title` + `Card.Description`, no footer button per card |
| Status or category label | `Badge` | `appearance="outline"` for a category, `tone="primary"` for the one thing genuinely new |
| FAQ | `Accordion` | `Accordion.Item` / `.Trigger` / `.Content` — native `<details>`, so it works with no JavaScript |
| Announcement or notice bar | `Alert` | `neutral` for news, `info` for a neutral fact; `destructive` only for a real service failure, never `warning` |
| Email or trial capture | `Dialog` | `Dialog.Trigger` opens it; the platform owns backdrop and Escape |
| A named person | `Avatar` | Only with a real person's real image or initials via `Avatar.Fallback` |
| Section separation | `Separator` | Between bands, in place of a border on each `Card` |

<!-- rule:forge-ui-marketing-card-feature-group --> A `Button` on every card turns a grid the reader scans into a row of competing calls, most
of them pointing at the same place.

<!-- rule:forge-ui-marketing-accordion-faq --> A reader comes to an FAQ for one answer. An `Accordion` shows every question and opens the one
they came for, where stacked cards make them scroll past the rest.

<!-- rule:forge-ui-marketing-alert-notice --> A notice bar sits on every page, so its tone is read before its words, and a warning tone there
tells a stranger that something is wrong with the product.

<!-- rule:forge-ui-marketing-dialog-capture --> A dialog the visitor did not ask for takes the page away from them mid-read, and a form met that
way is dismissed before it is read.

### 2a. Before / after — the hero

```tsx
import { Badge, Button, Card } from "@y-core/forge/ui/core";

<Card class='p-6'>
  <Card.Header>
    <Badge tone='primary' appearance='solid'>
      New
    </Badge>
    <Card.Title>Ship faster</Card.Title>
    <Card.Description>Trusted by 12,000 teams. 312% faster deploys.</Card.Description>
  </Card.Header>
  <Card.Footer>
    <Button>Start free trial</Button>
    <Button>Book a demo</Button>
  </Card.Footer>
</Card>;
```

The first version costs the page everything a hero is for. A `Card` frames the message as one item among many rather than as the page's thesis.
The type steps are the app's, and two primary buttons mean no primary action. The two numbers are invented, which violates the Floor rule
`forge-ui-no-fabricated-data` and is not a taste note.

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

The second version uses two text colors and one accent, caps the measure, and makes one claim, which is true of the product it describes.

## 3. What does not change

**Every Floor rule holds unchanged on a marketing page.** The dials of `12-density.md` are Tier 2 Defaults. The Floor has no tier above it, and no
brief reaches it. The Floor rules below apply to a marketing page as follows:

- `forge-ui-color-token-only` — express a brand hue by overriding `--primary` in the app's stylesheet, not by writing a hex literal into a hero's
  `class`.
- `forge-ui-contrast-floor` — large display type at low contrast is a standing accessibility failure on marketing pages. The rule's large-text
  threshold holds in both themes.
- `forge-ui-focus-ring` and `forge-ui-hit-target` — a hero button is still a button.
- `forge-ui-reduced-motion` — a scroll-triggered animation is the motion most often written with no `motion-reduce:` path, because motion 5 is
  where it first appears.
- `forge-ui-heading-order` — the hero `<h1>` is the page's only one, and section headings descend from it without a skip.
- `forge-ui-one-radius` — a marketing page is not the place to introduce a second corner radius.

<!-- rule:forge-ui-marketing-no-invented-proof --> "Trusted by 12,000 teams", "312% faster", a quote attributed to a fictional VP of Engineering
and an `Avatar` holding a stock face are each a fabrication under `forge-ui-no-fabricated-data`. Shipping one is worse on a marketing surface than
anywhere else in the product,
because a marketing surface is a claim to a stranger.

<!-- rule:forge-ui-marketing-avatar-real-person --> A face beside a claim is read as the person making it, so a stock face or invented initials
attach the claim to nobody.

<!-- rule:forge-ui-marketing-omit-unfilled-section --> A stranger cannot tell sample content from a claim the product makes, and a section left
out costs nothing they would notice.

## 4. Motion at 5

<!-- rule:forge-ui-marketing-motion-ceiling --> The raised motion dial buys entrance transitions on scroll and a longer duration on state changes.
It does not buy anything that moves without the user causing it.
