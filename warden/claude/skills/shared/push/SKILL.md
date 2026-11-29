---
name: push
description: >
  Push reviewed work to the server as one commit the user approved — read the reviewed tips, report what a candidate sha would push, reopen
  each task the candidate drifted from, ask the user to approve the sha and its subject, then push with the push script and report what its
  clean found. Use on a `cc-reviewer` verdict that closed tasks, or when asked to push. Takes a candidate sha, and defaults to local `main`.
argument-hint: "[sha]"
---

# Push

This skill pushes one candidate, a sha on local `main`, to `origin/main` as one commit. Pushing is yours alone (`AGENT_WORKFLOW.md` §4b), the
user approves each push, and **what is pushed is what was reviewed**, file by file (§5b). The script holds every gate and runs them again at
the push; this skill orders the steps and asks the question. The wave is not the push unit: a push is a decision the user makes per sha.

1. **Read the reviewed tips.** `git for-each-ref --format='%(refname:lstrip=2)' refs/review` lists each task that was handed off and not yet
   pushed. Call `get_task` for each. A `done` task's resolution starts `reviewed <tip>;`, and that pair is one `--reviewed <id>=<tip>`. Leave
   out a task in any other lane: it is not reviewed.
2. **Read the status** of the candidate `<X>`, local `main` unless you were given another sha:

   ```bash
   bun .claude/skills/push/scripts/push.ts status <X> --reviewed <id>=<tip> …
   ```

   The script fetches and moves no ref. It prints the candidate's full sha and tree, the coverage, each stale task, each uncovered file, new
   structure and whether the check is already green on the tree.
   - If `origin/main` is not an ancestor of the candidate, rebase `main` onto it and read the status again.
   - If a file is uncovered, no reviewed scope holds it. Hand off the task that owns it, or take an earlier candidate that leaves it out.
3. **Reopen each stale task.** A `stale:` line names the task, its drifted files and the scope that reopens it on the candidate. Invoke the
   `handoff` skill with the printed `'<id>=<scope>' --since <id>=<reviewed tip>`, exactly as printed.
   Then stop: the push waits for the verdict, and starts again at step 1.
4. **Ask the user** with `AskUserQuestion` to approve the candidate's full sha and the subject. Show what the push would carry:
   - the coverage, and the tasks it carries with their epics and waves — an incomplete wave is information, never a hold;
   - the new structure, which the user approves or refuses by name;
   - whether the push closes an epic, which it does when it carries the last open task of one;
   - the check.

   The user chooses the subject: propose a short why with no task id, trailer or file list.
   **The approval binds the candidate's tree and the subject**: if either changes, ask again. Pass `--structure-approved` only when the user
   approved the structure listed in this question.
5. **If the push closes an epic, run the full gate.** Send `bun run verify` on the candidate to `cc-tester`. A red verdict is filed as a bug in
   the same wave, and the push waits for it. On a green verdict, step 6 adds `--full --checked <X>`.
6. **Push** with one call:

   ```bash
   bun .claude/skills/push/scripts/push.ts push <X> --subject "<approved subject>" --reviewed <id>=<tip> … [--full --checked <X>] [--structure-approved]
   ```

   The script runs every gate of step 2 again, and the task check through its cache. It makes the commit, moves `main` and runs
   `git push origin main`, then its clean step. Report the candidate, the pushed commit and `tree equal` from its first line.
7. **Report the clean.** The push ends with the clean report; `push.ts clean --ids <id>,<id>` runs it alone. A `repaired` item is done. Report
   each `attention` item to the user, who owns it.

**A refused push is information. Never force past it:**

- If `origin/main` moved while the push ran, the script has put `main` back. Go back to step 2.
- If the work tree has uncommitted changes, stop and tell the user.
- For any other refusal, report the script's words and stop.
