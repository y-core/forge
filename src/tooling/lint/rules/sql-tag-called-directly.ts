import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode } from "../types.ts";
import { trackSqlTag } from "./sql-text.ts";

const INVOKERS = new Set(["call", "apply", "bind"]);

type Member = AstNode & { object?: AstNode; property?: AstNode & { name?: string }; computed?: boolean };

function invokedTag(callee: AstNode): AstNode | undefined {
  const member = callee as Member;
  if (callee.type !== "MemberExpression" || member.computed === true || !INVOKERS.has(member.property?.name ?? "")) return undefined;
  return member.object;
}

/** A call whose callee is `sql`, under any name an import or a binding gives it, or its `.call`, `.apply` or `.bind`, which builds a `SqlFragment` from whatever text the caller hands it. */
export const sqlTagCalledDirectly = defineLintRule("forge-sql-tag-called-directly", {
  meta: {
    type: "problem",
    docs: {
      description:
        "`sql` called as a function takes its statement text from the caller rather than from a template literal, so every downstream call site trusts text nothing bound — map a choice onto fixed fragments instead.",
    },
  },
  create(_context, report) {
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      VariableDeclarator: tag.VariableDeclarator,
      CallExpression(node: AstNode) {
        const { callee } = node as CallNode;
        if (!tag.isSqlTag(callee) && !tag.isSqlTag(invokedTag(callee))) return;
        report(
          "`sql(…)` called as a function builds a fragment from caller text that no `?` binds — write the statement as a `sql`…`` template, and map a column or direction onto fixed fragments.",
          node.loc,
        );
      },
    };
  },
});
