import { defineLintRule } from "../report.ts";
import type { AstNode, ControlBarrel, ImportNode, SpecifierNode } from "../types.ts";
import { barrelOf, importedName } from "./control-barrel.ts";

/** One exported name imported from both `ui/core` and `ui/controls`, whether or not either import renames it. */
export const controlOneBarrel = defineLintRule("forge-ui-control-one-barrel", {
  meta: {
    type: "problem",
    docs: { description: "`ui/controls` shadows the `ui/core` control names, so a module takes each name from one of the two barrels." },
  },
  create(context, report) {
    const firstSeen = new Map<string, ControlBarrel>();
    return {
      ImportDeclaration(node: AstNode): void {
        const declaration = node as ImportNode;
        const source = declaration.source?.value;
        if (declaration.importKind === "type" || typeof source !== "string") return;
        const barrel = barrelOf(source, context.filename);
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
