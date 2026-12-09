import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";
import { sqlStatements, sqlTemplateText, trackSqlTag } from "./sql-text.ts";

const TRANSACTION_KEYWORD = /^(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/i;

/** A `sql` fragment any of whose statements is `BEGIN`, `COMMIT`, `ROLLBACK`, `END`, `SAVEPOINT` or `RELEASE`. */
export const sqlExplicitTransaction = defineLintRule("forge-sql-explicit-transaction", {
  meta: {
    type: "problem",
    docs: {
      description:
        "D1 runs every statement inside an implicit transaction and refuses a nested one, so a runtime `sql` fragment never opens or closes a transaction — `batch()` is the boundary.",
    },
  },
  create(_context, report) {
    const tag = trackSqlTag();
    return {
      ImportDeclaration: tag.ImportDeclaration,
      VariableDeclarator: tag.VariableDeclarator,
      TaggedTemplateExpression(node: AstNode) {
        const text = sqlTemplateText(node, tag.isSqlTag);
        const keyword = sqlStatements(text ?? "")
          .map((statement) => TRANSACTION_KEYWORD.exec(statement)?.[1]?.toUpperCase())
          .find((found) => found !== undefined);
        if (keyword === undefined) return;
        report(
          `\`sql\`${keyword} …\`\` opens an explicit transaction, which D1 refuses inside the implicit one it already holds — put the statements in one \`batch()\` instead.`,
          node.loc,
        );
      },
    };
  },
});
