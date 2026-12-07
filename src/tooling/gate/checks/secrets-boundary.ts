import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { checkResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { isSecretsBoundaryTarget, secretsStoreLines } from "./dev-bundle";
import { parseImports, publishedSubpaths, resolveSpecifier } from "./namespace-graph-parse";
import { importTargets, readPackageImports, readPackageSelf } from "./package-imports";
import { maskSourceComments, isTestSource, findLineAtIndex, resolveSources } from "./source-scan";
import { pathAliasTargets, readTsconfigPaths } from "./tsconfig-paths";
import type { ImportRef, PackageImports, SecretsBoundaryCheckConfig, TsconfigPaths } from "./types";

const SCANNED = (name: string): boolean => /\.(?:[cm]?[jt]s|tsx|jsx)$/.test(name) && !isTestSource(name) && !isSecretsBoundaryTarget(name);

const RULE = "forge-secrets-dev-boundary";

const FORGE_TOOLING = "@y-core/forge/tooling";

const REQUIRE_CALL = /\brequire\s*\(\s*(["'`])([^"'`$\n]+)\1\s*\)/g;

interface BoundaryContext {
  readonly imports: PackageImports;
  readonly aliases: TsconfigPaths;
  readonly published: ReadonlyMap<string, string>;
}

function requireSites(source: string): ImportRef[] {
  const code = maskSourceComments(source);
  return [...code.matchAll(REQUIRE_CALL)].map((match) => ({ line: findLineAtIndex(code, match.index), specifier: match[2] ?? "", kind: "value" }));
}

function reachesBoundary(file: string, specifier: string, context: BoundaryContext): boolean {
  if (specifier === FORGE_TOOLING || specifier.startsWith(`${FORGE_TOOLING}/`)) return true;
  const resolved = resolveSpecifier(file, specifier);
  if (resolved !== null) return isSecretsBoundaryTarget(resolved);
  const self = context.published.get(specifier);
  const mapped = [
    ...importTargets(context.imports, specifier),
    ...pathAliasTargets(context.aliases, specifier),
    ...(self === undefined ? [] : [self]),
  ];
  return (mapped.length > 0 ? mapped : [specifier]).some(isSecretsBoundaryTarget);
}

function judgeSource(file: string, source: string, context: BoundaryContext): Finding[] {
  const crossings = [...parseImports(source), ...requireSites(source)]
    .sort((a, b) => a.line - b.line)
    .filter((ref) => ref.kind !== "type" && reachesBoundary(file, ref.specifier, context))
    .map((ref) =>
      createFailure(`\`${file}\` imports \`${ref.specifier}\`, which Worker code may never reach`, {
        file,
        line: ref.line,
        rule: RULE,
        detail: ["secret fixtures and tooling are for tests and the CLI; Worker code reads secrets only from its env bindings"],
      }),
    );
  const named = secretsStoreLines(source).map((line) =>
    createFailure(`\`${file}\` names \`.forge/secrets\`, the dev secrets store`, {
      file,
      line,
      rule: RULE,
      detail: ["only forge's tooling reads the store; Worker code reads secrets from its env bindings"],
    }),
  );
  return [...crossings, ...named];
}

/** Fails Worker-reachable source that imports, requires or maps through `#imports` or tsconfig `paths` a `secrets.fixtures` module or one under `src/tooling/`, imports `@y-core/forge/tooling` or a self-import reaching either, or names `.forge/secrets`. @public */
export function checkSecretsBoundary(config: SecretsBoundaryCheckConfig): CheckResult {
  const sources = config.sources ?? ["src", "!src/tooling"];
  const files = resolveSources(config.root, sources, SCANNED);
  if (files.length === 0) return createEmptyScanResult(`\`${sources.join("`, `")}\` matched no source`, "secrets-boundary");
  const aliases = readTsconfigPaths(config.root);
  if (!aliases.ok) {
    return checkResult(
      [
        createFailure(aliases.error, {
          file: "tsconfig.json",
          rule: RULE,
          detail: ["an alias the gate cannot read may reach a secret fixture or tooling unseen"],
        }),
      ],
      "",
    );
  }
  const self = readPackageSelf(config.root);
  const context: BoundaryContext = {
    imports: readPackageImports(config.root),
    aliases: aliases.data,
    published: publishedSubpaths(config.packageName ?? self.name, config.exports ?? self.exports),
  };
  const findings = files.flatMap((file) => judgeSource(file, readFileSync(resolve(config.root, file), "utf-8"), context));
  return checkResult(findings, `${files.length} Worker sources reach no secret fixture, no tooling and no \`.forge/secrets\``);
}
