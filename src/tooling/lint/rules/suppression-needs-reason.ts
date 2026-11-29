import { defineLintRule } from "../report.ts";
import type { DisableDirective } from "../types.ts";

const named = (directive: DisableDirective): string => (directive.value === "" ? "every rule" : `\`${directive.value}\``);

// A blanket `oxlint-enable` only restores what was switched off, so naming rules is required of the disable forms alone.
const suppresses = (directive: DisableDirective): boolean => directive.type.startsWith("disable");

/** Reports any lint suppression that names no rule, or that is written without a reason. */
export const suppressionNeedsReason = defineLintRule("forge-suppression-needs-reason", {
  meta: {
    type: "problem",
    docs: {
      description:
        "Every `oxlint-disable` directive names the rules it suppresses and states why, so a suppression can be judged rather than only counted.",
    },
  },
  create(context, report) {
    return {
      Program(): void {
        for (const directive of context.sourceCode.getDisableDirectives().directives) {
          if (suppresses(directive) && directive.value.trim() === "") {
            report(
              `\`oxlint-${directive.type}\` names no rule, so it suppresses every rule — name the rules it is for, so nothing else is silenced with them.`,
              { node: directive.node },
            );
          }
          if (directive.justification.trim() !== "") continue;
          report(
            `\`oxlint-${directive.type}\` for ${named(directive)} with no reason — append \` -- <why>\`, so the next reader can judge the suppression rather than only count it.`,
            { node: directive.node },
          );
        }
      },
    };
  },
});
