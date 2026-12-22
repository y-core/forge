---
title: The Lint Plugin and Rule Catalogs
description: "Forge's lint plugin of AST-anchored rules, and the modern-CSS catalog the gate reads."
audience: consumer
---

# `@y-core/forge/tooling/lint`

Use this subpath to give `bun lint` forge's rules under the `forge/` prefix, and to look up the platform-CSS rule
behind a gate finding.

```ts
import { lintPlugin, getModernCssRule } from "@y-core/forge/tooling/lint";
```

## Getting started

Name the plugin subpath in `.oxlintrc.json`, and turn on each rule you want; every rule is off until you name it:

```jsonc
{
  "plugins": ["eslint", "typescript", "unicorn", "oxc", "import", "promise", "jsx-a11y"],
  "jsPlugins": ["@y-core/forge/tooling/lint/plugin"],
  "rules": {
    "forge/color-token-only": "error",
    "forge/spacing-scale-only": "error",
    "forge/suppression-names-rule": "error",
  },
}
```

The subpath resolves to a committed bundle, so you run no bundling step of your own.

## Choosing which rules to turn on

Each rule is a file under `src/tooling/lint/rules/` named for its key, and its `meta.docs.description` says what it reports. A rule whose id
starts with `forge-ui-` enforces a design-corpus rule ([`UI_DESIGN_GUIDANCE.md`][udg-3] §3). `warden rules` prints every registered rule id
with its statement and the section that argues it.

`color-token-only` and `spacing-scale-only` hold your classes to the tokens forge's stylesheet defines, using the design scale that ships with
the plugin.

## Scoping a rule to part of the tree

To apply a rule to one part of the tree only, add an `overrides` entry:

```jsonc
{ "overrides": [{ "files": ["src/ui/core/*.tsx"], "rules": { "forge/optional-prop-undefined": "error" } }] }
```

`@y-core/forge/tooling/oxlint.base.json`, the base your `.oxlintrc.json` extends, already scopes some rules. It turns `sql-delete-authorized` on for
your runtime source, and lifts `import/no-default-export` and `import/no-namespace` for the files a runtime or tool loads by default. Read that file
for the globs. A Worker entry or a Playwright setup module at any other path needs an `overrides` entry of your own that turns
`import/no-default-export` off.

### Annotating a `DELETE`

`sql-delete-authorized` asks every `DELETE` in an app to name who authorized it. Annotate the line before its `sql` fragment with a non-empty
reason:

```ts
import { sql } from "@y-core/forge/storage/db";

// row-removal-authorized-by: session expiry, which the privacy notice states
await db.execute(sql`DELETE FROM sessions WHERE expires_at < ${now}`);
```

## Suppressing a finding

Name the rule in the directive, or `suppression-names-rule` reports it; a reason after ` -- ` is optional:

```ts
// eslint-disable-next-line forge/color-token-only -- brand lockup, fixed by the trademark guidelines
```

## Reading a platform-CSS rule

Look a rule up by the id a gate finding names. Its fields are documented on `ModernCssRule` in [`types.ts`](types.ts):

```ts
import { getModernCssRule } from "@y-core/forge/tooling/lint";

const rule = getModernCssRule("forge-ui-platform-aspect-ratio");
```

## See also

- [`@y-core/forge/tooling/gate`][gate-readme] — `validate-modern-css` and `validate-design-scale`, the steps that read the catalog
- [`UI_DESIGN_GUIDANCE.md`][udg-3] §3 — the rule-id scheme

[gate-readme]: ../gate/README.md
[udg-3]: ../../../docs/UI_DESIGN_GUIDANCE.md#3-rule-identifier-scheme
