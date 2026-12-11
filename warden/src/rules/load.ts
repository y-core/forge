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
import type { RegisteredRule, RuleEntry, RuleSource } from "./types";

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
}

function loadRuleEntries(file: string, label: string): Result<readonly RuleEntry[], string> {
  let module: unknown;
  try {
    module = load(file);
  } catch (error) {
    return err(`${label}: could not be loaded — ${error instanceof Error ? error.message : String(error)}`);
  }
  const entries = (module as Record<string, unknown>).rules;
  if (entries === undefined) return err(`${label}: has no \`rules\` export — export \`const rules = defineRules([...])\``);
  if (!Array.isArray(entries))
    return err(`${label}: the \`rules\` export is not an array of rule entries — export \`const rules = defineRules([...])\``);
  return ok(entries as readonly RuleEntry[]);
}

/** Where a repository declares its own rules when `rulesFile` names none. @internal */
export const DEFAULT_RULES_FILE = "config/rules.config.ts";

/** The repository's rule file and every canon rule file under `trees`, read synchronously, or the first that fails to load. @public */
export function loadRuleSources(options: RuleSourcesOptions): Result<RuleSource[], string> {
  const { root, trees } = options;
  const rulesFile = options.rulesFile ?? DEFAULT_RULES_FILE;
  const canonRulesRoot = options.canonRulesRoot ?? rulesCanonRoot;
  const sources: RuleSource[] = [];

  const repoFile = resolve(root, rulesFile);
  if (existsSync(repoFile)) {
    const entries = loadRuleEntries(repoFile, rulesFile);
    if (!entries.ok) return entries;
    sources.push({ origin: "repo", file: deriveRepoRelativePath(root, repoFile), entries: entries.data });
  }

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
  if (problems.length === 0) return ok(rules);
  return err(
    problems
      .map((problem) => `${problem.file}${problem.line === undefined ? "" : `:${problem.line}`}: ${describeRegisterProblem(problem)}`)
      .join("\n"),
  );
}
