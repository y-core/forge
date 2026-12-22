---
title: Accessibility
description: "Why accessibility is a design input rather than a retrofit, and the decisions that cannot be added at the end."
---

# Accessibility

Contrast, accessible names and heading order are decided while composing, not added at review: work that arrives without them is redesigned.

## 2. ARIA alongside data attributes, never instead of

<!-- rule:forge-ui-a11y-aria-beside-data --> A `data-state` with no ARIA counterpart styles correctly and announces nothing, so it passes any review
that only looks at it.

| State | Styling hook | ARIA counterpart |
| --- | --- | --- |
| Open disclosure or popup | `[open]` or `:popover-open` | the platform's own, on `<summary>` or the invoker |
| Pressed toggle | `data-pressed` | `aria-pressed` |
| Current tab | `data-selected` | `aria-selected` |
| Checked control | `data-checked` | `aria-checked`, or native `checked` |
| Field in error | `data-invalid` | `aria-invalid` and `aria-describedby` |
| Inert but discoverable | `data-disabled` | `aria-disabled` |

<!-- rule:forge-ui-a11y-state-attrs-source --> Boolean `data-*` states are presence flags, so the selector is `[data-pressed]`. `aria-*` keeps its
`"true"`/`"false"` strings. Styling from ARIA is how styling and announcement come to disagree.

## 3. Accessible names and labels

### 3a. Labels and the wiring behind them

<!-- rule:forge-ui-a11y-label-element --> Anyone who sees the page can review a visible label. An `aria-label` is reviewed only by reading source or
running a screen reader, which is why it drifts.

Id and `aria-describedby` wiring is `forge-ui-form-id-helpers` and `forge-ui-form-control-props`. The helpers return `undefined` when nothing
renders, because assistive technology treats a dangling IDREF as an error.

### 3b. Naming a control with no visible text

<!-- rule:forge-ui-a11y-icon-plus-text --> A word beside the glyph names the control for every reader. A glyph alone needs recognition that a
first-time reader lacks.

<!-- rule:forge-ui-icon-button-label --> The `icon` and `circle` shapes leave no text to carry a name, and `Icon` is `aria-hidden` by default.

<!-- rule:forge-ui-a11y-stepper-names-its-quantity --> `NumberField.Increment` and `.Decrement` default to "Increment" and "Decrement". With two
fields on a page, a reader hears the same two words twice. Pass a `label` such as "Increase quantity".

### 3c. Required markers and `aria-readonly`

<!-- rule:forge-ui-a11y-required-marker --> `Label`'s `required` prop renders an `aria-hidden` asterisk. The input's `required` attribute is what is
announced.

<!-- rule:forge-ui-a11y-no-aria-readonly-on-button --> `role="button"` does not support `aria-readonly`, so validators flag it and assistive
technology ignores it. `NumberField`'s steppers stay bare, and the input's own `readonly` carries the state.

<!-- rule:forge-ui-a11y-spinbutton-home-end --> `NumberField` is a native `<input type="number">`, where Home and End move the caret. APG's Keyboard
Interface note warns against capturing a text-editing key. The steppers are `tabindex="-1"`, and a press returns focus to the field, so the changed
value is announced on the control that owns it.

## 4. Heading level apart from size

<!-- rule:forge-ui-a11y-heading-size-by-class --> A skipped level usually comes from wanting smaller text, so an `<h2>` becomes an `<h4>`.
`text-sm font-medium` on an `<h3>` gets both right.

## 5. Motion and live regions

<!-- rule:forge-ui-a11y-reduced-motion-pair --> A reduced-motion path added later is the one that gets skipped. Durations and the one-moment budget
are in [`09-interaction.md`](./09-interaction.md).

### 5a. One live region; `Toast` is not one

<!-- rule:forge-ui-a11y-one-live-region --> Two live regions compete over one utterance queue, and the reader hears fragments of both.
`<Announcer />`, stamped once in the layout, renders the page's live regions. A live region is `aria-live`, the role `alert`, `status` or `log`, or
an `<output>`. A readout such as `Slider`'s takes `aria-live="off"`.

`Toast` and `Toast.Container` carry no role. The container hands each toast to `announce()`, at load and on insertion, `FlashOob` included. A
`Toast` outside a `Toast.Container` is therefore silent. Adding `role="status"` to it would create a second live region.

`announce()` also carries a message with nothing to show, such as a save status or a changed count.

`Alert` carries no role, because it states a condition that persists on the page. A failure panel that carries `ANNOUNCE_FAILURE_ATTR` with its
message is announced assertively when it arrives. `FormField.Error` is the field case, `forge-ui-form-error-inline`.

### 5b. Politeness and the announced wait

<!-- rule:forge-ui-a11y-live-politeness --> An assertive message cuts off the screen reader. Spent on less than a stopped task, it teaches the
reader that interruptions carry nothing.

<!-- rule:forge-ui-a11y-spinner-announces --> Which placeholder a wait takes is in [`07-states.md`](./07-states.md). Put a `Spinner` with
`class="sr-only"` beside the skeleton, and `aria-busy` on a region that swaps while it is in flight.

```tsx
import { Skeleton, Spinner } from "@y-core/forge/ui/core";

<div aria-busy='true'>
  <Spinner icon={AppIcon} label='Loading activity' class='sr-only' />
  <div class='space-y-2' aria-hidden='true'>
    <Skeleton class='h-4 w-full' />
    <Skeleton class='h-4 w-2/3' />
  </div>
</div>;
```

## 6. Optional props that accessibility lint can see

<!-- rule:forge-ui-optional-prop-undefined --> Under `exactOptionalPropertyTypes`, a bare `?:` refuses `aria-label={maybeUndefined}`, so the caller
moves the value into a spread. `jsx-a11y` cannot read a spread, so every lint rule that would judge the attribute is lost.

Ask whether a consumer constructs a value of the type, not whether it is named `*Props`. A definition object such as `NavSlot`, `NavMegaMenu` or
`ToolbarPopover` is a consumer input. An internal options object keeps the bare `?:`.
