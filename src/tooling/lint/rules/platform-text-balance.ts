import { classExpressionVisitor } from "../ast.ts";
import { defineLintRule } from "../report.ts";

/** A display-sized heading class, which `text-wrap: balance` governs rather than `pretty`. */
export const HEADING_SIZE = /(?<![\w-])text-[2-9]xl(?![\w-])/;

/** The `text-balance` utility, which sets the same `text-wrap` property `text-pretty` does. */
export const BALANCED = /(?<![\w-])text-balance(?![\w-])/;

/** A display-sized heading with no `text-balance`, whose last line is left to fall where it may. */
export const platformTextBalance = defineLintRule("forge-ui-platform-text-balance", {
  meta: {
    type: "problem",
    docs: {
      description: "A display-sized heading balances its line breaks with `text-wrap: balance` rather than breaking wherever the width lands.",
    },
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const heading = HEADING_SIZE.exec(found.text);
      if (heading === null || BALANCED.test(found.text)) return;
      report(`\`${heading[0]}\` heading with no \`text-balance\` — balance the line breaks with \`text-wrap: balance\``, found.loc);
    });
  },
});
