import { existsSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";

import { importTargets } from "./package-imports";
import { blankSourceLiterals, extractPlacedStringLiterals, findLineAtIndex, isTestSource, resolveModuleFile } from "./source-scan";
import { NO_PATH_ALIASES, pathAliasTargets } from "./tsconfig-paths";
import type {
  DeclaredGraph,
  EdgeKind,
  EnumerationFinding,
  ExportsMap,
  GraphFinding,
  ImportBinding,
  ImportedName,
  ImportRef,
  ModuleResolution,
  ModuleUrlRef,
  ObservedEdge,
  PackageImports,
  SourceFile,
  SpecifierSite,
  TsconfigPaths,
} from "./types";

const SPECIFIER_EXTENSIONS = [".ts", ".tsx", ".js"];

const STRING_NAME = `"[^"\\n]*"|'[^'\\n]*'`;

const NAME = `[\\p{ID_Start}$_][\\p{ID_Continue}$]*`;

// A string is a member's name only inside braces, so a bare `import "x"` never opens a clause.
const CLAUSE = `(?:[\\p{ID_Continue}$,{}\\s*]|(?<=(?:[{,]|\\b(?:type|as))\\s*)(?:${STRING_NAME})(?=\\s*(?:as\\b|[,}])))*?`;

const GAP = `\\s*`;

const SITE_PATTERNS = [
  new RegExp(`\\bimport\\b(${CLAUSE})\\bfrom${GAP}(["'\`])`, "dgu"),
  new RegExp(`\\bexport\\b(${CLAUSE})\\bfrom${GAP}(["'\`])`, "dgu"),
  /\bimport\s+()(["'`])/dg,
  /\bimport\s*\(\s*()(["'`])/dg,
  /(?<![.\w$])require\s*\(\s*()(["'`])/dg,
];

const DYNAMIC_PATTERNS = new Set([3, 4]);

const IMPORT_FROM = 0;
const EXPORT_FROM = 1;
const BARE_IMPORT = 2;
const IMPORT_CLAUSE = new RegExp(`^(?:(type)(?:\\s+|(?=[{*])))?(?:(${NAME})(?:\\s*,\\s*|$))?(?:\\*\\s*as\\s+(${NAME})|\\{([^\\{\\}]*)\\})?$`, "du");
const EXPORT_CLAUSE = new RegExp(`^(?:(type)\\s*)?(?:\\*(?:\\s*as\\s+(${NAME}|${STRING_NAME}))?|\\{([^\\{\\}]*)\\})$`, "du");
const CLAUSE_MEMBER = new RegExp(`^(?:(type)\\s+(?!as(?:\\s|$)))?(${NAME}|${STRING_NAME})(?:\\s*\\bas\\s*(${NAME}|${STRING_NAME}))?$`, "u");
const CLAUSE_PART = /[^,]+/g;

interface MaskedSource {
  masked: string;
  literals: Map<number, string>;
  prefixes: Set<number>;
}

function maskSource(source: string): MaskedSource {
  const literals = new Map<number, string>();
  const prefixes = new Set<number>();
  for (const { start, text } of extractPlacedStringLiterals(source)) {
    const opener = source[start - 1];
    if (opener === "`" || (opener !== "/" && source[start + text.length] === opener)) literals.set(start - 1, text);
    if (opener === "`" && source[start + text.length] === "$") prefixes.add(start - 1);
  }
  return { masked: blankSourceLiterals(source), literals, prefixes };
}

function isTypeMember(member: string): boolean {
  if (/^type\s+as\b/.test(member)) return false;
  return /^type\s+\S/.test(member);
}

function clauseKind(clause: string): EdgeKind {
  const text = clause.trim();
  // A mixed `import { type A, B }` still emits a runtime import, so only an all-type clause is a type edge.
  // `import type from` binds the default export to the name `type`, a value.
  if (/^type\b(?!\s*(?:,|$))/.test(text)) return "type";

  const brace = text.match(/^\{([\s\S]*)\}$/);
  if (!brace) return "value";

  const members = (brace[1] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (members.length === 0) return "value";
  return members.every(isTypeMember) ? "type" : "value";
}

function edgeKey(from: string, to: string): string {
  // The separator is written as an escape, never a literal NUL: a literal makes `file` report this source as binary and `grep` skip it.
  return `${from}\u0000${to}`;
}

interface ScannedSite {
  pattern: number;
  keywordAt: number;
  clauseAt: number;
  quoteAt: number;
  clause: string;
  specifier: string;
  prefix: boolean;
}

function restoreNames(clause: string, clauseAt: number, literals: ReadonlyMap<number, string>): string {
  return clause.replace(
    /(["'])[^"'\n]*\1/g,
    (name, quote: string, at: number) => `${quote}${literals.get(clauseAt + at) ?? name.slice(1, -1)}${quote}`,
  );
}

function scanSites(source: string): ScannedSite[] {
  const { masked, literals, prefixes } = maskSource(source);
  const sites: ScannedSite[] = [];

  for (let p = 0; p < SITE_PATTERNS.length; p++) {
    const site = SITE_PATTERNS[p];
    if (site === undefined) continue;
    const pattern = new RegExp(site.source, site.flags);
    for (const match of masked.matchAll(pattern)) {
      const quoteAt = match.indices?.[2]?.[0];
      if (quoteAt === undefined) continue;
      const specifier = literals.get(quoteAt);
      if (specifier === undefined) continue;
      const clauseAt = match.indices?.[1]?.[0] ?? match.index;
      sites.push({
        pattern: p,
        keywordAt: match.index,
        clauseAt,
        quoteAt,
        clause: restoreNames(match[1] ?? "", clauseAt, literals),
        specifier,
        prefix: prefixes.has(quoteAt),
      });
    }
  }

  return sites;
}

function nearestSites(sites: readonly ScannedSite[]): ScannedSite[] {
  const byQuote = new Map<number, ScannedSite>();
  for (const site of sites) {
    const kept = byQuote.get(site.quoteAt);
    if (kept === undefined || site.keywordAt > kept.keywordAt) byQuote.set(site.quoteAt, site);
  }
  return [...byQuote.values()].sort((a, b) => a.quoteAt - b.quoteAt);
}

function importSites(source: string, dynamic: boolean): ImportRef[] {
  const sites = nearestSites(scanSites(source).filter((site) => dynamic || !DYNAMIC_PATTERNS.has(site.pattern)));
  return sites.map((site) => ({
    line: findLineAtIndex(source, site.quoteAt),
    specifier: site.specifier,
    kind: DYNAMIC_PATTERNS.has(site.pattern) ? "value" : clauseKind(site.clause),
  }));
}

/** Every module specifier `source` depends on, including re-exports, dynamic imports and `require()` calls, in source order. */
export function parseImports(source: string): ImportRef[] {
  return importSites(source, true);
}

/** Every specifier a static import or re-export in `source` names, in source order: what loading the module loads. @internal */
export function parseStaticImports(source: string): ImportRef[] {
  return importSites(source, false);
}

type PlacedName = Omit<ImportedName, "line"> & { at: number };

function leadingSpace(text: string): number {
  return text.length - text.trimStart().length;
}

const unquoted = (name: string): string => (/^["']/.test(name) ? name.slice(1, -1) : name);

function parseClauseMembers(body: string, bodyAt: number, typeOnly: boolean): PlacedName[] | null {
  const names: PlacedName[] = [];
  for (const part of body.matchAll(CLAUSE_PART)) {
    const text = part[0].trim();
    if (text === "") continue;
    const m = text.match(CLAUSE_MEMBER);
    const name = m?.[2];
    if (m === null || name === undefined) return null;
    names.push({
      name: unquoted(name),
      alias: unquoted(m[3] ?? name),
      typeOnly: typeOnly || m[1] !== undefined,
      at: bodyAt + part.index + leadingSpace(part[0]),
    });
  }
  return names;
}

function parseImportClause(clause: string): PlacedName[] | null {
  const lead = leadingSpace(clause);
  const m = IMPORT_CLAUSE.exec(clause.trim());
  if (m === null || (m[2] === undefined && m[3] === undefined && m[4] === undefined)) return null;
  const typeOnly = m[1] !== undefined;
  const names: PlacedName[] = [];
  if (m[2] !== undefined) names.push({ name: "default", alias: m[2], typeOnly, at: lead + (m.indices?.[2]?.[0] ?? 0) });
  if (m[3] !== undefined) names.push({ name: "*", alias: m[3], typeOnly, at: lead + (m.indices?.[3]?.[0] ?? 0) });
  if (m[4] !== undefined) {
    const members = parseClauseMembers(m[4], lead + (m.indices?.[4]?.[0] ?? 0), typeOnly);
    if (members === null) return null;
    names.push(...members);
  }
  return names;
}

function parseExportClause(clause: string): PlacedName[] | { typeOnly: boolean } | null {
  const lead = leadingSpace(clause);
  const m = EXPORT_CLAUSE.exec(clause.trim());
  if (m === null) return null;
  const typeOnly = m[1] !== undefined;
  if (m[3] !== undefined) return parseClauseMembers(m[3], lead + (m.indices?.[3]?.[0] ?? 0), typeOnly);
  if (m[2] !== undefined) return [{ name: "*", alias: unquoted(m[2]), typeOnly, at: lead + (m.indices?.[2]?.[0] ?? 0) }];
  return { typeOnly };
}

/** Every import and re-export site in `source`, in source order, with the names each takes from its target. @internal */
export function parseImportBindings(source: string): ImportBinding[] {
  return nearestSites(scanSites(source)).map((site): ImportBinding => {
    const line = findLineAtIndex(source, site.quoteAt);
    const { specifier } = site;
    const placed = (names: readonly PlacedName[]): ImportedName[] =>
      names.map(({ name, alias, typeOnly, at }) => ({ name, alias, typeOnly, line: findLineAtIndex(source, site.clauseAt + at) }));

    if (site.pattern === BARE_IMPORT) return { form: "import", line, specifier, names: [] };
    if (site.pattern === IMPORT_FROM) {
      const names = parseImportClause(site.clause);
      return names === null ? { form: "whole-module", line, specifier } : { form: "import", line, specifier, names: placed(names) };
    }
    if (site.pattern === EXPORT_FROM) {
      const exported = parseExportClause(site.clause);
      if (exported === null) return { form: "whole-module", line, specifier };
      if (Array.isArray(exported)) return { form: "reexport", line, specifier, names: placed(exported) };
      return { form: "reexport-all", line, specifier, typeOnly: exported.typeOnly };
    }
    if (DYNAMIC_PATTERNS.has(site.pattern) && site.prefix) return { form: "dynamic-prefix", line, specifier };
    return { form: "whole-module", line, specifier };
  });
}

const MODULE_URL = /\bnew\s+URL\s*\(\s*()(["'`])/dg;

const MODULE_URL_BASE = /^\s*,\s*import\.meta\.url\s*,?\s*\)/;

/** Every `new URL("…", import.meta.url)` in `source` whose first argument is a plain literal, in source order. @internal */
export function parseModuleUrls(source: string): ModuleUrlRef[] {
  if (!source.includes("import.meta.url")) return [];
  const { masked, literals, prefixes } = maskSource(source);
  const refs: ModuleUrlRef[] = [];
  for (const match of masked.matchAll(new RegExp(MODULE_URL.source, MODULE_URL.flags))) {
    const quoteAt = match.indices?.[2]?.[0];
    const specifier = quoteAt === undefined ? undefined : literals.get(quoteAt);
    if (quoteAt === undefined || specifier === undefined || prefixes.has(quoteAt)) continue;
    if (!MODULE_URL_BASE.test(masked.slice(quoteAt + specifier.length + 2))) continue;
    refs.push({ line: findLineAtIndex(source, quoteAt), specifier });
  }
  return refs;
}

/** The namespace owning a repo-relative file by longest prefix under `sourceDir`, or `null` when it sits outside every namespace. */
export function findOwningNamespace(file: string, dirs: readonly string[], sourceDir = "src"): string | null {
  const normalized = posix.normalize(file);
  const prefix = `${posix.normalize(sourceDir)}/`;
  if (!normalized.startsWith(prefix)) return null;
  const relative = normalized.slice(prefix.length);

  let best: string | null = null;
  for (const dir of dirs) {
    if (relative !== dir && !relative.startsWith(`${dir}/`)) continue;
    if (best === null || dir.length > best.length) best = dir;
  }
  return best;
}

/** A specifier as a repo-relative path with its extension stripped, or `null` when it is external. */
export function parseSpecifierPath(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;

  const joined = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const extension = SPECIFIER_EXTENSIONS.find((ext) => joined.endsWith(ext));
  return extension ? joined.slice(0, -extension.length) : joined;
}

/** Every published subpath spelled as a self-import, to the repo-relative file it exports; empty without a package name. */
export function publishedSubpaths(packageName: string | undefined, exports: ExportsMap | undefined): Map<string, string> {
  const found = new Map<string, string>();
  if (packageName === undefined || exports === undefined) return found;
  for (const [subpath, value] of Object.entries(exports)) {
    const target = typeof value === "string" ? value : (value.import ?? value.types);
    if (target === undefined) continue;
    found.set(`${packageName}${subpath.slice(1)}`, target.startsWith("./") ? target.slice(2) : target);
  }
  return found;
}

function specifierTargets(
  fromFile: string,
  specifier: string,
  imports: PackageImports,
  published: ReadonlyMap<string, string>,
  aliases: TsconfigPaths,
): string[] {
  const resolved = parseSpecifierPath(fromFile, specifier);
  if (resolved !== null) return [resolved];
  const mapped = [...importTargets(imports, specifier), ...pathAliasTargets(aliases, specifier)];
  if (mapped.length > 0) return mapped;
  const self = published.get(specifier);
  return self === undefined ? [] : [self];
}

function existingModuleFile(root: string, path: string): string | null {
  const normalized = posix.normalize(path);
  if (normalized === ".." || normalized.startsWith("../")) return null;
  const full = resolve(root, normalized);
  if (posix.extname(normalized) !== "" && existsSync(full) && statSync(full).isFile()) return normalized;
  const found = resolveModuleFile(root, stripSpecifierExtension(normalized));
  return found === null ? null : posix.normalize(found);
}

const resolvedSpecifiers = new WeakMap<ModuleResolution, Map<string, readonly string[]>>();

/** Every existing repo-relative file a specifier loads, sorted and memoised per resolution; none when it is external, unmapped or leaves the root. @internal */
export function resolveSpecifierFiles(resolution: ModuleResolution, site: SpecifierSite): readonly string[] {
  let byKey = resolvedSpecifiers.get(resolution);
  if (byKey === undefined) {
    byKey = new Map();
    resolvedSpecifiers.set(resolution, byKey);
  }
  const key = edgeKey(posix.dirname(site.file), site.specifier);
  const cached = byKey.get(key);
  if (cached !== undefined) return cached;

  const candidates =
    parseSpecifierPath(site.file, site.specifier) === null
      ? specifierTargets(site.file, site.specifier, resolution.imports, resolution.published, resolution.aliases)
      : [posix.join(posix.dirname(site.file), site.specifier)];
  const files = Object.freeze([...new Set(candidates.flatMap((path) => existingModuleFile(resolution.root, path) ?? []))].sort());
  byKey.set(key, files);
  return files;
}

/** Every listed file a template-literal specifier's static prefix can load: under the relative path it starts, or a self-import subpath it opens. @internal */
export function findSpecifierPrefixFiles(resolution: ModuleResolution, site: SpecifierSite, files: readonly string[]): readonly string[] {
  const found =
    parseSpecifierPath(site.file, site.specifier) === null
      ? [...resolution.published].flatMap(([key, target]) => (key.startsWith(site.specifier) ? [target] : []))
      : files.filter((file) => file.startsWith(posix.join(posix.dirname(site.file), site.specifier)));
  const listed = new Set(files);
  return [...new Set(found)].filter((file) => listed.has(file)).sort();
}

/** The observed dependency graph: source namespace to target namespace to the edge between them. */
export function buildGraph(
  files: readonly SourceFile[],
  dirs: readonly string[],
  imports: PackageImports = {},
  published: ReadonlyMap<string, string> = new Map(),
  aliases: TsconfigPaths = NO_PATH_ALIASES,
  sourceDir = "src",
): Map<string, Map<string, ObservedEdge>> {
  const graph = new Map<string, Map<string, ObservedEdge>>();

  for (const file of files) {
    if (isTestSource(file.path)) continue;
    const from = findOwningNamespace(file.path, dirs, sourceDir);
    if (from === null) continue;

    for (const ref of parseImports(file.source)) {
      for (const path of specifierTargets(file.path, ref.specifier, imports, published, aliases)) {
        const to = findOwningNamespace(path, dirs, sourceDir);
        if (to === null || to === from) continue;
        recordEdge(graph, from, to, { kind: ref.kind, file: file.path, line: ref.line });
      }
    }
  }

  return graph;
}

function recordEdge(graph: Map<string, Map<string, ObservedEdge>>, from: string, to: string, edge: ObservedEdge): void {
  let targets = graph.get(from);
  if (!targets) {
    targets = new Map<string, ObservedEdge>();
    graph.set(from, targets);
  }

  const existing = targets.get(to);
  if (!existing || (existing.kind === "type" && edge.kind === "value")) targets.set(to, edge);
}

function sortedKeys<T>(record: Record<string, T>): string[] {
  return Object.keys(record).sort();
}

/** Every disagreement between the observed graph and the declaration. */
export function diffGraph(
  observed: Map<string, Map<string, ObservedEdge>>,
  declared: DeclaredGraph,
  namespaces: readonly string[],
): GraphFinding[] {
  const known = new Set(namespaces);
  const primitives = new Set(declared.primitives);
  const leaf = new Set(declared.leaf);
  const findings: GraphFinding[] = [];

  for (const from of sortedKeys(declared.edges)) {
    if (!known.has(from)) {
      findings.push({
        kind: "unknown-namespace",
        from,
        detail: `\`EDGES\` declares edges out of \`${from}\`, which owns no \`mod.ts\` export subpath — remove \`EDGES["${from}"]\`, or give \`${from}\` a subpath in \`package.json\` \`exports\``,
      });
    }
    const declaredTargets = declared.edges[from];
    if (declaredTargets === undefined) continue;
    for (const to of sortedKeys(declaredTargets)) {
      if (known.has(to)) continue;
      findings.push({
        kind: "unknown-namespace",
        from,
        to,
        detail: `\`EDGES["${from}"]\` names the target \`${to}\`, which owns no \`mod.ts\` export subpath — remove that entry, or give \`${to}\` a subpath in \`package.json\` \`exports\``,
      });
    }
  }

  const seen = new Set<string>();

  for (const from of [...observed.keys()].sort()) {
    const targets = observed.get(from) as Map<string, ObservedEdge>;
    for (const to of [...targets.keys()].sort()) {
      if (primitives.has(to)) continue;
      const edge = targets.get(to) as ObservedEdge;
      seen.add(edgeKey(from, to));

      if (primitives.has(from)) {
        findings.push({
          kind: "primitive-escape",
          from,
          to,
          file: edge.file,
          line: edge.line,
          detail: `\`${from}\` is a foundational primitive in \`PRIMITIVES\` but imports \`${to}\`, which is not — the primitive set is closed, and an edge out of it puts every consumer of \`${from}\` behind \`${to}\`; remove the import`,
        });
        continue;
      }

      if (leaf.has(from)) {
        findings.push({
          kind: "leaf-edge",
          from,
          to,
          file: edge.file,
          line: edge.line,
          detail: `\`${from}\` is declared leaf in \`LEAF\` but imports \`${to}\` — remove the import, or drop \`${from}\` from \`LEAF\` and declare the edge in \`EDGES\``,
        });
      }

      const declaredKind = declared.edges[from]?.[to];
      if (declaredKind === undefined) {
        findings.push({
          kind: "undeclared-edge",
          from,
          to,
          file: edge.file,
          line: edge.line,
          detail: `\`${from}\` imports \`${to}\` but \`EDGES\` declares no such edge — add \`"${to}": "${edge.kind}"\` to \`EDGES["${from}"]\`, or remove the import`,
        });
        continue;
      }

      if (declaredKind !== edge.kind) {
        const remedy =
          edge.kind === "value"
            ? `make the import \`import type\`, or change \`EDGES["${from}"]["${to}"]\` to \`"value"\``
            : `change \`EDGES["${from}"]["${to}"]\` to \`"type"\``;
        findings.push({
          kind: "kind-mismatch",
          from,
          to,
          file: edge.file,
          line: edge.line,
          detail: `\`${from}\` imports \`${to}\` as a \`${edge.kind}\` edge but \`EDGES\` declares \`${declaredKind}\` — ${remedy}`,
        });
      }
    }
  }

  for (const from of sortedKeys(declared.edges)) {
    const declaredTargets = declared.edges[from];
    if (declaredTargets === undefined) continue;
    for (const to of sortedKeys(declaredTargets)) {
      if (seen.has(edgeKey(from, to))) continue;
      const reason = primitives.has(to)
        ? `\`${to}\` is a foundational primitive in \`PRIMITIVES\`, and an import of one is not an edge`
        : `no non-test source file imports it`;
      findings.push({
        kind: "absent-edge",
        from,
        to,
        detail: `\`EDGES\` declares \`${from}\` → \`${to}\` but ${reason} — remove \`"${to}"\` from \`EDGES["${from}"]\``,
      });
    }
  }

  return findings;
}

function stripSpecifierExtension(path: string): string {
  const extension = SPECIFIER_EXTENSIONS.find((ext) => path.endsWith(ext));
  return extension ? path.slice(0, -extension.length) : path;
}

/** Every import reaching a file of a narrowed edge's target that the narrowing does not admit, and every narrowing that names no real edge or file. */
export function diffEdgeModules(
  files: readonly SourceFile[],
  declared: DeclaredGraph,
  namespaces: readonly string[],
  imports: PackageImports = {},
  published: ReadonlyMap<string, string> = new Map(),
  aliases: TsconfigPaths = NO_PATH_ALIASES,
  sourceDir = "src",
): GraphFinding[] {
  const modules = declared.modules ?? {};
  const sources = new Set(files.filter((file) => !isTestSource(file.path)).map((file) => file.path));
  const findings: GraphFinding[] = [];

  for (const from of sortedKeys(modules)) {
    const targets = modules[from] ?? {};
    for (const to of sortedKeys(targets)) {
      if (declared.edges[from]?.[to] === undefined) {
        findings.push({
          kind: "module-edge",
          from,
          to,
          detail: `\`EDGE_MODULES\` narrows \`${from}\` → \`${to}\`, which \`EDGES\` does not declare — declare the edge, or remove \`EDGE_MODULES["${from}"]["${to}"]\``,
        });
      }
      for (const module of targets[to] ?? []) {
        if (sources.has(module) && findOwningNamespace(module, namespaces, sourceDir) === to) continue;
        findings.push({
          kind: "module-edge",
          from,
          to,
          detail: `\`EDGE_MODULES["${from}"]["${to}"]\` names \`${module}\`, which is no source of \`${to}\` — name a module inside it`,
        });
      }
    }
  }

  for (const file of files) {
    if (isTestSource(file.path)) continue;
    const from = findOwningNamespace(file.path, namespaces, sourceDir);
    const targets = from === null ? undefined : modules[from];
    if (from === null || targets === undefined) continue;

    for (const ref of parseImports(file.source)) {
      for (const path of specifierTargets(file.path, ref.specifier, imports, published, aliases)) {
        const to = findOwningNamespace(path, namespaces, sourceDir);
        const admitted = to === null || to === from ? undefined : targets[to];
        if (to === null || admitted === undefined) continue;
        if (admitted.some((module) => stripSpecifierExtension(module) === stripSpecifierExtension(path))) continue;
        findings.push({
          kind: "module-edge",
          from,
          to,
          file: file.path,
          line: ref.line,
          detail: `\`${from}\` imports \`${path}\`, but \`EDGE_MODULES\` admits \`${from}\` into \`${to}\` only through ${admitted.map((module) => `\`${module}\``).join(", ")} — import from it, or name the module there`,
        });
      }
    }
  }

  return findings;
}

const COMPOSES_TABLE = /^\|\s*Namespace\s*\|\s*Composes\s*\|/;

const CLASSIFICATION_COLUMN = /^\|.*\|\s*(?:Category|Classification)\s*\|/;

function escapeRegex(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function namespacePathPattern(namespaces: readonly string[], sourceDir: string): RegExp | null {
  if (namespaces.length === 0) return null;
  const alternatives = [...namespaces]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join("|");
  return new RegExp(`(?:${escapeRegex(sourceDir)}/|@[\\w.-]+/[\\w.-]+/)(?:${alternatives})(?=[/\`\\s|]|$)`);
}

/** Every enumeration the data files or a namespace's README own, anywhere in the document, in line order. */
export function findEnumerations(lines: readonly string[], namespaces: readonly string[], sourceDir = "src"): EnumerationFinding[] {
  const catalogRow = namespacePathPattern(namespaces, sourceDir);
  const findings: EnumerationFinding[] = [];
  let tableReported = false;

  for (const [index, line] of lines.entries()) {
    const isTableRow = line.trimStart().startsWith("|");
    if (!isTableRow) tableReported = false;

    if (COMPOSES_TABLE.test(line)) findings.push({ kind: "composes-table", line: index + 1 });
    if (CLASSIFICATION_COLUMN.test(line)) findings.push({ kind: "classification-column", line: index + 1 });

    if (!isTableRow || tableReported || catalogRow === null || !catalogRow.test(line)) continue;
    findings.push({ kind: "catalog-table", line: index + 1 });
    tableReported = true;
  }

  return findings;
}
