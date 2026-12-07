import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { MODERN_CSS_RULES, getModernCssRule } from "../../lint/modern-css-rules";
import { checkResult, createFailure, createEmptyScanResult, createWarning } from "../finding";
import type { CheckResult, Finding } from "../types";
import { MODERN_CSS_DEFERRED } from "./modern-css-deferred";
import { findModernCssViolations } from "./modern-css-parse";
import { declaresCrossDocumentTransition, findModernCssSourceViolations } from "./modern-css-source-parse";
import { resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { DeferredFinding } from "./types";
import type { ModernCssFinding } from "./types";
import type { ModernCssCheckConfig } from "./types";

const SKIPPED = (name: string): boolean => /\.test\.tsx?$/.test(name) || /\.browser\.tsx?$/.test(name);

const SCANNED = (name: string): boolean => /\.(?:css|scss|sass|tsx?)$/.test(name) && !SKIPPED(name);

const PREPROCESSED = (name: string): boolean => /\.(?:scss|sass)$/.test(name);

function covers(entry: DeferredFinding, finding: ModernCssFinding): boolean {
  return entry.ruleId === finding.ruleId && (finding.file === entry.path || finding.file.startsWith(`${entry.path}/`));
}

/** Run every Tier A rule over the configured sources. @public */
export function checkModernCss(config: ModernCssCheckConfig): CheckResult {
  const { root, sources } = config;
  const deferrals = config.deferred ?? MODERN_CSS_DEFERRED;
  const owned = deferrals.filter((entry) => entry.owner.trim() !== "");
  const files = resolveSources(root, sources, SCANNED);

  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no stylesheet or source`, "modern-CSS");
  const unresolved = unresolvedSourceEntries(root, sources, "file or directory");
  if (unresolved.length > 0) return checkResult(unresolved, "");

  // One read per file, not two: both passes below want the same text.
  const sourced = files.map((file) => [file, readFileSync(resolve(root, file), "utf-8")] as const);
  // A preprocessor stylesheet is only ever reported for being one, so no textual rule reads it.
  const violations = sourced.filter(([file]) => !PREPROCESSED(file)).flatMap(([file, text]) => findModernCssViolations(text, file));
  const context = { crossDocumentTransition: sourced.some(([file, text]) => file.endsWith(".css") && declaresCrossDocumentTransition(text)) };
  const adoption = sourced.flatMap(([file, text]) => findModernCssSourceViolations(text, file, context));
  const findings: Finding[] = [];
  let deferred = 0;

  for (const violation of violations) {
    if (owned.some((entry) => covers(entry, violation))) {
      deferred += 1;
      continue;
    }
    const rule = getModernCssRule(violation.ruleId);
    findings.push(
      (rule.severity === "fail" ? createFailure : createWarning)(violation.detail, {
        file: violation.file,
        line: violation.line,
        rule: violation.ruleId,
      }),
    );
  }

  for (const violation of adoption) {
    findings.push(createWarning(violation.detail, { file: violation.file, line: violation.line, rule: violation.ruleId }));
  }

  for (const entry of deferrals) {
    if (entry.owner.trim() === "") {
      findings.push(createFailure(`\`${entry.path}\` defers \`${entry.ruleId}\` with no owner — a deferral names the task that closes it`));
      continue;
    }
    if (violations.some((violation) => covers(entry, violation))) continue;
    findings.push(
      createFailure(`\`${entry.path}\` defers \`${entry.ruleId}\`, which it no longer violates — delete the entry, the list only shrinks`),
    );
  }

  return checkResult(findings, `${files.length} files scanned against ${Object.keys(MODERN_CSS_RULES).length} rules, ${deferred} deferred.`);
}
