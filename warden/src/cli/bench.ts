import type { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { addCommand, createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import { parseId } from "../corpus/ident";
import { discover } from "../corpus/source";
import { RETRIEVAL_QUESTIONS, type QuestionSource, type RetrievalQuestion } from "../gate/retrieval.questions";
import { build } from "../index/build";
import { openDatabase } from "../index/db";
import { packageNameOf, resolveRepoRoot } from "../paths";
import { ruleStatements } from "../rules/render";
import { aliasesFor } from "../search/aliases";
import { search } from "../search/search";
import { CORPORA, type Corpus, type Kind, type SourceDoc } from "../types";
import { canonVersion } from "../version";
import { ROOT_FLAG } from "./flags";

/** How a question is put to the corpus: ranked search, or a model reading a map of it. @internal */
export type BenchRoute = "search" | "map";

/** What one question earned on one route. @internal */
export interface QuestionOutcome {
  question: string;
  kind: Kind;
  source?: QuestionSource;
  /** The corpus of the question's primary answer. */
  corpus: Corpus;
  expect: readonly string[];
  /** Where the first expected id sat among the picks, 1-indexed; `null` when it was not picked. */
  rank: number | null;
  /** The ids the route offered, best first. */
  picks: readonly string[];
  /** The ids a model route read, in no order; absent for a route that reads nothing. */
  reads?: readonly string[];
  from?: string;
}

/** One route's outcome for every question, in the fixture's order. @internal */
export interface BenchReport {
  route: BenchRoute;
  questions: readonly QuestionOutcome[];
}

/** One row of the rollup: a slice of the questions and how many of them each depth answered. @internal */
export interface BenchRow {
  kind: Kind | "all";
  corpus: Corpus | "all";
  source: QuestionSource | "all";
  questions: number;
  top1: number;
  top5: number;
}

/** Where `warden bench` finds its two trees. @internal */
export interface BenchOptions {
  /** The library repository, which a `libs` question is asked in and whose documents an `apps` question reads as a dependency. */
  root: string;
  /** An application consuming the library, which an `apps` question is asked in. */
  appsRoot: string;
  /** The library an `apps` question reads as a dependency. Defaults to `root`. */
  dependencyRoot?: string;
  questions?: readonly RetrievalQuestion[];
  /** The canon root. Defaults to the installed one. */
  canonRoot?: string;
}

/** What a model route is told: every question, and the application tree an `apps` question is asked in. @internal */
export interface QuestionPlan {
  appsRoot: string;
  questions: readonly { question: string; kind: Kind }[];
}

/** One question's picks as a model route recorded them. @internal */
export interface RecordedPicks {
  question: string;
  kind: Kind;
  picks: readonly string[];
  reads: readonly string[];
}

/** The application a forge checkout asks its `apps` questions in. @internal */
export const DEFAULT_APPS_ROOT = "tests/evals/consumer-base";

const KINDS: readonly Kind[] = ["libs", "apps"];

const SOURCES: readonly QuestionSource[] = ["starter", "trap", "blind", "cited"];

/** How deep a search route's picks run, and so the deepest rank it can record. */
const DEPTH = 10;

const TOP_N = 5;

/** The corpus a question is counted under: its primary answer's. @internal */
export function corpusOf(question: RetrievalQuestion): Corpus {
  const corpus = parseId(question.expect[0] ?? "")?.corpus;
  if (corpus === undefined) throw new Error(`"${question.question}" expects no parseable chunk id`);
  return corpus;
}

/** Where the first expected id sits among the picks, 1-indexed, or `null` when none was picked. @internal */
export function rankOf(expect: readonly string[], picks: readonly string[]): number | null {
  const index = picks.findIndex((pick) => expect.includes(pick));
  return index === -1 ? null : index + 1;
}

function sourcesFor(kind: Kind, options: BenchOptions): SourceDoc[] {
  const canon = options.canonRoot === undefined ? {} : { canonRoot: options.canonRoot };
  return kind === "libs"
    ? discover(options.root, "libs", canon)
    : discover(options.appsRoot, "apps", { ...canon, dependencyRoot: options.dependencyRoot ?? options.root });
}

function buildInto(db: Database, kind: Kind, options: BenchOptions): void {
  const tree = kind === "libs" ? options.root : options.appsRoot;
  const dependencyRoot = kind === "libs" ? undefined : (options.dependencyRoot ?? options.root);
  const statements = ruleStatements({ root: tree, kind, ...(dependencyRoot === undefined ? {} : { dependencyRoot }) });
  build(db, sourcesFor(kind, options), canonVersion(), packageNameOf(tree), statements);
}

function assertAppsRoot(options: BenchOptions): void {
  if (!existsSync(resolve(options.appsRoot, "package.json"))) {
    throw new CliError("invalid-args", `no application at ${options.appsRoot} to ask the apps questions in — pass --apps-root`);
  }
}

function outcome(question: RetrievalQuestion, picks: readonly string[], reads?: readonly string[]): QuestionOutcome {
  return {
    question: question.question,
    kind: question.kind,
    ...(question.source === undefined ? {} : { source: question.source }),
    corpus: corpusOf(question),
    expect: question.expect,
    rank: rankOf(question.expect, picks),
    picks,
    ...(reads === undefined ? {} : { reads }),
    ...(question.from === undefined ? {} : { from: question.from }),
  };
}

/** What a caller may look at in each tree's scratch index before it is removed. @internal */
export type TreeInspector = (kind: Kind, db: Database, sources: readonly SourceDoc[]) => void;

/** Asks every question of a scratch index of its own tree and records where the answer ranked; `inspect` sees each index first. @internal */
export function benchSearch(options: BenchOptions, inspect?: TreeInspector): BenchReport {
  const questions = options.questions ?? RETRIEVAL_QUESTIONS;
  assertAppsRoot(options);
  const scratch = mkdtempSync(resolve(tmpdir(), "warden-bench-"));
  const picked = new Map<RetrievalQuestion, readonly string[]>();
  try {
    for (const kind of KINDS) {
      const asked = questions.filter((question) => question.kind === kind);
      if (asked.length === 0) continue;
      const db = openDatabase(resolve(scratch, `${kind}.sqlite`));
      try {
        buildInto(db, kind, options);
        inspect?.(kind, db, sourcesFor(kind, options));
        const aliases = aliasesFor(kind);
        for (const question of asked)
          picked.set(
            question,
            search(db, question.question, { aliases, limit: DEPTH }).map((hit) => hit.id),
          );
      } finally {
        db.close();
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return { route: "search", questions: questions.map((question) => outcome(question, picked.get(question) ?? [])) };
}

/** Every question and the application tree, for a model route to drive its sessions from. @internal */
export function questionPlan(options: BenchOptions): QuestionPlan {
  const questions = options.questions ?? RETRIEVAL_QUESTIONS;
  assertAppsRoot(options);
  return { appsRoot: options.appsRoot, questions: questions.map(({ question, kind }) => ({ question, kind })) };
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecorded(value: unknown): value is RecordedPicks {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.question === "string" && KINDS.includes(entry.kind as Kind) && isStrings(entry.picks) && isStrings(entry.reads);
}

/** The picks a model route recorded, parsed from the JSON it wrote; raises on any other shape. @internal */
export function parseRecordedPicks(text: string): RecordedPicks[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CliError("invalid-args", `the picks file is not JSON — ${error instanceof Error ? error.message : String(error)}`);
  }
  const picks = (parsed as { picks?: unknown } | null)?.picks;
  if (!Array.isArray(picks) || !picks.every(isRecorded)) {
    throw new CliError("invalid-args", "the picks file holds no `picks` array of { question, kind, picks, reads }");
  }
  return picks;
}

/** Scores the picks a model route recorded against the questions they answer; a question the file does not record is left out. @internal */
export function scoreMap(recorded: readonly RecordedPicks[], questions: readonly RetrievalQuestion[] = RETRIEVAL_QUESTIONS): BenchReport {
  const byQuestion = new Map(recorded.map((entry) => [`${entry.kind}\n${entry.question}`, entry]));
  const asked = questions.flatMap((question) => {
    const entry = byQuestion.get(`${question.kind}\n${question.question}`);
    return entry === undefined ? [] : [outcome(question, entry.picks, entry.reads)];
  });
  return { route: "map", questions: asked };
}

function row(slice: readonly QuestionOutcome[], kind: BenchRow["kind"], corpus: BenchRow["corpus"], source: BenchRow["source"]): BenchRow {
  return {
    kind,
    corpus,
    source,
    questions: slice.length,
    top1: slice.filter((entry) => entry.rank === 1).length,
    top5: slice.filter((entry) => entry.rank !== null && entry.rank <= TOP_N).length,
  };
}

/** The rollup in a fixed order: each kind by corpus then whole, each source, then everything. @internal */
export function rollup(report: BenchReport): BenchRow[] {
  const rows: BenchRow[] = [];
  for (const kind of KINDS) {
    const ofKind = report.questions.filter((entry) => entry.kind === kind);
    if (ofKind.length === 0) continue;
    for (const corpus of CORPORA) {
      const slice = ofKind.filter((entry) => entry.corpus === corpus);
      if (slice.length > 0) rows.push(row(slice, kind, corpus, "all"));
    }
    rows.push(row(ofKind, kind, "all", "all"));
  }
  for (const source of SOURCES) {
    const slice = report.questions.filter((entry) => entry.source === source);
    if (slice.length > 0) rows.push(row(slice, "all", "all", source));
  }
  rows.push(row(report.questions, "all", "all", "all"));
  return rows;
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : `${value}${" ".repeat(width - value.length)}`;
}

function share(hits: number, of: number): string {
  return `${hits}/${of} ${of === 0 ? "-----" : (hits / of).toFixed(3)}`;
}

/** One route's rollup and per-question ranks as a diffable block. @internal */
export function renderBench(report: BenchReport): string {
  const lines = [`# bench ${report.route} — ${report.questions.length} questions`, ""];
  lines.push(`${pad("kind", 6)}${pad("corpus", 12)}${pad("source", 9)}${pad("top-1", 14)}top-5`);
  for (const entry of rollup(report)) {
    lines.push(
      `${pad(entry.kind, 6)}${pad(entry.corpus, 12)}${pad(entry.source, 9)}${pad(share(entry.top1, entry.questions), 14)}${share(entry.top5, entry.questions)}`,
    );
  }
  lines.push("", "## questions");
  for (const entry of report.questions) {
    const rank = entry.rank === null ? "miss" : `#${entry.rank}`;
    const read = entry.reads === undefined ? "" : entry.reads.some((id) => entry.expect.includes(id)) ? " read" : " unread";
    lines.push(
      `${pad(rank, 5)}${pad(entry.source ?? "-", 8)}${pad(entry.kind, 5)}${pad(entry.corpus, 11)}"${entry.question}" → ${entry.picks[0] ?? "-"}${read}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** One route's result as the results-file document, its route keyed so two routes' files merge by hand. @internal */
export function benchRecord(report: BenchReport): {
  schema: 1;
  routes: Record<string, { summary: BenchRow[]; questions: readonly QuestionOutcome[] }>;
} {
  const questions = report.questions.map((entry) => ({ ...entry, picks: entry.picks.slice(0, TOP_N) }));
  return { schema: 1, routes: { [report.route]: { summary: rollup(report), questions } } };
}

function parseRoute(value: string | undefined): BenchRoute {
  if (value === undefined || value === "search") return "search";
  if (value === "map") return "map";
  throw new CliError("invalid-args", `--route must be search or map, not "${value}"`);
}

/** Builds the `warden bench` command — the retrieval benchmark every warden retrieval change is measured by. @internal */
export function createBenchCommand(parent: CommandBase): void {
  addCommand(
    parent,
    createCommand({
      name: "bench",
      description: "Measure top-1 and top-5 retrieval recall over the benchmark questions, per route, corpus, tree and source",
      flags: {
        root: ROOT_FLAG,
        "apps-root": { type: "string", description: `The application the apps questions are asked in (default: <root>/${DEFAULT_APPS_ROOT})` },
        route: { type: "string", description: "search (offline, deterministic) or map (scores --picks a model session recorded)" },
        picks: { type: "string", description: "With --route map: the picks file `bun run eval bench` wrote" },
        questions: { type: "boolean", description: "Print the questions and the application tree as JSON, for a model route to drive" },
        json: { type: "boolean", description: "Print the result as JSON rather than as a table" },
      },
      run: (_args, flags) => {
        const root = resolveRepoRoot(flags.root);
        const options: BenchOptions = { root, appsRoot: resolve(root, flags["apps-root"] ?? DEFAULT_APPS_ROOT) };
        if (flags.questions === true) {
          process.stdout.write(`${JSON.stringify(questionPlan(options), null, 2)}\n`);
          return;
        }
        const route = parseRoute(flags.route);
        let report: BenchReport;
        if (route === "search") {
          report = benchSearch(options);
        } else {
          if (flags.picks === undefined) {
            throw new CliError(
              "invalid-args",
              "the map route spends a model session per question — run `bun run eval bench`, which records the picks and scores them here",
            );
          }
          report = scoreMap(parseRecordedPicks(readFileSync(resolve(flags.picks), "utf-8")));
        }
        process.stdout.write(flags.json === true ? `${JSON.stringify(benchRecord(report), null, 2)}\n` : renderBench(report));
      },
    }),
  );
}
