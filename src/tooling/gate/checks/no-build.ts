import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Step } from "../types";

const BUILDS = /^(?:esbuild|tsc|tsup|rollup|vite|webpack)(?:@\S+)?$|^build(?::|$)/;
const BUILD_BINARY = /(?:^|\/)(?:esbuild|tsc|tsup|rollup|vite|webpack)(?:\.[cm]?js|\.cmd|\.exe)?$/;
const BINARY_DIR = /(?:^|\/)\.?bin\//;
const COMMAND_STRING_FLAG = /^-[A-Za-z]*c$/;

function isBuild(word: string, leads: boolean): boolean {
  return BUILDS.test(word) || (BUILD_BINARY.test(word) && (leads || BINARY_DIR.test(word)));
}

function buildIn(command: readonly string[]): string | undefined {
  for (const [at, word] of command.entries()) {
    if (isBuild(word, at === 0)) return word;
    if (!COMMAND_STRING_FLAG.test(command[at - 1] ?? "")) continue;
    for (const segment of word.split(/[;&|()\n]+/)) {
      const nested = buildIn(segment.split(/[\s"']+/).filter((part) => part !== ""));
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

/** Fails every resolved row whose command or `--fix` command runs a bundler, the compiler, or a `build` script, by name, by path or inside a `sh -c` string, and refuses a table with no row. @public */
export function checkNoBuild(steps: readonly Step[]): CheckResult {
  if (steps.length === 0) return createEmptyScanResult("the step table holds no row", "no-build", "judged");
  const findings = steps.flatMap((step) => {
    const tool = buildIn(step.cmd ?? []) ?? (Array.isArray(step.fix) ? buildIn(step.fix) : undefined);
    return tool === undefined
      ? []
      : [
          createFailure(`row \`${step.label}\` runs \`${tool}\` — the library is consumed as raw TypeScript, so no gate step builds it`, {
            rule: "forge-gate-no-build-step",
          }),
        ];
  });
  return createCheckResult(findings, `${steps.length} rows, none of them a build`);
}
