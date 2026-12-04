import type { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkResult, fail, warn } from "../../../src/tooling/gate/finding";
import type { CheckResult, Finding } from "../../../src/tooling/gate/types";
import { type BenchReport, benchRecord, type BenchRow, benchSearch, rollup } from "../cli/bench";
import { aliasesFor } from "../search/aliases";
import { bridgeFrequency } from "../search/coverage";
import { search } from "../search/search";
import type { Kind } from "../types";
import type { RetrievalQuestion } from "./retrieval.questions";

/** What the bench floor measures, and the recorded result it holds the measurement to. @public */
export interface BenchFloorConfig {
  root: string;
  /** The recorded `warden bench --json` result, relative to `root`. */
  baseline: string;
  /** The application an `apps` question is asked in. Defaults to `root`. */
  appsRoot?: string;
  /** The library an `apps` question reads as a dependency. Defaults to `root`. */
  dependencyRoot?: string;
  /** Defaults to the shipped benchmark. */
  questions?: readonly RetrievalQuestion[];
  /** Whether this repository owns the alias table, so a bridge reaching no chunk fails rather than warns. */
  canonHome?: boolean;
  /** The canon root. Defaults to the installed one. */
  canonRoot?: string;
}

/** How many questions top-5 recall may lose against the recorded result before the floor fails. @public */
export const BENCH_SLACK = 2;

/** How far down a section may rank for its own title and still make its document reachable. */
const REACH = 5;

/** The figures a recorded result is compared by. */
interface Recorded {
  questions: number;
  top5: number;
}

function total(rows: readonly BenchRow[]): BenchRow | undefined {
  return rows.find((row) => row.kind === "all" && row.corpus === "all" && row.source === "all");
}

function readRecorded(file: string): Recorded | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return undefined;
  }
  const summary = (parsed as { routes?: { search?: { summary?: unknown } } } | null)?.routes?.search?.summary;
  if (!Array.isArray(summary)) return undefined;
  const row = total(summary as BenchRow[]);
  return row === undefined || !Number.isInteger(row.questions) || !Number.isInteger(row.top5) ? undefined : row;
}

/** What one tree's scratch index showed beyond the questions: its dead bridges and its unreachable canon documents. */
interface Structure {
  bridges: number;
  dead: string[];
  canon: number;
  unreachable: string[];
}

function inspectTree(kind: Kind, db: Database, into: Structure): void {
  const aliases = aliasesFor(kind);
  for (const [term, targets] of aliases) {
    for (const target of targets) {
      into.bridges++;
      if (bridgeFrequency(db, target) === 0) into.dead.push(`${kind}: \`${term}\` → \`${target}\``);
    }
  }
  const sections = db
    .query<{ id: string; path: string; title: string }, []>(
      "SELECT chunk.id, source.path, chunk.title FROM chunk JOIN source ON source.id = chunk.source_id WHERE source.corpus = 'canon' AND chunk.searchable = 1 ORDER BY source.path, chunk.ordinal",
    )
    .all();
  const paths = [...new Set(sections.map((section) => section.path))];
  for (const path of paths) {
    into.canon++;
    const own = sections.filter((section) => section.path === path);
    const reached = own.some((section) => search(db, section.title, { aliases, limit: REACH }).some((hit) => hit.id === section.id));
    if (!reached) into.unreachable.push(`${kind}: canon:${path}`);
  }
}

function measure(config: BenchFloorConfig): { report: BenchReport; structure: Structure } {
  const structure: Structure = { bridges: 0, dead: [], canon: 0, unreachable: [] };
  const report = benchSearch(
    {
      root: config.root,
      appsRoot: config.appsRoot ?? config.root,
      ...(config.dependencyRoot === undefined ? {} : { dependencyRoot: config.dependencyRoot }),
      ...(config.questions === undefined ? {} : { questions: config.questions }),
      ...(config.canonRoot === undefined ? {} : { canonRoot: config.canonRoot }),
    },
    (kind, db) => inspectTree(kind, db, structure),
  );
  return { report, structure };
}

function recordCommand(config: BenchFloorConfig): string {
  return `\`bun run verify --only warden:bench --fix\` records ${config.baseline}`;
}

/** Holds search top-5 recall to the recorded result less `BENCH_SLACK`, every alias bridge to a chunk, and every canon document to a section its title reaches. @public */
export function checkBenchFloor(config: BenchFloorConfig): CheckResult {
  const { report, structure } = measure(config);
  const now = total(rollup(report));
  const findings: Finding[] = [];
  const file = resolve(config.root, config.baseline);
  const recorded = existsSync(file) ? readRecorded(file) : undefined;
  const top5 = now?.top5 ?? 0;
  const questions = now?.questions ?? 0;

  if (recorded === undefined) {
    findings.push(fail(`no search result is recorded at ${config.baseline} — ${recordCommand(config)}`, { file: config.baseline }));
  } else if (recorded.questions !== questions) {
    findings.push(
      fail(`${config.baseline} records ${recorded.questions} questions and the set has ${questions} — ${recordCommand(config)}`, {
        file: config.baseline,
      }),
    );
  } else if (top5 < recorded.top5 - BENCH_SLACK) {
    findings.push(
      fail(`search top-5 recall fell to ${top5}/${questions}, below the floor of ${recorded.top5 - BENCH_SLACK} — ${recorded.top5} recorded`, {
        file: config.baseline,
        detail: [`\`warden bench\` prints each question's rank; a fall a change intends is recorded by removing ${config.baseline}, then --fix`],
      }),
    );
  } else if (top5 > recorded.top5) {
    findings.push(warn(`search top-5 recall rose to ${top5}/${questions} from ${recorded.top5} — ${recordCommand(config)}, raising the floor`));
  }

  const bridgeFinding = config.canonHome === true ? fail : warn;
  for (const bridge of structure.dead)
    findings.push(bridgeFinding(`alias bridge ${bridge} reaches no chunk`, { file: "warden/src/search/aliases.ts" }));
  for (const doc of structure.unreachable) findings.push(fail(`${doc} has no section in the top ${REACH} for its own title`));

  return checkResult(
    findings,
    `search top-5 ${top5}/${questions}, top-1 ${now?.top1 ?? 0}` +
      `${recorded === undefined ? "" : `, ${recorded.top5} recorded`}; ` +
      `${structure.bridges - structure.dead.length}/${structure.bridges} alias bridges live, ` +
      `${structure.canon - structure.unreachable.length}/${structure.canon} canon documents reachable by a section title.`,
  );
}

/** Records the measurement at the baseline, keeping any other route the file holds; refuses one below the floor of a comparable record. @public */
export function recordBenchFloor(config: BenchFloorConfig): void {
  const { report } = measure(config);
  const file = resolve(config.root, config.baseline);
  const recorded = existsSync(file) ? readRecorded(file) : undefined;
  const now = total(rollup(report));
  if (recorded !== undefined && now !== undefined && recorded.questions === now.questions && now.top5 < recorded.top5 - BENCH_SLACK) {
    throw new Error(
      `search top-5 recall is ${now.top5}, below the floor of ${recorded.top5 - BENCH_SLACK}; a fall a change intends is recorded by removing ${config.baseline} first`,
    );
  }
  const previous: unknown = existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {};
  const routes = (previous as { routes?: Record<string, unknown> } | null)?.routes ?? {};
  const record = benchRecord(report);
  writeFileSync(file, `${JSON.stringify({ schema: record.schema, routes: { ...routes, ...record.routes } }, null, 2)}\n`, "utf-8");
  // The repository's formatter has the last word on the file's layout, so a recorded tree passes `format` too.
  const formatted = spawnSync("bun", ["fmt", "--no-script", config.baseline], { cwd: config.root, encoding: "utf-8" });
  if (formatted.status !== 0) throw new Error(`\`bun fmt ${config.baseline}\` failed after recording: ${formatted.stderr || formatted.stdout}`);
}
