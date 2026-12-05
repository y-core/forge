---
title: Plain Language
description: "House deltas over the Google developer documentation style guide, the fleet word list, and what an agent says to a person: length, narration and corrections."
---

# Plain language

> Owns the **quality of prose** on two surfaces: the text inside `docs/` documents, the canon, `CLAUDE.md`, READMEs, agent definitions and skills;
> and what an agent says to a person. Both have one reader who arrived with a question, and both fail the same way when the answer is absent,
> buried, obscure or unusable. It holds only what the fleet adds to Google's guide or rules differently, and the fleet's word list (§11).
>
> Reader: whoever writes prose on those surfaces, person or agent, and whoever reviews it.
>
> Defers to: the [Google developer documentation style guide](https://developers.google.com/style) for everything this document does not state;
> [`AGENT_GUIDE.md`][ag] for document _form_ — frontmatter, numbering, size, cross-references and the Quick Reference convention — and
> `AGENT_GUIDE.md` §8a for what `shall`, `should` and `may` mean; `CODE_RULES.md` §5 for source comments, which this document does not govern and
> does not loosen; `CODE_REVIEW.md` §1b for the shape of a review finding.

---

## 0. Quick Reference

- §1 Surfaces this document governs: which it owns, and who owns the rest
- §2 Plain language is not simplified wording: the outcomes a reader judges prose by
- §3 Relevant — readers get what they need: content chosen before it is written
- §3a Identify the reader: who arrives at a governing document, and at a terminal
- §3b Identify the reader's purpose: whose question the text answers when the two differ
- §3c Identify the reading context: the terminal, the interrupt, the `rg` landing
- §3d Select content, and select it ethically: what to leave out, and what may never be
- §4 Findable — readers can locate it: structure as a retrieval mechanism
- §4a Order by the reader's logic: the ruling first in a section, the outcome first in a report
- §4b Most important first, warnings before instructions: the risk before the command
- §4c Headings that say what is beneath them: the Quick Reference is the only index
- §4d Information design in plain text: `file:line` for what the reader opens, and no decorative structure
- §4e Separate supplementary material: not everything competes for equal attention
- §5 Understandable — readers can follow it: expression, once the content is right
- §5a Familiar words without losing precision: when the technical term is the plain one
- §5b Sentences that expose actor and condition: who acts, in what order, under what condition
- §5c Concise without becoming cryptic: the condition, the exception and the consequence stay
- §5d One idea per paragraph, with transitions: the relation between paragraphs is stated
- §5e Respectful tone — clear is not childish: no ceremony and no cheer
- §6 Usable — readers can act on it: the house test
- §6a Evaluate while drafting: could the reader act without a follow-up question
- §6b The curse of knowledge: why the author is the worst judge of their own clarity
- §6c Evidence over belief — the repeated question: the one measurement available here
- §7 The principles operate together: one rule failing each outcome in turn
- §8 Response length and proportion: how long a response to a person should be — length tracks substance, not effort
- §9 Progress narration during work: one sentence up front, then findings only
- §9a The closing report assigns the user nothing: what is done and what is blocked, and work to be done in the ledger
- §10 Corrections to earlier statements: correct what changes a decision, and nothing else
- §11 The fleet word list: US spelling, and one term for each fleet concept
- §11a Spelling is US English: the words that drift, and why the spelling is checked
- §11b One term per fleet concept: the term to write, and the one never to write
- §13 What this document does not enforce: why no check measures plainness

---

## 1. Surfaces this document governs

One rule set, across these surfaces:

| Surface | Governed here? | Owner if not |
| --- | --- | --- |
| Prose inside the canon and `docs/` | **yes** — the `doc-standard` skill is the procedure | — |
| `CLAUDE.md` sections, `README.md`, per-directory READMEs | **yes** — the `doc-standard` skill is the procedure | — |
| The prose of an agent definition | **yes** — the `doc-standard` skill is the procedure | — |
| The prose of a skill | **yes** — the `doc-standard` skill is the procedure | — |
| What an agent says to a human user | **yes** | — |
| Generated CLI help and error text | **yes** | — |
| Source comments | no | `CODE_RULES.md` §5 |
| Document form — numbering, frontmatter, size, Quick Reference | no | [`AGENT_GUIDE.md`][ag] |
| Agent-to-agent reports | no | each agent definition's `## Return format` |
| The shape of a review finding | no | `CODE_REVIEW.md` §1b |

The boundary against `AGENT_GUIDE.md` is **form versus plainness**. `AGENT_GUIDE.md` decides that a document carries a `## 0. Quick Reference` and
that its headings are numbered. This document decides that those headings say what is beneath them. A document can satisfy every rule in
`AGENT_GUIDE.md` and still be unreadable; that document is a defect here and nowhere else.

**This document holds the principles; the `doc-standard` skill applies them to a document.** The skill's `DOC-` rules are the
procedure for writing, reviewing and rewriting a document, and a prose finding in a document cites the `DOC-` id it breaks. The principles stay
here because they also govern what the skill does not: what an agent says to a person (§8–§10). Where the skill states a document rule, this
document cites it rather than repeating it.

The boundary against the comment budget runs the other way. This document **never** licenses a source comment. Where a rule below would improve a
comment, the improvement is to delete the comment and route its content per `CODE_RULES.md` §5c.

---

## 2. Plain language is not simplified wording

Google's guide sets the word, sentence and format choices ([style guide](https://developers.google.com/style)). The fleet adds the test those
choices serve: plainness is judged from the reader's side, against the outcomes below. Short sentences, short words and a good readability score can
all hold in a document that fails every one of them.

| Principle | The question it asks |
| --- | --- |
| **Relevant** | What belongs here? |
| **Findable** | Where should it be? |
| **Understandable** | How should it be expressed? |
| **Usable** | Can the reader succeed with it? |

**The four are interdependent, not sequential**, and satisfying three is not partial credit (§7). **Plainness is decided before the first sentence
is written**, when the reader, the purpose and the content are chosen. Editing at the end can fix §5. It cannot fix §3.

---

## 3. Relevant — readers get what they need

### 3a. Identify the reader

Name the reader before writing. The readers who recur here are not the same person.

**A governing document is read by an agent or an engineer mid-task**, with the surrounding code already in view and a specific question in hand.
They know the domain and will not read to the end; they need the ruling, the reason it holds, and the boundary where it stops.

**A response is read by the person who asked**, who holds the context of their own request and nothing else — not your tool output, file listing or
reasoning — and knows what they asked for and what they will do with the answer.

Reader characteristics that change the text: existing subject knowledge, how much of the surrounding state they can see, and what they will do next.
Writing for a generic "user" is how a document ends up serving no one.

### 3b. Identify the reader's purpose

The author's purpose and the reader's purpose differ more often than not, and **the reader's wins**.

An agent's purpose may be "report the refactor I completed". The reader's purpose is usually "did it work, and what do I have to do now?" A
document's author may intend to "record the rationale for the boundary". The reader's purpose is "may I import this here?"

Design the text around the second question. Rationale that the reader did not ask for is supplementary (§4e), not the opening.

### 3c. Identify the reading context

Context changes what the text should look like.

- **The terminal.** A response is read once, in a scrolling pane, often while the reader is doing something else. There is no second page to turn to
  and no index.
- **Limited attention.** The reader is mid-task. Attention spent parsing your structure is attention taken from the work.
- **Arrival at one section.** A governing document is usually reached through search, landing in the middle, so each section is written to make
  sense to a reader who has read no other — which is why cross-references exist (`AGENT_GUIDE.md` §5).
- **Consequence of misunderstanding.** Spend the words where being wrong costs the most: a destructive command, a security control and a naming
  convention do not deserve the same care.

### 3d. Select content, and select it ethically

**Leave out what the reader does not need** (`DOC-050` for a document). More explanation does not mean clearer communication; irrelevant content is
itself a plainness defect, because it dilutes what matters and lengthens the path to it. The editing question is: _does the reader need this here,
to do what they came to do?_ If not, delete it, move it, or make it supplementary.

**And then the limit on that.** Selecting content ethically means three things, and the third is the one under pressure:

1. Content is accurate.
2. Nothing false or misleading is included.
3. **Nothing the reader needs to know is hidden or left out.**

Brevity is never a license for the third. In practice, in this corpus:

- **A failing test is said plainly**, with what failed. "Mostly green" is not a verdict.
- **A skipped step is named** as skipped, not omitted from the summary.
- **A part of the request not delivered is stated**, with the reason, rather than quietly dropped — the reader cannot re-scope what they do not know
  was cut (`AGENT_WORKFLOW.md` §1a).
- **A caveat that would change the reader's next action is not compressed away.** Compressing it is the failure mode that brevity rules produce, and
  it is worse than the verbosity they fix.

---

## 4. Findable — readers can locate it

Readers scan; they do not read from the top. Structure is therefore a retrieval mechanism, not presentation.

### 4a. Order by the reader's logic

The author's order — how the work was done, how the system is built — is usually the wrong order for the reader. **In a governing section, the
ruling comes first, the reason second, and the boundary and exceptions third**, never the history that produced the ruling. **In a report of
completed work, the outcome comes first**: did it work, what changed, what the reader decides, what was not done.

### 4b. Most important first, warnings before instructions

Google's guide covers procedures and notices ([procedures](https://developers.google.com/style/procedures),
[notices](https://developers.google.com/style/notices)). The fleet adds two placements: the ruling or the outcome goes where the reader
looks first (`DOC-001`), and **the risk of a destructive action is stated before the command that performs it**, never appended once the reader has
copied it (`DOC-036`).

### 4c. Headings that say what is beneath them

Google's guide covers heading style ([headings](https://developers.google.com/style/headings)); `AGENT_GUIDE.md` §3 sets heading length and
numbering. The fleet's delta: **a heading is a promise about its contents** (`DOC-003`), and a reader who scans only the headings arrives at an
accurate model of the document.

| Weak | Better |
| --- | --- |
| `### 3a. General` | `### 3a. Fields a request carries` |
| `### 2b. Notes` | `### 2b. When a guard may be skipped` |
| `### 5c. Details` | `### 5c. Ordering within the middleware list` |

**The `## 0. Quick Reference` is the document's only index**, so a line in it that is accurate but uninformative passes the form check and still
leaves the reader opening sections at random. In a response, the bolded lead or the first sentence is what the reader scans: make it carry the
answer.

### 4d. Information design in plain text

Google's guide covers lists, tables and code in text ([lists](https://developers.google.com/style/lists),
[tables](https://developers.google.com/style/tables), [code in text](https://developers.google.com/style/code-in-text)). The fleet adds two
rules:

- **`file.ts:88` for anything the reader will open.** A path with a line number is a working reference; a prose description of where the code is,
  is not.
- **Every device is functional.** A table with one column, a list of one item, or a heading that introduces two sentences is decoration, and
  decoration costs the reader the moment they stop believing structure means something. Bold marks the one clause that carries the ruling.

### 4e. Separate supplementary material

Background, rationale, alternatives and edge cases go later in the section, in a linked document, or in a closing paragraph the reader can skip.
**Do not make every piece of information compete for equal attention**: an outcome, an incidental observation and a possible improvement as three
equal bullets leave the ranking to the reader.

---

## 5. Understandable — readers can follow it

Expression can only be fixed once §3 and §4 are right. Google's guide covers most of it; this section holds the fleet's deltas.

### 5a. Familiar words without losing precision

Google's guide covers plain words and jargon ([jargon](https://developers.google.com/style/jargon)). The fleet's delta: **simplification shall not
destroy precision** (`DOC-042`). The §3a reader knows _idempotent_, _isolate_, _barrel_ and _fail-closed_, and no paraphrase names those things as
exactly. A term new to the reader is kept _and explained once_, never replaced by an approximation that will need correcting.

### 5b. Sentences that expose actor and condition

Google's guide covers active voice ([voice](https://developers.google.com/style/voice)). The fleet's delta: a sentence names **who acts, in what
order, and under what condition**, and the passive stays where the actor is unknown or irrelevant — _the connection was reset_ invents no agent
(`DOC-033`).

### 5c. Concise without becoming cryptic

**A 20-word sentence that leaves the reader confused is worse than a 35-word one that explains.** The skill's sentence lengths (`DOC-030`) are a
review target for that reason, not a limit. Delete repetition, empty openers (`DOC-043`) and stacked hedges (`DOC-044`). Keep the condition, the
exception and the consequence: those are what the reader came for, and they are what a word-count target removes first.

### 5d. One idea per paragraph, with transitions

Each paragraph carries one main idea (`DOC-004`), and its relation to the one above is stated — _because_, _however_, _therefore_, _if_. When that
relation is "and also", the two are one paragraph or one of them is unnecessary.

### 5e. Respectful tone — clear is not childish

Google's guide covers tone ([tone](https://developers.google.com/style/tone)). The fleet's delta is that both failures below are words that are not
information.

> Add the barrel export, or the gate fails.

is clear and professional. There is no gain in ceremony:

> Kindly be advised that it is hereby required that the aforementioned export be added to the relevant barrel prior to the execution of the
> verification gate.

Nor in cheer:

> Oops! Looks like we forgot something — no worries, easy fix!

State it once, accurately, and move on.

---

## 6. Usable — readers can act on it

An author cannot establish that a document works by believing it does.

### 6a. Evaluate while drafting

Before finishing, read the draft as the reader named in §3a. **The house test, and the one to apply if you apply only one: could the reader act on
this without asking a follow-up question?** It covers the rest: whether the first line says what this is about, whether the part that matters can
be found, whether the action and its actor are explicit, and whether anything needed is absent (§3d).

### 6b. The curse of knowledge

The author is the worst-placed judge of their own clarity, and more care does not fix that. Prefer the concrete when both are available — a named
file, an exact command, a specific failing case — and treat "this is obvious" as a statement about the author, not the text.

### 6c. Evidence over belief — the repeated question

Elaborate reader testing is not available here. One piece of evidence is, and it is enough:

**A repeated follow-up question is a defect in the message, not in the reader.**

When a reader has to ask "did it pass?", "which file?", "so what do I do now?", or "does that mean it's broken?" — the answer to those questions
belonged in the text and was not there. That is a finding about the writing, and the correction goes into the writing.

The same evidence applies to documents. A rule that is repeatedly asked about, repeatedly misapplied, or repeatedly re-derived from scratch is a
rule whose document failed one of the principles. Find out which one before rewording it — rewording fixes only §5, and §5 is rarely the one
that broke.

---

## 7. The principles operate together

One rule about where a new capability belongs can fail each outcome in turn. Filed in the wrong document, it is **not findable**. Stated only as
the name of the check that enforces it, it is **not understandable**. Saying what is forbidden but not what to do instead, it is **not relevant**.
Ending in "see the docs", it is **not usable**. Plainness exists only when all four hold at once.

---

## 8. Response length and proportion

**Length tracks substance, not effort.** How long a response to a person should be is set by its content: exactly as long as the content
requires. A long response is not evidence of thorough work, and padding a short answer hides the answer inside it.

For a response:

- **Most of the response is the main answer.** Caveats, alternatives, and observations are short and come after it.
- **Summarize at a high level unless depth was asked for.** A reader who wants the detail will ask; a reader who did not want it has to skip it.
- **Do not restate what the reader can see.** A diff they are looking at, a command they just ran, a file they named.
- **No closing recap of a short answer.** If the answer fits on a screen, summarizing it doubles its length and adds nothing.

For written deliverables — documents, READMEs, plans: **match length to substance**. The deletion test (`DOC-050`) removes filler sections, a
repeated summary and a heading kept only because the template had one. `AGENT_GUIDE.md` §6a sets the size band; this rule is why a document lands
inside it naturally rather than being cut to fit.

---

## 9. Progress narration during work

Narration is for the reader's benefit, not a record of activity.

- **One sentence before the first tool call**, saying what you are about to do. Not a plan, not a list of the files you intend to read.
- **During the work, speak on a finding or a change of direction** — something discovered that the reader would want to know, or a decision to do
  something other than what was announced. Not on completing a step, not on starting the next one.
- **At the end, lead with the outcome.** What is now true, then what changed, then what is blocked (§9a). The process that produced it is
  supplementary (§4e) and usually unnecessary.

A reader watching tool calls can already see that work is happening. Narrating it a second time in prose is words that are not information (§5e).

### 9a. The closing report assigns the user nothing

**A closing report says what is done and what is blocked, and assigns the user nothing.** No list of next steps and no "you should now run".
Each is a task handed to the person who asked for the work, in the one place nothing tracks it: a to-do list in prose is gone at the next scroll,
and nothing ever marks it done.

**Work to be done is a ledger task, never a to-do list in prose.** It is filed in the turn that finds it and named by id (`AGENT_WORKFLOW.md` §5).
Work the ledger does not carry — provisioning, a secret, a dashboard or DNS step — is reported as what the work is blocked on.

**A blocker is named with what clears it.** "Blocked: the egress allowlist refuses `api.example.com`; allowing it on the host clears it" is a fact
about the work rather than an instruction, and the reader decides whether and when. A part left undone is named the same way
(`AGENT_WORKFLOW.md` §1a).

---

## 10. Corrections to earlier statements

**Correct an earlier statement when the error would change the reader's code, conclusions, or decisions. Otherwise, fix it silently and continue.**

When a correction is warranted, state it plainly and briefly, then carry on. No apology, no preamble, no account of how the mistake arose, and no
running tally of earlier mistakes. Combine several corrections into one statement rather than enumerating each.

These are not corrections, and shall not be treated as one:

- **A follow-up question is not a signal of error**: answer it, without re-auditing the earlier statement.
- **An accurate statement needs no revisiting.** Do not restate how you verified something, re-hedge a claim you already qualified, or re-examine
  phrasing that was correct.

Where another agent's report contradicts your own finding, check it before adopting it. A sub-agent's claim is a claim. When it turns out to be
right, correct the substance and move on — without narrating the correction itself.

---

## 11. The fleet word list

Google's word list decides any word not listed here ([word list](https://developers.google.com/style/word-list)). This section holds the words the
fleet spells or names its own way, one term per concept (`DOC-040`).

### 11a. Spelling is US English

<!-- rule:plain-language-us-spelling --> Code is written in US English — `color`, `behavior`, `initialize` — and prose that spells a word the way
the code does lets one search find both the identifier and the section that explains it. Google's guide makes the same choice
([spelling](https://developers.google.com/style/spelling)). A name in code format keeps the spelling it has in the code, so `warden
catalogue` and `CATALOGUE.md` stay as they are.

| Write | Not |
| --- | --- |
| behavior | `behaviour` |
| color | `colour` |
| enrollment | `enrolment` |
| license, as noun and verb | `licence` |
| -ize, -ization: organize, summarize, optimization | `-ise`, `-isation` |
| center | `centre` |
| customizer | `customiser` |
| catalog | `catalogue` |

<!-- rule:plain-language-us-spelling-code --> The same list holds in source: an identifier, a comment, a message or a CSS token takes the US form,
so a renamed symbol and its prose stay findable together. A public export spelled the British way changes only as a breaking change of its own,
which is why the check on code fails on `colour` and reports the rest of the list as warnings.

### 11b. One term per fleet concept

| Write | Means | Never |
| --- | --- | --- |
| governing document | a document under `docs/` or the canon whose rulings bind | governance document |
| the canon | the governing documents under `warden/canon/`, identical across the fleet | — |
| task check | the `unit` tier, run before a task moves to review (`AGENT_WORKFLOW.md` §4) | — |
| full gate | the `runtime` tier, run before the user approves a commit (`AGENT_WORKFLOW.md` §4) | — |
| hand off (verb), handoff (noun) | moving work to review and dispatching the reviewer (`AGENT_WORKFLOW.md` §5a) | — |
| `doneWhen` | the falsifiable criterion a ledger task closes against, in code format | — |
| rule id | the register's permanent name for a rule (`AGENT_GUIDE.md` §8) | chunk id |
| sign-up (noun), sign up (verb) | the act of creating an account | — |
| forge | the library, in lowercase | Forge |

---

## 13. What this document does not enforce

**No check measures plainness, and none is proposed.** The claim is recorded here rather than implied, because a rule stronger than its control is
the failure this corpus refuses. The structural checks on wording are narrower. `validate-rules` holds every register statement to the normative
words of [`AGENT_GUIDE.md`][ag] §8a: it proves a statement says `shall` or `should`, not that the statement is plain. The US-spelling rule (§11a)
proves a word's spelling, not its fitness.

**A readability score is insufficient, and would be optimized against.** It finds long sentences and words, but not whether the reader got what they
needed (§3), whether the structure matches their task (§4), whether a retained technical term was right (§5a), or whether the instructions let them
finish (§6). A gate built on one would reward the simplified wording §2 rejects, and text would be shortened to pass it, the caveats §3d protects
included.

_What holds instead:_

1. **Review.** Prose quality is a review finding like any other, reported in the shape `CODE_REVIEW.md` §1b sets. A finding names the consequence
   and cites the rule it breaks: by `DOC-` id for a document's prose (§1), or by rule id for a canon rule.
2. **The repeated question (§6c).** A follow-up that a reader should not have had to ask is evidence, and it is the only measurement of this that
   exists. Acting on it is what makes §6 more than an aspiration.
3. **The form checks that do exist.** `AGENT_GUIDE.md`'s numbering, Quick Reference, and cross-reference rules are enforced wherever a repository
   ships a documentation check. They prove a heading exists; §4c is what makes it worth reading. Form is checkable and plainness is not, which is
   why the two are separate documents.

[ag]: ./AGENT_GUIDE.md
