import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { canonicalizeModuleSource } from "../../../src/tooling/gate/checks/design-system";
import { checkResult, createFailure, createEmptyScanResult, createWarning } from "../../../src/tooling/gate/finding";
import type { CheckResult, Finding } from "../../../src/tooling/gate/types";
import { renderCanon } from "../catalogue/render";
import { type DependencyOptions, resolveDependencyRoot } from "../corpus/dependency";
import { listCanonSources, discover, deriveRepoRelativePath } from "../corpus/source";
import { type BuildReport, build, load } from "../index/build";
import { deriveGateIndexPath, openDatabase } from "../index/db";
import { listUnresolvedRelations } from "../index/unresolved";
import { CANON_ROOT, readPackageName } from "../paths";
import { ruleStatements } from "../rules/render";
import { type Corpus, CORPORA, type SourceDoc, type Tree } from "../types";

/** What the index check needs to know about the project. @public */
export interface WardenCheckConfig extends DependencyOptions {
  root: string;
  /** The canon tree this repository is subject to. */
  kind: Tree;
  /** The committed catalogue, relative to `root`. Unset in every repository but the canon's home. */
  catalogue?: string;
  /** Directory of this repository's own governing documents. Defaults to `docs`. */
  docsDir?: string;
  /** The canon root. Defaults to the installed one, which is where a consumer's canon comes from. */
  canonRoot?: string;
  /** Where the gate builds its index. Defaults to `.forge/warden/gate.sqlite`. */
  indexPath?: string;
  /** Whether this repository authors the canon. Defaults to `false`. */
  canonHome?: boolean;
}

/** Rebuilds the gate's index from disk and holds the corpus's section ids, citations, filenames and catalogue. @public */
export function checkWarden(config: WardenCheckConfig): CheckResult {
  const { root, kind } = config;
  const dependencyRoot = resolveDependencyRoot(config, root);
  const sources = discover(root, kind, {
    ...(config.docsDir === undefined ? {} : { docsDir: config.docsDir }),
    ...(config.canonRoot === undefined ? {} : { canonRoot: config.canonRoot }),
    ...(dependencyRoot === undefined ? {} : { dependencyRoot }),
  });

  if (sources.length === 0) {
    return createEmptyScanResult("discovery found no document to index — the corpus roots are wrong", "warden", "read");
  }

  const db = openDatabase(config.indexPath ?? deriveGateIndexPath(root));
  try {
    // A build that throws is a document the gate should name, not a stack trace the gate dies on —
    // a `UNIQUE` violation here means two sections claimed one id, which is a located finding.
    let report;
    let statements: ReadonlyMap<string, string> = new Map();
    try {
      statements = ruleStatements({ root, kind, ...(dependencyRoot === undefined ? {} : { dependencyRoot }) });
      report = build(db, sources, readPackageName(root), statements);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const collision = duplicateChunkId(sources, statements);
      return checkResult(
        [
          collision === undefined
            ? createFailure(`the index could not be built — ${message}`)
            : createFailure(`two sections claim the id \`${collision.id}\` — give one of them its own number`, { file: collision.file }),
        ],
        "the build failed.",
      );
    }
    const findings: Finding[] = [
      ...emptyDocuments(db),
      ...missingGloss(db, config.docsDir ?? "docs"),
      ...unresolvedRelations(db, config.canonRoot ?? CANON_ROOT),
      ...ambiguousCitations(report),
      ...filenameCollisions(root, collisionSources(config, sources)),
      ...(config.catalogue === undefined ? [] : catalogueDrift(root, config.catalogue, config.canonRoot ?? CANON_ROOT)),
    ];
    const warnings = findings.filter((finding) => finding.level === "warn").length;
    return checkResult(
      findings,
      `${report.documents} documents (${perCorpus(db)}), ${report.chunks} chunks, ${report.relations} relations, ${warnings} warning${warnings === 1 ? "" : "s"}.`,
    );
  } finally {
    db.close();
  }
}

/** The document count per corpus, in the fixed order, omitting a corpus this repository has none of. */
function perCorpus(db: Database): string {
  const rows = db.query<{ corpus: string; n: number }, []>("SELECT corpus, count(*) AS n FROM source GROUP BY corpus").all();
  const counted = new Map(rows.map((row) => [row.corpus, row.n]));
  return CORPORA.filter((corpus) => counted.has(corpus))
    .map((corpus) => `${counted.get(corpus) ?? 0} ${corpus}`)
    .join(", ");
}

/** The first chunk id two sections claim, when a failed build has one to name. */
function duplicateChunkId(sources: readonly SourceDoc[], statements: ReadonlyMap<string, string>): { id: string; file: string } | undefined {
  try {
    const seen = new Set<string>();
    for (const entry of load(sources, undefined, statements)) {
      for (const chunk of entry.chunks) {
        if (seen.has(chunk.id)) return { id: chunk.id, file: entry.doc.path };
        seen.add(chunk.id);
      }
    }
  } catch {
    // The read itself is what failed, so there is no id to name and the raw message stands.
  }
  return undefined;
}

/** The corpora a repository owns the files of, and may therefore be failed over. */
const OWNED: readonly Corpus[] = ["canon", "project"];

/** A document that produced no chunk has no section a citation can name. */
function emptyDocuments(db: Database): Finding[] {
  return db
    .query<{ path: string }, string[]>(
      `SELECT path FROM source WHERE corpus IN (${OWNED.map(() => "?").join(", ")})
         AND id NOT IN (SELECT source_id FROM chunk) ORDER BY path`,
    )
    .all(...OWNED)
    .map((row) => createFailure("produced no chunk — the document has no section to cite", { file: row.path }));
}

/** Every governing section must carry a Quick Reference line (`AGENT_GUIDE.md` §7). */
function missingGloss(db: Database, docsDir: string): Finding[] {
  return db
    .query<{ id: string; path: string }, [string]>(
      `SELECT chunk.id, source.path FROM chunk JOIN source ON source.id = chunk.source_id
       WHERE chunk.gloss = '' AND chunk.section NOT LIKE '~%'
         AND (source.corpus = 'canon' OR (source.corpus = 'project' AND source.path LIKE ? ESCAPE '\\')) ORDER BY chunk.id`,
    )
    .all(`${docsDir}/%`)
    .map((row) => createFailure(`\`§${row.id.split("#")[1] ?? ""}\` has no Quick Reference line (\`AGENT_GUIDE.md\` §7)`, { file: row.path }));
}

/** A citation into a canon tree this repository is not subject to — `apps/` in a library. */
function outOfIndex(raw: string, canonRoot: string): boolean {
  const cited = raw.split(" §")[0] ?? "";
  return cited.includes("/") && existsSync(resolve(canonRoot, cited));
}

/** A citation whose target resolved to nothing, warned rather than failed. */
function unresolvedRelations(db: Database, canonRoot: string): Finding[] {
  const rows = listUnresolvedRelations(db, OWNED).filter((row) => !outOfIndex(row.raw, canonRoot));
  if (rows.length === 0) return [];
  const sample = rows.slice(0, 5).map((row) => `${row.id ?? ""} → ${row.raw}`);
  return [
    createWarning(
      `${rows.length} citation${rows.length === 1 ? "" : "s"} resolved to no indexed document: ${sample.join(", ")}${rows.length > 5 ? ", …" : ""}`,
      { file: "warden" },
    ),
  ];
}

/** A citation that named more than one indexed document. */
function ambiguousCitations(report: BuildReport): Finding[] {
  return report.ambiguous
    .filter((entry) => OWNED.some((corpus) => entry.from.startsWith(`${corpus}:`)))
    .map((entry) =>
      createWarning(`\`${entry.raw}\` is ambiguous — ${entry.ids.join(" and ")} both match; cite the path`, {
        file: entry.from.split("#")[0] ?? entry.from,
      }),
    );
}

/** The documents the filename rule is about: the ones a citation addresses by name. */
function nameAddressed(doc: SourceDoc): boolean {
  const segments = doc.path.split("/");
  return segments.length <= 2 && segments.at(-1) !== "README.md";
}

/** The set the filename rule is computed over, plus — in the canon's home — the tree this repository is not subject to. */
function collisionSources(config: WardenCheckConfig, sources: readonly SourceDoc[]): readonly SourceDoc[] {
  if (config.canonHome !== true) return sources;
  const other: Tree = config.kind === "apps" ? "libs" : "apps";
  // The other tree alone: `listCanonSources` also returns `shared`, which this index already holds.
  return [...sources, ...listCanonSources(other, config.canonRoot ?? CANON_ROOT).filter((doc) => doc.tree === other)];
}

/** How a colliding document is named in the finding that cites it. */
function cite(doc: SourceDoc): string {
  return doc.corpus === "canon" ? `canon/${doc.tree ?? ""}/${doc.path}` : `${doc.corpus}:${doc.path}`;
}

/** `canon/libs/X.md` and `canon/apps/X.md` may share a name: the two are never in one index. */
function exemptPair(left: SourceDoc, right: SourceDoc): boolean {
  return left.corpus === "canon" && right.corpus === "canon" && left.tree !== right.tree && left.tree !== "shared" && right.tree !== "shared";
}

/** Which side of a collision yields — the specialising side renames, never the canon. */
function precedence(corpus: Corpus): number {
  return corpus === "canon" ? 0 : corpus === "dependency" ? 1 : 2;
}

/** Two name-addressed documents in one index sharing a filename. */
function filenameCollisions(root: string, sources: readonly SourceDoc[]): Finding[] {
  const groups = new Map<string, SourceDoc[]>();
  for (const doc of sources.filter(nameAddressed)) {
    const name = doc.path.split("/").at(-1) ?? doc.path;
    groups.set(name, [...(groups.get(name) ?? []), doc]);
  }

  const findings: Finding[] = [];
  for (const [name, group] of [...groups].sort(([left], [right]) => (left < right ? -1 : 1))) {
    for (const doc of group) {
      if (!OWNED.includes(doc.corpus)) continue;
      const others = group.filter((other) => other !== doc && !exemptPair(doc, other) && precedence(other.corpus) <= precedence(doc.corpus));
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

/** The committed catalogue against the one the corpus produces now. */
function catalogueDrift(root: string, cataloguePath: string, canonRoot: string): Finding[] {
  const rendered = renderCanon(canonRoot);
  const file = resolve(root, cataloguePath);
  if (!existsSync(file)) {
    return [createFailure("does not exist — run `warden catalogue --write`", { file: cataloguePath })];
  }
  return canonicalizeModuleSource(readFileSync(file, "utf-8")) === canonicalizeModuleSource(rendered)
    ? []
    : [createFailure("is out of step with the corpus — run `warden catalogue --write`", { file: cataloguePath })];
}
