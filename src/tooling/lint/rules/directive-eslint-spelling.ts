import { defineLintRule } from "../report.ts";

const OXLINT_DIRECTIVE = /^\s*(oxlint-(?:disable|enable)(?:-next-line|-line)?)(?=\s|$)/;

/** Reports a lint directive spelled `oxlint-`. */
export const directiveEslintSpelling = defineLintRule("forge-lint-directive-eslint-spelling", {
  meta: {
    type: "problem",
    docs: { description: "A lint directive is spelled `eslint-`, the only spelling `bun lint` hands to the plugins that judge it." },
  },
  create(context, report) {
    return {
      Program(): void {
        for (const comment of context.sourceCode.getAllComments?.() ?? []) {
          const spelled = OXLINT_DIRECTIVE.exec(comment.value)?.[1];
          if (spelled === undefined) continue;
          report(
            `\`${spelled}\` still suppresses, but no plugin sees it, so \`suppression-names-rule\` cannot judge it — spell it \`${spelled.replace("oxlint-", "eslint-")}\`.`,
            comment.loc,
          );
        }
      },
    };
  },
});
