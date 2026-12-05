import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkResult, fail, scannedNothing } from "../finding";
import type { CheckResult, Finding } from "../types";
import { isSecretsBoundaryTarget, secretsStoreLines } from "./dev-bundle";
import { parseImports, resolveSpecifier } from "./namespace-graph-parse";
import { isTestSource, resolveSources } from "./source-scan";
import type { SecretsBoundaryCheckConfig } from "./types";

const SCANNED = (name: string): boolean => /\.(?:[cm]?[jt]s|tsx|jsx)$/.test(name) && !isTestSource(name) && !isSecretsBoundaryTarget(name);

const RULE = "forge-secrets-dev-boundary";

function judgeSource(file: string, source: string): Finding[] {
  const crossings = parseImports(source)
    .filter((ref) => ref.kind !== "type" && isSecretsBoundaryTarget(resolveSpecifier(file, ref.specifier) ?? ref.specifier))
    .map((ref) =>
      fail(`\`${file}\` imports \`${ref.specifier}\`, which Worker code may never reach`, {
        file,
        line: ref.line,
        rule: RULE,
        detail: ["secret fixtures and tooling are for tests and the CLI; Worker code reads secrets only from its env bindings"],
      }),
    );
  const named = secretsStoreLines(source).map((line) =>
    fail(`\`${file}\` names \`.forge/secrets\`, the dev secrets store`, {
      file,
      line,
      rule: RULE,
      detail: ["only forge's tooling reads the store; Worker code reads secrets from its env bindings"],
    }),
  );
  return [...crossings, ...named];
}

/** Fails Worker-reachable source that imports a `secrets.fixtures` module or one under `src/tooling/`, or names `.forge/secrets`. @public */
export function checkSecretsBoundary(config: SecretsBoundaryCheckConfig): CheckResult {
  const sources = config.sources ?? ["src", "!src/tooling"];
  const files = resolveSources(config.root, sources, SCANNED);
  if (files.length === 0) return scannedNothing(`\`${sources.join("`, `")}\` matched no source`, "secrets-boundary");
  const findings = files.flatMap((file) => judgeSource(file, readFileSync(resolve(config.root, file), "utf-8")));
  return checkResult(findings, `${files.length} Worker sources reach no secret fixture, no tooling and no \`.forge/secrets\``);
}
