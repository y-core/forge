---
title: Reviewing a UI
description: "The audit pass run against someone else's markup, or your own an hour later, whose output is a list of findings."
---

# Reviewing a UI

Use this file to review markup rather than build it, running the parts below in order.

## 1. Part 1 — the dimension pass

<!-- rule:forge-ui-review-dimension-pass --> A hierarchy finding often explains a color finding, and reporting the color one first sends the fix to
the wrong place.

| Dimension | What to check | Owned by |
| --- | --- | --- |
| Hierarchy | Primary buttons per surface; whether `Alert`, `Toast` and `Badge` tones match their severity | `01-hierarchy.md` |
| Layout | Groups separated by spacing or by borders; `Card` nesting | `02-layout.md`, `forge-ui-no-nested-card` |
| Typography | Steps too close to read as different; measure on body copy | `03-typography.md`, `forge-ui-measure-cap` |
| Color | Tokens only; text colors per surface; every background paired with its `*-foreground` | `04-color.md`, `forge-ui-color-token-only`, `forge-ui-text-color-budget`, `forge-ui-foreground-pairing` |
| Depth | Whether each elevation encodes something; one radius | `05-depth.md`, `forge-ui-one-radius` |
| Forms | `FormField` wiring, labels, error placement | `06-forms.md`, `forge-ui-accessible-name` |
| States | Empty, error and loading states; a loading shape that matches what is awaited | `07-states.md`, `forge-ui-empty-state` |
| Navigation | Current location shown by more than color; `Tabs` and `Navbar` state across a reload | `08-navigation.md`, `forge-ui-not-color-alone` |
| Interaction | Every state change caused by the user; motion against the dial | `09-interaction.md`, `12-density.md`, `forge-ui-reduced-motion` |
| Accessibility | Heading order, focus ring, hit target, contrast, accessible names | `10-accessibility.md`, `floor.md` |
| Density fit | The dial setting against the surface's signal | `12-density.md` |

<!-- rule:forge-ui-review-both-themes --> A pair can pass on `:root` and fail on `.dark`, and an unnamed theme sends the author to check the one
that passes.

## 2. Part 2 — severity

<!-- rule:forge-ui-review-severity-scale --> Two reviewers should give one finding the same severity, so each boundary sits where it can be checked.
A failing contrast pair in a footer is P0, and a tight hero gap is P3.

| Severity | Definition | Examples |
| --- | --- | --- |
| **P0** | A Floor violation, or a surface that cannot be used | Any `floor.md` rule; a control unreachable by keyboard; a failing contrast pair or hit target; no empty state; `p-[8px]` where `p-2` states it; a fabricated metric |
| **P1** | A Default state that does not exist, or a hierarchy inversion | No loading state; no retry beside a retryable error; three `primary` buttons; a `destructive` `Alert` on a routine confirmation |
| **P2** | A Default violation with a nameable cost | An off-scale length such as `p-[7px]`; a `Card` per row in a dense list; a filled neutral `Badge` on every row; an FAQ of stacked cards |
| **P3** | A taste note, correct but costless | A `gap-3` that reads better at `gap-4` |

<!-- rule:forge-ui-review-floor-is-p0 --> The Floor admits no override. A review that downgrades a Floor finding because it is small, or was asked
for, has changed the rule.

<!-- rule:forge-ui-review-p3-budget --> A report where taste notes outnumber defects is read as a taste document, and its P0s go unfixed.

## 3. Part 3 — personas

<!-- rule:forge-ui-review-persona-pass --> The dimension pass reads markup, and the persona pass reads use.

| Review as | Do this | What it alone catches |
| --- | --- | --- |
| Keyboard-only | Tab from top to bottom, then back | An unreachable control; a focus order unlike the visual one; a `Dialog` that does not trap or restore focus; inert `Menu` items because `@y-core/forge/ui/core/client` was never imported |
| Screen-reader | Read every control's accessible name and the heading outline | An unnamed icon-only `Button`; a skipped heading level; an `aria-describedby` that points at nothing; status by color alone |
| First-time | Look at the surface knowing nothing about the product | Internal vocabulary; an unclear primary action; an empty state that explains nothing |
| Returning power user | Do the frequent task ten times | Motion that became a delay; a confirmation `Dialog` on a reversible action; density too loose for the frequency |
| Small viewport | Render at the narrowest supported width | A `ScrollArea` that swallows page scroll; a table with no horizontal strategy; `h-screen`; targets that collapse below `sm` |
| Slow network | Render without the client bundle and with data pending | SSR markup unusable before hydration; a `Skeleton` of the wrong shape, or a `Spinner` where the shape is known |

<!-- rule:forge-ui-review-a11y-personas-always --> Both passes find P0s, and neither finding can be read from the markup.

## 4. Part 4 — the report

<!-- rule:forge-ui-review-report-line --> A line can be sorted, counted and re-checked alone, and a paragraph cannot.

```text
P0  forge-ui-focus-ring             src/routes/settings.tsx:84   Close button sets `outline-none` with no replacement ring.   Add `focus-ring`.
P1  forge-ui-hierarchy-one-primary  src/routes/jobs.tsx:9        Retry, Export and Archive all render `primary`.   Keep Retry; give Export `tone='neutral' appearance='outline'`.
P2  forge-ui-density-gap-scale      src/routes/jobs.tsx:47       Row padding is `p-[7px]`.   Use `p-2`.
```

<!-- rule:forge-ui-review-order-by-severity --> A reader acts on the first screen of a report, so its order decides what gets fixed.

<!-- rule:forge-ui-review-no-rewrite --> A rewrite carries fixes without reasons, so the author cannot tell which change answers which rule.

### 4a. A finding with no rule id

A finding with no rule id is one of two cases:

1. **The corpus is missing a rule.** The problem is real and ends in a forge primitive. Promote it to a Default in the form
   `UI_DESIGN_GUIDANCE.md` §2b sets, and cite the new id.
2. **It is a preference.** It ends in no forge component, token, utility or class, so it fails the admission test (`UI_DESIGN_GUIDANCE.md` §3c).
   Drop it.

<!-- rule:forge-ui-review-unattributed-finding --> Without this limit, a review becomes a list of what the reviewer would have done differently.

<!-- rule:forge-ui-review-new-rule-lands-in-corpus --> A rule stated only in a report is lost when the report closes.
