---
title: Application Configuration Baseline
description: "The tsconfig flags, lint base and overrides, gate wiring, script set, tool pins and config-module shape every Worker application in this fleet shares, and the rule for what may vary."
defers:
  - warden/canon/apps/TESTING.md
  - warden/canon/apps/FORGE_CONSUMPTION.md
---

# Application configuration baseline

**Extend the base; local entries are additions only.** Forge exports one base per tool config, and the preset's `validate-config-files` row holds
`tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json` to it. The `@y-core/forge/tooling/gate` README ("Starting from a preset") shows the
wiring; this document holds the rulings behind it.

## 1. The tsconfig base

<!-- rule:config-baseline-tsconfig-extends-base --> The base's strictness flags are one set, not a menu: each removes a class of defect the type
checker would otherwise hand to review. The node and build-time programs extend `./tsconfig.json`, so a second option set never drifts from the
first. `extends` names a `node_modules` path because Bun's runtime transpiler ignores a package `extends`.

**`paths` maps `@assets` to `./.forge/assets.ts` locally**, because `paths` resolves against the file that declares it.

<!-- rule:config-baseline-tsconfig-no-exclude --> Three programs split the tree by directory, so an `exclude` would only drift from its `include`:
`tsconfig.json` covers `src/`, `tsconfig.node.json` covers `tests/`, and `tsconfig.config.json` covers `config/`, `scripts/` and
`playwright.config.ts`. A suite that calls node, such as a Playwright spec, therefore lives under `tests/`. The `@y-core/forge/testing/node` shim
declares `node:*` for its whole program, so a Worker file compiled beside it would typecheck a `node:os` import.

<!-- rule:config-baseline-build-time-program --> Bun and Playwright load the build-time trees without type-checking them, so without this program a
forge signature they call can change unseen.

`allowImportingTsExtensions` is forge's own need, not baseline.

## 2. The lint base and its overrides

### 2a. The shared lint base

<!-- rule:config-baseline-oxlint-extends-base --> A local value of a base key replaces the base's rather than adding to it, so a change to a base
rule is a fleet change, made in forge.

<!-- rule:config-baseline-oxlint-ignore-patterns --> `bun lint` does not inherit `ignorePatterns` through `extends`, so it is the
one list each repository states; a vendored tree of its own joins it.

The base's `off` entries for type-aware rules are as load-bearing as its `error` entries: a noisy row is a row someone turns off.

<!-- rule:config-baseline-oxlint-override-reasoned --> A local override is appended after the base's, and an unexplained one cannot be told from a
rule someone could not make pass. A legitimate override is narrow, such as one view directory that owns a live region. A block scoped to `src/**`
disagrees with the base and belongs in the base or nowhere.

<!-- rule:config-baseline-lint-directive-names-rule --> A rule-less `eslint-disable-line` or file-wide `eslint-disable`, and the `oxlint-` form
of either, covers the lint rule's own report on that directive. The lint base cannot report it, so `warden check` holds it instead.

<!-- rule:config-baseline-oxfmt-copy --> `bun fmt` ignores `extends`, so `.oxfmtrc.json` is the one tool config copied from
`@y-core/forge/tooling/oxfmt.base.json`; local ignores, such as `**/*.md` under the `markdown` opt-in, are additions.

## 3. Wiring the gate from the preset

**`createCloudflareWorkerSteps()` is the table**, and `createWardenAppSteps()` is merged onto it with `mergeTiers` rather than written out, so no
row's tier can drift. Each opt-in states a fact about the application, such as having a D1 binding or `ui/*`, never a preference about the gate's
shape. Ordering is never a reason to decline one, because each tier above `static` runs after the tier below.

<!-- rule:config-baseline-no-local-type-aware-lint --> The preset already emits `lint:types` in `static`, and the gate refuses a label one tier
holds twice.

## 4. The script set

**Every application repository has these scripts**, so a command learned in one works in the next
([`TESTING.md` §6a](./TESTING.md#6a-one-command-nested-tiers) defines the tiers):

| Script | Runs |
| --- | --- |
| `verify` | `forge verify`, for its flags, such as `--only <step>` |
| `verify:edit` | `forge verify --tier static` |
| `verify:review` | `forge verify --tier unit` |
| `verify:commit` | `forge verify --tier runtime` |
| `verify:push` | `forge verify --tier scheduled` |
| `fix` | `forge verify --fix`, which writes and reports nothing |
| `lint` | `forge verify --only lint`, which reports and writes nothing |
| `test` | `bun test` |
| `test:browser` | `playwright test --project=chromium` |
| `dev` | The asset build, then `forge cf dev` |
| `dev:forge` | `test -d /src/forge \|\| { echo "dev:forge: /src/forge is not available — nothing synced" >&2; exit 0; }; bun run /src/forge/src/tooling/dev/sync.ts`; `bun i` restores the pin |
| `build:assets` | `forge assets build all` |
| `types:assets` | `forge verify --only types:assets` |

**Conditional sets follow a fact about the repository:** `db:*` with a D1 binding, `release` where it publishes, and `cf:*` only where it deploys
to a remote account. `cf:status` is the dry run and `cf:sync` the `--commit`, so the safe command is never named after the dangerous one. Where
every resource id is a local placeholder, a provisioning verb would create real resources, so the missing `cf:*` set is a control.

## 5. One fleet version per tool

<!-- rule:config-baseline-fleet-toolchain-pin --> A bump lands first in forge, home of the gate, lint plugin and design corpus, then reaches every
application in one sweep.

<!-- rule:config-baseline-toolchain-exact-pin --> Bun is also the type checker, formatter and linter, and each Playwright release ships
new browsers. A range would make a green gate depend on when
`bun install` last ran. `engines.bun` names the pinned Bun as its floor.

<!-- rule:config-baseline-caret-outside-toolchain --> Outside the toolchain the range is the point.

<!-- rule:config-baseline-minimum-release-age --> A hijacked publish is usually pulled within hours, so an update waits out the window. A pin
nothing uses is deleted.

## 6. Config modules under `config/`

**A module a tool loads by convention is `config/<concern>.config.ts`**; a module holding only data those import keeps a plain `.ts` name. A
third-party tool's config keeps the name and place its tool reads, such as `wrangler.jsonc`.

<!-- rule:config-baseline-config-module-named-define --> Deriving the export's name from its `define*` call means the gate needs no table of names.

<!-- rule:config-baseline-config-module-declares-only --> Every tool that loads the module runs its top level, so anything beyond declarations runs
uninvited.

<!-- rule:config-baseline-config-dir-scope --> `config/` is where a developer tweaks the tools: a test there only restates a config, and a script
belongs beside what it serves.

`checkConfigFiles` and `checkConfigBaseline` own, in their TSDoc, what the preset's `validate-config-files` row fails.
