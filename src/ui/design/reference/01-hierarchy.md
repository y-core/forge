---
title: Hierarchy
description: "What a screen tells a user to do first: how emphasis, size and placement rank the actions on a surface."
---

# Hierarchy

`Button`'s three resting looks already rank the actions on a forge surface, so hierarchy starts from them.

## 1. The action pyramid is `Button`'s three looks

| Tier | Button | What it is for | How many per surface |
| --- | --- | --- | --- |
| Primary | the default, `tone='primary'` | The one thing the surface exists for | Exactly one |
| Secondary | `tone='neutral' appearance='outline'` | The real alternative a user might take instead | Zero or one |
| Tertiary | `tone='neutral' appearance='ghost'` | Cancel, dismiss, back and row-level actions | As many as the surface has |

- <!-- rule:forge-ui-hierarchy-one-primary --> Two filled buttons each claim to be the surface's purpose, and the reader settles which is true
  before acting.
- <!-- rule:forge-ui-hierarchy-secondary-alternative --> Spent on the second-loudest action, an outline button promises a choice where there is only
  a cancel.
- <!-- rule:forge-ui-hierarchy-ghost-remainder --> Filled, outline and ghost are three levels of ink in descending order.

### 1a. Before / after — the three-primary dialog

Default `Button`s side by side in one footer give the surface no opinion, so the eye reads every label before it can act. Rank them instead:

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

- <!-- rule:forge-ui-hierarchy-deemphasize-first --> A surface has a fixed budget of attention, so lowering three things raises the fourth for free.
- <!-- rule:forge-ui-hierarchy-badge-outline-first --> A filled badge spends ink on a label that signals nothing, and competes with the badges that
  do.

`Card.Title` and `Card.Description` are already the pair that `forge-ui-text-color-budget` ([`floor.md`](../floor.md) §2f) allows; copy their
relationship.

## 3. Square forms for icon-only actions

<!-- rule:forge-ui-hierarchy-icon-button-size --> `shape='icon'` is a square the size scale drives; `shape='square'` takes the parent's width at
aspect ratio 1.

| You have | Use |
| --- | --- |
| An icon action beside `md` controls | `shape='icon'` |
| An icon action beside `sm` controls or in a dense toolbar | `shape='icon' size='sm'` |
| An icon action beside `lg` controls | `shape='icon' size='lg'` |
| An icon action in a rail whose width the app owns | `shape='square'` |

<!-- rule:forge-ui-hierarchy-square-needs-width --> A parent that sizes to its content gives `shape='square'` no width to take.

A `Tooltip` whose trigger is `kind='label'` names an icon-only button (`forge-ui-accessible-name`, [`floor.md`](../floor.md) §1h); a description
tooltip does not.

## 4. Severity is a ladder from `neutral` up

<!-- rule:forge-ui-hierarchy-severity-default-first --> Each tone above `neutral` claims the message matters, and a claim the message does not carry
teaches the user to ignore the component.

| The message says | Tone |
| --- | --- |
| Here is context you may want | `neutral` |
| This succeeded, and the outcome is not visible elsewhere | `success` |
| Something needs attention, but nothing is broken | `warning` |
| An operation failed, or data will be lost | `destructive` |
| A neutral fact worth a color of its own | `info`, which rarely beats `neutral` |

<!-- rule:forge-ui-hierarchy-destructive-reserve --> Red earns alarm only while it means loss, and a prompt or a field message teaches that it does
not.

`Badge` follows the same ladder from its default `tone='neutral' appearance='soft'`; a list where every row has a solid primary badge carries no
signal. An `Alert.Title` is the usual way to meet `forge-ui-not-color-alone` ([`floor.md`](../floor.md) §1c).

## 5. Labels are a last resort

<!-- rule:forge-ui-hierarchy-label-last-resort --> A label on a self-evident value, such as an email address or a timestamp, competes with the value
it introduces.

| Situation | Reach for |
| --- | --- |
| A read-only detail row | `Field` with `orientation='horizontal'` |
| A stacked read-only detail | `Field` with the default `orientation='vertical'` |
| A real form control | `FormField.Label`, or a `Label` carrying `fieldLabelClasses` |
| A group heading a sighted user reads from layout | a visually hidden heading |

<!-- rule:forge-ui-hierarchy-hidden-section-title --> A screen-reader user has no layout to read the purpose from, so the heading stays in the
outline, hidden from sight.

### 5a. Before / after — a labeled detail block

A `Label` over a read-only value draws its caption in the value's color, and a `<label>` with no control is the wrong element. `Field` renders a
muted `<span>`, quieter than the value by construction:

```tsx
import { Card, Field } from "@y-core/forge/ui/core";

<Card.Content class='flex flex-col gap-3'>
  <Field label='Email' orientation='horizontal'>
    <span class='text-sm text-foreground'>{user.email}</span>
  </Field>
</Card.Content>;
```

## 6. Where the primary action lives

<!-- rule:forge-ui-hierarchy-card-action-placement --> `Card.Action` sits in the header beside the title, so a `ghost` icon button there aligns
without manual positioning.
