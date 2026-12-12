---
title: The Lint Plugin and Rule Catalogs
description: "Forge's oxlint plugin of AST-anchored rules, and the modern-CSS catalog the gate reads."
audience: consumer
---

# `@y-core/forge/tooling/lint`

Name one subpath in `.oxlintrc.json` and oxlint gains forge's rules under the `forge/` prefix. The rules read the AST. A class list bound to a
module-scope const and passed by name is judged like an inline literal. A string const named `*_CLASS` or `*_CLASSES` is judged where it is
declared, as a complete class list.

The subpath also exports the modern-CSS catalog: plain data on each platform rule that the gate detects in a stylesheet.

```ts
import { lintPlugin, getModernCssRule } from "@y-core/forge/tooling/lint";
```

[`UI_DESIGN_GUIDANCE.md`][udg-3] §3 owns every rule id and its permanence. The register owns which mechanism detects each rule
([`SOURCE_OF_TRUTH.md`][sot-5] §5).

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
can load. `@y-core/forge/tooling/lint/plugin` exports the plugin as `lintPlugin` and as the default export, which oxlint reads.
`@y-core/forge/tooling/lint` exports it as `lintPlugin` only.

**Every rule is off until you name it.** The plugin registers the rules, and your config decides which ones run and at what severity.

---

## Choosing which rules to turn on

Each rule is a file under `src/tooling/lint/rules/`, named for its key, and its `meta.docs.description` says what it reports, save
`sql-text.ts`, which reads a `sql` template for the SQL rules, and `control-barrel.ts`, which names the bound controls. A rule whose id starts
with `forge-ui-` enforces a design-corpus rule (see [Reading the rule behind a finding](#reading-the-rule-behind-a-finding)). The other rules carry
rulings from elsewhere in forge's governance:

| Rule | Ruling or scope |
| --- | --- |
| `exact-markup-assertion` | [`TEST_RUNNERS.md`][tr-3e] §3e |
| `sql-explicit-transaction` | [`STORAGE_BINDINGS.md`][sb-1g] §1g, for runtime code |
| `type-import-external`, `type-import-separation` | The two halves of [`FORGE_STRUCTURE.md`][fs-8] §8 |
| `data-slot-before-spread` | The ordering half of the `data-slot` contract in [`UI_SSR_COMPONENTS.md`][usc-1c] §1c |
| `icon-shape-no-size` | [`UI_SSR_COMPONENTS.md`][usc-3c] §3c, for forge's own triggers |
| `sql-tag-called-directly` | [`STORAGE_BINDINGS.md`][sb-1b] §1b |
| `sql-in-loop` | [`STORAGE_BINDINGS.md`][sb-1h] §1h |
| `sql-delete-authorized` | [`STORAGE_BINDINGS.md`][sb-1g] §1g, for an app's runtime source (see [Scoping a rule](#scoping-a-rule-to-part-of-the-tree)) |
| `loader-no-header-mutation` | [`ROUTING_AND_MIDDLEWARE.md`][ram-5a] §5a |
| `vouched-message-env-key` | [`INPUT_VALIDATION.md`][iv-1b] §1b |
| `suite-nesting` | [`TESTING.md`][t-1a] §1a |
| `suppression-needs-reason` | Every rule, not only the design rules: it asks a live suppression to say why it is one |

The gate's `lint:types` row already fails a stale suppression, through `--report-unused-disable-directives-severity error`.

`color-token-only` and `spacing-scale-only` read forge's own design scale, which ships with the plugin, so they hold your classes to the tokens
forge's stylesheet defines ([`SOURCE_OF_TRUTH.md`][sot-2d] §2d).

---

## Scoping a rule to part of the tree

Some rules apply to one part of the tree only. To scope a rule to that part, add an `overrides` entry:

```jsonc
{ "overrides": [{ "files": ["src/ui/core/*.tsx"], "rules": { "forge/optional-prop-undefined": "error" } }] }
```

Forge's own `.oxlintrc.json` is a worked example of this scoping.

`sql-delete-authorized` makes every `DELETE` in an app name who authorized it. It reads no `REPLACE` and no `DROP`, though each removes rows
too. The shipped `@y-core/forge/tooling/oxlint.base.json` turns it on over `src/**/*.ts` and `src/**/*.tsx`, the app's runtime source, and off
again for a test, browser spec or fixture there. Forge does not turn it on for itself. Annotate each `DELETE` on the line before its `sql`
fragment:

```ts
import { sql } from "@y-core/forge/storage/db";

// row-removal-authorized-by: session expiry, which the privacy notice states
await db.execute(sql`DELETE FROM sessions WHERE expires_at < ${now}`);
```

The rule reads past a `WITH` clause to the statement that the clause feeds, and it reads every `;`-separated statement in a fragment, because D1
runs each of them. An empty annotation does not satisfy the rule.

The base also turns on `import/no-default-export` and `import/no-namespace` for every file, which hold [`CODE_RULES.md`][cr-7e] §7e's named
exports and the import-by-name rule of [`FORGE_STRUCTURE.md`][fs-11] §11. Your config modules, `config/*.config.ts` and `src/app/secrets.ts`
among them, export the name their `define*` helper's loader reads ([`CONFIG_BASELINE.md`][cb-6] §6), so the base lifts no default for them. It
lifts each rule only where an outside runtime or tool loads the file:

| Rule off | Files | Why |
| --- | --- | --- |
| `import/no-default-export` | `src/worker.ts` | The Worker entry wrangler's `main` names; the runtime reads its default |
| `import/no-default-export` | `tests/workerd/**/entry.ts`, `tests/workerd/**/worker.ts`, `tests/workerd/**/*.worker.ts` | The Worker entries `serveWorker`'s `entry` serves in place of `main` |
| `import/no-default-export` | `playwright.config.ts`, `tests/**/*.setup.ts`, `tests/**/*.teardown.ts` | Playwright's config, `globalSetup` and `globalTeardown`, which Playwright reads by default |
| `import/no-namespace` | `**/*.test.ts(x)`, `**/*.browser.ts(x)`, `**/*.fixture.ts(x)`, `tests/**` | A spec may read a module's whole surface, which is its subject |

A Worker entry or a Playwright setup module at any other path is yours to name in an `overrides` entry of your own:

```jsonc
{ "overrides": [{ "files": ["src/queue-worker.ts"], "rules": { "import/no-default-export": "off" } }] }
```

---

## Suppressing a finding

`suppression-needs-reason` reports a suppression that gives no reason. Append ` -- <reason>` to the directive:

```ts
// oxlint-disable-next-line forge/color-token-only -- brand lockup, fixed by the trademark guidelines
```

Name the rule rather than suppressing everything: the lint rule reports a directive that names no rule, and separately one that gives no reason.

---

## Reading the rule behind a finding

Every finding opens with the id of the rule it breaks, as `[forge-ui-color-token-only] …`. To read that rule's statement and the section that argues
it, run `warden rules`. It prints every registered id with its rationale section and its one-sentence statement.

---

## Reading a platform-CSS rule

Look a rule up by the id a finding names; its fields are documented on `ModernCssRule` in [`types.ts`](types.ts). A `fail` severity blocks the
gate, and a `warn` survives a passing step.

```ts
import { getModernCssRule } from "@y-core/forge/tooling/lint";

const rule = getModernCssRule("forge-ui-platform-aspect-ratio");
```

`getModernCssRule` resolves an id from either table: **a pattern the corpus already names is reported under the id it already has**, never under a
second one minted here. `MODERN_CSS_RULES` holds the minted ids, and `MODERN_CSS_CITED_RULES` holds the borrowed ones.

---

## See also

- [`@y-core/forge/tooling/gate`][gate-readme] — `validate-modern-css` and `validate-design-scale`, the steps that read the
  catalog and the generated scale
- [`UI_DESIGN_GUIDANCE.md`][udg-3] §3, §4 and §5 — the stable rule-id scheme, the anti-drift gate contract, and where a new design rule is written

[cb-6]: ../../../warden/canon/apps/CONFIG_BASELINE.md#6-config-modules-under-config
[cr-7e]: ../../../warden/canon/shared/CODE_RULES.md#7e-casing-prefixes-and-exports
[fs-11]: ../../../docs/FORGE_STRUCTURE.md#11-exports-are-named-and-imported-by-name
[fs-8]: ../../../docs/FORGE_STRUCTURE.md#8-type-declarations-live-in-typests
[gate-readme]: ../gate/README.md
[iv-1b]: ../../../docs/INPUT_VALIDATION.md#1b-vsafeparse-with-abortearly
[ram-5a]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#5a-loader--definepage-get-data-source
[sb-1b]: ../../../docs/STORAGE_BINDINGS.md#1b-sql-tagged-template-for-queries
[sb-1g]: ../../../docs/STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sb-1h]: ../../../docs/STORAGE_BINDINGS.md#1h-d1s-limits-and-long-lists
[sot-2d]: ../../../docs/SOURCE_OF_TRUTH.md#2d-ui-contracts-and-data-tables
[sot-5]: ../../../docs/SOURCE_OF_TRUTH.md#5-the-rule-register
[t-1a]: ../../../warden/canon/libs/TESTING.md#1a-use-the-runners-own-primitives
[tr-3e]: ../../../docs/TEST_RUNNERS.md#3e-forgeexact-markup-assertion--the-enforced-form
[udg-3]: ../../../docs/UI_DESIGN_GUIDANCE.md#3-rule-identifier-scheme
[usc-1c]: ../../../docs/UI_SSR_COMPONENTS.md#1c-button-and-the-aschild-invariant
[usc-3c]: ../../../docs/UI_SSR_COMPONENTS.md#3c-trigger-and-close-primitives-sm-button-box
