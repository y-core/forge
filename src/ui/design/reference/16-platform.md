---
title: Platform
description: "What the browser now does in one declaration that the surrounding ecosystem still writes by hand, paired form by form."
---

# Platform

This file pairs each hand-written pattern with the platform feature that replaced it, for an author or reviewer of forge UI. The browser now does in
one declaration a long list of things that the surrounding ecosystem still writes by hand, and every rule here names one of those pairs.

The file is organized by how strongly forge holds each pair, because that strength decides the form of the rule's sentence.

- **Tier A** is Floor, and lives in [`../floor.md`][floor]: the pattern is the older spelling, and it is refused.
- **Tier B** is behavior the platform now implements: a dialog, a disclosure, a reveal. Each is a `Default:`.
- **Tier C** is the authoring form — how a stylesheet is ordered, scoped and wrapped. Each is a `Default:` too.

Patterns already named elsewhere keep their ids — `forge-ui-reduced-motion` in [`../floor.md`][floor] and `forge-ui-interaction-focus-visible` in
[`09-interaction.md`][interaction] — and are cited, never restated, because a second id for one sentence splits every finding that rests on it.

Where a rule is wrong for one line, such as a physical inset that is meant not to mirror or a panel that is meant not to light-dismiss, the
departure is stated at that line with a written reason: `forge-suppression-needs-reason` holds an `oxlint-disable` to one, and
`validate-modern-css` accepts a `modern-css-allow` only with one. A silent exception reads as a missed rule.

---

## 0. Quick Reference

- §1 Tier A — the older spelling: Floor rules, cited here and argued in `floor.md`, and one card that breaks four of them
- §2 Tier B — behavior the platform implements: adopting an implementation also adopts its semantics
- §2a Modals and popovers: the native `<dialog>`, the Popover API, and light dismissal as the discriminator
- §2b Disclosure and inertness: `<details>` reaching find-in-page, and `inert` over a `tabindex` sweep
- §2c Entry, exit and repeating motion: `@starting-style` over `requestAnimationFrame`, geometry on the base selector, keyframes over `setInterval`
- §2d Paths, gradients and reveals: `offset-path`, a registered angle, a CSS mask, `animation-timeline`
- §2e Layout the platform can drive: scrolling, snapping, `anchor()` and `field-sizing`
- §2f Ancestors, counters and numbers: `:has()`, CSS counters, and an interpolated `@property`
- §2g Detecting the theme in script: why forge's own theme is script's job and the OS's is not
- §3 Tier C — the authoring form: how a stylesheet is ordered, scoped and wrapped
- §3a Cascade and scope: `@layer`, native nesting, `@scope`, and `:is()` against a comma list
- §3b Container queries and subgrid: sizing against a container, and inheriting a parent's tracks
- §3c Height interpolation and `display: contents`: `interpolate-size`, and the box a wrapper takes with it
- §3d Restyled controls and `accent-color`: `accent-color`, and the view transition a full navigation earns
- §3e Balanced headings and sized fields: `text-balance` at `text-2xl` and up, `text-pretty` on body copy, and a self-sizing `Textarea`
- §3f The one modern answer forge refuses: ring, border and outline tokens are excluded outright
- §4 Sources of the platform catalog: the curation this file's catalog rests on, and what was re-derived

---

## 1. Tier A — the older spelling

These rules are flat, and a brief cannot rebut them. Each replacement states the intent of the pattern it replaces in the platform's own
spelling, so a brief has nothing to choose between, and each rule is Floor: `forge-ui-platform-aspect-ratio`, `forge-ui-platform-centering`,
`forge-ui-platform-scrollbar`, `forge-ui-platform-line-clamp`, `forge-ui-platform-light-dark`, `forge-ui-platform-image-set`,
`forge-ui-platform-isolation` and `forge-ui-platform-logical-spacing`, in [`../floor.md`][floor]. The rendered box can change when the declaration
moves, and `floor.md` names, rule by rule, what changes and what to check before rewriting.

```tsx
// Wrong — the older spelling of four separate things, in one card.
<div class="relative ml-4 pb-[56.25%]">
  <img src={shot.url} alt="" class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" />
  <p class="pl-2 text-left -webkit-line-clamp-2">{shot.caption}</p>
</div>;

// Costs: a ratio box that resolves against the wrong axis, a centering that breaks the moment the
// card is transformed, a caption clamped only under a box type the layout did not ask for, and
// three spacings that do not turn around in an RTL locale.

// Right.
<div class="relative ms-4 aspect-video">
  <img src={shot.url} alt="" class="size-full object-cover" />
  <p class="ps-2 text-start line-clamp-2">{shot.caption}</p>
</div>;
```

---

## 2. Tier B — behavior the platform implements

Each of these rules replaces script with a browser behavior, and each replacement brings semantics that the script did not have. That is why they
are `Default:` rules and not flat ones: the semantics are usually what you wanted, and occasionally they are what you cannot have.

### 2a. Modals and popovers

<!-- rule:forge-ui-platform-native-dialog --> `showModal()` is three behaviors at once: the top layer, page-wide inertness and the Escape key.
Re-declaring the role on a positioned `div` claims all three in the accessibility tree and implements none of them. That gap is the failure: a
screen-reader user is told that the page behind is unavailable, and can still tab into it. On a `popover` element the gap does not open, so
`role="dialog"` on one is not this defect and is not flagged, because the platform already gives it the top layer, Escape and light dismiss.
`aria-modal` is the one claim that a popover still cannot make good on, and it stays flagged wherever it appears.

<!-- rule:forge-ui-platform-native-popover --> Light dismissal is the discriminator, and it is not configurable: an `auto` popover closes on an
outside click and on Escape. A panel whose whole purpose is to stay open is not a popover, however it is positioned. This rule looks at the file as
a whole: a module that declares a popover anywhere is taken to be using the API.

### 2b. Disclosure and inertness

<!-- rule:forge-ui-platform-native-details --> `<details>` gives you the toggle, the keyboard, the accessible state and find-in-page, which reaches
the closed content as the browser expands it. Check that last behavior against your requirement, and do not assume it: a scripted panel kept its
content out of find-in-page for certain, and `<details>` does not.

<!-- rule:forge-ui-platform-inert --> A `Dialog` opened as a modal gets inertness from the platform and needs none of this. The sweep is what a
hand-built panel does instead, and it is worse than it looks: it restores whatever it saved, so any element whose `tabindex` changed while the panel
was open comes back wrong.

```tsx
// Wrong — a hand-built modal: the role claimed, the behavior written, the tab order swept.
<div role='dialog' aria-modal='true' class='fixed inset-0 z-50'>
  <div class='absolute top-1/2 left-1/2'>
    <button type='button' aria-expanded={isOpen} data-on-click='togglePanel'>
      Details
    </button>
  </div>
</div>;

// Costs: three behaviors announced and none implemented — no top layer, no Escape, and a page
// behind that is reachable by Tab while the reader is told it is not.

// Right.
import { Collapsible, createIcon, Dialog } from "@y-core/forge/ui/core";

const AppIcon = createIcon("/assets/icons.svg");

<Dialog id='details' openModal label='Details'>
  <Collapsible>
    <Collapsible.Trigger icon={AppIcon}>Details</Collapsible.Trigger>
    <Collapsible.Content>{detail}</Collapsible.Content>
  </Collapsible>
</Dialog>;
```

### 2c. Entry, exit and repeating motion

<!-- rule:forge-ui-platform-entry-motion --> The `requestAnimationFrame` idiom exists to force a style recalculation between the insertion and the
class, which is the problem `@starting-style` was specified to remove.

<!-- rule:forge-ui-platform-exit-geometry --> `transition-behavior: allow-discrete` keeps the element painted for the whole exit after the open
state stops matching. A declaration keyed on that state is therefore gone on the exit's first frame, and the panel collapses while it is still
fading. `display` is the one property that belongs on the open state. On the base selector it outranks the rule that hides a closed popover, as
`forge-ui-interaction-no-display-on-popup` states, and with `allow-discrete` and a `none` endpoint the open value holds until the exit ends.

<!-- rule:forge-ui-platform-ticker --> Keyframes run off the main thread, so the motion survives a busy tab where the interval stutters. The gate is
not optional here, because `forge-ui-reduced-motion` is Floor. A declared animation takes the `motion-safe:` gate as an authored transition does,
and `forge-ui-reduced-motion` sets what `motion-reduce:` gets.

### 2d. Paths, gradients and reveals

<!-- rule:forge-ui-platform-motion-path --> `offset-path` also **rotates** the element along the path unless `offset-rotate` says otherwise, which
the scripted version was not doing. Forge's shipped looping motions are the two waiting indicators, `Spinner`'s `animate-spin` and `Skeleton`'s
`animate-pulse`, and the motion budget in `forge-ui-density-motion-budget` decides whether another one belongs on the surface.

<!-- rule:forge-ui-platform-animated-border --> Registering the angle makes it interpolable, and an interpolable angle lets the gradient repaint
with no frame callback. An animated border is a high-variance decision before it is a technique. Forge's boundary is `border-border`, and raising
the variance dial is a brief's business.

<!-- rule:forge-ui-platform-reveal-mask --> `Skeleton` is the shipped stand-in for content that has not arrived: `animate-pulse` over `bg-muted`. It
is worth reaching for before a bespoke reveal, because the shape it holds is the shape that is coming.

<!-- rule:forge-ui-platform-scroll-reveal --> Forge ships two observers and neither is this pattern: `registerLazyImport` loads a module and
`mountScrollSpy` marks the active navigation link. What separates them is the callback body — neither touches a class on the observed element.

### 2e. Layout the platform can drive

<!-- rule:forge-ui-platform-smooth-scroll --> `mountScrollSpy` from `@y-core/forge/ui/client` marks which section the reader is in, and the
scrolling itself is the browser's. The header offset is `scroll-margin`, not a number subtracted from a measured `offsetTop`. `mountScrollSpy` reads
that same declaration, so the offset is stated once.

<!-- rule:forge-ui-platform-carousel --> The scrolled region is still bounded by `forge-ui-layout-scroll-area-bound`: a track fed by unbounded data
belongs inside `ScrollArea` rather than growing the page.

<!-- rule:forge-ui-platform-anchor-positioning --> That exception is a shipped path, not a hypothetical. `openPopoverAt` from
`@y-core/forge/ui/client` places a popup at coordinates, and `POPOVER_COORDS_ATTR` from `@y-core/forge/ui/contracts` is the attribute that marks it,
so that the anchored rules stand down. `anchor()` needs both elements in one anchor scope, which a measured rectangle never required.

<!-- rule:forge-ui-platform-field-sizing --> The scripted version capped the height implicitly, by only ever measuring content that fitted.

<!-- rule:forge-ui-platform-field-sizing-bound --> `field-sizing: content` caps nothing: the control grows with every line, so a pasted log grows
the page with it.

### 2f. Ancestors, counters and numbers

<!-- rule:forge-ui-platform-parent-state --> Going live is the upgrade in almost every case: a class the script set on one event stops agreeing with
the state the moment anything else changes it, and `:has()` cannot fall out of step because there is nothing to keep in step.

<!-- rule:forge-ui-platform-counters --> Rows arrive from the server and are swapped by htmx; the ordinal is a property of the position rather than
of the row, and a counter is the spelling that says so.

<!-- rule:forge-ui-platform-count-up --> That exception covers most product UI. `Meter` and `Progress` carry their value in the DOM, because the
control's accessible value exists only when the value is there. A count-up is a marketing moment, and `forge-ui-reduced-motion` governs it like
every other motion.

### 2g. Detecting the theme in script

<!-- rule:forge-ui-platform-theme-detection --> `ThemeToggle` from `@y-core/forge/ui/chrome` writes an explicit preference through `THEME_ATTR`,
`DARK_CLASS` and `THEME_STORAGE_KEY`, and `FOUC_SCRIPT` applies it before first paint. The media query does not report that preference, because it
is not the OS's. A class-driven or attribute-driven theme is script's job by construction; a value that only ever follows the OS is not.

---

## 3. Tier C — the authoring form

These rules change how a stylesheet is written, not what it renders. Their overrides are almost always about specificity or containment, so read the
consequence of each, not its syntax.

### 3a. Cascade and scope

<!-- rule:forge-ui-platform-layer --> That consequence is also the trap in a partial migration: moving _some_ of a sheet into a layer inverts the
order it had, because everything left outside now wins.

<!-- rule:forge-ui-platform-nesting --> Nesting alone is not a reason to compile anything. One difference matters before a migration: native nesting
resolves a bare type selector differently from the preprocessor, which needs no `&` in front of an element name.

<!-- rule:forge-ui-platform-scope --> Forge's own stylesheet reaches components through `[data-slot~="…"]` attribute selectors rather than a class
prefix, so this is a rule about an app's own sheet rather than about forge's.

<!-- rule:forge-ui-platform-selector-list -->

### 3b. Container queries and subgrid

<!-- rule:forge-ui-platform-container-query --> `mountViewportCollapse` from `@y-core/forge/ui/client` is the shell-level case and is correctly
viewport-driven. Everything below it is not: a card that is narrow in a sidebar and wide in the main column has no relationship to the window at
all. Declaring `container-type` establishes containment on that ancestor, which can change the ancestor's own sizing. Check that before you add it.

<!-- rule:forge-ui-platform-subgrid --> `Card.Header` is the shape this shows up around: it lays out on `grid-cols-[1fr_auto]`, and a child that
restates those tracks has quietly promised to be edited twice. Subgrid also makes the child stretch to the parent's tracks, where an independently
sized one did not.

### 3c. Height interpolation and `display: contents`

<!-- rule:forge-ui-platform-interpolate-size --> The keyword is allowed from the declaring element down, so a transition between two descendants
needs it declared above both. `Collapsible` and `Accordion` are the disclosures `forge-ui-interaction-no-motion-on-layout` carves out for this
reason: their height change is the moment, not an accident of it.

<!-- rule:forge-ui-platform-display-contents --> The check flags only a bare `<div>` or `<span>`, so an `<hgroup>` that names a heading and its
intro is not flagged, and any other group's `<div>` clears only with a `modern-css-allow` reason. Neither `<header>` nor `<section>` is a neutral
name for the group. A `<header>` outside sectioning content is a second `banner` landmark, and it is invalid inside a `<footer>`. A `<section>` is
sectioning content that wants a heading of its own. `forge-ui.css` uses `display: contents` for the theme-icon spans, which are wrappers around a
glyph and nothing else. Check the accessibility role too: older engines drop the box's role with it, so a wrapper that carries one is not a
candidate.

### 3d. Restyled controls and `accent-color`

<!-- rule:forge-ui-platform-accent-color --> That override is forge's own position, not a hypothetical, and `forge-ui-affordance-replacement` is
why. Suppressing the appearance gives up the exemption that WCAG 1.4.11 grants an unmodified control. The replacement therefore owes both an
explicit `border-input` boundary with a `checked:bg-primary` fill **and** the forced-colors block that gives a High Contrast reader two
distinguishable squares. `accent-color` tints the control and cannot change its shape, so it is the right answer only where the shape was never in
question.

<!-- rule:forge-ui-platform-view-transition --> The opt-in animates only a same-origin navigation whose outgoing and incoming documents both carry
it. `startViewTransition()` is the same-document API: it animates a DOM change made in its callback. Wrapping a navigation in it animates nothing,
because the document unloads before the new state is captured. A fragment swap belongs to [`11-htmx.md`][htmx]. This rule is the document-level
case, and `forge-ui-reduced-motion` gates the whole moment.

### 3e. Balanced headings and sized fields

<!-- rule:forge-ui-platform-text-balance --> That cap is why the rule states a condition rather than an always: past it the property silently does
nothing, and a heading you believed was balanced is not.

<!-- rule:forge-ui-platform-text-pretty -->

<!-- rule:forge-ui-platform-field-sizing-adopt --> This is the unadopted case of `forge-ui-platform-field-sizing`, which is the scripted one; the
override is the same, and so is the caution — once the control sizes to content, `rows` stops being the height and only a `max-h-*` step bounds it.

### 3f. The one modern answer forge refuses

<!-- rule:forge-ui-platform-color-mix --> **Ring, border and outline tokens are excluded outright**, and the exclusion is a finding, not a
preference. A mix with `transparent` composites against the backdrop. A ring expressed that way therefore measures against whatever is behind it,
not against the surface, and lands under the 3:1 non-text floor that WCAG 1.4.11 sets for a focus indicator. [`09-interaction.md`][interaction]'s
`forge-ui-interaction-ring-token` states what those tokens are instead.

Stating the exclusion here, and not narrowing the rule, keeps a reader from wondering why the derived token they wrote was never suggested.
`forge-ui-contrast-floor` is Floor and outranks this Default wherever the two meet. `forge-ui-color-scale-no-adhoc-tint` is the same instinct stated
in utility terms: move a stop along the ramp rather than faking the step in between.

```css
/* Wrong — a second literal, and a ring expressed as a tint. */
.panel-hover {
  background: #eceef0;
}

/* Costs: a shade that stops tracking the token it came from, and a focus indicator whose measured
   ratio depends on whatever happens to be painted behind it. */

/* Right — derive the shade, and take the ring from a solid step. */
.panel-hover {
  background: color-mix(in oklch, var(--card), var(--foreground) 6%);
}
```

---

## 4. Sources of the platform catalog

The catalog this file rests on — which hand-written patterns are worth naming at all, and which platform feature replaces each one — is curated by
**CSS Radar** (`cssradar.com`) and by **modern-css.com**, together with the two reference articles they publish on the subject. That curation is
what is credited here: the selection is theirs.

Every rule above is written fresh. Each was re-derived against forge's own components, tokens and utilities, its trigger stated to match what
forge's own check detects, and its override condition argued from the consequence of adopting the feature rather than carried over from any source.
See [`UI_DESIGN_GUIDANCE.md`][udg-7] §7 for the constraint this footer discharges.

[floor]: ../floor.md
[htmx]: ./11-htmx.md
[interaction]: ./09-interaction.md
[udg-7]: ../../../../docs/UI_DESIGN_GUIDANCE.md#7-sourcing-constraint-and-attribution
