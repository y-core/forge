---
title: Cloudflare Account and Zone Reconciliation
description: "Reconciles account bindings against what exists and zone rules against a site config, and generates the env schema from both."
audience: consumer
---

# `@y-core/forge/tooling/cf`

`forge cf` reconciles your `wrangler.jsonc` with your Cloudflare account and zone, generates your env schema from the same config, and runs and
deploys your app with forge's checks around wrangler. The barrel holds the config helper and the commands:

```ts
import { defineEnvConfig } from "@y-core/forge/tooling/cf";
```

## Getting started

```bash
forge cf sync            # report the account scope; writes nothing
forge cf sync --commit   # create the missing remotes and write their ids back
```

Every verb writes only under `--commit` ([`CLOUDFLARE_TOOLING.md`][ct-1a] §1a). `forge cf sync zone` is the zone scope ([Reconciling zone
rules](#reconciling-zone-rules)), and `--config` names a wrangler config other than `wrangler.json` or `wrangler.jsonc`. A row's `--json` action is a
[`SyncAction`](./types.ts).

## Reconciling account bindings

`--commit` creates each top-level binding missing remotely, named after the project and the binding (`my.app` + `CACHE` → `MY_APP_CACHE`), and
writes its id back ([`CLOUDFLARE_TOOLING.md`][ct-1c] §1c). Bind a name the project does not derive with `--commit --adopt`. Delete an orphan with
`--commit --prune-resource NAME --prune-data`, or by hand where that is refused ([`CLOUDFLARE_TOOLING.md`][ct-1f] §1f). A `jurisdiction` you declare
on an R2 bucket or a D1 database is honored ([`CLOUDFLARE_TOOLING.md`][ct-1c] §1c).

A row reads `refused` when the config names an id the account does not hold and no resource has the name. Check which account the token reaches, or
remove the id to create a new, empty resource. A rate limiter's row reads `refused` when another Worker holds its `namespace_id`
([Choosing a rate limiter's id](#choosing-a-rate-limiters-id)).

## Setting up a D1 database

D1 takes a jurisdiction or a location hint only at creation, and both are optional. For a jurisdiction, set `jurisdiction` on the entry first. For a
hint, create the database first, under the name `cf sync` would give it, and the sync adopts it:

```bash
wrangler d1 create MYAPP_DB --location <hint>
```

Then create the database, unless you just did, and write its id back:

```bash
forge cf sync --commit
```

Restate each environment's `d1_databases` entries, since wrangler inherits none; `--commit` fixes their ids from `database_name`. Create a
`<name>-preview` database yourself and set its id as `preview_database_id`.

## Keeping `secrets.required` in step with the declaration

Every environment lists the secrets your app declares ([`src/config/README.md`][config-readme]) and sets each root's selector.
`forge cf sync --commit` writes them from `src/app/secrets.ts`, or the module `--secrets` names. For `APP_KEY` and `TURNSTILE_SECRET_KEY`:

```jsonc
{
  "secrets": { "required": ["APP_KEY_A", "APP_KEY_B", "TURNSTILE_SECRET_KEY"] },
  "vars": { "APP_KEY_ACTIVE": "A" },
}
```

The gate's `validate-secrets-config` row holds the config to the declaration ([`src/tooling/gate/README.md`][gate-secrets]).

## First run after cloning

1. Run `forge cf secret status`. Each row not ready names its next step.
2. Set each `missing` provided value from the `source` its row names, typing it at the prompt or piping it in:

   ```bash
   forge cf secret set TURNSTILE_SECRET_KEY
   ```

3. Run any `devctl egress allow` line it prints on the host.
4. Run `bun run dev`, which generates each root's slots into `.forge/secrets/generated.json`.

Expected result: `forge cf secret status` prints `ready` and exits `0`. Use a least-scope key, since any agent in your workspace can read
`.forge/secrets/provided.json` ([`CLOUDFLARE_TOOLING.md`][ct-1i] §1i).

## Before deploying an environment

1. Run `forge cf secret status --env staging`, or `--remote` for the top-level Worker, with Account → Workers Scripts → Read.
2. Set each provided value it lists, on the host, never in an agent workspace:

   ```bash
   forge cf secret set TURNSTILE_SECRET_KEY --env staging
   ```

3. Run `forge cf sync --env staging --commit`, which writes each missing slot and fixes `wrangler.jsonc` ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d).
4. Push the commit to the branch that Worker's build deploys: `production` for the top-level Worker ([Going live](#going-live)).

Expected result: `forge cf secret status --env staging` prints `ready` and exits `0`.

### Going live

An app deploys from its `production` branch, never from `main` ([`CLOUDFLARE_TOOLING.md`][ct-2] §2). Install the
[hook][gate-production] on the host first, then for each deploy:

1. Run `bun run verify:push` in the container, on a clean checkout of the commit.
2. Run `git push origin main` on the host, which deploys nothing. `production` takes only a commit `main` already holds.
3. Run `git push origin main:production` on the host. For an earlier commit on `main`, which needs step 1 of its
   own, run `git push origin <commit>:refs/heads/production`.

Expected result: Workers Builds builds the commit and deploys it.

**To undo a deploy**, revert the commit on `main`, keep the file of any migration already applied ([`DATABASE_MANAGEMENT.md`][dm-1] §1), and follow
the same steps. Never force the branch back.

### Carrying an existing key into a slot

Adopt a key you already hold before the first `forge cf sync --commit` or `forge cf dev`, which fill an empty slot with a fresh key:

```bash
printf %s "$KEY" | forge cf secret set APP_KEY_A --adopt --env staging   # drop --env for .forge/secrets/generated.json
```

Put the active key in `_A` and a second in `_B`, one per run.

### Retiring an optional secret

Run `forge cf secret delete ADMIN_APPROVAL_CODE --env staging` on the host, or `--remote` for the top-level Worker. A secret no declaration holds
goes through `forge cf sync --commit --prune NAME`, or `--prune-key` for key material.

### Running the checks in the deploy pipeline

End the Workers Builds build command with `forge verify`, and set the deploy command to `forge cf apply --commit` for production, or to the chain
for a named environment:

```bash
bun install --frozen-lockfile && forge assets build && forge verify                                                   # build command
forge cf apply --commit                                                                                               # production
forge cf secret status --env staging --check && forge cf sync --env staging --commit && forge cf deploy --env staging
```

`forge cf apply` runs each step a release needs, stopping at the first that fails, and prints their plan without `--commit`; its `--help` lists
them in order. A tree built with `createCfCommands()` needs `{ migrate: createDeployedMigrate() }` when the config declares D1, as the `forge` bin
passes. Set `CLOUDFLARE_API_TOKEN` as a build secret ([Setting up credentials](#setting-up-credentials)); the migrate step is
[`src/tooling/db/README.md`][db-scripts]'s.

`deploy`, `upload` and `apply --commit` build the Worker once and upload the build they checked. Wrangler flattens an imported
`src/templates/page.md` to `<hash>-page.md`, so write a module rule's glob to match the built file: `**/*page.md`, or `**/*.md` when every `.md`
import takes that type. Run `forge cf deploy --check` before you push to see whether the config deploys.

## Putting a deployed app under maintenance

Wire the app and follow its runbook first ([`src/app/README.md`][app-maintenance]). Then flip the switch on the host, with Account → Workers
Scripts → Edit; `--remote` in place of `--env` names the top-level Worker:

```bash
forge cf maintenance on --env staging --until 2027-01-31T18:00:00Z   # --until is optional
forge cf maintenance status --env staging                            # on or off; Read is enough, and a workspace may run it
forge cf maintenance off --env staging
```

- `--until` only tells visitors when to retry: the app stays closed past it until you run `off`. Run `on` again to change it.
- `on` needs `MAINTENANCE_MODE: MAINTENANCE_SECRET` in your secrets declaration; `off` and `status` do not.
- `status` cannot show the expected end, because Cloudflare never returns a secret's value.

## Rotating a key root

Rotate a deployed Worker on the host or in its pipeline, with Account → Workers Scripts → Edit ([`CRYPTOGRAPHY.md`][c-7c] §7c):

1. Run `forge cf secret rotate APP_KEY --env staging`, or `--remote` for the top-level Worker.
2. Commit the selector flip in `wrangler.jsonc`, and push it to the branch that Worker's build deploys: `production` for the top-level Worker ([Going live](#going-live)).

Run one rotation of a Worker at a time, with no deploy of it in flight. With no target, `forge cf secret rotate APP_KEY` rotates the local values
and flips `env.dev`'s selector.

### When a rotation is refused

A guard that has not passed is listed with what it waits for ([`src/crypto/keyring/README.md`][keyring-rotate]). `--force` overrides an unmet `ttl`
guard alone, for recovery after a leak, and every token under the overwritten key dies.

### Checking key age on a schedule

Run `forge cf secret rotate --env staging --check` from a daily CI job with Account → Workers Scripts → Read; it exits `1` while a root is past its
`maxAgeMs`. Forge counts no seals: enforce that leg in a store of your own ([`AUTH_MOUNTING.md`][am-7] §7).

## Pinning Bun for Workers builds

Set an exact `"packageManager": "bun@1.3.1"` in the `package.json` beside `wrangler.jsonc`, and `cf sync --commit` writes it as Workers Builds'
`BUN_VERSION`.

## Checking the Workers builds deploy commands

`cf sync --check` fails while the production branch or a Workers Builds command is `drift`. Create `production` first, with your first push to it,
then set the branch to `production` in the dashboard under Settings > Build > Branch control. Clear **Enable Preview Builds** there unless you use
Previews, or each push to `main` builds one. Set each command under Settings > Build:

| Scope | Accepted |
| --- | --- |
| Production | `forge cf apply --commit` or `forge cf deploy` |
| Previews | `forge cf preview`, or `forge cf upload` for version uploads |

To reach existing Previews, send a change to the Builds API with `?patch_existing_previews=true`
([Update build settings](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/#update-build-settings)).

## Setting up credentials

Export `CLOUDFLARE_API_TOKEN`; no flag takes it. The account is `account_id` in `wrangler.jsonc`, else `CLOUDFLARE_ACCOUNT_ID`, else the one the
token reaches ([`CLOUDFLARE_TOOLING.md`][ct-1d] §1d). Grant **Read** for a status run and **Edit** for `--commit`:

| Touching | Permission |
| --- | --- |
| a Worker's settings, secrets, rate limits | Workers Scripts |
| KV, D1, R2, queues | Workers KV Storage, D1, Workers R2 Storage, Queues |
| Workers Builds variables and deploy commands | Workers CI — **Write** for `--commit`; user-scoped tokens only |

To tell a bad token from a missing permission, ask Cloudflare about the token:

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" https://api.cloudflare.com/client/v4/user/tokens/verify
```

Keep the token out of `.forge/secrets/provided.json`: it is a CLI credential, not a Worker secret.

## Reconciling zone rules

```bash
forge cf sync zone --config config/site.config.ts --commit   # drop --commit to report, or use --check in the gate
```

It reconciles the [`@y-core/forge/site`][site-readme] config's `zone` block with the firewall allow-list and the apex redirect, keeping every rule
forge did not mark ([`CLOUDFLARE_TOOLING.md`][ct-1f] §1f). Run it before you push ([`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b). It reads
`CLOUDFLARE_ZONE_ID` or `--zone-id`, and its token needs the permissions the run names when `CLOUDFLARE_API_TOKEN` is unset.

## Aging out backups in R2

```bash
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30 --commit   # drop --commit to preview
```

Pass `--prefix` the prefix `forge db backup` used, `d1-backups` by default. The token needs Workers R2 Storage Edit.

## Generating the env schema

`forge cf gen env` writes a committed module holding a valibot `EnvSchema` and `type Env`; [`src/config/README.md`][config-readme] holds the full
setup, with `defineEnvConfig` in `config/env.config.ts` and `validateBindings(EnvSchema)` from [`@y-core/forge/context`][context-readme]. Keep a
flag that moves its path in a script, and state the same path to the gate's `validate-env-schema` row as `envSchema: { out }`:

```json
{ "scripts": { "gen:env": "forge cf gen env --out src/app/env-schema.ts" } }
```

Declare a var set only in the dashboard in `optional`, and leave it out of `wrangler.jsonc`.

### The rate-limit table

Each `ratelimits` window is emitted as `RATELIMITS`, so code reads the period wrangler declares; a binding keeps one `period`
([`SECURITY_HARDENING.md`][sh-4e] §4e):

```ts
export const RATELIMITS = {
  MAIN_LIMITER: { limit: 100, period: 60 },
} as const;
```

### Choosing a rate limiter's id

**A `namespace_id` is a positive integer you pick, and no other Worker on the account may hold it.** Cloudflare counts per id across the account, so
Workers with one id share the count of each key they have in common, such as a visitor's address.

`forge cf sync` reads every Worker's ids and refuses one that another Worker holds, naming that Worker, its binding and the id. It checks the top
level and every environment but the local `dev` and `test`. A staging Worker is a Worker of its own, so give it ids of its own.
A Worker it cannot read is an `error`, because the clash would go unseen. `forge cf apply` runs the sync first and stops on either.
**`forge cf deploy` on its own runs no sync, so it makes no such check.**

### Typing a binding `gen env` leaves out

An `unsafe.bindings` or `logfwdr` binding is on `env` but untyped, so add its type yourself:

```ts
import type { RateLimit } from "@y-core/forge/security";
import type { Env as GeneratedEnv } from "./env.schema";
export type Env = GeneratedEnv & { LIMITER: RateLimit };
```

### Binding another Worker's entrypoint

A `services` entry such as `{ "binding": "AUTH", "service": "auth-forge", "entrypoint": "AuthBackChannel" }` is typed `Fetcher`; narrow it to call
its RPC methods ([`docs/AUTH_MOUNTING.md`][am-9] §9):

```ts
import type { AuthBackChannelBinding } from "@y-core/forge/auth/relying";
import type { Env as GeneratedEnv } from "./env.schema";
export type Env = Omit<GeneratedEnv, "AUTH"> & { AUTH: AuthBackChannelBinding };
```

## Running the app locally

Run `forge cf dev` wherever you would have run `wrangler dev`; it takes no wrangler flag:

```json
{ "scripts": { "dev": "forge assets build && forge cf dev" } }
```

| Profile | Started by | Environment | Origin | State |
| --- | --- | --- | --- | --- |
| `dev` | `forge cf dev` | `dev` | The wrangler `dev` block's, else `https://127.0.0.1:8787` | `.wrangler/state` |
| `tests` | `forge cf dev --tests` | `test` | `https://127.0.0.1:8788` | `.wrangler/test-state`, cleared at start |

It serves your declared secrets itself, so a `.dev.vars` or `.env` supplies nothing ([`CLOUDFLARE_TOOLING.md`][ct-1i] §1i). Keep `.wrangler/` in
`.gitignore`. The build is armed: rate limiting, the origin guards (`FORGE_DEV_ORIGINS`, [`src/security/README.md`][security-origins]), Turnstile
([`src/auth/web/README.md`][web-turnstile]) and the 500 page relax; put your own relaxations on `#app/relax`
([`src/relax/README.md`][relax-readme]).

### Setting the dev address in the wrangler `dev` block

The dev profile listens on the address in the wrangler config's top-level `dev` block, the home devctl routes by
([`CLOUDFLARE_TOOLING.md`][ct-1k] §1k):

```jsonc
{ "dev": { "ip": "0.0.0.0", "port": 8787, "local_protocol": "https" } }
```

### Overriding a profile in `.forge/settings.json`

`.forge/settings.json` is optional and per developer, with a `dev` and a `tests` section:

| Key | Overrides |
| --- | --- |
| `env`, `vars` | `dev` only: the environment served, and non-secret vars over the config's |
| `port`, `ip` | `tests` only: the address served |
| `origin` | The public `https://` origin passed as `SITE_ORIGIN`, the served address by default |
| `liveReload`, `persistTo` | Live reload, and the state directory inside `.wrangler/` |
| `with` | Other Workers' configs, served beside the app's and reached through its service bindings |

A script that starts another Worker reads the app's served profile with `buildDevProfile`:

```ts
import { buildDevProfile } from "@y-core/forge/tooling/cf";

const { vars, ip } = await buildDevProfile();
const issuer = vars["AUTH_ISSUER"]; // `unknown`: a wrangler var may be any JSON value
```

### Overriding the address for one run

Pass `--ip`, `--port` or `--origin`, which win over the `dev` block and the settings, as in
`forge cf dev --tests --port 8790 --origin https://auth.localhost:8790`.

### Serving the committed fixtures

`forge cf dev --tests` serves `env.test` with your committed `secrets.fixtures.ts` ([`src/config/README.md`][config-fixtures]), so a clean checkout
boots a Playwright `webServer` ([`src/tooling/playwright/README.md`][playwright-fixtures]). Declare `env.test` before the first run, then run
`forge cf sync --commit` and `forge cf gen env`:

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

Under `env.test` wrangler names the Worker `<name>-test`, so a service binding to another `--tests` Worker names `<its name>-test`.

### Building the armed bundle without serving it

Run `forge cf build --dev --outdir .forge/preview` to write the Worker as `forge cf dev` builds it. No deploy verb accepts the output.

### Deploying

Workers Builds alone deploys an app ([`CLOUDFLARE_TOOLING.md`][ct-2] §2), through the commands [Running the checks in the deploy
pipeline](#running-the-checks-in-the-deploy-pipeline) sets:

```bash
forge cf deploy --check --env production   # anywhere: judges the bundle, deploys nothing
```

Set the Preview command to `forge cf preview --preview-name pr-42`, or `forge cf upload --preview-alias pr-42` for version uploads, and add a
`"previews": {}` block. Never export `forge-dev` in `WRANGLER_BUILD_CONDITIONS` ([`CLOUDFLARE_TOOLING.md`][ct-2] §2).

## Inspecting local data while the app runs

Open `/cdn-cgi/local/explorer` on the URL `forge cf dev` prints:
[Local Explorer](https://developers.cloudflare.com/workers/local-development/local-explorer/) edits the app's local data, and
`/cdn-cgi/local/explorer/api` serves its OpenAPI spec. Run a cron handler on demand:

```bash
curl -k -X POST "https://127.0.0.1:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=my-app" \
  -H "Content-Type: application/json" --data '{"cron":"0 * * * *"}'
```

Seed local data through Local Explorer or `wrangler … --local`, never Cloudflare's `cf` CLI, whose local store `forge cf dev` does not read.

## Reading `wrangler.jsonc` from a Playwright config

Node cannot load this barrel ([`docs/NAMESPACES.md`][n-3c] §3c), so import the parser from its own subpath:

```ts
// playwright.config.ts
import { parseWranglerConfig } from "@y-core/forge/tooling/cf/wrangler";

const workerFirst = parseWranglerConfig("wrangler.jsonc").assets?.run_worker_first;
```

## Driving it without the CLI

`createCfCommands()` returns the `forge cf` tree, and each `create*Command` one verb's `Command`, ready for `execute`:

```ts
import { createCfCommands, createSecretCommand, createSyncAccountCommand } from "@y-core/forge/tooling/cf";
```

The engine beneath them is `@internal` ([`CLOUDFLARE_TOOLING.md`][ct-1h] §1h).

## Gotchas

- **`sync` never writes a var to Cloudflare**: your next deploy pushes it.
- **`--force` on `sync --commit` rewrites `wrangler.jsonc` and drops its comments** ([`CLOUDFLARE_TOOLING.md`][ct-1g] §1g).
- **Use Cloudflare's `cf` CLI only for a task no `forge cf` or `forge db` verb covers**, and add no `cloudflare.config.ts`
  ([`CLOUDFLARE_TOOLING.md`][ct-1j] §1j).

## See also

- [`docs/CLOUDFLARE_TOOLING.md`][ct-1] §1 — the decisions behind every verb here
- [`docs/NAMESPACES.md`][n-5i] §5i — why a development relaxation is a module the build selects

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[am-9]: ../../../docs/AUTH_MOUNTING.md#9-central-mode-one-auth-host-for-every-app
[app-maintenance]: ../../app/README.md#closing-the-app-for-maintenance
[c-7c]: ../../../docs/CRYPTOGRAPHY.md#7c-slotted-key-roots-retired-behind-a-guard
[config-fixtures]: ../../config/README.md#giving-tests-a-value-for-each-secret
[config-readme]: ../../config/README.md
[context-readme]: ../../context/README.md
[ct-1]: ../../../docs/CLOUDFLARE_TOOLING.md#1-reconciling-a-worker-with-cloudflare
[ct-1a]: ../../../docs/CLOUDFLARE_TOOLING.md#1a-reports-by-default-writes-on-commit
[ct-1c]: ../../../docs/CLOUDFLARE_TOOLING.md#1c-the-id-is-the-bindings-identity
[ct-1d]: ../../../docs/CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed
[ct-1f]: ../../../docs/CLOUDFLARE_TOOLING.md#1f-forge-owns-only-its-marked-rules
[ct-1g]: ../../../docs/CLOUDFLARE_TOOLING.md#1g-config-edits-are-surgical-or-refused
[ct-1h]: ../../../docs/CLOUDFLARE_TOOLING.md#1h-the-env-schema-is-generated-never-assembled
[ct-1i]: ../../../docs/CLOUDFLARE_TOOLING.md#1i-local-secrets-have-fixed-paths-and-one-delivery
[ct-1j]: ../../../docs/CLOUDFLARE_TOOLING.md#1j-forge-calls-the-cloudflare-api-itself
[ct-1k]: ../../../docs/CLOUDFLARE_TOOLING.md#1k-the-wrangler-dev-block-holds-the-dev-address
[ct-2]: ../../../docs/CLOUDFLARE_TOOLING.md#2-an-armed-build-is-never-deployed
[dm-1]: ../../../docs/DATABASE_MANAGEMENT.md#1-migrations-only-move-forward
[gate-production]: ../gate/README.md#clearing-a-commit-for-a-push
[db-scripts]: ../db/README.md#wiring-it-into-scripts-and-ci
[gate-secrets]: ../gate/README.md#holding-secrets-to-the-declaration
[keyring-rotate]: ../../crypto/keyring/README.md#rotating-the-roots-keys
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-5i]: ../../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[playwright-fixtures]: ../playwright/README.md#starting-the-test-server
[ram-7b]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[relax-readme]: ../../relax/README.md
[security-origins]: ../../security/README.md#deriving-allowed-origins-from-site_origin
[sh-4e]: ../../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[site-readme]: ../../site/README.md
[web-turnstile]: ../../auth/web/README.md#challenging-bots-on-the-sign-in-and-sign-up-forms
