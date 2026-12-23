import type { SqlStatementSpan } from "./types";

const WORD_START = /[A-Za-z_\u0080-\uFFFF]/;
const WORD = /[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*/y;

// Each of these is followed by an operand or a name, so a bare `end` or `begin` after one is a column.
const WANTS_OPERAND = new Set(
  "ALL AND AS BETWEEN BY CASE COLLATE DELETE DISTINCT ELSE ESCAPE EXCEPT FROM GROUP HAVING IN INDEXED INSERT INTERSECT INTO IS JOIN LIMIT NOT OF OFFSET ON OR ORDER REPLACE RETURNING SELECT SET TABLE THEN UNION UPDATE USING VALUES WHEN WHERE".split(
    " ",
  ),
);
const OPERATOR_NAMES = new Set(["GLOB", "LIKE", "MATCH", "REGEXP"]);

function pastQuoted(sql: string, index: number, quote: string): number {
  let at = index;
  do {
    const close = sql.indexOf(quote, at + 1);
    if (close === -1) return sql.length;
    at = close + 1;
  } while (sql[at] === quote);
  return at;
}

function pastMarker(sql: string, from: number, marker: string): number {
  const at = sql.indexOf(marker, from);
  return at === -1 ? sql.length : at + marker.length;
}

function opensTrigger(lead: readonly string[]): boolean {
  const [create, second, third] = lead;
  return create === "CREATE" && (second === "TRIGGER" || ((second === "TEMP" || second === "TEMPORARY") && third === "TRIGGER"));
}

interface TriggerScan {
  word(word: string): void;
  mark(char: string): void;
  inside(): boolean;
}

function scanTrigger(): TriggerScan {
  const open: { readonly kind: "BEGIN" | "CASE"; readonly parens: number }[] = [];
  let parens = 0;
  let wantsOperand = false;
  let afterDot = false;
  let afterSemicolon = false;
  const closes = (): boolean => {
    const top = open.at(-1);
    return top?.kind === "BEGIN" ? afterSemicolon : top?.kind === "CASE" && top.parens === parens && !wantsOperand;
  };
  return {
    word(word) {
      const bare = !afterDot;
      const next = bare && (WANTS_OPERAND.has(word) || (OPERATOR_NAMES.has(word) && !wantsOperand));
      if (bare && word === "CASE") open.push({ kind: "CASE", parens });
      else if (bare && word === "BEGIN" && open.length === 0 && !wantsOperand) open.push({ kind: "BEGIN", parens });
      else if (bare && word === "END" && closes()) open.pop();
      wantsOperand = next;
      afterDot = false;
      afterSemicolon = false;
    },
    mark(char) {
      if (char === "(") parens += 1;
      else if (char === ")") parens -= 1;
      else if (char === ";") while (open.at(-1)?.kind === "CASE") open.pop();
      if (char === ";") parens = 0;
      wantsOperand = char !== ")" && char !== "" && !/[0-9]/.test(char);
      afterDot = char === ".";
      afterSemicolon = char === ";";
    },
    inside: () => open.length > 0,
  };
}

/** Every fragment `sql` holds between statement boundaries, respecting quotes, comments and a trigger's `BEGIN … END` body, where `end` and `begin` may also name columns. @internal */
export function sqlStatementSpans(sql: string): SqlStatementSpan[] {
  const spans: SqlStatementSpan[] = [];
  let start = 0;
  let index = 0;
  let useful = false;
  let lead: string[] = [];
  let trigger = scanTrigger();
  const token = (word: string) => {
    useful = true;
    if (lead.length < 3) lead.push(word);
  };
  const quoted = (end: number) => {
    token("");
    trigger.mark("");
    index = end;
  };
  const finish = (end: number, terminated: boolean) => {
    spans.push({ start, end, terminated, useful });
    start = end + 1;
    useful = false;
    lead = [];
    trigger = scanTrigger();
  };
  while (index < sql.length) {
    const char = sql[index] ?? "";
    const next = sql[index + 1];
    if (char === "'" || char === '"' || char === "`") quoted(pastQuoted(sql, index, char));
    else if (char === "[") quoted(pastMarker(sql, index + 1, "]"));
    else if (char === "-" && next === "-") index = pastMarker(sql, index, "\n");
    else if (char === "/" && next === "*") index = pastMarker(sql, index + 2, "*/");
    else if (WORD_START.test(char)) {
      WORD.lastIndex = index;
      const word = (WORD.exec(sql)?.[0] ?? char).toUpperCase();
      token(word);
      trigger.word(word);
      index = WORD.lastIndex;
    } else if (char === ";" && !(opensTrigger(lead) && trigger.inside())) {
      finish(index, true);
      index += 1;
    } else {
      if (char !== ";" && !/\s/.test(char)) token("");
      if (!/\s/.test(char)) trigger.mark(char);
      index += 1;
    }
  }
  finish(sql.length, false);
  return spans;
}

/** Cuts a D1 dump into its statements, each keeping its `;`, dropping empty ones. @internal */
export function splitDumpStatements(sql: string): string[] {
  return sqlStatementSpans(sql)
    .map((span) => sql.slice(span.start, span.terminated ? span.end + 1 : span.end).trim())
    .filter((statement) => statement !== "" && statement !== ";");
}

const CLEAR_SEQUENCE = "DELETE FROM sqlite_sequence;";

/** A dump's statements as an empty local database can run them, creating `sqlite_sequence` before the statement that clears it. @internal */
export function loadableDumpStatements(statements: readonly string[]): string[] {
  // SQLite refuses to create `sqlite_sequence` by name, and keeps the one an `AUTOINCREMENT` table brought once that table is dropped.
  return statements.flatMap((statement) =>
    statement === CLEAR_SEQUENCE
      ? ["CREATE TABLE _forge_sequence (id INTEGER PRIMARY KEY AUTOINCREMENT);", "DROP TABLE _forge_sequence;", statement]
      : [statement],
  );
}

/** The statements `sql` holds, trimmed and without their `;`, a fragment of only whitespace and comments dropped. @internal */
export function cutSqlStatements(sql: string): string[] {
  return sqlStatementSpans(sql)
    .filter((span) => span.useful)
    .map((span) => sql.slice(span.start, span.end).trim());
}
