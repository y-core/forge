import { describe, expect, it } from "bun:test";

import { sanitizeSvg } from "./svg";
import type { SanitizedSvg } from "./types";

const names = (count: number, from = 0): string => Array.from({ length: count }, (_unused, at) => `f${from + at}`).join(",");
const uses = (count: number, id: string, step: number): string =>
  Array.from({ length: count }, (_unused, at) => `<use href="#${id}" font-size="${1 + step * (at + 1)}em"/>`).join("");

function familiesOf(node: SanitizedSvg): string[] {
  const own = node.attributes.flatMap(([name, value]) => (name === "font-family" ? [String(value)] : []));
  return [...own, ...node.children.flatMap((child) => (typeof child === "string" ? [] : familiesOf(child)))];
}

function kept(body: string): string[] | string {
  const clean = sanitizeSvg(`<svg>${body}</svg>`);
  return clean.ok ? familiesOf(clean.data) : clean.error;
}

describe("sanitizeSvg — the font names a drawing keeps", () => {
  it("keeps an ordinary list whole, on every element that writes it", () => {
    const text = '<text font-family="Inter, &quot;Segoe UI&quot;, Roboto, Arial, sans-serif">b</text>';
    expect(kept(text.repeat(50))).toEqual(Array.from({ length: 50 }, () => 'Inter,"Segoe UI",Roboto,Arial,sans-serif'));
  });

  it.each(["'Name (Display)'", "sans-serif", "Segoe UI", "Größe", "游ゴシック", "Font_2"])("keeps the name %s", (name) => {
    expect(kept(`<text font-family="${name}">b</text>`)).toEqual([name]);
  });

  it("keeps the first 20 names of a longer list", () => {
    expect(kept(`<text font-family="${names(20)}">b</text>`)).toEqual([names(20)]);
    expect(kept(`<text font-family="${names(21)}">b</text>`)).toEqual([names(20)]);
  });

  it("holds all the lists of a drawing to 20 names between them, in document order, and drops a list left with none", () => {
    const lists = [names(15), names(10, 10), names(3, 50), names(2)];
    expect(kept(lists.map((list) => `<text font-family="${list}">b</text>`).join(""))).toEqual([names(15), names(10, 10), names(2)]);
  });

  it("counts a name once whatever the space around it, and each spelling of it as a name of its own", () => {
    expect(kept(`<text font-family="Arial, Arial ,Arial,${names(19)}">b</text>`)).toEqual([`Arial,${names(19)}`]);
    expect(kept(`<text font-family="Arial,ARIAL,&#160;Arial,${names(20)}">b</text>`)).toEqual([`Arial,ARIAL,\u00a0Arial,${names(17)}`]);
  });

  it("keeps a repeated name once, so a list is no longer than its names", () => {
    expect(kept(`<g font-family="${`${names(19)},`.repeat(1_000)}f0"><text>b</text></g>`)).toEqual([names(19)]);
  });

  it.each([
    ["a comma inside a quoted name", Array.from({ length: 130 }, (_unused, at) => `'${[...at.toString(2).padStart(8, "0")].join(",")}'`).join(",")],
    ["an escaped comma", Array.from({ length: 130 }, (_unused, at) => `a${[...at.toString(2).padStart(8, "0")].join("\\,")}`).join(",")],
    ["a list read from another attribute", "attr(id type(*))"],
    ["one read from path data", "attr(d type(*))"],
    ["one read from a label", "ATTR( aria-label type(*) )"],
    ["one after a plain name", "Arial, attr(id type(*))"],
    ["a variable", "var(--x, a, b)"],
    ["an environment value", "env(x, a)"],
    ["an escape", "\\41 rial, serif"],
    ["a comment", "a/*,*/b, serif"],
    ["an open quote", "'Arial, serif"],
    ["two quoted names without a comma", "'a' 'b', serif"],
    ["an empty name", "Arial,,serif"],
  ])("drops a list holding %s, which the names between its commas do not tell", (_label, list) => {
    expect(kept(`<text font-family="${list}">b</text>`)).toEqual([]);
  });

  it.each([
    [
      "on a group around uses of many sizes",
      `<text id="t">b</text><g id="g">${uses(40, "t", 0.001)}</g><g font-family="${names(130)}">${uses(22, "g", 0.05)}</g>`,
    ],
    [
      "on a text used at many sizes",
      `<text id="t" font-family="${names(130)}">b</text><g id="g">${uses(20, "t", 0.001)}</g>${uses(20, "g", 0.05)}`,
    ],
    [
      "on a group over written texts of many sizes",
      `<g font-family="${names(800)}">${Array.from({ length: 100 }, (_unused, at) => `<text font-size="${10 + at}">b</text>`).join("")}</g>`,
    ],
  ])("cuts a list of over 100 names to 20, %s", (_label, body) => {
    expect(kept(body)).toEqual([names(20)]);
  });
});
