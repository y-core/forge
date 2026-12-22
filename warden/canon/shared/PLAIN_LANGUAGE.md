---
title: Plain Language
description: "House deltas over the Google developer documentation style guide, the fleet word list, and what an agent says to a person: length, narration and corrections."
defers:
  - warden/canon/shared/AGENT_GUIDE.md
---

# Plain language

## 1. Surfaces this document governs

**This document governs the plainness of prose**: the canon, `docs/`, `CLAUDE.md`, READMEs, agent and skill definitions, CLI help and error text,
and what an agent says to a person. The [Google developer documentation style guide](https://developers.google.com/style) decides anything not
stated here.

| Not governed here | Owner |
| --- | --- |
| Document form: numbering, frontmatter, size, citations | `AGENT_GUIDE.md` |
| Source comments, which this document never licenses | `CODE_RULES.md` §5 |
| Agent-to-agent reports | each agent's `## Return format` |
| The shape of a review finding | `CODE_REVIEW.md` §1b |

The `doc-standard` skill applies these principles to a document, and a prose finding cites the `DOC-` id it breaks. No check measures plainness,
because a readability score would reward the shortening that strips caveats; review and the repeated question (§6) hold it instead.

## 3. Relevant — readers get what they need

### 3a. Identify the reader

**A governing document's reader is an agent or engineer mid-task**, with the code in view and one question: may I do this here? They need the
ruling, its reason and where it stops. **A response's reader is the person who asked**, who holds their request and nothing else: not your tool
output, file listing or reasoning. Design the text around the reader's question, not the author's purpose.

### 3b. Reading context and cost

A response is read once, in a scrolling pane, by someone doing something else. A document is reached by search, landing mid-file, so each section
reads cold. Spend words where being wrong costs most: a destructive command earns more care than a naming note.

### 3d. Select content, and select it ethically

**Leave out what the reader does not need** (`DOC-050`); irrelevant content dilutes what matters. Brevity never hides what they need:

- **A failing check is named as failing**, with what failed. "Mostly green" is no verdict.
- **A skipped step is named as skipped.**
- **A part of the request not delivered is stated with its reason** (`AGENT_WORKFLOW.md` §1a).
- **A caveat that changes the reader's next action stays**, since compressing it away is worse than the verbosity it fixes.

## 4. Findable — readers can locate it

### 4a. Order by the reader's logic

**A governing section gives the ruling, then the reason, then the boundary**, never the history that produced it. **A report gives the outcome
first**: did it work, what changed, what the reader decides, what was not done. **A risk comes before the command it qualifies** (`DOC-036`).

### 4c. Headings that say what is beneath them

**A heading is a promise about its contents** (`DOC-003`), because headings are what an agent greps: `### 2b. When a guard may be skipped`, never
`### 2b. Notes`. In a response, the first sentence is what the reader scans, so it carries the answer.

### 4d. Information design in plain text

- **Write `file.ts:88` for anything the reader will open.**
- **Use a device only when it works**: a one-column table, a one-item list or a heading over two sentences is decoration. Bold marks the clause
  that carries the ruling.
- **Put background, alternatives and edge cases after the main point**, or leave them out, so an outcome and an incidental note never compete.

## 5. Understandable — readers can follow it

- **Keep the precise term** (`DOC-042`): the reader knows _idempotent_, _isolate_ and _fail-closed_. Explain a new term once; never approximate it.
- **Name who acts, in what order and under what condition** (`DOC-033`). The passive stays where the actor is unknown.
- **Keep the condition, the exception and the consequence**, which a word-count target removes first. Delete empty openers and stacked hedges.
- **State the relation between paragraphs**: _because_, _however_, _if_. When it is "and also", one of them is unnecessary.
- **State it once, plainly**, with neither ceremony nor cheer.

## 6. Usable — readers can act on it

**The house test: could the reader act on this without asking a follow-up question?** The author is the worst judge, so prefer the concrete: a
named file, an exact command, a failing case. A follow-up the text left the reader to ask is a defect in the text, and a rule that is
repeatedly misapplied failed a principle above. Find which one before rewording.

## 8. Response length and proportion

**Length tracks substance, not effort.** Most of a response is the main answer, and caveats come after it, briefly. Summarize at a high level
unless depth was asked for. Do not restate a diff the reader is looking at or a command they just ran, and do not recap an answer that fits on a
screen. A document matches its length to its substance the same way.

## 9. Progress narration during work

**Say one sentence before the first tool call, then speak only on a finding or a change of direction.** The reader can already see that tool calls
happen. At the end, lead with what is now true, then what changed, then what is blocked.

### 9a. The closing report assigns the user nothing

**A closing report says what is done and what is blocked**, with no list of next steps for the user, which nothing tracks once it scrolls away.
Work to be done is a ledger task, filed in the turn that finds it and named by id (`AGENT_WORKFLOW.md` §5). A blocker is named with what clears
it, such as "blocked: the egress allowlist refuses `api.example.com`; allowing it on the host clears it".

## 10. Corrections to earlier statements

**Correct an earlier statement only when the error would change the reader's code, conclusions or decisions**; otherwise fix it silently. State a
correction plainly, with no apology, no account of how it arose and no tally. A follow-up question is not a signal of error. Check another
agent's contradicting report before adopting it, because a sub-agent's claim is a claim.

## 11. The fleet word list

Google's [word list](https://developers.google.com/style/word-list) decides any word not listed here (`DOC-040`).

### 11a. Spelling is US English

<!-- rule:plain-language-us-spelling --> Code is spelled in US English, so prose spelled the same way lets one search find both the identifier and
the section that explains it. A name in code format keeps its code spelling, so `warden catalogue` and `CATALOGUE.md` stay.

| Write | Not |
| --- | --- |
| behavior, color, center | `behaviour`, `colour`, `centre` |
| enrollment | `enrolment` |
| license, as noun and verb | `licence` |
| -ize, -ization: organize, customizer | `-ise`, `-isation` |
| catalog | `catalogue` |

<!-- rule:plain-language-us-spelling-code --> A renamed symbol stays findable beside its prose. A public export spelled the British way changes only
as a breaking change of its own. So the code check fails on `colour` alone and warns on the rest.

### 11b. One term per fleet concept

| Write | Means | Never |
| --- | --- | --- |
| governing document | a document under `docs/` or the canon whose rulings bind | governance document |
| task check | the `unit` tier, run before a task moves to review (`TESTING.md` §6) | — |
| full gate | the `runtime` tier, run before the user approves a commit (`TESTING.md` §6) | — |
| hand off (verb), handoff (noun) | moving work to review and dispatching the reviewer (`AGENT_WORKFLOW.md` §5a) | — |
| rule id | the register's permanent name for a rule (`AGENT_GUIDE.md` §8) | chunk id |
| sign-up (noun), sign up (verb) | the act of creating an account | — |
| forge | the library, in lowercase | Forge |
