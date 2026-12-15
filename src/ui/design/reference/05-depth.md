---
title: Depth and Elevation
description: "When a surface may lift off the page, and what shadow, border and background each mean when it does."
---

# Depth and elevation

This reference is for an author who decides how a surface separates from the page. Everything here is a **Default** — rebuttable only by an
explicit written brief, never by preference. The Floor rules that this document cites are not Defaults.

Depth in forge is not decoration. It is a claim about distance: a raised surface is asserting that it sits _closer to the user_ than what it covers.
Forge's primitives already occupy each level of the ladder below, so the design work is choosing a level rather than inventing one.

---

## 0. Quick Reference

- §1 The elevation ladder and its levels: the distances a product UI has, and the primitive that already occupies each
- §1a The two modes spell a level differently: a cast shadow in light, a rim and a falloff in dark
- §1b Claiming a level: reach for the primitive, raise only what is closer, and keep the body flat
- §2 Choosing a separator: spacing, a background token, a hairline, a shadow — cheapest first
- §3 Shadows describe a light source: blurred and offset on the block axis, and never stacked
- §3a Before / after — a raised card: a `Card` at a `Dialog`'s distance, and the modal that stops feeling modal
- §4 Nesting without a nested card: the two answers `forge-ui-no-nested-card` leaves open, and one elevation change per step
- §5 Take radius steps by role: one `--radius` family, and the step following the elevation rather than the size
- §5a The auth frame's phone corner: the one named exception to the box step, and the token that keeps it on the theme's radius

---

## 1. The elevation ladder and its levels

| Level | Surface | Primitive | What it means |
| --- | --- | --- | --- |
| 0 | Flat on `--background` | any `<div>` | Part of the page. Nothing sits above it. |
| 1 | A hairline | `Separator`, `border-border` | Regions of one surface, told apart. |
| 2 | `shadow-sm` on `--card` | `Card` | A grouped object you can point at. |
| 3 | `shadow-md` on `--popover` | `Popover.Content`, `Menu.Popup` | Transient, tied to a trigger, dismissible. |
| 4 | `shadow-lg` on `--popover` | `Dialog`, `Drawer` | Above everything; blocks or interrupts. |
| 4 | `shadow-lg` on its tone's surface | `Toast` | Above everything; interrupts. |

Each primitive already renders its shadow class, so reaching for the right level means reaching for the right component.

<!-- rule:forge-ui-depth-hairline-width --> `border-field` sets `border-width: var(--border-width)`, the one value a brief turns to weigh every
bordered surface at once. A divider that took it would thicken with them, and a level-1 seam would start to read as the edge of a level-2 object.

### 1a. The two modes spell a level differently

The shadow token switches between the modes, so a component does not. In light mode a level is a cast shadow. In dark mode, black ink over a
near-black surface would render nothing. The same shadow value therefore drops the cast layers and carries the level with a 1px inset rim plus a
soft outer falloff whose blur grows with the level. The result is a clean edge transition, not a glow, and for that reason the falloff is the
fainter of the two. The choice of level is the same in both modes.

### 1b. Claiming a level

<!-- rule:forge-ui-depth-primitive-first --> Each primitive's shadow is its level, so a shadow added to a lower primitive claims a level the markup
does not show, and drifts when that level's shadow moves.

<!-- rule:forge-ui-depth-earn-raise --> A surface is closer when it covers content, when a user can dismiss it, or when it is a discrete object
among peers. A region that is only _important_ is not closer; it takes weight or spacing instead.

<!-- rule:forge-ui-depth-flat-body --> Level 0 is `bg-background text-foreground`, with no border and no shadow.

<!-- rule:forge-ui-depth-dialog-last --> Such work is a destructive confirmation or a required decision. Anything that a user can reasonably ignore
is a `Popover` at level 3 or a `Toast` that the user can dismiss.

---

## 2. Choosing a separator

The devices that separate two regions are not interchangeable.

| Given | Choose | Because |
| --- | --- | --- |
| Parts of one object (header ↔ body) | `Separator`, or `Card.Header`'s own `border-b border-border` | One object, one elevation |
| Peer objects in a list | spacing — a `gap-*` step | Whitespace separates without adding a level |
| A region on a differently-shaded ground | `bg-muted` with `text-muted-foreground` | A background change reads as a different _kind_ of region |
| A surface that covers something | `Card`, `Popover.Content`, `Dialog` | Only a covering surface earns a shadow |

<!-- rule:forge-ui-depth-separator-order --> The order runs cheapest first, because each step adds one more visual claim.

<!-- rule:forge-ui-depth-popover-token --> `Popover.Content`, `Menu.Popup` and `Dialog` already take this pair. A hand-built panel at level 3 or 4
pairs the same two tokens (`forge-ui-foreground-pairing`).

---

## 3. Shadows describe a light source

<!-- rule:forge-ui-depth-soft-shadow --> A shadow in forge is soft and offset downward, because it stands in for a light above the interface. A hard
shadow with no blur is not a smaller version of a soft shadow. It is a second shape, and it reads as a graphic border, not as height.

<!-- rule:forge-ui-depth-no-shadow-stack --> `<Card class="shadow-lg">` is a `Card` claiming a `Dialog`'s distance while sitting in the page flow.

### 3a. Before / after — a raised card

```tsx
// Wrong — a Card raised to Dialog height to signal "this one matters".
import { Card } from "@y-core/forge/ui/core";

<Card class='shadow-lg'>
  <Card.Header>
    <Card.Title>Billing</Card.Title>
  </Card.Header>
  <Card.Content>…</Card.Content>
</Card>;
```

Costs: the card now sits at the same distance as a modal. When a real `Dialog` opens over it, the two read as coplanar, and the modal stops feeling
modal.

```tsx
// Right — importance carried by weight and order, elevation left where it belongs.
import { Card } from "@y-core/forge/ui/core";

<Card>
  <Card.Header>
    <Card.Title class='text-base'>Billing</Card.Title>
    <Card.Description>Card on file and next invoice.</Card.Description>
  </Card.Header>
  <Card.Content>…</Card.Content>
</Card>;
```

---

## 4. Nesting without a nested card

`forge-ui-no-nested-card` refuses the nested card and leaves open what to do instead. There are exactly two answers.

```tsx
// Wrong — inner regions promoted to their own elevation.
import { Card } from "@y-core/forge/ui/core";

<Card>
  <Card.Content>
    <Card>
      <Card.Content>Shipping</Card.Content>
    </Card>
    <Card>
      <Card.Content>Billing</Card.Content>
    </Card>
  </Card.Content>
</Card>;
```

Costs: three surfaces encode one object, and the inner shadows sit under the outer one, so depth reads backwards.

```tsx
// Right — one elevation, regions separated at level 1.
import { Card, Separator } from "@y-core/forge/ui/core";

<Card>
  <Card.Content class='flex flex-col gap-4'>
    <div>Shipping</div>
    <Separator />
    <div>Billing</div>
  </Card.Content>
</Card>;
```

The second answer is promotion. If the inner regions are genuinely peer objects, make them siblings of the outer `Card`, not children of it.

<!-- rule:forge-ui-depth-one-step --> A `Dialog` may hold a `Card`-free body with a `Menu` opening above it. A `Dialog` should not hold a `Card`
that holds a `Popover` that holds a bordered panel.

---

## 5. Take radius steps by role

<!-- rule:forge-ui-depth-radius-role --> `--radius-field` and `--radius-box` are role steps computed from the one `--radius` that
`forge-ui-one-radius` holds. `--radius-selector`, the pill, is a role step too, but a fixed `9999px` rather than one computed from `--radius`, so a
selector stays round whatever the theme sets. Taking the step by role is what lets a theme set a squarer field or a rounder box once, rather than in
every component.

<!-- rule:forge-ui-depth-radius-tracks-level --> Level 2 and above take the box step (`Card`, `Dialog` and `Menu.Popup` are `rounded-box`); controls
inside them take the field step (`Button` and `Input` are `rounded-field`).

### 5a. The auth frame's phone corner

`AuthLayout`'s frame is a surface, and from `sm:` up it is drawn as a phone: a phone-width column whose corner is rounder than the box step. That
corner is forge's one named exception to `forge-ui-depth-radius-role`, a ruling on the auth pages' written brief. The frame does not take a fixed
step for it. It takes `rounded-auth-frame`, a radius token `src/auth/sources.css` registers as one and a half box steps, so a theme that sets a
squarer or rounder `--radius` reaches the frame as it reaches every `Card`. No other surface takes the token.
