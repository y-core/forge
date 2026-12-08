---
title: Accessibility
description: "Why accessibility is a design input rather than a retrofit, and the decisions that cannot be added at the end."
---

# Accessibility

Accessibility is a design input, not a retrofit. Almost nothing on this page can be added at the end: contrast is decided when the token pair is
chosen, an accessible name is decided when the control's label is or is not drawn, and heading order is decided when the page is laid out. Work that
reaches review without these is re-designed, not annotated. This page is for an author who composes a forge UI surface.

Everything here is Tier 2 ([`../index.md`][index] §3). The Floor it rests on — `forge-ui-contrast-floor`, `forge-ui-not-color-alone`,
`forge-ui-accessible-name`, `forge-ui-heading-order`, `forge-ui-focus-ring`, `forge-ui-hit-target`, `forge-ui-reduced-motion` — is in
[`../floor.md`][floor] and is not rebuttable.

---

## 0. Quick Reference

- §1 Contrast, per theme: the sequencing — the pair is a decision taken while composing, not after
- §2 ARIA alongside data attributes, never instead of: two publications of one state, and what each drives
- §3 Accessible names and labels: a visible label first, and what an icon-only control has left to carry one
- §3a Labels and the wiring behind them: why the helpers return `undefined` rather than a dangling IDREF
- §3b Naming a control with no visible text: the `sr-only` span, and the `aria-label` fallback
- §3c Required markers and `aria-readonly`: which element carries the state, and which cannot
- §4 Heading level apart from size: level from position, size from a class
- §5 Motion and live regions: one live region, why the `Announcer` is it, and what a skeleton announces
- §5a One live region; `Toast` is not one: the `Announcer`, `announce()`, and the visual stack
- §5b Politeness and the announced wait: when a message earns an interruption, and the spinner the busy channel speaks
- §6 Optional props that accessibility lint can see: why `?: T | undefined` is an accessibility rule

---

## 1. Contrast, per theme

`forge-ui-contrast-floor` is the Floor: 4.5:1 for body text, 3:1 for large text and UI boundaries, in **both** `:root` and `.dark`.

**[`04-color.md`][color] owns the token-level rules that follow from it, and this page does not restate them**: `forge-ui-color-theme-both-modes`,
`forge-ui-color-theme-muted-pair` and `forge-ui-color-theme-per-theme-audit`.

This page owns the sequencing: those are decisions taken _while choosing the pair_. A surface composed without them is re-designed rather than
repaired. The example below shows the failure when contrast and `forge-ui-not-color-alone` are both deferred.

```tsx
import { Alert } from "@y-core/forge/ui/core";

// Wrong — two damped values against each other, and status carried by color alone.
<div class="rounded-md bg-muted p-4">
  <p class="text-muted-foreground">Sync failed</p>
</div>;

// Costs: a line that is hard to read in one theme and unreadable in the other, and a failure a
// color-blind reader never sees as a failure.

// Right — a pairing designed to be read, with the state carried by shape and words too.
<Alert tone="destructive">
  <AppIcon name="close" aria-hidden="true" />
  <Alert.Title>Sync failed</Alert.Title>
  <Alert.Description class="max-w-prose">Last attempt was rejected by the upstream API.</Alert.Description>
</Alert>;
```

---

## 2. ARIA alongside data attributes, never instead of

Forge publishes state twice, on purpose. `createStateAttrs` (SSR) and `applyStateToElement` (browser) write the `data-*` attributes registered in
`STATE_ATTRS` — `data-pressed`, `data-selected`, `data-checked`, `data-invalid` and the rest. Those attributes drive **styling and the client
runtime**.
The ARIA attribute beside them drives **assistive technology**. Neither substitutes for the other.

<!-- rule:forge-ui-a11y-aria-beside-data --> **A `data-state` with no ARIA counterpart styles perfectly and announces nothing.** The component
passes every review that only looks at it.

| What you are expressing | The styling hook | The ARIA counterpart |
| --- | --- | --- |
| A disclosure or popup is open | the native state — `[open]` on `<details>` / `<dialog>`, `:popover-open` on a popover | the platform's own, since `<summary>` and an invoker button both carry it |
| A toggle is pressed | `data-pressed` | `aria-pressed` |
| A tab is the current one | `data-selected` | `aria-selected` |
| A checkable control is checked | `data-checked` | `aria-checked`, or the native `checked` |
| A field holds an error | `data-invalid` | `aria-invalid` plus `aria-describedby` |
| A control is inert but discoverable | `data-disabled` | `aria-disabled` |

<!-- rule:forge-ui-a11y-state-attrs-source --> Boolean `data-*` states are presence flags with an empty value, so the selector is `[data-pressed]`.
`aria-*` keeps its `"true"` / `"false"` string form because WAI-ARIA requires it. Selecting on ARIA is what eventually produces an element whose
styling and whose announcement disagree.

---

## 3. Accessible names and labels

### 3a. Labels and the wiring behind them

<!-- rule:forge-ui-a11y-label-element --> A visible label is reviewable by anyone who can see the page. An `aria-label` is reviewable only by
someone who reads the source or runs a screen reader. That is why an `aria-label` drifts.

Field id and `aria-describedby` wiring is owned by [`06-forms.md`][forms] — `forge-ui-form-id-helpers` for deriving ids through `deriveFieldId` /
`deriveFieldDescriptionId` / `deriveFieldErrorId` / `deriveFieldDescribedBy` rather than as literals, and `forge-ui-form-control-props` for passing
a `field` descriptor. Those rules exist for an accessibility reason: the helpers return `undefined` when nothing that could be described renders.
The markup therefore never carries a dangling IDREF, which assistive technology treats as an error rather than ignoring.

```tsx
import { FormField, Input } from "@y-core/forge/ui/core";

// Wrong — a placeholder standing in for a label, and an error reference invented by hand.
<Input name="email" placeholder="Email address" aria-describedby="email-error" />;

// Costs: the name disappears the moment the reader types, and the reference points at whatever
// happens to own that id today.

// Right.
<FormField invalid={Boolean(errors.email)}>
  <FormField.Label name="email">Email address</FormField.Label>
  <Input name="email" type="email" field={{ name: "email", error: errors.email }} />
  <FormField.Error name="email">{errors.email}</FormField.Error>
</FormField>;
```

### 3b. Naming a control with no visible text

<!-- rule:forge-ui-a11y-icon-plus-text --> `Icon` is `aria-hidden` by default, so it contributes nothing to the name. The `sr-only` span is real
text that a reviewer can see in the source next to what it names, and that survives translation the way an attribute value tends not to. `Spinner`
is the shipped example of the pattern: `aria-hidden` on the glyph and an `sr-only` label.

<!-- rule:forge-ui-icon-button-label --> `forge-ui-accessible-name` in `floor.md` is the invariant; this Default names the shapes that
trigger it. The `icon` and `circle` shapes size the control to its glyph, so no text is left in it to carry a name. `Icon` is `aria-hidden` by
default, so the button ships nameless unless one is given.

<!-- rule:forge-ui-a11y-stepper-names-its-quantity --> `NumberField.Increment` and `.Decrement` default to "Increment" and "Decrement", which is a
complete name for one field on a page and an ambiguous one for two. A reader tabbing a quantity beside a price hears the same two words twice and
cannot tell which column they belong to. A `label` such as "Increase quantity" names the quantity, and that is what tells two pairs apart. A page
with exactly one pair is why the default is not the empty string.

### 3c. Required markers and `aria-readonly`

<!-- rule:forge-ui-a11y-required-marker --> `Label`'s `required` prop renders an `aria-hidden` asterisk; the `required` attribute on the input is
what is announced.

<!-- rule:forge-ui-a11y-no-aria-readonly-on-button --> `aria-readonly` is not a supported attribute of `role="button"`, so a validator flags it and
no assistive technology acts on it. `NumberField`'s steppers are where the mistake looks most plausible — a `readonly` input beside two buttons —
and forge deliberately leaves them bare, letting the input's own `readonly` carry the state.

<!-- rule:forge-ui-a11y-spinbutton-home-end --> APG's Spinbutton pattern lists Home and End as jumps to the minimum and maximum. Forge's field
**is** a native `<input type="number">`, where both keys move the caret within the text the reader is editing. APG's own Keyboard Interface note
warns against capturing a text-editing key. A reader who has learnt that End reaches the end of their input loses that everywhere the moment one
widget disagrees. The stepping keyboard is the platform's arrows. The steppers are `tabindex="-1"` and pointer-operable, and a press on either
hands focus back to the field, so the value that changed is announced on the control that owns it.

---

## 4. Heading level apart from size

`forge-ui-heading-order` is the Floor: never skip a level.

<!-- rule:forge-ui-a11y-heading-size-by-class --> The skip almost always arrives the same way: a designer wants smaller text, so the `<h2>` becomes
an `<h4>`. Size and level are independent, and `text-sm font-medium` on an `<h3>` gets both right.

---

## 5. Motion and live regions

<!-- rule:forge-ui-a11y-reduced-motion-pair --> `forge-ui-reduced-motion` is the Floor; this Default sets when in the process it is satisfied.
Durations and the one-moment budget are [`09-interaction.md`][interaction]'s.

### 5a. One live region; `Toast` is not one

<!-- rule:forge-ui-a11y-one-live-region --> `<Announcer />`, stamped once in the layout, renders the page's only live regions, one polite and one
assertive. Anything reaches them through `announce(text, { channel, politeness })`. A second live region on the page means two announcers
competing over one utterance queue, and the reader hears fragments of both. The rule reports `aria-live`, the roles that imply it (`alert`, `status`
and `log`), and an `<output>` with neither, which is an implicit `status`. A readout such as `Slider`'s takes `aria-live="off"`, and the control
it mirrors carries the value.

**`Toast` and `Toast.Container` are visual, deliberately.** The container is a scope that hands each toast it holds to `announce()`, at load and
whenever one is inserted, `FlashOob` included. The announcer's regions exist from the first paint, which makes an insertion reliable; a region
inserted after load is not reliable. **A `Toast` rendered outside a `Toast.Container` is therefore silent**, and giving one `role="status"` would
not fix that: it would be a second live region, which this rule forbids. Its text reaches a reader only through `announce()`.

**Something to say with nothing to show goes through `announce()` too** — a save status, a prompt, a count that changed. A channel of its own lets
a burst settle to its last message without canceling another stream's.

**`Alert` carries no role either.** It states a condition that persists on the page rather than an arriving one, so it is read where the reader
meets it. A failure panel that a failed request brings is the exception: when the panel carries `ANNOUNCE_FAILURE_ATTR` holding its message, that
message is announced assertively when it arrives. **`FormField.Error` carries none** — it is reached through its control's
`aria-describedby`, and the first error of a failed submission is announced assertively for you.

### 5b. Politeness and the announced wait

<!-- rule:forge-ui-a11y-live-politeness -->

<!-- rule:forge-ui-a11y-spinner-announces --> Which placeholder a wait takes is [`07-states.md`][states]'s (`forge-ui-state-skeleton-shape`,
`forge-ui-state-spinner-scope`, `forge-ui-state-one-indicator`); this rule adds that a skeleton-only region announces nothing at all. A region
that swaps under the reader carries `aria-busy` while it is in flight. A `Spinner` carries no role: the busy channel speaks its `sr-only` `label`
while the request runs, and a request answered inside the settle ([`UI_CLIENT_RUNTIME.md`][ucr-2m] §2m) is never spoken at all. The label is the
utterance, so `forge-ui-state-spinner-label` in [`07-states.md`][states] §1 asks for one that names the wait. Beside a skeleton the `Spinner` takes
`class="sr-only"`: the skeleton is the one indicator a sighted reader sees, and the hidden `Spinner` is the region's announcer.

```tsx
import { Skeleton, Spinner } from "@y-core/forge/ui/core";

// Wrong — a shimmering block and nothing at all for a reader who cannot see it shimmer.
<div class="space-y-2"><Skeleton class="h-4 w-full" /><Skeleton class="h-4 w-2/3" /></div>;

// Costs: sighted readers know the content is coming; everyone else hears silence and then, later,
// content that appeared from nowhere.

// Right — the skeleton is the one visible indicator, and a visually hidden Spinner announces the wait.
<div aria-busy="true">
  <Spinner icon={AppIcon} label="Loading activity" class="sr-only" />
  <div class="space-y-2" aria-hidden="true">
    <Skeleton class="h-4 w-full" />
    <Skeleton class="h-4 w-2/3" />
  </div>
</div>;
```

---

## 6. Optional props that accessibility lint can see

<!-- rule:forge-ui-optional-prop-undefined --> The reason is an accessibility one, which is why the rule lives here rather than with the type
conventions. Under `exactOptionalPropertyTypes`, a bare `?:` refuses `aria-label={maybeUndefined}`, so the caller writes the value into a spread
instead. A spread is opaque to `jsx-a11y`, which reads attributes. The prop still reaches the element; what is lost is every lint rule that
would have judged it.

```tsx
// Wrong — the label is correct at runtime and invisible to every a11y rule that would check it.
<button {...(label !== undefined ? { "aria-label": label } : {})} />;

// Right — the declaration admits `undefined`, so the attribute stays an attribute.
<button aria-label={label} />;
```

**Ask whether a consumer constructs a value of the type, not whether it is named `*Props`.** A definition object handed to a component —
`NavSlot`, `NavMegaMenu`, `ToolbarPopover` — is a consumer input as much as an attribute bag is. An internal data structure or options object
keeps the bare `?:`, the distinction `exactOptionalPropertyTypes` is for.

The omit-when-false spread — `{...(open ? { open: true } : {})}` — is a different construct, outside this rule: it encodes an HTML boolean-attribute
semantic rather than working around a declaration.

[color]: ./04-color.md
[floor]: ../floor.md
[forms]: ./06-forms.md
[index]: ../index.md#3-the-two-tiers-and-the-citation-scheme
[interaction]: ./09-interaction.md
[states]: ./07-states.md
[ucr-2m]: ../../../../docs/UI_CLIENT_RUNTIME.md#2m-announce--the-pages-one-voice
