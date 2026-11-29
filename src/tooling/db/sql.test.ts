import { describe, expect, it } from "bun:test";

import {
  classifyTable,
  isReadOnlyBatch,
  quoteSqlIdentifier,
  quoteSqlLiteral,
  rowCountSelect,
  sqlColumnAffinity,
  tableInfoSelect,
  toColumnInfo,
} from "./sql";

describe("quoteSqlLiteral()", () => {
  it("wraps a string in single quotes and doubles the ones inside it", () => {
    const cases: [string, string][] = [
      ["plain", "'plain'"],
      ["it's", "'it''s'"],
      ["''", "''''''"],
      ["", "''"],
      ["line\nbreak", "'line\nbreak'"],
      ['double "quoted"', `'double "quoted"'`],
    ];
    for (const [input, expected] of cases) expect(quoteSqlLiteral(input)).toBe(expected);
  });

  it("prints a finite number unquoted", () => {
    expect(quoteSqlLiteral(0)).toBe("0");
    expect(quoteSqlLiteral(-12)).toBe("-12");
    expect(quoteSqlLiteral(1.5)).toBe("1.5");
  });

  it("refuses a NUL byte and a non-finite number", () => {
    expect(() => quoteSqlLiteral("a\0b")).toThrow("a NUL byte cannot appear in a SQL string literal");
    expect(() => quoteSqlLiteral(Number.NaN)).toThrow("NaN is not a finite number and has no SQL literal");
    expect(() => quoteSqlLiteral(Number.POSITIVE_INFINITY)).toThrow("Infinity is not a finite number and has no SQL literal");
    expect(() => quoteSqlLiteral(2 ** 53 + 2)).toThrow("the integer 9007199254740994 is past 2^53 and cannot round-trip as a literal");
  });
});

describe("quoteSqlIdentifier()", () => {
  it("wraps a name in double quotes and doubles the ones inside it", () => {
    expect(quoteSqlIdentifier("d1_migrations")).toBe('"d1_migrations"');
    expect(quoteSqlIdentifier('od"d')).toBe('"od""d"');
    expect(quoteSqlIdentifier("drop table t; --")).toBe('"drop table t; --"');
  });

  it("refuses an empty name and a NUL byte", () => {
    expect(() => quoteSqlIdentifier("")).toThrow("an empty string is not a SQL identifier");
    expect(() => quoteSqlIdentifier("a\0b")).toThrow("a NUL byte cannot appear in a SQL identifier");
  });
});

describe("tableInfoSelect()", () => {
  it("quotes the table as a literal, because pragma_table_info takes a name as a value", () => {
    expect(tableInfoSelect("users")).toBe(`SELECT cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info('users') ORDER BY cid`);
    expect(tableInfoSelect("it's")).toBe(`SELECT cid, name, type, "notnull", dflt_value, pk FROM pragma_table_info('it''s') ORDER BY cid`);
  });
});

describe("toColumnInfo()", () => {
  it("numbers the flag columns and keeps an absent default as null", () => {
    expect(toColumnInfo([{ cid: 0, name: "id", type: "INTEGER", notnull: 1, dflt_value: null, pk: 1 }])).toEqual([
      { cid: 0, name: "id", type: "INTEGER", notnull: 1, dfltValue: null, pk: 1 },
    ]);
    expect(toColumnInfo([{ cid: 1, name: "kind", type: "TEXT", notnull: 0, dflt_value: "'a'", pk: 0 }])).toEqual([
      { cid: 1, name: "kind", type: "TEXT", notnull: 0, dfltValue: "'a'", pk: 0 },
    ]);
  });
});

describe("rowCountSelect()", () => {
  it("quotes the table as an identifier", () => {
    expect(rowCountSelect("users")).toBe('SELECT COUNT(*) AS rows FROM "users"');
  });
});

describe("sqlColumnAffinity()", () => {
  it("follows SQLite's affinity rules, INT and the text types first", () => {
    expect(["REAL", "DOUBLE PRECISION", "FLOAT", "INTEGER", "FLOATING POINT", "TEXT", "", "ANY", "NUMERIC", "BLOB"].map(sqlColumnAffinity)).toEqual(
      ["REAL", "REAL", "REAL", "INTEGER", "INTEGER", "TEXT", "BLOB", "NUMERIC", "NUMERIC", "BLOB"],
    );
  });

  it("matches a substring anywhere in the declared type, in any case, ignoring a length", () => {
    const cases: [string, string][] = [
      ["VARCHAR(10)", "TEXT"],
      ["NATIVE CHARACTER(70)", "TEXT"],
      ["CLOB", "TEXT"],
      ["CHARINT", "INTEGER"],
      ["UNSIGNED BIG INT", "INTEGER"],
      ["varchar", "TEXT"],
      ["double", "REAL"],
      ["bigint", "INTEGER"],
      ["  ", "BLOB"],
      ["DECIMAL(10,5)", "NUMERIC"],
      ["BOOLEAN", "NUMERIC"],
      ["DATETIME", "NUMERIC"],
    ];
    for (const [declared, expected] of cases) expect([declared, sqlColumnAffinity(declared)]).toEqual([declared, expected]);
  });
});

describe("isReadOnlyBatch()", () => {
  const CLASSIFY_BUDGET_MS = 250;

  it("accepts each read form, after leading comments and whitespace", () => {
    const reads = [
      "SELECT name FROM sqlite_master",
      "  \n select 1",
      "-- why\n/* and how */ SELECT 1",
      "EXPLAIN QUERY PLAN SELECT * FROM t",
      "WITH r AS (SELECT 1) SELECT * FROM r",
      'WITH r AS (SELECT "delete" FROM t) SELECT * FROM r',
      "WITH r AS (SELECT 'update me') SELECT * FROM r",
      "PRAGMA table_info('users')",
      'PRAGMA main.table_xinfo("users")',
      "PRAGMA foreign_key_check",
      "PRAGMA quick_check",
    ];
    expect(reads.filter((sql) => !isReadOnlyBatch([sql]))).toEqual([]);
  });

  it("refuses each write form, including DDL that is a no-op when the object exists", () => {
    const writes = [
      "INSERT INTO t VALUES (1)",
      "UPDATE t SET a = 1",
      "DELETE FROM t",
      "REPLACE INTO t VALUES (1)",
      "CREATE TABLE IF NOT EXISTS _forge_migrations (id INTEGER PRIMARY KEY)",
      "DROP TABLE t",
      "ALTER TABLE t ADD COLUMN b",
      "BEGIN",
      "VACUUM",
      "PRAGMA foreign_keys = ON",
      "PRAGMA user_version = 3",
      "PRAGMA optimize",
      "PRAGMA journal_mode",
      "",
    ];
    expect(writes.filter((sql) => isReadOnlyBatch([sql]))).toEqual([]);
  });

  it("refuses a write behind a leading comment that names a read", () => {
    expect(isReadOnlyBatch(["-- SELECT 1\nDELETE FROM t"])).toBe(false);
    expect(isReadOnlyBatch(["/* SELECT */ INSERT INTO t VALUES (1)"])).toBe(false);
  });

  it("refuses an element that packs a write after a read, and keeps a read with its terminator", () => {
    expect(isReadOnlyBatch(["SELECT 1; DELETE FROM t"])).toBe(false);
    expect(isReadOnlyBatch(["SELECT 1;\n-- done\nSELECT 2"])).toBe(false);
    expect(isReadOnlyBatch(["SELECT ';' FROM t; ", "SELECT 1;;\n"])).toBe(true);
  });

  it("refuses a CTE that writes, whichever write it is", () => {
    const ctes = ["INSERT INTO t SELECT * FROM r", "UPDATE t SET a = 1", "DELETE FROM t", "REPLACE INTO t SELECT * FROM r"].map(
      (write) => `WITH r AS (SELECT 1) ${write}`,
    );
    expect(ctes.filter((sql) => isReadOnlyBatch([sql]))).toEqual([]);
  });

  it("refuses a batch mixing a read with a write, and an empty batch", () => {
    expect([isReadOnlyBatch(["SELECT 1", "DELETE FROM t"]), isReadOnlyBatch([]), isReadOnlyBatch(["SELECT 1", "SELECT 2"])]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("classifies a statement at D1's 100,000-byte limit whose literal masks to one long blank run inside the budget", () => {
    const literal = `'${"x".repeat(99_900)}'`;
    for (const [statement, readOnly] of [
      [`SELECT 1 AS n, ${literal} AS pad`, true],
      [`INSERT INTO t VALUES (${literal})`, false],
    ] as const) {
      const started = performance.now();
      const answer = isReadOnlyBatch([statement]);
      expect({ answer, inBudget: performance.now() - started < CLASSIFY_BUDGET_MS }).toEqual({ answer: readOnly, inBudget: true });
    }
  });
});

describe("classifyTable()", () => {
  it("classifies the engine's and Cloudflare's own objects as system", () => {
    expect(["sqlite_autoindex_tasks_1", "_cf_METADATA", "sqlite_stat1"].map((name) => classifyTable(name))).toEqual(["system", "system", "system"]);
  });

  it("classifies the sequence and forge's own companions as managed", () => {
    expect(["sqlite_sequence", "_forge_migrations", "_forge_seed_history"].map((name) => classifyTable(name))).toEqual([
      "managed",
      "managed",
      "managed",
    ]);
  });

  it("classifies anything else as the app's, including wrangler's own migrations table and a bare forge_ name", () => {
    expect(["tasks", "some_table_nobody_declared", "d1_migrations", "forge_migrations"].map((name) => classifyTable(name))).toEqual([
      "app",
      "app",
      "app",
      "app",
    ]);
  });
});
