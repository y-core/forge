import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { envFileKeys } from "../cf/secrets/env-file";

const BUILD_CONDITIONS = "WRANGLER_BUILD_CONDITIONS";
const BUILD_CONDITIONS_LINE = /^\s*(?:export\s+)?WRANGLER_BUILD_CONDITIONS\s*=(.*)$/gm;
const SECRET_FILE_PREFIXES = [".env", ".dev.vars", ".secrets.local.json"];

function isSecretFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return SECRET_FILE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function describeSecretFile(path: string, name: string): unknown {
  try {
    if (!statSync(path).isFile()) return "not a file";
  } catch {
    return "unreadable";
  }
  if (!name.toLowerCase().startsWith(".env")) return "present";
  const text = readFileSync(path, "utf-8");
  const conditions = [...text.matchAll(BUILD_CONDITIONS_LINE)].map((match) => (match[1] ?? "").trim());
  return { keys: [...new Set(envFileKeys(text))].sort(), conditions };
}

/** A digest of the gitignored secret files in `dir` and `WRANGLER_BUILD_CONDITIONS`, read for names and keys and never a value. @internal */
export function digestSecretFiles(dir: string, env: Readonly<Record<string, string | undefined>> = {}): string {
  let names: string[];
  try {
    names = readdirSync(dir).filter(isSecretFileName).sort();
  } catch {
    names = [];
  }
  const files = names.map((name) => [name, describeSecretFile(join(dir, name), name)]);
  const shell = env[BUILD_CONDITIONS] ?? null;
  return createHash("sha256").update(JSON.stringify({ files, shell })).digest("hex");
}
