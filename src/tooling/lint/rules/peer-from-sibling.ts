import { childrenOf, classExpressionVisitor } from "../ast.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";

const JSX_CONTAINER = new Set(["JSXElement", "JSXFragment"]);
const PASS_THROUGH = new Set(["JSXExpressionContainer", "LogicalExpression", "ConditionalExpression"]);

type ElementNode = AstNode & { openingElement?: AstNode; children?: readonly AstNode[] };

/** Whether a class list carries a `peer-*` variant — `peer-checked:bg-primary`, `peer-[:checked]/name:ring`. */
const usesPeerVariant = (text: string): boolean =>
  text.split(/\s+/).some((token) =>
    token
      .split(":")
      .slice(0, -1)
      .some((variant) => variant.startsWith("peer-")),
  );

/** Whether a class list marks its element as a peer — `peer`, or a named `peer/name`. */
const marksPeer = (text: string): boolean => text.split(/\s+/).some((token) => token === "peer" || token.startsWith("peer/"));

/** The opening elements a sibling contributes at its own level: itself, or what an expression container renders directly. */
function siblingOpenings(node: AstNode, out: AstNode[] = []): AstNode[] {
  if (node.type === "JSXElement") {
    const opening = (node as ElementNode).openingElement;
    if (opening !== undefined) out.push(opening);
    return out;
  }
  if (node.type === "JSXText") return out;
  for (const child of childrenOf(node)) siblingOpenings(child, out);
  return out;
}

/** The node standing in its JSX parent's child list for `element`, and that parent, or `undefined` when it is a component's root. */
function placeInParent(element: AstNode): { self: AstNode; parent: ElementNode } | undefined {
  let self = element;
  let parent = element.parent ?? undefined;
  while (parent !== undefined && PASS_THROUGH.has(parent.type)) {
    self = parent;
    parent = parent.parent ?? undefined;
  }
  return parent !== undefined && JSX_CONTAINER.has(parent.type) ? { self, parent: parent as ElementNode } : undefined;
}

/** A `peer-*` variant on an element with no earlier sibling marked `peer` — a nested element the sibling combinator never reaches. */
export const peerFromSibling = defineLintRule("forge-ui-peer-from-sibling", {
  meta: {
    type: "problem",
    docs: { description: "`peer-*` compiles to a general-sibling combinator, so it matches only an element whose earlier sibling carries `peer`." },
  },
  create(_context, report) {
    const classOf = new Map<AstNode, string>();
    const visitor = classExpressionVisitor((found) => {
      if (found.node.type !== "JSXAttribute" || found.node.parent == null) return;
      const opening = found.node.parent;
      classOf.set(opening, `${classOf.get(opening) ?? ""} ${found.text}`);
    });
    return {
      ...visitor,
      "Program:exit"(): void {
        for (const [opening, text] of classOf) {
          if (!usesPeerVariant(text) || opening.parent == null) continue;
          const place = placeInParent(opening.parent);
          if (place === undefined) continue;
          const siblings = (place.parent.children ?? []).filter((child) => child !== place.parent.openingElement);
          const earlier = siblings.slice(0, Math.max(0, siblings.indexOf(place.self)));
          if (earlier.flatMap((sibling) => siblingOpenings(sibling)).some((candidate) => marksPeer(classOf.get(candidate) ?? ""))) continue;
          report(
            "`peer-*` on an element with no earlier sibling marked `peer` — it matches nothing; key off a `data-slot`-anchored selector or `group-*` instead.",
            opening.loc,
          );
        }
      },
    };
  },
});
