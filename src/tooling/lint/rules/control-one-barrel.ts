import { defineLintRule } from "../report.ts";
import type { AstNode, LiteralNode } from "../types.ts";

type Barrel = "ui/core" | "ui/controls";

type ImportNode = AstNode & { source?: LiteralNode; importKind?: string; specifiers?: readonly AstNode[] };
type SpecifierNode = AstNode & { importKind?: string; imported?: AstNode & { name?: string; value?: unknown } };

/** Which shadowing barrel a specifier reaches, published subpath or relative source alike. */
function barrelOf(specifier: string): Barrel | undefined {
  if (/(?:^|\/)ui\/core(?:\/|$)|^\.\.\/core\//.test(specifier)) return "ui/core";
  if (/(?:^|\/)ui\/controls(?:\/|$)|^\.\.\/controls\//.test(specifier)) return "ui/controls";
  return undefined;
}

/** The exported name a named import takes, before any `as` renames it locally. */
function importedName(specifier: SpecifierNode): string | undefined {
  if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") return undefined;
  const imported = specifier.imported;
  return imported?.name ?? (typeof imported?.value === "string" ? imported.value : undefined);
}

/** One exported name imported from both `ui/core` and `ui/controls`, whether or not either import renames it. */
export const controlOneBarrel = defineLintRule("forge-ui-control-one-barrel", {
  meta: {
    type: "problem",
    docs: { description: "`ui/controls` shadows the `ui/core` control names, so a module takes each name from one of the two barrels." },
  },
  create(_context, report) {
    const firstSeen = new Map<string, Barrel>();
    return {
      ImportDeclaration(node: AstNode): void {
        const declaration = node as ImportNode;
        const source = declaration.source?.value;
        if (declaration.importKind === "type" || typeof source !== "string") return;
        const barrel = barrelOf(source);
        if (barrel === undefined) return;
        for (const specifier of declaration.specifiers ?? []) {
          const name = importedName(specifier as SpecifierNode);
          if (name === undefined) continue;
          const earlier = firstSeen.get(name);
          if (earlier === undefined) firstSeen.set(name, barrel);
          else if (earlier !== barrel)
            report(
              `\`${name}\` is imported from both \`${earlier}\` and \`${barrel}\` — take it from one, the bound or the unbound variant.`,
              specifier.loc,
            );
        }
      },
    };
  },
});
