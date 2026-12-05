---
title: Interaction
description: "Focus, keyboard, control state and motion — how a surface responds to being used rather than looked at."
---

# Interaction

This document sets how a surface responds to focus, keyboard, control state and motion. Its reader is an author or agent composing a forge
surface. Everything here is Tier 2 — a written brief may rebut any of it. A brief shall not rebut the Floor rules it leans on
(`forge-ui-focus-ring`, `forge-ui-hit-target`, `forge-ui-reduced-motion`); see [`../floor.md`][floor].

The through-line: **forge already implements the interaction models.** Almost every rule below is "call the controller forge ships" rather than
"write this behavior".

---

## 0. Quick Reference

- §1 Focus: the ring and the target: one ring, one token, drawn inside the control, and the `focus-visible` variant
- §1a The ring token and where it is drawn: why `--ring` is a solid step, and the outset exception
- §1b `focus-visible`, never bare `focus`: the ring that flashes on every mouse press
- §1c Fixing an undersized target: move up the size scale rather than padding a smaller control
- §2 Adopt forge's composite keyboard models: adopt the shipped composite models rather than writing a second one
- §2a `mountRovingFocus` and the radio exception: what the controller supplies, and where the platform already does
- §2b The initial tab stop: `ACTIVE_COMPOSITE_ITEM`, and why `Toolbar` does not derive it
- §2c Listbox shapes and registered scopes: where focus lives during the interaction, and who mounts the controller
- §3 Disabled, read-only, hidden: three ways to withhold a control, and what each one tells the reader
- §4 Motion as response, never performance: one moment per interaction, at the ratified motion dial
- §4a Declarative entry and exit: `starting:`, `transition-discrete`, and keeping a popover in the top layer
- §4b Popups and trigger state: no bare `display` utility, and reading the popup's state with `:has()`
- §4c Duration and animatable properties: under 200ms in, shorter out, `transform` and `opacity` only

---

## 1. Focus: the ring and the target

### 1a. The ring token and where it is drawn

<!-- rule:forge-ui-interaction-ring-token --> The ring color is `--ring`, declared once in `src/ui/assets/css/theme-base.css` and resolving through
`--gray-11`, whose value the scheme file supplies per mode — so the same class is legible in both. It is a **solid step in both modes**, one step
beyond `--input`: a mix carrying alpha composites against whatever is behind it, so the value measured is not the value that paints. A focus
indicator is non-text contrast under WCAG 1.4.11 and has a 3:1 floor of its own, so it cannot be expressed as a tint. Visibility itself is the Floor
(`forge-ui-focus-ring`); this rule is about not inventing a second treatment beside it. That is also why `forge-ui-platform-color-mix` in
[`16-platform.md`][platform] excludes ring, border and outline tokens from the derived form it otherwise asks for.

**Forge's own controls draw that ring _inside_ the element**, through the `focus-ring` utility. An outer ring is wrong on any control that shares an
edge with a neighbor — inside a `Join` it cuts the group's silhouette in two — and it is not something a caller can correct from the call site.

Inset, the ring is read against the element's **own** surface rather than the page, and `--ring` is a gray step that all but vanishes against
`--primary` and `--destructive` in light. So a solid fill rings in the same foreground it paints its own label with — already audited at 4.5:1
against that fill — and every other appearance rings in `--ring`, which the audit holds to the 3:1 non-text floor. The audited pairs and their
floors are `CONTRAST_PAIRS` and `CRITERION` in `src/ui/contracts/theme/contrast-pairs.ts`. The choice is one custom property, set per appearance
in `src/ui/core/utils/tone.ts`.

There is one exception, `focus-ring-outset`: a control whose box **is** its content has no interior to spend two pixels of. An inline `Link`'s ring
would cross its own glyphs and a 16px checkbox or radio would lose the indicator to it — and neither shares an edge with a neighbor, which is what
the inset default exists for. `Switch` is the same exception, spelled `peer-focus-visible:` because its track is the input's sibling.

Your own elements carry no tone tokens, so the rule's default classes, `focus-visible:ring-2 focus-visible:ring-ring`, stay the right choice for
them. Use `focus-ring` when you are composing forge's controls.

### 1b. `focus-visible`, never bare `focus`

<!-- rule:forge-ui-interaction-focus-visible --> `focus` fires on a mouse click too, so a ring flashes on every button press and trains the reader
to ignore it. `focus-visible` is the browser's own judgment about whether the user is navigating by keyboard, and it is a better judgment than any
heuristic written at the call site.

The one exception is WebKit, which does not count an arrow- or script-focused radio as `:focus-visible`, so a chip built on a visually hidden
radio would lose its ring there. `focus-ring` therefore also matches `:has(:focus)` on WebKit alone, behind an `@supports` engine test, at the cost
of a ring after a pointer press on WebKit. A ring on every engine and a script keyboard-modality flag were both rejected.

### 1c. Fixing an undersized target

<!-- rule:forge-ui-interaction-size-from-button --> 28px (`h-7`) is the Floor, which every shipped shape's `sm` clears (`forge-ui-hit-target`).
Which size an icon-only control takes is [`01-hierarchy.md`][hierarchy]'s (`forge-ui-hierarchy-icon-button-size`), and how the scale shifts under
density is [`12-density.md`][density]'s (`forge-ui-density-button-size`); this rule is only about the remedy. Ad-hoc padding produces a row of
controls whose boxes disagree by two or three pixels each — visible as a ragged edge, and untraceable to any one line.

```tsx
import { Button } from "@y-core/forge/ui/core";

// Wrong — a hand-built box that is neither on the scale nor the same height as its neighbors.
<button class="rounded-md px-2.5 py-1.5 text-sm focus:outline-none">Retry</button>;

// Costs: a ragged control row, a focus ring that flashes on mouse clicks, and a target under the floor.

// Right.
<Button tone="neutral" appearance="outline" size="sm">Retry</Button>;
```

---

## 2. Adopt forge's composite keyboard models

Forge ships the composite keyboard models. The rule is to adopt them. The reason is not effort: two models on one page make the arrow keys mean
different things, depending on where the reader is.

### 2a. `mountRovingFocus` and the radio exception

<!-- rule:forge-ui-interaction-adopt-composite --> `mountRovingFocus` takes the composite's root and a `RovingFocusOptions` object
(`src/ui/client/types.ts`). It resolves items live from the DOM on every interaction, skips disabled items, reads direction from the element so
an RTL island navigates as RTL, and returns a disposer.

<!-- rule:forge-ui-interaction-no-roving-radio --> The platform already supplies the whole roving-tabindex contract for radios sharing a `name`: one
tab stop, arrow keys that move _and_ check, Home/End. Mounting the controller beside it gives arrow keys two handlers, and the second one moves
focus without checking, so the group's value and its focus stop agreeing.

How `Filter`'s chips collapse and where they sit are Floor: `forge-ui-interaction-filter-collapses` and
`forge-ui-interaction-filter-group-required`, in [`../floor.md`][floor].

### 2b. The initial tab stop

<!-- rule:forge-ui-interaction-active-item --> The marked item is the pressed tool, the selected tab or the checked radio.
**`Toolbar` does not derive it**, deliberately: a toolbar may have several items pressed at once, and the marker is singular — the controller
takes the first one marked and ignores the rest. Which of them the tab stop belongs on is the app's answer, not one `pressed` can give. Without
the marker a composite that shows a selection puts the tab stop somewhere else, and the first Tab press moves focus to a row that is not the one
highlighted.

### 2c. Listbox shapes and registered scopes

<!-- rule:forge-ui-interaction-activedescendant --> The discriminator is where focus lives during the interaction. The platform gives `<select>` the
popup, the typeahead, Home/End, and the mobile picker, for no script at all; a roving-focus controller calls `item.focus()`, which is right for a
composite whose items are the focus targets and wrong for a list a user reads while typing somewhere else. Forge ships no combobox controller, so a
control that needs an editable field over a filtered list is one you own end to end.

<!-- rule:forge-ui-interaction-named-controllers --> Under `@y-core/forge/ui/core/client`, the controllers of the shipped components are already
registered as scopes. The usual correct amount of code is therefore the side-effect import and nothing else.

```tsx
// Wrong — a bare row of buttons, with arrow keys wired up by a hand-written listener elsewhere.
<div class='flex gap-1' data-ref='tool-row'>
  {tools.map((t) => (
    <button type='button' class='…'>
      {t.label}
    </button>
  ))}
</div>;

// Costs: two arrow-key models in one document; no typeahead, no Home/End, no disabled-skip, no RTL.

// Right — the shipped composite, with the initial tab stop declared.
import { Toolbar } from "@y-core/forge/ui/core";
import { ACTIVE_COMPOSITE_ITEM } from "@y-core/forge/ui/contracts";

<Toolbar label='Tools'>
  {tools.map((t) => (
    <Toolbar.Button {...(t.id === activeTool ? { [ACTIVE_COMPOSITE_ITEM]: "" } : {})}>{t.label}</Toolbar.Button>
  ))}
</Toolbar>;
```

---

## 3. Disabled, read-only, hidden

Each of these withholds a control, and each communicates something different. Withholding a whole _subtree_ is a different matter again and belongs
to `forge-ui-platform-inert` in [`16-platform.md`][platform].

| The situation | Use | What the reader learns |
| --- | --- | --- |
| The action is unavailable _right now_, and something the reader can do would change that | enabled control + inline explanation, or `Alert` on attempt | what to do next |
| The action is unavailable and nothing the reader does changes it in this view | `disabled` + adjacent text | that it exists, and that it is not for them here |
| The value is real and worth reading, but not editable | `readonly` on the control | the value, and that it is settled |
| The reader has no permission for this capability at all | omit it | nothing — correctly |
| The control is mid-flight on a request | `hx-disable` (see [`11-htmx.md`][htmx]) | that the request is running |

<!-- rule:forge-ui-interaction-disabled-last --> A disabled `Button` has no hover, no focus, and no accessible way to ask why; it is the one control
state that cannot answer a question about itself.

<!-- rule:forge-ui-interaction-readonly-not-disabled --> A `readonly` input stays focusable, stays selectable and stays copyable, and it still
submits.

<!-- rule:forge-ui-interaction-hide-vs-disable --> A control that disappears and reappears as state changes makes the layout jump and gives the
reader nothing to reason about.

<!-- rule:forge-ui-interaction-hover-not-required --> Touch has no hover, and a keyboard user reaches a hover-revealed row action only if it is also
revealed by `focus-within`.

---

## 4. Motion as response, never performance

Forge ratifies a restrained motion dial for app UI ([`UI_DESIGN_GUIDANCE.md`][udg-8] §8). That setting is what the rules below encode:
movement that reads as the interface _responding_, and never as the interface performing.

<!-- rule:forge-ui-interaction-one-moment --> A moment is a set of changes started together, on one duration and one easing, so a dialog that fades
its backdrop as it scales its panel is one moment. A panel that scales and then slides its title in afterwards is two, and the reader waits for
both. _Which_ changes may carry motion at all is [`12-density.md`][density]'s (`forge-ui-density-motion-budget`); this rule bounds how much motion
any one of them gets.

### 4a. Declarative entry and exit

<!-- rule:forge-ui-interaction-transition-controller --> `starting:` compiles to `@starting-style`, which the style engine applies before the first
painted frame, and `transition-discrete` is `transition-behavior: allow-discrete`, which keeps `display` and `overlay` animatable so the element
stays painted and in the top layer for the whole exit. Add `overlay` to the transition list on a popover: no JavaScript can keep an element in the
top layer, so an exit that omits it is dropped out of the layer on frame one. Tailwind's `open:` variant compiles to
`&:is([open], :popover-open, :open)` — one variant covering all three element kinds. Reaching for `requestAnimationFrame` to start an entry instead
is `forge-ui-platform-entry-motion` in [`16-platform.md`][platform], which is the same rule seen from the other side.

### 4b. Popups and trigger state

<!-- rule:forge-ui-interaction-no-display-on-popup --> The UA rule that hides a closed popover, `[popover]:not(:popover-open) { display: none }`, is
not `!important`, so an author `display: flex` — `flex`, `grid`, `block`, or a responsive `md:flex` — outranks it and the popup renders permanently,
on top of the page, before anything has opened it. A layout utility on a child of the popover element lays out the contents and leaves the
element's own `display` to the UA rule.

<!-- rule:forge-ui-interaction-trigger-state --> The trigger is styled from a _sibling's_ state, which no class on the trigger could know about, and
`:has()` is what makes that expressible with no runtime at all — the general form of that move, for any ancestor read from a descendant's state, is
`forge-ui-platform-parent-state` in [`16-platform.md`][platform]. Match the structure: a trigger that is the popup's **parent's** child reads
`:has(> …:popover-open)`, and a submenu row that **precedes** its panel reads `:has(+ …:popover-open)`.

### 4c. Duration and animatable properties

<!-- rule:forge-ui-interaction-duration --> Exit is shorter because the reader has already decided; the only thing a slow exit adds is time between
the decision and the next action.

<!-- rule:forge-ui-interaction-no-motion-on-layout --> Animating `height`, `width` or `top` reflows every frame, and on a fragment-swapped page it
reflows content the reader may be mid-click on.

Every authored moment, the declarative `starting:` / `open:` motion above included, is subject to the Floor rule `forge-ui-reduced-motion` in
[`../floor.md`][floor].

```tsx
import { Dialog } from "@y-core/forge/ui/core";

// Wrong — an unbounded duration, an oversized scale and slide, and no reduced-motion path.
<Dialog id="delete-workspace" label="Delete workspace" class="transition-all duration-700 starting:scale-50 starting:opacity-0 starting:translate-y-8">
  <p class="text-sm">Delete this workspace?</p>
</Dialog>;

// Costs: a modal that takes most of a second to become usable, and one that never stops moving for
// a reader who asked the OS for less motion.

// Right — no motion classes. The dialog already ships one response-length moment: a fade and scale, and the fade alone under reduced motion.
<Dialog id="delete-workspace" label="Delete workspace">
  <p class="text-sm">Delete this workspace?</p>
</Dialog>;

// Right — an override of that default, which is per property and per state: this dialog slows its enter and leaves its exit on the token.
<Dialog id="delete-workspace" label="Delete workspace" class="open:duration-180">
  <p class="text-sm">Delete this workspace?</p>
</Dialog>;
```

[density]: ./12-density.md
[floor]: ../floor.md
[hierarchy]: ./01-hierarchy.md
[htmx]: ./11-htmx.md
[platform]: ./16-platform.md
[udg-8]: ../../../../docs/UI_DESIGN_GUIDANCE.md#8-dial-defaults--density-variance-motion
