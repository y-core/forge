import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import type { WranglerConfig } from "../../cf/types";
import { CliError } from "../../cli/errors";
import { stylePlain } from "../../term/color";
import { foreignKeyWatch } from "../d1";
import { createFakeDbIo, schemaModelRows } from "../db.fixture";
import type { FakeDbIo } from "../db.fixture";
import { appHome } from "../home";
import type { DbConfig, DbRunContext } from "../types";
import { diffSchemaModels } from "./diff";
import { assembleSchemaModel, schemaModelSelects } from "./introspect";
import { modelFromSql } from "./introspect.fixture";
import { proveComposed, seedRows } from "./proof";
import type { DataDependentStep, SchemaColumn, SchemaForeignKey, SchemaInputs, SchemaModel, SchemaRename, SchemaTable } from "./types";

const column = (name: string, type: string, over: Partial<SchemaColumn> = {}): SchemaColumn => ({
  name,
  type,
  notnull: false,
  defaultExpr: null,
  pk: 0,
  hidden: 0,
  definition: `${name} ${type}`.toUpperCase(),
  definitionSource: `${name} ${type}`,
  ...over,
});
const key = (name: string, type = "INTEGER") => column(name, type, { pk: 1 });
const required = (name: string, type = "INTEGER") => column(name, type, { notnull: true });
const references = (table: string, from: string[], to: (string | null)[]): SchemaForeignKey => ({
  table,
  from,
  to,
  onUpdate: "NO ACTION",
  onDelete: "NO ACTION",
});
const table = (name: string, columns: SchemaColumn[], foreignKeys: SchemaForeignKey[] = []): SchemaTable => ({
  name,
  columns,
  constraints: [],
  strict: false,
  withoutRowid: false,
  foreignKeys,
  sql: `CREATE TABLE ${name} (${columns.map((c) => c.definitionSource).join(", ")})`,
});
const model = (tables: SchemaTable[]): SchemaModel => ({ tables, indexes: [], triggers: [], views: [] });

const seededTables = (baseline: SchemaModel, steps: DataDependentStep[] = [], renames: SchemaRename[] = []) =>
  seedRows(baseline, renames, steps).tables;
const valuesOf = (statements: readonly string[], name: string) => {
  const insert = statements
    .map((statement) => /^INSERT INTO "([^"]+)" \(([^)]*)\) VALUES \((.*)\);$/.exec(statement))
    .find((match) => match?.[1] === name);
  const columns = (insert?.[2] ?? "").split(",").map((quoted) => quoted.slice(1, -1));
  const literals = (insert?.[3] ?? "").split(",");
  return Object.fromEntries(insert === undefined ? [] : columns.map((inserted, index) => [inserted, literals[index]]));
};

describe("seedRows()", () => {
  it("seeds one constant per affinity, by SQLite's affinity rules, in the form quote() reads it back", () => {
    const t = table("t", [
      key("id"),
      column("i", "BIGINT"),
      column("r", "REAL"),
      column("x", "TEXT"),
      column("b", "BLOB"),
      column("n", "NUMERIC"),
      column("v", "VARCHAR(10)"),
      column("d", "DOUBLE PRECISION"),
      column("dec", "DECIMAL(10,2)"),
      column("fp", "FLOATING POINT"),
      column("untyped", ""),
    ]);

    expect(seedRows(model([t]), [], [])).toEqual({
      statements: [
        `INSERT INTO "t" ("id","i","r","x","b","n","v","d","dec","fp","untyped") VALUES (1,1,1.0,'forge-seed',X'00',1,'forge-seed',1.0,1,1,X'00');`,
      ],
      tables: ["t"],
    });
  });

  it("leaves out generated columns, VIRTUAL and STORED", () => {
    const t = table("t", [key("id"), column("a", "TEXT"), column("v", "TEXT", { hidden: 2 }), column("s", "TEXT", { hidden: 3 })]);

    expect(Object.keys(valuesOf(seedRows(model([t]), [], []).statements, "t"))).toEqual(["id", "a"]);
  });

  it("leaves out a plain column with a non-NULL DEFAULT, and keeps one whose DEFAULT is NULL", () => {
    const t = table("t", [
      key("id"),
      column("plain", "TEXT"),
      column("defaulted", "TEXT", { defaultExpr: "'x'" }),
      column("nulled", "TEXT", { defaultExpr: "null" }),
    ]);

    expect(Object.keys(valuesOf(seedRows(model([t]), [], []).statements, "t"))).toEqual(["id", "plain", "nulled"]);
  });

  it("leaves out a column whose DEFAULT expression only starts or ends with NULL", () => {
    const t = table("t", [
      key("id"),
      column("starts", "TEXT", { defaultExpr: "nullif('a','b')" }),
      column("ends", "INTEGER", { defaultExpr: "1 IS NULL" }),
    ]);

    expect(Object.keys(valuesOf(seedRows(model([t]), [], []).statements, "t"))).toEqual(["id"]);
  });

  it("keeps a defaulted key, a defaulted FK column and a defaulted column a FK points at", () => {
    const parent = table("parent", [key("id"), column("code", "TEXT", { defaultExpr: "'p'" })]);
    const child = table(
      "child",
      [key("id", "INTEGER"), column("parent_code", "TEXT", { defaultExpr: "'p'" })],
      [references("parent", ["parent_code"], ["code"])],
    );
    const keyed = table("keyed", [column("k", "TEXT", { pk: 1, defaultExpr: "'k'" })]);

    const { statements } = seedRows(model([child, keyed, parent]), [], []);

    expect([valuesOf(statements, "parent"), valuesOf(statements, "child"), valuesOf(statements, "keyed")]).toEqual([
      { id: "1", code: "'forge-seed'" },
      { id: "1", parent_code: "'forge-seed'" },
      { k: "'forge-seed'" },
    ]);
  });

  it("inserts a table with nothing to seed as DEFAULT VALUES", () => {
    const t = table("t", [column("a", "TEXT", { defaultExpr: "'x'" }), column("g", "TEXT", { hidden: 2 })]);

    expect(seedRows(model([t]), [], [])).toEqual({ statements: ['INSERT INTO "t" DEFAULT VALUES;'], tables: ["t"] });
  });

  it("orders the inserts parent first, whatever order the baseline lists them in", () => {
    const grandchild = table("a_grandchild", [key("id"), column("child_id", "INTEGER")], [references("b_child", ["child_id"], ["id"])]);
    const child = table("b_child", [key("id"), column("parent_id", "INTEGER")], [references("c_parent", ["parent_id"], ["id"])]);
    const parent = table("c_parent", [key("id")]);

    expect(seedRows(model([grandchild, child, parent]), [], []).statements).toEqual([
      'INSERT INTO "c_parent" ("id") VALUES (1);',
      'INSERT INTO "b_child" ("id","parent_id") VALUES (1,1);',
      'INSERT INTO "a_grandchild" ("id","child_id") VALUES (1,1);',
    ]);
  });

  it("copies the parent's value into a single-column FK that names no column, the parent's key", () => {
    const parent = table("parent", [key("code", "TEXT")]);
    const child = table("child", [key("id"), column("parent_code", "TEXT")], [references("parent", ["parent_code"], [null])]);

    expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", parent_code: "'forge-seed'" });
  });

  it("copies the parent's key, not a column listed before it, into an FK that names no column", () => {
    const parent = table("parent", [column("label", "TEXT"), key("id")]);
    const child = table("child", [key("id"), column("parent_id", "INTEGER")], [references("parent", ["parent_id"], [null])]);

    expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", parent_id: "1" });
  });

  it("keeps the value a child's own CHECK requires where its FK names no column and the parent has no primary key", () => {
    const parent = table("parent", [column("a", "TEXT")]);
    const child = table(
      "child",
      [key("id"), column("parent_a", "TEXT", { definitionSource: "parent_a TEXT CHECK (length(parent_a) = 3)" })],
      [references("parent", ["parent_a"], [null])],
    );

    expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", parent_a: "'for'" });
  });

  it("copies every column of a composite FK, by key order where the reference names none", () => {
    const parent = table("parent", [column("b", "TEXT", { pk: 2 }), column("a", "INTEGER", { pk: 1 })]);
    const child = table("child", [key("id"), column("pa", "INTEGER"), column("pb", "TEXT")], [references("parent", ["pa", "pb"], [null, null])]);
    const named = table("named", [key("id"), column("nb", "TEXT"), column("na", "INTEGER")], [references("parent", ["nb", "na"], ["b", "a"])]);

    const { statements } = seedRows(model([parent, child, named]), [], []);

    expect([valuesOf(statements, "child"), valuesOf(statements, "named")]).toEqual([
      { id: "1", pa: "1", pb: "'forge-seed'" },
      { id: "1", nb: "'forge-seed'", na: "1" },
    ]);
  });

  describe("converts a copied FK value to the storage form of the child column's affinity", () => {
    const cases: { parent: string; child: string; literal: string }[] = [
      { parent: "REAL", child: "TEXT", literal: "'1.0'" },
      { parent: "INTEGER", child: "TEXT", literal: "'1'" },
      { parent: "REAL", child: "INTEGER", literal: "1" },
      { parent: "REAL", child: "NUMERIC", literal: "1" },
      { parent: "INTEGER", child: "REAL", literal: "1.0" },
      { parent: "TEXT", child: "INTEGER", literal: "'forge-seed'" },
    ];

    for (const { parent: parentType, child: childType, literal } of cases) {
      it(`${parentType} into ${childType} reads back ${literal}`, () => {
        const parent = table("parent", [key("id"), column("k", parentType)]);
        const child = table("child", [key("id"), column("pk", childType)], [references("parent", ["pk"], ["k"])]);

        expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child").pk).toBe(literal);
      });
    }
  });

  it("points a self-reference at the row itself", () => {
    const t = table("t", [key("id"), column("parent_id", "INTEGER")], [references("t", ["parent_id"], ["id"])]);

    expect(seedRows(model([t]), [], []).statements).toEqual(['INSERT INTO "t" ("id","parent_id") VALUES (1,1);']);
  });

  it("seeds both tables of a FOREIGN KEY cycle, each pointing at the other's row", () => {
    const a = table("a", [key("id"), column("b_id", "INTEGER")], [references("b", ["b_id"], ["id"])]);
    const b = table("b", [key("id"), column("a_id", "TEXT")], [references("a", ["a_id"], ["id"])]);

    expect(seedRows(model([a, b]), [], []).statements).toEqual([
      'INSERT INTO "a" ("id","b_id") VALUES (1,1);',
      `INSERT INTO "b" ("id","a_id") VALUES (1,'1');`,
    ]);
  });

  it("seeds two tables whose keys reference each other", () => {
    const a = table("a", [key("id")], [references("b", ["id"], ["id"])]);
    const b = table("b", [key("id")], [references("a", ["id"], ["id"])]);

    expect(seedRows(model([a, b]), [], []).statements.toSorted()).toEqual([
      'INSERT INTO "a" ("id") VALUES (1);',
      'INSERT INTO "b" ("id") VALUES (1);',
    ]);
  });

  it("carries a value through two references of one table, the one that depends on the other listed first", () => {
    const t = table(
      "t",
      [key("id"), column("a", "TEXT"), column("b", "TEXT"), column("c", "REAL")],
      [references("t", ["a"], ["b"]), references("t", ["b"], ["c"])],
    );

    expect(valuesOf(seedRows(model([t]), [], []).statements, "t")).toEqual({ id: "1", a: "'1.0'", b: "'1.0'", c: "1.0" });
  });

  it("carries a value through three references of one table, listed from the last to depend on it", () => {
    const t = table(
      "t",
      [key("id"), column("a", "TEXT"), column("b", "TEXT"), column("c", "TEXT"), column("d", "REAL")],
      [references("t", ["a"], ["b"]), references("t", ["b"], ["c"]), references("t", ["c"], ["d"])],
    );

    expect(valuesOf(seedRows(model([t]), [], []).statements, "t")).toEqual({ id: "1", a: "'1.0'", b: "'1.0'", c: "'1.0'", d: "1.0" });
  });

  it("ends on a cycle of keys whose types never agree on one value", () => {
    const a = table("a", [key("k", "INTEGER")], [references("b", ["k"], ["k"])]);
    const b = table("b", [key("k", "TEXT")], [references("c", ["k"], ["k"])]);
    const c = table("c", [key("k", "BLOB")], [references("a", ["k"], ["k"])]);

    expect(seededTables(model([a, b, c])).toSorted()).toEqual(["a", "b", "c"]);
  });

  it("seeds nothing for a baseline with no tables", () => {
    expect(seedRows(model([]), [], [])).toEqual({ statements: [], tables: [] });
  });

  describe("a baseline CHECK", () => {
    const checked = (name: string, type: string, check: string, over: Partial<SchemaColumn> = {}) =>
      column(name, type, { definitionSource: `${name} ${type} CHECK (${check})`, ...over });
    const blob = (bytes: number) => `X'${"00".repeat(bytes)}'`;

    it("sizes a BLOB to the exact length it requires", () => {
      const t = table("t", [key("id"), checked("token_hash", "BLOB", "length(token_hash) = 32")]);

      expect(valuesOf(seedRows(model([t]), [], []).statements, "t")).toEqual({ id: "1", token_hash: blob(32) });
    });

    it("carries a parent's length into a child whose FK references that non-key column", () => {
      const sessions = table("sessions", [key("token_hash", "BLOB"), checked("id", "BLOB", "length(id) = 16")]);
      const clientSessions = table("client_sessions", [key("id"), column("parent_id", "BLOB")], [references("sessions", ["parent_id"], ["id"])]);

      const { statements } = seedRows(model([clientSessions, sessions]), [], []);

      expect([valuesOf(statements, "sessions").id, valuesOf(statements, "client_sessions").parent_id]).toEqual([blob(16), blob(16)]);
    });

    it("on a child's FK column sizes the unconstrained parent key, which the child copies", () => {
      const parent = table("parent", [key("id", "BLOB")]);
      const child = table(
        "child",
        [key("id"), checked("parent_id", "BLOB", "length(parent_id) = 16")],
        [references("parent", ["parent_id"], ["id"])],
      );

      const { statements } = seedRows(model([child, parent]), [], []);

      expect([valuesOf(statements, "parent"), valuesOf(statements, "child")]).toEqual([{ id: blob(16) }, { id: "1", parent_id: blob(16) }]);
    });

    it("orders two columns a table-level comparison relates", () => {
      const t = {
        ...table("t", [key("id"), column("signed_in_at", "INTEGER"), column("expires_at", "INTEGER")]),
        sql: "CREATE TABLE t (id INTEGER, signed_in_at INTEGER, expires_at INTEGER, CHECK (expires_at > signed_in_at))",
      };

      expect(valuesOf(seedRows(model([t]), [], []).statements, "t")).toEqual({ id: "1", signed_in_at: "1", expires_at: "2" });
    });

    it("lowers the non-key lesser side of a comparison whose greater side is an FK column", () => {
      const parent = table("parent", [key("id")]);
      const child = {
        ...table("child", [key("id"), column("parent_id", "INTEGER"), column("n", "INTEGER")], [references("parent", ["parent_id"], ["id"])]),
        sql: "CREATE TABLE child (id INTEGER, parent_id INTEGER, n INTEGER, CHECK (parent_id > n))",
      };

      expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", parent_id: "1", n: "0" });
    });

    it("lowers the non-key side of a comparison whose other side is one column of a composite FK", () => {
      const parent = table("parent", [column("a", "INTEGER", { pk: 1 }), column("b", "TEXT", { pk: 2 })]);
      const child = {
        ...table(
          "child",
          [key("id"), column("pa", "INTEGER"), column("pb", "TEXT"), column("n", "INTEGER")],
          [references("parent", ["pa", "pb"], ["a", "b"])],
        ),
        sql: "CREATE TABLE child (id INTEGER, pa INTEGER, pb TEXT, n INTEGER, CHECK (pa > n))",
      };

      expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", pa: "1", pb: "'forge-seed'", n: "0" });
    });

    it("leaves a defaulted non-key column out of the insert, and gives a defaulted key the value it requires", () => {
      const t = table("t", [
        checked("k", "TEXT", "length(k) = 2", { pk: 1, defaultExpr: "'kk'" }),
        checked("d", "TEXT", "length(d) = 3", { defaultExpr: "'abc'" }),
      ]);

      expect(valuesOf(seedRows(model([t]), [], []).statements, "t")).toEqual({ k: "'fo'" });
    });

    describe("requiring a value the seed cannot write, keeps the affinity's constant instead of throwing", () => {
      const cases: { name: string; column: SchemaColumn; statements: string[] }[] = [
        {
          name: "an integer bound past 2^53",
          column: checked("amount", "INTEGER", "amount >= 10000000000000000"),
          statements: [`INSERT INTO "t" ("id","amount") VALUES (1,1);`],
        },
        {
          name: "an IN literal past 2^53",
          column: checked("amount", "INTEGER", "amount IN (9223372036854775807)"),
          statements: [`INSERT INTO "t" ("id","amount") VALUES (1,1);`],
        },
        {
          name: "a TEXT length past the cap",
          column: checked("s", "TEXT", "length(s) >= 100000000000"),
          statements: [`INSERT INTO "t" ("id","s") VALUES (1,'forge-seed');`],
        },
        {
          name: "a BLOB length past the cap",
          column: checked("b", "BLOB", "length(b) = 100000000000"),
          statements: [`INSERT INTO "t" ("id","b") VALUES (1,X'00');`],
        },
        {
          name: "a digit run past double range, read as a CHECK it cannot read",
          column: checked(
            "amount",
            "INTEGER",
            "amount < 10000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
          ),
          statements: [
            `INSERT OR IGNORE INTO "t" ("id","amount") VALUES (1,1);`,
            `INSERT INTO "t" ("id","amount") SELECT 1,NULL WHERE NOT EXISTS (SELECT 1 FROM "t");`,
          ],
        },
      ];

      for (const { name, column: bounded, statements } of cases) {
        it(name, () => {
          expect(seedRows(model([table("t", [key("id"), bounded])]), [], []).statements).toEqual(statements);
        });
      }

      it("a REAL key past 2^53 copied into an INTEGER FK, which keeps the child's constant", () => {
        const parent = table("p", [{ ...checked("k", "REAL", "k >= 100000000000000000000"), pk: 1 }]);
        const child = table("c", [key("id"), column("ref", "INTEGER")], [references("p", ["ref"], ["k"])]);

        expect(seedRows(model([parent, child]), [], []).statements).toEqual([
          `INSERT INTO "p" ("k") VALUES (100000000000000000000.0);`,
          `INSERT INTO "c" ("id","ref") VALUES (1,1);`,
        ]);
      });
    });

    it("it cannot read inserts the constant row or ignores it, then the row with that nullable column NULL only into an empty table", () => {
      const t = table("t", [key("id"), checked("note", "TEXT", "note <> 'forge-seed'")]);

      expect(seedRows(model([t]), [], []).statements).toEqual([
        `INSERT OR IGNORE INTO "t" ("id","note") VALUES (1,'forge-seed');`,
        `INSERT INTO "t" ("id","note") SELECT 1,NULL WHERE NOT EXISTS (SELECT 1 FROM "t");`,
      ]);
    });

    it("it cannot read keeps the affinity's constant in a NOT NULL column, a key, and one a NOT NULL step tightens", () => {
      const t = table("t", [
        key("id"),
        checked("required", "TEXT", "required <> 'forge-seed'", { notnull: true }),
        checked("tightened", "TEXT", "tightened <> 'forge-seed'"),
        checked("held", "TEXT", "held IS NOT NULL AND upper(held) = 'X'"),
      ]);
      const step: DataDependentStep = { kind: "not-null", table: "t", column: "tightened", defaulted: false };

      expect(seedRows(model([t]), [], [step]).statements).toEqual([
        `INSERT INTO "t" ("id","required","tightened","held") VALUES (1,'forge-seed','forge-seed','forge-seed');`,
      ]);
    });

    it("an equality of two predicates falls back to the nullable side NULL, so issuer's event row holds it", () => {
      const t = table("events", [
        key("id"),
        checked("action", "TEXT", "action IN ('created', 'granted')", { notnull: true }),
        column("user_id", "BLOB"),
      ]);
      const events = { ...t, sql: `${t.sql.slice(0, -1)}, CHECK ((action IN ('granted')) = (user_id IS NOT NULL)))` };

      expect(seedRows(model([events]), [], []).statements).toEqual([
        `INSERT OR IGNORE INTO "events" ("id","action","user_id") VALUES (1,'created',X'00');`,
        `INSERT INTO "events" ("id","action","user_id") SELECT 1,'created',NULL WHERE NOT EXISTS (SELECT 1 FROM "events");`,
      ]);
    });
  });

  describe("over real schemas, run in SQLite", () => {
    const fromDisk = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf-8");
    const loaded = (sources: readonly string[]) => {
      const db = new Database(":memory:");
      for (const source of sources) db.run(source);
      const selects = schemaModelSelects();
      const all = (sql: string) => db.query(sql).all() as Record<string, unknown>[];
      const baseline = assembleSchemaModel({
        inventory: all(selects.inventory),
        columns: all(selects.columns),
        indexList: all(selects.indexList),
        indexColumns: all(selects.indexColumns),
        foreignKeys: all(selects.foreignKeys),
      });
      return { db, baseline };
    };
    const seeded = (db: Database, { statements, tables }: { statements: readonly string[]; tables: readonly string[] }) => {
      db.run("PRAGMA foreign_keys = ON");
      db.run("BEGIN");
      db.run("PRAGMA defer_foreign_keys = true");
      const refused = statements.flatMap((statement) => {
        try {
          db.run(statement);
          return [];
        } catch (error) {
          return [`${statement}: ${error instanceof Error ? error.message : String(error)}`];
        }
      });
      db.run("COMMIT");
      const rows = Object.fromEntries(tables.map((name) => [name, (db.query(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n]));
      return { refused, rows };
    };

    const cases: { name: string; paths: string[]; tables: string[] }[] = [
      {
        name: "auth/schema.sql",
        paths: ["../../../auth/schema.sql"],
        tables: [
          "auth_access_tokens",
          "auth_challenges",
          "auth_credentials",
          "auth_factors",
          "auth_identity_links",
          "auth_nonces",
          "auth_otp_budget",
          "auth_otp_state",
          "auth_recovery_codes",
          "auth_security_events",
          "auth_sessions",
          "auth_user_tombstones",
          "auth_users",
        ],
      },
      { name: "auth/relying/schema.sql", paths: ["../../../auth/relying/schema.sql"], tables: ["auth_deletion_cursor"] },
      {
        name: "auth/schema.sql with auth/issuer/schema.sql",
        paths: ["../../../auth/schema.sql", "../../../auth/issuer/schema.sql"],
        tables: [
          "auth_access_tokens",
          "auth_challenges",
          "auth_client_events",
          "auth_client_grants",
          "auth_client_invitations",
          "auth_client_sessions",
          "auth_clients",
          "auth_credentials",
          "auth_factors",
          "auth_identity_links",
          "auth_nonces",
          "auth_otp_budget",
          "auth_otp_state",
          "auth_recovery_codes",
          "auth_security_events",
          "auth_sessions",
          "auth_user_tombstones",
          "auth_users",
        ],
      },
    ];

    for (const { name, paths, tables } of cases) {
      it(`seeds every table of ${name} with one row its constraints accept`, () => {
        const { db, baseline } = loaded(paths.map(fromDisk));
        try {
          const seed = seedRows(baseline, [], []);

          expect([[...seed.tables].sort(), seeded(db, seed)]).toEqual([
            tables,
            { refused: [], rows: Object.fromEntries(tables.map((seededTable) => [seededTable, 1])) },
          ]);
        } finally {
          db.close();
        }
      });
    }

    const shapes: { name: string; sql: string; row: Record<string, unknown> }[] = [
      {
        name: "an OR of IS NOT NULL tests, keeping the constant row",
        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, email TEXT, phone TEXT, CHECK (email IS NOT NULL OR phone IS NOT NULL))",
        row: { id: 1, email: "forge-seed", phone: "forge-seed" },
      },
      {
        name: "a typeof() test, keeping the constant row",
        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, kind TEXT, CHECK (typeof(kind) = 'text'))",
        row: { id: 1, kind: "forge-seed" },
      },
      {
        name: "a coalesce() test, keeping the constant row",
        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, CHECK (coalesce(a, '') <> ''))",
        row: { id: 1, a: "forge-seed" },
      },
      {
        name: "a CHECK the constant breaks, falling back to NULL",
        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, note TEXT, CHECK (note <> 'forge-seed'))",
        row: { id: 1, note: null },
      },
      {
        name: "two predicates compared, falling back to NULL",
        sql: "CREATE TABLE t (id INTEGER PRIMARY KEY, action TEXT NOT NULL CHECK (action IN ('made', 'granted')), user_id BLOB, CHECK ((action IN ('granted')) = (user_id IS NOT NULL)))",
        row: { id: 1, action: "made", user_id: null },
      },
    ];

    for (const { name, sql, row } of shapes) {
      it(`seeds a table whose CHECK it cannot read with ${name}`, () => {
        const { db, baseline } = loaded([sql]);
        try {
          const seed = seedRows(baseline, [], []);

          expect([seeded(db, seed), db.query(`SELECT * FROM t`).all()]).toEqual([{ refused: [], rows: { t: 1 } }, [row]]);
        } finally {
          db.close();
        }
      });
    }
  });

  describe("eligibility", () => {
    const t = table("t", [key("id"), column("a", "TEXT")]);
    const other = table("other", [key("id")]);
    const baseline = model([t, other]);

    const leftOut: { name: string; step: DataDependentStep }[] = [
      { name: "a column CHECK", step: { kind: "column-check", table: "t", column: "a", check: "CHECK(A <> '')" } },
      { name: "a table CHECK", step: { kind: "table-check", table: "t", column: null, check: "CHECK(A <> '')" } },
      { name: "a foreign key", step: { kind: "foreign-key", table: "t", column: null, from: ["a"], parent: "other", to: ["id"] } },
      {
        name: "a changed collation under a CHECK",
        step: { kind: "check-collation", table: "t", column: "a", from: "BINARY", to: "NOCASE", check: "CHECK(A <> '')" },
      },
      { name: "an added column's CHECK over another", step: { kind: "added-check", table: "t", column: "b", check: "CHECK(B <> A)" } },
      {
        name: "a constraint on a generated column computed anew",
        step: { kind: "computed", table: "t", column: "g", constraint: "STRICT INTEGER" },
      },
      { name: "becoming STRICT", step: { kind: "becomes-strict", table: "t", column: null } },
      { name: "a type change under STRICT", step: { kind: "strict-type", table: "t", column: "a", from: "TEXT", to: "INTEGER" } },
    ];
    for (const { name, step } of leftOut) {
      it(`leaves out a table the desired schema gives ${name}`, () => {
        expect(seededTables(baseline, [step])).toEqual(["other"]);
      });
    }

    it("keeps a table whose only step is a NOT NULL tightening", () => {
      expect(seededTables(baseline, [{ kind: "not-null", table: "t", column: "a", defaulted: false }])).toEqual(["other", "t"]);
    });

    it("leaves out a table whose tightened column was generated, whose value the seed cannot choose, under a rename too", () => {
      const computed = model([table("t", [key("id"), column("a", "TEXT", { hidden: 3 })]), other]);
      const step = (name: string): DataDependentStep => ({ kind: "not-null", table: name, column: "a", defaulted: true });

      expect(seededTables(computed, [step("t")])).toEqual(["other"]);
      expect(seededTables(computed, [step("renamed")], [{ kind: "table", from: "t", to: "renamed" }])).toEqual(["other"]);
    });

    it("keeps a table whose only step is an affinity change, which converts the seeded value rather than refusing it", () => {
      expect(seededTables(baseline, [{ kind: "affinity", table: "t", column: "a", from: "TEXT", to: "INTEGER" }])).toEqual(["other", "t"]);
    });

    describe("of a table whose column becomes the rowid alias", () => {
      const seedOf = (before: string, id = "id INTEGER PRIMARY KEY", rest = "") => {
        const [was, now] = [modelFromSql(`CREATE TABLE t (${before});${rest}`), modelFromSql(`CREATE TABLE t (${id}, b TEXT);${rest}`)];
        const steps = diffSchemaModels(was, now).dataDependent;
        expect(steps.map((step) => step.kind)).toContain("becomes-rowid");
        return seedRows(was, [], steps);
      };
      const child = "CREATE TABLE c (id INTEGER PRIMARY KEY, t_id INT NOT NULL REFERENCES t (id) ON DELETE CASCADE);";

      it("seeds it and a child that requires it, since the seed gives the column an integer", () => {
        expect(seedOf("id INT PRIMARY KEY, b TEXT", undefined, child)).toEqual({
          tables: ["t", "c"],
          statements: [`INSERT INTO "t" ("id","b") VALUES (1,'forge-seed');`, `INSERT INTO "c" ("id","t_id") VALUES (1,1);`],
        });
      });

      it("gives the column an integer where it was no key, had a DEFAULT or held a CHECK the seed cannot read", () => {
        const statements = ["id INT, b TEXT", "id INT DEFAULT 'x', b TEXT", "id INT CHECK (abs(id) < 9), b TEXT"].map(
          (sql) => seedOf(sql).statements,
        );
        const seeded = [`INSERT INTO "t" ("id","b") VALUES (1,'forge-seed');`];
        expect(statements).toEqual([seeded, seeded, seeded]);
      });

      it("seeds one that was REAL, whose whole number the copy takes", () => {
        expect(seedOf("id REAL PRIMARY KEY, b TEXT").tables).toEqual(["t"]);
      });

      it("leaves it and the child out where the seed gives the column text or a fraction, or cannot write it", () => {
        const before = [
          "id TEXT PRIMARY KEY, b TEXT",
          "id INT PRIMARY KEY CHECK (id IN ('x')), b TEXT",
          "id REAL PRIMARY KEY CHECK (id IN (1.5)), b TEXT",
          "b TEXT, id INT AS (length(b)) UNIQUE",
        ];
        expect(before.map((sql) => seedOf(sql, undefined, child).tables)).toEqual([[], [], [], []]);
      });

      it("leaves out a second table that the first one's absence makes unfit, and settles", () => {
        const was = modelFromSql("CREATE TABLE p (id TEXT, k INT UNIQUE);CREATE TABLE c (id INT REFERENCES p (k));");
        const now = modelFromSql("CREATE TABLE p (id INTEGER PRIMARY KEY, k INT UNIQUE);CREATE TABLE c (id INTEGER PRIMARY KEY REFERENCES p (k));");
        expect(seedRows(was, [], diffSchemaModels(was, now).dataDependent)).toEqual({ statements: [], tables: [] });
      });

      it("reads the column under the names a --rename gives it and its table", () => {
        const was = modelFromSql("CREATE TABLE t (k TEXT PRIMARY KEY);CREATE TABLE u (k INT PRIMARY KEY);");
        const renames: SchemaRename[] = ["t", "u"].flatMap((name): SchemaRename[] => [
          { kind: "table", from: name, to: `${name}2` },
          { kind: "column", table: name, from: "k", to: "id" },
        ]);
        const steps = ["t2", "u2"].map((name): DataDependentStep => ({ kind: "becomes-rowid", table: name, column: "id" }));
        expect(seededTables(was, steps, renames)).toEqual(["u"]);
      });
    });

    it("leaves out a table by the name a table --rename gives it", () => {
      const step: DataDependentStep = { kind: "becomes-strict", table: "renamed", column: null };

      expect(seededTables(baseline, [step], [{ kind: "table", from: "t", to: "renamed" }])).toEqual(["other"]);
    });

    it("reads a column --rename for the table it names alone, by its old name or its new one, and never as a table's", () => {
      const computed = model([table("t", [key("id"), column("a", "TEXT", { hidden: 3 })]), other]);
      const tightened = (name: string, of: string): DataDependentStep => ({ kind: "not-null", table: name, column: of, defaulted: true });
      const moved: SchemaRename = { kind: "table", from: "t", to: "renamed" };

      expect(seededTables(computed, [tightened("t", "a")], [{ kind: "column", table: "other", from: "a", to: "b" }])).toEqual(["other"]);
      expect(seededTables(computed, [tightened("t", "a")], [{ kind: "column", table: "other", from: "t", to: "x" }])).toEqual(["other"]);
      for (const named of ["t", "renamed"]) {
        const renames: SchemaRename[] = [moved, { kind: "column", table: named, from: "a", to: "b" }];
        expect(seededTables(computed, [tightened("renamed", "b")], renames)).toEqual(["other"]);
      }
    });

    it("seeds a reference whose CHECK it cannot read, rather than NULL", () => {
      const parent = table("parent", [key("id")]);
      const unread = { definition: "P INTEGER CHECK(ABS(P) < 5)", definitionSource: "p INTEGER CHECK (abs(p) < 5)" };
      const child = table("child", [key("id"), column("p", "INTEGER", unread)], [references("parent", ["p"], ["id"])]);

      expect(valuesOf(seedRows(model([parent, child]), [], []).statements, "child")).toEqual({ id: "1", p: "1" });
    });

    describe("a child whose FK points into a left-out table", () => {
      const parent = table("parent", [key("id")]);
      const strict: DataDependentStep = { kind: "becomes-strict", table: "parent", column: null };

      it("is left out when the FK column is NOT NULL in the baseline", () => {
        const child = table("child", [key("id"), required("parent_id")], [references("parent", ["parent_id"], ["id"])]);

        expect(seededTables(model([parent, child]), [strict])).toEqual([]);
      });

      it("is left out when the FK column is its primary key", () => {
        const child = table("child", [key("parent_id")], [references("parent", ["parent_id"], ["id"])]);

        expect(seededTables(model([parent, child]), [strict])).toEqual([]);
      });

      it("is left out when the FK column becomes NOT NULL in the desired schema, by its renamed name", () => {
        const child = table("child", [key("id"), column("parent_id", "INTEGER")], [references("parent", ["parent_id"], ["id"])]);
        const tightened: DataDependentStep = { kind: "not-null", table: "kid", column: "pid", defaulted: false };
        const renames: SchemaRename[] = [
          { kind: "table", from: "child", to: "kid" },
          { kind: "column", table: "child", from: "parent_id", to: "pid" },
        ];

        expect(seededTables(model([parent, child]), [strict, tightened], renames)).toEqual([]);
      });

      it("is left out when any column of a composite FK is NOT NULL", () => {
        const pair = table("pair", [column("a", "INTEGER", { pk: 1 }), column("b", "INTEGER", { pk: 2 })]);
        const child = table("child", [key("id"), column("pa", "INTEGER"), required("pb")], [references("pair", ["pa", "pb"], ["a", "b"])]);

        expect(seededTables(model([pair, child]), [{ kind: "becomes-strict", table: "pair", column: null }])).toEqual([]);
      });

      it("is left out transitively, through a grandchild's required reference", () => {
        const child = table("child", [key("id"), required("parent_id")], [references("parent", ["parent_id"], ["id"])]);
        const grandchild = table("grandchild", [key("id"), required("child_id")], [references("child", ["child_id"], ["id"])]);
        const bystander = table("bystander", [key("id")]);

        expect(seededTables(model([grandchild, child, parent, bystander]), [strict])).toEqual(["bystander"]);
      });

      it("is seeded with the FK column NULL when nothing requires it", () => {
        const child = table("child", [key("id"), column("parent_id", "INTEGER")], [references("parent", ["parent_id"], ["id"])]);

        expect(seedRows(model([parent, child]), [], [strict]).statements).toEqual(['INSERT INTO "child" ("id","parent_id") VALUES (1,NULL);']);
      });
    });

    describe("a child whose FK points at a table the baseline does not hold", () => {
      it("is seeded with the FK column NULL when it is nullable", () => {
        const child = table("child", [key("id"), column("ghost_id", "INTEGER")], [references("ghost", ["ghost_id"], ["id"])]);

        expect(seedRows(model([child]), [], []).statements).toEqual(['INSERT INTO "child" ("id","ghost_id") VALUES (1,NULL);']);
      });

      it("is left out when the FK column is NOT NULL", () => {
        const child = table("child", [key("id"), required("ghost_id")], [references("ghost", ["ghost_id"], ["id"])]);

        expect(seededTables(model([child]))).toEqual([]);
      });
    });
  });
});

const ROOT = "/app";
const BASELINE = `${ROOT}/.forge/scratch/compose/baseline`;
const SEED_FILE = `${BASELINE}/seed.sql`;
const PROOF_FILE = `${BASELINE}/proof.sql`;
const PROOF_SQL = 'CREATE INDEX "parent_a" ON "parent" ("a");\n';

const WATCH_MARKED = `D1_ERROR: bad JSON path: 'forge-fk 3 "child" "parent"': SQLITE_ERROR`;
const WATCH_CLEAN = "D1_ERROR: bad JSON path: 'forge-fk none': SQLITE_ERROR";
const DEFERRED_FK_RESET =
  "Durable Object was reset and rolled back to its last known good state because the application left the database in a state where constraints were violated: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)";
const DEFERRED_FK_OPAQUE = "internal error; reference = unf7bq10q3mobq6tis9d5gbn";
const PARENT_REBUILD = [
  "PRAGMA defer_foreign_keys = true",
  'CREATE TABLE "parent_new" (id INTEGER PRIMARY KEY, a TEXT)',
  'INSERT INTO "parent_new" ("id", "a") SELECT "id", "a" FROM "parent"',
  'DROP TABLE "parent"',
  'ALTER TABLE "parent_new" RENAME TO "parent"',
];

function dbConfig(): DbConfig {
  return {
    root: ROOT,
    configPath: `${ROOT}/wrangler.jsonc`,
    config: {
      name: "app",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "app-db", database_id: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a" }],
    } as WranglerConfig,
    env: null,
    entry: { binding: "DB", databaseName: "app-db", databaseId: "0f8c2a5e-1b2c-4d3e-8f9a-0b1c2d3e4f5a", previewDatabaseId: null },
    target: { place: "local", database: null },
  };
}

const INPUTS: SchemaInputs = {
  migrations: [],
  schemas: [],
  states: [],
  snapshotPath: `${ROOT}/config/db/schema.snapshot.json`,
  snapshot: null,
  claims: [],
};

interface Introspected {
  inventory: Record<string, unknown>[];
  columns: Record<string, unknown>[];
  foreignKeys: Record<string, unknown>[];
}

interface DeclaredTable {
  name: string;
  sql: string;
  columns: { name: string; type: string; notnull?: boolean; pk?: number; dflt?: string; hidden?: number }[];
  references?: { from: string; parent: string; to: string }[];
}

function introspected(tables: DeclaredTable[]): Introspected {
  return {
    inventory: tables.map((t) => ({ type: "table", name: t.name, tbl_name: t.name, sql: t.sql })),
    columns: tables.flatMap((t) =>
      t.columns.map((c, cid) => ({
        tbl: t.name,
        cid,
        name: c.name,
        type: c.type,
        notnull: c.notnull === true ? 1 : 0,
        dflt_value: c.dflt ?? null,
        pk: c.pk ?? 0,
        hidden: c.hidden ?? 0,
      })),
    ),
    foreignKeys: tables.flatMap((t) =>
      (t.references ?? []).map((r, id) => ({
        tbl: t.name,
        id,
        seq: 0,
        parent: r.parent,
        from: r.from,
        to: r.to,
        on_update: "NO ACTION",
        on_delete: "NO ACTION",
      })),
    ),
  };
}

const assembled = (rows: Introspected) => assembleSchemaModel({ ...rows, indexList: [], indexColumns: [] });

const PARENT: DeclaredTable = {
  name: "parent",
  sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a TEXT)",
  columns: [
    { name: "id", type: "INTEGER", pk: 1 },
    { name: "a", type: "TEXT" },
  ],
};
const CHILD: DeclaredTable = {
  name: "child",
  sql: "CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent (id), note TEXT CHECK (note <> 'forge-seed'))",
  columns: [
    { name: "id", type: "INTEGER", pk: 1 },
    { name: "parent_id", type: "INTEGER" },
    { name: "note", type: "TEXT" },
  ],
  references: [{ from: "parent_id", parent: "parent", to: "id" }],
};
const fixedFamily = introspected([CHILD, PARENT]);

type Stored = Record<string, Record<string, string>[]>;

const SEEDED_FAMILY: Stored = { parent: [{ id: "1", a: "'forge-seed'" }], child: [{ id: "1", parent_id: "1", note: "NULL" }] };

const unquoteIdentifier = (text: string) => text.replaceAll('""', '"');

function survivalAnswer(statement: string, stored: Stored): Record<string, unknown>[] {
  const from = /FROM "((?:[^"]|"")+)"$/.exec(statement)?.[1];
  const rows = from === undefined ? [] : (stored[unquoteIdentifier(from)] ?? []);
  const selected = [...statement.matchAll(/quote\("((?:[^"]|"")+)"\) AS "((?:[^"]|"")+)"/g)];
  return rows.map((row) =>
    Object.fromEntries(selected.map(([, quoted = "", alias = ""]) => [unquoteIdentifier(alias), row[unquoteIdentifier(quoted)] ?? "NULL"])),
  );
}

const SURVIVAL_READ = /^SELECT (?:quote\(|NULL AS "row")/;

interface Fake {
  readonly run: DbRunContext;
  readonly io: FakeDbIo;
  readonly timeline: string[];
  readonly reads: { empty: string[]; seeded: string[]; migrated: string[] };
}

function proving(sides: {
  after: Introspected;
  seeded?: Stored;
  stored?: Stored;
  seedFails?: (statement: string) => Error | null;
  proofFails?: Error;
  watchFails?: Error;
}): Fake {
  const io = createFakeDbIo();
  const config = dbConfig();
  const run: DbRunContext = { config, home: appHome(config), io, host: {}, json: false, yes: true, style: stylePlain, print: () => {} };
  const timeline: string[] = [];
  const reads: Fake["reads"] = { empty: [], seeded: [], migrated: [] };
  let state: keyof Fake["reads"] = "empty";
  const close = io.closeD1.bind(io);
  io.closeD1 = (home) => {
    timeline.push("replay");
    state = "empty";
    return close(home);
  };
  let current: string | null = null;
  let watching: string | null = null;
  const d1 = io.d1.bind(io);
  io.d1 = async (home, sql) => {
    current = sql.length === 1 ? ([...io.files].find(([, text]) => text === sql[0])?.[0] ?? null) : null;
    watching = null;
    for (const [path, text] of io.files) {
      if (sql.length === 1 && sql[0] === foreignKeyWatch(await io.splitD1(home, text))) watching = path;
    }
    const survival = current === null && watching === null && sql.every((statement) => SURVIVAL_READ.test(statement));
    timeline.push(current !== null ? basename(current) : watching !== null ? `watch ${basename(watching)}` : survival ? "survival read" : "query");
    if (survival) reads[state].push(...sql);
    const answer = await d1(home, sql);
    if (current === SEED_FILE) state = "seeded";
    if (current === PROOF_FILE) state = "migrated";
    return answer;
  };
  io.d1Rules.push({
    match: () => true,
    reply: (statement) => {
      if (current === SEED_FILE) {
        const failure = sides.seedFails?.(statement) ?? null;
        if (failure !== null) throw failure;
        return [];
      }
      if (current === PROOF_FILE) {
        if (sides.proofFails !== undefined) throw sides.proofFails;
        return [];
      }
      if (watching !== null) throw sides.watchFails ?? new Error(WATCH_CLEAN);
      if (!statement.startsWith("SELECT")) return [];
      const introspection = schemaModelRows(statement, sides.after);
      if (introspection.length > 0 || statement.includes("sqlite_master")) return introspection;
      const held = { empty: {}, seeded: sides.seeded ?? SEEDED_FAMILY, migrated: sides.stored ?? {} }[state];
      return survivalAnswer(statement, held);
    },
  });
  return { run, io, timeline, reads };
}

const proof = (baseline: SchemaModel, desired: SchemaModel, over: { renames?: SchemaRename[]; steps?: DataDependentStep[] } = {}) => ({
  sql: PROOF_SQL,
  baseline,
  desired,
  renames: over.renames ?? [],
  steps: over.steps ?? [],
});

const constraintError = (detail: string, extended: string) => new Error(`D1_ERROR: ${detail}: SQLITE_CONSTRAINT (extended: ${extended})`);

describe("proveComposed()", () => {
  const family = assembled(fixedFamily);

  it("commits the seed, reads every seeded table in one batch, applies the migration, then reads the model and the seeded tables again, answering no warning", async () => {
    const { run, io, timeline, reads } = proving({ after: fixedFamily, stored: SEEDED_FAMILY });

    const outcome = await proveComposed(run, INPUTS, proof(family, family));

    expect(outcome).toEqual({ model: family, warnings: [] });
    expect(timeline).toEqual(["replay", "seed.sql", "survival read", "proof.sql", "query", "survival read"]);
    expect({ empty: reads.empty.length, seeded: reads.seeded.length, migrated: reads.migrated.length }).toEqual({
      empty: 0,
      seeded: 2,
      migrated: 2,
    });
    expect(io.files.get(SEED_FILE)).toBe(
      "PRAGMA defer_foreign_keys = true;\n\n" +
        `INSERT INTO "parent" ("id","a") VALUES (1,'forge-seed');\n` +
        `INSERT OR IGNORE INTO "child" ("id","parent_id","note") VALUES (1,1,'forge-seed');\n` +
        `INSERT INTO "child" ("id","parent_id","note") SELECT 1,1,NULL WHERE NOT EXISTS (SELECT 1 FROM "child");\n`,
    );
    expect(io.files.get(PROOF_FILE)).toBe(PROOF_SQL);
  });

  it("writes no seed for a baseline with no tables, and runs no survival read", async () => {
    const { run, io, timeline } = proving({ after: fixedFamily });

    await expect(proveComposed(run, INPUTS, proof(model([]), family))).resolves.toEqual({ model: family, warnings: [] });
    expect(timeline).toEqual(["replay", "proof.sql", "query"]);
    expect(io.files.has(SEED_FILE)).toBe(false);
  });

  it("sends no seed statement through a pragma_ table-valued read", async () => {
    const { run, io } = proving({ after: fixedFamily, stored: SEEDED_FAMILY });

    await proveComposed(run, INPUTS, proof(family, family));

    const seeded = io.d1Calls.filter((call) => call.source === SEED_FILE).flatMap((call) => call.statements);
    expect(seeded.length).toBe(4);
    expect(seeded.filter((statement) => statement.includes("pragma_"))).toEqual([]);
  });

  it("resolves with the warning, never throwing, over a baseline whose CHECK requires values the seed cannot write", async () => {
    const LEDGER: DeclaredTable = {
      name: "ledger",
      sql: "CREATE TABLE ledger (id INTEGER PRIMARY KEY, amount INTEGER CHECK (amount >= 10000000000000000), s TEXT CHECK (length(s) >= 100000000000))",
      columns: [
        { name: "id", type: "INTEGER", pk: 1 },
        { name: "amount", type: "INTEGER" },
        { name: "s", type: "TEXT" },
      ],
    };
    const ledger = introspected([LEDGER]);
    const refusal = constraintError("CHECK constraint failed: amount >= 10000000000000000", "SQLITE_CONSTRAINT_CHECK");
    const { run } = proving({ after: ledger, seedFails: (statement) => (statement.startsWith("INSERT") ? refusal : null) });

    const outcome = await proveComposed(run, INPUTS, proof(assembled(ledger), assembled(ledger)));

    expect(outcome.warnings).toEqual(["warning: the proof ran without rows — seeding ledger failed: CHECK amount >= 10000000000000000"]);
  });

  describe("a seed the baseline refuses with a row constraint", () => {
    const cases: { name: string; error: Error; warning: string; watched?: true }[] = [
      {
        name: "a CHECK, owned by the table whose DDL holds its expression",
        error: constraintError("CHECK constraint failed: note <> 'forge-seed'", "SQLITE_CONSTRAINT_CHECK"),
        warning: "warning: the proof ran without rows — seeding child failed: CHECK note <> 'forge-seed'",
      },
      {
        name: "a UNIQUE, owned by the table it names",
        error: constraintError("UNIQUE constraint failed: child.note", "SQLITE_CONSTRAINT_UNIQUE"),
        warning: "warning: the proof ran without rows — seeding child failed: UNIQUE child.note",
      },
      {
        name: "a NOT NULL, owned by the table it names",
        error: constraintError("NOT NULL constraint failed: parent.a", "SQLITE_CONSTRAINT_NOTNULL"),
        warning: "warning: the proof ran without rows — seeding parent failed: NOT NULL parent.a",
      },
      {
        name: "a bare FOREIGN KEY, which names no table",
        error: constraintError("FOREIGN KEY constraint failed", "SQLITE_CONSTRAINT_FOREIGNKEY"),
        warning: "warning: the proof ran without rows — seeding the baseline failed: FOREIGN KEY",
        watched: true,
      },
      {
        name: "a trigger's RAISE, which says no 'constraint failed' and is owned by the trigger's table",
        error: constraintError("refused by guard", "SQLITE_CONSTRAINT_TRIGGER"),
        warning: "warning: the proof ran without rows — seeding child failed: refused by guard (SQLITE_CONSTRAINT_TRIGGER)",
      },
    ];
    const guarded: SchemaModel = {
      ...family,
      triggers: [
        {
          name: "child_guard",
          table: "child",
          sql: "CREATE TRIGGER child_guard BEFORE INSERT ON child BEGIN SELECT RAISE(ABORT, 'refused by guard'); END",
          normalized: "",
        },
      ],
    };

    it("names the table or trigger that holds the refused expression, past one listed before it that does not", async () => {
      const LAST: DeclaredTable = {
        name: "z_last",
        sql: "CREATE TABLE z_last (id INTEGER PRIMARY KEY, n INTEGER CHECK (abs(n) > 5))",
        columns: [
          { name: "id", type: "INTEGER", pk: 1 },
          { name: "n", type: "INTEGER" },
        ],
      };
      const after = introspected([PARENT, LAST]);
      const trigger = (name: string, on: string, message: string) => ({
        name,
        table: on,
        sql: `CREATE TRIGGER ${name} BEFORE INSERT ON ${on} BEGIN SELECT RAISE(ABORT, '${message}'); END`,
        normalized: "",
      });
      const baseline: SchemaModel = {
        ...assembled(after),
        triggers: [trigger("first", "parent", "refused by first"), trigger("second", "z_last", "refused by second")],
      };
      const warningsFor = async (error: Error) => {
        const { run } = proving({ after, seedFails: (statement) => (statement.startsWith("INSERT") ? error : null) });
        return (await proveComposed(run, INPUTS, proof(baseline, assembled(after)))).warnings;
      };

      expect([
        await warningsFor(constraintError("CHECK constraint failed: abs(n) > 5", "SQLITE_CONSTRAINT_CHECK")),
        await warningsFor(constraintError("refused by second", "SQLITE_CONSTRAINT_TRIGGER")),
      ]).toEqual([
        ["warning: the proof ran without rows — seeding z_last failed: CHECK abs(n) > 5"],
        ["warning: the proof ran without rows — seeding z_last failed: refused by second (SQLITE_CONSTRAINT_TRIGGER)"],
      ]);
    });

    it("names no table or trigger the seed left out, though it holds the refused expression too", async () => {
      const LEFT: DeclaredTable = { ...PARENT, name: "a_left", sql: "CREATE TABLE a_left (id INTEGER PRIMARY KEY, a TEXT CHECK (abs(a) > 5))" };
      const HELD: DeclaredTable = { ...LEFT, name: "held", sql: LEFT.sql.replace("a_left", "held") };
      const after = introspected([LEFT, HELD]);
      const trigger = (name: string, on: string) => ({
        name,
        table: on,
        sql: `CREATE TRIGGER ${name} BEFORE INSERT ON ${on} BEGIN SELECT RAISE(ABORT, 'refused'); END`,
        normalized: "",
      });
      const baseline: SchemaModel = { ...assembled(after), triggers: [trigger("first", "a_left"), trigger("second", "held")] };
      const steps: DataDependentStep[] = [{ kind: "becomes-strict", table: "a_left", column: null }];
      const warningsFor = async (error: Error) => {
        const { run } = proving({ after, seedFails: (statement) => (statement.startsWith("INSERT") ? error : null) });
        return (await proveComposed(run, INPUTS, proof(baseline, assembled(after), { steps }))).warnings;
      };

      expect([
        await warningsFor(constraintError("CHECK constraint failed: abs(a) > 5", "SQLITE_CONSTRAINT_CHECK")),
        await warningsFor(constraintError("refused", "SQLITE_CONSTRAINT_TRIGGER")),
      ]).toEqual([
        ["warning: the proof ran without rows — seeding held failed: CHECK abs(a) > 5"],
        ["warning: the proof ran without rows — seeding held failed: refused (SQLITE_CONSTRAINT_TRIGGER)"],
      ]);
    });

    for (const { name, error, warning, watched } of cases) {
      it(`falls back to an empty replay and warns once: ${name}`, async () => {
        const { run, timeline } = proving({ after: fixedFamily, seedFails: (statement) => (statement.startsWith("INSERT") ? error : null) });

        const outcome = await proveComposed(run, INPUTS, proof(guarded, family));

        expect(outcome).toEqual({ model: family, warnings: [warning] });
        expect(timeline).toEqual(["replay", "seed.sql", ...(watched ? ["watch seed.sql"] : []), "replay", "proof.sql", "query"]);
      });
    }
  });

  describe("a seed refused at commit on a deferred foreign key", () => {
    const seedFails = (statement: string) => (statement.startsWith("INSERT") ? new Error(DEFERRED_FK_OPAQUE) : null);

    for (const [shape, refusal] of [
      ["opaque", DEFERRED_FK_OPAQUE],
      ["reset", DEFERRED_FK_RESET],
    ] as const) {
      it(`falls back to an empty replay and warns once, naming the table the watch found the orphan in (${shape} refusal)`, async () => {
        const watchFails = new Error(`D1_ERROR: bad JSON path: 'forge-fk 2 "audit" "parent"': SQLITE_ERROR`);
        const refused = (statement: string) => (statement.startsWith("INSERT") ? new Error(refusal) : null);
        const { run, timeline } = proving({ after: fixedFamily, seedFails: refused, watchFails });

        const outcome = await proveComposed(run, INPUTS, proof(family, family));

        expect(outcome).toEqual({ model: family, warnings: ["warning: the proof ran without rows — seeding audit failed: FOREIGN KEY"] });
        expect(timeline).toEqual(["replay", "seed.sql", "watch seed.sql", "replay", "proof.sql", "query"]);
      });
    }

    it("rethrows the opaque refusal, applying nothing, when the watch reaches its sentinel", async () => {
      const { run, timeline } = proving({ after: fixedFamily, seedFails });

      await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(
        new CliError("external", `loading ${SEED_FILE} against scratch:compose-baseline (app-db-compose-baseline) failed:\n${DEFERRED_FK_OPAQUE}`),
      );
      expect(timeline).toEqual(["replay", "seed.sql", "watch seed.sql"]);
    });
  });

  describe("a seed that fails other than on a row constraint", () => {
    const cases: { name: string; error: Error }[] = [
      { name: "a non-constraint error", error: new Error("D1_ERROR: no such table: parent: SQLITE_ERROR") },
      { name: "a constraint with no extended code", error: new Error("D1_ERROR: UNIQUE constraint failed: child.note: SQLITE_CONSTRAINT") },
    ];

    for (const { name, error } of cases) {
      it(`rethrows ${name}, applying nothing`, async () => {
        const { run, timeline } = proving({ after: fixedFamily, seedFails: () => error });

        await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(
          new CliError("external", `loading ${SEED_FILE} against scratch:compose-baseline (app-db-compose-baseline) failed:\n${error.message}`),
        );
        expect(timeline).toEqual(["replay", "seed.sql"]);
      });
    }
  });

  it("refuses a migration that does not apply to the seeded baseline", async () => {
    const { run } = proving({ after: fixedFamily, proofFails: new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT") });

    await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(
      new CliError(
        "invalid-args",
        "the composed migration does not apply to the baseline — this is a forge bug, and the file was not written:\n" +
          `loading ${PROOF_FILE} against scratch:compose-baseline (app-db-compose-baseline) failed:\nD1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT`,
      ),
    );
  });

  describe("a commit refused on a deferred foreign key", () => {
    const REFUSED = "the composed migration does not apply to the baseline — this is a forge bug, and the file was not written:";
    const loading = (detail: string) => `loading ${PROOF_FILE} against scratch:compose-baseline (app-db-compose-baseline) failed:\n${detail}`;
    const DIAGNOSIS = 'FOREIGN KEY constraint failed: child first held a row with no match in parent after `DROP TABLE "parent"`';
    const rebuild = () => ({ ...proof(family, family), sql: `${PARENT_REBUILD.join(";\n")};\n` });

    const named: { name: string; detail: string }[] = [
      { name: "the opaque internal error of workerd 1.20261019", detail: DEFERRED_FK_OPAQUE },
      { name: "the reset-and-rolled-back message of wrangler 4.136", detail: DEFERRED_FK_RESET },
    ];
    for (const { name, detail } of named) {
      it(`replays the proof under the watch and names the violation ahead of ${name}`, async () => {
        const { run, io, timeline } = proving({ after: fixedFamily, proofFails: new Error(detail), watchFails: new Error(WATCH_MARKED) });

        await expect(proveComposed(run, INPUTS, rebuild())).rejects.toThrow(
          new CliError("invalid-args", `${REFUSED}\n${loading(`${DIAGNOSIS}\n${detail}`)}`),
        );
        expect(timeline).toEqual(["replay", "seed.sql", "survival read", "proof.sql", "watch proof.sql"]);
        expect([...io.files.keys()].filter((path) => path.endsWith(".sql"))).toEqual([SEED_FILE, PROOF_FILE]);
      });
    }

    it("keeps the original detail alone when the watch reaches its sentinel", async () => {
      const { run, timeline } = proving({ after: fixedFamily, proofFails: new Error(DEFERRED_FK_OPAQUE) });

      await expect(proveComposed(run, INPUTS, rebuild())).rejects.toThrow(
        new CliError("invalid-args", `${REFUSED}\n${loading(DEFERRED_FK_OPAQUE)}`),
      );
      expect(timeline).toEqual(["replay", "seed.sql", "survival read", "proof.sql", "watch proof.sql"]);
    });

    const unwatched: { name: string; detail: string }[] = [
      { name: "a statement error", detail: "D1_ERROR: no such table: parent: SQLITE_ERROR" },
      { name: "an internal error D1 prefixes, the busy shape", detail: "D1_ERROR: internal error; reference = abc" },
    ];
    for (const { name, detail } of unwatched) {
      it(`runs no watch for ${name}, keeping the original detail`, async () => {
        const { run, timeline } = proving({ after: fixedFamily, proofFails: new Error(detail), watchFails: new Error(WATCH_MARKED) });

        await expect(proveComposed(run, INPUTS, rebuild())).rejects.toThrow(new CliError("invalid-args", `${REFUSED}\n${loading(detail)}`));
        expect(timeline).toEqual(["replay", "seed.sql", "survival read", "proof.sql"]);
      });
    }
  });

  it("refuses a migration that does not produce the declared schema", async () => {
    const { run } = proving({ after: introspected([PARENT]), stored: SEEDED_FAMILY });

    await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(
      new CliError(
        "invalid-args",
        "the composed migration does not produce the declared schema — this is a forge bug, and the file was not written:\n" +
          "  table child: in the declared schema, not in after the migration",
      ),
    );
  });

  describe("the survival check", () => {
    const lost = (lines: string[]) =>
      new CliError(
        "invalid-args",
        `the composed migration does not keep the rows it was proven over — this is a forge bug, and the file was not written:\n  ${lines.join("\n  ")}`,
      );

    it("refuses a seeded value that reads back changed, naming the table, column, seeded and read values", async () => {
      const { run } = proving({ after: fixedFamily, stored: { ...SEEDED_FAMILY, parent: [{ id: "1", a: "NULL" }] } });

      await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(lost(["parent.a was seeded 'forge-seed' and reads NULL"]));
    });

    it("refuses a seeded row that is gone", async () => {
      const { run } = proving({ after: fixedFamily, stored: { parent: SEEDED_FAMILY.parent ?? [] } });

      await expect(proveComposed(run, INPUTS, proof(family, family))).rejects.toThrow(
        lost(["a row seeded into child is gone: id = 1, parent_id = 1, note = NULL"]),
      );
    });

    for (const [kind, hidden] of [
      ["VIRTUAL", 2],
      ["STORED", 3],
    ] as const) {
      it(`refuses a ${kind} generated column made ordinary whose computed value reads back changed`, async () => {
        const generated: SchemaModel = {
          ...family,
          tables: family.tables.map((held) => ({ ...held, columns: held.columns.map((c) => (c.name === "a" ? { ...c, hidden } : c)) })),
        };
        const { run } = proving({ after: fixedFamily, stored: { ...SEEDED_FAMILY, parent: [{ id: "1", a: "NULL" }] } });

        await expect(proveComposed(run, INPUTS, proof(generated, family))).rejects.toThrow(
          lost(["parent.a was seeded 'forge-seed' and reads NULL"]),
        );
      });
    }

    it("compares a column whose type is only respelled, which converts nothing", async () => {
      const respelled = introspected([
        {
          ...PARENT,
          sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a VARCHAR)",
          columns: [PARENT.columns[0] ?? { name: "id", type: "INTEGER" }, { name: "a", type: "VARCHAR" }],
        },
        CHILD,
      ]);
      const { run } = proving({ after: respelled, stored: { ...SEEDED_FAMILY, parent: [{ id: "1", a: "NULL" }] } });

      await expect(proveComposed(run, INPUTS, proof(family, assembled(respelled)))).rejects.toThrow(
        lost(["parent.a was seeded 'forge-seed' and reads NULL"]),
      );
    });

    it("skips an ordinary column made generated, whose values are computed anew", async () => {
      const computed = introspected([
        {
          ...PARENT,
          sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a TEXT AS (id))",
          columns: [PARENT.columns[0] ?? { name: "id", type: "INTEGER" }, { name: "a", type: "TEXT", hidden: 2 }],
        },
        CHILD,
      ]);
      const { run } = proving({ after: computed, stored: { ...SEEDED_FAMILY, parent: [{ id: "1", a: "'1'" }] } });

      await expect(proveComposed(run, INPUTS, proof(family, assembled(computed)))).resolves.toEqual({ model: assembled(computed), warnings: [] });
    });

    it("skips a column whose declared type changed", async () => {
      const retyped = introspected([
        {
          ...PARENT,
          sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a INTEGER)",
          columns: [PARENT.columns[0] ?? { name: "id", type: "INTEGER" }, { name: "a", type: "INTEGER" }],
        },
        CHILD,
      ]);
      const { run } = proving({ after: retyped, stored: { ...SEEDED_FAMILY, parent: [{ id: "1", a: "0" }] } });

      await expect(proveComposed(run, INPUTS, proof(family, assembled(retyped)))).resolves.toEqual({ model: assembled(retyped), warnings: [] });
    });

    it("skips an ANY column whose table stops being STRICT, since the copy converts the value it was given", async () => {
      const loose = introspected([
        {
          ...PARENT,
          sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY, a ANY CHECK (a IN ('2')))",
          columns: [PARENT.columns[0] ?? { name: "id", type: "INTEGER" }, { name: "a", type: "ANY" }],
        },
        CHILD,
      ]);
      const desired = assembled(loose);
      const strict: SchemaModel = { ...desired, tables: desired.tables.map((held) => ({ ...held, strict: held.name === "parent" })) };
      const seeded = { ...SEEDED_FAMILY, parent: [{ id: "1", a: "'2'" }] };
      const { run } = proving({ after: loose, seeded, stored: { ...seeded, parent: [{ id: "1", a: "2" }] } });

      await expect(proveComposed(run, INPUTS, proof(strict, desired))).resolves.toEqual({ model: desired, warnings: [] });
    });

    it("skips a column the desired schema drops, and reads nothing for a dropped table", async () => {
      const slim = introspected([
        { ...PARENT, sql: "CREATE TABLE parent (id INTEGER PRIMARY KEY)", columns: [{ name: "id", type: "INTEGER", pk: 1 }] },
      ]);
      const { run } = proving({ after: slim, stored: { parent: [{ id: "1" }] } });

      await expect(proveComposed(run, INPUTS, proof(family, assembled(slim)))).resolves.toEqual({ model: assembled(slim), warnings: [] });
    });

    describe("under a table and a column --rename", () => {
      const POSTS: DeclaredTable = {
        name: "posts",
        sql: "CREATE TABLE posts (id INTEGER PRIMARY KEY, body TEXT)",
        columns: [
          { name: "id", type: "INTEGER", pk: 1 },
          { name: "body", type: "TEXT" },
        ],
      };
      const ARTICLES = introspected([
        {
          name: "articles",
          sql: "CREATE TABLE articles (id INTEGER PRIMARY KEY, content TEXT)",
          columns: [
            { name: "id", type: "INTEGER", pk: 1 },
            { name: "content", type: "TEXT" },
          ],
        },
      ]);
      const renames: SchemaRename[] = [
        { kind: "table", from: "posts", to: "articles" },
        { kind: "column", table: "posts", from: "body", to: "content" },
      ];
      const baseline = assembled(introspected([POSTS]));
      const seeded: Stored = { posts: [{ id: "1", body: "'forge-seed'" }] };

      it("reads the seeded row back under its new names", async () => {
        const { run } = proving({ after: ARTICLES, seeded, stored: { articles: [{ id: "1", content: "'forge-seed'" }] } });

        await expect(proveComposed(run, INPUTS, proof(baseline, assembled(ARTICLES), { renames }))).resolves.toEqual({
          model: assembled(ARTICLES),
          warnings: [],
        });
      });

      it("names a lost value by its new names", async () => {
        const { run } = proving({ after: ARTICLES, seeded, stored: { articles: [{ id: "1", content: "NULL" }] } });

        await expect(proveComposed(run, INPUTS, proof(baseline, assembled(ARTICLES), { renames }))).rejects.toThrow(
          lost(["articles.content was seeded 'forge-seed' and reads NULL"]),
        );
      });

      it("reads the table under its baseline names before the migration and its new names after, aliased to the new names both times", async () => {
        const { run, reads } = proving({ after: ARTICLES, seeded, stored: { articles: [{ id: "1", content: "'forge-seed'" }] } });

        await proveComposed(run, INPUTS, proof(baseline, assembled(ARTICLES), { renames }));

        expect(reads).toEqual({
          empty: [],
          seeded: ['SELECT quote("id") AS "id", quote("body") AS "content" FROM "posts"'],
          migrated: ['SELECT quote("id") AS "id", quote("content") AS "content" FROM "articles"'],
        });
      });
    });

    describe("against what the seed left, a baseline trigger's writes included", () => {
      const TRAIL = introspected([
        {
          name: "audit",
          sql: "CREATE TABLE audit (id INTEGER PRIMARY KEY, action TEXT)",
          columns: [
            { name: "id", type: "INTEGER", pk: 1 },
            { name: "action", type: "TEXT" },
          ],
        },
        {
          name: "orders",
          sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT)",
          columns: [
            { name: "id", type: "INTEGER", pk: 1 },
            { name: "note", type: "TEXT" },
          ],
        },
      ]);
      const trail = assembled(TRAIL);
      const orders = [{ id: "1", note: "'forge-seed'" }];
      const seeded: Stored = {
        audit: [
          { id: "1", action: "'forge-seed'" },
          { id: "2", action: "'created'" },
        ],
        orders,
      };

      it("accepts a row a trigger added to another seeded table during seeding", async () => {
        const { run } = proving({ after: TRAIL, seeded, stored: seeded });

        await expect(proveComposed(run, INPUTS, proof(trail, trail))).resolves.toEqual({ model: trail, warnings: [] });
      });

      it("accepts the same rows read back in another order", async () => {
        const { run } = proving({ after: TRAIL, seeded, stored: { audit: [...(seeded.audit ?? [])].reverse(), orders } });

        await expect(proveComposed(run, INPUTS, proof(trail, trail))).resolves.toEqual({ model: trail, warnings: [] });
      });

      it("accepts a value a trigger rewrote during seeding", async () => {
        const COUNTED = introspected([
          {
            name: "users",
            sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, order_count INTEGER)",
            columns: [
              { name: "id", type: "INTEGER", pk: 1 },
              { name: "order_count", type: "INTEGER" },
            ],
          },
        ]);
        const counted: Stored = { users: [{ id: "1", order_count: "2" }] };
        const { run } = proving({ after: COUNTED, seeded: counted, stored: counted });

        await expect(proveComposed(run, INPUTS, proof(assembled(COUNTED), assembled(COUNTED)))).resolves.toEqual({
          model: assembled(COUNTED),
          warnings: [],
        });
      });

      const refusals: { name: string; audit: Record<string, string>[]; lines: string[] }[] = [
        {
          name: "pairs a changed row with the row it held by primary key, naming the changed value",
          audit: [
            { id: "1", action: "'forge-seed'" },
            { id: "2", action: "'deleted'" },
          ],
          lines: ["audit.action was seeded 'created' and reads 'deleted'"],
        },
        {
          name: "names a changed value and an added row apart",
          audit: [
            { id: "1", action: "'forge-seed'" },
            { id: "2", action: "'deleted'" },
            { id: "3", action: "'created'" },
          ],
          lines: ["audit.action was seeded 'created' and reads 'deleted'", "audit holds a row it was not seeded with: id = 3, action = 'created'"],
        },
        {
          name: "names a row the trigger wrote that is gone",
          audit: [{ id: "1", action: "'forge-seed'" }],
          lines: ["a row seeded into audit is gone: id = 2, action = 'created'"],
        },
        {
          name: "names a row the table holds that it did not hold before the migration",
          audit: [
            { id: "1", action: "'forge-seed'" },
            { id: "2", action: "'created'" },
            { id: "3", action: "'created'" },
          ],
          lines: ["audit holds a row it was not seeded with: id = 3, action = 'created'"],
        },
        {
          name: "reports a row whose primary key changed as one gone and one extra",
          audit: [
            { id: "1", action: "'forge-seed'" },
            { id: "3", action: "'created'" },
          ],
          lines: [
            "a row seeded into audit is gone: id = 2, action = 'created'",
            "audit holds a row it was not seeded with: id = 3, action = 'created'",
          ],
        },
      ];
      for (const { name, audit, lines } of refusals) {
        it(`refuses, and ${name}`, async () => {
          const { run } = proving({ after: TRAIL, seeded, stored: { audit, orders } });

          await expect(proveComposed(run, INPUTS, proof(trail, trail))).rejects.toThrow(lost(lines));
        });
      }
    });

    describe("a table with no row identity", () => {
      const LOG = introspected([
        {
          name: "log",
          sql: "CREATE TABLE log (action TEXT, at TEXT)",
          columns: [
            { name: "action", type: "TEXT" },
            { name: "at", type: "TEXT" },
          ],
        },
      ]);
      const log = assembled(LOG);
      const row = { action: "'forge-seed'", at: "'forge-seed'" };
      const seeded: Stored = { log: [row, row] };

      it("accepts identical rows read back as many times as they were held", async () => {
        const { run } = proving({ after: LOG, seeded, stored: { log: [row, row] } });

        await expect(proveComposed(run, INPUTS, proof(log, log))).resolves.toEqual({ model: log, warnings: [] });
      });

      it("refuses one of two identical rows gone", async () => {
        const { run } = proving({ after: LOG, seeded, stored: { log: [row] } });

        await expect(proveComposed(run, INPUTS, proof(log, log))).rejects.toThrow(
          lost(["a row seeded into log is gone: action = 'forge-seed', at = 'forge-seed'"]),
        );
      });

      it("refuses a changed row with no primary key as one gone and one extra", async () => {
        const { run } = proving({ after: LOG, seeded, stored: { log: [row, { action: "'forge-seed'", at: "NULL" }] } });

        await expect(proveComposed(run, INPUTS, proof(log, log))).rejects.toThrow(
          lost([
            "a row seeded into log is gone: action = 'forge-seed', at = 'forge-seed'",
            "log holds a row it was not seeded with: action = 'forge-seed', at = NULL",
          ]),
        );
      });

      it("pairs no row by a primary key the desired schema keeps only part of", async () => {
        const PAIR = introspected([
          {
            name: "pair",
            sql: "CREATE TABLE pair (a INTEGER, b INTEGER, note TEXT, PRIMARY KEY (a, b))",
            columns: [
              { name: "a", type: "INTEGER", pk: 1 },
              { name: "b", type: "INTEGER", pk: 2 },
              { name: "note", type: "TEXT" },
            ],
          },
        ]);
        const HALVED = introspected([
          {
            name: "pair",
            sql: "CREATE TABLE pair (a INTEGER, note TEXT)",
            columns: [
              { name: "a", type: "INTEGER" },
              { name: "note", type: "TEXT" },
            ],
          },
        ]);
        const { run } = proving({
          after: HALVED,
          seeded: { pair: [{ a: "1", b: "1", note: "'forge-seed'" }] },
          stored: { pair: [{ a: "1", note: "NULL" }] },
        });

        await expect(proveComposed(run, INPUTS, proof(assembled(PAIR), assembled(HALVED)))).rejects.toThrow(
          lost(["a row seeded into pair is gone: a = 1, note = 'forge-seed'", "pair holds a row it was not seeded with: a = 1, note = NULL"]),
        );
      });

      it("reads the value of a table's only column, and a bare row where that column is not kept", async () => {
        const only = (type: string) => introspected([{ name: "t", sql: `CREATE TABLE t (a ${type})`, columns: [{ name: "a", type }] }]);
        const held: Stored = { t: [{ a: "'forge-seed'" }] };
        const readsOf = async (after: Introspected) => {
          const { run, reads } = proving({ after, seeded: held, stored: held });
          await proveComposed(run, INPUTS, proof(assembled(only("TEXT")), assembled(after)));
          return [reads.seeded, reads.migrated];
        };

        expect(await readsOf(only("TEXT"))).toEqual([['SELECT quote("a") AS "a" FROM "t"'], ['SELECT quote("a") AS "a" FROM "t"']]);
        expect(await readsOf(only("INTEGER"))).toEqual([['SELECT NULL AS "row" FROM "t"'], ['SELECT NULL AS "row" FROM "t"']]);
      });

      it("still counts the rows of a table none of whose columns is kept", async () => {
        const RETYPED = introspected([{ name: "t", sql: "CREATE TABLE t (a INTEGER)", columns: [{ name: "a", type: "INTEGER" }] }]);
        const { run } = proving({ after: RETYPED, seeded: { t: [{ a: "'forge-seed'" }] }, stored: {} });

        await expect(
          proveComposed(
            run,
            INPUTS,
            proof(
              assembled(introspected([{ name: "t", sql: "CREATE TABLE t (a TEXT)", columns: [{ name: "a", type: "TEXT" }] }])),
              assembled(RETYPED),
            ),
          ),
        ).rejects.toThrow(lost(["a row seeded into t is gone"]));
      });
    });
  });
});
