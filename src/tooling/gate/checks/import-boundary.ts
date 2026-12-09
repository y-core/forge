import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { CliError } from "../../cli/errors";
import { featureGraph } from "../../curate/graph";
import type { FeatureGraph, FeatureManifest } from "../../curate/types";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseImports, publishedSubpaths, parseSpecifierPath } from "./namespace-graph-parse";
import { importTargets, readPackageImports, unreadableImports } from "./package-imports";
import { collectFiles, isTestSource, misnamedPathEntry, resolveModuleFile, unresolvedSourceEntries } from "./source-scan";
import { pathAliasTargets, readTsconfigPaths } from "./tsconfig-paths";
import type { ImportBoundaryCheckOptions, ImportRef, PackageImports, TsconfigPaths } from "./types";

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

const isScannedSource = (name: string): boolean => MODULE_EXTENSIONS.some((ext) => name.endsWith(ext)) && !isTestSource(name);

/** Whether `file` is, or lives under, one of the guarded paths. @public */
export function isGuarded(file: string, guarded: readonly string[]): boolean {
  return guarded.some((dir) => file === dir || file.startsWith(`${dir}/`));
}

/** Every published subpath whose target is a guarded module, as a consumer would spell it. @public */
export function listGuardedSubpaths(config: Pick<ImportBoundaryCheckOptions, "packageName" | "exports" | "guarded">): Map<string, string> {
  return new Map([...publishedSubpaths(config.packageName, config.exports)].filter(([, target]) => isGuarded(target, config.guarded)));
}

interface CrossingScope {
  guarded: readonly string[];
  published: Map<string, string>;
  imports: PackageImports;
  aliases: TsconfigPaths;
}

function crossingTargets(root: string, scope: CrossingScope, file: string, specifier: string): string[] {
  const module = parseSpecifierPath(file, specifier);
  if (module !== null) {
    const target = resolveModuleFile(root, module) ?? module;
    return isGuarded(target, scope.guarded) ? [target] : [];
  }
  const mapped = [...importTargets(scope.imports, specifier), ...pathAliasTargets(scope.aliases, specifier)].filter((target) =>
    isGuarded(target, scope.guarded),
  );
  if (mapped.length > 0) return mapped;
  const published = scope.published.get(specifier);
  return published === undefined ? [] : [published];
}

interface FeatureDir {
  feature: string;
  dir: string;
}

function featureDirs(features: FeatureManifest["features"], sources: readonly string[]): FeatureDir[] {
  const walked = sources.map((source) => source.replace(/\/+$/, ""));
  return Object.entries(features).flatMap(([feature, { directories }]) =>
    directories.map((directory) => ({ feature, dir: directory.replace(/\/+$/, "") })).filter(({ dir }) => isGuarded(dir, walked)),
  );
}

function owningFeature(dirs: readonly FeatureDir[], path: string): string | undefined {
  return dirs.find(({ dir }) => isGuarded(path, [dir]))?.feature;
}

function reportGuardedCrossing(file: string, ref: ImportRef, target: string, boundary: string): Finding {
  return createFailure(`import boundary crossed — \`${ref.specifier}\` resolves to \`${target}\``, {
    file,
    line: ref.line,
    detail: [boundary, "move the importing module inside the guarded tree, or drop the import"],
  });
}

interface SliceSource {
  file: string;
  feature: string;
  guardedRule: string | null;
}

function judgeSliceSource(root: string, source: SliceSource, graph: FeatureGraph, dirs: readonly FeatureDir[], scope: CrossingScope): Finding[] {
  const { file, feature, guardedRule } = source;
  const required = graph.closure.get(feature) ?? new Set<string>();
  return parseImports(readFileSync(resolve(root, file), "utf-8")).flatMap((ref) => {
    if (ref.kind === "type") return [];
    return crossingTargets(root, scope, file, ref.specifier).flatMap((target) => {
      const reached = owningFeature(dirs, target);
      if (reached === undefined) return guardedRule === null ? [] : [reportGuardedCrossing(file, ref, target, guardedRule)];
      if (reached === feature || required.has(reached)) return [];
      return [
        createFailure(
          `slice boundary crossed — \`${ref.specifier}\` resolves to \`${target}\`, inside feature \`${reached}\`, which \`${feature}\` does not require`,
          {
            file,
            line: ref.line,
            detail: [
              "a feature's directory may import only the features it requires, directly or through another",
              `add \`${reached}\` to \`${feature}\`'s \`requires\` in the feature manifest, or drop the import`,
            ],
          },
        ),
      ];
    });
  });
}

/** Fails when a source outside the guarded paths, save a named crossing, imports one of their modules at value, or a feature's source imports a feature it does not require. @public */
export function checkImportBoundary(config: ImportBoundaryCheckOptions): CheckResult {
  const sources = config.sources ?? ["src"];
  const crossingReasons = config.crossings ?? new Map<string, string>();
  const crossings = [...crossingReasons.keys()];
  const files = sources.flatMap((dir) => collectFiles(config.root, dir, isScannedSource));
  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "import-boundary");
  const unresolved = unresolvedSourceEntries(config.root, sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  let graph: FeatureGraph | undefined;
  try {
    graph = config.features === undefined ? undefined : featureGraph(config.features);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return createCheckResult([createFailure(error.message)], "");
  }
  const slices = config.features === undefined ? [] : featureDirs(config.features, sources);
  const guarded = [...new Set([...config.guarded, ...slices.map(({ dir }) => dir)])];

  const misconfigured =
    guarded.length === 0
      ? [
          createFailure("`guarded` names no path", {
            detail: ["an import boundary that guards nothing holds nothing, so an empty list fails rather than passing"],
          }),
        ]
      : guarded.flatMap((entry) => misnamedPathEntry(config.root, "guarded", entry, isScannedSource) ?? []);
  for (const [crossing, reason] of crossingReasons)
    if (reason.trim() === "")
      misconfigured.push(
        createFailure(`crossing \`${crossing}\` gives no reason`, {
          detail: ["each crossing maps its path to why it may import a guarded tree at value"],
        }),
      );
  if (misconfigured.length > 0) return createCheckResult(misconfigured, "");
  const aliases = readTsconfigPaths(config.root);
  if (!aliases.ok)
    return createCheckResult(
      [createFailure(aliases.error, { file: "tsconfig.json", detail: ["an alias the gate cannot read may cross a guarded tree unseen"] })],
      "",
    );

  const imports = readPackageImports(config.root);
  if (!imports.ok) return createCheckResult([unreadableImports(imports.error, "cross a guarded tree")], "");

  const scope: CrossingScope = { guarded, published: listGuardedSubpaths({ ...config, guarded }), imports: imports.data, aliases: aliases.data };
  const dirs = guarded.map((dir) => `\`${dir}\``).join(", ");
  const named = crossings.map((crossing) => `\`${crossing}\``).join(", ");
  const boundary = `nothing outside ${dirs}${crossings.length === 0 ? "" : `, or the named crossing(s) ${named},`} may import from inside them at value`;
  const findings: Finding[] = [];
  const judgedFiles = new Set<string>();
  let judged = 0;

  for (const file of files) {
    const feature = owningFeature(slices, file);
    if (graph !== undefined && feature !== undefined) {
      const guardedRule = isGuarded(file, config.guarded) ? null : boundary;
      findings.push(...judgeSliceSource(config.root, { file, feature, guardedRule }, graph, slices, scope));
      continue;
    }
    if (isGuarded(file, guarded)) continue;
    judgedFiles.add(file);
    if (crossings.includes(file)) continue;
    judged++;
    for (const ref of parseImports(readFileSync(resolve(config.root, file), "utf-8"))) {
      // A type import is erased at emit, so it puts nothing in a Worker's bundle. The layering it
      // still represents is `validate-namespace-graph`'s to judge, against a declared edge.
      if (ref.kind === "type") continue;
      for (const target of crossingTargets(config.root, scope, file, ref.specifier))
        findings.push(reportGuardedCrossing(file, ref, target, boundary));
    }
  }

  for (const crossing of crossings) {
    if (judgedFiles.has(crossing)) continue;
    findings.push(
      createFailure(`crossing \`${crossing}\` names no source the walk judges`, {
        detail: [
          "a crossing must be a scanned file outside every guarded path, spelled as the walk reports it — root-relative, with its extension",
        ],
      }),
    );
  }

  const save = crossings.length === 0 ? "" : `, save ${named}`;
  const sliced = graph === undefined ? "" : "; feature sources import only what they require";
  return createCheckResult(findings, `${judged} sources outside ${dirs} import nothing inside them${save}${sliced}`);
}
