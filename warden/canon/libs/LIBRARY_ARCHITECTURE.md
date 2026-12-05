---
title: Library Architecture
description: "Structural principles: the dependency facade, the runtime-only no-build-step constraint, demand composition, Web-APIs-only, and the isolate model."
---

# Library architecture

> Owns the library's structural principles — how it is layered, why it ships raw TypeScript, and the constraints that keep it portable across
> Workers runtimes.
>
> Reader: anyone who adds a namespace, a dependency or module-scope code to the library.
>
> Defers to: [`NAMESPACE_DESIGN.md`][nd-3] §3 for the leaf/integration classification; [`CODE_RULES.md`][cr] for the coding rules;
> [`BOUNDARIES.md`][b] for the runtime and layering boundaries; `tsconfig.json` for the compiler configuration.

---

## 0. Quick Reference

- §1 Core architectural principles: the structural commitments
- §1a Facade over dependencies: what the library wraps, and why
- §1b Runtime-only library constraint: raw TypeScript, no build step
- §1c Demand composition principle: single-purpose namespaces
- §1d Web APIs only in runtime code: the permitted runtime surface
- §1e The build-time exemption is reachability: why a path glob is evidence, not the rule
- §1f Semantic tokens are the scale's facade: what a published component may resolve
- §2 Namespace dependency tiers: pointer to the owning classification
- §3 Consequences of shipping source: what raw TypeScript requires
- §3a No build step in the gate: the library is always consumed as source
- §3b TypeScript configuration constraints: the ambient-types ban, and where the stub rule lives
- §3c Optional peer dependencies for build tools: declaring what the pipeline shells out to
- §3d Asset scanning stops at the component tier: what a consumer's build is told
- §4 Facade pattern implementation: how a facade namespace is written
- §4a Re-export rules for facade namespaces: expose what consumers need
- §4b Thin pass-through facades: minimal surface, unchanged rule
- §4c Breaking the facade: the sanctioned way to add an export
- §5 Demand composition in practice: assembly at the consumer
- §5a Namespace assembly in apps: one import per namespace
- §5b No namespace aggregators: why there is no all-in-one entry point
- §6 Cloudflare Workers runtime model: the module-scope constraints

---

## 1. Core architectural principles

### 1a. Facade over dependencies

<!-- rule:library-architecture-facade-import --> **The library wraps every external dependency behind its own export map.**

The benefit is containment: **the library absorbs a dependency's version bump or API change**. A consumer that reaches past the facade takes on
that coupling, and it will not follow the next upgrade.

**Not every namespace is a facade**: an in-house runtime — a renderer, a validation pipeline, a component set — wraps nothing. Each namespace's
README says whether it is one. Which dependency each facade covers is implementation, because those names change.

### 1b. Runtime-only library constraint

**The library ships raw TypeScript with no compilation step.** The `exports` map points directly at source barrels.

- No `dist/` directory and no compile step in CI.
- The consumer's bundler compiles library source inline.
- **Any file that the consumer's bundler cannot consume directly is a build failure by definition.**

This is the constraint that makes most of the others load-bearing: there is no build stage in which a non-portable API could be polyfilled away.

### 1c. Demand composition principle

**Each namespace is single-purpose**: an app importing one gets exactly that concern, and consumers assemble what they use.

### 1d. Web APIs only in runtime code

<!-- rule:library-architecture-web-apis-only --> **Runtime source is written against Web Platform APIs.** A local runtime supplies
`process.env`, `require()` and the Node.js built-ins, and a deployed Worker supplies none of them natively. Code that reaches one passes under a
local runtime, then fails or quietly behaves differently once deployed.

**Build-time and release tooling is exempt** — it runs on a developer's machine or in CI, never inside a Worker.

### 1e. The build-time exemption is reachability

**A module qualifies for the §1d exemption when no Worker-executed entry point reaches it — a path is evidence of that, never the rule itself.**

Where a namespace's surface is mixed, the exemption reaches its build-time modules alone, and **the burden sits on the caller**: such a helper is
imported from a config file or a script, never from a Worker-executed path. A namespace a Worker does execute is never exempt.

Reachability, unlike a directory list, cannot quietly grow. A new glob is cheap to add and impossible to audit, whereas "does a Worker reach this"
has one answer per module.

### 1f. Semantic tokens are the scale's facade

<!-- rule:library-architecture-semantic-color-token --> The scale is the dependency, and the semantic name is the library's facade over it (§1a).

That containment is what a retheme is: a consumer swaps the scheme and every component follows, because each asked for a _role_ and never a color.
One component that reaches for a step makes a retheme a component-by-component audit again.

**This constrains the library, not the consumer**: an application composing its own markup may use the published scale directly. That half belongs
to the application governance corpus. The two halves let one scheme drive a prescriptive component set and an expressive page.

**Which families exist, how many steps each carries, and which step each semantic name resolves to are implementation**, owned by the scheme file.

---

## 2. Namespace dependency tiers

[`NAMESPACE_DESIGN.md`][nd-3] §3 owns the leaf/integration classification, the foundational primitives below it, and their enforcement.

<!-- rule:library-architecture-declared-edge --> Classify before adding code: an edge added first and declared afterwards is a layering decision
nobody made.

---

## 3. Consequences of shipping source

### 3a. No build step in the gate

**There is no build step in the verification gate** — the library is always consumed as raw source. [`TESTING.md`][t-6] §6 owns the gate.

### 3b. TypeScript configuration constraints

`tsconfig.json` is the source of truth.

<!-- rule:library-architecture-no-ambient-types --> One decision there is load-bearing and easy to undo by accident: an absent `types` key
includes every installed `@types/*` package. Each one widens what source files believe the runtime offers, and §1d exists to constrain that belief.

The hard ban on a runtime-specific type package, and the hand-written stub that replaces it, are owned by [`TESTING.md`][t-1b] §1b.

### 3c. Optional peer dependencies for build tools

A tool that only the asset or release pipeline uses is an **optional peer dependency**. None is in the main dependency tree, no runtime source
imports one, and none reaches a Worker bundle.

**A tool the pipeline shells out to is a peer dependency, declared**, since spawning a binary counts as importing a module. An undeclared
requirement only stops being checked, and it surfaces as a `command not found` mid-build.

### 3d. Asset scanning stops at the component tier

**A CSS scanner never scans `node_modules`**, so a consumer's build sees the library's markup only if something tells its scanner where to look.
A class with no rule does nothing.

The library's own stylesheet answers that for components, with source paths **relative to itself** so they resolve wherever the package landed. A
consumer-side path would hardcode an install layout.

**The scope stops at the component tier, by decision**: importing the component namespace _is_ the statement that its classes will be rendered.
The default scan leaves out a namespace whose markup is opt-in, because mounting it is the app's call. Such a namespace publishes **its own source
declaration** instead: a stylesheet beside it with paths relative to itself, which the app imports rather than writing a path.

---

## 4. Facade pattern implementation

### 4a. Re-export rules for facade namespaces

When a namespace wraps a third-party package:

- **Export only what consumers need.**
- <!-- rule:library-architecture-no-namespace-reexport --> A star re-export publishes the third party's surface as the library's own.
- **Name exports by the library's own convention**, not the third party's naming quirks.
- **Never leak a third-party type into a library signature** where a library-owned type would do. A leaked type re-couples every consumer to the
  package the facade was hiding.

### 4b. Thin pass-through facades

A facade may be a near-verbatim re-export where the wrapped API is already right and its value is the _import path_. **A thin facade still obeys the
rule** (§1a): what makes it a facade is that the coupling has exactly one site.

### 4c. Breaking the facade

When a consumer needs a third-party feature the facade does not yet expose:

1. Add the export to the appropriate namespace barrel.
2. Run the gate. Expected result: export validation passes.

<!-- rule:library-architecture-no-node-modules-path --> A local workaround that bypasses the facade is a fork of the facade with no owner.

---

## 5. Demand composition in practice

### 5a. Namespace assembly in apps

Apps compose the namespaces they need, one import per namespace, each from that namespace's own published subpath.

**No single barrel pulls them all in**, so tree-shaking at namespace granularity never bundles an unused one.

### 5b. No namespace aggregators

<!-- rule:library-architecture-no-aggregator --> An aggregator would defeat tree-shaking and make every consumer appear to depend on every
namespace.

---

## 6. Cloudflare Workers runtime model

Each request runs in a V8 isolate. There is no shared memory between requests and no persistent in-process cache across isolate lifetimes.

<!-- rule:library-architecture-module-scope-inert --> Module scope runs once per isolate, before any request reaches it: the runtime refuses
I/O there, and bindings arrive on the request context in handlers, not at load. Request-scoped mutable state stays out of it as well, by
[`CODE_RULES.md`][cr-1a] §1a.

**Use the execution context's `waitUntil(p)` for work that continues after the response**: logging, analytics, cache warming. The runtime can kill
an unguarded async side effect when the response stream closes.

<!-- rule:library-architecture-waituntil-covers-work --> A detached `void work().catch(…)` branch is untracked, and the isolate may suspend
before it settles.

[b]: ./BOUNDARIES.md
[cr]: ../shared/CODE_RULES.md
[cr-1a]: ../shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[nd-3]: ./NAMESPACE_DESIGN.md#3-classifying-a-namespace-as-leaf-or-integration
[t-1b]: ./TESTING.md#1b-no-runtime-specific-type-package
[t-6]: ./TESTING.md#6-the-verification-gate
