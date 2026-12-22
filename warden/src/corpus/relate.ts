import { posix } from "node:path";

import { findSubpathCitations, parseDeferrals } from "../checks/docs-parse";
import { type Chunk, type Corpus, CORPORA, type Relation, type SourceDoc } from "../types";
import { deriveSourceId } from "./ident";

const LINK_CLOSE = "`?(?:\\]\\[([^\\]]+)\\]|(?:#[^)\\s]*)?\\))?";
const CITATION = new RegExp(`((?:[A-Za-z0-9_-]+/)?[A-Z_]+\\.md)${LINK_CLOSE}\\s+§([0-9][A-Za-z0-9]*)`, "g");
// A deferral is spelled from the repository root, where the canon sits under a `canon/` directory the index does not name.
const CANON_SPELLING = /(?:^|\/)canon\/((?:shared|libs|apps)\/.+)$/;

function readCitedSpelling(
  text: string,
  id: string | undefined,
  definitions: ReadonlyMap<string, string>,
  doc: SourceDoc,
  sources: readonly SourceDoc[],
): string {
  const destination = id === undefined ? undefined : definitions.get(id.toLowerCase());
  if (destination === undefined) return text;
  const href = destination.split("#")[0] ?? "";
  // The full path names one document where the last two segments may name several.
  const fullPath = posix.normalize(posix.join(posix.dirname(doc.path), href));
  if (sources.some((source) => source.corpus === doc.corpus && source.path === fullPath)) return fullPath;
  const segments = href.split("/").filter((part) => part !== "" && part !== "." && part !== "..");
  return segments.slice(-2).join("/");
}

const LIBRARY_CORPORA: readonly Corpus[] = ["dependency", "canon"];

const DOCS_PREFIX = "docs/";

/** What a cited `[tree/]DOC.md` spelling named. @public */
export type Resolution = { kind: "resolved"; id: string } | { kind: "ambiguous"; ids: readonly string[] } | { kind: "none" };

/** Resolves a cited `[tree/]DOC.md` spelling to a resolution, an ambiguity, or nothing. @public */
export function resolveCitation(cited: string, sources: readonly SourceDoc[], from?: SourceDoc): Resolution {
  const pool = from?.corpus === "dependency" ? sources.filter((doc) => LIBRARY_CORPORA.includes(doc.corpus)) : sources;
  const find = (spelling: string) =>
    pool.filter((doc) => doc.path === spelling || doc.path.endsWith(`/${spelling}`) || `${doc.tree}/${doc.path}` === spelling);

  let matches = find(cited);
  if (matches.length === 0 && from?.corpus === "dependency" && cited.startsWith(DOCS_PREFIX)) matches = find(cited.slice(DOCS_PREFIX.length));
  const only = matches[0];
  if (only === undefined) return { kind: "none" };
  if (matches.length === 1) return { kind: "resolved", id: deriveSourceId(only.corpus, only.path) };

  // The list is built from the citing document, so a spelling with no citing document has no list
  // and stays ambiguous — there is nothing to prefer it towards.
  const tiers: ((doc: SourceDoc) => boolean)[] = [];
  if (from !== undefined) {
    tiers.push((doc) => doc.corpus === from.corpus && doc.tree === from.tree);
    tiers.push((doc) => doc.corpus === from.corpus);
    // Only where the citing document's own corpus offers no candidate: once it offers several,
    // another corpus is a different document rather than a narrower reading of the same one.
    if (!matches.some((doc) => doc.corpus === from.corpus)) {
      for (const corpus of CORPORA) tiers.push((doc) => doc.corpus === corpus);
    }
  }

  for (const tier of tiers) {
    const candidates = matches.filter(tier);
    const candidate = candidates[0];
    if (candidates.length === 1 && candidate !== undefined) return { kind: "resolved", id: deriveSourceId(candidate.corpus, candidate.path) };
  }
  return { kind: "ambiguous", ids: matches.map((doc) => deriveSourceId(doc.corpus, doc.path)).sort() };
}

/** The source id a cited spelling names, or `undefined` when it names none or more than one. @public */
export function resolveDoc(cited: string, sources: readonly SourceDoc[], from?: SourceDoc): string | undefined {
  const resolution = resolveCitation(cited, sources, from);
  return resolution.kind === "resolved" ? resolution.id : undefined;
}

/** Every edge one document's chunks declare: its frontmatter `defers:` list, every `§N` citation, and every subpath its prose governs. @public */
export function extractRelations(
  doc: SourceDoc,
  chunks: readonly Chunk[],
  header: string,
  sources: readonly SourceDoc[],
  packageName?: string,
  definitions: ReadonlyMap<string, string> = new Map(),
): Relation[] {
  const relations: Relation[] = [];
  const docId = deriveSourceId(doc.corpus, doc.path);

  const seenTargets = new Set<string>();
  for (const { path } of parseDeferrals(header)?.entries ?? []) {
    if (!path.endsWith(".md")) continue;
    const cited = CANON_SPELLING.exec(path)?.[1] ?? path;
    const resolution = resolveCitation(cited, sources, doc);
    const target = resolution.kind === "resolved" ? resolution.id : cited;
    if (seenTargets.has(target)) continue;
    seenTargets.add(target);
    relations.push({
      from: docId,
      kind: "defers",
      raw: cited,
      ...(resolution.kind === "resolved" ? { to: resolution.id } : {}),
      ...(resolution.kind === "ambiguous" ? { ambiguous: resolution.ids } : {}),
    });
  }

  for (const chunk of chunks) {
    const seen = new Set<string>();
    for (const match of `${chunk.body}`.matchAll(CITATION)) {
      const cited = readCitedSpelling(match[1] ?? "", match[2], definitions, doc, sources);
      const raw = `${cited} §${match[3] ?? ""}`;
      if (seen.has(raw)) continue;
      seen.add(raw);
      const resolution = resolveCitation(cited, sources, doc);
      relations.push({
        from: chunk.id,
        kind: "cites",
        raw,
        ...(resolution.kind === "resolved" ? { to: `${resolution.id}#${match[3] ?? ""}` } : {}),
        ...(resolution.kind === "ambiguous" ? { ambiguous: resolution.ids } : {}),
      });
    }
  }

  // Prose only: a namespace catalog lists every published subpath, so indexing its table rows would
  // make one section govern the whole codebase.
  if (packageName !== undefined) {
    for (const chunk of chunks) {
      const bound = new Set<string>();
      for (const citation of findSubpathCitations(chunk.body, packageName, { strict: true })) {
        if (citation.kind !== "prose" || bound.has(citation.subpath)) continue;
        bound.add(citation.subpath);
        relations.push({ from: chunk.id, kind: "governs", to: `code:${citation.subpath}`, raw: `${packageName}${citation.raw}` });
      }
    }
  }

  return relations;
}

/** The header block of a document — everything before its first `## `. @public */
export function readHeaderBlock(source: string): string {
  const lines = source.split("\n");
  const first = lines.findIndex((line) => line.startsWith("## "));
  return (first === -1 ? lines : lines.slice(0, first)).join("\n");
}
