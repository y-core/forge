---
title: Forge Namespace Rulings
description: "Forge's namespace rulings: publishing a subpath, leaf and integration membership, the primitives below the split, where a new concern goes, and subpath binding."
audience: internal
defers:
  - warden/canon/libs/NAMESPACE_DESIGN.md
  - docs/FORGE_STRUCTURE.md
  - warden/canon/shared/CODE_RULES.md
  - package.json
  - config/namespaces.ts
---

# Forge namespace rulings

## 3. Publishing a subpath

### 3a. A namespace is described by its own README

**A namespace's README says what it is and how to use it, and no `docs/` document restates it.** The README is the one in the namespace's directory,
or the nearest one above it under `src/`. A README describes a subpath; a prose rule binds it (§7).

<!-- rule:forge-warden-not-imported-from-src --> **[`warden/README.md`](../warden/README.md) describes the `./warden*` subpaths.** Warden sits
outside `src/` because it is build-time tooling that Bun runs on `node:` modules, not a runtime namespace.

### 3b. A namespace with no barrel has no subpath

<!-- rule:forge-crypto-primitives-no-subpath --> **`crypto/primitives` is a namespace with no barrel.** `PRIMITIVES` declares it (§4c), and each
importer imports the file that holds what it takes (`NAMESPACE_DESIGN.md` §2). Its parent `crypto` is a container with no barrel either (§5k).

### 3c. A surface Node loads is published prebuilt

**A surface that a consumer's Node process loads ships as a committed bundle under its own subpath.** Node refuses to strip types under
`node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). A consumer installs the committed tree and runs no `prepare` hook, so only a
committed artifact reaches it unbuilt. `forge.node` lists the bundles (`BUILD_TOOLING.md` §2n).

**Playwright is such a host**: forge cannot make a consumer run it under bun, so a Playwright config and a browser or workerd spec load bundles.
The lint plugin is not one: `bun lint` strips types under `node_modules`, so `@y-core/forge/tooling/lint/plugin` and the lint base name
`plugin.ts` itself. A bundle carries only what its host needs, and a symbol a bun suite also wants stays on its barrel as well.

<!-- rule:forge-published-no-oxlint-import --> **The plugin restates oxlint's types in `types.ts`**, because forge does not depend on oxlint.

### 3d. Publishing non-module files and asset families

**A non-module file that a consumer names by path is published as a subpath**, such as `@y-core/forge/auth/schema.sql`, so no consumer reaches into
forge's `src/`. **Its `exports` value is a plain string**, because Tailwind's CSS resolver matches only the `style` condition. **An asset family is
one subpath pattern**, such as `./ui/assets/css/*.css`, so a new stylesheet is addressable as soon as it exists.

## 4. Classifying a namespace as leaf or integration

### 4a. Leaf namespace rules

The leaf rule is `NAMESPACE_DESIGN.md` §3a's, with the §4c primitives in place of the canon's. `LEAF` in `config/namespaces.ts` declares the leaf
namespaces, so this document holds no catalog. `src/tooling/root/` has no subpath and no importer, so it is no namespace (`NAMESPACE_DESIGN.md`
§3d). **`tooling` is a container, not a namespace**: namespaces match by longest directory prefix, so a `tooling` namespace would swallow every
child. Every module under it qualifies for the build-time exemption (`LIBRARY_ARCHITECTURE.md` §1e).

**The path is evidence of reachability, not the exemption itself.** The two part at the guarded `src/ui/assets/build/` and at `testing`'s build-time
modules (`TEST_RUNNERS.md` §7f). `validate-import-boundary` holds the path per file, which is stronger than reachability by design: a reachability
walk misses a module that no barrel exports yet.

**`src/render/htmx/fragment.ts` copies the banner classes of `src/ui/core/alert.tsx`**, because an import would put every htmx consumer behind the
SSR component tier for a class string. Both copies resolve through the `--status-*` tokens, so they drift only in appearance.

### 4b. Integration namespace rules

`NAMESPACE_DESIGN.md` §3b says what makes a namespace integration. Forge declares edges as `EDGES` in `config/namespaces.ts`, narrows an edge to
named files of its target with `EDGE_MODULES`, and `src/tooling/gate/checks/namespace-graph.ts` diffs non-test imports against both
(`FORGE_STRUCTURE.md` §9a). Break a cycle with a `type` edge, because a cycle of `value` edges fails at any length. Declare an edge in the change
that makes its first import.

### 4c. Foundational primitive namespaces — `result`, `crypto/primitives`, `context`, `validation`

`PRIMITIVES` in `config/namespaces.ts` is forge's set of the primitives that `NAMESPACE_DESIGN.md` §3c rules on. Any namespace may import `result`
(`FORGE_ERRORS.md` §1), because explicit error handling is cross-cutting. `context` and `validation` pass the §3c membership count: their importers
are near-supersets of those of `crypto/primitives`. **The set is closed**: every import out of a primitive lands on another.

`result`, `context` and `crypto/primitives` are imported by file, so the no-sibling-barrel guard holds them unexempted. `validation` is imported
through its barrel, forge's one exemption (`NAMESPACE_DESIGN.md` §2c).

## 5. Where each new concern goes

### 5a. security — transport-layer hardening only

<!-- rule:forge-security-no-identity-import --> `security` covers CSP, CORS, origin verification, rate limiting, request identity, and webhook
signing and verification. Authentication, sessions and permissions are identity, which is application-layer and belongs to `auth` (§5h).

Of what `BOUNDARIES.md` §2b routes out, CSRF goes to `form`, which reads the body, and sessions to `session`. Roles, permissions and API keys go to
`auth`, timing-safe comparison to `crypto/primitives` (§3b), and sanitization and schema validation to `form` and `validation`.

### 5b. ui/core — SSR components only

<!-- rule:forge-ui-core-no-dom --> `ui/core` renders on the Worker, where neither browser global exists; behavior lives in `ui/client` (§5f).

**`ui/core` keeps one flat barrel at any component count, a local departure from `NAMESPACE_DESIGN.md` §5c.** The barrel is one line per component
file, so a reader finds a component by name; sub-barrels would add a level without changing any import.

<!-- rule:forge-ui-control-one-barrel --> **`ui/controls` shadows the `ui/core` control names on purpose**: `Input` and its siblings are unbound
from `ui/core` and bound from `ui/controls` (`UI_SSR_COMPONENTS.md` §2c). Renaming either would hide which variant a call site renders.

**A candidate that composes existing primitives, or that is an application widget, is not added to `ui/core`.** A megamenu is a `NavMegaMenu` item.

### 5c. app — bootstrap and pipeline builders

<!-- rule:forge-pipeline-builders-two --> `app` owns bootstrap and the `definePage` / `defineAction` pipeline builders; two do not earn a namespace,
and a third would. **The trigger counts the builders that `createHandlerFactory` hands out, not modules**: the pipeline module both share is an
implementation seam (`ROUTING_AND_MIDDLEWARE.md` §2d).

### 5d. http — responses, headers and paths

`http` is the home for response builders, header value classes, URL paths and the capped read of a request body, never `@remix-run/headers`
directly. A new output concern, such as streaming, goes here rather than where it is first needed. Escaping lives in `html` (§5m).

### 5e. Exported factory and type naming convention

<!-- rule:forge-factory-verb-first --> **A function is named for what it does, and a value for what it is.** `FUNCTION_VERBS` in
[`src/factory-names.test.ts`](../src/factory-names.test.ts) is the closed verb list, grouped by kind of work, so a new name starts from its group.
`MADE_THING` and `MADE_THING_EXEMPT` beside it hold the made-thing suffixes and their exceptions. A class, a constant and a component keep their
noun. `convert` names the source first (`convertHexToOklch`), and a listener installer is `create` for a reactive primitive and `register`
otherwise.

**The contract class keeps the name of the library it mirrors, and nothing else is exempt.** It is the names `CONTRACT_CLASS` lists, plus every
export of another package that a barrel passes through, such as the router's `get` and `route`.

**An adapter is named by the contract it fulfils, and the backing is the argument's type**: `createUserStore(db: D1Client)`, never
`createD1UserStore`, because a later adapter may change the product. A second adapter for one contract is named for what distinguishes it, such as
`createDurableChallengeStore`. `createD1Client` wraps D1's own API, so it is product-named.

### 5f. ui/client — where a browser controller belongs

**A new browser controller, signal or lazy-loaded resource goes to `ui/client`.** Each exists only once a document is live (§5b).

<!-- rule:forge-client-not-worker-reachable --> What executes the code decides its home: an import alone pulls browser globals into the server
bundle (`BOUNDARIES.md` §1). A component with behavior is therefore markup in `ui/core` plus a `ui/client` controller that finds it by its `data-*`
hooks (`UI_CLIENT_RUNTIME.md` §2).

### 5g. tooling — where a developer-facing tool belongs

**A new command, gate check, lint rule or release step goes to the `tooling` child that owns the artifact it acts on.** Commands go to
`tooling/cli`, terminal output to `tooling/term`, and gate validators, which are functions (`BUILD_TOOLING.md` §2i), to `tooling/gate`. Lint rules
go to `tooling/lint`, release steps to `tooling/release`, and tree skeletons to `tooling/curate`. Cloudflare API calls go to `tooling/cf`, D1 verbs
to `tooling/db` (`DATABASE_MANAGEMENT.md`), and shared Playwright config to `tooling/playwright`. Driving an external builder goes to
`tooling/assets` (`ASSET_PIPELINE.md` §2c). Rule data that both `tooling/gate` and `tooling/lint` read lives in `tooling/lint`, because the reverse
makes the pair a value cycle (§4b).

<!-- rule:forge-build-time-not-worker-reachable --> Unreachability earns each module here the exemption from the Web-APIs-only rule, and the path is
the evidence (§4a). Placing a module here to escape that rule for code a request handler runs is the one way to get this wrong. The converse does
not hold: `@y-core/forge/testing/snapshot` reads `node:fs` and is never Worker-reachable, yet a test fixture belongs to `testing`.
`TOOLING_CROSSINGS` in `config/exemptions.ts` lists the only sources outside `tooling` that import it at value.

### 5h. auth — identity, and only the domain of it

**`auth` owns identity: who a user is, which credentials prove it, and what a session may then do.** Every further credential, role or permission
belongs here too (§5a). **`auth` produces no `Response`, renders no markup and touches no `Session`**, so it is testable without an authenticated
world to build first (`BOUNDARIES.md` §2c). **The web layer is `@y-core/forge/auth/web`, with the central-mode subpaths `auth/issuer` and
`auth/relying` beside it.** `auth/web` holds what every deployment mounts, `auth/issuer` what only the auth host mounts, and `auth/relying` what
only a central-mode app mounts (`AUTH_CENTRAL.md` §1). A piece both modes need goes in `auth/web`; a rule that needs no request goes in `auth`.

<!-- rule:forge-auth-no-web-import --> **The edge runs one way.** A domain rule returns a reason, and only the web layer decides which `Response` it
becomes. So `authReturnPath`, which reduces a `?next=` value, sits in `auth/web`: in `auth` it would add an `auth → http` edge. `auth/issuer` and
`auth/relying` import `auth/web`, never each other, because one runs on the auth host and the other in an app.

<!-- rule:forge-auth-passkey-attrs-from-contract --> **A browser half lives with the namespace whose server half stamps its contract.** The passkey
controller on `./auth/client` reads the `PASSKEY_*` constants from `auth`. They import nothing, so `auth` stays Worker-safe, and a literal in a
hand-rendered root would drift at the first rename. Nothing auth-specific goes in `ui/contracts` or `ui/client`.

### 5i. Dev-only relaxations live in `#relax`

<!-- rule:forge-relax-dev-module --> **The reason is where a boolean could be set from.** A `required: false` option on `createRateLimiter` could be
set by a shared middleware module, and a missing `RATE_LIMITER` binding in production would then disable rate limiting silently. A `#relax` module
is chosen when the Worker is bundled, so whether a deployed Worker can relax is a fact of its build.

**Each `#relax/*` entry in the `package.json` `imports` map resolves `default` to a `*.strict.ts`**, so a deployed bundle holds no relaxation logic.
Only the `forge-dev` condition reaches the `*.dev.ts`, and only the `__FORGE_DEV__` define arms it, through `whenArmed` from `./relax`.
[`src/tooling/cf/README.md`](../src/tooling/cf/README.md#running-the-app-locally) lists the builds that set both. **`./relax` has no `default`
target**, because a strict twin would let a production module import the helper and deploy the relaxed function beside it.

**A hook keeps its public signature**: the relaxation enters as the last parameter of an `@internal` function, never as a public default a consumer
can reach. **A relaxation that production legitimately holds stays an explicit literal**, such as `csrf: { subject: false, … }`, which a grep finds
(`INPUT_VALIDATION.md` §3a). `BUILD_TOOLING.md` §8 binds an app's `#app/relax` pair, and `CLOUDFLARE_TOOLING.md` §2 keeps an armed build from
deploying.

### 5j. `render` — one namespace per renderer

<!-- rule:forge-child-namespace-edge --> **`render/` is a container, not a namespace**, like `tooling/`, with one child per renderer. A renderer's
own children are namespaces too, by the same longest-prefix match, so `render/pdf/fonts` meets `render/pdf` only through a declared edge.

<!-- rule:forge-http-no-renderer-import --> **A renderer goes in its own child, never in `http`.** `http` owns the response and takes a body without
knowing how it was made, which keeps a renderer's engine off the response path.

<!-- rule:forge-component-one-props --> `children` travels inside the props, or, for grid content, in named props such as `render/pdf`'s `Table`
`header` and `rows`. Forge's JSX runtime calls a component with one argument (`FC<P>`), so one shape serves a call by hand and a JSX call.

**A renderer that takes markup imports `render/jsx` at value and publishes its own `jsx-runtime`.** It lowers the tree itself and holds the
`Fragment` marker, which is why `render/pdf` is not a leaf. TypeScript resolves `JSX` through `jsxImportSource`, so
`@y-core/forge/render/pdf/jsx-runtime` and `@y-core/forge/render/pdf/jsx-dev-runtime` admit only components that answer a `PdfElement`.

**Inside `render/pdf`, components carry bare names**, a carve-out from `CODE_RULES.md` §7 for component names only: the namespace qualifier is the
domain word, and `pdf.Text` already reads as scoped. `ui/core`'s `Stack` layers what `render/pdf`'s sequences, so a file importing both aliases one.

**`render/pdf` is a document engine, not a browser.** It takes no HTML or CSS. Complex-script shaping, runtime SVG, AES encryption, signatures,
AcroForms, and reading a PDF beyond its attachments are out of scope. PDF/A-1 is not admitted: it forbids the object streams that make a tagged file
affordable.

**`render/pdf`'s options are rulings.** `maxPages` bounds pagination itself, as a runaway guard that a long document raises in its own call.
`tagged` follows `fonts`, because a structure tree over a substituted base-14 face cannot conform. A word wider than its column overflows, because a
cut word in a legal document reads as another word.

**`@y-core/forge/render/markdown` holds the CommonMark and GFM engine and the constructs any app could compose, and nothing that decides one app's
meaning.** Callout kinds, embed ids, link targets, URL schemes, link `rel` and class-writing handlers come from the app. The allow-list of what
forge's default handlers emit is forge's, because it describes forge's output. Every node type a construct produces is declared in the namespace's
own types, so no consumer augments forge's tree across the package boundary.

**The markdown editors sit under `render/markdown`, not `ui/client`.** Under `ui/client`, `@y-core/forge/render/markdown/editor/client` would make
every consumer install CodeMirror, and `@y-core/forge/render/markdown/editor/textarea/client` would give `ui/client` an edge into the engine.
`EDGE_MODULES` narrows their edges to the editing core and files that touch neither the DOM nor CodeMirror (§4b).

**`@y-core/forge/render/qr` encodes a QR Code symbol and writes no markup**, so `ui/core`'s `QrCode` and any other surface draw the matrix
`encodeQr` returns. It is a leaf with no dependency, because ISO/IEC 18004 is nothing an app decides.

### 5k. `crypto/keyring` signs or seals under the app's secret

<!-- rule:forge-keyring-not-auth-ring --> **An app seals a value it stores under its own secret through `@y-core/forge/crypto/keyring`**, such as a
webhook secret or third-party token in a row. The consumer names the purpose and the row; the namespace owns the ring and its subkeys. None of it is
identity (§5h), and a row sealed under the auth ring pins that ring's secret.

<!-- rule:forge-container-no-export --> **`crypto` is a container, like `storage` and `render`**, holding `crypto/keyring` and the unpublished
`crypto/primitives` (§3b). Code that serves one other namespace's concern lives in that namespace instead: the UUIDv7 set in `storage/db`, and the
WebAuthn wire formats in `auth/passkey`.

**A keyed stand-in for an id, and a value the app signs and later checks, route here too**, never to a hand-rolled HMAC over Web Crypto. Each
derives subkeys under its own label, so no two uses share a key. **Webhook secrets stay `whsec_` strings in `security`**, because a third party
signs with the same secret. Both follow `SECURITY_HARDENING.md` §8.

### 5l. `security` — webhook message authentication, by local ruling

**`createWebhookSigning` belongs to `security`, although its `verify` reads the body and `BOUNDARIES.md` §2a does not list it.** A webhook signature
authenticates the whole message and is a transport artifact; CSRF goes to `form` only because it reads one form field (`BOUNDARIES.md` §2c). A
one-file `webhook` namespace would fail `NAMESPACE_DESIGN.md` §5a.

<!-- rule:forge-webhook-signer-per-env --> A signer imports each secret's key once, so one built per request re-imports every key each time.

### 5m. `html` — safe-markup primitives

**`@y-core/forge/html` holds the primitives that keep rendered markup safe**: escaping, URL scheme checks, the `html` tag and `SafeHtml`. **It is a
leaf below `render/jsx` and `http`**, so neither depends on the other for it. Pre-styled markup, such as the htmx status banners, belongs to its
renderer. **`render/markdown` keeps its own escaper and URL policy, because the contracts differ.** Its escaper writes the hex references CommonMark
conformance expects. Its `UrlPolicy` keeps or drops an attribute under caller-listed protocols, where `sanitizeUrl` rewrites a miss to `#`.

### 5n. `security` — a shared-secret header check, by local ruling

**`createSharedSecretCheck` belongs to `security`, although `BOUNDARIES.md` §2a does not list it and §5a sends API keys to `auth`.** It compares one
header with one deployment secret and knows no user, and nothing is issued, rotated per caller or revoked. It is a pure function of the request and
`env`, as `BOUNDARIES.md` §2c asks of a transport guard. **A credential that names its caller is an API key**, whether one per caller or one a
caller can lose, and belongs in `auth` (§5h).

### 5o. `services/` — clients for external delivery services

**`services/` is a container, like `render/` and `storage/`, and `@y-core/forge/services/mail` its only child** until forge integrates another
external service; the trigger of `NAMESPACE_DESIGN.md` §5c is waived for it. **A child is a client for one external delivery service that a Worker
calls at request time.** It returns a `Result` with a typed error, takes a caller `AbortSignal` and, over HTTP, an injectable `fetch`, and logs no
address or content (`BOUNDARIES.md` §4a). A child is one capability: another mail provider is another `MailTransport` in `./services/mail`.
Build-time clients go to `tooling/cf` (§5g), browser code to `ui/client` (§5f), and a client that is first a guard stays with its concern, as
`form/turnstile.ts` does. Beyond §4c, a child imports only `config` and `logging`.

**Development stand-ins are published on the child's own `/dev` subpath**, in the shape of `./relax` (§5i). `./services/mail/dev` has its own
directory because `validate-dev-bundle` forbids the whole directory a dev-only export points into. **Dev-only exceptions hold in `services/`.** The
armed `mail.deliver` record of `createLoggingMailTransport` breaks `BOUNDARIES.md` §4a, because a developer reads a sign-in code from it. The
`createDevMailbox` ring an app keeps at module scope in `relax.dev.ts` breaks `CODE_RULES.md` §1a and
[`WORKERS_PLATFORM.md`](../warden/canon/apps/WORKERS_PLATFORM.md#1b-safe-and-unsafe-module-scope) §1b, so a later request reads earlier mail. Three
conditions hold both, and key-name redaction is not the control:

1. The module is published only on `./services/mail/dev`.
2. The revealing branch runs only through `whenArmed`.
3. An armed build is never deployed (`CLOUDFLARE_TOOLING.md` §2).

**A bearer token closes the mailbox read**, because any peer that reaches the dev server could otherwise read sign-in codes, and the client sets the
host. With the read closed, the safe-method route takes no CSRF check. **`auth` reaches `services/mail` through a `type` edge only**, and
`services/mail` never imports `auth`, so mail that is not about sign-in uses the same transport.

### 5p. `security` — bot signature verification, by local ruling

**This ruling places signature verification, not bot policy.** `verifyWebBotAuth` belongs to `security`, although `BOUNDARIES.md` §2a does not list
HTTP Message Signature verification. It classifies who signed a request from its headers, and knows no user or session. A verified signature names
an agent's operator, not a user, so it is not identity (§5h). **It lives in `src/security/web-bot-auth/`, a directory of `security` and not a
namespace** (`NAMESPACE_DESIGN.md` §3d). It imports only §4c primitives, and not `auth/passkey` for Ed25519, because `security` takes no `auth`
import (§5a).

## 7. Binding a subpath to its governance

**A subpath is bound by a prose rule that spells its `@y-core/forge/…` name, not by being described.** Every published subpath is bound or exempt in
`unboundSubpaths` in `config/steps.config.ts`; the `./render/jsx/jsx-runtime` family is exempt because the compiler writes it. **The check proves
existence only**, both ways: every subpath has a rule, and every rule names a live subpath. The binding derives from the prose and the `exports`
map, never from a register (`SOURCE_OF_TRUTH.md` §5).

<!-- rule:forge-subpath-bound --> `validate-docs` **fails** on an unbound subpath, so an unbound one never reaches a release. It lives in forge, not
the canon, because it has been measured against one corpus; it moves to `canon/libs/` when a second repository needs it.
