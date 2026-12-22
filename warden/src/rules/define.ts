import type { DetectorExcludes, RuleEntry } from "./types";

/** Types the `rules` export of a rule file. @public */
export function defineRules(entries: readonly RuleEntry[]): readonly RuleEntry[] {
  return entries;
}

/** Types the `detectorExcludes` export of a repository's detector-excludes file. @public */
export function defineDetectorExcludes(excludes: DetectorExcludes): DetectorExcludes {
  return excludes;
}
