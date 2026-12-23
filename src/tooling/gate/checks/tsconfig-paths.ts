import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, posix, relative, resolve, sep } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { stripJsonc } from "../../cli/jsonc";
import { resolveModuleFile } from "./source-scan";
import { extendedConfigs } from "./tsconfig-extends";
import type { TsconfigPaths } from "./types";

const TSCONFIG = "tsconfig.json";
const CONFIG_DIR = "${configDir}";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function repoPath(root: string, path: string): string {
  return relative(root, path).split(sep).join("/");
}

interface ChainOptions {
  paths?: { map: Record<string, readonly string[]>; dir: string };
  baseUrl?: string;
}

/** `value` with a leading `${configDir}` replaced by `root`, the directory of the config a program is built from; any other value as written. @internal */
export function expandConfigDir(root: string, value: string): string {
  // TypeScript reads the template at the start of a value alone, and as the root config's directory in an extended config too.
  if (!value.startsWith(CONFIG_DIR)) return value;
  return posix.join(root, value.slice(CONFIG_DIR.length));
}

function pathsMap(root: string, value: unknown): Record<string, readonly string[]> | undefined {
  if (!isRecord(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, targets]) =>
      Array.isArray(targets)
        ? [[key, targets.filter((target): target is string => typeof target === "string").map((target) => expandConfigDir(root, target))]]
        : [],
    ),
  );
}

function readChain(root: string, path: string, ancestors: readonly string[]): Result<ChainOptions, string> {
  if (ancestors.includes(path) || !existsSync(path)) return ok({});
  let config: unknown;
  try {
    config = JSON.parse(stripJsonc(readFileSync(path, "utf-8")));
  } catch (error) {
    return err(
      `\`${repoPath(root, path)}\` does not parse as JSONC, so the aliases its \`paths\` declares cannot be judged — ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(config)) return ok({});
  let merged: ChainOptions = {};
  for (const parent of extendedConfigs(dirname(path), config["extends"])) {
    const inherited = readChain(root, parent, [...ancestors, path]);
    if (!inherited.ok) return inherited;
    merged = { ...merged, ...inherited.data };
  }
  const options = config["compilerOptions"];
  if (isRecord(options)) {
    const map = pathsMap(root, options["paths"]);
    if (map !== undefined) merged = { ...merged, paths: { map, dir: dirname(path) } };
    const baseUrl = options["baseUrl"];
    if (typeof baseUrl === "string") merged = { ...merged, baseUrl: resolve(dirname(path), expandConfigDir(root, baseUrl)) };
  }
  return ok(merged);
}

/** The aliases of a root with no tsconfig `paths` or `baseUrl`: every specifier maps to nothing. @internal */
export const NO_PATH_ALIASES: TsconfigPaths = { root: ".", paths: {}, pathsBase: ".", baseUrl: null };

/** The `paths` and `baseUrl` `<root>/tsconfig.json` puts in effect through its `extends` chain, none when the file is absent, or why it cannot be read. @internal */
export function readTsconfigPaths(root: string): Result<TsconfigPaths, string> {
  const base = resolve(root);
  const path = resolve(base, TSCONFIG);
  if (!existsSync(path)) return ok({ root: base, paths: {}, pathsBase: base, baseUrl: null });
  const chain = readChain(base, path, []);
  if (!chain.ok) return chain;
  return ok({
    root: base,
    paths: chain.data.paths?.map ?? {},
    pathsBase: chain.data.baseUrl ?? chain.data.paths?.dir ?? base,
    baseUrl: chain.data.baseUrl ?? null,
  });
}

function matchAlias(paths: TsconfigPaths["paths"], specifier: string): { targets: readonly string[]; star: string | null } | null {
  if (!specifier.includes("*") && Object.hasOwn(paths, specifier)) return { targets: paths[specifier] ?? [], star: null };
  let best: { targets: readonly string[]; prefix: string; suffix: string } | null = null;
  for (const [key, targets] of Object.entries(paths)) {
    const at = key.indexOf("*");
    if (at === -1 || key.indexOf("*", at + 1) !== -1) continue;
    const prefix = key.slice(0, at);
    const suffix = key.slice(at + 1);
    const matches = specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
    if (matches && (best === null || prefix.length > best.prefix.length)) best = { targets, prefix, suffix };
  }
  if (best === null) return null;
  return { targets: best.targets, star: specifier.slice(best.prefix.length, specifier.length - best.suffix.length) };
}

const SCRIPT_SUFFIX = /\.(?:js|jsx)$/;

function existingModule(root: string, candidate: string): string | null {
  if (isFile(resolve(root, candidate))) return candidate;
  return (
    resolveModuleFile(root, candidate) ?? (SCRIPT_SUFFIX.test(candidate) ? resolveModuleFile(root, candidate.replace(SCRIPT_SUFFIX, "")) : null)
  );
}

/** Every existing repo-relative module a non-relative `specifier` resolves to through `paths` and `baseUrl`, each target of the matched key and the `baseUrl` join alike. @internal */
export function pathAliasTargets(aliases: TsconfigPaths, specifier: string): string[] {
  if (specifier.startsWith(".") || specifier.startsWith("/")) return [];
  const match = matchAlias(aliases.paths, specifier);
  const candidates: string[] =
    match === null ? [] : match.targets.map((target) => resolve(aliases.pathsBase, match.star === null ? target : target.replace("*", match.star)));
  if (aliases.baseUrl !== null) candidates.push(resolve(aliases.baseUrl, specifier));
  return [...new Set(candidates.flatMap((file) => existingModule(aliases.root, repoPath(aliases.root, file)) ?? []))];
}
