import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";
import { sqlStatementVerb, sqlTemplateText, trackSqlTag } from "./sql-text.ts";

const AUTHORIZATION = /^\s*row-removal-authorized-by:\s*\S/;

/** A `sql` fragment whose statement is a `DELETE`, with no `// row-removal-authorized-by: <who or why>` on the line before it. */
export const sqlDeleteAuthorized = defineLintRule("forge-sql-delete-authorised", {
  meta: {
    type: "problem",
    docs: {
      description:
        "An application DELETE removes rows for good, so each one names who authorized it on the line before the `sql` fragment that runs it.",
    },
  },
  create(context, report) {
    const authorizedLines = new Set(
      (context.sourceCode.getAllComments?.() ?? [])
        .filter((comment) => comment.type === "Line" && AUTHORIZATION.test(comment.value))
        .map((comment) => comment.loc.end.line),
    );
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      TaggedTemplateExpression(node: AstNode) {
        const text = sqlTemplateText(node, tag.isSqlTag);
        if (text === undefined || sqlStatementVerb(text) !== "DELETE") return;
        if (authorizedLines.has(node.loc.start.line - 1)) return;
        report(
          "a `sql` DELETE removes rows for good — say who authorized it in a `// row-removal-authorized-by: <who or why>` comment on the line before the fragment.",
          node.loc,
        );
      },
    };
  },
});
