import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { blankSourceLiterals, findLineAtIndex, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { SourceConventionCheckOptions } from "./types";

const isScannedSource = (name: string): boolean => /\.tsx?$/.test(name) && !name.endsWith(".d.ts");

const MODULE_CONST = /^(?:export\s+)?const\s+([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\s*(?::[^=]*?)?=(?!=)\s*/gm;

const FUNCTION_VALUE = /^(?:async\s+)?(?:function\b|\([^()]*\)\s*(?::[^=]*?)?=>|[A-Za-z_$][\w$]*\s*=>|<[^>]*>\s*\()/;

const CALL_VALUE = /^(?:await\s+)?(?:new\s+)?[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*\s*(?:<[^>()]*>)?\s*[(`]/;

const LITERAL_WRAPPER = /^(?:new\s+(?:Set|Map|WeakSet|WeakMap|RegExp)\b|Object\s*\.\s*freeze\b|freeze[A-Z]\w*\s*\(|String\s*\.\s*raw\b)/;

/** Every module-level SCREAMING_SNAKE `const` in `source` holding a function or a value built by a call, by name and line. @public */
export function findMiscasedConstants(source: string): { name: string; line: number; kind: "function" | "call" }[] {
  const code = blankSourceLiterals(source);
  return [...code.matchAll(MODULE_CONST)].flatMap((match) => {
    const name = match[1] ?? "";
    if (name.length < 2) return [];
    const value = code.slice((match.index ?? 0) + match[0].length);
    const kind = FUNCTION_VALUE.test(value) ? "function" : CALL_VALUE.test(value) && !LITERAL_WRAPPER.test(value) ? "call" : null;
    return kind === null ? [] : [{ name, line: findLineAtIndex(code, match.index ?? 0), kind }];
  });
}

/** Judges one file's module-level constants against the casing rule. @public */
export function validateConstantCasing(file: string, source: string): Finding[] {
  return findMiscasedConstants(source).map(({ name, line, kind }) =>
    createFailure(
      kind === "function"
        ? `\`${name}\` holds a function — name it camelCase and verb-first`
        : `\`${name}\` holds a value built by a call — name it camelCase; SCREAMING_SNAKE is for a literal setting`,
      { file, line },
    ),
  );
}

/** Fails every module-level SCREAMING_SNAKE `const` under `sources` that holds a function or a call's result. @public */
export function checkConstantCasing(config: SourceConventionCheckOptions): CheckResult {
  const files = resolveSources(config.root, config.sources, isScannedSource);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no module`, "constant-casing");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const findings = files.flatMap((file) => validateConstantCasing(file, readFileSync(resolve(config.root, file), "utf-8")));
  if (findings.length > 0) {
    findings.push(
      createFailure("SCREAMING_SNAKE names a fixed value that acts as a setting; a handle, a function or a computed value is camelCase."),
    );
  }
  return createCheckResult(findings, `${files.length} modules name no function or computed value as a setting`);
}
