import { existsSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { stripJsonc } from "../../cli/jsonc";
import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findBarrelTarget, findPublicSymbols } from "./barrel-parse";
import { findLoadedConfigExport } from "./config-files";
import { resolveModuleResolution } from "./module-resolution";
import { findSpecifierPrefixFiles, parseImportBindings, resolveSpecifierFiles } from "./namespace-graph-parse";
import { createSuppressionReader, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { DefaultExportPolicy, SourceFile, UnusedExport, UnusedExportsCheckOptions } from "./types";
import {
  findDefaultExportPolicy,
  findUnusedExports,
  isDefaultExportAllowed,
  isGeneratedModule,
  linkModule,
  validateUnusedExports,
} from "./unused-exports-parse";

const isModuleSource = (name: string): boolean => /\.tsx?$/.test(name);

const isDeadCodeAllowed = createSuppressionReader("dead-code-allow");

const DEFAULT_LINT_CONFIG = ".oxlintrc.json";

const PROGRAM_MARKERS = ["package.json", "tsconfig.json"];

/** The export names each file may still leave unused, read from `path` under `root`: `undefined` when no file is there, err when it is not a baseline. @internal */
export function readUnusedExportsBaseline(root: string, path: string): Result<ReadonlyMap<string, ReadonlySet<string>> | undefined, string> {
  const file = resolve(root, path);
  if (!existsSync(file)) return ok(undefined);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return err(`${path} is not JSON`);
  }
  const { unusedExports } = (parsed ?? {}) as { unusedExports?: unknown };
  if (typeof unusedExports !== "object" || unusedExports === null || Array.isArray(unusedExports))
    return err(`${path} has no \`unusedExports\` object`);
  const entries = Object.entries(unusedExports);
  const malformed = entries.find(
    ([, names]) => !Array.isArray(names) || names.length === 0 || !names.every((name) => typeof name === "string" && name !== ""),
  );
  if (malformed !== undefined) return err(`${path} gives \`${malformed[0]}\` a value that is not a non-empty array of export names`);
  return ok(new Map(entries.map(([key, names]) => [key, new Set(names as string[])])));
}

function readDefaultExportPolicy(root: string, lintConfig: string | undefined): Result<DefaultExportPolicy, Finding> {
  const file = lintConfig ?? DEFAULT_LINT_CONFIG;
  const path = resolve(root, file);
  if (!existsSync(path)) {
    return lintConfig === undefined ? ok(findDefaultExportPolicy({})) : err(createFailure("is missing — `lintConfig` names it", { file }));
  }
  try {
    return ok(findDefaultExportPolicy(JSON.parse(stripJsonc(readFileSync(path, "utf-8")))));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err(createFailure(`does not parse as JSONC, so the default exports the lint permits cannot be read — ${message}`, { file }));
  }
}

function sourceRootOf(file: string, sources: readonly string[]): string | undefined {
  return sources
    .filter((entry) => !entry.startsWith("!"))
    .map((entry) => posix.normalize(entry).replace(/\/+$/, ""))
    .filter((entry) => file.startsWith(`${entry}/`))
    .sort((a, b) => b.length - a.length)[0];
}

function createProgramReader(root: string, sources: readonly string[]): (file: string) => boolean {
  const marked = new Map<string, boolean>();
  const holdsProgram = (dir: string): boolean => {
    const known = marked.get(dir);
    if (known !== undefined) return known;
    const found = PROGRAM_MARKERS.some((name) => existsSync(resolve(root, dir, name)));
    marked.set(dir, found);
    return found;
  };
  return (file) => {
    const top = sourceRootOf(file, sources);
    if (top === undefined) return false;
    for (let dir = posix.dirname(file); dir !== top && dir.startsWith(`${top}/`); dir = posix.dirname(dir)) {
      if (holdsProgram(dir)) return true;
    }
    return false;
  };
}

function publishedRoots(config: UnusedExportsCheckOptions): Set<string> {
  return new Set(
    Object.entries(config.exports).flatMap(([key, entry]) => {
      const target = key.includes("*") ? undefined : findBarrelTarget(entry);
      return target === undefined ? [] : [target.replace(/^\.\//, "")];
    }),
  );
}

function isExempt(entry: UnusedExport, source: string, policy: DefaultExportPolicy): boolean {
  if (entry.name === "default" && isDefaultExportAllowed(policy, entry.file)) return true;
  if (findLoadedConfigExport(source)?.name === entry.name) return true;
  if (findPublicSymbols(source).includes(entry.name)) return true;
  return isDeadCodeAllowed(source.split("\n"), entry.line, "unused-export");
}

/** Every export under `sources` that no other scanned module imports and no exemption covers, sorted by file then line; the `validate-unused-exports` fixer's measure. @internal */
export function measureUnusedExports(config: UnusedExportsCheckOptions): Result<UnusedExport[], Finding> {
  const files: SourceFile[] = resolveSources(config.root, config.sources, isModuleSource).map((path) => ({
    path,
    source: readFileSync(resolve(config.root, path), "utf-8"),
  }));
  const resolution = resolveModuleResolution(config.root, config, "hide an import of an export");
  if (!resolution.ok) return resolution;
  const policy = readDefaultExportPolicy(config.root, config.lintConfig);
  if (!policy.ok) return policy;

  const isInSeparateProgram = createProgramReader(config.root, config.sources);
  const judged = new Set(
    files.filter(({ path, source }) => !path.endsWith(".d.ts") && !isGeneratedModule(source) && !isInSeparateProgram(path)).map(({ path }) => path),
  );
  const paths = files.map(({ path }) => path);
  const modules = files.map((file) =>
    linkModule(file, parseImportBindings(file.source), (specifier, form) => {
      const site = { file: file.path, specifier };
      return form === "dynamic-prefix" ? findSpecifierPrefixFiles(resolution.data, site, paths) : resolveSpecifierFiles(resolution.data, site);
    }),
  );
  const sources = new Map(files.map(({ path, source }) => [path, source]));
  const unused = findUnusedExports(modules, { roots: publishedRoots(config), judged });
  return ok(unused.filter((entry) => !isExempt(entry, sources.get(entry.file) ?? "", policy.data)));
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedText(values: Iterable<string>): string[] {
  return [...values].sort(compareText);
}

/** The baseline narrowed to the measured unused exports it already holds, and the measured ones it does not, which the fixer refuses to add. @internal */
export function tightenUnusedExportsBaseline(
  current: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  measured: readonly UnusedExport[],
): { text: string; risen: UnusedExport[] } {
  const isHeld = (entry: UnusedExport): boolean => current === undefined || current.get(entry.file)?.has(entry.name) === true;
  const risen = measured
    .filter((entry) => !isHeld(entry))
    .sort((a, b) => compareText(a.file, b.file) || a.line - b.line || compareText(a.name, b.name));
  const kept = new Map<string, Set<string>>();
  for (const entry of measured.filter(isHeld)) kept.set(entry.file, (kept.get(entry.file) ?? new Set<string>()).add(entry.name));
  const unusedExports = Object.fromEntries(sortedText(kept.keys()).map((file) => [file, sortedText(kept.get(file) ?? [])]));
  return { text: `${JSON.stringify({ unusedExports }, null, 2)}\n`, risen };
}

function heldBaseline(config: UnusedExportsCheckOptions): Result<ReadonlyMap<string, ReadonlySet<string>> | undefined, Finding> {
  if (config.baseline === undefined) return ok(undefined);
  const read = readUnusedExportsBaseline(config.root, config.baseline);
  if (!read.ok) return err(createFailure(`${read.error} — repair it by hand, since the fixer never overwrites one`));
  if (read.data === undefined) {
    return err(createFailure("no unused-exports baseline — run the `validate-unused-exports` fixer to write one", { file: config.baseline }));
  }
  return ok(read.data);
}

/** Fails an export, value or type, that no other scanned module imports, beyond the names the baseline still holds. @public */
export function checkUnusedExports(config: UnusedExportsCheckOptions): CheckResult {
  const files = resolveSources(config.root, config.sources, isModuleSource);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no module`, "unused-exports");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const baseline = heldBaseline(config);
  if (!baseline.ok) return createCheckResult([baseline.error], "");
  const measured = measureUnusedExports(config);
  if (!measured.ok) return createCheckResult([measured.error], "");

  const held = baseline.data;
  const findings = validateUnusedExports(
    measured.data,
    held === undefined || config.baseline === undefined ? undefined : { path: config.baseline, held },
  );
  const count = [...(held ?? new Map<string, ReadonlySet<string>>()).values()].reduce((total, names) => total + names.size, 0);
  return createCheckResult(findings, `${files.length} modules export nothing unused beyond the ${count} entries the baseline holds`);
}
