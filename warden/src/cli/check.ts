import { createCommand } from "../../../src/tooling/cli/command";
import { CliError } from "../../../src/tooling/cli/errors";
import type { CommandBase } from "../../../src/tooling/cli/types";
import { resolveRepoRoot } from "../paths";
import { type CheckReport, buildRgArgv, describeAllowProblem, matchRulePatterns } from "../rules/check";
import { loadRegister, registerTrees } from "../rules/load";
import type { RegisteredRule, RgDetector } from "../rules/types";
import { resolveKind } from "../sync/kind";
import { KIND_FLAG, ROOT_FLAG } from "./flags";

function splitCommaList(value: string | undefined): string[] | undefined {
  return value === undefined
    ? undefined
    : value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
}

function quote(arg: string): string {
  return /^[\w./=-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`;
}

function renderCheckReport(report: CheckReport, rules: readonly RegisteredRule[]): string[] {
  const lines: string[] = [];
  for (const rule of report.rules) {
    const hits = report.findings.filter((finding) => finding.rule === rule.id);
    const levels = (["fail", "warn"] as const).filter((level) => hits.some((hit) => hit.level === level));
    lines.push(`[${rule.id}] ${levels.join("+")} — ${rule.statement}`, `  rationale: ${rule.rationale}`);
    if (rule.triage !== undefined) lines.push(`  triage: ${rule.triage}`);
    const detectors = rules.find(({ id }) => id === rule.id)?.detectors.filter((d): d is RgDetector => d.kind === "rg") ?? [];
    for (const detector of detectors) lines.push(`  rg: ${buildRgArgv(detector).map(quote).join(" ")}`);
    for (const hit of hits) lines.push(`  ${hit.level} ${hit.file}:${hit.line}: ${hit.match}`);
  }
  for (const problem of report.allowProblems) lines.push(`[warden-allow] ${problem.file}:${problem.line}: ${describeAllowProblem(problem)}`);
  for (const file of report.skipped) lines.push(`[binary] ${file}: holds a NUL byte, so no pattern checked it — write the byte as an escape`);
  const failing = report.findings.filter((finding) => finding.level === "fail").length;
  lines.push(
    `${report.findings.length} hit(s), ${failing} fail-level, across ${report.rules.length} rule(s) over ${report.scanned} file(s), ${report.skipped.length} skipped as binary`,
  );
  return lines;
}

/** Builds `warden check`: the register's line patterns over the tree, a file list or a diff, each hit with its rule's statement and triage. @public */
export function createCheckCommand(): CommandBase {
  return createCommand({
    name: "check",
    description: "Match the register's rg patterns over the tree, --files or --diff, printing each hit with its rule, rationale and triage",
    flags: {
      root: ROOT_FLAG,
      kind: KIND_FLAG,
      files: { type: "string", description: "Comma-separated repository-relative files to check instead of the tree" },
      diff: { type: "string", description: "Check only files changed against this git ref, untracked ones included" },
      rules: { type: "string", description: "Comma-separated rule ids to run instead of every rule in scope" },
      json: { type: "boolean", description: "Print the `CheckReport` as JSON" },
    },
    run: (_args, flags) => {
      if (flags.files !== undefined && flags.diff !== undefined) throw new CliError("invalid-args", "name --files or --diff, not both");
      const root = resolveRepoRoot(flags.root);
      const kind = resolveKind(root, flags.kind);
      const register = loadRegister({ root, kind, trees: registerTrees(root, kind) });
      if (!register.ok) throw new CliError("invalid-args", register.error);
      const ids = splitCommaList(flags.rules);
      const rules = ids === undefined ? register.data.filter((rule) => rule.scope.includes(kind)) : register.data;
      const files = splitCommaList(flags.files);
      const report = matchRulePatterns({
        root,
        rules,
        ...(files === undefined ? {} : { files }),
        ...(flags.diff === undefined ? {} : { diff: flags.diff }),
        ...(ids === undefined ? {} : { ids }),
      });
      if (!report.ok) throw new CliError("invalid-args", report.error);
      console.log(flags.json ? JSON.stringify(report.data, null, 2) : renderCheckReport(report.data, rules).join("\n"));
      const failing = report.data.findings.filter((finding) => finding.level === "fail").length;
      if (failing > 0) throw new CliError("external", `${failing} fail-level hit(s) — each is a rule the gate holds`);
      const { allowProblems, skipped } = report.data;
      if (allowProblems.length > 0) throw new CliError("external", `${allowProblems.length} allow marker(s) refused — the gate fails each`);
      if (skipped.length > 0) throw new CliError("external", `${skipped.length} file(s) no pattern could read — the gate fails each`);
    },
  });
}
