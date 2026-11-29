---
title: The Lint Plugin and Rule Catalogs
description: "Forge's oxlint plugin of AST-anchored rules, and the modern-CSS catalog the gate reads."
audience: internal
---

# `@y-core/forge/tooling/lint`

Name one subpath in `.oxlintrc.json` and oxlint gains forge's rules under the `forge/` prefix. The rules read the AST. A class list bound to a
module-scope const and passed by name is judged like an inline literal. A string const named `*_CLASS` or `*_CLASSES` is judged where it is
declared, as a complete class list.

The subpath also exports the modern-CSS catalog: plain data on each platform rule that the gate detects in a stylesheet.

**A leaf namespace.** It imports nothing from another forge namespace and imports no Node built-in. oxlint loads the plugin, and the catalog is
data.

```ts
import { lintPlugin, modernCssRule } from "@y-core/forge/tooling/lint";
```

[`UI_DESIGN_GUIDANCE.md`][udg-3] §3 owns every rule id and its permanence. The register owns which mechanism detects each rule
([`SOURCE_OF_TRUTH.md`][sot-5] §5). This file teaches use.

---

## Getting started

```jsonc
{
  "plugins": ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "jsx-a11y"],
  "jsPlugins": ["@y-core/forge/tooling/lint/plugin"],
  "rules": {
    "forge/color-token-only": "error",
    "forge/spacing-scale-only": "error",
    "forge/suppression-needs-reason": "error",
  },
}
```

That subpath is the whole installation: you run no bundling step and no `esbuild` of your own. It resolves to a committed bundle, which a consumer
can load. Both `@y-core/forge/tooling/lint` and `@y-core/forge/tooling/lint/plugin` export the plugin as `lintPlugin` and as the default export.
oxlint reads the default.

**Every rule is off until you name it.** The plugin registers the rules, and your config decides which ones run and at what severity. The
`forge/` prefix comes from `meta.name`, which is `"forge"`.

---

## Choosing which rules to turn on

Each rule is a file under `src/tooling/lint/rules/`, named for its key, and its `meta.docs.description` says what it reports. A rule whose id starts
with `forge-ui-` enforces a design-corpus rule (see [Reading the rule behind a finding](#reading-the-rule-behind-a-finding)). The other rules carry
rulings from elsewhere in forge's governance:

| Rule | Ruling or scope |
| --- | --- |
| `exact-markup-assertion` | [`TEST_RUNNERS.md`][testing-3e] §3e |
| `sql-explicit-transaction` | [`STORAGE_BINDINGS.md`][sb-1g] §1g, for runtime code |
| `type-import-external`, `type-import-separation` | The two halves of [`FORGE_STRUCTURE.md`][la-8] §8 |
| `data-slot-before-spread` | The ordering half of the `data-slot` contract in [`UI_SSR_COMPONENTS.md`][ssr-1c] §1c |
| `suppression-needs-reason` | Every rule, not only the design rules: it asks a live suppression to say why it is one |

`oxlint --type-aware` already fails a stale suppression.

`color-token-only` and `spacing-scale-only` read their vocabularies from `src/tooling/lint/data/design-scale.ts`, a generated file. Regenerate it
with `bun run gen:design-scale`. If the file drifts from the compiled stylesheet, the gate's `validate-design-scale` step fails.

---

## Scoping a rule to part of the tree

Some rules apply to one part of the tree only. To scope a rule to that part, add an `overrides` entry:

```jsonc
{ "overrides": [{ "files": ["src/ui/core/*.tsx"], "rules": { "forge/optional-prop-undefined": "error" } }] }
```

Forge's own `.oxlintrc.json` is a worked example of this scoping.

`sql-delete-authorised` is opt-in, and forge does not turn it on for itself. To make every row removal in an app name who authorised it, enable the
rule over the app's runtime source. Then annotate each `DELETE` on the line before its `sql` fragment:

```jsonc
{ "overrides": [{ "files": ["src/**/*.ts"], "rules": { "forge/sql-delete-authorised": "error" } }] }
```

```ts
import { sql } from "@y-core/forge/storage/db";

// row-removal-authorised-by: session expiry, which the privacy notice states
await db.execute(sql`DELETE FROM sessions WHERE expires_at < ${now}`);
```

The rule reads past a `WITH` clause to the statement that the clause feeds. An empty annotation does not satisfy the rule.

---

## Suppressing a finding

`suppression-needs-reason` reports a suppression that gives no reason. Append ` -- <reason>` to the directive:

```ts
// oxlint-disable-next-line forge/color-token-only -- brand lockup, fixed by the trademark guidelines
```

Name the rule rather than suppressing everything: the register rule `forge-suppression-needs-reason` asks for both the rule names and the reason.
The lint rule checks the reason only, so it reports a bare `oxlint-disable` with no rule names only when that directive also gives no reason. A
blanket directive reads as an exemption that nobody can judge later.

---

## Reading the rule behind a finding

Every finding opens with the id of the rule it breaks, as `[forge-ui-color-token-only] …`. To read that rule's statement and the section that argues
it, run `warden rules`. It prints every registered id with its rationale section and its one-sentence statement.

---

## Reading a platform-CSS rule

For each rule, the modern-CSS catalog records what the check knows beyond detection: how detectable the rule is, whether it blocks, the platform
feature that replaces the pattern, and what a human confirms before taking the replacement:

```ts
import { modernCssRule } from "@y-core/forge/tooling/lint";

const rule = modernCssRule("forge-ui-platform-aspect-ratio");
rule.tier; // "A" — textual detection; "B" and "C" need rendered behaviour
rule.severity; // "fail" blocks the gate, "warn" survives a passing step
rule.replacement; // "aspect-ratio"
rule.verify; // what to confirm by hand before taking it
```

`modernCssRule` resolves an id from either table: **a pattern the corpus already names is reported under the id it already has**, never under a
second one minted here. `MODERN_CSS_RULES` holds the minted ids, and `MODERN_CSS_CITED_RULES` holds the borrowed ones.

---

## Working on the plugin inside forge

Forge loads the plugin from its source, `./src/tooling/lint/mod.ts`. A consumer loads the bundle because Node refuses to strip types from a file
under `node_modules` ([`NAMESPACES.md`][ns-3c] §3c). Forge has no copy of itself under `node_modules`, so a rule edit takes effect with nothing
regenerated.

`plugin.node.mjs`, the file that a consumer loads, is generated (`forge-node-bundle-generated`). Run `bun run gen:bundles` in the same commit as
any rule change. If a rule change leaves the bundle stale, the gate's `validate-tooling-lint-plugin-bundle` step re-bundles the source and fails
on the drift.

**Every import the plugin reaches spells its `.ts` extension** ([`BUILD_TOOLING.md`][bt-2n] §2n). oxlint loads the source through Node's ESM
resolver, which does not resolve an extensionless specifier; `tsconfig.json` sets `allowImportingTsExtensions` for this reason.

---

## See also

- [`@y-core/forge/tooling/gate`][gate-readme] — `validate-modern-css` and `validate-design-scale`, the steps that read the
  catalog and the generated scale
- [`UI_DESIGN_GUIDANCE.md`][udg-3] §3, §4 and §5 — the stable rule-id scheme, the anti-drift gate contract, and where a new design rule is written

[bt-2n]: ../../../docs/BUILD_TOOLING.md#2n-a-node-reached-export-is-declared-under-forgenode
[gate-readme]: ../gate/README.md
[la-8]: ../../../docs/FORGE_STRUCTURE.md#8-type-declarations-live-in-typests
[ns-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[sb-1g]: ../../../docs/STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sot-5]: ../../../docs/SOURCE_OF_TRUTH.md#5-the-rule-register
[ssr-1c]: ../../../docs/UI_SSR_COMPONENTS.md#1c-button-and-the-aschild-invariant
[testing-3e]: ../../../docs/TEST_RUNNERS.md#3e-forgeexact-markup-assertion--the-enforced-form
[udg-3]: ../../../docs/UI_DESIGN_GUIDANCE.md#3-rule-identifier-scheme
