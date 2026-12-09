import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses, findElement } from "../../testing/markup";
import { render } from "../../testing/render";
import { Progress } from "./progress";

describe("Progress", () => {
  it("renders the whole bar exactly, the label and forwarded attributes escaped", async () => {
    expect(await render(<Progress value={50} max={100} label={`R&D's`} id='p1' data-note='a&b' />)).toBe(
      '<progress data-slot="progress" aria-label="R&amp;D&#39;s"' +
        ' class="h-2 w-full appearance-none rounded-selector bg-border" value="50" max="100" id="p1" data-note="a&amp;b"></progress>',
    );
  });

  it("is a native progress element, named by aria-labelledby", async () => {
    const bar = await render(<Progress aria-labelledby='upload' />);
    expect(findElement(bar, "progress")).toBe(bar);
    expect(readAttributes(bar)).toEqual({ "data-slot": "progress", "aria-labelledby": "upload" });
  });

  it("cannot be rendered nameless, since a progressbar takes no name from its contents", () => {
    // @ts-expect-error — one of `label`, `aria-label` or `aria-labelledby` is required.
    const nameless = <Progress value={1} />;
    void nameless;
  });

  it("names the bar from the label convenience prop, so a caller need not know the ARIA attribute", async () => {
    expect(readAttribute(await render(<Progress label='Upload progress' />), "aria-label")).toBe("Upload progress");
  });

  it("lets an explicit aria-label win over the convenience prop, which is the more specific instruction", async () => {
    expect(readAttribute(await render(<Progress aria-label='Explicit' label='Ignored' />), "aria-label")).toBe("Explicit");
  });

  it("stamps no orientation hook on a vertical bar, leaving the axis to its classes", async () => {
    expect(readAttributes(await render(<Progress orientation='vertical' label='Upload' />))).toEqual({
      "data-slot": "progress",
      "aria-label": "Upload",
    });
  });

  it("turns the bar on its side and fills it from the bottom, which nothing but the classes says", async () => {
    expect(diffClasses(await render(<Progress orientation='vertical' label='Upload' />), await render(<Progress label='Upload' />))).toEqual({
      added: ["h-full", "w-2", "[direction:rtl]", "[writing-mode:vertical-lr]"],
      dropped: ["h-2", "w-full"],
    });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Progress class='my-progress' label='Upload' />)).at(-1)).toBe("my-progress");
  });
});
