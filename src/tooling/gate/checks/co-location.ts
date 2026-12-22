import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseCallableExports } from "./barrel-parse";
import { collectFiles, isTestSource, unresolvedSourceEntries } from "./source-scan";
import type { CoLocationCheckOptions } from "./types";

const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

const DECLARED_NAMES = ["types.ts", "bin.ts"] as const;

interface Module {
  file: string;
  candidates: string[];
}

function stem(file: string): string {
  const ext = MODULE_EXTENSIONS.find((candidate) => file.endsWith(candidate));
  return ext ? file.slice(0, -ext.length) : file;
}

function basename(file: string): string {
  return file.slice(file.lastIndexOf("/") + 1);
}

/** Every filename that would count as a co-located test for `file`. @public */
export function testCandidates(file: string): string[] {
  const base = stem(file);
  return [`${base}.test.ts`, `${base}.test.tsx`, `${base}.browser.ts`];
}

/** Whether a module's filename declares it needs no test of its own. @public */
export function isDeclaredByName(file: string): boolean {
  return DECLARED_NAMES.includes(basename(file) as (typeof DECLARED_NAMES)[number]);
}

function needsTest(name: string): boolean {
  if (!MODULE_EXTENSIONS.some((ext) => name.endsWith(ext))) return false;
  if (isTestSource(name)) return false;
  return name !== "mod.ts";
}

/** Reports every source module with no co-located test beside it. @public */
export function checkCoLocation(config: CoLocationCheckOptions): CheckResult {
  const exempt = config.exempt ?? new Map<string, string>();
  const walked = config.sources.flatMap((dir) => collectFiles(config.root, dir, () => true));
  if (walked.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no file`, "co-location");
  const unresolved = unresolvedSourceEntries(config.root, config.sources);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");
  const present = new Set(walked);
  const modules: Module[] = walked.filter((file) => needsTest(basename(file))).map((file) => ({ file, candidates: testCandidates(file) }));

  const stale = [...exempt.keys()]
    .filter((file) => !present.has(file))
    .map((file) => createFailure(`\`${file}\` is exempt from the co-location check but is not a module it walks — delete the entry`));

  const reasonless = [...exempt]
    .filter(([, reason]) => reason.trim() === "")
    .map(([file]) => createFailure(`\`${file}\` is exempt from the co-location check with no reason — say why, or give it a test`));

  const redundant = [...exempt.keys()]
    .filter(isDeclaredByName)
    .map((file) =>
      createFailure(`\`${file}\` is exempt from the co-location check, which its filename convention already does — delete the entry`),
    );

  const tested = modules
    .filter((module) => exempt.has(module.file) && module.candidates.some((candidate) => present.has(candidate)))
    .map((module) => createFailure("is exempt from the co-location check but has a co-located test — delete the entry", { file: module.file }));

  const smuggled = modules
    .filter((module) => isDeclaredByName(module.file) && !module.candidates.some((candidate) => present.has(candidate)))
    .flatMap((module) => {
      const callables = [...parseCallableExports(readFileSync(resolve(config.root, module.file), "utf-8"))].sort();
      if (callables.length === 0) return [];
      return [
        createFailure(`\`${basename(module.file)}\` needs no co-located test only while it declares — this one exports a callable`, {
          file: module.file,
          detail: [callables.join(", "), "give it a test, or move the function to a module that has one"],
        }),
      ];
    });

  const findings: Finding[] = modules
    .filter(
      (module) => !exempt.has(module.file) && !isDeclaredByName(module.file) && !module.candidates.some((candidate) => present.has(candidate)),
    )
    .map((module) =>
      createFailure("no co-located test", {
        file: module.file,
        detail: [
          `expected one of: ${module.candidates.map(basename).join(", ")}`,
          "add one, or add this path to the check's `exempt` map with a reason",
        ],
      }),
    );

  const unrun = walked
    // warden-allow forge-test-suffix-one-list — finds a misnamed spec to report, not a test file to skip
    .filter((file) => file.endsWith(".browser.tsx"))
    .map((file) => createFailure("is a browser spec no runner executes — the browser projects match `*.browser.ts`, so rename it", { file }));

  const judged = modules.filter((module) => !exempt.has(module.file) && !isDeclaredByName(module.file)).length;
  return createCheckResult(
    [...stale, ...reasonless, ...redundant, ...tested, ...smuggled, ...unrun, ...findings],
    `${judged - findings.length} of ${judged} modules have a co-located test`,
  );
}
