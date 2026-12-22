---
title: Shared Library Consumption
description: "Leverage the shared library before writing app code, never bypass its facade, and the test for working around a gap locally versus upstreaming a change."
defers:
  - warden/canon/apps/APP_ARCHITECTURE.md
  - warden/canon/apps/BOUNDARIES.md
---

# Shared library consumption

## 1. Leverage the library first

### 1a. The check, before writing code

Before writing any cross-cutting concern, confirm the library does not already provide it. Search the `exports` map of its `package.json`, read the
candidate namespace's barrel, then read that namespace's README for usage. A symbol absent from the barrel does not exist for an application. A
capability re-implemented locally gets none of the library's fixes or tests, and the next application re-implements it differently.

### 1b. Capability classes the library owns

Security: CSRF · security headers and CSP nonces · HTML escaping · input validation · rate limiting · origin verification · sessions and cookies.
Platform: response builders · structured logging · the app factory and asset serving · declarative routing · config validation · storage
binding clients · SSR components and the client runtime · test fixtures.

These are classes, not symbols; the export map names the symbols and changes faster than prose. Application code is for what remains: domain
logic, binding library utilities to this app's config, this app's views, and wiring library primitives to its external services.

### 1d. The gate steps are a capability too

An application assembles its gate from the library's published step builders in its own `config/steps.config.ts`; it owns which steps run and over
which directories. The `@y-core/forge/tooling/gate` README teaches the wiring, including `createCommentBudgetStep` in the `static` tier
([`TESTING.md` §6a](./TESTING.md#6a-one-command-nested-tiers)). Without that step the comment budget (`code-rules-comment-budget`) falls back on a
reviewer's attention, which is how the rule loses.

## 2. Never bypass the facade

### 2a. Import through the library subpath, always

Take every capability from its published subpath, never from the package it wraps (`apps-code-review-facade-breach`), and that includes test files.
The facade lets one repository absorb a dependency's breaking change instead of every application; each bypass is a call site nobody knows about
until the upgrade that breaks it.

### 2b. Never reach into node_modules

<!-- rule:forge-consumption-transitive-dependency --> A package the application never declared can vanish in a library patch release with no
warning. Where the app needs a package the library also uses, it declares it as a direct dependency.

## 3. Resolving a gap

### 3a. The decision test

When the library falls short, ask in order. A capability implemented but not exported is a one-line upstream export. One a second application
would need belongs upstream. One specific to this product is ordinary application code in its layer
([`APP_ARCHITECTURE.md` §2](./APP_ARCHITECTURE.md#2-the-layer-stack)).

Only a "no" to all three leaves a local workaround. It is one named module that wraps the library rather than replacing it, recorded in the
application's `docs/` with the gap it covers. It is deleted the release after the library ships the real thing.

An upstream request carries the call site, the signature the app would use, and the namespace the library's placement rules give it. If the general
form is unclear, say so and let the library choose it.

### 3d. What is never worked around locally

Security and boundary surfaces are the library's: CSRF, origin checks, header policy, sessions, input validation and the fail-closed posture
([`BOUNDARIES.md` §5](./BOUNDARIES.md#5-security-dependencies-fail-closed)). A local variant is a control no shared review, test or upgrade covers.
Until upstream resolves a misfit, the application refuses the request rather than routing around the control.

## 4. Consuming a cross-repo change

Verify every symbol, signature and subpath against the library's published source, never memory or a snippet. Where the two repositories move
together, the application's green type-check is the evidence a library change is consumable.

<!-- rule:forge-consumption-internal-path --> A symbol marked internal, a sealed namespace or a deep path carries no compatibility promise, even
when the import resolves. Relying on an internal error message's text or an unspecified iteration order is the same dependency by another route.

### 4c. Upgrading the library

The dependency is the released tarball by URL; the root README of `@y-core/forge` gives the install line.

<!-- rule:forge-consumption-no-codeload --> A `codeload.github.com` URL serves a git snapshot, which honors no `files` manifest.

An upgrade is its own change: bump the version alone, run the full gate ([`TESTING.md` §6](./TESTING.md#6-the-verification-gate)) and fix only
what broke. Delete any workaround it obsoletes, naming it in the commit message. Bundled with a feature, it makes a bisect useless.

<!-- rule:forge-consumption-upgrade-cast --> A cast turns the compile-time signal that a contract changed into a later runtime failure. Where an
upgrade cannot be taken, name the symbol that breaks and why; that is the input an upstream request needs.

## 5. Consuming the design tokens

Library components resolve only semantic tokens (roles such as surface, text and border), so app markup that takes the same role matches them under
any scheme and mode. Where the roles run out, app markup may take a step of the numbered scale.

<!-- rule:forge-consumption-inline-step --> A registered step is one decision in one file, and an escape hatch repeats it at every call site. A
registered utility also merges with component classes, takes opacity modifiers and stays mode-correct. Forge's `src/ui/assets/README.md`, section
"Name a new scale step or font face" shows the registration.

An opacity modifier over a role is no substitute for a step: it composites one color in both modes, where a step is two authored values.

<!-- rule:forge-consumption-color-literal --> A literal sits outside both tiers. Choose a step by the role the scheme documents for it, never by
eye.
