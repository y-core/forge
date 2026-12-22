---
title: UI Design Guidance
description: "Why the src/ui/design corpus exists, its two-tier rule model, the stable rule-id scheme, its anti-drift gate contract, and the doc boundary it holds."
audience: consumer
defers:
  - src/ui/design/index.md
  - src/ui/design/rules.ts
  - warden/src/checks/design.ts
  - src/tooling/gate/checks/design-parse.ts
  - config/rules.config.ts
  - src/ui/README.md
---

# UI design guidance

This document governs the shape of the design corpus at `src/ui/design/`, never its content: no design rule is stated here (§5a).

## 2. Rule tiers — floor and defaults

A corpus rule sits in exactly one of two tiers; a rule that fits neither is not yet a rule.

### 2a. Floor — verify and refuse

<!-- rule:forge-design-floor-unhedged --> No brief, from anyone, overrides a Floor rule, and a reviewer checks each one against a named primitive
(§3c). A hedge would leave that reviewer nothing to check.

**The Floor splits into Verify, an obligation checked before the work is done, and Refuse, a prohibition held during generation**, because the two
are read at different moments.

### 2b. Defaults — rebuttable aesthetic guidance

**Tier 2 carries forge's rebuttable aesthetic position**, including the catalog of AI tells: recurring patterns that mark output as
machine-composed.

<!-- rule:forge-design-default-form --> The opener tells a rebuttable position from an adjacent Floor rule, and a reader asking "what may I change"
scans for it. A Default without an override condition is a misfiled Floor rule or an unargued preference.

A Default with no mechanical detector registers as `guidance`, and review weighs it; a Default with a detector is enforced like a Floor rule (§4a).
A tell's prose gives the pattern's concrete spelling where the statement lacks it, then why it reads as generated.

### 2c. Override authority — the written brief

**Only an explicit written brief from the consumer overrides a Default.** The agent's own preference, a judgment that the default looks plain, or an
inference from surrounding code does not, because rebutting without a brief deletes the guidance. A brief that contradicts a Floor rule is refused.

## 3. Rule identifier scheme

A stable id lets a checklist item, a detector finding and a review report point at the same rule.

### 3a. Marker syntax and placement

The id is an HTML comment that opens the paragraph, list item or table cell arguing the rule, followed by the rationale:

    <!-- rule:forge-ui-color-token-only --> No `#hex`, no `rgb()` …

<!-- rule:forge-design-marker-prefix --> One prefix keeps `rg 'rule:forge-ui-'` enumerating the whole normative surface of the corpus.

**The rule's sentence lives in `src/ui/design/rules.ts`, not in the file**, and `warden rules` prints it beside the id
([`SOURCE_OF_TRUTH.md` §5a](./SOURCE_OF_TRUTH.md#5a-what-an-entry-holds-and-what-it-derives)). Each marker opens a block of its own, because a
finding cites a paragraph.

### 3b. Identifier stability and citation

**An id is never renamed, renumbered or reused**, because checklists, detector output and review reports cite a shipped id. The sentence may be
reworded, and a rule that splits keeps its id on the half that inherits its meaning. The corpus's section numbers carry the same obligation
([`AGENT_GUIDE.md` §2c](../warden/canon/shared/AGENT_GUIDE.md#2c-renumbering-is-atomic)). A retired id stays retired, so a stale citation lands on
nothing rather than on a different sentence:

| Retired | The rule it cited now lives at |
| --- | --- |
| `forge-ui-viewport-units` | `forge-ui-no-h-screen` |
| `forge-ui-catalog-skeleton-over-spinner`, `forge-ui-catalog-wrong-spinner`, `forge-ui-tell-spinner-reflex` | `forge-ui-state-skeleton-shape` |
| `forge-ui-catalog-wrong-alert` | `forge-ui-state-success-toast` |
| `forge-ui-catalog-wrong-toast` | `forge-ui-catalog-alert-vs-toast` |
| `forge-ui-catalog-wrong-dialog`, `forge-ui-tell-modal-reflex` | `forge-ui-catalog-overlay-weight` |
| `forge-ui-catalog-action-pyramid` | `forge-ui-hierarchy-one-primary` |
| `forge-ui-form-one-barrel` | `forge-ui-control-one-barrel`, argued in [`NAMESPACES.md` §5b](./NAMESPACES.md#5b-uicore--ssr-components-only) |
| `forge-ui-color-semantic-pairing` | `forge-ui-foreground-pairing` |
| `forge-ui-color-semantic-support-only` | `forge-ui-not-color-alone` |
| `forge-ui-type-measure-target` | `forge-ui-measure-cap` |

### 3c. The forge-primitive admission test

**A rule that cannot name a forge component, token, utility or class is not admitted**, and the test runs before an id is minted. "Establish a clear
visual hierarchy" names nothing and cannot be checked, while a rule naming two tokens lets a reviewer grep for the violating literal. Material that
fails is a general principle forge has no standing to restate (§7), so it goes to the corpus's Sources section, credited.

## 4. Anti-drift contract with the design gate

<!-- rule:forge-design-api-exists --> A corpus that teaches a component forge lacks is worse than none, because readers follow it.
`warden/src/checks/design.ts` owns what `validate-design` asserts, and `src/tooling/gate/checks/design-parse.ts` owns how a claim is extracted and
resolved against the exports.

### 4a. Gate enforcement across both tiers

**Enforcement runs both ways.** `validate-design` holds the corpus to forge's API, and the `lint` step holds forge's own markup-rendering source to
the corpus across the whole tree. Forge renders markup outside `src/ui/`, `logging/viewer/` among it. A rule local to one directory is
scoped by an `overrides` entry in `.oxlintrc.json`, since that scope is part of the rule's meaning.

**An enforced rule is not thereby a Floor rule.** Mechanical checkability decides what is checked, so an enforced Default stays rebuttable through
`oxlint-disable-next-line forge/<key> -- <why>`. A suppression of a Floor rule is a defect to remove.

<!-- rule:forge-suppression-needs-reason --> The written reason is the form §2c's brief takes inside forge's own source: stated, attached to the
line it excuses, and reviewable.

### 4b. What a rule reads picks its mechanism

**What a rule reads picks its mechanism, not its tier.** A rule whose parts read different things has one mechanism per part, and its entry in
`config/rules.config.ts` lists each. `validate-rules` holds the register and the detectors to each other
([`SOURCE_OF_TRUTH.md` §5b](./SOURCE_OF_TRUTH.md#5b-the-round-trip-is-checked)).

| Mechanism | Owns |
| --- | --- |
| The forge oxlint plugin (`@y-core/forge/tooling/lint`) | Every rule one parsed file settles, class strings and markup alike; only a lint rule can carry a fixer |
| `validate-contrast` | `forge-ui-contrast-floor`, measured off resolved colors |
| `validate-faded-text` | A fade below full strength in a class or `@apply`, held by an audited pair ([`THEME_GENERATION.md` §3a](./THEME_GENERATION.md#3a-audited-pairs-and-criteria)) |
| The browser set | `forge-ui-hit-target`, measured in `src/ui/hit-target.browser.ts` once an engine lays the box out |
| A gate step | A rule needing more than one file: an import graph, an export map, a compiled stylesheet, a README held against a barrel |

<!-- rule:forge-lint-no-theme-import --> The audited pair register sits under `ui/contracts/theme`, which is why `validate-faded-text` is a gate
step rather than a plugin rule.

**The lint's scale data and `cn`'s conflict table are parallel derivations, kept apart**, because `cn`'s output is its conflict model
([`UI_CLASS_COMPOSITION.md` §1c](./UI_CLASS_COMPOSITION.md#1c-the-conflict-table-is-generated-not-authored)). Coupling the two would make each
hostage to the other. `validate-design-scale` holds `src/tooling/lint/data/design-scale.ts` to the compile.

**`spacing-scale-only` reports an arbitrary value only where a scale step states the same length**, so every report carries a fix: `p-[8px]` is
`p-2`, and `p-[7px]` has no step.

### 4c. Code fences compile against the exports

**Every `tsx` fence in the corpus and in the `src/ui/` READMEs is consumer code**, compiled by `validate-design` as a module of its own.

- **A name forge exports is imported in the fence that uses it.**
- **Any other undefined name is app context**, which the check declares `any`; the fence never declares it.
- <!-- rule:forge-design-wrong-example-compiles --> A Wrong example that does not compile teaches an API forge lacks instead of a design mistake.
  Markup that is not TSX is tagged `html`, `ts` or `text`, and is not compiled.

**There is no opt-out marker and no hidden prelude.** A marker exempts exactly the fence that goes stale, and a prelude is an invisible copy of the
context the fence shows.

## 5. Three-way documentation boundary

| Home | Owns | The question it answers |
| --- | --- | --- |
| `docs/` | forge-internal constraints | What does forge's own source do? |
| `src/ui/*/README.md` | API usage | How do I call this, with what arguments? |
| `src/ui/design/` | consumer-facing design judgment | Which one do I call, and what does good look like? |

That a component accepts a variant is usage; that the variant is right for a destructive confirmation is judgment.

### 5a. Routing rule for a new design rule

<!-- rule:forge-design-rule-in-corpus --> The failure this prevents is silent. A design rule in a governing document reaches forge's contributors
and never the consumers it was written for. The reverse holds too: a constraint on what forge's own source renders or accepts is a
governing-document rule, however design-shaped it sounds.

## 6. The corpus follows the governing-doc format

**`src/ui/design/` is a numbered `extraDirs` entry of the docs step in `config/steps.config.ts`**, because a section is cited and read whole. Its
files therefore carry numbered sections, frontmatter and the size thresholds. **A corpus file opens with a purpose paragraph**, because the corpus
is guidance for someone composing a UI; `validate-design` fails any other opening.

## 7. Sourcing constraint and attribution

**The corpus is written fresh.** Facts and numeric constants are usable, and `src/ui/design/floor.md` carries each beside the rule it anchors.
Source prose, phrasing, tables and ordered structures are not, because forge publishes the corpus to every consumer under its license; a source's
argument is re-derived against forge's primitives (§3c).

### 7a. Attribution placement — corpus footer and file footers

**Attribution is owed per corpus**, in the Sources section of the corpus's entry point, because the re-derivation is corpus-wide. A file carries a
footer of its own only for a source the corpus credit does not cover, so a reader does not learn to skip the footers that matter.
