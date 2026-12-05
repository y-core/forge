---
title: Governing Document Guide
description: "How docs/ documents are structured, numbered, sized, cross-referenced, split between governance and implementation, and kept free of duplication."
---

# Governing document guide

> This guide is the single home for the form of a document: a canon or `docs/` document, a `README.md`, an agent definition and a skill. It
> governs numbering, frontmatter, headings, the opening, size, cross-references, the shape of each kind of file, and where a rule is allowed to
> live. It does not govern any domain; every domain rule belongs to the document that owns it.
>
> Every canon and `docs/` document follows these rules: a repository's documentation check enforces what it can mechanically, and review enforces
> the rest.
>
> Reader: whoever writes or reviews one of those files, person or agent.
>
> Defers to: [`PLAIN_LANGUAGE.md`][pl] for the quality of the prose inside that form — whether a heading says what is beneath it, and whether the
> reader can act on what they find. The `doc-standard` skill applies it to a document. This guide decides that a `## 0. Quick Reference` exists;
> that one decides that it orients.

---

## 0. Quick Reference

- §1 Document access path: where the governing documents live, and how a section is cited
- §2 Section numbering convention: why numbers exist and what a parser accepts
- §2a Level-2 and level-3 numbering: `## N.` and `### Na.` mechanics
- §2b Forbidden heading patterns: dot-notation, unnumbered headings, column-1 samples
- §2c Renumbering is atomic: renumber only in a commit that fixes every referrer
- §3 Section title guidelines: sentence case, unique and complete, and the word band a numbered title keeps
- §4 Every document opens with frontmatter: the two mandatory fields, and the `audience` field a library sets
- §4a Writing the frontmatter title: 2–5 words, sentence case
- §4b Writing the frontmatter description: one prose sentence, ≤200 characters
- §5 How documents cite each other: link format, anchors, and the unregistered documents
- §5a Linking another document by reference: reference-style links, ids that name their target, and link text that names its destination
- §5b Intra-document section references: the `§N` shorthand
- §5c No document register, but agents are reconciled: every agent `CLAUDE.md` names exists, and every one defined is named
- §5d Crossing the governance boundary: which direction a link may run
- §6 Document size and scope: what belongs in a governing document at all
- §6a Size targets and the split-or-cut threshold: 200–600 target, 800 hard fail
- §6b Subsection citability test: a `###` exists to be cited, not to be long
- §6c Decisions versus usage — the README boundary: what a README holds, the shape it takes, and why it carries no ruling
- §6d The canon versus this repository's docs: portable rule or local fact
- §6e No two governing documents share a filename: per-index uniqueness, and which side renames
- §7 Quick Reference convention: one line per `##` and `###`
- §7a Opening blockquote — purpose, reader and deferrals: what follows the H1, in what order
- §8 Single home rule and the source-of-truth register: where each fact is allowed to live, and the rule register that holds a rule's sentence
- §8a Normative words and their meanings: the one definition of `shall`, `shall not`, `will`, `should` and `may`
- §9 Content that rots: the present state only — neither the history nor the inventory
- §9a No dated or ticketed content: no dates, task IDs, or changelog notes
- §9b No inventory counts: write the list or name its owner, never the tally
- §10 `CLAUDE.md` — what belongs in it: the non-obvious only, one line each, and nothing a document owns
- §11 Agent and skill definitions as documents: why a definition takes this guide's form, and cites the canon rather than copying it
- §11a Agent definition shape: the description, the section order, and where boundaries go
- §11b Skill definition shape: one H1, a `Use when` description, and numbered steps

---

## 1. Document access path

**The canon ships in the installed package under `warden/canon/`.** `shared/` binds every repository; `libs/` or `apps/` binds the repository's
declared kind. In a consuming repository that is `node_modules/@y-core/forge/warden/canon/`; in the repository that houses warden it is
`warden/canon/`. `warden/CATALOGUE.md` lists every canon document with its description.

**A repository's own governing documents are in its `docs/`**, and a namespace's usage is in the `README.md` beside its source.

**Never infer a rule.** Cite a section you have read, or say that no document covers the case and decide on the merits. An uncited rule is
unfalsifiable.

**Cite by document and section** — `CODE_RULES.md §5c`. Where a canon document and a repository document share a filename (§6e), name the corpus:
the register and `warden check` spell a section `canon:CODE_RULES.md#5c` or `project:docs/<DOC>.md#<section>`.

Reading a full document is legitimate when the whole document is the subject — a review pass, a rewrite, or a first encounter with an unfamiliar
domain.

---

## 2. Section numbering convention

**Titles may be reworded freely; numbers may not**, because cross-references across `docs/`, `CLAUDE.md`, and `.claude/agents/` cite sections by
number, which makes a number a public identifier.

A number is extracted by splitting the heading on its first `.`:

- `## 5. Title` → `5`
- `### 5a. Title` → `5a`

**Valid number format:** a digit, followed by zero or more alphanumeric characters. Examples: `1`, `2a`, `5c`, `10b`, `0`.

### 2a. Level-2 and level-3 numbering

`##` sections use sequential integers from 1, with `0` reserved for the Quick Reference. `###` subsections prefix the parent number and add a
lowercase letter:

    ## 0. Quick Reference
    ## 1. First major topic
    ## 2. Second major topic
    ### 2a. First subsection of 2
    ### 2b. Second subsection of 2
    ## 3. Third major topic

Letters continue alphabetically (`3a` … `3z`, then `3aa` if ever needed). A `## 2a.`-style level-2 heading is legal but reserved for a
related-but-distinct grouping that does not warrant its own document.

### 2b. Forbidden heading patterns

These are rejected:

    ### 1.1 Title      ← ambiguous: the number reads as "1", colliding with parent ## 1
    ### 2.3 Title      ← same collision
    ### Title          ← unnumbered, so nothing can cite it
    ## Title           ← unnumbered, same problem

When a document needs to _show_ heading syntax, indent the sample by four spaces, as above. A literal column-1 `##` inside a code fence is still
parsed as a real section.

### 2c. Renumbering is atomic

**Renumbering a section is legal only in a commit that also updates every referrer** across `docs/`, `CLAUDE.md`, and `.claude/agents/`. A renumber
that lands without its referrers silently routes readers to the wrong rule, which is worse than a gap.

When a pass deletes sections, **leave the gap**: closing one is a self-contained commit of its own, never a side effect of an unrelated edit.

---

## 3. Section title guidelines

A title names the concept, pattern, or mechanism the section governs — not its role in the surrounding narrative.

| Avoid | Prefer |
| --- | --- |
| `### Rules` | `### 3f. Barrel export rules and constraints` |
| `### Setup` | `### 1a. Application factory setup and configuration` |
| `### The Barrel Pattern` | `### 1a. Barrel export and cycle-guard pattern` |
| `### Domain Errors` | `### 1b. Domain error sentinels and HTTP status mapping` |
| `### Security headers` | `### 6b. Security-header middleware and nonce injection` |

<!-- rule:agent-guide-sentence-case-headings --> Case holds for every heading in a file this guide governs: a numbered document's, a README's, an
agent definition's and a skill's. Sentence case puts a capital on the first word, on a proper noun and on an acronym, and nowhere else, so it is
settled by one test rather than a list of minor words; code in backticks keeps the case it is typed in, and `## 0. Quick Reference` keeps its
spelling because the tooling matches it. Uniqueness is what lets an anchor name one place. Completeness is what lets a heading be read alone — in
the Quick Reference, in a search hit, in a table of contents — and still say what is beneath it, which `PLAIN_LANGUAGE.md` §4c argues for the prose.

<!-- rule:agent-guide-heading-length --> The band governs the title of a numbered section, its number not counted. Below three words a title is a
label that names a role (`Rules`, `Setup`) rather than a subject. Above eight it has become a sentence, and its Quick Reference line can only
repeat it. A title other files cite by anchor keeps its words until every citer changes in the same edit (§2c), so a cited title outside the band
is shortened only together with its citers.

Subsections under one parent should share a grammatical shape — all rules, or all patterns, not a mix. Consistency is what makes a `## 0.` block
scannable.

---

## 4. Every document opens with frontmatter

Every `docs/` document opens with YAML frontmatter:

    ---
    title: Short human-readable title
    description: "One sentence describing what this document governs."
    ---

<!-- rule:agent-guide-frontmatter-fields --> A field no tool reads and no reader acts on is drift waiting to happen — and both fields the sample
carries are read: the title and the description are what the catalog lists a document by (§1). A third key is a per-directory setting of the
repository, never a choice one document makes.

<!-- rule:agent-guide-audience-field --> **`audience` is the third field, and it says who a file is served to.** Warden reads it from a
library's documents and namespace READMEs. When another repository installs the library, only a `consumer` document is read as part of that
repository's governed corpus: citable from it, and held by its gate rows. An application ships documents to no one, so it leaves the key out.

| Value | Meaning |
| --- | --- |
| `consumer` | Served to consuming repositories: read, cited and held as part of the corpus of every repository that installs the library. |
| `internal` | For the library's own contributors: read in this repository and nowhere else. |

**The test is whether a developer in a consuming repository needs the file.** If they need it to use the library, or to stay within a rule the
library sets for them, it is `consumer`. If it matters only to someone changing the library itself — where code goes, how the gate runs, how a
release is cut — it is `internal`. A README for code that no consumer imports is `internal`.

### 4a. Writing the frontmatter title

Short (2–5 words), in sentence case (§3), matching the document's primary concern.

### 4b. Writing the frontmatter description

<!-- rule:agent-guide-description-length --> It is read by a human deciding whether to open the file, so it is one prose sentence saying what the
document governs, and the limit is what keeps it to one.

Good:

    description: "Barrel export rules, the import guard, and leaf-versus-integration classification for every namespace."

Avoid — a keyword dump reads as noise and dates badly:

    description: "barrel exports, export check, route map, bindings, CSP nonce, partial render, design tokens"

---

## 5. How documents cite each other

### 5a. Linking another document by reference

Reference another document by a **reference-style** relative link, with the section number when one applies, and define the destination at the foot
of the file:

```markdown
See [`ERROR_HANDLING.md`][eh-1] §1 for the Result primitive.

[eh-1]: ./ERROR_HANDLING.md#1-predictable-failures-return-a-result
```

<!-- rule:agent-guide-reference-style-links --> The block takes a single blank line before it. A path named nine
times in one file is nine places to correct when it moves and nine lines of prose carrying a directory path a reader did not ask for; a definition
makes it one of each. The prose line is shorter than the inline form it replaces.

<!-- rule:agent-guide-link-id-initials --> **An id names its target, not its position** — the document's initials and the cited section, so `eh-1`
is `ERROR_HANDLING.md` §1 and `sb-1g` is `STORAGE_BINDINGS.md` §1g. Initials belong to an upper-case filename. A lower-case file is named by its
name, any number prefix dropped, so `color` is `00-color.md`; and since every README shares one filename, a README is named by its directory, so
`http-readme` is `src/http/README.md`. A second citation of the same section reuses the id rather than minting another,
which is what makes one definition per target per file the natural outcome rather than a rule to remember.

**The destination carries the cited section's anchor, so a citation is one click from the rule it names.** The anchor is the target heading's GitHub
slug, computed from the live heading. Without it a reader following a citation into a four-hundred-line document lands at the top and hunts for the
section the citation already named.

<!-- rule:agent-guide-links-resolve --> A citation names a path, a section and a heading, and each rots on its own: a document moves, a section is
renumbered, a heading is reworded. A definition nothing uses and a `[id]` nothing defines are both silent, and both mean a link and the
prose around it have come apart.

<!-- rule:agent-guide-descriptive-link-text --> A reader scanning a page, and a screen reader listing its links, meet the link text without the
sentence around it. Then `here` or `this page` names nothing, and a raw URL names a host rather than a subject. In a citation the text is the
cited document's filename in backticks, as in the sample above; anywhere else it is the name of what the reader lands on.

**A two-letter `PREFIX §N` citation form is still not adopted here.** A prefix form is path-independent, so it survives a document moving between
directories where a relative link does not. It is declined for two reasons. A prefix form holds only if every prefix is unique across both
directories, and `docs/` differs per repository, so nothing shipped here can prove two documents are not claiming one prefix. And a prefix buys
path-independence at the cost of the thing the anchor delivers. Warden resolves a citation, so the objection that the corpus ships no resolver is
answered. But a relative reference link needs no resolver at all: it opens in any editor and any markdown viewer, and lands on the section, where a
prefix is inert for every reader not running one.

### 5b. Intra-document section references

Within one document, use the `§N` shorthand inline:

```markdown
The export validation rule (§3f) interacts with the barrel rules (§3a).
```

### 5c. No document register, but agents are reconciled

**A governing document is not registered anywhere.** The documents live in known directories (§1), so a hand-maintained table would be a second
list that can disagree with the directory it describes.

<!-- rule:agent-guide-agents-reconciled --> An agent named with no definition delegates to nothing, and one defined but never named is one no
reader is told exists. The check measures existence only: what an agent _does_ stays convention, enforced by the agent obeying its own stated
boundaries.

**A code review starts at the `warden-review` skill, and `CLAUDE.md` says so.** The skill is the entry point that reaches `CODE_REVIEW.md` —
the blocking invariants, the tiered detection commands, the severity calibration — and holds a finding to the shape that document sets. It ships
to `.claude/skills/` by the same sync that writes the roster. So it is present in every repository and named in none of them unless `CLAUDE.md`
names it, which `warden sync --check` therefore requires. A review begun without it is a review against whatever the reviewing agent
happened to remember.

### 5d. Crossing the governance boundary

<!-- rule:agent-guide-governance-links-one-way --> A governance document is byte-identical across every repository that clones this corpus, so a
link into a repository's own `docs/` would resolve in one repo and dangle in the others.

An implementation document cites the portable rule it specializes and states only what is local to the repository. Where the canon is on disk the
citation may carry a relative link; where it is not, the name and the section are the whole citation (§6d):

    See `DOC.md` §N for the rule this section specialises.

Where a governance document cannot avoid naming a local artifact — a register, a schema, a config file — it **names the path in prose and does not
link it** (§8 is the standing case). Prose survives a repository that has not written that file yet; a link does not.

`warden sync --check` enforces the direction: it reports any markdown link in the canon whose target reaches into `docs/`. A boundary with nothing
checking it is the failure this corpus refuses, and the check is what makes this a gate step rather than a convention.

---

## 6. Document size and scope

### 6a. Size targets and the split-or-cut threshold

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

### 6b. Subsection citability test

**A `###` anchor exists to be cited, not to be long.** Length is not the test — being cited is. A three-line subsection that four other documents
link to is correctly sized; a forty-line subsection nothing references is a candidate for deletion.

Fold a subsection into its parent only when it is a true continuation of the parent's argument. A short subsection that merely mirrors source code
or another document is **deleted**, not merged — merging preserves the duplication and hides it.

### 6c. Decisions versus usage — the README boundary

`docs/` owns **decisions and constraints**: what was chosen, what is forbidden, and why. The `README.md` beside a unit of source owns **usage and
examples**: how to call the thing, in what order, with what arguments.

**A usage sample in `docs/` is a defect unless it disambiguates a rule.** The carve-out is real and load-bearing — an exact field name, an exact
encoded output, or a flag whose default inverts the rule is clearer shown than described. A sample that would read equally well as "see the README"
is not disambiguating anything.

**A README teaches use, not workings.** It answers one question: how do I use this? Not what it does — the code says that. Not how it does it — that
is the implementation's business, and it changes. Not what is forbidden — the governing document owns that, without exception: where the reader
must stay within a rule, the README links the section that holds it and states none of it. Prose that does not, in some shape, help a reader call
the thing does not belong there.

<!-- rule:agent-guide-readme-shape --> The shape follows the order a developer arrives in: what is this for, how do I bring it in, does it work,
how do I do my particular thing, what will bite me, and where do I go next. A README is read cold, from a search hit or a link, so each part sits
where that reader looks for it:

1. **Opening.** A paragraph naming the problem the code solves, written to the reader as "you", then the import line from the subpath the
   heading names. A CLI README has no import line.
2. **`## Getting started`.** The common case in one block that runs as written. A CLI README's block is the command most readers run first.
3. **Body.** One section for each thing a developer wants to do, named for that task and never for a symbol. No table repeats a signature or
   a command's `--help`: the source, the LSP and the command serve those, and a copy goes stale at the first change. An options bag is explained
   by the _choice_ the caller makes, never by its field list.
4. **Closing.** `## Gotchas` when there are any, then `## See also`, which every README carries: the governing sections that rule on the code,
   and the READMEs beside it.

**A README on a container with no import of its own routes instead.** It keeps the opening paragraph and the closing, has no import line and no
`## Getting started`, and its body gives each child a line that links the child's README and says when a developer reaches for it.

**A README is not where the comment budget's evictions go to live.** Prose deleted from a source file under `CODE_RULES.md` §5 is deleted, not
relocated: it failed the test of earning its place, and moving it to a different file does not change that. The routing table in `CODE_RULES.md` §5c
names the one home for each kind of rationale, and "the unit's `README.md`" appears there for consumer-facing usage only.

### 6d. The canon versus this repository's docs

A governing document lives in one of two places, and the test between them is one question: **would this sentence still be true in a sibling
repository of the same kind?**

| Home | Holds | Where it is |
| --- | --- | --- |
| The canon | Portable rules, postures, and boundaries | Warden, in the installed package — on disk only in the repository that houses warden |
| `docs/` | Local rulings | This repository, and only this one |
| A `README.md` beside the code | What that code does and how to use it (§6c) | Beside the barrel or module it describes |

A rule that names a real subpath, binding, table, or route belongs in `docs/` by construction, however principled it sounds. An inventory of them
belongs in no document, because the code owns it (§8). A rule that would survive being pasted into a different repository belongs in the canon.

**A local amendment to a canon rule is written in `docs/`**, because the canon ships in the installed package: a canon rule changes there and
the change is released everywhere at once.

**Cite a canon document by whatever resolves where the citation lives.** A repository reading the canon from the installed package cites it by name
and section — `CODE_RULES.md §5c` — because a path would dangle there. The repository that houses the canon on disk may link it relatively instead:
the link resolves, and the docs check holds the path against the file. Either way the name and the section are what the citation is; the path, where
one is written, is a convenience for the reader who can follow it.

### 6e. No two governing documents share a filename

<!-- rule:agent-guide-unique-filename --> The name and the section _are_ the citation (§6d), so with two `TESTING.md` in reach, `TESTING.md §2a`
names two different rules, and no amount of tooling fixes that: the ambiguity is in the reader's head, not in the index.

**Uniqueness is per index, not global.** One repository's `ARCHITECTURE.md` and another's cost nothing while neither can see the other's documents.
What matters is the set one reader has in front of them at once — the canon they are subject to, this repository's own `docs/`, and the
consumer-facing documents of any library installed here.

**`canon/libs/X.md` and `canon/apps/X.md` are exempt**, and only those. A repository takes one kind or the other, so the two are never in one index
and no citation can mean both.

**The specializing side renames; the canon never does**, since every other repository cites the canon's name and a library's readers cite its own.

**Where the local document only restates the one it collides with, the answer is to delete it rather than to rename it.** A rename preserves a
second copy of a rule that already has a home, which §8's single-home rule forbids on its own.

A rename carries its inbound citations with it: link tables in `CLAUDE.md` and cross-references from sibling documents.

---

## 7. Quick Reference convention

<!-- rule:agent-guide-quick-reference --> The map sits immediately after the opening blockquote, in document order, so a reader orients before
opening any section:

    ## 0. Quick Reference

    - §1 Topic one: what this section decides
    - §1a First subsection: the specific rule it carries
    - §2 Topic two: what this section decides

Each line orients; none restates. If a reader can act on the `## 0.` line without opening the section, the line has absorbed the section's content
and the duplication will drift. Add sections here as they are written. A stale map is worse than none: a reader trusts it.

### 7a. Opening blockquote — purpose, reader and deferrals

<!-- rule:agent-guide-opening-blockquote --> The first thing after the H1 is what a reader uses to decide whether this is the document they need,
so it answers that before anything else. It holds these parts, always in this order, so a reader and a check find each in the same place:

1. **The purpose**: what the document governs, and what it leaves to others, in a sentence or two.
2. **`Reader:`**: who arrives at the document, and with what question (`PLAIN_LANGUAGE.md` §3a).
3. **`Defers to:`**: the documents that own what this one does not, each cited with the section where one applies. A document that defers to
   none leaves the line out.

Each part is its own paragraph of the one blockquote, and the two labels are spelled exactly as above. The `doc-standard` skill's `DOC-002` is
met here, not by an extra line. The `## 0. Quick Reference` follows (§7).

A tree whose governing document rules that a plain purpose paragraph opens each file — a corpus whose files are read one at a time, out of order —
follows that ruling instead, and the paragraph names the reader.

---

## 8. Single home rule and the source-of-truth register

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
repository holding it the rule's scope. `warden rules` prints each id with its statement, which is where a reader of the file finds the rule.
Canon rules live in `warden/src/rules/canon/<tree>/<DOC>.ts`, a repository's own in its `config/rules.config.ts`. A finding names its rule by id,
never by `§`, and an id is permanent.

**A repository that keeps no `docs/` at all states the register's absence and why, in `CLAUDE.md`.** A repository whose position is that it holds no
governing prose of its own has nowhere to put the register, and growing a `docs/` for one file would contradict the position. What it owes the
reader instead is the substitution: which mechanism answers "who owns this fact" in place of the table — ordinarily that there is exactly one copy
to find, so `rg` answers it. For the same reason, any local ruling the canon requires be written in `docs/` is carried instead by whichever of two
homes fits it: a budgeted comment at the code it governs, or a `CLAUDE.md` line where the ruling is about the repository rather than about one file
(§6d, §10). Stating the absence is what makes it a decision rather than an omission.

### 8a. Normative words and their meanings

<!-- rule:agent-guide-normative-words --> One word per strength of obligation makes a rule readable the same way by a person and an agent, and
lets a check find the requirement in a sentence. This table is the only definition of the words: the `doc-standard` skill's `DOC-010` and
`DOC-011` defer to it, and so does every other document and skill.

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

## 9. Content that rots

A governing document describes the current state of the system. It carries neither its history nor its inventory.

### 9a. No dated or ticketed content

<!-- rule:agent-guide-no-history --> A rule that needs a date to make sense is not a rule yet. `CHANGELOG.md` and git history own the past; a
governing document owns only the present. A changelog note reads as `renamed from…`, `fixed by…` or `previously…`, and a date as `YYYY-MM-DD`.

### 9b. No inventory counts

<!-- rule:agent-guide-no-tally --> The reader needs the thing and what it is for; the tally is a second copy of a fact the code already owns, and it
is wrong as soon as one is added. §8 already forbids putting a step count or a file inventory into prose — this is that rule stated as the writer
meets it.

Forbidden: a spelled-out count standing in for the things counted — "five agents", "three runners", "the same seven flags", "Four namespaces sit
below the split" — and the "there are N" and "one of the N" constructions. Write the list, or name the file that owns it.

A number stays when it **is** the rule: a limit, a protocol or format constant, a version, a section number, an ordinal identifying one item, a
bound the reader supplies, or a closed set the document argues is closed ("exactly two", "one of exactly four things"). The test: would the
sentence be _wrong_ if the number changed, or merely _out of date_? Out of date means delete it.

---

## 10. `CLAUDE.md` — what belongs in it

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
- A table of governing documents: the documents live in known directories (§1), and a hand-maintained list can disagree with it undetectably (§5c).

**A stale line is worse than an absent one.** An absent rule is looked up; a wrong one is believed and acted on. When a command, a path or a
convention changes, the `CLAUDE.md` line naming it changes in the same commit, or it is deleted.

---

## 11. Agent and skill definitions as documents

An agent definition under `.claude/agents/` and a skill under `.claude/skills/` are documents an agent loads and then acts on, so this guide
governs their form as it governs a governing document's. They are not numbered and carry no Quick Reference: an agent reads a definition whole,
start to end, on every dispatch.

<!-- rule:agent-guide-agent-skill-shape --> A definition is read at two moments, and its shape serves both. Before dispatch, the caller sees only
the frontmatter `description`, and picks an agent or a skill by matching it against the request. After dispatch, the agent reads the body cold
and acts on it, with nothing but the brief beside it. A fixed shape puts what decides dispatch where the caller looks, and what limits the agent
where it looks last before acting.

**A definition cites the canon and never restates it** (§8). A definition that copies a rule carries a second copy that the canon's next change
leaves wrong in every repository that synced it. Its headings are in sentence case (§3).

### 11a. Agent definition shape

- **The `description`** is a sentence naming the role, then a `Not for…` sentence naming the nearest work the agent does not take, then the
  examples of when to dispatch it. The `Not for…` sentence is what stops a caller choosing it for a neighbor's job.
- **The body runs in a fixed order.** First the role opening: a paragraph, under no heading, on what the agent is for. Then the body: one `##`
  section per concern the agent works through. Then `## Boundaries`. Last, `## Return format`, or `## Verdict format` for an agent that judges.
- **There is no H1.** The frontmatter `name` is the title.
- **Every boundary is under `## Boundaries`**, never in a paragraph after the return block. An agent reads the return format as the end of its
  instructions, so a limit placed after it is read as an afterthought, or not at all.

### 11b. Skill definition shape

- **One H1**, naming the skill as a reader says it.
- **The `description` starts with `Use when`**, then names the situation that should trigger the skill. A skill is chosen among every skill
  installed by that one sentence, so the trigger leads it.
- **The procedure is numbered steps.** Where the procedure branches — by mode, by outcome — each branch is a `##` heading, never a bold line: a
  heading is in the outline and can be cited, and a bold line is neither.

[pl]: ./PLAIN_LANGUAGE.md
