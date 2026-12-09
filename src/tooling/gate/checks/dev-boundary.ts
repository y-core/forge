import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { listDeployments } from "../../cf/config/environment";
import { DEV_CONDITION, isDevModule } from "../../cf/dev/conditions";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseImports, parseSpecifierPath } from "./namespace-graph-parse";
import { deployPackageTarget, deployTarget, importsCondition, readPackageImports, unreadableImports } from "./package-imports";
import { judgeDevExportShapes, judgeStrictImport, relaxPair } from "./relax-pair";
import { collectFiles, isTestSource, misnamedPathEntry, resolveModuleFile, unresolvedSourceEntries } from "./source-scan";
import { pathAliasTargets, readTsconfigPaths } from "./tsconfig-paths";
import type { DevBoundaryCheckOptions, DevOnlyManifest, PackageImports, TsconfigPaths } from "./types";
import { readWorkerConfig } from "./worker-config";

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

const isScannedSource = (name: string): boolean => MODULE_EXTENSIONS.some((ext) => name.endsWith(ext)) && !isTestSource(name);

/** Whether `file` lives in one of this repository's own dev-only trees. @internal */
export function isDevOnly(file: string, devOnlyDirs: readonly string[]): boolean {
  return devOnlyDirs.some((dir) => file === dir || file.startsWith(`${dir}/`));
}

/** The manifest of an installed dependency, found by walking `node_modules` upward from `root`. @internal */
export function manifestPath(root: string, packageName: string): string | null {
  let current = resolve(root);
  for (;;) {
    const candidate = resolve(current, "node_modules", packageName, "package.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** An installed dependency's `forge.devOnly` declaration with its export map, or `null` when it is not installed, unreadable or declares none. @internal */
export function readDevOnlyManifest(root: string, packageName: string): DevOnlyManifest | null {
  const path = manifestPath(root, packageName);
  if (path === null) return null;
  try {
    const manifest = JSON.parse(readFileSync(path, "utf-8")) as { exports?: DevOnlyManifest["exports"]; forge?: { devOnly?: readonly string[] } };
    const devOnly = manifest.forge?.devOnly;
    return devOnly === undefined ? null : { path, devOnly, exports: manifest.exports ?? {} };
  } catch {
    return null;
  }
}

/** The specifiers a dependency's `forge.devOnly` declaration forbids, as a consumer would spell them. @public */
export function readDevOnlySpecifiers(root: string, packageName: string): readonly string[] | null {
  const manifest = readDevOnlyManifest(root, packageName);
  return manifest === null ? null : manifest.devOnly.map((subpath) => `${packageName}${subpath.slice(1)}`);
}

/** Whether `specifier` is one of the forbidden published ones; a trailing `/*` matches a subtree. @internal */
export function isForbidden(specifier: string, forbidden: readonly string[]): boolean {
  return forbidden.some((entry) => (entry.endsWith("/*") ? specifier.startsWith(entry.slice(0, -1)) : specifier === entry));
}

function judgeMain(config: DevBoundaryCheckOptions): Finding[] {
  const workerConfig = config.workerConfig === undefined ? "wrangler.jsonc" : config.workerConfig;
  if (workerConfig === null) return [];

  const read = readWorkerConfig(config.root, workerConfig, "dev-boundary", [
    "name the Worker config, or pass `workerConfig: null` for a repository that deploys none",
  ]);
  if (!("config" in read)) return [...read.findings];

  return listDeployments(read.config).flatMap(({ prefix, effective, inherited }) => {
    if (inherited.has("main")) return [];
    const main = effective.main;
    if (main === undefined) {
      return [
        createFailure(`\`${prefix}main\` is unstated, and an unstated entry point is one no check can hold to the production/development split`, {
          file: workerConfig,
          detail: ['state "main" as the production entry point'],
        }),
      ];
    }

    const normalized = main.startsWith("./") ? main.slice(2) : main;
    if (!isDevModule(normalized)) return [];
    return [
      createFailure(`\`${prefix}main\` names the development entry \`${normalized}\``, {
        file: workerConfig,
        detail: [
          "a development entry holds code production must not run, so deploying one puts it in the deployed bundle",
          `point \`${prefix}main\` at the production entry, and keep the development one to \`wrangler dev\``,
        ],
      }),
    ];
  });
}

function judgeImportsMap(imports: PackageImports): Finding[] {
  return Object.keys(imports).flatMap((key) => {
    const target = deployTarget(imports, key);
    if (target === null || !isDevModule(target)) return [];
    return [
      createFailure(`\`imports\` entry \`${key}\` deploys the development module \`${target}\``, {
        file: "package.json",
        detail: [
          "the condition the deployed bundle resolves `imports` under picks a `*.dev.ts` module, so every importer of the entry deploys it",
          "point that condition at a module without the suffix, and keep the development one behind the `forge-dev` condition, which only the armed builds set: `forge cf dev`, `forge cf build --dev` and the test harness's `serveWorker({ dev: true })`",
        ],
      }),
    ];
  });
}

function judgeRelaxAlias(imports: PackageImports, alias: string): Finding[] {
  return Object.keys(imports).flatMap((key) => {
    if (key === alias || !importsCondition(imports, key, DEV_CONDITION)) return [];
    return [
      createFailure(`\`imports\` entry \`${key}\` routes \`${DEV_CONDITION}\` through a second relaxation alias`, {
        file: "package.json",
        detail: [
          "the app has one relaxation alias, so what a development build loosens is auditable in one file pair",
          `move the export onto the \`${alias}\` pair and delete this entry`,
        ],
      }),
    ];
  });
}

function resolvedModules(imports: PackageImports, aliases: TsconfigPaths, file: string, specifier: string): string[] {
  const module = parseSpecifierPath(file, specifier) ?? deployTarget(imports, specifier);
  return module === null ? pathAliasTargets(aliases, specifier) : [module];
}

function judgeDevModuleImport(
  config: DevBoundaryCheckOptions,
  modules: readonly string[],
  file: string,
  specifier: string,
  line: number,
): Finding | null {
  const target = modules.map((module) => resolveModuleFile(config.root, module) ?? module).find(isDevModule);
  if (target === undefined) return null;
  return createFailure(`development module imported — \`${specifier}\` resolves to \`${target}\``, {
    file,
    line,
    detail: [
      "a `*.dev.ts` module is reached from the development entry alone; an import makes it reachable from whatever imports this file",
      "import it from a `*.dev.ts` module instead, and keep what production needs in a module without the suffix",
    ],
  });
}

interface DevOnlyScope {
  forbidden: readonly string[];
  imports: PackageImports;
}

function judgeDevOnlyImport(
  config: DevBoundaryCheckOptions,
  modules: readonly string[],
  scope: DevOnlyScope,
  file: string,
  specifier: string,
  line: number,
): Finding | null {
  const devOnly = modules.find((module) => isDevOnly(module, config.devOnlyDirs ?? []));
  const published = deployPackageTarget(scope.imports, specifier) ?? specifier;
  const crossing =
    modules.length === 0
      ? isForbidden(published, scope.forbidden)
        ? published
        : null
      : devOnly === undefined
        ? null
        : (resolveModuleFile(config.root, devOnly) ?? devOnly);
  if (crossing === null) return null;

  return createFailure(`dev-only module imported — \`${specifier}\` resolves to \`${crossing}\``, {
    file,
    line,
    detail: [
      "a dev-only module is not deployable: faking a binding, or relaxing a guard, is something only development code may do",
      "import it from a `*.dev.ts` module, or import the type alone — a type is erased and puts nothing in the bundle",
    ],
  });
}

/** Fails when a production module imports a `*.dev.ts` module, a dev-only one or the relaxation's strict file by path, when `main` is a development module, or when a relaxation's dev export is not typed as its strict twin. @public */
export function checkDevBoundary(config: DevBoundaryCheckOptions): CheckResult {
  const sources = config.sources ?? ["src"];
  const files = sources.flatMap((dir) => collectFiles(config.root, dir, isScannedSource));
  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "dev-boundary");
  const unresolved = unresolvedSourceEntries(config.root, sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");
  const misnamed = (config.devOnlyDirs ?? []).flatMap((dir) => misnamedPathEntry(config.root, "devOnlyDirs", dir, isScannedSource) ?? []);
  if (misnamed.length > 0) return createCheckResult(misnamed, "");

  const aliases = readTsconfigPaths(config.root);
  if (!aliases.ok) {
    return createCheckResult(
      [createFailure(aliases.error, { file: "tsconfig.json", detail: ["an alias the gate cannot read may reach development code unseen"] })],
      "",
    );
  }
  const read = readPackageImports(config.root);
  if (!read.ok) return createCheckResult([unreadableImports(read.error, "reach development code")], "");
  const imports = read.data;
  const pair = config.relaxAlias === undefined ? null : relaxPair(imports, config.relaxAlias);
  const findings: Finding[] = [
    ...judgeMain(config),
    ...judgeImportsMap(imports),
    ...(config.relaxAlias === undefined ? [] : judgeRelaxAlias(imports, config.relaxAlias)),
    ...(pair === null ? [] : judgeDevExportShapes(config.root, pair)),
  ];

  const forbidden = (config.packages ?? []).flatMap((packageName) => {
    const declared = readDevOnlySpecifiers(config.root, packageName);
    if (declared !== null) return declared;
    findings.push(
      createFailure(`\`${packageName}\` declares no \`forge.devOnly\` subpaths`, {
        detail: [
          "the check reads the forbidden list from the installed dependency's manifest, so an unreadable one silently forbids nothing",
          `install \`${packageName}\`, or drop it from \`packages\``,
        ],
      }),
    );
    return [];
  });

  let judged = 0;
  for (const file of files) {
    if (isDevModule(file) || isDevOnly(file, config.devOnlyDirs ?? [])) continue;
    judged++;
    const source = readFileSync(resolve(config.root, file), "utf-8");
    for (const ref of parseImports(source)) {
      const modules = resolvedModules(imports, aliases.data, file, ref.specifier);
      const devModuleFinding = judgeDevModuleImport(config, modules, file, ref.specifier, ref.line);
      if (devModuleFinding !== null) findings.push(devModuleFinding);
      if (ref.kind === "type") continue;
      const strictFinding = pair === null ? null : judgeStrictImport(config.root, pair, file, ref.specifier, ref.line);
      if (strictFinding !== null) findings.push(strictFinding);
      const devOnlyFinding = judgeDevOnlyImport(config, modules, { forbidden, imports }, file, ref.specifier, ref.line);
      if (devOnlyFinding !== null) findings.push(devOnlyFinding);
    }
  }

  return createCheckResult(findings, `${judged} deployable sources reach no development code`);
}
