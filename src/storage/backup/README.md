---
title: D1 backup reader
description: "List and read, from a Worker, the D1 dumps that `forge db backup` keeps in R2."
audience: consumer
---

# `@y-core/forge/storage/backup`

Use this subpath to list and read, from a Worker, the D1 dumps that `forge db backup` keeps in R2. Taking and restoring a backup stay with the CLI
([`src/tooling/db/README.md`](../../tooling/db/README.md#backing-up-and-restoring)).

```ts
import { listD1Backups } from "@y-core/forge/storage/backup";
```

## Getting started

`listD1Backups` answers every dump of one database, newest first:

```ts
import { listD1Backups } from "@y-core/forge/storage/backup";

const dumps = await listD1Backups(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const page = Response.json(dumps);
```

`databaseId` is the deployed database's id. If the backup was given a `prefix`, pass the same one.

## Listing backups from an admin page

Mount the page that calls `listD1Backups` in your admin route group, so the admin guard runs first
([`AUTH_MOUNTING.md`](../../../docs/AUTH_MOUNTING.md#2-the-route-groups-and-their-guards) §2). Show a dump marked `complete: false`, but do not
offer it as a backup: it never finished.

## Alerting on a stale backup

`findLatestD1Backup` answers the newest complete dump, or `null`:

```ts
import { findLatestD1Backup } from "@y-core/forge/storage/backup";

const latest = await findLatestD1Backup(c.env.BACKUPS, { databaseId: c.env.D1_DATABASE_ID });
const stale = latest === null || Date.now() - Date.parse(latest.takenAt) > 26 * 60 * 60 * 1000;
```

## Reading what a dump holds

`readD1Backup` answers a dump's sidecar, or `null` for a dump that has none. The sidecar lists the hazards: values D1's dumper will not reproduce
and rows too long for D1 to restore, by table and column ([`DATABASE_BACKUPS.md`](../../../docs/DATABASE_BACKUPS.md#2-what-a-dump-cannot-carry) §2).

```ts
import { readD1Backup } from "@y-core/forge/storage/backup";

const sidecar = await readD1Backup(c.env.BACKUPS, key);
if (sidecar !== null) for (const hazard of sidecar.hazards) console.warn(hazard.table, hazard.column, hazard.kind, hazard.count);
```

## Gotchas

- `readD1Backup` throws a `D1BackupError` with `kind: "malformed"` on a `.json` that `forge db backup` did not write. Catch it where a stray object
  in the bucket must not break the page.

## See also

- [`docs/DATABASE_BACKUPS.md`](../../../docs/DATABASE_BACKUPS.md) — what a dump cannot carry, and what an app may expose over HTTP
