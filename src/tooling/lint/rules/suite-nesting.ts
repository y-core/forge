import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode } from "../types.ts";

const MAX_DEPTH = 2;

type Named = AstNode & { name?: string; object?: AstNode; property?: AstNode & { name?: string } };

/** The names a callee spells from its root, call results unwrapped — `["describe", "each"]` for `describe.each(rows)`. */
function calleePath(callee: AstNode | undefined): string[] {
  const path: string[] = [];
  let current = callee as Named | undefined;
  while (current !== undefined) {
    if (current.type === "CallExpression") current = (current as unknown as CallNode).callee as Named;
    else if (current.type === "MemberExpression") {
      path.unshift(current.property?.name ?? "");
      current = current.object as Named | undefined;
    } else {
      if (current.type === "Identifier") path.unshift(current.name ?? "");
      return path;
    }
  }
  return path;
}

/** Whether `node` opens a suite: `describe(…)`, a `describe.each(…)(…)` or `.skip` form, or Playwright's `test.describe(…)`. */
function opensSuite(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  // The inner call of `describe.each(rows)(…)` is the outer call's callee, and the outer call is the suite.
  if (node.parent?.type === "CallExpression" && (node.parent as CallNode).callee === node) return false;
  const [root, member] = calleePath((node as CallNode).callee);
  return root === "describe" || (root === "test" && member === "describe");
}

/** A `describe` opened inside two others, a depth the canon caps at two levels. */
export const suiteNesting = defineLintRule("libs-testing-suite-nesting", {
  meta: {
    type: "suggestion",
    docs: { description: "A suite nests at most two levels deep, since deeper nesting costs more readability than the grouping buys." },
  },
  create(_context, report) {
    return {
      CallExpression(node: AstNode): void {
        if (!opensSuite(node)) return;
        let depth = 1;
        for (let current = node.parent; current != null; current = current.parent) if (opensSuite(current)) depth += 1;
        if (depth <= MAX_DEPTH) return;
        report(
          `\`describe\` nested ${depth} levels deep — lift the inner group to its own top-level \`describe\`, or fold its name into the cases.`,
          node.loc,
        );
      },
    };
  },
});
