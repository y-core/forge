# Changelog

All notable changes to `@y-core/forge` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

> **`[Unreleased]` is the only section humans edit.** `bun run release` promotes it into a dated
> version section, with the version and the date computed — never typed. Editing a released
> heading *or its body* by hand is refused by the changelog check: the release records each
> section's digest in `config/changelog-sections.json`, so a later edit no longer matches what
> shipped. Write the change under `[Unreleased]` instead.

> **Pre-1.0 versioning.** Per the project's architectural policy, breaking changes ship
> **without deprecation shims** and consuming apps are updated in the same window. A `0.0.x`
> bump can therefore contain breaking changes — always read the **Breaking Changes** section
> before upgrading.

---

## [Unreleased]

### Breaking Changes

- **`definePage` throws at registration, naming the page, when it declares a `schema` and no `action`.** Such a page ran none of its
  submission guards, so a `turnstile`, `rateLimit` or `maxBytes` stated beside the schema guarded nothing. v0.8.4 built it and ran the pipeline
  only behind an `action` (`git show v0.8.4:src/app/page.ts`, line 113) (`ROUTING_AND_MIDDLEWARE.md` §2a). Migration step 72.
- **A CSRF `subject` resolver that answers `""` is refused as `unbound-subject` and warned about, as `undefined` is.** A path-only token carries
  the empty subject, so v0.8.4 bound to `""` and accepted the token any visitor can mint (`git show v0.8.4:src/form/csrf.ts`, lines 163–186)
  (`INPUT_VALIDATION.md` §3a). Migration step 73.
- **`FormField.Separator` renders no `data-content` attribute.** It stamped `data-content="true"` when it held a caption, and nothing in
  forge read it. Migration: key a captioned separator's style on `[data-slot~="field-separator"]:has([data-slot="field-separator-content"])`.
- **`RecoveryCodeFactorOptions` requires `challenges`, and confirming a new set no longer spends the live codes' budget.** The guesses a
  confirmation spends are counted in that `ChallengeStore`, under the factor's `maxAttempts`. The confirmation at the limit drops the new set,
  and the codes already held keep working throughout. A set left unconfirmed for an hour, or generated before this release, is generated
  again. Shipped at `v0.8.4` without the field (`git show v0.8.4:src/auth/factors/types.ts`, line 246), so a hand-built
  `createRecoveryCodeFactor` no longer type-checks until it passes one; `createAuthRequestServices` passes its own
  ([`AUTH_FLOWS.md`](docs/AUTH_FLOWS.md) §9c).
- **`createPasskeyRequestOptions` requires `subject.userId`, and `verifyPasskeyAuthentication` refuses a challenge that names no user.** The
  discoverable branch is gone: no options are built with an empty `allowCredentials`, and an assertion against a challenge stored without a
  `userId` answers `unrecognized`, whatever user handle it carries. Forge's own passkey factor always passed `userId`, so only a direct caller
  that left it out to run a discoverable ceremony is affected; pass the signed-in user's id ([`AUTH_FLOWS.md`](docs/AUTH_FLOWS.md) §3b: a
  passkey never starts a sign-in).
- **Auth requires Turnstile on every form that mails or checks a code.** `AuthWebOptions.turnstile` and `ApprovalOptions.turnstile` are
  required, and `createSigninActions`, `createSignupActions`, `createVerifyActions`, `createEmailChangeActions` and `defineApproval` throw
  without them. The email-change request is now guarded under the action `auth-email-change`, and its view's form submits over htmx
  into `AUTH_EMAIL_CHANGE_ID`; the approval prompt's form submits over htmx into the new `AUTH_APPROVAL_ID`. Each form refuses a token solved for another. **Removed:** `AuthTurnstileOptions.flows` and the
  `AuthTurnstileFlow` export. `turnstile: {}` with the `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` bindings is the whole
  configuration. `verifyTurnstile`, and so every guarded form, now throws on a Cloudflare Turnstile testing secret outside an armed build,
  before calling siteverify, where it used to verify it in full. A guarded form under a testing secret now answers `500`, where the always-fails
  secret answered the bot refusal's `422`; a test verifying under one, or asserting that `422`, switches to ordinary keys and a stubbed siteverify.
- **`applyMiddlewareChain` refuses a cross-origin WebSocket upgrade by default**, on every route, not only inside a guard group with `origin`.
  An upgrade from an `Origin` other than the request's own, or with none, answers `403` (`security.origin.refused`). An app accepting upgrades
  from another origin passes them in the new chain option `upgradeOrigin: false | string[] | (c) => string[]`; `false` drops the check. On an
  upgrade, `createOriginProtection`, and so a guard group's `origin`, now admits an `Origin` its `allowedOrigins` lists before the
  `Sec-Fetch-Site` check, which a browser's handshake from another origin always fails. At v0.8.4 that check ran first and refused every such
  handshake as `cross-site` (`git show v0.8.4:src/security/cop.ts`, line 58).
- **`forge cf deploy`, `forge cf upload` and `forge cf preview` upload only under Workers Builds**, which injects `WORKERS_CI=1`, and refuse
  anywhere else before any request or spawn: a laptop, an agent workspace or another CI, GitHub Actions included. `--check` still runs anywhere and
  uploads nothing. No forge message names a deploy command as a fix: a refusal that needs a deploy names a push to the connected branch, a
  retried build, or a traffic split set in the dashboard. Migration step 12.
- **A comma-joined `*_KEY_RING` is no longer read: a key root is two fixed slots and a selector, declared with `defineSecrets` and read with
  `secret()`.** `APP_KEY` (CSRF, flash, sessions, signed URLs, seals) and `AUTH_KEY` (auth tokens, `totpWrap`) are each `{ROOT}_A` and
  `{ROOT}_B` secrets plus a plain `{ROOT}_ACTIVE: "A" | "B"` var (Added). **Removed:** `KeyRingSecretSchema`, `parseKeyRingSecrets`
  (`crypto/keyring`), `CsrfConfigSchema` (`form`) (`src/config/README.md` "Declaring your secrets"). Migration steps 3, 5 and 11.
- **The gate holds `wrangler.jsonc` to the secrets declaration, refuses stray secret files and keeps secret fixtures and tooling out of Worker
  code.** `createCloudflareWorkerSteps` adds three app rows, dropped with `secrets: false`. `validate-secrets-config` fails an environment whose
  `secrets.required` differs from the declaration, a selector other than `"A"`/`"B"`, a declared name in `vars`, and, with no declaration
  module, any `secrets.required`. `validate-stray-secret-files` fails a `.dev.vars*`, a `.secrets.local.json` and a `.env*` line naming a declared
  secret, a root's slot or a var, each name matched in any letter case. It also fails a file under `.forge/secrets/` that git tracks, and
  `generated.json` or `provided.json` there that git does not ignore. `validate-secrets-boundary` fails Worker code that imports or `require()`s
  a `secrets.fixtures` module or a module under `src/tooling/`, directly, through `#imports` or through a tsconfig `paths` or `baseUrl` alias; it
  also fails an import of `@y-core/forge/tooling` and a module that names `.forge/secrets`. `validate-env-schema` no
  longer checks for a `secrets` block, and `forge cf gen env` drops `--dev-vars` and its `.dev.vars` fallback (`BUILD_TOOLING.md` §2g, `CLOUDFLARE_TOOLING.md` §1h).
  `validate-secrets-boundary` also fails a self-import by the package's own name, read from the root's `package.json` `name` and `exports`,
  which `SecretsBoundaryCheckConfig`'s `packageName` and `exports` override. Rules `forge-csrf-config-via-store` and
  `forge-signed-url-own-secret` are retired, and `forge-local-secrets-gitignored` is added.
- **Local secret values live in `.forge/secrets/`, and `.dev.vars` is no longer a secret source.** `forge cf dev` writes both slots of each
  root to `.forge/secrets/generated.json` and reads provided values from `.forge/secrets/provided.json` (folder 0700, files 0600, refused when
  looser). It passes every value to `wrangler dev` in its environment with an empty `--env-file`, so a `.dev.vars` or `.env` supplies nothing.
  It refuses to start, printing the status report, while the served environment's wrangler config disagrees with the declaration or a local
  value is missing or invalid. Forge refuses every local secrets read and write while `.forge`, `.forge/secrets`, `generated.json` or
  `provided.json` is a symbolic link, and every write while git tracks a file under `.forge/secrets/` or does not ignore either value file
  (`CLOUDFLARE_TOOLING.md` §1i). The `# forge:generate`, `# forge:push` and `# forge:ring` markers and `cf sync --local`, `--rotate` and `--yes` are removed, and
  `cf sync` pushes no value read from a local file, `--commit` included. `serveWorker` serves its config copy from a temp directory and binds
  every secret from the app's `secrets.fixtures.ts`, with `secrets` over it and a new `secretsModule` option; a missing fixture throws, and
  neither `.dev.vars` nor the shell reaches the Worker. **Removed from `@y-core/forge/tooling/cf`:** `resolveRotation`, `DevVar`, `DevVarKind`,
  `devVarsPath`, `editDevVars`, `GENERATE_MARKER`, `PUSH_MARKER`, `parseDevVars`, `readDevVars`, `RING_MARKER`, `writeDevVars`,
  `createLocalVarsHandler`, `RotationPlan`, `RotationRefusal`, `describeRefusal`, `planRotation`, `rotateSecrets`,
  `createRotatableSecretsHandler`; `createVarsHandler` takes no argument, and the report actions `local-only`, `would-rotate` and `rotated` are
  gone. Rule `forge-harness-copy-ignored` is retired, and `.wrangler-harness-*.json` need no longer be gitignored
  (`CLOUDFLARE_TOOLING.md` §1d, §1i). Rule `forge-cf-ring-push-create-only` is retired for `forge-cf-sync-pushes-no-local-secret`. Migration steps 3,
  4 and 6.
- **`forge cf dev` takes only its own flags: `--tests`, `--secrets`, `--ip`, `--port` and `--origin`, passes no flag through to wrangler, and
  serves one of two built-in profiles.**
  `forge cf dev` serves `env.dev` on `https://127.0.0.1:8787`, with live reload and wrangler's interactive prompt on and its state in
  `.wrangler/state`. `forge cf dev --tests` serves `env.dev` on `https://127.0.0.1:8788` with both off, on `.wrangler/test-state` cleared at
  start, with the committed `secrets.fixtures.ts` values, and reads and writes nothing under `.forge/secrets/`. Both serve https and set
  `SITE_ORIGIN` to the served origin. Any other flag, and anything after `--`, is refused before wrangler starts, so no wrangler flag,
  `--env-file` or `--var` passes through; `.forge/settings.json` overrides a profile instead (Added). A wrangler config that declares
  environments but no `env.dev` is refused unless the settings name another (`src/tooling/cf/README.md` "Running the app locally"). Migration
  steps 6, 7 and 8.
- **`forge cf deploy`, `forge cf upload` and `forge cf preview` take only their own flags, and pass wrangler no other argument.** All three
  take `--env`, `--check` and `--secrets`; `forge cf upload` adds `--config` and `--preview-alias`, and `forge cf preview` adds `--preview-name`,
  which reaches wrangler as `--name`. None has a short form. Any other flag, a positional and anything after `--` are refused before any request
  or spawn, so `--secrets-file`, `--name`, `--worker-name`, `--var` and every other wrangler flag no longer reach wrangler. Each refuses a
  `WRANGLER_CI_OVERRIDE_NAME` that names a Worker other than the config's, and a `--secrets` module that does not exist, and none reads
  `.forge/settings.json`. `validate-deploy-unarmed` fails a committed `package.json` script or workflow line that gives a forge deploy verb `--`,
  a positional or a flag the verb does not take. It reads a quoted value, `${{ … }}` included, as one argument, and a redirection as the end of
  the verb's arguments. `forge cf sync` reports a Workers Builds command that does the same as `drift`, and `DeployCommandVerdict` gains
  `wrong-arguments`. Rule `forge-cf-wrangler-args-forge-owned` is added (`CLOUDFLARE_TOOLING.md` §2, `src/tooling/cf/README.md` "Deploying").
  Migration step 8.
- **`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse while the deployed Worker lacks a declared secret**, `--check` included,
  whenever the app declares secrets, before wrangler builds or uploads anything. An uploaded version can be promoted to
  production, so it passes the check deploy would. Each prints the `forge cf secret status` report for the environment `--env`
  or `CLOUDFLARE_ENV` selects, else the top-level Worker; a `stale` row never blocks. The check reads `CLOUDFLARE_API_TOKEN` and needs
  Workers Scripts Read, so `wrangler login` alone no longer deploys, uploads or previews such an app. With no declaration, no check runs and no
  credential is read. `createUploadCommand` and `createPreviewCommand` take the optional `remote` argument `createDeployCommand` takes
  (`src/tooling/cf/README.md` "Before deploying an environment"). Migration steps 1 and 8.
- **Every `forge cf` and `forge db` verb authenticates with `CLOUDFLARE_API_TOKEN` and finds the account as wrangler does, and
  `--account-id` and `--api-token` are removed.** Both are now unknown flags on every verb, `forge cf sync zone`'s `--api-token` included. A
  missing or empty token is refused before any request, naming the variable and the token permission that verb needs, never a value. The
  account is the wrangler config's `account_id` for the selected environment, inherited by an `env.<name>` block, then `CLOUDFLARE_ACCOUNT_ID`,
  then the one account the token reaches; a token that reaches several or none is refused, naming both ways to state the account.
  `forge cf sync` refuses environments whose `account_id`s differ. `--zone-id` and `CLOUDFLARE_ZONE_ID` are unchanged (`CLOUDFLARE_TOOLING.md` §1d).
  Migration steps 1 and 2.
- **`forge cf sync` reconciles the secrets of each deployed Worker, one wrangler environment at a time.** It compares names only, for every
  environment but `dev`, or for the one a new `--env`/`-e` names. Under `--commit` it generates each missing root slot in memory and writes it
  to Cloudflare, in one bulk write per Worker. It never overwrites a secret and never pushes a provided one. It deletes a deployed secret that no
  declaration holds only when one of two new repeatable flags names it: `--prune NAME`, or `--prune-key NAME` for a `{ROOT}_A`/`{ROOT}_B` slot or
  a `*_KEY_RING`. `--prune` refuses key material, and both refuse a declared name. An unnamed stale secret reads `stale — kept` and a named one
  `delete on --commit`. A provided secret reads `unverified` when the Worker holds it and `missing` when it does not, never `in-sync`. A Worker
  that does not exist yet is first drafted as a stub that answers `404`, with its `workers.dev` route and preview URLs off. A write refused under
  a gradual deployment (10214) names finishing it in the dashboard by sending 100% of traffic to the version that should serve. A write refused
  while the latest upload is undeployed (10215), which may be a preview, names a Workers Builds deploy of the production commit, and neither
  names promoting the latest upload. Under
  `IS_SANDBOX=1`, `--commit` writes no secret to any Worker, `--env dev` included, and reports each pending write as an error, so the run fails.
  It reads the declaration from `--secrets`, resolved beside the wrangler config. The report gains the actions `missing`, `unverified`, `stale`, `would-delete` and
  `deleted`, and `createSecretsHandler` takes `SecretsHandlerOptions`, with an optional `prune`, in place of a config path. Rule
  `forge-cf-sync-secrets-create-only` is added (`CLOUDFLARE_TOOLING.md` §1d, `AUTH_MOUNTING.md` §7). Migration steps 10 and 11.
- **`forge cf sync zone --commit` owns only the two rules it marks, and writes every other rule back unchanged and in place.** Forge's rules
  carry exactly the `ref` `forge:firewall:allow` or `forge:redirect:apex`, and forge creates, updates and deletes them. Every other rule is
  foreign, one with another `forge:*` ref included: it keeps its `id`, `ref` and position and never counts as drift for `--check`. A phase holding
  only foreign rules is not written, and an existing ruleset keeps its description. A rule an earlier forge wrote carries no `ref`, so it is
  foreign too: the first `--commit` keeps it and appends forge's marked rule after it, and nothing flags it. The table is one row per rule,
  `Phase | Rule | Owner | Action | Detail`, and each `--json` phase gains `rules: [{ ref, owner, action, description }]`
  (`CLOUDFLARE_TOOLING.md` §1f). Migration step 10.
- **`@y-core/forge/tooling/cf` drops `rulesInSync`; `planZoneRules` returns `desired[].ref`.**
  `forge cf sync zone --check` replaces a positional `rulesInSync(desired, remote)` comparison, and fails only on forge's own rules.
- **The canon refuses a deploy that bypasses forge.** `workers-platform-gate-before-deploy` fails a `package.json` or `.github/workflows/` line
  that runs `wrangler deploy`, `wrangler versions upload` or `wrangler preview` without `--dry-run`, uses `cloudflare/wrangler-action`, or passes
  `--` to `forge cf deploy`, `forge cf upload` or `forge cf preview`. It warns on a deploy, upload or preview script that runs a forge deploy verb
  without `verify` or `--check`, and on one that passes `--force` or `--no-verify`. `workers-platform-no-force-deploy` is retired into it, and
  `workers-platform-dev-vars-ignored` is renamed `workers-platform-local-secrets-ignored`, which requires `.forge/` to be gitignored.
  `WORKERS_PLATFORM.md` §4a–§4c and §4e and `BOUNDARIES.md` §5a now teach the forge path. Migration steps 4 and 8.
- **The boundary rows resolve tsconfig `paths` and `baseUrl` aliases, so an aliased import that crosses a boundary now fails.**
  `validate-secrets-boundary`, `validate-ssr-boundary`, `validate-client-boundary`, `validate-import-boundary` with its feature slices,
  `validate-vendor-boundary` and `validate-namespace-graph` read the root `tsconfig.json` through its `extends` chain, and judge an aliased
  specifier as the module it resolves to. A `tsconfig.json` in that chain that does not parse fails each row. Each of these
  rows declares no `watches`, so `verify --affected` runs it on every change, since no path list bounds the `extends` chain it reads. `@y-core/forge/tooling/gate` exports the type
  `TsconfigPaths`, and `validateSsrBoundary`, `buildGraph` and `diffEdgeModules` take an optional trailing `aliases`. Migration step 9.
- **`requireAdmin`, `requireEnrollment`, `requirePendingEnrollment` and `requireFreshStepUp` refuse an identity only `resolveAuth` established.**
  `resolveAuth` never judges an owed step-up, so `[resolveAuth, requireAdmin]` admitted a session that had proved its first factor and still owed
  its second. Each of these guards now throws unless `requireAuth` admitted the request, so that wiring fails on its first request; mount
  `requireAuth` between them. `resolveAuthView` refuses the same identity on a `require-auth` or `require-admin` page with the sign-in redirect,
  and the account, enrollment and admin action handlers treat it as signed out. `createAuthGuards` groups already run `requireAuth` first and are
  unchanged. Migration step 13.
- **`createPdfImage` refuses an alpha PNG whose rows declare more than 16 MiB (`MAX_PDF_IMAGE_BYTES`), unread and before anything is
  inflated.** The pixel ceiling left the bit depth free, so a small crafted 2000×2000 16-bit RGBA PNG inflated past a Worker's 128 MB isolate.
  The size counted is height × (1 + width × bytes per pixel). A 2000×2000 8-bit RGBA PNG still embeds. A 16-bit RGBA PNG at that size, and a
  tall, narrow alpha PNG such as 1×4,000,000 8-bit RGBA, are now refused. Re-save such an image at 8 bits per channel or smaller.
  `MAX_PDF_IMAGE_BYTES` is exported beside `MAX_PDF_IMAGE_PIXELS` for a caller that pre-checks uploads.
- **Default log redaction masks more keys, and a short stem now matches only a whole key segment.**
  - Newly masked: `csrf`, `recoverycode`, `hmac`, `sessid`, `sid`, `jwt`, `assertion`, `clientdatajson`, `ip`, `ipv`, `pin`, `mac`, `sig` and
    `auth` keys (e.g. `clientIp`, `x-auth`, `userPin`, `clientIPv4`, `recoveryCode`, `hmacSha256`, `PHPSESSID`). A bare `key` stays unmasked;
    add `also: ["key"]` to mask it.
  - Also newly masked: `pwd`, `pass` and `codeverifier` keys (e.g. `dbPass`, `user_pwd`, `code_verifier`, `codeVerifier`); `pass` matches
    only a whole segment, so `bypass` and `passage` stay unmasked. None is in the v0.8.4 set (`git show v0.8.4:src/logging/redact.ts`).
  - A stem of three characters or fewer, or `auth`, `key` or `pass`, in the built-in set, `also` or `allow`, matches a key segment split at camelCase,
    acronym, digit and punctuation boundaries rather than a substring, when the stem is itself a single segment (`otp` excepted). `also: ["ssn"]`
    no longer masks `userssn`; it does mask `user_ssn`, `userSsn` and `userSSNs` (an acronym run before a lowercase letter counts whole). A
    stem spelled across segments (`x-id`) still matches by substring.
  - A string under a `url`, `href`, `location`, `referer` or `referrer` key segment, or its plural (`urls`, `redirectUrls`), logs without its
    query, fragment or credentials when it parses as an absolute URL or starts with `/` or `\` (`/login?next=…` logs as `/login`,
    `//cdn.example/x?t=1` as `//cdn.example/x`), and so does each string in an array under such a key: on every channel with redaction on,
    and on the console and `createKvLogChannel` with redaction off. A bare `?query` or a scheme-less relative path logs as written.
  - Migration: `allow` any key you relied on seeing; spell a short `also` stem as the whole segment.
- **The JSX renderer drops every `hx-on` attribute, as it drops a bare `on*` name and `style`.** `hx-on:click`, `hx-on-click`, `hx-on::load`,
  `hx-on_click`, a bare `hx-on` and each `data-hx-on` spelling, in any letter case, no longer render, because htmx compiles the value as script
  after the parser decodes entities and escaping cannot make an untrusted one safe. No prop or option restores one. `hx-vals`, `hx-headers` and
  `hx-trigger` still render. Rule `forge-htmx-evaluated-literal` now warns on an `hx-on` value interpolated into a template string in `.ts` or
  `.tsx` source, instead of on a braced JSX `hx-on`. Migration: move the handler into a `ui/client` controller, or write it as literal markup
  through `markSafeHtml`, the trusted bypass (`docs/HTMX.md` §7b).
- **`definePage` and `defineAction` bind a Turnstile token to its own form.** `ActionTurnstileOptions` gains a required `action`, the value
  the form's widget renders as `data-action`; a route whose `turnstile` states none, or one outside Turnstile's `[A-Za-z0-9_-]{1,32}`, throws
  when it is defined, naming the route. A token whose siteverify answer carries another action is refused as `action-mismatch`. `verify`
  may no longer set `expectedAction`; it still sets the hostname, as `verify: () => ({ expectedHostname })`, and the cdata. The auth forms'
  `AuthTurnstileOptions.verify` returns the same `Partial<Omit<TurnstileVerifyOptions, "tokenField" | "expectedAction">>`, so it may now set
  `expectedCData` too. `CF-Connecting-IP` is sent to siteverify as `remoteip` only when the chain sets `trustCfHeaders: true`, on these routes
  and on the auth forms alike (`src/app/README.md`). Migration step 14.
- **The JSX renderer drops an htmx request attribute whose value is a script URL.** `hx-get`, `hx-post`, `hx-put`, `hx-patch`, `hx-delete`,
  `hx-action` and `hx-query`, in every `data-hx-`, `:inherited`, `:append` and letter-case spelling, no longer render when the value begins
  `js:` or `javascript:` once whitespace and control characters are stripped. `hx-push-url` and `hx-replace-url` render unchanged, as does
  every other request URL. An SVG `<set>` or `<animate>` whose `attributeName` is `href` or `xlink:href` now has `to`, `from` and each
  `values` entry passed through `sanitizeUrl`, so a script URL there renders as `"#"`. No prop or option restores either (`docs/HTMX.md` §7a).
- **`bindAttr` refuses the htmx selector attributes, and judges an animation into `href` as the renderer does.** `isBindAttrRefused` now
  refuses `hx-target`, `hx-swap`, `hx-select`, `hx-select-oob`, `hx-swap-oob`, `hx-include`, `hx-indicator`, `hx-disable` and `hx-sync` in
  every `data-hx-`, `:inherited`, `:append` and letter-case spelling, so `bindAttrAttr` throws on them and `bindAttr` reports and skips them,
  since a signal is seeded from `data-island-state` (`docs/HTMX.md` §7); `hx-swap` carries a selector in its `show:` and `scroll:` modifiers.
  `bindAttr` also refuses `attributeName` on a `<set>` or `<animate>`, and on one animating `href` or `xlink:href`, or naming no target, it
  collapses a script URL in a bound `to`, `from` or `values` entry to `"#"`. Migration: render the selector or swap as a literal and bind the
  state that chooses between fixed targets instead.
- **`loadSpriteGlyphs` rejects a `url` that is not absolute with a `TypeError`**, before any fetch, where it used to resolve `{}` on every
  call and retry the fetch each time. A failed fetch or a non-`ok` response still resolves `{}`. Migration: pass an absolute URL, or read a
  sprite your own Worker serves through the `ASSETS` binding and `parseSpriteGlyphs` (`src/ui/README.md` "Read a glyph's markup at runtime").
- **The health route splits into a public liveness route and a deep route behind an access check.** `serveLiveness` answers a constant
  `200` `{ ok: true }` and runs no check. `createHealthCheck(checks, options)` and `createHealthChecks(…).handler(options)` require
  `options.access`, typed `HealthCheckAccess`: a predicate over the request's context, or `"allow-unauthenticated"`. A request it refuses
  gets `403` before any check runs, and a handler built without it throws. The deep result is held for 30 seconds per `env`, and
  concurrent requests share one run. `HealthCheckOptions` takes `Bindings`. Migration step 15.
- **`createAuthGuards` throws at registration on a route no group guards.** A group's stack covers only its own map's direct routes, and the
  shipped `admin` group carries no guard, so a route added straight into the `admin` map, or under a nested map no group names, mounted with no
  guard at all. It now throws on the first route under `auth`, `account` or `admin` whose map no group in the table names, and on the first
  `admin` route whose group lists neither `require-admin` nor `require-approval`, naming the route and the fix. `AuthRouteGroup` gains
  `admitsNonAdmins?: boolean` for an `admin` group non-administrators are meant to reach. A group listing `require-approval`, such as
  `admin.elevate`, needs no `require-admin` (`AUTH_MOUNTING.md` §2).
  Migration step 16.
- **An email-change link dies once a newer request is made or a change completes.** The token now carries the account's address key and its
  `email_change_requested_at` stamp, each field base64url-encoded. Confirming an `approve` link checks both against the account. The `move`
  stage's `UserStore.changeEmail(id, email, emailKey, at, held)` writes only while the row still holds `held.emailKey` and `held.requestedAt`.
  Either check failing answers the new `AuthEmailChangeReason` `"stale"`, and a refused move signs no session out. `AuthUser` gains `emailChangeRequestedAt: number | null`. The mails
  and the clicks are unchanged, and `schema.sql` is untouched. Links in flight at deploy fail closed as `unrecognized`, so their owner requests
  the change again. Migration step 17.
- **Opening an authenticator-app page no longer creates or rotates a pending secret; a `POST` does.** `GET /account/totp`, `/account/totp/replace`
  and `/auth/enroll/totp` show a pending secret only when one is already held. Otherwise they show a button posting to the new routes
  `defineAccountRoutes`' `totpBegin` (`POST /totp/begin`) and `totpReplaceBegin` (`POST /totp/replace/begin`), or `defineAuthRoutes`' `enroll.totpBegin`
  (`POST /enroll/totp/begin`). `registerAuth` and `registerAccount` mount them. An app mapping these route maps itself adds
  `createTotpManageActions`' `totpBegin` and `totpReplaceBegin` and `createTotpEnrollActions`' `totpBegin`. `ChallengeStore` gains `peek(key)`,
  which reads a live entry without spending it; a store written by hand adds it. `TotpReplaceableFactorService` now extends the new
  `TotpAppFactorService` and gains `peekEnrollment` and `peekReplacement`; the authenticator-app pages answer 404 for an offered `totp-app`
  service without `peekEnrollment`. `TotpEnrollState` gains `{ status: "unstarted", mode, beginPath }`, which a replaced `enrollTotp`,
  `accountTotp` or `accountTotpReplace` view renders (`docs/AUTH_FLOWS.md` §4). Migration step 18.
- **Schema: `auth_otp_state` is keyed by account and browser, and its guess budget moves to the new table `auth_otp_budget`.** The primary
  key becomes `(user_id, binding)` and `binding` becomes `NOT NULL`; `attempts` and `window_started_at` move to `auth_otp_budget`, which holds
  each account's cooldown and guess budget across every browser. A code asked for from another browser no longer cancels the owner's pending
  one. `OtpStateStore.issue` takes a fifth argument, `maxPending`, and refuses a new browser while that many others hold live codes
  (`AUTH_OTP_MAX_PENDING`, new). The composed migration copies the pending codes into the rebuilt `auth_otp_state` and creates
  `auth_otp_budget` empty, so each account's cooldown and guess count start again. A code pending at deploy has no budget row, so it reads as
  expired and its visitor asks for a new one. Migration step 23.
- **Schema: `auth_factors` adds `failed_total INTEGER NOT NULL DEFAULT 0` and `locked_at INTEGER`, which the authenticator-app lock under
  Added keeps.** `AuthSecurityEventType`, and so `AuthNotifiedEventType`, gain `factor-locked`; notice copy keyed by `AuthNotifiedEventType`
  stops compiling until it has that entry. `AuthFactorReason` gains `locked` and `lock-started`, `AuthSigninNotice` gains `locked`, and
  `AuthFactor` gains `failedTotal` and `lockedAt`. `FactorStore.countAttempt(userId, kind, at, budget, origin)` takes an `AuthGuessBudget`
  (`maxAttempts`, `lockoutMs`, `ceiling`) and the acting `origin`, and answers an `AuthGuessSpent` (`factor`, `lockStarted`).
  `CredentialStore.recordUse` and `RecoveryCodeStore.consume` clear the owner's lock in their own batch; a store written by hand does the same.
  Migration step 23.
- **The email-code contracts change for the email-code lock under Added.** `AuthSecurityEventType` gains `otp-locked` and `locks-cleared`;
  `AuthNotifiedEventType` gains `locks-cleared` and excludes `otp-locked`, so notice copy keyed by it stops compiling until it has the new entry.
  `AuthMessage` gains the kind `otp-unlock`, so an `AuthNotifier` with an exhaustive `switch` on `message.kind` stops compiling until it handles
  it. `createAuthRequestServices` takes a required `unlockUrl(c, token)`, and `EmailOtpOptions` takes a required `unlockUrl` and `defer`.
  `OtpStateStore.issue` answers an `AuthOtpIssue` (`issued`, `refused` or `locked`) where it answered a `boolean`;
  `OtpStateStore.countAttempt(userId, at, budget, binding, origin)` takes an `AuthOtpGuessBudget` (`maxAttempts`, `windowMs`, `ceiling`) and the
  acting `origin`, and answers an `AuthOtpGuessSpent` (`state`, `lockStarted`, `lockedAt`); the new `OtpStateStore.unlock(userId, lockedAt, at)`
  clears only the lock stamped at `lockedAt`. `AdminUserStore.resetFactors` clears the email-code lock. A store written by hand does the same
  (`docs/AUTH_MOUNTING.md` §3a). Migration step 23.
- **The verification contracts change for the `factor-guesses` event under Added.** `AuthSecurityEventType`, and so `AuthNotifiedEventType`,
  gain `factor-guesses`: notice copy keyed by `AuthNotifiedEventType` stops compiling until it has that entry. `AuthSecurityNotice` becomes a
  union whose `factor-guesses` member carries `guesses`: a notifier reading it narrows on `type`, and an `interface` extending it no longer
  compiles. `FactorStore.recordVerification(id, userId, counter, at, frame, guesses, origin, resealed?)` takes the count, or `null`, and the
  acting `origin`. `CredentialStore.recordUse(id, signCount, backedUp, at, guessFloor, origin)` answers `{ used, guesses }` and
  `RecoveryCodeStore.consume(userId, factorId, hash, at, guessFloor, origin)` answers `{ consumed, guesses }`, where each answered a `boolean`.
  `OtpStateStore.clear(userId, at, guessFloor, origin)` answers the count it recorded, or `null`. `PasskeyAuthenticationInput` takes a
  required `origin`, and `PasskeyAuthentication` gains `guesses`. `AuthFactorVerified` and `AuthSignin` gain an optional `guessed`. A store
  written by hand records the event in the same batch (`docs/AUTH_MOUNTING.md` §3a). Migration step 23.
- **`AdminUserStore` and `AdminUserService` gain a required `clearLocks(id, at, adminId)`**, the administrator's clear-lock under Added. One
  written by hand implements it (`docs/AUTH_MOUNTING.md` §3a). The `users` map `defineAdminRoutes` builds gains `clearLocks`, so an app that maps
  it with an actions object of its own maps that route too. Migration step 23.
- **`createAuthGuards` takes a required `web`, the `AuthWebOptions` the pages are registered with, and writes every return-to under its
  `returnParam`.** `AuthGuardChainOptions.auth` no longer takes `returnParam`. A mount that set the guards' parameter apart from
  `AuthWebOptions.returnParam` sent an owed enrollment to a page that read another name, and the visitor lost the page they asked for. A
  hand-wired `requireAuth` still takes `returnParam` itself. Migration step 24.
- **The passkey finish endpoints answer `200` with `{}`, where they answered `{ "redirect": "<target>" }`.** This covers
  `POST /auth/verify/passkey/finish`, `/auth/enroll/passkey/register/finish` and `/account/passkeys/register/finish`. Forge's browser
  controller never read the body: it navigates to the page's `data-passkey-redirect`, which is unchanged. A client of your own that read
  `redirect` reads that attribute instead. A demand store that fails after the ceremony no longer turns a stored passkey into a 503.
- **A confirmed email change and a spent recovery code revoke every access token the user holds**, as `AdminUserStore.resetFactors` already
  did, in the batch that ends their sessions and only where the change landed. A script that calls your API with a personal access token stops
  working once its owner changes address, or signs in or steps up with a recovery code, until it is issued a new token. No security event or
  notice type is added: the existing `email-changed` and `recovery-code-used` ones stand for it. A `UserStore.changeEmail` or
  `RecoveryCodeStore.consume` written by hand revokes them too (`AUTH_MOUNTING.md` §3a). Migration step 23.
- **`RecoveryCodeStore.commit(userId, factorId, hash, at, origin)` takes the hash of the code the user confirmed**, and swaps the staged set in
  only while it still holds that code. A set re-staged from another tab between the check and the commit was promoted unseen; it now commits
  nothing and answers `false`. The factor's spent guesses are cleared only by a commit that promoted a set, where a commit that lost the race
  also cleared them. A store written by hand takes the new argument and holds the same guard.
- **`AdminUserStore.search` and `AdminUserService.search` answer in `emailKey` order, and page on the last `emailKey` shown.** `page.after`
  for a search is an email key, not a user id; `list` still pages on the id. The unique email index now hands the rows back in page order, so a
  page reads only its own rows where it read and sorted every match. The admin user list links its next search page by email key, and its
  `after` query parameter is a canonical user id without `q` and an email key of at most 254 characters with it.
- **`purgeAuthEphemera` deletes access tokens revoked or expired more than `lapsedAccessTokenTtlMs` ago**, 30 days by default
  (`AUTH_LAPSED_ACCESS_TOKEN_TTL_MS`, new) and at least a day, measured from the revocation, or the expiry where none. Its report's
  `deleted` gains `accessGrants`, so a test comparing the whole report adds it. A purged token drops off its holder's list, and verifying it
  answers `unknown` where it answered `revoked` or `expired`. It purges security events by their UUIDv7 `id`, which carries
  the instant the event was written, in place of `at`.
- **Schema: the auth indexes change, and `auth_sessions` reorders its columns.** `auth_security_events_at` is dropped. `auth_access_tokens_lapsed`,
  on `auth_access_tokens (COALESCE(revoked_at, expires_at)) WHERE revoked_at IS NOT NULL OR expires_at IS NOT NULL`, is added.
  `auth_users_webauthn_id` becomes partial, `WHERE webauthn_id IS NOT NULL`. `auth_credentials_user_id`, `auth_identity_links_user_id` and
  `auth_access_tokens_user_id` become `(user_id, id)`. `auth_sessions` now reads `id, token_hash, user_id, device, signed_in_at,
  last_seen_at, expires_at, step_up_at, step_up_kind`, with its keys and checks unchanged, so the next composed migration rebuilds an
  existing `auth_sessions` through a copy; the index changes are each a `DROP`/`CREATE INDEX`. The index `auth_sessions_id` becomes the table
  constraint `UNIQUE (id)`, so a reference to a session's `id` from another schema survives a later rebuild. Migration step 23.
- **`AuthEphemeraPurgeReport.deleted` gains `tombstones`**, the count of account tombstones the purge swept. Code that builds a whole report,
  such as a fake, supplies it.
- **`AuthGuardOptions.services` takes `AuthGuardServices`**, a `sessions` resolver whose store needs only `resolve`, plus
  `absoluteLifetimeMs`, in place of the whole `createAuthRequestServices` resolver, so the guards can run on a session store with no D1.
  The resolver `createAuthRequestServices` returns is still accepted unchanged; a type naming `AuthRequestServicesResolver` for the guards
  names `AuthGuardServices`.
- **Every exported noun-named behavior factory is renamed verb-first: `create*` for a factory, `define*` for a route map.** Types,
  option types, the `rateLimit:` guard-group key, the `requestId` chain option and the `requestId` log field keep their names. A thrown
  message names the new function. Migration step 19.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `cors` | `createCors` | `security` |
  | `crossOriginProtection` | `createCrossOriginProtection` | `security` |
  | `originProtection` | `createOriginProtection` | `security` |
  | `originGuard` | `createOriginGuard` | `security` |
  | `rateLimit` | `createRateLimiter` | `security` |
  | `requestId` | `createRequestIdMiddleware` | `security` |
  | `csrfMintStage` | `createCsrfMintStage` | `form` |
  | `requestLogger` | `createRequestLogger` | `logging` |
  | `consoleChannel` | `createConsoleChannel` | `logging` |
  | `kvLogChannel` | `createKvLogChannel` | `logging` |
  | `schemaHealthCheck` | `createSchemaHealthCheck` | `storage/db` |
  | `schemaHealthMonitor` | `createSchemaHealthMonitor` | `storage/db` |
  | `d1Sessions` | `createD1Sessions` | `storage/db` |
  | `signedObjectLink` | `createSignedObjectGuard` | `storage/r2` |
  | `r2Backend` | `createR2Backend` | `storage/r2` |
  | `forMethod` | `createMethodFilter` | `router` |
  | `sessionMiddleware` | `createSessionMiddleware` | `session` |
  | `healthCheck` | `createHealthCheck` | `app` |
  | `pageShell` | `createPageShell` | `app` |
  | `authCsrfRefusal` | `createAuthCsrfRecovery` | `auth/web` |
  | `authRequestServices` | `createAuthRequestServices` | `auth/web` |
  | `authPaths` | `createAuthPaths` | `auth/web` |
  | `authRoutes` | `defineAuthRoutes` | `auth/web` |
  | `accountRoutes` | `defineAccountRoutes` | `auth/web` |
  | `adminRoutes` | `defineAdminRoutes` | `auth/web` |

- **Every function a runtime barrel publishes is named for what it does: a verb first, `create*` when it returns a new thing.** Pure
  functions are included, and the four former carve-outs (`authNav`, `authEnrolmentPaths`, `routePaths`, `fragmentResponse`) end. Only the
  contract class keeps its name: `html`, `sql`, `cn`, `cva`, `ok`, `err`, `jsx`, `jsxs` and `jsxDEV`, and every re-export of another package
  (`docs/NAMESPACES.md` §5e). Types, option keys, props, `data-*` hooks and a step's `label` keep their names. A thrown message names the new
  function. `ui/assets/build`'s `sanitizeSVG` becomes `sanitizeSpriteSvg`, so it no longer shares a name with `render/markdown`'s
  `sanitizeSvg`. The `testing`, `relax` and `tooling` barrels follow in the next entry, and the `warden` barrels in the one after it.
  Migration step 20.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `metaTags` | `renderMetaTags` | `app` |
  | `authIdentifies` | `isAuthIdentifyingFactor` | `auth` |
  | `authKeyId` | `deriveAuthKeyId` | `auth` |
  | `authKeysRetirable` | `checkAuthKeysRetirable` | `auth` |
  | `authNonceKey` | `deriveAuthNonceKey` | `auth` |
  | `onPasskeyPrf` | `registerPasskeyPrfHandler` | `auth/client` |
  | `approvalSchema` | `createApprovalSchema` | `auth/web` |
  | `authAdminElevateSchema` | `createAuthAdminElevateSchema` | `auth/web` |
  | `authAdminSearchSchema` | `createAuthAdminSearchSchema` | `auth/web` |
  | `authAdminUserSchema` | `createAuthAdminUserSchema` | `auth/web` |
  | `authEmailChangeSchema` | `createAuthEmailChangeSchema` | `auth/web` |
  | `authEnrolmentPaths` | `listAuthEnrollmentPaths` | `auth/web` |
  | `authNav` | `renderAuthNav` | `auth/web` |
  | `authPasskeyLabelSchema` | `createAuthPasskeyLabelSchema` | `auth/web` |
  | `authSessionRevokeSchema` | `createAuthSessionRevokeSchema` | `auth/web` |
  | `authSigninSchema` | `createAuthSigninSchema` | `auth/web` |
  | `authSignupSchema` | `createAuthSignupSchema` | `auth/web` |
  | `authTotpEnrolSchema` | `createAuthTotpEnrollSchema` | `auth/web` |
  | `authVerifySchema` | `createAuthVerifySchema` | `auth/web` |
  | `env` | `createEnvRef` | `config` |
  | `optionalGroup` | `createOptionalGroup` | `config` |
  | `requiredGroup` | `createRequiredGroup` | `config` |
  | `bindingSchema` | `createBindingSchema` | `context` |
  | `bindingSetSchema` | `createBindingSetSchema` | `context` |
  | `contextVar` | `createContextVar` | `context` |
  | `atRestKeyId` | `deriveAtRestKeyId` | `crypto/keyring` |
  | `formToObject` | `convertFormToObject` | `form` |
  | `mintCsrf` | `issueCsrfToken` | `form` |
  | `rawHtml` | `markSafeHtml` | `html` |
  | `safeUrl` | `sanitizeUrl` | `html` |
  | `scriptJson` | `serializeScriptJson` | `html` |
  | `fragmentResponse` | `createFragmentResponse` | `http` |
  | `htmlResponse` | `createHtmlResponse` | `http` |
  | `jsonResponse` | `createJsonResponse` | `http` |
  | `pdfResponse` | `createPdfResponse` | `http` |
  | `safeRedirectPath` | `sanitizeRedirectPath` | `http` |
  | `levelAtLeast` | `isLevelAtLeast` | `logging` |
  | `asyncDialogTrigger` | `createAsyncDialogTriggerAttrs` | `render/htmx` |
  | `dependentSelect` | `createDependentSelectAttrs` | `render/htmx` |
  | `formSubmit` | `createFormSubmitAttrs` | `render/htmx` |
  | `hxAttrs` | `createHxAttrs` | `render/htmx` |
  | `hxCurrentUrl` | `readHxCurrentUrl` | `render/htmx` |
  | `hxHeaders` | `createHxHeaders` | `render/htmx` |
  | `hxSource` | `readHxSource` | `render/htmx` |
  | `hxTarget` | `readHxTarget` | `render/htmx` |
  | `infiniteScroll` | `createInfiniteScrollAttrs` | `render/htmx` |
  | `liveSearch` | `createLiveSearchAttrs` | `render/htmx` |
  | `oobAppend` | `createOobAppendAttrs` | `render/htmx` |
  | `oobSwap` | `createOobSwapAttrs` | `render/htmx` |
  | `paginatedTableLink` | `createPaginatedTableLinkAttrs` | `render/htmx` |
  | `codeBlockText` | `readCodeBlockText` | `render/markdown` |
  | `lineAtOffset` | `findLineAtOffset` | `render/markdown` |
  | `markdownChildren` | `readMarkdownChildren` | `render/markdown` |
  | `pdfContentBox` | `computePdfContentBox` | `render/pdf` |
  | `toPdfElements` | `convertToPdfElements` | `render/pdf` |
  | `postScriptName` | `readPostScriptName` | `render/pdf/build` |
  | `svgPathCommands` | `parseSvgPathCommands` | `render/pdf/build` |
  | `svgToMark` | `convertSvgToMark` | `render/pdf/build` |
  | `result` | `captureResult` | `result` |
  | `toError` | `convertToError` | `result` |
  | `routePaths` | `listRoutePaths` | `router` |
  | `assetSecurityHeaders` | `listAssetSecurityHeaders` | `security` |
  | `routeKeySuffix` | `deriveRouteKeySuffix` | `security` |
  | `latestD1Backup` | `findLatestD1Backup` | `storage/backup` |
  | `uuidFromBytes` | `convertBytesToUuid` | `storage/db` |
  | `uuidToBytes` | `convertUuidToBytes` | `storage/db` |
  | `uuidv7` | `generateUuidv7` | `storage/db` |
  | `uuidv7Bytes` | `generateUuidv7Bytes` | `storage/db` |
  | `bytesCodec` | `createBytesCodec` | `storage/kv` |
  | `jsonCodec` | `createJsonCodec` | `storage/kv` |
  | `textCodec` | `createTextCodec` | `storage/kv` |
  | `forgeUiSpriteSources` | `listForgeUiSpriteSources` | `ui/assets/build` |
  | `sanitizeSVG` | `sanitizeSpriteSvg` | `ui/assets/build` |
  | `svgToSymbol` | `convertSvgToSymbol` | `ui/assets/build` |
  | `toHex` | `convertRgbToHex` | `ui/assets/build` |
  | `activeElement` | `readActiveElement` | `ui/client` |
  | `afterTransitions` | `registerAfterTransitions` | `ui/client` |
  | `asElement` | `convertToElement` | `ui/client` |
  | `closestAcross` | `findClosestAcross` | `ui/client` |
  | `computed` | `createComputed` | `ui/client` |
  | `contains` | `hasDescendant` | `ui/client` |
  | `effect` | `createEffect` | `ui/client` |
  | `elementById` | `findElementInTree` | `ui/client` |
  | `eventTarget` | `readEventTarget` | `ui/client` |
  | `lazy` | `registerLazyImport` | `ui/client` |
  | `ownerDocument` | `readOwnerDocument` | `ui/client` |
  | `ownerWindow` | `readOwnerWindow` | `ui/client` |
  | `safeStorage` | `readLocalStorage` | `ui/client` |
  | `signalRecord` | `createSignalRecord` | `ui/client` |
  | `applyStateAttrs` | `applyStateToElement` | `ui/contracts` |
  | `currentAttrs` | `createCurrentAttrs` | `ui/contracts` |
  | `descriptionId` | `deriveDescriptionId` | `ui/contracts` |
  | `dialogNameAttrs` | `createDialogNameAttrs` | `ui/contracts` |
  | `invokerAttrs` | `createInvokerAttrs` | `ui/contracts` |
  | `menuItemAttrs` | `createMenuItemAttrs` | `ui/contracts` |
  | `nameAttrs` | `createNameAttrs` | `ui/contracts` |
  | `presentationAttrs` | `createPresentationAttrs` | `ui/contracts` |
  | `safeBindAttrValue` | `sanitizeBindAttrValue` | `ui/contracts` |
  | `scopeAttrs` | `createScopeAttrs` | `ui/contracts` |
  | `stateAttrs` | `createStateAttrs` | `ui/contracts` |
  | `tabId` | `deriveTabId` | `ui/contracts` |
  | `titleId` | `deriveTitleId` | `ui/contracts` |
  | `triggerId` | `deriveTriggerId` | `ui/contracts` |
  | `contrastRatio` | `computeContrastRatio` | `ui/contracts/theme` |
  | `dialQuery` | `formatDialQuery` | `ui/contracts/theme` |
  | `hexToOklch` | `convertHexToOklch` | `ui/contracts/theme` |
  | `leverRows` | `listLeverRows` | `ui/contracts/theme` |
  | `lightDark` | `formatLightDark` | `ui/contracts/theme` |
  | `liveRatios` | `listLiveRatios` | `ui/contracts/theme` |
  | `oklabToLinearSrgb` | `convertOklabToLinearSrgb` | `ui/contracts/theme` |
  | `oklchCss` | `formatOklchCss` | `ui/contracts/theme` |
  | `oklchToHex` | `convertOklchToHex` | `ui/contracts/theme` |
  | `ratioKey` | `deriveRatioKey` | `ui/contracts/theme` |
  | `relativeLuminance` | `computeRelativeLuminance` | `ui/contracts/theme` |
  | `scalePairs` | `listScalePairs` | `ui/contracts/theme` |
  | `scaleVars` | `listScaleVars` | `ui/contracts/theme` |
  | `schemeCss` | `formatSchemeCss` | `ui/contracts/theme` |
  | `shapeVars` | `listShapeVars` | `ui/contracts/theme` |
  | `sideStep` | `resolveSideStep` | `ui/contracts/theme` |
  | `srgbGamma` | `applySrgbGamma` | `ui/contracts/theme` |
  | `stepProperty` | `deriveStepProperty` | `ui/contracts/theme` |
  | `toSrgbGamut` | `convertToSrgbGamut` | `ui/contracts/theme` |
  | `buttonVariants` | `resolveButtonClasses` | `ui/core` |
  | `fieldControlProps` | `mergeFieldControlProps` | `ui/core` |
  | `fieldDescribedBy` | `deriveFieldDescribedBy` | `ui/core` |
  | `fieldDescriptionId` | `deriveFieldDescriptionId` | `ui/core` |
  | `fieldErrorId` | `deriveFieldErrorId` | `ui/core` |
  | `fieldId` | `deriveFieldId` | `ui/core` |
  | `toneSurface` | `resolveToneSurfaceClasses` | `ui/core` |
  | `toneVariants` | `resolveToneClasses` | `ui/core` |
  | `commandAttrs` | `createCommandAttrs` | `ui/server` |
  | `fieldAttr` | `createFieldAttr` | `ui/server` |
  | `formDigits` | `createFormDigits` | `validation` |
  | `formMultilineText` | `createFormMultilineText` | `validation` |
  | `formText` | `createFormText` | `validation` |
  | `safeCheck` | `createVouchedCheck` | `validation` |

- **Every function the `testing`, `relax` and `tooling` barrels publish is named for what it does, as the runtime barrels' are.** The `*Step`
  builders become `create*Step`, and a step's `label` is unchanged, so gate output, `verify --list` and `--only <step>` do not move. A thrown
  message names the new function, as `matchesAllowExpression:` and `deriveTotpCodes:` do. `tooling/gate`'s own `contrastRatio` and
  `relativeLuminance` are removed, and it does not re-export their replacements: import `computeContrastRatio` and `computeRelativeLuminance`
  from `ui/contracts/theme`, which compute the same WCAG figures, 0.03928 threshold included. A predicate keeps a name that ends in a made thing's suffix, so `isCheckStep`, `isRoleStep` and
  `isValidRuleId` are unchanged; `confirm`, `subsetFont` and `promoteUnreleased` keep theirs too. `./testing/bun` and `./testing/node` mirror
  their runners and keep every name. A function first added in this release is listed under Added by its new name only. Migration step 21.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `tagOf` | `findTag` | `testing`, `testing/markup` |
  | `tagsOf` | `findTags` | `testing`, `testing/markup` |
  | `elementOf` | `findElement` | `testing`, `testing/markup` |
  | `elementsOf` | `findElements` | `testing`, `testing/markup` |
  | `attrOf` | `readAttribute` | `testing`, `testing/markup` |
  | `attrValuesOf` | `readAttributeValues` | `testing`, `testing/markup` |
  | `attrsOf` | `readAttributes` | `testing`, `testing/markup` |
  | `classesOf` | `readClasses` | `testing`, `testing/markup` |
  | `innerOf` | `readInnerMarkup` | `testing`, `testing/markup` |
  | `variantClasses` | `diffClasses` | `testing`, `testing/markup` |
  | `fakeAssetsFetcher` | `createFakeAssetsFetcher` | `testing` |
  | `fakeAuthD1` | `createFakeAuthD1` | `testing` |
  | `fakeCacheStorage` | `createFakeCacheStorage` | `testing` |
  | `fakeD1` | `createFakeD1` | `testing` |
  | `fakeKV` | `createFakeKV` | `testing` |
  | `fakeR2` | `createFakeR2` | `testing` |
  | `mockExecutionContext` | `createFakeExecutionContext` | `testing` |
  | `quietChannel` | `createQuietChannel` | `testing` |
  | `mintTestCsrfToken` | `issueTestCsrfToken` | `testing`, `testing/form` |
  | `totpCodes` | `deriveTotpCodes` | `testing`, `testing/totp` |
  | `scansTable` | `hasTableScan` | `testing/d1` |
  | `usesIndex` | `hasIndexLookup` | `testing/d1` |
  | `derivedConfig` | `deriveHarnessConfig` | `testing/harness` |
  | `harnessInput` | `createHarnessInput` | `testing/harness` |
  | `queueStart` | `enqueueStart` | `testing/harness` |
  | `zoneAllows` | `matchesAllowExpression` | `testing/zone` |
  | `env` | `createBuildEnvRef` | `tooling/assets` |
  | `flag` | `createBuildFlagRef` | `tooling/assets` |
  | `assetInputs` | `listAssetInputs` | `tooling/assets` |
  | `iconLinks` | `listIconLinks` | `tooling/assets` |
  | `iconTarget` | `resolveIconTarget` | `tooling/assets` |
  | `safeJoin` | `joinWithinBase` | `tooling/assets` |
  | `installedAppRoot` | `findInstalledAppRoot` | `tooling/cli` |
  | `probeOk` | `isCommandRunnable` | `tooling/cli` |
  | `suggest` | `findClosestCandidate` | `tooling/cli` |
  | `curateTree` | `copyCuratedTree` | `tooling/curate` |
  | `checkSchema` | `checkSchemaDrift` | `tooling/db` |
  | `forgeSchema` | `deriveForgeSchemaSpecifier` | `tooling/db`, `tooling/db/host` |
  | `confirmPrinter` | `resolveConfirmPrinter` | `tooling/db` |
  | `timeTravelInfo` | `captureTimeTravelBookmark` | `tooling/db` |
  | `timeTravelRestore` | `restoreTimeTravelBookmark` | `tooling/db` |
  | `modernCssRule` | `getModernCssRule` | `tooling/lint`, `tooling/lint/plugin` |
  | `ansi256To16` | `convertAnsi256To16` | `tooling/term` |
  | `hexToRgb` | `convertHexToRgb` | `tooling/term` |
  | `rgbToAnsi256` | `convertRgbToAnsi256` | `tooling/term` |
  | `definitionList` | `renderDefinitionList` | `tooling/term` |
  | `stringWidth` | `measureStringWidth` | `tooling/term` |
  | `terminalWidth` | `readTerminalWidth` | `tooling/term` |
  | `chromiumProject` | `createChromiumProject` | `tooling/playwright` |
  | `crossEngineProjects` | `createCrossEngineProjects` | `tooling/playwright` |
  | `workerdProject` | `createWorkerdProject` | `tooling/playwright` |
  | `playwrightServers` | `readPlaywrightServers` | `tooling/playwright` |
  | `runsOnlyWorkerd` | `isWorkerdOnlyRun` | `tooling/playwright` |
  | `assetManifestStep` | `createAssetManifestStep` | `tooling/gate` |
  | `assetRootStep` | `createAssetRootStep` | `tooling/gate` |
  | `browserStep` | `createBrowserStep` | `tooling/gate` |
  | `bundleShadowStep` | `createBundleShadowStep` | `tooling/gate` |
  | `bundleStep` | `createBundleStep` | `tooling/gate` |
  | `classGroupsStep` | `createClassGroupsStep` | `tooling/gate` |
  | `classOrderStep` | `createClassOrderStep` | `tooling/gate` |
  | `classTokensStep` | `createClassTokensStep` | `tooling/gate` |
  | `coLocationStep` | `createCoLocationStep` | `tooling/gate` |
  | `commentBudgetStep` | `createCommentBudgetStep` | `tooling/gate` |
  | `compatibilityStep` | `createCompatibilityStep` | `tooling/gate` |
  | `configFileStep` | `createConfigFileStep` | `tooling/gate` |
  | `consumerCssSourcesStep` | `createConsumerCssSourcesStep` | `tooling/gate` |
  | `contrastStep` | `createContrastStep` | `tooling/gate` |
  | `crossEngineStep` | `createCrossEngineStep` | `tooling/gate` |
  | `crossEngineTagsStep` | `createCrossEngineTagsStep` | `tooling/gate` |
  | `cssCoverageStep` | `createCssCoverageStep` | `tooling/gate` |
  | `cssSourcesStep` | `createCssSourcesStep` | `tooling/gate` |
  | `cssTokensStep` | `createCssTokensStep` | `tooling/gate` |
  | `declaredImportsStep` | `createDeclaredImportsStep` | `tooling/gate` |
  | `deployUnarmedStep` | `createDeployUnarmedStep` | `tooling/gate` |
  | `designScaleStep` | `createDesignScaleStep` | `tooling/gate` |
  | `devBoundaryStep` | `createDevBoundaryStep` | `tooling/gate` |
  | `devBundleStep` | `createDevBundleStep` | `tooling/gate` |
  | `exportsStep` | `createExportsStep` | `tooling/gate` |
  | `exposureStep` | `createExposureStep` | `tooling/gate` |
  | `fadedTextStep` | `createFadedTextStep` | `tooling/gate` |
  | `formatStep` | `createFormatStep` | `tooling/gate` |
  | `iccProfileStep` | removed from the barrel, as the ICC entry below records | `tooling/gate` |
  | `importBoundaryStep` | `createImportBoundaryStep` | `tooling/gate` |
  | `jsxStep` | `createJsxStep` | `tooling/gate` |
  | `lintStep` | `createLintStep` | `tooling/gate` |
  | `markdownStep` | `createMarkdownStep` | `tooling/gate` |
  | `menuNamingStep` | `createMenuNamingStep` | `tooling/gate` |
  | `modernCssStep` | `createModernCssStep` | `tooling/gate` |
  | `namespaceGraphStep` | `createNamespaceGraphStep` | `tooling/gate` |
  | `noBuildStep` | `createNoBuildStep` | `tooling/gate` |
  | `nodeExportsStep` | `createNodeExportsStep` | `tooling/gate` |
  | `packagingStep` | `createPackagingStep` | `tooling/gate` |
  | `serviceWorkerStep` | `createServiceWorkerStep` | `tooling/gate` |
  | `ssrBoundaryStep` | `createSsrBoundaryStep` | `tooling/gate` |
  | `stubGlobalsStep` | `createStubGlobalsStep` | `tooling/gate` |
  | `testStep` | `createTestStep` | `tooling/gate` |
  | `typeAwareLintStep` | `createTypeAwareLintStep` | `tooling/gate` |
  | `typecheckStep` | `createTypecheckStep` | `tooling/gate` |
  | `workerdStep` | `createWorkerdStep` | `tooling/gate` |
  | `checkStep` | `createCheckStep` | `tooling/gate` |
  | `cloudflareWorkerSteps` | `createCloudflareWorkerSteps` | `tooling/gate` |
  | `dbSteps` | `createDbSteps` | `tooling/gate` |
  | `forgeChecks` | `createLibrarySteps` | `tooling/gate` |
  | `defineSteps` | `defineStepsConfig` | `tooling/gate` |
  | `declaredSteps` | `flattenStepTiers` | `tooling/gate` |
  | `selectSteps` | `selectStepRuns` | `tooling/gate` |
  | `tier` | `createTierRef` | `tooling/gate` |
  | `resolveStep` | `resolveRoleStepDeclaration` | `tooling/gate` |
  | `checkDarkHoldsOnlySteps` | `validateDarkModeDeclarations` | `tooling/gate` |
  | `warn` | `createWarning` | `tooling/gate` |
  | `fail` | `createFailure` | `tooling/gate` |
  | `scannedNothing` | `createEmptyScanResult` | `tooling/gate` |
  | `blankComments` | `maskComments` | `tooling/gate` |
  | `blankSourceComments` | `maskSourceComments` | `tooling/gate` |
  | `appContrast` | `createAppContrastConfig` | `tooling/gate` |
  | `balancedSpan` | `findClosingBracket` | `tooling/gate` |
  | `boundaryViolation` | `explainBoundaryViolation` | `tooling/gate` |
  | `bumpSemVer` | `incrementSemVer` | `tooling/gate` |
  | `canonical` | `canonicalizeModuleSource` | `tooling/gate` |
  | `changelogSectionDigest` | `deriveChangelogSectionDigest` | `tooling/gate` |
  | `clientSubpaths` | `listClientSubpaths` | `tooling/gate` |
  | `guardedSubpaths` | `listGuardedSubpaths` | `tooling/gate` |
  | `compositeOver` | `computeCompositeColor` | `tooling/gate` |
  | `danglingVariants` | `validateDanglingVariants` | `tooling/gate` |
  | `droppedToken` | `findDroppedToken` | `tooling/gate` |
  | `fadedText` | `findFadedText` | `tooling/gate` |
  | `overloadedRoots` | `findOverloadedRoots` | `tooling/gate` |
  | `unknownTokens` | `validateUnknownTokens` | `tooling/gate` |
  | `triggerTargets` | `findTriggerTargets` | `tooling/gate` |
  | `triggeredPopupIds` | `findTriggeredPopupIds` | `tooling/gate` |
  | `declaredByName` | `isDeclaredByName` | `tooling/gate` |
  | `excludedBy` | `isExcludedBy` | `tooling/gate` |
  | `declaredStubGlobals` | `findDeclaredStubGlobals` | `tooling/gate` |
  | `devOnlySpecifiers` | `readDevOnlySpecifiers` | `tooling/gate` |
  | `fileURLToPathish` | `convertFileUrlToPath` | `tooling/gate` |
  | `fixtureName` | `deriveFixtureName` | `tooling/gate` |
  | `githubSlug` | `deriveGithubSlug` | `tooling/gate` |
  | `lineAt` | `findLineAtIndex` | `tooling/gate` |
  | `moduleImports` | `listModuleImports` | `tooling/gate` |
  | `nodeBundles` | `listNodeBundles` | `tooling/gate` |
  | `namespaceOf` | `findOwningNamespace` | `tooling/gate` |
  | `resolveSpecifier` | `parseSpecifierPath` | `tooling/gate` |
  | `oklchToPaintedHex` | `convertOklchToPaintedHex` | `tooling/gate` |
  | `reach` | `expandGroupProperties` | `tooling/gate` |
  | `signature` | `deriveUtilitySignature` | `tooling/gate` |
  | `stringLiterals` | `extractStringLiterals` | `tooling/gate` |
  | `suppressedBy` | `createSuppressionReader` | `tooling/gate` |
  | `workerMainClosure` | removed, as the entry below records | `tooling/gate` |
  | `contrastRatio` | `computeContrastRatio`, imported from `ui/contracts/theme` | `tooling/gate` |
  | `relativeLuminance` | `computeRelativeLuminance`, imported from `ui/contracts/theme` | `tooling/gate` |

- **Every function the `warden`, `warden/steps` and `warden/checks` barrels publish is named for what it does, as every other barrel's is.**
  The `*Step` builders become `create*Step` and `wardenAppSteps` becomes `createWardenAppSteps`; a step's `label` is unchanged, so gate output,
  `verify --list` and `--only <step>` do not move, and neither do the `warden` commands. `glossary` is removed: it returned what
  `parseQuickReference` returns, so call that, imported from `warden/checks`. `parseCorpusId` keeps an `Id` suffix while returning an id's
  parts, the third name exempt from the suffix rule (`docs/NAMESPACES.md` §5e). `src/factory-names.test.ts` now holds the rule over every
  barrel but `./testing/bun` and `./testing/node`. Migration step 22.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `audienceOf` | `readAudience` | `warden` |
  | `bindings` | `listNativeBindings` | `warden` |
  | `canonSources` | `listCanonSources` | `warden` |
  | `canonVersion` | removed; nothing read it | `warden` |
  | `chunkId` | `deriveChunkId` | `warden` |
  | `citationTarget` | removed; use `resolveDoc` | `warden` |
  | `declaredVersion` | `readDeclaredVersion` | `warden` |
  | `dependencyRootOf` | `resolveDependencyRoot` | `warden` |
  | `detectorClass` | `classifyRuleDetectors` | `warden` |
  | `duplicatePairs` | `findDuplicatePairs` | `warden` |
  | `executables` | `listNativeExecutables` | `warden` |
  | `fnv1a` | `hashFnv1a` | `warden` |
  | `frontmatter` | `parseFrontmatter` | `warden` |
  | `gateIndexPath` | removed; the gate index is built in memory | `warden` |
  | `headerOf` | `readHeaderBlock` | `warden` |
  | `headings` | `parseHeadings` | `warden` |
  | `headingSlug` | `deriveHeadingSlug` | `warden` |
  | `installedVersion` | `readInstalledVersion` | `warden` |
  | `layerTree` | `mergeLayeredTree` | `warden` |
  | `libraryDocsDir` | `resolveLibraryDocsDir` | `warden` |
  | `libraryPrefix` | `deriveLibraryPrefix` | `warden` |
  | `libraryRoot` | `resolveLibraryRoot` | `warden` |
  | `librarySources` | `listLibrarySources` | `warden` |
  | `localSources` | `listLocalSources` | `warden` |
  | `packageNameOf` | `readPackageName` | `warden` |
  | `parseId` | `parseCorpusId` | `warden` |
  | `placeNatives` | `installNativeBindings` | `warden` |
  | `proseOf` | `extractProse` | `warden` |
  | `relationsOf` | `extractRelations` | `warden` |
  | `repoRelative` | `deriveRepoRelativePath` | `warden` |
  | `rgArgv` | `buildRgArgv` | `warden` |
  | `ruleClauses` | `extractRuleClauses` | `warden` |
  | `ruleDocuments` | `listRuleDocuments` | `warden` |
  | `ruleStats` | `computeRuleStats` | `warden` |
  | `show` | `printExample` | `warden` |
  | `sourceId` | `deriveSourceId` | `warden` |
  | `stampSchemaVersion` | removed; the gate index is built in memory | `warden` |
  | `sweepRules` | `matchRulePatterns` | `warden` |
  | `tightenRatchet` | `computeRatchetBaseline` | `warden`, `warden/checks` |
  | `unresolved` | `listUnresolvedRelations` | `warden` |
  | `canonCitableDirs` | `listCanonCitableDirs` | `warden/steps` |
  | `changelogStep` | `createChangelogStep` | `warden/steps` |
  | `designStep` | `createDesignStep` | `warden/steps` |
  | `docFencesStep` | `createDocFencesStep` | `warden/steps` |
  | `docsStep` | `createDocsStep` | `warden/steps` |
  | `duplicatesStep` | `createDuplicatesStep` | `warden/steps` |
  | `patternStep` | `createPatternStep` | `warden/steps` |
  | `ratchetStep` | `createRatchetStep` | `warden/steps` |
  | `rulesStep` | `createRulesStep` | `warden/steps` |
  | `wardenAppSteps` | `createWardenAppSteps` | `warden/steps` |
  | `wardenStep` | `createWardenStep` | `warden/steps` |
  | `quickReference` | `parseQuickReference` | `warden/checks` |
  | `glossary` | removed; use `parseQuickReference` | `warden` |

- **`AuthRequestServicesResolver` adds `idleTimeoutMs`**, the host's resolved idle bound beside its `absoluteLifetimeMs`; a hand-built
  resolver adds it.

- **`serveObject` serves an object stored under any JavaScript MIME type as `application/octet-stream`.** The WHATWG list of sixteen
  essences (`text/javascript`, `application/x-javascript`, `text/jscript` and the rest), in any case and with any parameters, is withheld
  from the response, so under `nosniff` a `<script src>` pointing at an upload refuses to run it; a sandbox and an attachment disposition
  do not govern a script load. An app that serves its own scripts from R2 through `serveObject` serves them from its asset pipeline
  instead (`docs/STORAGE_BINDINGS.md` §3).

- **`@y-core/forge/app` no longer exports `validateBindings`, `validateEnv` or `ConfigKey`.** `@y-core/forge/context`, their canonical
  home, is now the only barrel that exports them (`docs/ROUTING_AND_MIDDLEWARE.md` §4). Migration step 25.

- **Every name spelled the British way is renamed to its US spelling** (`PLAIN_LANGUAGE.md` §11a): `enrol` becomes `enroll`, `enrolment`
  becomes `enrollment`, `-ise` becomes `-ize` and `licence` becomes `license`. The rename reaches exports,
  members, route keys, URL paths, guard names, reason values, markup hooks and the lint rule. A thrown message names the new spelling.
  Database tables, columns and cookie names keep theirs, since none carries a British spelling. Migration step 26.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `requireEnrolment` | `requireEnrollment` | `auth/web` |
  | `requirePendingEnrolment` | `requirePendingEnrollment` | `auth/web` |
  | `AuthEnrolmentGuardOptions` | `AuthEnrollmentGuardOptions` | `auth/web` |
  | `AuthEnrolmentGuardOptions.enrolmentPaths` | `AuthEnrollmentGuardOptions.enrollmentPaths` | `auth/web` |
  | `AuthEnrolmentPaths` | `AuthEnrollmentPaths` | `auth/web` |
  | `AuthGuardChainOptions.enrolment` (`createAuthGuards`' option) | `AuthGuardChainOptions.enrollment` | `auth/web` |
  | `AuthRequestServices.enrolments` | `AuthRequestServices.enrollments` | `auth/web` |
  | `createPasskeyEnrolActions` | `createPasskeyEnrollActions` | `auth/web` |
  | `createPasskeyAccountEnrolActions` | `createPasskeyAccountEnrollActions` | `auth/web` |
  | `createTotpEnrolActions` | `createTotpEnrollActions` | `auth/web` |
  | `totpEnrol` (`createTotpEnrolActions`' and `createTotpManageActions`' handler) | `totpEnroll` | `auth/web` |
  | `loadPasskeyEnrol` | `loadPasskeyEnroll` | `auth/web` |
  | `loadAccountPasskeyEnrol` | `loadAccountPasskeyEnroll` | `auth/web` |
  | `loadTotpEnrol` | `loadTotpEnroll` | `auth/web` |
  | `loadEnrolTotp` | `loadEnrollTotp` | `auth/web` |
  | `PasskeyEnrolView` | `PasskeyEnrollView` | `auth/web` |
  | `PasskeyEnrolViewProps` | `PasskeyEnrollViewProps` | `auth/web` |
  | `TotpEnrolView` | `TotpEnrollView` | `auth/web` |
  | `TotpEnrolViewProps` | `TotpEnrollViewProps` | `auth/web` |
  | `TotpEnrolState` | `TotpEnrollState` | `auth/web` |
  | `enrolPath` (`PasskeyListViewProps`, `TotpEnrolViewProps`) | `enrollPath` | `auth/web` |
  | `enrolPasskey`, `enrolTotp`, `accountPasskeyEnrol` (`AuthViewProps`, view and title keys) | `enrollPasskey`, `enrollTotp`, `accountPasskeyEnroll` | `auth/web` |
  | `defineAuthRoutes`' `enrol` group and its `enrol.totpEnrol` | `enroll` and `enroll.totpEnroll` | `auth/web` |
  | `defineAccountRoutes`' `passkeyEnrol` and `totpEnrol` | `passkeyEnroll` and `totpEnroll` | `auth/web` |
  | guard names `require-enrolment`, `require-pending-enrolment` (`AUTH_VIEW_GUARDS`) | `require-enrollment`, `require-pending-enrollment` | `auth/web` |
  | `data-ref` hooks `passkey-enrol`, `passkey-backup-enrol`, `passkey-enrol-empty` | `passkey-enroll`, `passkey-backup-enroll`, `passkey-enroll-empty` | `auth/web` |
  | `TotpAppEnrolment` | `TotpAppEnrollment` | `auth` |
  | `FactorStore.enrol` | `FactorStore.enroll` | `auth` |
  | `listEnrolments` (every factor service) | `listEnrollments` | `auth` |
  | `beginEnrolment`, `completeEnrolment` (`EnrollableFactorService`) | `beginEnrollment`, `completeEnrollment` | `auth` |
  | `AuthFactorService`'s `enrolment` discriminant | `enrollment` | `auth` |
  | reason `"unrecognised"` | `"unrecognized"` | `auth` |
  | resolution `"enrolment-required"` | `"enrollment-required"` | `auth` |
  | store operation `"factors.enrol"` | `"factors.enroll"` | `auth` |
  | `licences` (`createCommentBudgetStep`'s option) | `licenses` | `tooling/gate` |
  | lint rule `forge/sql-delete-authorised` | `forge/sql-delete-authorized` | `tooling/lint` |
  | directive `// row-removal-authorised-by:` | `// row-removal-authorized-by:` | `tooling/lint` |

  The URL paths `defineAuthRoutes` maps move with them, so a link, bookmark or redirect to an old path answers 404:

  | Old path | New path |
  | --- | --- |
  | `/auth/enrol/passkey` | `/auth/enroll/passkey` |
  | `/auth/enrol/totp` (`GET` and `POST`) | `/auth/enroll/totp` |
  | `/auth/enrol/passkey/register/begin` | `/auth/enroll/passkey/register/begin` |
  | `/auth/enrol/passkey/register/finish` | `/auth/enroll/passkey/register/finish` |

- **A pending authenticator-app secret belongs to the session that began it.** `EnrollableFactorService.beginEnrollment` takes the acting
  session's `AuthFactorCaller` as a third argument, as `completeEnrollment` does, and so does `TotpAppFactorService.peekEnrollment`.
  `createTotpAppFactor` binds the pending enrollment to `caller.keep` in its `challenges` store. Only that session is shown the secret again
  or may confirm it, and a begin from any other session starts a new secret in its place. A `null` `keep` is refused as `unavailable`.
  `GET /account/totp` sends a session whose step-up is outside the fresh window to verify while an enrollment is pending
  (`docs/AUTH_FLOWS.md` §4). Migration step 27.
- **The account passkey enrollment page and its ceremony refuse a session with no step-up inside the fresh window, also where
  `require-fresh-step-up` is not mounted.** `GET /account/passkeys/new` sends such a session to verify with `303`, where it answered `302`, and
  where no window was set it now refuses instead of serving the page. `createPasskeyAccountEnrollActions`' `begin` and `finish` answer `403`
  `{ "error": "This change needs a fresh verification." }` before any factor method runs. `createPasskeyEnrollActions`, the enrollment a
  sign-in owes, is unchanged. A `groups` table that drops `require-fresh-step-up` from `account` has account passkey enrollment refused
  (`docs/AUTH_FLOWS.md` §3a). Migration step 28.
- **`AuthEmailChangeFlow.confirm` reports a store outage as `"unavailable"`, never as an `AuthStoreError`**, as `request` and `inspect`
  already do; its error type drops `AuthStoreError`. A failed account read at either stage, and a failed `changeEmail` other than the address
  conflict, answer `"unavailable"`; the conflict still answers `"unrecognized"`. Migration step 29, for code that calls `confirm` itself.
- **`AuthDecoyStores` is no longer exported from `@y-core/forge/auth`, and `AuthSigninOptions` drops `nonces`**, which only the decoy took
  and nothing read. Passing `nonces` to `createSigninFlow` no longer compiles. Migration step 30.
- **A `ring` or `kv` resolver written over the request context no longer throws a message naming the 0.8.0 rewrite.** The guard that answered
  `(c) => c.env.X` with "this resolver is handed `env`, not the request context" is removed, as migration-only code. Such a resolver,
  which `bun check` already refuses, now fails on its first request with the runtime's own `TypeError`, still before anything is signed,
  stamped or served. Migration step 31.
- **The passkey list's "requires a passkey" reason has an id per row**, `passkey-mandatory-{id}`, where every row shared `passkey-mandatory`,
  so a list of several repeated an id. Each remove control's `aria-describedby` names its own row's reason. Migration step 32.
- **`createCommentBudgetStep` refuses a TSDoc block that is not on an exported symbol**, in source and in tests alike. A top-level block
  must sit on an exported declaration. A member's block needs a holder that is exported or that an exported signature reaches through a
  parameter, return or annotation, never through a function body alone, and a block on a local
  declaration is refused. A `.d.ts`, a `declare global` and a `declare module` are exempt. Delete such a block, or keep a why the budget
  permits as a one-line `//`. `forge cf gen env` now heads the schema module with a `// GENERATED` line, so rerun it once to clear the
  drift.
- **`forge db` refuses a `--db` that names a different `d1_databases` entry from `--target place:<database>`.** `--target remote:A --db B`
  acted on `B`, with no prompt under `--yes`; it now refuses before anything is read, and neither name wins. Naming one entry by its binding in
  one flag and by its `database_name` in the other is still accepted (`DATABASE_MANAGEMENT.md` §2). Migration step 33.
- **`forge db seed apply`, `seed status`, `seed reset`, `standby reset` and `lint --seeds` take only a declared seeds directory as `--dir`.**
  `--dir` is matched to the `config/db.config.ts` `seeds` entry it resolves to, so `./seeds` and `seeds/` reach the history `seeds` wrote: they
  no longer re-run every seed, and `seed reset --dir seeds/` no longer deletes nothing and reports success. A directory no entry names is
  refused, where it used to be read in place of the declared ones (`DATABASE_MANAGEMENT.md` §7). Migration step 34.
- **`validate-ssr-boundary` and `checkSsrBoundary` follow every chain of value imports to the browser runtime.** A server file importing a
  module that loads a client directory, such as `ui/core/client.ts`, now fails the step, reported with the chain it reaches the runtime
  through, where only a direct import of a client directory did. A `client.ts` entry point may still load the runtime itself.
  `SsrBoundaryCheckConfig.sources` takes `!` exclusions, and forge's own row scans all of `src` but `src/tooling`, where it scanned four
  namespaces. Migration step 35.
- **`createCsrfMintStage` throws on a mutation where no CSRF verify runs after it.** On a router built with `createRouter`, or in a forge
  route's own `middleware`, the stage armed a check nothing ran, so a mutation reached its route unverified; it now throws on every request
  it would arm, so a bare router's `fetch` rejects and the app answers `500`, and the handler never runs. A bare router that checks the token
  itself passes the new `verifiedInRoute: true` (`CsrfMintStageOptions`), which a forge app refuses. `GET`, `HEAD` and a CORS preflight are
  unchanged. Migration step 36.
- **`createFakeKV` and `createFakeR2` refuse what KV and R2 refuse.** A KV key over 512 UTF-8 bytes, an empty key, `.` or `..`, metadata over
  1,024 serialized bytes, and an absolute `expiration` less than 60 seconds ahead of the injected clock now throw. A `list` returns at most
  1,000 keys or objects by default and throws on a `limit` outside 1 to 1,000. At v0.8.4 both fakes accepted all of these, and a `list` with no
  `limit` returned every key (`git show v0.8.4:src/testing/fakes.ts`, lines 88 and 351), so a test that passed against the fake could fail on the
  platform ([`TEST_RUNNERS.md`](docs/TEST_RUNNERS.md) §7b). Migration step 37.
- **`ui/client/htmx` sets up only the eager scopes a swap brings in; a lazy one waits for its first interaction, as on page load.** At v0.8.4
  the swap listener ran `setup` for every scope in the swapped content, lazy ones included (`git show v0.8.4:src/ui/client/htmx.ts`, lines 25–26),
  so a scope that was never marked `eager` but needed its `setup` without an interaction worked only when htmx delivered it
  ([`UI_CLIENT_RUNTIME.md`](docs/UI_CLIENT_RUNTIME.md) §3c). Migration step 38.
- **`bindAttrAttr` and `bindAttr` refuse `hx-boost`, in every spelling.** htmx merges an `hx-boost` value into the request it sends, as it does
  `hx-config`, so a bound `confirm:` there ran as script. At v0.8.4 both accepted it (`git show v0.8.4:src/ui/contracts/bind-contract.ts`,
  line 38). Migration step 39.
- **`Navbar` refuses, as it renders, an entry labeled as its own `toggleLabel`; `createPrimaryNav` no longer checks entry labels.** At
  v0.8.4 `createPrimaryNav` refused an entry named "Menu", the English default, whatever label the bar's toggle carried
  (`git show v0.8.4:src/ui/chrome/primary-nav.ts`, lines 62–70 and 162). An entry "Menu" under `toggleLabel="Navigation"` now renders, and an
  entry "Menú" under `toggleLabel="Menú"` now throws at render, where it used to compose and render. Migration step 47.
- **A PDF `Link` whose `to.page` names no laid-out page refuses the render with kind `"link"`.** The index is 0-based and must be an integer
  from 0 to the last page. At v0.8.4 an index past the last page, a negative one or a fraction rendered `ok`, with a `/Dest` pointing at no
  object or at a font (`git show v0.8.4:src/render/pdf/prepare.ts`, line 57, which skipped every page target). Migration step 40.
- **`PdfRenderError.kind` no longer lists `"compress"`**, which no render produced. It was in the union at v0.8.4
  (`git show v0.8.4:src/render/pdf/types.ts`, line 107), so a `case` arm naming it no longer compiles. Migration step 46.
- **A standby's dumps are kept under `standby:<name>`, not under the live database's id.** The standby's generated config carries the app's
  binding and id, so at v0.8.4 both databases' dumps shared one key (`git show v0.8.4:src/tooling/db/backup/dumps.ts`, line 25), and
  `forge db reset --target local` took a standby dump as proof that the live rows were recoverable. On `--target standby`, `backup`,
  `backup list`, `reset`, `migrate --rehearse` and a restore's report now use the standby's own key, and a dump of one database is refused for
  the other ([`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §1, §5). Migration step 41.
- **`validate-consumer-css-sources` fails an assets config that declares no `css` entry while the app renders forge markup.** It skipped every
  required namespace when there was no stylesheet to check, so an app with `export default {}` shipped forge's markup unstyled under a green gate.
  The failure names the assets config and the `@import` line its new entry needs. Migration step 42.
- **Gate checks fail shapes they used to pass.** Each was a blind spot, not a ruling:
  - `validate-markdown` fails a code fence that is never closed, which silenced every rule for the rest of the file. It also fails CRLF line
    endings, and reads a CRLF file's headings, which it used to miss. `bun run fix` rewrites the file as LF.
  - `validate-config-files` fails a consumer `.oxlintrc.json` whose `overrides` entry names a rule the base sets. oxlint applies those entries
    after the base's, so such an entry switched the base rule off. It also reads a single-quoted, side-effect or dynamic import in
    `playwright.config.ts`.
  - `validate-comment-budget` exempts a `/* <marker>: <rule> — <reason> */` directive only on one line, and a `global` directive only as a block
    listing names, so prose that opens with the word `global` now counts.
  - `validate-packaging` follows a side-effect `import "./x.fixture"`.
  - `validate-dev-boundary` holds a dev twin's `export { name }` list to the `typeof` rule.
  - `validate-css-sources` ignores an `@source` that a comment holds.
  - `validate-cross-engine-tags` judges a block written `test.fixme(…)`, `test.only(…)` or `test.describe.skip(…)`. It fails each untagged block
    under a top-level hook that reads what the engine computes.
  - The markup scan reads `items-*`, `justify-*`, `font-*`, sizing, position and overflow utilities, a fraction (`w-1/2`), an opacity
    (`bg-black/50`) and a decimal step (`py-0.5`) as classes.
  - The export parsers read `abstract class`, `function*`, `let`, `var`, `enum`, `declare` and generic arrows.

  Migration step 43.
- **`forge/exact-markup-assertion` reports more substring assertions on markup, and the `sql` lint rules follow an aliased import.** The markup
  rule now also reports `toInclude`, `toStartWith` and `toEndWith`, an `expect.stringContaining` or `expect.stringMatching` inside an
  equality, and an `.indexOf` compared against `-1` or asserted `.not.toBe(-1)`. A prefix or suffix check is a partial assertion
  `TESTING.md` §3b bars. `forge/sql-delete-authorized`, `forge/sql-explicit-transaction` and `forge/sql-tag-called-directly`
  now also follow `import { sql as q }` and `db.sql` through a namespace import ([`TEST_RUNNERS.md`](docs/TEST_RUNNERS.md) §3e).
  `forge/sql-explicit-transaction` reads every statement of a fragment, since D1 runs each one, so `UPDATE …; COMMIT` is reported where only a
  leading `BEGIN` was. A `;` inside a string and a trigger's `BEGIN … END` body are not split. Migration step 44.
- **`validate-stray-secret-files` fails when git cannot list the work tree, where it passed.** `git ls-files` failing inside a work tree, as
  with a corrupt index, read as "outside a work tree", so the check found nothing tracked under `.forge/secrets`. Such a failure is now a
  finding that names git's reason. `forge cf secret status` reports the same as a `git-failed` row, a new `SecretStatusState`, and
  `forge cf secret set` and `forge cf dev` refuse to write a value while git cannot answer.
- **A boolean flag's inline value is read strictly.** `--flag=no` and `--flag=off` now read as `false`, and `yes`, `on`, `true` and `1` as
  `true`, in any letter case. Any other value fails with `invalid-args`. At v0.8.4 every inline value but `false` and `0` read as `true`
  (`src/tooling/cli/README.md` line 120), so `--yes=no` skipped `confirm()`. Migration step 51.
- **A site config's `origin` must be a bare origin.** `SiteConfigSchema` and `defineSiteConfig` refuse an `origin` with a path, query or
  fragment, an uppercase host or a default port, so `https://example.com/blog` no longer parses. At v0.8.4 it was any URL without a trailing
  slash (`git show v0.8.4:src/site/types.ts:57-61`), and the path rode into every sitemap `loc` and the `Sitemap:` line. Migration step 45.
- **A method rewrite after the CSRF mint stage answers `500`.** The mint stage records `context.method`, and every CSRF verify stage throws when
  `context.method` has since changed whether the request owes a token: a `GET` rewritten to `POST`, or a `POST` rewritten to `GET`. At v0.8.4 the
  mint stage decided on the method it saw and armed nothing for a `GET` (`git show v0.8.4:src/form/csrf.ts:223`), so a later rewrite to `POST`
  reached the `POST` handler with no token checked ([`ROUTING_AND_MIDDLEWARE.md`](docs/ROUTING_AND_MIDDLEWARE.md) §3f). Migration step 48.
- **`applyMiddlewareChain` with no `csrf` option refuses every mutation.** The router's final stage answers a request other than `GET`, `HEAD`
  or a CORS preflight that no mint stage recorded with `403`, through the `onRefuse` hooks, as the new `Refusal`
  `{ guard: "csrf", status: 403, reason: "no-policy" }`. `csrf: false` opts out, and a policy still leaves its excluded paths unchecked. At v0.8.4
  an omitted policy minted and verified nothing, so every mutation went through unchecked
  (`git show v0.8.4:src/app/middleware-chain.ts:322`, `git show v0.8.4:src/app/types.ts:360`). A forge app wired with `app.use` and no chain
  is unchanged ([`ROUTING_AND_MIDDLEWARE.md`](docs/ROUTING_AND_MIDDLEWARE.md) §3f). Migration step 50.
- **`createAuthGuards` requires `rateLimit`, and throws without one.** `false` on a group is the explicit opt-out. At v0.8.4 the option was
  optional and an omitted one mounted sign-in, sign-up, verification and the passkey ceremonies with no limit
  (`git show v0.8.4:src/auth/web/types.ts`, line 146), so a mount that passes none no longer type-checks or starts
  ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §1). Migration step 52.
- **`purgeAuthEphemera` reports `deleted` as one `{ table, rows }` entry per table, under the names of what each counts.** `signIns` is now
  `sessions` and `accessGrants` is `accessTokens`, in `deleted` and `blocked` alike. The names stood in for what they counted so the default log
  redaction, which masks a key holding `session` or `token`, would keep the counts; as values, no name needs to dodge it. At v0.8.4 `deleted` was
  an object keyed by table with `signIns` among its keys (`git show v0.8.4:src/auth/stores/types.ts`, lines 30-33). Migration step 55.
- **`verifyCsrfToken` refuses a subject-bound token when no `subject` is passed.** A token minted with a `subject` verifies only against that
  subject, and a call that omits one answers `subject-mismatch`. At v0.8.4 an omitted subject skipped the comparison, so a route verifying by
  hand accepted a token minted for any other session (`git show v0.8.4:src/form/csrf.ts`, line 76). The chain's `csrf` policy always passed the
  subject and is unchanged. Migration step 53.
- **`createAnonymousSession`'s default `maxAge` is 180 days, down from 365**, and `ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT` holds it. A cookie
  written without a `maxAge` now expires 180 days after its last write. At v0.8.4 the default was 365 days
  (`git show v0.8.4:src/session/anonymous.ts`, line 13), a key root's whole default `maxAgeMs`, so a root whose `ttl` guard listed it could not
  rotate without `--force` ([`CRYPTOGRAPHY.md`](docs/CRYPTOGRAPHY.md) §7c).
- **The testing doubles refuse what the platform refuses.** `createFakeD1` and `openBunD1` throw D1's `D1_TYPE_ERROR` at `bind` on `undefined`,
  a plain object or any other value a real D1 refuses. `createFakeR2`'s `list` returns `httpMetadata` and `customMetadata` only where `include`
  names them, and a `get` whose range lies wholly outside the object rejects with R2's own error, which `createR2Backend` turns into
  `UnsatisfiableRangeError`, rather than with that error itself. At v0.8.4 each was lenient (`git show v0.8.4:src/testing/fakes.ts`, lines 402,
  356 and 246; `git show v0.8.4:src/testing/d1/bun.ts`, line 48). Migration step 54.
- **`createHxAttrs` drops a `confirm` that begins `js:` or `javascript:` and any `trigger` that contains `[`**, since htmx evaluates both as
  script. The scheme is matched in any casing after trimming, and a bracketed `from:` selector in a trigger goes with a filter. **The JSX
  renderer drops such an `hx-confirm` too**, in either prefix and with any modifier suffix, under any `metaCharacter`, **and an `hx-boost`
  or `hx-config` whose value carries such a string** wherever htmx's config parser reads one, such as `confirm:"js:…"` or `action:"js:…"`.
  At v0.8.4 each was emitted as given (`git show v0.8.4:src/render/htmx/htmx-attrs.ts`, lines 24 and 29), and so were the pattern helpers'
  `trigger` overrides, which pass through it. Migration: write a trigger filter you author as a literal `hx-trigger` attribute, and a
  scripted confirmation inside `markSafeHtml` markup ([`HTMX.md`](docs/HTMX.md) §7b).
- **`PdfRenderError.kind` gains `"overflow"`, and `"metadata"` now has a producer.** An element that cannot break and that no page could hold
  — a `Panel`, or an `Image`, `Path` or `Spacer` taller than a page — refuses the render with kind `"overflow"`. At v0.8.4 it printed past the
  bottom margin after a blank page and the render answered `ok`. An `info.created` or `info.modified` that holds no time refuses it with kind
  `"metadata"`, where `render` rejected with a `RangeError` (`git show v0.8.4:src/render/pdf/xmp.ts`, line 12). A `switch` over the kind that
  was exhaustive at v0.8.4 no longer compiles. Migration step 59.
- **`PdfElement` is opaque.** A component's result exposes no `measure`, `fragments`, `startsSection`, `audit` or `children`, so it is passed
  on and never read. At v0.8.4 it was an interface carrying all five (`git show v0.8.4:src/render/pdf/types.ts`, line 698). **Removed:**
  the `PdfElementAudit` export. **Added:** the `Ink` type export, which `Panel`, `Path`, `PdfPalette` and `PdfArtworkPath` already took.
  Migration step 60.
- **`createPdfImage` refuses an image it could not embed whole.** A JPEG frame of zero width or height, a PNG depth its color type does not
  allow, a `PLTE` that is not 1 to 256 whole RGB entries, a row naming a filter type past 4, and IDAT data shorter or, when passed through,
  longer than the header declares are each refused with kind `"image"`. Every PNG's rows are now inflated once to be checked. At v0.8.4 each
  was accepted and drew `NaN` operators or garbage (`git show v0.8.4:src/render/pdf/image.ts`, lines 66, 143, 160, 181 and 199).
- **`readPdfFontPack` refuses a glyph id that is not an integer from 0 to 65535**, the range a two-byte `Identity-H` code addresses, with kind
  `"font-pack"`. At v0.8.4 any finite number was accepted (`git show v0.8.4:src/render/pdf/fonts/pack.ts`, line 36).
- **`readPdfAttachments` refuses a file that lists more `/EmbeddedFiles` entries than the new `maxAttachments` limit, 1,000 by default**,
  counting an entry that names a file another entry names. At v0.8.4 the entries were unbounded
  (`git show v0.8.4:src/render/pdf/attachments/read.ts`, line 142), so a 3.6 MB file listing one specification 450,000 times exhausted a
  128 MB isolate. Migration: pass `maxAttachments` in `limits` to read a file that lists more.
- **A PDF render whose page margins together pass the page's width or height is refused with kind `"overflow"`.** At v0.8.4 it answered
  `ok`, its content laid out at a negative width (`git show v0.8.4:src/render/pdf/prepare.ts`, line 135). Inside a page, a `Box` padded past
  half its width and a `Row` track squeezed below 0 now resolve to a width of 0, so a `breakWord` text in either ends.
- **`PdfRenderError.kind` gains `"geometry"`.** A width, offset or size that is not a finite number, from a margin or any prop, refuses the
  render with kind `"geometry"`, naming the field, before anything is written, so `render` never rejects on one. At v0.8.4 such a number was
  written into the content stream as `NaN` and the render answered `ok` (`git show v0.8.4:src/render/pdf/text.ts`, line 147), and the union
  ended at `"artwork"` (`git show v0.8.4:src/render/pdf/types.ts`, line 117). Migration: add a case arm for `"geometry"` to any exhaustive
  `switch` on the kind, and pass finite numbers to the field it names.
- **`<textarea>`'s JSX attributes no longer type `value`**, which HTML's `textarea` has no attribute for, so the renderer emitted one the
  browser ignores. At v0.8.4 `TextareaAttributes` typed it (`git show v0.8.4:src/render/jsx/types.ts`, line 205). `ui/core`'s `Textarea` keeps
  its own `value` prop. Migration: put the text in the element's children.
- **A D1 bookmark is D1's own four hex groups everywhere forge reads one.** `forge db bookmark restore --bookmark` refuses any other value, a
  bookmark D1 answers outside that form is refused, and `listD1Backups` no longer lists a dump whose name carries one; a dump of local D1, named
  with its `local-<epoch ms>` marker, is listed as before. At v0.8.4 a bookmark was any 1 to 128 letters, digits, underscores and hyphens
  (`git show v0.8.4:src/storage/backup/bookmark.ts`, line 2). Migration step 56.
- **`@y-core/forge/tooling/cf` publishes only its commands and the helpers another namespace or a README uses.** These v0.8.4 exports are
  gone from the barrel (`git show v0.8.4:src/tooling/cf/mod.ts`): `ACTION_LABELS`, `ARMED_BANNER`, `RESOURCE_TYPES`, `UNVERIFIED_DETAIL`,
  `buildHandlers`, `createBuildCommand`, `createBuildCommandsHandler`, `createBuildVarsHandler`, `createDeclarativeHandler`,
  `createDeployCommand`, `createPreviewCommand`, `createSecretsHandler`, `createSyncLifecycleCommand`, `createUploadCommand`,
  `createVarsHandler`, `defaultHandlers`, `describeCfFailure`, `diffConfig`, `dnsName`, `failsRun`, `failureRows`, `findHandler`,
  `judgeDeployCommand`, `loadOptions`, `markArmedOutput`, `parseResources`, `pendingRows`, `planZoneRules`, `prefixedName`,
  `printResults`, `randomSecret`, `rateLimitsHandler`, `readPackageScripts`, `refusePagesConfig`, `renderSections`, `sanitizeName`,
  `styleAction`, `summariseCommit`, `syncBindings` and `writeWranglerConfig`. The reconciliation engine is `@internal`, reached through
  `createCfCommands` and the `create*Command` the README lists (`src/tooling/cf/README.md` "Driving it without the CLI"). Migration step 57.
- **`SyncConfig` is renamed `SyncOptions`** in `@y-core/forge/tooling/cf`, since its fields are behavior knobs, not config
  (`git show v0.8.4:src/tooling/cf/types.ts`, line 122). Migration step 58.

- **`forge cf sync`, `forge cf sync lifecycle`, `forge cf gen env` and `forge cf sync zone` find the wrangler config as wrangler does**:
  `wrangler.json`, else `wrangler.jsonc`, refusing a `wrangler.toml`, the lookup the deploy verbs already used. At v0.8.4 the first three defaulted to
  `wrangler.jsonc` (`git show v0.8.4:src/tooling/cf/account/commands.ts`, line 34; `lifecycle/commands.ts`, line 66; `gen/cf-env-command.ts`,
  line 24), so where both files exist they now read `wrangler.json`. `--config`, or `--wrangler` on `gen env` and `sync zone`, still names a
  file (`src/tooling/cf/README.md` "Getting started"). Migration step 61.
- **Every gate check's options type takes the `Options` suffix**, since its fields are behavior knobs a builder is handed, not a validated data
  shape (`NAMESPACE_DESIGN.md` §4b). Each `*CheckConfig` the `tooling/gate` and `tooling/gate/types` barrels publish is now `*CheckOptions`, and
  `GateCommandConfig` is `GateCommandOptions`; `StepsConfig` is unchanged. All shipped at v0.8.4 under the old names
  (`git show v0.8.4:src/tooling/gate/mod.ts`). Migration step 62.
- **`workerMainClosure` is removed from `@y-core/forge/tooling/gate`.** Nothing called it, and no README taught it. It shipped at v0.8.4
  under that name (`git show v0.8.4:src/tooling/gate/mod.ts`, line 263). Migration step 63.
- **The shipped `oxlint.base.json` turns on `forge/catalog-wrong-raw-input` and `forge/interaction-filter-group-required`** for every file but
  a spec, as the two Floor rules that cite them promise. The v0.8.4 base left both off (`git show v0.8.4:src/tooling/config/oxlint.base.json`), so an
  app's raw `<input>`, `<button>` or loose `Filter.Item` is now a finding, and an app's own entry naming either is refused by
  `validate-config-files` as a change to a base rule. Migration step 64.
- **`validate-comment-budget` refuses a `//` run directly above an unexported function**, as it already refused TSDoc there, and a field gloss
  that adds only a restatement of the field's type or an expansion of its name (`/** The query-string parameter. */ param: string`). The step
  shipped at v0.8.4 as `commentBudgetStep` (`git show v0.8.4:src/tooling/gate/mod.ts`). A tree that holds many such comments adopts the rule
  through the new `baseline` option, which the step's fixer writes and only ever lowers. Migration step 65.
- **`validate-comment-budget` refuses a test-intent comment in a test** (`*.test.ts(x)`, `*.browser.ts`, `*.workerd.ts`, `*.accept.ts`): a `//`
  run directly above an `it` or `test` case, a note trailing an `expect` line, and a note inside a case that names the test's own claim
  (`this test`, `proves`, `pins`, `asserts`) ([`CODE_RULES.md`](warden/canon/shared/CODE_RULES.md) §5d). v0.8.4 judged a test's comments as
  any other source's (`git show v0.8.4:src/tooling/gate/checks/comment-budget-parse.ts`, line 297). The baseline does not hold these.
  Migration step 172.
- **`forge assets sprites --minify` is refused, and `build css`, `build js` and `sprites` refuse to run over a hashed build.** Each would
  delete the hashed files that the generated module and `_headers` name, and only `forge assets build --minify` writes those again. At v0.8.4
  `sprites --minify` hashed the sheet and left the module naming the old one (`git show v0.8.4:src/tooling/assets/commands.ts`, line 143).
  Migration step 66.
- **The admin user-edit form submits one change and the value it replaces, and a stale one is refused with 409.** Each control on
  `AdminUserEditView` posts `role` with `expectedRole`, or `status` with `expectedStatus`, and `createAuthAdminUserSchema` takes exactly one of
  the two pairs. `createAdminUserActions().update` writes only that field, and answers `409` with the account re-rendered and the new
  `AdminUserOutcome` `"stale"` when the account no longer holds the expected value. At v0.8.4 each form posted both `role` and `status`, frozen at
  render time, and the action wrote whichever differed from the row, so a stale page reactivated an account another admin had deactivated, or
  re-granted a role another admin had revoked (`git show v0.8.4:src/auth/web/views/admin-user-edit.tsx`, lines 121-122 and 139-140;
  `git show v0.8.4:src/auth/web/schemas.ts`, line 80). A body carrying both fields is now refused with `422`, and a role change and a status
  change are never written by one request. Migration step 67.
- **`registerAuth`'s sign-in, sign-up, verify, resend and unlock POSTs throw, naming the route, on a request no `createAuthGuards` group
  admitted.** Each group `createAuthGuards` builds now ends its `guards` with a marker, so a guard-less group carries one middleware where it
  carried none. These POSTs carry no identity, so the group's origin check and rate limit are their only defence. At v0.8.4 `registerAuth` mapped
  them whether or not any guard ran (`git show v0.8.4:src/auth/web/register.ts`, lines 68-73). The new `AuthWebOptions.guards: false` mounts
  them without the check, for an app that guards them itself ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §4). Migration step 74.
- **`createReleaseCommand`'s injected dependencies no longer take `isWorkingTreeClean`.** The clean-tree check reads the one listing
  `worktreeChanges` answers, which the gate record is judged by, so `status.showUntrackedFiles=no` no longer hides an untracked file from it. The
  member shipped at v0.8.4 (`git show v0.8.4:src/tooling/release/types.ts`, line 80). Migration step 68.
- **`Toolbar` throws on a `dispatch: "command"` action when no `commandTarget` is set.** At v0.8.4 it rendered the action as a button that sent
  nothing (`git show v0.8.4:src/ui/chrome/toolbar.tsx`, line 52). Migration step 69.
- **`Progress` requires a name: `label`, `aria-label` or `aria-labelledby`.** A `progressbar` takes no name from its contents, so a nameless one
  is now a compile error, as `Popover.Content` and `Toolbar` already are. At v0.8.4 `label` was optional and no name was required
  (`git show v0.8.4:src/ui/core/progress.tsx`, line 9). Migration step 70.
- **A named `Navbar` or `Toolbar` without an `id` mints its menu, group and flyout ids from its placement keyed by its accessible name**, so two
  bars of one placement no longer emit the same ids and cross-wire their triggers. A `Navbar` is keyed by `aria-labelledby` or `aria-label`, a
  `Toolbar` by `config.label`; an unnamed `Navbar` and any bar given an `id` keep the ids they had. At v0.8.4 both used the bare placement
  (`git show v0.8.4:src/ui/chrome/navbar.tsx`, line 151; `git show v0.8.4:src/ui/chrome/toolbar.tsx`, line 145), so a selector written
  against a generated id such as `#toolbar-flyout-left-0` stops matching. Migration step 71.
- **Gate rows that passed a respelled violation at v0.8.4 now refuse it.** Each change below fails input the v0.8.4 row passed:
  - **`validate-comment-budget`** joins a comment run across blank lines and through stacked `/* */` lines, and reports it as `<n> comment
    lines in one run`. Only `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` and `@ts-check` are read as directives, so any other `// @ts-…`
    comment is judged as prose. It also fails a `TODO` in a directive's reason, and no longer lets a comma excuse a gloss that spells the field
    name back (`git show v0.8.4:src/tooling/gate/checks/comment-budget-parse.ts`, lines 16, 192, 267 and 305).
  - **`validate-ssr-boundary`** fails an empty `clientDirs` and an entry that names nothing under the root. `validate-dev-boundary` does the
    same for `devOnlyDirs`, and `validate-css-coverage` for `sources`.
  - **`validate-jsx`** needs each pragma as a block comment of its own among the comments that open the file, where a substring anywhere
    passed (`git show v0.8.4:src/tooling/gate/checks/jsx.ts`, line 20).
  - **`validate-contrast`** reads a mode block spelled `:root:where(.dark)`, `[data-theme="dark"]` or `@media (prefers-color-scheme: dark)` as
    it reads `.dark` (`git show v0.8.4:src/tooling/gate/checks/contrast.ts`, line 113).
  - **`validate-class-tokens`** reports a class string every token of which misspells a utility, where it sits in a `class` or `className`
    attribute or a `cn()` call (`git show v0.8.4:src/tooling/gate/checks/class-tokens.ts`, line 56).
  - **`validate-cross-engine-tags`** counts `toBeInViewport`, `emulateMedia({ forcedColors })` and `toHaveScreenshot` as reads of what the
    engine computes (`git show v0.8.4:src/tooling/gate/checks/cross-engine-tags.ts`, line 19).
  - **`validate-asset-manifest`** fails a `DATA` line the reader cannot parse, where the module read as an empty manifest
    (`git show v0.8.4:src/tooling/gate/checks/asset-manifest.ts`, line 49).
  - **`validate-css-sources`** honors `@source not`, in the component stylesheet and in a namespace's `sources.css`
    (`git show v0.8.4:src/tooling/gate/checks/css-sources.ts`, line 65).
  - **`validate-menu-naming`** refuses a run whose sources hold no `triggered` popup to judge, where it reported every module green
    (`git show v0.8.4:src/tooling/gate/checks/menu-naming.ts`, line 79). Forge's own table drops the row, since
    forge's `triggered` popups take computed ids, which the check cannot read.
  - **`validate-icc-profile`** compares the whole module the generator writes, not only its base64 payload
    (`git show v0.8.4:src/tooling/gate/checks/icc-profile.ts`, line 53).
  - **The export-star ban** catches `export*from"x"`, written with no spaces (`git show v0.8.4:src/tooling/gate/checks/barrel-parse.ts`, line 3).
  - **Every row that reads the `imports` map** fails a `package.json` that does not parse, is not an object, or declares an `imports` that is
    not one. That covers the boundary rows, `validate-namespace-graph` and `validate-packaging`; at v0.8.4 each read such a manifest as
    declaring no `imports` (`git show v0.8.4:src/tooling/gate/checks/package-imports.ts`, lines 24 and 27).
  - **`validate-comment-budget`** fails a method gloss that spells its name back, a member gloss whose words only restate the declared type,
    a `//` run directly above a member's TSDoc gloss, and TSDoc on a re-export of more than one symbol, which v0.8.4 read only on a property
    signature and only against the field's name (`git show v0.8.4:src/tooling/gate/checks/comment-budget-parse.ts`, line 189).
  - **The `warden` docs check** reads `honour`, `favour`, `neighbour` and the other `-our` forms, and `cancelled`, `labelled`, `modelled`,
    `signalled` and the other doubled-`l` forms, as British spelling (`git show v0.8.4:warden/src/checks/docs-style.ts`, line 135);
    `aria-labelledby` is the platform's name and passes.

  Migration step 75.
- **Three lint rules report a respelling they passed at v0.8.4.**
  - **`forge/sql-tag-called-directly`** reports `sql` called through a `const` alias, and through `.call`, `.apply` or `.bind`.
  - **`forge/color-token-only`** reports `oklab(`, `lab(`, `lch(`, `hwb(` and `color(`. It also reports a CSS named color in an arbitrary value
    on a color utility, or under a `color:` hint on any utility (`git show v0.8.4:src/tooling/lint/rules/color-token-only.ts`, line 18).
  - **`forge/loader-no-header-mutation`** reports a mutation in a loader bound to a name and passed to `definePage` by it
    (`git show v0.8.4:src/tooling/lint/rules/loader-no-header-mutation.ts`, line 25).

  Migration step 76.
- **`DbIo` takes a required `writeTextKeepingMode(path, text)`**, an atomic replace that keeps the replaced file's mode, which `forge db
  promote` now writes `wrangler.jsonc` through. Promote used to stage the file with `writeText`, which writes 0600, so a 0644 config came back
  owner-only and a failed rename left a stray `.promote` file. A `DbIo` written by hand against v0.8.4 lacks the member
  (`git show v0.8.4:src/tooling/db/types.ts`, line 42). Migration step 77.
- **`@y-core/forge/ui/assets/glyphs` is unpublished.** It exported the same glyph names and sprite parser as `@y-core/forge/ui/assets`, whose
  barrel re-exports them and reaches no Node built-in either (`git show v0.8.4:package.json`, line 476). Migration step 78.
- **`queryTrees` and `shadowTrees` leave the `ui/client` barrel**, and `shadowTrees` is not republished as `findShadowTrees`. Neither had a
  consumer task that `queryAcross` does not answer (`git show v0.8.4:src/ui/client/mod.ts`, lines 22 and 24). Migration step 79.
- **`forge release` holds `config/release.config.ts` to its fields before it writes anything.** An unknown field, a field of the wrong type
  or an empty `gateCommand` is refused by name as `invalid-args`, and so is `cwd`. v0.8.4 spread the module unchecked after `cwd`, so a `cwd`
  there released another repository than `--root`, and a mistyped field threw only after `package.json` was rewritten
  (`git show v0.8.4:src/tooling/release/release.ts`, lines 653–660) (`src/tooling/release/README.md`). Migration step 80.
- **Four `tooling/gate` exports take the `validate*` or `check*` name their shape calls for** (`BUILD_TOOLING.md` §2i). `checkAccepted`
  becomes `validateAcceptedRows`, `compareClassGroups` becomes `checkClassGroupsAgainst`, and `scanCssTokens` becomes `checkCssTokensAgainst`
  (`git show v0.8.4:src/tooling/gate/mod.ts`, lines 77, 101 and 116). `checkConfigBaseline(root)` keeps its name and returns a `CheckResult`
  whose summary counts the tool configs, where v0.8.4 returned a bare `Finding[]` (`git show v0.8.4:src/tooling/gate/checks/config-files.ts`,
  line 406). Migration step 81.
- **The ICC profile check leaves the `tooling/gate` barrel.** `checkIccProfile`, `renderIccModule`, `iccProfileStep` and
  `IccProfileCheckConfig` regenerate and judge forge's own `src/render/pdf/icc.ts`, and their hint names forge's `bun run gen:icc`
  (`git show v0.8.4:src/tooling/gate/mod.ts`, lines 38, 162 and 166). Migration step 82.
- **`inlineValidation` is renamed `createInlineValidationAttrs`** (`render/htmx`), matching its sibling `create…Attrs` builders
  (`git show v0.8.4:src/render/htmx/htmx-patterns.ts`, line 74). Migration step 83.
- **`renderMarkdownHtml` throws when `handlers` holds a `listItem`.** The engine renders a list item itself, so v0.8.4 accepted the handler and
  never called it (`git show v0.8.4:src/render/markdown/html.ts`, line 510). Migration step 84.
- **An svg fence's link fragment is rewritten to the drawing's prefixed id.** `sanitizeSvg` prefixed every `id` with `gv-` but left a link's
  `href="#name"` as written, so it missed its target (`git show v0.8.4:src/render/markdown/svg.ts`, lines 191–202). A link's `href` and
  `xlink:href` fragment now read `#gv-name`, as a `use`'s already did. Migration step 85.
- **A CSRF policy that would check no path throws at registration, and so do a guard group and an `app.use` with no paths.**
  `applyMiddlewareChain` refuses a `csrf` policy whose `paths` is `[]`, or whose `exclude` holds `*` or `/*`, naming `csrf: false` as the
  opt-out; v0.8.4 registered no mint stage and, since a policy was given, no `no-policy` refusal either, so every form post went unchecked
  (`git show v0.8.4:src/app/middleware-chain.ts`, line 115). A guard group with `paths: []` and `Forge.use([])` throw too, where v0.8.4
  registered nothing (`git show v0.8.4:src/app/forge-app.ts`, line 198). A guard group's or a `globals` entry's own `exclude` holding `*` or
  `/*` throws as well, where v0.8.4 silently skipped the group or the middleware everywhere (`git show v0.8.4:src/app/middleware-chain.ts`,
  lines 51 and 331) (`ROUTING_AND_MIDDLEWARE.md` §3f). Migration step 86.
- **`InferConfig`, `ConfigContext`, `LoggerContext` and `RequestIdContext` are removed.** They described an `AppEnv.Variables` injection forge
  no longer has, and nothing produced or read them (`git show v0.8.4:src/config/types.ts`, lines 4 and 7; `git show v0.8.4:src/logging/types.ts`,
  line 128; `git show v0.8.4:src/security/types.ts`, line 166). Migration step 87.
- **`AppOptions.config` takes a `Config` store, and the app reads it through `retrieveConfig(app)` alone.** v0.8.4 typed it `object`, so a
  non-store compiled and answered every request `500`, and attached it twice, through `registerConfig` and an `as any` field
  (`git show v0.8.4:src/app/types.ts`, line 25; `git show v0.8.4:src/app/app.ts`, line 13). A store registered on the app later with
  `registerConfig` is now the one it resolves. Migration step 88.
- **`createObjectStore` throws on `prefix: ""`.** v0.8.4 treated it as no prefix, so a store meant to be scoped reached the whole bucket
  (`git show v0.8.4:src/storage/r2/store.ts`, line 19), where `createKVStore` already refused it. Migration step 89.
- **`buildRequest` throws when given more than one of `formData`, `json` and `body`.** v0.8.4 kept the first and dropped the rest silently
  (`git show v0.8.4:src/testing/request.ts`, line 21). Migration step 90.
- **`isSqlFragment` passes only the frozen object `sql` minted.** v0.8.4 stamped an enumerable symbol brand, so a spread copy such as
  `{ ...fragment, text }` stayed branded and was spliced as statement text (`git show v0.8.4:src/storage/db/sql.ts`, lines 24 and 45). A
  fragment is now frozen, and a copy is bound as a parameter (`STORAGE_BINDINGS.md` §1b). Migration step 91.
- **`WranglerConfig.vars` is typed `Record<string, unknown>`, and `forge cf sync` compares a non-string var with its `json` binding.** v0.8.4
  typed every var a string (`git show v0.8.4:src/tooling/cf/types.ts`, line 259), while wrangler deploys a number, boolean or object var as a
  `json` binding that sync never read, so `sync --check` reported it `deploy-pushes` forever. Migration step 92.
- **`tooling/cf` no longer publishes the resource-handler surface**: `ResourceHandler`, `HandlerContext`, `ReconcileResult`, `ConfigPass`,
  `Verification`, `HandlerBuildOptions`, `RowIdentity` and `FailureRowOptions`, shipped at v0.8.4 (`git show v0.8.4:src/tooling/cf/mod.ts`,
  lines 12, 30, 34 and 37), and `OrphanContext` and `describeStaleId`, added since. No published entry point accepts a handler, so nothing a
  consumer could build with them reached a sync. Migration step 93.
- **`forge assets` refuses three configs it built past at v0.8.4.** A `cursors` block with no `cursors.css` and no `css` build throws in
  `buildAll` and `generateAssetsTypes` alike, where `buildAll` dropped `CURSOR_BAKES` that `gen types` declared
  (`git show v0.8.4:src/tooling/assets/pipeline.ts`, line 95). A `fonts.emit.to` that leaves the root throws, where it was written with a plain
  `join` (same file, line 136). And `loadConfig` resolves each `marks[].from` against the root, so `ResolvedConfig.marks[].from` is absolute,
  as every other read path is (`git show v0.8.4:src/tooling/assets/config.ts`, line 108). Migration step 94.
- **`tooling/cli` refuses a repeated boolean flag and a `-=value` that names no flag.** v0.8.4 let the last boolean win, so `--yes --yes=false`
  read `false`, and dropped a `-=x` element silently (`git show v0.8.4:src/tooling/cli/parse.ts`, lines 88–89;
  `git show v0.8.4:src/tooling/cli/tokenize.ts`, lines 17–20). Migration step 95.
- **`forge curate` checks every declared `regenerate.remove` path, whichever features are dropped.** v0.8.4 checked only the regenerations a
  copy would run (`git show v0.8.4:src/tooling/curate/commands.ts`, lines 324–332), against `BUILD_TOOLING.md` §6c's whole-manifest check.
  Migration step 96.
- **`CursorsConfig` has no `target`.** Nothing read it, and its gloss promised a cursor stylesheet forge never wrote; the bake's only product
  is `CURSOR_BAKES` (`git show v0.8.4:src/tooling/assets/types.ts`, line 143). A config still setting it parses with the field dropped, while
  a `CursorsConfig` literal that sets it no longer type-checks. Migration step 97.
- **`D1Client` reads a write's `rowsWritten` from D1's `changes` alone, and as `0` where `meta` carries none.** It fell back to
  `rows_written`, which counts index rows too, so a binding or stub reporting only `rows_written` read an unmatched guarded write as matched
  (`git show v0.8.4:src/storage/db/client.ts`, line 27). workerd's D1 always reports `changes`. Migration step 98.
- **`resolveD1Client`, `resolveKVStore` and `resolveObjectStore` return a non-null client unless `required: false` is passed as a literal.**
  v0.8.4 typed every call `… | null` (`git show v0.8.4:src/storage/db/bindings.ts`, line 41; `required?: boolean` at
  `git show v0.8.4:src/storage/db/types.ts`, line 154), so a caller asserted it non-null. A `required` typed `boolean` no longer type-checks.
  Migration step 99.
- **`captureResult` takes no failure type parameter, and types its failure channel `Error`.** A thrown or rejected value is always converted
  to an `Error`, so `captureResult<T, "timeout">(…)` typed an `error` the runtime never produced. v0.8.4 shipped it as `result<T, E = Error>`
  (`git show v0.8.4:src/result/result.ts`, lines 21–25). Migration step 100.
- **`buildAllowExpression` and `buildAllowRule` refuse a prefix with no static first segment ending in `/`** with a `ZonePatternError` of
  reason `catch-all`. A `zone.allow.prefixes` entry of `/` or `""` made the allow-list match every path, so the rule actioned nothing; v0.8.4
  admitted any prefix (`git show v0.8.4:src/site/zone.ts`, line 194). Migration step 101.
- **`resume(element)` resumes only the eager scopes at or below that element**, and its disposer owns only those. An element selected its
  document, so the call resumed and took ownership of every eager scope in the page; a document or shadow root still scans what it names,
  and an omitted root the whole document. v0.8.4 narrowed the pass for a fragment or document alone (`git show v0.8.4:src/ui/client/resume.ts`,
  line 139) ([`UI_CLIENT_RUNTIME.md`](docs/UI_CLIENT_RUNTIME.md) §3c). Migration step 102.
- **`buildTheme` reads an absent or non-finite dial as its `DIALS` fallback**, as `formatDialQuery` and `listShapeVars` already did, so a
  partial `DialValues` paints the shipped accent (hue 267, chroma 115) rather than a gray one, and "Copy CSS" and "Copy link" describe one
  scheme. v0.8.4 read an absent hue or chroma as `0` (`git show v0.8.4:src/ui/contracts/theme/theme-contract.ts`, lines 215–216).
  Migration step 103.
- **`warden check` and the `warden:check` step fail on a text file a detector reaches that holds a NUL byte.** `rg` reads such a file as
  binary, so no pattern, `fail` ones included, ever checked it, and v0.8.4 skipped it without a word
  (`git show v0.8.4:warden/src/rules/check.ts`, line 192). `CheckReport` from `@y-core/forge/warden` gains `skipped`, naming each, and the CLI
  prints each and exits 1. A file that is not UTF-8, such as an image, is still skipped silently. Migration step 104.
- **`Config` has no `seed` or `reset`.** A store resolves only through `get(env)`, so no Worker module can pin every request in its isolate to
  an unvalidated config. v0.8.4 published both on the store (`git show v0.8.4:src/config/config.ts`, lines 121 and 127) (`src/config/README.md`,
  "Testing against config"). Migration step 105.
- **`resolveConfig` answers `undefined` when no store is registered, and so does an app's config without one.** v0.8.4 answered `{}` cast to
  the config type (`git show v0.8.4:src/config/config.ts`, line 89), which `Forge` handed to every handler as `config` and `c.config`
  (`git show v0.8.4:src/app/forge-app.ts`, line 339), so a missing store read as a typed config whose every field was absent. Migration step 106.
- **`@y-core/forge/testing/coverage` publishes `coverageComponents`, not `COVERAGE_COMPONENTS`.** The set is built by a call over the UI
  barrels, so it is cased as a value rather than as a setting (`CODE_RULES.md` §7e); v0.8.4 published it as `COVERAGE_COMPONENTS`
  (`git show v0.8.4:src/testing/coverage/mod.ts`, line 2). Migration step 107.
- **`checkImportBoundary`'s `crossings` maps each path to the reason it may cross**, a `ReadonlyMap<string, string>`, and a blank reason fails
  the check. v0.8.4 took a bare `readonly string[]` (`git show v0.8.4:src/tooling/gate/checks/types.ts`, line 96), so why a file may import a
  guarded tree at value lived in a comment nothing checked. Migration step 108.
- **`validateBundleShadows(file, source, exists)` takes no root and no default `exists`**, so the `validate*` layer reads no disk; v0.8.4 took
  `(root, file, source, exists?)` and defaulted to `existsSync` (`git show v0.8.4:src/tooling/gate/checks/bundle-shadow.ts`, lines 24-29).
  Migration step 109.
- **`@y-core/forge/tooling/gate` no longer publishes `validateSsrBoundary`.** It judged a file's direct imports alone, so it passed a `.tsx`
  that loads the browser runtime through a registration entry point, which `checkSsrBoundary` fails; v0.8.4 published it
  (`git show v0.8.4:src/tooling/gate/mod.ts`, line 255). Migration step 110.
- **`Progress`, `Steps` and `Switch` no longer stamp `data-orientation`, and `ScrollArea` no longer takes `orientation`.** No stylesheet or
  controller read the attribute, and `ScrollArea`'s prop changed nothing else, since its viewport scrolls whichever axis overflows
  (`STATE_ATTRIBUTES.md` §1b). v0.8.4 stamped it (`git show v0.8.4:src/ui/core/progress.tsx`, line 24; `steps.tsx`, line 32; `switch.tsx`,
  line 56; `scroll-area.tsx`, lines 10 and 23). Migration step 111.
- **`readThemeTokens`, and so `buildCursors`, throws on a theme selector that is a selector list or that heads no rule**, naming the theme.
  v0.8.4 read only a list's first selector and baked an unmatched theme in `:root`'s colors
  (`git show v0.8.4:src/ui/assets/build/css-tokens.ts`, lines 48-57). Migration step 112.
- **`convertSvgToSymbol` throws on an SVG holding a nested `<symbol>`**, naming the symbol, since `parseSpriteGlyphs` ends a glyph at its first
  `</symbol>` and the glyph loaded cut short. v0.8.4's `svgToSymbol` wrote it (`git show v0.8.4:src/ui/assets/build/svg-symbols.ts`,
  line 672). Migration step 113.
- **`AdminUserServiceOptions` is no longer exported from `@y-core/forge/auth`.** Its one reader, `createAdminUserService`, is internal, so the
  type described a factory no consumer can call. v0.8.4 exported it (`git show v0.8.4:src/auth/mod.ts`, line 33). Migration step 114.
- **`encodeAuthToken` throws on a `now` that is negative, fractional or not finite**, naming `now`. v0.8.4 sealed whatever it was handed, so a
  negative `now` minted a token `decodeAuthToken` accepted forever (`git show v0.8.4:src/auth/keys/token.ts`, line 62). Migration step 115.
- **`createAuthTotpEnrollSchema` admits a code of exactly `digits`, the factor's own width, which defaults to `AUTH_TOTP_DIGITS`.** v0.8.4's
  `authTotpEnrolSchema` admitted 6 to 8 digits whatever width the factor was built with, so a six-digit deployment took an eight-digit code as
  a wrong code rather than a malformed one (`git show v0.8.4:src/auth/web/schemas.ts`, lines 74–75). Forge's own enrollment and replacement
  actions pass the factor's `codeDigits`. Migration step 116.
- **`forge cf sync --resources` no longer takes `commit`.** It named the `secrets` and `provision` sections together, the grouping the report had
  before it split them; `--resources secrets,provision` names the same types. The flag's help lists every category: `deploy`, `secrets`,
  `provision`, `build` and `ci`. v0.8.4 kept `commit` as an alias (`git show v0.8.4:src/tooling/cf/account/commands.ts`, line 75). Migration
  step 117.
- **`FontBuild` is no longer exported from `@y-core/forge/tooling/assets`**: it was a second name for `SubsetRequest`, which `buildFont` now
  takes (`git show v0.8.4:src/tooling/assets/mod.ts`, line 32). Migration step 118.
- **A sprite group's `target` must end in `.svg`**, in the config schema and in `buildSprites`. v0.8.4 took any target, and a hashed build of
  `sprites/ui` wrote `sprites/u.<hash>.svg`, a copy no later build cleaned (`git show v0.8.4:src/tooling/assets/types.ts`, line 136).
  Migration step 119.
- **`forge cf gen env` refuses a `--config` it was given that does not exist**, `config/env.config.ts` included, rather than writing a schema
  without the host policy; only the unnamed default may be absent. `createCloudflareWorkerSteps`' `envSchema.config` is a named path too, so
  `validate-env-schema` fails on one that does not exist. v0.8.4 fell back to the defaults silently
  (`git show v0.8.4:src/tooling/cf/gen/cf-env-command.ts`, lines 77–78). Migration step 120.
- **`forge cf preview` refuses an environment the wrangler config does not declare**, from `--env` or `CLOUDFLARE_ENV`, naming it. v0.8.4 judged
  the top level's `previews` block for it (`git show v0.8.4:src/tooling/cf/dev/deploy.ts`, line 384). Migration step 121.
- **`forge cf deploy`, `forge cf upload` and `forge cf preview` refuse a `.env*` file that sets `CLOUDFLARE_ENV` or `WRANGLER_CI_OVERRIDE_NAME`.**
  wrangler reads either from the file and uploads the Worker it selects, while the secrets, `previews` and override checks read the shell alone.
  v0.8.4 read an env file only for `WRANGLER_BUILD_CONDITIONS` (`git show v0.8.4:src/tooling/cf/dev/deploy.ts`, line 329). Migration step 122.
- **`inlinePlainText` is renamed `readInlineText`** in `@y-core/forge/render/markdown`, beside `readCodeBlockText`; there is no alias
  (`git show v0.8.4:src/render/markdown/mod.ts`, line 5). Migration step 123.
- **`ViewportDialect.theme` takes CSS declarations by selector, not a CodeMirror `Extension`.** The viewport builds the `EditorView.theme`
  itself, so a dialect can no longer pass keymaps, state fields or plugins in at high precedence, and the public type no longer names
  `@codemirror/state` (`git show v0.8.4:src/render/markdown/editor/client/types.ts`, line 57). Migration step 124.
- **`defineMarkdownSyntax` throws on a delimiter it cannot honor**: one on a line ending or a character CommonMark gives meaning to (`` \ ` * _ ~ [ ] ! < & ``),
  on no single code unit (`NaN`, a fraction, a negative or a value past `0xFFFF`), on a character an inline construct already triggers on, or
  whose `type` names a core node type. v0.8.4 refused only `*`, `_`, `~` and a repeat, and silently disabled links or crashed the render on the
  rest (`git show v0.8.4:src/render/markdown/syntax.ts`, line 30). Migration step 125.
- **A PDF `Row` or `Table` with more cells in a row than `tracks` throws a `RangeError`** naming both counts. v0.8.4 measured the extra cells
  and painted none of them, and the render answered `ok` (`git show v0.8.4:src/render/pdf/table.ts`, line 30;
  `git show v0.8.4:src/render/pdf/components.ts`, line 166). Migration step 126.
- **`readPdfAttachments` refuses a limit that is not a finite number of 0 or more** as a failed `Result`, `Infinity` included. A `NaN` limit,
  such as `Number.parseInt` of an unset variable, turned its ceiling off (`git show v0.8.4:src/render/pdf/attachments/read.ts`, line 179).
  Migration step 127.
- **A PDF run set in a face that `fonts` does not carry is refused with kind `"font"`**, naming the face and the `fonts` option. v0.8.4 refused
  it with kind `"encoding"` and told the caller to embed a font covering its first character
  (`git show v0.8.4:src/render/pdf/prepare.ts`, line 89). Migration step 128.
- **A PDF gradient refuses stops that do not each sit at their own point from 0 to 1**, with kind `"geometry"`, and holds its first and last
  inks out to 0 and 1. v0.8.4 drew `at: 0.5` as `at: 0` and wrote a repeated stop into `/Bounds`
  (`git show v0.8.4:src/render/pdf/resources.ts`, line 15). Migration step 129.

- **`standbyHome` and `standbyStatePath` leave `@y-core/forge/tooling/db`** rather than being renamed: no consumer task or README section used
  either. v0.8.4 exported both (`git show v0.8.4:src/tooling/db/mod.ts`, line 45). Migration step 130.
- **`forge db types` types an INTEGER column of a table that is not `STRICT` as `number | string`, and a BLOB column of one as
  `number | string | number[]`**, since SQLite stores there whatever it is given. v0.8.4 typed them `number` and `number[]`
  (`git show v0.8.4:src/tooling/db/schema/row-types.ts`, lines 14 and 16). Migration step 131.
- **`forge release` raises a `package.json` that is missing, does not parse or names no version as `manifest-malformed`**, the kind declared
  for it. v0.8.4 raised it as `pkg-update` (`git show v0.8.4:src/tooling/release/release.ts`, line 289). Migration step 132.
- **Seed lint refuses `INSERT OR ABORT`, `OR FAIL` and `OR ROLLBACK` as `seed-insert-not-idempotent`**, as it refuses a bare `INSERT`. v0.8.4
  matched `INSERT INTO` alone (`git show v0.8.4:src/tooling/db/seed/lint.ts`, line 12). Migration step 133.
- **`composeSeedFixture` refuses a path in a subdirectory of a seeds directory**, where no seed is ever read
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §7b). v0.8.4 accepted any path under one
  (`git show v0.8.4:src/tooling/db/seed/fixture.ts`, line 18). Migration step 134.
- **`--db` refuses a name that is one entry's binding and another's `database_name`**, naming both. v0.8.4 took the first
  (`git show v0.8.4:src/tooling/db/config.ts`, line 70). Migration step 135.
- **`D1DatabaseLike` no longer requires `exec`, and `D1PreparedStatement` no longer requires `first`**, since no forge code calls either, so a
  stub of the consumed surface type-checks without them ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §4c). The neutral `D1Database` keeps
  both: its `prepare` answers the new `D1DatabaseStatement`, which adds `first`. `createFakeD1` from `@y-core/forge/testing` drops `exec` and
  `first` with them, and `resolveD1Client` and `D1BindingOptions` default their binding type to `D1DatabaseLike`. v0.8.4 required both
  (`git show v0.8.4:src/storage/db/types.ts`, lines 174 and 190) and its `fakeD1` answered both (`git show v0.8.4:src/testing/fakes.ts`,
  lines 411 and 456). Migration step 136.
- **`AuthFactorCaller.keep` and `AuthWriteOrigin.keep` are renamed `sessionTokenHash`**, the SHA-256 of the acting session's token that a
  factor change spares and an event row names. v0.8.4 spelled both `keep` (`git show v0.8.4:src/auth/factors/types.ts`, line 23;
  `git show v0.8.4:src/auth/types.ts`, line 143). Migration step 137.
- **Every auth write naming both an account and its actor, or a factor and its owner, takes one named object**, so a call that swaps the two
  no longer type-checks. `AdminUserStore`'s `setAdmin`, `setDeactivated`, `resetFactors` and `clearLocks`, and `AdminUserService`'s
  `elevate`, `demote`, `deactivate`, `reactivate`, `resetFactors` and `clearLocks`, take the new `AdminUserWrite` (`id`, `adminId`, `at`),
  with `isAdmin` or `deactivated` where the store needs it. `FactorStore`'s `confirm` takes the new `AuthFactorWrite` (`id`, `userId`, `at`,
  `origin`), `replaceSecret` adds `secret` and `counter` to it, `remove` adds `floor`, and `recordVerification` takes the new
  `AuthFactorVerification`, which extends it. All three types are exported from `@y-core/forge/auth`. v0.8.4 took positional ids
  (`git show v0.8.4:src/auth/types.ts`, lines 237, 239, 242, 253, 263, 272 and 283; `git show v0.8.4:src/auth/admin/types.ts`, lines 22–25
  and 28). Migration step 138.
- **`@y-core/forge/storage/backup` keeps only what reads a dump.** `D1RestoredDatabase` and `D1RestoreReport` are no longer exported, and
  `BackupBucket` types only `get` and `list`. The writes `forge db` makes go through the new `WritableBackupBucket` from
  `@y-core/forge/tooling/db`, which `DbIo.bucket` now answers ([`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §3). v0.8.4 published the
  restore types and a `BackupBucket` with `put` and `delete` (`git show v0.8.4:src/storage/backup/mod.ts`, lines 15–16;
  `git show v0.8.4:src/storage/backup/types.ts`, lines 23 and 34). Migration step 139.
- **`ui/contracts/theme` no longer publishes a customizer's copy, scope names or DOM keys.** `CUSTOMIZE_SCOPE`, `COPY_SCOPE`, `COPY_ACTION`,
  `COPY_TARGET_ATTR`, `COPY_LABEL_ATTR`, `COPY_CONFIRM_MS`, `COPY_TARGETS`, `PRESET_PARAM`, `PRESET_ACTION`, `PRESET_CUSTOM`, `SCALE_ROW_ATTR`,
  `HEX_ATTR`, `SCALE_ROWS`, `STEP_SEGMENTS`, `deriveRatioKey`, `listLeverRows`, `matchPreset`, `PRESET_FIELDS` and the `CopyTarget` type are
  removed, and a `Dial` in `DIALS` no longer carries `label`, `group` or `short`: they are the copy and wiring of a page forge does not ship.
  The barrel keeps what the gate and a generator read: the dials' values, the ramps and pairs, `buildTheme`, `formatSchemeCss` and
  `formatDialQuery` ([`THEME_GENERATION.md`](docs/THEME_GENERATION.md) §1). v0.8.4 published them, the scope as `CUSTOMISE_SCOPE`, the four
  functions and constant as `ratioKey`, `leverRows`, `matchPreset` and `PRESET_FIELDS` (`git show v0.8.4:src/ui/contracts/theme/mod.ts`,
  lines 23–48 and 55), and the dial labels on `Dial` (`git show v0.8.4:src/ui/contracts/theme/types.ts`, lines 82–86). Migration step 140.
- **`AcceptedContrastRow.measured` (`ui/contracts/theme`) and `AcceptedRow.measured` (`tooling/gate`) are a ratio per mode, keyed by
  background token**, such as `{ light: { "--background": 1.34 }, dark: { … } }`, where both were prose a test had to parse.
  `ACCEPTED_CONTRAST` states every background `--border` is measured on, not only the worst. v0.8.4 typed both `string`
  (`git show v0.8.4:src/ui/contracts/theme/types.ts`, line 32; `git show v0.8.4:src/tooling/gate/checks/types.ts`, line 284). Migration
  step 141.
- **`forge/spacing-scale-only` reports `p-[0px]`, `p-[1px]` and their negatives**, suggesting `p-0` and `p-px`, which state the same lengths on
  the scale. v0.8.4 passed both (`git show v0.8.4:src/tooling/lint/rules/spacing-scale-only.ts`, line 27). Migration step 142.
- **Three more `tooling` functions are named for the layer they sit in**: `checkResult` becomes `createCheckResult` and `resolveNamespaces`
  becomes `findNamespaces` in `@y-core/forge/tooling/gate`, since neither reads the disk a `check*` or `resolve*` function does
  ([`BUILD_TOOLING.md`](docs/BUILD_TOOLING.md) §2i), and `scopeLogger` becomes `createScopedLogger` in `@y-core/forge/tooling/cli`. There is
  no alias. v0.8.4 exported them under the old names (`git show v0.8.4:src/tooling/gate/mod.ts`, lines 217 and 260;
  `git show v0.8.4:src/tooling/cli/mod.ts`, line 13). Migration step 143.
- **`renderTable` and `TableSection` are no longer published**, from `@y-core/forge/tooling/cf` or anywhere else: both are `@internal` in
  `tooling/term`, beside the grid they draw with (`NAMESPACES.md` §5g: terminal output is `tooling/term`), since the function taking
  `TableSection` is internal and `renderTable`'s option and row types were never published. v0.8.4 exported both from `tooling/cf`
  (`git show v0.8.4:src/tooling/cf/mod.ts`, lines 58–59). Migration step 144.
- **Every `*CheckConfig` and `*StepConfig` type the `warden`, `warden/checks` and `warden/steps` barrels publish takes the `Options`
  suffix**, as the gate's do (`NAMESPACE_DESIGN.md` §4b). `ChangelogCheckConfig`, `DesignCheckConfig`, `DocFencesCheckConfig`,
  `DocsCheckConfig`, `DuplicateCheckConfig`, `RatchetCheckConfig`, `RulesCheckConfig` and `WardenCheckConfig` become
  `*CheckOptions`; `DesignStepConfig`, `PatternStepConfig`, `RatchetStepConfig` and `RulesStepConfig` become `*StepOptions`. v0.8.4 published
  them under the old names (`git show v0.8.4:warden/src/mod.ts`, lines 15, 19, 28 and 30; `git show v0.8.4:warden/src/checks/mod.ts`,
  lines 1–9; `git show v0.8.4:warden/src/steps.ts`, lines 37, 64, 91 and 144). Migration step 145.
- **Every published constant built by a call is camelCase** (`CODE_RULES.md` §7e: SCREAMING_SNAKE names a literal setting). v0.8.4
  published these under SCREAMING_SNAKE names: `security`'s `NONCE`, `UNSAFE_INLINE`, `UNSAFE_EVAL`, `UNSAFE_HASHES` and `WASM_UNSAFE_EVAL`
  (`git show v0.8.4:src/security/mod.ts`, lines 13 and 46), now `nonceKey`, `unsafeInline`, `unsafeEval`, `unsafeHashes` and `wasmUnsafeEval`;
  `logging`'s `DEFAULT_LOG_REDACTION` (`src/logging/mod.ts`, line 5), now `defaultLogRedaction`; `ui/core`'s `FIELD_LABEL_CLASSES` (line 19),
  now `fieldLabelClasses`; `ui/assets`' `FORGE_UI_ICON_NAMES` (line 2), now `forgeUiIconNames`; `ui/contracts`' `ISLAND_STATE_KEY` (line
  30), now `islandStateKey`; `render/pdf`'s `PDF_PAGE_SIZES`, `PDF_INK_NAMES` and `WIN_ANSI_CHARACTERS` (lines 10-13), now `pdfPageSizes`,
  `pdfInkNames` and `winAnsiCharacters`; `tooling/term`'s `PLAIN` (line 9), now `stylePlain`; `tooling/assets`' `SITE_OUTPUTS` and
  `SPRITE_CACHE_DIR` (lines 22 and 56), now `siteOutputs` and `spriteCacheDir`; and `warden`'s `WARDEN_ROOT`, `CANON_ROOT`,
  `RULES_CANON_ROOT` and `CLAUDE_ROOT` (`git show v0.8.4:warden/src/mod.ts`, line 27), now `wardenRoot`, `canonDir`, `rulesCanonRoot` and
  `claudeRoot`. Migration step 146.
- **`createFakeCacheStorage`'s `addAll` rejects a list naming one URL twice**, with an `InvalidStateError`, and stores nothing, as a real
  `Cache.addAll` does. v0.8.4 stored the last response for the URL (`git show v0.8.4:src/testing/fakes.ts`, line 140), so a service worker
  that precaches a URL twice passed against the fake and failed its `install` in a browser. Migration step 147.
- **Every account and admin action that changes something measures the fresh step-up in its handler.** A passkey rename or removal, the
  authenticator app's removal, signing one session or every other one out, an address-change request, an administrator's account update,
  removal, factor reset or lock clearing, and the first-admin claim send a request to verify when its step-up is outside the
  `require-fresh-step-up` window, or when no `requireFreshStepUp` ran ahead of it, as the authenticator-app replacement and recovery-code
  `POST`s already did. v0.8.4 left these to the group guard alone (`git show v0.8.4:src/auth/web/actions.ts`, lines 723 and 839), so an app
  that mounted them under its own `requireAuth` let a stale session cookie remove a second factor ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md)
  §2). Migration step 148.
- **`requireFreshStepUp` takes only `stepUpPath`, `freshStepUpMaxAgeMs`, `medium` and `now`, and has no `Bindings` type parameter.** It never
  read the factor registry, `enrollmentPaths` or `settledPath` that v0.8.4 required of it (`git show v0.8.4:src/auth/web/guards.ts`, line
  448), so a call that passes them in an object literal no longer type-checks. Migration step 171.

- **`RE_ANSI` is no longer published from `@y-core/forge/tooling/term`.** A shared `g`-flagged RegExp carries one `lastIndex` for every
  importer, so one caller's `test` or `exec` moved the next caller's match. `stripAnsi` and `hasAnsi` cover what it was for. v0.8.4 exported it
  (`git show v0.8.4:src/tooling/term/mod.ts`, line 1). Migration step 149.
- **`BORDERS` is frozen all the way down, and `BorderSlot`'s and `BorderStyle`'s fields are `readonly`.** A write such as
  `BORDERS.single.topLeft.char = "x"` type-checked and redrew every grid the process rendered; it is now a type error and throws at runtime.
  v0.8.4 froze only the preset record (`git show v0.8.4:src/tooling/term/border.ts`, line 18; `src/tooling/term/types.ts`, lines 2–5).
  Migration step 150.
- **`forge cf sync` reads a Workers Builds deploy command whose only forge deploy run carries `--check` as running no forge deploy, and
  wrangler run through its JS entry as wrangler.** `forge cf deploy --check` judges and uploads nothing, and
  `node node_modules/wrangler/bin/wrangler.js deploy` or `wrangler-dist/cli.js` uploads a bundle nothing judged; v0.8.4 counted any scope verb as deploying and matched only a word ending
  `wrangler` (`git show v0.8.4:src/tooling/cf/deploy-command.ts`, lines 10 and 92), so `forge cf sync --check` passed both. Migration step 151.
- **`forge cf sync lifecycle` refuses an empty `--prefix`, and refuses `--commit` of an `--expire-days` rule under `IS_SANDBOX=1`.** An empty
  prefix wrote a rule covering every object in the bucket, and an expiry is a delayed delete of what it covers, which a workspace never makes.
  v0.8.4 kept `""` as the prefix and read no `IS_SANDBOX` (`git show v0.8.4:src/tooling/cf/lifecycle/plan.ts`, line 27). Migration step 152.
- **`Switch` publishes its label side as `data-label-placement`, the name of its `labelPlacement` prop.** v0.8.4 wrote
  `data-label-position` (`git show v0.8.4:src/ui/core/switch.tsx`, line 57), the one attribute in `ui/core` not named after its prop
  (`UI_SSR_COMPONENTS.md` §1i). Migration step 153.
- **`Form` given a `csrfToken` throws when it is also given both `hx-headers` and `data-hx-headers`.** It writes the merged `hx-headers`, which
  htmx reads ahead of `data-hx-headers`, so v0.8.4 dropped the caller's `data-hx-headers` silently (`git show v0.8.4:src/ui/core/form.tsx`,
  line 95). Migration step 154.
- **A `Path` or `Panel` gradient's `from` and `to` are in the shape's own coordinates, from the top-left of its box.** v0.8.4 passed them to
  the page unchanged (`git show v0.8.4:src/render/pdf/graphics.ts`, line 21), so a placed gradient painted one flat end color unless its
  points were given in page coordinates. Migration step 155.
- **`convertSvgToMark` refuses what it would otherwise draw wrong:** a `line`, `polyline`, `use`, `text`, `image`, `foreignObject` or `style`
  element, a `style` or opacity attribute, and a `fill`, `stroke` or `stroke-width` on a group or on the root. v0.8.4's `svgToMark` read only
  the five shape elements and their own `fill` (`git show v0.8.4:src/render/pdf/build/mark.ts`, lines 6 and 186), dropping the rest or
  drawing it black. Migration step 156.
- **`sanitizeSvg` prefixes a drawing's ids and `#name` references with `gv-` and a digest of the drawing's source**, so two drawings on one
  page neither collide nor reach into each other. v0.8.4 wrote `gv-name` for every drawing (`git show v0.8.4:src/render/markdown/svg.ts`,
  line 233). Migration step 157.
- **`@y-core/forge/tooling/gate` no longer publishes `MODE_LABEL`.** It mapped each contrast mode to its own name, so every read of it equalled
  the mode (`git show v0.8.4:src/tooling/gate/mod.ts`, line 104). Migration step 158.
- **`selectStepRuns` answers a `Result<SelectionPlan, string>`, and the `Selection` type is gone.** The plan's `steps`, `reach`, `total` and
  `scoped` are on `data`, as `resolveTiers`'s are; v0.8.4 spread them beside `ok` in a union of its own (`git show
  v0.8.4:src/tooling/gate/types.ts`, line 423). Migration step 159.
- **`readKind` and `warden sync` read the tree from `warden.kind` alone.** A manifest carrying only `governance.kind` now resolves to `apps`, and
  `warden sync` says it defaulted; v0.8.4 still honored the renamed key (`git show v0.8.4:warden/src/sync/kind.ts`, line 10). Migration step 160.
- **`validate-rules` holds every `createFailure` and `createWarning` call in a finding source to a declared rule id, and counts a lint key set to
  `"allow"` or `0` as disabled.** v0.8.4 matched only bare `fail(` and `warn(` calls, which no finding source makes, so an undeclared id passed
  (`git show v0.8.4:warden/src/checks/rules.ts`, line 91), and it read only `"off"` as disabled (line 80). Migration step 161.
- **`warden check`, the `warden:check` row and `warden rules` refuse a register whose entry and marker do not join, naming each.** v0.8.4 dropped
  such a rule from the register without a word (`git show v0.8.4:warden/src/rules/load.ts`, line 88), so a mistyped or misplaced marker switched a
  `fail` rule off in an application, whose step set runs no `validate-rules`. Migration step 162.
- **`warden check --files` resolves each entry against the root and refuses one that names no file, or a path outside the root.** v0.8.4 matched
  each entry literally, so `./src/a.ts` and a missing file each scanned nothing and passed (`git show v0.8.4:warden/src/rules/check.ts`, line
  223). Migration step 163.
- **`validate-docs` refuses a blank `title`, `description` or required frontmatter key, a block-scalar `title` or `description`, and a `###`
  number that only opens with its parent's digits.** v0.8.4 read the next line as a blank key's value, measured `>` as a folded description (`git
  show v0.8.4:warden/src/checks/docs.ts`, line 447) and passed `### 10a.` under `## 1.` (line 279). Migration step 164.
- **Three application rules and both log rules match more of the shapes their statements refuse.** `app-architecture-worker-factory` fails a
  module-scope `createApp(` call under any binding, `config-baseline-caret-outside-toolchain` fails any range that does not open with `^`, and
  `apps-boundaries-log-pii` and `libs-boundaries-log-pii` warn on a shorthand field and a camel-case or snake-case key. v0.8.4 matched only a
  binding named `app`, a `~` or a bare version, and a `key:` field (`git show v0.8.4:warden/src/rules/canon/apps/APP_ARCHITECTURE.ts`, line 11;
  `CONFIG_BASELINE.ts`, line 98; `git show v0.8.4:warden/src/rules/canon/libs/BOUNDARIES.ts`, line 10). Migration step 165.
- **The gate's index is built in memory on every run, and the persistence API is gone.** `openDatabase()` takes no path;
  `WardenCheckOptions.indexPath`, `readMeta`, `writeMeta`, `SCHEMA_VERSION` and the `meta` table are removed, and the schema holds only the
  columns the checks query. v0.8.4 wrote `.forge/warden/gate.sqlite` and kept an unstamped index of an older shape (`git show
  v0.8.4:warden/src/index/db.ts`, line 13; `git show v0.8.4:warden/src/gate/warden.ts`, line 30). Migration step 166.
- **A `Chunk` names what the duplicates check reads: `searchBody` is `prose` and `searchable` is `comparable`, and `headingPath`, `ordinal`,
  `line` and `endLine` are gone.** `extractProse` and `extractRuleClauses` keep sentence punctuation, which only the removed tokenizer needed
  stripped (`git show v0.8.4:warden/src/types.ts`, lines 65–79; `git show v0.8.4:warden/src/corpus/chunk.ts`, line 14). Migration step 167.
- **`DuplicatePair.klass` is `category`, a `DuplicateCategory` name**: `"docs-against-canon"`, `"readme-against-document"`, `"other"` or
  `"against-dependency"`, in the order the check reports them. v0.8.4 carried a bare number whose documented range omitted the fourth class (`git
  show v0.8.4:warden/src/gate/duplicates.ts`, line 57). Migration step 168.
- **`DesignCheckOptions` has no `sourceDir`, and `validate-design` no longer refuses a tree with no `.tsx` source.** The check walked it only to
  refuse an empty walk and to count it in its summary, which now reads `N corpus files agree on M rules` (`git show
  v0.8.4:warden/src/checks/design.ts`, line 43). Migration step 169.
- **The `warden` and `warden/checks` barrels rename the functions that shipped without a domain word or a leading verb, and drop three
  exports.** `checkRules`, `checkRatchet` and `computeRatchetBaseline` are published on `warden/checks` alone, and `parseCorpus` is removed, as
  nothing called it (`git show v0.8.4:warden/src/mod.ts`, lines 9, 29 and 31; `check` and `syncPlan` at lines 57 and 60). Migration step 170.

  | Old | New | Barrel |
  | --- | --- | --- |
  | `build` | `buildCorpusIndex` | `warden` |
  | `check` | `checkSyncDrift` | `warden` |
  | `discover` | `discoverCorpusSources` | `warden` |
  | `load` | `loadCorpusDocuments` | `warden` |
  | `render` | `renderCorpusFile` | `warden` |
  | `seed` | `writeSeedFiles` | `warden` |
  | `seedFiles` | `listSeedFiles` | `warden` |
  | `sync` | `applySyncPlan` | `warden` |
  | `syncPlan` | `buildSyncPlan` | `warden` |
  | `syncFiles` | `listSyncFiles` | `warden` |
  | `syncTrees` | `listSyncTrees` | `warden` |
  | `walk` | `walkSyncedTree` | `warden` |
  | `linkDefinitions` | `readLinkDefinitions` | `warden/checks` |
- **Every html auth group answers a non-form request with `415`, and the three removals are `POST`s to a `/remove` path.**
  `createAuthGuards` sets `requireFormContentType` as the `shape` of each html group (auth, verify, enroll, account, admin users and elevate),
  and the issuer's sign-out group, `createAuthIssuerAdminGuards`' group and `defineApproval`'s `contribution` carry it too, so a non-safe
  request whose `Content-Type` is not `application/x-www-form-urlencoded` or `multipart/form-data`, or that has none, is refused ahead of the
  origin check. At v0.8.4 no group had a `shape` (`git show v0.8.4:src/auth/web/guards.ts`, line 666), and such a request was answered `400`,
  `403` or `422` further in. The json ceremony groups are unchanged. Because a bodyless `DELETE` carries no form type, the removals moved
  (`git show v0.8.4:src/auth/web/routes.ts`, lines 55, 58 and 83):

  | Route | v0.8.4 | Now |
  | --- | --- | --- |
  | `account.passkeyRemove` | `DELETE /passkeys/:id` | `POST /passkeys/:id/remove` |
  | `account.totpRemove` | `DELETE /totp` | `POST /totp/remove` |
  | `admin.users.remove` | `DELETE /users/:id` | `POST /users/:id/remove` |

  The shipped views submit them with `hx-post`. A CSRF token is bound to its path, so `AdminUserEditViewProps` gains a required
  `removeToken` for the deletion form, and the passkey row's `csrfToken` is now bound to `passkeyRemove` alone (`git show
  v0.8.4:src/auth/web/views/types.ts`, line 48). The site-data beacon posts an empty urlencoded body. Migration step 173.
- **`ApprovalOptions` requires `icon: ForgeIcon<"alert">`, and `ApprovalViewProps` carries it.** `defineApproval` throws without one, and
  `ApprovalView` draws the alert glyph in the code field's error, as the other auth form views do; an override passed as `view` receives
  `icon` in its props. `ApprovalOptions` shipped at v0.8.4 with no icon (`git show v0.8.4:src/auth/web/types.ts`, line 154), and cannot take
  `AuthWebOptions.icon`, so it is given on the definition. Migration step 174.
- **A `site` outDir served under the asset prefix is now refused.** `loadConfig` and `buildAll` throw, naming the site file's served path,
  `site.outDir` and `paths.publicPrefix`, when a file the `site` block writes would be served under `paths.publicPrefix`: it would match both
  the asset rule and its own site rule in `_headers`, so every security header was sent twice. At v0.8.4 a `site` block loaded with any
  `outDir` (`git show v0.8.4:src/tooling/assets/config.ts`, line 121). A `paths.publicPrefix` of `"/"` covers every path, so it is refused
  beside any `site` whose `outDir` lies in the deploy root. Migration step 175.
- **The `auth/web` guards answer a store they cannot read through the refusal hook, as the new `Refusal` `{ guard: "auth", status: 503, reason:
  "unavailable" }`.** `resolveAuth`, `requireAuth`, `requireEnrollment` and `requirePendingEnrollment` take `onRefuse`, and `createAuthGuards`,
  `createAuthIssuerGuards` and `createAuthIssuerAdminGuards` pass theirs to each. With no hook anywhere, the answer is the same plain-text `Service
  Unavailable`, now logged as `security.auth.refused`, and a `json` medium still answers `{ "error": "Service Unavailable" }`, unlogged.
  `resolveAuth` also takes `medium`, and `createAuthGuards` passes the group's, so `resolve-auth` on a `json` group answers JSON, not the plain-text
  body. v0.8.4 answered plain text no hook could reach (`git show v0.8.4:src/auth/web/guards.ts`, line 105)
  ([`FORGE_ERRORS.md`](docs/FORGE_ERRORS.md) §3e). Migration step 176.
- **`registerAccount` mounts the email-change confirmation, and `EmailChangeConfirmView` takes a `state`.** `defineAccountRoutes` adds
  `emailChangeConfirm`, a `GET` and a `POST` at `/email-change/confirm`, and `AUTH_ROUTE_GROUPS` adds the guard-less `account.emailChangeConfirm`
  group. A `groups` table of your own that leaves it out is refused by `createAuthGuards`. `EmailChangeConfirmViewProps` replaces `stage`,
  `address` and `token` with `state: EmailChangeConfirmState`, and adds `signinPath` and `icon`. `AuthViewName` gains `accountEmailChangeConfirm`
  ([`AUTH_FLOWS.md`](docs/AUTH_FLOWS.md) §5, [`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §2). Migration step 17.
- **`src/tooling/gate/bin.ts` and `src/tooling/assets/bin.ts` are removed.** Neither was a `bin` entry or an `exports` target, so they ran
  only by path inside `node_modules`, and each did less than the root `forge` bin: no `--root` and no consumer `commands` table. Migration
  step 177.
- **`AUTH_PASSKEY_TTL_MIN_SECONDS` is removed from `@y-core/forge/auth`.** It was a second name for `AUTH_KV_MIN_TTL_SECONDS`, the floor a
  passkey ceremony's `ttlSeconds` is checked against. Migration step 178.
- **Every module forge loads exports its value by name; no loader reads a default export.** `loadConfigModule` and warden's rule loader read
  the name below and refuse a module without it, naming the export; `validate-config-files` refuses `export default` and a misnamed export.
  The name is the `define*` helper's without `define` (`CONFIG_BASELINE.md` §6). Migration step 179.
  - `config/steps.config.ts`: `export default defineStepsConfig(…)` → `export const stepsConfig = defineStepsConfig(…)`
  - `config/assets.config.ts`: `export default defineAssetsConfig(…)` → `export const assetsConfig = defineAssetsConfig(…)`
  - `config/db.config.ts`: `export default defineDbConfig(…)` → `export const dbConfig = defineDbConfig(…)`
  - `config/release.config.ts`: `export default defineReleaseConfig(…)` → `export const releaseConfig = defineReleaseConfig(…)`
  - `config/env.config.ts`: `export default defineEnvConfig(…)` → `export const envConfig = defineEnvConfig(…)`
  - `config/site.config.ts`: `export default defineSiteConfig(…)` → `export const siteConfig = defineSiteConfig(…)`
  - `config/features.config.ts`: `export default defineFeatures(…)` → `export const features = defineFeatures(…)`
  - `config/commands.config.ts`: `export default defineCommands(…)` → `export const commands = defineCommands(…)`
  - `config/rules.config.ts`: `export default defineRules(…)` → `export const rules = defineRules(…)`
  - `src/app/secrets.ts`: `export default secrets` → `export const secrets = defineSecrets(…)`; import it as `import { secrets }`
  - `src/app/secrets.fixtures.ts`: `export default { … }` → `export const fixtures = { … }`; `import type { secrets }`, `import { fixtures }`

### Added

- **`listAuthSecondFactorKinds(offers)` in `@y-core/forge/auth/web` derives `purgeStaleTotpSecrets`' `factors` from the
  `AuthSecondFactorOffers` a deployment passes as `secondFactors`**: the kinds offered, in the order written, and those marked `"mandatory"`. An
  `undefined` offer is skipped. A host no longer restates the lists in a constant of its own that can drift from the offers
  (`src/auth/README.md` "Bounding how long a key rotation waits").
- **`createAuthBackChannelEntrypoint(Base, service)` in `@y-core/forge/auth/issuer` builds the auth host's back-channel entrypoint** over the
  `WorkerEntrypoint` the host passes it, so no host writes the class itself. The class, typed `AuthBackChannelEntrypoint`, has one method per
  `AuthBackChannelService` call, typed `AuthBackChannelEntrypointMethods`. Each method hands its input, the call's `env` and a `waitUntil` that
  defers to the call's context to the service, and the class declares no `fetch`. `AuthBackChannelEntrypointBase` types `Base` structurally,
  as a class constructed with an `ExecutionContext` and the host's `env`, so forge imports no `cloudflare:workers`. Export it under the name
  your apps bind to (`src/auth/issuer/README.md` "Serving the back channel").
- **`createFakeAuthBackChannel(options)` in `@y-core/forge/testing` stands in for the auth host's back channel**, typed against
  `AuthBackChannelBinding`, so a relying app's seam test drives a sign-in round trip without a second Worker. It answers a
  `FakeAuthBackChannel` of `binding`, a mutable `FakeAuthBackChannelState` read on every call, the `FakeAuthBackChannelCall`s it received and the
  token hashes of the child `sessions` it holds; `FakeAuthBackChannelOptions` seeds it, and a `FakeAuthBackChannelFault` per method refuses a
  call or hangs it. Each refusal mirrors the host: credentials are checked first, with the host's client-secret check, so a bad secret spends no
  code; input the host's schemas reject is `invalid_request`; a code is single-use, as the host takes it before checking it; a held token hash is
  `invalid_request`, as the host's unique index refuses it; and `oldest` is the feed's least `seq`, as the host derives it
  ([`TEST_RUNNERS.md`](docs/TEST_RUNNERS.md) §7b).
- **`createAuthRelying(options)` in `@y-core/forge/auth/relying` mounts an app's central mode from one set of options**, and answers an
  `AuthRelyingKit`: the guards' `contribution`, `register(app)`, `resolveSignedIn`, `requireSignedIn`, `requireRole`, `nav`, `accountUrl` and
  `scheduled(env)`. `accountUrl` carries `?client=` with the app's `clientId`, so the auth host's account page can link back to it.
  `AuthRelyingKitOptions` states `issuer` once and reads the back channel's `binding` and `clientSecret` off `env`; `register` answers an
  `AuthRelyingRegistration` whose `signinPopup(next)` builds an `AuthRelyingSigninPopupMarkup`. Its sign-out is global unless
  `signOut: { global: false }`. `scheduled` runs `syncAuthDeletions` over `AuthRelyingDeletionOptions`, and on a `gap` hands an
  `AuthRelyingDeletionGap` to `reconcileGap`, marking the gap and pulling once more only when it resolves `true`. `resolveSignedIn()` is
  `resolveAuth` over the kit's services, so `nav` shows a signed-in viewer on a public page; it admits no one and answers 503 when the auth host
  cannot answer for a signed-in visitor, through an `onRefuse` it or `requireSignedIn` is passed. The parts stay exported
  ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §1, §5, §6, §7).
- **`AuthNavOptions.accountHref` has `renderAuthNav` link the viewer's account page in the `AUTH_NAV_ACCOUNT_SLOT` slot** for a signed-in
  request. A `slot` naming that slot while `accountHref` is set throws at construction ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §9b).
- **`CspDirectiveOptions.formAction` sets the policy's `form-action`, which defaults to `'self'`, and admits only `'self'` and serialized https
  origins.** A wildcard, a bare scheme, a keyword, a path, a placeholder symbol and an empty list each throw where the options are validated.
  `mergeSecurityHeaders` and `createRouteSecurityHeaders` append to the list and collapse duplicates
  ([`SECURITY_HARDENING.md`](docs/SECURITY_HARDENING.md) §2e, §2h).
- **`addFormActionOrigin(c, origin)` in `@y-core/forge/security` adds one https origin to this request's `form-action`**, and re-queues the
  CSP and its Report-Only candidate under the request's nonce. Adding an origin twice does nothing. It throws when `createSecurityHeaders` has
  not run on the request, and for an origin that is not a serialized https origin, `'self'` included
  ([`SECURITY_HARDENING.md`](docs/SECURITY_HARDENING.md) §2h).
- **`MiddlewareContribution.formAction` declares the origins a slice's forms, or the redirects after them, may end on.** `applyMiddlewareChain`
  merges every contribution's origins into `securityHeaders` before `createSecurityHeaders` builds it, into `reportOnly` too where the app states
  one, and duplicates collapse. An entry that is not a serialized https origin throws at registration
  ([`ROUTING_AND_MIDDLEWARE.md`](docs/ROUTING_AND_MIDDLEWARE.md) §3e).
- **`registerAuthRelying` takes `onFailure`, so a failed sign-in callback renders in the app's own page.** The hook receives an
  `AuthRelyingFailure`, a `400` or `503` with an `AuthRelyingFailureReason`: `missing-params`, `unknown-state`, `state-mismatch`,
  `issuer-mismatch`, `invalid-grant` or `unavailable`, and is typed `AuthRelyingFailureHook`. forge keeps its own status and sets
  `cache-control: no-store` on what the hook returns, and returning `undefined` keeps the plain-text answer. A popup-mode callback fails
  through the same hook ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2d).
- **`markAuthDeletionGapReconciled(db, oldest)` in `@y-core/forge/auth/relying` moves the deletion cursor to `oldest - 1` after a `gap`**, so an app
  recovers without raw SQL on `auth_deletion_cursor`. It moves the cursor only forward and answers `ok(true)` when it moved, `ok(false)` when it
  already stood there or further, and an `AuthStoreError` for an invalid `oldest` or a failed write. It runs no reconcile
  ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §7).
- **The auth host's sign-in, sign-up, verify and enrollment pages name the registered app a sign-in continues to.** `AuthWebOptions.journey`
  (`AuthJourneyOptions`, resolving to an `AuthJourneyClient`) hands its name to those views as `appName` through `AuthJourneyProps`, and they
  render "Continue to {name}" in their header. `createAuthIssuerJourney` in `@y-core/forge/auth/issuer`, built from `AuthIssuerJourneyOptions`,
  names a client only for the issuer's own `/authorize` with an enabled client and an exact `redirect_uri`, and nothing otherwise. It reads once
  per rendered page that carries a return-to, a refused submission's re-render included, with at most one primary-key read, none when a
  submission redirects, and none without `journey`; a failed read names nothing and is logged to `AuthIssuerJourneyOptions.logger`. The page
  adds the client's origin to its `form-action`, so the sign-in's last redirect reaches the app. An access-denied override names the app
  through `AuthIssuerDeniedViewProps.clientName` ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2c, §10).
- **The auth host's account and access-denied pages link back to a registered app.** `AuthJourneyOptions.resolveReturn`, required, turns a
  `client` id into an `AuthReturnLink` (`name`, `href`), and `createAuthIssuerJourney` implements it: an enabled client links to the origin of
  its first registered redirect URI, and an unknown or disabled client, a failed read (logged) or an origin that is not https links nowhere.
  `resolveAuthReturn(c, options)` in `@y-core/forge/auth/web` reads only on a `GET` carrying exactly one well-formed `client`, with one
  primary-key read, and `AuthReturnToApp` (`AuthReturnToAppProps`) renders "Return to {name}", or nothing for `null` or a non-https-origin `href`; the query value is
  never echoed. The access-denied page renders the same link from
  `AuthIssuerDeniedViewProps.returnTo`, whatever `redirect_uri` the request named. The link is navigation and adds nothing to `form-action`
  ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2e, §10).
- **`cc-prereview` reads a finished change before its first handoff and returns its findings to the author.** It is read-only, runs
  `warden-review` with the reviewer's one-pass and class-sweep rules, holds no ledger tool and gives no verdict (`AGENT_WORKFLOW.md` §5a).
  `warden sync` writes it into `.claude/agents/`; name it in your `CLAUDE.md`, beside the other agents, or `warden sync --check` fails.
- **`forge cf secret delete NAME --env X | --remote` removes a declared optional secret from a deployed Worker**, so an operator retires a
  one-time value such as a bootstrap code without dropping to `wrangler secret delete`. `forge cf secret status` then reports it `optional
  absent`. It refuses a required secret and a declared root's slot, sends an undeclared name to the `forge cf sync --prune` or `--prune-key`
  command that owns it, and refuses under
  `IS_SANDBOX=1`; a name the Worker does not hold is a no-op ([`src/tooling/cf/README.md`](src/tooling/cf/README.md)).
- **`createChangelogCoverageStep` in `@y-core/forge/tooling/gate` fails a public change `[Unreleased]` does not name.** It compares the
  `exports` keys and each barrel's names at `HEAD` with the working tree's, and fails each subpath, and each name added to or removed from a
  subpath, that the `[Unreleased]` body does not mention; a tree whose surface matches `HEAD` passes. `checkChangelogCoverage`,
  `parsePublicSurface`, `findSurfaceChanges` and `validateChangelogCoverage` are its layers, typed by `ChangelogCoverageCheckOptions`,
  `PublicSurface` and `SurfaceChange` ([`BUILD_TOOLING.md`](docs/BUILD_TOOLING.md) §2e).
- **`createDocSymbolsStep` fails a verb-prefixed symbol a document cites that nothing exports or declares.** It reads the inline code spans
  of the docs you list and the `[Unreleased]` body, and a bare identifier that opens with a verb of `DOC_SYMBOL_VERBS` has to resolve to a
  barrel export, a fence of the same document, a source declaration, a name the newest release tag exported, or an entry of `documentedNonExports`.
  `checkDocSymbols`, `parseDocCode`, `findDocSymbolCitations`, `findFenceDeclarations`, `findSourceDeclarations` and `validateDocSymbols` are
  its layers, typed by `DocSymbolsCheckOptions` and `DocSymbolCitation` ([`TEST_RUNNERS.md`](docs/TEST_RUNNERS.md) §6).
- **`collectExportOwners` and `findBarrelTarget` in `@y-core/forge/tooling/gate` read an `exports` map's barrels.** The first maps each
  consumer-importable name to the keys that export it, through a reader you pass, so it reads a barrel at a commit as readily as on disk; the
  second picks the TypeScript module an entry resolves to.
- **`@y-core/forge/services/mail` sends email from a Worker behind one `MailTransport` contract.** `createCloudflareEmailTransport` sends
  through a Cloudflare Email Service `send_email` binding and `createMailChannelsTransport` posts to MailChannels. Each answers a `Result`
  whose `MailDeliveryError.failure` (`invalid`, `rejected`, `unavailable` or `unknown`) says whether a retry is safe, and logs no address or
  content. A message is checked before sending against `MAIL_LIMITS` and the header-injection rules. `sendMailToEach` sends each `to` address
  its own copy and reports failures by index, and `createMailChannelsConfigSchema` validates MailChannels' settings as a required config group
  ([`src/services/mail/README.md`](src/services/mail/README.md)).
- **`createMailAuthNotifier` in `@y-core/forge/auth` is an `AuthNotifier` over a `MailTransport`.** It mails every code, link and security
  notice as plain text in forge's copy, in the `timeZone` you name; `copy` replaces the text and `render` adds your html. A failed send
  answers `AuthStoreError("unavailable", "notifier.send")` ([`src/auth/README.md`](src/auth/README.md)).
- **`@y-core/forge/services/mail/dev`, a dev-only subpath, holds `createLoggingMailTransport` and `createRecordingMailTransport`.** The first
  writes each message to the log, in full only in an armed build; the second keeps each message for a test to assert on. A Worker bundled
  without `forge-dev` cannot resolve it ([`NAMESPACES.md`](docs/NAMESPACES.md) §5o).
- **An app in central mode can sign in through a popup while its page stays in place.** `defineAuthRelyingRoutes` mounts
  `GET /signin/popup` beside `GET /signin`, and its sign-in's callback answers a page that signals the opener over a same-origin
  `BroadcastChannel` instead of redirecting. `@y-core/forge/auth/client` registers the `auth-signin-popup` scope, whose contract
  (`SIGNIN_POPUP`, `SIGNIN_POPUP_SCOPE`, `SIGNIN_POPUP_PATH_ATTR`, `SIGNIN_POPUP_CHANNEL`, `SIGNIN_POPUP_SIGNED_IN`,
  `SIGNIN_POPUP_OUTCOME_EVENT`, and the event's `SigninPopupOutcomeDetail` over `SigninPopupOutcome`) `@y-core/forge/auth` exports. The app
  hand-renders a trigger link and a `<dialog>`; the controller holds the page under the dialog, dispatches `auth-signin-popup:outcome`,
  reloads on `signed-in` unless the app prevents it, and falls back to the full-page sign-in when the browser blocks the popup. The auth host is unchanged (`AUTH_CENTRAL.md` §2a).
- **A provided secret can be declared `optional: true`, so an app can retire it without undeclaring it.** `secret("NAME")` resolves to
  `T | undefined`: an unset or `""` binding resolves to `undefined`, and a value that is set still runs the declared `schema`.
  `listSecretBindingNames` returns the name under a new `optional` list and keeps it out of `required`. `validate-secrets-config` accepts it
  absent from a deployed block's `secrets.required`, and reports it there as the new `optional-required` problem, because a deploy would fail
  once the secret is deleted; `forge cf sync --commit` drops it. `env.dev`, which nothing deploys, lists it after the required names, because
  wrangler binds no other secret from `forge cf dev`'s environment. `forge cf gen env` types it `v.optional(…)` from the declaration beside the
  wrangler config. `forge cf dev` starts without a local value for it, `SecretFixtures` and `checkSecretFixtures` do not demand one, and
  `forge cf secret status` shows it absent as the settled state `optional-absent`. `forge cf sync` reports a deployed Worker without it as in
  sync, naming no step to set it. A deployed one is never stale, and `--prune` refuses it, as it does any declared name. The `SecretsPlanRow` of
  a provided secret gains `optional` (`src/config/README.md`). Separately, `SecretStatusState` gains `unbound`: a value set locally that the
  block `forge cf dev` serves does not list in `secrets.required`, so wrangler would not bind it, and `forge cf dev` refuses to start on it.
- **`validate-test-imports`, `validate-constant-casing` and `validate-fake-names`**, published from `@y-core/forge/tooling/gate` as
  `checkTestImports`, `checkConstantCasing` and `checkFakeNames` with their `create*Step` builders, and run on forge's own tree. The first
  fails a spec that takes a re-exported name through a `mod` or `index` barrel other than its own; the second fails a module-level
  SCREAMING_SNAKE `const` holding a function or a value built by a call; the third fails a fake, mock or stub factory in a spec or fixture
  not named `createFake*`. No preset runs them.
- **`forge cf apply` runs a production deployment as one command**: `forge cf secret status --remote --check`, `forge cf sync --commit`,
  `forge cf sync zone --commit`, `forge db migrate --target remote --yes` and `forge cf deploy`, in that order, each through its verb's runner.
  It takes no `--env`, refuses a set `CLOUDFLARE_ENV`, and its sync step writes the top-level Worker's secrets alone. Without `--commit` it
  prints one combined plan and exits 1 where `--commit` would stop; `--json` prints that plan as one document. `--commit` runs only inside
  Workers Builds, judges the bundle before the migrate step, and stops at the first step that fails. The zone, secrets and migrate steps are
  skipped without a `zone`, a secrets declaration or a D1 database. `createCfCommands({ migrate })` takes the migrate step from `tooling/db`;
  without one, the migrate step fails a config that declares a D1 database rather than deploy past it (`CLOUDFLARE_TOOLING.md` §1b,
  `src/tooling/cf/README.md` "Running the checks in the deploy pipeline").
- **`AuthCsrfHeaderProps` (`auth/web`) carries the `csrfHeader` field every auth form's props share**, so the field and its gloss are stated
  once; each view prop type that took `csrfHeader` now extends it, with the same optional field.
- **`ui/contracts` publishes the `data-slot` names its client and server halves share:** `NUMBER_FIELD_STEPPER_SLOTS`, `TOAST_SLOTS`
  (container, body, close) and `SLIDER_OUTPUT_SLOT`. `NumberField`, `Toast` and `Slider` render them, and their controllers find them, through these constants.
- **`@y-core/forge/auth/issuer` and `@y-core/forge/auth/relying`, the two halves of central auth** (`docs/AUTH_CENTRAL.md` §1). The issuer
  subpath ships the client, grant, one-time code, child-session and tombstone stores (`createAuthClientStore`, `createAuthClientGrantStore`,
  `createAuthCodeStore`, `createAuthClientSessionStore`, `createAuthUserTombstoneStore`) and the client core they rest on: exact redirect-URI
  matching, PKCE `S256` verification, two-slot client secrets and the `/authorize` query schema. A child session resolves only for its own
  client, under a live parent session, an enabled client and a held grant. `createAuthClientSessionStore` requires both bounds it
  holds parents to, `absoluteLifetimeMs` and `idleTimeoutMs`, and `createAuthBackChannelService` passes the resolver's own; a code lives
  `AUTH_CODE_TTL_SECONDS`, which a hand-built `AuthCodeStore` holds its codes to. The relying subpath ships `generatePkceVerifier` and
  `derivePkceChallenge`. Their routes follow; an embedded app imports neither.
- **`@y-core/forge/auth/issuer` mounts the auth host's two channels.** `defineAuthIssuerRoutes`, `createAuthIssuerGuards` and
  `registerAuthIssuer` serve `/authorize` behind `requireAuth`, `requireEnrollment` and a per-IP limit (`createAuthIssuerGuards` takes `auth`,
  `enrollment` and `web` as `createAuthGuards` does), so an account owing a second-factor enrollment enrolls on the auth host and returns to the
  same `/authorize` request before any code is issued. An exact registered `redirect_uri`, PKCE `S256` and a held grant earn a one-time
  60 s code with `state` and `iss`, the `iss` taken from `AuthIssuerOptions.publicOrigin`, a string or `(c) => string` checked as an app's
  `publicOrigin` is, or from the request's origin without it, so an auth host behind a proxy sends the origin its apps state
  ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2). `max_age` asks for a step-up first, a missing grant gets an access-denied page, and a bad
  request renders locally without redirecting. `/signout` deletes the parent session and every app's child session, and returns only to an
  exact registered post-logout URI. `createAuthBackChannelService` takes the resolver `createAuthRequestServices` returns as `services`, so it holds a parent session to the auth host's own idle and absolute bounds, and serves `token`, `resolve`, `revoke`,
  `deletions` and `userExists` over Workers RPC: the host's own `WorkerEntrypoint`, which declares no `fetch`, delegates each method to it, so nothing
  reaches the back channel over HTTP. Each call carries the app's client id and secret, checked against the current slot then the
  previous, has its input read through a schema, and answers a result with a stable error code rather than throwing. Authorization codes
  are stored only as their SHA-256.
- **`@y-core/forge/auth/relying` signs an app in through the auth host.** `createAuthRelyingServices` plugs into the embedded guards and
  resolves each session over the `AUTH` service binding's RPC methods, typed as `AuthBackChannelBinding`: live by default, `cacheMs` up
  to 30 s, and 503 when the auth host fails, refuses the client, answers a result that does not parse, or does not settle within
  `timeoutMs` (5 s by default). An app's `isAdmin` is its grant's `admin` role, and `authGrantCtx` carries the role for
  `requireClientRole`. `defineAuthRelyingRoutes`, `createAuthRelyingGuards` and `registerAuthRelying` mount sign-in (state and
  PKCE in a `__Host-` cookie), the callback (checks `state` and `iss`, mints the app's own session token and redeems the code with its hash),
  step-up (`max_age` from the app's window) and sign-out (revokes the app's session, optionally the whole browser at the auth host).
  `createAuthRelyingGuards` takes the same `services`, required as `AuthRelyingGuardOptions.services`, and lists their `issuer` in every page's
  `form-action`; the auth host's sign-out confirm page lists the post-logout URI's origin. Chromium and WebKit check every redirect after a form
  against the submitting page's policy, so a global sign-out, and a form to a `requireAuth` route with no session or a step-up owed, reach the
  auth host. The sign-in and guarded-submission chains are pinned in Chromium, Firefox and WebKit; the global sign-out round trip is pinned in
  Chromium and Firefox only, as Playwright's WebKit closes the context on the confirm page's cross-origin 303
  (`docs/AUTH_CENTRAL.md` §10).
  `AuthRelyingOptions.issuer` states the auth host's https origin once: `createAuthRelyingServices` throws on any other value and exposes it
  as `AuthRelyingServices.issuer`. `registerAuthRelying` takes the `services` the guards read and nothing that repeats them: it sends a sign-in
  to their `issuer`, checks a callback's `iss` against it, calls the auth host over their `client` (binding, client id and secret), and a
  sign-out or re-sign-in evicts the session it revoked from their cache. Its `publicOrigin`, a string or `(c) => string`, is the https origin
  every redirect URI it sends the auth host is built on: the sign-in, popup and step-up callbacks, the code's redemption and a global
  sign-out's `post_logout_redirect_uri`, so an app behind a proxy or a custom route sends the one its client registered. Without it the
  request's origin is used.
  `syncAuthDeletions` pages the auth host's deletion feed from a cron and advances its cursor only after the app's handler succeeds; a
  cursor below the oldest tombstone the feed still holds fails at `gap`, carrying `oldest`, rather than report caught up past purged deletions,
  and the app recovers with a full reconcile through `checkAuthUserExists`, which answers `false` only on the auth host's word and an
  `AuthBackChannelFailure` for an outage, a refusal or an unreadable answer (`docs/AUTH_CENTRAL.md` §7). Central
  mode is opt-in: an embedded app changes nothing, and an app adopting it follows `docs/AUTH_MOUNTING.md` §9b.
- **Auth-host admin pages for apps and their access.** `defineAuthIssuerAdminRoutes`, `createAuthIssuerAdminGuards` and
  `registerAuthIssuerAdmin` (from `@y-core/forge/auth/issuer`) mount, beside the embedded admin map and behind the same `requireAdmin` and
  fresh step-up: register an app (its secret shown once), edit its return addresses, rotate and retire its secret (a new secret is refused while the previous one still works), disable
  and enable it,
  and grant a user access by email, change the role or revoke it. Disabling an app deletes every session it holds, so enabling it again
  revives none.
- **The auth host's issuer pages take your markup.** `AuthIssuerOptions.views` (`AuthIssuerViews`, keyed by `AuthIssuerViewProps`)
  replaces the `refused` and `denied` pages of the front channel, and `AuthIssuerAdminOptions.views` (`AuthIssuerAdminViews`, keyed by
  `AuthIssuerAdminViewProps`) replaces the `clients`, `clientNew`, `clientSecret`, `client`, `members` and `userGrants` admin pages. Each
  entry receives exactly the props forge's own view does, and forge keeps the status, title and headers. The props are now exported from
  `@y-core/forge/auth/issuer`: `AuthIssuerRefusal`, `AuthIssuerRefusedViewProps`, `AuthIssuerDeniedViewProps`, `AuthIssuerAdminIcon`,
  `AuthIssuerClientSummary`, `AuthIssuerClientEditFields`, `AuthIssuerClientFields`, `AuthIssuerFieldError`, `AuthIssuerClientsViewProps`,
  `AuthIssuerClientNewViewProps`, `AuthIssuerClientSecretViewProps`, `AuthIssuerClientTokens`, `AuthIssuerClientViewProps`,
  `AuthIssuerMember`, `AuthIssuerMembersViewProps`, `AuthIssuerUserGrantRow` and `AuthIssuerUserGrantsViewProps`. An admin view is shown
  an app as an `AuthIssuerClientSummary` (id, slug, name, `disabledAt`, `access`), never its secret hashes, and the app page reads
  `previousSecretLive` rather than the previous hash.
- **`forge auth client add|update|rotate|disable`** registers an app on the auth host's D1, locally or with `--target remote`, and sets the app's
  client secret through `forge cf secret set` without ever printing it; `rotate` keeps the previous secret valid until
  `rotate --retire-previous`, and that and `disable` ask first. It and the admin pages check one set of registration rules: a slug of lowercase letters, digits and
  inner hyphens up to 64 characters, a name up to 100, and at most 10 exact https URIs of up to 2048 characters per list. `update` replaces a
  client's redirect and post-logout URIs as a pair, its `--policy` and `--default-role`, or both, keeping its id and secret.
- **An app admits by invitation or anyone signed in.** `auth_clients` gains `access_policy` (`'invite'`, the default, or `'open'`) and
  `default_role`, which an open client must hold; run `forge db migrate compose` to pick the columns up. An `AuthClient` and an
  `AuthClientInput` carry `access` (`AuthClientAccess`, over `ClientAccessPolicy`), and `AuthClientStore.setAccess` replaces it. On an open
  client, `/authorize` admits an account holding no grant in the default role through `AuthClientGrantStore.grantOpenDefault`, so
  `AuthIssuerStores.grants` now picks `find` and `grantOpenDefault`. The new `AuthClientGrantStore.ensure` stays the generic insert-if-absent:
  it inserts a grant unless one is held and reads it back in one batch (`AuthClientGrantEnsured`). The default role is held to `isClientRole` (at most `CLIENT_ROLE_MAX` characters), as a granted role is. The admin
  app page and the registration form set who can sign in, and `forge auth client add` takes `--policy open|invite` and `--default-role`,
  refusing `open` without a role. Removing an account's grant on an open client is undone at its next sign-in; to keep one person out,
  make the app invite only ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2b).
- **`AuthClientGrantStore.grantOpenDefault(member, at)` grants an open client's default role only while the client is still open and
  enabled**, reading the policy, the disabled state and the role inside its own insert and reading the grant back in the same batch, or
  answering `null`. A switch to invite, a disable or a role change that lands while an `/authorize` request is in flight now wins over it, so
  that request renders the access-denied page instead of writing a lasting grant on an invite-only client
  ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §2b).
- **Every client and grant write records a client event.** `auth/issuer/schema.sql` gains `auth_client_events`; run
  `forge db migrate compose` to pick it up. Every `AuthClientStore` and `AuthClientGrantStore` write (`create`, `setUris`, `rotateSecret`,
  `retirePreviousSecret`, `setDisabled`, `setAccess`, `put`, `ensure` and `revoke`) takes a `stamp: AuthClientWriteStamp` of
  `{ at, adminId }` in place of `at`, and records an `AuthClientEvent` (`AuthClientEventAction`) in its own batch where it changed a row.
  `createAuthClientEventStore` reads them as an `AuthClientEventStore`, `AuthIssuerAdminStores.events` takes it, and the admin app page shows
  a History block of `AuthIssuerClientHistoryEntry` rows. `purgeAuthClientEvents` deletes them on the security events' terms
  (`AuthClientEventPurgeOptions`, `AuthClientEventPurgeReport`) ([`AUTH_CENTRAL.md`](docs/AUTH_CENTRAL.md) §11).
- **`forge db lint` refuses a foreign key to an `auth_` table in an app that composes `@y-core/forge/auth/relying/schema.sql`**
  (`auth-key-without-auth-schema`): keep a plain `user_id` and remove a deleted user's rows in `syncAuthDeletions`. It lints the pending
  chain's net effect, so a key whose table a later pending migration drops, as the embedded-to-central switch does, passes.
- **`serveWorker` starts companion Workers with `with`**, each with its own config, fixtures, `secrets` and `vars`, in the same harness, and
  `ServedWorker.setVars` sets vars by Worker name, so a suite tests an app against a real auth host over a service binding. Every companion
  is served over the primary's `protocol`, so each Worker sees one scheme on every request, after a reload too. A fake that builds a whole
  `ServedWorker` adds `setVars`.
- **`serveWorker` serves https with `protocol: "https"`**, on miniflare's own certificate for `localhost` and `127.0.0.1`, so a browser
  journey whose session rides a `Secure` or `__Host-` cookie runs on WebKit, which keeps no `Secure` cookie on `http://localhost`. `origin` and
  `SITE_ORIGIN` are https. Node's `fetch` refuses the certificate: reach the Worker through `harness.fetch`, and set Playwright's
  `ignoreHTTPSErrors: true`. Unset, the harness serves plain http as before.
- **Every deleted account leaves a tombstone.** The table `auth_user_tombstones` and the trigger `auth_users_tombstone` in
  `@y-core/forge/auth/schema.sql` record its `user_id` and the time in a feed ordered by `seq`. `purgeAuthEphemera` sweeps tombstones older than
  90 days (`AUTH_USER_TOMBSTONE_TTL_MS`), but never the newest one, so a tombstone's `seq` is never reissued below a reader's cursor. The
  back channel's `deletions` answer carries `oldest`, the lowest `seq` still held, and `AuthUserTombstoneStore` reads it with `oldestSeq()`.
- **Central-auth schemas `@y-core/forge/auth/issuer/schema.sql` and `@y-core/forge/auth/relying/schema.sql`.** The auth host composes the
  issuer schema after `@y-core/forge/auth/schema.sql` for its clients, grants and per-app child sessions; a central-mode app composes only the
  relying schema, its deletion-feed cursor. `ForgeSchemaName` names both, as `"auth/issuer"` and `"auth/relying"`. An embedded app composes
  neither.
- **`deriveUuidv7Floor(ms)` from `@y-core/forge/storage/db`** answers the least UUIDv7, as raw bytes, minted at or after a Unix millisecond,
  so `id < deriveUuidv7Floor(ms)` selects the rows minted before it through the primary key.
- **`forge cf secret status` reports each declared secret's state and next step, never a value.** Locally it lists each secret's local state,
  with `--json`, and exits `1` while a step remains; its states include `tracked` and `unignored`, and a provided secret may declare `host`,
  which it names in an egress step. With `--env X` or `--remote` it reports a deployed Worker's secrets, a named environment's or the top
  level's, with the ordered commands that make it ready to deploy. It needs a Workers Scripts Read token, never prints a value, and exits `1` while a row other
  than `ok`, `unverified` or `stale` remains; under `--check` it exits `1` only on a missing or invalid provided value.
- **`forge cf secret set NAME` sets a provided secret from stdin**, typed with no echo or piped, after checking it against its declaration and
  refusing its committed fixture. Without a target it writes `.forge/secrets/provided.json`, and refuses before it prompts while `.forge`,
  `.forge/secrets` or the file is a symbolic link, or while git could commit the file. With `--env X` or `--remote` it writes that deployed Worker alone, drafting it first when it does
  not exist, and is refused under `IS_SANDBOX=1`. It refuses a Cloudflare Turnstile testing secret for a deployed Worker other than
  `env.dev`'s.
- **`forge cf secret set {ROOT}_A --adopt` carries one existing key into an absent root slot**, so values sealed, signed or pseudonymized under
  an old `*_KEY_RING` still open. It reads the key from stdin and writes `.forge/secrets/generated.json`, or the Worker `--env X` or `--remote`
  names. It refuses a slot the target holds, checking before the prompt and, on a Worker, again just before the write. It also refuses a key
  ring, a key that fails the slot check, a committed fixture's value, and a local key equal to the other slot. Rule
  `forge-cf-adopt-absent-slot-only` is added (`src/tooling/cf/README.md` "Carrying an existing key into a slot").
- **`forge cf secret rotate ROOT` rotates a key root without reading a value.** With `--env X` or `--remote` it writes a fresh value to the
  slot the deployed `{ROOT}_ACTIVE` does not name, in one write, and flips the selector in `wrangler.jsonc` for the next deploy. It needs a
  Workers Scripts Edit token and is refused under `IS_SANDBOX=1`. It first checks the root's guards from the deployed flip, read from
  Cloudflare's deployment history, and refuses while an earlier flip is not deployed or a deployment's creation time is not a time. `--force`
  overrides an unmet `ttl` guard only. With no target it regenerates the inactive slot in `.forge/secrets/generated.json` and flips `env.dev`'s
  selector alone, refusing a config with no `env.dev`, and checks no guard. `--check` reports each root's age since its deployed flip with a
  Workers Scripts Read token, and exits `1` past the root's `maxAgeMs`, one year by default. An age read past deleted history, or from a history
  showing no flip, is a lower bound and is marked `≥`. Rules `forge-cf-rotate-writes-inactive-slot`, `forge-cf-rotate-one-pending`,
  `forge-cf-rotate-force-ttl-only`, `forge-cf-rotate-check-max-age` and `forge-cf-secret-writes-not-in-workspace` are added
  (`src/tooling/cf/README.md` "Rotating a key root", `CRYPTOGRAPHY.md` §7c).
- **`readSecretInput` restores the terminal on `SIGTERM` and `SIGHUP`**, then re-raises the signal, and drops control bytes and escape
  sequences from the value.
- **Exports:** `loadFixtureEnv`, `loadSecretFixtures`, `createSecretCommand` and the types `StraySecretFile` (a union on `reason`), `SecretsPlan`,
  `SecretsPlanRow`, `SecretsTarget`, `SecretsHandlerOptions`, and `SecretCommandDeps` (`tooling/cf`);
  `readSecretInput` and the types `SecretInputOptions` and `SecretInputSignals` (`tooling/cli`); `readTestServer` and the type `TestServer`
  (`tooling/playwright`); `listSecretBindingNames`, `assessSecretValues` and `GuardAssertions` (`config`). `createSecretCommand` takes
  `SecretCommandDeps`, which takes an optional `now`; `SecretStatusReport` carries `target`, `steps` and `blocking`; and `SecretInputOptions`
  takes an optional `signals`.
- **An optional `.forge/settings.json` overrides either `forge cf dev` profile**, in the sections `dev` and `tests`, by `env`, `port`, `ip`,
  `liveReload`, `persistTo`, `origin`, `with` (other Workers' configs, served unarmed) and `vars`. Forge refuses an unknown key, a value of the
  wrong type, and a var that a declared secret, slot or selector, a served `secrets.required` entry or `SITE_ORIGIN` owns, naming the key and
  never the value. `origin` is the public https origin `forge cf dev` passes as `SITE_ORIGIN` where a proxy or tunnel serves the app, so links,
  the passkey rpId and `Origin` checks name the origin the browser uses while wrangler still listens on `ip` and `port`. It defaults to the
  served `https://ip:port`, and a value with another scheme, a path, a query, a fragment or userinfo is refused. `readTestServer()` in
  `@y-core/forge/tooling/playwright` returns the `tests` profile's `command`, its origin as `baseURL` and the port served on as `port`, from the
  same defaults and settings (`src/tooling/cf/README.md` "Overriding a profile in `.forge/settings.json`"). `forge cf dev --ip`, `--port` and
  `--origin` override the served profile for one run, over its section and the default, deriving the origin from the effective address when none
  is given; forge refuses `dev` and `tests` on one port, naming where each port came from (`src/tooling/cf/README.md` "Overriding the address for
  one run").
- **`createSharedSecretCheck(name, secret)` in `@y-core/forge/security`** builds an access check admitting a request whose `name` header equals
  `secret(env)`, compared in constant time. A secret failing `SECURITY_HARDENING.md` §8's strength rule throws on the request that checks it
  (`src/security/README.md` "Admitting an uptime monitor with a shared secret").
- **Administrators can clear an authenticator-app or email-code lock without the full reset.** `AdminUserStore.clearLocks(id, at, adminId)`
  and `AdminUserService.clearLocks` clear `failed_total` and `locked_at` on the user's locked authenticator-app factor and locked emailed codes
  in one batch, record one `locks-cleared` event naming the administrator only where something was locked, and answer `changed`, `unchanged`
  or `not-found`. Every factor, passkey, recovery code and session is kept. `defineAdminRoutes` gains `users.clearLocks`
  (`POST /users/:id/factors/unlock`) in `admin.users`, behind `require-fresh-step-up`, and `registerAdmin` mounts it. `createAdminUserActions`
  gains `clearLocks`, which tells the account holder and refuses the administrator's own account with 409 `self`. The admin factors page of
  another account renders the control (`AuthFactorsViewProps.clearLocks`) (`docs/AUTH_FLOWS.md` §9e).
- **`defineSecrets` and `secret()` (`config`) declare an app's secrets and read them.** A key root's `secret("APP_KEY")` returns
  `[active, inactive]`, the pair `importKeyRing` and `importAuthKeyRing` take, now typed `readonly [string, ...string[]]`. It refuses a missing
  slot, a bad selector, equal slots, and a slot that is not one hex key of at least 64 characters carrying at least eight distinct byte values.
  A root lists its rotation `guards`: `ttl`, `at-rest` with an optional `swept` map and `pseudonym` with an optional `reindexed` map, each map
  keyed by a deployed Worker's script name with the ISO-8601 instant, with a zone, at which the app finished its sweep or re-index there
  (`src/config/README.md` "Declaring your secrets"). A `ttl` guard's longest lifetime may be at most eleven twelfths of the root's `maxAgeMs`,
  leaving the last twelfth to rotate in without `--force` ([`CRYPTOGRAPHY.md`](docs/CRYPTOGRAPHY.md) §7c).
- **An authenticator app locks after `AUTH_FACTOR_GUESS_CEILING` (30) guesses without a success.** The count spans lockout windows. Only an
  accepted code, a replacement, a step-up by passkey or recovery code, or the administrator's clear-lock or reset clears it. The first guess
  refused at the ceiling locks the factor, records one `factor-locked` security event and sends the account holder a `security-event` notice.
  While the factor is locked every code is refused, a correct one too. The verify page passes over a locked authenticator app for another held
  second factor; asked for by `?factor=`, or held as the only one, it renders the `locked` notice on the `GET`, beside the other choices. A
  submitted code answers 422 with the `AuthSigninNotice` `locked`, and no `Retry-After`, and a verify page whose factor read fails answers 503.
  Recovery codes pass `ceiling: null` and never lock (`docs/AUTH_FLOWS.md` §9a).
- **An account's emailed codes lock after `AUTH_OTP_GUESS_CEILING` (30) guesses without a correct one.** `auth_otp_budget` holds the count in
  `failed_total` and the lock in `locked_at`. The count spans guess windows and new codes. Only a correct code, the unlock link or the
  administrator's clear-lock or reset clears it; `discard` does not. The first guess refused at the ceiling locks the codes, records one
  `otp-locked` security event, and mails the `AuthMessage` kind `otp-unlock`, whose single-use link lasts `AUTH_OTP_UNLOCK_TTL_MS` (1 h). While
  the codes are locked, every guess is refused, a correct one too, and a sign-in or step-up request mails the link again under the cooldown and
  issues no code; its page is unchanged. The link opens the `defineAuthRoutes` routes `unlock` (`GET /unlock?token=…`, so the request log's
  `path` never holds the token) and `unlockSubmit` (`POST /unlock`), which `registerAuth` mounts; the `POST` clears the lock, records `locks-cleared`, signs nobody in and lands on sign-in. On a
  step-up, verify answers 422 with a notice specific to emailed codes.
- **A code accepted after at least the factor's `maxAttempts` wrong ones since its last success records one `factor-guesses` security event,
  and sends the account holder a `security-event` notice that counts them.** This covers an authenticator-app code, an emailed code, and a
  passkey step-up or a spent recovery code that clears the authenticator app's count, which those two measure against its default
  `maxAttempts` (`docs/AUTH_FLOWS.md` §7, §8). Fewer wrong codes record nothing, the count still resets on the success, and the event row holds
  no count.
- **`createCommentBudgetStep` takes a `baseline`**: a JSON file of how many `//` summaries on unexported helpers each file may still carry. A file
  over its entry fails, and the step's fixer writes the measured counts, never raising one. `CONFIG_STATE_FILES` lists
  `config/comment-budget-baseline.json`, so `validate-config-files` accepts it at that path.
- **`@y-core/forge/render/pdf/jsx-dev-runtime`**, so a `.tsx` file whose pragma names `render/pdf` builds under the development JSX
  transform (`react-jsxdev`), which v0.8.4 failed with module-not-found.
- **`fetchURL`, `buildFonts` and `buildSprites` take a `fetch` option** (`tooling/assets`), the global `fetch` by default, so a caller or a
  test hands the download its own.
- **`escapeControls` is published from `tooling/term`**, for passing outside text into a grid cell after `stripAnsi`
  (`src/tooling/term/README.md` "Gotchas").

- **`createSyncZoneCommand` takes `ZoneCommandDeps`** (`cwd`, `fetch`, `env`, each the process's own by default), as `createSecretCommand`
  takes `SecretCommandDeps`, and prints through the CLI context's output.
- **`forge/icon-shape-no-size`** in `@y-core/forge/tooling/lint` reports a `size-` or padding class beside `shape="icon"`, whatever line each
  attribute is on (`UI_SSR_COMPONENTS.md` §3c). Like every plugin rule, it is off until named.
- **`TURNSTILE_ATTRS`, `TURNSTILE_LOAD_ON_FOCUS` and `TURNSTILE_CHALLENGE_ON_SUBMIT`** in `@y-core/forge/ui/contracts` name the
  `data-*` attribute each `Turnstile` prop is written to and the two deferring values; `Turnstile` and `mountTurnstile` both read them, so the
  two halves cannot drift.
- **`enableLocalOrigins(env, origins)` in `@y-core/forge/tooling/playwright`** lets a remote-browser run reach several Workers served in the
  client container, each on its own `https://*.localhost:<port>` origin. It returns `connectOptions` and `compat` exposing `<loopback>`, and a
  `webServer` entry per origin, refusing an origin that is not a serialized https `localhost` or `*.localhost` origin with a port, or that repeats
  a host or a port. Called at the config's top level, it maps `localhost` and `*.localhost` to loopback in Node's lookup, where Playwright's
  tunnel resolves them. **Exports:** `enableLocalOrigins` and the types
  `LocalOrigin`, `LocalWebServer` and `LocalOriginNetwork` (`tooling/playwright`; `src/tooling/playwright/README.md` "Serving several Workers
  on their own hosts", `TEST_RUNNERS.md` §1h).
- **A dev mailbox in `@y-core/forge/services/mail/dev`** lets an integration suite read a sent message over HTTP instead of scraping the log.
  `createDevMailbox({ capacity })` keeps the last 50 messages by default, newest first, and its `transport(inner)` records each message `inner`
  sends. `registerDevMailbox(app, mailbox, { token, path })` maps `GET /__dev/mail`, answering `{ messages: [{ to, subject, text, sentAt }] }`,
  filtered by `?to=`, with `Cache-Control: no-store`, only to a request bearing `Authorization: Bearer <token>` that matches the required
  `DevMailboxRouteOptions.token`, a dev secret the reading suite also knows, compared in constant time. A missing or wrong token, or an unset or
  empty configured one, answers the 404 an unmapped path gets, so a peer that reaches the dev server reads no sign-in code without it. Both halves act only in an armed build:
  unarmed, nothing is recorded and the path answers 404. **Exports:** `createDevMailbox`, `registerDevMailbox` and the types `DevMailbox`, `DevMailboxMessage`, `DevMailboxOptions` and
  `DevMailboxRouteOptions` (`services/mail/dev`; `src/services/mail/dev/README.md` "The dev mailbox", `NAMESPACES.md` §5o).
- **`forge db migrate --tests` and `forge db migrate status --tests` act on the local database `forge cf dev --tests` serves**: the tests
  profile's state directory, cleared when that server starts, so an integration run migrates the database its server reads and leaves the dev
  state alone. `SharedDbFlags.tests` carries it into `resolveDbContext`. It takes `--target local` only, and `--rehearse` and `--dump` refuse it
  (`DATABASE_MANAGEMENT.md` §2, `src/tooling/db/README.md` "Applying migrations").
- **`forge auth` provisions an integration run's state on the auth host from code.** `forge auth client add --tests` registers a client under a
  fixed `--id` with a secret piped in on stdin and set nowhere, and `forge auth client update --tests` edits it; `--id` is refused without
  `--tests`. `forge auth user add --tests` creates a verified account, an administrator with `--admin`, and with `--totp` a confirmed
  authenticator app whose base32 secret is piped in, sealed under the auth root of the committed `secrets.fixtures.ts`.
  `forge auth client grant <slug> <email> --role <role>` admits an account to a client in a role, or changes the role it holds. No secret is
  printed. `AuthClientInput.id` in `@y-core/forge/auth/issuer` registers a client under a given id rather than a fresh one
  (`src/tooling/auth/README.md` "Provisioning an integration run", "Granting a role").
- **`loadEmailChangeConfirm` and `createEmailChangeConfirmActions` in `@y-core/forge/auth/web` serve the page an email-change link opens.**
  The `GET` reads the link and spends nothing. The `POST` answers it once, parsed by `createAuthEmailChangeConfirmSchema`, and renders an
  `EmailChangeConfirmState`: `forwarded`, `moved`, `replaced` for a stale link, or `unusable`. `AuthPageState.emailChangeConfirm` carries that
  answer, and `AuthWebOptions.views.accountEmailChangeConfirm` replaces the page (`src/auth/README.md` "Completing an address change").
- **`createUnusedExportsStep` and `checkUnusedExports` in `@y-core/forge/tooling/gate` fail an export, value or type, that no other module
  imports**, directly, through a re-export chain, through the members a namespace import reads, or through a dynamic import.
  `UnusedExportsCheckOptions` names the `sources` to scan, the `exports` map whose entries count as fully used, the lint config and the `baseline`.
  Exports of an `@public` symbol, of a `.d.ts` or `GENERATED` module, of a module in a separate program, and a default the lint config's
  `import/no-default-export` lets stand are exempt. Any `export const <name> = define*(…)` of an imported helper, under the name derived from the
  helper (`defineStepsConfig` → `stepsConfig`), is exempt, whether or not a loader reads it. Another export a loader reads, such as `fixtures` in a
  secrets fixtures module, is not exempt: mark it `/* dead-code-allow: unused-export — <reason> */` when nothing imports it. A `baseline` holds the
  current backlog, and a name it holds that is used again fails. Once the file exists, the step's fixer only drops entries; with no file, it writes
  every unused export. `CONFIG_STATE_FILES` lists `config/unused-exports-baseline.json`, so `validate-config-files` accepts it at that path
  (`src/tooling/gate/README.md` "Gating unused exports", `FORGE_STRUCTURE.md` §11a).

### Changed

- **The review protocol spends fewer rounds without weakening a verdict** (`AGENT_WORKFLOW.md` §4b, §5a, §5b; `CODE_REVIEW.md` §4). `cc-reviewer`
  reads the whole scope once and sweeps each finding's class. A finding's severity decides the ledger action: a Critical or Major finding reopens
  only the task that holds it, while a Minor or Informational one is a nit, fixed before the commit as `CODE_REVIEW.md` §4 now labels both, and
  every task stays in review; a speculative observation is no longer a finding. Each task records `reviewed`, `reviewed-with-nits`, `examined` or
  `reopened`. **The tree hash is no longer written to the ledger**: the reviewer's verdict block and `cc-tester`'s report name it, and the session
  commits only when its `--reuse` run names the same tree. After the first round, `handoff` sends the scope `uncommitted since <hash>` and the
  reviewer reads only the delta, unless a bug it filed names a file the delta does not touch. It reads in full when the delta touches a governing
  document or over a third of the scope, or on the third delta in a row. A set commits only once every task of it is `reviewed` on the final tree,
  and a handoff holds one wave. `handoff` gains a pre-handoff checklist and a `cc-prereview` pass. Run `warden sync` to take the new agent and skill
  text.
- **`verify --fix` runs the formatter's fixer last**, wherever the table lists `format`, so a fixer that rewrites source after it no longer
  leaves its write unformatted.
- **Under `challenge="submit"`, Turnstile holds the pressed submitter with `aria-disabled` and `aria-busy`, no longer native `disabled`**, which
  dropped a keyboard reader's focus to the page. A second press of the held submitter is refused by `resume()`'s inert-click guard, and a press
  of another control rides the challenge in flight, as before. At v0.8.4 the submitter was natively disabled
  (`git show v0.8.4:src/ui/client/turnstile.ts`, line 244); a stylesheet keyed on `:disabled` for the hold keys on `[aria-disabled="true"]`.
- **`Carousel`'s strip is named `LABEL_DEFAULTS.carouselStrip` when `stripLabel` is absent, never the root's `label`**, so a named carousel no
  longer announces one name twice on the way in (`git show v0.8.4:src/ui/core/carousel.tsx`, line 54).
- **A `Menu.Group` takes its name from the `Menu.GroupLabel` it holds**: `aria-labelledby` the label's `id`, else `aria-label` its text, unless
  the group carries a name of its own.
- **`Pagination.Previous` and `Pagination.Next` hide their visible text from the accessible name**, which is the `label` alone, so a reader
  hears "Previous page" rather than "Prev Previous page".
- **`Field` names a control that has neither an `id` nor a `field` descriptor through its `name`**, so `<Field label><Input name /></Field>`
  is no longer unnamed.
- **A `Navbar` drawer's backdrop paints `var(--overlay)`**, which darkens the page in both schemes, where `bg-foreground/40` lightened it in
  the dark one; its panel takes the level-4 `shadow-lg` that `Drawer` carries.
- **`PRESENTATION_ATTRS` and `createPresentationAttrs` declare every styling hook only CSS reads**: `placement` (`data-placement`), `position`
  (`data-position`), `labelPlacement` (`data-label-placement`), `decoration` (`data-decoration`), `as` (`data-as`) and the `responsive` flag
  (`data-responsive`). `Indicator.Item`, `Stack`, `Toast.Container`, `Switch`, `Link`, `FormField.Legend` and `Field` emit them through the
  helper; the markup each renders is unchanged.
- **A `createBindingSchema` or `createBindingSetSchema` shape failure names the binding once**, and so does a contribution's binding under
  `applyMiddlewareChain`: `Invalid environment: LOGS_KV: must be a KV namespace binding`, where it read
  `LOGS_KV: LOGS_KV must be …`. Update a test that pins the old text.
- **The KV and object-store key errors no longer echo the key**, which may carry user data into a log: `KV key must not contain "||"`,
  `KV key must not start with "|"`, `Object key must not start with '/'`, `Object key must not contain '.' or '..' segments` and
  `UnsatisfiableRangeError`'s `Range not satisfiable`. `UnsatisfiableRangeError.key` still carries it.
- **The htmx success and error banners carry a soft `Alert`'s classes**, `rounded-box border-field` and the success or destructive tone
  surface, so they take the theme's radius where they set a fixed `rounded-2xl`. `fragment.test.ts` holds them equal to `Alert`'s.
- **A loading `Button` carries `data-disabled` beside the `aria-disabled` it already had**, as every other component writes the two halves
  together (`docs/STATE_ATTRIBUTES.md` §1b). A `[data-disabled]` style now also paints a busy button.
- **`Turnstile` renders no `data-load` at its `eager` default**, as it already renders no `data-challenge` or `data-appearance` at theirs.
  The controller reads a missing `data-load` as `eager`, so the widget loads as before.
- **The armed banner is the `//! forge:armed` line alone.** `forge cf deploy`, `forge cf upload`, `forge cf preview` and
  `validate-deploy-unarmed` no longer read a plain `// forge:armed` line as one, a form no `forge cf build --dev` ever wrote
  (`CLOUDFLARE_TOOLING.md` §2).
- **`forge db migrate compose` names a column type change on a table that is not `STRICT` when it moves the column's affinity**, such as
  `TEXT` to `INTEGER`: the rebuild converts each value that affinity can take, so `'007'` becomes `7`, and the advisory says to rehearse it.
- **Design-corpus rule ids that duplicated another rule are retired into it.** `forge-ui-catalog-skeleton-over-spinner`,
  `forge-ui-catalog-wrong-spinner` and `forge-ui-tell-spinner-reflex` cite `forge-ui-state-skeleton-shape`; `forge-ui-catalog-wrong-alert` cites
  `forge-ui-state-success-toast`; `forge-ui-catalog-wrong-toast` cites `forge-ui-catalog-alert-vs-toast`; `forge-ui-catalog-wrong-dialog` and
  `forge-ui-tell-modal-reflex` cite `forge-ui-catalog-overlay-weight`; `forge-ui-catalog-action-pyramid` cites `forge-ui-hierarchy-one-primary`;
  `forge-ui-form-one-barrel` gives way to the lint rule `forge-ui-control-one-barrel`. A known shape alone now picks `Skeleton` over `Spinner`:
  `forge-ui-state-spinner-scope` no longer exempts a short wait. The retired ids stay retired ([`UI_DESIGN_GUIDANCE.md`](docs/UI_DESIGN_GUIDANCE.md)
  §3b).
- **The consumer Floor no longer holds rules on forge's own source.** `forge-ui-color-scale-gray-complete`, `forge-ui-color-alpha-swap-step` and
  `forge-ui-color-no-dark-utility` keep their ids and move to [`UI_CLASS_COMPOSITION.md`](docs/UI_CLASS_COMPOSITION.md) §2g.
- **`forge-ui-color-scale-no-adhoc-tint` refuses only an opacity tint of a scale color** — a `/NN` modifier or an `opacity-*` utility. A shade
  mixed from its token with `color-mix()`, as forge's own tone hovers are, is the rule's sanctioned alternative beside a step along the scale.
- **A refused admin reset or clear-locks answers with the factors panel, swapped over itself.** Both forms now target the panel's root,
  `AUTH_FACTORS_ID` (exported from `@y-core/forge/auth/web`), with an `outerHTML` swap. A 404 for an account deleted since the panel loaded,
  or a 409, re-renders the panel with the reason in its new `AuthFactorsViewProps.error`, where it answered a plain-text 404 or the account's
  edit card. A view override of `adminUserFactors` keeps the id on its root.
- **An emailed-code unlock link is sealed under an auth subkey of its own, `unlock`**, where it shared `identity` with the email-change link.
  `encodeAuthToken` and `decodeAuthToken` refuse `unlock` as they refuse `totpWrap` and `nonce`. An unlock link mailed before the deploy that
  carries this no longer opens: its holder asks for a code again once the cooldown passes, which mails a new one.
- **The `last_verified_at` backfill moves here from the auth README.** A deployment whose `auth_factors` table predates the column (forge before
  0.3.0) runs this once, in the migration that adds it, or the first `purgeStaleTotpSecrets` drops every standing enrollment:
  `UPDATE auth_factors SET last_verified_at = <migration time> WHERE last_verified_at IS NULL AND confirmed_at IS NOT NULL;`. The
  `confirmed_at` half keeps an abandoned, never-confirmed ceremony purgeable on `created_at`.
- **Security: `createRateLimiter`'s default key groups an IPv6 client by its `/64` prefix**, so a single `/64` now shares one rate-limit
  budget instead of rotating through fresh buckets. The key is the canonical prefix (`2001:db8:0:1::/64`), the same for every spelling of an
  address in it; an IPv4-mapped address keys as its IPv4 address, and an IPv4 key is unchanged. `keySuffix` composes on top
  (`2001:db8:0:1::/64:<suffix>`). A `CF-Connecting-IP` holding a colon that is not a well-formed IPv6 address fails closed with `503`,
  reason `key-failed`, as a missing one does (`docs/SECURITY_HARDENING.md` §4d).
- **A new account that must enroll returns to the page it asked for.** `requireEnrollment`, `requirePendingEnrollment`, the verify →
  enrollment detour, the enrollment pages and the sign-in ↔ sign-up links carry the sanitized `next`, so a first sign-in from an app resumes
  `/authorize`. `createAuthGuards` writes it under `AuthWebOptions.returnParam`, read from its `web` option, and a hand-wired enrollment guard takes
  `AuthEnrollmentGuardOptions.returnParam`, new, itself.
- **`requireAuth` returns a visitor who owes a step-up to the page they asked for.** The redirect to verify carries the page as `next`,
  sanitized as the sign-in redirect is, so a central-mode `/authorize` resumes after the second factor; an off-origin `next` is still refused.
- **`warden sync` renders `{{repo}}` as the name of the directory the repository is checked out in**, never its `package.json` name, so each
  synced agent names the repository's own `/src/` checkout and the Codex example its own ledger URL. Migration step 9.
- **`forge db restore --target remote --into fresh` creates the restored database in the jurisdiction of the binding's database**, read from D1
  before the create, so promoting it never moves the data out of that jurisdiction. A binding whose database is gone is refused, creating
  nothing, with `--into standby:<id>` named as the route. The token now also reads the binding's database, which `Account → D1 → Edit` covers.
- **`isHxRequest` and `isPartial` mark the response `Vary` on the htmx header they read**, so a cache keyed on the URL keeps a page and a fragment
  apart. `isHxRequest` adds `HX-Request`, and `isPartial` adds `HX-Request` and `HX-Request-Type`, an htmx-less request included. Forge's own routes
  that choose their answer with them now send it: `refuseAsFragment`, the auth redirects, guards and pages, and the log viewer. A queued `Vary` is
  appended to the response's own instead of replacing it, so `createCors()`'s `Origin` survives, and a list the merge extended is lowercased, deduplicated
  and collapsed to `*` when it holds one (`docs/HTMX.md` §11).
- **Every htmx accessor marks the response `Vary` on the headers it reads**: `isBoosted`, `readHxSource`, `readHxTarget` and
  `readHxCurrentUrl` add `HX-Boosted`, `HX-Source`, `HX-Target` and `HX-Current-URL`, and `readHxRequest` adds all six htmx names, so a handler
  no longer sets `Vary` for them itself. The auth guards' htmx sign-in redirect now also varies on `HX-Current-URL`, which its return-to reads. A queued `Vary` name the
  response or an earlier accessor already named is merged once, compared case-insensitively (`docs/HTMX.md` §11).
- **A `definePage` `cache` also marks the page `Vary: HX-Request, HX-Request-Type`**, `"no-store"` included, merged into the response's own
  `Vary`, since one URL answers both a page and a fragment. A response that sets its own `Cache-Control` gets neither. A test asserting a page's
  exact headers adds the `Vary`.
- **`PackageImports` admits a `null` target and a fallback array**, as `package.json` does, and the boundary checks read them: a fallback
  array's every target is checked, and a `null` under a condition the deployed bundle sets stops resolution there.
- **`forge release` ends by printing `git push && git push origin refs/tags/<tag>`**, naming the one tag it cut, where `git push --tags` pushed
  every local tag (`BUILD_TOOLING.md` §2a).
- **The shipped `oxlint.base.json` turns `forge/sql-delete-authorized` on over `src/**/*.tsx` as well as `src/**/*.ts`**, and off again for a
  test, browser spec or fixture under `src/`.
- **No source check judges a file git ignores.** `collectFiles` skips an untracked file or directory a `.gitignore` names, so a gitignored file
  under `src/`, which a `--reuse` receipt never covered, no longer fails a row. A tracked file a pattern matches is still judged.
- **`forge cf gen env` emits each binding as `v.pipe(v.custom<T>(() => true), createVouchedCheck(check, "must be …"))`**, so `validateBindings`
  refuses a wrong-shaped binding as `DB: must be a D1 database binding`, where it printed `DB: custom`; a missing one still reads `DB: missing`.
  The module imports `createVouchedCheck` only when it holds a binding. A committed `env.schema.ts` changes when you regenerate it, and
  `validate-env-schema` fails until you do.
- **`src/tooling/release/bin.ts` is deleted.** Nothing ran it: the package's `bin` names `forge`, whose `release` verb is the same command, and
  the file had no export-map entry.
- **`issueCsrfToken` takes its action `path` as a required argument.** It was optional in the type and threw at run time without one.
- **`forge cf` retries every Cloudflare `GET` on a 429, a 5xx or a transport failure**, as it did only a few reads before, so one transient
  answer no longer fails `sync` or `apply --commit`.
- **Forge's messages, lint rule text and docs are spelled the US way**: `honored`, `canceled`, `labeled`, `modeled`, `neighbor`. A script
  matching a message such as `Cancelled; nothing was written.` or `Cancelled; nothing was changed.` matches `Canceled; …` instead.
- **`Popover.Trigger` no longer carries `list-none`**, a residue of its `<summary>` form that does nothing on a `<button>`.
- **`cn` resolves a joined class string over a length cap without storing it in its memo**, so no cached entry grows with request data
  (`UI_CLASS_COMPOSITION.md` §1a).
- **A PDF's `/ID` covers every image and the `info` dictionary**, as well as the pages and the attachments, so two renders differing only in an
  image's bytes or in `info` no longer share one identifier. A document carrying an image or `info` gets a different `/ID` from v0.8.4's.
- **A PDF link refusal names the link by its place, not its target.** Kind `"link"` and the archival `link-scheme` finding say "link 1 on page
  2" where they quoted the URI, which could carry an email address into a log. The README's render sample logs `kind` only.
- **`auditPdf` takes every RFC 5646 well-formed language tag** (extlang, variants, extensions, private use) where it took a language, script
  and region only, and its `tagged` and `metadata` findings now say what to set.

- **`forge db migrate --json` prints `pending`**, the migrations a `--dry-run` would apply, where it dropped the field.
- **An R2 REST bucket refusal names the HTTP status and the Cloudflare error code alone**, as the D1 transport's do, and a network failure says
  `network error`: Cloudflare's text and the transport's can echo the API token ([`BOUNDARIES.md`](warden/canon/libs/BOUNDARIES.md) §4a).
- **`forge db migrate compose --restamp` keeps the stamp's `desired` and `forge`**, rewriting `baseline` alone, so the provenance a reviewer
  reads stays the declaration the body was composed from ([`SCHEMA_COMPOSITION.md`](docs/SCHEMA_COMPOSITION.md) §6).
- **An `AUTOINCREMENT` in a declared schema is refused before compose replays anything**, naming the file and line, where it was reported as a
  forge bug.
- **`forge db bookmark restore` and `forge db standby reset` refuse a malformed point or a wrong place before they ask to confirm.**
- **A seed apply takes the apply lock before its first read of the target**, so its pending-migration, drift and effect checks run under it
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §6a).
- **A failed D1 REST call names the HTTP status and the Cloudflare error code alone, and a network failure says `network error`**, as the R2
  bucket and the D1 transfer already did: Cloudflare's text and the transport's can echo the API token
  ([`BOUNDARIES.md`](warden/canon/libs/BOUNDARIES.md) §4a). A refused query, seed, migration or Time Travel restore against a deployed
  database reads `HTTP 400, Cloudflare error 7500` where it quoted SQLite's error: D1's own message, such as `no such table` or
  `Invalid bookmark`, is no longer printed.
- **The authenticator-app setup page says the secret is not shown again once a code confirms it**, not that it is shown on that page only:
  a reload before the confirmation shows the same secret (`git show v0.8.4:src/auth/web/views/totp-enrol.tsx`, line 123).
- **`createEmailOtpFactor` and `createEmailChangeFlow` give the reason a mailed code or link may not live under a minute** when they refuse a
  shorter `ttlMs`. The refusal named a nonce-store minimum that no store holds any more (`git show v0.8.4:src/auth/factors/email-otp.ts`,
  line 58).
- **A selected `Table.Row` draws a 2px bar on its leading cell beside its tint**, so the state is not carried by color alone
  (`forge-ui-not-color-alone`, `UI_SSR_COMPONENTS.md` §3j).
- **`loadSpriteGlyphs` memoizes only a settled glyph map**, never a read still in flight, so no request awaits another request's read; the
  requests that arrive before the first read settles each read the sprite themselves.
- **`render/pdf`'s `/ID` is the digest of the whole file the render writes uncompressed, `/ID` aside**, so two files that differ in a link,
  alt text, the language or an attachment's details no longer share one. Every document's `/ID` changes once.
- **`readPdfAttachments` names a refused attachment by its place in the list** (`attachment entry 2 …`), never by the name the hostile file
  gives it, so a refusal's message is bounded and safe to log.
- **`warden check` prints each hit with its own level, heads a rule whose detectors differ in level with both, and prints every `rg` detector's
  command.** It labeled a rule with its first hit's level and printed only its first pattern, so a `fail` hit of `plain-language-us-spelling-code`
  could sit under a `warn` header.
- **The synced `cc-test` and `cc-tester` descriptions put the `Not for…` sentence second**, as `AGENT_GUIDE.md` §11a shapes every agent; the
  sentences they moved are in each agent's body. Run `warden sync` to take them.
- **`plain-language-us-spelling-code`'s triage names the carve-out `PLAIN_LANGUAGE.md` §11a makes** for a name the fleet's tooling spells the
  British way, such as `warden catalogue`.

### Fixed

- **`validate-namespace-graph` and `validate-dev-boundary` read an `import type` below a statement with no semicolon as a type edge**, never a
  value edge. Their import parser read `export default foo` and the `import type { A } from "./x"` on the next line as one `export … from`
  site, and judged its kind from the joined clause. So an app's unformatted source could get a spurious kind mismatch or an undeclared value
  edge. Where two sites end at the same specifier, the parser now keeps the one that starts later.
- **`createAuthGuards` answers a `json` group's `require-admin` refusal as problem+json**, never through the app's `onRefuse`. The guard
  asked that hook whatever the group's medium, so an app whose `onRefuse` renders HTML answered a JSON client's admin 403 with its HTML page.
  An `html` group still refuses through `onRefuse`.
- **`validate-comment-budget`'s test-intent and helper-summary rules read through every tooling directive**, so a directive no longer hides a
  comment from either rule. Lint and type suppressions, `feature:<f>:begin` markers, `///` references and annotation blocks all count as
  directives. A `//` note above a directive above an `it(` case or an unexported helper escaped both rules; it now gives the finding it would
  without the directive. A `//` note ending an assertion line that a directive block opens, as in `/* @ts-expect-error */ expect(…) // why`,
  is now reported as a note on an assertion. An app can see new findings in either shape. A directive alone above a case still gives none,
  and the run cap is unchanged.
- **`createMailAuthNotifier`, `createCloudflareEmailTransport` and `createMailChannelsTransport` flush their logger before a failed `send`
  settles, and `createLoggingMailTransport` before every `send` settles**, so an `auth.notify.failed`, `mail.send.failed` or `mail.deliver`
  record on an asynchronous channel such as `createKvLogChannel` is written by the time the result arrives. Each defaults to its own logger,
  which the calling flow's flush did not cover.
- **`forge assets` writes a `_headers` rule for each file a `site` block emits**, `/robots.txt` and `/sitemap.xml` at the path the site
  `outDir` serves them from, with `Cache-Control: no-cache` and the asset security headers. A site file excluded from
  `assets.run_worker_first` is served by the assets binding alone, so it went out with no HSTS, `nosniff` or CSP.
- **An unknown-address sign-in's deferred issue settles as `"decoyed"` over D1**, not `"unavailable"`. The decoy's write is refused by the
  `auth_users` foreign key by design, and v0.8.4 counted that refusal as an outage (`git show v0.8.4:src/auth/flows/decoy.ts`, line 42); a
  store that is down still settles as `"unavailable"`.
- **`forge cf sync` holds a top-level D1 `preview_database_id` to the account when the config declares no `env` block.** A stale id was read
  as in sync, and `--commit` never wrote back the `<name>-preview` database's id, unless an environment was also declared.
- **`forge cf sync` names the untouched zone scope for a site config whose `zone` is declared in shorthand**, reading the config module as
  `forge cf apply`'s zone step does rather than matching the text `zone:`; a site config that does not load is named as unknown, not absent.
- **`forge assets` reports an optional peer that is installed but fails to load with its load error**, not as missing with an install command
  that cannot help.
- **`forge db bookmark restore --timestamp` refuses a date that names no calendar day before it asks or sends anything.** `2026-02-30`
  passed the shape check, so the confirmation was shown and the pre-read sent before the refusal
  (`git show v0.8.4:src/tooling/db/bookmark.ts`, line 13).
- **`forge db promote` shell-quotes the old database's id and name in the swap-back command it prints**, as it quotes the binding and the
  environment (`git show v0.8.4:src/tooling/db/backup/promote.ts`, line 147).
- **`forge db reset` relies on a dump only when its object holds the size and md5 its sidecar recorded.** A sidecar whose dump was deleted or
  truncated was taken as proof that the rows were recoverable (`git show v0.8.4:src/tooling/db/backup/reset.ts`, line 49)
  ([`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §5). `--rehearse` now refuses a dump of the wrong size as well.
- **`forge db migrate compose` refuses an empty name**, which wrote `NNNN_.sql`, a file no verb reads as a migration
  (`git show v0.8.4:src/tooling/db/migrate/files.ts`, line 61).
- **`composeSeedFixture` refuses an empty `places`, and a place that is not one**, where an empty list wrote a bare `-- forge:places` line
  that the reader takes as none, so the fixture ran on local and standby (`git show v0.8.4:src/tooling/db/seed/fixture.ts`, line 71).
- **`forge db types` types an `INTEGER PRIMARY KEY DESC` column as nullable**, since SQLite does not make it the rowid alias
  (`git show v0.8.4:src/tooling/db/schema/row-types.ts`, line 26).
- **The migration analysis and the seed check each lock their scratch copy while they read it.** A concurrent `forge db lint`, or a migrate
  against another place, cleared and reloaded the shared copy mid-analysis, so an unapproved drop could pass
  (`git show v0.8.4:src/tooling/db/migrate/analysis.ts`, line 242) ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §6a).
- **`measureStringWidth` counts an ideograph outside the Basic Multilingual Plane two columns**, as a terminal draws it
  (`git show v0.8.4:src/tooling/term/width.ts`, line 77).
- **`captureResult` and `convertToError` turn a thrown value `String()` refuses into an `Error`.** A thrown null-prototype object, or one whose
  `toString` throws, escaped `captureResult` as a `TypeError` (`git show v0.8.4:src/result/result.ts`, line 5); it now becomes a failed
  `Result` whose `Error` carries the value as its `cause`.
- **`serveObject`'s `304` carries the `Cache-Control` the `200` would**, the `cacheControl` option else the stored value, as RFC 9110
  section 15.4.5 requires (`git show v0.8.4:src/storage/r2/serve.ts`, line 96) ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §3b).
- **`createSignedObjectGuard` logs its refusal to the console under the `storage` prefix when no request logger is installed**, where it
  logged nothing (`git show v0.8.4:src/storage/r2/link.ts`, line 18).
- **`createSignedCookie` treats `path` or `sameSite` passed as `undefined` as left out.** A spread `path: undefined` replaced the `/`
  default, so the cookie was set without `Path`. `SignedCookieOptions.path` and `.sameSite` now accept `undefined`
  (`git show v0.8.4:src/session/cookie.ts`, line 66).
- **`createLibrarySteps` passes a library other than forge.** `validate-exports` resolved every consumer specifier from forge's own install,
  so each value-exporting subpath of any other package failed as "Cannot find package"; it now resolves from the checked root.
- **The gate's checks judge what they claim to.** `validate-dev-bundle` forbids a dev-only subpath published under any condition, so forge's
  own `./relax` is forbidden; `validate-menu-naming` reads a tag past an arrow-function or `>`-bearing prop; `validate-packaging` and every
  import-graph check read no import out of a comment or string and still see a dynamic import after a JSX closing tag;
  `validate-secrets-boundary` refuses a `sources` entry that names nothing; `validate-asset-root` asks for an exclusion only where the Worker
  runs first, and fails `run_worker_first: true`; `validate-cross-engine-tags` follows a single-quoted fixture import; co-location's
  callable check sees a generic arrow exported through an export list.
- **Gate output says what is true.** `verify --fix` on an inherited tier names a runnable command; a malformed `PW_TEST_CONNECT_HEADERS` is
  blamed on the variable, not the sidecar; `bun run fix` rewrites emphasis and tabs inside a table row; the co-location summary counts only
  the modules with a test; a scheme's `light-dark()` override is named once; the bundle, class-groups, secrets-config and stray-secret-files
  summaries carry a count. A lower-tier green is recorded whenever the standing receipt could not vouch for it.
- **`forge/color-theme-no-raw-utility` reads its hues and utility roots from the generated design scale.** It held its own lists, which
  had drifted, so `bg-mauve-500`, `border-t-red-500`, `ring-offset-red-500` and `inset-ring-red-500` with no `dark:` pair passed
  (`git show v0.8.4:src/tooling/lint/rules/color-theme-no-raw-utility.ts`, lines 4–7).
- **`forge/reduced-motion` reports an `animate-*` utility unless an `animate-*` beside it is gated.** Any `motion-safe:` or `motion-reduce:`
  token excused the whole class expression, so `animate-bounce motion-safe:opacity-50` passed
  (`git show v0.8.4:src/tooling/lint/rules/reduced-motion.ts`, line 20). A `transition*` utility is still excused by any gate.
- **`forge/control-one-barrel` reads a `./` import inside `ui/controls` or `ui/core` as that barrel**, so a module importing a control from
  `../core/x` and `./x` is reported (`git show v0.8.4:src/tooling/lint/rules/control-barrel.ts`, line 20).
- **`forge/sql-delete-authorized` reads the verb after a `WITH` clause's last common table expression.** A CTE named with a verb, as in
  `WITH replace AS (…) DELETE FROM t …`, was read as that verb, so the `DELETE` asked for no authorization
  (`git show v0.8.4:src/tooling/lint/rules/sql-text.ts`, line 26).
- **`isWorkerdOnlyRun` from `@y-core/forge/tooling/playwright` reads every project a `--project` names**, so `--project workerd chromium`
  keeps the `webServer` the Chromium project needs. It read only the first (`git show v0.8.4:src/tooling/playwright/config.ts`, line 60).
- **`createCookieSessionStorage` from `@y-core/forge/session` logs nothing on `regenerateId(true)`.** The barrel re-exported the upstream
  storage, which `console.warn`s the old session id on every `auth` sign-in, step-up and approval
  (`git show v0.8.4:src/session/mod.ts`, line 3); it now publishes the storage `createAnonymousSession({ storage: "cookie" })` already used.
- **The log viewer answers a `readEntry` rejection with the detail row's failure state, `no-store` included.** The rejection reached the
  app's error boundary as a 500 without the viewer's `Cache-Control: no-store` (`git show v0.8.4:src/logging/viewer/route.tsx`, line 38).
- **The log viewer's message trigger carries no `aria-expanded`.** It announced `false` before and after the detail loaded
  (`git show v0.8.4:src/logging/viewer/components.tsx`, line 229).
- **The default logger report names a redaction failure `log record redaction failed`**, not `log channel write failed`; the write itself
  succeeded (`git show v0.8.4:src/logging/logger.ts`, line 63). A custom `onChannelError` still receives both.
- **A request's `d1.request.budget` counts every statement its D1 clients send, a retry included.** It counted one per call however many
  times an idempotent write was retried, so the warning before D1's per-invocation query cap came late or never
  (`git show v0.8.4:src/storage/db/client.ts`, `call`).
- **A signed-in step-up resend answers what its request met.** It discarded `requestStepUp`'s `Result` and always redirected as if a code
  were sent (`git show v0.8.4:src/auth/web/actions.ts`, line 443). A store outage now answers `503` and logs `auth.resend.unavailable` at
  warn; a cooldown or spent budget re-renders the verify page at `429` with `Retry-After`; any other refusal re-renders it at `422`. Locked
  emailed codes and every sign-in-path resend keep the `resent` redirect ([`AUTH_FLOWS.md`](docs/AUTH_FLOWS.md) §2b).
- **The administrator's account page mints its CSRF token for the stored id its form posts to.** It minted for the raw `:id`, so on a
  mixed-case URL every write on the page was refused (`git show v0.8.4:src/auth/web/resolve.tsx`, line 831).
- **A `challenge="submit"` Turnstile whose only htmx request sits on a field or a `type="button"` control falls back to `challenge="render"`.**
  The fallback counted any htmx descendant, while the hold takes only the form or a submit control, so such a form rendered for an `execute()`
  nothing ran and every press posted an empty token (`UI_CLIENT_RUNTIME.md` §2h).
- **`registerLazyImport` reports a `load()` that throws synchronously to `onError` and retries it**, as it does a rejection. The throw escaped
  the observer callback and the module never loaded (`UI_CLIENT_RUNTIME.md` §3b).
- **The `bindAttr` refusal strips an htmx modifier after any separator**, so `hx-vals-inherited` under a non-default `metaCharacter` is
  refused as `hx-vals:inherited` is, and a script URL on `hx-get-inherited` is caught.
- **A `Menu` inside an open shadow root keeps its invoker-press guard.** Its opener was looked up in the document, so a second press on the
  trigger closed the menu and reopened it at once; it is now resolved in the panel's own tree.
- **A `verify --reuse` receipt answers only for the gate root and step table that recorded it.** In a repository holding two apps, the second
  app's `--reuse` answered from the first app's green, since both share one receipt and one tree hash. The receipt now records the root and
  a digest of the whole step table, so a receipt written before this release reads as none and the next `--reuse` runs the gate once
  (`TESTING.md` §6d).
- **`validate-generated-types` is stamped by its verdict**, so `--reuse` and `--affected` rerun it when the gitignored `.types/` it reads
  changes.
- **`forge/a11y-heading-size-by-class` says a heading with no `text-*` class inherits its size**, where it said the size came from the tag.
  `forge/a11y-label-association` no longer reports a `<label>` that carries a spread or wraps a `FileInput`, an `OtpInput` or a control reached
  through a namespace such as `Field.Input`.
- **`parseJsoncTree` refuses a bare token that is no JSON number, `true`, `false` or `null`**, at the token's offset, where it read any such
  token as a number.
- **A `data-field`, `data-bind-text` or `data-on-*` naming an `Object.prototype` key no longer reaches the prototype.** `bindControls` wrote a
  `data-field="__proto__"` control's value onto `Object.prototype`, `bindText` bound `constructor`, an action named `constructor` ran
  `Object` instead of reaching the enclosing scope, and a `__proto__` key in `data-island-state` replaced the state record's prototype. Each
  lookup now reads own properties only.
- **`bindControls` and Turnstile's submit mode clear the timer they queue when disposed**, rather than leave it to fire and check an abort.
- **`mountViewportCollapse` sees the user take over after two of its own writes in one task.** The platform reports both with one coalesced
  `toggle`, so the per-write counter ran ahead and spent the user's next toggle as the controller's own echo.
- **A symbol id `convertSvgToSymbol` writes is escaped**, so a sprite key carrying a quote cannot close the attribute.
- **`serveObject` never serves bytes from a version its preconditions were not judged on.** `If-Match`, `If-Range` and the other
  preconditions are judged on a `head`, and the bytes come from a separate `get`; when the two ETags differ, the body is canceled and the
  request is judged again, and a second race answers `503` with `Retry-After: 1`. Before, an overwrite in between could answer a `206` from
  the new version to an `If-Range` that named the old one.
- **`serveObject` drops a stored `Content-Encoding`, `Content-Language` or `Cache-Control` outside printable ASCII**, as it already dropped
  such a `Content-Disposition`, where `Headers.set` threw and the object answered `500` on every request.
- **`serveObject` answers `HEAD` from one `head`**, with the headers and `Content-Length` a `GET` sends, and no longer reads the object.
- **`createManifest().path` and `createSpriteRegistry().get` read only own entries.** `path("constructor")` returned a path built from
  `Object`'s source text, and `get("toString")` resolved instead of throwing `Unknown sprite group`.
- **`applyMiddlewareChain` registers nothing when an option throws**, as its README states. An invalid `securityHeaders`, `logging` or
  binding schema threw after the `before` slot and the request-id middleware were already on the app.
- **`collectExecutionContext().drain()` waits for every deferred promise before it rejects with the first failure**, where it rejected at the
  first failure while the rest still ran.
- **A passkey enrollment whose credential id is already registered answers `already-enrolled`**, as the lost race on the factor row does,
  where `createPasskeyFactor().completeEnrollment` answered `unavailable` and the web layer a `503`.
- **`readPdfAttachments` holds only the bytes it decodes.** Each inflated stream sat in a buffer of at least 64 KiB, which a returned
  attachment kept alive, so 2,000 empty compressed streams in a 326 KB file held 125 MB under the default limits. A stream now comes back in a
  buffer of exactly its length.
- **A PDF render refuses a hand-built `PdfImage` whose `colorSpace`, `decodeParms` or `decode` is not a form `createPdfImage` writes**, with
  kind `"image"`, where each string was written into the image dictionary as it stood.
- **The JSX renderer awaits a non-Promise thenable that settles after its `then` returns**, as `render/jsx`'s README says, where it rendered
  `undefined` in its place.
- **`forge-ui-interaction-ring-token` names the `focus-ring` utility**, or `focus-ring-outset` on a control whose box is its content, where it
  named `focus-visible:ring-2 focus-visible:ring-ring`, a ring that all but vanishes on a solid `--primary` or `--destructive` fill. The design
  corpus's Floor, preflight and review sample prescribe the same utility.
- **`forge-ui-media-text-scrim` sets a caption over a photograph on an opaque `bg-background` plate**, where it prescribed a translucent
  `bg-background/70` or `bg-foreground/60` scrim. A translucent layer composites with the image, so the gate could not measure the pair; an opaque
  plate is token against token. The id is unchanged.
- **`forge-ui-nav-rail-flex-item` puts a rail's width and `shrink-0` on a plain box wrapping `Navbar`**, where it named a `Resumable` scope root.
  The corpus example registered no client scope for it, so `resume()` warned on every page.
- **A PDF field row, option group, tick row, signature row, heading or subheading taller than a page breaks across pages**, a line at a time,
  where it printed past the bottom margin after a blank page and the render still answered `ok`. **So does a `Table` row**: its cells are set one
  after another in their own columns, and the header is not repeated on a page the row continues onto. Content that fits lays out as before.
- **A PDF operand that is not a finite number throws** rather than writing `NaN` or `Infinity` into a content stream.
- **A PDF title or `Heading` keeps a `µ` or `ƒ` as it stands when set in capitals**, where it refused the render on the Greek or Latin capital
  that WinAnsi cannot carry.
- **`breakWord` measures only the piece of a word it is cutting**, so breaking a word of 80,000 characters takes milliseconds rather than more
  than a second of CPU.
- **`readPdfAttachments` refuses an attachment whose `/Filter` reaches `/FlateDecode` only through a reference**, where it returned the stream's
  still-compressed bytes as the file.
- **A column made `GENERATED` is a drop.** `forge db migrate compose` counts an existing stored column that the schema now declares
  `GENERATED ALWAYS AS (…)` as dropping it, since the rebuild copies none of its values: the plan lists it as destructive, the file carries its
  `-- forge:drops` line, and `forge db migrate` refuses a pending migration that makes the change without one (`DATABASE_MANAGEMENT.md` §9b).
- **`forge db migrate compose` adds an `INTEGER PRIMARY KEY` rowid alias to an existing table by rebuilding it**, where it refused the column as
  one that refuses NULL with no DEFAULT. SQLite gives each copied row a fresh key.
- **SQL identifiers fold ASCII case only, as SQLite does.** Compose, `schema check` and the migration analysis keyed names with full Unicode case
  folding, so two names differing only in a non-ASCII letter's case read as one object.
- **A seed that creates, drops or changes a `_forge_` table is refused**, as one that changes an app table is. The check compared only the app's
  own objects, so a seed could rewrite forge's migration history unnoticed (`DATABASE_MANAGEMENT.md` §7a).
- **`forge db lint` flags an `UPDATE` or `DELETE` whose only `WHERE` sits in a subquery.** `unbounded-update` and `unbounded-delete` accepted a
  `WHERE` at any depth, so `UPDATE t SET a = (SELECT b FROM u WHERE …)` passed while rewriting every row.
- **`forge cf build --dev` hands each forwarded value to wrangler bound to its flag**, as `--alias=<value>`, `--config=<value>`,
  `--env=<value>` and `--outdir=<value>`. A value spelled as a flag, such as `--alias=--outdir=dist`, reached wrangler as a second `--outdir`
  past the `.forge/` guard.
- **The design corpus no longer teaches importing one control from both `ui/core` and `ui/controls` under an alias.** The shipped lint base's
  `forge/control-one-barrel` refuses that pair, so `forge-ui-catalog-bound-controls` drops the alias exception, `forge-ui-form-one-barrel` is
  retired, and `reference/06-forms.md` §4 drops its example of one.
- **The design corpus's worked examples follow forge's own rules.** Every sprite binding is `createIcon(assets.path("sprites/ui.svg"))`, as the
  `ui` README requires, never the literal `"/assets/icons.svg"` that a `--minify` build hashes away. The field samples in `06-forms.md` §3 and
  `10-accessibility.md` §3a draw the error glyph only beside a message, so a valid field renders no error paragraph, and both now carry the
  whole `forge-ui-form-invalid-triple`. Body copy capped at `max-w-prose` carries `text-pretty`, `15-media.md` §3a's enclosure is the `size-12`
  its rule states, `04-color.md` lists the `--info` trio and counts `--info` among the app-owned fills, `07-states.md` §3 limits the
  `--status-*` claim to the soft appearance, and `14-review.md` grades a filled neutral `Badge` instead of a `Badge default` forge never had.
- **`forge-ui-no-h-screen` names the height utilities only.** It matched `w-screen` too, and sent it to a `dvh` unit, which is a height.
- **`preflight.md` item 14 greps with `forge-ui-no-h-screen`'s own pattern**, so it no longer fails a `w-screen` or `max-h-screen` the rule
  passes.
- **`forge-ui-label-classes-spelled-once` skips `*.fixture.ts`**, as the sibling rules do, so a test's expected label markup is not reported.
- **Two design rules' override conditions name a real case.** `forge-ui-interaction-focus-visible` excuses bare `focus` only for a visually
  hidden radio on WebKit, which `focus-ring` covers. `forge-ui-icon-button-label` names the visually hidden span by its rule,
  `forge-ui-a11y-icon-plus-text`, where it pointed at "the span above".
- **`purgeAuthEphemera` never deletes an administrator.** Its unverified-account step skips `is_admin = 1`, so promoting an account that had not
  verified its address, then demoting every other admin, no longer ends with the purge leaving the deployment with none.
- **A completed email change drops every sign-in code pending for the account.** `UserStore.changeEmail` deletes the account's
  `auth_otp_state` rows in the batch that moves the address, so a code mailed to the old address no longer signs in for the rest of its
  5 minutes ([`AUTH_FLOWS.md`](docs/AUTH_FLOWS.md) §5).
- **`verifyClientData` refuses a mistyped `crossOrigin` or `topOrigin` as `malformed`.** A `crossOrigin` that is not a boolean, or a
  `topOrigin` that is not a string, was dropped unread, so `crossOrigin: "true"` passed the cross-origin check.
- **An email-change link the notifier refused, rather than threw on, is logged.** `auth.email-change.deliver.failed` is now written for a
  returned error as for a thrown one, so a confirmation or forward that never went out leaves a record.
- **A deferred auth failure's log line survives an asynchronous log channel.** The promise each auth flow hands `defer` now flushes the flow's
  logger before it settles, so `waitUntil` keeps the context alive until a `createKvLogChannel` write lands. This covers
  `auth.signin.issue.failed`, `auth.signup.issue.failed`, `auth.email-change.deliver.failed`, `auth.security-notice.failed` and
  `auth.email-otp.unlock.failed`. Before, the request logger had flushed by then, and the runtime could end the context with the write unfinished.
- **The owed-enrollment pages admit only an owed kind, on a fresh proof.** Every `/auth/enroll/*` page and action, the passkey ceremony
  included, refuses a kind the account does not owe, with a 404 or the ceremony's JSON refusal. A user holding a factor needs a step-up inside the
  fresh window the account pages use, and a user holding none needs a sign-in inside it. A stale proof goes to verify or to sign in, and comes back
  to the page. Before, a step-up anywhere inside `stepUpMaxAgeMs` (24 hours) let a stolen cookie enroll the thief's own passkey or app, of any
  offered kind (`docs/AUTH_FLOWS.md` §9b).
- **A PDF link to an address outside WinAnsi renders instead of throwing.** Each character past ASCII in a link's `uri` is written as its
  UTF-8 percent-escapes, so `https://example.com/中` links to `https://example.com/%E4%B8%AD`. A `uri` holding a control character, DEL or
  a lone surrogate returns `err({ kind: "link" })` where `render()` used to throw. A `lang` holding a character outside WinAnsi returns
  `err({ kind: "tagged" })` where a tagged render used to throw.
- **`createPaginatedTableLinkAttrs` edits only the query of `get`.** A relative `get` keeps its path and fragment, so `?q=1` becomes
  `?q=1&page=2` rather than `/?q=1&page=2`, `../items` stays `../items?page=2`, `//host/items` stays on its host, and a `#fragment` follows the
  query rather than being dropped.
- **A disabled `Switch` dims its label as well as its track.** The root label carries `state-disabled`, in place of the track's
  `peer-disabled:opacity-50`. The `state-disabled` recipe now also paints an element whose direct child carries `aria-disabled="true"`, so
  a `Switch` or `Toggle` whose input is inert only by `aria-disabled` dims too; the old branch covered only a direct `select` child.
- **`resolveButtonClasses` keeps no cache of its own**, so a module-level map no longer grows with each distinct prop combination; `cn`'s
  bounded memo still serves repeats.
- **`createHxHeaders` no longer emits a script URL in `HX-Redirect`, `HX-Push-Url` or `HX-Replace-Url`.** A `redirect`, `pushUrl` or
  `replaceUrl` that `sanitizeUrl` refuses — `javascript:`, `data:`, `vbscript:`, any scheme but http, https, mailto and tel, or a
  protocol-relative `//host` — is left out of the headers, as the JSX renderer drops a script-URL `hx-*` request attribute (`docs/HTMX.md` §7a).
  The other directives are still sent.
- **A recovery-codes page whose step-up went stale returns there with its own `next` after verify.** A `POST` that generates or confirms codes
  on a stale step-up sent the visitor to verify with the codes page as the return path, but dropped the codes page's own `next`. The parameter
  name follows `AuthWebOptions.returnParam`.
- **A begin that replaces a pending authenticator-app setup no longer deletes a factor another session confirmed in the same instant**, or
  every session of the account with it. The replacement deletes the pending row only while it is still unconfirmed, as the acting session;
  where another session confirmed it first, the begin answers `already-enrolled`.
- **`verifyPasskeyAuthentication` answers a registered and an unregistered credential id with the same reason**, so a caller that shows the
  reason no longer tells which ids are registered. It checks the authenticator data before it looks the credential up, and the backup-eligible
  flag after the signature. `unsupported-key` and `unsupported-algorithm` still need the stored row, and depend on nothing the request sent.
  Forge's own passkey factor folds every reason together, so its routes were never affected.
- **A recovery code spent again in the same millisecond changes nothing.** `createRecoveryCodeStore`'s `consume` ties its follow-on writes to
  the `recovery-code-used` event its own batch recorded, where it matched the code's `used_at` stamp, so a second consume of the same code at
  the same instant answers `{ consumed: false, guesses: null }`. It no longer re-runs the guess reset, and the `factor-guesses` event, the
  authenticator-app lock clear and the access-token revocation run once.
- **An empty `algorithms` throws where it is configured, naming the option.** `resolveAuthServices` rejects, `createPasskeyFactor` throws
  at construction, and `createPasskeyRegistrationOptions`, `verifyPasskeyRegistration` and `verifyPasskeyAuthentication` reject before a
  challenge is stored or taken. An empty list was accepted: the browser offered ES256 and RS256 in its place, and every enrollment then failed
  at its last step as `unsupported-algorithm`. Omitting `algorithms` still means `AUTH_SUPPORTED_ALGORITHMS`.
- **The sign-up page states the length of the code it emails**, read off the primary factor, where it always said six digits.
  `SignupViewProps` gains an optional `codeDigits`; a `SignupView` given none still says six.
- **`createSessionActions`' `sessionsRevokeOthers` sends a session holding no token to sign in**, as `passkeyRemove` does, where it
  answered the sessions page having signed nothing out. `requireAuth` admits no such session, so a route behind it was never affected.
- **The approval prompt refuses an empty code as a bad submission without comparing it.** `createApprovalSchema` rejects a `code` that is
  empty or only spaces, so the prompt logs `auth.approval.refused` with `refusal: "submission"`, where it compared the empty code and logged
  `"mismatch"`. The visitor gets the same 422, and no approval is stamped either way.
- **`createSignedCookie` throws on a `sameSite` other than `"Strict"` or `"Lax"`, at construction and in `serialize`.** Only the type kept
  `"None"` out, so a cast or a plain-JS call emitted `SameSite=None` despite `docs/SECURITY_HARDENING.md` §9a. A typed caller is unaffected.
- **An `onError` page carries the baseline security headers on a throw outside the middleware chain.** With `onError: createErrorPage()`, a
  failure before routing, such as a missing config variable, answered a `500` with no `nosniff`, CSP or `no-referrer`. Each of the three the
  page does not set itself is now added, as the default fallback page always had them. `createErrorPage` sets its own CSP,
  `default-src 'none'; style-src 'self'`, so its same-origin stylesheet still loads there.
- **A deep health check started by a request that ended before it settled no longer fails every request for the rest of its window.**
  workerd rejects such a promise in every other request, so `createHealthCheck` answered `500` for up to 30 s, and the schema read
  `createSchemaHealthCheck` and `createSchemaHealthMonitor` share stayed failed for up to `recheckMs`. A request that finds the shared run
  rejected now drops it and runs its own.
- **Every log viewer answer is `Cache-Control: no-store`**, so log rows no longer come back off the back button or out of a shared cache after
  the admin signs out.
- **`verifyKeyRingValue` and `verifyCsrfToken` accept only the canonical base64url spelling.** A padded, whitespace-split or spare-bit
  respelling of a valid signature or token verified; it now answers `"forged"` and `invalid-format`. Tokens and signatures forge mints are
  already canonical.
- **`verifyCsrfToken` checks the signature before the claims**, so a forged token reads `invalid-signature` where it could read `expired`,
  `future-timestamp`, `path-mismatch` or `subject-mismatch`. Every one of those was already a refusal.
- **`--reuse` and `--affected` rerun `validate-deploy-unarmed` and `validate-stray-secret-files` when the gitignored files they read change.**
  Each row is stamped with the names of the `.env*`, `.dev.vars*` and `.secrets.local.json` files it reads, each `.env*` file's keys and the
  `WRANGLER_BUILD_CONDITIONS` it or the shell sets, never another value. A stray `.dev.vars` no longer leaves a receipt for the same tree reused.
- **A Cloudflare API refusal never carries `CLOUDFLARE_API_TOKEN`.** Where a transport's thrown text or Cloudflare's error text echoed the
  token, every `forge cf` and `forge db` refusal printed it; the client now writes `[CLOUDFLARE_API_TOKEN withheld]` in its place.
- **The `forge db` gate rows stamp a forge installed in an ancestor's `node_modules`**, as module resolution finds it, so a workspace that
  hoists forge reruns them when the version changes.
- **`validate-exports`, `validate-modern-css` and `validate-design` leave out the same test-only files**: every `*.test`, `*.browser` and
  `*.fixture` `.ts` or `.tsx`. A `@public` symbol in a fixture or a browser spec no longer has to be on its barrel.
- **`forge-ui-no-h-screen` reports `min-h-screen`, and `forge-ui-color-no-dark-utility` reports a `dark:` behind another variant**, such as
  `md:dark:bg-muted`. Both missed these spellings; `max-h-screen` still passes.
- **The design corpus states each rule as its detector and forge's components have it.** `forge-ui-spacing-scale-only` refuses only an
  arbitrary length that a scale step states, as the lint always has: preflight item 13 counts only those, so `grid-cols-[1fr_auto]` and
  `text-[0.6875rem]` no longer block, and `14-review` grades every Floor finding, a missing empty state included, at P0. A wireframe slot names
  the value it awaits and holds no sample of it, so the wireframe clause of the fabricated-data tells no longer contradicts the Floor.
  `forge-ui-color-scale-ramp-only` admits a hover shade mixed from its own token, as `forge-ui-platform-color-mix` asks and
  `resolveToneClasses` does. `forge-ui-type-two-weights` counts a surface's text weights, `font-normal` and `font-semibold`, and leaves out the
  control layer's `font-medium`. Preflight items 23 and 30 now count double-quoted tones and `ps-`/`pe-`/`gap-x-` steps.
  `STATE_ATTRIBUTES.md` §1b states that the `state-*` recipes read `aria-invalid`, `aria-busy` and `aria-disabled` beside their `data-` hooks.
  A `Spinner` that announces a `Skeleton` region's wait takes `class="sr-only"`: `forge-ui-state-one-indicator` and
  `forge-ui-state-spinner-scope` count it as the region's announcer, not as a second indicator. `forge-ui-htmx-disable-inflight` names
  `hx-sync="this:drop"` as what stops the second request, and `disable: "find [type=submit]"` as what marks a form's submit button busy.
- **A CSRF token minted after the handler rotates the session id binds the new id.** The `subject` resolver runs at each mint instead of
  once per request, so a sign-in that calls `regenerateId` and then renders a form no longer hands out a token its next submit refuses with
  `subject-mismatch`. A resolver is now called once for the verify and once per token minted.
- **`createKvLogChannel` purges at a `maxLogs` of 834 or more.** The purge listed one 1,000-key page, which can never pass a `highWater` of
  1,000 or more, so the README's `maxLogs: 1000` never trimmed. It now pages, up to `maxLogs` plus 1,000 keys per sweep
  ([`STRUCTURED_LOGGING.md`](docs/STRUCTURED_LOGGING.md) §2g).
- **Log redaction reaches a `Map`'s string keys.** `new Map(request.headers)` logged `authorization` and `cookie` in clear; a string key is now
  matched as a property name is, so the entry is masked or removed, and a key of another type is still walked as a value.
- **A site `origin` carrying a control character is refused.** `v.url()` strips a newline, so an `origin` of `https://example.com/x\nAllow: /admin`
  passed and `renderRobotsTxt` wrote a forged `Allow:` line after `Sitemap:`.
- **`serveObject` sends no `Content-Range` on a `416` whose object size it never learned.** It sent `bytes */*`, which RFC 9110 §14.4 does
  not allow; a `416` with a known size still carries `bytes */<size>`.
- **A row that sets `disabled={false}` in a disabled `Menu.Group` activates, and the group's `Menu.LinkItem` rows are inert.** The group carried
  `aria-disabled`, which the client's inert-click guard reads on every ancestor, so it swallowed the row that opted out; it is now set on each
  row instead, a link row's as `aria-disabled="true"`. A `Menu.LinkItem` carrying `aria-disabled="true"`, from the group or its own prop,
  renders no `href` and carries `data-disabled`, so Enter, a middle click or a page without script no longer follows it.
- **A `<Form method="get">` whose htmx verb is a POST renders no hidden CSRF field**, only the `hx-headers` copy. Submitted without script,
  the browser sends it by GET, which put the token in the URL.
- **`Field` names its control only through an id that is a single id token.** A caller `id` holding whitespace no longer gives the caption
  an `id` and the control an `aria-labelledby` that resolves to nothing (`docs/UI_SSR_COMPONENTS.md` §1j).
- **`bindAttr` skips a binding whose attribute name the browser refuses**, with a warning, and binds the rest of the root. Before, the
  browser's `InvalidCharacterError` stopped every later binding and stranded the effects already made.
- **A theme flip during a held `challenge="submit"` press keeps the challenge.** The widget was removed and rendered again in the new theme,
  which discarded the running challenge and left the press waiting on a token that never came (`docs/UI_CLIENT_RUNTIME.md` §2f).
- **`parseColor` reads a `color-mix()` with two percentages as CSS does.** Percentages that do not sum to 100% are scaled to their share of
  the sum, a sum below 100% scales the alpha, and a pair summing to 0% or one above 100% returns `null`. The second percentage was ignored.
- **`convertSvgToSymbol` throws on a root `viewBox` that is not four numbers with a positive size**, naming the symbol, where it wrote
  `NaN` into the sprite. `buildCursors` throws on a cursor source with no root `<svg>`, naming the cursor and its file, where it dropped the
  cursor silently.
- **An announcement made while a nav drawer is open is heard.** `mountNavDrawer` inerted every sibling on the path to `<body>`, the
  `<Announcer />` included, which took its live regions out of the accessibility tree; the Announcer is now left out of the `inert`
  (`docs/UI_CLIENT_RUNTIME.md` §2m).
- **`loadSpriteGlyphs` gives up on a sprite fetch after 5 seconds**, resolving `{}` as for any other fetch failure, and the next call fetches
  again. A fetch that never answered held every render that awaited it.
- **`ACCEPTED_CONTRAST` states the ratios the shipped tokens measure**: `--status-warning-border` measures 1.27 on its strong fill in dark, and
  `--status-success-border` 1.99 and 1.26 in dark. A unit test now recomputes every row.
- **`Menu.Popup` merges its `labelledby` with a caller's own `aria-labelledby`**, as `Dialog` does, where the second replaced the first.
- **One swapped-in scope whose `setup` throws no longer stops the rest of the swap.** `ui/client/htmx` reports it and goes on to the next scope,
  then to the swap's field-error, failure and spinner announcements.
- **A non-HTML 4xx swaps nothing even when it sends `HX-Reswap`, and an `application/problem+json` one is spoken as its `title`.** Before, the
  header revived the swap, and `refuseAsProblem`'s raw JSON was read aloud.
- **`loadSpriteGlyphs` answers after the request that started a shared read has ended.** workerd refuses that promise to every later request,
  so each one threw until the isolate was replaced; a later request now reads the sprite afresh.
- **`readThemeTokens`, and so a baked cursor, reads only the rules its theme selector heads unconditionally.** A `:root` under `@media`, a
  compound `:root.dark`, a descendant `.dark .card` and a rule nested in the theme's block no longer leak into a theme's map, and a selector
  inside `@layer` is still read.
- **`convertSvgToSymbol` prefixes an id referenced as `URL(#id)` or as an `href` with space before the `#`**, both of which a browser resolves.
- **`parseColor` reads `rgb()` percentage channels, OKLCh chroma percentages and hue units, and mixes an achromatic `color-mix` operand at the
  other's hue.** `rgb(100% 0% 0%)` read as `#640000`, `oklch(60% 40% 250)` read 40% as a chroma of 40 rather than 0.16, and an unknown hue
  unit now returns `null`.
- **A markdown code fence writes only its language's first word as a class.** The default `code` handler cuts the language at the first ASCII
  whitespace, so an info string such as ```` ```x&#10;fixed&#10;inset-0 ```` writes `class="language-x"` rather than three classes a browser
  applies.
- **Repeated footnote calls no longer multiply a render's output.** Footnote calls are held to the reference budget, each spending 256 plus
  twice the length of its prefixed id; past it, a call renders as its source text with no back-reference (`src/render/markdown/README.md`).
- **A `parseMarkdown` unit-cache hit gives the document a fresh parse gives.** A paragraph's remainder after its definitions is marked
  `interrupting`, so it is not reused from a list item's entry for the same text. A GFM table cut from a paragraph starts at its header's first
  character, whether the header opened the paragraph or continued it.
- **`createFormSubmitAttrs` stops a double submit.** It writes `hx-sync="this:drop"`, so a second submit while the first is in flight is
  dropped. Its `disable: "this"` default disabled nothing on a `<form>`; pass `disable: "find [type=submit]"` to show the busy state on the button.
- **An embedded face maps a character above U+FFFF back to itself.** The ToUnicode CMap writes each destination as UTF-16BE, with a surrogate
  pair above U+FFFF, so copying or extracting `𝐀` no longer yields U+1D40.
- **A `PageNumber` set in a face that lacks one of its digits returns `err({ kind: "encoding" })`** where `render()` used to reject. The digits
  each page will carry are checked, not only the reserved zeros.
- **An Adobe CMYK JPEG keeps its colors in a PDF.** `createPdfImage` reads the APP14 Adobe marker and sets the new optional `PdfImage.decode`
  to `[1 0 1 0 1 0 1 0]`, which the writer emits as `/Decode`, undoing the inverted inks Adobe stores. Such an image used to draw as its negative.
- **`forge db seed apply` no longer prints a value it substituted into a seed.** A statement that fails on the scratch copy, or that a foreign
  key stops on load, is quoted as the seed's author wrote it, `${VAR}` and all. A database message that repeats a substituted value is
  withheld, and the scratch copy, which holds the substituted rows, is cleared once the check ends. At v0.8.4 the refusal quoted the expanded
  statement (`git show v0.8.4:src/tooling/db/seed/effect.ts`, line 50), so a CI log could carry an `ADMIN_TOKEN`.
- **The deploy-command judge reads `--dry-run` as wrangler does**, in `assessDeployCommand` and `validate-deploy-unarmed` alike.
  `--dry-run=false`, `--dry-run false`, a later `--no-dry-run` and a flag value that only quotes `--dry-run` no longer pass a wrangler upload
  as a dry run. `yarn <script>`, `pnpm <script>` and `bun <script>` are followed into the script `package.json` declares under that name.
- **`forge cf gen env` types a JSON object or array var as the parsed value the Worker receives**, `v.record(v.string(), v.unknown())` or
  `v.array(v.unknown())`, where `v.string()` refused every request; regenerate to pick it up. A binding name is written into its message as
  a string literal.
- **`forge db promote` prints a swap-back command naming `--root` and `--config`**, so it repoints the same config from any directory.
- **`composeSeedFixture` resolves a relative `path` against the root**, as the README's example passes one, and refuses a `../` that carries
  it out of the seeds directory. The outcome's `path` is the resolved one.
- **`stripAnsi`, `measureStringWidth` and `truncate` treat every OSC, DCS, SOS, PM and APC string as drawing nothing**, an unterminated one
  included, so `truncate` never cuts inside one. `forge release` prints a commit subject as text alone.
- **`forge release` reads a `major:` or `minor:` subject under any `log.decorate` or `color.ui` setting.** It passes `--no-decorate` and
  `--no-color`; a decorated or colored log read every commit as a patch.
- **`forge release` records no gate run that passed under `--allow-dirty` with a change the release does not carry**, so a later clean run
  gates again.
- **`forge db backup` and `forge db restore --from` stop waiting on a deployed export or import after an hour** (`D1_TRANSFER_DEADLINE_MS`),
  where they polled for as long as D1 answered `active`.
- **An asset rebuild no longer deletes a sibling output whose name extends its own.** `buildCSS` and `buildSprites` cleaned every file that
  started with their stem, so building `css/app.css` deleted `css/app.print.css`, and the manifest then mapped a file that was gone. Each now
  removes only its own output and that output's 8-hex hashed form. `buildJS` did the same to any `<entry>-*` file, so building `app` deleted
  `app-admin.js`; it now removes only `app.js` and esbuild's `app-<8-character hash>.js`.
- **`_headers` marks only hashed outputs `immutable`.** Under `--minify`, the one `publicPrefix` rule served every file there for a year,
  copied files, rasters, fonts and marks included. A changed logo then stayed stale in every browser that had fetched it. That rule now carries
  only the security headers. Each hashed CSS, sprite and JS output, and each bundle's `chunks/` directory, gets its own `Cache-Control`
  rule, and an unhashed file keeps the platform's revalidating default ([`ASSET_PIPELINE.md`](docs/ASSET_PIPELINE.md) §2b).
- **A font subset's `from` resolves against the root**, as its TSDoc and `listAssetInputs` already said. The build read it against the working
  directory.
- **`verify --reuse` with a `--config` table runs the gate.** Such a table keeps no receipt, but `--reuse` answered from the default table's
  receipt and skipped the stamp check.
- **`validate-deploy-unarmed`'s stamp covers the build output it reads.** Arming a `dist/` with the `.forge-armed` marker or banner now
  changes the stamp, so `--reuse` and `--affected` run the row again.
- **A failed step's full log is owner-only, and never written through a symlink.** The log and its directories under the shared temp
  directory are created `0700` and `0600`. A directory another user owns, or a symlink at the log's path, gets no log.
- **The rule register's patterns catch the forms they missed.** These include an aliased `ForgeIcon<string>` prop, `from "bun"` and bare
  `node:` builtins in Worker source, `issue?.message`, a scheme-less font host in the CSP and an array-form `use(["*"], …)`. Also a lowercase
  `"sha-1"`, an `importKey` of a classical curve, a typed `createKVStore<T>(…)`, an upper-case `…_SECRET` literal, a JSX
  `siteKey="…"` and a `[data-slot='…']` selector.
- **`serveObject` sends an object stored with a `Content-Encoding` compressed once.** workerd compressed the stored bytes again to the encoding
  the response named, so a gzip-stored object reached the client gzipped twice; the response now carries them as stored.
- **`createFakeAuthD1` rolls a failed batch back**, on the binding and on a session, as D1 does. A write ahead of the failing statement used to
  stay applied.
- **forge's lint rules catch the spellings they missed.** `exact-markup-assertion` reports `.startsWith`, `.endsWith`, `RegExp.test`, an
  `.indexOf`, `.lastIndexOf` or `.search` compared `>= 0`, a `.match` or `RegExp.exec` asserted only to exist, and markup bound by
  destructuring. `sql-in-loop` reports a `.batch`, a call gathered later rather than awaited, an optional call, and every per-item array
  callback. `sql-delete-authorized` reads every statement in a fragment, since D1 runs each of them in one `prepare`. `loader-no-header-mutation`
  follows an aliased `headers` and a quoted `loader` key, `platform-entry-motion` a `window.requestAnimationFrame`, `type-import-external` a
  local type exported through `export type { … }`, `vouched-message-env-key` an aliased or namespaced `createVouchedCheck`, the `sql` rules a
  `const` bound to `sql`, and the `aria-live` rules a template literal.
- **`--reuse` notices an edit git hides from `git add`**: a file marked skip-worktree or assume-unchanged, and a line-ending change the
  repository's attributes would normalize. **`--affected` selects a row whose `stamp` changed**, though no changed path touches its
  `watches`.
- **The gate's checks read what they skipped.** `validate-contrast` drops an earlier stylesheet's dark value when a later one restates the step
  as one value. `validate-dev-boundary` resolves a tsconfig `paths` alias, and the boundary checks see a `require()`. Every source walker follows
  a symbolic link. `validate-exports` honors a `!` negation in `files`. `validate-comment-budget` holds a block that opens with a directive and
  runs on to the budget, `validate-markdown` reads emphasis past an unclosed backtick, `validate-class-tokens` skips a fixture, and
  `forge-ui-platform-selector-list` reports, and honors an allow comment at, the list's own line.
- **`generateAssetsTypes` writes its default `.forge/assets.ts` under the config's root**, not the working directory, and a sprite source
  that parses to no symbol fails the build naming the glyph, where it was dropped from the sheet.
- **Every `forge` command accepts `--no-color` and `--color=<when>`**, which set the output's color and never reach the command's flags, and
  an error prints a control character from its input as an escape.
- **`forge release` refuses an untracked file the release does not carry, whatever `status.showUntrackedFiles` says.** The guard asked
  `git status --porcelain`, which that setting silences, so the gate ran and the tag was cut over a file the commit did not hold
  (`BUILD_TOOLING.md` §2a).
- **Every `forge release` git call ignores an inherited `GIT_DIR` and `GIT_INDEX_FILE`**, as the release commit already did, and the remote tag
  check gives up after 30 seconds with git's credential prompt off, reading the remote as unreachable rather than hanging.
- **`forge curate` never copies a symlinked `node_modules`**, which a `node_modules/` ignore rule does not match (`src/tooling/curate/README.md`).
- **`forge assets build` caches remote sprite sources under the config's root**, not the working directory, so a build run with `--root`
  reads and fills its own app's cache.
- **`forge cf gen env` types a binding only a named environment declares, optional, and a var an environment gives another type as the union of
  them**, as `wrangler types` does. The binding went untyped and unvalidated, and the var failed validation in that environment
  (`CLOUDFLARE_TOOLING.md` §1h).
- **A local `forge db restore` refuses a dump whose bytes do not hash to its sidecar's md5**, as the deployed import does
  (`DATABASE_BACKUPS.md` §4b).
- **`forge db migrate --json` writes its progress to stderr**, where it dropped it. A deployed run now names the Time Travel undo there, before it
  applies and again when a migration fails part way (`src/tooling/db/README.md`).
- **`forge db backup push` takes `--prefix`**, so a dump taken under a prefix other than `d1-backups` can be pushed back; it was refused as an
  unknown flag, and the prefix check then required `d1-backups` (`DATABASE_BACKUPS.md` §1).
- **A deployed backup or restore fails a D1 export download or import upload that stalls**, as every other request it makes does. The download
  waits at most the request timeout for an answer and 60 s between chunks; the upload fails once its body is taken no further for the request
  timeout. An R2 object body is now timed per read, so a body its reader takes late is not failed, and a cancel reaches a body nothing has read.
- **`forge release` writes compare links only to an `https:` base.** An scp-like ssh, `ssh://`, `git://` or npm shorthand `repository` is
  rewritten to its `https:` form; any other form, `http:` included, writes no compare link, where it was used as written.
- **`createNoBuildStep` declares no `watches`, so a consumer's table holding it selects.** Its default watched `src/tooling/gate/**`, forge's
  own source path, and `forge verify` refuses a table whose glob names no directory in the tree.
- **A red `forge verify` run that cannot withdraw the receipt says so.** A stamped receipt it cannot rewrite is removed, and one it can neither
  rewrite nor remove prints a line naming the file, since `--reuse` could otherwise answer from the earlier green run.
- **`PW_TEST_CONNECT_HEADERS` that is not JSON throws forge's fixed message**, where `readPlaywrightServers` threw the raw `SyntaxError`,
  which quoted part of the value, such as an `Authorization` fragment, into the log.
- **`validate-contrast` says a mapping file declares a property "with `light-dark()`"**, the form it reads, where it said "under `.dark`".
- **`validate-node-exports` counts the `forge.node` exports in its summary**, and `forge/ui-platform-smooth-scroll` writes "honored".
- **Gate glosses state what the check does.** `JsxCheckOptions.pragmas` is matched exactly, one block comment each among those opening the
  file, not as substrings. `validate-class-tokens` reports a token that near-misses a declared utility, not every token without CSS.
  `lintPlugin` loads from `@y-core/forge/tooling/lint/plugin`. The `db` preset option emits `db:types` too, and the `tooling/gate` README
  lists `validate-compatibility` with its `compatibility` option and names the one check config type `tooling/gate/types` carries.
- **A PDF of user-sized input answers its refusal under V8 instead of throwing.** A `Table` of about 120k rows, a container or `Table` row
  of that many children, or a run of about 130k words spread its sizes into `Math.max` and threw `RangeError: Maximum call stack size
  exceeded` from `render`, where it should answer `max-pages`. Every such maximum is now a fold.
- **A forge-built answer inside the chain carries the consumer's CSP alone.** An `onError` page with no CSP of its own, the fallback `500`,
  the default `404` and the `405` filled in the baseline `default-src 'none'`, and `mergePendingHeaders` then appended it after the queued
  policy, so both were enforced and the page's stylesheet, images and nonced scripts were blocked. Each baseline name the chain has queued is
  now left off (`FORGE_ERRORS.md` §5b).
- **`createPageShell` and the bare floor render `meta.jsonLd`.** They never passed `renderMetaTags` a nonce, so the structured data was dropped
  silently; they now pass `getNonce(c)` (`ROUTING_AND_MIDDLEWARE.md` §6d).
- **Core-runtime glosses state what the code does.** `PageMeta.title` no longer claims to default `og:title` and `twitter:title`;
  `SignedCookie.rotating` reports only that the ring holds more than one key; the `testing` README says a bare `createD1Client` counts no
  query budget; the `router` README's guard-group example carries the `csrf` policy it needs to pass a form post; and every option type in
  `storage/kv`, `storage/db` and `storage/r2` carries a summary.
- **`forge cf sync zone --commit` reports a refused write as `could not write the phase`**, where it said `could not read the phase`.
- **A sprite group key that cannot name an export is refused by the config schema**: one not starting with a letter, such as `24px`, or two
  that yield the same export, such as `ui-x` and `ui_x`. Each wrote a generated assets module that did not compile.
- **`copyAssets` refuses a directory, naming the entry**, where it threw a bare `EISDIR`; a copy entry names one file.
- **A sprite build fails when it cannot remove a stale sheet**, where it swallowed the error and left the stale hashed file beside the new one.
- **`applyJsoncEdits` refuses two edits inserting the same missing key**, which it wrote twice, as it already refused two replacing one value.
- **`bindControls` is idempotent per root**: a second call on a bound root returns the first disposer and adds no listener, as
  [`UI_CLIENT_RUNTIME.md`](docs/UI_CLIENT_RUNTIME.md) §2 promises. A second binding made every press on a multiple-selection button group
  toggle twice, so the press did nothing (`git show v0.8.4:src/ui/client/bind.ts`, line 92).
- **`registerLazyImport` is idempotent per element, and loads on any intersecting entry of a delivered batch.** A second registration ran
  `init` twice on one element, and a batch whose first entry was a stale not-intersecting one left the module unloaded until the element
  left and re-entered the viewport (`git show v0.8.4:src/ui/client/lazy.ts`, line 39) (§3b).
- **A malformed `data-island-state` is reported by its length or JSON type, never its content.** `hydrateState` echoed the whole payload
  into the error `resume` logs, and carried the parse error that quotes it again (`git show v0.8.4:src/ui/client/resume.ts`, line 259).
- **`splitLightDark` answers `undefined` for a value that only starts with a `light-dark()` call**, such as `light-dark(a, b) var(--x)` or
  `light-dark(a, b))`, as its TSDoc says, rather than a malformed branch (`git show v0.8.4:src/ui/contracts/theme/theme-contract.ts`,
  line 173).
- **`matchPreset` names `neutral` at zero gray tint whatever the gray hue**, since the hue then changes no byte of the scheme; it answered
  "custom" (`git show v0.8.4:src/ui/contracts/theme/theme-contract.ts`, line 112).
- **`createFlash` treats an option passed as `undefined` as one left out**, so `path: undefined` keeps `Path=/`; it dropped the attribute
  (`git show v0.8.4:src/ui/server/flash-cookie.ts`, line 26). `FlashCookieOptions`, `FlashMessage.title` and the optional props of `Flash`,
  `FlashOob` and `FlashContainer` accept `undefined` under `exactOptionalPropertyTypes`.
- **`renderMetaTags` renders `meta.jsonLd` without a nonce where it is handed none**, rather than dropping it. An `application/ld+json`
  element is a data block, which CSP's `script-src` never governs, so the drop cost a page its structured data for nothing
  (`git show v0.8.4:src/app/meta.tsx`, line 37) ([`ROUTING_AND_MIDDLEWARE.md`](docs/ROUTING_AND_MIDDLEWARE.md) §6d).
- **The `testing` markup helpers match a selector only where an attribute starts**, so `findTag(html, "hidden")` no longer answers an element
  whose `class` holds the word `hidden`. A selector whose quote is left open, such as `class="lead`, still matches the start of that value
  (`git show v0.8.4:src/testing/markup.ts`, line 11).
- **A `Config` store whose schema resolves to `null`, or another falsy value, resolves once per `env`**, as any other does; it was re-parsed on
  every `get` (`git show v0.8.4:src/config/config.ts`, line 114).
- **`resolveToken` follows a `var()` fallback that is itself a `var()`** to its literal; it returned the inner `var()` unresolved, so a cursor
  color behind one failed to parse (`git show v0.8.4:src/ui/assets/build/css-tokens.ts`, line 85).
- **`cn` keeps both of two variant stacks that differ in order around a pseudo-element, `*`, `**` or an arbitrary variant**, since each styles a
  different element; `cn("hover:before:h-4", "before:hover:h-5")` dropped the first (`git show v0.8.4:src/ui/core/utils/cn.ts`, line 71).
- **A `cva` variant value naming an inherited `Object.prototype` key resolves to no class**, where `"constructor"` wrote
  `function Object() { [native code] }` into the class attribute (`git show v0.8.4:src/ui/core/utils/cva.ts`, line 24).
- **`rounded-field`, `rounded-box` and `rounded-selector` keep their radius inside a shadow root**: the compiled theme no longer declares
  `--radius-field: var(--radius-field)` on `:host` (`git show v0.8.4:src/ui/assets/css/theme-base.css`, line 172).
- **A `Toolbar.Separator` inside a `Toolbar.Group` runs across the group's own axis**, so a horizontal group in a vertical toolbar draws an
  upright rule; it took the toolbar's (`git show v0.8.4:src/ui/core/toolbar.tsx`, line 90).
- **The email-code factor flushes its logger before a failed issue settles**, so an `auth.email-otp.address.failed`, `.issue.failed` or
  `.deliver.failed` written inside a deferred sign-in or sign-up lands before the isolate can suspend, whichever logger the flow holds
  (`git show v0.8.4:src/auth/factors/email-otp.ts`, line 116).
- **`checkAuthKeysRetirable` refuses a ring whose active key id is not the shape `importAuthKeyRing` derives**, naming it, as
  `purgeStaleTotpSecrets` does. A short id counted every secret as sealed under another key (`git show v0.8.4:src/auth/stores/factors.ts`,
  line 242).
- **The verify page rounds a resend wait up**: it says "1 second" where it said "0 seconds" or "1 seconds" beside a held control, and never names
  a shorter wait than the factor enforces (`git show v0.8.4:src/auth/web/views/verify.tsx`, line 30).

- **`forge cf sync` refuses a Cloudflare Pages config before any request without `--commit` too**; it listed the token's accounts first.
- **`forge cf sync` reads `IS_SANDBOX` from the environment it was given**, as it reads the credentials, so an embedder's or `forge cf apply`'s
  injected `IS_SANDBOX=1` refuses a secret write or a data-destroying delete (`git show v0.8.4:src/tooling/cf/account/commands.ts`, line 434).
- **An unset Workers Builds deploy command reads as one sentence**: `unset, so Workers Builds runs "npx wrangler deploy" directly`, where it
  named the command twice.
- **A `package.json` whose top level is not an object is refused as "not a JSON object"**, where `forge cf sync` called it invalid JSON or, for
  an array, read no Bun pin at all.
- **A cursor listing marked truncated with no cursor is refused** as incomplete, where it read as the whole account.
- **The Workers Builds deploy-command check judges a dry run per command**, so `sh -c 'wrangler deploy --dry-run; wrangler deploy'` no longer
  excuses its real upload, and reads a shell's combined option such as `bash -lc` as `-c` (`forge cf sync`'s `ci` section).
- **`forge cf secret rotate` reads the serving selector again just before it writes**, refusing if a deploy moved it since the guards were
  judged (`src/tooling/cf/README.md` "When a rotation is refused").
- **`forge cf secret set --adopt` on a deployed Worker says when the other slot is already set**: Cloudflare never returns a value, so the two
  keys were not compared.
- **`forge assets sprites` caches a remote source under the app root**, as `forge assets build` does, not under the working directory.
- **The CSS and JS stages fail when a stale output cannot be removed**, as the sprite stage does; each swallowed the error and left the stale
  file in the deploy tree.
- **`favicon.svg` takes `lightColor` and `darkColor` on every path, circle, ellipse, polygon, polyline and rect**, its style the root's first
  child, and a master with no `<svg>` root holding content is refused. Only `<path>` elements were colored, and only when the master had one.
- **`marks` reads a source outside the app root**, as every other local read does; it refused one as escaping "the asset root".
- **An output named `..well-known.txt` or `..foo.css` stays inside the asset root**; `joinWithinBase` refused any name starting with `..`.
- **`loadState` returns an empty state for a state file that is not an object of strings**, where `hasChanged` then threw.
- **A remote sprite source spelled `HTTPS://` is fetched**, as the schema reads it; the build read it as a local path.
- **`createPdfRenderer().render` rejects the promise it returned** when a component throws while JSX is lowered, where it threw from the call.
- **`createPdfImage` refuses a 12-bit JPEG by name**, which it embedded as `/BitsPerComponent 12` under `/DCTDecode`, a depth PDF does not
  admit. A hand-built `PdfImage` whose `filter`, `bitsPerComponent`, `width` or `height` is not one `createPdfImage` writes is refused with kind
  `"image"`, so `filter` can no longer carry dictionary entries into the file.
- **A PDF `Path` or `Panel` with a gradient fill and a stroke draws its stroke**, which the shading's clip dropped.
- **`convertSvgToMark` reads a shape's own attribute**, not one whose name ends in it (`id` as `d`, `stroke-width` as `width`, `rx` as `x`), and
  reflects an `S` or `T` control point only after a curve of the same kind. `readPostScriptName` decodes a Unicode-platform name as UTF-16BE.
- **`readPdfAttachments` names a `/FlateDecode` stream that does not inflate** rather than passing the runtime's decompressor message through.
- **The markdown viewport's task checkbox** ticks on the primary button only, so a right-click no longer edits the document, and is named by its
  task's text rather than an English "Task done". A callout opened with a tab after `>` is decorated as the page renders it.
- **The viewport's `html` rendering renders the same text again after a render of it threw**, where it kept the old HTML. A `replace` of a long
  text whose line diff would cost more than two million comparisons is applied as one change.
- **The markdown README's SVG-fence rules give every rule `urls`**, so the app's URL policy judges a drawing's links; the PDF attachments
  example sends a fixed 422 body and logs the reason.

- **The `unbounded-update` lint reads only an `UPDATE` statement**, so a foreign key's `ON UPDATE CASCADE ON DELETE SET NULL` no longer stops
  compose as a forge bug.
- **Compose adds a column whose `DEFAULT` or quoted name holds a run of whitespace as written**, where it collapsed the run.
- **A recorded load ends an unterminated last statement on a line of its own**, so a trailing `-- note` no longer swallows forge's history row.
- **A stale-lock takeover puts back a fresh lock written over an unreadable stale one**, and refuses, rather than displacing it.
- **`forge db migrate --rehearse` holds a local dump to its sidecar's md5 before loading it**, as a restore does
  ([`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §5).
- **The backup census names a carriage return beside the two characters `\r`** in [`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §2 and
  in its warning; miniflare's dump changes it as it changes `\n`.
- **`forge release` writes the new version into `package.json` and changes no other byte**, where it re-serialized the whole manifest.
- **`forge` names `config/commands.config.ts` when its default export is not an array of commands**, where every invocation failed with a
  bare `TypeError`.
- **A JSONC edit that inserts into an empty object keeps the comments inside it**, and the parser refuses an unterminated string.
- **A git listing over a mebibyte is read whole**, so a large work tree is no longer reported as outside one.
- **A grid header is truncated to its shrunk column**, a hard-broken styled word keeps its style on every line, and `wrapLines` reads each
  parameter of a compound SGR such as `ESC[0;31m`.
- **`cn` keeps a background color beside a `bg-[url(…)]` whose URL carries a scheme**, such as `https:` or `data:`. It read the scheme's colon
  as a type hint, so the image took the color's group and deleted it (`git show v0.8.4:src/ui/core/utils/class-groups.ts`, line 2145)
  ([`UI_CLASS_COMPOSITION.md`](docs/UI_CLASS_COMPOSITION.md) §1c).
- **`verifyPasskeyAuthentication` refuses an empty credential id, one past `AUTH_PASSKEY_ASSERTION_ID_MAX` and one outside
  `AUTH_PASSKEY_ASSERTION_ID_SHAPE` as `unrecognized`**, spending the challenge and never asking the credential store. Only the passkey factor
  checked the id, so a direct caller sent an id of any length to `findByCredentialId` (`git show v0.8.4:src/auth/passkey/authenticate.ts`,
  line 60).
- **`resolveAuthView` sends an anonymous request to sign-in with the return-to `requireAuth` carries**, under the options' `returnParam`, so a
  host embedding a `require-auth` view returns the visitor to the page asked for (`git show v0.8.4:src/auth/web/resolve.tsx`, line 918)
  ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §6).
- **Two `AuthWebOptions` with different `resolveServices` on one request each get their own services.** The per-request memo held one
  value for the process's every option set, so the second was served the first's (`git show v0.8.4:src/auth/web/options.ts`, line 17).
- **`bindControls` and `bindText` treat a `null` or `undefined` signal as unset**: the control is painted empty and the text written empty,
  as `bindAttr` removes the attribute. A control seeded with `null` showed and submitted the text "null", and a group item tagged "null" was
  chosen.
- **`Input`'s `format` puts back what the reader typed when a sanitizing type (`type="number"`) refuses the formatted value**, then retires.
  The first blur left the field empty.
- **The narrow-viewport query is `(width < 48rem)`, the exact complement of Tailwind's `md`.** `(max-width: 47.99rem)` left a band of
  fractional widths where the CSS laid out the drawer and no controller armed it.
- **`Form` renders no hidden CSRF field for a GET or DELETE verb spelled `hx-get:inherited` or `data-hx-get:inherited`, or for an
  `hx-method:inherited`**, which htmx 4 reads on the form itself, and merges its token into a caller's `data-hx-headers`. The token went into
  the query string, and the caller's headers were dropped.
- **The dialog scope's `close` listener ends with the scope**, and a scope resumed again over a dialog still open re-arms it, so the open-modal
  marker is still dropped on close.
- **A live ratio's text truncates to two places**, so a ratio just under its floor never reads as the floor beside a ✗.
- **A PDF running header under `defaultFont` wraps in the default face**, as the footer does; it was wrapped at Helvetica widths and drawn
  in the default face, so its painted height differed from the room reserved for it.
- **A letterhead mark's translucent ink stays on its own path.** An ink's alpha was set outside any `q`/`Q`, so an opaque path after it, the
  letterhead wording and the rest of the document drew translucent.
- **A PDF line never breaks at a no-break space** (U+00A0, U+2007, U+202F), and keeps it as written rather than as an ASCII space.
- **A task due date in the years 0001 to 0099 is kept**; `Date.UTC` read those years as 1900 to 1999, so each was refused as no date.
- **`toggleTask`, `unitTaskBoxes` and `continueList` read a unit as the document holding it does.** A unit that scans differently alone, one
  opened on a line interrupting a paragraph or opening with U+FEFF, was toggled or continued where the renderer shows plain text.
- **`checkNamespaceGraph` attributes files under its `sourceDir`.** Any root but `src` attributed no file to a namespace, so the gate passed
  every undeclared and leaf edge; `findOwningNamespace`, `buildGraph` and `diffEdgeModules` take an optional trailing `sourceDir`.
- **`checkImportBoundary` holds a feature slice to the `guarded` trees**, as it holds the core. A slice importing a guarded tree that no feature
  owns passed; a slice that itself sits inside a guarded tree still may.
- **`checkDevBoundary` judges a `#` entry whose deployed target is a bare specifier** against the `forge.devOnly` list, `*` substituted, so
  `"#fakes": "@y-core/forge/testing"` no longer carries a dev-only subpath into production.
- **`resolveFixtureReaders` follows a namespace or default import of a fixture, and a fixture reaching another fixture's reader**, so
  `validate-cross-engine-tags` sees an engine read made through either.
- **`checkAssetManifest` fails a manifest value that resolves outside `publicDir`**, even where the file it names exists.
- **`canonicalizeModuleSource` keeps every string literal byte for byte**, so `validate-class-groups` and `validate-design-scale` report a
  whitespace edit inside a generated group or scale value as drift.
- **`checkMenuNaming` reads `id`, never a `data-id` before it, and stops a popup's props only at a `children` prop**, not at the word inside an
  earlier prop's value.
- **`fixMarkdown` leaves trailing whitespace inside a fence, an indented code block and frontmatter alone**, which the check already calls clean.
- **`checkModernCss` applies a deferral to a Tier B or C rule too**, where it reported the violation and called the entry stale.
- **A runtime run whose every selected row is untouched is green and records its receipt**, where it exited 1 saying every step was skipped.
- **The stuck-receipt line names the receipt where `git rev-parse --git-path` puts it**, not `.git/forge-verify-receipt.json`.
- **`promoteUnreleased` refuses a `version` that is not bare `X.Y.Z` and a `date` that is not a real `YYYY-MM-DD`**, where it wrote a heading
  its own `parseChangelog` refuses.
- **`forge/platform-text-pretty` leaves a display heading to `forge/platform-text-balance`**, so `max-w-prose text-3xl text-balance` passes
  both rules.
- **`checkChangelog` refuses a section-digest manifest that is not a JSON object of digest strings**, naming the manifest, where it threw on
  unparseable JSON or `null` and reported a non-string digest as an edited section.
- **`warden natives` names an unparseable `package.json`** rather than dying on a bare `SyntaxError`, as `warden sync` already did.
- **A `warden:duplicates` warning names the repository's own side of the pair, repository-relative**, where it named the first side's
  canon-relative path, which no file in the repository opens.
- **`createWardenStep`'s catalogue check compares `CATALOGUE.md` byte for byte**, where a comparison that erased whitespace passed merged list
  items and run-together words.
- **`validate-comment-budget` reads a `forge curate` marker as a directive, not a comment**: `feature:<feature>`, its `:begin` and `:end` forms
  and a list of features, in a `//` comment or a one-line `/* */`. A marker above a test case, on an assertion, in a comment run or above a
  helper was counted as a test-intent comment, a run line or a helper summary, so an app had to restructure a test to keep a marker the curation
  needs (`git show v0.8.4:src/tooling/gate/checks/comment-budget-parse.ts`, line 91). Curate and the gate now read one marker grammar, so a
  marker naming a feature no manifest can spell, such as `feature:Showcase`, is refused as malformed where curate called it an unknown feature.

### Migration

Take these steps in order.

1. **Export `CLOUDFLARE_API_TOKEN`** wherever `forge cf` or `forge db` runs, and set it as a Workers Builds build secret for both the deploy
   and the Preview command. The deploy verbs' secrets check needs Workers Scripts Read; `forge cf sync --commit` needs Workers Scripts Edit
   (`src/tooling/cf/README.md` "Setting up credentials").
2. **Drop `--account-id` and `--api-token`** from every script and Workers Builds command. Where the token reaches more than one account, set
   `account_id` in the wrangler config or export `CLOUDFLARE_ACCOUNT_ID`.
3. **Declare the app's secrets.** Add `src/app/secrets.ts` (`export const secrets = defineSecrets(…)`), read each key root through `secret()`
   in place of a parsed `*_KEY_RING`, and add `secrets.fixtures.ts` beside it (`src/config/README.md` "Declaring your secrets", "Giving tests a
   value for each secret").
4. **Add `.forge/` to `.gitignore`**, and replace a `.forge` or `.forge/secrets` that is a symbolic link with a real folder. `forge cf secret
   set`, `--adopt` and `forge cf dev` refuse to write until both hold.
5. **Carry each existing key into its slot** before the first `forge cf sync --commit` or `forge cf dev` generates one: pipe the ring's first
   key into `forge cf secret set APP_KEY_A --adopt`, and a second key into `APP_KEY_B` in its own run. Do it locally, and on the host with
   `--env X` or `--remote` for each deployed Worker; in Workers Builds, before you push the migration commit. Repeat for `AUTH_KEY`
   (`src/tooling/cf/README.md` "Carrying an existing key into a slot"). Where one root replaces several old secrets, as `APP_KEY` can replace a
   signed-URL ring, `CSRF_SECRET` and `SESSION_SECRET`, adopt the key whose tokens matter most, such as the signed-URL ring's first key into
   `APP_KEY_A`; `--adopt` refuses a value that is not a valid slot key. The cut-over invalidates every token under the other folded secrets:
   CSRF tokens and sessions in flight.
6. **Move each provided value out of `.dev.vars`** with `forge cf secret set NAME`, then delete `.dev.vars`, any `.dev.vars.<env>`, a committed
   `.dev.vars.example` and `.secrets.local.json`, and each `.env*` line naming a declared secret or a var. Put a local var that is not a secret,
   such as `FORGE_DEV_ORIGINS`, under `dev.vars` in `.forge/settings.json`. Leave `SITE_ORIGIN` out of the declaration and each
   `secrets.required`: `forge cf dev` sets it from the profile's `origin`, and a deployed environment sets it as a var, optional in the env schema.
   A unit or seam test's hand-built `env` adds each root's selector, such as `APP_KEY_ACTIVE: "A"`, for `secret()` to resolve, and a workerd spec
   moves each secret value from `serveWorker`'s `vars` to its `secrets`.
7. **Declare `env.dev` in the wrangler config** where it declares other environments, or where you rotate locally: `forge cf dev` serves
   `env.dev` unless `.forge/settings.json` names another, and a local `forge cf secret rotate` flips only its selector.
8. **Replace every `forge cf deploy|upload|preview|dev -- …` with the verb's own flags**, in scripts, workflows and Workers Builds commands.
   `deploy`, `upload` and `preview` take `--env`; `upload` takes `--config` and `--preview-alias`; `preview` takes `--preview-name`. `forge cf
   dev` reads its settings from `.forge/settings.json`, and a Playwright config reads its server from `readTestServer()`. Drop every `--secrets-file`, `--name`, `--worker-name` and direct `wrangler deploy`, `wrangler versions upload`,
   `wrangler preview` or `cloudflare/wrangler-action`, and set each secret a `--secrets-file` supplied with `forge cf secret set NAME --env X`.
   End the Workers Builds build command with `forge verify`, after the install and the asset build, and set the deploy command to
   `forge cf secret status --env X --check && forge cf sync --env X --commit && forge cf deploy --env X`
   (`src/tooling/cf/README.md` "Running the checks in the deploy pipeline").
9. **Run `warden sync`, then `forge verify`.** Where a boundary row fails on a tsconfig `paths` or `baseUrl` alias, import the module from a
   side of the boundary that may reach it, or move it; where `tsconfig.json` does not parse, fix it.
10. **Before the first `forge cf sync zone --commit`, delete in the dashboard each zone rule an earlier forge wrote**: the firewall rule
    described `Allow-list: <apex> served surface`, or your `allow.description`, and the redirect described `Redirect <hosts> to <apex>`. Left in
    place, each stays as a foreign rule beside forge's new one, and a stale allow-list keeps challenging every path you allow later. Then
    dry-run `forge cf sync` and `forge cf sync zone`, without `--commit`, and confirm that every foreign zone rule reads `kept` and none is
    forge's. Read each `stale` secret row: nothing deletes it until you name it.
11. **Once the new Worker serves and nothing reads the old secrets, delete each by name**: `--prune-key` for each `*_KEY_RING` or slot, as in
    `forge cf sync --env X --commit --prune-key APP_KEY_RING`, and `--prune` for each plain secret a root replaced, such as
    `--prune CSRF_SECRET,SESSION_SECRET`. Each flag refuses the other's names, and each `stale` row names the flag that deletes it.
12. **Deploy only through Workers Builds.** Connect each Worker to its repository, set the build command to end with `forge verify` and the
    deploy command to the `forge cf deploy` chain of step 8, and the Preview command to `forge cf preview`, then deploy by pushing to the
    connected branch. Delete every GitHub Actions step and
    local script that deploys, and keep every token holding Workers Scripts Edit out of agent workspaces (`src/tooling/cf/README.md`
    "Deploying").
13. **Put `requireAuth` in front of every hand-wired `requireAdmin`, `requireEnrollment`, `requirePendingEnrollment` and `requireFreshStepUp`,
    and in front of every route that embeds a guarded `resolveAuthView` or mounts an account, enrollment or admin action by hand.** A
    `resolveAuth` mounted globally no longer stands in for it.
14. **Give every `turnstile` on a `definePage` or `defineAction` route an `action`**, and render the same value as the form's widget
    `data-action`. Move a `verify` that returned `expectedAction` into `action`; one that returns `expectedHostname` stays as it is.
15. **Split the health route.** Map the public route to `serveLiveness`, and the deep checks to a second route whose `createHealthCheck` or
    `handler` passes `access`: `createSharedSecretCheck("x-health-secret", (env) => …)` over a secret declared in `src/app/secrets.ts`. Point
    the uptime monitor at the deep route with that header (`src/app/README.md` "Reporting whether the app is healthy").
16. **Give every auth map that holds a route a group of its own, and every `admin` group `require-admin`.** Move a route spread straight into the
    `admin` map into a nested map. Add a group to `groups` for each map under `auth`, `account` or `admin` that holds a route and that no group
    names. List `require-admin` on each `admin` group. Set `admitsNonAdmins: true` instead on an `admin` group that non-administrators are meant to
    reach. A route in a map a group already names needs nothing new. `createAuthGuards` names each route it refuses.
17. **Delete your email-change confirm route and point `confirmUrl` at forge's**, `paths.account.emailChangeConfirm.show(null, { searchParams:
    { token } })` on your origin. Add `account.emailChangeConfirm` to a `groups` table of your own, and render `state` in an
    `EmailChangeConfirmView` override (`src/auth/README.md` "Completing an address change"). A `UserStore` of your own takes `held` on `changeEmail` and adds
    `AND email_key = ? AND email_change_requested_at = ?` to its `UPDATE`. Every `AuthUser` your own code builds sets `emailChangeRequestedAt`.
18. **Map the authenticator-app begin routes where you map the auth route maps yourself.** Hand `createTotpManageActions`' `totpBegin` and
    `totpReplaceBegin` and `createTotpEnrollActions`' `totpBegin` to `app.map`; `registerAuth` and `registerAccount` already do. A `ChallengeStore`
    of your own adds `peek(key)`, the `take` read without the delete. A replaced `enrollTotp`, `accountTotp` or `accountTotpReplace` view renders the
    `unstarted` state as a form posting to `beginPath`.
19. **Rename each import of a renamed factory** per the Breaking Changes table: `cors` to `createCors`, `authRoutes` to `defineAuthRoutes`,
    and so on. Keys, options and types are unchanged: a guard group's `rateLimit:`, the chain's `requestId` option and every `*Options` type
    keep their names. A test asserting a thrown message updates the function name it quotes.
20. **Rename each import of a function renamed for what it does** per the second rename table in Breaking Changes, barrel by barrel:
    `hxAttrs` to `createHxAttrs`, `htmlResponse` to `createHtmlResponse`, `env` to `createEnvRef`, `result` to `captureResult`, `uuidv7` to
    `generateUuidv7`, and so on. Rename only the import and its calls: a `c.env`, a `result` variable, a `loading="lazy"` attribute and an
    `ok:` key are other things that share a spelling. A test asserting a thrown message updates the function name it quotes, such as
    `createHtmlResponse:` or `convertUuidToBytes:`.
21. **Rename each import of a `testing`, `relax` or `tooling` function** per the third rename table in Breaking Changes: `fakeD1` to
    `createFakeD1`, `attrOf` to `readAttribute`, `defineSteps` to `defineStepsConfig`, `cloudflareWorkerSteps` to
    `createCloudflareWorkerSteps`, `commentBudgetStep` to `createCommentBudgetStep`, `tier` to `createTierRef`, `forgeSchema` to
    `deriveForgeSchemaSpecifier`, and so on. `config/steps.config.ts` and `playwright.config.ts` are where most of them are imported. The step
    labels are unchanged, so a script that runs `verify --only <label>` keeps working. Rename only the import and its calls: `tooling/assets`'
    `env` and `flag` become `createBuildEnvRef` and `createBuildFlagRef`, while an `import.meta.env` or a `c.env` stays as it is. A test that
    spies on a fake by name updates it, and a test asserting a thrown message updates the function name it quotes, such as
    `matchesAllowExpression:` or `deriveTotpCodes:`.
22. **Rename each import of a `warden` function** per the fourth rename table in Breaking Changes: `wardenAppSteps` to
    `createWardenAppSteps`, `docsStep` to `createDocsStep`, `wardenStep` to `createWardenStep`, `fnv1a` to `hashFnv1a`, `parseId` to
    `parseCorpusId`, and so on. `config/steps.config.ts` is where most of them are imported. The step labels are unchanged, so a script that runs
    `verify --only <label>` keeps working. Replace a call to `glossary` with `parseQuickReference` from `@y-core/forge/warden/checks`. Rename
    only the import and its calls: a `bindings` option, a `headings` variable or the `warden show` command are other things that share a
    spelling.
23. **Compose the auth migration** with `forge db migrate compose` and review it: it drops `auth_security_events_at`, recreates the
    changed auth indexes, adds `auth_access_tokens_lapsed`, rebuilds an existing `auth_sessions` in its new column order with `UNIQUE (id)` in place of `auth_sessions_id`, adds
    `auth_user_tombstones` with its trigger, adds `failed_total` and `locked_at` to `auth_factors`, rebuilds `auth_otp_state` on
    `(user_id, binding)`, and creates `auth_otp_budget`. Apply it before the
    new Worker deploys: without the columns every emailed code asked for or guessed, every authenticator-app or recovery-code guess and every
    passkey step-up answers 503. Delete any `auth_otp_state` row whose `binding` is `NULL` before you apply it, or the rebuild fails on
    `NOT NULL`; only a release older than `binding` wrote one, and its visitor asks for a new code. A code pending at deploy, bound or not,
    reads as expired once the migration has run, because `auth_otp_budget` starts empty; its visitor asks for a new one. A store written by
    hand passes the confirmed hash to `RecoveryCodeStore.commit`; a caller of `AdminUserStore.search` pages with the last result's `emailKey`;
    a `FactorStore` written by hand implements the new `countAttempt` and clears `failed_total` and `locked_at` wherever it clears
    `failed_attempts`. A `FactorStore`, `CredentialStore`, `RecoveryCodeStore` or `OtpStateStore` written by hand implements the new
    `recordVerification`, `recordUse`, `consume` or `clear`, each recording `factor-guesses`, and a direct caller of
    `verifyPasskeyAuthentication` passes `origin`. An `AdminUserStore` or `AdminUserService` written by hand implements `clearLocks`. A store written by hand also revokes the user's access tokens in `changeEmail`'s and `consume`'s batch. An
    `OtpStateStore` written by hand implements the new `issue`, `countAttempt` and `unlock`, and `resetFactors` clears the email-code lock.
    Pass `unlockUrl` to `createAuthRequestServices`, and handle `otp-unlock` in your `AuthNotifier`.
    Where you map the auth route maps yourself, map `auth.unlock` to the `loadUnlock` page, `auth.unlockSubmit` to `createUnlockActions`'
    `unlockSubmit`, and the admin `users.clearLocks` to `createAdminUserActions`' `clearLocks`; `registerAuth` and `registerAdmin` already do.
24. **Pass `web: options` to `createAuthGuards`**, the `AuthWebOptions` you hand `registerAuth`, and delete `returnParam` from its `auth`
    option. If you set one there, set it on `AuthWebOptions.returnParam` instead.
25. **Import `validateBindings`, `validateEnv` and `ConfigKey` from `@y-core/forge/context`**, not from `@y-core/forge/app`.
26. **Rename each British-spelled name to its US spelling** per the spelling rename table in Breaking Changes: `requireEnrolment` to
    `requireEnrollment`, `createAuthGuards`' `enrolment` option to `enrollment`, `FactorStore.enrol` to `enroll`, and so on. Match the reason
    `"unrecognized"` and the resolution `"enrollment-required"` where you matched the old values. Replace every link to `/auth/enrol/…` with
    `/auth/enroll/…`, and rename the `enrol` key of an auth route map you hand-wire. In your own code, rewrite each
    `// row-removal-authorised-by:` comment as `// row-removal-authorized-by:`, and `forge/sql-delete-authorised` in a lint config or disable
    comment as `forge/sql-delete-authorized`. A test that selects `data-ref='passkey-enrol'` or asserts a message naming an old function
    updates the name it quotes.
27. **Pass the acting session's `AuthFactorCaller` to every `beginEnrollment` and `peekEnrollment` you call**, the same value you pass
    `completeEnrollment`. A factor service you wrote yourself may ignore the argument.
28. **Keep `require-fresh-step-up` on the `account` group** of a `groups` table you pass `createAuthGuards`, and mount `requireFreshStepUp`
    in front of the account passkey page and `createPasskeyAccountEnrollActions` where you wire them by hand: without it account passkey
    enrollment is refused. A test expecting the page's `302` to verify expects `303`.
29. **Read `"unavailable"` where code of your own calls `AuthEmailChangeFlow.confirm` and handled an `AuthStoreError`.** A confirm route you
    deleted under step 17 needs nothing.
30. **Drop `nonces` from `createSigninFlow`'s options**, and any import of `AuthDecoyStores`.
31. **Rewrite any `ring` or `kv` still written as `(c) => c.env.X` to `(env) => env.X`**, and drop a test asserting the "this resolver is handed
    `env`" message.
32. **Select the passkey list's mandatory reason by `data-ref="credential-mandatory"`**, not by `#passkey-mandatory`.
33. **Name a database once in a `forge db` command**: drop `--db` where `--target` already carries `:<database>`, or make both name the same
    entry.
34. **Pass `--dir` only a directory `config/db.config.ts` lists under `seeds`**, and add to `seeds` any directory you seeded with `--dir` alone.
35. **Move behind the client entry any server import that reaches the browser runtime indirectly**: `validate-ssr-boundary` now fails one.
36. **Mount `createCsrfMintStage` with `app.use` on the forge app, or pass it `verifiedInRoute: true` on a router you build with
    `createRouter` and call `verifyCsrfToken` in each mutating route.** Move one from a route's `middleware` array to `app.use`, or use the
    chain's `csrf` policy. A test that ran the stage by hand on a `POST` context sends the request through the app instead.
37. **Follow the cursor in a test that lists more than 1,000 keys from `createFakeKV` or objects from `createFakeR2`**, keep a `list` `limit`
    within 1 to 1,000, and shorten any fake KV key, metadata or near `expiration` the fake now refuses: the platform refuses each too.
38. **Mark `eager: true` on any scope whose `setup` must run when htmx swaps it in** without waiting for an interaction inside it.
39. **Render an `hx-boost` from the server rather than binding it to a signal**: drop any `bindAttrAttr("hx-boost", …)` or `data-bind-attr`
    naming it.
40. **Index a PDF `Link`'s `to.page` from 0**: subtract one from any index counted from 1, and drop a link to a page the document does not lay out.
41. **Take a fresh `forge db backup --target standby` before relying on a standby dump.** One taken before this release sits under the live
    database's id, where `reset` and `--rehearse` on the standby no longer look, and for its 24 hours it still reads as the live database's.
42. **Give an assets config that renders forge markup a `css` entry** whose input carries each `@import "@y-core/forge/<ns>/sources.css";` the
    `validate-consumer-css-sources` failure names.
43. **Run `bun run verify --tier static` and fix each newly failing row.** Close any open code fence. Run `bun run fix` to convert a CRLF
    markdown file to LF. Move a base rule that an `.oxlintrc.json` `overrides` entry sets into the base, or drop the entry. Rewrite a
    multi-line `<marker>: <rule> — <reason>` block or a `// global …` line as prose within the comment budget. Tag each untagged block that a
    top-level hook's engine read reaches.
44. **Run `bun run lint` and fix each new `forge/exact-markup-assertion` or `sql` finding**: assert the exact string in place of a `toInclude`,
    `toStartWith`, `toEndWith`, `expect.stringContaining` or `indexOf` presence check. A tag check is `expect(findElement(html, "div")).toBe(html)`,
    and a content check `readInnerMarkup`. Give an aliased `sql` `DELETE` its `row-removal-authorized-by` line.
45. **Set `origin` in `config/site.config.ts` to the bare origin**, as `new URL(origin).origin` prints it: drop any path, query or fragment,
    lowercase the host, and drop a `:443` or `:80`. A site served under a path lists that path in `pages` instead.
46. **Drop the case arm for `"compress"`** from any `switch` or comparison on a `PdfRenderError`'s `kind`.
47. **Rename any nav entry that shares your `Navbar`'s `toggleLabel`**, and move a test that expected `createPrimaryNav` to refuse an entry
    named "Menu" to a render of the `Navbar`.
48. **Mount a method override ahead of the chain's `csrf` policy**, or rewrite the method in the Worker's `fetch` export: one that runs after the
    policy and turns a `GET` into a `POST`, or a `POST` into a `GET`, now answers `500`.
49. **Pass `challenges` to every `createRecoveryCodeFactor` you build by hand**: the same `createChallengeStore(db)` your authenticator-app
    factor takes. Tell users who generated a set and never confirmed it that they must generate it again.
50. **Pass `applyMiddlewareChain` a `csrf` policy, or `csrf: false` for an app with no form posts.** A chain without either now answers every
    `POST`, `PUT`, `PATCH` and `DELETE` with `403`. A `switch` over a CSRF `Refusal`'s `reason` that must be exhaustive takes a `"no-policy"`
    case.
51. **Spell a boolean flag's inline value as `true`, `1`, `yes` or `on`, or `false`, `0`, `no` or `off`**, in each script and CI line that
    passes one: any other value now stops the command.
52. **Pass `createAuthGuards` a `rateLimit`**, keyed by group path, such as `{ auth: limit, account: limit, admin: limit }` over a `ratelimits`
    binding your chain declares with `trustCfHeaders: true`. Set a group to `false` only where you limit its routes some other way.
53. **Pass every `verifyCsrfToken` call the `subject` you passed `createCsrfToken`**, and none where you minted without one.
54. **Fix each test the stricter doubles now fail.** Bind `null` where a test bound `undefined` to `createFakeD1` or `openBunD1`, pass
    `include: ["httpMetadata", "customMetadata"]` to a `createFakeR2` `list` whose metadata a test reads, and expect an out-of-range `get` on the
    fake bucket to reject with R2's error, or read it through `createR2Backend`, which throws `UnsatisfiableRangeError`.
55. **Read `purgeAuthEphemera`'s `deleted` as a list of `{ table, rows }`**: find a count by its `table` rather than reading a key, read
    `sessions` where you read `signIns` and `accessTokens` where you read `accessGrants`, in `deleted` and in `blocked` alike.
56. **Pass `--bookmark` a bookmark as `forge db bookmark` prints it**, four hyphen-joined groups of hex digits, and give a test double that
    answers a remote bookmark one of that form.
57. **Replace each import of a removed `@y-core/forge/tooling/cf` export** with the `forge cf` verb it served: drive a reconciliation, a
    build, a deploy or a lifecycle sync through `createCfCommands`, or run the verb itself, such as `forge cf sync lifecycle`.
58. **Rename each `SyncConfig` you import from `@y-core/forge/tooling/cf` to `SyncOptions`.**
59. **Add a case arm for `"overflow"`** to any exhaustive `switch` on a `PdfRenderError`'s `kind`, and split or shorten a `Panel`, `Image`,
    `Path` or `Spacer` that it names: a long panel becomes several, and a tall image takes a `height` a page can hold.
60. **Stop reading a `PdfElement`'s members**, and drop any import of `PdfElementAudit`. Compose a document from forge's components; an
    element written by hand as an object literal is no longer a `PdfElement`.
61. **Keep one wrangler config per Worker**: delete whichever of `wrangler.json` and `wrangler.jsonc` you do not deploy, or pass `--config` (or
    `--wrangler`) naming it on each `forge cf sync`, `sync lifecycle`, `sync zone` and `gen env` line.
62. **Rename each `*CheckConfig` you import from `@y-core/forge/tooling/gate` or `tooling/gate/types` to `*CheckOptions`**, and
    `GateCommandConfig` to `GateCommandOptions`.
63. **Replace a call to `workerMainClosure`** with `importClosure` from `@y-core/forge/tooling/assets`, handed the `main` your wrangler
    config names.
64. **Delete any `forge/catalog-wrong-raw-input` or `forge/interaction-filter-group-required` entry from your `.oxlintrc.json`**, then compose
    each raw `<input>` or `<button>` it reports from `ui/core`, and put each loose `Filter.Item` in a `Filter.Group`.
65. **Move each `//` summary off an unexported helper**: delete it, or move a why the budget permits into the body beside the line it explains.
    To adopt the rule on a tree that holds many, pass `baseline: "config/comment-budget-baseline.json"` to `createCommentBudgetStep` and run
    `forge verify --only validate-comment-budget --fix` once.
66. **Rebuild with `forge assets build --minify`** wherever a script ran `forge assets sprites --minify`, or a single stage after a hashed build.
67. **Post one change per admin user-edit submission**: `role` with `expectedRole`, or `status` with `expectedStatus`, from any form or script
    you wrote against `createAdminUserActions().update`, and add a case arm for `"stale"` to any exhaustive `switch` on `AdminUserOutcome`.
68. **Drop `isWorkingTreeClean` from a dependencies object you pass `createReleaseCommand`.** To fake a dirty tree, answer the changed path
    from `worktreeChanges`.
69. **Pass `commandTarget` to every `Toolbar` with a `dispatch: "command"` action**, or drop `dispatch: "command"` so the action routes through
    the scope's `data-on-click`.
70. **Name every `Progress`** with `label`, or with `aria-labelledby` pointing at the visible caption it reports on.
71. **Select a bar's menus and flyouts by `data-slot` or `data-ref`, not by a generated id**, or give the bar an `id`, which still prefixes every
    id it mints.
72. **Give every `definePage` that declares a `schema` an `action`**, or drop the `schema` and the submission guards that came with it.
73. **Return the subject from your CSRF `subject` resolver, never `""`.** A visitor with no session to bind to posts to a path you list in
    `unboundPaths`, or the policy takes `subject: false`.
74. **Pass `createAuthGuards`' contribution to `applyMiddlewareChain` wherever you call `registerAuth`**, or, where the app guards the sign-in,
    sign-up, verify and unlock POSTs itself, set `guards: false` on the `AuthWebOptions` you pass it.
75. **Clear what the stricter gate rows report.** Cut a comment run to two lines. Write each JSX pragma as its own block comment at the top of
    the file, and declare a dark value with `light-dark()` in `:root`. Correct a misspelled class, and tag `@cross-engine` a spec that reads the
    viewport, forced colors or a screenshot. Regenerate a hand-edited assets or ICC module, repair a `package.json` that does not parse, and
    correct a `clientDirs`, `devOnlyDirs` or `sources` entry that names nothing. Drop `createMenuNamingStep` from a table whose sources hold
    no `triggered` popup with a literal id the check can read. Delete a member gloss that restates only its name or type, keep one gloss
    per member, drop TSDoc from a re-export list, and write `honor`, `canceled` and `labeled` in prose.
76. **Clear what the three lint rules now report.** Write a statement as a `sql` template rather than calling `sql` through an alias, and
    resolve each color through a token. Declare a header a named loader set in the page's `headers` or `cache`, or in `app.use` middleware.
77. **Add `writeTextKeepingMode(path, text)` to a `DbIo` you wrote by hand**: write a temp file beside the target, give it the target's mode,
    rename it into place, and remove the temp file when the write fails.
78. **Import the glyph names, `parseSpriteGlyphs` and `loadSpriteGlyphs` from `@y-core/forge/ui/assets`** in place of
    `@y-core/forge/ui/assets/glyphs`.
79. **Replace `queryTrees(shadowTrees(root), selector)` with `queryAcross(root, selector)`** from `@y-core/forge/ui/client`.
80. **Hold `config/release.config.ts` to its fields**: delete a `cwd` from it and pass `--root` instead, and remove or correct any field `forge
    release` now names as refused.
81. **Rename `checkAccepted`, `compareClassGroups` and `scanCssTokens`** to `validateAcceptedRows`, `checkClassGroupsAgainst` and
    `checkCssTokensAgainst`, and read `.findings` off what `checkConfigBaseline(root)` returns.
82. **Drop any `iccProfileStep` row, or `checkIccProfile` call, from your step table.** It judged forge's own PDF profile module, so a
    consumer has nothing for it to check.
83. **Rename each `inlineValidation` import and call** from `@y-core/forge/render/htmx` to `createInlineValidationAttrs`; its props and
    output are unchanged.
84. **Delete a `listItem` entry from the `handlers` you pass `renderMarkdownHtml`.** The engine never called it; override `list` or
    `paragraph` for the markup around and inside an item.
85. **Move a link to the page out of a drawing.** Inside an ` ```svg ` fence, `href="#name"` now targets the drawing's own `#gv-name`.
86. **Give a computed CSRF `paths` list a non-empty fallback, or pass `csrf: false`.** Where a list can come back empty, omit `paths` to
    cover every path; drop an `exclude` entry of `*` or `/*` from the policy, a guard group or a `globals` entry, and drop the group or entry
    it was switching off; drop a guard group, or an `app.use` call, whose path list is empty.
87. **Drop imports of `InferConfig`, `ConfigContext`, `LoggerContext` and `RequestIdContext`.** Read config with `resolveConfig`, the
    request logger with `requestLog`, and the request id with `requestIdCtx`.
88. **Pass `createApp` the store `createConfig` returns as `config`**, not a plain object; read the app's store with `retrieveConfig(app)`.
89. **Omit an empty `prefix` from `createObjectStore`**, or pass the scope you meant.
90. **Pass `buildRequest` one body helper.**
91. **Build every fragment with `sql`**, composing one into another by interpolation, never by copying or mutating one.
92. **Narrow a var you read from `WranglerConfig.vars`** with a `typeof` check before using it as a string.
93. **Delete any import of `ResourceHandler`, `HandlerContext`, `ReconcileResult`, `ConfigPass`, `Verification`, `HandlerBuildOptions`,
    `RowIdentity`, `FailureRowOptions`, `OrphanContext` or `describeStaleId`** from `@y-core/forge/tooling/cf`; none has a replacement.
94. **Give a `cursors` block a stylesheet** with `cursors.css` or a `css` build, **move a `fonts.emit.to` under the root**, and **read
    `ResolvedConfig.marks[].from` as absolute** rather than joining it to the root again.
95. **Pass each boolean flag once**, and drop an argument written `-=value`.
96. **Correct or delete each `regenerate.remove` path that names nothing in the working tree**, in every feature and the manifest.
97. **Delete `target` from your `cursors` block** in `assets.config.ts`, and from any `CursorsConfig` you build by hand.
98. **Report `changes` from any D1 stub or adapter you hand `createD1Client`**; one reporting only `rows_written` now reads as no row written.
99. **Drop the `!` or cast after `resolveD1Client`, `resolveKVStore` and `resolveObjectStore`**, and pass `required` as a literal `false` or not at
    all.
100. **Drop the failure type argument from every `captureResult<T, E>` call**, and narrow its `error` as an `Error`.
101. **End every `zone.allow.prefixes` entry with `/` after a static first segment** (`/assets/`, not `/assets`), and drop a `/` or `""` entry
     in favor of the paths it was standing in for.
102. **Call `resume()` with no argument, or with the document, where you passed an element to resume the whole page**; keep the element
     only where you meant its subtree alone.
103. **Pass `accentHue: 0, accentChroma: 0` to `buildTheme`** where you relied on an absent accent dial painting a gray accent.
104. **Write each raw NUL byte in a text source as an escape (`\0` or `\u0000`)**, so `warden check` can read the file; read
     `CheckReport.skipped` where you consume `matchRulePatterns` yourself.
105. **Replace each `Config.seed(value)` in a test with `store.get(env)` over a fixture `env`** that holds the variables the store maps, and
     drop each `reset()`: a different `env` object resolves afresh.
106. **Handle an `undefined` config where no store is registered**: check `resolveConfig`'s answer, and the `config` argument or `c.config` of
     an app built without `config`, instead of reading fields off an empty object.
107. **Import `coverageComponents` from `@y-core/forge/testing/coverage`** where you imported `COVERAGE_COMPONENTS`.
108. **Pass `checkImportBoundary` and `createImportBoundaryStep` a `Map` of crossing path to reason** where you passed an array of paths.
109. **Call `validateBundleShadows(file, source, exists)`**, dropping the root and passing an `exists` that answers for a repo-relative path.
110. **Call `checkSsrBoundary` (or `createSsrBoundaryStep`) where you called `validateSsrBoundary`**, which judges what each import loads too.
111. **Key a style on the prop or the class, not on `data-orientation`,** for `Progress`, `Steps` and `Switch`, and drop `orientation` from each
     `ScrollArea`.
112. **Give each cursor theme one selector that heads a rule in the compiled CSS**: split a selector list into one theme per selector, and
     correct a selector the error names.
113. **Flatten or remove a nested `<symbol>`** in each sprite source the build now refuses.
114. **Drop `AdminUserServiceOptions` from your imports of `@y-core/forge/auth`**, and type the service you are handed as `AdminUserService`.
115. **Pass `encodeAuthToken` a `now` that is a whole, non-negative number of milliseconds**, truncating an injected clock's reading with
     `Math.trunc`.
116. **Pass `createAuthTotpEnrollSchema` the factor's `codeDigits`** wherever you build the authenticator-app enrollment schema yourself for a
     factor configured with other than six digits.
117. **Replace `--resources commit` (or `-r commit`) with `--resources secrets,provision`** in every script and CI step.
118. **Import `SubsetRequest` where you imported `FontBuild`** from `@y-core/forge/tooling/assets`.
119. **End each sprite group's `target` in `.svg`**, and delete any `<stem>.<hash>.svg` a hashed build left beside it under a shortened name.
120. **Point `forge cf gen env --config`, and `createCloudflareWorkerSteps`' `envSchema.config`, at a module that exists**, or drop it where you
     meant the default `config/env.config.ts`: naming that default is refused too while the file is absent.
121. **Run `forge cf preview` only with an `--env` or `CLOUDFLARE_ENV` the wrangler config declares** under `env`.
122. **Move `CLOUDFLARE_ENV` and `WRANGLER_CI_OVERRIDE_NAME` out of every `.env*` file** beside the wrangler config, into the shell or the
     Workers Builds environment.
123. **Rename each `inlinePlainText` call to `readInlineText`.**
124. **Pass `ViewportDialect.theme` the object you passed `EditorView.theme`**, and drop its `@codemirror/view` import.
125. **Move a markdown delimiter off a character CommonMark uses, or off an inline construct's trigger, and give it an extension `type`.**
126. **Give each PDF `Row` and `Table` one track per cell**, or leave `tracks` unset for equal shares.
127. **Pass `readPdfAttachments` finite limits**: replace `Infinity` with the largest bound you will hold, and default a limit read from
     configuration rather than passing `NaN`.
128. **Handle kind `"font"` for a PDF run whose face you did not pass in `fonts`**, and pass that face.
129. **Place each PDF gradient stop at its own point from 0 to 1.**

---
130. **Stop importing `standbyHome` and `standbyStatePath` from `@y-core/forge/tooling/db`.** Reach a standby database through
    `--target standby` and `forge db standby reset`.
131. **Run `forge db types` again and handle the text a non-`STRICT` INTEGER or BLOB column can hold**, or declare the table `STRICT`, where
    those columns stay `number` and `number[]`.
132. **Branch on `manifest-malformed`, not `pkg-update`, for a `package.json` with no readable version.** `pkg-update` still names a failed
    read or write.
133. **Rewrite each seed `INSERT OR ABORT`, `OR FAIL` or `OR ROLLBACK`** as `INSERT OR IGNORE`, `INSERT OR REPLACE` or an `ON CONFLICT`
    clause.
134. **Write a composed seed fixture directly into a seeds directory `config/db.config.ts` names**, not into a subdirectory of one.
135. **Pass `--db` the field only one entry carries** where one entry's binding is another's `database_name`.
136. **Drop `exec` and `first` from a stub typed `D1DatabaseLike` or `D1PreparedStatement`**, or keep them: both still type-check. Code that
    calls `first` on a statement typed `D1PreparedStatement`, or on one `createFakeD1` prepared, reads `(await statement.all()).results[0]`
    instead; a statement a whole `D1Database` prepares keeps `first`, typed `D1DatabaseStatement`.
137. **Rename `keep` to `sessionTokenHash`** in every `AuthFactorCaller` and `AuthWriteOrigin` you build or read, such as
    `{ binding, sessionTokenHash: null }` before sign-in, and in a store of your own that reads `origin.keep`.
138. **Pass one object to the admin writes and to the factor writes**: `setAdmin({ id, isAdmin, at, adminId })`,
    `setDeactivated({ id, deactivated, at, adminId })`, `resetFactors({ id, at, adminId })` and `clearLocks({ id, at, adminId })` on the store;
    `elevate`, `demote`, `deactivate`, `reactivate`, `resetFactors` and `clearLocks({ id, at, adminId })` on `AdminUserService`;
    `confirm({ id, userId, at, origin })`, `replaceSecret({ id, userId, secret, counter, at, origin })`,
    `remove({ id, userId, at, origin, floor })` and `recordVerification({ id, userId, counter, at, frame, guesses, origin, resealed })` on
    `FactorStore`. A store or service of your own destructures the same object.
139. **Stop importing `D1RestoredDatabase` and `D1RestoreReport` from `@y-core/forge/storage/backup`**; a restore report is `forge db`'s own.
    A bucket you type for `forge db`'s writes, such as a `DbIo` of your own, is a `WritableBackupBucket` from `@y-core/forge/tooling/db`, and a
    Worker that only lists or reads dumps keeps `BackupBucket`.
140. **Declare the theme customizer's copy, scope names and DOM keys in your own app**: the copy-button labels and messages, the two scope names,
    the `data-copy-target`, `data-copy-label`, `data-scale-row`, `data-hex` and `data-ratio` attributes, the preset parameter, action and
    "custom" option value, the preview rows and step bands, the preset fields and preset matching, the lever rows, and each dial's `label`,
    `group` and `short`, keyed by its `field`. Copy each value from `git show v0.8.4:src/ui/contracts/theme/theme-contract.ts` into a module
    the customizer's page and its browser scope both import, as forge-starter does. A live ratio's `key` still carries the cell's
    `data-ratio` value.
141. **Rewrite each `accepted` row's `measured` as a map per mode** from each background token to its ratio, to two places, as
    `ACCEPTED_CONTRAST` now does.
142. **Write `p-0` for `p-[0px]` and `p-px` for `p-[1px]`**, in every spacing utility and its negative, where `forge/spacing-scale-only` now
    reports them.
143. **Rename each import of `checkResult`, `resolveNamespaces` and `scopeLogger`** to `createCheckResult`, `findNamespaces` and
    `createScopedLogger`; their signatures are unchanged.
144. **Draw a table with `renderGrid` and `BORDERS.single` from `@y-core/forge/tooling/term`** where you imported `renderTable` from
    `tooling/cf`, and declare the row shape a `TableSection` gave you in your own module.
145. **Rename each `*CheckConfig` or `*StepConfig` you import from `@y-core/forge/warden`, `warden/checks` or `warden/steps`** to
    `*CheckOptions` or `*StepOptions`, such as `RulesStepConfig` to `RulesStepOptions`. `config/steps.config.ts` is where most are imported.
146. **Rename each import of a renamed constant**: `NONCE` to `nonceKey`, `UNSAFE_*` and `WASM_UNSAFE_EVAL` to their camelCase spellings,
     `DEFAULT_LOG_REDACTION`, `FIELD_LABEL_CLASSES`, `FORGE_UI_ICON_NAMES`, `ISLAND_STATE_KEY`, `PDF_PAGE_SIZES`, `PDF_INK_NAMES`,
     `WIN_ANSI_CHARACTERS`, `SITE_OUTPUTS` and `SPRITE_CACHE_DIR` to the same words in camelCase, `PLAIN` to `stylePlain`, and the warden
     roots to `wardenRoot`, `canonDir`, `rulesCanonRoot` and `claudeRoot`.
147. **Drop the duplicate from each `addAll` list a test hands `createFakeCacheStorage`**, or expect the `InvalidStateError` a browser
     raises for it.
148. **Run `requireFreshStepUp` ahead of every account and admin action you mount under guards of your own**, or mount them through
     `createAuthGuards`, whose table already does; with `freshStepUpMaxAgeMs: null` the handlers still ask for one step-up in the session.

149. **Call `stripAnsi` or `hasAnsi`** where you used `RE_ANSI` from `@y-core/forge/tooling/term`, or compile your own pattern.
150. **Build a new `BorderStyle` object** where you wrote into a `BORDERS` preset or one of its slots, and pass it as the grid's `border`.
151. **Make each Workers Builds deploy command run a forge deploy verb without `--check`**, such as `forge cf deploy --check && forge cf
   deploy`, and call wrangler only through forge, not through `wrangler.js` or `cli.js`.
152. **Pass `--prefix` the backup prefix `forge cf sync lifecycle` covers**, never `""`, and run an expiry's `--commit` on the host.
153. **Key a style or a test on `data-label-placement`** where it keyed on a `Switch`'s `data-label-position`.
154. **Pass a `Form` that takes `csrfToken` its extra headers once**, as `hx-headers` or as `data-hx-headers`, not both.
155. **Give a `Path` or `Panel` gradient's `from` and `to` from the top-left of its box**, where you gave them in page coordinates.
156. **Redraw a mark `convertSvgToMark` now refuses** with path, circle, ellipse, rect and polygon elements, each carrying its own opaque
   `fill` and `stroke`.
157. **Select a drawing's element by a class or by `[id$="-name"]`**, not by `#gv-name`, and do not link into a drawing from outside it.
158. **Interpolate the mode itself** where you read `MODE_LABEL[mode]` from `@y-core/forge/tooling/gate`.
159. **Read a `selectStepRuns` plan from `.data`**, as in `selection.data.steps`, and import `SelectionPlan` where you imported `Selection`.
160. **Move `"governance": { "kind": … }` to `"warden": { "kind": … }`** in `package.json`.
161. **Declare each rule id a finding source reports under in a rule file, or correct the id**, and enable with `"warn"` or `"error"` every lint
   key a rule names as its detector.
162. **Fix each register problem the refusal names**: put a rule's marker under a numbered section of the document it governs, and give every
   marker an entry and every entry a marker.
163. **Pass `--files` paths that exist under the repository root.**
164. **Write each frontmatter value on its key's line**, and number a subsection with its parent's number and a letter.
165. **Build the app inside the exported factory, give `wrangler`, `tailwindcss` and `esbuild` a caret range**, and triage each new log-field hit
   against the rule's triage.
166. **Drop `indexPath` from `createWardenStep`, call `openDatabase()` with no argument**, and delete `.forge/warden/gate.sqlite`.
167. **Read `chunk.prose` and `chunk.comparable`** where you read `searchBody` and `searchable`, and stop reading the four removed fields.
168. **Read `pair.category`** where you read `pair.klass`, mapping `0` to `"docs-against-canon"`, `1` to `"readme-against-document"`, `2` to
   `"other"` and `3` to `"against-dependency"`.
169. **Drop `sourceDir` from `createDesignStep` and `checkDesign`.**
170. **Rename each import as the table under the barrel entry says**, import `checkRules`, `checkRatchet` and `computeRatchetBaseline` from
   `@y-core/forge/warden/checks`, and compare against `CORPORA` where you called `parseCorpus`.
171. **Drop `factors`, `enrollmentPaths` and `settledPath` from each `requireFreshStepUp` call**, and the type argument where you gave one.
172. **Fold each test-intent comment `validate-comment-budget` names into the test's name, or delete it**, and move a note on an adversarial
   fixture into the case, onto the fixture it describes.
173. **Send every non-safe request to an auth html route with a form `Content-Type`**, and call the three removals at their new paths:
   `hx-delete` on `passkeyRemove`, `totpRemove` or `users.remove` becomes `hx-post`, and a test or client that sent `DELETE` sends a `POST`
   with a urlencoded body. In an `AdminUserEdit` override, give the deletion form `removeToken` in place of `csrfToken`.
174. **Pass `icon` to `defineApproval`**, the same icon `AuthWebOptions.icon` holds.
175. **Move a `site` block's `outDir` out of the asset prefix**, for example from `public/assets` to `public`, so `/robots.txt` and
   `/sitemap.xml` are served beside the assets rather than under them.
176. **Give a `switch` over a `Refusal`'s `guard` that must be exhaustive an `"auth"` case**, and check that a chain `onRefuse` answering every
   refusal renders a `503` as an outage, not as a refused page.
177. **Run `forge verify` and `forge assets` in place of the standalone bins** wherever a script ran `src/tooling/gate/bin.ts` or
   `src/tooling/assets/bin.ts` by path.
178. **Replace `AUTH_PASSKEY_TTL_MIN_SECONDS` with `AUTH_KV_MIN_TTL_SECONDS`**; the value is the same.
179. **Export each config module's value by name** (Breaking Changes, "Every module forge loads exports its value by name"): rewrite each
   file in that list, and change every default import of `secrets.ts` or `secrets.fixtures.ts` to the named one.

## [0.8.4] — 2026-12-05

### Breaking Changes

- **`cloudflareWorkerSteps()` emits `validate-declared-imports` on the `static` tier, so an app's gate fails an import of a package its
  `package.json` does not declare.** The row walks the preset's `sources` and `config/`, and `playwright.config.ts` under `browser: true`, which
  must carry that exact name. It counts `import type` sites, accepts a declared `@types/*` for a type-only import, and fails a bare target in
  `package.json`'s `imports` map at any depth of conditions and fallbacks, which no `@types/*` satisfies. It has no opt-out
  (`FORGE_CONSUMPTION.md` §2b). **Migration:** `bun add` each package the row names, or `bun add -d` where only tests and tooling import it.
- **Agents work on `main` in the repository's own checkout, one handoff at a time; the clone, the worktrees, the `dev` trunk and the scripts that
  ran them are removed.** A task is reviewed in place by `cc-reviewer` (scope `uncommitted`, or `HEAD~<n>..HEAD`), the full gate runs through
  `cc-tester`, and the session commits once the user approves; the user pushes from the host. Removed: the `push` skill, the `handoff` skill's
  `handoff.ts`, `integrate.ts` and `workspace.ts`, `warden workspace`, and from `@y-core/forge/warden` `TASK_CHECK`, `WorkflowEnv`, `handoff`,
  `HandedOff`, `HandoffReport`, `HandoffTask`, `integrate`, `IntegratedTask`, `IntegrateOptions`, `IntegrateReport`, `clean`, `CleanItem`,
  `CleanOptions`, `CleanReport`, `push`, `PUSH_ARGV`, `pushStatus`, `realignDev`, `PushOptions`, `PushReport`, `PushStatus`, `StatusOptions`,
  `handoffScript`, `integrateScript`, `pushScript`, `workspaceScript`, `coverage`, `formatScope`, `loadScope`, `parseScope`, `recordScope`,
  `scopeFiles`, `Coverage`, `FileCoverage`, `RecordedScope`, `ReviewedTask`, `Scope`, `StaleTask`, `resolveWorkspace` and `Workspace`.
  `AGENT_WORKFLOW.md` §4b, §5a and §5b state the new flow. No compatibility path ships (`FORGE_STRUCTURE.md` §7). **Migration:** run `warden
  sync`; replace the workflow paragraphs and the Checks table of `CLAUDE.md` with the shipped seed's (`warden/claude/seed/`), dropping the
  Integrate row and turning Promotion into Approval; delete the `~/work/<repo>` clone and its worktrees once nothing in them is wanted; on the
  host repository run `git config --unset receive.denyCurrentBranch`.
- **`forge release` commits and tags the release where it runs, and never pushes; `tagOn` is removed.** The `"pushed"` mode, which tagged the
  publishing branch's tip after a push and pushed that one tag, is gone with its `publishing-mismatch` and `tag-push-failed` refusals. A previous
  tag the remote lacks is refused as `tag-unpushed`, naming the user's `git push origin refs/tags/<tag>`. `ReleaseDeps.createTag` and the
  release's `createTag` take no target commit, and the dry-run summary drops its `commit:` row. No compatibility path ships. **Migration:** delete
  `tagOn` from `config/release.config.ts`; after a release, push from the host with `git push && git push --tags`.
- **The warden index drops its retrieval-only data**: the `source.weight` column and the `indexer_version`, `canon_version` and `rules_digest`
  stamps, with `SCHEMA_VERSION` raised to 7, so an existing gate index is rebuilt on its next run. `build()` no longer takes a canon version,
  `stampVersions()` is renamed `stampSchemaVersion()` and takes only the database, and `SourceDoc` has no `weight`. Removed from
  `@y-core/forge/warden`: `weightOf`, `dependencyWeightOf`, `DEPENDENCY_WEIGHT`, `DEPENDENCY_README_WEIGHT` and `INDEXER_VERSION`. **Migration:**
  drop `weight` from any hand-built `SourceDoc` and the version argument from any `build()` call.

- **Forge's own log records spell their invented fields so an application's redaction stems cannot mask them**
  (`STRUCTURED_LOGGING.md` §2e). Every serialized error forge writes into a record now sits under `thrown`, not `error`: the boundary's
  `Unhandled error`, `request.failed`, the `definePage`/`defineAction` records, the `auth.*.failed` records, `d1.schema.health.failed` and the
  channel-error report, and `kv.decode-error` carries the error's name under `thrown`. `security.<guard>.refused` carries its reason under
  `refusal`, not `reason`, and its guard under `refusedBy`, not `guard`; so do `Submission refused by a bot guard`, and, for the reason alone,
  `storage.signed-link.refused` and `auth.approval.refused`. `d1.request.budget` and `d1.schema.health.skipped` say why under `cause`, not
  `reason`. **Migration:** a log query or dashboard that reads `data.error`, `data.reason` or `data.guard` on these records reads `data.thrown`,
  `data.refusal` (`data.cause` on the two `d1.*` records) or `data.refusedBy`.
- **The global middleware chain runs the security headers before the request logger**: `requestId`, then the headers, then `requestLogger`, as
  the apps `BOUNDARIES.md` §2a order states.
- **`cloudflareWorkerSteps`, `createGateBinCommand`, `createReleaseBinCommand` and `createRootCommand` no longer default the root to
  `process.cwd()`** (`BUILD_TOOLING.md` §2h), and the `forge` binary hands them no root. The root is `--root`, else the root the factory is
  handed, else derived from the install path, else a throw. `createRootCommand` reads `config/commands.config.ts` from the root it is handed,
  else the install path, and skips it with neither. **Migration:** pass `--root` to `forge verify` and `forge release`, or `root` to the
  factories, where forge is linked rather than installed under `node_modules`.
- **`openAtRest` throws on the auth key ring**, as every other keyring function does, instead of answering `no-key` or `unopenable`.
- **The D1, KV and R2 binding resolvers reject a binding of the wrong shape**, such as a string bound to the name, at the boundary
  (`STORAGE_BINDINGS.md` §4a), instead of failing inside the handler.
- **`svgToMark`, `svgPathCommands`, `postScriptName` and the `Mark*Data` types move to `@y-core/forge/render/pdf/build`**, the namespace that
  owns the artifact (`ASSET_PIPELINE.md` §2c). `@y-core/forge/tooling/assets` and `tooling/assets/types` no longer export them. **Migration:**
  import them from `@y-core/forge/render/pdf/build`.
- **The consumer lint base refuses `@remix-run/headers`, `@remix-run/fetch-router`, `@remix-run/route-pattern` and `@remix-run/session`**,
  the packages forge wraps. **Migration:** import from `@y-core/forge/http`, `/router` or `/session` instead.

### Fixed

- **The synced `cc-doc` agent no longer claims `docs/` is indexed**: documents live in known directories, as `AGENT_GUIDE.md` §1 and §5c state.
- **`validate-config-files` follows an extensionless, an absolute and an array `extends` when it reads a tsconfig's `types`**, with a later
  array entry winning as in TypeScript. An app whose parent tsconfig sets `types` through such an `extends` now gets the verdict that parent
  earns, which changes a verdict that shipped in 0.8.3: a parent listing an ambient package, or the node shim in a Worker program, now fails.
- **A drawer `Navbar` closes on any plain link click in its panel, slot links included**: `mountNavDrawer` now closes on a primary-button,
  unmodified click on a same-tab `a[href]` inside the panel, a client-routed one included, and the rendered links no longer carry
  `data-on-click="closeNav"`. The backdrop keeps it.
- **The open drawer panel clears a toggle pushed inward by content beyond the bar**, such as a banner above a top bar or a footer below a bottom
  one: `mountNavDrawer` measures the toggle while the drawer is open and the panel pads past it, falling back to the bar's row without scripting.

---

## [0.8.3] — 2026-12-04

### Breaking Changes

- **Every signed cookie carries a signed expiry: `createSignedCookie` takes exactly one of `maxAge`, `expires` or `lifetime`.**
  `SignedCookieOptions` is now a union. `createSignedCookie(name, { ring })` is a type error and throws at construction, and so does `lifetime`
  combined with `maxAge` or `expires`, `maxAge` combined with `expires`, and a `maxAge` or `lifetime` under one second. `lifetime` (seconds) signs the expiry
  into the value without sending `Max-Age`, for a cookie the browser drops at the end of its session. A cookie built without a lifetime used to
  verify for as long as its key stayed on the ring; values signed that way carry no expiry segment and now read as `null`, so existing sessions
  on such a cookie reset once. No compatibility path ships (`FORGE_STRUCTURE.md` §7). **Migration:** add `maxAge` for a persistent cookie or
  `lifetime` for a browser-session cookie to every `createSignedCookie` call that passed neither; drop `expires` where it was given beside
  `maxAge`.
- **Warden no longer serves the corpus: its MCP server, every retrieval tool and command, and its retrieval gate are removed.** Agents read
  the governing documents with their own tools: the canon under `node_modules/@y-core/forge/warden/canon/`, listed in `warden/CATALOGUE.md`,
  and the repository's own under `docs/`. Removed: `warden serve` and the MCP tools `knowledge_search`, `knowledge_read`,
  `knowledge_outline`, `knowledge_related`, `knowledge_impact`, `warden_check` and `warden_query`, with the `knowledge://` resources; the
  commands `warden index`, `search`, `read`, `outline`, `related`, `impact` and `probe`; the subpaths `@y-core/forge/warden/knowledge`,
  `@y-core/forge/warden/mcp` and `@y-core/forge/warden/sdk`; the `warden:queries` step with `wardenQueriesStep`, `checkGoldenQueries`,
  `GoldenCheckConfig`, `GoldenQuery`, `Dimension`, `GOLDEN`, `NEGATIVE`, `GoldenStep`, `WardenQueries`, `defineWardenQueries`,
  `goldenSetsOf`, `GOLDEN_STEP_LABEL`, `stepsOf` and `probeSetsOf`; and from `@y-core/forge/warden` `createKnowledgeCommands`,
  `createServeCommand`, `renderCatalogue`, `CatalogueScope`, `createProbeCommand`, `probe`, `ProbeOptions`, `changed`, `parseDiff`,
  `ChangedFile`, `impact`, `Impact`, `Touched`, `renderImpact`, `openIndex`, `rebuild`, `Knowledge`, `OpenOptions`, `freshness`, `Freshness`,
  `advisory`, `aliasesFor`, `AliasTable`, `indexPath`, `versionsMatch`, `COLUMN_WEIGHTS`, `TOKENIZE` and `UNSTEMMED_TOKENIZE`. `warden sync`
  writes `enabledMcpjsonServers: ["ledger"]` and no longer enables warden; it does not edit `.mcp.json`, which it never wrote. Kept:
  `warden check`, `warden rules`, `warden catalogue` (it now prints the canon catalogue off disk, as `--write` writes it, and takes no
  `--kind`), `warden sync`, and the `warden:check`, `validate-docs`, `warden:index` and `warden:duplicates` rows of `wardenAppSteps`. No
  compatibility path ships (`FORGE_STRUCTURE.md` §7). **Migration:** delete the `warden` entry from `.mcp.json`; drop `queries` and
  `negative` from `wardenAppSteps` and delete the module that built them; run `warden sync` so the synced agents and the `warden-review`
  skill stop naming the removed tools. An application already on unreleased `main` also drops `questions` and `baseline` from
  `wardenAppSteps`, and deletes its questions module (`config/warden.ts`'s `QUESTIONS`, or `config/retrieval-questions.ts`) and its
  retrieval baseline file (`config/retrieval-baseline.json`).

### Added

- **ML-DSA passkeys are an opt-in algorithm.** `AuthAlgorithm` now also accepts COSE -48, -49 and -50 (ML-DSA-44/65/87, key type AKP). List
  one or more in `algorithms` to advertise and verify them. `resolveAuthServices` throws at startup unless the Worker sets the
  `webcrypto_modern_algorithms` compatibility flag. `AUTH_SUPPORTED_ALGORITHMS` is unchanged.
- **`serveWorker` takes `compatibilityFlags`**, the flags the Worker runs under in place of its config's `compatibility_flags`, so one config
  serves a spec with a flag and without it.

### Changed

- **`createAnonymousSession` and `createFlash` refuse a `maxAge` that is not a finite number of at least one second when they are called.**
  Both build their signed cookie on the first request, so such a `maxAge` used to surface only there, as `createSignedCookie`'s refusal. It now
  throws synchronously from the factory, before the middleware or the flasher is returned.

### Fixed

- **Integrate's clean removes a landed task's worktree and branch when a later task changed the same file on `dev`.** The clean compared
  the branch's whole blobs with `dev`'s, so a file another task also edited, `CHANGELOG.md` nearly always, kept the worktree and branch as
  holding work `dev` lacked. It now merges the branch's own change into `dev` from their fork with `git merge-tree`, and keeps the branch only
  when that merge conflicts or changes `dev`'s tree. A branch with a commit `dev` lacks is still kept.

---

## [0.8.2] — 2026-12-03

### Breaking Changes

- **An application pins `@playwright/test` exactly, at forge's version, and its `bunfig.toml` sets `[install] minimumReleaseAge` to at least
  three days.** Playwright joins the toolchain in `CONFIG_BASELINE.md` §5: each release ships new browser builds, so a bump changes what the
  browser tests prove. `config-baseline-toolchain-exact-pin` now fails a `^` or `~` range on it, `config-baseline-caret-outside-toolchain` no
  longer names it, and `validate-config-files` fails an application pin that differs from forge's. The new
  `config-baseline-minimum-release-age` rule, checked by `validate-config-files`, fails a `bunfig.toml` with no `[install] minimumReleaseAge` or
  one under `259200` seconds, so an update never resolves a release younger than three days. Forge pins `@playwright/test` at `1.65.1` and sets
  the same release age. **Migration:** in `package.json`, set `"@playwright/test": "1.65.1"`; in `bunfig.toml`, add `minimumReleaseAge = 259200`
  under `[install]`; then run `bun install`.

### Added

- **Warden's MCP server loads `knowledge_search` and `knowledge_read` upfront and tells every session how to use them.** Both tools carry
  `_meta["anthropic/alwaysLoad"]`, so Claude Code no longer defers them behind a tool search; the other five stay deferred. `initialize` now
  returns `instructions`: search, then read, then cite the chunk id; an empty result is an answer; warden for rules, decisions and feature docs,
  LSP for symbols, `rg` for literal text; and a subagent brief carries the same instruction. Every repository that runs `warden serve` gets both
  on upgrade, with no `.mcp.json` or settings change.

- **The docs check fails a backticked `canon:` or `project:` chunk id that resolves to no section.** `checkDocs` reads each id in a checked
  document, resolves a `canon:` path in the cited trees at the citing file's kind, and a `project:` path among the documents warden indexes, and
  matches the section against the ids warden's chunker emits, a README's `~slug` headings included. A malformed id, an unknown document and a
  missing section each fail with `does not resolve to a section`, at the file and line. `dependency:` ids, source ids without a `#section` and
  placeholders such as `canon:<path>#<section>` are left alone.

### Changed

- **`PLAIN_LANGUAGE.md` §8 says in a reader's words that it answers how long a response to a person should be.** Since 0.8.1, the question asked
  that way ranked `AUTH_FLOWS.md` §10 above it, and a consumer's golden query for it failed `warden:queries`. Forge's golden set now holds
  that wording too.

- **The canon says which tool answers which question, and agents pass the lookup on.** `AGENT_GUIDE.md` §1 gains "Which tool answers which
  question": warden for rules, decisions, feature docs and READMEs, LSP for symbols and references, `rg` for literal text and repositories warden
  does not index, and a dispatched brief carries the instruction. `cc-plan`, `cc-dev` and `cc-test` tell a subagent they dispatch to search warden
  before citing a rule, `cc-doc` searches before it cites, and the `CLAUDE.md` seeds tell a session to brief built-in subagents (Explore, Plan,
  general-purpose) the same way. `warden sync` writes the agents; an existing `CLAUDE.md` is not rewritten.

---

## [0.8.1] — 2026-12-02

### Breaking Changes

- **The handoff and push scripts act on the clone under `~/work` when run from the host checkout, and a task's default scope starts at
  `dev`.** Run in `/src/<repo>`, `handoff.ts` and every step of `push.ts` move to the clone the workspace command makes; a hotfix push from there
  runs in the one worktree whose branch holds the candidate, and stops when none or several do. The workspace makes the clone's `dev` trunk at
  `origin/main` once and never moves it, with a note when it does not descend from `origin/main`, and `Workspace` gains `dev`. A handoff with
  no scope now reviews `dev..task/<id>`; once `dev` was rewritten under the branch, it starts at the branch's fork point from `dev`, and with
  neither it stops and asks for the scope. `warden workspace task <id> [--from main]` and `review <id> <tip>`, and the handoff skill's new
  `workspace.ts`, print a task worktree cut from `dev` (or `origin/main`) and a detached review worktree, both under the work root. **Migration:** run
  `bun warden/src/bin.ts workspace` (in an app, `bun x warden workspace`) once, so the clone has `dev`, or name each scope as
  `<id>=<base>..task/<id>`.

- **`push.ts` promotes `dev` to `main` as one squash, after an integrated review and the full gate, and pushes a hotfix with `--hotfix`.**
  A promotion's candidate is `dev` or an ancestor of it, and its tasks are the `refs/integrated/<id>` in `origin/main..<X>`. A file no task's
  review covers is refused. A file two tasks combined on `dev` is allowed only with `--integrated <P>=<X>`, which names a review whose recorded
  scope is exactly `origin/main..<X>` with no paths. A promotion is refused without that review. `--checked <X>`, from cc-tester's
  `bun run verify` on `X`, is required on every push; `--full` and the push-time unit check are gone. Under the main lock the push replays
  `dev`'s commits above `X` onto the pushed commit with `dev`'s tree unchanged. It then moves `main`, pushes, and restores `main` on a refusal
  with `dev` unchanged. Last, it moves `dev` and remaps the integrated refs above `X`. `--hotfix --reviewed <id>=<tip> …` pushes a branch cut
  from `origin/main` under strict coverage. It refuses before anything moves when `dev` cannot be replayed onto the hotfix, naming the commit and
  files, and replays `dev` onto it after the push. `push.ts realign` rebases `dev` onto `origin/main` under the lock and pushes nothing.
  `status` prints `mode:`, `dev:`, `task:`, `combined:`, `overlap:`, `integrated:`, `waiting:` and `realign:`, and the clean reports whether `dev`
  descends from `origin/main`. `handoff.ts --integrated <id>` marks a promotion's review in the brief and refuses one whose scope names paths.
  `PushOptions` loses `full` and needs `checked`, `PushStatus` and `PushReport` gain `mode` and `dev`, and `@y-core/forge/warden` exports
  `realignDev`. **Migration:** run `push.ts status`, hand off a "Promote dev to main" review with `--integrated`, send `bun run verify` on `X` to
  cc-tester, then push with `--checked <X> --integrated <P>=<X>`; push a branch cut from `origin/main` with `--hotfix`.

- **The main lock guards `dev` as well as `main`, and its refusal says so.** A held `forge-main.lock` now refuses with "another push or
  integration holds … — main, dev and origin/main are unchanged; run it again once it finishes". **Migration:** match the new text where a
  script reads the old one.

- **`rateLimit` and `rateLimitCheck` throw when `methods` lists `HEAD`, and `methods` matches the request method whatever its case.** A
  lowercase `patch` request used to pass a limit configured with `["PATCH"]` without spending. HEAD reaches the chain as GET, so `GET` already
  counts HEAD requests and a `HEAD` entry could never match. **Migration:** remove `HEAD` from `methods` and keep `GET`.

- **`cloudflareWorkerSteps` adds `validate-deploy-unarmed` to `static`, and no option removes it; `validate-dev-bundle` no longer reads
  `WRANGLER_BUILD_CONDITIONS`, and `DevBundleCheckConfig` loses `env`.** The row fails a deploy that would read an armed artifact or carry a
  development setting: a `forge-dev` shell, a `__FORGE_DEV__` define, a `*.dev.ts` alias, an armed `build.command`, `FORGE_DEV_ORIGINS` in
  `vars`, a `main` or asset directory under `.forge/` or marked armed, a script or workflow line deploying any of these, a script or workflow
  line that runs `wrangler deploy`, `wrangler versions upload`, `wrangler preview` or `cloudflare/wrangler-action` at all, and `forge-dev` in a
  root `.env*` file. **Migration:** remove the setting it names; pass the shell check's `env` to `checkDeployUnarmed` instead of
  `checkDevBundle`; replace each `wrangler deploy` with `forge cf deploy`, each `wrangler versions upload` with `forge cf upload` and each
  `wrangler preview` with `forge cf preview`, wrangler's flags after `--`; replace a `cloudflare/wrangler-action` step with
  `run: bunx forge cf deploy`; set the Workers Builds deploy command to the `src/tooling/db/README.md` `deploy` row, and its Preview command to
  `forge cf preview`.

- **`isDevModule` moves from `@y-core/forge/tooling/gate` to `@y-core/forge/tooling/cf`.** **Migration:** import it from
  `@y-core/forge/tooling/cf`.

- **`forge release` no longer refuses a patch release when the export surface shrinks, and `--allow-semver` is removed.** **Migration:** drop
  `--allow-semver` from any release invocation; a `minor:` or `major:` subject still asks for that bump.

- **`createConfig` takes no third `overrides` argument, and `@y-core/forge/config` no longer exports `ConfigOverrides`.** Its `detect` ran
  on every resolution in a deployed Worker and its `patch` output skipped validation (`NAMESPACES.md` §5i). **Migration:** move the patch to the
  app's `#app/relax` pair, an identity `patchConfig` in `src/app/relax.strict.ts` with a `whenArmed` twin in `src/app/relax.dev.ts`, and
  apply it as `createConfig(map, v.pipe(schema, v.transform(patchConfig)))`; see `src/config/README.md`.

- **`StepBase.requires` and `StepOptions.requires` may now be a list**, so code that reads a step's requirement (`step.requires?.tool`,
  `browserStep().requires?.probe`, `.hint`) no longer type-checks. **Migration:** handle the array arm, e.g.
  `const [first] = [step.requires ?? []].flat()`, or pass both requirements as a list instead of combining their probes by hand.

- **`@y-core/forge/context` no longer exports `EnvKey` or `ExecutionContextKey`.** Both were internal keys forge sets for each
  request. **Migration:** read `env` and `executionCtx` off `getAppContext(context)`, and build a test context with `createTestContext`.

- **forge spells "color" the US way everywhere, which renames public names in `render/pdf` and one rule id.** `PdfImage.colourSpace` is
  now `colorSpace`; the `PdfConformanceRule` value `"colour-space"` is now `"color-space"`; the `PdfRenderError` kinds `"colour-name"` and
  `"colour-notation"`, which `createPdfPalette` returns, are now `"color-name"` and `"color-notation"`; and the register rule
  `forge-ui-no-colour-package` reports as `forge-ui-no-color-package`. **Migration:** rename the field, the three literals and any match on the
  rule id.

- **`validate-config-files` holds what `config/` holds** (`CONFIG_BASELINE.md` §6): the `*.config.ts` entry points, the `.ts` modules
  they import directly or through one another, and the state files a tool writes there — `stateFiles`, defaulting to `CONFIG_STATE_FILES`,
  the release's `config/changelog-sections.json` and the ratchet's `config/rules-baseline.json` — and the directories a tool writes there,
  `stateDirs`, defaulting to `CONFIG_STATE_DIRS`, `forge db`'s `config/db/`. It fails a test, a module running `import.meta.main`, a module
  nothing imports, any other file and any other subdirectory, and the row now watches `config/**`.
  **Migration:** move a test beside the code it exercises, a script into the namespace whose artifact it writes, and a subdirectory's files
  to the code they serve; declare any other file or directory a tool writes there in `stateFiles` or `stateDirs`.

- **`browserStep`, `crossEngineStep` and `workerdStep` take no `watches`.** A Playwright spec reaches the app through the server it starts,
  so a path list could only skip a run `--affected` should make; their options are `PlaywrightStepOptions`, `StepOptions` without
  `watches`. **Migration:** drop `watches` from those calls.

- **`wardenAppSteps` adds a `warden:check` row to the static tier, and the consumer lint base refuses layer-crossing imports.** A
  controller importing another controller, a service importing a controller or a view, and a view importing a service or a controller now fail
  `lint` under `src/tooling/config/oxlint.base.json`, each message opening with its rule id. `warden:check` runs the register's patterns,
  failing on a `fail`-level hit and warning once per `warn` rule with hits. The `CODE_REVIEW.md` §3b sections hold no commands any more.
  **Migration:** move a cross-layer import to middleware or a service; repoint a golden query that expected `canon:CODE_REVIEW.md#3b` for a
  layer rule at the section that argues the rule, such as `canon:APP_ARCHITECTURE.md#2c`.

- **Every forge lint message opens with its rule id as `[rule-id] `, and names no corpus file.** A message read
  `<detail> (<id> — <corpus path>)`; it now reads `[<id>] <detail>`, and the 9 rules that reported without an id carry one too, among them
  `[forge-sql-in-loop]` and `[forge-type-import-separation]`. No lint message cites a document section (`DOC.md §N`) any more. Internally each
  rule is built with `defineLintRule(id, spec)`, which replaces the `reporter` helper, and `ReportedId` is gone; neither was exported.
  **Migration:** a script or snapshot that matches lint output on the old trailing `(id — path)` matches the leading `[id]` instead.
- **`ModernCssRule` has no `corpus` field**, and no row of `MODERN_CSS_RULES` or `MODERN_CSS_CITED_RULES` carries one. `validate-modern-css`
  findings no longer start with `<id>: ` or end with the corpus path; the id is the finding's `rule`, which `formatFinding` prints as `[id]`.
  **Migration:** drop `corpus` from a hand-built `ModernCssRule`, and read a rule's explanation from `src/ui/design/reference/16-platform.md`.
- **Gate findings name no document section.** The comment-budget and cross-engine-tag findings drop their `§5a`, `§5b`, `§5f` and
  `(docs/TEST_RUNNERS.md §1g)` text and carry the rule id in `rule` instead: `code-rules-comment-budget`, `code-rules-comment-forbidden`,
  `code-rules-field-gloss` and `forge-test-cross-engine-tag`. **Migration:** a match on the `§` text matches the `[id]` prefix instead.
- **`@y-core/forge/tooling/lint` no longer exports `RULE_CORPUS_PATH`, `RULE_ENFORCER`, `lintKeyOf`, `corpusIdOf`, `RuleId` or
  `RuleEnforcer`, and `ModernCssRule` has no `enforcer` field.** Which mechanism detects a rule is now the rule register's, in
  `config/rules.config.ts`, and each plugin rule carries the id it reports under. `validate-design` no longer holds the plugin against a
  register, and `DesignCheckConfig` in `@y-core/forge/warden/checks` drops `oxlintConfig`. **Migration:** read a rule's rationale section
  with `warden rules` instead of `RULE_CORPUS_PATH`, take a lint key from the plugin's own rule names instead of `lintKeyOf`, drop
  `enforcer` from a hand-built `ModernCssRule`, and drop `oxlintConfig` from a `checkDesign` config.

### Added

- **A clean review verdict lands the task on `dev` as one commit, through the handoff skill's new `integrate.ts`.**
  `integrate.ts <id>=<reviewed tip> --subject "<task summary>"` refuses unless the recorded scope, `refs/review/<id>` and the given tip agree,
  and while `dev` is checked out anywhere. It merges the scope onto `dev` with a three-way merge from the scope's own base, taking only the
  scope's files when it names paths, so a conflict outside them is ignored. When `dev` already holds the change, it sets
  `refs/integrated/<id>` and makes no commit. Otherwise it runs the task check on the new commit, moves `dev` by compare-and-swap under the
  main lock, and sets `refs/integrated/<id>`. When `dev` moves meanwhile, it rebuilds the merge, up to three attempts. A conflict or a red check
  exits 1 and moves nothing. It then removes the review worktree, and the task's worktree and branch once `dev` holds them, keeping the review
  ref and scope. Clearing a reviewed task's scope also deletes its `refs/integrated/<id>`. `@y-core/forge/warden` exports `integrate`,
  `integrateScript` and the `IntegrateOptions`, `IntegrateReport` and `IntegratedTask` types.

- **`warden workspace` provisions and resolves the clone agents work in, `~/work/<repo>`.** Run in the host checkout, it clones that checkout
  there with its main worktree detached, or fetches the clone it already made, and prints the clone's path. Run in the clone or one of its
  worktrees, it fetches and prints the clone. It refuses a directory at the target that is not a clone of the host, and sets the host's
  `receive.denyCurrentBranch` to `updateInstead` when it is unset, so a push of main updates the host's files; a value already set is left
  alone, with a note. `@y-core/forge/warden` exports `resolveWorkspace`, `workspaceScript` and the `Workspace` type, and `WorkflowEnv` takes
  `workRoot`.

- **`warden_check` takes a `root` argument, and refuses a `diff` from a host checkout without it.** `root` names a worktree of the `~/work`
  clone, such as a task's or a review's, whose files and refs are judged; one outside the clone is refused. When the MCP server starts in a
  host checkout that has a clone, a `diff` without `root` returns an error that asks for `root` and lists the clone's worktrees; it never
  sweeps the clone's main worktree. A `diff` runs in place when the server starts inside the clone or one of its worktrees, or in a host
  checkout with no clone yet, and a sweep with neither `diff` nor `root` judges the server's root as before. The register is still read from
  the server's root. `callTool` takes the work root that holds the clone as an optional fifth `workRoot` argument, `~/work` by default; the
  clone is `<workRoot>/<repo>`.

- **`appContrast()` takes `mappingFile`, `criteria` and `replacePairs`**, so an application that maps tokens in its own stylesheet and measures
  its own pairs against its own floors builds its contrast row through the helper instead of a raw `contrast` config. Each defaults to what
  `appContrast()` did before: forge's `theme-base.css`, forge's `CRITERION`, and `pairs` measured after forge's `CONTRAST_PAIRS`.

- **`forge cf build --dev --outdir <dir>` writes the dev-armed Worker bundle without deploying it**: `wrangler deploy --dry-run` with the
  `__FORGE_DEV__` define and the `forge-dev` build condition that `forge cf dev` uses, passing `--config`, `--env` and `--alias` on to wrangler.
  A frozen dev preview no longer sets `WRANGLER_BUILD_CONDITIONS` or `--define` itself. `@y-core/forge/tooling/cf` exports `createBuildCommand`.
  `--outdir` must lie under `.forge/`. The command writes a `.forge-armed` marker beside the bundle and a `//! forge:armed` line, which survives
  a re-bundle, into each module, which `validate-deploy-unarmed` refuses to deploy. `@y-core/forge/tooling/cf` also exports `markArmedOutput`,
  `ARMED_MARKER` and `ARMED_BANNER`.

- **`forge cf deploy`, `forge cf upload` and `forge cf preview` run `wrangler deploy`, `wrangler versions upload` and `wrangler preview` only
  after refusing anything armed**:
  - `forge-dev` in the shell or a `.env*` file;
  - `__FORGE_DEV__`, a development `alias`, `FORGE_DEV_ORIGINS` or an armed path in their arguments or the wrangler config, its `previews`
    block included;
  - then any `*.dev.ts`, `.forge/` file, marked file or armed banner in the bundle a `wrangler deploy --dry-run` of the same arguments builds.

  No flag permits one. `--check` judges and deploys nothing. Each refuses `--dry-run`, `--outdir`, `--outfile`, `--metafile`, `--cwd`, an
  unbundled deploy, `wrangler.toml` and a redirected config. `@y-core/forge/tooling/cf` exports `createDeployCommand`, `createUploadCommand` and
  `createPreviewCommand`. `forge cf preview` also refuses a config with no `previews` block for the selected environment, its own or the
  top level's it inherits, since `wrangler preview` would otherwise build with the dashboard's Preview base config, which forge never judges.

- **`forge cf sync` checks the Workers Builds deploy commands.** It reports a row for the production deploy command, and for the Preview
  command when previews are enabled. Production accepts only `forge cf deploy`. The Preview command accepts `forge cf preview`, or `forge cf
  upload` for a team that switched to version uploads. The row is `drift`, and `--check` exits 1, when the command runs `wrangler deploy`,
  `wrangler versions upload` or `wrangler preview` directly, runs a forge verb its scope rejects, or runs none its scope accepts, whether
  directly or through a `package.json` script. A Preview command that reaches `forge cf deploy` is therefore drift, since it would replace
  production. `--commit` never changes them. `--resources ci` selects them. The token needs Workers CI Read on a user-scoped token;
  without it the commands go unchecked, with a note. `@y-core/forge/tooling/cf` exports `createBuildCommandsHandler`, `judgeDeployCommand`,
  `readPackageScripts` and the `DeployScope` and `ForgeDeployVerb` types.

- **`forge cf sync` checks each existing Workers Builds Preview's own deploy command.** Each Preview keeps its own copy of the Preview
  command, so fixing the base command leaves earlier Previews running the old one. With previews enabled, sync reports one `build_commands`
  row per Preview that pushes build, labelled with its branch and judged like the base command. `--check` exits 1 while any of them is
  drift. Previews that pushes do not build are counted in a note, not checked.

- **`createApp`'s `logger` may be a function of the env**, `(env) => Logger`, called with the request's env for a record no request logger
  takes. A throw before the chain, such as a config that fails to resolve, then reaches the channels the env decides, where a fixed `Logger`
  printed it to the console. A throw from the function falls back to `createLogger("app")`, which records it before the `Unhandled error`.

- **A gate step's `requires` takes a list of requirements**, as `StepRequirement | readonly StepRequirement[]` on `StepBase` and
  `StepOptions`. The gate probes each in order through the run's shared probe cache and reports the first absent one with its own hint, so a
  step needing two tools no longer combines their probes by hand. `--list` names every tool of the list.

- **A gate step's `stamp` names an input outside the work tree, and a change to it runs the step whole at `runtime`.** `stamp(cwd)` returns a
  string, such as an installed package's version, and a green run of the whole gate records it in the receipt under the step's label. A row that
  no pending change reaches still runs whole when its stamp differs from the recorded one, when no receipt records one, or when `stamp` throws. A
  row whose stamp returns `undefined` is left to its `watches`. `--reuse` runs the gate when a stamp has changed.

- **`testStep` takes `timeoutMs`**, passed to `bun test` as `--timeout`, so a parallel suite whose subprocess tests run longer under
  load can raise the default per-test timeout in one place; a non-positive or fractional value is refused when the table loads.

- **The `merge` skill's `push` stops on a unit that adds structure** — a new root-level file or directory, or a new directory at any depth —
  listing each one and pushing nothing; `--structure-approved` (`PushOptions.structureApproved`) passes it once the user has said yes.

- **`validate-css-sources` takes `quotedClasses`**: files whose class-shaped strings are quoted data, never rendered, each with a reason,
  which pass B skips; an entry naming no file or giving no reason fails.

- **New findings on existing steps.** `validate-packaging` fails a `files` negation naming one file, a script reaching outside the checkout
  through `../`, and an `engines.bun` floor off the Bun `packageManager` pins. `validate-co-location` fails an exemption its filename
  convention already covers. `validate-config-files` takes `markdown`, holding `.oxfmtrc.json` to ignore `**/*.md`, and `nodeSubpaths`,
  holding `playwright.config.ts` to forge's `forge.node` subpaths. `validate-rules` sweeps each rg detector's `examples` and, given
  `sourceReach`, fails an rg rule that reaches no file under a tree unless it is exempted with a reason. `validate-comment-budget` takes
  `coverTracked`, failing a `.ts`, `.tsx` or `.css` file in the git work tree its `sources` leave out.

- **`noBuildStep` and `checkNoBuild`, in `@y-core/forge/tooling/gate`**: the `validate-no-build` row fails any resolved row of a step table
  whose command runs a bundler, the compiler's emit or a `build` script.

- **`warden check`, the `rg` detector kind and `@y-core/forge/warden/sdk`.** A register entry may carry an `rg` pattern with paths, globs,
  a `fail` or `warn` level and a triage note; `warden check [--files|--diff] [--rules] [--json]` matches them in JS, as `rg -n` would, and
  prints each hit with its rule's statement, rationale and triage. The SDK exports `rules`, `corpus`, `check` and `steps` for a script or a
  REPL. The warden MCP server adds `warden_check` and `warden_query`, which runs an async arrow over the same data in a sandbox.

- **`forge verify --json`** prints nothing but the failures, as `{ step, rule, file, line, message }[]` (`GateFailure` in
  `@y-core/forge/tooling/gate`).

- **The `handoff` and `push` skills ship scripts.** `handoff` records each task's scope, `<base>..<tip>[ -- <paths>]`, under
  `refs/review/<id>` and runs the task check once per tree. `push` holds every file the candidate changes to a reviewed tip by content,
  pushes the candidate's tree as one commit with exactly `git push origin main`, and then cleans what the push leaves. Their logic is
  `handoff`, `pushStatus`, `push` and `clean` in `@y-core/forge/warden`.

- **A rule register, and the `validate-rules` step in the static tier that holds it to the prose.** Each rule's id, one-sentence statement
  and detectors are declared with `defineRules` from `@y-core/forge/warden`, and `checkRules` fails when a marker, an entry, a lint key, a
  plugin rule's id or a finding's id has nothing on the other side. `warden rules` prints every registered rule with its rationale section
  and statement. `isValidRuleId` in `@y-core/forge/tooling/gate` accepts any lower-case kebab-case id of two or more segments, no longer only
  `forge-ui-` ones.

- **The `warden:ratchet` step in the static tier, holding `config/rules-baseline.json`.** The review-only share of the rule register may not
  rise. Its fixer writes the current counts and refuses to run where the share rose
  ([`docs/SOURCE_OF_TRUTH.md`](docs/SOURCE_OF_TRUTH.md) §5c).

- **The `guidance` detector kind and detector class, in `@y-core/forge/warden`.** A rebuttable `Default: … unless …` design rule registers
  `{ kind: "guidance" }`, which review weighs and nothing enforces; `validate-rules` allows it only as the sole detector of a statement opening
  `Default:`. The ratchet's review-only share and `warden rules --stats`'s `review share` count every rule but guidance, so the 250 Default design
  rules no longer dilute it and forge's baseline reads 28 of 300.

- **`testing/bun` declares more of `bun:test` and `"bun"`**: `expect<T>(value, message)`, `mockRejectedValue`, `mock.contexts`, a `jest`
  namespace (`fn`, `useFakeTimers`, `useRealTimers`, `advanceTimersByTime`), and `"bun"`'s `sleep`, `fileURLToPath`, `inspect`, `spawn`,
  `build`, `JSONC.parse` and `TOML.parse`, each merging with `bun-types` 1.4.4. `hash`, `version`, `Glob`, `CryptoHasher` and `Transpiler`
  stay out, because `bun-types` declares them as constants or classes that no stub declaration merges with (`TEST_RUNNERS.md` §1b).
  `testing/node`'s `BufferEncoding` takes `utf16le`.

- **`Finding.rule`, in `@y-core/forge/tooling/gate`**: the id of the rule a finding breaks. `formatFinding` prints it as `[rule] ` before
  the message when it is set, and a finding without one prints as before.

### Changed

- **A re-review after a rebase onto a moved `dev` reads only the task's own change.** When `--since <id>=<reviewed tip>` names a tip that is
  no ancestor of the new tip, `handoff.ts` also resolves the base of that reviewed scope. It takes the recorded scope's base when the record
  still ends at that tip, and otherwise the merge base of the two tips. It records the pair as `since <old base>..<old tip>` in the scope
  file, and the brief's scope line ends `since <old base>..<old tip>`. `cc-reviewer` then reviews
  `git range-diff <old base>..<old tip> <base>..<tip>`, which holds each commit's change against the reviewed one and the conflict
  resolution, and none of what `dev` gained between the two bases. A `since` that is an ancestor of the tip reads `<old tip>..<tip>` as
  before. `RecordedScope` gains `sinceBase`, and `recordScope` takes it as an optional fifth argument.

- **The synced skills and agents follow the `dev` trunk.** The handoff skill cuts a task's worktree with `workspace.ts task <id>` and, on a
  clean verdict, lands each task on `dev` with `integrate.ts`; a refused integration sends the task back to `doing`, rebased onto `dev`, and
  hands it off again with `--since`. The push skill promotes `dev`: it reads the status, integrates the closed `waiting:` tasks, hands off a
  "Promote dev to main" review with `--integrated`, sends `bun run verify` to `cc-tester`, and asks the user to approve the sha and subject
  before `push.ts push <X> --checked <X> --integrated <P>=<X>`; a hotfix has its own section. The release skill promotes first and pushes the
  release commit as a hotfix. `cc-reviewer` makes its review worktree with `workspace.ts review <id> <tip>`, reviews a scope marked
  `integrated` whole for coherence across tasks, and passes `warden_check` a `root` naming the review worktree. `cc-tester` runs the full gate
  before every push to main, and `cc-dev`, `cc-test` and `cc-doc` work only in their worktree under `~/work`. **Migration:** run
  `bun x warden sync` in an app.

- **The canon, the `CLAUDE.md` seeds and the app script baseline state the self-provisioning workspace and the `dev` trunk.** Sessions start
  and stay in `/src/<repo>`; agents work in `~/work/<repo>`, which the workspace command makes and fetches, so there is no setup step and no
  hand clone. `AGENT_WORKFLOW.md` §4b, §5a and §5b say that a clean verdict lands a task on `dev`, which lives only in the clone, and that one
  squash per promotion reaches `main` after an integrated review. §4 runs the full gate before every push to `main`, a hotfix and a release
  commit included, and `TESTING.md` calls it the promotion gate. The seeds' Checks tables replace the Push and Epic rows with Integrate and
  Promotion. `CONFIG_BASELINE.md` §4 gives an app's `dev:forge` as `test -d /src/forge || { echo "dev:forge: /src/forge is not available —
  nothing synced" >&2; exit 0; }; bun run /src/forge/src/tooling/dev/sync.ts`. **Migration:** in an app, set `dev:forge` in `package.json` to
  that value, and bring `CLAUDE.md`'s session paragraph and Checks table in line with the seed.

- **The fleet settings in `warden/claude/settings.json` no longer deny `gh` or wrangler's and `forge cf`'s deploy, secret, upload and preview
  verbs.** The workspace an agent runs in has no GitHub CLI and no Cloudflare credential, so those rules guarded nothing, and
  `Bash(forge cf deploy*)` blocked the local `forge cf deploy --check`. `bun x warden sync` writes the shorter list.

- `forge cf sync` refuses to push `FORGE_DEV_ORIGINS` as a secret: only an armed build reads it.

- **`forge release` keeps its gate record in `forge-release/<tag>.json` in the clone's shared git directory**, not in `.forge/release/` in the
  work tree, so a run in any worktree of the clone reuses a gate another one passed. A record under `.forge/release/` is no longer read and can
  be deleted. A `publishing-mismatch` over another tree now advises a release in a fresh worktree at `origin/<publishing>`
  (`git worktree add --detach`) rather than switching and merging in the caller's tree.

- **`forge release` no longer has a read-only `.git` mode.** It served only a clone mounted into the workspace without write access; a release
  now runs in a clone the workspace owns, so the run always commits and tags itself. The `commit:` row no longer reads
  `on the host (.git is read-only)`, and the printed host commit and tag steps are gone. A run that stops before its commit, when a pre-commit hook
  refuses it for example, still leaves the release open for the next run to finish.

### Fixed

- **`judgeDeployCommand` and the `deploy-unarmed` gate check refuse a wrangler upload whose flags come before the verb**, such as
  `npx wrangler --env production deploy`. Before, only a verb right after `wrangler` was recognised, so both let such a command through. A
  `deploy` or `preview` before wrangler's verb counts even when it may be a flag's value: `wrangler --env preview dev` is refused, while
  `wrangler dev --env preview` is not.

- **`forge cf deploy`, `forge cf upload` and `forge cf preview` delete their temporary bundle directory when the dry run fails.** Before, a
  failing `wrangler deploy --dry-run` exited the process before the cleanup ran, so each failed run left a `forge-cf-deploy-*` directory in the
  system temp directory. The command still exits with wrangler's code.

- **`forge verify --only <step>` runs the step whole at `runtime`, even when no pending change reaches it.** Before, a row that `--only` named and
  the pending changes missed was reported `untouched`, so `--only db:lint` ran nothing and the run failed as one that ran no step. `--reuse` still
  refuses `--only`, so no receipt vouches for a forced row.

- **A committed `@y-core/forge` bump runs `db:lint`, `db:schema` and `db:types` under plain `forge verify`.** `dbSteps` stamps its rows with the
  version installed in `node_modules`, so the first run after an upgrade runs them whole, without `--only`. The first run after this release also
  runs them once, because older receipts record no stamp.

- **`forge release` under `tagOn: "pushed"` recovers a previous tag whose release commit the squash push re-made.** When the remote lacks the
  tag and the publishing branch carries exactly one commit with its subject, `package.json` version and tree, the run re-points the local tag
  there, pushes it and stops, rather than refusing as `history-rewritten` or `tag-unpushed`. Any other mismatch still refuses as `tag-unpushed`.

- **`testing/bun`'s `.each` takes `as const` rows**, including a callback that names fewer cells than a row holds. `mockRestore()` returns
  `void`, as it does in `bun-types`, so `afterEach(() => spy.mockRestore())` typechecks.

- **`testing/node`'s `readFileSync(path)` returns a `Buffer` backed by an `ArrayBuffer`**, so it passes as a `BufferSource` or a `BlobPart`
  (`WebAssembly.compile`, `new Blob([…])`, `new Response(…)`) and takes `.toString(encoding)`. `Buffer` now extends `Uint8Array<ArrayBuffer>`
  and declares `readUInt32LE`, a `subarray` that returns a `Buffer`, and `toString(encoding, start, end)`. In a program that also loads
  `@types/node`, it still does not satisfy the global `Buffer` (`TEST_RUNNERS.md` §1b).

- **`applyMiddlewareChain` names the fix when a contribution such as `createAuthGuards` needs a session lifetime and the session cookie sets
  no `maxAge`.** The error asks for a `maxAge` of at least the seconds needed, and says a cookie's `expires` does not count: it is a fixed
  date, so the time it leaves shrinks after each deploy. A cookie set with `expires` alone still fails the check.

---

## [0.8.0] — 2026-11-26

### Breaking Changes

- **The chain's `session` slot takes only a `SessionMiddleware`, checks that it set a session, and the CSRF `subject` takes `"session"`.**
  `createAnonymousSession` and `sessionMiddleware` return the branded `SessionMiddleware` (exported from `@y-core/forge/session`), and
  `MiddlewareChainOptions.session` and `MiddlewareContribution.session` accept nothing else. A request the slot leaves without a session on
  `sessionCtx` throws, naming the slot. `CsrfPolicyOptions.subject: "session"` binds every token to the chain session's id, and a chain given
  it with no session slot throws at registration; `csrfMintStage` mounted by hand throws on `"session"` and still takes a resolver.
  `SignedCookie` gains a readonly `maxAge`. **Migration:** replace `subject: (c) => sessionCtx.getOptional(c)?.id` on the chain's `csrf`
  with `subject: "session"`. Pass the session slot what `createAnonymousSession` or `sessionMiddleware` returns, never a hand-written
  `Middleware`. A hand-built object typed `SignedCookie` adds `maxAge`.
- **`createUnsignedCookie` moves from `@y-core/forge/session` to `@y-core/forge/http`, with its types.** `UnsignedCookie`,
  `UnsignedCookieOptions` and `CookieAttributes` move with it, and `session` exports none of them. `http` also exports
  `COOKIE_ATTRIBUTES_DEFAULT` (`Path=/`, `SameSite=Lax`, `HttpOnly`, `Secure`), which `createSignedCookie`, `createFlash` and the `d1Sessions`
  bookmark cookie use, so the cookies they set are unchanged. **Migration:** import `createUnsignedCookie`, `UnsignedCookie`,
  `UnsignedCookieOptions` and `CookieAttributes` from `@y-core/forge/http` instead of `@y-core/forge/session`.
- **The app root owns the CSRF policy: `MiddlewareContribution` has no `csrf`.** The policy is `MiddlewareChainOptions.csrf` alone, so a
  contribution that carries one no longer compiles, and one that reaches the chain anyway throws at registration, naming the root `csrf`
  option. The "two sources each supply a csrf policy" throw is gone. **Migration:** move the
  `csrf` a contribution carried to the `csrf` option of `applyMiddlewareChain`, beside `session`. Where two sources each carried one, merge
  them into one policy: its `paths` and `exclude` cover what both did.
- **The auth guards take the services resolver as `services`, not a `sessions` resolver of their own.** `AuthGuardOptions.sessions` is
  gone, so `requireAuth`, `resolveAuth` and `createAuthGuards`' `auth` take `services: AuthRequestServicesResolver`, the resolver
  `authRequestServices` returns, and resolve the session through the one store it builds per request. `requireAuth` and `resolveAuth` built
  without one throw rather than admit every visitor as anonymous. **Migration:** replace `sessions: resolveServices.sessions`, or a resolver
  that built its own `createAuthSessionStore`, with `services: resolveServices`. Set the session bounds once, as `sessionOptions` on
  `authRequestServices`, and drop any second store built only for the guards.
- **`createAuthGuards` returns a `MiddlewareContribution`, and the chain refuses a session cookie that ends before the auth session.** It
  returned `MiddlewareGuardGroup[]`; it now returns `{ guards, sessionMaxAgeAtLeastMs }`, the lifetime read off `auth.services`, which gains
  `absoluteLifetimeMs`: `sessionOptions.absoluteLifetimeMs`, or `AUTH_SESSION_MAX_MS`. `MiddlewareContribution` gains
  `sessionMaxAgeAtLeastMs`, and `applyMiddlewareChain` throws at registration, naming both values, where the largest one contributed exceeds
  the session slot's cookie `maxAge`, where that cookie sets no `maxAge`, or where there is no session slot. An app whose session cookie sets
  no `maxAge` now fails at registration; `createAnonymousSession`'s 365-day default passes. **Migration:** move `guards: createAuthGuards({ … })`
  to `contributions: [createAuthGuards({ … })]`, beside any other contribution, and read `.guards` where the result was used as an array. Give
  the session cookie a `maxAge` of at least the auth session's absolute lifetime in seconds — 604800 for the default 7 days. A hand-built
  `AuthRequestServicesResolver` adds `absoluteLifetimeMs`.
- **`rateLimit` names its binding, and the chain checks the name at registration.** `RateLimitOptions.limiter` is gone; `binding: string`
  names the binding, read from `c.env` per request. `RateLimitBinding` is gone; the binding's type is `RateLimit`, Cloudflare's own shape and
  the name `forge cf gen env` emits. `MiddlewareChainOptions` gains `rateLimits`, the generated `RATELIMITS` table, which the chain publishes
  on every request. `applyMiddlewareChain` throws at registration, naming the group's paths, where a group's binding is declared neither in
  `bindings` nor in a contribution's binding specs, or is not a key of `rateLimits`, and where `bindings` is not a valibot object schema to
  find it in. A route-level `rateLimit` whose binding is missing from a published `rateLimits` throws on the request. A group's `rateLimit`
  also takes an array, run in order, and `RateLimitOptions` gains `methods`, every method by default; a request by any other passes without
  calling the binding. **Migration:** replace `limiter: (c) => c.env.MAIN_LIMITER` with `binding: "MAIN_LIMITER"`, and `RateLimitBinding`
  with `RateLimit`. Run `forge cf gen env` and pass the generated `RATELIMITS` to `applyMiddlewareChain` as `rateLimits`. Declare each
  group's binding in the chain's `bindings`, as a `v.object` entry, or as a contribution's `BindingSpec`: required to fail every path when it
  is absent, optional to answer `503` on its own paths only, and there only for the methods its limit counts. A `bindings` schema that is not a valibot object schema, such as a
  `v.intersect`, moves the rate-limit binding to a contribution's `BindingSpec`.
- **Sign-out destroys the session.** `clearAuthSession` deletes the D1 row, then calls `destroy()`, so the cookie is cleared and the next
  request starts a fresh session: visitor data set before sign-out is gone. A store failure still answers its error and leaves the session
  intact. `AuthWebOptions.signOut: { keepVisitorData: true }` keeps the old behaviour, dropping only the auth keys and rotating the id, and
  `clearAuthSession` takes the same value as its third argument. With `signoutClearsSiteData`, the storage clear a sign-out owes is marked by
  a five-minute `__Host-auth-site-data-owed` cookie instead of a session key, because the session is destroyed; `signoutSiteData` and the next
  sign-in clear it. Under `keepVisitorData` the mark stays on the session.
  **Migration:** move visitor data that must outlive a sign-out into the browser, such as a form draft in `sessionStorage`, or pass
  `signOut: { keepVisitorData: true }` to the auth options. A caller of `clearAuthSession` that writes to the session afterwards passes the
  same option, or writes before the call, because a destroyed session throws on `set`.
- **A step-up refused for a spent attempt budget answers `429`, not `422`.** The verify page and its failure panel re-render as before, at `429`,
  with `Retry-After` set to the factor's `attemptWindowMs` in whole seconds: an emailed code's `guessWindowMs`, an authenticator app's or a
  recovery code's `lockoutMs`. A factor that reports no window answers `429` without it. The primary sign-in keeps `422` for a throttle, the
  same answer as a code that did not match, so the status cannot tell an attacker the address has an account. **Migration:** a client or
  test that read `422` as a step-up throttle reads `429`, and may honour `Retry-After`.
- **`createAuthGuards` recovers a CSRF-refused sign-out itself, takes `onRefuse` for its HTML groups, and its JSON groups answer in
  problem+json.** A sign-out `POST` refused for its token answers a `303` to the confirm page (a `204` with `HX-Redirect` under htmx) on every
  mount, with no hook passed. `createAuthGuards`' `onRefuse` answers its HTML groups' origin, rate-limit, CSRF and `require-admin` refusals,
  and one it declines passes to the chain's. The `ceremony` and `passkeyCeremony` groups answer every origin, rate-limit and CSRF refusal with
  `refuseAsProblem()` whatever is passed. The passkey client reads that `application/problem+json` on a `400`, `403`, `413`, `429` or `503`
  and reports its status as `PasskeyOutcomeDetail.status`. `authCsrfRefusal(paths)` stays exported as a `RefuseHook` that answers only the
  sign-out refusal and declines every other. **Migration:** delete `onForbidden: authCsrfRefusal(paths.auth)` from the CSRF policy and pass no
  hook for sign-out recovery. Pass `createAuthGuards({ …, onRefuse })` only for the refusals your pages render, returning `undefined` for the
  rest. A client of the ceremony endpoints that read a plain-text refusal body reads `application/problem+json`.
- **Every chain guard refuses through one hook, `onRefuse(c, refusal)`, and the per-guard hooks are removed.** The CSRF policy's
  `onForbidden`, `rateLimit`'s `onLimit` and `requireAdmin`'s and `createAuthGuards`' `onForbidden` are gone. `applyMiddlewareChain`, each
  guard group, `originProtection`, `rateLimit` and `requireAdmin` take `onRefuse`, which receives a `Refusal` (exported from
  `@y-core/forge/context`) narrowed by `guard`. A hook returns `Response | undefined`: `undefined` declines, passing the refusal to the next
  hook out — the guard's own, its group's, the chain's — and then to forge's plain-text default, and `Retry-After` is kept whichever answers.
  A CSRF body over `maxBytes` now goes through the hook as `413` reason `too-large`, and a body the policy cannot parse answers `400` reason
  `unreadable-body` where it answered `403` `missing-token`. Every `503` from `rateLimit` — absent binding, failed key, failed binding — goes
  through the hook too. Every refusal is logged as `security.<guard>.refused`, at `warn` for a 4xx and `error` for a 5xx, an absent binding
  in a strict build included, except that a guard writes one line per minute for repeated identical `429`s, and the next line it writes
  carries the count it held back as `collapsed`; the `rate-limit` source's own key and binding failure lines are replaced by it. A
  hand-wired `csrfVerifyStage` takes the answer to refuse with. **Migration:** move `csrf.onForbidden: (c, reason) => …` to `applyMiddlewareChain`'s `onRefuse: (c, refusal) => …`,
  reading `refusal.reason`, or onto the guard group whose paths it served; replace `onLimit: (c) => …` with `onRefuse: (c, refusal) => …`;
  replace `onForbidden` on `requireAdmin` and `createAuthGuards` with `onRefuse`. Return `undefined` from a hook for a refusal it does not
  render, and handle an `undefined` result where code calls a `RefuseHook` itself. A client that branched on `403` for an unparseable CSRF
  body branches on `400`. A log query on `form.refused` or the `rate-limit` source's failure lines reads `security.csrf.refused` and
  `security.rate-limit.refused`.
- **`authNav` mints its sign-out token through the app's CSRF policy, and `csrfMinter`, `CsrfMinterOptions` and `authNav`'s `ring` are
  removed.** `authNav` bound its token to the session id with a ring of its own, so under a policy with any other `subject` its sign-out token
  never verified. It now calls `mintCsrf`, under the policy's ring and subject; on a request the policy does not cover, a signed-in viewer
  gets a link to the sign-out confirm page in place of the form. **Migration:** drop `ring` from `authNav({…})`. Replace
  `csrfMinter({ ring, subject })(c, path)` with `mintCsrf(c, path)` on a request the policy covers, and put a target that was minted with
  `subject: false` in the policy's `unboundPaths`.
- **`testing/d1` no longer re-exports `sql`, and `explainPlan` takes the query's text and parameters** where it took a fragment. A fragment
  is only ever read by the copy of `storage/db` that minted it, so its brand is a private `Symbol()` again. **Migration:** import `sql` from
  `@y-core/forge/storage/db`, and rewrite `explainPlan(db, fragment)` as `explainPlan(db, fragment.text, fragment.params)`.
- **A resolver forge caches per `env` is handed the `env`, not the request context.** `KeyRingResolver` is now `(env: Bindings) => KeyRing |
  Promise<KeyRing>`, and so is every `ring` built on it: `csrfMintStage`, the chain's `csrf` policy, `createAnonymousSession`, `createFlash`,
  `defineApproval`, `signedObjectLink`, `resolveAuthServices` and `createKeyRingResolver`, each resolved once per `env`.
  `createAnonymousSession`'s `kv` is now `(env: Bindings) => SessionKVBinding` as well. The cached value is keyed on `env`, so a
  resolver that read `c.url.host` or the session answered every later request with the first one's result. **Migration:** rewrite
  `ring: (c) => importKeyRing([c.env.SECRET])` as `ring: (bindings) => importKeyRing([bindings.SECRET])` and `kv: (c) => c.env.KV` as
  `kv: (bindings) => bindings.KV`, and drop a `getAppContext(c).env` inside one. Neither a ring nor a session KV binding can differ per host; a
  secret that does must be resolved per request outside it. Drop a `createKeyRingResolver(…)` wrapper around a `ring` and pass the
  `(bindings) => importKeyRing(…)` function itself: a `ring` option now refuses the wrapper in its type and throws at construction when handed
  one. Keep `createKeyRingResolver` only for a ring you resolve yourself inside a handler. A resolver still written over the request
  context now throws on its first request, naming that rewrite, instead of failing on an opaque `TypeError`.
- **A `ring` reads only the bindings it is typed over.** `KeyRingResolver`'s default `Bindings` is `Record<string, unknown>`, where it was
  `any`. `AuthOptions`, `CsrfPolicyOptions` and `MiddlewareCsrfPolicy` take a `Bindings` parameter, and `ring` on `authRequestServices`'
  `auth`, `resolveAuthServices`, `csrfMintStage`, the chain's `csrf` policy and `defineApproval` is typed over the bindings the call names.
  A binding the app's `Bindings` does not declare is a compile error. So is a stale `(c) => configStore.get(c.env)`, which used to compile and
  then answer `500` on its first request. Under the default bindings each binding reads as `unknown`. **Migration:** name the app's bindings
  where the ring is passed: `applyMiddlewareChain<AppEnv>(app, …)`, `authRequestServices<AppEnv>(…)`, `defineApproval<AppEnv>(…)`, or
  `AuthOptions<AppEnv>` on a standalone object. Rewrite a stale ring as `(env) => …configStore.get(env)…`. A value typed as the bare
  `KeyRingResolver` or `AuthOptions` that reads a binding becomes `KeyRingResolver<AppEnv>` or `AuthOptions<AppEnv>`.
- **Trust in Cloudflare headers is declared once, on the chain: `RateLimitOptions.trustCfHeaders` is gone, and `buildGuardChain` is no
  longer exported.** `applyMiddlewareChain`'s `trustCfHeaders` is published on the request, and every rate limit's client-IP key, by default
  or with `keySuffix`, reads it: a guard group's, a route's and an approval's. A guard group's or an approval's limit with no `key` under a
  chain without `trustCfHeaders: true` throws at registration, naming the group's paths. A route-level `rateLimit` with no `key` where no
  chain published trust answers `503` with reason `key-failed` through the refusal hook, logged, instead of throwing at construction.
  `buildGuardChain` leaves `@y-core/forge/app`. **Migration:** delete `trustCfHeaders` from every `rateLimit` and set `trustCfHeaders: true`
  once on `applyMiddlewareChain`; off Cloudflare, or in an app that wires `app.use` without the chain, pass a custom `key`. Move a group
  mounted with `buildGuardChain` to the chain's `guards`. A custom `key` replaces the client-IP key whatever the trust, so to extend the IP
  key pass `keySuffix` instead.
- **An approval's guards are a chain contribution, and `registerApproval` takes no `trustCfHeaders`.** `defineApproval` returns
  `approval.contribution`, which carries the prompt's origin check and rate limit as a guard group; `registerApproval(app, approval)` only
  maps the prompt. A chain group covering the approval's path used to verify the CSRF token before the approval's origin check and rate
  limit ran; both now run first. The approval's limit keys under the chain's `trustCfHeaders`. A prompt whose contribution never reached the
  chain answers 500 rather than serving unguarded. A `trustCfHeaders` on an approval's or a group's `rateLimit` is now a type error.
  **Migration:** replace `registerApproval(app, approval, { trustCfHeaders: true })` with `registerApproval(app, approval)`, add `approval.contribution` to `applyMiddlewareChain`'s `contributions`, and set `trustCfHeaders: true`
  on the chain. Delete `trustCfHeaders` from the approval's `rateLimit`.
- **`createAuthGuards` refuses a `rateLimit` key that names no group, or one no group holds or inherits.** It throws at construction
  instead of dropping the limit silently. A key on the bare `admin` group is held by `admin.users` and `admin.elevate` through inheritance.
  **Migration:** remove a key the error names.
- **`createAuthGuards` gives a keyless group its nearest keyed ancestor's `rateLimit`, keyed per route, and refuses a group with neither.**
  A group with no key of its own takes the options of the nearest ancestor `rateLimit` keys, every limit in an array included, with the
  matched route pattern appended to its key (`routeKeySuffix`, or `${key(c)}:<pattern>` for a custom `key`), so two routes never share a
  budget and a request is charged once; an ancestor keyed `keySuffix: routeKeySuffix` already carries the pattern, so its key is inherited
  unchanged as `<ip>:<pattern>`. `false` mounts a group, and every keyless group under it, with no limit. A group holding routes of
  its own with no keyed ancestor throws at construction, naming every such group, where it mounted with no limit. Omitting `rateLimit`
  altogether still mounts no limits. **Migration:** key each named group, or an ancestor of it, a limit, or set it to `false` to mount it
  without one. A subgroup keyed only to repeat its parent's options can drop its key, which moves it to per-route budgets.
- **`csrfProtection` is removed from `@y-core/forge/form`: an app has one CSRF policy, supplied by the chain.** `applyMiddlewareChain`
  mints it right after the session and verifies a mutation once, after the request's origin check and rate limit, and forge's router
  verifies anything still unchecked after every `app.use` registration. There is no inline verifier, so a route's own `middleware` array
  no longer carries one. `CsrfProtectionOptions` is renamed `CsrfPolicyOptions`. **Migration:** pass its options as `csrf: {…}`, or put a
  route with its own guards in a guard group; rename `CsrfProtectionOptions` to `CsrfPolicyOptions`. An app wiring `app.use` by hand
  mounts `csrfMintStage(options)` where it mounted `csrfProtection`.
- **`applyMiddlewareChain` runs every matching guard group's origin check and rate limit before any group's `guards`.** It registered each
  group whole in turn, so an earlier group's guards ran ahead of a later group's rate limit on a URL both match. **Migration:** a rate-limit
  `key` must not read what a group's guards set; take identity from a `globals` middleware such as `resolveAuth` instead.
- **`createPrimaryNav` takes the app's contributions as a list, and `contribute` is removed.** Call
  `createPrimaryNav<Key, Ctx, State>([homeNav, notebooksNav])` from the app root, where each slice exports its `NavContribution` as a plain
  const; the bar renders in list order. Every bar-level menu and megamenu now carries a required `key`, and menus that share a `key` render as
  one, keeping the first one's position and listing children in list order. A nested submenu is never merged. `createPrimaryNav` throws when:
  - menus sharing a `key` have different `label`s;
  - a joining menu declares `filters` that differ, as a set, from the first one's, or a joining megamenu declares a different `align`;
  - a menu and a megamenu share a `key`;
  - a bar or footer link, at any depth, names a key no contribution gives an href;
  - two contributions carry one `hrefs` key, or an entry is labelled "Menu", as `contribute` did.

  **Migration:** replace each `nav.contribute(x)` with `export const x: NavContribution<…> = …` in the slice, and pass the list of them to
  `createPrimaryNav` in the app root. Give every menu and megamenu a `key`, the same one on menus meant to merge.
- **A caller can no longer change `createPrimaryNav`'s bar or footer after it is built.** `createPrimaryNav` freezes the copies it stores, so
  pushing into a menu's `items`, a megamenu's `groups` or a group's `group` taken from `definition()` throws a `TypeError`. It copies footer
  links too, so changing a footer object the caller kept no longer changes what `footer()` returns. Before, either change reached every later
  request and got around the refusals. `NavDefinition` and the types it holds (`NavSection`, `NavSectionItem`, `NavItem`, `NavLink`,
  `NavMenu`, `NavMegaMenu`, `NavSlot`, `NavGroup`) are now readonly all the way down, so such a write does not compile either.
  **Migration:** build a new definition in place of code that writes into one.
- **`readPdfFontPack` and `readPdfEmbeddedFonts` validate the pack and return a `PdfResult`.** Each takes the parsed JSON as `unknown` and
  refuses a pack whose fields are missing, non-finite, outside the style picklist, with a non-positive `unitsPerEm`, or whose `advances`,
  `glyphs` or `kerning` keys are not code points, as the new `PdfRenderError` kind `"font-pack"`. A code point key is a decimal from `0` to
  `1114111` (U+10FFFF) with no leading zero, so `"065"` is refused rather than read as `65`. The message names the field, cut at the record,
  so no input key reaches it. Before, either reader trusted the caller's cast, so a malformed pack reached the engine unchecked.
  **Migration:** replace `packs.map(readPdfFontPack)` with a map that collects each `ok` result's `data` and refuses on the first `error`,
  and drop the `as PdfFontPackData[]` cast on the parsed `packs.json`.
- **`oxlint.base.json` refuses a global `Bun`, `Buffer` or `process` in Worker source**, through `eslint/no-restricted-globals`, and
  `globalThis.process` too. Through `eslint/no-restricted-imports` it also refuses an import of `node:process`, `process`, `node:buffer` or
  `buffer`, since an imported name is out of the global ban's reach. So an app whose Worker source names or imports one now fails `lint`. Both
  bans are off for `config/`, `scripts/`, `tests/`, `playwright.config.ts`, `*.workerd.ts` and `*.browser.ts`, and a `*.test.ts` keeps only the
  `Bun` ban. To match, `testing/bun` now declares `"bun"`'s `file`, `write` and `spawnSync`, the `bun:test` modifiers and `.each`, and
  `expect`'s statics and asymmetric matchers, and `testing/node` declares `node:buffer`. **Migration:** in Worker source, use `Uint8Array` for
  `Buffer` and the env binding for `process.env`; import `Bun` as `import { file } from "bun"` in a spec; or move the code into build-time
  tooling, where `import process from "node:process"` and `import { Buffer } from "node:buffer"` pass. An app that kept `bun-types` for these
  calls can then remove it.
- **A rate-limit `503` answers `Service Unavailable` by default, not `Service unavailable`**, the spelling `auth/web`'s guards already use.
  **Migration:** a test or client that matched the default `503` body exactly reads `Service Unavailable`.
- **`AuthNav` is removed from `@y-core/forge/auth/web`; `authNav` returns `NavState` from `@y-core/forge/ui/chrome`**, whose slots are typed
  `JSXNode | NavSlotRender`. **Migration:** replace `AuthNav` with `import type { NavState } from "@y-core/forge/ui/chrome"`, and where you
  call the sign-out slot yourself, check `typeof slot === "function"` before calling it.
- **The error boundary's records go through the request logger when one exists, once each, as `Unhandled error`.** A request logger's
  `unhandled error` record is now `Unhandled error`, tagged `data.source: "app"`, and `onError override threw` reaches the chain's
  `logging.channels` too. `createApp({ logger })` takes neither record then, and keeps them only where no request logger is on the context,
  such as a throw before `requestLogger` runs. **Migration:** match `Unhandled error` where a log query or test matched `unhandled error`,
  and drop a `createApp({ logger })` built only to route these records into the app's channels.
- **`createChallengeStore` and `createNonceStore` refuse a `prefix` that holds `||` or ends in `|`**, throwing at the call, because a key under
  it could match another prefix's. **Migration:** choose a prefix without either. The new prefix sees no challenge or spent nonce stored under
  the old one, so a ceremony in flight at the deploy fails, and a single-use token spent just before it can be spent once more within its
  lifetime.
- **Every prebuilt node bundle is named `<stem>.node.mjs`.** A bundle beside its source as `<stem>.mjs` shadowed it under bun, which
  resolves an extensionless relative import inside `node_modules` to the `.mjs` first. The export map names the new files, so every subpath
  imports as before. Forge's own gate gains a `validate-bundle-shadows` row, which refuses a `.mjs`, `.js` or `.cjs`, or an `index` of one,
  that an extensionless relative import reaches. No preset emits it: a consumer that ships `.mjs` beside `.ts` adds `bundleShadowStep` to its
  own gate. **Migration:** a path that names a bundle file directly, such as
  `node_modules/@y-core/forge/src/tooling/lint/plugin.mjs` in an oxlint `jsPlugins` entry, adds `.node` before `.mjs`. An app extending
  `oxlint.base.json` needs no change.
- **`cloudflareWorkerSteps()` adds `validate-consumer-css-sources` whenever `assetConfig` is set, so an app rendering forge markup without its
  classes fails the gate.** The row fails when no `css[].input` reaches `@import "@y-core/forge/<ns>/sources.css"` for a forge namespace whose
  markup the app's non-test source imports: a value import whose subpath's source entry reaches, through the installed forge's own value
  imports, a module under `<ns>` that declares classes. So `@y-core/forge/logging` and `@y-core/forge/auth` require nothing,
  `logging/viewer` requires `logging/sources.css`, and `app` requires `app/sources.css` and `render/htmx/sources.css`, whose fragment markup
  its error page renders. An entry reaches the import directly or through the relative `@import`s it follows, so a print or email sheet
  without it passes beside a main sheet that has it. The source scanned is `src`, or the `consumerCssSources.sources` the preset is given.
  `consumerCssSourcesStep` and `checkConsumerCssSources` are exported from `@y-core/forge/tooling/gate`. **Migration:** add each `@import`
  the row names to the app's main stylesheet.
- **`cloudflareWorkerSteps()` adds `validate-service-worker` whenever `assetConfig` is set, so a stale built `sw.js` fails before `test`.**
  An asset build with a `js.serviceWorker` writes `sw.inputs.json` beside the generated assets module. It records the worker's entry, the
  SHA-256 of `sw.js` and of its build options, the SHA-256 of every file its bundle read, and of the files that steered resolution:
  `tsconfig.json` and what it extends, each supplying package's `package.json`, the app's own `package.json` or its absence and, with none
  at the root, the nearest one above it, and the nearest `package.json` of every input outside `node_modules`, a symlinked workspace
  package's included. Its paths are relative to the app root, so the row reads the same record from a subdirectory. The row, on `static`
  after `validate-asset-manifest`, rehashes those files without building. It fails on every tier when one changed or is gone, when `sw.js` is
  missing or was rewritten, or when the config builds another entry or with other options, naming the file and the rebuild. With no record,
  it passes `static` and fails above. `serviceWorkerStep`, `checkServiceWorker` and `ServiceWorkerCheckConfig` are exported from
  `@y-core/forge/tooling/gate`. **Migration:** run `build:assets` once after upgrading, since a worker built before has no record.
- **`context.url` is read-only once forge has the request.** Once an `app.use` or route middleware changes its `href` in place, the
  fragment included, or assigns it a new `URL`, forge runs no later middleware or handler: it throws an error naming the resolved and
  rewritten paths, and the error boundary answers `500`. So does a handler that does either and then returns a `405`. An in-place rewrite used to dispatch the original path's route, and a
  reassignment the new one, while the guards and `matchedRoutePattern` judged whichever URL they read. **Migration:** strip a prefix or
  mount a subpath in the Worker's `fetch` export, passing `app.fetch` a `Request` rebuilt on the rewritten URL.

- **A CSRF policy that leaves an auth route or the approval prompt uncovered throws at registration.** `MiddlewareContribution` and
  `MiddlewareGuardGroup` gain `csrfCovers`, sample URLs of the routes an owner mints tokens on: every group `createAuthGuards` returns lists
  one for each route its `routes` maps, so a group spread into another contribution keeps them, and `approval.contribution` lists the
  prompt's `path`. `applyMiddlewareChain` refuses a chain with no `csrf` policy, `paths` that miss one, or an `exclude` entry that matches
  one, naming the URL, the contribution or guard group listing it, and the `paths` or the entry. An `exclude` covering the mount used to
  register and answer `500` on the sign-out confirm page. **Migration:** pass a `csrf` policy whose `paths` cover the auth mount and whose
  `exclude` stays beside it.
### Added

- **`forge release` takes `tagOn: "pushed"`**, for a clone whose push flow may give the release commit a new sha: the run commits and cuts no tag,
  and once the commit is on the publishing branch the next run fetches, checks that the branch's tip carries the gated tree and the subject
  `chore: release <V>`, tags that tip and pushes only the tag, leaving the host `git push && git push --tags`. A mismatch refuses as
  `publishing-mismatch`, and a refused tag push deletes the local tag again as `tag-push-failed`. The gate record is now keyed on the base tree,
  so a release resumed after the push's squash does not rerun its gate, and a record from before reruns it once.
- **`attemptWindowMs` on the factor contract**, the longest a spent attempt budget goes on refusing. `createEmailOtpFactor` reports its
  `guessWindowMs`, and `createTotpAppFactor` and `createRecoveryCodeFactor` their `lockoutMs`; a passkey reports none. The field is
  optional, so a factor written outside forge keeps compiling and sends no `Retry-After`.
- **A rate-limit `429` carries `Retry-After`, the binding's `period` in seconds.** The `rate-limit` `429` `Refusal` gains `retryAfter`, read
  from the `rateLimits` table the chain publishes, and forge sets `Retry-After` on the default answer and on a hook's response unless the hook
  set its own. A `rateLimit` on a request no chain published `rateLimits` for knows no period, so its refusal carries no `retryAfter` and its
  `429` no `Retry-After`. No `RateLimit` or `RateLimit-Policy` header is sent.
- **`defineAction` and `definePage` take `rateLimit`, a limit keyed by identity or a route param.** It takes `RateLimitOptions` or an array
  of them and runs first in the submission pipeline's guard step: after the chain's CSRF verify and the route's own middleware, with
  `c.params` resolved, and ahead of Turnstile and the schema. Each limit spends in order, and a refusal answers through the hook with the
  `429` and `503`s a `rateLimit` middleware answers. `definePage` refuses `rateLimit` without a `schema`, as it refuses the other pipeline
  options. A `GET` page or a route without a `schema` keeps `rateLimit` in its controller `middleware`.

- **`originProtection({ missing: "allow" })`, also a guard group's `origin: { …, missing: "allow" }`**, admits a mutating request carrying
  no `Origin`, `Referer` or `Sec-Fetch-Site`, for an endpoint called by a server or a tool such as an MCP endpoint or a CSP report receiver.
  A disallowed `Origin` or `Referer`, a `cross-site` or `same-site` `Sec-Fetch-Site`, and a WebSocket upgrade without `Origin` are still
  refused. The default stays `"refuse"`.
- **`refuseAsFragment` and `refuseAsProblem` in `@y-core/forge/app`**, the two refusal hooks an app passes as `onRefuse`.
  `refuseAsProblem()` answers RFC 9457 `application/problem+json` (`type` `about:blank`, the status phrase as `title`, the `status`, no
  detail and never the reason). `refuseAsFragment({ target, swap?, render })` answers the panel `render(c, refusal)` returns, marked with
  `ANNOUNCE_FAILURE_ATTR` so the announcer speaks its message, keeping the refusal's status; under htmx it sets `HX-Retarget` and
  `HX-Reswap` (default `innerHTML`), and a plain request gets the same panel as an HTML body.
- **The chain's CSRF policy takes `unboundPaths`: path patterns whose tokens carry no subject, beside `paths` and `exclude`.** The token's
  target path decides, at mint and at verify, so a page can carry an unbound contact token beside a bound sign-out token, and a contact `POST`
  with no session passes. The patterns compile when the chain is built, so a malformed one throws at registration. `csrfMintStage` takes the
  same decision as an optional second argument, `isUnbound(target: URL)`.
- **`tagsOf`, `elementsOf` and `attrValuesOf` in `testing/markup` and `testing` read every match**, in document order, where `tagOf`,
  `elementOf` and `attrOf` read the first. A nested element of the same name is an entry of its own, and `attrValuesOf` skips a matched
  element that does not carry the attribute.
- **`fakeAssetsFetcher` serves bytes and content types, and records requests.** An entry is a string, a `Uint8Array` or
  `{ body, type }`. The content type comes from `type`, or else from the file extension, and every path asked for is listed on `requests`.
- **`forge db standby reset --empty` empties the standby database and stops**, applying no migration and no seed, so `forge db restore` can
  restore into it with `--target standby --into standby:<binding>`. It implies `--no-seed`, and passing both is accepted.
- **`originProtection` takes an `onRefuse(c, refusal)` hook and logs every refusal.** Each refusal records a `security.origin.refused`
  warning through the request logger with its reason (`cross-site`, `same-site`, `disallowed` or `missing`), then answers through the hook,
  falling to the chain's and then a bare `403` when it declines or none is given. A guard group's `origin` option takes the hook too.
- **`rateLimit` takes a `keySuffix` option that extends the client-IP key**, keying by `<ip>:<suffix>` through forge's own
  `CF-Connecting-IP` read, so an absent IP still answers `503`. It keys only under the chain's `trustCfHeaders: true` and excludes `key`;
  `rateLimit` throws at construction when given both.
- **`@y-core/forge/testing/markup` imports under node.** It carries `elementOf`, `innerOf`, `attrOf`, `attrsOf`, `tagOf`, `classesOf` and
  `variantClasses` as a prebuilt bundle, so a Playwright or workerd spec run by node can read one element out of a page without a local copy.
  `@y-core/forge/testing` still exports them.
- **`@y-core/forge/testing/zone` exports `zoneAllows(expression, path)`**, which answers whether a `buildAllowExpression` predicate admits a
  request path, bounded-wildcard clauses included, and throws on syntax it does not evaluate. An app tests its zone allow-list against forge's
  output without a parser of its own. It imports under node.
- **`createHealthChecks(list)` merges the health checks each feature slice exports.** Each slice exports its checks as a plain object, and
  the app root passes the list; the route maps `handler()`, which reports the checks in list order. A name two slices both use throws, and
  the result is frozen.
- **`createContributionSlots<Shape>(list)` gives an app typed, ordered slots**, such as home-page sections, that feature slices fill by
  exporting a plain object of item lists. Each slot holds its items in list order and is frozen; an unfilled slot reads as an empty list, and
  one item object listed twice throws.
- **`applyMiddlewareChain` takes `contributions`, a list of `MiddlewareContribution`**, each carrying `bindings`, a `session`, `globals` and
  `guards` that join the chain after the options' own, in array order. A second session, a binding name contributed twice, or a contribution
  carrying a `csrf` policy throws at registration; the policy comes from the options alone.
- **`matchedRoutePattern` is set before the first `app.use` middleware runs**, so a guard reads the pattern of the route a request matched
  before `next()`. It stays unset when no route matches the URL and method.
- **`routeKeySuffix` keys a rate limit per route rather than per URL.** Passed as `keySuffix`, it keys by `<ip>:<pattern>`, so
  `/admin/users/1` and `/admin/users/2` share the budget of `/admin/users/:id`; every request no route matches shares `<ip>:<unmatched>`.
- **`applyMiddlewareChain` takes `csrf`, the app's one `MiddlewareCsrfPolicy`.** It takes `CsrfPolicyOptions` plus `paths`, which
  defaults to `["*"]`, and `exclude`. The chain mints on
  the policy's paths right after the session, and verifies a mutation once, after every matching guard group's shape, origin check and
  rate limit and before any group's guards; a group with an origin check, a rate limit or guards carries the verify. Forge's router
  verifies anything still unchecked after every `app.use` registration. The `ring` and `subject` are resolved only when a token is minted
  or verified.
- **A guard group takes `shape`**, request-shape guards such as method and content-type checks, which run ahead of its `origin`.
- **`csrfMintStage(options)`** publishes the CSRF minter, field and header, and on a mutation arms the verification forge runs later.
- **`readPdfArtwork(json)`** checks a parsed mark artifact and returns it as `PdfArtwork`, or refuses it with the new `PdfRenderError` kind
  `"artwork"`, naming the malformed field but never its value. Use it in place of `JSON.parse(...) as PdfArtwork`.
- **`@y-core/forge/tooling/assets/types` carries the asset pipeline's config types without Node**, so a Worker app's tests compiled under
  `"types": []` can import `AssetsConfig` and the rest, which the `tooling/assets` barrel's Node-only modules break.
- **`TURNSTILE_TEST_KEYS` carries Cloudflare's Turnstile testing keys**, exported by `@y-core/forge/testing/form` and `@y-core/forge/testing`:
  the `site` keys `pass`, `block`, `invisible` and `interactive`, the `secret` keys `pass`, `fail` and `spent`, and the dummy `token`. A test
  imports them instead of copying the literals.
- **`captureLogs()` in `@y-core/forge/testing` collects log records in memory for a test to assert on.** It returns `{ logger, channel,
  records }`; records are redacted as a production logger's are, and a `child` of the logger writes to the same `records`. Pass `logger` to
  `createTestContext`, or to a constructor that takes one, such as `createD1Client`.
- **`quietChannel()` in `@y-core/forge/testing` returns a `LogChannel` that drops every record**, for a spec that drives the app through its
  composition root and asserts on no log. The app takes its channels as a parameter and the spec passes this one, or `captureLogs().channel`
  to assert; `src/testing/README.md` shows the wiring. Forge has no process-wide channel to swap.
- **`openBunD1()` in `@y-core/forge/testing/d1/bun` opens a migrated D1 on `bun:sqlite` for `bun test`**, with no workerd process. It takes
  `openTestD1`'s options and returns its `TestD1`: migrations apply in wrangler's numeric order, foreign keys are on, a `batch` is one
  transaction that rolls back whole and answers each statement's rows, `first(column)` refuses a missing column as D1 does, and `reset` drops
  every object the app made and migrates again. An app deletes its own `bun:sqlite` adapter.
- **`SecurityEventListView` in `@y-core/forge/auth/web`** renders an account's security events from `AuthSecurityEventStore.listByUser`,
  newest first. Each row names the event and the factor it concerned, dates it, and says "by an administrator" where one made the change;
  it never shows a session or administrator id. It is mounted on no route and does not page. Exported beside it:
  `AUTH_SECURITY_EVENT_LIST_ID` and `SecurityEventListViewProps`.
- **`cors` takes an origins resolver.** `origins` accepts `(env) => readonly string[] | Promise<readonly string[]>` beside a static list. It
  resolves once per `env` object, reuses the compiled matcher until the env changes, and retries after a rejection, so an allowlist read from
  validated config no longer needs a wrapper that rebuilds `cors` on every request. In resolver mode `Vary: Origin` is always sent. A resolved
  `"*"` with `credentials: true` throws at first resolution and answers that request with a `500`.
- **`memoizePerEnv` in `@y-core/forge/context`** wraps `(env) => T` so it runs once per `env` object, and retries after a rejection
  instead of caching it. It hands the computation the `env` alone, so no request can leak into a value every later request shares.
  `createKeyRingResolver` is built on it.
- **`signedObjectLink({ ring, onRefuse? })` in `@y-core/forge/storage/r2`** verifies a signed object URL and exposes the verified key
  through `signedObjectKey`. A bad link gets a bare `403` that does not reveal the reason; the reason is logged, and `onRefuse` can replace
  the answer. An app deletes its hand-written `verifySignedObjectUrl` wrapper.
- **`exclude` on `MiddlewareGuardGroup`, and a `{ middleware, exclude }` entry (`MiddlewareGlobal`) for `globals`** in
  `applyMiddlewareChain`'s options and in contributions, so a guard group or a global skips a subtree such as `/api/*` without testing the
  path inside the middleware. Each group's patterns compile into one matcher that its stages share per request, and a bad pattern throws
  before anything is registered.
- **`createWebhookSigningResolver((env) => options)` in `@y-core/forge/security`** builds a `createWebhookSigning` instance once per
  `env`, so an app-level signer can read its secrets from a Worker secret; a build that throws is retried by the next request. Beside it, `WebhookSecretSchema`
  validates a comma-joined list of `whsec_` secrets, each base64 of at least 32 bytes, and `parseWebhookSecrets` splits that list for
  `createWebhookSigning`'s `secrets`.
- **`NavState` and `resolveNavState(nav, c)` in `@y-core/forge/ui/chrome`.** `resolveNavState` runs every resolver a `createPrimaryNav`
  contribution supplied and merges the results, in registration order, into the `activeFilters` and `slots` a `Navbar` takes. Each filter
  token appears once, and a slot filled by two contributions throws instead of the later one silently winning.
- **`definePage` validates the query string.** A `query` schema is parsed from `c.url.searchParams` before the action and the loader, on every
  method, and the loader receives its output as a typed third argument, `(c, config, query)`; a two-argument loader still compiles. A refused
  query answers `400` naming the failing field, under the page's `cache` and `headers`, and neither the action, the loader nor the view runs.
  `onQueryError` receives the issues and replaces that refusal.
- **`isSafeMethod(method)` in `@y-core/forge/security`** reports whether a method is safe by RFC 9110 — GET, HEAD, OPTIONS or TRACE — in
  any letter case, the same answer as the predicate forge's own pipeline uses. CSRF verification is deliberately narrower: it exempts GET
  and HEAD only, so an OPTIONS or TRACE request an app routes to a handler is still verified.
- **`authRequestServices` in `@y-core/forge/auth/web` builds a request's whole `AuthRequestServices` from one D1 client**, once per request
  however often guards, loaders and actions ask. It hands one `FactorStore` to the registry, `enrolments` and every second factor.
  `secondFactors` declares `passkey` and `"totp-app"` with their `requirement`; any one brings recovery codes. `address` defaults to the
  account's email. `defer`, `notifier` and `confirmUrl` stay yours to supply.
  - **`.sessions(c)`, the guards' path, builds the session store alone**, under one `sessionOptions` lifetime, so a request through
    `resolveAuth`, `requireAuth` or the other guards builds no factor and no flow, and does not ask for the `notifier`, `defer` or `logger`.
    The factors and flows are built when the services are first asked for, once per request.
  - **`prefixes: { challenge, nonce }` names the KV prefixes of its challenge and nonce stores**, `auth:challenge` and `auth:nonce` by
    default. An app moving to it from hand-built stores restates their prefixes: under new ones its in-flight ceremonies are lost, and a
    single-use token spent just before the deploy can be spent once more within its lifetime. A prefix that is not a string, is empty, holds
    `||` or ends in `|` throws at the call.
  - **Its factors and flows log through the request logger**, under `data.source: "auth"`, or to the console without one.
    `logger: (c) => Logger` chooses another.
  - **`AuthPasskeyOffer.rpName` and `AuthTotpAppOffer.issuer` take a function of the request**, as `rpId` and `origin` do, so either can be
    read off `c.env`; a plain string still works, and `AuthTotpAppOffer` gains a `Bindings` parameter. An empty, whitespace-only or non-string
    `rpName` or `issuer`, or an `issuer` holding `:`, is refused, naming the field: a literal throws at the call, and a resolver's value rejects
    `await resolve(c)` and leaves the guards' session store standing. An authenticator splits the `otpauth://` label at the first colon, so
    such an issuer would disagree with its own `issuer=` parameter. `createTotpAppFactor` and `createPasskeyFactor` called directly do not
    check.
- **`attachPrecache(scope, plan)` in the new browser-tier `@y-core/forge/assets/client`** registers a service worker's precache handlers.
  Given `{ urls: PRECACHE_URLS, version: PRECACHE_VERSION, fallback }`, it precaches the shell (and `fallback`) on install under
  `forge-precache {registration.scope} {version}`, fetched with `credentials: "omit"` so no signed-in page outlives sign-out in the cache. On
  activate it drops older precaches of its own scope only, leaving another same-origin worker's and the app's own caches alone. It serves a
  precached URL from the cache, and answers a navigation the network cannot reach with `fallback`. `ServiceWorkerScope` declares only what it
  uses, `registration.scope` included, so the worker typechecks under the app's own `tsconfig`; the `js.serviceWorker` README snippet is now
  one `attachPrecache` call.
- **`fakeCacheStorage()` in `@y-core/forge/testing`** stands in for `caches` under `attachPrecache`. Its `addAll` takes URLs or `Request`s, fetches
  through the `fetch` it is given and stores nothing unless every response is ok.
- **`buildRequest` takes `mode` and `credentials`**, set only when given. Both are Bun-only: a browser's `Request` refuses
  `mode: "navigate"`, and Bun reports `"include"` whatever `credentials` it is given, so `buildRequest` pins the requested value.
- **`docFencesStep` in `@y-core/forge/warden/steps` compiles the `ts` fences of the markdown it lists**, as the `validate-doc-fences` row, so
  a README example written against a removed or reshaped API fails the gate at its line. A fence tagged `ts nocheck` is skipped, for a
  deliberately wrong example. `checkDocFences` is exported from `@y-core/forge/warden/checks`.
- **`forge cf gen env` emits `RATELIMITS`, `{ NAME: { limit, period } }`, from `wrangler.jsonc`'s `ratelimits`**, beside `EnvSchema`, so
  a rate limit's window is the one wrangler declares. A `simple.period` missing or other than 10 or 60 fails generation naming the
  binding, and so does an `env.<name>` that changes a binding's `period`, naming the environment too. An `env.<name>` may set a different
  `limit`; `RATELIMITS` carries the top-level one. `validate-env-schema` fails a committed module whose table no longer matches
  `wrangler.jsonc`.

### Changed

- **The error boundary records every unhandled error, and a `createApp` `onError` override only renders.** The boundary writes its
  `Unhandled error` record, carrying `serializeError(err)`, before it calls the override, where an override's `Response` used to skip the
  record. An app passing `onError: createErrorPage(...)` now gets one error record per unhandled error rather than none. A throwing
  override still adds its own `onError override threw` record, and a disconnected client's `499` is still unlogged. **Migration:** an
  override that logs the error itself drops that line, or every unhandled error is recorded twice.
- **A CSRF refusal is answered by the last-registered matching guard group that verifies and declares `onRefuse`, not by the group whose
  verify stage ran it.** The check still runs once, in the first matching group that verifies. A slice's group on a narrower path, such as
  one passing `refuseAsFragment`, now answers its CSRF refusal where a broader group registered first also covers the path; a group whose
  `exclude` matches, or one with no origin check, rate limit or `guards[]`, takes none. `auth/web`'s groups now answer their own CSRF
  refusals under an app's overlapping `/account/*` group, so a forged passkey-ceremony token gets problem+json, not plain `Forbidden`.
- **The chain publishes its `onRefuse` and `rateLimits` ahead of `before[]`, beside `trustCfHeaders`.** A rate limit in `before[]` now
  answers through the chain's hook, checks its binding name and sets `Retry-After`, as one anywhere else in the chain does.
- **A CSRF token verifies for 24 hours by default, not one, and the policy takes `maxAgeMs`.** `CSRF_MAX_AGE_MS_DEFAULT` (`86_400_000`,
  exported from `@y-core/forge/form`) is the default for the chain's `csrf` policy, `csrfMintStage` and `verifyCsrfToken`, past WCAG
  2.2.1's 20-hour exemption and equal to the auth session's idle bound. `CsrfPolicyOptions.maxAgeMs` sets it per app, and a value that is
  not a whole number of at least one millisecond throws at registration. An app lowering it below 20 hours owes the visitor a warning
  before expiry and a way to extend.
- **`auth/web` throws one message on a request no session middleware ran on**, from its guards, its actions and the approval prompt alike,
  where each threw its own. `AUTH_KV_MIN_TTL_SECONDS` now takes its value from session storage's floor rather than restating it.
- **`forge/exact-markup-assertion` traces markup read with an awaited `.text()`**, or a `.text()` a helper or a `.then` callback returns,
  or a markup helper passed by name to `.then`, `.map` or `.flatMap`, as it traces a `render*` call. It does so in forge's markup trees,
  `src/ui` and `src/auth/web`. `oxlint.base.json` sets the new `responseText: false` option, so in an app the rule reports a `render*`
  call's output in every spec but not a response body, which may be plain text: `expect(await res.text()).toContain("Too many requests")`
  on a `429` passes. An `.includes(` whose slot in a tuple or record `toEqual` / `toStrictEqual` expects `false` counts as an absence claim
  and stays allowed; one expecting `true` is reported.
- **`metaTags` renders no canonical link when `robots` is or includes `noindex`**, where it rendered one whenever `canonical` was set. A site
  canonical merged under a `noindex` page by `mergeMeta` no longer needs stripping in the layout.
- **`request.completed` logs `routePattern` on a request a guard refused**, such as a `429` or a `403`, where it logged `null`.
- **The zone allow-list's over-limit error counts the surface's dynamic routes** and advises splitting the surface across rules that each
  scope to one path prefix. A dynamic route costs about 110 to 160 characters, so one rule holds roughly 25 to 35 of them.
- **`elementOf` in `testing/markup` reads an element through nested children of the same name** to its matching closing tag, where it stopped
  at the first closing tag of that name and returned the outer element cut short.
- **`asyncDialogTrigger` emits `command="show-modal"` and `commandfor` in place of `data-dialog-open`**, so spread on a `<button
  type="button">` it opens the dialog as well as loading its content. Nothing in forge read `data-dialog-open`; an app's CSS or JS keyed on it
  must key on `commandfor` instead.
- **`forge db migrate compose` rewrites `config/db/tables.ts`** with what `forge db types` generates, unless `--dry-run`. It generates the
  row types before writing anything, so a schema whose row types cannot be generated writes no migration, snapshot or `tables.ts`. A `forge curate`
  copy whose `db` regenerates with compose no longer keeps the row types of a dropped feature's tables.
- **With `logging` configured, `definePage`, `defineAction`, the Turnstile screen and `rateLimit` log through the request logger.** Their
  records carry the request's bindings and `data.source`, and reach the app's channels, where each was a bare console line. Without a request
  logger they still write to the console. A test context built by `createTestContext` therefore keeps them quiet.
- **`@y-core/forge/storage/db` imports under node**, through a `node` export condition that loads a prebuilt bundle, while Workers and Bun keep
  loading the source. A node spec can import an app service built on `sql`, `createD1Client` and `createRowLoader` and run it against
  `openTestD1().binding`; a module a node spec imports still reaches forge only through the subpaths `forge.node` lists. Bun now loads
  `@y-core/forge/testing/d1` from source too. Every node bundle is request-free: handed a request, `defineD1Binding`'s monitor and `client`,
  `validateD1Binding`, `d1Sessions` and `resolveD1Client` throw an error named `RequestFreeBundleError` rather than run blind to the
  request's state. A spec that serves a request imports the source ([`TEST_RUNNERS.md`](docs/TEST_RUNNERS.md) §7f).
- `CorsOptions.origins` and `matchOrigin`'s `patterns` take `readonly string[]`. `CorsOptions` and `cors` take a `Bindings` type parameter
  for the resolver.
- `requireFormContentType` passes the safe methods (GET, HEAD, OPTIONS, TRACE) without checking the content type, where it answered
  `415`, so one guard group's `shape` can cover a page and its form POST ahead of the CSRF verify.

### Fixed

- **Forge's auth and approval form actions answer a body over `FORM_MAX_BYTES_DEFAULT` with `413`, whatever the CSRF policy's
  `maxBytes`.** They re-checked the shared parse against the default cap but answered the refusal as a `422` field error, so an app
  raising the policy's cap for one route had sign-in, sign-up, verify, resend, approval and every account form read the larger body
  and answer `422`. They now re-render the page at `413`. The policy still reads the body under its own cap first.
- **A CORS preflight behind a guard group answers `204`, not `403`.** The chain's CSRF policy armed every `OPTIONS`, so a group with an
  `origin`, a `rateLimit` or `guards` refused a preflight before `app.use("/api/*", cors(...))` could answer it. `csrfMintStage` no longer arms
  an `OPTIONS` carrying both `Origin` and `Access-Control-Request-Method`; every other `OPTIONS` still needs a token. `app.use` after
  `applyMiddlewareChain` is `cors`'s one placement.
- **`tagOf`, `tagsOf`, `attrValuesOf`, `attrOf` and `innerOf` in `@y-core/forge/testing/markup` match camelCase tag names.** Tag
  names were matched as lowercase only, so an inline SVG `linearGradient`, `clipPath` or `feGaussianBlur` was skipped and an absence
  assertion over one passed without checking it. Tag names now match as render/jsx accepts them; lowercase ones behave as before.
- **`forge db types` writes a `Tables` map the preset's lint accepts when the schema declares no tables.** It wrote
  `export interface Tables {}`, which `typescript/no-empty-object-type` rejects, so an app with `db` and no tables failed its own lint. It
  now writes `export interface Tables extends Record<never, never> {}`, the same empty type. **Migration:** run `forge db types` again.
- **`@y-core/forge/result`, `@y-core/forge/validation` and `@y-core/forge/ui/contracts` import under node**, through the same `node`
  export condition and prebuilt bundle as `storage/db`, so a node spec can import an app service that returns a `Result`, parses with a
  forge schema or reads a contract constant. Under node they
  failed to load, because node does not strip types under `node_modules`.
- **Forge's D1 and KV records reach the app's channels, and their warnings are written when no `logger` is given.**
  - **A `defineD1Binding` given no `logger` logs its schema monitor and client through the request logger**, with the request's bindings and
    `data.source: "storage/db"`, the client's at `warn` and above; `resolveD1Client` given no `client.logger` does the same, and without a
    request logger both write to the console. `d1.schema.health` went to a console logger fixed at definition, out of reach of the channels
    the composition root takes, so an app wired with `quietChannel()` still printed it.
  - **A binding's `logger` reaches its client too**, where it took only the schema monitor's records; `client.logger` still wins.
  - **A `createD1Client` or `createKVStore` given no `logger` writes `warn` and above to the console.** Each defaulted to a logger with no
    channels, so `d1.request.budget`, a slow `d1.query` and `kv.decode-error` were never written. The per-query `debug` record and `kv.miss`
    stay unwritten unless you pass a `logger`.
- **`applyMiddlewareChain` refuses a malformed `paths` before it registers anything.** A bad pattern in a guard group's or the CSRF policy's
  `paths` threw from inside `app.use`, after the earlier stages had registered, leaving a partial chain on the app.
- **`fakeAssetsFetcher` accepts a string or `URL`, and answers `HEAD` without a body.** It read `req.url`, so a string or `URL` threw, and
  `HEAD` returned the body. `AssetsFetcher.fetch` now takes `(input: RequestInfo | URL, init?: RequestInit)`, as the real binding does.
- **The app canon no longer describes a debug predicate `createApp` does not take.** `APP_ARCHITECTURE.md` §1a's example drops `isDebug`, and
  §1b's first step names config integration only, matching `AppOptions`. `ERROR_HANDLING.md` §3b permits an exception-derived message only in a
  development build, through the relaxation module §1c describes, rather than under a runtime flag.
- **`buildAllowExpression` no longer lets a `:param` match across `/`.** Cloudflare's wildcard `*` matches `/`, so `/admin/users/:id` allowed
  every path under `/admin/users/`. A route with no `*splat` is now paired with a refusal of any path holding more `/` than it, so each `:param`
  matches within one segment and a trailing slash the route does not write is refused. A `*splat` still matches across segments. An empty
  whole-segment param, as in `/admin/users/` or `/admin/users//edit`, is refused too, as is any path holding `//` against a dynamic route; a
  param that is part of a segment, as in `/files/.pdf` for `/files/:name.pdf`, still matches. A route the router cannot parse, such as
  `/x/:a-:b`, is refused with `ZonePatternError` as `"malformed"`. **Migration:** run the zone sync again, and add to `paths` any deeper route
  the old allow-list was letting through by accident.
- **A markdown viewport's dialect `theme` now wins over the viewport's own theme.** CodeMirror let the earlier of two equal-specificity
  rules win, so the viewport's base theme overrode a dialect rule such as a callout's `borderInlineStartColor`. The dialect theme now mounts at
  high precedence.
- **The `types:assets` gate row now passes `--root`.** `cloudflareWorkerSteps` ran `forge assets gen types` without the preset's `root`, so
  an app whose `root` is not the working directory had its asset config and `--out` resolved against the wrong directory. The row now passes
  `--root` with the same `root` the asset-manifest check reads.
- **`forge db restore`, `backup`, `reset` and `migrate --rehearse` on `--target standby` now open the app's own dump bucket.** They opened it
  through the standby's generated config, which binds no R2 bucket, so every one of them failed naming the missing `BACKUPS` binding. The
  database they read and write is still the standby's.
- **The gate's `importBoundary` row with `features: true` passes a root that has no `config/features.config.ts`**, checking it as an app
  with no features, where it failed. A manifest that exists but is malformed still fails the row.
- **`dev:forge` prints how to undo it**: `bun i` restores the pinned release. `BUILD_TOOLING.md` §2k no longer names a `forge dev sync`
  command, which does not exist, and the app canon's `dev:forge` row in `CONFIG_BASELINE.md` names the undo.
- **A PDF container takes JSX children.** `Stack`, `Row`, `Box`, `KeepTogether`, `Panel` and `Link` typed `children` as `PdfElement[]`, so
  `<Stack><Text>One</Text><Text>Two</Text></Stack>` failed to typecheck under the `render/pdf` JSX source, and a single child failed too. Their
  `children` is now `PdfContent`, lowered through `toPdfElements`, so a nested layout no longer needs `toPdfElements` by hand.
- **A render refuses a malformed letterhead mark instead of writing a corrupt PDF.** A mark with a zero width, a non-finite number, an ink
  outside 0–1 or an unknown op, or a `markWidth` that is not a positive number, wrote `Infinity` or `NaN` into the page. The render now
  refuses it with kind `"artwork"` before writing anything. `svgToMark` now throws on a `stroke-width` with a unit or one that is not a
  number, which it wrote as `null`, on a coordinate that is not a finite number, such as `1e999`, and on a `viewBox`, width or height that is
  not above 0.
- **`@y-core/forge/testing/d1/bun` typechecks in an app without `wrangler`**, as it already ran without it. Its types reached `wrangler`
  through `testing/d1` and `tooling/db`'s `getPlatformProxy` type, so even `import type { TestD1 }` failed with TS2307 where the optional
  peer was not installed. The specifiers are unchanged.
- **The `createErrorPage` example in the `@y-core/forge/app` README** resolves its stylesheet through `assets.path("css/main.css")`, where a
  hardcoded `/assets/css/main.css` broke under hashed asset names.
- **An app without `exactOptionalPropertyTypes` typechecks an import that reaches `@y-core/forge/config`**, directly or through
  `@y-core/forge/auth/web`. `EnvMapping`'s record arm failed there with TS2411 on `__env`, and forge ships raw TypeScript, so `skipLibCheck`
  could not hide it. A record carrying `__env` is still refused. An `undefined` entry in a mapping is now skipped as an absent key.
- **`renderError` and `renderValidationErrors` mark their banner with `ANNOUNCE_FAILURE_ATTR`, so `defineAction`'s failures are announced.**
  `defineAction`'s `422`, `413`, `400` and `500` fragments were swapped in and never spoken. `renderError`'s banner now holds its message
  in the marker, and `renderValidationErrors`' holds its lead, "Please correct the following fields.", so forge's client runtime speaks each
  once on the `failure` channel, as it does `refuseAsFragment`'s panel. The error page's banner is spoken on load. An app that announces
  these failures itself now announces them twice; remove its own call.
- **A `503` panel from `refuseAsFragment` and `defineAction`'s `500` fragment are swapped in and announced under `ui/client/htmx`.** The
  client never swapped a 5xx, so both were dropped and never spoken. Both now carry `FAILURE_FRAGMENT_HEADER` (`Forge-Failure-Fragment`,
  exported from `@y-core/forge/ui/contracts`), and the client swaps a 5xx that carries it: into `HX-Retarget` with `HX-Reswap` when sent,
  else into the request's own target. The panel is announced once on the `failure` channel. `refuseAsFragment` sets the header at every
  status. A 5xx without it still never swaps, even with an `HX-Reswap`, except where the element sets `hx-status:5xx`, which htmx used to
  ignore for a 5xx and now honours.

### Upgrading

Work through [`UPGRADING.md`](docs/UPGRADING.md) from 0.7.7: it orders the breaking changes above into the edits an app makes, with the
symptom of each, and lists which items each consuming app takes.

---

## [0.7.7] — 2026-11-22

### Breaking Changes

- **`warden sync` now owns `.claude/settings.json` and overwrites it**, from `warden/claude/settings.json`, and no longer seeds it under
  `--init`. The fleet policy holds a residual deny list and nothing else: `model`, `effortLevel`, `attribution`, `env`, the allow lists and
  `sandbox` are the user's to set. **Migration:** move any repository-specific setting, such as an extra MCP server, into the untracked
  `.claude/settings.local.json`, then run `bun x warden sync`.
- **`warden sync --check` fails on git hygiene drift**: a `.gitignore` that leaves `.claude/settings.local.json`, `.dev.vars`, `.env*`, `.forge/`,
  `tmp/`, `test-results/`, `playwright-report/`, `coverage/`, `.wrangler/` or `.DS_Store` unignored; one that ignores `.claude/settings.json` or
  `.codex/config.toml.example`; and a tracked `settings.local.json` still on disk — one already deleted is a removal awaiting the commit.
  **Migration:** fix `.gitignore`, and delete a tracked `settings.local.json` or remove it from the index, until `bun x warden sync --check`
  passes.
- **The fleet deny list no longer blocks read-only `git -C`** or the git writes that `.git` mounted read-only already refuses. It denies `git apply`,
  `clean`, `clone`, `init`, `push`, `--git-dir` and `--work-tree`, plainly and behind any leading global option such as `-C <dir>` or `-c k=v`,
  plus `gh`, `wrangler deploy` and `wrangler secret` in every spelling, `rm -rf` and reading `.dev.vars` and `.env*`.
- **`check()` and `sync()`, in `@y-core/forge/warden`, take a `SyncPlan` in place of a `SyncTree` list**, so one argument carries the
  synced trees, the synced files and the slug `{{repo}}` renders as. **Migration:** `check(repo, trees)` becomes
  `check(repo, syncPlan(CLAUDE_ROOT, kind, repo))`, and `sync(repo, trees)` becomes `sync(repo, syncPlan(CLAUDE_ROOT, kind, repo))`.
- **`checkTree()` and `seed()` take a trailing `slug`**, which `{{repo}}` renders as in every file they compare or write. **Migration:** pass
  the plan's `slug`, or `libraryPrefix(repo)`.
- **`SeedFile` is renamed `CorpusFile`**, since it now names a file a sync overwrites as well as one it seeds. **Migration:** rename the
  import; its fields are unchanged.
- **`identical()` is removed from `@y-core/forge/warden`**: a synced file is compared as rendered text, not bytes. **Migration:** compare a
  synced file with `checkFiles()`, or compare two buffers with `.equals()` directly.
- **`copyTree()` is replaced by `writeTree(to, files)`**, which writes a map of relative path to rendered text instead of copying a
  directory. **Migration:** `copyTree(from, to)` becomes `writeTree(to, layerTree([from], slug))`.
- **`cloudflareWorkerSteps()`'s `validate-config-files` row holds `tsconfig.json`, `.oxlintrc.json` and `.oxfmtrc.json` to forge's bases.**
  Each must extend its base — the formatter's copies it, since `bun fmt` ignores `extends` — and a local entry may only add to it: a local rule
  or compiler option naming a base key, a local `plugins`, `jsPlugins` or `categories`, an `exclude` key and a `.jsonc` spelling all fail.
  **Migration:** set `"extends": "./node_modules/@y-core/forge/src/tooling/config/tsconfig.app.json"` — a path, since Bun's runtime ignores a
  package `extends` — and
  `"extends": ["./node_modules/@y-core/forge/src/tooling/config/oxlint.base.json"]`, keep `paths`, `include` and `ignorePatterns` (with
  `.forge/**` and `.types/**`) locally, delete every entry the base now holds, and rename any `.jsonc` to `.json`.
- **The oxlint base turns on `forge/sql-in-loop`, `forge/sql-tag-called-directly`, `typescript/consistent-type-imports`,
  `import/consistent-type-specifier-style` and `import/no-cycle` fleet-wide**, applies the spec override to `*.workerd.ts`, and bans launching a
  local browser under `tests/**`. **Migration:** run `bun run fix` for the type-import rules, and break any import cycle `import/no-cycle` names.
- **`CompatibilityCheckConfig.workerConfig` is replaced by `workerConfigs`**, a list judged in one `validate-compatibility` row, so a second Worker
  config cannot drift off the flags unseen. `cloudflareWorkerSteps()` judges `workerConfig` plus `compatibility.extraWorkerConfigs`.
  **Migration:** a direct `compatibilityStep({ workerConfig: "x.jsonc" })` becomes `compatibilityStep({ workerConfigs: ["x.jsonc"] })`; an app
  with a local Worker beside the deployed one passes `compatibility: { extraWorkerConfigs: ["path/to/wrangler.jsonc"] }`.
- **`validate-comment-budget` and `validate-docs` fail a ledger task id** — `bug-`, `feat-`, `chore-`, `spike-` or `decision-` followed by
  `YYMMDD-NN` — in a comment, a tooling directive included, or in a governing document, `CLAUDE.md` or a README. An id in a string literal passes.
  **Migration:** rewrite each reported comment or line to state the reason itself; where a document shows the id format, spell it
  `feat-YYMMDD-NN`.

### Added

- **`warden sync` writes `.codex/config.toml.example`**, carrying the ledger URL scoped to the repository.
- **`@y-core/forge/tooling/oxlint.base.json`, `oxfmt.base.json` and `tsconfig.app.json`**, the fleet's tool-config bases.
- **`appContrast()`, in `@y-core/forge/tooling/gate`**, builds the `contrast` option from forge's token layer, pairs and floors plus an
  application's own token files, pairs and accepted rows, stated as the exported `AppContrastOptions`.
- **`warden sync` merges a kind's `X.overlay.md` into the shared `X.md`**, filling each `{{slot:name}}` line, through the new `layerTree()`
  and `mergeOverlay()`; the agent definitions are now one shared body each plus a short overlay per kind.
- **`syncPlan()`, `syncFiles()`, `render()` and the `SyncPlan` type, in `@y-core/forge/warden`**, which build what a sync writes into a
  repository and render a corpus file for its slug, and **`checkFiles()`, `checkGit()` and `MUST_IGNORE`**, which back the synced-file and
  git hygiene findings of `warden sync --check`.
- **`checkConfigBaseline()`, `OXLINT_BASE` and `TSCONFIG_BASE`, in `@y-core/forge/tooling/gate`**: the check the `validate-config-files`
  row runs against forge's bases, and the two `extends` paths it requires.
- **`wardenAppSteps()`, in `@y-core/forge/warden/steps`, defaults `citableDirs`** to the installed canon's `shared` and kind trees, through
  `canonCitableDirs()`, new in the same subpath.
- **`@y-core/forge/tooling/playwright`**: `playwrightServers()`, `chromiumProject()`, `crossEngineProjects()`, `workerdProject()` and
  `runsOnlyWorkerd()`, the pieces every app's `playwright.config.ts` shares, published as a prebuilt `.mjs`. `@playwright/test` becomes an
  optional peer.
- **`@y-core/forge/testing/bun`**, a types-only subpath declaring `bun:test` and `bun:sqlite`, and **`@y-core/forge/testing/node` widened** to
  the node calls the fleet's tests make (`node:child_process`, `node:crypto`, `node:http`, `node:net`, more of `node:fs`, `node:os`, `node:path`
  and `node:url`, and named `node:process` exports). Both declare modules only, `node:domain`, `Hash.digest(): Uint8Array` and
  `Statement.columnNames` among them. An app replaces its own `.types/` copies with one `.types/forge.d.ts` referencing the two.

- **`forge release` hands the commit and the tag to the host when `.git` is read-only.** It finds out before the gate, says so in its summary
  as `commit: on the host (.git is read-only)`, `--dry` included, and stops before the commit to print the host's commands with HEAD, the
  version and the blob ids filled in. Each set opens by checking that HEAD and the release files are still what the run saw, and every command
  is safe to repeat.
- **`forge release` re-cuts an untagged release.** A release stays open until its tag exists: a rerun folds new `[Unreleased]` entries and
  entries added to the `[V]` body into the one `[V]` section, writes only the release files that changed, runs the gate over them, and commits
  only what differs from HEAD, tagging HEAD with no commit when nothing does. Work committed between runs, with or without the release files,
  is carried. `[V]` keeps its date unless its content changed.
- **A green release gate is recorded in `.forge/release/<tag>.json`**, so a rerun over the same base commit and the same release files does not
  run the gate again.

### Fixed

- **`forge db` no longer prints workerd's "no such Durable Object class is exported" warning** in an app that binds a Durable Object of its
  own Worker. A local database is now opened through a config holding only the app's D1 and R2 entries, written under `.forge/` and removed
  on close, so the platform proxy no longer boots the app's Durable Objects, queues, services or workflows to read a database. The same
  local state is read as before.

- **`forge release` no longer writes a release twice.** A rerun after a failed commit, or after a commit that was never tagged, refused as
  dirty, and forcing it past with `--allow-dirty` or `--allow-empty-changelog` promoted `[Unreleased]` as a second `[V]` section and committed
  again. It now works out from the repository where V stands and runs only the steps that remain. The failed-commit recovery no longer advises
  `git checkout --`, which needs a writable `.git`.
- **`promoteUnreleased()`, in `@y-core/forge/tooling/gate`, refuses a changelog that already holds the `[V]` heading**, instead of promoting
  a duplicate section under it.
- **`forge release` refuses an edit to what already shipped** as the new `release-partial` `ReleaseErrorKind`: a `package.json` changed beyond
  its version, or a released section other than `[V]`. The refusal's recovery, `git show HEAD:./<file>`, works with `.git` read-only.
- **`forge release` refuses to cut a version over an untagged one** already written or committed, as `version-mismatch`, and names the version
  to finish first.

---

## [0.7.6] — 2026-11-20

### Breaking Changes

- **A signed-in identity is an `auth_sessions` row, not a set of session keys.** Signing in creates a row keyed by the SHA-256 of a random
  token, and the session carries only that token beside its visitor state; an administrator approval stays in the session for every
  visitor. **Every existing session is signed out on upgrade**, and no backfill exists or is needed: an existing session carries no token.
- **Schema: run `forge db migrate compose` after upgrading, and apply the migration before the new Worker deploys.** No schema change
  below has a fill step. `src/auth/schema.sql`'s digest moved, so `db:schema:digests` reports it until you compose.
- **Schema: `auth_sessions` is a new table.** Its columns are `token_hash BLOB PRIMARY KEY`, 32 bytes; `user_id`, referencing `auth_users`
  `ON DELETE CASCADE`; `signed_in_at` and `expires_at`, both `INTEGER NOT NULL`, with `expires_at` later than `signed_in_at`; `step_up_at`
  and `step_up_kind`, both nullable; `id BLOB NOT NULL`, 16 bytes; `last_seen_at INTEGER NOT NULL`; and `device`, nullable and at most 64
  characters. Its indexes are the unique `auth_sessions_id`, `auth_sessions_user_id` and `auth_sessions_expires_at`. **Apply the migration
  that adds it before the new Worker deploys**: without the table, every sign-in answers 503.
- **Schema: `auth_users` drops `sessions_invalid_before`, adds the nullable `email_change_requested_at`, and changes its indexes.** The
  partial index `auth_users_active_admin`, on `auth_users (id) WHERE is_admin = 1 AND deactivated_at IS NULL`, replaces
  `auth_users_is_admin`, and the partial index `auth_users_unverified_created_at` is added. Dropping the column is destructive, so compose
  writes it only under `--allow-destructive <digest>`. The drop is safe once the new Worker is live. Until then the old Worker still writes
  the column: removing a passkey or the authenticator app and an administrator's factor reset answer 503, and a completed address change
  moves the account but answers unavailable without signing anyone out. Composing the drop and the additions into one migration and
  applying it just before the deploy also works, and accepts that short window.
- **Schema: `auth_otp_state` adds `window_started_at` and `binding`, both nullable**, with a CHECK holding `binding` to 32 bytes. A code
  issued before the upgrade carries no binding and never verifies, so its user asks for another.
- **Schema: `auth_security_events` is a new table, with the indexes `auth_security_events_user_id` and `auth_security_events_at`.**
  **Apply the migration that adds it before the new Worker deploys**: without the table, every sign-in, step-up and factor or account
  change answers 503.
- **`AuthGuardOptions.users` is now `sessions`**, a resolver for `Pick<AuthSessionStore, "resolve">`. That covers `requireAuth`,
  `resolveAuth` and the `auth` options of `createAuthGuards`.
- **`AuthRequestServices` requires `sessions: AuthSessionStore`.** Return `createAuthSessionStore(db)` from `resolveServices`.
- **`establishAuthSession`, `markAuthStepUp`, `clearAuthSession` and `resolveAuthIdentity` take the session store and answer an
  `AuthStoreResult`.** They are `establishAuthSession(session, sessions: Pick<AuthSessionStore, "create">, userId, at, now,
  { kind, steppedUp?, device? })`, answering `void`; `markAuthStepUp(session, sessions: Pick<AuthSessionStore, "rotate">, at, now, kind)`,
  answering `boolean`; `clearAuthSession(session, sessions: Pick<AuthSessionStore, "remove">)`, answering `void`; and
  `resolveAuthIdentity(session, sessions: Pick<AuthSessionStore, "resolve">, at)`, answering `AuthIdentity | null`. `kind` is the factor
  the sign-in or step-up verified with. No kind ranks above another: the kind is recorded, and nothing compares it. A step-up moves the
  row onto a new token, so a token read before it no longer resolves.
- **`AuthIdentity` requires `sessionId` and `stepUpKind`.**
- **A session stops resolving once it goes unused for `AUTH_SESSION_IDLE_MS` (24 h)**, as well as once `AUTH_SESSION_MAX_MS` has run from
  sign-in. Pass `createAuthSessionStore` `{ idleTimeoutMs: null }` for no idle bound. Build the guard's store and `resolveServices`' store
  from one helper so both hold the same bounds.
- **Removed:** `renewAuthSession` (use `revokeOtherAuthSessions`), `UserStore.revokeSessions`, `AuthUser.sessionsInvalidBefore`,
  `FakeAuthUser.sessionsInvalidBefore`, `AUTH_SESSION_KEY`, `AUTH_SIGNED_IN_SESSION_KEY`, `AUTH_STEP_UP_SESSION_KEY` and
  `AUTH_SURVIVED_SESSION_KEY`.
- **A custom `UserStore` or `AdminUserStore` must delete the user's sessions where the shipped one does.** `UserStore.changeEmail` deletes
  them in its batch, and so do `AdminUserStore.setDeactivated` when it deactivates, `remove` and `resetFactors`.
- **`storage: "cookie"` is now the recommended session storage alongside auth.** KV is still supported.
- **`defineFeatures` takes `{ features, regenerate? }`, not the feature record itself.** Migrate by wrapping the record:
  `defineFeatures({ features: { … } })`. The new manifest-level `regenerate` runs once after any `forge curate` copy that dropped a
  feature, after the kept features' own, so a file no feature owns — such as the env schema `forge cf gen env` writes — is rebuilt in a
  copy that keeps no feature. `ImportBoundaryCheckConfig.features` takes the manifest's `features`.

- **`OtpStateStore` binds a code to the browser that asked for it, and spends one guess budget per account.** It is
  `issue(userId, state, cooldownMs, binding)`, `countAttempt(userId, maxAttempts, at, windowMs, binding)` and `read(userId, at, binding)`,
  where `binding` is the SHA-256 of the caller's binding. `issue` no longer resets `attempts`, so the budget survives a reissue and reopens
  once `windowMs` has run from the first guess. `discard` retires the named code rather than deleting its row. A custom store moves the
  binding on a reissue and matches it on a count and a read.
- **`AdminUserStore.claimFirstAdmin` and `AdminUserService.claimFirst` take an optional `AuthSessionRotation`**, run in the claim's own
  batch. The shipped admin-claim action always passes one, so the claimant's pre-claim token never ends up elevated.
- **`UserStore` requires `claimEmailChange(id, at, cooldownMs)`.** `AuthEmailChangeFlow.request` claims it before sending, and refuses a
  request inside the cooldown with the new reason `"too-soon"`.
- **`requireFreshStepUp` demands a fresh step-up of every user, including one holding no second factor**, who re-proves with an emailed
  code. A sign-in owing no second factor counts as that proof, through `establishAuthSession`'s `steppedUp`. The verify page no longer
  sends such a user on; `AuthVerifyDemand.owed` loses `"none"`. Arriving there mails nothing: the page offers "Send a code"
  (`VerifyViewProps.codeSent: false`), and the resend action issues the code.
- **`stepUpMaxAgeMs` defaults to `AUTH_STEP_UP_MAX_MS` (24 h) on `requireAuth`, `resolveAuth`, `requireEnrolment` and
  `requirePendingEnrolment`.** Pass `null` for a step-up that lasts the session, which omitting it used to mean. A window above
  `AUTH_SESSION_MAX_MS` now throws, and so does a `freshStepUpMaxAgeMs` above it.
- **An emailed code is bound to the browser that asked for it.** The factor contract takes a trailing `caller: AuthFactorCaller`:
  `createChallenge(userId, at, caller)`, `verifyChallenge(userId, presented, at, caller)` and
  `completeEnrolment(userId, presented, at, caller)`. `AuthSigninFlow.request`, `complete`, `requestStepUp` and `stepUp`, and
  `AuthSignupFlow.request`, take `caller` as their last argument. `createEmailOtpFactor` issues and verifies nothing for a `null`
  binding, and refuses another browser's guess without spending the account's guess budget; a new browser gets no budget of its own.
- **Security-relevant writes record an event in their own batch.** A sign-in, a step-up, a factor added or removed, a recovery-code set
  issued or a code spent, an address change, an administrator grant or revocation, a factor reset, and an account deactivated or
  reactivated each insert one `auth_security_events` row beside the change, and a refused or failed write records none. A custom store
  writes the same row in the same batch. The row holds the type, factor kind, public session id, acting administrator and time, and
  never an address, a client detail, a code or a token.
- **Store writes take where they came from, as `origin: AuthWriteOrigin`:** `FactorStore.confirm(id, userId, at, origin)`,
  `CredentialStore.create(input, at, origin)`, `RecoveryCodeStore.commit(userId, factorId, at, origin)` and
  `RecoveryCodeStore.consume(userId, factorId, hash, at, origin)`. `PasskeyRegistrationInput` requires `origin`.
- **`FactorStore.confirm` confirms only an unconfirmed row and answers `false` for one already confirmed**, so the authenticator-app
  enrolment refuses a second confirmation. Confirming a `passkey` row records no event: the credential the ceremony registers does.
- **`RecoveryCodeStore.commit` answers `boolean`:** `false` when no staged set was there to swap in, which the recovery-code factor
  refuses as `"unrecognised"`.
- **Administrative writes take the acting administrator's id:** `AdminUserStore.setAdmin(id, isAdmin, at, adminId)`,
  `setDeactivated(id, deactivated, at, adminId)` and `resetFactors(id, at, adminId)`, and `AdminUserService.elevate`, `demote`,
  `deactivate`, `reactivate` and `resetFactors` take `adminId` last.
- **`AdminUserStore.setAdmin` and `setDeactivated` match only an account not already in the asked-for state, and answer the new
  `AdminUserOutcome` member `"unchanged"` for one that is.** A repeated deactivation no longer moves `deactivated_at`, and such a write
  records no event. The admin update action answers `"unchanged"` as it answers `"changed"`, and sends no notice for it.
- **`AuthMessage` is a union discriminated by `kind`:** `"otp"` carries `code`, `"email-change"` carries `url`, and the new
  `"security-event"` carries `notice: AuthSecurityNotice` and no expiry. An `AuthNotifier` switches on `kind` before reading a field.
- **`AuthRequestServices` requires `notices: AuthSecurityNotices`.** Return `createSecurityNotices({ notifier, defer })` from
  `resolveServices`. The account actions tell the account's address after a factor, recovery-code, role, factor-reset or account-status
  change, and nothing after a sign-in or a step-up. A completed address change tells the old address.
- **`AuthDeferral` takes `Promise<unknown>`.**
- **Adding a factor, issuing recovery codes and spending one sign every other session out, in the batch of the change.**
  `FactorStore.confirm` for any kind but `passkey`, `CredentialStore.create`, `RecoveryCodeStore.commit` and `consume`, and
  `FactorStore.remove` of a confirmed factor delete every session the user holds except `origin.keep`'s, only where the change's event
  lands, so a refused write signs nobody out. A custom store does the same. Removing the authenticator app no longer revokes in a
  separate call.
- **`accountRoutes` gains `sessions` (`GET /sessions`), `sessionRevoke` (`POST /sessions/revoke`) and `sessionsRevokeOthers`
  (`POST /sessions/revoke-others`).** `registerAccount` mounts them behind the account group's guards, `require-fresh-step-up`
  included. An app mapping `accountRoutes` itself supplies the three handlers: `loadAccountSessions` and `createSessionActions`.
- **`FactorStore.findEnrolled` is replaced by `listConfirmedKinds(userId, kinds)`**, which answers the kinds among `kinds` the user holds
  a confirmed row of, never the row or its sealed secret. A custom `FactorStore` implements it; the factor registry is its caller.
- **`PasskeyListViewProps.backupPrompt` is required.** An app rendering `PasskeyListView` from props of its own passes it; `true` shows the
  prompt to add a backup passkey.
- **`definePage` answers `405` to `OPTIONS` and `TRACE`, running neither `action` nor `loader`.** Both used to reach `action` as a mutation.
  The answer is the app's hardened method-mismatch `405`, and its `Allow` names the methods the page's route serves (`ROUTING_AND_MIDDLEWARE.md`
  §2a).
- **`isActiveContentType` counts a value that does not parse as one RFC 9110 media type as active**, parameters included: a comma list, an empty
  value or a stray quote. `requireFormContentType` answers `415` to such a value where it used to check only the part before the first `;`.
- **The SVG sanitizer can change an existing icon set's output.** Every kept attribute is rewritten double-quoted with `&`, `<`, `>` and `"`
  escaped, and text references are written back decoded and escaped, so sprite and cursor bytes change. An attribute holding an unknown,
  miscased or `;`-less named reference is dropped, so `aria-label="Tom&Jerry"` is lost; write `Tom &amp; Jerry`. So is one that decodes to a
  character XML forbids. `title` and `desc` lose their child elements and keep their text, and an element carrying the same attribute name
  twice, in any case, is dropped with everything inside it.
- **A cursor's `data-cursor-hotspot` must be two non-negative integers.** A hotspot such as `"6"` used to bake as `6 0`; `buildCursors` now
  fails the build on it, and on anything else that is not `"<x> <y>"`, naming the cursor and its file, so a hotspot can no longer write into
  the generated CSS.
- **The account pages and redirects read every factor's state from `AuthRequestServices.enrolments`, so a custom factor service's
  `listEnrolments` is no longer consulted there.** A service whose rows are not in that `FactorStore` shows there as not enrolled: build one
  `FactorStore` and hand it to `createFactorRegistry`, to `enrolments` and to the factors. A row of a kind the deployment no longer offers is
  ignored.
- **`purgeAuthEphemera(db, at, options?)` answers an `AuthEphemeraPurgeReport` where it answered `void`, and deletes more than expired
  challenges and nonces.** It also deletes expired sessions, lapsed security events, and accounts still unverified `unverifiedUserTtlMs`
  after creation, `AUTH_UNVERIFIED_USER_TTL_MS` by default. It deletes in bounded steps, table by table with no transaction spanning them,
  in the order challenges, nonces, sessions, security events, then accounts, and caps the steps each table takes, so a large backlog clears
  over several runs; schedule the purge more often until the report's `complete` reads `true`. A failure's `operation` names the report
  key, as `ephemera.purge.<key>` — `ephemera.purge.signIns` for sessions — where it was `ephemera.purge`.
- **A constraint that refuses a purge step blocks only its table.** A foreign-key, `NOT NULL` or `CHECK` refusal, which only an app key's
  `ON DELETE` action can raise, names the table in the report's `blocked`; its remaining steps are skipped and the other tables still purge,
  where one refusal used to roll back every table's purge on every run. A trigger that fails the delete with one of those errors blocks the
  table the same way. A `UNIQUE` refusal, an outage or anything else stops the run.
- **The migration lint refuses an app's foreign key to an `auth_` table that would block forge's deletes**, as `auth-key-blocks-delete`: one
  that is neither `ON DELETE CASCADE` nor `ON DELETE SET NULL` on columns that can hold `NULL`. A column cannot when it is `NOT NULL`, in a
  primary key, or named in a table `CHECK (col IS NOT NULL)`. A pending migration that passed before can be refused now, and compose refuses to
  write such a key from your `schema.sql`, naming it as yours to change. A key already applied, or a column a trigger keeps from `NULL`, is
  not checked; it shows up as the purge's `blocked` and `AdminUserStore.remove`'s `referenced`. `LintRule` gains
  `"auth-key-blocks-delete"`.

- **The emailed code is the only way in, and each second factor is mandatory or optional on its own.** `AuthFactorsOptions` is
  `{ primary, second? }`: `primary` takes an `AuthIdentifyingFactorService`, now an `ImplicitFactorService` of an identifying kind, and
  `second` an `AuthSecondFactorOffering`, `{ offered, recovery }`. `offered` is a non-empty list of `AuthSecondFactorOffer`,
  `{ service, requirement }`, in the order every page lists them and owed kinds are enrolled in, and `recovery` is the recovery-code factor.
  Migrate
  `{ offered: [{ service: emailOtp, role: "primary" }, { service: totpApp, role: "second", requirement: "mandatory" }, { service: recoveryCodes, role: "second", requirement: "optional" }] }`
  to `{ primary: emailOtp, second: { offered: [{ service: totpApp, requirement: "mandatory" }], recovery: recoveryCodes } }`.
- **`AuthSecondFactorRequirement` replaces `AuthFactorRequirement`, and is `"mandatory" | "optional"` alone.** `{ mandatoryForRoles }` is
  gone with no replacement: a factor is mandatory for everyone or optional. **Removed:** `AuthFactorOffer`, `AuthFactorRequirement`, the
  offer's `role` field, implicit second factors, `AUTH_ADMIN_ROLE`, `AuthFactorContext` and `authFactorContext`. **Added:**
  `AUTH_SECOND_FACTORS`, `AuthSecondFactorKind`, `AuthSecondFactorService`, `AuthSecondFactorOffer` and `AuthSecondFactorOffering` in
  `@y-core/forge/auth`.
- **`AuthFactorRegistry.resolve(userId)` takes no context, and `seconds` holds `AuthSecondFactorService`s rather than offers.** The registry
  gains `recovery`, and `mandatory`, the mandatory kinds in offer order. An `enrolment-required` resolution names the mandatory kinds the
  user does not hold, and its `stepUpKinds` the offered second factors they do hold, with `recovery-code` where they hold codes.
- **`FactorStore.remove(id, userId, at, origin, floor)` and `CredentialStore.removeForUser(id, userId, at, origin, floor)` answer
  `AuthFactorRemoval` — `"changed"`, `"not-found"` or `"second-factor-required"` — where they took `(id, userId)` and answered
  `boolean`.** `origin` is an `AuthWriteOrigin`, and `floor: AuthSecondFactorFloor` is the mandatory kinds, `registry.mandatory`, and empty
  where none is. A custom store refuses a removal that would take the user's last confirmed row of a `floor` kind, deciding it in the batch
  that deletes and writing no event and no session revocation for a refusal. `removeForUser` deletes every session the user holds except
  `origin.keep`'s in its batch, and every session where `origin.keep` is `null`. `AuthSecondFactorFloor` and `AuthFactorRemoval` are
  exported from `@y-core/forge/auth`.
- **Removing the last factor of a mandatory kind answers 409.** `passkeyRemove` and `totpRemove` re-render the page with the reason and send
  no notice. `PasskeyListViewProps.fallbackFactors` is replaced by `mandatory: boolean`, which `TotpEnrolViewProps` also requires and which
  disables the remove control; both props types gain `error?`. The passkey page's lockout warning is gone.
- **`AuthEnrolmentGuardOptions.enrolmentPaths` is an `AuthEnrolmentPaths`, `{ kinds }`**, where it was a record by kind, and
  `authEnrolmentPaths(paths.auth)` builds it. An enrolment owed in several kinds goes to the first one's page in offer order, and to the next
  once it is confirmed.
- **`VerifyChoice` is renamed `AuthFactorChoice`.**
- **`SignupViewProps.enrols` is replaced by `addsSecondFactor: boolean`**, set where any offered second factor is mandatory.
- **A failed D1 read answers 503 everywhere in auth.** `requireAuth` and `resolveAuth` answer 503 on a session-store failure, keeping the
  session token, where they treated the visitor as signed out. The redirect after a sign-in, step-up or enrolment answers 503 where it could not read where the user stands, and so do the
  passkey and authenticator-app pages when the user's enrolments cannot be read. A sign-up or sign-in whose deferred account lookup
  returns a store failure logs it as `auth.signup.issue.failed` or `auth.signin.issue.failed`, where only a throw was logged.
- **`purgeStaleTotpSecrets` takes `factors: { offered, mandatory }` in place of `requirement`, and answers `TotpSecretPurgeReport`,
  `{ purged, kept }`, where it answered a count.** `factors` is plain values, so a scheduled handler builds it without factor services. It
  throws unless `totp-app` is offered and mandatory, and on a kind listed twice or one that is not a second factor.
  It keeps the stale row of a user holding no other confirmed second factor and no unused recovery code.
  `TotpSecretPurgeReport` is exported from `@y-core/forge/auth`.
- **The auth pages' wording changes.** "Sign-in methods" is "Factors", and the authenticator app and the passkey are described as second
  factors rather than ways to sign in. The reset note and confirmation read "Remove every second factor and recovery code…", the
  recovery-code note reads "Each code works once, in place of a second factor you can't reach.", and a passkey step-up says "Passkey
  accepted." A test or a translation matching the old strings needs updating.
- **`TotpAppFactorOptions.challenges: ChallengeStore` is required.** It holds a replacement secret until a code from it confirms the swap;
  pass `createChallengeStore(db)`.
- **`FactorStore.recordVerification` takes `(id, userId, counter, at, frame, resealed?)`.** `frame` is the sealed secret the code was
  checked against, and the write must also require `secret = frame`, so a code checked against a secret a replacement has since swapped
  out matches no row. `resealed` replaces the optional `secret` argument.
- **A custom `FactorStore` must implement `replaceSecret(id, userId, secret, counter, at, origin)`.** In one batch it updates a confirmed
  `totp-app` row of that user in place, records `factor-replaced` and deletes the user's sessions but `origin.keep`, each only where the
  update landed, and answers `false` where no row matched. It and `recordVerification` are the only writers of `last_verified_at`.
- **`AuthSecurityEventType` and `AuthNotifiedEventType` gain `"factor-replaced"`.** A notifier rendering every notice type must render
  `{ type: "factor-replaced", factorKind: "totp-app", at }`.
- **`TotpEnrolState` gains `"replacing"`.** A custom authenticator-app view that switches on `state.status` exhaustively must handle it;
  it carries the same `secret` and `uri` as `"enrolling"`.

### Added

- **Replacing an authenticator app in place.** `createTotpAppFactor` returns the new `TotpReplaceableFactorService`, with
  `beginReplacement` and `completeReplacement`. `accountRoutes` gains `totpReplace` (`GET /totp/replace`) and `totpReplaceConfirm`
  (`POST /totp/replace`); `registerAccount` mounts both, and an app mapping `accountRoutes` itself supplies `loadTotpReplace` and
  `createTotpManageActions`' `totpReplaceConfirm`. The page renders under the view name `accountTotpReplace`, `TotpEnrolState` gains
  `"replacing"`, and `TotpEnrolViewProps` gains `replacePath`. The page and the `POST` demand a fresh step-up; the old secret keeps
  working until a code from the new one commits the swap, which signs every other session out. Replacing is not a removal, so it is open
  where the app is mandatory and cannot be removed.

- **A session list in `@y-core/forge/auth/web`.** `loadAccountSessions` renders `SessionListView` under the new view name
  `accountSessions`: each live session's device, sign-in and last activity, the factor it stepped up with, a mark on the current one, and
  a sign-out on every other row. `createSessionActions` answers the row's sign-out and "Sign out everywhere else". A row's form names its
  session in a field, so one CSRF token serves every row. Exported beside them: `AUTH_SESSION_LIST_ID`, `authSessionRevokeSchema` and
  `SessionListViewProps`.
- **`createSecurityEventStore` and `AuthSecurityEventStore` in `@y-core/forge/auth`**, which list an account's security events newest
  first, with `AuthSecurityEvent`, `AuthSecurityEventType` and `AuthWriteOrigin`.
- **`createSecurityNotices`, `AuthSecurityNotices`, `AuthSecurityNoticesOptions`, `AuthSecurityNotice` and `AuthNotifiedEventType` in
  `@y-core/forge/auth`.** A notice is delivered after the response through the deployment's `AuthNotifier`, and a failed delivery is
  logged as `auth.security-notice.failed` and never thrown.
- **`AUTH_SECURITY_EVENT_TTL_MS` (365 days) and `AuthEphemeraPurgeOptions.securityEventTtlMs` in `@y-core/forge/auth`.**
  `purgeAuthEphemera` deletes security events older than that, with a floor of 30 days. An account's events go with the account and stay
  through a factor reset.

- **`EmailOtpOptions.logger`.** The email-OTP factor logs every store and delivery failure at `error`, carrying the error, as
  `auth.email-otp.<step>.failed` — `auth.email-otp.deliver.failed` for a code that could not be delivered. Omit it for the console.
- **`AuthFactorCaller` in `@y-core/forge/auth`**, what the requesting browser contributes to a factor call.
- **`AUTH_SESSION_IDLE_MS`, `AUTH_STEP_UP_MAX_MS` and `AuthSessionStoreOptions` in `@y-core/forge/auth`.**
  `AuthSessionStoreOptions.absoluteLifetimeMs` shortens the absolute session lifetime, from five minutes up to `AUTH_SESSION_MAX_MS`.
  `idleTimeoutMs` runs from five minutes up to that lifetime, and defaults to the lifetime when it is shorter than 24 h.

- **`AUTH_OTP_GUESS_WINDOW_MS`, `AUTH_EMAIL_CHANGE_COOLDOWN_MS` and `AUTH_UNVERIFIED_USER_TTL_MS` in `@y-core/forge/auth`**, with the
  matching knobs `EmailOtpOptions.guessWindowMs`, `AuthEmailChangeOptions.cooldownMs` and `AuthEphemeraPurgeOptions.unverifiedUserTtlMs`.
- **`createAuthSessionStore(db, options?)` and `AuthSessionStore` in `@y-core/forge/auth`**, the signed-in sessions keyed by token hash.
  `AuthSessionStore` is `create(input, replaces)`, `resolve(tokenHash, at)`, `rotate(replaces, tokenHash, stepUp?)`, `remove(tokenHash)`,
  `listByUser(userId, at)`, `revoke(userId, sessionId, at, origin)` and `revokeOthers(userId, at, origin)`. `create` mints the row's `id`,
  sets `expires_at` to `signedInAt` plus the store's absolute lifetime and `last_seen_at` to `signedInAt`, and records `signed-in`.
  `resolve` answers a live session joined to its active owner, and writes `last_seen_at` at most once per interval, only when the row it
  read shows the interval has passed. `rotate` moves the row onto a new token with one in-place `UPDATE`, so every column carries over,
  and records a step-up where one is given. `listByUser` answers the user's live sessions under the same bounds, newest sign-in first.
  `revoke` deletes the one session the id names when the user holds it and it is not `origin.keep`'s; `revokeOthers` deletes every other
  session, or every session where `origin.keep` is `null`, and answers how many went. Each records `sessions-revoked` in its batch where a
  session went. A custom store does the same.
- **`AuthSessionInput`, `AuthSessionRecord`, `AuthSessionResolved`, `AuthSessionUser`, `AuthSessionStepUp` and `AuthSessionRotation` in
  `@y-core/forge/auth`.** `AuthSessionInput` is `{ tokenHash, userId, signedInAt, signedInWith, stepUp?, device? }`. `AuthSessionRecord`
  is `{ id, signedInAt, expiresAt, lastSeenAt, stepUpAt, stepUpKind, device }`, where `id` is the public handle a session list or an event
  names the session by. `AuthSessionResolved` is `{ session, user }`, with `user` an `AuthSessionUser`,
  `Pick<AuthUser, "id" | "email" | "isAdmin">`, the only owner columns a signed-in request reads. `AuthSessionStepUp` is `{ at, kind }`,
  and `AuthSessionRotation` is `{ replaces, tokenHash }`. `device` is a coarse browser-and-platform label of at most 64 characters, such as
  "Firefox on macOS", which the verify action reads off `User-Agent`; neither the user agent nor an IP address is stored.
- **`revokeOtherAuthSessions(session, sessions: Pick<AuthSessionStore, "revokeOthers">, userId, at)` in `@y-core/forge/auth/web`**, which
  deletes every session the user holds except the one `session` names and answers how many went.
- **The passkey page prompts for a backup passkey** while the visitor holds exactly one, linking to passkey enrolment.
- **`AuthEphemeraPurgeReport` and `AuthEphemeraPurgeOptions` in `@y-core/forge/auth`.** The report is `{ deleted, complete, blocked }`.
  `deleted` counts each table's own rows, not the rows a deleted account cascades to, under the keys `challenges`, `nonces`, `signIns`,
  `securityEvents` and `users`; `signIns` counts sessions. `complete` is `false` while lapsed rows remain, and `blocked` lists, in run
  order, the keys of the tables a constraint refused, such as `"signIns"`. The sessions key is not `sessions` because the default log
  redaction masks any key containing `session`, which would hide the count in a logged report.

### Fixed

- **`forge db reset` accepts a dump taken after `ANALYZE`.** The dump's sidecar counts `sqlite_stat1`, which the live count leaves out,
  so every such dump was refused as stale and `--allow-unbacked` was the only way through. A sidecar already written is covered too.
- **The gate's `types:cf-runtime` step creates `.types/` before running `wrangler types`**, which exits 1 when the directory is absent.
  A fresh clone whose `.types/` holds no tracked file no longer fails the step.
- **`forge-ui-platform-view-transition` names `@view-transition { navigation: auto; }` as the fix for a cross-document navigation**,
  and only that rule in a scanned stylesheet silences it. It no longer prescribes `startViewTransition()`, which cannot animate a
  navigation, and a `startViewTransition` string in the file no longer silences it.
- **`Steps.Step` and `Timeline.Item` recolour their marker when the client changes `data-state`.** The tone was fixed at server
  render. A trail nested inside another item takes no tone from the outer item.
- **R2 serving fails closed on a stored type it cannot parse.** `serveObject` sends such a type as `application/octet-stream` under
  `Content-Security-Policy: sandbox` and, unless the caller passes a `contentDisposition`, as an attachment. The outgoing `Content-Type` is the
  normalised type rather than the stored string, and `put` infers the type from the key when `contentType` is empty.
- **The build-time SVG sanitizer is an allowlist.** `sanitizeSVG` keeps only known graphics elements and drops every other element, a prefixed
  name included, with everything inside it. It keeps a few prefixed attributes and only the root's SVG and XLink namespace declarations, keeps an
  `href` only as a same-document `#fragment`, and drops any attribute whose `url()` reaches outside the document. `svgToSymbol` and
  `splitSvgRoot` run the same pass, root attributes included. An unclosed element that is dropped takes everything up to the end of its parent,
  an unclosed `script` or `style` takes the rest of the file, and kept elements are always closed, so the output is well-formed XML.
- **A sprite declares the XLink namespace on its root**, and a baked cursor binds it around markup that uses `xlink:href`, so an icon written
  with `xlink:href` no longer leaves the standalone sprite or the cursor's data URI unparseable.
- **Removing the last passkey drops its factor row, and the recovery codes nothing else holds.** `CredentialStore.removeForUser` now does in its
  batch what `FactorStore.remove` does.
- **KV logs no longer carry a key or a stored value.** `kv.miss` records no key, and `kv.decode-error` records no key and only the error's name
  as `error`, in place of the serialized error whose message could quote the value.
- **An unconfirmed authenticator-app secret is re-offered for 15 minutes at most**, counted from when it was minted. Starting enrolment after
  that replaces it with a new secret.
- **The account pages read factor state with one `auth_factors` read per page**, where they read each offered factor's rows in turn.
- **`RecoveryCodeStore.stage` inserts up to 20 codes per statement**, so staging 10 codes is 2 statements where it was 11.
- **`UserStore.setWebAuthnIdIfAbsent` writes and reads back the handle in one batch**, one round trip where it took two.
- **`AdminUserStore.remove` deletes the user row alone and leaves the children to the schema's `ON DELETE CASCADE`**, where it deleted each
  child table first.
- **`AdminUserStore.remove` answers `referenced` when an app key's `ON DELETE SET NULL` on a column that cannot hold `NULL` refuses the
  delete**, a `NOT NULL` or `CHECK` refusal, as it does for a foreign-key one; it answered an `AuthStoreError`. A custom `AdminUserStore`
  answers the same.
- **`fakeAuthD1` answers `AdminUserStore.remove` as D1 does:** `"changed"` for a removable account, which then no longer reads back and whose
  sessions and security events go, `"last-admin-delete"` for the last active admin, and `"not-found"` for an unknown id. It answered
  `"not-found"` for every account.

---

## [0.7.5] — 2026-11-18

### Breaking Changes

- **Under `--report`, a browser row runs Playwright's `failures` reporter beside `json`, in place of `list`, and needs `@playwright/test`
  1.65.** A green row's log now holds only the summary. `failures` is new in 1.65, and devctl's Playwright servers refuse any other
  major.minor, so pin `"@playwright/test": "~1.65.1"`: a caret lets `bun update` resolve a 1.66 the server answers with a 428.
- **The optional `wrangler` peer floor rises from `>=4.151.2` to `>=4.164.0`**, the version the gate runs. That wrangler needs Node 22.12.0
  or later.
- **`dbSteps` adds a `runtime` row, `db:types`, running `forge db types --check`.** An app that declares `schemas` fails it until it runs
  `forge db types` and commits the file.
- **A second session middleware on one request throws, and so does a swapped session.** `sessionMiddleware`, and `createAnonymousSession`
  with it, throws on entry when `sessionCtx` already holds a session, so two mounts whose paths both match a request (`*` and `/admin/*`)
  no longer let the second replace the first. After the handler it throws, saving nothing, when `sessionCtx` holds a different session from
  the one it set. Mount one session middleware per request, and keep separate state as separate keys of the one session.
- **`definePage` and `defineAction` take their route first, and come only from `createHandlerFactory`.** `@y-core/forge/app` no longer
  exports them, and `c.params` in every hook is now typed from the route's pattern, so a handler mapped to a route whose params differ fails
  to compile. To migrate:
  1. Add one `handlers.ts` exporting `const { definePage, defineAction } = createHandlerFactory<Bindings, AppConfig>();`, and import the
     builders from it instead of from `@y-core/forge/app`.
  2. Pass the route first and drop the type arguments: `definePage<Bindings, AppConfig>({ … })` becomes `definePage(routes.task, { … })`.
     The loader data, the action data and the schema are inferred.
  3. Drop the `?? ""` fallback on a param the pattern always captures. A param inside an optional segment stays `string | undefined`.
  4. Type a helper that receives a handler's context as `AppContext<Bindings, RouteParams<typeof routes.task>>`, importing `RouteParams` from
     `@y-core/forge/router`.
- **`AppContext` and `getAppContext` default `Params` to `Record<string, string | undefined>`**, where it was `Record<string, string>`, so
  a context from a route with an optional segment fits every API typed `AppContext<Bindings>`. Code that names no params type — middleware,
  a plain handler, a helper typed `AppContext<Bindings>` — now sees each `c.params` value as `string | undefined`. Name the params where a
  `string` is needed: `AppContext<Bindings, RouteParams<typeof routes.task>>` for a route, or `getAppContext<Bindings, { id: string }>(c)`
  where middleware knows its route.
- **`Middleware`, `RequestHandler`, `RequestContext` and `createContextKey` are no longer exported from `@y-core/forge/router`.** Import
  them from `@y-core/forge/context`, which exports all four unchanged.
- **`@y-core/forge/router` no longer re-exports `RouterTypes`, `RouterOptions`, `RouteEntry`, `MatchData`, `MiddlewareContext`,
  `BuildRoute`, `RouteDef`, `RouteDefs`, `RoutePatternCapture`, `RoutePatternJSON`, `getRoutePatternCaptures` or `MatcherLimits`.**

### Added

- **`createRowLoader(db, { select, keyOf })` in `@y-core/forge/storage/db`** answers every `load(key)` made in one microtask tick from
  one `query`, binding the distinct keys as one JSON array for `json_each`.
- **A client from `resolveD1Client` or `defineD1Binding` counts its request's calls** and logs `d1.request.budget` at `warn` on the 11th
  run of one statement and at the 900th call; `queryBudget: { repeats, queries }` in the client options moves either threshold.
- **Lint rules `forge/sql-in-loop`** (a `.query`, `.queryOne` or `.execute` awaited in a loop or run in a `.map`/`.flatMap`/`.forEach`
  callback) **and `forge/sql-tag-called-directly`** (`sql(…)` called as a function).
- **`forge db types` writes `config/db/tables.ts`** (the host config's `types`): one row interface per declared table and a `Tables` map, for
  `db.query<Tables["users"]>(…)`.
- **`exposedHeaders` on `cors()` in `@y-core/forge/security`** sends `Access-Control-Expose-Headers` on allowed actual responses, never on a
  preflight, so a cross-origin script can read `ETag` or a pagination header. A name that is not a header token, and `"*"` with
  `credentials: true`, throw at construction.
- **`Cookie` and `CookieInit` are exported from `@y-core/forge/http`**, for reading a request's `Cookie` header.
- **`CreateHrefOptions` and `CreateHrefSearchParams` are exported from `@y-core/forge/router`**, the types of the options object `href`
  and `createHref` take and of its `searchParams`.

### Changed

- **`d1Sessions`' bookmark `Set-Cookie` lists its attributes in `SetCookie`'s order**, as `d1b=…; HttpOnly; Path=/; SameSite=Lax; Secure`.
  The attributes and their values are unchanged.

### Fixed

- **`serveObject` honours `Range` on `GET` only** (RFC 9110 section 14.2). A `HEAD` or any other method with a `Range` gets the whole
  object's `200`, never a `206` or `416`.
- **`cors` refuses an `allowedHeaders` entry that is not a header-name token at construction**, as it already did for `exposedHeaders`, so
  a comma, space or CR/LF can no longer split or corrupt `Access-Control-Allow-Headers`.
- **`queryOne` appends `LIMIT 1` to a `SELECT` with no top-level `LIMIT` of its own**, so D1 reads and bills one row rather than every
  match. Any other statement, `VALUES` and a write's `RETURNING` included, is sent as written.
- **`Range` and `ContentRange` from `@y-core/forge/http` follow `@remix-run/headers` 1.1.0.** `Range.normalize()` returns only the ranges
  the resource can satisfy, and `ContentRange.from()` returns an empty instance for invalid bounds.
- **`app.use()` after the app's first request throws** instead of registering middleware that never runs. A `map()` after the first
  request still takes effect.
- **`createUnsignedCookie` holds `__Host-` and `__Secure-` names to their prefix**, as `createSignedCookie` does: such a name is `Secure`
  by default, and `secure: false` or a `__Host-` `domain` or non-`/` `path` throws at construction or on `serialize`.
- **`createKVSessionStorage` and KV-backed `createAnonymousSession` throw at construction on a TTL below 60 seconds**, the shortest
  `expirationTtl` Workers KV accepts, instead of failing on every save. Under `createAnonymousSession` that includes a `maxAge` below 60
  where no `ttlSeconds` is given.
- **Signing in under `createAnonymousSession`'s cookie storage no longer logs the old session id.** `regenerateId(true)` made upstream
  `@remix-run/session` `console.warn` it on every sign-in.
- **`serveObject` evaluates preconditions in RFC 9110 order and sends `Last-Modified` from the upload time.** `If-Match` and
  `If-Unmodified-Since` answer `412`, `If-None-Match` compares weakly and answers `304` even beside a `Range`, `If-Modified-Since` is
  honoured, and a stale `If-Range` or a malformed, multi-range or non-`bytes` `Range` serves the whole object with `200` instead of `416`.
  `IfMatch`, `IfNoneMatch` and `IfRange` are exported from `@y-core/forge/http`.

---

## [0.7.4] — 2026-11-03

### Breaking Changes

- **The markdown footnotes label moves down with `headingOffset`.** It was a fixed `<h2>`, so under an offset it outranked the document's own
  headings; at 2 it is now an `<h4>`. `MARKDOWN_ELEMENTS` allows `class` and `id` on `h3` to `h6` for it. A schema of your own that allows them
  only on `h2` must widen the shifted tag when it passes an offset, or the label loses `sr-only` and shows.
- **The log viewer's root is a `<div>`, no longer `<main id="main-content">`.** Inside a shell that wraps its page in `<main>` it nested one
  `main` in another. Your shell supplies the landmark: a skip link that targeted `#main-content` points at the shell's own `<main>` instead, and
  a `<main>` between the body and the viewer is a flex column itself (`flex min-h-0 flex-1 flex-col`) for the table to fill the viewport.
- **`Popover` and `Menu` render their roots and panels as `<div>`, `Menu.Group` as `<div role="group">` and `Menu.Separator` as `<hr>`,
  reversing 0.6.0's `<span>`s.** A panel holds flow content — the navbar megamenu, the chrome toolbar flyout, `authNav`'s sign-out `<form>` —
  which a `<span>` may not. `Tooltip` and `Menu.GroupLabel` stay `<span>`s, since they hold only text. To place one in running text, put only
  the `Popover.Trigger` or `Menu.Trigger` inside the `<p>` and the panel straight after it; `for` and `id` link them and the panel still
  anchors to its trigger. A selector of yours that names the tag, such as `span[data-slot="menu"]`, stops matching; key it on `[data-slot]`.
- **`AuthNav.slots` holds render functions, and the sign-out button is a `menuitem` only inside a navbar menu.** Every copy carried
  `role="menuitem"`, so the bar-level slot and the collapsed disclosure copy exposed a menu item with no menu around it. A `Navbar` slot may now
  be a `NavSlotRender`, called with `{ inMenu }`. Spreading `authNav`'s result onto `Navbar` is unchanged; a layout that places the slot itself
  calls it, as `slots[AUTH_NAV_SIGNOUT_SLOT]?.({ inMenu: false })`.
- **`AuthFactorsView` names its page with an `<h1>`, "Sign-in methods", and defaults to `level` 1 like every other auth view.** Served
  whole it had only two `<h2>`s. Its subsections, the first renamed "Methods offered", move to `<h2>` and the empty state's title to `<h3>`.
  Served as an htmx fragment into the admin edit page it resolves at level 2. A stylesheet or test of yours keyed on `h2` in this view must
  follow the new levels.
- **The `Navbar` slot wrapper is a `<div>`, no longer a `<span>`.** A slot with a `label` or `filters` is wrapped, and `authNav`'s filtered
  sign-out slot put its `<form>` inside a `<span>`. The wrapper's classes and box are unchanged. A selector of yours on
  `span[data-slot~="navbar-slot"]` stops matching; key it on `[data-slot~="navbar-slot"]`.

### Fixed

- **The `forge-ui-platform-display-contents` rule no longer advises `<header>` or `<section>` for a group that is one item of a `grid` or `flex`
  parent.** A `<header>` outside sectioning content is a second `banner` landmark, and invalid inside a `<footer>`. The rule names `<hgroup>`
  for a heading and its intro, and a `modern-css-allow` reason on the `<div>` for any other group.
- **A comment between a `grid` or `flex` parent and its wrapper no longer silences `forge-ui-platform-display-contents`.** Only a
  `modern-css-allow` reason naming the rule, on the wrapper's line or the one above it, clears the wrapper, so a wrapper an unrelated comment
  used to hide is now flagged.
- **`forge-ui-platform-native-dialog` names `show()` for a `role="dialog"` that claims no modal.** It advised `showModal()` for every hit,
  which makes the rest of the page inert behind a non-modal panel; an `aria-modal` hit still gets `showModal()`. Preflight item 78 accepts a
  hit on a `popover` element, as `Popover.Content` is.
- **`forge-ui-platform-native-details` no longer flags `aria-expanded` on a menu button, a combobox, a menu item, a tree item or a row.** An
  element carrying `aria-haspopup` or one of those roles is skipped, since `<summary>` permits no role. The message names the documented
  exception, a trigger and panel that cannot be one subtree.
- **The passkey list's and the admin user list's empty-state titles nest under the view's heading.** They were a fixed `<h2>`, so a view
  placed with `level={3}` gave its empty state a title that outranked it; it is now an `<h4>` there, and still an `<h2>` by default.

---

## [0.7.3] — 2026-11-03

### Breaking Changes

- **`createConfig` refuses an `env("…")` name your `wrangler.jsonc` does not declare, and a binding's name.** The module `forge cf gen env`
  writes now declares the Worker's env to `@y-core/forge/config`, and the check runs once that module is in the program. A var set only in
  the dashboard is declared in `config/env.config.ts` as `optional: new Set(["NAME"])`, which writes it as an optional string. `EnvMapping`'s
  nested-record branch no longer matches an `EnvRef`, which is what let any name through before.
- **A var or required secret that only `env.<name>` declares is now in `EnvSchema` and `Env`, optional**, as `wrangler types` types it.
- **`cloudflareWorkerSteps` adds the default-on row `validate-env-schema`**, which fails a committed env schema that differs from what
  `forge cf gen env` would write now, so a var renamed in `wrangler.jsonc` without a regeneration fails the gate. Commit the module, and run
  `bun run gen:env` or `forge verify --fix`. A worker config must declare `secrets`, listing them in `secrets.required`. An app whose script
  passes `--out` or `--config` sets `envSchema: { out, config }`; `envSchema: false` drops the row.
- **`loadOptions` from `@y-core/forge/tooling/cf` takes the root it resolves the config module against first**, as `loadOptions(root, path)`,
  rather than reading `process.cwd()`.

- **`forge db backup` and `forge db restore` run the pipeline in the CLI, and the D1 backup Workflows are retired.** `runD1Backup`,
  `runD1Restore`, `BackupWorkflowStep`, `BackupStepConfig`, `BackupDuration`, `BackupMultipartUpload`, `BackupUploadedPart`, `CloudflareAccess`,
  `BackupDatabase`, `BackupStatement`, `D1BackupOptions`, `D1RestoreOptions` and `D1RestoreTarget` are removed from
  `@y-core/forge/storage/backup`, which keeps the readers: `listD1Backups`, `latestD1Backup`, `readD1Backup` and their types.
- **`backup` and `restore` drop `--workflow` and `--port`, and gain `--bucket` and `--prefix`; `backup` gains `--keep`.** A local run reaches
  D1 and R2 through the platform proxy and needs no dev session. A remote run uses `--account-id` and `--api-token`, a token holding
  `Account → D1 → Edit` and `Account → Workers R2 Storage → Edit`, since it reads and writes the dump bucket too.
- **`forge db promote --instance` and `--workflow` are replaced by `--restored <database id>`.** `restore` keeps its report in R2 at
  `<prefix>/<database id>/restores/<restored id>.json`, and `promote` reads it there.
- **The `forge db` dump verbs no longer fall back to a config's only R2 bucket.** Without `--bucket` they use the `BACKUPS` binding, and a
  config without one is refused, so a dump never lands beside unrelated data such as user uploads. Declare a `BACKUPS` bucket for the dumps.
- **`restore --into fresh` refuses a database whose name would make the new one longer than D1's 64 characters**, before any request.
- **`new D1BackupError(kind, message)` takes no `status`, `D1BackupFailureKind` is only `"malformed"`, and `BackupBucket` loses
  `createMultipartUpload`.** `isPermanentBackupFailure` and `permanentFailures` are removed.
- **`DbIo` gains `database`**, which answers a local D1 binding. A hand-built `DbIo` must supply it.

### Fixed

- **`verify` no longer refuses the step table once `.types/` holds only gitignored output.** `validate-generated-types` watched `.types/**`,
  which matched nothing git lists after an app deleted the stubs 0.7.1 retires, so every tier and `--list` exited. The row now runs on every
  change, since the wrangler output it looks for is gitignored and no tracked change would run it.
- **The `forge-ui-platform-display-contents` rule and warning name the wrapper that makes its children one item of a `grid` or `flex` parent.**
  Dissolving it puts the parent's gap between them, so name that group with an element such as `<hgroup>` or `<header>`, which the check
  does not flag.
- **`@y-core/forge/tooling/assets` type-checks without `harfbuzzjs`, `sharp` or `esbuild` installed.** Its sources no longer take types from
  the optional peers, so an app can delete any local `declare module` stand-in for them.
- **`@y-core/forge/tooling/gate` type-checks without `esbuild` or `tailwindcss` installed.** Its bundle and design-system checks no longer
  take types from either optional peer.
- **`forge assets build` refuses a `css` entry up front when no `tailwindcss` binary runs**, naming the entry and `@tailwindcss/cli`, the package
  Tailwind v4 ships the binary in. Forge now declares it as an optional peer beside `tailwindcss`.
- **`forge cf gen env` writes a header naming the command that regenerates the file, every non-default flag included**, so a module written
  with `--out` no longer tells you to run a command that writes somewhere else.
- **`forge cf gen env` writes `type Env` before `EnvSchema`**, so the module passes an imports → types → consts layout check and needs no
  exclusion.

### Upgrading

Run your `gen:env` script, or `forge cf gen env` with the flags your module's old path needs, then `bun check`. Each error names an `env()`
key that `wrangler.jsonc` does not declare: declare it there, or list it under `optional` in `config/env.config.ts` if it is set only in the
dashboard. Delete any hand-written check of `env()` names against `Env`, and any layout-check exclusion for the generated module.

An app wired with the old backup Workflows deletes its `D1Backup` and `D1Restore` classes, their `workflows` entries in `wrangler.jsonc`, and
the Worker secret holding the D1 token if nothing else reads it. Schedule `forge db backup --target remote --account-id … --api-token … --keep
<n>` from CI or cron instead, and promote with `forge db promote --restored <database id>`. An app whose dumps went to its only R2 bucket declares a
`BACKUPS` bucket and deletes the `d1-backups/` prefix from the old one once a backup has run.

---

## [0.7.2] — 2026-11-02

### Breaking Changes

- **`ClassGroupsCheckConfig` and `DesignScaleCheckConfig` require `fixer`, the command that regenerates the table.** The generated banner and
  every drift finding name it, and the banner names the table's own file, so neither points at a forge-only script any more. `renderClassGroups`
  and `renderDesignScale` take the table and the fixer as their second argument.

### Fixed

- **`forge cf gen env` writes a one-line header that passes the comment budget**, and names `forge cf gen env` instead of `bun run gen:env`.
- **`forge assets gen types` writes a two-line header that passes the comment budget**, where three `//` lines failed it.

---

## [0.7.1] — 2026-11-02

### Breaking Changes

- **The optional `wrangler` peer floor rises from `>=4.99.0` to `>=4.151.2`**, the version the gate runs.
- **`forge cf gen env` takes secret names from `secrets.required` once `wrangler.jsonc` declares `secrets`, and stops reading `.dev.vars` for
  them**, as `wrangler types` does. After you regenerate, a `.dev.vars` key that isn't in `secrets.required` drops out of `EnvSchema` and `Env`.
- **`forge cf gen env` now types `analytics`, `k2` and `pipelines` bindings, so a regenerated `EnvSchema` requires them on the first request.**
  List a binding that is absent under `wrangler dev` in `optional`. `unsafe` and `logfwdr` stay untyped, and the cf README says what to do instead.
- **`cloudflareWorkerSteps` generates runtime types only: the `types:cf-bindings` row and `.types/worker-configuration.d.ts` are gone.** Delete
  that file and take `Env` from `forge cf gen env`, which types every binding kind but `unsafe` and `logfwdr`. The new
  `validate-generated-types` row fails while wrangler output other than `.types/cloudflare.d.ts` is there.
- **With `workerConfig` set, `types:cf-runtime` passes `--config`**, because runtime types follow the config's compatibility date and flags.
- **`forge db --env <name>` refuses an environment that declares no `d1_databases` instead of using the top level's**, because wrangler gives
  that environment no D1 binding. Restate the entries under `env.<name>.d1_databases`.
- **`validate-dev-boundary`, `validate-dev-bundle` and `validate-asset-root` also judge an `env.*` block's own `main` and `assets`**, so a config
  that passed may now fail.
- **`forge db --target remote` and `--target preview` reach D1 over Cloudflare's REST API and authenticate only from `--account-id` and
  `--api-token`.** `wrangler login` and exported variables no longer authenticate them, and either flag missing is refused before any request. In
  Workers Builds, set both as build secrets and pass them as `--account-id "$CLOUDFLARE_ACCOUNT_ID" --api-token "$CLOUDFLARE_API_TOKEN"`, with a
  token holding `Account → D1 → Edit`.
- **`forge cf sync` reads its credentials from `--account-id` and `--api-token` alone.** `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are
  no longer read.
- **`timeTravelInfo` and `timeTravelRestore` return promises, and `timeTravelRestore` returns the undo `Bookmark` and takes the run's config.**
  `forge db bookmark restore` prints the command that undoes it.
- **`DbIo` gains `fetch` and `wranglerVersion`, and `Home` gains `databaseId`.** A hand-built `DbIo` or `Home` must supply them.
- **`forge db backup` and `forge db restore` drive your app's D1 Workflows, and the backup artifact is retired.** `forge db backup` starts the
  `d1-backup` Workflow, which stores D1's own dump and a sidecar in R2. `forge db restore --from <key>` starts `d1-restore`, which imports a dump
  into a new database. Forge no longer reads rows, writes `.forge/backups` artifacts or downloads an export to disk: `--out`, `--no-verify`,
  `--label`, `--via`, `--export-timeout`, `--artifact`, `--route`, `backupsDir`, `runBackup`, `prepareRestore`, `executeRestore`,
  `readBackupManifest` and the manifest types are removed. Wire the Workflows as the storage README shows, and take a backup with them.
- **`forge db reset` and `forge db migrate --rehearse` rely on R2 dumps instead of backup artifacts.** `reset` refuses a local database holding
  rows unless the newest complete dump in the local R2 bucket is under 24 hours old and matches its row counts (`--dump` names one, `--bucket`
  and `--prefix` say where). `--rehearse` loads the newest dump, or the one `--dump` names, into a scratch, checks it against the sidecar, then
  applies. `reset --backup` and `migrate --artifact` are removed.
- **`DbIo` loses `writeStream` and gains `bucket`**, which answers a local R2 binding. A hand-built `DbIo` must supply it.
- **`EmailOtpOptions.address` returns `AuthStoreResult<string>`, and a failed lookup now sends no code and starts no cooldown.**
  `createChallenge` answers it as `unavailable`. Return `ok(email)` where you returned the address, and
  `err(new AuthStoreError("unavailable", …))` where you returned `""`. The auth README's getting-started builder shows the wiring.
- **Answering an email-change link takes a `GET` and a `POST`: `AuthEmailChangeFlow` gains `inspect`, and your confirm route calls `confirm`
  only from the `POST`.** A link scanner's `GET` used to burn the token and move the account. Render `EmailChangeConfirmView` from the `GET`
  with what `inspect` answers, and call `confirm` from its form's `POST`; an `AuthEmailChangeFlow` you implement yourself needs `inspect` too.
- **`StepBase.narrow` and `StepProbe` are removed, and `StepReach` is `"whole" | "untouched"`.** No forge builder set `narrow`. A step of your
  own that did runs whole when its `watches` or its `widen` reach a pending change, and is untouched otherwise. Delete the `narrow` option and
  drop any `StepProbe` import.
- **`csrfTokenCtx` is removed from `@y-core/forge/form`: `csrfProtection` no longer pre-mints a token on GET.** Render a form that posts back
  to its own page with `await mintCsrf(c, c.url.pathname)`.
- **`validate-class-tokens` and `validate-faded-text` now read the class strings inside a template's `${…}`**, so a typo in a conditional class
  that passed before may now fail. A quote or backtick inside a regex literal also no longer hides the strings after it. `stringLiterals` moves
  from `checks/class-tokens` to `checks/source-scan`, and `@y-core/forge/tooling/gate` still exports it.
- **`forge cf sync` now reads Workers Builds when `package.json` pins `bun@`, so a token that is account-scoped or lacks Workers CI gets an
  `error` row and the run exits 1.** Give the token Workers CI (Read for a status run, Write for `--commit`) and make it user-scoped.
- **`WranglerD1Module` no longer needs `unstable_splitSqlQuery`**: forge cuts every local load with its own statement cutter, and needs only
  `getPlatformProxy` from wrangler.

### Added

- **`@y-core/forge/ui/chrome` composes the primary navbar from contributions.** Call `createPrimaryNav<Key, Ctx, State>()` once, have each
  feature `contribute` its items, `hrefs`, footer links and state resolver, and pass `definition()` and `resolveHref` to `Navbar`. A misspelled
  key fails `bun check`, a duplicate key or a "Menu" label throws at `contribute`, and an unknown key throws instead of linking home.
- **`@y-core/forge/storage/backup` restores a dump into a new database with `runD1Restore`.** As Workflow steps, it creates the database (or
  takes an empty standby), imports the dump through D1's import API, and reports every way the result differs from the dump's sidecar. Under
  `forge cf dev` it imports into a standby binding. `forge db restore --from <key>` starts the app's `d1-restore` Workflow and prints its report,
  exiting non-zero on any mismatch.
- **`forge cf sync lifecycle` keeps an R2 lifecycle rule that ages backups out.** `--bucket`, `--expire-days` and `--ia-days` describe it,
  `--prefix` defaults to `d1-backups`, and `--commit` writes it. It replaces only forge's own rule, by id, and keeps every other rule on the bucket.
- **`forge db promote` points the deployed app's D1 binding at a restored database.** Give it the `d1-restore` instance with `--instance`; it
  refuses a report with a mismatch, rewrites only the binding's `database_id` and `database_name` once you confirm, keeps the old database, and
  prints the command that swaps back. Deploy afterwards to make it live.
- **`forge db backup` runs the app's backup Workflow and prints what it stored.** It starts the instance through the Cloudflare API for a
  deployed database, or through the `forge cf dev` session (`--port`, default 8787) for a local one. It follows the instance to its end and prints
  the dump's key, size, bookmark, migration head, rows and hazards. `--workflow` names another than `d1-backup`.
- **`@y-core/forge/storage/backup` archives a deployed D1 database into R2 from a scheduled Workflow.** Call `runD1Backup(step, options)` from
  your `WorkflowEntrypoint`, passing the database's binding as `database`. It exports through the D1 REST API, streams the dump into R2 by
  multipart upload, and writes a `.json` sidecar beside it: the size, md5, sha256, rows per table, schema digest, migration head, and every
  value the dump will not reproduce. A short or stalled download stores nothing, and a virtual table is refused before the export. It prunes past
  `keep`. `listD1Backups` lists the archives newest first, marking which are complete. `latestD1Backup` answers the newest complete one, and
  `readD1Backup` its sidecar. Under `forge cf dev` the same run backs up the local database into local R2.
- **`requireAdmin` takes `onForbidden`, so a signed-in non-administrator can be answered with a page instead of a plain 403.** Pass the same
  function as `onForbidden` to `createAuthGuards`, and the admin pages and their actions answer with it too. With none, the answer is unchanged.
- **`forge cf sync` sets the Workers Builds `BUN_VERSION` from `package.json` `packageManager`.** It reports drift for each build settings scope
  and writes the exact `bun@X.Y.Z` version on `--commit`, through a user-scoped token with Workers CI.
- **`onForbidden` on `csrfProtection` lets you answer a CSRF refusal yourself**, such as with a fragment an HTMX target can swap. It is called
  with the context and a `CsrfRefusal` reason (`"unbound-subject"` or a `CsrfFailure` code), for routing and logging. Without it the guard still
  answers a bare `403`.
- **`authCsrfRefusal` and a `GET` sign-out confirm page recover a sign-out whose CSRF token expired.** Pass
  `onForbidden: authCsrfRefusal(paths.auth)` to `csrfProtection`, and a sign-out posted from a page open longer than an hour goes to
  `auth.signoutConfirm()` instead of answering 403 with the session still signed in. `authRoutes` gains the `signoutConfirm` leaf, so a map of
  your own must handle it with `loadSignoutConfirm`.
- **`forge db backup list`, `pull <key>` and `push <file>` copy D1 dumps between R2 and disk.** `list` prints each dump with its size, when it was
  taken, and whether its sidecar was written. `pull` and `push` check the bytes against the sidecar's size and sha256, keep or upload nothing
  that differs, and never replace an object. A push to a deployed bucket is capped at 300 MiB, the limit of Cloudflare's REST object endpoint.

### Fixed

- **A KV-backed anonymous session that holds no data no longer writes a record**, so a first view of a page with a session-bound CSRF form, or a
  refused cookie-less POST, costs no KV write. A signed id with no record is restored under the same id, and `csrfProtection` reads the session
  id on a GET only when the handler mints a token.
- **`forge cf gen env` types a service binding as `Fetcher`, as `wrangler types` does, and no longer reads `websearch`, a key wrangler rejects.**
  `Fetcher` is what `Service` already resolved to, so code that reads the binding is unaffected.
- **`validate-exposure` and `validate-compatibility` judge each environment as wrangler builds it.** An `env.*` block that leaves out
  `workers_dev`, `preview_urls`, `route`, `routes` or `compatibility_flags` inherits the top level's value. A finding names an environment only
  for a key it states itself, and both summaries count every deployment.
- **`validate-dev-bundle` no longer refuses `alias` inside an `env.*` block**, since wrangler reads `alias` only at the top level.
- **A synthesized home under `--env` carries that environment's `account_id` and `compatibility_date`.**
- **A local load and `openTestD1` keep `BEGIN TRANSACTION` and `COMMIT;` text inside a literal intact.** Wrangler's splitter deleted the first
  of each anywhere in the text, so such a literal loaded changed, or was refused as holding several transactions.

---

## [0.7.0] — 2026-10-31

### Breaking Changes

- **`changelogStep` belongs in a table's `static` tier, and forge's is there**, so `verify:static` and every commit catch a hand-edited released
  section or a malformed heading rather than the tag. An empty `[Unreleased]` is still refused by `forge release`, not by this row.
- **`workerdStep` runs whole, and `cloudflareWorkerSteps({ workerd: true })` places it in `scheduled`, so a bare `verify` runs no Playwright
  suite.** Its `narrow` and `widen` options are gone, and `cloudflareWorkerSteps({ workerd: true })` no longer traces the Worker or its assets for
  it. A commit now reaches the workerd set only through `verify:scheduled`; a table that passed `narrow` or `widen` to `workerdStep` drops them.
- **Every config module forge loads is `config/<concern>.config.ts`, and forge reads only its default export, a call to that concern's `define*`
  helper.** Rename and wrap each one you have. `config/steps.ts` → `config/steps.config.ts` with `defineSteps` (`tooling/gate`).
  `config/commands.ts` → `config/commands.config.ts` with `defineCommands` (`tooling/cli`). `config/release.ts` → `config/release.config.ts` with
  `defineReleaseConfig` (`tooling/release`). `config/db.ts` → `config/db.config.ts` with `defineDbConfig` (`tooling/db/host`). `config/features.ts`
  → `config/features.config.ts` with `defineFeatures` (`tooling/curate`). `config/site.ts` → `config/site.config.ts` with `defineSiteConfig`
  (`site`). A root `assets.config.ts` → `config/assets.config.ts` with `defineAssetsConfig` (`tooling/assets`). `src/app/env.config.ts`'s named
  `options` → `config/env.config.ts` default-exporting `defineEnvConfig` (`tooling/cf`). A named export beside the default is no longer read, and
  `LoadedConfigModule` has no `exports`. `warden probe --golden` takes a module default-exporting `defineWardenQueries({ golden, negative })`,
  resolved against the repository root.
- **`validate-config-files` holds every `config/*.config.ts` to that shape, and `cloudflareWorkerSteps` and `forgeChecks` emit it in `static`.** It
  fails a named export, a top-level statement other than an import or a `const`, `import.meta.main`, a default that is not a call to an imported
  `define*` helper, and a `config/` holding no `*.config.ts`. A module that only holds data keeps a plain `.ts` name and is not read.
  `configFileStep` and `checkConfigFiles` are its builder and check.
- **A step table declares its tiers.** `config/steps.config.ts` default-exports `defineSteps({ inputs?, tiers: { static, unit, runtime, scheduled }
  })`. Each tier lists its rows in run order, and `tier("unit")` as an entry includes that lower tier's rows in place. Replace `export default
  STEPS` with the tiered table, and `export const GATE_INPUTS` with `inputs`. Nothing sorts a tier, so a tier above `static` leads with `tier()`
  naming the one below. `createGateCommand` takes `tiers` in place of `steps`, and `selectSteps` takes the `data` of `resolveTiers(tiers)`.
  `resolveTiers` refuses a reference to an undeclared or non-lower tier, and a label one tier holds twice. At `runtime` only a row the tier declares
  itself, or one stating `narrow`, narrows; a row reached through `tier()` runs whole.
- **No builder takes a `tier` option, and no step has a `tier` field or a default tier.** A row runs in the tiers that list it. Move each `{ tier:
  "…" }` row into that tier's list.
- **`dbSteps()` returns `{ static, runtime }` rather than an array**: the schema digests, then the lint and the replay. Merge it with `mergeTiers`,
  or spread `.static` and `.runtime` into those tiers.
- **`cloudflareWorkerSteps`, `forgeChecks` and `wardenAppSteps` return a `StepTiers` table rather than an array.** Use a complete preset as `tiers`
  directly, or merge rows onto it with `mergeTiers`. `wardenAppSteps` declares rows only and merges onto a complete preset. Two complete presets
  merged together are refused as a duplicate label.
- **`config/cron.ts` and `verify:cron` are gone: Firefox and WebKit are a `scheduled` row.** Move `crossEngineStep()` into your table's `scheduled`
  tier and delete the `verify:cron` script. `verify:scheduled`, the tag's run and the cron's, then needs the compat Playwright server as well, and
  fails without it. Forge's own `verify:scheduled`, which `prepublishOnly` and `forge release` run, takes Firefox and WebKit.
- **`src/auth/schema.sql`'s header comment names `config/db.config.ts`, so the file's digest moved.** An app that composes the auth schema sees
  `db:schema:digests` report it moved since the last compose. Run `forge db migrate compose` once: it writes no migration and records the new digest
  in the snapshot. Then commit the snapshot.
- **`MarkdownRenderContext.task` is the box's `MarkdownTask` — its `line`, `offset` and `checked` — rather than its checked state**, and a handler
  now sees it on `leave` as well as `enter`. A handler reading it as a boolean reads `task?.checked` instead.
- **`sanitizeSvg` in `render/markdown` answers a `Result`** whose `error` is `"unparseable"`, rather than the drawing or `null`. A caller
  checking `=== null` checks `.ok` instead and reads the drawing from `.data`.
- **The markdown viewport's `"rendered"` rendering is now `"styled"`**, beside the new `"html"`, so `ViewportRendering` is `"raw" | "styled" |
  "html"`. Replace every `"rendered"` passed to `mountMarkdownViewport` or `setRendering` with `"styled"`; nothing else about it changed.
- **The gate type-checks with `bun check` and formats with `bun fmt`, so `cloudflareWorkerSteps` and `forgeChecks` need Bun 1.4.4 or later.**
  `typecheckStep` runs `bun check --no-script --no-pretty` in place of `tsc --noEmit`, and `formatStep` runs `bun fmt --no-script --check` and
  fixes with `bun fmt --no-script`, still configured by `.oxfmtrc.json`. `forge cf gen env` and `validate-design`'s fence compile use the same
  two tools. Set `packageManager` to `bun@1.4.4`, drop the `typescript` and `oxfmt` devDependencies, then run `bun fmt --no-script` once and
  commit it: under `objectWrap: "collapse"`, `bun fmt` writes a multi-line mapped type on one line where oxfmt kept it broken.

### Added

- **The markdown viewport shows your dialect's HTML as a third, read-only rendering.** Give `ViewportDialect` an `html(markdown)` that answers
  `renderMarkdownHtml` output with `lineAnchors: true`, then mount in `"html"` or call `setRendering("html")`. The viewport writes the whole
  document into a light-DOM `<div class="markdown" data-viewport-html>` slotted beside the editor, so your page's CSS and event delegation reach
  it, and it rewrites it on each `replace` while it shows. The rendering is read-only whatever the mode, and a `setMode` call made during it
  applies when you leave it. `topAnchor` and `scrollTo` keep the reader's line across the switch. Without `dialect.html`, both entries into
  `"html"` throw a `TypeError`.
- **`onHtml` on `ViewportOptions` runs with the `html` container after each write**, for wiring the new markup up, such as `htmx.process`.
- **`MARKDOWN_TRUSTED_TYPES_POLICY` in `render/markdown` names the `forge-markdown` policy** that the viewport writes its HTML through. An app
  that shows `"html"` under Trusted Types lists it in `trusted-types`. When the browser refuses it, the viewport logs a `console.error` naming
  the fix, writes nothing, and marks the container `data-viewport-html="refused"`.
- **`afterTransitions` in `ui/client` defers an overlay's teardown past its exit fade.** `afterTransitions(el, fn)` runs `fn` once every
  transition on `el` settles, or at once when none is running, and returns a call that runs `fn` now if it has not run — the open path calls it
  first, so a reopen is not emptied by the close before it.
- **`listTasks` and `setTasks` in `render/markdown` read and toggle GFM task boxes in the source.** `listTasks(document)` answers each
  box's 1-based `line`, source `offset` and `checked` state; `setTasks(source, document, checkedLines)` ticks exactly the given lines,
  rewriting only the character between each box's brackets, and returns a `Result` whose `error` lists any given line that holds no box.
  `MarkdownListItem` gains `box`, the unit-relative offset of its `[`.
- **`headingOffset` on `MarkdownRenderOptions` moves every heading down by 0 to 5 levels**, with a level past six rendering as `h6`; any other value
  throws.
- **`breaks: true` on `MarkdownRenderOptions` writes every soft line break as `<br>`**, the same markup a hard break writes, in paragraphs, list
  items, headings and blockquotes alike.
- **`createUrlPolicy` and a `links.rel` render option in `render/markdown`.** `createUrlPolicy({ linkProtocols, srcProtocols })` returns a policy of
  `isSafeUrl`'s shape for your own schemes, still refusing protocol-relative and backslash paths and schemes hidden behind control characters, and
  `isSafeUrl` is now its default instance. `renderMarkdownHtml(document, { schema, links: { rel } })` writes `rel` on every link the source wrote,
  autolinks included, for a schema whose `a` rule lists `rel`. A GFM `www.` autolink is written as `http://`, so `isSafeUrl` renders it as text.
- **`tasks: { name }` on `MarkdownRenderOptions` renders GFM task boxes as form fields.** Each box is written inside a `<label>` with its text, as
  `<input type="checkbox" name value>` whose `value` is the line `listTasks` reports, so a posted form's ticked lines go straight into `setTasks`;
  `disabled: true` writes `disabled`. Without `tasks` the output is unchanged. Your schema must allow `label`, and `name` and `value` on `input`.
- **`MARKDOWN_ELEMENTS` in `render/markdown` allows every element and attribute the default handlers write**, for spreading into
  `HtmlSchema.elements` beside your own `url` policy: tables with alignment, footnotes, `language-*` classes, `data-line`, the task `label` and
  `input`, and `rel` on links. It sends `href` and `src` through `schema.url`, carries no `patterns`, never allows `style`, and is frozen; replace a
  rule by its key to tighten it.
- **`markdown.css` in `ui/assets/css` styles `renderMarkdownHtml` output inside an element with the `markdown` class**, and nothing outside one:
  headings, lists, code, tables with their alignment, task boxes and their labels, and footnotes with a hidden heading. Every rule has zero
  specificity and sits in no layer, so an unlayered rule of yours with one class wins; colours, code font and radius are `--markdown-*` properties
  falling back to forge's theme. Import it after `tailwind.css`. Classes renamed through `classNames` lose their rules.
- **`continueList`, `wrapSelection` and `toggleTask` in `render/markdown` are editor commands for Enter, Mod-B/I/E/K and task boxes.** Each takes
  the text and selection and answers one `MarkdownEdit` — `from`, `to`, `insert` and `selection` — or `null`. Enter continues a list only at the
  end of an item, numbering on and keeping the bullet or delimiter, any `>` and indentation, and `[ ]` after a task; on an empty item it ends the
  list. Items come from forge's parser over the one block unit being edited, which `createMarkdownDraft` and `reviseMarkdownDraft` keep current, so
  a fence, a `* * *` rule or a `> - x` quote reads as the renderer reads it. `MARKDOWN_WRAP_KEYS` maps each shortcut's letter to its wrap.
- **`mountMarkdownTextarea` in `render/markdown/editor/textarea/client` gives plain textareas markdown keys, with no CodeMirror.** Mounted on a
  form or region, it serves every `textarea[data-markdown]` inside from one listener: Enter continues lists, Mod-B/I/E/K wrap the selection, and
  Mod-Enter calls `onSubmit`. It returns a disposer. Edits go through the browser's editing so undo takes them back, and a key is left alone while
  an input method composes, with Shift or Alt held, in a `readonly` textarea, or after another listener's `preventDefault()`.
- **`DeclaredGraph.modules` narrows a declared edge to named files of its target.** `validate-namespace-graph` fails an import from the source
  namespace, type-only included, that reaches any other file of the target, a narrowing `edges` does not declare, and a named file outside the
  target.
- **The markdown viewport continues lists on Enter and wraps the selection on Mod-B, Mod-I, Mod-E and Mod-K**, through `render/markdown`'s
  `continueList` and `wrapSelection`, so it reads lists and markers as the renderer does. Enter is a plain line break wherever no list continues;
  Mod-I replaces CodeMirror's select-parent-syntax binding. None of these keys edits in view mode or while an input method is composing.

### Changed

- **A task checkbox in the markdown viewport ticks a box only where `render/markdown`'s parser reads one**, through `toggleTask`, rather than
  wherever the text reads `[ ]`.
- **`warden/knowledge` reads a search term of three characters or fewer unstemmed, by prefix**, so `ios` reaches `ios` and no longer `io`. An
  index built by an earlier version is rebuilt on its next open. `documentFrequency` counts a term the way `coverage` reads it; the new
  `bridgeFrequency` counts a bridge term, and `UNSTEMMED_TOKENIZE` is the tokenizer a short term is read through.
- **`warden`'s Zed settings no longer route formatting to an oxfmt language server**, and its native downloads no longer fetch oxfmt or the
  TypeScript compiler.

### Fixed

- **`validate-docs` no longer reads a markdown link written inside a code span as a link**, so `` `[text](url)` `` reports no missing target.

---

## [0.6.2] — 2026-10-30

### Breaking Changes

- **`validate-dev-boundary` fails an app `imports` entry other than `#app/relax` that carries `forge-dev`**, with the finding on `package.json`.
  `cloudflareWorkerSteps` applies it and it cannot be opted out of; `#app/relax/*` counts as a second alias too. Move each relaxation onto the
  `#app/relax` pair, `src/app/relax.dev.ts` and `src/app/relax.strict.ts`, wrapping the dev export in `whenArmed` and annotating it `typeof` its
  strict twin, then delete the old entry.
- **The `release` tier is now `scheduled`, and `--tier release` is refused.** `GATE_TIERS` is `static`, `unit`, `runtime`, `scheduled`;
  `test:browser`, `test:browser:cross-engine`, `validate-dev-bundle` and `validate-changelog` default to `scheduled`. Rename the `verify:release`
  script to `verify:scheduled`, set `--tier scheduled` in `verify:cron`, and replace `{ tier: "release" }` with `{ tier: "scheduled" }`. The
  `forge release` command keeps its name and runs `verify:scheduled` before it tags. task-forge's cron has to look for `verify:scheduled`.

### Changed

- **`validate-dev-boundary` watches `package.json`**, so `--affected` and a `runtime` run re-judge the `imports` map when it changes.

### Changed

- **The radii derived from `--radius` offset it in rem, not px**, so they scale with the root font size as `--radius` does: `--radius-box` is
  `calc(var(--radius) + 0.375rem)`, `--radius-sm` to `--radius-xl` and `shape-compact.css` follow, and `shapeVars` writes the same. Every value
  is unchanged at a 16px root.

### Fixed

- **A generated scheme no longer pins control heights and radii in px.** Since 0.3.1, `schemeCss` appended a shape block whatever the dials, and
  `shapeVars` valued it in px. A scheme is imported after `theme-base.css`, so controls stopped scaling with the reader's root font size, and
  `--radius-field` and `--radius-box` stopped following `--radius`. `schemeCss` now emits the block only when a shape dial differs from the default
  shape, headed by `--radius`, and `shapeVars` writes control heights in rem and each radius as an offset from `--radius`. Regenerate a scheme
  made on any earlier release, and delete its shape block if you never moved a shape dial.
- **An icon-only `Dialog.Close` no longer has to squeeze its icon.** Since 0.6.0, `Dialog.Trigger`, `Dialog.Close`, `Drawer.Trigger`,
  `Drawer.Close`, `Popover.Trigger`, `Menu.Trigger` and a bare `Tooltip.Trigger` render the `sm` button box, whose `px-3` survives a caller's
  `size-*`: a `size-8` close leaves about 6px for a 16px icon. 0.6.0's Breaking Changes did not say so. Each now takes `shape`, as `Button` does,
  except `square`, which would drop the height; replace a `size-8` or `p-0` override with `shape='icon'` for a 32px square with no inline padding.

---

## [0.6.1] — 2026-10-30

### Breaking Changes

- **`validate-features` is gone, with `featuresStep`, `checkFeatures`, `FeaturesCheckConfig` and the preset's `features` option.** It ran the
  whole `unit` gate once per curated skeleton, and could not pass for an app with `design` set, since the skeleton is not a git work tree. To keep
  the import boundary reading `config/features.ts`, move the flag onto it: `importBoundary: { guarded, features: true }`.
- **The `deploy` tier is gone; its rows start at `release`.** `GATE_TIERS` is `static`, `unit`, `runtime`, `release`, and `--tier deploy` is
  refused. `test:browser`, `validate-dev-bundle` and `validate-changelog` now run at `release`. Delete the `verify:deploy` script, and point a
  tag's CI at `verify:release`.
- **Firefox and WebKit are no longer a gate row at any tier.** `browserSteps`, `isBrowserEngine` and `BrowserEngine` are removed, and
  `browserStep` takes no `projects`: it runs Chromium alone. The preset's `browser` option is a boolean; replace `browser: { engines }` with
  `browser: true`. Run the other engines through a cron table: add `config/cron.ts` default-exporting `[crossEngineStep()]` and a
  `"verify:cron": "forge verify --config config/cron.ts --tier release"` script.

### Added

- **`crossEngineStep()` runs Firefox and WebKit as one row, `test:browser:cross-engine`, behind the `playwright-compat` server.** It defaults to
  `release`, runs whole, and its `report.json` entry lists each failing spec with its engine. It belongs in a table other than `config/steps.ts`.
- **Forge's own `config/cron.ts` and `verify:cron`**, which replace the `test:browser:cross-engine` script. task-forge's cron runs
  `verify:release` and then `verify:cron` on each repository that declares both.
- **A table other than `config/steps.ts` leaves the verify receipt alone.** `forge verify --config config/cron.ts` neither records a green run
  nor clears a standing one, so a red cron run never makes `--reuse` re-run the gate. `GateCommandConfig.receipt: false` does the same for a
  table handed to `createGateCommand`.

---

## [0.6.0] — 2026-10-29

### Breaking Changes

- **The browser set leaves the `runtime` tier: `test:browser` runs from `deploy`.** A bare `verify` runs no browser spec; `verify:deploy` is the
  first tier with Chromium, and the other engines stay at `release`. The whole suite was the gate's slowest row, and narrowing it bought almost
  nothing because its reach was the Worker's whole import graph. A broken page is now caught by a nightly `verify:release` rather than at task
  close. No `config/steps.ts` change is needed: `cloudflareWorkerSteps` and `browserSteps` carry the new tier.
- **`browserStep` and `browserSteps` take no `narrow` or `widen`.** Nothing narrows a row that starts at `deploy`. Delete either option from the
  call.
- **`buildScale` and the `Dials` type are no longer exported from `@y-core/forge/ui/contracts/theme`.** `buildScale` measured unfloored chroma,
  so it disagreed by a byte with the hex a scheme file paints. Read `buildTheme(dials)[family][mode].solid` instead.
- **A mounted `Tabs` leaves an unselected panel `hidden="until-found"` with `tabindex="-1"`, not `hidden=""`**, and find-in-page or a fragment
  link into it selects its tab. A disabled tab's panel is `hidden=""`. `forge-ui.css` no longer sets `display: none` on an `until-found` panel,
  which kept find-in-page from revealing it; the panel is positioned out of flow and its padding, border and margin are zeroed instead, so the
  root's `gap` does not count it. Update a test that expects `hidden=""`.
- **`createFlash` takes `ring: KeyRingResolver<Bindings>` in place of a `KeyRing`**, resolved from each request's context as
  `createAnonymousSession`'s is. Build the flasher once at module scope: `createFlash({ ring: createKeyRingResolver<Env>((c) => …) })`, or pass
  `ring: () => ring` to keep a ring imported elsewhere.
- **`isBareSpecifier` is no longer exported from `@y-core/forge/tooling/gate`.** An `@import` id that starts with neither `.` nor `/`
  names a package; test that inline.
- **`createBoundControl` and `createBoundCompound` are no longer exported from `@y-core/forge/ui/controls`.** They were internal factories; the
  bound controls the barrel exports are the whole API.
- **`applyFormat` from `@y-core/forge/ui/contracts` leaves a value with more characters than the template has slots unchanged**, instead of
  returning its bare characters, and a letter or digit literal typed where the template has a slot, such as the `1` of `+1`, is kept as content.
  A separator is still removed wherever it is typed, so `123-4567` under `####-####` regroups as `1234-567`.
- **`Turnstile` reserves the widget's box on an inner `[data-ref="turnstile-frame"]` element**, so a `class` passed to `Turnstile` no longer sizes
  the reserved box.
- **`FormField` takes no `name`.** It never wired anything. Pass the `name` to `FormField.Label`, `.Description` and `.Error` and to the control's
  `field` descriptor, which derive the `id`, `for` and `aria-describedby`, and delete it from the root.
- **The bound `Input` from `@y-core/forge/ui/controls` no longer accepts `format`.** Passing both is a type error; a bound field's value is its
  signal's.
- **`Carousel` takes no `snap`.** It only stamped a `data-snap` that nothing read, so the slides never moved. Pass `snap` to each `Carousel.Item`
  and delete it from the root.
- **A control's `field` descriptor takes the error message as `error`, and no longer accepts `invalid`.** A non-blank `error` emits `aria-invalid`
  and adds the error id to `aria-describedby`; a blank one (`""`, whitespace only, an empty array) marks nothing, so the control never names a
  `FormField.Error` that rendered nothing. Replace `field={{ name, invalid: Boolean(error) }}` with `field={{ name, error }}`. `FormField`'s own
  `invalid` is unchanged.
- **`CheckboxGroup` and `RadioGroup` take the error message as `error`, and no longer accept `invalid`.** A non-blank `error` stamps `data-invalid`
  and adds the error id to the fieldset's `aria-describedby`; a blank one (`""`, whitespace only, an empty array) marks nothing, so the group never
  names a `.Error` that rendered nothing. Replace `invalid={Boolean(error)}` on the root with `error={error}`. An `.Item`'s own `invalid` is
  unchanged.
- **The chrome `Toolbar` no longer adds an `active` class to an action whose `active` is set.** The item is marked by `aria-pressed` and
  `data-pressed`, which forge now paints. Move any `.active` rule of your own to `[data-pressed]`.
- **`Tooltip`, `Popover` and `Menu` render their roots and panels as `<span>`, and `Menu.GroupLabel` as `<span>`, instead of `<div>`**, so one
  placed inside a `<p>` no longer splits the paragraph. A selector of yours that names the tag, such as `div[data-slot="menu"]`, stops matching;
  key it on `[data-slot]` alone.
- **An `alert` `Dialog` closes on Escape alone, and a backdrop click no longer closes it.** It renders `closedby="closerequest"`, following APG's
  alert dialog.
- **`mountTabs` reads the arrow-key axis from the tablist's `aria-orientation`**, and no longer from the root's `data-orientation`. Hand-written
  `Tabs` markup must set `aria-orientation="vertical"` on the `role="tablist"` element for ArrowUp and ArrowDown to move between vertical tabs.
  Markup that `Tabs` renders already does this.
- **`Menu.Group` renders `<span role="group">` and `Menu.Separator` renders `<span role="separator">`, instead of `<fieldset>` and `<hr>`**, so a
  grouped or separated menu inside a `<p>` no longer splits the paragraph. A selector of yours on `fieldset` or `hr` inside a menu stops
  matching; use `[data-slot~="menu-group"]` or `[data-slot~="menu-separator"]`. `MENU_GROUP_SELECTOR` no longer matches `fieldset`.
  `Menu.Group`'s `disabled` still disables its rows: it sets `aria-disabled` on the group and passes `disabled` to each `Menu.Item`,
  `.CheckboxItem`, `.RadioItem` and `.SubmenuTrigger` that leaves its own unset. A `Menu.LinkItem` is not disabled by its group.
- **`bindAttr` and `bindAttrAttr` refuse `hx-vals`, `hx-headers`, `hx-confirm`, `hx-trigger`, `hx-config` and every `hx-status:*` rule**, in
  the `hx-` and `data-hx-` spellings and with a `:inherited` or `:append` suffix, because htmx evaluates their values as script or swap
  configuration. `bindAttrAttr` throws on one and `bindAttr` warns and
  skips it. Write these attributes in markup, or bind a signal to an attribute htmx does not evaluate.
- **A custom `--command` runs the handler of the scope holding its `commandfor` target**, with `el` still the invoker. Before, the handler was
  looked up from the invoker, so an invoker inside one scope that names an element in another now runs the other scope's handler.
- **`splitLightDark` is no longer exported from `@y-core/forge/tooling/gate`.** Import it from `@y-core/forge/ui/contracts/theme`, beside
  `lightDark`, which is now its only home.
- **`FOUC_SCRIPT` has changed.** A CSP that lists its hash in `script-src` must list the new one; compute it from the exported constant.
- **`Dialog.Trigger`, `Dialog.Close`, `Drawer.Trigger`, `Drawer.Close`, `Popover.Trigger`, `Menu.Trigger` and a bare `Tooltip.Trigger`
  render the `sm` button box**: a control height, padding, a transparent border and the focus ring, where they used to render an unstyled button
  24px tall. Your `class` is merged over it, so your padding still wins while the height holds the 28px Floor. A trigger you styled as a link or
  sized below 28px renders taller; restyle it through `class`.
- **A chrome `Toolbar` flyout is built from `Popover`'s parts, and its `data-side` names the side the panel opens on**, no longer the rail's
  edge: a `left` rail's flyout carries `data-side="right"`. A stylesheet of yours keyed on the old value must swap it for its opposite. The flyout
  root is a `<span>` whose `data-slot` also holds `popover`; the panel's holds `popover-content` and the panel carries `data-scope="popover"` and
  `data-align="start"`; the trigger's holds `popover-trigger`. A selector naming `div[data-slot~="toolbar-popover"]` stops matching; key it on
  `[data-slot]` alone.
- **A `Navbar`'s position classes are on its outermost `<div data-scope="navbar">`**; a `class` passed to `Navbar` no longer changes where it
  sticks.
- **`Toolbar.Input` takes a `size` of `sm`, `md` or `lg`** (default `sm`, matching the toolbar's buttons) in place of the native numeric `size`
  attribute; set a width with `class` instead.
- **A Firefox or WebKit row from `browserSteps` probes `PLAYWRIGHT_COMPAT_WS_ENDPOINT`**, devctl's `playwright-compat` server, instead of
  `PW_TEST_CONNECT_WS_ENDPOINT`, and fails naming it when unset or unreachable. An app listing those engines points its `firefox` and `webkit`
  projects there through `use.connectOptions`, as the `tooling/gate` README shows.
- **`browserStep` refuses `projects` that run on different Playwright servers**, such as `["chromium", "firefox"]`. Give each engine its own row
  with `browserSteps`.
- **`data-state` is a state attribute, not a presentational one.** `STATE_ATTRS.state` and `stateAttrs({ state })` replace
  `PRESENTATION_ATTRS.state` and `presentationAttrs({ state })`, and an empty `state` now emits nothing.
- **`RULE_ENFORCER` in `@y-core/forge/tooling/lint` maps each rule to a list of enforcers** instead of one, and `RuleEnforcer` gains
  `"faded-text"`. `forge-ui-contrast-floor` lists `["contrast", "faded-text"]`. Read `RULE_ENFORCER[id].includes("lint")` where you compared
  `RULE_ENFORCER[id] === "lint"`. Its value type excludes `"gate"`, which only a `MODERN_CSS_RULES` row carries, so routing a corpus rule to
  the gate no longer compiles.
- **An unselected `Tabs.Content` renders `hidden="until-found"` instead of a bare `hidden`.** This shipped in 0.5.15, whose section does not
  record it. With no script, a find-in-page match inside an unselected panel reveals it, in an engine that implements `until-found`. A test of
  server-rendered markup that expects `hidden=""` must expect `hidden="until-found"`, except on a `Tabs.Content` given `disabled`.

### Added

- **`validate-modern-css` warns on geometry keyed on `:popover-open` or `[open]`** (`forge-ui-platform-exit-geometry`). Since 0.5.15 an overlay
  stays painted through its exit fade after the open state ends, so a `width`, `inset`, `padding` or `transform` declared there collapses mid-exit.
  Move it to the base selector and key only `opacity`, `overlay` and `display` on the open state. A property the stylesheet transitions is not
  reported.
- **`forge verify --report <dir>`** writes `report.json` — tier, `HEAD`, tree, start time, duration, verdict, and each step's status, duration
  and log — and every step's whole log into `<dir>`, whatever the verdict. A browser row also lists its failing tests by engine, spec, title and
  first error line, read from Playwright's JSON reporter; a run that never reached a test is `setup` rather than `failed`. The types are
  `GateRunReport`, `StepReport`, `StepStatus`, `TestFailure` and `StepResults` from `@y-core/forge/tooling/gate`.
- **`bun run verify:deploy`** in forge's own scripts, the tier the canon names.
- **`RULE_ENFORCER` routes `forge-ui-hit-target` to a new `"browser"` enforcer**, in `@y-core/forge/tooling/lint`, and `RuleId` and
  `RuleEnforcer` gain the matching members. Forge's browser set now measures every published `ui/core` and `ui/chrome` pointer target against the
  absolute 28px Floor, under both the default shape and `shape-compact.css`.
- **`NavbarAction` and `MenuItemAttrs` types in `@y-core/forge/ui/contracts`**; `menuItemAttrs` returns `MenuItemAttrs`.
- **A sticky top `Navbar` reserves its height as `scroll-padding-top`**; `--forge-navbar-height` sizes the bar and the reserve.
- **`toneSurface` in `@y-core/forge/ui/core`** — `toneVariants`' paint without the hover fill, for a static toned panel.
- **`fadedTextStep`, `checkFadedText` and `fadedText` in `@y-core/forge/tooling/gate`.** The `validate-faded-text` row fails a fade below full
  strength — an `opacity-*` or a text colour's `/alpha` modifier on a class string, or either in a stylesheet's `@apply` — unless a disabled state
  or an audited alpha pair holds it. Its config type is `FadedTextCheckConfig`.
- **`crossEngineTagsStep` and `checkCrossEngineTags` in `@y-core/forge/tooling/gate`.** The `validate-cross-engine-tags` row fails an untagged
  top-level browser spec block that reads an engine-computed value, and `@cross-engine` spelled anywhere but a top-level block's
  `{ tag: "@cross-engine" }`. The parts are exported too: `validateCrossEngineTags` judges one spec, `findCrossEngineUnits` and
  `findEngineReaders` read its blocks and engine reads, `resolveFixtureReaders` follows a `*.fixture.ts` import, and the types are
  `CrossEngineTagsCheckConfig` and `CrossEngineUnit`.
- **`Tabs.Content` takes `disabled`**, rendering `hidden=""` so find-in-page cannot reveal a disabled tab's panel before `mountTabs` runs. Pair it
  with the `disabled` on that panel's `Tabs.Tab`.
- **`findStylesheetComments` in `@y-core/forge/tooling/gate`** returns every block comment in a stylesheet with its opening line.
- **`FILTER_SCOPE`, `OTP_INPUT_SCOPE` and `OTP_LENGTH_ATTR` in `@y-core/forge/ui/contracts`**, the scope names `Filter` and `OtpInput` stamp and
  the attribute carrying an OTP field's length.
- **JSX intrinsic elements type 13 more ARIA 1.2 attributes**, among them `aria-roledescription`, `aria-pressed`, `aria-modal` and `aria-sort`,
  so a value of the wrong type is a compile error instead of passing unchecked.
- **`forge/a11y-state-attrs-source` (`forge-ui-a11y-state-attrs-source`) reports a Tailwind variant that styles from an `aria-*` state
  `STATE_ATTRS` gives a `data-*` hook**, such as `aria-selected:` or `aria-[checked]:`. `MENU_ITEM_CLASS` now reserves the checkable row's gutter
  by role.
- **`Drawer` takes `alert` and `described` and has a `.Description`**, as `Dialog` does.
- **JSX types accept `hidden="until-found"`, and the renderer emits it as written on any element**; `hidden={true}` still renders a bare
  `hidden`. Since 0.5.15, unrecorded there.
- **`BrowserEngine`, `isBrowserEngine` and `StepReach` are exported from `@y-core/forge/tooling/gate`.** Since 0.5.15, unrecorded there.
- **`@y-core/forge/relax` arms an app's own development relaxation.** It publishes `isDevBuildArmed` and `whenArmed`, so a dev module is
  `whenArmed(isDevBuildArmed, relaxed, strict)` and no longer redeclares `__FORGE_DEV__`. It resolves under `forge cf dev` and in Bun, and a Worker
  built without `forge-dev` fails to resolve it. Put an app's relaxations on one `#app/relax` pair (`src/app/relax.dev.ts` /
  `src/app/relax.strict.ts`); see `src/relax/README.md`.

### Changed

- **`@y-core/forge/auth/client` imports `@y-core/forge/ui/core/client`**, so the turnstile scope no longer needs a separate import.
- **`forge-ui-a11y-one-live-region` reports an `<output>` that states neither `aria-live` nor `role`**, since it is an implicit `role="status"`
  live region. Give a readout `aria-live="off"`, or speak through `announce()`. **`forge-ui-a11y-live-politeness` accepts `aria-live="off"`**, which
  it used to report.
- **A contrast pair's foreground may carry an `alpha`.** The contrast check measures it composited over the background, using `compositeOver` from
  `@y-core/forge/tooling/gate`, and reports a translucent background as unresolved.
- **`Carousel` and `Carousel.Item` take their `carousel` and `slide` role descriptions from `LABEL_DEFAULTS`** as `carouselRoleDescription` and
  `carouselSlideRoleDescription`, so a catalogue typed `Record<keyof typeof LABEL_DEFAULTS, string>` needs both keys.
- **`Dock` takes a fixed height per `size`** (3rem, 3.5rem, 4.5rem, plus the safe-area inset) instead of growing with its content, so the page can
  reserve exactly that height.
- **`forge-ui-focus-ring` and the other class rules judge a module-scope `*_CLASS` or `*_CLASSES` string where it is declared**, and follow a
  chain of same-file constants to the class list it names. A class constant that suppresses the outline with no ring is reported even when nothing
  in its own file uses it.
- **Hovering a `Toast` or `Alert` dismiss draws a 1px outline in the glyph's colour.** There is no background tint, so the glyph's contrast is the
  same hovered as at rest.
- **The `Navbar` drawer opens and closes on Drawer's `--forge-motion-enter` / `--forge-motion-exit`**, and fades in place under reduced motion
  instead of snapping.
- **`Navbar` renders `data-side` with its placement on its `<details>`.**
- **`NumberField`'s steppers take a `size` and are as tall as an input of that size**: a default stepper is now 40px rather than 32px.
- **`Toggle` and `Toolbar.Input` use `Button`'s padding scale**: padding follows the size (12/16/24px). A `Toggle` label no longer wraps, and its
  colour changes transition.
- **`Stack`'s back layers no longer fade, and the `Navbar` menu chevron paints at full strength.**
- **The comment budget reports a count with up to three words before its noun**, such as "the four shipped schemes", and a comma after the noun no
  longer counts as the start of an enumeration.
- **`forge-ui-platform-accent-color` in `validate-modern-css` reports an `<input type={…}>` whose binding is typed as `"checkbox"` or `"radio"`**,
  such as a component factory's parameter, so a hand-styled checkable built through one is reported like a literal `type="checkbox"`, and a braced
  string literal such as `type={"checkbox"}`.
- **`schemeCss` emits no header comment beyond its `modern-css-allow` waiver**, the form forge's own scheme files take, so a generated scheme
  passes forge's stylesheet comment budget. The dial values a file was made from travel in the `dialQuery` link instead.
- **The default accent is desaturated.** `theme-neutral.css` declares the accent ramp at chroma 0.115 instead of 0.195, so the default
  `--primary` paints `#4b65ab` in light and `#4861a7` in dark instead of `#375bd7` and `#3457d3`, and the accent chroma dial's fallback is 115.
  To keep the old blue, generate a scheme at `accentChroma` 195 or re-declare `--primary`.
- **`mountTabs` hides every panel its selected tab does not name when it mounts.** A panel that a fragment link or find-in-page revealed before
  the controller ran is hidden again, so the server's selection is what shows. Since 0.5.15, unrecorded there.

### Fixed

- **A `watches` glob whose directory exists but holds no matching file yet no longer fails the gate.** A glob is stale only when its literal
  directory is gone, so a markdown source such as `src` with no `.md` in it passes, and a renamed `docs/` is still refused.
- **`buildTheme`'s `solid` hex is the colour its `oklch()` paints, at every dial.** Each step's chroma is cut toward zero to the places
  `schemeCss` prints rather than rounded, and `solid` is measured from that printed coordinate, so the live readout and swatches no longer differ
  from the pasted file by a byte. A generated chroma figure can print up to 0.0001 lower than before; `theme-neutral.css` is unchanged.
- **A `--forge-navbar-height` under 1.75rem no longer shrinks a `Navbar` below the 28px Floor.** The bar's row, its drawer toggle, the
  panel's clearance and the scroll-padding reserve hold at 1.75rem.
- **Every flash call in one request reaches the next page, including calls made together.** `createFlash` merges them into one `Set-Cookie` in call order, dropping the oldest
  messages past 4096 bytes; before, the browser kept only the last.
- **`Input`'s `format` no longer deletes a digit literal's digit from the value.** With `format='+1 (###) ###-####'`, `4155551212` now groups as
  `+1 (415) 555-1212` instead of `+1 (455) 552-2`.
- **A form control under `Tooltip.Trigger asChild` or `Toolbar.Button asChild` keeps its own `type`.** Switch, Toggle, Slider, Input,
  CheckboxGroup.Item and RadioGroup.Item no longer render `type="button"`.
- **`<Button asChild disabled>` or `loading` onto a link component is inert.** A router `Link` carrying an `href` renders `aria-disabled="true"`
  with no `href`, instead of a live `<a href disabled>`.
- **`Turnstile` recognises a form submitted through `hx-action`.** In submit mode the press is held for the challenge, and the widget resets after
  a submission and clears the form after a 2xx, as it does for a verb attribute.
- **A second reveal of `Turnstile`'s fallback message is announced again**, after a retry or a swap, rather than only the first time.
- **A revealed `Turnstile` fallback no longer overlaps the control below the widget.** The messages render below the widget's frame, outside it.
- **`Filter`'s `×` empties the group even when the server checked a chip, and every chip stays reachable by arrow keys**; the clear needs
  `@y-core/forge/ui/core/client`.
- **`OtpInput` accepts a code pasted with spaces or dashes.** It no longer renders `pattern` or `maxlength`. With `ui/core/client` imported, the
  field keeps the first `length` digits as they are typed or pasted, and without it the code posts as typed for `formDigits()` to reduce.
- **`Field` names the control it wraps.** A `Select`, `Slider`, `Switch` or `Input` carrying an `id` or a `field` is labelled by the caption
  through `aria-labelledby`; before, it had no accessible name.
- **A `CheckboxGroup.Item` or `RadioGroup.Item` whose `value` is `error` or `description` renders no `id`**, rather than one equal to the group's
  error or description id.
- **A vertical `FormField` no longer overrides its children's widths.** A `Select class='w-40'` renders 160px wide, and `FormField.Label` is as wide
  as its text.
- **Picking the `"false"` item of a `RadioGroup` or `ToggleGroup` bound to a boolean signal sets the signal `false`**; before, it stayed `true`
  while the screen showed the other choice.
- **`bindControls` repaints every bound control after a form reset the reader clicks, and after resetting a form the root wraps**, so the controls
  and their signals agree; before, only a scripted reset of a form around the root repainted.
- **A bound `Slider`'s `<output>` follows a signal write**, rather than keeping the value it last showed.
- **`bindAttr` writes a boolean bound to an `aria-*` attribute as `"true"` or `"false"`**, rather than removing it or writing `""`, so a bound
  `aria-disabled` now blocks the click it should.
- **`Slider`'s `output` readout is no longer a second live region.** The `<output>` carries `aria-live="off"`, so the value is read from the range
  input and no longer announced on every step beside `<Announcer />`.
- **The `Toast` and `Alert` dismiss buttons paint at full strength.** The × and its focus ring were drawn at half opacity, about 2.5:1 on the light
  soft tones; they now take the panel's own text colour. `Alert`'s dismiss is a 32×32 target, and a dismissible `Alert` reserves `pe-10` to clear
  it.
- **`FormField.Error` renders nothing when its message is blank** (no children, `""`, an empty array or whitespace only) rather than an empty
  paragraph carrying the field's error id. `CheckboxGroup.Error` and `RadioGroup.Error` behave the same.
- **A control focused beneath the `Dock` now scrolls clear of it.** While the bar shows, the page reserves its height as `scroll-padding-bottom` on
  `<html>` and `padding-bottom` on `<body>`, and gives it back above `hideAbove`. A `pb-*` utility on your `<body>` replaces that padding.
- **A caller's `aria-describedby` no longer replaces the ids forge derives.** `Tooltip.Trigger` (plain and `asChild`), the `CheckboxGroup` and
  `RadioGroup` roots and `Dialog` now merge it into one list, the caller's ids first and each id once, so the tooltip, the group's error and the
  dialog's description stay announced. An empty or whitespace-only `aria-describedby` on one of them that leaves nothing behind is omitted rather
  than rendered as `""`. `fieldDescribedBy` and `fieldControlProps` also drop an id the caller repeats, and a field control (`Input`, `Select`,
  `Textarea` and the rest built on `fieldControlProps`) omits a blank `aria-describedby` the same way.
- **A caller's `aria-labelledby` no longer replaces the id forge derives.** `Dialog`, `Drawer`, a triggered `Menu.Popup` and `Tabs.Content` merge
  it the same way, the caller's ids first, so the dialog's title, the menu's trigger and the panel's tab still name them.
- **`asChild` on `Button`, `Link`, `Breadcrumbs`, `Pagination`, `Toolbar` and `Tooltip.Trigger` keeps the child's own `aria-describedby` /
  `aria-labelledby`** and lists the compound's ids after it, instead of replacing it.
- **The selected `Tabs.Tab` is marked by more than colour.** It draws a 2px bottom rule in its own text colour, clearing 3:1 against its fill and
  the page in both themes, and under forced colors that rule is `CanvasText` while an unselected tab draws none. Before, its only cue was a 1.08:1
  fill, and in High Contrast every tab looked the same. Every tab is 2px taller, so selecting one never shifts the row.
- **Without script, revealing another `Tabs.Content` by its fragment or by find-in-page hides the server-selected panel**, and its tab drops the
  selected fill, text colour and bar, under forced colors too; `aria-selected` is unchanged until `mountTabs` runs. A caller's override of the
  selected fill now needs `data-selected:not-tabs-revealed:`, because an `aria-selected:` class no longer replaces `Tabs.Tab`'s own. Each set
  reacts only to its own panels — a `Tabs.Content` directly inside `Tabs`, a `Tabs.Tab` directly inside `Tabs.List` — so revealing a nested set's
  panel no longer hides the outer panel that holds it, and following an outer tab no longer hides the inner set's selected panel.
- **A focused menu row draws forge's focus ring.** `Menu.Item`, `.CheckboxItem`, `.RadioItem`, `.LinkItem`, `.SubmenuTrigger` and any row
  wearing `MENU_ITEM_CLASS` show a 2px ring inside the row. Before, focus was only a 1.1:1 tint.
- **A checked `Menu.CheckboxItem` or `Menu.RadioItem` shows a tick.** Every checkable row keeps room for it, so checking a row never moves its
  label. The tick is drawn in the row's text colour and stays visible under forced colors. Before, checked and unchecked rows looked the same.
- **A pressed `Toolbar.Button` or `Toolbar.Link` draws a 2px bar along its bottom edge in its text colour.** Under forced colors it paints
  `Highlight`, with a `CanvasText` focus outline outside it. Only an item given `pressed` carries the cue. Before, pressed and unpressed items were
  identical.
- **The current link in a `Navbar` dropdown, and any `Menu.LinkItem` with `aria-current`, is set semibold on the accent fill**, as the bar's own
  links are.
- **`Alert.Description` and `Toast.Description` paint at full strength**, clearing 4.5:1 on every soft tone in both themes. At 90% opacity the
  light secondary tone measured about 4.2:1.
- **Opening a `Navbar` drawer always moves focus into the panel.** `mountNavDrawer` timed its wait from the panel, which has no transition, rather
  than from `::details-content`, so focus sometimes stayed on the summary.
- **An arrow key pressed on a control that is not one of a composite's items reaches that control.** A `<select>` or radio inside an open
  `Toolbar` flyout keeps its own arrow keys; before, the toolbar swallowed them and moved focus to a rail button.
- **Disabling the item that holds a composite's tab stop at runtime moves the tab stop to the next enabled item.** Before, Tab skipped the
  composite.
- **A `Menu` whose first item is hidden opens with focus on the first visible item.** Before, focus stayed on the trigger and ArrowDown did
  nothing.
- **A popup opened by `openPopoverAt` is anchored to its trigger again the next time the trigger opens it.** `openPopoverAt` removes the
  `data-coords` it added once the popup has closed, and keeps one set in markup. Before, every later trigger open landed at the viewport's top-left
  corner.
- **A context menu that `flip` or the viewport clamp moved grows from the corner nearest the pointer**, rather than always from its top-left.
- **Selecting a tab leaves a nested `Tabs` alone, and checking a radio row leaves a submenu's radios alone.** Before, the outer set deselected
  every inner tab and hid its panel, and the parent menu unchecked the submenu's choice.
- **A composite revealed after focus moved into it keeps its tab stop on the focused item.** Before, a `Menu` whose `toggle` handler focused a row
  reset the stop to the first row once shown, so the next arrow key started from there.
- **`mountNavDrawer`'s default panel is the first child of the disclosure holding a focusable control**, skipping the `<summary>` and a
  `navbar-backdrop` slot. Before, an unmarked backdrop placed before the panel was taken for it, and Tab cycled on the summary alone. It now warns
  when no panel with a focusable control resolves.
- **A non-modal `open` `Dialog` or `Drawer` stays open on an outside click and on Escape.** Before, clicking a nearby input or pressing Escape
  anywhere closed it; a modal open still light-dismisses.
- **A busy trigger under `Tooltip.Trigger` shows its tooltip on hover**, as a disabled one does. Before, `state-busy` blocked the pointer events
  that open it.
- **An open trigger is highlighted over its own utilities.** A `Toolbar` flyout trigger and a `Menu.SubmenuTrigger` paint the open state while
  their panel is open, where their own transparent fill used to win.
- **A compound root's `type`, `orientation` and `size` now reach its parts.** These props are fill-ins only: a prop set on the part itself
  still wins. The same holds for the bound `ToggleGroup` and `RadioGroup` from `@y-core/forge/ui/controls`.
  - `ToggleGroup type='multiple'` renders checkboxes. Before, it rendered radios.
  - `Tabs orientation='vertical'` renders a vertical `Tabs.List`, and ArrowDown moves the selection. The selected tab draws its cue on the
    inline-end side.
  - A vertical `Toolbar`'s `.Separator` runs across the toolbar. Before, it ran along it.
  - `RadioGroup`'s `size` sizes its items.
- **`CheckboxGroup`'s `size` sizes its items**, and the bound `CheckboxGroup` from `@y-core/forge/ui/controls` does the same. Before, a root
  `size` never reached them.
- **On WebKit, a `Filter` chip or single-select `ToggleGroup` chip reached by an arrow key shows the focus ring.** WebKit does not count that
  focus as `:focus-visible`, so the chip used to show none.
- **On Firefox, closing a `Navbar` drawer with Escape returns focus to its toggle.** Before, focus sometimes landed on `<body>`. A click on the
  backdrop also returns focus to the toggle.
- **A `computed` created in a scope's `setup` is released when the scope is disposed**, as an effect already was, and keeps its last value from
  then on. Before, every swapped-out island left its computeds subscribed to any signal that outlived it.
- **An htmx swap no longer copies a `style` attribute your script wrote onto the new element**, which raised a CSP `style-src-attr` violation on
  every swap. A morph never applies or removes a `style` attribute, so a style your script wrote survives it.
- **`Turnstile` counts `hx-get` and `hx-query` as an htmx submission**, in the plain and `data-hx-` spellings, as htmx 4 does. A form using one
  is held in submit mode and reset after its submission, and no longer warns that it has no htmx submission. A GET form carries the token in its
  URL.
- **An outer `Tabs` drives its own tablist when a nested `Tabs`' tablist comes first in the document.** Before, it mounted on the nested one and
  drove the inner set.
- **A custom `--command` from an invoker outside every scope reaches its target's handler**, so a `Toolbar` action with `dispatch: "command"` placed
  outside the scope it names now runs. Before, it ran nothing.
- **`change`, `submit`, `reset` and a custom `command` fired inside an open shadow root reach the scope's handler.** These events never leave the
  shadow tree, so the document's listener never saw them. `resume()` now also listens inside every open shadow root it finds; call
  `resume(shadowRoot)` for one attached later. `bindControls` likewise reads a `change` and repaints on a `reset` inside the open shadow roots under
  its root when it mounts.
- **`resume()` sweeps detached scopes once per call**, rather than once for every scope it resumes, so boot no longer slows with the square of
  the number of scopes.
- **An effect that reads `isDark` before `resume()` re-runs when a theme scope resumes and whenever the theme changes.** Before, it recorded `false`
  and never ran again.
- **A stored theme other than `light`, `dark` or `system` is read as `system`**, by `FOUC_SCRIPT` and by `ThemeToggle`, so the toggle keeps its icon
  and accessible name. Storage that throws on read or write, or is full, no longer breaks the toggle, and `FOUC_SCRIPT` no longer throws in a
  realm without `matchMedia`.
- **`bindAttr` writes a boolean bound to `draggable`, `contenteditable` or `spellcheck` as `"true"` or `"false"`**, as the renderer does. Before,
  `true` wrote `""`, which leaves `draggable` in its default state rather than on.
- **Security: `bindAttr` removes `hx-action`, `hx-get`, `hx-post`, `hx-put`, `hx-patch`, `hx-delete` or `hx-query` while its bound value is a
  `js:` or `javascript:` URL**, and warns once, so htmx sends nothing; a later safe value writes it back. This covers the `data-hx-` spelling, any
  `:inherited` or `:append` suffix and any case. Before, htmx ran the bound value as script on the next request. Values the renderer emits are
  unchanged.
- **A closed `Menu` adds no document listeners and starts no roving-focus observers.** Both start on the first open, and the document listeners
  are removed on close, so a click no longer costs a query per menu on the page.
- **A popover's open state reaches only the invokers whose `aria-controls` names it**, found by one lookup rather than a scan of every
  `[aria-controls]` on the page.
- **A `ui/core` `Input` given `data-field` by hand and a `format` renders its value raw**, so it no longer regroups and then ungroups as the
  binding mounts. It keeps `data-format`, and the client still warns once that format and bind do not compose.
- **`translate={false}` renders `translate="no"`, and `true` renders `"yes"`; `autocapitalize` takes a boolean as `"on"` or `"off"`.** Before,
  `false` dropped the attribute. `bindAttr` writes both the same way, and both props accept a boolean.
- **`cn` keeps utilities that set different properties.** `space-x-4` with `space-x-reverse`, `border-dashed` with `divide-solid`,
  `outline-offset-2` with `outline-hidden`, and `bg-background` with an arbitrary gradient, `bg-[image:…]`, `bg-[size:…]` or `bg-[position:…]`
  now all survive a merge. A bare integer width that Tailwind accepts but does not list, such as `border-3`, `ring-3`, `outline-3`,
  `decoration-4` or `stroke-4`, replaces the root's width and no longer its colour. Before, `cn` dropped one class of each pair.
- **`buildCursors` bakes a token written `light-dark(a, b)`**, taking `b` for a theme whose stylesheet declares `color-scheme: dark` and `a` for
  every other. Before, it threw. A cursor SVG containing a nested `<svg>` is no longer cut short at the inner `</svg>`.
- **Sprite icons no longer break or recolour one another.** The sprite builder prefixes every id inside an icon with the icon's symbol id and
  rewrites the references to it, so two icons that both declare `id="grad"` keep their own gradients. It also reads the `viewBox` and the
  presentation attributes from the root `<svg>`, in either quote style, rather than from the first match in the file, and keeps the content after
  a nested `</svg>`.
- **Security: the sprite and cursor SVG sanitizer writes a `<`, a `>` or a bare `&` in text as `&lt;`, `&gt;` or `&amp;`**, so a stray `<` beside
  an element it drops can no longer join the following text into a live tag such as `<img onerror>`. This flaw predates this release cycle.
- **`Table`'s `zebra` stripes skip a selected row and a toned row**, so neither is hidden under the stripe. Under `pinRows` the scroll wrapper
  takes its parent's `max-height`, so the header sticks inside a parent of bounded height; before, it scrolled away.
- **`Button shape="square"` renders square**, as wide as its container and as tall as it is wide. Before, it kept the control height.
- **`Meter` paints the region HTML's own `<meter>` reports.** Some combinations change colour: a `value` at `max` with no thresholds is now
  optimum rather than suboptimum, and where `optimum` lies outside `low`..`high`, a `value` on the far threshold is suboptimum, as Chromium and
  WebKit paint it.
- **A disabled `Select` is dimmed once, to half opacity**, matching a disabled `Input`. Before, it was dimmed twice.
- **`Indicator` placements mirror in a right-to-left context.** Before, every placement sat about one item width off.
- **A bare `Switch` in a vertical `FormField` keeps its own width**, so its click target no longer spans the row.
- **A chrome `Toolbar` flyout trigger is the same 40px as the rail's actions**, where it rendered 32px, and the flyout opens 0.375rem from the
  rail. **The flyout's accessible name is its label alone**; a `titleAction` no longer joins it, as in "Layers Add layer". **A toolbar action given
  a `data-slot` in `data` keeps `toolbar-action` beside it**, where the caller's value used to replace it.
- **`Breadcrumbs.Link` is a control-height target**, 32px tall, or 28px under `shape-compact.css`, where it was the 20px text line. A trail row grows
  to match.
- **A small `OtpInput` is a 32px hit target**, or 28px under `shape-compact.css`. The editor now reaches over the frame's border, where it sat
  inside it and lost two border widths at every size.
- **`CheckboxGroup.Item`, `RadioGroup.Item` and `Switch` clear the 28px Floor**: the label is at least the `sm` control height (32px, or 28px
  under `shape-compact.css`), and a Switch with no label text is that wide as well. The track is unchanged. A vertical group's items now sit with
  no gap between their taller rows.
- **`Alert`, `Toast`, `Badge` and a toned `Table` row no longer recolour on hover.** They took the hover fill meant for a toned button, which read as
  a button and, on a light solid primary panel, dropped the dismiss glyph to 4.28:1. `toneVariants` keeps its hover fill.
- **`Navbar` with `placement` `top` or `bottom` now sticks to its edge.**
- **A bottom `Navbar` reserves its height at the foot of the page**, and beside a `Dock` the two reserves add up instead of one replacing the
  other.
- **A `left` or `right` `Navbar` on a phone reserves its height at the edge it pins to**, so a focused control scrolls clear of it. Below `md` it
  sits on the top or bottom edge and is sized from `--forge-navbar-height`; at `md` and up it is a column and reserves nothing.
- **An open `Navbar` drawer's first and last links are clear of its toggle on a phone.** The toggle used to cover the edge of the link nearest the
  bar, so a tap there closed the drawer. The toggle now fills the bar's `--forge-navbar-height` row, and the panel starts below it, or ends above
  it on a bottom bar.
- **A `collapsible="always"` left or right `Navbar` rail opened as a drawer on a phone no longer hides its first link under the toggle.** Below
  `md` the rail's toggle is `--forge-navbar-height` tall, and the open panel starts below it; at `md` and up the toggle is unchanged.
- **`Card`, `Dialog`, `Popover.Content`, `Menu.Popup`, the chrome `Toolbar` flyout, the `NumberField` steppers, `Toolbar.Input` and the
  `CheckboxGroup` / `RadioGroup` boxes follow `--border-width`** instead of staying 1px under a shape that thickens borders. `Toolbar.Input` is the
  toolbar's 32px control height rather than 30px.
- **The testing canon names Chromium as the browser set's engine and Firefox and WebKit as opt-in sign-off.** The apps `TESTING.md` §6e and
  `CONFIG_BASELINE.md` said every spec runs on every engine at release, while `cloudflareWorkerSteps({ browser: true })` emits Chromium alone.
  `CONFIG_BASELINE.md`'s `test:browser` script now matches `browserStep`'s argv.
- **`ToggleGroup`'s first item follows `--border-width` on its leading edge**, where it stayed 1px under a shape that thickens borders.
- **A bottom `Navbar`, a `right` one on a phone, and a `side="bottom"` `Drawer` panel rest on top of a showing `Dock`** instead of under it.
- **An `OtpInput` paints its cell rules on Firefox**, where the frame showed its border and no rule between the cells.
- **`validate-design` compiles a `tsx` fence against the step tsconfig's ambient `*.d.ts` files**, so a fence naming a workerd global such as
  `ExecutionContext` is checked against its declaration, and a compiler diagnostic outside a fence now fails the check instead of being dropped.
- **A busy `CheckboxGroup` or `RadioGroup` root emits `aria-busy="true"` beside `data-busy`, and an invalid `RadioGroup` root emits
  `aria-invalid="true"`**, as ARIA 1.2 allows on those roles. A `CheckboxGroup` root still marks invalidity with `data-invalid` alone, because ARIA
  1.2 deprecates `aria-invalid` on the `group` role.
- **In an engine without `popover="hint"`, a `Tooltip` closes on Escape and on a press outside it, and opening one closes any other open
  tip.** Since 0.5.15, unrecorded there.
- **`Popover`, `Menu` and `Toolbar` flyout panels anchor to their trigger in an engine whose `position-anchor` initial value is `normal`**,
  because the rule now names `position-anchor: auto`. Since 0.5.15, unrecorded there.
- **A focused `focus-ring` element shows an indicator in forced-colors mode.** It draws a transparent 2px outline beside the inset ring, which is
  a box shadow and does not render there. Since 0.5.15, unrecorded there.
- **In forced-colors mode, forge's system-colour rules for `CheckboxGroup`, `RadioGroup`, `Switch`, `Toggle`, `ToggleGroup`, `Filter`, `Slider`
  and `Table.Row` win over those components' own `bg-*` and `outline-none` utilities**, because the rules sit in `@layer utilities`. Since
  0.5.15, unrecorded there.

---

## [0.5.16] — 2026-10-25

### Fixed

- **`forge release` signs its commit under `commit.gpgsign`, as `git commit` did.** In 0.5.15 it was built unsigned whatever the setting, and a signing
  failure now stops the release before `HEAD` moves.
- **`forge release` reports an index the post-commit sync left truncated.** A sync that read `.git/index` as missing used to report success with
  every other tracked file staged for deletion; it is now `index-stale`, naming `git reset -q`.

---

## [0.5.15] — 2026-10-25

### Breaking Changes

- **`zone.allow.paths` is required, and `forge cf sync zone` no longer falls back to the GET-only `pages`.** Pass `routePaths(routes)` across
  every method.
- **`browserStep` requires the Playwright server and never a local browser.** With `PW_TEST_CONNECT_WS_ENDPOINT` unset the step fails instead of
  probing for an installed engine. `browserStep`'s `hint` option, `hasChromium`, `hasBrowserEngine`, `resolveChromiumPath`, `egressProxy` and the
  `@y-core/forge/tooling/gate/chromium` subpath are removed.
- **`forge verify` runs one tier — `static`, `unit`, `runtime`, `deploy` or `release` — chosen with `--tier`; `--mode` and `--full` are
  removed.** A bare `verify` is now `runtime`: it adds the browser, workerd and database rows on their primary engine, narrowed to the pending
  changes, and fails rather than skips a row whose prerequisite is absent. Rename the scripts `verify:quality` to `verify:static` and `verify:full`
  to `verify:release`, and add `verify:unit` and `verify:deploy`. `GateMode` and `GATE_MODES` are `GateTier` and `GATE_TIERS`, `selectSteps`
  takes `tier`, a check's `run` receives one, and a receipt carries `tier` and the `base` commit a `runtime` run read its changes against. A table
  that states `tier: "quality"` or `"standard"` states `"static"` or `"unit"`; a `"full"` row moves to whichever tier `TESTING.md` §6c's lines
  put it in. `browserSteps({ engines })` emits `test:browser` for the primary engine at `runtime` and `test:browser:<engine>` for each other engine
  at `release`, and `cloudflareWorkerSteps({ browser: { engines } })` is built on it. At `runtime`, `browserStep` and `workerdStep` first run
  their narrowed command with `--list` and report the row untouched when it lists no spec, and `StepProbe` is exported for a step of your own.
  A step's new top-level `widen: (cwd) => paths`, taken by `browserStep`, `browserSteps` and `workerdStep`, names paths whose change runs a
  narrowed or untouched row whole, and a `widen` that rejects does too; build one from the new `importClosure` (exported by
  `@y-core/forge/tooling/assets`) and `workerMainClosure` (by `@y-core/forge/tooling/gate`). `cloudflareWorkerSteps` widens its browser and
  workerd rows by the import closure of the wrangler config's `main`, so a change to app source runs them whole and only a spec-only edit narrows,
  and `dbSteps` widens by its `forge` command's source entry. With `assetConfig` set, the browser rows also widen by everything the asset build
  reads, and the workerd row does too when the wrangler config has an `assets` block. Drop `watches` from a Playwright row. `dbSteps` replaces
  its `watches` option with `exercises` and `graph`, which watch the namespaces it runs through the namespace graph; without them it runs on every
  change. A `watches` or `narrow.wide` glob that matches no file fails the gate, naming the row and the glob.
- **`tailwind.css` imports Tailwind with `source(none)`, so a build scans only what an `@source` line names.** An app that relied on automatic
  detection loses the classes of every file no `@source` names. Add `@source` lines for your own source directories to your stylesheet, as the
  `ui` README's “Tell Tailwind which directories to scan” shows; under `cloudflareWorkerSteps` with `design` set, the new `validate-css-coverage`
  row names each uncovered file and the line to add. An app that imports `forge.css` under its own Tailwind import keeps
  `source(none)` there, since the row fails a stylesheet that leaves detection on.
- **An opt-in namespace's classes come from its own `sources.css`, not from a `node_modules` path in your stylesheet.** Replace each
  `@source "…/node_modules/@y-core/forge/src/<namespace>"` line with `@import "@y-core/forge/<namespace>/sources.css";`, for `auth`, `app`,
  `logging` and `render/htmx`. The new files' paths resolve under any install layout, a git dependency included.

### Added

- **`cssCoverageStep` checks an app's `@source` coverage**, as the `validate-css-coverage` row. It fails a stylesheet that leaves automatic
  detection on and each class-declaring source file no `@source` covers, and warns on a scanned directory that declares no class.
  `checkCssCoverage` and `CssCoverageCheckConfig` are exported beside it from `@y-core/forge/tooling/gate`.
- **`assetInputs(root, assetConfigPath, files)` in `@y-core/forge/tooling/assets` lists every repository file an asset build reads**, for a
  `widen` of your own. It rejects on an input that does not resolve.
- **Overlays open and close with motion.** A modal `Dialog`, `Popover`, `Menu`, `Tooltip` and the `Toolbar` flyout fade and scale (150ms in,
  100ms out), and a `Toast` fades in. Popups scale from the side of their anchor, and a context menu from the point that was clicked. Retime
  all of them with `--forge-motion-enter` / `--forge-motion-exit`. On a component whose custom motion leaves `scale` or `opacity` out of
  `transition-property`, set `--forge-motion-scale: 1` or `--forge-motion-opacity: 1`. A caller's `transition-none` still opens one
  instantly.
- **A timed `Toast` pauses while it is hovered, while it holds keyboard focus, or while its page is hidden**, and then runs only the time it
  had left. A toast that arrives on a hidden page waits for it to be shown.
- **A dismissed `Toast` or `Alert` fades out before it is removed.** It is marked `data-dismissing` and `inert` at once, and focus moves to a
  toast that is not fading, or to the region. `STATE_ATTRS` lists `data-dismissing`.
- **Moving from one `Tooltip` to the next opens it at once.** While another tip is open, or for 300ms after one closes, the next one skips its
  delay and fade and carries `data-instant`, which `STATE_ATTRS` now lists.
- **`@y-core/forge/tooling/db/host` carries `forgeSchema` and `DbHostConfig`** for a `config/db.ts` that node loads. **`testing/d1` re-exports
  `sql`**, so a node spec builds the fragment `explainPlan` takes without importing `storage/db`.
- **`crypto/keyring` exports `KeyRingSecretSchema`**, which validates a comma-joined ring of hex secrets from env and, like
  `parseKeyRingSecrets`, ignores surrounding whitespace. `CsrfConfigSchema.secret` is built on it.

### Changed

- **A non-modal `<Drawer open>` docks at its edge** (`position: fixed`, `z-40`, below toasts) instead of flowing in the page, and slides out from that edge
  on `close()`. It still has no backdrop and leaves the page usable.
- **Under `prefers-reduced-motion: reduce`, overlays fade instead of changing instantly.** Only the scale and the Drawer's slide are dropped.
  `forge-ui-reduced-motion` now allows replacing a scale or slide with an opacity fade, and `09-interaction.md` counts changes started
  together on one duration and one easing as one motion moment.

### Fixed

- **`mountTurnstile` under `challenge="submit"` replays a held press in Firefox when Turnstile answers inside `execute()`.** The replay now runs
  on a task of its own instead of inside the submission it replays, which Firefox sent nothing for.
- **Parameterised, wildcard and optional routes are allowed at the edge.** `buildAllowExpression` emits them as `strict wildcard` clauses
  instead of literal paths.
- **`mountNavDrawer` focuses the panel's first control once it becomes focusable after `toggle`.** It retries each frame for the length of
  the panel's transition.
- **`openTestD1()` with no options loads a `config/db.ts` written as the README shows, under node.** An existing `config/db.ts` must import
  `forgeSchema` and `DbHostConfig` from `@y-core/forge/tooling/db/host` instead of `@y-core/forge/tooling/db`.
- **`testing/d1` and `testing/harness` typecheck under `"types": []`** with only `/// <reference types="@y-core/forge/testing/node" />`.
- **The admin user search reads through the `email_key` index instead of scanning every user.**
- **`render/markdown` exports `DEFAULT_MARKDOWN_HANDLERS`**, so a handler override can fall back to the default one. It is frozen, and has no
  `table`, `linkReference`, `imageReference` or `footnoteReference` handler, because those need per-render state.
- **A wrong authenticator-app or recovery code no longer says to ask for a new code.** Only an emailed code is told to ask for another.
- **The `render/pdf` README gives Arimo's licence as SIL OFL 1.1**, not Apache-2.0.
- **A PDF `Table` takes JSX in its `header` and `rows` cells.** It used to fail typecheck and throw a `TypeError` at render.
- **`render/pdf` exports `WIN_ANSI_CHARACTERS`**, the characters WinAnsi encodes, for a font subset's `covering`.
- **A PDF form field placed outside the 12-column row, or given a span that isn't a whole number from 1 to 12, throws a `RangeError` naming
  its label**, instead of rendering clipped or at zero or negative width. A field with no `span` fills the rest of its row.
- **A zone's edge rule allows `/robots.txt` and the sitemap without listing them in `files`.**
- **`buildAllowExpression` refuses a route, file or prefix holding a character a browser would percent-encode**, such as `/café/:id`,
  with a `ZonePatternError`. The edge rule would never have matched it. Write the path percent-encoded instead.
- **The service-worker example in the `tooling/assets` README typechecks**, under the worker's own tsconfig the README now shows.
- **`validate-asset-root` knows about `sw.js`.** With a service worker, a missing `!/sw.js` under `run_worker_first` fails, and a present one
  no longer warns.

- **`forge release` no longer commits an empty tree when `.git/index` reads as missing.** The release commit is built against a private index, and
  a commit that changes a path it never staged, or none, is refused before tagging as the new `commit-mismatch` `ReleaseErrorKind`. An index
  left stale after a correct commit is reported as `index-stale`, and the tag is still cut. The commit no longer runs git hooks.

---

## [0.5.14] — 2026-10-20

### Added

- **`ServeWorkerOptions.dev` serves a harness Worker as `forge cf dev` builds it**, each `#relax/*` import resolved to its development module
  with `__FORGE_DEV__` defined, so a workerd spec driving a relaxation — Cloudflare's Turnstile testing secrets, say — can pass. Without it the
  harness stays strict. Harness starts in one process now run one at a time, because the build conditions are read from the shared process
  environment.

### Fixed

- **The app canon no longer describes the removed development model.** `APP_ARCHITECTURE.md` §1c is now _Development Relaxations Are Modules the
  Build Selects_, in place of the separate dev entry. `WORKERS_PLATFORM.md` §3b is now _An Absent Limiter Fails Closed_: a `503` everywhere but
  `forge cf dev`. `CODE_REVIEW.md` §6 replaces its dev-entry and rate-limit rows to match. `TESTING.md` §2d takes the log store as its optional
  binding, and `BOUNDARIES.md` §5b, in both the app and library canon, names the storage resolver as where `required: false` lives.

---

## [0.5.13] — 2026-10-20

### Breaking Changes

- **Forge owns the Turnstile wiring, so `turnstile: {}` is a complete configuration** on `defineAction`, `definePage`, `AuthWebOptions` and
  `defineApproval`. Each key is read only where it is used, the site key from `TURNSTILE_SITE_KEY` for a widget and the secret from
  `TURNSTILE_SECRET_KEY` for a check, and a missing or blank one throws `Invalid environment: <KEY>: missing`, so the request answers 500
  rather than rendering an unguarded form. The token is pinned to `c.url.hostname`, and `CF-Connecting-IP` is sent as `remoteip` when present.
  `ActionTurnstileOptions.secretKey` and `.verify`, and `AuthTurnstileOptions.keys` and `.verify`, are optional overrides, `verify` merged over
  the defaults; neither carries a relaxation, since Cloudflare's testing secrets are accepted only under `forge cf dev` (see the next entry).
  **Migration:** delete every hand-written `keys`, `secretKey` and `verify` callback that only reads `c.env.TURNSTILE_*`, `c.url.hostname` or
  `CF-Connecting-IP`, leaving `turnstile: {}` or only the constraints that differ. Delete any `dev` passed through `verify`. Name the bindings
  `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, or keep a `keys`/`secretKey` override for other names. Render a consumer-built widget's site
  key from `readTurnstileKey(c, "siteKey")`.

- **`@y-core/forge/dev` is removed: a development relaxation is a module the build selects, so a deployed Worker holds none of them.**
  `devAllowance`, `DevAllowance` and `DevAllowanceOptions` are gone, with every option that took one — `AppOptions.dev`, `ErrorPageOptions.dev`,
  `RateLimitOptions.dev`, `DeriveAllowedOriginsOptions.dev` and `TurnstileVerifyOptions.dev` — and `CrossOriginProtectionOptions`, so
  `crossOriginProtection()` and `checkCrossOriginProtection(request)` take none. `Forge.setErrorDetail` is removed with no replacement. Each hook
  now imports its relaxation through forge's package `imports` map: the `forge-dev` condition resolves it to a `*.dev.ts` beside the hook, and
  every other resolution to a strict stub, and the `*.dev.ts` relaxes only in a build that defines `__FORGE_DEV__` as `true`. The new
  `forge cf dev` (`createDevCommand` in `@y-core/forge/tooling/cf`) runs `wrangler dev` with both set, in wrangler's process only; wrangler's own
  flags follow `--`. Under it, and under nothing else, an absent rate-limiter binding is skipped with a warning, `crossOriginProtection` accepts a
  request with no Fetch Metadata headers, `originProtection` and `originGuard` admit the origins the `FORGE_DEV_ORIGINS` binding lists, Turnstile
  accepts Cloudflare's published testing secrets, and the fallback 500 and `createErrorPage` disclose the thrown message, escaped. A plain
  `wrangler dev` relaxes none of them. In the gate, the new `validate-dev-bundle` row, on the `full` tier of `cloudflareWorkerSteps`, bundles
  `main` with esbuild and fails when a module from a dev-only directory or a `*.dev.ts` module reaches the output, or when the shell's
  `WRANGLER_BUILD_CONDITIONS` names `forge-dev`. It refuses a Worker config that sets `alias`, `build`, `define` or `rules`, or whose
  `compatibility_flags` carries `nodejs_compat` or `nodejs_compat_v2`, at the top level or in an `env.*` block, since it models none of them.
  `DevBoundaryCheckConfig.devEntries` is removed, `isDevEntry` is renamed `isDevModule(file)`, and rule B of `validate-dev-boundary` now fails
  only a production module importing a `*.dev.ts`, a type import included — a `*.dev.ts` may import another. **Migration:** delete
  `worker.dev.ts`, and any script or Worker config that names it, and delete every `devAllowance` call and `dev` option. In the `dev` script,
  replace `wrangler dev` with `forge cf dev`, keeping the asset build before it. Move `extraOrigins` into `.dev.vars` as `FORGE_DEV_ORIGINS`,
  comma-separated. Call `crossOriginProtection()` bare. Rename each dev-only file of your own to `*.dev.ts` and drop any `devEntries`; dev-only
  code the shared path calls goes behind your own `imports` alias, as `src/tooling/cf/README.md` shows. Run `forge verify --full` once to see
  the bundle row's verdict on your `main`.

- **The gate's import checks follow a `#` specifier through the root `package.json` `imports` map, so `PackagingCheckConfig.imports` is
  removed.** `validate-namespace-graph`, `validate-import-boundary` and `validate-ssr-boundary` judge every target an entry resolves to under any
  condition; rules B and C of `validate-dev-boundary` judge the target the deployed bundle resolves, and rule B also fails each `imports` entry
  whose deploy target is a `*.dev.ts`. The packaging check reads the map itself, and the `PackageImports` type is exported from
  `@y-core/forge/tooling/gate`. **Migration:** delete the `imports` field from every packaging check config.

### Added

- **`readTurnstileKey(c, key, override?)` in `@y-core/forge/app` reads a Turnstile key the way forge reads it.** It answers one key,
  `"siteKey"` or `"secretKey"`, from its own binding alone, or from `override` when one is given, and its error names only that key.

### Fixed

- **`INPUT_VALIDATION.md` §4a said an omitted `expectedHostname` only logs a warning.** `verifyTurnstile` refuses it as `hostname-mismatch`
  without calling siteverify, and the section now says so.

- **The apps canon's `CONFIG_BASELINE.md` names `forge cf dev` as the `dev` script's server.** It still named `wrangler dev`, which runs
  every relaxation strict. The consumer `CLAUDE.md` seed and the scripts table in `src/tooling/db/README.md` say the same now.

- **The changelog check refuses a released section deleted together with its digest.** It reads the `v*` tags in the repository and fails
  on a tagged version with no section, unless it is older than the oldest heading, so only the oldest releases may be trimmed. Without
  readable tags the rule does not run. `ChangelogCheckConfig.tagPrefix` names the prefix, defaulting to `v`.

---

## [0.5.12] — 2026-10-20

### Fixed

- **A resend refused by the Turnstile challenge shows "Verification failed. Please try again."**, the copy the other auth forms give the same
  refusal, rather than the submission copy that told the visitor to fix input they typed correctly. A resend whose body cannot be read keeps the
  submission copy.
- **Erratum for 0.5.11.** Its entry said the `expectedHostname` guard still runs under the testing-secret allowance, which reads as if the
  siteverify `hostname` were still compared. It is not: under the allowance `verifyTurnstile` skips the hostname, action and cdata comparisons,
  as 0.5.10 already did for the hostname. The `success` check and the fail-closed refusal of an empty `expectedHostname` still run. The 0.5.11
  entry also left out these changes:
  - auth forms refused by the Turnstile challenge show "Verification failed. Please try again." instead of the field's own copy, and the verify
    page shows its recovery-code copy only for a submission it could not read;
  - `defineApproval` refuses a wrong code with "Approval failed. Please try again." instead of "That is not a valid administrator code.";
  - a local `forge db` load whose commit is refused replays the file under a foreign-key watch and names the first statement that left a row
    with no parent.

---

## [0.5.11] — 2026-10-20

### Fixed

- **`verifyTurnstile` no longer compares `expectedAction` or `expectedCData` under the testing-secret dev allowance**, so auth's guarded
  forms pass under Cloudflare's testing keys. Siteverify answers those keys with no `action` or `cdata`; the `success` check and the
  `expectedHostname` guard still run.

---

## [0.5.10] — 2026-10-18

### Breaking Changes

- **`config/cf.ts` is no longer read, and `CfHostConfig`, `D1Placement`, `D1Jurisdiction` and `D1LocationHint` are removed** from
  `@y-core/forge/tooling/cf`. `forge cf sync` creates a D1 database with its name alone, and no longer holds its jurisdiction or read replication
  or provisions a `<name>-preview` database. **Migration:** delete `config/cf.ts`. Create a database that needs a jurisdiction or a location hint
  before the first sync, under the name `cf sync` expects (`wrangler d1 create MYAPP_DB --jurisdiction eu`), and `cf sync` adopts it. Turn read
  replication on in the Cloudflare dashboard, and create a preview database with `wrangler d1 create` and set `preview_database_id` yourself.

### Changed

- **`forge db` refusing a `preview` target with no real `preview_database_id` points at `wrangler d1 create`**, since `forge cf sync` no longer
  provisions one.

---

## [0.5.9] — 2026-10-18

### Breaking Changes

- **`CsrfRingResolver` and `AuthRingResolver` are removed** in favour of `KeyRingResolver` from `@y-core/forge/crypto/keyring`, which takes an
  `AppContext<Bindings>`, so a resolver reads `c.env` with no cast. **Migration:** rename the type, then drop any `(c as any).env` cast.

### Added

- **`createKeyRingResolver` and `KeyRingResolver`** in `@y-core/forge/crypto/keyring`. The resolver resolves a ring once per `env` object, so
  the subkeys and imported keys cached on it survive across requests. `defineApproval` now resolves its ring this way.
- **`FrontmatterRule.fileName`** in `@y-core/forge/warden/checks` narrows a `requiredFrontmatter` rule to documents of one file name, such as
  `README.md`.
- **`findSplitRuleMarkers`** in `@y-core/forge/tooling/gate` returns each `<!-- rule:… -->` marker that spans a line break or never closes.

### Fixed

- **A `requiredFrontmatter` rule holds every document it names**, not only numbered ones. A source README with its keys collapsed onto one line
  passed `validate-docs` while the index read a garbage title and no description; it now fails on the missing keys.
- **`validate-design` fails on a rule marker split across lines.** The marker reader works one line at a time, so a reflow that wrapped
  `<!-- rule:… -->` dropped the id from the defined set without a finding. `forge-ui-tell-heading-skip` had been dropped that way.

---

## [0.5.8] — 2026-10-18

### Breaking Changes

- **`forge db deploy` is removed, with `runDeploy`, `DeployOptions` and `DeployOutcome`**, from `@y-core/forge/tooling/db`. Its one check
  `migrate` lacked moves there: `forge db migrate` refuses a migration the entry's wrangler history table (`migrations_table`, else
  `d1_migrations`) records and forge never applied, on every target and under `--dry-run`, and `forge db migrate status --check` exits 1 on
  one, its `--json` report carrying `wranglerHistory`. **Migration:** set the Workers Builds deploy command to
  `forge db migrate --target remote --yes && wrangler deploy`; a `--check-only` step becomes
  `forge db migrate status --check --target remote` ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9a).

---

## [0.5.7] — 2026-10-18

### Breaking Changes

- **`AuthWebOptions.bootstrapSecret` is removed**, in `@y-core/forge/auth/web`. The first-admin claim is now gated by an administrator approval:
  the `admin.elevate` group in `AUTH_ROUTE_GROUPS`, and `AUTH_VIEW_GUARDS.adminElevate`, end with the new `"require-approval"` guard.
  `createAdminElevateActions(...).submit` and `loadAdminElevate` answer 404 unless `requireApproval` admitted the request, which it records on
  `approvalCtx`, so a route of your own mounting them must run `requireApproval` ahead of them. **Migration:** define the approval with
  `defineApproval`, reading the code you held as the bootstrap secret, with the `rateLimit` you want on the prompt and the key ring your
  `csrfProtection` uses as `ring`, and pass it to `createAuthGuards` as `approval`. Mount its prompt with `registerApproval`. Without an
  approval, both elevate routes send an anonymous visitor to sign-in and answer a signed-in one with 404, as they did with no secret
  ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §3).

- **`authAdminElevateSchema` is `{ confirm: "yes" }` alone, losing `secret`**, and `AdminElevateView` no longer renders a secret field.
  `AdminElevateViewProps.fieldError` is removed. A `views.adminElevate` override that rendered either must drop it.

- **The `forge db lint` rule `pragma-ignored` is renamed `pragma-unsupported`, with no alias.** It is now an error on any `PRAGMA` outside
  D1's supported set, which D1 refuses with `SQLITE_AUTH`, and an error too on `PRAGMA foreign_keys`, which D1 ignores because it always
  enforces foreign keys. `PRAGMA optimize` and the inspection pragmas are no longer flagged. **Migration:** rename any reference to `pragma-ignored`, and
  remove a refused pragma from a migration ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §5).

- **`D1Client` methods fail with a `D1Failure` and carry `meta` on both branches**, in `@y-core/forge/storage/db`: each now returns
  `D1Outcome<T>`, a `Result<T, D1Failure>` with `meta: { attempts }`. `D1Failure` extends `Error`, so `error.message` and `error.cause` still
  read as before, but an error is no longer the thrown D1 error itself — it is that error's `cause`. **Migration:** a test comparing a whole
  outcome with `toEqual` adds `meta`; code matching a D1 message string branches on `error.kind` instead.

- **The default database layout moves under `config/db/`**, in `@y-core/forge/tooling/db`: migrations default to `config/db/migrations` and the
  snapshot to `config/db/schema.snapshot.json`. Every `forge db` verb now refuses a `d1_databases` entry whose `migrations_dir`, resolved from
  the wrangler config's directory, is not that directory, or whose `migrations_pattern` is not that directory's `*.sql`, naming the key to set.
  `forge db standby reset` fails when it finds no seed, unless `--no-seed` is given. **Migration:** either move
  `migrations/` to `config/db/migrations/` and `schema.snapshot.json` to `config/db/`, or set `migrations` and `snapshot` in `config/db.ts` to
  where they are now. Then set `"migrations_dir"` on each `d1_databases` entry to the same directory. Replace a `node_modules/@y-core/forge/…`
  path in `schemas` with `forgeSchema("auth")` and run `forge db migrate compose` once, so the snapshot records the new key
  ([`src/tooling/db/README.md`](src/tooling/db/README.md) section "Declaring what forge reads").

- **`dbSchemaStep` is renamed `dbSteps` and adds `db:lint`**, which runs `forge db lint` against the local database in `full`, behind the
  installed workerd runtime, in `@y-core/forge/tooling/gate`. `cloudflareWorkerSteps({ db: true })` emits all three rows. **Migration:** rename the import
  ([`src/tooling/gate/README.md`](src/tooling/gate/README.md)).

- **`VerifyViewProps.reissueAfterMs` is replaced by `resendWaitMs`**, the time left in the reissue window, and the `resent` redirect now carries
  when the code was asked for (`?resent=<ms>`). A `views.verify` override that read `reissueAfterMs` reads `resendWaitMs` instead, which is
  absent once the window has passed.

- **Backup artifacts are `formatVersion` 8**: the manifest gains `via` (`read` or `export`) and `bookmark`. **Migration:** take each backup
  again; `forge db restore` refuses a version-7 artifact by name.

- **`forge db migrate compose --rename` now needs `--allow-destructive <digest>`**, as a drop does. **Migration:** run the compose, read the
  plan it prints, and pass the digest it names.

- **`forge db lint` judges a target**: it reads the migrations the target (`--target`, `local` by default) does not hold yet, and takes no file
  arguments and no `--strict`. The `drop-column`, `rename`, `table-rebuild` and `unique-index-on-existing-table` rules are removed, and every rule
  is an error. **Migration:** drop file arguments and `--strict` from scripts; a drop or rename is approved by compose
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9b).

- **Every migration must carry a valid compose stamp**, in `@y-core/forge/tooling/db`. `forge db migrate compose --custom`,
  `ComposeOptions.custom`, `MigrationOrigin`, `Migration.origin` and the `custom-ddl` lint rule are removed. `forge db lint`,
  `forge db migrate`, `forge db standby reset` and `forge db deploy` refuse a pending migration with no `forge:compose` stamp, or one edited
  since compose wrote it, before anything is applied. **Migration:** change `schema.sql` and compose. A data step is a seed
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §7a).

- **`drop-no-if-exists` no longer runs over a seed**, in `@y-core/forge/tooling/db`; the schema check refuses any drop a seed makes
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §7a).

- **No `forge db` flag passes a migration or seed refusal**, in `@y-core/forge/tooling/db`. `--no-lint` (migrate, standby reset),
  `--allow-warnings` (migrate, deploy, seed), `--allow-drift` (migrate, seed) and `--allow-pending` (seed) are removed, and so are
  `MigrateOptions.lint`, `allowWarnings` and `allowDrift`, `DeployOptions.allowWarnings`, `StandbyResetOptions.lint` and the matching
  `runSeedApply` options. Every seed rule is an error on every place, `LintLevel` and `LintFinding.level` are removed, a printed finding loses
  its level prefix, and `forge db lint --json` drops `errors` and `warnings`. A moved fingerprint is refused until the database is restored; a
  fingerprint never certified is still certified by a `forge db migrate` with nothing pending. **Migration:** drop the flags and fields; write a
  seed's `INSERT` as `OR IGNORE` or `ON CONFLICT`; restore a drifted database ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9b).

- **`DbIo` gains `splitD1`**, the statements a local home's own handle cuts SQL into. **Migration:** a `DbIo` written by hand implements it.

### Added

- **`forge db seed apply` refuses a seed that changes the schema**, judged by running it on a scratch copy of the target's schema one statement
  at a time. A row-constraint failure there is passed over, and any other error refuses the seed, naming the statement. `standby reset`'s seeds
  are held to it too ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §7a).

- **`forge db lint`, `migrate`, `deploy` and `standby reset` refuse a drop or rename its file does not approve**, judged on a scratch copy of the
  target's schema, on every target ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9b).

- **Compose writes one approval line per drop and rename**, in `@y-core/forge/tooling/db`: `forge db migrate compose --allow-destructive
  <digest>` is asked for whenever the plan drops a table, a column or a view, or renames one, and writes `-- forge:drops` and `-- forge:renames`
  lines under the header, inside the stamp. The analysis pairs each line with what the file does, one to one
  ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9b).

- **`forge db backup --via export`** has `wrangler d1 export` write the rows of a database too large to read, keeping the artifact layout `forge db
  restore` reads. It records a deployed database's Time Travel bookmark, and refuses a virtual table and each value the export would not reproduce:
  a `\n` or `\r` escape beside its real control character, an integer past ±2^53, and an integral REAL outside REAL affinity. It reads the export
  back a page at a time, checks each table's count taken just before the export, and refuses a schema change between its two exports even under
  `--no-verify`; it never compares the rows' contents with the source, and pays off only for a remote one
  ([`DATABASE_BACKUPS.md`](docs/DATABASE_BACKUPS.md) §5b).

- **`forge db deploy` applies pending migrations, then runs `wrangler deploy`**, as the Workers Builds deploy command. It refuses a deployed
  database with a migration no longer on disk, an edited one, a moved fingerprint or a row forge never applied in wrangler's history table, the entry's `migrations_table` or `d1_migrations`. A token
  Cloudflare refuses names `Account → D1 → Edit`, in `forge db migrate` too, and says whether anything had been applied by then.
  `--check-only` stops after the checks. A failed deploy after an apply prints the bookmark's restore command. With migrations pending it asks
  first, as `forge db migrate --target remote` does; a Workers Builds deploy passes `--yes`. `forge cf sync --commit` notes
  that D1 write access is unverified unless it created a database ([`DATABASE_MANAGEMENT.md`](docs/DATABASE_MANAGEMENT.md) §9a).

- **`forge cf sync` holds each `env.<name>` block's D1 entries to the account**: it reports an environment with no `d1_databases` or missing a
  top-level binding, writes back a `database_id` its `database_name` resolves and a stale `preview_database_id` a `<name>-preview` database
  replaces, and reports an id that resolves to nothing. A handler may now carry `reconcileConfig`, a `ConfigPass` over the whole config
  ([`src/tooling/cf/README.md`](src/tooling/cf/README.md) section "Placing a D1 database").

- **`forge cf sync` places D1 databases**, from a new `config/cf.ts` (`CfHostConfig`, in `@y-core/forge/tooling/cf`). A database is created with
  its declared jurisdiction and location hint; a jurisdiction mismatch is `refused`, a replication mismatch is `drift` and set on `--commit`, and
  `preview: true` provisions `<name>-preview` and writes back `preview_database_id`
  ([`src/tooling/cf/README.md`](src/tooling/cf/README.md) section "Placing a D1 database").

- **`forgeSchema`, `standbyHome` and `standbyStatePath` in `@y-core/forge/tooling/db`.** `forgeSchema("auth")` names forge's schema in
  `DbHostConfig.schemas` by its package specifier. `standbyStatePath(config)` is the directory a standby database persists under, for a script
  that reaches it with wrangler.

- **`d1Sessions` in `@y-core/forge/storage/db` reads your own writes from a D1 replica**: one session per request, `first-primary` for a write
  and, under a `bookmark` carrier, the incoming bookmark or `first-unconstrained` for a read, with the bookmark returned in that header or cookie;
  without a carrier every session starts `first-primary`. It queues the bookmark for
  Forge to merge, so a WebSocket `101` keeps its socket, and sets the cookie only when the bookmark moves, since a cookie makes a `public`
  response `private`. `resolveD1Client` and `defineD1Binding`'s client query through the request's session. `createD1Client` now takes a `D1Queryable` — a binding or a session — and
  `fakeD1` gains `withSession` and records each constraint on `sessions` ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §1g).

- **The opt-in lint rule `forge/sql-delete-authorised`** reports a `sql` `DELETE` with no `// row-removal-authorised-by:` comment on the line
  before it ([`src/tooling/lint/README.md`](src/tooling/lint/README.md) section "Scoping a rule to part of the tree").

- **`explainPlan`, `usesIndex` and `scansTable` in `@y-core/forge/testing/d1`** assert a query's plan on the test database, so a query that
  loses its index fails a test ([`src/testing/README.md`](src/testing/README.md) section "Asserting that a query uses its index").

- **`D1Client` reports cost and placement, and logs one `d1.query` record per call**, in `@y-core/forge/storage/db`: `meta.cost`
  (`rowsRead`, `rowsWritten`, `durationMs`) and `meta.servedBy` (`region`, `primary`) where D1 reports them, and a record carrying the SQL text,
  cost and placement but never a bound value, at `warn` past the new `slowQueryMs` option. A batch logs `d1.query` with `op: "batch"` rather than
  `d1.batch` ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §1a).

- **`D1Client` refuses a statement over D1's limits before sending it**, in `@y-core/forge/storage/db`: more than 100 bound parameters or
  100,000 bytes of UTF-8 fails with a `limit` `D1Failure` and `meta.attempts` 0, naming the `json_each` idiom, which binds a list as one
  parameter. `D1_LIMITS` holds the limits, and `forge db lint` gains `table-too-wide` for a table of more than 100 columns
  ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §1h).

- **`defineD1Binding` in `@y-core/forge/storage/db` wires a D1 binding in one declaration**: its `spec` for the boot binding check, the
  schema-health monitor as `globals`, the `<name>` and `<name>:schema` checks as `health`, and a `client(c)`. `schemaHealthCheck` and
  `schemaHealthMonitor` take `recheckMs` (60 s by default) and read the schema again after it, so drift that starts mid-isolate is seen, and its
  monitor and schema check share one schema read per `recheckMs` window
  ([`src/storage/README.md`](src/storage/README.md) section "Mounting a D1 database").

- **`@y-core/forge/testing/d1`: `openTestD1` runs a test against wrangler's local D1 with every migration applied**, in wrangler's number order,
  from the directory `config/db.ts` names, loaded and refused as `forge db` loads it; `hostConfig` names another module. A handle has its own
  database; `reset()` empties it and re-applies the migrations without restarting. Node-only, off the `testing` barrel
  ([`src/testing/README.md`](src/testing/README.md) section "Running queries against real D1 in tests").

- **Typed D1 failures and retry, in `@y-core/forge/storage/db`.** `classifyD1Error` and `D1Failure` sort a D1 error into `constraint`,
  `transient`, `overloaded`, `limit`, `timeout`, `guard` or `unavailable`. `execute` and `batch` take `{ idempotent: true }`, which retries a
  `transient` failure with jittered backoff and never any other kind ([`STORAGE_BINDINGS.md`](docs/STORAGE_BINDINGS.md) §1g).

- **`forge db compose` ends a migration that creates or changes an index with `PRAGMA optimize;`**, so the planner's statistics follow the new
  index ([`SCHEMA_COMPOSITION.md`](docs/SCHEMA_COMPOSITION.md) §4).

- **Administrator approval in `@y-core/forge/auth/web`: `defineApproval`, `requireApproval` and `registerApproval`.** `requireApproval` holds
  any route until the session has presented a configured code inside the approval's window, and sends it to the prompt `registerApproval`
  mounts. With the code unset, every approved route and the prompt answer 404. The prompt is `ApprovalView` over `approvalSchema`, with types
  `Approval`, `ApprovalOptions` and `ApprovalViewProps`. The window defaults to `APPROVAL_TTL_MS`, exported from `@y-core/forge/auth`.
  `defineApproval` requires `origin`, `rateLimit` and `ring`, and throws without any of them; forge picks no numbers. The session holds a keyed
  digest of the code under `ring`, never the code, so changing the code ends every approval made under the old one. Signing in or out clears
  the approval ([`src/auth/README.md`](src/auth/README.md) section "Requiring administrator approval on a route").

- **A Turnstile challenge on the anonymous auth forms, in `@y-core/forge/auth/web`: `AuthWebOptions.turnstile`.** It covers sign-in, sign-up,
  and the verify page's code and resend forms (`AuthTurnstileFlow`), narrowed by `flows`, with forge naming each form's action in
  `AUTH_TURNSTILE_ACTIONS`. A refused challenge answers `422` with the form re-rendered, the resend form included; only a resend's
  account-dependent outcomes share the `resent` redirect. An unreadable resend body is logged at `warn` as `auth.resend.unreadable`
  ([`AUTH_MOUNTING.md`](docs/AUTH_MOUNTING.md) §8).

### Fixed

- **`forge db restore` and `forge db reset` check a table without holding all its rows in memory.**

- **`forge db backup` refuses a schema change made while it reads the rows, even under `--no-verify`.**

- **The verify page's resend button re-enables once the reissue window has passed.** It was disabled for as long as `?resent` stayed in the
  URL, reloads included; the server now works out the remaining wait from when the resend was asked for, and "You can ask again in" names it.

- **The auth README and `src/auth/schema.sql` no longer call the schema's foreign keys documentation.** D1 always enforces them, so each
  `ON DELETE CASCADE` fires; a workerd test now holds that with no pragma set.

- **`schemaHealthCheck` keeps a newer schema check when an older one settles after it.** A check that finished on a mismatch or an error
  cleared the cache whether or not a later check had replaced it, so the next poll read the schema a third time.

---

## [0.5.6] — 2026-10-16

### Added

- **`@y-core/forge/testing/form`, a node-loadable bundle of what a workerd spec submits a form with.** It carries `mintTestCsrfToken`,
  `CSRF_FIELD_DEFAULT`, `CSRF_HEADER_DEFAULT` and `FORM_MAX_BYTES_DEFAULT`; `mintTestCsrfToken` stays on the `./testing` barrel too.
- **`forge.node` in `package.json` declares every subpath a Node process imports, and the gate holds the export map to it.** The new
  `validate-node-exports` row (`nodeExportsStep`, `checkNodeExports`) fails a listed subpath whose `import` is not a generated `.mjs`, naming it and
  `bun run gen:bundles`, and an `.mjs` export the list leaves out. `nodeBundles` derives each bundle row and its watched files from the list, so
  adding a Node-reached export needs no edit to `config/bundles.ts` ([`BUILD_TOOLING.md`](docs/BUILD_TOOLING.md) §2n).

### Fixed

- **A consumer's workerd spec could load nothing from forge but `serveWorker`.** Every other surface it needed was TypeScript source, which node
  refuses under `node_modules` with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`, so the spec never ran. Forge's workerd suite now installs the
  tarball `bun pm pack` makes and loads every `forge.node` subpath under node, so a surface left unbundled fails in forge. **Migration:** import the CSRF
  helpers and the form defaults in a workerd spec from `@y-core/forge/testing/form`, and keep any helper a spec imports free of
  `@y-core/forge/testing`.

### Changed

- **The consumer pin form has one home, `FORGE_CONSUMPTION.md` §4c:** the released tarball by URL. Forge's
  other mentions cite it, and the ones that described a `codeload` tarball are corrected.
- **The bundle drift rows are renamed to `validate-<subpath>-bundle`**, derived from the subpath: `validate-lint-plugin` is
  `validate-tooling-lint-plugin-bundle`, and `validate-chromium-bundle`, `validate-totp-bundle`, `validate-harness-bundle` and
  `validate-wrangler-bundle` gain their full subpath. A `verify --only` naming an old label must use the new one.
- **`./tooling/lint/plugin` and `./tooling/gate/chromium` gain a `types` condition**, the `.ts` entry each bundle is built from; the `import`
  target is unchanged.

---

## [0.5.5] — 2026-10-16

### Added

- **`--elevation`, a ninth shape token.** Every length in `--shadow-2xs` through `--shadow-2xl` is multiplied by it, so a shape file's
  `:root { --elevation: 0; }` flattens every recipe without restating the seven shadows in `@theme inline`. It defaults to `1`, which renders
  exactly as before; the focus ring is an `inset-ring` and is unaffected. An application's own shape file must now declare it too.

### Fixed

- **`Accordion`, `Collapsible`, `CheckboxGroup` and the `Toast` and `Alert` close buttons ignored the shape radius.** They carried bare
  `rounded`, a literal `0.25rem`, so a square shape kept a 4px corner on them. A unit test now refuses any radius utility in a `ui` source
  that does not compile to a shape token.

### Changed

- **Those five corners are now `rounded-sm`, `calc(var(--radius) - 4px)`** — 6px at the default `--radius` rather than 4px.

---

## [0.5.4] — 2026-10-15

### Changed

- **`serveWorker` always serves plain http.** A config's `dev.local_protocol: "https"` made the origin https on a self-signed certificate
  that `fetch` refuses; it is now ignored, so drop any `ignoreHTTPSErrors` a harness test carried for it.
- **`serveWorker` writes a copy of the config beside it, `.wrangler-harness-<uuid>.json`, and `harness.close()` deletes it.** A run killed
  before `close()` leaves one behind: add `.wrangler-harness-*.json` to `.gitignore`.

### Fixed

- **`serveWorker` with `entry` now starts under a config that declares `secrets.required`.** wrangler refused it with `assigned to
  Environment Variable and Secret bindings`, because the inline config kept the declaration while every secret, and `SITE_ORIGIN`, arrived
  as a var.
- **`vars`, `secrets` and `SITE_ORIGIN` now bind over `.dev.vars` under `entry`.** The app's `.dev.vars` was read for the inline config and
  replaced each value of the same name, so a test ran on the developer's local secrets and the served origin was not the Worker's
  `SITE_ORIGIN`.

---

## [0.5.3] — 2026-10-15

### Fixed

- **`@y-core/forge/testing/harness` now loads from a consumer's Playwright `workerd` project.** Node refused to strip types under
  `node_modules`, so the import died with `ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. The subpath is now a committed bundle,
  `src/testing/harness.mjs`, held to its source by the new `validate-harness-bundle` row.

---

## [0.5.2] — 2026-10-15

### Breaking Changes

- **`AuthNotifier.send` takes a second argument, `signal: AbortSignal`**, in `@y-core/forge/auth`. Forge aborts it once the delivery deadline
  passes; pass it to your mailer's request. A `send` that keeps one parameter still type-checks, but is never told to stop.

- **`PasskeyRealm` requires `requestTimeoutMs`, and `runPasskeyCeremony` takes a fourth argument, `signal?: AbortSignal`**, in
  `@y-core/forge/auth/client`; both are `@internal`. Aborting the signal rejects the ceremony with its reason, and nothing navigates after it.

- **`validateNoMutualValuePairs` is now `validateNoValueCycles`** in `@y-core/forge/tooling/gate`, and fails a cycle of `value` edges of any
  length rather than only a pair. Each finding's `file` reads `edges a → b → a`, starting from the alphabetically first namespace.

- **`@y-core/forge/testing/workerd` is removed, with `startDevServer`, `DevServer` and `DevServerOptions`.** Start a Worker under test with
  `serveWorker` from `@y-core/forge/testing/harness` and run that suite under node; under bun the harness answers no request. `@y-core/forge/testing/node` now
  declares only what `@y-core/forge/testing/snapshot` reaches.

- **`workerdStep` runs `playwright test --project=workerd`** in `@y-core/forge/tooling/gate`, and its `parallel` option is gone. Declare a
  `workerd` project in your `playwright.config.ts`; `sources`, when given, narrow it. `browserStep` now runs `--project=chromium`.

- **The optional `wrangler` peer floor rises from `>=4.0.0` to `>=4.99.0`**, the first release with `createTestHarness`.

### Added

- **`healthCheck(checks, { timeoutMs })` bounds each check** in `@y-core/forge/app`, typed `HealthCheckOptions`. A check still pending after
  `timeoutMs` — 5 s by default — counts as `false`.

- **The signup, signin and email-change flows take a `logger` option** in `@y-core/forge/auth`. Deferred work that throws is logged there as
  `error`, or to the console when it is left out.

- **A scope's `setup` receives a `signal`** in `@y-core/forge/ui/client`, aborted when the scope is disposed. Hand it to `fetch` and to
  `addEventListener` instead of tracking a disposed flag.

- **`captureStreams(cmd, args, opts)` runs a tool with stdout and stderr captured apart** in `@y-core/forge/tooling/cli`, returning a
  `StreamCapture` of `{ code, exited, stdout, stderr }`. `exited` is false on a spawn error or a kill by signal, so a caller can tell a real
  exit 1 from a child that never answered.

- **`run`, `capture` and `captureStreams` take a `timeoutMs` option** in `@y-core/forge/tooling/cli`. A child still running at the deadline is
  killed with `SIGKILL` and reported as a non-zero exit; without the option no deadline applies.

- **`runUnchecked(cmd, args, opts)` runs a tool with inherited stdio and returns how it exited instead of throwing** in
  `@y-core/forge/tooling/cli`, as a `RunOutcome` of `{ code, exited, spawnError? }`. The barrel also exports the `SpawnSync`, `SpawnOptions`
  and `SpawnOutcome` types every spawning helper takes as its seam.

- **`serveWorker(options)` starts a Worker under wrangler's `createTestHarness`** in the new node-only subpath `@y-core/forge/testing/harness`,
  and resolves to `{ harness, origin }` once it answers. `entry` serves a test-only module in place of the config's `main` under the same
  bindings, and the Worker reads `origin` as `SITE_ORIGIN`. It replaces `startDevServer`'s `entry` and `siteOrigin`.

### Changed

- **`engines.bun` stays `>=1.4.0`, and its reason is now the Bun the release gate runs on**, which is `packageManager`'s version. It no longer
  rests on `bun test --parallel`, which `workerdStep` stopped running. The two versions now move together (`BUILD_TOOLING.md` §2m).

### Fixed

- **The apps canon's `TESTING.md` names `createTestHarness` as what takes a per-run server's port.** It still credited a library dev-server
  helper, which forge no longer ships.

- **A gate run no longer leaves its steps' temp files behind.** `createGateCommand` in `@y-core/forge/tooling/gate` runs each spawned step and
  fixer with `TMPDIR` set to a directory of its own and removes it when the step exits. A failed step's full log is still kept.

- **Deferred auth work that throws no longer rejects the promise handed to `defer`.** A store or notifier failure inside a signup, signin or
  email-change deferral is logged and settles as unavailable, and a rejecting `send` in the email-OTP factor gives the cooldown back.

- **A health check that never settles no longer hangs the endpoint**; it answers `503` with that check `false`.

- **`verifyTurnstile` returns `"timeout"` when the siteverify body stalls**, not only when the request does. The deadline now covers reading the
  response.

- **`rateLimit` answers `503` when the rate-limit binding throws**, and logs the failure as `error`, rather than failing the request with an
  unhandled error.

- **A KV log purge deletes every batch when one delete fails**, and the write then rejects naming the keys it could not delete, so the failure
  reaches `onChannelError`. A purge whose listing fails rejects the write too, where it was silently dropped.

- **A passkey request that never answers no longer leaves the button busy.** Each of the ceremony's two requests gives up after 15 s and reports
  the ceremony as failed, and disposing `mountPasskey` mid-ceremony reports nothing and does not navigate.

- **`mountTurnstile`'s disposer removes the script's `load` and `error` listeners**, which stayed attached to the injected script for the life of
  the page.

- **A failed key-ring or stand-in token resolution is retried** on the next request rather than cached, and concurrent cold requests share one
  resolution.

- **A Cloudflare API request that never answers no longer hangs the command.** Each request the `tooling/cf` client makes gives up after 30 s
  and reports a network error, `timed out after 30000ms`.

- **A remote asset download that stalls no longer hangs the build.** `fetchURL` gives the whole download, every redirect and the body included,
  120 s by default, settable with `timeoutMs`, and then fails naming the URL.

- **Waiting for the dev-server startup lock no longer spins or waits forever.** A waiter whose lock file vanished between two reads now sleeps
  before retrying, and a waiter still blocked by a live holder gives up, naming the holder's pid, once the wait outlasts twice the lock's
  staleness window.

---

## [0.5.1] — 2026-10-14

### Added

- **`PdfArchival` admits the PDF/A-3 levels `a-3b`, `a-3u` and `a-3a`** in `@y-core/forge/render/pdf`, for an archive that asks for part 3. A
  part 3 render declares `pdfaid:part` 3, is refused and audited on the same rules as its part 2 level, and is valid with no file attached.

- **`attachments` embeds files in a PDF as associated files** in `@y-core/forge/render/pdf`, each a `PdfAttachment` with a name, a MIME type, its
  bytes, a `PdfAttachmentRelationship` and a modification date. An archival render admits them only at a part 3 level. A render at any level
  refuses a missing name, MIME type or date, or a name used twice, on the new `attachment` error kind; `auditPdf` reports the same faults under
  `attachment`. The `/ID` covers the attached files.

- **`@y-core/forge/render/pdf/attachments` reads the files a PDF embeds** with `readPdfAttachments(bytes, limits)`, returning each as a
  `PdfAttachment`. It runs on Web APIs alone, caps the input size, the object count, each stream's inflated size and the total it decodes,
  stored streams included, under `PdfAttachmentLimits` — 6 MiB for each byte limit and 100,000 objects by default, sized for a Worker's
  isolate — and returns every refusal as a failed `Result`. Entries naming one embedded stream share its bytes. It reads a PDF's attachments
  only, never the rest of the file.

---

## [0.5.0] — 2026-10-08

### Added

- **`parseWranglerConfig` loads under node from `@y-core/forge/tooling/cf/wrangler`**, so a `playwright.config.ts` can read `wrangler.jsonc`
  without running under bun. The subpath is a committed bundle that exports `parseWranglerConfig` alone.

- **`_headers` carries the request-independent security headers on every rule**, so an app can serve its hashed assets and icons without running
  the Worker. `defineAssetsConfig({ securityHeaders })` takes the options the app passes `createSecurityHeaders`, and each rule gains HSTS,
  `nosniff`, `Cross-Origin-Resource-Policy` and a fixed `default-src 'none'; frame-ancestors 'none'; sandbox` CSP. `assetSecurityHeaders` in
  `@y-core/forge/security` returns the same set.

- **`cloudflareWorkerSteps()` emits both import-boundary rows an app used to append by hand.** `ssrBoundary.serverDirs` adds
  `validate-client-boundary`, which fails a module under `clientDirs` importing one of those directories at value. `vendorDir` adds
  `validate-vendor-boundary`, which fails a module in that tree importing a directory or source file beside it under its parent.

- **`derivePseudonym` in `@y-core/forge/crypto/keyring` derives a keyed, non-reversible id under the app's own ring**, so an app stops hand-rolling
  HMAC and hex over WebCrypto. It answers 64 lowercase hex characters, the same for the same ring, purpose and value:
  `await derivePseudonym(ring, { purpose: "notes-store", value: userId })` replaces an `importKey` / `sign` / hex pair. Rotating the ring changes
  every pseudonym; pin `{ ...ring, activeKeyId: oldKeyId }` to keep reading an old one. The result differs from a hand-rolled HMAC of the same id,
  so anything named by the old value is orphaned.

- **`WranglerConfig` types the `assets` block** as `WranglerAssetsConfig`, exported from `@y-core/forge/tooling/cf`.

### Fixed

- **`signoutClearsSiteData` no longer stalls the sign-out navigation about five seconds in Chromium**, which holds any response carrying
  `Clear-Site-Data: "storage"`. The sign-out now sends `"cache"`, and the next auth page posts to the new `auth.signoutSiteData` route for
  `"storage"`, once and without anything waiting on it.

- **A well-formed authenticator-app code that enrolment refuses now reads "That code did not match"**, rather than the message for a malformed
  code, which sent the user to re-check digits that were already the right shape.

- **Removing a user that an app table still references is refused with a message, not a 503.** When a foreign key to `auth_users(id)` refuses
  the delete, `AdminUserStore.remove` answers `referenced`, deletes nothing, and the admin page answers 409 asking for the account's records to
  be removed or transferred first.

- **A failed key derivation or import under a `KeyRing` is retried on the next request instead of failing every one until the isolate
  restarts.** CSRF tokens, R2 signed URLs, signed cookies, `derivePseudonym` and `sealAtRest` all resolve their keys this way.

### Breaking Changes

- **`@y-core/forge/keyring` moves to `@y-core/forge/crypto/keyring`.** Its exports are unchanged; replace `from "@y-core/forge/keyring"` with
  `from "@y-core/forge/crypto/keyring"`. The old subpath is removed with no alias. `crypto` is now a container with no import path of its own,
  like `storage` and `render`.

- **`keyRingSecrets` is renamed `parseKeyRingSecrets`.** It behaves as before; replace each call, and its errors now name `parseKeyRingSecrets`.

- **`AUTH_KEY_ID_LENGTH` is removed from `@y-core/forge/auth`.** A key id is still eight base64url characters, and `importAuthKeyRing` and
  `importKeyRing` derive every one, so an app has no length to check.

- **An icon prefix inside the asset prefix is now refused at build.** `loadConfig` and `buildAll` throw when any icon would be served under
  `paths.publicPrefix`, because each such icon matched both `_headers` rules and Cloudflare comma-joined every security header, voiding its
  `Cross-Origin-Resource-Policy`. Move the icons to a prefix of their own, such as `/static`. A `paths.publicPrefix` of `"/"` covers every path,
  so it is refused beside any icon, a `root: true` one included.

- **`createSignoutActions` returns `signoutSiteData` beside `signout`, and `authRoutes` declares `signoutSiteData: post("/signout/site-data")`.** An
  app that maps the auth routes itself maps the new action too; one using `registerAuth` gets it. **With `signoutClearsSiteData`, the
  `"storage"` half of the clear now needs the auth pages to import `@y-core/forge/auth/client` before `resume()` and to run JavaScript**, because
  that module sends the second request. An app that does not load it, such as one offering email codes and no passkeys, gets no error: sign-out
  still sends `"cache"`, but IndexedDB, `localStorage`, Cache Storage and the service workers survive it. Add the import to the auth pages' bundle.

- **`AuthStoreErrorCode` gains `"reference"` and `AdminUserOutcome` gains `"referenced"`.** A store error from a foreign-key refusal, including an
  insert naming an owner that does not exist, now carries `reference` where it carried `unavailable`. An exhaustive switch over either union
  needs the new case; a custom `AdminUserStore.remove` answers `referenced` when a foreign key refuses the user row.

- **CSRF tokens and R2 signed URLs sign under a `KeyRing` from `@y-core/forge/crypto/keyring`.** `importCsrfKey`, `importCsrfKeyRing`,
  `importSignedUrlKeyRing` and the type `HmacKeyRing` are removed, as is `CsrfTokenOptions.kid`: the token carries the ring's active key id. The
  CSRF resolver option is `ring` on `csrfProtection`, `csrfMinter` and `authNav`, typed `CsrfRingResolver` in place of `CsrfSecretResolver`;
  `createCsrfToken`, `verifyCsrfToken`, `createSignedObjectUrl` and `verifySignedObjectUrl` take the ring instead of a `CryptoKey`. Replace
  `secret: () => importCsrfKey(env.CSRF_SECRET)` with `ring: () => importKeyRing(parseKeyRingSecrets(env.CSRF_SECRET))`, importing both from
  `@y-core/forge/crypto/keyring`. **The existing `CSRF_SECRET` value is accepted unchanged**, and `CsrfConfigSchema` also accepts a
  comma-separated list, newest first, to rotate. **Every CSRF token and signed URL issued before the deploy stops verifying**: a form rendered
  before it is refused once on submit, for at most the token's one-hour life. Tests keep `mintTestCsrfToken(hexSecret, …)` as it is.

- **Signed cookies sign under a `KeyRing`: `createSignedCookie`, `createAnonymousSession` and `createFlash` take `ring` in place of their
  secrets.** Replace `secrets: [env.SESSION_SECRET]` with `ring: await importKeyRing(parseKeyRingSecrets(env.SESSION_SECRET))`, and the anonymous
  session's `secret: (c) => …` with `ring: (c) => importKeyRing(parseKeyRingSecrets(c.env.SESSION_SECRET))`; the flash cookie's `secrets` becomes
  `ring` the same way, and the session's ring serves it. **`SESSION_SECRET` and `FLASH_SECRET` must now be hex of at least 64 characters**,
  comma-joined newest first to rotate. A value already in that form works unchanged; a shorter or non-hex one throws at import. Every app's
  `.dev.vars.example` already documents that format, but an env schema validating `minLength(32)` lets a value through that now throws, so raise
  it to the hex rule. **Every existing
  session, anonymous-session and flash cookie is invalid after the deploy**: each signed-in user signs in once more. The cookie value is
  `<payload>.<kid>.<sig>`, so a test that signs a cookie by hand passes a ring to `createSignedCookie` rather than building the value. Mark
  `SESSION_SECRET` and `CSRF_SECRET` `# forge:ring` in `.dev.vars`, not `# forge:generate`, so `forge cf sync --local --rotate` prepends a key
  rather than replacing the ring.

- **The type `AuthKeyRing` is removed; use `KeyRing` from `@y-core/forge/crypto/keyring`.** It had the same shape. `importAuthKeyRing` returns a
  `KeyRing`, and its key ids and tokens are unchanged, so nothing changes at runtime. Replace `import type { AuthKeyRing } from
  "@y-core/forge/auth"` with `import type { KeyRing } from "@y-core/forge/crypto/keyring"`.

- **`AuthOptions.secret` is renamed `ring`, and its type `AuthSecretResolver` is renamed `AuthRingResolver`**, so every option that takes a key
  ring is named `ring`. Replace `{ secret: (c) => importAuthKeyRing([c.env.AUTH_SECRET]) }` with
  `{ ring: (c) => importAuthKeyRing([c.env.AUTH_SECRET]) }`. The `AUTH_SECRET` value and every token and sealed factor are unchanged.

- **The gate checks and `forge cf gen env` read `wrangler.jsonc` through one loader, which validates it.** A config with no string `name`, or one
  failing the loader's schema another way, now fails `validate-asset-root`, `validate-exposure`, `validate-compatibility` and
  `validate-dev-boundary` as unparseable, and `forge cf gen env` throws on it. A gate test fixture that writes a wrangler config without `name`
  needs one. `readWranglerConfig` is removed from `@y-core/forge/tooling/cf`; use `loadWranglerConfig(path).config`.

- **`lintPluginStep`, `chromiumBundleStep` and `totpBundleStep` are replaced by `bundleStep(label, config)`** in `@y-core/forge/tooling/gate`.
  No consuming app calls them.

[0.8.4]: https://github.com/y-core/forge/compare/v0.8.3...v0.8.4
[0.8.3]: https://github.com/y-core/forge/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/y-core/forge/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/y-core/forge/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/y-core/forge/compare/v0.7.7...v0.8.0
[0.7.7]: https://github.com/y-core/forge/compare/v0.7.6...v0.7.7
[0.7.6]: https://github.com/y-core/forge/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/y-core/forge/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/y-core/forge/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/y-core/forge/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/y-core/forge/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/y-core/forge/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/y-core/forge/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/y-core/forge/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/y-core/forge/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/y-core/forge/compare/v0.5.16...v0.6.0
[0.5.16]: https://github.com/y-core/forge/compare/v0.5.15...v0.5.16
[0.5.15]: https://github.com/y-core/forge/compare/v0.5.14...v0.5.15
[0.5.14]: https://github.com/y-core/forge/compare/v0.5.13...v0.5.14
[0.5.13]: https://github.com/y-core/forge/compare/v0.5.12...v0.5.13
[0.5.12]: https://github.com/y-core/forge/compare/v0.5.11...v0.5.12
[0.5.11]: https://github.com/y-core/forge/compare/v0.5.10...v0.5.11
[0.5.10]: https://github.com/y-core/forge/compare/v0.5.9...v0.5.10
[0.5.9]: https://github.com/y-core/forge/compare/v0.5.8...v0.5.9
[0.5.8]: https://github.com/y-core/forge/compare/v0.5.7...v0.5.8
[0.5.7]: https://github.com/y-core/forge/compare/v0.5.6...v0.5.7
[0.5.6]: https://github.com/y-core/forge/compare/v0.5.5...v0.5.6
[0.5.5]: https://github.com/y-core/forge/compare/v0.5.4...v0.5.5
[0.5.4]: https://github.com/y-core/forge/compare/v0.5.3...v0.5.4
[0.5.3]: https://github.com/y-core/forge/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/y-core/forge/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/y-core/forge/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/y-core/forge/compare/v0.4.4...v0.5.0
