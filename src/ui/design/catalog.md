---
title: Component Catalog
description: "Which component to reach for, for which job — every rule a rebuttable default, with floor ids cited rather than restated."
---

# Component catalog

Each row is a rebuttable Default, and its component comes from `@y-core/forge/ui/core` unless the row names another subpath; `ui` publishes no bare
barrel.

## 1. Which component each job takes

### 1a. Actions, status and notification

| The job | Reach for |
| --- | --- |
| Trigger the one action this surface exists for | `Button` (its default `tone="primary"`) |
| Offer a supporting action beside it | `Button` `tone="neutral" appearance="outline"` |
| Offer a low-stakes or repeated action (row action, dismiss) | `Button` `tone="neutral" appearance="ghost"` |
| Let the reader copy a value shown on the page, such as a setup key | `CopyButton` (needs `<Announcer />`) |
| Let the reader save a value shown on the page as a file, such as recovery codes | `DownloadButton` (needs `<Announcer />`) |
| Let the reader print the page, such as a list of recovery codes | `PrintButton` |
| Confirm a destructive action | `Dialog` + `Alert` `tone="destructive"` |
| Label a record's status or category | `Badge` |
| State a condition that persists on the page | `Alert` |
| Surface a background result the user did not wait for | `Toast` inside `Toast.Container` |
| Carry a result across a redirect | `Flash` / `FlashContainer` / `createFlash`, from `@y-core/forge/ui/server` |
| Swap a notification into a live page out-of-band | `FlashOob`, from `@y-core/forge/ui/server` |
| Tell a screen reader something without showing it | `Announcer` once in the layout, then `announce()` from `ui/client` |
| Show a record's liveness as a colored dot | `Status` (needs a `label`) |
| Hang a count or a dot off the corner of a control | `Indicator` (`.Item` takes `placement`) |

### 1b. Overlays and disclosure

| The job | Reach for |
| --- | --- |
| Interrupt for a decision that blocks the task | `Dialog` |
| Show secondary controls anchored to a trigger | `Popover` |
| Offer a list of commands from a trigger | `Menu` |
| Name an icon-only control on hover | `Tooltip` (`.Trigger` `kind='label'`) |
| Show one of several peer views in one region | `Tabs` |
| Let several independent sections expand | `Accordion` |
| Hide one optional block behind a disclosure | `Collapsible` |
| Open a panel from an edge, blocking the page behind it | `Drawer` (`side`) |

### 1c. Containers and separation

| The job | Reach for |
| --- | --- |
| Group content that has its own title and action | `Card` |
| Divide regions inside one container | `Separator` |
| Bound a long list to a fixed height | `ScrollArea` |
| Group adjacent controls into one shape | `Join` |
| Layer cards in one cell so the pile reads as one thing | `Stack` |
| Let the platform scroll a snapping strip of media | `Carousel` (`.Item`, `.Dots`) |

### 1d. Waiting, progress and identity

| The job | Reach for |
| --- | --- |
| Show a value that is loading | `Skeleton` |
| Show an action in flight with no known shape | `Spinner` (needs an `icon`) |
| Show how far a task has run | `Progress` |
| Show a measurement within a known range | `Meter` |
| Represent a person or account | `Avatar` (`.Fallback`) |
| Hand a URI to a phone camera, such as an authenticator setup | `QrCode` |
| Draw a sprite glyph | `Icon` / `createIcon` / `ForgeIcon<Name>` |

### 1e. Forms and input

| The job | Reach for |
| --- | --- |
| Submit data to a route | `Form` |
| Wire a validated field's label, error, and `aria-*` | `FormField` |
| Lay out a settings row that is not validated | `Field` |
| Name a standalone control | `Label` |
| Take one line of text | `Input` |
| Take several lines of text | `Textarea` |
| Pick one of many options (§2d sets the count) | `Select` (needs an `icon`) |
| Show several options at once without a popup | `Select` with `rows` |
| Pick one of a few options, all worth showing (§2d sets the count) | `RadioGroup` or `ToggleGroup` `type="single"` |
| Pick any number from a visible set | `CheckboxGroup` or `ToggleGroup` `type="multiple"` |
| Flip a single setting that applies immediately | `Switch` |
| Toggle one mode in a toolbar | `Toggle` |
| Pick an approximate value on a continuum | `Slider` |
| Take an exact number with bounds and steps | `NumberField` |
| Take a one-time code from an email or authenticator app | `OtpInput` |
| Take a file from the user | `FileInput` |
| Challenge a submission that reaches a real cost | `Turnstile` |

### 1f. Data display and navigation

| The job | Reach for |
| --- | --- |
| Show rows of a record set with columns that align | `Table` |
| Say what to do when a list or table is empty | `EmptyState` |
| Lead with a single headline number | `Stat` |
| Show how far through a known sequence of steps the user is | `Steps` (`.Step` takes `state`) |
| Show a dated record of events that already happened | `Timeline` (`.Item` takes `state`) |
| Send the reader somewhere else | `Link` |
| Show where this page sits in the hierarchy | `Breadcrumbs` |
| Move through a long list one page at a time | `Pagination` |
| Narrow a list to one facet, with no script | `Filter` |
| Name a keyboard shortcut in prose | `Kbd` |

### 1g. The application shell

| The job | Reach for |
| --- | --- |
| Give the app its top-level navigation | `Navbar`, from `@y-core/forge/ui/chrome` |
| Give a phone-width app its primary destinations | `Dock`, from `@y-core/forge/ui/chrome` |
| Group actions that act on the current view | `Toolbar`, from `@y-core/forge/ui/chrome` |
| Let the user choose light, dark, or system | `ThemeToggle`, from `@y-core/forge/ui/chrome` |
| Bind a control to a client signal | The control's bound twin, from `@y-core/forge/ui/controls`, which `src/ui/controls/mod.ts` lists |

`Toolbar` also exists in `@y-core/forge/ui/core` as the generic roving-focus row. The chrome one is the application shell's; reach for the core one
when you are building a control strip inside a surface rather than around it.

## 2. Choosing between near neighbors

### 2a. Actions and confirmation

<!-- rule:forge-ui-catalog-destructive-confirm --> A confirmation on an undoable action trains the user to dismiss confirmations, so the one that
guards a real loss is dismissed with the rest.

### 2b. Waiting and notification

<!-- rule:forge-ui-catalog-alert-vs-toast --> A `Toast` can leave before it is read, so only a result that is safe to miss belongs in one
(`forge-ui-state-success-toast`).

### 2c. Overlays and disclosure

- <!-- rule:forge-ui-catalog-overlay-weight --> `Dialog` takes the top layer and the user's whole attention, and spending that on a two-field form
  is what makes an app feel heavy.
- <!-- rule:forge-ui-catalog-tabs-vs-accordion --> `Tabs` hides a panel's peers, which suits views taken one at a time, and an `Accordion` keeps
  every section it opens.

### 2d. Choosing an input control

- <!-- rule:forge-ui-catalog-choice-count --> Up to five options fit on screen for a comparison without opening anything, and past five the visible
  set costs more room than the comparison is worth.
- <!-- rule:forge-ui-catalog-select-rows --> `rows` turns the popup into a listbox that holds its room whether or not the reader is choosing;
  [Choose tone, appearance and size](../core/README.md#choose-tone-appearance-and-size) sets it.
- <!-- rule:forge-ui-catalog-field-wrapper --> `FormField` derives the label, description and error wiring from one `name`. It does not place the
  icon `forge-ui-form-invalid-triple` asks for.
- <!-- rule:forge-ui-catalog-bound-controls --> The two barrels publish the same names, and a `bind` that nothing reads is inert, so whether a
  signal reads the value picks the barrel.

### 2e. Containers and bounded regions

- <!-- rule:forge-ui-catalog-container-card --> A `Card` is an elevation, and an elevation with nothing to elevate is the shape
  `forge-ui-no-nested-card` refuses one level down.
- <!-- rule:forge-ui-catalog-scroll-area --> A second scroll region is worth it only where the layout around the list is meant to hold still.

## 3. Wrong tool → right tool

| Reached for | Why it is the wrong tool | Reach for instead |
| --- | --- | --- |
| `Spinner` in a slot whose shape is known | the layout is knowable | `Skeleton`, per `forge-ui-state-skeleton-shape` |
| `Dialog` for a small anchored form or an optional detail | nothing is blocked | `Popover` or `Collapsible`, per `forge-ui-catalog-overlay-weight` |
| `Alert` for the outcome of an action just completed | the condition is over | `Toast`, per `forge-ui-state-success-toast` |
| `Toast` for a condition that is still true | it waits on the user to act | `Alert`, per `forge-ui-catalog-alert-vs-toast` |
| `Badge` wired to click | <!-- rule:forge-ui-catalog-wrong-badge --> it is a label, with no hit target and no focus ring | `Button` |
| `Tooltip` carrying text written for the user to read | <!-- rule:forge-ui-catalog-wrong-tooltip --> a hint is not guaranteed reachable | `FormField.Description` |
| `Progress` for a value in a fixed range | <!-- rule:forge-ui-catalog-wrong-progress --> nothing is progressing | `Meter` |
| a raw `<input>`, `<select>`, `<textarea>` or `<button>` where the `ui/core` control exists | Floor | `forge-ui-catalog-wrong-raw-input` |
| `ui/core` `Input` for a signal-bound control | Floor | `forge-ui-catalog-wrong-unbound-input` |
