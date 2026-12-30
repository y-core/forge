import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { createCheckStep } from "../../src/tooling/gate/builders";
import { createCheckResult, createFailure, createWarning } from "../../src/tooling/gate/finding";
import type { StepOptions } from "../../src/tooling/gate/types";
import type { CheckResult, CheckStep, Finding, StepRequirement, StepTiers } from "../../src/tooling/gate/types";
import { type ChangelogCheckOptions, checkChangelog, readReleasedVersions } from "./checks/changelog";
import { checkDesign, checkDocFences, type DesignCheckOptions, type DocFencesCheckOptions } from "./checks/design";
import { checkDocs, type DocsCheckOptions } from "./checks/docs";
import { checkRatchet, type RatchetCheckOptions, readRatchetBaseline, computeRatchetBaseline } from "./checks/ratchet";
import { checkRules, type RulesCheckOptions, validateExcludeReasons } from "./checks/rules";
import { resolveLibraryDocsDir } from "./corpus/dependency";
import { checkDuplicates, type DuplicateCheckOptions } from "./gate/duplicates";
import { checkWarden, type WardenCheckOptions } from "./gate/warden";
import { canonDir } from "./paths";
import { type CheckFinding, describeAllowProblem, matchRulePatterns } from "./rules/check";
import { loadRegister, loadRuleSources, registerTrees, type RuleSourcesOptions } from "./rules/load";
import type { Tree } from "./types";

const SQLITE: StepRequirement = { tool: "bun:sqlite", probe: () => "Bun" in globalThis, hint: "run the gate under Bun — `bun run verify`" };

/** Checks the governing documents against the subpaths they are required to cite. @public */
export function createDocsStep(config: DocsCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-docs", () => checkDocs(config), options);
}

/** Checks the changelog's headings against the current package version, and its released sections against their recorded digests, stamped by the release tags it reads. @public */
export function createChangelogStep(config: ChangelogCheckOptions, options: StepOptions = {}): CheckStep {
  return {
    ...createCheckStep("validate-changelog", () => checkChangelog(config), options, {
      watches: [config.file ?? "CHANGELOG.md", config.sectionsFile ?? "config/changelog-sections.json", "package.json"],
    }),
    stamp: () => {
      const released = readReleasedVersions(config.root, config.tagPrefix ?? "v");
      return released === undefined ? "none" : createHash("sha256").update(JSON.stringify(released)).digest("hex");
    },
  };
}

/** What the design step needs: the check's config, with the Floor named by its file and its statements read from the register when the step runs. @public */
export interface DesignStepOptions extends Omit<DesignCheckOptions, "floor">, Pick<RuleSourcesOptions, "rulesFile"> {
  /** The Floor document, relative to `designDir`. */
  floor?: string;
}

/** Checks the design corpus against the tree it governs. @public */
export function createDesignStep(config: DesignStepOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep(
    "validate-design",
    () => {
      const { floor, rulesFile, ...check } = config;
      if (floor === undefined) return checkDesign(check);
      const sources = loadRuleSources({ root: config.root, trees: [], ...(rulesFile === undefined ? {} : { rulesFile }) });
      if (!sources.ok) return createCheckResult([createFailure(sources.error)], "");
      const statements = new Map(sources.data.flatMap(({ entries }) => entries.map(({ id, statement }) => [id, statement] as const)));
      return checkDesign({ ...check, floor: { file: floor, statements } });
    },
    options,
  );
}

/** Compiles the code fences of the listed documentation against the exports. @public */
export function createDocFencesStep(config: DocFencesCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("validate-doc-fences", () => checkDocFences(config), options);
}

function pickRuleFileOptions({
  rulesFile,
  canonRulesRoot,
}: Pick<RuleSourcesOptions, "rulesFile" | "canonRulesRoot">): Pick<RuleSourcesOptions, "rulesFile" | "canonRulesRoot"> {
  return { ...(rulesFile === undefined ? {} : { rulesFile }), ...(canonRulesRoot === undefined ? {} : { canonRulesRoot }) };
}

function loadStepRegister(config: PatternStepOptions): ReturnType<typeof loadRegister> {
  const { root, kind } = config;
  const canonRoot = config.canonRoot ?? canonDir;
  const trees = config.trees ?? registerTrees(root, kind, canonRoot);
  return loadRegister({ root, kind, trees, canonRoot, ...pickRuleFileOptions(config) });
}

/** What the rules step needs: the check's config, less what the step loads or reads when it runs. @public */
export interface RulesStepOptions
  extends Omit<RulesCheckOptions, "sources" | "stepLabels">, Pick<RuleSourcesOptions, "rulesFile" | "canonRulesRoot"> {
  /** Called when the step runs. */
  stepLabels: () => readonly string[];
}

/** Loads the rule register and holds it to the prose, the lint configs, the gate and the finding sources. @public */
export function createRulesStep(config: RulesStepOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep(
    "validate-rules",
    () => {
      const { stepLabels, rulesFile, canonRulesRoot, ...check } = config;
      const trees = config.trees ?? registerTrees(config.root, config.kind, config.canonRoot);
      const sources = loadRuleSources({ root: config.root, trees, ...pickRuleFileOptions(config) });
      if (!sources.ok) return createCheckResult([createFailure(sources.error)], "");
      return checkRules({ ...check, trees, sources: sources.data, stepLabels: stepLabels() });
    },
    options,
  );
}

/** What the ratchet step needs to load the register. @public */
export interface RatchetStepOptions
  extends
    Pick<RatchetCheckOptions, "root" | "baseline">,
    Pick<RulesCheckOptions, "kind" | "canonRoot">,
    Pick<RuleSourcesOptions, "rulesFile" | "canonRulesRoot"> {
  /** Defaults to `registerTrees(root, kind, canonRoot)`. */
  trees?: readonly Tree[];
}

/** Holds the review-only share to the baseline, with a fixer that only lowers it. @public */
export function createRatchetStep(config: RatchetStepOptions, options: StepOptions = {}): CheckStep {
  const baseline = config.baseline ?? "config/rules-baseline.json";
  return createCheckStep(
    "warden:ratchet",
    () => {
      const rules = loadStepRegister(config);
      if (!rules.ok) return createCheckResult([createFailure(rules.error)], "");
      return checkRatchet({ root: config.root, baseline, rules: rules.data });
    },
    options,
    {
      fix: () => {
        const rules = loadStepRegister(config);
        if (!rules.ok) throw new Error(rules.error);
        const current = readRatchetBaseline(config.root, baseline);
        if (!current.ok) throw new Error(current.error);
        const tightened = computeRatchetBaseline(current.data, rules.data);
        if (!tightened.ok) throw new Error(tightened.error);
        writeFileSync(resolve(config.root, baseline), `${JSON.stringify(tightened.data, null, 2)}\n`, "utf-8");
        // The repository's formatter has the last word on the file's layout, so a fixed tree passes `format` too.
        const formatted = spawnSync("bun", ["fmt", "--no-script", baseline], { cwd: config.root, encoding: "utf-8" });
        if (formatted.status !== 0)
          throw new Error(`\`bun fmt ${baseline}\` failed after writing the baseline: ${formatted.stderr || formatted.stdout}`);
      },
    },
  );
}

/** What the pattern step needs to load the register; the repository's kind picks the rules in scope. @public */
export interface PatternStepOptions
  extends Pick<RuleSourcesOptions, "root" | "rulesFile" | "canonRulesRoot">, Pick<RulesCheckOptions, "kind" | "canonRoot"> {
  /** Defaults to `registerTrees(root, kind, canonRoot)`. */
  trees?: readonly Tree[];
}

/** Runs every in-scope `rg` detector over the tree: a `fail` hit, a file no pattern could read or an exclude with no reason fails it, and each `warn` rule with hits is one warning naming the command that lists them. @internal */
export function checkPatterns(config: PatternStepOptions): CheckResult {
  const { root, kind } = config;
  const rules = loadStepRegister(config);
  if (!rules.ok)
    return createCheckResult(
      rules.error.split("\n").map((problem) => createFailure(problem)),
      "",
    );
  const inScope = rules.data.filter((rule) => rule.scope.includes(kind));
  const report = matchRulePatterns({ root, rules: inScope });
  if (!report.ok) return createCheckResult([createFailure(report.error)], "");

  const excludes = loadRuleSources({ root, trees: [], ...pickRuleFileOptions(config) });
  if (!excludes.ok) return createCheckResult([createFailure(excludes.error)], "");

  const checked = new Map(report.data.rules.map((rule) => [rule.id, rule]));
  const findings: Finding[] = excludes.data.flatMap(validateExcludeReasons);
  const warned = new Map<string, CheckFinding[]>();
  for (const hit of report.data.findings) {
    if (hit.level === "fail") {
      const rule = checked.get(hit.rule);
      findings.push(
        createFailure(rule?.statement ?? hit.rule, {
          file: hit.file,
          line: hit.line,
          rule: hit.rule,
          detail: [hit.match, ...(rule === undefined ? [] : [`rationale: ${rule.rationale}`])],
        }),
      );
    } else warned.set(hit.rule, [...(warned.get(hit.rule) ?? []), hit]);
  }
  for (const [rule, hits] of warned) {
    const first = hits[0];
    findings.push(
      createWarning(`${hits.length} hit(s) to triage — \`warden check --rules ${rule}\` lists them with the triage`, {
        rule,
        ...(first === undefined ? {} : { file: first.file, line: first.line }),
      }),
    );
  }
  for (const problem of report.data.allowProblems) {
    findings.push(createFailure(describeAllowProblem(problem), { file: problem.file, line: problem.line, rule: problem.rule }));
  }
  for (const file of report.data.skipped) {
    findings.push(createFailure("holds a NUL byte, so `rg` reads it as binary and no pattern checks it — write the byte as an escape", { file }));
  }
  const patterns = inScope.flatMap((rule) => rule.detectors.filter((detector) => detector.kind === "rg")).length;
  return createCheckResult(findings, `${patterns} patterns over ${report.data.scanned} files`);
}

/** Holds the tree to the register's line patterns. @public */
export function createPatternStep(config: PatternStepOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("warden:check", () => checkPatterns(config), options);
}

/** Rebuilds the gate's index and holds the corpus's section ids, citations, filenames and catalogue. @public */ // warden-allow plain-language-us-spelling-code — names the `warden catalogue` command or its `CATALOGUE.md`
export function createWardenStep(config: WardenCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("warden:index", () => checkWarden(config), options, { requires: SQLITE });
}

/** Reports two sections saying the same thing, which the single-home rule forbids. @public */
export function createDuplicatesStep(config: DuplicateCheckOptions, options: StepOptions = {}): CheckStep {
  return createCheckStep("warden:duplicates", () => checkDuplicates(config), options);
}

/** What a consuming application needs to state to take the warden rows. @public */
export interface WardenAppStepOptions {
  /** Repository root that every check resolves and reports its paths against. */
  root: string;
  /** The consuming package's name, for the subpath half of the docs check. */
  packageName: string;
  /** The corpus tree this repository clones. Defaults to `"apps"`. */
  kind?: DocsCheckOptions["kind"];
  /** Directories a citation may name. Defaults to `listCanonCitableDirs`; the installed library's own `docs/` is appended, so never list it. */
  citableDirs?: NonNullable<DocsCheckOptions["citableDirs"]>;
  /** This repository's own `docs/`; omit where it keeps none. */
  decisionsDir?: string;
  /** Subpaths the docs check holds citations against. Defaults to `{}` — an app publishes none. */
  exports?: DocsCheckOptions["exports"];
  /** Frontmatter keys a document must declare; omit to require none. */
  requiredFrontmatter?: DocsCheckOptions["requiredFrontmatter"];
}

/** The installed canon's `shared` tree and the `kind` tree, relative to `root`, as a citation names them. @public */
export function listCanonCitableDirs(root: string, kind: NonNullable<DocsCheckOptions["kind"]>, canonRoot = canonDir): string[] {
  return [relative(root, join(canonRoot, "shared")), relative(root, join(canonRoot, kind))];
}

/** The rows every consuming application merges into its table with `mergeTiers`. @public */
export function createWardenAppSteps(options: WardenAppStepOptions): StepTiers {
  const { root } = options;
  const kind = options.kind ?? "apps";
  const scope = { root, kind, dependency: true } as const;
  const libraryDocs = resolveLibraryDocsDir(root);
  const citableDirs = options.citableDirs ?? listCanonCitableDirs(root, kind);
  return {
    static: [
      ...(kind === "shared" ? [] : [createPatternStep({ root, kind })]),
      createDocsStep({
        root,
        packageName: options.packageName,
        exports: options.exports ?? {},
        kind,
        citableDirs: libraryDocs === undefined ? citableDirs : [...citableDirs, libraryDocs],
        ...(options.decisionsDir === undefined ? {} : { decisionsDir: options.decisionsDir }),
        ...(options.requiredFrontmatter === undefined ? {} : { requiredFrontmatter: options.requiredFrontmatter }),
      }),
    ],
    unit: [createWardenStep(scope), createDuplicatesStep(scope)],
  };
}
