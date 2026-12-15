---
title: Namespace Design
description: "Forge's namespace rulings: publishing a subpath, leaf and integration membership, the primitives below the split, where a new concern goes, and subpath binding."
audience: internal
---

# Namespace design

> Owns forge's own namespace rulings: how a subpath is published and where it is described, which namespaces are leaf and which edges are
> declared, the primitives below that split, where each new concern goes, and how a subpath is bound to the rule that governs it.
>
> Reader: a contributor who adds a module, a namespace or a subpath to forge, or who reviews where one went.
>
> Defers to: [`NAMESPACE_DESIGN.md`][nd] for barrel discipline, the no-sibling-barrel guard, the leaf/integration split and the criteria a new
> namespace meets; [`FORGE_STRUCTURE.md`][fs] for the facade and runtime-only rulings these serve; [`CODE_RULES.md`][cr] for the coding rules
> inside a namespace; `package.json` `exports` for the subpath names, and `src/{ns}/mod.ts` for each namespace's export list; each namespace's
> README for what it is and how to use it (§3a).

---

## 0. Quick Reference

- §3 Publishing a subpath: where a namespace is described, and what a subpath may publish
- §3a A namespace is described by its own README: the one pointer, and which file is authoritative for which fact
- §3b A namespace with no barrel has no subpath: `crypto/primitives`, reached through its files
- §3c A surface Node loads is published prebuilt: committed bundles, and the build-time packages a published module bars
- §3d Publishing non-module files and asset families: a file named by path, a plain-string value, one pattern per family
- §4 Classifying a namespace as leaf or integration: the leaf/integration split
- §4a Leaf namespace rules: no cross-namespace forge imports beyond the §4c primitives
- §4b Integration namespace rules: where edges are declared, and what the graph gate proves
- §4c Foundational Primitive Namespaces: `result`, `crypto/primitives`, `context` and `validation` sit below the split
- §5 Where each new concern goes: what each namespace may hold, and what it routes out
- §5a security — transport-layer hardening only: what goes to `auth` instead
- §5b ui/core — SSR components only: the server/browser split with `ui/client`, one flat barrel, and the deliberate `ui/controls` shadowing
- §5c app — bootstrap and pipeline builders: the third-builder trigger and what counts toward it
- §5d http — responses, headers and paths: the canonical home for what a handler sends, and why escaping is not part of it
- §5e Exported factory and type naming convention: a verb for every function, the contract class, and type suffixes
- §5f ui/client — where a browser controller belongs: controllers, signals, and lazy-loaded resources
- §5g tooling — where a developer-facing tool belongs: which `tooling` child, and why none of it is Worker-reachable
- §5h auth — identity, and only the domain of it: what `auth` owns, and the split that keeps a `Response` out of it
- §5i Dev-only relaxations live in `#relax`: the condition, the define, the checks
- §5j `render` — one namespace per renderer: the call shape, the JSX edge, `render/pdf` rulings, what `render/markdown` leaves to an app
- §5k `crypto/keyring` signs or seals under the app's secret: what routes here, and the one HMAC key kept apart
- §5l `security` — webhook message authentication, by local ruling: why a body-reading signature check is transport-layer
- §5m `html` — safe-markup primitives: what belongs here, and why it is a leaf below both `http` and `render`
- §5n `security` — a shared-secret header check, by local ruling: why a check against one deployment secret is not an API key
- §5o `services/` — external delivery service clients: admission, one capability per child, the dev subpath and its log exception
- §5p `security` — bot signature verification, by local ruling: why classifying a request's signer is transport-layer, not identity
- §7 Binding a subpath to its governance: a prose rule binds a subpath, and naming it does not

---

## 3. Publishing a subpath

### 3a. A namespace is described by its own README

**What a namespace is and how to use it lives in its own README, and no `docs/` document restates it.** The README is the one in the
namespace's own directory, or else the nearest one above it below `src/` — `auth/web` is taught by `src/auth/README.md`. `package.json` `exports`
is authoritative for the subpath names, `src/{ns}/mod.ts` for what a namespace exports, `config/namespaces.ts` for its classification and edges
(§4a), and `package.json` `sideEffects` for side-effect status. `validate-packaging` fails a published namespace that resolves to no README, and
`validate-namespace-graph` fails a table in this document that names a namespace's source directory or subpath. A README describes a subpath; what
_binds_ it is a prose rule (§7).

<!-- rule:forge-warden-not-imported-from-src --> **The `./warden*` subpaths are described by [`warden/README.md`][warden-readme].** Warden sits
outside `src/` as build-time tooling that Bun runs on `node:` modules, not a runtime namespace, so the README rule above reads `src/` namespaces
only. `package.json` lists its module subpaths, alongside the `./warden/canon/*.md` asset pattern the canon is read through.

### 3b. A namespace with no barrel has no subpath

**`crypto/primitives` has no barrel and no subpath.** It is a namespace because `PRIMITIVES` in `config/namespaces.ts` declares it (§4c), and
each module that uses it imports the file that holds what it takes ([`NAMESPACE_DESIGN.md`][nd-2] §2).

<!-- rule:forge-crypto-primitives-no-subpath --> There is no `@y-core/forge/crypto/primitives` subpath to reach it by, and its parent `crypto` is a
container with no barrel of its own (§5k).

### 3c. A surface Node loads is published prebuilt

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

<!-- rule:forge-published-no-oxlint-import --> **oxlint's types are restated in `types.ts`.** oxlint is a devDependency, and an import of its types
would make every consumer of forge depend on it. The same constraint reaches anything the plugin loads at runtime.

**A bundle keeps its package dependencies as imports instead of inlining them**, so the wrangler bundle imports `valibot` from the consumer's
install. A bundle may therefore import only `node:` builtins and the packages forge lists under `dependencies` or `peerDependencies` — the
harness bundle imports `wrangler`, the optional peer a consumer installs to use it.

### 3d. Publishing non-module files and asset families

**A non-module file a consumer names by path is published too, or the facade has a hole in it**: `@y-core/forge/auth/schema.sql` is the standing
case, and the alternative is a reach into `node_modules/@y-core/forge/src/` that no rename inside forge would survive.

**Its `exports` value is a plain string, not a `{types, import}` object.** Tailwind's CSS resolver runs `conditionNames: ["style"]`, so neither
`types` nor `import` matches and an object entry is unreachable from `@import` however correct it looks.

**A family of assets is one subpath pattern, not one key per file.** `./ui/assets/css/*.css` is a Node subpath pattern — the supported replacement
for the directory exports removed in Node 17 — and `files[]` already ships the whole of `src/ui/`, so a new stylesheet is addressable the moment it
is written.

---

## 4. Classifying a namespace as leaf or integration

### 4a. Leaf namespace rules

The leaf rule is [`NAMESPACE_DESIGN.md`][nd-3a] §3a's, with §4c's primitives standing in for the canon's. **forge declares which namespaces
are leaf in `config/namespaces.ts` (`LEAF`)**, and `validate-namespace-graph` fails a catalog table, a `Composes` table or a classification column
in this document.

**`src/tooling/root/` has no export subpath, so it is no namespace** ([`NAMESPACE_DESIGN.md`][nd-3d] §3d): it is the `forge` binary's assembly,
nothing imports it, and it contributes no edges.

**`tooling` is a container, not a namespace.** No `mod.ts` sits at the container root: each child owns its own subpath and is its own namespace.
`findNamespaces` matches by longest directory prefix, so a `tooling` namespace rooted at `src/tooling/` would swallow every one of them. The
container earns its name a second way: **every module under it qualifies for the build-time exemption** ([`LIBRARY_ARCHITECTURE.md`][la-1e] §1e), so
a Worker-reachable module under `src/tooling/` is a visible contradiction rather than an argument to re-litigate.

**Membership in `src/tooling/` is evidence of reachability, not the exemption itself**: it makes the answer obvious enough to check per file. The
path and the reachability come apart at `src/ui/assets/build/`, a `guarded` entry for that reason, and at the build-time modules of `testing`, the
mixed-namespace case that [`LIBRARY_ARCHITECTURE.md`][la-1e] §1e settles. [`TEST_RUNNERS.md`][tr-7f] §7f owns how `testing` publishes such a
module under its own subpath and off its barrel.

**`validate-import-boundary` is what makes that a fact rather than a convention.** It fails any source outside `src/tooling/` or
`src/ui/assets/build/` that imports one of their modules at value — by relative path or by package subpath, barrelled or not. The rule it enforces
is _stronger_ than the reachability that section states, and deliberately so: reachability alone is blind to a module no barrel exports yet, and
reachability computed over forge's own tree is exactly the set a per-file scan already sees. A type-only import is allowed, because it
is erased before anything is bundled; the layering it still represents is `validate-namespace-graph`'s to judge against a declared edge
([`NAMESPACE_DESIGN.md`][nd-3b] §3b).

**`src/render/htmx/fragment.ts` restates the banner classes `src/ui/core/alert.tsx` renders rather than importing them.** Sharing them would put
every consumer of an htmx helper behind the SSR component tier for a class string. Both copies resolve through the same `--status-*` tokens, so
they drift only in appearance, a cost forge takes rather than declare a `render/htmx → ui/core` edge.

### 4b. Integration namespace rules

See [`NAMESPACE_DESIGN.md`][nd-3b] §3b for what makes a namespace integration, the declare-every-edge rule, and the properties of the graph
walk that are load-bearing and not self-evident. What is local: edges are declared in `config/namespaces.ts` as `EDGES`,
`src/tooling/gate/checks/namespace-graph.ts` walks `src/**` and diffs against them, the excluded files are those `isTestSource` matches
([`FORGE_STRUCTURE.md`][fs-9a] §9a), and the primitives the walk exempts are §4c's rather than the canon's §3c.

**The gate fails a cycle of `value` edges of any length**, so three namespaces naming each other in a ring are held to the same rule as a pair.
Every legal cycle in the declared graph is broken by a type edge.

**A declared edge can be narrowed to named files of its target** in `config/namespaces.ts` as `EDGE_MODULES`, and `validate-namespace-graph`
then fails any import from the source namespace, `import type` included, that reaches another file of the target.

### 4c. Foundational primitive namespaces — `result`, `crypto/primitives`, `context`, `validation`

These four are forge's foundational primitives, the set [`NAMESPACE_DESIGN.md`][nd-3c] §3c rules on; `PRIMITIVES` in `config/namespaces.ts`
declares it.

`result` is the single result primitive ([`FORGE_ERRORS.md`][fe-1] §1). Explicit error handling is cross-cutting, so `security`, `form` or
`storage` importing `result` is **expected**.

**`context` and `validation` pass the membership count of [`NAMESPACE_DESIGN.md`][nd-3c] §3c**: they are reached for across near-supersets of
the namespaces that reach for `crypto/primitives`. The count is the namespaces whose source imports each one, which no declared edge records.

**The set is closed.** `context` imports `validation`, `validation` imports `result`, and `crypto/primitives` and `result` import nothing, so every
edge out of a primitive lands inside the set.

`result` and `context` stay leaf (§4a). They and `crypto/primitives` are imported by their files, so the no-sibling-barrel guard
([`NAMESPACE_DESIGN.md`][nd-2] §2) holds them without an exemption. `validation` is leaf and is imported through its barrel, forge's one
exemption ([`NAMESPACE_DESIGN.md`][nd-2c] §2c).

---

## 5. Where each new concern goes

### 5a. security — transport-layer hardening only

<!-- rule:forge-security-no-identity-import --> `security` is strictly transport-layer: CSP, CORS, origin verification, rate limiting, request
identity, webhook signing and verification. **It does not handle authentication, sessions, or permissions**: identity belongs in `auth` (§5h).

This is forge's map of the concerns [`BOUNDARIES.md`][b-2b] §2b routes _out_ of a transport-security namespace:

| Concern | Correct home |
| --- | --- |
| CSRF token minting and verification | `form` — it reads the body |
| Session management and cookie storage | `session` |
| Authentication — sign-in, signed-in sessions, federated identity | `auth` (§5h) |
| Roles and permissions | `auth` (§5h) |
| API-key lifecycle — issue, rotate, revoke, verify | `auth` (§5h) |
| Timing-safe comparison and other primitives | `crypto/primitives`, which has no barrel and no subpath (§3b) |
| Input sanitization and schema validation | `form` and `validation` |

### 5b. ui/core — SSR components only

<!-- rule:forge-ui-core-no-dom --> `ui/core` renders on the Worker, where neither browser global exists; client behavior lives in `ui/client`.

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

### 5c. app — bootstrap and pipeline builders

<!-- rule:forge-pipeline-builders-two --> `app` owns bootstrap and the `definePage` / `defineAction` pipeline builders; two do not earn a namespace,
and a third would.

**The trigger counts the builders `createHandlerFactory` hands out, not modules.** `HandlerFactory`'s members are the only way a consumer reaches a
builder, so a third member is a third variant. Both builders share one internal submission-pipeline module inside `app`; factoring a sequence out of
them is an implementation seam and keeps the count at two, so it does not fire the rule ([`ROUTING_AND_MIDDLEWARE.md`][ram-2d] §2d).

### 5d. http — responses, headers and paths

`http` is the canonical home for response builders, header value classes and URL paths — never `@remix-run/headers` directly. A new HTTP output
concern — a streaming helper, content negotiation — is added here rather than in the namespace that first needs it.

**Escaping is not an HTTP output concern, and lives in `html` (§5m)**, which `http` imports at value.

### 5e. Exported factory and type naming convention

The verbs are [`CODE_RULES.md`][cr-1d] §1d's and the type suffixes [`NAMESPACE_DESIGN.md`][nd-4b] §4b's. To match a new name
against forge's existing ones, read the barrels: `src/{ns}/mod.ts` lists each namespace's functions and types.

<!-- rule:forge-factory-verb-first --> **An exported function is named for what it does, and an exported value for what it is.** Every function a
barrel publishes, a pure one included, starts with a verb from the closed list `FUNCTION_VERBS` in `src/factory-names.test.ts`, or
with `with` or `when` for a wrapper. The list groups its verbs by the kind of work they name, from `collection` to `validation`, so a new name
starts from the group its work belongs to; a predicate takes one from `predicate`, such as `is`, `has` or `can`. A name ending in `Step`, `Steps`,
`Schema`, `Attrs`, `Codec`, `Response`, `Ref`, `Id` or `Slug` starts with `create` or `derive`, because the suffix names what the call makes.
A predicate is exempt, because it asks about that thing rather than making it (`isCheckStep`), and so are `resolveSideStep`, which returns a
number, `describeStaleId`, which returns a note, and `parseCorpusId`, which returns an id's parts.
A class, a constant and a component keep their noun.

The verb follows what the call does:

| The call | Verb | Example |
| --- | --- | --- |
| Returns a new object, function, middleware, schema, codec, channel or attribute map | `create` | `createHxAttrs`, `createJsonCodec`, `createHtmlResponse` |
| Declares a route map, or the config a consumer's config file exports | `define` | `defineAuthRoutes` |
| Returns markup | `render` | `renderMetaTags`, `renderAuthNav` |
| Returns a string for output | `format` | `formatOklchCss` |
| Reads part of its input: a request, a node, a frame | `read` | `readHxSource`, `readOwnerDocument` |
| Scans its input for a match | `find` | `findClosestAcross` |
| Lists entries | `list` | `listRoutePaths`, `listAuthEnrollmentPaths` |
| Converts one form to another, source first | `convert` | `convertBytesToUuid`, `convertHexToOklch` |
| Turns text into structure | `parse` | `parseSvgPathCommands` |
| Computes a number, or measures a width | `compute`, `measure` | `computeContrastRatio` |
| Derives an id, a key, a path or a digest | `derive` | `deriveFieldId`, `deriveRouteKeySuffix` |
| Makes a fresh random value | `generate` | `generateUuidv7` |
| Cleans a value it is handed | `sanitize` | `sanitizeUrl`, `sanitizeRedirectPath` |
| Answers yes or no | `is`, `has` | `isLevelAtLeast`, `hasDescendant` |
| Installs a listener and returns its disposer | `create` for a reactive primitive, `register` otherwise | `createEffect`, `registerLazyImport` |

**The contract class keeps the name of the library it mirrors, and nothing else is exempt**: `html` and `sql` (tagged templates), `cn` and `cva`
(class helpers), `ok` and `err` ([`FORGE_ERRORS.md`][fe-1a] §1a), the JSX runtime's `jsx`, `jsxs` and `jsxDEV`, the whole of `./testing/bun`
and the `./testing/node` stub, and every export of another package that a barrel passes through, such as the router's `get` and `route`.
`src/factory-names.test.ts` loads every barrel but the two `./testing` stubs, from its TypeScript source where its `import` target is a
generated `.node.mjs` mirror, and holds the rule over every function it publishes.

**An adapter is named by the contract it fulfils; the backing is the argument's type**: `createUserStore(db: D1Client)`, never `createD1UserStore`,
because the product beneath an adapter is a detail a later adapter may change (`createD1Client` is product-named only because it wraps D1's own
API). A second adapter for the same contract takes the name of what distinguishes it: a Durable Object store beside `createChallengeStore`
would be `createDurableChallengeStore`.

### 5f. ui/client — where a browser controller belongs

**A new browser controller, signal, or lazy-loaded resource goes to `ui/client`.** These are the things that only exist once a document is live: a
mount controller that binds behavior to an element, a signal other code subscribes to, a module fetched on demand. None of them has a home in
`ui/core`, which renders markup on the server and stops there (§5b).

<!-- rule:forge-client-not-worker-reachable --> The line is what executes the code, not what it is about: an import alone pulls browser globals into
the server bundle ([`BOUNDARIES.md`][b-1] §1). A component that needs behavior is therefore built as two pieces: the markup in `ui/core`,
and the controller in `ui/client` that finds it by its `data-*` hooks. The mechanism — the mount contract, the signal API, the lazy-loading seam —
is in [`UI_CLIENT_RUNTIME.md`][ucr-2] §2.

### 5g. tooling — where a developer-facing tool belongs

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
`testing/harness.ts`, which arms a build as `forge cf dev` does and loads the app's secret fixtures through `tooling/cf`. Each is off every
Worker path and off the `testing` barrel. No other source outside `tooling` shall import it at value.

### 5h. auth — identity, and only the domain of it

**`auth` owns identity: who a user is, which credentials prove it, and what a session may then do.** Any further credential, role or permission
belongs here too — §5a routes each out of `security`, which stops at the request.

**The namespace produces no `Response`, renders no markup and touches no `Session`.** A route that mounts a sign-in page, a view that renders one,
and a middleware that guards one are the web layer's, published under its own subpath. That split, which `logging` and `logging/viewer`
already carry, keeps `auth` testable with no authenticated world to build first ([`BOUNDARIES.md`][b-2c] §2c).

**The web layer is `@y-core/forge/auth/web`, with the central-mode subpaths `auth/issuer` and `auth/relying` beside it.** Anything in the
capability that builds a `Response`, reads or writes a `Session`, parses a form body or emits markup belongs in the web layer and nowhere else.
`auth/web` holds what every deployment mounts. `auth/issuer` holds what only the auth host mounts, and `auth/relying` what only an app in central
mode mounts ([`AUTH_CENTRAL.md`][ac-1] §1). A piece both modes need goes in `auth/web`, and a rule that needs no request goes in `auth`.

<!-- rule:forge-auth-no-web-import --> **The edge is one-way.** A domain rule that wants to redirect, or a store that wants to 404, is reaching
across the split: the rule returns a reason, and the web layer alone decides what `Response` that reason becomes. The mechanism is
`validateNoValueCycles` in `src/tooling/gate/checks/namespace-graph.ts`, which fails any namespaces that name each other at value — so the first
domain module to import the web layer fails the graph. That is also why `authReturnPath`, the helper that reduces a `?next=` value with
`sanitizeRedirectPath`, sits in `auth/web`: in `auth` it would create an `auth → http` edge.

**The same edge runs on through the web layer.** `auth/issuer` and `auth/relying` each import `auth/web` and `auth`. `auth/web` imports neither of
them, and they do not import each other, because one runs on the auth host and the other in an app. `config/namespaces.ts` declares exactly those
edges, so `validate-namespace-graph` fails the first import that adds another.

<!-- rule:forge-auth-passkey-attrs-from-contract --> **The browser half lives with the namespace whose server half stamps its contract.** The
passkey controller is `src/auth/client/passkey.ts`, published through `./auth/client`, and reads the `PASSKEY_*` contract from `auth` — pure data
with no imports, so the domain namespace stays Worker-safe and the browser bundle takes only the constants. A hand-rendered root's literal drifts at
the first rename. `ui/client` keeps the runtime it lends, and `createSsrBoundaryStep` lists `src/auth/client` among its `clientDirs`.
Nothing auth-specific goes in `ui/contracts` or `ui/client`.

### 5i. Dev-only relaxations live in `#relax`

<!-- rule:forge-relax-dev-module --> `createRateLimiter`'s absent binding is the standing case: a Worker admits it only when
one of the armed builds [`src/tooling/cf/README.md`][cf-readme] lists built it.

**The reason is where the boolean could be set from.** A boolean such as `createRateLimiter({ required: false })` would sit on a production
option, so a shared middleware module both entries import could set it, and a missing `RATE_LIMITER` binding in production would then disable
rate limiting in silence. A `#relax` module is
chosen when the Worker is bundled, so whether a deployed Worker can relax is a fact about how it was built rather than a promise about a call site.

**Each hook imports its relaxation through forge's own `imports` map, and default resolution picks
the strict stub.** Every `#relax/*` entry in `package.json` maps the `forge-dev` condition to a `*.dev.ts` beside the hook and `default` to a
`*.strict.ts` stub answering strict. Bun, `bun check`, a plain `wrangler dev` and `wrangler deploy` resolve `default`, so a deployed bundle holds no
relaxation logic at all. The two targets export the same name under one `@internal` `Relax*` type in its `types.ts`, so they cannot drift in shape.

**The condition selects the module, and the `__FORGE_DEV__` define arms it.** A dev module answers relaxed only in a build that defines
`__FORGE_DEV__` as `true`. `./relax` is that check's one home, and each dev module, forge's or an app's, routes its behavior through `whenArmed`
with the strict export as the other branch, so the strict answer has one home too. A bundle built under `forge-dev` without the define is still
strict. Each armed build sets both, in wrangler's process only: `forge cf dev`, `forge cf build --dev` and the test harness's
`serveWorker({ dev: true })` ([`src/tooling/cf/README.md`][cf-readme] is the one list).

**What binds an app is [`BUILD_TOOLING.md`][bt-8] §8**, its one `#app/relax` alias pair, **and [`CLOUDFLARE_TOOLING.md`][ct-2] §2**, why an
armed build is never deployed.

**The arming check is published on a subpath only a development build resolves.** `./relax` maps `types`, `forge-dev` and `bun`, and no `default`,
so a Worker bundled without `forge-dev` fails to resolve it rather than shipping an arming check. Bun resolves it because an app's tests run there,
and nothing defines `__FORGE_DEV__` in a test run, so it answers strict. A strict twin under `default` is refused: it would let a production module
import the helper and deploy the relaxed function beside it. `forge.devOnly` lists `./relax`, so rule C below holds an app's import of it.

**A hook keeps its public signature and takes no relaxation.** The relaxation enters through an `@internal` function taking it as its last
parameter, bound where the `#relax` import is read — passed in by the hook, as `createRateLimiter` does to `limitRequests`, or bound as its own
default, as `appendExtraOrigins` does — and never as a public function's default parameter, which a consumer reaches. No barrel exports it.

**The check holds it in three places**: `validate-dev-boundary` fails a production module importing a `*.dev.ts` (rule B) and a value import of a
dev-only subpath outside one (rule C), through `#` specifiers too; `validate-dev-bundle` proves the built bundle on the `scheduled` tier; and
`validate-deploy-unarmed` fails a deploy that would read an armed artifact or carry a development setting.

**Where a relaxation is legitimate in production, it stays an explicit literal** — `csrf: { subject: false, … }`, which a grep finds
([`INPUT_VALIDATION.md`][iv-3a] §3a); a `#relax` module is for the ones that are not.

### 5j. `render` — one namespace per renderer

**`render/` is a container, not a namespace.** It holds one child per renderer and owns no code of its own. The shape is precedented by
`tooling/`: the parent directory names a concern, and every namespace under it is classified, documented and gated separately.

<!-- rule:forge-child-namespace-edge --> A renderer's own children are namespaces too, matched by the same longest-prefix rule, so
`render/pdf/fonts` is its own namespace, and it reaches `render/pdf` through a declared `type` edge. `render/pdf/build`, the build-time
conversions `tooling/assets` drives, reaches it through a declared value edge.

<!-- rule:forge-http-no-renderer-import --> **A renderer goes in its own child, never in `http`.** `http` owns the _response_ — `createHtmlResponse`
and `createPdfResponse` — and takes the body without knowing how it was made, which keeps the dependency one-way and a renderer's engine off the
response path.

<!-- rule:forge-component-one-props --> `children` travels inside the props — or, for content laid out in a grid, in named props such as
`render/pdf`'s `Table` `header` and `rows`, each cell lowered as `children` is. The single-argument shape is what forge's JSX runtime calls
(`src/render/jsx/jsx-runtime.ts`, `FC<P>` in `src/render/jsx/types.ts`), so the same component is callable by hand and as JSX, and a second call
convention never has to be kept in step with the first.

**A renderer that takes markup depends on `render/jsx` at value and publishes its own `jsx-runtime`.** `jsx()` builds a descriptor rather than
calling the component, so the renderer lowers the tree itself, and recognizing a fragment means holding the `Fragment` marker — a value import,
which is why `render/pdf` is not a leaf. The runtime is its own because TypeScript resolves the `JSX` namespace through `jsxImportSource`:
`@y-core/forge/render/pdf/jsx-runtime` admits a component answering with a `PdfElement` and declares no intrinsic elements, so `<div>` is a mistake
rather than a fallback. Widening `./render/jsx/jsx-runtime` instead would let a PDF component stand where `renderToString` is called, which is the
guarantee that runtime exists to keep. The renderer publishes `@y-core/forge/render/pdf/jsx-dev-runtime` beside it, because the development
transform imports that subpath under the same `jsxImportSource`.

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

**`defaultFont` is the one way to set a whole document's face.** A `fonts` entry is a name-to-face lookup with no role or weight, so a face
supplied for one `Text({ font })` run never becomes the default. The form components take no `font` prop, because the letterhead, title, intro and
subtitle come from `PdfDocument` and have no props to carry one.

**A word wider than its column overflows rather than being cut mid-word**, because in a legal document a silently broken word reads as a different
word. `breakWord` is the per-run opt-in, for a run where a cut is the lesser evil.

**PDF/A-1 is not admitted.** It is a PDF 1.4 part, and it forbids both the cross-reference stream and the object streams that make a tagged file
affordable. Admitting it would mean a second, worse writer path for an obsolete part.

**An archival render refuses a `mailto` link.** An archived file has to render on its own, and a `mailto` address resolves only through a mail
client.

**`@y-core/forge/render/markdown` holds the CommonMark and GFM engine and the dialect constructs any app could compose, and nothing that decides
what a particular app's markdown means.** A construct is parameterized wherever an app would differ: callout kinds are an argument, an embed's id is
what the app's `embedId` answers, and a wiki link's target stays the raw text the app resolves. A fixed set of kinds, an id format, a target
resolver, the schemes a `createUrlPolicy` is given and the `rel` a link carries, the elements only that app writes, and the handlers that write an
app's classes stay in the app, because each is a decision about that app's pages. **An element and attribute allow-list covering what forge's own
default handlers emit is forge's**, because it describes forge's output rather than any app's meaning: it is opt-in and frozen, and the caller
spreads it into a schema that still carries the caller's own `url` policy. Every node type a construct produces is declared in the namespace's own
types, so no consumer augments forge's tree across the package boundary.

**`@y-core/forge/render/markdown/editor/client` is the CodeMirror viewport for the same markdown, and it sits under `render/markdown`, not `ui`**,
because under `ui/client` (§5f) every consumer would have to install CodeMirror, its optional peer. It is browser-only by its `client` segment
([`BOUNDARIES.md`][b-1] §1) and takes the dialect it decorates as an injected option. **The editor imports exactly two modules from
`render/markdown`: the pure editing core, `src/render/markdown/editing.ts`, and the Trusted Types policy name,
`src/render/markdown/trusted-types.ts`** — neither touches the DOM or CodeMirror, so a Worker imports them too, and the viewport and a textarea
adapter edit with the renderer's own parser. **The viewport's `html` rendering takes its HTML from the dialect's `html` option, never from the
renderer**, so a page that never shows `html` never loads it. `EDGE_MODULES` in `config/namespaces.ts` narrows the edge to those two files, type
imports included, so `validate-namespace-graph` holds the limit (§4b).

**`@y-core/forge/render/markdown/editor/textarea/client` binds the same core to a plain `<textarea>`, and sits beside the viewport rather than in
`ui/client`.** It is a browser controller, which §5f sends to `ui/client`, but there it would give that namespace an edge into the markdown
engine. Here it shares the viewport's one core and loads no CodeMirror, so an app without the peers can use it. It imports
`src/render/markdown/editing.ts` and `src/ui/client/dom.ts` and nothing else from either namespace, and `EDGE_MODULES` narrows both edges.

**`@y-core/forge/render/qr` encodes a QR Code symbol and writes no markup.** `encodeQr` returns the module matrix as data, and `ui/core`'s
`QrCode` is what draws it as SVG, so another surface, such as a PDF, reads the same matrix rather than a second encoder. It is a leaf with no
dependency, because it is the ISO/IEC 18004 algorithm and nothing an app decides. It writes one byte-mode segment of UTF-8 with no ECI header,
which every reader of an `otpauth://` URI expects.

### 5k. `crypto/keyring` signs or seals under the app's secret

<!-- rule:forge-keyring-not-auth-ring --> **A value an app stores and reads back under its own secret is sealed through
`@y-core/forge/crypto/keyring`.** A webhook secret, a third-party token, any credential in a row: the consumer names the purpose and the row it
binds, and the namespace owns the ring, its subkeys and the frame. None of it is identity (§5h): a row sealed under the auth ring pins its secret.

<!-- rule:forge-container-no-export --> **`crypto` is a container, like `storage` and `render`: it has no barrel and no export entry, and holds a
published child and an unpublished one.** `crypto/keyring` is the published child; `crypto/primitives`, with no barrel and no subpath, is the
unpublished one (§3b). Code that serves one other namespace's concern lives in that namespace instead — the UUIDv7 set in `storage/db`, the
WebAuthn wire formats in `auth/passkey`.

**A keyed stand-in for an id, and a value the app signs and later checks, route here too**, never to an HMAC hand-rolled over Web Crypto. Each
derives its subkeys under a label of its own, so neither shares a key with a sealed frame or with what forge signs. CSRF tokens, R2 signed URLs and
`session`'s values sign under a `KeyRing` too, each under a purpose of its own.

**`crypto/keyring` is a leaf that edges point into, and it names none of its importers.** Which namespaces import it is declared in
`config/namespaces.ts` (`EDGES`), not here. `auth` seals its TOTP secrets through the same functions; `crypto/keyring` imports only §4c
primitives.

**Webhook secrets stay `whsec_` strings in `security`, the one HMAC consumer keeping its own key.** A third party signs with the same secret, so its
bytes and encoding are not forge's to choose. What it shares with `crypto/keyring` is the strength rule, which is [`SECURITY_HARDENING.md`][sh-8]
§8's.

### 5l. `security` — webhook message authentication, by local ruling

**`createWebhookSigning` is `security`'s, although its `verify` reads the body and [`BOUNDARIES.md`][b-2a] §2a does not list
it.** A webhook signature authenticates the whole message and is a transport artifact; [`BOUNDARIES.md`][b-2c] §2c sends CSRF to
`form` because it reads one form field. No other home holds: a `webhook` namespace would be one file and fails
[`NAMESPACE_DESIGN.md`][nd-5a] §5a, `form` parses forms, `auth` is user identity, and `http` owns output.

<!-- rule:forge-webhook-signer-per-env --> A signer imports each secret's key once and keeps it, so one built per request re-imports every key
each request.

### 5m. `html` — safe-markup primitives

**`@y-core/forge/html` holds the primitives that keep rendered markup safe** — escaping, URL scheme checks, the `html` tag, and the `SafeHtml`
type they agree on; `src/html/mod.ts` is the list. A primitive takes a value and returns markup or a verdict on it. Rendering a
component, building a fragment and answering a request are `render/*`'s and `http`'s.

**`html` is a leaf, and sits below both of its consumers.** `render/jsx` escapes through it and `http` types an HTML body with its `SafeHtml`, so
holding the primitives in either would make the other depend on it for a function that is not its concern.

**`render/markdown` keeps its own escaper and URL policy, and stays a leaf.** Its escaper writes the hex references CommonMark conformance
expects. Its `UrlPolicy` keeps or drops an attribute under the protocols the caller lists, where `sanitizeUrl` checks a fixed set and rewrites a
miss to `#`. The contracts differ, so depending on `html` would give the engine an edge for a function it does not call.

**Pre-styled markup is not a primitive.** The htmx status banners carry forge's status classes and answer a swap, so they are `render/htmx`'s, and
`html` emits no class string.

### 5n. `security` — a shared-secret header check, by local ruling

**`createSharedSecretCheck` is `security`'s, although [`BOUNDARIES.md`][b-2a] §2a does not list it and §5a sends API-key verification to
`auth`.** It compares one request header with one deployment secret and knows no user. Nothing is issued, rotated per caller or revoked, so
nothing of an API-key lifecycle applies. It is a pure function of the request and `env`, the property [`BOUNDARIES.md`][b-2c] §2c asks of a
transport guard. `auth` would put a comparison that needs no session or key ring behind both, and `app`, which takes it as a health route's
`access`, owns no guard.

**A credential that names its caller is not this check.** One secret per caller, or one a caller is issued and can lose, is an API key and
belongs in `auth` (§5h).

### 5o. `services/` — clients for external delivery services

**`services/` is a container, not a namespace.** Like `render/` and `storage/`, it owns no code and has no barrel or export entry; each child is
its own namespace, classified, documented and gated separately. `@y-core/forge/services/mail` is its first child and, by this ruling, its only
one until another external service is integrated. The countable trigger of [`NAMESPACE_DESIGN.md`][nd-5c] §5c is waived for the container.

**A child of `services/` is a client for one external delivery service a Worker calls at request time, over HTTP or a Workers binding.** It
returns a `Result` with a typed error, takes a caller `AbortSignal`, takes an injectable `fetch` where it uses HTTP, and logs status, code and
error name only — never an address, a body or provider text ([`BOUNDARIES.md`][b-4a] §4a). What follows from the rule:

- **A child is one capability behind one contract, not one provider.** `./services/mail` holds the `MailTransport` contract and one transport per
  provider inside it: the Cloudflare Email Service `send_email` binding and MailChannels over HTTP. Another mail provider is another transport in
  the same child, never a sibling.
- **Build-time clients and browser code are not admitted.** A Cloudflare API call made from a command is `tooling/cf`'s (§5g); a browser controller
  is `ui/client`'s (§5f).
- **A client that is first a guard for another concern stays with that concern.** `form/turnstile.ts` calls an external API, and it stays in `form`
  because what it answers is whether a submission may proceed.
- **Beyond the primitives of §4c, a child imports only `config` and `logging`, each a declared edge.** No child imports `auth`, `http` or a
  renderer: a message arrives already rendered, and what the caller does with a failure is the caller's. Each edge is declared in
  `config/namespaces.ts` by the change that adds its import, because the graph gate fails a declared edge no source uses (§4b).

**A child's development stand-ins are published on its own `/dev` subpath, which only a development build resolves.** `./services/mail/dev` maps
`types`, `forge-dev` and `bun` and no `default`, the shape of `./relax` (§5i), so a Worker bundled without `forge-dev` fails to resolve it. It
targets `src/services/mail/dev/mod.ts`, a directory of its own, because `validate-dev-bundle` forbids the whole directory a dev-only export points
into and the strict transports beside it must stay bundleable. `forge.devOnly` lists `./services/mail/dev`, so `validate-dev-boundary` holds an
app's value import of it to a `*.dev.ts` module, and the step's `devOnlyDirs` lists `src/services/mail/dev`. A stand-in whose output reveals a
message routes that output through `whenArmed`, so a stand-in a strict path reaches by mistake reveals nothing. A `/dev` child takes three edges
beyond the imports above, two at value: `services/mail/dev` reaches `services/mail`, because a stand-in holds a message to the same validator and
answers the same error class a real transport does, and `relax`, for `whenArmed`; and `app` at type, for the `Forge` `registerDevMailbox` maps its
route on.

**The armed `mail.deliver` record of `createLoggingMailTransport` is the one exception to [`BOUNDARIES.md`][b-4a] §4a in `services/`.** In a build
armed for development, that record holds the recipients' addresses, the subject, the text, the html and the attachment filenames, because the record
is the delivery: a developer reads a sign-in code from it instead of a mailbox. The exception holds under three conditions together. The module is
published only on `./services/mail/dev`, which a Worker bundled without `forge-dev` cannot resolve. The revealing branch runs only through
`whenArmed`, and an unarmed run writes the recipient count and the message size alone. An armed build is never deployed
([`CLOUDFLARE_TOOLING.md`][ct-2] §2). Key-name redaction does not mask the record, since `to`, `subject` and `text` are no redaction stem, and no
masking is wanted where the content is the point; the conditions above, not redaction, are the control. No other `services/` record, and no strict
transport's record, holds an address or content.

**The dev mailbox is the second dev-only exception in `services/`, and its one module-scope state.** An app keeps the `createDevMailbox` instance at
module scope in its `relax.dev.ts`, an exception to [`CODE_RULES.md`][cr-1a] §1a and, for the app, to [`WORKERS_PLATFORM.md`][wp-1b] §1b, because a
ring that outlives the request is what lets a later request read the mail an earlier one sent. Its route answers the recipients, the subject and the
text, content the armed `mail.deliver` record already holds.

**The exception holds under these conditions together.** The module is published only on `./services/mail/dev`. Both halves run through
`whenArmed`: unarmed, `transport` records nothing and `registerDevMailbox` maps no route, so the path answers 404 like any unmapped one. An armed
build is never deployed ([`CLOUDFLARE_TOOLING.md`][ct-2] §2). The ring is bounded and is lost on a reload, so a reader polls. The `?to=` address
never reaches a log: the request log records the path alone, and a URL field goes through `logSafeUrl`.

**A shared token closes the read.** The route answers only a request bearing `Authorization: Bearer <token>` equal to the configured
`token`, compared in constant time; any other, or an unset or empty configured token, gets the 404 an unmapped path gets, and the token is never
logged. The token is a dev secret the app declares and the reading suite knows, so a peer that can reach the dev server, across containers
included, reads none of the sign-in codes without it; the request's host is no control, since the client sets it. Because the token closes the
read, the route takes no CSRF check or guard: it is a safe-method read that changes nothing.

**The edge from `auth` is one-way and type-only.** `createMailAuthNotifier` mails through a `MailTransport` the app hands it and imports only its
types, so `auth → services/mail` is a `type` edge and `auth` takes no runtime dependency on mail. `services/mail` never imports `auth`: mail that is
not about sign-in, such as a contact form or a staff notice, is sent through the same transport.

**Rejected placements.** `render/email` would hold a transport in a renderer's container (§5j) and give `auth`, which renders no markup (§5h), an
edge into `render`. Splitting templates from transport leaves the template half with nothing to hold. A mailer inside `auth` would strand every
message that is not about identity.

### 5p. `security` — bot signature verification, by local ruling

**This ruling places signature verification, not bot policy.**

**`verifyWebBotAuth` is `security`'s, although [`BOUNDARIES.md`][b-2a] §2a does not list HTTP Message Signature verification.** It classifies
who signed a request, at the transport level. It is a pure function of the request and a key lookup the caller supplies, and it knows no user,
session or application state. A verified signature names the operator of an agent, not a user, so the check is not identity and is not `auth`'s
(§5h). Like the webhook signature of §5l, the signature authenticates a message, and only the headers carry it.

**It lives in `src/security/web-bot-auth/`, a directory of `security` and not a namespace.** The directory has no barrel and no export entry, so its
imports are `security`'s edges ([`NAMESPACE_DESIGN.md`][nd-3d] §3d). It imports only `crypto/primitives` and `result`, both §4c primitives, so it
adds no edge. It does not import `auth/passkey` for its Ed25519 check, because `security` takes no `auth` import (§5a).

---

## 7. Binding a subpath to its governance

**A subpath is bound by a prose rule, not by being named.** A README or a table row tells a reader that `./router` exists and how to use it. It does
not tell them which rule decides what may go in there, what may not, and what the namespace is answerable to — and a subpath named nowhere but in a
table row is governed by nothing, however complete the table looks.

**Every published subpath is bound by at least one prose rule, or is declared exempt with its reason.** A rule binds a subpath by naming it in
prose: `./ui/client` is bound by §5f, `./http` by §5d, `./tooling/*` by §5g, `./services/mail` and `./services/mail/dev` by §5o. An exemption is as
good as a rule when the reason is stated — the `./render/jsx/jsx-runtime` family is written by the compiler and reached by no author, so no rule
about what belongs there could be acted on.

**Existence only.** The reconciliation runs both ways — every subpath has a rule, and every rule names a live subpath — and it asks nothing about
whether the rule is any good. Adequacy is a judgment a check cannot make, and a check that pretended to make it would be trusted for a guarantee it
never gave ([`AGENT_GUIDE.md`][ag-5c] §5c).

**Never a hand-maintained register.** The binding is derived from the citations in the prose and the `exports` map, so it cannot fall out of date
with either — the reason [`AGENT_GUIDE.md`][ag-5c] §5c registers no documents. The rule register maps no subpath to a rule; it holds each rule's
statement and detectors, reconciled with the prose ([`SOURCE_OF_TRUTH.md`][sot-5] §5).

<!-- rule:forge-subpath-bound --> `validate-docs` **fails** on an unbound subpath, so an unbound one never reaches a release.

**This rule lives here rather than in the canon, and that placement is deliberate.** It is about a repository with an `exports` map, so
`canon/libs/` is where it would be portable to — but it has been measured against exactly one corpus, forge's. It is promoted to the canon when a
second repository needs it.

[ac-1]: ./AUTH_CENTRAL.md#1-central-mode-authenticates-every-app-from-one-worker
[ag-5c]: ../warden/canon/shared/AGENT_GUIDE.md#5c-no-document-register-but-agents-are-reconciled
[ap-2c]: ./ASSET_PIPELINE.md#2c-the-namespace-orchestrates-builders-and-is-not-one
[b-1]: ../warden/canon/libs/BOUNDARIES.md#1-ssr-versus-browser--the-hard-runtime-boundary
[b-2a]: ../warden/canon/libs/BOUNDARIES.md#2a-what-belongs-at-the-transport-layer
[b-2b]: ../warden/canon/libs/BOUNDARIES.md#2b-what-does-not
[b-2c]: ../warden/canon/libs/BOUNDARIES.md#2c-why-identity-is-application-layer
[b-4a]: ../warden/canon/libs/BOUNDARIES.md#4a-the-prohibited-field-classes
[bt-2i]: ./BUILD_TOOLING.md#2i-checks-are-functions-not-scripts
[bt-2n]: ./BUILD_TOOLING.md#2n-a-node-reached-export-is-declared-under-forgenode
[bt-8]: ./BUILD_TOOLING.md#8-an-apps-development-relaxations
[cf-readme]: ../src/tooling/cf/README.md#running-the-app-locally
[cr]: ../warden/canon/shared/CODE_RULES.md
[cr-1a]: ../warden/canon/shared/CODE_RULES.md#1a-no-module-level-mutable-variables
[cr-1d]: ../warden/canon/shared/CODE_RULES.md#1d-factory-verbs-and-bare-constructors
[cr-7]: ../warden/canon/shared/CODE_RULES.md#7-name-distinctiveness-rule
[ct-2]: ./CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[dm]: ./DATABASE_MANAGEMENT.md
[fe-1]: ./FORGE_ERRORS.md#1-predictable-failures-return-a-result
[fe-1a]: ./FORGE_ERRORS.md#1a-one-result-primitive-and-its-helpers
[fs]: ./FORGE_STRUCTURE.md
[fs-9a]: ./FORGE_STRUCTURE.md#9a-what-enforces-it
[iv-3a]: ./INPUT_VALIDATION.md#3a-the-csrf-policy--guard-mutating-routes
[la-1e]: ../warden/canon/libs/LIBRARY_ARCHITECTURE.md#1e-the-build-time-exemption-is-reachability
[nd]: ../warden/canon/libs/NAMESPACE_DESIGN.md
[nd-2]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2-no-sibling-barrel-import-rule
[nd-2c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#2c-granting-an-exemption
[nd-3a]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3a-leaf-namespace-rules
[nd-3b]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3b-integration-namespace-rules
[nd-3c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3c-foundational-primitives-any-namespace-imports
[nd-3d]: ../warden/canon/libs/NAMESPACE_DESIGN.md#3d-directories-without-a-subpath-are-not-namespaces
[nd-4b]: ../warden/canon/libs/NAMESPACE_DESIGN.md#4b-option-and-shape-type-suffixes
[nd-5a]: ../warden/canon/libs/NAMESPACE_DESIGN.md#5a-criteria-for-a-new-namespace
[nd-5c]: ../warden/canon/libs/NAMESPACE_DESIGN.md#5c-countable-triggers-for-extracting-a-namespace
[ram-2d]: ./ROUTING_AND_MIDDLEWARE.md#2d-the-shared-submission-pipeline
[sh-8]: ./SECURITY_HARDENING.md#8-secret-strength--one-rule-for-every-secret
[sot-5]: ./SOURCE_OF_TRUTH.md#5-the-rule-register
[tr-7f]: ./TEST_RUNNERS.md#7f-subpaths-that-are-not-on-the-barrel
[ucr-2]: ./UI_CLIENT_RUNTIME.md#2-mount-controllers-are-idempotent-and-disposable
[usc]: ./UI_SSR_COMPONENTS.md
[warden-readme]: ../warden/README.md
[wp-1b]: ../warden/canon/apps/WORKERS_PLATFORM.md#1b-safe-and-unsafe-module-scope
