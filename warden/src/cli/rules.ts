import { createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import { resolveRepoRoot } from "../paths";
import { loadRegister, registerTrees } from "../rules/load";
import { classifyRuleDetectors, computeRuleStats } from "../rules/stats";
import type { DetectorClass, RegisteredRule } from "../rules/types";
import { resolveKind } from "../sync/kind";
import { KIND_FLAG, ROOT_FLAG, STATS_FLAG } from "./flags";

const CLASSES: readonly DetectorClass[] = ["automated", "test", "triaged", "runtime", "review-only", "guidance"];

function listing(rules: readonly RegisteredRule[]): string[] {
  const lines = rules.flatMap((rule) => [`${rule.id}  ${classifyRuleDetectors(rule)}  ${rule.rationale.chunk}`, `  ${rule.statement}`]);
  return [...lines, `${rules.length} rules`];
}

function formatCoverage(rules: readonly RegisteredRule[]): string[] {
  const stats = computeRuleStats(rules);
  const reviewOnly = stats.byClass["review-only"];
  const counted = stats.total - stats.byClass.guidance;
  const share = counted === 0 ? "0.0" : ((reviewOnly / counted) * 100).toFixed(1);
  const classLines = CLASSES.map((name) => `${name.padEnd(12)} ${stats.byClass[name]}`);

  return [`${"rules".padEnd(12)} ${stats.total}`, ...classLines, `review share ${share}% (${reviewOnly}/${counted})`];
}

/** Builds `warden rules`: every registered rule with its detector class, rationale and statement, or with `--stats` the coverage report. @public */
export function createRulesCommand(): CommandBase {
  return createCommand({
    name: "rules",
    description: "Print every registered rule with its statement, or with --stats its coverage by detector class",
    flags: { root: ROOT_FLAG, kind: KIND_FLAG, stats: STATS_FLAG },
    run: (_args, flags) => {
      const root = resolveRepoRoot(flags.root);
      const kind = resolveKind(root, flags.kind);
      const trees = registerTrees(root, kind);
      const rules = loadRegister({ root, kind, trees });
      if (!rules.ok) throw new CliError("invalid-args", rules.error);
      console.log((flags.stats ? formatCoverage(rules.data) : listing(rules.data)).join("\n"));
    },
  });
}
