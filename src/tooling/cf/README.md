---
title: Cloudflare Account and Zone Reconciliation
description: "Reconciles account bindings against what exists and zone rules against a site config, and generates the env schema from both."
audience: internal
---

# `@y-core/forge/tooling/cf`

This namespace reconciles a Worker's config with what exists on Cloudflare, in both scopes Cloudflare divides on: account resources and zone
rules. It generates the env schema from the same config, and it runs the app locally with forge's development relaxations switched on.

Bindings drift. A `wrangler.jsonc` declares a KV namespace, a D1 database and three secrets. What is actually on the account is whatever a
sequence of half-remembered dashboard clicks left behind.

This README is for the developer who deploys a forge app to Workers. Use it before a deploy, in the gate, and as your `dev` script.

```bash
forge cf sync                 # status for the account scope. Writes nothing
forge cf sync --commit        # create the missing remotes, write the resolved ids back
forge cf sync zone            # zone rules, read from config/site.config.ts
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30   # age out D1 dumps in R2
forge cf gen env              # emit env.schema.ts from wrangler.jsonc + .dev.vars
forge cf dev                  # wrangler dev, with forge's development relaxations on
forge cf build --dev --outdir .forge/preview   # the same armed bundle, under .forge/, which no deploy may read
forge cf deploy -- -e production   # wrangler deploy, after refusing anything armed in what it would upload
forge cf preview                   # wrangler preview, after the same refusals
forge cf upload                    # wrangler versions upload, after the same refusals
```

---

## Getting started

**Every verb here reports by default and changes nothing.** Run it bare, read the table, then decide. `--commit` is the same run, permitted to
write.

`--commit` is the single switch that permits change, and it covers **both** kinds: creating resources on Cloudflare and editing your
`wrangler.jsonc`. No combination of other flags mutates anything. `--force` without `--commit` is an error rather than a no-op, because a run
that cannot write does not silently ignore a flag about _how_ to write.

There is no separate `status` command and no `--dry-run`: both are spellings of the default.

---

## Knowing what to type

The grammar is `cf · verb · object`, and the object is always nameable. `verify`, `release` and `curate` stay at forge's top level because they act
on the repository. **A bare verb takes the repo as its object, a noun opens a domain where the verb and the object are both spelled out.**

**`account` and `zone` are Cloudflare's scopes**, the axis both the API paths (`/accounts/{id}` versus `/zones/{id}`) and API-token permissions
divide on.

**A bare `cf sync` means `cf sync account`**, and `cf sync --help` lists both scopes. Each report names its scope in the header, and a defaulted run
says so when a zone config exists that it did not touch.

---

## Reading the report

| action | meaning |
| --- | --- |
| `in-sync` | verified present on both sides; nothing to do |
| `local-only` | by design never goes remote — an unmarked `.dev.vars` key |
| `deploy-pushes` | the next `wrangler deploy` puts it there; this tool never writes it |
| `drift` | present on both sides, and the two disagree |
| `would-create` | `--commit` would create it here |
| `would-rotate` | `--commit` would generate a new value remotely — the local one is never sent |
| `created` | a write happened — it did not exist and now does |
| `updated` | a write happened — it existed and its value was changed |
| `rotated` | a write happened — a freshly generated value replaced the remote one |
| `remote-only` | present remotely and declared nowhere locally |
| `unavailable` | the remote target does not exist |
| `error` | the operation failed; the detail carries the cause |

What the vocabulary is precise about, because each has been misread:

- **`unavailable` means a missing remote _target_** — a Worker script that is not there. A binding a `--commit` would create is `would-create`.
- **A row saying `in-sync` has either queried the remote or explains why there was nothing to query.** No handler claims a remote resource is
  present without having looked.
- **`created` and `updated` are per-row claims about that row.** A `sync zone` phase the commit loop skipped because it was already in step reads
  `in-sync`, even on a run where another phase was written.
- **`Remote` is presence, not success.** A write that failed against a name the listing already proved was there still says `Remote: yes`. The old
  value is untouched, and sending an operator to look for a secret that is there is the worse error.

---

## Reconciling account bindings

A binding declared locally and not matched remotely is **offered to be created**, and its resolved remote id is **written back** into the config.
Once a binding has a matching remote id it never needs creating again.

**The id is the identity.** A KV namespace, D1 database or queue is looked up first by the id in the config, and only then by name. A resource found
by id already exists whatever it happens to be called, so nothing is created and nothing is written back. When the id resolves to nothing, the
lookup falls back to the name and the row says which id failed. An R2 bucket has no id, so an explicit `bucket_name` plays that role; so does an
explicit `database_name` or `queue`.

Naming follows what the resource is:

- A value that lives **under** the project — a var, a secret — is created with its local name. It is not a binding: nothing assigns it an id, so
  there is nothing to write back.
- A binding created **independently and then linked** — D1, KV, R2, a queue — is created as `PROJECT_BINDINGNAME`, e.g. `MYAPP_MAIN_LIMITER`.
  Resource types that take only DNS-shaped names (R2 buckets, queues) get the lowercase, hyphenated form of the same name.

A project name is not an identifier, so every character that is not a word character becomes `_` before it is used as a prefix: `my.app` yields
`MY_APP_CACHE`, and `my-app-assets` in DNS form.

---

## Setting up a D1 database

`cf sync` creates a missing D1 database with its name alone. A database that lives in a jurisdiction, or starts near a region, is created with
`wrangler d1 create` before the first sync, under the name `cf sync` would give it, and `cf sync` then adopts it as its own:

```bash
wrangler d1 create MYAPP_DB --jurisdiction eu   # MYAPP is the project prefix, DB the binding
forge cf sync --commit                          # matches MYAPP_DB by name and writes its id back
```

An entry with an explicit `database_name` is matched by that name instead, so a database created under any name is adopted once `database_name`
says it. `--location` passes a location hint the same way.

**A jurisdiction is fixed when the database is created.** Moving an existing database into one means a new database and a data move, which is
yours to make. `cf sync` neither checks a jurisdiction nor changes one.

**A jurisdiction restricts where the database runs and stores data, not who can reach it.** A Worker anywhere in the world can still query a
database in `eu`. Under a jurisdiction the location hint is ignored, and replicas stay inside it.

**Each environment restates its D1 entries, because wrangler gives an `env.<name>` block no binding it does not declare itself.** `cf sync` reports
these as `drift`:

- an environment with no `d1_databases`;
- an environment missing a binding the top level declares;
- an entry whose `database_id` and `database_name` name two different databases.

Which database an environment uses is yours to choose, so it is never written for you. What it does fix on
`--commit` is an id it can resolve without guessing: a missing or stale `database_id` from the entry's own `database_name`, and a stale
`preview_database_id` from a `<name>-preview` database. An id that resolves to nothing is reported `unavailable`.

A preview database is never created for you: create `<name>-preview` with `wrangler d1 create` and set its id as `preview_database_id`.

---

## Pushing secrets

Secrets are read from `.dev.vars` beside the config and pushed by `--commit` — a deploy does not carry them. The rules governing the push:

- **A name declared in both `vars` and `.dev.vars` is never pushed.** One name cannot be both a `plain_text` var and a `secret_text` secret on the
  same worker, so the row says so and the write is refused, `--rotate` included.
- **A value never reaches a row, a log line or the terminal** — including in failure details, since Cloudflare's error messages can echo the
  rejected payload.

`.dev.vars` is read the way dotenv reads it, which is what wrangler pushes: an unquoted value ends at the first ` #`, so `API_KEY=abc # prod key`
sends `abc` and not the comment. Double quotes suppress that cut and expand `\n` and `\r`; single quotes are literal.

---

## Rotating a secret

A secret this project generated — an `INTERNAL_API_TOKEN`, say — can be replaced with 32 fresh bytes of hex, the shape `openssl rand -hex 32`
produces. A third-party API key cannot: overwrite it and it is gone. So **rotation is opt-in per key, declared beside the key it governs**:

```bash
# .dev.vars

# forge:generate
INTERNAL_API_TOKEN=ab3f…

STRIPE_API_KEY=sk_live_…   # unmarked — never rotated
```

```bash
forge cf sync --commit --rotate INTERNAL_API_TOKEN           # new value on Cloudflare
forge cf sync --commit --local --rotate INTERNAL_API_TOKEN   # new value in .dev.vars
```

A value that signs or seals something, such as `SESSION_SECRET`, `CSRF_SECRET` or a sealing key, is a key ring and rotates as the next section
describes.

The two are separate acts because **a remote secret is never kept on this machine**. `--rotate` generates a value, pushes it, and does not print it
or write it to `.dev.vars`; `--local --rotate` replaces the development value and touches no API, so it needs no credentials. The local and remote
values of one name are expected to differ. A rotation rewrites the value and leaves the comment in place.

Naming an unmarked or unknown key refuses the whole run before any request is made. Both are writes, so both need `--commit`.

### Rotating a key ring

A key ring is one variable of comma-joined hex secrets, newest first. Replacing it would make everything sealed under the old keys unopenable, so
**a ring rotates by prepending**. Mark it `# forge:ring`, never `# forge:generate` — a key carrying both is refused:

```bash
# .dev.vars

# forge:ring
SESSION_SECRET=9c1e…,ab3f…

# forge:ring
APP_SEAL_KEY_RING=7d20…,e48a…
```

```bash
forge cf sync --commit --local --rotate SESSION_SECRET   # prepend a new key in .dev.vars
```

For sessions, prepending is what keeps everyone signed in: a cookie signed under an older key still verifies, and `sessionMiddleware` re-signs it
under the new key on the next request that carries it. The two-deploy sequence that retires the old key is in
[`src/session/README.md`][session-readme].

`--local --rotate` on a ring with no value yet seeds it with one key, and `--local --rotate all` includes every ring. **A plain `--commit` creates a
ring that is missing remotely from `.dev.vars`, and never overwrites one that exists** ([`AUTH_MOUNTING.md`][am-7] §7). Cloudflare's copy cannot be
read, so forge cannot prove a push keeps the keys every sealed row still needs. For that reason `--commit --rotate` on a ring is refused, and
`--rotate all` without `--local` leaves rings out.

Rotate the deployed ring by hand. Take the current production ring from wherever you keep it, prepend a fresh key, and put the result:

```bash
openssl rand -hex 32                           # the fresh key
wrangler secret put APP_SEAL_KEY_RING          # paste <fresh key>,<current production ring>
```

Keep every old key in the value you paste. Split the variable in the Worker with `parseKeyRingSecrets` from
[`src/crypto/keyring/README.md`][keyring-readme].

---

## Pinning Bun for Workers Builds

Workers Builds installs its own default Bun unless the build variable `BUN_VERSION` is set, and it ignores `packageManager`. Pin the version in
the `package.json` beside `wrangler.jsonc`:

```json
{ "packageManager": "bun@1.3.1" }
```

`cf sync` reads `BUN_VERSION` from it and reports a row for each build settings scope: production, and previews when previews are enabled.
`--commit` writes it, **overwriting a different value** — the one value `cf sync --commit` replaces rather than leaves alone. A version that is not
an exact `bun@X.Y.Z` is refused. With no `bun@` entry there is no row, and a Worker with no Workers Builds configuration reads `unavailable`.

---

## Checking the Workers Builds deploy commands

**`cf sync` reports each Workers Builds deploy command: production, and previews when previews are enabled.** Each scope has its own
forge verbs. Production accepts only `forge cf deploy`. Previews accept `forge cf preview`, or `forge cf upload` for a team that switched its
previews to version uploads. A command is `in-sync` when it runs a verb its scope accepts, directly or through a `package.json` script
(`npm`, `pnpm`, `yarn` or `bun` `run <name>`, with its `pre` and `post` scripts). It must also run no forge verb its scope rejects, and nothing
in it may run `wrangler deploy`, `wrangler versions upload` or `wrangler preview` outside `--dry-run`. Anything else is `drift`. That includes
a Preview command that reaches `forge cf deploy`, which would replace production on every branch build, and a production command that runs
`forge cf preview` or `forge cf upload`, which never deploys production. The row names the verb, and the script it was reached through. An
unset command is judged as Cloudflare's default, `npx wrangler deploy` or `npx wrangler preview`.

**Each existing Preview keeps its own copy of the Preview command, so `cf sync` also reports a row for every Preview that pushes build**,
labelled with its branch and judged the same way. Changing the Preview command reaches only Previews created afterward. To change every
existing Preview too, send the change to the Builds API with `?patch_existing_previews=true`
([Update build settings](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/#update-build-settings)). A Preview that
pushes do not build has no row; the report counts these beneath the section, since a manual build or Deploy Hook still runs their command.
With previews disabled, no Preview is read.

**`--commit` never changes a deploy command, and `--check` exits 1 while either one is `drift`.** Set it in the dashboard under Settings > Build.
The scripts are read from the `package.json` beside `wrangler.jsonc`. A token without Workers CI leaves the commands unchecked, and the report
says so beneath the section.

---

## Setting up credentials

The account scope reads its credentials from `--account-id` and `--api-token` only. An exported `CLOUDFLARE_*` variable is not read. Pass the
token as `--api-token "$VAR"` so it stays out of shell history. The token needs one account permission per resource type it touches: **Read**
for a status run, **Edit** for `--commit`:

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
row names both and prints Cloudflare's own message beneath the table. To separate them without guessing, ask Cloudflare about the token itself:

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  https://api.cloudflare.com/client/v4/user/tokens/verify; echo "EXIT:$?"
```

A `success: false` there is the token; a `success: true` alongside a failing sync is a missing permission.

This is a **CLI credential, not a Worker secret.** Nothing here is a `.dev.vars` key. `forge cf sync` pushes marked keys from that file to
Cloudflare, so a token with edit rights does not belong in that file.

---

## Reconciling zone rules

```bash
forge cf sync zone --config config/site.config.ts   # read-only report, the default
forge cf sync zone --commit                         # writes the entry point rulesets
forge cf sync zone --check                          # exit non-zero on drift, for the gate
```

It reads the `zone` block of a [`@y-core/forge/site`][site-readme] config and reconciles two phase entry point rulesets:
`http_request_firewall_custom` for the route-derived allow-list, and `http_request_dynamic_redirect` for a host-to-apex redirect.

**A `PUT` replaces the phase's whole rule list.** A rule this config does not describe does not survive a `--commit` — including one authored by
hand in the dashboard. That is the point of one source of truth, so know it before the first commit.

**Sync before you push.** The order is always `forge cf sync zone --commit` → push → deploy; the asymmetry that makes it one-directional is
[`@y-core/forge/site`][site-readme]'s. `--check` in the gate turns "you forgot" into a local failure, which is the only place it is cheap to catch.

Credentials are `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN`, read from the environment; either missing is refused before any call is made.
`--zone-id` / `--api-token` exist for a one-off, but a value on a command line lands in shell history.

**No single permission covers both phases:** the firewall phase needs Zone → _Zone WAF: Edit_, the redirect phase Zone → _Dynamic Redirect: Edit_,
and both need Zone → _Zone: Read_.

**Zone read access is not ruleset access.** A token valid, active and scoped to the right zone still reads the phase entry points as HTTP 403, code
10000 "Authentication error", with no hint that a _different_ permission is missing. The permission that unlocks both phases at once is
account-scoped: **Account → _Account Rulesets: Edit_**. Both phases failing together is the signature; a missing per-phase zone permission fails
only one.

---

## Ageing out backups in R2

`forge cf sync lifecycle` keeps one R2 lifecycle rule on a bucket: it deletes objects under a prefix after `--expire-days`, and moves them to
Infrequent Access after `--ia-days`. R2 does the work itself, so pruning old D1 dumps by age costs your Worker nothing:

```bash
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30            # show the rule as it is and as wanted
forge cf sync lifecycle --bucket BACKUPS --expire-days 90 --ia-days 30 --commit   # write it
```

**`--bucket` takes the `r2_buckets` binding or the bucket's own name.** Pass `--prefix` the prefix `forge db backup` was given,
`d1-backups` by default, so each dump and its `.json` sidecar expire together.

**Only forge's own rule is touched.** R2's lifecycle API replaces every rule on a bucket at once, so the run reads them first and writes back
the full list. Forge's rule is replaced in place, by its id (`forge-d1-backups` for the default prefix), and every other rule is kept as it was.
A move to Infrequent Access that would come no earlier than the expiry is refused. The token needs Account → Workers R2 Storage → Edit.

## Generating the env schema

`forge cf gen env` reads `wrangler.jsonc` plus `.dev.vars` and emits one committed module holding a runtime valibot `EnvSchema` and a compile-time
`type Env` — a schema-first replacement for the env half of `wrangler types`. It is one third of the standard three-part env setup, whose full guide
is [`src/config/README.md`][config-readme]:

1. **`config/env.config.ts`**: optional hand-written policy, default-exporting `defineEnvConfig({...})`: `optional: new Set(["RATE_LIMITER"])`
   for bindings absent under `wrangler dev`, or `refinements: { SESSION_SECRET: { minLength: 64 } }` for per-var constraints.
2. **`src/app/env.schema.ts`** — the generated module, committed and regenerated whenever `wrangler.jsonc` bindings change.
3. **`validateBindings(EnvSchema)`** ([`@y-core/forge/app`][app-readme]) — registered as middleware, so the contract is enforced on the first
   request.

**Secret names come from `.dev.vars` unless `wrangler.jsonc` declares `secrets`.** Then `secrets.required` lists them and `.dev.vars` is not read
for names, as `wrangler types` does.

Run it as a script; `forge cf gen env --help` lists the flags that move each path above. **A script that moves a path keeps the flag**, so the
script and the header of the module it writes name the same command:

```json
{ "scripts": { "gen:env": "forge cf gen env --out src/app/env-schema.ts" } }
```

A typical generated module, written by that script:

```ts nocheck
/** GENERATED — do not edit; run `forge cf gen env --out src/app/env-schema.ts`. */

import { v } from "@y-core/forge/validation";

/** The Worker's binding/var surface as a type — inferred from `EnvSchema`. */
export type Env = v.InferOutput<typeof EnvSchema>;

/** The Worker's binding/var surface as a runtime valibot schema. */
export const EnvSchema = v.object({
  MY_KV: v.custom<KVNamespace>((x) => typeof x === "object" && x !== null, "MY_KV must be a KV namespace binding"),
  API_BASE_URL: v.string(),
  SITE_ORIGIN: v.optional(v.string()),
});

declare module "@y-core/forge/config" {
  interface DeclaredEnv extends Env {}
}
```

**The header names the command that regenerates this file.** It carries every flag the run gave a value other than its default, and only those.
Copy it rather than retyping it.

**The closing `declare module` block is what checks your `env()` names.** Once the module is in the program, `createConfig` refuses a name it does
not declare; [`src/config/README.md`][config-readme] shows what that looks like.

**A name only a named environment declares is optional.** A var under `env.<name>.vars`, or a secret under `env.<name>.secrets.required`, with no
top-level counterpart is emitted `v.optional(...)` — `SITE_ORIGIN` above — because `wrangler types` makes it optional too.

**A var set only in the dashboard is declared in `optional`.** A top-level `vars` entry would overwrite the dashboard value on every deploy, so
leave it out of `wrangler.jsonc` and list its name in `config/env.config.ts`; a name in `optional` that nothing else declares is emitted as an
optional string var. A name that is also a top-level `vars` key makes the command throw, naming it.

The command formats the module with `bun fmt` under your own formatter config before writing it, so the generated file passes the lint gate. A
failed format pass writes the file unformatted and logs a warning.

**The gate holds the committed file to `wrangler.jsonc`.** `cloudflareWorkerSteps` runs `validate-env-schema`, which renders the module as this
command would and fails when the file is missing or differs, naming the command to run. `forge verify --fix` rewrites it. A script that moves a
path states the same path to the row, as `envSchema: { out: "src/app/env-schema.ts" }`. The row also fails a `wrangler.jsonc` that declares no
`secrets`: `.dev.vars` is gitignored, so names read from it would differ between your machine and CI. Declare them in `secrets.required`.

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

---

## Running the app locally

**Run `forge cf dev` wherever you would have run `wrangler dev`.** It is `wrangler dev` with forge's development relaxations switched on, so the
`dev` script keeps its asset build and swaps only the last command:

```json
{ "scripts": { "dev": "forge assets build && forge cf dev" } }
```

Wrangler's own flags go after `--`:

```bash
forge cf dev -- --port 8788
```

**These builds arm a Worker, and nothing a deploy runs does.** Each sets the `forge-dev` condition and defines `__FORGE_DEV__`:

- `forge cf dev`, which serves it;
- `forge cf build --dev`, which writes it to an outdir ([below](#building-the-armed-bundle-without-serving-it));
- the test harness's `serveWorker({ dev: true })`, which serves it to a test
  ([`src/testing/README.md`][testing-workerd]).

This list is the one home for which builds are armed; every other page points here.

**`forge cf deploy`, `forge cf upload` and `forge cf preview` are the only deploy commands, and each refuses an armed Worker**
([Deploying](#deploying)). `validate-deploy-unarmed` holds that on every gate run. It fails a committed script or workflow line that runs
`wrangler deploy`, `wrangler versions upload`, `wrangler preview` or `cloudflare/wrangler-action`, and every armed setting the deploy commands
refuse. Forge cannot see a command typed in a terminal, and `forge cf sync --check` fails while a Workers Builds deploy command runs a forge verb
its scope rejects, or none it accepts ([Checking the Workers Builds deploy commands](#checking-the-workers-builds-deploy-commands)).

In an armed build, and in no other:

- a route behind `rateLimit` runs without its limiter binding, and logs a warning instead of answering `503`;
- `crossOriginProtection()` accepts a request carrying no Fetch Metadata headers;
- `originProtection` and `originGuard` admit the origins `FORGE_DEV_ORIGINS` lists in `.dev.vars`
  ([`src/security/README.md`][security-origins]);
- Turnstile accepts Cloudflare's published testing secrets ([`src/auth/README.md`][auth-turnstile]);
- the 500 page shows the thrown message, escaped.

A plain `wrangler dev` gets none of these, and neither does `wrangler deploy`, so a local run that behaves like production is one command away.

To make code of your own behave differently under `forge cf dev`, put it on your app's `#app/relax` pair ([`src/relax/README.md`][relax-readme]).

**With several `-c` configs, put the app's first.** Only the first config's Worker is armed:

```bash
forge cf dev -- -c wrangler.jsonc -c ../auth-worker/wrangler.jsonc
```

**`forge cf dev` and `forge cf build --dev` set `forge-dev` in `WRANGLER_BUILD_CONDITIONS` for wrangler's own process and leave your shell
alone** ([`NAMESPACES.md`][ns-5i] §5i). A deploy from a shell that carries it bundles every development module, and `validate-deploy-unarmed`
fails on the variable, on every run, before that can happen ([`src/tooling/gate/README.md`][gate-readme]).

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

**Run `forge cf deploy` wherever you would have run `wrangler deploy`, `forge cf preview` for `wrangler preview`, and `forge cf upload` for
`wrangler versions upload`.** Wrangler's own flags go after `--`:

```bash
forge cf deploy -- -e production
forge cf preview -- --name pr-42
forge cf upload -- --preview-alias pr-42
forge cf deploy --check -- -e production   # judges only, deploys nothing
```

**Each refuses before wrangler uploads anything, and no flag permits what it refuses:**

- `forge-dev` in `WRANGLER_BUILD_CONDITIONS`, in the shell, a `.env*` file or an `--env-file`;
- `__FORGE_DEV__` in a `--define`, a `define` or a `previews.define`;
- a `*.dev.ts` in an `--alias` or `alias`;
- `FORGE_DEV_ORIGINS` in a `--var`, a `--secrets-file`, `vars` or `previews.vars`;
- an armed `build.command`;
- a `main`, `--assets`, `--site` or asset directory that reads `.forge/` or a marked bundle;
- then, in a `wrangler deploy --dry-run` of the same arguments: any `*.dev.ts` module, any file under `.forge/` or beneath a `.forge-armed`
  marker, and any module carrying the `//! forge:armed` banner.

**`forge cf preview` also refuses a config with no `previews` block**, before anything is spawned and under `--check` too. Without one,
`wrangler preview` builds with the Workers Builds dashboard's Preview base config, which forge never sees. It reads the block of the environment
`-e`/`--env` or `CLOUDFLARE_ENV` selects, else the top-level one that environment inherits, as wrangler does. `"previews": {}` is enough.

**It owns how the bundle is built.** It refuses `--dry-run`, `--outdir`, `--outfile`, `--metafile`, `--cwd`, and an unbundled deploy
(`--no-bundle` or `no_bundle`), because an unbundled file is one it cannot see into. It reads `wrangler.json`, `wrangler.jsonc` or the `-c`
config. It refuses `wrangler.toml` and a `.wrangler/deploy/config.json` redirect.

**The dry run builds the Worker a second time**, so a custom `build.command` runs twice. Set the Workers Builds deploy command to the `deploy`
script ([`src/tooling/db/README.md`][db-readme]) and the Preview command to `forge cf preview`, which keeps Cloudflare's default preview behaviour.
A team that switched its non-production branches to version uploads sets `forge cf upload` there instead. `forge cf sync --check` fails while
either dashboard command runs wrangler directly.

**Whether to deny these commands in your `settings.local.json` turns on whether your agent workspace holds a Cloudflare credential**
([`NAMESPACES.md`][ns-5i] §5i).

---

## Inspecting local data while the app runs

**Add `/cdn-cgi/local/explorer` to the URL `forge cf dev` prints and open it in a browser** — `http://localhost:8787/cdn-cgi/local/explorer` on
wrangler's default port. This is Cloudflare's Local Explorer. It reads and edits the local data the running app uses: KV keys, R2 objects, D1
tables, a Durable Object's SQLite tables, and Workflow instances. It finds the bindings `wrangler.jsonc` declares by itself. What it can view and
edit for each binding is listed on [Cloudflare's Local Explorer page](https://developers.cloudflare.com/workers/local-development/local-explorer/).

### Running a cron handler on demand

Local development never fires a Cron Trigger on its own. Run your `scheduled()` handler from **Cron Triggers** in Local Explorer, or from a
script:

```bash
curl -X POST "http://localhost:8787/cdn-cgi/local/explorer/api/local/scheduled?worker=my-app" \
  -H "Content-Type: application/json" --data '{"cron":"0 * * * *"}'
```

The `worker` value is the Worker's name, matched exactly, and a `GET` on `/cdn-cgi/local/explorer/api/local/workers` lists the names.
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

This warning is about Cloudflare's `cf` binary. `forge cf sync --local` is forge's own flag, and it rotates values in `.dev.vars`.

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

The subpath exports `parseWranglerConfig` and nothing else. Why it is published separately is [`docs/NAMESPACES.md`][ns-3c] §3c.

---

## Driving it without the CLI

```ts
import { createDevCommand, createGenEnvCommand, createSyncAccountCommand, createSyncZoneCommand } from "@y-core/forge/tooling/cf";
```

Each `create*Command` returns the `Command` the `forge` binary attaches, ready to hand to `execute`. The barrel also publishes the reconciliation
engine beneath them, so an application can drive it without the command layer.

**Drive generation through `createGenEnvCommand`.** The generator core is `@internal` and exports nothing from the barrel — there is no supported
way to assemble a schema from the internal pieces.

---

## Gotchas

**A rate limiter has no account-level API** — nothing to list, and nothing to create. `namespace_id` is not the id of a remote resource: it is a
positive-integer string you pick to identify the namespace within the account, and wrangler only type-checks it. (`/zones/{zone_id}/rate_limits`
exists but is the deprecated _zone_ WAF product, unrelated to the Workers `ratelimits` binding.) A rate limiter is observable on a **deployed
Worker**, as a `ratelimit` entry in its settings.

**Vars are reported, never written.** A var lives in the wrangler config and `wrangler deploy` is what puts it on the remote, so `sync` compares and
stops there, `--commit` included. A var that is absent is reported as `deploy-pushes` and one that has drifted as `drift`, with both values in the
detail, and the next deploy pushes it.

**A secret's value is not readable.** Cloudflare returns a secret's name and type and never its value, so a secret is compared by
name and nothing more, and the row says so rather than implying the values match.

**A Cloudflare Pages config is refused.** A wrangler config declaring `pages_build_output_dir` stops the run before any request, because forge
supports Workers only.

**A config write-back is a surgical splice.** Comments, blank lines, key order, indentation and line endings survive byte-for-byte, so a `git diff`
after a successful `sync --commit` shows inserted `"id"` lines and nothing else. An **inexpressible edit refuses** (an added array, a removed key, a
changed type), naming the exact paths and how many comments are at risk. `--force` takes the destructive whole-file rewrite and reports what it
destroyed. A splice that fails its own verification writes nothing, `--force` included.

---

## See also

- [`src/site/README.md`][site-readme] — the zone block this reconciles, and the allow-list rulings behind it
- [`src/config/README.md`][config-readme] — the three-part env setup `gen env` is one third of
- [`src/app/README.md`][app-readme] — `validateBindings`, which enforces the generated schema
- [`docs/NAMESPACES.md`][ns-5i] §5i — why a development relaxation is a module the build selects, never an option
- [`docs/SOURCE_OF_TRUTH.md`][sot-2f] §2f — why this README, and not a `docs/` document, owns the rulings above

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[app-readme]: ../../app/README.md
[auth-turnstile]: ../../auth/README.md#challenging-bots-on-the-sign-in-and-sign-up-forms
[config-readme]: ../../config/README.md
[db-readme]: ../db/README.md
[gate-readme]: ../gate/README.md
[keyring-readme]: ../../crypto/keyring/README.md#rotating-the-root-secret
[ns-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[ns-5i]: ../../../docs/NAMESPACES.md#5i-dev-only-relaxations--a-relax-module-never-a-boolean-on-a-production-option
[relax-readme]: ../../relax/README.md
[security-origins]: ../../security/README.md#deriving-allowed-origins-from-site_origin
[session-readme]: ../../session/README.md#rotating-a-signing-secret
[sh-4e]: ../../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[site-readme]: ../../site/README.md
[sot-2f]: ../../../docs/SOURCE_OF_TRUTH.md#2f-the-prose-rows
[testing-workerd]: ../../testing/README.md#running-a-suite-in-the-real-workers-runtime
