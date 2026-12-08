import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseImports, publishedSubpaths, resolveSpecifier } from "./namespace-graph-parse";
import { importTargets, readPackageImports } from "./package-imports";
import { isTestSource, resolveModuleFile, resolveSources, unresolvedSourceEntries } from "./source-scan";
import { NO_PATH_ALIASES, pathAliasTargets, readTsconfigPaths } from "./tsconfig-paths";
import type { PackageImports, SsrBoundaryCheckConfig, TsconfigPaths } from "./types";

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

type SsrBoundaryConfig = Pick<SsrBoundaryCheckConfig, "clientDirs" | "entryPoints" | "packageName" | "exports">;

const SCANNED = (name: string): boolean => MODULE_EXTENSIONS.some((ext) => name.endsWith(ext)) && !isTestSource(name);

function isClientOwned(file: string, clientDirs: readonly string[]): boolean {
  return clientDirs.some((dir) => file === dir || file.startsWith(`${dir}/`));
}

/** Why `file` may not import from the client directory, or `null` when it may. @public */
export function explainBoundaryViolation(file: string, config: Pick<SsrBoundaryCheckConfig, "clientDirs" | "entryPoints">): string | null {
  const base = file.slice(file.lastIndexOf("/") + 1);
  if (isClientOwned(file, config.clientDirs)) return null;
  // A `.tsx` file renders markup, so it runs in the Worker by definition — no entry-point exemption
  // reaches it, which is what stops a component quietly gaining a browser import.
  if (file.endsWith(".tsx")) return "a `.tsx` file renders on the server, so it may never import the browser runtime";
  if (config.entryPoints.includes(base)) return null;
  return `only ${config.entryPoints.map((name) => `\`${name}\``).join(" / ")} may import the browser runtime from outside ${config.clientDirs.map((dir) => `\`${dir}\``).join(" / ")}`;
}

/** Every published subpath that reaches the browser runtime, as a consumer would spell it. @public */
export function listClientSubpaths(config: SsrBoundaryConfig): Map<string, string> {
  return new Map(
    [...publishedSubpaths(config.packageName, config.exports)].filter(
      ([, target]) => isClientOwned(target, config.clientDirs) || config.entryPoints.includes(target.slice(target.lastIndexOf("/") + 1)),
    ),
  );
}

/** Judges one file's imports against the boundary. @public */
export function validateSsrBoundary(
  file: string,
  source: string,
  config: SsrBoundaryConfig,
  imports: PackageImports = {},
  aliases: TsconfigPaths = NO_PATH_ALIASES,
): Finding[] {
  const reason = explainBoundaryViolation(file, config);
  if (reason === null) return [];

  const published = listClientSubpaths(config);
  const crossings = parseImports(source).flatMap((ref) => {
    // Type-only imports are erased at emit, so they cannot drag browser code into a Worker bundle.
    if (ref.kind === "type") return [];
    const target = resolveSpecifier(file, ref.specifier);
    // A self-import by package name resolves to nothing relative, so the published subpath list is
    // the only thing that can tell it from a third party's.
    const mapped = [...importTargets(imports, ref.specifier), ...pathAliasTargets(aliases, ref.specifier)].some((path) =>
      isClientOwned(path, config.clientDirs),
    );
    if (target === null) return mapped || published.has(ref.specifier) ? [`line ${ref.line}: \`${ref.specifier}\``] : [];
    if (!isClientOwned(target, config.clientDirs)) return [];
    return [`line ${ref.line}: \`${ref.specifier}\``];
  });

  if (crossings.length === 0) return [];
  return [createFailure("SSR boundary crossed", { file, detail: [reason, ...crossings] })];
}

/** Walks the configured sources and reports every file that imports the browser runtime it may not. @public */
export function checkSsrBoundary(config: SsrBoundaryCheckConfig): CheckResult {
  const files = resolveSources(config.root, config.sources, SCANNED);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no source`, "ssr-boundary");
  const unresolved = unresolvedSourceEntries(config.root, config.sources);
  if (unresolved.length > 0) return checkResult(unresolved, "");

  const aliases = readTsconfigPaths(config.root);
  if (!aliases.ok)
    return checkResult(
      [createFailure(aliases.error, { file: "tsconfig.json", detail: ["an alias the gate cannot read may reach the browser runtime unseen"] })],
      "",
    );

  const graph = buildImportGraph(files, config, readPackageImports(config.root), aliases.data);
  const towardRuntime = traceBrowserReach(graph, config.clientDirs);
  const findings = files.flatMap((file) => judgeReach(file, graph.get(file) ?? [], config, towardRuntime));

  return checkResult(findings, `${files.length} files respect the ${config.clientDirs.join(", ")} boundary`);
}

interface ImportEdge {
  line: number;
  specifier: string;
  targets: string[];
}

function moduleFileOf(root: string, path: string): string {
  if (MODULE_EXTENSIONS.some((ext) => path.endsWith(ext)) && existsSync(resolve(root, path))) return path;
  return resolveModuleFile(root, path.replace(/\.(?:js|tsx?)$/, "")) ?? path;
}

// Every value import of every module the scanned files load, followed to the end of the chain:
// a module outside `sources` still carries the runtime into whatever loads it.
function buildImportGraph(
  files: readonly string[],
  config: SsrBoundaryConfig & { root: string },
  imports: PackageImports,
  aliases: TsconfigPaths,
): Map<string, ImportEdge[]> {
  const published = publishedSubpaths(config.packageName, config.exports);
  const graph = new Map<string, ImportEdge[]>();
  const pending = [...files];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (graph.has(file) || isClientOwned(file, config.clientDirs) || !existsSync(resolve(config.root, file))) continue;
    const edges = parseImports(readFileSync(resolve(config.root, file), "utf-8")).flatMap((ref) => {
      if (ref.kind === "type") return [];
      const relative = resolveSpecifier(file, ref.specifier);
      const mapped = relative === null ? [...importTargets(imports, ref.specifier), ...pathAliasTargets(aliases, ref.specifier)] : [relative];
      const self = published.get(ref.specifier);
      const raw = mapped.length === 0 && self !== undefined ? [self] : mapped;
      return raw.length === 0 ? [] : [{ line: ref.line, specifier: ref.specifier, targets: raw.map((path) => moduleFileOf(config.root, path)) }];
    });
    graph.set(file, edges);
    pending.push(...edges.flatMap((edge) => edge.targets));
  }
  return graph;
}

// Each module that loads the browser runtime, mapped to the next module on its way there.
function traceBrowserReach(graph: ReadonlyMap<string, ImportEdge[]>, clientDirs: readonly string[]): Map<string, string> {
  const importers = new Map<string, string[]>();
  for (const [file, edges] of graph)
    for (const target of edges.flatMap((edge) => edge.targets)) importers.set(target, [...(importers.get(target) ?? []), file]);

  const towardRuntime = new Map<string, string>();
  const frontier = [...importers.keys()].filter((target) => isClientOwned(target, clientDirs));
  for (let target = frontier.shift(); target !== undefined; target = frontier.shift()) {
    for (const importer of importers.get(target) ?? []) {
      if (towardRuntime.has(importer) || isClientOwned(importer, clientDirs)) continue;
      towardRuntime.set(importer, target);
      frontier.push(importer);
    }
  }
  return towardRuntime;
}

function chainFrom(start: string, towardRuntime: ReadonlyMap<string, string>): string[] {
  const chain = [start];
  for (let next = towardRuntime.get(start); next !== undefined; next = towardRuntime.get(next)) chain.push(next);
  return chain;
}

function judgeReach(file: string, edges: readonly ImportEdge[], config: SsrBoundaryConfig, towardRuntime: ReadonlyMap<string, string>): Finding[] {
  const reason = explainBoundaryViolation(file, config);
  if (reason === null) return [];

  const crossings = edges.flatMap((edge) => {
    if (edge.targets.some((target) => isClientOwned(target, config.clientDirs))) return [`line ${edge.line}: \`${edge.specifier}\``];
    const carrier = edge.targets.find((target) => towardRuntime.has(target));
    if (carrier === undefined) return [];
    const chain = chainFrom(carrier, towardRuntime).map((step) => `\`${step}\``);
    return [`line ${edge.line}: \`${edge.specifier}\` loads the browser runtime through ${chain.join(" → ")}`];
  });

  if (crossings.length === 0) return [];
  return [createFailure("SSR boundary crossed", { file, detail: [reason, ...crossings] })];
}
