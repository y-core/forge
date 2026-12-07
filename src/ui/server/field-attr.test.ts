import { describe, expect, it } from "bun:test";

import { createFieldAttr } from "./field-attr";

describe("createFieldAttr", () => {
  it("returns the data-field attribute for a field name", () => {
    expect(createFieldAttr("gridVisible")).toEqual({ "data-field": "gridVisible" });
  });

  it("preserves the exact name (no transformation)", () => {
    expect(createFieldAttr("sensitivityZoom")).toEqual({ "data-field": "sensitivityZoom" });
  });
});
