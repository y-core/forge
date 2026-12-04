import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { collectFiles } from "../../../src/tooling/gate/checks/source-scan";
import { frontmatter } from "../corpus/chunk";
import { CANON_ROOT } from "../paths";
import { CORPORA, type Tree } from "../types";

interface DocumentRow {
  id: number;
  corpus: string;
  tree: string | null;
  path: string;
  title: string;
  description: string;
}

interface SectionRow {
  id: string;
  section: string;
  title: string;
  gloss: string;
  heading_path: string;
  searchable: number;
}

const SCOPE = { canon: "Every document of the fleet canon", all: "Every governing document — the fleet canon, then this repository's own" };

const FOOTNOTE = "\nGenerated — run `warden catalogue --write` after adding, removing or re-describing a document.\n";

const header = (scope: keyof typeof SCOPE): string => `# Catalogue

${SCOPE[scope]}, with the sentence its own frontmatter uses to describe it. This
is the map an agent is handed before it asks anything: pick a document here, then reach its sections
with \`knowledge_map\`, \`knowledge_search\` or \`warden map <path>\`.
${scope === "canon" ? FOOTNOTE : ""}`;

const MAP_HEADER = `# Map

A section's id is \`<corpus>:<path>#<section>\`, e.g. \`canon:CODE_RULES.md#1a\`. knowledge_map with a \`path\` lists that document's sections.`;

/** The one line a corpus's namespace READMEs under `src/` share, naming each by the path that unfolds it. */
const README_LINE = "- READMEs, one per namespace:";

const TREE_TITLES: Record<string, string> = { shared: "Shared — every repository, whatever its kind", libs: "Libraries", apps: "Applications" };

const CANON_TITLE = "The fleet canon";

const LOCAL_TITLE = "This repository — its own documents";

const DEPENDENCY_TITLE = "The installed library — advisory, and about the library rather than this repository";

/** The heading each corpus groups under in the served catalogue. */
const GROUPS: Record<string, string> = { project: LOCAL_TITLE, dependency: DEPENDENCY_TITLE };

/** What a rendered catalogue covers. @public */
export interface CatalogueScope {
  /** Also list this repository's own documents, under a heading of their own. */
  local?: boolean;
}

/** What the map draws: by default every document on one line, or one document's sections. @internal */
export interface MapScope {
  /** List every section of the document at this path instead, in each corpus that holds one. */
  path?: string;
}

/** How deep one document is drawn: its path alone on its group's README line, its own line, its headings on one more, or one line per section with its id. */
type Depth = "listed" | "line" | "headings" | "outline";

const CORPUS_ORDER = `CASE corpus ${CORPORA.map((corpus, index) => `WHEN '${corpus}' THEN ${index}`).join(" ")} END`;

function documents(db: Database, where: string, ...params: string[]): DocumentRow[] {
  return db
    .query<DocumentRow, string[]>(`SELECT id, corpus, tree, path, title, description FROM source${where} ORDER BY ${CORPUS_ORDER}, tree, path`)
    .all(...params);
}

function sectionsOf(db: Database, source: number): SectionRow[] {
  return db
    .query<SectionRow, [number]>("SELECT id, section, title, gloss, heading_path, searchable FROM chunk WHERE source_id = ? ORDER BY ordinal")
    .all(source);
}

/** A README's closing list of links, which names no subject of its own. */
const NAVIGATIONAL = "~see-also";

/** A `##` heading: its trail has no parent, and it is drawn unless it is a leaf search skips or a list of links, neither holding a subject. */
function topHeadings(rows: readonly SectionRow[]): SectionRow[] {
  return rows.filter((row, index) => {
    if (row.heading_path.includes(" › ") || row.section === NAVIGATIONAL) return false;
    return row.searchable === 1 || rows[index + 1]?.heading_path.includes(" › ") === true;
  });
}

// A gloss is written `Title: what it decides`, so the title is dropped from it rather than printed twice.
function sectionSummary(row: SectionRow): string {
  const rest = row.gloss.startsWith(`${row.title}:`) ? row.gloss.slice(row.title.length + 1).trim() : row.gloss;
  return rest === "" ? row.title : `${row.title} — ${rest}`;
}

function headingLabel(row: SectionRow): string {
  return /^\d+$/.test(row.section) ? `§${row.section} ${row.title}` : row.title;
}

const JOINING_WORDS = new Set(["a", "and", "of", "the"]);

/** A text's words, lower-cased and singular, without the joining words a path leaves out. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "" && !JOINING_WORDS.has(word))
    .map((word) => word.replace(/s$/, ""));
}

/** A title every word of which its path or its description already says, so printing it says nothing new. */
function restatesItself(document: DocumentRow): boolean {
  const said = new Set([...wordsOf(document.path), ...wordsOf(document.description)]);
  return wordsOf(document.title).every((word) => said.has(word));
}

/** One document's own line; the map's line alone drops a title that says nothing new, every deeper drawing keeps it. */
function documentLine(document: DocumentRow, depth: Depth): string {
  const titled = depth !== "line" || !restatesItself(document);
  const described = [titled ? document.title : "", document.description].filter((part) => part !== "").join(": ");
  return described === "" ? `- \`${document.path}\`` : `- \`${document.path}\` — ${described}`;
}

function drawDocument(db: Database, document: DocumentRow, depth: Depth): string[] {
  const lines = [documentLine(document, depth)];
  if (depth === "line") return lines;
  const rows = sectionsOf(db, document.id);
  if (depth === "headings") {
    const tops = topHeadings(rows);
    if (tops.length > 0) lines.push(`  ${tops.map(headingLabel).join(", ")}`);
    return lines;
  }
  for (const row of rows) lines.push(`${row.heading_path.includes(" › ") ? "    " : "  "}${row.id} — ${sectionSummary(row)}`);
  return lines;
}

function groupTitle(document: DocumentRow, local: boolean): string {
  return GROUPS[document.corpus] ?? (local ? CANON_TITLE : (TREE_TITLES[document.tree ?? ""] ?? document.tree ?? "Canon"));
}

/** How one render draws its documents: under which headings, and how deep each. */
interface Drawing {
  local: boolean;
  /** Name the corpus in each heading, which a section line's id is completed with. */
  corpusNamed: boolean;
  depthOf: (document: DocumentRow) => Depth;
}

function draw(db: Database, rows: readonly DocumentRow[], drawing: Drawing): string[] {
  const sections: string[] = [];
  let group: string | null = null;
  let listed: string[] = [];
  const closeGroup = (): void => {
    if (listed.length > 0) sections.push(`${README_LINE} ${listed.join(", ")}`);
    listed = [];
  };
  for (const document of rows) {
    const named = groupTitle(document, drawing.local);
    const title = drawing.corpusNamed ? `${named} — \`${document.corpus}:\`` : named;
    if (title !== group) {
      closeGroup();
      group = title;
      sections.push(`\n## ${title}\n`);
    }
    const depth = drawing.depthOf(document);
    if (depth === "listed") listed.push(`\`${document.path}\``);
    else sections.push(...drawDocument(db, document, depth));
  }
  closeGroup();
  return sections;
}

/** A namespace's README under `src/`, which the map names by path alone: what it holds is that namespace's usage, reached by unfolding it. A root or package README keeps its own described line. */
function isReadme(document: DocumentRow): boolean {
  return /(?:^|\/)src\/.+\/README\.md$/.test(document.path);
}

/** Renders the catalogue — every document with its `##` headings — canon-only by default. @public */
export function renderCatalogue(db: Database, scope: CatalogueScope = {}): string {
  const local = scope.local === true;
  const rows = documents(db, local ? "" : " WHERE corpus = 'canon'");
  return `${[header(local ? "all" : "canon"), ...draw(db, rows, { local, corpusNamed: false, depthOf: () => "headings" })].join("\n")}\n`;
}

/** Renders the map a model picks documents from, or one document's sections; `""` where `path` names no document. @internal */
export function renderMap(db: Database, scope: MapScope = {}): string {
  if (scope.path !== undefined) {
    const rows = documents(db, " WHERE path = ?", scope.path);
    return rows.length === 0
      ? ""
      : `${draw(db, rows, { local: true, corpusNamed: false, depthOf: () => "outline" })
          .join("\n")
          .trimStart()}\n`;
  }
  const rows = documents(db, "");
  return `${[MAP_HEADER, ...draw(db, rows, { local: true, corpusNamed: true, depthOf: (document) => (isReadme(document) ? "listed" : "line") })].join("\n")}\n`;
}

/** The committed catalogue, read off the canon on disk rather than out of an index. @public */
export function renderCanon(canonRoot = CANON_ROOT): string {
  const sections: string[] = [header("canon")];
  for (const tree of ["apps", "libs", "shared"] as Tree[]) {
    const files = collectFiles(canonRoot, tree, (name) => name.endsWith(".md")).sort();
    if (files.length === 0) continue;
    sections.push(`\n## ${TREE_TITLES[tree] ?? tree}\n`);
    for (const entry of files) {
      const { title, description } = frontmatter(readFileSync(resolve(canonRoot, entry), "utf-8"));
      sections.push(`- \`${entry.slice(tree.length + 1)}\` — ${title}: ${description}`);
    }
  }
  return `${sections.join("\n")}\n`;
}
