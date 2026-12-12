---
title: Application Configuration Baseline
description: "The tsconfig flags, oxlint base and overrides, gate wiring, script set, tool pins and config-module shape every Worker application in this fleet shares, and the rule for what may vary."
---

# Application configuration baseline

> Owns the toolchain configuration an application repository is held to: the compiler flags, the linter's base and its overrides, the gate wiring,
> the `package.json` scripts, version pins, and the shape of a config module. Repositories reached different answers with no principle behind the
> divergence; this is the one answer.
>
> **Extend the base; local entries are additions only.** Forge exports one base per tool config, and `validate-config-files` holds each repository's
> `tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json` to it (§6); review holds the rest.
>
> Reader: a developer who sets up or changes an application repository's toolchain configuration, or who reviews a change to it.
>
> Defers to: [`TESTING.md`][t-6] §6 for what the gate tiers mean and what a step's tier is; [`FORGE_CONSUMPTION.md`][fc] for the
> application-to-library relationship, which is a different subject from the toolchain.

---

## 0. Quick Reference

- §1 The tsconfig base: extend the base by its `node_modules` path, add `paths` and `include`, a node program for `tests/`, a build-time program for
  `config/`, `scripts/` and `playwright.config.ts`, no `exclude` key
- §2 The oxlint base and its overrides: one base every repository extends, variation only as additions
- §2a The shared oxlint base: extended by path, and the ignore list each repository states itself
- §2b Overrides are scoped and reasoned: the shared overrides, and what a legitimate local one looks like
- §2c The formatter copy: `.oxfmtrc.json` copies the base and adds its own ignores
- §3 Wiring the gate from the preset: the preset is the table, merged with only the repository's own rows
- §4 The script set: the scripts every repository has, and the sets conditional on what it holds
- §5 One fleet version per tool: one fleet version, forge's pin is the fleet's pin
- §6 Config modules under `config/`: one named export of a `define*` call, no top-level work, and the row that holds them and the tool configs

---

## 1. The tsconfig base

<!-- rule:config-baseline-tsconfig-extends-base --> `TSCONFIG_BASE`, from `@y-core/forge/tooling/gate`, is the `node_modules` path of the file
`@y-core/forge/tooling/tsconfig.app.json` exports, and its TSDoc owns why `extends` names a path. The base holds the module settings, the JSX source
and every strictness flag beyond `strict` as one set, not a menu: each removes a class of defect the type checker would otherwise hand to review.
What a repository adds is an option the base leaves unset, such as `resolveJsonModule`. `tsconfig.node.json` and `tsconfig.config.json` extend
`./tsconfig.json` rather than the base, so each program takes every Worker option and the local `paths`; a second set of options would be a second
baseline to drift.

**`paths` declares the generated asset module, locally**, so markup names `@assets` rather than a path into a build artifact; it cannot live in the
base, because `paths` resolves against the file that declares it.

```json
{ "paths": { "@assets": ["./.forge/assets.ts"] } }
```

<!-- rule:config-baseline-tsconfig-no-exclude --> **Three programs split the tree by directory, so none needs an `exclude`, which drifts from the
`include` beside it.** `tsconfig.json` is the Worker program, and its `include` covers `src/` and `.types/`. `tsconfig.node.json` is the node
program, and its `include` covers `tests/` and `.types/`; the preset's `typecheck:node` row compiles it. A suite that calls node — a Playwright
spec, or one that reaches a node-only `@y-core/forge/testing` subpath — therefore lives under `tests/`. `tsconfig.config.json` is the build-time
program, and its `include` covers `config/`, `scripts/`, `playwright.config.ts` and `.types/`; the preset's `typecheck:config` row compiles it.

**The node shim stays in the node program.** `@y-core/forge/testing/node` declares the `node:*` modules for every file of a program that references
it, not only the referencing file, so a Worker file compiled beside a referencing suite imports `node:os` and typechecks. One file under `tests/`
references the shim, and `validate-config-files` fails a reference that the Worker program reaches, or a `types` entry that names it.

<!-- rule:config-baseline-build-time-program --> **A program compiles the build-time trees, because nothing else type-checks them.** Bun loads
`config/` and `scripts/`, and Playwright loads `playwright.config.ts`, without type-checking them, so a forge signature they call can change
under them unseen. Those trees run with node's and Bun's globals, which `"types": []` does not declare. The build-time program therefore names
`@y-core/forge/tooling/build-time` in `types`, and adds only that and its `include`, which reaches neither `src/` nor `tests/`; the Worker
program never names it, and neither does a file the Worker program reaches. A Worker file that a config module imports sees `process` in the
build-time program; `typecheck` still compiles it in the Worker program, which does not.

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "types": ["@y-core/forge/tooling/build-time"] },
  "include": ["config/**/*.ts", "scripts/**/*.ts", "playwright.config.ts", ".types/**/*.d.ts"]
}
```

**`allowImportingTsExtensions` is forge-specific and not baseline**: forge needs it only because oxlint loads its lint plugin through Node's ESM
resolver.

---

## 2. The oxlint base and its overrides

### 2a. The shared oxlint base

<!-- rule:config-baseline-oxlint-extends-base --> `OXLINT_BASE` is the `node_modules` path of the file `@y-core/forge/tooling/oxlint.base.json`
exports, and its TSDoc owns why it is one. The base holds the plugins, the `forge/*` plugin bundle, the categories, every rule and the shared
overrides, and a local value of any of them replaces the base's instead of adding to it. A change to a base rule is a fleet change, made in forge.

<!-- rule:config-baseline-oxlint-ignore-patterns --> `ignorePatterns` is the one list each repository states, because oxlint does not inherit it
through `extends`; the generated trees are its floor, and any vendored tree of the repository's own joins them.

**The base's type-aware rules run only under `oxlint --type-aware`**, a gate row (§3). Their `off` entries are as load-bearing as the `error` ones:
without them the run is noise, and a noisy row is a row someone turns off.

### 2b. Overrides are scoped and reasoned

<!-- rule:config-baseline-oxlint-override-reasoned --> A local override is an addition, which oxlint appends after the base's: an unexplained one
is indistinguishable from a rule someone could not make pass.

**The base carries the overrides every repository shares.** The spec override covers `*.test.ts`, `*.test.tsx`, `*.browser.ts` and
`*.workerd.ts`. It turns the design and accessibility rules off, because a test feeds in the adversarial markup that a rule exists to catch, and it
turns `forge/exact-markup-assertion` on. The build-time override covers `config/**`, `scripts/**` and `playwright.config.ts`. It restates the
valibot ban and drops the tooling one, because those trees are build-time code, compiled by the build-time program apart from the Worker's.

**A repository-specific override is legitimate when it is narrow and the narrowing is the argument**, such as a block scoped to the one view
directory that owns a page's live region. A block scoped to `src/**` is a disagreement with the base, and it belongs in the base or nowhere.

### 2c. The formatter copy

<!-- rule:config-baseline-oxfmt-copy --> `bun fmt` ignores `extends`, so `.oxfmtrc.json` is the one tool config a repository copies from
`@y-core/forge/tooling/oxfmt.base.json`. The repository's own ignores, such as `**/*.md` under the `markdown` opt-in (§3), join the base's, and a
changed option is a fleet change, made in the base.

---

## 3. Wiring the gate from the preset

**`createCloudflareWorkerSteps()` is the table.** A repository's `config/steps.config.ts` exports `stepsConfig = defineStepsConfig({ tiers })`
with the preset's tiers. Rows of its own are merged in with `mergeTiers`, each into the tier [`TESTING.md`][t-6a] §6a puts it in.

**The setup a table needs comes from the library too**: `createAppContrastConfig()` builds the `contrast` option and `createWardenAppSteps()`
addresses the installed canon, and their option types own what each takes. Resolving forge's stylesheet directory or the canon's path by hand
restates what the library knows.

**`createWardenAppSteps()` is the table's second half, merged onto the preset rather than hand-assembled.** Its rows cannot come from the preset,
because the preset's source may not import warden. Writing them out again gives each row's tier and `dependency` flag a place to drift. Its TSDoc
and source own the rows.

**The preset emits `lint:types` in its `static` tier.**

<!-- rule:config-baseline-no-local-type-aware-lint --> The gate refuses a label one tier holds twice, so a local row is a failure rather than an
addition, and is deleted when the repository takes the preset.

<!-- rule:config-baseline-type-aware-linter-pinned --> The preset's `lint:types` row runs that package: without it the type-aware rules in §2a
are a config nothing executes, and at a version `oxlint` was not released against the two run as a pair nobody tested.

**Ordering is never a reason to decline an opt-in.** Each preset tier above `static` leads with `createTierRef()` naming the tier below. A merged
`unit` row therefore runs after the preset's `unit` rows and ahead of every `runtime` one ([`TESTING.md`][t-6a] §6a).

**An opt-in is a statement about the application, not about the shape of its gate:**

| Opt-in | Set when the application has |
| --- | --- |
| `db` | A D1 binding |
| `browser` | A browser set |
| `workerd` | A workerd set |
| `design` | `ui/*` |
| `warden` | A cloned governing corpus |
| `markdown` | Normalized prose |

The `markdown` opt-in also requires ignoring markdown in `.oxfmtrc.json`, so that the formatter and the check do not own the same bytes.

**Firefox and WebKit are not a preset option.** An application that runs them merges `createCrossEngineStep()` into its `scheduled` tier
([`TESTING.md`][t-6e] §6e).

---

## 4. The script set

**These scripts exist in every application repository**, so a command learned in one works in the next:

| Script | Runs |
| --- | --- |
| `verify` | `forge verify` — the `runtime` tier, the approval gate |
| `verify:static` | `forge verify --tier static` — the interim check |
| `verify:unit` | `forge verify --tier unit` — the task check |
| `verify:scheduled` | `forge verify --tier scheduled` — what a tag and the daily cron run ([`TESTING.md`][t-6a] §6a) |
| `fix` | `forge verify --fix` |
| `lint` | `forge verify --only lint` — checks, never writes |
| `test` | `bun test` |
| `test:browser` | `playwright test --project=chromium` |
| `dev` | The asset build, then `forge cf dev` |
| `dev:forge` | `test -d /src/forge \|\| { echo "dev:forge: /src/forge is not available — nothing synced" >&2; exit 0; }; bun run /src/forge/src/tooling/dev/sync.ts`; `bun i` restores the pinned release |
| `build:assets` | `forge assets build all` |
| `types:assets` | `forge verify --only types:assets` |

**`lint` and `fix` are two verbs, not two spellings of one**: `lint` reports and writes nothing, `fix` writes and reports nothing, so a `lint` never
quietly rewrites the tree.

**These sets are conditional on a fact about the repository:**

- **`db:*`** — present when the application has a D1 binding: `db:backup`, `db:compose`, `db:lint`, `db:migrate`, `db:reset`, `db:restore`,
  `db:schema:check`, `db:status`.
- **`cf:*`** — present when the application is deployed to a remote account, **and absent where it is not**. **`cf:status` is the dry run and
  `cf:sync` is the `--commit`**, so the safe command is never named after the dangerous one. Where every resource id in the worker config is a local
  placeholder, a provisioning verb would create real resources and write their ids over the placeholders. The absence is therefore a control, not an
  omission.
- **`release`** — present only where the repository publishes.

---

## 5. One fleet version per tool

**One fleet version per tool, and forge's pin is the fleet's pin.**

<!-- rule:config-baseline-fleet-toolchain-pin --> A bump lands first in forge, where the gate, the lint plugin and the design corpus live, and
then reaches every application in one sweep, so an application neither leads a bump nor stays behind one.

<!-- rule:config-baseline-toolchain-exact-pin --> Bun is the type checker and the formatter as well as the runtime, so `engines.bun` names the
pinned Bun as its floor. `oxlint` re-classifies between patch releases, so a caret would make a green gate a
property of when `bun install` last ran. Playwright is toolchain for the same reason: each release ships new browser builds, so a bump
changes what the browser tests prove, and the browsers and any CI image have to match the installed version exactly.

<!-- rule:config-baseline-caret-outside-toolchain --> Outside the toolchain the range is the point.

<!-- rule:config-baseline-minimum-release-age --> The lockfile decides what installs; the release age decides what an update may resolve. A
hijacked publish is usually pulled within hours, so an update never takes a release younger than the window. A bump to a release inside it
waits until the window has passed.

**A pin nothing uses is deleted.**

---

## 6. Config modules under `config/`

**Every module a tool loads by convention is `config/<concern>.config.ts`.** The tool's README owns what the tool loads, and from where.

<!-- rule:config-baseline-config-module-named-define --> Deriving the name from the call the module already makes means the gate needs no
table of names, and a new `define*` kind gets its name without a ruling. A loader that finds no such export names it in its error, and a second
export is a thing no loader reads. The helper comes from the subpath that owns the concern, and its TSDoc owns what it types.

<!-- rule:config-baseline-config-module-declares-only --> A call, an `if` or an `import.meta.main` block runs whenever any tool loads the
module, so a config module declares and does nothing else.

**A module holding only data the config modules import keeps a plain `.ts` name**, since the `.config.ts` suffix marks the entry points.

<!-- rule:config-baseline-config-dir-scope --> `config/` is where a developer tweaks the tools: a config's test only restates it, and a script
belongs beside what it serves.

**A third-party tool's config keeps the name and place its tool reads**: `playwright.config.ts`, `wrangler.jsonc`, `.oxlintrc.json`.

**`validate-config-files` holds the convention**, and `createCloudflareWorkerSteps()` emits it in `static`. `checkConfigFiles`'s TSDoc owns what it
fails, and `CONFIG_STATE_FILES` and `CONFIG_STATE_DIRS` own the default state that `config/` may hold. A `config/` with no `*.config.ts` fails too,
because it leaves nothing for a tool to read.

**The preset's row also holds the tool configs to their bases (§1, §2a, §2c)**, and `checkConfigBaseline`'s TSDoc owns what it fails. It fails a
`tsconfig`, `.oxlintrc` or `.oxfmtrc` spelled `.jsonc` as well.

[fc]: ./FORGE_CONSUMPTION.md
[t-6]: ./TESTING.md#6-the-verification-gate
[t-6a]: ./TESTING.md#6a-one-command-nested-tiers
[t-6e]: ./TESTING.md#6e-one-tier-per-moment
