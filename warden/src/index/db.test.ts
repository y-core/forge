import { describe, expect, it } from "bun:test";

import { openDatabase } from "./db";

describe("openDatabase()", () => {
  it("opens a fresh, empty index on every call, so no earlier run can shape a verdict", () => {
    const first = openDatabase();
    first.run("INSERT INTO source (corpus, tree, path) VALUES ('project', NULL, 'docs/A.md')");
    first.close();

    const second = openDatabase();
    expect(second.query<{ c: number }, []>("SELECT count(*) AS c FROM source").get()?.c).toBe(0);
    second.close();
  });

  it("enforces the chunk's reference to its source", () => {
    const db = openDatabase();

    expect(() => db.run("INSERT INTO chunk (id, source_id, section, gloss) VALUES ('project:docs/A.md#1', 99, '1', '')")).toThrow();
    db.close();
  });

  it("types `query` as bun-types does, so a call a consumer's tsc rejects fails this repository's too", () => {
    const db = openDatabase();
    // @ts-expect-error -- bun-types gives `query`'s `ParamsType` no default, so one type argument is an error
    const statement = db.query<{ n: number }>("SELECT 1 AS n");
    expect(statement.get()).toEqual({ n: 1 });
    db.close();
  });
});
