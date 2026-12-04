import { describe, expect, it } from "bun:test";

import { type AliasTable, ALIASES, aliasesFor, aliasTerms, APPS, LIBS, SHARED } from "./aliases";

describe("ALIASES", () => {
  it("keys every entry in lower case, so a lookup needs no normalisation twice", () => {
    for (const key of ALIASES.keys()) expect(key).toBe(key.toLowerCase());
  });

  it("never maps a term to itself, which would be a bridge to nowhere", () => {
    for (const [key, values] of ALIASES) expect(values.map((v) => v.toLowerCase())).not.toContain(key);
  });
});

describe("the three tables", () => {
  it("unions into ALIASES, so no bridge can live in a table nothing loads", () => {
    for (const table of [SHARED, LIBS, APPS]) {
      for (const [term, targets] of table) {
        for (const target of targets) expect(ALIASES.get(term)).toContain(target);
      }
    }
  });

  it("serves either tree the shared table where its own adds nothing", () => {
    expect(aliasesFor("libs").get("handler")).toEqual(["controller"]);
    expect(aliasesFor("apps").get("handler")).toEqual(["controller"]);
  });
});

describe("aliasTerms()", () => {
  const table: AliasTable = new Map([
    ["throw", ["Result", "err", "ok"]],
    ["throws", ["Result", "err", "ok"]],
    ["handler", ["controller"]],
  ]);

  it("bridges the paraphrase a lexical index alone cannot reach", () => {
    expect(aliasTerms(["throw"], table)).toEqual(["Result", "err", "ok"]);
  });

  it("never returns a term the reader already typed", () => {
    expect(aliasTerms(["throw", "Result"], table)).toEqual(["err", "ok"]);
  });

  it("is case-insensitive on the way in and deduplicated on the way out", () => {
    expect(aliasTerms(["THROW", "throws"], table)).toEqual(["Result", "err", "ok"]);
  });

  it("returns nothing for terms it has no bridge for", () => {
    expect(aliasTerms(["barrel", "namespace"], table)).toEqual([]);
  });

  it("bridges through the table it is given, not through every bridge in the file", () => {
    expect(aliasTerms(["handler"], new Map())).toEqual([]);
    expect(aliasTerms(["handler"], table)).toEqual(["controller"]);
  });
});
