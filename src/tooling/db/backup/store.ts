import { deriveDatabasePrefix, listD1Backups, deriveSidecarKey } from "../../../storage/backup/list";
import type { D1BackupListOptions, D1BackupSidecar } from "../../../storage/backup/types";
import type { WritableBackupBucket } from "./types";

/** The object key a dump of `databaseId` taken at `at`, at `bookmark`, is kept under. @internal */
export function backupKey({ prefix, databaseId, at, bookmark }: D1BackupListOptions & { readonly at: Date; readonly bookmark: string }): string {
  return `${deriveDatabasePrefix({ prefix, databaseId })}${at.toISOString()}-${bookmark}.sql`;
}

/** Writes a dump's sidecar beside it, which marks the dump complete. @internal */
export async function writeSidecar(bucket: WritableBackupBucket, sidecar: D1BackupSidecar): Promise<void> {
  await bucket.put(deriveSidecarKey(sidecar.key), JSON.stringify(sidecar), { httpMetadata: { contentType: "application/json" } });
}

/** Deletes every dump, with its sidecar, older than the newest `keep` complete ones, except `written`, the one this run stored; answers how many went. @internal */
export async function pruneD1Backups(bucket: WritableBackupBucket, options: D1BackupListOptions, keep: number, written?: string): Promise<number> {
  const records = await listD1Backups(bucket, options);
  const oldestKept = records.filter((record) => record.complete)[keep - 1];
  if (oldestKept === undefined) return 0;
  const stale = records.filter((record) => record.key < oldestKept.key && record.key !== written);
  const keys = stale.flatMap((record) => (record.complete ? [record.key, deriveSidecarKey(record.key)] : [record.key]));
  for (let start = 0; start < keys.length; start += 1000) await bucket.delete(keys.slice(start, start + 1000));
  return stale.length;
}
