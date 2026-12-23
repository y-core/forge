import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { DEV_CONDITION } from "../../cf/dev/conditions";
import { createFailure } from "../finding";
import type { Finding } from "../types";
import { parseSpecifierPath } from "./namespace-graph-parse";
import { conditionTarget, deployTarget } from "./package-imports";
import { findClosingBracket, maskSourceComments, findLineAtIndex, resolveModuleFile } from "./source-scan";
import type { PackageImports, RelaxPair } from "./types";

/** The alias's file pair, or `null` when the manifest maps no deployable target for it. @internal */
export function relaxPair(imports: PackageImports, alias: string): RelaxPair | null {
  const strict = deployTarget(imports, alias);
  if (strict === null) return null;
  return { alias, strict, dev: conditionTarget(imports, alias, DEV_CONDITION) };
}

/** A production module reaches the strict file through the alias, so a development build swaps it for the dev one. @internal */
export function judgeStrictImport(root: string, pair: RelaxPair, file: string, specifier: string, line: number): Finding | null {
  if (file === pair.strict) return null;
  const module = parseSpecifierPath(file, specifier);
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

const EXPORT_LIST = /^export\s*\{([^}]*)\}(?!\s*from\b)/gm;

interface DeclaredExport {
  readonly name: string;
  readonly form: string;
  readonly end: number;
  readonly line: number;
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

const REEXPORT_LIST = /^export\s*(?:\{([^}]*)\}|\*)\s*from\s*["']([^"']+)["']/gm;
const DESTRUCTURED_EXPORT = /^export\s+(?:const|let|var)\s*([{[])/gm;

function memberNames(clause: string, separator: RegExp): string[] {
  return clause.split(",").flatMap((member) => {
    if (/^\s*type\s/.test(member)) return [];
    const name = /^[A-Za-z_$][\w$]*/.exec(
      member
        .replace(/^\s*\.{3}/, "")
        .trim()
        .split(separator)
        .at(-1)
        ?.trim() ?? "",
    )?.[0];
    return name === undefined ? [] : [name];
  });
}

function unreadExports(source: string): { name: string; line: number }[] {
  const masked = maskSourceComments(source);
  const found = (names: readonly string[], index: number) => names.map((name) => ({ name, line: findLineAtIndex(source, index) }));
  return [
    ...[...masked.matchAll(REEXPORT_LIST)].flatMap((match) => found(memberNames(match[1] ?? "", /\s+as\s+/), match.index)),
    ...[...masked.matchAll(DESTRUCTURED_EXPORT)].flatMap((match) => {
      const open = match.index + match[0].length - 1;
      const close = masked[open] === "[" ? masked.indexOf("]", open) : findClosingBracket(masked, open);
      return close === -1 ? [] : found(memberNames(masked.slice(open + 1, close), /:/), match.index);
    }),
  ];
}

const NAMED_CLAUSE = /^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm;
const NAMESPACE_CLAUSE = /^import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/gm;

function isStrictModule(root: string, pair: RelaxPair, dev: string, specifier: string): boolean {
  const module = parseSpecifierPath(dev, specifier);
  return module !== null && (resolveModuleFile(root, module) ?? module) === pair.strict;
}

function strictReexports(root: string, pair: RelaxPair, dev: string, source: string, strictNames: ReadonlySet<string>): Set<string> {
  return new Set(
    [...maskSourceComments(source).matchAll(REEXPORT_LIST)].flatMap(([, clause, specifier = ""]) => {
      if (!isStrictModule(root, pair, dev, specifier)) return [];
      if (clause === undefined) return [...strictNames];
      return clause.split(",").flatMap((member) => {
        const [local = "", name = local] = member.trim().split(/\s+as\s+/);
        return local === name ? [name] : [];
      });
    }),
  );
}

function strictTwinOperands(root: string, pair: RelaxPair, dev: string, source: string): Map<string, string> {
  const fromStrict = (specifier: string): boolean => isStrictModule(root, pair, dev, specifier);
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

function unjudgedExports(pair: RelaxPair, dev: string, source: string, strictNames: ReadonlySet<string>, judged: ReadonlySet<string>): Finding[] {
  const unread = new Map(unreadExports(source).map(({ name, line }) => [name, line]));
  return [...strictNames]
    .filter((name) => !judged.has(name))
    .map((name) => {
      const line = unread.get(name);
      const message =
        line === undefined
          ? `strict export \`${name}\` of \`${pair.strict}\` has no dev twin`
          : `dev export \`${name}\` is re-exported or destructured, so its shape is judged against no strict twin`;
      return createFailure(message, {
        file: dev,
        ...(line === undefined ? {} : { line }),
        detail: [`declare it \`export const ${name}: typeof <strict ${name}> = …\`, importing the strict export from \`${pair.strict}\``],
      });
    });
}

/** Each export of the strict file has a dev twin typed `typeof` it, or re-exported from it. @internal */
export function judgeDevExportShapes(root: string, pair: RelaxPair): Finding[] {
  const dev = pair.dev;
  if (dev === null || !existsSync(resolve(root, dev)) || !existsSync(resolve(root, pair.strict))) return [];
  const strictSource = readFileSync(resolve(root, pair.strict), "utf-8");
  const strictNames = new Set([...declaredExports(strictSource), ...unreadExports(strictSource)].map(({ name }) => name));
  const source = readFileSync(resolve(root, dev), "utf-8");
  const operands = strictTwinOperands(root, pair, dev, source);

  const declared = declaredExports(source);
  const judged = new Set([...declared.map(({ name }) => name), ...strictReexports(root, pair, dev, source, strictNames)]);

  const drifted = declared.flatMap(({ name, form, end, line, local }) => {
    if (!strictNames.has(name)) return [];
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
  return [...drifted, ...unjudgedExports(pair, dev, source, strictNames, judged)];
}
