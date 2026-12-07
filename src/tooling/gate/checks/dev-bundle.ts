import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, posix, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import type { EsbuildBuildOptions, EsbuildModule } from "../../assets/types";
import { listDeployments } from "../../cf/config/environment";
import { DEV_MODULE, WRANGLER_CONDITIONS } from "../../cf/dev/conditions";
import type { WranglerConfig } from "../../cf/types";
import { checkResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { hasEsbuild, importEsbuild } from "./bundle";
import { isForbidden, manifestPath } from "./dev-boundary";
import { maskSourceComments, findLineAtIndex } from "./source-scan";
import type { BundleMetafile, DevBundleCheckConfig } from "./types";
import { readWorkerConfig } from "./worker-config";

/** The worker config keys that change what wrangler bundles, which this check does not reproduce. */
const UNMODELLED = ["alias", "build", "define", "rules"] as const;

/** The compatibility flags under which wrangler resolves a bare Node built-in through a polyfill this check does not reproduce. */
const UNMODELLED_FLAGS = ["nodejs_compat", "nodejs_compat_v2"] as const;

function unmodelledFlags(flags: readonly string[] | undefined, key: string): string[] {
  return UNMODELLED_FLAGS.filter((flag) => flags?.includes(flag)).map((flag) => `\`${key}\` carries \`${flag}\``);
}

/** Every setting in the worker config that changes what wrangler bundles, phrased as the clause a refusal opens with. */
function unmodelledSettings(config: WranglerConfig): string[] {
  return listDeployments(config).flatMap(({ prefix, effective, inherited }) => [
    ...UNMODELLED.filter((key) => effective[key] !== undefined && !inherited.has(key)).map((key) => `\`${prefix}${key}\` is set`),
    ...(inherited.has("compatibility_flags") ? [] : unmodelledFlags(effective.compatibility_flags, `${prefix}compatibility_flags`)),
  ]);
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** esbuild from the project, or from wrangler's own dependency when the project lists none. */
async function loadEsbuild(root: string): Promise<EsbuildModule | null> {
  if (hasEsbuild()) return importEsbuild();
  try {
    const wrangler = createRequire(resolve(root, "package.json")).resolve("wrangler");
    return (await import(pathToFileURL(createRequire(wrangler).resolve("esbuild")).href)) as EsbuildModule;
  } catch {
    return null;
  }
}

/** The esbuild options that bundle `entry` the way wrangler bundles a module Worker under `conditions`. @internal */
export function workerBuildOptions(root: string, entry: string, conditions: readonly string[] = WRANGLER_CONDITIONS) {
  return {
    entryPoints: [resolve(root, entry)],
    absWorkingDir: resolve(root),
    bundle: true,
    format: "esm",
    platform: "neutral",
    conditions: [...conditions],
    mainFields: ["browser", "module", "main"],
    external: ["cloudflare:*", "node:*"],
    // Wrangler's default module rules: these extensions import as text or bytes rather than as code.
    loader: { ".txt": "text", ".html": "text", ".sql": "text", ".bin": "binary", ".wasm": "binary" },
    metafile: true,
    write: false,
    logLevel: "silent",
  } satisfies EsbuildBuildOptions;
}

/** Bundles `entry` with the resolution wrangler applies to a module Worker, and returns the metafile. @public */
export async function bundleWorker(root: string, entry: string, conditions: readonly string[] = WRANGLER_CONDITIONS): Promise<BundleMetafile> {
  const esbuild = await loadEsbuild(root);
  if (esbuild === null) throw new Error("esbuild is not installed, and wrangler's own copy could not be resolved");
  const { metafile } = await esbuild.build(workerBuildOptions(root, entry, conditions));
  if (metafile === undefined) throw new Error("esbuild returned no metafile, though the build asked for one");
  const inputs = Object.fromEntries(Object.entries(metafile.inputs).map(([input, record]) => [input, { imports: importsOf(record) }]));
  return { inputs, outputs: metafile.outputs };
}

function importsOf(record: unknown): { path: string }[] {
  const imports = (record as { imports?: unknown } | null)?.imports;
  if (!Array.isArray(imports)) return [];
  return imports.flatMap((entry) =>
    typeof (entry as { path?: unknown } | null)?.path === "string" ? [{ path: (entry as { path: string }).path }] : [],
  );
}

interface DeclaringManifest {
  exports?: Record<string, string | { import?: string }>;
  forge?: { devOnly?: readonly string[] };
}

function readManifest(path: string): DeclaringManifest | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as DeclaringManifest;
  } catch {
    return null;
  }
}

/** The absolute directories a declaring dependency publishes its dev-only subpaths from. */
function forbiddenDirs(root: string, packageName: string): { dirs: string[]; findings: Finding[] } {
  const path = manifestPath(root, packageName);
  const manifest = path === null ? null : readManifest(path);
  const devOnly = manifest?.forge?.devOnly;
  if (path === null || devOnly === undefined) {
    return {
      dirs: [],
      findings: [
        createFailure(`\`${packageName}\` declares no \`forge.devOnly\` subpaths`, {
          detail: [
            "the check reads the forbidden directories from the installed dependency's manifest, so an unreadable one forbids nothing",
            `install \`${packageName}\`, or drop it from \`packages\``,
          ],
        }),
      ],
    };
  }

  const packageDir = dirname(path);
  const sourceRoot = real(resolve(packageDir, "src"));
  const dirs: string[] = [];
  const findings: Finding[] = [];
  for (const [subpath, target] of Object.entries(manifest?.exports ?? {})) {
    if (!isForbidden(subpath, devOnly)) continue;
    const file = typeof target === "string" ? target : target.import;
    if (file === undefined) continue;
    const dir = real(resolve(packageDir, dirname(file)));
    if (dir === sourceRoot) {
      findings.push(
        createFailure(`\`${packageName}\` publishes the dev-only \`${subpath}\` from its source root`, {
          detail: ["forbidding that directory would forbid the whole package, so the subpath has to live in a directory of its own"],
        }),
      );
      continue;
    }
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  return { dirs, findings };
}

/** The deployed bundle's inputs that contributed bytes, as absolute real paths beside the spelling esbuild reported. */
function bundledInputs(root: string, metafile: BundleMetafile): { reported: string; path: string }[] {
  const seen = new Map<string, string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
      // A tree-shaken module is still listed, with nothing in the output; a `ns:` prefix is no file at all.
      if (bytesInOutput === 0 || /^[a-z][\w-]*:/i.test(input)) continue;
      if (!seen.has(input)) seen.set(input, real(resolve(root, input)));
    }
  }
  return [...seen].map(([reported, path]) => ({ reported, path }));
}

/** A finding for every bundled input that is development code, naming the entry that reaches it. */
function devInputs(inputs: readonly { reported: string; path: string }[], forbidden: readonly string[], main: string): Finding[] {
  return inputs.flatMap(({ reported, path }) => {
    const inDevOnly = forbidden.some((dir) => path === dir || path.startsWith(`${dir}/`));
    if (!inDevOnly && !DEV_MODULE.test(path)) return [];
    return [
      createFailure(`development code in the deployed bundle — \`${reported}\``, {
        file: reported,
        detail: [
          `\`${main}\` reaches it, so every deployment ships it`,
          "find the import that pulls it in and move the development part into a `*.dev.ts` module",
        ],
      }),
    ];
  });
}

const SECRETS_STORE = ".forge/secrets";
const SECRETS_FIXTURES = /^secrets\.fixtures(?:\.[cm]?[jt]sx?)?$/;
const SCRIPT_INPUT = /\.[cm]?[jt]sx?$/;

/** Whether Worker code may never reach a module path: a `secrets.fixtures` module, or one under `src/tooling/`. @internal */
export function isSecretsBoundaryTarget(path: string): boolean {
  const normalized = `/${path.split(sep).join("/")}`;
  return SECRETS_FIXTURES.test(posix.basename(normalized)) || normalized.includes("/src/tooling/");
}

/** The 1-indexed lines outside comments on which `source` names the dev secrets store `.forge/secrets`. @internal */
export function secretsStoreLines(source: string): number[] {
  const code = maskSourceComments(source);
  const lines: number[] = [];
  for (let at = code.indexOf(SECRETS_STORE); at !== -1; at = code.indexOf(SECRETS_STORE, at + SECRETS_STORE.length))
    lines.push(findLineAtIndex(code, at));
  return [...new Set(lines)];
}

function importersOf(metafile: BundleMetafile, reported: string): string[] {
  return Object.entries(metafile.inputs)
    .filter(([, { imports }]) => imports.some((entry) => entry.path === reported))
    .map(([importer]) => importer);
}

function readScript(path: string): string | undefined {
  if (!SCRIPT_INPUT.test(path)) return undefined;
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
}

function boundaryImports(metafile: BundleMetafile, reported: string, main: string): Finding[] {
  const importers = importersOf(metafile, reported);
  return (importers.length > 0 ? importers : [main]).map((importer) =>
    createFailure(`\`${importer}\` brings \`${reported}\` into the deployed bundle`, {
      file: importer,
      rule: "forge-secrets-dev-boundary",
      detail: ["secret fixtures and tooling are for tests and the CLI; Worker code reads secrets only from its env bindings"],
    }),
  );
}

function storeMentions(reported: string, path: string): Finding[] {
  const source = readScript(path);
  return (source === undefined ? [] : secretsStoreLines(source)).map((line) =>
    createFailure(`\`${reported}\` names \`${SECRETS_STORE}\` in the deployed bundle`, {
      file: reported,
      line,
      rule: "forge-secrets-dev-boundary",
      detail: ["the dev secrets store is read by forge's tooling only; Worker code reads secrets from its env bindings"],
    }),
  );
}

/** A finding for every bundled fixtures or tooling module, naming its importer, and for every bundled line naming `.forge/secrets`. */
function secretsBoundary(inputs: readonly { reported: string; path: string }[], metafile: BundleMetafile, main: string): Finding[] {
  return inputs.flatMap(({ reported, path }) => [
    ...(isSecretsBoundaryTarget(reported) ? boundaryImports(metafile, reported, main) : []),
    ...storeMentions(reported, path),
  ]);
}

/** Fails when the bundle of any deployment's `main` contains a `*.dev.ts` module, one from a dev-only directory a dependency publishes, a secrets fixtures or tooling module, or a line naming `.forge/secrets`. @public */
export async function checkDevBundle(config: DevBundleCheckConfig): Promise<CheckResult> {
  const workerConfig = config.workerConfig ?? "wrangler.jsonc";
  const read = readWorkerConfig(config.root, workerConfig, "dev-bundle");
  if (!("config" in read)) return read;

  const unmodelled = unmodelledSettings(read.config);
  if (unmodelled.length > 0) {
    return checkResult(
      unmodelled.map((setting) =>
        createFailure(`${setting}, and the dev-bundle check does not model it`, {
          file: workerConfig,
          detail: ["the check bundles `main` itself, so a bundle wrangler shapes differently is one it would judge wrongly"],
        }),
      ),
      "",
    );
  }

  const mains = [...new Set(listDeployments(read.config).flatMap((deployment) => deployment.effective.main ?? []))];
  if (mains.length === 0) {
    return checkResult(
      [createFailure("`main` is unstated in every deployment, so there is no deployed bundle to judge", { file: workerConfig })],
      "",
    );
  }
  const findings: Finding[] = [];

  const forbidden: string[] = [];
  for (const packageName of config.packages ?? []) {
    const declared = forbiddenDirs(config.root, packageName);
    forbidden.push(...declared.dirs);
    findings.push(...declared.findings);
  }

  const bundled: string[] = [];
  let unbundled = false;
  for (const main of mains) {
    let metafile: BundleMetafile;
    try {
      metafile = await (config.bundler ?? bundleWorker)(config.root, main);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      findings.push(createFailure(`\`${main}\` did not bundle: ${message}`, { file: workerConfig }));
      unbundled = true;
      continue;
    }
    const inputs = bundledInputs(config.root, metafile);
    findings.push(...devInputs(inputs, forbidden, main), ...secretsBoundary(inputs, metafile, main));
    bundled.push(`${main} bundles ${inputs.length} modules`);
  }

  return checkResult(findings, unbundled ? "" : `${bundled.join("; ")}, none of them development code`);
}
