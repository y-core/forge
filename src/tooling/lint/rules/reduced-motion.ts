import { classExpressionVisitor } from "../ast.ts";
import { defineLintRule } from "../report.ts";

const SETTLED = new Set(["animate-none", "transition-none"]);

// Gated at the whole class expression: one class list spans several `cn()` arguments. A transition
// moves only what changes, so gating the changed property gates it; an animation runs on its own.
const GATED = /(?<![\w-])motion-(?:safe|reduce):/;

function readUtility(token: string): string {
  return token.slice(token.lastIndexOf(":") + 1);
}

function readMotionFamily(utility: string): "animate" | "transition" | undefined {
  if (utility.startsWith("animate-")) return "animate";
  return utility.startsWith("transition") ? "transition" : undefined;
}

/** A `transition*` utility in a class expression with no `motion-safe:` or `motion-reduce:` gate, or an `animate-*` one with no gated `animate-*` beside it. */
export const reducedMotion = defineLintRule("forge-ui-reduced-motion", {
  meta: {
    type: "problem",
    docs: { description: "Authored motion is written inside `motion-safe:`, with `motion-reduce:` given the settled state or an opacity fade." },
  },
  create(_context, report) {
    return classExpressionVisitor((found) => {
      const tokens = found.text.split(/\s+/);
      const gates = tokens.filter((token) => GATED.test(token));
      const gated = { transition: gates.length > 0, animate: gates.some((token) => readMotionFamily(readUtility(token)) === "animate") };
      const hits = new Set<string>();
      for (const token of tokens) {
        const utility = readUtility(token);
        const family = readMotionFamily(utility);
        if (family !== undefined && !SETTLED.has(utility) && !gated[family]) hits.add(token);
      }
      for (const hit of hits) {
        report(
          `\`${hit}\` runs whatever the reader has asked for — author it inside \`motion-safe:\` and give \`motion-reduce:\` either the settled state or an opacity fade`,
          found.loc,
        );
      }
    });
  },
});
