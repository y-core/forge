import { classExpressionVisitor } from "../ast.ts";
import { attributeNamed, openingTag, statedString } from "../jsx.ts";
import { defineLintRule } from "../report.ts";

const BOX_SIZING = /(?<![\w-])(?:size|p[xytrblse]?)-/;

/** A trigger that takes `shape="icon"` and also a `size-` or padding class, whatever line each attribute is written on. */
export const iconShapeNoSize = defineLintRule("forge-icon-shape-no-size", {
  meta: {
    type: "problem",
    docs: { description: 'An icon-only trigger takes `shape="icon"`, not a `size-` or padding class that fights the box it sets.' },
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const element = found.node.type === "JSXAttribute" ? found.node.parent : undefined;
      if (element?.type !== "JSXOpeningElement") return;
      if (statedString(attributeNamed(element, "shape")?.value) !== "icon" || !BOX_SIZING.test(found.text)) return;
      report(
        `\`<${openingTag(element)}>\` takes \`shape="icon"\` and a \`size-\` or padding class — drop the class, the shape sets the box`,
        found.loc,
      );
    });
  },
});
