---
title: Forge UI Design Corpus
description: "The map of the design corpus: which file answers which question, how its tiers bind, the contract you work under, and where the API reference lives instead."
---

# Forge UI design corpus

This corpus is design judgment for composing `@y-core/forge/ui/core`, `@y-core/forge/ui/controls`, `@y-core/forge/ui/chrome`,
`@y-core/forge/ui/server`, `@y-core/forge/ui/client` and the tokens in `@y-core/forge/ui/assets/css/*.css`. Props, signatures and call examples
belong to the subpath READMEs that [`../README.md`](../README.md) lists.

## 1. Where to go

| The question in front of you | Read |
| --- | --- |
| What may I never do, whatever I was asked for? | [`floor.md`](./floor.md) |
| Which component do I reach for? | [`catalog.md`](./catalog.md) |
| Does this look generated rather than designed? | [`tells.md`](./tells.md) |
| Am I done? | [`preflight.md`](./preflight.md) |
| Several things look equally important. | [`reference/01-hierarchy.md`](./reference/01-hierarchy.md) |
| How much space goes between these? | [`reference/02-layout.md`](./reference/02-layout.md) |
| How many text sizes and weights, and how wide does the copy run? | [`reference/03-typography.md`](./reference/03-typography.md) |
| Which token is this shade, and does it hold in dark mode? | [`reference/04-color.md`](./reference/04-color.md) |
| How do I build a scale for a brand hue? | [`reference/04-color-authoring.md`](./reference/04-color-authoring.md) |
| Should this sit on a raised surface, or is a border enough? | [`reference/05-depth.md`](./reference/05-depth.md) |
| How do I lay out a field, and where does its error go? | [`reference/06-forms.md`](./reference/06-forms.md) |
| The list is empty, or loading, or it failed. | [`reference/07-states.md`](./reference/07-states.md) |
| Where does this control live — the shell, a rail, or the page? | [`reference/08-navigation.md`](./reference/08-navigation.md) |
| What happens on focus, on keyboard, while it is in flight? | [`reference/09-interaction.md`](./reference/09-interaction.md) |
| Can someone reach and read this without a mouse or full color vision? | [`reference/10-accessibility.md`](./reference/10-accessibility.md) |
| This region gets swapped in over the wire. | [`reference/11-htmx.md`](./reference/11-htmx.md) |
| How tight, how plain, how much movement? | [`reference/12-density.md`](./reference/12-density.md) |
| It is a landing page, not an app screen. | [`reference/13-marketing.md`](./reference/13-marketing.md) |
| I am auditing someone else's surface. | [`reference/14-review.md`](./reference/14-review.md) |
| There is a photograph or a glyph on this surface. | [`reference/15-media.md`](./reference/15-media.md) |
| I am about to write this behavior in script or in an older CSS idiom. | [`reference/16-platform.md`](./reference/16-platform.md) |

## 2. The two tiers and the citation scheme

A Floor rule binds whatever the brief says; a Default yields only to an explicit written brief from the consumer
([`UI_DESIGN_GUIDANCE.md` §2](../../../docs/UI_DESIGN_GUIDANCE.md#2-rule-tiers--floor-and-defaults)). A finding cites the `rule:forge-ui-…` id that
opens the paragraph arguing the rule, and `warden rules` prints its statement.

## 3. The working contract

Read [`floor.md`](./floor.md) first and always, then only the files §1 routes the task to. A build runs in this order:

1. Emit the Design Read (`forge-ui-design-read`, [`floor.md`](./floor.md) §1a).
2. Choose components from [`catalog.md`](./catalog.md).
3. Read the reference files the task names: a settings form pulls `06-forms.md` and `07-states.md`.
4. Build while you hold the Refuse half of the Floor.
5. Run [`preflight.md`](./preflight.md), and report its counts with each Default you departed from and the brief that allowed it.

A review replaces steps 2–4 with [`reference/14-review.md`](./reference/14-review.md).

## 4. Sources the corpus rests on

The design principles are re-derived from _Refactoring UI_ by Adam Wathan and Steve Schoger. The platform patterns that
[`reference/16-platform.md`](./reference/16-platform.md) replaces are the selection of **CSS Radar** (`cssradar.com`) and **modern-css.com**. Every
rule is restated in forge's own terms against forge's components, tokens and utilities.
