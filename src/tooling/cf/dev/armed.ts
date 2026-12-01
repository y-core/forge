import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/** The directory every armed build is written under, and which no deploy may read. @internal */
export const ARMED_ROOT = ".forge";

/** The file `forge cf build --dev` writes beside an armed bundle. @public */
export const ARMED_MARKER = ".forge-armed";

/** What the armed marker says to whoever opens it. @internal */
export const ARMED_MARKER_TEXT =
  "Written by `forge cf build --dev`: an armed Worker bundle. forge cf deploy and validate-deploy-unarmed refuse to deploy it.\n";

/** The line `forge cf build --dev` writes into every module of an armed bundle, as a `//!` legal comment that survives a re-bundle. @public */
export const ARMED_BANNER = "//! forge:armed — written by forge cf build --dev; forge cf deploy and validate-deploy-unarmed refuse to deploy it";

/** The armed banner at the start of a line, in its legal-comment form or the plain `//` form an older build wrote. @internal */
export const ARMED_BANNER_PATTERN = /^\/\/!? forge:armed\b/m;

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

/** `source` with `ARMED_BANNER` as a line of its own, kept above a trailing source-map line so no mapped line moves. @internal */
export function withArmedBanner(source: string): string {
  if (hasArmedBanner(source)) return source;
  const lines = source.split("\n");
  const mapLine = lines.findLastIndex((line) => line.startsWith(SOURCE_MAP_LINE));
  if (mapLine === -1) return `${source}${source.endsWith("\n") ? "" : "\n"}${ARMED_BANNER}\n`;
  return [...lines.slice(0, mapLine), ARMED_BANNER, ...lines.slice(mapLine)].join("\n");
}

/** Writes the armed marker into `outdir` and the armed banner into every module under it, returning those modules relative to `outdir`, sorted. @public */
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

/** Whether an armed marker sits in `dir` or any directory above it, up to `root` or the filesystem root. */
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

/** Whether `dir` is armed: under `.forge/`, beneath a marker, or holding one. @internal */
export function isArmedDirectory(root: string, dir: string): boolean {
  return hasArmedSegment(root, dir) || markedFrom(root, dir) || holdsMarker(dir);
}
