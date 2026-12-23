import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { FormField } from "./field-layout";
import { createIcon } from "./icon";
import { Select } from "./select";

const icon = createIcon("/sprite.svg", { "icon-chevron-down": "0 0 16 16" });
const optionsOf = (html: string) => [...html.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((match) => match[1]);

describe("Select", () => {
  it("renders the whole control exactly — wrapper, select, and a chevron drawn from the sprite", async () => {
    expect(
      await render(
        <Select icon={icon}>
          <Select.Option value='a'>Option A</Select.Option>
        </Select>,
      ),
    ).toBe(
      '<div data-slot="select-wrapper" class="group/select state-disabled relative w-full">' +
        '<select data-slot="select" data-size="md" class="state-busy field-chrome appearance-none state-invalid pe-10 focus-ring' +
        ' h-control-md text-sm"><option data-slot="select-option" value="a">Option A</option></select>' +
        '<span aria-hidden="true" data-slot="select-icon" class="pointer-events-none absolute inset-y-0 end-3 flex items-center' +
        ' text-muted-foreground"><svg data-slot="icon" width="16" height="16" viewBox="0 0 16 16" class="" aria-hidden="true"' +
        ' stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
        '<use href="/sprite.svg#icon-chevron-down"></use></svg></span></div>',
    );
  });

  it("renders every child option in the order it was given", async () => {
    expect(
      optionsOf(
        await render(
          <Select icon={icon}>
            <Select.Option value='a'>Option A</Select.Option>
            <Select.Option value='b'>Option B</Select.Option>
          </Select>,
        ),
      ),
    ).toEqual(["Option A", "Option B"]);
  });

  it("passes native attributes through to the select and the selected option, not to the wrapper", async () => {
    const html = await render(
      <Select icon={icon} id='my-select' name='choice' required value='b'>
        <Select.Option value='a'>A</Select.Option>
        <Select.Option value='b' selected>
          B
        </Select.Option>
      </Select>,
    );

    expect(readAttributes(html, 'data-slot="select"')).toEqual({
      "data-slot": "select",
      "data-size": "md",
      id: "my-select",
      name: "choice",
      required: "",
      value: "b",
    });
    expect(readAttributes(html.slice(html.lastIndexOf("<option")))).toEqual({ "data-slot": "select-option", value: "b", selected: "" });
    expect(readAttributes(html, 'data-slot="select-wrapper"')).toEqual({ "data-slot": "select-wrapper" });
  });

  it("wires the label's for to the id the field descriptor derived, so clicking the label focuses this select", async () => {
    const html = await render(
      <FormField>
        <FormField.Label name='choice'>Choice</FormField.Label>
        <FormField.Content>
          <Select icon={icon} field={{ name: "choice" }}>
            <Select.Option value='a'>A</Select.Option>
          </Select>
        </FormField.Content>
      </FormField>,
    );

    expect(readAttribute(html, "for", 'data-slot="field-label"')).toBe("field-choice");
    expect(readAttribute(html, "id", 'data-slot="select"')).toBe("field-choice");
    expect(readAttribute(html, "name", 'data-slot="select"')).toBe("choice");
  });

  it("dresses the wrapper with the caller's class, so a ring of theirs can never evict state-invalid", async () => {
    const withRing = await render(<Select icon={icon} class='ring-primary' />);

    expect(readClasses(withRing, 'data-slot="select-wrapper"').at(-1)).toBe("ring-primary");
    expect(diffClasses(withRing, await render(<Select icon={icon} />), 'data-slot="select"')).toEqual({ added: [], dropped: [] });
  });

  it("names an optgroup with its own slot and keeps its options inside it", async () => {
    const html = await render(
      <Select icon={icon}>
        <Select.OptGroup label='Group A'>
          <Select.Option value='a'>A</Select.Option>
        </Select.OptGroup>
      </Select>,
    );

    expect(readAttributes(html, 'data-slot="select-optgroup"')).toEqual({ "data-slot": "select-optgroup", label: "Group A" });
    expect([...html.matchAll(/data-slot="([^"]+)"/g)].map((match) => match[1])).toEqual([
      "select-wrapper",
      "select",
      "select-optgroup",
      "select-option",
      "select-icon",
      "icon",
    ]);
  });
});

describe("Select — rows", () => {
  it("renders the rows it was given as the control's own size, so the browser draws a listbox", async () => {
    expect(readAttributes(await render(<Select icon={icon} rows={5} />), 'data-slot="select"')).toEqual({
      "data-slot": "select",
      "data-size": "md",
      size: "5",
    });
  });

  it("draws no chevron, because a listbox has no popup to point at", async () => {
    const html = await render(
      <Select icon={icon} rows={5}>
        <Select.Option value='a'>A</Select.Option>
      </Select>,
    );

    expect([...html.matchAll(/data-slot="([^"]+)"/g)].map((match) => match[1])).toEqual(["select-wrapper", "select", "select-option"]);
  });

  it("fills the wrapper instead of the single-row height, dropping the padding that cleared the chevron", async () => {
    const md = await render(<Select icon={icon} />);

    expect(diffClasses(await render(<Select icon={icon} rows={5} />), md, 'data-slot="select"')).toEqual({
      added: ["h-full"],
      dropped: ["pe-10", "h-control-md"],
    });
    expect(readClasses(await render(<Select icon={icon} rows={5} size='lg' />), 'data-slot="select"')).toContain("text-base");
  });

  it("renders multiple as a four-row listbox with no chevron and no fixed height when rows is unset", async () => {
    const html = await render(<Select icon={icon} multiple />);

    expect(readAttributes(html, 'data-slot="select"')).toEqual({ "data-slot": "select", "data-size": "md", size: "4", multiple: "" });
    expect(html).not.toContain("select-icon");
    expect(readClasses(html, 'data-slot="select"')).not.toContain("h-control-md");
  });

  it("keeps the rows a multiple select was given, and stays a popup for multiple={false}", async () => {
    const sizes = [await render(<Select icon={icon} multiple rows={7} />), await render(<Select icon={icon} multiple={false} />)];

    expect(sizes.map((html) => readAttributes(html, 'data-slot="select"').size)).toEqual(["7", undefined]);
    expect(sizes.map((html) => html.includes("select-icon"))).toEqual([false, true]);
  });

  it("still dresses the wrapper with the caller's class, so a scroll bound reaches the control", async () => {
    const html = await render(<Select icon={icon} rows={5} class='max-h-48' />);

    expect(readClasses(html, 'data-slot="select-wrapper"').at(-1)).toBe("max-h-48");
  });

  it("stamps no size attribute at all when no rows are asked for", async () => {
    expect(readAttributes(await render(<Select icon={icon} />), 'data-slot="select"')).toEqual({ "data-slot": "select", "data-size": "md" });
  });
});

describe("Select — size, invalid and busy", () => {
  it("stamps the size it was given and swaps the control height it comes with", async () => {
    const sizes = ["sm", "lg"] as const;
    const md = await render(<Select icon={icon} />);
    const rendered = await Promise.all(sizes.map((size) => render(<Select icon={icon} size={size} />)));

    expect([
      readAttribute(md, "data-size", 'data-slot="select"'),
      ...rendered.map((html) => readAttribute(html, "data-size", 'data-slot="select"')),
    ]).toEqual(["md", ...sizes]);
    expect(rendered.map((html) => diffClasses(html, md, 'data-slot="select"'))).toEqual([
      { added: ["h-control-sm"], dropped: ["h-control-md"] },
      { added: ["h-control-lg", "text-base"], dropped: ["h-control-md", "text-sm"] },
    ]);
  });

  it("stamps data-invalid beside aria-invalid, so CSS and a screen reader read the same state", async () => {
    expect(readAttributes(await render(<Select icon={icon} invalid />), 'data-slot="select"')).toEqual({
      "data-slot": "select",
      "data-size": "md",
      "data-invalid": "",
      "aria-invalid": "true",
    });
  });

  it("stamps data-busy beside aria-busy, so CSS and a screen reader read the same state", async () => {
    expect(readAttributes(await render(<Select icon={icon} busy />), 'data-slot="select"')).toEqual({
      "data-slot": "select",
      "data-size": "md",
      "data-busy": "",
      "aria-busy": "true",
    });
  });

  it("keeps aria-disabled on the select alone in either spelling, leaving the generic wrapper without it", async () => {
    const rendered = await Promise.all([true, "true" as const].map((value) => render(<Select icon={icon} aria-disabled={value} />)));

    expect(rendered.map((html) => readAttributes(html, 'data-slot="select"')["aria-disabled"])).toEqual(["true", "true"]);
    expect(rendered.map((html) => readAttributes(html, 'data-slot="select-wrapper"'))).toEqual([
      { "data-slot": "select-wrapper" },
      { "data-slot": "select-wrapper" },
    ]);
  });
});
