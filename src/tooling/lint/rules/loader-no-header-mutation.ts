import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode, PropertyNode } from "../types.ts";

const MUTATORS = new Set(["set", "append", "delete"]);
const FUNCTION = new Set(["FunctionExpression", "ArrowFunctionExpression"]);

type Member = AstNode & { object?: AstNode; property?: AstNode & { name?: string } };

const isHeadersMember = (node: AstNode | null | undefined): boolean =>
  node?.type === "MemberExpression" && (node as Member).property?.name === "headers";

function headerMutation(call: AstNode, aliases: ReadonlySet<string>): string | undefined {
  const callee = (call as CallNode).callee as Member;
  if (callee.type !== "MemberExpression" || !MUTATORS.has(callee.property?.name ?? "")) return undefined;
  const owner = callee.object as (Member & { name?: string }) | undefined;
  const aliased = owner?.type === "Identifier" && aliases.has(owner.name ?? "");
  return isHeadersMember(owner) || aliased ? callee.property?.name : undefined;
}

type Pattern = AstNode & { name?: string; properties?: (PropertyNode & { value?: Pattern })[] };

function headersAliases(id: Pattern | undefined, init: AstNode | null | undefined): string[] {
  if (id?.type === "Identifier") return isHeadersMember(init) && id.name !== undefined ? [id.name] : [];
  if (id?.type !== "ObjectPattern") return [];
  return (id.properties ?? []).flatMap((property) =>
    keyName(property) === "headers" && property.value?.type === "Identifier" && property.value.name !== undefined ? [property.value.name] : [],
  );
}

function keyName(property: PropertyNode | undefined): string | undefined {
  const key = property?.key as (AstNode & { name?: string; value?: unknown }) | undefined;
  if (key?.type === "Identifier") return key.name;
  return key?.type === "Literal" && typeof key.value === "string" ? key.value : undefined;
}

function isDefinePage(call: AstNode | null | undefined): boolean {
  if (call?.type !== "CallExpression") return false;
  const callee = (call as CallNode).callee as Member & { name?: string };
  return callee.type === "Identifier" ? callee.name === "definePage" : callee.property?.name === "definePage";
}

function isDefinitionLoader(property: PropertyNode & { value?: AstNode }): boolean {
  const definition = property.parent;
  return keyName(property) === "loader" && definition?.type === "ObjectExpression" && isDefinePage(definition.parent);
}

function boundName(fn: AstNode): string | undefined {
  const own = (fn as AstNode & { id?: { name?: string } | null }).id?.name;
  if (fn.type === "FunctionDeclaration") return own;
  const declarator = fn.parent as (AstNode & { id?: Pattern; init?: AstNode | null }) | undefined;
  return declarator?.type === "VariableDeclarator" && declarator.init === fn && declarator.id?.type === "Identifier"
    ? declarator.id.name
    : undefined;
}

function insideLoader(node: AstNode, named: ReadonlySet<string>): boolean {
  for (let child = node, current = node.parent; current != null; child = current, current = current.parent) {
    if (FUNCTION.has(child.type) || child.type === "FunctionDeclaration") {
      const name = boundName(child);
      if (name !== undefined && named.has(name)) return true;
    }
    if (current.type !== "Property" || !FUNCTION.has(child.type)) continue;
    const property = current as PropertyNode & { value?: AstNode };
    if (property.value === child && isDefinitionLoader(property)) return true;
  }
  return false;
}

/** A `.headers.set`, `.append` or `.delete` call inside a `definePage` loader, written in place or bound to the name it passes, which runs before the response it would edit exists. */
export const loaderNoHeaderMutation = defineLintRule("forge-loader-no-header-mutation", {
  meta: {
    type: "problem",
    docs: {
      description: "A loader returns data; per-page headers belong in the definition's `headers` and `cache`, security headers in middleware.",
    },
  },
  create(_context, report) {
    const aliases = new Set<string>();
    const named = new Set<string>();
    const calls: AstNode[] = [];
    return {
      Property(node: AstNode): void {
        const property = node as PropertyNode & { value?: AstNode & { name?: string } };
        if (property.value?.type === "Identifier" && property.value.name !== undefined && isDefinitionLoader(property))
          named.add(property.value.name);
      },
      VariableDeclarator(node: AstNode): void {
        const declarator = node as AstNode & { id?: Pattern; init?: AstNode | null };
        for (const name of headersAliases(declarator.id, declarator.init)) aliases.add(name);
      },
      CallExpression(node: AstNode): void {
        calls.push(node);
      },
      "Program:exit"(): void {
        for (const node of calls) {
          const method = headerMutation(node, aliases);
          if (method === undefined || !insideLoader(node, named)) continue;
          report(
            `\`.headers.${method}(…)\` inside a \`definePage\` loader — declare the header in the page's \`headers\` or \`cache\`, or set it in \`app.use\` middleware.`,
            node.loc,
          );
        }
      },
    };
  },
});
