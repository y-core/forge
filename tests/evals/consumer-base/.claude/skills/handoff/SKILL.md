---
name: handoff
description: >
  Hand finished work to review and land what passes on `dev` — record each task's scope and check its tip with the handoff script, move the
  tasks to review with the printed prefix, dispatch the `cc-reviewer` agent in the background with the printed brief alone, then integrate
  each task the verdict closes. Use when work moves to `review`, or when the push skill reopens a stale task or hands off a promotion's
  integrated review. Takes task ids, an epic or a wave, and defaults to the tasks this session just finished.
argument-hint: "[task-ids|epic|wave]"
---

# Handoff

Hand each finished task to review as a recorded, checked scope, then start a reviewer in the background. You own the work; the reviewer is
**`cc-reviewer`**, which starts with nothing but the ledger. A task the reviewer closes lands on `dev`, the trunk that lives only in the clone
under `~/work` and is never pushed (`AGENT_WORKFLOW.md` §4b).

**The ledger is the payload and the brief is only a doorbell.** Prose in the brief is a second copy that can disagree with the record. It also
anchors a reader whose value is that it has no opinion yet.

**Where the work happens.** A task's worktree is `~/work/forge-eval-consumer.task-<id>`, on `task/<id>` cut from `dev`. Make it, or find it, with
`bun .claude/skills/handoff/scripts/workspace.ts task <id>`, which prints its path; add `--from main` to cut a hotfix from `origin/main`. Run
`bun install --frozen-lockfile` in a new worktree. Agents work only in that worktree. The session stays in `/src/forge-eval-consumer`: every script below
runs from there and acts on the clone. Never make a worktree or a branch in `/src/forge-eval-consumer`, and never run git there yourself
(`AGENT_WORKFLOW.md` §5b).

1. **Settle the set.** Take the ids you were given. If you were given none, take the tasks this session just finished. An epic or a wave names
   a set; it never widens one.
2. **Record each task's scope and check it** (`AGENT_WORKFLOW.md` §5a, §5b) with one call:

   ```bash
   bun .claude/skills/handoff/scripts/handoff.ts <id>[=<scope>] … [--since <id>=<reviewed tip>] [--integrated <id>]
   ```

   A scope is `<base>..<tip>`, with ` -- <paths>` after it to limit the scope to those paths. One commit is `<sha>^..<sha>`. With no scope, the
   script takes `dev..task/<id>`, or the branch's fork point from `dev` once a promotion rewrote `dev` under it; with neither it stops and asks
   for the scope. Name the scope whenever the work is not exactly that range: a hotfix (`<id>=origin/main..task/<id>`), a commit shared with
   another task, or a reopened task's proposed scope. Quote an argument whose scope holds ` -- <paths>`, so the shell passes it as one word.

   - **`--since <id>=<reviewed tip>`** goes only on a task that was reviewed and reopened: by the push skill's `stale:` line, exactly as it
     prints it, or by a refused integration. The brief then names that tip, and the reviewer reads only the change since. When a rebase left
     that tip off the new tip's history, the brief names the reviewed scope instead, `since <old base>..<old tip>`, and the reviewer reads the
     range-diff between it and the new scope: the task's own change and its conflict resolution, none of what `dev` gained. A tip handed off
     but never judged is no reviewed tip, so a plain re-handoff names none.
   - **`--integrated <id>`** goes only on a promotion's integrated review, which the push skill hands off with the scope
     `origin/main..<X>`. The brief marks its scope line `integrated`. The script refuses it with paths.

   The script moves no branch: it does not rebase and does not squash. For each task it checks every commit message in the scope, runs
   `bun run verify:unit` on the tip's tree, and records the scope. A green log for the same tree is reused, so that tree is not checked again.
   The script then prints each resolution prefix and the brief.

   **A non-zero exit is not a handoff**: fix the cause, commit, and run the script again. If a commit message is refused, reword that commit.
3. **Move each task to `review`** with a resolution that starts with the printed `scope: …; check: verify:unit green;` and then says what was
   done. A `done` task that was reopened moves back the same way. For a task already in `review`, write the new prefix with `edit_task`.
4. **Dispatch** one background `Agent`, `subagent_type: cc-reviewer`, whose prompt is the printed brief and nothing else: no summary, no hint
   where to look, no expected verdict.

**Do not review in this thread**, and do not review by an agent that wrote the work. **One review per tip**: only a new tip gets a new review.
**The verdict is the reviewer's**: do not close, reopen or re-word what it wrote. Tell the user the review is running, then stop; the
notification is the verdict.

**On the verdict**, act on each closed task:

- **A task cut from `dev`** lands on `dev` at once, with no prompt. Call `get_task`: its resolution starts `reviewed <tip>;`, and its summary
  is the commit subject. Run one call per task:

  ```bash
  bun .claude/skills/handoff/scripts/integrate.ts <id>=<reviewed tip> --subject "<task summary>"
  ```

  The script lands the task as one commit on `dev`, once `bun run verify:unit` is green on the merged tree, and then removes the task's review
  worktree, and its worktree and branch once `dev` holds them. **A refusal moves nothing.** On a conflict or a red check, move the task back to
  `doing`, rebase `task/<id>` onto `dev` in its worktree, and hand it off again with `--since <id>=<reviewed tip>`. Report any other refusal
  and stop.
- **A hotfix or a promotion's integrated review** is not integrated: invoke the `push` skill with its id, which pushes it.

Fix a filed finding inside the scope of the task it was found in, never as a task of its own. Hand off the task and its bugs together, and let
each bug's resolution name the task's new tip (`AGENT_WORKFLOW.md` §5b). Integration puts work on `dev` only: when `dev` reaches `origin` is the
user's call, through the `push` skill.
