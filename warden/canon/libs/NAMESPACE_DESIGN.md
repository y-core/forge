---
title: Namespace Design
description: "Barrel discipline and the export-star ban, the no-sibling-barrel rule, leaf-versus-integration classification, naming conventions, and when to add a namespace."
defers:
  - warden/canon/libs/LIBRARY_ARCHITECTURE.md
  - warden/canon/shared/CODE_RULES.md
  - package.json
---

# Namespace design

Each namespace's README, beside its barrel, says what the namespace does; no document restates it.

## 1. Barrel rules and export discipline

### 1a. One `mod.ts` barrel per namespace

A namespace has exactly one barrel, `mod.ts` at its root, and it is the only file `package.json` `exports` lists for that subpath. A symbol is
public only once the barrel exports it, and the barrel imports concrete files, never another barrel (§2).

<!-- rule:namespace-design-named-exports --> A star re-export hides what the barrel publishes (§1b).

The barrel is the namespace's published surface, not a convenience index for short import paths.

### 1b. Export star ban

`export * from`, `export * as ns from` and `export type * from` are all banned. Each leaks internal symbols and makes the public API ungreppable;
the value forms also risk cycles. Name what you export, types included.

### 1c. What the export gate proves

`checkExports`, the `validate-exports` step, enforces §1a–§1b; read the check, not a prose copy.

<!-- rule:namespace-design-sealed-barrel --> A barrel is valid when it is exported or explicitly sealed, never merely by existing.

## 2. No-sibling-barrel import rule

### 2a. The import guard

<!-- rule:namespace-design-no-sibling-barrel --> A lint rule holds the guard so it cannot erode one reviewed diff at a time, and lists its
exemptions by name rather than by pattern (§2c).

### 2b. Why sibling barrels are forbidden

Importing another namespace's barrel lets any later import in that barrel close a cycle that neither file names. A concrete import names one
module, so a reviewer sees exactly what was taken.

### 2c. Granting an exemption

Exempt a barrel only where the barrel _is_ the abstraction: a facade every consumer takes the same symbol from, or a sealed-internal utility several
namespaces need. Every exemption is a §3c foundational primitive, because closure is what makes its barrel safe to import anywhere. The
repository's `docs/` name the current exemptions.

## 3. Classifying a namespace as leaf or integration

Classify a namespace before adding code to it. The graph config declares the classification and every edge; prose keeps only why a classification
holds, since a second copy of a graph becomes an amendment once the two disagree.

### 3a. Leaf namespace rules

A **leaf** imports only its own directory, external packages, Web APIs and the §3c primitives, with no other cross-namespace import.

### 3b. Integration namespace rules

An **integration** namespace composes across namespaces, and declares every edge as source, target and kind. An undeclared import and a declared
edge no file makes are both defects. Imports of §3c primitives are not edges.

One value import anywhere makes the whole edge a value edge. Test files make no edges, since a fixture import is not a layering claim.

<!-- rule:namespace-design-type-edge --> A type-only edge creates no runtime cycle, but a rename still breaks it, and a namespace whose every
edge is type-only is integration all the same.

Namespaces may name each other only while one direction stays type-only; a value import both ways is a real cycle.

### 3c. Foundational primitives any namespace imports

A small, closed set of namespaces sits below the split, and importing one is no edge. Membership is a count, not taste: admit a namespace that
many others reach for independently.

<!-- rule:namespace-design-closed-primitives --> A primitive that imported a leaf would put every consumer of the primitive behind that leaf.

### 3d. Directories without a subpath are not namespaces

<!-- rule:namespace-design-subpath-namespace --> A subdirectory with no export entry is part of its parent, and its imports are the parent's
edges.

### 3e. Duplication across a leaf boundary

**Duplicated markup or constants across a leaf boundary are an accepted cost** where sharing would add an edge the graph rejects. The cost covers
copies that can drift only in appearance, such as two class strings over one design token. Duplicated behavior crosses the boundary as a declared
edge instead.

## 4. Exported symbol naming convention

### 4a. Factory and accessor verbs

`CODE_RULES.md` §1d owns the verbs, and `ERROR_HANDLING.md` §1a records the value constructors exempt from them. Any other exception is
recorded in the owning `docs/` document, or it breaks the `create*` rule.

### 4b. Option and shape type suffixes

| Suffix | Meaning | Examples |
| --- | --- | --- |
| `*Config` | Validated or resolved **data shape**, typically schema-backed | `MailerConfig`, `CacheConfig` |
| `*Options` | **Behavior configuration** passed to a factory or middleware | `RetryOptions`, `CompressionOptions` |
| `*Definition` | **Declarative handler or component shape** consumed by a builder | `EndpointDefinition`, `WidgetDefinition` |
| `*Descriptor` / `*Def` | Fine-grained declarative **member shapes** within a definition | `ColumnDescriptor`, `SlotDef` |

<!-- rule:namespace-design-behaviour-suffix --> `*Config` implies validated data, so a wrong suffix misleads a caller in a way the compiler cannot
catch.

## 5. When to add a new namespace

### 5a. Criteria for a new namespace

Add a namespace only when **all** of these hold:

- the feature is reusable across applications;
- it spans more than about three files;
- adding it to an existing leaf would make that leaf an integration namespace;
- its concern fits in five words.

The third test decides most cases.

### 5b. Checklist before merge

- [ ] Uses only Web APIs (`LIBRARY_ARCHITECTURE.md` §1d)
- [ ] Has co-located tests (`TESTING.md` §2a)
- [ ] Added to `package.json` `exports`, or to the sealed-internal allowlist
- [ ] Classified in the graph config, with every edge declared
- [ ] The export and graph gate steps pass
- [ ] Any governing document it gains lives in `docs/` (`AGENT_GUIDE.md` §5c)

### 5c. Countable triggers for extracting a namespace

A namespace has outgrown its concern when it crosses a count stated in advance:

- **a third variant of a builder or client family**: two is a pair, three is a category;
- **a symbol count** past which the barrel stops being scannable; add sub-barrels and keep the export path stable.

Count published entry points, not modules. A trigger that reads as ambiguous was stated in the wrong unit; fix the threshold.
