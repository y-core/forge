import { defineLintRule } from "../report.ts";
import type { AstNode, CallNode, LiteralNode, TemplateLiteralNode } from "../types.ts";

const ENV_KEY = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

function literalText(node: AstNode | undefined): string | undefined {
  if (node?.type === "Literal") {
    const { value } = node as LiteralNode;
    return typeof value === "string" ? value : undefined;
  }
  if (node?.type === "TemplateLiteral") return (node as TemplateLiteralNode).quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(" ");
  return undefined;
}

const CHECK = "createVouchedCheck";

type Named = AstNode & { name?: string | undefined; value?: unknown };

interface Specifier extends AstNode {
  imported?: Named | undefined;
  local?: Named | undefined;
}

/** A `createVouchedCheck` whose vouched message spells an UPPER_SNAKE env key, which belongs to the consuming app rather than to the schema. */
export const vouchedMessageEnvKey = defineLintRule("forge-vouched-message-env-key", {
  meta: {
    type: "problem",
    docs: {
      description:
        "A `createVouchedCheck` message names the requirement, not the env key that supplies the value: which key that is belongs to the consuming app, and the `<field>:` prefix already locates it.",
    },
  },
  create(_context, report) {
    const names = new Set([CHECK]);
    const namespaces = new Set<string>();
    const namesCheck = (callee: AstNode | undefined): boolean => {
      if (callee?.type === "Identifier") return names.has((callee as Named).name ?? "");
      const member = callee as (AstNode & { object?: Named; property?: Named; computed?: boolean }) | undefined;
      if (member?.type !== "MemberExpression" || member.computed === true || member.property?.name !== CHECK) return false;
      return member.object?.type === "Identifier" && namespaces.has(member.object.name ?? "");
    };
    return {
      ImportDeclaration(node: AstNode) {
        for (const specifier of (node as unknown as { specifiers?: Specifier[] }).specifiers ?? []) {
          const local = specifier.local?.name;
          if (local === undefined) continue;
          const imported = specifier.imported?.name ?? specifier.imported?.value;
          if (specifier.type === "ImportSpecifier" && imported === CHECK) names.add(local);
          if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(local);
        }
      },
      CallExpression(node: AstNode) {
        const { callee, arguments: args } = node as CallNode;
        if (!namesCheck(callee)) return;
        const key = ENV_KEY.exec(literalText(args?.[1]) ?? "")?.[0];
        if (key === undefined) return;
        report(
          `\`createVouchedCheck\` message names \`${key}\`, an env key — name the requirement, since the consuming app picks the key and the \`<field>:\` prefix already locates it`,
          node.loc,
        );
      },
    };
  },
});
