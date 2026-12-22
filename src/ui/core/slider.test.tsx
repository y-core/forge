import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { createFieldAttr } from "../server/field-attr";
import { Announcer } from "./announcer";
import { Slider, sanitizeRangeValue } from "./slider";

const INPUT = 'data-slot="slider"';
const BARE = { "data-slot": "slider", type: "range", "data-size": "md" };

function readoutOf(html: string): string {
  return /<output[^>]*>([^<]*)<\/output>/.exec(html)?.[1] ?? "";
}

const LIVE_ROLES = new Set(["alert", "status", "log"]);

function liveRegionSlotsOf(html: string): string[] {
  const slots: string[] = [];
  for (const [tag, name] of html.matchAll(/<([a-z][a-z0-9-]*)(?:\s[^>]*)?>/g)) {
    const attrs = readAttributes(tag);
    const live = attrs["aria-live"];
    const role = attrs["role"];
    const isLive = live !== undefined ? live !== "off" : role !== undefined ? LIVE_ROLES.has(role) : name === "output";
    if (isLive) slots.push(attrs["data-slot"] ?? "");
  }
  return slots;
}

describe("Slider", () => {
  it("renders the whole control exactly, caller class merged last and a forwarded value escaped", async () => {
    expect(await render(<Slider min={0} max={10} step={1} value={4} class='extra-class' data-note="R&D's" />)).toBe(
      '<input data-slot="slider" type="range" data-size="md" class="state-busy state-disabled w-full appearance-none rounded-full' +
        ' state-invalid bg-transparent focus-ring cursor-pointer h-control-md text-sm extra-class" min="0" max="10" step="1" value="4"' +
        ' data-note="R&amp;D&#39;s">',
    );
  });

  it("is a bare range input until something asks for more, carrying no wrapper and no readout", async () => {
    const html = await render(<Slider />);

    expect(readAttributes(html)).toEqual(BARE);
    expect(readoutOf(html)).toBe("");
  });

  it("spreads delegation attributes onto the input, which is the element the browser fires on", async () => {
    expect(readAttributes(await render(<Slider data-on-input='setOpacity' data-setting='opacity' data-ref='opacity-slider' />))).toEqual({
      ...BARE,
      "data-on-input": "setOpacity",
      "data-setting": "opacity",
      "data-ref": "opacity-slider",
    });
  });

  it("passes disabled through as the boolean attribute, so the browser refuses the drag itself", async () => {
    expect(readAttributes(await render(<Slider disabled />))).toEqual({ ...BARE, disabled: "" });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Slider class='extra-class' />)).at(-1)).toBe("extra-class");
  });

  it("wires the field's id and name onto the control, so a label and a form post both find it", async () => {
    expect(readAttributes(await render(<Slider field={{ name: "opacity" }} />))).toEqual({ ...BARE, id: "field-opacity", name: "opacity" });
  });

  it("points an invalid field's control at the error that explains it", async () => {
    expect(readAttributes(await render(<Slider field={{ name: "opacity", error: "Required" }} />))).toEqual({
      ...BARE,
      id: "field-opacity",
      name: "opacity",
      "aria-describedby": "field-opacity-error",
      "aria-invalid": "true",
    });
  });

  it("turns the track on its side rather than layering a second orientation over it", async () => {
    expect(diffClasses(await render(<Slider orientation='vertical' />), await render(<Slider />))).toEqual({
      added: ["h-22", "w-8", "[direction:rtl]", "[writing-mode:vertical-lr]"],
      dropped: ["w-full", "h-control-md"],
    });
  });

  it("announces the vertical axis beside the class that turns it, and says nothing on a horizontal one", async () => {
    const vertical = readAttributes(await render(<Slider orientation='vertical' />));
    const horizontal = readAttributes(await render(<Slider />));

    expect({ aria: vertical["aria-orientation"], data: vertical["data-orientation"] }).toEqual({ aria: "vertical", data: "vertical" });
    expect(horizontal).not.toHaveProperty("aria-orientation");
    expect(horizontal).not.toHaveProperty("data-orientation");
  });

  it("carries the axis on the control itself when a readout wraps it, not on the wrapper", async () => {
    const html = await render(<Slider orientation='vertical' output />);

    expect(readAttribute(html, "aria-orientation", 'data-slot="slider"')).toBe("vertical");
  });

  it("pairs the control with a scoped wrapper and a readout seeded to the value the browser settles on", async () => {
    const html = await render(<Slider min={0} max={10} value={4} output />);

    expect(readAttributes(html)).toEqual({ "data-slot": "slider-wrapper", "data-scope": "slider" });
    expect(readAttribute(html, "data-on-input", INPUT)).toBe("sync");
    expect(readoutOf(html)).toBe("4");
  });

  it("keeps a caller's own input action over the readout's when both are set", async () => {
    expect(readAttribute(await render(<Slider min={0} max={10} value={4} output data-on-input='mine' />), "data-on-input", INPUT)).toBe("mine");
  });

  it("stacks the readout under a vertical track instead of beside it", async () => {
    expect(diffClasses(await render(<Slider orientation='vertical' output />), await render(<Slider output />))).toEqual({
      added: ["flex-col"],
      dropped: [],
    });
  });

  it("clamps the readout to max while leaving the value attribute the caller wrote intact", async () => {
    const html = await render(<Slider min={0} max={100} value={150} output />);

    expect(readoutOf(html)).toBe("100");
    expect(readAttribute(html, "value", INPUT)).toBe("150");
  });

  it("reads out the range default for a value the browser cannot parse, rather than echoing it", async () => {
    const html = await render(<Slider value={["a", "b"]} output />);

    expect(readoutOf(html)).toBe("50");
    expect(readAttribute(html, "value", INPUT)).toBe("a,b");
  });

  it("leaves an out-of-range value untouched when no readout is asked for", async () => {
    expect(readAttributes(await render(<Slider min={0} max={100} value={150} />))).toEqual({ ...BARE, min: "0", max: "100", value: "150" });
  });

  it("composes field wiring with a sanitized readout, neither displacing the other", async () => {
    const html = await render(<Slider field={{ name: "opacity" }} min={0} max={100} value={150} output />);

    expect(readAttributes(html, INPUT)).toEqual({
      ...BARE,
      "data-on-input": "sync",
      min: "0",
      max: "100",
      value: "150",
      id: "field-opacity",
      name: "opacity",
    });
    expect(readoutOf(html)).toBe("100");
  });

  it("names the bound field on the readout as well as the control, so a signal write repaints both", async () => {
    expect(await render(<Slider output min={1} max={120} value={60} {...createFieldAttr("fov")} />)).toBe(
      '<div data-slot="slider-wrapper" class="flex gap-2 items-center"><input data-slot="slider" type="range" data-size="md"' +
        ' class="state-busy state-disabled w-full appearance-none rounded-full state-invalid bg-transparent focus-ring cursor-pointer h-control-md text-sm"' +
        ' min="1" max="120" value="60" data-field="fov"><output data-slot="slider-output" aria-live="off" data-field="fov"' +
        ' class="text-sm text-muted-foreground tabular-nums">60</output></div>',
    );
  });

  it("a bound readout stamps no data-on-input and no scope, leaving the readout to bindControls", async () => {
    const html = await render(<Slider output {...createFieldAttr("fov")} />);

    expect([readAttributes(html), readAttributes(html, INPUT)]).toEqual([{ "data-slot": "slider-wrapper" }, { ...BARE, "data-field": "fov" }]);
  });

  it("the readout is not a live region, so the range input alone carries the value", async () => {
    expect(readAttribute(await render(<Slider output />), "aria-live", 'data-slot="slider-output"')).toBe("off");
  });

  it("a page with a readout Slider and the Announcer holds only the Announcer's live region", async () => {
    const html = await render(
      <>
        <Announcer />
        <Slider output field={{ name: "opacity" }} />
      </>,
    );

    expect(liveRegionSlotsOf(html)).toEqual([ANNOUNCER_REGION_SLOTS.polite, ANNOUNCER_REGION_SLOTS.assertive]);
  });

  it("leaves an unbound readout unnamed", async () => {
    expect(readAttributes(await render(<Slider output />), 'data-slot="slider-output"')).toEqual({
      "data-slot": "slider-output",
      "aria-live": "off",
    });
  });
});

type RangeAttrs = Parameters<typeof sanitizeRangeValue>[0];
type OracleRow = { input: RangeAttrs; expected: string; why: string };

function label(input: RangeAttrs): string {
  const parts = (["min", "max", "step", "value"] as const)
    .filter((key) => input[key] !== undefined)
    .map((key) => `${key}=${JSON.stringify(input[key])}`);
  return parts.length > 0 ? parts.join(" ") : "no attributes";
}

function runOracle(cases: OracleRow[]): void {
  for (const { input, expected, why } of cases) {
    it(`${label(input)} → "${expected}" — ${why}`, () => {
      expect(sanitizeRangeValue(input)).toBe(expected);
    });
  }
}

// Every expectation below was probed from a real Chromium: these are oracle values, not guesses.
describe("sanitizeRangeValue", () => {
  describe("clamps to the declared range", () => {
    runOracle([
      { input: { min: 0, max: 100, value: 150 }, expected: "100", why: "above max clamps down to max" },
      { input: { min: 0, max: 100, value: -10 }, expected: "0", why: "below min clamps up to min" },
    ]);
  });

  describe("falls back to the range midpoint for a value the browser rejects", () => {
    runOracle([
      { input: { min: 0, max: 100, value: "abc" }, expected: "50", why: "non-numeric text is not a valid floating-point number" },
      { input: { min: 0, max: 100, value: "" }, expected: "50", why: "the empty string parses as nothing, not as zero" },
      { input: { min: 0, max: 100, value: "Infinity" }, expected: "50", why: "Infinity is not a valid floating-point number" },
      { input: { min: 0, max: 100, value: "1e999" }, expected: "50", why: "an overflowing exponent yields a non-finite number" },
      { input: { min: 0, max: 100, value: "0x10" }, expected: "50", why: "hexadecimal notation is not accepted" },
      { input: { min: 0, max: 100, value: "10." }, expected: "50", why: "a bare trailing dot is invalid" },
      { input: { min: 0, max: 100, value: "+70" }, expected: "50", why: "a leading plus sign is invalid" },
      { input: { min: 0, max: 100, value: "  70  " }, expected: "50", why: "surrounding whitespace is not stripped" },
      { input: { min: 0, max: 100, value: "70 " }, expected: "50", why: "one trailing space is enough to invalidate" },
      { input: { min: 10, max: 20 }, expected: "15", why: "an absent value takes the midpoint of the declared range" },
      { input: { min: -10, max: -5 }, expected: "-7", why: "a negative midpoint of -7.5 snaps to -7, ties toward +Infinity" },
      { input: {}, expected: "50", why: "with no attributes at all the range is 0–100 and the value its midpoint" },
    ]);
  });

  describe("accepts valid but unusual value spellings", () => {
    runOracle([
      { input: { min: 0, max: 100, value: ".5" }, expected: "1", why: "a leading dot is valid where a trailing dot is not" },
      { input: { min: 0, max: 100, value: "1e2" }, expected: "100", why: "exponent notation parses to 100" },
      { input: { min: 0, max: 100, value: "50.5" }, expected: "51", why: "a fractional value snaps to the default step of 1" },
    ]);
  });

  describe("snaps to the nearest step, breaking ties toward +Infinity", () => {
    runOracle([
      { input: { min: 0, max: 10, step: 10, value: 4 }, expected: "0", why: "below the halfway point rounds down" },
      { input: { min: 0, max: 10, step: 10, value: 5 }, expected: "10", why: "an exact tie rounds up, not to even" },
      { input: { min: 0, max: 100, step: 10, value: 35 }, expected: "40", why: "a tie at 3.5 steps rounds up" },
    ]);
  });

  describe("takes the next lower step when snapping would overflow max", () => {
    runOracle([
      { input: { min: 0, max: 10, step: 4, value: 10 }, expected: "8", why: "12 exceeds max, so the largest in-range step wins" },
      { input: { min: 0, max: 10, step: 3, value: 9.5 }, expected: "9", why: "12 exceeds max, so 9 is the highest reachable step" },
    ]);
  });

  describe("anchors the step base at min", () => {
    runOracle([
      { input: { min: -50, max: 50, step: 7, value: 0 }, expected: "-1", why: "steps are counted from -50, not from zero" },
      { input: { min: 0.05, max: 1, step: 0.1, value: 0.5 }, expected: "0.55", why: "a fractional base offsets every reachable step" },
      { input: { min: 0.1, max: 1, step: 0.2, value: 0.55 }, expected: "0.5", why: "2.25 steps from the base rounds down to 2" },
    ]);
  });

  describe("falls back to the value attribute as the step base when min is absent", () => {
    runOracle([
      { input: { max: 100, step: 10, value: 35 }, expected: "35", why: "with no min the value is aligned to itself" },
      { input: { min: 0, max: 100, step: 10, value: 35 }, expected: "40", why: "an explicit min of 0 moves the base and snaps the tie up" },
      { input: { max: 100, step: 10, value: 36 }, expected: "36", why: "the same holds for a value that is not a tie" },
      { input: { min: 0, max: 100, step: 10, value: 36 }, expected: "40", why: "an explicit min of 0 snaps 36 to the nearest step" },
    ]);
  });

  describe("disables snapping for step=any, matched case-insensitively", () => {
    runOracle([
      { input: { min: 0, max: 1, step: "any", value: 0.37 }, expected: "0.37", why: "any leaves the value exactly where it was" },
      { input: { min: 0, max: 100, step: "ANY", value: 37.5 }, expected: "37.5", why: "the keyword match is ASCII case-insensitive" },
    ]);
  });

  describe("falls back to a step of 1 for an invalid step, rather than disabling snapping", () => {
    runOracle([
      { input: { min: 0, max: 100, step: "0", value: "37.5" }, expected: "38", why: "a zero step is non-positive and becomes 1" },
      { input: { min: 0, max: 100, step: "-5", value: "37.5" }, expected: "38", why: "a negative step is non-positive and becomes 1" },
      { input: { min: 0, max: 100, step: "abc", value: "37.5" }, expected: "38", why: "an unparseable step becomes 1" },
      { input: { min: 0, max: 100, step: "0", value: "37" }, expected: "37", why: "an already-aligned value survives the fallback step" },
      { input: { min: 0, max: 100, step: "-5", value: "37" }, expected: "37", why: "an already-aligned value survives the fallback step" },
      { input: { min: 0, max: 100, step: "abc", value: "37" }, expected: "37", why: "an already-aligned value survives the fallback step" },
    ]);
  });

  describe("falls back to the default 0–100 range for an invalid min or max", () => {
    runOracle([{ input: { min: "abc", max: "xyz", value: 37 }, expected: "37", why: "both bounds default and the value stays in range" }]);
  });

  describe("collapses the range to min when max is below it", () => {
    runOracle([
      { input: { min: 100, max: 0, value: 50 }, expected: "100", why: "the range is the single point 100" },
      { input: { min: 5, max: 1, step: 2, value: 9 }, expected: "5", why: "the collapsed point wins over the step grid" },
    ]);
  });

  describe("emits fractional results without binary-float noise", () => {
    runOracle([
      {
        input: { min: 0, max: 1, step: 0.1, value: 0.35 },
        expected: "0.4",
        why: "0.35/0.1 is 3.4999999999999996 in binary, but the tie rounds up",
      },
      { input: { min: 0, max: 1, step: 0.1, value: 0.3 }, expected: "0.3", why: "an aligned fractional value round-trips unchanged" },
      { input: { min: 0, max: 1, step: 0.1, value: 0.7000001 }, expected: "0.7", why: "a near-aligned value snaps back onto the grid" },
      { input: { min: 0, max: 10, step: 0.3, value: 5 }, expected: "5.1", why: "17*0.3 is 5.1000000000000005 and must read 5.1" },
      { input: { min: 0, max: 10, step: 0.7, value: 3.33 }, expected: "3.5", why: "5*0.7 is 3.4999999999999996 and must read 3.5" },
      {
        input: { min: 0, max: 5, step: "1e-1", value: 1.25 },
        expected: "1.3",
        why: "an exponent-spelled step parses to 0.1 and the tie rounds up",
      },
    ]);
  });
});

describe("Slider — size, invalid and busy", () => {
  it("names the size it was given on the attribute a stylesheet and a reader both key on", async () => {
    expect([readAttributes(await render(<Slider size='sm' />)), readAttributes(await render(<Slider size='lg' />))]).toEqual([
      { ...BARE, "data-size": "sm" },
      { ...BARE, "data-size": "lg" },
    ]);
  });

  it("swaps the control height for the size rather than painting two of them", async () => {
    expect([
      diffClasses(await render(<Slider size='sm' />), await render(<Slider />)),
      diffClasses(await render(<Slider size='lg' />), await render(<Slider />)),
    ]).toEqual([
      { added: ["h-control-sm"], dropped: ["h-control-md"] },
      { added: ["h-control-lg", "text-base"], dropped: ["h-control-md", "text-sm"] },
    ]);
  });

  it("stamps invalidity for a stylesheet and announces it for a screen reader, in that one pass", async () => {
    expect(readAttributes(await render(<Slider invalid />))).toEqual({ ...BARE, "data-invalid": "", "aria-invalid": "true" });
  });

  it("stamps busyness for a stylesheet and announces it for a screen reader, in that one pass", async () => {
    expect(readAttributes(await render(<Slider busy />))).toEqual({ ...BARE, "data-busy": "", "aria-busy": "true" });
  });
});
