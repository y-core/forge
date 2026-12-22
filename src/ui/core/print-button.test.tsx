import { describe, expect, it } from "bun:test";

import { readAttributes, readClasses, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { PrintButton } from "./print-button";

describe("PrintButton", () => {
  it("renders a neutral outline button that carries the print action and is hidden in print", async () => {
    expect(await render(<PrintButton />)).toBe(
      '<button type="button" data-slot="print-button" class="state-busy state-disabled inline-flex items-center justify-center gap-2' +
        " rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-md px-4 text-sm" +
        " [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)] [--tone-soft:var(--color-muted)]" +
        " [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)] bg-transparent [--focus-ring:var(--color-ring)]" +
        ' border-input text-foreground hover:bg-accent hover:text-accent-foreground print:hidden" data-scope="print-button"' +
        ' data-on-click="print">Print</button>',
    );
  });

  it("shows the caller's label, keeps the print class beside the caller's, and appends the caller's slot", async () => {
    const html = await render(
      <PrintButton class='w-full' data-slot='codes-print'>
        Print codes
      </PrintButton>,
    );

    expect({ slot: readAttributes(html)["data-slot"], classes: readClasses(html).slice(-2), label: readInnerMarkup(html) }).toEqual({
      slot: "print-button codes-print",
      classes: ["print:hidden", "w-full"],
      label: "Print codes",
    });
  });
});
