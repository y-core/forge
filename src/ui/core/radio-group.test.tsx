/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes } from "../../testing/markup";
import { render } from "../../testing/render";
import { RadioGroup } from "./radio-group";

const ERROR = 'data-slot="field-error"';

const ROOT = { "data-slot": "radio-group", role: "radiogroup", "data-size": "md", "data-orientation": "vertical" };
const ITEM = { type: "radio", "data-slot": "radio-group-input" };

describe("RadioGroup", () => {
  it("renders the whole item exactly, its label text and a forwarded value escaped", async () => {
    expect(
      await render(
        <RadioGroup.Item name='plan' value='free' data-note="R&D's">
          {`Free & "easy" <x>`}
        </RadioGroup.Item>,
      ),
    ).toBe(
      '<label data-slot="radio-group-item" class="inline-flex min-h-control-sm items-center gap-2 text-sm text-foreground"><input type="radio"' +
        ' data-slot="radio-group-input" id="field-plan-free" name="plan" value="free" class="state-busy state-disabled shrink-0' +
        ' appearance-none rounded-full border-field state-invalid border-input bg-background focus-ring-outset checked:bg-primary size-4"' +
        ' data-note="R&amp;D&#39;s">Free &amp; &quot;easy&quot; &lt;x&gt;</label>',
    );
  });

  it("marks invalidity for a stylesheet and for assistive technology, since the radiogroup role supports aria-invalid", async () => {
    expect(readAttributes(await render(<RadioGroup name='r' error='Required' />))).toEqual({
      ...ROOT,
      "aria-describedby": "field-r-error",
      "data-invalid": "",
      "aria-invalid": "true",
    });
  });
});

describe("RadioGroup — an item value never takes a group message's id", () => {
  const levels = () =>
    render(
      <RadioGroup name='level' description error='Choose a level.'>
        <RadioGroup.Item name='level' value='error'>
          Error
        </RadioGroup.Item>
        <RadioGroup.Item name='level' value='description'>
          Description
        </RadioGroup.Item>
        <RadioGroup.Item name='level' value='warn'>
          Warn
        </RadioGroup.Item>
        <RadioGroup.Description name='level'>Which entries to keep.</RadioGroup.Description>
        <RadioGroup.Error name='level'>Choose a level.</RadioGroup.Error>
      </RadioGroup>,
    );

  it("declares every id on the page once", async () => {
    const declared = [...(await levels()).matchAll(/\sid="([^"]*)"/g)].map((match) => match[1]);

    expect(declared).toEqual([...new Set(declared)]);
  });

  it("gives the items valued 'error' and 'description' no id, and the other item its derived one", async () => {
    const items = [...(await levels()).matchAll(/<input[^>]*>/g)].map((match) => readAttributes(match[0]));

    expect(items).toEqual([
      { ...ITEM, name: "level", value: "error" },
      { ...ITEM, name: "level", value: "description" },
      { ...ITEM, id: "field-level-warn", name: "level", value: "warn" },
    ]);
  });

  it("points the group's error reference at the error message and nothing else", async () => {
    const html = await levels();
    const holders = [...html.matchAll(/<(\w+)[^>]*\sid="field-level-error"/g)].map((match) => match[1]);

    expect([holders, readAttribute(html, "id", ERROR)]).toEqual([["p"], "field-level-error"]);
  });
});
