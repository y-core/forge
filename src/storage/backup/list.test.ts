import { describe, expect, it } from "bun:test";

import { createFakeBackupBucket } from "./backup.fixture";
import { deriveDatabasePrefix, DEFAULT_BACKUP_PREFIX, findLatestD1Backup, listD1Backups, readBackupKey, deriveSidecarKey } from "./list";

const DB = "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

const RESTORED = "9f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a";

function seed(bucket: ReturnType<typeof createFakeBackupBucket>, key: string, size = 1, complete = true): void {
  bucket.objects.set(key, { bytes: new Uint8Array(size) });
  if (complete) bucket.objects.set(deriveSidecarKey(key), { bytes: new Uint8Array(1) });
}

const BOOKMARK = "00000085-0000024c-00004c6d-8e61117bf38d7adb";

const keyOn = (day: string, bookmark = BOOKMARK) => `${deriveDatabasePrefix({ databaseId: DB })}${day}T02:00:00.000Z-${bookmark}.sql`;

describe("deriveDatabasePrefix()", () => {
  it("keeps a database's objects under its id, the default prefix standing in for none", () => {
    expect(deriveDatabasePrefix({ databaseId: DB })).toBe(`${DEFAULT_BACKUP_PREFIX}/${DB}/`);
  });

  it("trims a trailing slash from a given prefix", () => {
    expect(deriveDatabasePrefix({ prefix: "ops/backups/", databaseId: DB })).toBe(`ops/backups/${DB}/`);
  });
});

describe("readBackupKey()", () => {
  it("reads back the record a key names", () => {
    const key = keyOn("2026-11-01");
    expect(readBackupKey({ key: key, size: 42, complete: true }, { databaseId: DB })).toEqual({
      key,
      databaseId: DB,
      takenAt: "2026-11-01T02:00:00.000Z",
      bookmark: BOOKMARK,
      size: 42,
      complete: true,
    });
  });

  it("answers null for an object forge db backup did not write, or another database's", () => {
    expect(readBackupKey({ key: `${DEFAULT_BACKUP_PREFIX}/${DB}/notes.txt`, size: 1, complete: false }, { databaseId: DB })).toBeNull();
    expect(
      readBackupKey(
        { key: `${DEFAULT_BACKUP_PREFIX}/other/2026-11-01T02:00:00.000Z-${BOOKMARK}.sql`, size: 1, complete: false },
        { databaseId: DB },
      ),
    ).toBeNull();
    expect(
      readBackupKey(
        { key: `${DEFAULT_BACKUP_PREFIX}/${DB}/2026-11-01T02:00:00.000Z-${BOOKMARK}.json`, size: 1, complete: false },
        { databaseId: DB },
      ),
    ).toBeNull();
  });

  it("answers null for a dump of another database whose id is as long", () => {
    const key = keyOn("2026-11-01").replace(DB, RESTORED);
    expect(readBackupKey({ key, size: 1, complete: true }, { databaseId: DB })).toBeNull();
  });

  it("answers null for a name that carries on past .sql", () => {
    expect(readBackupKey({ key: `${keyOn("2026-11-01")}.bak`, size: 1, complete: true }, { databaseId: DB })).toBeNull();
  });

  it("answers null for a restore report kept beside the dumps", () => {
    expect(
      readBackupKey({ key: `${DEFAULT_BACKUP_PREFIX}/${DB}/restores/${RESTORED}.json`, size: 1, complete: false }, { databaseId: DB }),
    ).toBeNull();
  });

  it("answers null for a bookmark outside D1's grammar", () => {
    expect(
      readBackupKey({ key: `${DEFAULT_BACKUP_PREFIX}/${DB}/2026-11-01T02:00:00.000Z-_B.sql`, size: 1, complete: false }, { databaseId: DB }),
    ).toBeNull();
  });

  it("answers null for a name-safe bookmark that is still not D1's, so it is never listed as a remote dump", () => {
    expect(
      ["B9", "local", "00000085-0000024c"].map((bookmark) =>
        readBackupKey({ key: keyOn("2026-11-01", bookmark), size: 1, complete: true }, { databaseId: DB }),
      ),
    ).toEqual([null, null, null]);
  });

  it("reads back a dump of local D1, whose name carries the local marker in place of a bookmark", () => {
    expect(readBackupKey({ key: keyOn("2026-11-01", "local-1793584800000"), size: 7, complete: true }, { databaseId: DB })).toEqual({
      key: keyOn("2026-11-01", "local-1793584800000"),
      databaseId: DB,
      takenAt: "2026-11-01T02:00:00.000Z",
      bookmark: "local-1793584800000",
      size: 7,
      complete: true,
    });
  });
});

describe("listD1Backups()", () => {
  it("lists newest first across every page, skipping foreign objects", async () => {
    const bucket = createFakeBackupBucket(2);
    const keys = ["2026-10-30", "2026-11-01", "2026-10-31"].map((day) => keyOn(day));
    for (const key of keys) seed(bucket, key);
    seed(bucket, `${DEFAULT_BACKUP_PREFIX}/${DB}/README`);

    const listed = await listD1Backups(bucket, { databaseId: DB });
    expect(listed.map((record) => record.takenAt)).toEqual(["2026-11-01T02:00:00.000Z", "2026-10-31T02:00:00.000Z", "2026-10-30T02:00:00.000Z"]);
  });

  it("asks for every page under the database's prefix", async () => {
    const bucket = createFakeBackupBucket(1);
    for (const day of ["2026-10-30", "2026-10-31"]) seed(bucket, keyOn(day), 1, false);
    const asked: unknown[] = [];
    const list: typeof bucket.list = (options) => {
      asked.push(options);
      return bucket.list(options);
    };
    await listD1Backups({ ...bucket, list }, { databaseId: DB });
    const prefix = deriveDatabasePrefix({ databaseId: DB });
    expect(asked).toEqual([{ prefix }, { prefix, cursor: "1" }]);
  });

  it("marks a dump complete only when its sidecar sits beside it, even across a page boundary", async () => {
    const bucket = createFakeBackupBucket(1);
    seed(bucket, keyOn("2026-11-01"), 1, false);
    seed(bucket, keyOn("2026-10-31"));
    expect((await listD1Backups(bucket, { databaseId: DB })).map((record) => record.complete)).toEqual([false, true]);
  });

  it("skips the restore reports kept beside the dumps", async () => {
    const bucket = createFakeBackupBucket();
    seed(bucket, keyOn("2026-11-01"));
    bucket.objects.set(`${DEFAULT_BACKUP_PREFIX}/${DB}/restores/${RESTORED}.json`, { bytes: new Uint8Array(1) });

    expect((await listD1Backups(bucket, { databaseId: DB })).map((record) => record.key)).toEqual([keyOn("2026-11-01")]);
  });
});

describe("findLatestD1Backup()", () => {
  it("answers the newest complete dump, passing over one still without its sidecar", async () => {
    const bucket = createFakeBackupBucket();
    seed(bucket, keyOn("2026-11-01"), 1, false);
    seed(bucket, keyOn("2026-10-31"));
    expect((await findLatestD1Backup(bucket, { databaseId: DB }))?.key).toBe(keyOn("2026-10-31"));
  });

  it("answers null when no dump is complete", async () => {
    const bucket = createFakeBackupBucket();
    seed(bucket, keyOn("2026-11-01"), 1, false);
    expect(await findLatestD1Backup(bucket, { databaseId: DB })).toBeNull();
  });
});
