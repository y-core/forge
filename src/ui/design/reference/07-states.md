---
title: States
description: "Empty, loading, error and success: the states a surface shall design for, beyond the one happy path it usually gets."
---

# States

Read this file for any surface that fetches data or performs a mutation.

## 1. Loading: `Skeleton` or `Spinner`

<!-- rule:forge-ui-state-skeleton-shape --> The choice turns on whether you know the shape of what arrives, not on how long the wait is.

| Given | Choose |
| --- | --- |
| The result has a known shape and fills this box | `Skeleton`, which is `aria-hidden` |
| The shape or the count is unknown | `Spinner` |
| The wait lives inside a control | `Spinner` |
| The work is measurable and the total is known | `Progress` |

- <!-- rule:forge-ui-state-spinner-scope --> A region whose shape is known already shows where the wait is, through its skeleton.
- <!-- rule:forge-ui-state-spinner-label --> The busy channel announces the label, and the default one tells a reader that something loads but not
  what.
- <!-- rule:forge-ui-state-preserve-layout --> A short skeleton makes the page jump when the content lands, which costs a misplaced click more often
  than the wait does.
- <!-- rule:forge-ui-state-one-indicator --> A `Spinner` in the submit button and a skeleton over the table make two claims about one wait.

### 1a. Before / after — a card that loads

A centered `Spinner` collapses the card to its own height and snaps when the rows land. Draw the answer's shape instead:

```tsx
import { Card, Skeleton } from "@y-core/forge/ui/core";

<Card.Content class='flex flex-col gap-3'>
  <Skeleton class='h-5 w-1/3' />
  <Skeleton class='h-4 w-full' />
  <Skeleton class='h-4 w-2/3' />
</Card.Content>;
```

- <!-- rule:forge-ui-state-submit-spinner --> A label swapped for "Loading…" loses the button's width and its meaning at once.
- <!-- rule:forge-ui-busy-vs-indicator --> `busy` lasts as long as the markup that carries it, and htmx shows `htmx-indicator` for the request. A
  control with both announces one wait twice and ends it at two moments.

## 2. Empty: compose the state, never omit it

- <!-- rule:forge-ui-state-empty-composed --> `forge-ui-empty-state` ([`floor.md`](../floor.md) §1g) requires the state, and this rule fixes its
  composition.
- <!-- rule:forge-ui-state-hide-empty-controls --> `Tabs`, filter `Select`s, sort `ToggleGroup`s and bulk-action `Toolbar`s over zero rows offer
  choices that change nothing.

Rendering nothing for zero rows leaves a new user a heading, a filter bar and a page that looks like a failed load. Render the state and the one
action that resolves it:

```tsx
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

## 3. Error: inline, or a toast

- <!-- rule:forge-ui-state-error-inline --> Replacing a table with an error message destroys the data the user was reading.
- <!-- rule:forge-ui-state-error-toast --> Background saves, long uploads and work the user left behind have no surface to fail in place.
- <!-- rule:forge-ui-state-error-retry --> The retry is a `Button` with `tone='neutral' appearance='outline'` in the same `Alert`.

Keep a failure panel at the default `soft` appearance, which paints from `--status-*`. `appearance='solid'` or `class="bg-destructive"` paints from
a fill the app owns, so the panel follows the brand ([`04-color.md`](./04-color.md#7a-the-ownership-split) §7a).

## 4. Success: a toast or a flash

- <!-- rule:forge-ui-state-success-toast --> An `Alert` is a lasting property of a surface, and a success is an event about an action.
- <!-- rule:forge-ui-state-flash-redirect --> A redirect discards what the POST rendered, so the confirmation travels in the flash cookie; [Show a
  message after a redirect](../../server/README.md#show-a-message-after-a-redirect) shows the calls.
- <!-- rule:forge-ui-state-success-specific --> `Toast.Title` carries the object, and `Toast.Description` the consequence.

## 5. Progress and measurement

| Given | Choose |
| --- | --- |
| A task advancing toward a known total | `Progress` (`forge-ui-state-progress-determinate`, in [`floor.md`](../floor.md) §2j) |
| A quantity within a known range, such as disk used | `Meter` |
| A task with no known total | `Spinner` |

<!-- rule:forge-ui-state-meter-composed --> `Meter.Label` takes `for`, because an unassociated label is decoration.

```tsx
import { Meter } from "@y-core/forge/ui/core";

<Meter>
  <Meter.Label for='storage'>Storage</Meter.Label>
  <Meter.Track id='storage' value={used} min={0} max={total} high={total * 0.9} />
  <Meter.Value>{label}</Meter.Value>
</Meter>;
```

## 6. The states a surface owes

| State | Owed on | Forge primitives |
| --- | --- | --- |
| Empty | any collection | `EmptyState`, `Button` |
| Loading | anything fetched | `Skeleton`, `Spinner`, `Progress` |
| Error | anything that can fail | `Alert` or `Toast` with `tone='destructive'` |
| Success | any mutation | `Toast` with `tone='success'`, `Flash` |

<!-- rule:forge-ui-state-four --> The success path is the one that gets designed, and the other three are what a user meets on a slow network, a
cold cache or a first login.
