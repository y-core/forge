---
title: Preflight Checklist
description: "The pass to run against your own output before reporting work done — every item a number or a yes/no with the evidence beside it."
---

# Preflight

Run this pass against your own UI output before you report the work as done. It is written for the agent or developer who built the surface.

Every item here produces a **number or a yes/no with the evidence beside it**. The author of a surface answers a checklist of judgments ("is the
hierarchy clear?") in their own favor; a checklist of counts leaves no room for that.

Every item names the rule it enforces. Report a finding as that id, in the line shape that `forge-ui-review-report-line` fixes.

Where a command is given, run the command. Scope it to the files you changed.

---

## 0. Quick Reference

- §1 Block 1 — floor: non-negotiable items, each a count or a grep with an expected result
- §1a Design read, measure and contrast: the three-part read, capped copy, and every pair's measured ratio
- §1b Status, focus, hit target and motion: color-only status, the replacement ring, the 28px Floor, and gated motion
- §1c Empty states, names and heading order: one empty state per collection, a name per control, no skipped level
- §1d Tokens, inline style, scale and viewport units: the greps for literals, `style=`, arbitrary lengths a step states, and `h-screen`
- §1e Cards, foreground pairing, color budget and radius: nesting, partners, two text colors, one radius family
- §1f Icons, invented data, affordances and class restatement: sprite glyphs, sourced values, replaced suppressions, the difference only
- §2 Block 2 — defaults: rebuttable items; where you depart, name the brief line beside the count
- §2a Hierarchy and component choice: one primary, severity claims, and the overlay, badge and card tests
- §2b Layout, spacing and density: spacing steps and their ratio, measure, separators, bounded regions, the stated dials
- §2c Type scale and weight counts: steps, weights, the body-size floor, viewport-scaled display steps, tracking, label classes
- §2d Color literals and status tokens: raw palette utilities, the muted pair, an authored scale's audit, opacity tints
- §2e Media plates and alt text: caption plates, `alt`, controlled crops, glyph sizes
- §2f Shadows and elevation steps: stacked shadows, and one elevation step at a time
- §2g Form field wrappers and ids: the field wrapper, id helpers, the invalid triple, one barrel per name
- §2h States and swaps: every data state, one indicator, retry, reserved and focus-safe swap targets
- §2i Interaction and announcement: one live region, ARIA beside `data-*`, `focus-visible`, one moment, transform and opacity
- §2j Greps for the generated look: gradient text, glass, three-card rows, eyebrows
- §2k Platform spellings one grep counts: the platform rules checked on every surface
- §3 Report the counts, not compliance: the output is the counts, and what an unanswerable item counts as

---

## 1. Block 1 — floor

No brief overrides an item in this block, and a failure here outranks every item in Block 2.

### 1a. Design read, measure and contrast

1. **Name** the Design Read you emitted: who the surface is for, the one primary action, what failure looks like. Expect three answers, written
   before the markup. `forge-ui-design-read`
2. **Count** blocks of body copy with no `max-w-prose` or explicit `max-w-*` ancestor. Expect 0. `forge-ui-measure-cap`
3. **Name** every foreground/background token pair on the surface and its measured ratio in each mode. Expect ≥ 4.5:1 for body text and ≥ 3:1 for
   large text and UI boundaries, in both. `forge-ui-contrast-floor`

### 1b. Status, focus, hit target and motion

4. **Count** status indications carried by color with no icon and no word beside them. Expect 0. `forge-ui-not-color-alone`
5. **Grep** `rg 'outline-none'` and, for each hit, name the replacement ring on the same element. Expect every hit paired with `focus-ring`, or
   with `focus-ring-outset` on a control whose box is its content. `forge-ui-focus-ring`
6. **Count** interactive elements whose box is under 28px on either axis. Expect 0. `forge-ui-hit-target`
7. **Count** authored motion utilities, then count those whose variant chain carries `motion-safe:` or `motion-reduce:` — a scale or slide behind
   `motion-safe:`, and reduced motion given the settled state or an opacity fade such as `motion-reduce:transition-opacity`. Expect the two numbers
   equal: `rg -oI '[\w:-]*(?:transition|animate-)[\w\[\],.-]*' | rg -v -- '-none$' | wc -l` against the same pipeline ending
   `| rg -c 'motion-(?:safe|reduce):'`. `forge-ui-reduced-motion`

### 1c. Empty states, names and heading order

8. **Count** collection surfaces, then count designed empty states. Expect equal. `forge-ui-empty-state`
9. **Count** controls with no visible text, then count those carrying an `aria-label` or an `sr-only` span. Expect equal. `forge-ui-accessible-name`
10. **List** heading levels in document order: `rg -o '<h[1-6]|level=\{[1-6]\}'`. Expect no gap between consecutive entries. The second alternative
    is not optional — a heading rendered through `EmptyState.Title level={1}` has no `<h1>` in the source to grep for. `forge-ui-heading-order`

### 1d. Tokens, inline style, scale and viewport units

11. **Grep** `rg 'bg-\[#|text-\[#|border-\[#|rgb\(|hsl\(|oklch\('`. Expect 0 hits. `forge-ui-color-token-only`
12. **Grep** `rg 'style='`. Expect 0 hits. `forge-ui-no-inline-style`
13. **Grep** `rg -o '\b([pm][xytblrse]?|gap|space|inset|top|right|bottom|left|size|basis|[wh]|translate)(-[xy])?-\[-?[0-9.]+(px|rem)\]'` for
    arbitrary lengths on spacing utilities and, for each hit, divide the length by the `0.25rem` (4px) unit. Expect 0 hits whose quotient is a
    step of the scale — `p-[8px]` is `p-2`; a length no step states is not this item's. `forge-ui-spacing-scale-only`
14. **Grep** `rg -P '(?<![\w-])(?:min-)?h-screen\b'`. Expect 0 hits; `h-dvh` or `min-h-dvh` is the replacement. `forge-ui-no-h-screen`

### 1e. Cards, foreground pairing, color budget and radius

15. **Count** `Card` elements that have a `Card` ancestor. Expect 0. `forge-ui-no-nested-card`
16. **Count** background token utilities, then count paired foregrounds on the same element or its parent. Expect equal, and expect
    `rg 'text-white/|text-black/'` to return 0 hits. `forge-ui-foreground-pairing`
17. **Count** distinct text color utilities per surface. Expect at most 2. `forge-ui-text-color-budget`
18. **List** every corner-radius utility used: `rg -o 'rounded[a-z-]*'`. Expect every one to be a role step — `rounded-field`, `rounded-box`,
    `rounded-selector` — or a step computed from `--radius`, and no arbitrary value. `forge-ui-one-radius`

### 1f. Icons, invented data, affordances and class restatement

19. **Grep** `rg '<svg'` and scan the same files for emoji characters. Expect 0 of each; glyphs come from `Icon` or a `createIcon` binding.
    `forge-ui-real-icons`
20. **Name** the source of every number, person, company and quote on the surface. Expect a real supplied value for each, and 0 unsourced.
    `forge-ui-no-fabricated-data`
21. **Grep** `rg 'appearance-none|list-none|\bp-0\b|\bborder-0\b'` and, for each hit, name the replacement drawn in its place — a track and thumb,
    an arrow, a `Separator` or a deliberate gap, a size clearing the 28px Floor, or a `border-*` token. Expect every hit paired with a named
    replacement, and 0 bare. `forge-ui-affordance-replacement`
22. **Count** utilities in a `class` prop on a forge component that the component's own classes already set. Expect 0; pass only the difference.
    `forge-ui-class-no-restate`

---

## 2. Block 2 — defaults

Only a written brief rebuts an item in this block. Where you depart, name the brief line beside the count.

### 2a. Hierarchy and component choice

23. **Count** primary buttons per surface — `primary` is `Button`'s default `tone`, so count both the buttons carrying `tone='primary'` and those
    carrying no `tone` at all: `rg -o "<Button[^>]*" | rg -v "tone=\{?[\"'](neutral|secondary|destructive|info|success|warning)[\"']" | wc -l`.
    Expect exactly 1. `forge-ui-hierarchy-one-primary`
24. **Count** `primary` buttons inside each `<form>`. Expect exactly 1, and expect it to be the submit. `forge-ui-form-one-primary`
25. **Count** `Alert`s and `Toast`s whose `tone` is not `neutral`, and name the specific failure, risk or completed action each claims. Expect a
    named claim per tone. `forge-ui-hierarchy-severity-default-first`
26. **Count** icon-only buttons whose `shape` is not `icon`, `square` or `circle`. Expect 0. `forge-ui-hierarchy-icon-button-size`
27. **Count** `Dialog`s and, for each, name what cannot proceed behind it. Expect 0 without an answer. `forge-ui-catalog-overlay-weight`
28. **Count** `Badge`s wired to a click handler or wrapped in a link. Expect 0. `forge-ui-catalog-wrong-badge`
29. **Count** `Card`s with no title, no description and no action. Expect 0. `forge-ui-catalog-container-card`

### 2b. Layout, spacing and density

30. **List** the distinct spacing steps used: `rg -o '\b(gap(-[xy])?|p[xytblrse]?)-[0-9.]+' | sort -u`. Expect at most four, none within 25% of
    another. `forge-ui-layout-step-distance`
31. **Divide** the gap between groups by the gap within a group. Expect a ratio of at least 2. `forge-ui-layout-group-gap-ratio`
32. **Count** content columns with no `max-w-*` ceiling and `mx-auto`. Expect 0. `forge-ui-layout-measure-container`
33. **Grep** `rg 'border-b'` on list rows. Expect 0; a `Separator` between rows is the form. `forge-ui-layout-separator-over-border`
34. **Name** the density, variance and motion numbers you built at, and the signal in the brief you read them from. Expect one line, stated beside
    the Design Read. `forge-ui-density-infer-from-signal`
35. **Count** regions driven by unbounded data that are not the page's main column and not wrapped in `ScrollArea`. Expect 0.
    `forge-ui-layout-scroll-area-bound`
36. **Count** columns of numbers, then count those carrying `tabular-nums`. Expect equal. `forge-ui-density-tabular-numerals`
37. **Count** `Card`s rendered once per list row. Expect 0; rows separate with `Separator` inside one `Card.Content`.
    `forge-ui-density-separator-over-card`

### 2c. Type scale and weight counts

38. **List** the type steps on the surface: `rg -o 'text-(xs|sm|base|lg|xl|[0-9]xl)' | sort -u`. Expect three or four, and expect 0 adjacent-step
    pairs. `forge-ui-type-scale-jump`
39. **List** the font weights you set on text: `rg -o 'font-(normal|medium|semibold|bold)' | sort -u`. Expect none but `font-normal` and
    `font-semibold`; the `font-medium` that forge's primitives set on the control layer is not yours to count. `forge-ui-type-two-weights`
40. **Count** paragraphs set at `text-xs`. Expect 0. `forge-ui-type-min-body-size`
41. **List** every step above `text-3xl` with whatever precedes it: `rg -o '[a-z:]*text-[4-9]xl'`. Expect each hit to carry a breakpoint variant,
    and 0 bare — less any surface whose minimum width you can name. `forge-ui-type-scale-viewport-ratio`
42. **Grep** `rg 'tracking-'` on body copy. Expect 0 hits outside all-caps labels. `forge-ui-type-tracking-body`
43. **Count** label-shaped elements that are not `Label`, not `FormField.Label`, and do not apply `fieldLabelClasses` through `cn`. Expect 0.
    `forge-ui-type-label-class`

### 2d. Color literals and status tokens

44. **Grep** `rg 'bg-(gray|slate|zinc|stone|neutral|red|blue|emerald|yellow|amber)-[0-9]'` in application markup. Expect 0 hits on a status
    surface, `dark:` pair or not: the answer there is a `--status-*` token — `bg-status-danger-subtle`, `bg-status-success-strong` — or the
    `Alert`, `Toast` or `Badge` tone that already carries one. Expect every other hit to be a hue no forge token covers, paired with its `dark:`
    counterpart; a bare one survives the theme switch, which is the failure. `forge-ui-color-theme-no-raw-utility`
45. **Name** the measured ratio of `--muted-foreground` on `--muted`, for every theme the app ships, in both modes. Expect every ratio recorded, not
    assumed. `forge-ui-color-theme-muted-pair`
46. **If you authored a `--gray-*` scale**, name its measured pairs — `--foreground` on `--background`, `--muted-foreground` on `--muted`, `--card`
    against the page, `--input` and `--ring` against the surface behind them — in both modes. Expect every one recorded, and expect 0 repaired by
    lowering the ramp's chroma. `forge-ui-color-ramp-author-audit-pairs`
47. **Count** opacity modifiers applied to a color utility to fake an intermediate shade. Expect 0; move one stop along the ramp instead.
    `forge-ui-color-scale-no-adhoc-tint`

### 2e. Media plates and alt text

48. **Count** text elements rendered over a photograph, then count those set on an opaque `bg-background` plate with no `/NN` alpha. Expect
    equal — `forge-ui-contrast-floor` can be measured only once the ratio is token against token. `forge-ui-media-text-scrim`
49. **Grep** `rg '<img'` and, for each hit, name its `alt`. Expect 0 without one, and expect every empty `alt` paired with the surrounding text that
    carries the same meaning. `forge-ui-media-alt-required`
50. **Count** images whose proportions the surface does not control — uploads, avatars, third-party thumbnails — then count those inside an
    `aspect-*` container with `object-cover` and `overflow-hidden`. Expect equal. `forge-ui-media-fixed-crop`
51. **Name** the size class on every sprite glyph you rendered. Expect `size-4` or `size-5` on each, with any larger box carried by an enclosure
    around the glyph rather than by the glyph itself. `forge-ui-media-icon-intended-size`

### 2f. Shadows and elevation steps

52. **Grep** `rg 'shadow-(sm|md|lg)'` and, for each hit, name the component it sits on. Expect 0 on a component that already renders a shadow.
    `forge-ui-depth-no-shadow-stack`
53. **Count** elevation changes along the deepest containment path. Expect at most 1 per step. `forge-ui-depth-one-step`

### 2g. Form field wrappers and ids

54. **Count** submitted controls that can be rejected, then count those wrapped in `FormField` with a `FormField.Label` and a `FormField.Error`.
    Expect equal. `forge-ui-catalog-field-wrapper`
55. **Grep** `rg 'id="field|for="'` for hand-written field ids. Expect 0; ids come from `deriveFieldId`, `deriveFieldDescriptionId` and
    `deriveFieldErrorId`. `forge-ui-form-id-helpers`
56. **Count** fields that can be invalid, then count those carrying `data-invalid`, `aria-invalid` and an `Icon` together. Expect equal.
    `forge-ui-form-invalid-triple`
57. **Count** control names imported from both `@y-core/forge/ui/core` and `@y-core/forge/ui/controls` in one module, aliased or not. Expect 0;
    the shipped lint base reports each as `forge/control-one-barrel`. `forge-ui-catalog-bound-controls`

### 2h. States and swaps

58. **Count** the states you designed for the surface: empty, loading, error, success. Expect 4, or a named reason a state cannot occur.
    `forge-ui-state-four`
59. **Count** loading indicators per loading region. Expect exactly 1. `forge-ui-state-one-indicator`
60. **Count** `Spinner`s standing in a region whose result shape is already known. Expect 0. `forge-ui-state-skeleton-shape`
61. **Count** error states with no retry control beside the message. Expect 0, less any error that retrying cannot fix. `forge-ui-state-error-retry`
62. **Count** htmx swap targets with no placeholder in the initial page render. Expect 0. `forge-ui-htmx-reserve-space`
63. **Count** swap targets that contain the control which triggered the request. Expect 0 — that swap drops focus to `<body>`.
    `forge-ui-htmx-restore-focus`

### 2i. Interaction and announcement

64. **Count** live regions on the page. Expect only the `<Announcer />`'s. `forge-ui-a11y-one-live-region`
65. **Count** `data-*` state attributes you emit, then count their ARIA counterparts. Expect equal. `forge-ui-a11y-aria-beside-data`
66. **Grep** `rg 'focus:' | rg -v 'focus-visible:|focus-within:'`. Expect 0 hits. `forge-ui-interaction-focus-visible`
67. **Count** motion moments per interaction. Expect 1. `forge-ui-interaction-one-moment`
68. **Count** animated properties that are not `transform` or `opacity`. Expect 0, less a disclosure whose height change is the point.
    `forge-ui-interaction-no-motion-on-layout`

### 2j. Greps for the generated look

69. **Grep** `rg 'bg-clip-text'`. Expect 0 hits. `forge-ui-tell-gradient-text`
70. **Grep** `rg 'backdrop-blur'`. Expect 0 hits on a surface in the page flow. `forge-ui-tell-glass-surface`
71. **Count** rows of exactly three equal cards, then count the items in the data behind them. Expect the two to match.
    `forge-ui-tell-three-card-row`
72. **Count** headings carrying an eyebrow line above them. Expect 0, or 1 that names a category the heading cannot. `forge-ui-tell-eyebrow-kicker`

### 2k. Platform spellings one grep counts

This section holds the platform rules that an agent writes from muscle memory and that one grep answers with a number. The rest of
[`reference/16-platform.md`][platform] is read when the task reaches it; these are checked on every surface. **Items 73–77 are Floor, in
`floor.md`, and no brief rebuts them**; 78 and 79 are Defaults like the rest of this block.

73. **Grep** `rg -o '\b(ml|mr|pl|pr)-[0-9.]+|border-[lr]\b|rounded-[lr]\b|text-(left|right)\b'`. Expect 0 hits; the logical spelling is `ms-`/`me-`,
    `ps-`/`pe-`, `border-s`/`border-e`, `rounded-s`/`rounded-e`, `text-start`/`text-end`. `forge-ui-platform-logical-spacing`
74. **Grep** `rg 'padding-bottom:\s*[0-9.]+%'`. Expect 0 hits; an `aspect-*` utility is the box. `forge-ui-platform-aspect-ratio`
75. **Grep** `rg -- '-translate-x-1/2|translate\(-50%'` and, for each hit, name the container that could have carried the centering instead. Expect
    0 bare. `forge-ui-platform-centering`
76. **Grep** `rg '::-webkit-scrollbar'`. Expect 0 hits; `ScrollArea.Viewport`'s `scrollbar-width` and `scrollbar-color` pair is the form.
    `forge-ui-platform-scrollbar`
77. **Count** selectors declared a second time under `prefers-color-scheme`: `rg -c 'prefers-color-scheme'`. Expect 0; one `light-dark()` value
    holds both modes. `forge-ui-platform-light-dark`
78. **Grep** `rg 'role="(alert)?dialog"|aria-modal'` and, for each hit, name the element it sits on. Expect every hit on a `<dialog>` or a `popover`
    element, and 0 `aria-modal` off a `<dialog>`. `forge-ui-platform-native-dialog`
79. **Count** headings at `text-2xl` or larger, then count those carrying `text-balance`. Expect equal, less any heading that cannot wrap.
    `forge-ui-platform-text-balance`

---

## 3. Report the counts, not compliance

**The output of this pass is the counts, not a claim of compliance.** Report the number each item produced, beside the item's rule id. A report that
says the surface passes, without the numbers that say so, has not run the audit.

**An item you cannot answer with a number is a failed item, not a passed one**: "looks fine", "not applicable" and silence are all failures, because
the first two are the judgments the checklist replaces and an unrun item reads like a clean one. Where an item cannot apply, name it and
say what makes it inapplicable.

A Block 1 failure blocks the work. Repair a Block 2 failure, or report it with the brief line that overrode it.
`forge-ui-review-unattributed-finding` allows no third disposition.

[platform]: ./reference/16-platform.md
