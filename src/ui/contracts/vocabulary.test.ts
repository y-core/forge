import { describe, expect, it } from "bun:test";

import { APPEARANCES, PRESENTATION_ATTRS, createPresentationAttrs, TONES } from "./vocabulary";

describe("createPresentationAttrs", () => {
  it("emits every axis it was given, and nothing for one it was not", () => {
    expect(createPresentationAttrs({ tone: "primary", appearance: "soft", size: "md" })).toEqual({
      "data-tone": "primary",
      "data-appearance": "soft",
      "data-size": "md",
    });

    expect(createPresentationAttrs({})).toEqual({});
    expect(createPresentationAttrs({ tone: "primary" })).toEqual({ "data-tone": "primary" });
  });

  it("round-trips every declared tone and appearance", () => {
    expect(TONES.map((tone) => createPresentationAttrs({ tone })["data-tone"])).toEqual([...TONES]);
    expect(APPEARANCES.map((appearance) => createPresentationAttrs({ appearance })["data-appearance"])).toEqual([...APPEARANCES]);
  });

  it("writes exactly the attribute names the declaration carries", () => {
    const emitted = Object.keys(
      createPresentationAttrs({
        tone: "neutral",
        appearance: "solid",
        size: "sm",
        placement: "top-end",
        position: "bottom-right",
        labelPlacement: "after",
        decoration: "underline",
        as: "legend",
        responsive: true,
      }),
    );

    expect(emitted.sort()).toEqual([...Object.values(PRESENTATION_ATTRS)].sort());
  });
});
