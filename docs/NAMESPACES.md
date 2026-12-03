---
title: Namespace Design
description: "Barrel rules, leaf-versus-integration classification, where concerns belong, and when to add a namespace."
audience: internal
---

# Namespace Design

> Owns barrel discipline, the leaf/integration classification, the publishing rules for a subpath, and the growth rules. Other documents link here
> rather than restating the classification.
>
> Defers to: [`FORGE_STRUCTURE.md`][la] for the facade and runtime-only principles these rules serve; [`CODE_RULES.md`][cr] for the coding
> rules inside a namespace; `package.json` `exports` for the subpath names themselves, and `src/{ns}/mod.ts` for each namespace's export list;
> each namespace's README for what it is and how to use it (§3a).

---

## 0. Quick Reference

- §1 Barrel Rules and Export Discipline: one barrel per namespace, named exports only
- §2 No-Sibling-Barrel Import Rule: the guard against circular dependencies
- §3 Publishing a Subpath: where a namespace is described, and what a subpath may publish
- §3a A Namespace Is Described by Its Own README: the one pointer, and which file is authoritative for which fact
- §3b Internal Namespaces: the sealed-internal `crypto/primitives`
- §3c A Surface Node Loads Is Published Prebuilt: committed bundles, and the build-time packages a published module bars
- §3d Publishing Non-Module Files and Asset Families: a file named by path, a plain-string value, one pattern per family
- §3e Warden Serves Only Forge's Consumers: who adopts warden, and what a repository outside that set keeps instead
- §4 Namespace Classification: the leaf/integration split
- §4a Leaf Namespace Rules: no cross-namespace forge imports beyond the §4c primitives
- §4b Integration Namespace Rules: where edges are declared, and what the graph gate proves
- §4c Foundational Primitive Namespaces: `result`, `crypto/primitives`, `context` and `validation` sit below the split
- §5 Growth Rules: where a new concern belongs
- §5a security — Transport-Layer Hardening Only: what goes to `auth` instead
- §5b ui/core — SSR Components Only: the server/browser split with `ui/client`, one flat barrel, and the deliberate `ui/controls` shadowing
- §5c app — Bootstrap and Pipeline Builders: the third-builder trigger and what counts toward it
- §5d http — Responses, Headers and Paths: the canonical home for what a handler sends, and why escaping is not part of it
- §5e Exported Factory and Type Naming Convention: `create*`, `resolve*`, and type suffixes
- §5f ui/client — Where a Browser Controller Belongs: controllers, signals, and lazy-loaded resources
- §5g tooling — Where a Developer-Facing Tool Belongs: which `tooling` child, and why none of it is Worker-reachable
- §5h auth — Identity, and Only the Domain of It: what `auth` owns, and the split that keeps a `Response` out of it
- §5i Dev-Only Relaxations — a `#relax` Module, Never a Boolean on a Production Option: the condition, the define, the checks
- §5j `render` — One Namespace per Renderer: the call shape, the JSX edge, `render/pdf` rulings, what `render/markdown` leaves to an app
- §5k `crypto/keyring` — Values Signed or Sealed Under the App's Own Root Secret: what routes here, and the one HMAC key kept apart
- §5l `security` — Webhook Message Authentication, by Local Ruling: why a body-reading signature check is transport-layer
- §5m `html` — Safe-Markup Primitives: what belongs here, and why it is a leaf below both `http` and `render`
- §6 When to Add a New Namespace: criteria and checklist
- §7 Binding a Subpath to Its Governance: a prose rule binds a subpath, and naming it does not

---

## 1. Barrel Rules and Export Discipline

See [`NAMESPACE_DESIGN.md`][nd-1] §1 for barrel discipline, the `export *` ban and every spelling of it, and what the export gate proves. The
files that enforce it are named in [`SOURCE_OF_TRUTH.md`][sot-2b] §2b.

---

## 2. No-Sibling-Barrel Import Rule

See [`NAMESPACE_DESIGN.md`][nd-2] §2 for the no-sibling-barrel rule, the cycle it prevents, and the test an exemption shall pass. forge's
exemptions — `validation/mod` and `crypto/primitives/mod` — are §4c below, which owns the closure argument that makes them safe.

---

## 3. Publishing a Subpath

### 3a. A Namespace Is Described by Its Own README

**What a namespace is and how to use it lives in its own README, and no `docs/` document restates it.** The README is the one in the
namespace's own directory, or else the nearest one above it below `src/` — `auth/web` is taught by `src/auth/README.md`. `package.json` `exports`
is authoritative for the subpath names, `src/{ns}/mod.ts` for what a namespace exports, `config/namespaces.ts` for its classification and edges
(§4a), and `package.json` `sideEffects` for side-effect status. `validate-packaging` fails a published namespace that resolves to no README, and
`validate-namespace-graph` fails a table in this document that names a namespace's source directory or subpath. A README describes a subpath; what
_binds_ it is a prose rule (§7).

<!-- rule:forge-warden-not-imported-from-src --> **The `./warden*` subpaths are described by [`warden/README.md`][warden-readme].** Warden sits
outside `src/` as build-time tooling that Bun runs on `node:` modules, not a runtime namespace, so the README rule above reads `src/` namespaces
only. `package.json` lists its module subpaths, alongside the `./warden/canon/*.md` asset pattern the canon is read through.

### 3b. Internal Namespaces

**`crypto/primitives` is sealed-internal:** it is registered on the `sealedInternal` allowlist in `config/steps.config.ts`. The
allowlist is what lets a barrel exist without an export subpath (`namespace-design-sealed-barrel`).

<!-- rule:forge-crypto-primitives-sealed --> There is no `@y-core/forge/crypto/primitives` subpath to reach it by, and its parent `crypto` is a
container with no barrel of its own (§5k).

### 3c. A Surface Node Loads Is Published Prebuilt

**A surface a consumer's node process loads ships as a committed bundle under its own subpath.** Node refuses to strip types from a file under
`node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), deliberately and with no opt-out flag, so a consumer's oxlint cannot load
`@y-core/forge/tooling/lint` from source however forge is installed. `@y-core/forge/tooling/lint/plugin` is the bundle it names instead. The release
asset is a `bun pm pack` of the committed tree with no build step, and a consumer runs no `prepare` hook: committing the artifact is the only form
that reaches a consumer without the consumer building it. The cost is that a generated file can drift from its source, so a drift
check rebuilds each bundle on every gate run and fails on any difference. Which subpaths are bundled is the `forge.node` declaration
([`BUILD_TOOLING.md`][bt-2n] §2n).

**Playwright is the second such host, and forge cannot choose bun on the consumer's behalf.** A `playwright.config.ts` importing a forge subpath
dies at config load with the same error, and under bun a dev server playwright spawns binds where the browser cannot reach it — specs that pass
under `bunx playwright test` fail with `net::ERR_ABORTED` under `bunx --bun playwright test`. So a Playwright config, and a consumer's browser or
workerd spec, loads forge through committed bundles too. A bundle carries only what such a host needs, and a symbol a bun suite also wants stays
on its barrel as well. `tests/workerd/harness-consumer.workerd.ts` installs the tarball `bun pm pack` makes and loads every `forge.node` subpath
under node, so a surface a spec needs and forge never bundled fails in forge first.

<!-- rule:forge-published-no-oxlint-import --> **No published module shall import a build-time package, so oxlint's types are restated in
`types.ts`.** oxlint is a devDependency, and an import of its types would make every consumer of forge depend on it. The same constraint reaches
anything the plugin loads at runtime.

**A bundle keeps its package dependencies as imports instead of inlining them**, so the wrangler bundle imports `valibot` from the consumer's
install. A bundle may therefore import only `node:` builtins and the packages forge lists under `dependencies` or `peerDependencies` — the
harness bundle imports `wrangler`, the optional peer a consumer installs to use it.

### 3d. Publishing Non-Module Files and Asset Families

**A non-module file a consumer names by path is published too, or the facade has a hole in it**: `@y-core/forge/auth/schema.sql` is the standing
case, and the alternative is a reach into `node_modules/@y-core/forge/src/` that no rename inside forge would survive.

**Its `exports` value is a plain string, not a `{types, import}` object.** Tailwind's CSS resolver runs `conditionNames: ["style"]`, so neither
`types` nor `import` matches and an object entry is unreachable from `@import` however correct it looks.

**A family of assets is one subpath pattern, not one key per file.** `./ui/assets/css/*.css` is a Node subpath pattern — the supported replacement
for the directory exports removed in Node 17 — and `files[]` already ships the whole of `src/ui/`, so a new stylesheet is addressable the moment it
is written.

### 3e. Warden Serves Only Forge's Consumers

**Warden serves the repositories that already depend on `@y-core/forge`, and only those.** It ships inside forge rather than as its own package, so
adopting it means taking forge whole. For a Workers app that costs nothing, because forge is already a dependency. For a repository that does not
consume forge, it is a large dependency bought for a SQLite index and a CLI, and the exchange is not worth it.

A repository outside that set keeps its governing documents as plain markdown it owns, reached by reading: a directory listing picks the document,
its `## 0. Quick Reference` picks the section. Such a repository may still follow the canon's _shape_ — numbered sections, a Quick Reference, the
single-home rule — without being served by warden. A single-purpose tool in maintenance is the standing example: it follows the shape and stays a
non-consumer.

A non-consumer gets no `warden sync`, so its agent definitions and skills are its own to maintain, and they will drift from the fleet's unless
someone reconciles them. `docs/` is warden's corpus convention only where warden is in use. A repository that already uses that directory name for
something else is not obliged to rename it.

---

## 4. Namespace Classification

### 4a. Leaf Namespace Rules

The leaf rule is [`NAMESPACE_DESIGN.md`][nd-3a] §3a's, with §4c's primitives standing in for the canon's. **forge declares which namespaces
are leaf in `config/namespaces.ts` (`LEAF`)**, and `validate-namespace-graph` fails an enumeration of it anywhere in this document.

**A directory is a namespace only when it owns an export subpath.** `src/tooling/root/` has none — it is the `forge` binary's assembly and nothing
imports it — so it belongs to no namespace and contributes no edges. Classifying by directory instead of by subpath reports namespaces the package
does not have, and edges nobody can import.

**`tooling` is a container, not a namespace.** No `mod.ts` sits at the container root: each child owns its own subpath and is its own namespace.
`resolveNamespaces` matches by longest directory prefix, so a `tooling` namespace rooted at `src/tooling/` would swallow every one of them. The
container earns its name a second way: **every module under it qualifies for the build-time exemption** ([`LIBRARY_ARCHITECTURE.md`][la-1e] §1e), so
a Worker-reachable module under `src/tooling/` is a visible contradiction rather than an argument to re-litigate.

**The exemption is reachability, and a path is only evidence of it.** That section says so in those words: membership in `src/tooling/` does not
_confer_ the exemption, it makes the reachability answer obvious enough to check per file. Where the two come apart — `src/ui/assets/build/`, a
`guarded` entry for that reason, and the build-time modules of `testing`, the mixed-namespace case the same section settles — **the exemption
reaches a mixed namespace's build-time modules alone, and the burden sits on the caller.** [`TEST_RUNNERS.md`][testing-7f] §7f owns how `testing`
publishes such a module under its own subpath and off its barrel.

**`validate-import-boundary` is what makes that a fact rather than a convention.** It fails any source outside `src/tooling/` or
`src/ui/assets/build/` that imports one of their modules at value — by relative path or by package subpath, barrelled or not. The rule it enforces
is _stronger_ than the reachability that section states, and deliberately so: reachability alone is blind to a module no barrel exports yet, and
reachability computed over forge's own tree is exactly the set a per-file scan already sees. A type-only import is allowed, because it
is erased before anything is bundled; the layering it still represents is `validate-namespace-graph`'s to judge against a declared edge.

<!-- rule:forge-type-edge-declared --> It is erased at emit and so cannot create a runtime cycle (§2), but it is a coupling that a rename breaks. A
namespace whose every edge is type-only is integration all the same.

**Duplicated markup across a leaf boundary is the accepted cost, not an oversight.** `src/render/htmx/fragment.ts` restates the banner classes
`src/ui/core/alert.tsx` renders because sharing them would add a `render/htmx → ui/core` edge that `validate-namespace-graph` rejects — and it
would put every consumer of an htmx helper behind the SSR component tier for a class string. Both copies drift only in appearance, and both resolve
through the same `--status-*` tokens, where the coupling that matters lives.

### 4b. Integration Namespace Rules

See [`NAMESPACE_DESIGN.md`][nd-3b] §3b for what makes a namespace integration, the declare-every-edge rule, and the properties of the graph
walk that are load-bearing and not self-evident. What is local: edges are declared in `config/namespaces.ts` as `EDGES`,
`src/tooling/gate/checks/namespace-graph.ts` walks `src/**` and diffs against them, the excluded test files are `*.test.ts(x)` and
`*.browser.ts(x)`, and the primitives the walk exempts are §4c's rather than the canon's §3c.

**A type-only edge is what lets two namespaces name each other** (§4a): a mutually-naming pair is legal exactly while one direction stays `import
type` — flipping it to a value import would close a real cycle. Kind is therefore a rule, not an annotation, which is why the gate checks it in both
directions.

**The gate fails a cycle of `value` edges of any length**, so three namespaces naming each other in a ring are held to the same rule as a pair.
Every legal cycle in the declared graph is broken by a type edge.

**A declared edge can be narrowed to named files of its target** in `config/namespaces.ts` as `EDGE_MODULES`, and `validate-namespace-graph`
then fails any import from the source namespace, `import type` included, that reaches another file of the target.

### 4c. Foundational Primitive Namespaces — `result`, `crypto/primitives`, `context`, `validation`

`result`, `crypto/primitives`, `context` and `validation` sit **below** the leaf/integration split: **any namespace may import them without that
import counting as a layering violation.**

`result` is the single result primitive ([`FORGE_ERRORS.md`][eh-1] §1). Explicit error handling is cross-cutting, so `security`, `form` or
`storage` importing `result` is **expected**.

**The test is arithmetic, not taste: how many namespaces reach for it independently.** The count is the namespaces whose source imports it, which no
declared edge records. `context` and `validation` are reached for across near-supersets of the namespaces that reach for `crypto/primitives`, which
this section admits on this argument. A namespace that most others need is a primitive; declaring an edge per consumer instead would
describe the same graph while implying a choice each consumer made, and none of them did.

**The set is closed, so no primitive can reach back into a consumer.** `context` imports `validation`, `validation` imports `result`, and
`crypto/primitives` and `result` import nothing — every edge out of a primitive lands inside the set. That closure makes the carve-out safe.
Re-check it before admitting another member: a primitive that imported a leaf would put every consumer of the primitive behind that leaf.

`result` and `context` stay leaf (§4a); their concrete-file import paths keep them clear of the §2 guard without an exemption, while
`crypto/primitives` carries the linter exemption instead ([`NAMESPACE_DESIGN.md`][nd-2c] §2c). `validation` is leaf and is imported through its
barrel, which the same exemption already covers.

---

## 5. Growth Rules

### 5a. security — Transport-Layer Hardening Only

<!-- rule:forge-security-no-identity-import --> `security` is strictly transport-layer: CSP, CORS, origin verification, rate limiting, request
identity, webhook signing and verification. **It does not handle authentication, sessions, or permissions**: identity belongs in `auth` (§5h).

This is forge's map of the concerns [`BOUNDARIES.md`][boundaries-2b] §2b routes _out_ of a transport-security namespace:

| Concern | Correct home |
| --- | --- |
| CSRF token minting and verification | `form` — it reads the body |
| Session management and cookie storage | `session` |
| Authentication — sign-in, signed-in sessions, federated identity | `auth` (§5h) |
| Roles and permissions | `auth` (§5h) |
| API-key lifecycle — issue, rotate, revoke, verify | `auth` (§5h) |
| Timing-safe comparison and other primitives | sealed-internal `crypto/primitives` (§3b) |
| Input sanitization and schema validation | `form` and `validation` |

### 5b. ui/core — SSR Components Only

<!-- rule:forge-ui-core-no-dom --> `ui/core` renders on the Worker, where neither browser global exists; client behaviour lives in `ui/client`.

**`ui/core` keeps one flat barrel at any component count, a local departure from [`NAMESPACE_DESIGN.md`][nd-5c] §5c.** The canon names a
component count as a trigger for sub-barrels, because past it a barrel stops being scannable. forge declines that trigger for `ui/core`: its barrel
is one export line per component file, with that component's types beside it, so a reader finds a component by searching for its name at any
count, and splitting it would add a level to scan without changing what a consumer imports.

<!-- rule:forge-ui-control-one-barrel --> **`ui/controls` intentionally shadows the `ui/core` control names** — `Input` and its siblings,
unbound from `ui/core` and bound from `ui/controls` — and neither side is renamed, so a module holding both spellings of one name cannot show a
reader which variant a call site renders. The bound variants are [`UI_SSR_COMPONENTS.md`][usc] §2c's.

**Growth rulings on the second-tier primitives** (the daisyUI set) — the candidates declined, and the one absorbed into an existing export:

| Candidate | Ruling | Why |
| --- | --- | --- |
| `List` | **rejected** | A `<ul>` with `divide-y` and `Stat`/`Card` rows is already expressible; a component would be a class string with a name, which is what the `@utility` layer is for, not `ui/core`. |
| `Rating` | **rejected** | It is a `RadioGroup` whose items paint a glyph — a skin, not a primitive. A consumer composes `RadioGroup.Item` with an `Icon`; the corpus shows the composition instead of shipping it. |
| `Swap` | **rejected** | A `Toggle` whose two children swap on `:has(:checked)`; the `Toggle` already carries the state hook, so the swap is two `group-has-[:checked]:` utilities on the consumer's children. |
| `RadialProgress` | **rejected** | A conic-gradient over `<progress>` semantics has no accessible value beyond what `Progress`/`Meter` already announce, and a SVG ring would be the first canvas-style drawing in `ui/core`. |
| `Calendar` | **rejected** | Needs a client controller, locale and calendar-system handling, and keyboard grid navigation — an application-layer widget, out of scope for the primitive set before v1.0.0. |
| `SpeedDial` | **rejected** | A floating action button earns its place only on a screen with no toolbar and no header primary, which the primitive set does not target, and its `asChild` action could not close the panel because invoker commands are button-only. A consumer composes `Popover` with `Button` rows instead. |
| `Megamenu` | **`Navbar` growth, not an export** | Not a new export: a `NavMegaMenu` item renders as a wide `Popover` of `NavGroup` columns, which hold links and slots, beside a disclosure twin for the collapsed panel. `role="menu"` is wrong for a block of links, so it is `Popover` plus `<nav>`, not `core/Menu`. |

The marketing and effect set (hero, footer, mockups, mask, hover-3D, hover gallery, aura, text rotate, countdown, diff, chat bubble) is app-level
composition, not a primitive, and is ruled out as a class.

### 5c. app — Bootstrap and Pipeline Builders

<!-- rule:forge-pipeline-builders-two --> `app` owns bootstrap and the `definePage` / `defineAction` pipeline builders; two do not earn a namespace,
and a third would.

**The trigger counts the builders `createHandlerFactory` hands out, not modules.** `HandlerFactory`'s members are the only way a consumer reaches a
builder, so a third member is a third variant. Both builders share one internal submission-pipeline module inside `app`; factoring a sequence out of
them is an implementation seam and keeps the count at two, so it does not fire the rule ([`ROUTING_AND_MIDDLEWARE.md`][ram-2d] §2d).

### 5d. http — Responses, Headers and Paths

`http` is the canonical home for response builders, header value classes and URL paths — never `@remix-run/headers` directly. A new HTTP output
concern — a JSON response builder, a streaming helper, content negotiation — is added here rather than in the namespace that first needs it.

**Escaping is not an HTTP output concern, and lives in `html` (§5m)**, which `http` imports at value.

### 5e. Exported Factory and Type Naming Convention

The verbs are [`CODE_RULES.md`][cr-1d] §1d's and the type suffixes [`NAMESPACE_DESIGN.md`][nd-4b] §4b's. To match a new name
against forge's existing ones, read the barrels: `src/{ns}/mod.ts` lists each namespace's factories and types. `ok` / `err` are the documented
exception ([`FORGE_ERRORS.md`][eh-1a] §1a).

**`authNav`, `authEnrolmentPaths`, `routePaths` and `fragmentResponse` are the carve-out from verb-first function names** ([`CODE_RULES.md`][cr-7e]
§7e): each is named for the value it returns, and renaming it would break every consumer for no gain in clarity. A new export is verb-first.

**An adapter is named by the contract it fulfils; the backing is the argument's type**: `createUserStore(db: D1Client)`, never `createD1UserStore`,
because the product beneath an adapter is a detail a later adapter may change (`createD1Client` is product-named only because it wraps D1's own
API). A second adapter for the same contract takes the name of what distinguishes it: a Durable Object store beside `createChallengeStore`
would be `createDurableChallengeStore`.

### 5f. ui/client — Where a Browser Controller Belongs

**A new browser controller, signal, or lazy-loaded resource goes to `ui/client`.** These are the things that only exist once a document is live: a
mount controller that binds behaviour to an element, a signal other code subscribes to, a module fetched on demand. None of them has a home in
`ui/core`, which renders markup on the server and stops there (§5b).

<!-- rule:forge-client-not-worker-reachable --> The line is what executes the code, not what it is about: an import alone pulls browser globals into
the server bundle ([`BOUNDARIES.md`][boundaries-1] §1). A component that needs behaviour is therefore built as two pieces: the markup in `ui/core`,
and the controller in `ui/client` that finds it by its `data-*` hooks. The mechanism — the mount contract, the signal API, the lazy-loading seam —
is in [`UI_CLIENT_RUNTIME.md`][ucr-2] §2.

### 5g. tooling — Where a Developer-Facing Tool Belongs

**A new command, gate check, lint rule or release step goes to one of the `tooling` namespaces.** Pick by the artifact the tool acts on: the
command surface and its flag parsing are `tooling/cli`, terminal output is `tooling/term`, a validator the gate runs is `tooling/gate` (and a check
is a function, not a script — [`BUILD_TOOLING.md`][bt-2i] §2i), a lint rule is `tooling/lint`, a release step is `tooling/release`, reducing a
working tree to its skeleton is `tooling/curate`, a Cloudflare API call is `tooling/cf`, a D1 migration, compose, backup or seed verb is
`tooling/db` ([`DATABASE_MANAGEMENT.md`][dm]), the pieces every app's `playwright.config.ts` shares are `tooling/playwright`, and driving an
external builder is `tooling/assets` ([`ASSET_PIPELINE.md`][ap-2c] §2c).

**Rule data that both `tooling/gate` and `tooling/lint` read lives in `tooling/lint`, because that is the direction with no cycle.** Held in
`tooling/gate`, the rule catalogs would make the pair name each other at value, which `validateNoValueCycles` rejects (§4b).

<!-- rule:forge-build-time-not-worker-reachable --> Unreachability is what earns every module here the build-time exemption from the Web-APIs-only
rule — the exemption is the unreachability and the path is the evidence (§4a), which `validate-import-boundary` checks per file. So a tool placed
here may use Node APIs, and a module a Worker path imports shall not. Reaching for a `tooling` namespace to escape the Web-APIs rule for something a
request handler runs is the one way to get this wrong, and the step fails it. **The converse does not hold:** `@y-core/forge/testing/snapshot` reads
`node:fs` and is never Worker-reachable, and still belongs to `testing` — a test fixture is none of the artifacts above.

**`TOOLING_CROSSINGS` in `config/exemptions.ts` lists the only sources outside `tooling` that import it at value**: `testing/d1/migrations.ts`
and `testing/d1/bun.ts`, which load the host config through `tooling/db`'s loader so a test and `forge db` apply the same migrations, and
`testing/harness.ts`, which arms a build as `forge cf dev` does. Each is off every Worker path and off the `testing` barrel. No other source outside
`tooling` shall import it at value.

### 5h. auth — Identity, and Only the Domain of It

**`auth` owns identity: who a user is, which credentials prove it, and what a session may then do.** Any further credential, role or permission
belongs here too — §5a routes each out of `security`, which stops at the request.

**The namespace produces no `Response`, renders no markup and touches no `Session`.** A route that mounts a sign-in page, a view that renders one,
and a middleware that guards one are the web layer's, published under its own subpath. That split, which `logging` and `logging/viewer`
already carry, keeps `auth` testable with no authenticated world to build first ([`BOUNDARIES.md`][boundaries-2c] §2c).

**`@y-core/forge/auth/web` is that web layer**: anything in the capability that builds a `Response`, reads or writes a `Session`, parses a form
body or emits markup belongs there and nowhere else.

<!-- rule:forge-auth-no-web-import --> **The edge is one-way.** A domain rule that wants to redirect, or a store that wants to 404, is reaching
across the split: the rule returns a reason, and the web layer alone decides what `Response` that reason becomes. The mechanism is
`validateNoValueCycles` in `src/tooling/gate/checks/namespace-graph.ts`, which fails any namespaces that name each other at value — so the first
domain module to import the web layer fails the graph. That is also why `authReturnPath`, the helper that reduces a `?next=` value with
`safeRedirectPath`, sits in `auth/web`: in `auth` it would create an `auth → http` edge.

**`auth-federation`'s `auth/oidc` and `auth/provider` inherit the rule unchanged.** Each is a domain namespace publishing its own subpath: it may
name `auth`, `auth` may name none of them, and the routes and callback pages that mount either are `auth/web`'s.

<!-- rule:forge-auth-passkey-attrs-from-contract --> **The browser half lives with the namespace whose server half stamps its contract.** The
passkey controller is `src/auth/client/passkey.ts`, published through `./auth/client`, and reads the `PASSKEY_*` contract from `auth` — pure data
with no imports, so the domain namespace stays Worker-safe and the browser bundle takes only the constants. A hand-rendered root's literal drifts at
the first rename. `ui/client` keeps the runtime it lends, and `ssrBoundaryStep` names both client directories.
Nothing auth-specific goes in `ui/contracts` or `ui/client`.

### 5i. Dev-Only Relaxations — a `#relax` Module, Never a Boolean on a Production Option

<!-- rule:forge-relax-dev-module --> `rateLimit`'s absent binding is the standing case: a Worker admits it only when
one of the armed builds [`src/tooling/cf/README.md`][cf-readme] lists built it.

**The reason is where the boolean could be set from.** A boolean such as `rateLimit({ required: false })` would sit on a production
option, so a shared middleware module both entries import could set it, and a missing `RATE_LIMITER` binding in production would then disable
rate limiting in silence. A `#relax` module is
chosen when the Worker is bundled, so whether a deployed Worker can relax is a fact about how it was built rather than a promise about a call site.

<!-- rule:forge-cf-no-ambient-dev-condition --> **Each hook imports its relaxation through forge's own `imports` map, and default resolution picks
the strict stub.** Every `#relax/*` entry in `package.json` maps the `forge-dev` condition to a `*.dev.ts` beside the hook and `default` to a
`*.strict.ts` stub answering strict. Bun, `bun check`, a plain `wrangler dev` and `wrangler deploy` resolve `default`, so a deployed bundle holds no
relaxation logic at all. The two targets export the same name under one `@internal` `Relax*` type in its `types.ts`, so they cannot drift in shape.

**The condition selects the module, and the `__FORGE_DEV__` define arms it.** A dev module answers relaxed only in a build that defines
`__FORGE_DEV__` as `true`. `./relax` is that check's one home, and each dev module, forge's or an app's, routes its behaviour through `whenArmed`
with the strict export as the other branch, so the strict answer has one home too. A bundle built under `forge-dev` without the define is still
strict. Each armed build sets both, in wrangler's process only: `forge cf dev`, `forge cf build --dev` and the test harness's
`serveWorker({ dev: true })` ([`src/tooling/cf/README.md`][cf-readme] is the one list).

<!-- rule:forge-cf-armed-never-deployed --> **`validate-deploy-unarmed` refuses each way a deploy could ship an armed Worker**, on the `static`
tier, with no option that removes it; `forge cf build --dev` writes only under `.forge/` and marks what it writes.

<!-- rule:forge-cf-deploy-through-forge --> **Every committed deploy goes through forge, because only forge judges the bundle wrangler
uploads.** Each of its deploy commands, which [`src/tooling/cf/README.md`][cf-readme] lists, refuses every setting above, then builds the
Worker in a dry run and refuses any development module, armed file or armed banner in it before wrangler uploads anything. Wrangler run
directly, or through its GitHub action, uploads a bundle nothing judged.

**`warden/claude/settings.json` denies no deploy command, because stopping a deploy an agent types is the consumer's job.**
`validate-deploy-unarmed` and `forge cf sync --check` ([`src/tooling/cf/README.md`][cf-builds]) judge committed deploys only, and forge cannot see
a typed command. The fleet settings rest on a precondition each consumer owns and forge does not check: the workspace an agent runs in holds no
Cloudflare credential. A consumer whose agent workspace holds one may keep a deny in its `settings.local.json`; that is its call. A deny on
`forge cf deploy` also blocks `forge cf deploy --check`, which judges the bundle and deploys nothing. A deny on `wrangler deploy` matches only the
command an agent types, not the wrangler that forge starts, so forge's deploy commands still run.

**The arming check is published on a subpath only a development build resolves.** `./relax` maps `types`, `forge-dev` and `bun`, and no `default`,
so a Worker bundled without `forge-dev` fails to resolve it rather than shipping an arming check. Bun resolves it because an app's tests run there,
and nothing defines `__FORGE_DEV__` in a test run, so it answers strict. A strict twin under `default` is refused: it would let a production module
import the helper and deploy the relaxed function beside it. `forge.devOnly` lists `./relax`, so rule C below holds an app's import of it.

**A hook keeps its public signature and takes no relaxation.** The relaxation enters through an `@internal` function taking it as its last
parameter, bound where the `#relax` import is read — passed in by the hook, as `rateLimit` does to `limitRequests`, or bound as its own default, as
`withExtraOrigins` does — and never as a public function's default parameter, which a consumer reaches. No barrel exports it.

**The check holds it in three places**: `validate-dev-boundary` fails a production module importing a `*.dev.ts` (rule B) and a value import of a
dev-only subpath outside one (rule C), through `#` specifiers too; `validate-dev-bundle` proves the built bundle on the `scheduled` tier; and
`validate-deploy-unarmed` fails a deploy that would read an armed artifact or carry a development setting.

<!-- rule:forge-relax-alias-import --> **An app has one relaxation alias, `#app/relax`, and a new relaxation is an export on its pair** —
`./src/app/relax.dev.ts` under `forge-dev`, `./src/app/relax.strict.ts` under `default` — never a new alias or pair, so what a development build
loosens is auditable in one file pair; `validate-dev-boundary` fails any other app `imports` entry carrying `forge-dev`. A path import pins the
strict file under every condition. A fake binding is still `testing`'s. The recipe is [`src/relax/README.md`][relax-readme].

<!-- rule:forge-relax-dev-export-typeof --> `bun check` reads only the strict file, so the annotation alone holds a dev export's shape.

**Where a relaxation is legitimate in production, it stays an explicit literal** — `csrf: { subject: false, … }`, which a grep finds
([`INPUT_VALIDATION.md`][iv-3a] §3a); a `#relax` module is for the ones that are not.

### 5j. `render` — One Namespace per Renderer

**`render/` is a container, not a namespace.** It holds one child per renderer and owns no code of its own. The shape is precedented by
`tooling/`: the parent directory names a concern, and every namespace under it is classified, documented and gated separately.

<!-- rule:forge-child-namespace-edge --> A renderer's own children are namespaces too, matched by the same longest-prefix rule, so
`@y-core/forge/render/pdf/fonts` is a namespace `render/pdf` reaches like any other.

<!-- rule:forge-http-no-renderer-import --> **A renderer goes in its own child, never in `http`.** `http` owns the _response_ — `htmlResponse` and
`pdfResponse` — and takes the body without knowing how it was made, which keeps the dependency one-way and a renderer's engine off the response
path.

<!-- rule:forge-component-one-props --> `children` travels inside the props — or, for content laid out in a grid, in named props such as
`render/pdf`'s `Table` `header` and `rows`, each cell lowered as `children` is. The single-argument shape is what forge's JSX runtime calls
(`src/render/jsx/jsx-runtime.ts`, `FC<P>` in `src/render/jsx/types.ts`), so the same component is callable by hand and as JSX, and a second call
convention never has to be kept in step with the first.

**A renderer that takes markup depends on `render/jsx` at value and publishes its own `jsx-runtime`.** `jsx()` builds a descriptor rather than
calling the component, so the renderer lowers the tree itself, and recognising a fragment means holding the `Fragment` marker — a value import,
which is why `render/pdf` is not a leaf. The runtime is its own because TypeScript resolves the `JSX` namespace through `jsxImportSource`:
`@y-core/forge/render/pdf/jsx-runtime` admits a component answering with a `PdfElement` and declares no intrinsic elements, so `<div>` is a mistake
rather than a fallback. Widening `./render/jsx/jsx-runtime` instead would let a PDF component stand where `renderToString` is called, which is the
guarantee that runtime exists to keep.

**Inside `render/pdf`, components carry bare names.** `Text`, `Row`, `Stack` and `Box` are the spelling, and this is a deliberate carve-out from
[`CODE_RULES.md`][cr-7] §7's domain-word requirement: the namespace qualifier is the domain word at every call site, and `pdf.Text` reads as a
domain-scoped name that `PdfText` would only repeat. The carve-out covers `render/pdf`'s component names only — a factory, a type or a constant
leaving the barrel takes its domain word as usual (§5e), and so does every other renderer. **A bare name may mean something else in another
namespace**: `ui/core`'s `Stack` layers its children where `render/pdf`'s sequences them, and a file importing both aliases one.

**`render/pdf` is a document engine, not a browser.** It takes no HTML and no CSS: a document is composed from components, not from a stylesheet.
Complex-script shaping, runtime SVG, AES encryption, signatures and AcroForms are out of scope, and so is reading an existing PDF beyond its
attachments.

**`render/pdf`'s `maxPages` is a runaway guard, not a formatting choice.** It bounds pagination itself rather than being compared to its result, so
an overrun builds no page past the ceiling and produces no bytes, never a truncated file. A long document raises the ceiling in the call that
renders it, so that the bound is visible in the code rather than discovered in production.

**`tagged` follows `fonts`.** A structure tree over the base-14 faces conforms only as far as whatever face the viewer substitutes, and that face
is not a property of the file. The default therefore follows the one thing that decides whether the output can conform at all, and a caller who
embeds a face gets an accessible document without a second option.

**A word wider than its column overflows rather than being cut mid-word**, because in a legal document a silently broken word reads as a different
word. `breakWord` is the per-run opt-in, for a run where a cut is the lesser evil.

**PDF/A-1 is not admitted.** It is a PDF 1.4 part, and it forbids both the cross-reference stream and the object streams that make a tagged file
affordable. Admitting it would mean a second, worse writer path for an obsolete part.

**`@y-core/forge/render/markdown` holds the CommonMark and GFM engine and the dialect constructs any app could compose, and nothing that decides
what a particular app's markdown means.** A construct is parameterised wherever an app would differ: callout kinds are an argument, an embed's id is
what the app's `embedId` answers, and a wiki link's target stays the raw text the app resolves. A fixed set of kinds, an id format, a target
resolver, the schemes a `createUrlPolicy` is given and the `rel` a link carries, the elements only that app writes, and the handlers that write an
app's classes stay in the app, because each is a decision about that app's pages. **An element and attribute allow-list covering what forge's own
default handlers emit is forge's**, because it describes forge's output rather than any app's meaning: it is opt-in and frozen, and the caller
spreads it into a schema that still carries the caller's own `url` policy. Every node type a construct produces is declared in the namespace's own
types, so no consumer augments forge's tree across the package boundary.

**`@y-core/forge/render/markdown/editor/client` is the CodeMirror viewport for the same markdown, and it sits under `render/markdown`, not `ui`**,
because under `ui/client` (§5f) every consumer would have to install CodeMirror, its optional peer. It is browser-only by its `client` segment
([`BOUNDARIES.md`][boundaries-1] §1) and takes the dialect it decorates as an injected option. **The editor imports exactly two modules from
`render/markdown`: the pure editing core, `src/render/markdown/editing.ts`, and the Trusted Types policy name,
`src/render/markdown/trusted-types.ts`** — neither touches the DOM or CodeMirror, so a Worker imports them too, and the viewport and a textarea
adapter edit with the renderer's own parser. **The viewport's `html` rendering takes its HTML from the dialect's `html` option, never from the
renderer**, so a page that never shows `html` never loads it. `EDGE_MODULES` in `config/namespaces.ts` narrows the edge to those two files, type
imports included, so `validate-namespace-graph` holds the limit (§4b).

**`@y-core/forge/render/markdown/editor/textarea/client` binds the same core to a plain `<textarea>`, and sits beside the viewport rather than in
`ui/client`.** It is a browser controller, which §5f sends to `ui/client`, but there it would give that namespace an edge into the markdown
engine. Here it shares the viewport's one core and loads no CodeMirror, so an app without the peers can use it. It imports
`src/render/markdown/editing.ts` and `src/ui/client/dom.ts` and nothing else from either namespace, and `EDGE_MODULES` narrows both edges.

### 5k. `crypto/keyring` — Values Signed or Sealed Under the App's Own Root Secret

<!-- rule:forge-keyring-not-auth-ring --> **A value an app stores and reads back under its own secret is sealed through
`@y-core/forge/crypto/keyring`.** A webhook secret, a third-party token, any credential in a row: the consumer names the purpose and the row it
binds, and the namespace owns the ring, its subkeys and the frame. None of it is identity (§5h): a row sealed under the auth ring pins its secret.

<!-- rule:forge-container-no-export --> **`crypto` is a container, like `storage` and `render`: it has no barrel and no export entry, and holds a
published child and a sealed one.** `crypto/keyring` is the published child; `crypto/primitives` is the sealed one (§3b). Code that serves one other
namespace's concern lives in that namespace instead — the UUIDv7 set in `storage/db`, the WebAuthn wire formats in `auth/passkey`.

**A keyed stand-in for an id, and a value the app signs and later checks, route here too**, never to an HMAC hand-rolled over Web Crypto. Each
derives its subkeys under a label of its own, so neither shares a key with a sealed frame or with what forge signs. CSRF tokens, R2 signed URLs and
`session`'s values sign under a `KeyRing` too, each under a purpose of its own.

**`crypto/keyring` is a leaf that edges point into, and it names none of its importers.** Which namespaces import it is declared in
`config/namespaces.ts` (`EDGES`), not here. `auth` seals its TOTP secrets through the same functions; `crypto/keyring` imports only the
`crypto/primitives` and `result` primitives (§4c).

**Webhook secrets stay `whsec_` strings in `security`, the one HMAC consumer keeping its own key.** A third party signs with the same secret, so its
bytes and encoding are not forge's to choose. What it shares with `crypto/keyring` is the strength rule, which is [`SECURITY_HARDENING.md`][sh-8]
§8's.

### 5l. `security` — Webhook Message Authentication, by Local Ruling

**`createWebhookSigning` is `security`'s, although its `verify` reads the body and [`BOUNDARIES.md`][boundaries-2a] §2a does not list
it.** A webhook signature authenticates the whole message and is a transport artefact; [`BOUNDARIES.md`][boundaries-2c] §2c sends CSRF to
`form` because it reads one form field. No other home holds: a `webhook` namespace would be one file and fails
[`NAMESPACE_DESIGN.md`][nd-5a] §5a, `form` parses forms, `auth` is user identity, and `http` owns output.

<!-- rule:forge-webhook-signer-per-env --> A signer imports each secret's key once and keeps it, so one built per request re-imports every key
each request.

### 5m. `html` — Safe-Markup Primitives

**`@y-core/forge/html` holds the primitives that keep rendered markup safe** — escaping, URL scheme checks, the `html` tag, and the `SafeHtml`
type they agree on; `src/html/mod.ts` is the list. A primitive takes a value and returns markup or a verdict on it. Rendering a
component, building a fragment and answering a request are `render/*`'s and `http`'s.

**`html` is a leaf, and sits below both of its consumers.** `render/jsx` escapes through it and `http` types an HTML body with its `SafeHtml`, so
holding the primitives in either would make the other depend on it for a function that is not its concern.

**`render/markdown` keeps its own escaper and URL policy, and stays a leaf.** Its escaper writes the hex references CommonMark conformance
expects. Its `UrlPolicy` keeps or drops an attribute under the protocols the caller lists, where `safeUrl` checks a fixed set and rewrites a miss
to `#`. The contracts differ, so depending on `html` would give the engine an edge for a function it does not call.

**Pre-styled markup is not a primitive.** The htmx status banners carry forge's status classes and answer a swap, so they are `render/htmx`'s, and
`html` emits no class string.

---

## 6. When to Add a New Namespace

See [`NAMESPACE_DESIGN.md`][nd-5] §5 for the criteria a new namespace shall meet and the checklist it shall clear before merge.

---

## 7. Binding a Subpath to Its Governance

**A subpath is bound by a prose rule, not by being named.** A README or a table row tells a reader that `./router` exists and how to use it. It does
not tell them which rule decides what may go in there, what may not, and what the namespace is answerable to — and a subpath named nowhere but in a
table row is governed by nothing, however complete the table looks.

**Every published subpath is bound by at least one prose rule, or is declared exempt with its reason.** A rule binds a subpath by naming it in
prose: `./ui/client` is bound by §5f, `./http` by §5d, `./tooling/*` by §5g. An exemption is as good as a rule when the reason is stated — the
`./render/jsx/jsx-runtime` family is written by the compiler and reached by no author, so no rule about what belongs there could be acted on.

**Existence only.** The reconciliation runs both ways — every subpath has a rule, and every rule names a live subpath — and it asks nothing about
whether the rule is any good. Adequacy is a judgement a check cannot make, and a check that pretended to make it would be trusted for a guarantee it
never gave ([`AGENT_GUIDE.md`][ag-5c] §5c).

**Never a hand-maintained register.** The binding is derived from the citations in the prose and the `exports` map, so it cannot fall out of date
with either — the reason [`AGENT_GUIDE.md`][ag-5c] §5c registers no documents. The rule register maps no subpath to a rule; it holds each rule's
statement and detectors, reconciled with the prose ([`SOURCE_OF_TRUTH.md`][sot-5] §5).

<!-- rule:forge-subpath-bound --> `validate-docs` **fails** on an unbound subpath, so an unbound one never reaches a release.

**This rule lives here rather than in the canon, and that placement is deliberate.** It is about a repository with an `exports` map, so
`canon/libs/` is where it would be portable to — but it has been measured against exactly one corpus, forge's. It is promoted to the canon when a
second repository needs it.

[ag-5c]: ../warden/canon/shared/AGENT_GUIDE.md#5c-no-document-register-agents-and-the-review-skill-are-reconciled
[ap-2c]: ./ASSET_PIPELINE.md#2c-the-namespace-orchestrates-builders-and-is-not-one
[boundaries-1]: ../warden/canon/libs/BOUNDARIES.md#1-ssr-versus-browser--the-hard-runtime-boundary
[boundaries-2a]: ../warden/canon/libs/BOUNDARIES.md#2a-what-belongs-at-the-transport-layer
[boundaries-2b]: ../warden/canon/libs/BOUNDARIES.md#2b-what-does-not
[boundaries-2c]: ../warden/canon/libs/BOUNDARIES.md#2c-why-identity-is-application-layer
[bt-2i]: ./BUILD_TOOLING.md#2i-checks-are-functions-not-scripts
[bt-2n]: ./BUILD_TOOLING.md#2n-a-node-reached-export-is-declared-under-forgenode
[cf-builds]: ../src/tooling/cf/README.md#checking-the-workers-builds-deploy-commands
[cf-readme]: ../src/tooling/cf/README.md#running-the-app-locally
[cr]: ../warden/canon/shared/CODE_RULES.md
[cr-1d]: ../warden/canon/shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors
[cr-7]: ../warden/canon/shared/CODE_RULES.md#7-name-distinctiveness-rule
[cr-7e]: ../warden/canon/shared/CODE_RULES.md#7e-casing-prefixes-and-exports
[dm]: ./DATABASE_MANAGEMENT.md
[eh-1]: ./FORGE_ERRORS.md#1-result-monad
[eh-1a]: ./FORGE_ERRORS.md#1a-the-unified-result-primitive-okerr-result-and-toerror
[iv-3a]: ./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[la]: ./FORGE_STRUCTURE.md
[la-1e]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability
[nd-1]: ../warden/canon/libs/NAMESPACE_DESIGN.md#1-barrel-rules-and-export-discipline
[nd-2]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2-no-sibling-barrel-import-rule
[nd-2c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2c-granting-an-exemption
[nd-3a]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3a-leaf-namespace-rules
[nd-3b]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3b-integration-namespace-rules
[nd-4b]: ../warden/canon/libs/NAMESPACE_DESIGN.md#4b-option-and-shape-type-suffixes
[nd-5]: ../warden/canon/libs/NAMESPACE_DESIGN.md#5-when-to-add-a-new-namespace
[nd-5a]: ../warden/canon/libs/NAMESPACE_DESIGN.md#5a-criteria-for-a-new-namespace
[nd-5c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#5c-extraction-triggers
[ram-2d]: ./ROUTING_AND_MIDDLEWARE.md#2d-the-shared-submission-pipeline
[relax-readme]: ../src/relax/README.md
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[sot-2b]: ./SOURCE_OF_TRUTH.md#2b-enforced-rules
[sot-5]: ./SOURCE_OF_TRUTH.md#5-the-rule-register
[testing-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[ucr-2]: ./UI_CLIENT_RUNTIME.md#2-mount-controllers
[usc]: ./UI_SSR_COMPONENTS.md
[warden-readme]: ../warden/README.md
