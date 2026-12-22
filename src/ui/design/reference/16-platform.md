---
title: Platform
description: "What the browser now does in one declaration that the surrounding ecosystem still writes by hand, paired form by form."
---

# Platform

Each rule here pairs a hand-written pattern with the platform feature that replaced it. Tier A (§1) is Floor. Tier B (§2), behavior the platform now
implements, and Tier C (§3), how a stylesheet is written, are Defaults.

Where a rule is wrong for one line, state the departure at that line with a reason. `forge-suppression-needs-reason` requires one on an
`oxlint-disable`, and `validate-modern-css` accepts `modern-css-allow` only with one.

## 1. Tier A — the older spelling

Each Tier A rule gives the platform's spelling of the same intent, so a brief has nothing to choose; [`floor.md`](../floor.md) says, rule by rule,
what the rendered box can change.

```tsx
<div class='relative ms-4 aspect-video'>
  <img src={shot.url} alt='' class='size-full object-cover' />
  <p class='ps-2 text-start line-clamp-2'>{shot.caption}</p>
</div>;
```

## 2. Tier B — behavior the platform implements

Each replacement brings semantics the script lacked. They are usually what you want, which is why these rules are Defaults.

### 2a. Modals and popovers

<!-- rule:forge-ui-platform-native-dialog --> `showModal()` gives the top layer, page-wide inertness and Escape. A role on a positioned `div` claims
all three to the accessibility tree and implements none, so a screen-reader user can tab into a page they were told is unavailable. `role="dialog"`
on a `popover` element is not flagged, because the platform supplies the behaviors. `aria-modal` is flagged everywhere.

<!-- rule:forge-ui-platform-native-popover --> Light dismissal is not configurable: an `auto` popover closes on an outside click and on Escape.

### 2b. Disclosure and inertness

<!-- rule:forge-ui-platform-native-details --> `<details>` gives the toggle, the keyboard, the accessible state and find-in-page. Find-in-page
reaches closed content and expands it, which a scripted panel never did. Check that against your requirement.

<!-- rule:forge-ui-platform-inert --> A modal `Dialog` is already inert behind. A `tabindex` sweep restores the values it saved, so an element whose
`tabindex` changed meanwhile comes back wrong.

### 2c. Entry, exit and repeating motion

<!-- rule:forge-ui-platform-entry-motion --> The `requestAnimationFrame` idiom forces a style recalculation between insertion and class, which
`@starting-style` removes.

<!-- rule:forge-ui-platform-exit-geometry --> `allow-discrete` keeps the element painted after the open state stops matching. Geometry keyed on that
state is gone on the first exit frame, so the panel collapses mid-fade. `display` belongs on the open state, because on the base selector it
outranks the UA rule that hides a closed popover.

<!-- rule:forge-ui-platform-ticker --> Keyframes run off the main thread, so the motion survives a busy tab. A declared animation takes the
`motion-safe:` gate like an authored transition.

### 2d. Paths, gradients and reveals

<!-- rule:forge-ui-platform-motion-path --> `offset-path` also rotates the element along the path unless `offset-rotate` says otherwise.
`forge-ui-density-motion-budget` decides whether a new looping motion belongs on the surface.

<!-- rule:forge-ui-platform-animated-border --> A registered angle interpolates, so the gradient repaints with no frame callback. An animated border
is a variance decision, and the brief's to make.

<!-- rule:forge-ui-platform-reveal-mask --> Reach for `Skeleton` before a bespoke reveal, because it holds the shape that is coming.

<!-- rule:forge-ui-platform-scroll-reveal --> `registerLazyImport` and `mountScrollSpy` also observe intersection, but neither sets a class on the
observed element, so neither is this pattern.

### 2e. Layout the platform can drive

<!-- rule:forge-ui-platform-smooth-scroll --> `mountScrollSpy` reads the `scroll-margin` declaration, so the header offset is stated once.

<!-- rule:forge-ui-platform-carousel --> A track fed by unbounded data still belongs inside `ScrollArea`, per `forge-ui-layout-scroll-area-bound`.

<!-- rule:forge-ui-platform-anchor-positioning --> For a point anchor, `openPopoverAt` from `@y-core/forge/ui/client` places the popup, and
`POPOVER_COORDS_ATTR` marks it so the anchored rules stand down. `anchor()` needs both elements in one anchor scope.

<!-- rule:forge-ui-platform-field-sizing --> The scripted version capped height implicitly, by measuring only content that fitted.

<!-- rule:forge-ui-platform-field-sizing-bound --> `field-sizing: content` caps nothing, so a pasted log grows the page.

### 2f. Ancestors, counters and numbers

<!-- rule:forge-ui-platform-parent-state --> A class set on one event stops agreeing with the state once anything else changes it, and `:has()` has
nothing to keep in step.

<!-- rule:forge-ui-platform-counters --> htmx swaps rows in, and an ordinal belongs to the position, not the row.

<!-- rule:forge-ui-platform-count-up --> `Meter` and `Progress` keep their value in the DOM, because their accessible value needs it there.

### 2g. Detecting the theme in script

<!-- rule:forge-ui-platform-theme-detection --> `ThemeToggle` writes an explicit preference that `FOUC_SCRIPT` applies before first paint. The media
query cannot report it, because it is not the OS's preference.

## 3. Tier C — the authoring form

These rules change how a stylesheet is written, not what it renders. Their consequences are about specificity and containment.

### 3a. Cascade and scope

<!-- rule:forge-ui-platform-layer --> In a partial migration, moving some rules into a layer inverts their order, because everything left unlayered
now wins.

<!-- rule:forge-ui-platform-nesting --> Native nesting cannot build a selector from a fragment, so `&__title` is written out in full. It matches the
parent as if wrapped in `:is()`, so a rule nested under a selector list takes the most specific member's specificity.

<!-- rule:forge-ui-platform-scope --> Forge's own sheet selects `[data-slot~="…"]`, not a class prefix, so this rule is for an app's sheet.

<!-- rule:forge-ui-platform-selector-list --> Four or more selectors read as one subject, and `:is()` states the shared part once.

### 3b. Container queries and subgrid

<!-- rule:forge-ui-platform-container-query --> `mountViewportCollapse` is the shell-level, viewport-driven case. `container-type` establishes
containment, which can change the ancestor's own sizing, so check it before adding.

<!-- rule:forge-ui-platform-subgrid --> `Card.Header` lays out on `grid-cols-[1fr_auto]`, and a child restating those tracks must be edited twice.
Subgrid also stretches the child to the parent's tracks.

### 3c. Height interpolation and `display: contents`

<!-- rule:forge-ui-platform-interpolate-size --> The keyword applies from the declaring element down, so a transition between two descendants needs
it declared above both.

<!-- rule:forge-ui-platform-display-contents --> Use `<hgroup>` for a heading and its intro. A `<header>` outside sectioning content is a second
`banner` landmark, and a `<section>` wants its own heading. Older engines drop a box's role with it, so a wrapper with a role is not a candidate.

### 3d. Restyled controls and `accent-color`

<!-- rule:forge-ui-platform-accent-color --> `accent-color` tints a control but cannot change its shape. A redrawn mark owes what
`forge-ui-affordance-replacement` sets.

<!-- rule:forge-ui-platform-view-transition --> The opt-in animates a same-origin navigation only when both documents carry it.
`startViewTransition()` is the same-document API, and wrapping a navigation in it animates nothing.

### 3e. Balanced headings and sized fields

<!-- rule:forge-ui-platform-text-balance --> Past its line cap the property does nothing, silently.

<!-- rule:forge-ui-platform-text-pretty --> Pretty wrapping keeps a paragraph from ending on one stranded word.

<!-- rule:forge-ui-platform-field-sizing-adopt --> Once the control sizes to content, `rows` stops being its height, and
`forge-ui-platform-field-sizing-bound` applies.

### 3f. The one modern answer forge refuses

<!-- rule:forge-ui-platform-color-mix --> Ring, border and outline tokens are excluded. A mix with `transparent` takes its color from the backdrop,
so a focus ring drawn that way can fall under the WCAG 1.4.11 3:1 floor. `forge-ui-interaction-ring-token` sets what those tokens are instead.

```css
.panel-hover {
  background: color-mix(in oklch, var(--card), var(--foreground) 6%);
}
.panel-hover:focus-visible {
  outline: 2px solid var(--ring);
}
```
