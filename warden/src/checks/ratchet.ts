import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { createCheckResult, createFailure } from "../../../src/tooling/gate/finding";
import type { CheckResult, Finding } from "../../../src/tooling/gate/types";
import { computeRuleStats } from "../rules/stats";
import type { RegisteredRule } from "../rules/types";

/** What the ratchet holds a repository to: its rule counts. @public */
export interface RatchetBaseline {
  /** `total` is the rules the share counts, guidance excluded. */
  readonly rules: { readonly total: number; readonly reviewOnly: number };
}

/** What the ratchet check measures against its baseline. @public */
export interface RatchetCheckOptions {
  root: string;
  /** Relative to `root`. Defaults to `config/rules-baseline.json`. */
  baseline?: string;
  rules: readonly RegisteredRule[];
}

const DEFAULT_BASELINE = "config/rules-baseline.json";

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

function parseBaseline(text: string): RatchetBaseline | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const { rules } = (parsed ?? {}) as { rules?: { total?: unknown; reviewOnly?: unknown } };
  if (typeof rules !== "object" || rules === null || !isCount(rules.total) || !isCount(rules.reviewOnly)) return undefined;
  return { rules: { total: rules.total, reviewOnly: rules.reviewOnly } };
}

/** The baseline at `path` under `root`: `undefined` when no file is there, err when the file is not a baseline. @internal */
export function readRatchetBaseline(root: string, path = DEFAULT_BASELINE): Result<RatchetBaseline | undefined, string> {
  const file = resolve(root, path);
  if (!existsSync(file)) return ok(undefined);
  const baseline = parseBaseline(readFileSync(file, "utf-8"));
  return baseline === undefined ? err(`${path} could not be read as a ratchet baseline`) : ok(baseline);
}

function countReviewOnly(rules: readonly RegisteredRule[]): RatchetBaseline["rules"] {
  const stats = computeRuleStats(rules);
  return { total: stats.total - stats.byClass.guidance, reviewOnly: stats.byClass["review-only"] };
}

function hasShareRisen(from: RatchetBaseline["rules"], to: RatchetBaseline["rules"]): boolean {
  if (to.total === 0) return false;
  if (from.total === 0) return to.reviewOnly > 0;
  return to.reviewOnly * from.total > from.reviewOnly * to.total;
}

function formatPercent({ total, reviewOnly }: RatchetBaseline["rules"]): string {
  return `${total === 0 ? "0.0" : ((reviewOnly / total) * 100).toFixed(1)}% (${reviewOnly}/${total})`;
}

/** Fails where the review-only share rose above the baseline's. @public */
export function checkRatchet(config: RatchetCheckOptions): CheckResult {
  const path = config.baseline ?? DEFAULT_BASELINE;
  const read = readRatchetBaseline(config.root, path);
  if (!read.ok)
    return createCheckResult(
      [
        createFailure(`could not be read as a ratchet baseline — repair it by hand, since the \`warden:ratchet\` fixer never overwrites one`, {
          file: path,
        }),
      ],
      "",
    );
  const baseline = read.data;
  if (baseline === undefined)
    return createCheckResult([createFailure(`no ratchet baseline — run the \`warden:ratchet\` fixer to write one`, { file: path })], "");

  const findings: Finding[] = [];
  const counts = countReviewOnly(config.rules);
  if (hasShareRisen(baseline.rules, counts)) {
    findings.push(
      createFailure(
        `the review-only share rose to ${formatPercent(counts)}, above the baseline's ${formatPercent(baseline.rules)} — give a rule a detector`,
        { file: path },
      ),
    );
  }

  return createCheckResult(findings, `${counts.total} rules, ${formatPercent(counts)} review-only`);
}

/** The baseline at the current rule counts; err where the review-only share rose. @public */
export function computeRatchetBaseline(baseline: RatchetBaseline | undefined, rules: readonly RegisteredRule[]): Result<RatchetBaseline, string> {
  const counts = countReviewOnly(rules);
  if (baseline !== undefined && hasShareRisen(baseline.rules, counts)) {
    return err(
      `the review-only share rose to ${formatPercent(counts)}, above the baseline's ${formatPercent(baseline.rules)}; the ratchet only tightens`,
    );
  }
  return ok({ rules: counts });
}
