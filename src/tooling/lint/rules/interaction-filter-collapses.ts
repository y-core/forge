import { childrenOf, classExpressionVisitor } from "../ast.ts";
import { attributeNamed, openingTag } from "../jsx.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode, IdentifierNode, LiteralNode, SourceLocation, VariableDeclaratorNode } from "../types.ts";

const COLLAPSING = new Set(["hidden", "invisible", "collapse", "[display:none]", "[visibility:hidden]", "[visibility:collapse]"]);

const ZERO_EXTENT = /^(?:(?:max-)?[hw]|size)-(?:0|\[0(?:px|rem|em|%)?\])$/;

const FILTER_ITEM = "Filter.Item";

/** The utility a token applies once its variants are read off, any `!` important marker dropped. */
function utilityOf(token: string): string {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth = Math.max(0, depth - 1);
    else if (char === ":" && depth === 0) start = index + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

/** The first token, as written, whose utility takes its element out of layout or sight. */
function collapsingUtility(text: string): string | undefined {
  return text.split(/\s+/).find((token) => {
    if (token === "") return false;
    const utility = utilityOf(token);
    return COLLAPSING.has(utility) || ZERO_EXTENT.test(utility);
  });
}

/** Every identifier named anywhere under `node`. */
function identifierNames(node: AstNode, out = new Set<string>()): Set<string> {
  if (node.type === "Identifier") out.add((node as IdentifierNode).name);
  for (const child of childrenOf(node)) identifierNames(child, out);
  return out;
}

/** Whether an attribute value is the literal `{false}`, which renders no attribute at all. */
function isStatedFalse(value: AstNode | null | undefined): boolean {
  if (value?.type !== "JSXExpressionContainer") return false;
  const expression = (value as { expression?: AstNode }).expression;
  return expression?.type === "Literal" && (expression as LiteralNode).value === false;
}

const classMessage = (token: string): string =>
  `\`${token}\` on a \`<Filter.Item>\` collapses the chip by hand — \`Filter\` already clips the unchosen chips and keeps them in the radio group`;

/** A `<Filter.Item>` collapsed by its own class or `hidden` attribute rather than by the `Filter` that clips it. */
export const interactionFilterCollapses = defineLintRule("forge-ui-interaction-filter-collapses", {
  meta: {
    type: "problem",
    docs: {
      description: "`Filter` clips its unchosen chips itself, so a chip's own class or attribute never collapses one out of the radio group.",
    },
  },
  create(_context, report) {
    const constantText = new Map<string, string>();
    const references: { name: string; loc: SourceLocation }[] = [];
    const visitor = classExpressionVisitor((found) => {
      if (found.node.type === "VariableDeclarator") {
        const id = (found.node as VariableDeclaratorNode).id;
        if (id?.type === "Identifier") constantText.set((id as IdentifierNode).name, found.text);
        return;
      }
      if (found.node.type !== "JSXAttribute" || found.node.parent == null) return;
      if (openingTag(found.node.parent) !== FILTER_ITEM) return;
      const token = collapsingUtility(found.text);
      if (token !== undefined) report(classMessage(token), found.loc);
    });
    return {
      ...visitor,
      JSXOpeningElement(node: AstNode): void {
        if (openingTag(node) !== FILTER_ITEM) return;
        for (const name of ["class", "className"]) {
          const attribute = attributeNamed(node, name);
          if (attribute?.value == null) continue;
          for (const referenced of identifierNames(attribute.value)) references.push({ name: referenced, loc: attribute.loc });
        }
        const hidden = attributeNamed(node, "hidden");
        if (hidden === undefined || isStatedFalse(hidden.value)) return;
        report(
          "`hidden` on a `<Filter.Item>` lands on its radio and drops it from the group — `Filter` already clips the unchosen chips and keeps them in the radio group",
          hidden.loc,
        );
      },
      "Program:exit"(): void {
        for (const { name, loc } of references) {
          const text = constantText.get(name);
          const token = text === undefined ? undefined : collapsingUtility(text);
          if (token !== undefined) report(classMessage(token), loc);
        }
      },
    };
  },
});
