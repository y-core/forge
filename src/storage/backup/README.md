---
title: D1 backup reader
description: "List and read, from a Worker, the D1 dumps that `forge db backup` keeps in R2."
audience: consumer
---

# `@y-core/forge/storage/backup`

You show an admin which D1 backups exist, or alert when the newest one is too old, from inside the Worker. `forge db backup` keeps the dumps in an
R2 bucket, each beside a `.json` sidecar; these functions list them and read their sidecars. Taking, restoring and scheduling a backup stay with
the CLI ([`src/tooling/db/README.md`][db-backup]).

```ts
import { listD1Backups } from "@y-core/forge/storage/backup";
```

---

## Getting started

`listD1Backups` answers every dump of one database, newest first, paging through the listing for you:

```ts
import { listD1Backups } from "@y-core/forge/storage/backup";

const dumps = await listD1Backups(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const page = Response.json(dumps);
```

Pass the same `prefix` the backup was given, if it was given one; both default to `DEFAULT_BACKUP_PREFIX` ([`list.ts`](list.ts)).
`databaseId` is the deployed database's id, the one the backup filed its dumps under.

---

## Listing backups from an admin page

Mount the page that calls `listD1Backups` in your admin route group, so the admin guard runs first ([`AUTH_MOUNTING.md`][am-2] §2). Starting a
backup or a restore is not something a Worker can do; both stay with `forge db` ([`DATABASE_BACKUPS.md`][db-6] §6).

**A dump marked `complete: false` never finished.** Its sidecar was never written, so nothing relies on it. Show it, but do not offer it as a
backup.

---

## Alerting on a stale backup

`findLatestD1Backup` answers the newest complete dump, or `null` when there is none, so a health check compares its `takenAt` with the schedule:

```ts
import { findLatestD1Backup } from "@y-core/forge/storage/backup";

const latest = await findLatestD1Backup(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const stale = latest === null || Date.now() - Date.parse(latest.takenAt) > 26 * 60 * 60 * 1000;
```

---

## Reading what a dump holds

`readD1Backup` answers a dump's sidecar, or `null` for a dump that has none:

```ts
import { readD1Backup } from "@y-core/forge/storage/backup";

const sidecar = await readD1Backup(c.env.BACKUPS, key);
if (sidecar !== null) for (const hazard of sidecar.hazards) console.warn(hazard.table, hazard.column, hazard.kind, hazard.count);
```

The sidecar carries the dump's size and checksums, its rows per table, the schema digest, the last migration and the hazards: the values D1's
dumper will not reproduce, by table and column. Why each hazard exists, and what a restore of such a dump changes, is
[`DATABASE_BACKUPS.md`][db-2] §2.

---

## Gotchas

- **A sidecar `forge db backup` did not write is refused, not answered.** `readD1Backup` throws a `D1BackupError` whose `kind` is `"malformed"`
  when the `.json` beside a dump is not one. Catch it where a stray object in the bucket shall not break the page.

---

## See also

- [`docs/DATABASE_BACKUPS.md`][db] — what a dump cannot carry, and what an app may expose over HTTP
- [`src/tooling/db/README.md`][db-backup] — taking, restoring and scheduling backups with `forge db`
- [`src/storage/README.md`][storage-readme] — the D1, KV and R2 clients beside this one

[am-2]: ../../../docs/AUTH_MOUNTING.md#2-the-route-groups-and-their-guards
[db]: ../../../docs/DATABASE_BACKUPS.md
[db-2]: ../../../docs/DATABASE_BACKUPS.md#2-what-a-dump-cannot-carry
[db-6]: ../../../docs/DATABASE_BACKUPS.md#6-what-an-app-may-expose-over-http
[db-backup]: ../../tooling/db/README.md#backing-up-and-restoring
[storage-readme]: ../README.md
