import type { SqlFragment } from "./types";

/** Placeholder used in generated SQL text. @public */
export const SQL_PLACEHOLDER = "?";

/** The type-level brand on every fragment {@link sql} mints, held as a non-enumerable key so no spread or clone copies it. @internal */
export const sqlFragmentBrand: unique symbol = Symbol("forge.storage.db.SqlFragment");

// warden-allow code-rules-module-state — a brand keyed weakly by the fragment itself, which holds nothing of a request
const minted = new WeakSet<object>();

function mintFragment(text: string, params: readonly unknown[]): SqlFragment {
  const fragment = Object.defineProperty({ text, params: Object.freeze([...params]) }, sqlFragmentBrand, { value: true }) as SqlFragment;
  minted.add(Object.freeze(fragment));
  return fragment;
}

/** Tagged template that builds a SqlFragment, binding every interpolated value as a `?` param and flattening nested fragments. @public */
export function sql(strings: TemplateStringsArray, ...values: unknown[]): SqlFragment {
  let text = strings[0] ?? "";
  const params: unknown[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const next = strings[i + 1] ?? "";
    if (isSqlFragment(value)) {
      text += value.text + next;
      params.push(...value.params);
    } else {
      text += SQL_PLACEHOLDER + next;
      params.push(value);
    }
  }
  return mintFragment(text, params);
}

/** The guard's text — `abs()` of the minimum int64 is the one SQLite scalar that raises at runtime outside a trigger. @internal */
export const ROWS_WRITTEN_GUARD = "SELECT CASE WHEN changes() = 0 THEN abs(-9223372036854775808) END";

/** A fragment that aborts the batch when the statement before it wrote no row; one per protected write. @public */
export function requireRowsWritten(): SqlFragment {
  return mintFragment(ROWS_WRITTEN_GUARD, []);
}

const TRAILING_TERMINATOR = /[\s;]/;

/** The text with every trailing whitespace and semicolon removed, in one linear pass from the end. @internal */
export function stripTrailingTerminators(text: string): string {
  let end = text.length;
  while (end > 0 && TRAILING_TERMINATOR.test(text.charAt(end - 1))) end -= 1;
  return text.slice(0, end);
}

/** Type guard for SqlFragment by provenance: only the frozen object `sql` minted passes, never a copy, a spread or a lookalike. @public */
export function isSqlFragment(x: unknown): x is SqlFragment {
  return typeof x === "object" && x !== null && minted.has(x);
}
