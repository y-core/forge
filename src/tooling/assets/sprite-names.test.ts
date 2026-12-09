import { describe, expect, it } from "bun:test";

import { findSpriteNameCollisions, spriteExportStem, spriteMetaName } from "./sprite-names";

describe("spriteMetaName() and spriteExportStem()", () => {
  it("derive the generated constant and export stem from a group key", () => {
    expect([spriteMetaName("ui-x"), spriteExportStem("ui-x")]).toEqual(["UI_X_META", "UiX"]);
    expect([spriteMetaName("ui.brand"), spriteExportStem("ui.brand")]).toEqual(["UI_BRAND_META", "UiBrand"]);
  });
});

describe("findSpriteNameCollisions()", () => {
  it("names each pair of keys that generate the same name, once", () => {
    expect(findSpriteNameCollisions(["ui-x", "ui_x", "uiX", "icons"])).toEqual([
      ["ui-x", "ui_x"],
      ["ui-x", "uiX"],
    ]);
  });

  it("answers no pair for keys whose names differ", () => {
    expect(findSpriteNameCollisions(["ui", "brand", "ui-brand"])).toEqual([]);
  });
});
