---
title: Hierarchy
description: "What a screen tells a user to do first: how emphasis, size and placement rank the actions on a surface."
---

# Hierarchy

Hierarchy is the answer to one question a user asks of every screen: _what am I supposed to do here?_ Forge's primitives already encode an answer:
`Button` ships three resting looks for an action — the action pyramid, spelled as an API. This reference is for an author who composes a surface
from `@y-core/forge/ui/core`.

---

## 0. Quick Reference

- §1 The action pyramid is `Button`'s three looks: primary, outline and ghost as three levels of ink
- §1a Before / after — the three-primary dialog: three filled buttons, and the surface with no opinion
- §2 De-emphasize before you emphasize: lower the neighbors rather than raise the element
- §3 Square forms for icon-only actions: `shape='icon'` against `shape='square'`, and which size matches which row
- §4 Severity is a ladder from `neutral` up: what each `tone` claims about a message
- §5 Labels are a last resort: when a value needs no label, and what to spend when it does
- §5a Before / after — a labeled detail block: `Label` competing with its value, and the `Field` that does not
- §6 Where the primary action lives: `Card.Footer` for the action, `Card.Action` for the card-level control

---

## 1. The action pyramid is `Button`'s three looks

| Tier | Button | What it is for | How many per surface |
| --- | --- | --- | --- |
| Primary | the default — `tone='primary'` | The one thing the surface exists for | Exactly one |
| Secondary | `tone='neutral' appearance='outline'` | The real alternative a user might take instead | Zero or one, usually |
| Tertiary | `tone='neutral' appearance='ghost'` | Everything else — cancel, dismiss, back, row-level affordances | As many as the surface honestly has |

<!-- rule:forge-ui-hierarchy-one-primary -->

<!-- rule:forge-ui-hierarchy-secondary-alternative -->

<!-- rule:forge-ui-hierarchy-ghost-remainder --> The paints make the case. The primary button fills with `--primary`. The outline
button draws a border from `--input` and has no fill. The ghost button is text with a hover wash of `--accent`. These are three levels of ink, in
descending order.

### 1a. Before / after — the three-primary dialog

```tsx
import { Button, Card } from "@y-core/forge/ui/core";

<Card.Footer>
  <Button>Delete project</Button>
  <Button>Archive instead</Button>
  <Button>Cancel</Button>
</Card.Footer>;
```

This footer costs the user the decision. Filled buttons of identical weight mean that the surface has no opinion, so the eye reads every label
before it can act.

```tsx
import { Button, Card } from "@y-core/forge/ui/core";

<Card.Footer class='justify-end'>
  <Button tone='neutral' appearance='ghost'>
    Cancel
  </Button>
  <Button tone='neutral' appearance='outline'>
    Archive instead
  </Button>
  <Button>Delete project</Button>
</Card.Footer>;
```

## 2. De-emphasize before you emphasize

<!-- rule:forge-ui-hierarchy-deemphasize-first --> When something does not stand out, the instinct is to make it louder. The cheaper move is to make
its neighbors quieter. A surface has a fixed budget of attention, so lowering three things raises the fourth for free.

<!-- rule:forge-ui-hierarchy-badge-outline-first -->

The text-color budget is the Floor rule `forge-ui-text-color-budget`, in [`floor.md`][floor-2f] §2f. `Card.Title` and `Card.Description` are
already built as the pair it allows, so copy their relationship rather than inventing a new one.

## 3. Square forms for icon-only actions

<!-- rule:forge-ui-hierarchy-icon-button-size --> The `shape` prop of `Button` offers two square forms. `shape='icon'` is a
square box that the size scale drives. `shape='square'` is a _relationship_: full width, aspect ratio 1.

| You have | Use | Why |
| --- | --- | --- |
| A standalone icon action beside `md` controls | `shape='icon'` | A square of `--control-h-md`, so it matches the `md` row exactly |
| An icon action inside a dense toolbar or beside `sm` controls | `shape='icon' size='sm'` | A square of `--control-h-sm`, so the two line up |
| An icon action beside `lg` controls | `shape='icon' size='lg'` | A square of `--control-h-lg` |
| An icon action in a rail whose width the app owns | `shape='square'` | Takes the parent's width and stays square, so the rail's token stays the single source |

<!-- rule:forge-ui-hierarchy-square-needs-width -->

An icon-only button's accessible name is the Floor rule `forge-ui-accessible-name`, in [`floor.md`][floor-1h] §1h. A `Tooltip` whose trigger is
`kind='label'` is that name. A description tooltip is not a substitute for one.

## 4. Severity is a ladder from `neutral` up

<!-- rule:forge-ui-hierarchy-severity-default-first --> `Alert` and `Toast` take the same `tone` scale, and `neutral` is the default for
both. Each non-`neutral` tone is a claim about how much the message matters. When the message does not carry that claim, making it teaches a user to
ignore the component.

| The message says | Tone | Note |
| --- | --- | --- |
| Here is context you may want | `neutral` | The correct choice far more often than it gets used |
| This succeeded and the outcome is not visible elsewhere | `success` | If the outcome _is_ visible, say nothing |
| Something needs attention but nothing is broken | `warning` | Not for "are you sure" |
| An operation failed, or data will be lost | `destructive` | Reserve it; spending it on validation noise devalues it |
| A neutral fact worth a color of its own | `info` | Rarely earns its place over `neutral` |

<!-- rule:forge-ui-hierarchy-destructive-reserve -->

The same ladder governs `Badge`, whose own default is `tone='neutral' appearance='soft'`. A badge with `tone='primary' appearance='solid'` fills
with `--primary` and is the loudest thing a badge can be. A list where every row carries a filled primary badge is a list with no signal in it.

Whether color alone may carry the severity is the Floor rule `forge-ui-not-color-alone`, in [`floor.md`][floor-1c] §1c. An `Alert.Title` is the
usual way to satisfy it.

## 5. Labels are a last resort

<!-- rule:forge-ui-hierarchy-label-last-resort --> A label exists because a value would otherwise be ambiguous. When the value is self-evident, the
label is noise that competes with the value it introduces. An email address, a timestamp and a currency amount in a column headed with its currency
are self-evident values.

<!-- rule:forge-ui-hierarchy-hidden-section-title --> When a value does need a label, spend as little on it as possible:

| Situation | Reach for |
| --- | --- |
| A read-only detail row | `Field` with `orientation='horizontal'` — label and value on one line, label already muted |
| A stacked read-only detail | `Field` with the default `orientation='vertical'` |
| A real form control | `FormField.Label`, or a `Label` carrying `FIELD_LABEL_CLASSES` |
| A group heading a sighted user reads from layout | a visually hidden heading, so `forge-ui-heading-order` still holds |

### 5a. Before / after — a labeled detail block

```tsx
import { Card, Label } from "@y-core/forge/ui/core";

<Card.Content>
  <Label>Email address</Label>
  <p class='text-base font-semibold text-foreground'>ada@example.com</p>
  <Label>Created</Label>
  <p class='text-base font-semibold text-foreground'>12 March</p>
</Card.Content>;
```

This block loses its hierarchy. `Label` carries `FIELD_LABEL_CLASSES` (`src/ui/core/field.tsx`), which draws the caption in the color of the
value, so the captions compete with the values instead of introducing them. A `<label>` with no control is also the wrong element.

```tsx
import { Card, Field } from "@y-core/forge/ui/core";

<Card.Content class='flex flex-col gap-3'>
  <Field label='Email' orientation='horizontal'>
    <span class='text-sm text-foreground'>ada@example.com</span>
  </Field>
  <Field label='Created' orientation='horizontal'>
    <span class='text-sm text-foreground'>12 March</span>
  </Field>
</Card.Content>;
```

`Field` renders its label as a muted `<span>` (`src/ui/core/field-stack.tsx`), so the label is quieter than the value by construction.

## 6. Where the primary action lives

<!-- rule:forge-ui-hierarchy-card-action-placement --> `Card.Action` is grid-positioned into the header's second column and spans both header rows,
so a `ghost` icon button placed there aligns against the title and description without any manual positioning.

[floor-1c]: ../floor.md#1c-status-is-never-color-alone
[floor-1h]: ../floor.md#1h-accessible-names-and-label-association
[floor-2f]: ../floor.md#2f-a-text-color-budget-and-one-radius
