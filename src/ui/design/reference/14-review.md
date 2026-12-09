---
title: Reviewing a UI
description: "The audit pass run against someone else's markup, or your own an hour later, whose output is a list of findings."
---

# Reviewing a UI

This file defines the audit pass for a UI surface. Use it when the task is to review markup, someone else's or your own an hour later, rather than
to build it. The output is a list of findings, and each finding cites a rule that already exists in this corpus.

Run the parts below in order. The persona pass finds what the dimension pass cannot, and the report shape makes the findings of both arguable.

## 0. Quick Reference

- §1 Part 1 — the dimension pass: the dimensions in order, each scored against the file that owns it
- §2 Part 2 — severity: a scale drawn where it is checkable, and why a Floor violation is always P0
- §3 Part 3 — personas: the passes that read use rather than markup
- §4 Part 4 — the report: one finding per line, ordered by severity
- §4a A finding with no rule id: it is promoted to a rule or dropped

---

## 1. Part 1 — the dimension pass

<!-- rule:forge-ui-review-dimension-pass --> A hierarchy finding often explains a color finding, and reporting the color one first sends the fix to
the wrong place. Score each dimension against the `reference/` file that owns it. A finding counts only if it can name the rule id it violates.

| Dimension | What to check | Owned by |
| --- | --- | --- |
| Hierarchy | Count of primary buttons per surface; whether `Alert` / `Toast` / `Badge` tones match the severity they claim | `01-hierarchy.md` |
| Layout | Whether groups are separated by the spacing scale or by borders; whether `Card` nesting appears | `02-layout.md`, plus `forge-ui-no-nested-card` |
| Typography | Type steps that differ by too little to read as different; measure on every block of body copy | `03-typography.md`, plus `forge-ui-measure-cap` |
| Color | Token use only; count of text colors on the surface; every background paired with its `*-foreground` | `04-color.md`, plus `forge-ui-color-token-only`, `forge-ui-text-color-budget`, `forge-ui-foreground-pairing` |
| Depth | Whether each elevation encodes something; whether one radius holds | `05-depth.md`, plus `forge-ui-one-radius` |
| Forms | `FormField` wiring, label presence, error placement | `06-forms.md`, plus `forge-ui-accessible-name` |
| States | Does an empty state exist; an error state; a loading state whose shape matches what is awaited | `07-states.md`, plus `forge-ui-empty-state` |
| Navigation | Whether the current location is expressed by more than color; whether `Tabs` and `Navbar` state survives a reload | `08-navigation.md`, plus `forge-ui-not-color-alone` |
| Interaction | Whether every state change is caused by the user; motion budget against the dial | `09-interaction.md` and `12-density.md`, plus `forge-ui-reduced-motion` |
| Accessibility | Heading order, focus ring, hit target, contrast, accessible names | `10-accessibility.md` and `floor.md` — every item here is Floor |
| Density fit | Whether the dial setting matches the surface's signal | `12-density.md` |

<!-- rule:forge-ui-review-both-themes --> A pair can clear the floor on `:root` and fail on `.dark`, and a finding that does not name its theme
sends the author to check the one that passes.

## 2. Part 2 — severity

<!-- rule:forge-ui-review-severity-scale --> Two reviewers should give the same finding the same severity. That is the only test this scale
answers to, so its boundaries sit where they are checkable rather than where they feel right: a failing contrast pair in a footer is P0 and a
slightly tight hero gap is P3, however the two look on screen.

| Severity | Definition | Examples |
| --- | --- | --- |
| **P0** | A Floor violation, **or** a surface that cannot be used | Any rule in `floor.md`; a control unreachable by keyboard; an invisible focus ring; a pair that fails `forge-ui-contrast-floor`; a target that fails `forge-ui-hit-target`; no empty state on a collection that starts empty; a `p-[8px]` where `p-2` states the length; a fabricated metric |
| **P1** | A Default state that does not exist, or a hierarchy inversion | No loading state on a region that waits for data; no retry beside an error that retrying fixes; three `primary` buttons; a `destructive` `Alert` on a routine confirmation |
| **P2** | A Default violation with a real, nameable cost | An off-scale spacing length such as `p-[7px]`; a `Card` per row in a dense list; a filled (`soft` or `solid`) `Badge` as the neutral label on every row, against `forge-ui-hierarchy-badge-outline-first`; an FAQ built from stacked cards |
| **P3** | A taste note, correct but costless | A `gap-3` that would read better at `gap-4`; a heading that could be one step larger |

<!-- rule:forge-ui-review-floor-is-p0 --> A Floor finding stays at P0 when the surface looks fine, when the brief asked for the violation, and when
the violation is small or in an unimportant corner. The Floor admits no override; that is what makes it the Floor rather than a strong default. A
review that downgrades a Floor finding has changed the rule rather than applied it.

<!-- rule:forge-ui-review-p3-budget --> A report where taste notes outnumber defects gets read as a taste document, and the P0s in it go
unfixed.

## 3. Part 3 — personas

<!-- rule:forge-ui-review-persona-pass --> The dimension pass reads markup. The persona pass reads _use_.

| Review as | Do this | What it alone catches |
| --- | --- | --- |
| Keyboard-only | Tab from the top of the document to the bottom, then back | An unreachable control; a focus order that does not match the visual one; a `Dialog` that does not trap or restore focus; a `Menu` whose items are inert because `@y-core/forge/ui/core/client` was never imported |
| Screen-reader | Read the accessible name of every control and the heading outline | An icon-only `Button` with no `aria-label`; a skipped heading level; a `FormField` whose `aria-describedby` points at nothing; status carried by color alone |
| First-time | Look at the surface knowing nothing about the product | A label that assumes internal vocabulary; a primary action that is not obvious; an empty state that explains nothing |
| Returning power user | Do the frequent task ten times in a row | Motion that was charming once and is now a delay; a confirmation `Dialog` on a reversible action; a density too loose for the frequency |
| Small viewport | Render at the narrowest supported width | A `ScrollArea` that swallows the page scroll; a table with no horizontal strategy; `h-screen` where `min-h-dvh` belongs; a toolbar whose targets collapse below `sm` |
| Slow network | Render with the client bundle absent and with data pending | Whether the SSR markup is usable before hydration; whether a `Skeleton` matches the shape being awaited or a `Spinner` was used where the shape is known |

<!-- rule:forge-ui-review-a11y-personas-always --> Both passes surface P0s, and neither finding can be inferred from reading the markup.

## 4. Part 4 — the report

<!-- rule:forge-ui-review-report-line --> A line can be sorted, counted and re-checked one at a time, which a paragraph cannot. The fields run in
the order of the sample below:

```text
P0  forge-ui-focus-ring        src/routes/settings.tsx:84   Close button sets `outline-none` with no replacement ring — focus is invisible when tabbing.   Add `focus-ring`.
P0  forge-ui-empty-state       src/routes/jobs.tsx:31       Job list renders nothing when the collection is empty on first load.   Render `EmptyState` with an `EmptyState.Description` and one `Button` in `EmptyState.Actions` that starts a job.
P1  forge-ui-hierarchy-one-primary src/routes/jobs.tsx:9     Retry, Export and Archive all render at the default `primary` tone.   Keep Retry primary; give Export `tone='neutral' appearance='outline'` and Archive `tone='neutral' appearance='ghost'`.
P2  forge-ui-density-gap-scale src/routes/jobs.tsx:47        Row padding is `p-[7px]`.   Use `p-2`.
P3  <rule-id>                  src/routes/jobs.tsx:12        …   …
```

<!-- rule:forge-ui-review-order-by-severity --> A reader acts on the first screen of a report, so its order decides which findings get fixed.

<!-- rule:forge-ui-review-no-rewrite --> A rewrite carries its fixes without their reasons, so the author cannot tell which change answers
which rule, or argue one.

### 4a. A finding with no rule id

**A finding you cannot cite a rule id for is one of exactly two cases:**

1. **The corpus is missing a rule.** The problem is real and terminates in a forge primitive, but no rule records it. Promote it to a new Default,
   in the form `UI_DESIGN_GUIDANCE.md` §2b sets, with an id of its own, and cite that id. Where the new rule lands is
   `forge-ui-review-new-rule-lands-in-corpus`.
2. **It is a preference.** It does not terminate in a forge component, token, utility or class. It therefore fails the admission test
   (`UI_DESIGN_GUIDANCE.md` §3c), and this corpus has no standing to require it. Drop it.

<!-- rule:forge-ui-review-unattributed-finding --> There is no third option, and that is what stops a review from becoming a list of things the
reviewer would have done differently.

<!-- rule:forge-ui-review-new-rule-lands-in-corpus --> A rule stated only in a report is gone when the report closes. In the `reference/` file
that owns it, the next review inherits it.
