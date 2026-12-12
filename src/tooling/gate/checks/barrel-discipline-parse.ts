import { posix } from "node:path";

import { createFailure } from "../finding";
import type { Finding } from "../types";
import { parseImportBindings, parseSpecifierPath } from "./namespace-graph-parse";
import { blankSourceLiterals, findLineAtIndex } from "./source-scan";
import type { BarrelEntry, BarrelImporter, BarrelSurface, ExportAlias, ImportBinding, OriginLookup, SymbolOrigin } from "./types";
import { findLocalExports } from "./unused-exports-parse";

const LOCAL_EXPORT_CLAUSE = /\bexport\s*(type\s*)?\{([^{}]*)\}/g;

const CLAUSE_PART = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?\s*$/;

const DEFAULT_OF_IDENTIFIER = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|$)/dgm;

const DECLARATION_KEYWORDS = new Set(["function", "class", "async", "abstract"]);

const VALUE_ALIAS = /\bexport\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*([A-Za-z_$][\w$]*)\s*;/dg;

function clauseAliases(source: string, masked: string): ExportAlias[] {
  const aliases: ExportAlias[] = [];
  for (const match of masked.matchAll(LOCAL_EXPORT_CLAUSE)) {
    const end = match.index + match[0].length;
    if (/^\s*from\b/.test(masked.slice(end, end + 64))) continue;
    const body = match[2] ?? "";
    let offset = match.index + match[0].indexOf("{") + 1;
    for (const part of body.split(",")) {
      const member = CLAUSE_PART.exec(part);
      const local = member?.[1];
      if (member !== null && local !== undefined) {
        const exported = member[2] ?? local;
        const at = offset + part.lastIndexOf(exported);
        aliases.push({ exported, local, line: findLineAtIndex(source, at), kind: "binding" });
      }
      offset += part.length + 1;
    }
  }
  return aliases;
}

/** Every name `source` exports as another binding of its own: `export { a as b }`, `export default a` and `export const b = a`. @internal */
export function findExportAliases(source: string): ExportAlias[] {
  const masked = blankSourceLiterals(source);
  const aliases = clauseAliases(source, masked);
  for (const match of masked.matchAll(DEFAULT_OF_IDENTIFIER)) {
    const local = match[1] ?? "";
    if (DECLARATION_KEYWORDS.has(local)) continue;
    aliases.push({ exported: "default", local, line: findLineAtIndex(source, match.indices?.[1]?.[0] ?? match.index), kind: "binding" });
  }
  for (const match of masked.matchAll(VALUE_ALIAS)) {
    const at = match.indices?.[1]?.[0] ?? match.index;
    aliases.push({ exported: match[1] ?? "", local: match[2] ?? "", line: findLineAtIndex(source, at), kind: "value" });
  }
  return aliases.sort((a, b) => a.line - b.line);
}

/** The barrel whose directory is the longest path-segment prefix of `file`, or `null` when no barrel holds it. @internal */
export function findBarrelOwner(file: string, barrels: readonly string[]): string | null {
  let owner: string | null = null;
  let ownerDir = "";
  for (const barrel of barrels) {
    const dir = posix.dirname(barrel);
    if (file.startsWith(`${dir}/`) && dir.length > ownerDir.length) {
      owner = barrel;
      ownerDir = dir;
    }
  }
  return owner;
}

interface OriginWalk {
  lookup: OriginLookup;
  followValueAliases: boolean;
  memo: Map<string, SymbolOrigin>;
  seen: Set<string>;
}

const originMemos = new WeakMap<OriginLookup, Map<string, SymbolOrigin>>();

function followSpecifier(file: string, specifier: string, imported: string, walk: OriginWalk): SymbolOrigin {
  const target = walk.lookup.resolve(file, specifier)[0];
  if (target !== undefined) return walkOrigin(target, imported, walk);
  if (specifier.startsWith(".")) return { module: parseSpecifierPath(file, specifier) ?? specifier, name: imported, external: false };
  return { module: specifier, name: imported, external: true };
}

interface ParsedModule {
  bindings: ImportBinding[];
  aliases: ExportAlias[];
  locals: ReadonlySet<string>;
}

const parsedModules = new WeakMap<OriginLookup, Map<string, ParsedModule | null>>();

function parseModule(file: string, lookup: OriginLookup): ParsedModule | null {
  let byFile = parsedModules.get(lookup);
  if (byFile === undefined) {
    byFile = new Map();
    parsedModules.set(lookup, byFile);
  }
  if (!byFile.has(file)) {
    const source = lookup.read(file);
    byFile.set(
      file,
      source === undefined
        ? null
        : {
            bindings: parseImportBindings(source),
            aliases: findExportAliases(source),
            locals: new Set(findLocalExports(source, file.endsWith(".tsx") ? "tsx" : "ts").map((exported) => exported.name)),
          },
    );
  }
  return byFile.get(file) ?? null;
}

function traceOrigin(file: string, name: string, walk: OriginWalk): SymbolOrigin {
  const parsed = parseModule(file, walk.lookup);
  if (parsed === null) return { module: file, name, external: false };
  for (const binding of parsed.bindings) {
    const member = binding.form === "reexport" ? binding.names.find((n) => n.alias === name) : undefined;
    if (member !== undefined) return followSpecifier(file, binding.specifier, member.name, walk);
  }
  const alias = parsed.aliases.find((a) => a.exported === name && (walk.followValueAliases || a.kind === "binding"));
  const local = alias?.local ?? name;
  for (const binding of parsed.bindings) {
    const member = binding.form === "import" ? binding.names.find((n) => n.alias === local) : undefined;
    if (member !== undefined) return followSpecifier(file, binding.specifier, member.name, walk);
  }
  if (alias !== undefined && local !== name) return walkOrigin(file, local, walk);
  if (alias === undefined && !parsed.locals.has(name) && name !== "default") {
    for (const binding of parsed.bindings) {
      if (binding.form !== "reexport-all") continue;
      const target = walk.lookup.resolve(file, binding.specifier).find((each) => exportsName(each, name, walk.lookup, new Set()));
      if (target !== undefined) return walkOrigin(target, name, walk);
    }
  }
  return { module: file, name: local, external: false };
}

function exportsName(file: string, name: string, lookup: OriginLookup, seen: Set<string>): boolean {
  if (seen.has(file)) return false;
  seen.add(file);
  const parsed = parseModule(file, lookup);
  if (parsed === null) return false;
  if (parsed.locals.has(name)) return true;
  return parsed.bindings.some((binding) =>
    binding.form === "reexport"
      ? binding.names.some((member) => member.alias === name)
      : binding.form === "reexport-all" && lookup.resolve(file, binding.specifier).some((target) => exportsName(target, name, lookup, seen)),
  );
}

function walkOrigin(file: string, name: string, walk: OriginWalk): SymbolOrigin {
  const key = `${walk.followValueAliases}|${file}#${name}`;
  const known = walk.memo.get(key);
  if (known !== undefined) return known;
  if (walk.seen.has(key)) return { module: file, name, external: false };
  walk.seen.add(key);
  const origin = traceOrigin(file, name, walk);
  walk.memo.set(key, origin);
  return origin;
}

/** The module and name `site` exports at its origin, followed through re-exports and imports, and through value aliases when asked. @internal */
export function findSymbolOrigin(site: { file: string; name: string }, lookup: OriginLookup, followValueAliases: boolean): SymbolOrigin {
  let memo = originMemos.get(lookup);
  if (memo === undefined) {
    memo = new Map();
    originMemos.set(lookup, memo);
  }
  return walkOrigin(site.file, site.name, { lookup, followValueAliases, memo, seen: new Set() });
}

function barrelEntry(barrel: string, at: { name: string; line: number }, specifier: string | null, lookup: OriginLookup): BarrelEntry {
  const site = { file: barrel, name: at.name };
  return {
    name: at.name,
    line: at.line,
    specifier,
    targets: specifier === null ? [] : lookup.resolve(barrel, specifier),
    source: findSymbolOrigin(site, lookup, false),
    identity: findSymbolOrigin(site, lookup, true),
  };
}

/** Every name `barrel` exports, each traced to where it comes from and to the symbol it is; the barrel's own star re-export is skipped, and a star in one of its files is followed. @internal */
export function findBarrelEntries(barrel: string, source: string, lookup: OriginLookup): BarrelEntry[] {
  const entries: BarrelEntry[] = [];
  for (const binding of parseImportBindings(source)) {
    if (binding.form !== "reexport") continue;
    for (const member of binding.names) entries.push(barrelEntry(barrel, { name: member.alias, line: member.line }, binding.specifier, lookup));
  }
  const reexported = new Set(entries.map((entry) => entry.name));
  for (const local of findLocalExports(source)) {
    if (!reexported.has(local.name)) entries.push(barrelEntry(barrel, local, null, lookup));
  }
  return entries.sort((a, b) => a.line - b.line || a.name.localeCompare(b.name));
}

function specifierFinding(surface: BarrelSurface, entry: BarrelEntry, barrels: readonly string[]): Finding | null {
  const at = { file: surface.barrel, line: entry.line };
  const [target] = entry.targets;
  if (target === undefined) {
    if (entry.specifier === null || !entry.specifier.startsWith(".")) return null;
    return createFailure(`re-exports from \`${entry.specifier}\`, which resolves to no file`, at);
  }
  if (findBarrelOwner(target, barrels) === surface.barrel) return null;
  return createFailure(
    `re-exports from \`${entry.specifier}\`, which resolves to \`${target}\` outside this barrel's namespace — a barrel names only its own files; export the names from the barrel that owns the file, and drop them here`,
    at,
  );
}

const REEXPORT_STATEMENT = /\bexport\s+(?:type\s*)?(?:\{[^{}]*[A-Za-z_$][^{}]*\}|\*(?:\s*as\s+[A-Za-z_$][\w$]*)?)\s*from\s*(["'])[^"'\n]*\1\s*;?/g;

const OPENERS = new Set(["(", "[", "{"]);

const CLOSERS = new Set([")", "]", "}"]);

function statementStarts(code: string): number[] {
  const starts: number[] = [];
  let depth = 0;
  let lastAtTop = ";";
  let atLineStart = true;
  for (let index = 0; index < code.length; index++) {
    const char = code[index] ?? "";
    if (char === "\n") atLineStart = true;
    if (/\s/.test(char)) continue;
    const unindented = index === 0 || code[index - 1] === "\n";
    if (depth === 0 && atLineStart && (unindented || lastAtTop === ";" || lastAtTop === "}")) starts.push(index);
    atLineStart = false;
    if (OPENERS.has(char)) depth++;
    else if (CLOSERS.has(char)) depth = Math.max(0, depth - 1);
    if (depth === 0) lastAtTop = char;
  }
  return starts;
}

/** Rule 5: each statement in a barrel that is not a re-export — an import, a declaration, a local export clause or a side effect. @internal */
export function validateBarrelStatements(barrel: string, source: string): Finding[] {
  const residue = blankSourceLiterals(source).replace(REEXPORT_STATEMENT, (statement) => statement.replace(/[^\n]/g, " "));
  return statementStarts(residue).map((index) => {
    const line = findLineAtIndex(source, index);
    const text = (source.split("\n")[line - 1] ?? "").trim();
    const shown = text.length > 60 ? `${text.slice(0, 57)}...` : text;
    return createFailure(
      `holds \`${shown}\`, which is not a re-export — a barrel holds only \`export { … } from\` and \`export type { … } from\` statements; move the code to a file the barrel re-exports`,
      { file: barrel, line },
    );
  });
}

/** Rule 1: each re-export site whose file, or whose name's origin, lies outside the barrel's own namespace. @internal */
export function validateBarrelSources(surface: BarrelSurface, barrels: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  const judgedSpecifiers = new Set<string>();
  for (const entry of surface.entries) {
    const at = { file: surface.barrel, line: entry.line };
    if (entry.specifier !== null) {
      if (judgedSpecifiers.has(entry.specifier)) continue;
      const finding = specifierFinding(surface, entry, barrels);
      if (finding !== null) {
        judgedSpecifiers.add(entry.specifier);
        findings.push(finding);
        continue;
      }
    }
    if (entry.source.external || findBarrelOwner(entry.source.module, barrels) === surface.barrel) continue;
    findings.push(
      entry.specifier === null
        ? createFailure(
            `exports \`${entry.name}\`, which it takes from \`${entry.source.module}\` outside this barrel's namespace — export it from the barrel that owns that file, and drop it here`,
            at,
          )
        : createFailure(
            `re-exports \`${entry.name}\`, which \`${entry.targets[0]}\` passes on from \`${entry.source.module}\` outside this barrel's namespace — export it from the barrel that owns that file, and drop it here`,
            at,
          ),
    );
  }
  return findings;
}

function identityKey(origin: SymbolOrigin): string {
  return `${origin.module}#${origin.name}`;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

/** Rule 2: each name a barrel exports as a second name for a symbol it already exports. @internal */
export function validateBarrelNames(surface: BarrelSurface): Finding[] {
  const findings: Finding[] = [];
  for (const group of groupBy(surface.entries, (entry) => identityKey(entry.identity)).values()) {
    const [first, ...rest] = [...group].sort((a, b) => a.line - b.line);
    if (first === undefined) continue;
    for (const entry of rest) {
      if (entry.name === first.name) continue;
      findings.push(
        createFailure(
          `exports \`${entry.name}\` as a second name for \`${first.name}\` — both are \`${entry.identity.name}\` of \`${entry.identity.module}\`; export it under one name`,
          { file: surface.barrel, line: entry.line },
        ),
      );
    }
  }
  return findings.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** Rule 3: each barrel exporting a symbol another barrel exports too, kept by the barrel that owns its module, else the first by path. @internal */
export function validateSharedSymbols(surfaces: readonly BarrelSurface[], barrels: readonly string[]): Finding[] {
  const placed = surfaces.flatMap((surface) => surface.entries.map((entry) => ({ barrel: surface.barrel, entry })));
  const findings: Finding[] = [];
  for (const group of groupBy(placed, ({ entry }) => identityKey(entry.identity)).values()) {
    const groupBarrels = [...new Set(group.map(({ barrel }) => barrel))].sort();
    if (groupBarrels.length < 2) continue;
    const { identity } = group[0]?.entry ?? { identity: undefined };
    const owner = identity === undefined || identity.external ? null : findBarrelOwner(identity.module, barrels);
    const keeper = owner !== null && groupBarrels.includes(owner) ? owner : groupBarrels[0];
    for (const { barrel, entry } of group) {
      if (barrel === keeper) continue;
      findings.push(
        createFailure(
          `exports \`${entry.name}\`, which \`${keeper}\` exports too — one symbol reaches consumers through one barrel; drop it here`,
          { file: barrel, line: entry.line },
        ),
      );
    }
  }
  return findings.sort((a, b) => (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0));
}

/** Rule 4: an unpublished barrel that an outside importer skips for a file it owns, or that nothing outside its directory imports. @internal */
export function validateUnpublishedBarrel(barrel: string, importers: readonly BarrelImporter[]): Finding[] {
  const at = { file: barrel, line: 1 };
  const skipping = importers.filter((importer) => importer.target !== barrel);
  const [first] = skipping;
  if (first !== undefined) {
    return [
      createFailure(
        `unpublished barrel its importers skip — \`${first.file}\` imports \`${first.target}\` directly; delete the barrel and point every importer at the file it uses`,
        { ...at, detail: skipping.slice(0, 5).map((importer) => `${importer.file}:${importer.line} imports ${importer.target}`) },
      ),
    ];
  }
  if (importers.length === 0) return [createFailure("unpublished barrel that nothing outside its directory imports — delete it", at)];
  return [];
}
