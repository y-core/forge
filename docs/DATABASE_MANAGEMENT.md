---
title: Database Management
description: "D1 migrations composed from declared schema files and applied forward-only: the targets and their undo, the companion tables, the lint rules, seeds, the host config, the CI gate."
audience: consumer
defers:
  - docs/SCHEMA_COMPOSITION.md
  - docs/DATABASE_BACKUPS.md
  - docs/STORAGE_BINDINGS.md
  - docs/NAMESPACES.md
  - docs/BUILD_TOOLING.md
  - src/tooling/db/README.md
---

# Database management

## 1. Migrations only move forward

**A migration has no Down, and forge ships nothing that would run one.** Reversing a migration is a new migration, numbered above it. A Down is a
claim nothing verifies, first exercised on the day the database is already in trouble. D1's own undo acts on the whole database instead (§3).

<!-- rule:forge-db-migration-composed --> Each declared file states its schema in one `schema.sql`
([`SCHEMA_COMPOSITION.md`](./SCHEMA_COMPOSITION.md#2-the-desired-state-file) §2), so the migration is derived and never authored. The rows a change
needs come from a seed or the app (§7a).

## 2. Targets and homes

Every verb takes `--target place[:database]`, defaulting to `local`. `:database`, or `--db`, names the `d1_databases` entry.

| Place | Which database | Where its state is |
| --- | --- | --- |
| `local` | The app's own development database | `.wrangler/state` beside the wrangler config |
| `standby` | A second local database (§2a) | `.forge/standby/<database>/` |
| `remote` | The deployed database | Cloudflare |
| `preview` | The deployed preview database | Cloudflare |

**A target's home is the directory of the wrangler config that reaches it**: the app's config directory for every place but `standby`, whose home is
the generated `.forge/standby/<database>/`. A home holds the apply lock (§6a) and, off Cloudflare, the database's state. `resolveHome` in
`src/tooling/db/home.ts` owns the mapping.

### 2a. Standby — a second local database

`standby` exists to rehearse a migration, a restore or a seed at full size against a database that is not the developer's working one. Forge
generates its wrangler config under `.forge/` with its own `--persist-to`, so no standby run can reach the live local state.

**The wipe is on the way in, and nothing wipes on the way out**, because a killed run skips its exit path. Determinism never depends on the previous
run having cleaned up.

## 3. The undo, per place

**The undo is a property of the place, not of the migration.**

- **`remote` and `preview`:** D1 Time Travel. Every deployed apply captures a bookmark before its first statement and prints the
  `forge db bookmark restore` command that returns to it.
- **`local` and `standby`:** a dump and a reset, as separate verbs, because Time Travel does not exist off Cloudflare. What `reset` checks first is
  [`DATABASE_BACKUPS.md`](./DATABASE_BACKUPS.md#5-reset-and-rehearse-rely-on-a-local-dump) §5.

**The undo halves do not cross**: `bookmark` is refused off Cloudflare and `reset` on it. A deployed dump goes to R2 to outlive Time Travel's
window, and is restored into a new database, never the live one ([`DATABASE_BACKUPS.md`](./DATABASE_BACKUPS.md#4-the-restore-ladder) §4).

## 4. The companion tables

Forge keeps two `STRICT` tables of its own beside the app's, created on first use. `src/tooling/db/migrate/companions.ts` holds their DDL.

| Table | Holds | Catches |
| --- | --- | --- |
| `_forge_migrations` | One row per applied migration: name, checksum, time, certified fingerprint | A migration edited after it was applied, and a schema that changed without one |
| `_forge_seed_history` | One row per applied seed, keyed by its directory and name, hashed over its raw text | A seed that already ran, and one edited since |

**The names begin `_forge_`, matching the platform's own `_cf_*`.** The prefix keeps both tables out of the schema fingerprint, out of what compose
reads as the app's schema, and out of the rows a reset counts.

**Forge owns the migration history outright.** No verb runs `wrangler d1 migrations apply`; wrangler is only a local transport. A history written by
wrangler carries no checksum or fingerprint.

**Seed history stays a table of its own.** `seed reset` deletes it on purpose, and a shared table would put that `DELETE` one `WHERE` clause away
from the integrity record.

### 4a. `_forge_migrations` — the migration history

<!-- rule:forge-db-no-autoincrement --> A restore replays keys from the dump, and an engine-allocated key would need `sqlite_sequence` carried with
it. Forge's own table does not get to break the rule it enforces.

**The schema fingerprint rides on the history rows.** It hashes the app's own schema objects, so a fingerprint that moved without a migration is DDL
someone ran by hand. `src/storage/db/schema.ts` owns the hash, and a Worker reads it through `checkSchemaHealth`
([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#1f-checkschemahealth-compares-the-stored-fingerprint) §1f), so the CLI and the runtime cannot judge
one schema two ways. Only an apply certifies a fingerprint.

**A `NULL` fingerprint is a fact, not a missing value**: the migration was applied, and no apply certified the schema on that row. Every read takes
the newest certified fingerprint.

**The migrations digest is computed, never stored**, from the ordered names and checksums, so no stored rollup can drift from what it summarizes.

## 5. The migration lint rules

`src/tooling/db/migrate/lint.ts` owns each rule; its finding message says what the rule matches and why. Lint runs over the pending migrations
before every apply and under `forge db lint`, and over every migration compose emits. The rules and their register ids:

- <!-- rule:forge-db-drop-if-exists --> `drop-no-if-exists`
- <!-- rule:forge-db-update-bounded --> `unbounded-update`
- <!-- rule:forge-db-delete-bounded --> `unbounded-delete`
- <!-- rule:forge-db-no-virtual-table --> `virtual-table`
- <!-- rule:forge-db-migration-no-transaction --> `explicit-transaction`
- <!-- rule:forge-db-no-attach --> `attach-database`
- <!-- rule:forge-db-add-column-null-or-default --> `add-column-not-null-no-default`
- <!-- rule:forge-db-add-column-constant-default --> `add-column-non-constant-default`
- <!-- rule:forge-db-add-column-unconstrained --> `add-column-constrained`
- <!-- rule:forge-db-no-alter-column --> `alter-column-unsupported`
- <!-- rule:forge-db-pragma-supported --> `pragma-unsupported`
- <!-- rule:forge-db-table-column-limit --> `table-too-wide`
- <!-- rule:forge-db-auth-key-cascades --> `auth-key-blocks-delete` — a key the lint misses, such as one held `NOT NULL` by an unusual `CHECK`,
  shows as the purge's `blocked`
- <!-- rule:forge-db-auth-key-central --> `auth-key-without-auth-schema`
- `autoincrement` (§4a) and `generated-edited` (§1)

**`generated-edited` is what the composer rests on.** If DDL could reach the database without a declaration, compose could not read an object's
absence from `schema.sql` as a deletion ([`SCHEMA_COMPOSITION.md`](./SCHEMA_COMPOSITION.md#3-which-schema-file-declares-each-object) §3).

**Every rule is an error, so there is no strict mode.** No rule fires on compose's own correct output. A rebuild over rows that break it is
`--rehearse`'s to catch (§6f), and a drop or a rename is judged by its effect (§9b), never by reading SQL.

## 6. Applying pending migrations in order

**Only the pending files are linted**, so a rule added in a release does not abort every apply over a migration applied a year ago.

### 6a. The apply lock

**One apply runs per home at a time**, held by a lock file under the home (§2). `src/tooling/db/migrate/lock.ts` owns the takeover of a stale lock.
The lock is per checkout, so two machines applying to the same deployed database do not exclude each other.

**A seed takes the same lock, on every place, before its first read of the target.** Without it, rows a seed writes during a rebuild, after the copy
and before the drop, are lost while the seed is recorded as applied.

**`forge db standby reset` holds it from before it removes the state until its last seed ran**, so no run finds the standby half built. **A
rehearsal locks its scratch database** (§6f), which a second rehearsal would clear.

**A local `forge db restore` takes it too**, so no other run changes the database under the import. A deployed restore takes it only when `--into`
names the target's own database, because the lock covers no other.

### 6c. `status --check` exit conditions

A database holds an applied history that no apply ever certified after a restore over the migrations route. A first apply that stopped before its
certifying write leaves one too. Once whatever stopped it is fixed, one `forge db migrate` clears it. A Worker reads the same clause as a report,
never as a refusal ([`STORAGE_BINDINGS.md`](./STORAGE_BINDINGS.md#1f-checkschemahealth-compares-the-stored-fingerprint) §1f).

### 6d. Check, then apply

**`forge db migrate` refuses before it writes anything, and no refusal has an override.** Each refusal names its own repair, and `--dry-run` reaches
the same refusals.

**A migration's body and its history row reach the database together**, staged as one file and loaded as one call, so there is one record of what
ran. Seeds take the same path. A file that ends inside an unclosed block comment is refused before it runs, because the comment would hide that row.

**Against a deployed target this is the one place an apply can tear.** D1's API runs a multi-statement body as a batch and documents no rollback, so
the body can commit without its history row. The recovery is the bookmark the run printed (§3). No verb reconstructs the missing row, because a row
written from the file alone would assert that the body ran, which is the thing in doubt.

**The fingerprint is certified after the batch, in a statement of its own.** A crash between the two leaves a `NULL` fingerprint (§4a).

**A batch that part-applied over a certified schema is not resumed.** Its first files moved the schema and nothing certified it, so the next `forge
db migrate` refuses it as drifted, even once the bad rows are fixed. The refusal names the recovery for the place (§3).

### 6e. Other verbs that check the fingerprint

`migrate` and `seed` both refuse a moved fingerprint, through `schemaDrift`. **`forge db schema check` stays off that list**: it opens no database,
which lets it run in a library repository and a pre-merge job. `backup`, `restore` and `reset` carry their own guards
([`DATABASE_BACKUPS.md`](./DATABASE_BACKUPS.md#4b-what-a-restore-checks) §4b, §5).

### 6f. Rehearsing against real rows

**`forge db migrate --rehearse` applies the pending migrations to a local copy of real data before it touches the target.** Every other check reads
a schema, and compose's proof holds one synthetic row per table ([`SCHEMA_COMPOSITION.md`](./SCHEMA_COMPOSITION.md#4-what-compose-emits) §4). A
`NOT NULL` over `NULL` values or a `UNIQUE` over duplicates passes them all and fails on the target. The dump is one taken at the migration this
target is at, so the pending files run over the schema they will meet.

## 7. The seed contract

A seed is a `.sql` file in a directory the host config's `seeds` declares (§8). These rulings make a seed safe to run more than once:

- **The directory and the name are the identity**, so two directories may ship one name, and a rename is a new seed.
- **The hash is over the raw file text**, so the same seed on a machine with another environment is not a changed seed.
- **A seed with no `-- forge:places` line runs on `local` and `standby` only**, so development data never reaches a deployed database by default.
- **Order is name order**, unenforced, because renaming a seed to reorder it changes its key and re-runs it everywhere.
- **A seed carries `migrate`'s guards**: the pending-migration and fingerprint refusals, the lock, and on a deployed place the confirmation and the
  bookmark.

<!-- rule:forge-db-seed-insert-idempotent --> **Idempotence within one file is the author's**: the history guards a file, and `seed reset` runs
every file again over the rows it wrote.

### 7a. Migration or seed

**A migration carries schema and nothing else.** A change that needs data is three releases, each of which the previous Worker survives:

1. **Add** the new shape so the existing rows satisfy it.
2. **Fill** it from a seed or the app. A fill that targets a deployed database names its places.
3. **Tighten or remove** in a later compose, rehearsed on real rows (§6f).

[`src/tooling/db/README.md`](../src/tooling/db/README.md#adding-a-column-that-existing-rows-need-a-value-for) has the commands.

**A row is environment content when it may differ by place**, such as development users. It is a seed that may re-run, and it never makes the
deployed database correct.

**A seed changes no schema, and that is checked by effect.** Before a seed reaches the target, it runs on the scratch copy of the target's schema
(§9b). A schema that differs afterwards refuses the seed, so no SQL pattern can hide a schema change.

### 7b. A generated fixture seed

**`composeSeedFixture` writes a seed from rows held in memory**, so a fixture is never hand-typed `INSERT` text that would give forge's value
encoding a second home. **Its bytes are stable across runs**, so "regenerate, then expect an empty diff" is a usable gate check.

## 8. Every position is declared

**The host config, `db.config.ts` in the app's `config/` directory, names every file `forge db` reads, and nothing else is read.** An installed
package contributes DDL only because the app named it in a file a reviewer can see. `DbHostConfig` in `src/tooling/db/types.ts` owns the fields
([`SOURCE_OF_TRUTH.md`](./SOURCE_OF_TRUTH.md#2a-package-and-configuration-facts) §2a).

<!-- rule:forge-db-schema-by-specifier --> **There is no namespace.** Nothing is discovered from a `package.json`, so a path names itself in every
refusal, snapshot and history row. A specifier reads the same on every machine, and a `node_modules` path does not.

**A library publishes a desired state and no SQL that runs.** The app composes one migration sequence from every declared schema
([`SCHEMA_COMPOSITION.md`](./SCHEMA_COMPOSITION.md#1-how-a-migration-is-composed) §1). A library change that needs data takes §7a's sequence across
releases, with a `CHANGELOG.md` entry naming the fill.

## 9. The CI gate

**`forge db schema check` and `forge db migrate status --check --target remote` belong in CI, before the deploy step**, and neither covers the
other. The first asks whether the migrations say what the declarations say; the second asks whether the database has them applied. The lines are in
[`src/tooling/db/README.md`](../src/tooling/db/README.md#wiring-it-into-scripts-and-ci).

### 9a. The Workers builds deploy command

**The Workers Builds deploy command is `forge cf apply --commit`.** It stops at the first step that fails, so no build ships code ahead of its
schema, and the previous Worker keeps serving. **The migrate step runs with `--yes`**, because a build has no terminal to confirm at; `--yes`
confirms the migrations and passes no refusal.

**A team that runs its migrations by hand cannot use `forge cf apply`**, which always migrates when the config declares D1. It gates its deploy on
`status --check` (§6c) instead.

### 9b. The migration contract

**A migration is judged by what it does to the target's schema, never by reading its SQL.** The model is Atlas's
[`migrate lint`](https://atlasgo.io/versioned/lint). Forge applies the pending files to a scratch copy of the target's schema and diffs after each
file. It refuses any drop or rename that compose did not approve.

- **The target is the only reference.** A replay of the history proves a property of the file, never that it is safe on this database.
- **Compose writes every migration**, so a hand edit passes only when it is exactly what compose wrote.
- **Lint judges exactly the files the target does not hold yet.** A file the target holds is held by its recorded checksum.

**A finding is destructive when it loses rows, and incompatible when it breaks the previous Worker**, which keeps serving between the migrate and
the deploy. Every finding refuses on every place until its approval line approves it.

**The approval is a line compose writes under `--allow-destructive <digest>`**, inside the body its stamp covers. The digest covers the plan, so a
plan that changed since needs a new digest, and a line edited by hand fails the stamp. The approval is per object, because the analysis diffs whole
files and has no statement to annotate.

**Nothing bypasses the contract**: no hand-written migration, no baseline verb, no exemption list. `--skip-backup-check` on `forge db reset` stays,
because reset writes no schema and only the developer can declare a local database disposable.

### 9c. Recovering from a torn deploy

**A failed apply** stops the command at the migrate, so nothing was deployed (§9a). **A deploy that fails after the migrate succeeded** leaves the
new schema under the previous Worker, which §9b keeps safe, so the next run finishes the deploy unchanged. The recovery steps are in
[`src/tooling/db/README.md`](../src/tooling/db/README.md#wiring-it-into-scripts-and-ci).
