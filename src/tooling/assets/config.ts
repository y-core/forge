import { resolve } from "node:path";

import { v } from "../../validation/mod";
import { configExportName, loadConfigModule } from "../cli/config-module";
import { resolveIconTarget } from "./icons";
import { assetUrlBase, deployRoot, servedPath } from "./paths";
import { isRemoteSource } from "./remote-source";
import type {
  AssetsConfig,
  DefineValue,
  EnvRef,
  FlagRef,
  IconsConfig,
  ResolvedConfig,
  ResolvedJsBundle,
  ResolvedServiceWorkerBuild,
  SiteBuildConfig,
} from "./types";
import { AssetsConfigSchema, siteOutputs } from "./types";
import type { LoadConfigOptions } from "./types";

/** Types the `assetsConfig` export of a `config/assets.config.ts`. @public */
export function defineAssetsConfig(config: AssetsConfig): AssetsConfig {
  return config;
}

/** Defers a bundle define to the named build-environment variable. @public */
export function createBuildEnvRef(name: string): EnvRef {
  return { __env: name };
}

/** Defers a bundle define to the named build-environment variable, coerced to a boolean. @public */
export function createBuildFlagRef(name: string): FlagRef {
  return { __flag: name };
}

/** Resolves a define against `source` into the JavaScript literal esbuild substitutes. @internal */
export function resolveDefine(value: DefineValue, source: Record<string, string | undefined>): string {
  if (value !== null && typeof value === "object") {
    if ("__flag" in value) return JSON.stringify(source[value.__flag] === "true" || source[value.__flag] === "1");
    if ("__env" in value) {
      const raw = source[value.__env];
      return raw === undefined ? "undefined" : JSON.stringify(raw);
    }
  }
  return JSON.stringify(value);
}

function resolveSource(root: string, path: string): string {
  return isRemoteSource(path) ? path : resolve(root, path);
}

/** Throws when an icon is served under the asset prefix, where `_headers` would give it two rules and comma-join every header. @internal */
export function assertIconPrefixOutsideAssets(publicPrefix: string, icons: IconsConfig | null): void {
  if (icons === null) return;
  const assetsBase = `${assetUrlBase(publicPrefix)}/`;
  const overlapping = icons.outputs.map((output) => resolveIconTarget(icons, output).path).find((path) => path.startsWith(assetsBase));
  if (overlapping === undefined) return;
  throw new Error(
    `[forge-assets] icon ${JSON.stringify(overlapping)} (icons.publicPrefix ${JSON.stringify(icons.publicPrefix ?? "")}) is inside paths.publicPrefix ${JSON.stringify(publicPrefix)} — ` +
      'move the icons out of the asset prefix, which covers every path when it is "/", or each icon matches two _headers rules and every security header is sent twice.',
  );
}

/** Throws when a site file is served under the asset prefix, where `_headers` would give it two rules and comma-join every header. @internal */
export function assertSiteOutsideAssets(root: string, publicDir: string, publicPrefix: string, site: SiteBuildConfig | null): void {
  if (site === null) return;
  const assetsBase = `${assetUrlBase(publicPrefix)}/`;
  const assetsDir = deployRoot(root, publicDir);
  const overlapping = siteOutputs
    .map((file) => servedPath(assetsDir, site.outDir, file))
    .find((path): path is string => path !== null && path.startsWith(assetsBase));
  if (overlapping === undefined) return;
  throw new Error(
    `[forge-assets] site file ${JSON.stringify(overlapping)} (site.outDir ${JSON.stringify(site.outDir)}) is inside paths.publicPrefix ${JSON.stringify(publicPrefix)} — ` +
      'move the site outDir out of the asset prefix, which covers every path when it is "/", or each site file matches two _headers rules and every security header is sent twice.',
  );
}

/** Where the asset pipeline looks for its config when `--config` names none. @internal */
export const DEFAULT_ASSETS_CONFIG = "config/assets.config.ts";

/** Imports, validates and normalizes the asset config. @public */
export async function loadConfig(options: LoadConfigOptions): Promise<ResolvedConfig> {
  const { root, configPath = DEFAULT_ASSETS_CONFIG, env: envVars = {} } = options;
  const loaded = await loadConfigModule<unknown>({
    root,
    path: configPath,
    explicit: options.configPath !== undefined,
    what: "asset config",
    exportName: configExportName(defineAssetsConfig.name),
  });
  if (loaded === undefined) throw new Error(`No asset config at \`${configPath}\` — create it, or pass --config to name one elsewhere.`);
  const parsed = v.parse(AssetsConfigSchema, loaded.value);

  const resolveEntry = <Built extends { entry: string; define?: Record<string, DefineValue> | undefined }>(built: Built) => {
    const { define: rawDefine, ...rest } = built;
    const entry = resolve(root, built.entry);
    if (!rawDefine) return { ...rest, entry };
    return { ...rest, entry, define: Object.fromEntries(Object.entries(rawDefine).map(([k, val]) => [k, resolveDefine(val, envVars)])) };
  };
  const bundles: ResolvedJsBundle[] = (parsed.js?.bundles ?? []).map(resolveEntry);
  const serviceWorker: ResolvedServiceWorkerBuild | null = parsed.js?.serviceWorker === undefined ? null : resolveEntry(parsed.js.serviceWorker);

  const icons = parsed.icons ?? null;
  const publicPrefix = parsed.paths?.publicPrefix ?? "/assets";
  assertIconPrefixOutsideAssets(publicPrefix, icons);
  const publicDir = resolve(root, parsed.paths?.publicDir ?? "public/assets");
  const site = parsed.site === undefined ? null : { ...parsed.site, outDir: resolve(root, parsed.site.outDir) };
  assertSiteOutsideAssets(root, publicDir, publicPrefix, site);
  const cursors = parsed.cursors ?? null;

  return {
    root,
    paths: { sourceDir: resolve(root, parsed.paths?.sourceDir ?? "src/static"), publicDir, publicPrefix },
    js: { bundles, serviceWorker },
    css: (parsed.css ?? []).map((build) => ({ ...build, input: resolve(root, build.input) })),
    copy: (parsed.copy ?? []).map((entry) => ({ ...entry, from: resolve(root, entry.from) })),
    rasters: (parsed.rasters ?? []).map((entry) => ({ ...entry, from: resolve(root, entry.from) })),
    sprites: Object.fromEntries(
      Object.entries(parsed.sprites ?? {}).map(([key, group]) => [
        key,
        { ...group, sources: group.sources.map((source) => ({ ...source, path: resolveSource(root, source.path) })) },
      ]),
    ),
    fonts: {
      downloads: parsed.fonts?.downloads ?? [],
      subsets: (parsed.fonts?.subsets ?? []).map((subset) => ({ ...subset, from: resolve(root, subset.from) })),
      emit: parsed.fonts?.emit ?? null,
    },
    marks: (parsed.marks ?? []).map((mark) => ({ ...mark, from: resolve(root, mark.from) })),
    icons: icons === null ? null : { ...icons, src: resolve(root, icons.src), outDir: resolve(root, icons.outDir) },
    cursors:
      cursors === null
        ? null
        : {
            ...cursors,
            sources: cursors.sources.map((source) => ({
              ...source,
              path: resolve(root, source.path),
              template: { ...source.template, path: resolve(root, source.template.path) },
            })),
          },
    site,
    securityHeaders: parsed.securityHeaders ?? {},
  };
}
