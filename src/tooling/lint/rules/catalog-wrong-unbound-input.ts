import { attributeNamed, attributesOf, openingTag } from "../jsx.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode, IdentifierNode, ImportNode, SpecifierNode } from "../types.ts";
import { BOUND_CONTROL_NAMES, barrelOf, importedName } from "./control-barrel.ts";

const CONTROLS_SOURCE = /\/ui\/controls\/[^/]+$/;

/** Whether an attribute spreads a call to one of `fieldAttrNames` — `{...createFieldAttr("email")}`. */
function spreadsFieldAttr(attribute: AstNode, fieldAttrNames: ReadonlySet<string>): boolean {
  if (attribute.type !== "JSXSpreadAttribute") return false;
  const argument = (attribute as { argument?: AstNode & { callee?: AstNode } }).argument;
  if (argument?.type !== "CallExpression" || argument.callee?.type !== "Identifier") return false;
  return fieldAttrNames.has((argument.callee as IdentifierNode).name);
}

/** A `ui/core` control that `ui/controls` binds, handed `data-field` by hand instead. */
export const catalogWrongUnboundInput = defineLintRule("forge-ui-catalog-wrong-unbound-input", {
  meta: {
    type: "problem",
    docs: {
      description: "A control bound to a signal is the `ui/controls` one taking `bind`, never the `ui/core` one handed `data-field` by hand.",
    },
  },
  create(context, report) {
    const fieldAttrNames = new Set(["createFieldAttr"]);
    const namespaces = new Set<string>();
    const shadowed = new Map<string, string>();
    const inControls = CONTROLS_SOURCE.test((context.filename ?? "").replaceAll("\\", "/"));
    return {
      ImportDeclaration(node: AstNode): void {
        const declaration = node as ImportNode;
        const source = declaration.source?.value;
        if (declaration.importKind === "type" || typeof source !== "string") return;
        const specifiers = (declaration.specifiers ?? []) as readonly SpecifierNode[];
        for (const specifier of specifiers) {
          const local = specifier.local?.name;
          if (local !== undefined && importedName(specifier) === "createFieldAttr") fieldAttrNames.add(local);
        }
        if (barrelOf(source) !== "ui/core" || (inControls && source.startsWith("../core/"))) return;
        for (const specifier of specifiers) {
          const local = specifier.local?.name;
          if (local === undefined) continue;
          if (specifier.type === "ImportNamespaceSpecifier") {
            namespaces.add(local);
            continue;
          }
          const name = importedName(specifier);
          if (name !== undefined && BOUND_CONTROL_NAMES.has(name)) shadowed.set(local, name);
        }
      },
      JSXOpeningElement(node: AstNode): void {
        const tag = openingTag(node);
        const [root = "", part] = tag.split(".");
        const name = shadowed.get(root) ?? (part !== undefined && namespaces.has(root) && BOUND_CONTROL_NAMES.has(part) ? part : undefined);
        if (name === undefined) return;
        const bound =
          attributeNamed(node, "data-field") !== undefined || attributesOf(node).some((attribute) => spreadsFieldAttr(attribute, fieldAttrNames));
        if (!bound) return;
        report(`\`<${tag}>\` from \`ui/core\` is bound by hand — render \`${name}\` from \`ui/controls\` and pass \`bind\``, node.loc);
      },
    };
  },
});
