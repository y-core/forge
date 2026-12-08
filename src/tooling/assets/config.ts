import { resolve } from "node:path";

import { v } from "../../validation/mod";
import { loadConfigModule } from "../cli/config-module";
import { resolveIconTarget } from "./icons";
import { assetUrlBase } from "./paths";
import type {
  AssetsConfig,
  DefineValue,
  EnvRef,
  FlagRef,
  IconsConfig,
  ResolvedConfig,
  ResolvedJsBundle,
  ResolvedServiceWorkerBuild,
} from "./types";
import { AssetsConfigSchema } from "./types";
import type { LoadConfigOptions } from "./types";

/** Types the default export of a `config/assets.config.ts`. @public */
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

// A remote sprite source is concatenated with its filename rather than joined, so `resolve` would
// fold the scheme's `//` away and turn the URL into a path under the root.
const REMOTE_SOURCE = /^https?:\/\//i;

function resolveSource(root: string, path: string): string {
  return REMOTE_SOURCE.test(path) ? path : resolve(root, path);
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

/** Imports, validates and normalizes the asset config. @public */
export async function loadConfig(options: LoadConfigOptions): Promise<ResolvedConfig> {
  const { root, configPath = "config/assets.config.ts", env: envVars = {} } = options;
  const loaded = await loadConfigModule<unknown>({ root, path: configPath, explicit: options.configPath !== undefined, what: "asset config" });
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

  // A read path resolves against the root, so a run from a subdirectory reads where `--root` says. A
  // written one stays relative: it is the manifest key, and `joinWithinBase` contains it at build time.
  const icons = parsed.icons ?? null;
  const publicPrefix = parsed.paths?.publicPrefix ?? "/assets";
  assertIconPrefixOutsideAssets(publicPrefix, icons);
  const cursors = parsed.cursors ?? null;

  return {
    root,
    paths: {
      sourceDir: resolve(root, parsed.paths?.sourceDir ?? "src/static"),
      publicDir: resolve(root, parsed.paths?.publicDir ?? "public/assets"),
      publicPrefix,
    },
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
    marks: parsed.marks ?? [],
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
    site: parsed.site === undefined ? null : { ...parsed.site, outDir: resolve(root, parsed.site.outDir) },
    securityHeaders: parsed.securityHeaders ?? {},
  };
}
