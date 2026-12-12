import { describe, expect, it } from "bun:test";

import { hasIndexLookup, hasTableScan } from "./plan";
import type { PlanStep } from "./types";

const step = (detail: string): PlanStep => ({ id: 2, parent: 0, detail });

describe("hasIndexLookup()", () => {
  it("matches a search and a scan through the named index, covering or not", () => {
    expect(hasIndexLookup([step("SEARCH c USING COVERING INDEX c_p (p=?)")], "c_p")).toBe(true);
    expect(hasIndexLookup([step("SEARCH users USING INDEX users_email (email=?)")], "users_email")).toBe(true);
    expect(hasIndexLookup([step("SCAN posts USING INDEX posts_created")], "posts_created")).toBe(true);
  });

  it("does not match another index whose name the first one prefixes", () => {
    expect(hasIndexLookup([step("SEARCH c USING INDEX c_p_2 (p=?)")], "c_p")).toBe(false);
  });

  it("does not match a full scan or the primary key", () => {
    expect(hasIndexLookup([step("SCAN p"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)")], "c_p")).toBe(false);
  });
});

describe("hasTableScan()", () => {
  it("matches a step that reads every row of the table, by the name the query gives it", () => {
    expect(hasTableScan([step("SCAN p")], "p")).toBe(true);
    // `SELECT * FROM users u` plans as `SCAN u`: the alias is all D1 names.
    expect([hasTableScan([step("SCAN u")], "u"), hasTableScan([step("SCAN u")], "users")]).toEqual([true, false]);
  });

  it("does not match a scan through an index, a search, or another table", () => {
    expect(hasTableScan([step("SCAN p USING INDEX p_name"), step("SEARCH p USING INTEGER PRIMARY KEY (rowid=?)"), step("SCAN posts")], "p")).toBe(
      false,
    );
  });
});
