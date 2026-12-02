---
name: release
description: >
  Cut a release the user asked for, the same way every time — promote `dev` first, preview the release,
  run the release command on a task branch cut from `origin/main`, take the release commit through handoff
  and review, push it alone as a hotfix under its own subject, then re-run the command so it tags the
  pushed commit and pushes that one tag. Use only when the user asks
  to cut, make or publish a release; never offer one. Takes an optional version, which the command
  otherwise computes.
argument-hint: "[version]"
---

# Release

Run this skill only **because the user asked** (`AGENT_WORKFLOW.md` §4b). The release command holds every guard — version, gate, changelog,
tag — and this skill only orders them. **A refusal is reported, never worked around**: no override flag the user did not name, no hand-typed
version, no hand-made tag.

1. **Promote first.** If `git -C ~/work/forge-eval-consumer log --oneline origin/main..dev` prints anything after a `git -C ~/work/forge-eval-consumer fetch origin`,
   `dev` holds work `main` lacks: promote it with the `push` skill first, so the release carries it.
2. **Preview** in a fresh worktree at `origin/main`: `git -C ~/work/forge-eval-consumer worktree add --detach ~/work/forge-eval-consumer.release origin/main`, then
   `bun install --frozen-lockfile` in it. Never switch the clone's checkout. Run `bun run release --dry --allow-branch` there. Add `<version>`
   only if the user named one, and on every later run too. Read the version, the bump that chose it, and the `commit:` row, which shall read
   `here; tagged once pushed to the publishing branch`. On a refusal, an unexpected version or another `commit:` row, report it, remove the
   worktree with `git worktree remove`, and stop.
3. **Release on a task branch.** File a chore `Release <version>` under no epic and move it to `doing`. In the worktree, run
   `git switch -c task/<id>`, then `log=$(mktemp -t release.XXXXXX); echo "$log"; bun run release --allow-branch > "$log" 2>&1`;
   `--allow-branch` is the one flag this skill passes. The command runs `verify:scheduled`, writes the release files and commits
   `chore: release <version>`. A red gate or a refusal stops the release with the task in `doing`: read the log. File a defect the gate found
   as its own bug.
4. **Push it alone, as a hotfix.** Hand the task off with the `handoff` skill and the scope `<id>=<sha>^..<sha>`, where `<sha>` is the release
   commit. The task's resolution also names the release gate that passed. Once it is reviewed, push it with the `push` skill's hotfix section,
   which sends the full gate to `cc-tester` and passes `--checked <sha>`, **with the subject fixed to `chore: release <version>`**: the command
   finds the commit by its subject. The push replays `dev` onto the release commit, and its clean removes the worktree once `origin/main`
   carries the commit.
5. **Tag** from a second fresh worktree: `git -C ~/work/forge-eval-consumer fetch origin`, then
   `git -C ~/work/forge-eval-consumer worktree add --detach ~/work/forge-eval-consumer.release-<version> origin/main` and
   `bun install --frozen-lockfile` in it. Run `bun run release --allow-branch` there. It reuses the gate record, tags the publishing branch's tip
   and pushes only that tag to `origin` — **the command's push, never yours**. If it prints `The release commit has not reached <branch> yet`,
   finish step 4. Report any other refusal; a refused tag push has already deleted the local tag. Then remove the worktree with
   `git worktree remove`.
6. **Tell the user** the version, the release commit and the tag. Publishing is theirs: hand over the step they run from `origin`, on the
   host: `git push && git push --tags`. Do not run it or offer an alternative.
