import { describe, expect, it } from "bun:test";

import { sanitizeSvg } from "./svg";
import type { SanitizedSvg } from "./types";

function dashesOf(node: SanitizedSvg): string[] {
  const own = node.attributes.flatMap(([name, value]) => (name === "stroke-dasharray" ? [`${node.tag} ${String(value)}`] : []));
  return [...own, ...node.children.flatMap((child) => (typeof child === "string" ? [] : dashesOf(child)))];
}

function kept(body: string): string[] | string {
  const clean = sanitizeSvg(`<svg>${body}</svg>`);
  return clean.ok ? dashesOf(clean.data) : clean.error;
}

const uses = (count: number, id: string): string => `<use href="#${id}"/>`.repeat(count);

describe("sanitizeSvg — the dashes a drawing keeps", () => {
  it.each([
    ["a line", '<line x2="10000" stroke-dasharray="1"/>', '<line x2="10010" stroke-dasharray="1"/>'],
    ["a rect", '<rect width="4000" height="1000" stroke-dasharray="1"/>', '<rect width="4000" height="1010" stroke-dasharray="1"/>'],
    ["a circle", '<circle r="1590" stroke-dasharray="1"/>', '<circle r="1600" stroke-dasharray="1"/>'],
    ["an ellipse", '<ellipse rx="9" ry="1590" stroke-dasharray="1"/>', '<ellipse rx="9" ry="1600" stroke-dasharray="1"/>'],
    ["a polyline", '<polyline points="0,0 3000,4000" stroke-dasharray="1"/>', '<polyline points="0,0 6010,8000" stroke-dasharray="1"/>'],
    ["an absolute path", '<path d="M9 9H5009V5009" stroke-dasharray="1"/>', '<path d="M9 9H5009V5029" stroke-dasharray="1"/>'],
    ["a relative path", '<path d="m9 9h5000v5000" stroke-dasharray="1"/>', '<path d="m9 9h5000v5010" stroke-dasharray="1"/>'],
    ["a closed path", '<path d="M0 0h5000z" stroke-dasharray="1"/>', '<path d="M0 0h5010z" stroke-dasharray="1"/>'],
    ["a curve", '<path d="M0 0C0 3000 3000 3000 3000 0" stroke-dasharray="1"/>', '<path d="M0 0C0 4000 4000 4000 4000 0" stroke-dasharray="1"/>'],
    ["a smooth curve", '<path d="M0 0Q50 50 100 0T200 0" stroke-dasharray="1"/>', '<path d="M0 0Q5000 0 0 0T0 0" stroke-dasharray="1"/>'],
    ["an arc", '<path d="M0 0A9 9 0 0 1 18 0" stroke-dasharray="1"/>', '<path d="M0 0A1 1000 0 0 1 100 0" stroke-dasharray="1"/>'],
    ["an uneven dash list", '<line x2="5000" stroke-dasharray="1 0 0 3"/>', '<line x2="10010" stroke-dasharray="1 0 0 3"/>'],
  ])("keeps the dashes of %s within the bound, and draws it solid past it", (_label, within, past) => {
    expect([kept(within).length, kept(past)]).toEqual([1, []]);
  });

  it.each([
    ["written once", '<path id="t" d="M0 0L600 600" stroke-dasharray=".001"/>'],
    ["reused 880 times", `<path id="t" d="M0 0L600 600" stroke-dasharray=".001"/><g id="g">${uses(40, "t")}</g>${uses(22, "g")}`],
    [
      "listed at length and reused",
      `<path id="t" d="M0 0h9" stroke-dasharray="${"1000 ".repeat(25_000)}"/><g id="g">${uses(40, "t")}</g>${uses(22, "g")}`,
    ],
    ["listed past 20 lengths", `<line x2="9" stroke-dasharray="${"9 ".repeat(21)}"/>`],
    ["inherited from a group", `<g stroke-dasharray=".001"><path id="t" d="M0 0L600 600"/></g>${uses(40, "t")}`],
    ["inherited through the uses", `<path id="t" d="M0 0L600 600"/><g stroke-dasharray=".001">${uses(40, "t")}</g>`],
    ["under a value a browser inherits past", '<g stroke-dasharray=".001"><path d="M0 0L600 600" stroke-dasharray="&#160;5"/></g>'],
    ["in another unit", '<line x2="100" stroke-dasharray="1%"/>'],
    ["on a length in another unit", '<line x2="100%" stroke-dasharray="5"/>'],
    ["on a length past the longest a browser keeps", '<path d="M0 0L2e13 1e13 9 9" stroke-dasharray="1e30"/>'],
    ["on a length too long to be a number", '<path d="M0 0L2e13 1e13 9 9" stroke-dasharray="1e400"/>'],
    ["on one such length in a list", '<path d="M0 0L2e13 1e13 9 9" stroke-dasharray="5 1e400"/>'],
    ["on an arc whose second flag is written 00", '<path d="M600 600A.001 .001 0 00 0 600 600" stroke-dasharray=".001"/>'],
    ["on an arc whose second flag is written 01", '<path d="M600 600A.001 .001 0 01 0 600 600" stroke-dasharray=".001"/>'],
    ["on an arc whose second flag is written 1.0", '<path d="M600 600A.001 .001 0 1.0 0 600 600" stroke-dasharray=".001"/>'],
    ["on an arc whose second flag is written 0.0", '<path d="M600 600A.001 .001 0 0.0 0 600 600" stroke-dasharray=".001"/>'],
    [
      "on an arc reused 880 times",
      `<path id="t" d="M600 600A.001 .001 0 00 0 600 600" stroke-dasharray=".01"/><g id="g">${uses(40, "t")}</g>${uses(22, "g")}`,
    ],
    ["on an arc whose flags run together", '<path d="M0 0A9 9 0 0118 0" stroke-dasharray="5"/>'],
  ])("draws a line solid where its dashes are too many or cannot be counted: %s", (_label, body) => {
    expect(kept(body)).toEqual([]);
  });

  it("keeps a list of 20 lengths", () => {
    expect(kept(`<line x2="9" stroke-dasharray="${"9 ".repeat(20)}"/>`)).toHaveLength(1);
  });

  it("keeps a dash longer than its line", () => {
    expect(kept('<line x2="600" stroke-dasharray="1000"/>')).toEqual(["line 1000"]);
  });

  it("keeps the dashes of an ordinary chart, whose undashed shapes count for none", () => {
    const grid = Array.from({ length: 10 }, (_unused, at) => `<line x2="600" y1="${at}" y2="${at}"/>`).join("");
    const chart = `<g stroke-dasharray="4 4">${grid}</g>${'<path d="M0 0H600V600"/>'.repeat(500)}`;
    expect(kept(chart)).toEqual(["g 4 4"]);
  });

  it("draws text solid, whatever it inherits, and leaves a drawing without dashes as it is", () => {
    expect(kept('<g stroke-dasharray="4"><text stroke-dasharray="5"><tspan stroke-dasharray="6">b</tspan></text></g>')).toEqual([
      "g 4",
      "text none",
    ]);
    expect(kept("<text>b</text>")).toEqual([]);
  });

  it("answers unparseable where the drawing is past the bound without its dashes too", () => {
    expect(kept(`<g id="g">${"<rect/>".repeat(99)}</g>${uses(30, "g")}<line x2="9" stroke-dasharray="1"/>`)).toBe("unparseable");
  });
});
