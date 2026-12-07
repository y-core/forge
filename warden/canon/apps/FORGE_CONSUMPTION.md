---
title: Shared Library Consumption
description: "Leverage the shared library before writing app code, never bypass its facade, and the test for working around a gap locally versus upstreaming a change."
---

# Shared library consumption

> Owns the relationship between an application and the shared library it is built on: what to take from the library before writing anything, the
> facade rule, and how a gap in the library is resolved.
>
> Reader: a developer about to write application code that the shared library might already provide.
>
> Defers to: [`APP_ARCHITECTURE.md`][aa-2] §2 for which layer app-owned code belongs in; [`BOUNDARIES.md`][b] for the boundaries the
> library's own namespaces are built to respect.

---

## 0. Quick Reference

- §1 Leverage the library first: check before implementing any cross-cutting concern
- §1a The check, before writing code: what to search, in order
- §1b Capability classes the library owns: where the §1a check starts
- §1c What application code is for: the legitimate categories
- §1d The gate steps are a capability too: wiring a published step builder, and the one that gates the comment budget
- §2 Never bypass the facade: one import path per dependency
- §2a Import through the library subpath, always: the rule
- §2b Never reach into node_modules: the transitive-dependency trap
- §2c Why the facade holds: version bumps, and who absorbs them
- §3 Resolving a gap: local workaround or upstream change
- §3a The decision test: the questions, in order
- §3b Writing a local workaround: where it lives and how it is marked
- §3c Upstreaming a change: what the library needs from the request
- §3d What is never worked around locally: security and boundary surfaces
- §4 Consuming a cross-repo change: keeping the two repositories honest
- §4a Verify against the library's published surface: never against memory
- §4b Never depend on an internal: what is off-limits even when it resolves
- §4c Upgrading the library: what an upgrade is allowed to be bundled with
- §5 Consuming the design tokens: the two tiers, and which is for which
- §5a Components take roles, markup may take steps: where the boundary falls
- §5b Register a step, never inline one: how a step becomes available
- §5c What stays forbidden: the literal, and the step chosen by eye

---

## 1. Leverage the library first

### 1a. The check, before writing code

**Before implementing any cross-cutting concern, establish that the library does not already provide it.** The check takes a minute:

1. **Search the export map.** The `exports` field of the library's `package.json` is the authoritative list of subpaths. Reading it is faster
   than guessing at namespace names.
2. **Read the candidate namespace's barrel.** A barrel is the published surface. A symbol absent from it does not exist for an application,
   however visible it is in the source.
3. **Read the namespace's `README.md`** for usage, and its governing document for the constraints the capability is built under.

**A capability re-implemented in application code is a permanent divergence.** It does not receive the library's fixes, and the library's tests do
not cover it. The next application will re-implement it differently.

### 1b. Capability classes the library owns

The library owns each of these classes. Whether it covers a particular need inside one is what the §1a check settles:

CSRF minting and verification · security headers and CSP nonces · HTML escaping and response builders · structured logging · input validation · rate
limiting · origin verification · session and cookie handling · the app factory and asset serving · declarative routing · config validation and typed
access · storage binding clients · SSR components and the client runtime · test fixtures.

**This list names classes, not symbols.** Naming symbols here would make this document a second copy of an export map that changes faster than prose
does (`AGENT_GUIDE.md` §8).

### 1c. What application code is for

Write app-layer code only when the concern is one of these:

- **Domain-specific** — business logic unique to this product.
- **Configuration** — binding library utilities to this application's schema and environment.
- **View rendering** — components producing this application's markup.
- **Integration wiring** — connecting library primitives to this application's external services.

A concern outside them is a signal to look harder at §1a.

### 1d. The gate steps are a capability too

**An application's verification gate is assembled from the library's published step builders, not written locally.** The library owns the checks;
the application owns which of them run and over which directories. Wiring one is an entry in a tier of the application's own
`config/steps.config.ts`. The `@y-core/forge/tooling/gate` README teaches the wiring, and its "Gating the comment budget" section wires
`createCommentBudgetStep`.

**`createCommentBudgetStep` is the step that makes the comment budget gated rather than reviewed.** It is listed in the `static` tier because it
judges the source rather than running it ([`TESTING.md`][t-6a] §6a). Without it, [`CODE_REVIEW.md`][cr-3a] §3a has no step to route the rule to; the
register holds the budget as `code-rules-comment-budget` ([`CODE_RULES.md`][cr-5a] §5a). Every unbudgeted comment then falls back on a
reviewer's attention, which is how the rule loses. The library's tests cover a step builder taken from the library, and the builder moves with the
library's rules. A check re-implemented locally is the divergence §1a warns about, applied to governance.

---

## 2. Never bypass the facade

### 2a. Import through the library subpath, always

**Every library capability is imported from its published subpath, never from the package the library wraps**: the validation facade, not the
schema library under it; the HTTP namespace, not the header or template package. The consumer lint base holds this as
`apps-code-review-facade-breach` ([`CODE_REVIEW.md`][cr-3b] §3b).

**The ban reaches test files.** A test that imports the wrapped package directly bypasses the facade exactly as production code would. It will not
follow the next version bump. There is no "it is only a test" carve-out, because the failure mode is identical.

### 2b. Never reach into node_modules

<!-- rule:forge-consumption-transitive-dependency --> A package the application never declared can vanish in a patch release of the library,
and nothing will warn.

Where an application needs a package that the library also uses, **declare it as a direct dependency**. It is then a shared dependency by intent
rather than by accident.

### 2c. Why the facade holds

The facade exists so that **one repository absorbs a dependency's breaking change instead of every application doing so independently**. Each bypass
moves one coupling out of the place that is maintained and into a place that is not.

The cost is asymmetric. A bypass is cheap to write and invisible in review until the upgrade that breaks it. At that point it is the only call site
in the fleet that nobody knew about.

---

## 3. Resolving a gap

### 3a. The decision test

When the library does not do what is needed, answer these questions **in order**:

1. **Is it absent, or only not exposed?** A capability implemented internally but missing from the barrel is not a gap in the library's design. It
   is a one-line export, and it is upstream work (§3c).
2. **Would a second application need it?** If yes, it belongs upstream. Reusability is the library's whole purpose. Otherwise the second application
   will re-derive it.
3. **Is it domain-specific to this product?** If yes, it belongs here, in the layer [`APP_ARCHITECTURE.md`][aa-2] §2 names. It is not a
   workaround at all; it is application code.

**Only a "no" to every one of them leaves a genuine local workaround.** Such a workaround is rare enough to be worth writing down when it happens.

### 3b. Writing a local workaround

A local workaround is **one named module in the application's own layer**, not an inline patch at a call site. Requirements:

- **It has a name that says what it works around**, so a future reader can find it when the library gains the capability.
- **It is recorded in the application's `docs/`**, with the gap it covers. This record lets it be deleted rather than becoming permanent.
- **It wraps the library rather than replacing it.** A workaround that reimplements a whole capability to fix one property of it has forked the
  capability.

**A workaround is deleted the release after the library ships the real thing.** A workaround nobody removes is indistinguishable from a design.

### 3c. Upstreaming a change

An upstream request is easiest to accept when it arrives with:

- the **concrete call site** that needs it;
- the **signature** the application would use;
- the **namespace** the capability belongs in by the library's own placement rules.

**Do not upstream a change shaped by one application's convenience**, since every other consumer will then have to understand it. If the general
form is not obvious, say so and let the library decide the shape.

### 3d. What is never worked around locally

**A security or boundary surface is never patched locally.** CSRF verification, origin checking, header policy, session handling, input validation
and the fail-closed posture ([`BOUNDARIES.md`][b-5] §5) are the library's. A local variant is a control that no shared review, test suite
or upgrade path covers.

Where such a surface does not fit, that is an upstream conversation. Until it is resolved, the correct application behavior is to **refuse the
request**, not to route around the control.

---

## 4. Consuming a cross-repo change

### 4a. Verify against the library's published surface

**Verify every symbol name, signature, and subpath against the library's actual source before writing against it**, never against memory or a
documentation snippet in this repository.

Where the two repositories are developed together, the application's type-check proves that the pair agrees. **A green type-check on the
application is the evidence that a library change is consumable.** It is worth running before the library change is released rather than after.

### 4b. Never depend on an internal

<!-- rule:forge-consumption-internal-path --> **A symbol marked internal, a sealed namespace, or a module reachable only by a deep path is off
limits even when the import resolves.** These carry no compatibility promise. The library is explicitly free to move them without a version signal.

The same applies to _behavior_ that an internal happens to produce. Depending on the exact text of an internal error message, or on the ordering
of an unspecified iteration, is a dependency on an internal by another route.

### 4c. Upgrading the library

**The dependency is the released tarball by URL**, `https://pkg-forge.ysite.workers.dev/v<version>/y-core-forge-<version>.tgz`. It is the GitHub
Release asset that forge's `release` workflow packs with `bun pm pack`, relayed at the same path. So forge's `files` field decides what arrives,
and the lock carries its `sha512`.

<!-- rule:forge-consumption-no-codeload --> A `codeload.github.com` URL serves a git snapshot, which honors no manifest.

**A library upgrade is its own change, with nothing else in it.** Bundling an upgrade with a feature makes a bisect useless. When something
breaks, no commit isolates the cause, and the reviewer has to judge two unrelated risks at once.

The sequence is fixed:

1. **Bump the dependency alone** — the version in that URL — and run the full gate ([`TESTING.md`][t-6] §6).
2. **Fix only what the upgrade broke** — a renamed symbol, a changed signature, a moved subpath. Resist the adjacent cleanup the diff makes
   tempting.
3. **Delete any workaround the upgrade obsoletes** (§3b), naming it in the same commit message so the record of the gap closes with it.

**A type error surfaced by an upgrade is information, not an obstacle.**

<!-- rule:forge-consumption-upgrade-cast --> A cast converts a compile-time signal that the contract changed into a later runtime failure. It is
the single most common way an upgrade ships broken.

Where an upgrade cannot be taken, **say which symbol breaks and why**. That is the input §3c needs; a pinned version that nobody can explain is not.

---

## 5. Consuming the design tokens

### 5a. Components take roles, markup may take steps

The library publishes its color in two tiers, and they are for different callers:

| Tier | Shape | Who resolves it |
| --- | --- | --- |
| Semantic tokens | A role — the surface, the text on it, the border | Library components, and app markup meant to match them |
| The numbered scale | The steps a scheme declares, one per family | App markup only |

**A library component resolves only a semantic token, by the library's own governance, and an application never widens that.** So app markup that
reaches for a component's _same role_ is guaranteed to match it under any scheme, in either mode.

**Where the roles run out, the scale is the sanctioned answer** — not a literal, and not a component override that fights the role it just asked
for. A semantic layer names only the surfaces that a component set needs. Reaching a step for a band, a wash, or a section that no component
renders is therefore consuming the library as intended.

### 5b. Register a step, never inline one

<!-- rule:forge-consumption-inline-step --> A registered step is one decision in one file. An escape hatch repeats that decision at every call site,
and each copy is the same defect.

Registration gives the tier the properties that make it worth having:

- The utility composes with the class-merge that the components use. A step passed to a component override therefore replaces the role's value
  instead of racing it in the cascade.
- Opacity modifiers work, because the utility is a real color rather than a raw substitution.
- The step stays mode-correct without a dark-mode variant, since the scheme declares both branches of every step.

**An opacity modifier over a role is not a substitute for a step.** It composites one color in both modes; a step is two authored values. A tint
that reads correctly in one mode and washes out in the other is that substitution. The fix is the step, not a second modifier.

### 5c. What stays forbidden

<!-- rule:forge-consumption-color-literal --> Widening the palette narrows the excuse for a literal: it is now a value that exists outside both
tiers.

**Choose a step by the role it carries in the scale, never by how it looks.** A scheme documents which steps are surfaces, borders, solid fills and
text. Picking by eye rediscovers the problem that the semantic tier was built to end.

**Which steps a scheme declares, which are already spoken for by a semantic name, and how a step is registered in the local build are
implementation**, named in the application's own design documentation, never here.

[aa-2]: ./APP_ARCHITECTURE.md#2-the-layer-stack
[b]: ./BOUNDARIES.md
[b-5]: ./BOUNDARIES.md#5-security-dependencies-fail-closed
[cr-3a]: ./CODE_REVIEW.md#3a-tier-1--gated
[cr-3b]: ./CODE_REVIEW.md#3b-tier-2--pattern-sweep-with-triage
[cr-5a]: ../shared/CODE_RULES.md#5a-the-entire-permitted-budget
[t-6]: ./TESTING.md#6-the-verification-gate
[t-6a]: ./TESTING.md#6a-one-command-nested-tiers
