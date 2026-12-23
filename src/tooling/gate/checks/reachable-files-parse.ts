import { matchesGlob, posix } from "node:path";

import { err, ok } from "../../../result/result";
import type { ValidationResult } from "../../../result/types";
import { v } from "../../../validation/mod";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { expandConfigDir } from "./tsconfig-paths";
import type { EntryPoint, EntryPointKind, PlaywrightEntryConfig, PlaywrightProbeAnswer, ReachableFilesInput, SpecifierSite } from "./types";

const PLAYWRIGHT_TEST_MATCH = /\.(?:spec|test)\.[cm]?[jt]sx?$/;

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

const SCRIPT_SEPARATORS = /[\s;&|()]+/;

const MARKER_REMEDY =
  "import it from a reached module or delete it; a file loaded by a path the step cannot read carries `/* dead-code-allow: unreachable-file — <what loads it> */` on its first line";

const FAILURE_PREFIX = /^(?:\w*Error|error):\s*/;

type Patterns = PlaywrightEntryConfig["testMatch"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinUnder(dir: string, path: string): string {
  return posix.normalize(posix.join(dir, path.replace(/^\.\//, "")));
}

function stringLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (isRecord(value)) return Object.values(value).flatMap(stringLeaves);
  return [];
}

function listed(paths: readonly string[], files: ReadonlySet<string>, kind: EntryPointKind, declaredIn: string): EntryPoint[] {
  return [...new Set(paths)].filter((file) => files.has(file)).map((file) => ({ file, kind, declaredIn }));
}

function expandTarget(joined: string, files: ReadonlySet<string>): string[] {
  return joined.includes("*") ? [...files].filter((file) => matchesGlob(file, joined)) : [joined];
}

/** Every entry a `package.json` under `dir` declares through `exports`, `imports`, `bin` and `main`, kept to `files`. @internal */
export function findManifestEntries(dir: string, manifest: unknown, files: ReadonlySet<string>): EntryPoint[] {
  if (!isRecord(manifest)) return [];
  const declaredIn = posix.join(dir, "package.json");
  const under = (paths: readonly string[]): string[] => paths.map((path) => joinUnder(dir, path));
  const { bin, main } = manifest;
  const bins = typeof bin === "string" ? [bin] : isRecord(bin) ? Object.values(bin).filter((path) => typeof path === "string") : [];
  return [
    ...listed(
      under(stringLeaves(manifest.exports)).flatMap((joined) => expandTarget(joined, files)),
      files,
      "package-exports",
      declaredIn,
    ),
    ...listed(under(stringLeaves(manifest.imports)), files, "package-imports", declaredIn),
    ...listed(under(bins), files, "package-bin", declaredIn),
    ...listed(under(typeof main === "string" ? [main] : []), files, "package-main", declaredIn),
  ];
}

/** Every module a `package.json` script under `dir` names as an argument, kept to `files`. @internal */
export function findScriptEntries(dir: string, scripts: Readonly<Record<string, unknown>>, files: ReadonlySet<string>): EntryPoint[] {
  const tokens = Object.values(scripts).flatMap((script) => (typeof script === "string" ? script.split(SCRIPT_SEPARATORS) : []));
  const paths = tokens.filter((token) => token !== "").map((token) => joinUnder(dir, token));
  return listed(paths, files, "package-script", posix.join(dir, "package.json"));
}

/** Every file a tsconfig names in `files` or a wildcard-free `include`, and every `.d.ts` a pattern includes. @internal */
export function findTsconfigEntries(tsconfigFile: string, tsconfig: unknown, files: ReadonlySet<string>): EntryPoint[] {
  if (!isRecord(tsconfig)) return [];
  const dir = posix.dirname(tsconfigFile);
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
  const under = (path: string): string => joinUnder(dir, expandConfigDir(".", path));
  const named = strings(tsconfig.files).map(under);
  const globs: string[] = [];
  for (const pattern of strings(tsconfig.include)) {
    const joined = under(pattern);
    if (/[*?]/.test(pattern)) globs.push(joined);
    else if (files.has(joined)) named.push(joined);
    else globs.push(`${joined}/**/*`);
  }
  const declarations = [...files].filter((file) => file.endsWith(".d.ts") && globs.some((glob) => matchesGlob(file, glob)));
  return listed([...named, ...declarations], files, "tsconfig", tsconfigFile);
}

function asList<T>(value: T | readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

function matchesPattern(abs: string, pattern: string | RegExp): boolean {
  if (typeof pattern === "string") return matchesGlob(abs, pattern.startsWith("**/") ? pattern : `**/${pattern}`);
  pattern.lastIndex = 0;
  return pattern.test(abs);
}

function matchesAny(abs: string, patterns: Patterns): boolean {
  return asList(patterns).some((pattern) => matchesPattern(abs, pattern));
}

/** The config itself, its global setup and teardown, and every file a project's `testMatch` selects as Playwright matches it. @internal */
export function findPlaywrightEntries(
  rootAbs: string,
  configFile: string,
  config: PlaywrightEntryConfig,
  files: ReadonlySet<string>,
): EntryPoint[] {
  const configDir = posix.dirname(configFile);
  const hooks = [...asList(config.globalSetup), ...asList(config.globalTeardown)].map((path) => joinUnder(configDir, path));
  const selected = (config.projects ?? [{}]).flatMap((project) => {
    const testDir = joinUnder(configDir, project.testDir ?? config.testDir ?? ".");
    const testMatch = project.testMatch ?? config.testMatch ?? PLAYWRIGHT_TEST_MATCH;
    const testIgnore = project.testIgnore ?? config.testIgnore;
    return [...files].filter((file) => {
      if (testDir !== "." && !file.startsWith(`${testDir}/`)) return false;
      const abs = posix.join(rootAbs, file);
      return matchesAny(abs, testMatch) && !matchesAny(abs, testIgnore);
    });
  });
  return listed([configFile, ...hooks, ...selected], files, "playwright", configFile);
}

/** The listed file a module URL names relative to its module, or `null` for a scheme, an absolute path, a query or an unlisted file. @internal */
export function findModuleUrlFile(site: SpecifierSite, files: ReadonlySet<string>): string | null {
  const { specifier } = site;
  if (URL_SCHEME.test(specifier) || specifier.startsWith("/") || /[?#]/.test(specifier)) return null;
  const file = posix.normalize(posix.join(posix.dirname(site.file), specifier));
  return files.has(file) ? file : null;
}

/** Every file reached from `entries` through `edges`, entries included. @internal */
export function findReachableFiles(entries: Iterable<string>, edges: (file: string) => readonly string[]): Set<string> {
  const reached = new Set(entries);
  const queue = [...reached];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const target of edges(next)) {
      if (reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return reached;
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** A finding for every judged module no entry or marked file reaches, and for every marker on a module an entry already reaches. @internal */
export function validateReachableFiles(input: ReachableFilesInput): Finding[] {
  const declared = findReachableFiles(input.entries, input.edges);
  const stale = sorted(input.marked.filter((file) => declared.has(file))).map((file) =>
    createFailure(`\`${file}\` carries a \`dead-code-allow: unreachable-file\` marker, but an entry point reaches it — delete the marker`, {
      file,
      line: 1,
    }),
  );

  const reached = findReachableFiles([...declared, ...input.marked], input.edges);
  const unreached = sorted(new Set(input.judged.filter((file) => !reached.has(file))));
  const importers = new Map<string, string[]>();
  for (const from of unreached) {
    for (const target of new Set(input.edges(from))) {
      if (target !== from) importers.set(target, [...(importers.get(target) ?? []), from]);
    }
  }
  const unreachable = unreached.map((file) => {
    const by = importers.get(file) ?? [];
    const chain = by.length === 0 ? [] : [`imported only by ${by.map((from) => `\`${from}\``).join(", ")}, which no entry point reaches either`];
    return createFailure(`\`${file}\` is reached from no entry point`, { file, detail: [...chain, MARKER_REMEDY] });
  });
  return [...stale, ...unreachable];
}

/** @internal */
export const PlaywrightProbeRequestSchema = v.object({ root: v.string(), configFile: v.string(), files: v.array(v.string()) });

const PlaywrightProbeAnswerSchema = v.variant("ok", [
  v.object({ ok: v.literal(true), data: v.array(v.object({ file: v.string(), kind: v.literal("playwright"), declaredIn: v.string() })) }),
  v.object({ ok: v.literal(false), error: v.string() }),
]);

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** The answer on the last non-empty line of a probe's stdout. @internal */
export function parsePlaywrightProbeAnswer(stdout: string): ValidationResult<PlaywrightProbeAnswer> {
  const last = stdout
    .trim()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .at(-1);
  const parsed = last === undefined ? undefined : v.safeParse(PlaywrightProbeAnswerSchema, parseJsonLine(last));
  return parsed?.success === true ? ok(parsed.output) : err(["the probe printed no answer"]);
}

/** Why a probe that printed no answer failed, read off its stderr. @internal */
export function findProbeFailureReason(stderr: string, code: number, exited: boolean): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (!exited) return `the probe did not finish — ${lines.at(-1) ?? "no output"}`;
  const failure = lines.find((line) => FAILURE_PREFIX.test(line));
  return failure?.replace(FAILURE_PREFIX, "") ?? lines[0] ?? `the probe exited ${code} with no answer`;
}
