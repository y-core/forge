import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { cutSqlStatements, loadableDumpStatements, splitDumpStatements, sqlStatementSpans } from "./split";

describe("splitDumpStatements()", () => {
  it("cuts a dump at each semicolon, keeping a multi-line table whole", () => {
    expect(splitDumpStatements('PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE "t" (\n  a TEXT\n);\nINSERT INTO "t" ("a") VALUES(1);')).toEqual([
      "PRAGMA defer_foreign_keys=TRUE;",
      'CREATE TABLE "t" (\n  a TEXT\n);',
      'INSERT INTO "t" ("a") VALUES(1);',
    ]);
  });

  it("ignores a semicolon inside a string, a doubled quote, an identifier, a bracket or a comment", () => {
    const sql = [
      "INSERT INTO \"t\" (\"a\") VALUES('a;b''c;d');",
      'INSERT INTO "we;ird" ("a") VALUES(1);',
      "SELECT [x;y];",
      "-- a; comment\nSELECT 1;",
      "/* a; block */ SELECT 2;",
    ].join("\n");
    expect(splitDumpStatements(sql)).toEqual([
      "INSERT INTO \"t\" (\"a\") VALUES('a;b''c;d');",
      'INSERT INTO "we;ird" ("a") VALUES(1);',
      "SELECT [x;y];",
      "-- a; comment\nSELECT 1;",
      "/* a; block */ SELECT 2;",
    ]);
  });

  it("keeps a trigger's body whole up to its END", () => {
    const trigger = "CREATE TRIGGER t_ai AFTER INSERT ON t BEGIN\n  INSERT INTO log VALUES (1);\n  DELETE FROM log;\nEND;";
    expect(splitDumpStatements(`${trigger}\nCREATE VIEW v AS SELECT 1;`)).toEqual([trigger, "CREATE VIEW v AS SELECT 1;"]);
  });

  it("keeps a trigger whole past the END that closes a CASE inside its body, and every piece executes", () => {
    const trigger = "CREATE TRIGGER t_b AFTER INSERT ON t BEGIN UPDATE t SET b = CASE WHEN new.a > 0 THEN 'pos' ELSE 'neg' END; END;";
    const dump = `CREATE TABLE t (a INTEGER, b TEXT);\n${trigger}\nINSERT INTO "t" ("a","b") VALUES(1,NULL);`;
    const statements = splitDumpStatements(dump);
    expect(statements).toEqual(["CREATE TABLE t (a INTEGER, b TEXT);", trigger, 'INSERT INTO "t" ("a","b") VALUES(1,NULL);']);
    const db = new Database(":memory:");
    for (const statement of statements) db.exec(statement);
    expect(db.query("SELECT b FROM t").all()).toEqual([{ b: "pos" }]);
  });

  describe("a trigger that uses end or begin as a bare column", () => {
    const schema = "CREATE TABLE ev (id INTEGER PRIMARY KEY, start INTEGER, end INTEGER, begin INTEGER);";
    const bodies = [
      "UPDATE ev SET end = new.start WHERE id = new.id; UPDATE ev SET start = 7 WHERE id = new.id;",
      "UPDATE ev SET start = new.end; UPDATE ev SET start = 7;",
      "UPDATE ev SET start = 1, end = 2; UPDATE ev SET start = (end + 5);",
      "UPDATE ev SET start = CASE WHEN end IS NULL THEN 7 ELSE end END; UPDATE ev SET begin = 1 WHERE NOT end;",
      "UPDATE ev SET start = CASE new.id WHEN 1 THEN (SELECT 7 end FROM ev) END; UPDATE ev SET begin = begin;",
      "UPDATE ev SET start = CASE WHEN 1 THEN 7 END, \"end\" = CASE WHEN 0 THEN 'x' ELSE NULL END; SELECT end FROM ev;",
      "UPDATE ev SET begin = 1; UPDATE ev SET start = 7;",
    ];
    for (const body of bodies) {
      it(`keeps it whole over ${body}`, () => {
        const trigger = `CREATE TRIGGER ev_ai AFTER INSERT ON ev BEGIN ${body} END;`;
        const statements = splitDumpStatements(`${schema}\n${trigger}\nINSERT INTO ev (id) VALUES (1);`);
        expect(statements).toEqual([schema, trigger, "INSERT INTO ev (id) VALUES (1);"]);
        const db = new Database(":memory:");
        for (const statement of statements) db.exec(statement);
        expect(db.query("SELECT count(*) AS n FROM ev").get()).toEqual({ n: 1 });
      });
    }

    it("opens the body at the BEGIN after a header that names a begin column", () => {
      const trigger = "CREATE TRIGGER t AFTER UPDATE OF begin, end ON ev WHEN new.begin IS NULL BEGIN SELECT 1; SELECT 2; END;";
      expect(splitDumpStatements(`${trigger}SELECT 1;`)).toEqual([trigger, "SELECT 1;"]);
    });

    it("reads no keyword inside a name that holds a letter past ASCII", () => {
      const trigger = "CREATE TRIGGER t AFTER INSERT ON ev BEGIN SELECT éend, endé FROM x; SELECT 1; END;";
      expect(splitDumpStatements(`${trigger}SELECT 1;`)).toEqual([trigger, "SELECT 1;"]);
    });
  });

  it("ends a statement that only names BEGIN or END as an identifier or in text, outside a trigger", () => {
    expect(splitDumpStatements('INSERT INTO "t" ("a") VALUES(\'CASE BEGIN\');\nSELECT 1 AS "end";')).toEqual([
      'INSERT INTO "t" ("a") VALUES(\'CASE BEGIN\');',
      'SELECT 1 AS "end";',
    ]);
  });

  it("keeps a last statement with no semicolon, and drops empty ones", () => {
    expect(splitDumpStatements(";;\nSELECT 1;\n\nSELECT 2")).toEqual(["SELECT 1;", "SELECT 2"]);
  });
});

describe("loadableDumpStatements()", () => {
  it("creates sqlite_sequence before the dump clears it, so a dump declaring no AUTOINCREMENT table loads and leaves no other table", () => {
    const dump = 'CREATE TABLE "t" (a TEXT);\nDELETE FROM sqlite_sequence;\nINSERT INTO "t" ("a") VALUES(\'x\');';
    const own = splitDumpStatements(dump);
    const statements = loadableDumpStatements(own);
    const added = statements.filter((statement) => !own.includes(statement));

    expect([added.length, statements.indexOf(added[0] ?? ""), statements.indexOf("DELETE FROM sqlite_sequence;")]).toEqual([2, 1, 3]);
    const db = new Database(":memory:");
    for (const statement of statements) db.exec(statement);
    expect(db.query("SELECT name FROM sqlite_master ORDER BY name").all()).toEqual([{ name: "sqlite_sequence" }, { name: "t" }]);
    expect(db.query("SELECT COUNT(*) AS n FROM sqlite_sequence").get()).toEqual({ n: 0 });
  });

  it("passes a dump that never clears sqlite_sequence through unchanged", () => {
    const own = splitDumpStatements('CREATE TABLE "t" (a TEXT);\nINSERT INTO "t" ("a") VALUES(\'x\');');
    expect(loadableDumpStatements(own)).toEqual(own);
  });

  it("adds nothing for a string that holds the statement's text", () => {
    const own = splitDumpStatements('CREATE TABLE "t" (a TEXT);\nINSERT INTO "t" ("a") VALUES(\'x;\nDELETE FROM sqlite_sequence;\n\');');
    expect(own).toHaveLength(2);
    expect(loadableDumpStatements(own)).toEqual(own);
  });
});

describe("sqlStatementSpans()", () => {
  it("answers each fragment's offsets, ending at its semicolon, and the unterminated tail up to the text's length", () => {
    expect(sqlStatementSpans("SELECT 1;\nSELECT 2")).toEqual([
      { start: 0, end: 8, terminated: true, useful: true },
      { start: 9, end: 18, terminated: false, useful: true },
    ]);
  });

  it("returns an empty tail and a blank fragment, so each caller picks its own filter", () => {
    expect(sqlStatementSpans("SELECT 1;  ;")).toEqual([
      { start: 0, end: 8, terminated: true, useful: true },
      { start: 9, end: 11, terminated: true, useful: false },
      { start: 12, end: 12, terminated: false, useful: false },
    ]);
  });

  it("marks a fragment holding only comments as not useful, and one holding a literal as useful", () => {
    const sql = "-- a note\n/* and; another */;\n'x';";
    expect(sqlStatementSpans(sql).map(({ terminated, useful }) => ({ terminated, useful }))).toEqual([
      { terminated: true, useful: false },
      { terminated: true, useful: true },
      { terminated: false, useful: false },
    ]);
  });

  it("keeps a trigger whole past a CASE … END inside its body, a comment before CREATE included", () => {
    const trigger = "-- audit\nCREATE TEMP TRIGGER t_b AFTER INSERT ON t BEGIN UPDATE t SET b = CASE WHEN new.a > 0 THEN 1 END; END";
    const sql = `${trigger};\nSELECT 1;`;
    expect(sqlStatementSpans(sql).map(({ start, end }) => sql.slice(start, end))).toEqual([trigger, "\nSELECT 1", ""]);
  });
});

describe("cutSqlStatements()", () => {
  it("answers each statement trimmed and without its semicolon, dropping blank and comment-only fragments", () => {
    expect(cutSqlStatements("-- head\n;\nINSERT INTO t VALUES ('a;b');  ;\n/* tail */")).toEqual(["INSERT INTO t VALUES ('a;b')"]);
  });

  it("keeps a comment that leads a statement, as the statement's own text", () => {
    expect(cutSqlStatements("-- seeds\nINSERT INTO t VALUES (1);\nSELECT 2")).toEqual(["-- seeds\nINSERT INTO t VALUES (1)", "SELECT 2"]);
  });

  it("passes a literal holding BEGIN TRANSACTION and COMMIT through byte for byte", () => {
    const insert = "INSERT INTO notes (body) VALUES ('BEGIN TRANSACTION; step; COMMIT;')";
    expect(cutSqlStatements(`${insert};\n${insert};`)).toEqual([insert, insert]);
  });

  it("answers a statement already cut, which a local load re-cuts, unchanged", () => {
    const statement = "CREATE TRIGGER t_ai AFTER INSERT ON t BEGIN INSERT INTO log VALUES (1); END";
    expect(cutSqlStatements(statement)).toEqual([statement]);
    expect(cutSqlStatements(`${statement};`)).toEqual([statement]);
  });
});
