import type { DetectorClass, RegisteredRule, RuleStats } from "./types";

/** The strongest detector a rule carries: a lint key, db-lint rule, step or failing pattern, else a test, else a triaged pattern, else the runtime, else review alone — or `guidance`, when that is the rule's only detector. @public */
export function classifyRuleDetectors(rule: Pick<RegisteredRule, "detectors">): DetectorClass {
  const kinds = new Set(rule.detectors.map((detector) => (detector.kind === "rg" ? `rg:${detector.level}` : detector.kind)));
  if (kinds.has("lint") || kinds.has("db-lint") || kinds.has("step") || kinds.has("rg:fail")) return "automated";
  if (kinds.has("test")) return "test";
  if (kinds.has("rg:warn")) return "triaged";
  if (kinds.has("runtime")) return "runtime";
  if (kinds.size === 1 && kinds.has("guidance")) return "guidance";
  return "review-only";
}

/** How many of `rules` fall in each detector class. @public */
export function computeRuleStats(rules: readonly Pick<RegisteredRule, "detectors">[]): RuleStats {
  const byClass: Record<DetectorClass, number> = { automated: 0, test: 0, triaged: 0, runtime: 0, "review-only": 0, guidance: 0 };
  for (const rule of rules) byClass[classifyRuleDetectors(rule)]++;
  return { total: rules.length, byClass };
}
