import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { INDEXER_VERSION, SCHEMA, SCHEMA_VERSION } from "./schema";

describe("SCHEMA", () => {
  it("applies whole to a fresh database", () => {
    const db = new Database(":memory:");

    expect(() => db.exec(SCHEMA)).not.toThrow();
    expect(
      db
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((row) => row.name),
    ).toContain("chunk");
  });

  it("creates no virtual table, since nothing reads a full-text index", () => {
    const db = new Database(":memory:");
    db.exec(SCHEMA);

    expect(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE sql LIKE 'CREATE VIRTUAL TABLE%'").all()).toEqual([]);
  });
});

describe("versions", () => {
  it("are plain strings, so a mismatch is a rebuild rather than a migration", () => {
    expect(SCHEMA_VERSION).toMatch(/^\d+$/);
    expect(INDEXER_VERSION).toMatch(/^\d+$/);
  });
});
