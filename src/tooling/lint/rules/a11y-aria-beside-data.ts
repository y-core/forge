import { defineLintRule } from "../report.ts";
import type { AstNode, JsxAttributeNode } from "../types.ts";

// Hand-listed rather than imported: this namespace is a leaf and may not reach into `ui`
// (NAMESPACES.md §4a). `src/ui/contracts/state-attrs.test.ts` holds the two lists together.
/** The state flags `createStateAttrs` emits as a bare presence hook, minus their `data-` prefix. */
export const PRESENCE_STATES: readonly string[] = ["pressed", "checked", "selected", "disabled", "invalid", "busy"];

const PRESENCE_ATTRS = new Set(PRESENCE_STATES.map((state) => `data-${state}`));

/** A `data-*` state attribute written by hand rather than emitted through `createStateAttrs`. */
export const a11yAriaBesideData = defineLintRule("forge-ui-a11y-aria-beside-data", {
  meta: {
    type: "problem",
    docs: { description: "A state hook is emitted through `createStateAttrs`, so its `aria-*` counterpart is never written alone." },
  },
  create(_context, report) {
    return {
      JSXAttribute(node: AstNode): void {
        const name = (node as JsxAttributeNode).name?.name ?? "";
        if (!PRESENCE_ATTRS.has(name)) return;
        report(
          `hand-written \`${name}\` — emit it through \`createStateAttrs\`, beside its \`aria-${name.slice("data-".length)}\` counterpart`,
          node.loc,
        );
      },
    };
  },
});
