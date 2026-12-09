import { describe, expect, it } from "bun:test";

import { attribute, call, element, literal, runRule } from "../lint.fixture.ts";
import { iconShapeNoSize } from "./icon-shape-no-size.ts";

const REPORT =
  '[forge-icon-shape-no-size] `<Dialog.Trigger>` takes `shape="icon"` and a `size-` or padding class — drop the class, the shape sets the box';

const trigger = (...attributes: ReturnType<typeof attribute>[]) => element("Dialog.Trigger", ...attributes);

describe("icon-shape-no-size", () => {
  it('reports a `size-` class beside `shape="icon"`', () => {
    expect(runRule(iconShapeNoSize, trigger(attribute("shape", literal("icon")), attribute("class", literal("size-8"))))).toEqual([REPORT]);
  });

  it("reports a padding class written before the shape, as a separate attribute on any line", () => {
    expect(runRule(iconShapeNoSize, trigger(attribute("class", literal("ps-2 text-muted")), attribute("shape", literal("icon"))))).toEqual([
      REPORT,
    ]);
  });

  it("reads the class out of a `cn()` argument", () => {
    const node = trigger(attribute("shape", literal("icon")), attribute("class", call("cn", literal("text-muted"), literal("px-2"))));

    expect(runRule(iconShapeNoSize, node)).toEqual([REPORT]);
  });

  it("accepts an icon trigger whose class sets no box", () => {
    expect(runRule(iconShapeNoSize, trigger(attribute("shape", literal("icon")), attribute("class", literal("text-muted-foreground"))))).toEqual(
      [],
    );
  });

  it("accepts a `size-` class on a trigger of another shape, or of none", () => {
    expect(runRule(iconShapeNoSize, trigger(attribute("shape", literal("circle")), attribute("class", literal("size-8"))))).toEqual([]);
    expect(runRule(iconShapeNoSize, trigger(attribute("class", literal("size-8"))))).toEqual([]);
  });

  it("does not read `space-x-2` or `group-hover:opacity-50` as a box class", () => {
    expect(
      runRule(iconShapeNoSize, trigger(attribute("shape", literal("icon")), attribute("class", literal("space-x-2 group-hover:opacity-50")))),
    ).toEqual([]);
  });
});
