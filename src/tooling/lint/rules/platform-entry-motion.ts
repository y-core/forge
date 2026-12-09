import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode, IdentifierNode } from "../types.ts";

const CLASS_LIST_METHODS = new Set(["add", "remove", "toggle"]);

interface MemberNode extends AstNode {
  object: AstNode;
  property: AstNode;
}

const nameOf = (node: AstNode | undefined): string | undefined =>
  node?.type === "Identifier" || node?.type === "JSXIdentifier" ? (node as IdentifierNode).name : undefined;

function isClassListCall(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = (node as CallNode).callee;
  if (callee.type !== "MemberExpression") return false;
  const method = nameOf((callee as MemberNode).property);
  if (method === undefined || !CLASS_LIST_METHODS.has(method)) return false;
  const owner = (callee as MemberNode).object;
  return owner.type === "MemberExpression" && nameOf((owner as MemberNode).property) === "classList";
}

const FRAME = "requestAnimationFrame";

function isFrameCall(node: AstNode): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = (node as CallNode).callee;
  if (nameOf(callee) === FRAME) return true;
  return callee.type === "MemberExpression" && nameOf((callee as MemberNode).property) === FRAME;
}

/** A class added inside `requestAnimationFrame` to start an entry transition. */
export const platformEntryMotion = defineLintRule("forge-ui-platform-entry-motion", {
  meta: {
    type: "problem",
    docs: { description: "An entry transition is declared with `@starting-style`, not started by adding a class on the next frame." },
  },
  create(_context, report) {
    const reported = new Set<AstNode>();

    return {
      CallExpression(node): void {
        if (!isClassListCall(node)) return;
        for (let current = node.parent ?? undefined; current !== undefined; current = current.parent ?? undefined) {
          if (!isFrameCall(current)) continue;
          if (reported.has(current)) return;
          reported.add(current);
          report(
            "a class added inside `requestAnimationFrame` to start an entry transition — declare it with `@starting-style` and `transition-behavior: allow-discrete`",
            node.loc,
          );
          return;
        }
      },
    };
  },
});
