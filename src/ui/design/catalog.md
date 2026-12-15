---
title: Component Catalog
description: "Which component to reach for, for which job — every rule a rebuttable default, with floor ids cited rather than restated."
---

# Component catalog

This file says which component to reach for first, for each job a builder names. It is for anyone composing a forge UI surface. The Floor
(`floor.md`) says what you may never do; this file holds rebuttable defaults, and cites Floor ids rather than restating them.

---

## 0. Quick Reference

- §1 Which component each job takes: the routing table, keyed by the job as a builder would say it
- §1a Actions, status and notification: buttons, badges, alerts, toasts, flashes
- §1b Overlays and disclosure: dialogs, popovers, menus, tooltips, drawers, tabs, accordions
- §1c Containers and separation: cards, separators, scroll areas, joins, stacks
- §1d Waiting, progress and identity: skeletons, spinners, progress, meters, avatars
- §1e Forms and input: which control takes which kind of value
- §1f Data display and navigation: tables, empty states, stats, links, breadcrumbs, pagination
- §1g The application shell: navbar, dock, toolbar, theme toggle, bound controls
- §2 Choosing between near neighbors: the close pairs, and the test that separates each
- §2a Actions and confirmation: one primary per surface, and when a confirmation earns its dialog
- §2b Waiting and notification: skeleton against spinner, alert against toast
- §2c Overlays and disclosure: the lightest overlay the job survives, and tabs against accordion
- §2d Choosing an input control: option count, the field wrapper, and which barrel to import from
- §2e Containers and bounded regions: when a card earns its elevation, when a scroll region does
- §3 Wrong tool → right tool: the common wrong substitutions, and what decides each

---

## 1. Which component each job takes

Every import names a subpath; the `ui` namespace publishes no bare barrel of its own.

### 1a. Actions, status and notification

| The job | Reach for | Subpath |
| --- | --- | --- |
| Trigger the one action this surface exists for | `Button` (its default `tone="primary"`) | `@y-core/forge/ui/core` |
| Offer a supporting action beside it | `Button` `tone="neutral" appearance="outline"` | `@y-core/forge/ui/core` |
| Offer a low-stakes or repeated action (row action, dismiss) | `Button` `tone="neutral" appearance="ghost"` | `@y-core/forge/ui/core` |
| Let the reader copy a value shown on the page, such as a setup key | `CopyButton` (needs `<Announcer />`) | `@y-core/forge/ui/core` |
| Let the reader save a value shown on the page as a file, such as recovery codes | `DownloadButton` (needs `<Announcer />`) | `@y-core/forge/ui/core` |
| Let the reader print the page, such as a list of recovery codes | `PrintButton` | `@y-core/forge/ui/core` |
| Confirm a destructive action | `Dialog` + `Alert` `tone="destructive"` | `@y-core/forge/ui/core` |
| Label a record's status or category | `Badge` | `@y-core/forge/ui/core` |
| State a condition that persists on the page | `Alert` | `@y-core/forge/ui/core` |
| Surface a background result the user did not wait for | `Toast` inside `Toast.Container` | `@y-core/forge/ui/core` |
| Carry a result across a redirect | `Flash` / `FlashContainer` / `createFlash` | `@y-core/forge/ui/server` |
| Swap a notification into a live page out-of-band | `FlashOob` | `@y-core/forge/ui/server` |
| Tell a screen reader something without showing it | `Announcer` once in the layout, then `announce()` from `ui/client` | `@y-core/forge/ui/core` |
| Show a record's liveness as a colored dot | `Status` (needs a `label`) | `@y-core/forge/ui/core` |
| Hang a count or a dot off the corner of a control | `Indicator` (`.Item` takes `placement`) | `@y-core/forge/ui/core` |

### 1b. Overlays and disclosure

| The job | Reach for | Subpath |
| --- | --- | --- |
| Interrupt for a decision that blocks the task | `Dialog` | `@y-core/forge/ui/core` |
| Show secondary controls anchored to a trigger | `Popover` | `@y-core/forge/ui/core` |
| Offer a list of commands from a trigger | `Menu` | `@y-core/forge/ui/core` |
| Name an icon-only control on hover | `Tooltip` (`.Trigger` `kind='label'`) | `@y-core/forge/ui/core` |
| Show one of several peer views in one region | `Tabs` | `@y-core/forge/ui/core` |
| Let several independent sections expand | `Accordion` | `@y-core/forge/ui/core` |
| Hide one optional block behind a disclosure | `Collapsible` | `@y-core/forge/ui/core` |
| Open a panel from an edge, blocking the page behind it | `Drawer` (`side`) | `@y-core/forge/ui/core` |

### 1c. Containers and separation

| The job | Reach for | Subpath |
| --- | --- | --- |
| Group content that has its own title and action | `Card` | `@y-core/forge/ui/core` |
| Divide regions inside one container | `Separator` | `@y-core/forge/ui/core` |
| Bound a long list to a fixed height | `ScrollArea` | `@y-core/forge/ui/core` |
| Group adjacent controls into one shape | `Join` | `@y-core/forge/ui/core` |
| Layer cards in one cell so the pile reads as one thing | `Stack` | `@y-core/forge/ui/core` |
| Let the platform scroll a snapping strip of media | `Carousel` (`.Item`, `.Dots`) | `@y-core/forge/ui/core` |

### 1d. Waiting, progress and identity

| The job | Reach for | Subpath |
| --- | --- | --- |
| Show a value that is loading | `Skeleton` | `@y-core/forge/ui/core` |
| Show an action in flight with no known shape | `Spinner` (needs an `icon`) | `@y-core/forge/ui/core` |
| Show how far a task has run | `Progress` | `@y-core/forge/ui/core` |
| Show a measurement within a known range | `Meter` | `@y-core/forge/ui/core` |
| Represent a person or account | `Avatar` (`.Fallback`) | `@y-core/forge/ui/core` |
| Hand a URI to a phone camera, such as an authenticator setup | `QrCode` | `@y-core/forge/ui/core` |
| Draw a sprite glyph | `Icon` / `createIcon` / `ForgeIcon<Name>` | `@y-core/forge/ui/core` |

### 1e. Forms and input

| The job | Reach for | Subpath |
| --- | --- | --- |
| Submit data to a route | `Form` | `@y-core/forge/ui/core` |
| Wire a validated field's label, error, and `aria-*` | `FormField` | `@y-core/forge/ui/core` |
| Lay out a settings row that is not validated | `Field` | `@y-core/forge/ui/core` |
| Name a standalone control | `Label` | `@y-core/forge/ui/core` |
| Take one line of text | `Input` | `@y-core/forge/ui/core` |
| Take several lines of text | `Textarea` | `@y-core/forge/ui/core` |
| Pick one of many options (§2d sets the count) | `Select` (needs an `icon`) | `@y-core/forge/ui/core` |
| Show several options at once without a popup | `Select` with `rows` | `@y-core/forge/ui/core` |
| Pick one of a few options, all worth showing (§2d sets the count) | `RadioGroup` or `ToggleGroup` `type="single"` | `@y-core/forge/ui/core` |
| Pick any number from a visible set | `CheckboxGroup` or `ToggleGroup` `type="multiple"` | `@y-core/forge/ui/core` |
| Flip a single setting that applies immediately | `Switch` | `@y-core/forge/ui/core` |
| Toggle one mode in a toolbar | `Toggle` | `@y-core/forge/ui/core` |
| Pick an approximate value on a continuum | `Slider` | `@y-core/forge/ui/core` |
| Take an exact number with bounds and steps | `NumberField` | `@y-core/forge/ui/core` |
| Take a one-time code from an email or authenticator app | `OtpInput` | `@y-core/forge/ui/core` |
| Take a file from the user | `FileInput` | `@y-core/forge/ui/core` |
| Challenge a submission that reaches a real cost | `Turnstile` | `@y-core/forge/ui/core` |

### 1f. Data display and navigation

| The job | Reach for | Subpath |
| --- | --- | --- |
| Show rows of a record set with columns that align | `Table` | `@y-core/forge/ui/core` |
| Say what to do when a list or table is empty | `EmptyState` | `@y-core/forge/ui/core` |
| Lead with a single headline number | `Stat` | `@y-core/forge/ui/core` |
| Show how far through a known sequence of steps the user is | `Steps` (`.Step` takes `state`) | `@y-core/forge/ui/core` |
| Show a dated record of events that already happened | `Timeline` (`.Item` takes `state`) | `@y-core/forge/ui/core` |
| Send the reader somewhere else | `Link` | `@y-core/forge/ui/core` |
| Show where this page sits in the hierarchy | `Breadcrumbs` | `@y-core/forge/ui/core` |
| Move through a long list one page at a time | `Pagination` | `@y-core/forge/ui/core` |
| Narrow a list to one facet, with no script | `Filter` | `@y-core/forge/ui/core` |
| Name a keyboard shortcut in prose | `Kbd` | `@y-core/forge/ui/core` |

### 1g. The application shell

| The job | Reach for | Subpath |
| --- | --- | --- |
| Give the app its top-level navigation | `Navbar` | `@y-core/forge/ui/chrome` |
| Give a phone-width app its primary destinations | `Dock` | `@y-core/forge/ui/chrome` |
| Group actions that act on the current view | `Toolbar` | `@y-core/forge/ui/chrome` |
| Let the user choose light, dark, or system | `ThemeToggle` | `@y-core/forge/ui/chrome` |
| Bind a control to a client signal | the bound twin of the control; `src/ui/controls/mod.ts` lists them | `@y-core/forge/ui/controls` |

`Toolbar` also exists in `@y-core/forge/ui/core` as the generic roving-focus row. The chrome one is the application shell's; reach for the core one
when you are building a control strip inside a surface rather than around it.

---

## 2. Choosing between near neighbors

Each pair below is one a reader can arrive at from either side.

### 2a. Actions and confirmation

One primary per surface is `forge-ui-hierarchy-one-primary`'s, in `reference/01-hierarchy.md` §1, where the outline and ghost appearances make up
the rest of the pyramid.

<!-- rule:forge-ui-catalog-destructive-confirm --> A confirmation on an action the user can undo trains them to dismiss confirmations, and the one
that guards a real loss is dismissed with the rest. Naming the loss and the verb is what keeps the remaining ones from reading as routine.

### 2b. Waiting and notification

`Skeleton` against `Spinner` is `forge-ui-state-skeleton-shape`'s, in `reference/07-states.md` §1: a `Skeleton` holds the layout, so the load
does not end in a reflow.

<!-- rule:forge-ui-catalog-alert-vs-toast --> The test is dismissal: a `Toast` can leave before it is read, so only a result that is safe
to miss belongs in one, and a completed result takes it per `forge-ui-state-success-toast`.

### 2c. Overlays and disclosure

<!-- rule:forge-ui-catalog-overlay-weight --> `Dialog` takes the top layer and the user's whole attention; spending that on a two-field form is what
makes an app feel heavy.

<!-- rule:forge-ui-catalog-tabs-vs-accordion --> `Tabs` shows one panel and hides its peers, which suits views the reader takes one at a time.
An `Accordion` keeps every section it opens, which suits sections the reader wants open together.

### 2d. Choosing an input control

<!-- rule:forge-ui-catalog-choice-count --> Two options fit one control that flips. Up to five fit on screen, where the reader compares them without
opening anything. Past five, the visible set costs more room than the comparison is worth.

<!-- rule:forge-ui-catalog-select-rows --> `rows` turns the popup into a listbox, which holds its room on the page whether or not the reader is
choosing. [`../README.md`][readme-tone] says how to set it.

<!-- rule:forge-ui-catalog-field-wrapper --> `FormField` derives the label, description and error wiring from one `name`, which satisfies
`forge-ui-accessible-name` without hand-wiring. It does not place the icon that `forge-ui-form-invalid-triple` asks of an invalid field, and
`forge-ui-not-color-alone` is met only once the author has. [`../README.md`][readme-wire] carries the worked wiring.

<!-- rule:forge-ui-catalog-bound-controls --> The two barrels publish the same names deliberately; the `ui/controls` variant adds `bind`. A `bind`
prop that nothing reads is an inert attribute, and a bound control with no `bind` does
not compile, so the barrel follows from whether a signal reads the value.

### 2e. Containers and bounded regions

<!-- rule:forge-ui-catalog-container-card --> A `Card` is an elevation, and an elevation with nothing to elevate is the shape that
`forge-ui-no-nested-card` refuses one level down.

<!-- rule:forge-ui-catalog-scroll-area --> A bounded list keeps the controls around it in place while it scrolls, which is worth a second scroll
region only where the layout around it is meant to hold still.

---

## 3. Wrong tool → right tool

| Reached for | Why it is the wrong tool | Reach for instead |
| --- | --- | --- |
| `Spinner` in a slot whose shape is known | the shape is known, so the layout is knowable | `Skeleton`, per `forge-ui-state-skeleton-shape` |
| `Dialog` for a small anchored form or an optional detail | nothing is blocked | `Popover` or `Collapsible`, per `forge-ui-catalog-overlay-weight` |
| `Alert` for the outcome of an action just completed | the condition is over | `Toast`, per `forge-ui-state-success-toast` |
| `Toast` for a condition that is still true | it waits on the user to act | `Alert`, per `forge-ui-catalog-alert-vs-toast` |
| `Badge` wired to click | <!-- rule:forge-ui-catalog-wrong-badge --> it is a label, with no hit target and no focus ring | `Button` |
| `Tooltip` carrying text written for the user to read | <!-- rule:forge-ui-catalog-wrong-tooltip --> a hint is not guaranteed reachable | `FormField.Description` |
| `Progress` for a value in a fixed range | <!-- rule:forge-ui-catalog-wrong-progress --> nothing is progressing | `Meter` |
| a raw `<input>`, `<select>`, `<textarea>` or `<button>` where the `ui/core` control exists | the Floor refuses it | Floor: `forge-ui-catalog-wrong-raw-input` |
| `ui/core` `Input` for a signal-bound control | the Floor refuses it | Floor: `forge-ui-catalog-wrong-unbound-input` |

Where the wrong tool would also breach the Floor — an unfocusable clickable `Badge` breaches `forge-ui-focus-ring` and `forge-ui-hit-target` — the
Floor decides.

[readme-tone]: ../README.md#choose-tone-appearance-and-size
[readme-wire]: ../README.md#wire-a-fields-label-description-and-error
