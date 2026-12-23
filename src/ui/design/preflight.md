---
title: Preflight Checklist
description: "The pass to run against your own output before reporting work done — every item a number or a yes/no with the evidence beside it."
---

# Preflight

Run this pass over the files you changed before you report a UI surface done, and report each result beside its rule id (§3).

## 1. Block 1 — floor

1. **Name** the Design Read: audience, primary action, failure. Expect three answers, written before the markup. `forge-ui-design-read`
2. **Count** blocks of body copy with no `max-w-prose` or `max-w-*` ancestor. Expect 0. `forge-ui-measure-cap`
3. **Name** each foreground and background pair and its measured ratio in each mode. Expect the floor's ratios in both. `forge-ui-contrast-floor`
4. **Count** statuses shown by color with no icon and no word. Expect 0. `forge-ui-not-color-alone`
5. **Grep** `rg 'outline-none'`. Expect each hit paired with `focus-ring`, or `focus-ring-outset` where the box is its content.
   `forge-ui-focus-ring`
6. **Count** interactive boxes below the `forge-ui-hit-target` floor on either axis. Expect 0. `forge-ui-hit-target`
7. **Count** motion utilities, `rg -oI '[\w:-]*(?:transition|animate-)[\w\[\],.-]*' | rg -v -- '-none$' | wc -l`, then the same pipeline ending
   `| rg -c 'motion-(?:safe|reduce):'`. Expect the two equal. `forge-ui-reduced-motion`
8. **Count** collection surfaces and designed empty states. Expect equal. `forge-ui-empty-state`
9. **Count** controls with no visible text, and those with an `aria-label` or `sr-only` span. Expect equal. `forge-ui-accessible-name`
10. **List** heading levels in order with `rg -o '<h[1-6]|level=\{[1-6]\}'`; the second form catches a compound's `level`. Expect no gap.
    `forge-ui-heading-order`
11. **Grep** `rg 'bg-\[#|text-\[#|border-\[#|rgb\(|hsl\(|oklch\('`. Expect 0. `forge-ui-color-token-only`
12. **Grep** `rg 'style='`. Expect 0. `forge-ui-no-inline-style`
13. **Grep** `rg -o '\b([pm][xytblrse]?|gap|space|inset|top|right|bottom|left|size|basis|[wh]|translate)(-[xy])?-\[-?[0-9.]+(px|rem)\]'` and divide
    each length by `0.25rem`. Expect 0 hits whose quotient is a scale step. `forge-ui-spacing-scale-only`
14. **Grep** `rg -P '(?<![\w-])(?:min-)?h-(?:screen\b|\[100[ls]?vh\])'`. Expect 0. `forge-ui-no-h-screen`
15. **Count** `Card`s with a `Card` ancestor. Expect 0. `forge-ui-no-nested-card`
16. **Count** background tokens and their paired foregrounds; grep `rg 'text-white/|text-black/'`. Expect equal, and 0 hits.
    `forge-ui-foreground-pairing`
17. **Count** distinct text colors per surface. Expect no more than `forge-ui-text-color-budget` allows. `forge-ui-text-color-budget`
18. **List** `rg -o 'rounded[a-z-]*'`. Expect only role steps or steps derived from `--radius`, and no arbitrary value. `forge-ui-one-radius`
19. **Grep** `rg '<svg'`, and scan for emoji. Expect 0 of each. `forge-ui-real-icons`
20. **Name** the source of every number, person, company and quote. Expect 0 unsourced. `forge-ui-no-fabricated-data`
21. **Grep** `rg 'appearance-none|list-none|\bp-0\b|\bborder-0\b'`. Expect each hit paired with the replacement `floor.md` §1e names.
    `forge-ui-affordance-replacement`
22. **Count** utilities in a forge component's `class` that the component already sets. Expect 0. `forge-ui-class-no-restate`

## 2. Block 2 — defaults

23. **Count** primary buttons, which includes every `Button` with no `tone`:
    `rg -o "<Button[^>]*" | rg -v "tone=\{?[\"'](neutral|secondary|destructive|info|success|warning)[\"']" | wc -l`. Expect 1.
    `forge-ui-hierarchy-one-primary`
24. **Count** `primary` buttons in each `<form>`. Expect 1, the submit. `forge-ui-form-one-primary`
25. **Name** the claim of each non-`neutral` `Alert` and `Toast`. Expect one per tone. `forge-ui-hierarchy-severity-default-first`
26. **Count** icon-only buttons whose `shape` is not `icon`, `square` or `circle`. Expect 0. `forge-ui-hierarchy-icon-button-size`
27. **Name** what cannot proceed behind each `Dialog`. Expect an answer for each. `forge-ui-catalog-overlay-weight`
28. **Count** clickable `Badge`s. Expect 0. `forge-ui-catalog-wrong-badge`
29. **Count** `Card`s with no title, description or action. Expect 0. `forge-ui-catalog-container-card`
30. **List** `rg -o '\b(gap(-[xy])?|p[xytblrse]?)-[0-9.]+' | sort -u`. Expect no pair closer than `forge-ui-layout-step-distance` allows.
    `forge-ui-layout-step-distance`
31. **Divide** the gap between groups by the gap within one. Expect the ratio `forge-ui-layout-group-gap-ratio` sets or more.
    `forge-ui-layout-group-gap-ratio`
32. **Count** content columns with no `max-w-*` and `mx-auto`. Expect 0. `forge-ui-layout-measure-container`
33. **Grep** `rg 'border-b'` on list rows. Expect 0. `forge-ui-layout-separator-over-border`
34. **Name** the density, variance and motion values and the brief signal behind them. Expect one line beside the Design Read.
    `forge-ui-density-infer-from-signal`
35. **Count** unbounded data regions outside the main column with no `ScrollArea`. Expect 0. `forge-ui-layout-scroll-area-bound`
36. **Count** numeric columns, and those with `tabular-nums`. Expect equal. `forge-ui-density-tabular-numerals`
37. **Count** `Card`s rendered once per list row. Expect 0. `forge-ui-density-separator-over-card`
38. **List** `rg -o 'text-(xs|sm|base|lg|xl|[0-9]xl)' | sort -u`. Expect the set `forge-ui-type-scale-jump` describes. `forge-ui-type-scale-jump`
39. **List** `rg -o 'font-(normal|medium|semibold|bold)' | sort -u` on your own text. Expect only the weights `forge-ui-type-two-weights` names.
    `forge-ui-type-two-weights`
40. **Count** paragraphs at `text-xs`. Expect 0. `forge-ui-type-min-body-size`
41. **List** `rg -o '[a-z:]*text-[4-9]xl'`. Expect a breakpoint variant on each, unless you can name the surface's minimum width.
    `forge-ui-type-scale-viewport-ratio`
42. **Grep** `rg 'tracking-'` on body copy. Expect 0 outside all-caps labels. `forge-ui-type-tracking-body`
43. **Count** label-shaped elements that are not `Label` or `FormField.Label` and skip `fieldLabelClasses`. Expect 0. `forge-ui-type-label-class`
44. **Grep** `rg 'bg-(gray|slate|zinc|stone|neutral|red|blue|emerald|yellow|amber)-[0-9]'`. Expect 0 on a status surface, and a `dark:` pair on
    every other hit. `forge-ui-color-theme-no-raw-utility`
45. **Name** the ratio of `--muted-foreground` on `--muted` for each theme, in both modes. Expect each one measured.
    `forge-ui-color-theme-muted-pair`
46. **If you authored a `--gray-*` scale**, name each measured pair `theme-base.css` consumes, in both modes. Expect 0 repaired by lowering chroma.
    `forge-ui-color-ramp-author-audit-pairs`
47. **Count** opacity modifiers that fake an intermediate shade. Expect 0. `forge-ui-color-scale-no-adhoc-tint`
48. **Count** text over a photograph, and the text on an opaque `bg-background` plate. Expect equal. `forge-ui-media-text-scrim`
49. **Grep** `rg '<img'` and name each `alt`. Expect 0 missing, and the text that carries each empty one's meaning. `forge-ui-media-alt-required`
50. **Count** images of uncontrolled proportion, and those in an `aspect-*` box with `object-cover` and `overflow-hidden`. Expect equal.
    `forge-ui-media-fixed-crop`
51. **Name** the size class on each sprite glyph. Expect `size-4` or `size-5`. `forge-ui-media-icon-intended-size`
52. **Grep** `rg 'shadow-(sm|md|lg)'` and name the component under each. Expect 0 on one that renders its own shadow.
    `forge-ui-depth-no-shadow-stack`
53. **Count** elevation changes along the deepest containment path. Expect at most 1 per step. `forge-ui-depth-one-step`
54. **Count** controls that can be rejected, and those in `FormField` with its label and error. Expect equal. `forge-ui-catalog-field-wrapper`
55. **Grep** `rg 'id="field|for="'`. Expect 0. `forge-ui-form-id-helpers`
56. **Count** fields that can be invalid, and those with `data-invalid`, `aria-invalid` and an `Icon`. Expect equal. `forge-ui-form-invalid-triple`
57. **Count** names imported from both `@y-core/forge/ui/core` and `@y-core/forge/ui/controls` in one module. Expect 0.
    `forge-ui-catalog-bound-controls`
58. **Count** designed states: empty, loading, error and success. Expect 4, or a reason a state cannot occur. `forge-ui-state-four`
59. **Count** loading indicators per loading region. Expect 1. `forge-ui-state-one-indicator`
60. **Count** `Spinner`s in a region whose result shape is known. Expect 0. `forge-ui-state-skeleton-shape`
61. **Count** errors with no retry control, less those a retry cannot fix. Expect 0. `forge-ui-state-error-retry`
62. **Count** htmx swap targets with no placeholder in the first render. Expect 0. `forge-ui-htmx-reserve-space`
63. **Count** swap targets that contain their own trigger. Expect 0. `forge-ui-htmx-restore-focus`
64. **Count** live regions. Expect only the `<Announcer />`'s. `forge-ui-a11y-one-live-region`
65. **Count** `data-*` state attributes you emit, and their ARIA counterparts. Expect equal. `forge-ui-a11y-aria-beside-data`
66. **Grep** `rg 'focus:' | rg -v 'focus-visible:|focus-within:'`. Expect 0. `forge-ui-interaction-focus-visible`
67. **Count** motion moments per interaction. Expect 1. `forge-ui-interaction-one-moment`
68. **Count** animated properties other than `transform` and `opacity`. Expect 0, less a disclosure's height.
    `forge-ui-interaction-no-motion-on-layout`
69. **Grep** `rg 'bg-clip-text'`. Expect 0. `forge-ui-tell-gradient-text`
70. **Grep** `rg 'backdrop-blur'`. Expect 0 on a surface in the page flow. `forge-ui-tell-glass-surface`
71. **Count** rows of three equal cards, and the items in the data behind them. Expect a match. `forge-ui-tell-three-card-row`
72. **Count** headings with an eyebrow. Expect 0, or 1 that names a category the heading cannot. `forge-ui-tell-eyebrow-kicker`

The platform spellings one grep counts close the block. **Items 73–77 are Floor rules**, and 78 and 79 are Defaults; the rest of
[`reference/16-platform.md`](./reference/16-platform.md) applies when the task reaches it.

73. **Grep** `rg -o '\b(ml|mr|pl|pr)-[0-9.]+|border-[lr]\b|rounded-[lr]\b|text-(left|right)\b'`. Expect 0. `forge-ui-platform-logical-spacing`
74. **Grep** `rg 'padding-bottom:\s*[0-9.]+%'`. Expect 0. `forge-ui-platform-aspect-ratio`
75. **Grep** `rg -- '-translate-x-1/2|translate\(-50%'` and name the container that could center instead. Expect 0 bare.
    `forge-ui-platform-centering`
76. **Grep** `rg '::-webkit-scrollbar'`. Expect 0. `forge-ui-platform-scrollbar`
77. **Count** `rg -c 'prefers-color-scheme'`. Expect 0. `forge-ui-platform-light-dark`
78. **Grep** `rg 'role="(alert)?dialog"|aria-modal'`. Expect each hit on a `<dialog>` or `popover` element. `forge-ui-platform-native-dialog`
79. **Count** headings at `text-2xl` or larger, and those with `text-balance`. Expect equal, less a heading that cannot wrap.
    `forge-ui-platform-text-balance`

## 3. Report the counts, not compliance

**Report the number each item produced, beside its rule id**, in the shape `forge-ui-review-report-line` sets, because an author grades a checklist
of judgments in their own favor. An item you cannot answer with a number fails; where an item cannot apply, name it and say why.

A Block 1 failure blocks the work. Repair a Block 2 failure, or report it with the brief line that overrode it
(`forge-ui-review-unattributed-finding`).
