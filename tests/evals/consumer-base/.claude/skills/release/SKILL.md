---
name: release
description: >
  Cut a release the user asked for, the same way every time — preview it, run the release command on a
  task branch, take the release commit through handoff and review, push it alone under its own subject,
  then re-run the command so it tags the pushed commit and pushes that one tag. Use only when the user asks
  to cut, make or publish a release; never offer one. Takes an optional version, which the command
  otherwise computes.
argument-hint: "[version]"
---

# Release

Run this skill only **because the user asked** (`AGENT_WORKFLOW.md` §4b). The release command holds every guard — version, gate, changelog,
tag — and this skill only orders them. **A refusal is reported, never worked around**: no override flag the user did not name, no hand-typed
version, no hand-made tag.

1. **Preview** on an up-to-date, clean `main`: `bun run release --dry`. Add `<version>` only if the user named one. Read the version, the bump
   that chose it, and the `commit:` row, which shall read `here; tagged once pushed to the publishing branch`. Report a refusal, an unexpected
   version or another `commit:` row before you go on.
2. **Release on a task branch.** File a chore `Release <version>` under no epic and move it to `doing`. Branch `task/<id>` from `main`. Run
   `bun run release --allow-branch > /tmp/release-<version>.log 2>&1`; `--allow-branch` is the one flag this skill passes. The command runs
   `verify:scheduled`, writes the release files and commits `chore: release <version>`. A red gate or a refusal stops the release with the task
   in `doing`. File a defect the gate found as its own bug.
3. **Push it alone.** Hand the task off with the `handoff` skill and the scope `<id>=<sha>^..<sha>`, where `<sha>` is the release commit. The
   task's resolution also names the release gate that passed. Once it is reviewed, take the commit onto `main` with `git merge task/<id>`, a
   fast-forward because `main` has not moved since step 1. Push it with the `push` skill, **with the subject fixed to `chore: release <version>`**:
   the command finds the commit by its subject.
4. **Tag** on `main` after the push, which leaves `main` at the pushed commit: `bun run release`. The command tags the publishing branch's tip and
   pushes only that tag — **the command's push, never yours**. If it prints `The release commit has not reached <branch> yet`, finish step 3. Report
   any other refusal. A refused tag push has already deleted the local tag.
5. **Tell the user** the version, the release commit and the tag. Hand over the step that is theirs, from the host:
   `git push && git push --tags`. Do not run it or offer an alternative.
