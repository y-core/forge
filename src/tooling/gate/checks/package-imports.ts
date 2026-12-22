import { existsSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { WRANGLER_CONDITIONS } from "../../cf/dev/conditions";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import type { ExportsMap, PackageImports } from "./types";

const DEPLOY_CONDITIONS: ReadonlySet<string> = new Set([...WRANGLER_CONDITIONS, "import", "default"]);

type ImportsValue = PackageImports[string];

interface ImportsMatch {
  value: ImportsValue;
  star: string | null;
}

function isConditions(value: unknown): value is PackageImports {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `imports` map of `<root>/package.json`, empty when the manifest is absent or has none; an error when it cannot be read as one. @internal */
export function readPackageImports(root: string): Result<PackageImports, string> {
  const path = resolve(root, "package.json");
  if (!existsSync(path)) return ok({});
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    return err(`\`package.json\` does not parse as JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isConditions(manifest)) return err("`package.json` is not a JSON object");
  if (manifest.imports === undefined) return ok({});
  return isConditions(manifest.imports) ? ok(manifest.imports) : err("`package.json` declares an `imports` that is not an object");
}

/** The failure a check reports when {@link readPackageImports} cannot read the manifest, saying what the unread map may hide. @internal */
export function unreadableImports(error: string, hides: string): Finding {
  return createFailure(error, { file: "package.json", detail: [`an \`imports\` entry the gate cannot read may ${hides} unseen`] });
}

function exportsEntry(value: unknown): ExportsMap[string] | undefined {
  if (typeof value === "string") return value;
  if (!isConditions(value)) return undefined;
  const entry: Exclude<ExportsMap[string], string> = {};
  for (const condition of ["import", "types", "workerd", "bun", "node"] as const) {
    const target = value[condition];
    if (typeof target === "string") entry[condition] = target;
  }
  return entry;
}

/** The `name` and string-valued `exports` of `<root>/package.json`, each absent when the manifest is absent, unreadable or lacks it; a bare string `exports` is the `.` subpath. @internal */
export function readPackageSelf(root: string): { name?: string; exports?: ExportsMap } {
  try {
    const manifest: unknown = JSON.parse(readFileSync(resolve(root, "package.json"), "utf-8"));
    if (!isConditions(manifest)) return {};
    const name = typeof manifest.name === "string" ? manifest.name : undefined;
    const raw = typeof manifest.exports === "string" ? { ".": manifest.exports } : manifest.exports;
    const exports = isConditions(raw)
      ? Object.fromEntries(
          Object.entries(raw).flatMap(([key, value]) => {
            const entry = exportsEntry(value);
            return key.startsWith(".") && entry !== undefined ? [[key, entry]] : [];
          }),
        )
      : undefined;
    return { ...(name === undefined ? {} : { name }), ...(exports === undefined ? {} : { exports }) };
  } catch {
    return {};
  }
}

function patternMatch(key: string, specifier: string): string | null {
  const star = key.indexOf("*");
  if (star < 0 || key.indexOf("*", star + 1) >= 0) return null;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  if (specifier === prefix || !specifier.startsWith(prefix)) return null;
  if (suffix.length > 0 && (!specifier.endsWith(suffix) || specifier.length < key.length)) return null;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}

function byPatternPrecedence(a: string, b: string): number {
  const prefixDelta = b.indexOf("*") - a.indexOf("*");
  return prefixDelta === 0 ? b.length - a.length : prefixDelta;
}

function matchImports(imports: PackageImports, specifier: string): ImportsMatch | null {
  if (!specifier.startsWith("#")) return null;
  if (Object.hasOwn(imports, specifier)) return { value: imports[specifier] as ImportsValue, star: null };
  const key = Object.keys(imports)
    .filter((candidate) => patternMatch(candidate, specifier) !== null)
    .sort(byPatternPrecedence)[0];
  if (key === undefined) return null;
  return { value: imports[key] as ImportsValue, star: patternMatch(key, specifier) };
}

function toRepoFile(target: string, star: string | null): string | null {
  if (!target.startsWith("./")) return null;
  return posix.normalize(star === null ? target : target.replaceAll("*", star));
}

function everyTarget(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(everyTarget);
  return isConditions(value) ? Object.values(value).flatMap(everyTarget) : [];
}

function activeTarget(value: unknown): string | null | undefined {
  if (typeof value === "string" || value === null) return value;
  if (Array.isArray(value)) return value.map(activeTarget).find((target) => target === null || target?.startsWith("./") === true);
  if (!isConditions(value)) return undefined;
  for (const [condition, nested] of Object.entries(value)) {
    if (!DEPLOY_CONDITIONS.has(condition)) continue;
    const target = activeTarget(nested);
    if (target !== undefined) return target;
  }
  return undefined;
}

/** Every repo-relative file a `#` specifier resolves to under any condition, or none when no `imports` key matches it. @internal */
export function importTargets(imports: PackageImports, specifier: string): string[] {
  const match = matchImports(imports, specifier);
  if (match === null) return [];
  const files = everyTarget(match.value).flatMap((target) => toRepoFile(target, match.star) ?? []);
  return [...new Set(files)];
}

/** Every bare package specifier a `#` specifier resolves to under any condition, `*` substituted, or none when no `imports` key matches it. @internal */
export function importPackageTargets(imports: PackageImports, specifier: string): string[] {
  const match = matchImports(imports, specifier);
  if (match === null) return [];
  const packages = everyTarget(match.value).filter((target) => !target.startsWith("./") && !target.startsWith("#"));
  return [...new Set(packages.map((target) => (match.star === null ? target : target.replaceAll("*", match.star))))];
}

function namesCondition(value: unknown, condition: string): boolean {
  if (Array.isArray(value)) return value.some((nested) => namesCondition(nested, condition));
  if (!isConditions(value)) return false;
  return Object.entries(value).some(([name, nested]) => name === condition || namesCondition(nested, condition));
}

/** Whether the `imports` entry `key` names `condition` at any depth of its conditions. @internal */
export function importsCondition(imports: PackageImports, key: string, condition: string): boolean {
  return Object.hasOwn(imports, key) && namesCondition(imports[key], condition);
}

function targetUnder(value: unknown, condition: string): string | null {
  if (Array.isArray(value)) return value.map((nested) => targetUnder(nested, condition)).find((target) => target !== null) ?? null;
  if (!isConditions(value)) return null;
  for (const [name, nested] of Object.entries(value)) {
    const selected = name === condition ? [nested].flat().find((target): target is string => typeof target === "string") : undefined;
    const target = selected ?? targetUnder(nested, condition);
    if (target !== null) return target;
  }
  return null;
}

/** The repo-relative file the `imports` entry `key` resolves to under `condition` at any depth, or `null` when it names none. @internal */
export function conditionTarget(imports: PackageImports, key: string, condition: string): string | null {
  if (!Object.hasOwn(imports, key)) return null;
  const target = targetUnder(imports[key], condition);
  return target === null ? null : toRepoFile(target, null);
}

/** The bare package specifier a `#` specifier resolves to in the deployed Worker bundle, `*` substituted, or `null` when it resolves to none. @internal */
export function deployPackageTarget(imports: PackageImports, specifier: string): string | null {
  const match = matchImports(imports, specifier);
  if (match === null) return null;
  const target = activeTarget(match.value);
  if (target === null || target === undefined || target.startsWith("./")) return null;
  return match.star === null ? target : target.replaceAll("*", match.star);
}

/** The repo-relative file a `#` specifier resolves to in the deployed Worker bundle, or `null` when none does. @internal */
export function deployTarget(imports: PackageImports, specifier: string): string | null {
  const match = matchImports(imports, specifier);
  if (match === null) return null;
  const target = activeTarget(match.value);
  return target === null || target === undefined ? null : toRepoFile(target, match.star);
}
