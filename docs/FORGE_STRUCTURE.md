---
title: Forge Structure
description: "Forge's own structural rulings: the TypeScript program, build peers, CSS scanning, thin facades, no pre-1.0 shims, where types and fixtures live, exports, barrels and reachable files."
audience: internal
defers:
  - warden/canon/libs/LIBRARY_ARCHITECTURE.md
  - warden/canon/libs/NAMESPACE_DESIGN.md
  - warden/canon/shared/CODE_RULES.md
  - docs/NAMESPACES.md
  - docs/TEST_RUNNERS.md
  - tsconfig.json
---

# Forge structure

## 3. Runtime-only library constraints

### 3b. TypeScript configuration constraints

**No `@types/*` is auto-included.** A Node or Bun global in Worker source is refused by lint, and a test reaches `bun:test` through a hand-written
stub ([`TEST_RUNNERS.md`](TEST_RUNNERS.md#1b-custom-buntest-stub--no-bun-types) §1b).

### 3c. Peer dependencies for build tools

The `tooling/assets` pipeline's packages are optional peers
([`LIBRARY_ARCHITECTURE.md`](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#3c-optional-peer-dependencies-for-build-tools) §3c), listed in
`package.json`'s `peerDependenciesMeta`. `tailwindcss` is declared although the pipeline only shells out to it.

<!-- rule:forge-optional-peer-dynamic --> A static import in a module the barrel re-exports makes the package required for every app that reads an
asset config, so `src/tooling/assets/peers.ts` is the pipeline's one door. A subpath that exists only to use a peer, such as
`@y-core/forge/render/markdown/editor/client`, is exempt. Its importer has chosen the peer, and a lazy door would only defer the requirement to the
first mount. `peerSubpaths` in `config/steps.config.ts` lists those subpaths.

<!-- rule:forge-peer-file-resolved --> A literal `node_modules/harfbuzzjs/dist/…` assumes a flat install and a process started at the project root;
`peerFile()` resolves from forge's own module and follows the install wherever it landed.

### 3d. CSS source scanning stops at `ui/`

[`LIBRARY_ARCHITECTURE.md`](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#3d-asset-scanning-stops-at-the-component-tier) §3d holds why. Here the
scanner is Tailwind, the stylesheet `forge.css`, the paths `@source` lines and the component tier `ui/`.

**Forge's composed stylesheet turns automatic detection off** (`source(none)`), so a consumer's build scans only what an `@source` line names.
Automatic detection scans tests and docs too, so a class survives because some test spells it while the file that renders it goes unnamed.

**A scanned file that renders nothing is excluded with `@source not`**, because Tailwind emits CSS for every class a scanned file names. The
exclusion list in `forge.css` is the guard; the byte budget in `src/ui/assets/css/tailwind-sources.test.ts` is only the backstop.

**An opt-in namespace outside `ui/` ships its source declaration as `@y-core/forge/<namespace>/sources.css`**, at the namespace's barrel, and its
README carries the `@import` line an app adds.

<!-- rule:forge-css-source-coverage --> A component directory left out ships classes no consumer build generates, so the coverage direction is the
one that catches drift. `src/tooling/gate/checks/css-sources.ts` derives every list it checks from disk.

## 4. Facade pattern implementation

### 4a. Re-export rules for facade namespaces

The re-export rules are [`LIBRARY_ARCHITECTURE.md`](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#4a-re-export-rules-for-facade-namespaces) §4a's,
and [`LIBRARY_ARCHITECTURE.md`](../warden/canon/libs/LIBRARY_ARCHITECTURE.md#4b-thin-pass-through-facades) §4b rules on a thin pass-through.
`src/validation/mod.ts` reaches valibot only through `v`. Forge's two deliberate thin pass-throughs are **`router`**, which re-exports the
fetch-router and route-pattern engine verbatim beside `src/router/filter.ts` and `src/router/types.ts`, and **`http/headers`**, a pure re-export of
`@remix-run/headers`.

## 7. Pre-1.0 API evolution

<!-- rule:forge-no-deprecation-shim --> The canon bans the shim and gives the reason
([`CODE_REVIEW.md`](../warden/canon/libs/CODE_REVIEW.md#2-invariants-that-block-a-merge) §2). A renamed export is renamed and a removed one removed,
with no alias and no dual code path.

**What ships instead is the signal.** Consumers pin a released tarball by version
([`FORGE_CONSUMPTION.md`](../warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library) §4c), and the changelog entry in the same commit tells
them what changed. A `minor:` or `major:` commit subject is how the user asks for that bump
([`BUILD_TOOLING.md`](BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow) §2a). **This expires at 1.0.0**; after it a breaking
change is a `major:`, and a migration path is weighed on its merits.

### 7a. A pushed tag publishes the release

**Pushing forge's tag to the public remote publishes it** through `.github/workflows/release.yml`. The gate that decides the release ran locally
before the tag existed ([`BUILD_TOOLING.md`](BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow) §2a).

**Gating, packing and publishing are separate jobs**, so a compromised dependency that `verify` runs reaches neither the tarball nor the token that
signs it.

**`publish` runs in the `release` environment, which protects nothing until its protection rules are configured** under the repository's Settings →
Environments. A consumer checks the tarball with `gh attestation verify y-core-forge-<version>.tgz --repo <owner>/<repo>`.

## 8. Type declarations live in `types.ts`

<!-- rule:forge-type-import-external --> A shape declared in the file that uses it first is findable only from that reference. A reader who has the
name and not the reference has nowhere to start. **There is one `types.ts` per directory, not per namespace**, because each directory is one
subject. A file-local type stays where it is used, unless a moved declaration is written in terms of it.

<!-- rule:forge-types-file-declares-only --> The co-location check excuses a `types.ts` from needing a test, so the name is reserved for files with
nothing to test ([`TEST_RUNNERS.md`](TEST_RUNNERS.md#2-co-located-test-files) §2).

<!-- rule:forge-type-import-separation --> A value import is a module this file pulls into the bundle, and a type import is erased. A reader then
asks what a file costs at runtime by reading the import statements, not their specifiers. Forge keeps its own rule beside the stock
`import/consistent-type-specifier-style`, because its finding carries the register id and this reason.

**A file that is itself a published subpath is its own `types.ts`**, such as `src/testing/harness.ts`, because moving its types into
`src/testing/types.ts` would put them on the `./testing` barrel ([`TEST_RUNNERS.md`](TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel) §7f).
One `overrides` entry in `.oxlintrc.json` names those files.

## 9. A test-only module is named `*.fixture.ts`

**A module that exists only for tests carries `.fixture` before its extension**, so a reader knows from the name that no consumer import reaches it.
The tarball excludes the class rather than the file. A helper the library itself needs belongs in a module a subpath reaches.

<!-- rule:forge-files-array-by-class --> A per-file exclusion is what the convention exists to make unnecessary: the list stops growing, and nothing
has to be remembered when a fixture is added. Besides the suffix classes, it negates `src/tooling/dev/`, which develops forge itself.

### 9a. What enforces it

**`validate-packaging` fails a module the tarball carries that only a test reaches, and a fixture a published subpath reaches.** Its remedy is
always the `*.fixture.ts` spelling, never a `files` entry.

<!-- rule:forge-test-suffix-one-list --> `isTestSource` in `src/tooling/gate/checks/source-scan.ts` holds the test suffixes, so every check that
excuses a test file excuses the same files, and a new suffix is one edit.

## 10. Stylesheets take the source comment forms

**Forge holds its own `.css` to the comment forms of [`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5a-the-entire-permitted-budget) §5a**,
which the canon writes for TypeScript. A stylesheet exports no symbol, so its one prose form is a block comment of at most two lines carrying a why,
a file header included. A `/**` earns nothing extra. Everything
[`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5b-comments-forbidden-in-every-touched-file) §5b forbids is forbidden here too.

<!-- rule:forge-css-directive-reason --> A directive such as a `modern-css-allow:` waiver is tooling input, so no form limits its length. The reason
is what a later reader needs to judge whether the waiver still holds.

`validate-comment-budget` holds stylesheets to these forms.

## 11. Exports are named and imported by name

**Forge holds [`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#7e-casing-prefixes-and-exports) §7e's named-export rule with
`import/no-default-export`**, which `lint:types` runs.

<!-- rule:forge-default-export-tool-loaded --> The files the lint lets off are the rule's exceptions, so the list holds only defaults forge cannot
rename. Those are a Workers entry, the lint config's `jsPlugins` module, and Playwright's config and global setup. A config module exports the
name its `define*` loader reads ([`CONFIG_BASELINE.md`](../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config) §6), so a loader
that misses the export can name it.

<!-- rule:forge-no-namespace-import --> A namespace import hides which names a module takes, and `validate-unused-exports` counts every export of
the target as used once the binding is used bare. A test may import a barrel whole, because what the barrel publishes is its subject.

### 11a. An unused export fails the gate

<!-- rule:forge-unused-export --> An export nothing imports is code a reader keeps in mind and nobody runs. A use is an import by name, direct or
through re-exports, and an import from a test counts, since whether such an export earns its place is a review question.
`src/tooling/gate/checks/unused-exports.test.ts` asserts each exemption.

**`/* dead-code-allow: unused-export — <reason> */` opts one export out**, on its line or the line above. The reason names the reader the scan
cannot see, such as a tool that reads the export by path.

<!-- rule:forge-unused-exports-baseline-current --> An entry that outlives its export would let the same name become unused again without a finding.
Only the step's fixer writes `config/unused-exports-baseline.json`, and once the file exists it only removes entries. A reviewer reads a regenerated
baseline as an addition.

### 11c. A barrel re-exports only its own files

**A barrel is any `mod.ts` under `src/` or `warden/src/`, published or not**, and it owns the files under its directory that no deeper `mod.ts`
claims. A published entry under another name, such as `src/testing/form.ts`, is not one.

<!-- rule:forge-barrel-reexports-only --> A reader takes a barrel for a list of names, so any other statement in it is code that runs for every
importer out of that reader's sight. A side effect moves to a file the barrel re-exports, and `package.json` `sideEffects` names that file.

<!-- rule:forge-barrel-own-files --> A barrel that passes on another namespace's file publishes that namespace's names under its own subpath. A
consumer then cannot tell which namespace a name belongs to, and the owner cannot change it without breaking the borrower.

<!-- rule:forge-barrel-one-name --> A second name for one symbol splits its uses across two spellings, so a search for either misses the rest.

<!-- rule:forge-barrel-one-barrel --> Two import paths for one symbol make every later change keep both in step. The barrel that owns the symbol's
module keeps it.

<!-- rule:forge-unpublished-barrel-used --> A barrel is the published surface, not a convenience index
([`NAMESPACE_DESIGN.md`](../warden/canon/libs/NAMESPACE_DESIGN.md#1a-one-modts-barrel-per-namespace) §1a), so an unpublished one stands only as a
sealed barrel its importers go through ([`NAMESPACE_DESIGN.md`](../warden/canon/libs/NAMESPACE_DESIGN.md#1c-what-the-export-gate-proves) §1c).
Otherwise delete it and point each importer at the file it uses.

### 11d. A file no entry point reaches fails

<!-- rule:forge-reachable-file --> A tool that guesses the entry points reports every file loaded by path as unreachable. `validate-reachable-files`
therefore reads forge's entry points from the files that declare them and walks the import graph from there.

<!-- rule:forge-unreachable-marker-current --> `/* dead-code-allow: unreachable-file — <what loads it> */` on a file's first line names a loader the
step cannot read. A marker on a file an entry point already reaches would hide the file once that import goes.
