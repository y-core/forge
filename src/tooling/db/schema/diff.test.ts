import { describe, expect, it } from "bun:test";

import { CliError } from "../../cli/errors";
import {
  checkSchemaRenames,
  describeSchemaDiff,
  destructivePlanDigest,
  diffSchemaModels,
  droppedObjectNames,
  formatDataDependentStep,
  isRowidAlias,
  parseSchemaRename,
  refuseAddColumn,
  refuseDropColumn,
  schemaDiffIsEmpty,
} from "./diff";
import { assembleSchemaModel } from "./introspect";
import { modelFromSql, twoTableRows } from "./introspect.fixture";
import type { SchemaColumn, SchemaDiff, SchemaModel, SchemaTable, TableChange } from "./types";

const column = (name: string, definitionSource: string, over: Partial<SchemaColumn> = {}): SchemaColumn => ({
  name,
  type: "TEXT",
  notnull: /(?<!IS )NOT NULL/i.test(definitionSource),
  defaultExpr: null,
  pk: 0,
  hidden: 0,
  definition: definitionSource.toUpperCase(),
  definitionSource,
  ...over,
});

const table = (name: string, columns: SchemaColumn[], over: Partial<SchemaTable> = {}): SchemaTable => ({
  name,
  columns,
  constraints: [],
  strict: false,
  withoutRowid: false,
  foreignKeys: [],
  sql: `CREATE TABLE ${name} (${columns.map((c) => c.definitionSource).join(", ")})`,
  ...over,
});

const model = (tables: SchemaTable[], over: Partial<SchemaModel> = {}): SchemaModel => ({ tables, indexes: [], triggers: [], views: [], ...over });

describe("parseSchemaRename()", () => {
  it("reads a table rename and a column rename", () => {
    expect(parseSchemaRename("posts:articles")).toEqual({ kind: "table", from: "posts", to: "articles" });
    expect(parseSchemaRename("posts.body:content")).toEqual({ kind: "column", table: "posts", from: "body", to: "content" });
  });

  it("refuses anything else", () => {
    for (const spec of ["posts", "a:posts:articles", "a.posts.body:content", "posts:articles:b"])
      expect(() => parseSchemaRename(spec)).toThrow(`--rename ${spec} is not \`table:new\` or \`table.column:new\``);
    expect(() => parseSchemaRename("posts")).toThrow(CliError);
  });
});

describe("checkSchemaRenames()", () => {
  const baseline = assembleSchemaModel(twoTableRows());

  it("passes a rename whose source exists", () => {
    expect(checkSchemaRenames(baseline, [parseSchemaRename("posts:articles"), parseSchemaRename("posts.body:content")])).toEqual([]);
  });

  it("refuses one whose source is gone, saying to drop the flag", () => {
    expect(
      checkSchemaRenames(baseline, [parseSchemaRename("articles:posts"), parseSchemaRename("posts.content:body"), parseSchemaRename("nope.a:b")]),
    ).toEqual([
      "--rename articles:posts names no table `articles` in the baseline — already renamed, so drop the flag",
      "--rename posts.content:body names no column `content` on `posts` — already renamed, so drop the flag",
      "--rename nope.a:b names no table `nope` in the baseline",
    ]);
  });
});

describe("refuseAddColumn()", () => {
  const cases: [string, string | null][] = [
    ["nick TEXT", null],
    ["nick TEXT NOT NULL DEFAULT ''", null],
    ["nick TEXT DEFAULT NULL REFERENCES users(id)", null],
    ["id2 INTEGER PRIMARY KEY", "a PRIMARY KEY column cannot be added"],
    ["nick TEXT UNIQUE", "a UNIQUE column cannot be added"],
    ["nick TEXT NOT NULL", "a column that refuses NULL with no non-NULL DEFAULT cannot be added"],
    ["nick TEXT NOT NULL DEFAULT NULL", "a column that refuses NULL with no non-NULL DEFAULT cannot be added"],
    ["nick TEXT CHECK (nick IS NOT NULL)", "a column that refuses NULL with no non-NULL DEFAULT cannot be added"],
    ["nick TEXT CHECK (nick IS NOT NULL OR other IS NULL)", null],
    ["at INTEGER DEFAULT CURRENT_TIMESTAMP", "a column whose DEFAULT is not a constant cannot be added"],
    ["at INTEGER DEFAULT (unixepoch())", "a column whose DEFAULT is not a constant cannot be added"],
    ["owner INTEGER DEFAULT 1 REFERENCES users(id)", "a REFERENCES column whose DEFAULT is not NULL cannot be added"],
    ["total INTEGER GENERATED ALWAYS AS (a + b) STORED", "a STORED generated column cannot be added"],
    ["total INTEGER AS (a + b) VIRTUAL", null],
    ["owner INTEGER REFERENCES users(id)", null],
    ["stored TEXT", null],
    ["kind TEXT DEFAULT 'UNIQUE'", null],
    ["kind TEXT DEFAULT 'PRIMARY KEY'", null],
    ["owner TEXT DEFAULT 'DEFAULT NULL' REFERENCES users(id)", "a REFERENCES column whose DEFAULT is not NULL cannot be added"],
  ];
  for (const [definition, expected] of cases) {
    it(`${expected === null ? "allows" : "refuses"} \`${definition}\``, () => {
      expect(refuseAddColumn(column("x", definition))).toBe(expected);
    });
  }
});

describe("isRowidAlias() on a table without a rowid", () => {
  it("holds for INTEGER PRIMARY KEY on a rowid table alone", () => {
    const alias = (options: string) => {
      const [held] = modelFromSql(`CREATE TABLE t (id INTEGER PRIMARY KEY)${options};`).tables;
      const [id] = held?.columns ?? [];
      return held !== undefined && id !== undefined && isRowidAlias(held, id);
    };
    expect([alias(""), alias(" WITHOUT ROWID")]).toEqual([true, false]);
  });
});

describe("refuseDropColumn()", () => {
  const baseline = assembleSchemaModel(twoTableRows());
  const posts = baseline.tables[0] as SchemaTable;
  const users = baseline.tables[1] as SchemaTable;

  it("allows a plain column", () => {
    expect(refuseDropColumn(posts, "body", { ...baseline, triggers: [], views: [] })).toBeNull();
  });

  it("refuses a key, an indexed column, a foreign key, a constrained column, and one a trigger or view names", () => {
    expect(refuseDropColumn(posts, "id", baseline)).toBe("a PRIMARY KEY column cannot be dropped");
    expect(refuseDropColumn(posts, "user_id", baseline)).toBe("index posts_user covers it");
    expect(refuseDropColumn(posts, "user_id", { ...baseline, indexes: [] })).toBe("a FOREIGN KEY column cannot be dropped");
    expect(refuseDropColumn(users, "email", baseline)).toBe("a table constraint names it: CHECK(LENGTH(EMAIL) < 254)");
    expect(refuseDropColumn(posts, "body", baseline)).toBe("trigger trg names it");
    expect(refuseDropColumn(users, "id", { ...baseline, triggers: [] })).toBe("a PRIMARY KEY column cannot be dropped");
  });

  it("allows a column that only another table's index covers", () => {
    const [a, b] = ["a", "b"].map((name) => table(name, [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("code", "code TEXT")]));
    if (a === undefined || b === undefined) throw new Error("two tables were built");
    const indexes = [{ name: "i", table: "b", columns: ["code"], unique: false, partial: false, sql: "", normalized: "CREATE INDEX I ON B(CODE)" }];
    expect([refuseDropColumn(a, "code", model([a, b], { indexes })), refuseDropColumn(b, "code", model([a, b], { indexes }))]).toEqual([
      null,
      "index i covers it",
    ]);
  });

  it("refuses a generated column", () => {
    const t = table("t", [column("a", "a TEXT"), column("b", "b TEXT AS (a) VIRTUAL", { hidden: 2 })]);
    expect(refuseDropColumn(t, "b", model([t]))).toBe("a generated column cannot be dropped");
  });

  it("refuses a column an index names only in its WHERE, one an index spells as a string, one column of a composite FOREIGN KEY, and one only a view names", () => {
    const refusal = (sql: string, name: string) => {
      const held = modelFromSql(sql);
      return refuseDropColumn(held.tables.find((candidate) => candidate.name === "t") as SchemaTable, name, held);
    };
    expect([
      refusal("CREATE TABLE t (a TEXT, b TEXT); CREATE INDEX i ON t (a) WHERE b > 0;", "b"),
      refusal("CREATE TABLE t (a TEXT, b TEXT); CREATE INDEX i ON t ('a', b);", "a"),
      refusal("CREATE TABLE p (x, y, PRIMARY KEY (x, y)); CREATE TABLE t (a, b, FOREIGN KEY (a, b) REFERENCES p (x, y));", "a"),
      refusal("CREATE TABLE t (a TEXT, b TEXT); CREATE VIEW v AS SELECT b FROM t;", "b"),
    ]).toEqual(["index i covers it", "index i covers it", "a FOREIGN KEY column cannot be dropped", "view v names it"]);
  });

  it("has nothing to refuse for a column the table does not hold", () => {
    expect(refuseDropColumn(posts, "gone", baseline)).toBeNull();
  });

  it("refuses a UNIQUE column, whose autoindex covers it", () => {
    const t = table("t", [column("a", "a TEXT"), column("code", "code TEXT UNIQUE")]);
    expect(refuseDropColumn(t, "code", model([t]))).toBe("a UNIQUE column cannot be dropped");
  });

  it("allows a column whose DEFAULT is the string 'UNIQUE'", () => {
    const t = table("t", [column("a", "a TEXT"), column("kind", "kind TEXT DEFAULT 'UNIQUE'")]);
    expect(refuseDropColumn(t, "kind", model([t]))).toBeNull();
  });
});

describe("isRowidAlias()", () => {
  const cases: { sql: string; expected: boolean }[] = [
    { sql: "CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT)", expected: true },
    { sql: "CREATE TABLE t (a INTEGER, b TEXT, PRIMARY KEY (a, b))", expected: false },
    { sql: "CREATE TABLE t (a INTEGER, b TEXT)", expected: false },
    { sql: "CREATE TABLE t (a INTEGER, b TEXT, CHECK (max(a, 1) > 0), PRIMARY KEY (a DESC))", expected: true },
    { sql: "CREATE TABLE t (a INTEGER, b TEXT, CONSTRAINT k PRIMARY KEY (a, a))", expected: false },
    { sql: "CREATE TABLE t (a INTEGER, b TEXT, PRIMARY KEY (a, (a) COLLATE NOCASE))", expected: false },
  ];

  for (const { sql, expected } of cases) {
    it(`is ${expected} for a in \`${sql}\``, () => {
      const [t] = modelFromSql(sql).tables;
      expect(isRowidAlias(t as SchemaTable, t?.columns[0] as SchemaColumn)).toBe(expected);
    });
  }
});

describe("diffSchemaModels()", () => {
  const base = model([table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("a", "a TEXT")])]);

  it("is empty for the same schema", () => {
    const diff = diffSchemaModels(base, base);
    expect(schemaDiffIsEmpty(diff)).toBe(true);
    expect(diff.destructive).toEqual([]);
    expect(diff.refusals).toEqual([]);
    expect(diff.dataDependent).toEqual([]);
  });

  it("names each rebuild step whose success depends on the rows already there", () => {
    const id = column("id", "id INTEGER PRIMARY KEY", { pk: 1 });
    const rehearse = "rehearse it on `standby` first";
    const lines = (wanted: SchemaModel) => diffSchemaModels(base, wanted).dataDependent.map(formatDataDependentStep);

    expect(lines(model([table("t", [id, column("a", "a TEXT NOT NULL")])]))).toEqual([
      `t.a becomes NOT NULL — the rebuild copies existing rows as they are, so one holding NULL fails it; ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a TEXT NOT NULL DEFAULT ''", { defaultExpr: "''" })])]))).toEqual([
      `t.a becomes NOT NULL — the rebuild copies existing rows as they are, so one holding NULL fails it (the DEFAULT does not fill it in); ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a TEXT CHECK(length(a) < 9)")])]))).toEqual([
      `t.a gains CHECK(LENGTH(A) < 9) — every existing value must already satisfy it; ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a TEXT")], { constraints: ["CHECK(A <> '')"] })]))).toEqual([
      `t gains CHECK(A <> '') — every existing row must already satisfy it; ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a TEXT")], { strict: true })]))).toEqual([
      `t becomes STRICT — the rebuild converts each existing value its column's declared type can take, and fails on one it cannot; ${rehearse}`,
    ]);

    const strictBase = model([table("t", [id, column("a", "a TEXT")], { strict: true })]);
    const retyped = model([table("t", [id, column("a", "a INTEGER", { type: "INTEGER" })], { strict: true })]);
    expect(diffSchemaModels(strictBase, retyped).dataDependent.map(formatDataDependentStep)).toEqual([
      `t.a changes type from TEXT to INTEGER on a STRICT table — the rebuild converts each existing value that converts, so \`'007'\` under INTEGER becomes \`7\`, and fails on one that does not; ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a INTEGER", { type: "INTEGER" })])]))).toEqual([
      `t.a changes affinity from TEXT to INTEGER — the rebuild converts each existing value that affinity can take, so \`'007'\` under INTEGER becomes \`7\`; ${rehearse}`,
    ]);
    expect(lines(model([table("t", [id, column("a", "a VARCHAR(9)", { type: "VARCHAR(9)" })])]))).toEqual([]);
    expect(lines(model([table("t", [id, column("a", "a TEXT"), column("b", "b TEXT DEFAULT 'x'")])]))).toEqual([]);
    expect(lines(model([table("t", [id, column("b", "b TEXT"), column("a", "a TEXT")])]))).toEqual([]);
  });

  describe("names each row-dependent step by kind, on the desired table and column", () => {
    const id = column("id", "id INTEGER PRIMARY KEY", { pk: 1 });
    const steps = (from: SchemaModel, wanted: SchemaModel) => diffSchemaModels(from, wanted).dataDependent;

    const cases: { name: string; from: SchemaModel; wanted: SchemaModel; expected: unknown[] }[] = [
      {
        name: "not-null, spelled as the desired table and column spell themselves",
        from: base,
        wanted: model([table("T", [id, column("A", "A TEXT NOT NULL")])]),
        expected: [{ kind: "not-null", table: "T", column: "A", defaulted: false }],
      },
      {
        name: "not-null over a DEFAULT",
        from: base,
        wanted: model([table("t", [id, column("a", "a TEXT NOT NULL DEFAULT ''", { defaultExpr: "''" })])]),
        expected: [{ kind: "not-null", table: "t", column: "a", defaulted: true }],
      },
      {
        name: "column-check",
        from: base,
        wanted: model([table("t", [id, column("a", "a TEXT CHECK(length(a) < 9)")])]),
        expected: [{ kind: "column-check", table: "t", column: "a", check: "CHECK(LENGTH(A) < 9)" }],
      },
      {
        name: "table-check",
        from: base,
        wanted: model([table("t", [id, column("a", "a TEXT")], { constraints: ["CHECK(A <> '')"] })]),
        expected: [{ kind: "table-check", table: "t", column: null, check: "CHECK(A <> '')" }],
      },
      {
        name: "becomes-strict",
        from: base,
        wanted: model([table("t", [id, column("a", "a TEXT")], { strict: true })]),
        expected: [{ kind: "becomes-strict", table: "t", column: null }],
      },
      {
        name: "strict-type",
        from: model([table("t", [id, column("a", "a TEXT")], { strict: true })]),
        wanted: model([table("t", [id, column("a", "a INTEGER", { type: "INTEGER" })], { strict: true })]),
        expected: [{ kind: "strict-type", table: "t", column: "a", from: "TEXT", to: "INTEGER" }],
      },
      {
        name: "affinity, on a table that is not STRICT",
        from: base,
        wanted: model([table("t", [id, column("a", "a NUMERIC", { type: "NUMERIC" })])]),
        expected: [{ kind: "affinity", table: "t", column: "a", from: "TEXT", to: "NUMERIC" }],
      },
      {
        name: "every step one rebuild raises, in one list",
        from: base,
        wanted: model([table("t", [id, column("a", "a TEXT NOT NULL CHECK(a <> 'x')")], { strict: true })]),
        expected: [
          { kind: "not-null", table: "t", column: "a", defaulted: false },
          { kind: "column-check", table: "t", column: "a", check: "CHECK(A <> 'X')" },
          { kind: "becomes-strict", table: "t", column: null },
        ],
      },
    ];

    for (const { name, from, wanted, expected } of cases) {
      it(name, () => {
        expect(steps(from, wanted)).toEqual(expected);
      });
    }
  });

  describe("names a new key, reference or cross-column CHECK the rows already there may break", () => {
    const steps = (before: string, after: string) => diffSchemaModels(modelFromSql(before), modelFromSql(after)).dataDependent;
    const t = (a: string, more = "") => `CREATE TABLE t (id INTEGER PRIMARY KEY, a ${a}${more});`;
    const parent = "CREATE TABLE p (id INTEGER PRIMARY KEY, code TEXT UNIQUE);";
    const unique = (constraint: string, anew?: string) => ({ kind: "unique", table: "t", column: null, constraint, anew });
    const aliased = (name: string) => ({ kind: "becomes-rowid", table: "t", column: name });
    const recollated = (kind: string, from: string, to: string, check?: string) => ({ kind, table: "t", column: "a", from, to, check });
    const computed = (name: string, constraint: string) => ({ kind: "computed", table: "t", column: name, constraint });
    const reference = (parentName: string, from: string[], to: string[], anew?: string) => ({
      kind: "foreign-key",
      table: "t",
      column: null,
      from,
      parent: parentName,
      to,
      anew,
    });

    const INDEXES = `CREATE UNIQUE INDEX collated ON t (b COLLATE NOCASE);
      CREATE UNIQUE INDEX partial ON t (b) WHERE a IS NOT NULL;
      CREATE UNIQUE INDEX filtered ON t (a) WHERE b <> '';
      CREATE UNIQUE INDEX expression ON t (lower(b));
      CREATE UNIQUE INDEX b ON t (lower(a));`;

    const cases: [string, string, string, unknown[]][] = [
      ["a column made UNIQUE", t("TEXT"), t("TEXT UNIQUE"), [unique("UNIQUE (a)")]],
      ["a UNIQUE table constraint", t("TEXT, b TEXT"), t("TEXT, b TEXT, UNIQUE (b, a)"), [unique("UNIQUE (b, a)")]],
      ["a UNIQUE index", t("TEXT"), `${t("TEXT")}CREATE UNIQUE INDEX i ON t (lower(a));`, [unique("UNIQUE INDEX i")]],
      ["another PRIMARY KEY", t("INTEGER"), "CREATE TABLE t (id INTEGER, a INTEGER PRIMARY KEY);", [unique("PRIMARY KEY (a)"), aliased("a")]],
      ["a UNIQUE column added with a DEFAULT", t("TEXT"), t("TEXT", ", b TEXT DEFAULT 'x' UNIQUE"), [unique("UNIQUE (b)")]],
      ["a new REFERENCES", parent + t("INTEGER"), parent + t("INTEGER REFERENCES p"), [reference("p", ["a"], ["id"])]],
      [
        "a REFERENCES column added with a DEFAULT",
        parent + t("TEXT"),
        parent + t("TEXT", ", b INTEGER DEFAULT 1 REFERENCES p(id)"),
        [reference("p", ["b"], ["id"])],
      ],
      [
        "a coarser collation on a key",
        t("TEXT UNIQUE"),
        t("TEXT COLLATE NOCASE UNIQUE"),
        [{ kind: "key-collation", table: "t", column: "a", from: "BINARY", to: "NOCASE" }],
      ],
      [
        "a coarser collation under an unchanged UNIQUE index",
        `${t("TEXT")}CREATE UNIQUE INDEX i ON t (a);`,
        `${t("TEXT COLLATE RTRIM")}CREATE UNIQUE INDEX i ON t (a);`,
        [{ kind: "key-collation", table: "t", column: "a", from: "BINARY", to: "RTRIM" }],
      ],
      [
        "a finer collation on a referenced key",
        `CREATE TABLE p (code TEXT COLLATE NOCASE UNIQUE);${t("TEXT REFERENCES p(code)")}`,
        `CREATE TABLE p (code TEXT UNIQUE);${t("TEXT REFERENCES p(code)")}`,
        [{ kind: "key-collation", table: "p", column: "code", from: "NOCASE", to: "BINARY" }],
      ],
      [
        "an added column whose CHECK names another",
        t("INTEGER"),
        t("INTEGER", ", b TEXT CHECK (a > 0)"),
        [{ kind: "added-check", table: "t", column: "b", check: "CHECK(A > 0)" }],
      ],
      ["a UNIQUE column that declares no type", t(""), t("UNIQUE"), [unique("UNIQUE (a)")]],
      [
        "a UNIQUE column, spelled as the table spells it",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, Code TEXT);",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, Code TEXT UNIQUE);",
        [unique("UNIQUE (Code)")],
      ],
      [
        "a UNIQUE column whose values only a partial index held distinct",
        `${t("TEXT")}CREATE UNIQUE INDEX i ON t (a) WHERE a <> '';`,
        t("TEXT UNIQUE"),
        [unique("UNIQUE (a)")],
      ],
      [
        "a UNIQUE index over another expression",
        `${t("TEXT, b TEXT")}CREATE UNIQUE INDEX i ON t (a, lower(b));`,
        `${t("TEXT, b TEXT")}CREATE UNIQUE INDEX j ON t (a, upper(b));`,
        [unique("UNIQUE INDEX j")],
      ],
      [
        "a UNIQUE constraint whose first term compares under another collation",
        t("TEXT, b TEXT, UNIQUE (a, b)"),
        t("TEXT, b TEXT, UNIQUE (a COLLATE NOCASE, b)"),
        [unique("UNIQUE(A COLLATE NOCASE, B)")],
      ],
      [
        "a UNIQUE constraint that shares one column with a key that already held",
        t("TEXT, b TEXT, c TEXT, UNIQUE (a, b)"),
        t("TEXT, b TEXT, c TEXT, UNIQUE (a, c)"),
        [unique("UNIQUE (a, c)")],
      ],
      [
        "nothing for an unchanged UNIQUE constraint with a collation",
        t("TEXT, UNIQUE (a COLLATE NOCASE)"),
        t("TEXT, UNIQUE (a COLLATE NOCASE)"),
        [],
      ],
      [
        "nothing for an unchanged UNIQUE index over an expression",
        `${t("TEXT")}CREATE UNIQUE INDEX i ON t (lower(a));`,
        `${t("TEXT")}CREATE UNIQUE INDEX i ON t (lower(a));`,
        [],
      ],
      ["nothing for an index that is not UNIQUE", t("TEXT"), `${t("TEXT")}CREATE INDEX i ON t (a);`, []],
      [
        "a UNIQUE index on another table, for that table alone",
        parent + t("TEXT"),
        `${parent}${t("TEXT")}CREATE UNIQUE INDEX i ON p (lower(code));`,
        [{ kind: "unique", table: "p", column: null, constraint: "UNIQUE INDEX i" }],
      ],
      ["nothing for a key over a column that held and an added one every row holds NULL in", t("TEXT"), t("TEXT", ", b TEXT, UNIQUE (a, b)"), []],
      [
        "nothing for a composite REFERENCES with an added column every row holds NULL in",
        `CREATE TABLE p (x, y, PRIMARY KEY (x, y));${t("TEXT")}`,
        `CREATE TABLE p (x, y, PRIMARY KEY (x, y));${t("TEXT", ", b TEXT, FOREIGN KEY (a, b) REFERENCES p (x, y)")}`,
        [],
      ],
      ["nothing for an unchanged column whose CHECK names another", t("INTEGER, b TEXT CHECK (a > 0)"), t("INTEGER, b TEXT CHECK (a > 0)"), []],
      [
        "only NOT NULL for a column that keeps the CHECK it had",
        t("TEXT CHECK (length(a) < 9)"),
        t("TEXT NOT NULL CHECK (length(a) < 9)"),
        [{ kind: "not-null", table: "t", column: "a", defaulted: false }],
      ],
      [
        "a CHECK alone, not the clause written after it",
        t("TEXT"),
        t("TEXT CHECK (length(a) < 9) COLLATE BINARY"),
        [{ kind: "column-check", table: "t", column: "a", check: "CHECK(LENGTH(A) < 9)" }],
      ],
      ["nothing for a UNIQUE moved from the column to an index", t("TEXT UNIQUE"), `${t("TEXT")}CREATE UNIQUE INDEX i ON t (a);`, []],
      ["nothing for a key wider than one that already held", t("TEXT UNIQUE, b TEXT"), t("TEXT, b TEXT, UNIQUE (a, b)"), []],
      ["nothing for a key over an added column every row holds NULL in", t("TEXT"), t("TEXT", ", b TEXT UNIQUE"), []],
      ["nothing for an added nullable REFERENCES column", parent + t("TEXT"), parent + t("TEXT", ", b INTEGER REFERENCES p(id)"), []],
      ["nothing for REFERENCES p spelled REFERENCES p(id)", parent + t("INTEGER REFERENCES p"), parent + t("INTEGER REFERENCES P(id)"), []],
      ["nothing for a collation no key covers", t("TEXT"), t("TEXT COLLATE NOCASE"), []],
      ["nothing for a finer collation nothing references", t("TEXT COLLATE NOCASE UNIQUE"), t("TEXT UNIQUE"), []],
      ["nothing for an added column whose CHECK names it alone", t("INTEGER"), t("INTEGER", ", b TEXT CHECK (length(b) > 0)"), []],
      ["nothing for a UNIQUE index on a table the migration creates", "CREATE TABLE z (id);", `CREATE TABLE z (id);${t("TEXT UNIQUE")}`, []],
      [
        "a table CHECK under a name with a space in it",
        t("TEXT"),
        t("TEXT", `, CONSTRAINT "a b" CHECK (a <> '')`),
        [{ kind: "table-check", table: "t", column: null, check: `CONSTRAINT "A B" CHECK(A <> '')` }],
      ],
      [
        "a PRIMARY KEY under a name with a space in it, and no UNIQUE beside it",
        "CREATE TABLE t (id INTEGER, a TEXT);",
        'CREATE TABLE t (id INTEGER, a TEXT, CONSTRAINT "a b" PRIMARY KEY (a));',
        [unique("PRIMARY KEY (a)")],
      ],
      [
        "a CHECK that differs only past a parenthesis inside a string",
        t("TEXT CHECK (a <> ')')"),
        t("TEXT CHECK (a <> ')' AND length(a) < 3)"),
        [{ kind: "column-check", table: "t", column: "a", check: "CHECK(A <> ')' AND LENGTH(A) < 3)" }],
      ],
      ["nothing for a DEFAULT string that reads like a CHECK", t("TEXT"), t("TEXT DEFAULT 'CHECK (x)'"), []],
      [
        "a UNIQUE column beside a constraint that spells another as a string",
        t("TEXT, b TEXT, UNIQUE ('a')"),
        t("TEXT, b TEXT UNIQUE, UNIQUE ('a')"),
        [unique("UNIQUE (b)")],
      ],
      ["nothing for a key respelled from a string to a name", t("TEXT, UNIQUE ('a')"), t("TEXT, UNIQUE (a)"), []],
      ["NOT NULL on an ordinary column made generated", t("TEXT, b TEXT"), t("TEXT, b TEXT AS (lower(a)) NOT NULL"), [computed("b", "NOT NULL")]],
      [
        "NOT NULL and a CHECK the ordinary column already had, on one made generated",
        t("TEXT, b TEXT NOT NULL CHECK (b <> 'x')"),
        t("TEXT, b TEXT NOT NULL CHECK (b <> 'x') AS (lower(a))"),
        [computed("b", "NOT NULL"), computed("b", "CHECK(B <> 'x')")],
      ],
      [
        "both on an added generated column, whose CHECK names it alone",
        t("INTEGER"),
        t("INTEGER", ", b INTEGER AS (a) NOT NULL CHECK (b > 5)"),
        [computed("b", "NOT NULL"), computed("b", "CHECK(B > 5)")],
      ],
      [
        "both on a generated column whose expression changed",
        t("INTEGER, b INTEGER AS (a) NOT NULL CHECK (b > 5)"),
        t("INTEGER, b INTEGER AS (a + 1) NOT NULL CHECK (b > 5)"),
        [computed("b", "NOT NULL"), computed("b", "CHECK(B > 5)")],
      ],
      [
        "only what a generated column with its expression kept gains",
        t("INTEGER, b INTEGER AS (a) CHECK (b > 5)"),
        t("INTEGER, b INTEGER AS (a) NOT NULL CHECK (b > 5)"),
        [computed("b", "NOT NULL")],
      ],
      [
        "nothing for an unchanged generated column",
        t("INTEGER, b INTEGER AS (a) NOT NULL CHECK (b > 5)"),
        t("INTEGER, b INTEGER AS (a) NOT NULL CHECK (b > 5), c TEXT"),
        [],
      ],
      [
        "only what it gains before its expression, on a generated column whose type has a length",
        t("INTEGER, b VARCHAR(5) CHECK (b > 5) AS (a)"),
        t("INTEGER, b VARCHAR(5) NOT NULL CHECK (b > 5) AS (a)"),
        [computed("b", "NOT NULL")],
      ],
      [
        "NOT NULL on a generated column whose type has a length and whose expression changed",
        t("INTEGER, b VARCHAR(5) NOT NULL AS (a)"),
        t("INTEGER, b VARCHAR(5) NOT NULL AS (a + 1)"),
        [computed("b", "NOT NULL")],
      ],
      [
        "a composite key with one column whose value is computed anew",
        t("TEXT, b TEXT, UNIQUE (a, b)"),
        t("TEXT, b TEXT AS (lower(a)), UNIQUE (a, b)"),
        [unique("UNIQUE (a, b)", "t.b")],
      ],
      [
        "a composite reference with one column whose value is computed anew",
        `CREATE TABLE p (x, y, PRIMARY KEY (x, y));${t("TEXT, b TEXT, FOREIGN KEY (a, b) REFERENCES p (x, y)")}`,
        `CREATE TABLE p (x, y, PRIMARY KEY (x, y));${t("TEXT, b TEXT AS (lower(a)), FOREIGN KEY (a, b) REFERENCES p (x, y)")}`,
        [reference("p", ["a", "b"], ["x", "y"], "t.b")],
      ],
      ["nothing for a generated column that promises nothing", t("TEXT, b TEXT"), t("TEXT, b TEXT AS (lower(a))"), []],
      [
        "a key over a column whose value is computed anew",
        `${t("TEXT, b TEXT")}CREATE UNIQUE INDEX i ON t (b);`,
        `${t("TEXT, b TEXT AS (lower(a))")}CREATE UNIQUE INDEX i ON t (b);`,
        [unique("UNIQUE INDEX i", "t.b")],
      ],
      [
        "a reference from a column whose value is computed anew",
        parent + t("INTEGER, b INTEGER REFERENCES p(id)"),
        parent + t("INTEGER, b INTEGER REFERENCES p(id) AS (a)"),
        [reference("p", ["b"], ["id"], "t.b")],
      ],
      [
        "an unchanged UNIQUE under a collation, over a column whose value is computed anew",
        t("TEXT, b TEXT AS (a), UNIQUE (b COLLATE NOCASE)"),
        t("TEXT, b TEXT AS (trim(a)), UNIQUE (b COLLATE NOCASE)"),
        [unique("UNIQUE(B COLLATE NOCASE)", "t.b")],
      ],
      [
        "each unchanged unique index that reads a column whose value is computed anew, and no other",
        `${t("TEXT, b TEXT AS (a)")}${INDEXES}`,
        `${t("TEXT, b TEXT AS (trim(a))")}${INDEXES}`,
        ["collated", "expression", "filtered", "partial"].map((name) => unique(`UNIQUE INDEX ${name}`, "t.b")),
      ],
      [
        "an unchanged table CHECK that names a column whose value is computed anew, and not one that only spells it",
        t("INTEGER, b INTEGER AS (a), CONSTRAINT b CHECK (a <> 'B'), CONSTRAINT c CHECK (b > 0)"),
        t("INTEGER, b INTEGER AS (a - 5), CONSTRAINT b CHECK (a <> 'B'), CONSTRAINT c CHECK (b > 0)"),
        [computed("b", "CHECK(B > 0)")],
      ],
      [
        "an unchanged CHECK of an ordinary and of a generated column that names a column whose value is computed anew",
        t("INTEGER, b INTEGER AS (a), c INTEGER CHECK (b > 0), d INTEGER AS (c) CHECK (b > 1)"),
        t("INTEGER, b INTEGER AS (a - 5), c INTEGER CHECK (b > 0), d INTEGER AS (c) CHECK (b > 1)"),
        [computed("b", "CHECK(B > 0)"), computed("b", "CHECK(B > 1)")],
      ],
      [
        "an unchanged generated column that reads, through one declared after it, a column whose value is computed anew",
        t("INTEGER, b INTEGER AS (c) NOT NULL CHECK (b > 0), c INTEGER AS (d), d INTEGER AS (a)"),
        t("INTEGER, b INTEGER AS (c) NOT NULL CHECK (b > 0), c INTEGER AS (d), d INTEGER AS (a - 5)"),
        [computed("b", "NOT NULL"), computed("b", "CHECK(B > 0)")],
      ],
      [
        "each ANY column of a table that stops being STRICT, which then takes numbers out of text",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, a ANY UNIQUE, b INTEGER, c TEXT, d BLOB, e ANY AS (c) UNIQUE) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, a ANY UNIQUE, b INTEGER, c TEXT, d BLOB, e ANY AS (c) UNIQUE);",
        [{ kind: "affinity", table: "t", column: "a", from: "BLOB", to: "NUMERIC" }, unique("UNIQUE (e)", "t.e")],
      ],
      [
        "nothing for an ANY column that becomes BLOB as its table stops being STRICT, since neither converts",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, a ANY UNIQUE) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, a BLOB UNIQUE);",
        [],
      ],
      ...(
        [
          ["INTEGER AS (a)", ["STRICT INTEGER"]],
          ["INTEGER AS (a) NOT NULL", ["STRICT INTEGER", "NOT NULL"]],
          ["BLOB AS (c)", ["STRICT BLOB"]],
          ["TEXT AS (a)", ["STRICT TEXT"]],
          ["TEXT AS (d)", ["STRICT TEXT"]],
          ["TEXT AS (unhex(c))", ["STRICT TEXT"]],
          ["TEXT AS (CAST(c AS BLOB))", ["STRICT TEXT"]],
          ["TEXT AS (coalesce(c, x'00'))", ["STRICT TEXT"]],
          ["TEXT AS (jsonb(c))", ["STRICT TEXT"]],
          ["TEXT AS (lower(c))", []],
          ["ANY AS (a)", []],
        ] as const
      ).map(([added, constraints]): [string, string, string, unknown[]] => [
        `the type of an added ${added} column on a STRICT table where its value may not be of it`,
        "CREATE TABLE t (a ANY, c TEXT, d BLOB) STRICT;",
        `CREATE TABLE t (a ANY, c TEXT, d BLOB, g ${added}) STRICT;`,
        constraints.map((constraint) => computed("g", constraint)),
      ]),
      [
        "the type of a generated column that was ANY on a STRICT table, and none of one only respelled",
        "CREATE TABLE t (a ANY, g ANY AS (a), h INT AS (a)) STRICT;",
        "CREATE TABLE t (a ANY, g BLOB AS (a), h INTEGER AS (a)) STRICT;",
        [computed("g", "STRICT BLOB")],
      ],
      [
        "no type of a generated column that is unchanged, or whose table is not STRICT, stops being it or only becomes it, which has a step of its own",
        "CREATE TABLE t (a ANY, g INTEGER AS (a)) STRICT;CREATE TABLE u (a TEXT) STRICT;CREATE TABLE v (a TEXT);",
        "CREATE TABLE t (a ANY, g INTEGER AS (a), h TEXT) STRICT;CREATE TABLE u (a TEXT, g INTEGER AS (a));CREATE TABLE v (a TEXT, g INTEGER AS (a)) STRICT;",
        [{ kind: "becomes-strict", table: "v", column: null }],
      ],
      [
        "a generated column whose type takes another affinity, and not one whose type is respelled",
        t("TEXT, b TEXT AS (a) CHECK (b > 5), c VARCHAR(5) AS (a) CHECK (c > 5)"),
        t("TEXT, b INTEGER AS (a) CHECK (b > 5), c VARCHAR(6) AS (a) CHECK (c > 5)"),
        [computed("b", "CHECK(B > 5)")],
      ],
      [
        "an unchanged reference to a key whose value is computed anew",
        `CREATE TABLE p (x TEXT, k TEXT AS (x) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
        [{ ...unique("UNIQUE (k)", "p.k"), table: "p" }, reference("p", ["a"], ["k"], "p.k")],
      ],
      [
        "an unchanged reference to a composite key with one column whose value is computed anew",
        `CREATE TABLE p (x TEXT, k TEXT AS (x), UNIQUE (x, k));${t("TEXT, b TEXT, FOREIGN KEY (a, b) REFERENCES p (x, k)")}`,
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)), UNIQUE (x, k));${t("TEXT, b TEXT, FOREIGN KEY (a, b) REFERENCES p (x, k)")}`,
        [{ ...unique("UNIQUE (x, k)", "p.k"), table: "p" }, reference("p", ["a", "b"], ["x", "k"], "p.k")],
      ],
      [
        "a reference once where both its ends are computed anew",
        `CREATE TABLE p (x TEXT, k TEXT AS (x) UNIQUE);${t("TEXT, b TEXT AS (a) REFERENCES p(k)")}`,
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)) UNIQUE);${t("TEXT, b TEXT AS (trim(a)) REFERENCES p(k)")}`,
        [{ ...unique("UNIQUE (k)", "p.k"), table: "p" }, reference("p", ["b"], ["k"], "t.b")],
      ],
      [
        "no reference to a key computed anew from a table the migration creates",
        "CREATE TABLE p (x TEXT, k TEXT AS (x) UNIQUE);",
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
        [{ ...unique("UNIQUE (k)", "p.k"), table: "p" }],
      ],
      [
        "a new key over a column computed anew as gained, though a narrower one stood",
        t("TEXT, b TEXT AS (a) UNIQUE"),
        t("TEXT, b TEXT AS (trim(a)), UNIQUE (b, a)"),
        [unique("UNIQUE (b, a)")],
      ],
      [
        "an index of the same name over other terms as gained",
        `${t("TEXT, b TEXT AS (a)")}CREATE UNIQUE INDEX i ON t (lower(b));`,
        `${t("TEXT, b TEXT AS (trim(a))")}CREATE UNIQUE INDEX i ON t (upper(b));`,
        [unique("UNIQUE INDEX i")],
      ],
      [
        "one step for the CHECK of an added generated column that names another column",
        t("INTEGER"),
        t("INTEGER", ", b INTEGER AS (a) CHECK (b > a)"),
        [computed("b", "CHECK(B > A)")],
      ],
      [
        "nothing for an added column under a collation and a key, which every row holds NULL in",
        t("TEXT"),
        t("TEXT", ", b TEXT COLLATE NOCASE UNIQUE"),
        [],
      ],
      [
        "a NOT NULL on the column that gains it, not on one that had it",
        t("TEXT NOT NULL, b TEXT"),
        t("TEXT NOT NULL, b TEXT NOT NULL"),
        [{ kind: "not-null", table: "t", column: "b", defaulted: false }],
      ],
      [
        "a unique index under a coarser collation than the key that stood",
        t("TEXT UNIQUE"),
        `${t("TEXT UNIQUE")}CREATE UNIQUE INDEX i ON t (a COLLATE NOCASE);`,
        [unique("UNIQUE INDEX i")],
      ],
      ["a key over an added generated column, which fills every row", t("TEXT"), t("TEXT", ", b TEXT AS (a) UNIQUE"), [unique("UNIQUE (b)")]],
      [
        "a new reference to a key computed anew once, as new",
        `CREATE TABLE p (x TEXT, k TEXT AS (x) UNIQUE);${t("TEXT")}`,
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
        [{ ...unique("UNIQUE (k)", "p.k"), table: "p" }, reference("p", ["a"], ["k"])],
      ],
      [
        "a composite reference once where its key and one of its own columns are computed anew",
        `CREATE TABLE p (x TEXT, k TEXT AS (x), UNIQUE (x, k));${t("TEXT, b TEXT AS (a), FOREIGN KEY (a, b) REFERENCES p (x, k)")}`,
        `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)), UNIQUE (x, k));${t("TEXT, b TEXT AS (trim(a)), FOREIGN KEY (a, b) REFERENCES p (x, k)")}`,
        [{ ...unique("UNIQUE (x, k)", "p.k"), table: "p" }, reference("p", ["a", "b"], ["x", "k"], "t.b")],
      ],
      [
        "a finer collation on a plain key that a partial index's condition reads as well",
        `${t("TEXT COLLATE NOCASE UNIQUE, b TEXT")}CREATE UNIQUE INDEX i ON t (b) WHERE a <> 'x';`,
        `${t("TEXT UNIQUE, b TEXT")}CREATE UNIQUE INDEX i ON t (b) WHERE a <> 'x';`,
        [recollated("key-collation", "NOCASE", "BINARY")],
      ],
      [
        "a PRIMARY KEY that takes a coarser collation of its own",
        "CREATE TABLE t (a TEXT, b TEXT, PRIMARY KEY (a));",
        "CREATE TABLE t (a TEXT, b TEXT, PRIMARY KEY (a COLLATE NOCASE));",
        [unique("PRIMARY KEY(A COLLATE NOCASE)")],
      ],
      [
        "a PRIMARY KEY that takes one, from the column's own",
        "CREATE TABLE t (a TEXT PRIMARY KEY);",
        "CREATE TABLE t (a TEXT, PRIMARY KEY (a COLLATE NOCASE));",
        [unique("PRIMARY KEY(A COLLATE NOCASE)")],
      ],
      [
        "nothing for a PRIMARY KEY moved from its column to the table",
        "CREATE TABLE t (a TEXT PRIMARY KEY);",
        "CREATE TABLE t (a TEXT, PRIMARY KEY (a));",
        [],
      ],
      [
        "a UNIQUE beside a PRIMARY KEY under a finer collation of its own",
        "CREATE TABLE t (b TEXT COLLATE NOCASE, PRIMARY KEY (b COLLATE BINARY));",
        "CREATE TABLE t (b TEXT COLLATE NOCASE, PRIMARY KEY (b COLLATE BINARY), UNIQUE (b));",
        [unique("UNIQUE (b)")],
      ],
      ...(
        [
          ["UNIQUE", "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT UNIQUE);", "UNIQUE (b)"],
          ["unique index", "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);CREATE UNIQUE INDEX i ON t (b);", "UNIQUE INDEX i"],
          ["PRIMARY KEY", "CREATE TABLE t (id INTEGER, b TEXT PRIMARY KEY);", "PRIMARY KEY (b)"],
        ] as const
      ).map(([kind, after, constraint]): [string, string, string, unknown[]] => [
        `a ${kind} where the table's PRIMARY KEY said AUTOINCREMENT`,
        "CREATE TABLE t (id INTEGER, b TEXT, PRIMARY KEY (id AUTOINCREMENT));",
        after,
        [unique(constraint)],
      ]),
      [
        "nothing for a collation on a rowid alias, whose keys are integers",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INTEGER, b TEXT, PRIMARY KEY (id COLLATE NOCASE));",
        [],
      ],
      [
        "nothing for a rowid alias whose column takes a collation",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INTEGER COLLATE NOCASE PRIMARY KEY, b TEXT);",
        [],
      ],
      [
        "nothing for one whose own clause names another collation",
        "CREATE TABLE t (id INTEGER, b TEXT, PRIMARY KEY (id COLLATE BINARY));",
        "CREATE TABLE t (id INTEGER COLLATE NOCASE, b TEXT, PRIMARY KEY (id COLLATE BINARY));",
        [],
      ],
      [
        "nothing for a rowid alias that becomes an ordinary key under a collation, as it held integers",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INT COLLATE NOCASE PRIMARY KEY, b TEXT);",
        [],
      ],
      [
        "nothing for a key that holds a rowid alias under any collation, and one for a key that only reads it",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT, UNIQUE (id COLLATE NOCASE));CREATE UNIQUE INDEX i ON t (b, id COLLATE RTRIM);CREATE UNIQUE INDEX j ON t (b) WHERE id > 1;",
        [unique("UNIQUE INDEX j")],
      ],
      ...["", " COLLATE NOCASE"].map((collation): [string, string, string, unknown[]] => [
        `an INT PRIMARY KEY that becomes INTEGER${collation} PRIMARY KEY, whose rows may hold no integer`,
        "CREATE TABLE t (id INT PRIMARY KEY, b TEXT);",
        `CREATE TABLE t (id INTEGER${collation} PRIMARY KEY, b TEXT);`,
        [aliased("id")],
      ]),
      [
        "nothing for a NOT NULL one on a table that was STRICT, which held integers alone",
        "CREATE TABLE t (id INTEGER NOT NULL UNIQUE, b TEXT) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT) STRICT;",
        [],
      ],
      [
        "nothing for a STRICT INT PRIMARY KEY, which held no NULL",
        "CREATE TABLE t (id INT PRIMARY KEY, b TEXT) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        [],
      ],
      [
        "one that was NOT NULL on a table not STRICT, which could hold text",
        "CREATE TABLE t (id INTEGER NOT NULL UNIQUE, b TEXT);",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        [aliased("id")],
      ],
      [
        "nothing for an added rowid alias, whose DEFAULT SQLite leaves unused",
        "CREATE TABLE t (b TEXT);",
        "CREATE TABLE t (b TEXT, id INTEGER PRIMARY KEY DEFAULT 5);",
        [],
      ],
      [
        "one on a STRICT table that could hold NULL, which takes a number another row may hold",
        "CREATE TABLE t (id INTEGER UNIQUE, b TEXT) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT) STRICT;",
        [aliased("id")],
      ],
      [
        "one whose key named it twice, which is no alias",
        "CREATE TABLE t (id INTEGER, b TEXT, PRIMARY KEY (id, id));",
        "CREATE TABLE t (id INTEGER, b TEXT, PRIMARY KEY (id));",
        [aliased("id")],
      ],
      [
        "one on a STRICT table whose column held another type",
        "CREATE TABLE t (id ANY PRIMARY KEY, b TEXT) STRICT;",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT) STRICT;",
        [{ kind: "strict-type", table: "t", column: "id", from: "ANY", to: "INTEGER" }, aliased("id")],
      ],
      [
        "the rowid alias moved to another column",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, a INTEGER UNIQUE);",
        "CREATE TABLE t (id INTEGER, a INTEGER PRIMARY KEY);",
        [aliased("a")],
      ],
      [
        "a key over a rowid alias made generated, whose value is computed anew",
        "CREATE TABLE t (id INTEGER PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INTEGER AS (length(b)) UNIQUE, b TEXT);",
        [unique("UNIQUE (id)")],
      ],
      [
        "a collation on an INT PRIMARY KEY, which is no rowid alias, and a key that takes one over it",
        "CREATE TABLE t (id INT PRIMARY KEY, b TEXT);",
        "CREATE TABLE t (id INT COLLATE NOCASE PRIMARY KEY, b TEXT, UNIQUE (id COLLATE RTRIM));",
        [unique("UNIQUE(ID COLLATE RTRIM)"), { ...recollated("key-collation", "BINARY", "NOCASE"), column: "id" }],
      ],
      [
        "nothing for an added rowid alias under a collation",
        "CREATE TABLE t (b TEXT);",
        "CREATE TABLE t (b TEXT, id INTEGER, PRIMARY KEY (id COLLATE NOCASE));",
        [],
      ],
      ["a key whose term stands in parentheses, by its column", t("TEXT"), t("TEXT, UNIQUE ((a))"), [unique("UNIQUE (a)")]],
      [
        "a new key beside one whose term stands in parentheses",
        t("TEXT, b TEXT, UNIQUE ((a))"),
        t("TEXT, b TEXT UNIQUE, UNIQUE ((a))"),
        [unique("UNIQUE (b)")],
      ],
      [
        "an unchanged key under a collation of its own, over a column in parentheses whose value is computed anew",
        t("TEXT, b TEXT AS (a), UNIQUE ((b) COLLATE NOCASE)"),
        t("TEXT, b TEXT AS (trim(a)), UNIQUE ((b) COLLATE NOCASE)"),
        [unique("UNIQUE((B) COLLATE NOCASE)", "t.b")],
      ],
      [
        "an unchanged column CHECK under a coarser collation",
        t("TEXT CHECK (a <> 'X')"),
        t("TEXT COLLATE NOCASE CHECK (a <> 'X')"),
        [recollated("check-collation", "BINARY", "NOCASE", "CHECK(A <> 'X')")],
      ],
      [
        "an unchanged table CHECK under a finer collation, and not one that reads another column",
        t("TEXT COLLATE NOCASE, b TEXT, CHECK (a = 'x'), CHECK (b = 'x')"),
        t("TEXT, b TEXT, CHECK (a = 'x'), CHECK (b = 'x')"),
        [recollated("check-collation", "NOCASE", "BINARY", "CHECK(A = 'x')")],
      ],
      [
        "a CHECK on a generated column that compares one whose collation changed",
        t("TEXT, b INTEGER AS (a = 'X') CHECK (b = 0)"),
        t("TEXT COLLATE NOCASE, b INTEGER AS (a = 'X') CHECK (b = 0)"),
        [computed("b", "CHECK(B = 0)")],
      ],
      [
        "a finer collation in an unchanged partial index's condition",
        `${t("TEXT COLLATE NOCASE, b TEXT")}CREATE UNIQUE INDEX i ON t (b) WHERE a <> 'x';`,
        `${t("TEXT, b TEXT")}CREATE UNIQUE INDEX i ON t (b) WHERE a <> 'x';`,
        [recollated("key-collation", "NOCASE", "BINARY")],
      ],
    ];
    for (const [name, before, after, expected] of cases) {
      it(name, () => {
        expect<unknown>(steps(before, after)).toEqual(expected);
      });
    }

    const RECOLLATED = { from: "BINARY", to: "NOCASE" };
    const keyed = (from: string, to: string, more: string) => steps(`${t(`TEXT${from}, b TEXT`)}${more}`, `${t(`TEXT${to}, b TEXT`)}${more}`);
    const NOCASE = " COLLATE NOCASE";

    it("names a changed collation under a key that compares the column by it, and under no other", () => {
      const coarser = (index: string) => keyed("", NOCASE, `CREATE UNIQUE INDEX i ON t ${index};`);
      const finer = (index: string) => keyed(NOCASE, "", `CREATE UNIQUE INDEX i ON t ${index};`);
      const named = (from: string, to: string) => [{ kind: "key-collation", table: "t", column: "a", from, to }];
      const [toNocase, toBinary] = [named("BINARY", "NOCASE"), named("NOCASE", "BINARY")];

      for (const index of [
        "((a))",
        "(b, (a))",
        "(((a)) DESC)",
        "(('a'))",
        "(a) WHERE b IS NULL",
        "(b COLLATE NOCASE, a DESC)",
        "(b) WHERE a = 'x'",
        "(a = 'x')",
      ])
        expect({ index, steps: coarser(index) }).toEqual({ index, steps: toNocase } as never);
      for (const index of ["(b) WHERE a = 'x'", "(a = 'x')"]) expect({ index, steps: finer(index) }).toEqual({ index, steps: toBinary } as never);
      for (const index of [
        "(+a)",
        "(a || 'y')",
        "(CAST(a AS TEXT))",
        "((a) COLLATE NOCASE)",
        "((a COLLATE BINARY) DESC)",
        "(a COLLATE NOCASE)",
        "(a COLLATE BINARY)",
        "(lower(a))",
        "(b) WHERE a IS NOT NULL",
      ])
        expect({ index, steps: coarser(index) }).toEqual({ index, steps: [] });
      for (const index of ["(a) WHERE b IS NULL", "(b COLLATE NOCASE, a)"]) expect({ index, steps: finer(index) }).toEqual({ index, steps: [] });

      const constraint = (terms: string) => steps(t(`TEXT, b TEXT, UNIQUE (${terms})`), t(`TEXT COLLATE NOCASE, b TEXT, UNIQUE (${terms})`));
      expect([
        constraint("a COLLATE NOCASE"),
        constraint("b COLLATE NOCASE, a"),
        constraint("b COLLATE NOCASE, 'a'"),
        constraint("(a)"),
        constraint("b, (a)"),
      ]).toEqual([[], toNocase, toNocase, toNocase, toNocase] as never);
    });

    it("names a changed collation under a PRIMARY KEY by the same rule", () => {
      const under = (primary: string) =>
        steps(`CREATE TABLE t (a TEXT, b TEXT, ${primary});`, `CREATE TABLE t (a TEXT COLLATE NOCASE, b TEXT, ${primary});`);
      const named = recollated("key-collation", "BINARY", "NOCASE");
      for (const primary of ["PRIMARY KEY (a)", "PRIMARY KEY ((a))", 'CONSTRAINT "a b" PRIMARY KEY (b, a)', "PRIMARY KEY (b COLLATE NOCASE, a)"])
        expect({ primary, steps: under(primary) }).toEqual({ primary, steps: [named] } as never);
      for (const primary of ["PRIMARY KEY (a COLLATE BINARY)", "PRIMARY KEY (a COLLATE NOCASE)", "PRIMARY KEY (b)"])
        expect({ primary, steps: under(primary) }).toEqual({ primary, steps: [] });
    });

    it("names a changed collation wherever the column stands in a comparison, whichever operand's SQLite compares by", () => {
      const comparing = [
        "a = 'X'",
        "(a) <> 'X'",
        "+a = 'X'",
        "a IN ('X')",
        "a BETWEEN 'W' AND 'Y'",
        "CASE a WHEN 'X' THEN 0 ELSE 1 END",
        "a IS 'X'",
      ];
      comparing.push(
        "nullif(a, 'X') IS NULL",
        "min(a, 'X') IS NULL",
        "max(b, a) IS NULL",
        "CAST(a AS TEXT) = 'X'",
        "b = 'y' AND (a = 'X')",
        "'X' IS NOT DISTINCT FROM (a)",
      );
      comparing.push("nullif(length(b), a) IS NULL", "iif(b = a, 1, 2)", "a IS NOT 'X'");
      const blind = ["lower(a) = 'x'", "instr(b, a) = 0", "substr(a, 1) = 'X'", "a || '' = 'X'", "'' || a = 'X'", "a IS NULL", "a IS NOT NULL"];
      blind.push(
        "a NOT NULL",
        "a NOTNULL",
        "a ISNULL",
        "a LIKE 'X'",
        "a NOT LIKE 'X'",
        "a GLOB 'X'",
        "a NOT GLOB 'X'",
        "a COLLATE BINARY = 'X'",
        "b = 'X'",
        "a || b",
      );
      const check = (expression: string) =>
        steps(t(`TEXT, b TEXT, CHECK (${expression})`), t(`TEXT COLLATE NOCASE, b TEXT, CHECK (${expression})`));
      const generated = (expression: string) =>
        steps(t(`TEXT, b TEXT, g AS (${expression}) NOT NULL`), t(`TEXT COLLATE NOCASE, b TEXT, g AS (${expression}) NOT NULL`));

      for (const expression of comparing) {
        expect({ expression, check: check(expression) }).toMatchObject({
          expression,
          check: [{ kind: "check-collation", column: "a", ...RECOLLATED }],
        });
        expect({ expression, generated: generated(expression) }).toEqual({ expression, generated: [computed("g", "NOT NULL")] } as never);
      }
      for (const expression of [...blind, ...blind.map((alone) => `(${alone}) AND b = 'y'`), "a", "(a)"]) {
        expect({ expression, check: check(expression), generated: generated(expression) }).toEqual({ expression, check: [], generated: [] });
      }
    });

    it("refuses no column that can be added, and drops none whose generated expression changed", () => {
      const change = (after: string) => {
        const { refusals, destructive } = diffSchemaModels(modelFromSql(t("TEXT, b TEXT AS (a)")), modelFromSql(after));
        return { refusals, destructive };
      };
      const none = { refusals: [], destructive: [] };
      expect(change(t("TEXT, b TEXT AS (trim(a)), c TEXT, d TEXT AS (a) NOT NULL"))).toEqual(none);
      expect(change(t("TEXT, b TEXT")).refusals).toEqual([]);
    });

    it("prints each as the line compose warns with", () => {
      const rehearse = "rehearse it on `standby` first";
      const lines = [
        ...steps(t("TEXT"), t("TEXT UNIQUE")),
        ...steps(parent + t("INTEGER"), parent + t("INTEGER REFERENCES p")),
        ...steps(t("TEXT UNIQUE"), t("TEXT COLLATE NOCASE UNIQUE")),
        ...steps(t("INTEGER"), t("INTEGER", ", b TEXT CHECK (a > 0)")),
        ...steps(t("TEXT, b TEXT"), t("TEXT, b TEXT AS (lower(a)) NOT NULL")),
        ...steps(t("TEXT, b TEXT AS (a) UNIQUE"), t("TEXT, b TEXT AS (lower(a)) UNIQUE")),
        ...steps(`${t("TEXT, b TEXT AS (a)")}CREATE UNIQUE INDEX i ON t (b);`, `${t("TEXT, b TEXT AS (lower(a))")}CREATE UNIQUE INDEX i ON t (b);`),
        ...steps(
          `CREATE TABLE p (x TEXT, k TEXT AS (x) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
          `CREATE TABLE p (x TEXT, k TEXT AS (trim(x)) UNIQUE);${t("TEXT REFERENCES p(k)")}`,
        ),
        ...steps(t("TEXT CHECK (a <> 'X')"), t("TEXT COLLATE NOCASE CHECK (a <> 'X')")),
        ...steps("CREATE TABLE t (id INT PRIMARY KEY);", "CREATE TABLE t (id INTEGER PRIMARY KEY);"),
      ].map(formatDataDependentStep);
      expect(lines).toEqual([
        `t gains UNIQUE (a) — two existing rows that hold the same key fail it; ${rehearse}`,
        `t (a) now references p (id) — an existing value with no row there fails it; ${rehearse}`,
        `t.a changes collation from BINARY to NOCASE under a key — existing values that satisfied the key may not under NOCASE; ${rehearse}`,
        `t.b is added with CHECK(A > 0) — every existing row must already satisfy it; ${rehearse}`,
        `t.b is generated under NOT NULL — the value it computes for every existing row must satisfy it; ${rehearse}`,
        `t keeps UNIQUE (b), and t.b under it is computed anew — two existing rows that come to hold the same key fail it; ${rehearse}`,
        `t keeps UNIQUE INDEX i, and t.b under it is computed anew — two existing rows that come to hold the same key fail it; ${rehearse}`,
        `p keeps UNIQUE (k), and p.k under it is computed anew — two existing rows that come to hold the same key fail it; ${rehearse}`,
        `t (a) still references p (k), and p.k is computed anew — an existing value left with no row there fails it; ${rehearse}`,
        `t.a changes collation from BINARY to NOCASE under CHECK(A <> 'X') — an existing value that satisfied it may not under NOCASE; ${rehearse}`,
        `t.id becomes INTEGER PRIMARY KEY, which holds integers alone — an existing value that is not one fails the copy, and a NULL takes a number another row may hold; ${rehearse}`,
      ]);
    });
  });

  it("is empty when only a table's identifier case changed, which SQLite resolves as the same name", () => {
    const renamed = model([table("T", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("a", "a TEXT")])]);
    const diff = diffSchemaModels(base, renamed);

    expect(schemaDiffIsEmpty(diff)).toBe(true);
    expect(diff.destructive).toEqual([]);
  });

  it("is empty when only a column's identifier case changed, rather than dropping and adding it", () => {
    const renamed = model([table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("A", "A TEXT")])]);
    const diff = diffSchemaModels(base, renamed);

    expect(diff.tables).toEqual([]);
    expect(diff.destructive).toEqual([]);
  });

  it("is empty when only an index, trigger or view's identifier case changed", () => {
    const objects = (name: string) => ({
      indexes: [{ name: `idx_${name}`, table: "t", columns: ["a"], unique: false, partial: false, sql: "", normalized: "INDEX" }],
      triggers: [{ name: `trg_${name}`, table: "t", sql: "", normalized: "TRIGGER" }],
      views: [{ name: `v_${name}`, sql: "", normalized: "VIEW" }],
    });
    const tables = [...base.tables];
    const diff = diffSchemaModels(model(tables, objects("x")), model(tables, objects("X")));

    expect(schemaDiffIsEmpty(diff)).toBe(true);
  });

  it("creates and drops tables, and counts a drop as destructive", () => {
    const diff = diffSchemaModels(base, model([table("u", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 })])]));
    expect(diff.tables).toEqual([
      { kind: "create", name: "u" },
      { kind: "drop", name: "t" },
    ]);
    expect(diff.destructive).toEqual(["t: drops the table"]);
    expect(diff.dropDependents).toEqual([]);
    expect(describeSchemaDiff(diff)).toEqual(["create table u", "drop table t"]);
  });

  describe("dropping a table other tables reference", () => {
    const id = column("id", "id INTEGER PRIMARY KEY", { pk: 1 });
    const references = (parent: string) => [{ table: parent, from: ["parent_id"], to: ["id"], onUpdate: "NO ACTION", onDelete: "CASCADE" }];
    const parent = table("parent", [id]);
    const child = table("child", [id, column("parent_id", "parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE")], {
      foreignKeys: references("parent"),
    });
    const other = table("other", [id, column("parent_id", "parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE")], {
      foreignKeys: references("parent"),
    });
    const freed = table("child", [id, column("parent_id", "parent_id INTEGER")]);
    const otherFreed = table("other", [id, column("parent_id", "parent_id INTEGER")]);

    it("names each child in the destructive line and returns it as a drop dependent, so it is rebuilt before the drop", () => {
      const diff = diffSchemaModels(model([parent, child]), model([freed]));
      expect(diff.refusals).toEqual([]);
      expect(diff.dropDependents).toEqual(["child"]);
      expect(diff.destructive).toEqual(["parent: drops the table; child references it and is rebuilt first"]);
      expect(diffSchemaModels(model([parent, child, other]), model([freed, otherFreed])).destructive).toEqual([
        "parent: drops the table; child, other reference it and are rebuilt first",
      ]);
    });

    it("counts a child as a dependent when only one of its references points at the dropped table", () => {
      const kept = table("kept", [id]);
      const both = table("child", [...child.columns, column("kept_id", "kept_id INTEGER REFERENCES kept(id)")], {
        foreignKeys: [...references("parent"), { ...references("kept")[0], from: ["kept_id"] } as SchemaTable["foreignKeys"][number]],
      });
      expect(diffSchemaModels(model([parent, kept, both]), model([kept, freed])).dropDependents).toEqual(["child"]);
    });

    it("refuses a desired model whose child still references the dropped table", () => {
      const diff = diffSchemaModels(model([parent, child]), model([child]));
      expect(diff.refusals).toEqual(["child references parent, which is dropped — remove the REFERENCES first"]);
    });

    it("counts no dependent when the child is dropped alongside its parent", () => {
      const diff = diffSchemaModels(model([parent, child]), model([]));
      expect(diff.dropDependents).toEqual([]);
      expect(diff.destructive).toEqual(["parent: drops the table", "child: drops the table"]);
    });

    it("matches the child's REFERENCES against the dropped name without regard to case", () => {
      const shouting = table("Child", [id, column("parent_id", "parent_id INTEGER REFERENCES PARENT(id)")], { foreignKeys: references("PARENT") });
      const diff = diffSchemaModels(model([parent, shouting]), model([{ ...freed, name: "Child" }]));
      expect(diff.dropDependents).toEqual(["Child"]);
    });
  });

  it("alters in place when every added column is addable and sits after the existing ones", () => {
    const wanted = model([
      table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("a", "a TEXT"), column("b", "b TEXT DEFAULT 'x'")]),
    ]);
    const diff = diffSchemaModels(base, wanted);
    expect(diff.tables).toEqual([{ kind: "alter", name: "t", added: [column("b", "b TEXT DEFAULT 'x'")], dropped: [] }]);
    expect(describeSchemaDiff(diff)).toEqual(["add column t.b"]);
  });

  it("rebuilds with a named reason when a column changed, moved, was constrained, or the options changed", () => {
    const changed = model([table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("a", "a TEXT NOT NULL DEFAULT ''")])]);
    const rebuilt = diffSchemaModels(base, changed);
    expect(rebuilt.tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["column-changed"], dropped: [] }]);
    expect(describeSchemaDiff(rebuilt)).toEqual(["rebuild table t (column-changed)"]);

    const moved = model([table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("b", "b TEXT"), column("a", "a TEXT")])]);
    expect(diffSchemaModels(base, moved).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["reordered"], dropped: [] }]);

    const constrained = model([table("t", base.tables[0]?.columns as SchemaColumn[], { constraints: ["UNIQUE(A)"] })]);
    expect(diffSchemaModels(base, constrained).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["constraints-changed"], dropped: [] }]);

    const strict = model([table("t", base.tables[0]?.columns as SchemaColumn[], { strict: true })]);
    expect(diffSchemaModels(base, strict).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["options-changed"], dropped: [] }]);

    const rowidless = model([table("t", base.tables[0]?.columns as SchemaColumn[], { withoutRowid: true })]);
    expect(diffSchemaModels(base, rowidless).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["options-changed"], dropped: [] }]);

    const unique = model([table("t", [...(base.tables[0] as SchemaTable).columns, column("c", "c TEXT UNIQUE")])]);
    expect(diffSchemaModels(base, unique).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["add-column-unsupported"], dropped: [] }]);
  });

  it("rebuilds a table whose columns only changed places", () => {
    const wanted = model([table("t", [...(base.tables[0] as SchemaTable).columns].reverse())]);
    expect(diffSchemaModels(base, wanted).tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["reordered"], dropped: [] }]);
  });

  it("rebuilds rather than DROP COLUMN when SQLite would refuse the drop, and counts the drop as destructive", () => {
    const wanted = model([table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 })])]);
    const withIndex = {
      ...base,
      indexes: [
        {
          name: "t_a",
          table: "t",
          unique: false,
          partial: false,
          columns: ["a"],
          sql: "CREATE INDEX t_a ON t (a)",
          normalized: "CREATE INDEX T_A ON T(A)",
        },
      ],
    };
    const diff = diffSchemaModels(withIndex, wanted);
    expect(diff.tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["drop-column-unsupported"], dropped: ["a"] }]);
    expect(diff.destructive).toEqual(["t: drops column a"]);
    expect(diff.indexes.dropped).toEqual(["t_a"]);
    const inPlace = diffSchemaModels(base, wanted);
    expect(inPlace.tables).toEqual([{ kind: "alter", name: "t", added: [], dropped: ["a"] }]);
    expect(inPlace.destructive).toEqual(["t: drops column a"]);

    const withUnique = model([table("t", [...(base.tables[0] as SchemaTable).columns, column("code", "code TEXT UNIQUE")])]);
    const droppedUnique = diffSchemaModels(withUnique, base);
    expect(droppedUnique.tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["drop-column-unsupported"], dropped: ["code"] }]);
    expect(droppedUnique.destructive).toEqual(["t: drops column code"]);
  });

  it("counts a stored column made GENERATED as a drop, since the rebuild copies none of its values", () => {
    const generated = model([
      table("t", [column("id", "id INTEGER PRIMARY KEY", { pk: 1 }), column("a", "a TEXT GENERATED ALWAYS AS (id || 'x') VIRTUAL", { hidden: 2 })]),
    ]);
    const diff = diffSchemaModels(base, generated);
    expect(diff.tables).toEqual([{ kind: "rebuild", name: "t", reasons: ["column-changed"], dropped: ["a"] }]);
    expect(diff.destructive).toEqual(["t: drops column a"]);
  });

  it("refuses a column that refuses NULL with no non-NULL DEFAULT on an existing table, by NOT NULL or by CHECK", () => {
    const wanted = model([
      table("t", [
        column("id", "id INTEGER PRIMARY KEY", { pk: 1 }),
        column("a", "a TEXT"),
        column("b", "b TEXT NOT NULL"),
        column("c", "c TEXT CHECK (c IS NOT NULL)"),
      ]),
    ]);
    const tail =
      "on a table that already exists — add it nullable or with a constant DEFAULT, fill it with a seed, then make it refuse NULL in a later compose";
    expect(diffSchemaModels(base, wanted).refusals).toEqual([
      `t.b refuses NULL with no non-NULL DEFAULT ${tail}`,
      `t.c refuses NULL with no non-NULL DEFAULT ${tail}`,
    ]);
  });

  it("rebuilds rather than refuses a rowid alias added to an existing table, which SQLite fills for every row", () => {
    const keyless = model([table("t", [column("a", "a TEXT")])]);
    const keyed = (definition: string, over: Partial<SchemaColumn> = {}) =>
      model([table("t", [column("id", definition, { pk: 1, type: "INTEGER", ...over }), column("a", "a TEXT")])]);
    const diff = diffSchemaModels(keyless, keyed("id INTEGER PRIMARY KEY"));
    expect([diff.refusals, diff.tables]).toEqual([
      [],
      [{ kind: "rebuild", name: "t", reasons: ["reordered", "add-column-unsupported"], dropped: [] }],
    ]);
    const refused = [
      "t.id refuses NULL with no non-NULL DEFAULT on a table that already exists — add it nullable or with a constant DEFAULT, fill it with a seed, then make it refuse NULL in a later compose",
    ];
    expect(diffSchemaModels(keyless, keyed("id INTEGER PRIMARY KEY DESC")).refusals).toEqual(refused);
    expect(diffSchemaModels(keyless, keyed("id INT PRIMARY KEY", { type: "INT" })).refusals).toEqual(refused);
  });

  it("refuses an added column that a table-level key holds NOT NULL, as STRICT and WITHOUT ROWID do", () => {
    const refusals = (added: string, options: string) =>
      diffSchemaModels(
        modelFromSql("CREATE TABLE t (a TEXT);"),
        modelFromSql(`CREATE TABLE t (a TEXT, ${added}, PRIMARY KEY (id))${options};`),
      ).refusals.map((line) => line.slice(0, 17));
    expect(["", " STRICT", " WITHOUT ROWID"].map((options) => refusals("id INT", options))).toEqual([
      [],
      ["t.id refuses NULL"],
      ["t.id refuses NULL"],
    ]);
    expect(refusals("id INT DEFAULT 1", " STRICT")).toEqual([]);
  });

  it("reports created, changed and dropped indexes, triggers and views by name", () => {
    const index = (name: string, normalized: string) => ({
      name,
      table: "t",
      unique: false,
      partial: false,
      columns: [],
      sql: normalized,
      normalized,
    });
    const diff = diffSchemaModels(
      { ...base, indexes: [index("i1", "A"), index("i2", "B")], views: [{ name: "v", sql: "x", normalized: "X" }] },
      { ...base, indexes: [index("i2", "C"), index("i3", "D")], views: [{ name: "v", sql: "x", normalized: "X" }] },
    );
    expect(diff.indexes).toEqual({ created: ["i3"], dropped: ["i1"], changed: ["i2"] });
    expect(diff.views).toEqual({ created: [], dropped: [], changed: [] });
    expect(describeSchemaDiff(diff)).toEqual(["create index i3", "replace index i2", "drop index i1"]);
  });
});

describe("schemaDiffIsEmpty()", () => {
  const t = "CREATE TABLE t (a TEXT);";

  it("is false when only a table changed, and when only an index did", () => {
    const isEmpty = (after: string) => schemaDiffIsEmpty(diffSchemaModels(modelFromSql(t), modelFromSql(after)));
    expect([t, "CREATE TABLE t (a TEXT, b TEXT);", `${t}CREATE INDEX i ON t (a);`].map(isEmpty)).toEqual([true, false, false]);
  });
});

describe("destructivePlanDigest()", () => {
  const NO_NAMED = { created: [], dropped: [], changed: [] };
  const planOf = (tables: readonly TableChange[]): SchemaDiff => ({
    tables,
    indexes: NO_NAMED,
    triggers: NO_NAMED,
    views: NO_NAMED,
    destructive: [],
    refusals: [],
    dataDependent: [],
    dropDependents: [],
  });
  const DROP_USERS: TableChange = { kind: "alter", name: "users", added: [], dropped: ["nickname"] };
  const DROP_AUDIT: TableChange = { kind: "drop", name: "audit" };

  it("is twelve lowercase hex characters, and changes with a line or with the order", () => {
    const one = destructivePlanDigest(planOf([DROP_USERS, DROP_AUDIT]), [], []);
    expect(one).toMatch(/^[0-9a-f]{12}$/);
    expect(destructivePlanDigest(planOf([DROP_USERS, DROP_AUDIT]), [], [])).toBe(one);
    expect(destructivePlanDigest(planOf([DROP_USERS, DROP_AUDIT, { kind: "drop", name: "x" }]), [], [])).not.toBe(one);
    expect(destructivePlanDigest(planOf([DROP_AUDIT, DROP_USERS]), [], [])).not.toBe(one);
  });

  it("changes when a non-destructive change joins the plan, so an approval cannot carry to a different one", () => {
    const one = destructivePlanDigest(planOf([DROP_AUDIT]), [], []);
    const withCreate = destructivePlanDigest({ ...planOf([DROP_AUDIT, { kind: "create", name: "notes" }]) }, [], []);
    const withIndex = destructivePlanDigest({ ...planOf([DROP_AUDIT]), indexes: { created: ["notes_body"], dropped: [], changed: [] } }, [], []);

    expect(withCreate).not.toBe(one);
    expect(withIndex).not.toBe(one);
    expect(withIndex).not.toBe(withCreate);
  });

  it("changes with the causes and holds still without them, so an approval covers why the plan drops what it drops", () => {
    const plan = planOf([DROP_AUDIT]);
    const cause = "audit was declared by node_modules/acme/schema.sql";

    expect(destructivePlanDigest(plan, [cause], [])).toBe(destructivePlanDigest(plan, [cause], []));
    expect(destructivePlanDigest(plan, [cause], [])).not.toBe(destructivePlanDigest(plan, [], []));
    expect(destructivePlanDigest(plan, [cause], [])).not.toBe(destructivePlanDigest(plan, [`${cause} — nothing declares it now`], []));
  });

  it("changes with the approval lines alone and holds still for the same ones, so a rename is inside the approval", () => {
    const plan = planOf([]);
    const rename = '-- forge:renames column "posts"."body" "content"';

    expect(destructivePlanDigest(plan, [], [rename])).toBe(destructivePlanDigest(plan, [], [rename]));
    expect(destructivePlanDigest(plan, [], [rename])).not.toBe(destructivePlanDigest(plan, [], []));
    expect(destructivePlanDigest(plan, [], [rename])).not.toBe(destructivePlanDigest(plan, [], ['-- forge:renames column "posts"."body" "text"']));
  });
});

describe("droppedObjectNames()", () => {
  const NO_NAMED = { created: [], dropped: [], changed: [] };

  it("is every dropped table, index, trigger and view, and no dropped column", () => {
    const diff: SchemaDiff = {
      tables: [
        { kind: "drop", name: "audit" },
        { kind: "create", name: "notes" },
        { kind: "alter", name: "users", added: [], dropped: ["nickname"] },
      ],
      indexes: { ...NO_NAMED, dropped: ["audit_at"] },
      triggers: { ...NO_NAMED, dropped: ["audit_ins"] },
      views: { ...NO_NAMED, dropped: ["audit_recent"] },
      destructive: [],
      refusals: [],
      dataDependent: [],
      dropDependents: [],
    };

    expect(droppedObjectNames(diff)).toEqual(["audit", "audit_at", "audit_ins", "audit_recent"]);
  });

  it("is empty for a diff that drops nothing outright", () => {
    expect(
      droppedObjectNames({
        tables: [{ kind: "create", name: "notes" }],
        indexes: NO_NAMED,
        triggers: NO_NAMED,
        views: NO_NAMED,
        destructive: [],
        refusals: [],
        dataDependent: [],
        dropDependents: [],
      }),
    ).toEqual([]);
  });
});
