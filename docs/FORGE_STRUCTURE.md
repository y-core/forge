---
title: Forge Structure
description: "Forge's own structural rulings: the TypeScript program, build peers, CSS scanning, thin facades, no pre-1.0 shims, where types and fixtures live, exports, barrels and reachable files."
audience: internal
---

# Forge structure

> Owns how forge applies the canon's structural principles to its own source: what the TypeScript program lets source and tooling see, how the
> optional build peers are reached, where CSS source scanning stops, which facades are thin pass-throughs, why no pre-1.0 release ships a
> compatibility shim, where types, test fixtures and stylesheet comments go, when an export may stand, what a barrel may re-export, and
> when a file is reached.
>
> Reader: a contributor who changes forge's TypeScript program, its build peers, a facade, an export, a barrel or a stylesheet.
>
> Defers to: [`LIBRARY_ARCHITECTURE.md`][la] for the structural principles themselves — facade over dependencies, runtime-only, demand
> composition and the Workers runtime model; [`NAMESPACES.md`][n-4] §4 for the leaf/integration classification; [`CODE_RULES.md`][cr] for
> the coding rules; [`NAMESPACE_DESIGN.md`][nd-1a] §1 for the barrel rules; [`TEST_RUNNERS.md`][tr-6] §6 for the gate that never builds the
> library; `tsconfig.json` for the compiler configuration.

---

## 0. Quick Reference

- §3 Runtime-only library constraints: what shipping raw TS requires
- §3b TypeScript configuration constraints: what source and test files see
- §3c Peer dependencies for build tools: the build tools are optional, and a peer-only subpath may import its peer statically
- §3d CSS source scanning stops at `ui/`: automatic detection off, an opt-in namespace's `sources.css`, and what the gate checks
- §4 Facade pattern implementation: how a facade namespace is written
- §4a Re-export rules for facade namespaces: where the rules live, and which of forge's facades are thin pass-throughs
- §7 Pre-1.0 API evolution: no shim, no compatibility path, and how a breaking change ships instead
- §7a A pushed tag publishes the release: the tag workflow, its unprotected environment, and how a consumer verifies the tarball
- §8 Type declarations live in `types.ts`: one per directory, and what the exported surface owes a reader
- §8a A type is imported on its own line: why an inline `type` specifier is not the same statement
- §8b What enforces it: the plugin rules, and the stock rule beside the separation half
- §9 A test-only module is named `*.fixture.ts`: the one spelling that keeps it out of the tarball
- §9a What enforces it: the packaging gate, and the checks that read the same suffix
- §10 Stylesheets take the source comment forms: forge's `.css` is judged as its TypeScript is, and a stylesheet comment's one prose form
- §10a What enforces it: the budget step's stylesheet lexer, the banner check, and the test that keeps `.css` scanned
- §11 Exports are named and imported by name: which defaults stand, and why source imports no module whole
- §11a An unused export fails the gate: what counts as a use, what is exempt, and the opt-out marker
- §11b The unused-exports baseline only tightens: who writes it, and why a stale entry fails
- §11c A barrel re-exports only its own files: no code, which files it owns, one name and one barrel per symbol, and the unpublished barrel
- §11d A file no entry point reaches fails: the entry points and where each is declared, and the opt-out marker

---

## 3. Runtime-only library constraints

### 3b. TypeScript configuration constraints

`tsconfig.json` owns the `lib` and `types` configuration. The decision it encodes: **no `@types/*` is auto-included.** A Node or Bun global in
Worker source is refused by lint instead, and test files reach `bun:test` through a hand-written stub instead of a package.
[`TEST_RUNNERS.md`][tr-1b] §1b owns both rules and their reasons.

Which of an app's trees may import a `tooling` subpath is ruled in [`BUILD_TOOLING.md`][bt-7] §7.

### 3c. Peer dependencies for build tools

The packages the `tooling/assets` pipeline needs are optional peer dependencies, as [`LIBRARY_ARCHITECTURE.md`][la-3c] §3c sets;
`package.json`'s `peerDependenciesMeta` lists them.

<!-- rule:forge-optional-peer-dynamic --> **An optional peer is reached lazily or it is not optional**: `src/tooling/assets/peers.ts` is the asset
pipeline's one door, and a static import in a module the barrel re-exports makes the package required for every app that reads an asset config.

**A subpath that exists only to use a peer may import it statically**: an app importing `@y-core/forge/render/markdown/editor/client` has chosen
CodeMirror, so a lazy door would only defer the requirement to the first mount. The exemption is the subpath, never a module a wider barrel
re-exports; `peerSubpaths` in `config/steps.config.ts` lists them, and `validate-packaging` follows every other subpath's static imports.

**`tailwindcss` is declared as a peer, although the pipeline only shells out to it** ([`LIBRARY_ARCHITECTURE.md`][la-3c] §3c).

<!-- rule:forge-peer-file-resolved --> The subsetter's `.wasm` lives inside `harfbuzzjs`, and a literal `node_modules/harfbuzzjs/dist/…` assumes
both a flat install and a process started at the project root; `peerFile()` uses `import.meta.resolve`, so the lookup runs from forge's own module
and follows the install wherever it landed.

Declaring `tailwindcss` also makes Tailwind's default theme CSS readable to the contrast audit (`src/tooling/gate/checks/contrast.ts`), which
resolves the status hues rather than pinning a measurement of them — a consequence of the declaration, not its justification.

### 3d. CSS source scanning stops at `ui/`

See [`LIBRARY_ARCHITECTURE.md`][la-3d] §3d for why a scanner never reaches `node_modules`, why the source paths are written relative to the
stylesheet, why the scope stops at the component tier, and what an opt-in namespace owes instead. Here the scanner is Tailwind, the stylesheet is
`forge.css`, the paths are `@source` directives, and the component tier is `ui/`.

**Forge's composed stylesheet turns automatic detection off.** `tailwind.css` imports Tailwind with `source(none)`, so a consumer's build scans
only what an `@source` line names: forge's own lines, an opt-in namespace's, and the app's. Automatic detection scans every file under the build's
working directory that git does not ignore, tests and docs included, and that breadth hides gaps. A class survives because some test happens to
spell it too, and the file that renders it is never named. With detection off a missing `@source` shows up as an unstyled class rather than
staying hidden, and the gate catches it before that: `src/tooling/gate/checks/css-coverage.ts` fails each class-declaring app file that no
`@source` covers.

**A scanned file that renders nothing is excluded with `@source not`.** Tailwind emits CSS for every class a scanned file names, so a test, a
fixture, a generated table or a generated bundle under a scanned directory ships utilities no page uses. `forge.css` holds the exclusions. The
byte-budget test in `src/ui/assets/css/tailwind-sources.test.ts` compiles the default stylesheet unminified and fails above its stated budget.
A smaller addition passes it, so the exclusion list is the guard and the budget only the backstop.

**An opt-in namespace outside `ui/` ships its source declaration as `@y-core/forge/<namespace>/sources.css`.** Each `sources.css` sits at the
namespace's barrel, its `@source "./";` covers every class-declaring file beneath it, and the namespace's README carries the `@import` line an app
that mounts the surface adds to its own stylesheet.

<!-- rule:forge-css-source-coverage --> **The scope is enforced in both directions, and the coverage direction is the one that catches drift**: a
component directory left out would ship classes no consumer build generates. The other direction refuses an `@source` path in `forge.css`'s
directory that resolves outside `src/ui/`. A class-declaring file outside `ui/` fails unless the nearest `sources.css` at or above it covers it,
`package.json` exports that file at its own subpath, and the namespace's README carries its `@import` line verbatim.
`src/tooling/gate/checks/css-sources.ts` owns them all, derived from disk, so none is a list to keep in step.

---

## 4. Facade pattern implementation

### 4a. Re-export rules for facade namespaces

The re-export rules are [`LIBRARY_ARCHITECTURE.md`][la-4a] §4a's, and a thin pass-through is ruled on in [`LIBRARY_ARCHITECTURE.md`][la-4b] §4b.
`src/validation/mod.ts` reaches valibot only through `v`, beside forge's own helpers, rather than spreading the raw valibot surface across the
barrel.

These facades are deliberately **thin pass-throughs**:

- **`router`** re-exports the fetch-router and route-pattern engine verbatim; its forge-authored surface is what `src/router/filter.ts` and
  `src/router/types.ts` export.
- **`http/headers`** is a **pure re-export** of `@remix-run/headers` — the typed header classes and their `*Init` types, with no forge-authored
  logic.

---

## 7. Pre-1.0 API evolution

<!-- rule:forge-no-deprecation-shim --> **Before v1.0.0, forge ships no backward-compatible path.** A renamed export is renamed; a removed one is
removed; a changed signature changes. There is no alias left behind, no `@deprecated` re-export, and no dual code path that accepts both the old
shape and the new one.

**A published shim is unrecoverable.** Once a consumer depends on it, removing it is itself a breaking change — which is what a pre-1.0
version number exists to avoid. The shim therefore does not defer the break; it doubles it, and the second one lands after the version number has
stopped warning anybody.

**What ships instead is the signal.** Consumers pin a released tarball by version ([`FORGE_CONSUMPTION.md`][fc-4c] §4c), so nobody is upgraded
without choosing to; the changelog entry written in the same commit is what tells them what changed. The version a release carries is the
user's to choose, and a `minor:` or `major:` subject is how they ask for that bump ([`BUILD_TOOLING.md`][bt-2a] §2a).

**This expires at 1.0.0, and not before.** After that the same rule reads differently — a breaking change becomes a `major:` and the question of a
migration path is open on its own merits. Until then, the absence of shims is what keeps the surface small enough to reach 1.0 at all.

### 7a. A pushed tag publishes the release

**Pushing forge's tag to the public remote is what publishes it.** `.github/workflows/release.yml` re-runs the gate's `unit` tier, packs the tag
with `bun pm pack`, attests the tarball's build provenance, and attaches it to a GitHub Release. The gate that decides the release has already run
locally, before the tag existed ([`BUILD_TOOLING.md`][bt-2a] §2a).

**The job runs in the `release` environment, which protects nothing until it is configured.** Its protection rules, the required reviewers and
the tags allowed to deploy, live under the repository's Settings → Environments. A consumer checks the tarball with
`gh attestation verify y-core-forge-<version>.tgz --repo <owner>/<repo>` and depends on it by URL in the form [`FORGE_CONSUMPTION.md`][fc-4c] §4c
names.

---

## 8. Type declarations live in `types.ts`

<!-- rule:forge-type-import-external --> The declaration is the shape; the file beside it is one of the places the shape is used. Putting the shape
in the file that happens to use it first makes it findable only from that reference, so a reader who has the name and not the reference has nowhere
to start.

**One `types.ts` per directory, not per namespace.** `src/auth/passkey/types.ts` and `src/auth/web/types.ts` are two files, because `passkey` and
`web` are two subjects; a single `src/auth/types.ts` holding both would be a list rather than a place. A directory with no exported type needs no
`types.ts`.

**A file-local type stays where it is used.** The rule is about the exported surface — what another file can name. A helper type nothing outside the
file can reach is the file's own business, and moving it would widen the directory's internal surface for nothing. The exception is a local type a
moved declaration is written in terms of: it follows the declaration, because that is now where it is used.

<!-- rule:forge-types-file-declares-only --> The co-location check reserves the name: a `types.ts` needs no co-located test, and the same check
fails one that grows a callable export ([`TEST_RUNNERS.md`][tr-2] §2).

### 8a. A type is imported on its own line

<!-- rule:forge-type-import-separation --> The two forms side by side:

```ts nocheck
// no — what this file needs at runtime is not legible from the import block
import { parseEnv, type EnvMapping } from "./parse-env";

// yes
import { parseEnv } from "./parse-env";
import type { EnvMapping } from "./types";
```

The point is the import block read on its own: a value import is a module this file pulls into the bundle, and a type import is erased. Mixing the
two into one statement means every reader asking what a file costs at runtime has to read the specifiers rather than the statements.

### 8b. What enforces it

**Forge's own plugin carries the rules** — `forge/type-import-external` and `forge/type-import-separation`, scoped in `.oxlintrc.json`.

**A file that is itself a published subpath is its own `types.ts`**: `src/testing/snapshot.ts`, `src/testing/harness.ts`,
`src/testing/turnstile.ts` and `src/testing/webauthn.ts` are `@y-core/forge/testing/snapshot`, `@y-core/forge/testing/harness`,
`@y-core/forge/testing/turnstile` and `@y-core/forge/testing/webauthn`, off the `./testing` barrel ([`TEST_RUNNERS.md`][tr-7f] §7f), and
moving their types into `src/testing/types.ts` would put them on it. The exemption is one `overrides` entry naming the files.

**The placement half is not off the shelf**: `bun fmt` judges no structure, so `forge/type-import-external` is the lint plugin's
([`BUILD_TOOLING.md`][bt-1] §1). The separation half has a stock equivalent, `import/consistent-type-specifier-style` with `prefer-top-level`, which
the shipped base enables. Forge keeps its own rule beside it because its finding carries the register id and the reason the import block is read
alone (§8a).

---

## 9. A test-only module is named `*.fixture.ts`

**A module that exists only for tests carries `.fixture` before its extension** — `escape.fixture.ts`, `dom.fixture.ts`. The suffix is the
whole convention: a reader knows from the name that nothing a consumer imports reaches it, and the tarball excludes the class rather than the file.

<!-- rule:forge-files-array-by-class --> Its negations are suffix classes, plus `src/tooling/dev/` — the tree of commands for developing forge
itself, which a consumer has no use for. A per-file exclusion is what the convention exists to make unnecessary: the list stops growing, and nothing
has to be remembered when a fixture is added.

**A fixture is not a place to put production code.** It is reached by tests and by nothing else, so a helper the library itself needs belongs in a
module a subpath reaches — and `validate-packaging` (§9a) fails it in either direction: a module the tarball carries that only a test reaches,
and a fixture a published subpath reaches.

### 9a. What enforces it

**`validate-packaging` computes reachability and names the rename.** It walks `src/`, resolves every relative specifier — `import(…)` included —
from each target of the `exports` and `imports` maps and each `bin` script, and fails any module the tarball carries that only a test reaches. Its
remedy is the file's `*.fixture.ts` spelling, not a `files` entry, so the fix is always the same fix.

<!-- rule:forge-test-suffix-one-list --> `isTestSource` (`src/tooling/gate/checks/source-scan.ts`) holds the list of test suffixes. Each check
that exempts a test file takes the same exemption in its own terms:

- The co-location check asks no test of a `*.fixture.ts`, on the terms a `types.ts` is excused on (§8).
- The namespace graph classifies one as test source, so a fixture's imports raise no cross-namespace edge.
- The boundary checks do not scan one, so a fixture may reach `src/testing`, a build-time module, or the browser runtime that a deployable module
  may not.
- The CSS source scan skips one, so a class string written to exercise the parser is not read as a declaration for the stylesheet to cover.
- The JSX pragma check skips one, because the pragma pair exists for a file compiling under a _consumer's_ tsconfig and a fixture reaches none.

---

## 10. Stylesheets take the source comment forms

**Forge holds its own `.css` to the forms of [`CODE_RULES.md`][cr-5a] §5a.** The canon writes that comment budget for TypeScript; this is
forge's local extension of it to stylesheets.

**A stylesheet has one prose form: at most two lines carrying a form-3 why** — a browser or spec quirk a reader would otherwise "fix", in a
block comment. A stylesheet exports no symbol, so it has no TSDoc form, and a header at the top of the file is held to the same two lines.

<!-- rule:forge-css-directive-reason --> **A directive is tooling input, and no form limits it**: a comment shaped
`/* <marker>: <rule> — <reason> */`, such as a `modern-css-allow:` waiver ([`CODE_RULES.md`][cr-5a] §5a).

**Everything [`CODE_RULES.md`][cr-5b] §5b forbids is forbidden here too** — banners, a file index, history, counts, commented-out rules, and usage
that belongs in a README.

### 10a. What enforces it

**`validate-comment-budget` walks `.css` beside `.ts` and `.tsx`.** `isBudgetedSource` picks the files, and under `coverTracked` the step fails a
tracked file its sources leave out.

**The stylesheet lexer reads block comments only.** CSS has no line comment, so the `//` in `url(//…)` is data and never a finding.

**A `/**` in a stylesheet earns nothing extra.** It is an ordinary block comment held to two lines, because there is no symbol for it to document.

**A block comment that opens on a rule — a run of separator or box-drawing characters — is a banner**, and the step fails it whatever its length.

---

## 11. Exports are named and imported by name

**Forge holds [`CODE_RULES.md`][cr-7e] §7e's named-export rule with oxlint's `import/no-default-export`**, which `lint:types` runs on every
file that `.oxlintrc.json`'s `ignorePatterns` does not skip. A default stands in two places: a file the lint lets off, and a file it ignores.

<!-- rule:forge-default-export-tool-loaded --> The files the lint lets off are the rule's exceptions, so the list holds only defaults that forge
cannot rename: a Workers entry that the runtime loads, the oxlint `jsPlugins` module, and Playwright's config and global setup. Forge's own loaders
are not on it. A config module exports the name its `define*` helper's loader reads ([`CONFIG_BASELINE.md`][cb-6] §6), so a loader that misses the
export can name it. `validate-unused-exports` reads the same list, so a default the lint lets off is a default the step does not judge (§11a).

<!-- rule:forge-no-namespace-import --> A namespace import hides which names a module takes. A reader cannot see what the importer depends on, and
`validate-unused-exports` counts every export of the target as used once the binding is used bare. A test may still import a barrel whole, because
what the barrel publishes is the test's subject; `.oxlintrc.json` turns the rule off for test sources, fixtures and `tests/`. The one source
exception is `src/validation/validation.ts`, because `v` (§4a) is the valibot namespace every consumer schema reads as `v.object(…)`; its
`oxlint-disable-next-line` carries that reason.

### 11a. An unused export fails the gate

<!-- rule:forge-unused-export --> An export that nothing imports is code that a reader has to keep in mind and nobody runs. The step judges each
module in its sources against every other one, so the rule is what forge can prove from its own tree:

- **A use is an import by name**, made directly or through a chain of re-exports, `export *` included. A dynamic `import()` uses every export of
  its target. A namespace import uses the members it reads, and every export of its target once the binding is used bare.
- **An import from a test or a fixture is a use.** The step finds exports that nothing reaches. Whether an export only a test reaches should exist
  is a review question.
- **An export a consumer can import is used.** Every export that a published entry file reaches through the `exports` map counts, and so does an
  `@public` symbol: consumers are outside the scan.
- **An export that an outside tool reads is exempt**: a default that `.oxlintrc.json` turns `import/no-default-export` off for (§11), and any
  `export const <name> = define*(…)` of an imported `define*` helper whose `<name>` is the one derived from the helper (`defineStepsConfig` →
  `stepsConfig`), which is the shape every config loader reads. The step does not check that the helper has a loader, so an app's `define*` value
  exported under that derived name is exempt too. Another export a loader reads by path is not exempt.
- **A module whose exports are not forge's to change is exempt**: a `.d.ts` file, a module whose first line is a `GENERATED` comment, and a
  module inside a separate program under `tests/`, a directory with its own `package.json` or `tsconfig.json`. That program's imports still count.

**`/* dead-code-allow: unused-export — <reason> */` opts one export out**, on its line or the line above. The reason names the reader the scan
cannot see. The case it is for is an export that a tool reads by path and no exemption covers, such as `fixtures` in a `secrets.fixtures.ts` that
nothing imports.

`src/tooling/gate/checks/unused-exports.ts` and `unused-exports-parse.ts` own the rule as enforced
([`SOURCE_OF_TRUTH.md`][sot-2b] §2b).

### 11b. The unused-exports baseline only tightens

**`config/unused-exports-baseline.json` holds the exports that were unused when the step arrived**, by file and name, so the step could gate new
code at once. A name it does not hold fails, at its file and line.

<!-- rule:forge-unused-exports-baseline-current --> An entry that outlives its export would let the same name become unused again without a
finding. So a name the baseline holds fails the step once another module imports it or the file stops exporting it, and the fixer is what
removes it.

**Only the step's fixer writes the file, and once the file exists the fixer only removes entries.** `bun run verify --only
validate-unused-exports --fix` drops the names that are now used or gone and runs `bun fmt` on the file. If a new unused export appears, the fixer
refuses to add it and names it: use, unexport or delete it instead. With no file, the fixer writes every unused export, so deleting the file resets
the backlog, and a reviewer reads a regenerated baseline as an addition.

### 11c. A barrel re-exports only its own files

**A barrel here is any `mod.ts` under `src/` or `warden/src/`, published or not.** A published entry under another name, such as
`src/testing/form.ts`, is not one, so a symbol may sit on its barrel and on a node-bundle subpath at once ([`NAMESPACES.md`][n-3c] §3c). A barrel
owns the files under its directory that no deeper `mod.ts` claims: the owner of a file is the barrel whose directory is the longest prefix of its
path.

<!-- rule:forge-barrel-reexports-only --> A reader takes a barrel for a list of names. An import, a declaration, a local `export { … }`, an
`export default` or a call in it is code that runs for every importer of the subpath, out of that reader's sight. So the step fails each such
statement at its first line, and the fix is to move it to a file the barrel re-exports. A side effect moves with it: the barrel re-exports a name
from the file that holds it, so importing the subpath still runs it, and `package.json` `sideEffects` names that file beside the barrel.

<!-- rule:forge-barrel-own-files --> A barrel that passes on another namespace's file publishes that namespace's names under its own subpath. A
consumer then cannot tell which namespace a name belongs to, and the owner cannot change it without breaking the borrower. So the step follows each
name a barrel exports back to its origin, through `export … from`, an import that a local `export { … }` passes on, and `export default <name>`.
A re-export of a file the barrel does not own fails, whether it climbs with `../` or reaches into a child barrel's directory, and so does a
relative specifier that resolves to no file. A name that one of the barrel's own files passes on from a file it does not own fails too. The walk
stops at a declaration, and `export const A = B;` counts as one, so a file may give its own name to a value it imports. A package specifier such
as `@remix-run/headers` is the facade rule ([`LIBRARY_ARCHITECTURE.md`][la-4a] §4a) and passes. A package specifier that resolves into the
repository, through the package's own name, an `imports` entry or a tsconfig alias, is judged as the file it resolves to.

<!-- rule:forge-barrel-one-name --> A second name for one symbol splits its uses across two spellings, so a search for either misses the rest. The
identity walk here also follows `export const A = B;`, so a constant re-exported under a new name is the same symbol as the one it copies.

<!-- rule:forge-barrel-one-barrel --> Two barrels that publish one symbol give a consumer two import paths for it, and each later change has to keep
both in step. The barrel that owns the symbol's module keeps it, and every other barrel gets the finding. Where no barrel in the group owns the
module, as for a package's symbol, the first barrel by path keeps it.

<!-- rule:forge-unpublished-barrel-used --> A barrel is the published surface, not a convenience index
([`NAMESPACE_DESIGN.md`][nd-1a] §1a). An unpublished barrel stands only as a sealed one that its importers go through
([`NAMESPACE_DESIGN.md`][nd-1c] §1c), so the step fails it when a non-test module outside its directory imports one of its files directly, or
when no such module imports it at all. The fix is to delete the barrel and point each importer at the file it uses. A published barrel
whose files other namespaces import directly does not fail: inside forge, a namespace imports another's leaf files, never its barrel
([`NAMESPACE_DESIGN.md`][nd-2] §2).

**What the step does not judge.** A barrel's own star re-export is skipped here, because [`NAMESPACE_DESIGN.md`][nd-1b] §1b bans it and
`validate-exports` holds that ban. A star re-export in one of the barrel's own files is followed instead, so a name it passes on from a file the
barrel does not own fails as if it were passed on by name.

`src/tooling/gate/checks/barrel-discipline.ts` and `barrel-discipline-parse.ts` own the rule as enforced ([`SOURCE_OF_TRUTH.md`][sot-2b] §2b).

### 11d. A file no entry point reaches fails

<!-- rule:forge-reachable-file --> A file that nothing loads is code a reader keeps in mind and nobody runs. A tool that guesses the entry points
reports every file loaded by path as unreachable, so `validate-reachable-files` reads forge's entry points from the files that
declare them, and walks the import graph from there. An edge is an import, a re-export, a dynamic `import()`, a `require()`, and a
`new URL("…", import.meta.url)` whose literal names a file by a relative path. A dynamic import with a template-literal prefix reaches every file
under that prefix.

| Entry point | Read from |
| --- | --- |
| A package's `exports`, `imports`, `bin` and `main` targets | The `package.json` of each app root: `root`, and every directory under `sources` that holds a `package.json` or a wrangler config |
| A file a package script names | Each app root's `package.json` `scripts`, split into arguments |
| A Worker's `main` | Each app root's wrangler config, `main` and each `env` scope's |
| A lint plugin | Each app root's `.oxlintrc.json` `jsPlugins` |
| A module a loader imports by its default path | `appModules`, relative to each app root; forge's step row in `config/steps.config.ts` passes the default-path constants that forge's loaders export |
| A directory a loader imports whole | `loadedDirectories`: every non-test module under it; forge passes the canon rule tree, `rulesCanonRoot` |
| A file a tool reads from its own list | `listEntries()`, called when the step runs; forge passes each eval task's accept files |
| A test | Every file `isTestSource` matches |
| A Playwright test | Each Playwright config the step names, `playwright.config.ts` by default: the config itself, its global setup and teardown, and every file a project selects through `testDir`, `testMatch` and `testIgnore` |
| A file a TypeScript program names | Every `tsconfig*.json` at the root or under `sources`: its `files`, an `include` entry that names a file, and every `.d.ts` an `include` pattern covers |

**A declaration the step cannot read fails**, because a module that only it declares would otherwise be reported as unreachable. That covers
unparseable JSON, a wrangler TOML config, which forge does not read, a Playwright config that throws on import, and a `listEntries` that throws.

<!-- rule:forge-unreachable-marker-current --> **`/* dead-code-allow: unreachable-file — <what loads it> */` on a file's first line opts it out.**
The reason names the loader that the step cannot read, such as a test that bundles a fixture by path. A marked file is a root of its own, so what
it imports counts as reached. A marker on a file that an entry point already reaches would hide the file once that import goes, so the step fails
a marker on any file that the declared entry points reach without counting the marked files.

`src/tooling/gate/checks/reachable-files.ts` and `reachable-files-parse.ts` own the rule as enforced ([`SOURCE_OF_TRUTH.md`][sot-2b] §2b).

[bt-1]: ./BUILD_TOOLING.md#1-decisions-behind-the-toolingcli-namespace
[bt-2a]: ./BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow
[bt-7]: ./BUILD_TOOLING.md#7-a-tooling-subpath-is-build-time-only
[cb-6]: ../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cr]: ../warden/canon/shared/CODE_RULES.md
[cr-5a]: ../warden/canon/shared/CODE_RULES.md#5a-the-entire-permitted-budget
[cr-5b]: ../warden/canon/shared/CODE_RULES.md#5b-comments-forbidden-in-every-touched-file
[cr-7e]: ../warden/canon/shared/CODE_RULES.md#7e-casing-prefixes-and-exports
[fc-4c]: ../warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library
[la]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md
[la-3c]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#3c-optional-peer-dependencies-for-build-tools
[la-3d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#3d-asset-scanning-stops-at-the-component-tier
[la-4a]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#4a-re-export-rules-for-facade-namespaces
[la-4b]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#4b-thin-pass-through-facades
[n-3c]: ./NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-4]: ./NAMESPACES.md#4-classifying-a-namespace-as-leaf-or-integration
[nd-1a]: ../warden/canon/libs/NAMESPACE_DESIGN.md#1a-one-modts-barrel-per-namespace
[nd-1b]: ../warden/canon/libs/NAMESPACE_DESIGN.md#1b-export-star-ban
[nd-1c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#1c-what-the-export-gate-proves
[nd-2]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2-no-sibling-barrel-import-rule
[sot-2b]: ./SOURCE_OF_TRUTH.md#2b-checks-own-the-rules-they-enforce
[tr-1b]: ./TEST_RUNNERS.md#1b-custom-buntest-stub--no-bun-types
[tr-2]: ./TEST_RUNNERS.md#2-co-located-test-files
[tr-6]: ./TEST_RUNNERS.md#6-the-verification-gate
[tr-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
