---
title: The Floor
description: "The design invariants. Nothing here is overridable by a brief, a preference, or the surrounding code."
---

# Floor

Walk **Verify** (§1) before you call the work done, and hold **Refuse** (§2) the whole time you generate.

## 1. Verify — the obligations

### 1a. The design read

<!-- rule:forge-ui-design-read --> One line, with no template: **who** the surface is for, **the one** primary action, and **what failure looks
like**. It decides the primary control's `tone` and `appearance`, and the `tone` of the failure path's `Alert` or `Toast`.

### 1b. Measure and contrast

- <!-- rule:forge-ui-measure-cap --> Use `max-w-prose`, or an explicit `max-w-*` where the container is not prose; a paragraph in an unbounded
  `Card.Content` is the common breach.
- <!-- rule:forge-ui-contrast-floor --> A pair that clears the floor on the light `--background` can fail on the dark value of the same token, so
  measure the pair you shipped in each mode.

### 1c. Status is never color alone

<!-- rule:forge-ui-not-color-alone --> Pair the token with an `Icon` and with text. A red `Alert` with no icon and no `Alert.Title` naming the
failure is a color-only status; on a field, the pairing is `forge-ui-form-invalid-triple` (§1j).

### 1d. Focus stays visible

<!-- rule:forge-ui-focus-ring --> Draw the ring with the `focus-ring` utility ([`09-interaction.md`](./reference/09-interaction.md)). `outline-none`
without a replacement ring removes an affordance.

### 1e. Every suppressed affordance is replaced

<!-- rule:forge-ui-affordance-replacement --> Each suppression utility deletes something the browser drew, so name what goes back in its place:

| Suppression | What goes back |
| --- | --- |
| `appearance-none` on a range | A track and a thumb, as `Slider` draws them |
| `appearance-none` on a `<select>` | An arrow, as `Select`'s `chevron-down` `Icon` with `pe-10` reserved |
| `appearance-none` on a checkbox or radio | A `border-input` box, a `checked:` fill and a `forced-colors` rule, as `CheckboxGroup` and `RadioGroup` draw |
| `list-none` | A `Separator` or a deliberate `gap-*`; on a `<summary>`, a `chevron-down` `Icon` |
| `p-0` | A size that clears `forge-ui-hit-target` |
| `border-0` | `border-input`, `border-border` or a `Separator` |

A restyled checkbox also loses the WCAG 1.4.11 exemption for an unmodified control, so its boundary is held to the contrast floor.

### 1f. Hit target and reduced motion

- <!-- rule:forge-ui-hit-target --> The target is the box a pointer activates — the element or its `<label>`, whichever is larger. A control does
  not shrink below it to make a layout fit. A link inside a sentence is the one exception, as WCAG 2.5.8 grants.
- <!-- rule:forge-ui-reduced-motion --> It covers `motion-safe:` and `motion-reduce:` classes and every declarative state transition: `starting:`,
  `open:`, `not-open:` and `transition-discrete`.

### 1g. The designed empty state

<!-- rule:forge-ui-empty-state --> An empty collection is a state, not an absence. `forge-ui-state-empty-composed` in
[`07-states.md`](./reference/07-states.md) §2 sets its composition.

### 1h. Accessible names and label association

<!-- rule:forge-ui-accessible-name --> Give the name through `Label`, `FormField.Label`, `Field`'s caption or visually hidden text. `Icon` is
`aria-hidden`, so an icon-only control has no name until you give one.

- Wrong: `<Button shape="icon"><AppIcon name="close" /></Button>`
- Right: `<Button shape="icon" aria-label="Dismiss"><AppIcon name="close" /></Button>`

<!-- rule:forge-ui-a11y-label-association --> A label that is neither `for` its control nor wrapped around it moves no focus on click, and the
control is announced with no name.

- Wrong: `<Label>Email</Label><Input name="email" />`
- Right: `<FormField.Label name="email">Email</FormField.Label><Input name="email" field={{ name: "email" }} />`

- <!-- rule:forge-ui-media-alt-required --> With no `alt`, a screen reader reads out the file name.
- <!-- rule:forge-ui-form-scope-consistent --> Each member derives its own id from the `scope` it is handed, so one member without it points at an
  id that nothing carries.

### 1i. Heading levels are never skipped

<!-- rule:forge-ui-heading-order --> Choosing a level for its type size produces the skip, so size with a class. `EmptyState.Title`, `Dialog.Title`
and `Drawer.Title` take a `level` prop that moves the tag and keeps the class.

### 1j. A field's error, at the field

- <!-- rule:forge-ui-form-error-inline --> `FormField.Error` carries the derived error id, and forge announces the first error of a failed
  submission.
- <!-- rule:forge-ui-form-invalid-triple --> The root's `invalid` and the control's `field` error are set in two places; a field with only the first
  looks invalid and announces nothing. [Wire a field's label, description and error](../core/README.md#wire-a-fields-label-description-and-error)
  shows both. The icon is yours to place.

### 1k. Current location and a drawer's way out

- <!-- rule:forge-ui-nav-current-in-page --> `Carousel.Dots` anchors to slides already on screen, so its dots take `location`. A dots row renders
  `role="group"`, not a landmark, unless you pass `landmark` because the row is the page's navigation.
- <!-- rule:forge-ui-nav-drawer-dismiss --> Each way out serves a different reader: the backdrop a pointer, Escape a keyboard, the toggle a page
  without JavaScript, and a link someone leaving.
- <!-- rule:forge-ui-nav-drawer-glyphs --> `Navbar` draws them through the `icon` binding you hand it, so the toggle shows which way the panel
  moves.

## 2. Refuse — the prohibitions

### 2a. Color tokens, never literals

<!-- rule:forge-ui-color-token-only --> Use the semantic tokens `theme-base.css` declares, each surface with its `*-foreground` partner. A status
surface takes a `--status-*` role, which fixes the hue without fixing the value.

A Tailwind palette utility survives only on the terms of `forge-ui-color-theme-no-raw-utility` in [`04-color.md`](./reference/04-color.md) §4a. A
status surface never takes one.

- Wrong: `class="bg-[#0f172a] text-[#e2e8f0]"`
- Wrong: `class="bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200"` — a status panel assembled by hand
- Right: `class="bg-card text-card-foreground"`
- Right: `class="bg-status-danger-subtle text-status-danger-subtle-foreground"`

### 2b. No inline style, and no restated base classes

- <!-- rule:forge-ui-no-inline-style --> Forge's SSR renderer drops a `style` attribute without an error, so the loss shows only on the rendered
  page.
- <!-- rule:forge-ui-class-no-restate --> `cn` lets the caller's last utility win, so the copied ones are dead weight that goes stale when the
  component's defaults move.

- Wrong: `<Button class="inline-flex h-control-md items-center rounded-field px-8 text-sm">`
- Right: `<Button class="px-8">`

### 2c. The spacing scale, and viewport units

- <!-- rule:forge-ui-spacing-scale-only --> `p-[8px]` is `p-2` spelled so that it stays put when the scale moves. A length no step states is
  `forge-ui-density-gap-scale`'s, and the distance between two values is `forge-ui-layout-step-distance`'s
  ([`02-layout.md`](./reference/02-layout.md#1-the-scale-is-the-vocabulary) §1).
- <!-- rule:forge-ui-no-h-screen --> Mobile browser chrome makes `100vh` taller than the visible viewport, so the layout's bottom sits under the URL
  bar.

### 2d. No nested card

<!-- rule:forge-ui-no-nested-card --> Two borders and two elevations encode nothing. Separate the inner regions with `Separator`, or make them
siblings of the outer `Card`.

### 2e. Each surface takes its paired foreground

- <!-- rule:forge-ui-foreground-pairing --> An opacity guess such as `text-white/70` is how a pair drops under `forge-ui-contrast-floor`. Pair
  within a tier: a `-strong` surface takes `-strong-foreground`. `Alert`, `Toast` and `Badge` hold the pair inside each `tone`.
- <!-- rule:forge-ui-color-semantic-destructive-pair --> `--destructive` is held across modes so that its own foreground clears it in both, and a
  held dark red is unreadable as text on a dark page. A destructive border takes `border-destructive`.

### 2f. A text-color budget and one radius

- <!-- rule:forge-ui-text-color-budget --> `text-foreground` carries the primary line and `text-muted-foreground` the rest; a third color asserts a
  hierarchy that weight, size or spacing should carry.
- <!-- rule:forge-ui-one-radius --> `--radius-field`, `--radius-box` and `--radius-sm` through `--radius-xl` derive from `--radius`, and
  `--radius-selector` is the fixed pill. A per-component override is a second radius, and it shows as square corners beside round ones.

### 2g. Icons from the sprite

<!-- rule:forge-ui-real-icons --> Use `Icon` or a `createIcon` binding from `@y-core/forge/ui/core`, never an emoji or an inline `<svg>`. An app
sprite extends forge's glyphs through the same factory, bound once as [Bind the icon sprite once](../core/README.md#bind-the-icon-sprite-once)
shows; §1h's `AppIcon` is such a binding.

### 2h. Never invent data

<!-- rule:forge-ui-no-fabricated-data --> Render the real value, or the empty state `forge-ui-empty-state` requires. A wireframe slot names the
value it awaits — `[Metric]`, `[Customer quote]` — and holds no sample; "John Doe" labeled as a placeholder is still an invented identity.

### 2i. Forge's control, never the raw element

- <!-- rule:forge-ui-catalog-wrong-raw-input --> The raw element gives up the label, the id, the error and the focus ring; the shipped lint base
  reports it as `forge/catalog-wrong-raw-input`.
- <!-- rule:forge-ui-catalog-wrong-unbound-input --> Bound to the `ui/core` control, the signal has nothing to attach to.
- <!-- rule:forge-ui-form-otp-one-field --> One field is what makes paste, autofill and the mobile keyboard work, and what a no-script render
  submits; `OtpInput` paints the cells.

### 2j. A control chosen for what it claims

- <!-- rule:forge-ui-form-toggle-by-submission --> A `Switch` is announced as a switch and a `Toggle` as a checkbox; both submit, so the wrong one
  misdescribes the value rather than losing it.
- <!-- rule:forge-ui-state-progress-determinate --> An indeterminate progress bar is a spinner that lies about measurability.

### 2k. Filter chips stay in their group

- <!-- rule:forge-ui-interaction-filter-collapses --> Clipped chips stay in the radio group, so arrow keys work as APG describes and a reader on the
  checked chip hears one of N. The role is on `Filter.Group`, never on the root, because a `radiogroup` may own no reset.
- <!-- rule:forge-ui-interaction-filter-reset-reachable --> A radio group cannot return to no choice from the keyboard, so the reset is the keyboard
  reader's only way back.
- <!-- rule:forge-ui-interaction-filter-group-required --> Chips in the root are loose radios named by nothing, and the type cannot catch it;
  `forge/interaction-filter-group-required` in the shipped lint base does.

### 2l. Theme values are read, never restated

<!-- rule:forge-ui-nav-theme-constants --> A hand-written `"dark"` in an app's `@custom-variant` is a second writer of `DARK_CLASS` that forge's
gate cannot see.

### 2m. Boxes, centering and clipping, in the platform's spelling

- <!-- rule:forge-ui-platform-aspect-ratio --> A percentage padding resolves against the **inline** size, so check that the ratio you declare is the
  box you had.
- <!-- rule:forge-ui-platform-centering --> A child positioned against another containing block — the top layer, a transformed ancestor — changes
  box when the centering moves to the container, so check that case first.
- <!-- rule:forge-ui-platform-scrollbar --> The standard pair colors and thins the bar but cannot reshape it, so drop a design that redrew the
  thumb; `ScrollArea.Viewport` is the reference.
- <!-- rule:forge-ui-platform-line-clamp --> The prefixed pair forces `display: -webkit-box`, so the rewrite brings the layout's own box back; check
  the surrounding layout.

### 2n. Color, density and stacking, in the platform's spelling

- <!-- rule:forge-ui-platform-light-dark --> `light-dark()` reads `color-scheme`, not the media query, so it resolves only under a declared scheme;
  `theme-base.css` declares one.
- <!-- rule:forge-ui-platform-image-set --> If the two sources differ in crop rather than density, the query carries art direction that
  `image-set()` cannot express, so keep it.
- <!-- rule:forge-ui-platform-isolation --> A negative `z-index` paints behind the parent's background, not behind a sibling. Check for a layer that
  meant to paint behind an ancestor, which isolation brings forward.

### 2o. Inline spacing uses logical properties

<!-- rule:forge-ui-platform-logical-spacing --> `mountRovingFocus` already mirrors under RTL, so a physical margin is the one thing that does not.
The block axis is out of scope. These positions stay physical, with a comment at the line: an `anchor()` inset, and a rule already mirrored by
`:dir()`.

### 2p. Marketing dials only by a written brief

<!-- rule:forge-ui-marketing-brief-required --> Inference moves every dial of [`12-density.md`](./reference/12-density.md) on a page whose reader
came to finish a task.
