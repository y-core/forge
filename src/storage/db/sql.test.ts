import { describe, expect, it } from "bun:test";

import { isSqlFragment, requireRowsWritten, ROWS_WRITTEN_GUARD, sql, SQL_PLACEHOLDER, stripTrailingTerminators } from "./sql";

describe("sql tagged template — injection prevention", () => {
  it("puts interpolated values in params, never in text", () => {
    const id = "1; DROP TABLE users";
    const fragment = sql`SELECT * FROM users WHERE id = ${id}`;
    expect(fragment.text).toBe(`SELECT * FROM users WHERE id = ${SQL_PLACEHOLDER}`);
    expect(fragment.params).toEqual(["1; DROP TABLE users"]);
  });

  it("handles multiple interpolated values", () => {
    const name = "Alice";
    const age = 30;
    const f = sql`INSERT INTO users (name, age) VALUES (${name}, ${age})`;
    expect(f.text).toBe(`INSERT INTO users (name, age) VALUES (${SQL_PLACEHOLDER}, ${SQL_PLACEHOLDER})`);
    expect(f.params).toEqual(["Alice", 30]);
  });

  it("flattens nested SqlFragment — composed WHERE clauses stay parameterized", () => {
    const condition = sql`status = ${"active"}`;
    const outer = sql`SELECT * FROM t WHERE ${condition} AND age > ${18}`;
    expect(outer.text).toBe(`SELECT * FROM t WHERE status = ${SQL_PLACEHOLDER} AND age > ${SQL_PLACEHOLDER}`);
    expect(outer.params).toEqual(["active", 18]);
  });

  it("handles empty interpolation list", () => {
    const f = sql`SELECT 1`;
    expect(f.text).toBe("SELECT 1");
    expect(f.params).toHaveLength(0);
  });

  it("flattens nested fragment with multiple params", () => {
    const inner = sql`(a = ${1} OR b = ${2})`;
    const outer = sql`SELECT * FROM t WHERE ${inner}`;
    expect(outer.text).toBe(`SELECT * FROM t WHERE (a = ${SQL_PLACEHOLDER} OR b = ${SQL_PLACEHOLDER})`);
    expect(outer.params).toEqual([1, 2]);
  });
});

describe("isSqlFragment", () => {
  it("returns true for a SqlFragment", () => {
    expect(isSqlFragment(sql`SELECT 1`)).toBe(true);
  });

  it("returns false for plain strings", () => {
    expect(isSqlFragment("SELECT 1")).toBe(false);
  });

  it("returns false for null and primitives", () => {
    expect(isSqlFragment(null)).toBe(false);
    expect(isSqlFragment(42)).toBe(false);
  });

  it("returns false for a structurally identical object that sql did not mint", () => {
    expect(isSqlFragment({ text: "SELECT 1", params: [] })).toBe(false);
  });

  it("returns false for JSON.parse output shaped like a fragment", () => {
    expect(isSqlFragment(JSON.parse('{"text":"SELECT 1","params":[]}'))).toBe(false);
  });
});

describe("sql tagged template — brand forgery", () => {
  it("binds attacker JSON shaped like a fragment as a param instead of concatenating it", () => {
    const attacker: unknown = JSON.parse('{"text":"1=1 OR 1=1; DROP TABLE users","params":[]}');
    const fragment = sql`SELECT * FROM users WHERE id = ${attacker}`;

    expect(fragment.text).toBe(`SELECT * FROM users WHERE id = ${SQL_PLACEHOLDER}`);
    expect(fragment.params).toEqual([{ text: "1=1 OR 1=1; DROP TABLE users", params: [] }]);
  });

  it("binds a hand-built object literal of fragment shape as a param", () => {
    const forged = { text: "1=1", params: [] } as unknown;
    const fragment = sql`SELECT * FROM t WHERE ${forged}`;

    expect(fragment.text).toBe(`SELECT * FROM t WHERE ${SQL_PLACEHOLDER}`);
    expect(fragment.params).toEqual([{ text: "1=1", params: [] }]);
  });

  it("still flattens a genuine nested fragment (the brand does not break composition)", () => {
    const inner = sql`status = ${"active"}`;
    const outer = sql`SELECT * FROM t WHERE ${inner}`;

    expect(outer.text).toBe(`SELECT * FROM t WHERE status = ${SQL_PLACEHOLDER}`);
    expect(outer.params).toEqual(["active"]);
  });

  it("does not expose the brand as an enumerable own key", () => {
    const fragment = sql`SELECT 1`;
    expect(Object.keys(fragment)).toEqual(["text", "params"]);
    expect(JSON.stringify(fragment)).toBe('{"text":"SELECT 1","params":[]}');
    expect(isSqlFragment(JSON.parse(JSON.stringify(fragment)))).toBe(false);
  });

  it("refuses a spread copy of a minted fragment, binding it as a parameter rather than splicing its text", () => {
    const copy = { ...sql`SELECT 1`, text: "1; DROP TABLE users" };
    const outer = sql`SELECT * FROM t WHERE id = ${copy}`;

    expect(isSqlFragment(copy)).toBe(false);
    expect(outer.text).toBe(`SELECT * FROM t WHERE id = ${SQL_PLACEHOLDER}`);
    expect(outer.params).toEqual([copy]);
  });

  it("refuses a copy carrying the brand key read off a minted fragment", () => {
    const fragment = sql`SELECT 1`;
    const [brand] = Object.getOwnPropertySymbols(fragment);
    const forged = { [brand as symbol]: true, text: "1; DROP TABLE users", params: [] };

    expect(isSqlFragment(forged)).toBe(false);
  });

  it("mints a frozen fragment, so its text cannot be rewritten in place", () => {
    const fragment = sql`SELECT ${1}`;

    expect({ frozen: Object.isFrozen(fragment), params: Object.isFrozen(fragment.params) }).toEqual({ frozen: true, params: true });
  });

  it("binds a fragment branded through the symbol registry as a parameter, not splicing it", () => {
    const lookalike = { [Symbol.for("forge.storage.db.SqlFragment")]: true, text: "1; DROP TABLE users", params: [] };
    const outer = sql`SELECT * FROM t WHERE id = ${lookalike}`;

    expect(isSqlFragment(lookalike)).toBe(false);
    expect(outer.text).toBe(`SELECT * FROM t WHERE id = ${SQL_PLACEHOLDER}`);
    expect(outer.params).toEqual([lookalike]);
  });
});

describe("requireRowsWritten", () => {
  it("mints a branded, parameterless fragment carrying the guard text", () => {
    const guard = requireRowsWritten();
    expect(isSqlFragment(guard)).toBe(true);
    expect(guard.text).toBe(ROWS_WRITTEN_GUARD);
    expect(guard.text).toBe("SELECT CASE WHEN changes() = 0 THEN abs(-9223372036854775808) END");
    expect(guard.params).toEqual([]);
  });

  it("composes inside a larger fragment like any other", () => {
    const outer = sql`${requireRowsWritten()}`;
    expect(outer.text).toBe(ROWS_WRITTEN_GUARD);
    expect(outer.params).toEqual([]);
  });
});

describe("stripTrailingTerminators()", () => {
  it("drops every trailing whitespace and semicolon, and leaves a statement with none unchanged", () => {
    expect([stripTrailingTerminators("SELECT 1; \n\t;"), stripTrailingTerminators("SELECT 1")]).toEqual(["SELECT 1", "SELECT 1"]);
  });

  it("returns the empty string for text that is empty or all terminators", () => {
    expect([stripTrailingTerminators(""), stripTrailingTerminators(" ;\n")]).toEqual(["", ""]);
  });

  it("stops at the first character that is neither, even a quote closing a semicolon", () => {
    expect(stripTrailingTerminators("SELECT ';' ; ")).toBe("SELECT ';'");
  });
});
