import { attributeNamed, statedString } from "../jsx.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";

/** An `aria-live` that is neither `polite` nor `off`; an intended `assertive` is a suppression of this rule. */
export const a11yLivePoliteness = defineLintRule("forge-ui-a11y-live-politeness", {
  meta: {
    type: "problem",
    docs: { description: "A live region announces politely; one that must interrupt the reader suppresses this rule where it does." },
  },
  create(_context, report) {
    return {
      JSXOpeningElement(node: AstNode): void {
        const value = statedString(attributeNamed(node, "aria-live")?.value);
        if (value === undefined || value === "polite" || value === "off") return;
        report(
          value === "assertive"
            ? '`aria-live="assertive"` interrupts the reader — use `polite`, or suppress this rule where the interruption is the point'
            : `\`aria-live="${value}"\` is neither \`polite\` nor \`assertive\``,
          node.loc,
        );
      },
    };
  },
});
