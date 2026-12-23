import { describe, expect, it } from "bun:test";

import { createFakeBackupBucket } from "./backup.fixture";
import { D1BackupError } from "./errors";
import { deriveSidecarKey } from "./list";
import { parseSidecar, readD1Backup, readSidecarValue } from "./sidecar";
import type { D1BackupSidecar } from "./types";

const KEY = "d1-backups/db/2026-11-01T02:00:00.000Z-B.sql";

const SIDECAR: D1BackupSidecar = {
  key: KEY,
  databaseId: "db",
  bookmark: "B",
  takenAt: "2026-11-01T02:00:00.000Z",
  size: 10,
  md5: "0".repeat(32),
  sha256: "1".repeat(64),
  schemaDigest: "2".repeat(64),
  migrationHead: "0001_init.sql",
  rows: { t: 3 },
  hazards: [{ table: "t", column: "a", kind: "escape", count: 1 }],
};

describe("readD1Backup()", () => {
  it("reads back the sidecar kept beside the dump", async () => {
    const bucket = createFakeBackupBucket();
    await bucket.put(deriveSidecarKey(KEY), JSON.stringify(SIDECAR));
    expect(await readD1Backup(bucket, KEY)).toEqual(SIDECAR);
  });

  it("answers null for a dump with no sidecar", async () => {
    expect(await readD1Backup(createFakeBackupBucket(), KEY)).toBeNull();
  });

  it("refuses a sidecar that is not JSON, is the wrong shape, or names another dump", async () => {
    for (const text of ["{", JSON.stringify({ ...SIDECAR, md5: "nope" }), JSON.stringify({ ...SIDECAR, key: "other.sql" })]) {
      const bucket = createFakeBackupBucket();
      await bucket.put(deriveSidecarKey(KEY), text);
      const error = (await readD1Backup(bucket, KEY).catch((thrown: unknown) => thrown)) as D1BackupError;
      expect([error instanceof D1BackupError, error.kind]).toEqual([true, "malformed"]);
    }
  });
});

describe("parseSidecar()", () => {
  it("reads the sidecar text a dump keeps, and refuses one naming another dump", () => {
    expect(parseSidecar(JSON.stringify(SIDECAR), KEY)).toEqual(SIDECAR);
    expect(() => parseSidecar(JSON.stringify(SIDECAR), "other.sql")).toThrow("the sidecar of other.sql is not one forge db backup wrote");
  });
});

describe("readSidecarValue()", () => {
  const hazard = (count: number) => [{ table: "t", column: "a", kind: "escape", count }];

  it("accepts a count of zero", () => {
    expect(readSidecarValue({ ...SIDECAR, size: 0, rows: { t: 0 } })).toEqual({ ...SIDECAR, size: 0, rows: { t: 0 } });
  });

  it.each<[string, Record<string, unknown>]>([
    ["an md5 a character too long", { md5: "0".repeat(33) }],
    ["a sha256 a character too long", { sha256: "1".repeat(65) }],
    ["a schemaDigest a character too long", { schemaDigest: "2".repeat(65) }],
    ["a negative size", { size: -1 }],
    ["a fractional size", { size: 1.5 }],
    ["a negative row count", { rows: { t: -1 } }],
    ["a fractional row count", { rows: { t: 1.5 } }],
    ["a negative hazard count", { hazards: hazard(-1) }],
    ["a fractional hazard count", { hazards: hazard(1.5) }],
  ])("refuses %s", (_label, field) => {
    expect(readSidecarValue({ ...SIDECAR, ...field })).toBeNull();
  });
});
