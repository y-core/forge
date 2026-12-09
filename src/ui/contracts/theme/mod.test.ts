import { describe, expect, it } from "bun:test";

import * as themeBarrel from "./mod";

const CUSTOMIZER_NAMES = [
  "CUSTOMIZE_SCOPE",
  "COPY_SCOPE",
  "COPY_ACTION",
  "COPY_TARGET_ATTR",
  "COPY_LABEL_ATTR",
  "COPY_CONFIRM_MS",
  "COPY_TARGETS",
  "PRESET_PARAM",
  "PRESET_ACTION",
  "PRESET_CUSTOM",
  "SCALE_ROW_ATTR",
  "HEX_ATTR",
  "SCALE_ROWS",
  "STEP_SEGMENTS",
  "deriveRatioKey",
  "listLeverRows",
  "matchPreset",
  "PRESET_FIELDS",
];

describe("ui/contracts/theme barrel", () => {
  it("publishes no customizer copy, scope name or DOM key, which the customizer's own app owns", () => {
    expect(CUSTOMIZER_NAMES.filter((name) => name in themeBarrel)).toEqual([]);
  });

  it("declares each dial by its value alone, carrying no label for a customizer to print", () => {
    expect(themeBarrel.DIALS.filter((dial) => ["label", "short", "group"].some((key) => key in dial)).map((dial) => dial.field)).toEqual([]);
  });

  it("still publishes what the gate and a generator read", () => {
    expect(
      ["DIALS", "GRAY_RAMP", "ACCENT_RAMP", "CONTRAST_PAIRS", "buildTheme", "formatSchemeCss", "formatDialQuery"].filter(
        (name) => !(name in themeBarrel),
      ),
    ).toEqual([]);
  });
});
