import { sanitizeRedirectPath } from "../../http/redirect-path";
import type { SecurityHeadersOptions } from "../../security/types";
import { SITE_FILES } from "../../site/robots";
import { SiteConfigSchema } from "../../site/types";
import { v } from "../../validation/mod";
import { describeBundleKeyCollisions } from "./bundle-keys";
import { isRemoteSource } from "./remote-source";
import { findSpriteNameCollisions } from "./sprite-names";

/** A deferred read of a build-environment variable, resolved when a bundle's defines are resolved. @internal */
export type EnvRef = { readonly __env: string };
/** A deferred read of a build-environment variable coerced to a boolean. @internal */
export type FlagRef = { readonly __flag: string };
/** A constant substituted into a JS bundle at build time. @public */
export type DefineValue = string | number | boolean | null | EnvRef | FlagRef;

const DefineValueSchema = v.union([
  v.string(),
  v.number(),
  v.boolean(),
  v.null_(),
  v.object({ __env: v.string() }),
  v.object({ __flag: v.string() }),
]);

// A bundle's `chunks/` is cleared before it is written, so its output directory has to be one of this
// group's own beneath the asset root — never the root itself, and never a path that leaves it.
const JsOutdirSchema = v.pipe(
  v.string(),
  v.regex(
    /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/,
    "not a bundle outdir — one or more path segments below the asset root, and never `.`, `..` or absolute",
  ),
);

const JsBundleSchema = v.object({
  entry: v.string(),
  outdir: JsOutdirSchema,
  splitting: v.optional(v.boolean()),
  format: v.optional(v.picklist(["esm", "cjs", "iife"] as const)),
  minify: v.optional(v.boolean()),
  define: v.optional(v.record(v.string(), DefineValueSchema)),
  conditions: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
  precache: v.optional(v.union([v.literal(false), v.picklist(["shell", "all"] as const)])),
});

const JsBundlesSchema = v.pipe(
  v.array(JsBundleSchema),
  v.check(
    (bundles) => describeBundleKeyCollisions(bundles) === null,
    (issue) => describeBundleKeyCollisions(issue.input) ?? "",
  ),
);

const ServiceWorkerSchema = v.object({
  entry: v.string(),
  minify: v.optional(v.boolean()),
  define: v.optional(v.record(v.string(), DefineValueSchema)),
  conditions: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
});

const IconOutputSchema = v.union([
  v.object({ kind: v.literal("svg"), file: v.string(), root: v.optional(v.boolean()) }),
  v.object({
    kind: v.literal("png"),
    file: v.string(),
    size: v.number(),
    manifest: v.optional(v.boolean()),
    rel: v.optional(v.string()),
    root: v.optional(v.boolean()),
  }),
  v.object({ kind: v.literal("ico"), file: v.string(), sizes: v.array(v.number()), root: v.optional(v.boolean()) }),
  v.object({ kind: v.literal("manifest"), file: v.string(), root: v.optional(v.boolean()) }),
]);

// An icon color is interpolated into a `<style>` block and into the manifest, so a value carrying
// `}` or `<` would close the element and continue as markup the browser executes.
const CssColorSchema = v.pipe(
  v.string(),
  v.regex(
    /^(#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]+|(?:rgb|rgba|hsl|hsla)\([0-9.,%/\s+-]*\))$/,
    "not a CSS color — a hex value, a color keyword, or an rgb()/hsl() function",
  ),
);

// A browser navigates to `action` with the shared content, so a value that resolves off-origin
// would hand whatever the user shared to another host.
const ShareTargetActionSchema = v.pipe(
  v.string(),
  v.check(
    (action) => action !== "" && sanitizeRedirectPath(action, "") === action,
    "not a same-origin path — one leading slash, and no scheme, host or control character",
  ),
);

const ShareParamNameSchema = v.optional(v.pipe(v.string(), v.minLength(1)));

const ShareTargetSchema = v.pipe(
  v.object({
    action: ShareTargetActionSchema,
    method: v.optional(v.picklist(["GET", "POST"]), "GET"),
    enctype: v.optional(v.picklist(["application/x-www-form-urlencoded", "multipart/form-data"])),
    params: v.object({ title: ShareParamNameSchema, text: ShareParamNameSchema, url: ShareParamNameSchema }),
  }),
  v.check((target) => target.enctype === undefined || target.method === "POST", "a share target enctype needs method POST"),
  v.check(
    (target) => [target.params.title, target.params.text, target.params.url].some((name) => name !== undefined),
    "a share target needs at least one of params title, text or url",
  ),
);

const IconsConfigSchema = v.object({
  src: v.string(),
  outDir: v.string(),
  publicPrefix: v.optional(v.string()),
  lightColor: CssColorSchema,
  darkColor: v.optional(CssColorSchema),
  app: v.optional(v.object({ name: v.string(), shortName: v.string(), backgroundColor: v.string(), shareTarget: v.optional(ShareTargetSchema) })),
  outputs: v.array(IconOutputSchema),
});

const RasterEntrySchema = v.pipe(
  v.object({ from: v.string(), to: v.string(), width: v.optional(v.number()), height: v.optional(v.number()) }),
  v.check((e) => e.width !== undefined || e.height !== undefined, "raster entry needs width or height"),
);

const CssBuildSchema = v.object({ tool: v.literal("tailwindcss"), input: v.string(), output: v.string() });

const CopyEntrySchema = v.object({ from: v.string(), to: v.string() });

const SpriteFileEntrySchema = v.union([v.string(), v.object({ key: v.string(), file: v.string(), sha256: v.optional(v.string()) })]);

// A remote source is a supply-chain edge into the deploy directory, so each of its files pins the
// bytes it expects; a local one reads from the repository, where the review already happened.
const SpriteSourceSchema = v.pipe(
  v.object({ path: v.string(), files: v.array(SpriteFileEntrySchema) }),
  v.check(
    (source) => !isRemoteSource(source.path) || source.files.every((file) => typeof file !== "string" && file.sha256 !== undefined),
    "a remote sprite source needs a { key, file, sha256 } entry for every file",
  ),
);

const SpriteGroupSchema = v.object({
  target: v.pipe(v.string(), v.endsWith(".svg", "a sprite target is an `.svg` file")),
  sources: v.array(SpriteSourceSchema),
  prefix: v.optional(v.string()),
});

const SpriteKeySchema = v.pipe(
  v.string(),
  v.regex(/^[A-Za-z]/, "a sprite group key names the generated module's exports, so it starts with an ASCII letter"),
);

const SpritesSchema = v.pipe(
  v.record(SpriteKeySchema, SpriteGroupSchema),
  v.check(
    (sprites) => findSpriteNameCollisions(Object.keys(sprites)).length === 0,
    (issue) =>
      `sprite group keys ${findSpriteNameCollisions(Object.keys(issue.input))
        .map(([a, b]) => `"${a}" and "${b}"`)
        .join(", ")} generate the same export name`,
  ),
);

const TemplateRefSchema = v.object({ path: v.string(), file: v.string() });

const CursorSourceSchema = v.object({ path: v.string(), files: v.array(SpriteFileEntrySchema), template: TemplateRefSchema });

const CursorsConfigSchema = v.object({
  css: v.optional(v.string()),
  themes: v.record(v.string(), v.string()),
  sources: v.array(CursorSourceSchema),
  vars: v.optional(v.record(v.string(), v.union([v.string(), v.record(v.string(), v.string())]))),
});

const FontDownloadSchema = v.object({ url: v.string(), to: v.string(), sha256: v.string() });

const FontSubsetSchema = v.object({
  family: v.string(),
  from: v.string(),
  to: v.string(),
  covering: v.string(),
  weight: v.optional(v.number()),
  style: v.optional(v.picklist(["normal", "italic", "oblique"])),
  stretch: v.optional(v.number()),
});

// An emitted export name is interpolated into TypeScript source rather than quoted into it, so it
// is held to an identifier here — anything else would be a config that writes a syntax error.
const EmittedNameSchema = v.pipe(v.string(), v.regex(/^[A-Za-z_$][A-Za-z0-9_$]*$/, "not a TypeScript identifier"));

const FontEmitSchema = v.object({
  to: v.string(),
  faces: v.record(v.string(), v.record(v.string(), v.string())),
  defaults: v.object({ regular: v.string(), bold: v.string() }),
  exports: v.optional(v.object({ fonts: EmittedNameSchema, defaults: EmittedNameSchema })),
});

const MarkBuildSchema = v.object({ from: v.string(), to: v.string() });

const ABSOLUTE_PATH = /^\/(?:$|(?:(?!\.{1,2}(?:\/|$))[^/\s\p{Cc}]+(?:\/|$))+$)/u;

function isHttpsOrigin(value: string): boolean {
  return value.startsWith("https://") && URL.canParse(value) && new URL(value).origin === value.replace(/\/$/, "");
}

const PublicPrefixSchema = v.pipe(
  v.string(),
  v.check(
    (prefix) => ABSOLUTE_PATH.test(prefix) || isHttpsOrigin(prefix),
    (issue) =>
      `paths.publicPrefix ${JSON.stringify(issue.input)} is neither an absolute path such as "/assets", with no empty, "." or ".." segment and no whitespace or control character, nor an https:// origin such as "https://cdn.example.com", with no path`,
  ),
);

const PathsConfigSchema = v.object({
  sourceDir: v.optional(v.string()),
  publicDir: v.optional(v.string()),
  /** The URL prefix of every asset: an absolute path of this deploy, or the `https://` origin of a CDN, for which the build writes no asset `_headers` rule. */
  publicPrefix: v.optional(PublicPrefixSchema),
});

const SiteBuildConfigSchema = v.object({ outDir: v.string(), config: SiteConfigSchema });

/** The files a configured `site` block writes into its `outDir`. @public */
export const siteOutputs: readonly string[] = SITE_FILES.map((file) => file.slice(1));

/** The schema `loadConfig` validates `assets.config.ts`'s `assetsConfig` export against. @public */
export const AssetsConfigSchema = v.object({
  paths: v.optional(PathsConfigSchema),
  js: v.optional(v.object({ bundles: v.optional(JsBundlesSchema), serviceWorker: v.optional(ServiceWorkerSchema) })),
  css: v.optional(v.array(CssBuildSchema)),
  copy: v.optional(v.array(CopyEntrySchema)),
  rasters: v.optional(v.array(RasterEntrySchema)),
  sprites: v.optional(SpritesSchema),
  fonts: v.optional(
    v.object({
      downloads: v.optional(v.array(FontDownloadSchema)),
      subsets: v.optional(v.array(FontSubsetSchema)),
      emit: v.optional(FontEmitSchema),
    }),
  ),
  marks: v.optional(v.array(MarkBuildSchema)),
  icons: v.optional(IconsConfigSchema),
  cursors: v.optional(CursorsConfigSchema),
  site: v.optional(SiteBuildConfigSchema),
  securityHeaders: v.optional(
    v.custom<SecurityHeadersOptions>(
      (x) => typeof x === "object" && x !== null,
      "securityHeaders must be the SecurityHeadersOptions the app passes its middleware",
    ),
  ),
});

/** One esbuild entry, written under `outdir` in the asset tree. @public */
export type JsBundle = v.InferOutput<typeof JsBundleSchema>;
/** A `JsBundle` whose defines have been resolved to JavaScript source literals. @public */
export type ResolvedJsBundle = Omit<JsBundle, "define"> & { define?: Record<string, string> };
/** The service-worker bundle, built to `/sw.js` at the deploy root with the client build's app shell to precache. @public */
export type ServiceWorkerBuild = v.InferOutput<typeof ServiceWorkerSchema>;
/** A `ServiceWorkerBuild` whose defines have been resolved to JavaScript source literals. @public */
export type ResolvedServiceWorkerBuild = Omit<ServiceWorkerBuild, "define"> & { define?: Record<string, string> };
/** What a build read for its service worker and wrote, every path relative to the root and every digest SHA-256 hex. @internal */
export const ServiceWorkerRecordSchema = v.object({
  entry: v.string(),
  worker: v.string(),
  sha256: v.string(),
  minify: v.boolean(),
  options: v.string(),
  inputs: v.pipe(
    v.record(v.string(), v.string()),
    v.check((inputs) => !Array.isArray(inputs) && Object.keys(inputs).length > 0, "a record names at least the entry as an input"),
  ),
  resolution: v.pipe(
    v.record(v.string(), v.string()),
    v.check((files) => !Array.isArray(files), "resolution maps each path to its digest"),
  ),
});
/** The record `buildAll` writes beside the generated assets module, which the gate holds the built worker to. @internal */
export type ServiceWorkerRecord = v.InferOutput<typeof ServiceWorkerRecordSchema>;
/** What one `buildJS` run wrote: the logical-to-emitted entry mapping, and the files a service worker precaches as the shell. @public */
export interface JsBuildResult {
  mapping: Record<string, string>;
  /** Each entry output not opted out with `precache: false`, plus every chunk it statically imports, and under `precache: "all"` every chunk it reaches through `import()` too, relative to the asset root. */
  precache: string[];
}
/** What decides how one bundle builds, and so which bundles can share an esbuild run. @internal */
export type JsBuildShape = {
  format: NonNullable<ResolvedJsBundle["format"]>;
  splitting: boolean;
  define: ResolvedJsBundle["define"];
  conditions: ResolvedJsBundle["conditions"];
  minify: boolean;
};

/** One Tailwind stylesheet, compiled from `input` to `output` in the asset tree. @public */
export type CssBuild = v.InferOutput<typeof CssBuildSchema>;
/** A file copied into the asset tree as it is; a directory is refused. @public */
export type CopyEntry = v.InferOutput<typeof CopyEntrySchema>;
/** One SVG-to-PNG rasterization; the unset dimension is derived from the source's intrinsic ratio. @public */
export type RasterEntry = v.InferOutput<typeof RasterEntrySchema>;
/** One sprite source file, as a bare filename whose symbol key is its basename or an explicit key/file pair. @internal */
export type SpriteFileEntry = v.InferOutput<typeof SpriteFileEntrySchema>;
/** A local directory or a remote URL prefix, and the SVG files a sprite takes from it. @public */
export type SpriteSource = v.InferOutput<typeof SpriteSourceSchema>;
/** One sprite sheet: where it is written, the sources its symbols come from, and their id prefix. @public */
export type SpriteGroup = v.InferOutput<typeof SpriteGroupSchema>;
/** Every sprite sheet, keyed by the name the generated module exposes it under. @public */
export type Sprites = Record<string, SpriteGroup>;
/** A font file fetched into the asset tree and checked against its pinned digest. @public */
export type FontDownload = v.InferOutput<typeof FontDownloadSchema>;
/** Which built faces a document embeds, under which names, and where the module saying so is written. @public */
export type FontEmit = v.InferOutput<typeof FontEmitSchema>;
/** Where sources are read, where built assets are written, and the URL prefix they are served under. @public */
export type PathsConfig = v.InferOutput<typeof PathsConfigSchema>;
/** One favicon, touch icon or manifest icon rendered from the icon source. @public */
export type IconOutput = v.InferOutput<typeof IconOutputSchema>;
/** The icon source and every output rendered from it, written outside the hashed asset tree. @public */
export type IconsConfig = v.InferOutput<typeof IconsConfigSchema>;
/** A directory, the cursor SVGs read from it, and the template each is baked through. @public */
export type CursorSource = v.InferOutput<typeof CursorSourceSchema>;
/** The cursor sources, the themes each is baked in, and the stylesheet whose tokens they read. @public */
export type CursorsConfig = v.InferOutput<typeof CursorsConfigSchema>;
/** Where the generated `robots.txt` and `sitemap.xml` are written, and the site config they render from. @public */
export type SiteBuildConfig = v.InferOutput<typeof SiteBuildConfigSchema>;
/** What `assets.config.ts` exports by default, before `loadConfig` resolves its paths. @public */
export type AssetsConfig = v.InferInput<typeof AssetsConfigSchema>;

/** `PathsConfig` with the source and public directories made absolute. @public */
export interface ResolvedPaths {
  sourceDir: string;
  publicDir: string;
  publicPrefix: string;
}

/** An `AssetsConfig` after `loadConfig`: defaults filled and every read path resolved against the root. @public */
export interface ResolvedConfig {
  /** The application root every path below was resolved against. */
  root: string;
  paths: ResolvedPaths;
  js: { bundles: ResolvedJsBundle[]; serviceWorker: ResolvedServiceWorkerBuild | null };
  css: CssBuild[];
  copy: CopyEntry[];
  rasters: RasterEntry[];
  sprites: Sprites;
  fonts: { downloads: FontDownload[]; subsets: FontSubset[]; emit: FontEmit | null };
  marks: MarkBuild[];
  icons: IconsConfig | null;
  cursors: CursorsConfig | null;
  site: SiteBuildConfig | null;
  /** The app's middleware options, which every `_headers` block derives its security headers from. */
  securityHeaders: SecurityHeadersOptions;
}

/** What `loadConfig` needs to find and normalize a config file. @public */
export interface LoadConfigOptions {
  root: string;
  configPath?: string;
  env?: Record<string, string | undefined>;
}

/** How `buildAll` builds: `minify` also content-hashes, and `assetsPath` is where the generated module goes. @public */
export interface BuildOptions {
  minify?: boolean;
  assetsPath?: string;
}

/** What `generateAssetsTypes` did to the module on disk. @public */
export type AssetsTypesOutcome = "written" | "kept-build-artifact";

/** One built sprite sheet: its manifest key, its symbol-id-to-viewBox map, and its symbol id prefix. @public */
export interface SpriteGroupResult {
  spriteKey: string;
  meta: Record<string, string>;
  prefix: string;
}

/** A sprite build's logical-to-emitted path mappings, plus one result per sprite group. @public */
export interface SpriteBuildResult {
  mapping: Record<string, string>;
  groups: Record<string, SpriteGroupResult>;
}

/** A map from build key to the content hash last emitted for it. @public */
export type BuildState = Record<string, string>;

/** A font reduced to the code points a document sets, and where the subsetter's module lives. @public */
export interface SubsetRequest {
  sfnt: Uint8Array;
  codePoints: Iterable<number>;
  /** Path to `harfbuzz-subset.wasm`, defaulting to the one `harfbuzzjs` ships. */
  wasm?: string | undefined;
}

/** What one built face ships beside its bytes. @public */
export interface FontMetricsData {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  /** The face's own bounding box in font units, as `head` declares it: xMin, yMin, xMax, yMax. */
  bbox: readonly [number, number, number, number];
  /** Advance per 1000 units of the em, keyed by code point as a string. */
  advances: Record<string, number>;
  /** The glyph id the subset assigned each code point, which `Identity-H` addresses. */
  glyphs: Record<string, number>;
  /** Pair adjustments per 1000 units, keyed `"<left>,<right>"` by code point. */
  kerning: Record<string, number>;
}

/** One face the asset pipeline subsets, declared by the text it must be able to set. @public */
export interface FontSubset {
  family: string;
  /** The sfnt to subset, relative to the project root. */
  from: string;
  /** Where the subset face is written, relative to `publicDir`. */
  to: string;
  /** Every character the face must cover; the code-point set is derived from it. */
  covering: string;
  weight?: number | undefined;
  style?: "normal" | "italic" | "oblique" | undefined;
  stretch?: number | undefined;
}

/** One mark the asset pipeline converts: the SVG it reads, and where the artifact is written. @public */
export interface MarkBuild {
  /** The SVG to convert, relative to the project root. */
  from: string;
  /** Where the converted artifact is written, relative to `publicDir`. */
  to: string;
}

/** The artifact a subset writes beside its bytes, which `render/pdf/fonts` reads as a pack. @public */
export interface FontPackData {
  family: string;
  faces: {
    /** What the file's `/BaseFont` is written as, read off the built face's own `name` table. */
    postScriptName: string;
    weight: number;
    style: "normal" | "italic" | "oblique";
    stretch: number;
    sfnt: string;
    metrics: FontMetricsData;
  }[];
}

/** How a stylesheet's `@import "tailwindcss"` scopes automatic source detection. @internal */
export type CssRootMode = "none" | "auto" | "explicit";

/** One `@source` directive, as Tailwind's `compile` resolved it. @internal */
export interface CssSourceDeclaration {
  /** Directory of the stylesheet that declared it, absolute. */
  base: string;
  /** The path or glob as written, relative to `base`. */
  pattern: string;
  /** Whether it is an `@source not` exclusion. */
  negated: boolean;
}

/** What a stylesheet tells Tailwind to scan, and every stylesheet compiled to say so. @internal */
export interface CssDeclaration {
  root: CssRootMode;
  sources: readonly CssSourceDeclaration[];
  /** Absolute paths, the entry first. */
  stylesheets: readonly string[];
}

/** One esbuild loader a build names, out of the set esbuild accepts. @internal */
export type EsbuildLoader = "binary" | "css" | "js" | "json" | "jsx" | "text" | "ts" | "tsx";

/** One output esbuild reports in a metafile, the inputs that contributed bytes to it, and the outputs it reaches. @internal */
export interface EsbuildMetafileOutput {
  inputs: Record<string, { bytesInOutput: number }>;
  imports: { path: string; kind: string }[];
  entryPoint?: string | undefined;
  cssBundle?: string | undefined;
}

/** The part of an esbuild metafile forge's builds and bundle checks read. @internal */
export interface EsbuildMetafile {
  inputs: Record<string, unknown>;
  outputs: Record<string, EsbuildMetafileOutput>;
}

/** The plugin hooks the service worker's precache module is served through. @internal */
export interface EsbuildPluginBuild {
  onResolve(options: { filter: RegExp }, callback: () => { path: string; namespace: string }): void;
  onLoad(options: { filter: RegExp; namespace: string }, callback: () => { contents: string; loader: EsbuildLoader }): void;
}

/** An esbuild plugin, as the service worker build declares one. @internal */
export interface EsbuildPlugin {
  name: string;
  setup(build: EsbuildPluginBuild): void;
}

/** The esbuild options forge's builds and bundle checks set. @internal */
export interface EsbuildBuildOptions {
  absWorkingDir?: string;
  banner?: Record<string, string>;
  bundle?: boolean;
  chunkNames?: string;
  conditions?: string[];
  define?: Record<string, string>;
  entryNames?: string;
  entryPoints?: string[];
  external?: string[];
  format?: "esm" | "cjs" | "iife";
  jsx?: "automatic";
  jsxImportSource?: string;
  loader?: Record<string, EsbuildLoader>;
  logLevel?: "silent";
  mainFields?: string[];
  metafile?: boolean;
  minify?: boolean;
  outdir?: string;
  outfile?: string;
  packages?: "external";
  platform?: "browser" | "node" | "neutral";
  plugins?: EsbuildPlugin[];
  splitting?: boolean;
  stdin?: { contents: string; resolveDir: string; loader: EsbuildLoader; sourcefile: string };
  write?: boolean;
}

/** The part of an esbuild build result forge reads: the metafile, and each output's text when nothing was written. @internal */
export interface EsbuildBuildResult {
  metafile?: EsbuildMetafile | undefined;
  outputFiles?: { text: string }[] | undefined;
}

/** The surface of the optional `esbuild` peer forge's builds and bundle checks call. @internal */
export interface EsbuildModule {
  build(options: EsbuildBuildOptions): Promise<EsbuildBuildResult>;
}

/** One `sharp` pipeline, resized and encoded to a PNG. @internal */
export interface SharpPipeline {
  resize(width: number, height: number): SharpPipeline;
  resize(options: { width?: number; height?: number }): SharpPipeline;
  png(): SharpPipeline;
  toBuffer(): Promise<Uint8Array>;
  toFile(path: string): Promise<unknown>;
}

/** The default export of the optional `sharp` peer, which opens an SVG as a pipeline. @internal */
export type SharpRasterizer = (input: Uint8Array, options: { density: number }) => SharpPipeline;

/** A HarfBuzz face, read for its em size and its raw tables. @internal */
export interface HarfbuzzFace {
  readonly upem: number;
  referenceTable(tag: string): Uint8Array | undefined;
}

/** A HarfBuzz font, read for its vertical extents, its cmap and its advances. @internal */
export interface HarfbuzzFont {
  readonly face: HarfbuzzFace;
  hExtents(): { ascender: number; descender: number };
  nominalGlyph(codePoint: number): number | undefined;
  glyphHAdvance(glyph: number): number;
}

/** A HarfBuzz buffer, filled with a run of text and read back as glyph positions. @internal */
export interface HarfbuzzBuffer {
  addText(text: string): void;
  guessSegmentProperties(): void;
  getGlyphPositions(): { xAdvance: number }[];
}

/** The surface of the optional `harfbuzzjs` peer the font build calls. @internal */
export interface HarfbuzzModule<Blob = unknown, Face extends HarfbuzzFace = HarfbuzzFace> {
  Blob: new (data: Uint8Array) => Blob;
  Face: new (blob: Blob, index: number) => Face;
  Font: new (face: Face) => HarfbuzzFont;
  Buffer: new () => HarfbuzzBuffer;
  shape(font: HarfbuzzFont, buffer: HarfbuzzBuffer): void;
}
