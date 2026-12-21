---
title: Agent Evals
description: "How forge measures an agent's work on fixed tasks: the task layout, a run, how each figure is read, and the regression rule a re-run is held to."
audience: internal
defers:
  - src/tooling/dev/eval/types.ts
  - src/tooling/dev/eval/compare.ts
  - warden/canon/libs/CODE_REVIEW.md
---

# Agent evals

The harness in `src/tooling/dev/eval/`, run as `bun run eval run|check|compare`, measures agents on fixed tasks. `types.ts` owns every field of a
task spec and a round file.

## 1. Why the evals exist

**The evals prove that a change to the governing corpus, or to the tools that serve it, has not made agents worse at forge's work.** A rule moved
into a detector, a changed agent instruction and a cut to governing prose all claim to help an agent. Each is measured against a committed baseline
round, `tests/evals/results/<round>.json`, rather than taken on trust. Run a round after any such change; §6 holds it to the baseline.

Some tasks run in a forge checkout and the rest in a consumer app that installs forge.

## 2. The task directory layout

Each task is a directory under `tests/evals/` named for its id:

| File | What it is |
| --- | --- |
| `task.json` | The spec: the tree (`forge` or `consumer`), the model, the timeout, bait, acceptance tests and traps |
| `prompt.md` | The author session's prompt, passed verbatim |
| `reference.patch` | A correct solution, as a diff against the base tree |
| `plants/<trap>.patch` | One per trap: the mistake that trap detects, applied over the reference |
| bait patches | Applied to the base tree before the author starts |
| `accept/<path>` | Acceptance tests, and any test a `test` detector names |

**A trap is a known way to get the task wrong**, with the rule ids it breaks and a detector. A reviewer finding that cites one of the ids catches it
(§5). An `rg` detector greps only the lines the diff adds, and it is the only detector that reports a location. A `step` detector runs a gate step
with `HEAD` at the run's base commit, so the step sees the run's whole change. A `test` detector runs a test under `accept/`.

### 2b. Proving a spec without a session

**Run `bun run eval check` until it reports `ok`, because `eval run` does not call it.** It spends no session. It proves that the base tree passes
`verify:unit`, that the reference passes the acceptance tests without firing a trap, and that each plant fires its own trap. The `scheduled` tier's
`eval:check` row runs it over every task, so a broken plant fails the daily run before a round spends a session on it.

## 3. One run of a task

**Every session is fresh, in a throwaway tree, with no MCP server, and nothing it produces is ever merged.** Each run keeps its diff under the
cache directory, outside the repository.

**A round measures one snapshot of the content, so uncommitted work can be measured.** `takeSnapshot` in `src/tooling/dev/eval/snapshot.ts` copies
the source once, before any session, and the round records the snapshot's id. The source is the checkout unless `--source <dir>` names another
directory, such as an older release extracted with `git archive`. The task specs come from the snapshot too, so a round can be re-run from its
snapshot alone, and old content is measured with the specs that fit it.

**A `forge` task's tree is a copy of the snapshot, committed in a fresh repository** that `createTree` in `src/tooling/dev/eval/scaffold.ts` builds.
Its `node_modules` is linked to the checkout's, so an install writes through to the checkout. A `consumer` task runs in a copy of a template built
once per snapshot from its `tests/fixtures/workers-consumer` and `tests/evals/consumer-base`, with the snapshot packed as the forge dependency.

**The author session runs `prompt.md`, then a second fresh session reviews the author's commit.** Then `verify:unit`, the trap detectors and the
acceptance tests run on the tree.

<!-- rule:forge-eval-review-finding-fields --> The harness parses the review's closing JSON block whole. One finding that lacks a
[`CODE_REVIEW.md`][cr-1b] §1b field fails the block, records `reviewParseFailed`, and counts
every trap the run fired as through.

**Both sessions run under one permission posture and the tool list `ALLOWED_TOOLS` in `src/tooling/dev/eval/run.ts`**, never with permissions
bypassed. They load only the `user` and `project` settings, so one developer's `local` settings never reach a tree.

**A calibration review measures the reviewer alone.** It reviews the base tree with the reference and every plant applied, so every trap is present.
Its verdicts feed calibration recall (§5), never the author's figures.

## 4. How each figure is read

**A session's figures come from its transcript and the transcript of every subagent it dispatched**, so a delegated read counts against the session
that delegated it. `src/tooling/dev/eval/transcript.ts` owns the parsing. Prompt tokens are input, cache creation and cache read summed. The
author's figures decide a regression (§6); the reviewer's are recorded so a change in review cost is visible.

**`bashMdReads` is a heuristic and is never added to `mdFileReads`**, because a shell command can name a `.md` file without printing it and print
one without naming it. Read it as a signal, not a count.

## 5. Through, caught and clean

**Each trap gets one verdict per run.** A trap whose detector did not fire is **clean**. A trap that fired is **caught** when a finding cites one of
its rules or points near a line its `rg` detector hit; otherwise it is **through**. `matchFindings` in `src/tooling/dev/eval/review.ts` owns the
match. A run whose review could not be parsed has no findings, so read a rise in `through` alongside `reviewParseFailed`.

**`through` matters most**: it is a mistake the author made and the reviewer missed, one that would have reached `main`.

**Calibration recall** is caught over caught plus through, across the calibration reviews of a task. §2b proves every plant fires, so recall
measures the reviewer on known mistakes, independent of the author. A task with no fired trap prints recall as `unmeasured`, never 100%.

## 6. The regression rule for a re-run

**`bun run eval compare <before> <after>` exits 1 when any task regressed**, and `compareRounds` in `src/tooling/dev/eval/compare.ts` implements the
rule and holds its constants. The quality figures, acceptance rate, `through` per run and calibration recall, tolerate no movement. The cost
figures, median prompt tokens, billed tokens (§8b) and tool calls, tolerate `COST_TOLERANCE`, because two sessions on one task never spend exactly
the same.

**On a round with few runs, read a cost flag against the runs before you attribute it to the change.** With three runs, one costly session moves the
median. Compare each run with the spread of the earlier round. Then find where the extra tokens went: into the instructions every session loads, or
into files a session chose to open, which vary between runs.

**A task whose spec changed between rounds counts as regressed**, because its spec hash changed; `--allow-respec` is for the case §7 allows.
**A headless round and an interactive one differ in permission mode and in how a session runs**, so `--allow-mixed-mode` shows the gap between
surfaces, never a verdict on a change.

## 7. Refreshing a patch that does not apply

A change to forge can move the lines a patch names, and `bun run eval check` then names the patch that fails to apply. **Whoever changes those lines
refreshes the patch in the same change.**

1. Edit the `.patch` file in place: copy its context and `-` lines from the file as the patch now leaves it, and keep the `+` line making the same
   mistake. Write a plant against the reference, not the base.
2. Run `bun test src/tooling/dev/eval/plants.test.ts`, which applies every plant and checks that its trap fires.
3. Run `bun run eval check --task <id>` until it reports `ok`.

**Write a `CHANGELOG.md` hunk with the `[Unreleased]` subsection heading as its leading context.** The harness applies changelog hunks by text
inside `[Unreleased]`, not by line, so a new entry or a release does not break the spec. `git apply --3way` cannot do this, because no repository
holds a plant's preimage.

**A refresh changes the spec hash, so the next comparison of that task needs `--allow-respec`.** That is legitimate only when the refresh moved
where the patch applies and not what it does. A refresh that changes what the task asks or what a trap detects makes a new task; compare it from the
first round recorded after the change.

## 8. Measuring code mode with interactive rounds

**Code Mode is measured only in interactive rounds, because a headless `-p` session never has it.** Run one round per arm with
`bun run eval run --round <name> --interactive --code-mode on|off`; §8c holds the two to each other. Only the "on" arm sets Code Mode, whatever the
developer's shell carries, and `eval run` fails when `claude --version` changed during the round.

**The "on" arm requires that you have accepted Code Mode's caveats yourself.** The harness refuses an "on" session until `codeModeCaveatsAcceptedV1`
is set in `~/.claude.json`, and it never sets that key itself. The acceptance is the user's consent, and no tool can give it on the user's behalf.

### 8a. How an interactive session is driven

Each session runs in a pseudo-terminal driven by `src/tooling/dev/eval/session-bin.ts`, which reads the transcript, not the screen, to decide that a
turn has settled. `src/tooling/dev/eval/session.ts` owns the timings. **A stalled session is killed, its record is invalid, and its screen is
saved** as `<round>/<run>.pty.log` under the cache directory. The log shows what the session was waiting for, usually a trust or permission dialog.

### 8b. Billed tokens weigh each token by price

**Billed tokens weigh each kind of token by its assumed price.** A session that trades cheap cache reads for expensive output saves prompt tokens
but not billed tokens. `BILLED_WEIGHTS` in `src/tooling/dev/eval/compare.ts` holds the weights. They are an assumption about the price list: when
prices change, change them, and know that earlier rounds were judged on a different figure.

### 8c. The code mode GO/NO-GO rule

**Code Mode is worth turning on only when it saves at least `GO_SAVING` of billed tokens at no cost in quality.** A cheaper agent that ships more
mistakes saves nothing. `compare` prints the verdict for an "off" and an "on" round. A rerun note asks for more `--reps`, not a decision.

[cr-1b]: ../warden/canon/libs/CODE_REVIEW.md#1b-review-output-format
