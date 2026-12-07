---
title: AI Tells
description: "Output patterns that mark a surface as machine-composed rather than designed — each one type-checks, renders, and is recognizable at a glance."
---

# AI tells

This document lists the output patterns that mark a surface as machine-composed rather than designed, for anyone who builds or reviews a forge UI
surface. None is a bug: each type-checks, renders and passes a test. Each is still recognizable at a glance to a reader who has seen generated
interfaces before.

Everything here is a Tier 2 Default (`UI_DESIGN_GUIDANCE.md` §2b), which only an explicit written brief may rebut. Where a tell is already a Floor
violation, the entry cites the Floor id rather than restating the rule. The entry then carries only what the Floor does not: why the pattern gets
generated, and what to reach for instead.

---

## 0. Quick Reference

- §1 Color and surface: the tells you can see before you read a word of the markup
- §1a Gradient-clipped headline text: the cheapest decoration, encoding nothing the token layer does not already hold
- §1b The violet-and-cyan accent and its glow: a hue that arrived with the output rather than the product
- §1c A pure black page: forge's dark ground is `--gray-1`, so true black can only have been typed
- §1d Decorative glass on flat surfaces: a blur applied where nothing sits behind it to blur
- §1e A hard offset shadow with no blur: a second outline wearing a shadow's name
- §1f `text-white/70` on a colored surface: why the opacity reflex keeps beating the paired token
- §2 Structure and layout tells: the tells in how the surface is assembled
- §2a Cards nested inside cards: every level of nesting in the data becoming a level of elevation in the markup
- §2b A row of exactly three equal cards: a count chosen by the grid rather than by the data
- §2c An eyebrow above every heading: a label applied uniformly, so no heading needed one
- §2d Numbered sections without a sequence: numbers asserting a sequence the content does not have
- §2e `h-screen` for a full window: correct on the desktop viewport it was written against, broken under phone chrome
- §2f Monotonous spacing at every level: every distance chosen independently, so the same default wins each time
- §2g Custom scrollbars over scrollable regions: re-implementing a platform control, losing keyboard scroll and the OS setting
- §2h A skipped heading level: the tag changed when the class was what needed changing
- §3 Type scale and setting tells: the tells in the text itself
- §3a A flat type hierarchy: four adjacent steps, so four sizes and one hierarchy
- §3b Justified body copy: a print convention without the hyphenation engine that makes it work
- §3c Undersized UI text: content fitted to a box that was decided first
- §3d Letterspaced body copy: a display treatment applied to reading text
- §4 Invented and placeholder content: the tells in what the slots were filled with
- §4a Fabricated metrics in number slots: a slot the size of a number, filled because inventing one was easier
- §4b Placeholder names and identities: the row needed a name, so a name was produced
- §4c Testimonials from invented people: a factual claim about strangers, and the most damaging form of invented data
- §4d Lorem ipsum shipped as copy: unreviewable filler that survives because it looks like content
- §5 Icons and motion: the tells in the glyphs and the movement
- §5a Emoji used as icons: a different drawing on every OS, and a name nobody chose
- §5b Hand-rolled inline SVG: path data recalled rather than drawn, disagreeing with every other glyph
- §5c A `Spinner` where a `Skeleton` belongs: shape-agnostic, therefore always available, and a reflow
- §5d The modal reflex: the most recognizable container becoming the answer to "put this somewhere"
- §5e Motion on everything: motion added per element rather than authored as a moment
- §5f Geometry keyed on the open state: the panel is described where it is first seen, so it collapses while its exit is still fading

---

## 1. Color and surface

### 1a. Gradient-clipped headline text

<!-- rule:forge-ui-tell-gradient-text --> A headline set with `bg-gradient-to-r` plus `bg-clip-text` and a transparent fill. It reads as generated
because it is the cheapest available decoration and it encodes nothing. The gradient carries no state, no hierarchy and no brand that the token
layer does not already hold, so it is applied to whichever line happened to be the biggest.

### 1b. The violet-and-cyan accent and its glow

<!-- rule:forge-ui-tell-neon-accent --> A saturated purple `--primary` nobody chose, with a colored `shadow` behind the hero control. It reads as
generated because it is a default that was never a decision. The hue arrives with the output rather than with the product, and the glow is a light
source that the rest of the page does not have. Until a brief names the brand, `--primary` keeps the muted accent that
`src/ui/assets/css/theme-base.css` maps it to and `src/ui/assets/css/theme-neutral.css` defines.

### 1c. A pure black page

<!-- rule:forge-ui-tell-pure-black --> `bg-black`, or a hex literal for the same, as the dark-mode ground. It reads as generated because forge's
dark mode never produces it. `--background` maps to `--gray-1`, which is a near-black rather than black, so a true black surface can only have been
typed in. A true black ground also puts maximum contrast against every border on the page, and it makes `--card` at `--gray-2` look like a mistake.
`forge-ui-color-token-only` refuses a hex literal either way.

### 1d. Decorative glass on flat surfaces

<!-- rule:forge-ui-tell-glass-surface --> `backdrop-blur` with a translucent white or black fill on a card, a header or a panel. It reads as
generated because the blur is applied where nothing is behind it to blur. Translucency is a claim that the surface floats over content, and a card
in the page flow does not.

### 1e. A hard offset shadow with no blur

<!-- rule:forge-ui-tell-hard-shadow --> `shadow-[4px_4px_0_...]`, or the same shape hand-built from a border. It reads as generated because it is a
second outline wearing a shadow's name. Forge's shadows stand in for a light above the interface. An unblurred offset is a graphic device from a
different visual language, dropped onto one element.

### 1f. `text-white/70` on a colored surface

<!-- rule:forge-ui-tell-opacity-foreground --> A Floor violation — `forge-ui-foreground-pairing`. What the Floor does not say is why it keeps
appearing. It is the shortest way to make a foreground look "secondary" without looking up which token the background pairs with. It also happens to
look fine on the one surface it was written against.

---

## 2. Structure and layout tells

### 2a. Cards nested inside cards

<!-- rule:forge-ui-tell-nested-card --> A Floor violation — `forge-ui-no-nested-card`. It appears because "group these things" and "this is a group"
are the same instruction to a generator. As a result, every level of nesting in the data becomes a level of elevation in the markup.

### 2b. A row of exactly three equal cards

<!-- rule:forge-ui-tell-three-card-row --> A row of three features, three tiers or three benefits — always three, always the same width, always the
same internal composition. It reads as generated because three is what a grid defaults to when nothing in the content asked for a count. A reader
can verify the count against the source of the data.

### 2c. An eyebrow above every heading

<!-- rule:forge-ui-tell-eyebrow-kicker --> A small uppercase tracked line, such as "FEATURES" or "HOW IT WORKS", over each `Card.Title` or section
heading. It reads as generated because it is applied uniformly. An eyebrow names the section that a heading belongs to, so a surface where every
heading has one is a surface where no heading needed one. A `Badge` `outline` is usually the better form of that single eyebrow.

### 2d. Numbered sections without a sequence

<!-- rule:forge-ui-tell-numbered-sections --> `01`, `02`, `03` set large and faint beside each heading. It reads as generated because the numbers
assert a sequence that the content does not have. Independent features are not steps, and numbering them tells the reader to read in an order that
does not matter. Where the order is real, the numbers are content rather than decoration.

### 2e. `h-screen` for a full window

<!-- rule:forge-ui-tell-h-screen --> A Floor violation, stated in [`floor.md`][floor]. It persists because it is the obvious way to say "fill the
window", and because it looks correct on the desktop viewport it was written against. The failure is visible only on a phone, under the browser
chrome.

### 2f. Monotonous spacing at every level

<!-- rule:forge-ui-tell-uniform-spacing --> Every gap on the surface is the same value: `gap-4` between fields, between groups, between sections and
inside the card. It reads as generated because uniform spacing is the result when each distance is chosen independently and the same default wins
every time. It leaves the reader to find the group boundaries by reading the content.

### 2g. Custom scrollbars over scrollable regions

<!-- rule:forge-ui-tell-custom-scrollbar --> A `::-webkit-scrollbar` rule or a hand-built thumb over a region that is already scrollable. It reads
as generated because it re-implements a platform control that forge styles only through `scrollbar-color` and `scrollbar-width`. The
re-implementation loses keyboard scrolling, the platform's overscroll behavior and the reader's own OS setting.

### 2h. A skipped heading level

<!-- rule:forge-ui-tell-heading-skip --> A Floor violation — `forge-ui-heading-order`. It arrives one way almost every time: the heading needed to
be smaller, so the tag was changed instead of the class.

---

## 3. Type scale and setting tells

### 3a. A flat type hierarchy

<!-- rule:forge-ui-tell-adjacent-type-steps --> Every step is one notch from the last: `text-sm`, `text-base`, `text-lg` and `text-xl` on one
surface. It reads as generated because adjacent steps differ by too little to read as different, as `forge-ui-type-scale-jump` measures. Each jump
looks like an inconsistency rather than a level, so the surface has four sizes and one hierarchy.

### 3b. Justified body copy

<!-- rule:forge-ui-tell-justified-text --> `text-justify` on a paragraph column. It reads as generated because it is a print convention applied
without the hyphenation engine that makes it work. The browser opens rivers of white space between words instead. The effect is worst at exactly the
measure that `forge-ui-measure-cap` produces. Justification without hyphenation costs readability at every width.

### 3c. Undersized UI text

<!-- rule:forge-ui-tell-undersized-text --> `text-xs` on paragraphs, on button labels, or on anything else written to be read. It reads as generated
because it is the visual signature of content fitted into a box that was decided first, like a screenshot shrunk to fit. Small text needs more
contrast than it was given, not less. A control that does not fit moves down the `resolveButtonClasses` size scale to `sm` and no further, per
`forge-ui-density-floor-holds`.

### 3d. Letterspaced body copy

<!-- rule:forge-ui-tell-tracked-body --> `tracking-wide` or `tracking-wider` on a paragraph. It reads as generated because it is a display treatment
applied to reading text. Tracking exists to compensate for large sizes and for uniform all-caps letterforms. Added to a paragraph, it slows the
reader down in exchange for nothing.

---

## 4. Invented and placeholder content

### 4a. Fabricated metrics in number slots

<!-- rule:forge-ui-tell-invented-metric --> A Floor violation — `forge-ui-no-fabricated-data`. It happens because a layout has a slot the size of a
number, and generating a plausible number is easier than reporting that there is none. "+312%" and "12,000 teams" are the shapes that fit.

### 4b. Placeholder names and identities

<!-- rule:forge-ui-tell-placeholder-identity --> A Floor violation — `forge-ui-no-fabricated-data`: "John Doe", "Acme Inc" or "jane@example.com"
beside a stock `Avatar`. The reflex is the same as for a fabricated metric (§4a): the row needs a name, so a name is produced.

### 4c. Testimonials from invented people

<!-- rule:forge-ui-tell-invented-testimonial --> A Floor violation — `forge-ui-no-fabricated-data`, and the most damaging form of it. A quote
attributed to a named person at a named company is a factual claim about strangers. It is generated for the same reason as the rest: the section
shape exists and the content does not.

### 4d. Lorem ipsum shipped as copy

<!-- rule:forge-ui-tell-lorem-ipsum --> Latin filler left in a `Card.Description`, an `Alert.Description` or a hero supporting line. It reads as
generated because it is unreviewable: nobody can tell whether the layout works for the real copy. It survives into production because it looks like
content at a glance.

---

## 5. Icons and motion

### 5a. Emoji used as icons

<!-- rule:forge-ui-tell-emoji-icon --> A Floor violation — `forge-ui-real-icons`. It happens because an emoji is available without a sprite, a fetch
or a name. An emoji, however, renders in the reader's platform font, so the same glyph is a different drawing on every OS. It also carries a name in
the accessibility tree that nobody chose. The binding to use instead is the one that `forge-ui-real-icons` names.

### 5b. Hand-rolled inline SVG

<!-- rule:forge-ui-tell-inline-svg --> Also `forge-ui-real-icons`. The path data is usually recalled rather than drawn, so the `viewBox`, the stroke
width and the optical size disagree with every other glyph on the page. Each copy is also a separate thing to change when the icon set moves.
Through the binding, the path data and the `viewBox` come from the sprite, and `Icon` sets `aria-hidden` by default.

### 5c. A `Spinner` where a `Skeleton` belongs

<!-- rule:forge-ui-tell-spinner-reflex --> A centered spinner in a region whose shape is already known. It reads as generated because the spinner is
shape-agnostic and therefore always available. It needs no thought about what is arriving, and it costs the reader a reflow when the content lands.

### 5d. The modal reflex

<!-- rule:forge-ui-tell-modal-reflex --> A `Dialog` for a two-field form, a detail view or an optional filter panel. It reads as generated because
`Dialog` is the most recognizable container in the library, so it becomes the answer to "put this somewhere". It spends the top layer and the
reader's whole attention on something that blocks nothing. The lightest-overlay order is `forge-ui-catalog-overlay-weight`'s, and
reserving `Dialog` for work that blocks is `forge-ui-depth-dialog-last`'s.

### 5e. Motion on everything

<!-- rule:forge-ui-tell-motion-everywhere --> A fade on the page, a stagger on the list, a scale on each card and a transition on every hover. It
reads as generated because motion is added per element rather than authored as a moment. Nothing is being explained, so the interface reads as
performing, and a reader who does the task ten times a day pays for all of it. The moment is `forge-ui-interaction-one-moment`'s, the properties are
`forge-ui-interaction-no-motion-on-layout`'s, and the budget is `forge-ui-density-motion-budget`'s. A raised motion dial is still bounded by
`forge-ui-marketing-motion-ceiling`. Every moment stays subject to `forge-ui-reduced-motion`, which is Floor.

### 5f. Geometry keyed on the open state

<!-- rule:forge-ui-tell-open-state-geometry --> A popover or dialog whose `width`, `max-height`, `padding` or `inset` sits in its `:popover-open` or
`[open]` rule rather than its base rule. It reads as generated because the open state is where the panel is first seen, so every property that
describes it is written there. Forge, however, keeps an overlay painted through its exit fade after that state stops matching. The panel therefore
collapses to its closed geometry while it is still fading out. `Collapsible`'s `block-size` is a geometry change that is itself the motion.

[floor]: ./floor.md
