---
name: handoff
description: >
  Hand finished work to review — record each task's scope and check its tip with the handoff script, move the tasks to review with the
  printed prefix, then dispatch the `cc-reviewer` agent in the background with the printed brief alone. Use when work moves to `review`, or
  when the push skill reopens a stale task. Takes task ids, an epic or a wave, and defaults to the tasks this session just finished.
argument-hint: "[task-ids|epic|wave]"
---

# Handoff

Hand each finished task to review as a recorded, checked scope, then start a reviewer in the background. You own the work; the reviewer is
**`cc-reviewer`**, which starts with nothing but the ledger.

**The ledger is the payload and the brief is only a doorbell.** Prose in the brief is a second copy that can disagree with the record. It also
anchors a reader whose value is that it has no opinion yet.

1. **Settle the set.** Take the ids you were given. If you were given none, take the tasks this session just finished. An epic or a wave names
   a set; it never widens one.
2. **Record each task's scope and check it** (`AGENT_WORKFLOW.md` §5a, §5b) with one call:

   ```bash
   bun .claude/skills/handoff/scripts/handoff.ts <id>[=<scope>] …
   ```

   Run it from the task's own worktree (`AGENT_WORKFLOW.md` §5b). Make it from the clone, `~/work/forge-eval-consumer`, with
   `git worktree add -b task/<id> ~/work/forge-eval-consumer.task-<id> origin/main`, then run `bun install --frozen-lockfile` in it. Never make a
   worktree or a branch in `origin`'s checkout (`AGENT_WORKFLOW.md` §4b).

   A scope is `<base>..<tip>`, with ` -- <paths>` after it to limit the scope to those paths. One commit is `<sha>^..<sha>`. With no scope, the
   script takes `main..task/<id>`. Name the scope whenever the work is not exactly that range: commits already on `main`, a commit shared with
   another task, or a reopened task's proposed scope. Quote an argument whose scope holds ` -- <paths>`, so the shell passes it as one word.
   Add `--since <id>=<reviewed tip>` only for a task the push skill reopened, as its `stale:` line prints it: the brief then names that tip,
   and the reviewer reads only the change since. A tip handed off but never judged is no reviewed tip, so a plain re-handoff names none.

   The script moves no branch: it does not rebase and does not squash. For each task it checks every commit message in the scope, runs
   `bun run verify:unit` on the tip's tree, and records the scope. A green log for the same tree is reused, so that tree is not checked again.
   The script then prints each resolution prefix and the brief.

   **A non-zero exit is not a handoff**: fix the cause, commit, and run the script again. If a commit message is refused, reword that commit.
3. **Move each task to `review`** with a resolution that starts with the printed `scope: …; check: verify:unit green;` and then says what was
   done. A `done` task that the push skill reopened moves back the same way. For a task already in `review`, write the new prefix with
   `edit_task`.
4. **Dispatch** one background `Agent`, `subagent_type: cc-reviewer`, whose prompt is the printed brief and nothing else: no summary, no hint
   where to look, no expected verdict.

**Do not review in this thread**, and do not review by an agent that wrote the work. **One review per tip**: only a new tip gets a new review.
**The verdict is the reviewer's**: do not close, reopen or re-word what it wrote. Tell the user the review is running, then stop; the
notification is the verdict.

**On the verdict:** for closed tasks, invoke the `push` skill with their ids. Fix a filed finding inside the scope of the task it was found in,
never as a task of its own. Hand off the task and its bugs together, and let each bug's resolution name the task's new tip
(`AGENT_WORKFLOW.md` §5b).
