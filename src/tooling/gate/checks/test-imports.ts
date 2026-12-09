import { existsSync, readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";

import { createCheckResult, createEmptyScanResult, createFailure } from "../finding";
import type { CheckResult, Finding } from "../types";
import { parseSpecifierPath } from "./namespace-graph-parse";
import { findLineAtIndex, maskSourceComments, resolveSources, unresolvedSourceEntries } from "./source-scan";
import type { TestImportsCheckOptions } from "./types";

const isSpec = (name: string): boolean => /\.(?:test|browser|workerd)\.tsx?$/.test(name);

const BARREL = /^(?:mod|index)\.tsx?$/;

const MODULE_CANDIDATES = [".ts", ".tsx", "/mod.ts", "/mod.tsx", "/index.ts", "/index.tsx"] as const;

const STATIC_IMPORT = /\bimport\s+(?:type\s+)?([\w$*{},\s]*?)\s*from\s*(["'])([^"'\n]+)\2/g;

const DYNAMIC_IMPORT = /\bimport\s*\(\s*(["'])([^"'\n]+)\1\s*\)/g;

const REEXPORT = /\bexport\s+(?:type\s+)?\{([^}]*)\}\s*from\b/g;

function isOwnBarrel(spec: string, barrel: string): boolean {
  return posix.basename(spec).startsWith("mod.") && posix.dirname(spec) === posix.dirname(barrel);
}

function importedNames(clause: string): string[] | "whole" {
  if (/\*\s*as\b/.test(clause)) return "whole";
  const named = /\{([^}]*)\}/.exec(clause)?.[1] ?? "";
  const names = named
    .split(",")
    .map(
      (part) =>
        part
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0] ?? "",
    )
    .filter((name) => name !== "");
  return /^\s*[\w$]+\s*(?:,|$)/.test(clause) ? ["default", ...names] : names;
}

function reexportedNames(barrel: string): Set<string> {
  const code = maskSourceComments(barrel);
  return new Set(
    [...code.matchAll(REEXPORT)].flatMap((match) =>
      (match[1] ?? "").split(",").map(
        (part) =>
          part
            .trim()
            .replace(/^type\s+/, "")
            .split(/\s+as\s+/)
            .at(-1) ?? "",
      ),
    ),
  );
}

/** Judges one spec's relative imports: each that takes from a `mod` or `index` barrel a name the barrel only re-exports fails, save a barrel's own spec; `readModule` answers a repo-relative file's text, or `null`. @public */
export function validateTestImports(file: string, source: string, readModule: (path: string) => string | null): Finding[] {
  const code = maskSourceComments(source);
  const sites = [
    ...[...code.matchAll(STATIC_IMPORT)].map((match) => ({
      index: match.index ?? 0,
      specifier: match[3] ?? "",
      names: importedNames(match[1] ?? ""),
    })),
    ...[...code.matchAll(DYNAMIC_IMPORT)].map((match) => ({ index: match.index ?? 0, specifier: match[2] ?? "", names: "whole" as const })),
  ];
  return sites.flatMap(({ index, specifier, names }) => {
    const base = parseSpecifierPath(file, specifier);
    if (base === null) return [];
    const target = MODULE_CANDIDATES.map((suffix) => `${base}${suffix}`).find((path) => readModule(path) !== null);
    if (target === undefined || !BARREL.test(posix.basename(target)) || isOwnBarrel(file, target)) return [];
    const reexported = reexportedNames(readModule(target) ?? "");
    const through = names === "whole" ? [...reexported] : names.filter((name) => reexported.has(name));
    if (through.length === 0) return [];
    return [
      createFailure(
        `\`${specifier}\` takes ${names === "whole" ? "the whole barrel" : through.map((name) => `\`${name}\``).join(", ")} through the barrel \`${target}\``,
        { file, line: findLineAtIndex(code, index), detail: ["import each name from the module that declares it"] },
      ),
    ];
  });
}

/** Fails every spec under `sources` that takes a re-exported name through a barrel other than its own. @public */
export function checkTestImports(config: TestImportsCheckOptions): CheckResult {
  const files = resolveSources(config.root, config.sources, isSpec);
  if (files.length === 0) return createEmptyScanResult(`\`${config.sources.join("`, `")}\` matched no spec`, "test-imports");
  const unresolved = unresolvedSourceEntries(config.root, config.sources, "file or directory");
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const exempt = config.exempt ?? new Map<string, string>();
  const misconfigured = [...exempt].flatMap(([spec, reason]) => [
    ...(reason.trim() === "" ? [createFailure(`\`${spec}\` is exempt from the test-imports check with no reason`)] : []),
    ...(files.includes(spec) ? [] : [createFailure(`exempt entry \`${spec}\` names no spec the walk judges`)]),
  ]);
  if (misconfigured.length > 0) return createCheckResult(misconfigured, "");

  const readModule = (path: string): string | null => {
    const full = resolve(config.root, path);
    return existsSync(full) && statSync(full).isFile() ? readFileSync(full, "utf-8") : null;
  };
  const judged = files.filter((file) => !exempt.has(file));
  const findings = judged.flatMap((file) => validateTestImports(file, readFileSync(resolve(config.root, file), "utf-8"), readModule));
  if (findings.length > 0) {
    findings.push(
      createFailure("A spec reaches its subject through the module that declares it, so a re-export bug cannot hide behind the barrel."),
    );
  }
  return createCheckResult(findings, `${judged.length} specs take nothing through a barrel but their own`);
}
