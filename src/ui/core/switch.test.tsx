import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { readAttributes, readClasses, findElement, diffClasses, findTag, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { Switch } from "./switch";

const INPUT = 'data-slot="switch-input"';
const TRACK = 'data-slot="switch-track"';
const THUMB = 'data-slot="switch-thumb"';

const CHECKED_TRACK = "group-has-checked/switch:";

describe("Switch", () => {
  it("renders the whole control exactly, the label text escaped", async () => {
    expect(await render(<Switch>{`R&D's "grid" <x>`}</Switch>)).toBe(
      '<label data-slot="switch" data-label-placement="after" data-size="md"' +
        ' class="group/switch state-busy state-disabled inline-flex min-h-control-sm w-fit items-center gap-2 state-invalid">' +
        '<input data-slot="switch-input" type="checkbox" role="switch" class="peer sr-only">' +
        '<span data-slot="switch-track" aria-hidden="true" class="relative shrink-0 rounded-selector bg-track peer-checked:bg-primary' +
        ' peer-focus-visible:ring-2 peer-focus-visible:ring-ring motion-safe:transition-colors h-5 w-9">' +
        '<span data-slot="switch-thumb" class="absolute start-0.5 top-0.5 rounded-selector bg-background motion-safe:transition-transform' +
        ` size-4 ${CHECKED_TRACK}translate-x-4 ${CHECKED_TRACK}rtl:-translate-x-4"></span></span>` +
        "R&amp;D&#39;s &quot;grid&quot; &lt;x&gt;</label>",
    );
  });

  it("is a label wrapping a native checkbox in the switch role, so the whole control is the hit target", async () => {
    const html = await render(<Switch />);

    expect(findElement(html, "label")).toBe(html);
    expect(readAttributes(html)).toEqual({ "data-slot": "switch", "data-label-placement": "after", "data-size": "md" });
    expect(readAttributes(html, INPUT)).toEqual({ "data-slot": "switch-input", type: "checkbox", role: "switch" });
  });

  it("hides the track and the thumb from a reader, since the input carries the whole state", async () => {
    const html = await render(<Switch />);

    expect(readAttributes(html, TRACK)).toEqual({ "data-slot": "switch-track", "aria-hidden": "true" });
    expect(readAttributes(html, THUMB)).toEqual({ "data-slot": "switch-thumb" });
  });

  it("reflects checked on the input when set, and emits nothing at all when it is not", async () => {
    expect(readAttributes(await render(<Switch checked />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      checked: "",
    });
    expect(readAttributes(await render(<Switch />), INPUT)).not.toHaveProperty("checked");
  });

  it("spreads delegation attributes onto the input, which is the element a controller listens to", async () => {
    expect(readAttributes(await render(<Switch data-on-change='toggle' data-setting='grid' data-ref='grid-switch' />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      "data-on-change": "toggle",
      "data-setting": "grid",
      "data-ref": "grid-switch",
    });
  });

  it("passes disabled through to the input, and emits nothing at all when it is not set", async () => {
    expect(readAttributes(await render(<Switch disabled />), INPUT)).toHaveProperty("disabled", "");
    expect(readAttributes(await render(<Switch />), INPUT)).not.toHaveProperty("disabled");
  });

  it("appends a caller class after its own on the wrapper, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Switch class='extra-class' />)).at(-1)).toBe("extra-class");
  });

  it("wires the input's id and name from the field descriptor, so a label and a form post both resolve", async () => {
    expect(readAttributes(await render(<Switch field={{ name: "grid" }} />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      id: "field-grid",
      name: "grid",
    });
  });

  it("points the input at its own error message when the field is invalid", async () => {
    expect(readAttributes(await render(<Switch field={{ name: "grid", error: "Required" }} />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      id: "field-grid",
      name: "grid",
      "aria-describedby": "field-grid-error",
      "aria-invalid": "true",
    });
  });

  it("puts the label text after the track by default, with no reversal on the wrapper", async () => {
    const html = await render(<Switch>Snap to grid</Switch>);

    expect(readInnerMarkup(html)).toBe(
      `${findTag(html, 'data-slot="switch-input"')}${findElement(html, "span", 'data-slot="switch-track"')}Snap to grid`,
    );
    expect(readClasses(html)).not.toContain("flex-row-reverse");
  });

  it("a Switch with no label text grows its label to the sm control on both axes and centers the track", async () => {
    const { added, dropped } = diffClasses(await render(<Switch aria-label='Bluetooth' />), await render(<Switch>Wi-Fi</Switch>));

    expect({ added: added.toSorted(), dropped }).toEqual({ added: ["justify-center", "min-w-control-sm"], dropped: [] });
  });

  it("a labeled Switch keeps its content at the start", async () => {
    expect(readClasses(await render(<Switch>Wi-Fi</Switch>))).not.toContain("justify-center");
  });

  it("emits no value attribute by default, and the caller's when one is given", async () => {
    expect(readAttributes(await render(<Switch />), INPUT)).not.toHaveProperty("value");
    expect(readAttributes(await render(<Switch value='on' />), INPUT)).toHaveProperty("value", "on");
  });

  it("reverses the wrapper when the label sits before the track, and says so on the attribute", async () => {
    const html = await render(<Switch labelPlacement='before' />);

    expect(readAttributes(html)["data-label-placement"]).toBe("before");
    expect(diffClasses(html, await render(<Switch />))).toEqual({ added: ["flex-row-reverse"], dropped: [] });
  });
});

describe("Switch — size, invalid and busy", () => {
  it("shrinks the track, the thumb and the thumb's travel together at the sm size", async () => {
    const html = await render(<Switch size='sm' />);

    expect(readAttributes(html)["data-size"]).toBe("sm");
    expect(diffClasses(html, await render(<Switch />), TRACK)).toEqual({ added: ["h-4", "w-7"], dropped: ["h-5", "w-9"] });
    expect(diffClasses(html, await render(<Switch />), THUMB)).toEqual({
      added: ["size-3", `${CHECKED_TRACK}translate-x-3`, `${CHECKED_TRACK}rtl:-translate-x-3`],
      dropped: ["size-4", `${CHECKED_TRACK}translate-x-4`, `${CHECKED_TRACK}rtl:-translate-x-4`],
    });
  });

  it("grows the track, the thumb and the thumb's travel together at the lg size", async () => {
    const html = await render(<Switch size='lg' />);

    expect(readAttributes(html)["data-size"]).toBe("lg");
    expect(diffClasses(html, await render(<Switch />), TRACK)).toEqual({ added: ["h-6", "w-11"], dropped: ["h-5", "w-9"] });
    expect(diffClasses(html, await render(<Switch />), THUMB)).toEqual({
      added: ["size-5", `${CHECKED_TRACK}translate-x-5`, `${CHECKED_TRACK}rtl:-translate-x-5`],
      dropped: ["size-4", `${CHECKED_TRACK}translate-x-4`, `${CHECKED_TRACK}rtl:-translate-x-4`],
    });
  });

  it("writes every thumb class verbatim in its source, so Tailwind's scanner emits a rule for each", async () => {
    const source = readFileSync(new URL("./switch.tsx", import.meta.url).pathname, "utf-8");

    const emitted = await Promise.all((["sm", "md", "lg"] as const).map(async (size) => readClasses(await render(<Switch size={size} />), THUMB)));

    expect(
      emitted
        .flat()
        .map((token) => token.replaceAll("&amp;", "&"))
        .filter((token) => !source.includes(token)),
    ).toEqual([]);
  });

  it("stamps data-invalid beside aria-invalid on the input, so CSS and a reader agree", async () => {
    expect(readAttributes(await render(<Switch invalid />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      "data-invalid": "",
      "aria-invalid": "true",
    });
  });

  it("stamps data-busy beside aria-busy on the input, so CSS and a reader agree", async () => {
    expect(readAttributes(await render(<Switch busy />), INPUT)).toEqual({
      "data-slot": "switch-input",
      type: "checkbox",
      role: "switch",
      "data-busy": "",
      "aria-busy": "true",
    });
  });
});
