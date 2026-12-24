import { describe, expect, it } from "bun:test";

import { SqlReal } from "../literal";
import type { SqlAffinity } from "../types";
import { deriveSeedValue, mergeSeedRequirements, readSeedChecks, satisfySeedComparisons } from "./seed-values";
import type { SchemaColumn, SchemaTable, SeedComparison, SeedRange, SeedRequirement } from "./types";

const column = (name: string): SchemaColumn => ({
  name,
  type: "TEXT",
  notnull: false,
  defaultExpr: null,
  pk: 0,
  hidden: 0,
  definition: `${name} TEXT`.toUpperCase(),
  definitionSource: `${name} TEXT`,
});
const table = (sql: string, names: readonly string[]): SchemaTable => ({
  name: "t",
  columns: names.map(column),
  constraints: [],
  strict: false,
  withoutRowid: false,
  foreignKeys: [],
  sql,
});
const range = (min: number | null, max: number | null, minOpen = false, maxOpen = false): SeedRange => ({ min, max, minOpen, maxOpen });
const unbounded = range(null, null);
const requirement = (over: Partial<SeedRequirement>): SeedRequirement => ({ length: unbounded, value: unbounded, choices: [], ...over });
const length = (min: number | null, max: number | null, minOpen = false, maxOpen = false) =>
  requirement({ length: range(min, max, minOpen, maxOpen) });
const value = (min: number | null, max: number | null, minOpen = false, maxOpen = false) =>
  requirement({ value: range(min, max, minOpen, maxOpen) });
const choices = (...lists: unknown[][]) => requirement({ choices: lists as SeedRequirement["choices"] });
const read = (sql: string, names: readonly string[]) => {
  const checks = readSeedChecks(table(sql, names));
  return { columns: Object.fromEntries(checks.columns), comparisons: checks.comparisons };
};
const tableCheck = (check: string, names: readonly string[] = ["c", "d", "z"]) =>
  `CREATE TABLE t (${names.map((name) => `${name} TEXT`).join(", ")}, CHECK (${check}))`;

describe("readSeedChecks()", () => {
  describe("reads one requirement per predicate kind", () => {
    const cases: { name: string; check: string; expected: Record<string, SeedRequirement> }[] = [
      { name: "length(c) = N", check: "length(c) = 32", expected: { c: length(32, 32) } },
      { name: "length(c) == N", check: "length(c) == 32", expected: { c: length(32, 32) } },
      { name: "the mirrored N = length(c)", check: "32 = length(c)", expected: { c: length(32, 32) } },
      {
        name: "length(c) BETWEEN, keeping its own AND while still reading the conjunct after it",
        check: "length(c) BETWEEN 1 AND 100 AND length(d) = 16",
        expected: { c: length(1, 100), d: length(16, 16) },
      },
      { name: "length(c) <= N", check: "length(c) <= 64", expected: { c: length(null, 64) } },
      { name: "length(c) < N as an open maximum", check: "length(c) < 64", expected: { c: length(null, 64, false, true) } },
      { name: "length(c) >= N", check: "length(c) >= 2", expected: { c: length(2, null) } },
      { name: "length(c) > N as an open minimum", check: "length(c) > 2", expected: { c: length(2, null, true) } },
      { name: "c IS NULL OR length(c) <= N", check: "c IS NULL OR length(c) <= 32", expected: { c: length(null, 32) } },
      { name: "length(c) <= N OR c IS NULL", check: "length(c) <= 32 OR c IS NULL", expected: { c: length(null, 32) } },
      { name: "each side of the nullable OR in parentheses", check: "(c IS NULL) OR (length(c) <= 32)", expected: { c: length(null, 32) } },
      {
        name: "the nullable OR wrapped inside an AND, as auth_security_events writes it",
        check: "length(d) BETWEEN 1 AND 32 AND (c IS NULL OR length(c) <= 32)",
        expected: { d: length(1, 32), c: length(null, 32) },
      },
      { name: "c IN of integers", check: "c IN (0, 1)", expected: { c: choices([0, 1]) } },
      { name: "c IN of strings, unescaping a doubled quote", check: "c IN ('open', 'it''s')", expected: { c: choices(["open", "it's"]) } },
      { name: "c IN of a decimal as SqlReal", check: "c IN (1.5)", expected: { c: choices([new SqlReal(1.5)]) } },
      { name: "c IN of signed numbers", check: "c IN (-1, +2)", expected: { c: choices([-1, 2]) } },
      { name: "c = 'x'", check: "c = 'x'", expected: { c: choices(["x"]) } },
      { name: "the mirrored 'x' = c", check: "'x' = c", expected: { c: choices(["x"]) } },
      { name: "c BETWEEN as a value range", check: "c BETWEEN 1 AND 9", expected: { c: value(1, 9) } },
      { name: "c > N as an open minimum", check: "c > 5", expected: { c: value(5, null, true) } },
      { name: "c > N alone in its own parentheses", check: "(c > 5)", expected: { c: value(5, null, true) } },
      { name: "the mirrored N < c", check: "5 < c", expected: { c: value(5, null, true) } },
      { name: "the mirrored -N < c", check: "-5 < c", expected: { c: value(-5, null, true) } },
      { name: "c > a fractional bound, kept as written", check: "c > 0.5", expected: { c: value(0.5, null, true) } },
      { name: "c > N AND c < M as an open range", check: "c > 0 AND c < 1", expected: { c: value(0, 1, true, true) } },
      { name: "a signed bound", check: "c >= -1 AND d <= +3", expected: { c: value(-1, null), d: value(null, 3) } },
      {
        name: "a bound past double range left unread",
        check:
          "c < 10000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
        expected: {},
      },
      { name: "two bounds on one column, merged", check: "length(c) >= 2 AND length(c) <= 9", expected: { c: length(2, 9) } },
    ];

    for (const { name, check, expected } of cases) {
      it(name, () => {
        expect(read(tableCheck(check), ["c", "d", "z"])).toEqual({ columns: expected, comparisons: [] });
      });
    }
  });

  describe("reads a comparison between two columns", () => {
    const cases: { check: string; expected: SeedComparison }[] = [
      { check: "c > d", expected: { kind: "order", greater: "c", lesser: "d", strict: true } },
      { check: "c < d", expected: { kind: "order", greater: "d", lesser: "c", strict: true } },
      { check: "c >= d", expected: { kind: "order", greater: "c", lesser: "d", strict: false } },
      { check: "c <= d", expected: { kind: "order", greater: "d", lesser: "c", strict: false } },
      { check: "c <> d", expected: { kind: "distinct", left: "c", right: "d" } },
      { check: "c != d", expected: { kind: "distinct", left: "c", right: "d" } },
    ];

    for (const { check, expected } of cases) {
      it(`${check} as ${JSON.stringify(expected)}`, () => {
        expect(read(tableCheck(check), ["c", "d", "z"])).toEqual({ columns: {}, comparisons: [expected] });
      });
    }
  });

  describe("reads a CHECK wherever the table declares it", () => {
    const cases: { name: string; sql: string; names: string[]; expected: Record<string, SeedRequirement> }[] = [
      { name: "on the column", sql: "CREATE TABLE t (c TEXT CHECK (length(c) = 2))", names: ["c"], expected: { c: length(2, 2) } },
      { name: "on the table", sql: "CREATE TABLE t (c TEXT, CHECK (length(c) = 2))", names: ["c"], expected: { c: length(2, 2) } },
      {
        name: "behind CONSTRAINT n",
        sql: "CREATE TABLE t (c TEXT CONSTRAINT short CHECK (length(c) = 2))",
        names: ["c"],
        expected: { c: length(2, 2) },
      },
      {
        name: "in two CHECKs on one column, merged",
        sql: "CREATE TABLE t (c TEXT CHECK (length(c) >= 2), CHECK (length(c) <= 9))",
        names: ["c"],
        expected: { c: length(2, 9) },
      },
      {
        name: "naming a quoted column in another case, keyed by SQLite's ASCII case folding",
        sql: 'CREATE TABLE t ("MixedCase" TEXT CHECK (length("MIXEDcase") = 3))',
        names: ["MixedCase"],
        expected: { mixedcase: length(3, 3) },
      },
      {
        name: "naming a column called length",
        sql: "CREATE TABLE t (length INTEGER CHECK (length > 5))",
        names: ["length"],
        expected: { length: value(5, null, true) },
      },
      { name: "naming a qualified t.c", sql: "CREATE TABLE t (c TEXT CHECK (length(t.c) = 2))", names: ["c"], expected: { c: length(2, 2) } },
    ];

    for (const { name, sql, names, expected } of cases) {
      it(name, () => {
        expect(read(sql, names)).toEqual({ columns: expected, comparisons: [] });
      });
    }
  });

  describe("leaves out a conjunct it cannot read, still reading its sibling", () => {
    const cases: { name: string; check: string }[] = [
      { name: "an OR not of the IS NULL shape", check: "(c = 'p' OR d = 'q')" },
      { name: "an IS NULL OR with a third disjunct", check: "(c IS NULL OR length(c) <= 3 OR c = 'x')" },
      { name: "an IS NULL OR whose other side names another column", check: "(c IS NULL OR length(d) <= 3)" },
      { name: "an IS NULL OR whose other side compares two columns", check: "(c IS NULL OR c > d)" },
      { name: "NOT BETWEEN", check: "c NOT BETWEEN 1 AND 3" },
      { name: "NOT IN", check: "c NOT IN ('x')" },
      { name: "an IN list holding a column", check: "c IN (1, d)" },
      { name: "a function other than length()", check: "upper(c) = 'X'" },
      { name: "a name that is not a column of the table", check: "zz = 1" },
      { name: "two predicates compared", check: "(c IN ('x')) = (d IS NOT NULL)" },
      { name: "<> against a literal", check: "c <> 'forge-seed'" },
      { name: "= between two columns", check: "c = d" },
      { name: "a length compared with a length", check: "length(c) > length(d)" },
      { name: "<> against a number", check: "c <> 5" },
      { name: "a bound under ~, which is not a sign", check: "c > ~5" },
      { name: "a bound under two signs", check: "c > - -5" },
      { name: "a bound with an exponent", check: "c > 1e5" },
      { name: "a function other than length() against a number", check: "abs(c) > 5" },
      { name: "BETWEEN over a function other than length()", check: "abs(c) BETWEEN 1 AND 5" },
      { name: "BETWEEN with a column as its lower bound", check: "c BETWEEN d AND 5" },
      { name: "BETWEEN with a column as its upper bound", check: "c BETWEEN 1 AND d" },
      { name: "an OR of two bounds on one column", check: "(c > 5 OR c < 2)" },
      { name: "an OR whose first side is IS against a literal", check: "(c IS 'x' OR length(c) <= 3)" },
    ];

    for (const { name, check } of cases) {
      it(name, () => {
        expect(read(tableCheck(`${check} AND length(z) = 1`), ["c", "d", "z"])).toEqual({ columns: { z: length(1, 1) }, comparisons: [] });
      });
    }
  });

  describe("reports the columns each conjunct it cannot read names", () => {
    const cases: { name: string; check: string; expected: string[] }[] = [
      { name: "both sides of two predicates compared", check: "(c IN ('x')) = (d IS NOT NULL)", expected: ["c", "d"] },
      { name: "an OR not of the IS NULL shape", check: "c = 'p' OR d = 'q'", expected: ["c", "d"] },
      { name: "an IS NULL OR whose other side names another column", check: "c IS NULL OR length(d) <= 3", expected: ["c", "d"] },
      { name: "only the unread conjunct's column, not its read sibling's", check: "c <> 'x' AND length(z) = 1", expected: ["c"] },
      { name: "a column, not a string literal spelling a column's name", check: "upper(c) = 'd'", expected: ["c"] },
      { name: "none for a conjunct it reads", check: "length(c) = 2 AND d IN ('x') AND c > d", expected: [] },
      { name: "none for an IS NULL OR it reads", check: "c IS NULL OR length(c) <= 3", expected: [] },
      { name: "none for a column a CHECK holds NOT NULL", check: "c IS NOT NULL AND upper(c) = 'X'", expected: [] },
    ];

    for (const { name, check, expected } of cases) {
      it(name, () => {
        expect([...readSeedChecks(table(tableCheck(check), ["c", "d", "z"])).unread].sort()).toEqual(expected);
      });
    }
  });

  describe("reads an IS NULL OR whose other side it reads only in part", () => {
    const cases: { name: string; check: string; columns: Record<string, SeedRequirement>; unread: string[] }[] = [
      {
        name: "when the part it cannot read names the same column",
        check: "c IS NULL OR (length(c) <= 3 AND upper(c) = 'X')",
        columns: { c: length(null, 3) },
        unread: ["c"],
      },
      {
        name: "not when that part names another column",
        check: "c IS NULL OR (length(c) <= 3 AND upper(d) = 'X')",
        columns: {},
        unread: ["c", "d"],
      },
    ];

    for (const { name, check, columns, unread } of cases) {
      it(name, () => {
        const checks = readSeedChecks(table(tableCheck(check), ["c", "d", "z"]));
        expect({ columns: Object.fromEntries(checks.columns), unread: [...checks.unread].sort() }).toEqual({ columns, unread });
      });
    }
  });

  it("does not read CHECK text inside a string DEFAULT or a comment", () => {
    expect(read("CREATE TABLE t (c TEXT DEFAULT 'CHECK (length(c) = 3)' -- CHECK (length(c) = 4)\n)", ["c"])).toEqual({
      columns: {},
      comparisons: [],
    });
  });
});

describe("deriveSeedValue()", () => {
  describe("gives the affinity's constant without a requirement", () => {
    const cases: { affinity: SqlAffinity; expected: unknown }[] = [
      { affinity: "INTEGER", expected: 1 },
      { affinity: "REAL", expected: new SqlReal(1) },
      { affinity: "TEXT", expected: "forge-seed" },
      { affinity: "BLOB", expected: new Uint8Array([0]) },
      { affinity: "NUMERIC", expected: 1 },
    ];

    for (const { affinity, expected } of cases) {
      it(affinity, () => {
        expect(deriveSeedValue(undefined, affinity)).toEqual(expected);
      });
    }
  });

  describe("derives a value from the requirement's ranges", () => {
    const cases: { name: string; requirement: SeedRequirement; affinity: SqlAffinity; expected: unknown }[] = [
      { name: "TEXT of exact length 32", requirement: length(32, 32), affinity: "TEXT", expected: "forge-seedforge-seedforge-seedfo" },
      { name: "TEXT the constant already fits", requirement: length(1, 100), affinity: "TEXT", expected: "forge-seed" },
      { name: "TEXT cut to a maximum", requirement: length(null, 4), affinity: "TEXT", expected: "forg" },
      { name: "TEXT grown to a minimum", requirement: length(12, null), affinity: "TEXT", expected: "forge-seedfo" },
      { name: "TEXT under a negative maximum, floored at empty", requirement: length(null, -1), affinity: "TEXT", expected: "" },
      {
        name: "TEXT under a conflicting range, at its minimum",
        requirement: length(32, 16),
        affinity: "TEXT",
        expected: "forge-seedforge-seedforge-seedfo",
      },
      { name: "BLOB of exact length 16, zero bytes", requirement: length(16, 16), affinity: "BLOB", expected: new Uint8Array(16) },
      { name: "BLOB the one-byte constant already fits", requirement: length(null, 64), affinity: "BLOB", expected: new Uint8Array([0]) },
      { name: "BLOB under a negative maximum, floored at empty", requirement: length(null, -1), affinity: "BLOB", expected: new Uint8Array(0) },
      { name: "INTEGER ignoring a length range", requirement: length(3, 3), affinity: "INTEGER", expected: 1 },
      { name: "TEXT ignoring a value range", requirement: value(3, null), affinity: "TEXT", expected: "forge-seed" },
      { name: "INTEGER at the minimum of [5, 9]", requirement: value(5, 9), affinity: "INTEGER", expected: 5 },
      { name: "REAL at the minimum of [5, 9], as SqlReal", requirement: value(5, 9), affinity: "REAL", expected: new SqlReal(5) },
      { name: "NUMERIC at a minimum", requirement: value(3, null), affinity: "NUMERIC", expected: 3 },
      { name: "INTEGER at a maximum of 0", requirement: value(null, 0), affinity: "INTEGER", expected: 0 },
      { name: "INTEGER keeping 1 inside a range that holds it", requirement: value(-4, 3), affinity: "INTEGER", expected: 1 },
      { name: "INTEGER under a conflicting range, at its minimum", requirement: value(9, 5), affinity: "INTEGER", expected: 9 },
      { name: "TEXT above an open minimum length", requirement: length(10, null, true), affinity: "TEXT", expected: "forge-seedf" },
      { name: "TEXT below an open maximum length", requirement: length(null, 4, false, true), affinity: "TEXT", expected: "for" },
      { name: "INTEGER above a fractional open minimum, a whole number", requirement: value(0.5, null, true), affinity: "INTEGER", expected: 1 },
      { name: "INTEGER above a whole open minimum", requirement: value(5, null, true), affinity: "INTEGER", expected: 6 },
      { name: "INTEGER at a fractional closed minimum, rounded up", requirement: value(1.5, null), affinity: "INTEGER", expected: 2 },
      { name: "INTEGER below a fractional open maximum", requirement: value(null, -0.5, false, true), affinity: "INTEGER", expected: -1 },
      { name: "INTEGER at a fractional closed maximum, rounded down", requirement: value(null, 0.5), affinity: "INTEGER", expected: 0 },
      { name: "NUMERIC below a whole open maximum", requirement: value(null, 1, false, true), affinity: "NUMERIC", expected: 0 },
      { name: "REAL at the midpoint of an open range", requirement: value(0, 1, true, true), affinity: "REAL", expected: new SqlReal(0.5) },
      { name: "REAL one above an open minimum", requirement: value(5, null, true), affinity: "REAL", expected: new SqlReal(6) },
      { name: "REAL one below an open maximum", requirement: value(null, 0, false, true), affinity: "REAL", expected: new SqlReal(-1) },
      { name: "REAL below a negative open maximum", requirement: value(null, -5, false, true), affinity: "REAL", expected: new SqlReal(-6) },
      { name: "REAL keeping 1 under a maximum above it", requirement: value(null, 5), affinity: "REAL", expected: new SqlReal(1) },
      { name: "REAL keeping 1 over a minimum below it", requirement: value(0.5, null), affinity: "REAL", expected: new SqlReal(1) },
      {
        name: "REAL keeping 1 inside an open range that holds it",
        requirement: value(0, 2, true, true),
        affinity: "REAL",
        expected: new SqlReal(1),
      },
      { name: "INTEGER at a bound past 2^53, the constant", requirement: value(1e16, null), affinity: "INTEGER", expected: 1 },
      { name: "NUMERIC below a bound past -2^53, the constant", requirement: value(null, -1e16), affinity: "NUMERIC", expected: 1 },
      {
        name: "REAL whose midpoint overflows, the constant",
        requirement: value(1e308, 1.7e308, true, true),
        affinity: "REAL",
        expected: new SqlReal(1),
      },
      { name: "REAL at a bound past 2^53, which a REAL writes", requirement: value(1e20, null), affinity: "REAL", expected: new SqlReal(1e20) },
      { name: "TEXT at the length cap", requirement: length(4096, 4096), affinity: "TEXT", expected: "forge-seed".repeat(410).slice(0, 4096) },
      { name: "TEXT past the length cap, the constant", requirement: length(100000000000, null), affinity: "TEXT", expected: "forge-seed" },
      { name: "BLOB past the length cap, the constant", requirement: length(4097, 4097), affinity: "BLOB", expected: new Uint8Array([0]) },
    ];

    for (const { name, requirement: required, affinity, expected } of cases) {
      it(name, () => {
        expect(deriveSeedValue(required, affinity)).toEqual(expected);
      });
    }
  });

  describe("picks among the choices", () => {
    const cases: { name: string; requirement: SeedRequirement; affinity: SqlAffinity; expected: unknown }[] = [
      { name: "the first, unranged", requirement: choices(["open", "invite"]), affinity: "TEXT", expected: "open" },
      {
        name: "the first the length range admits",
        requirement: { ...length(2, null), choices: [["a", "bb", "cc"]] },
        affinity: "TEXT",
        expected: "bb",
      },
      { name: "the first the value range admits", requirement: { ...value(1, null), choices: [[0, 1]] }, affinity: "INTEGER", expected: 1 },
      { name: "a number by the length of its digits", requirement: { ...length(null, 1), choices: [[10, 5]] }, affinity: "INTEGER", expected: 5 },
      { name: "the first every list shares", requirement: choices(["x", "y", "z"], ["z", "y"]), affinity: "TEXT", expected: "y" },
      {
        name: "a SqlReal both lists share by value",
        requirement: choices([new SqlReal(1.5)], [2, new SqlReal(1.5)]),
        affinity: "REAL",
        expected: new SqlReal(1.5),
      },
      {
        name: "the REAL constant when the lists hold different SqlReals",
        requirement: choices([new SqlReal(2.5)], [new SqlReal(3.5)]),
        affinity: "REAL",
        expected: new SqlReal(1),
      },
      {
        name: "a string by its length in code points, as SQLite's length() counts",
        requirement: { ...length(null, 1), choices: [["ab", "\u{1F600}"]] },
        affinity: "TEXT",
        expected: "\u{1F600}",
      },
      { name: "past an INTEGER literal past 2^53", requirement: choices([2 ** 63, 2]), affinity: "INTEGER", expected: 2 },
      { name: "the INTEGER constant when the only literal is past 2^53", requirement: choices([2 ** 63]), affinity: "INTEGER", expected: 1 },
      { name: "past an integral SqlReal past 2^53 for INTEGER", requirement: choices([new SqlReal(1e20), 3]), affinity: "INTEGER", expected: 3 },
      { name: "a literal past 2^53 for REAL, which writes it", requirement: choices([1e20]), affinity: "REAL", expected: 1e20 },
      { name: "a literal past 2^53 for TEXT, which stores it as text", requirement: choices([1e20]), affinity: "TEXT", expected: 1e20 },
      { name: "the TEXT constant when no choice is shared", requirement: choices(["a"], ["b"]), affinity: "TEXT", expected: "forge-seed" },
      { name: "the INTEGER constant when no choice is shared", requirement: choices([0], [2]), affinity: "INTEGER", expected: 1 },
      {
        name: "the first candidate when none meets the ranges",
        requirement: { ...length(null, 2), choices: [["aaa", "bbbb"]] },
        affinity: "TEXT",
        expected: "aaa",
      },
    ];

    for (const { name, requirement: required, affinity, expected } of cases) {
      it(name, () => {
        expect(deriveSeedValue(required, affinity)).toEqual(expected);
      });
    }
  });
});

describe("mergeSeedRequirements()", () => {
  const cases: { name: string; a: SeedRequirement; b: SeedRequirement; expected: SeedRequirement }[] = [
    { name: "two unbounded requirements stay unbounded", a: requirement({}), b: requirement({}), expected: requirement({}) },
    {
      name: "a bound on one side alone is kept",
      a: requirement({ length: range(2, null) }),
      b: requirement({ value: range(null, 7) }),
      expected: requirement({ length: range(2, null), value: range(null, 7) }),
    },
    {
      name: "two bounds intersect at the larger minimum and the smaller maximum",
      a: requirement({ length: range(2, 20), value: range(1, 9, false, true) }),
      b: requirement({ length: range(1, 9), value: range(3, 12, true) }),
      expected: requirement({ length: range(2, 9), value: range(3, 9, true, true) }),
    },
    {
      name: "an open bound wins a tie with a closed one at the same value",
      a: requirement({ value: range(0, 5, true) }),
      b: requirement({ value: range(0, 5, false, true) }),
      expected: requirement({ value: range(0, 5, true, true) }),
    },
    {
      name: "choice lists concatenate in order",
      a: requirement({ choices: [["a"]] }),
      b: requirement({ choices: [["b", "c"]] }),
      expected: requirement({ choices: [["a"], ["b", "c"]] }),
    },
  ];

  for (const { name, a, b, expected } of cases) {
    it(name, () => {
      expect(mergeSeedRequirements(a, b)).toEqual(expected);
    });
  }
});

describe("satisfySeedComparisons()", () => {
  const all = () => true;
  const cases: {
    name: string;
    row: Record<string, unknown>;
    comparisons: SeedComparison[];
    adjustable: (column: string) => boolean;
    expected: Record<string, unknown>;
  }[] = [
    {
      name: "raises a strict greater side one above the lesser",
      row: { a: 1, b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { a: 2, b: 1 },
    },
    {
      name: "raises b for a < b",
      row: { a: 1, b: 1 },
      comparisons: [{ kind: "order", greater: "b", lesser: "a", strict: true }],
      adjustable: all,
      expected: { a: 1, b: 2 },
    },
    {
      name: "leaves equal values under a non-strict comparison",
      row: { a: 1, b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: false }],
      adjustable: all,
      expected: { a: 1, b: 1 },
    },
    {
      name: "raises a non-strict greater side to the lesser",
      row: { a: 1, b: 4 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: false }],
      adjustable: all,
      expected: { a: 4, b: 4 },
    },
    {
      name: "orders a chain",
      row: { a: 1, b: 1, c: 1 },
      comparisons: [
        { kind: "order", greater: "a", lesser: "b", strict: true },
        { kind: "order", greater: "b", lesser: "c", strict: true },
      ],
      adjustable: all,
      expected: { a: 3, b: 2, c: 1 },
    },
    {
      name: "lowers the lesser side when the greater is fixed",
      row: { a: 1, b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: (name) => name === "b",
      expected: { a: 1, b: 0 },
    },
    {
      name: "leaves both when neither is adjustable",
      row: { a: 1, b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: () => false,
      expected: { a: 1, b: 1 },
    },
    {
      name: "skips a non-numeric column",
      row: { a: "forge-seed", b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { a: "forge-seed", b: 1 },
    },
    {
      name: "skips a column the row does not hold",
      row: { b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { b: 1 },
    },
    {
      name: "keeps a raised SqlReal a SqlReal",
      row: { a: new SqlReal(1), b: 1 },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { a: new SqlReal(2), b: 1 },
    },
    {
      name: "keeps a lowered SqlReal a SqlReal",
      row: { a: 1, b: new SqlReal(1) },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: (name) => name === "b",
      expected: { a: 1, b: new SqlReal(0) },
    },
    {
      name: "makes two equal strings distinct at the same length, changing the right side",
      row: { a: "forge-seed", b: "forge-seed" },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: "forge-seed", b: "forge-seex" },
    },
    {
      name: "changes the left side of a distinct pair when the right is fixed",
      row: { a: "x", b: "x" },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: (name) => name === "a",
      expected: { a: "y", b: "x" },
    },
    {
      name: "makes two equal blobs distinct at the same length",
      row: { a: new Uint8Array(2), b: new Uint8Array(2) },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: new Uint8Array(2), b: new Uint8Array([0, 1]) },
    },
    {
      name: "changes only the last byte of a blob",
      row: { a: new Uint8Array([2, 5]), b: new Uint8Array([2, 5]) },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: new Uint8Array([2, 5]), b: new Uint8Array([2, 4]) },
    },
    {
      name: "changes the byte of a one-byte blob",
      row: { a: new Uint8Array([5]), b: new Uint8Array([5]) },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: new Uint8Array([5]), b: new Uint8Array([4]) },
    },
    {
      name: "gives one of two empty blobs a byte",
      row: { a: new Uint8Array(0), b: new Uint8Array(0) },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: new Uint8Array(0), b: new Uint8Array([1]) },
    },
    {
      name: "leaves an empty blob and an empty string, which SQLite holds distinct",
      row: { a: new Uint8Array(0), b: "" },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: new Uint8Array(0), b: "" },
    },
    {
      name: "leaves an order whose lesser side is NULL, which the CHECK admits",
      row: { a: 0, b: null },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { a: 0, b: null },
    },
    {
      name: "orders a chain of three listed from its greatest pair, one pair settling per pass",
      row: { a: 1, b: 1, c: 1, d: 1 },
      comparisons: [
        { kind: "order", greater: "a", lesser: "b", strict: true },
        { kind: "order", greater: "b", lesser: "c", strict: true },
        { kind: "order", greater: "c", lesser: "d", strict: true },
      ],
      adjustable: all,
      expected: { a: 4, b: 3, c: 2, d: 1 },
    },
    {
      name: "meets a set that takes one pass more than it has comparisons",
      row: { a: 0, b: 1, c: 2 },
      comparisons: [
        { kind: "order", greater: "c", lesser: "b", strict: false },
        { kind: "distinct", left: "a", right: "b" },
        { kind: "order", greater: "a", lesser: "b", strict: false },
      ],
      adjustable: (name) => name !== "c",
      expected: { a: 3, b: 2, c: 2 },
    },
    {
      name: "changes a string again when a later distinct pair made it equal to its neighbor",
      row: { a: "x", b: "x", c: "x" },
      comparisons: [
        { kind: "distinct", left: "b", right: "c" },
        { kind: "distinct", left: "a", right: "b" },
      ],
      adjustable: all,
      expected: { a: "x", b: "y", c: "x" },
    },
    {
      name: "makes two equal numbers distinct, keeping a SqlReal",
      row: { a: 1, b: new SqlReal(1) },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: 1, b: new SqlReal(2) },
    },
    {
      name: "leaves a distinct pair that already differs",
      row: { a: "p", b: "q" },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: "p", b: "q" },
    },
    {
      name: "leaves a distinct pair holding NULL, which the CHECK admits",
      row: { a: null, b: null },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: null, b: null },
    },
    {
      name: "lowers the lesser side where raising the greater would pass 2^53",
      row: { a: 1, b: Number.MAX_SAFE_INTEGER },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: all,
      expected: { a: 1, b: 0 },
    },
    {
      name: "leaves an order unmet rather than raise past 2^53 when the lesser is fixed",
      row: { a: 1, b: Number.MAX_SAFE_INTEGER },
      comparisons: [{ kind: "order", greater: "a", lesser: "b", strict: true }],
      adjustable: (name) => name === "a",
      expected: { a: 1, b: Number.MAX_SAFE_INTEGER },
    },
    {
      name: "leaves an equal number pair unmet rather than nudge it past 2^53",
      row: { a: Number.MAX_SAFE_INTEGER, b: Number.MAX_SAFE_INTEGER },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: all,
      expected: { a: Number.MAX_SAFE_INTEGER, b: Number.MAX_SAFE_INTEGER },
    },
    {
      name: "leaves an equal distinct pair when neither is adjustable",
      row: { a: "x", b: "x" },
      comparisons: [{ kind: "distinct", left: "a", right: "b" }],
      adjustable: () => false,
      expected: { a: "x", b: "x" },
    },
  ];

  for (const { name, row, comparisons, adjustable, expected } of cases) {
    it(name, () => {
      expect(Object.fromEntries(satisfySeedComparisons(new Map(Object.entries(row)), comparisons, adjustable))).toEqual(expected);
    });
  }

  it("ends on a cycle it cannot satisfy, leaving one comparison broken", () => {
    const cycle: Extract<SeedComparison, { kind: "order" }>[] = [
      { kind: "order", greater: "a", lesser: "b", strict: true },
      { kind: "order", greater: "b", lesser: "a", strict: true },
    ];
    const out = satisfySeedComparisons(
      new Map([
        ["a", 1],
        ["b", 1],
      ]),
      cycle,
      all,
    );

    expect(cycle.map(({ greater, lesser }) => (out.get(greater) as number) > (out.get(lesser) as number))).toContain(false);
  });

  it("leaves the input row untouched", () => {
    const row = new Map<string, unknown>([
      ["a", 1],
      ["b", 1],
    ]);
    satisfySeedComparisons(row, [{ kind: "order", greater: "a", lesser: "b", strict: true }], all);

    expect(Object.fromEntries(row)).toEqual({ a: 1, b: 1 });
  });
});
