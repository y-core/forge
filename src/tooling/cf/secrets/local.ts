import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";

import { secretValueStates } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { randomSecret } from "./random";
import type { GeneratedSync, LocalSecretsProblem } from "./types";

const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;

/** The fixed local secrets paths beside a wrangler config; nothing relocates them. @internal */
export function localSecretPaths(configPath: string): { dir: string; generated: string; provided: string } {
  const dir = join(dirname(resolve(configPath)), ".forge", "secrets");
  return { dir, generated: join(dir, "generated.json"), provided: join(dir, "provided.json") };
}

function looseProblems(paths: readonly string[]): LocalSecretsProblem[] {
  return paths.flatMap((path): LocalSecretsProblem[] => {
    if (!existsSync(path)) return [];
    const mode = statSync(path).mode & 0o777;
    return (mode & 0o077) === 0 ? [] : [{ kind: "loose-permissions", path, mode }];
  });
}

/** The file's JSON object of strings, `undefined` when absent; the parser's own message is never kept, as it can quote the file. */
function readStrings(path: string): Result<Record<string, string> | undefined, LocalSecretsProblem[]> {
  if (!existsSync(path)) return ok(undefined);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return err([{ kind: "malformed", path, key: null }]);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return err([{ kind: "malformed", path, key: null }]);
  const notString = Object.keys(parsed).filter((key) => typeof (parsed as Record<string, unknown>)[key] !== "string");
  if (notString.length > 0) return err(notString.map((key): LocalSecretsProblem => ({ kind: "malformed", path, key })));
  return ok(parsed as Record<string, string>);
}

/** Writes through an owner-only temp file renamed into place, so a value is never briefly readable by anyone else. */
function writeAtomic(path: string, content: string): void {
  const temp = join(dirname(path), `.${basename(path)}.forge-${process.pid}.tmp`);
  try {
    rmSync(temp, { force: true });
    writeFileSync(temp, content, { encoding: "utf-8", mode: OWNER_ONLY_FILE });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function writeJson(dir: string, path: string, values: Readonly<Record<string, string>>): void {
  mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_DIR });
  writeAtomic(path, `${JSON.stringify(values, null, 2)}\n`);
}

/** `generated.json`'s values, empty when absent; refused when it or its folder is readable by anyone but its owner, or malformed. @internal */
export function readGenerated(configPath: string): Result<Readonly<Record<string, string>>, LocalSecretsProblem[]> {
  const { dir, generated } = localSecretPaths(configPath);
  const loose = looseProblems([dir, generated]);
  if (loose.length > 0) return err(loose);
  const read = readStrings(generated);
  return read.ok ? ok(read.data ?? {}) : read;
}

/** Replaces `generated.json` with `values`, creating the folder 0700 and the file 0600. @internal */
export function writeGenerated(configPath: string, values: Readonly<Record<string, string>>): void {
  const { dir, generated } = localSecretPaths(configPath);
  writeJson(dir, generated, values);
}

function rootSlotNames(definitions: SecretDefinitions): string[] {
  return Object.entries(definitions).flatMap(([name, definition]) => (definition.kind === "root" ? [`${name}_A`, `${name}_B`] : []));
}

/** Brings `generated.json` in step with the declared roots: a missing or invalid slot is generated, an undeclared key pruned, a malformed file rewritten; refused only on loose permissions. @internal */
export function syncGenerated(configPath: string, definitions: SecretDefinitions): Result<GeneratedSync, LocalSecretsProblem[]> {
  const { dir, generated: path } = localSecretPaths(configPath);
  const loose = looseProblems([dir, path]);
  if (loose.length > 0) return err(loose);
  const read = readStrings(path);
  const current = read.ok ? (read.data ?? {}) : {};
  const slots = rootSlotNames(definitions);
  const roots = Object.fromEntries(Object.entries(definitions).filter(([, definition]) => definition.kind === "root"));
  const states = secretValueStates(roots, current);
  const values: Record<string, string> = {};
  const generated: string[] = [];
  for (const slot of slots) {
    const kept = current[slot];
    if (states.get(slot) === "ok" && kept !== undefined) values[slot] = kept;
    else {
      values[slot] = randomSecret();
      generated.push(slot);
    }
  }
  const pruned = Object.keys(current).filter((key) => !slots.includes(key));
  if (!read.ok || generated.length > 0 || pruned.length > 0) writeJson(dir, path, values);
  return ok({ values, generated, pruned });
}

/** Settles `generated.json` as `syncGenerated` does, then replaces `slot` with a fresh value. @internal */
export function rotateGeneratedSlot(
  configPath: string,
  definitions: SecretDefinitions,
  slot: string,
): Result<GeneratedSync, LocalSecretsProblem[]> {
  const synced = syncGenerated(configPath, definitions);
  if (!synced.ok) return synced;
  const values = { ...synced.data.values, [slot]: randomSecret() };
  writeGenerated(configPath, values);
  return ok({ values, generated: [...new Set([...synced.data.generated, slot])], pruned: synced.data.pruned });
}

function providedNames(definitions: SecretDefinitions): Set<string> {
  return new Set(Object.entries(definitions).flatMap(([name, definition]) => (definition.kind === "provided" ? [name] : [])));
}

function undeclaredProblems(path: string, keys: readonly string[], definitions: SecretDefinitions): LocalSecretsProblem[] {
  const declared = providedNames(definitions);
  return keys.filter((key) => !declared.has(key)).map((key): LocalSecretsProblem => ({ kind: "undeclared-provided", path, key }));
}

/** `provided.json`'s values, empty when absent; refused on loose permissions, a malformed file, or a key no provided declaration holds. @internal */
export function readProvided(configPath: string, definitions: SecretDefinitions): Result<Readonly<Record<string, string>>, LocalSecretsProblem[]> {
  const { dir, provided } = localSecretPaths(configPath);
  const loose = looseProblems([dir, provided]);
  if (loose.length > 0) return err(loose);
  const read = readStrings(provided);
  if (!read.ok) return read;
  const values = read.data ?? {};
  const undeclared = undeclaredProblems(provided, Object.keys(values), definitions);
  return undeclared.length > 0 ? err(undeclared) : ok(values);
}

/** The declared values `provided.json` holds, ignoring undeclared keys; empty when the file is absent, loose or malformed. For a report only: a run reads through `readProvided`, which refuses an undeclared key. @internal */
export function readDeclaredProvided(configPath: string, definitions: SecretDefinitions): Readonly<Record<string, string>> {
  const { dir, provided } = localSecretPaths(configPath);
  if (looseProblems([dir, provided]).length > 0) return {};
  const read = readStrings(provided);
  if (!read.ok) return {};
  const declared = providedNames(definitions);
  return Object.fromEntries(Object.entries(read.data ?? {}).filter(([key]) => declared.has(key)));
}

/** Replaces `provided.json` with `values`, refusing a key no provided declaration holds and a folder or file readable by anyone but its owner. @internal */
export function writeProvided(
  configPath: string,
  definitions: SecretDefinitions,
  values: Readonly<Record<string, string>>,
): Result<void, LocalSecretsProblem[]> {
  const { dir, provided } = localSecretPaths(configPath);
  const problems = [...looseProblems([dir, provided]), ...undeclaredProblems(provided, Object.keys(values), definitions)];
  if (problems.length > 0) return err(problems);
  writeJson(dir, provided, values);
  return ok();
}
