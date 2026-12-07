import { posix } from "node:path";

import { importTargets } from "./package-imports";
import { isTestSource, findLineAtIndex } from "./source-scan";
import { NO_PATH_ALIASES, pathAliasTargets } from "./tsconfig-paths";
import type {
  DeclaredGraph,
  EdgeKind,
  EnumerationFinding,
  ExportsMap,
  GraphFinding,
  ImportRef,
  ObservedEdge,
  PackageImports,
  SourceFile,
  TsconfigPaths,
} from "./types";

/** Filler for masked comment and literal interiors: same length, never a quote, never whitespace. */
const MASK = "\u0001";

/** Extensions a specifier may carry that must be stripped before namespace attribution. */
const SPECIFIER_EXTENSIONS = [".ts", ".tsx", ".js"];

/** Characters an import/export clause may contain between the keyword and its `from`. */
const CLAUSE = `[A-Za-z0-9_$,{}\\s*${MASK}]*?`;

/** What may separate `from` from its specifier: whitespace, or a masked comment. */
const GAP = `[\\s${MASK}]*`;

/** The import and export forms, each capturing the opening quote because literal interiors are masked. */
const SITE_PATTERNS = [
  new RegExp(`\\bimport\\b(${CLAUSE})\\bfrom${GAP}(["'\`])`, "gd"),
  new RegExp(`\\bexport\\b(${CLAUSE})\\bfrom${GAP}(["'\`])`, "gd"),
  /\bimport\s+()(["'`])/dg,
  /\bimport\s*\(\s*()(["'`])/dg,
];

/** Index of the pattern producing dynamic `import(…)` sites, which are always value edges. */
const DYNAMIC_PATTERN = 3;

/** Punctuation after which a `/` opens a regex literal rather than dividing. */
const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "~", "^", "<", ">"]);

// Without these keywords `return /["']/` reads as a division followed by an unterminated string.
/** Keywords after which a `/` opens a regex literal. */
const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "case", "in", "of", "do", "else", "yield", "await", "delete", "void", "new"]);

/** The masked source plus the text of every string literal, keyed by its opening quote's index. */
interface MaskedSource {
  masked: string;
  literals: Map<number, string>;
}

/** Whether the `/` at `index` opens a regex literal, judged from the preceding significant token. */
function opensRegex(text: string, index: number): boolean {
  let i = index - 1;
  while (i >= 0 && /\s/.test(text[i] ?? "")) i--;
  const prev = text[i];
  if (i < 0 || prev === undefined) return true;
  if (REGEX_PRECEDERS.has(prev)) return true;
  if (!/[A-Za-z0-9_$]/.test(prev)) return false;

  let start = i;
  while (start >= 0 && /[A-Za-z0-9_$]/.test(text[start] ?? "")) start--;
  return REGEX_KEYWORDS.has(text.slice(start + 1, i + 1));
}

/** Blanks out comments, literal interiors, and regex literals, preserving every character position. @internal */
export function maskSource(source: string): MaskedSource {
  const out: string[] = [];
  const literals = new Map<number, string>();
  const fill = (text: string) => text.replace(/[^\n]/g, MASK);

  let i = 0;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end < 0 ? source.length : end;
      out.push(fill(source.slice(i, stop)));
      i = stop;
      continue;
    }

    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out.push(fill(source.slice(i, stop)));
      i = stop;
      continue;
    }

    if (char === "/" && opensRegex(source, i)) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        const c = source[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === "\n") break;
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) break;
        j++;
      }
      if (j < source.length && source[j] === "/") {
        out.push("/", fill(source.slice(i + 1, j)), "/");
        i = j + 1;
        continue;
      }
    }

    if (char === '"' || char === "'" || char === "`") {
      let j = i + 1;
      while (j < source.length) {
        const c = source[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === char) break;
        if (c === "\n" && char !== "`") break;
        j++;
      }
      const closed = j < source.length && source[j] === char;
      const body = source.slice(i + 1, j);
      out.push(char, fill(body), closed ? char : "");
      if (closed) literals.set(i, body);
      i = closed ? j + 1 : j;
      continue;
    }

    out.push(char ?? "");
    i++;
  }

  return { masked: out.join(""), literals };
}

// `{ type as t }` imports a binding *named* `type` under an alias, so the `as` form is excluded.
/** Whether a single brace member is type-only. */
function isTypeMember(member: string): boolean {
  if (/^type\s+as\b/.test(member)) return false;
  return /^type\s+\S/.test(member);
}

// A mixed `import { type A, B }` still emits a runtime import, so it is not a type edge.
/** The kind of one static site, from its clause text. */
function clauseKind(clause: string): EdgeKind {
  const text = clause.trim();
  if (/^type\b/.test(text)) return "type";

  const brace = text.match(/^\{([\s\S]*)\}$/);
  if (!brace) return "value";

  const members = (brace[1] ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (members.length === 0) return "value";
  return members.every(isTypeMember) ? "type" : "value";
}

/** One `from → to` edge as a Set key. */
function edgeKey(from: string, to: string): string {
  // The separator is written as an escape, never a literal NUL: a literal makes `file` report this source as binary and `grep` skip it.
  return `${from}\u0000${to}`;
}

function importSites(source: string, dynamic: boolean): ImportRef[] {
  const { masked, literals } = maskSource(source);
  const byIndex = new Map<number, ImportRef>();

  for (let p = 0; p < SITE_PATTERNS.length; p++) {
    const site = SITE_PATTERNS[p];
    if (site === undefined || (!dynamic && p === DYNAMIC_PATTERN)) continue;
    const pattern = new RegExp(site.source, site.flags);
    for (const match of masked.matchAll(pattern)) {
      const quoteAt = match.indices?.[2]?.[0];
      if (quoteAt === undefined) continue;
      const specifier = literals.get(quoteAt);
      if (specifier === undefined) continue;

      const kind = p === DYNAMIC_PATTERN ? "value" : clauseKind(match[1] ?? "");
      const existing = byIndex.get(quoteAt);
      if (existing && existing.kind === "value") continue;
      byIndex.set(quoteAt, { line: findLineAtIndex(source, quoteAt), specifier, kind });
    }
  }

  return [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, ref]) => ref);
}

/** Every module specifier `source` depends on, including re-exports and dynamic imports, in source order. */
export function parseImports(source: string): ImportRef[] {
  return importSites(source, true);
}

/** Every specifier a static import or re-export in `source` names, in source order: what loading the module loads. @internal */
export function parseStaticImports(source: string): ImportRef[] {
  return importSites(source, false);
}

/** The namespace owning a repo-relative file by longest prefix, or `null` when it sits outside every namespace. */
export function resolveOwningNamespace(file: string, dirs: readonly string[]): string | null {
  const normalized = posix.normalize(file);
  if (!normalized.startsWith("src/")) return null;
  const relative = normalized.slice("src/".length);

  let best: string | null = null;
  for (const dir of dirs) {
    if (relative !== dir && !relative.startsWith(`${dir}/`)) continue;
    if (best === null || dir.length > best.length) best = dir;
  }
  return best;
}

/** A specifier as a repo-relative path with its extension stripped, or `null` when it is external. */
export function resolveSpecifier(fromFile: string, specifier: string): string | null {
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
  const resolved = resolveSpecifier(fromFile, specifier);
  if (resolved !== null) return [resolved];
  const mapped = [...importTargets(imports, specifier), ...pathAliasTargets(aliases, specifier)];
  if (mapped.length > 0) return mapped;
  const self = published.get(specifier);
  return self === undefined ? [] : [self];
}

/** The observed dependency graph: source namespace to target namespace to the edge between them. */
export function buildGraph(
  files: readonly SourceFile[],
  dirs: readonly string[],
  imports: PackageImports = {},
  published: ReadonlyMap<string, string> = new Map(),
  aliases: TsconfigPaths = NO_PATH_ALIASES,
): Map<string, Map<string, ObservedEdge>> {
  const graph = new Map<string, Map<string, ObservedEdge>>();

  for (const file of files) {
    if (isTestSource(file.path)) continue;
    const from = resolveOwningNamespace(file.path, dirs);
    if (from === null) continue;

    for (const ref of parseImports(file.source)) {
      for (const path of specifierTargets(file.path, ref.specifier, imports, published, aliases)) {
        const to = resolveOwningNamespace(path, dirs);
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

/** Sorted keys, so a findings list is a function of the graph and not of insertion order. */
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
        if (sources.has(module) && resolveOwningNamespace(module, namespaces) === to) continue;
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
    const from = resolveOwningNamespace(file.path, namespaces);
    const targets = from === null ? undefined : modules[from];
    if (from === null || targets === undefined) continue;

    for (const ref of parseImports(file.source)) {
      for (const path of specifierTargets(file.path, ref.specifier, imports, published, aliases)) {
        const to = resolveOwningNamespace(path, namespaces);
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

/** The header row of the enumeration table that `EDGES` replaced. */
const COMPOSES_TABLE = /^\|\s*Namespace\s*\|\s*Composes\s*\|/;

/** A catalog header row carrying leaf/integration or side-effect status as a column. */
const CLASSIFICATION_COLUMN = /^\|.*\|\s*(?:Category|Classification)\s*\|/;

/** A regex source matching `text` literally. */
function escapeRegex(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** A matcher for a line naming a namespace's source directory or package subpath, or `null` for an empty set. */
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
