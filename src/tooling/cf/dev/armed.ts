import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { isBuiltAssetModule, isTypesOnlyAssetModule } from "../../assets/generated";

const ARMED_ROOT = ".forge";

/** The file `forge cf build --dev` writes beside an armed bundle. @public */
export const ARMED_MARKER = ".forge-armed";

/** What the armed marker says to whoever opens it. @internal */
export const ARMED_MARKER_TEXT =
  "Written by `forge cf build --dev`: an armed Worker bundle. forge cf deploy and validate-deploy-unarmed refuse to deploy it.\n";

/** The line `forge cf build --dev` writes into every module of an armed bundle, as a `//!` legal comment that survives a re-bundle. @internal */
export const ARMED_BANNER = "//! forge:armed — written by forge cf build --dev; forge cf deploy and validate-deploy-unarmed refuse to deploy it";

const ARMED_BANNER_PATTERN = /^\/\/! forge:armed\b/m;

/** The bindings only an armed build reads, which no deployed Worker may carry. @internal */
export const DEV_ONLY_BINDINGS: readonly string[] = ["FORGE_DEV_ORIGINS"];

const SOURCE_MAP_LINE = "//# sourceMappingURL=";

const MODULE_FILE = /\.(?:m?js|cjs)$/;

/** Whether `outdir`, resolved against `cwd`, lies strictly inside `<cwd>/.forge/`. @internal */
export function isInsideArmedRoot(cwd: string, outdir: string): boolean {
  const parts = relative(cwd, resolve(cwd, outdir)).split(sep);
  return parts.length >= 2 && parts[0] === ARMED_ROOT;
}

/** Whether `source` carries the armed banner on a line of its own. @internal */
export function hasArmedBanner(source: string): boolean {
  return ARMED_BANNER_PATTERN.test(source);
}

/** `source` with `ARMED_BANNER` as a line of its own, above any trailing source-map line. @internal */
export function withArmedBanner(source: string): string {
  if (hasArmedBanner(source)) return source;
  const lines = source.split("\n");
  const mapLine = lines.findLastIndex((line) => line.startsWith(SOURCE_MAP_LINE));
  if (mapLine === -1) return `${source}${source.endsWith("\n") ? "" : "\n"}${ARMED_BANNER}\n`;
  return [...lines.slice(0, mapLine), ARMED_BANNER, ...lines.slice(mapLine)].join("\n");
}

/** Writes the armed marker into `outdir` and the armed banner into every module under it, returning those modules relative to `outdir`, sorted. @internal */
export function markArmedOutput(outdir: string): string[] {
  writeFileSync(join(outdir, ARMED_MARKER), ARMED_MARKER_TEXT);
  const modules = readdirSync(outdir, { recursive: true })
    .filter((path) => MODULE_FILE.test(path) && statSync(join(outdir, path)).isFile())
    .sort();
  for (const path of modules) {
    const file = join(outdir, path);
    writeFileSync(file, withArmedBanner(readFileSync(file, "utf-8")));
  }
  return modules;
}

function hasArmedSegment(root: string, path: string): boolean {
  return relative(root, path).split(sep).includes(ARMED_ROOT);
}

function markedFrom(root: string, dir: string): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, ARMED_MARKER))) return true;
    if (at === root || at === dirname(at)) return false;
  }
}

function carriesBanner(file: string): boolean {
  return MODULE_FILE.test(file) && existsSync(file) && statSync(file).isFile() && hasArmedBanner(readFileSync(file, "utf-8"));
}

function holdsMarker(dir: string): boolean {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
  return readdirSync(dir, { recursive: true }).some((path) => basename(path) === ARMED_MARKER);
}

/** Whether `file` is armed: under `.forge/`, beneath a marker, or carrying the banner. @internal */
export function isArmedFile(root: string, file: string): boolean {
  return hasArmedSegment(root, file) || markedFrom(root, dirname(file)) || carriesBanner(file);
}

function readUnarmedGenerated(root: string, projectRoot: string, file: string): string | undefined {
  const dir = dirname(file);
  // Directly in `.forge/` only: `forge cf build --dev` writes an armed bundle to a subfolder.
  const app = [root, projectRoot].find((at) => dir === resolve(at, ARMED_ROOT));
  if (app === undefined || hasArmedSegment(root, app) || !file.endsWith(".ts") || markedFrom(root, dir)) return undefined;
  if (!existsSync(file) || !statSync(file).isFile()) return undefined;
  const source = readFileSync(file, "utf-8");
  return hasArmedBanner(source) ? undefined : source;
}

/** Whether a bundled `file` is armed: `isArmedFile`, less an unarmed module forge's asset build wrote directly into the `.forge/` of `root` or of `projectRoot`, the wrangler config's folder. @internal */
export function isArmedInput(root: string, projectRoot: string, file: string): boolean {
  if (!isArmedFile(root, file)) return false;
  const source = readUnarmedGenerated(root, projectRoot, file);
  return source === undefined || !isBuiltAssetModule(source);
}

/** Whether a bundled `file` is an unarmed types-only assets module directly in the `.forge/` of `root` or `projectRoot`. @internal */
export function isTypesOnlyInput(root: string, projectRoot: string, file: string): boolean {
  const source = readUnarmedGenerated(root, projectRoot, file);
  return source !== undefined && isTypesOnlyAssetModule(source);
}

/** Whether `dir` is armed: under `.forge/`, beneath a marker, or holding one. @internal */
export function isArmedDirectory(root: string, dir: string): boolean {
  return hasArmedSegment(root, dir) || markedFrom(root, dir) || holdsMarker(dir);
}
