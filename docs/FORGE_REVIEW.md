---
title: Forge Review Rulings
description: "What forge adds to the fleet review standard: its blocking invariants, the reasons behind its review patterns, its judgment items, its valid patterns and its lint rule set."
audience: internal
defers:
  - warden/canon/libs/CODE_REVIEW.md
---

# Forge review rulings

## 2. Invariants that block a merge

Each row blocks a merge in addition to [`CODE_REVIEW.md`](../warden/canon/libs/CODE_REVIEW.md) §2's invariants.

| Invariant | Owner |
| --- | --- |
| `valibot` is never imported outside the `validation` facade | [`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#3b-the-validation-facade) §3b (`code-rules-validation-facade`) |
| A state-changing route is covered by the app's CSRF policy | [`INPUT_VALIDATION.md`](INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes) §3a |
| No `icon` prop is typed as bare `ForgeIcon` or `ForgeIcon<string>` | §3b, held by `warden:check` |

## 3. Detection by tier

### 3b. Tier 2 — pattern sweep with triage

These reasons back forge's register patterns where the triage note alone does not explain the rule.

- <!-- rule:forge-ui-recipe-respelled --> A spelled-out focus ring or disabled paint stops tracking the recipe the day the recipe changes
  ([`UI_CLASS_COMPOSITION.md`](UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer) §1e).
- <!-- rule:forge-valibot-facade --> A test that imports valibot directly bypasses the facade as production code would, and will not follow a
  version bump ([`INPUT_VALIDATION.md`](INPUT_VALIDATION.md#1a-v-namespace--complete-valibot-re-export) §1a). The generated `.mjs` bundles import
  valibot from the consumer's install by design ([`NAMESPACES.md`](NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt) §3c).
- <!-- rule:forge-sibling-barrel-import --> The exemptions are
  [`NAMESPACE_DESIGN.md`](../warden/canon/libs/NAMESPACE_DESIGN.md#2c-granting-an-exemption) §2c's; a published-surface assertion importing a
  sibling barrel on purpose carries an `eslint-disable-next-line`.
- <!-- rule:forge-no-own-specifier --> The package specifier resolves through the export map to a namespace's barrel, so inside forge it is the
  sibling-barrel import under another spelling, with the same cycle risk. A string that emits the specifier into a generated module is no import.
- <!-- rule:forge-runtime-web-apis-only --> `src/tooling/` is the build-time container ([`NAMESPACES.md`](NAMESPACES.md#4a-leaf-namespace-rules)
  §4a), and the node-only `testing` modules are reached only through subpaths of their own
  ([`TEST_RUNNERS.md`](TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel) §7f). `validate-import-boundary` holds the import direction; this
  pattern catches a Node API used inside a runtime namespace with no import crossing a boundary.
- <!-- rule:forge-client-timer-cleared --> The disposer contract is [`UI_CLIENT_RUNTIME.md`](UI_CLIENT_RUNTIME.md#2d-the-disposer-contract) §2d's.
- <!-- rule:forge-substring-markup --> The fix is an exact match
  ([`TESTING.md`](../warden/canon/libs/TESTING.md#3b-exact-match--never-substring-matching) §3b).
- <!-- rule:forge-icon-prop-narrow --> `ForgeIcon<Name>`'s `name` prop is contravariant under `strictFunctionTypes`, so the narrow declaration is
  the permissive one: it accepts a narrow sheet and a wide one. The wide type rejects an app sheet and costs the consumer a cast or an empty
  `<use>`. A bare `ForgeIcon` does not compile, since `Name` has no default.
- <!-- rule:forge-remix-headers-facade --> `http` is the one namespace that wraps the package
  ([`NAMESPACES.md`](NAMESPACES.md#5d-http--responses-headers-and-paths) §5d).

### 3c. Tier 3 — judgment

[`CODE_REVIEW.md`](../warden/canon/libs/CODE_REVIEW.md) §3c's items apply. Forge narrows these:

- **Hardcoded secrets** are fatal in `src/*/config.ts`.
- **Facade intent** is read against [`FORGE_STRUCTURE.md`](FORGE_STRUCTURE.md#4a-re-export-rules-for-facade-namespaces) §4a.
- **Namespace classification** is read against [`NAMESPACES.md`](NAMESPACES.md#4b-integration-namespace-rules) §4b.
- **Guard placement:** an origin check or an address-keyed rate limit belongs in a chain guard group, and an identity or param check in the action's
  `middleware` ([`ROUTING_AND_MIDDLEWARE.md`](ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once) §3f).
- **Async lifetime** covers `executionCtx.waitUntil()` and `Logger.flush()`; a detached `void work().catch(…)` is the defect.
- **Prose that earns nothing** includes a README section named after an exported symbol, which no gate sees.
- **The unchecked a11y rule ids:** read every added or changed `.tsx` under `src/ui/` against each id that `warden rules` marks `review` or
  `guidance`. The table records why no command decides each one.

| Rule id | Why no command decides it |
| --- | --- |
| `forge-ui-accessible-name` | The name depends on the rendered subtree and on component internals a source scan cannot follow |
| `forge-ui-heading-order` | Order is a property of the rendered document; a composed section can correctly write `<h3>`s before its page's `<h2>` |
| `forge-ui-not-color-alone` | Turns on whether an icon and words also convey the state |
| `forge-ui-a11y-icon-plus-text` | Whether the layout has room for visible text is a fact about the design, not the markup |
| `forge-ui-a11y-label-element` | "The design has no room for a visible label" is a fact about the design, not the markup |
| `forge-ui-a11y-required-marker` | `Label`'s `required` prop already emits the marker, so no residual shape is left to match |
| `forge-ui-a11y-reduced-motion-pair` | Depends on whether the settled state is already the untransitioned default |
| `forge-ui-a11y-spinner-announces` | Scoped to "the region", a boundary source text does not delimit |
| `forge-ui-a11y-stepper-names-its-quantity` | The exception, one such pair per page, is a fact about the composed page |
| `forge-ui-a11y-spinbutton-home-end` | The exception turns on whether the control is built from non-input elements, which only the rendered control shows |

## 6. Valid patterns — do not flag

These extend [`CODE_REVIEW.md`](../warden/canon/libs/CODE_REVIEW.md) §6's table.

| Pattern | Why it is correct |
| --- | --- |
| `new Forge<Env>()` in a test | `Forge` has a public constructor; the no-bare-constructor rule targets config holders ([`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors) §1d) |
| `@y-core/forge/context` imported by a consumer | `context` is a public subpath |
| No `@y-core/forge/crypto/primitives` subpath | It never existed: `crypto/primitives` has no barrel ([`NAMESPACES.md`](NAMESPACES.md#3b-a-namespace-with-no-barrel-has-no-subpath) §3b) |
| `import { v } from "../validation/mod"` in forge source | Forge's one sanctioned barrel exemption ([`NAMESPACE_DESIGN.md`](../warden/canon/libs/NAMESPACE_DESIGN.md#2c-granting-an-exemption) §2c) |
| `node:fs` / `node:path` under `src/tooling/` or in `ui/assets/build` | Build-time code |
| `node:fs` / `node:path` in `src/ui/client/browser.fixture.ts` | Test infrastructure a `*.browser.ts` spec imports; a fixture is off every barrel and out of the tarball |
| `node:fs` / `node:path` in `src/testing/snapshot.ts`, `harness.ts` or `d1/*.ts` | A node-only module off the `./testing` barrel ([`TEST_RUNNERS.md`](TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel) §7f) |
| `createContextVar` inside forge source | The intended mechanism for a namespace's own accessors ([`ROUTING_AND_MIDDLEWARE.md`](ROUTING_AND_MIDDLEWARE.md#4a-createcontextvar-typed-accessor) §4a) |
| `sideEffects` entries in `package.json` | A deliberate bundler hint ([`UI_CLIENT_RUNTIME.md`](UI_CLIENT_RUNTIME.md#4-htmx-bundle-import) §4) |
| `ok`, `err`, `html`, `sql`, `cn`, `cva`, `jsx`, `jsxs` or `jsxDEV` not verb-first | The contract class ([`NAMESPACES.md`](NAMESPACES.md#5e-exported-factory-and-type-naming-convention) §5e, [`FORGE_ERRORS.md`](FORGE_ERRORS.md#1a-one-result-primitive-and-its-helpers) §1a) |
| A one-line TSDoc gloss on a member of an unexported type an export reaches | The gloss reaches a consumer's editor through the export ([`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5f-a-field-is-a-symbol) §5f) |
| A `page.evaluate` callback parameter repeating an outer name | The callback runs in the browser realm and cannot close over the Node binding, so the repeated name documents the marshaled argument (§7a) |
| `[--tone:var(--color-…)]` classes and `bg-(--tone)` reading them | The tone mechanism: `resolveToneClasses` sets the properties and a recipe reads them ([`UI_CLASS_COMPOSITION.md`](UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer) §1e) |
| `cursor-pointer` as a separate `cn` argument | A base-scope token that contends with `state-busy`'s `cursor: progress`, so it takes its own argument ([`UI_CLASS_COMPOSITION.md`](UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer) §1e) |
| `data-size` on `Avatar`, `Turnstile` or a field control | A presentational attribute, declared beside the state table ([`STATE_ATTRIBUTES.md`](STATE_ATTRIBUTES.md#2-presentational-attributes-are-declared-too) §2) |
| A `js:`-prefixed `hx-vals` / `hx-headers` left raw, or a bracketed `hx-trigger` filter written in markup | Ratified fail-open exceptions: developer authorship is the control ([`HTMX.md`](HTMX.md#7b-evaluated-htmx-attributes-run-as-script) §7b, [`BOUNDARIES.md`](../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception) §5c) |
| A `navbar:filters` event accepted from any script | Ratified fail-open: it repaints delivered items and decides no access ([`UI_CLIENT_RUNTIME.md`](UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention) §2b) |
| `ui/client/htmx` logging and carrying on when the `extensions` allowlist omits `forge-htmx` | Ratified fail-open ([`UI_CLIENT_RUNTIME.md`](UI_CLIENT_RUNTIME.md#4-htmx-bundle-import) §4, [`HTMX.md`](HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten) §7a) |
| An armed `mail.deliver` record holding recipients and content, a module-scope `createDevMailbox()` in `relax.dev.ts`, or an unguarded `GET /__dev/mail` | Ratified exceptions for an armed build, which is never deployed ([`NAMESPACES.md`](NAMESPACES.md#5o-services--clients-for-external-delivery-services) §5o) |
| A URL-valued `hx-*` attribute rendered verbatim beside an `href` collapsed to `"#"` | `"#"` is a live same-origin request once htmx fetches it; only a `js:` or `javascript:` URL is dropped ([`HTMX.md`](HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten) §7a) |
| A British spelling in a rule id or canon term, such as `forge-sql-delete-authorised` or `CATALOGUE.md` | A rule id is permanent and warden's vocabulary is a fleet decision ([`PLAIN_LANGUAGE.md`](../warden/canon/shared/PLAIN_LANGUAGE.md#11a-spelling-is-us-english) §11a) |
| A test that assigns `console.error`, `console.warn`, `console.info` or `console.log` to capture what the code under test reports | Bun has no scoped console spy; the pattern is correct when the original is restored in a `finally` or `afterEach`, so no other test sees the replacement |
| A one-line inline comment on a logging call that names the security invariant it keeps and cites the `docs/` or canon section holding the reason | A budgeted security _why_ ([`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5a-the-entire-permitted-budget) §5a): it states the invariant a "simplification" would break, in one line, and points at the home rather than restating it |
| A one-line note on a fixture table saying where its literals were captured, such as `storage/db/failure.test.ts` recording that the texts are what workerd D1 answered | A fixture note ([`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5d-tests-are-not-exempt) §5d): the literals do not show their provenance, and a reader would otherwise "correct" them to Cloudflare's documented wording |

## 7. The lint rule set

### 7a. Only `correctness` is enabled as a category

**`.oxlintrc.json` enables `correctness` and names every other rule individually**, because a category is a standing subscription to oxc's judgment.
Every consumer extends the shipped base, `@y-core/forge/tooling/oxlint.base.json`
([`CONFIG_BASELINE.md`](../warden/canon/apps/CONFIG_BASELINE.md#2a-the-shared-lint-base) §2a). `eslint/no-shadow`'s one sanctioned exception is
the `page.evaluate` case in §6.

### 7c. Why `jsx-a11y` is on, and its limits

**The plugin runs every rule under `correctness`, and a category is the right unit here.** Its rules are a fixed W3C vocabulary rather than a style
opinion.

**`prefer-tag-over-role` is off**, because it proposes `<output>` for `role="status"`, a substitution that changes the element's meaning.
`control-has-associated-label`, `tabindex-no-positive` and `aria-proptypes` are off for test files only, because those tests feed the linter's own
bad input.

**jsx-a11y is blind to what it cannot read as React intrinsics**:

| Blind spot | Why |
| --- | --- |
| `no-autofocus`, `no-access-key` | Match `autoFocus` / `accessKey`; forge writes the HTML spellings |
| `label-has-associated-control` | Checks label text, not association |
| `click-events-have-key-events` and the other interaction rules | Key on `onClick`, of which forge has none: behavior lives in `*.browser.ts` |
| Anything a consumer writes | `<Button>` and `<Field.Label>` are components, not intrinsics |

`settings["jsx-a11y"].attributes` is left out, because it changes no finding and an inert setting reads as coverage. **jsx-a11y owns ARIA vocabulary
validity on forge's own markup**, such as a misspelled `aria-labeledby`. Forge's published a11y rules are the design gate's, and the ids neither
proves are §3c's review items.

### 7d. A lint directive is spelled `eslint-`

<!-- rule:forge-lint-directive-eslint-spelling --> `bun lint` honors an `oxlint-` directive as a suppression but hands only the `eslint-` spelling
to plugins, so `forge/suppression-names-rule` never sees an `oxlint-` directive.
