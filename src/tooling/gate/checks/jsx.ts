import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import { createCheckResult, createFailure, createEmptyScanResult } from "../finding";
import type { CheckResult, Finding } from "../types";
import { collectFiles, findComments, isTestSource, unresolvedSourceEntries } from "./source-scan";
import type { JsxCheckOptions } from "./types";

const DEFAULT_PRAGMAS = ["@jsxRuntime automatic", "@jsxImportSource @y-core/forge/render/jsx"] as const;

/** The `.tsx` files the check will judge, as absolute paths. @public */
export function resolveJsxSources(config: JsxCheckOptions): string[] {
  const sources = config.sources ?? ["src"];
  const accept = (name: string): boolean => name.endsWith(".tsx") && !isTestSource(name);
  return sources.flatMap((dir) => collectFiles(config.root, dir, accept)).map((file) => resolve(config.root, file));
}

function leadingPragmas(source: string): Set<string> {
  const stated = new Set<string>();
  let cursor = 0;
  for (const span of findComments(source)) {
    if (source.slice(cursor, span.start).trim() !== "") break;
    cursor = span.end;
    if (span.kind === "block")
      stated.add(
        span.text
          .replace(/^\/\*+/, "")
          .replace(/\*+\/$/, "")
          .trim(),
      );
  }
  return stated;
}

/** Judges one file's source against the pragma rule: each pragma is a block comment of its own among those that open the file. @public */
export function validateJsxSource(file: string, source: string, pragmas: readonly string[] = DEFAULT_PRAGMAS): Finding[] {
  const stated = leadingPragmas(source);
  const missing = pragmas.filter((pragma) => !stated.has(pragma));
  if (missing.length === 0) return [];

  return [createFailure("JSX contract violated", { file, detail: missing.map((pragma) => `missing: /** ${pragma} */`) })];
}

/** Walk the configured sources and judge every `.tsx` file in them. @public */
export function checkJsx(config: JsxCheckOptions): CheckResult {
  const pragmas = config.pragmas ?? DEFAULT_PRAGMAS;
  const files = resolveJsxSources(config);
  if (files.length === 0) return createEmptyScanResult(`\`${(config.sources ?? ["src"]).join("`, `")}\` matched no \`.tsx\` file`, "jsx");
  const unresolved = unresolvedSourceEntries(config.root, config.sources ?? ["src"]);
  if (unresolved.length > 0) return createCheckResult(unresolved, "");

  const findings = files.flatMap((file) => validateJsxSource(relative(config.root, file), readFileSync(file, "utf-8"), pragmas));

  if (findings.length > 0) {
    findings.push(createFailure("Each shipped .tsx file must carry every JSX pragma line."));
  }

  return createCheckResult(findings, `${files.length} .tsx files carry every JSX pragma.`);
}
