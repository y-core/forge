---
title: Forge Test Runners
description: "forge's test runners, its browser and workerd sets, the entity encoding map, forge's gate steps, and the rulings behind the testing namespace's fixtures."
audience: consumer
defers:
  - warden/canon/libs/TESTING.md
  - config/steps.config.ts
  - src/testing/README.md
  - warden/canon/libs/NAMESPACE_DESIGN.md
---

# Forge test runners

## 1. Each runner answers a different question

`bun test` proves what a function returns and what markup the server emits. The browser set (§1c) proves what a controller does to a keystroke. The
workerd set (§1f) proves how a deployed Worker decodes a request. No runner substitutes for another.

### 1b. Custom `bun:test` stub — no `bun-types`

<!-- rule:forge-no-bun-types --> The canon's reason is [`TESTING.md`](../warden/canon/libs/TESTING.md#1b-no-runtime-specific-type-package) §1b.
forge adds one: `bun-types` types `expect(actual?: never)`, so `expect(await response.json()).toEqual(…)` fails to typecheck. The stub,
`src/testing/bun.d.ts`, published types-only as `@y-core/forge/testing/bun`, is the list of what a suite may import from `bun:test`, `bun:sqlite`
and `bun`.

<!-- rule:forge-worker-no-node-globals --> A Worker has no `Bun`, `Buffer` or `process` to call, and an import is a local binding that a globals ban
does not see. `src/tooling/config/oxlint.base.json` owns where the ban is lifted.

<!-- rule:forge-bun-imported-not-global --> A call through the global `Bun` typechecks in an app that installs `bun-types` and fails in one that
does not. An import from `"bun"` types the same in both, because the stub's module merges with `bun-types`.

**An app references both stubs and copies neither**, so the fleet's suites type alike. A call that neither stub declares is a forge change
([`src/testing/README.md`](../src/testing/README.md#typing-node-and-bun-in-tests)).

### 1c. The browser set

**A `*.browser.ts` file runs in real Chromium under `bun run test:browser`**, at `push` and whole, because a step that starts a browser is
heavy ([`TESTING.md`](../warden/canon/libs/TESTING.md#6c-the-lines-between-the-tiers) §6c). `playwright.config.ts` owns discovery and projects. The
set runs the installed `playwright` binary under node ([`NAMESPACES.md`](NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt) §3c).

<!-- rule:forge-spec-no-local-browser --> forge, the workspace and the devctl Playwright containers are one environment, so a missing piece fails
loudly rather than falling back. Every app builds its projects through `@y-core/forge/tooling/playwright`
([`src/tooling/playwright/README.md`](../src/tooling/playwright/README.md)), so project names match the gate's rows.

**`validate-co-location` counts a `.browser.ts` as a module's test**, so `verify:review` can certify a module whose only test it did not run. Forge
accepts this, because demanding a second unit file would buy a fake one.

<!-- rule:forge-no-dom-shim --> The reasons are [`TESTING.md`](../warden/canon/libs/TESTING.md#1c-the-browser-set) §1c's. forge adds one: only the
workerd set (§1f) is evidence for how a deployed Worker decodes a request.

**A claim that depends on a Tailwind utility or on preflight mounts `withCompiledCss(html)`**, because `mount`'s `css` option serves stylesheets raw
and a utility resolves to nothing. A claim about a recipe's own selector belongs in a `bun test` that compiles the design system, as
`src/ui/assets/css/state-recipes.test.ts` does.

<!-- rule:forge-ua-pseudo-from-pixels --> Chromium answers `getComputedStyle` for a UA pseudo-element with the host element's style, so such a spec
passes whatever the pseudo-element did.

### 1d. Waiting on an htmx swap

**A case that acts after an htmx swap waits on `htmx:after:swap`, listened for on `document`.** It fires once the new markup is bound, and it
reaches `document` even when the swap removed its issuer. A poll on swapped attributes, or htmx 4's `htmx:after:settle`, returns while the markup is
still inert.

<!-- rule:forge-settle-timing-spec-only --> A production `defaultSettleDelay` tuned to one spec slows every app; `resume.browser.ts` is the pattern.

### 1f. The workerd set

**A spec under `tests/workerd/` runs forge inside workerd, under `bun run test:workerd`.** The default suite drives `app.request` under Bun, whose
`Request` is not workerd's, so it is green by construction wherever the two decode a body differently.

**Every runtime suite starts its Worker with wrangler's `createTestHarness`, under Playwright on node.** Under bun the harness never answers: Bun's
replacement for miniflare's `undici` drops the `cf` blob, so the proxy never forwards. Playwright is already forge's node runner (§1c).

**`serveWorker` is the one start for forge and its consumers**
([`src/testing/README.md`](../src/testing/README.md#running-a-suite-in-the-real-workers-runtime)). forge's Playwright wrapper,
`tests/workerd/harness.fixture.ts`, stays unpublished, because publishing it would make `@playwright/test` a forge peer.

**The set runs at `push`, whole, in the row `test:workerd:cross-engine` (§1g), and `test` does not reach `tests/workerd/`**, because a spec there
needs a runtime and `unit` runs on a machine with none.

<!-- rule:forge-workerd-binding-structural --> A Workers global binding type would pull `@cloudflare/workers-types` into a program that forge types
structurally.

### 1g. The cross-engine subset

**This subset runs on Firefox and WebKit in `test:workerd:cross-engine`, a `push` row**, so a push to `main` and a tag wait on it: forge
ships the UI an application signs off against there. For an application those engines run every spec
([`TESTING.md`](../warden/canon/apps/TESTING.md#6e-one-tier-per-moment) §6e).

**One `playwright test` runs the subset beside the workerd set (§1f), and Chromium keeps a row of its own**, because all four projects together
exceeded 85% of the memory limit. `playwright.config.ts` holds the worker limits; measure the time and the peak memory again before you raise one.

**A spec joins the subset when its assertion reads what the engine computes.** That covers layout and anchor placement, top-layer and popover
behavior, forced colors and UA styling, resolved color, no-script defaults, and focus heuristics. **It stays Chromium-only when a second engine
could tell it nothing or cannot run it**: forge's own DOM logic, CDP's virtual authenticator, or the accessibility tree.

**A journey whose session rides a `Secure` cookie serves https** (`serveWorker`'s `protocol: "https"`), because WebKit keeps no `Secure` cookie on
`http://localhost`. That is a harness setting, never a WebKit skip.

<!-- rule:forge-test-cross-engine-tag --> A block is judged by what its own assertions read, so one file may hold tagged and untagged blocks. **A
block the check flags wrongly is tagged, never excused**: an extra engine run costs time, and a missed one hides a defect. The check cannot tell an
engine's focus heuristic from forge moving focus, so a block reading `document.activeElement` is tagged.

**A skip on one engine names its cause.** A forge defect is filed as a `bug` task first, and the reason reads `"<task-id>: <symptom>"`. A missing
platform behavior is named, such as WebKit's absent forced-colors palette.

<!-- rule:forge-test-engine-skip-first --> A skip that opens the case runs none of its setup and keeps the case in that engine's list, where a
removed tag would drop it silently.

### 1h. Several Workers on `*.localhost` hosts

**Each Worker of a multi-Worker run gets its own `https://*.localhost:<port>` origin through `enableLocalOrigins`**, because cookies ignore ports
and a passkey RP ID cannot be an IP. **Workers that meet over the dev registry pass `registry: true`**, because the global registry keeps a killed
run's port. The wiring is in the [`tooling/playwright` README](../src/tooling/playwright/README.md#serving-several-workers-on-their-own-hosts).

## 2. Co-located test files

[`TESTING.md`](../warden/canon/libs/TESTING.md#2-co-located-test-files) §2 owns co-location; the browser set follows it under its own suffix (§1c).
A `types.ts` or `bin.ts` needs no test, and `validate-co-location` fails one that exports a callable. Any other exemption goes in
`config/exemptions.ts` with a reason.

### 2a. A spawn is injected, never module-mocked

<!-- rule:forge-test-spawn-injected --> Bun never restores a module mock, and the mock is process-wide, so it reaches whatever loads
`node:child_process` after the file and makes the outcome depend on load order.

## 3. Assertions on rendered markup

### 3a. The encoding map

The JSX renderer escapes every string child, static or interpolated. [`TESTING.md`](../warden/canon/libs/TESTING.md#3a-assert-the-escaped-form) §3a
defers to this map:

| Character | Escaped form |
| --- | --- |
| `'` (apostrophe) | `&#39;` |
| `&` (ampersand) | `&amp;` |
| `<` (less-than) | `&lt;` |
| `>` (greater-than) | `&gt;` |
| `"` in attributes | `&#34;` or `&quot;` |

The trusted bypass is a `SafeHtml` from `markSafeHtml`. A URL attribute is also sanitized
([`SECURITY_HARDENING.md`](SECURITY_HARDENING.md#2d-getnonce-and-automatic-url-sanitization) §2d).

### 3c. Render once, assert once

[`TESTING.md`](../warden/canon/libs/TESTING.md#3c-render-once-assert-once) §3c owns the rule; forge's helper is `render()`
([`src/testing/README.md`](../src/testing/README.md#asserting-rendered-markup)). **A `ui/core` component test file keeps one whole-element `toBe`,
and it is the HTML-escaping case**, because encoding is a property of the whole output. Every other case reads only its own attributes. This split
is a convention, not a lint.

### 3d. Assert the mechanism, not a redundant outcome

[`TESTING.md`](../warden/canon/libs/TESTING.md#3d-assert-the-mechanism-not-a-redundant-outcome) §3d owns the rule. **Instrument a page global after
`mount` and after `page.clock.install()`**: `setContent` discards every earlier window mutation, and only a wrapped clock timer stays under the
fast-forward.

### 3e. `forge/exact-markup-assertion` — the enforced form

`forge/exact-markup-assertion` enforces [`TESTING.md`](../warden/canon/libs/TESTING.md#3b-exact-match--never-substring-matching) §3b.
`src/tooling/lint/rules/exact-markup-assertion.ts` owns what it catches, and `.oxlintrc.json` owns which files it judges.

**It never reports an absence claim**, because "appears nowhere" is the one thing no exact match can state. **It reads one file**, so markup
arriving as a parameter or an import escapes it; the canon rule binds regardless.

**Suppress a site with `// eslint-disable-next-line forge/exact-markup-assertion`**, only for a closed-world coverage sweep whose
substring looks an item up rather than claiming where it landed.

## 5. Security test requirements

### 5a. Both pass and fail cases required

[`TESTING.md`](../warden/canon/libs/TESTING.md#5a-both-pass-and-fail-cases-required) §5a owns the requirement and the guard matrix. forge builds the
app under test as production does and drives it through `app.request`
([`src/testing/README.md`](../src/testing/README.md#driving-the-whole-app-through-a-route)).

## 6. The verification gate

[`TESTING.md`](../warden/canon/libs/TESTING.md#6-the-verification-gate) §6 owns the command, its tiers and the scoped-run rule.
`config/steps.config.ts` owns forge's step table and each step's tier ([`SOURCE_OF_TRUTH.md`](SOURCE_OF_TRUTH.md#2a-package-and-configuration-facts)
§2a).

<!-- rule:forge-gate-no-build-step --> A consumer runs forge as written, so a built artifact is one no consumer receives.

**forge's tag runs only `unit` on the remote, because a release is the wrong time to find a fault in the codebase.** The expensive suites run
locally, before the push: `forge release` refuses to tag a tree `verify:push` has not passed. After a pass on the commit it is cut from, a release
carries those suites over ([`BUILD_TOOLING.md`](BUILD_TOOLING.md#2a-createreleasecommand--automated-release-workflow) §2a). A tag that gets
past the push hook ([`BUILD_TOOLING.md`](BUILD_TOOLING.md#2j-the-checkout-and-the-amend-floor) §2j) may have met no runtime suite.

**A test that writes into the tree costs every later run a whole `unit`**, because a pass answers only for the bytes it was recorded on
([`TESTING.md`](../warden/canon/libs/TESTING.md#6e-what-the-runner-promises) §6e).

**The `inputs` of `config/steps.config.ts` hold the runner and the check code**, which no builder can derive, so under `--affected` a change to them
runs every step. A row whose reads no path list bounds stays undeclared and runs on every change.

<!-- rule:forge-doc-symbol-resolves --> A symbol a document names that resolves nowhere sends a reader to code that does not exist. The resolution
order is `src/tooling/gate/checks/doc-symbols.ts`'s.

<!-- rule:forge-gate-playwright-no-watches --> A spec reaches the app through the server it starts, not an import, so a hand-kept list can only drop
a run `--affected` would otherwise make.

<!-- rule:forge-test-leaves-no-temp --> A spec removes every temp directory it creates in an `afterAll`, so a bare run leaves none either.

<!-- rule:forge-gate-warning-fails-step --> A warning that passes the gate is a finding nobody is made to read
([`TESTING.md`](../warden/canon/libs/TESTING.md#6-the-verification-gate) §6). **forge reads this rule, and `TESTING.md` §6e's one-warning line, as
binding on lint steps only.** A project check's `warn` is a review prompt its author chose to print without blocking; a warning that must block is a
`fail`.

## 7. Testing namespace utilities (`@y-core/forge/testing`)

**Import fixtures from the barrel**: consumer test code sits outside the source tree, so
[`TESTING.md`](../warden/canon/libs/TESTING.md#2c-import-concrete-files-in-tests) §2c's concrete-file rule does not apply. §7f and §7i are the
exceptions, each a published subpath. [`src/testing/README.md`](../src/testing/README.md) teaches every fixture.

### 7a. The declared edge into `app` and `render/jsx`

`testing` is an integration namespace ([`NAMESPACES.md`](NAMESPACES.md#4b-integration-namespace-rules) §4b): its fixtures exist to drive the `app`
and `render/jsx` pipelines. **It is the one place forge source depends on the private `render/jsx` helper.** Its value edges into the
namespaces its fixtures stand in for let each fixture run the real code, so it cannot drift. `EDGES` and `EDGE_MODULES` in
`config/namespaces.ts` list and narrow them.

### 7b. In-memory fakes — each refuses what the platform refuses

<!-- rule:forge-testing-fake-not-mocked --> A fake implements the real structural contract, so interface drift breaks a test at compile time
([`TESTING.md`](../warden/canon/libs/TESTING.md#4a-fake-pattern--implement-the-interface) §4a).

**A fake refuses what the platform refuses**, because a fake that is green where the binding throws certifies code that fails on deploy.
`src/testing/fakes.test.ts` and `src/testing/back-channel.test.ts` pin each refusal. **Do not make a fake permissive to pass a test**: the failure
is what production would do.

<!-- rule:forge-testing-clock-not-sleep --> An expiry is judged against the injected clock, so a TTL test costs no wall-clock time.

### 7f. Subpaths that are not on the barrel

**`@y-core/forge/testing/snapshot`, `@y-core/forge/testing/harness` and `@y-core/forge/testing/d1` are off the barrel because they read node
modules.** A Worker-typed program cannot type them, so on the barrel they would break every suite importing `@y-core/forge/testing`.

**`@y-core/forge/testing/d1/bun` and `@y-core/forge/testing/auth-stores` are off the barrel because they import `bun:sqlite` and `bun:test`**, which
exist only under Bun.

**`@y-core/forge/testing/webauthn` and `@y-core/forge/testing/turnstile` are off the barrel because their types come from `@playwright/test`**, an
optional peer.

<!-- rule:forge-playwright-config-node-subpaths --> Node will not strip TypeScript under `node_modules`, and every subpath outside `forge.node`
ships as TypeScript. **So a fixture that a Playwright or workerd spec calls ships as a node bundle on a subpath of its own**, such as
`@y-core/forge/testing/markup` and `@y-core/forge/testing/zone` ([`NAMESPACES.md`](NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt)
§3c).

**`@y-core/forge/testing/node` declares the node surface those subpaths reach.** An app's build-time code takes its types from
`tsconfig.config.json` instead ([`CONFIG_BASELINE.md`](../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base) §1).

<!-- rule:forge-node-shim-own-program --> The shim's `node:*` modules resolve for every file its program includes, so a Worker file beside a
referencing suite could import `node:os` and typecheck. `tests/fixtures/workers-consumer/` holds both halves.

**`@y-core/forge/testing/d1` keeps a `workerd` condition that no Worker loads**, because `checkNodeExports` (`src/tooling/gate/checks/bundle.ts`)
holds every node bundle to one shape, and a carve-out for one subpath buys nothing.

**A node bundle is request-free: it throws `RequestFreeBundleError` on any read of a request's context.** Each `.node.mjs` holds its own copy of
forge's request keys, so it could read none of a request the source chain set up. A spec that serves a request imports the source.

<!-- rule:forge-testing-d1-shared-types --> `wrangler` is an optional peer, and an app on the bun path may not install it.

**No deployed code can reach these files, and that, not an exemption from Web APIs only, is what makes them legal.** `src/testing` is one of
`createDevBoundaryStep`'s `devOnlyDirs`. A new file that wants Node earns it through a boundary step, never through "it is only used in tests".

### 7i. The expected coverage set — `@y-core/forge/testing/coverage`

**`coverageComponents` is off the barrel because reading it imports every UI component barrel**, a cost wasted on a suite wanting one fake. The
set is a hand-kept list in `src/testing/coverage/components.ts`, and its test holds it equal to what the component barrels publish. So a
component forge adds fails forge's gate until it is listed, and then fails a consumer's catalog test until it is demonstrated.

### 7j. `ctx.storage.sql` queries have no budget

**The `db:queries` step judges D1 alone, so a query on a Durable Object's `ctx.storage.sql` passes the gate unseen.** That storage exists only
inside the object, which the step never starts, and the step records through a D1 binding it opens itself.
