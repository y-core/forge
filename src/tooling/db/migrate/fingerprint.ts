import { buildSchemaFingerprintInput } from "../../../storage/db/schema";
import type { SchemaObject } from "../../../storage/db/types";
import { sha256 } from "../digest";

/** SHA-256 over the app's own schema objects. @internal */
export function schemaFingerprint(objects: readonly SchemaObject[]): string {
  return sha256(buildSchemaFingerprintInput(objects));
}
