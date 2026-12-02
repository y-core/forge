---
name: push
description: >
  Promote `dev` to `origin/main` as one commit the user approved — read what the promotion would carry, integrate the closed tasks still
  waiting, hand off an integrated review, run the full gate through `cc-tester`, ask the user to approve the sha and its subject, then push with
  the push script and report what its clean found. Also pushes a hotfix cut from `origin/main`. Use when asked to push or promote, or when the
  handoff skill's verdict closes a hotfix or a promotion's integrated review. Takes a candidate sha, and defaults to the tip of `dev`.
argument-hint: "[sha]"
---

# Push

This skill pushes one candidate `<X>` to `origin/main` as one squash commit. A **promotion** carries `<X>`, which is `dev`'s tip or an ancestor
of it. A **hotfix** carries the tip of a task branch cut from `origin/main`. Pushing is yours alone (`AGENT_WORKFLOW.md` §4b), the user
approves each push, and **what is pushed is what was reviewed**, file by file (§5b). Every push to `main` needs the full gate on `<X>` (§4).
The script holds every gate and runs them again at the push; this skill orders the steps and asks the question.

Run every command from the session's checkout, `/src/forge-eval-consumer`: the script acts on the clone under `~/work`. The push refuses while `main` or
`dev` is checked out in any worktree. The candidate is always the full sha that `status` prints on its `candidate:` line.

## Promote dev

1. **Read the status:**

   ```bash
   bun .claude/skills/push/scripts/push.ts status [<X>] [--integrated <P>=<X>]
   ```

   The script fetches and moves no ref. It prints `mode:`, `candidate:`, `upstream:`, `dev:`, one `task:` line per task integrated in
   `origin/main..<X>`, the coverage, `combined:` (files two tasks changed and `dev` merged), `uncovered:`, `overlap:` (files in two or more
   scopes), `integrated:`, `waiting:`, `realign:`, `structure:` and `check:`.
   - If `upstream:` says `origin/main` is not an ancestor of the candidate, run `push.ts realign`, which rebases `dev` onto `origin/main` and
     pushes nothing, then read the status again. If the realign refuses, report it and stop.
   - If a file is uncovered, no reviewed scope holds it. Hand off the task that owns it, or take an earlier candidate that leaves it out.
2. **Integrate the waiting tasks.** `waiting:` lists tasks that were handed off but are on no integrated ref: a session that ended left them.
   Call `get_task` for each. Integrate each `done` task as the handoff skill's "On the verdict" does, and leave a task in `review`, whose verdict
   is pending. Then read the status again.
3. **Hand off the integrated review.** File a chore `Promote dev to main` under no epic, as `<P>`, and move it to `doing`. Invoke the `handoff`
   skill with `'<P>=origin/main..<X>' --integrated <P>`. The reviewer reads the promotion whole for coherence across its tasks. Stop until the
   verdict. A finding against `<P>` is fixed on a task cut from `dev` and integrated, and `<P>` is handed off again at the new `<X>`.
4. **Run the full gate.** Once `<P>` is closed, run `bun .claude/skills/handoff/scripts/workspace.ts review <P> <X>`, which prints `<P>`'s review
   worktree at `<X>`, and `bun install --frozen-lockfile` in it. Send `bun run verify` in that worktree to `cc-tester`. A red verdict is filed as
   a bug, fixed on a task cut from `dev`, and the promotion starts again at step 1.
5. **Ask the user** with `AskUserQuestion` to approve `<X>`'s full sha and the subject. Read the status with `--integrated <P>=<X>` first, and
   show what the push would carry:
   - each task with its `dev` subject, its epic and its wave, from `get_task` — an incomplete wave is information, never a hold;
   - the files, the `overlap:` files and the `combined:` files;
   - the new structure, which the user approves or refuses by name;
   - the `waiting:` tasks, which this push does not carry;
   - the integrated review's verdict and the full gate's verdict.

   The user chooses the subject: propose a short why with no task id, trailer or file list. **The approval binds `<X>`'s tree and the
   subject**: if either changes, ask again. Pass `--structure-approved` only when the user approved the structure listed in this question.
6. **Push** with one call:

   ```bash
   bun .claude/skills/push/scripts/push.ts push <X> --subject "<approved subject>" --checked <X> --integrated <P>=<X> [--structure-approved]
   ```

   The script runs every gate of step 1 again. It makes the commit, replays `dev`'s commits above `<X>` onto it, moves `main`, runs
   `git push origin main`, then moves `dev` and runs its clean step. Report the candidate, the pushed commit and `tree equal` from its first
   line. It holds a lock on local `main` and `dev`, in the git directory every worktree of the clone shares, until the push lands or `main` is
   put back; a push or an integration that finds it held waits for it.
7. **Report the clean.** The clean covers the promoted tasks and `<P>`; `push.ts clean --ids <id>,<id>` runs it alone, for this session's ids
   only. A `repaired` item is done. Report each `attention` item to the user, who owns it.

## Push a hotfix

A hotfix is a task cut with `workspace.ts task <id> --from main` and handed off with the scope `<id>=origin/main..task/<id>`. Its coverage is
strict: a drifted file reopens its task.

1. **Read the reviewed tips.** Call `get_task` for each hotfix id. A `done` task's resolution starts `reviewed <tip>;`, and that pair is one
   `--reviewed <id>=<tip>`. Keep an id only while `git -C ~/work/forge-eval-consumer rev-parse --verify --quiet refs/review/<id>` succeeds. **Never take
   every `refs/review/*`**: the clone is shared, and another session's tasks are its own.
2. **Read the status:** `push.ts status <X> --hotfix --reviewed <id>=<tip> …`, where `<X>` is the tip of `task/<id>`.
   - If `origin/main` is not an ancestor of the candidate, rebase the branch onto it in its worktree and hand it off again.
   - A `stale:` line names a task, its drifted files and the scope that reopens it. Invoke the `handoff` skill with the printed
     `'<id>=<scope>' --since <id>=<reviewed tip>`, exactly as printed, and stop until the verdict.
   - If `realign:` says `dev` cannot be replayed onto the pushed commit, it names the commit and files: report it and stop.
3. **Run the full gate.** Send `bun run verify` in the hotfix's worktree to `cc-tester`.
4. **Ask the user** as in step 5 of the promotion, with the hotfix's tasks, files, structure and full gate.
5. **Push:**

   ```bash
   bun .claude/skills/push/scripts/push.ts push <X> --hotfix --subject "<approved subject>" --checked <X> --reviewed <id>=<tip> … [--structure-approved]
   ```

   The script runs in the one worktree whose branch holds `<X>`, and replays `dev` onto the pushed commit after the push. Report the clean as
   in step 7 of the promotion.

## A refused push

**A refused push is information. Never force past it:**

- If `origin/main` moved while the push ran, the script has put `main` back and left `dev` unchanged. Go back to reading the status.
- If `origin`'s checkout, `/src/forge-eval-consumer`, has uncommitted changes, the script puts `main` back and pushes nothing. That checkout is the
  user's: tell the user, who commits or stashes the changes there, then push again. Never edit or run git in it to clear it.
- If the hotfix's branch holds commits above the candidate and its worktree has uncommitted changes, somebody is working there: stop and tell
  the user.
- If another push or an integration held the lock past the wait, the script names the lock and its holder: report it to the user and stop.
- If the push landed but `dev` could not move, run `push.ts realign`.
- For any other refusal, report the script's words and stop.
