import { existsSync, readFileSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { findWranglerConfig, WRANGLER_CONFIG_NAMES } from "../../cf/config/locate";
import { decodeWranglerSource } from "../../cf/config/parse";
import { stripJsonc } from "../../cli/jsonc";
import { captureStreams } from "../../cli/proc";
import { PLAYWRIGHT_PROBE_VAR } from "../../playwright/probe";
import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { programPatterns } from "./config-files";
import { resolveModuleResolution } from "./module-resolution";
import { findSpecifierPrefixFiles, parseImportBindings, parseModuleUrls, resolveSpecifierFiles } from "./namespace-graph-parse";
import { readPackageSelf } from "./package-imports";
import {
  findManifestEntries,
  findModuleUrlFile,
  findProbeFailureReason,
  findReachableFiles,
  findScriptEntries,
  findTsconfigEntries,
  parsePlaywrightProbeAnswer,
  validateReachableFiles,
} from "./reachable-files-parse";
import { createSuppressionReader, isTestSource, listFiles, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { EntryPoint, ModuleResolution, PlaywrightProbeRequest, ReachableFilesCheckOptions } from "./types";

const MODULE_FILE = /\.[cm]?[jt]sx?$/;

const isDeadCodeAllowed = createSuppressionReader("dead-code-allow");

const MARKER_RULE = "unreachable-file";

const DEFAULT_PLAYWRIGHT_CONFIGS = ["playwright.config.ts"];

const playwrightProbeBin = fileURLToPath(new URL("playwright-probe-bin.ts", import.meta.url));

const PLAYWRIGHT_PROBE_TIMEOUT_MS = 60_000;

const PLAYWRIGHT_PROBE_MAX_BUFFER = 64 * 1024 * 1024;

const TSCONFIG = /^tsconfig.*\.json$/;

const isTsconfig = (name: string): boolean => TSCONFIG.test(name);

function withInheritedPatterns(root: string, file: string, tsconfig: unknown): unknown {
  if (typeof tsconfig !== "object" || tsconfig === null || "include" in tsconfig || "files" in tsconfig) return tsconfig;
  const path = resolve(root, file);
  const patterns = programPatterns(path);
  if (patterns === undefined) return tsconfig;
  const fromConfig = (pattern: string): string => relative(dirname(path), resolve(patterns.dir, pattern));
  return { files: patterns.files.map(fromConfig), include: patterns.include.map(fromConfig) };
}

const isAppMarker = (name: string): boolean => name === "package.json" || WRANGLER_CONFIG_NAMES.some((config) => config === name);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unreadable(file: string, reason: string): Finding {
  return createFailure(`\`${file}\` could not be read for its entry points — ${reason}`, {
    file,
    detail: ["a module only it declares would be reported as unreachable"],
  });
}

function readDeclaration<T>(root: string, file: string, decode: (text: string) => T, findings: Finding[]): T | undefined {
  try {
    return decode(readFileSync(resolve(root, file), "utf-8"));
  } catch (error) {
    findings.push(unreadable(file, errorMessage(error)));
    return undefined;
  }
}

function wranglerMains(tree: unknown): string[] {
  if (typeof tree !== "object" || tree === null) return [];
  const { main, env } = tree as { main?: unknown; env?: unknown };
  const named = typeof env === "object" && env !== null ? Object.values(env).map((scope) => (scope as { main?: unknown } | null)?.main) : [];
  return [main, ...named].filter((path): path is string => typeof path === "string");
}

function resolveAppRootEntries(
  config: ReachableFilesCheckOptions,
  resolution: ModuleResolution,
  dir: string,
  files: ReadonlySet<string>,
  findings: Finding[],
): EntryPoint[] {
  const { root } = config;
  const entries: EntryPoint[] = [];
  const at = (name: string): string => posix.join(dir, name);
  const keep = (paths: readonly string[], kind: EntryPoint["kind"], declaredIn: string): void => {
    for (const file of new Set(paths)) if (files.has(file)) entries.push({ file, kind, declaredIn });
  };

  if (existsSync(resolve(root, at("package.json")))) {
    const manifest = readDeclaration(root, at("package.json"), (text): unknown => JSON.parse(text), findings);
    entries.push(...findManifestEntries(dir, manifest, files));
    const scripts = (manifest as { scripts?: unknown } | undefined)?.scripts;
    if (typeof scripts === "object" && scripts !== null) entries.push(...findScriptEntries(dir, scripts as Record<string, unknown>, files));
  }

  const wrangler = findWranglerConfig(resolve(root, dir), undefined);
  if (wrangler !== null) {
    const file = at(wrangler);
    if (wrangler.endsWith(".toml")) findings.push(unreadable(file, "a TOML config, which forge does not read"));
    else {
      const tree = readDeclaration(root, file, (text) => decodeWranglerSource(text, file), findings);
      keep(
        wranglerMains(tree).map((main) => posix.normalize(posix.join(dir, main))),
        "worker-main",
        file,
      );
    }
  }

  const lintConfig = at(".oxlintrc.json");
  if (existsSync(resolve(root, lintConfig))) {
    const lint = readDeclaration(root, lintConfig, (text): unknown => JSON.parse(stripJsonc(text)), findings);
    const plugins = (lint as { jsPlugins?: unknown } | undefined)?.jsPlugins;
    const specifiers = Array.isArray(plugins) ? plugins.filter((plugin): plugin is string => typeof plugin === "string") : [];
    keep(
      specifiers.flatMap((specifier) => resolveSpecifierFiles(resolution, { file: lintConfig, specifier })),
      "lint-plugin",
      lintConfig,
    );
  }

  keep(
    (config.appModules ?? []).map((module) => posix.join(dir, module)),
    "app-module",
    dir || ".",
  );
  return entries;
}

function resolvePlaywrightEntries(config: ReachableFilesCheckOptions, files: ReadonlySet<string>, findings: Finding[]): EntryPoint[] {
  const entries: EntryPoint[] = [];
  const root = resolve(config.root);
  for (const file of config.playwrightConfigs ?? DEFAULT_PLAYWRIGHT_CONFIGS) {
    if (!existsSync(resolve(root, file))) continue;
    const request: PlaywrightProbeRequest = { root, configFile: file, files: [...files] };
    const run = captureStreams(process.execPath, [playwrightProbeBin], {
      cwd: root,
      env: { ...process.env, [PLAYWRIGHT_PROBE_VAR]: "1" },
      input: JSON.stringify(request),
      timeoutMs: PLAYWRIGHT_PROBE_TIMEOUT_MS,
      maxBuffer: PLAYWRIGHT_PROBE_MAX_BUFFER,
    });
    const answer = parsePlaywrightProbeAnswer(run.stdout);
    if (!answer.ok) findings.push(unreadable(file, findProbeFailureReason(run.stderr, run.code, run.exited)));
    else if (answer.data.ok) entries.push(...answer.data.data);
    else findings.push(unreadable(file, answer.data.error));
  }
  return entries;
}

/** Every entry point declared under `config.root`, with a finding for each declaration that could not be read. @internal */
export async function resolveEntryPoints(
  config: ReachableFilesCheckOptions,
  resolution: ModuleResolution,
  files: ReadonlySet<string>,
): Promise<{ entries: EntryPoint[]; findings: Finding[] }> {
  const { root, sources } = config;
  const findings: Finding[] = [];
  const declarations = resolveSources(root, sources, (name) => isAppMarker(name) || isTsconfig(name));
  const appMarkers = declarations.filter((file) => isAppMarker(posix.basename(file)));
  const appRoots = [...new Set(["", ...appMarkers.map((file) => posix.dirname(file))])].sort();
  const entries = appRoots.flatMap((dir) => resolveAppRootEntries(config, resolution, dir, files, findings));

  for (const directory of config.loadedDirectories ?? []) {
    for (const file of files) {
      if (file.startsWith(`${directory}/`) && !isTestSource(file)) entries.push({ file, kind: "loaded-directory", declaredIn: directory });
    }
  }

  if (config.listEntries !== undefined) {
    try {
      for (const file of config.listEntries()) if (files.has(file)) entries.push({ file, kind: "listed", declaredIn: "listEntries" });
    } catch (error) {
      findings.push(createFailure(`\`listEntries\` failed — ${errorMessage(error)}; the files it declares would be reported as unreachable`));
    }
  }

  for (const file of files) if (isTestSource(file)) entries.push({ file, kind: "test-source", declaredIn: file });

  entries.push(...resolvePlaywrightEntries(config, files, findings));

  const nested = declarations.filter((file) => isTsconfig(posix.basename(file)));
  const tsconfigs = [...new Set([...listFiles(resolve(root), isTsconfig), ...nested])].sort();
  for (const file of tsconfigs) {
    const tsconfig = readDeclaration(root, file, (text): unknown => JSON.parse(stripJsonc(text)), findings);
    entries.push(...findTsconfigEntries(file, withInheritedPatterns(root, file, tsconfig), files));
  }

  return { entries, findings };
}

/** Reads the modules a file loads, from `sources` or from disk, memoised. @internal */
export function createEdgeReader(
  resolution: ModuleResolution,
  sources: ReadonlyMap<string, string>,
  fileList: readonly string[],
): (file: string) => readonly string[] {
  const listed = new Set(fileList);
  const memo = new Map<string, readonly string[]>();
  const readSource = (file: string): string | undefined => {
    const known = sources.get(file);
    if (known !== undefined || !MODULE_FILE.test(file)) return known;
    const abs = resolve(resolution.root, file);
    return existsSync(abs) ? readFileSync(abs, "utf-8") : undefined;
  };
  return (file) => {
    const cached = memo.get(file);
    if (cached !== undefined) return cached;
    const source = readSource(file);
    const targets =
      source === undefined
        ? []
        : [
            ...parseImportBindings(source).flatMap((binding) => {
              const site = { file, specifier: binding.specifier };
              return binding.form === "dynamic-prefix"
                ? findSpecifierPrefixFiles(resolution, site, fileList)
                : resolveSpecifierFiles(resolution, site);
            }),
            ...parseModuleUrls(source).flatMap(({ specifier }) => findModuleUrlFile({ file, specifier }, listed) ?? []),
          ];
    const edges = [...new Set(targets)].filter((target) => target !== file);
    memo.set(file, edges);
    return edges;
  };
}

/** Fails every module under `sources` that no declared entry point reaches, and every stale `dead-code-allow: unreachable-file` marker. @public */
export async function checkReachableFiles(config: ReachableFilesCheckOptions): Promise<CheckResult> {
  const files = resolveSources(config.root, config.sources, (name) => MODULE_FILE.test(name));
  if (files.length === 0) return createEmptyScanResult("`sources` matched no module", "reachable-files");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const self = readPackageSelf(config.root);
  const resolution = resolveModuleResolution(
    config.root,
    { ...(self.name === undefined ? {} : { packageName: self.name }), ...(self.exports === undefined ? {} : { exports: self.exports }) },
    "hide the import that reaches a module",
  );
  if (!resolution.ok) return createCheckResult([resolution.error], "");

  const judged = new Set(files);
  const declared = await resolveEntryPoints(config, resolution.data, judged);
  const sources = new Map(files.map((file) => [file, readFileSync(resolve(config.root, file), "utf-8")]));
  const marked = files.filter((file) => isDeadCodeAllowed((sources.get(file) ?? "").split("\n", 1), 1, MARKER_RULE));
  const edges = createEdgeReader(resolution.data, sources, files);
  const entries = [...new Set(declared.entries.map((entry) => entry.file))];

  const findings = validateReachableFiles({ judged: files, entries, marked, edges });
  const reached = [...findReachableFiles([...entries, ...marked], edges)].filter((file) => judged.has(file)).length;
  return createCheckResult(
    [...declared.findings, ...findings],
    `${reached} of ${files.length} source files reached from ${entries.length} entry points`,
  );
}
