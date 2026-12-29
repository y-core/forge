---
title: Source of Truth Register
description: "Which file owns each fact in forge, so every other document cites it and restates none of it."
audience: internal
defers:
  - warden/canon/shared/AGENT_GUIDE.md
---

# Source of truth register

## 1. When a fact earns a row

**A fact earns a row when it is enumerable and changes independently of the prose that would describe it**, because then a prose copy is bound to
disagree. A stable, short fact, such as a naming convention, a posture or a boundary, lives in a governing document instead.

## 2. Which file owns each fact

### 2a. Package and configuration facts

| Owns | File |
| --- | --- |
| Export subpath names | `package.json` `exports` |
| Side-effectful modules | `package.json` `sideEffects` |
| The verification gate's step list — each step, the tiers that list it, and every check's configuration | `config/steps.config.ts` |
| `lib` and `types` configuration | `tsconfig.json` |
| Per-namespace export lists | `src/{ns}/mod.ts` |
| What a namespace is and how to use it | The namespace's README, or the nearest containing one below `src/` ([`NAMESPACES.md`](NAMESPACES.md#3a-a-namespace-is-described-by-its-own-readme) §3a) |
| The generated assets module's exports | `src/tooling/assets/pipeline.ts` |
| Declared cross-namespace dependency graph | `config/namespaces.ts` |
| CSRF and Turnstile field names | `src/form/constants.ts` |
| Form parsing limits and defaults, including `FORM_MAX_BYTES_DEFAULT` | `src/form/config.ts` |
| A secret declaration's kinds, root guards, slot and selector names and `maxAgeMs` ceiling, and what `secret()` refuses | `src/config/secrets.ts` + the secret types in `src/config/types.ts` |
| The hex floor every key root slot is held to | `isHexKey` in `src/crypto/primitives/strength.ts` |
| The database host config's fields and their defaults | `DbHostConfig` in `src/tooling/db/types.ts` |
| The feature manifest's shape | `FeatureManifestSchema` in `src/tooling/curate/types.ts` |
| The fleet's harness policy and its deny list | `warden/claude/settings.json`, synced to `.claude/settings.json` |
| Paths every repository's `.gitignore` shall ignore | `MUST_IGNORE` in `warden/src/sync/check.ts` |
| Review-only share | `config/rules-baseline.json` |
| How many `//` summaries on unexported helpers each file may still carry | `config/comment-budget-baseline.json` |
| Which exports each file may still leave unused | `config/unused-exports-baseline.json` |
| The gate's exemption lists — every escape a check offers, and the reason for each | `config/exemptions.ts` |

### 2b. Checks own the rules they enforce

**Read the check, not a prose summary of it.** A check whose rule set is derived rather than declared has no row, because it leaves no enumeration
for a prose copy to disagree with. Where such a check commits its derived table, that module is the row (§2d).

| Owns | File |
| --- | --- |
| Barrel rules as _enforced_ | `src/tooling/gate/checks/exports.ts` + `src/tooling/gate/checks/barrel-parse.ts` |
| The build-time boundary as _enforced_ | `src/tooling/gate/checks/import-boundary.ts` |
| The namespace graph as _enforced_ | `src/tooling/gate/checks/namespace-graph.ts` + `src/tooling/gate/checks/namespace-graph-parse.ts` |
| Governing-doc format as _enforced_ | `warden/src/checks/docs.ts` |
| `@source` coverage as _enforced_ | `src/tooling/gate/checks/css-sources.ts` |
| The modern-CSS rule catalog as _enforced_ — every id, tier, severity and replacement | `src/tooling/lint/modern-css-rules.ts` |
| Token contrast mappings and their measured ratios, as _enforced_ | `src/tooling/gate/checks/contrast.ts` + `src/tooling/gate/checks/contrast-parse.ts` |
| An `opacity-*` on a class string, held to the audited pairs | `src/tooling/gate/checks/faded-text.ts` |
| Every rule id and how each is detected | `config/rules.config.ts` + `src/ui/design/rules.ts` + `warden/src/rules/canon/` + `config/detector-excludes.config.ts` |
| The rule register's round trip, as _enforced_ | `warden/src/checks/rules.ts` |
| The design corpus's citations as _enforced_ | `warden/src/checks/design.ts` + `src/tooling/gate/checks/design-parse.ts` |
| Every corpus rule about source, markup or class string, as _enforced_ | `src/tooling/lint/plugin.ts` and the rules under `src/tooling/lint/rules/` |
| JSX pragma lines as _enforced_ | `src/tooling/gate/checks/jsx.ts` |
| The slot-clobber ordering rule as _enforced_ | `src/tooling/lint/rules/data-slot-before-spread.ts` |
| Test co-location, and the modules exempt from it, as _enforced_ | `src/tooling/gate/checks/co-location.ts` |
| What counts as a use of an export, and which exports are exempt, as _enforced_ | `src/tooling/gate/checks/unused-exports.ts` + `src/tooling/gate/checks/unused-exports-parse.ts` |
| Which files a barrel owns, and how a name a barrel exports is traced to its origin, as _enforced_ | `src/tooling/gate/checks/barrel-discipline.ts` + `src/tooling/gate/checks/barrel-discipline-parse.ts` |
| Every kind of entry point, the declaration each is read from, and what counts as an edge, as _enforced_ | `src/tooling/gate/checks/reachable-files.ts` + `src/tooling/gate/checks/reachable-files-parse.ts` |
| Which config modules are held to the config-module shape, and what each shall hold, as _enforced_ | `src/tooling/gate/checks/config-files.ts` |
| Which substring assertions on markup fail, and what suppresses one, as _enforced_ | `src/tooling/lint/rules/exact-markup-assertion.ts` |
| Which reads put a browser spec block in the cross-engine subset, and where its tag is spelled, as _enforced_ | `src/tooling/gate/checks/cross-engine-tags.ts` |
| The SSR/browser import boundary as _enforced_ | `src/tooling/gate/checks/ssr-boundary.ts` |
| The Worker secrets boundary as _enforced_ — fixtures, `src/tooling/` and `.forge/secrets`, in source and in the bundle | `src/tooling/gate/checks/secrets-boundary.ts` + `isSecretsBoundaryTarget` in `src/tooling/gate/checks/dev-bundle.ts` |
| Changelog and package-version agreement as _enforced_ | `warden/src/checks/changelog.ts` |
| Which public names and subpaths `[Unreleased]` shall name, as _enforced_ | `src/tooling/gate/checks/changelog-coverage.ts` |
| Which code spans in a document read as a symbol, and what resolves one, as _enforced_ | `src/tooling/gate/checks/doc-symbols.ts` + `DOC_SYMBOL_NON_EXPORTS` in `config/exemptions.ts` |
| Which documents warden reads as the governed corpus | `warden/src/corpus/source.ts` |
| The `warden` command surface — every command, its flags, and what each writes | `warden/src/cli/commands.ts` |
| Which modern-CSS findings fail, warn, or are deferred, as _enforced_ | `src/tooling/gate/checks/modern-css.ts` + `src/tooling/gate/checks/modern-css-deferred.ts` |
| What breaks a query budget, and what an allowance or a cap accepts, as _enforced_ | `src/testing/d1/query-budget.ts` |
| Every SQL migration lint rule — its id, level, matcher and what it excepts, as _enforced_ | `src/tooling/db/migrate/lint.ts` |

### 2c. Files that decide Cloudflare reconciliation

Each row names the file that decides what `forge cf` creates, writes or refuses; no prose restates a naming rule or a handler's plan.

| Owns | File |
| --- | --- |
| The Cloudflare resource types `forge cf sync` reconciles | the `RESOURCE_KINDS` rows with a `sync` part in `src/tooling/cf/kinds/kinds.ts`; `resourceTypes` in `src/tooling/cf/types.ts` is derived from them |
| Which handler serves a given resource type, and which write an id back | `SYNC_HANDLERS` in `src/tooling/cf/account/handlers/registry.ts`, keyed by resource type; each kind's `sync.merge` in `RESOURCE_KINDS`, `src/tooling/cf/kinds/kinds.ts` |
| The binding kinds `forge cf gen env` types, and their order | each kind's `gen` part in `RESOURCE_KINDS`, `src/tooling/cf/kinds/kinds.ts` |
| Which wrangler configs `forge cf sync` refuses before any request | `refusePagesConfig` in `src/tooling/cf/target.ts` |
| The naming strategy for a created remote resource | the per-type handler in `src/tooling/cf/account/handlers/` |
| What a reconciliation run decides to create, write, or leave | `syncBindings` in `src/tooling/cf/account/engine.ts` |
| The JSONC round-trip contract — what survives a write | `src/tooling/cf/config/write.ts` + `src/tooling/cli/jsonc-edit.ts` |
| The shape every reader of a worker config is given, and the one error a malformed one raises | `validateWranglerConfig` in `src/tooling/cf/config/parse.ts` |
| The environments only `forge cf dev` serves, which nothing deploys | `DEV_ENVIRONMENT` and `TEST_ENVIRONMENT` in `src/tooling/cf/config/environment.ts` |
| How an `env.<name>` block inherits each deployment key forge reads | `ENVIRONMENT_INHERITANCE` in `src/tooling/cf/config/environment.ts`, held against the installed wrangler by `environment.test.ts` |
| Where `cf sync` and the gate read an app's secrets declaration | `SECRETS_MODULE_DEFAULT` in `src/tooling/cf/secrets/fixtures.ts` and `loadSecretDeclaration` in `src/tooling/cf/secrets/declaration.ts` |
| Where an app's committed secret fixtures are read from, for `serveWorker`, `loadFixtureEnv` and `forge cf dev --tests` | `loadSecretFixtures` in `src/tooling/cf/secrets/fixtures.ts` |
| Where local secret values live, which file forge writes and which it only reads, and the permissions it refuses | `src/tooling/cf/secrets/local.ts` |
| What `forge cf secret status` reports for each declared secret and file, and the next step it names | `assessLocalSecrets` in `src/tooling/cf/secrets/status.ts` |
| What `forge cf dev` refuses before wrangler starts, the arguments it builds from its profile, and how it passes secret values and local vars to wrangler | `createDevCommand` in `src/tooling/cf/dev/command.ts` |
| The flags `forge cf deploy`, `upload` and `preview` take, and the wrangler arguments each builds from them | `DEPLOY_VERB_FLAGS` and the builders in `src/tooling/cf/dev/deploy.ts` |
| `forge cf dev`'s two profiles, what `.forge/settings.json` may override, and the dev address the wrangler `dev` block sets | `composeDevProfile`, `readDevSettings` and `readDevBlock` in `src/tooling/cf/dev/settings.ts`; the served vars, ip and origin a launcher reads, `buildDevProfile` in `src/tooling/cf/dev/command.ts` |
| The test server a Playwright config starts, and the `forge` binary it runs | `readTestServer` in `src/tooling/playwright/config.ts` |
| Where a multi-Worker run's dev registry lives, how its processes share it, and who removes it | `claimRunRegistry` and `createRegistryDir` in `src/tooling/playwright/registry.ts` |
| What each deployment's `secrets.required` and root selectors shall hold, and what `--commit` writes | `assessSecretsConfig` and `repairSecretsConfig` in `src/tooling/cf/secrets/config.ts` |
| Which files beside a wrangler config are a stray source of secret values | `detectStraySecretFiles` in `src/tooling/cf/secrets/stray.ts` |
| Which slot `forge cf secret rotate` writes, when the deployed selector last flipped, each guard's verdict, and what `--check` reports | `src/tooling/cf/secrets/rotate.ts` |
| Which declared secrets `forge cf secret delete` may remove from a deployed Worker | `findDeleteRefusal` in `src/tooling/cf/secrets/delete.ts` |
| The `forge cf sync` command surface and its flags | `createSyncAccountCommand` in `src/tooling/cf/account/commands.ts` |
| The `forge` command tree — which first-party commands attach, and where an app's own are loaded from | `src/tooling/root/root.ts` |

### 2d. UI contracts and data tables

| Owns | File |
| --- | --- |
| Tailwind conflict-group table | `src/ui/core/utils/class-groups.ts` |
| The spacing scale, spacing and color roots, and color tokens | `src/tooling/lint/data/design-scale.ts` |
| Forge's own UI glyph names, and the sprite sources that supply them | `src/ui/assets/glyphs.ts` + `src/ui/assets/build/glyph-sources.ts` |
| Audited contrast pairs and the criterion binding each | `src/ui/contracts/theme/contrast-pairs.ts` |
| Accepted contrast exemptions, their pinned values and reasons | `src/ui/contracts/theme/contrast-accepted.ts` |
| Theme dial fields, parameters, ranges, units and fallbacks | `src/ui/contracts/theme/theme-contract.ts` |
| The dialled shape properties and the values they take | `SHAPE_PROPERTIES` and `listShapeVars` in `src/ui/contracts/theme/theme-contract.ts` |
| The glyph names the auth views draw, which a consumer's sprite shall cover | `AuthIconName` in `src/auth/web/types.ts` |
| Every English accessible name forge falls back to, and the word read for each step state | `src/ui/contracts/labels.ts` |

### 2e. On-disk database formats

A format version and the shape it numbers change together and a tool reads them, so cite the version constant and the shape and enumerate neither.

| Owns | File |
| --- | --- |
| What a D1 backup's `.json` sidecar carries | `D1BackupSidecar` in `src/storage/backup/types.ts` + `sidecarSchema` in `src/storage/backup/sidecar.ts` |
| `SCHEMA_MODEL_VERSION` and the snapshot's shape | `src/tooling/db/schema/types.ts` |
| The companion tables forge creates and reads | `FORGE_MIGRATIONS_DDL` + `FORGE_SEED_HISTORY_DDL` in `src/tooling/db/migrate/companions.ts` |
| The table-name prefixes forge treats as managed | `MANAGED_TABLE_PREFIXES` in `src/storage/db/schema.ts` |

### 2f. The prose rows

**These rows name prose, because what they own is a ruling rather than data**, and a ruling has one home for the same reason a table does.

| Owns | File |
| --- | --- |
| What a source comment may contain, and where displaced rationale goes | [`CODE_RULES.md`](../warden/canon/shared/CODE_RULES.md#5-comment-budget-rule) §5 |
| What a README is for, and what it is not for | [`AGENT_GUIDE.md`](../warden/canon/shared/AGENT_GUIDE.md#6c-decisions-versus-usage--the-readme-boundary) §6c |
| The `config` namespace's rulings — the two layers, how a store resolves, and when a group is required | [`BUILD_TOOLING.md`](./BUILD_TOOLING.md#9-environment-configuration-in-two-layers) §9 |
| The `session` namespace's rulings — cookie construction, signing, expiry, storage, and when the middleware writes | [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#9-session-cookies-and-their-storage) §9 |
| The `site` namespace's rulings — the derived surface, the allow-list's deploy order, and the apex | [`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#7-the-site-surface-derived-from-routes) §7 |
| The `tooling/cf` rulings — the `cf·verb·object` grammar, id-is-identity, vars never pushed, the root selector, local secret values | [`CLOUDFLARE_TOOLING.md`](./CLOUDFLARE_TOOLING.md#1-reconciling-a-worker-with-cloudflare) §1 |
| The `tooling/term` rulings — the terminal-output surface and what may call it | [`BUILD_TOOLING.md`](./BUILD_TOOLING.md#5-terminal-output-measured-in-one-place) §5 |
| The `tooling/curate` rulings — markers matched on a comment, the closure directions, refusal before any write, regeneration | [`BUILD_TOOLING.md`](./BUILD_TOOLING.md#6-curating-a-demonstrator-into-a-skeleton) §6 |
| The `render/pdf` rulings — the page ceiling as a runaway guard, the tagging default, word overflow, PDF/A-1 not admitted, what the engine is not | [`NAMESPACES.md`](./NAMESPACES.md#5j-render--one-namespace-per-renderer) §5j |
| The `crypto/keyring` namespace's rulings — the at-rest frame and its missing version byte, two slots per root, the guard before an old key is overwritten, retirement, `APP_KEY` apart from `AUTH_KEY` | [`CRYPTOGRAPHY.md`](./CRYPTOGRAPHY.md#7-the-app-key-ring) §7 |
| The AES-GCM seal budget — the random-nonce bound per `(kid, purpose)` subkey, what crossing it costs, the rotation cadence it sets | [`AUTH_MOUNTING.md`](./AUTH_MOUNTING.md#7-rotating-the-key-ring) §7 |
| Which forge files the comment budget holds, and a stylesheet comment's form | [`FORGE_STRUCTURE.md`](./FORGE_STRUCTURE.md#10-stylesheets-take-the-source-comment-forms) §10 |
| The app's one CSRF policy — supplied by the chain, verified exactly once, no inline verifier | [`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3f-one-csrf-policy-per-app-verified-once) §3f |
| How a slice contributes — plain data the app root passes each factory as a list, a duplicate key throws, the result is frozen | [`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3g-a-slice-exports-its-contribution-as-data) §3g |
| The session as a chain slot — the asserted `SessionMiddleware`, `subject: "session"`, the root-owned CSRF policy, one auth store, the lifetime check, sign-out destroys, cookie primitives in `http` | [`ROUTING_AND_MIDDLEWARE.md`](./ROUTING_AND_MIDDLEWARE.md#3h-the-session-is-a-typed-chain-slot) §3h |
| How a rate limit is declared — the binding by name checked at registration, the window from the generated `RATELIMITS`, the one `RateLimit` type, trust on the chain alone, group versus route placement, the entry points | [`SECURITY_HARDENING.md`](./SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit) §4e |
| How a guard refuses — one `onRefuse(c, refusal)` hook declared on the chain and overridable per group, plain-text defaults, the media helpers, `Retry-After`, the `security.<guard>.refused` log line, the fixed statuses | [`FORGE_ERRORS.md`](./FORGE_ERRORS.md#3e-one-refusal-contract-for-every-guard) §3e |
| The verification gate's tiers — what each holds, which moment runs it, and the scoped-run rule | [`TESTING.md`](../warden/canon/libs/TESTING.md#6-the-verification-gate) §6 |
| forge's gate steps and their runners — the tag's remote `unit` run, writes into the tree under `--reuse`, the `inputs`, and which warnings fail | [`TEST_RUNNERS.md`](./TEST_RUNNERS.md#6-the-verification-gate) §6 |
| The published gate runner's API — `createGateCommand`, the `forge verify` bin, tier resolution, and the `--reuse` receipt | [`BUILD_TOOLING.md`](./BUILD_TOOLING.md#2f-creategatecommand--the-published-verification-gate) §2f |

**The verification gate has one owner per part**: the gate rows above, and `config/steps.config.ts` for the step list (§2a).

## 3. Rows that name more than one file

**A row that names two files splits policy from matchers.** The first file decides what fails, in what order and with what message, and the second
holds what it decides on. In the barrel row, `barrel-parse.ts` holds the matchers, the star-ban regex among them. The conflict-group row names
`class-groups.ts`, the data, while `cn.ts` holds the policy, including the fail-open rule for a class the table does not claim.

### 3b. The namespace-graph rows

**`config/namespaces.ts` is data, and it is authoritative over the prose**:
[`NAMESPACES.md`](NAMESPACES.md#4-classifying-a-namespace-as-leaf-or-integration) §4 cites it and enumerates nothing. `OWNERLESS`
there lists every source file no namespace owns, and any other fails. `namespace-graph.ts` owns the policy and the guard that the enumeration has
not returned; `namespace-graph-parse.ts` owns how an import resolves to a namespace and how an edge's kind is decided.

## 5. The rule register

**A rule with an id is stated in the register and argued in the prose**
([`AGENT_GUIDE.md`](../warden/canon/shared/AGENT_GUIDE.md#8-single-home-rule-and-the-source-of-truth-register) §8). `validate-rules` holds the two
together (§5b).

### 5a. What an entry holds and what it derives

An entry's shape is [`AGENT_GUIDE.md`](../warden/canon/shared/AGENT_GUIDE.md#8-single-home-rule-and-the-source-of-truth-register) §8's, and a
Default-tier design rule's form is [`UI_DESIGN_GUIDANCE.md`](UI_DESIGN_GUIDANCE.md#2b-defaults--rebuttable-aesthetic-guidance) §2b's.

**An id is prefixed by where its rule lives.** A forge rule's id starts `forge-`. A canon rule's id starts with its document's filename in lower
case, underscores written as hyphens, as `code-rules-` for `CODE_RULES.md`. A document both canon trees carry adds the tree, as `libs-testing-`.

### 5b. The round trip is checked

**`validate-rules` fails when the register and the prose disagree.** A marker opens its paragraph, list item or table cell, because prose before it
restates a rule the register holds.

**`warden:ratchet` fails when the review-only share of the register rises**, and its fixer only tightens `config/rules-baseline.json`. The share
leaves out the Default-tier guidance, which a brief may rebut and nothing enforces, because counting it would hide the invariants that rest on
review alone.
