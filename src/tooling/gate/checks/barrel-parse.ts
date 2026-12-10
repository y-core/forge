import { maskSourceComments } from "./source-scan";
import type { ExportsMap } from "./types";

const EXPORT_STAR_RE = /(?<![\w$])export\s*(?:type\s*)?\*(?:\s*as\s+[A-Za-z_$][\w$]*)?\s*from\s*["']/;

const DECLARED_TYPE_EXPORT_RE = /\bexport\s+(?:declare\s+)?(?:interface\s+[A-Za-z_$]|type\s+[A-Za-z_$][\w$]*\s*[<=])/;

const DECLARATION_LOOKAHEAD = 9;

const VALUE_DECLARATION = String.raw`(?:(?:async\s+)?function\b\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const(?!\s+enum\b)|let|var|enum)\s+)`;

const ANY_DECLARATION = String.raw`(?:declare\s+)?(?:(?:async\s+)?function\b\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const\s+)?enum\s+|(?:const|let|var|interface|type)\s+)`;

const DECLARED_NAME = String.raw`([A-Za-z_$][\w$]*)`;

/** Runtime value exports of a barrel, plus whether it uses a banned star and whether it exports any type. */
export function parseBarrelExports(source: string): { values: string[]; hasExportStar: boolean; hasTypeExports: boolean } {
  const stripped = maskSourceComments(source);

  const hasExportStar = EXPORT_STAR_RE.test(stripped);
  const values: string[] = [];
  let hasTypeExports = DECLARED_TYPE_EXPORT_RE.test(stripped);

  const blockRe = /export\s+(type\s+)?\{([^}]+)\}/gs;
  for (const match of stripped.matchAll(blockRe)) {
    if (match[1]) {
      hasTypeExports = true;
      continue;
    }
    const body = match[2];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("type ")) continue;
      const asIdx = trimmed.indexOf(" as ");
      const name = asIdx >= 0 ? trimmed.slice(asIdx + 4).trim() : trimmed;
      if (name) values.push(name);
    }
  }

  const defRe = new RegExp(String.raw`export\s+${VALUE_DECLARATION}${DECLARED_NAME}`, "g");
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    values.push(name);
  }

  return { values, hasExportStar, hasTypeExports };
}

const CALLABLE_CONST = String.raw`const\s+([A-Za-z_$]\w*)\s*(?::[^=;]*(?:=>[^=;]*)*)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]*>\s*)?\([^)]*\)\s*(?::[^=]*)?=>|[A-Za-z_$]\w*\s*=>)`;

function blockExportedCallables(stripped: string): Set<string> {
  const local = new Set<string>();
  const localDeclRe = /(?:^|[\s;{}])(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class)\b\s*\*?\s*([A-Za-z_$]\w*)/g;
  for (const match of stripped.matchAll(localDeclRe)) if (match[1] !== undefined) local.add(match[1]);

  const localConstRe = new RegExp(String.raw`(?:^|[\s;{}])(?:export\s+)?${CALLABLE_CONST}`, "g");
  for (const match of stripped.matchAll(localConstRe)) if (match[1] !== undefined) local.add(match[1]);

  const names = new Set<string>();
  for (const block of stripped.matchAll(/export\s+(type\s+)?\{([^}]*)\}/gs)) {
    if (block[1]) continue;
    for (const part of (block[2] ?? "").split(",")) {
      const trimmed = part.trim();
      if (trimmed === "" || trimmed.startsWith("type ")) continue;
      const asIdx = trimmed.indexOf(" as ");
      const source = asIdx >= 0 ? trimmed.slice(0, asIdx).trim() : trimmed;
      if (local.has(source)) names.add(asIdx >= 0 ? trimmed.slice(asIdx + 4).trim() : source);
    }
  }
  return names;
}

/** Every exported binding that is callable or instantiable — a function, a class, or a const bound to either. @public */
export function parseCallableExports(source: string): Set<string> {
  const stripped = maskSourceComments(source);
  const names = new Set<string>();

  const declRe = /export\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(function|class)\b\s*\*?\s*([A-Za-z_$]\w*)?/g;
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
  const stripped = maskSourceComments(source);
  const names = new Set<string>();

  const blockRe = /export\s+(?:type\s+)?\{([^}]+)\}/gs;
  for (const match of stripped.matchAll(blockRe)) {
    const body = match[1];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      let trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("type ")) trimmed = trimmed.slice(5).trim();
      const asIdx = trimmed.indexOf(" as ");
      if (asIdx >= 0) {
        names.add(trimmed.slice(0, asIdx).trim());
        names.add(trimmed.slice(asIdx + 4).trim());
      } else {
        names.add(trimmed);
      }
    }
  }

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
  const stripped = maskSourceComments(source);
  const names = new Set<string>();

  const blockRe = /export\s+(?:type\s+)?\{([^}]+)\}/gs;
  for (const match of stripped.matchAll(blockRe)) {
    const body = match[1];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      let trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("type ")) trimmed = trimmed.slice(5).trim();
      const asIdx = trimmed.indexOf(" as ");
      names.add(asIdx >= 0 ? trimmed.slice(asIdx + 4).trim() : trimmed);
    }
  }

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
  const stripped = maskSourceComments(source);
  const names = new Set<string>();

  const blockRe = /export\s+type\s*\{([^}]+)\}/gs;
  for (const match of stripped.matchAll(blockRe)) {
    const body = match[1];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const asIdx = trimmed.indexOf(" as ");
      names.add(asIdx >= 0 ? trimmed.slice(asIdx + 4).trim() : trimmed);
    }
  }

  const mixedRe = /export\s*\{([^}]+)\}/gs;
  for (const match of stripped.matchAll(mixedRe)) {
    const body = match[1];
    if (body === undefined) continue;
    for (const part of body.split(",")) {
      const trimmed = part.trim();
      if (!trimmed.startsWith("type ")) continue;
      const rest = trimmed.slice(5).trim();
      const asIdx = rest.indexOf(" as ");
      names.add(asIdx >= 0 ? rest.slice(asIdx + 4).trim() : rest);
    }
  }

  const defRe = /export\s+(?:interface|type)\s+([A-Za-z_$]\w*)/g;
  for (const match of stripped.matchAll(defRe)) {
    const name = match[1];
    if (name === undefined) continue;
    names.add(name);
  }

  return names;
}

/** Extracts the exported identifier(s) declared on a single line, or `null` if none. */
export function exportNamesFromLine(line: string): string[] | null {
  const decl = line.match(new RegExp(String.raw`export\s+${ANY_DECLARATION}${DECLARED_NAME}`));
  const declName = decl?.[1];
  if (declName !== undefined) return [declName];

  const block = line.match(/export\s+(?:type\s+)?\{([^}]+)\}/);
  const blockBody = block?.[1];
  if (blockBody !== undefined) {
    const names = blockBody
      .split(",")
      .map((part) => {
        let trimmed = part.trim();
        if (trimmed.startsWith("type ")) trimmed = trimmed.slice(5).trim();
        const asIdx = trimmed.indexOf(" as ");
        return asIdx >= 0 ? trimmed.slice(asIdx + 4).trim() : trimmed;
      })
      .filter(Boolean);
    return names.length > 0 ? names : null;
  }
  return null;
}

function tsdocBlockEnd(lines: string[], index: number): number {
  let start = -1;
  for (let i = index; i >= 0; i--) {
    const line = lines[i];
    if (line === undefined) continue;
    if (line.includes("/**")) {
      start = i;
      break;
    }
    if (i < index && line.includes("*/")) break;
  }
  if (start < 0) return index;

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    const from = i === start ? line.indexOf("/**") + 3 : 0;
    if (line.indexOf("*/", from) >= 0) return i;
  }
  return index;
}

/** Finds every `@public`-tagged exported symbol in a source file. */
export function findPublicSymbols(source: string): string[] {
  const lines = source.split("\n");
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined) continue;
    if (!line.includes("@public")) continue;
    const blockEnd = tsdocBlockEnd(lines, i);
    for (let j = blockEnd; j < Math.min(lines.length, blockEnd + DECLARATION_LOOKAHEAD); j++) {
      const candidate = lines[j];
      if (candidate === undefined) continue;
      const names = exportNamesFromLine(candidate);
      if (names) {
        found.push(...names);
        break;
      }
    }
  }
  return found;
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
