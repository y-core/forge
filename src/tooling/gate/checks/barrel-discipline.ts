import { existsSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import { createCheckResult, createEmptyScanResult } from "../finding";
import type { CheckResult } from "../types";
import {
  findBarrelEntries,
  findBarrelOwner,
  validateBarrelNames,
  validateBarrelSources,
  validateBarrelStatements,
  validateSharedSymbols,
  validateUnpublishedBarrel,
} from "./barrel-discipline-parse";
import { findBarrelTarget } from "./barrel-parse";
import { resolveModuleResolution } from "./module-resolution";
import { parseImportBindings, resolveSpecifierFiles } from "./namespace-graph-parse";
import { collectFiles, isTestSource, unresolvedSourceEntries } from "./source-scan";
import type { BarrelDisciplineCheckOptions, BarrelImporter, BarrelSurface, ExportsMap, OriginLookup } from "./types";

function publishedBarrels(exports: ExportsMap): Set<string> {
  return new Set(
    Object.entries(exports)
      .filter(([key]) => !key.includes("*"))
      .flatMap(([, entry]) => findBarrelTarget(entry)?.replace(/^\.\//, "") ?? []),
  );
}

function findUnpublishedImporters(
  files: readonly string[],
  barrels: readonly string[],
  surfaces: readonly BarrelSurface[],
  lookup: OriginLookup,
): Map<string, BarrelImporter[]> {
  const importers = new Map<string, BarrelImporter[]>();
  const unpublished = new Set(surfaces.filter((surface) => !surface.published).map((surface) => surface.barrel));
  if (unpublished.size === 0) return importers;
  for (const file of files) {
    if (isTestSource(file)) continue;
    for (const binding of parseImportBindings(lookup.read(file) ?? "")) {
      if (binding.form === "dynamic-prefix") continue;
      for (const target of lookup.resolve(file, binding.specifier)) {
        const owner = findBarrelOwner(target, barrels);
        if (owner === null || !unpublished.has(owner) || file.startsWith(`${posix.dirname(owner)}/`)) continue;
        importers.set(owner, [...(importers.get(owner) ?? []), { file, line: binding.line, target }]);
      }
    }
  }
  return importers;
}

/** Holds every `mod.ts` to its own namespace: it holds only re-exports, re-exports only files it owns, each symbol under one name and through one barrel, and an unpublished one is not skipped. @public */
export function checkBarrelDiscipline(config: BarrelDisciplineCheckOptions): CheckResult {
  const sources = config.sources ?? ["src"];
  const unresolved = unresolvedSourceEntries(config.root, sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");
  const scanned = `\`${sources.join("`, `")}\``;
  const files = sources.flatMap((dir) => collectFiles(config.root, dir, (name) => /\.tsx?$/.test(name)));
  if (files.length === 0) return createEmptyScanResult(`${scanned} matched no source`, "barrel-discipline");
  const barrels = files.filter((file) => posix.basename(file) === "mod.ts").sort();
  if (barrels.length === 0) return createEmptyScanResult(`${scanned} holds no \`mod.ts\` barrel`, "barrel-discipline");

  const resolution = resolveModuleResolution(config.root, config, "hide a barrel's re-export");
  if (!resolution.ok) return createCheckResult([resolution.error], "");

  const cache = new Map<string, string | undefined>();
  const lookup: OriginLookup = {
    read: (file) => {
      if (!cache.has(file)) {
        const full = resolve(config.root, file);
        cache.set(file, existsSync(full) ? readFileSync(full, "utf-8") : undefined);
      }
      return cache.get(file);
    },
    resolve: (file, specifier) => resolveSpecifierFiles(resolution.data, { file, specifier }),
  };

  const published = publishedBarrels(config.exports);
  const surfaces: BarrelSurface[] = barrels.map((barrel) => ({
    barrel,
    published: published.has(barrel),
    entries: findBarrelEntries(barrel, lookup.read(barrel) ?? "", lookup),
  }));
  const importers = findUnpublishedImporters(files, barrels, surfaces, lookup);

  const findings = [
    ...surfaces.flatMap((surface) => [
      ...validateBarrelStatements(surface.barrel, lookup.read(surface.barrel) ?? ""),
      ...validateBarrelSources(surface, barrels),
      ...validateBarrelNames(surface),
    ]),
    ...validateSharedSymbols(surfaces, barrels),
    ...surfaces
      .filter((surface) => !surface.published)
      .flatMap((surface) => validateUnpublishedBarrel(surface.barrel, importers.get(surface.barrel) ?? [])),
  ];
  return createCheckResult(findings, `${barrels.length} barrels — each re-exports only its own namespace, and each symbol once.`);
}
