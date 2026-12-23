import { Database } from "bun:sqlite";

import { assembleSchemaModel, schemaModelSelects } from "./introspect";
import type { SchemaModel } from "./types";

const USERS = "CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  -- the address\n  email TEXT NOT NULL,\n  CHECK (length(email) < 254)\n) STRICT";
const POSTS = "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, body TEXT)";

/** The reads' rows for the two-table schema above. */
export function twoTableRows() {
  return {
    inventory: [
      { type: "index", name: "posts_user", tbl_name: "posts", sql: "CREATE INDEX posts_user ON posts (user_id)" },
      { type: "index", name: "sqlite_autoindex_users_1", tbl_name: "users", sql: null },
      { type: "table", name: "_cf_KV", tbl_name: "_cf_KV", sql: "CREATE TABLE _cf_KV (k TEXT)" },
      { type: "table", name: "_forge_migrations", tbl_name: "_forge_migrations", sql: "CREATE TABLE _forge_migrations (id INTEGER)" },
      { type: "table", name: "posts", tbl_name: "posts", sql: POSTS },
      { type: "table", name: "users", tbl_name: "users", sql: USERS },
      {
        type: "trigger",
        name: "trg",
        tbl_name: "posts",
        sql: "CREATE TRIGGER trg AFTER INSERT ON posts BEGIN UPDATE posts SET body = '' WHERE id = NEW.id; END",
      },
      { type: "view", name: "v", tbl_name: "v", sql: "CREATE VIEW v AS SELECT id FROM users" },
    ],
    columns: [
      { tbl: "posts", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
      { tbl: "posts", cid: 1, name: "user_id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
      { tbl: "posts", cid: 2, name: "body", type: "TEXT", notnull: 0, dflt_value: null, pk: 0, hidden: 0 },
      { tbl: "users", cid: 0, name: "id", type: "INTEGER", notnull: 0, dflt_value: null, pk: 1, hidden: 0 },
      { tbl: "users", cid: 1, name: "email", type: "TEXT", notnull: 1, dflt_value: null, pk: 0, hidden: 0 },
    ],
    indexList: [{ tbl: "posts", idx: "posts_user", unique: 0, partial: 0 }],
    indexColumns: [{ idx: "posts_user", seqno: 0, col: "user_id" }],
    foreignKeys: [{ tbl: "posts", id: 0, seq: 0, parent: "users", from: "user_id", to: "id", on_update: "NO ACTION", on_delete: "CASCADE" }],
  };
}

/** The model of whatever `db` holds, through the same reads a D1 home answers. */
export function modelOf(db: Database): SchemaModel {
  const selects = schemaModelSelects();
  const all = (sql: string) => db.query(sql).all() as Record<string, unknown>[];
  return assembleSchemaModel({
    inventory: all(selects.inventory),
    columns: all(selects.columns),
    indexList: all(selects.indexList),
    indexColumns: all(selects.indexColumns),
    foreignKeys: all(selects.foreignKeys),
  });
}

/** An in-memory SQLite holding `sql`, with foreign keys enforced as D1 enforces them. */
export function sqliteHolding(sql: string): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  if (sql !== "") db.exec(sql);
  return db;
}

/** The model SQLite reads back from `sql`. */
export function modelFromSql(sql: string): SchemaModel {
  const db = sqliteHolding(sql);
  try {
    return modelOf(db);
  } finally {
    db.close();
  }
}
