import { describe, expect, it } from "bun:test";

import { createElement } from "../render/jsx/element";
import { render } from "./render";

describe("render", () => {
  it("renders an element to its exact HTML string", async () => {
    expect(await render(createElement("div", { children: "hello" }))).toBe("<div>hello</div>");
  });

  it("escapes HTML entities in text", async () => {
    expect(await render(createElement("span", { children: "A&B" }))).toBe("<span>A&amp;B</span>");
  });

  it("returns a plain string type", async () => {
    const out = await render(createElement("br", null));
    expect(typeof out).toBe("string");
    expect(out).toBe("<br>");
  });
});
