import { describe, expect, it } from "bun:test";

import { prepareD1Text, readD1Statements } from "./statements";

describe("readD1Statements()", () => {
  it("cuts a text at its statements, a trigger's body kept whole", () => {
    const trigger = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; SELECT 2; END";
    expect(readD1Statements(`-- lead\nSELECT ';' AS a;\n${trigger};\n`)).toEqual(["-- lead\nSELECT ';' AS a", trigger]);
  });

  it.each([
    ["", "D1_ERROR: No SQL statements detected."],
    ["/* note */", "D1_ERROR: No SQL statements detected."],
    [";", "D1_ERROR: SQL code did not contain a statement."],
    ["SELECT 1; -- note", "D1_ERROR: SQL code did not contain a statement."],
    [`SELECT '${"x".repeat(100_000)}'`, "D1_ERROR: statement too long: SQLITE_TOOBIG"],
  ])("refuses a text as D1 does (case %#)", (query, message) => {
    expect(() => readD1Statements(query)).toThrow(new Error(message));
  });
});

describe("prepareD1Text()", () => {
  const real = (placeholder: string) => `(+CAST(${placeholder} AS REAL))`;

  it.each([
    ["SELECT ?, ?", [1, "a"], `SELECT ${real("?")}, ?`],
    ["SELECT ?2, ?1", ["a", 2], `SELECT ${real("?2")}, ?1`],
    ["SELECT ?2, ?", ["a", "b", 3], `SELECT ?2, ${real("?")}`],
    ["SELECT :x, @y, $z, :x", [1, "y", 3], `SELECT ${real(":x")}, @y, ${real("$z")}, ${real(":x")}`],
    [`SELECT '?', "?", ? -- ?`, [1], `SELECT '?', "?", ${real("?")} -- ?`],
  ])("reads each bound number of %s as REAL, and leaves the rest as written", (statement, params, text) => {
    expect(prepareD1Text(statement, params)).toEqual({ text, definesSchema: false });
  });

  it("says which statements change the schema, whatever comment leads them", () => {
    const statements = ["/* SELECT */ create table x (a)", "ALTER TABLE x ADD b", "SELECT 'CREATE'", "DROP TABLE x"];
    expect(statements.map((statement) => prepareD1Text(statement, []).definesSchema)).toEqual([true, true, false, false]);
  });

  it("counts compound terms for each parenthesis and each statement of a trigger apart", () => {
    const four = "SELECT 1 UNION SELECT 2 UNION SELECT 3 UNION SELECT 4";
    const trigger = `CREATE TRIGGER tr AFTER INSERT ON t BEGIN ${four}; ${four}; END`;
    expect(() => prepareD1Text(`SELECT (${four}), (${four})`, [])).not.toThrow();
    expect(() => prepareD1Text(trigger, [])).not.toThrow();
    expect(() => prepareD1Text(`${four} EXCEPT SELECT 5 INTERSECT SELECT 6`, [])).toThrow("too many terms in compound SELECT");
  });
});
