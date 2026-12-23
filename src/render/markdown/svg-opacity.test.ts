import { describe, expect, it } from "bun:test";

import { sanitizeSvg } from "./svg";
import type { SanitizedSvg } from "./types";

function firstOf(body: string, tag: string): Record<string, unknown> | undefined {
  const clean = sanitizeSvg(`<svg>${body}</svg>`);
  const find = (node: SanitizedSvg): SanitizedSvg | undefined =>
    node.tag === tag ? node : node.children.flatMap((child) => (typeof child === "string" ? [] : (find(child) ?? [])))[0];
  return clean.ok ? Object.fromEntries(find(clean.data)?.attributes ?? []) : undefined;
}

const many = (shape: string): string => shape.repeat(300);

describe("sanitizeSvg — the opacity of shapes that would take too many layers", () => {
  it("keeps the opacity of a few stroked shapes", () => {
    expect(firstOf('<circle r="1" stroke="red" opacity=".5"/>', "circle")).toEqual({ r: "1", stroke: "red", opacity: ".5" });
  });

  it("fades the fill and the stroke of many stroked shapes instead, which takes no layer", () => {
    expect(firstOf(many('<circle stroke="red" opacity=".5"/>'), "circle")).toEqual({
      stroke: "red",
      "fill-opacity": "0.5",
      "stroke-opacity": "0.5",
    });
  });

  it("multiplies it by the opacity the shape has or inherits for each", () => {
    const shape = '<circle stroke="red" opacity="50%" fill-opacity=".5"/>';
    expect(firstOf(`<g fill-opacity=".1" stroke-opacity="20%">${many(shape)}</g>`, "circle")).toEqual({
      stroke: "red",
      "fill-opacity": "0.25",
      "stroke-opacity": "0.1",
    });
  });

  it.each([
    ["1e-6", 1e-6],
    ["5e-1", 0.5],
    ["-1", 0],
    ["1e3", 1],
  ])("reads %s as a browser does, clamped to 0 through 1", (opacity, written) => {
    const circle = firstOf(many(`<circle stroke="red" opacity="${opacity}"/>`) + many('<circle stroke="red" opacity=".5"/>'), "circle");
    expect(circle).toEqual({ stroke: "red", "fill-opacity": String(written), "stroke-opacity": String(written) });
  });

  it("multiplies by a fill opacity written with an exponent", () => {
    expect(firstOf(many('<circle stroke="red" opacity=".5" fill-opacity="5e-1"/>'), "circle")).toEqual({
      stroke: "red",
      "fill-opacity": "0.25",
      "stroke-opacity": "0.5",
    });
  });

  it.each([
    ["a group around its <use>", '<g fill-opacity=".1" stroke-opacity="0"><use href="#t"/></g>'],
    ["its <use>", '<use href="#t" fill-opacity=".1" stroke-opacity="0"/>'],
  ])("keeps the opacity of a shape whose fill and stroke are faded by %s", (_label, reuse) => {
    const target = (own: string) => `<defs><g id="t"><rect stroke="red" opacity=".5" ${own}/></g></defs>${reuse}`;
    const others = many('<circle stroke="red" opacity=".5"/>');
    expect(firstOf(target("") + others, "rect")).toEqual({ stroke: "red", opacity: ".5" });
    expect(firstOf(target('fill-opacity="1" stroke-opacity=".5"') + others, "rect")).toEqual({
      stroke: "red",
      "fill-opacity": "0.5",
      "stroke-opacity": "0.25",
    });
  });

  it("fades the shapes a <use> repeats where nothing passes on an opacity", () => {
    const body = `<defs><rect id="t" stroke="red" opacity=".5"/></defs>${'<use href="#t"/>'.repeat(300)}`;
    expect(firstOf(body, "rect")).toMatchObject({ "fill-opacity": "0.5", "stroke-opacity": "0.5" });
  });

  it("drops an opacity a browser cannot read", () => {
    expect(firstOf(many('<circle stroke="red" opacity="half"/>'), "circle")).toEqual({ stroke: "red" });
  });

  it("keeps the dashes of a drawing that is within the bound once its shapes take no layer", () => {
    expect(firstOf(`<line x2="9" stroke-dasharray="1"/>${many('<circle stroke="red" opacity=".5"/>')}`, "line")).toEqual({
      x2: "9",
      "stroke-dasharray": "1",
    });
  });
});
