import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import { sql } from "../../storage/db/sql";
import { nullLogger } from "../../testing/context";
import { createStatementD1, inlineParameters } from "./d1";

describe("inlineParameters()", () => {
  it("writes each parameter as SQL text: a string quoted, a number bare, bytes as a hex BLOB, null as NULL", () => {
    expect(inlineParameters("INSERT INTO t VALUES (?, ?, ?, ?)", ["it's", 7, new Uint8Array([0, 255]), null])).toBe(
      "INSERT INTO t VALUES ('it''s', 7, X'00ff', NULL)",
    );
  });

  it("leaves a `?` inside a quoted literal or identifier alone", () => {
    expect(inlineParameters(`SELECT '?', "a?" FROM t WHERE x = ?`, [1])).toBe(`SELECT '?', "a?" FROM t WHERE x = 1`);
  });

  it("refuses a comment or a bracket or backtick identifier outside quotes, and admits each inside a quoted literal", () => {
    const refusals = ["SELECT ? -- ?", "SELECT ? /* ? */", "SELECT [a?] FROM t WHERE x = ?", "SELECT `a?` FROM t WHERE x = ?"].map((query) => {
      try {
        return inlineParameters(query, [1]);
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(refusals).toEqual(
      ["--", "/*", "[", "`"].map((opener) => `statement holds \`${opener}\` outside a quoted literal, so its placeholders cannot be placed`),
    );
    expect(inlineParameters("SELECT '-- /* [ `', x FROM t WHERE x = ?", [1])).toBe("SELECT '-- /* [ `', x FROM t WHERE x = 1");
  });

  it("writes a negative number parenthesized, so a `-` before its `?` opens no comment over the rest of the statement", () => {
    const db = new Database(":memory:");
    db.run("CREATE TABLE t (id INTEGER, n INTEGER)");
    db.run("INSERT INTO t VALUES (1, 5), (2, 5)");
    const text = inlineParameters("UPDATE t SET n = n-? WHERE id = ?", [-1, 2]);
    db.run(text);
    expect({ text, rows: db.query("SELECT id, n FROM t ORDER BY id").all() }).toEqual({
      text: "UPDATE t SET n = n-(-1) WHERE id = 2",
      rows: [
        { id: 1, n: 5 },
        { id: 2, n: 6 },
      ],
    });
  });

  it("refuses a numbered placeholder rather than writing its digits after the value", () => {
    expect(() => inlineParameters("SELECT * FROM t WHERE id = ?1", [5])).toThrow(
      "statement holds a numbered placeholder `?NNN`, which binds by position rather than in order",
    );
  });

  it("refuses a statement whose placeholders and parameters do not pair up", () => {
    expect(() => inlineParameters("SELECT ?", [])).toThrow("more placeholders than its 0 parameter(s)");
    expect(() => inlineParameters("SELECT ?", [1, 2])).toThrow("holds 1 placeholder(s) for 2 parameter(s)");
  });
});

describe("createStatementD1()", () => {
  function sqliteRunner(): { run: (statements: readonly string[]) => Promise<Record<string, unknown>[][]>; sent: string[][] } {
    const sqlite = new Database(":memory:");
    sqlite.run("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT NOT NULL, key BLOB)");
    const sent: string[][] = [];
    const run = (statements: readonly string[]) => {
      sent.push([...statements]);
      return Promise.resolve(statements.map((statement) => sqlite.query<Record<string, unknown>, []>(statement).all()));
    };
    return { run, sent };
  }

  it("reports whether a write matched a row through the change counters read around it", async () => {
    const { run, sent } = sqliteRunner();
    const db = createD1Client(createStatementD1(run), { logger: nullLogger });

    const inserted = await db.execute(sql`INSERT INTO t (id, name) VALUES (${1}, ${"a"})`);
    const missed = await db.execute(sql`UPDATE t SET name = ${"b"} WHERE id = ${2}`);

    expect(inserted).toMatchObject({ ok: true, data: { rowsWritten: 1 } });
    expect(missed).toMatchObject({ ok: true, data: { rowsWritten: 0 } });
    expect(sent[0]?.[1]).toBe("INSERT INTO t (id, name) VALUES (1, 'a')");
  });

  it("answers a read's rows, a BLOB bound as bytes round-tripping", async () => {
    const { run } = sqliteRunner();
    const db = createD1Client(createStatementD1(run), { logger: nullLogger });
    await db.execute(sql`INSERT INTO t (id, name, key) VALUES (${1}, ${"a"}, ${new Uint8Array([1, 2])})`);

    const row = await db.queryOne<{ name: string; key: Uint8Array }>(sql`SELECT name, key FROM t WHERE key = ${new Uint8Array([1, 2])}`);

    expect(row.ok && row.data?.name).toBe("a");
  });

  it("sends a batch as one round trip, a read after a write reporting no row written", async () => {
    const { run, sent } = sqliteRunner();
    const db = createD1Client(createStatementD1(run), { logger: nullLogger });

    const outcome = await db.batch([sql`INSERT INTO t (id, name) VALUES (${1}, ${"a"})`, sql`SELECT name FROM t`]);

    expect(sent).toHaveLength(1);
    expect(outcome.ok && outcome.data.map((result) => result.rowsWritten)).toEqual([1, 0]);
  });
});
