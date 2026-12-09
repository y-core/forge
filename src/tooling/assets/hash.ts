import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const HASH_LENGTH = 8;
const HASH_DIGITS = /^[0-9a-f]+$/;

/** Returns the first 8 hex characters of the file's SHA-256 digest. @public */
export function hashFile(filePath: string): string {
  const data = readFileSync(filePath);
  return createHash("sha256").update(data).digest("hex").slice(0, HASH_LENGTH);
}

/** Returns the first 8 hex characters of the string's SHA-256 digest. @public */
export function hashString(content: string): string {
  return createHash("sha256").update(content).digest("hex").slice(0, HASH_LENGTH);
}

/** Whether `name` is `${stem}${ext}` or its hashed form `${stem}.<8 hex>${ext}` — never a sibling such as `${stem}.print${ext}`. @internal */
export function isOwnOutput(name: string, stem: string, ext: string): boolean {
  if (name === `${stem}${ext}`) return true;
  if (name.length !== stem.length + 1 + HASH_LENGTH + ext.length || !name.startsWith(`${stem}.`) || !name.endsWith(ext)) return false;
  return HASH_DIGITS.test(name.slice(stem.length + 1, stem.length + 1 + HASH_LENGTH));
}

/** Whether `name` is the hashed form `${stem}.<8 hex>${ext}` of an output, which a generated assets module names in place of `${stem}${ext}`. @internal */
export function isHashedOutput(name: string, stem: string, ext: string): boolean {
  return name !== `${stem}${ext}` && isOwnOutput(name, stem, ext);
}
