---
title: D1 Database Management
description: "The `forge db` command tree: migrations composed from declared schema files, applied forward-only with checksums and a schema fingerprint, D1 backups into R2 and their restore, and idempotent seeds."
audience: consumer
---

# `@y-core/forge/tooling/db`

`forge db` takes your D1 database from a hand-written `schema.sql` to a running database and back again. You edit the desired state; forge
composes the migration, applies it forward-only, and records what it applied. Most use is the command line. To attach the command tree to a CLI
of your own, import it:

```ts
import { createDbCommands } from "@y-core/forge/tooling/db";
```

`migrate`, `seed` and `schema` carry verbs, and a bare group runs its first verb with the same flags: `forge db migrate` is
`migrate apply`, `forge db seed` is `seed apply`, `forge db schema` is `schema check`.

It reaches a local database through `wrangler`'s `getPlatformProxy` and a deployed one through the D1 REST API; a Worker uses
[`STORAGE_BINDINGS.md`][sb-1] §1.

---

## Getting started

Standing up a local database is two commands, and a third to see where you are:

```bash
forge db migrate                # apply every pending migration
forge db seed                   # load the development data
forge db migrate status         # applied, pending, and where files and database disagree
```

Every verb takes the same shared flags, and `--help` on any verb lists them with its own. `--env` selects the wrangler config's `env.<name>` block.
`--json` prints one JSON document on stdout and nothing else.

A destructive verb asks before it acts, through the prompt [`@y-core/forge/tooling/cli`][cli-readme] owns, and refuses a run with no terminal that
did not pass `--yes`. `backup --keep` is the exception: the count it names is the consent, so it prunes with no prompt, as a scheduled backup needs.

---

## Choosing which database a command acts on

`--target` is `place[:database]`, the places being `local`, `standby`, `remote` and `preview`. What each place is, and where its state lives, is
[`DATABASE_MANAGEMENT.md`][dm-2] §2; `standby` in particular is generated rather than checked in ([§2a][dm-2a]).

```bash
forge db migrate --target remote            # CLOUDFLARE_API_TOKEN exported
forge db migrate --target local:analytics   # the d1_databases entry named analytics
forge db migrate --db ANALYTICS             # the same entry, by binding
```

**Name the database when the config declares more than one.** A config with several `d1_databases` entries and a run naming none is refused rather
than resolved to the first. `standby` reads the two parts differently: `:database` names the standby database itself, defaulting to
`<database>-standby`, and `--db` picks the entry it shadows.

---

## Writing a migration

Edit `schema.sql` — the desired state is the only SQL you author — then compose, check and apply:

```bash
forge db migrate compose add_sessions   # writes config/db/migrations/0005_add_sessions.sql, the snapshot and config/db/tables.ts
forge db lint                           # the stamp, the rules and every drop or rename, against the local database
forge db migrate --dry-run              # what would run, writing nothing
forge db migrate                        # run it
forge db schema check                   # file, snapshot and migrations agree
```

**A drop or a rename is refused until you name the plan.** Read the plan the refusal prints, then compose again with the digest it printed:

```bash
forge db migrate compose drop_legacy_events --allow-destructive <digest>
```

What the digest covers and the approval lines compose writes are [`DATABASE_MANAGEMENT.md`][dm-9b] §9b's.

**A rename is `--rename old:new` or it is a drop** — `table.old:new` for a column, repeatable, and never inferred.

**When a merge leaves a migration composed against another history**, `forge db migrate` refuses it. The repair depends on where it has run:

- **Applied nowhere:** delete the file and run `forge db migrate compose <name>` again, which composes it against the merged history.
- **Applied on some target:** run `forge db migrate compose --restamp <name>`. It rewrites the file's stamp to the history now on disk and leaves
  its body untouched. Add `--dry-run` to print what it would restamp and write nothing.

Why a restamp is the repair for an applied file only is [`SCHEMA_COMPOSITION.md`][sc-6] §6.

**To adopt a database forge did not build, write its `schema.sql` by hand**, because no verb generates one ([`SCHEMA_COMPOSITION.md`][sc-2] §2).
Add the file to `schemas` in `config/db.config.ts`, then run `forge db migrate compose --dry-run`. It reports no changes exactly when the
declaration and the migrations already agree, and prints the difference when they do not.

Why the emitted SQL alters in place or rebuilds through a copy, and what a rebuild takes with it, is [`SCHEMA_COMPOSITION.md`][sc-4] §4; renames are
[§5][sc-5], and the stamp and snapshot [§6][sc-6].

---

## Applying migrations

```bash
forge db migrate                        # every pending migration
forge db migrate --to 0004              # stop there, reporting the rest as left for a later run
forge db migrate --dry-run              # what would run
forge db migrate --tests                # the state `forge cf dev --tests` serves
```

**`--tests` applies to the tests profile's state directory**, the local database `forge cf dev --tests` serves and clears when it starts, so a
browser suite's setup migrates the database its server reads and leaves the dev state alone. It opens the D1 entry `env.test` binds, with no
fallback to the top level, so it refuses a wrangler config that does not declare `env.test`, and any `--env` other than `test`. It takes
`--target local` only, and `--rehearse` refuses it ([`DATABASE_MANAGEMENT.md`][dm-2] §2).

**`--env dev` and `--env test` refuse `remote` and `preview`** before any request, since only `forge cf dev` serves `env.dev` and only
`forge cf dev --tests` serves `env.test`. The refusal names the local target to use instead.

What each lint rule refuses is [`DATABASE_MANAGEMENT.md`][dm-5] §5. After lint, the analysis refuses a drop or rename that the file's own lines
do not approve, on every target ([§9b][dm-9b]).

**An app that composes `@y-core/forge/auth/relying/schema.sql` keeps a plain `user_id`**, with no foreign key to an `auth_` table, and removes a
deleted user's rows through `syncAuthDeletions` (`auth-key-without-auth-schema`, [`DATABASE_MANAGEMENT.md`][dm-5] §5). A pending migration's key
passes when a later pending migration drops its table, so an embedded chain followed by the switch's drop migration lints clean.

**Rehearsing runs the pending migrations against real rows first.** `--rehearse` loads the newest complete local R2 dump into a scratch database,
applies there, and reports, then touches the target. `--dump <key>` rehearses against a dump you name instead. Rehearsal is worth its cost for a
migration that rebuilds a table ([`DATABASE_MANAGEMENT.md`][dm-6f] §6f).

Lint the SQL on its own at any time:

```bash
forge db lint                   # the migrations the local database does not hold yet
forge db lint --target remote   # the ones the deployed database does not hold yet
forge db lint --seeds           # the seeds instead
```

---

## Typing query rows

`forge db types` writes one row interface per declared table, and a `Tables` map, to `config/db/tables.ts`. Compose writes the same file, so it
changes with every migration:

```bash
forge db types            # write config/db/tables.ts from the declared schemas
forge db types --check    # write nothing; exit non-zero when the file is absent or out of date
```

Import a table's interface, such as `UsersRow` for `users`, and pass it as the row type of `D1Client.query<T>` or `queryOne<T>`
([`src/storage/db/README.md`][db-client-readme]). The `types` field of `config/db.config.ts` moves the file
([Declaring what forge reads](#declaring-what-forge-reads)).

---

## Seeding a database

A seed is a `.sql` file in a declared seeds directory, keyed by that directory and its file name. A first line of `-- forge:places` restricts it;
without one it runs on `local` and `standby` only, and a deployed run reports it as `excluded`:

```sql
-- forge:places local,standby
INSERT OR IGNORE INTO users (email, role) VALUES ('${ADMIN_EMAIL:-admin@example.com}', 'admin');
```

`${VAR}` and `${VAR:-default}` are substituted at apply time and never when the file is hashed, so the same file on a machine with a different
environment is not a changed seed. A `${VAR}` outside a SQL string literal is accepted only as an identifier-like token or a number — quote the
placeholder when the value is data.

```bash
forge db seed                           # every seed that has not run
forge db seed --only admin --rerun      # just that one, and again although it ran
forge db seed status --check            # exit non-zero while a seed would run or has changed
forge db seed reset                     # forget the history; the rows the seeds wrote stay
```

`--only` takes `<dir>:<name>`, or a bare name no two seeds directories share, and `--dir` runs one of the directories `config/db.config.ts`
names instead of every one. It is matched by where it resolves, so `./seeds` and `seeds/` are the `seeds` entry, and an undeclared directory is
refused.

**A seed run refuses before anything is written** when a check fails; each refusal names its repair. What the run refuses is
[`DATABASE_MANAGEMENT.md`][dm-7] §7's, and where a row belongs — migration or seed — is [§7a][dm-7a]. A seed whose file changed since it ran is
left out and the run exits non-zero; `--rerun` runs it again.

**To write a seed from rows you hold in memory, call `composeSeedFixture` from a build script.** It has no CLI verb. It proves the rows against
the declared schema before it writes the file, and what it refuses is [`DATABASE_MANAGEMENT.md`][dm-7b] §7b's:

```ts
import { composeSeedFixture, withDbRun } from "@y-core/forge/tooling/db";

await withDbRun(
  { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root: undefined, json: false, yes: true },
  undefined,
  {},
  (run) =>
    composeSeedFixture(run, {
      path: "config/db/seeds/demo-users.sql",
      tables: ["users"],
      rows: { users: [{ id: "0192f8a1-b2c3-7d4e-8f00-000000000001", email: "demo@example.com" }] },
      places: ["local", "standby"],
    }),
);
```

`tables` is the load order, so a table another one references comes first. `withDbRun` is
[Driving it from your own CLI](#driving-it-from-your-own-cli)'s.

---

## Adding a column that existing rows need a value for

A migration carries schema only, so the data a new column needs arrives in three steps, each released on its own. The running Worker survives each
step. Why the order is fixed is [`DATABASE_MANAGEMENT.md`][dm-7a] §7a.

1. Declare the column nullable, or with a constant `DEFAULT`, in `schema.sql`. Then compose and apply it:

   ```bash
   forge db migrate compose add_posts_slug
   forge db migrate --target remote
   ```

2. Write the fill as a seed whose first line names every place it runs on, and apply it:

   ```sql
   -- forge:places local,standby,preview,remote
   UPDATE posts SET slug = lower(replace(title, ' ', '-')) WHERE slug IS NULL;
   ```

   ```bash
   forge db seed apply --target remote
   ```

3. Once every row holds a value, make the column `NOT NULL` in `schema.sql`. Compose it, and rehearse the rebuild against real rows on a local
   database before you apply it to the deployed one. `--rehearse` refuses a deployed target:

   ```bash
   forge db migrate compose tighten_posts_slug
   forge db migrate --rehearse --target local
   forge db migrate --target remote
   ```

---

## Undoing an apply

What takes a database back depends on where it lives, and the ruling is [`DATABASE_MANAGEMENT.md`][dm-3] §3. In practice:

**Deployed.** Every deployed apply captures a Time Travel bookmark first and prints the command that returns to it:

```bash
$ forge db migrate --target remote
undo: forge db bookmark restore --target remote --bookmark 000000ab-…
applied 2: 0003_add_sessions, 0004_add_index
```

`--no-bookmark` skips that capture, on a seed run too. `forge db bookmark info` captures a point on demand, `--timestamp <when>` bookmarks an
earlier instant, and `bookmark restore` takes exactly one of `--bookmark` or `--timestamp`. A restore asks before discarding every write since the
point it returns to.

**Every restore prints its own undo.** It reads the current bookmark first, and sends nothing when that read fails. The undo names the bookmark D1
says it left; when D1's reply names none or cannot be read, the undo falls back to the bookmark read first, and the output says it may lose a write
that landed in between:

```bash
$ forge db bookmark restore --target remote --bookmark 000000ab-… --yes
restored, but the reply was unreadable
undo with: forge db bookmark restore --target remote --bookmark 000000aa-…
that bookmark was read just before the restore, so an undo to it loses any write that landed in between
```

A restore whose connection fails once it is sent exits 1 with `may have restored` and the same undo. A rate-limited one exits 1 with `not
restored`, and names when the next is allowed if D1 says. `--json` carries the undo's `from` (`restore` or `pre-read`) and `replyReadable`.

**Local.** Back up, then reset; restore a dump into a standby binding:

```bash
forge db backup
forge db reset --expect my-app-db
forge db restore --from <key> --into standby:<binding>
```

Or restore into the standby database itself, which reads the dump from the app's own bucket:

```bash
forge db standby reset --empty --yes
forge db restore --from <key> --target standby --into standby:DB
```

`bookmark` is refused for a local database, and `reset` for a deployed one.

---

## Backing up and restoring

```bash
forge db backup                                   # export the local database into R2, print the dump and its sidecar
forge db backup --target remote --keep 30         # the deployed database, keeping its 30 newest complete dumps
forge db backup list --target remote              # every dump in R2, newest first, complete or not
forge db restore --from <key> --target remote     # import a dump into a new database, and print every mismatch
forge db promote --target remote --restored <id>  # point the binding at that database once its report is clean
forge db backup pull <key> --out backups/         # copy one dump and its sidecar to disk, checked by sha256
forge db backup push backups/<file>.sql           # upload it and its sidecar back under the dump's own key
```

Each verb runs in the CLI itself, against the deployed database over the Cloudflare API with `CLOUDFLARE_API_TOKEN` from the environment
([Setting up credentials][cf-credentials]), or against the local one through the same `getPlatformProxy` bindings, with no dev session running.
Why it works this way is [`DATABASE_BACKUPS.md`][db-3] §3.
A Worker lists and reads the same dumps through [`@y-core/forge/storage/backup`][backup-readme].

### Choosing where the dumps go

**Give the dumps a bucket of their own.** A dump holds the whole database, sessions and password hashes included, so do not let it share a bucket
whose public access, CORS or lifecycle rules were set for other data such as uploads. Declare it as `BACKUPS`, under each `env.<name>` too,
because wrangler does not inherit R2 bindings:

```jsonc
{ "r2_buckets": [{ "binding": "BACKUPS", "bucket_name": "app-d1-backups" }] }
```

`--bucket` names another binding instead. Without it, a config that binds no `BACKUPS` is refused, even when it binds a single other bucket.
`--prefix` defaults to `d1-backups`. `backup`, `list`, `push`, `restore`, `promote` and `reset` each find the dumps by this pair, so a run given
another pair sees other dumps.

### Taking a backup

**`forge db backup` prints the dump's key, size, bookmark, migration head and rows per table.** Each value the dump will not reproduce is printed
as a warning, and the run still exits zero ([`DATABASE_BACKUPS.md`][db-2] §2). `--json` prints the sidecar alone.

**`--keep <n>` deletes every dump older than the newest `n` complete ones**, each with its sidecar, and asks nothing first. Without it every
dump is kept; R2's own lifecycle rule, set with `forge cf sync lifecycle`, ages them out instead.

**To back up on a schedule, run `forge db backup --target remote` from a CI schedule or a cron job**, exporting `CLOUDFLARE_API_TOKEN` from that
runner's secrets. If the token reaches more than one account, set `account_id` in `wrangler.jsonc` or export `CLOUDFLARE_ACCOUNT_ID` too. The
token needs `Account → D1 → Edit` and `Account → Workers R2 Storage → Edit`.

**A deployed dump over the REST object endpoint's cap, or one D1 serves with no stated length, is refused before it is uploaded**, since the dump
goes into R2 through that endpoint. The refusal names the cap.

### Restoring a dump

**`forge db restore --from <key>` never touches the live database.** Pick the target with `--into`:

- **`--into fresh`**, the default, creates `<database>-restore-<epoch ms>` in the jurisdiction of the binding's database. If it is refused
  ([`DATABASE_BACKUPS.md`][db-4a] §4a), restore into a standby instead.
- **`--into standby:<id>`** imports into an existing database that holds no table. Locally it is `standby:<binding>`, a second `d1_databases`
  binding, and the only choice, because local D1 cannot create a database.

The run prints each way the result differs from the dump's sidecar, and exits non-zero if it differs at all. Either way it keeps the report in R2,
at `<prefix>/<database id>/restores/<restored id>.json`, where promotion reads it. `--json` prints the report alone.

### Pointing the app at a restored database

**`forge db promote --target remote --restored <id>` rewrites the binding to the database `restore` created**, once the report under `restores/`
shows no mismatch and names a dump of this binding's own database. It asks first, prints the command that swaps back, and leaves the deploy to
you. `--database-id` with `--database-name` points the binding at any database, which is how the swap back runs. Promotion is its own step for the
reason [`DATABASE_BACKUPS.md`][db-4] §4 gives.

### When a backup or restore fails

**Run the verb again when the failure says to.** Neither verb resumes a failed run. A backup that failed before its sidecar was written leaves no
complete dump, and a failed restore leaves a database that is not the live one, so each says to run it again. A backup whose prune past `--keep`
failed has stored its dump and sidecar: it says so, and the next backup with the same `--keep` prunes again ([`DATABASE_BACKUPS.md`][db-3b] §3b).

### Copying a dump off Cloudflare

**`backup pull` and `backup push` copy a dump between R2 and disk, and keep nothing that does not match its sidecar.** `pull` refuses a dump with
no sidecar, and refuses to write over a file already on disk. It deletes the copy if its size or sha256 differs from the sidecar, and exits
non-zero. `push` needs the `.json` sidecar beside the `.sql` file, and the `--prefix` the dump was taken under. It refuses a key the bucket
already holds, so it never replaces a dump. Into a local bucket it checks the file against the sidecar before uploading anything. Into a deployed
bucket the dump streams through Cloudflare's REST object endpoint, hashed as it goes: an upload that differs is deleted, and the sidecar is written
only once the bytes match. That endpoint refuses an upload over its cap; push a larger dump through R2's S3 API instead.

### Resetting a local database

Pass the database's name with `--expect`, and take a dump first when it holds rows:

```bash
forge db backup
forge db reset --expect <database>
```

`--dump` names which dump to rely on, and `--allow-unbacked` skips the check. What `reset` refuses, and how recent the dump shall be
(`RESET_DUMP_MAX_AGE_MS`), are [`DATABASE_BACKUPS.md`][db-5] §5's.

---

## Rebuilding the standby database

```bash
forge db standby reset             # empty it, apply every migration, then every seed
forge db standby reset --no-seed   # stop after the migrations
forge db standby reset --empty     # stop after emptying it, ready for a restore
```

`--target` defaults to `standby` here and the verb refuses every other place. `--dir` seeds one declared directory. What the standby database is
for, and why nothing it does can reach the local database's state, is [`DATABASE_MANAGEMENT.md`][dm-2a] §2a.

---

## Declaring what forge reads

An optional `config/db.config.ts` exports `dbConfig = defineDbConfig({...})`, typed by `DbHostConfig`. Every field is optional. Each is a path
relative to the root, or a package specifier such as the one `deriveForgeSchemaSpecifier` returns:

```ts
import { defineDbConfig, deriveForgeSchemaSpecifier } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({
  // Loaded in this order, so a file with a FOREIGN KEY comes after the file declaring its target.
  schemas: [deriveForgeSchemaSpecifier("auth"), "config/db/schema.sql"],
  seeds: ["config/db/seeds"],
});
```

Import from `/host`, never from the barrel: `openTestD1` loads `config/db.config.ts` under node, which cannot load the barrel
([`docs/NAMESPACES.md`][n-3c] §3c).

The default layout keeps everything under `config/db/`: `migrations` defaults to `config/db/migrations`, which is both where migrations are read
from and where compose writes; `snapshot` defaults to `config/db/schema.snapshot.json`, and `types` defaults to `config/db/tables.ts`. An entry in
`schemas` may be a file or a directory of `.sql` files. Name forge's own schema with `deriveForgeSchemaSpecifier` ([`DATABASE_MANAGEMENT.md`][dm-8]
§8).

**Point wrangler at the same directory.** Every `forge db` verb refuses a `d1_databases` entry whose `migrations_dir` is not the directory forge
applies from, and names the key to set. `migrations_dir` is resolved from the wrangler config's directory, so a config outside the root names the
path from there. Wrangler's own default is `migrations`, so under the default layout each entry carries `"migrations_dir": "config/db/migrations"`.
A `migrations_pattern` other than `<migrations_dir>/*.sql` is refused too, since forge applies only the directory's top-level `.sql` files.

**Nothing is read that this file does not name**, a dependency's schema included — [`DATABASE_MANAGEMENT.md`][dm-8] §8. The ownership rules that
follow from it are [`SCHEMA_COMPOSITION.md`][sc-3] §3.

---

## Wiring it into scripts and CI

Every app runs the same lifecycle, so the scripts are the same in each. Copy the ones you use into `package.json`:

| Script | Command | What it does |
| --- | --- | --- |
| `dev` | `forge db migrate && forge cf dev` | Applies pending migrations to the local database before the dev server starts |
| `db:status` | `forge db migrate status` | Which migrations are applied and pending, and where the files and the database disagree |
| `db:lint` | `forge db lint` | Checks the migrations the local database does not hold yet: the stamp, the lint rules, and every drop or rename |
| `db:compose` | `forge db migrate compose` | Writes the next migration from the declared schema |
| `db:schema:check` | `forge db schema check` | Confirms the schema files, the snapshot and the migrations agree |
| `db:migrate` | `forge db migrate` | Applies pending migrations to the local database |
| `db:migrate:remote` | `forge db migrate --target remote` | Applies pending migrations to the deployed database, under a bookmark |
| `deploy` | `forge cf apply --commit` | Applies the deployed database's pending migrations as one step of the Workers Builds deploy command ([`src/tooling/cf/README.md`][cf-pipeline]) |
| `db:standby` | `forge db standby reset` | Rebuilds the standby database from the migrations and the seeds |
| `db:backup` | `forge db backup` | Exports the local database through D1's own dumper into R2, beside its sidecar |
| `db:backup:list` | `forge db backup list` | Lists the database's dumps in R2, newest first, each marked complete or not |
| `db:restore` | `forge db restore` | Restores the R2 dump `--from` names into the empty standby `--into standby:<binding>` names |
| `db:reset` | `forge db reset` | Removes the local database's state files, so a restore has an empty target |

Which lines belong in CI, and why neither covers the other, is [`DATABASE_MANAGEMENT.md`][dm-9] §9:

```bash
forge db schema check                             # the files agree with each other
forge db migrate status --check --target remote   # the database agrees with the files
```

To run the first line in the gate, take its rows from `createDbSteps()` in `@y-core/forge/tooling/gate`, which adds `forge db lint`,
`forge db schema check --replay` and `forge db types --check` beside it, or from
`createCloudflareWorkerSteps({ db: true })` on the shared Worker table.

A Workers Builds build has no terminal, so `forge cf apply --commit` runs the migrate as `forge db migrate --target remote --yes`, and it stops at
the first step that fails, so a refusal or a failed migration ships nothing. Why the command takes this form is [`DATABASE_MANAGEMENT.md`][dm-9a]
§9a. Set `CLOUDFLARE_API_TOKEN` as a build secret. Workers Builds sets no `CLOUDFLARE_ACCOUNT_ID`, so forge finds the account as wrangler does
([Setting up credentials][cf-credentials]). If your app declares secrets, `forge cf apply` runs the secrets steps of [Before deploying an
environment][cf-before-deploy] before it migrates.

**When the `deploy` command fails, the step that failed decides the repair.** The command runs only in Workers Builds, so running it again means
pushing a fix to the connected branch, or retrying the build in the dashboard:

- **A step before the migrate refused, the bundle judgment included:** no migration ran and nothing was deployed. Fix it and push.
- **The migrate refused:** it ran no migration and nothing was deployed. Fix the cause and push.
- **The migrate failed partway:** nothing was deployed. Restore to the `undo:` bookmark the build log printed, with both variables exported, then
  fix the cause and push.
- **The deploy step failed or refused after the migrate succeeded:** fix the deploy and push, or retry the build if nothing in the repository
  was at fault. The migrate finds nothing pending, so only the deploy changes anything.

Why the previous Worker keeps serving safely on the new schema in the meantime is [`DATABASE_MANAGEMENT.md`][dm-9c] §9c.

`schema check --replay` goes further than digests: it compares the replayed migrations to the loaded declarations
([`SCHEMA_COMPOSITION.md`][sc-6] §6). Exactly what makes `status --check` fail is [§6c][dm-6c].

---

## Driving it from your own CLI

`createDbCommands()` returns the whole subtree, ready to attach:

```ts
import { addCommand, createCommand, execute } from "@y-core/forge/tooling/cli";
import { createDbCommands } from "@y-core/forge/tooling/db";

const root = createCommand({ name: "forge" });
addCommand(root, createDbCommands());
await execute(root);
```

It takes a `DbContextOverrides` — `io` and `host`, both optional. `io` is the seam every test in this namespace drives: pass a `DbIo` and no command
touches a filesystem, calls Cloudflare or opens a database. `host` supplies the `config/db.config.ts` that would otherwise be
loaded from disk.

To drive one verb without the command layer, run it inside `withDbRun`, which resolves the context and releases what the verb opened. It takes a
whole `SharedDbFlags`, so every key is present even where the value is not:

```ts
import { runMigrate, withDbRun } from "@y-core/forge/tooling/db";

const outcome = await withDbRun(
  { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root: undefined, json: false, yes: true },
  undefined,
  {},
  (run) => runMigrate(run, { dryRun: true, bookmark: true, rehearse: false }),
);
```

A local verb reaches its database in process, through a binding that holds a workerd child open for as long as the run does. `withDbRun` releases it
on the way out; a caller that resolves a context itself with `resolveDbContext` owns that release, and a process that skips it never exits.

The barrel publishes an entry point on this pattern for some verbs — among them `runMigrate`, `checkSchemaDrift`, `composeMigration`,
`runStandbyReset` and `restoreTimeTravelBookmark`. Of the destructive ones only `runMigrate` asks first. `runStandbyReset` and
`restoreTimeTravelBookmark` discard rows without a prompt, and a verb split into a `prepare*` / `execute*` pair, as `prepareReset` and
`executeReset` are, leaves the confirmation between the two to the caller.

---

## Gotchas

**If `wrangler d1 migrations apply` ran against the database, `migrate` refuses.** Forge keeps the migration history
([`DATABASE_MANAGEMENT.md`][dm-4] §4).

**A `--target remote` run needs a real `database_id`, `CLOUDFLARE_API_TOKEN` exported, and an account forge can find.** A missing id, or the
placeholder, refuses the run and points at [`forge cf sync --commit`][cf-readme] rather than guessing. Nothing else authenticates it, not
`wrangler login` and not a flag: a missing token refuses before any request, naming the variable and the `Account → D1 → Edit` permission the
token needs. A token that reaches several accounts, or none, refuses until `account_id` in `wrangler.jsonc` or `CLOUDFLARE_ACCOUNT_ID` names
one ([Setting up credentials][cf-credentials]).

**`--env` reads the environment as wrangler builds it.** An `env.<name>` block with no `d1_databases` gets none from the top level, so `--env`
refuses and names the key to restate. An undeclared name is always refused, even when the config has no `env` table and wrangler would fall back to
the top level.

**`--json` owns stdout.** Progress lines, confirmations and warnings go to stderr under it, so the document on stdout is parseable whole.

**Scratch databases live under `.forge/scratch/`.** Compose, the seed check and rehearsal build them, and nothing run there reaches the app's own
database.

**Keep `schema.snapshot.json` out of the formatter.** Compose writes it with `JSON.stringify(…, null, 2)`, and a formatter that collapses short
objects writes it differently, so the two rewrite each other on alternate runs. Add `"ignorePatterns": ["**/*.snapshot.json"]` to
`.oxfmtrc.json`.

**A drop that followed a file leaving `config/db.config.ts` names the file that declared it** ([`SCHEMA_COMPOSITION.md`][sc-3] §3).

---

## See also

- [`DATABASE_MANAGEMENT.md`][dm] — every ruling this surface implements
- [`SCHEMA_COMPOSITION.md`][sc] — what `migrate compose` decides
- [`DATABASE_BACKUPS.md`][db] — the dump and its sidecar, the restore ladder, and what reset checks
- [`@y-core/forge/tooling/cli`][cli-readme] — the command framework and the `confirm` prompt every destructive verb asks through
- [`@y-core/forge/tooling/cf`][cf-readme] — `forge cf sync --commit`, which provisions the `database_id` a `--target remote` run requires
- [`STORAGE_BINDINGS.md`][sb-1] §1 — the typed D1 client a Worker reads the same database through at runtime

[backup-readme]: ../../storage/backup/README.md#listing-backups-from-an-admin-page
[cf-before-deploy]: ../cf/README.md#before-deploying-an-environment
[cf-credentials]: ../cf/README.md#setting-up-credentials
[cf-pipeline]: ../cf/README.md#running-the-checks-in-the-deploy-pipeline
[cf-readme]: ../cf/README.md
[cli-readme]: ../cli/README.md
[db]: ../../../docs/DATABASE_BACKUPS.md
[db-2]: ../../../docs/DATABASE_BACKUPS.md#2-what-a-dump-cannot-carry
[db-3]: ../../../docs/DATABASE_BACKUPS.md#3-only-the-transport-differs-by-place
[db-3b]: ../../../docs/DATABASE_BACKUPS.md#3b-a-failed-run-is-run-again
[db-4]: ../../../docs/DATABASE_BACKUPS.md#4-the-restore-ladder
[db-4a]: ../../../docs/DATABASE_BACKUPS.md#4a-a-restore-never-targets-the-live-database
[db-5]: ../../../docs/DATABASE_BACKUPS.md#5-reset-and-rehearse-rely-on-a-local-dump
[db-client-readme]: ../../storage/db/README.md
[dm]: ../../../docs/DATABASE_MANAGEMENT.md
[dm-2]: ../../../docs/DATABASE_MANAGEMENT.md#2-targets-and-homes
[dm-2a]: ../../../docs/DATABASE_MANAGEMENT.md#2a-standby--a-second-local-database
[dm-3]: ../../../docs/DATABASE_MANAGEMENT.md#3-the-undo-per-place
[dm-4]: ../../../docs/DATABASE_MANAGEMENT.md#4-the-companion-tables
[dm-5]: ../../../docs/DATABASE_MANAGEMENT.md#5-the-migration-lint-rules
[dm-6c]: ../../../docs/DATABASE_MANAGEMENT.md#6c-status---check-exit-conditions
[dm-6f]: ../../../docs/DATABASE_MANAGEMENT.md#6f-rehearsing-against-real-rows
[dm-7]: ../../../docs/DATABASE_MANAGEMENT.md#7-the-seed-contract
[dm-7a]: ../../../docs/DATABASE_MANAGEMENT.md#7a-migration-or-seed
[dm-7b]: ../../../docs/DATABASE_MANAGEMENT.md#7b-a-generated-fixture-seed
[dm-8]: ../../../docs/DATABASE_MANAGEMENT.md#8-every-position-is-declared
[dm-9]: ../../../docs/DATABASE_MANAGEMENT.md#9-the-ci-gate
[dm-9a]: ../../../docs/DATABASE_MANAGEMENT.md#9a-the-workers-builds-deploy-command
[dm-9b]: ../../../docs/DATABASE_MANAGEMENT.md#9b-the-migration-contract
[dm-9c]: ../../../docs/DATABASE_MANAGEMENT.md#9c-recovering-from-a-torn-deploy
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[sb-1]: ../../../docs/STORAGE_BINDINGS.md#1-storagedb--d1-database-client
[sc]: ../../../docs/SCHEMA_COMPOSITION.md
[sc-2]: ../../../docs/SCHEMA_COMPOSITION.md#2-the-desired-state-file
[sc-3]: ../../../docs/SCHEMA_COMPOSITION.md#3-which-schema-file-declares-each-object
[sc-4]: ../../../docs/SCHEMA_COMPOSITION.md#4-what-compose-emits
[sc-5]: ../../../docs/SCHEMA_COMPOSITION.md#5-renames-are-declared-never-inferred
[sc-6]: ../../../docs/SCHEMA_COMPOSITION.md#6-the-stamp-the-snapshot-and-the-two-checks
