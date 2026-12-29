---
title: D1 Database Management
description: "The `forge db` command tree: migrations composed from declared schema files, applied forward-only with checksums and a schema fingerprint, D1 backups into R2 and their restore, and idempotent seeds."
audience: consumer
---

# `@y-core/forge/tooling/db`

`forge db` takes your D1 database from a hand-written `schema.sql` to a running database and back. You edit the desired state, and forge composes
the migration, applies it forward-only and records it. Most use is the command line. To attach the command tree to a CLI of your own, import it:

```ts
import { createDbCommands } from "@y-core/forge/tooling/db";
```

## Getting started

```bash
forge db migrate                # apply every pending migration
forge db seed                   # load the development data
forge db migrate status         # applied, pending, and where files and database disagree
```

A bare group runs its first verb: `forge db migrate` is `migrate apply`, `forge db seed` is `seed apply`, `forge db schema` is `schema check`.
`--env` selects the wrangler config's `env.<name>` block, and `--json` prints one JSON document on stdout. A destructive verb asks first
([`@y-core/forge/tooling/cli`][cli-readme]); pass `--yes` where there is no terminal.

## Choosing which database a command acts on

`--target` is `place[:database]`, the places being `local`, `standby`, `remote` and `preview` ([`DATABASE_MANAGEMENT.md`][dm-2] §2):

```bash
forge db migrate --target remote            # CLOUDFLARE_API_TOKEN exported
forge db migrate --target local:analytics   # the d1_databases entry named analytics
forge db migrate --db ANALYTICS             # the same entry, by binding
```

**Name the database when the config declares more than one**; a run naming none is refused. For `standby`, `:database` names the standby database
itself, `<database>-standby` by default, and `--db` picks the entry it shadows.

## Writing a migration

Edit `schema.sql`, the only SQL you author, then compose, check and apply:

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

Compose then writes one approval line per drop or rename under the header, inside the body its stamp covers:

```sql
-- forge:drops table "legacy_events"
-- forge:drops column "posts"."summary"
-- forge:drops view "post_counts"
-- forge:renames table "users" "accounts"
-- forge:renames column "posts"."body" "content"
```

Do not edit these lines: a line added or changed by hand fails the stamp. Why approval is per object is [`DATABASE_MANAGEMENT.md`][dm-9b] §9b.

**A rename is `--rename old:new` or it is a drop**: `table.old:new` for a column, repeatable, and never inferred.

**When a merge leaves a migration composed against another history**, `forge db migrate` refuses it. If the file was applied nowhere, delete it and
compose again. If it was applied on some target, run `forge db migrate compose --restamp <name>`, which rewrites the stamp and leaves the body
([`SCHEMA_COMPOSITION.md`][sc-6] §6).

**To adopt a database forge did not build, write its `schema.sql` by hand** and add it to `schemas`. `forge db migrate compose --dry-run` then
reports no changes exactly when the declaration and the migrations agree.

## Applying migrations

```bash
forge db migrate --to 0004              # stop there
forge db migrate --tests                # the env.test database `forge cf dev --tests` serves
forge db migrate --rehearse             # against the newest local R2 dump first, then the target
forge db lint --seeds                   # lint the seeds instead of the migrations
```

`--env dev` and `--env test` take a local target only. The lint rule names are [`DATABASE_MANAGEMENT.md`][dm-5] §5's, and each finding message says
what it refuses. Rehearse a migration that rebuilds a table; `--dump <key>` names another dump.

## Typing query rows

`forge db types` writes one row interface per declared table to `config/db/tables.ts`, and compose rewrites it with every migration. Pass a table's
interface, such as `UsersRow`, as the row type of `D1Client.query<T>` ([`src/storage/db/README.md`][db-client-readme]).

## Seeding a database

A seed is a `.sql` file in a declared seeds directory. A first line of `-- forge:places` names where it runs; without one it runs on `local` and
`standby` only:

```sql
-- forge:places local,standby
INSERT OR IGNORE INTO users (email, role) VALUES ('${ADMIN_EMAIL:-admin@example.com}', 'admin');
```

`${VAR}` and `${VAR:-default}` are substituted at apply time, never when the file is hashed. Quote a placeholder whose value is data.

`forge db seed --only admin --rerun` runs one seed again, `forge db seed status --check` exits non-zero while a seed would run or has changed, and
`forge db seed reset` forgets the history and keeps the rows.

A seed whose file changed since it ran is left out and the run exits non-zero; `--rerun` runs it again. [`DATABASE_MANAGEMENT.md`][dm-7] §7 holds
the seed rulings.

**To write a seed from rows you hold in memory, call `composeSeedFixture` from a build script** ([Driving it from your own
CLI](#driving-it-from-your-own-cli)).

## Adding a column that existing rows need a value for

A migration carries schema only, so a new column's data arrives in three steps, each released on its own ([`DATABASE_MANAGEMENT.md`][dm-7a] §7a).

1. Declare the column nullable, or with a constant `DEFAULT`, in `schema.sql`. Compose it with `forge db migrate compose add_posts_slug`, and apply
   it with `forge db migrate --target remote`.
2. Write the fill as a seed whose first line names every place it runs on, and apply it with `forge db seed apply --target remote`:

   ```sql
   -- forge:places local,standby,preview,remote
   UPDATE posts SET slug = lower(replace(title, ' ', '-')) WHERE slug IS NULL;
   ```

3. Once every row holds a value, make the column `NOT NULL` in `schema.sql`. Compose it, rehearse the rebuild on a local database, then apply:

   ```bash
   forge db migrate compose tighten_posts_slug
   forge db migrate --rehearse --target local
   forge db migrate --target remote
   ```

## Undoing an apply

**Deployed.** Every deployed apply captures a Time Travel bookmark first and prints an `undo: forge db bookmark restore …` line that returns to it.
`bookmark restore` prints its own undo, and `forge db bookmark info` captures a point on demand.

**Local.** Back up, reset, and restore a dump into the emptied standby:

```bash
forge db backup && forge db reset --expect my-app-db
forge db standby reset --empty --yes && forge db restore --from <key> --target standby --into standby:DB
```

`forge db standby reset` without `--empty` rebuilds the standby from every migration, then every seed; `--no-seed` stops after the migrations.

## Backing up and restoring

```bash
forge db backup                                   # export the local database into R2, print the dump and its sidecar
forge db backup list --target remote              # every dump in R2, newest first, complete or not
forge db restore --from <key> --target remote     # import a dump into a new database, and print every mismatch
forge db promote --target remote --restored <id>  # point the binding at that database once its report is clean
forge db backup pull <key> --out backups/         # copy one dump and its sidecar to disk, checked by sha256
forge db backup push backups/<file>.sql           # upload it and its sidecar back under the dump's own key
```

A deployed database is reached over the Cloudflare API ([Setting up credentials][cf-credentials]). A Worker lists and reads the same dumps through
[`@y-core/forge/storage/backup`][backup-readme]. If a backup or restore fails, run it again: neither resumes. A `push` or `pull` run again
completes a copy that lacks only its sidecar.

### Choosing where the dumps go

**Give the dumps a bucket of their own**, since a dump holds the whole database, sessions and password hashes included. Bind it as `BACKUPS` in
`r2_buckets`, under each `env.<name>` too. `--bucket` names another binding and `--prefix` another prefix, `d1-backups` by default. Pass the same
pair to every verb, or it sees other dumps.

### Taking a backup

`forge db backup --target remote --keep 30` keeps the 30 newest complete dumps and deletes the rest without asking; without `--keep`, age dumps out
with `forge cf sync lifecycle`. A run that warns of an oversized row deletes nothing ([`DATABASE_BACKUPS.md`][db-2] §2). To back up on a schedule,
run it from a CI schedule with `CLOUDFLARE_API_TOKEN` exported from that runner's secrets. The token needs `Account → D1 → Edit` and
`Account → Workers R2 Storage → Edit`.

### Restoring a dump or resetting the local database

`forge db restore --from <key>` never touches the live database. `--into fresh`, the default, creates a new database; `--into standby:<id>` imports
into an empty existing one, and is the only choice locally. `promote` then rewrites the binding, prints the command that swaps back, and leaves the
deploy to you ([`DATABASE_BACKUPS.md`][db-4] §4).

`forge db reset --expect <database>` needs a recent dump when the database holds rows. `--dump` names the dump to rely on. `--skip-backup-check`
removes the database with no usable dump, so its rows may be gone for good. What `reset` refuses, and how recent the dump is
(`RESET_DUMP_MAX_AGE_MS`), are [`DATABASE_BACKUPS.md`][db-5] §5's.

## Declaring what forge reads

An optional `config/db.config.ts` exports `dbConfig = defineDbConfig({...})`. Every field is optional, and each is a path from the root or a package
specifier:

```ts
import { defineDbConfig, deriveForgeSchemaSpecifier } from "@y-core/forge/tooling/db/host";

export const dbConfig = defineDbConfig({
  // Loaded in this order, so a file with a FOREIGN KEY comes after the file declaring its target.
  schemas: [deriveForgeSchemaSpecifier("auth"), "config/db/schema.sql"],
  seeds: ["config/db/seeds"],
});
```

Import from `/host`, never from the barrel: `openTestD1` loads this file under node ([`docs/NAMESPACES.md`][n-3c] §3c). `migrations` defaults to
`config/db/migrations`, `snapshot` to `config/db/schema.snapshot.json` and `types` to `config/db/tables.ts`. Nothing is read that this file does not
name, a dependency's schema included ([`DATABASE_MANAGEMENT.md`][dm-8] §8).

**Point wrangler at the same directory**: give each `d1_databases` entry `"migrations_dir": "config/db/migrations"`, resolved from the wrangler
config's directory. Every verb refuses an entry that disagrees.

## Wiring it into scripts and CI

Run `forge db migrate && forge cf dev` as your `dev` script, so the local database is current before the server starts.

Put both checks in CI ([`DATABASE_MANAGEMENT.md`][dm-9] §9). To run the first in the gate, take its rows from `createDbSteps()` in
`@y-core/forge/tooling/gate`, or from `createCloudflareWorkerSteps({ db: true })`:

```bash
forge db schema check                             # the files agree with each other
forge db migrate status --check --target remote   # the database agrees with the files
```

`forge cf apply --commit`, the Workers Builds deploy command, runs the migrate as `forge db migrate --target remote --yes`
([`src/tooling/cf/README.md`][cf-pipeline], [`DATABASE_MANAGEMENT.md`][dm-9a] §9a). Set `CLOUDFLARE_API_TOKEN` as a build secret.

**If you run migrations by hand, you cannot use `forge cf apply`**, which always runs the migrate step when the config declares D1. Use this deploy
command instead; it runs none of `apply`'s other steps:

```bash
forge db migrate status --check --target remote && forge cf deploy
```

**If the migrate failed partway, restore to the `undo:` bookmark the build log printed**, then fix the cause and push. After any other failure, fix
the cause and push, or retry the build when nothing in the repository was at fault ([`DATABASE_MANAGEMENT.md`][dm-9c] §9c).

## Driving it from your own CLI

Attach `createDbCommands()` with `addCommand` from [`@y-core/forge/tooling/cli`][cli-readme]. Pass it a `DbIo` as `io` and no command touches a
filesystem, calls Cloudflare or opens a database. To drive one verb without the command layer, run it inside `withDbRun`, which takes a whole
`SharedDbFlags` and releases what the verb opened. `composeSeedFixture` takes `tables` in load order:

```ts
import { composeSeedFixture, runMigrate, withDbRun, type SharedDbFlags } from "@y-core/forge/tooling/db";

const flags: SharedDbFlags = { target: "local", db: undefined, config: "wrangler.jsonc", env: undefined, root: undefined, json: false, yes: true };

const outcome = await withDbRun(flags, undefined, {}, (run) => runMigrate(run, { dryRun: true, bookmark: true, rehearse: false }));

await withDbRun(flags, undefined, {}, (run) =>
  composeSeedFixture(run, {
    path: "config/db/seeds/demo-users.sql",
    tables: ["users"],
    rows: { users: [{ id: "0192f8a1-b2c3-7d4e-8f00-000000000001", email: "demo@example.com" }] },
    places: ["local", "standby"],
  }),
);
```

A caller that resolves a context with `resolveDbContext` owns that release; skip it and the process never exits. Of the destructive entry points
only `runMigrate` asks first: `runStandbyReset` and `restoreTimeTravelBookmark` discard rows without a prompt, and between `prepareReset` and
`executeReset` the confirmation is yours. Both resets take the apply lock, and `executeReset` refuses when the row count moved since `prepareReset`
read it.

## Gotchas

- **If `wrangler d1 migrations apply` ran against the database, `migrate` refuses**, because forge keeps the migration history.
- **A `--target remote` run needs a real `database_id`**, which `forge cf sync --commit` provisions, and `CLOUDFLARE_API_TOKEN` with
  `Account → D1 → Edit` ([Setting up credentials][cf-credentials]).
- **An `env.<name>` block with no `d1_databases` gets none from the top level**, as in wrangler, so `--env` refuses it.
- **Keep `schema.snapshot.json` out of the formatter.** Add `"ignorePatterns": ["**/*.snapshot.json"]` to `.oxfmtrc.json`, or the two rewrite each
  other on alternate runs.

## See also

- [`DATABASE_MANAGEMENT.md`][dm] — every ruling this surface implements
- [`SCHEMA_COMPOSITION.md`][sc] — what `migrate compose` decides
- [`DATABASE_BACKUPS.md`][db] — the dump and its sidecar, the restore ladder, and what reset checks
- [`@y-core/forge/tooling/cf`][cf-readme] — `forge cf sync --commit`, which provisions the `database_id` a remote run needs

[backup-readme]: ../../storage/backup/README.md#listing-backups-from-an-admin-page
[cf-credentials]: ../cf/README.md#setting-up-credentials
[cf-pipeline]: ../cf/README.md#running-the-checks-in-the-deploy-pipeline
[cf-readme]: ../cf/README.md
[cli-readme]: ../cli/README.md
[db]: ../../../docs/DATABASE_BACKUPS.md
[db-2]: ../../../docs/DATABASE_BACKUPS.md#2-what-a-dump-cannot-carry
[db-4]: ../../../docs/DATABASE_BACKUPS.md#4-the-restore-ladder
[db-5]: ../../../docs/DATABASE_BACKUPS.md#5-reset-and-rehearse-rely-on-a-local-dump
[db-client-readme]: ../../storage/db/README.md
[dm]: ../../../docs/DATABASE_MANAGEMENT.md
[dm-2]: ../../../docs/DATABASE_MANAGEMENT.md#2-targets-and-homes
[dm-5]: ../../../docs/DATABASE_MANAGEMENT.md#5-the-migration-lint-rules
[dm-7]: ../../../docs/DATABASE_MANAGEMENT.md#7-the-seed-contract
[dm-7a]: ../../../docs/DATABASE_MANAGEMENT.md#7a-migration-or-seed
[dm-8]: ../../../docs/DATABASE_MANAGEMENT.md#8-every-position-is-declared
[dm-9]: ../../../docs/DATABASE_MANAGEMENT.md#9-the-ci-gate
[dm-9a]: ../../../docs/DATABASE_MANAGEMENT.md#9a-the-workers-builds-deploy-command
[dm-9b]: ../../../docs/DATABASE_MANAGEMENT.md#9b-the-migration-contract
[dm-9c]: ../../../docs/DATABASE_MANAGEMENT.md#9c-recovering-from-a-torn-deploy
[n-3c]: ../../../docs/NAMESPACES.md#3c-a-surface-node-loads-is-published-prebuilt
[sc]: ../../../docs/SCHEMA_COMPOSITION.md
[sc-6]: ../../../docs/SCHEMA_COMPOSITION.md#6-the-stamp-the-snapshot-and-the-two-checks
