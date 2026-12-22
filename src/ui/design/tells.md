---
title: AI Tells
description: "Output patterns that mark a surface as machine-composed rather than designed — each one type-checks, renders, and is recognizable at a glance."
---

# AI tells

Every tell here is a Tier 2 Default (`UI_DESIGN_GUIDANCE.md` §2b).

## 1. Color and surface

- <!-- rule:forge-ui-tell-gradient-text --> **Gradient-clipped headline text.** `bg-gradient-to-r` with `bg-clip-text` and a transparent fill is the
  cheapest decoration available, and it encodes no state, hierarchy or brand that a token does not already hold.
- <!-- rule:forge-ui-tell-neon-accent --> **The violet-and-cyan accent and its glow.** A saturated purple nobody chose, with a colored glow behind
  the hero control, is a default that was never a decision. The glow implies a light source the rest of the page lacks.
- <!-- rule:forge-ui-tell-pure-black --> **A pure black page.** `--background` maps to the near-black `--gray-1`, so a true black ground can only
  have been typed, and it makes `--card` look like a mistake.
- <!-- rule:forge-ui-tell-glass-surface --> **Decorative glass on flat surfaces.** A `backdrop-blur` with a translucent fill claims the surface
  floats over content, and a card in the page flow has nothing behind it to blur.
- <!-- rule:forge-ui-tell-hard-shadow --> **An unblurred offset shadow.** `shadow-[4px_4px_0_...]` is a second outline wearing a shadow's name, from
  a different visual language than forge's light above the interface.

## 2. Structure and layout tells

- <!-- rule:forge-ui-tell-three-card-row --> **A row of exactly three equal cards.** Three is what a grid defaults to when nothing in the content
  asked for a count, and a reader can check the count against the data.
- <!-- rule:forge-ui-tell-eyebrow-kicker --> **An eyebrow above every heading.** A small uppercase tracked line such as "FEATURES" over every
  heading names nothing, because a label applied to every heading distinguishes none.
- <!-- rule:forge-ui-tell-numbered-sections --> **Numbered sections without a sequence.** Large faint `01`, `02`, `03` beside independent features
  assert an order the content does not have.
- <!-- rule:forge-ui-tell-uniform-spacing --> **Monotonous spacing at every level.** When each gap is chosen alone, the same default such as `gap-4`
  wins every time, and the reader has to find the group boundaries by reading.
- <!-- rule:forge-ui-tell-custom-scrollbar --> **Custom scrollbars over scrollable regions.** A `::-webkit-scrollbar` rule or a hand-built thumb
  rebuilds a platform control, and loses keyboard scrolling, overscroll and the reader's OS setting.

## 3. Type scale and setting tells

- <!-- rule:forge-ui-tell-adjacent-type-steps --> **A flat type hierarchy.** `text-sm`, `text-base`, `text-lg` and `text-xl` on one surface differ
  too little to read as levels, so the surface has four sizes and one hierarchy.
- <!-- rule:forge-ui-tell-justified-text --> **Justified body copy.** `text-justify` without hyphenation opens rivers between words, and it is worst
  at the measure `forge-ui-measure-cap` produces.
- <!-- rule:forge-ui-tell-undersized-text --> **Undersized UI text.** `text-xs` on paragraphs or button labels is content fitted into a box decided
  first; a control that does not fit steps down to `size='sm'` and no further (`forge-ui-density-floor-holds`).
- <!-- rule:forge-ui-tell-tracked-body --> **Letterspaced body copy.** `tracking-wide` on a paragraph applies a display treatment to reading text
  and slows the reader for nothing.

## 4. Invented and placeholder content

- <!-- rule:forge-ui-tell-lorem-ipsum --> **Lorem ipsum shipped as copy.** Latin filler in a `Card.Description` or a hero line hides whether the
  layout works for real copy, and it looks like content at a glance.

## 5. Icons and motion

- **A `Spinner` where a `Skeleton` belongs.** This tell is `forge-ui-state-skeleton-shape`, argued in
  [`07-states.md`](./reference/07-states.md#1-loading-skeleton-or-spinner) §1.
- **The modal reflex.** A `Dialog` for a small form or an optional panel is `forge-ui-catalog-overlay-weight`, argued in
  [`catalog.md`](./catalog.md#2c-overlays-and-disclosure) §2c; `forge-ui-depth-dialog-last` keeps `Dialog` for work that blocks.
- <!-- rule:forge-ui-tell-motion-everywhere --> **Motion on everything.** A fade per page, a stagger per list and a scale per card are motion added
  per element. A reader who does the task ten times a day pays for each. `forge-ui-density-motion-budget` and
  `forge-ui-marketing-motion-ceiling` bound the total.
- <!-- rule:forge-ui-tell-open-state-geometry --> **Geometry keyed on the open state.** Forge keeps an overlay painted through its exit fade, so
  `width` or `inset` under `:popover-open` collapses the panel while it still fades out.
