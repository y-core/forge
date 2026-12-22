---
title: Depth and Elevation
description: "When a surface may lift off the page, and what shadow, border and background each mean when it does."
---

# Depth and elevation

A forge primitive already occupies each elevation level, so choose a level rather than invent one.

## 1. The elevation ladder and its levels

| Level | Surface | Primitive | What it means |
| --- | --- | --- | --- |
| 0 | Flat on `--background` | any `<div>` | Part of the page |
| 1 | A hairline | `Separator`, `border-border` | Regions of one surface, told apart |
| 2 | `shadow-sm` on `--card` | `Card` | A grouped object you can point at |
| 3 | `shadow-md` on `--popover` | `Popover.Content`, `Menu.Popup` | Transient, tied to a trigger, dismissible |
| 4 | `shadow-lg` on `--popover`, or on a `Toast`'s tone | `Dialog`, `Drawer`, `Toast` | Above everything; blocks or interrupts |

Each primitive renders its own shadow, so reaching for a level means reaching for its component. The shadow token switches by mode: a cast shadow in
light, and an inset rim with a soft falloff in dark, where black ink would not show.

<!-- rule:forge-ui-depth-hairline-width --> `border-field` takes the `--border-width` a brief turns to weigh every bordered surface, so a divider on
it thickens until a level-1 seam reads as a level-2 edge.

### 1a. Claiming a level

- <!-- rule:forge-ui-depth-primitive-first --> A shadow added to a lower primitive claims a level the markup does not show, and drifts when that
  level's shadow moves.
- <!-- rule:forge-ui-depth-earn-raise --> A surface is closer when it covers content, can be dismissed, or is a discrete object among peers; a
  region that is only important takes weight or spacing instead.
- <!-- rule:forge-ui-depth-flat-body --> Level 0 is `bg-background text-foreground`, with no border and no shadow.
- <!-- rule:forge-ui-depth-dialog-last --> Anything a user can reasonably ignore is a `Popover` at level 3 or a dismissible `Toast`.

## 2. Choosing a separator

| Given | Choose |
| --- | --- |
| Parts of one object, such as header and body | `Separator`, or `Card.Header`'s own bottom border |
| Peer objects in a list | A `gap-*` step |
| A region on a different ground | `bg-muted` with `text-muted-foreground` |
| A surface that covers something | `Card`, `Popover.Content` or `Dialog` |

- <!-- rule:forge-ui-depth-separator-order --> Each device in the order adds one more visual claim than the one before it.
- <!-- rule:forge-ui-depth-popover-token --> `Popover.Content`, `Menu.Popup` and `Dialog` already take this pair, and a hand-built panel at level 3
  or 4 matches them.

## 3. Shadows describe a light source

- <!-- rule:forge-ui-depth-soft-shadow --> A shadow stands in for a light above the interface, and an unblurred one is a second shape that reads as
  a border rather than as height.
- <!-- rule:forge-ui-depth-no-shadow-stack --> `<Card class="shadow-lg">` claims a `Dialog`'s distance from inside the page flow, so a real `Dialog`
  opened over it reads as coplanar.

### 3a. Before / after — a raised card

Carry a card's importance with weight and order, such as a `Card.Title` with `text-base` and a `Card.Description`, and leave `shadow-lg` to the
`Dialog`.

## 4. Nesting without a nested card

`forge-ui-no-nested-card` leaves two answers. Separate the inner regions at level 1, or promote genuine peers to siblings of the outer `Card`:

```tsx
import { Card, Separator } from "@y-core/forge/ui/core";

<Card>
  <Card.Content class='flex flex-col gap-4'>
    <div>Shipping</div>
    <Separator />
    <div>Billing</div>
  </Card.Content>
</Card>;
```

<!-- rule:forge-ui-depth-one-step --> A `Dialog` body with a `Menu` above it is one step at a time; a `Dialog` holding a `Card` holding a `Popover`
is three.

## 5. Take radius steps by role

- <!-- rule:forge-ui-depth-radius-role --> Taking the step by role lets a theme set a squarer field or a rounder box once, rather than in every
  component.
- <!-- rule:forge-ui-depth-radius-tracks-level --> `Card`, `Dialog` and `Menu.Popup` are `rounded-box`, and `Button` and `Input` inside them are
  `rounded-field`.

### 5a. The auth frame's phone corner

`AuthLayout`'s frame is drawn as a phone from `sm:` up, with a corner rounder than the box step. It is forge's one named exception to
`forge-ui-depth-radius-role`, ruled by the auth pages' brief. It takes `rounded-auth-frame`, which `src/auth/sources.css` derives from `--radius`,
so a theme's radius still reaches it; no other surface takes the token.
