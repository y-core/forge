import { attributeNamed, attributesOf, containsTag, enclosingElement, openingTag } from "../jsx.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";

const LABEL_CONTROLS = new Set([
  "input",
  "select",
  "textarea",
  "button",
  "meter",
  "progress",
  "Input",
  "Select",
  "Textarea",
  "Switch",
  "Slider",
  "NumberField",
  "Toggle",
  "FileInput",
  "OtpInput",
]);

const isControl = (tag: string): boolean => LABEL_CONTROLS.has(tag.slice(tag.lastIndexOf(".") + 1));

/** A `<label>` that neither carries `for`, nor a spread that may carry it, nor wraps a control under any namespace — styled text that focuses nothing. */
export const a11yLabelAssociation = defineLintRule("forge-ui-a11y-label-association", {
  meta: { type: "problem", docs: { description: "A label names a control, by `for` or by wrapping it; otherwise it labels nothing." } },
  create(_context, report) {
    return {
      JSXOpeningElement(node: AstNode): void {
        if (openingTag(node) !== "label") return;
        if (attributeNamed(node, "for") !== undefined || attributeNamed(node, "htmlFor") !== undefined) return;
        if (attributesOf(node).some((attribute) => attribute.type === "JSXSpreadAttribute")) return;
        const element = enclosingElement(node);
        if (element !== undefined && containsTag(element, isControl)) return;
        report("`<label>` with neither a `for` nor a wrapped control — it labels nothing", node.loc);
      },
    };
  },
});
