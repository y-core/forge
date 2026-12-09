import { describe, expect, it } from "bun:test";

import { call, callOn, declarator, identifier, member, nextLoc, runRule, template } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { sqlTagCalledDirectly } from "./sql-tag-called-directly.ts";

const message =
  "[forge-sql-tag-called-directly] `sql(…)` called as a function builds a fragment from caller text that no `?` binds — write the statement as a `sql`…`` template, and map a column or direction onto fixed fragments.";

const importing = (kind: "ImportSpecifier" | "ImportNamespaceSpecifier", local: string): AstNode =>
  ({
    type: "ImportDeclaration",
    loc: nextLoc(),
    specifiers: [{ type: kind, loc: nextLoc(), local: identifier(local), ...(kind === "ImportSpecifier" ? { imported: identifier("sql") } : {}) }],
  }) as unknown as AstNode;

const program = (...children: AstNode[]): AstNode => ({ type: "Program", loc: nextLoc(), children }) as unknown as AstNode;

describe("sql-tag-called-directly", () => {
  it("reports sql called under the alias an import gives it, or through a namespace import", () => {
    expect(runRule(sqlTagCalledDirectly, program(importing("ImportSpecifier", "q"), call("q", identifier("parts"))))).toEqual([message]);
    expect(
      runRule(sqlTagCalledDirectly, program(importing("ImportNamespaceSpecifier", "db"), callOn(member(identifier("db"), "sql"), identifier("x")))),
    ).toEqual([message]);
  });

  it("reports sql called through a binding that aliases it, and through `.call`, `.apply` or `.bind`", () => {
    expect(runRule(sqlTagCalledDirectly, program(declarator("q", identifier("sql")), call("q", identifier("text"))))).toEqual([message]);
    for (const invoker of ["call", "apply", "bind"]) {
      expect(runRule(sqlTagCalledDirectly, callOn(member(identifier("sql"), invoker), identifier("text")))).toEqual([message]);
    }
  });

  it("reports sql called with an array of strings", () => {
    expect(runRule(sqlTagCalledDirectly, call("sql", identifier("parts")))).toEqual([message]);
  });

  it("accepts sql used as a template tag", () => {
    const quasi = template("SELECT 1");
    const tagged = { type: "TaggedTemplateExpression", loc: nextLoc(), tag: identifier("sql"), quasi, children: [quasi] } as unknown as AstNode;
    expect(runRule(sqlTagCalledDirectly, tagged)).toEqual([]);
  });

  it("leaves another function and a method named sql alone", () => {
    expect(runRule(sqlTagCalledDirectly, call("sqlText", identifier("x")))).toEqual([]);
    expect(runRule(sqlTagCalledDirectly, callOn(member(identifier("sqlText"), "call"), identifier("x")))).toEqual([]);
    expect(runRule(sqlTagCalledDirectly, callOn(member(identifier("knex"), "sql"), identifier("x")))).toEqual([]);
  });
});
