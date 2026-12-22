import { describe, expect, it } from "bun:test";

import { identifier, template } from "../lint.fixture.ts";
import type { AstNode } from "../types.ts";
import { sqlDeleteAuthorized } from "./sql-delete-authorized.ts";

const MESSAGE =
  // warden-allow plain-language-us-spelling-code — the rule id is permanent (AGENT_GUIDE.md §8)
  "[forge-sql-delete-authorised] a `sql` DELETE removes rows for good — say who authorized it in a `// row-removal-authorized-by: <who or why>` comment on the line before the fragment.";

function lint(tag: string, chunks: string[], comments: { line: number; value: string; type?: string }[] = []): string[] {
  const reported: string[] = [];
  const visitor = sqlDeleteAuthorized.create({
    report: (diagnostic) => reported.push(diagnostic.message),
    sourceCode: {
      getDisableDirectives: () => ({ directives: [] }),
      getAllComments: () =>
        comments.map(({ line, value, type }) => ({ type: type ?? "Line", value, loc: { start: { line, column: 0 }, end: { line, column: 1 } } })),
    },
  });
  const node = {
    type: "TaggedTemplateExpression",
    loc: { start: { line: 10, column: 0 }, end: { line: 10, column: 1 } },
    tag: identifier(tag),
    quasi: template(...chunks),
  } as unknown as AstNode;
  visitor.ImportDeclaration?.({
    type: "ImportDeclaration",
    loc: node.loc,
    specifiers: [{ type: "ImportSpecifier", imported: identifier("sql"), local: identifier("aliasedSql") }],
  } as unknown as AstNode);
  visitor.TaggedTemplateExpression?.(node);
  return reported;
}

describe("sql-delete-authorized", () => {
  it("reports a plain DELETE with no authorization", () => {
    expect(lint("sql", ["DELETE FROM sessions WHERE expires_at < ", ""])).toEqual([MESSAGE]);
  });

  it("reports a DELETE under the alias an import gives `sql`", () => {
    expect(lint("aliasedSql", ["DELETE FROM sessions WHERE expires_at < ", ""])).toEqual([MESSAGE]);
  });

  it("reports a DELETE after another statement in the same fragment, which D1 runs as well", () => {
    expect(lint("sql", ["SELECT 1; DELETE FROM sessions"])).toEqual([MESSAGE]);
    expect(lint("sql", ["UPDATE t SET a = 1;\n  DELETE FROM t WHERE id = ", ""])).toEqual([MESSAGE]);
  });

  it("reports a DELETE fed by a WITH clause", () => {
    expect(lint("sql", ["WITH old AS (SELECT id FROM t WHERE stale = 1) DELETE FROM t WHERE id IN (SELECT id FROM old)"])).toEqual([MESSAGE]);
  });

  it("accepts a DELETE whose line before carries the authorization", () => {
    expect(
      lint(
        "sql",
        ["DELETE FROM sessions WHERE id = ", ""],
        [{ line: 9, value: " row-removal-authorized-by: session expiry, past its absolute lifetime" }],
      ),
    ).toEqual([]);
  });

  it("does not accept an authorization two lines up, an empty one, or a block comment", () => {
    expect(lint("sql", ["DELETE FROM t"], [{ line: 8, value: " row-removal-authorized-by: ops" }])).toEqual([MESSAGE]);
    expect(lint("sql", ["DELETE FROM t"], [{ line: 9, value: " row-removal-authorized-by:" }])).toEqual([MESSAGE]);
    expect(lint("sql", ["DELETE FROM t"], [{ line: 9, value: " row-removal-authorized-by: ops ", type: "Block" }])).toEqual([MESSAGE]);
  });

  it("says nothing about a statement that is not a DELETE, a WITH feeding a SELECT, or another tag", () => {
    expect(lint("sql", ["UPDATE t SET deleted_at = ", ""])).toEqual([]);
    expect(lint("sql", ["WITH gone AS (SELECT id FROM t) SELECT * FROM gone"])).toEqual([]);
    expect(lint("html", ["DELETE FROM t"])).toEqual([]);
  });
});
