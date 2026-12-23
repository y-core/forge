import type { SanitizedSvg } from "./types";

const MAX_FONT_NAMES = 20;
// A name with an escape, a comment or a comma of its own reads otherwise in CSS than between the commas of its list, and `attr()` reads
// names from another attribute.
const PLAIN_NAME = /^(?:"[^"\\]*"|'[^'\\]*'|[-\w \u0080-\uffff]+)$/;

/** The drawing with its `font-family` lists held to 20 names between them, the first in document order. @internal */
export function limitFontNames(root: SanitizedSvg): SanitizedSvg {
  // Chromium looks up every name again at each size and scale a text is drawn at, and past its cache of about 100 each lookup is slow.
  const names = new Set<string>();

  function limitList(list: string): string[] {
    const kept = new Set<string>();
    for (const written of list.split(",")) {
      // Two spellings of one name are two lookups, so only the space CSS itself skips is left out.
      const name = written
        .split(/[ \t\n\f\r]+/)
        .filter((word) => word !== "")
        .join(" ");
      if (!PLAIN_NAME.test(name)) return [];
      if (names.size < MAX_FONT_NAMES) names.add(name);
      if (names.has(name)) kept.add(name);
    }
    return [...kept];
  }

  function limit(node: SanitizedSvg): SanitizedSvg {
    const attributes = node.attributes.flatMap(([name, value]): SanitizedSvg["attributes"][number][] => {
      if (name !== "font-family" || typeof value !== "string") return [[name, value]];
      const kept = limitList(value);
      return kept.length === 0 ? [] : [[name, kept.join(",")]];
    });
    return { ...node, attributes, children: node.children.map((child) => (typeof child === "string" ? child : limit(child))) };
  }

  return limit(root);
}
