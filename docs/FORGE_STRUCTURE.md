---
title: Forge Structure
description: "Forge's structure: no build step, TypeScript config, peer build tools, CSS scanning, facades, pre-1.0 breaks, types.ts, fixtures."
audience: internal
---

# Forge Structure

> Owns forge's structural principles — how it is layered, why it ships raw TypeScript, and the constraints that keep it portable across Workers
> runtimes.
>
> Defers to: [`NAMESPACES.md`][namespaces-4] §4 for the leaf/integration classification; [`CODE_RULES.md`][cr] for the coding rules;
> `tsconfig.json` for the compiler configuration.

---

## 0. Quick Reference

- §1 Core Architectural Principles: the structural commitments
- §2 Namespace Dependency Tiers: pointer to the owning classification
- §3 Runtime-Only Library Constraints: what shipping raw TS requires
- §3a No Build Step in the Gate: the library is always consumed as source
- §3b TypeScript Configuration Constraints: what source and test files see
- §3c Peer Dependencies for Build Tools: the build tools are optional, and a peer-only subpath may import its peer statically
- §3d CSS Source Scanning Stops at `ui/`: automatic detection off, an opt-in namespace's `sources.css`, and what the gate checks
- §4 Facade Pattern Implementation: how a facade namespace is written
- §4a Re-export Rules for Facade Namespaces: expose what consumers need
- §4b Breaking the Facade: the sanctioned way to add an export
- §5 Demand Composition in Practice: assembly at the consumer
- §6 Cloudflare Workers Runtime Model: the module-scope constraints
- §7 Pre-1.0 API Evolution: no shim, no compatibility path, and how a breaking change ships instead
- §8 Type Declarations Live in `types.ts`: one per directory, and what the exported surface owes a reader
- §8a A Type Is Imported on Its Own Line: why an inline `type` specifier is not the same statement
- §8b What Enforces It: the plugin rules, and why neither ships with the toolchain
- §9 A Test-Only Module Is Named `*.fixture.ts`: the one spelling that keeps it out of the tarball
- §9a What Enforces It: the packaging gate, and the checks that read the same suffix
- §10 Stylesheets Take the Source Comment Forms: forge's `.css` is judged as its TypeScript is, and a stylesheet comment's one prose form
- §10a What Enforces It: the budget step's stylesheet lexer, the banner check, and the test that keeps `.css` scanned

---

## 1. Core Architectural Principles

See [`LIBRARY_ARCHITECTURE.md`][la-1] §1 for the structural principles — facade over dependencies, runtime-only, demand composition,
Web-APIs-only — and [`LIBRARY_ARCHITECTURE.md`][la-1e] §1e for why the build-time exemption is reachability rather than a path glob. What forge
wraps, and which of its namespaces are wholly build-time, are in §3 and §4 below.

---

## 2. Namespace Dependency Tiers

See [`NAMESPACE_DESIGN.md`][nd-3] §3 for the leaf/integration split. forge's membership is declared in `config/namespaces.ts` and explained in
[`NAMESPACES.md`][namespaces-4] §4.

---

## 3. Runtime-Only Library Constraints

### 3a. No Build Step in the Gate

<!-- rule:forge-gate-no-build-step --> [`TEST_RUNNERS.md`][testing-6] §6 owns the gate.

### 3b. TypeScript Configuration Constraints

`tsconfig.json` owns the `lib` and `types` configuration. The decision it encodes: **no `@types/*` is auto-included, and source files see the
standard Web-API libs and nothing else**, so a Node or Bun global is a type error rather than a portability bug found at deploy time. Test files
reach `bun:test` through a hand-written stub instead of a package — [`TEST_RUNNERS.md`][testing-1b] §1b owns that rule and the reason.

<!-- rule:forge-tooling-subpath-build-time-only --> The same program keeps the `tooling` subpaths out of Worker source and specs. A tooling module
imports `node:*` built-ins and dev-only packages, which the Web-API program cannot type and a Worker bundle cannot load. `config/`, `scripts/` and
`playwright.config.ts` sit outside `tsconfig.json`'s `include` so that they may, and `src/tooling/config/oxlint.base.json` refuses the import
everywhere else.

### 3c. Peer Dependencies for Build Tools

The packages the `tooling/assets` pipeline needs are **optional peer dependencies** (`package.json`'s `peerDependenciesMeta`). None is in the main
dependency tree — only apps that build assets need them, and none is ever imported by runtime source, so none reaches a Worker bundle.

<!-- rule:forge-optional-peer-dynamic --> **An optional peer is reached lazily or it is not optional**: `src/tooling/assets/peers.ts` is the one
door, and a static import in a module the barrel re-exports makes the package required for every app that reads an asset config.

**A subpath that exists only to use a peer may import it statically**: an app importing `@y-core/forge/render/markdown/editor/client` has chosen
CodeMirror, so a lazy door would only defer the requirement to the first mount. The exemption is the subpath, never a module a wider barrel
re-exports; `peerSubpaths` in `config/steps.config.ts` lists them, and `validate-packaging` follows every other subpath's static imports.

**A tool the pipeline shells out to is a peer dependency, declared** — `tailwindcss` as much as `esbuild` and `sharp` — because an undeclared
requirement surfaces as a `command not found` mid-build where `bun install` should have warned.

<!-- rule:forge-peer-file-resolved --> The subsetter's `.wasm` lives inside `harfbuzzjs`, and a literal `node_modules/harfbuzzjs/dist/…` assumes
both a flat install and a process started at the project root; `peerFile()` uses `import.meta.resolve`, so the lookup runs from forge's own module
and follows the install wherever it landed.

Declaring `tailwindcss` also makes Tailwind's default theme CSS readable to the contrast audit (`src/tooling/gate/checks/contrast.ts`), which
resolves the status hues rather than pinning a measurement of them — a consequence of the declaration, not its justification.

### 3d. CSS Source Scanning Stops at `ui/`

See [`LIBRARY_ARCHITECTURE.md`][la-3d] §3d for why a scanner never reaches `node_modules`, why the source paths are written relative to the
stylesheet, why the scope stops at the component tier, and what an opt-in namespace owes instead. Here the scanner is Tailwind, the stylesheet is
`forge.css`, the paths are `@source` directives, and the component tier is `ui/`.

**Forge's composed stylesheet turns automatic detection off.** `tailwind.css` imports Tailwind with `source(none)`, so a consumer's build scans
only what an `@source` line names: forge's own lines, an opt-in namespace's, and the app's. Automatic detection scans every file under the build's
working directory that git does not ignore, tests and docs included, and that breadth hides gaps. A class survives because some test happens to
spell it too, and the file that renders it is never named. With detection off a missing `@source` shows up as an unstyled class rather than
staying hidden, and the gate catches it before that: `src/tooling/gate/checks/css-coverage.ts` fails each class-declaring app file that no
`@source` covers.

**An opt-in namespace outside `ui/` ships its source declaration as `@y-core/forge/<namespace>/sources.css`.** Each `sources.css` sits at the
namespace's barrel, its `@source "./";` covers every class-declaring file beneath it, and the namespace's README carries the `@import` line an app
that mounts the surface adds to its own stylesheet.

<!-- rule:forge-css-source-coverage --> **The scope is enforced in both directions, and the coverage direction is the one that catches drift**: a
component directory left out would ship classes no consumer build generates. The other direction refuses an `@source` path in `forge.css`'s
directory that resolves outside `src/ui/`. A class-declaring file outside `ui/` fails unless the nearest `sources.css` at or above it covers it,
`package.json` exports that file at its own subpath, and the namespace's README carries its `@import` line verbatim.
`src/tooling/gate/checks/css-sources.ts` owns them all, derived from disk, so none is a list to keep in step.

---

## 4. Facade Pattern Implementation

### 4a. Re-export Rules for Facade Namespaces

When a namespace wraps a third-party package:

- **Export only what consumers need.**
- **Name exports by forge convention**, not the third party's naming quirks.

<!-- rule:forge-facade-no-namespace-reexport --> `src/validation/mod.ts` reaches valibot only through `v`, beside forge's own helpers, rather than
spreading the raw valibot surface across the barrel.

These facades are deliberately **thin pass-throughs**:

- **`router`** re-exports the fetch-router and route-pattern engine verbatim; its only forge-authored surface is the `routePaths` / `RouteFilter`
  introspection pair.
- **`http/headers`** is a **pure re-export** of `@remix-run/headers` — the typed header classes and their `*Init` types, with no forge-authored
  logic.

**Both still obey the facade rule**: consumers import from `@y-core/forge/{router,http}`, never from `@remix-run/*`.

### 4b. Breaking the Facade

See [`LIBRARY_ARCHITECTURE.md`][la-4c] §4c for the procedure and the ban on reaching into `node_modules`. Here the barrel to add the export to is
the namespace's `mod.ts`, and the gate step that answers is `validate-exports`.

---

## 5. Demand Composition in Practice

See [`LIBRARY_ARCHITECTURE.md`][la-5] §5 for demand composition at the consumer and the ban on namespace aggregators. Each subpath an app composes
from is described by its namespace's README ([`NAMESPACES.md`][namespaces-3a] §3a).

---

## 6. Cloudflare Workers Runtime Model

See [`LIBRARY_ARCHITECTURE.md`][la-6] §6 for the isolate model, the module-scope prohibitions, and the rule that a `waitUntil` promise shall cover
every piece of work its function started. Runtime background and worked examples are in `src/app/README.md`.

---

## 7. Pre-1.0 API Evolution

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

---

## 8. Type Declarations Live in `types.ts`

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
fails one that grows a callable export ([`TEST_RUNNERS.md`][testing-2] §2).

### 8a. A Type Is Imported on Its Own Line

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

### 8b. What Enforces It

**Forge's own plugin carries the rules** — `forge/type-import-external` and `forge/type-import-separation`, scoped in `.oxlintrc.json`.

**A file that is itself a published subpath is its own `types.ts`**: `src/testing/snapshot.ts` and `src/testing/harness.ts` are
`@y-core/forge/testing/snapshot` and `@y-core/forge/testing/harness`, off the `./testing` barrel ([`TEST_RUNNERS.md`][testing-7f] §7f), and moving
their types into `src/testing/types.ts` would put them on it. The exemption is one `overrides` entry naming the files.

Neither half is off the shelf: `bun fmt` judges no structure, and oxlint's `typescript/consistent-type-imports` accepts the inline specifier this
rule forbids, so the rule is the lint plugin's ([`BUILD_TOOLING.md`][bt-1] §1).

---

## 9. A Test-Only Module Is Named `*.fixture.ts`

**A module that exists only for tests carries `.fixture` before its extension** — `escape.fixture.ts`, `dom.fixture.ts`. The suffix is the
whole convention: a reader knows from the name that nothing a consumer imports reaches it, and the tarball excludes the class rather than the file.

<!-- rule:forge-files-array-by-class --> Its negations are suffix classes, plus `src/tooling/dev/` — the tree of commands for developing forge
itself, which a consumer has no use for. A per-file exclusion is what the convention exists to make unnecessary: the list stops growing, and nothing
has to be remembered when a fixture is added.

**A fixture is not a place to put production code.** It is reached by tests and by nothing else, so a helper the library itself needs belongs in a
module a subpath reaches — and `validate-packaging` (§9a) fails it in either direction: a module the tarball carries that only a test reaches,
and a fixture a published subpath reaches.

### 9a. What Enforces It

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

## 10. Stylesheets Take the Source Comment Forms

**Forge holds its own `.css` to the forms of [`CODE_RULES.md`][cr-5a] §5a.** The canon writes that comment budget for TypeScript; this is
forge's local extension of it to stylesheets.

**A stylesheet has one prose form: at most two lines carrying a form-3 why** — a browser or spec quirk a reader would otherwise "fix", in a
block comment. A stylesheet exports no symbol, so it has no TSDoc form, and a header at the top of the file is held to the same two lines.

<!-- rule:forge-css-directive-reason --> **A directive is tooling input, and no form limits it**: a comment shaped
`/* <marker>: <rule> — <reason> */`, such as a `modern-css-allow:` waiver ([`CODE_RULES.md`][cr-5a] §5a).

**Everything [`CODE_RULES.md`][cr-5b] §5b forbids is forbidden here too** — banners, a file index, history, counts, commented-out rules, and usage
that belongs in a README.

### 10a. What Enforces It

**`validate-comment-budget` walks `.css` beside `.ts` and `.tsx`.** `isBudgetedSource` picks the files, and under `coverTracked` the step fails a
tracked file its sources leave out.

**The stylesheet lexer reads block comments only.** CSS has no line comment, so the `//` in `url(//…)` is data and never a finding.

**A `/**` in a stylesheet earns nothing extra.** It is an ordinary block comment held to two lines, because there is no symbol for it to document.

**A block comment that opens on a rule — a run of separator or box-drawing characters — is a banner**, and the step fails it whatever its length.

[bt-1]: ./BUILD_TOOLING.md#1-toolingcli-namespace
[bt-2a]: ./BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow
[cr]: ../warden/canon/shared/CODE_RULES.md
[cr-5a]: ../warden/canon/shared/CODE_RULES.md#5a-the-entire-permitted-budget
[cr-5b]: ../warden/canon/shared/CODE_RULES.md#5b-forbidden-outright
[fc-4c]: ../warden/canon/apps/FORGE_CONSUMPTION.md#4c-upgrading-the-library
[la-1]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1-core-architectural-principles
[la-1e]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability
[la-3d]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#3d-asset-scanning-stops-at-the-component-tier
[la-4c]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#4c-breaking-the-facade
[la-5]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#5-demand-composition-in-practice
[la-6]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#6-cloudflare-workers-runtime-model
[namespaces-3a]: ./NAMESPACES.md#3a-a-namespace-is-described-by-its-own-readme
[namespaces-4]: ./NAMESPACES.md#4-namespace-classification
[nd-3]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3-namespace-classification
[testing-1b]: ./TEST_RUNNERS.md#1b-custom-buntest-stub--no-bun-types
[testing-2]: ./TEST_RUNNERS.md#2-co-located-test-files
[testing-6]: ./TEST_RUNNERS.md#6-the-verification-gate
[testing-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
