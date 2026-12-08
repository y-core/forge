import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";

import { assessSecretValues } from "../../../config/secrets";
import type { SecretDefinitions } from "../../../config/types";
import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { CliError } from "../../cli/errors";
import { worktreeTracked, worktreeUnignored } from "../../cli/worktree";
import { generateSecret } from "./random";
import type { GeneratedSync, LocalAdoptRefusal, LocalSecretsProblem } from "./types";

const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;
const SECRETS_SEGMENTS = [".forge", "secrets"] as const;

/** The fixed local secrets paths beside a wrangler config; nothing relocates them. @internal */
export function localSecretPaths(configPath: string): { dir: string; generated: string; provided: string } {
  const dir = join(dirname(resolve(configPath)), ...SECRETS_SEGMENTS);
  return { dir, generated: join(dir, "generated.json"), provided: join(dir, "provided.json") };
}

function refuseLink(path: string, kind: "folder" | "file"): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    const fix =
      kind === "folder" ? "in a real folder, so replace the link with a directory" : "as real files, so replace the link with the file itself";
    throw new CliError("invalid-args", `${path} is a symbolic link; forge keeps its local files ${fix}`);
  }
}

/** Refuses a symbolic link at each folder from `appDir` down through `segments`, naming the first, and returns the deepest folder's absolute path; creates nothing. @internal */
export function localFolder(appDir: string, segments: readonly string[]): string {
  const base = resolve(appDir);
  for (let depth = 1; depth <= segments.length; depth++) refuseLink(join(base, ...segments.slice(0, depth)), "folder");
  return join(base, ...segments);
}

/** `localSecretPaths`, refused while `.forge`, `.forge/secrets` or either value file is a symbolic link. @internal */
export function guardedSecretPaths(configPath: string): ReturnType<typeof localSecretPaths> {
  localFolder(dirname(resolve(configPath)), SECRETS_SEGMENTS);
  const paths = localSecretPaths(configPath);
  refuseLink(paths.generated, "file");
  refuseLink(paths.provided, "file");
  return paths;
}

function looseProblems(paths: readonly string[]): LocalSecretsProblem[] {
  return paths.flatMap((path): LocalSecretsProblem[] => {
    if (!existsSync(path)) return [];
    const mode = statSync(path).mode & 0o777;
    return (mode & 0o077) === 0 ? [] : [{ kind: "loose-permissions", path, mode }];
  });
}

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

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as { code?: string }).code === "ESRCH";
  }
}

function sweepStaleTemps(path: string): void {
  const dir = dirname(path);
  const prefix = `.${basename(path)}.forge-`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || !entry.endsWith(".tmp")) continue;
    const pid = entry.slice(prefix.length, -".tmp".length);
    if (!/^\d+$/.test(pid) || Number(pid) === process.pid || !processGone(Number(pid))) continue;
    try {
      rmSync(join(dir, entry), { force: true });
    } catch {
      // Another sweep may hold or have removed it; the write goes ahead regardless.
    }
  }
}

/** Writes through an owner-only temp file renamed into place, so a value is never briefly readable by anyone else; first sweeps the temp files a crashed write left. @internal */
export function writeAtomic(path: string, content: string): void {
  sweepStaleTemps(path);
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

/** The files under `.forge/secrets` git tracks, then the value files it does not ignore; empty outside a git work tree, and `git-failed` where git cannot answer inside one. @internal */
export function localSecretsExposure(configPath: string): LocalSecretsProblem[] {
  const appDir = dirname(resolve(configPath));
  const { dir, generated, provided } = localSecretPaths(configPath);
  const listing = worktreeTracked(appDir, relative(appDir, dir));
  if (listing.kind === "outside") return [];
  if (listing.kind === "failed") return [{ kind: "git-failed", path: dir, reason: listing.reason }];
  const tracked = listing.paths;
  const candidates = [relative(appDir, generated), relative(appDir, provided)];
  const unignored = worktreeUnignored(appDir, candidates);
  return [
    ...tracked.map((path): LocalSecretsProblem => ({ kind: "tracked", path: resolve(appDir, path) })),
    ...(unignored ?? [])
      .filter((path) => !tracked.includes(path))
      .map((path): LocalSecretsProblem => ({ kind: "unignored", path: resolve(appDir, path) })),
    ...(unignored === undefined ? [{ kind: "git-failed", path: dir, reason: "`git check-ignore` could not run" } as const] : []),
  ];
}

/** `generated.json`'s values, empty when absent; refused when it or its folder is readable by anyone but its owner, or malformed. @internal */
export function readGenerated(configPath: string): Result<Readonly<Record<string, string>>, LocalSecretsProblem[]> {
  const { dir, generated } = guardedSecretPaths(configPath);
  const loose = looseProblems([dir, generated]);
  if (loose.length > 0) return err(loose);
  const read = readStrings(generated);
  return read.ok ? ok(read.data ?? {}) : read;
}

/** Replaces `generated.json` with `values`, creating the folder 0700 and the file 0600. @internal */
export function writeGenerated(configPath: string, values: Readonly<Record<string, string>>): void {
  const { dir, generated } = guardedSecretPaths(configPath);
  writeJson(dir, generated, values);
}

/** Writes `value` into the absent `slot` of `generated.json`, refusing a slot that holds a key, a value equal to `sibling`'s, loose permissions, a file git could commit and a malformed file. @internal */
export function adoptGeneratedSlot(configPath: string, slot: string, sibling: string, value: string): Result<void, LocalAdoptRefusal> {
  const { dir, generated } = guardedSecretPaths(configPath);
  const loose = looseProblems([dir, generated]);
  if (loose.length > 0) return err({ kind: "problems", problems: loose });
  const exposed = localSecretsExposure(configPath);
  if (exposed.length > 0) return err({ kind: "problems", problems: exposed });
  const read = readStrings(generated);
  if (!read.ok) return err({ kind: "problems", problems: read.error });
  const current = read.data ?? {};
  if ((current[slot] ?? "") !== "") return err({ kind: "present", path: generated });
  if (current[sibling]?.toLowerCase() === value.toLowerCase()) return err({ kind: "equals-sibling", sibling });
  writeJson(dir, generated, { ...current, [slot]: value });
  return ok();
}

function rootSlotNames(definitions: SecretDefinitions): string[] {
  return Object.entries(definitions).flatMap(([name, definition]) => (definition.kind === "root" ? [`${name}_A`, `${name}_B`] : []));
}

/** Brings `generated.json` in step with the declared roots: a missing or invalid slot is generated, an undeclared key pruned; refused, writing nothing, on loose permissions, a malformed file, or while git could commit a file there. @internal */
export function syncGenerated(configPath: string, definitions: SecretDefinitions): Result<GeneratedSync, LocalSecretsProblem[]> {
  const { dir, generated: path } = guardedSecretPaths(configPath);
  const loose = looseProblems([dir, path]);
  if (loose.length > 0) return err(loose);
  const exposed = localSecretsExposure(configPath);
  if (exposed.length > 0) return err(exposed);
  const read = readStrings(path);
  if (!read.ok) return read;
  const current = read.data ?? {};
  const slots = rootSlotNames(definitions);
  const roots = Object.fromEntries(Object.entries(definitions).filter(([, definition]) => definition.kind === "root"));
  const states = assessSecretValues(roots, current);
  const values: Record<string, string> = {};
  const generated: string[] = [];
  for (const slot of slots) {
    const kept = current[slot];
    if (states.get(slot) === "ok" && kept !== undefined) values[slot] = kept;
    else {
      values[slot] = generateSecret();
      generated.push(slot);
    }
  }
  const pruned = Object.keys(current).filter((key) => !slots.includes(key));
  if (generated.length > 0 || pruned.length > 0) writeJson(dir, path, values);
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
  const values = { ...synced.data.values, [slot]: generateSecret() };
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
  const { dir, provided } = guardedSecretPaths(configPath);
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
  const { dir, provided } = guardedSecretPaths(configPath);
  if (looseProblems([dir, provided]).length > 0) return {};
  const read = readStrings(provided);
  if (!read.ok) return {};
  const declared = providedNames(definitions);
  return Object.fromEntries(Object.entries(read.data ?? {}).filter(([key]) => declared.has(key)));
}

/** Replaces `provided.json` with `values`, refusing a key no provided declaration holds, a folder or file readable by anyone but its owner, and a file git could commit. @internal */
export function writeProvided(
  configPath: string,
  definitions: SecretDefinitions,
  values: Readonly<Record<string, string>>,
): Result<void, LocalSecretsProblem[]> {
  const { dir, provided } = guardedSecretPaths(configPath);
  const problems = [
    ...looseProblems([dir, provided]),
    ...localSecretsExposure(configPath),
    ...undeclaredProblems(provided, Object.keys(values), definitions),
  ];
  if (problems.length > 0) return err(problems);
  writeJson(dir, provided, values);
  return ok();
}
