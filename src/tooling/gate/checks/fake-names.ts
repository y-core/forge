import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { blankSourceLiterals, findLineAtIndex, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { SourceConventionCheckOptions } from "./types";

const isTestFile = (name: string): boolean => /\.(?:test|browser|workerd|fixture)\.tsx?$/.test(name);

const FUNCTION_NAME =
  /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)|\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*?)?=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*(?::[^=]*?)?=>|[A-Za-z_$][\w$]*\s*=>|<[^>]*>\s*\()/g;

const NAMES_A_FAKE = /^(?:fake|mock|stub)[A-Z0-9]|(?:Fake|Mock|Stub)(?:[A-Z0-9]|$)/;

/** Every function in `source` named as a fake, mock or stub maker but not `createFake*`, by name and line. @public */
export function findMisnamedFakes(source: string): { name: string; line: number }[] {
  const code = blankSourceLiterals(source);
  return [...code.matchAll(FUNCTION_NAME)].flatMap((match) => {
    const name = match[1] ?? match[2] ?? "";
    if (!NAMES_A_FAKE.test(name) || /^createFake[A-Z0-9]/.test(name)) return [];
    return [{ name, line: findLineAtIndex(code, match.index ?? 0) }];
  });
}

/** Judges one test file's fake factories against the `createFake*` rule. @public */
export function validateFakeNames(file: string, source: string): Finding[] {
  return findMisnamedFakes(source).map(({ name, line }) =>
    createFailure(`\`${name}\` makes a test fake — name it \`createFake…\``, { file, line }),
  );
}

/** Fails every function under `sources`' specs and fixtures that makes a fake under a name other than `createFake*`. @public */
export function checkFakeNames(config: SourceConventionCheckOptions): CheckResult {
  const files = resolveSources(config.root, config.sources, isTestFile);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no spec or fixture`, "fake-names");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const findings = files.flatMap((file) => validateFakeNames(file, readFileSync(resolve(config.root, file), "utf-8")));
  if (findings.length > 0)
    findings.push(
      createFailure("A test fake is made by a `createFake`-prefixed factory, so a reader tells a fake from the real thing by its name."),
    );
  return createCheckResult(findings, `${files.length} specs and fixtures name every fake factory \`createFake…\``);
}
