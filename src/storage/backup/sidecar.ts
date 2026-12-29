import { v } from "../../validation/mod";
import { D1BackupError } from "./errors";
import { deriveSidecarKey } from "./list";
import type { BackupBucket, D1BackupSidecar } from "./types";

const countSchema = v.pipe(v.number(), v.integer(), v.minValue(0));

const createHexSchema = (length: number) => v.pipe(v.string(), v.regex(new RegExp(`^[0-9a-f]{${length}}$`)));

const sidecarSchema = v.object({
  key: v.string(),
  databaseId: v.string(),
  bookmark: v.string(),
  takenAt: v.string(),
  size: countSchema,
  md5: createHexSchema(32),
  sha256: createHexSchema(64),
  schemaDigest: createHexSchema(64),
  migrationHead: v.nullable(v.string()),
  rows: v.record(v.string(), countSchema),
  hazards: v.array(
    v.object({
      table: v.string(),
      column: v.nullable(v.string()),
      kind: v.picklist(["escape", "integer", "real", "oversized", "unscanned"]),
      count: countSchema,
    }),
  ),
});

/** `value` as a sidecar, or `null` when it is not one `forge db backup` wrote. @internal */
export function readSidecarValue(value: unknown): D1BackupSidecar | null {
  const checked = v.safeParse(sidecarSchema, value);
  return checked.success ? checked.output : null;
}

/** The sidecar `text` holds for the dump at `key`, refused unless it is one `forge db backup` wrote for that dump. @internal */
export function parseSidecar(text: string, key: string): D1BackupSidecar {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  const sidecar = readSidecarValue(parsed);
  if (sidecar === null || sidecar.key !== key) throw new D1BackupError("malformed", `the sidecar of ${key} is not one forge db backup wrote`);
  return sidecar;
}

/** The sidecar of the dump at `key`, or `null` when the dump has none and so is incomplete. @public */
export async function readD1Backup(bucket: BackupBucket, key: string): Promise<D1BackupSidecar | null> {
  const object = await bucket.get(deriveSidecarKey(key));
  return object === null ? null : parseSidecar(await object.text(), key);
}
