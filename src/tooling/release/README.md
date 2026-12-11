---
title: The Release Workflow
description: "Resolves the next version from git history, promotes the changelog, commits and tags."
audience: consumer
---

# `@y-core/forge/tooling/release`

`forge release` cuts a release from what git already knows. It resolves the next version from the commit subjects since the latest tag, refuses a
few states it guards against, promotes `CHANGELOG.md`, updates `package.json`, commits both, and creates the tag. It pushes nothing: the
user pushes the commit and the tag from the host.

It stages exactly what it wrote, so most projects configure nothing. Most use is the command line. To attach the command to a CLI of your own,
import it:

```ts
import { createReleaseCommand } from "@y-core/forge/tooling/release";
```

**Node.js / Bun only.** This namespace shells out to `git` and reads and writes `package.json` and the changelog. Do not import it into a Cloudflare
Worker or a client bundle.

```bash
forge release --dry     # resolve the version and print what would happen; write nothing
forge release           # bump, promote, commit, tag
forge release 2.1.0     # force the version; refused unless it is greater than the latest tag
```

The release path and its refusals are [`BUILD_TOOLING.md`][bt-2a] §2a's; this file teaches the use.

---

## Getting started

```json
{ "scripts": { "release": "forge release" } }
```

Run the preview first. It resolves the version and prints what would happen, writing nothing:

```bash
bun run release --dry
bun run release
```

`forge release --help` lists the flags. Each `--allow-*` flag gets past one refusal, and [Getting past a refusal](#getting-past-a-refusal) says
when that is right.

**Commit before you dry-run.** The resolution reads `<latest-tag>..HEAD`. If the work is still uncommitted, a preview reports "nothing to
release" rather than the version a real release would produce.

---

## Choosing the next version

The bump comes from commit subjects, and the highest one in the range wins:

```bash
git commit -m "major: rewrite kernel ABI"    # → next major
git commit -m "minor: add export panel"      # → next minor
git commit -m "fix snapping tolerance"       # → next patch, the default
```

A range holding both a `major:` and a later `fix …` releases as a major — every subject in the range is read, not only the tip. The run prints the
commit that won as a `because:` row beside the version.

Pass a version explicitly when the derivation would be wrong — a `1.0.0` that no subject prefix can ask for, say. An explicit version is rejected
unless it is greater than the latest tag.

Some resolutions write nothing and are not failures: **no tags yet** releases `0.0.1`, **no commits since the latest tag** reports "already at" and
stops, and **a tag that already exists** stops before any write.

---

## Writing the changelog entry

Write entries under `[Unreleased]` as you go. The release promotes that section in place and retitles it with the resolved version and the
releaser's local date. It inserts a fresh empty `[Unreleased]` above it and appends a compare link built from `package.json`'s `repository`
URL. The heading grammar and the round-trip guarantees are [`BUILD_TOOLING.md`][bt-2d] §2d's.

**The promoted changelog ships in the release commit with the bump**, because `stageFiles` defaults to exactly what the release writes. A file
you have already committed yourself is left out of it, since the release commits only what still differs from HEAD.

A project with no changelog releases unchanged — promotion is skipped, not failed. `changelogFile` renames the file the release looks for.

---

## Finishing a release over several runs

A release stays open until its tag exists. You can keep working after the first run, and each run brings the release up to date with the
working tree. This sequence is supported:

1. Run `bun run release`. It runs the gate, bumps `package.json` and promotes `[Unreleased]` into `[<version>]`. When it stops before the
   commit, because signing the commit failed for example, the release stays open.
2. Commit more work, with or without the release files.
3. Add changelog entries, under `[Unreleased]` or straight into `[<version>]`.
4. Run `bun run release` again. It folds every new entry into the one `[<version>]` section, writes only the files that changed, runs the gate
   over them, then commits and tags.
5. Run `bun run release` once more to confirm. It prints `Already at <version> — nothing to release.`

**The date on `[<version>]` stays put unless the content changed.** A rerun with no new entry keeps it; a rerun that folds one in, or finds
an entry written into `[<version>]` itself, takes today's date. **A release file you have already committed is not committed again**, and
when every one of them is, the run tags HEAD with no commit. The states behind this are [`BUILD_TOOLING.md`][bt-2a] §2a's.

---

## Getting past a refusal

Some refusals have an `--allow-*` flag and some have none. Read the ones with none twice.

| Refused because | Do instead |
| --- | --- |
| The working tree changes a path the release does not carry, an untracked file included | Commit the changes, or set them aside; `--allow-dirty` defeats the guard's only purpose |
| `[Unreleased]` is empty and commits exist | Write the entry; `--allow-empty-changelog` is for a tooling release with no entry |
| The changelog does not parse | Fix the document — no flag reaches this one |
| The previous tag is not an ancestor of HEAD | Recover the rewritten commits with `git reflog` and rebuild HEAD on the tag — no flag reaches this one |
| A reachable remote does not carry the previous tag | Push it from the host with `git push origin refs/tags/<previous-tag>`, then release |
| HEAD is detached | Check out the branch being released; `--allow-branch` if that was meant |
| HEAD is not on the branch the remote publishes from | Switch branch; `--allow-branch` for a deliberate release branch |
| The gate failed | Fix what it reported; `--allow-unverified` tags a tree no gate has passed |
| The gate could not be run | Name this project's gate with `gateCommand`; `--allow-unverified` releases without one |
| The commit failed with the version already written | Fix the cause (commit signing, most often) and run the release again; it writes only what still differs |
| `release-partial`: `package.json` changes more than its version, or the changelog edits a section that already shipped | Commit a `package.json` change of your own first, or restore the file from HEAD with `git show HEAD:./<file> > <file>` — no flag reaches this one |
| `version-mismatch`: another version is already written, or committed and untagged | Run the release again with that version to finish it, then release the next one |
| The release commit changed a path it never staged, or none | Undo it with `git reset HEAD^`, which the error names; no tag is cut — no flag reaches this one |

**Run the release again after any failure**: every run re-derives the release from the working tree and never promotes the changelog twice
([Finishing a release over several runs](#finishing-a-release-over-several-runs)).

**Every refusal except the clean-tree check, the branch check and the gate fires under `--dry` too**, so a preview never hides the refusal it
previews.

**The branch check reports rather than refuses when the remote names no publishing branch.** `refs/remotes/origin/HEAD` is written by `git clone`
and by `git remote set-head`, so a repository created locally and pushed has none until you run `git remote set-head origin --auto`. A detached
HEAD is refused either way.

The ancestry and `tag-unpushed` checks enforce the tag floor ([`BUILD_TOOLING.md`][bt-2j] §2j).

---

## Staging files the release did not write

A config module is for a release that touches something beyond `package.json` and the changelog — a lockfile, a monorepo's sibling manifests,
a version constant in source:

```ts
// config/release.config.ts — optional
import { defineReleaseConfig } from "@y-core/forge/tooling/release";

export const releaseConfig = defineReleaseConfig({ stageFiles: ["package.json", "CHANGELOG.md", "bun.lock"] });
```

**`stageFiles` replaces the derived list rather than adding to it**, so name the changelog yourself if you still want it staged. `sectionsFile`
is staged on every run that promotes a changelog, whatever `stageFiles` names.

**The module is held to its fields before anything is written.** An unknown field, a field of the wrong type or an empty `gateCommand` is
refused by name. `cwd` is one such field: pass `--root`, or run from the app forge is installed into ([`BUILD_TOOLING.md`][bt-2h] §2h). A
`--config` naming a missing file is an error; only the unnamed default may be absent.

---

## Choosing the gate

**The gate that decides the release runs locally, before the tag exists** ([`BUILD_TOOLING.md`][bt-2a] §2a). The gate is `bun run verify`
unless the release config names another, so a project whose script is called something else says so once:

```ts
// config/release.config.ts
import { defineReleaseConfig } from "@y-core/forge/tooling/release";

export const releaseConfig = defineReleaseConfig({ gateCommand: ["bun", "run", "check"] });
```

---

## Calling it from your own code

`resolveVersion` answers "what would the next version be?" without releasing anything:

```ts
import { resolveVersion } from "@y-core/forge/tooling/release";

const result = resolveVersion({ cwd: process.cwd(), tagPrefix: "v" });
result.version; // "1.3.0"
result.reason; // "auto-minor"
result.previous; // "v1.2.4" | null
result.evidence?.commit?.subject; // "minor: add export panel" — set only on an auto-* reason
```

Every failure is a `ReleaseError` carrying a discriminated `kind`, so a caller can branch instead of matching on message text. The kinds are the
`ReleaseErrorKind` union in `src/tooling/release/types.ts`:

```ts
import { ReleaseError, resolveVersion } from "@y-core/forge/tooling/release";

try {
  resolveVersion({ cwd, tagPrefix: "v", explicit: "0.9.0" });
} catch (err) {
  if (err instanceof ReleaseError && err.kind === "version-not-greater") {
    console.error("Pick a version higher than the latest tag.");
  } else {
    throw err;
  }
}
```

To register a release inside a CLI of your own, `createReleaseCommand({ cwd })` returns the `Command` — the same one `forge release` runs, minus the
config-module lookup and the `--config` and `--root` flags.

---

## Gotchas

**Import the changelog parser and the semver primitives from [`@y-core/forge/tooling/gate`][gate-readme]**, not from here.

**The git and `package.json` helpers are unpublished** ([`BUILD_TOOLING.md`][bt-2c] §2c).

**The release commit runs no git hook.** It is written with `git commit-tree`, so a `pre-commit` or `commit-msg` hook never sees it; the gate is
the check that runs before it.

**The clean-tree check reads the same listing as the gate record**: every path the working tree changes against HEAD, and every untracked file
`.gitignore` does not exclude, whatever `status.showUntrackedFiles` says.

**A tag that fails to create after the commit landed is resumed, not cleaned up.** The message names the commit as unpushed and untagged. Run
the release again: it finds the release commit at HEAD, writes and commits nothing, and cuts only the tag. It runs the gate again only when no
gate record covers that commit.

**The gate record lives in the repository's git directory**, as `forge-release/<tag>.json`, out of the working tree, so a linked worktree
shares it.

---

## See also

- [`@y-core/forge/tooling/gate`][gate-readme] — the changelog parser and the semver primitives this namespace builds on
- [`@y-core/forge/tooling/cli`][cli-readme] — the command framework `createReleaseCommand` returns a `Command` of
- [`BUILD_TOOLING.md`][bt-2a] §2a–§2e and [§2j][bt-2j] — the rulings behind the release workflow

[bt-2a]: ../../../docs/BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow
[bt-2c]: ../../../docs/BUILD_TOOLING.md#2c-git-and-manifest-internals
[bt-2d]: ../../../docs/BUILD_TOOLING.md#2d-changelog-promotion--the-unreleased-contract
[bt-2h]: ../../../docs/BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered
[bt-2j]: ../../../docs/BUILD_TOOLING.md#2j-the-checkout-and-the-amend-floor
[cli-readme]: ../cli/README.md
[gate-readme]: ../gate/README.md
