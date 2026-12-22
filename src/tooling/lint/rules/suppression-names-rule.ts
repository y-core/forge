import { defineLintRule } from "../report.ts";
import type { DisableDirective } from "../types.ts";

const suppresses = (directive: DisableDirective): boolean => directive.type.startsWith("disable");

/** Reports any lint suppression that names no rule. */
export const suppressionNamesRule = defineLintRule("forge-suppression-names-rule", {
  meta: {
    type: "problem",
    docs: { description: "Every `eslint-disable` directive names the rules it suppresses, so nothing else is silenced with them." },
  },
  create(context, report) {
    return {
      Program(): void {
        for (const directive of context.sourceCode.getDisableDirectives().directives) {
          // A blanket `eslint-enable` only restores what was switched off, so only the disable forms need to name rules.
          if (suppresses(directive) && directive.value.trim() === "") {
            report(
              `\`eslint-${directive.type}\` names no rule, so it suppresses every rule — name the rules it is for, so nothing else is silenced with them.`,
              { node: directive.node },
            );
          }
        }
      },
    };
  },
});
