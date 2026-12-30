---
title: The Release Workflow
description: "Resolves the next version from git history, promotes the changelog, commits and tags."
audience: consumer
---

# `@y-core/forge/tooling/release`

`forge release` resolves the next version from the commit subjects since the latest tag, promotes `CHANGELOG.md`, updates `package.json`, commits
them with the changelog's sections file and creates the tag. It pushes nothing: you push the commit and the tag from the host. It runs on Node.js
or Bun only. To attach the command to a CLI of your own, import it:

```ts
import { createReleaseCommand } from "@y-core/forge/tooling/release";
```

## Getting started

```json
{ "scripts": { "release": "forge release" } }
```

**Commit your work, then preview.** The resolution reads `<latest-tag>..HEAD`, so uncommitted work previews as "nothing to release":

```bash
bun run release --dry     # resolve the version and print what would happen; write nothing
bun run release           # bump, promote, gate, commit, tag
bun run release 2.1.0     # force a version greater than the latest tag
```

## Choosing the next version

A subject starting `major:` or `minor:` asks for that bump, and any other subject is a patch. The highest in the range wins, and the run prints the
winning commit as a `because:` row.

## Writing the changelog entry

Write entries under `[Unreleased]` as you go. The release retitles that section with the version and your local date, inserts a fresh `[Unreleased]`
above it, and commits it with the bump. A project with no changelog releases unchanged. The round-trip guarantees are [`BUILD_TOOLING.md`][bt-2d]
§2d's; the heading grammar is the changelog parser's, in [`@y-core/forge/tooling/gate`][gate-readme].

## Finishing a release over several runs

A release stays open until its tag exists, and each run brings it up to date with the working tree:

1. Run `bun run release`. It writes the release, then gates it. If the gate does not pass, it puts the files back and nothing is open. If it stops
   after the gate, because commit signing failed for example, or you interrupt it, the files stay written and the release stays open.
2. Commit more work, and add changelog entries under `[Unreleased]` or straight into `[<version>]`.
3. Run `bun run release` again. It folds every new entry into the one `[<version>]` section, runs the gate, then commits and tags.
4. Run `bun run release` once more. It prints `Already at <version> — nothing to release.`

The date on `[<version>]` changes only when its content does. If a tag fails to create after the commit landed, run the release again: it cuts only
the tag.

## Getting past a refusal

Run the release again after any failure; it never promotes the changelog twice. Some refusals have an `--allow-*`
flag and some have none:

| Refused because | Do instead |
| --- | --- |
| The working tree changes a path the release does not carry | Commit or set aside the changes; `--allow-dirty` defeats the guard |
| `[Unreleased]` is empty and commits exist | Write the entry; `--allow-empty-changelog` is for a tooling release with no entry |
| The previous tag is not an ancestor of HEAD | Recover the commits with `git reflog` and rebuild HEAD on the tag; no flag reaches this |
| A reachable remote does not carry the previous tag | Push it from the host with `git push origin refs/tags/<previous-tag>` |
| HEAD is detached, or not on the publishing branch | Check out the branch; `--allow-branch` for a deliberate release branch |
| The gate failed or could not run | Fix it, or name the gate with `gateCommand`; `--allow-unverified` tags an ungated tree |
| The refusal names a file it did not put back | Undo the release's change in that file by hand, keep your own edit and commit it, then release again |
| `gate-outdated`: HEAD or the working tree changed while the gate ran | Run the release again once nothing writes to the checkout, and ignore the files the gate leaves; `--allow-unverified` tags an ungated tree |
| `release-partial`: `package.json` changes more than its version, or a shipped section changed | Commit your own change first, or restore the file from HEAD; no flag reaches this |
| `version-mismatch`: another version is written, or committed and untagged | Release that version to finish it, then the next one |

The branch check only reports when `refs/remotes/origin/HEAD` is missing; `git remote set-head origin --auto` sets it.

## Staging files and choosing the gate

A release that touches more than `package.json` and the changelog, such as `bun.lock`, names its files in `config/release.config.ts`. A project
whose gate is not `bun run verify:push` names it there too:

```ts
// config/release.config.ts — optional
import { defineReleaseConfig } from "@y-core/forge/tooling/release";

export const releaseConfig = defineReleaseConfig({
  stageFiles: ["package.json", "CHANGELOG.md", "bun.lock"],
  gateCommand: ["bun", "run", "check"],
});
```

**Run `bun run verify:push` on the commit first, and the release is short.** The default gate is `bun run verify:push`, which repeats no
step that already passed:

| Since the last green `verify:push` | The release runs |
| --- | --- |
| Nothing changed, as when you recreate a deleted tag | only a step marked `everyRun`, or one whose `stamp` changed, such as `validate-changelog`, which reads the tags |
| Only the release's own edits: the version, `CHANGELOG.md` and `config/changelog-sections.json` | the steps that can read those files; every test suite's pass carries over |
| The changelog alone, as when you release a version again after fixing its notes | the whole gate |
| Anything else, including a file `stageFiles` adds or a changelog at another path | the whole gate |

After you rebuild a browser server or edit `node_modules`, run `bun run verify:push --fresh` before the release, because the gate sees neither. To
make a suite run at every release, set `releaseCarries: false` on its step ([`@y-core/forge/tooling/gate`][gate-production]).

The default gate also clears the release commit for a push ([`@y-core/forge/tooling/gate`][gate-production]). The release clears nothing, and
says so, under `--allow-unverified`, under a gate below `--tier push`, or when the commit does not hold exactly what the gate judged. Run
`bun run verify:push` on the commit before you push it.

`stageFiles` replaces the derived list, so name the changelog yourself. A release that promotes the changelog also commits its sections file,
`config/changelog-sections.json` unless `sectionsFile` names another, and `stageFiles` cannot leave it out. The config takes no `cwd`: pass
`--root` instead ([`BUILD_TOOLING.md`][bt-2h] §2h).

## Calling it from your own code

`resolveVersion` answers "what would the next version be?" without releasing anything. Each failure is a `ReleaseError` whose `kind` is a
[`ReleaseErrorKind`](./types.ts):

```ts
import { ReleaseError, resolveVersion } from "@y-core/forge/tooling/release";

try {
  const result = resolveVersion({ cwd: process.cwd(), tagPrefix: "v" });
  console.log(result.version, result.reason, result.previous); // "1.3.0" "auto-minor" "v1.2.4"
} catch (err) {
  if (!(err instanceof ReleaseError && err.kind === "version-not-greater")) throw err;
}
```

`createReleaseCommand({ cwd })` returns the `Command` `forge release` runs, without the config-module lookup and the `--config` and `--root` flags.

## Gotchas

- **The release commit runs no git hook**: it is written with `git commit-tree`, and the gate is the check that runs before it.

## See also

- [`BUILD_TOOLING.md`][bt-2a] §2a–§2e and [§2j][bt-2j] — the rulings behind the release workflow

[bt-2a]: ../../../docs/BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow
[bt-2d]: ../../../docs/BUILD_TOOLING.md#2d-changelog-promotion--the-unreleased-contract
[bt-2h]: ../../../docs/BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered
[bt-2j]: ../../../docs/BUILD_TOOLING.md#2j-the-checkout-and-the-amend-floor
[gate-production]: ../gate/README.md#clearing-a-commit-for-a-push
[gate-readme]: ../gate/README.md
