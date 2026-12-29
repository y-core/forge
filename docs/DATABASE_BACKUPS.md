---
title: Database Backups
description: "The D1 backup pipeline: D1's own dump in R2 with a sidecar, what a dump cannot carry, the restore ladder, what reset and rehearse rely on, and what an app may expose over HTTP."
audience: consumer
defers:
  - docs/DATABASE_MANAGEMENT.md
  - docs/NAMESPACES.md
  - src/tooling/db/README.md
  - src/storage/backup/README.md
---

# Database backups

## 1. A dump and its sidecar

**A backup is D1's own SQL export, stored as one R2 object, and forge never parses it into rows or writes one itself.** The object name leads with
the instant and carries the Time Travel bookmark, so a listing sorts by age without reading anything. **The dumps are keyed by the id of the
database they came from**, and a standby's by `standby:<name>`. No D1 id or name can hold that key, so a dump of one is never taken for the other's
(§5).

**The sidecar is written after the dump, and its presence is what makes the dump complete.** R2 fixes an object's custom metadata when the object is
written, but the checksums are known only once the dump has passed through. So the facts go in a `.json` beside it. Everything that reads dumps
passes over or refuses one with no sidecar. Its fields are `D1BackupSidecar` in `src/storage/backup/types.ts`.

**The rows per table are counted from the dump, not the database.** D1's dumper writes each row as one `INSERT` on one line, so a line count is
exact at the export's bookmark. A `COUNT(*)` beside the export drifts while the app writes. The md5 is computed in the same pass, because it is the
etag D1's import takes, so a restore never re-reads the dump.

**A dump can leave Cloudflare and come back, and nothing is kept that does not match its sidecar's sha256.** `backup push` never replaces a key the
bucket holds and writes the sidecar last, so a failed push leaves what a failed backup leaves (§3b). **A push or pull that stored the dump and
failed on the sidecar completes when it is run again**: the bytes already there are held to the sidecar, and only the sidecar is written.

## 2. What a dump cannot carry

**Some values do not survive D1's dumper, and the census names them before the export.** They are a text holding both a real newline and the
characters `\n` (or a carriage return and `\r`), an integer past ±2^53, and a whole-number REAL outside REAL affinity. The dump is still stored,
with each hazard in its sidecar and printed as a warning. The census runs before the export, so a value written in between can escape it.

**A row whose `INSERT` is over D1's statement limit (`D1_LIMITS.statementBytes`) should make a restore of the whole dump fail.** Such a row can be
written through bound parameters, which the limit does not count, but the dump spells its values out. Rows are measured as the dump streams, and
each table's count is recorded as an `oversized` hazard. **A run that finds one prunes nothing**, because an older dump may be the only one that
restores. Shorten or split the rows, or move large values to R2, and the next backup with `--keep` prunes again.

**A virtual table refuses the backup before the export starts**, because D1's dumper throws on `CREATE VIRTUAL TABLE`.

**Past Time Travel's window, no exact backup remains, and this is accepted.** Within the window the dump's bookmark restores the database exactly,
hazards included (§4); past it, a dump with hazards restores with those values changed, or not at all where a row is oversized. Its sidecar
says which.

## 3. Only the transport differs by place

**`forge db backup` and `forge db restore --from` run the whole pipeline in the CLI's own process, and only the transport differs by place.** A
deployed target goes through D1's and R2's REST APIs. A local one goes through the bindings `wrangler`'s `getPlatformProxy` opens over the app's
local state, so no dev session has to run. Every other step is the same code in both places, so a local run exercises what a deployed one does.

<!-- rule:forge-db-backup-tooling-only --> A backup or restore needs a token that can edit D1 and R2 on the account
([`src/tooling/db/README.md`](../src/tooling/db/README.md#taking-a-backup)). Kept in the CLI, that token lives with the operator or the CI secret
store and never becomes a Worker secret a compromised Worker could read
([`NAMESPACES.md` §5g](./NAMESPACES.md#5g-tooling--where-a-developer-facing-tool-belongs)). `storage/backup` keeps only what reads a dump.

**A dump goes into R2 as one put of known length.** A deployed download streams straight into the upload under its announced length. One with no
length or over the REST endpoint's cap (`R2_REST_PUT_MAX_BYTES` in `src/tooling/db/backup/rest-bucket.ts`) is refused before any upload. The local
R2 binding refuses a stream of unknown length, so a local dump is read whole; a local database is dev-sized. Local D1 keeps no Time Travel, so a
local dump carries a `local-<epoch ms>` marker in place of a bookmark.

**A scheduled backup is `forge db backup --target remote` run by a CI schedule or a cron job**, with the account resolved as
[`CLOUDFLARE_TOOLING.md` §1d](./CLOUDFLARE_TOOLING.md#1d-secrets-are-never-read-back-or-echoed) sets. No Worker starts a backup, and the app's
wrangler config declares no trigger for one. Old dumps age out with `--keep` or with an R2 lifecycle rule (`forge cf sync lifecycle`).

### 3b. A failed run is run again

**Neither verb resumes or retries a run**: a run finishes or fails, and the failure says to run the verb again. What a failed run leaves is safe to
leave. A failed backup leaves nothing or a dump with no sidecar, which nothing relies on. A failed restore has touched only a database other than
the live one (§4a).

**A refusal of the request, or a failed prune past `--keep`, is not a failed run.** The refusal says what to change. After a failed prune the dump
and sidecar are stored, so the backup is not repeated, and the next backup with the same `--keep` prunes again.

**Run one backup of a database at a time.** A prune reads an unfinished dump older than the newest `n` complete ones as a failed run's leftover and
deletes it. A prune that overlaps a slower run therefore deletes the dump that run is still writing.

## 4. The restore ladder

1. **Within Time Travel's window, restore the dump's bookmark** with `forge db bookmark restore`. It returns the database to exactly the dump's
   state, moves no data and prints its own undo ([`DATABASE_MANAGEMENT.md` §3](./DATABASE_MANAGEMENT.md#3-the-undo-per-place)), so it is the default
   whenever it applies.
2. **Past the window, or to check before going live, import the dump into a new database** with `forge db restore --from`. A restore reads only from
   the bucket, so a dump kept off R2 is pushed back first (§1).
3. <!-- rule:forge-db-promote-refuses-mismatch --> **Promotion is a separate, deliberate step.** Pointing the binding at the restored database
   changes what every request reads, so no restore does it. `forge db promote` reads the restore's report from R2, so its judgment does not depend
   on the operator's scrollback. It keeps the old database as the fallback and leaves the deploy to the operator, since forge drives no deploy.

**After a restore of the auth host's database, an app that had pulled past the restore point reconciles**
([`AUTH_CENTRAL.md` §7](./AUTH_CENTRAL.md#7-deletions-are-pulled-from-a-tombstone-feed)). An account created after that point is gone from the
host, so a `reconcileGap` that removes unknown users removes its rows too. To keep them, pause the app's deletion cron before the restore, and
export or reassign those rows before resuming it. The first pull after the pause removes what is left.

### 4a. A restore never targets the live database

<!-- rule:forge-db-restore-target-empty --> D1's import needs an empty target, and D1 cannot copy one database into another. A target that is not
the live database is also disposable, which is what makes a failed restore safe to run again. Local D1 cannot create a database, so locally the
target is a standby binding, which `forge db standby reset --empty` prepares.

**A fresh name D1 would refuse is refused before anything is created.** D1 caps a database name's length (`DATABASE_NAME` in
`src/tooling/db/target.ts`), and promotion would refuse it later, so restore checks the name while nothing exists yet.

**A fresh database takes the jurisdiction of the database it would replace**, so promoting it never moves the data out of where the app put it.
The location stays the app's choice ([`CLOUDFLARE_TOOLING.md` §1c](./CLOUDFLARE_TOOLING.md#1c-the-id-is-the-bindings-identity)), so a standby is
never checked. No location hint is copied, because D1 does not report one and a hint does not hold the data in place.

**A restore is never retried in place.** D1 begins importing at `init` when it already holds a file with the dump's md5, so a second start against
the same target could import the dump twice.

### 4b. What a restore checks

**The restored database is read back and held to the sidecar**: the schema digest (`schemaDigest` in `src/tooling/db/backup/census.ts`), the rows
per table and the migration head. `num_queries`, the count D1's import answers, is reported and never compared, because what it counts is not
documented.

**The report is kept in R2 whether or not it matches**, filed beside the dumps of the database the run targeted, under the restored database's id.
Promotion reads it there, and `forge db promote --restored` refuses a restore whose report could not be stored; that restore still prints the
database's id and name before it fails. A listing reads only dump names directly under the database's prefix, so a report is never listed or pruned
as a dump.

## 5. Reset and rehearse rely on a local dump

<!-- rule:forge-db-reset-current-dump --> A dump that merely exists may predate the rows a reset would destroy, or hold a
row D1 refuses to restore (§2).

**A count cannot see an update that leaves it unchanged**; that is the price of a dump forge does not read row by row.

**A reset refuses while the state directory holds a second database file.** It removes the whole directory but counts one database.
The refusal names the target's own file, but forge cannot tell whether the other, often left by an earlier `database_id`, is still needed. The
developer moves or deletes it.

**`forge db migrate --rehearse` loads a dump into a scratch database before it applies anything**
([`DATABASE_MANAGEMENT.md` §6f](./DATABASE_MANAGEMENT.md#6f-rehearsing-against-real-rows)). The load is held to the sidecar as a restore is (§4b).

<!-- rule:forge-db-rehearse-dump-at-target --> A dump from another migration would rehearse the pending migrations against a schema they were not
written for.

## 6. What an app may expose over HTTP

**An app may expose reading, and only reading.** `storage/backup`'s readers change nothing, so a listing page behind the admin guard
([`AUTH_MOUNTING.md` §2](./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards)), or a health check that alerts on a stale dump, is safe to serve.

**Starting a backup or a restore is operator-only**, because the token each needs stays out of the Worker (§3). Promotion and a Time Travel restore
stay on an operator's machine too, where the CLI asks first and prints its undo. Once deployed, the first changes what every request reads, and the
second rewrites the live database in place.
