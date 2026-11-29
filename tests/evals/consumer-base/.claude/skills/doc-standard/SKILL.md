---
name: doc-standard
description: >
  Use when writing, rewriting or reviewing technical development docs, specs, requirements, READMEs, runbooks or AGENTS.md files read by both humans and agents.
---

# Doc Standard (DOC v1)

Write documents that humans and agents read the same way: one meaning per sentence, verifiable rules, minimal text.

This standard combines four sources:

- Diátaxis: one document type per file.
- NASA Systems Engineering Handbook, Appendix C: shall/will/should, requirement checklists.
- EARS (Easy Approach to Requirements Syntax): sentence templates for behaviour.
- ASD-STE100 Simplified Technical English: sentence and word rules.

## Modes

- **Write**: Produce a new document that complies with all rules.
- **Review**: Check an existing document. Output a correction log (see Review output). Fix the text only if the user asks.
- **Rewrite**: Fix the document, then append the correction log.

If the user does not name a mode, use Write for new content and Rewrite for supplied text.

## Step 1: Classify the document (DOC-TYPE)

Before writing, choose exactly one type. If the content needs two types, split it into two files and link them.

| Type | Reader need | Contains | Excludes |
| --- | --- | --- | --- |
| Tutorial | Learn by doing | A guided path to one working result | Options, theory, edge cases |
| How-to | Do a task | Prerequisites, numbered steps, expected result | Concept explanations |
| Reference | Look up facts | Tables, parameters, rules with IDs, defaults | Instructions, opinions |
| Explanation | Understand why | Context, decisions, trade-offs, alternatives | Steps |

Specs, requirements and AGENTS.md files are Reference.

## Step 2: Apply the rules

### Structure

- **DOC-001** Put the conclusion, purpose or action first. Add detail after it.
- **DOC-002** Start every file with a 1-2 sentence purpose statement and the intended reader.
- **DOC-003** Use headings as labels a reader can scan. Keep headings under 8 words.
- **DOC-004** Keep one topic per section and one topic per paragraph. Use no more than 6 sentences in a paragraph.
- **DOC-005** Use a table for data that has more than one attribute. Use a numbered list for ordered steps.

### Normative language

- **DOC-010** Use these words with these meanings only. Define them at the top of any spec:
  - `shall` = mandatory requirement
  - `shall not` = prohibition
  - `will` = statement of fact or intent, not a requirement
  - `should` = goal or recommendation. Use it only in Reference docs, and only with this meaning.
  - `may` = permitted option
- **DOC-011** Do not use `must`, `need to`, `has to` or `is required` in requirements. Use `shall`.
- **DOC-012** Give each requirement a stable ID (for example `AUTH-004`). Never reuse a retired ID.
- **DOC-013** Write one requirement per sentence. Split sentences that join requirements with "and" or "or".
- **DOC-014** State WHAT is needed, not HOW to build it, unless the design is itself the constraint.
- **DOC-015** Make each requirement verifiable. Name the measure, threshold or observable result. Replace "fast", "user-friendly", "robust" and "as
  appropriate" with numbers or conditions.

### Behaviour (EARS templates)

- **DOC-020** Write behavioural requirements with one of these patterns:

| Pattern | Template |
| --- | --- |
| Ubiquitous | The `<system>` shall `<response>`. |
| Event-driven | When `<trigger>`, the `<system>` shall `<response>`. |
| State-driven | While `<state>`, the `<system>` shall `<response>`. |
| Unwanted behaviour | If `<unwanted condition>`, then the `<system>` shall `<response>`. |
| Optional feature | Where `<feature is included>`, the `<system>` shall `<response>`. |

- **DOC-021** Combine keywords in this order only: Where, While, When/If, then the system shall.
- **DOC-022** Name the system the same way in every requirement.

### Sentences (from STE)

- **DOC-030** Aim for no more than 20 words in a procedural sentence and 25 in a descriptive sentence. This is a review target, not a limit: keep a
  longer sentence when splitting it would lose a condition or an exception.
- **DOC-031** Write one instruction per sentence. Use the imperative: "Run the tests."
- **DOC-032** Put the condition before the command: "If the build fails, delete `dist/`."
- **DOC-033** Use active voice and simple tenses (present, simple past, simple future).
- **DOC-034** Keep articles (a, an, the) and "that". Do not write telegraphic text.
- **DOC-035** Do not stack more than 3 nouns in a row. Rewrite "database connection pool timeout setting" as "the timeout setting for the database
  connection pool".
- **DOC-036** Start each warning with the hazard or condition, then the command, then the consequence: "If you run this on production, data is
  deleted. Run it on staging only."

### Words

- **DOC-040** Use one term per concept across the whole document set. Do not use synonyms for variety.
- **DOC-041** Define each project term once, in a glossary or at first use. Link to the definition later.
- **DOC-042** Keep domain terms (idempotent, webhook, mutex). Do not simplify precise technical words.
- **DOC-043** Delete filler and claims of importance: "crucial", "robust", "seamless", "powerful", "simply", "just", "note that", "it is important
  to".
- **DOC-044** Do not hedge facts. Use "would", "might" or "could" only for real uncertainty, and say what is uncertain.
- **DOC-045** Write commands, paths, flags, identifiers and values in code format, exactly as they are typed.

### Minimalism and references

- **DOC-050** Apply the deletion test to every line. If removing it changes nothing a reader or agent does, delete it.
- **DOC-051** Link to sources, files and other docs. Do not copy their content. One fact has one home.
- **DOC-052** In agent context files (AGENTS.md, CLAUDE.md, skills), include only what the agent cannot discover from the code: build and test
  commands, non-obvious conventions, boundaries and known gotchas. Do not include repo overviews or directory tours.
- **DOC-053** Mark every unverified statement `TBD` or `TBR` (to be resolved) with an owner. Never fill gaps with plausible guesses.

## Step 3: Use the type template

**How-to**

```text
# <Verb> <object>
<One sentence: what this achieves and for whom.>

## Prerequisites
- <item>

## Steps
1. <Imperative instruction.>
   Expected result: <observable result>

## Troubleshooting
| Symptom | Cause | Action |
```

**Reference / spec**

```text
# <Component> specification
Purpose: <one sentence>. Reader: <role>.
Terms: shall = mandatory; will = fact; should = goal; may = option.

## Requirements
| ID | Requirement | Verification |
| --- | --- | --- |
| <PFX-001> | When <trigger>, the <system> shall <response>. | Test / Inspection / Analysis / Demo |

## Open items
| ID | Question | Owner |
```

**Explanation / decision record**

```text
# <Decision or concept>
Decision: <one sentence>.
Context: <the problem and constraints>.
Options considered: <option: trade-off>.
Consequences: <what changes, what it costs>.
```

**Agent context file (AGENTS.md)**

```text
# AGENTS.md
## Commands
- Build: `<cmd>`
- Test: `<cmd>`
## Rules
- <AGT-001> The agent shall <rule>.
## Boundaries
- The agent shall not <action> without approval.
## Gotchas
- If <condition>, <action>.
```

## Step 4: Check before delivery

Run this checklist on every requirement and section (adapted from NASA SE Handbook Appendix C):

- [ ] The file has one Diátaxis type.
- [ ] Each requirement uses `shall`, has an ID and has one verification method.
- [ ] Each requirement is a single thought, unambiguous, verifiable and free of implementation.
- [ ] No requirement conflicts with another one or duplicates it.
- [ ] Every sentence is within the word targets, or a longer one keeps a condition or exception that a split would lose.
- [ ] Every term has one meaning across the document set.
- [ ] No line fails the deletion test.
- [ ] Commands and paths are tested or marked `TBD`.

If a check fails, fix it before you deliver the document. If it cannot be fixed, list it under Open items.

## Review output

In Review or Rewrite mode, output a correction log:

```text
| # | Location | Rule | Original | Correction |
| --- | --- | --- | --- | --- |
| 1 | §2 line 4 | DOC-015 | "The API shall be fast." | "The API shall respond within 200 ms at p95." |

Summary: <n> corrections. By rule: DOC-030 ×<n>, DOC-040 ×<n> ...
```

Sort corrections by severity: normative errors (DOC-01x, DOC-02x) first, then structure, then sentences and words.

## In a warden repository

These amendments apply where warden governs the repository (it has `docs/`, the canon and a rule register):

- **Rule IDs.** DOC-012's IDs are the register's rule ids. An id is permanent and is never reused.
- **Where a rule lives.** A rule's statement lives in the register (`warden/src/rules/canon/<tree>/<DOC>.ts` or `config/rules.config.ts`). The prose
  carries the `<!-- rule:<id> -->` marker, which opens its block, and the rationale after it. Do not restate the statement in the prose.
- **Normative words.** `AGENT_GUIDE.md` §8a defines the DOC-010 words once. Cite it; do not define the words again in each document (DOC-051).
- **Form.** Where `AGENT_GUIDE.md` sets form (numbered sections, `## 0. Quick Reference`, frontmatter, the opening blockquote), form follows
  `AGENT_GUIDE.md`. The type template in Step 3 sets the order of the content inside that form.
- **Section numbers.** Keep section numbers stable. A renumbering updates every `§` citer in the same change (`AGENT_GUIDE.md` §2c).
- **Correction logs.** Write the Review or Rewrite correction log to `tmp/`, never into the repository. Under a review (`warden-review`, which
  cannot write), write no log: each prose finding goes in the `CODE_REVIEW.md` §1b report with its `DOC-` id.
- **Unverified claims.** DOC-053 does not apply to a committed document, which states only the current state (`AGENT_GUIDE.md` §9). An
  unverified claim goes to the log's Open items, never into the document as `TBD` or `TBR`.
- **Headings.** `AGENT_GUIDE.md` §3 governs heading length (3–8 words), not DOC-003. A heading that other files cite by anchor keeps its words
  unless every citer changes in the same edit (`AGENT_GUIDE.md` §2c).
- **Purpose and reader.** DOC-002 is met by the form, not by an extra line. In a numbered document, the opening blockquote carries the purpose
  and the reader, unless the doc that governs its tree rules that a purpose paragraph opens each file; then that paragraph does. In a README, the
  problem paragraph does (`AGENT_GUIDE.md` §6c).
- **Spelling.** DOC-040: the spelling is US: color, never the British form. The register rule `forge-spelling-us-color` holds it.
- **README length.** A namespace README has no line limit: its length tracks the tasks it teaches (`AGENT_GUIDE.md` §6a, §6c). The size bands
  govern the numbered documents only.

## Do not

- Do not change the technical meaning when you rewrite. If a rewrite could change meaning, flag it instead.
- Do not add sections, background or summaries that the reader did not need.
- Do not apply STE word limits to code blocks, tables of values or quoted error messages.
