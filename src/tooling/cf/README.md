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
your `wrangler.jsonc` ([`BUILD_TOOLING.md`][bt-4a] §4a). `forge cf --help` lists the verbs.

---

## Choosing the account or the zone scope

`forge cf sync` is `forge cf sync account`: the bindings, vars and secrets of the Worker. `forge cf sync zone` reconciles the zone's rules with your
site config ([Reconciling zone rules](#reconciling-zone-rules)). Each report names its scope in its header, and a run on the account scope says
so when a zone config exists that it did not touch. Why the scopes are the objects is [`BUILD_TOOLING.md`][bt-4b] §4b.

---

## Reading the report

The table prints the label; `--json` carries the action id.

| label | `--json` action | meaning |
| --- | --- | --- |
| in sync | `in-sync` | verified present on both sides; nothing to do |
| local only | `local-only` | by design never goes remote — an unmarked `.dev.vars` key |
| deploy pushes | `deploy-pushes` | the next `wrangler deploy` puts it there; this tool never writes it |
| drift | `drift` | present on both sides, and the two disagree |
| create on --commit | `would-create` | `--commit` would create it here |
| rotate on --commit | `would-rotate` | `--commit` would generate a new value remotely — the local one is never sent |
| created | `created` | a write happened — it did not exist and now does |
| updated | `updated` | a write happened — it existed and its value was changed |
| rotated | `rotated` | a write happened — a freshly generated value replaced the remote one |
| remote only | `remote-only` | present remotely and declared nowhere locally |
| unavailable | `unavailable` | the remote target does not exist |
| refused | `refused` | the run refused this entry on purpose and fails; the detail says why |
| error | `error` | the operation failed; the detail carries the cause |

**`unavailable` means a missing remote _target_**, such as a Worker script that is not there. A binding that `--commit` would create reads
create on --commit. What each row claims, and why `Remote: yes` means presence rather than success, is [`BUILD_TOOLING.md`][bt-4a] §4a.

---

## Reconciling account bindings

A binding declared locally and not matched remotely is **offered to be created**, and `--commit` writes its resolved remote id back into the
config. When an id in the config resolves to nothing, the lookup falls back to the name, and the row says which id failed.

A created binding is named after the project and the binding: project `my.app` and binding `CACHE` give `MY_APP_CACHE`, and `my-app-cache` for
an R2 bucket or a queue. A var or a secret keeps its local name. The lookup order and the naming rule are [`BUILD_TOOLING.md`][bt-4c] §4c.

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
`preview_database_id` from a `<name>-preview` database; an id that resolves to nothing is reported `unavailable` ([`BUILD_TOOLING.md`][bt-4c]
§4c).

A preview database is never created for you: create `<name>-preview` with `wrangler d1 create` and set its id as `preview_database_id`.

---

## Pushing secrets

A `.dev.vars` key is a secret only when you mark it. Put `# forge:push` on the line above it, and `--commit` pushes it; a deploy does not carry
it. An unmarked key stays local:

```bash
# .dev.vars
# forge:push
STRIPE_API_KEY=sk_live_example
LOCAL_DEBUG=1
```

`--commit` creates a secret that is missing remotely and never overwrites one that exists.
A name that is also in `vars` is refused, and so is a development-only binding such as
`FORGE_DEV_ORIGINS` marked `# forge:push`; the row's detail says why. Why, and why no value is ever printed, is [`BUILD_TOOLING.md`][bt-4d] §4d.

`.dev.vars` is read the way dotenv reads it, which is what wrangler pushes: an unquoted value ends at the first ` #`, so `API_KEY=abc # prod key`
sends `abc` and not the comment. Double quotes suppress that cut and expand `\n` and `\r`; single quotes are literal.

---

## Rotating a secret

A secret this project generated, such as an `INTERNAL_API_TOKEN`, can be replaced with 32 fresh bytes of hex, the shape `openssl rand -hex 32`
produces. Mark it `# forge:generate` in `.dev.vars`, and leave a third-party API key unmarked ([`BUILD_TOOLING.md`][bt-4e] §4e):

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

`--rotate` pushes a new value and neither prints it nor writes it to `.dev.vars`. `--local --rotate` replaces only the development value and
needs no credentials. A rotation leaves the marker comment in place. Naming an unmarked or unknown key refuses the whole run, and both forms
need `--commit`.

### Rotating a key ring

A key ring is one variable of comma-joined hex secrets, newest first, and it rotates by prepending a key. Mark it `# forge:ring`, not
`# forge:generate`:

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

`--local --rotate` on a ring with no value yet seeds it with one key, and `--local --rotate all` includes every ring. A plain `--commit` creates
a ring that is missing remotely and leaves one that exists alone, and `--commit --rotate` on a ring is refused ([`BUILD_TOOLING.md`][bt-4e]
§4e). When to rotate is [`AUTH_MOUNTING.md`][am-7] §7.

Rotate the deployed ring by hand. Take the current production ring from wherever you keep it, prepend a fresh key, and put the result:

```bash
openssl rand -hex 32                           # the fresh key
wrangler secret put APP_SEAL_KEY_RING          # paste <fresh key>,<current production ring>
```

Keep every old key in the value you paste. Split the variable in the Worker with `parseKeyRingSecrets` from
[`src/crypto/keyring/README.md`][keyring-readme].

---

## Pinning Bun for Workers builds

Workers Builds installs its own default Bun unless the build variable `BUN_VERSION` is set, and it ignores `packageManager`. Pin the version in
the `package.json` beside `wrangler.jsonc`:

```json
{ "packageManager": "bun@1.3.1" }
```

`cf sync` reads `BUN_VERSION` from it and reports a row for each build settings scope: production, and previews when previews are enabled.
`--commit` writes it, overwriting a different value ([`BUILD_TOOLING.md`][bt-4c] §4c). A version that is not an exact `bun@X.Y.Z` is
refused. With no `bun@` entry there is no row, and a Worker with no Workers Builds configuration reads `unavailable`.

---

## Checking the Workers builds deploy commands

**`cf sync` reports each Workers Builds deploy command: production, and previews when previews are enabled.** Each scope has its own
forge verbs. Production accepts only `forge cf deploy`. Previews accept `forge cf preview`, or `forge cf upload` for a team that switched its
previews to version uploads. A command is `in-sync` when it runs a verb its scope accepts, directly or through a `package.json` script
(`npm`, `pnpm`, `yarn` or `bun` `run <name>`, with its `pre` and `post` scripts). It must also run no forge verb its scope rejects, and nothing
in it may run `wrangler deploy`, `wrangler versions upload` or `wrangler preview` outside `--dry-run`. Anything else is `drift`. That includes
a Preview command that reaches `forge cf deploy`, which would replace production on every branch build, and a production command that runs
`forge cf preview` or `forge cf upload`, which never deploys production. The row names the verb, and the script it was reached through. An
unset command is judged as Cloudflare's default, `npx wrangler deploy` or `npx wrangler preview`.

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

**Keep the token out of `.dev.vars`.** It is a CLI credential, not a Worker secret ([`BUILD_TOOLING.md`][bt-4d] §4d).

---

## Reconciling zone rules

```bash
forge cf sync zone --config config/site.config.ts   # read-only report, the default
forge cf sync zone --commit                         # writes forge's own rules, keeps every other
forge cf sync zone --check                          # exit non-zero on drift, for the gate
```

It reads the `zone` block of a [`@y-core/forge/site`][site-readme] config and reconciles two phase entry point rulesets:
`http_request_firewall_custom` for the route-derived allow-list, and `http_request_dynamic_redirect` for a host-to-apex redirect.

**Forge owns only the rules it marked.** Each of its rules carries a `ref`, `forge:firewall:allow` or `forge:redirect:apex`; every other rule
in the phase — one you wrote in the dashboard, AI Crawl Control's block rule, another tool's — is foreign, and `--commit` writes it back unchanged,
with its `id` and in its place ([`BUILD_TOOLING.md`][bt-4f] §4f). The report has one row per rule, with an `Owner` column: forge's rows read
`in sync`, `create`, `update` or `delete on --commit`, foreign rows read `kept` and never count as drift. A phase holding only foreign rules is
never written, and an existing ruleset keeps its description.

**The first sync after upgrading adopts forge's old rules.** A rule without a `ref` whose description is the one forge writes
(`Allow-list: <apex> served surface` or your `allow.description`; `Redirect <hosts> to <apex>` with every host under the apex) reads
`adopt on --commit`, naming the claimed rule's own description, and is claimed in place, not duplicated. A path redirect such as
`Redirect /old-shop to <apex>` is foreign and kept. More than one such rule in a phase refuses that phase, naming each; delete or rename the
extras in the dashboard.

**Forge never reorders a foreign rule.** Cloudflare advises that AI Crawl Control's rule go first in the firewall phase; that move is yours, in the
dashboard, and later syncs keep it. Before the first `--commit` on a production zone, run the dry run and check every foreign rule reads `kept`.

**Run `forge cf sync zone --commit` before you push and deploy**, and put `--check` in the gate so that a forgotten sync fails locally. Why the
order runs one way is [`ROUTING_AND_MIDDLEWARE.md`][ram-7b] §7b.

Credentials are `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN`, read from the environment; either missing is refused before any call is made.
`--zone-id` / `--api-token` exist for a one-off, but a value on a command line lands in shell history.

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

Forge's rule has the id `forge-d1-backups` for the default prefix, and every other rule on the bucket is kept ([`BUILD_TOOLING.md`][bt-4f]
§4f). A move to Infrequent Access that would come no earlier than the expiry is refused. The token needs Account → Workers R2 Storage → Edit.

## Generating the env schema

`forge cf gen env` reads `wrangler.jsonc` plus `.dev.vars` and emits one committed module holding a runtime valibot `EnvSchema` and a compile-time
`type Env` — a schema-first replacement for the env half of `wrangler types`. It is one third of the standard three-part env setup, whose full guide
is [`src/config/README.md`][config-readme]:

1. **`config/env.config.ts`**: optional hand-written policy, default-exporting `defineEnvConfig({...})`: `optional: new Set(["RATE_LIMITER"])`
   for bindings absent under `wrangler dev`, or `refinements: { SESSION_SECRET: { minLength: 64 } }` for per-var constraints.
2. **`src/app/env.schema.ts`** — the generated module, committed and regenerated whenever `wrangler.jsonc` bindings change.
3. **`validateBindings(EnvSchema)`** ([`@y-core/forge/app`][app-readme]) — registered as middleware, so the contract is enforced on the first
   request.

**Declare your secret names in `wrangler.jsonc` under `secrets.required`.** Without it, names are read from the gitignored `.dev.vars`, and the
gate fails the config ([`BUILD_TOOLING.md`][bt-2g] §2g).

Run it as a script; `forge cf gen env --help` lists the flags that move each path above. Keep the flag in a script that moves a path:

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

**The header names the command that regenerates this file.** Copy it rather than retyping it.

**The closing `declare module` block is what checks your `env()` names.** Once the module is in the program, `createConfig` refuses a name it does
not declare; [`src/config/README.md`][config-readme] shows what that looks like.

**A name that only a named environment declares is emitted `v.optional(...)`**, as `SITE_ORIGIN` is above.

**Declare a var set only in the dashboard in `optional`**, and leave it out of `wrangler.jsonc`. A name in `optional` that nothing else declares
is emitted as an optional string var, and a name that is also a top-level `vars` key makes the command throw ([`BUILD_TOOLING.md`][bt-2g] §2g).

The command formats the module with `bun fmt` under your own formatter config before writing it, so the generated file passes the lint gate. A
failed format pass writes the file unformatted and logs a warning.

**The gate holds the committed file to `wrangler.jsonc`.** `cloudflareWorkerSteps` runs `validate-env-schema`, which fails when the file is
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

**Deploy only through `forge cf deploy`, `forge cf upload` and `forge cf preview`, which refuse an armed Worker** ([Deploying](#deploying);
[`BUILD_TOOLING.md`][bt-8b] §8b). `validate-deploy-unarmed` holds that on every gate run. It fails a committed script or workflow line that runs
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
alone** ([`BUILD_TOOLING.md`][bt-8b] §8b). A deploy from a shell that carries it bundles every development module, and `validate-deploy-unarmed`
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
script ([`src/tooling/db/README.md`][db-readme]) and the Preview command to `forge cf preview`, which keeps Cloudflare's default preview behavior.
A team that switched its non-production branches to version uploads sets `forge cf upload` there instead. `forge cf sync --check` fails while
either dashboard command runs wrangler directly.

**Whether to deny these commands in your `settings.local.json` turns on whether your agent workspace holds a Cloudflare credential**
([`BUILD_TOOLING.md`][bt-8b] §8b).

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

The subpath exports `parseWranglerConfig` and nothing else. Why it is published separately is [`docs/NAMESPACES.md`][n-3c] §3c.

---

## Driving it without the CLI

```ts
import { createDevCommand, createGenEnvCommand, createSyncAccountCommand, createSyncZoneCommand } from "@y-core/forge/tooling/cf";
```

Each `create*Command` returns the `Command` the `forge` binary attaches, ready to hand to `execute`. The barrel also publishes the reconciliation
engine beneath them, so an application can drive it without the command layer.

**Drive generation through `createGenEnvCommand`**, the one supported entry point ([`BUILD_TOOLING.md`][bt-4h] §4h).

---

## Gotchas

**A rate limiter has no account-level API** — nothing to list, and nothing to create. `namespace_id` is not the id of a remote resource: it is a
positive-integer string you pick to identify the namespace within the account, and wrangler only type-checks it. (`/zones/{zone_id}/rate_limits`
exists but is the deprecated _zone_ WAF product, unrelated to the Workers `ratelimits` binding.) A rate limiter is observable on a **deployed
Worker**, as a `ratelimit` entry in its settings.

**A var that is absent remotely reads `deploy-pushes`, and one that has drifted reads `drift`.** `sync` never writes a var, `--commit` included;
your next deploy pushes it ([`BUILD_TOOLING.md`][bt-4d] §4d).

**A secret row matches by name only**, because Cloudflare never returns a secret's value.

**A config declaring `pages_build_output_dir` stops the run** before any request ([`BUILD_TOOLING.md`][bt-4g] §4g).

**If a write-back to `wrangler.jsonc` cannot be made as a splice, the run refuses**, naming the paths and the comments at risk: an added array, a
removed key or a changed type. `--force` rewrites the whole file and reports what it destroyed ([`BUILD_TOOLING.md`][bt-4g] §4g).

---

## See also

- [`docs/BUILD_TOOLING.md`][bt-4] §4 — the decisions behind every verb here
- [`src/site/README.md`][site-readme] — the zone block this reconciles
- [`src/config/README.md`][config-readme] — the three-part env setup `gen env` is one third of
- [`src/app/README.md`][app-readme] — `validateBindings`, which enforces the generated schema
- [`docs/NAMESPACES.md`][n-5i] §5i — why a development relaxation is a module the build selects, never an option

[am-7]: ../../../docs/AUTH_MOUNTING.md#7-rotating-the-key-ring
[app-readme]: ../../app/README.md
[auth-turnstile]: ../../auth/README.md#challenging-bots-on-the-sign-in-and-sign-up-forms
[bt-2g]: ../../../docs/BUILD_TOOLING.md#2g-cloudflareworkersteps--the-fleet-preset
[bt-4]: ../../../docs/BUILD_TOOLING.md#4-reconciling-a-worker-with-cloudflare
[bt-4a]: ../../../docs/BUILD_TOOLING.md#4a-reports-by-default-writes-on-commit
[bt-4b]: ../../../docs/BUILD_TOOLING.md#4b-the-verb-and-object-grammar
[bt-4c]: ../../../docs/BUILD_TOOLING.md#4c-the-id-is-the-bindings-identity
[bt-4d]: ../../../docs/BUILD_TOOLING.md#4d-secrets-are-never-read-back-or-echoed
[bt-4e]: ../../../docs/BUILD_TOOLING.md#4e-a-key-rotates-only-when-marked
[bt-4f]: ../../../docs/BUILD_TOOLING.md#4f-forge-owns-only-its-marked-rules
[bt-4g]: ../../../docs/BUILD_TOOLING.md#4g-config-edits-are-surgical-or-refused
[bt-4h]: ../../../docs/BUILD_TOOLING.md#4h-the-env-schema-is-generated-never-assembled
[bt-8b]: ../../../docs/BUILD_TOOLING.md#8b-an-armed-build-is-never-deployed
[config-readme]: ../../config/README.md
[db-readme]: ../db/README.md
[gate-readme]: ../gate/README.md
[keyring-readme]: ../../crypto/keyring/README.md#rotating-the-root-secret
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[n-5i]: ../../../docs/NAMESPACES.md#5i-dev-only-relaxations-live-in-relax
[ram-7b]: ../../../docs/ROUTING_AND_MIDDLEWARE.md#7b-the-edge-allow-list-and-its-deploy-order
[relax-readme]: ../../relax/README.md
[security-origins]: ../../security/README.md#deriving-allowed-origins-from-site_origin
[session-readme]: ../../session/README.md#rotating-a-signing-secret
[sh-4e]: ../../../docs/SECURITY_HARDENING.md#4e-one-declaration-per-rate-limit
[site-readme]: ../../site/README.md
[testing-workerd]: ../../testing/README.md#running-a-suite-in-the-real-workers-runtime
