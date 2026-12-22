---
title: Navigation
description: "How a user knows where they are and how they get elsewhere — the navigation patterns forge's primitives support."
---

# Navigation

Forge splits navigation by what the control does, not by where it sits:

| Given | Choose | Subpath |
| --- | --- | --- |
| Destinations, the places a user can go | `Navbar` | `@y-core/forge/ui/chrome` |
| Verbs that act on the object currently open | `Toolbar` | `@y-core/forge/ui/chrome` |
| Peer views of one object already loaded | `Tabs` | `@y-core/forge/ui/core` |

`ui/core` exports a different `Toolbar` of the same name ([`catalog.md`](../catalog.md#1g-the-application-shell) §1g).

## 1. `Navbar` for the primary navigation

### 1a. The definition and its item shapes

`Navbar` renders a `NavDefinition`, not JSX children; [Describe a navigation bar as data](../../chrome/README.md#describe-a-navigation-bar-as-data)
holds the types.

| Shape | Use for |
| --- | --- |
| `NavLink` | A destination, whose `href` is a route-map key that `resolveHref` resolves |
| `NavMenu` | A group of destinations behind one trigger |
| `NavSlot` | Anything that is not a destination: identity, search, a `ThemeToggle` |
| `NavMegaMenu` | A wide panel of `NavGroup` columns from one bar trigger (§1c) |
| `NavGroup` | A heading over destinations that stay visible, at section level or as a megamenu column |

A key may resolve to a fragment, so one `Navbar` can be a single long page's table of contents.

### 1b. One bar, built from a definition

- <!-- rule:forge-ui-nav-one-primary --> With two primary bars, a user learns which bar holds what before navigating at all; most would-be second
  bars are a `NavSlot` in the first.
- <!-- rule:forge-ui-nav-config-driven --> The definition is what gives each item its `data-filter` marker, its generated menu ids and a correct
  first paint from `activeFilters`.
- <!-- rule:forge-ui-nav-section-count --> Sections spread across the bar, so two read as ends and three as ends and center, and a fourth has no
  place left to mean.

### 1c. Menus, groups and megamenus

- <!-- rule:forge-ui-nav-menu-depth --> A destination three levels deep is one the user will not find twice.
- <!-- rule:forge-ui-nav-group-over-menu --> A dropdown costs a click and hides the very list that tells a user what the surface holds.
- <!-- rule:forge-ui-nav-megamenu-when --> A megamenu's value is the side-by-side survey, so a second one competes for the panel and a single group
  under it is a dropdown in disguise.
- <!-- rule:forge-ui-nav-slot-not-link --> A `NavLink` announces a destination, and an account menu or a `ThemeToggle` is not one.

### 1d. Placement and the collapsible rail

- <!-- rule:forge-ui-nav-placement-top --> `bottom` suits a mobile-first surface, and `right` a rail on the trailing edge.
- <!-- rule:forge-ui-nav-rail-collapsible --> Under the default `"mobile"`, a side rail cannot collapse at the widths where it takes the most room.

### 1e. The rail's box in the layout

- <!-- rule:forge-ui-nav-rail-flex-item --> `Navbar`'s own `class` lands on the `<details>` inside its scope root, not on the box the flex row lays
  out, so a width set there only looks right.
- <!-- rule:forge-ui-nav-rail-persists --> A percentage height resolves to `auto` once any ancestor is `auto`. Forge gives the scope root and the
  `<nav>` `h-full` in rail mode, so the box the scope root sits in needs a definite height. A stretched item in a `flex` row has one.

### 1f. The collapsed rail's width

- <!-- rule:forge-ui-nav-rail-collapsed-width --> 56px clears `forge-ui-hit-target` for the toggle, the one control a collapsed rail shows. From
  `md` up the rail stays in the flow at both widths, so the content beside it reflows rather than being covered. Below `md`, pass `max-md:w-auto`
  with `collapsedAs="drawer"`.
- <!-- rule:forge-ui-nav-rail-wide-base --> A browser without `:has()` keeps the base, and a narrow base pins a strip that clips the open panel.

Put the width, `shrink-0` and the collapsed override on the flex item, and let the parent supply the height:

```tsx
import { Navbar } from "@y-core/forge/ui/chrome";

<div class='flex min-h-dvh'>
  <div class='w-64 shrink-0 border-e border-border has-[[data-slot~=navbar]:not([open])]:w-14'>
    <Navbar config={rail} resolveHref={routes.url} icon={AppIcon} collapsible='always' defaultOpen />
  </div>
  <main class='flex-1 min-w-0'>…</main>
</div>;
```

### 1g. The collapsed panel below `md`

- <!-- rule:forge-ui-nav-drawer-when --> `collapsible` decides when the panel collapses, and `collapsedAs` what it does: `"inline"` pushes the page
  down, and `"drawer"` slides a fixed panel over a backdrop. A few links push the page down by less than a drawer is worth.
- <!-- rule:forge-ui-nav-drawer-edge --> A rail takes no `drawerEdge`.
- <!-- rule:forge-ui-nav-drawer-containing-block --> A filtered or transformed ancestor becomes the fixed drawer's containing block, so the drawer
  opens one header tall and clipped, which no `z-index` fixes.

Put the blur on a layer behind the content, and leave the header an ordinary box:

```tsx
import { Navbar } from "@y-core/forge/ui/chrome";

<header class='sticky top-0 z-50 border-b border-border'>
  <div class='absolute inset-0 -z-10 bg-background/80 backdrop-blur-lg' aria-hidden='true' />
  <Navbar config={nav} resolveHref={hrefFor} icon={AppIcon} collapsedAs='drawer' />
</header>;
```

A drawer's glyphs and ways out are Floor (`forge-ui-nav-drawer-glyphs`, `forge-ui-nav-drawer-dismiss`, in [`floor.md`](../floor.md) §1k).

### 1h. Label destinations in the user's words

- <!-- rule:forge-ui-nav-user-labels --> "Invoices" beats "Billing service", and "Team" beats "Identity", because the label is the whole affordance.
- <!-- rule:forge-ui-nav-text-labels --> An icon-only item relies on recognition a first-time user lacks.

### 1i. Indicating the current location

The bar is rendered from configuration and never sees the request, so the app sets each item's `current` from the route it renders, as in
`{ label: "Team", href: "team", current: here === "team" }`.

<!-- rule:forge-ui-nav-current-location --> A reader who arrives from a link rather than the bar has no other anchor, and color alone does not
qualify as the cue.

An in-page navigation has no request to read, so `mountScrollSpy` from `@y-core/forge/ui/client` sets the marker as the reader scrolls. The
`aria-current` value is Floor (`forge-ui-nav-current-in-page`, in [`floor.md`](../floor.md) §1k).

## 2. `Dock` for phone-width navigation

<!-- rule:forge-ui-nav-dock-when --> A `Dock` is a fixed bottom bar of equal destinations, each a glyph over a one-word label, so it holds nothing
but destinations.

## 3. `Toolbar` for a rail of actions

- <!-- rule:forge-ui-nav-toolbar-verbs --> A destination in a toolbar reads as an action and gets clicked by accident.
- <!-- rule:forge-ui-nav-toolbar-groups --> Groups already separate, so a separator between every item separates nothing.
- <!-- rule:forge-ui-nav-toolbar-popover --> Twelve equal glyphs have no hierarchy, and a popover is where the second tier goes.

## 4. `Pagination`, and when scrolling is not it

<!-- rule:forge-ui-pagination-vs-scroll --> A paged list lets a reader bookmark page 4, return to it and reach the footer, which infinite scroll
gives up on the lists where returning is the task.

`Carousel.Dots` is `Pagination` by anchor, so the same test applies: a slide worth linking to is worth a dot.

## 5. `Tabs`, unless it is a router

<!-- rule:forge-ui-nav-tabs-loaded --> Panels already on the page work without JavaScript and are reachable by find-in-page.

| Given | Choose |
| --- | --- |
| Peer views of one object, all rendered | `Tabs` |
| Views the user should link to or bookmark | Links |
| Views that each need a fetch | Links, or `Tabs` with `activation="manual"` |
| Steps followed in a fixed order | A sequence, not tabs |

- <!-- rule:forge-ui-nav-tabs-not-router --> A tab set that changes the address bar breaks the back button in a way its roles misdescribe.
- <!-- rule:forge-ui-nav-tabs-empty --> A tablist over empty panels offers choices that all lead nowhere.

## 6. Theme contract published as constants

`@y-core/forge/ui/chrome` publishes the theme contract as constants, and [Add a flash-free theme
toggle](../../chrome/README.md#add-a-flash-free-theme-toggle) wires `FOUC_SCRIPT`. Reading them is Floor (`forge-ui-nav-theme-constants`, in
[`floor.md`](../floor.md) §2l).

- <!-- rule:forge-ui-nav-fouc-script --> Without it, a user who chose dark sees one light frame on every navigation.
- <!-- rule:forge-ui-nav-theme-toggle-placement --> `ThemeToggle` is one button that cycles light, dark and system, small enough for a slot in the
  bar the reader already has.

```tsx
import { Navbar, ThemeToggle } from "@y-core/forge/ui/chrome";
import { createIcon } from "@y-core/forge/ui/core";

const AppIcon = createIcon(assets.path("sprites/ui.svg"));

<Navbar config={config} resolveHref={hrefFor} icon={AppIcon} slots={{ theme: <ThemeToggle icon={AppIcon} /> }} />;
```
