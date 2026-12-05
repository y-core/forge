---
title: States
description: "Empty, loading, error and success: the states a surface shall design for, beyond the one happy path it usually gets."
---

# States

This file says what a surface renders while it waits, when it has nothing to show, when it fails and when it succeeds. Read it when you author a
surface that fetches data or performs a mutation.

Everything here is a **Default** — rebuttable only by an explicit written brief. The Floor rules cited below are not.

---

## 0. Quick Reference

- §1 Loading: `Skeleton` or `Spinner`: the choice is the known shape, not the duration
- §1a Before / after — a card that loads: a centered spinner collapsing a card, against skeletons in the answer's shape
- §2 Empty: compose the state, never omit it: a sentence saying what would be here, one control that puts it here, and hiding the rest
- §3 Error: inline, or a toast: in place or as a toast, always with the retry, and why status color is not `--destructive`
- §4 Success: a toast or a flash: the toast that confirms a mutation, the flash that survives a redirect, and naming what happened
- §5 Progress and measurement: `Progress` for a known total, `Meter` for a value in a range
- §6 The states a surface owes: empty, loading, error and success, each designed before the surface ships

---

## 1. Loading: `Skeleton` or `Spinner`

<!-- rule:forge-ui-state-skeleton-shape --> The choice turns on whether you already know the shape of what is arriving, not on how long the wait is.

| Given | Choose |
| --- | --- |
| The result has a known shape and will occupy this exact box | `Skeleton` |
| The shape is unknown, or the count is unknown | `Spinner` |
| The wait lives inside a control rather than a region | `Spinner` |
| The work is measurable and the total is known | `Progress` |

`Skeleton` is `aria-hidden`, so it is a visual placeholder only. Its classes live in `src/ui/core/skeleton.tsx`.

<!-- rule:forge-ui-state-spinner-scope --> `Spinner` requires an `icon` (`ForgeIcon<"spinner">`) and renders an `sr-only` label with no role. The
label defaults to `LABEL_DEFAULTS.spinner` (`src/ui/contracts/labels.ts`), and under reduced motion it is shown in place of the spin.

<!-- rule:forge-ui-state-spinner-label --> The busy channel announces that label, and the default names no wait: a reader hears that something
loads, not what.

<!-- rule:forge-ui-state-preserve-layout --> A skeleton shorter than its content makes the page jump when the content lands. The jump costs a click
more often than the wait did.

<!-- rule:forge-ui-state-one-indicator --> A `Spinner` in the submit button _and_ a skeleton over the table make two claims about one wait.

### 1a. Before / after — a card that loads

```tsx
// Wrong — a centered spinner where the shape is fully known.
import { Card, createIcon, Spinner } from "@y-core/forge/ui/core";

const AppIcon = createIcon("/assets/icons.svg");

<Card.Content class='flex items-center justify-center py-12'>
  <Spinner icon={AppIcon} size='lg' />
</Card.Content>;
```

Costs: the card collapses to spinner height, then snaps to full height when the rows land. The user learns nothing about what is coming.

```tsx
// Right — the shape of the answer, drawn before the answer.
import { Card, Skeleton } from "@y-core/forge/ui/core";

<Card.Content class='flex flex-col gap-3'>
  <Skeleton class='h-5 w-1/3' />
  <Skeleton class='h-4 w-full' />
  <Skeleton class='h-4 w-full' />
  <Skeleton class='h-4 w-2/3' />
</Card.Content>;
```

<!-- rule:forge-ui-state-submit-spinner --> A button whose text changes to "Loading…" loses its width and its meaning at once.

<!-- rule:forge-ui-busy-vs-indicator --> `busy` renders `aria-busy` and `data-busy`, so it is true for exactly as long as the markup that carries
it. htmx reveals and hides `htmx-indicator` around the request. A control that carries both announces one wait twice, and stops announcing it at
different moments.

---

## 2. Empty: compose the state, never omit it

An empty collection is a state to compose, not markup to omit. The pattern is a sentence that says what would be here, and the one control that
puts something here.

<!-- rule:forge-ui-state-empty-composed --> The Floor rule [`forge-ui-empty-state`][floor-1g] requires the empty state; this rule fixes
its _composition_.

<!-- rule:forge-ui-state-hide-empty-controls --> `Tabs`, filter `Select`s, sort `ToggleGroup`s and bulk-action `Toolbar`s all render over zero rows,
and all of them mislead.

```tsx
// Wrong — the absence of rows rendered as the absence of markup.
{
  projects.length > 0 ? <ProjectTable projects={projects} /> : null;
}
```

Costs: a user who has just signed up sees a heading, a filter bar, and nothing. The page cannot be told apart from a failed load.

```tsx
// Right — a state, with the one action that resolves it.
import { Button, EmptyState } from "@y-core/forge/ui/core";

{
  projects.length > 0 ? (
    <ProjectTable projects={projects} />
  ) : (
    <EmptyState>
      <EmptyState.Title>No projects yet</EmptyState.Title>
      <EmptyState.Description>A project holds your deployments and their settings.</EmptyState.Description>
      <EmptyState.Actions>
        <Button>Create a project</Button>
      </EmptyState.Actions>
    </EmptyState>
  );
}
```

---

## 3. Error: inline, or a toast

<!-- rule:forge-ui-state-error-inline --> Replacing a table with an error message destroys the data the user was reading.

<!-- rule:forge-ui-state-error-toast --> The cases are background saves, long uploads, and anything the user navigated away from.

<!-- rule:forge-ui-state-error-retry --> The retry is a `Button` with `tone='neutral' appearance='outline'`, in the same `Alert`.

`Alert` and `Toast` take the colors of their status tones from the `--status-*` family, not from `--destructive` / `--success` / `--warning`.
They take them through the soft appearance that each tone resolves to. That is the shipped behavior. It is also why `forge-ui-foreground-pairing`
has nothing to pair here: the surface, its foreground and its border are one audited triple, chosen inside the tone.

Do not "fix" it by passing `class="bg-destructive"`. The objection is the ownership split in [`04-color.md`][color-7a] §7a, not the pairing.
`--destructive` is also a _fill_, held across modes so that a near-white foreground clears it. Error **text** is `text-destructive-text`, which is
the step that flips ([`THEME_GENERATION.md`][tg-4] §4).

---

## 4. Success: a toast or a flash

<!-- rule:forge-ui-state-success-toast --> An `Alert` is a persistent property of a surface; a success is an event about an action.

<!-- rule:forge-ui-state-flash-redirect --> Each flash primitive does one part of the work:

| Primitive | What it does |
| --- | --- |
| `createFlash` | Sets the signed cookie on the server |
| `FlashContainer` | Renders the queue into a positioned `Toast.Container` |
| `Flash` | Renders the toasts alone, inside a container you already have |
| `FlashOob` | Renders the toasts as htmx out-of-band swaps into `#flash-container` |

The `ui` README shows the calls, in [Show a message after a redirect][ui-flash].

<!-- rule:forge-ui-state-success-specific --> `Toast.Title` carries the object, and `Toast.Description` carries the consequence.

---

## 5. Progress and measurement

`Progress` and `Meter` render different elements for different claims, and they are not interchangeable.

| Given | Choose |
| --- | --- |
| A task advancing toward completion, with a known total | `Progress` |
| A quantity within a known range — disk used, quota, score | `Meter` |
| A task with no known total | `Spinner` |

When `Progress` may render at all is a Floor rule: `forge-ui-state-progress-determinate`, in [`floor.md`][floor-2j] §2j.

<!-- rule:forge-ui-state-meter-composed --> `Meter.Label` requires `for`, because an unassociated label is decoration. The bar is drawn from `low` /
`high` / `optimum` and needs no indicator element. Forge paints it in the theme's own `--success` / `--warning` / `--destructive`, on the same
quiet track that `Progress` uses.

```tsx
import { Meter } from "@y-core/forge/ui/core";

<Meter>
  <Meter.Label for='storage'>Storage</Meter.Label>
  <Meter.Track id='storage' value={used} min={0} max={total} high={total * 0.9} />
  <Meter.Value>{label}</Meter.Value>
</Meter>;
```

---

## 6. The states a surface owes

Every surface that displays data owes four states, not one. The success path is the one that gets designed. The other three are the ones a user
meets on a slow network, a cold cache, or a first login.

| State | Owed on | Forge primitives |
| --- | --- | --- |
| Empty | any collection | `EmptyState`, `Button` |
| Loading | anything fetched | `Skeleton`, `Spinner`, `Progress` |
| Error | anything that can fail | `Alert` `destructive`, `Toast` `destructive` |
| Success | any mutation | `Toast` `success`, `Flash` |

<!-- rule:forge-ui-state-four --> [`forge-ui-empty-state`][floor-1g] makes the empty state a Floor obligation. The other three are Defaults,
because a surface with no data and no mutation — a static footer — owes none of them.

[color-7a]: ./04-color.md#7a-the-ownership-split
[floor-1g]: ../floor.md#1g-the-designed-empty-state
[floor-2j]: ../floor.md#2j-a-control-chosen-for-what-it-claims
[tg-4]: ../../../../docs/THEME_GENERATION.md#4-a-status-hue-holds-its-fill
[ui-flash]: ../../README.md#show-a-message-after-a-redirect
