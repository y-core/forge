---
title: Cloudflare tooling
description: "The decisions behind `forge cf`: how it reconciles a Worker with Cloudflare, guards secrets, edits config and generates the env schema, and why only Workers Builds deploys, never an armed Worker."
audience: consumer
defers:
  - docs/BUILD_TOOLING.md
  - docs/NAMESPACES.md
  - src/tooling/cf/README.md
---

# Cloudflare tooling

## 1. Reconciling a Worker with Cloudflare

### 1a. Reports by default, writes on commit

**Every `forge cf sync` verb reports and changes nothing unless `--commit` is given**, and no other flag mutates. No `status` or `--dry-run` verb
exists, because each would be the default.

**A report claims only what it looked at**, because a row that claimed more would let an operator trust a check that never ran.

### 1b. The verb and object grammar

**Repository-level commands (`verify`, `release`, `curate`) are bare verbs; `cf`, `assets`, `db` and `auth` are domain nouns.** Under `cf` the
grammar is `cf · verb · object`, and **`account` and `zone` are the objects because they are Cloudflare's scopes** for both API paths and token
permissions. **`secret` and `maintenance` are object groups named ahead of their verbs**, because each addresses one Worker and so belongs to
neither scope.

**The maintenance switch is a Worker secret, not a KV key or a var.** A secret write deploys at once, where KV can serve the old value for a minute
or more, and it survives every deploy of the upgrade it covers.

**`forge cf apply` takes the whole production deployment as its object, and each step calls that verb's runner, never a subprocess**, so `apply`
holds no reconcile logic of its own. Its steps and their order are
[`src/tooling/cf/README.md`](../src/tooling/cf/README.md#running-the-checks-in-the-deploy-pipeline)'s.

**`--commit` runs only inside Workers Builds (§2), and the bundle is judged ahead of the migrate step**, so no refused deploy leaves a migrated
schema behind.

**The migrate step is injected, because `tooling/db` imports `tooling/cf`** and the reverse import would add a namespace edge.
`tooling/root/root.ts` supplies it to `createCfCommands({ migrate })`.

### 1c. The id is the binding's identity

**A binding is looked up by its configured id first, and by name only after**, and a resource found by id is neither created nor written back. An R2
bucket and a queue have no id forge can write, so an explicit `bucket_name` or `queue` is the identity.

**A name match is adopted silently only when the name proves the resource is the project's.** A match by name alone can bind another project's KV
namespace or D1 database. Any other match reads `would-adopt`, which blocks `--commit` until `--commit --adopt` takes it and writes its id, so every
later run matches by id.

**A var or a secret keeps its local name, and a separately created binding is named `PROJECT_BINDINGNAME`**, in DNS form where the type takes only
DNS-shaped names. The project prefix is what later proves ownership (§1f).

**`--commit` writes only what it can resolve without guessing.** It never writes D1 entries it would have to invent for an environment, checks or
changes a D1 jurisdiction, creates a preview database, or changes a Workers Builds deploy command. `BUN_VERSION`, from `packageManager`, is the one
remote value it overwrites.

**Where a resource lives is the app's choice.** Forge requires, recommends and defaults to no jurisdiction or region, and passes a declared one
through for Cloudflare to judge. A D1 entry's `jurisdiction` is sent when its database is created. An R2 entry's goes with every request, because
Cloudflare holds each jurisdiction's buckets apart and two may share a name.

**A dry run reads `drift` wherever `--commit` would write the config**, a missing or stale id matched by name included, so `--check` never passes a
config the next `--commit` changes.

**A configured id the account lacks is `refused`, never replaced**, unless the resource's name finds it.
The token may reach the wrong account, and an empty database in place of the real one would then take the deploy. An id that is not in Cloudflare's
form is a placeholder, and `--commit` still creates its resource.

**`forge cf sync` provisions one remote environment: production, the top-level bindings of `wrangler.jsonc`.** No KV, D1, R2 or queue entry of an
`env.<name>` block is provisioned, and forge provisions no second remote environment.

<!-- rule:forge-cf-local-env-never-remote --> **`dev` and `test` are local, served by `forge cf dev` and `forge cf dev --tests` alone.** `test`'s
state is cleared at start and its secrets are committed fixtures, and `dev`'s values are a developer's own. A `dev` or `test` Worker on Cloudflare
would therefore hold local values where deployed secrets belong, and bindings no run reads.

### 1d. Secrets are never read back or echoed

**A secret value never reaches a row, a log line or the terminal**, failure details included, because Cloudflare errors can echo the payload.
Cloudflare never returns a secret's value, so a deployed secret is compared by name only: a present provided secret reads `unverified`, and a
deployed name no declaration holds reads `stale`. A stale name is never a step a deploy waits on, and is deleted only when named.

<!-- rule:forge-cf-sync-pushes-no-local-secret --> **A deployed secret's value never comes from a local file**, because a developer's local value is
not a deployed environment's, and any agent in the workspace can read it (§1i). A root's slots are generated where they are stored, and a provided
value reaches a deployed Worker only through `forge cf secret set NAME --env X`, from stdin.

**`forge cf sync` reconciles each wrangler environment's Worker separately, in one write per Worker**, because each secret write deploys a new
version. `forge cf secret status --env X` renders the same comparison, so there is one remote check and two views of it.

**A Worker that does not exist yet is drafted as a deny-all stub before its first secret is written**, with its `workers.dev` route and preview URLs
off. Wrangler's own draft leaves the `workers.dev` route as it finds it, so that draft could be served until the first real deploy.

**A var is reported, never pushed**, because `wrangler deploy` sets it from `wrangler.jsonc`. A root's `{ROOT}_ACTIVE` selector is a var for that
reason: which slot is active is a committed change.

**Credentials are the `CLOUDFLARE_API_TOKEN` variable and an account resolved as wrangler resolves it**, for every `forge cf` and `forge db` verb
([`src/tooling/cf/README.md`](../src/tooling/cf/README.md#setting-up-credentials)). Workers Builds injects no `CLOUDFLARE_ACCOUNT_ID`, so a build
authenticates with the token alone. `forge cf sync` reconciles one account per run.

**No flag takes the token or the account, and no file holds one.** A token on a command line lands in shell history.

<!-- rule:forge-cf-secret-writes-not-in-workspace --> **A deployed environment's secrets are written from its deploy pipeline or the host, never a
workspace.** A Workers Scripts Edit token in a workspace lets an agent deploy any code. A workspace is the shell where `IS_SANDBOX=1`, and the
refusal comes before any config or credential is read, so the answer is the same with or without a token. The local and read-only forms still run
there, because a local value is throwaway.

**`forge cf deploy`, `upload` and `preview` check the deployed Worker's secrets before they build**, `--check` included. An uploaded version can be
promoted and a preview runs under the same secrets, so neither may skip the check deploy runs. **`forge cf secret status --check` fails only on what
`forge cf sync --commit` cannot settle**, so a pipeline runs status, sync and deploy in that order, and a first deploy passes. The pipeline is
[`src/tooling/cf/README.md`](../src/tooling/cf/README.md#before-deploying-an-environment)'s.

### 1f. Forge owns only its marked rules

**A zone phase is merged, never replaced.** Forge owns exactly the refs it names (`forge:firewall:allow`, `forge:redirect:apex`), and every other
rule is foreign and written back as read, in place. **The `ref` is the only claim**: a rule without one is foreign even when it is exactly what a
forge builder writes. Recognizing rules an earlier forge left unmarked would be a compatibility path, which forge does not ship before v1.0.0
([`FORGE_STRUCTURE.md` §7](./FORGE_STRUCTURE.md#7-pre-10-api-evolution)).

**An R2 lifecycle sync touches only forge's rule the same way.** The zone write and the lifecycle write each replace the list the run read with no
precondition, so a dashboard edit between the read and the write is lost. The release order is
[`ROUTING_AND_MIDDLEWARE.md` §7b](./ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order)'s.

**`cf sync zone` reports Worker routes and never writes them**, because `wrangler deploy` creates them.

**Forge owns the account resources its prefix names, as it owns its marked zone rules.** A prefixed KV namespace, D1 database, R2 bucket or queue
that nothing in `wrangler.jsonc` declares reads `remote-only`, unless a longer prefix of another Worker on the account matches it. Under
`--no-prefix` no name proves ownership, so orphan reporting is off. **An orphan is deleted only by name, with its data loss acknowledged, and never
from a workspace.** A bucket that still holds objects is refused before any write, because Cloudflare deletes only an empty bucket and `cf sync`
adds no path that empties one.

**R2 orphans are looked for only outside any jurisdiction and in those the config declares**, because Cloudflare lists one jurisdiction at a time.
A bucket in any other goes unreported. A prune is refused for a name that two of those listings hold, or while one of them failed, because the name
alone does not say which bucket to delete.

<!-- rule:forge-cf-prune-needs-sole-prefix --> A name that another Worker's equal or shorter prefix also matches may be that Worker's: `my-app` and
`my_app` derive one prefix, and `shop`'s binding `ADMIN_DB` looks like `shop-admin`'s `DB`. So while a Worker `shop` exists, `shop-admin`'s orphans
are deleted by hand.

### 1g. Config edits are surgical or refused

**A write-back to `wrangler.jsonc` is a splice that keeps every byte it does not change**, comments and layout included. An edit a splice cannot
express is refused, naming what is at risk, and `--force` takes a whole-file rewrite and reports what it destroyed. **A Cloudflare Pages config is
refused** before any request: forge supports Workers only.

### 1h. The env schema is generated, never assembled

**The env schema is one committed module that `forge cf gen env` writes from `wrangler.jsonc`**, and the gate holds it to that source
([`BUILD_TOOLING.md` §2g](./BUILD_TOOLING.md#2g-createcloudflareworkersteps--the-fleet-preset)). **Secret names come from the top-level
`secrets.required` alone**, as `wrangler types` reads them, so a name only a named environment declares is optional. No local secrets file is read,
because each is gitignored and differs between machines. The generator core is `@internal`, and `createGenEnvCommand` is the one supported entry
point.

### 1i. Local secrets have fixed paths and one delivery

<!-- rule:forge-local-secrets-owner-only --> **The paths are fixed so that every guard can name them.** The agent settings deny Read on
`.forge/secrets/provided.json` by its path, and only `src/tooling/cf` names the folder, so nothing (variable, flag or config key) moves it. An app
has one root wrangler config, so the folder beside it already names the Worker. A symbolic link anywhere on the path is refused, because it would
send a value outside the folder the guards name.

<!-- rule:forge-local-secrets-gitignored --> **A value is written only where git cannot commit it.** Where no `.git` sits at or above the app,
nothing can commit the file, so the write proceeds. Under one, a git that cannot answer refuses the write, because the file may be one git commits.

**The two files have two owners.** Forge owns `generated.json`: `forge cf dev` fills each declared root's slots and prunes a key no root declares,
since a pruned key is a renamed or removed root. A malformed file is left as it is, since rewriting it would discard every value in it. The
developer owns `provided.json`, and a key there that no provided secret declares is refused, because forge cannot tell a typo from a stale entry.
Any agent in the workspace can read a provided value, so it is a sandbox or least-scope key; the Read deny is advisory
([`warden/README.md`](../warden/README.md)).

**Every value reaches `wrangler dev` through the child process's environment, and nowhere else**, so the Worker receives a local secret only as an
env binding, as Cloudflare delivers a deployed one. How `.dev.vars` and `.env` are shut out is
[`src/tooling/cf/README.md`](../src/tooling/cf/README.md#running-the-app-locally)'s.

**Local settings that are not secrets live in `.forge/settings.json`**, which the developer writes and forge only reads. A var is not a secret, so
the file sits outside `.forge/secrets/` with no mode or git guard. **Only its `dev` section takes `env` and `vars`.** The file is gitignored, so a
clean checkout or CI never sees it, and a test run's values belong where every checkout reads them.

**`--tests` serves the committed `env.test`**, because the test phase is its own environment, apart from dev and production. A config without
`env.test` is refused with no fallback, because `env.dev` or the top level would serve another phase's values to the tests. The secret values are
the committed fixtures from `secrets.fixtures.ts`, so a clean checkout runs the browser set and `observe` with no setup. A launcher that does not go
through `forge cf dev` takes them from `loadFixtureEnv`. **A test run takes no per-run `--var`**: only the origin differs between runs, and
`--origin` sets it.

<!-- rule:forge-cf-dev-refuses-unready-secrets --> **Wrangler only warns on a missing required secret and boots with it undefined**, so forge checks
first. The refusal is the report `forge cf secret status` prints, built by the same function, so it names keys and never a value. A root slot not
yet generated is no refusal, because `forge cf dev` generates it.

### 1j. Forge calls the Cloudflare API itself

**Every `forge cf` and `forge db` verb that reads or changes an account's resources calls the Cloudflare REST API through forge's own client**,
never a `wrangler` or `cf` subcommand. One client holds the token, the retries, the paging and a valibot schema for every response, and one resolver
picks the account (§1d). A CLI between forge and the API would add a subprocess, a JSON-over-stdout contract and a second account resolver. A new
verb that only talks to the API adds an endpoint to the client, not a subprocess.

**Wrangler stays for what only it does: bundling, uploading the Worker, the local runtime, type generation and the config format.** The deploy verbs
are the one exception to the rule above, and run only in Workers Builds (§2). **Wrangler's config is forge's real coupling to wrangler**, read
across `tooling/cf`, `tooling/db` and the gate, not its subprocesses.

**Cloudflare's `cf` CLI does not replace wrangler here**, because it refuses to load `cloudflare.config.ts` under Bun.

### 1k. The wrangler `dev` block holds the dev address

**The committed `dev` block is the one home of the dev profile's address and scheme**, because devctl routes Caddy by its `ip`, `port` and
`local_protocol`, and its doctor judges the bind address there. A second copy in the gitignored settings could serve one address while devctl dials
another, so the settings hold none. The tests profile keeps its address in the settings, since devctl never routes it.

## 2. An armed build is never deployed

An armed build is one built under the `forge-dev` condition with `__FORGE_DEV__` defined
([`NAMESPACES.md` §5i](./NAMESPACES.md#5i-dev-only-relaxations-live-in-relax)); the app's development relaxations it carries are
[`BUILD_TOOLING.md` §8](./BUILD_TOOLING.md#8-an-apps-development-relaxations)'s.

<!-- rule:forge-cf-no-ambient-dev-condition --> **An armed build sets the condition in its child process only, because a deploy inherits an exported
one.** A shell or an env file that carried it would bundle every development module into each deploy started from it.

<!-- rule:forge-cf-armed-never-deployed --> **`validate-deploy-unarmed` refuses each way a deploy could ship an armed Worker**, on the `static`
tier, with no option that removes it. It reads the package scripts, the workflows and composite actions, and each shell script one of them names.
`forge cf build --dev` writes only under `.forge/` and marks what it writes.

<!-- rule:forge-cf-deploy-through-forge --> **Every committed deploy goes through forge, because only forge judges the bundle wrangler uploads.**
Each deploy verb builds the Worker in a dry run and refuses any development module, armed file or armed banner before wrangler uploads anything.

**A bundled file under `.forge/` counts as armed, except a module forge's own asset build wrote directly in it**, because `.forge/assets.ts` is
every app's default. A subfolder stays refused, because `forge cf build --dev` writes its armed bundle to one. Forge knows its own module by the
header, which stops an accident, not a person who forges it.

<!-- rule:forge-cf-uploads-the-judged-build --> **What forge judged is what goes live, because a second build could differ and nothing would look
at it.** **`forge cf preview` still builds again to upload**, because `wrangler preview` takes `no_bundle` only from the config, so its judgment
holds only while that build is deterministic. A `build.command` in the wrangler config also runs again at the upload: it cannot change the judged
bundle, but it can rewrite static assets.

<!-- rule:forge-cf-wrangler-args-forge-owned --> **Forge builds wrangler's arguments and passes none of yours**, so a wrangler flag forge never
judged cannot reach a deploy. Each forwarded value travels as one `--flag=value` token, so a value cannot smuggle a flag in.
`WRANGLER_CI_OVERRIDE_NAME` could otherwise send the upload to a Worker forge never judged.

<!-- rule:forge-cf-deploys-only-in-workers-builds --> **An app is deployed only by Workers Builds**, because a deploy from a developer's machine
ships a tree no one pushed, built by a toolchain no build log records. Workers Builds injects `WORKERS_CI=1` and nothing else does, so the variable
is how a deploy verb tells where it runs. The variable stops an accident, not a determined person: a token holding Workers Scripts Edit can deploy
through wrangler itself, so the boundary that holds is the token.

**Workers Builds deploys an app from the `production` branch and never from `main`**, so going live is a chosen step and not a side effect of
sharing work. No version or tag is involved. The branch only moves forward: nobody commits to it, forces it back or deletes it, and an undo is a
revert on `main`, pushed on. `forge cf sync` reports any other production branch as drift, and no app opts out.

**An app turns preview builds off unless it uses them**, because with them on every push to `main` builds a Preview.

**`production` takes only a commit that is already on `main` and has its own pass of `verify:push`**, so nothing deploys that the team has not
been handed. [`BUILD_TOOLING.md`](BUILD_TOOLING.md#2j-the-checkout-and-the-amend-floor) §2j holds the rule for `main` and for version tags. The
gate runs in the container and the push happens on the host, so the gate leaves a record in the shared git directory and a `pre-push` hook reads
it. **It is a hook, not a GitHub ruleset**, because GitHub Free gives rulesets to public repositories only and an app's is usually private. It needs
only `sh` and git, because the host has neither bun nor forge.

**The hook is installed per repository, and forge offers no global install**, because the other repositories on the host never agreed to it. Its
copy and its setting live in that repository's `.git`. The cost is that a new clone is unguarded until `install.sh` runs there. The container can
write `.git`, so it can change what the hook runs on the host.

**The hook stops a mistake, not a determined person.** `git push --no-verify`, a merge in GitHub's web UI and a machine without the hook all pass it
by, and any process in the container can write a record. A push that gets past it still meets the `runtime` tier, which the Workers Builds build
command runs. Where the repository can have a ruleset, also block force pushes and restrict updates on `main`, `production` and `v*` tags.

**`warden/claude/settings.json` denies no deploy command.** `validate-deploy-unarmed` and `forge cf sync --check`
([`src/tooling/cf/README.md`](../src/tooling/cf/README.md#checking-the-workers-builds-deploy-commands)) judge committed deploys only, and the fleet
settings assume an agent's workspace holds no Cloudflare credential; a consumer whose does may add a deny in `settings.local.json`.
