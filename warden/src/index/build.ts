import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";

import { readLinkDefinitions, stripFences } from "../checks/docs";
import { chunkDocument } from "../corpus/chunk";
import { readHeaderBlock, extractRelations } from "../corpus/relate";
import { renderStatements } from "../rules/render";
import type { Chunk, Relation, SourceDoc } from "../types";

/** What one build did, for a caller reporting it. @public */
export interface BuildReport {
  documents: number;
  chunks: number;
  relations: number;
  unresolved: number;
  /** Citations naming more than one indexed document, each with the ids it named. */
  ambiguous: readonly { from: string; raw: string; ids: readonly string[] }[];
}

interface Loaded {
  doc: SourceDoc;
  chunks: Chunk[];
  relations: Relation[];
}

function readLinkDestinations(source: string): Map<string, string> {
  return new Map([...readLinkDefinitions(stripFences(source))].map(([id, definition]) => [id, definition.destination]));
}

/** Reads and parses every document with each rule marker's statement rendered, resolving relations against the whole set. @public */
export function loadCorpusDocuments(
  sources: readonly SourceDoc[],
  packageName?: string,
  statements: ReadonlyMap<string, string> = new Map(),
): Loaded[] {
  return sources.map((doc) => {
    const source = renderStatements(readFileSync(doc.file, "utf-8"), statements);
    const chunks = chunkDocument(doc, source);
    return { doc, chunks, relations: extractRelations(doc, chunks, readHeaderBlock(source), sources, packageName, readLinkDestinations(source)) };
  });
}

/** Replaces the whole index from `sources`, in one transaction. @public */
export function buildCorpusIndex(
  db: Database,
  sources: readonly SourceDoc[],
  packageName?: string,
  statements: ReadonlyMap<string, string> = new Map(),
): BuildReport {
  const loaded = loadCorpusDocuments(sources, packageName, statements);

  const write = db.transaction(() => {
    db.run("DELETE FROM relation");
    db.run("DELETE FROM chunk");
    db.run("DELETE FROM source");

    const insertSource = db.prepare("INSERT INTO source (corpus, tree, path) VALUES (?, ?, ?) RETURNING id");
    const insertChunk = db.prepare("INSERT INTO chunk (id, source_id, section, gloss) VALUES (?, ?, ?, ?)");
    const insertRelation = db.prepare("INSERT INTO relation (from_id, kind, to_id, raw) VALUES (?, ?, ?, ?)");

    for (const entry of loaded) {
      const { doc } = entry;
      const row = insertSource.get(doc.corpus, doc.tree ?? null, doc.path) as { id: number } | null;
      const sourceId = row?.id ?? 0;
      for (const chunk of entry.chunks) insertChunk.run(chunk.id, sourceId, chunk.section, chunk.gloss);
      for (const relation of entry.relations) insertRelation.run(relation.from, relation.kind, relation.to ?? null, relation.raw);
    }
  });

  write();

  const relations = loaded.flatMap((entry) => entry.relations);
  return {
    documents: loaded.length,
    chunks: loaded.reduce((total, entry) => total + entry.chunks.length, 0),
    relations: relations.length,
    unresolved: relations.filter((relation) => relation.to === undefined).length,
    ambiguous: relations
      .filter((relation) => relation.ambiguous !== undefined)
      .map((relation) => ({ from: relation.from, raw: relation.raw, ids: relation.ambiguous ?? [] })),
  };
}
