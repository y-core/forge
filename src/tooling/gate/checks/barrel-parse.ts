import { blankSourceLiterals, findComments } from "./source-scan";
import type { ExportsMap } from "./types";

const EXPORT_STAR_RE = /(?<![\w$])export\s*(?:type\s*)?\*(?:\s*as\s+[A-Za-z_$][\w$]*)?\s*from\s*["']/;

const DECLARED_TYPE_EXPORT_RE = /\bexport\s+(?:declare\s+)?(?:interface\s+[A-Za-z_$]|type\s+[A-Za-z_$][\w$]*\s*[<=])/;

const VALUE_DECLARATION = String.raw`(?:(?:async\s+)?function\b\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const(?!\s+enum\b)|let|var|enum)\s+)`;

const ANY_DECLARATION = String.raw`(?:declare\s+)?(?:(?:async\s+)?function\b\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const\s+)?enum\s+|(?:const|let|var|interface|type)\s+)`;

const DECLARED_NAME = String.raw`([A-Za-z_$][\w$]*)`;

const EXPORT_LIST = /(?<![\w$.])export\s*(type\b\s*)?\{([^}]*)\}/g;

const EXPORT_MEMBER = /^(type\s+(?!as\s))?([\p{ID_Start}$_][\p{ID_Continue}$]*)(?:\s+as\s+([\p{ID_Start}$_][\p{ID_Continue}$]*))?$/u;

interface ExportMember {
  local: string;
  name: string;
  typeOnly: boolean;
}

function listedExports(code: string): ExportMember[] {
  return [...code.matchAll(EXPORT_LIST)].flatMap(([, listType, body = ""]) =>
    body.split(",").flatMap((part) => {
      const [, memberType, local, name = local] = EXPORT_MEMBER.exec(part.trim()) ?? [];
      if (local === undefined || name === undefined) return [];
      return [{ local, name, typeOnly: listType !== undefined || memberType !== undefined }];
    }),
  );
}

/** Runtime value exports of a barrel, plus whether it uses a banned star and whether it exports any type. */
export function parseBarrelExports(source: string): { values: string[]; hasExportStar: boolean; hasTypeExports: boolean } {
  const stripped = blankSourceLiterals(source);

  const hasExportStar = EXPORT_STAR_RE.test(stripped);
  const values = listedExports(stripped).flatMap(({ name, typeOnly }) => (typeOnly ? [] : [name]));
  const hasTypeExports =
    DECLARED_TYPE_EXPORT_RE.test(stripped) || [...stripped.matchAll(EXPORT_LIST)].some(([, listType]) => listType !== undefined);

  const defRe = new RegExp(String.raw`export\s+${VALUE_DECLARATION}${DECLARED_NAME}`, "g");
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    values.push(name);
  }

  return { values, hasExportStar, hasTypeExports };
}

const PARAMETERS = String.raw`\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)`;

const CALLABLE_CONST = String.raw`const\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*(?:=>[^=;]*)*)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]*>\s*)?${PARAMETERS}\s*(?::[^=]*)?=>|[A-Za-z_$][\w$]*\s*=>)`;

function blockExportedCallables(stripped: string): Set<string> {
  const local = new Set<string>();
  const localDeclRe = /(?:^|[\s;{}])(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class)\b\s*\*?\s*([A-Za-z_$][\w$]*)/g;
  for (const match of stripped.matchAll(localDeclRe)) if (match[1] !== undefined) local.add(match[1]);

  const localConstRe = new RegExp(String.raw`(?:^|[\s;{}])(?:export\s+)?${CALLABLE_CONST}`, "g");
  for (const match of stripped.matchAll(localConstRe)) if (match[1] !== undefined) local.add(match[1]);

  return new Set(listedExports(stripped).flatMap(({ local: declared, name, typeOnly }) => (!typeOnly && local.has(declared) ? [name] : [])));
}

/** Every exported binding that is callable or instantiable — a function, a class, or a const bound to either. @public */
export function parseCallableExports(source: string): Set<string> {
  const stripped = blankSourceLiterals(source);
  const names = new Set<string>();

  const declRe = /export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(function|class)\b\s*\*?\s*([A-Za-z_$][\w$]*)?/g;
  for (const match of stripped.matchAll(declRe)) names.add(match[2] ?? `default ${match[1]}`);

  const constRe = new RegExp(String.raw`export\s+${CALLABLE_CONST}`, "g");
  for (const match of stripped.matchAll(constRe)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }

  for (const name of blockExportedCallables(stripped)) names.add(name);
  return names;
}

/** Collects every identifier a barrel makes available, including re-exported types and alias names. */
export function parseBarrelExportNames(source: string): Set<string> {
  const stripped = blankSourceLiterals(source);
  const names = new Set<string>(listedExports(stripped).flatMap(({ local, name }) => [local, name]));

  const defRe = new RegExp(String.raw`export\s+${ANY_DECLARATION}${DECLARED_NAME}`, "g");
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    names.add(name);
  }

  return names;
}

/** Collects only the identifiers a consumer can import — the exported side of each re-export, alias resolved. */
export function parseConsumerExportNames(source: string): Set<string> {
  const stripped = blankSourceLiterals(source);
  const names = new Set<string>(listedExports(stripped).map(({ name }) => name));

  const defRe = new RegExp(String.raw`export\s+${ANY_DECLARATION}${DECLARED_NAME}`, "g");
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    names.add(name);
  }

  return names;
}

/** Collects only the identifiers a barrel exports as types. */
export function parseTypeExportNames(source: string): Set<string> {
  const stripped = blankSourceLiterals(source);
  const names = new Set<string>(listedExports(stripped).flatMap(({ name, typeOnly }) => (typeOnly ? [name] : [])));

  const defRe = /export\s+(?:interface|type)\s+([A-Za-z_$]\w*)/g;
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    names.add(name);
  }

  return names;
}

const LIST_STATEMENT = /^export\s*(?:type\b\s*)?\{[^}]*\}/;
const DEFAULT_STATEMENT = /^export\s+default\s+(?:(?:async\s+)?function\b\s*\*?|(?:abstract\s+)?class\b)\s*([A-Za-z_$][\w$]*)?/;
const DECLARED_STATEMENT = new RegExp(String.raw`^(export\s+)?${ANY_DECLARATION}${DECLARED_NAME}`);

function statementExports(statement: string, code: string): string[] {
  const list = LIST_STATEMENT.exec(statement)?.[0];
  if (list !== undefined) return listedExports(list).map(({ name }) => name);
  const byDefault = DEFAULT_STATEMENT.exec(statement);
  if (byDefault !== null) return [byDefault[1] ?? "default"];
  const [, exported, name] = DECLARED_STATEMENT.exec(statement) ?? [];
  if (name === undefined) return [];
  return exported === undefined ? listedExports(code).flatMap((member) => (member.local === name ? [member.name] : [])) : [name];
}

/** Every export a `@public` TSDoc block sits on: the names the statement directly after it exports, or a later `export { … }` exports its declaration as. */
export function findPublicSymbols(source: string): string[] {
  const code = blankSourceLiterals(source);
  const tagged = findComments(source).filter(({ kind, text }) => kind === "block" && text.startsWith("/**") && text.includes("@public"));
  return [...new Set(tagged.flatMap(({ end }) => statementExports(code.slice(end).trimStart(), code)))];
}

/** The source module an `exports` entry resolves to — the first `.ts`/`.tsx` of the string, `import` or `types` target — or `undefined` when it names none. */
export function findBarrelTarget(entry: ExportsMap[string]): string | undefined {
  return (typeof entry === "string" ? [entry] : [entry.import, entry.types]).find((path) => path !== undefined && /\.tsx?$/.test(path));
}

/** Every name a consumer can import, mapped to the `exports` keys that export it; `read` answers a target's source, `undefined` where none is there, and wildcard and `.d.ts` entries are skipped. @public */
export function collectExportOwners(exports: ExportsMap, read: (target: string) => string | undefined): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  for (const [key, entry] of Object.entries(exports)) {
    const target = findBarrelTarget(entry);
    if (target === undefined || key.includes("*") || target.endsWith(".d.ts")) continue;
    const source = read(target);
    if (source === undefined) continue;
    for (const name of parseConsumerExportNames(source)) owners.set(name, [...(owners.get(name) ?? []), key]);
  }
  return owners;
}
