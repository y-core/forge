import { childrenOf } from "../ast.ts";
import { attributeNamed, enclosingElement, openingTag, statedString } from "../jsx.ts";
import { defineLintRule } from "../report.ts";
import type { AstNode, IdentifierNode, JsxAttributeNode, LiteralNode, PropertyNode } from "../types.ts";

/** The compound members of each root that derive an id from their own `scope` prop. */
const MEMBERS: Readonly<Record<string, ReadonlySet<string>>> = {
  FormField: new Set(["Label", "Description", "Error"]),
  CheckboxGroup: new Set(["Item", "Description", "Error"]),
  RadioGroup: new Set(["Item", "Description", "Error"]),
};

/** A group root takes `scope` itself; `FormField`'s root renders a `<fieldset>` and takes none. */
const ROOT_TAKES_SCOPE = new Set(["CheckboxGroup", "RadioGroup"]);

type ObjectNode = AstNode & { properties?: readonly AstNode[] };
type ValuedProperty = PropertyNode & { value?: AstNode };

/** One place a scope is stated, or left out, and what it states. */
interface Participant {
  node: AstNode;
  label: string;
  /** `null` when it states no scope; `"?"` when the value is computed and cannot be compared. */
  scope: string | null;
}

/** What a scope expression states, comparable across members — a literal's text or a bare name. */
function scopeKey(value: AstNode | null | undefined): string {
  const stated = statedString(value);
  if (stated !== undefined) return `"${stated}"`;
  const inner = value?.type === "JSXExpressionContainer" ? (value as { expression?: AstNode }).expression : value;
  if (inner?.type === "Literal" && typeof (inner as LiteralNode).value === "string") return `"${String((inner as LiteralNode).value)}"`;
  return inner?.type === "Identifier" ? (inner as IdentifierNode).name : "?";
}

/** The scope an element's `scope` attribute states. */
function attributeScope(opening: AstNode): string | null {
  const attribute = attributeNamed(opening, "scope");
  return attribute === undefined ? null : scopeKey((attribute as JsxAttributeNode).value);
}

/** The scope a control's `field={{ … }}` descriptor states, or `undefined` when `field` is no object literal. */
function descriptorScope(opening: AstNode): string | null | undefined {
  const value = attributeNamed(opening, "field")?.value;
  const object = value?.type === "JSXExpressionContainer" ? (value as { expression?: AstNode }).expression : undefined;
  if (object?.type !== "ObjectExpression") return undefined;
  for (const property of (object as ObjectNode).properties ?? []) {
    const key = (property as PropertyNode).key;
    if (property.type === "Property" && (key?.name ?? key?.value) === "scope") return scopeKey((property as ValuedProperty).value);
  }
  return null;
}

/** Every opening element under `node`, not descending into another compound root, which is judged on its own. */
function openingsWithin(node: AstNode, own: AstNode, out: Set<AstNode> = new Set()): Set<AstNode> {
  for (const child of childrenOf(node)) {
    if (child === own || out.has(child)) continue;
    if (child.type === "JSXOpeningElement") {
      if (openingTag(child) in MEMBERS) continue;
      out.add(child);
    }
    const nested = (child as { openingElement?: AstNode }).openingElement;
    if (nested !== undefined && openingTag(nested) in MEMBERS) continue;
    openingsWithin(child, own, out);
  }
  return out;
}

/** The root and each member and control descriptor inside it that a `scope` reaches. */
function participants(root: string, opening: AstNode, element: AstNode): Participant[] {
  const found: Participant[] = ROOT_TAKES_SCOPE.has(root) ? [{ node: opening, label: `<${root}>`, scope: attributeScope(opening) }] : [];
  const members = MEMBERS[root] ?? new Set<string>();
  for (const inner of openingsWithin(element, opening)) {
    const tag = openingTag(inner);
    const [owner, part] = tag.split(".");
    if (owner === root && part !== undefined && members.has(part)) found.push({ node: inner, label: `<${tag}>`, scope: attributeScope(inner) });
    else if (root === "FormField") {
      const scope = descriptorScope(inner);
      if (scope !== undefined) found.push({ node: inner, label: `<${tag}>`, scope });
    }
  }
  return found;
}

/** A compound form member whose `scope` differs from the one its root or its first scoped sibling states. */
export const formScopeConsistent = defineLintRule("forge-ui-form-scope-consistent", {
  meta: {
    type: "problem",
    docs: { description: "Each compound form member derives its id from its own `scope`, so every member and the control state the same one." },
  },
  create(_context, report) {
    return {
      JSXOpeningElement(node: AstNode): void {
        const root = openingTag(node);
        const element = enclosingElement(node);
        if (!(root in MEMBERS) || element === undefined) return;
        const all = participants(root, node, element);
        const reference = all.find((participant) => participant.scope !== null);
        if (reference === undefined || reference.scope === "?") return;
        for (const participant of all) {
          if (participant === reference || participant.scope === reference.scope || participant.scope === "?") continue;
          const stated = participant.scope === null ? "states no `scope`" : `states \`scope\` ${participant.scope}`;
          report(
            `\`${participant.label}\` ${stated}, but \`${reference.label}\` states ${reference.scope} — its id no longer matches the one the rest of the field points at.`,
            participant.node.loc,
          );
        }
      },
    };
  },
});
