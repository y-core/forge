---
title: Code Review Standards
description: "How to review forge code: the blocking invariants, a detection command per rule, severity calibration, and the known false positives."
audience: internal
---

# Code review standards

> Owns what forge adds to the fleet's review standard: the invariants that block a forge merge, the command or `warden check` pattern that
> detects each, the reading a tier-3 judgment takes in forge, the forge patterns that look wrong and are correct, and why the oxlint rule set is
> as it is. Every detection item in §2–§3 is a `detect` command, a `warden check` pattern or a link to the document that owns the rule.
>
> Reader: whoever reviews a forge change — a person, or the `cc-reviewer` agent.
>
> Defers to: [`CODE_REVIEW.md`][cr] for the fleet's review standard — the workflow and green baseline ([`CODE_REVIEW.md`][cr-1] §1), the
> severity scale ([`CODE_REVIEW.md`][cr-4] §4) and the verification protocol ([`CODE_REVIEW.md`][cr-5] §5). This document adds to it and replaces
> none of it.

---

## 0. Quick Reference

- §2 Invariants that block a merge: the rows forge adds to the canon's set
- §3 Detection by tier: how each rule is checked
- §3a Tier 1 — gated: rules a gate step already proves
- §3b Tier 2 — pattern sweep with triage: `warden check`, and the rules its patterns hold
- §3c Tier 3 — judgment: what to read when no command can decide
- §6 Valid patterns — do not flag: correct code that looks wrong
- §7 The oxlint rule set: why `suspicious` is off and which of its rules are named individually
- §7a Why `categories.suspicious` is off: the default-deny, and the rules that dominate its volume
- §7b The two rules taken from it: what `preserve-caught-error` and `no-shadow` caught
- §7c Why `jsx-a11y` is on, and its limits: the one rule off, the written site suppressions, the named blind spots, and the
  vocabulary-versus-composition split

---

## 2. Invariants that block a merge

**The canon's blocking invariants apply here whole** ([`CODE_REVIEW.md`][cr] §2). The table below is only what forge adds, and any one of its rows
also blocks a merge regardless of severity argument.

| Invariant | Owner |
| --- | --- |
| `valibot` is never imported outside the `validation` facade | [`CODE_RULES.md`][cr-3b] §3b (`code-rules-validation-facade`) |
| A state-changing route is covered by the app's CSRF policy | [`INPUT_VALIDATION.md`][iv-3a] §3a |
| No `icon` prop is typed as bare `ForgeIcon` or `ForgeIcon<string>` | §3b, held by `warden:check` |

---

## 3. Detection by tier

### 3a. Tier 1 — gated

**A rule with a gate step is not a review item**: run the gate and read its output.

| Rule | detect |
| --- | --- |
| A barrel neither published nor sealed, the `export *` ban, export-map drift, `@public` symbols reaching their barrel | `bun run verify --only validate-exports` |
| Leaf/integration classification, undeclared cross-namespace imports, stale declared edges | `bun run verify --only validate-namespace-graph` |
| JSX pragma present and correct in every `.tsx` | `bun run verify --only validate-jsx` |
| A top-level browser spec block that reads an engine-computed value carries `{ tag: "@cross-engine" }` | `bun run verify --only validate-cross-engine-tags` |
| A literal `data-slot` written before a bare-identifier spread | `bun run verify --only lint:types` |
| Browser-only `ui/client` import reaching a Worker-executed `src/ui` file | `bun run verify --only validate-ssr-boundary` |
| No-sibling-barrel rule (oxlint `no-restricted-imports`) | `bun run verify --only lint:types` |
| Governing-doc import paths, numbering, references | `bun run verify --only validate-docs` |
| Tailwind `@source` coverage of every `src/ui/` directory | `bun run verify --only validate-css-sources` |
| Every corpus rule the lint plugin owns — `src/tooling/lint/rules/` is the list | `bun run verify --only lint:types` |
| The corpus against forge's API, and both rule registers against the plugin | `bun run verify --only validate-design` |
| ARIA vocabulary validity — attribute names, role names, value shapes | `bun run verify --only lint:types` |
| A pointer target under the absolute 28px Floor (`forge-ui-hit-target`) | `bun run test:browser src/ui/hit-target.browser.ts` |
| The comment budget ([`CODE_RULES.md`][cr-5a] §5a, [`CODE_RULES.md`][cr-5f] §5f), stylesheets included ([`FORGE_STRUCTURE.md`][fs-10] §10) | `bun run verify --only validate-comment-budget` |
| A default export the lint does not let off, and a namespace import outside tests ([`FORGE_STRUCTURE.md`][fs-11] §11) | `bun run verify --only lint:types` |
| An export no other module imports, beyond the baseline ([`FORGE_STRUCTURE.md`][fs-11a] §11a) | `bun run verify --only validate-unused-exports` |
| A barrel re-exporting a file it does not own, a symbol under two names or through two barrels, an unpublished barrel its importers skip ([`FORGE_STRUCTURE.md`][fs-11c] §11c) | `bun run verify --only validate-barrel-discipline` |
| A source file no declared entry point reaches, and an `unreachable-file` marker on a reached file ([`FORGE_STRUCTURE.md`][fs-11d] §11d) | `bun run verify --only validate-reachable-files` |
| Behavior of the changed unit | `bun test <path>` |

**If a Tier-1 check passes and you still believe the rule is violated, the check is wrong — fix the check, not the review.**

### 3b. Tier 2 — pattern sweep with triage

**Run `warden check` and read each hit against the triage it carries** ([`CODE_REVIEW.md`][cr] §3b). A `fail`
pattern already holds in the gate's `warden:check` step; a `warn` hit is a candidate, not a verdict.

- <!-- rule:forge-ui-recipe-respelled --> `forge-ui.css` publishes each recipe as an `@utility` — `focus-ring`, `state-disabled`, `state-invalid`,
  `state-busy`, `field-chrome` ([`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e).
- <!-- rule:forge-valibot-facade --> A test that imports valibot directly bypasses the facade exactly as production code would, and will not follow
  a version bump ([`INPUT_VALIDATION.md`][iv-1a] §1a). The generated `.mjs` bundles import valibot from the consumer's install by design
  ([`NAMESPACES.md`][n-3c] §3c), and a `validate-*-bundle` step holds each to its source.
- <!-- rule:forge-sibling-barrel-import --> The exemptions are [`NAMESPACE_DESIGN.md`][nd-2c] §2c's; a published-surface assertion importing a
  sibling barrel on purpose carries an `oxlint-disable-next-line` and its reason.
- <!-- rule:forge-no-own-specifier --> The package specifier resolves through the export map to a namespace's `mod.ts` barrel, so inside forge it is
  the sibling-barrel import under another spelling, with the same cycle risk. A string that emits the specifier into a generated module is not an
  import, and the lint reads only import declarations.
- <!-- rule:forge-runtime-web-apis-only --> `src/tooling/` is the build-time container, so membership is the exemption
  ([`NAMESPACES.md`][n-4a] §4a); the node-only `testing` modules are reached only through subpaths of their own
  ([`TEST_RUNNERS.md`][tr-7f] §7f, [`LIBRARY_ARCHITECTURE.md`][la-1e] §1e). `validate-import-boundary` holds the import direction; this
  pattern holds a Node API used inside a runtime namespace with no import crossing any boundary.
- <!-- rule:forge-client-timer-cleared --> The disposer contract is [`UI_CLIENT_RUNTIME.md`][ucr-2d] §2d's.
- <!-- rule:forge-substring-markup --> The fix is an exact match ([`TESTING.md`][t-3b] §3b).
- <!-- rule:forge-icon-prop-narrow --> `ForgeIcon<Name>`'s `name` prop is contravariant under `strictFunctionTypes`, so the narrow declaration is
  the permissive one: it accepts a narrow sheet and a wide one, while `ForgeIcon<string>` rejects an app sheet enumerating its own symbols and costs
  the consumer a cast or an empty `<use>`. A bare `ForgeIcon` does not compile, since `Name` has no default.
- <!-- rule:forge-remix-headers-facade --> `http` is the one namespace that wraps the package ([`NAMESPACES.md`][n-5d] §5d).

Restating-the-code and narration are not reachable by any command; they belong to §3c.

### 3c. Tier 3 — judgment

No command decides these. Read the named files and answer the named question.

**Hardcoded secrets.** Read every added constant and test fixture. _Does any string look like a key, token, or hex secret that is not obviously a
test value?_ A 64-char hex literal is fine in a test and fatal in `src/*/config.ts`.

**Fail-closed posture.** Read every new `if` around a security dependency. _When the binding, key, or header is absent, does the code return an
error — or continue?_ Silent continuation is the defect ([`BOUNDARIES.md`][b-5a] §5a).

**Facade intent.** Read the changed `mod.ts`. _Does a new export widen the surface beyond what a consumer needs, or leak a third-party type into
forge's signature?_ ([`FORGE_STRUCTURE.md`][fs-4a] §4a.)

**Namespace classification.** Read the new imports in the changed namespace. _Does this introduce a cross-namespace edge that the classification
does not declare?_ ([`NAMESPACES.md`][n-4b] §4b.)

**Guard placement.** Read the chain declaration and the controller, not the handler. _Is every origin check and address-keyed rate limit in a chain
guard group covering the route, every identity or param check in the action's `middleware` array, and none inline inside the handler?_ An origin
check or address-keyed limit on the route runs after the final CSRF verify; a route guarded by neither is the finding, an empty `middleware` array
under a covering group is not ([`ROUTING_AND_MIDDLEWARE.md`][ram-3f] §3f).

**Async lifetime.** Read every function whose returned promise reaches `executionCtx.waitUntil()` or `Logger.flush()`. _Does the returned promise
cover every piece of work the function started, or only the headline one?_ A `void work().catch(…)` branch is untracked, so the isolate can suspend
before it settles — the shape to look for is a probabilistic or opportunistic side task detached from the promise the caller awaits
([`LIBRARY_ARCHITECTURE.md`][la-6] §6).

**Prose that earns nothing.** Read every comment and every README paragraph in the diff. _Does this sentence say something the name, the type, the
signature, or a test does not?_ A per-field gloss, a per-symbol restatement, and a paragraph narrating how the code works are the same defect at
rising scale — §3a's step catches the first two by shape, never the last ([`CODE_RULES.md`][cr-5b] §5b, [`AGENT_GUIDE.md`][ag-6c] §6c). In a
README the shape to look for is a section named after an exported symbol: no gate sees it, and it is what a task-shaped README replaced. Where the
sentence asserts behavior, the question is sharper — _which test pins this?_ — and where none does, the finding is the missing assertion
([`CODE_RULES.md`][cr-5e] §5e).

**The unchecked a11y rule ids.** Read every added or changed `.tsx` under `src/ui/`. _Does the markup meet each of these ids, none of which any
gate step proves?_ The gated ids are §3a's. `warden rules` prints each id with its detector class, and an accessibility id marked `review` or
`guidance` is one of these. The table records why no command decides each one, so the reason is not re-derived. Their sentences are
[`floor.md`][floor] and [`reference/10-accessibility.md`][accessibility]; the corpus publishes them either way
([`UI_DESIGN_GUIDANCE.md`][udg-4a] §4a).

| Rule id | Why no command decides it |
| --- | --- |
| `forge-ui-accessible-name` | The name depends on the rendered subtree and on component internals a source scan cannot follow |
| `forge-ui-heading-order` | Order is a property of the rendered document, not of one file — a composed section can correctly write several `<h3>`s before the `<h2>` its page places above them |
| `forge-ui-not-color-alone` | Turns on whether an icon and words _also_ convey the state |
| `forge-ui-a11y-icon-plus-text` | The trigger is whether the layout has room for visible text, a fact about the design and not about the markup |
| `forge-ui-a11y-label-element` | The trigger is "the design has no room for a visible label", a fact about the design and not about the markup |
| `forge-ui-a11y-required-marker` | `Label`'s `required` prop already emits the marker, so no residual shape is left to match |
| `forge-ui-a11y-reduced-motion-pair` | Depends on whether the settled state is already the untransitioned default |
| `forge-ui-a11y-spinner-announces` | Scoped to "the region", a boundary source text does not delimit |
| `forge-ui-a11y-stepper-names-its-quantity` | The exception is "the page renders one such pair", a fact about the composed page and not about one file |
| `forge-ui-a11y-spinbutton-home-end` | The exception turns on whether the spinbutton is built from non-input elements, which only the rendered control shows |

---

## 6. Valid patterns — do not flag

These look wrong and are correct.

| Pattern | Why it is correct |
| --- | --- |
| `new Forge<Env>()` in a test | `Forge` is exported from `src/app/mod.ts` with a public constructor. The no-bare-constructor rule targets _config holders_ — [`CODE_RULES.md`][cr-1d] §1d |
| `@y-core/forge/context` imported by a consumer | `context` **is** a public subpath |
| A reference to `@y-core/forge/crypto/primitives` being absent | That subpath **never existed**. `crypto/primitives` has no barrel and no subpath — [`NAMESPACES.md`][n-3b] §3b |
| `import { v } from "../validation/mod"` in forge source | Forge's one sanctioned barrel exemption — [`NAMESPACE_DESIGN.md`][nd-2c] §2c |
| `*.test.ts` beside its source rather than in `tests/` | Co-location is the rule, not a lapse — [`TESTING.md`][t-2a] §2a |
| `node:fs` / `node:path` under `src/tooling/` or in `ui/assets/build` | Build-time tooling, exempt from Web-APIs-only — §3b |
| `node:fs` / `node:path` in `src/ui/client/browser.fixture.ts` | Test infrastructure a `*.browser.ts` spec imports, never a Worker; a `*.fixture.ts` is off every barrel and out of the tarball by convention |
| `node:fs` / `node:path` in `src/testing/snapshot.ts`, `src/testing/harness.ts` or `src/testing/d1/*.ts` | A node-only module of a mixed namespace: a fixture comparison reads the disk, a harness starts workerd and a local D1 runs under node, and each module is off the `./testing` barrel so no Worker-typed program can reach it — [`NAMESPACES.md`][n-4a] §4a, [`TEST_RUNNERS.md`][tr-7f] §7f |
| `export const X = "…"` at module scope | A constant is not mutable state — [`CODE_RULES.md`][cr-1c] §1c |
| A mutable module-scope `WeakMap` / `Map` cache in `ui/client` | Browser-only modules are exempt from the zero-global-state rule — [`CODE_RULES.md`][cr-1e] §1e. Keying on `Document` keeps it test-isolated without a reset export; the live instance is `announcers` in `src/ui/client/announce.ts` |
| `createContextVar` used inside forge source | It is the intended mechanism for a namespace's own accessors — [`ROUTING_AND_MIDDLEWARE.md`][ram-4a] §4a |
| `sideEffects` entries in `package.json` | A deliberate bundler hint — [`UI_CLIENT_RUNTIME.md`][ucr-4] §4 |
| A non-null assertion in a test file | Permitted by the `**/*.test.ts` oxlint override; the rule is `error` in production source |
| `ok` / `err` not verb-first | The contract class — [`NAMESPACES.md`][n-5e] §5e, [`FORGE_ERRORS.md`][fe-1a] §1a |
| `html`, `sql`, `cn`, `cva`, `jsx`, `jsxs` or `jsxDEV` not verb-first | The contract class: each keeps the name of the library it mirrors — [`NAMESPACES.md`][n-5e] §5e |
| `serveObject` returning a `Response`, not a `Result` | A ratified boundary exception — [`FORGE_ERRORS.md`][fe-5e] §5e |
| `Input` exported from both `ui/core` and `ui/controls` | Deliberate shadowing — [`NAMESPACES.md`][n-5b] §5b |
| `@public` / `@internal` on a TSDoc line | Machine-readable visibility markers, explicitly budgeted — [`CODE_RULES.md`][cr-5a] §5a |
| An inline comment of one or two lines carrying an external _why_ | The third budgeted form, subject to the conditions in [`CODE_RULES.md`][cr-5a] §5a |
| A one-line note on an adversarial test fixture | The one test-side addition to the budget — [`CODE_RULES.md`][cr-5d] §5d |
| A one-line TSDoc gloss on a member of an unexported type that an export reaches, such as a component's props type | A member is judged as a symbol of its holder, and the gloss reaches a consumer's editor through the export. `validate-comment-budget` refuses one only where no export reaches the holder — [`CODE_RULES.md`][cr-5f] §5f |
| A `page.evaluate` callback whose destructured parameter repeats an outer name | The callback runs in the browser realm and _cannot_ close over the Node-side binding; the repeated name is what documents the marshaled argument — §7b |
| `[--tone:var(--color-…)]` arbitrary-property classes, and `bg-(--tone)` reading them | The tone mechanism, not a stray arbitrary value: `resolveToneClasses` sets the properties and one recipe per appearance reads them — [`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e |
| `cursor-pointer` passed as a separate `cn` argument, outside the base literal | Not an untidy call: it is a base-scope token that contends with `state-busy`'s `cursor: progress`, so it takes an argument of its own. A state recipe such as `state-invalid` contends with nothing and belongs in the literal — [`UI_CLASS_COMPOSITION.md`][ucc-1e] §1e |
| `data-size` on `Avatar`, `Turnstile`, or a field control | A presentational attribute carrying a chosen value, not a state hook — it is declared beside the state table rather than in it — [`STATE_ATTRIBUTES.md`][sa-2] §2 |
| A `js:`-prefixed `hx-vals`/`hx-headers` left as a raw string | A ratified fail-open exception: a `js:` value is one htmx evaluates, so the control is that the value be developer-authored — [`HTMX.md`][h-7b] §7b, [`BOUNDARIES.md`][b-5c] §5c |
| A bracketed `hx-trigger` filter written in markup, which the renderer emits as written | A ratified fail-open exception: a filter written in markup, such as `click[ctrlKey]`, is developer authorship and a legitimate htmx feature, so the renderer keeps it. The control is developer authorship: a trigger built from request data goes through `createHxAttrs`, which drops any `trigger` containing `[`, never into a hand-written `hx-trigger` — [`HTMX.md`][h-7b] §7b, [`BOUNDARIES.md`][b-5c] §5c |
| A `navbar:filters` document event accepted from any script on the page | A ratified fail-open exception: `filters` repaints already-delivered items and never decides what a viewer may reach, so a forged event degrades presentation only — route guards are the enforcement point. The exception is written into [`UI_CLIENT_RUNTIME.md`][ucr-2b] §2b — [`BOUNDARIES.md`][b-5c] §5c |
| A `forge:auth-signin-popup` `{ kind: "signed-in" }` message accepted from any script on the app's origin | A ratified fail-open exception: the signal only closes a pending opener's dialog and reloads it or dispatches its outcome event. The session is set by the callback alone and every route still decides access through its guards, so a forged signal degrades presentation only. The exception is written into [`AUTH_CENTRAL.md`][ac-2a] §2a — [`BOUNDARIES.md`][b-5c] §5c |
| `ui/client/htmx` logging and carrying on when htmx's `extensions` allowlist leaves `forge-htmx` out | A ratified fail-open exception: `forge-htmx` is a layer under the renderer's removal of a `js:` request value, not the control, and a throw from a side-effect import would stop every module imported after it. Under enforced Trusted Types the unregistered policy fails closed. The exception is written into [`UI_CLIENT_RUNTIME.md`][ucr-4] §4 — [`HTMX.md`][h-7a] §7a, [`BOUNDARIES.md`][b-5c] §5c |
| An armed `mail.deliver` record from `createLoggingMailTransport` holding recipients, subject and content | A ratified exception to the no-PII-in-logs invariant: in an armed development build the record is the delivery. The exception is written into [`NAMESPACES.md`][n-5o] §5o — [`BOUNDARIES.md`][b-4a] §4a |
| A module-scope `createDevMailbox()` instance in an app's `relax.dev.ts` | A ratified exception to the no-module-state rule: the ring outlives the request so a later one reads the mail an earlier one sent, it records only in an armed build, and an armed build is never deployed. The exception is written into [`NAMESPACES.md`][n-5o] §5o — [`CODE_RULES.md`][cr-1a] §1a, and for the app [`WORKERS_PLATFORM.md`][wp-1b] §1b |
| `registerDevMailbox`'s `GET /__dev/mail` route mapped with no guard and no CSRF check | Deliberate: a safe-method read that changes nothing, mapped only in an armed build, so an unarmed app answers the path 404, and answering only a request bearing the configured token. The exception is written into [`NAMESPACES.md`][n-5o] §5o — [`BOUNDARIES.md`][b-2b] §2b |
| A URL-valued `hx-*` attribute rendered verbatim beside an `href` collapsed to `"#"` | Deliberate: `sanitizeUrl`'s `"#"` is a live same-origin request once htmx fetches it, so sanitizing converts a refusal into a silent wrong request. Only a `js:` or `javascript:` request URL is touched, and it is dropped — [`HTMX.md`][h-7a] §7a |
| A British spelling in a rule id or a canon-named term: `forge-sql-delete-authorised`, `namespace-design-behaviour-suffix`, `warden catalogue` and `CATALOGUE.md` | Not drift from [`PLAIN_LANGUAGE.md`][pl-11a] §11a, which keeps a name in code format as the code spells it and names `warden catalogue` itself. A rule id is permanent ([`AGENT_GUIDE.md`][ag-8] §8), and the canon's ids and warden's vocabulary are fleet decisions, so renaming any of them is a change to the canon rather than to forge |

---

## 7. The oxlint rule set

### 7a. Why `categories.suspicious` is off

`.oxlintrc.json` enables `correctness` as a category and names every other rule individually — a deliberate default-deny.

**A category is a standing subscription to oxc's editorial judgment.** Every consumer's `.oxlintrc.json` extends the shipped base,
`@y-core/forge/tooling/oxlint.base.json` ([`CONFIG_BASELINE.md`][cb-2a] §2a), so a category the base enables reaches every consumer app. A rule that
oxc moved into `suspicious` would fail each of their gates on the next install, with no changelog entry of forge's own. Naming rules individually
makes an oxlint upgrade inert until someone reads its changelog and chooses.

**It buys no Biome parity, and its volume says nothing about this codebase.** Most of it comes from rules that collide with forge's own design:

| Rule | Why it is wrong here |
| --- | --- |
| `unicorn/consistent-function-scoping` | Its hits are mostly test helpers declared inside a `describe` — the co-location idiom [`TESTING.md`][t-2a] §2a mandates |
| `unicorn/no-array-sort` | Nudges `toSorted()`, but many sites are `[...map.keys()].sort()` — already a fresh array, so the rewrite copies twice |
| `eslint/no-underscore-dangle` | Flags the `__env` / `__flag` config _wire-format_ keys and valibot's `null_`; "fixing" them breaks consumer config files |
| `import/no-unassigned-import` | Flags exactly the paths listed in `package.json` `sideEffects` (§6) |

The rest of the category's hits are mostly false positives.

### 7b. The two rules taken from it

| Rule | What it caught |
| --- | --- |
| `eslint/preserve-caught-error` | One site rethrowing with the message interpolated and no `cause`, discarding the original stack |
| `eslint/no-shadow` | Locals shadowing an imported or same-module symbol the file also calls — `err` from `result` inside a `catch` in `csrf.ts` |

`no-shadow`'s only sanctioned exception is the cross-realm `page.evaluate` case in §6.

**oxlint runs once, as `lint:types`, type-aware rules included** — see [`TEST_RUNNERS.md`][tr-6] §6 for which tier that step runs from.

### 7c. Why `jsx-a11y` is on, and its limits

The plugin is enabled and every rule it ships runs under `correctness`. Measured over `src/` and `config/` before adoption, it found **no real
defect**: its findings were correct ARIA the rules mis-advise and adversarial markup in test fixtures.

**Unlike §7a's default-deny, a category is the right unit here, although its reach is the same.** The shipped base enables the `jsx-a11y`
plugin under `correctness`, so an oxc change to `jsx-a11y` reaches every consumer through `@y-core/forge/tooling/oxlint.base.json` (§7a).
Against that, the plugin's rules are a fixed W3C vocabulary rather than a style opinion, and their only cost is the written suppressions below.

**One rule is off.** `prefer-tag-over-role` proposes `<output>` for `role="status"` and `address, details, fieldset, hgroup, optgroup` for
`role="group"` — substitutions that change the element's meaning. It is off rather than suppressed per-site because it is the one rule that
_recurs_: every future correct `role="status"` would owe a fresh suppression. A further set is off for `*.test.{ts,tsx}` only —
`control-has-associated-label`, `tabindex-no-positive`, `aria-proptypes` — because feeding a linter's own bad input is what those tests are for
([`TESTING.md`][t]).

**Every written suppression is load-bearing**, and proven so by `report-unused-disable-directives-severity error` on `createTypeAwareLintStep`.
`rg "oxlint-disable-next-line jsx-a11y/" src/` lists them, and each directive states its reason after `--`. Directives are honored both in JSX
attribute position and inside a `{/* … */}` container.

**What it is blind to.** jsx-a11y is a React-ecosystem checker reading React prop spellings and lowercase intrinsics:

| Blind spot | Why |
| --- | --- |
| `no-autofocus`, `no-access-key` | Match `autoFocus` / `accessKey`; forge writes the HTML spellings |
| `label-has-associated-control` | Checks label _text_, not association |
| `click-events-have-key-events` and the other interaction rules | Key on `onClick` / `onMouseOver`, of which forge has none: behavior lives in `*.browser.ts` |
| Anything a consumer writes | `<Button>`, `<Field.Label>` are components, not intrinsics |

`settings["jsx-a11y"].attributes` was probed and **left out**: with and without `{ "for": ["for", "htmlFor"] }` the finding count is identical,
including on a deliberately broken label. An inert setting reads as coverage that is not there.

**The division of labor that follows.** jsx-a11y owns ARIA _vocabulary validity_ on forge's own intrinsic markup — a typo'd `aria-labeledby`, an
invalid role string, a malformed value. Forge's own published a11y rules are the design gate's, over the composition jsx-a11y cannot read (§3a);
`validate-contrast` and `validate-faded-text` hold `forge-ui-contrast-floor`. Neither tool substitutes for the other, and no imported rule set
closes the gap between forge's published a11y ids and its checked ones — the ids that gap still contains are owned as review items in §3c.

[ac-2a]: ./AUTH_CENTRAL.md#2a-a-sign-in-may-run-in-a-popup
[accessibility]: ../src/ui/design/reference/10-accessibility.md
[ag-6c]: ../warden/canon/shared/AGENT_GUIDE.md#6c-decisions-versus-usage--the-readme-boundary
[ag-8]: ../warden/canon/shared/AGENT_GUIDE.md#8-single-home-rule-and-the-source-of-truth-register
[b-2b]: ../warden/canon/apps/BOUNDARIES.md#2b-guards-are-declared-never-inline
[b-4a]: ../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[b-5a]: ../warden/canon/libs/BOUNDARIES.md#5a-fail-closed-on-missing-critical-context
[b-5c]: ../warden/canon/libs/BOUNDARIES.md#5c-recording-a-fail-open-exception
[cb-2a]: ../warden/canon/apps/CONFIG_BASELINE.md#2a-the-shared-oxlint-base
[cr]: ../warden/canon/libs/CODE_REVIEW.md
[cr-1]: ../warden/canon/libs/CODE_REVIEW.md#1-how-a-review-proceeds
[cr-1a]: ../warden/canon/shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[cr-1c]: ../warden/canon/shared/CODE_RULES.md#1c-constants-are-acceptable
[cr-1d]: ../warden/canon/shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors
[cr-1e]: ../warden/canon/shared/CODE_RULES.md#1e-browser-only-modules-are-exempt
[cr-3b]: ../warden/canon/shared/CODE_RULES.md#3b-the-validation-facade
[cr-4]: ../warden/canon/libs/CODE_REVIEW.md#4-calibrating-a-findings-severity
[cr-5]: ../warden/canon/libs/CODE_REVIEW.md#5-verify-a-finding-by-disproving-it
[cr-5a]: ../warden/canon/shared/CODE_RULES.md#5a-the-entire-permitted-budget
[cr-5b]: ../warden/canon/shared/CODE_RULES.md#5b-comments-forbidden-in-every-touched-file
[cr-5d]: ../warden/canon/shared/CODE_RULES.md#5d-tests-are-not-exempt
[cr-5e]: ../warden/canon/shared/CODE_RULES.md#5e-a-behavioral-claim-is-an-assertion
[cr-5f]: ../warden/canon/shared/CODE_RULES.md#5f-a-field-is-a-symbol
[fe-1a]: ./FORGE_ERRORS.md#1a-one-result-primitive-and-its-helpers
[fe-5e]: ./FORGE_ERRORS.md#5e-startup-invariants--env-validation-and-binding-resolvers-throw
[floor]: ../src/ui/design/floor.md
[fs-10]: ./FORGE_STRUCTURE.md#10-stylesheets-take-the-source-comment-forms
[fs-11]: ./FORGE_STRUCTURE.md#11-exports-are-named-and-imported-by-name
[fs-11a]: ./FORGE_STRUCTURE.md#11a-an-unused-export-fails-the-gate
[fs-11c]: ./FORGE_STRUCTURE.md#11c-a-barrel-re-exports-only-its-own-files
[fs-11d]: ./FORGE_STRUCTURE.md#11d-a-file-no-entry-point-reaches-fails
[fs-4a]: ./FORGE_STRUCTURE.md#4a-re-export-rules-for-facade-namespaces
[h-7a]: ./HTMX.md#7a-url-valued-hx-attributes-are-never-rewritten
[h-7b]: ./HTMX.md#7b-evaluated-htmx-attributes-run-as-script
[iv-1a]: ./INPUT_VALIDATION.md#1a-v-namespace--complete-valibot-re-export
[iv-3a]: ./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[la-1e]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability
[la-6]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#6-cloudflare-workers-runtime-model
[n-3b]: ./NAMESPACES.md#3b-a-namespace-with-no-barrel-has-no-subpath
[n-3c]: ./NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-4a]: ./NAMESPACES.md#4a-leaf-namespace-rules
[n-4b]: ./NAMESPACES.md#4b-integration-namespace-rules
[n-5b]: ./NAMESPACES.md#5b-uicore--ssr-components-only
[n-5d]: ./NAMESPACES.md#5d-http--responses-headers-and-paths
[n-5e]: ./NAMESPACES.md#5e-exported-factory-and-type-naming-convention
[n-5o]: ./NAMESPACES.md#5o-services--clients-for-external-delivery-services
[nd-2c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2c-granting-an-exemption
[pl-11a]: ../warden/canon/shared/PLAIN_LANGUAGE.md#11a-spelling-is-us-english
[ram-3f]: ./ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once
[ram-4a]: ./ROUTING_AND_MIDDLEWARE.md#4a-createcontextvar-typed-accessor
[sa-2]: ./STATE_ATTRIBUTES.md#2-presentational-attributes-are-declared-too
[t]: ../warden/canon/libs/TESTING.md
[t-2a]: ../warden/canon/libs/TESTING.md#2a-test-file-selection-and-naming
[t-3b]: ../warden/canon/libs/TESTING.md#3b-exact-match--never-substring-matching
[tr-6]: ./TEST_RUNNERS.md#6-the-verification-gate
[tr-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[ucc-1e]: ./UI_CLASS_COMPOSITION.md#1e-the-utility-recipe-layer
[ucr-2b]: ./UI_CLIENT_RUNTIME.md#2b-theme-controller-and-fouc-prevention
[ucr-2d]: ./UI_CLIENT_RUNTIME.md#2d-the-disposer-contract
[ucr-4]: ./UI_CLIENT_RUNTIME.md#4-htmx-bundle-import
[udg-4a]: ./UI_DESIGN_GUIDANCE.md#4a-gate-enforcement-across-both-tiers
[wp-1b]: ../warden/canon/apps/WORKERS_PLATFORM.md#1b-safe-and-unsafe-module-scope
