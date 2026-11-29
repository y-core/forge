import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode, PropertyNode } from "../types.ts";

const MUTATORS = new Set(["set", "append", "delete"]);
const FUNCTION = new Set(["FunctionExpression", "ArrowFunctionExpression"]);

type Member = AstNode & { object?: AstNode; property?: AstNode & { name?: string } };

/** The `headers` method a call mutates through — `set` for `res.headers.set(…)` — or `undefined` for any other call. */
function headerMutation(call: AstNode): string | undefined {
  const callee = (call as CallNode).callee as Member;
  if (callee.type !== "MemberExpression" || !MUTATORS.has(callee.property?.name ?? "")) return undefined;
  const owner = callee.object as Member | undefined;
  return owner?.type === "MemberExpression" && owner.property?.name === "headers" ? callee.property?.name : undefined;
}

/** Whether `call` is `definePage(…)`, bare or reached through a namespace. */
function isDefinePage(call: AstNode | null | undefined): boolean {
  if (call?.type !== "CallExpression") return false;
  const callee = (call as CallNode).callee as Member & { name?: string };
  return callee.type === "Identifier" ? callee.name === "definePage" : callee.property?.name === "definePage";
}

/** Whether `node` sits inside the function a `definePage` definition gives as its `loader`. */
function insideLoader(node: AstNode): boolean {
  for (let child = node, current = node.parent; current != null; child = current, current = current.parent) {
    if (current.type !== "Property" || !FUNCTION.has(child.type)) continue;
    const property = current as PropertyNode & { value?: AstNode };
    if (property.value !== child || property.key?.name !== "loader") continue;
    const definition = current.parent;
    if (definition?.type === "ObjectExpression" && isDefinePage(definition.parent)) return true;
  }
  return false;
}

/** A `.headers.set`, `.append` or `.delete` call inside a `definePage` loader, which runs before the response it would edit exists. */
export const loaderNoHeaderMutation = defineLintRule("forge-loader-no-header-mutation", {
  meta: {
    type: "problem",
    docs: {
      description: "A loader returns data; per-page headers belong in the definition's `headers` and `cache`, security headers in middleware.",
    },
  },
  create(_context, report) {
    return {
      CallExpression(node: AstNode): void {
        const method = headerMutation(node);
        if (method === undefined || !insideLoader(node)) return;
        report(
          `\`.headers.${method}(…)\` inside a \`definePage\` loader — declare the header in the page's \`headers\` or \`cache\`, or set it in \`app.use\` middleware.`,
          node.loc,
        );
      },
    };
  },
});
