import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { posix, relative, resolve, sep } from "node:path";

import { err, ok } from "../../../src/result/result";
import type { Result } from "../../../src/result/types";
import { collectFiles, isTestSource } from "../../../src/tooling/gate/checks/source-scan";
import { listCanonSources, listLocalSources, deriveRepoRelativePath } from "../corpus/source";
import { canonDir, rulesCanonRoot } from "../paths";
import type { Kind, SourceDoc, Tree } from "../types";
import { collectMarkers } from "./markers";
import { buildRegister, describeRegisterProblem } from "./resolve";
import type { DetectorExcludes, RegisteredRule, RuleEntry, RuleSource } from "./types";

const ALL_TREES: readonly Tree[] = ["shared", "libs", "apps"];

const load = createRequire(import.meta.url);

/** Every canon tree where the canon is authored inside `root` rather than installed under it, else `shared` and `kind`. @public */
export function registerTrees(root: string, kind: Kind, canonRoot = canonDir): Tree[] {
  const fromRoot = relative(resolve(root), resolve(canonRoot)).split(sep);
  const authoredHere = fromRoot[0] !== ".." && !fromRoot.includes("node_modules");
  return authoredHere ? [...ALL_TREES] : ["shared", kind];
}

/** The canon documents of `trees` and the repository's own, which is every document a marker may sit in. @public */
export function listRuleDocuments(root: string, kind: Kind, trees: readonly Tree[], canonRoot = canonDir): SourceDoc[] {
  const canon = trees.flatMap((tree) => listCanonSources(tree, canonRoot).filter((doc) => doc.tree === tree));
  return [...canon, ...listLocalSources(root, kind)].map((doc) => ({ ...doc, path: doc.path.split(sep).join(posix.sep) }));
}

/** What `loadRuleSources` reads. @public */
export interface RuleSourcesOptions {
  root: string;
  /** The canon trees whose rule files are read. */
  trees: readonly Tree[];
  /** The repository's own rule file, relative to `root`; an absent file declares nothing. Defaults to `config/rules.config.ts`. */
  rulesFile?: string;
  /** Walked for `<tree>/<DOC>.ts`, each mirroring one canon document. Defaults to `rulesCanonRoot`. */
  canonRulesRoot?: string;
  /** The repository's detector-excludes file, relative to `root`; an absent file excludes nothing. Defaults to `config/detector-excludes.config.ts`. */
  detectorExcludesFile?: string;
}

function loadRuleModule(file: string, label: string): Result<Record<string, unknown>, string> {
  try {
    return ok(load(file) as Record<string, unknown>);
  } catch (error) {
    return err(`${label}: could not be loaded — ${error instanceof Error ? error.message : String(error)}`);
  }
}

function readRuleEntries(module: Record<string, unknown>, label: string): Result<readonly RuleEntry[], string> {
  const entries = module.rules;
  if (entries === undefined) return err(`${label}: has no \`rules\` export — export \`const rules = defineRules([...])\``);
  if (!Array.isArray(entries))
    return err(`${label}: the \`rules\` export is not an array of rule entries — export \`const rules = defineRules([...])\``);
  return ok(entries as readonly RuleEntry[]);
}

function isDetectorExclude(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { globs, reason } = value as Record<string, unknown>;
  return Array.isArray(globs) && globs.every((glob) => typeof glob === "string") && typeof reason === "string";
}

function readDetectorExcludes(module: Record<string, unknown>, label: string): Result<DetectorExcludes | undefined, string> {
  const excludes = module.detectorExcludes;
  if (excludes === undefined) return ok(undefined);
  const { all = [], warn = [], rules = {} } = typeof excludes === "object" && excludes !== null ? (excludes as Record<string, unknown>) : {};
  const wellFormed =
    typeof excludes === "object" &&
    excludes !== null &&
    Array.isArray(all) &&
    all.every(isDetectorExclude) &&
    Array.isArray(warn) &&
    warn.every(isDetectorExclude) &&
    typeof rules === "object" &&
    rules !== null &&
    Object.values(rules).every(isDetectorExclude);
  if (!wellFormed)
    return err(
      `${label}: the \`detectorExcludes\` export is not \`{ all, warn, rules }\` of \`{ globs, reason }\` entries — see \`defineDetectorExcludes\``,
    );
  return ok(excludes as DetectorExcludes);
}

function loadDetectorExcludes(root: string, path: string): Result<RuleSource["detectorExcludes"], string> {
  const full = resolve(root, path);
  if (!existsSync(full)) return ok(undefined);
  const module = loadRuleModule(full, path);
  if (!module.ok) return module;
  if (module.data.detectorExcludes === undefined)
    return err(`${path}: has no \`detectorExcludes\` export — export \`const detectorExcludes = defineDetectorExcludes({...})\``);
  const excludes = readDetectorExcludes(module.data, path);
  if (!excludes.ok) return excludes;
  return ok(excludes.data === undefined ? undefined : { file: deriveRepoRelativePath(root, full), excludes: excludes.data });
}

function loadRuleEntries(file: string, label: string): Result<readonly RuleEntry[], string> {
  const module = loadRuleModule(file, label);
  return module.ok ? readRuleEntries(module.data, label) : module;
}

/** Each rg detector with `heldOut` and the repository's `detectorExcludes` added to its `exclude`: `heldOut` and the `all` entries, its rule's own entry, and the `warn` entries if it is warn-level. @internal */
export function applyDetectorExcludes(
  rules: readonly RegisteredRule[],
  excludes: DetectorExcludes | undefined,
  heldOut: readonly string[] = [],
): RegisteredRule[] {
  const everyGlobs = [...heldOut, ...(excludes?.all ?? []).flatMap((entry) => entry.globs)];
  const warnGlobs = (excludes?.warn ?? []).flatMap((entry) => entry.globs);
  return rules.map((rule) => {
    const ruleGlobs = [...(excludes?.rules?.[rule.id]?.globs ?? []), ...everyGlobs];
    if (ruleGlobs.length === 0 && warnGlobs.length === 0) return rule;
    const detectors = rule.detectors.map((detector) => {
      if (detector.kind !== "rg") return detector;
      const added = detector.level === "warn" ? [...ruleGlobs, ...warnGlobs] : ruleGlobs;
      return added.length === 0 ? detector : { ...detector, exclude: [...(detector.exclude ?? []), ...added] };
    }) as unknown as RegisteredRule["detectors"];
    return { ...rule, detectors };
  });
}

/** The register's own files as globs no detector reads, since `validate-rules` sweeps their examples: the repository's rule file and, where one was loaded inside `root`, the canon rule tree. @internal */
export function listRegisterGlobs(root: string, sources: readonly RuleSource[], canonRulesRoot: string): string[] {
  const repo = sources.filter((source) => source.origin === "repo" && source.file !== source.detectorExcludes?.file).map((source) => source.file);
  const canon = deriveRepoRelativePath(root, resolve(canonRulesRoot));
  const canonInside = sources.some((source) => source.origin === "canon") && canon !== "" && !canon.startsWith("..");
  return canonInside ? [...repo, `${canon}/**`] : repo;
}

/** Where a repository declares its own rules when `rulesFile` names none. @internal */
export const DEFAULT_RULES_FILE = "config/rules.config.ts";

/** Where a repository narrows a rule's rg detectors to its own tree when `detectorExcludesFile` names none. @internal */
export const DEFAULT_DETECTOR_EXCLUDES_FILE = "config/detector-excludes.config.ts";

/** The repository's rule file and every canon rule file under `trees`, read synchronously, or the first that fails to load. @public */
export function loadRuleSources(options: RuleSourcesOptions): Result<RuleSource[], string> {
  const { root, trees } = options;
  const rulesFile = options.rulesFile ?? DEFAULT_RULES_FILE;
  const canonRulesRoot = options.canonRulesRoot ?? rulesCanonRoot;
  const sources: RuleSource[] = [];

  const repoFile = resolve(root, rulesFile);
  const excludes = loadDetectorExcludes(root, options.detectorExcludesFile ?? DEFAULT_DETECTOR_EXCLUDES_FILE);
  if (!excludes.ok) return excludes;
  const detectorExcludes = excludes.data === undefined ? {} : { detectorExcludes: excludes.data };
  if (existsSync(repoFile)) {
    const entries = loadRuleEntries(repoFile, rulesFile);
    if (!entries.ok) return entries;
    sources.push({ origin: "repo", file: deriveRepoRelativePath(root, repoFile), entries: entries.data, ...detectorExcludes });
  } else if (excludes.data !== undefined) sources.push({ origin: "repo", file: excludes.data.file, entries: [], ...detectorExcludes });

  for (const tree of trees) {
    for (const entry of collectFiles(canonRulesRoot, tree, (name) => name.endsWith(".ts") && !isTestSource(name))) {
      const file = resolve(canonRulesRoot, entry);
      const declaredIn = deriveRepoRelativePath(root, file);
      const entries = loadRuleEntries(file, declaredIn);
      if (!entries.ok) return entries;
      const doc = `${entry.slice(tree.length + 1, -".ts".length)}.md`;
      sources.push({ origin: "canon", file: declaredIn, tree, doc, entries: entries.data });
    }
  }
  return ok(sources);
}

/** The register loaded from the rule files of `trees` and the documents those trees and the repository hold, or err naming every entry and marker that does not join. @internal */
export function loadRegister(options: RuleSourcesOptions & { kind: Kind; canonRoot?: string }): Result<RegisteredRule[], string> {
  const { root, kind, trees } = options;
  const sources = loadRuleSources(options);
  if (!sources.ok) return sources;
  const { sites } = collectMarkers(root, listRuleDocuments(root, kind, trees, options.canonRoot ?? canonDir));
  const { rules, problems } = buildRegister(sources.data, sites, kind);
  const excludes = sources.data.find((source) => source.origin === "repo")?.detectorExcludes?.excludes;
  const heldOut = listRegisterGlobs(root, sources.data, options.canonRulesRoot ?? rulesCanonRoot);
  if (problems.length === 0) return ok(applyDetectorExcludes(rules, excludes, heldOut));
  return err(
    problems
      .map((problem) => `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}: ${describeRegisterProblem(problem)}`)
      .join("\n"),
  );
}
