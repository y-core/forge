---
title: Library Architecture
description: "Structural principles: the dependency facade, the runtime-only no-build-step constraint, demand composition, Web-APIs-only, and the isolate model."
defers:
  - warden/canon/libs/NAMESPACE_DESIGN.md
  - warden/canon/shared/CODE_RULES.md
  - warden/canon/libs/BOUNDARIES.md
  - tsconfig.json
---

# Library architecture

## 1. Core architectural principles

### 1a. Facade over dependencies

<!-- rule:library-architecture-facade-import --> **The library wraps every external dependency behind its own export map**, so it absorbs the
dependency's version bumps and API changes. A consumer that reaches past the facade takes that coupling on and will not follow the next upgrade.

Not every namespace is a facade: an in-house renderer or validation pipeline wraps nothing. Each namespace's README says whether it is one.

### 1b. Runtime-only library constraint

**The library ships raw TypeScript with no compile step**: `exports` points at source barrels, there is no `dist/`, and the consumer's bundler
compiles library source inline. The gate has no build step either. A file that bundler cannot consume directly is a build failure. With no build
stage, nothing non-portable can be polyfilled away, which is why §1d and §3 bind.

### 1c. Demand composition principle

Each namespace is single-purpose: an app importing one gets exactly that concern (§5).

### 1d. Web APIs only in runtime code

<!-- rule:library-architecture-web-apis-only --> A local runtime supplies `process.env`, `require()` and Node built-ins that a deployed Worker
lacks, so code reaching one passes locally and then fails or behaves differently once deployed.

Build-time and release tooling is exempt, by the test in §1e.

### 1e. The build-time exemption is reachability

**A module is exempt from §1d when no Worker-executed entry point reaches it**; a path is evidence of that, never the rule. A namespace a Worker
executes is never exempt.

In a mixed namespace, the burden sits on the caller: a build-time helper is imported only from a config file or a script. Reachability has one
answer per module, while a list of exempt globs grows unaudited.

### 1f. Semantic tokens are the scale's facade

<!-- rule:library-architecture-semantic-color-token --> The semantic name is the library's facade over the color scale (§1a), so swapping the
scheme rethemes every component that asked for a role.

This binds the library, not the consumer: an application's own markup may use the scale directly. The scheme file owns which families, steps and
mappings exist.

## 2. Namespace dependency tiers

`NAMESPACE_DESIGN.md` §3 owns the leaf/integration classification and its enforcement.

<!-- rule:library-architecture-declared-edge --> An edge added first and declared afterwards is a layering decision nobody made.

## 3. Consequences of shipping source

### 3b. TypeScript configuration constraints

<!-- rule:library-architecture-no-ambient-types --> An absent `types` key includes every installed `@types/*` package, each widening what source
believes the runtime offers. `TESTING.md` §1b owns the runtime type-package ban.

### 3c. Optional peer dependencies for build tools

A tool only the asset or release pipeline uses is an **optional peer dependency**, outside the main dependency tree and never imported by runtime
source. **Declare a binary the pipeline shells out to as a peer dependency too**: spawning it is an import, and an undeclared one surfaces as
`command not found` mid-build.

### 3d. Asset scanning stops at the component tier

A CSS scanner never scans `node_modules`, so the library's stylesheet declares its component sources by paths relative to itself, which resolve
wherever the package lands.

**The scope stops at the component tier, by decision**: importing the component namespace states that its classes will render. A namespace whose
markup is opt-in publishes its own source declaration, a stylesheet beside it that the app imports when it mounts the namespace.

## 4. Facade pattern implementation

### 4a. Re-export rules for facade namespaces

- Export only what consumers need, named by the library's convention rather than the third party's.
- <!-- rule:library-architecture-no-namespace-reexport --> A star re-export publishes the third party's surface as the library's own.
- **Never leak a third-party type into a library signature** where a library-owned type would do; it re-couples every consumer to the hidden
  package.

### 4b. Thin pass-through facades

A facade may re-export nearly verbatim when the wrapped API is already right; its value is the single import site, and §1a still applies.

### 4c. Breaking the facade

When a consumer needs a feature the facade lacks, add the export to the namespace barrel.

<!-- rule:library-architecture-no-node-modules-path --> A local workaround past the facade is a fork of it with no owner.

## 5. Demand composition in practice

Apps import each namespace from its own subpath.

<!-- rule:library-architecture-no-aggregator --> An aggregator defeats tree-shaking and makes every consumer appear to depend on every namespace.

## 6. Cloudflare Workers runtime model

<!-- rule:library-architecture-module-scope-inert --> Module scope runs once per isolate, before any request: the runtime refuses I/O there,
and bindings arrive on the request context. Request-scoped mutable state stays out too (`CODE_RULES.md` §1a).

Hand work that continues after the response, such as logging or analytics, to the execution context's `waitUntil(p)`; the runtime can kill an
unguarded side effect when the response closes.

<!-- rule:library-architecture-waituntil-covers-work --> A detached `void work().catch(…)` branch is untracked, and the isolate may suspend
before it settles.
