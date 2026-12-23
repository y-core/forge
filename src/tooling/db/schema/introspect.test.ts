import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { assembleSchemaModel, describeSchemaDifference, schemaModelSelects, schemaTablesEqual } from "./introspect";
import { modelFromSql, twoTableRows } from "./introspect.fixture";
import type { SchemaModel } from "./types";

describe("assembleSchemaModel()", () => {
  const model = assembleSchemaModel(twoTableRows());

  it("builds every table with its columns in three forms, its constraints, options and foreign keys", () => {
    expect(model.tables.map((table) => table.name)).toEqual(["posts", "users"]);
    const users = model.tables[1];
    expect(users?.columns.map((column) => [column.name, column.definition, column.definitionSource, column.notnull, column.pk])).toEqual([
      ["id", "ID INTEGER PRIMARY KEY", "id INTEGER PRIMARY KEY", false, 1],
      ["email", "EMAIL TEXT NOT NULL", "email TEXT NOT NULL", true, 0],
    ]);
    expect(users?.constraints).toEqual(["CHECK(LENGTH(EMAIL) < 254)"]);
    expect(users?.strict).toBe(true);
    expect(model.tables[0]?.foreignKeys).toEqual([{ table: "users", from: ["user_id"], to: ["id"], onUpdate: "NO ACTION", onDelete: "CASCADE" }]);
  });

  it("keeps named indexes with their columns, drops autoindexes, and leaves the managed tables out", () => {
    expect(model.indexes).toEqual([
      {
        name: "posts_user",
        table: "posts",
        unique: false,
        partial: false,
        columns: ["user_id"],
        sql: "CREATE INDEX posts_user ON posts (user_id)",
        normalized: "CREATE INDEX POSTS_USER ON POSTS(USER_ID)",
      },
    ]);
  });

  it("reads a quoted keyword as a column, and folds a quoted column name inside its own CHECK", () => {
    const sql = 'CREATE TABLE t (id INTEGER, "unique" TEXT CHECK ("unique" <> \'\'))';
    const rows = {
      ...twoTableRows(),
      inventory: [{ type: "table", name: "t", tbl_name: "t", sql }],
      columns: [
        { tbl: "t", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
        { tbl: "t", cid: 1, name: "unique", type: "TEXT", notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
      ],
    };
    expect(assembleSchemaModel(rows).tables[0]?.columns.map((column) => column.definition)).toEqual([
      "ID INTEGER",
      "UNIQUE TEXT CHECK(UNIQUE <> '')",
    ]);
  });

  it("drops _forge_migrations and keeps a decoy named xforge_decoy, which shares no prefix with it", () => {
    const rows = {
      ...twoTableRows(),
      inventory: [
        { type: "table", name: "_forge_migrations", tbl_name: "_forge_migrations", sql: "CREATE TABLE _forge_migrations (id INTEGER)" },
        { type: "table", name: "xforge_decoy", tbl_name: "xforge_decoy", sql: "CREATE TABLE xforge_decoy (id INTEGER)" },
      ],
      columns: [{ tbl: "xforge_decoy", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 0, hidden: 0 }],
      indexList: [],
      indexColumns: [],
      foreignKeys: [],
    };
    expect(assembleSchemaModel(rows).tables.map((table) => table.name)).toEqual(["xforge_decoy"]);
  });

  it("orders the model by code point rather than by UTF-16 unit", () => {
    const tableRow = (name: string) => ({ type: "table", name, tbl_name: name, sql: `CREATE TABLE "${name}" (id INTEGER)` });
    const idColumn = (tbl: string) => ({ tbl, cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 0, hidden: 0 });
    const rows = {
      ...twoTableRows(),
      inventory: [tableRow("t\u{1F600}"), tableRow("t\u{FF5E}")],
      columns: [idColumn("t\u{1F600}"), idColumn("t\u{FF5E}")],
      indexList: [],
      indexColumns: [],
      foreignKeys: [],
    };
    expect(assembleSchemaModel(rows).tables.map((table) => table.name)).toEqual(["t\u{FF5E}", "t\u{1F600}"]);
  });

  it("refuses a virtual table", () => {
    const rows = twoTableRows();
    rows.inventory.push({ type: "table", name: "docs", tbl_name: "docs", sql: "CREATE VIRTUAL TABLE docs USING fts5(body)" });
    expect(() => assembleSchemaModel(rows)).toThrow("docs is a virtual table");
  });

  it("refuses a column count the body splitter did not reproduce", () => {
    const rows = twoTableRows();
    rows.columns.push({ tbl: "users", cid: 2, name: "extra", type: "TEXT", notnull: 0, dflt_value: null, pk: 0, hidden: 0 });
    expect(() => assembleSchemaModel(rows)).toThrow("users: 3 columns in pragma_table_xinfo and 2 column clauses");
  });
});

describe("schemaModelSelects()", () => {
  it("reads every table but SQLite's, Cloudflare's and forge's own, as SQLite runs them, keeping decoys that only resemble a prefix", () => {
    const db = new Database(":memory:");
    for (const name of ["users", "_forge_x", "_cf_x", "xforge_decoy", "xcf_decoy", "forge_decoy"]) db.run(`CREATE TABLE ${name} (id INTEGER)`);
    const selects = schemaModelSelects();
    const read = (sql: string) => db.query(sql).all() as Record<string, unknown>[];
    try {
      expect([...new Set(read(selects.inventory).map((row) => row.name))].sort()).toEqual(["forge_decoy", "users", "xcf_decoy", "xforge_decoy"]);
      expect([...new Set(read(selects.columns).map((row) => row.tbl))].sort()).toEqual(["forge_decoy", "users", "xcf_decoy", "xforge_decoy"]);
    } finally {
      db.close();
    }
  });
});

describe("comparison", () => {
  const model = assembleSchemaModel(twoTableRows());

  it("compares tables by column definitions in order, the constraint set and the options — never the whole text", () => {
    const users = model.tables[1];
    if (users === undefined) throw new Error("no users");
    expect(
      schemaTablesEqual(users, {
        ...users,
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, CHECK (length(email) < 254)) STRICT",
      }),
    ).toBe(true);
    expect(schemaTablesEqual(users, { ...users, strict: false })).toBe(false);
    expect(schemaTablesEqual(users, { ...users, columns: [...users.columns].reverse() })).toBe(false);
  });

  it("matches names as SQLite resolves them, so a case-only difference is none", () => {
    const shouting: SchemaModel = { ...model, tables: model.tables.map((table) => ({ ...table, name: table.name.toUpperCase() })) };
    expect(describeSchemaDifference(model, shouting, { left: "snapshot", right: "replay" })).toEqual([]);
  });

  it("describes every difference by object and side", () => {
    const other: SchemaModel = { ...model, views: [], indexes: [{ ...(model.indexes[0] as SchemaModel["indexes"][number]), normalized: "X" }] };
    expect(describeSchemaDifference(model, other, { left: "snapshot", right: "replay" })).toEqual([
      "index posts_user: differs between snapshot and replay",
      "view v: in snapshot, not in replay",
    ]);
  });
});

describe("an index that writes a string in double quotes", () => {
  const index = (sql: string) => modelFromSql(`CREATE TABLE o (id INTEGER PRIMARY KEY, s TEXT);${sql};`).indexes[0]?.normalized;

  it("differs from one that writes the string in another case, in its WHERE and in an expression it covers", () => {
    expect(index('CREATE INDEX i ON o (s) WHERE s = "open"')).not.toBe(index('CREATE INDEX i ON o (s) WHERE s = "OPEN"'));
    expect(index('CREATE INDEX i ON o (s || "x")')).not.toBe(index('CREATE INDEX i ON o (s || "X")'));
  });

  it("reads a quoted name of the index, its table, a column, a collation or a function the same in any case", () => {
    expect(index('CREATE INDEX "I" ON "O" ("S" COLLATE "nocase", "LOWER"("s")) WHERE "S" <> \'\'')).toBe(
      index("CREATE INDEX i ON o (s COLLATE NOCASE, lower(s)) WHERE s <> ''"),
    );
  });
});

describe("a trigger or view that writes a string", () => {
  const T = "CREATE TABLE o (id INTEGER PRIMARY KEY, s TEXT);";

  const trigger = (literal: string) => `${T}CREATE TRIGGER t AFTER INSERT ON o BEGIN UPDATE o SET s = ${literal} WHERE id = NEW.id; END;`;
  const view = (literal: string) => `${T}CREATE VIEW v AS SELECT id FROM o WHERE s = ${literal};`;

  it.each([
    ["trigger", "'open'", trigger],
    ["trigger", '"open"', trigger],
    ["view", "'open'", view],
    ["view", '"open"', view],
  ])("a %s writing %s differs from one that writes the string in another case", (_kind, literal, schema) => {
    const difference = describeSchemaDifference(modelFromSql(schema(literal)), modelFromSql(schema(literal.toUpperCase())), {
      left: "old",
      right: "new",
    });
    expect(difference).toEqual([expect.stringContaining("differs between old and new")]);
  });
});
