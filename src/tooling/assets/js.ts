import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";

import { bundleKey, describeBundleKeyCollisions } from "./bundle-keys";
import { joinWithinBase } from "./paths";
import { bundler } from "./peers";
import type { EsbuildBuildOptions, EsbuildMetafile, JsBuildResult, JsBuildShape, ResolvedJsBundle } from "./types";

/** The shape `bundle` builds with, its own settings over the run's `minify`. @internal */
export function jsBuildShape(bundle: ResolvedJsBundle, minify: boolean | undefined): JsBuildShape {
  return {
    format: bundle.format ?? "esm",
    splitting: bundle.splitting ?? false,
    define: bundle.define,
    conditions: bundle.conditions,
    minify: bundle.minify ?? minify ?? false,
  };
}

/** The esbuild options every browser bundle and the service worker are built with, placement aside. @internal */
export function jsBuildOptions(shape: JsBuildShape): EsbuildBuildOptions {
  return {
    bundle: true,
    splitting: shape.splitting,
    format: shape.format,
    minify: shape.minify,
    platform: "browser",
    jsx: "automatic",
    jsxImportSource: "@y-core/forge/render/jsx",
    ...(shape.define !== undefined ? { define: shape.define } : {}),
    ...(shape.conditions !== undefined ? { conditions: shape.conditions } : {}),
  };
}

// esbuild names a hashed entry `[name]-[hash]`, its hash eight base32 characters, so `app-admin` is a sibling and not `app` hashed.
const ESBUILD_HASH = /^[A-Z0-9]{8}$/;

function ownsOutput(name: string, stems: ReadonlySet<string>): boolean {
  const stem = basename(name, extname(name));
  return stems.has(stem) || [...stems].some((own) => stem.startsWith(`${own}-`) && ESBUILD_HASH.test(stem.slice(own.length + 1)));
}

/** Every output reachable from `roots` through static imports, and through dynamic ones too when `lazy`, roots and CSS bundles included. @internal */
export function outputClosure(outputs: EsbuildMetafile["outputs"], roots: Iterable<string>, lazy: boolean): Set<string> {
  const reached = new Set<string>();
  const pending = [...roots];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    const meta = outputs[path];
    if (meta === undefined || reached.has(path)) continue;
    reached.add(path);
    pending.push(
      ...meta.imports
        .filter((imported) => imported.kind === "import-statement" || (lazy && imported.kind === "dynamic-import"))
        .map((imported) => imported.path),
    );
    if (meta.cssBundle !== undefined) pending.push(meta.cssBundle);
  }
  return reached;
}

/** Bundles JavaScript entries with esbuild and writes them to `opts.outDir`, answering the entry mapping and the shell a service worker precaches. */
export async function buildJS(bundles: ResolvedJsBundle[], opts: { outDir: string; minify?: boolean; hash?: boolean }): Promise<JsBuildResult> {
  if (bundles.length === 0) return { mapping: {}, precache: [] };

  const shouldHash = opts.hash ?? false;
  const absPublicDir = resolve(opts.outDir);

  const byOutdir = new Map<string, ResolvedJsBundle[]>();
  for (const bundle of bundles) {
    const key = joinWithinBase(absPublicDir, bundle.outdir);
    // The schema rejects this too. Repeated here because the clean below is destructive and a
    // programmatic caller reaches this function without passing through the schema at all.
    if (key === absPublicDir) {
      throw new Error(`buildJS: outdir ${JSON.stringify(bundle.outdir)} resolves to the asset root, which this would clean before writing into it`);
    }
    const group = byOutdir.get(key) ?? [];
    group.push(bundle);
    byOutdir.set(key, group);
  }

  const collisions = describeBundleKeyCollisions(bundles);
  if (collisions !== null) throw new Error(`buildJS: ${collisions}`);

  const esbuild = await bundler("js.bundles");
  const mapping: Record<string, string> = {};
  const precache: string[] = [];

  for (const [outdir, group] of byOutdir) {
    // Only this group's own outputs, so a sibling writing into the same directory survives.
    const stems = new Set(group.map((bundle) => basename(bundle.entry, extname(bundle.entry))));
    for (const entry of existsSync(outdir) ? readdirSync(outdir, { withFileTypes: true }) : []) {
      if (entry.isFile() && !entry.name.startsWith(".") && ownsOutput(entry.name, stems)) {
        rmSync(join(outdir, entry.name));
      }
    }
    rmSync(join(outdir, "chunks"), { recursive: true, force: true });
    mkdirSync(outdir, { recursive: true });

    const bySubKey = new Map<string, { options: JsBuildShape; bundles: ResolvedJsBundle[] }>();
    for (const bundle of group) {
      const options = jsBuildShape(bundle, opts.minify);
      const subKey = JSON.stringify([options.format, options.splitting, options.define ?? {}, options.conditions ?? null, options.minify]);
      const sub = bySubKey.get(subKey) ?? { options, bundles: [] };
      sub.bundles.push(bundle);
      bySubKey.set(subKey, sub);
    }

    for (const { options, bundles: subGroup } of bySubKey.values()) {
      const result = await esbuild.build({
        ...jsBuildOptions(options),
        entryPoints: subGroup.map((b) => b.entry),
        outdir,
        chunkNames: "chunks/[name]-[hash]",
        entryNames: shouldHash ? "[name]-[hash]" : "[name]",
        metafile: true,
      });

      const metaOutputs = result.metafile?.outputs ?? {};
      const toRelPath = (outPath: string): string => relative(absPublicDir, resolve(outPath)).replace(/\\/g, "/");
      const emitted = Object.entries(metaOutputs).map(([outPath, meta]) => ({
        outPath,
        relPath: toRelPath(outPath),
        entryPoint: meta.entryPoint === undefined ? undefined : resolve(meta.entryPoint),
      }));
      const rootsOf = (scope: "shell" | "all"): string[] => {
        const entries = new Set(subGroup.filter((bundle) => (bundle.precache ?? "shell") === scope).map((bundle) => resolve(bundle.entry)));
        return emitted.filter(({ entryPoint }) => entryPoint !== undefined && entries.has(entryPoint)).map(({ outPath }) => outPath);
      };
      const reached = new Set([...outputClosure(metaOutputs, rootsOf("shell"), false), ...outputClosure(metaOutputs, rootsOf("all"), true)]);
      precache.push(...[...reached].map(toRelPath));
      for (const bundle of subGroup) {
        const absEntry = resolve(bundle.entry);
        for (const { relPath, entryPoint } of emitted) {
          if (entryPoint === absEntry) mapping[bundleKey(bundle)] = relPath;
        }
      }
    }
  }

  return { mapping, precache };
}

/** The content-hashed bundles in each of `bundles`' output directories, each a file a rebuild would delete. @internal */
export function hashedJsOutputs(bundles: readonly ResolvedJsBundle[], outDir: string): string[] {
  return [...new Set(bundles.map((bundle) => joinWithinBase(resolve(outDir), bundle.outdir)))].flatMap((dir) => {
    if (!existsSync(dir)) return [];
    const stems = new Set(
      bundles
        .filter((bundle) => joinWithinBase(resolve(outDir), bundle.outdir) === dir)
        .map((bundle) => basename(bundle.entry, extname(bundle.entry))),
    );
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ownsOutput(entry.name, stems) && !stems.has(basename(entry.name, extname(entry.name))))
      .map((entry) => join(dir, entry.name));
  });
}
