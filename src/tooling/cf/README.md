---
title: Cloudflare Account and Zone Reconciliation
description: "Reconciles account bindings against what exists and zone rules against a site config, and generates the env schema from both."
audience: consumer
---

# `@y-core/forge/tooling/cf`

Your `wrangler.jsonc` declares a KV namespace, a D1 database and three secrets, and what is actually on your Cloudflare account is whatever a
sequence of dashboard clicks left behind. This namespace reconciles the two, in both scopes Cloudflare divides on: account resources and zone
rules. It also generates your env schema from the same config, and runs and deploys your app with forge's checks around wrangler. Use it before a
deploy, in the gate, and as your `dev` script.

```ts
import { defineEnvConfig } from "@y-core/forge/tooling/cf";
```

---

## Getting started

Run a sync bare, read the table it prints, and then decide:

```bash
forge cf sync            # report the account scope; writes nothing
forge cf sync --commit   # create the missing remotes and write their ids back
```

Every verb reports and changes nothing until you add `--commit`, which permits both kinds of write: creating resources on Cloudflare and editing
your `wrangler.jsonc` ([`CLOUDFLARE_TOOLING.md`][ct-1a] §1a). `forge cf --help` lists the verbs.

**Every verb reads the wrangler config wrangler itself would:** `wrangler.json`, else `wrangler.jsonc`, and it refuses a `wrangler.toml`.
`--config` names another file, or `--wrangler` on `forge cf gen env` and `forge cf sync zone`.

---

## Choosing the account or the zone scope

`forge cf sync` is `forge cf sync account`: the bindings, vars and secrets of the Worker. `forge cf sync zone` reconciles the zone's rules with your
site config ([Reconciling zone rules](#reconciling-zone-rules)). Each report names its scope in its header, and a run on the account scope says
so when a zone config exists that it did not touch. Why the scopes are the objects is [`CLOUDFLARE_TOOLING.md`][ct-1b] §1b.

---

## Reading the report

The table prints the label; `--json` carries the action id.

| label | `--json` action | meaning |
| --- | --- | --- |
| in sync | `in-sync` | verified present on both sides; nothing to do |
| deploy pushes | `deploy-pushes` | the next `wrangler deploy` puts it there; this tool never writes it; a workflow or self-binding this Worker's deploy creates reads this until that deploy |
| drift | `drift` | present on both sides, and the two disagree |
| create on --commit | `would-create` | `--commit` would create it here |
| created | `created` | a write happened — it did not exist and now does |
| adopt on --commit --adopt | `would-adopt` | a name match the project name does not derive; `--commit --adopt` binds it, and `--commit` alone exits non-zero while one remains |
| adopted | `adopted` | a write happened — `--commit --adopt` bound it, writing its id where it has one |
| updated | `updated` | a write happened — it existed and its value was changed |
| remote only | `remote-only` | present remotely and declared nowhere locally, such as an orphan: a resource that carries the project prefix and that no deployment declares |
| unavailable | `unavailable` | the remote target does not exist |
| refused | `refused` | the run refused this entry on purpose and fails; the detail says why |
| error | `error` | the operation failed; the detail carries the cause |
| missing | `missing` | a provided secret the deployed Worker lacks; the detail names the `forge cf secret set` command that sets it; or a resource a binding names that the account lacks — a Hyperdrive config, Vectorize index, dispatch namespace, mTLS certificate, Worker, Pipelines stream, workflow, or a `send_email` destination address that is absent or unverified |
| unverified | `unverified` | a provided secret the deployed Worker holds; Cloudflare never returns its value, so forge cannot compare it |
| stale — kept | `stale` | a secret on the deployed Worker that no declaration holds; deleted only when `--prune`/`--prune-key` names it |
| delete on --commit | `would-delete` | `--commit` deletes it, as `--prune`, `--prune-key` or `--prune-resource` names it |
| deleted | `deleted` | a write happened — `--commit` deleted a secret `--prune` named, or an orphan `--prune-resource` named |

**`unavailable` means a missing remote _target_**, such as a Worker script that is not there. A binding that `--commit` would create reads
create on --commit. What each row claims, and why `Remote: yes` means presence rather than success, is [`CLOUDFLARE_TOOLING.md`][ct-1a] §1a. A
presence read the token lacks the permission for also reads `unavailable`, naming the permission, and never fails the run.

---

## Reconciling account bindings

A binding declared locally and not matched remotely is **offered to be created**, and `--commit` writes its resolved remote id back into the
config. When an id in the config resolves to nothing, the lookup falls back to the name, and the row says which id failed.

**`cf sync` creates the top-level bindings only.** It creates nothing for an `env.<name>` block, so `dev` and `test` stay local and get no remote
resource. For each environment it only checks the D1 entries and fixes their ids ([Setting up a D1 database](#setting-up-a-d1-database)).

A created binding is named after the project and the binding: project `my.app` and binding `CACHE` give `MY_APP_CACHE`, and `my-app-cache` for
an R2 bucket or a queue. A var or a secret keeps its local name. The lookup order and the naming rule are [`CLOUDFLARE_TOOLING.md`][ct-1c] §1c.

**A name the project name does not derive is bound only under `--commit --adopt`.** Such a match may be another project's resource, so it reads
`would-adopt`, and `--commit` alone creates nothing for it and exits `1`. An explicit R2 `bucket_name` or queue name is the identity and binds
with no flag.

**A resource that carries the project prefix and that no deployment declares is an orphan**, reported `remote-only`, and `--check` fails on it.
Delete one with `--commit --prune-resource NAME --prune-data`, since every delete destroys what the resource holds. `IS_SANDBOX=1` refuses
it, and a bucket that still holds objects is refused. Under `--no-prefix` no orphan is reported. The ownership rule is
[`CLOUDFLARE_TOOLING.md`][ct-1f] §1f.

---

## Setting up a D1 database

`cf sync` creates a missing D1 database with its name alone. A database that lives in a jurisdiction, or starts near a region, is created with
`wrangler d1 create` before the first sync, under the name `cf sync` would give it, and `cf sync` then adopts it as its own:

```bash
wrangler d1 create MYAPP_DB --jurisdiction eu   # MYAPP is the project prefix, DB the binding
forge cf sync --commit                          # matches MYAPP_DB by name and writes its id back
```

An entry with an explicit `database_name` is matched by that name instead. A database under a name the project name does not derive is adopted
by `forge cf sync --commit --adopt` once `database_name` says it. `--location` passes a location hint the same way.

**A jurisdiction is fixed when the database is created.** To move an existing database into one, create a new database and move the data
yourself; `cf sync` neither checks a jurisdiction nor changes one.

**A jurisdiction restricts where the database runs and stores data, not who can reach it.** A Worker anywhere in the world can still query a
database in `eu`. Under a jurisdiction the location hint is ignored, and replicas stay inside it.

**Each environment restates its D1 entries, because wrangler gives an `env.<name>` block no binding it does not declare itself.** `cf sync` reports
these as `drift`:

- an environment with no `d1_databases`;
- an environment missing a binding the top level declares;
- an entry whose `database_id` and `database_name` name two different databases.

Write each environment's entries yourself. `--commit` fixes a missing or stale `database_id` from the entry's own `database_name`, and a stale
`preview_database_id` from a `<name>-preview` database; an id that resolves to nothing is reported `unavailable` ([`CLOUDFLARE_TOOLING.md`][ct-1c]
§1c).

A preview database is never created for you: create `<name>-preview` with `wrangler d1 create` and set its id as `preview_database_id`.

---

## Keeping `secrets.required` in step with the declaration

**Wrangler gives an `env.<name>` block no `secrets` block it does not declare itself**, so every environment lists the secrets your app declares
([`src/config/README.md`][config-secrets]) under its own `secrets.required`, both slots of each root included. Each environment also sets every
root's selector in `vars`. `cf sync` reads the declaration from `src/app/secrets.ts` beside `wrangler.jsonc`, or from the module `--secrets` names,
and
reports each disagreement as a note. `--commit` writes the fix into `wrangler.jsonc`:

```bash
forge cf sync --commit                              # declaration at src/app/secrets.ts
forge cf sync --commit --secrets src/secrets.ts     # declaration elsewhere
```

For an app that declares `APP_KEY` and `TURNSTILE_SECRET_KEY`, each environment ends up holding:

```jsonc
{
  "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] },
  "vars": { "APP_KEY_ACTIVE": "A" },
}
```

`--commit` sets `secrets.required` to the declared names in declaration order and adds a missing selector as `"A"`. It never changes a selector
that is already set, and it never removes a var. **Remove a var that has a declared secret's name yourself**: Cloudflare deletes a secret when a
var takes its name. With no declaration at `src/app/secrets.ts`, the run notes that it checked nothing.

**The forge gate holds the config to the declaration on every run.** `createCloudflareWorkerSteps` adds `validate-secrets-config`, which fails each
disagreement above and names the edit that settles it by hand. For a `secrets.required` problem it also names `forge cf sync --commit`, which
settles it too but reconciles the Cloudflare account as well; for a var or a selector it names only the edit. It also adds
`validate-stray-secret-files` and `validate-secrets-boundary` ([`src/tooling/gate/README.md`][gate-secrets]). What each row holds is
[`BUILD_TOOLING.md`][bt-2g] §2g.

---

## First run after cloning

A fresh clone holds no local secret values: they live in `.forge/secrets/`, which is gitignored. Ask forge what is left to set up:

```bash
forge cf secret status
```

It prints one row for each declared secret, with each root's two slots under the root, and the next step for each row that is not ready. It also
prints a row for each local secrets file at fault and each stray secret file. It ends with a verdict: ready, or how many steps remain. It never
prints a value.

| State | Meaning | Next step |
| --- | --- | --- |
| ok | set, and it passes its check | none |
| optional absent | an `optional: true` provided value absent from `provided.json`; the Worker boots with it undefined | none, or `forge cf secret set NAME` to set it |
| unbound | set, but the block `forge cf dev` serves does not list it in `secrets.required`, so wrangler would not bind it | add it to that block's `secrets.required`, or run `forge cf sync --commit`, which also reconciles the Cloudflare account; for an optional secret served from a block a deploy reads, serve `env.dev` instead or remove the value |
| generated on first run | a root's slot that `forge cf dev` has not generated yet | none: `forge cf dev` generates it |
| missing | a provided value absent from `.forge/secrets/provided.json` | `forge cf secret set NAME`; the row names its `source` |
| invalid | a slot that is not a hex key or equals its sibling, a provided value its schema refuses, or a file that is not one JSON object of strings | `forge cf dev` replaces a slot; replace a provided value or fix the file yourself |
| loose permissions | the folder, or a file in it, that someone other than you can read | the `chmod` the row names |
| undeclared | a key in `provided.json` that no provided secret declares | remove the key |
| stray | a `.dev.vars*`, a `.secrets.local.json`, or a `.env*` line that holds a secret or a var, its name matched in any letter case | a root's slot: delete the line, `forge cf dev` generates it; a var: delete the line, `vars` supplies it; a provided secret or a whole file: move the value to `provided.json`, then delete the line or file |
| tracked | a file under `.forge/secrets` that git tracks | `git rm --cached` it, then add `.forge/` to `.gitignore` |
| unignored | git would commit the file | add `.forge/` to `.gitignore` |
| git failed | git could not list the work tree, as with a corrupt index, so whether it commits a file is unknown | repair the repository; the row names git's reason |

1. Run `forge cf secret status`.
2. If a provided value is `missing`, get it from where the row's `source` says, then set it:

   ```bash
   forge cf secret set TURNSTILE_SECRET_KEY
   ```

   Type the value at the prompt, which echoes nothing, or pipe it in. Forge never takes the value as an argument, so it stays out of your shell
   history. It refuses a value that fails the secret's declared schema or equals its committed fixture, unless that value is a Cloudflare
   Turnstile testing secret ([`src/auth/README.md`][auth-turnstile]), and then writes it to `.forge/secrets/provided.json`, creating the folder
   and the file owner-only.

   Use a sandbox or least-scope key, even where the provider calls a key a test key: any agent in your workspace can read the file
   ([`CLOUDFLARE_TOOLING.md`][ct-1i] §1i).
3. If a row prints a `devctl egress allow` line, run it on the host, outside the workspace. It lets the workspace reach the provider's host, which
   the declaration names as `host`.
4. Run `bun run dev`. On the first run `forge cf dev` writes both slots of each root to `.forge/secrets/generated.json` and prints their names.

Expected result: `forge cf secret status` prints `ready` and exits `0`. It exits `1` while any step remains, so a setup script can run it.
`--json` prints the same rows as one JSON document, and `--secrets` names a declaration that is not at `src/app/secrets.ts`.

**These values never leave your machine.** A deployed Worker gets its own values
([Before deploying an environment](#before-deploying-an-environment)).

---

## Before deploying an environment

Each deployed Worker holds its own secrets, and the Workers Builds deploy commands, `forge cf deploy`, `forge cf upload` and `forge cf preview`,
each refuse while the Worker lacks one your app declares. Ask forge what is left for the Worker you are about to deploy:

```bash
forge cf secret status --env staging   # the Worker of env.staging
forge cf secret status --remote        # the top-level Worker
```

To keep values readable under a key you already hold, carry it into its slot before anything generates one
([Carrying an existing key into a slot][adopt-key]).

It prints a row for each slot of each root, each provided secret, each secret on the Worker that no declaration holds, and each place that
environment's wrangler config disagrees with the declaration. It then prints the steps that make the Worker ready, numbered in order, each the
exact command. It reads secret names only and never a value, so its token needs Account → Workers Scripts → Read alone.

| State | Meaning | Next step |
| --- | --- | --- |
| ok | a root's slot exists on the Worker | none |
| missing | a root's slot, or a provided value, that the Worker lacks | a slot: `forge cf sync --commit`; a provided value: `forge cf secret set` |
| unverified | a provided value the Worker holds; Cloudflare never returns a value, so forge cannot compare it | none |
| optional absent | an `optional: true` provided value the Worker does not hold; it never blocks a deploy | none, or `forge cf secret set` to set it |
| stale | a secret on the Worker that no declaration holds, such as a renamed one; kept, and it never blocks a deploy | `forge cf sync --commit --prune NAME` once nothing reads it; `--prune-key` for a `{ROOT}_A`/`_B` slot or a `*_KEY_RING` |
| drift | the environment's `secrets.required` or a selector disagrees with the declaration, or a var has a secret's name | `forge cf sync --commit`; remove a var yourself |

1. Run `forge cf secret status --env staging`.
2. For each provided value it lists, get the value from where the step's `source` says, then set it on the host or in the dashboard, never in an
   agent workspace:

   ```bash
   forge cf secret set TURNSTILE_SECRET_KEY --env staging
   ```

   It reads the value as the local `forge cf secret set` does, checks it the same way, and writes it to that Worker alone, never to disk. It
   also refuses one of Cloudflare's Turnstile testing secrets, under any name, for every deployed Worker
   ([`INPUT_VALIDATION.md`][iv-4a] §4a). It refuses `--env dev` and `--env test`, since both are local. Under
   `IS_SANDBOX=1` it refuses any deployed Worker. If the Worker does not exist yet, it first drafts one that answers every request with a `404`,
   with its `workers.dev` route and preview URLs off.
3. Run `forge cf sync --env staging --commit`. It generates each missing slot in memory and writes it straight to Cloudflare, deletes a stale
   secret only when you name it with `--prune`, and fixes the drift in `wrangler.jsonc`. It never overwrites a secret and never sets a provided one
   ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d). It refuses `--env dev` and `--env test` before any request, since both are local: run
   `forge cf dev`, or `forge cf dev --tests`, for them. Under `IS_SANDBOX=1` it writes no secret to any Worker: each row it would have written
   reads `error`, saying to run it on the host or in the deploy pipeline, and the run exits `1`. The dry run still reports the plan there.
4. Push the commit to the branch the staging Worker's Workers Builds connection deploys. Its deploy command runs `forge cf deploy --env staging`
   ([Running the checks in the deploy pipeline](#running-the-checks-in-the-deploy-pipeline)).

Expected result: `forge cf secret status --env staging` prints `ready` and exits `0`. It exits `1` while any row other than `ok`, `unverified` or
`stale` remains. `--json` prints the same report as one JSON document, never a value.

**Without `--env`, `forge cf sync` reconciles every environment's Worker except `dev` and `test`**, which `forge cf dev` serves and nothing deploys.
Each Worker's changes go to Cloudflare in one write, because every secret write deploys a new version of the Worker. Under a gradual deployment
(10214) or with the latest upload undeployed (10215) that write is refused. Forge then names finishing the split in the dashboard, or a Workers
Builds deploy of the production commit, never promoting the latest upload, which can be a preview.

### Carrying an existing key into a slot

`forge cf secret set {ROOT}_A --adopt` writes a key you already hold into an absent slot, so values sealed, signed or pseudonymized under it still
open: a key's id is derived from its bytes alone. Cloudflare never returns a secret's value, so the key comes from your own copy.

**Adopt before the first `forge cf sync --commit` or `forge cf dev` fills the slot.** Either one generates a fresh key into an absent slot, and
`--adopt` never overwrites one. In Workers Builds, adopt before you push the commit whose deploy command runs `sync --commit`.

```bash
printf %s "$KEY" | forge cf secret set APP_KEY_A --adopt --env staging   # the Worker of env.staging
printf %s "$KEY" | forge cf secret set APP_KEY_A --adopt                 # .forge/secrets/generated.json
```

Expected result: `adopted APP_KEY_A on <worker>`, or `adopted APP_KEY_A into .forge/secrets/generated.json`. Put the active key in `_A`, which
`sync --commit` names active when it writes the selector, and a second key in `_B` in its own run: `--adopt` takes one key per run and refuses a
comma-joined list. A third key has no slot, so re-seal a value sealed under it, and re-index a pseudonym derived under it, before you drop it.

**`--adopt` refuses a slot the target already holds**, and writes nothing: a slot that holds a key is one something may still need, and
`forge cf secret rotate` is the only way to replace it. If `sync --commit` or `forge cf dev` filled the slot first, the key you meant to carry is
not in it, and values sealed under that key stay unreadable until it is in a slot. It also refuses a value that is not a hex key it accepts, naming
the requirement, a value equal to a committed fixture, and a local value equal to the other slot.

### Retiring an optional secret

`forge cf secret delete NAME` removes a provided secret declared `optional: true` from a deployed Worker, such as a one-time bootstrap code once
it has done its job. Run it on the host, never in an agent workspace:

```bash
forge cf secret delete ADMIN_APPROVAL_CODE --env staging   # the Worker of env.staging
forge cf secret delete ADMIN_APPROVAL_CODE --remote        # the top-level Worker
```

Expected result: `deleted ADMIN_APPROVAL_CODE from <worker>`, and `forge cf secret status --env staging` then reports it `optional absent`. A
name the Worker does not hold prints `nothing to delete` and sends no write.

**It deletes only a declared optional secret.** It refuses a required one, which the Worker would fail to resolve, until you declare it `optional:
true`. It refuses a declared root's slot, which only `forge cf secret rotate` replaces. A name no declaration holds belongs to `forge cf sync
--commit`, under `--prune-key` for key material and `--prune` otherwise, and the refusal names the exact command. Its token needs Account → Workers
Scripts → Edit, and under `IS_SANDBOX=1` it refuses before it reads the config.

### Running the checks in the deploy pipeline

End your Workers Builds build command with `forge verify`, after the install and the asset build, so a failing gate stops the build before the
deploy command runs:

```bash
bun install --frozen-lockfile && forge assets build && forge verify
```

Set your Workers Builds deploy command to `forge cf apply --commit` for production, and to the chain for a named environment, its steps joined so
that each runs only when the one before it passed:

```bash
forge cf apply --commit                                                                                               # production
forge cf secret status --env staging --check && forge cf sync --env staging --commit && forge cf deploy --env staging
```

`forge cf apply` covers production only: it takes no `--env` and refuses a set `CLOUDFLARE_ENV`, so a named environment keeps its chain. It runs
`forge cf secret status --remote --check`, `forge cf sync --commit`, `forge cf sync zone --commit`, `forge db migrate --target remote --yes` and
`forge cf deploy`, in that order, and stops at the first step that fails, naming it and the steps it did not run. It skips the zone step when the
site config declares no `zone`, the secrets step when the app declares no secrets, and the migrate step when the config declares no D1 database.
**A command tree built with `createCfCommands()` and no `migrate` runner fails the migrate step on a config that declares D1**, so its apply never
deploys a schema it did not migrate; the `forge` bin wires `createDeployedMigrate()`. It judges the bundle before the migrate step, so a refused
deploy leaves the schema as it was. `--commit` runs only as a Workers Builds command and is refused anywhere else before any step. Without
`--commit`, `forge cf apply` prints the combined plan anywhere, each step's rows in that verb's own words, and exits 1 when `--commit` would stop.

**The pipeline never deletes a secret.** A stale name stays until you delete it on the host, by name:
`forge cf sync --env staging --commit --prune OLD_NAME`. A former root's slot or a `*_KEY_RING` takes `--prune-key` instead, such as
`--prune-key OLD_ROOT_A`, once nothing sealed under it remains.

**`--check` fails only on a missing or invalid provided value**, the one row `forge cf sync --commit` cannot settle, so the command passes on a
first deploy, when no slot exists yet. Without `--check`, status fails on every row that remains, and so does the check `forge cf deploy` runs.

Set `CLOUDFLARE_API_TOKEN` as a build secret. `forge cf sync --commit` reconciles the whole account scope, so the token
needs Account → Workers Scripts → Edit and the permission for each resource type your config declares
([Setting up credentials](#setting-up-credentials)). Under `forge cf apply` it also needs Zone WAF and Dynamic Redirect when the zone step runs,
and D1 when the migrate step does. That step is the `forge db migrate --target remote --yes` of [`src/tooling/db/README.md`][db-scripts].

---

## Rotating a key root

The next rotation of a key root overwrites its old key, so forge generates the fresh value itself and checks the root's guards before it writes
([`CRYPTOGRAPHY.md`][c-7c] §7c). Rotate a deployed Worker on the host or in its deploy pipeline, with a token that holds Account → Workers
Scripts → Edit:

```bash
forge cf secret rotate APP_KEY --env staging   # the Worker of env.staging
forge cf secret rotate APP_KEY --remote        # the top-level Worker
```

1. Run `forge cf secret rotate APP_KEY --env staging`.
   Expected result: two lines, naming the slot it wrote to the Worker and the selector it flipped in `wrangler.jsonc`.
2. Commit `wrangler.jsonc`.
3. Push it to the branch the staging Worker's Workers Builds connection deploys.
   Expected result: once that build deploys, the fresh key seals and signs.

**It reads the deployed Worker, never your commit.** It takes the selector from the version that serves traffic, and the time that selector went
live from Cloudflare's deployment history, and judges each guard from that deployment. It writes the fresh value to the slot that selector does
not name, in one write. That write deploys a new version at once, so the fresh key verifies and opens straight away and signs only once your flip
deploys. It never reads a secret value and never prints one. If the write succeeds and `wrangler.jsonc` then cannot be written, it names the
selector edit to make by hand.

**Run one rotation of a Worker at a time, with no deploy of it in flight.** It reads the serving selector again just before it writes and refuses
if it moved, but a deploy that lands between that read and the write is not seen.

**Under `IS_SANDBOX=1` it refuses every deployed Worker** before it reads your config or a credential
([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d). The local rotation and `--check` still run there.

### When a rotation is refused

It checks in this order and writes nothing until every check passes:

| Refusal | Cause | Action |
| --- | --- | --- |
| `never in a workspace (IS_SANDBOX=1)` | you ran it in an agent workspace | run it on the host or in the pipeline |
| `is not a key root the declaration holds` | the name is not a declared root | use a root the message lists |
| `is not an environment the wrangler config declares` | `--env` names no block under `env` | fix the name |
| `is served only by forge cf dev … and never deployed` | `--env` names `dev` or `test`, which only `forge cf dev` serves | name a deployed environment, or drop `--env` for the top level |
| a `secrets.required` or selector problem, ending `run forge cf sync --commit` | the committed config disagrees with the declaration | run `forge cf sync --commit` |
| a missing credential, naming Workers Scripts Edit | `CLOUDFLARE_API_TOKEN` is unset | [Setting up credentials](#setting-up-credentials) |
| a refusal naming `account_id` and `CLOUDFLARE_ACCOUNT_ID` | the token reaches several accounts or none, and neither states one | [Setting up credentials](#setting-up-credentials) |
| `it is not deployed` | the Worker does not exist or has no deployment | run the `forge cf sync` it names, then deploy through Workers Builds |
| `a gradual deployment is in progress` | the serving traffic is split across versions | finish it in the dashboard: send 100% of traffic to the version that should serve |
| `does not bind … to "A" or "B"` | the serving version has no selector | deploy the selector first |
| `holds no secret …` | the serving version lacks a slot | run the `forge cf sync … --commit` it names |
| `which is not a time` | Cloudflare lists a deployment whose creation time does not parse | try again later; nothing is judged from that history |
| `is waiting for a deploy` | the committed selector differs from the deployed one: an earlier rotation is not deployed | deploy the flip, or revert it in `wrangler.jsonc` |
| `cannot be rotated yet` | a guard has not passed; each one is listed with what it waits for | meet it ([`src/crypto/keyring/README.md`][keyring-rotate]) |
| `a deploy may have landed` | the serving selector moved, or could not be read again, between the guard checks and the write | run the rotation again once that deploy settles |

**`--force` overrides an unmet `ttl` guard and nothing else**, for recovery after a leak. Every token still in flight under the overwritten key
dies, and the command prints that it does. It never overrides another guard or the wait for a deploy.

### Rotating the local values

```bash
forge cf secret rotate APP_KEY
```

With no target, it regenerates the inactive slot in `.forge/secrets/generated.json` and flips `env.dev`'s `APP_KEY_ACTIVE` in `wrangler.jsonc`. It
reads and writes no other selector, so the top-level Worker and a rotation waiting for its deploy keep theirs. The flip reaches a local server
started with `forge cf dev`, which serves `env.dev` unless `.forge/settings.json` names another `env`. `forge cf dev --tests` serves `env.test`,
whose selector stays as committed. It checks no guard, because a local value is
throwaway, and its last line says so. It sends no request to Cloudflare, needs no token and runs in a workspace. It refuses `--force` and `--check`.
It refuses a config with no `env.dev` block, naming the block to declare and `forge cf sync --commit` to set its selector, and an `env.dev` selector
that is not `"A"` or `"B"`.

### Checking key age on a schedule

```bash
forge cf secret rotate --env staging --check            # every key root
forge cf secret rotate APP_KEY --remote --check         # one root on the top-level Worker
```

It prints one row for each root: the deployed and committed selectors, whether a rotation is pending, the age since the deployed flip, the
root's max age and a state, `ok`, `pending` or `overdue`. It exits `1` when any root has been live longer than its `maxAgeMs`, one year when
the root sets none. A pending rotation alone does not fail it. It needs Account → Workers Scripts → Read and writes nothing. Run it from a daily
scheduled job in your CI, so an overdue root fails the job.

**An age marked `≥` is a lower bound.** Cloudflare deletes old versions from a Worker's history, so when forge cannot find the flip, it counts
the age from the oldest deployment it can read, and the row names that deployment. The root still fails once that bound passes its max age, and a
`ttl` guard uses the same bound. An `at-rest` or `pseudonym` guard needs its `swept` or `reindexed` instant at or after that oldest deployment
and not later than now, so an instant left from an earlier rotation does not pass.

**The seal count is not checked.** The other leg of the rotation cadence is 2^32 seals under one purpose, and forge keeps no counter for it. If
you want it enforced, count seals in a store of your own ([`AUTH_MOUNTING.md`][am-7] §7).

### Rolling back past a rotation

**This is an operator note, not a guarantee: forge has not measured it.** A Worker version keeps the secret values it was deployed with, so a
rollback is expected to re-bind that version's slots and selector together, and Cloudflare asks you to force a rollback whose secrets changed
(error `10220`). If that holds, a forced rollback to a version from before a rotation's write brings the key that rotation retired back into
its slot.

---

## Pinning Bun for Workers builds

Workers Builds installs its own default Bun unless the build variable `BUN_VERSION` is set, and it ignores `packageManager`. Pin the version in
the `package.json` beside `wrangler.jsonc`:

```json
{ "packageManager": "bun@1.3.1" }
```

`cf sync` reads `BUN_VERSION` from it and reports a row for each build settings scope: production, and previews when previews are enabled.
`--commit` writes it, overwriting a different value ([`CLOUDFLARE_TOOLING.md`][ct-1c] §1c). A version that is not an exact `bun@X.Y.Z` is
refused. With no `bun@` entry there is no row, and a Worker with no Workers Builds configuration reads `unavailable`.

---

## Checking the Workers builds deploy commands

**`cf sync` reports each Workers Builds deploy command: production, and previews when previews are enabled.** Each scope has its own forge verbs.
Production accepts `forge cf apply --commit` or `forge cf deploy`; `forge cf apply` without `--commit` deploys nothing, so it is `drift`. Previews
accept `forge cf preview`, or `forge cf upload` for a team that switched its previews to version uploads. A command is `in-sync` when it runs a verb
its scope accepts, directly or through a `package.json` script (`npm`, `pnpm`, `yarn` or `bun` `run <name>`, with its `pre` and `post` scripts). It
must also run no forge verb its scope rejects, and nothing in it may run `wrangler deploy`, `wrangler versions upload` or `wrangler preview` outside
`--dry-run`. Anything else is `drift`. That includes a Preview command that reaches `forge cf deploy`, which would replace production on every
branch build, and a production command that runs `forge cf preview` or `forge cf upload`, which never deploys production. The row names the verb,
and the script it was reached through. A command that passes a forge verb `--`, a positional or a flag the verb does not take is `drift` too, since
the verb refuses it before deploying; the row names the arguments and the verb's flags. An unset command is judged as Cloudflare's default, `npx
wrangler deploy` or `npx wrangler preview`.

**Each existing Preview keeps its own copy of the Preview command, so `cf sync` also reports a row for every Preview that pushes build**,
labeled with its branch and judged the same way. Changing the Preview command reaches only Previews created afterward. To change every
existing Preview too, send the change to the Builds API with `?patch_existing_previews=true`
([Update build settings](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/#update-build-settings)). A Preview that
pushes do not build has no row; the report counts these beneath the section, since a manual build or Deploy Hook still runs their command.
With previews disabled, no Preview is read.

**Set a deploy command in the dashboard under Settings > Build**: `--commit` leaves it alone, and `--check` exits 1 while either one is `drift`.
The scripts are read from the `package.json` beside `wrangler.jsonc`. A token without Workers CI leaves the commands unchecked, and the report
says so beneath the section.

---

## Setting up credentials

Every verb that reaches Cloudflare, here and in `forge db`, needs one environment variable, the API token:

```bash
export CLOUDFLARE_API_TOKEN=…    # a token holding the permissions below
```

No flag takes it. A missing token is refused before any request, naming the variable and the permission that verb needs, never a value.

**The account is found as wrangler finds it**, so you state it only when the token alone does not settle it. Forge takes the first of:

1. `account_id` in `wrangler.jsonc`, for the environment the verb selects; an `env.<name>` block inherits the top-level one.
2. `CLOUDFLARE_ACCOUNT_ID`.
3. The one account the token reaches.

If the token reaches several accounts, or none, the verb refuses and lists the accounts it found. Set `account_id` in `wrangler.jsonc`, or export
`CLOUDFLARE_ACCOUNT_ID`. Where `CI` or `WORKERS_CI` is set, the list shows each account's id without its name.

**`forge cf sync` reconciles one account per run**, so it refuses environments whose `account_id`s differ from the top level's. State
`account_id` at the top level, which every environment inherits. Why forge resolves the account this way is [`CLOUDFLARE_TOOLING.md`][ct-1d] §1d.

The account scope needs one account permission per resource type it touches: **Read** for a status run, **Edit** for `--commit`:

| touching | permission |
| --- | --- |
| a Worker's settings, secrets, rate limits | Workers Scripts |
| KV namespaces | Workers KV Storage |
| D1 databases | D1 |
| R2 buckets | Workers R2 Storage |
| queues | Queues |
| a Worker's Workers Builds variables (`BUN_VERSION`) and deploy commands | Workers CI — **Write**, not Edit, for `--commit` |

The Workers Builds API accepts only a **user-scoped** token: an account-scoped one is refused as "Invalid token" even when it carries Workers CI.
The dashboard lists that permission as "Workers Builds Configuration".

**An auth failure does not tell you which.** Cloudflare returns one code for a token it rejects and for a valid token missing a permission, so the
row names both, with Cloudflare's error code; it does not print Cloudflare's message. To separate them without guessing, ask Cloudflare about the
token itself:

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  https://api.cloudflare.com/client/v4/user/tokens/verify; echo "EXIT:$?"
```

A `success: false` there is the token; a `success: true` alongside a failing sync is a missing permission.

**Keep the token out of `.forge/secrets/provided.json`.** It is a CLI credential, not a Worker secret ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d), and
`provided.json` refuses a key that no provided secret declares.

---

## Reconciling zone rules

```bash
forge cf sync zone --config config/site.config.ts   # read-only report, the default
forge cf sync zone --commit                         # writes forge's own rules, keeps every other
forge cf sync zone --check                          # exit non-zero on drift, for the gate
forge cf sync zone --wrangler path/to/wrangler.jsonc # the wrangler config whose routes the report checks
```

It reads the `zone` block of a [`@y-core/forge/site`][site-readme] config and reconciles two phase entry point rulesets:
`http_request_firewall_custom` for the route-derived allow-list, and `http_request_dynamic_redirect` for a host-to-apex redirect.

**Forge owns only the rules it marked.** Each of its rules carries a `ref`, `forge:firewall:allow` or `forge:redirect:apex`, and forge owns exactly
those two refs. Every other rule in the phase — one you wrote in the dashboard, AI Crawl Control's block rule, another tool's, any other `ref` such
as `forge:other` — is foreign, and `--commit` writes it back unchanged, with its `id` and in its place ([`CLOUDFLARE_TOOLING.md`][ct-1f] §1f). The
report has one row per rule, with an `Owner` column: forge's rows read `in sync`, `create`, `update` or `delete on --commit`, foreign rows read
`kept` and never count as drift. A phase holding only foreign rules is never written, and an existing ruleset keeps its description.

**A rule without forge's `ref` is foreign, whatever it holds.** One identical to what forge writes for the current config is kept beside forge's
marked rule and never claimed, so delete such a duplicate in the dashboard.

**Forge never reorders a foreign rule.** Cloudflare advises that AI Crawl Control's rule go first in the firewall phase; that move is yours, in the
dashboard, and later syncs keep it. Before the first `--commit` on a production zone, run the dry run and check every foreign rule reads `kept`.

**Run `forge cf sync zone --commit` before you push and deploy**, and put `--check` in the gate so that a forgotten sync fails locally. Why the
order runs one way is [`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b.

**The report closes with a "Worker routes" section.** It flags a top-level `routes` or `route` entry whose host is neither the site origin's host
nor a `zone.redirect.from` host, and flags the origin host when no route serves it; `workers_dev` serves a `*.workers.dev` origin. The section is
report-only, because `wrangler deploy` creates routes and custom domains, and it never changes the exit code, `--check` included.

Credentials are `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN`, read from the environment; either missing is refused before any call is made.
`--zone-id` names the zone for one run instead. A zone id is not a credential, so it may sit on a command line.

**No single permission covers both phases:** the firewall phase needs Zone → _Zone WAF: Edit_, the redirect phase Zone → _Dynamic Redirect: Edit_,
and both need Zone → _Zone: Read_.

**Zone read access is not ruleset access.** A token valid, active and scoped to the right zone still reads the phase entry points as HTTP 403, code
10000 "Authentication error", with no hint that a _different_ permission is missing. The permission that unlocks both phases at once is
account-scoped: **Account → _Account Rulesets: Edit_**. Both phases failing together is the signature; a missing per-phase zone permission fails
only one.

---

## Aging out backups in R2

`forge cf sync lifecycle` keeps one R2 lifecycle rule on a bucket: it deletes objects under a prefix after `--expire-days`, and moves them to
Infrequent Access after `--ia-days`. R2 does the work itself, so pruning old D1 dumps by age costs your Worker nothing:

```bash
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30            # show the rule as it is and as wanted
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30 --commit   # write it
```

**`--bucket` takes the `r2_buckets` binding or the bucket's own name.** Pass `--prefix` the prefix `forge db backup` was given,
`d1-backups` by default, so each dump and its `.json` sidecar expire together.

Forge's rule has the id `forge-d1-backups` for the default prefix, and every other rule on the bucket is kept ([`CLOUDFLARE_TOOLING.md`][ct-1f]
§1f). A move to Infrequent Access that would come no earlier than the expiry is refused, and so is an empty `--prefix`, which would cover the
whole bucket. An expiry deletes data, so its `--commit` is refused in a workspace (`IS_SANDBOX=1`). The token needs Account → Workers R2 Storage →
Edit.

## Generating the env schema

`forge cf gen env` reads the wrangler config and emits one committed module holding a runtime valibot `EnvSchema` and a compile-time
`type Env` — a schema-first replacement for the env half of `wrangler types`. It is one third of the standard three-part env setup, whose full guide
is [`src/config/README.md`][config-readme]:

1. **`config/env.config.ts`**: optional hand-written policy, exporting `envConfig = defineEnvConfig({...})`: `optional: new Set(["RATE_LIMITER"])`
   for bindings absent under `wrangler dev`, or `refinements: { ANALYTICS_ID: { minLength: 8 } }` for per-var constraints.
2. **`src/app/env.schema.ts`** — the generated module, committed and regenerated whenever `wrangler.jsonc` bindings change.
3. **`validateBindings(EnvSchema)`** ([`@y-core/forge/context`][context-readme]) — registered as middleware, so the contract is enforced on the
   first request.

**Secret names come from the top-level `secrets.required`**, which `forge cf sync --commit` writes from your declaration
([Keeping `secrets.required` in step with the declaration](#keeping-secretsrequired-in-step-with-the-declaration)). A config with no `secrets`
block types no secret.

Run it as a script; `forge cf gen env --help` lists the flags that move each path above. Keep the flag in a script that moves a path:

```json
{ "scripts": { "gen:env": "forge cf gen env --out src/app/env-schema.ts" } }
```

A typical generated module, written by that script:

```ts nocheck
// GENERATED — do not edit; run `forge cf gen env --out src/app/env-schema.ts`.

import { createVouchedCheck, v } from "@y-core/forge/validation";

/** The Worker's binding/var surface as a type — inferred from `EnvSchema`. */
export type Env = v.InferOutput<typeof EnvSchema>;

/** The Worker's binding/var surface as a runtime valibot schema. */
export const EnvSchema = v.object({
  MY_KV: v.pipe(
    v.custom<KVNamespace>(() => true),
    createVouchedCheck((x) => typeof x === "object" && x !== null, "must be a KV namespace binding"),
  ),
  API_BASE_URL: v.string(),
  SITE_ORIGIN: v.optional(v.string()),
});

declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
```

**The header names the command that regenerates this file.** Copy it rather than retyping it.

**The closing `declare module` block is what checks your `createEnvRef()` names.** Once the module is in the program, `createConfig` refuses a name
it does not declare; [`src/config/README.md`][config-readme] shows what that looks like.

**A name that only a named environment declares is emitted `v.optional(...)`**, as `SITE_ORIGIN` is above, a binding as well as a var. **A var an
environment gives another type is emitted as the union**, `v.union([v.string(), v.number()])` for a `PORT` that is `"8080"` at the top level and
`8080` in `env.production`, so validation passes in every environment, as `wrangler types` types it.

**Declare a var set only in the dashboard in `optional`**, and leave it out of `wrangler.jsonc`. A name in `optional` that nothing else declares
is emitted as an optional string var, and a name that is also a top-level `vars` key makes the command throw ([`BUILD_TOOLING.md`][bt-2g] §2g).

The command formats the module with `bun fmt` under your own formatter config before writing it, so the generated file passes the lint gate. A
failed format pass writes the file unformatted and logs a warning.

**The gate holds the committed file to `wrangler.jsonc`.** `createCloudflareWorkerSteps` runs `validate-env-schema`, which fails when the file is
missing or differs and names the command to run. `forge verify --fix` rewrites it. A script that moves a path states the same path to the row, as
`envSchema: { out: "src/app/env-schema.ts" }`.

### The rate-limit table

**Each `ratelimits` entry's window is emitted as `RATELIMITS`**, beside `EnvSchema`, so code that needs a limit's period reads the one
wrangler declares rather than restating it:

```ts
export const RATELIMITS = {
  MAIN_LIMITER: { limit: 100, period: 60 },
} as const;
```

**A binding keeps one `period` across environments** ([`SECURITY_HARDENING.md`][sh-4e] §4e). Generation fails, naming the binding and the
environment, when an `env.<name>` block changes it; give the other period its own binding name. An environment may set its own `limit`, and
`RATELIMITS` carries the top-level one.

**A `simple.period` other than 10 or 60 fails generation, naming the binding**, as a missing one does, because Cloudflare enforces no other.
`validate-env-schema` holds the table to `wrangler.jsonc` like the rest of the module, so a changed period fails the gate until you regenerate.

### Typing a binding `gen env` leaves out

An `unsafe.bindings` or `logfwdr` binding gets no `EnvSchema` entry, so `validateBindings` does not check it. The binding is still on `env`; only
its type is missing, so add it to the generated type yourself:

```ts
import type { RateLimit } from "@y-core/forge/security";
import type { Env as GeneratedEnv } from "./env.schema";
export type Env = GeneratedEnv & { LIMITER: RateLimit };
```

- **`unsafe.bindings`**: an entry's `type` can be any string, so there is no binding type to derive from it.
- **`logfwdr`**: `wrangler types` emits only a fixed `LOGFWDR_SCHEMA: any`, whatever the config names.

A `pipelines` binding is typed `Pipeline<PipelineRecord>`, the generic type, because the record schema lives on the account.

### Binding another Worker's entrypoint

**A `services` entry binds another Worker, and its `entrypoint` names one of that Worker's exported entrypoints.** A central-mode app reaches the
auth host's back channel this way ([`docs/AUTH_MOUNTING.md`][am-9] §9):

```jsonc
{ "services": [{ "binding": "AUTH", "service": "auth-forge", "entrypoint": "AuthBackChannel" }] }
```

`service` is the other Worker's `name`, and `entrypoint` the class it exports. Without `entrypoint` the binding reaches that Worker's default
`fetch`, which for an auth host serves the public pages and never the back channel.

**`forge cf gen env` types the binding as a `Fetcher`**, and `validateBindings` refuses an env where it is missing with
`Invalid environment: AUTH: missing`, and one where it is not an object with `Invalid environment: AUTH: must be a service binding`. A
`Fetcher` names no entrypoint's RPC methods, so narrow the binding's type yourself where the app calls them, as for a binding `gen env` leaves
out:

```ts
import type { AuthBackChannelBinding } from "@y-core/forge/auth/relying";
import type { Env as GeneratedEnv } from "./env.schema";
export type Env = Omit<GeneratedEnv, "AUTH"> & { AUTH: AuthBackChannelBinding };
```

---

## Running the app locally

**Run `forge cf dev` wherever you would have run `wrangler dev`.** It is `wrangler dev` with forge's development relaxations switched on, so the
`dev` script keeps its asset build and swaps only the last command:

```json
{ "scripts": { "dev": "forge assets build && forge cf dev" } }
```

**`forge cf dev` takes no wrangler flag.** It serves one of two built-in profiles, the same on every machine and in CI:

| Profile | Started by | Environment | Origin | Live reload | Interactive prompt | State |
| --- | --- | --- | --- | --- | --- | --- |
| `dev` | `forge cf dev` | `dev` | `https://127.0.0.1:8787` | on | on | `.wrangler/state` |
| `tests` | `forge cf dev --tests` | `test` | `https://127.0.0.1:8788` | off | off | `.wrangler/test-state`, cleared at start, one run at a time |

Both serve https with wrangler's own self-signed certificate, whatever the config's `dev.local_protocol` says. Both set `SITE_ORIGIN` to the
profile's origin, the served one unless `.forge/settings.json` names another, over any other value, as `serveWorker` does
([`src/testing/README.md`][testing-workerd]). Its flags are `--tests`, `--secrets <module>`, and `--ip`, `--port` and `--origin`, which
override the served profile for one run. Any other flag, and anything after `--`, is refused before wrangler starts.

**`forge cf dev --tests` holds its state directory while it runs.** Before clearing the directory, the run creates `<state directory>.lock`
beside it. The lock records the run's host, pid, port, origin and start time. A second `--tests` run on the same directory refuses with those
details, exits 1 and clears nothing. This holds on any port and from any container sharing the checkout. The running server refreshes the lock
every 5 s and deletes it when wrangler exits. `forge db --tests` and `forge auth --tests` keep reading the directory while it runs.

**Ctrl-C and a SIGTERM to the process group still release the lock.** While it holds the lock, forge holds SIGINT and SIGTERM off until wrangler
exits. It then deletes the lock and exits with wrangler's code, or 1 when a signal ended wrangler. A SIGTERM sent to forge's pid alone therefore
stops nothing. Wrangler keeps serving, and forge keeps holding and refreshing the lock until wrangler exits.

**A lock left by a killed server is taken over, so nothing needs deleting by hand.** A server killed outright, as by SIGKILL, leaves its lock
behind. The next run takes it over at once when the holder's process is gone on the same machine. Otherwise it takes it over once the lock goes
20 s without a refresh. One run takes over at a time, through `<state directory>.lock.takeover`, and a lock still refreshed is never deleted. The
lock sits inside `.wrangler/`, so keep `.wrangler/` in your app's `.gitignore`.

**`forge cf dev` passes your app's declared secrets to wrangler in its environment.** Before wrangler starts, it:

1. Checks the served environment's `secrets.required`, root selectors and `vars` against the declaration. On a mismatch it refuses, naming each key
   and the edit that settles it, with `forge cf sync --commit` beside a `secrets.required` problem only. `env.dev` and `env.test` list the optional
   secrets too, so wrangler binds one you set; for one you leave unset, wrangler prints a missing-secret warning and the Worker boots with it
   undefined, as it would deployed.
2. Generates each root slot that is missing or invalid in `.forge/secrets/generated.json`, and prunes a key that no root declares. It prints the
   names, never the values.
3. Refuses while `forge cf secret status` has a step left, and prints that report ([First run after cloning](#first-run-after-cloning)).

It then runs `wrangler dev` with every value in the child process's environment and `--env-file` naming an empty file, so a `.dev.vars` or a
`.env` supplies nothing. A root's selector comes from `vars` in `wrangler.jsonc`. Why the paths are fixed and the delivery is one is
[`CLOUDFLARE_TOOLING.md`][ct-1i] §1i.

### Overriding a profile in `.forge/settings.json`

**`.forge/settings.json` overrides either profile, key by key.** The file is optional and absent until you create it. `.forge/` is gitignored, so
each developer keeps their own. Its sections are `dev` and `tests`, and each takes these keys, except the two marked `dev` only:

| Key | Overrides |
| --- | --- |
| `env` | `dev` only: the wrangler environment served |
| `port` | The port, from 1 to 65535 |
| `ip` | The address served on: an IPv4 address or `localhost`. `0.0.0.0` listens everywhere, and `SITE_ORIGIN` then names `127.0.0.1` |
| `liveReload` | Live reload, `true` or `false` |
| `persistTo` | The state directory: a relative path inside `.wrangler/`, never shared with the other profile's |
| `with` | Other Workers' configs, served beside the app's and reached only through its service bindings: wrangler gives them no port, and only the app's Worker is armed |
| `vars` | `dev` only: non-secret vars, each passed as a `--var` over the config's `vars` |
| `origin` | The public origin passed as `SITE_ORIGIN`, where a proxy or tunnel serves the app on another one: `https://` and a host, with an optional port and no path, query, fragment or userinfo. It defaults to the served `https://ip:port` and leaves the address served on as `ip` and `port` say |

```json
{ "dev": { "port": 8790, "vars": { "FORGE_DEV_ORIGINS": "https://localhost:8790" } }, "tests": { "with": ["../queue-worker/wrangler.jsonc"] } }
```

`forge cf dev` refuses a file that is not JSON, a key it does not read, a value of the wrong type, and a var name that is not a binding name.
It refuses `tests.env` and `tests.vars`, naming `env.test`, where every checkout and CI reads a test run's values. It
also refuses a var that a declared secret, slot or selector, a served `secrets.required` entry or `SITE_ORIGIN` owns. Each refusal names the key,
never its value. It refuses `dev` and `tests` on one port, from whatever source each takes it. `forge cf deploy`, `forge cf upload` and
`forge cf preview` never read the file.

### Overriding the address for one run

**`--ip`, `--port` and `--origin` override the served profile for one run, without editing anyone's `.forge/settings.json`.** Each flag wins over
that profile's section of the file, which wins over forge's default. They take the forms the file's `ip`, `port` and `origin` keys take, and a
refusal names the flag, never its value. When neither a flag nor the file gives an origin, it is derived from the effective address, so a
`--port` alone moves `SITE_ORIGIN` with it:

```bash
forge cf dev --tests --port 8790 --origin https://auth.localhost:8790
```

`forge cf dev` refuses to start when `dev` and `tests` would serve one port, naming where each port came from — `--port`,
`.forge/settings.json` or forge's default — so `forge cf dev` and `forge cf dev --tests` can always run side by side.

### Serving the committed fixtures

**`forge cf dev --tests` serves the committed `env.test` with the values in your committed `secrets.fixtures.ts`**
([`src/config/README.md`][config-fixtures]), reads and writes nothing under `.forge/secrets/`, and clears its state directory first. The build
is armed the same way. Boot a Playwright `webServer` or an `observe` script this way, so a clean checkout runs it with no setup:

```json
{ "scripts": { "dev:tests": "forge assets build && forge cf dev --tests" } }
```

**Declare `env.test` beside `env.dev` before the first run.** It holds the bindings, `vars` and `secrets.required` a test run reads, and `forge cf
dev --tests` has no other source for them: no `--var` and no `vars` in `.forge/settings.json`. Give it the same shape as `env.dev`:

```jsonc
{
  "env": {
    "test": {
      "workers_dev": false,
      "preview_urls": false,
      "routes": [],
      // restate the top level's d1_databases, kv_namespaces, r2_buckets and ratelimits here
      "vars": { "APP_KEY_ACTIVE": "A" },
      "secrets": { "required": ["APP_KEY_A", "APP_KEY_B"] }
    }
  }
}
```

Its `secrets.required` lists every declared secret, the optional ones included, as `env.dev`'s does, and `forge cf sync --commit` fills it in.
Under `env.test` wrangler names the Worker `<name>-test`, so a service binding to another Worker that `forge cf dev --tests` serves names
`<its name>-test`. Run `forge cf gen env` after you add the block.

A config that does not declare `env.test` refuses the run, with no fallback to `env.dev` or the top level, and so does drift between `env.test`
and the declaration. A missing fixture refuses the run, naming the key. The origin is the one value that changes from run to run, so pass
`--origin` (with `--port` or `--ip`) rather than a var. A Playwright config reads the server through `readTestServer`, and a launcher that starts
`wrangler dev` without `forge cf dev` takes the same values from `loadFixtureEnv` ([`src/tooling/playwright/README.md`][playwright-fixtures]).

**These builds arm a Worker, and nothing a deploy runs does.** Each sets the `forge-dev` condition and defines `__FORGE_DEV__`:

- `forge cf dev`, which serves it;
- `forge cf build --dev`, which writes it to an outdir ([Building the armed bundle without serving it](#building-the-armed-bundle-without-serving-it));
- the test harness's `serveWorker({ dev: true })`, which serves it to a test
  ([`src/testing/README.md`][testing-workerd]).

**Deploy only through Workers Builds, whose commands `forge cf deploy`, `forge cf upload` and `forge cf preview` refuse an armed Worker**
([Deploying](#deploying);
[`CLOUDFLARE_TOOLING.md`][ct-2] §2). `validate-deploy-unarmed` holds that on every gate run. It fails a committed script or workflow line that runs
`wrangler deploy`, `wrangler versions upload`, `wrangler preview` or `cloudflare/wrangler-action`, and every armed setting the deploy commands
refuse. It also fails a forge deploy verb given `--`, a positional or a flag the verb does not take, which the verb would refuse on every run. Forge
cannot see a command typed in a terminal, and `forge cf sync --check` fails while a Workers Builds deploy command runs a forge verb its scope
rejects, or none it accepts ([Checking the Workers Builds deploy commands](#checking-the-workers-builds-deploy-commands)).

In an armed build, and in no other:

- a route behind `createRateLimiter` runs without its limiter binding, and logs a warning instead of answering `503`;
- `createCrossOriginProtection()` accepts a request carrying no Fetch Metadata headers;
- `createOriginProtection` and `createOriginGuard` admit the origins `FORGE_DEV_ORIGINS` lists, set in `dev.vars` in `.forge/settings.json` or
  in `env.test.vars` in the wrangler config ([`src/security/README.md`][security-origins]);
- Turnstile accepts Cloudflare's published testing secrets ([`src/auth/README.md`][auth-turnstile]);
- the 500 page shows the thrown message, escaped.

A plain `wrangler dev` gets none of these, and neither does `wrangler deploy`, so a local run that behaves like production is one command away.

To make code of your own behave differently under `forge cf dev`, put it on your app's `#app/relax` pair ([`src/relax/README.md`][relax-readme]).

**Serve another Worker beside the app's with `with` in `.forge/settings.json`** when the app reaches it only through a service binding:

```json
{ "dev": { "with": ["../queue-worker/wrangler.jsonc"] } }
```

A `with` Worker gets no port of its own and is not armed. A Worker a browser must reach, such as a central-mode auth host, runs as its own
`forge cf dev` instead, on its own port ([`AUTH_MOUNTING.md`][am-9d] §9d).

**A script that starts such a Worker reads the app's profile with `buildDevProfile`** rather than `.forge/settings.json` itself. It resolves to
the `vars`, `ip` and `origin` that `forge cf dev` serves from the root it is given, the working directory by default. The `vars` are the served
environment's, `env.dev` unless `dev.env` names another, under `dev.vars` and under `SITE_ORIGIN`. It rejects what `forge cf dev` would refuse,
with the same message, a `dev.vars` naming `SITE_ORIGIN` or a declared secret, slot or selector among it:

```ts
import { buildDevProfile } from "@y-core/forge/tooling/cf";

const { vars, ip } = await buildDevProfile();
const issuer = vars["AUTH_ISSUER"]; // `unknown`: a wrangler var may be any JSON value
```

Pass `{ profile: "tests" }` for the `tests` profile, which serves `env.test`, `{ config }` to read another wrangler config, or `{ secrets }`
for the secrets declaration `forge cf dev --secrets` would name.

**Never export `forge-dev` in `WRANGLER_BUILD_CONDITIONS` yourself.** `forge cf dev` and `forge cf build --dev` set it for wrangler's own
process alone, and `validate-deploy-unarmed` fails while your shell carries it ([`CLOUDFLARE_TOOLING.md`][ct-2] §2,
[`src/tooling/gate/README.md`][gate-readme]).

### Building the armed bundle without serving it

**Run `forge cf build --dev --outdir <dir>` to write the Worker exactly as `forge cf dev` builds it, without serving or deploying it.** It is
`wrangler deploy --dry-run --outdir <dir>` with the same `__FORGE_DEV__` define and the same `forge-dev` condition, so a frozen preview that
must outlive `forge cf dev`'s restart on every edit never spells either out itself:

```bash
forge cf build --dev --outdir .forge/preview -c wrangler.jsonc
```

`--config`/`-c`, `--env`/`-e` and any number of `--alias name:path` are passed on to wrangler. `--outdir` is required, and must lie under
`.forge/`. `--dev` is too: the plain build is `wrangler deploy --dry-run`, which this command does not wrap. A wrangler failure exits with
wrangler's own code. Once wrangler succeeds, the command writes a `.forge-armed` marker into the outdir and a `//! forge:armed` line, which
survives a re-bundle, into each module it wrote.

**A deploy that reads what it writes is refused** by `validate-deploy-unarmed`; the bundle carries every development module armed, the
relaxations listed above included.

### Deploying

**An app is deployed only by Workers Builds**, when a commit reaches a branch its Workers Builds connection builds, or when you retry a build in the
dashboard. Forge never deploys from your machine or another CI. Set the Workers Builds deploy command to run `forge cf apply --commit`, which runs
the whole pipeline before `forge cf deploy` ([Running the checks in the deploy pipeline](#running-the-checks-in-the-deploy-pipeline)), or
`forge cf deploy` where it would have run `wrangler deploy`. Set the Preview command to `forge cf preview` for `wrangler preview`, or `forge cf
upload` for `wrangler versions upload`. `forge cf apply` takes only its own flags: `--config`, `--secrets`, `--site` (the site config, by default
`config/site.config.ts`; a `--site` that names no file fails the zone step rather than skipping it), `--commit`, and `--json`, which prints
the plan as one document and is refused with `--commit`.

**Each uploads only where Workers Builds runs it**, which it knows by the `WORKERS_CI=1` that Workers Builds injects. Anywhere else, such as a
laptop, an agent workspace or a GitHub Actions job, it refuses before any request or spawn, naming the push that deploys instead. `--check` runs
anywhere: it judges the bundle and uploads nothing, so you can run it before you push. Keep a token holding Account → Workers Scripts → Edit out
of every workspace ([`CLOUDFLARE_TOOLING.md`][ct-2] §2).

Each takes only its own flags:

| Flag | Verbs | Passed to wrangler as |
| --- | --- | --- |
| `--env <name>` | all three | `--env`; without it wrangler reads `CLOUDFLARE_ENV`, else the top level |
| `--check` | all three | nothing: it judges the bundle and exits, deploying nothing |
| `--secrets <module>` | all three | nothing: it names the secrets declaration, `src/app/secrets.ts` by default |
| `--config <path>` | `forge cf upload` | `--config`; without it wrangler reads `wrangler.json`, else `wrangler.jsonc` |
| `--preview-alias <alias>` | `forge cf upload` | `--preview-alias` |
| `--preview-name <name>` | `forge cf preview` | `--name`, the preview's name |

```bash
forge cf deploy --env production                 # a Workers Builds deploy command
forge cf preview --preview-name pr-42            # a Workers Builds Preview command
forge cf upload --preview-alias pr-42            # a Workers Builds Preview command, for version uploads
forge cf upload --config wrangler.preview.jsonc  # the same, from another config
forge cf deploy --check --env production         # anywhere: judges only, deploys nothing
```

A flag not listed, or anything after `--`, is refused before anything runs.

**Each refuses before wrangler uploads anything, and no flag permits what it refuses:**

- `forge-dev` in `WRANGLER_BUILD_CONDITIONS`, in the shell or a `.env*` file;
- `__FORGE_DEV__` in a `define` or a `previews.define`;
- a `*.dev.ts` in an `alias`;
- `FORGE_DEV_ORIGINS` in `vars` or `previews.vars`;
- an armed `build.command`;
- a `main` or asset directory that reads `.forge/` or a marked bundle;
- then, in a `wrangler deploy --dry-run` of the same arguments: any `*.dev.ts` module, any file under `.forge/` or beneath a `.forge-armed`
  marker, and any module carrying the `//! forge:armed` banner.

**Each also refuses while the deployed Worker lacks a declared secret**, `--check` included, when your app declares secrets. The plan `forge cf
apply` prints without `--commit` is the exception: its deploy step judges the bundle alone, since the sync step `--commit` runs first generates
missing slots, and its secrets step reports what remains. An uploaded version can
be promoted to production, and a preview runs under the same secrets, so `forge cf upload` and `forge cf preview` check as `forge cf
deploy` does. Each prints the report `forge cf secret status` would, for the environment `--env` or `CLOUDFLARE_ENV` selects, else the top-level
Worker, before it builds anything ([Before deploying an environment](#before-deploying-an-environment)). It reads `CLOUDFLARE_API_TOKEN` for that
check, and Account → Workers Scripts → Read is enough. A Worker
that does not exist yet reports its missing slots, and `forge cf sync --env X --commit` drafts it. With no secrets declaration, no check runs and no
credential is read.

The Worker checked is the one the config names for the selected environment, and each verb refuses a `WRANGLER_CI_OVERRIDE_NAME` that names another
([`CLOUDFLARE_TOOLING.md`][ct-2] §2). It also refuses a `.env*` file that sets `CLOUDFLARE_ENV` or `WRANGLER_CI_OVERRIDE_NAME`: wrangler reads one,
and the checks read the shell alone. The declaration is
`src/app/secrets.ts` beside the config unless `--secrets <module>` names another, and a module `--secrets` names that does not exist is refused.

**Each refuses the local environments `dev` and `test`**, from `--env` or `CLOUDFLARE_ENV`, before it builds or reads a credential, naming the
top level or a deployed environment instead: `forge cf dev` serves `env.dev`, `forge cf dev --tests` serves `env.test`, and nothing deploys
either ([`CLOUDFLARE_TOOLING.md`][ct-1c] §1c).

**`forge cf preview` also refuses a config with no `previews` block**, before anything is spawned and under `--check` too. Without one, `wrangler
preview` builds with the Workers Builds dashboard's Preview base config, which forge never sees. It reads the block of the environment `--env` or
`CLOUDFLARE_ENV` selects, else the top-level one that environment inherits, as wrangler does, and refuses an environment the config does not
declare. `"previews": {}` is enough.

**It owns how the bundle is built.** It refuses an unbundled deploy (`no_bundle`). It reads
`wrangler.json`, `wrangler.jsonc` or the config `forge cf upload --config` names. It refuses `wrangler.toml` and a `.wrangler/deploy/config.json`
redirect.

**The dry run builds the Worker a second time**, so a custom `build.command` runs twice, and under `forge cf apply --commit` a third time, since
it judges the bundle before migrating. Wrangler uploads its own later build, not the judged output, so the judgment holds for the uploaded bytes
only while the build is deterministic. Set the Workers Builds deploy command to `forge cf apply --commit`, as in
[Running the checks in the deploy pipeline](#running-the-checks-in-the-deploy-pipeline), and the Preview command to `forge cf preview`, which keeps
Cloudflare's default preview behavior.
A team that switched its non-production branches to version uploads sets `forge cf upload` there instead. `forge cf sync --check` fails while
either dashboard command runs wrangler directly. When your app declares secrets, set `CLOUDFLARE_API_TOKEN` as a build secret for
preview builds too, since `forge cf preview` and `forge cf upload` run the secrets check.

**Whether to deny these commands in your `settings.local.json` turns on whether your agent workspace holds a Cloudflare credential**
([`CLOUDFLARE_TOOLING.md`][ct-2] §2).

---

## Inspecting local data while the app runs

**Add `/cdn-cgi/local/explorer` to the URL `forge cf dev` prints and open it in a browser** — `https://127.0.0.1:8787/cdn-cgi/local/explorer` on
the dev profile's default origin. This is Cloudflare's Local Explorer. It reads and edits the local data the running app uses: KV keys, R2
objects, D1 tables, a Durable Object's SQLite tables, and Workflow instances. It finds the bindings `wrangler.jsonc` declares by itself. What it
can view and edit for each binding is listed on
[Cloudflare's Local Explorer page](https://developers.cloudflare.com/workers/local-development/local-explorer/).

### Running a cron handler on demand

Local development never fires a Cron Trigger on its own. Run your `scheduled()` handler from **Cron Triggers** in Local Explorer, or from a
script:

```bash
curl -k -X POST "https://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=my-app" \
  -H "Content-Type: application/json" --data '{"cron":"0 * * * *"}'
```

`-k` accepts the self-signed certificate wrangler serves locally. The `worker` value is the Worker's name, matched exactly, and a `GET` on
`/cdn-cgi/local/explorer/api/local/workers` lists the names.
**A request that succeeds does not mean the handler did**: read `result.outcome` in the response. The request fields are on
[Cloudflare's Cron Triggers page](https://developers.cloudflare.com/workers/configuration/cron-triggers/#use-the-local-explorer-api).

### Giving an agent local data access

Local Explorer is also an API at `/cdn-cgi/local/explorer/api`, and a `GET` on that path returns the OpenAPI spec for every endpoint. When wrangler
detects that an AI agent started it, it prints that URL at start-up. Send an agent there to seed KV or D1, inspect a Durable Object, retry a
Workflow run, or query traces and logs, so it does not write throwaway code to reach the bindings.

### Writing local data the app reads

**Do not seed the app's development data with Cloudflare's `cf` CLI and `--local`.** `cf` keeps local data in one directory that every
project on the machine shares ([Cloudflare's `cf` local data](https://developers.cloudflare.com/cf/projects/#local-resource-data)).
`forge cf dev` runs `wrangler dev`, which keeps the app's data in the project's `.wrangler/state`
([Cloudflare's local data guide](https://developers.cloudflare.com/workers/local-development/local-data/)). A row that one writes, the other
never sees.

Write local data through Local Explorer, or through a `wrangler` command run with `--local`, which uses `.wrangler/state` too.

---

## Reading `wrangler.jsonc` from a Playwright config

A `playwright.config.ts` runs under node, and node cannot load this namespace's barrel. Import the parser from its own subpath instead:

```ts
// playwright.config.ts
import { parseWranglerConfig } from "@y-core/forge/tooling/cf/wrangler";

const workerFirst = parseWranglerConfig("wrangler.jsonc").assets?.run_worker_first;
```

`parseWranglerConfig` returns the config itself, not a `Result`. It throws when the file is missing, is not valid JSONC, or holds a field forge
reads at the wrong type, such as a non-string `name`, so a broken config stops the test run at config load. A relative path resolves against the
working directory, which is where you ran `playwright test` from.

The subpath exports `parseWranglerConfig` and nothing else. Why it is published separately is [`docs/NAMESPACES.md`][n-3c] §3c.

---

## Driving it without the CLI

```ts
import {
  createDevCommand,
  createGenEnvCommand,
  createSecretCommand,
  createSyncAccountCommand,
  createSyncZoneCommand,
} from "@y-core/forge/tooling/cf";
```

Each `create*Command` returns the `Command` the `forge` binary attaches, ready to hand to `execute`. The engine beneath them is `@internal`,
so drive a reconciliation through its command.

**Drive generation through `createGenEnvCommand`**, the one supported entry point ([`CLOUDFLARE_TOOLING.md`][ct-1h] §1h).

---

## Gotchas

**A rate limiter has no account-level API** — nothing to list, and nothing to create. `namespace_id` is not the id of a remote resource: it is a
positive-integer string you pick to identify the namespace within the account, and wrangler only type-checks it. (`/zones/{zone_id}/rate_limits`
exists but is the deprecated _zone_ WAF product, unrelated to the Workers `ratelimits` binding.) A rate limiter is observable on a **deployed
Worker**, as a `ratelimit` entry in its settings.

**A var that is absent remotely reads `deploy-pushes`, and one that has drifted reads `drift`.** A string var is compared with its `plain_text`
binding, and a number, boolean or object var with the `json` binding wrangler deploys it as. `sync` never writes a var to Cloudflare,
`--commit` included; your next deploy pushes it ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d). The one var `--commit` writes is a missing root
selector, and it writes it into `wrangler.jsonc`.

**A config declaring `pages_build_output_dir` stops the run** before any request ([`CLOUDFLARE_TOOLING.md`][ct-1g] §1g).

**If you reach for Cloudflare's `cf` CLI, use it only for a remote account or API task that no `forge cf` or `forge db` verb covers.** Keep
`wrangler.jsonc`, and add no `cloudflare.config.ts`: forge reads wrangler's config, and `cf` cannot load a TypeScript config under Bun
([`CLOUDFLARE_TOOLING.md`][ct-1j] §1j).

**If a write-back to `wrangler.jsonc` cannot be made as a splice, the run refuses**, naming the paths and the comments at risk: an added or
resized array of objects, a removed key or a changed type. `--force` rewrites the whole file and reports what it destroyed
([`CLOUDFLARE_TOOLING.md`][ct-1g] §1g).

**`--force` means different things on `forge cf sync` and `forge cf secret rotate`.** On `sync --commit` it rewrites `wrangler.jsonc` and drops
its comments. On `rotate` it overrides an unmet `ttl` guard and kills the tokens under the overwritten key. Neither one implies the other.

**A local rotation flips only `env.dev`'s selector.** `forge cf dev` serves `env.dev` unless `.forge/settings.json` names another `env`. A server
on another environment keeps the slot it had, `forge cf dev --tests` on `env.test` included.

---

## See also

- [`docs/CLOUDFLARE_TOOLING.md`][ct-1] §1 — the decisions behind every verb here
- [`docs/CRYPTOGRAPHY.md`][c-7c] §7c — the key-root slots, and the guards a rotation checks
- [`src/site/README.md`][site-readme] — the zone block this reconciles
- [`src/config/README.md`][config-readme] — the three-part env setup `gen env` is one third of
- [`src/context/README.md`][context-readme] — `validateBindings`, which enforces the generated schema
- [`docs/NAMESPACES.md`][n-5i] §5i — why a development relaxation is a module the build selects, never an option

[adopt-key]: #carrying-an-existing-key-into-a-slot
[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[am-9]: ../../../docs/AUTH_MOUNTING.md#9-central-mode-one-auth-host-for-every-app
[am-9d]: ../../../docs/AUTH_MOUNTING.md#9d-running-both-workers-locally-and-in-tests
[auth-turnstile]: ../../auth/README.md#challenging-bots-on-the-sign-in-and-sign-up-forms
[bt-2g]: ../../../docs/BUILD_TOOLING.md#2g-createcloudflareworkersteps--the-fleet-preset
[c-7c]: ../../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[config-fixtures]: ../../config/README.md#giving-tests-a-value-for-each-secret
[config-readme]: ../../config/README.md
[config-secrets]: ../../config/README.md#declaring-your-secrets
[context-readme]: ../../context/README.md
[ct-1]: ../../../docs/CLOUDFLARE_TOOLING.md#1-reconciling-a-worker-with-cloudflare
[ct-1a]: ../../../docs/CLOUDFLARE_TOOLING.md#1a-reports-by-default-writes-on-commit
[ct-1b]: ../../../docs/CLOUDFLARE_TOOLING.md#1b-the-verb-and-object-grammar
[ct-1c]: ../../../docs/CLOUDFLARE_TOOLING.md#1c-the-id-is-the-bindings-identity
[ct-1d]: ../../../docs/CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed
[ct-1f]: ../../../docs/CLOUDFLARE_TOOLING.md#1f-forge-owns-only-its-marked-rules
[ct-1g]: ../../../docs/CLOUDFLARE_TOOLING.md#1g-config-edits-are-surgical-or-refused
[ct-1h]: ../../../docs/CLOUDFLARE_TOOLING.md#1h-the-env-schema-is-generated-never-assembled
[ct-1i]: ../../../docs/CLOUDFLARE_TOOLING.md#1i-local-secrets-have-fixed-paths-and-one-delivery
[ct-1j]: ../../../docs/CLOUDFLARE_TOOLING.md#1j-forge-calls-the-cloudflare-api-itself
[ct-2]: ../../../docs/CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[db-scripts]: ../db/README.md#wiring-it-into-scripts-and-ci
[gate-readme]: ../gate/README.md
[gate-secrets]: ../gate/README.md#holding-secrets-to-the-declaration
[iv-4a]: ../../../docs/INPUT_VALIDATION.md#4a-verifyturnstile--cloudflare-turnstile-captcha
[keyring-rotate]: ../../crypto/keyring/README.md#rotating-the-roots-keys
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-5i]: ../../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[playwright-fixtures]: ../playwright/README.md#starting-the-test-server
[ram-7b]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[relax-readme]: ../../relax/README.md
[security-origins]: ../../security/README.md#deriving-allowed-origins-from-site_origin
[sh-4e]: ../../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[site-readme]: ../../site/README.md
[testing-workerd]: ../../testing/README.md#running-a-suite-in-the-real-workers-runtime
