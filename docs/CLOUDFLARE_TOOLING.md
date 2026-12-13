---
title: Cloudflare tooling
description: "The decisions behind `forge cf`: how it reconciles a Worker with Cloudflare, guards secrets, edits config and generates the env schema, and why only Workers Builds deploys, never an armed Worker."
audience: consumer
---

# Cloudflare tooling

> Owns the decisions behind `tooling/cf`: how `forge cf` reconciles a Worker's config with Cloudflare, generates the env schema, and runs and
> deploys the app (§1), and why no deploy ships an armed Worker and only Workers Builds deploys (§2). [`src/tooling/cf/README.md`][cf-readme]
> teaches each command.
>
> Reader: a contributor changing `src/tooling/cf/`, or an app developer who reconciles, runs or deploys a Worker with `forge cf` and asks why a
> command behaves as it does.
>
> Defers to: [`BUILD_TOOLING.md`][bt-2g] §2g for the gate rows that hold an app's secrets to its declaration; [`BUILD_TOOLING.md`][bt-8] §8 for
> the app's development relaxations, which an armed build carries.

---

## 0. Quick Reference

- §1 Reconciling a Worker with Cloudflare: what `tooling/cf` decides
- §1a Reports by default, writes on commit: the one switch that permits change, and what a report row claims
- §1b The verb and object grammar: why `account` and `zone` are the objects, `secret` the one object group, and `apply` the whole deployment
- §1c The id is the binding's identity: lookup order, adoption by name, naming, what `--commit` leaves to the app, the one remote environment, and
  why `test` never reaches Cloudflare
- §1d Secrets are never read back or echoed: values, why `cf sync` pushes no secret, vars, the root selector, the API token and the account
- §1f Forge owns only its marked rules: zone rules merged by `ref`, the lifecycle rule, and the orphans its prefix owns
- §1g Config edits are surgical or refused: the splice, `--force`, and the Pages refusal
- §1h The env schema is generated, never assembled: the header, where secret names come from, and the one entry point
- §1i Local secrets have fixed paths and one delivery: `.forge/secrets`, its two files, the env delivery, the settings file, `--tests` on
  `env.test` with no per-run `--var`, and the refusal
- §1j Forge calls the Cloudflare API itself: wrangler as bundler, runtime and config only, why not Cloudflare's `cf` CLI, and what reopens it
- §2 An armed build is never deployed: the condition stays in the child process, and every deploy goes through forge

---

## 1. Reconciling a Worker with Cloudflare

Each subsection holds one decision `tooling/cf` makes; the README beside the code teaches the command that carries it out.

### 1a. Reports by default, writes on commit

**Every `forge cf sync` verb reports and changes nothing unless `--commit` is given.** `--commit` covers both creating a resource and editing
`wrangler.jsonc`; no other flag mutates. `--force` without `--commit` is an error. No `status` or `--dry-run` exists: each would be the default.

**A report claims only what it looked at.** `in-sync` means the remote was queried, or the row says why not. `created` and `updated` describe their
own row only. `Remote` is presence, not success. A presence read refused for a missing token permission reads `unavailable`, naming the
permission, and never fails the run.

### 1b. The verb and object grammar

**The `forge` tree has two kinds of command.** `verify`, `release` and `curate` are bare verbs, top-level because their object is the repository;
`cf`, `assets`, `db` and `auth` are domain nouns, under which both the verb and its object are named. **Under `cf` the grammar is
`cf · verb · object`**, and **`account` and `zone` are the objects because they are Cloudflare's scopes** for both API paths and token permissions.
A bare `cf sync` means `cf sync account`.

**`secret` is the one object group, named ahead of its verbs**, as in `forge cf secret status`. Its verbs act on the app's declared secrets, which
belong to neither scope and which `cf sync` does not reconcile.

**`forge cf apply` takes the whole deployment as its object**, for production alone; [`src/tooling/cf/README.md`][cf-pipeline] lists its steps,
their order and when each is skipped. Its sync step writes the top-level Worker's secrets alone, never another environment's Worker (§1d). **Each
step calls that verb's runner function, never a subprocess**, and `apply` adds no reconcile logic of its own. A `--site` that names no file fails
the zone step, because a report claims only what it looked at (§1a). In the plan, account rows read in the `ACTION_LABELS` vocabulary and zone and
secret rows keep their own §1a labels, never Alchemy's glyphs.

**`--commit` runs only inside Workers Builds** (§2), **and it judges the bundle before the migrate step**, so a refused deploy never leaves a
migrated schema.

**The migrate step is injected, because `tooling/db` imports `tooling/cf`** and the reverse import would add a namespace edge:
`createCfCommands({ migrate })` takes the step as a function that `tooling/root/root.ts` supplies from `tooling/db`. Without it, the migrate step
fails a config that declares a D1 database, so `apply` never deploys past a schema it did not migrate.

### 1c. The id is the binding's identity

**A binding is looked up by its configured id first, by name only after.** A resource found by id is neither created nor written back. An R2 bucket
has no id, so an explicit `bucket_name` plays that role, as `database_name` or `queue` does.

**A name match is adopted silently only when the name proves the resource is the project's**, because a match by name alone can bind another
project's KV namespace or D1 database. For KV and D1, whose id `--commit` writes back, a match on the name derived from the project name is
adopted silently. Any other name match reads `would-adopt`, and only `--commit --adopt` adopts it, writing its id, so every later run matches it
by id. R2 has no id and wrangler rejects `queue_id`, so an explicit `bucket_name` or `queue` is the identity and adopts with no flag. For R2 and
queues, only a name computed under `--prefix` or `--no-prefix` needs `--adopt`.

**A `would-adopt` row blocks `--commit`.** It never falls through to a create, and `--commit` exits non-zero while one remains. An adopted
resource reads `adopted`.

**A var or a secret keeps its local name; a separately created binding is named `PROJECT_BINDINGNAME`**, lowercased and hyphenated where the type
takes only DNS-shaped names. Each non-word character of the project name becomes `_` first. **`--commit` writes only what it can resolve without
guessing.** It reports an environment that does not restate its D1 entries and never writes one; it fixes a missing or stale id from the entry's own
name. It never checks or changes a jurisdiction, never creates a preview database and never changes a Workers Builds deploy command. `BUN_VERSION`,
from `packageManager`, is the one remote value it overwrites.

**`forge cf sync` provisions one remote environment, production, and `dev` and `test` stay local.** Production is the top-level bindings of
`wrangler.jsonc`, for one Worker on one branch, named under the project prefix. No KV, D1, R2 or queue entry of an `env.<name>` block is
provisioned: `--commit` creates nothing for one and only fixes its D1 ids, as above. `dev` is never provisioned remotely, because `forge cf dev`
serves it and nothing deploys it. A bare run skips it, and `forge cf sync --env dev` is refused before any request, naming `forge cf dev`, as every
other remote surface refuses it beside `test` (below). Forge provisions no second remote environment.

<!-- rule:forge-cf-local-env-never-remote --> **The environments `dev` and `test` are local, served by `forge cf dev` and `forge cf dev --tests`
alone and never reached on Cloudflare.** `test`'s state is a directory cleared at start and its secrets are the committed fixtures, and `dev`'s
values are a developer's own, so a `dev` or `test` Worker on Cloudflare would hold local values where deployed secrets belong, and bindings no run
reads. `forge cf sync`, the remote `forge cf secret` verbs and `forge cf deploy`, `upload` and `preview` each turn both away, and a bare sync passes
over both. The D1 environment pass skips `env.dev` and `env.test`, neither listing nor rewriting their D1 ids. `forge db` and the `forge auth` verbs
refuse a `remote` or `preview` target on either, by `--env dev`, `--env test` or `--tests`, before any request. Each refusal names the refused
environment and the fix: sync names `forge cf dev` or `forge cf dev --tests`, or dropping `--env`, a secret verb names a deployed `--env` or the top
level, a deploy verb, which also reads `CLOUDFLARE_ENV`, names the top level or a deployed environment, and `forge db` names `--target local` for
`--env dev`, `--tests` (local) for `--env test` and dropping `--target` for `--tests`. A deployed Worker is never a local one, so `forge cf secret
set` refuses a Turnstile testing secret for every Worker it reaches remotely.

### 1d. Secrets are never read back or echoed

**A secret value never reaches a row, a log line or the terminal**, failure details included, because Cloudflare errors can echo the payload.
Cloudflare never returns a secret's value, so forge can compare a deployed secret by name only.

<!-- rule:forge-cf-sync-pushes-no-local-secret --> **A deployed secret's value never comes from a local file**, because a developer's local
value is not a deployed environment's value, and any agent in the workspace can read it (§1i). A root's slots are generated where they are stored,
and a provided value reaches a deployed Worker only through `forge cf secret set NAME --env X`, which reads it from stdin; `X` names a deployed
environment, never `dev` or `test` (§1c).

**`forge cf sync` reconciles the secrets of each wrangler environment's Worker separately**, or of the one `--env` names. A bare run skips the
local environments `dev` and `test`, which `forge cf dev` serves and nothing deploys, and `--env` naming either is refused (§1c). The comparison is
by name, so a missing root slot is generated in memory, a present provided secret reads `unverified` because its value cannot be compared, and a
deployed name no declaration holds reads `stale`. `--commit` writes the generated slots. A stale name is reported, never a step a deploy waits on,
and is deleted only when named. `forge cf secret status --env X` renders the same comparison, so there is one remote check and two views of it.

**One write per Worker**, because each secret write deploys a new version. What forge names when Cloudflare refuses that write is
[`src/tooling/cf/README.md`][cf-before-deploy]'s.

**A Worker that does not exist yet is drafted as a deny-all stub**, every request answered 404 with no body, with its `workers.dev` route and
preview URLs off, before its first secret is written. Wrangler's own draft leaves the `workers.dev` route as it finds it, so the draft can be
served there until the first real deploy.

**A var is reported, never pushed to Cloudflare**, `--commit` included, because `wrangler deploy` sets it from `wrangler.jsonc`. A root's
`{ROOT}_ACTIVE` selector is a var for that reason: `forge cf sync --commit` writes a missing one into `wrangler.jsonc`, and the next deploy carries
it, so which slot is active is a committed change.

**Cloudflare credentials are the `CLOUDFLARE_API_TOKEN` variable and an account resolved as wrangler resolves it**, for every `forge cf` and
`forge db` verb. The account is the first of three: the wrangler config's `account_id` for the selected environment, which an environment
inherits from the top level; then `CLOUDFLARE_ACCOUNT_ID`; then the one account the token reaches. Workers Builds injects no
`CLOUDFLARE_ACCOUNT_ID`, so a build authenticates with the token alone. A token that reaches several accounts, or none, is refused, and the
refusal names both ways to state the account. `forge cf sync` reconciles one account per run, so it refuses environments whose `account_id`s
differ.

**No flag takes the token or the account.** A token on a command line lands in shell history, and no file holds one, because the token is a CLI
credential and not a Worker secret. Each verb's refusal names the token permission it needs, and
[`src/tooling/cf/README.md`][cf-credentials] lists them.

<!-- rule:forge-cf-secret-writes-not-in-workspace --> **A deployed environment's secrets are written from its deploy pipeline or the host, never a
workspace**, because a Workers Scripts Edit token in a workspace lets an agent deploy any code. A workspace is the shell where `IS_SANDBOX=1`, and
`secret set`, `secret rotate` and `secret delete` refuse there before they read the config or a credential, so the answer is the same with or
without a token. `forge cf sync --commit` sends no secrets write there, no slot, deletion or draft: each target's pending row reads `error`, naming
the host or the deploy pipeline, and the run exits non-zero, while its other resource types still reconcile. The local form of each still runs
there, because a local value is throwaway, and so do the read-only `secret status --env`, `secret rotate --check` and the
`forge cf sync` dry run.

**`forge cf deploy`, `forge cf upload` and `forge cf preview` check the deployed Worker's secrets before they build**, `--check` included, whenever
the app declares secrets, and refuse while any row of `forge cf secret status` other than a stale one remains. An uploaded version can be
promoted to production and a preview runs under the same secrets, so neither may skip the check deploy runs.
`forge cf secret status --check` fails only on a missing or invalid provided value, the one row `forge cf sync --commit` cannot settle, so a
pipeline runs status, then sync, then deploy, and a first deploy passes.

### 1f. Forge owns only its marked rules

**A zone phase is merged, never replaced.** Forge owns exactly the two refs it names, `forge:firewall:allow` and `forge:redirect:apex`, and matches
its rules by them; any other ref, `forge:`-prefixed or not, is foreign. Of forge's rules, a changed one is replaced where it stands, a new one is
appended, and one the site config does not declare is dropped. Every other rule is foreign and is written back as read, in place, with its `id` and
`ref`; forge never reorders one, and a foreign rule never counts as drift. A phase whose forge rules already match is not written, and an existing
ruleset keeps its own description. **The `ref` is the only claim:** a rule without one is foreign even when it is exactly what a forge builder
writes, because recognizing rules an earlier forge left unmarked would be a compatibility path, which forge does not ship before v1.0.0
([`FORGE_STRUCTURE.md`][fs-7] §7). A release runs zone sync, then push, then deploy ([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b); `--check` in the
gate catches a forgotten sync. **An R2 lifecycle sync touches only forge's rule** the same way: the run reads every rule, replaces forge's by its id
and writes the others back unchanged. Both writes replace the list the run read with no precondition, so a dashboard edit between the read and the
write is lost. `cf sync zone` reports Worker routes and never writes them, because `wrangler deploy` creates them; it reads only the top-level
`routes` and `route`, the production scope of §1c.

**Forge owns the account resources its prefix names, as it owns its marked zone rules.** A remote KV namespace, D1 database, R2 bucket or queue
whose name carries the project prefix, and that no deployment declares, reads `remote-only`. A name is declared anywhere in `wrangler.jsonc`: the
top level, every `env.<name>` block, a `preview_database_id` or `<name>-preview` database, and a queue consumer's `queue` or `dead_letter_queue`.
A name is forge's only when no other Worker script on the account has a longer sanitized prefix that also matches it, so the `shop` project
does not own `SHOP_ADMIN_CACHE` while a `shop-admin` Worker exists. Under `--no-prefix` no name proves ownership, so orphan reporting is off and
a note says so. Under `--prefix X`, ownership follows `X`.

**An orphan is deleted only by name, with its data loss acknowledged, and never from a workspace**;
[`src/tooling/cf/README.md`][cf-bindings] gives the flags. A bucket that still holds objects is refused before any write, because Cloudflare
deletes only an empty bucket and `cf sync` adds no path that empties one.

### 1g. Config edits are surgical or refused

**A write-back to `wrangler.jsonc` is a splice** that keeps comments, blank lines, key order, indentation and line endings byte for byte. An edit a
splice cannot express is refused, naming what is at risk; `--force` takes a whole-file rewrite and reports what it destroyed. A splice that fails
its own verification writes nothing, `--force` included. **A Cloudflare Pages config is refused** before any request: forge supports Workers only.

### 1h. The env schema is generated, never assembled

**The env schema is one committed module that `forge cf gen env` writes from `wrangler.jsonc`.** Its header names the regenerating command with
every non-default flag. [`BUILD_TOOLING.md`][bt-2g] §2g holds what the gate checks it against. **Secret names come from the top-level
`secrets.required` alone**, as `wrangler types` reads them once a config declares `secrets`, and a name only a named environment declares is
optional, a binding as well as a var. A var whose environments give it different types is the union of them, as `wrangler types` emits it. No local
secrets file is read, because each is gitignored and differs between machines. The generator core is `@internal`: `createGenEnvCommand` is the one
supported entry point.

### 1i. Local secrets have fixed paths and one delivery

<!-- rule:forge-local-secrets-owner-only --> **The paths are fixed so that every guard can name them.** The values sit in
`.forge/secrets/generated.json` and `.forge/secrets/provided.json` beside the app's `wrangler.jsonc`. The agent settings deny Read on
`provided.json` by its path, and only `src/tooling/cf` names the folder. No environment variable, flag or config key moves it. An app has one
root wrangler config, so the folder beside it already names the Worker. Forge creates the folder 0700 and each file 0600, and it never changes
the mode of a loose one: `forge cf secret status` names the `chmod` that fixes it. Forge refuses to read or write local secrets while `.forge`,
`.forge/secrets` or either value file is a symbolic link, naming the link.

<!-- rule:forge-local-secrets-gitignored --> **Forge writes no value there while git could commit it.** `forge cf secret set`, `forge cf dev`
and the local `rotate` refuse while a file under `.forge/secrets/` is tracked, or while `generated.json` or `provided.json` is not ignored,
naming the fix. `validate-stray-secret-files` fails the same. Outside a git work tree, or where git cannot run, nothing can commit the file,
so the write proceeds.

**The two files have two owners.** Forge owns `generated.json`: `forge cf dev` writes both slots of each declared root into it, replaces a slot that
is missing or invalid, and prunes a key no root declares, printing names only. A pruned key is a renamed or removed root, so it is never a reason to
refuse. A malformed file is refused: `forge cf dev` and the local `rotate` leave it as it is and name it, since rewriting it would discard every
value in it. `forge cf secret rotate ROOT` with no target regenerates the inactive slot there and flips `env.dev`'s selector and no other, refusing
a config whose `env.dev` sets none, checking no guard. The developer owns `provided.json`, which holds the provided values.
`forge cf secret set NAME` writes one there, from stdin and only after the value passes its declaration and differs from its fixture, and `forge cf
dev` only reads the file, so a read-only file still lets it generate. A key there that no provided secret declares is refused by name, because forge
cannot tell a typo from a stale entry. Any agent in the workspace can read a provided value, so it is a sandbox or least-scope key; the Read deny is
advisory ([`warden/README.md`][warden-readme]).

**Every value reaches `wrangler dev` through the child process's environment, and nowhere else**, so the Worker receives a local secret value only
as an env binding, as Cloudflare delivers a deployed one. How `forge cf dev` shuts out `.dev.vars` and `.env` is
[`src/tooling/cf/README.md`][cf-local]'s, and it passes wrangler none of the developer's arguments (§2).

**Local settings that are not secrets live in `.forge/settings.json`.** The developer writes it, and forge only reads it. Wrangler binds an env
variable only for a `vars` key or a served `secrets.required` name, so a var from `dev.vars` travels as `--var`. A var is not a secret, so the
file sits outside `.forge/secrets/`, with no mode or git guard, and a var name that a secret, slot, selector or `SITE_ORIGIN` owns is refused
there. **Only the `dev` section takes `env` and `vars`.** The file is gitignored, so a clean checkout or CI never sees it, and a test run's
values belong where every checkout reads them; `tests.env` and `tests.vars` are refused, naming `env.test`.

**`--tests` serves the committed `env.test` instead.** The test phase is its own environment, apart from dev and
production, so its vars and bindings are committed in the wrangler config's `env.test`. A config that does not declare `env.test` is refused,
with no fallback to `env.dev` or the top level, because either would serve another phase's values to the tests. `env.test` gets the drift checks
`env.dev` gets (below), and lists the optional secrets in `secrets.required` as `env.dev` does.

**The secret values under `--tests` are the committed fixtures**, from the `secrets.fixtures.ts` beside the declaration, through the same
delivery, under the same build condition and define, and nothing under `.forge/secrets/` is read or written. It serves on its own port, on a state
directory cleared at start, and one `--tests` run holds that directory at a time, so a second run refuses rather than clear the state under a
running one ([`src/tooling/cf/README.md`][cf-local]). An app's browser set and `observe` boot this way, so a clean checkout runs them with no
setup. A launcher that does not go through `forge cf dev` takes the same values from `loadFixtureEnv`.

**A test run takes no per-run `--var`.** The one value that changes from run to run is the origin, and `--origin` already sets `SITE_ORIGIN`;
every other value is set by the test layout and belongs in `env.test`. A shell variable named like a served var never reaches wrangler, which
would bind it over the committed value.

<!-- rule:forge-cf-dev-refuses-unready-secrets --> **Wrangler only warns on a missing required secret and boots with it undefined**, so forge checks
first. Drift in the served environment's `secrets.required`, selectors or `vars` is refused naming each key and the edit that settles it, with
`forge cf sync --commit` beside a `secrets.required` problem only. A missing or invalid local value, a file at fault or a stray secret file is
refused with the report `forge cf secret status` prints, built by the same function, which names keys and never a value. A root slot not yet
generated is no refusal, because `forge cf dev` generates it.

### 1j. Forge calls the Cloudflare API itself

**Every `forge cf` and `forge db` verb that reads or changes an account's resources calls the Cloudflare REST API through forge's own client**,
never a `wrangler` or `cf` subcommand: bindings, D1, KV, R2, queues, zone rules, secrets and backups. One client holds the token, the retries, the
paging and a valibot schema for every response, and one resolver picks the account (§1d). A CLI between forge and the API would add a subprocess,
a JSON-over-stdout contract and a second account resolver.

**Wrangler stays for what only it does: bundling, uploading the Worker, the local runtime, type generation and the config format.** `forge cf dev`
runs `wrangler dev`, and `forge cf build --dev` runs `wrangler deploy --dry-run`, which bundles and uploads nothing. `forge cf deploy`, `upload`
and `preview` are the one exception to the rule above: run only by Workers Builds (§2), each bundles with a dry run first, then uploads the
Worker through `wrangler deploy`, `versions upload` or `preview`. The gate runs `wrangler types`. A new verb that only talks to the API adds an
endpoint to the client, not a subprocess.

**Cloudflare's `cf` CLI does not replace wrangler here.** Its `dev`, `build` and `deploy` hand off to Vite or to wrangler, so wrangler would stay
underneath. It refuses to load `cloudflare.config.ts` under Bun, and it loads the nearest config for every command, so it cannot run in a forge
app's tooling. Its config is a TypeScript program, not data: `--commit` could not splice an id into it (§1g), `cf deploy` writes no id back, and
`switch (ctx.mode)` replaces the `env.<name>` inheritance that `gen env`, the account resolution, the D1 restatement and every `validate-*` step
read. **Wrangler's config is forge's real coupling to wrangler**, read across `tooling/cf`, `tooling/db` and the gate, not its subprocesses.

**The decision reopens when any of these holds:**

- `cf` loads `cloudflare.config.ts` under Bun, or forge apps run their tooling on Node.
- Cloudflare declares the Build Output layout (`.cloudflare/output/v1/`) and `wrangler.config.ts` stable, so the armed-build check (§2)
  could read Build Output instead of running `wrangler deploy --dry-run`.
- Cloudflare deprecates `wrangler.jsonc` for Workers projects.

The migration is then an epic of its own: one config source read from `wrangler.jsonc` or from `cloudflare.config.ts` evaluated per mode,
resource ids written back as data the config imports, `--env` renamed `--mode` across every verb, and the gate steps rebased on that source.

---

## 2. An armed build is never deployed

An armed build is one built under the `forge-dev` condition with `__FORGE_DEV__` defined ([`NAMESPACES.md`][n-5i] §5i);
[`src/tooling/cf/README.md`][cf-local] lists the builds that arm a Worker.

<!-- rule:forge-cf-no-ambient-dev-condition --> **An armed build sets the condition in its child process only, because a deploy inherits an exported
one.** A shell whose `WRANGLER_BUILD_CONDITIONS` carries `forge-dev` would bundle every development module into each deploy started from it, and so
would an env file that wrangler loads.

<!-- rule:forge-cf-armed-never-deployed --> **`validate-deploy-unarmed` refuses each way a deploy could ship an armed Worker**, on the `static`
tier, with no option that removes it; `forge cf build --dev` writes only under `.forge/` and marks what it writes.

<!-- rule:forge-cf-deploy-through-forge --> **Every committed deploy goes through forge, because only forge judges the bundle wrangler uploads.**
Each of its deploy commands, which [`src/tooling/cf/README.md`][cf-readme] lists, refuses every setting above, then builds the Worker in a dry run
and refuses any development module, armed file or armed banner in it before wrangler uploads anything. Wrangler uploads its own later build, so the
judgment holds only while that build is deterministic. Wrangler run directly, or through its GitHub action, uploads a bundle nothing judged.

<!-- rule:forge-cf-wrangler-args-forge-owned --> **Forge builds wrangler's arguments; it passes none of yours.** Each deploy verb takes a flag per
use case and refuses any other, and anything after `--`, before any request or spawn, so a wrangler flag forge never judged cannot reach a deploy.
Each forwarded value travels as one `--flag=value` token, so a value cannot smuggle a flag in. `forge cf dev` builds its arguments from a built-in
profile, `.forge/settings.json` and its own `--ip`, `--port` and `--origin`, none of which a deploy verb reads. Workers Builds can rename the upload
through `WRANGLER_CI_OVERRIDE_NAME`, sending it to a Worker forge never judged, so a deploy verb refuses one that differs from the config's Worker.

<!-- rule:forge-cf-deploys-only-in-workers-builds --> **An app is deployed only by Workers Builds, from a pushed commit or a build retried in the
dashboard**, because a deploy from a developer's machine ships a tree no one pushed, built by a toolchain no build log records. Workers Builds
injects `WORKERS_CI=1` into its commands, and a laptop, an agent workspace or another CI, GitHub Actions included, does not, so the variable is how
a deploy verb tells where it runs. A judged bundle that uploads nothing is safe anywhere, so it is run before a push. A refusal that needs a
deploy names a push to the connected branch, a retried build or a traffic split set in the dashboard, never a command. Bindings, secrets and
settings are reconciled through `forge cf sync`, which never uploads the app. The variable stops an accident, not a determined person: a token
holding Workers Scripts Edit can deploy through wrangler itself, so the boundary that holds is the token.

**`warden/claude/settings.json` denies no deploy command.** `validate-deploy-unarmed` and `forge cf sync --check`
([`src/tooling/cf/README.md`][cf-builds]) judge committed deploys only, and the fleet settings assume an agent's workspace holds no Cloudflare
credential; a consumer whose does may add a deny in `settings.local.json`.

---

[bt-2g]: ./BUILD_TOOLING.md#2g-createcloudflareworkersteps--the-fleet-preset
[bt-8]: ./BUILD_TOOLING.md#8-an-apps-development-relaxations
[cf-before-deploy]: ../src/tooling/cf/README.md#before-deploying-an-environment
[cf-bindings]: ../src/tooling/cf/README.md#reconciling-account-bindings
[cf-builds]: ../src/tooling/cf/README.md#checking-the-workers-builds-deploy-commands
[cf-credentials]: ../src/tooling/cf/README.md#setting-up-credentials
[cf-local]: ../src/tooling/cf/README.md#running-the-app-locally
[cf-pipeline]: ../src/tooling/cf/README.md#running-the-checks-in-the-deploy-pipeline
[cf-readme]: ../src/tooling/cf/README.md
[fs-7]: ./FORGE_STRUCTURE.md#7-pre-10-api-evolution
[n-5i]: ./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[ram-7b]: ./ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[warden-readme]: ../warden/README.md
