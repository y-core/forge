---
title: Governing Document Guide
description: "How docs/ documents are structured, numbered, sized, cross-referenced, split between governance and implementation, and kept free of duplication."
defers:
  - warden/canon/shared/PLAIN_LANGUAGE.md
---

# Governing document guide

## 1. Document access path

**The canon ships under `warden/canon/`**: `shared/` binds every repository, and `libs/` or `apps/` binds the repository's declared kind. A
consuming repository reads it at `node_modules/@y-core/forge/warden/canon/`, and `warden/CATALOGUE.md` lists it. A repository's own rulings are in
its `docs/`, and a unit's usage is in the `README.md` beside it.

**Never infer a rule.** Cite a section you have read, or say that no document covers the case and decide on the merits.

**Cite by document and section**, as in `CODE_RULES.md §5c`. Where a canon and a repository document share a filename, the register and
`warden check` name the corpus: `canon:CODE_RULES.md#5c` or `project:docs/<DOC>.md#<section>`.

## 2. Section numbering convention

**A section number is a public identifier**, because other documents, `CLAUDE.md` and the agent definitions cite by number; a title may be reworded
freely. A `##` section takes an integer (`## 5. Title`), and a `###` subsection adds a lowercase letter (`### 5a. Title`). A dotted number such as
`### 1.1` collides with its parent, and an unnumbered heading cannot be cited. A document that shows heading syntax indents the sample by four
spaces, since a column-1 `##` in a fence still parses as a section.

### 2c. Renumbering is atomic

**A renumber lands in the same commit as every referrer it moves**, because a stale number routes a reader to the wrong rule silently. A deleted
section leaves a gap, and closing it is a commit of its own.

## 3. Section title guidelines

A title names the concept or mechanism the section governs, never its role in the document: `### 1b. Domain error sentinels and HTTP status
mapping`, not `### Errors`.

<!-- rule:agent-guide-sentence-case-headings --> Sentence case needs one test rather than a list of minor words, and a unique heading is what lets
an anchor name one place. Code in backticks keeps its typed case. The rule covers every heading in a document, a README, an agent definition and a
skill.

<!-- rule:agent-guide-heading-length --> Below the band a title is a label (`Rules`, `Setup`); above it, the title has become a sentence. A title
other files cite by anchor changes only together with its citers (§2c).

## 4. Every document opens with frontmatter

The frontmatter holds `title`, `description`, `defers:` where the document leaves a subject to others (§7a), and in a
library `audience`.

<!-- rule:agent-guide-frontmatter-fields --> The catalog lists a document by its title and description, so both are read. Any further key is a
per-directory setting of the repository, never one document's choice.

<!-- rule:agent-guide-description-length --> A reader decides from the description whether to open the file, so it is one prose sentence saying
what the document governs, never a keyword list.

<!-- rule:agent-guide-audience-field --> Warden reads `audience` from a library's documents and READMEs, and a consuming repository reads only the
`consumer` ones as part of its corpus. The test is whether a developer in a consuming repository needs the file to use the library or to stay
within a rule it sets. A file that matters only to someone changing the library is `internal`. An application ships documents to no one and
leaves the key out.

## 5. How documents cite each other

### 5a. Linking another document

A citation names the document and section, and carries a relative link where the target is on disk. An inline link is allowed, and its
destination carries the section's GitHub anchor, so the reader lands on the rule rather than at the top of the file.
Prefer the section inside the link text, so the text reads `DOC.md §N`; a `§N` written just after the link resolves too.

<!-- rule:agent-guide-reference-style-links --> A file that defines its links reference-style keeps the definitions in one sorted block at its foot,
so a moved path is corrected once.

<!-- rule:agent-guide-link-id-initials --> A reference id names its target rather than its position: `eh-1` is `ERROR_HANDLING.md` §1, and
`http-readme` is `src/http/README.md`. A second citation of the same section reuses the id.

<!-- rule:agent-guide-links-resolve --> A path, a section number and a heading each rot on their own, and a dangling link fails silently.

<!-- rule:agent-guide-descriptive-link-text --> A screen reader lists links without their sentences. In a citation the text is the cited
filename in backticks; elsewhere it is the name of the page the reader lands on.

Within one document, cite a section as `§2c`.

### 5c. No document register, but agents are reconciled

**No table lists the governing documents**: they live in known directories (§1), and a second list would drift from them.

<!-- rule:agent-guide-agents-reconciled --> An agent named with no definition delegates to nothing, and one defined but never named is one no
reader knows exists. The check measures existence only.

**`CLAUDE.md` names the `warden-review` skill as where a code review starts**, and `warden sync --check` requires it. The skill reaches
`CODE_REVIEW.md`, so a review without it runs on whatever the reviewer remembered.

### 5d. Crossing the governance boundary

<!-- rule:agent-guide-governance-links-one-way --> The canon is byte-identical in every repository, so a link from it into one repository's files
resolves there and dangles everywhere else. Where the canon must name a local artifact, such as the register, it names the path in prose. An
implementation document cites the canon rule it specializes and states only what is local.

## 6. Document size and scope

### 6a. Size limits and the split-or-cut choice

Size is counted in wrapped lines, table rows included. A numbered document has one band and a README one per published subpath. `warden rules`
prints each limit, and `warden/src/checks/docs-brevity.ts` owns the warning thresholds.

<!-- rule:agent-guide-size-limit --> Past the band a document has outgrown one subject, or it restates what lives elsewhere (§8). Prefer cutting to
splitting: delete what a test, the register, a README or a type already holds, and a subsection nothing cites. A split follows a boundary the code
already has, such as a namespace or a lifecycle stage.

### 6b. Sentence, paragraph and cell limits

<!-- rule:agent-guide-prose-limits --> Sentence, paragraph and table-cell limits keep each fact short enough to read cold. They apply to
documents, READMEs and the canon; `warden rules` prints them, and `warden/src/checks/docs-brevity.ts` owns the warning thresholds.

### 6c. Decisions versus usage — the README boundary

<!-- rule:agent-guide-readme-states-no-rule --> **`docs/` and the canon own decisions; a `README.md` owns usage.** A README answers how to use
the code: never how it works, and never what is forbidden. It states no rule, so it carries no `shall` and no rule marker. Where its reader must
stay within a rule, it links the section.

A usage sample in a governing document is a defect unless it disambiguates the rule, such as an exact field name or encoded output.

<!-- rule:agent-guide-readme-shape --> The shape follows the order a developer arrives in: what it is, how to import it, does it work, how to do a
task, what bites, where next. A body section is named for a task, never a symbol. No table copies a signature or `--help`, which the
source and the LSP already serve. A CLI README has no import line.

A container README with no import of its own routes instead: the opening, one line per child linking its README, and the closing. Prose evicted
from source under `CODE_RULES.md` §5 is deleted, never moved into a README.

### 6d. The canon versus this repository's docs

**The test is whether the sentence stays true in a sibling repository of the same kind.** A portable rule belongs in the canon. A rule naming a
real subpath, binding, table or route belongs in `docs/`, and an inventory of them belongs in the code (§8). A local amendment to a canon rule goes
in `docs/`, because a change to the canon is released to every repository at once. A consuming repository cites the canon by name and section,
since a path would dangle there.

### 6e. No two governing documents share a filename

<!-- rule:agent-guide-unique-filename --> The name and section are the citation, so two `TESTING.md` in one reader's reach make `TESTING.md §2a`
ambiguous. Uniqueness is per index: the canon a repository obeys, its `docs/`, and its installed libraries' `consumer` documents. The specializing
side renames, never the canon, and a local document that only restates the canon is deleted instead.

## 7. The document opening

**After the frontmatter comes the H1, then the first numbered section.** There is no Quick Reference, no `Reader:` line and no `> Owns…`
blockquote.

<!-- rule:agent-guide-quick-reference --> An agent finds a section by grepping headings, and a map of them is a second copy that drifts. A heading
that says what is beneath it (`PLAIN_LANGUAGE.md` §4c) does the map's job.

<!-- rule:agent-guide-opening-blockquote --> The description already says what the document governs, so an opening restating it is the first
duplicate a reader meets. An opening paragraph stays only where it carries a ruling of its own.

### 7a. The defers list

`defers:` is a frontmatter list of repo-relative paths to the documents that own what this one does not. The warden index reads it, and a document
that defers to none leaves the key out.

## 8. Single home rule and the source-of-truth register

**A fact lives in exactly one file, and everywhere else links to it.** Prefer deleting a duplicate to syncing it.

| The fact | Its one home |
| --- | --- |
| A rule | the register entry's statement, with its detector |
| Behavior: what throws, a status, an order of checks | a test that asserts it, or the thrown message |
| How to call something | the unit's README |
| A symbol's contract | its TSDoc |
| A design decision | the governing document: the ruling and one reason |

A signature, constant, step count or file list never goes in prose; name the file that owns it.

<!-- rule:agent-guide-no-shared-runs --> A repeated passage is the one-home rule broken in place, so `warden:duplicates` reads a shared run of
words as one, across documents, READMEs, the canon and the changelog's unreleased section. `warden/src/gate/shared-runs.ts` owns its length.

<!-- rule:agent-guide-unreleased-bullet-length --> A changelog entry says what changed and what a consumer does about it; the detail lives in the
document it links.

<!-- rule:agent-guide-tsdoc-restates-name --> A TSDoc line that repeats its name costs a line and tells the reader nothing the signature did not.

<!-- rule:agent-guide-source-of-truth-register --> The register pairs each fact that would drift with the file that owns it, and a governing
document contradicting a named file is wrong by default. A row may name several files, or a data file, when the concern spans them. The canon
carries the rule and never the rows (§5d).

<!-- rule:agent-guide-rule-in-register --> A copy of the statement in prose drifts at the next edit, so the prose argues the rule and `warden rules`
prints it. The marker opens the paragraph, list item or cell that argues it, and its section is the rule's rationale. Canon rules live in
`warden/src/rules/canon/<tree>/<DOC>.ts`, a repository's own in `config/rules.config.ts`. A finding cites a rule by id, and an id is permanent.

A repository with no `docs/` states in `CLAUDE.md` that it keeps no register, and why. Its local rulings go in a budgeted comment at the code, or
a `CLAUDE.md` line when the ruling is about the repository. A record the canon asks a repository to keep goes in its `docs/`, or in
`CLAUDE.md` when it has none.

### 8a. Normative words and their meanings

<!-- rule:agent-guide-normative-words --> One word per strength of obligation reads the same to a person and an agent, and lets a check find the
requirement. This table is the only definition; every document and skill cites it.

| Word | Meaning |
| --- | --- |
| `shall` | A mandatory requirement. |
| `shall not` | A prohibition. |
| `will` | A statement of fact or intent, not a requirement. |
| `should` | A goal or recommendation: a Default rule, which a brief may rebut. |
| `may` | A permitted option. |

`must`, `need to`, `has to` and `is required` carry no meaning here.

## 9. Content that rots

A governing document states the present only.

### 9a. No dated or ticketed content

<!-- rule:agent-guide-no-history --> `CHANGELOG.md` and git own the past. A rule that needs a date to make sense is not yet a rule, and a note such
as `renamed from…` or `previously…` is history.

### 9b. No inventory counts

<!-- rule:agent-guide-no-tally --> A tally such as "five agents" is a second copy of what the code owns, and it is wrong at the next addition.
Write the list or name its owner. A number stays when it is the rule: a limit, a format constant, a version, an ordinal, or a set the document
argues is closed. The test is whether a changed number makes the sentence wrong or merely out of date.

## 10. `CLAUDE.md` — what belongs in it

**`CLAUDE.md` is loaded on every turn, so a line stays only if it earns that cost.** A line earns it when it is non-obvious:

- a command missing from `package.json`, or whose obvious spelling is wrong;
- a convention nothing in the tree signals;
- a gotcha that looks safe and fails expensively;
- <!-- rule:agent-guide-placement-recipe --> where new code goes, the first question an agent asks and one the tree cannot answer.

Nothing a filename, a linter or the gate already says belongs there, nor generic advice, nor a list of documents. A governing document's rule
appears as a one-line imperative and its citation. A stale line is worse than none, because it is believed, so it changes or goes in the commit
that changes its subject.

## 11. Agent and skill definitions as documents

An agent definition under `.claude/agents/` and a skill under `.claude/skills/` take this guide's form, except that neither is numbered: an agent
reads its definition whole on every dispatch. A definition cites the canon and never restates it (§8), since a copy goes stale in every
repository that synced it.

<!-- rule:agent-guide-agent-skill-shape --> The caller picks a definition by its frontmatter `description` alone, and the agent reads its
limits last before acting, so the shape puts each where that reader looks.

### 11a. Agent definition shape

- **The `description`** names the role, then a `Not for…` sentence naming the nearest work it does not take, then examples of dispatch.
- **The body has no H1**, because the frontmatter `name` is the title. It opens with an unheaded role paragraph, then one `##` per concern.
- **Every boundary sits under `## Boundaries`**, before the return format, because an agent reads that format as the end of its instructions.

### 11b. Skill definition shape

- **One H1** names the skill as a reader says it.
- **The `description` leads with the trigger**, since it alone decides which installed skill runs.
- **The procedure is numbered steps**, and each branch is a `##` heading, which can be cited where a bold line cannot.
