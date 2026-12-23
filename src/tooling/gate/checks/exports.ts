import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findPublicSymbols, parseBarrelExportNames, parseBarrelExports } from "./barrel-parse";
import { maskSourceComments, collectFiles, isTestSource, listDirectories, listFiles, unresolvedSourceEntries } from "./source-scan";
import type { ExportsCheckOptions, ExportsMap } from "./types";

// Bun resolves against the module passed second, which `lib.dom` leaves out of `ImportMeta.resolve`'s type.
const resolveFrom = import.meta.resolve as (specifier: string, parent: string) => string;

interface PatternEntry {
  specifier: string;
  keyPrefix: string;
  keySuffix: string;
  targetPrefix: string;
  targetSuffix: string;
}

function targetOf(entry: ExportsMap[string]): string | undefined {
  return typeof entry === "string" ? entry : (entry.import ?? entry.types);
}

function conditionTargets(entry: unknown, condition = ""): { condition: string; target: string }[] {
  if (typeof entry === "string") return [{ condition, target: entry }];
  if (typeof entry !== "object" || entry === null) return [];
  return Object.entries(entry).flatMap(([name, nested]) =>
    conditionTargets(nested, Array.isArray(entry) ? condition : [condition, name].filter((part) => part !== "").join(".")),
  );
}

function bare(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

/** Whether a subpath is browser-only by its own name. @public */
export function isBrowserSubpath(specifier: string): boolean {
  return specifier.split("/").includes("client");
}

/** Split every subpath pattern in the map into its four fixed parts. @public */
export function parseSubpathPatterns(map: ExportsMap): { patterns: PatternEntry[]; findings: Finding[] } {
  const patterns: PatternEntry[] = [];
  const findings: Finding[] = [];

  for (const [specifier, entry] of Object.entries(map)) {
    if (!specifier.includes("*")) continue;
    const rawPath = targetOf(entry);
    if (rawPath === undefined) continue;

    const [keyPrefix = "", ...keyRest] = specifier.split("*");
    const [targetPrefix = "", ...targetRest] = rawPath.split("*");
    const keySuffix = keyRest[0];
    const targetSuffix = targetRest[0];

    if (keyRest.length !== 1 || targetRest.length !== 1 || keySuffix === undefined || targetSuffix === undefined) {
      findings.push(createFailure(`${specifier}: a subpath pattern may contain exactly one \`*\` in the key and one in the target`));
      continue;
    }
    patterns.push({ specifier, keyPrefix, keySuffix, targetPrefix, targetSuffix });
  }

  return { patterns, findings };
}

function globMatcher(pattern: string): RegExp {
  const source = pattern
    .split("**/")
    .map((part) => part.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`).replaceAll("*", "[^/]*"))
    .join("(?:.*/)?");
  return new RegExp(`^${source}(?:/|$)`);
}

/** Whether `relPath` falls inside the `files[]` entries, the last entry that matches deciding, so a `!` negation after an inclusion excludes. @public */
export function isPublished(relPath: string, files: readonly string[]): boolean {
  const normalizedPath = bare(relPath);
  let published = false;
  for (const entry of files) {
    const negated = entry.startsWith("!");
    const body = bare(negated ? entry.slice(1) : entry).replace(/\/$/, "");
    if (globMatcher(body).test(normalizedPath)) published = !negated;
  }
  return published;
}

function specifierForMember(entry: PatternEntry, relPath: string, packageName: string): string {
  const prefix = bare(entry.targetPrefix);
  const star = relPath.slice(prefix.length, relPath.length - entry.targetSuffix.length);
  return `${packageName}${entry.keyPrefix.slice(1)}${star}${entry.keySuffix}`;
}

function covers(entry: PatternEntry, relPath: string): boolean {
  const prefix = bare(entry.targetPrefix);
  return relPath.startsWith(prefix) && relPath.endsWith(entry.targetSuffix) && relPath.length >= prefix.length + entry.targetSuffix.length;
}

function expandPattern(root: string, entry: PatternEntry): string[] {
  const prefix = bare(entry.targetPrefix);
  const staticDir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
  const base = resolve(root, staticDir);
  if (!existsSync(base)) return [];

  return collectFiles(root, staticDir, () => true).filter((file) => covers(entry, file));
}

function collectOwnedSourceFiles(ownerDir: string, barrelDirs: Set<string>, barrelFile: string, ownTargets: Set<string>): string[] {
  const nested = listDirectories(ownerDir)
    .map((name) => resolve(ownerDir, name))
    .filter((dir) => !barrelDirs.has(dir))
    .flatMap((dir) => collectOwnedSourceFiles(dir, barrelDirs, barrelFile, ownTargets));
  const own = listFiles(ownerDir, (name) => /\.tsx?$/.test(name) && !isTestSource(name))
    .map((name) => resolve(ownerDir, name))
    .filter((full) => full !== barrelFile && !ownTargets.has(full));
  return [...own, ...nested];
}

function collectModFiles(root: string, dir: string): string[] {
  return collectFiles(root, dir, (name) => name === "mod.ts");
}

function reExportedFiles(barrelSource: string, barrelDir: string): Set<string> {
  const files = new Set<string>();
  for (const [, specifier = ""] of maskSourceComments(barrelSource).matchAll(/\bexport\s+(?:type\s+)?\{[^}]*\}\s*from\s*["']([^"']+)["']/g)) {
    if (specifier.startsWith(".")) files.add(resolve(barrelDir, specifier).replace(/\.tsx?$/, ""));
  }
  return files;
}

function validateConditionTargets(root: string, specifier: string, entry: ExportsMap[string], files: readonly string[]): Finding[] {
  const judged = targetOf(entry);
  return conditionTargets(entry)
    .filter(({ target }) => target !== judged)
    .flatMap(({ condition, target }): Finding[] => {
      const what = `${specifier}: the \`${condition}\` target ${target}`;
      const [targetPrefix = "", targetSuffix] = target.split("*");
      const members =
        targetSuffix === undefined
          ? [target].filter((file) => existsSync(resolve(root, file)))
          : expandPattern(root, { specifier, keyPrefix: "", keySuffix: "", targetPrefix, targetSuffix });
      if (members.length === 0) return [createFailure(`${what} ${targetSuffix === undefined ? "does not exist" : "matches no file"} on disk`)];
      const unpublished = members.filter((file) => !isPublished(file, files));
      return unpublished.length === 0 ? [] : [createFailure(`${what} is not covered by package.json files — ${unpublished.map(bare).join(", ")}`)];
    });
}

/** Verifies the `exports` map against the source tree. @public */
export async function checkExports(config: ExportsCheckOptions): Promise<CheckResult> {
  const { root, packageName, exports: map, files } = config;
  const consumer = pathToFileURL(resolve(root, "package.json")).href;
  const sourceDir = config.sourceDir ?? "src";
  const configuredBrowserOnly = config.browserOnly ?? [];
  const sideEffectOnly = new Set(config.sideEffectOnly ?? []);
  const sealedInternal = new Set(config.sealedInternal ?? []);
  const isBrowserOnly = (specifier: string): boolean => isBrowserSubpath(specifier) || configuredBrowserOnly.includes(specifier);

  const unresolved = unresolvedSourceEntries(root, [sourceDir], "directory", "sourceDir");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const { patterns, findings } = parseSubpathPatterns(map);
  for (const [specifier, entry] of Object.entries(map)) findings.push(...validateConditionTargets(root, specifier, entry, files));

  for (const specifier of configuredBrowserOnly) {
    if (isBrowserSubpath(specifier)) {
      findings.push(createFailure(`browserOnly: ${specifier} sits under a \`client\` segment, which is browser-only already — delete the entry`));
    } else if (!(specifier in map)) {
      findings.push(createFailure(`browserOnly: ${specifier} is not a subpath of the exports map — delete the entry`));
    }
  }
  for (const specifier of sideEffectOnly) {
    if (!(specifier in map)) findings.push(createFailure(`sideEffectOnly: ${specifier} is not a subpath of the exports map — delete the entry`));
  }

  const barrelDirs = new Set<string>();
  const ownExportTargetFiles = new Set<string>();
  const exportedTargets = new Set<string>();
  for (const [specifier, entry] of Object.entries(map)) {
    const rawPath = targetOf(entry);
    if (rawPath === undefined || specifier.includes("*")) continue;
    exportedTargets.add(bare(rawPath));
    if (rawPath.endsWith("/mod.ts")) barrelDirs.add(dirname(resolve(root, rawPath)));
    else ownExportTargetFiles.add(resolve(root, rawPath));
    if (typeof entry !== "string" && entry.types !== undefined && !entry.types.endsWith("/mod.ts")) {
      ownExportTargetFiles.add(resolve(root, entry.types));
    }
  }

  let checked = 0;

  for (const [specifier, entry] of Object.entries(map)) {
    const rawPath = targetOf(entry);
    if (rawPath === undefined) {
      findings.push(createFailure(`${specifier}: no import path in package.json`));
      continue;
    }

    const pattern = patterns.find((candidate) => candidate.specifier === specifier);
    if (pattern) {
      const members = expandPattern(root, pattern);
      if (members.length === 0) {
        findings.push(createFailure(`${specifier}: pattern matches no file on disk — nothing is reachable under it`));
        continue;
      }
      for (const member of members) {
        if (/\.tsx?$/.test(member)) {
          findings.push(createFailure(`${specifier}: expands to the module ${member} — patterns are for assets; give a module its own key`));
          continue;
        }
        if (!isPublished(`./${member}`, files)) {
          findings.push(createFailure(`${specifier}: ${member} is not covered by package.json files`, { file: member }));
          continue;
        }
        const consumerSpecifier = specifierForMember(pattern, member, packageName);
        try {
          resolveFrom(consumerSpecifier, consumer);
        } catch (err) {
          findings.push(createFailure(`${specifier}: ${member} is published but unresolvable as ${consumerSpecifier} — ${err}`, { file: member }));
        }
      }
      checked++;
      continue;
    }

    const filePath = resolve(root, rawPath);
    if (!existsSync(filePath)) {
      findings.push(createFailure(`${specifier}: barrel file not found at ${rawPath}`));
      continue;
    }
    if (!isPublished(rawPath, files)) {
      findings.push(createFailure(`${specifier}: ${rawPath} is not covered by package.json files`));
      continue;
    }

    if (rawPath.endsWith(".d.ts")) {
      checked++;
      continue;
    }

    if (!/\.tsx?$/.test(rawPath)) {
      const consumerSpecifier = `${packageName}${specifier.slice(1)}`;
      try {
        resolveFrom(consumerSpecifier, consumer);
      } catch (err) {
        findings.push(createFailure(`${specifier}: published but unresolvable as ${consumerSpecifier} — ${err}`));
      }
      checked++;
      continue;
    }

    const { values, hasExportStar, hasTypeExports } = parseBarrelExports(readFileSync(filePath, "utf-8"));

    if (hasExportStar) {
      findings.push(
        createFailure(
          `${specifier}: contains a banned star re-export (\`export *\`, \`export * as ns\`, or \`export type *\`) — use explicit named exports`,
        ),
      );
      continue;
    }

    if (values.length === 0) {
      if (!hasTypeExports && !isBrowserOnly(specifier) && !sideEffectOnly.has(specifier)) {
        findings.push(createFailure(`${specifier}: no value exports found in barrel`));
      }
      checked++;
      continue;
    }

    if (isBrowserOnly(specifier) || sideEffectOnly.has(specifier)) {
      checked++;
      continue;
    }

    try {
      const consumerSpecifier = specifier === "." ? packageName : `${packageName}${specifier.slice(1)}`;
      const mod = (await import(resolveFrom(consumerSpecifier, consumer))) as Record<string, unknown>;
      const missing = values.filter((name) => !(name in mod));
      if (missing.length > 0) findings.push(createFailure(`${specifier}: missing from runtime: ${missing.join(", ")}`));
    } catch (err) {
      findings.push(createFailure(`${specifier}: import failed — ${err}`));
    }
    checked++;
  }

  for (const [specifier, entry] of Object.entries(map)) {
    const rawPath = targetOf(entry);
    if (rawPath?.endsWith("/mod.ts") !== true) continue;

    const barrelFile = resolve(root, rawPath);
    if (!existsSync(barrelFile)) continue;

    const barrelSource = readFileSync(barrelFile, "utf-8");
    const barrelNames = parseBarrelExportNames(barrelSource);
    const onBarrel = reExportedFiles(barrelSource, dirname(barrelFile));
    const offBarrelTargets = new Set([...ownExportTargetFiles].filter((file) => !onBarrel.has(file.replace(/\.tsx?$/, ""))));
    const missing = new Set<string>();
    for (const file of collectOwnedSourceFiles(dirname(barrelFile), barrelDirs, barrelFile, offBarrelTargets)) {
      for (const symbol of findPublicSymbols(readFileSync(file, "utf-8"))) {
        if (!barrelNames.has(symbol)) missing.add(symbol);
      }
    }
    if (missing.size > 0) findings.push(createFailure(`${specifier}: @public symbols missing from barrel: ${[...missing].sort().join(", ")}`));
  }

  const modFiles = collectModFiles(root, resolve(root, sourceDir));
  for (const modFile of modFiles) {
    if (sealedInternal.has(modFile) && parseBarrelExports(readFileSync(resolve(root, modFile), "utf-8")).hasExportStar) {
      findings.push(
        createFailure("contains a banned star re-export (`export *`, `export * as ns`, or `export type *`) — use explicit named exports", {
          file: modFile,
        }),
      );
    }
    if (exportedTargets.has(modFile) || patterns.some((p) => covers(p, modFile)) || sealedInternal.has(modFile)) continue;
    findings.push(createFailure("barrel is not a package.json exports target and not on the sealed-internal allowlist", { file: modFile }));
  }

  const walkedMods = new Set(modFiles);
  for (const barrel of sealedInternal) {
    if (exportedTargets.has(barrel)) findings.push(createFailure(`sealedInternal: ${barrel} is a published exports target — delete the entry`));
    else if (!walkedMods.has(barrel)) findings.push(createFailure(`sealedInternal: ${barrel} is not a barrel this check walks — delete the entry`));
  }

  for (const entry of files) {
    if (entry.startsWith("!")) continue;
    if (!existsSync(resolve(root, entry))) findings.push(createFailure(`files[]: ${entry} does not exist on disk`));
  }

  for (const { dir, extension } of config.assetDirs ?? []) {
    const base = resolve(root, dir);
    if (!existsSync(base)) {
      findings.push(createFailure(`assetDirs: ${dir} does not exist on disk`));
      continue;
    }
    for (const entry of listFiles(base, (name) => name.endsWith(extension))) {
      const relPath = `${dir}/${entry}`;

      let consumerSpecifier: string | undefined;
      if (exportedTargets.has(relPath)) {
        const key = Object.entries(map).find(([spec, value]) => {
          const target = targetOf(value);
          return !spec.includes("*") && target !== undefined && bare(target) === relPath;
        })?.[0];
        if (key !== undefined) consumerSpecifier = `${packageName}${key.slice(1)}`;
      } else {
        const pattern = patterns.find((candidate) => covers(candidate, relPath));
        if (pattern) consumerSpecifier = specifierForMember(pattern, relPath, packageName);
      }

      if (consumerSpecifier === undefined) {
        findings.push(createFailure("no exports key or pattern covers it — consumers cannot import it", { file: relPath }));
        continue;
      }
      try {
        resolveFrom(consumerSpecifier, consumer);
      } catch (err) {
        findings.push(createFailure(`covered by the exports map but unresolvable as ${consumerSpecifier} — ${err}`, { file: relPath }));
      }
    }
  }

  if (checked === 0 && findings.length === 0) return createEmptyScanResult(`\`${packageName}\` resolved no export subpath`, "exports", "verified");

  return createCheckResult(findings, `${checked} export subpaths resolve, and every barrel, files[] entry and asset is reachable.`);
}
