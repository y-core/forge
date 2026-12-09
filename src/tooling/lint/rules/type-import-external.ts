import { defineLintRule } from "../report.ts";
import type { AstNode } from "../types.ts";

interface ExportNode extends AstNode {
  declaration?: (AstNode & { id?: { name?: string | undefined } | undefined }) | null | undefined;
  source?: AstNode | null | undefined;
  specifiers?: readonly { local?: { name?: string | undefined } | undefined }[] | undefined;
}

type DeclaredNode = AstNode & { id?: { name?: string | undefined } | undefined };

const DECLARED = new Set(["TSInterfaceDeclaration", "TSTypeAliasDeclaration"]);

const kindOf = (type: string): string => (type === "TSInterfaceDeclaration" ? "interface" : "type");

/** An exported interface or type alias declared somewhere other than a `types.ts`, exported where it is declared or through a local `export { … }` list. */
export const typeImportExternal = defineLintRule("forge-type-import-external", {
  meta: {
    type: "problem",
    docs: {
      description:
        "A namespace's exported types are declared in one `types.ts` per directory, so a shape can be found from its name rather than from the file that happens to use it.",
    },
  },
  create(_context, report) {
    const declaredTypes = new Map<string, string>();
    const listed: { name: string; loc: AstNode["loc"] }[] = [];
    const refuse = (type: string, name: string, loc: AstNode["loc"]): void =>
      report(
        `\`export ${kindOf(type)} ${name}\` is declared outside \`types.ts\` — move it to the \`types.ts\` beside this file and import it with its own \`import type\` line.`,
        loc,
      );
    const recordDeclared = (node: AstNode): void => {
      const name = (node as DeclaredNode).id?.name;
      if (name !== undefined && node.parent?.type !== "ExportNamedDeclaration") declaredTypes.set(name, node.type);
    };
    return {
      TSInterfaceDeclaration: recordDeclared,
      TSTypeAliasDeclaration: recordDeclared,
      ExportNamedDeclaration(node: AstNode) {
        const exported = node as ExportNode;
        const declaration = exported.declaration;
        if (declaration !== undefined && declaration !== null) {
          if (DECLARED.has(declaration.type)) refuse(declaration.type, declaration.id?.name ?? "this type", node.loc);
          return;
        }
        if (exported.source != null) return;
        for (const specifier of exported.specifiers ?? []) {
          const name = specifier.local?.name;
          if (name !== undefined) listed.push({ name, loc: node.loc });
        }
      },
      "Program:exit"() {
        for (const { name, loc } of listed) {
          const type = declaredTypes.get(name);
          if (type !== undefined) refuse(type, name, loc);
        }
      },
    };
  },
});
