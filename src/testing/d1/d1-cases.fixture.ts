interface D1Case {
  readonly name: string;
  readonly sql: string;
  readonly params?: readonly unknown[];
  readonly read?: string;
  readonly answer?: readonly Record<string, unknown>[];
  readonly refusal?: string;
}

/** The table every case starts from, empty. */
export const D1_CASE_TABLE = "CREATE TABLE t (id INTEGER PRIMARY KEY, a);";

const repeat = (count: number, text: string, separator = ","): string => Array.from({ length: count }, () => text).join(separator);
const columns = (count: number): string => Array.from({ length: count }, (_, at) => `c${at}`).join(",");

const WRONG_COUNT = "Wrong number of parameter bindings for SQL query.";
const ONLY_LAST = "only the last statement can have parameters";
const NO_STATEMENT = "No SQL statements detected.";
const EMPTY_STATEMENT = "SQL code did not contain a statement.";
const TRANSACTION = "To execute a transaction";
const DENIED = "not authorized";
const COMPOUND = "too many terms in compound SELECT";
const PATTERN = "LIKE or GLOB pattern too complex";

const D1_CASES: readonly D1Case[] = [
  {
    name: "every statement of one text",
    sql: "INSERT INTO t (a) VALUES ('m1'); INSERT INTO t (a) VALUES ('m2')",
    read: "SELECT a FROM t",
    answer: [{ a: "m1" }, { a: "m2" }],
  },
  { name: "the last statement's rows", sql: "SELECT 1 AS a; SELECT 2 AS a;\n", answer: [{ a: 2 }] },
  {
    name: "a value bound to the last statement",
    sql: "INSERT INTO t (a) VALUES ('z'); SELECT a, ? AS b FROM t",
    params: ["b"],
    answer: [{ a: "z", b: "b" }],
  },
  { name: "a value bound to an earlier statement", sql: "INSERT INTO t (a) VALUES (?); SELECT ?", params: ["b"], refusal: ONLY_LAST },
  { name: "a text whose last statement fails", sql: "INSERT INTO t (a) VALUES ('x'); INSERT INTO nope VALUES (1)", refusal: "no such table: nope" },
  { name: "an empty text", sql: "", refusal: NO_STATEMENT },
  { name: "a text of one comment", sql: "-- note", refusal: NO_STATEMENT },
  { name: "a text of one semicolon", sql: ";", refusal: EMPTY_STATEMENT },
  { name: "two semicolons", sql: "SELECT 1 AS a;;", refusal: EMPTY_STATEMENT },
  { name: "a comment after the last semicolon", sql: "SELECT 1 AS a; -- note", refusal: EMPTY_STATEMENT },
  { name: "an unbound placeholder", sql: "SELECT ? AS a", refusal: WRONG_COUNT },
  { name: "one value too few", sql: "SELECT ? AS a, ? AS b", params: [1], refusal: WRONG_COUNT },
  { name: "one value too many", sql: "SELECT ? AS a", params: [1, 2], refusal: WRONG_COUNT },
  { name: "a value for a text without a placeholder", sql: "SELECT 1 AS a", params: [1], refusal: WRONG_COUNT },
  { name: "numbered placeholders", sql: "SELECT ?2 AS a, ?1 AS b, ?1/2 AS c", params: [1, 2], answer: [{ a: 2, b: 1, c: 0.5 }] },
  { name: "a gap in the numbers", sql: "SELECT ?3 AS a", params: [1], refusal: WRONG_COUNT },
  { name: "named placeholders", sql: "SELECT :x AS a, @y AS b, $z AS c, :x AS d", params: [1, "y", 3], answer: [{ a: 1, b: "y", c: 3, d: 1 }] },
  { name: "a question mark in a literal and a comment", sql: "SELECT '?' AS a, ? AS b -- ?", params: [1], answer: [{ a: "?", b: 1 }] },
  { name: "the column name of a bare placeholder", sql: "SELECT ?, ?1", params: [1], answer: [{ "?": 1, "?1": 1 }] },
  { name: "a column name twice", sql: "SELECT 1 AS a, 2 AS a", answer: [{ a: 2 }] },
  { name: "a whole number", sql: "SELECT ?/2 AS a, typeof(?) AS t, ? || '' AS s", params: [5, 5, 5], answer: [{ a: 2.5, t: "real", s: "5.0" }] },
  { name: "a whole number against a TEXT expression", sql: "SELECT CAST('5' AS TEXT) = ? AS a", params: [5], answer: [{ a: 0 }] },
  {
    name: "a whole number as a key",
    sql: "INSERT INTO t (id, a) VALUES (?, ?)",
    params: [7, 7],
    read: "SELECT id, typeof(id) AS i, typeof(a) AS a FROM t",
    answer: [{ id: 7, i: "integer", a: "real" }],
  },
  { name: "a bound LIMIT", sql: "SELECT value FROM json_each('[1,2,3]') LIMIT ? OFFSET ?", params: [1, 1], answer: [{ value: 2 }] },
  { name: "a boolean", sql: "SELECT ? AS a, typeof(?) AS t", params: [true, false], answer: [{ a: 1, t: "real" }] },
  {
    name: "NaN and an infinity",
    sql: "SELECT ? AS a, ? AS b, 9e999 AS c",
    params: [Number.NaN, Number.POSITIVE_INFINITY],
    answer: [{ a: null, b: null, c: null }],
  },
  {
    name: "byte arrays",
    sql: "SELECT ? AS a, typeof(?) AS t",
    params: [
      [1, 2],
      [3, 4],
    ],
    answer: [{ a: [1, 2], t: "blob" }],
  },
  { name: "an empty array", sql: "SELECT ? AS a, typeof(?) AS t", params: [[], []], answer: [{ a: [], t: "blob" }] },
  { name: "an ArrayBuffer", sql: "SELECT ? AS a", params: [new Uint8Array([1, 2]).buffer], answer: [{ a: [1, 2] }] },
  { name: "the low byte of each element of a wider view", sql: "SELECT ? AS a", params: [new Uint16Array([1, 300])], answer: [{ a: [1, 44] }] },
  { name: "a DataView, which has no elements", sql: "SELECT ? AS a", params: [new DataView(new ArrayBuffer(2))], answer: [{ a: [] }] },
  {
    name: "100 bound values",
    sql: `SELECT 1 AS a WHERE 1 IN (${repeat(100, "?")})`,
    params: Array.from({ length: 100 }, () => 1),
    answer: [{ a: 1 }],
  },
  {
    name: "101 bound values",
    sql: `SELECT 1 AS a WHERE 1 IN (${repeat(101, "?")})`,
    params: Array.from({ length: 101 }, () => 1),
    refusal: "too many SQL variables",
  },
  { name: "a statement of 100,000 bytes", sql: `SELECT length('${"x".repeat(99_978)}') AS a`, answer: [{ a: 99_978 }] },
  { name: "a statement of 100,001 bytes", sql: `SELECT length('${"x".repeat(99_979)}') AS a`, refusal: "statement too long" },
  { name: "a statement over the limit in two-byte characters", sql: `SELECT '${"é".repeat(50_000)}' AS a`, refusal: "statement too long" },
  { name: "a table of 101 columns", sql: `CREATE TABLE wide (${columns(101)})`, refusal: "too many columns on" },
  { name: "a 101st column added", sql: `CREATE TABLE wide (${columns(100)}); ALTER TABLE wide ADD COLUMN x`, refusal: "too many columns on" },
  { name: "a result of 101 columns", sql: `SELECT ${repeat(101, "1")}`, refusal: "too many columns in result set" },
  { name: "a pattern of 50 bytes", sql: "SELECT 'a' LIKE ? AS a", params: ["%".repeat(50)], answer: [{ a: 1 }] },
  { name: "a pattern of 51 bytes", sql: "SELECT 'a' LIKE ? AS a", params: ["%".repeat(51)], refusal: PATTERN },
  { name: "a GLOB pattern of 51 bytes", sql: `SELECT 'a' GLOB '${"*".repeat(51)}' AS a`, refusal: PATTERN },
  { name: "a pattern over the limit in two-byte characters", sql: "SELECT 'a' NOT LIKE ?1 AS a", params: ["é".repeat(26)], refusal: PATTERN },
  { name: "a pattern joined from its parts", sql: "SELECT 'a' LIKE ('%' || ? || '%') AS a", params: ["a".repeat(49)], refusal: PATTERN },
  { name: "a joined pattern of 50 bytes", sql: "SELECT 'a' LIKE '%' || ? || '%' ESCAPE '!' AS a", params: ["a".repeat(48)], answer: [{ a: 0 }] },
  { name: "five compound terms", sql: `SELECT count(*) AS a FROM (${repeat(5, "SELECT 1", " UNION ALL ")})`, answer: [{ a: 5 }] },
  { name: "six compound terms", sql: repeat(6, "SELECT 1 AS a", " UNION ALL "), refusal: COMPOUND },
  { name: "six compound terms in a subquery", sql: `SELECT * FROM (${repeat(6, "SELECT 1", " UNION ALL ")})`, refusal: COMPOUND },
  {
    name: "two compounds of four terms",
    sql: `SELECT (${repeat(4, "SELECT 1", " UNION ")}) AS a, (${repeat(4, "SELECT 2", " UNION ")}) AS b`,
    answer: [{ a: 1, b: 2 }],
  },
  { name: "BEGIN", sql: "BEGIN", refusal: TRANSACTION },
  { name: "COMMIT after a comment", sql: "/* x */ commit", refusal: TRANSACTION },
  { name: "ROLLBACK as a second statement", sql: "SELECT 1; ROLLBACK", refusal: TRANSACTION },
  { name: "SAVEPOINT", sql: "SAVEPOINT x", refusal: TRANSACTION },
  { name: "RELEASE", sql: "RELEASE x", refusal: TRANSACTION },
  { name: "ATTACH", sql: "ATTACH ':memory:' AS z", refusal: DENIED },
  { name: "VACUUM", sql: "VACUUM", refusal: "cannot VACUUM from within a transaction" },
  { name: "a temporary table", sql: "CREATE TEMP TABLE tt (a)", refusal: DENIED },
  { name: "a table in the temp schema", sql: "/* x */ CREATE TABLE temp.tt (a)", refusal: DENIED },
  { name: "a temporary trigger", sql: "CREATE TEMP TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END", refusal: DENIED },
  { name: "a _cf_ table", sql: "CREATE TABLE _cf_x (a)", refusal: DENIED },
  { name: "a _cf_ table in another case", sql: "CREATE TABLE _CF_x (a)", refusal: DENIED },
  { name: "a _cf_ view", sql: "CREATE VIEW _cf_v AS SELECT 1", refusal: DENIED },
  { name: "a rename onto a _cf_ name", sql: "ALTER TABLE t RENAME TO _cf_t", refusal: DENIED },
  {
    name: "PRAGMA foreign_keys = OFF, which changes nothing",
    sql: "PRAGMA foreign_keys = OFF",
    read: "PRAGMA foreign_keys",
    answer: [{ foreign_keys: 1 }],
  },
  { name: "PRAGMA journal_mode", sql: "PRAGMA journal_mode", refusal: DENIED },
  { name: "PRAGMA user_version", sql: "PRAGMA main.user_version = 3", refusal: DENIED },
  { name: "PRAGMA table_info", sql: "PRAGMA main.table_info(t)", read: "SELECT 1 AS a", answer: [{ a: 1 }] },
];

interface CaseBinding {
  prepare(query: string): CaseStatement;
  batch(statements: never[]): Promise<unknown>;
}

interface CaseStatement {
  bind(...values: unknown[]): CaseStatement;
  all(): Promise<{ results: unknown[] }>;
}

/** Runs each case on an empty `t` and answers its rows, or its error's text where the case expects a refusal; an unexpected outcome reads as itself. */
export async function answerD1Cases(db: CaseBinding): Promise<Record<string, unknown>> {
  const answers: Record<string, unknown> = {};
  for (const { name, sql, params, read, refusal } of D1_CASES) {
    await db.prepare("DELETE FROM t").all();
    try {
      const statement = db.prepare(sql);
      const { results } = await (params === undefined ? statement : statement.bind(...params)).all();
      answers[name] = read === undefined ? results : (await db.prepare(read).all()).results;
    } catch (error) {
      const message = String(error);
      const rows = (await db.prepare("SELECT count(*) AS n FROM t").all()).results;
      answers[name] = refusal !== undefined && message.includes(refusal) && JSON.stringify(rows) === '[{"n":0}]' ? { refusal } : { message, rows };
    }
  }
  return answers;
}

/** What `answerD1Cases` answers on D1. */
export const d1CaseAnswers: Record<string, unknown> = Object.fromEntries(
  D1_CASES.map(({ name, answer, refusal }) => [name, refusal === undefined ? answer : { refusal }]),
);
