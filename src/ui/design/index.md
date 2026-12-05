---
title: Forge UI Design Corpus
description: "The map of the design corpus: which file answers which question, how its tiers bind, the contract you work under, and where the API reference lives instead."
---

# Forge UI design corpus

This corpus is design judgment for composing forge's UI namespace — `@y-core/forge/ui/core`, `@y-core/forge/ui/controls`, `@y-core/forge/ui/chrome`,
`@y-core/forge/ui/server`, `@y-core/forge/ui/client`, and the tokens in `@y-core/forge/ui/assets/css/*.css`. It answers _which_ primitive to reach
for, what a good surface looks like when it is built out of them, and which recurring output patterns mark work as machine-composed. It is **not**
an API reference: [`../README.md`][root-readme] owns props, signatures, variant lists, and worked call examples, and nothing here restates them.

This file is the corpus's entry point in any harness, for anyone who builds or reviews a surface with these namespaces.

---

## 0. Quick Reference

- §1 How to read this corpus: the routed read, and why reading the whole corpus is the wrong move
- §2 Where to go: one row per file, keyed by the question that sends you there
- §3 The two tiers and the citation scheme: what binds absolutely, what a brief may rebut, and how a finding cites a sentence
- §4 The working contract: load the floor before acting, run preflight before reporting done
- §5 A worked flow through one task: the steps a build takes, and the one substitution a review makes
- §6 Sources the corpus rests on: the texts the corpus's reasoning rests on, and what was re-derived rather than reproduced

---

## 1. How to read this corpus

1. **[`floor.md`][floor] — first, and always.** The invariants. Nothing in it is overridable.
2. **[`catalog.md`][catalog]** — when you are choosing components. Each row puts the job on the left and the primitive and its subpath on the
   right.
3. **The one or two [`reference/`](./reference/) files the task touches.** A settings form pulls `reference/06-forms.md`; it does not pull
   `reference/13-marketing.md`.
4. **[`preflight.md`][preflight] — before you declare the work done.** Run it and report the counts it asks for.

Reading the whole corpus for one surface is the wrong move. It is routed, not sequential: the intended read is `floor.md`, `preflight.md` and the
files your task names, and the routing table in §2 exists to make that read possible.

---

## 2. Where to go

This is the corpus's only routing table; nothing else carries a copy.

| The question in front of you | Read |
| --- | --- |
| What may I never do, whatever I was asked for? | [`floor.md`][floor] |
| Which component do I reach for? | [`catalog.md`][catalog] |
| Does this look like it was generated rather than designed? | [`tells.md`][tells] |
| Am I done? | [`preflight.md`][preflight] |
| Several things look equally important. | [`reference/01-hierarchy.md`][hierarchy] |
| How much space goes between these, and why that much? | [`reference/02-layout.md`][layout] |
| How many text sizes and weights, and how wide does the copy run? | [`reference/03-typography.md`][typography] |
| Which token is this shade, and does it hold in dark mode? | [`reference/04-color.md`][color] |
| How do I build a scale for a brand hue? | [`reference/04-color-authoring.md`][color-authoring] |
| Should this sit on a raised surface, or is a border enough? | [`reference/05-depth.md`][depth] |
| How do I lay out a field, and where does its error go? | [`reference/06-forms.md`][forms] |
| The list is empty, or loading, or it failed. | [`reference/07-states.md`][states] |
| Where does this control live — the shell, a rail, or the page? | [`reference/08-navigation.md`][navigation] |
| What happens on focus, on keyboard, while it is in flight? | [`reference/09-interaction.md`][interaction] |
| Can someone reach and read this without a mouse or full color vision? | [`reference/10-accessibility.md`][accessibility] |
| This region gets swapped in over the wire. | [`reference/11-htmx.md`][htmx] |
| How tight, how plain, how much movement? | [`reference/12-density.md`][density] |
| It is a landing page, not an app screen. | [`reference/13-marketing.md`][marketing] |
| I am auditing someone else's surface. | [`reference/14-review.md`][review] |
| There is a photograph or a glyph on this surface. | [`reference/15-media.md`][media] |
| I am about to write this behavior in script or in an older CSS idiom. | [`reference/16-platform.md`][platform] |

---

## 3. The two tiers and the citation scheme

**Tier 1, the Floor, is invariant** — nothing overrides it. **Tier 2, the Defaults, are rebuttable**, and only by an explicit written brief from the
consumer, never by your own aesthetic read of the surrounding code.

Each rule's statement lives in the register, `src/ui/design/rules.ts`, which `config/rules.config.ts` registers. Its stable id opens the paragraph,
list item or table cell that argues it, as a `rule:forge-ui-…` HTML comment; warden renders the statement in bold there. A finding cites the
rule's id, and a section number cites the chunk the rule sits in.

You need nothing more to read the corpus. The tiers' full definitions — the Floor's Verify/Refuse split, what makes a Default well-formed, and
the identifier scheme's rules — are in `UI_DESIGN_GUIDANCE.md` §2 and §3, in forge's own `docs/`.

---

## 4. The working contract

**[`floor.md`][floor] is loaded before you act.** Its opening sets the rest: its obligations are verified before you report done, and its
prohibitions hold throughout, on every surface and under every brief.

**[`preflight.md`][preflight] runs before you finish.** Its opening sets what the report carries: countable evidence, not adjectives.

Between those two, read only what the task names (§1).

Part of acting is the **Design Read**, defined as `forge-ui-design-read` in [`floor.md`][floor].

---

## 5. A worked flow through one task

A typical task — "add a settings screen with a notification preferences form":

1. **Design Read.** Emit the one line defined as `forge-ui-design-read` in [`floor.md`][floor].
2. **Choose components.** [`catalog.md`][catalog] routes "labeled control with no validation" to `Field` and "validated, can be rejected" to
   `FormField`, each with the subpath it comes from.
3. **Read the one or two reference files the task names.** Here, [`reference/06-forms.md`][forms] for field structure and
   [`reference/07-states.md`][states] for the save-failed and save-succeeded paths.
4. **Build**, holding the Refuse half of [`floor.md`][floor] the whole time — tokens not literals, scale steps not arbitrary values, no `style=`
   attribute.
5. **Preflight.** Run [`preflight.md`][preflight] against what you built.
6. **Report the counts.** State the preflight numbers and any Default you departed from, naming the brief that authorized it. A departure with no
   brief behind it is a defect: only a written brief rebuts a Default (`UI_DESIGN_GUIDANCE.md` §2c).

When the task is a review rather than a build, replace steps 2–4 with [`reference/14-review.md`][review], which owns the audit pass and the shape of
its findings.

---

## 6. Sources the corpus rests on

The design principles these rules rest on are argued in _Refactoring UI_ by Adam Wathan and Steve Schoger. Every rule in this corpus was re-derived
against forge's own components, tokens, and utilities, and is stated in forge's terms rather than reproduced.

Where a single file rests on a source of its own — a palette forge's scheme files resample, a curation it adopts — it credits it in its own
`## Sources` footer.

[accessibility]: ./reference/10-accessibility.md
[catalog]: ./catalog.md
[color]: ./reference/04-color.md
[color-authoring]: ./reference/04-color-authoring.md
[density]: ./reference/12-density.md
[depth]: ./reference/05-depth.md
[floor]: ./floor.md
[forms]: ./reference/06-forms.md
[hierarchy]: ./reference/01-hierarchy.md
[htmx]: ./reference/11-htmx.md
[interaction]: ./reference/09-interaction.md
[layout]: ./reference/02-layout.md
[marketing]: ./reference/13-marketing.md
[media]: ./reference/15-media.md
[navigation]: ./reference/08-navigation.md
[platform]: ./reference/16-platform.md
[preflight]: ./preflight.md
[review]: ./reference/14-review.md
[root-readme]: ../README.md
[states]: ./reference/07-states.md
[tells]: ./tells.md
[typography]: ./reference/03-typography.md
