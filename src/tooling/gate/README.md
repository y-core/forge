---
title: The Verification Gate
description: "The verify command over a declared step table, a pre-built step per check forge ships, and the changelog and semver parsers it reads version state with."
audience: consumer
---

# `@y-core/forge/tooling/gate`

A project's verification gate is **one command over one table**. You declare the table in `config/steps.config.ts`. `forge verify` finds it,
resolves the rows that the requested tier selects, and runs them fail-fast. You write no binding script and no spawnable file per check.

Use this namespace to wire a repository's gate, to add a check to one, or to read a repository's version state.

```ts
import { createCloudflareWorkerSteps, createTierRef, defineStepsConfig, mergeTiers, type StepTiers } from "@y-core/forge/tooling/gate";
```

> **Node.js / Bun only.** This namespace shells out to your build tools through `node:child_process` and reads and writes files through `node:fs`.
> **Do not import it into a Cloudflare Worker or a client bundle.**

> The rulings behind this surface are [`BUILD_TOOLING.md`][bt-2] §2's, and the general law behind the tiers is [`TESTING.md`][t-6a] §6a.

---

## Getting started

**One file.** `config/steps.config.ts` exports `stepsConfig = defineStepsConfig({ tiers })` and nothing else. It is a config module, so the preset's
`validate-config-files` row fails a default export, a second export, or a top-level statement that runs ([`CONFIG_BASELINE.md`][cb-6] §6). Each
tier is a key that lists its rows in the order they run. A preset is a whole table, so the usual file is the preset plus your own rows. A check that
forge ships no step for is an ordinary `cmd` row, as `check:bindings` is below.

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";

export const stepsConfig = defineStepsConfig({
  tiers: mergeTiers(createCloudflareWorkerSteps({ assetConfig: "config/assets.config.ts", browser: true }), {
    static: [{ label: "check:bindings", tail: 30, cmd: ["bun", "run", "tools/check-bindings.ts"] }],
  }),
});
```

A hand-written row states its `label` (the `--only` token and the name reported on failure), its `cmd`, and the `tail` of captured output to show
when it fails. Add `fix` for what `--fix` spawns instead, `requires` for a tool the machine may not have, and `watches` for the paths that
`--affected` runs it on. Its tier is the key you list it under.

Then wire the scripts:

```json
{
  "scripts": {
    "verify": "forge verify",
    "verify:static": "forge verify --tier static",
    "verify:unit": "forge verify --tier unit",
    "verify:scheduled": "forge verify --tier scheduled",
    "lint": "forge verify --only lint",
    "fix": "forge verify --fix"
  }
}
```

`config/steps.config.ts` is the default path, published as `DEFAULT_STEPS_CONFIG`. **An absent default path is an error, not a silent empty gate.**
So is a `--config` that names a file that does not exist, and so is a module whose `stepsConfig` export is missing or is not a `defineStepsConfig`
table, so a typo never reads as green.

---

## Picking the tier for the moment

Each script is a tier. In a table built from a preset, each tier runs everything that the tier above it in this table runs:

| When you are | Run | What it adds |
| --- | --- | --- |
| Writing, between checkpoints | `bun run verify:static` | Every row that judges the source rather than running it |
| Closing a task, before review | `bun run verify:unit` | Every row that runs the code and needs nothing installed beyond your dependencies |
| Closing an epic | `bun run verify` | The runtime rows — the database rows — over your pending changes. No Playwright spec |
| Tagging a release, and the daily cron run | `bun run verify:scheduled` | Every runtime row whole, the browser set on Chromium (and on Firefox and WebKit where you added `createCrossEngineStep()`), the workerd set, your own Playwright project where you set `integration` ([Running a Playwright project of your own](#running-a-playwright-project-of-your-own)), and the rows that judge a finished change: the deployed bundle |

[`TESTING.md`][t-apps-6a] §6a's lines decide which tier a row belongs to. **A heavy row runs at `scheduled`**, by the rule in the library canon's
[`TESTING.md`][t-6c] §6c, and every Playwright row is a heavy row: the browser set on each engine, the workerd set, and your own project's row. The
cron run's `verify:scheduled`, or the run before a tag, therefore catches a broken page or a request that workerd mishandles, not the run at an
epic's close. To confirm a UI change in a browser before then, run the one spec that covers it, `bun run test:browser -- <spec>`, never the whole
set. `forge verify --list` prints the rows that a tier resolves to.

**At `runtime`, a runtime row runs only as much as your pending changes need**, as the next section explains. At `scheduled`, every row runs whole.

---

## Deciding which runtime rows a change reaches

**By default, an application declares nothing for this.** At `runtime`, the database rows run on every change, and no Playwright row is at
`runtime`. The pending changes are the working tree against `HEAD`, read as `--affected` reads them (below). **A run that leaves a row untouched is
still the gate**, not a scoped run, and it records a receipt.

**A row that `--only` names runs whole**, whatever the pending changes reach, so `--only db:lint` checks a row that the run would leave untouched.
That run is scoped, and it records no receipt.

**A row with a `stamp` also runs whole when its stamp has changed**, and `--affected` selects it then, though no changed path touches its
`watches`. `stamp(cwd)` names an input outside the work tree, such as an installed package's version or an ignored `.env` file, and each builder
that stamps its row says what it stamps in its TSDoc. A receipt records the stamp under which each row last passed, so the first run after an
upgrade checks the database again. A table named with `--config` keeps no receipt, so its stamps are never read.

**Leave `watches` off a Playwright row** ([`TEST_RUNNERS.md`][tr-6] §6).

**The gate holds every `watches` glob to a file in the work tree**, tracked or untracked. A glob that matches nothing, usually a directory you
renamed, fails the gate before any row runs, naming the row, the field and the glob. A glob with no `/` is exempt, because it may name a root-level
config you have not created yet, and so is a glob that starts with `../`, which lies outside the tree. `src/x` and `src/x/**` answer for each other.

**The database rows run on every change unless you pass `exercises` and `graph`**, because `config/db.config.ts` can name a schema outside `root`.
If a repository checks a namespace graph with `createNamespaceGraphStep`, it passes the same graph and the namespaces that the database tooling
runs. The rows then watch each of those namespaces, every namespace they reach through the graph's edges, the graph's primitives, and `root`. An
absolute `root` still runs them on every change. `createDbSteps` returns its rows by tier, so merge it onto your table instead of taking `db: true`:

```ts
import { createCloudflareWorkerSteps, createDbSteps, mergeTiers } from "@y-core/forge/tooling/gate";

mergeTiers(createCloudflareWorkerSteps(), createDbSteps({ root: "tests/fixtures/db-schema", exercises: ["tooling/db"], graph: GRAPH }))
```

A namespace that the graph does not declare, or `exercises` without `graph`, throws when the table loads. When `forge` names a source file instead
of the installed binary (`["bun", "run", "src/cli.ts"]`), a change to anything that file imports runs the database rows whole.

---

## Choosing which checks your gate runs

Every validator that forge runs on itself is a pre-built step that you can drop into a table, and a published function that you can call on its own.
Pick the rows that match rules your repository holds. Each builder is named for its check (`createExportsStep`, `createMarkdownStep`,
`createContrastStep`), and its TSDoc, which your editor shows on the import, says what its row fails. `forge verify --list` prints the label that
each row answers `--only` to. `createBundleStep` takes its label from you, for a committed bundle that a node process loads.

Tool rows such as `createTypecheckStep` and `createTestStep` carry no check and only spawn. `createTestStep` takes a `label` of your own for one set
of a split suite. `timeoutMs` sets the default timeout for every test the row runs, in place of Bun's 5 s; a test that passes its own timeout keeps
it.

`createTypecheckStep` spawns `bun check` and `createFormatStep` spawns `bun fmt`. A table that holds either, as `createCloudflareWorkerSteps` and
`createLibrarySteps` both do, therefore needs the Bun that forge's `engines.bun` names, and no `typescript` or `oxfmt` install. List the typecheck
row first in a table of your own: a type failure cascades into misleading lint and test failures.

**`createCloudflareWorkerSteps` type-checks three programs, one row each.** `typecheck` compiles `tsconfig.json`, the Worker program.
`typecheck:node` compiles `tsconfig.node.json`, the program for `tests/`. `typecheck:config` compiles `tsconfig.config.json`, the program for
`config/`, `scripts/` and `playwright.config.ts` ([`CONFIG_BASELINE.md`][cb-1] §1). `createLibrarySteps` emits `typecheck` alone.

`createBrowserStep`, `createPlaywrightProjectStep`, `createWorkerdStep` and `createDbSteps` spawn something that a machine may not have
([Requiring a tool that may be missing](#requiring-a-tool-that-may-be-missing)).

**`leavesNoTemp: true` fails a spawned step that exits with anything in the `TMPDIR` that the gate gives it**, and the failure names each entry.
`createTestStep` and `createWorkerdStep` take it. The check skips only the entries that a step's `tempCaches` globs name as kept by design.

**The documentation, changelog, design and corpus-index rows are warden's, not this namespace's.** They come from `@y-core/forge/warden/steps`,
and an application merges the ones it needs onto its table with `mergeTiers(…, createWardenAppSteps(…))`. No preset here can emit them: this
namespace lives under `src/`, and nothing there may import warden.

---

## Starting from a preset

Presets compose the tables that this fleet shares, so a repository names its policy instead of its rows. **Each preset alone is a whole gate**:
`tiers: createCloudflareWorkerSteps()`. A tier that a preset does not declare runs as the nearest declared tier below it.
`mergeTiers(preset, yours)` adds your rows in its TSDoc's order.

To put a row earlier in a tier than a merge puts it, write that tier's list yourself:

```ts
import { createCloudflareWorkerSteps, defineStepsConfig } from "@y-core/forge/tooling/gate";

const preset = createCloudflareWorkerSteps();

export const stepsConfig = defineStepsConfig({ tiers: { ...preset, static: [myStep, ...(preset.static ?? [])] } });
```

**Merge one complete preset, never two.** Each preset includes its own lower tiers, so two presets hold those rows twice, and the gate refuses the
table because of the duplicate label. `createWardenAppSteps` is built to merge: it declares rows and no reference.

**`createCloudflareWorkerSteps(options?)` — a Worker application.** Its rows run generation before judgment ([`BUILD_TOOLING.md`][bt-2g] §2g).

Most rows are opt-in, and each option is a question about your repository, not a switch:

| You have | State | What it adds |
| --- | --- | --- |
| A `wrangler.jsonc` this gate should read | `workerConfig` | `--config` on `types:cf-runtime`, plus `validate-exposure` — tuned by `exposure` — and `validate-compatibility`, whose `compatibility` overrides the required flags and names `extraWorkerConfigs` judged beside it |
| An assets pipeline | `assetConfig` (and `assetOut`) | `types:assets`, `validate-asset-manifest`, `validate-service-worker` and `validate-consumer-css-sources`; with `workerConfig` too, `validate-asset-root` |
| Runtime types you supply yourself | `wranglerTypes: false` | Drops `types:cf-runtime` and `validate-generated-types`, which fails a wrangler-generated `.types/` file no row writes |
| An env schema `forge cf gen env` writes elsewhere, or none at all | `envSchema: { out, config }`, or `envSchema: false` | Moves or drops `validate-env-schema`, the default-on row that fails a committed schema a fresh `gen env` would write differently; `--fix` rewrites it |
| A secrets declaration somewhere other than `src/app/secrets.ts`, or secrets this gate should not judge | `secrets: { module }`, or `secrets: false` | Moves or drops the default-on secrets rows ([Holding secrets to the declaration](#holding-secrets-to-the-declaration)) |
| A suite split by the question each set answers | `testSets` | One labeled `bun test` row per set, replacing the single `test` row that `tests` feeds |
| `ui/*` components and a Tailwind stylesheet | `design` | The platform-CSS and class rows; `design.cssDir` adds `validate-css-tokens` |
| Contrast pairs this repository draws | `contrast` | `validate-contrast` — the audit fails a run that measured no pairs |
| A browser-only directory tier of your own | `ssrBoundary` | `validate-ssr-boundary`; `ssrBoundary.serverDirs` adds `validate-client-boundary`, which fails a module under `clientDirs` importing one of those directories at value |
| A directory or source file the rest of `src/` may not import, save named files | `importBoundary` | `validate-import-boundary`; `importBoundary.features: true` also reads the feature manifest, and a root without one checks no features |
| A third-party tree copied into your source | `vendorDir` | `validate-vendor-boundary` — a module inside it may import the tree itself and packages, never a directory or source file beside it under its parent |
| Markdown `bun fmt` has been told to ignore | `markdown` | `validate-markdown` |
| A library's `.tsx` compiled under a consumer's tsconfig | `jsx` | `validate-jsx`; an application states `jsxImportSource` once instead |
| Cloned `.claude/` trees | `warden: true` | The `warden sync --check` row |
| D1 schemas, Playwright specs, workerd specs | `db`, `browser`, `workerd` | The prerequisite-bearing rows: the database rows close `static` and follow `createTierRef("unit")` in `runtime`, and `test:browser` and `test:workerd` close `scheduled` |
| A Playwright project of your own, such as an integration suite | `integration` | `test:<project>` after `test:workerd`, on `scheduled` alone ([Running a Playwright project of your own](#running-a-playwright-project-of-your-own)) |

**Some rows have no opt-out**, because each guards something an app gets wrong without noticing: `validate-dev-boundary`,
`validate-deploy-unarmed` and `validate-declared-imports` on `static`, and `validate-dev-bundle` on `scheduled`. Name the app's own dev-only code
`*.dev.ts`, and put code that the shared path calls behind the app's `#app/relax` alias ([`src/relax/README.md`][relax-readme]).
[`NAMESPACES.md`][n-5i] §5i, [`CLOUDFLARE_TOOLING.md`][ct-2] §2 and [`FORGE_CONSUMPTION.md`][fc-2b] §2b own what they fail.

**`validate-consumer-css-sources` asks for one `@import` per namespace whose markup you render.** Add each line its finding names,
`@import "@y-core/forge/<ns>/sources.css";`, verbatim to a `css[].input` of your assets config, or forge's markup renders unstyled.

**`validate-config-files` holds your `config/*.config.ts` modules** ([`CONFIG_BASELINE.md`][cb-6] §6), and under `createCloudflareWorkerSteps()` it
holds `tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json` to the bases forge exports as `@y-core/forge/tooling/tsconfig.app.json`,
`oxlint.base.json` and `oxfmt.base.json`. Extend the first two by the `node_modules` path `TSCONFIG_BASE` and `OXLINT_BASE` spell, copy the
formatter's, and add keys without restating one, inside an oxlint `overrides` entry too. It holds `tsconfig.node.json` and
`tsconfig.config.json` to the shapes [`CONFIG_BASELINE.md`][cb-1] §1 sets, and fails a build-time tree that the Worker or node program includes.
A repository that keeps its step table outside `config/` passes `configFiles: false` to either preset.

**Build the `contrast` option with `createAppContrastConfig()`** instead of resolving forge's stylesheet directory yourself. It cascades forge's
token files before yours, and it measures forge's pairs and floors:

```ts
import { createAppContrastConfig, createCloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

createCloudflareWorkerSteps({
  contrast: createAppContrastConfig({ root: ROOT, cssDir: "src/assets/css", tokenFiles: ["src/assets/css/custom.css"], accepted: ACCEPTED }),
});
```

An application with a mapping layer of its own states it as `mappingFile`, relative to `root`, in place of forge's `theme-base.css`. `criteria`
replaces forge's floors, and `replacePairs: true` measures `pairs` alone instead of after forge's `CONTRAST_PAIRS`. Forge's three token files
still cascade before `tokenFiles` either way.

`design.sources` does not fall back to the table's top-level `sources`. `design.deferred` defaults to `[]`, not to forge's own list
(`MODERN_CSS_DEFERRED`), because that list is keyed to paths in forge's own tree.

**`createLibrarySteps({ root, pkg })` — a library published under an `exports` map.** `pkg` is `{ name, version, exports, files }` verbatim from
`package.json`, and `exports`, `jsx` and `classOrder` each merge over the config derived from it. Only checks whose config is derivable from `root`
and the manifest live here; a check with project-specific policy is named alongside. It declares `static` and `unit`, and the higher tiers run as
`unit`.

### Holding secrets to the declaration

**`createCloudflareWorkerSteps` holds your app's secrets to its declaration with `static` rows** that follow `validate-env-schema`
([`src/config/README.md`][config-secrets]). Pass `secrets: { module }` when the declaration is not at `src/app/secrets.ts`, or `secrets: false` to
drop them. The rows are
`validate-secrets-config`, `validate-stray-secret-files` and `validate-secrets-boundary`, and [`BUILD_TOOLING.md`][bt-2g] §2g owns the rules
each enforces. Each finding names the edit that settles it by hand; `forge cf sync --commit` also settles a `secrets.required` finding and adds a
missing root selector ([`src/tooling/cf/README.md`][cf-secrets]).

---

## Configuring a check

Configuration goes to the builder, in the step table itself. A check's allowlists live there, not in a config file of their own.

```ts
// config/steps.config.ts
import { createExportsStep } from "@y-core/forge/tooling/gate";

createExportsStep({
  root: ROOT,
  packageName: pkg.name,
  exports: pkg.exports,
  files: pkg.files,
  browserOnly: [],
  sealedInternal: ["src/internal/mod.ts"],
});
```

**Where the tree already states a fact, the check derives it, and the config field is the override, not the declaration.** `browserOnly` is empty
above because a subpath under a `client` segment is browser-only by its own name. An entry is for a subpath that is browser-only under another name.
Each escape (`browserOnly`, `sideEffectOnly`, `sealedInternal`) is held to the tree it names: an entry that the convention already derives, or an
entry that names a subpath the map does not have, fails instead of sitting inert.

To change what a row depends on, or the paths `--affected` reads it by, pass `StepOptions` as the builder's last argument. A check's tier is the
key you list it under, so to move a check, move its entry.

### Opting out of a markdown rule

`createMarkdownStep` walks every `.md` under `sources` (default `["src"]`), and it honors both a `!`-prefixed source and the `exclude` list. A
generated tree, whose bytes another tool owns, goes in `exclude`.

```ts
import { createMarkdownStep } from "@y-core/forge/tooling/gate";

createMarkdownStep({ root: ROOT, sources: ["src", "docs", "README.md"], exclude: ["CHANGELOG.md", ".claude"], rules: { tables: "off" } });
```

Every rule is optional and accepts `"off"`, so a project opts out without forking the check. `rules.lineLength` is off by default and takes a
`scope` of path prefixes, for a tree where one part already holds a wrap column and another part does not.

**The fixer applies only the mechanical rules**, whose correct form is unambiguous: padding, markers, whitespace. A rule that needs a judgment,
such as a bare fence or an over-long line, is report-only.

### Deferring a CSS finding you cannot fix

`createModernCssStep` scans `.css`, `.scss`, `.sass`, `.ts` and `.tsx` under each entry of `sources`. A `!`-prefixed entry **excludes** a subtree,
which keeps a design corpus or a fixture directory that quotes the forbidden patterns out of the scan. A finding whose rule is `fail` blocks the
gate, and the other findings are warnings that survive a passing step.

```ts
import { createModernCssStep } from "@y-core/forge/tooling/gate";

createModernCssStep({
  root: ROOT,
  sources: ["src", "!src/fixtures"],
  deferred: [{ path: "src/legacy", ruleId: "forge-ui-platform-logical-spacing", owner: "task-1" }],
});
```

`deferred` is a **shrink-only** list: one entry per path and rule, each naming the task that closes it. An entry with an empty `owner` fails, and so
does an entry whose path does not violate its rule. Naming the list replaces forge's own list instead of adding to it.

`MODERN_CSS_RULES` in [`@y-core/forge/tooling/lint`][lint-readme] owns every rule id, its tier, its severity and the feature that replaces it.
Forge's design corpus explains the rule that each finding cites: `src/ui/design/floor.md` for a Tier A rule, and
`src/ui/design/reference/16-platform.md` for the other rules.

---

## Gating the comment budget

`createCommentBudgetStep` fails a comment outside the comment budget. List it in your `static` tier, for the reason that
[`FORGE_CONSUMPTION.md`][fc-1d] §1d gives. **`mergeTiers` takes exactly two tier tables**, so a table that already merges `createWardenAppSteps`
nests the calls:

```ts
// config/steps.config.ts
import { resolveAppRoot } from "@y-core/forge/tooling/cli";
import { createCloudflareWorkerSteps, createCommentBudgetStep, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";
import { createWardenAppSteps } from "@y-core/forge/warden/steps";

import pkg from "../package.json" with { type: "json" };

const ROOT = resolveAppRoot();

export const stepsConfig = defineStepsConfig({
  tiers: mergeTiers(
    mergeTiers(createCloudflareWorkerSteps({ root: ROOT }), createWardenAppSteps({ root: ROOT, packageName: pkg.name })),
    { static: [createCommentBudgetStep({ root: ROOT, sources: ["src", "config"] })] },
  ),
});
```

**A `//` summary above an unexported helper fails like TSDoc there.** To adopt the step on a tree that holds many, pass
`baseline: "config/comment-budget-baseline.json"` and run `forge verify --only validate-comment-budget --fix` once to write it. A file may then
keep as many as its entry allows and no more, and the fixer only ever lowers an entry, so rerun it as you delete them. The baseline holds
nothing else: a comment above a test case or on an `expect` line fails from the first run.

---

## Gating unused exports

`createUnusedExportsStep` fails an export, value or type, that no other module in `sources` imports. A test's import counts, and so does every
export that a published entry in `exports` reaches. List it in your `static` tier:

```ts
// config/steps.config.ts
import { createUnusedExportsStep } from "@y-core/forge/tooling/gate";

createUnusedExportsStep({
  root: ROOT,
  sources: ["src", "config", "tests"],
  exports: pkg.exports,
  packageName: pkg.name,
  baseline: "config/unused-exports-baseline.json",
});
```

**An application publishes no entry, so it passes `exports: {}`.** Its Worker entry's default export is exempt anyway, as long as
`.oxlintrc.json` turns `import/no-default-export` off for that file. The step reads that file for the defaults that the lint lets stand; name
another file with `lintConfig`.

**To adopt the step on a tree that already has unused exports, write the first baseline.** Run
`bun run verify --only validate-unused-exports --fix` once. The baseline holds each unused export by file and name, so only a new one fails.
Rerun the fixer as you remove them: a name the baseline holds fails once it is in use again or the file stops exporting it, until the fixer
drops it. Once the file exists, the fixer never adds a name; with no file, it writes every unused export, so deleting the file resets the
backlog. Without `baseline`, every unused export fails.

**If a tool reads an export by path and nothing imports it, mark the export.** Put
`/* dead-code-allow: unused-export — <reason> */` on its line or the line above, and name the tool in the reason. A `secrets.fixtures.ts`
module's `fixtures` export is one such export. A `define*` config export that its loader reads by name needs no marker.

[`FORGE_STRUCTURE.md`][fs-11a] §11a rules on what counts as a use and what is exempt.

---

## Holding each barrel to its own files

`createBarrelDisciplineStep` fails a `mod.ts` that re-exports a file it does not own, that exports one symbol under two names, or that exports a
symbol another barrel exports too, and a `mod.ts` that holds anything but re-exports. It also fails an unpublished `mod.ts` that its importers
skip. List it in your `static` tier:

```ts
// config/steps.config.ts
import { createBarrelDisciplineStep } from "@y-core/forge/tooling/gate";

createBarrelDisciplineStep({ root: ROOT, packageName: pkg.name, exports: pkg.exports, sources: ["src"] });
```

`sources` defaults to `["src"]`. Pass `packageName` so that an import through your own package name resolves to the file it names.

**If a barrel re-exports a file it does not own, export the names from the barrel that does, and drop them here.** A barrel owns the files under
its directory that no deeper `mod.ts` claims. A name that the barrel's own file passes on from another namespace fails the same way, so move the
re-export rather than routing it through a leaf. A package re-export, such as `@remix-run/headers`, passes.

**If one barrel exports a symbol under two names, keep one name.** `export const A = B;` counts as a second name for `B` here.

**If two barrels export one symbol, drop it from the barrel that the finding is on.** The barrel that owns the symbol's file keeps it, and the
finding names that barrel.

**If a barrel holds code, move it to a file the barrel re-exports a name from.** A barrel holds only `export { … } from` and
`export type { … } from`; an import, a declaration, a local `export { … }` or a call fails. When the moved code runs a side effect on import, list
its file in your `package.json` `sideEffects` so a bundler keeps it.

**If an unpublished barrel fails, delete it and point each importer at the file it uses.** It fails when a module outside its directory imports
one of its files directly, or when no module outside its directory imports it. A test's import does not count either way.

A star re-export in a barrel itself is `createExportsStep`'s finding, not this step's. A star re-export in one of the barrel's own files is
followed, so a name it passes on from a file the barrel does not own fails here as if it were passed on by name. [`FORGE_STRUCTURE.md`][fs-11c]
§11c rules on what a barrel may export.

---

## Failing a file nothing loads

`createReachableFilesStep` fails a module under `sources` that no entry point reaches. It reads the entry points from the files that declare
them, so you list only what no such file states. List it in your `static` tier:

```ts
// config/steps.config.ts
import { createReachableFilesStep, DEFAULT_STEPS_CONFIG } from "@y-core/forge/tooling/gate";

createReachableFilesStep({ root: ROOT, sources: ["src", "tests", "config"], appModules: [DEFAULT_STEPS_CONFIG] });
```

**Each app root declares its own entry points.** An app root is `root`, and every directory under `sources` that holds a `package.json` or a
wrangler config. The step reads the root's `package.json` targets and scripts, its wrangler `main`, and its `.oxlintrc.json` `jsPlugins`. Every
test, each Playwright config and the files its projects select, and each tsconfig's named files and `.d.ts` files are entry points too.

**If a loader imports a module by a default path, name the path in `appModules`.** Each entry is relative to every app root. Four default
paths are published, so you import them rather than spell them: `DEFAULT_STEPS_CONFIG` from `@y-core/forge/tooling/gate`,
`DEFAULT_RELEASE_CONFIG` from `@y-core/forge/tooling/release`, `DEFAULT_FEATURE_MANIFEST` from `@y-core/forge/tooling/curate` and
`SECRETS_MODULE_DEFAULT` from `@y-core/forge/tooling/cf`. Spell any other default path as a string. Use `loadedDirectories` for a directory a
loader imports whole, and `listEntries` for files a tool reads from a list of its own.

**If a test loads a file by a path the step cannot read, mark the file.** Put
`/* dead-code-allow: unreachable-file — <what loads it> */` on its first line, and name the loader in the reason. The step fails the marker once
an entry point reaches the file, so delete it then.

**If the step cannot read a declaration, it fails.** A wrangler TOML config is one such declaration, because the step reads only JSON and JSONC.
The step loads each Playwright config in a separate `bun` process with `FORGE_PLAYWRIGHT_PROBE=1` set, so a config built from forge's helpers
loads without the Playwright servers' variables. A config that still throws is reported with its error.

[`FORGE_STRUCTURE.md`][fs-11d] §11d rules on the entry points and the marker.

---

## Running and narrowing a run

```bash
bun run verify                     # the `runtime` tier, fail-fast — what an epic closes on
bun run verify --tier unit         # any other tier; the scripts above spell each one
bun run verify --list              # print the resolved selection, run nothing
bun run verify --only lint,test    # narrow the run (branded as scoped)
bun run verify --fix               # run each selected step's fixer instead
bun run verify --reuse             # answer at once if this exact tree already passed
bun run verify --affected          # run only the steps this change touches (branded as scoped)
bun run verify --json              # print only the failures, as a JSON array of { step, rule, file, line, message }
bun run verify:scheduled --report tmp/gate/ # write tmp/gate/report.json and every step's whole log, whatever the verdict
```

**`--report <dir>` is for a run that nobody watches**, such as a cron run. It writes `report.json`, with each step's status and its whole log
beside it, and a browser row's entry lists its failing tests by engine and spec. A browser row that never reached a test is `setup`, not
`failed`. `--report` takes no `--list`, `--fix`, `--reuse` or `--affected`.

**`--json` is for a caller that parses the run**, such as an agent. It withholds the step lines, so stdout is the failures alone, and a passing
run prints `[]`. It takes no `--fix` or `--list`.

`forge verify --help` lists every flag. The gate refuses an unknown `--tier`, and it refuses an unknown `--only` label with the known labels listed.
`--root` is the directory that every step runs in, and the base that a relative `--config` resolves against. Without it, and for
`createCloudflareWorkerSteps({ root })` without a `root`, the root is derived as [`BUILD_TOOLING.md`][bt-2h] §2h rules, never from
`process.cwd()`.

Output is one line per step, then one verdict line:

```text
✓ typecheck (0.9s)
✗ lint (0.8s)
    src/app/routes.ts:14:3 eslint(no-unused-vars) ...
    full log at /tmp/forge-gate-logs/3f9a1c0b2e4d/lint.log
✗ verify — failed at `lint` (step 2 of 5, 1.7s)
```

**The verdict is the summary line**, not the raw tool output beneath it. A failing step exits 1, so `prepublishOnly: "bun run verify:scheduled"`
blocks a red gate, and the line under its excerpt names the log that holds its whole output. A run filtered by `--only` or `--affected` brands
its summary as scoped, so a scoped green never reads as a green gate.

**`--only` and `--fix` are the two halves of a dev loop, and they are different verbs.** `--only lint` runs the check
([what a named row runs](#deciding-which-runtime-rows-a-change-reaches)) and writes nothing, and `--fix` writes and checks nothing and closes by
naming the run that confirms it. Script them as `lint` and `fix`, so the distinction shows where they are called.

**`createGateCommand` stays published** for the case that the binary cannot serve. It takes the bin's flags except `--config` and `--root`:

```ts
import { execute, resolveAppRoot } from "@y-core/forge/tooling/cli";
import { createGateCommand } from "@y-core/forge/tooling/gate";

import steps from "./config/steps.config";

await execute(createGateCommand({ cwd: resolveAppRoot(), tiers: steps.tiers }));
```

---

## Skipping a run this tree already passed

`--reuse` is for the second run of a tree that nobody has touched since the first run. **If the gate has a passing run of these exact bytes on
record, it prints one line and exits 0**:

```text
✓ verify — reused the passing scheduled run of tree 9d1e5c2a07b4f36e8a51c0d9b2f7e4a6c3185d20; no step ran
```

Otherwise it says why and runs the gate as if the flag were absent:

```text
○ no passing run of tree 5a27f0c8e3d19b64a7c2e8f1d05b3a96e4c7d812 on record at runtime or above; running the gate
```

**Only a green run of the whole gate records a receipt**: no `--only`, no `--affected`, and no step failed or skipped. A red run withdraws the
receipt it finds, so the newest verdict on a tree is the one that stands. `--reuse` takes none of `--only`, `--affected`, `--fix` or `--list`,
because it stands in for a whole run. A table named with `--config` keeps no receipt, so `--reuse` with it always runs the gate.

**The receipt names a hash of the working tree's bytes.** The hash covers tracked and untracked files, a file git is told to skip or to assume
unchanged included, but not ignored files, which only a row's `stamp` covers. An edit, a line-ending change, a new untracked file or a deletion
makes the next `--reuse` run the gate, and reverting the change makes the old receipt answer again.

**A receipt answers its own tier and every tier below it.** A `scheduled` pass answers `verify --reuse` and `verify --tier static --reuse`, and a
`static` pass never answers `verify --reuse`. A table that now selects a step the receipt does not name runs the gate again, and so does a row
whose stamp has changed though the tree has not.

**A `runtime` receipt also names the `HEAD` that it read your changes against, and it answers only on that commit.** What its runtime rows ran
depended on those changes, so the same tree on another commit runs the gate again. A `scheduled` receipt ran every row whole and has no such limit.

**A receipt also names the gate root and a digest of the step table that ran, and it answers only for both.** A repository holds one receipt,
so in a repository with two apps, `verify --reuse` in the second app runs the gate rather than answering from the first app's green. A table
whose steps changed though the tree did not, such as a forge upgrade that changed a row's command, runs the gate again too.

**The receipt lives in the git directory**, so your `.gitignore` does not change ([`BUILD_TOOLING.md`][bt-2f] §2f).

**Outside a git work tree there is no hash, so there is no receipt.** A passing run records nothing, and `--reuse` prints `○ not a git work tree —
no receipt to reuse; running the gate` and runs.

**The hash records a nested git repository inside the tree as a gitlink**, which holds only the commit that the nested repository's `HEAD` points
at. An uncommitted edit inside it therefore changes no hash, and a receipt recorded before the edit still answers. After you work in a nested
repository, run the gate without `--reuse`.

---

## Running only what a change touches

`--affected` runs the steps that a working-tree change can affect and skips the rest. It is for the inner loop: **the run is always branded
scoped**, even when every step ran, and it never records a receipt, so a task still closes on the unscoped gate ([`TEST_RUNNERS.md`][tr-6] §6).

The change is the working tree against `HEAD`: staged and unstaged edits, deletions, untracked files, and both halves of a rename, but not ignored
files. The gate reads the whole repository, so it also sees a change above `--root`. Outside a git work tree, the gate refuses the flag.

**A step runs when a changed path matches one of its `watches` globs**, which are relative to the directory that the gate runs in. `*` stays inside
one path segment, `**` crosses segments, and dot-directories match. `dir/**` matches everything beneath `dir` but not `dir` itself. **A step with no
`watches` runs on every change**, which is the safe reading of a step whose inputs nobody declared.

**Builders derive `watches` from their own config**, so most rows need nothing: `createJsxStep({ root: ROOT, sources: ["src"] })` watches `src` and
everything under it. A builder whose inputs no path list bounds (the type program, a test suite, a bundle built from an import graph) derives none
and runs on every change. The `watches` option overrides the derived value:

```ts
import { createContrastStep, createLintStep, type Step } from "@y-core/forge/tooling/gate";

const rows: Step[] = [
  createContrastStep(config, { watches: ["src/ui/assets/css/**", "src/ui/contracts/theme/**"] }), // replaces the derived list
  createLintStep({ sources: ["src/"], watches: null }), // drops it, so the step runs on every change
  { label: "check:bindings", tail: 30, cmd: ["bun", "run", "tools/check-bindings.ts"], watches: ["tools/**", "wrangler.jsonc"] },
];
```

The gate refuses a table that declares `watches: []` or an entry that starts with `!`. A declaration may only widen what a step runs on, and either
form would skip the step silently.

**A change to a gate-wide input runs every step.** `DEFAULT_GATE_INPUTS` names the paths that every step reads, the manifest and lockfile among
them, and anything above the gate's root. `forge verify` adds the step-table module itself. To add paths of your own, list them as the table's
`inputs`, or as `gateInputs` if you embed the gate through `createGateCommand`. The gate appends them to the default, and they never remove from it:

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, defineStepsConfig } from "@y-core/forge/tooling/gate";

export const stepsConfig = defineStepsConfig({ inputs: ["tools/gate/**"], tiers: createCloudflareWorkerSteps() });
```

**An input widens the run only while its change is pending, unless a row stamps it.** A dependency bump you have committed reaches no row through
the lockfile. A row whose `stamp` reads the dependency runs whole on its own, as the database rows do after a forge bump. A row without one needs
`--only`.

**When no step is touched, nothing runs and the exit is 0.** A clean tree prints `○ verify --affected — no change against HEAD; nothing ran ⚠ scoped
run (0 of N steps) — not the gate`. A change that matches no step says how many paths it saw instead. Neither line is a green gate.

The flag composes with the others. `--tier` picks the tier first, `--only` then narrows to the labels it names, and `--affected` narrows what is
left. `--fix --affected` runs the fixers of the affected steps, and `--list --affected` prints the affected selection without running it.
`--reuse` and `--report` refuse `--affected`.

---

## Requiring a tool that may be missing

A step declares `requires`: the tool's name, the predicate that answers whether the tool is present, and the remedy to print. **The tier answers the
tool's absence**: below `runtime` the gate skips the step, and from `runtime` up the run fails it. The predicate may return a promise, for a
dependency that only a request can find.

```text
✗ validate-tooling-lint-plugin-bundle — esbuild not found; run `bun add -d esbuild`
```

`hint` is **printed verbatim**, so it carries its own verb and backticks:
`` requires: { tool: "esbuild", hint: "run `bun add -d esbuild`" } ``. Probe for the **thing**, not the CLI that uses it: `hasWorkerd` answers
for the runtime, not for `bun`. A CLI probe would pass vacuously and let every spec fail at launch.

**A step that needs several tools lists them: `requires: [cargo, playwrightServer]`.** The gate probes them in order and reports the
first absent one, with that requirement's own hint, under the same tier rule. Each tool is probed once per run, whether a step names it alone or in
a list, and `--list` names every tool the step requires.

**`createBrowserStep` requires the Playwright server that `PW_TEST_CONNECT_WS_ENDPOINT` names, and never a local browser.** If the variable is
unset, the step fails instead of letting Playwright launch a local browser. Otherwise the step asks the server whether the installed
`@playwright/test` may connect, and a failure prints a hint that names its cause:

```text
✗ test:browser — Playwright server not found; `PW_TEST_CONNECT_WS_ENDPOINT` is unset; set it to the Playwright container's ws:// URL
✗ test:browser — Playwright server at ws://playwright:3000/ not found; nothing answered at ws://playwright:3000/ (connect ECONNREFUSED 172.18.0.12:3000); check the Playwright sidecar is running and that NO_PROXY includes `playwright`
✗ test:browser — Playwright server at ws://playwright:3000/ not found; the server runs Playwright 1.64 and `@playwright/test` is 1.60.0; pin `@playwright/test` to 1.64
✗ test:browser — Playwright server at ws://playwright:3000/ not found; `@playwright/test` cannot be resolved (Cannot find package '@playwright/test'); add it as a devDependency at the server's Playwright version
```

**`createBrowserStep` and `createWorkerdStep` spawn the installed `playwright test` from `binDir`, under node.** They never use `bunx`, which may
install from the registry, and never bun, where a sandboxed browser cannot reach the `webServer` and `createTestHarness` answers no request. Declare
both projects in your `playwright.config.ts`, and make your `test:browser` and `test:workerd` scripts run the same commands, so the two cannot
diverge.

---

## Running Firefox and WebKit

Firefox and WebKit are one row, `test:browser:cross-engine`, which you merge into your `scheduled` tier. The tag's run and the daily cron run take
the row, and no lower tier does:

```ts
import { createCloudflareWorkerSteps, createCrossEngineStep, mergeTiers } from "@y-core/forge/tooling/gate";

mergeTiers(createCloudflareWorkerSteps({ browser: true }), { scheduled: [createCrossEngineStep()] })
```

`createCrossEngineStep()` spawns `playwright test --project=firefox --project=webkit`. Under `--report`, it lists each failing spec with its engine,
like `test:browser`.

**The row requires the compat Playwright server, and at `scheduled` an absent requirement fails the run.** After you add the row, every
`verify:scheduled`, including the run before a tag, needs `playwright-compat` up. Start it with `devctl infra up playwright-compat`, and set
`PLAYWRIGHT_COMPAT_WS_ENDPOINT` to its URL (`ws://playwright-compat:3000/` in the devctl environment).

The compat server starts only on request. Playwright reads only `PW_TEST_CONNECT_WS_ENDPOINT`, and a project's `connectOptions` replaces that
connection whole. Your config therefore carries `exposeNetwork` and `headers` itself, and it declares the two projects only when the variable is
set:

```ts
// playwright.config.ts
const endpoint = process.env.PLAYWRIGHT_COMPAT_WS_ENDPOINT;
const exposeNetwork = process.env.PW_TEST_CONNECT_EXPOSE_NETWORK;
const headers = process.env.PW_TEST_CONNECT_HEADERS;
const compat = endpoint
  ? {
      wsEndpoint: endpoint,
      ...(exposeNetwork ? { exposeNetwork } : {}),
      ...(headers ? { headers: JSON.parse(headers) } : {}),
    }
  : undefined;

export default defineConfig({
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    ...(compat
      ? [
          { name: "firefox", use: { ...devices["Desktop Firefox"], connectOptions: compat } },
          { name: "webkit", use: { ...devices["Desktop Safari"], connectOptions: compat } },
        ]
      : []),
  ],
});
```

Every spec runs on both engines: an application's cross-engine run is the whole browser set on each engine, never a subset
([`TESTING.md`][t-apps-6e] §6e).

---

## Running a Playwright project of your own

A suite that is not an engine run, such as an integration suite across two Workers, is a Playwright project of its own. Declare the project in
your `playwright.config.ts`, and name it to the preset:

```ts
import { createCloudflareWorkerSteps } from "@y-core/forge/tooling/gate";

createCloudflareWorkerSteps({ browser: true, integration: true })
```

`integration: true` adds the row `test:integration`, which spawns `playwright test --project=integration`. **The row closes `scheduled`, after
`test:workerd`, and no lower tier runs it**, so only `verify:scheduled` runs your suite. To run another project, pass
`integration: { project: "e2e" }`; the label is `test:<project>` unless you pass `label`. The option also adds `playwright.config.ts` to the files
`validate-declared-imports` reads, as `browser: true` does.

**A suite that needs more than the Playwright server declares it with `requires`**, a requirement or a list of them, which the row probes
after the server:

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

An absent dependency fails the row on `scheduled` and names its `tool` and `hint`, where the suite alone would skip every spec and exit 0.
**Give each requirement a distinct `tool`**: the gate probes a `tool` once per run and reuses that answer for every requirement of that name.

**Outside the preset, build the row with `createPlaywrightProjectStep({ project })`** and merge it into the tier you choose:

```ts
import { createCloudflareWorkerSteps, createPlaywrightProjectStep, mergeTiers } from "@y-core/forge/tooling/gate";

mergeTiers(createCloudflareWorkerSteps(), { scheduled: [createPlaywrightProjectStep({ project: "integration" })] })
```

**The row requires the Playwright server, as `test:browser` does**, and spawns the installed `playwright test` the same way
([Requiring a tool that may be missing](#requiring-a-tool-that-may-be-missing)). Pass the builder `requires` to replace that requirement, or
`null` to drop it; the preset's `integration.requires` adds to it instead.

**A project with its own builder is refused**: `chromium`, `firefox`, `webkit` and `workerd`, in any letter case, since Playwright matches
project names case-insensitively. So is a name that is not a letter followed by letters, digits or hyphens. The builder throws
when the table is built, so `verify` stops before any row runs.

---

## Writing your own check

A check takes a config and returns findings instead of printing and exiting, so the same function serves a gate row, a script and a test.

```ts
import { createCheckResult, type CheckResult, createEmptyScanResult, createFailure, createWarning, reportCheck } from "@y-core/forge/tooling/gate";

export function checkBindings(config: { root: string; sources: readonly string[] }): CheckResult {
  const files = collect(config);
  if (files.length === 0) return createEmptyScanResult(`${config.sources.join(", ")} matched no file`, "bindings");
  const findings = files.flatMap((file) => (isStale(file) ? [createFailure(`stale binding`, { file })] : [createWarning(`unverified`, { file })]));
  return createCheckResult(findings, `checked ${files.length} files`);
}

process.exit(reportCheck(checkBindings({ root, sources: ["src"] })));
```

`ok` is **derived** from the findings and never passed. `createCheckStep(label, run, options)` wraps the function as a table row. The gate hands
`run` the run's tier, so one row can vary its strictness by tier.

A check runs in-process. The runner prints its findings directly, so nothing is truncated to `tail` lines and warnings survive a passing step. A
check that throws fails its own step instead of unwinding the run. Its fixer also runs in-process, and nothing is probed before it.

A published function's prefix names the layer it belongs to. [`BUILD_TOOLING.md`][bt-2i] §2i owns the vocabulary and its purity rules.

---

## Testing your own step table

`resolveTiers` and `selectStepRuns` are pure: no disk, no spawning, no clock and no probe. A test can therefore assert the whole selection surface
without running a step.

```ts
import { type GateTier, resolveTiers, selectStepRuns } from "@y-core/forge/tooling/gate";
import steps from "./steps.config";

const resolved = resolveTiers(steps.tiers);
if (!resolved.ok) throw new Error(resolved.error);

const labels = (tier: GateTier) => {
  const selection = selectStepRuns(resolved.data, { tier });
  return selection.ok ? selection.data.steps.map((s) => s.label) : [];
};
expect(labels("static").slice(0, 3)).toEqual(["types:cf-runtime", "validate-generated-types", "types:assets"]);

// A tier that leads with createTierRef("static") runs every static row first, in the static tier's order.
expect(labels("unit").slice(0, labels("static").length)).toEqual(labels("static"));

// `changed` is what `--affected` passes: assert which rows a given edit reaches.
const touched = selectStepRuns(resolved.data, { tier: "unit", changed: ["src/ui/x.tsx"] });
if (touched.ok) expect(touched.data.steps.map((s) => s.label)).not.toContain("validate-exposure");
```

**A tier that the table does not declare resolves to the nearest declared tier below it**, with `from` naming that tier, so a table needs no
`runtime` key that only says `createTierRef("unit")`. Both functions answer `{ ok: false, error }` instead of throwing, so a test can assert the
refusal of a malformed table. A selection given `changed` may come back `ok` with no steps, which is what a change that touches nothing selects.

**A program compiled under `"types": []`, such as a Worker app's tests, takes the step, tier and result types from
`@y-core/forge/tooling/gate/types`.** The barrel pulls in Node-only modules, so a type imported from the barrel fails that program's typecheck.
The one check config type that subpath carries is `ImportBoundaryCheckOptions`; every other one is on the barrel only.

```ts
import type { CheckResult, ImportBoundaryCheckOptions } from "@y-core/forge/tooling/gate/types";

type CheckImportBoundary = (config: ImportBoundaryCheckOptions) => CheckResult;
```

---

## Reading and promoting a changelog

These are pure string transforms: no filesystem, no clock and no git.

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
if (result.ok) console.log(result.data);
```

[`BUILD_TOOLING.md`][bt-2d] §2d owns the heading grammar that a parse holds a changelog to, what makes `unreleased.empty` true, and the round-trip
guarantee. The compare link is omitted when `compareUrlBase` is absent or no earlier released version exists.

**`createChangelogCoverageStep` holds `[Unreleased]` to the public surface a change touches.** It compares the `exports` keys and each barrel's
names at `HEAD` with the working tree's, and fails each subpath or name added or removed that the `[Unreleased]` body does not name. It reads
`HEAD` through git, so the root has to sit in a work tree; a tree whose surface matches `HEAD` passes as a no-op.

```ts
import { createChangelogCoverageStep, createDocSymbolsStep } from "@y-core/forge/tooling/gate";

const coverage = createChangelogCoverageStep({ root, packageName: "@acme/kit" });
const symbols = createDocSymbolsStep({
  root,
  exports,
  docs: ["docs", "src/README.md"],
  sources: ["src"], // a declaration here resolves a citation of an internal function
  changelog: "CHANGELOG.md",
  releaseTagPrefix: "v", // a name the newest release tag exported resolves a changelog citation of its removal
  documentedNonExports: new Map([["createTestHarness", "wrangler's API"]]),
});
```

**`createDocSymbolsStep` fails a cited symbol that does not exist.** A bare camelCase identifier in an inline code span that opens with a verb of
`DOC_SYMBOL_VERBS` reads as a callable, and it has to resolve to a barrel export, a fence of the same document, a source declaration or an entry
of `documentedNonExports`. `reportOnly: true` reports each hit as a warning, for a triage before the row fails.

For versions on their own, parse with `parseSemVer`; the other semver functions work over what it returns.

```ts
import { incrementSemVer, formatSemVer, parseSemVer } from "@y-core/forge/tooling/gate";

formatSemVer(incrementSemVer(parseSemVer("v1.2.3")!, "minor")); // "1.3.0"
```

---

## Gotchas

**Tools that both claim markdown undo each other.** A project that runs `validate-markdown` therefore puts `**/*.md` in the `ignorePatterns` of
`.oxfmtrc.json` ([`BUILD_TOOLING.md`][bt-2g] §2g).

**A types-only assets artifact passes a `static` run alone.** `gen types` maps every logical name to itself, and those files deliberately do not
exist, which lets `bun check` run on a clean checkout. `validate-asset-manifest` therefore lets the artifact through on `static` and fails it on
every higher tier, because a pass on an artifact that nobody built is the 404 that the check exists to prevent.

**Rebuild the service worker before a test reads `sw.js`.** `forge assets build` records the files that the
worker's bundle read in `sw.inputs.json`, beside the emitted module. Once one of those files has changed since that build, the row fails on every
tier, so run your `build:assets` before a test reads the built `sw.js`. With no build recorded, the row passes on `static` only, like the manifest
row.

**A `playwright.config.ts` reaches forge only through a `forge.node` subpath, never through a barrel** ([`TEST_RUNNERS.md`][tr-7f] §7f). Your
own package's Node-reached subpaths follow the same rule, and `createNodeExportsStep` holds them to it ([`BUILD_TOOLING.md`][bt-2n] §2n).

**A value that your table imports from outside `config/` is an input that no builder can see.** `--affected` reads a builder's `watches` from its
config paths. An allowlist or rule table imported from `src/…` is therefore invisible to it, and an edit there skips the step. State `watches` on
that row yourself, or add the module's path to the table's `inputs`.

**`--affected` drops a row whose `watches` miss the change before it asks the row's `widen`.** A database row can therefore skip a change to its
`forge` entry's imports. That run is scoped and never the gate, so the gate that an epic closes on still runs the row.

---

## See also

- [`@y-core/forge/tooling/release`][release-readme] — the release workflow built on this namespace's changelog and semver primitives.
- [`@y-core/forge/tooling/lint`][lint-readme] — the oxlint plugin and the rule catalogs `validate-design` and `validate-modern-css` read.
- [`@y-core/forge/tooling/cli`][cli-readme] — the command framework and `resolveAppRoot`.
- [`BUILD_TOOLING.md`][bt-2] §2 — the rulings behind the published gate, its presets and its checks.
- [`TEST_RUNNERS.md`][tr-6] §6 — the gate's tiers and its flags as forge itself runs them.
- [`TESTING.md`][t-6a] §6a, [§6e][t-6e] — the general law the tiers and the dependency skip implement.

[bt-2]: ../../../docs/BUILD_TOOLING.md#2-toolinggate-and-toolingrelease--project-tooling
[bt-2d]: ../../../docs/BUILD_TOOLING.md#2d-changelog-promotion--the-unreleased-contract
[bt-2f]: ../../../docs/BUILD_TOOLING.md#2f-creategatecommand--the-published-verification-gate
[bt-2g]: ../../../docs/BUILD_TOOLING.md#2g-createcloudflareworkersteps--the-fleet-preset
[bt-2h]: ../../../docs/BUILD_TOOLING.md#2h-roots-are-stated-or-derived-never-discovered
[bt-2i]: ../../../docs/BUILD_TOOLING.md#2i-checks-are-functions-not-scripts
[bt-2n]: ../../../docs/BUILD_TOOLING.md#2n-a-node-reached-export-is-declared-under-forgenode
[cb-1]: ../../../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cb-6]: ../../../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cf-secrets]: ../cf/README.md#keeping-secretsrequired-in-step-with-the-declaration
[cli-readme]: ../cli/README.md
[config-secrets]: ../../config/README.md#declaring-your-secrets
[ct-2]: ../../../docs/CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[fc-1d]: ../../../warden/canon/apps/FORGE_CONSUMPTION.md#1d-the-gate-steps-are-a-capability-too
[fc-2b]: ../../../warden/canon/apps/FORGE_CONSUMPTION.md#2b-never-reach-into-node_modules
[fs-11a]: ../../../docs/FORGE_STRUCTURE.md#11a-an-unused-export-fails-the-gate
[fs-11c]: ../../../docs/FORGE_STRUCTURE.md#11c-a-barrel-re-exports-only-its-own-files
[fs-11d]: ../../../docs/FORGE_STRUCTURE.md#11d-a-file-no-entry-point-reaches-fails
[lint-readme]: ../lint/README.md
[n-5i]: ../../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[relax-readme]: ../../relax/README.md
[release-readme]: ../release/README.md
[t-6a]: ../../../warden/canon/libs/TESTING.md#6a-one-command-nested-tiers
[t-6c]: ../../../warden/canon/libs/TESTING.md#6c-the-lines-between-the-tiers
[t-6e]: ../../../warden/canon/libs/TESTING.md#6e-what-the-runner-promises
[t-apps-6a]: ../../../warden/canon/apps/TESTING.md#6a-one-command-nested-tiers
[t-apps-6e]: ../../../warden/canon/apps/TESTING.md#6e-one-tier-per-moment
[tr-6]: ../../../docs/TEST_RUNNERS.md#6-the-verification-gate
[tr-7f]: ../../../docs/TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
