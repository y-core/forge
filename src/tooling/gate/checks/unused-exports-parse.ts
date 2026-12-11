import { createRequire } from "node:module";
import { matchesGlob, posix } from "node:path";

import { createFailure } from "../finding";
import type { Finding } from "../types";
import { blankSourceLiterals, endOfString, findClosingBracket, findLineAtIndex } from "./source-scan";
import type {
  DefaultExportPolicy,
  ExportedName,
  ExportUse,
  HeldUnusedExports,
  ImportBinding,
  ModuleLinks,
  ReexportLink,
  SourceFile,
  UnusedExport,
  UnusedExportScope,
} from "./types";

const IDENT = "[A-Za-z_$][\\w$]*";

const EXPORT_KEYWORD = /(?<![\w$.])export(?![\w$])/y;

const DEFAULT_EXPORT = /export\s+default\b/y;

const DECLARATION = new RegExp(
  String.raw`export\s+(?:declare\s+)?(?:(?:async\s+)?function\b\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const\s+)?enum\s+|interface\s+|type\s+|namespace\s+|(?:const|let|var)\s+)(${IDENT})`,
  "yd",
);

const DESTRUCTURED = /export\s+(?:declare\s+)?(?:const|let|var)\s*\{/y;

const VARIABLE = /export\s+(?:declare\s+)?(?:const|let|var)\s+(?!enum\b)/y;

const AMBIENT_VARIABLE = /\bexport\s+declare\s+(?:const|let|var)\b(?!\s+enum\b)/g;

const LATER_DECLARATOR = new RegExp(`^(${IDENT})\\s*(?:[:=]|$)`);

const CONTINUES_BEFORE = /[,=+\-*/?:|&<]$/;

const CONTINUES_AFTER = /^[,.?:|&+\-*/>]/;

const LOCAL_CLAUSE = /export\s+(?:type\s+)?\{/y;

const CLAUSE_MEMBER = new RegExp(`^(?:type\\s+(?!as(?:\\s|$)))?(${IDENT})(?:\\s+as\\s+(${IDENT}))?$`);

const BINDING_NAME = new RegExp(`^(?:\\.\\.\\.\\s*)?(${IDENT})$`);

const GENERATED_HEADER = /^\s*(?:\/\/|\/\*)[^\n]*\bGENERATED\b/;

const LINT_RULE = "import/no-default-export";

const IDENT_ONLY = new RegExp(`^${IDENT}$`);

const NAMESPACE_CLAUSE = /\*\s*as\s+$/;

const DOTTED_READ = new RegExp(String.raw`\s*\??\.\s*(${IDENT})`, "y");

const INDEXED_READ = /\s*(?:\?\.\s*)?\[\s*(?=["'])/y;

const INDEX_CLOSE = /\s*\]/y;

const SPY_CALL = /\bspyOn\s*\(\s*$/;

const SPY_KEY = /\s*,\s*(?=["'])/y;

const SPY_KEY_CLOSE = /\s*[,)]/y;

const OFF_SEVERITIES: ReadonlySet<unknown> = new Set([undefined, "off", "allow", 0]);

interface PlacedPart {
  text: string;
  at: number;
}

function splitTopLevel(text: string, at: number, separator: string): PlacedPart[] {
  const parts: PlacedPart[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (char === "{" || char === "[" || char === "(") depth++;
    else if (char === "}" || char === "]" || char === ")") depth--;
    if (i === text.length || (char === separator && depth === 0)) {
      const raw = text.slice(start, i);
      parts.push({ text: raw.trim(), at: at + start + (raw.length - raw.trimStart().length) });
      start = i + 1;
    }
  }
  return parts.filter((part) => part.text !== "");
}

function destructuredNames(pattern: string, at: number): { name: string; at: number }[] {
  return splitTopLevel(pattern, at, ",").flatMap((part) => {
    const [key, value] = splitTopLevel(part.text, part.at, ":");
    const bound = value ?? key;
    if (bound === undefined) return [];
    const [target] = splitTopLevel(bound.text, bound.at, "=");
    const name = target === undefined ? undefined : BINDING_NAME.exec(target.text)?.[1];
    return target === undefined || name === undefined ? [] : [{ name, at: target.at + target.text.length - name.length }];
  });
}

function clauseNames(body: string, at: number): { name: string; at: number }[] {
  return splitTopLevel(body, at, ",").flatMap((part) => {
    const member = CLAUSE_MEMBER.exec(part.text);
    if (member === null) return [];
    const name = member[2] ?? member[1] ?? "";
    return [{ name, at: part.at + part.text.lastIndexOf(name) }];
  });
}

function laterDeclarators(masked: string, from: number): { name: string; at: number; later: true }[] {
  const parts: { text: string; at: number }[] = [];
  let depth = 0;
  let last = "";
  let start = from;
  let i = from;
  for (; i < masked.length; i++) {
    const char = masked[i] ?? "";
    if (char === "{" || char === "[" || char === "(") depth++;
    else if (char === "}" || char === "]" || char === ")") depth--;
    if (depth < 0) break;
    if (depth === 0 && char === ";") break;
    if (depth === 0 && char === "\n" && !continuesPast(last, masked, i)) break;
    if (depth === 0 && char === ",") {
      parts.push({ text: masked.slice(start, i), at: start });
      start = i + 1;
    }
    if (char.trim() !== "") last = char;
  }
  parts.push({ text: masked.slice(start, i), at: start });
  return parts.slice(1).flatMap((part) => {
    const lead = part.text.length - part.text.trimStart().length;
    const name = LATER_DECLARATOR.exec(part.text.trim())?.[1];
    return name === undefined ? [] : [{ name, at: part.at + lead, later: true as const }];
  });
}

// Bun's own parser settles what a text scan cannot, a `<` that opens a type list or compares; forge's shipped stub declares no `Transpiler`.
const { Transpiler } = createRequire(import.meta.url)("bun") as {
  Transpiler: new (options: { loader: "ts" | "tsx" }) => { scan(source: string): { exports: string[] } };
};

function parsedValueExports(source: string, loader: "ts" | "tsx"): ReadonlySet<string> {
  try {
    return new Set(new Transpiler({ loader }).scan(source.replace(AMBIENT_VARIABLE, "export let")).exports);
  } catch {
    return new Set();
  }
}

function continuesPast(last: string, masked: string, newline: number): boolean {
  if (CONTINUES_BEFORE.test(last)) return true;
  if (last === ">") {
    let j = newline - 1;
    while (j > 0 && (masked[j] ?? "").trim() === "") j--;
    if (masked[j - 1] === "=") return true;
  }
  return CONTINUES_AFTER.test(masked.slice(newline + 1, newline + 200).trimStart());
}

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function exportsAt(masked: string, at: number): { name: string; at: number; later?: true }[] {
  if (matchAt(DEFAULT_EXPORT, masked, at) !== null) return [{ name: "default", at }];
  const declared = matchAt(DECLARATION, masked, at);
  const declaredAt = declared?.indices?.[1]?.[0];
  if (declared?.[1] !== undefined && declaredAt !== undefined) {
    const first = { name: declared[1], at: declaredAt };
    return matchAt(VARIABLE, masked, at) === null ? [first] : [first, ...laterDeclarators(masked, declaredAt)];
  }

  const destructured = matchAt(DESTRUCTURED, masked, at);
  const opener = destructured ?? matchAt(LOCAL_CLAUSE, masked, at);
  if (opener === null) return [];
  const open = at + opener[0].length - 1;
  const close = findClosingBracket(masked, open);
  if (close === -1) return [];
  const body = masked.slice(open + 1, close);
  if (destructured !== null) return destructuredNames(body, open + 1);
  return /^\s*from\b/.test(masked.slice(close + 1, close + 64)) ? [] : clauseNames(body, open + 1);
}

/** Every name `source` exports from its own declarations or a local `export { … }`, once each at its first line; ambient-module bodies and re-exports are skipped, and a variable list's later names are kept only where Bun's parser confirms them, an ambient list read as a `let` one. @internal */
export function findLocalExports(source: string, loader: "ts" | "tsx" = "ts"): ExportedName[] {
  const masked = blankSourceLiterals(source);
  const found = new Map<string, number>();
  let parsed: ReadonlySet<string> | undefined;
  let depth = 0;
  for (let i = 0; i < masked.length; i++) {
    const char = masked[i];
    if (char === "{") depth++;
    else if (char === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && char === "e" && matchAt(EXPORT_KEYWORD, masked, i) !== null) {
      for (const { name, at, later } of exportsAt(masked, i)) {
        if (later === true && !(parsed ??= parsedValueExports(source, loader)).has(name)) continue;
        if (!found.has(name)) found.set(name, findLineAtIndex(masked, at));
      }
    }
  }
  return [...found].map(([name, line]) => ({ name, line }));
}

/** Whether `source` opens with a comment naming it `GENERATED`, so its exports are a generator's contract. @internal */
export function isGeneratedModule(source: string): boolean {
  return GENERATED_HEADER.test(source.split("\n", 1)[0] ?? "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringEntries(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function ruleState(rules: unknown): boolean | undefined {
  if (!isRecord(rules) || !Object.hasOwn(rules, LINT_RULE)) return undefined;
  const value = rules[LINT_RULE];
  return !OFF_SEVERITIES.has(Array.isArray(value) ? value[0] : value);
}

/** Where the parsed oxlint config `config` lets a default export stand under `import/no-default-export`; a field of the wrong shape takes its default. @internal */
export function findDefaultExportPolicy(config: unknown): DefaultExportPolicy {
  const read = isRecord(config) ? config : {};
  const overrides = (Array.isArray(read["overrides"]) ? read["overrides"] : []).flatMap((entry: unknown) => {
    if (!isRecord(entry) || !Array.isArray(entry["files"])) return [];
    const on = ruleState(entry["rules"]);
    return on === undefined ? [] : [{ files: stringEntries(entry["files"]), on }];
  });
  return { ignore: stringEntries(read["ignorePatterns"]), base: ruleState(read["rules"]) ?? false, overrides };
}

/** Whether `policy` lets `file` keep a default export: an ignored glob matches it, or the rule ends off for it; a glob with no `/` matches the basename. @internal */
export function isDefaultExportAllowed(policy: DefaultExportPolicy, file: string): boolean {
  const matches = (glob: string): boolean => matchesGlob(glob.includes("/") ? file : posix.basename(file), glob);
  if (policy.ignore.some(matches)) return true;
  let on = policy.base;
  for (const override of policy.overrides) if (override.files.some(matches)) on = override.on;
  return !on;
}

function quotedKeyAt(source: string, masked: string, at: number, close: RegExp): string | undefined {
  const end = endOfString(source, at);
  if (end === -1) return undefined;
  const key = source.slice(at + 1, end - 1);
  return IDENT_ONLY.test(key) && matchAt(close, masked, end) !== null ? key : undefined;
}

function memberReadAt(source: string, masked: string, start: number, end: number): string | undefined {
  const dotted = matchAt(DOTTED_READ, masked, end);
  if (dotted !== null) return dotted[1];
  const indexed = matchAt(INDEXED_READ, masked, end);
  if (indexed !== null) return quotedKeyAt(source, masked, end + indexed[0].length, INDEX_CLOSE);
  if (!SPY_CALL.test(masked.slice(Math.max(0, start - 64), start))) return undefined;
  const spied = matchAt(SPY_KEY, masked, end);
  return spied === null ? undefined : quotedKeyAt(source, masked, end + spied[0].length, SPY_KEY_CLOSE);
}

function readNamespaceMembers(source: string, alias: string): string[] | undefined {
  const masked = blankSourceLiterals(source);
  const occurrence = new RegExp(String.raw`(?<![\w$])(?<!(?<!\.)\.)${alias.replaceAll("$", "\\$")}(?![\w$])`, "g");
  const members = new Set<string>();
  for (const { index: start } of masked.matchAll(occurrence)) {
    if (NAMESPACE_CLAUSE.test(masked.slice(Math.max(0, start - 16), start))) continue;
    const member = memberReadAt(source, masked, start, start + alias.length);
    if (member === undefined) return undefined;
    members.add(member);
  }
  return [...members];
}

/** `file`'s own exports and each import, re-export and star edge, every specifier resolved to repo files through `resolve`; an edge to `file` itself is dropped. @internal */
export function linkModule(
  file: SourceFile,
  bindings: readonly ImportBinding[],
  resolve: (specifier: string, form: ImportBinding["form"]) => readonly string[],
): ModuleLinks {
  const reexports: ReexportLink[] = [];
  const stars: string[] = [];
  const uses: ExportUse[] = [];
  for (const binding of bindings) {
    const targets = resolve(binding.specifier, binding.form).filter((target) => target !== file.path);
    switch (binding.form) {
      case "import":
        for (const { name, alias } of binding.names) {
          const read = name === "*" ? readNamespaceMembers(file.source, alias) : [name];
          for (const member of read ?? ["*"]) uses.push({ name: member, targets });
        }
        break;
      case "reexport":
        for (const { name, alias, line } of binding.names) reexports.push({ exported: alias, imported: name, targets, line });
        break;
      case "reexport-all":
        stars.push(...targets);
        break;
      case "whole-module":
      case "dynamic-prefix":
        uses.push({ name: "*", targets });
        break;
      default: {
        const unhandled: never = binding;
        throw new Error(`unhandled import binding ${JSON.stringify(unhandled)}`);
      }
    }
  }
  return { path: file.path, own: findLocalExports(file.source, file.path.endsWith(".tsx") ? "tsx" : "ts"), reexports, stars, uses };
}

interface IndexedModule {
  links: ModuleLinks;
  own: ReadonlySet<string>;
  byExported: ReadonlyMap<string, readonly ReexportLink[]>;
}

function indexModule(links: ModuleLinks): IndexedModule {
  const byExported = new Map<string, ReexportLink[]>();
  for (const link of links.reexports) byExported.set(link.exported, [...(byExported.get(link.exported) ?? []), link]);
  return { links, own: new Set(links.own.map(({ name }) => name)), byExported };
}

function compareLocations(a: { file?: string; line?: number }, b: { file?: string; line?: number }): number {
  const [fileA, fileB] = [a.file ?? "", b.file ?? ""];
  if (fileA !== fileB) return fileA < fileB ? -1 : 1;
  return (a.line ?? 0) - (b.line ?? 0);
}

/** Every export of a judged module that no use reaches, directly or through re-export and star chains; a root's exports are all used, sorted by file then line. @internal */
export function findUnusedExports(modules: readonly ModuleLinks[], scope: UnusedExportScope): UnusedExport[] {
  const byPath = new Map(modules.map((links) => [links.path, indexModule(links)]));
  const used = new Map<string, Set<string>>();
  const whole = new Set<string>();

  const mark = (file: string, name: string): void => {
    const module = byPath.get(file);
    const names = used.get(file) ?? new Set<string>();
    if (module === undefined || names.has(name)) return;
    names.add(name);
    used.set(file, names);
    const links = module.byExported.get(name) ?? [];
    for (const link of links) {
      for (const target of link.targets) {
        if (link.imported === "*") markWhole(target);
        else mark(target, link.imported);
      }
    }
    if (links.length === 0 && !module.own.has(name)) for (const target of module.links.stars) mark(target, name);
  };

  const markWhole = (file: string): void => {
    const module = byPath.get(file);
    if (module === undefined || whole.has(file)) return;
    whole.add(file);
    for (const name of module.own) mark(file, name);
    for (const name of module.byExported.keys()) mark(file, name);
    for (const target of module.links.stars) markWhole(target);
  };

  for (const { uses } of modules) {
    for (const use of uses) {
      for (const target of use.targets) {
        if (use.name === "*") markWhole(target);
        else mark(target, use.name);
      }
    }
  }
  for (const root of scope.roots) markWhole(root);

  const unused: UnusedExport[] = [];
  for (const { path, own, reexports } of modules) {
    if (!scope.judged.has(path) || whole.has(path)) continue;
    const reported = new Set<string>();
    for (const { name, line } of [...own, ...reexports.map(({ exported, line: at }) => ({ name: exported, line: at }))]) {
      if (name === "*" || reported.has(name) || used.get(path)?.has(name) === true) continue;
      reported.add(name);
      unused.push({ file: path, name, line });
    }
  }
  return unused.sort((a, b) => compareLocations(a, b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A failure for each unused export `baseline` does not hold, and for each name it holds that is no longer an unused export, sorted by file then line. @internal */
export function validateUnusedExports(unused: readonly UnusedExport[], baseline: HeldUnusedExports | undefined): Finding[] {
  const held = baseline?.held ?? new Map<string, ReadonlySet<string>>();
  const measured = new Map<string, Set<string>>();
  for (const { file, name } of unused) measured.set(file, (measured.get(file) ?? new Set<string>()).add(name));

  const unheld = unused
    .filter(({ file, name }) => held.get(file)?.has(name) !== true)
    .map(({ file, name, line }) =>
      createFailure(
        `\`${name}\` is exported, but no other module imports it — drop the \`export\`, or delete it if this file does not use it either`,
        { file, line },
      ),
    );
  const stale = [...held].flatMap(([file, names]) =>
    [...names]
      .filter((name) => measured.get(file)?.has(name) !== true)
      .map((name) =>
        createFailure(
          `holds \`${name}\` of \`${file}\`, which is no longer an unused export — run the \`validate-unused-exports\` fixer to drop it`,
          { file: baseline?.path ?? "" },
        ),
      ),
  );
  return [...unheld, ...stale].sort(compareLocations);
}
