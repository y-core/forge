---
title: Governing Document Guide
description: "How docs/ documents are structured, numbered, sized, cross-referenced, split between governance and implementation, and kept free of duplication."
---

# Governing Document Guide

> This guide is the authoritative source for how `docs/` documents are written and structured, for whoever writes or reviews one. It governs form —
> numbering, frontmatter, size, cross-references, and where a rule is allowed to live. It does not govern any domain; every domain rule belongs to
> the document that owns it.
>
> Every canon and `docs/` document follows these rules: a repository's documentation check enforces what it can mechanically, and review enforces
> the rest.
>
> Defers to: [`PLAIN_LANGUAGE.md`][pl] for the quality of the prose inside that form — whether a heading says what is beneath it, and whether the
> reader can act on what they find. The `doc-standard` skill applies it to a document. This guide decides that a `## 0. Quick Reference` exists;
> that one decides that it orients.

---

## 0. Quick Reference

- §1 Document Access Path: how to look up a governing rule — search, then read the section
- §2 Section Numbering Convention: why numbers exist and what a parser accepts
- §2a Level-2 and Level-3 Numbering: `## N.` and `### Na.` mechanics
- §2b Forbidden Heading Patterns: dot-notation, unnumbered headings, column-1 samples
- §2c Renumbering Is Atomic: renumber only in a commit that fixes every referrer
- §3 Section Title Guidelines: domain noun plus mechanism, 3–8 words
- §4 Frontmatter Requirements: the two mandatory fields, and `audience` where a repository requires it
- §4a Title Field: 2–5 words, title-cased
- §4b Description Field: one prose sentence, ≤200 characters
- §5 Cross-Reference Format: how documents point at each other
- §5a Inter-Document Links: reference-style links, defined once, anchored on the cited section
- §5b Intra-Document Section References: the `§N` shorthand
- §5c No Document Register; Agents and the Review Skill Are Reconciled: every agent `CLAUDE.md` names exists, and every one defined is named
- §5d Crossing the Governance Boundary: which direction a link may run
- §6 Document Size and Scope: what belongs in a governing document at all
- §6a Size Targets and the Split-or-Cut Threshold: 200–600 target, 800 hard fail
- §6b Subsection Citability Test: a `###` exists to be cited, not to be long
- §6c Decisions Versus Usage — the README Boundary: a README teaches use, shaped by tasks, and is not the comment budget's overflow
- §6d The Canon Versus This Repository's Docs: portable rule or local fact
- §6e No Two Governing Documents Share a Filename: per-index uniqueness, and which side renames
- §7 Quick Reference Convention: one line per `##` and `###`
- §8 Single Home Rule and the Source-of-Truth Register: where each fact is allowed to live, and the rule register that holds a rule's sentence
- §8a Normative Words: `shall`, `shall not`, `will`, `should` and `may`, each with one meaning
- §9 Content That Rots: the present state only — neither the history nor the inventory
- §9a No Dated or Ticketed Content: no dates, task IDs, or changelog notes
- §9b No Inventory Counts: write the list or name its owner, never the tally
- §10 `CLAUDE.md` — What Belongs In It: the non-obvious only, one line each, and nothing a document owns

---

## 1. Document Access Path

**Look up a governing rule by searching and then reading it with the warden knowledge tools, never by inference or by hunting for the document:**

1. **`knowledge_search`** — ask the question in the words you would use with a colleague. It ranks the governing corpus and returns chunk ids of the
   form `canon:CODE_RULES.md#5c`.
2. **`knowledge_read`** — takes one of those ids and returns that section whole. Ask for `neighbours` when the rule that scopes a section is likely
   to sit beside it.

**`knowledge_map`** given a document path lists every section with its one-line summary and chunk id: the answer to "this file is 62 KB and I need
one section". Map it, then read. Without a path it lists every governing document, one line each, namespace READMEs under `src/` sharing a
line by path: where to look when a search shows nothing that fits.

**An empty result means no word of the question matched, never that no rule governs the subject; never infer a rule from a near miss.** Search
returns a ranked candidate list rather than refusing a question the corpus covers poorly, so a hit is a candidate until you have read it. Hits that
do not address the question are no rule either — say so rather than stretching the nearest to fit.

**The chunk id is the citation.** Cite the id you read — `CODE_RULES.md §5c` in prose, the full `canon:CODE_RULES.md#5c` where the corpus matters —
so a later gate run can resolve the claim and fail if it has moved. An uncited rule is unfalsifiable.

**Name the corpus.** `canon:…` is the fleet's law, shipped to every repository; `project:…` is this repository's own `docs/`. Titles and glosses
collide across the two — a `TESTING.md` exists in both — so the label is the only thing distinguishing which one a hit came from, and a canon rule
cannot be amended from a consumer (§6d).

**Which tool answers which question.** Warden answers a governed question — a rule, a decision, a feature document or a `README.md`. LSP answers
one about a symbol: its definition, its type and its references. `rg` answers one about literal text, or about a repository warden does not index.
Search on disk is the last resort for a governed question, never the first. A brief you dispatch to a subagent carries this instruction, since the
subagent starts with none of it.

**The catalogue is the map, and it is served, not written.** The `knowledge://catalogue` resource lists every document one index covers — the canon
and this repository's own — each with the sentence its own frontmatter uses. A host can pin it at session start, so picking a document costs no
turn.

**Where no warden MCP is configured**, the same path runs from a terminal: `warden search` ranks the corpus, `warden read <id>` prints one section,
and `warden map <path>` lists a document's sections with their one-line summaries. The fallback is the same path through the same index, reached
by a different transport — not a hand-maintained table in another file.

Reading a full document is legitimate when the whole document is the subject — a review pass, a rewrite, or a first encounter with an unfamiliar
domain. Prefer search when hunting one rule.

---

## 2. Section Numbering Convention

**Titles may be reworded freely; numbers may not**, because cross-references across `docs/`, `CLAUDE.md`, and `.claude/agents/` cite sections by
number, which makes a number a public identifier.

A number is extracted by splitting the heading on its first `.`:

- `## 5. Title` → `5`
- `### 5a. Title` → `5a`

**Valid number format:** a digit, followed by zero or more alphanumeric characters. Examples: `1`, `2a`, `5c`, `10b`, `0`.

### 2a. Level-2 and Level-3 Numbering

`##` sections use sequential integers from 1, with `0` reserved for the Quick Reference. `###` subsections prefix the parent number and add a
lowercase letter:

    ## 0. Quick Reference
    ## 1. First Major Topic
    ## 2. Second Major Topic
    ### 2a. First Subsection of 2
    ### 2b. Second Subsection of 2
    ## 3. Third Major Topic

Letters continue alphabetically (`3a` … `3z`, then `3aa` if ever needed). A `## 2a.`-style level-2 heading is legal but reserved for a
related-but-distinct grouping that does not warrant its own document.

### 2b. Forbidden Heading Patterns

These are rejected:

    ### 1.1 Title      ← ambiguous: the number reads as "1", colliding with parent ## 1
    ### 2.3 Title      ← same collision
    ### Title          ← unnumbered, so nothing can cite it
    ## Title           ← unnumbered, same problem

When a document needs to _show_ heading syntax, indent the sample by four spaces, as above. A literal column-1 `##` inside a code fence is still
parsed as a real section.

### 2c. Renumbering Is Atomic

**Renumbering a section is legal only in a commit that also updates every referrer** across `docs/`, `CLAUDE.md`, and `.claude/agents/`. A renumber
that lands without its referrers silently routes readers to the wrong rule, which is worse than a gap.

When a pass deletes sections, **leave the gap**: closing one is a self-contained commit of its own, never a side effect of an unrelated edit.

---

## 3. Section Title Guidelines

A title names the concept, pattern, or mechanism the section governs — not its role in the surrounding narrative. Target 3–8 words.

| Avoid | Prefer |
| --- | --- |
| `### Rules` | `### 3f. Barrel Export Rules and Constraints` |
| `### Setup` | `### 1a. Application Factory Setup and Configuration` |
| `### The Barrel Pattern` | `### 1a. Barrel Export and Cycle-Guard Pattern` |
| `### Domain Errors` | `### 1b. Domain Error Sentinels and HTTP Status Mapping` |
| `### Security headers` | `### 6b. Security-Header Middleware and Nonce Injection` |

Subsections under one parent should share a grammatical shape — all rules, or all patterns, not a mix. Consistency is what makes a `## 0.` block
scannable.

---

## 4. Frontmatter Requirements

Every `docs/` document opens with YAML frontmatter:

    ---
    title: Short Human-Readable Title
    description: "One sentence describing what this document governs."
    ---

<!-- rule:agent-guide-frontmatter-fields --> A field no tool reads and no reader acts on is drift waiting to happen — and both fields the sample
carries are read: the title and the description are what the catalogue lists a document by (§1). A third key is a per-directory setting of the
repository, never a choice one document makes.

**`audience` is the third field, and its value is `consumer` or `internal`.** Warden reads it from a library's documents and namespace READMEs.
When another repository installs the library, only a `consumer` document joins that repository's index, so an `internal` one never reaches a
consumer's search. A library that serves documents to its consumers requires the field on them. A repository that serves documents to no one
leaves it out.

### 4a. Title Field

Short (2–5 words), title-cased, matching the document's primary concern.

### 4b. Description Field

<!-- rule:agent-guide-description-length --> It is read by a human deciding whether to open the file, so it is one prose sentence saying what the
document governs, and the limit is what keeps it to one.

Good:

    description: "Barrel export rules, the import guard, and leaf-versus-integration classification for every namespace."

Avoid — a keyword dump reads as noise and dates badly:

    description: "barrel exports, export check, route map, bindings, CSP nonce, partial render, design tokens"

---

## 5. Cross-Reference Format

### 5a. Inter-Document Links

Reference another document by a **reference-style** relative link, with the section number when one applies, and define the destination at the foot
of the file:

```markdown
See [`ERROR_HANDLING.md`][eh-1] §1 for the Result primitive.

[eh-1]: ./ERROR_HANDLING.md#1-result-monad
```

<!-- rule:agent-guide-reference-style-links --> The block takes a single blank line before it. A path named nine
times in one file is nine places to correct when it moves and nine lines of prose carrying a directory path a reader did not ask for; a definition
makes it one of each. The prose line is shorter than the inline form it replaces.

**An id names its target, not its position** — the document's initials and the cited section, so `eh-1` is `ERROR_HANDLING.md` §1 and `sb-1g` is
`STORAGE_BINDINGS.md` §1g. A second citation of the same section reuses the id rather than minting another, which is what makes one definition per
target per file the natural outcome rather than a rule to remember.

**The destination carries the cited section's anchor, so a citation is one click from the rule it names.** The anchor is the target heading's GitHub
slug, computed from the live heading. Without it a reader following a citation into a four-hundred-line document lands at the top and hunts for the
section the citation already named.

<!-- rule:agent-guide-links-resolve --> A citation names a path, a section and a heading, and each rots on its own: a document moves, a section is
renumbered, a heading is reworded. A definition nothing uses and a `[id]` nothing defines are both silent, and both mean a link and the
prose around it have come apart.

**A two-letter `PREFIX §N` citation form is still not adopted here.** A prefix form is path-independent, so it survives a document moving between
directories where a relative link does not. It is declined for two reasons. A prefix form holds only if every prefix is unique across both
directories, and `docs/` differs per repository, so nothing shipped here can prove two documents are not claiming one prefix. And a prefix buys
path-independence at the cost of the thing the anchor delivers. Warden resolves a citation, so the objection that the corpus ships no resolver is
answered. But a relative reference link needs no resolver at all: it opens in any editor and any markdown viewer, and lands on the section, where a
prefix is inert for every reader not running one.

### 5b. Intra-Document Section References

Within one document, use the `§N` shorthand inline:

```markdown
The export validation rule (§3f) interacts with the barrel rules (§3a).
```

### 5c. No Document Register; Agents and the Review Skill Are Reconciled

**A governing document is not registered anywhere.** Warden indexes the corpus and serves it, so a document is found by asking a question —
registering it in a hand-maintained table would add a list that can disagree with the directory it describes, to solve a problem search already
solves (§1).

<!-- rule:agent-guide-agents-reconciled --> An agent named with no definition delegates to nothing, and one defined but never named is one no
reader is told exists. The check measures existence only: what an agent _does_ stays convention, enforced by the agent obeying its own stated
boundaries.

**A code review starts at the `warden-review` skill, and `CLAUDE.md` says so.** The skill is the entry point that reaches `CODE_REVIEW.md` through
the index — the blocking invariants, the tiered detection commands, the severity calibration — and holds a finding to the shape that document sets.
It ships to `.claude/skills/` by the same sync that writes the roster. So it is present in every repository and named in none of them unless
`CLAUDE.md` names it, which `warden sync --check` therefore requires. A review begun without it is a review against whatever the reviewing agent
happened to remember.

### 5d. Crossing the Governance Boundary

<!-- rule:agent-guide-governance-links-one-way --> A governance document is byte-identical across every repository that clones this corpus, so a
link into a repository's own `docs/` would resolve in one repo and dangle in the others.

An implementation document cites the portable rule it specialises and states only what is local to the repository. Where the canon is on disk the
citation may carry a relative link; where it is not, the name and the section are the whole citation (§6d):

    See `DOC.md` §N for the rule this section specialises.

Where a governance document cannot avoid naming a local artifact — a register, a schema, a config file — it **names the path in prose and does not
link it** (§8 is the standing case). Prose survives a repository that has not written that file yet; a link does not.

`warden sync --check` enforces the direction: it reports any markdown link in the canon whose target reaches into `docs/`. A boundary with nothing
checking it is the failure this corpus refuses, and the check is what makes this a gate step rather than a convention.

---

## 6. Document Size and Scope

### 6a. Size Targets and the Split-or-Cut Threshold

- **Target:** 200–600 lines.
- **Warn:** over 600 lines — review for a split or a cut.
- <!-- rule:agent-guide-size-limit --> **Fail:** past the warn band a document has outgrown one subject, so the docs check fails it rather than
  advising.

Split along a boundary the codebase already uses — a runtime tier, a namespace or layer, a lifecycle stage. Splitting a long document down the
middle produces two documents nobody can predict the contents of.

Prefer cutting to splitting. Most oversized documents are oversized because they restate things that live elsewhere (§8), not because they govern
too much.

**These bands govern the numbered documents — `docs/`, the canon and the numbered design corpus — not a `README.md`.** A README has no line limit:
its length tracks the number of tasks it teaches, never of symbols (§6c).

### 6b. Subsection Citability Test

**A `###` anchor exists to be cited, not to be long.** Length is not the test — being cited is. A three-line subsection that four other documents
link to is correctly sized; a forty-line subsection nothing references is a candidate for deletion.

Fold a subsection into its parent only when it is a true continuation of the parent's argument. A short subsection that merely mirrors source code
or another document is **deleted**, not merged — merging preserves the duplication and hides it.

### 6c. Decisions Versus Usage — the README Boundary

`docs/` owns **decisions and constraints**: what was chosen, what is forbidden, and why. The `README.md` beside a unit of source owns **usage and
examples**: how to call the thing, in what order, with what arguments.

**A usage sample in `docs/` is a defect unless it disambiguates a rule.** The carve-out is real and load-bearing — an exact field name, an exact
encoded output, or a flag whose default inverts the rule is clearer shown than described. A sample that would read equally well as "see the README"
is not disambiguating anything.

**A README teaches use, not workings.** It answers one question: how do I use this? Not what it does — the code says that. Not how it does it — that
is the implementation's business, and it changes. Not what is forbidden — the governing document owns that. Prose that does not, in some shape, help
a reader call the thing does not belong there.

So a README's sections are named for what a developer wants to _do_, not for the export list: a per-symbol catalogue repeats the signatures and goes
stale at the first change. Explain an options bag by the _choice_ the caller makes, never the field list, and a ruling by a link to its owner.

**A README is not where the comment budget's evictions go to live.** Prose deleted from a source file under `CODE_RULES.md` §5 is deleted, not
relocated: it failed the test of earning its place, and moving it to a different file does not change that. The routing table in `CODE_RULES.md` §5c
names the one home for each kind of rationale, and "the unit's `README.md`" appears there for consumer-facing usage only.

### 6d. The Canon Versus This Repository's Docs

A governing document lives in one of two places, and the test between them is one question: **would this sentence still be true in a sibling
repository of the same kind?**

| Home | Holds | Where it is |
| --- | --- | --- |
| The canon | Portable rules, postures, and boundaries | Warden, in the installed package — on disk only in the repository that houses warden |
| `docs/` | Local rulings | This repository, and only this one |
| A `README.md` beside the code | What that code does and how to use it (§6c) | Beside the barrel or module it describes |

A rule that names a real subpath, binding, table, or route belongs in `docs/` by construction, however principled it sounds. An inventory of them
belongs in no document, because the code owns it (§8). A rule that would survive being pasted into a different repository belongs in the canon.

**A local amendment to a canon rule is written in `docs/`**, because the canon is served from warden: a canon rule changes there and the change is
released everywhere at once.

**Cite a canon document by whatever resolves where the citation lives.** A repository reading the canon from the installed package cites it by name
and section — `CODE_RULES.md §5c` — because a path would dangle there. The repository that houses the canon on disk may link it relatively instead:
the link resolves, and the docs check holds the path against the file. Either way the name and the section are what the citation is; the path, where
one is written, is a convenience for the reader who can follow it.

### 6e. No Two Governing Documents Share a Filename

<!-- rule:agent-guide-unique-filename --> The name and the section _are_ the citation (§6d), so with two `TESTING.md` in reach, `TESTING.md §2a`
names two different rules, and no amount of tooling fixes that: the ambiguity is in the reader's head, not in the index.

**Uniqueness is per index, not global.** One repository's `ARCHITECTURE.md` and another's cost nothing while neither can see the other's documents.
What matters is the set one reader has in front of them at once — the canon they are subject to, this repository's own `docs/`, and the
consumer-facing documents of any library installed here.

**`canon/libs/X.md` and `canon/apps/X.md` are exempt**, and only those. A repository takes one kind or the other, so the two are never in one index
and no citation can mean both.

**The specialising side renames; the canon never does**, since every other repository cites the canon's name and a library's readers cite its own.

**Where the local document only restates the one it collides with, the answer is to delete it rather than to rename it.** A rename preserves a
second copy of a rule that already has a home, which §8's single-home rule forbids on its own.

A rename carries its inbound citations with it: link tables in `CLAUDE.md`, cross-references from sibling documents, and any committed query set
that names the old filename.

---

## 7. Quick Reference Convention

<!-- rule:agent-guide-quick-reference --> The map sits immediately after the opening blockquote, in document order, so a reader orients before
opening any section:

    ## 0. Quick Reference

    - §1 Topic One: what this section decides
    - §1a First Subsection: the specific rule it carries
    - §2 Topic Two: what this section decides

Each line orients; none restates. If a reader can act on the `## 0.` line without opening the section, the line has absorbed the section's content
and the duplication will drift. Add sections here as they are written. A stale map is worse than none: a reader following §1's fallback path trusts
it, and the gloss is also a ranked column in the knowledge index, so a stale one misdirects search as well.

---

## 8. Single Home Rule and the Source-of-Truth Register

**A rule lives in exactly one file. Everywhere else is a link.** When the content you are about to write already exists in another document, in
`CLAUDE.md`, or in a source file, cite it and stop. Prefer deleting a duplicate over syncing it.

**Never put in prose what drifts** — signatures, constant values, step counts, file inventories. Name the file that owns it; §9b is the count
half, held by the docs check.

<!-- rule:agent-guide-source-of-truth-register --> The register is a two-column table of _fact owned_ against _file that owns it_. A
source file named there is authoritative over any prose about it anywhere in `docs/` or `CLAUDE.md`, and a governing document contradicting one is
wrong by default.

The register is implementation, not governance — its rows name real paths — so this section carries the rule and not the rows (§5d). These
properties of a good row are routinely got wrong:

- **A row may name more than one file when the concern spans them.** Splitting policy from the matchers it decides on is more honest than
  naming an entry point and sending half of its readers to the wrong place.
- **A row may name a _data_ file as authoritative over prose.** Where a config declares a graph, a table, or a set, the governing document cites it
  and enumerates none of it — a second copy of a list is indistinguishable from an amendment the moment the two disagree.

<!-- rule:agent-guide-rule-in-register --> `RuleEntry`'s types and TSDoc own an entry's shape; its statement is a `shall` or a `shall not`, and a
rebuttable one keeps its `Default: … unless …` form with `should` (§8a). The prose opens the paragraph, list item or table cell arguing the rule
with `<!-- rule:<id> -->` and the rationale after it. Nothing else is declared: the marker's section is the rule's rationale, and the canon tree or
repository holding it the rule's scope. Warden serves each section with the statement in bold at its marker, so it reads whole. Canon rules live in
`warden/src/rules/canon/<tree>/<DOC>.ts`, a repository's own in its `config/rules.config.ts`. A finding names its rule by id, never by `§`, and an
id is permanent.

**A repository that keeps no `docs/` at all states the register's absence and why, in `CLAUDE.md`.** A repository whose position is that it holds no
governing prose of its own has nowhere to put the register, and growing a `docs/` for one file would contradict the position. What it owes the
reader instead is the substitution: which mechanism answers "who owns this fact" in place of the table — ordinarily that there is exactly one copy
to find, so `rg` answers it. For the same reason, any local ruling the canon requires be written in `docs/` is carried instead by whichever of two
homes fits it: a budgeted comment at the code it governs, or a `CLAUDE.md` line where the ruling is about the repository rather than about one file
(§6d, §10). Stating the absence is what makes it a decision rather than an omission.

### 8a. Normative Words

<!-- rule:agent-guide-normative-words --> One word per strength of obligation makes a rule readable the same way by a person and an agent, and
lets a check find the requirement in a sentence. The words and their meanings, from the `doc-standard` skill (`DOC-010`, `DOC-011`):

| Word | Meaning |
| --- | --- |
| `shall` | A mandatory requirement. |
| `shall not` | A prohibition. |
| `will` | A statement of fact or intent. It is not a requirement. |
| `should` | A goal or a recommendation: a Default rule, which a brief may rebut. |
| `may` | A permitted option. |

`must`, `need to`, `has to` and `is required` carry no meaning of their own here, so a requirement does not use them. A document cites this
section rather than defining the words again (§8).

---

## 9. Content That Rots

A governing document describes the current state of the system. It carries neither its history nor its inventory.

### 9a. No Dated or Ticketed Content

<!-- rule:agent-guide-no-history --> A rule that needs a date to make sense is not a rule yet. `CHANGELOG.md` and git history own the past; a
governing document owns only the present. A changelog note reads as `renamed from…`, `fixed by…` or `previously…`, and a date as `YYYY-MM-DD`.

### 9b. No Inventory Counts

<!-- rule:agent-guide-no-tally --> The reader needs the thing and what it is for; the tally is a second copy of a fact the code already owns, and it
is wrong as soon as one is added. §8 already forbids putting a step count or a file inventory into prose — this is that rule stated as the writer
meets it.

Forbidden: a spelled-out count standing in for the things counted — "five agents", "three runners", "the same seven flags", "Four namespaces sit
below the split" — and the "there are N" and "one of the N" constructions. Write the list, or name the file that owns it.

A number stays when it **is** the rule: a limit, a protocol or format constant, a version, a section number, an ordinal identifying one item, a
bound the reader supplies, or a closed set the document argues is closed ("exactly two", "one of exactly four things"). The test: would the
sentence be _wrong_ if the number changed, or merely _out of date_? Out of date means delete it.

---

## 10. `CLAUDE.md` — What Belongs In It

`CLAUDE.md` is loaded into every agent's context, on every task, before anything is asked. **The context window is finite, so a line stays only if
it earns its place.** This is the argument `CODE_RULES.md` §5 makes about a comment, one level up and with a larger bill: a `CLAUDE.md` line is read
on every turn in the repository rather than on every read of one file.

**What earns a line — the non-obvious** (`DOC-052` for an agent context file):

- A command not findable from `package.json`, or whose obvious spelling is wrong.
- A convention a competent reader would otherwise violate, because nothing in the tree signals it.
- A gotcha with a real cost — a thing that looks safe, is not, and fails in a way that is expensive to discover.
- <!-- rule:agent-guide-placement-recipe --> The placement rules for new code: the first question an agent asks, and one the tree cannot answer.

**What does not:**

- Anything a filename or a class name already says. A reader who can open the file does not need the line.
- Anything a linter, a type checker or the gate already enforces. A mechanically enforced rule needs no prose copy; the failure is the notice.
- Anything a governing document owns. §8 applies to `CLAUDE.md` exactly as it applies to `docs/`: carry the one-line imperative and the citation,
  never the rule's body.
- Generic engineering advice. "Write tests", "handle errors", "use meaningful names" — true everywhere, and therefore about nothing here.
- A table of governing documents: the catalogue is served (§1), and a hand-maintained list can disagree with it undetectably (§5c).

**A stale line is worse than an absent one.** An absent rule is looked up; a wrong one is believed and acted on. When a command, a path or a
convention changes, the `CLAUDE.md` line naming it changes in the same commit, or it is deleted.

[pl]: ./PLAIN_LANGUAGE.md
