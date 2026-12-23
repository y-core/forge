import { D1_LIMITS } from "../../storage/db/limits";
import { sqlStatementSpans } from "../../tooling/db/backup/split";
import { scanSql } from "../../tooling/db/schema/normalize";
import type { SqlToken } from "../../tooling/db/schema/types";
import { D1_NO_STATEMENT } from "../bind-values";

const COMPOUND_TERMS_MAX = 5;
const PATTERN_BYTES_MAX = 50;
const NOT_AUTHORIZED = "D1_ERROR: not authorized: SQLITE_AUTH";
const EMPTY_STATEMENT = "D1_ERROR: SQL code did not contain a statement.";

const TRANSACTION_VERBS = new Set(["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"]);
const SCHEMA_VERBS = new Set(["CREATE", "ALTER"]);
const COMPOUND_OPERATORS = new Set(["UNION", "INTERSECT", "EXCEPT"]);
const PRAGMAS = new Set(
  "case_sensitive_like data_version defer_foreign_keys foreign_key_check foreign_key_list foreign_keys ignore_check_constraints index_info index_list index_xinfo legacy_alter_table optimize page_size quick_check recursive_triggers reverse_unordered_selects table_info table_list table_xinfo".split(
    " ",
  ),
);

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

interface Placeholder {
  readonly start: number;
  readonly end: number;
  readonly valueIndex: number;
}

/** Cuts the text one `prepare` takes into its statements, refusing what D1 refuses before it runs any. @internal */
export function readD1Statements(query: string): string[] {
  if (byteLength(query) > D1_LIMITS.statementBytes) throw new Error("D1_ERROR: statement too long: SQLITE_TOOBIG");
  const spans = sqlStatementSpans(query).map((span) => ({ ...span, text: query.slice(span.start, span.end).trim() }));
  if (!spans.some((span) => span.useful || span.terminated)) throw new Error(D1_NO_STATEMENT);
  if (spans.some((span) => !span.useful && (span.terminated || span.text !== ""))) throw new Error(EMPTY_STATEMENT);
  return spans.filter((span) => span.useful).map((span) => span.text);
}

const wordOf = (token: SqlToken | undefined): string => (token?.kind === "word" ? token.text.toUpperCase() : "");

function assertVerb(tokens: readonly SqlToken[]): void {
  const verb = wordOf(tokens[0]);
  if (TRANSACTION_VERBS.has(verb)) {
    throw new Error("D1_ERROR: To execute a transaction, use batch() instead of the SQL BEGIN TRANSACTION or SAVEPOINT statements.");
  }
  if (verb === "ATTACH" || verb === "DETACH") throw new Error(NOT_AUTHORIZED);
  if (verb === "PRAGMA" && !PRAGMAS.has(wordOf(tokens[1]).split(".").at(-1)?.toLowerCase() ?? "")) throw new Error(NOT_AUTHORIZED);
}

function assertCompoundTerms(tokens: readonly SqlToken[]): void {
  let terms = [1];
  for (const token of tokens) {
    if (token.text === "(") terms.push(1);
    else if (token.text === ")") terms.pop();
    else if (token.text === ";") terms = [1];
    else if (COMPOUND_OPERATORS.has(wordOf(token))) terms.push((terms.pop() ?? 1) + 1);
    if ((terms.at(-1) ?? 1) > COMPOUND_TERMS_MAX) throw new Error("D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR");
  }
}

function readPlaceholders(tokens: readonly SqlToken[]): Placeholder[] {
  const found: Placeholder[] = [];
  const named = new Map<string, number>();
  let highest = -1;
  for (const [at, token] of tokens.entries()) {
    const next = tokens[at + 1];
    const suffix = next?.kind === "word" && next.start === token.end ? next.text : "";
    const numbered = token.text === "?" ? /^\d*/.exec(suffix)?.[0] : undefined;
    const name = token.kind === "word" && token.text.startsWith("$") ? token.text : /^[:@]$/.test(token.text) ? token.text + suffix : undefined;
    if (numbered === undefined && name === undefined) continue;
    const index = numbered ? Number(numbered) - 1 : (named.get(name ?? "") ?? highest + 1);
    if (name !== undefined) named.set(name, index);
    highest = Math.max(highest, index);
    found.push({ start: token.start, end: token.start + (name ?? `?${numbered}`).length, valueIndex: index });
  }
  return found;
}

function assertPatterns(tokens: readonly SqlToken[], placeholders: readonly Placeholder[], params: readonly unknown[]): void {
  const bound = new Map(placeholders.map((placeholder) => [placeholder.start, params[placeholder.valueIndex]]));
  const bytesOf = (token: SqlToken): number => {
    if (token.kind === "string") return byteLength(token.text.slice(1, -1).replaceAll("''", "'"));
    const value = bound.get(token.start);
    return typeof value === "string" || typeof value === "number" ? byteLength(String(value)) : 0;
  };
  for (const [at, token] of tokens.entries()) {
    if (wordOf(token) !== "LIKE" && wordOf(token) !== "GLOB") continue;
    let next = at + 1;
    while (tokens[next]?.text === "(") next += 1;
    let bytes = 0;
    for (let operand = tokens[next]; operand !== undefined; operand = tokens[next]) {
      bytes += bytesOf(operand);
      const end = placeholders.find(({ start }) => start === operand?.start)?.end ?? operand.end;
      while ((tokens[next]?.start ?? end) < end) next += 1;
      if (tokens[next]?.text !== "||") break;
      next += 1;
    }
    if (bytes > PATTERN_BYTES_MAX) throw new Error("D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR");
  }
}

/** Refuses a statement D1 refuses and SQLite runs, and answers its text with each bound number read as the REAL D1 binds, and whether it changes the schema. @internal */
export function prepareD1Text(statement: string, params: readonly unknown[]): { text: string; definesSchema: boolean } {
  const tokens = scanSql(statement).filter((token) => token.kind !== "comment" && token.kind !== "space");
  assertVerb(tokens);
  assertCompoundTerms(tokens);
  const placeholders = readPlaceholders(tokens);
  assertPatterns(tokens, placeholders, params);
  let text = "";
  let from = 0;
  for (const { start, end, valueIndex } of placeholders) {
    if (typeof params[valueIndex] !== "number") continue;
    // `bun:sqlite` binds a whole number as INTEGER. The unary plus drops the affinity a CAST carries and a placeholder does not.
    text += `${statement.slice(from, start)}(+CAST(${statement.slice(start, end)} AS REAL))`;
    from = end;
  }
  return { text: text + statement.slice(from), definesSchema: SCHEMA_VERBS.has(wordOf(tokens[0])) };
}
