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

**One file.** `config/steps.config.ts` default-exports `defineStepsConfig({ tiers })` and nothing else. It is a config module, so the preset's
`validate-config-files` row fails a named export or a top-level statement that runs ([`CONFIG_BASELINE.md`][cb-6] §6). Each tier is a key that lists
its rows in the order they run. A preset is a whole table, so the usual file is the preset plus your own rows. A check that forge ships no step for
is an ordinary `cmd` row, as `check:bindings` is below.

```ts
// config/steps.config.ts
import { createCloudflareWorkerSteps, defineStepsConfig, mergeTiers } from "@y-core/forge/tooling/gate";

export default defineStepsConfig({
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
So is a `--config` that names a file that does not exist, and so is a module whose default is not a `defineStepsConfig` table, so a typo never reads
as green.

---

## Picking the tier for the moment

Each script is a tier. In a table built from a preset, each tier runs everything that the tier above it in this table runs:

| When you are | Run | What it adds |
| --- | --- | --- |
| Writing, between checkpoints | `bun run verify:static` | Every row that judges the source rather than running it |
| Closing a task, before review | `bun run verify:unit` | Every row that runs the code and needs nothing installed beyond your dependencies |
| Closing an epic | `bun run verify` | The runtime rows — the database rows — over your pending changes. No Playwright spec |
| Tagging a release, and the daily cron run | `bun run verify:scheduled` | Every runtime row whole, the browser set on Chromium (and on Firefox and WebKit where you added `createCrossEngineStep()`), the workerd set, and the rows that judge a finished change: the deployed bundle |

[`TESTING.md`][t-apps-6a] §6a's lines decide which tier a row belongs to. **A heavy row runs at `scheduled`**, by the rule in the library
canon's [`TESTING.md`][t-6c] §6c, and every Playwright row is a heavy row: the browser set on each engine, and the workerd set. The cron run's
`verify:scheduled`, or the run before a tag, therefore catches a broken page or a request that workerd mishandles, not the run at an epic's close.
To confirm a UI change in a browser before then, run the one spec that covers it, `bun run test:browser -- <spec>`, never the whole set. `forge
verify --list` prints the rows that a tier resolves to.

**At `runtime`, a runtime row runs only as much as your pending changes need**, as the next section explains. At `scheduled`, every row runs whole.

---

## Deciding which runtime rows a change reaches

**By default, an application declares nothing for this.** At `runtime`, the database rows run on every change, and no Playwright row is at
`runtime`. The pending changes are the working tree against `HEAD`, read as `--affected` reads them (below). **A run that leaves a row untouched is
still the gate**, not a scoped run, and it records a receipt.

**A row that `--only` names runs whole**, whatever the pending changes reach, so `--only db:lint` checks a row that the run would leave untouched.
That run is scoped, and it records no receipt.

**A row with a `stamp` also runs whole when its stamp has changed.** `stamp(cwd)` names an input outside the work tree, such as an installed
package's version. A green run of the whole gate records each row's stamp in the receipt, and carries forward the stamp on record for each row it
did not stamp, whatever tree that stamp came from, so a `--tier static` pass keeps the runtime rows' stamps. A red or skipped run of the whole gate
records no stamp of its own and keeps the ones on record, so each stamp is the one under which the row last passed. A later run runs the row
whole if it finds a different stamp, no stamp on record, or a stamp that throws. A row whose stamp returns `undefined` is left to its `watches`.
`createDbSteps` stamps its rows with the installed `@y-core/forge` version, so the first run after an upgrade checks the database again.
`createDeployUnarmedStep` and `createStraySecretFilesStep` stamp theirs with the ignored `.env*`, `.dev.vars*` and `.secrets.local.json` files
they read, by name and key, and with `WRANGLER_BUILD_CONDITIONS`. `createDeployUnarmedStep` also stamps its own verdict, because the armed
marker and banner it looks for sit in ignored build output. A table named with `--config` keeps no receipt, so its stamps are never read.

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
`createContrastStep`), and its TSDoc line in `src/tooling/gate/builders.ts` says what it proves. `forge verify --list` prints the label that each
row answers `--only` to. `createBundleStep` takes its label from you, for a committed bundle that a node process loads.

Tool rows such as `createTypecheckStep` and `createTestStep` carry no check and only spawn. `createTestStep` takes a `label` of your own for one set
of a split suite. `timeoutMs` sets the default timeout for every test the row runs, in place of Bun's 5 s; a test that passes its own timeout keeps
it. Forge's `unit` row sets 30 s because its parallel workers, and a second gate beside them, slow the tests that run git or another
process.
`createTypecheckStep` spawns `bun check` and `createFormatStep` spawns `bun fmt`. A table that holds either, as `createCloudflareWorkerSteps` and
`createLibrarySteps` both do, therefore needs the Bun that forge's `engines.bun` names, and no `typescript` or `oxfmt` install.

`createBrowserStep`, `createWorkerdStep` and `createDbSteps` spawn something that a machine may not have. `createDbSteps` lints against the local
database's history to pick the pending files, and no row gates on its status. A fresh checkout has no history, so every file is pending there, and
the replay is what proves that the migrations apply.

**`leavesNoTemp: true` fails a spawned step that exits with anything in the `TMPDIR` that the gate gives it**, and the failure names each entry.
`createTestStep` and `createWorkerdStep` take it. The check skips only the entries that a step's `tempCaches` globs name as kept by design.
`createWorkerdStep` declares `playwright-transform-cache-*`, which the Playwright runner writes before any test starts, so a `miniflare-*` scratch
directory is still reported.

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

export default defineStepsConfig({ tiers: { ...preset, static: [myStep, ...(preset.static ?? [])] } });
```

**Merge one complete preset, never two.** Each preset includes its own lower tiers, so two presets hold those rows twice, and the gate refuses the
table because of the duplicate label. `createWardenAppSteps` is built to merge: it declares rows and no reference.

**`createCloudflareWorkerSteps(options?)` — a Worker application.** Its rows run generation before judgment ([`BUILD_TOOLING.md`][bt-2g] §2g).

Most rows are opt-in, and each option is a question about your repository, not a switch:

| You have | State | What it adds |
| --- | --- | --- |
| A `wrangler.jsonc` this gate should read | `workerConfig` | `--config` on `types:cf-runtime`, plus `validate-exposure` — tuned by `exposure` |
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

**The boundary rows resolve a tsconfig alias as they resolve a relative path.** `validate-namespace-graph`, `validate-ssr-boundary`,
`validate-client-boundary`, `validate-import-boundary`, `validate-vendor-boundary` and `validate-secrets-boundary` each read the root
`tsconfig.json`, through a relative or absolute `extends`. Each maps a non-relative specifier through its `paths` and `baseUrl` to every module
that exists there, and judges each one as it judges a relative import. A `tsconfig.json` that does not parse fails each of these rows, since an
alias it hides cannot be judged. None of them declares `watches`: no path list bounds the `extends` chain, so each runs on every change.

**`validate-dev-boundary` is a row that an app cannot opt out of.** It reads the forbidden specifiers from forge's installed manifest. An app
that configures nothing therefore still fails on a deployed module that imports `@y-core/forge/testing`, whose fakes lose every write. Name the
app's own dev-only code `*.dev.ts`, and put code that the shared path calls behind the app's `#app/relax` alias
([`src/relax/README.md`][relax-readme]). [`NAMESPACES.md`][n-5i] §5i owns what the row fails.

**`validate-deploy-unarmed` follows it on the `static` tier, declares no `watches`, and has no opt-out.** It runs on every gate run, because what it
judges lives in the shell and in gitignored files that no changed path names. It fails on a development setting in the shell, a root `.env*` file or
a deployment's config: the settings `forge cf deploy` refuses, listed in [Deploying][cf-deploying]. It also fails a `package.json` script or
`.github/workflows` line that runs `wrangler deploy`, `wrangler versions upload` or `wrangler preview` (none under `--dry-run`) or
`cloudflare/wrangler-action`, since Workers Builds running `forge cf deploy`, `forge cf upload` or `forge cf preview` is the one deploy path, and
a `forge cf deploy` line that carries a development setting. A workflow's finding says to drop the step, because those verbs upload only under
Workers Builds. [`BUILD_TOOLING.md`][bt-8b] §8b owns the rule.

**`validate-declared-imports` follows it on the `static` tier, and has no opt-out.** It fails an import, in `sources`, in `config/` and, under
`browser: true`, in `playwright.config.ts`, of a package that `package.json` does not declare: such a package resolves only as a dependency of
another, and can vanish in that package's next release. An `import type` counts as well, and a declared `@types/*` package satisfies one. A bare
target in `package.json`'s `imports` map counts as a value import at any depth of conditions and fallbacks, and is reported at its line in
`package.json`. The row skips Node built-ins, `bun` and `bun:*`, `cloudflare:*`, `#` imports, the app's own package name, and the aliases a
root `tsconfig*.json` lists under `paths`, gathered through a relative or absolute `extends`, with or without `.json` and in an array, but not
through a package one. [`FORGE_CONSUMPTION.md`][fc-2b] §2b owns the rule.

**`validate-dev-bundle` follows `validate-dev-boundary`, on the `scheduled` tier.** It bundles every deployment's `main` with esbuild, from the
project or from wrangler's own dependency. It fails when any of these contributes to the output: a `*.dev.ts` module, the app's or a dependency's,
or a module from a directory that a `forge.devOnly` subpath is published from. A module that tree-shaking removed does not count. The row refuses
`alias` at the top level, and `build`, `define`, `rules` or a `compatibility_flags` that carries `nodejs_compat` or `nodejs_compat_v2` in any
deployment, because it models none of them. It also fails a bundled `secrets.fixtures` module or module under `src/tooling/`, naming the
module that imports it, and a bundled line that names `.forge/secrets`.

**`validate-consumer-css-sources` fails a stylesheet entry that would render forge's markup unstyled.** When your non-test source imports a
namespace's markup, the row requires `@import "@y-core/forge/<ns>/sources.css";` verbatim in a `css[].input` of your assets config. Your source
imports a namespace's markup when a `@y-core/forge/…` subpath that it imports at value reaches, through forge's own value imports, a module under
`<ns>` that declares classes. Importing `@y-core/forge/app` therefore requires `app/sources.css` and `render/htmx/sources.css`, and
`@y-core/forge/auth/web` requires `auth/sources.css` and `render/htmx/sources.css`. `@y-core/forge/logging` requires nothing, and
`@y-core/forge/logging/viewer` requires `logging/sources.css`. Each failure names the stylesheet and the line to add, or names the assets config
when it declares no `css` entry at all. A type-only import requires nothing, and the row needs no Tailwind install.

**`validate-exposure` and `validate-compatibility` judge each deployment as wrangler builds it**, so a key stated once at the top level settles
every environment that leaves the key out.

**Each row sits in the tier that [`TESTING.md`][t-apps-6a] §6a's lines put it in.** The `test` rows are in `unit`, the database rows that need
workerd are in `runtime`, and the browser set, the workerd set and `validate-dev-bundle` are in `scheduled`. Everything else is in `static`,
including `validate-config-files`, which holds your `config/*.config.ts` modules ([`CONFIG_BASELINE.md`][cb-6] §6). That row fails a `config/` that
holds no config module, so a repository that keeps its step table elsewhere passes `configFiles: false` to either preset. Under
`createCloudflareWorkerSteps()`, the same row holds `tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json` to the bases that forge exports as
`@y-core/forge/tooling/tsconfig.app.json`, `oxlint.base.json` and `oxfmt.base.json`. The first two extend their bases by the `node_modules` path
that `TSCONFIG_BASE` and `OXLINT_BASE` spell, the formatter's config copies its base, and each adds keys without restating one. That holds inside
an oxlint `overrides` entry too: oxlint applies your entries after the base's, so one that names a base rule would change it.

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
drop them:

- **`validate-secrets-config`** fails each deployment in the wrangler config whose `secrets.required` lacks a declared name or a root's slot, or
  lists an undeclared one. It also fails a root selector that is not `"A"` or `"B"`, and a var named like a declared secret. `forge cf sync
  --commit` fixes all but the last ([`src/tooling/cf/README.md`][cf-secrets]). With no declaration module, it passes only when no deployment
  lists `secrets.required`, and fails each one that does.
- **`validate-stray-secret-files`** fails a `.dev.vars`, a `.dev.vars.<env>` or a `.secrets.local.json` beside the wrangler config, and each
  `.env*` line that names a declared secret or a var, each name matched in any letter case. A finding names the file and the key, never the
  value. It says to delete a root's slot line, which `forge cf dev` generates, and a var's line, which `vars` supplies, and to move a provided
  secret's value to `.forge/secrets/provided.json`. A `.env*` link that resolves to nothing fails too, with the fix to remove or repoint it. It
  also fails a file under `.forge/secrets` that git tracks, and `generated.json` or `provided.json` there when git does not ignore it, naming
  `git rm --cached` or the `.gitignore` line. Outside a git work tree that half passes. Inside one, a `git` that cannot answer, as with
  a corrupt index, fails it, naming git's reason. The stray files are gitignored, so the stray-file half
  fails on your machine, and on CI only for a committed file; the git half fails on CI too.
- **`validate-secrets-boundary`** fails a module under `src/`, outside `src/tooling/` and tests, that imports or `require()`s a `secrets.fixtures`
  module or a module under `src/tooling/`, directly, through a `package.json` `#imports` alias, through a `tsconfig.json` `paths` or `baseUrl`
  alias, or by the package's own name, that imports `@y-core/forge/tooling`, or that names `.forge/secrets`. It names the importing module and
  the line. A test source, a `*.fixture.ts` included, is not scanned, because it is never Worker code itself. A Worker module that reaches a
  fixture carries it into the bundle, which `validate-dev-bundle` judges at `scheduled`.

The first two declare no `watches`, so they run on every gate run: the declaration may be untracked, and the stray files are gitignored. The
rules each row enforces are [`BUILD_TOOLING.md`][bt-2g] §2g's.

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
  sealedInternal: ["src/crypto/primitives/mod.ts"],
});
```

**Where the tree already states a fact, the check derives it, and the config field is the override, not the declaration.** `browserOnly` is empty
above because a subpath under a `client` segment is browser-only by its own name. An entry is for a subpath that is browser-only under another name.
Each escape (`browserOnly`, `sideEffectOnly`, `sealedInternal`) is held to the tree it names: an entry that the convention already derives, or an
entry that names a subpath the map does not have, fails instead of sitting inert.

Every builder takes `{ requires, watches }` as its last argument. `requires` replaces the builder's dependency, and `requires: null` drops it.
`watches` replaces the paths `--affected` reads it by, and `watches: null` drops them. A check's tier is the key you list it under, so to move a
check, move its entry.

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

export default defineStepsConfig({
  tiers: mergeTiers(
    mergeTiers(createCloudflareWorkerSteps({ root: ROOT }), createWardenAppSteps({ root: ROOT, packageName: pkg.name })),
    { static: [createCommentBudgetStep({ root: ROOT, sources: ["src", "config"] })] },
  ),
});
```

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

**`--report <dir>` is for a run that nobody watches**, such as a cron run. `report.json` names the tier, the `HEAD` commit, the tree, the start
time, the duration and the verdict. Then it gives each step's status (`passed`, `failed`, `setup`, `skipped`, `untouched` or `unreached`), with the
step's duration and the log file beside it. A browser row also lists its failing tests by engine, spec, title and first error line, read from
Playwright's JSON reporter. The gate adds that reporter to the row only under `--report`, beside the `failures` reporter, so the row's log holds
only the failing tests and the summary. A browser row that never reached a test is `setup`, not `failed`, because it says nothing about the code:
`webServer` or `globalSetup` failed, or the Playwright server was absent. `--report` takes no `--list`, `--fix`, `--reuse` or `--affected`.

**`--json` is for a caller that parses the run**, such as an agent. It withholds the step lines, so stdout is the failures alone, and a passing
run prints `[]`. It takes no `--fix` or `--list`.

`forge verify --help` lists every flag. The gate refuses an unknown `--tier`, and it refuses an unknown `--only` label with the known labels listed.
`--root` is the directory that every step runs in, and the base that a relative `--config` resolves against. Without it, the root is the one
that `createGateBinCommand(root?: string)` was handed (the `forge` binary hands it none), else the app forge is installed into; with none of
them, the command throws ([`BUILD_TOOLING.md`][bt-2h] §2h). `createCloudflareWorkerSteps({ root })` resolves its own root the same way:
the stated `root`, else the install path, else a throw. Neither defaults to `process.cwd()`.

Output is one line per step, then one verdict line:

```text
✓ typecheck (0.9s)
✗ lint (0.8s)
    src/app/routes.ts:14:3 eslint(no-unused-vars) ...
    full log at /tmp/forge-gate-logs/3f9a1c0b2e4d/lint.log
✗ verify — failed at `lint` (step 2 of 5, 1.7s)
```

**The verdict is the summary line**, not the raw tool output beneath it. A failing step exits 1, so `prepublishOnly: "bun run verify:scheduled"`
blocks a red gate. The gate writes a failing step's untruncated output to one log per working directory and step — each worktree its own —
which the step's next failure overwrites, and prints the log's path under the excerpt. A signal outside the `tail` window is therefore still
recoverable. The log and its directories are owner-only. A directory another user owns, or a symlink at the log's path, is never written
through, and the run then prints no path. A run filtered by `--only` or `--affected` brands its summary as scoped, so a scoped green never
reads as a green gate.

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

**Only a green run of the whole gate records a receipt.** That run is unscoped (no `--only` and no `--affected`), passes at least one step, and
fails and skips none. `--fix` and `--list` never record a receipt, and `--reuse` refuses to combine with any of these flags, because it stands in
for a whole gate run. A red or skipped unscoped run withdraws the receipt it finds, so the newest verdict on a tree is the one that stands, and
keeps its stamps ([Deciding which runtime rows a change reaches](#deciding-which-runtime-rows-a-change-reaches)). A scoped run leaves the receipt
alone. A run of a table other than `config/steps.config.ts`, named with `--config`, neither records nor deletes a receipt, and under `--reuse`
it never answers from one: it prints `○ this step table keeps no receipt — no receipt to reuse; running the gate` and runs.

**The receipt names a hash of the working tree.** The hash covers tracked and untracked files but not ignored files, which only a row's `stamp`
covers. An edit, a new untracked file or a deletion makes the next `--reuse` run the gate, and reverting the change makes the old receipt answer
again. If something writes into the tree while the gate runs, the run records nothing and prints `○ the tree changed during the run — no receipt
written`.

**A receipt answers its own tier and every tier below it.** A `scheduled` pass answers `verify --reuse` and `verify --tier static --reuse`, and a
`static` pass never answers `verify --reuse`. A later lower-tier pass on the same tree keeps the higher-tier receipt, unchanged, when each stamp
it records matches the higher-tier receipt's stamp for that row, and replaces it otherwise. A row that only the higher-tier pass stamped does not
count as a difference. The receipt also lists the steps it ran, so a table that now selects a step the receipt does not name runs the gate again.
The receipt also records each stamped row's stamp, so `--reuse` runs the gate when a stamp has changed even though the tree has not. Which stamps
a receipt keeps is set out under [Deciding which runtime rows a change reaches](#deciding-which-runtime-rows-a-change-reaches).

**A `runtime` receipt also names the `HEAD` that it read your changes against, and it answers only on that commit.** What its runtime rows ran
depended on those changes, so the same tree on another commit runs the gate again. A `scheduled` receipt ran every row whole and has no such limit.

**The receipt lives in the git directory**, at `git rev-parse --git-path forge-verify-receipt.json`, which is `.git/forge-verify-receipt.json`, and
a linked worktree gets its own receipt. Your `.gitignore` does not change. [`BUILD_TOOLING.md`][bt-2f] §2f says why the receipt lives there.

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

export default defineStepsConfig({ inputs: ["tools/gate/**"], tiers: createCloudflareWorkerSteps() });
```

**An input widens the run only while its change is pending, unless a row stamps it.** A dependency bump you have committed reaches no row through
the lockfile. A row whose `stamp` reads the dependency runs whole on its own, as the database rows do after a forge bump. A row without one needs
`--only`.

**When no step is touched, nothing runs and the exit is 0.** A clean tree prints `○ verify --affected — no change against HEAD; nothing ran ⚠ scoped
run (0 of N steps) — not the gate`. A change that matches no step says how many paths it saw instead. Neither line is a green gate.

The flag composes with the others. `--tier` picks the tier first, `--only` then narrows to the labels it names, and `--affected` narrows what is
left. `--fix --affected` runs the fixers of the affected steps, and `--list --affected` prints the affected selection without running it. Only
`--reuse` refuses `--affected`.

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

## Writing your own check

A check takes a config and returns findings instead of printing and exiting, so the same function serves a gate row, a script and a test.

```ts
import { checkResult, type CheckResult, createEmptyScanResult, createFailure, createWarning, reportCheck } from "@y-core/forge/tooling/gate";

export function checkBindings(config: { root: string; sources: readonly string[] }): CheckResult {
  const files = collect(config);
  if (files.length === 0) return createEmptyScanResult(`${config.sources.join(", ")} matched no file`, "bindings");
  const findings = files.flatMap((file) => (isStale(file) ? [createFailure(`stale binding`, { file })] : [createWarning(`unverified`, { file })]));
  return checkResult(findings, `checked ${files.length} files`);
}

process.exit(reportCheck(checkBindings({ root, sources: ["src"] })));
```

`ok` is **derived** from the findings and never passed: a `fail` finding fails the check, and a `warn` finding is reported and does not.
`createCheckStep(label, run, options)` wraps the function as a table row. The gate hands `run` the run's tier, so one row can vary its strictness by
tier.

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
  return selection.ok ? selection.steps.map((s) => s.label) : [];
};
expect(labels("static").slice(0, 3)).toEqual(["types:cf-runtime", "validate-generated-types", "validate-env-schema"]);

// A tier that leads with createTierRef("static") runs every static row first, in the static tier's order.
expect(labels("unit").slice(0, labels("static").length)).toEqual(labels("static"));

// `changed` is what `--affected` passes: assert which rows a given edit reaches.
const touched = selectStepRuns(resolved.data, { tier: "unit", changed: ["src/ui/x.tsx"] });
if (touched.ok) expect(touched.steps.map((s) => s.label)).not.toContain("validate-exposure");
```

**A tier that the table does not declare resolves to the nearest declared tier below it**, with `from` naming that tier. A table therefore needs no
`runtime` key that only says `createTierRef("unit")`, and `verify` prints the fallback in its verdict as `(as unit)`. Both functions answer
`{ ok: false, error }` instead of throwing. `resolveTiers` refuses the whole table, whichever tier you then ask for, when it holds any of these: a
`createTierRef()` that names a tier which neither the table nor any tier below it declares, a `createTierRef()` that names a tier not below the tier
that holds it, or a label that one resolved tier holds twice. `selectStepRuns` refuses a tier with no declared tier at or below it, `watches: []` or
a `!` entry in `watches`, a `watches` glob that matches none of the `files` you pass, an unknown `--only` label, and a selection of zero steps. **A
zero-step selection is not refused when `changed` is given**: it comes back `ok` with no steps. An empty `changed` selects nothing at all, not even
a step with no `watches`. **The `watches` rules are a property of the table**, so they are checked over every tier before the run's tier applies and
`--only` narrows.

**A program compiled under `"types": []`, such as a Worker app's tests, takes a check's config and result types from
`@y-core/forge/tooling/gate/types`.** The barrel pulls in Node-only modules, so a type imported from the barrel fails that program's typecheck.

```ts
import type { CheckResult, ImportBoundaryCheckConfig } from "@y-core/forge/tooling/gate/types";

type CheckImportBoundary = (config: ImportBoundaryCheckConfig) => CheckResult;
```

---

## Reading and promoting a changelog

These are pure string transforms: no filesystem, no clock and no git. They **return failures instead of throwing them**, so a caller can report
every malformed heading in one pass.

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
guarantee. The separator in a heading is an **em dash** (U+2014). The compare link is omitted when `compareUrlBase` is absent or no earlier released
version exists.

For versions on their own, `parseSemVer` returns `null` instead of throwing on leading zeros, negatives or malformed input, and the other semver
functions work over what it returns. A bump zeroes every lower component.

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

**An empty `--only` array is the flag's absence, not a request for nothing.** A repeatable flag that was never given resolves to an empty array, and
a reading of it as "select no steps" would refuse every unscoped run.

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
[bt-8b]: ../../../docs/BUILD_TOOLING.md#8b-an-armed-build-is-never-deployed
[cb-6]: ../../../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cf-deploying]: ../cf/README.md#deploying
[cf-secrets]: ../cf/README.md#keeping-secretsrequired-in-step-with-the-declaration
[cli-readme]: ../cli/README.md
[config-secrets]: ../../config/README.md#declaring-your-secrets
[fc-1d]: ../../../warden/canon/apps/FORGE_CONSUMPTION.md#1d-the-gate-steps-are-a-capability-too
[fc-2b]: ../../../warden/canon/apps/FORGE_CONSUMPTION.md#2b-never-reach-into-node_modules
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
