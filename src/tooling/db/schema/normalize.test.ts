import { describe, expect, it } from "bun:test";

import { CliError } from "../../cli/errors";
import {
  bareSqlName,
  declaredObjectNames,
  maskSqlProse,
  mentionsSqlIdentifier,
  normalizeDdlText,
  normalizeSqlIdentifier,
  readQualifiedObjectName,
  scanSql,
  splitCreateTableBody,
  sqlIdentifierEquals,
  stripSqlComments,
  unquoteSqlIdentifier,
} from "./normalize";

describe("scanSql()", () => {
  it("cuts comments, literals and quoted identifiers each as one token", () => {
    const kinds = scanSql(`SELECT 'a;b', "c d", [e], \`f\` -- x\n/* y */ FROM t`).map((token) => token.kind);
    expect(kinds).toEqual([
      "word",
      "space",
      "string",
      "punct",
      "space",
      "identifier",
      "punct",
      "space",
      "identifier",
      "punct",
      "space",
      "identifier",
      "space",
      "comment",
      "space",
      "comment",
      "space",
      "word",
      "space",
      "word",
    ]);
  });

  it("keeps a doubled quote inside a literal", () => {
    expect(scanSql("'it''s'").map((token) => token.text)).toEqual(["'it''s'"]);
  });
});

describe("scanSql() token bounds", () => {
  const cases: { name: string; sql: string; expected: string[] }[] = [
    { name: "ends an empty string at its second quote", sql: "'','a'", expected: ["''", ",", "'a'"] },
    { name: "ends a string whose last character is a doubled quote", sql: "'it''',1", expected: ["'it'''", ",", "1"] },
    { name: "ends an empty block comment at its own mark", sql: "/**/a/* b */", expected: ["/**/", "a", "/* b */"] },
    { name: "ends an empty bracketed name at its own bracket", sql: "[],[a]", expected: ["[]", ",", "[a]"] },
    { name: "takes a run of space as one token", sql: "a \t\n b  c", expected: ["a", " \t\n ", "b", "  ", "c"] },
    { name: "runs an unclosed block comment to the end, as SQLite does", sql: "a /* b c", expected: ["a", " ", "/* b c"] },
    { name: "runs an unclosed bracketed name to the end", sql: "a [b c", expected: ["a", " ", "[b c"] },
  ];

  for (const { name, sql, expected } of cases) {
    it(name, () => {
      expect(scanSql(sql).map((token) => token.text)).toEqual(expected);
    });
  }
});

describe("scanSql() over names outside ASCII", () => {
  const spoken = (sql: string) =>
    scanSql(sql)
      .filter((token) => token.kind !== "space")
      .map((token) => [token.kind, token.text]);

  it("reads every code point above 0x7F as part of a bare name, a no-break space and an astral letter included", () => {
    for (const name of ["café", "über", "表", "a\u00A0b", "t\u{1F600}"]) {
      expect([name, spoken(`REFERENCES ${name}(id)`).slice(0, 2)]).toEqual([
        name,
        [
          ["word", "REFERENCES"],
          ["word", name],
        ],
      ]);
    }
  });

  it("reads a byte order mark before a token as space, as SQLite does", () => {
    expect(spoken("\uFEFFCREATE TABLE t")[0]).toEqual(["word", "CREATE"]);
  });
});

describe("maskSqlProse()", () => {
  it("blanks comments and literals and keeps every newline", () => {
    expect(maskSqlProse("DROP 'x'\n-- DELETE FROM t\nSELECT")).toBe("DROP    \n                \nSELECT");
  });

  it("keeps a newline inside a block comment and a literal", () => {
    expect(maskSqlProse("/* a\nb */ x 'c\nd'")).toBe("    \n     x   \n  ");
  });

  it("blanks quoted identifiers only when asked", () => {
    expect(maskSqlProse('SELECT "delete from"')).toBe('SELECT "delete from"');
    expect(maskSqlProse('SELECT "delete from"', { identifiers: true })).toBe("SELECT              ");
  });
});

describe("normalizeDdlText()", () => {
  it("makes a file's statement and the text SQLite stored for it read the same", () => {
    const file = `CREATE TABLE IF NOT EXISTS auth_users (\n  id BLOB PRIMARY KEY NOT NULL, -- the key\n  email TEXT NOT NULL\n) STRICT;`;
    const stored = 'CREATE TABLE "auth_users" (id BLOB PRIMARY KEY NOT NULL, email TEXT NOT NULL) STRICT';
    expect(normalizeDdlText(file)).toBe(normalizeDdlText(stored));
    expect(normalizeDdlText(file)).toBe("CREATE TABLE AUTH_USERS(ID BLOB PRIMARY KEY NOT NULL, EMAIL TEXT NOT NULL) STRICT");
  });

  it("keeps a string literal byte for byte and quotes an identifier that is not simple", () => {
    expect(normalizeDdlText("x text default 'Hello World' , [two words] int")).toBe(`X TEXT DEFAULT 'Hello World', "TWO WORDS" INT`);
  });

  it("leaves a double-quoted token inside DEFAULT or CHECK verbatim, because SQLite may read it as a string", () => {
    expect(normalizeDdlText('x TEXT DEFAULT "abc"')).not.toBe(normalizeDdlText('x TEXT DEFAULT "ABC"'));
    expect(normalizeDdlText('x TEXT DEFAULT "abc"')).toBe('X TEXT DEFAULT "abc"');
    expect(normalizeDdlText('x TEXT CHECK (x <> "abc")')).not.toBe(normalizeDdlText('x TEXT CHECK (x <> "ABC")'));
  });

  it("folds a bracketed name inside CHECK, which SQLite never reads as a string", () => {
    expect(normalizeDdlText("x TEXT CHECK (x <> [abc])")).toBe("X TEXT CHECK(X <> ABC)");
  });

  it("keeps a double-quoted token verbatim only up to the end of the DEFAULT or CHECK that holds it", () => {
    const cases: [string, string][] = [
      ['x TEXT DEFAULT "a" REFERENCES "P"("Id")', 'X TEXT DEFAULT "a" REFERENCES P(ID)'],
      ['x TEXT CHECK (x <> "a") REFERENCES "P"("Id")', 'X TEXT CHECK(X <> "a") REFERENCES P(ID)'],
      ['x TEXT CHECK ((x <> "a") AND x <> "b") REFERENCES "P"("Id")', 'X TEXT CHECK((X <> "a") AND X <> "b") REFERENCES P(ID)'],
    ];
    expect(cases.map(([sql]) => normalizeDdlText(sql))).toEqual(cases.map(([, expected]) => expected));
  });

  it("normalizes text cut short after DEFAULT or inside CHECK, rather than throwing", () => {
    expect(normalizeDdlText("x TEXT DEFAULT")).toBe("X TEXT DEFAULT");
    expect(normalizeDdlText('x TEXT CHECK (x <> "a"')).toBe('X TEXT CHECK(X <> "a"');
  });

  it("in an index, keeps verbatim each double-quoted token SQLite may read as a string, and folds every other name", () => {
    const cases: [string, string][] = [
      ['CREATE INDEX "i" ON "t" ("a") WHERE "t"."b" = "Open"', 'CREATE INDEX I ON T("a") WHERE T."b" = "Open"'],
      ['CREATE UNIQUE INDEX "i" ON "t" ("a" COLLATE "nocase", "lower"("b"))', 'CREATE UNIQUE INDEX I ON T("a" COLLATE NOCASE, LOWER("b"))'],
    ];
    expect(cases.map(([sql]) => normalizeDdlText(sql))).toEqual(cases.map(([, expected]) => expected));
  });

  it("drops IF NOT EXISTS after CREATE UNIQUE INDEX, and keeps a NOT EXISTS condition", () => {
    expect(normalizeDdlText("CREATE UNIQUE INDEX IF NOT EXISTS i ON t (a)")).toBe("CREATE UNIQUE INDEX I ON T(A)");
    expect(normalizeDdlText("CREATE VIEW v AS SELECT 1 WHERE NOT EXISTS (SELECT 2)")).toBe("CREATE VIEW V AS SELECT 1 WHERE NOT EXISTS(SELECT 2)");
  });

  it("folds a quoted token inside DEFAULT or CHECK that names one of the table's own columns", () => {
    const columns = new Set(["email"]);
    expect(normalizeDdlText("email TEXT CHECK (\"email\" <> '')", { literals: columns })).toBe(normalizeDdlText("email TEXT CHECK (email <> '')"));
    expect(normalizeDdlText('x TEXT CHECK (x <> "abc")', { literals: columns })).toBe('X TEXT CHECK(X <> "abc")');
  });

  it("keeps every double-quoted token verbatim when asked, since a view or trigger body may read one as a string", () => {
    const admin = 'CREATE VIEW admins AS SELECT id FROM users WHERE role = "admin"';
    expect(normalizeDdlText(admin, { literals: "verbatim" })).not.toBe(
      normalizeDdlText(admin.replace('"admin"', '"Admin"'), { literals: "verbatim" }),
    );
    expect(normalizeDdlText(admin)).toBe(normalizeDdlText(admin.replace('"admin"', '"Admin"')));
  });

  it("spells two quotings of one non-simple name the same, since SQLite resolves them as one", () => {
    expect(normalizeDdlText('"Two Words" INT')).toBe(normalizeDdlText('"two words" INT'));
  });

  it("spells a bare non-ASCII name as its quoted form, folding ASCII case alone", () => {
    expect(normalizeDdlText("p INT REFERENCES café(id)")).toBe(normalizeDdlText('p INT REFERENCES "Café"(id)'));
    expect(normalizeDdlText("café INT")).not.toBe(normalizeDdlText("cafÉ INT"));
  });

  it("reads a single-quoted name after REFERENCES as the name, and a string anywhere else as a string", () => {
    expect(normalizeDdlText("p INT REFERENCES 'P'(id)")).toBe(normalizeDdlText('p INT REFERENCES "p"(id)'));
    expect(normalizeDdlText("p TEXT DEFAULT 'p'")).toBe("P TEXT DEFAULT 'p'");
  });

  it("reads the three quoting styles as one identifier", () => {
    expect(normalizeDdlText('"a"')).toBe(normalizeDdlText("`a`"));
    expect(normalizeDdlText("[a]")).toBe("A");
  });
});

describe("identifiers", () => {
  it("unquotes each style and undoubles the quote", () => {
    expect(unquoteSqlIdentifier('"a""b"')).toBe('a"b');
    expect(unquoteSqlIdentifier("`x`")).toBe("x");
    expect(unquoteSqlIdentifier("[y]")).toBe("y");
    expect(unquoteSqlIdentifier("z")).toBe("z");
    expect(unquoteSqlIdentifier("'a''b'")).toBe("a'b");
  });

  it("unquotes an empty name to nothing, and an unclosed one to all of its text", () => {
    expect(['""', '"abc', "[abc"].map(unquoteSqlIdentifier)).toEqual(["", "abc", "abc"]);
  });

  it("reads the bare name a word or a quoted token carries, its qualifier dropped", () => {
    expect(
      scanSql(`t.x "a""b" main.users`)
        .filter((token) => token.kind !== "space")
        .map(bareSqlName),
    ).toEqual(["x", 'a"b', "users"]);
  });

  it("spells a simple name bare and upper, and anything else quoted", () => {
    expect(normalizeSqlIdentifier("users")).toBe("USERS");
    expect(normalizeSqlIdentifier("two words")).toBe('"TWO WORDS"');
  });

  it("folds ASCII case only, as SQLite does, so two names differing in a non-ASCII letter's case stay two", () => {
    expect(sqlIdentifierEquals("Café", "CAFé")).toBe(true);
    expect(sqlIdentifierEquals("café", "cafÉ")).toBe(false);
    expect(normalizeSqlIdentifier("cafÉ")).not.toBe(normalizeSqlIdentifier("café"));
    expect(normalizeSqlIdentifier("straße")).toBe('"STRAßE"');
  });

  it("finds a name only as a whole identifier, bare or quoted in any case", () => {
    expect(mentionsSqlIdentifier("CREATE INDEX I ON T(USER_ID) WHERE ID > 0", "id")).toBe(true);
    expect(mentionsSqlIdentifier("CREATE INDEX I ON T(USER_ID)", "id")).toBe(false);
    expect(mentionsSqlIdentifier('CREATE INDEX I ON T("two words")', "two words")).toBe(true);
    expect(mentionsSqlIdentifier('CREATE TRIGGER T AFTER UPDATE ON "Users" BEGIN SELECT 1; END', "users")).toBe(true);
    expect(mentionsSqlIdentifier("CREATE TRIGGER T AFTER UPDATE ON 'users' BEGIN SELECT 1; END", "users")).toBe(false);
  });

  it("does not find a name that is not simple where it is absent, or where a string spells it in quotes", () => {
    expect(mentionsSqlIdentifier("CREATE VIEW V AS SELECT A FROM T", "two words")).toBe(false);
    expect(mentionsSqlIdentifier(`CREATE VIEW V AS SELECT '"TWO WORDS"'`, "two words")).toBe(false);
  });
});

describe("stripSqlComments()", () => {
  it("removes comments and collapses whitespace, and leaves the author's text alone", () => {
    expect(stripSqlComments("-- lead\n  email_key   TEXT NOT NULL /* x */")).toBe("email_key TEXT NOT NULL");
  });

  it("keeps whitespace inside a string literal and a quoted name byte for byte", () => {
    expect(stripSqlComments(`"my  note"   TEXT DEFAULT 'a  b\n c' -- x`)).toBe(`"my  note" TEXT DEFAULT 'a  b\n c'`);
  });
});

describe("splitCreateTableBody()", () => {
  it("splits at depth-0 commas and classes each clause", () => {
    const parts = splitCreateTableBody(
      "CREATE TABLE t (\n  id INTEGER PRIMARY KEY,\n  a TEXT DEFAULT (1, 2), -- c\n  CHECK (length(a) < 10),\n  UNIQUE (a, id)\n) STRICT",
    );
    expect(parts.clauses.map((clause) => [clause.kind, clause.normalized])).toEqual([
      ["column", "ID INTEGER PRIMARY KEY"],
      ["column", "A TEXT DEFAULT(1, 2)"],
      ["constraint", "CHECK(LENGTH(A) < 10)"],
      ["constraint", "UNIQUE(A, ID)"],
    ]);
    expect(parts.clauses[1]?.source).toBe("a TEXT DEFAULT (1, 2)");
    expect(parts.options).toBe("STRICT");
  });

  it("reads a quoted keyword as a column name, not a constraint", () => {
    const parts = splitCreateTableBody('CREATE TABLE t (id INTEGER PRIMARY KEY, "unique" TEXT, "check" INTEGER, UNIQUE ("check"))');
    expect(parts.clauses.map((clause) => clause.kind)).toEqual(["column", "column", "column", "constraint"]);
  });

  it("does not take a paren inside the table's quoted name as the body", () => {
    const parts = splitCreateTableBody('CREATE TABLE "a(b)" (x INT)');
    expect(parts.clauses.map((clause) => clause.normalized)).toEqual(["X INT"]);
  });

  it("finds the body after a quoted, schema-qualified name", () => {
    const parts = splitCreateTableBody('CREATE TABLE "main"."t" (x INT)');
    expect(parts.clauses.map((clause) => clause.normalized)).toEqual(["X INT"]);
  });

  it("reads the options with no space before them, and none from a trailing semicolon alone", () => {
    expect(["CREATE TABLE t (x INT)STRICT", "CREATE TABLE t (x INT);"].map((sql) => splitCreateTableBody(sql).options)).toEqual(["STRICT", ""]);
  });

  it("names a table it cannot split by the first 60 characters of its statement", () => {
    const head = `CREATE TABLE ${"n".repeat(47)}`;
    expect(() => splitCreateTableBody(`${head}xyz AS SELECT 1`)).toThrow(
      new CliError("invalid-args", `no column list in \`${head}…\` — a table created AS SELECT has no declared shape to compose against`),
    );
    expect(() => splitCreateTableBody(`${head}xyz (x INT`)).toThrow(new CliError("invalid-args", `unbalanced parentheses in \`${head}…\``));
  });

  it("refuses a table with no column list", () => {
    expect(() => splitCreateTableBody("CREATE TABLE t AS SELECT 1")).toThrow("no column list");
    expect(() => splitCreateTableBody("CREATE TABLE t AS SELECT 1")).toThrow(CliError);
  });
});

describe("declaredObjectNames()", () => {
  it("reads every CREATE, through IF NOT EXISTS, modifiers and a schema qualifier", () => {
    const sql = `CREATE TABLE IF NOT EXISTS a (x INT); CREATE UNIQUE INDEX i ON a (x); create trigger "t r" after insert on a begin select 1; end; CREATE VIEW main.v AS SELECT 1; -- CREATE TABLE no`;
    expect(declaredObjectNames(sql)).toEqual([
      { type: "table", name: "a" },
      { type: "index", name: "i" },
      { type: "trigger", name: "t r" },
      { type: "view", name: "v" },
    ]);
  });
});

describe("declaredObjectNames() over statements that create no object it knows", () => {
  it("skips a CREATE of another type, and one that names nothing", () => {
    expect(declaredObjectNames("CREATE SCHEMA s; CREATE TABLE (x INT); CREATE TABLE a (x INT)")).toEqual([{ type: "table", name: "a" }]);
  });
});

describe("readQualifiedObjectName()", () => {
  const read = (sql: string) =>
    readQualifiedObjectName(
      scanSql(sql).filter((token) => token.kind !== "space" && token.kind !== "comment"),
      0,
    );

  it("reads the object a schema-qualified name denotes in each of its three spellings, spanning the whole name", () => {
    expect(["main.users x", 'main."users" x', '"main".users x'].map(read)).toEqual([
      { name: "users", start: 0, end: 10 },
      { name: "users", start: 0, end: 12 },
      { name: "users", start: 0, end: 12 },
    ]);
  });

  it("is null where no name starts, and where a qualifier is followed by none", () => {
    expect(["", "(x INT)", "main. (x INT)"].map(read)).toEqual([null, null, null]);
  });

  it("reads a string as a name, bare or on either side of a qualifier, since SQLite takes one", () => {
    expect(["'users' x", "main.'users' x", "'main'.'users' x", "'main'.users x"].map(read).map((found) => found?.name)).toEqual([
      "users",
      "users",
      "users",
      "users",
    ]);
  });
});
