import { Database } from "bun:sqlite";

import { SCHEMA } from "./schema";

/** Opens an empty in-memory index carrying the schema. @public */
export function openDatabase(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  return db;
}
