import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { stripJsonc } from "../../../src/tooling/cli/jsonc";

/** A fence language the compiler checks. @internal */
export type FenceLang = "ts" | "tsx";

/** A `ts` or `tsx` fence keyed back to where it was written. @internal */
export interface FenceSource {
  file: string;
  line: number;
  body: string;
  /** The module extension the fence compiles under, where a `ts` fence cannot hold JSX. Defaults to `tsx`. */
  lang?: FenceLang;
}

/** A compiler diagnostic mapped back to its markdown line. @internal */
export interface FenceDiagnostic {
  fence: number;
  file: string;
  line: number;
  code: number;
  message: string;
}

interface FenceProject {
  tsconfig: string;
  paths: Record<string, string[]>;
}

const DIAGNOSTIC_HEAD = /^(f(\d+)\.tsx?)\((\d+),\d+\): error TS(\d+): (.*)$/;
const LOCATED_DIAGNOSTIC = /^.+\(\d+,\d+\): error TS\d+: /;
const CONTINUATION = /^\s+(\S.*)$/;
const UNRESOLVED_CODES = new Set([2304, 2552, 18004]);
const RUNTIME_GLOBAL_CODES = new Set([2580, 2582, 2591, 2593, 2867, 2868]);
const MISSING_MODULE = 2307;
const JSX_ONE_PARENT = 2657;
const QUOTED_NAME = /'([^']+)'/;
const RELATIVE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.\.?\/[^"']*)\2/g;
const APP_MODULE_PREFIX = "app:";
const TYPES_REFERENCE = /^(\s*\/\/\/\s*<reference\s+)types=(["'])([^"']+)\2/gm;
const STATIC_IMPORT = /\b(?:import|export)\s+(?:type\s+)?([\w$*{},\s]*?)\s*from\s*(["'])([^"']+)\2/g;
const AUGMENTATION = /\bdeclare\s+module\s+(["'])([^"']+)\1\s*\{/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*(["'])([^"']+)\1/g;

type ModuleUse = Set<string> | undefined;

function readAmbientIncludes(tsconfig: string): Result<string[], string> {
  try {
    const parsed = JSON.parse(stripJsonc(readFileSync(tsconfig, "utf-8"))) as { include?: unknown };
    const include = Array.isArray(parsed.include) ? (parsed.include as unknown[]) : [];
    return ok(
      include
        .filter((entry): entry is string => typeof entry === "string" && entry.endsWith(".d.ts"))
        .map((entry) => (isAbsolute(entry) ? entry : resolve(dirname(tsconfig), entry))),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return err(`cannot read the step tsconfig ${tsconfig}: ${message}`);
  }
}

function findNearestNodeModules(dir: string): string | undefined {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const candidate = join(current, "node_modules");
    if (existsSync(candidate)) return candidate;
    if (dirname(current) === current) return undefined;
  }
}

function mappedReferences(body: string, paths: FenceProject["paths"]): string {
  return body.replace(TYPES_REFERENCE, (whole, head: string, quote: string, name: string) => {
    const target = paths[name]?.[0];
    return target === undefined ? whole : `${head}path=${quote}${target}${quote}`;
  });
}

function augmentedFiles(fences: readonly FenceSource[], paths: FenceProject["paths"]): string[] {
  const files = fences.flatMap(({ body }) => [...body.matchAll(AUGMENTATION)].map((match) => paths[match[2] ?? ""]?.[0]));
  return [...new Set(files.filter((path): path is string => path !== undefined))];
}

function parseClauseNames(clause: string): string[] | undefined {
  if (clause.includes("*")) return undefined;
  const braced = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
  const named = braced
    .split(",")
    .map(
      (specifier) =>
        specifier
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0] ?? "",
    )
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  const bare = clause
    .replace(/\{[^}]*\}/, "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return bare.length > 0 ? [...named, "default"] : named;
}

function collectModuleUses(fences: readonly FenceSource[], modules: readonly string[]): Map<string, ModuleUse> {
  const uses = new Map<string, ModuleUse>(modules.map((name) => [name, new Set<string>()]));
  const take = (name: string, names: string[] | undefined): void => {
    if (!uses.has(name)) return;
    const held = uses.get(name);
    if (held === undefined || names === undefined) uses.set(name, undefined);
    else for (const each of names) held.add(each);
  };
  for (const { body } of fences) {
    for (const match of body.matchAll(STATIC_IMPORT)) take(match[3] ?? "", parseClauseNames(match[1] ?? ""));
    for (const match of body.matchAll(DYNAMIC_IMPORT)) take(match[2] ?? "", undefined);
  }
  return uses;
}

function declareUntypedModule(name: string, use: ModuleUse): string {
  if (use === undefined || use.size === 0) return `declare module ${JSON.stringify(name)};\n`;
  // A shorthand declaration types every import as a value, failing a type use with TS2709, so each export is declared as both.
  const exported = [...use]
    .sort()
    .map((each) =>
      each === "default"
        ? "  const __default: any;\n  type __default = any;\n  export default __default;\n"
        : `  export const ${each}: any;\n  export type ${each} = any;\n`,
    );
  return `declare module ${JSON.stringify(name)} {\n${exported.join("")}}\n`;
}

/** Compiles each fence as its own module, declaring each fence's `ambient` names and every one of `modules` as `any`. @internal */
export function compileFences(
  fences: readonly FenceSource[],
  project: FenceProject,
  ambient: ReadonlyMap<number, readonly string[]> = new Map(),
  modules: readonly string[] = [],
): Result<FenceDiagnostic[], string> {
  const ambientFiles = readAmbientIncludes(project.tsconfig);
  if (!ambientFiles.ok) return ambientFiles;
  const dir = mkdtempSync(join(tmpdir(), "forge-fences-"));
  try {
    const installed = findNearestNodeModules(dirname(project.tsconfig));
    if (installed !== undefined) symlinkSync(installed, join(dir, "node_modules"), "dir");
    fences.forEach((fence, index) => {
      const declarations = (ambient.get(index) ?? []).map((name) => `declare const ${name}: any; type ${name} = any;\n`);
      writeFileSync(
        join(dir, `f${index}.${fence.lang ?? "tsx"}`),
        `${mappedReferences(fence.body, project.paths)}\nexport {};\n${declarations.join("")}`,
      );
    });
    if (modules.length > 0) {
      const uses = collectModuleUses(fences, modules);
      writeFileSync(join(dir, "modules.d.ts"), modules.map((name) => declareUntypedModule(name, uses.get(name))).join(""));
    }
    const tsconfig = {
      extends: project.tsconfig,
      compilerOptions: { noEmit: true, noImplicitAny: false, noUnusedLocals: false, noUnusedParameters: false, paths: project.paths },
      include: ["*.ts", "*.tsx", ...ambientFiles.data, ...augmentedFiles(fences, project.paths)],
    };
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(tsconfig));
    const run = spawnSync(process.execPath, ["check", "--no-script", "--no-pretty", "-p", "tsconfig.json"], { cwd: dir, encoding: "utf-8" });
    if (run.error !== undefined) return err(`bun check did not start: ${run.error.message}`);
    const stdout = run.stdout ?? "";
    if (run.status !== 0 && !stdout.split("\n").some((text) => LOCATED_DIAGNOSTIC.test(text))) {
      const output = `${stdout}\n${run.stderr ?? ""}`.trim().split("\n")[0] ?? "";
      return err(`bun check exited ${String(run.status)} with no diagnostic: ${output}`);
    }
    const foreign = stdout.split("\n").find((text) => LOCATED_DIAGNOSTIC.test(text) && !DIAGNOSTIC_HEAD.test(text));
    if (foreign !== undefined) return err(`bun check reported a diagnostic outside the fences: ${foreign}`);
    return ok(readDiagnostics(stdout, fences));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Parses `bun check --no-pretty` output, keeping only diagnostics raised in a fence file. @internal */
export function readDiagnostics(stdout: string, fences: readonly FenceSource[]): FenceDiagnostic[] {
  const raw: { fence: number; row: number; code: number; message: string }[] = [];
  let current: (typeof raw)[number] | undefined;
  for (const text of stdout.split("\n")) {
    const head = DIAGNOSTIC_HEAD.exec(text);
    if (head !== null) {
      current = { fence: Number(head[2]), row: Number(head[3]), code: Number(head[4]), message: head[5] ?? "" };
      raw.push(current);
      continue;
    }
    const continuation = CONTINUATION.exec(text);
    if (continuation !== null && current !== undefined) {
      current.message = continuation[1] ?? current.message;
      continue;
    }
    current = undefined;
  }

  const seen = new Set<string>();
  return raw.flatMap(({ fence, row, code, message }) => {
    const source = fences[fence];
    if (source === undefined) return [];
    const rows = source.body.split("\n").length;
    if (row > rows && !isParseDiagnostic(code)) return [];
    const line = source.line + Math.min(row, rows) - 1;
    const key = `${source.file}:${line}:${code}:${message}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ fence, file: source.file, line, code, message }];
  });
}

/** Whether a code is a parse error, which suppresses every semantic diagnostic in the run. @internal */
export function isParseDiagnostic(code: number): boolean {
  return code < 2000 || code === 2657 || (code >= 17000 && code < 18000);
}

/** The name a "cannot find name" diagnostic is about. @internal */
export function findUnresolvedName(diagnostic: FenceDiagnostic): string | undefined {
  if (!UNRESOLVED_CODES.has(diagnostic.code)) return undefined;
  return QUOTED_NAME.exec(diagnostic.message)?.[1];
}

/** The runtime global, such as `Bun` or `process`, a diagnostic says has no type declarations in scope. @internal */
export function findMissingRuntimeGlobal(diagnostic: FenceDiagnostic): string | undefined {
  if (!RUNTIME_GLOBAL_CODES.has(diagnostic.code)) return undefined;
  return QUOTED_NAME.exec(diagnostic.message)?.[1];
}

/** Whether a "JSX expressions must have one parent element" diagnostic sits on a JSX expression at the fence's top level, which the compiler joins to the next one until a `;` ends it. @internal */
export function isRunOnTopLevelJsx(diagnostic: FenceDiagnostic, source: FenceSource): boolean {
  if (diagnostic.code !== JSX_ONE_PARENT) return false;
  const rows = source.body.split("\n");
  const row = rows[diagnostic.line - source.line];
  if (row === undefined || !row.trimStart().startsWith("<")) return false;
  const indent = (text: string): number => text.length - text.trimStart().length;
  return indent(row) === Math.min(...rows.filter((text) => text.trim() !== "").map(indent));
}

/** The module specifier a "cannot find module" diagnostic is about. @internal */
export function findUnresolvedModule(diagnostic: FenceDiagnostic): string | undefined {
  if (diagnostic.code !== MISSING_MODULE) return undefined;
  return QUOTED_NAME.exec(diagnostic.message)?.[1];
}

/** The fence's body with each relative import specifier made bare. @internal */
export function rewriteBareRelativeImports(body: string): string {
  // Only a bare module name can be declared ambient.
  return body.replace(
    RELATIVE_SPECIFIER,
    (_, keyword: string, quote: string, specifier: string) => `${keyword}${quote}${APP_MODULE_PREFIX}${specifier}${quote}`,
  );
}
