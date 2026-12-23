import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode } from "../types.ts";

const D1_CALL = new Set(["query", "queryOne", "execute", "batch"]);
const LOOP = new Set(["ForStatement", "ForOfStatement", "ForInStatement", "WhileStatement", "DoWhileStatement"]);
const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const PER_ITEM = new Set([
  "map",
  "flatMap",
  "forEach",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "reduce",
  "reduceRight",
]);

type Named = AstNode & { name?: string; property?: AstNode & { name?: string } };
type Loop = AstNode & { init?: AstNode | null; right?: AstNode };

function methodOf(call: AstNode): string | undefined {
  const callee = (call as CallNode).callee as Named | undefined;
  return callee?.type === "MemberExpression" ? callee.property?.name : undefined;
}

function isPerItemCallback(host: AstNode | null | undefined, fn: AstNode): boolean {
  if (host?.type !== "CallExpression" || (host as CallNode).callee === fn) return false;
  const method = methodOf(host);
  if (PER_ITEM.has(method ?? "")) return true;
  const owner = ((host as CallNode).callee as Named & { object?: Named }).object;
  return method === "from" && owner?.name === "Array" && (host as CallNode).arguments[1] === fn;
}

function repeatingScope(call: AstNode): "loop" | "callback" | undefined {
  for (let child = call, current = call.parent; current != null; child = current, current = current.parent) {
    if (LOOP.has(current.type)) {
      // A header position runs once per run of this loop, so only what encloses the loop can repeat it.
      if (child === (current as Loop).init || child === (current as Loop).right) continue;
      return "loop";
    }
    if (!FUNCTION.has(current.type)) continue;
    return isPerItemCallback(current.parent, current) ? "callback" : undefined;
  }
  return undefined;
}

/** A `.query`, `.queryOne`, `.execute` or `.batch` call inside a loop body, awaited or gathered later, or inside a per-item array callback. */
export const sqlInLoop = defineLintRule("forge-sql-in-loop", {
  meta: {
    type: "problem",
    docs: {
      description:
        "A D1 call per item is the N+1 shape: each one is a round trip and counts toward the invocation's query cap, so the items' keys go to one `json_each` statement or a `createRowLoader` instead.",
    },
  },
  create(_context, report) {
    return {
      CallExpression(node: AstNode) {
        const method = methodOf(node);
        if (method === undefined || !D1_CALL.has(method)) return;
        const scope = repeatingScope(node);
        if (scope === undefined) return;
        report(
          `\`.${method}(…)\` runs once per item ${scope === "loop" ? "of a loop" : "of a per-item callback"} — read every key in one statement through \`json_each\`, or load them through \`createRowLoader\`.`,
          node.loc,
        );
      },
    };
  },
});
