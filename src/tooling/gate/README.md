---
title: The Verification Gate
description: "The verify command over a declared step table, a pre-built step per check forge ships, and the changelog and semver parsers it reads version state with."
audience: consumer
---

# `@y-core/forge/tooling/gate`

Use this namespace to wire a repository's verification gate, add a check to it, or read a repository's version state. `forge verify` runs the
rows of one table, `config/steps.config.ts`, for the tier you ask for. It runs under Node.js or Bun only.

```ts
import { createCloudflareWorkerSteps, createTierRef, defineStepsConfig, mergeTiers, type StepTiers } from "@y-core/forge/tooling/gate";
```

## Getting started

`config/steps.config.ts` exports `stepsConfig` and nothing else ([`CONFIG_BASELINE.md`][cb-6] §6). The usual table is a preset plus your own
rows, and a check forge ships no step for is a plain `cmd` row:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";

export const stepsConfig = defineStepsConfig({
  tiers: mergeTiers(createCloudflareWorkerSteps({ assetConfig: "config/assets.config.ts", browser: true }), {
    static: [{ label: "check:bindings", tail: 30, cmd: ["bun", "run", "tools/check-bindings.ts"] }],
  }),
});
```

`Step` documents a row's fields. Wire the `verify` scripts of [`CONFIG_BASELINE.md`][cb-4] §4, and pick the tier for the moment from
[`TESTING.md`][t-apps-6a] §6a.

## Starting from a preset

Each preset alone is a whole gate: `tiers: createCloudflareWorkerSteps()`. Merge one complete preset, never two. To put a row earlier in a tier
than `mergeTiers` puts it, write that tier's list yourself:

```ts
import { createCloudflareWorkerSteps, defineStepsConfig } from "@y-core/forge/tooling/gate";

const preset = createCloudflareWorkerSteps();

export const stepsConfig = defineStepsConfig({ tiers: { ...preset, static: [myStep, ...(preset.static ?? [])] } });
```

`createCloudflareWorkerSteps(options?)` gates a Worker application, and `createLibrarySteps({ root, pkg })` a library published under an
`exports` map. Each option of the Worker preset turns on the rows for one thing your repository has: `CloudflareWorkerStepOptions` names
each option and the rows it turns on, in its TSDoc.

**The row `validate-preset-options` warns of each such option you leave out, and names the rows your gate lacks.** Set the option, or pass `false`
where your repository has no use for those rows. A warning does not fail the gate.

The documentation, changelog and design rows come from `createWardenAppSteps` in `@y-core/forge/warden/steps`; merge them onto your table.

Some rows have no opt-out, such as `validate-dev-boundary`: name the app's dev-only code `*.dev.ts`, and put code the shared path calls behind
its `#app/relax` alias ([`src/relax/README.md`][relax-readme]).

### Holding secrets to the declaration

The Worker preset holds your app's secrets to their declaration ([`src/config/README.md`][config-secrets]). Each finding names its fix, and
`forge cf sync --commit` settles a `secrets.required` finding ([`src/tooling/cf/README.md`][cf-secrets]).

## Configuring a check

Every validator forge runs on itself is a step builder named for its check, such as `createExportsStep`. Its config goes to the builder, in the
step table, and its TSDoc says what its row fails. Pass `StepOptions` as the last argument to change what the row depends on or watches:

```ts
// config/steps.config.ts
import { createExportsStep } from "@y-core/forge/tooling/gate";

createExportsStep({ root: ROOT, packageName: pkg.name, exports: pkg.exports, files: pkg.files, sealedInternal: ["src/internal/mod.ts"] });
```

The other builders configure the same way. Some take more:

- `createMarkdownStep` takes `rules: { <rule>: "off" }` and an `exclude` list for generated trees.
- `createModernCssStep` takes a `!`-prefixed source to exclude a subtree, and `deferred` entries that each name a path, a rule and an `owner`.
- `createDbSteps({ root, exercises, graph })` narrows the database rows to the namespaces they exercise; merge it in place of `db: true`.
- A check from [`@y-core/forge/tooling/lint`][lint-readme] names its rule id in each finding.

## Gating the comment budget

List `createCommentBudgetStep` in your `static` tier ([`FORGE_CONSUMPTION.md`][fc-1d] §1d). `mergeTiers` takes two tables, so nest the calls:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, createCommentBudgetStep, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";
import { createWardenAppSteps } from "@y-core/forge/warden/steps";

export const stepsConfig = defineStepsConfig({
  tiers: mergeTiers(
    mergeTiers(createCloudflareWorkerSteps({ root: ROOT }), createWardenAppSteps({ root: ROOT, packageName: pkg.name })),
    { static: [createCommentBudgetStep({ root: ROOT, sources: ["src", "config"] })] },
  ),
});
```

To adopt it on a tree that already fails, pass `baseline: "config/comment-budget-baseline.json"` and run
`forge verify --only validate-comment-budget --fix` once.

## Gating unused exports

An application passes `unusedExports: { packageName, baseline }` to `createCloudflareWorkerSteps`. A library lists
`createUnusedExportsStep({ root, sources, exports, packageName, baseline })` in its `static` tier.
Write the first baseline with `bun run verify --only validate-unused-exports --fix`. If a tool reads an export by path and nothing imports
it, put `/* dead-code-allow: unused-export — <reason> */` on its line ([`FORGE_STRUCTURE.md`][fs-11a] §11a).

## Gating what each operation's queries cost

Declare your app's D1 operations in `tests/query-budget.ts` ([how, and what each rule fails][testing-budget]), then set `queryBudget`:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

createCloudflareWorkerSteps({ db: true, queryBudget: true });
```

The `runtime` tier then ends with the row `db:queries`, which runs each operation on a local D1 and needs `wrangler` installed.

| `queryBudget` | What the preset does |
| --- | --- |
| `true` | Reads `tests/query-budget.ts` |
| `{ module, watches }` | Reads `module` in its place, and runs the row under `--affected` for the globs in `watches`; both are optional |
| `false` | Leaves the row out, for an app with no D1 database |

By default the row watches `sources`, `tests/**` and the module. A migration under `config/` also runs it, as a gate-wide input. If yours are
elsewhere, list them in `watches` with the default globs, which your list replaces.

In a table you write yourself, add `createQueryBudgetStep({ root, module })` to `runtime`. It watches `src/**` in place of `sources`.
`checkQueryBudget` is the check on its own.

## Holding each barrel to its own files

List `createBarrelDisciplineStep({ root, packageName, exports, sources })` in your `static` tier. Each finding names its fix, and
[`FORGE_STRUCTURE.md`][fs-11c] §11c rules on what a barrel may export.

## Failing a file nothing loads

Pass `reachableFiles` to `createCloudflareWorkerSteps`, and name in `appModules` each module a loader imports by a default path. A library lists
`createReachableFilesStep` in its `static` tier with the same options, plus `root` and `sources`:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, DEFAULT_STEPS_CONFIG } from "@y-core/forge/tooling/gate";

createCloudflareWorkerSteps({ reachableFiles: { appModules: [DEFAULT_STEPS_CONFIG] } });
```

Import a published default path rather than spell it: `DEFAULT_RELEASE_CONFIG`, `DEFAULT_FEATURE_MANIFEST` and `SECRETS_MODULE_DEFAULT` come
from `tooling/release`, `tooling/curate` and `tooling/cf`. If a test loads a file by a path the step cannot read, put
`/* dead-code-allow: unreachable-file — <what loads it> */` on its first line ([`FORGE_STRUCTURE.md`][fs-11d] §11d).

## Proving that tests notice a change

Install `oxc-parser`. `createCloudflareWorkerSteps` then runs the row `red-proof` in the `unit` tier. `redProof` configures it, and
`redProof: false` leaves it out.

**The row proves each change once.** It judges everything since the nearest commit already proved: one whose files a green run judged, or that a
green `verify:push` cleared. That is usually `HEAD`, so only what you have not committed. A commit made without the gate is judged by the next run.

Where no commit is proved yet, it starts where `HEAD` left `origin/main`. In a fresh clone, or without an `origin/main`, it judges only what you
have not committed, and warns.

In a table you write yourself, list it after your test step:

```ts
// config/steps.config.ts
import { createRedProofStep, createTestStep } from "@y-core/forge/tooling/gate";

const tiers = {
  unit: [createTestStep({ sources: ["src"] }), createRedProofStep({ root: process.cwd(), sources: ["src"] })],
};
```

The row alters the changed code, one piece at a time, and runs the nearest `bun test` files against each piece. It forces
conditions, drops the operands of `&&` and `||`, and deletes throws, early returns and expression statements. In an existing file it also puts each
changed block back to its old text. A finding names the line no test noticed: add a test that fails without it. If nothing observable changes, add
an entry to `exempt` with the file, the exact code and a reason. Where the file repeats that code, also give `within`, a longer quote that the file
holds once.

**A green step shows that a test noticed each alteration it counts, not that every changed line is guarded.** A changed block is put back as one
piece, so a test that notices any part of it settles the whole block. Some changes are neither altered nor listed, such as a source file deleted
whole and an import or re-export changed on its own. A guard that such a change could drop needs a test of its refusal. Warnings name other code
that is left to you:

- `unproved, because no bun test file loads it` names a changed file with no test. Add one, or use `forge red-proof` below.
- `only … are altered in` names each new file that holds code and that a test loads. It has no old text to put back, so its other code, such as a
  constant or `return role === "admin"`, is never altered. Prove what matters with `forge red-proof`.
- `not counted` lists code removed from a file that remains, and each alteration that gave no proof, with the reason. Prove a guard among the
  alterations with `forge red-proof`. For removed code, check that you meant to remove it.

**A later run keeps each alteration that failed a test, while its source file and that test file are unchanged**, whether the first run finished,
was interrupted or was killed. After an edit to either file, it runs that one test first, and the nearest test files only if that test
passes. An edit during a run stops the saving, and the row says so.

It does not see a change to a helper the test loads, or to an ignored file. To try every alteration again, delete the record and run the gate
afresh. A commit that `verify:push` cleared stays proved:

```bash
rm "$(git rev-parse --git-path forge-red-proof.json)"
forge verify --fresh
```

Progress goes to stderr, or to `onProgress` where you pass it.

**Exclude a source whose altered code could do harm**, such as one that deletes files or runs a `kill` command, with a `!` entry in `sources`.
Altered code runs with your rights, and only its `process.kill` is held to its own run.
Where there is no `/proc`, as on macOS, a process may signal only itself, so tests that signal another fail there.

For code that only a Playwright or workerd spec covers, prove one removal at a time:

```bash
forge red-proof --file src/guard.ts --remove 'if (n < 0) return "refused";' -- playwright test e2e/guard.spec.ts
```

It runs the command on a copy of your working tree, first whole and then without the code. The copy leaves out files that git ignores, such as
`.forge/assets.ts`. Where the tests load one, generate it first: `-- sh -c 'forge assets build && playwright test e2e/guard.spec.ts'`.
Check that the failure it prints is the one you expect.

## Running and narrowing a run

`forge verify --help` lists every flag. `createGateCommand` embeds the gate where the binary cannot serve:

```ts
import { execute, resolveAppRoot } from "@y-core/forge/tooling/cli";
import { createGateCommand } from "@y-core/forge/tooling/gate";

import { stepsConfig } from "./config/steps.config";

await execute(createGateCommand({ cwd: resolveAppRoot(), tiers: stepsConfig.tiers, gateInputs: stepsConfig.inputs }));
```

## Running only what a change touches

Builders derive `watches` from their config. Pass `watches` to replace the list, or `null` to run the row on every change. Leave it off a
Playwright row ([`TEST_RUNNERS.md`][tr-6] §6). Add gate-wide inputs, which run every step when they change, as the table's `inputs`:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, createLintStep, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";

export const stepsConfig = defineStepsConfig({
  inputs: ["tools/gate/**"],
  tiers: mergeTiers(createCloudflareWorkerSteps(), { static: [createLintStep({ sources: ["src/"], watches: null })] }),
});
```

## Running a passed step again

The gate remembers each step that passed on the current files and does not run it again, at any tier. After `verify:review`, `verify:commit` runs
only the steps `runtime` adds. A green run ends with the tree it speaks for:

```text
✓ verify — 4 steps passed, 63 reused (12.3s) — tree 4b825dc642cb6eb9a060e54bf8d69288fbee4904
```

A changed file, step table, forge or Bun version makes every step run again. `--only` and `--affected` neither use nor record a pass.

**Pass `--fresh` after you change something the gate cannot see**: a `node_modules` that disagrees with the lockfile, a browser server rebuilt at
the same version, or an ignored file your tests read. For a row of your own that reads such an input every time, declare one of these:

| The row | Declare |
| --- | --- |
| Reads or writes a file git ignores, or reads its tier | `everyRun: true`, and it runs every time |
| Reads an input you can name in a string, such as a tool's version | `stamp`, and it runs when the string changes |

## Clearing a commit for a push

A green `bun run verify:push` on a clean checkout clears that commit, and a `pre-push` hook on your host refuses a guarded push of any other
([`BUILD_TOOLING.md`][bt-2j] §2j):

| Push to | Refused when |
| --- | --- |
| `main` | the commit is not cleared, the push is not a fast-forward, or it deletes the branch |
| `production` | the same, or the commit is not on `main` yet |
| a version tag, `v` and a digit | the commit is not cleared, or not on `main` yet |
| anything else | never |

Run the gate once per push, not per commit, then push each ref on its own, `main` first:

```bash
bun run verify:push                  # in the container
git push origin main                 # on the host, as is each push below
git push origin refs/tags/v1.2.0     # a release
git push origin main:production      # an app going live
```

Push by the name of a remote. The hook reads `main` from the remote's tracking ref, so it refuses `production` and a version tag pushed to a URL.
An app's deploy steps are the [`tooling/cf` README][cf-live]'s.

The gate prints `✓ <sha> may be pushed` when it clears the commit. It clears none when you have uncommitted changes, or under `--only`,
`--affected` or a `--config` of your own. If you ran it just before committing, run it again: it repeats no step that passed, and clears the new
commit.

`git push --no-verify` skips the hook. Keep it for an emergency, because nothing then proves the gate passed.

### Carrying a pass into a release

`forge release` changes the version and the changelog, then runs `verify:push`. When `verify:push` passed on `HEAD`, only the steps that
can read those files run, and one line counts the steps carried over. The unit suite, the Playwright steps and `red-proof` always carry
over. To run one at every release, opt its row out:

```ts
import { createTestStep } from "@y-core/forge/tooling/gate";

createTestStep({ releaseCarries: false });
```

A row whose `stamp` changed runs again.

Set `releaseCarries: true` on a slow step of your own whose verdict cannot depend on the version or the changelog. Without it, a step that
declares no `watches` runs at every release. [The release README][release-gate] lists what makes the whole gate run.

### Installing the hook on the host

**Read `install.sh` and `pre-push.sh` before each run**, because the container can write both.

Run this on the host in the checkout of each app and library, once its `package.json` declares `verify:push`. It is safe to run again:

```bash
sh node_modules/@y-core/forge/src/tooling/gate/hooks/install.sh
```

In forge's own checkout, run `sh src/tooling/gate/hooks/install.sh`. The script writes only inside that repository's `.git`, so no other repository
changes.

- **Run it again in each new clone.** Git clones neither the hook nor its config, and an unguarded clone gives no warning.
- **Run it again when the changelog says the hook changed.**
- **If it says to upgrade git and you cannot**, copy `pre-push.sh` to the repository's `.git/hooks/pre-push` and make it executable.
- The hook runs beside the repository's own hooks.

## Requiring a tool that may be missing

A row declares `requires` for a tool the machine may not have; `StepBase.requires` and `StepRequirement` say what each field does and how
an absent tool ends the row at each tier. When you pass a `probe`, probe for the thing itself, not the CLI that uses it.

`createBrowserStep` requires the Playwright server that `PW_TEST_CONNECT_WS_ENDPOINT` names. It and `createWorkerdStep` spawn the installed
`playwright test`, so declare both projects in your `playwright.config.ts` and make your `test:browser` and `test:workerd` scripts match.

## Running Firefox and WebKit

Merge `createCrossEngineStep()` into your `push` tier, and declare the projects with `createCrossEngineProjects` from
[`@y-core/forge/tooling/playwright`][playwright-readme]:

```ts
import { createCloudflareWorkerSteps, createCrossEngineStep, mergeTiers } from "@y-core/forge/tooling/gate";

mergeTiers(createCloudflareWorkerSteps({ browser: true }), { push: [createCrossEngineStep()] })
```

The row needs the compat Playwright server: start it with `devctl infra up playwright-compat`, and set `PLAYWRIGHT_COMPAT_WS_ENDPOINT` to its
URL (`ws://playwright-compat:3000/` in the devctl environment). Every spec runs on both engines ([`TESTING.md`][t-apps-6e] §6e).

## Running a Playwright project of your own

Declare the project in your `playwright.config.ts`, and name it to the preset with `integration: true` or `integration: { project: "e2e" }`.
A dependency the suite needs beyond the Playwright server goes in `requires`, with a distinct `tool` each:

```ts
import { existsSync } from "node:fs";

import { createCloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

const authForge = process.env.AUTH_FORGE_DIR ?? "../auth-forge";

createCloudflareWorkerSteps({
  integration: {
    requires: { tool: "auth-forge checkout", probe: () => existsSync(authForge), hint: `clone auth-forge to ${authForge} or set AUTH_FORGE_DIR` },
  },
})
```

Outside the preset, merge `createPlaywrightProjectStep({ project: "integration" })` into the tier you choose.

## Running several Playwright projects at once

`createPlaywrightSetStep` runs the projects you name in one `playwright test`, so they share its workers instead of waiting for one another. Use it
in place of the rows that run those projects one at a time:

```ts
import { createCloudflareWorkerSteps, createPlaywrightSetStep, mergeTiers } from "@y-core/forge/tooling/gate";

mergeTiers(createCloudflareWorkerSteps({ browser: true, workerd: false }), {
  push: [createPlaywrightSetStep({ projects: ["workerd", "firefox", "webkit"] })],
})
```

- **The set needs the memory of all its projects together.** If a run fills the memory or its specs start to time out, lower the limits or take a
  project out of the set.
- **Set the worker limits in your `playwright.config.ts`**, because the row passes none: `workers` at the top level caps the whole run, and
  `workers` on a project caps that project.
- The row requires what each named project needs: the workerd runtime, the compat server for Firefox and WebKit, and the Playwright server for any
  other project. `requires` replaces all of them.

## Writing your own check

A check takes a config and returns findings rather than printing and exiting, so one function serves a row, a script and a test:

```ts
import { createCheckResult, type CheckResult, createEmptyScanResult, createFailure, reportCheck } from "@y-core/forge/tooling/gate";

export function checkBindings(config: { root: string; sources: readonly string[] }): CheckResult {
  const files = collect(config);
  if (files.length === 0) return createEmptyScanResult(`${config.sources.join(", ")} matched no file`, "bindings");
  return createCheckResult(files.filter(isStale).map((file) => createFailure(`stale binding`, { file })), `checked ${files.length} files`);
}

process.exit(reportCheck(checkBindings({ root, sources: ["src"] })));
```

`createCheckStep(label, run, options)` wraps it as a row. A check whose answer depends on the tier is an `EveryRunCheckStep`: set
`everyRun: true` on the row, and the gate hands `run` the tier ([why](#running-a-passed-step-again)).
`createWarning` reports a finding that does not fail. [`BUILD_TOOLING.md`][bt-2i] §2i owns the naming vocabulary for check functions.

## Testing your own step table

`resolveTiers` and `selectStepRuns` are pure, so a test asserts the selection without running a step. Pass `changed` to assert what an edit
reaches under `--affected`:

```ts
import { resolveTiers, selectStepRuns } from "@y-core/forge/tooling/gate";
import { stepsConfig } from "./steps.config";

const resolved = resolveTiers(stepsConfig.tiers);
if (!resolved.ok) throw new Error(resolved.error);
const touched = selectStepRuns(resolved.data, { tier: "unit", changed: ["src/ui/x.tsx"] });
if (touched.ok) expect(touched.data.steps.map((s) => s.label)).not.toContain("validate-exposure");
```

A program compiled under `"types": []` imports the step, tier and result types from `@y-core/forge/tooling/gate/types`, because the barrel
pulls in Node-only modules.

## Reading and promoting a changelog

These are pure string transforms:

```ts
import { formatReleaseDate, parseChangelog, promoteUnreleased } from "@y-core/forge/tooling/gate";

const parsed = parseChangelog(source);
if (parsed.ok) console.log(parsed.data.unreleased.empty, parsed.data.versions[0]?.version);

const result = promoteUnreleased(source, {
  version: "0.0.84", // bare semver, no leading `v`
  date: formatReleaseDate(new Date()), // YYYY-MM-DD in the local calendar, not UTC
  tagPrefix: "v",
  compareUrlBase: "https://github.com/y-core/forge", // omit to skip the link definition entirely
});
```

[`BUILD_TOOLING.md`][bt-2d] §2d owns the round-trip guarantee. For a version alone, use `parseSemVer`, `incrementSemVer` and `formatSemVer`.
`createChangelogCoverageStep({ root, packageName })` and `createDocSymbolsStep` gate the changelog and the symbols documents cite.

## Gotchas

- A project that runs `validate-markdown` puts `**/*.md` in the `ignorePatterns` of `.oxfmtrc.json`, or the two tools undo each other.
- Run `build:assets` before a test reads the built `sw.js`, and before any tier above `static`: a types-only asset artifact passes `static` only.
- A `playwright.config.ts` reaches forge only through a `forge.node` subpath ([`TEST_RUNNERS.md`][tr-7f] §7f), and `createNodeExportsStep`
  holds your own package's node subpaths to the same rule ([`BUILD_TOOLING.md`][bt-2n] §2n).
- `validate-import-boundary` passes a type-only import into a guarded directory, which is erased before bundling; a value import fails.
- A value your table imports from outside `config/` is invisible to `--affected`. State `watches` on that row, or add the module to `inputs`.

## See also

- [`@y-core/forge/tooling/release`][release-readme] — the release workflow built on the changelog and semver functions
- [`@y-core/forge/tooling/cli`][cli-readme] — the command framework and `resolveAppRoot`
- [`BUILD_TOOLING.md`][bt-2] §2 — the rulings behind the gate, its presets and its checks

[bt-2]: ../../../docs/BUILD_TOOLING.md#2-toolinggate-and-toolingrelease--project-tooling
[bt-2d]: ../../../docs/BUILD_TOOLING.md#2d-changelog-promotion--the-unreleased-contract
[bt-2i]: ../../../docs/BUILD_TOOLING.md#2i-checks-are-functions-not-scripts
[bt-2j]: ../../../docs/BUILD_TOOLING.md#2j-the-checkout-and-the-amend-floor
[bt-2n]: ../../../docs/BUILD_TOOLING.md#2n-a-node-reached-export-is-declared-under-forgenode
[cb-6]: ../../../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cb-4]: ../../../warden/canon/apps/CONFIG_BASELINE.md#4-the-script-set
[cf-live]: ../cf/README.md#going-live
[cf-secrets]: ../cf/README.md#keeping-secretsrequired-in-step-with-the-declaration
[cli-readme]: ../cli/README.md
[config-secrets]: ../../config/README.md
[fc-1d]: ../../../warden/canon/apps/FORGE_CONSUMPTION.md#1d-the-gate-steps-are-a-capability-too
[fs-11a]: ../../../docs/FORGE_STRUCTURE.md#11a-an-unused-export-fails-the-gate
[fs-11c]: ../../../docs/FORGE_STRUCTURE.md#11c-a-barrel-re-exports-only-its-own-files
[fs-11d]: ../../../docs/FORGE_STRUCTURE.md#11d-a-file-no-entry-point-reaches-fails
[lint-readme]: ../lint/README.md
[playwright-readme]: ../playwright/README.md
[relax-readme]: ../../relax/README.md
[release-gate]: ../release/README.md#staging-files-and-choosing-the-gate
[release-readme]: ../release/README.md
[t-apps-6a]: ../../../warden/canon/apps/TESTING.md#6a-one-command-nested-tiers
[t-apps-6e]: ../../../warden/canon/apps/TESTING.md#6e-one-tier-per-moment
[testing-budget]: ../../testing/README.md#holding-each-operation-to-a-query-budget
[tr-6]: ../../../docs/TEST_RUNNERS.md#6-the-verification-gate
[tr-7f]: ../../../docs/TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
