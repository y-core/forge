---
title: Testing Discipline
description: "forge's test runners, its browser and workerd sets, the entity encoding map, the security matrix coverage map, and the testing namespace fixtures."
audience: consumer
---

# Testing discipline

> Owns how forge applies the canon's testing rules to its own suites and to the apps that use it: the runners and their type stubs, the browser,
> workerd and cross-engine sets, the entity map forge's renderer produces, the test that covers each security-matrix row, forge's gate steps, and
> the rulings behind the `testing` namespace's fixtures.
>
> Reader: a developer or agent who writes or reviews a test in forge or in an app that uses it.
>
> Defers to: [`TESTING.md`][t] for the testing rules themselves — placement, exact-match assertions, fakes over mocks, the security cases and the
> gate's tiers; `config/steps.config.ts` for the gate's step list; [`src/testing/README.md`][testing-readme] for how to use each fixture;
> [`NAMESPACE_DESIGN.md`][nd-1c] §1c for what `validate-exports` proves.

---

## 0. Quick Reference

- §1 Each runner answers a different question: the runners, their type stub, and which question each answers
- §1b Custom `bun:test` stub — no `bun-types`: the hard package ban
- §1c The browser set: real browsers behind their own verb
- §1d Waiting on an htmx swap: `htmx:after:swap` on `document`, once the new markup is live
- §1e Media options and the harness `test`: the emulation options, and what keeps them honest
- §1f The workerd set: forge inside the real Workers runtime, behind its own verb, on `createTestHarness` under node
- §1g The cross-engine subset: which specs also run in Firefox and WebKit, at the scheduled tier, and how a skip on one engine is written
- §1h Several Workers on `*.localhost` hosts: how a remote browser reaches each local Worker on its own host
- §2 Co-located test files: tests live beside their source
- §3 HTML entity exact-match assertion rule: the encoding contract
- §3a The encoding map: character to entity, and what is not escaped
- §3c Render once, assert once: the single enforced shape, and the one whole-element assertion a component file keeps
- §3d Assert the mechanism, not a redundant outcome: the deletion check
- §3e `forge/exact-markup-assertion` — the enforced form: what the rule catches, what it cannot, and the suppression
- §5 Security test requirements: both directions, always
- §5a Both pass and fail cases required: the requirement matrix
- §5d Security matrix — row-to-test coverage map: where each row is covered
- §6 The verification gate: what shall pass before a task closes, and before a commit
- §7 Testing Namespace Utilities: the shared fixtures
- §7a The declared edge into `app` and `render/jsx`: why `testing` may import them
- §7b In-memory fakes — each refuses what the platform refuses: the behavior a binding or cache fake shall keep
- §7f Subpaths that are not on the barrel: why `@y-core/forge/testing/snapshot`, `/harness`, `/d1`, `/d1/bun`, `/webauthn` and `/turnstile` are
  imported by name
- §7i The Expected Coverage Set: the components a consumer's coverage manifest shall declare, read off the barrels

---

## 1. Each runner answers a different question

**Forge's runners answer different questions.** `bun test` proves that a function returns what it should and that the server emitted the markup it
promised. The browser set (§1c) proves that a controller does what it claims **to a keystroke**. The workerd set (§1f) proves that a request is
decoded the way a deployed Worker decodes it. None substitutes for another.

### 1b. Custom `bun:test` stub — no `bun-types`

<!-- rule:forge-no-bun-types --> See [`TESTING.md`][t-1b] §1b for the ban and its reason. forge's stub is `src/testing/bun.d.ts`, published
types-only as `@y-core/forge/testing/bun`, and it replaces `bun-types` and `@types/bun`. Beyond the canon's reason, the `expect(actual?: never)`
overload in `bun-types` wins for an any-typed value, so `expect(await response.json()).toEqual(…)` fails to typecheck under it. The stub is the list
of what a suite may import from `bun:test`, `bun:sqlite` and `bun`, in forge and in every app that references it. Its `"bun"` module declares
functions and methods only, so it merges with `bun-types` in an app that still installs it. It omits `hash` and `version`, which `bun-types`
declares as constants, and the classes `Glob`, `CryptoHasher` and `Transpiler`, because a second constant or class conflicts with `bun-types` and
nothing less would make them callable or constructible. A program that also loads `@types/node`, as `@playwright/test` makes it, is outside the
stubs' scope for `Buffer`: `@types/node`'s `node:buffer` re-exports its global `Buffer`, a second `Buffer` there conflicts rather than merges, so a
value `testing/node` types as `Buffer` does not satisfy a parameter typed with the global `Buffer`.

<!-- rule:forge-worker-no-node-globals --> `src/tooling/config/oxlint.base.json` refuses `Bun`, `Buffer` and `process` in Worker source through
`eslint/no-restricted-globals`, global-object access included. It is off for `config/`, `scripts/`, `tests/`, `playwright.config.ts`, `*.workerd.ts`
and `*.browser.ts`; a `*.test.ts` keeps only the `Bun` ban, so a spec writes `import { file } from "bun"`. In Worker source,
`eslint/no-restricted-imports` refuses `node:process` and `node:buffer` too, because an import is a local binding the globals ban does not see.
Where the overrides lift the globals ban, they lift that one too, so `import process from "node:process"` passes there. forge's `.oxlintrc.json`
holds `src/` to the same ban and every other tree to the `Bun` ban; `src/tooling/config/bases.test.ts` lints a consumer-layout fixture against the
base.

<!-- rule:forge-bun-imported-not-global --> An app that still installs `bun-types` gets a global `Bun` back, and a call through it typechecks there
and fails in an app that has dropped the package. A call to a function imported from `"bun"` types the same in both, because the stub's module
merges with `bun-types` rather than competing with it.

**One home for each stub, and an app copies neither.** An app references `@y-core/forge/testing/bun` from `.types/forge.d.ts` and
`@y-core/forge/testing/node` from one file that only its node program compiles (§7f), and a call neither declares is widened here, so the fleet's
suites type alike. Both declare modules only — `src/testing/stubs.test.ts` fails a top-level declaration — and `typecheck:testing-stubs-consumer`
compiles the apps' calls against them under `"types": []` (`tests/fixtures/testing-stubs-consumer/`). An app keeps a local stub only for a module
neither declares.

### 1c. The browser set

**A `*.browser.ts` file runs in real Chromium under its own verb, `bun run test:browser`, and §1g's subset runs in Firefox and WebKit under `bun run
verify:scheduled`, as the `test:browser:cross-engine` row of `config/steps.config.ts`.** `playwright.config.ts` owns the discovery pattern, the
project list and the parallelism — cite it, never restate it here.

**The set runs the installed binary under node — `playwright test` with one `--project` per engine, in the script and in `createBrowserStep`'s argv
alike — because under bun a dev server playwright spawns itself is unreachable from the browser in a sandbox.** [`NAMESPACES.md`][n-3c] §3c is
that ruling's single home. The bare name resolves off the runner's `binDir`, as every command step's does, so a gate never reaches a registry.

**Chromium's row, like §1g's, runs at `scheduled`, whole, because a step that starts a browser is heavy** ([`TESTING.md`][t-6c] §6c). A
journey spec that starts a Worker needs workerd (§1f) as well — `src/auth/journey.browser.ts` is the case.

<!-- rule:forge-spec-no-local-browser --> **Every browser runs in a devctl Playwright container, and nothing falls back to a local one.** forge, the
workspace and the containers are one environment, so a missing piece fails loudly. Chromium runs on `playwright`, and Firefox and WebKit on
`playwright-compat`, which devctl starts only on request. `playwright.config.ts` reads each server and the worker limit through
`@y-core/forge/tooling/playwright`'s `readPlaywrightServers`, and refuses to load without Chromium's. Every app's config builds its projects through
the same subpath, so their names are the ones the gate's rows select (`src/tooling/playwright/README.md`).

**A consequence accepted with it:** `validate-co-location` (`src/tooling/gate/checks/co-location.ts`) counts a `.browser.ts` as satisfying
co-location, so `bun run verify:unit`, which runs no browser, can certify as tested a module whose only test it did not run. Demanding a second
unit file would buy a fake one.

<!-- rule:forge-no-dom-shim --> The reasons are [`TESTING.md`][t-1c] §1c's. Discovery cannot collide: `bun test` matches `*.test.*` /
`*.spec.*`, and `*.browser.ts` is neither. That section's table says what each runner is sufficient evidence for, and forge adds a row: a request
decoded the way a deployed Worker decodes it is proven by **the workerd set only** (§1f). A browser case renders its markup with the real SSR
components wherever possible.

**`mount`'s `css` option cannot prove an `@utility`, and a spec that seems to is passing for another reason.** It serves the stylesheets **raw,
with no Tailwind build**, so a `state-busy` or `focus-ring` in the mounted markup resolves to nothing, and a computed-style assertion reads the
browser's initial value. **A claim that depends on a utility or on preflight mounts `withCompiledCss(html)` instead**, which inlines the Tailwind
build of the markup's own classes, preflight included. A claim about a recipe's own selector belongs in a `bun test` that compiles the design
system and reads the compiled selector — `src/tooling/gate/checks/state-recipes.test.ts` is the pattern.

<!-- rule:forge-ua-pseudo-from-pixels --> Chromium answers `getComputedStyle(el, "::-webkit-slider-runnable-track")` with the _host_ element's
style, so a computed-style spec passes whatever the track did. `slider.browser.ts` samples a screenshot instead.

### 1d. Waiting on an htmx swap

**A case that interacts with the page after an htmx swap waits on `htmx:after:swap`, listened for on `document`, never on the state the swap
wrote**, because htmx fires it only once the new markup's `hx-*` listeners are bound. A poll on the swapped-in attributes returns while the markup
is readable but inert, and the next interaction fires no request.

**Listen on `document`, not on an element**: when the swap removed the issuing element htmx dispatches elsewhere, and the bubbling event always
reaches `document`.

**The nearest-sounding event is the wrong wait.** htmx 4 has no `htmx:afterSettle`, and its `htmx:after:settle` fires _before_ the new content is
processed, so waiting on it reopens the same window.

<!-- rule:forge-settle-timing-spec-only --> The race is load-dependent rather than reproducible; `resume.browser.ts` is the pattern. Raise
`defaultSettleDelay` inside the spec to make it deterministic while diagnosing, since a production value tuned to one spec slows every app.

### 1e. Media options and the harness `test`

**`test.use({ reducedMotion })`, `{ forcedColors }` and `{ contrast }` reach the browser, and a spec may take `test` from either module.**
`src/ui/client/browser.fixture.ts` overrides nothing and re-exports `@playwright/test`'s `test` unchanged. An option that type-checks can still
emulate nothing, which is the failure the next paragraph guards against.

**`browser.fixture.browser.ts` is what keeps that safe.** Its cases assert the emulation against the real cascade — a
`prefers-reduced-motion: no-preference` rule leaving the page, `forced-colors: active` matching — so an option silently reverting to a no-op fails
there, rather than passing for the wrong reason in a spec written against the reduced-motion branch of `forge-ui.css`. **Nothing enforces the
import**: taking `test` from the harness alongside `mount` is convention, not a rule.

### 1f. The workerd set

**A spec under `tests/workerd/` runs forge inside the real Workers runtime, under its own verb, `bun run test:workerd`.** It exists because the
default suite drives an app through `app.request` under Bun, and Bun's `Request` is not workerd's. Anywhere the two disagree on a request — body
decoding above all — the default suite is green **by construction**, whatever the deployed app does. Forge is a Workers library, so that blind spot
is the one worth paying a runtime for.

**Every runtime suite starts its Worker with wrangler's `createTestHarness`, under Playwright on node — the `workerd` project beside `chromium`.**
Under bun the harness starts and never answers a request. Bun replaces the `undici` that miniflare ships with, and the replacement drops the `cf`
blob a request carries. The harness's proxy then never receives the message that tells it to forward, and every request queues forever. Under node
it answers, bundles a TypeScript `main`, starts harnesses one at a time within a process through `enqueueStart`, because the build conditions are
process-wide, and captures the Worker's console through `getLogs()`.
Playwright is already forge's node runner (§1c), so the set gains no runner. **This paragraph is the single home of that rationale.** The project's
discovery pattern in `playwright.config.ts` is one `bun test` never collects, and the auth journey (`src/auth/journey.browser.ts`) reaches the same
harness from the `chromium` project.

**`serveWorker` in `@y-core/forge/testing/harness` is the one start, for forge and its consumers alike**; its options — `entry`, `dev`,
`siteHost`, `compatibilityFlags`, `protocol`, and the `SITE_ORIGIN` it sets — are `src/testing/README.md`'s. An inline harness config has no
`secrets` of its own, so under `entry` they reach the Worker as vars. Forge's specs reach it through `tests/workerd/harness.fixture.ts`, whose
`harnessTest(options)` returns a Playwright `test` with a worker-scoped `served` fixture, closed when the worker ends. That wrapper stays
unpublished, because publishing it would make `@playwright/test` a forge peer. The project runs a file's tests in one worker, so a file's tests
share one Worker and files run side by side.

**`serveWorker` serves `env.test` where the config declares it, and the top level otherwise**, so a workerd spec runs on the test phase's
committed vars and bindings, as the browser set does under `forge cf dev --tests`. It passes the environment to wrangler rather than flattening the
block itself, so wrangler's own inheritance decides the served Worker, its `<name>-test` name included; the harness's overrides are written into the
served block. `tests/workerd/harness-phase.workerd.ts` holds it.

**`serveWorker`'s `with` starts companion Workers in the same harness**, so a service binding naming one by its served name reaches it, as `with`
in `.forge/settings.json` does for `forge cf dev`. Each companion is served from its own config with its own fixtures, `secrets` and `vars`;
`entry`, `dev`, `compatibilityFlags` and `SITE_ORIGIN` are the primary's alone. `protocol` holds for every Worker of the harness, each companion's
own `local_protocol` replaced: the Workers share one runtime, whose scheme follows whichever Worker reloaded last. The companions are fixed at the
start, because wrangler refuses to change the Worker count of a started harness. `setVars` rebinds vars by served name and reloads every Worker on
the storage it holds, which leaves each binding read before it stale. `tests/workerd/auth-central.workerd.ts` serves an auth host with two apps this
way.

**`serveWorker` serves a copy of the config from a temp directory of its own**, so no `.dev.vars` beside the Worker config is read; where the
copy lives and when it is deleted are `src/testing/README.md`'s. Every secret the Worker gets is a fixture from the app's committed
`secrets.fixtures.ts`, so a spec never runs on a developer's local value.

**The harness keeps no storage between runs**, so a spec starts on an empty database. `db-migrate.workerd.ts` needs the state `forge db migrate`
wrote under `--persist-to`, which the harness cannot read, so it serves no Worker: it opens the same miniflare D1 engine through `getPlatformProxy`
(`tests/workerd/d1.ts`) and calls `checkSchemaHealth` on that binding directly.

**The compose cases run on a bounded pool, `CASE_CONCURRENCY` in `tests/workerd/db-compose.workerd.ts`.** Each case spawns `forge db` many times
over, each run starting its own workerd, so running every case at once exhausts memory and the OOM killer takes the gate down; a small pool keeps
most of the wall-clock win.

**The set runs at the `scheduled` tier, whole, because a Playwright run is heavy** ([`TESTING.md`][t-6c] §6c). It needs workerd installed:
`hasWorkerd` probes `wrangler`, which resolves the platform-specific runtime package, and `createWorkerdStep`'s hint names `bun install`. **`test`
does not reach `tests/workerd/`**, because a spec here needs a runtime start and `unit` is the run for a machine with no runtime installed.

**The set and its fixtures are typechecked at `static`, by `typecheck:tests` over `tests/tsconfig.json`**, so a change to forge's API that breaks a
spec fails on every run, not only on the scheduled one. The program takes the root config's flags and stubs, and resolves `@y-core/forge/*` to
`src/` for a fixture that imports forge by name. The two consumer fixtures with their own programs (§7f) are left out of it.

<!-- rule:forge-workerd-binding-structural --> A Workers global binding type would pull `@cloudflare/workers-types` into a program that forge
types structurally. `tests/workerd/d1.ts`'s `WorkerdD1` therefore extends forge's `D1Database` with the `raw()` read only a spec makes.

### 1g. The cross-engine subset

**This subset runs on Firefox and WebKit as `test:browser:cross-engine`, a `scheduled` row of `config/steps.config.ts`, so a tag and the cron run
both take it, and neither passes without the compat server (§1c).** A tag waits on it because forge ships the UI an application signs off against
there. For an application those engines run every spec ([`TESTING.md`][t-6e] §6e).

**A spec joins the subset when its assertion reads something the engine computes rather than something forge's JavaScript wrote.** That covers CSS
layout and anchor placement; top-layer, popover, dialog, invoker and light-dismiss behavior; forced colors and UA styling; resolved color and
contrast, which forge's tokens reach through `light-dark()` and `color-mix()`; no-script platform defaults; and the focus and `:focus-visible`
heuristics. Engines disagree there, and a Chromium-only run is green wherever they do.

**A spec stays Chromium-only when a second engine could not tell it anything, or could not run it:** forge's own DOM logic — signals, binding,
htmx glue, resume — and a spec needing a Chromium-only Playwright capability, CDP's virtual WebAuthn authenticator
(`@y-core/forge/testing/webauthn`, §7f) or the accessibility tree. A Turnstile-guarded form keeps no spec Chromium-only: the stand-in
(`@y-core/forge/testing/turnstile`, §7f) routes the script on the browser context, which Playwright does on every engine.

**A tagged journey whose session rides a `Secure` cookie serves https (`serveWorker`'s `protocol: "https"`, with `ignoreHTTPSErrors`), because
WebKit keeps no `Secure` cookie on `http://localhost`; that is a harness setting, never a WebKit skip.**

<!-- rule:forge-test-cross-engine-tag --> A `describe` or bare `test` at the top level is the unit, and a block is judged by what its own assertions
read, so one file may hold tagged and untagged blocks side by side, and a `describe` or `test` inside a top-level `for` is a block of its own. The
`firefox` and `webkit` projects select the tag by `grep`; the `chromium` project has no `grep` and runs everything. **`validate-cross-engine-tags`
holds the unit:** it fails an untagged block that makes one of the engine reads `src/tooling/gate/checks/cross-engine-tags.ts` names, directly or
through a helper in its file or a `*.fixture.ts` it imports, and fails `@cross-engine` written anywhere else, in a title or on a nested case. **A
block it flags wrongly is tagged, never excused** — an extra engine run costs time, and a missed one hides a defect. It cannot tell an engine's
focus heuristic from forge moving focus itself, so a block that reads `document.activeElement` is tagged by the test above, not by the check.

**A skip on one engine is either a forge defect or a missing platform behavior, and its reason says which.** A forge defect is filed as a `bug`
task first, and the reason reads `"<task-id>: <symptom on this engine>"`, so the fix removes it. A missing behavior is named, such as WebKit's
absent forced-colors palette.

<!-- rule:forge-test-engine-skip-first --> Opening the case, `test.skip(browserName === "…", reason)` runs none of its setup on that engine and
keeps the case in that engine's list, where a tag taken off would drop it without a word.

### 1h. Several Workers on `*.localhost` hosts

**A run serving several Workers gives each its own `https://*.localhost:<port>` origin through `enableLocalOrigins`, never an IP or a shared
host,** because cookies ignore ports and a passkey RP ID cannot be an IP. The remote browser reaches them only through Playwright's tunnel, so
each connection exposes `<loopback>` explicitly, since a project's own `connectOptions` replaces the environment's whole. The tunnel resolves
names in the client, where the devbox answers every public name, so forge maps `localhost` and `*.localhost` to loopback in Node's lookup when
the config module loads. Playwright loads the config in every worker; `globalSetup` reaches none, and `--host-resolver-rules` never reaches a
remote browser. The wiring is in [`src/tooling/playwright/README.md`][playwright-local].

**A run whose Workers reach each other over wrangler's dev registry passes `registry: true`,** because the default global registry keeps a
killed run's entry naming a dead port, and a service binding resolves to it. The wiring is in
[`src/tooling/playwright/README.md`][playwright-local].

The canon's ruling on the spelling is [`TESTING.md`][t-apps-6d] §6d.

---

## 2. Co-located test files

See [`TESTING.md`][t-2] §2 for co-location, the naming convention, the publish exclusion, and the concrete-file import rule with its
exceptions. forge's browser set follows the same rule under its own suffix (§1c).

**Certain filenames need no test, and none is taken on trust.** A module named `types.ts` or `bin.ts` is exempt by name: the first declares, the
second is argv in and `process.exit` out, and what it wires is tested where that lives. `validate-co-location` then re-checks the claim the name
makes — **one that exports a function, a class, or a const bound to either fails**, naming the callable. Give it a test, or move the function to a
module that has one. There is no third state: a module that needs a nomination goes in `config/exemptions.ts` with the reason it needs one, and a
blank reason fails too.

The convention is deliberately narrow. "Exports no function" would have exempted every component written as `export const Button = (…) => …` and
every lint rule written as an object literal — all of which carry a test — while catching nothing the nominations did not already cover.

---

## 3. HTML entity exact-match assertion rule

### 3a. The encoding map

The JSX renderer escapes **every** string child, static and interpolated alike. Assert the escaped forms:

| Character | Escaped form |
| --- | --- |
| `'` (apostrophe) | `&#39;` |
| `&` (ampersand) | `&amp;` |
| `<` (less-than) | `&lt;` |
| `>` (greater-than) | `&gt;` |
| `"` in attributes | `&#34;` or `&quot;` |

See [`TESTING.md`][t-3a] §3a for the rule and its two bypasses; the table above is the map it defers to. In forge the trusted value is a
`SafeHtml` from `markSafeHtml`, and every attribute in `URL_ATTRS` (`src/render/jsx/render-to-string.ts`) passes through `sanitizeUrl`, so a
`javascript:` URL renders as `"#"`.

### 3c. Render once, assert once

See [`TESTING.md`][t-3c] §3c for the rule. In forge the shared helper is `render()` from `@y-core/forge/testing`
([`src/testing/README.md`][testing-markup]), and the one exact assertion is a `toBe`:

```tsx
import { render } from "@y-core/forge/testing"

it("renders the exact markup, children escaped", async () => {
  expect(await render(<button type="button">{"Save & Exit"}</button>)).toBe(
    '<button type="button">Save &amp; Exit</button>',
  )
})
```

**One whole-element assertion per `ui/core` component test file, and it is the HTML-escaping case.** Every other case reads back only the attributes
or classes it is about, through the markup readers ([`src/testing/README.md`][testing-element]). The escaping case asserts the whole string,
because entity encoding is a property of the whole output (§3a); a second whole-markup assertion buys no coverage and turns every unrelated class or
slot change into a multi-file diff. §3e enforces the half a rule can see — no substring assertion stands in for either shape — but which case earns
the whole-element `toBe` is a convention, not a lint.

### 3d. Assert the mechanism, not a redundant outcome

See [`TESTING.md`][t-3d] §3d for the delete-the-mechanism check, the failure shapes it catches, and the rule that a mechanism is pinned along
with its having been armed. Here, the disposal guard is `if (disposed) return;` in a lazy-loading controller, and the absent subject is
`expect(probe?.[0]).not.toBe("x")`, which passes once `probe` has been deleted outright.

This does not weaken [`TESTING.md`][t-1c] §1c's rule that a browser case asserts a DOM state rather than a call count. What is counted here is
the **platform's** own invocation — a timer callback firing, a property being read — which _is_ the mechanism. That rule bans substituting a count
of calls into the test's own fixture for the DOM state a controller was supposed to produce; where the subject is a DOM state, assert the DOM state.

**The `page.clock` corollary.** Instrumentation of a page global — a wrapped `setTimeout`, an accessor over a third-party global — is installed
**after** the harness's `mount` and after `page.clock.install()`. `setContent` replaces the document and discards every window mutation made before
it, and wrapping the clock's timers rather than the platform's is what keeps a fast-forward in charge of the wrapped timer. Instrumenting earlier
reads as correct and does nothing.

### 3e. `forge/exact-markup-assertion` — the enforced form

**A `toContain`, `toMatch`, `toInclude`, `toStartWith` or `toEndWith`, an `expect.stringContaining` or `expect.stringMatching` inside
an equality, a `.includes(`, `.startsWith(` or `.endsWith(`, a `RegExp.test(`, an `.indexOf(`, `.lastIndexOf(` or `.search(` compared for
presence, or a `.match(` or `RegExp.exec(` asserted only to exist, whose subject is rendered markup, fails the `lint` step.** The rule is
`forge/exact-markup-assertion`, and `src/tooling/lint/rules/exact-markup-assertion.ts` owns it as enforced ([`SOURCE_OF_TRUTH.md`][sot-2b] §2b);
`.oxlintrc.json` owns which files it judges, scoped by an `overrides` entry to every `*.test.ts` / `*.test.tsx` and `*.browser.ts` /
`*.browser.tsx` under `src`, less two whose subject is not markup: `src/tooling`, whose renderers emit TypeScript modules and terminal tables,
and `src/render/pdf/embedded.test.ts`, which reads a PDF content stream. An app's suite gets it on every test file through `oxlint.base.json`.
Its finding cites [`TESTING.md`][t-3b] §3b — the shape it is pushing a test back towards is §3c.

**Markup is traced through local helpers.** A wrapper — `const page = (which) => render(<X page={which} />)` — and one hop of derivation off a
rendered value — `const band = out.slice(...)` — both count as markup, resolved by a fixpoint over the file's bindings, so renaming the render is
no escape, and neither is destructuring one: `const { html } = await render(…)` binds markup. An awaited `.text()`, or a `.text()` a helper or a
`.then` callback returns, seeds the trace as a render does. A helper is markup by
what it returns, not by what it only reads, and one passed by name to `.then`, `.map` or `.flatMap` is followed.

**A derivation that produced a list is deliberately not flagged**: `.split(`, `.map(`, `.filter(`, `.flatMap(`, `.concat(`, `.matchAll(`,
`Array.from(`, an array literal — and either branch of a `?? []` or a ternary, since the fallback is written because the other side is a list.
`toContain` on an array is exact membership, and `classOf(out).split(" ")` is the shape a test uses so that `justify-end` stops
matching inside `group-open:justify-end`. A same-file helper that yields a list counts too — `function sectionIds(html): string[]`, by its return
annotation or its `return` statements, in the same fixpoint — so `expect(sectionIds(html)).toContain("terms")` is membership.

**An absence claim is never reported.** `expect(html).not.toContain(secret)`, `expect(html.includes(secret)).toBe(false)` or `.not.toBe(true)`,
and an `.includes(` whose slot in a tuple or record `toEqual` expects `false`, all say the string appears **nowhere in the document** — the one
thing no exact match can state, since there is no element to pin it to; so does a `.match(` asserted `toBeNull()`. A boolean search is still
checked whenever the claim is presence. A position search — `.indexOf(`, `.lastIndexOf(`, `.search(` — is checked only when compared against
`-1` or `0`, because otherwise it is a position, which is how a test orders two elements. A `.match(` or `RegExp.exec(` is checked only when all
the test asks is that it matched, because otherwise it extracts the fragment the test then asserts exactly.

**What it cannot do: it reads one file.** Markup arriving as a function parameter, or imported from another file, is not traced, so a substring
assertion on it is not reported. [`TESTING.md`][t-3b] §3b is what binds; the rule catches the common shapes of breaking it, not every one.

**A site is suppressed with `// oxlint-disable-next-line forge/exact-markup-assertion -- <reason>`, and `forge/suppression-needs-reason` fails a
directive carrying no reason.** Reserve it for a genuine closed-world coverage sweep — `expect(list.filter((x) => !html.includes(…))).toEqual([])`,
where the substring is how the sweep looks each item up, not a claim about which element an attribute landed on.

---

## 5. Security test requirements

### 5a. Both pass and fail cases required

See [`TESTING.md`][t-5a] §5a for the both-directions requirement and the guard matrix. forge builds the app under test the way production does
— a `route()` map bound through `createController`, path-scoped middleware on `app.use`, and requests driven through `app.request(path, init, env)`.
For a namespace's own unit tests, `mapHandler` registers a single route without a full map
([`src/testing/README.md`][testing-route]).

### 5d. Security matrix — row-to-test coverage map

Where each §5a row is covered at integration level, through `app.request()` with real primitives:

| Matrix row | Covering tests |
| --- | --- |
| CSRF valid → 200 / invalid → 403 | `src/form/csrf.test.ts` (mint-then-verify, invalid header, missing token, path and subject mismatch) |
| CSRF 403 carries security headers | `src/app/app.test.ts` |
| Origin same → 200 / cross or missing → 403 | `src/security/origin.test.ts`, `src/security/cop.test.ts` |
| Rate limit under / over / binding absent / key unresolvable | `src/security/rate-limit.test.ts`; header carriage in `src/app/app.test.ts` |
| Input validation ok / issues | `src/app/action.test.ts`, `src/validation/format-issues.test.ts` |
| Body size under / over, both `Content-Length` and streaming | `src/form/parse-form-data.test.ts`, `src/app/action.test.ts` |
| Content-Type valid / invalid → 415 | `src/security/content-type.test.ts` |
| Log-viewer access allow / deny → 403 | `src/logging/viewer/route.test.tsx` |
| Health deep-route access allow / deny → 403 | `src/app/health.test.ts`, `src/security/shared-secret.test.ts` |
| Auth middleware valid / expired session | `src/auth/web/guards.test.ts` (anonymous redirect, deactivated user, store unavailable, admin and step-up refusals), `src/auth/web/identity.test.ts` (absolute lifetime and expiry boundary, deactivated owner, unknown or malformed token, sign-out and revoke-others deleting rows) |

**`isHxRequest` has no row.** It is a routing hint, not a security boundary, so there is no guard middleware to test — see [`HTMX.md`][h-7] §7.

---

## 6. The verification gate

See [`TESTING.md`][t-6] §6 for the one command and its tiers, the flag table, the lines between the tiers, and the scoped-run rule.
`config/steps.config.ts` owns forge's step table, tier by tier ([`SOURCE_OF_TRUTH.md`][sot-2a] §2a).

<!-- rule:forge-gate-no-build-step --> A consumer installs forge as TypeScript and runs it as written, so a gate that built the library first
would be judging an artifact that no consumer receives.

**A step's tier follows [`TESTING.md`][t-6c] §6c's lines, and each tier above `static` includes the one below first.** `unit` adds `test`; `runtime`
adds the database rows; `scheduled` runs every row whole and adds the heavy rows — the Chromium set (§1c), the workerd set (§1f) and the
cross-engine row (§1g) — and the rows that judge a finished change, among them `eval:check`, which proves every agent-eval task without spending a
session ([`AGENT_EVALS.md`][ae-2b] §2b). `test` covers every co-located suite that judges nothing external — `src/` and `warden/src/` — so `unit`
runs those alone and the workerd set is reached only through its own step (§1f).

**A Playwright project other than an engine set is a `scheduled` row of its own.** `createPlaywrightProjectStep` builds it, and the Worker
preset's `integration` option places it after the workerd row. Such a suite drives a browser through the Playwright server, so it is heavy by
[`TESTING.md`][t-6c] §6c's line, and no lower tier runs it. The builder refuses `chromium`, `firefox`, `webkit` and `workerd` in any letter case,
so an engine set never runs under a second label.

**forge's tag runs `unit` on the remote, not `scheduled`**: `forge release` runs `verify:scheduled` locally and refuses to tag a tree it has not
passed ([`TESTING.md`][t-6c] §6c). A tag pushed by hand or past `--allow-unverified` reaches no runtime suite.

**The reviewer's baseline is a `unit` run it starts itself, and the developer's report of a green task check does not answer it.**
[`CODE_REVIEW.md`][cr-1a] §1a has the reviewer run the `unit` tier itself. In the one checkout, its `--reuse` run answers from a receipt only when
the tree holds the bytes that receipt records ([`TESTING.md`][t-6d] §6d), so the reviewer gets a real run's verdict on what it reads. A test
that writes into the tree moves those bytes, so every `--reuse` run after it pays for a whole `unit` run.

**The `inputs` of `config/steps.config.ts` hold the runner and the code its checks run**: the check code under `src/tooling` and `warden/src`, and
the `result` primitive it imports. No builder can derive these, because a check's own implementation is never in its config, yet an edit there can
change any row's verdict — so under `--affected` a change to one runs every step. **A row stays undeclared and runs on every change when no path
list bounds what it reads** — the whole type program, an unbounded import graph, every path a document names, or the whole surface the exports map
declares.

`validate-changelog-coverage` holds `[Unreleased]` to the public surface a change adds or removes ([`BUILD_TOOLING.md`][bt-2e] §2e).

<!-- rule:forge-doc-symbol-resolves --> `validate-doc-symbols` reads every inline code span in `docs/*.md`, each `src/**/README.md` and the
`[Unreleased]` body. A bare verb-prefixed identifier (`create…`, `parse…`, `is…`) resolves to a barrel export, a fence of the same document, a
non-test source declaration under `src`, `warden/src` or `config`, or `DOC_SYMBOL_NON_EXPORTS` in `config/exemptions.ts`. A changelog citation
also resolves against what the newest `v*` tag reachable from `HEAD` exported, because `[Unreleased]` names what it removes; an open
release's version has no tag until its gate passes, so the step never reads it.

<!-- rule:forge-gate-playwright-no-watches --> A spec reaches the app through the server it starts, not an import, so a hand-kept list can only drop
a run `--affected` should make.

**Each spawned step runs under its own `TMPDIR`, which the gate removes with whatever the step left in it**; a failed step's full log is all a
run keeps.

<!-- rule:forge-test-leaves-no-temp --> Both suites are built with `leavesNoTemp`, which names each entry left behind: a spec removes every temp
directory it creates, in an `afterAll` over a file-level `roots` array, so a bare run leaves none either.

<!-- rule:forge-gate-warning-fails-step --> A warning that passes the gate is a finding nobody is made to read, and a task closes on the gate's
verdict alone ([`TESTING.md`][t-6] §6).

**Forge reads that rule, and the "lint has one warning" of [`TESTING.md`][t-6] §6e, as binding on the lint steps only.** A lint warning is a
tool's verdict softened to text, so `--deny-warnings` turns it back into one. A `warn` finding from a project check is not: the check's author
chose it to pass and to print beside the step line, where the reader sees it. It is how a check reports a review prompt without blocking, such as
a bare URL or an over-long markdown line. The register statement says the same, a lint step run with `--deny-warnings`. A warning that must block
is written as a `fail` finding.

---

## 7. Testing namespace utilities (`@y-core/forge/testing`)

The `testing` namespace ships the fixtures every consumer suite would otherwise hand-roll. **Import them from the barrel** — consumer test code sits
outside the source tree, so the concrete-file rule in [`TESTING.md`][t-2c] §2c does not apply. §7f and §7i are the stated exceptions, and
each is a published subpath of its own rather than a file reached past a barrel. `src/testing/README.md` teaches the fixtures by the task each
one serves.

### 7a. The declared edge into `app` and `render/jsx`

`testing` is an integration namespace ([`NAMESPACES.md`][n-4b] §4b). A test-only namespace reaching into `app` and `render/jsx` is the
**declared, acceptable** edge — these utilities exist to drive the app and render pipelines. **This is the one place forge source may
depend on the private `render/jsx` render helper**, re-exported as `render()`.

`testing` also holds a type edge into `auth/relying` and a value edge into `auth`, each narrowed by `EDGE_MODULES` in `config/namespaces.ts` to
the files `createFakeAuthBackChannel`, `registerTestAuthClient` and `deriveRecoveryCodes` read. The fake answers through the auth host's own
client-secret check, input schemas and page limit, so it cannot drift from the host it stands in for. `deriveRecoveryCodes` reads
`auth/factors/recovery-code-derivation.ts`, which uses the factor's own code format and count, so a fixture's codes cannot drift from the codes
the factor issues.

`testing` holds a value edge into `auth/issuer` as well, narrowed to the client store and the issuer's types, which `registerTestAuthClient` reads.
It refuses what `forge auth client add --tests` refuses, through the shared checks in `auth/clients/registration.ts`, and registers a client through
the host's own store, so a spec's client row is the one `forge auth client add` writes.

`testing` holds a value edge into `ui/contracts`, narrowed to `turnstile-contract.ts`, which `serveTurnstileStandIn` reads. The stand-in routes
the script URL that the Turnstile controller loads, so it cannot drift from the controller it stands in for.

### 7b. In-memory fakes — each refuses what the platform refuses

<!-- rule:forge-testing-fake-not-mocked --> `Map`-backed fakes implement the real structural contracts — the `storage/*` bindings, `ASSETS`, and the
`CacheStorage` that `attachPrecache` in `@y-core/forge/assets/client` fills, and the rate-limit binding `security`'s limiter calls — so interface
drift breaks tests at compile time ([`TESTING.md`][t-4a] §4a). Each fake, its seed and its recording surface are taught in `src/testing/README.md`;
this section holds the behavior a fake shall keep.

**The fakes refuse what the platform refuses**, because a fake that is green where the real binding throws certifies code that fails on deploy;
`src/testing/fakes.test.ts` pins each refusal. **Do not "fix" a fake back to permissiveness** when a test fails against one — the test is telling
you what production would do.

<!-- rule:forge-testing-clock-not-sleep --> **An expiry is enforced against the clock the caller injects** (`createFakeKV(seed, { now })`), so a
TTL test costs no wall-clock time.

**`createFakeD1.batch` evaluates a `requireRowsWritten()` guard** rather than succeeding for every statement. A guard behind a write that reported
no row rolls the batch back with the error a real D1 raises, so the client's own rewording is what a test sees ([`STORAGE_BINDINGS.md`][sb-1g] §1g).
The `rowsWritten` default is zero, so a guarded batch meant to commit shall say so. A guard behind a _non-write_ stays inert, mirroring a real
`changes()`, which reads through to the last write; [`STORAGE_BINDINGS.md`][sb-1g] §1g calls that shape a bug, and the fake does not diagnose it.

**`createFakeR2`'s etag is a content hash**, because a random one would make a conditional-request assertion unwritable. **`createFakeRateLimit`
counts a key in fixed windows aligned to the injected clock and does not count an over-limit call**, as the binding does, so a test crosses a window
by moving the clock. **`createFakeAssetsFetcher` looks up the extension table `storage/r2` keeps raw**, so `/sw.js` comes back as `text/javascript`,
where `inferContentType` would downgrade it.

**`createFakeAuthBackChannel` refuses as the auth host's back channel does.** It checks credentials first, so a wrong client id or secret is
`invalid_client` before a code is spent; input the host's schemas reject is `invalid_request`; a code is single-use, spent even by a failed
redemption; a token hash it already holds is `invalid_request`; and `oldest` follows the tombstone feed rather than a setting of its own.

### 7f. Subpaths that are not on the barrel

`@y-core/forge/testing/snapshot` publishes `matchTextSnapshot`, and it is **a stated exception to §7's opening line.** Import it by its own
subpath; it is not re-exported from `src/testing/mod.ts` and will not be.

**The reason is what `snapshot.ts` reads: `node:fs` and `node:path`.** A Worker-side test program compiles under `"types": []` against the Workers
and DOM lib set, where neither exists. On the barrel, the symbol would make every `import … from "@y-core/forge/testing"` in a Worker-typed suite
pull a module that its program cannot type. Off it, a file reaches the symbol only by asking for it by name, visibly. `checkExports` leaves a
non-`mod.ts` export target its barrel never re-exports out of that barrel's `@public` coverage walk, so "published but off the barrel" is a shape
the gate holds rather than tolerates.

**A suite that imports `@y-core/forge/testing/snapshot`, `/d1` or `/harness` compiles in a program that references the shim, and then needs no
`exclude`.**
`@y-core/forge/testing/node` is a types-only subpath declaring the node surface those three reach, and the node calls the fleet's tests make
(§1b). Where an app's reference goes is `src/testing/README.md`'s. An app's build-time code takes its types from
`tsconfig.config.json`, not from this shim ([`CONFIG_BASELINE.md`][cb-1] §1).

<!-- rule:forge-node-shim-own-program --> **The reference reaches the whole program, not the one file.** The shim declares no globals, but its
`node:*` modules resolve for every file the program includes, so a Worker file compiled beside a referencing suite can import `node:os` and
typecheck. Keep Worker code in a program no referencing file joins; dropping the file from `include`, or adding `node` to `types`, is not the
supported way. A consumer's `tests/` is the node program, Playwright specs included, and its `validate-config-files` row fails a reference that its
Worker program reaches ([`CONFIG_BASELINE.md`][cb-1] §1). Forge holds both halves in `tests/fixtures/workers-consumer/`, both under `"types": []`:
`tsconfig.json` compiles the Worker files with no shim (`typecheck:workers-consumer`), and `tsconfig.node.json` the snapshot, d1 and harness suites
against it (`typecheck:workers-consumer-node`). The Worker half holds `no-node-shim.ts`, whose `import "node:os"` is expected to fail, so a
reference that joins that program fails `typecheck:workers-consumer`, and forge's `validate-config-files` scans the same program.

**`@y-core/forge/testing/harness` is off the barrel for the same reason.** `src/testing/harness.ts` imports `wrangler` and `node:path`, and
`serveWorker` (§1f) runs only under node.

**`@y-core/forge/testing/d1` is off the barrel for the same reason.** Its barrel is `src/testing/d1/mod.ts`, and `openTestD1`, in
`d1/open.ts`, imports `wrangler` and `node:fs`, starts wrangler's local D1 through `getPlatformProxy`, and is bundled to `d1/mod.node.mjs` for
node. `getPlatformProxy` does answer under `bun test`, but a spec that starts it stays in the workerd set (§1f), because workerd is that set's
prerequisite: `d1/plan.test.ts` covers the pure helpers, `d1/open.test.ts` the refusals that come before a process starts, and
`tests/workerd/test-d1.workerd.ts` the engine. Forge's own workerd specs open D1 through `openPlatformD1` (`tests/workerd/d1.ts`). The
host config its default path loads imports forge only from `@y-core/forge/tooling/db/host` ([declaring what forge reads][db-host-config]).

**Its export keeps a `workerd` condition although no Worker bundle can load it.** The condition is not there for a Worker: it names the same
source as `import`, so dropping it would change no resolution wrangler makes. It is there because `checkNodeExports`
(`src/tooling/gate/checks/bundle.ts`) holds every export with a `node` bundle to one shape, `workerd` and `bun` on the source ahead of `node`, so
no resolver that also matches `node` reaches the bundle. Removing it would need a carve-out in that check for this one subpath, and buys nothing.

**`@y-core/forge/storage/db` loads under node as well.** Its export sends node to the bundle `mod.node.mjs` and Workers and Bun to the source, so an
app service built on it runs in a node spec against `openTestD1().binding`; `tests/fixtures/node-db-consumer/`, run from the packed tarball by
`tests/workerd/harness-consumer.workerd.ts`, is that consumer. `testing/d1` exports no `sql`, and `explainPlan` takes the query's text and
parameters, so a fragment is only ever read by the copy of `storage/db` that minted it.

<!-- rule:forge-playwright-config-node-subpaths --> Every subpath `forge.node` does not list ships as TypeScript, which node will not strip under
`node_modules`, so a node spec's imports keep to the list.

**A node bundle is request-free: it serves no request, and refuses one by name.** Each `.node.mjs` carries its own copy of forge's request keys,
so a middleware or client built from it against a request the source chain set up would read none of that request's state. Instead
`gen:bundles` builds under the `forge-node-bundle` condition, which resolves `#request-scope` to a module that throws `RequestFreeBundleError` on
every read or write of a request's context: an entry point that reads no request key works as the source's does, and one that does throws.
A spec that serves a request imports the source, which the `bun` and `workerd` conditions of `storage/db`'s export resolve.

**One split remains, and it fails closed: `validation`'s `createVouchedCheck` registry.** A schema built with the bundle's `createVouchedCheck` and
refused through the source loses its stated message, and the refusal reports the generic one. No unvouched message is ever shown.

**`@y-core/forge/testing/webauthn` is off the barrel because its types come from `@playwright/test`**, an optional peer of forge. On the barrel,
every suite importing `@y-core/forge/testing` would fail to typecheck in an app that does not install it. It is a node subpath, bundled to
`webauthn.node.mjs`, because the Playwright specs that call `addVirtualAuthenticator` run under node. Forge's own specs import its source by
relative path.

**`@y-core/forge/testing/turnstile` is off the barrel and a node subpath for the same reasons:** its types come from `@playwright/test`, and the
Playwright specs that call `serveTurnstileStandIn` run under node. It is bundled to `turnstile.node.mjs`, and forge's own specs import its source
by relative path. It is published so that each app's remote-browser specs stop carrying a copy of the stand-in.

**`@y-core/forge/testing/d1/bun` is the same `TestD1` for `bun test`**, opened by `openBunD1` over an in-memory `bun:sqlite` database with no
workerd process. It is off the barrel and is not a node subpath, because `bun:sqlite` exists only under Bun. The engine is SQLite rather than D1, so
a limit D1 enforces belongs to the workerd set. **Its `meta.changes` counts the rows a trigger or a foreign-key cascade writes, as workerd's D1
does**: an insert whose trigger writes one more row reports 2 on both, which `tests/workerd/d1-changes.workerd.ts` and `d1/bun.test.ts` pin.

<!-- rule:forge-testing-d1-shared-types --> **It typechecks in an app without `wrangler`**, an optional peer, because `d1/mod.ts`
imports `wrangler` and the bun path never loads it: what the two paths share is typed in `d1/types.ts`, which imports nothing from `wrangler`.
`tooling/db` types its proxy opener structurally for the same reason. `d1/bun.test.ts` pins this by typechecking the subpath in a consumer
install that has no `wrangler`.

**What makes any of these files legal is that no deployed code can reach it, not an exemption from "Web APIs only".** No gate step checks for a
non-Web API — the rule is prose in `CLAUDE.md`, enforced only by a runtime source file typechecking under the Workers lib set, where `node:fs`
does not resolve. `src/testing` stays out of a Worker by reachability: it is one of `createDevBoundaryStep`'s `devOnlyDirs`, so no deployed file may
import it, and `createImportBoundaryStep`'s `guarded` leaves it out on purpose. A new file that wants Node earns it the same way or not at all — "it
is only used in tests" is not an answer unless a boundary step says so.

### 7i. The expected coverage set — `@y-core/forge/testing/coverage`

`@y-core/forge/testing/coverage` publishes `coverageComponents`, every component the UI component barrels export. A consumer's catalog test
compares its own coverage manifest against it, so a component forge adds fails that test until it is demonstrated, rather than passing because
nobody listed it.

**It is off the `./testing` barrel because of what it loads.** Reading the set means importing each of those barrels, and a suite that wants only
a fake store should not pay for the whole component library. It needs no node module, so a Worker-typed suite imports it directly.

**The set is read off the barrels, never listed**; `src/testing/coverage/components.ts` holds what counts as a component and the entry shape, keyed
`barrel/component` because `Input` names a component in both `core` and `controls`.

[ae-2b]: ./AGENT_EVALS.md#2b-proving-a-spec-without-a-session
[bt-2e]: ./BUILD_TOOLING.md#2e-changelog-gate-invariants
[cb-1]: ../warden/canon/apps/CONFIG_BASELINE.md#1-the-tsconfig-base
[cr-1a]: ../warden/canon/libs/CODE_REVIEW.md#1a-preparing-before-the-review-starts
[db-host-config]: ../src/tooling/db/README.md#declaring-what-forge-reads
[h-7]: ./HTMX.md#7-trust-posture--developers-supply-selectors-and-json-values
[n-3c]: NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-4b]: ./NAMESPACES.md#4b-integration-namespace-rules
[nd-1c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#1c-what-the-export-gate-proves
[playwright-local]: ../src/tooling/playwright/README.md#serving-several-workers-on-their-own-hosts
[sb-1g]: ./STORAGE_BINDINGS.md#1g-transactions--batch-is-the-boundary
[sot-2a]: ./SOURCE_OF_TRUTH.md#2a-package-and-configuration-facts
[sot-2b]: ./SOURCE_OF_TRUTH.md#2b-checks-own-the-rules-they-enforce
[t]: ../warden/canon/libs/TESTING.md
[t-1b]: ../warden/canon/libs/TESTING.md#1b-no-runtime-specific-type-package
[t-1c]: ../warden/canon/libs/TESTING.md#1c-the-browser-set
[t-2]: ../warden/canon/libs/TESTING.md#2-co-located-test-files
[t-2c]: ../warden/canon/libs/TESTING.md#2c-import-concrete-files-in-tests
[t-3a]: ../warden/canon/libs/TESTING.md#3a-assert-the-escaped-form
[t-3b]: ../warden/canon/libs/TESTING.md#3b-exact-match--never-substring-matching
[t-3c]: ../warden/canon/libs/TESTING.md#3c-render-once-assert-once
[t-3d]: ../warden/canon/libs/TESTING.md#3d-assert-the-mechanism-not-a-redundant-outcome
[t-4a]: ../warden/canon/libs/TESTING.md#4a-fake-pattern--implement-the-interface
[t-5a]: ../warden/canon/libs/TESTING.md#5a-both-pass-and-fail-cases-required
[t-6]: ../warden/canon/libs/TESTING.md#6-the-verification-gate
[t-6c]: ../warden/canon/libs/TESTING.md#6c-the-lines-between-the-tiers
[t-6d]: ../warden/canon/libs/TESTING.md#6d-a-scoped-run-is-not-a-gate-run
[t-6e]: ../warden/canon/apps/TESTING.md#6e-one-tier-per-moment
[t-apps-6d]: ../warden/canon/apps/TESTING.md#6d-port-slots-declare-a-port-and-address
[testing-element]: ../src/testing/README.md#asserting-on-one-element-of-a-page
[testing-markup]: ../src/testing/README.md#asserting-rendered-markup
[testing-readme]: ../src/testing/README.md
[testing-route]: ../src/testing/README.md#driving-the-whole-app-through-a-route
