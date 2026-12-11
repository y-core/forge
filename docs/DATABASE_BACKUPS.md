---
title: Database Backups
description: "The D1 backup pipeline: D1's own dump in R2 with a sidecar, what a dump cannot carry, the restore ladder, what reset and rehearse rely on, and what an app may expose over HTTP."
audience: consumer
---

# Database backups

> Owns what a D1 backup is and what each verb that reads one decides: the dump and its sidecar, the census taken before the export, the transport
> the CLI picks per place, the restore ladder and the report it keeps, the dump `reset` and `--rehearse` rely on, and what an app may expose over
> HTTP.
>
> Reader: a developer who backs up, restores or resets a D1 database through `forge db`, or who exposes a backup over HTTP.
>
> Defers to: [`src/tooling/db/README.md`][db-readme] for the verbs and their flags; [`src/storage/backup/README.md`][backup-readme] for reading
> dumps from a Worker; [`DATABASE_MANAGEMENT.md`][dm-3] §3 for the undo each place has; [`NAMESPACES.md`][n-5g] §5g for why the pipeline
> is a `tooling` module.

---

## 0. Quick Reference

- §1 A dump and its sidecar: D1's own export in R2, the `.json` written beside it that marks it complete, and a copy kept off R2
- §2 What a dump cannot carry: the hazards the census names, the virtual table that refuses the export, and the exact restore that remains
- §3 Only the transport differs by place: REST for a deployed database, the platform proxy's bindings for a local one
- §3a Scheduled backups run from CI or cron: `forge db backup` on a schedule, never a Worker
- §3b A failed run is run again: no resumable retries, and what a failed run leaves behind
- §4 The restore ladder: Time Travel first, then an import into a new database, then promotion as its own step
- §4a A restore never targets the live database: fresh or empty only, and a fresh name D1 would accept
- §4b What a restore checks: the schema digest, the rows per table and the migration head, kept as a report in R2
- §5 Reset and rehearse rely on a local dump: the age and the row counts a reset holds a dump to
- §6 What an app may expose over HTTP: reading dumps and sidecars yes; starting a backup or restore, promotion and Time Travel no

---

## 1. A dump and its sidecar

**A backup is D1's own SQL export, stored as one R2 object.** `forge db backup` asks D1 for the export and puts the dump into the bucket at
`<prefix>/<database id>/<ISO instant>-<bookmark>.sql`. Forge never parses the dump into rows and never writes one itself. The name leads with the
instant, so a listing sorts by age without reading anything. It carries the Time Travel bookmark the export was taken at.

**The database id is the one the dump was taken from, and a standby's is its own.** A deployed database is keyed by its D1 id, and the local one by
its binding's `database_id`, else its name. The standby's generated config carries the app's binding and id, so its dumps are keyed
`standby:<standby name>`, which no D1 id or name can hold. The sidecar's `databaseId` records the same id, so a dump of one is never taken for the
other's (§5).

**The sidecar is written after the dump, and its presence is what makes the dump complete.** R2 fixes an object's custom metadata when the object
is written, and the checksums are only known once the dump has passed through. So the facts go in `<same name>.json`, beside the dump. A dump with
no sidecar is a run that never finished: `listD1Backups` marks it incomplete, and `findLatestD1Backup`, a restore, `reset` and `--rehearse` each
pass over it or refuse it. What the sidecar holds is `D1BackupSidecar` in `src/storage/backup/types.ts`.

**The size, md5 and sha256 are computed as the dump passes through to R2.** A download that stalls fails the run. A dump whose measured size is
zero, or differs from the length the download announced, is deleted from the bucket before the run fails, so it never sits there looking whole.
md5 is the etag D1's import takes, so a restore never re-reads the dump to compute it.

**The rows per table are counted from the dump, not from the database.** D1's dumper writes each row as one `INSERT` on one line, ahead of
every index, trigger and view, so a line count is exact at the export's bookmark, where a `COUNT(*)` beside the export drifts while the app writes.

**A dump can leave Cloudflare and come back, checked by sha256 both ways.** `forge db backup pull <key>` streams the dump and its sidecar to disk
and keeps neither unless the bytes match the sidecar's size and sha256. `forge db backup push <file>` uploads both under the dump's own key, given
the `--prefix` the dump was taken under, and refuses a key the bucket already holds. It checks the file against its sidecar before a local upload,
and as the bytes stream to a deployed bucket, deleting an upload that differs. The sidecar goes up last, only once the bytes match. A dump over the
REST object endpoint's upload cap (§3) goes back through R2's S3 API.

---

## 2. What a dump cannot carry

**Some values do not survive D1's dumper, and the census names them before the export.** It reads every table, over D1's REST query for a
deployed database and through the binding for a local one, and counts these per column:

- **A text value holding both a real newline and the two characters `\n`, or a carriage return and `\r`.** The dumper writes the newline as
  `\n` and wraps the value in `replace(…,'\n',char(10))`, which turns the literal `\n` into a newline too; a carriage return goes the same way
  through `\r` and `char(13)`.
- **An integer past ±2^53**, which the dumper rounds through a JavaScript number.
- **A whole-number REAL in a column without REAL affinity**, which reads back as INTEGER.

The dump is still stored. The sidecar's `hazards` names each table, column and count, and `forge db backup` prints them as warnings and exits zero.
A table whose scan fails is recorded `unscanned`, never silently clean. The census runs before the export, so a value written in between can escape
it.

**A virtual table refuses the backup before the export starts.** D1's dumper throws on `CREATE VIRTUAL TABLE`, so the census refuses it first,
naming the table.

**Past Time Travel's window, no exact backup remains, and this is accepted.** Within Time Travel's window, the dump's bookmark restores the database
exactly, hazards included (§4). Past it, a dump with hazards restores with those values changed, and its sidecar says which.

---

## 3. Only the transport differs by place

**`forge db backup` and `forge db restore --from` run the whole pipeline in the CLI's own process, and only the transport differs by place.** The
target's place picks it, and nothing else does:

| Place | The export and import | The census and checks | The bucket |
| --- | --- | --- | --- |
| deployed | D1's REST export and import | D1's REST query | Cloudflare's REST object endpoint |
| local | `PRAGMA miniflare_d1_export` through the binding, and the import as one `batch` into a standby binding | the binding | the local R2 binding |

The local bindings are the ones `wrangler`'s `getPlatformProxy` opens over the app's local state, so no dev session has to be running. On
`--target standby` the bucket is still opened through the app's own config, because the standby's generated one binds no R2 bucket; the database
is the standby's. Every other step runs the same code in both places.

<!-- rule:forge-db-backup-tooling-only --> A backup or restore needs a token holding D1 Edit on the account ([`NAMESPACES.md`][n-5g] §5g).
Kept in the CLI, that token lives with the operator or the CI secret store, and never becomes a Worker secret that a compromised Worker could read.
`storage/backup` keeps only what reads a dump: the listing, the sidecar and the types.

**A dump goes into R2 as one put of known length.** Deployed, the download streams straight into the upload under the length its `Content-Length`
announced. A download that announces no length, or more than the REST object endpoint's cap (`R2_REST_PUT_MAX_BYTES` in
`src/tooling/db/backup/rest-bucket.ts`), is refused before any upload. Locally, the proxy's R2 binding refuses a stream of unknown length, so
the dump is read whole first; a local database is dev-sized.

**A local dump is named `local-<epoch ms>` in place of a bookmark**, since local D1 keeps no Time Travel.

### 3a. Scheduled backups run from CI or cron

**A backup on a schedule is `forge db backup --target remote` run by a CI schedule or a cron job,** with `CLOUDFLARE_API_TOKEN` exported from that
runner's secrets and the account resolved as `CLOUDFLARE_TOOLING.md` §1d sets. No Worker starts a backup, and the app's wrangler config declares no
trigger for one. Old dumps age out with `--keep`, or with an R2 lifecycle rule set by `forge cf sync lifecycle`, which R2 applies on its own.

### 3b. A failed run is run again

**Neither verb resumes or retries a run.** A run either finishes or fails, and the failure says to run the verb again. A deployed export or import
that D1 still reports running after `D1_TRANSFER_DEADLINE_MS` (an hour, in `src/tooling/db/backup/rest-transfer.ts`) fails the run, because D1
documents no upper bound and would otherwise be polled for ever. What a failed run leaves is safe to leave:

- **A failed backup** leaves nothing, or a dump with no sidecar. Listing marks that dump incomplete, and nothing that reads dumps relies on it.
  A failed `backup push` leaves the same: it writes the sidecar last, and deletes a dump whose bytes do not match it.
- **A failed restore** leaves a database that is not the live one (§4a), so the next run goes into a new or empty database.

A refusal of the request itself, such as a bad flag or a dump too large to upload, is not a failed run, and says what to change instead. A backup
whose prune past `--keep` fails is not a failed run either. Its dump and sidecar are stored, so it exits 1 and says so. The next backup with the
same `--keep` prunes again, and this backup is not repeated.

**Run one backup of a database at a time.** A `--keep` prune reads an unfinished dump older than the newest `n` complete ones as a failed run's
leftover and deletes it, so a prune that overlaps a slower run deletes the dump that run is still writing.

---

## 4. The restore ladder

1. **Within Time Travel's window, restore the dump's bookmark.** `forge db bookmark restore --bookmark <bookmark>` returns the database to exactly
   the state the dump holds, moves no data and prints its own undo ([`DATABASE_MANAGEMENT.md`][dm-3] §3). It is the default whenever it applies.
2. **Past the window, or to check before going live, import the dump into a new database** with `forge db restore --from`. The report names every
   way the result differs from the sidecar (§4b). A restore reads only from the bucket, so a dump kept off R2 is pushed back first with
   `forge db backup push` (§1).
3. <!-- rule:forge-db-promote-refuses-mismatch --> **Promotion is a separate, deliberate step.** Pointing the app's binding at the restored database
   changes what every request reads, so nothing in a restore does it. `forge db promote --restored <database id>` reads the restore's report from
   R2, and a promotion it refuses leaves the binding untouched. Once you confirm, it rewrites the binding's `database_id` and `database_name` in the
   wrangler config. It prints the swap-back command, keeps the old database as the fallback, and leaves the deploy to you, since forge drives no
   deploy.

### 4a. A restore never targets the live database

<!-- rule:forge-db-restore-target-empty --> D1's import needs an empty target, and D1 cannot copy one database into
another. So `--into fresh` creates a database, and `--into standby:<id>` takes an existing one and refuses it if it already holds a table. A
database of the same name that a lost reply already created is adopted, and it is held to the same emptiness check. Local D1 cannot create a
database, so locally only a standby binding is accepted. `forge db standby reset --empty` leaves the standby database with no table, ready for
`--target standby --into standby:<binding>`.

**A fresh database is named `<database>-restore-<epoch ms>`, and a name D1 would refuse is refused before anything is sent.** D1 caps the length of
a database name (`DATABASE_NAME` in `src/tooling/db/target.ts`), and promotion refuses a name past it. So restore builds the name first and
refuses it while nothing has been created; the standby route has no such limit.

**A fresh database takes the jurisdiction of the database it would replace.** Restore reads the binding's database first and creates the fresh one
in its jurisdiction, or in none, so promoting it never moves the data out of where the app put it. Forge chooses no jurisdiction of its own: the
app chose one when it created the database ([`src/tooling/cf/README.md`][cf-d1] "Setting up a D1 database"). A location hint is not copied,
because D1 does not report one and a hint does not hold the data in place. A binding whose database is gone, or cannot be read, is refused
before anything is created; a standby the app created where it wants is the route then. A standby is never checked, because the app chose it.

**A restore is never retried in place** (§3b). D1 begins importing at `init` when it already holds a file with the dump's md5, so a second start
against the same target could import the dump twice. The target is disposable, so the remedy for a failed restore is a new run into a new or
empty database.

### 4b. What a restore checks

**The dump is held to its sidecar's md5 before anything is imported.** A deployed import names the md5 as the etag D1's import store must answer;
a local import hashes the bytes it read and refuses a dump that hashes otherwise, so neither imports a dump that changed since it was taken.

The restored database is read back and held to the sidecar. Its schema digest is computed over the same objects in the same way
(`schemaDigest` in `src/tooling/db/backup/census.ts`). Each table shall hold the rows the dump holds. The last row of `_forge_migrations` shall be
the migration head the census recorded. Each difference is a line in the report's `mismatches`, and `forge db restore` exits non-zero on any.
`num_queries`, the statement count D1's import answers, is reported and never compared, since what it counts is not documented.

**The report is kept in R2, match or not, at `<prefix>/<database id>/restores/<restored id>.json`.** It is filed beside the dumps of the database
the run targeted, under the id of the database it restored into. Promotion reads it from there, so the refusal of a mismatch does not depend on
the operator's terminal scrollback. A listing of dumps reads only `<instant>-<bookmark>.sql` directly under the database's prefix, so a report is
never listed or pruned as a dump.

---

## 5. Reset and rehearse rely on a local dump

**`forge db reset` refuses a database holding rows unless a dump still describes them, not merely because a dump exists.** It reads the newest
complete dump in the local R2 bucket (`BACKUPS`, or `--bucket`), which on `standby` is the app's own. The dump shall be younger than
`RESET_DUMP_MAX_AGE_MS` in `src/tooling/db/backup/reset.ts`. Its object shall hold the size and md5 its sidecar recorded, so a sidecar whose dump is
gone or truncated proves nothing. Each table's live row count shall equal the rows its sidecar recorded. Otherwise the
reset is refused, naming each table that moved. A count cannot see an update that leaves it unchanged; that is the price of a dump forge does not
read row by row. `--dump <key>` names the dump to rely on. A dump of another database is refused. `--allow-unbacked` skips all of it.

**`forge db migrate --rehearse` loads a dump into a scratch database before it applies anything** ([`DATABASE_MANAGEMENT.md`][dm-6f] §6f). The load
is held to the sidecar as a restore is (§4b), and the dump shall have been taken at the migration the target is at.

---

## 6. What an app may expose over HTTP

**An app may expose reading, and only reading.** `storage/backup` ships `listD1Backups`, `findLatestD1Backup` and `readD1Backup`, and an app may
mount them behind its admin guard ([`AUTH_MOUNTING.md`][am-2] §2). None of them changes anything, so a listing page or a health check that alerts
on a stale dump is safe to serve.

**Starting a backup or a restore is operator-only.** Each runs from `forge db` on an operator's machine or a CI runner, because the token each
needs stays out of the Worker (§3). A scheduled backup is the CI or cron job of §3a.

These stay on an operator's machine too, where the CLI asks first and prints its undo:

- **Promotion**, which points the app's binding at a restored database. Once deployed, it changes what every request reads.
- **A Time Travel restore**, which rewrites the live database in place, even though it can be undone.

[am-2]: ./AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[backup-readme]: ../src/storage/backup/README.md#listing-backups-from-an-admin-page
[cf-d1]: ../src/tooling/cf/README.md#setting-up-a-d1-database
[db-readme]: ../src/tooling/db/README.md#backing-up-and-restoring
[dm-3]: ./DATABASE_MANAGEMENT.md#3-the-undo-per-place
[dm-6f]: ./DATABASE_MANAGEMENT.md#6f-rehearsing-against-real-rows
[n-5g]: ./NAMESPACES.md#5g-tooling--where-a-developer-facing-tool-belongs
