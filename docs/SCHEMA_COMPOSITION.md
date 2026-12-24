---
title: Schema Composition
description: "How a declared schema becomes a migration: the desired-state files, ownership, what compose emits, renames, the stamp and snapshot, and the scratch cache."
audience: consumer
defers:
  - docs/DATABASE_MANAGEMENT.md
  - docs/NAMESPACES.md
  - src/tooling/db/README.md
---

# Schema composition

## 1. How a migration is composed

**Each declared file states its schema once, as DDL, and the app generates every migration from all of them together.** A desired file is what a
reader opens to learn the schema, and a migration is the mechanical step from the migrations before it to what the files declare.

**A real SQLite decides what every statement means, and forge keeps no SQL parser.** `forge db migrate compose` loads the replayed migrations and
the desired files into throwaway local D1 databases and diffs what SQLite reads back. A parser of forge's own would be a second judge of what SQLite
accepts, and it would drift. The one tokenizer forge keeps masks prose, normalizes DDL text for comparison and splits a `CREATE TABLE` body.

## 2. The desired-state file

Every desired-state file is an entry in the host config's `schemas`
([`DATABASE_MANAGEMENT.md` §8](./DATABASE_MANAGEMENT.md#8-every-position-is-declared)). **A library's file is an entry like the app's own, because a
library is a source of DDL like any other.** An app that owns no tables of its own is the ordinary starting point.

**A desired-state file is hand-written, and no verb generates one.** Composition runs one way, declaration to migration, and the declaration a team
wants is the schema stated cleanly, not a transcript of what the old migrations left. `compose --dry-run` proves that the hand-written file matches
([`src/tooling/db/README.md`](../src/tooling/db/README.md#writing-a-migration)).

## 3. Which schema file declares each object

**Ownership decides which desired file declares which object, and nothing else**: the app composes every file either way. A name two files declare
is refused naming both paths. An index or trigger belongs with its table, so an app index on `auth_users` is refused naming the file that
declares `auth_users`. There is no prefix rule and no namespace.

**Nothing in the database is undeclared, so there is no third category.** Every object came from a composed migration, and a migration compose did
not write is refused before it runs ([`DATABASE_MANAGEMENT.md` §9b](./DATABASE_MANAGEMENT.md#9b-the-migration-contract)). An object no desired file
declares is therefore a deletion, and compose drops it; there is no "unowned" set and no rebuild that could take a stranger with it.

**When a file leaves `schemas`, the drop names that file.** No desired file was edited, so without the name a plan would drop tables nobody touched
and say nothing about why. `schema.snapshot.json` remembers which names each file held (§6) for that purpose alone. **The remembered names explain a
drop and never decide one**: the diff and the SQL are the same without them, and only the `--allow-destructive` digest covers the reason.

**A declared name in a reserved space is refused**: `_forge_`, `sqlite_` and `_cf_` belong to forge, SQLite and the platform. The model never
carries them, so without the refusal the declaration would compose to nothing. Forge's own history has no exception
([`DATABASE_MANAGEMENT.md` §4](./DATABASE_MANAGEMENT.md#4-the-companion-tables)), and a `_forge_new_` table an interrupted rebuild left behind is
invisible to compose until it is dropped by hand.

## 4. What compose emits

**A table is altered in place only where SQLite's `ADD COLUMN` and `DROP COLUMN` accept the change and the added columns come last. Otherwise it is
rebuilt, with the reason named in the plan.** Tables compare by normalized column clause, constraint set and table options, not whole text:
`ADD COLUMN` splices a clause into stored text in a way a file never writes.

**A rebuild takes every referencing table with it.** D1 enforces foreign keys and ignores `PRAGMA foreign_keys = OFF`, so the textbook rebuild's
`DROP TABLE` on a parent fires each `ON DELETE CASCADE` into its children. A `NO ACTION` child leaves a violation the transaction cannot commit.
Compose rebuilds the closure of tables that reference the table, transitively, and orders the steps so nothing fires. A closure that reaches from a
library's table into an app table is ordinary, because the app owns every file it emits. No `PRAGMA foreign_key_check` ends the rebuild: D1 refuses
to commit a violation at all, so on D1 the check can only return nothing.

**Every replacement table exists before the first row is copied**, so tables that reference each other in a cycle can be rebuilt. **Views are
created before triggers**, because an `INSTEAD OF` trigger needs its view, and a changed view brings the triggers on it back with it.

**Compose refuses a rebuild of a table whose own body qualifies a column with the table's name**, such as `CHECK (o.a > 0)`. SQLite cannot resolve
that name while the copy is called something else, and forge does not edit an author's expression. The refusal names the clause; written without the
qualifier, it means the same.

**Compose refuses a rebuild whose repointed references are not the table's foreign keys.** It finds each `REFERENCES` by reading the DDL, while
the keys come from SQLite itself, so a spelling the reader misses stops the migration instead of emptying the child.

**The proof runs over one seeded row per table, so a migration that loses a row or changes a kept value is refused as a forge bug.** It catches what
needs some row but no particular value. That covers a stale deferred foreign-key counter after a parent rebuild, a cascade or trigger that
empties a kept table, and a value the copy loses. **When a constraint refuses the seed itself, the proof runs without rows and compose warns**,
because a seed failure is the seed's limit, not the migration's.

**The proof holds no row of a table with a step its seeded row may fail, nor of a child whose required parent holds none.** Compose evaluates no
SQL expression, so only a rehearsal shows a lost row there. `leftOutTables` in `src/tooling/db/schema/proof.ts` owns which tables those are.

**A step that depends on particular values is warned, not refused**, because the seed holds only a row both schemas accept. `DataDependentStep` in
`src/tooling/db/schema/types.ts` lists the steps.

**A warning says that a row may fail the step, not that one can.** Compose reads the DDL, not the rows, so it warns wherever a
recollated column stands in a comparison. A needless warning costs a rehearsal, and a missed one fails the migration.

Nor can the seed show a value the copy converts, as a `STRICT` change from `TEXT` to `INTEGER` turns `'007'` into `7`. The proof against real rows
is `forge db migrate --rehearse` ([`DATABASE_MANAGEMENT.md` §6f](./DATABASE_MANAGEMENT.md#6f-rehearsing-against-real-rows)).

**Identifier case is not a change**: SQLite resolves `Email` and `email` as one name, and so does every comparison compose makes. Renaming for real
is `--rename` (§5).

**A drop or a rename is refused until its plan's digest is given back.** A drop destroys data, and a rename breaks what the deployed Worker still
reads. A flag alone would approve whatever plan the next run computes, so `--allow-destructive <digest>` approves the one plan printed. What the
digest covers, and how each applying verb pairs the written approval lines with what it does, is
[`DATABASE_MANAGEMENT.md` §9b](./DATABASE_MANAGEMENT.md#9b-the-migration-contract)'s.

A `NOT NULL` column with no `DEFAULT` on an existing table is refused whichever route would add it; the sequence that adds one is
[`DATABASE_MANAGEMENT.md` §7a](./DATABASE_MANAGEMENT.md#7a-migration-or-seed)'s.

## 5. Renames are declared, never inferred

**A dropped-and-added pair is exactly that, never a guessed rename.** `--rename` names each rename, and the flag is transient. Once the
migration is written the old name is gone from the baseline, so a repeat of the flag is refused. The rename runs on the replay first, so a real
SQLite rewrites every index, trigger, view and `REFERENCES` that names the old name before the diff is taken. A rename needs the digest as a drop
does (§4).

## 6. The stamp, the snapshot and the two checks

**A composed migration's stamp is provenance a reviewer reads in the file.** It names the declarations and history it was composed from, and
carries a `body` hash that `generated-edited` ([`DATABASE_MANAGEMENT.md` §5](./DATABASE_MANAGEMENT.md#5-the-migration-lint-rules)) holds the
file to. Nothing reads it back out of the database.

**`schema.snapshot.json` holds only what cannot be recomputed**: a digest per declared schema, the names each declared, and a digest of the
migrations. It carries no model of the schema, because both models a check compares are rebuilt from the files on disk, and the readable artifact is
the composed migration. Every compose rewrites it, so the record is always the last compose's. It is generated, so it stays out of the formatter's
path ([`src/tooling/db/README.md`](../src/tooling/db/README.md#gotchas)).

**`forge db schema check` reads files only.** It is the `db:schema:digests` gate row, and it fails whenever a declared schema, the set of
declarations or the migrations moved since the snapshot. **One rule covers a file of the app's own and an upgraded library**, so a library bump
stops the build until the migration it implies is composed and reviewed. `--replay` adds the comparison of the replayed migrations against the
loaded declarations, and is the `db:schema` row; in a checkout that composes nothing it proves the declarations execute at all.

**`forge db migrate status --check` is the other half**: it measures the database against the migrations
([`DATABASE_MANAGEMENT.md` §6c](./DATABASE_MANAGEMENT.md#6c-status---check-exit-conditions)). A declared file edited and never composed is a fact
about files, so it is `schema check`'s alone.

**After a merge, an unapplied migration is recomposed and an applied one is restamped.** Two branches that each compose the next number leave the
later file's baseline naming a history that is not the one on disk, and `forge db migrate` refuses it
([`DATABASE_MANAGEMENT.md` §6d](./DATABASE_MANAGEMENT.md#6d-check-then-apply)). A recompose reads the merged history and proves the result on a
replay, which is the only proof there is. A restamp rewrites the stamp line alone, and a migration's identity is its bytes with the stamp's JSON
blanked, so no checksum moves. **Restamp proves nothing against the new baseline**, so it is the repair only for a file already applied, where the
alternative is a history that can never be applied again. The steps are
[`src/tooling/db/README.md`](../src/tooling/db/README.md#writing-a-migration)'s.

## 7. The scratch cache

**Compose runs in `.forge/scratch/compose/` from a copy of the config forced to `local`**, so `--target remote` can never aim it at Cloudflare. It
caches the model, never the database, keyed on the model version, the wrangler version and a digest of each side's inputs.

**Compose never reads a deployed database.** Its baseline is always the replay of the checked-in migrations, so pending migrations elsewhere are not
a refusal. A view or trigger that exists only in a deployed database is invisible to it. Every verb that applies a file first applies it to a
copy of the target's own schema, which is what catches that case
([`DATABASE_MANAGEMENT.md` §9b](./DATABASE_MANAGEMENT.md#9b-the-migration-contract)).
