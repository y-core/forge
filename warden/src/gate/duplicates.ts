import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseChangelog } from "../../../src/tooling/gate/changelog";
import { createCheckResult, createEmptyScanResult, createFailure, createWarning } from "../../../src/tooling/gate/finding";
import type { CheckResult, Finding } from "../../../src/tooling/gate/types";
import { type DependencyOptions, resolveDependencyRoot } from "../corpus/dependency";
import { hashFnv1a } from "../corpus/hash";
import { deriveRepoRelativePath, discoverCorpusSources, listCanonSources } from "../corpus/source";
import { loadCorpusDocuments } from "../index/build";
import { canonDir } from "../paths";
import { readRuleStatements } from "../rules/render";
import type { SourceDoc, Tree } from "../types";
import { findSharedRuns, readRunWords, type RunText } from "./shared-runs";

/** What the duplication check needs to know about the project. @public */
export interface DuplicateCheckOptions extends DependencyOptions {
  root: string;
  /** The canon tree this repository is subject to. */
  kind: Tree;
  /** Directory of this repository's own governing documents. Defaults to `docs`. */
  docsDir?: string;
  /** The canon root. Defaults to the installed one, which is where a consumer's canon comes from. */
  canonRoot?: string;
  /** Replaces the calibrated threshold. */
  threshold?: number;
  /** Whether this repository authors the canon, which puts canon-against-canon runs in scope. Defaults to `false`. */
  canonHome?: boolean;
  /** The changelog whose `[Unreleased]` section joins the run comparison, relative to `root`. Defaults to `CHANGELOG.md`. */
  changelog?: string;
}

const WIDTH = 5;

const THRESHOLD = 0.28;

const FLOOR = 20;

const NAVIGATIONAL = "~see-also";

const CAP = 20;

interface Section {
  id: string;
  path: string;
  file: string;
  corpus: string;
  shingles: Set<number>;
}

/** Which corpora a reported pair spans; the check reports the categories in this order. @public */
export type DuplicateCategory = "docs-against-canon" | "readme-against-document" | "other" | "against-dependency";

const CATEGORY_ORDER: readonly DuplicateCategory[] = ["docs-against-canon", "readme-against-document", "other", "against-dependency"];

interface Pair {
  a: Section;
  b: Section;
  score: number;
}

interface CategorizedPair extends Pair {
  category: DuplicateCategory;
}

/** One reported pair, with the category it sorts under. @public */
export interface DuplicatePair {
  a: string;
  b: string;
  score: number;
  category: DuplicateCategory;
}

function scanDuplicates(config: DuplicateCheckOptions): { sections: Section[]; pairs: CategorizedPair[]; highest: number } | undefined {
  const dependencyRoot = resolveDependencyRoot(config, config.root);
  const sources = discoverCorpusSources(config.root, config.kind, {
    ...(config.docsDir === undefined ? {} : { docsDir: config.docsDir }),
    ...(config.canonRoot === undefined ? {} : { canonRoot: config.canonRoot }),
    ...(dependencyRoot === undefined ? {} : { dependencyRoot }),
  });
  if (sources.length === 0) return undefined;
  const docsDir = config.docsDir ?? "docs";
  const statements = readRuleStatements({ root: config.root, kind: config.kind, ...(dependencyRoot === undefined ? {} : { dependencyRoot }) });
  const sections = shingle(sources, statements);
  const { pairs, highest } = scoreSections(sections, config.threshold ?? THRESHOLD);
  const categorized = pairs
    .map((pair) => ({ ...pair, category: categorize(pair, docsDir) }))
    .sort(
      (left, right) =>
        CATEGORY_ORDER.indexOf(left.category) - CATEGORY_ORDER.indexOf(right.category) ||
        right.score - left.score ||
        (left.a.id < right.a.id ? -1 : 1),
    );
  return { sections, pairs: categorized, highest };
}

/** Every pair at or above the threshold, categorized and ordered exactly as the check reports them. @public */
export function findDuplicatePairs(config: DuplicateCheckOptions): DuplicatePair[] {
  return (scanDuplicates(config)?.pairs ?? []).map(({ a, b, score, category }) => ({ a: a.id, b: b.id, score, category }));
}

/** Reports two sections that say the same thing, which the single-home rule forbids. @public */
export function checkDuplicates(config: DuplicateCheckOptions): CheckResult {
  const threshold = config.threshold ?? THRESHOLD;
  const scan = scanDuplicates(config);
  if (scan === undefined) {
    return createEmptyScanResult("discovery found no document to compare — the corpus roots are wrong", "warden:duplicates", "read");
  }
  const { sections, pairs, highest } = scan;
  const runs = findRunFindings(config);

  const findings: Finding[] = pairs
    .slice(0, CAP)
    .map((pair) =>
      createWarning(
        `\`${pair.a.id}\` and \`${pair.b.id}\` overlap ${pair.score.toFixed(3)} — one of them should narrow the other, not restate it`,
        { file: deriveRepoRelativePath(config.root, ([pair.a, pair.b].find((section) => section.corpus === "project") ?? pair.a).file) },
      ),
    );

  const suppressed = pairs.length - findings.length;
  return createCheckResult(
    [...runs, ...findings],
    `${sections.length} comparable sections, ${pairs.length} pair${pairs.length === 1 ? "" : "s"} at or above ${threshold.toFixed(2)}, highest ${highest.toFixed(3)}${suppressed > 0 ? `, ${suppressed} not shown` : ""}, ${runs.length} shared run${runs.length === 1 ? "" : "s"}.`,
  );
}

function shingle(sources: Parameters<typeof loadCorpusDocuments>[0], statements: ReadonlyMap<string, string>): Section[] {
  const sections: Section[] = [];
  for (const entry of loadCorpusDocuments(sources, undefined, statements)) {
    for (const chunk of entry.chunks) {
      if (!chunk.comparable || chunk.section.endsWith(NAVIGATIONAL)) continue;
      const words = chunk.prose.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      const shingles = new Set<number>();
      for (let i = 0; i + WIDTH <= words.length; i++) {
        shingles.add(Number.parseInt(hashFnv1a(words.slice(i, i + WIDTH).join(" ")), 16));
      }
      if (shingles.size >= FLOOR) sections.push({ id: chunk.id, path: entry.doc.path, file: entry.doc.file, corpus: entry.doc.corpus, shingles });
    }
  }
  return sections;
}

function scoreSections(sections: readonly Section[], threshold: number): { pairs: Pair[]; highest: number } {
  const postings = new Map<number, number[]>();
  sections.forEach((section, index) => {
    for (const hash of section.shingles) {
      const bucket = postings.get(hash);
      if (bucket === undefined) postings.set(hash, [index]);
      else bucket.push(index);
    }
  });

  const pairs: Pair[] = [];
  let highest = 0;
  sections.forEach((left, index) => {
    const shared = new Map<number, number>();
    for (const hash of left.shingles) {
      for (const other of postings.get(hash) ?? []) {
        if (other > index) shared.set(other, (shared.get(other) ?? 0) + 1);
      }
    }
    for (const [other, count] of shared) {
      const right = sections[other];
      if (right === undefined) continue;
      const jaccard = count / (left.shingles.size + right.shingles.size - count);
      highest = Math.max(highest, jaccard);
      if (jaccard >= threshold) pairs.push({ a: left, b: right, score: jaccard });
    }
  });
  return { pairs, highest };
}

function categorize(pair: Pair, docsDir: string): DuplicateCategory {
  const corpora = [pair.a.corpus, pair.b.corpus];
  const canon = corpora.filter((corpus) => corpus === "canon").length;
  const docs = [pair.a, pair.b].filter((section) => section.path.startsWith(`${docsDir}/`)).length;
  if (canon === 1 && docs === 1) return "docs-against-canon";
  if (corpora.includes("dependency")) return "against-dependency";
  const readmes = [pair.a, pair.b].filter((section) => section.path.endsWith("README.md")).length;
  return readmes === 1 ? "readme-against-document" : "other";
}

interface RunSource extends RunText {
  // Lower is the likelier restatement, and the side a finding is filed against.
  rank: number;
  tree?: string | undefined;
  canon: boolean;
}

function listRunSources(config: DuplicateCheckOptions): RunSource[] {
  const canonRoot = config.canonRoot ?? canonDir;
  const docsDir = config.docsDir ?? "docs";
  const discovered = discoverCorpusSources(config.root, config.kind, {
    ...(config.docsDir === undefined ? {} : { docsDir: config.docsDir }),
    canonRoot,
  });
  const other: Tree = config.kind === "apps" ? "libs" : "apps";
  const extra = config.canonHome === true ? listCanonSources(other, canonRoot).filter((doc) => doc.tree === other) : [];
  const read = (doc: SourceDoc, rank: number): RunSource => ({
    file: doc.corpus === "canon" ? deriveRepoRelativePath(config.root, doc.file) : doc.path,
    rank,
    tree: doc.tree,
    canon: doc.corpus === "canon",
    ...readRunWords(readFileSync(doc.file, "utf-8")),
  });
  const documents = [...discovered, ...extra].flatMap((doc): RunSource[] => {
    if (doc.corpus === "canon") return [read(doc, 3)];
    if (doc.corpus !== "project") return [];
    if (doc.path.endsWith("README.md")) return [read(doc, 1)];
    return doc.path.startsWith(`${docsDir}/`) ? [read(doc, 2)] : [];
  });
  return [...documents, ...readUnreleased(config.root, config.changelog ?? "CHANGELOG.md")];
}

function readUnreleased(root: string, file: string): RunSource[] {
  const path = resolve(root, file);
  if (!existsSync(path)) return [];
  const parsed = parseChangelog(readFileSync(path, "utf-8"));
  if (!parsed.ok) return [];
  const { body, line } = parsed.data.unreleased;
  return [{ file, rank: 0, canon: false, ...readRunWords(body.join("\n"), line + 2) }];
}

function findRunFindings(config: DuplicateCheckOptions): Finding[] {
  const comparable = (left: RunText, right: RunText): boolean => {
    const [a, b] = [left as RunSource, right as RunSource];
    if (!a.canon || !b.canon) return true;
    if (config.canonHome !== true) return false;
    return a.tree === "shared" || b.tree === "shared" || a.tree === b.tree;
  };
  return findSharedRuns(listRunSources(config), comparable).map((run) => {
    const [left, right] = [run.left as RunSource, run.right as RunSource];
    const [own, ownLine, other, otherLine] =
      left.rank < right.rank ? [left, run.leftLine, right, run.rightLine] : [right, run.rightLine, left, run.leftLine];
    return createFailure(
      `repeats ${run.words} words of \`${other.file}\`:${otherLine} ("${run.opening} …") — keep the fact in one home and link to it`,
      { file: own.file, line: ownLine },
    );
  });
}
