---
title: Build Tooling
description: "The dependency-free CLI framework, the published verification gate and its check contract, and the automated release workflow."
audience: consumer
defers:
  - docs/ASSET_PIPELINE.md
  - docs/CLOUDFLARE_TOOLING.md
  - warden/canon/libs/LIBRARY_ARCHITECTURE.md
  - warden/canon/libs/TESTING.md
  - src/tooling/cli/README.md
  - src/tooling/gate/README.md
  - src/tooling/release/README.md
---

# Build tooling

## 1. Decisions behind the `tooling/cli` namespace

**A command is a value**: `createCommand` registers nothing by side effect, so a CLI is unit-tested by driving its tree, not by spawning a process.
**A gate or build verb is a published factory, not a script.** `createGateCommand` (§2f) and `createReleaseCommand` (§2a) take a config whose first
field is `cwd`, and a `bin.ts` resolves `cwd` and calls `execute`.

**Flags are a record typed `"boolean"` or `"string"`**, and `ResolvedFlags<F>` types the handler's argument, so no handler casts. A numeric flag is
a string the caller validates, which keeps the parser total. `multiple: true` is for a value that may contain a comma; a list stays comma-joined.

**`CommandBase` and `Command<F>` stay separate**: `run` takes its flags as a parameter, so `Command<F>` is invariant in `F`. Tree links are
`CommandBase`, and the `CallableCommand` cast in `execute` is the one place the invariance is discharged.

### 1c. Errors carry a kind, not an exit code

**`CliError` carries a `CliErrorKind` and no exit code, and the exit status is 0 or 1.** What a code would encode goes in the kind or the message,
where a reader and a test see it. A command that needs another code, or no `Error:` prefix, calls `process.exit` itself, as the gate does so its
summary prints last.

## 2. tooling/gate and tooling/release — project tooling

**`tooling/release` sits on top of `tooling/gate`.** The gate owns the changelog parser, the semver arithmetic and the barrel parser, because both
the release and the gate's checks read them. Owning them in the release would make a value cycle. **A barrel publishes a symbol only if a consuming
app would call it itself**; what serves only the command factories stays off `mod.ts`.

### 2a. createReleaseCommand — automated release workflow

**`createReleaseCommand` is the only way to cut a forge release, and it computes every place a version lives**: the tag, `package.json`'s `version`
and the changelog heading. **It pushes nothing**: it commits and tags on the current checkout and prints the push as the user's step on the host
(§2j).

**A refusal throws a `ReleaseError` and never calls `exit`** (§1c), so a test reaches each guard without mocking a process. The refusals and their
overrides are [`src/tooling/release/README.md`](../src/tooling/release/README.md#getting-past-a-refusal)'s. **The gate runs before the tag** because
`.github/workflows/release.yml` fires on a pushed tag ([`FORGE_STRUCTURE.md`](FORGE_STRUCTURE.md#7a-a-pushed-tag-publishes-the-release) §7a), where
a failure leaves a public tag with no asset. `config/release.config.ts` names the gate (§2l).

**A release is open until its tag exists, and each run re-derives its state from git and the working tree**, so an interrupted release is finished
by running it again. The README teaches the [sequence](../src/tooling/release/README.md#finishing-a-release-over-several-runs).

**A green gate is recorded in the git common directory**, and forge reads the record and never executes it.

**A release writes its files, then gates, then commits**, so the gate judges the exact bytes the tag names and its pass can clear the commit for a
push. The README says [what a failed gate leaves](../src/tooling/release/README.md#finishing-a-release-over-several-runs).

**A release carries the passes of `HEAD` over** when it changes only the version, the changelog and its digests, and runs the steps that can read
those files ([release README](../src/tooling/release/README.md#staging-files-and-choosing-the-gate)). **The suites carry over whatever they
read**, marked `releaseCarries`: only the version may differ in `package.json`, so its exports and dependencies are the ones they passed on.
A release whose version is already committed carries nothing.

**A release refuses when HEAD or the working tree changes while its gate runs.** The gate can run for minutes in a checkout other sessions write to.

### 2c. Git and manifest internals

**The git and `package.json` helpers in `src/tooling/release/` are unpublished**: forge publishes the release policy, not a `git` wrapper. Each
takes `cwd` first.

### 2d. Changelog promotion — the unreleased contract

**`[Unreleased]` is the only section a human edits.** Promotion retitles it and leaves every byte below unchanged, so `writeChangelog` normalizes
nothing. `--allow-empty-changelog` still promotes, so the top heading never falls behind `package.json` (§2e).

<!-- rule:forge-release-no-remote-url --> A remote's URL breaks in a clone with a renamed remote, and reading it would put a subprocess on a path
that is otherwise pure metadata.

**`src/tooling/gate/changelog.ts` returns its failures instead of throwing**, so §2e reports every malformed heading in one run. It imports nothing
from `node:`; file I/O lives in `src/tooling/release/pkg-json.ts`.

### 2e. Changelog gate invariants

**A `static` step checks `CHANGELOG.md` with the parser the release promotes with.** `warden/src/checks/changelog.ts` owns the invariants.

<!-- rule:forge-changelog-covers-surface --> A consumer learns of a new or removed import only from the changelog, so the gate compares the public
surface with `HEAD` rather than trusting the author to remember.

Deliberately unchecked, because the file disproves them: `---` separators, version contiguity and a trailing newline.

### 2f. createGateCommand — the published verification gate

**One runner, one table per project.** Each repository keeps its own table, forge's in `config/steps.config.ts`
([`TESTING.md`](../warden/canon/libs/TESTING.md#6e-what-the-runner-promises) §6e). `forge verify` loads that table; `createGateCommand` stays
published for a table built at run time. **Forge's table runs no `validate-menu-naming` row**: forge's `triggered` popups take computed ids, which
the check cannot read.

**The tiers are [`TESTING.md`](../warden/canon/libs/TESTING.md#6a-one-command-nested-tiers) §6a's, and a missing dependency is answered by the tier,
not the table.** A tier includes a lower one through `createTierRef()`, and nothing sorts a tier, so each preset tier above `static` leads with its
reference.

**The formatters in `src/tooling/gate/report.ts` stay unpublished**, so gate lines are not frozen fleet-wide.

**A pass is keyed by the tree, root, step table, forge and Bun version, and by the step's stamp**, and by `HEAD` too where the step judges only the
pending change. [`TESTING.md`](../warden/canon/libs/TESTING.md#6e-what-the-runner-promises) §6e owns when it answers, and the
[gate README](../src/tooling/gate/README.md#running-a-passed-step-again) what it cannot see.

- **A step keeps its pass when a later one fails**, so the next run starts at the failure. A red step loses its own, and no pass from another tree
  answers for it until it passes on these bytes.
- **A scoped run gives no pass because it may skip a step that writes what a later one reads.**

**The passes live in the git directory**, because in the working tree they would need every consumer's `.gitignore` and would change the tree
hash that keys them. A reviewer's baseline rests on them, never on an author's report
([`CODE_REVIEW.md`](../warden/canon/libs/CODE_REVIEW.md#1a-preparing-before-the-review-starts) §1a). **A commit cleared for a push has its own
record** ([`CLOUDFLARE_TOOLING.md`](CLOUDFLARE_TOOLING.md) §2), because the hook that reads it runs on a host with no Bun.

### 2g. createCloudflareWorkerSteps — the fleet preset

**A preset is a factory that returns an ordinary `StepTiers` table**, used whole or merged with an app's rows by `mergeTiers`. A complete preset
declares every tier in `GATE_TIERS`; `createWardenAppSteps` declares rows only and merges onto one.

**Generation leads judgment**: `wrangler types` and the asset-types emitter run before `typecheck`, so stale output surfaces as a type error. The
preset generates runtime types only (`--no-include-env`), because `Env` is the one `forge cf gen env` commits. Options exist only for real fleet
disagreements.

**A row whose rule binds every app has no option.** `validate-constant-casing` and `validate-fake-names` hold `CODE_RULES.md` §7e, so they always
run. `validate-reachable-files` stays an option because the app must name what it loads by path, and `validate-unused-exports` because an app
adopting it first writes a baseline or clears its unused exports.

The `static` rows `validate-secrets-config`, `validate-stray-secret-files` and `validate-secrets-boundary` hold an app's secrets to its
`defineSecrets` declaration, and `validate-dev-bundle` repeats the boundary on the bundle at `push`.

- <!-- rule:forge-env-optional-not-a-var --> An `optional` name types a var an operator sets in the dashboard, and a top-level `vars` entry of that
  name overwrites the value on every deploy.
- <!-- rule:forge-secrets-required-match --> Wrangler inherits no `secrets` block into an environment. `forge cf sync --commit` writes the block,
  and `env.dev` and `env.test`, which nothing deploys, also list optional names.
- <!-- rule:forge-secrets-selector-var --> A root resolves only when its selector names a slot; `forge cf sync --commit` adds a missing one as
  `"A"`.
- <!-- rule:forge-secrets-no-var-shadow --> Cloudflare deletes a secret when a var takes its name.
- <!-- rule:forge-secrets-no-stray-file --> A plain `wrangler dev` reads `.dev.vars` in place of the environment, so a stray file silently replaces
  the values forge resolves. File names match in any letter case.
- <!-- rule:forge-secrets-dev-boundary --> Secret fixtures and the dev store exist for tests and tooling. The check follows `#imports`, tsconfig
  `paths` and the package name, so no spelling of the import gets a fixture into a deploy.

<!-- rule:forge-gate-markdown-off-formatter --> `bun fmt` pads table cells unconfigurably, so beside `validate-markdown` each `bun run fix` reverses
the other.

### 2h. Roots are stated or derived, never discovered

**No function in `tooling/gate` or `tooling/release` walks the disk to find the project.** A root is either stated by the caller or derived from the
first `node_modules` segment of the module's own path ([`src/tooling/cli/README.md`](../src/tooling/cli/README.md)). Forge's own bindings state
`repoRoot`, which `config/paths.ts` derives from its own file path.

**Not `process.cwd()` and not a walk-up**: either can land on the wrong tree, and a check walking it reports the same green as one that found
nothing wrong. **A linked install is stated with `--root`**, because a `file:` dependency resolves to the checkout's realpath, which has no
`node_modules` segment.

### 2i. Checks are functions, not scripts

**Every validator the gate runs is a published `checkX(config)` returning findings.** The prefix states the layer:

| Prefix | Purity | Shape |
| --- | --- | --- |
| `parse*` / `find*` | pure | text → data. No disk, no root, no path. |
| `validate*` | pure | data → `Finding[]`. Every policy decision lives here. |
| `resolve*` | impure | config → files or contents. Walks disk, judges nothing. |
| `check*` | impure | config → `CheckResult`. Orchestrates the three above. |
| `format*` | pure | findings → strings. |

`check*` is the consumer's entry point and the rest are test seams. **A fixer is a separate verb**: `checkX` only reports and `fixX` only writes. A
rule a fixer would have to guess at stays report-only.

<!-- rule:forge-check-ok-derived --> A check that reports a failure but forgets to flip a flag is then not expressible.

**An empty scan set fails through `createEmptyScanResult`**, because a check that read nothing reports the same green as one that found nothing. A
check that may legitimately reach zero says so at that branch. **A drift check over a generated module compares content, not layout**: both sides
pass through `bun fmt`.

**Every check takes an explicit `root` (§2h) and every forge-specific allowlist as config.** Where the tree states a fact, the check derives it and
config overrides, because a hand-kept list rots on a rename.

### 2j. The checkout and the amend floor

**Sessions and agents work in `/src/forge`, on `main`, one handoff at a time**
([`AGENT_WORKFLOW.md`](../warden/canon/shared/AGENT_WORKFLOW.md#4b-commits-and-the-push) §4b,
[`AGENT_WORKFLOW.md`](../warden/canon/shared/AGENT_WORKFLOW.md#5b-a-tasks-path-to-main) §5b). There are no pull requests and no branch workflow, so
the check is the full gate `cc-tester` runs before approval. One checkout holds one handoff because a gate run reads every file in the tree.

<!-- rule:forge-fleet-settings-deny-push-options --> A deny list cannot enumerate every spelling of a push, so it also denies `git -c`,
`--config-env` and `git config`, through which a push alias could be set. Its `*` spans spaces, so a rule behind `git -C <dir>` also matches a later
word such as `push` in a commit message; run such a command from inside the directory.

**A commit goes to `main` only once `verify:push` passed on it**, in forge, in every library and in every app, because `main` is what the next clone
and `production` start from. Only the pushed tip needs the pass: nobody is handed the commits under it. `main` only moves forward, so an undo is a
revert. A version tag needs the same pass and a commit already on `main`, because the tag is what a library ships.

**A `pre-push` hook on the host holds the rule**. [`CLOUDFLARE_TOOLING.md`](CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed) §2 says why
it is a hook and what gets past it.

**The amend floor is `origin/main`.** Above it, a commit the user approved and has not pushed may be reworded with a new approval. A content change
is a new handoff, and a tagged commit is never amended. At or below it, history is published.

**`forge release` refuses a previous tag that HEAD does not descend from or that a reachable remote lacks**, because the release would build on a
tag no consumer has. Neither refusal is a gate step, so an offline `verify:push` never fails for the network. **Make one commit per approval on
`main`**, a review fix included, and **write the `[Unreleased]` entry in the commit that earns it**, or the release refuses far from the cause.

### 2k. `dev:forge` is asked for, never automatic

**`syncForge` replaces the forge under a consumer's `node_modules` with this checkout, packed as published.** A consumer runs it as its `dev:forge`
script ([`CONFIG_BASELINE.md`](../warden/canon/apps/CONFIG_BASELINE.md#4-the-script-set) §4). **It is not a `postinstall` hook**, because its result
disagrees with the lockfile on purpose; a plain `bun i` restores the pinned tag.

### 2l. A forge release never waits on consumers

**The release gate is `verify:push`, which reads nothing outside this checkout**, so no consumer can block a forge release. Component coverage
is the demonstrator's check; run it after `dev:forge` (§2k) to see it ahead of a release. `verify:push` holds the cross-engine row, so a
machine without both Playwright servers can cut a release only from a commit whose pass carries over (§2a,
[`TEST_RUNNERS.md`](TEST_RUNNERS.md#1g-the-cross-engine-subset) §1g).

**`engines.bun`'s floor is `packageManager`'s version**, and the release workflow installs that version, so the release gate runs on exactly the
floor. Raise both in one change; `validate-packaging` fails while they differ.

### 2n. A Node-reached export is declared under `forge.node`

**A subpath a Node process imports is listed under `forge.node` in `package.json`, and its export points `import` at a generated
`<stem>.node.mjs`.** Node neither strips types under `node_modules` nor resolves forge's extensionless imports
([`NAMESPACES.md`](NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt) §3c). Every bundle, drift row and export check derives from that
list; an unlisted export still passes, because the declaration is the claim.

<!-- rule:forge-node-bundle-generated --> A drift step per bundle rebuilds it on every gate run, so a hand edit never outlives the next run.

<!-- rule:forge-bundle-no-extensionless-shadow --> Inside `node_modules`, Bun resolves `../validation/mod` to a `.mjs`, `.js` or `.cjs` ahead of
`mod.ts`. Forge's own modules would then load the bundle while their siblings load the source, splitting module state such as `createVouchedCheck`'s
registry in two.

### 2o. Altered code and `process.kill`

**The red-proof step serves each alteration in memory**, so no reader of the checkout meets a file without its guard
([`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#4c-a-change-starts-from-a-failing-test) §4c).

**`process.kill` in altered code reaches only its own run.** The step alters its own sources too, and a cleanup without its condition kills every
process its user owns. The plugin that serves the alteration also holds `process.kill`, so `RED_PROOF_EXCLUDED` in `config/exemptions.ts` keeps
that plugin from being altered. Nothing else is held back ([gate
README](../src/tooling/gate/README.md#proving-that-tests-notice-a-change)).

### 2p. Each change is red-proved once

**The `red-proof` step judges everything since the nearest commit already proved**, not since `HEAD`. A commit made outside the process is
therefore judged by the next run, and `push` needs no row of its own.

**Where no commit is proved, the step judges from where `HEAD` left `origin/main`.** Without that point it warns instead of failing, and judges only
the pending change. A commit on `origin/main` was proved before its push (§2j), and a new repository could otherwise never pass. The release
workflow, a fresh clone with 30 minutes, would judge the whole release again. **A test weakened in a commit of its own is not judged**, because no
source changed; review reads for that.

### 2q. What a red-proof run keeps

**A caught alteration outlives an edit to any file but its own source and the test that caught it.** A changed helper is not noticed, and forge
accepts that: the cost is a condition whose test has stopped guarding it, never a failing test that passes. Any other verdict is tried again, one
that only passed its deadline included, since a busy machine can cause that.

## 3. The compatibility-flag posture every forge app states

<!-- rule:forge-worker-compat-posture --> forge targets the pure Workers surface, so a dependency that reaches for a Node built-in is refused rather
than shimmed. If your build refuses `node:path`, this rule refused it: drop the dependency or use its Workers-native equivalent, not
`nodejs_compat`. A compatibility date is not a posture, because past wrangler's default-on date the Node flags switch on, and stating the `no_*`
flags makes a date bump safe.

### 3a. What the check reads, and its trap

**`checkCompatibility` judges every deployment as wrangler builds it.** An environment's own flag set replaces the top level's, so each `env.*`
block that states one is judged on its own. `createCloudflareWorkerSteps()` judges every Worker config an app holds in the one
`validate-compatibility` row. An isolate loaded through a `worker_loaders` binding takes its flags from source, which this check cannot see.

## 5. Terminal output measured in one place

[`src/tooling/term/README.md`](../src/tooling/term/README.md) teaches the calls. **`tooling/term` returns strings and never writes or throws**, and
no other namespace owns a padding expression. **Color is threaded, never ambient**: a renderer takes a `Colorize`, defaulting to none. **It is a
sink**: `config/namespaces.ts` declares it a leaf, and the namespace-graph step fails any edge out of it.

## 6. Curating a demonstrator into a skeleton

`forge curate` copies a demonstrator's tree without the dropped features. [`src/tooling/curate/README.md`](../src/tooling/curate/README.md) teaches
the manifest and the command; the subsections hold the rulings.

### 6a. Markers are matched on the comment

**A marker is matched on the comment that ends its line, never on the line's content**, so reformatting the code does not break it. A marker outside
its feature's seams, or naming an undeclared feature, is refused, since the line would otherwise survive silently.

### 6b. Requirements close in both directions

**A kept feature keeps what it requires, and a dropped feature drops what requires it**, so every import in the skeleton resolves. Mutually
requiring features are one feature, so a cycle is refused. With `features: true`, the import-boundary row catches a feature importing one it does
not require, before a curation cuts that edge unseen.

### 6c. A curation refuses before it writes

**A curation that breaks a rule writes nothing**: the whole manifest is checked whichever features are dropped. **A copy keeps every other byte**,
so a `package.json` whose scripts cannot be removed as lines is refused rather than reformatted.

### 6d. Regeneration runs only after a drop

**A feature's `regenerate` runs only in a copy that keeps that feature and drops another**, because otherwise the demonstrator's files are still
true.

## 7. A tooling subpath is build-time only

<!-- rule:forge-tooling-subpath-build-time-only --> A tooling module imports `node:*` built-ins and dev-only packages, which a Worker bundle cannot
load. Only the build-time trees of an app's layout ([`CONFIG_BASELINE.md`](../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base) §1) may
reach one, and `eslint/no-restricted-imports` in `src/tooling/config/oxlint.base.json` refuses the rest.

**`@y-core/forge/tooling/assets/types` and `@y-core/forge/tooling/gate/types` publish a namespace's types apart from its barrel**, so a program
typed without the node stub can name a config type; `tests/fixtures/workers-consumer/` compiles one. **`@y-core/forge/tooling/build-time` is the
types-only entry that declares the node and Bun globals build-time code sees**, and an app names it in `tsconfig.config.json`'s `types`.

## 8. An app's development relaxations

An app loosens a production rule in development only through a module the build selects. Why an armed build is never deployed is
[`CLOUDFLARE_TOOLING.md`](CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed) §2's, forge's hook mechanics are
[`NAMESPACES.md`](NAMESPACES.md#5i-dev-only-relaxations-live-in-relax) §5i's, and the recipe is [`src/relax/README.md`](../src/relax/README.md)'s.

### 8a. One alias pair holds every relaxation

<!-- rule:forge-relax-alias-import --> **A new relaxation is an export on the `#app/relax` pair**: `./src/app/relax.dev.ts` under `forge-dev` and
`./src/app/relax.strict.ts` under `default`. A path import pins the strict file under every condition, so the relaxation never arms.
[`APP_ARCHITECTURE.md`](../warden/canon/apps/APP_ARCHITECTURE.md#1c-development-relaxations-are-modules-the-build-selects) §1c owns the one-pair
rule.

<!-- rule:forge-relax-dev-export-typeof --> `bun check` reads only the strict file, so the annotation alone holds the dev export's shape.

## 9. Environment configuration in two layers

[`src/config/README.md`](../src/config/README.md) teaches the calls.

**Bindings and vars are generated from `wrangler.jsonc`, never written by hand.** `forge cf gen env` emits the env schema
([`CLOUDFLARE_TOOLING.md`](CLOUDFLARE_TOOLING.md#1h-the-env-schema-is-generated-never-assembled) §1h) and `validateBindings` enforces it on the
first request.

**App config is written through a `config` store over vars the first layer validated, and a schema failure throws.** A malformed environment is a
deployment defect, so it throws rather than returning a `Result`
([`FORGE_ERRORS.md`](FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw) §5e). A store resolves once per `env`
object, keyed on its identity. A development-only config change goes on the `#app/relax` pair (§8a), never a switch in `config`.

### 9a. A guard's configuration is a required group

**A group whose absence removes a guard is a `createRequiredGroup`; only a group whose absence removes a feature is a `createOptionalGroup`.** A bot
check, a signing key and a webhook secret are guards. An optional group that gates to `null` registers a route with no guard and no report, while a
required group throws on every request and names the missing key.
