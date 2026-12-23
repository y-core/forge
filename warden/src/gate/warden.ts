import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createCheckResult, createFailure, createEmptyScanResult, createWarning } from "../../../src/tooling/gate/finding";
import type { CheckResult, Finding } from "../../../src/tooling/gate/types";
import { renderCanon } from "../catalogue/render";
import { type DependencyOptions, resolveDependencyRoot } from "../corpus/dependency";
import { deriveSourceId } from "../corpus/ident";
import { listCanonSources, discoverCorpusSources, deriveRepoRelativePath } from "../corpus/source";
import { type BuildReport, buildCorpusIndex, loadCorpusDocuments } from "../index/build";
import { openDatabase } from "../index/db";
import { listUnresolvedRelations } from "../index/unresolved";
import { canonDir, readPackageName } from "../paths";
import { readRuleStatements } from "../rules/render";
import { type Corpus, CORPORA, type SourceDoc, type Tree } from "../types";

/** What the index check needs to know about the project. @public */
export interface WardenCheckOptions extends DependencyOptions {
  root: string;
  /** The canon tree this repository is subject to. */
  kind: Tree;
  /** The committed catalogue, relative to `root`. Unset in every repository but the canon's home. */
  catalogue?: string;
  /** Directory of this repository's own governing documents. Defaults to `docs`. */
  docsDir?: string;
  /** The canon root. Defaults to the installed one, which is where a consumer's canon comes from. */
  canonRoot?: string;
  /** Whether this repository authors the canon. Defaults to `false`. */
  canonHome?: boolean;
}

/** Rebuilds the gate's index from disk and holds the corpus's section ids, citations, filenames and catalogue. @public */
export function checkWarden(config: WardenCheckOptions): CheckResult {
  const { root, kind } = config;
  const dependencyRoot = resolveDependencyRoot(config, root);
  const sources = discoverCorpusSources(root, kind, {
    ...(config.docsDir === undefined ? {} : { docsDir: config.docsDir }),
    ...(config.canonRoot === undefined ? {} : { canonRoot: config.canonRoot }),
    ...(dependencyRoot === undefined ? {} : { dependencyRoot }),
  });

  if (sources.length === 0) {
    return createEmptyScanResult("discovery found no document to index — the corpus roots are wrong", "warden", "read");
  }

  const db = openDatabase();
  try {
    // A build that throws is a document the gate should name, not a stack trace the gate dies on —
    // a `UNIQUE` violation here means two sections claimed one id, which is a located finding.
    let report;
    let statements: ReadonlyMap<string, string> = new Map();
    try {
      statements = readRuleStatements({ root, kind, ...(dependencyRoot === undefined ? {} : { dependencyRoot }) });
      report = buildCorpusIndex(db, sources, readPackageName(root), statements);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const collision = findDuplicateChunkId(root, sources, statements);
      return createCheckResult(
        [
          collision === undefined
            ? createFailure(`the index could not be built — ${message}`)
            : createFailure(`two sections claim the id \`${collision.id}\` — give one of them its own number`, { file: collision.file }),
        ],
        "the build failed.",
      );
    }
    const pathOf = new Map(sources.map((doc) => [deriveSourceId(doc.corpus, doc.path), deriveRepoRelativePath(root, doc.file)]));
    const findings: Finding[] = [
      ...findEmptyDocuments(db, pathOf),
      ...findUnresolvedRelations(db, report, config.canonRoot ?? canonDir),
      ...findAmbiguousCitations(report, pathOf),
      ...findFilenameCollisions(root, listCollisionSources(config, sources)),
      ...(config.catalogue === undefined ? [] : checkCatalogueDrift(root, config.catalogue, config.canonRoot ?? canonDir)),
    ];
    const warnings = findings.filter((finding) => finding.level === "warn").length;
    return createCheckResult(
      findings,
      `${report.documents} documents (${countPerCorpus(db)}), ${report.chunks} chunks, ${report.relations} relations, ${warnings} warning${warnings === 1 ? "" : "s"}.`,
    );
  } finally {
    db.close();
  }
}

function countPerCorpus(db: Database): string {
  const rows = db.query<{ corpus: string; n: number }, []>("SELECT corpus, count(*) AS n FROM source GROUP BY corpus").all();
  const counted = new Map(rows.map((row) => [row.corpus, row.n]));
  return CORPORA.filter((corpus) => counted.has(corpus))
    .map((corpus) => `${counted.get(corpus) ?? 0} ${corpus}`)
    .join(", ");
}

function findDuplicateChunkId(
  root: string,
  sources: readonly SourceDoc[],
  statements: ReadonlyMap<string, string>,
): { id: string; file: string } | undefined {
  try {
    const seen = new Set<string>();
    for (const entry of loadCorpusDocuments(sources, undefined, statements)) {
      for (const chunk of entry.chunks) {
        if (seen.has(chunk.id)) return { id: chunk.id, file: deriveRepoRelativePath(root, entry.doc.file) };
        seen.add(chunk.id);
      }
    }
  } catch {
    // The read itself is what failed, so there is no id to name and the raw message stands.
  }
  return undefined;
}

const OWNED: readonly Corpus[] = ["canon", "project"];

function findEmptyDocuments(db: Database, pathOf: ReadonlyMap<string, string>): Finding[] {
  return db
    .query<{ corpus: Corpus; path: string }, string[]>(
      `SELECT corpus, path FROM source WHERE corpus IN (${OWNED.map(() => "?").join(", ")})
         AND id NOT IN (SELECT source_id FROM chunk) ORDER BY path`,
    )
    .all(...OWNED)
    .map((row) =>
      createFailure("produced no chunk — the document has no section to cite", {
        file: pathOf.get(deriveSourceId(row.corpus, row.path)) ?? row.path,
      }),
    );
}

function isOutOfIndex(raw: string, canonRoot: string): boolean {
  const cited = raw.split(" §")[0] ?? "";
  return cited.includes("/") && existsSync(resolve(canonRoot, cited));
}

function findUnresolvedRelations(db: Database, report: BuildReport, canonRoot: string): Finding[] {
  const ambiguous = new Set(report.ambiguous.map((entry) => `${entry.from} ${entry.raw}`));
  const rows = listUnresolvedRelations(db, OWNED).filter(
    (row) => !ambiguous.has(`${row.id ?? ""} ${row.raw}`) && !isOutOfIndex(row.raw, canonRoot),
  );
  if (rows.length === 0) return [];
  const sample = rows.slice(0, 5).map((row) => `${row.id ?? ""} → ${row.raw}`);
  return [
    createWarning(
      `${rows.length} citation${rows.length === 1 ? "" : "s"} resolved to no indexed document: ${sample.join(", ")}${rows.length > 5 ? ", …" : ""}`,
      { file: "warden" },
    ),
  ];
}

function findAmbiguousCitations(report: BuildReport, pathOf: ReadonlyMap<string, string>): Finding[] {
  return report.ambiguous
    .filter((entry) => OWNED.some((corpus) => entry.from.startsWith(`${corpus}:`)))
    .map((entry) => {
      const source = entry.from.split("#")[0] ?? entry.from;
      return createWarning(`\`${entry.raw}\` is ambiguous — ${entry.ids.join(" and ")} both match; cite the path`, {
        file: pathOf.get(source) ?? source,
      });
    });
}

function nameAddressed(doc: SourceDoc): boolean {
  const segments = doc.path.split("/");
  return segments.length <= 2 && segments.at(-1) !== "README.md";
}

function listCollisionSources(config: WardenCheckOptions, sources: readonly SourceDoc[]): readonly SourceDoc[] {
  if (config.canonHome !== true) return sources;
  const other: Tree = config.kind === "apps" ? "libs" : "apps";
  // The other tree alone: `listCanonSources` also returns `shared`, which this index already holds.
  return [...sources, ...listCanonSources(other, config.canonRoot ?? canonDir).filter((doc) => doc.tree === other)];
}

function cite(doc: SourceDoc): string {
  return doc.corpus === "canon" ? `canon/${doc.tree ?? ""}/${doc.path}` : `${doc.corpus}:${doc.path}`;
}

function isExemptPair(left: SourceDoc, right: SourceDoc): boolean {
  return left.corpus === "canon" && right.corpus === "canon" && left.tree !== right.tree && left.tree !== "shared" && right.tree !== "shared";
}

function rankCorpus(corpus: Corpus): number {
  return corpus === "canon" ? 0 : corpus === "dependency" ? 1 : 2;
}

function findFilenameCollisions(root: string, sources: readonly SourceDoc[]): Finding[] {
  const groups = new Map<string, SourceDoc[]>();
  for (const doc of sources.filter(nameAddressed)) {
    const name = doc.path.split("/").at(-1) ?? doc.path;
    groups.set(name, [...(groups.get(name) ?? []), doc]);
  }

  const findings: Finding[] = [];
  for (const [name, group] of [...groups].sort(([left], [right]) => (left < right ? -1 : 1))) {
    for (const doc of group) {
      if (!OWNED.includes(doc.corpus)) continue;
      const others = group.filter((other) => other !== doc && !isExemptPair(doc, other) && rankCorpus(other.corpus) <= rankCorpus(doc.corpus));
      if (others.length === 0) continue;
      findings.push(
        createFailure(
          `\`${name}\` is already the name of ${others.map(cite).join(" and ")} — rename this document, or delete it where it restates that one`,
          { file: deriveRepoRelativePath(root, doc.file) },
        ),
      );
    }
  }
  return findings;
}

function checkCatalogueDrift(root: string, cataloguePath: string, canonRoot: string): Finding[] {
  const rendered = renderCanon(canonRoot);
  const file = resolve(root, cataloguePath);
  if (!existsSync(file)) {
    return [createFailure("does not exist — run `warden catalogue --write`", { file: cataloguePath })];
  }
  return readFileSync(file, "utf-8") === rendered
    ? []
    : [createFailure("is out of step with the corpus — run `warden catalogue --write`", { file: cataloguePath })];
}
