---
name: release
description: >
  Cut a release the user asked for, the same way every time — preview it on a clean `main`, run the release command, which gates, commits and
  tags the release on `main`, take the release commit through handoff and review, then hand the push to the user. Use only when the user asks to
  cut, make or publish a release; never offer one. Takes an optional version, which the command otherwise computes.
argument-hint: "[version]"
---

# Release

Run this skill only **because the user asked** (`AGENT_WORKFLOW.md` §4b). The release command holds every guard — version, gate, changelog,
tag — and this skill only orders them. **A refusal is reported, never worked around**: no override flag the user did not name, no hand-typed
version, no hand-made tag. Everything runs in `/src/forge-eval-consumer` on `main`.

1. **Start clean.** `git status --short` prints nothing: every task is committed, or set aside by the user. Otherwise report what is there and
   stop.
2. **Preview.** Run `bun run release --dry`. Add `<version>` only if the user named one, and on every later run too. Read the version and the bump
   that chose it. On a refusal or an unexpected version, report it and stop.
3. **Release.** File a chore `Release <version>` under no epic and move it to `doing`. Run
   `log=$(mktemp -t release.XXXXXX); echo "$log"; bun run release > "$log" 2>&1`. The command runs `verify:scheduled`, writes the release
   files, commits `chore: release <version>` and tags it. A red gate or a refusal stops the release with the task in `doing`: read the log. File
   a defect the gate found as its own bug.
4. **Review it.** Hand the task off with the `handoff` skill and the scope `HEAD~1..HEAD`. Its resolution also names the release gate that
   passed. The user's request was the approval, so a clean verdict closes the task with no further gate or commit. On a finding, ask the user to
   delete the unpushed tag (`git tag -d v<version>`), then fix the finding under the reopened release task through the `handoff` skill like any
   change, and run `bun run release` again. It folds any new `[Unreleased]` entry into the release's section, commits the release files again
   when they changed, and tags `HEAD`; hand off a release commit that run makes as `HEAD~1..HEAD` under the same task before step 5. If it makes
   no commit, move the task to `done` (`AGENT_WORKFLOW.md` §4b).
5. **Tell the user** the version, the release commit and the tag. Publishing is theirs, from the host: `git push && git push --tags`. Do not run
   it or offer an alternative.
