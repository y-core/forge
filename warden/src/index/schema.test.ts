import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { SCHEMA } from "./schema";

describe("SCHEMA", () => {
  it("creates the three tables the gate queries, and no virtual table", () => {
    const db = new Database(":memory:");
    db.exec(SCHEMA);

    expect(
      db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name),
    ).toEqual(["chunk", "relation", "source"]);
    expect(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").all()).toEqual([]);
  });

  it("refuses a second chunk under an id already taken", () => {
    const db = new Database(":memory:");
    db.exec(SCHEMA);
    db.run("INSERT INTO source (corpus, tree, path) VALUES ('project', NULL, 'docs/A.md')");
    const insert = () => db.run("INSERT INTO chunk (id, source_id, section, gloss) VALUES ('project:docs/A.md#1', 1, '1', '')");

    insert();
    expect(insert).toThrow("UNIQUE constraint failed: chunk.id");
  });
});
