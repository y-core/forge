import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

import type { CacheControlInit } from "../../http/headers";
import { CacheControl } from "../../http/headers";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { listAssetSecurityHeaders } from "../../security/headers";
import type { SecurityHeadersOptions } from "../../security/types";
import { buildCursors } from "../../ui/assets/build/cursors";
import type { SpawnSync } from "../cli/types";
import { assertIconPrefixOutsideAssets, assertSiteOutsideAssets } from "./config";
import { copyAssets } from "./copy";
import { buildCSS } from "./css";
import { buildFontPacks, buildFontSubsets } from "./font-build";
import { renderFacesModule } from "./font-emit";
import { buildFonts } from "./fonts";
import { buildIconsWith, listIconLinks, resolveIconTarget } from "./icons";
import { buildJS } from "./js";
import { buildMarks } from "./mark-build";
import { assetUrlBase, deployRoot, joinWithinBase, servedPath } from "./paths";
import { rasterizer } from "./peers";
import { buildRastersWith } from "./rasters";
import {
  buildRecordedServiceWorker,
  precacheUrls,
  precacheVersion,
  removeServiceWorker,
  SERVICE_WORKER_FILE,
  serviceWorkerRecordPath,
} from "./service-worker";
import { buildSite } from "./site";
import { spriteExportStem, spriteMetaName } from "./sprite-names";
import { buildSprites, spriteCacheDir } from "./sprites";
import type { AssetsTypesOutcome, BuildOptions, FontPackData, IconsConfig, SiteBuildConfig, SpriteGroupResult } from "./types";
import { siteOutputs } from "./types";
import type { ResolvedConfig } from "./types";

/** Runs every configured build step and writes the generated assets module; `minify` also enables content-hashed filenames. @public */
export async function buildAll(config: ResolvedConfig, opts?: BuildOptions, spawn?: SpawnSync): Promise<void> {
  await buildAllWith(config, opts, spawn, rasterizer);
}

/** {@link buildAll} with the `sharp` loader given, so a run can rasterize without the native peer. @internal */
export async function buildAllWith(
  config: ResolvedConfig,
  opts: BuildOptions | undefined,
  spawn: SpawnSync | undefined,
  loadRasterizer: typeof rasterizer,
): Promise<void> {
  const { publicDir, publicPrefix } = config.paths;
  const shouldHash = opts?.minify ?? false;
  if (config.js.serviceWorker !== null && assetUrlBase(publicPrefix) === "") {
    throw new Error(
      '[forge-assets] js.serviceWorker needs a publicPrefix other than "/", or the asset rule in _headers would give /sw.js the asset CSP, under which it can fetch nothing',
    );
  }
  assertIconPrefixOutsideAssets(publicPrefix, config.icons);
  assertSiteOutsideAssets(config.root, publicDir, publicPrefix, config.site);
  mkdirSync(publicDir, { recursive: true });

  const manifest: Record<string, string> = {};
  let spriteGroups: Record<string, SpriteGroupResult> = {};
  let cursorBakes: Record<string, Record<string, string>> | undefined;

  const minifyOpts = opts?.minify !== undefined ? { minify: opts.minify } : {};

  for (const css of config.css) {
    const mapping = buildCSS(css, { outDir: publicDir, ...minifyOpts, hash: shouldHash }, spawn);
    Object.assign(manifest, mapping);
  }

  copyAssets(config.copy, publicDir);

  await buildRastersWith(config.rasters, publicDir, loadRasterizer);

  if (Object.keys(config.sprites).length > 0) {
    const result = await buildSprites(config.sprites, publicDir, { hash: shouldHash, cacheDir: join(config.root, spriteCacheDir) });
    Object.assign(manifest, result.mapping);
    spriteGroups = result.groups;
  }

  if (config.fonts.downloads.length > 0) {
    await buildFonts(config.fonts, publicDir);
  }

  let packs: FontPackData[] = [];
  if (config.fonts.subsets.length > 0) {
    packs = await buildFontSubsets(config.fonts.subsets, publicDir);
    const dest = join(publicDir, "fonts", "packs.json");
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, `${JSON.stringify(packs, null, 2)}\n`);
  }
  emitFaces(config, packs, (path) => readFileSync(joinWithinBase(publicDir, path)));

  if (config.marks.length > 0) {
    buildMarks(config.marks, config.root, publicDir);
  }

  if (config.icons) {
    await buildIconsWith(config.icons, loadRasterizer);
  }

  if (config.site) {
    buildSite(config.site);
  }

  if (config.cursors) {
    const cssKey = cursorStylesheet(config);
    const cssText = readFileSync(join(publicDir, manifest[cssKey] ?? cssKey), "utf-8");
    cursorBakes = buildCursors(config.cursors, cssText);
  }

  const outputPath = resolve(config.root, opts?.assetsPath ?? DEFAULT_ASSETS_PATH);
  const spec = (): ModuleSpec => ({ manifest, spriteGroups, publicPrefix, icons: config.icons, cursorBakes });
  // esbuild resolves `@assets` while bundling, so the module must exist before `buildJS`.
  await generateAssetsModule(spec(), outputPath);

  const shellAssets = Object.values(manifest);
  const js = await buildJS(config.js.bundles, { outDir: publicDir, ...minifyOpts, hash: shouldHash });
  Object.assign(manifest, js.mapping);

  await generateAssetsModule(spec(), outputPath);

  if (config.js.serviceWorker !== null) {
    const outDir = deployRoot(config.root, publicDir);
    await buildRecordedServiceWorker(config.js.serviceWorker, {
      root: config.root,
      recordPath: serviceWorkerRecordPath(outputPath),
      outDir,
      precache: precacheUrls(publicPrefix, [...shellAssets, ...js.precache]),
      // A single-segment publicDir is the deploy root, where the last build's worker and headers sit.
      version: precacheVersion(publicDir, [join(outDir, SERVICE_WORKER_FILE), join(outDir, HEADERS_FILE)]),
      ...minifyOpts,
    });
  } else {
    removeServiceWorker(deployRoot(config.root, publicDir));
    rmSync(serviceWorkerRecordPath(outputPath), { force: true });
  }

  const hashedOutputs = shouldHash ? listHashedOutputs(manifest, config.js.bundles) : null;
  emitHeaders(config.root, publicDir, publicPrefix, hashedOutputs, config.icons, config.site, config.securityHeaders);
}

function cursorStylesheet(config: ResolvedConfig): string {
  const cssKey = config.cursors?.css ?? config.css[0]?.output;
  if (cssKey === undefined) {
    throw new Error("[forge-assets] cursors bake against a stylesheet's tokens, and none is declared — set cursors.css, or declare a css build");
  }
  return cssKey;
}

function listHashedOutputs(manifest: Record<string, string>, bundles: ResolvedConfig["js"]["bundles"]): string[] {
  const renamed = Object.entries(manifest)
    .filter(([logical, emitted]) => logical !== emitted)
    .map(([, emitted]) => emitted);
  return [...renamed, ...new Set(bundles.map((bundle) => `${bundle.outdir}/chunks/*`))];
}

function emitFaces(config: ResolvedConfig, packs: readonly FontPackData[], sfnt: (path: string) => Uint8Array | undefined): void {
  const emit = config.fonts.emit;
  if (emit === null) return;
  writeGeneratedModule(joinWithinBase(config.root, emit.to), renderFacesModule(packs, sfnt, emit));
}

/** Where the generated assets module is written when no path is stated. @internal */
export const DEFAULT_ASSETS_PATH = ".forge/assets.ts";

/** The first line of a built assets module. @internal */
export const BUILD_HEADER = "// AUTO-GENERATED by @y-core/forge assets build — do not edit.";

/** The opening lines of a types-only assets module, which `readEmittedManifest` detects it by. @internal */
export const TYPES_HEADER = [
  "// AUTO-GENERATED by `forge assets gen types` from assets.config.ts — do not edit.",
  "// TYPES ONLY: paths are unhashed and viewBoxes empty — run `forge assets build all` before serving.",
].join("\n");

interface ModuleSpec {
  manifest: Record<string, string>;
  spriteGroups: Record<string, SpriteGroupResult>;
  publicPrefix: string;
  icons: IconsConfig | null;
  cursorBakes: Record<string, Record<string, string>> | undefined;
  header?: string;
}

function renderAssetsModule(spec: ModuleSpec): string {
  const { manifest, spriteGroups, publicPrefix, icons, cursorBakes, header = BUILD_HEADER } = spec;
  const dataEntries = Object.entries(manifest)
    .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
    .join("\n");

  const hasSprites = Object.keys(spriteGroups).length > 0;

  const imports = [`import { createManifest } from "@y-core/forge/assets";`];
  if (icons) imports.push(`import type { IconLink } from "@y-core/forge/assets";`);
  if (hasSprites) imports.push(`import { createIcon } from "@y-core/forge/ui/core";`);

  let content = `${header}
${imports.join("\n")}

const DATA: Record<string, string> = {
${dataEntries}
};

export const assets = createManifest(DATA, ${JSON.stringify(publicPrefix)});
`;

  if (hasSprites) {
    const groupBlocks = Object.entries(spriteGroups)
      .map(([key, group]) => {
        const constName = spriteMetaName(key);
        const exportName = `${spriteExportStem(key)}Icon`;
        const nameTypeName = `${spriteExportStem(key)}IconName`;
        const metaEntries = Object.entries(group.meta)
          .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
          .join("\n");
        const glyphNames = Object.keys(group.meta).map((k) => (k.startsWith(group.prefix) ? k.slice(group.prefix.length) : k));
        const nameUnion = glyphNames.length > 0 ? glyphNames.map((n) => JSON.stringify(n)).join(" | ") : "never";
        return `const ${constName} = {\n${metaEntries}\n} as const;\n\nexport type ${nameTypeName} = ${nameUnion};\n\nexport const ${exportName} = createIcon(assets.path(${JSON.stringify(group.spriteKey)}), ${constName}, ${JSON.stringify(group.prefix)});`;
      })
      .join("\n\n");

    content += `\n${groupBlocks}\n`;
  }

  if (icons) {
    const linkEntries = listIconLinks(icons)
      .map((link) => `  ${JSON.stringify(link)},`)
      .join("\n");
    content += `\nexport const ICON_LINKS: ReadonlyArray<IconLink> = [\n${linkEntries}\n];\n`;
  }

  if (cursorBakes && Object.keys(cursorBakes).length > 0) {
    const cursorEntries = Object.entries(cursorBakes)
      .map(([cursor, themes]) => {
        const themeEntries = Object.entries(themes)
          .map(([theme, value]) => `    ${JSON.stringify(theme)}: ${JSON.stringify(value)},`)
          .join("\n");
        return `  ${JSON.stringify(cursor)}: {\n${themeEntries}\n  },`;
      })
      .join("\n");
    content += `\nexport const CURSOR_BAKES: Record<string, Record<string, string>> = {\n${cursorEntries}\n};\n`;
  }

  return content;
}

function writeGeneratedModule(outputPath: string, content: string): void {
  if (existsSync(outputPath) && readFileSync(outputPath, "utf-8") === content) return;
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content);
}

async function generateAssetsModule(spec: ModuleSpec, outputPath: string): Promise<void> {
  writeGeneratedModule(outputPath, renderAssetsModule(spec));
}

/** The emitted module with every value blanked — the shape `ASSET_PIPELINE.md` §4b holds the build and types artifacts to. @internal */
export function structuralSignature(module: string): string {
  const lines = module.split("\n");
  let start = 0;
  while (lines[start]?.startsWith("//")) start += 1;
  return lines
    .slice(start)
    .join("\n")
    .replace(/^(\s*"(?:[^"\\]|\\.)*":\s*)"(?:[^"\\]|\\.)*"(,)$/gm, "$1<value>$2");
}

const DATA_OPENING = "const DATA: Record<string, string> = {";

/** Reads an emitted assets module's types-only flag and logical-name mapping, `null` when it has no `DATA` block; an error naming a `DATA` line that reads as no entry. @internal */
export function readEmittedManifest(module: string): Result<{ typesOnly: boolean; data: Record<string, string> | null }, string> {
  const typesOnly = module.startsWith(TYPES_HEADER);
  const start = module.indexOf(DATA_OPENING);
  if (start === -1) return ok({ typesOnly, data: null });

  const bodyStart = start + DATA_OPENING.length;
  const data: Record<string, string> = {};
  for (const line of module.slice(bodyStart, module.indexOf("\n}", bodyStart)).split("\n")) {
    if (line.trim() === "") continue;
    const match = line.match(/^\s*("(?:[^"\\]|\\.)*"):\s*("(?:[^"\\]|\\.)*"),$/);
    if (!match?.[1] || !match[2]) return err(`the \`DATA\` line \`${line.trim()}\` is not an entry the build writes`);
    data[JSON.parse(match[1]) as string] = JSON.parse(match[2]) as string;
  }
  return ok({ typesOnly, data });
}

function keepsExistingBuild(outputPath: string, typesContent: string): boolean {
  if (!existsSync(outputPath)) return false;
  const existing = readFileSync(outputPath, "utf-8");
  // A types artifact is always rewritten, since an unchanged one writes identical bytes.
  const read = readEmittedManifest(existing);
  if (!read.ok || read.data.typesOnly) return false;
  return structuralSignature(existing) === structuralSignature(typesContent);
}

/** Writes the generated assets module from `assets.config.ts` alone, with placeholder values, unless an existing build artifact still fits the config. @public */
export async function generateAssetsTypes(config: ResolvedConfig, opts?: { assetsPath?: string }): Promise<AssetsTypesOutcome> {
  if (config.fonts.emit !== null) {
    const built = await buildFontPacks(config.fonts.subsets);
    emitFaces(config, built.packs, (path) => built.sfnt.get(path));
  }

  const manifest: Record<string, string> = {};

  for (const css of config.css) {
    manifest[css.output] = css.output;
  }

  const spriteGroups: Record<string, SpriteGroupResult> = {};
  for (const [key, group] of Object.entries(config.sprites)) {
    manifest[group.target] = group.target;

    const prefix = group.prefix ?? "icon-";
    const meta: Record<string, string> = {};
    for (const source of group.sources) {
      for (const rawEntry of source.files) {
        const symbolKey = typeof rawEntry === "string" ? basename(rawEntry, ".svg") : rawEntry.key;
        meta[`${prefix}${symbolKey}`] = "";
      }
    }
    spriteGroups[key] = { spriteKey: group.target, meta, prefix };
  }

  for (const bundle of config.js.bundles) {
    const logicalName = `${bundle.outdir}/${basename(bundle.entry, extname(bundle.entry))}.js`;
    manifest[logicalName] = logicalName;
  }

  let cursorBakes: Record<string, Record<string, string>> | undefined;
  const cursors = config.cursors;
  if (cursors) {
    cursorStylesheet(config);
    cursorBakes = {};
    const themes = Object.keys(cursors.themes);
    for (const source of cursors.sources) {
      for (const rawEntry of source.files) {
        const cursorKey = typeof rawEntry === "string" ? rawEntry.replace(/\.svg$/, "") : rawEntry.key;
        const perTheme: Record<string, string> = {};
        for (const theme of themes) perTheme[theme] = "";
        cursorBakes[cursorKey] = perTheme;
      }
    }
  }

  const outputPath = resolve(config.root, opts?.assetsPath ?? DEFAULT_ASSETS_PATH);
  const content = renderAssetsModule({
    manifest,
    spriteGroups,
    publicPrefix: config.paths.publicPrefix,
    icons: config.icons,
    cursorBakes,
    header: TYPES_HEADER,
  });
  if (keepsExistingBuild(outputPath, content)) return "kept-build-artifact";
  writeGeneratedModule(outputPath, content);
  return "written";
}

const HEADERS_FILE = "_headers";

const YEAR = 31536000;
const DAY = 86400;
const WEEK = 604800;

const ICON_CACHE: CacheControlInit = { public: true, maxAge: DAY, staleWhileRevalidate: WEEK };

const MANIFEST_CACHE: CacheControlInit = { public: true, maxAge: 0, mustRevalidate: true };

const HASHED_CACHE: CacheControlInit = { public: true, maxAge: YEAR, immutable: true };

function headerBlock(path: string, lines: readonly string[]): string {
  return `${path}\n${lines.map((line) => `  ${line}\n`).join("")}`;
}

function cacheLine(cache: CacheControlInit): string {
  return `Cache-Control: ${new CacheControl(cache).toString()}`;
}

function emitHeaders(
  root: string,
  publicDir: string,
  publicPrefix: string,
  hashedOutputs: readonly string[] | null,
  icons: IconsConfig | null,
  site: SiteBuildConfig | null,
  securityHeaders: SecurityHeadersOptions,
): void {
  const assetsDir = deployRoot(root, publicDir);
  const headersPath = join(assetsDir, HEADERS_FILE);
  const security = listAssetSecurityHeaders(securityHeaders).map(([name, value]) => `${name}: ${value}`);
  const base = assetUrlBase(publicPrefix);
  // `_headers` comma-joins a header two matching rules set, so under hashing the prefix rule sets no `Cache-Control`:
  // an unhashed file keeps the platform's revalidating default, and only a hashed output's own rule claims `immutable`.
  const blocks = !publicPrefix.startsWith("/")
    ? []
    : hashedOutputs === null
      ? [headerBlock(`${base}/*`, [cacheLine({ noCache: true }), ...security])]
      : [
          ...(security.length > 0 ? [headerBlock(`${base}/*`, security)] : []),
          ...hashedOutputs.map((path) => headerBlock(`${base}/${path}`, [cacheLine(HASHED_CACHE)])),
        ];

  if (icons) {
    for (const output of icons.outputs) {
      const cache = output.kind === "manifest" ? MANIFEST_CACHE : ICON_CACHE;
      blocks.push(headerBlock(resolveIconTarget(icons, output).path, [cacheLine(cache), ...security]));
    }
  }

  if (site) {
    for (const file of siteOutputs) {
      const path = servedPath(assetsDir, site.outDir, file);
      if (path !== null) blocks.push(headerBlock(path, [cacheLine({ noCache: true }), ...security]));
    }
  }

  writeFileSync(headersPath, blocks.join("\n"));
}
