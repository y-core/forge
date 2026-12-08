import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { DEV_CONDITION } from "../../cf/dev/conditions";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { resolveSpecifier } from "./namespace-graph-parse";
import { conditionTarget, deployTarget } from "./package-imports";
import { maskSourceComments, findLineAtIndex, resolveModuleFile } from "./source-scan";
import type { PackageImports, RelaxPair } from "./types";

/** The alias's file pair, or `null` when the manifest maps no deployable target for it. @internal */
export function relaxPair(imports: PackageImports, alias: string): RelaxPair | null {
  const strict = deployTarget(imports, alias);
  if (strict === null) return null;
  return { alias, strict, dev: conditionTarget(imports, alias, DEV_CONDITION) };
}

/** Rule E: a production module reaches the strict file through the alias, so a development build swaps it for the dev one. @internal */
export function judgeStrictImport(root: string, pair: RelaxPair, file: string, specifier: string, line: number): Finding | null {
  if (file === pair.strict) return null;
  const module = resolveSpecifier(file, specifier);
  if (module === null || (resolveModuleFile(root, module) ?? module) !== pair.strict) return null;
  return createFailure(`\`${specifier}\` imports \`${pair.strict}\` by path, around the \`${pair.alias}\` alias`, {
    file,
    line,
    detail: [
      "a path import resolves to the strict file under every condition, so `forge cf dev` cannot swap in the development answer",
      `import \`${pair.alias}\` instead`,
    ],
  });
}

const DECLARED_EXPORT = /^export\s+(?:declare\s+)?(const|let|var|(?:async\s+)?function\*?|class)\s+([A-Za-z_$][\w$]*)/gm;

// A local export list only: `export { a } from "…"` re-exports a binding this file never declares.
const EXPORT_LIST = /^export\s*\{([^}]*)\}(?!\s*from\b)/gm;

interface DeclaredExport {
  readonly name: string;
  /** The declaring keyword, or `""` for a listed binding this file declares nowhere, such as an import. */
  readonly form: string;
  /** Where the declaration's name ends, so its annotation can be read after it. */
  readonly end: number;
  readonly line: number;
  /** The binding an export list names, which the exported name may rename. */
  readonly local: string;
}

function localDeclaration(masked: string, local: string): RegExpExecArray | null {
  const escaped = local.replaceAll("$", "\\$");
  return new RegExp(`^(?:declare\\s+)?(const|let|var|(?:async\\s+)?function\\*?|class)\\s+${escaped}(?![\\w$])`, "m").exec(masked);
}

function listedExports(source: string, masked: string): DeclaredExport[] {
  return [...masked.matchAll(EXPORT_LIST)].flatMap((list) =>
    (list[1] ?? "").split(",").flatMap((member): DeclaredExport[] => {
      if (/^\s*type\s/.test(member)) return [];
      const [local = "", name = local] = member.trim().split(/\s+as\s+/);
      if (local === "") return [];
      const declared = localDeclaration(masked, local);
      if (declared === null) return [{ name, form: "", end: list.index, line: findLineAtIndex(source, list.index), local }];
      return [{ name, form: declared[1] ?? "", end: declared.index + declared[0].length, line: findLineAtIndex(source, declared.index), local }];
    }),
  );
}

function declaredExports(source: string): DeclaredExport[] {
  const masked = maskSourceComments(source);
  const inline = [...masked.matchAll(DECLARED_EXPORT)].map((match) => ({
    name: match[2] ?? "",
    form: match[1] ?? "",
    end: match.index + match[0].length,
    line: findLineAtIndex(source, match.index),
    local: match[2] ?? "",
  }));
  return [...inline, ...listedExports(source, masked)];
}

const NAMED_CLAUSE = /^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm;
const NAMESPACE_CLAUSE = /^import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/gm;

function strictTwinOperands(root: string, pair: RelaxPair, dev: string, source: string): Map<string, string> {
  const fromStrict = (specifier: string): boolean => {
    const module = resolveSpecifier(dev, specifier);
    return module !== null && (resolveModuleFile(root, module) ?? module) === pair.strict;
  };
  const operands = new Map<string, string>();
  const masked = maskSourceComments(source);
  for (const [, clause = "", specifier = ""] of masked.matchAll(NAMED_CLAUSE)) {
    if (!fromStrict(specifier)) continue;
    for (const member of clause.split(",")) {
      const [imported = "", local = imported] = member
        .replace(/^\s*type\s+/, "")
        .trim()
        .split(/\s+as\s+/);
      if (imported !== "") operands.set(local.trim(), imported.trim());
    }
  }
  for (const [, namespace = "", specifier = ""] of masked.matchAll(NAMESPACE_CLAUSE)) {
    if (!fromStrict(specifier)) continue;
    for (const { name } of declaredExports(readFileSync(resolve(root, pair.strict), "utf-8"))) operands.set(`${namespace}.${name}`, name);
  }
  return operands;
}

const TYPEOF_ANNOTATION = /^\s*:\s*typeof\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)/;

/** Rule F: each dev export the strict file also declares is typed `typeof` its strict twin, because `bun check` reads the strict file alone. @internal */
export function judgeDevExportShapes(root: string, pair: RelaxPair): Finding[] {
  const dev = pair.dev;
  if (dev === null || !existsSync(resolve(root, dev)) || !existsSync(resolve(root, pair.strict))) return [];
  const strictNames = new Set(declaredExports(readFileSync(resolve(root, pair.strict), "utf-8")).map(({ name }) => name));
  const source = readFileSync(resolve(root, dev), "utf-8");
  const operands = strictTwinOperands(root, pair, dev, source);

  return declaredExports(source).flatMap(({ name, form, end, line, local }) => {
    if (!strictNames.has(name)) return [];
    // A listed binding the file declares nowhere passes only as the strict twin's own import, re-exported unchanged.
    const operand = form === "" ? local : /^(?:const|let|var)$/.test(form) ? TYPEOF_ANNOTATION.exec(source.slice(end))?.[1] : undefined;
    if (operand !== undefined && operands.get(operand) === name) return [];
    return [
      createFailure(`dev export \`${name}\` is not annotated \`typeof\` its strict twin in \`${pair.strict}\``, {
        file: dev,
        line,
        detail: [
          `\`bun check\` types every importer of \`${pair.alias}\` against the strict file alone, so a dev export that changed shape goes unnoticed`,
          `declare it \`export const ${name}: typeof <strict ${name}> = …\`, importing the strict export from \`${pair.strict}\``,
        ],
      }),
    ];
  });
}
