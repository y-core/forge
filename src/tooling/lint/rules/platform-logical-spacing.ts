import { classLiteralVisitor } from "../ast.ts";
import { defineLintRule } from "../report.ts";

// The inline axis only, and only the utilities Tailwind gives a logical spelling: a block-axis
// rewrite changes no rendering in any writing mode forge ships, so mirroring is the whole point.
const PHYSICAL_UTILITY =
  // warden-allow forge-ui-one-radius — the regex that detects physical radius utilities, not a radius in use
  /(?<![\w-])(?:[a-z][a-z0-9-]*:)*-?(?:(?:scroll-)?[mp][lr]-[a-z0-9./[\]()%-]+|(?:border|rounded)-[lr](?![a-z])[a-z0-9./[\]()%-]*|rounded-[tb][lr](?![a-z])[a-z0-9./[\]()%-]*|text-(?:left|right))(?![\w])/g;

const UTILITY_SWAP: readonly (readonly [RegExp, string])[] = [
  [/^ml-/, "ms-"],
  [/^mr-/, "me-"],
  [/^pl-/, "ps-"],
  [/^pr-/, "pe-"],
  [/^scroll-ml-/, "scroll-ms-"],
  [/^scroll-mr-/, "scroll-me-"],
  [/^scroll-pl-/, "scroll-ps-"],
  [/^scroll-pr-/, "scroll-pe-"],
  [/^border-l\b/, "border-s"],
  [/^border-r\b/, "border-e"],
  [/^rounded-l\b/, "rounded-s"],
  [/^rounded-r\b/, "rounded-e"],
  [/^rounded-tl\b/, "rounded-ss"],
  [/^rounded-tr\b/, "rounded-se"],
  [/^rounded-bl\b/, "rounded-es"],
  [/^rounded-br\b/, "rounded-ee"],
  [/^text-left$/, "text-start"],
  [/^text-right$/, "text-end"],
];

/** The logical spelling of a physical Tailwind utility, variants preserved. */
export function logicalUtility(token: string): string {
  const variants = token.slice(0, token.lastIndexOf(":") + 1);
  const signed = token.slice(variants.length);
  const sign = signed.startsWith("-") ? "-" : "";
  const base = signed.slice(sign.length);
  for (const [physical, logical] of UTILITY_SWAP) {
    if (physical.test(base)) return `${variants}${sign}${base.replace(physical, logical)}`;
  }
  return token;
}

/** A physical Tailwind utility, which does not mirror in a right-to-left writing mode. */
export const platformLogicalSpacing = defineLintRule("forge-ui-platform-logical-spacing", {
  meta: {
    type: "problem",
    docs: { description: "Inline-axis spacing is written logically, so the layout mirrors with the writing mode instead of staying left-handed." },
  },
  create(_context, report) {
    return classLiteralVisitor((found) => {
      const hits = new Set<string>();
      for (const match of found.text.matchAll(PHYSICAL_UTILITY)) hits.add(match[0]);
      for (const hit of hits) report(`physical utility \`${hit}\` — use \`${logicalUtility(hit)}\``, found.loc);
    });
  },
});
