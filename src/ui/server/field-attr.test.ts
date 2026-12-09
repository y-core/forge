import { describe, expect, it } from "bun:test";

import { createFieldAttr } from "./field-attr";

describe("createFieldAttr", () => {
  it("returns the data-field attribute for a field name", () => {
    expect(createFieldAttr("gridVisible")).toEqual({ "data-field": "gridVisible" });
  });

  it("keeps a name verbatim that a case or separator normalization would change", () => {
    expect(createFieldAttr("Grid_visible-2")).toEqual({ "data-field": "Grid_visible-2" });
  });
});
