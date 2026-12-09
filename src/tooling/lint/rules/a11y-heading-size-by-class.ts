import { classExpressionVisitor } from "../ast.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode, IdentifierNode } from "../types.ts";

const HEADING_TAG = /^h[1-6]$/;

const TEXT_SIZE = /(?<![\w-])text-(?:xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/;

function headingTag(position: AstNode): string | undefined {
  if (position.type !== "JSXAttribute") return undefined;
  const element = position.parent ?? undefined;
  if (element?.type !== "JSXOpeningElement") return undefined;
  const name = (element as unknown as { name: IdentifierNode }).name;
  return name.type === "JSXIdentifier" && HEADING_TAG.test(name.name) ? name.name : undefined;
}

/** An `<h1>`–`<h6>` whose class names no `text-*` size, so the size it shows is whatever it inherits rather than one chosen apart from its level. */
export const a11yHeadingSizeByClass = defineLintRule("forge-ui-a11y-heading-size-by-class", {
  meta: {
    type: "problem",
    docs: {
      description: "A heading's size comes from a `text-*` class, so its level can follow the section's position rather than the size wanted.",
    },
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const tag = headingTag(found.node);
      if (tag === undefined || TEXT_SIZE.test(found.text)) return;
      report(
        `\`<${tag}>\` names no \`text-*\` size, so it inherits one — set the size with a \`text-*\` class and the level from the section's position`,
        found.loc,
      );
    });
  },
});
