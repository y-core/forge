/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttributes } from "../../testing/markup";
import { render } from "../../testing/render";
import { CheckboxGroup } from "./checkbox-group";

const ROOT = { "data-slot": "checkbox-group", "data-size": "md", "data-orientation": "vertical" };

describe("CheckboxGroup", () => {
  it("renders the whole item exactly, its label text and a forwarded value escaped", async () => {
    expect(
      await render(
        <CheckboxGroup.Item name='toppings' value='cheese' data-note="R&D's">
          {`Cheese & "extra" <x>`}
        </CheckboxGroup.Item>,
      ),
    ).toBe(
      '<label data-slot="checkbox-group-item" class="inline-flex min-h-control-sm items-center gap-2 text-sm text-foreground"><input type="checkbox"' +
        ' data-slot="checkbox-group-input" id="field-toppings-cheese" name="toppings" value="cheese" class="state-busy state-disabled' +
        ' shrink-0 appearance-none rounded-sm border-field state-invalid border-input bg-background focus-ring-outset checked:bg-primary size-4"' +
        ' data-note="R&amp;D&#39;s">Cheese &amp; &quot;extra&quot; &lt;x&gt;</label>',
    );
  });

  it("stamps invalidity for a stylesheet but keeps aria-invalid off, which ARIA 1.2 deprecates on the group role", async () => {
    expect(readAttributes(await render(<CheckboxGroup name='c' error='Required' />))).toEqual({
      ...ROOT,
      "aria-describedby": "field-c-error",
      "data-invalid": "",
    });
  });
});
