import { describe, expect, it } from "bun:test";

import { diffSchemaModels, parseSchemaRename } from "./diff";
import { emitMigrationSql, orderTablesByForeignKeys, rebuildClosure } from "./emit";
import { assembleSchemaModel, describeSchemaDifference } from "./introspect";
import { modelFromSql, modelOf, sqliteHolding, twoTableRows } from "./introspect.fixture";
import { splitCreateTableBody } from "./normalize";
import type { SchemaModel, SchemaTable } from "./types";

const baseline = assembleSchemaModel(twoTableRows());
const users = baseline.tables[1] as SchemaTable;
const posts = baseline.tables[0] as SchemaTable;

describe("orderTablesByForeignKeys()", () => {
  it("puts a parent before its child, then name order", () => {
    expect(orderTablesByForeignKeys([posts, users]).map((table) => table.name)).toEqual(["users", "posts"]);
  });

  it("falls back to name order on a cycle", () => {
    const a: SchemaTable = {
      ...users,
      name: "a",
      foreignKeys: [{ table: "b", from: ["id"], to: ["id"], onUpdate: "NO ACTION", onDelete: "NO ACTION" }],
    };
    const b: SchemaTable = {
      ...users,
      name: "b",
      foreignKeys: [{ table: "a", from: ["id"], to: ["id"], onUpdate: "NO ACTION", onDelete: "NO ACTION" }],
    };
    expect(orderTablesByForeignKeys([b, a]).map((table) => table.name)).toEqual(["a", "b"]);
  });

  it("orders unrelated tables by code point rather than by UTF-16 unit", () => {
    const astral: SchemaTable = { ...users, name: "t\u{1F600}", foreignKeys: [] };
    const bmp: SchemaTable = { ...users, name: "t\u{FF5E}", foreignKeys: [] };
    expect(orderTablesByForeignKeys([astral, bmp]).map((table) => table.name)).toEqual(["t\u{FF5E}", "t\u{1F600}"]);
  });
});

describe("rebuildClosure()", () => {
  it("takes every table whose FOREIGN KEY points into the set, transitively", () => {
    expect(rebuildClosure(baseline, ["users"]).sort()).toEqual(["posts", "users"]);
    expect(rebuildClosure(baseline, ["posts"])).toEqual(["posts"]);
  });

  it("matches a root against the baseline without regard to identifier case", () => {
    expect(rebuildClosure(baseline, ["Users"]).sort()).toEqual(["Users", "posts"]);
  });
});

describe("emitMigrationSql()", () => {
  it("emits nothing for an empty diff", () => {
    expect(emitMigrationSql(diffSchemaModels(baseline, baseline), baseline, baseline)).toBe("");
  });

  it("creates tables parents first from the desired DDL, then their indexes, views and triggers", () => {
    const empty: SchemaModel = { tables: [], indexes: [], triggers: [], views: [] };
    const sql = emitMigrationSql(diffSchemaModels(empty, baseline), empty, baseline);
    expect(sql).toBe(
      [
        "PRAGMA defer_foreign_keys = true;",
        `${users.sql};`,
        `${posts.sql};`,
        "CREATE INDEX posts_user ON posts (user_id);",
        "CREATE VIEW v AS SELECT id FROM users;",
        "CREATE TRIGGER trg AFTER INSERT ON posts BEGIN UPDATE posts SET body = '' WHERE id = NEW.id; END;",
        "PRAGMA optimize;",
      ].join("\n\n") + "\n",
    );
  });

  it("ends with PRAGMA optimize when an index is created or changed, and not when one is only dropped", () => {
    const index = baseline.indexes[0] as SchemaModel["indexes"][number];
    const changed: SchemaModel = {
      ...baseline,
      indexes: [{ ...index, sql: "CREATE INDEX posts_user ON posts (user_id, id)", normalized: `${index.normalized} changed` }],
    };
    const dropped: SchemaModel = { ...baseline, indexes: [] };

    expect(emitMigrationSql(diffSchemaModels(baseline, changed), baseline, changed).trimEnd().endsWith("PRAGMA optimize;")).toBe(true);
    expect(emitMigrationSql(diffSchemaModels(baseline, dropped), baseline, dropped)).not.toContain("PRAGMA optimize");
  });

  const addedColumn = (name: string, clause: string): SchemaTable["columns"][number] => {
    const parsed = splitCreateTableBody(`CREATE TABLE posts (\n  ${clause}\n)`).clauses[0];
    return {
      ...(posts.columns[2] as SchemaTable["columns"][number]),
      name,
      definition: parsed?.normalized ?? "",
      definitionSource: parsed?.source ?? "",
    };
  };

  it("adds a column with the author's own clause and drops one by name", () => {
    const added = addedColumn("title", "title TEXT DEFAULT 'x' -- x");
    const desired: SchemaModel = {
      ...baseline,
      tables: [{ ...posts, columns: [posts.columns[0], posts.columns[1], added] as SchemaTable["columns"] }, users],
      triggers: [],
    };
    const base = { ...baseline, triggers: [] };
    const sql = emitMigrationSql(diffSchemaModels(base, desired), base, desired);
    expect(sql).toBe(
      `PRAGMA defer_foreign_keys = true;\n\nALTER TABLE "posts" DROP COLUMN "body";\n\nALTER TABLE "posts" ADD COLUMN title TEXT DEFAULT 'x';\n`,
    );
  });

  it("adds a column whose default and quoted name hold runs of whitespace with both kept as written", () => {
    const added = addedColumn("my  note", `"my  note" TEXT DEFAULT 'a  b\n c'`);
    const desired: SchemaModel = { ...baseline, tables: [{ ...posts, columns: [...posts.columns, added] as SchemaTable["columns"] }, users] };
    expect(emitMigrationSql(diffSchemaModels(baseline, desired), baseline, desired)).toBe(
      `PRAGMA defer_foreign_keys = true;\n\nALTER TABLE "posts" ADD COLUMN "my  note" TEXT DEFAULT 'a  b\n c';\n`,
    );
  });

  it("copies the rows of a rebuilt table the desired schema spells in another case, rather than none", () => {
    const renamed: SchemaTable = { ...users, name: "Users", strict: false, sql: users.sql.replace(" STRICT", "").replace("users", "Users") };
    const desired: SchemaModel = { ...baseline, tables: [posts, renamed] };
    const sql = emitMigrationSql(diffSchemaModels(baseline, desired), baseline, desired);

    expect(sql).toContain('INSERT INTO "_forge_new_Users" ("id", "email") SELECT "id", "email" FROM "Users";');
  });

  it("rebuilds a parent together with its children, re-pointing each child's REFERENCES, dropping leaves first and renaming parents first", () => {
    const desired: SchemaModel = { ...baseline, tables: [posts, { ...users, strict: false, sql: users.sql.replace(" STRICT", "") }] };
    const sql = emitMigrationSql(diffSchemaModels(baseline, desired), baseline, desired);
    expect(sql).toBe(
      [
        "PRAGMA defer_foreign_keys = true;",
        'DROP VIEW IF EXISTS "v";',
        'DROP TRIGGER IF EXISTS "trg";',
        `CREATE TABLE "_forge_new_users" ${users.sql.slice(users.sql.indexOf("(")).replace(" STRICT", "")};`,
        'CREATE TABLE "_forge_new_posts" (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES "_forge_new_users"(id) ON DELETE CASCADE, body TEXT);',
        'INSERT INTO "_forge_new_users" ("id", "email") SELECT "id", "email" FROM "users";',
        'INSERT INTO "_forge_new_posts" ("id", "user_id", "body") SELECT "id", "user_id", "body" FROM "posts";',
        'DROP TABLE "posts";',
        'DROP TABLE "users";',
        'ALTER TABLE "_forge_new_users" RENAME TO "users";',
        'ALTER TABLE "_forge_new_posts" RENAME TO "posts";',
        "CREATE INDEX posts_user ON posts (user_id);",
        "CREATE VIEW v AS SELECT id FROM users;",
        "CREATE TRIGGER trg AFTER INSERT ON posts BEGIN UPDATE posts SET body = '' WHERE id = NEW.id; END;",
        "PRAGMA optimize;",
      ].join("\n\n") + "\n",
    );
  });

  describe("the references a rebuild repoints", () => {
    const spelled = (reference: string, name = "users") => {
      const child: SchemaTable = {
        ...posts,
        foreignKeys: posts.foreignKeys.map((fk) => ({ ...fk, table: name })),
        sql: posts.sql.replace("REFERENCES users(id)", `REFERENCES ${reference}(id)`),
      };
      const parent: SchemaTable = { ...users, name, sql: users.sql.replace("users", `"${name}"`) };
      const before: SchemaModel = { tables: [child, parent], indexes: [], triggers: [], views: [] };
      const after: SchemaModel = { ...before, tables: [child, { ...parent, strict: false, sql: parent.sql.replace(" STRICT", "") }] };
      return () => emitMigrationSql(diffSchemaModels(before, after), before, after);
    };

    for (const [reference, name] of [
      ["users", "users"],
      ['"users"', "users"],
      ["`users`", "users"],
      ["[users]", "users"],
      ["'users'", "users"],
      ["/* p */ Users", "users"],
      ["café", "café"],
      ["'café'", "café"],
    ] as const) {
      it(`repoints REFERENCES ${reference}`, () => {
        expect(spelled(reference, name)()).toContain(`"_forge_new_${name}"(id) ON DELETE CASCADE`);
      });
    }

    it("refuses a table whose repointed references are not the ones its schema model holds", () => {
      expect(spelled("elsewhere")).toThrow(
        "the rebuild of posts repoints references to no table where its foreign keys name users — this is a forge bug, and nothing was written",
      );
    });
  });

  it("copies a generated column the desired schema makes ordinary, and never writes one that stays or becomes generated", () => {
    const [id, email] = users.columns as [SchemaTable["columns"][number], SchemaTable["columns"][number]];
    const shaped = (hidden: number): SchemaModel => ({
      tables: [{ ...users, columns: [id, { ...email, hidden, definition: `EMAIL ${hidden}` }] }],
      indexes: [],
      triggers: [],
      views: [],
    });
    const copy = (from: number, to: number) => {
      const [before, after] = [shaped(from), shaped(to)];
      const sql = emitMigrationSql({ ...diffSchemaModels(before, after), tables: [rebuiltUsers] }, before, after);
      return /INSERT INTO "_forge_new_users" \(([^)]*)\)/.exec(sql)?.[1];
    };
    const rebuiltUsers = { kind: "rebuild", name: "users", reasons: ["column-changed"], dropped: [] } as const;

    expect([copy(3, 0), copy(2, 0)]).toEqual(['"id", "email"', '"id", "email"']);
    expect([copy(0, 3), copy(3, 3), copy(2, 3)]).toEqual(['"id"', '"id"', '"id"']);
  });

  it("rebuilds a child without its REFERENCES before the parent it referenced is dropped, so no ON DELETE fires into it", () => {
    const userId = posts.columns[1] as SchemaTable["columns"][number];
    const freed: SchemaTable = {
      ...posts,
      columns: [
        posts.columns[0],
        { ...userId, definition: "USER_ID INTEGER", definitionSource: "user_id INTEGER" },
        posts.columns[2],
      ] as SchemaTable["columns"],
      foreignKeys: [],
      sql: "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, body TEXT)",
    };
    const desired: SchemaModel = { tables: [freed], indexes: [], triggers: [], views: [] };
    const diff = diffSchemaModels(baseline, desired);
    expect(diff.dropDependents).toEqual(["posts"]);
    const statements = emitMigrationSql(diff, baseline, desired).trim().split("\n\n");

    const oldChild = statements.indexOf('DROP TABLE "posts";');
    const dropped = statements.indexOf('DROP TABLE IF EXISTS "users";');
    expect(oldChild).toBeGreaterThan(-1);
    expect(dropped).toBeGreaterThan(oldChild);
    expect(statements.includes('CREATE TABLE "_forge_new_posts" (id INTEGER PRIMARY KEY, user_id INTEGER, body TEXT);')).toBe(true);
    expect(statements.includes('INSERT INTO "_forge_new_posts" ("id", "user_id", "body") SELECT "id", "user_id", "body" FROM "posts";')).toBe(true);
  });

  it("drops a child of a rebuilt parent after the old parent and before the rename, so the deferred FOREIGN KEY count it raised clears", () => {
    const desired: SchemaModel = {
      tables: [{ ...users, strict: false, sql: users.sql.replace(" STRICT", "") }],
      indexes: [],
      triggers: [],
      views: [],
    };
    const statements = emitMigrationSql(diffSchemaModels(baseline, desired), baseline, desired).trim().split("\n\n");
    expect(statements).toEqual([
      "PRAGMA defer_foreign_keys = true;",
      'DROP VIEW IF EXISTS "v";',
      'DROP TRIGGER IF EXISTS "trg";',
      'DROP INDEX IF EXISTS "posts_user";',
      `CREATE TABLE "_forge_new_users" ${users.sql.slice(users.sql.indexOf("(")).replace(" STRICT", "")};`,
      'INSERT INTO "_forge_new_users" ("id", "email") SELECT "id", "email" FROM "users";',
      'DROP TABLE "users";',
      'DROP TABLE IF EXISTS "posts";',
      'ALTER TABLE "_forge_new_users" RENAME TO "users";',
    ]);
  });

  it("drops several tables children first, so a dropped child never cascades into a dropped parent still holding rows", () => {
    const empty: SchemaModel = { tables: [], indexes: [], triggers: [], views: [] };
    const statements = emitMigrationSql(diffSchemaModels(baseline, empty), baseline, empty).trim().split("\n\n");
    expect(statements.indexOf('DROP TABLE IF EXISTS "posts";')).toBeLessThan(statements.indexOf('DROP TABLE IF EXISTS "users";'));
  });

  it("puts renames first, then drops each view, trigger, index and table the desired schema loses with IF EXISTS", () => {
    const desired: SchemaModel = {
      tables: [users],
      indexes: [],
      triggers: [],
      views: [{ name: "v", sql: "CREATE VIEW v AS SELECT id, email FROM users", normalized: "X" }],
    };
    const sql = emitMigrationSql(diffSchemaModels(baseline, desired), baseline, desired, [parseSchemaRename("users.email:mail")]);
    expect(sql).toBe(
      [
        "PRAGMA defer_foreign_keys = true;",
        'ALTER TABLE "users" RENAME COLUMN "email" TO "mail";',
        'DROP VIEW IF EXISTS "v";',
        'DROP TRIGGER IF EXISTS "trg";',
        'DROP INDEX IF EXISTS "posts_user";',
        'DROP TABLE IF EXISTS "posts";',
        "CREATE VIEW v AS SELECT id, email FROM users;",
      ].join("\n\n") + "\n",
    );
  });
});

describe("a migration SQLite runs", () => {
  const migrated = (before: string, rows: string, after: string, query: string) => {
    const db = sqliteHolding(before);
    try {
      if (rows !== "") db.exec(rows);
      const [from, to] = [modelOf(db), modelFromSql(after)];
      const sql = emitMigrationSql(diffSchemaModels(from, to), from, to);
      db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
      return {
        difference: describeSchemaDifference(modelOf(db), to, { left: "migrated", right: "declared" }),
        rows: query === "" ? [] : db.query(query).all(),
      };
    } finally {
      db.close();
    }
  };

  for (const action of ["CASCADE", "NO ACTION", "SET NULL"]) {
    it(`rebuilds two tables that reference each other ON DELETE ${action}, keeping a row in each`, () => {
      const cycle = (n: string) =>
        [
          `CREATE TABLE a (id INTEGER PRIMARY KEY, n ${n}, b_id INTEGER REFERENCES b(id) ON DELETE ${action});`,
          `CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id) ON DELETE ${action});`,
        ].join("\n");
      const seeded = "BEGIN; PRAGMA defer_foreign_keys = true; INSERT INTO a VALUES (1, '7', 2); INSERT INTO b VALUES (2, 1); COMMIT;";
      expect(migrated(cycle("TEXT"), seeded, cycle("TEXT NOT NULL"), "SELECT a.id, a.n, a.b_id, b.a_id FROM a JOIN b ON b.id = a.b_id")).toEqual({
        difference: [],
        rows: [{ id: 1, n: "7", b_id: 2, a_id: 1 }],
      });
    });
  }

  describe("with an INSTEAD OF trigger", () => {
    const O = "CREATE TABLE o (id INTEGER PRIMARY KEY, a TEXT);";
    const U = "CREATE TABLE u (id INTEGER PRIMARY KEY, x TEXT);";
    const V = "CREATE VIEW v AS SELECT id, a FROM o;";
    const T = "CREATE TRIGGER t INSTEAD OF INSERT ON v BEGIN INSERT INTO o (id, a) VALUES (NEW.id, NEW.a); END;";
    const cases = [
      { name: "composes it from nothing", before: "", after: O + V + T },
      { name: "emits it again when only its view changed", before: O + V + T, after: `${O}CREATE VIEW v AS SELECT id, a, 1 AS one FROM o;${T}` },
      {
        name: "emits it again after an unrelated table is rebuilt",
        before: O + U + V + T,
        after: O + U.replace("x TEXT", "x TEXT NOT NULL") + V + T,
      },
    ];
    for (const { name, before, after } of cases) {
      it(name, () => {
        expect(migrated(before, "", after, "").difference).toEqual([]);
      });
    }
  });

  describe("a rebuild of a table whose own body qualifies a column with its name", () => {
    const table = (body: string, a = "a INTEGER") => `CREATE TABLE o (id INTEGER PRIMARY KEY, ${a}, ${body});`;
    const rebuild = (body: string) => () => migrated(table(body), "INSERT INTO o (id, a) VALUES (1, 5);", table(body, "a INTEGER NOT NULL"), "");
    const refused: [string, string][] = [
      ["CHECK (o.a > 0)", "CHECK (o.a > 0)"],
      ['CONSTRAINT positive CHECK ("O" . "a" > 0)', 'CHECK ("O" . "a" > 0)'],
      ["CHECK ([o].a > 0)", "CHECK ([o].a > 0)"],
      ["b INTEGER DEFAULT 1 CHECK (b < 9 AND O.b > 0)", "CHECK (b < 9 AND O.b > 0)"],
    ];
    for (const [body, named] of refused) {
      it(`refuses ${body}, naming it`, () => {
        expect(rebuild(body)).toThrow(
          `o has to be rebuilt, and ${named} names the table itself, which SQLite cannot resolve while the copy has another name — write the column without the \`o.\` in the declared schema; nothing was written`,
        );
      });
    }

    it("rebuilds one whose CHECK only holds the name in text, or names a column spelled like the table", () => {
      expect(rebuild("CHECK (a <> 'o.a')")().difference).toEqual([]);
      expect(rebuild("o INTEGER DEFAULT 1 CHECK (o > 0)")().difference).toEqual([]);
    });
  });
});
