---
title: Build Tooling
description: "The dependency-free CLI framework, the published verification gate and its check contract, and the automated release workflow."
audience: consumer
---

# Build tooling

> Owns forge's developer-facing command surface: the CLI framework (`tooling/cli`), the verification gate (`tooling/gate`), the release workflow
> (`tooling/release`), Cloudflare reconciliation (`tooling/cf`, §4), terminal output (`tooling/term`, §5) and curation (`tooling/curate`, §6). It
> also holds the rulings that bind an app's own tooling: where a `tooling` subpath may be imported (§7), the app's development relaxations (§8) and
> its environment configuration (§9). Everything under `src/tooling/` runs on a developer's machine, never in a Worker; membership in that container
> _is_ the exemption from the Web-APIs-only rule ([`NAMESPACES.md`][n-4a] §4a).
>
> Reader: a contributor changing `src/tooling/`, or a consuming app that wires its gate to the published checks, reconciles its Worker with `forge
> cf`, curates a demonstrator, relaxes a rule in development or decides where its environment configuration belongs.
>
> Defers to: [`ASSET_PIPELINE.md`][ap] for the asset build these commands drive and the generated module it writes;
> [`LIBRARY_ARCHITECTURE.md`][la-1d] §1d for that exemption; [`TESTING.md`][t-6] §6 for the gate's tiers and flags.

---

## 0. Quick Reference

- §1 Decisions behind the `tooling/cli` namespace: the dependency-free command framework
- §1a Commands are values: a tree built from data, not registered by side effect
- §1b Flags are a typed record: two types, inference instead of casts
- §1c Errors carry a kind, not an exit code: why failure is always exit 1
- §1d CommandBase and command are not mergeable: the variance that forces two interfaces
- §2 tooling/gate and tooling/release — project tooling: the layering, and what the barrels publish
- §2a createReleaseCommand — automated release workflow: the guards, the bump, the resume states and the gate record
- §2c Git and manifest internals: the unpublished helpers the two factories are built from
- §2d Changelog promotion — the unreleased contract: what release does to `CHANGELOG.md`
- §2e Changelog gate invariants: what is checked before a release, and what deliberately is not
- §2f createGateCommand — the published verification gate: one runner, one table per project
- §2g createCloudflareWorkerSteps — the fleet preset: a step-table factory, not new machinery
- §2h Roots are stated or derived, never discovered: no function walks the disk to find the project
- §2i Checks are functions, not scripts: the verb vocabulary, the empty-scan guard and what a drift check compares
- §2j The checkout and the amend floor: one checkout on `main`, the settings deny list, and the tag floor `forge release` enforces
- §2k `dev:forge` is asked for, never automatic: why replacing a consumer's installed forge is a command and not a hook
- §2l A forge release never waits on consumers: why the release gate is `verify:scheduled` alone, and where component coverage is checked
- §2m The Bun floor is the gate's Bun: why `engines.bun` equals `packageManager`
- §2n A Node-reached export is declared under `forge.node`: the one list every bundle, drift row and check is derived from
- §3 The compatibility-flag posture every forge app states: the flags, and why a compatibility date is not a posture
- §3a What the check reads, and its trap: why every `env.*` block is judged on its own
- §4 Reconciling a Worker with Cloudflare: what `tooling/cf` decides
- §4a Reports by default, writes on commit: the one switch that permits change, and what a report row claims
- §4b The verb and object grammar: why `account` and `zone` are the objects, `secret` the one object group, and `apply` the whole deployment
- §4c The id is the binding's identity: lookup order, adoption by name, naming, what `--commit` leaves to the app, and the two environments
- §4d Secrets are never read back or echoed: values, why `cf sync` pushes no secret, vars, the root selector, the API token and the account
- §4f Forge owns only its marked rules: zone rules merged by `ref`, the lifecycle rule, and the orphans its prefix owns
- §4g Config edits are surgical or refused: the splice, `--force`, and the Pages refusal
- §4h The env schema is generated, never assembled: the header, where secret names come from, and the one entry point
- §4i Local secrets have fixed paths and one delivery: `.forge/secrets`, its two files, the env delivery, `--tests` and the refusal
- §4j Forge calls the Cloudflare API itself: wrangler as bundler, runtime and config only, why not Cloudflare's `cf` CLI, and what reopens it
- §5 Terminal output measured in one place: strings only, threaded color, and the sink
- §6 Curating a demonstrator into a skeleton: what `tooling/curate` decides
- §6a Markers are matched on the comment: why, and the markers refused
- §6b Requirements close in both directions: the closure, cycles, and the import boundary
- §6c A curation refuses before it writes: the whole-manifest check and the kept bytes
- §6d Regeneration runs only after a drop: when a feature's `regenerate` runs
- §7 A tooling subpath is build-time only: which of an app's trees may import one
- §8 An app's development relaxations: what binds the app, and where forge's hook mechanics live
- §8a One alias pair holds every relaxation: the `#app/relax` pair and the `typeof` annotation
- §8b An armed build is never deployed: the condition stays in the child process, and every deploy goes through forge
- §9 Environment configuration in two layers: generated bindings, written app config, and how a config resolves
- §9a A guard's configuration is a required group: why a missing guard key fails the request rather than dropping the guard

---

## 1. Decisions behind the `tooling/cli` namespace

Signatures, examples and flag parsing are [`src/tooling/cli/README.md`][cli-readme]'s. This section holds only the decisions.

### 1a. Commands are values

**`createCommand` takes a config object and returns a command; nothing is registered by side effect.** A tree is data a caller holds, so forge's
CLIs are unit-tested by driving the tree, not by spawning a process. **A gate or build verb is a published factory, not a script**:
`createGateCommand` (§2f) and `createReleaseCommand` (§2a) each take a config whose first field is `cwd`, and the `bin.ts` a package script points
at resolves `cwd` and calls `execute`.

### 1b. Flags are a typed record

**Flags are a record keyed by long name, typed `"boolean"` or `"string"`**, and `ResolvedFlags<F>` types the handler's argument, so no handler
casts. A numeric flag is a string the caller validates, which keeps the parser total. **Repeating a flag not marked `multiple: true` is refused**,
never last-wins, so no typed argument is dropped. A list stays a comma-joined string (`--only lint,typecheck`); `multiple` is for a value that may
contain a comma.

### 1c. Errors carry a kind, not an exit code

**`CliError` carries a `CliErrorKind` and no exit code.** `execute` catches every error, prints it through `formatError` and exits 1. **Exit status
is 0 or 1**: anything a code would encode goes in the kind or the message, where a reader and a test see it. A command that needs another code, or
no `Error:` prefix, calls `process.exit` itself, as the gate does so its summary prints last.

### 1d. CommandBase and command are not mergeable

**`CommandBase` and `Command<F>` stay separate.** `run` takes its flags as a parameter, so `Command<F>` is invariant in `F` and differently-flagged
commands share no type. Tree links are `CommandBase`; the `CallableCommand` cast in `execute` is the one place the invariance is discharged.

---

## 2. tooling/gate and tooling/release — project tooling

**`tooling/release` sits on top of `tooling/gate`.** The gate owns the changelog parser, the semver arithmetic and the barrel parser, because the
release workflow and the gate's checks both read them; the reverse dependency is a value cycle `validateNoValueCycles` rejects. **A barrel publishes
a symbol only if a consuming app would plausibly call it itself**; what serves only the command factories stays out of `mod.ts` (§2c, §2f). A
prebuilt-JavaScript subpath is a generated copy its drift check holds to the source ([`NAMESPACES.md`][n-3c] §3c).

### 2a. createReleaseCommand — automated release workflow

**`createReleaseCommand` is the only blessed way to cut a forge release, and it computes every place a version lives**: the tag, `package.json`'s
`version` and the changelog heading. A hand-typed version is a defect §2e catches. It runs in `src/tooling/release/release.ts`'s order, under one
rule: every guard, and for a fresh release the gate, comes before the first write. So a fresh release tags a tree that differs from the gated one
by the files the release writes alone, and a red gate leaves nothing behind. A dry run writes nothing. **It pushes nothing**: it commits and
tags on the current checkout, with no git hook run, and prints `git push && git push origin refs/tags/<tag>` as the user's step on the host.

**A refusal throws a `ReleaseError` and never calls `exit`** (§1c), so a test reaches the guard without mocking a process. Each refusal, and the
flag that overrides it where one exists, is in [`src/tooling/release/README.md`][release-refusals]; an override defeats exactly one guard. The
changelog verdict comes after the version is resolved and before `package.json` is written. **`stageFiles` defaults to what the command writes**,
`package.json` plus `changelogFile` when one is promoted, and **`sectionsFile` is staged on every promoting run whatever `stageFiles` names**,
because `checkChangelog` refuses a version with no recorded digest.

**The gate is `gateCommand`, default `DEFAULT_GATE_COMMAND`** (`src/tooling/release/gate.ts`), set in `config/release.config.ts`. It runs before the
tag because `.github/workflows/release.yml` fires on a pushed tag (`FORGE_STRUCTURE.md` §7a), where a failure leaves a public tag with no
asset. **The bump is the highest any commit in `<latest-tag>..HEAD` asks for**: a `major:` subject prefix bumps major, `minor:` minor, otherwise
patch. A positional version overrides the scan and is rejected unless greater than the current tag.

**A release is open until its tag exists, and every run re-derives its state from git and the working tree.** The release files are `package.json`,
`changelogFile` and `sectionsFile`.

| State | Recognized by | The run |
| --- | --- | --- |
| fresh | Nothing of V is written: `package.json` is not at V, and the changelog has no `[V]` heading | Guards, gate, write, then commit and tag |
| open | V is written, in the working tree or a commit, and is untagged, and HEAD is not a committed release with nothing changed since | Write what differs, gate, then commit what differs from HEAD and tag |
| committed | HEAD is forge's release commit for V — its subject, `package.json` at V, only staged paths and every release file — no release file differs from HEAD, and V's tag is absent | Gate unless the record covers it, then tag |
| tagged | V's tag exists | Reports V as already released and stops; when a reachable remote lacks the tag, names its push as the user's step on the host instead of refusing |

**An open release is rebuilt, not replayed.** `reopenRelease` folds `[V]`'s body back into `[Unreleased]` by `###` subsection, and
`promoteUnreleased` cuts one `[V]` from the result; only a file that differs is written, before the gate. **The date changes only when the content
does.** The run sequence is [`src/tooling/release/README.md`][release-reopen]'s.

**The release commit carries only the release files that differ from HEAD**; when none differ, HEAD is tagged with no commit. Another staged path is
committed only when the working tree changes it; any other changed path is `working-tree-dirty`, an untracked one included whatever
`status.showUntrackedFiles` says. An open release still refuses:

- **`release-partial`**: `package.json` changed beyond `version`, or a released section other than `[V]` changed.
- **`version-mismatch`**: another untagged version is written in the working tree or committed at HEAD.
- **A second promotion** (§2d): `promoteUnreleased` over an existing `[V]`, or `reopenRelease` of a `[V]` that is not newest.

**A green gate is recorded, and a later run reruns it unless the record matches.** `forge-release/<tag>.json` in the git common directory binds the
version to the base tree, a hash of each staged file and the gate command. Forge only reads the record, never executes it; a record it cannot write
is reported, not refused. A gate run under `--allow-dirty` with a change the release does not carry is not recorded: nothing commits that tree.

### 2c. Git and manifest internals

**The git and `package.json` helpers in `src/tooling/release/` are unpublished**: forge publishes the release policy, not a `git` wrapper, and
`checkExports` fails an `@public` tag on any of them. **Each takes `cwd` first.** **`getCommitsSinceTag` keeps `--oneline`.** A subject-only format
emits an empty line for an empty subject, which the emptiness filter drops, so a range of such commits would read as nothing to release. It
passes `--no-decorate` and `--no-color`, because a `log.decorate` setting puts ref names between the sha and the subject, and `color.ui=always`
wraps the sha in escapes, and either would read a `major:` commit as a patch.
**`readFileAtRef` returns `null` when the path is absent at the ref**, an answer the release acts on, and throws when git cannot resolve the ref, so
that never reads as an empty file.

### 2d. Changelog promotion — the unreleased contract

**`[Unreleased]` is the only section a human edits.** Promotion retitles it, inserts an empty `[Unreleased]` above and appends a link reference
definition; everything below is byte-for-byte unchanged, so `writeChangelog` normalizes nothing and a missing trailing newline round-trips.

**A version heading separates version and date with an em dash (U+2014)**; an en dash or a hyphen is a parse error:

    ## [0.0.83] — 2026-08-11

**The date is the releaser's local calendar day**, not `toISOString()`'s UTC day. **`[Unreleased]` is empty when it holds only whitespace, `---`
separators or the `_Nothing yet._` placeholder.** Empty with commits since the tag is a refusal (§2a); `--allow-empty-changelog` overrides it and
still promotes, so the top heading never falls behind `package.json` (§2e). An unparseable changelog has no override.

**The link reference definition is best-effort**: its base is `package.json`'s `repository` without `git+` or `.git`, and when that is unusable, or
on a first release, it is omitted.

<!-- rule:forge-release-no-remote-url --> A remote's URL breaks in a clone with a renamed remote, and reading it would put a subprocess on a path
that is otherwise pure metadata.

**`src/tooling/gate/changelog.ts` returns its failures instead of throwing**, so §2e reports every malformed heading in one run; it imports
nothing from `node:`, and file I/O lives in `src/tooling/release/pkg-json.ts`.

### 2e. Changelog gate invariants

**`CHANGELOG.md` is checked by a `static`-tier step** ([`TEST_RUNNERS.md`][tr-6] §6) with the parser release promotes with. Failing invariants:

- The grammar parses: one `[Unreleased]`, first, and every other heading well-formed.
- No version appears twice, and versions run strictly descending.
- Dates are non-increasing downward; equal dates are allowed.
- **The topmost released heading equals `package.json`'s version.**
- Every link reference definition names a heading that exists.
- **Every released section matches its digest in `config/changelog-sections.json`**, and no digest outlives its section.
- Every version whose tag exists, from the oldest heading up, still has a section; only the oldest releases may be trimmed.
- <!-- rule:forge-changelog-covers-surface --> **`[Unreleased]` names each public subpath and name added or removed against `HEAD`.**

A heading with no link definition is a warning only. Deliberately unchecked, because the file disproves them: `---` separators between sections,
version contiguity, and a trailing newline (§2d).

### 2f. createGateCommand — the published verification gate

**One runner, one table per project.** The runner is published; each repository keeps its own table as its source of truth, forge's in
`config/steps.config.ts` ([`TESTING.md`][t-6e] §6e). `forge verify` resolves that module (or `--config`), refuses one whose default is not a
`defineStepsConfig` table, and delegates to `createGateCommand`, which stays published for a table built at run time or a gate inside a CLI.
**Forge's own table runs no `validate-menu-naming` row**: forge's `triggered` popups take computed ids, which `checkMenuNaming` cannot read, so the
row would judge nothing and refuse.

**The tiers are [`TESTING.md`][t-6a] §6a's, and a dependency's absence is answered by the tier, not the table.**

A table declares each tier as a key, and `createTierRef()` includes a lower tier's resolved rows in place. `GateTier` derives from the ordered
`GATE_TIERS`, and an entry of tier `K` may reference only a tier below `K`, so a self or upward reference is a type error. `resolveTiers` refuses
the same at run time, plus an undeclared tier and a duplicate label, and resolves every tier before any runs.

Nothing sorts a tier, so each preset tier above `static` leads with its reference ([`TESTING.md`][t-6c] §6c). **At `runtime`, a row narrows only in
the tier that declares it**; a row reached through `createTierRef("unit")` runs whole. **`binDir` defaults to `${cwd}/node_modules/.bin`.** **The
formatters in `src/tooling/gate/report.ts` stay unpublished**, so gate lines are not frozen fleet-wide; **`selectStepRuns` is published** because it
is pure. There are no step sets, streaming mode or preconditions phase; the flags are [`TESTING.md`][t-6e] §6e's.

**The `--reuse` receipt lives in the git directory (`git rev-parse --git-path`)**, because in the working tree it would need every consumer's
`.gitignore` and would change the tree hash it records. A `--reuse` run answers only from a receipt recorded for the bytes it runs on
([`TESTING.md`][t-6d] §6d), so a reviewer's baseline rests on the gate's record, never an author's report ([`CODE_REVIEW.md`][cr-1a] §1a).

### 2g. createCloudflareWorkerSteps — the fleet preset

**A preset is a factory returning an ordinary `StepTiers` table**, used whole or merged with an app's rows by `mergeTiers`. **A complete preset
declares every tier in `GATE_TIERS`, each above `static` leading with `createTierRef()` naming the one below.** `createWardenAppSteps` declares rows
only and is merged onto a complete preset; merging two complete presets duplicates labels, which the resolver refuses.

**Generation leads judgment.** The `wrangler types` step and the asset-types emitter precede `typecheck`, so stale output surfaces as a type error.
`validate-service-worker` follows `validate-asset-manifest` and fails a built `sw.js` behind its inputs ([`ASSET_PIPELINE.md`][ap-4d] §4d). **The
preset generates runtime types only (`--no-include-env`)**, because `Env` is the one `forge cf gen env` commits; it passes `--config` when
`workerConfig` is set. `validate-generated-types` fails any other wrangler-generated file under `.types/`; a hand-written stub there passes.

**`validate-env-schema` renders the env module in-process, formatted under the app's `bun fmt` config, and compares bytes**; its `fix` writes the
render, and it never regenerates ahead of `typecheck`. It declares no `watches`, because its inputs may be untracked.

**The `static` rows after it hold an app's secrets to its `defineSecrets` declaration**: `validate-secrets-config`,
`validate-stray-secret-files` and `validate-secrets-boundary`. `validate-dev-bundle` carries the boundary into the `scheduled` tier, judged on the
bundle rather than on the source. The rules below are what they enforce.

<!-- rule:forge-env-optional-not-a-var --> An `optional` name is how an app types a var an operator sets in the dashboard, and a top-level `vars`
entry of the same name is written over that value on every deploy, so `forge cf gen env` refuses the pair and names the var.

<!-- rule:forge-secrets-required-match --> Wrangler inherits no `secrets` block into an environment, so `validate-secrets-config` holds each
deployment's own `secrets.required` to the names `defineSecrets` declares, both slots of each root included, and `forge cf sync --commit` writes it.
A deployment that lists `secrets.required` with no declaration module fails too. `env.dev`, which nothing deploys, also lists optional names.

<!-- rule:forge-secrets-selector-var --> A root resolves only when `{ROOT}_ACTIVE` names a slot, so each deployment's `vars` sets it to `"A"` or
`"B"`, and `forge cf sync --commit` adds a missing one as `"A"`.

<!-- rule:forge-secrets-no-var-shadow --> Cloudflare deletes a secret when a var takes its name, so no deployment's `vars` names a declared secret.

<!-- rule:forge-secrets-no-stray-file --> A plain `wrangler dev` reads `.dev.vars` in place of the environment, so `validate-stray-secret-files`
refuses a `.dev.vars*` or `.secrets.local.json` beside the wrangler config, and a `.env*` line naming a declared secret or a var, each file name
matched in any letter case.

<!-- rule:forge-secrets-dev-boundary --> Secret fixtures and the dev store are for tests and tooling, so `validate-secrets-boundary` refuses Worker
source that imports or requires `secrets.fixtures` or `src/tooling/`, directly, through `#imports` or tsconfig `paths`, or by package name, that
imports a `@y-core/forge/tooling/` subpath, or that names `.forge/secrets`, and `validate-dev-bundle` refuses the same in the bundle.

**Options exist only for real fleet disagreements**; omitting `assetConfig` drops the asset rows, and `.types/` is fixed. **`presets.test.ts` pins
every emitted command verbatim**, and asserts the default table declares no `requires`, since one added there binds every app. A row's tier follows
[`TESTING.md`][t-6c] §6c, and `forge verify --list` prints it.

<!-- rule:forge-gate-markdown-off-formatter --> `bun fmt` pads table cells unconfigurably, so beside `validate-markdown` each `bun run fix` reverses
the other.

### 2h. Roots are stated or derived, never discovered

**No function in `tooling/gate` or `tooling/release` walks the disk to find the project.** A root arrives one of exactly two ways:

- **Stated.** The caller passes it; forge's own bindings use `ROOT` in `config/paths.ts`, from `import.meta.url`.
- **Derived.** `findInstalledAppRoot()` returns everything before the first `node_modules` segment of this module's path, reading no directory.

`resolveAppRoot(explicit?)` is the one entry point: stated wins, derived is the fallback, and with neither **it throws**. **Not `process.cwd()` and
not a walk-up**: either can land on the wrong tree, and a check walking it reports the same green as one that found nothing wrong. The first
`node_modules` segment is the app in nested and pnpm store paths. `findAppRoot(modulePath)` is the pure derivation, for tests.

**A linked install is stated with `--root`.** A `file:` dependency resolves to the forge checkout's realpath, with no `node_modules` segment, so the
derivation returns `undefined`. Every `forge assets` command takes `--root`, falling back to `FORGE_APP_ROOT`; an empty value counts as absent.

### 2i. Checks are functions, not scripts

**Every validator the gate runs is a published `checkX(config)` returning findings**, reachable through the `exports` map. The prefix states the
layer:

| Prefix | Purity | Shape |
| --- | --- | --- |
| `parse*` / `find*` | pure | text → data. No disk, no root, no path. |
| `validate*` | pure | data → `Finding[]`. Every policy decision lives here. |
| `resolve*` | impure | config → files or contents. Walks disk, judges nothing. |
| `check*` | impure | config → `CheckResult`. Orchestrates the three above. |
| `format*` | pure | findings → strings. |

`check*` is the consumer's entry point; the rest are test seams. `src/tooling/gate/mod.ts` is authoritative over which checks are published. **A
fixer is a separate verb**: `checkX` only reports, `fixX` only writes, and `--fix` calls it in-process. A rule a fixer would guess at stays
report-only.

<!-- rule:forge-check-ok-derived --> `createCheckResult(findings, summary)` computes `ok`, so a check that reports a failure but forgets a flag is
not expressible.

**`summary` always carries a count, and an empty scan set fails through `createEmptyScanResult`**, read from the raw walk before exclusions and
findings; a check that legitimately reaches zero says so at that branch. **A level is `fail` or `warn`**, and only `fail` fails. **A drift check
over a generated module compares content, not layout**: both sides pass through `bun fmt` and drop the formatter's trailing comma.

**Every check takes an explicit `root` (§2h) and every forge-specific allowlist as config**, in the consumer's `config/steps.config.ts`, or a data
module such as `config/exemptions.ts` ([`CONFIG_BASELINE.md`][cb-6] §6). **Where the tree states a fact, the check derives it and config
overrides**, because a hand-kept list rots on a rename; an entry that only restates the derivation fails.

### 2j. The checkout and the amend floor

**Sessions and agents work in `/src/forge`, on `main`, one handoff at a time**, under [`AGENT_WORKFLOW.md`][aw-4b] §4b and
[`AGENT_WORKFLOW.md`][aw-5b] §5b. There are no pull requests and no workflow on a branch; the release workflow fires only on a pushed `v*` tag, so
the check is the full gate `cc-tester` runs before approval. One checkout holds one handoff because a gate run reads every file in the tree
([`TESTING.md`][t-6d] §6d).

<!-- rule:forge-fleet-settings-deny-push-options -->
**A deny list cannot enumerate every spelling of a push, so the fleet settings deny `git push` whatever follows it**, plus `git clone`, `git stash`,
`git -c`, `--config-env` and `git config`, so no alias to a push can be set. The deny is a backstop, not a substitute for the session's rule. Its
gaps: Claude Code drops `VAR=value` before matching, so a `GIT_CONFIG_*` alias leaves only the alias to match. Its overreach: `*` spans spaces, so a
rule behind `git -C <dir>` also matches a later word, such as `push` in a commit message; run such a command from inside the directory. Nothing
denies `git commit`.

**The amend floor is `origin/main`.** Above it, a commit the user approved and has not pushed may be reworded with a new approval; a content change
is a new handoff, and a tagged commit is never amended. At or below it, history is published, and GitHub takes fast-forward pushes only. The latest
tag marks what a consumer has installed ([`FORGE_CONSUMPTION.md`][fc-4c] §4c).

**`forge release` enforces the tag floor in a preflight before any write.** A previous tag that is not an ancestor of HEAD is `history-rewritten`,
with no override. A previous tag a reachable remote lacks is `tag-unpushed`, naming `git push origin refs/tags/<tag>` for the user, since
`getLatestTag` would otherwise build on a tag no consumer has. An unreachable remote is reported, not fatal. Neither is a gate step, so an offline
`verify:scheduled` never fails for the network. **One commit per approval on `main`**, a review fix included. **Write the `[Unreleased]` entry in
the commit that earns it**, or `forge release` refuses far from the cause (§2d).

### 2k. `dev:forge` is asked for, never automatic

**`syncForge` replaces the forge under a consumer's `node_modules` with this checkout, packed as published** (`bun pm pack`, `--ignore-scripts`). A
consumer runs it as its `dev:forge` script, from `/src/forge`, and it warns and exits 0 when that checkout is absent ([`CONFIG_BASELINE.md`][cb-4]
§4). **It is not a `postinstall` hook**, because its result disagrees with the lockfile on purpose. A plain `bun i` restores the pinned tag, since
the sync deletes bun's `.bun-tag` file.

### 2l. A forge release never waits on consumers

**`config/release.config.ts` gives `forge release` the gate `verify:scheduled`, which reads nothing outside this checkout**, so no consumer can
block a forge release. **Component coverage is the demonstrator's check**; to run it ahead of a release, run that spec after `dev:forge` (§2k).
**`verify:scheduled` holds the cross-engine row, so a release needs both Playwright servers up**; a machine without `playwright-compat` cannot cut a
release ([`TEST_RUNNERS.md`][tr-1g] §1g).

### 2m. The Bun floor is the gate's Bun

**`engines.bun`'s floor is `packageManager`'s version**, and `.github/workflows/release.yml` installs that version, so the release gate runs on
exactly the floor. Raise both in one change; `validate-packaging` fails while they differ.

### 2n. A Node-reached export is declared under `forge.node`

**A subpath a Node process imports is listed under `forge.node` in `package.json`, and its export points `import` at a generated `<stem>.node.mjs`**
with `types` naming the `.ts` entry. Node does not strip types under `node_modules` and does not resolve forge's extensionless imports
([`NAMESPACES.md`][n-3c] §3c).

<!-- rule:forge-node-bundle-generated --> `bun run gen:bundles` derives each bundle from its `.ts` entry, and a drift step per bundle rebuilds it on
every gate run and fails on any difference, so a hand edit never outlives the next gate run.

**Everything else derives from that list.** `listNodeBundles` turns each entry into a `validate-<subpath>-bundle` drift row, which `gen:bundles`
also writes. `validate-node-exports` fails a listed subpath whose export does not point `import` at a `.mjs`, and an unlisted `.mjs` export.
`tests/workerd/harness-consumer.workerd.ts` loads every listed subpath under Node from the packed tarball. An unlisted export still passes: the
declaration is the claim.

<!-- rule:forge-bundle-no-extensionless-shadow --> Inside `node_modules`, Bun resolves `../validation/mod` to a `mod.mjs`, `mod.js` or `mod.cjs`
ahead of `mod.ts`, so forge's own modules would load the bundle while their siblings load the source, splitting module state such as
`createVouchedCheck`'s registry in two. `bundle-shadow.test.ts` installs forge as `dev:forge` does and checks a `createVouchedCheck` message
survives `createConfig` under bun.

**A bundle is request-free by build condition.** `bundleSource` passes esbuild `forge-node-bundle`, under which `#request-scope` resolves to
`src/context/request-scope.node.ts`, which throws `RequestFreeBundleError` on any request-context read or write. The one split left is
`validation`'s `createVouchedCheck` registry, which fails closed ([`TEST_RUNNERS.md`][tr-7f] §7f).

<!-- rule:forge-lint-plugin-ts-extensions --> **The lint plugin's source is also loaded by Node unbundled.** Forge's own `.oxlintrc.json` points
`jsPlugins` at `src/tooling/lint/mod.ts`, and oxlint loads a plugin through Node's ESM resolver, which does not resolve an extensionless specifier.
Outside `node_modules` Node strips the types, so only the extension stands between the source and a failed load.

---

## 3. The compatibility-flag posture every forge app states

<!-- rule:forge-worker-compat-posture --> `no_nodejs_compat` and `no_nodejs_compat_v2` are the posture: forge targets the pure Workers/V8 surface,
so a Node built-in is available only where Cloudflare offers it natively, and a dependency reaching for one is refused rather than shimmed. If your
build refuses `node:path`, this rule refused it. Drop the dependency or use its Workers-native equivalent, rather than adding `nodejs_compat`.

**A compatibility date is not a posture**: past wrangler's `NODEJS_COMPAT_DEFAULT_ON_DATE` the Node flags are on by default, and the `no_*` flags
are inert before it, so stating them makes a date bump safe. **`new_module_registry` is adopted for its module semantics**; it changes the class a
module error is raised as.

### 3a. What the check reads, and its trap

`checkCompatibility` (`src/tooling/gate/checks/compatibility.ts`) judges **every deployment as wrangler builds it**. An environment's own flag set
**replaces** the top level's, so each `env.*` block that states one is judged on its own; one that states none shares the top level's verdict. An
unstated set, a non-list value, an omitted flag and a contradiction are each reported with the line that fixes it; `config.require` overrides the
set.

**Every Worker config an app holds is judged, in the one `validate-compatibility` row**: `config.workerConfigs` lists them, and
`createCloudflareWorkerSteps()` adds `compatibility.extraWorkerConfigs` to `workerConfig`. An isolate loaded through a `worker_loaders` binding
takes its flags from source, which this check cannot see.

---

## 4. Reconciling a Worker with Cloudflare

`tooling/cf` reconciles a Worker's config with Cloudflare, generates the env schema and runs and deploys the app.
[`src/tooling/cf/README.md`][cf-readme] teaches each command; §8b holds why no deploy ships an armed Worker.

### 4a. Reports by default, writes on commit

**Every `forge cf sync` verb reports and changes nothing unless `--commit` is given.** `--commit` covers both creating a resource and editing
`wrangler.jsonc`; no other flag mutates. `--force` without `--commit` is an error. No `status` or `--dry-run` exists: each would be the default.

**A report claims only what it looked at.** `in-sync` means the remote was queried, or the row says why not. `created` and `updated` describe their
own row only. `Remote` is presence, not success. A presence read refused for a missing token permission reads `unavailable`, naming the
permission, and never fails the run.

### 4b. The verb and object grammar

**The `forge` tree has two kinds of command.** `verify`, `release` and `curate` are bare verbs, top-level because their object is the repository;
`cf`, `assets`, `db` and `auth` are domain nouns, under which both the verb and its object are named. **Under `cf` the grammar is
`cf · verb · object`**, and **`account` and `zone` are the objects because they are Cloudflare's scopes** for both API paths and token permissions.
A bare `cf sync` means `cf sync account`.

**`secret` is the one object group, named ahead of its verbs**, as in `forge cf secret status`. Its verbs act on the app's declared secrets, which
belong to neither scope and which `cf sync` does not reconcile.

**`forge cf apply` takes the whole deployment as its object.** It runs `forge cf secret status --remote --check`, `forge cf sync --commit`, `forge
cf sync zone --commit`, `forge db migrate --target remote --yes` and `forge cf deploy`, in that order, for production alone: it takes no `--env` and
refuses a set `CLOUDFLARE_ENV` (§4c). Its sync step writes the top-level Worker's secrets alone, never another environment's Worker (§4d). Each step
calls that verb's runner function, never a subprocess, and `apply` adds no reconcile logic of its own. The zone step is skipped without a `zone` in
the site config or without the default site config, the secrets step without a secrets declaration, and the migrate step without a D1 database. A
`--site` that names no file fails the zone step, because a report claims only what it looked at (§4a).

**Without `--commit`, `apply` prints one combined plan anywhere** and exits 1 where `--commit` would stop; `--json` prints it as one document.
Account rows read in the `ACTION_LABELS` vocabulary and zone and secret rows keep their own §4a labels, never Alchemy's glyphs.

**`--commit` runs only inside Workers Builds.** It is refused outside `WORKERS_CI` (§8b) before any step runs, and `--json` refuses it. It judges
the bundle before the migrate step, so a refused deploy never leaves a migrated schema, and stops at the first step that fails.

**The migrate step is injected, because `tooling/db` imports `tooling/cf`** and the reverse import would add a namespace edge:
`createCfCommands({ migrate })` takes the step as a function that `tooling/root/root.ts` supplies from `tooling/db`; without it, `apply` has none.

### 4c. The id is the binding's identity

**A binding is looked up by its configured id first, by name only after.** A resource found by id is neither created nor written back. An R2 bucket
has no id, so an explicit `bucket_name` plays that role, as `database_name` or `queue` does.

**A name match is adopted silently only when the name proves the resource is the project's**, because a match by name alone can bind another
project's KV namespace or D1 database. For KV and D1, whose id `--commit` writes back, a match on the name derived from the project name is
adopted silently. Any other name match reads `would-adopt`, and only `--commit --adopt` adopts it, writing its id, so every later run matches it
by id. R2 has no id and wrangler rejects `queue_id`, so an explicit `bucket_name` or `queue` is the identity and adopts with no flag. For R2 and
queues, only a name computed under `--prefix` or `--no-prefix` needs `--adopt`.

**A `would-adopt` row blocks `--commit`.** It never falls through to a create, and `--commit` exits non-zero while one remains. An adopted
resource reads `adopted`.

**A var or a secret keeps its local name; a separately created binding is named `PROJECT_BINDINGNAME`**, lowercased and hyphenated where the type
takes only DNS-shaped names. Each non-word character of the project name becomes `_` first. **`--commit` writes only what it can resolve without
guessing.** It reports an environment that does not restate its D1 entries and never writes one; it fixes a missing or stale id from the entry's own
name. It never checks or changes a jurisdiction, never creates a preview database and never changes a Workers Builds deploy command. `BUN_VERSION`,
from `packageManager`, is the one remote value it overwrites.

**`forge cf sync` provisions one remote environment, production, and `dev` stays local.** Production is the top-level bindings of
`wrangler.jsonc`, for one Worker on one branch, named under the project prefix. No KV, D1, R2 or queue entry of an `env.<name>` block is
provisioned: `--commit` creates nothing for one and only fixes its D1 ids, as above. `dev` is never provisioned remotely, because `forge cf dev`
serves it and nothing deploys it. A bare run skips it, and `forge cf sync --env dev` is refused before any request, naming `forge cf dev`. Forge
provisions no second remote environment.

### 4d. Secrets are never read back or echoed

**A secret value never reaches a row, a log line or the terminal**, failure details included, because Cloudflare errors can echo the payload.
Cloudflare never returns a secret's value, so forge can compare a deployed secret by name only.

<!-- rule:forge-cf-sync-pushes-no-local-secret --> **A deployed secret's value never comes from a local file**, because a developer's local
value is not a deployed environment's value, and any agent in the workspace can read it (§4i). A root's slots are generated where they are stored,
and a provided value reaches a deployed Worker only through `forge cf secret set NAME --env X`, which reads it from stdin.

**`forge cf sync` reconciles the secrets of each wrangler environment's Worker separately**, or of the one `--env` names. A bare run skips the
environment named `dev`, which `forge cf dev` serves and nothing deploys, and `--env dev` is refused (§4c). The comparison is by name, so a
missing root slot is generated in memory, a present provided secret reads `unverified` because its value cannot be compared, and a deployed name
no declaration holds reads `stale`.
`--commit` writes the generated slots, and deletes a stale name only when `--prune` names it, or `--prune-key` for a `{ROOT}_A`/`_B` slot
or a `*_KEY_RING`. A stale name is reported, never a step a deploy waits on. `forge cf secret status --env X` renders the same
comparison, so there is one remote check and two views of it.

**One write per Worker**, because each secret write deploys a new version. Every change for a Worker goes in one bulk call. Under a gradual
deployment (10214) or with the latest upload undeployed (10215) that call is refused. Forge then names finishing the split in the dashboard, or
a Workers Builds deploy of the production commit, never promoting the latest upload, which can be a preview (§8b).

**A Worker that does not exist yet is drafted as a deny-all stub**, every request answered 404 with no body, with its `workers.dev` route and
preview URLs off, before its first secret is written. Wrangler's own draft leaves the `workers.dev` route as it finds it, so the draft can be
served there until the first real deploy.

**A var is reported, never pushed to Cloudflare**, `--commit` included, because `wrangler deploy` sets it from `wrangler.jsonc`. A root's
`{ROOT}_ACTIVE` selector is a var for that reason: `forge cf sync --commit` writes a missing one into `wrangler.jsonc`, and the next deploy carries
it, so which slot is active is a committed change.

**Cloudflare credentials are the `CLOUDFLARE_API_TOKEN` variable and an account resolved as wrangler resolves it**, for every `forge cf` and
`forge db` verb. The account is the first of three: the wrangler config's `account_id` for the selected environment, which an environment
inherits from the top level; then `CLOUDFLARE_ACCOUNT_ID`; then the one account the token reaches. Workers Builds injects no
`CLOUDFLARE_ACCOUNT_ID`, so a build authenticates with the token alone. A token that reaches several accounts, or none, is refused, and the
refusal names both ways to state the account. `forge cf sync` reconciles one account per run, so it refuses environments whose `account_id`s
differ.

**No flag takes the token or the account.** A token on a command line lands in shell history, and no file holds one, because the token is a CLI
credential and not a Worker secret. Each verb's refusal names the token permission it needs: Workers Scripts Read for `forge cf secret status
--env` and `forge cf secret rotate --check`, Workers Scripts Edit for `forge cf sync` and `forge cf secret set`, `rotate` and `delete`
under `--env`.

<!-- rule:forge-cf-secret-writes-not-in-workspace --> **A deployed environment's secrets are written from its deploy pipeline or the host, never a
workspace**, because a Workers Scripts Edit token in a workspace lets an agent deploy any code. A workspace is the shell where `IS_SANDBOX=1`, and
`secret set`, `secret rotate` and `secret delete` refuse there before they read the config or a credential, so the answer is the same with or
without a token. `forge cf sync --commit` sends no secrets write there, no slot, deletion or draft: each target's pending row reads `error`, naming
the host or the deploy pipeline, and the run exits non-zero, while its other resource types still reconcile. The local form of each still runs
there, because a local value is throwaway, and so do the read-only `secret status --env`, `secret rotate --check` and the
`forge cf sync` dry run.

**`forge cf deploy`, `forge cf upload` and `forge cf preview` check the deployed Worker's secrets before they build**, `--check` included, whenever
the app declares secrets, and refuse while any row of `forge cf secret status` other than a stale one remains. An uploaded version can be
promoted to production and a preview runs under the same secrets, so neither may skip the check deploy runs.
`forge cf secret status --check` fails only on a missing or invalid provided value, the one row `forge cf sync --commit` cannot settle, so a
pipeline runs status, then sync, then deploy, and a first deploy passes.

### 4f. Forge owns only its marked rules

**A zone phase is merged, never replaced.** Forge owns exactly the two refs it names, `forge:firewall:allow` and `forge:redirect:apex`, and matches
its rules by them; any other ref, `forge:`-prefixed or not, is foreign. Of forge's rules, a changed one is replaced where it stands, a new one is
appended, and one the site config does not declare is dropped. Every other rule is foreign and is written back as read, in place, with its `id` and
`ref`; forge never reorders one, and a foreign rule never counts as drift. A phase whose forge rules already match is not written, and an existing
ruleset keeps its own description. **The `ref` is the only claim:** a rule without one is foreign even when it is exactly what a forge builder
writes, because recognizing rules an earlier forge left unmarked would be a compatibility path, which forge does not ship before v1.0.0
([`FORGE_STRUCTURE.md`][fs-7] §7). A release runs zone sync, then push, then deploy ([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b); `--check` in the
gate catches a forgotten sync. **An R2 lifecycle sync touches only forge's rule** the same way: the run reads every rule, replaces forge's by its id
and writes the others back unchanged. Both writes replace the list the run read with no precondition, so a dashboard edit between the read and the
write is lost. `cf sync zone` reports Worker routes and never writes them, because `wrangler deploy` creates them; it reads only the top-level
`routes` and `route`, the production scope of §4c.

**Forge owns the account resources its prefix names, as it owns its marked zone rules.** A remote KV namespace, D1 database, R2 bucket or queue
whose name carries the project prefix, and that no deployment declares, reads `remote-only`. A name is declared anywhere in `wrangler.jsonc`: the
top level, every `env.<name>` block, a `preview_database_id` or `<name>-preview` database, and a queue consumer's `queue` or `dead_letter_queue`.
A name is forge's only when no other Worker script on the account has a longer sanitized prefix that also matches it, so the `shop` project
does not own `SHOP_ADMIN_CACHE` while a `shop-admin` Worker exists. Under `--no-prefix` no name proves ownership, so orphan reporting is off and
a note says so. Under `--prefix X`, ownership follows `X`.

**An orphan is deleted only under `--commit --prune-resource NAME`.** Each also needs `--prune-data`, because its delete destroys what it holds:
a KV namespace's keys, a D1 database's rows, an R2 bucket's objects, a queue's undelivered messages. Under `IS_SANDBOX=1` that delete is refused,
as a secret write is (§4d), and so is a lifecycle `--commit` that sets an expiry, which deletes the objects it covers. An R2 bucket that still
holds objects is refused before any write, because Cloudflare deletes only an empty bucket and `cf sync` adds no path that empties one. `--prune`
stays the secrets flag.

### 4g. Config edits are surgical or refused

**A write-back to `wrangler.jsonc` is a splice** that keeps comments, blank lines, key order, indentation and line endings byte for byte. An edit a
splice cannot express is refused, naming what is at risk; `--force` takes a whole-file rewrite and reports what it destroyed. A splice that fails
its own verification writes nothing, `--force` included. **A Cloudflare Pages config is refused** before any request: forge supports Workers only.

### 4h. The env schema is generated, never assembled

**The env schema is one committed module that `forge cf gen env` writes from `wrangler.jsonc`.** Its header names the regenerating command with
every non-default flag. §2g holds what the gate checks it against. **Secret names come from the top-level `secrets.required` alone**, as
`wrangler types` reads them once a config declares `secrets`, and a name only a named environment declares is optional, a binding as well as a
var. A var whose environments give it different types is the union of them, as `wrangler types` emits it. No local secrets file is read, because
each is gitignored and differs between machines. The generator core is `@internal`: `createGenEnvCommand` is the one supported entry point.

### 4i. Local secrets have fixed paths and one delivery

<!-- rule:forge-local-secrets-owner-only --> **The paths are fixed so that every guard can name them.** The values sit in
`.forge/secrets/generated.json` and `.forge/secrets/provided.json` beside the app's `wrangler.jsonc`. The agent settings deny Read on
`provided.json` by its path, and only `src/tooling/cf` names the folder. No environment variable, flag or config key moves it. An app has one
root wrangler config, so the folder beside it already names the Worker. Forge creates the folder 0700 and each file 0600, and it never changes
the mode of a loose one: `forge cf secret status` names the `chmod` that fixes it. Forge refuses to read or write local secrets while `.forge`,
`.forge/secrets` or either value file is a symbolic link, naming the link.

<!-- rule:forge-local-secrets-gitignored --> **Forge writes no value there while git could commit it.** `forge cf secret set`, `forge cf dev`
and the local `rotate` refuse while a file under `.forge/secrets/` is tracked, or while `generated.json` or `provided.json` is not ignored,
naming the fix. `validate-stray-secret-files` fails the same. Outside a git work tree, or where git cannot run, nothing can commit the file,
so the write proceeds.

**The two files have two owners.** Forge owns `generated.json`: `forge cf dev` writes both slots of each declared root into it, replaces a slot that
is missing or invalid, and prunes a key no root declares, printing names only. A pruned key is a renamed or removed root, so it is never a reason to
refuse. A malformed file is refused: `forge cf dev` and the local `rotate` leave it as it is and name it, since rewriting it would discard every
value in it. `forge cf secret rotate ROOT` with no target regenerates the inactive slot there and flips `env.dev`'s selector and no other, refusing
a config whose `env.dev` sets none, checking no guard. The developer owns `provided.json`, which holds the provided values.
`forge cf secret set NAME` writes one there, from stdin and only after the value passes its declaration and differs from its fixture, and `forge cf
dev` only reads the file, so a read-only file still lets it generate. A key there that no provided secret declares is refused by name, because forge
cannot tell a typo from a stale entry. Any agent in the workspace can read a provided value, so it is a sandbox or least-scope key; the Read deny is
advisory ([`warden/README.md`][warden-readme]).

**Every value reaches `wrangler dev` through the child process's environment, and nowhere else.** `forge cf dev` passes `--env-file` naming an empty
file, so neither a stray `.dev.vars`, which wrangler otherwise reads in place of the environment, nor a `.env` supplies a value. A root's selector
reaches the Worker from the config's `vars`, which the check below proves present, so `forge cf dev` leaves it out of the environment. `forge cf
dev` passes wrangler no argument but those its profile builds, so no `--env-file` or `--var` of the developer's reaches it. The `--var`s it passes
are `SITE_ORIGIN`, set to the served origin, and each var in `.forge/settings.json`. The Worker therefore receives a local secret value only as an
env binding, as Cloudflare delivers a deployed one. Wrangler never binds a value the served `secrets.required` omits: status reads it `unbound`.

**Local settings that are not secrets live in `.forge/settings.json`.** The developer writes it, and forge only reads it. Wrangler binds an env
variable only for a `vars` key or a served `secrets.required` name, so a var travels as `--var`. A var is not a secret, so the file sits outside
`.forge/secrets/`, with no mode or git guard, and a var name that a secret, slot, selector or `SITE_ORIGIN` owns is refused there.

**`--tests` serves the committed fixtures instead.** The values come from the `secrets.fixtures.ts` beside the declaration, through the same
delivery, under the same build condition and define, and nothing under `.forge/secrets/` is read or written. It serves on its own port, on a state
directory cleared at start. An app's browser set and `observe` boot this way, so a clean checkout runs them with no setup. A launcher that does not
go through `forge cf dev` takes the same values from `loadFixtureEnv`.

<!-- rule:forge-cf-dev-refuses-unready-secrets --> **Wrangler only warns on a missing required secret and boots with it undefined**, so forge
checks first. Drift in the served environment's `secrets.required`, selectors or `vars` is refused naming each key, with `forge cf sync --commit`
as the fix. A missing or invalid local value, a file at fault or a stray secret file is refused with the report `forge cf secret status` prints,
built by the same function, which names keys and never a value. A root slot not yet generated is no refusal, because `forge cf dev` generates it.

### 4j. Forge calls the Cloudflare API itself

**Every `forge cf` and `forge db` verb that reads or changes an account's resources calls the Cloudflare REST API through forge's own client**,
never a `wrangler` or `cf` subcommand: bindings, D1, KV, R2, queues, zone rules, secrets and backups. One client holds the token, the retries, the
paging and a valibot schema for every response, and one resolver picks the account (§4d). A CLI between forge and the API would add a subprocess,
a JSON-over-stdout contract and a second account resolver.

**Wrangler stays for what only it does: bundling, uploading the Worker, the local runtime, type generation and the config format.** `forge cf dev`
runs `wrangler dev`, and `forge cf build --dev` runs `wrangler deploy --dry-run`, which bundles and uploads nothing. `forge cf deploy`, `upload`
and `preview` are the one exception to the rule above: run only by Workers Builds (§8b), each bundles with a dry run first, then uploads the
Worker through `wrangler deploy`, `versions upload` or `preview`. The gate runs `wrangler types`. A new verb that only talks to the API adds an
endpoint to the client, not a subprocess.

**Cloudflare's `cf` CLI does not replace wrangler here.** Its `dev`, `build` and `deploy` hand off to Vite or to wrangler, so wrangler would stay
underneath. It refuses to load `cloudflare.config.ts` under Bun, and it loads the nearest config for every command, so it cannot run in a forge
app's tooling. Its config is a TypeScript program, not data: `--commit` could not splice an id into it (§4g), `cf deploy` writes no id back, and
`switch (ctx.mode)` replaces the `env.<name>` inheritance that `gen env`, the account resolution, the D1 restatement and every `validate-*` step
read. **Wrangler's config is forge's real coupling to wrangler**, read across `tooling/cf`, `tooling/db` and the gate, not its subprocesses.

**The decision reopens when any of these holds:**

- `cf` loads `cloudflare.config.ts` under Bun, or forge apps run their tooling on Node.
- Cloudflare declares the Build Output layout (`.cloudflare/output/v1/`) and `wrangler.config.ts` stable, so the armed-build check (§8b) could
  read Build Output instead of running `wrangler deploy --dry-run`.
- Cloudflare deprecates `wrangler.jsonc` for Workers projects.

The migration is then an epic of its own: one config source read from `wrangler.jsonc` or from `cloudflare.config.ts` evaluated per mode,
resource ids written back as data the config imports, `--env` renamed `--mode` across every verb, and the gate steps rebased on that source.

---

## 5. Terminal output measured in one place

`tooling/term` measures strings and lays out terminal output; [`src/tooling/term/README.md`][term-readme] teaches the calls.

**It returns strings and never writes or throws**, and no other namespace owns a padding expression. **Color is threaded, never ambient**:
`execute()` resolves one level for stdout and one for stderr, and a renderer takes a `Colorize`, defaulting to none. **It is a sink**:
`config/namespaces.ts` declares `tooling/term` a leaf, and the namespace-graph step fails any edge out of it.

---

## 6. Curating a demonstrator into a skeleton

`forge curate` copies a demonstrator's working tree without the dropped features, leaving the application a new project starts from.
[`src/tooling/curate/README.md`][curate-readme] teaches the manifest and the command.

### 6a. Markers are matched on the comment

**A marker is matched on the comment that ends its line, never on the line's content**, so reformatting the code does not break it. A marker
anywhere else is not a marker. **A marker outside its feature's seams, or naming an undeclared feature, is refused**, since the line would survive
silently. **A line naming several features is removed only when all are dropped.** Regions do not nest, and an end names its begin's features.

### 6b. Requirements close in both directions

**A kept feature keeps what it requires, and a dropped feature drops what requires it**, so every import in the skeleton resolves. Mutually
requiring features are one feature, so a cycle is refused. **With `features: true`, the import-boundary row fails a feature's source that imports a
feature it does not require**, catching at the import the edge a curation would cut unseen.

### 6c. A curation refuses before it writes

**A curation that breaks a rule writes nothing.** The whole manifest is checked whichever features are dropped. A curation writes only into a target
that is absent or empty, and a copy that fails partway removes what it wrote. **A copy keeps every other byte**: `package.json` scripts are removed
as lines, and a layout where that misreads the parse is refused.

### 6d. Regeneration runs only after a drop

**A feature's `regenerate` runs only in a copy that keeps that feature and drops at least one other.** A plain copy, a keep-all copy and a copy
dropping the feature run nothing, because the demonstrator's files are still true for them.

---

## 7. A tooling subpath is build-time only

<!-- rule:forge-tooling-subpath-build-time-only --> A tooling module imports `node:*` built-ins and dev-only packages, which a Worker bundle cannot
load. Only the build-time trees of an app's layout may reach one ([`CONFIG_BASELINE.md`][cb-1] §1), and `eslint/no-restricted-imports` in
`src/tooling/config/oxlint.base.json` refuses the import in the rest.

---

## 8. An app's development relaxations

An app loosens a production rule in development only through a module the build selects. This section holds what binds the app;
[`NAMESPACES.md`][n-5i] §5i holds forge's hook mechanics, and [`src/relax/README.md`][relax-readme] teaches the recipe.

### 8a. One alias pair holds every relaxation

<!-- rule:forge-relax-alias-import --> **An app has one relaxation alias, `#app/relax`, and a new relaxation is an export on its pair**:
`./src/app/relax.dev.ts` under `forge-dev`, and `./src/app/relax.strict.ts` under `default`. [`APP_ARCHITECTURE.md`][aa-1c] §1c owns the one-pair
rule. A path import pins the strict file under every condition. A fake binding is still `testing`'s.

<!-- rule:forge-relax-dev-export-typeof --> **Each dev export is a `const` annotated `typeof` its strict twin.** `bun check` reads only the strict
file, so the annotation alone holds the dev export's shape.

### 8b. An armed build is never deployed

An armed build is one built under the `forge-dev` condition with `__FORGE_DEV__` defined ([`NAMESPACES.md`][n-5i] §5i);
[`src/tooling/cf/README.md`][cf-local] lists the builds that arm a Worker.

<!-- rule:forge-cf-no-ambient-dev-condition --> **An armed build sets the condition in its child process only, because a deploy inherits an exported
one.** A shell whose `WRANGLER_BUILD_CONDITIONS` carries `forge-dev` would bundle every development module into each deploy started from it, and so
would an env file that wrangler loads.

<!-- rule:forge-cf-armed-never-deployed --> **`validate-deploy-unarmed` refuses each way a deploy could ship an armed Worker**, on the `static`
tier, with no option that removes it; `forge cf build --dev` writes only under `.forge/` and marks what it writes.

<!-- rule:forge-cf-deploy-through-forge --> **Every committed deploy goes through forge, because only forge judges the bundle wrangler uploads.**
Each of its deploy commands, which [`src/tooling/cf/README.md`][cf-readme] lists, refuses every setting above, then builds the Worker in a dry run
and refuses any development module, armed file or armed banner in it before wrangler uploads anything. Wrangler uploads its own later build, so the
judgment holds only while that build is deterministic. Wrangler run directly, or through its GitHub action, uploads a bundle nothing judged.

<!-- rule:forge-cf-wrangler-args-forge-owned --> **Forge builds wrangler's arguments; it passes none of yours.** Each deploy verb takes a flag per
use case and refuses any other, and anything after `--`, before any request or spawn, so a wrangler flag forge never judged cannot reach a deploy.
Each forwarded value travels as one `--flag=value` token, so a value cannot smuggle a flag in. `forge cf dev` builds its arguments from a built-in
profile, `.forge/settings.json` and its own `--ip`, `--port` and `--origin`, none of which a deploy verb reads. Workers Builds can rename the upload
through `WRANGLER_CI_OVERRIDE_NAME`, sending it to a Worker forge never judged, so a deploy verb refuses one that differs from the config's Worker.

<!-- rule:forge-cf-deploys-only-in-workers-builds --> **An app is deployed only by Workers Builds, from a pushed commit or a build retried in the
dashboard**, because a deploy from a developer's machine ships a tree no one pushed, built by a toolchain no build log records. Workers Builds
injects `WORKERS_CI=1` into its commands, and a laptop, an agent workspace or another CI, GitHub Actions included, does not, so the variable is how
a deploy verb tells where it runs. A judged bundle that uploads nothing is safe anywhere, so it is run before a push. A refusal that needs a
deploy names a push to the connected branch, a retried build or a traffic split set in the dashboard, never a command. Bindings, secrets and
settings are reconciled through `forge cf sync`, which never uploads the app. The variable stops an accident, not a determined person: a token
holding Workers Scripts Edit can deploy through wrangler itself, so the boundary that holds is the token.

**`warden/claude/settings.json` denies no deploy command.** `validate-deploy-unarmed` and `forge cf sync --check`
([`src/tooling/cf/README.md`][cf-builds]) judge committed deploys only, and the fleet settings assume an agent's workspace holds no Cloudflare
credential; a consumer whose does may add a deny in `settings.local.json`.

---

## 9. Environment configuration in two layers

An app's environment configuration has two layers with different owners. [`src/config/README.md`][config-readme] teaches the calls.

**Bindings and vars are generated from `wrangler.jsonc`, never written by hand.** `forge cf gen env` emits the env schema (§4h), `validateBindings`
enforces it on the first request, and an `createEnvRef()` name it does not declare fails the type check.

**App config (site settings, feature flags, service groups) is written through a `config` store** over vars the first layer validated. **A store
resolves once per distinct `env` object, and a schema failure throws.** The cache is keyed on `env`'s identity, so no first `env` wins. A malformed
environment is a deployment defect, so it throws rather than returning a `Result` ([`FORGE_ERRORS.md`][fe-5e] §5e). A development-only config change
goes on the app's `#app/relax` pair, never a switch in `config` (§8a).

### 9a. A guard's configuration is a required group

**A group whose absence removes a guard is a `createRequiredGroup`; only a group whose absence removes a feature is an `createOptionalGroup`.** A
bot check, a signing key and a webhook secret are guards. An optional group gating to `null` registers a route with no guard and no report; a
required group throws on every request and names the missing key. **A blank value (`""`) is an absent one**; `0` and `false` are values.

---

[aa-1c]: ../warden/canon/apps/APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects
[ap]: ./ASSET_PIPELINE.md
[ap-4d]: ./ASSET_PIPELINE.md#4d-the-service-workers-input-record
[aw-4b]: ../warden/canon/shared/AGENT_WORKFLOW.md#4b-commits-and-the-push
[aw-5b]: ../warden/canon/shared/AGENT_WORKFLOW.md#5b-a-tasks-path-to-main
[cb-1]: ../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cb-4]: ../warden/canon/apps/CONFIG_BASELINE.md#4-the-script-set
[cb-6]: ../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cf-builds]: ../src/tooling/cf/README.md#checking-the-workers-builds-deploy-commands
[cf-local]: ../src/tooling/cf/README.md#running-the-app-locally
[cf-readme]: ../src/tooling/cf/README.md
[cli-readme]: ../src/tooling/cli/README.md
[config-readme]: ../src/config/README.md
[cr-1a]: ../warden/canon/libs/CODE_REVIEW.md#1a-preparing-before-the-review-starts
[curate-readme]: ../src/tooling/curate/README.md
[fc-4c]: ../warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library
[fe-5e]: ./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[fs-7]: ./FORGE_STRUCTURE.md#7-pre-10-api-evolution
[la-1d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1d-web-apis-only-in-runtime-code
[n-3c]: ./NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-4a]: ./NAMESPACES.md#4a-leaf-namespace-rules
[n-5i]: ./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[ram-7b]: ./ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[relax-readme]: ../src/relax/README.md
[release-refusals]: ../src/tooling/release/README.md#getting-past-a-refusal
[release-reopen]: ../src/tooling/release/README.md#finishing-a-release-over-several-runs
[t-6]: ../warden/canon/libs/TESTING.md#6-the-verification-gate
[t-6a]: ../warden/canon/libs/TESTING.md#6a-one-command-nested-tiers
[t-6c]: ../warden/canon/libs/TESTING.md#6c-the-lines-between-the-tiers
[t-6d]: ../warden/canon/libs/TESTING.md#6d-a-scoped-run-is-not-a-gate-run
[t-6e]: ../warden/canon/libs/TESTING.md#6e-what-the-runner-promises
[term-readme]: ../src/tooling/term/README.md
[tr-1g]: ./TEST_RUNNERS.md#1g-the-cross-engine-subset
[tr-6]: ./TEST_RUNNERS.md#6-the-verification-gate
[tr-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[warden-readme]: ../warden/README.md
