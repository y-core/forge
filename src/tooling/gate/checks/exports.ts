import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { checkResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { findPublicSymbols, parseBarrelExportNames, parseBarrelExports } from "./barrel-parse";
import { maskSourceComments, collectFiles, listDirectories, listFiles } from "./source-scan";
import type { ExportsCheckConfig, ExportsMap } from "./types";

interface PatternEntry {
  specifier: string;
  keyPrefix: string;
  keySuffix: string;
  targetPrefix: string;
  targetSuffix: string;
}

/** The import target of one `exports` entry, in either the string or conditional form. */
function targetOf(entry: ExportsMap[string]): string | undefined {
  return typeof entry === "string" ? entry : (entry.import ?? entry.types);
}

/** Strip a leading `./` so map targets and repo-relative paths compare directly. */
function bare(path: string): string {
  return path.startsWith("./") ? path.slice(2) : path;
}

// The same convention `createSsrBoundaryStep.entryPoints` relies on: a `client` segment is where the
// browser runtime lives, so a subpath under one reaches DOM globals at import time by construction.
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

/** Whether `relPath` falls inside a `files[]` entry. @public */
export function isPublished(relPath: string, files: readonly string[]): boolean {
  const normalizedPath = bare(relPath);
  for (const entry of files) {
    if (entry.startsWith("!")) continue;
    const asDir = entry.endsWith("/") ? entry : `${entry}/`;
    if (normalizedPath === entry || normalizedPath.startsWith(asDir)) return true;
  }
  return false;
}

/** The consumer specifier a pattern member is reachable under — the `*` substituted into the key. */
function specifierForMember(entry: PatternEntry, relPath: string, packageName: string): string {
  const prefix = bare(entry.targetPrefix);
  const star = relPath.slice(prefix.length, relPath.length - entry.targetSuffix.length);
  return `${packageName}${entry.keyPrefix.slice(1)}${star}${entry.keySuffix}`;
}

/** Whether a pattern's target covers `relPath`. */
function covers(entry: PatternEntry, relPath: string): boolean {
  const prefix = bare(entry.targetPrefix);
  return relPath.startsWith(prefix) && relPath.endsWith(entry.targetSuffix) && relPath.length >= prefix.length + entry.targetSuffix.length;
}

/** Every file on disk a pattern's target matches, repo-relative and sorted. */
function expandPattern(root: string, entry: PatternEntry): string[] {
  const prefix = bare(entry.targetPrefix);
  const staticDir = prefix.slice(0, prefix.lastIndexOf("/") + 1);
  const base = resolve(root, staticDir);
  if (!existsSync(base)) return [];

  return collectFiles(root, staticDir, () => true).filter((file) => covers(entry, file));
}

/** Source files a barrel owns, stopping at any nested directory that is itself a registered barrel. */
function collectOwnedSourceFiles(ownerDir: string, barrelDirs: Set<string>, barrelFile: string, ownTargets: Set<string>): string[] {
  const nested = listDirectories(ownerDir)
    .map((name) => resolve(ownerDir, name))
    .filter((dir) => !barrelDirs.has(dir))
    .flatMap((dir) => collectOwnedSourceFiles(dir, barrelDirs, barrelFile, ownTargets));
  const own = listFiles(ownerDir, (name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => resolve(ownerDir, name))
    .filter((full) => full !== barrelFile && !ownTargets.has(full));
  return [...own, ...nested];
}

/** Every `mod.ts` under `dir`, repo-relative. */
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

/** Runs all five passes verifying the `exports` map against the source tree. @public */
export async function checkExports(config: ExportsCheckConfig): Promise<CheckResult> {
  const { root, packageName, exports: map, files } = config;
  const sourceDir = config.sourceDir ?? "src";
  const configuredBrowserOnly = config.browserOnly ?? [];
  const sideEffectOnly = new Set(config.sideEffectOnly ?? []);
  const sealedInternal = new Set(config.sealedInternal ?? []);
  const isBrowserOnly = (specifier: string): boolean => isBrowserSubpath(specifier) || configuredBrowserOnly.includes(specifier);

  const { patterns, findings } = parseSubpathPatterns(map);

  // Every escape a check offers is itself a drift surface, so each is held to the tree it names:
  // an entry the convention already derives is redundant, and one naming no subpath is stale.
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
          import.meta.resolve(consumerSpecifier);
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

    // A `.d.ts` target declares types and nothing else: there is no runtime module to import and no
    // barrel to compare against, so being on disk and published is the whole of its contract.
    if (rawPath.endsWith(".d.ts")) {
      checked++;
      continue;
    }

    if (!/\.tsx?$/.test(rawPath)) {
      const consumerSpecifier = `${packageName}${specifier.slice(1)}`;
      try {
        import.meta.resolve(consumerSpecifier);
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
      const mod = (await import(consumerSpecifier)) as Record<string, unknown>;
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
        import.meta.resolve(consumerSpecifier);
      } catch (err) {
        findings.push(createFailure(`covered by the exports map but unresolvable as ${consumerSpecifier} — ${err}`, { file: relPath }));
      }
    }
  }

  if (checked === 0 && findings.length === 0) return createEmptyScanResult(`\`${packageName}\` resolved no export subpath`, "exports", "verified");

  return checkResult(findings, `${checked} export subpaths resolve, and every barrel, files[] entry and asset is reachable.`);
}
