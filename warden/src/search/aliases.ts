import type { Tree } from "../types";

/** A bridge table: each term a reader might type, mapped to the terms the corpus files it under. @public */
export type AliasTable = ReadonlyMap<string, readonly string[]>;

/** Paraphrase bridges every repository earns, whatever tree it is subject to. @public */
export const SHARED: AliasTable = new Map([
  ["throw", ["ok"]],
  ["cors", ["origin"]],
  ["form", ["csrf"]],
  ["route", ["middleware"]],
  ["handler", ["controller"]],
  ["test", ["co-location", "fake"]],
  ["release", ["version"]],
  ["validate", ["schema"]],
  ["comment", ["TSDoc"]],
  ["docs", ["governing"]],
  ["build", ["tooling"]],
]);

/** Bridges whose targets are the library's own vocabulary — its exports, its namespaces, and its classification. @public */
export const LIBS: AliasTable = new Map<string, readonly string[]>([]);

/** Bridges an application's corpus earns and a library's does not. @public */
export const APPS: AliasTable = new Map<string, readonly string[]>([]);

/** The bridges a repository of `kind` is served — the shared table plus its own tree's. @public */
export function aliasesFor(kind: Tree): AliasTable {
  const merged = new Map<string, readonly string[]>(SHARED);
  for (const [term, targets] of kind === "libs" ? LIBS : kind === "apps" ? APPS : new Map()) {
    merged.set(term, [...(merged.get(term) ?? []), ...(targets as readonly string[])]);
  }
  return merged;
}

/** Every bridge in the file, whatever tree it belongs to. @public */
export const ALIASES: AliasTable = (() => {
  const merged = new Map<string, readonly string[]>(SHARED);
  for (const table of [LIBS, APPS]) {
    for (const [term, targets] of table) merged.set(term, [...(merged.get(term) ?? []), ...targets]);
  }
  return merged;
})();

/** The extra terms a query earns, deduplicated and never including a term the reader already typed. @public */
export function aliasTerms(terms: readonly string[], aliases: AliasTable = ALIASES): string[] {
  const typed = new Set(terms.map((term) => term.toLowerCase()));
  const extra = new Set<string>();
  for (const term of typed) {
    for (const alias of aliases.get(term) ?? []) {
      if (!typed.has(alias.toLowerCase())) extra.add(alias);
    }
  }
  return [...extra].sort();
}
