import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { err, ok } from "../../../result/result";
import type { Result } from "../../../result/types";
import { worktreeFiles } from "../../cli/worktree";
import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { isHelperSummary, validateCommentBudget } from "./comment-budget-parse";
import { resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { CommentBudgetCheckOptions } from "./types";

/** Whether the comment budget walks a file of this name. @internal */
export function isBudgetedSource(name: string): boolean {
  return name.endsWith(".ts") || name.endsWith(".tsx") || name.endsWith(".css");
}

function uncoveredFiles(root: string, scanned: ReadonlySet<string>): Finding[] {
  const tree = worktreeFiles(root);
  if (tree === undefined) return [createFailure("could not list the git work tree — `coverTracked` needs a checkout to hold the sources against")];
  return tree
    .filter((file) => isBudgetedSource(file) && !scanned.has(file))
    .map((file) => createFailure("is outside the comment budget's sources, so nothing reads its comments — add its tree to `sources`", { file }));
}

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;

/** The per-file `//` helper-summary counts at `path` under `root`: `undefined` when no file is there, err when it is not a baseline. @internal */
export function readCommentBudgetBaseline(root: string, path: string): Result<ReadonlyMap<string, number> | undefined, string> {
  const file = resolve(root, path);
  if (!existsSync(file)) return ok(undefined);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return err(`${path} is not JSON`);
  }
  const { helperSummaries } = (parsed ?? {}) as { helperSummaries?: unknown };
  if (typeof helperSummaries !== "object" || helperSummaries === null) return err(`${path} has no \`helperSummaries\` object`);
  const entries = Object.entries(helperSummaries);
  const malformed = entries.find(([, count]) => !isCount(count));
  if (malformed !== undefined) return err(`${path} gives \`${malformed[0]}\` a count that is not a positive integer`);
  return ok(new Map(entries as [string, number][]));
}

function budgetFindings(config: CommentBudgetCheckOptions, files: readonly string[]): Map<string, Finding[]> {
  const licenses = config.licenses ?? new Map<string, string>();
  return new Map(
    files.map((file) => [
      file,
      validateCommentBudget(file, readFileSync(resolve(config.root, file), "utf-8"), (licenses.get(file) ?? "").trim() !== ""),
    ]),
  );
}

/** Each file's count of `//` summaries on unexported helpers, the baseline the `validate-comment-budget` fixer writes. @internal */
export function measureHelperSummaries(config: CommentBudgetCheckOptions): Map<string, number> {
  const counts = [...budgetFindings(config, resolveSources(config.root, config.sources, isBudgetedSource))].map(
    ([file, findings]): [string, number] => [file, findings.filter(isHelperSummary).length],
  );
  return new Map(counts.filter(([, count]) => count > 0).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The baseline lowered to the measured counts, each entry kept where its file gained a `//` helper summary, and the files that did. @internal */
export function tightenCommentBudgetBaseline(
  current: ReadonlyMap<string, number> | undefined,
  measured: ReadonlyMap<string, number>,
): { text: string; risen: string[] } {
  const risen = current === undefined ? [] : [...measured].filter(([file, count]) => count > (current.get(file) ?? 0)).map(([file]) => file);
  const lowered = [...measured]
    .map(([file, count]): [string, number] => [file, risen.includes(file) ? (current?.get(file) ?? 0) : count])
    .filter(([, count]) => count > 0);
  return { text: `${JSON.stringify({ helperSummaries: Object.fromEntries(lowered) }, null, 2)}\n`, risen };
}

function heldBaseline(config: CommentBudgetCheckOptions): Result<ReadonlyMap<string, number>, Finding> {
  if (config.baseline === undefined) return ok(new Map());
  const read = readCommentBudgetBaseline(config.root, config.baseline);
  if (!read.ok) return err(createFailure(`${read.error} — repair it by hand, since the fixer never overwrites one`));
  if (read.data === undefined) {
    return err(createFailure("no comment-budget baseline — run the `validate-comment-budget` fixer to write one", { file: config.baseline }));
  }
  return ok(read.data);
}

function heldToBaseline(counts: ReadonlyMap<string, Finding[]>, baseline: ReadonlyMap<string, number>): Finding[] {
  return [...counts].flatMap(([file, findings]) =>
    findings.filter(isHelperSummary).length > (baseline.get(file) ?? 0) ? findings : findings.filter((finding) => !isHelperSummary(finding)),
  );
}

/** Fails on every comment the `CODE_RULES.md` §5a budget does not permit. @public */
export function checkCommentBudget(config: CommentBudgetCheckOptions): CheckResult {
  const licenses = config.licenses ?? new Map<string, string>();
  const files = resolveSources(config.root, config.sources, isBudgetedSource);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no source`, "comment-budget");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const baseline = heldBaseline(config);
  if (!baseline.ok) return createCheckResult([baseline.error], "");

  const present = new Set(files);
  const stale = [...licenses.keys()]
    .filter((file) => !present.has(file))
    .map((file) => createFailure(`\`${file}\` is listed as carrying a license notice but is not a file the check walks — delete the entry`));

  const reasonless = [...licenses]
    .filter(([, attribution]) => attribution.trim() === "")
    .map(([file]) =>
      createFailure(`\`${file}\` is listed as carrying a license notice with no attribution — name the upstream, or cut the header`),
    );

  const uncovered = config.coverTracked === true ? uncoveredFiles(config.root, present) : [];

  const findings = heldToBaseline(budgetFindings(config, files), baseline.data);

  return createCheckResult([...uncovered, ...stale, ...reasonless, ...findings], `${files.length} sources stay inside the comment budget`);
}
