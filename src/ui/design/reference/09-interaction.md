---
title: Interaction
description: "Focus, keyboard, control state and motion — how a surface responds to being used rather than looked at."
---

# Interaction

Forge already implements the interaction models, so almost every rule here means "call the controller forge ships", not "write this behavior".

## 1. Focus: the ring and the target

### 1a. The ring token and where it is drawn

<!-- rule:forge-ui-interaction-ring-token --> A second focus treatment beside the Floor's ring is what this rule prevents. `--ring` is a solid scale
step in both modes, never a mix with alpha. A focus indicator has its own 3:1 non-text floor (WCAG 1.4.11), and a translucent value paints a
different color from the one measured. This is why `forge-ui-platform-color-mix` excludes ring, border and outline tokens.

The `focus-ring` utility draws the ring inside the element. An outer ring cuts a `Join` group's silhouette in two, and a caller cannot correct that.
Inset, the ring reads against the control's own fill: a solid fill rings in its own foreground, and every other appearance rings in `--ring`. An
element of your own names no ring color, so `focus-ring` falls back to `--ring` there.

`focus-ring-outset` is the exception for a control whose box is its content, such as an inline `Link`, a checkbox or a radio. An inset ring
would cross its glyphs or hide the indicator.

### 1b. `focus-visible`, never bare `focus`

<!-- rule:forge-ui-interaction-focus-visible --> `focus` also fires on a mouse click, so the ring flashes on every press and teaches the reader to
ignore it. `focus-ring` adds a WebKit-only `:has(:focus)` match, behind an `@supports` test, so a chip built on a hidden radio keeps its ring there.

### 1c. Fixing an undersized target

<!-- rule:forge-ui-interaction-size-from-button --> Ad-hoc padding gives a row of controls whose boxes disagree by a few pixels, a ragged edge that
no single line explains. The size an icon-only control takes is `forge-ui-hierarchy-icon-button-size`, and the shift under density is
`forge-ui-density-button-size`.

### 1d. Focus when a notification leaves on its own

<!-- rule:forge-ui-interaction-rehome-dismissed-focus --> The reader did not ask for a timed dismissal, so focus dropped to `<body>` loses their
place with nothing to say why. `Toast` hands focus to the next toast's close button or to its container.

## 2. Adopt forge's composite keyboard models

A second keyboard model on the page makes the arrow keys mean different things depending on where the reader is.

### 2a. `mountRovingFocus` and the radio exception

<!-- rule:forge-ui-interaction-adopt-composite --> The controller resolves items live from the DOM, skips disabled items and reads direction from
the element. A hand-written handler re-derives each of those and drifts.

<!-- rule:forge-ui-interaction-no-roving-radio --> Same-named radios already have one tab stop and arrow keys that move and check. A second handler
moves focus without checking, so the value and the focus disagree.

How `Filter`'s chips collapse and where they sit are Floor rules in [`../floor.md`](../floor.md).

### 2b. The initial tab stop

<!-- rule:forge-ui-interaction-active-item --> Without the marker, the first Tab lands on a row other than the one shown as selected. `Toolbar` does
not derive the marker from `pressed`: several tools may be pressed, the marker is singular, and the controller takes the first one marked.

### 2c. Listbox shapes and registered scopes

<!-- rule:forge-ui-interaction-activedescendant --> The deciding question is where focus lives. `<select>` gets the popup, typeahead, Home/End and
the mobile picker with no script. A roving controller calls `item.focus()`, which is wrong for a list read while typing elsewhere. Forge ships no
combobox controller, so an editable field over a filtered list is yours end to end.

<!-- rule:forge-ui-interaction-named-controllers --> Importing `@y-core/forge/ui/core/client` registers the shipped controllers as scopes. The
correct amount of code is usually that side-effect import and nothing else.

```tsx
import { Toolbar } from "@y-core/forge/ui/core";
import { ACTIVE_COMPOSITE_ITEM } from "@y-core/forge/ui/contracts";

<Toolbar label='Tools'>
  {tools.map((t) => (
    <Toolbar.Button {...(t.id === activeTool ? { [ACTIVE_COMPOSITE_ITEM]: "" } : {})}>{t.label}</Toolbar.Button>
  ))}
</Toolbar>;
```

## 3. Disabled, read-only, hidden

Each way of withholding a control tells the reader something different. Withholding a whole subtree is `forge-ui-platform-inert`.

| The situation | Use |
| --- | --- |
| Unavailable now, and the reader can change that | an enabled control with an inline explanation, or an `Alert` on attempt |
| Unavailable, and nothing the reader does here changes it | `disabled` with adjacent text |
| A real value that is not editable | `readonly` |
| No permission for the capability at all | omit the control |
| A request is in flight | the `disable` option of `createHxAttrs` (see [`11-htmx.md`](./11-htmx.md)) |

<!-- rule:forge-ui-interaction-disabled-last --> A disabled `Button` takes no hover and no focus, so it cannot answer a question about itself.

<!-- rule:forge-ui-interaction-readonly-not-disabled --> A `readonly` input stays focusable and copyable, and it still submits.

<!-- rule:forge-ui-interaction-hide-vs-disable --> A control that comes and goes with state makes the layout jump.

<!-- rule:forge-ui-interaction-hover-not-required --> Touch has no hover. A hover-revealed row action reaches a keyboard user only if `focus-within`
reveals it too.

## 4. Motion as response, never performance

The motion dial is set in [`12-density.md` §1](./12-density.md#1-inferring-the-dials-from-the-brief), and which changes may move at all is
`forge-ui-density-motion-budget`.

<!-- rule:forge-ui-interaction-one-moment --> A moment is a set of changes started together on one duration and one easing. A panel that scales and
then slides its title in is two moments, and the reader waits for both.

### 4a. Declarative entry and exit

<!-- rule:forge-ui-interaction-transition-controller --> `starting:` compiles to `@starting-style`, applied before the first painted frame.
`transition-discrete` keeps `display` and `overlay` animatable, so the element stays painted and in the top layer for the whole exit. On a popover,
add `overlay` to the transition list: script cannot keep an element in the top layer. `open:` matches `[open]`, `:popover-open` and `:open`.

### 4b. Popups and trigger state

<!-- rule:forge-ui-interaction-no-display-on-popup --> The UA rule that hides a closed popover is not `!important`. An author `flex`, `grid`,
`block` or `md:flex` outranks it, and the popup renders on top of the page before anything opens it. Put layout utilities on a child instead.

<!-- rule:forge-ui-interaction-trigger-state --> No class on the trigger can know a sibling's state, and `:has()` expresses it with no runtime. A
trigger beside the popup reads `:has(> …:popover-open)` from their parent. A submenu row before its panel reads `:has(+ …:popover-open)`.

### 4c. Duration and animatable properties

<!-- rule:forge-ui-interaction-duration --> The reader has already decided at exit, so a slow exit only delays their next action.

<!-- rule:forge-ui-interaction-no-motion-on-layout --> Animating `height`, `width` or `top` reflows every frame, which on a swapped page moves
content the reader may be clicking.

`Dialog` already ships one moment: a fade and scale, reduced to the fade under reduced motion. An override is per property and per state, such as
`class="open:duration-180"`.
