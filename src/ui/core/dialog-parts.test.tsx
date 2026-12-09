/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import type { JSXNode } from "../../render/jsx/types";
import { readAttributes, readClasses, readInnerMarkup, findElement } from "../../testing/markup";
import { render } from "../../testing/render";
import { createDialogParts } from "./dialog-parts";
import { PANEL_FOOTER, PANEL_HEADER } from "./utils/recipes";

for (const prefix of ["dialog", "drawer"] as const) {
  describe(`createDialogParts("${prefix}")`, () => {
    const parts = createDialogParts(prefix, "px-6 overflow-y-auto");

    const slotted: { part: string; node: (slot?: string) => JSXNode }[] = [
      { part: "trigger", node: (slot) => <parts.Trigger for='x' data-slot={slot} /> },
      { part: "close", node: (slot) => <parts.Close for='x' data-slot={slot} /> },
      { part: "title", node: (slot) => <parts.Title for='x' data-slot={slot} /> },
      { part: "description", node: (slot) => <parts.Description for='x' data-slot={slot} /> },
      { part: "header", node: (slot) => <parts.Header data-slot={slot} /> },
      { part: "content", node: (slot) => <parts.Content data-slot={slot} /> },
      { part: "footer", node: (slot) => <parts.Footer data-slot={slot} /> },
    ];

    it("names each part under the prefix, and composes an inherited slot token after its own", async () => {
      for (const { part, node } of slotted) {
        expect(readAttributes(await render(node()))["data-slot"]).toBe(`${prefix}-${part}`);
        expect(readAttributes(await render(node("kept")))["data-slot"]).toBe(`${prefix}-${part} kept`);
      }
    });

    it("derives the Title's id from the root it names, as the root's aria-labelledby does", async () => {
      const html = await render(<parts.Title for='x'>t</parts.Title>);

      expect(findElement(html, "h2")).toBe(html);
      expect(readAttributes(html)).toEqual({ "data-slot": `${prefix}-title`, id: "x-title" });
    });

    it("derives the Description's id from the root it describes, as the root's aria-describedby does", async () => {
      const html = await render(<parts.Description for='x'>m</parts.Description>);

      expect(findElement(html, "p")).toBe(html);
      expect(readAttributes(html)).toEqual({ "data-slot": `${prefix}-description`, id: "x-description" });
    });

    it("opens the root as a modal from the Trigger through an invoker command, needing no script of its own", async () => {
      const html = await render(<parts.Trigger for='x'>Open</parts.Trigger>);

      expect(readAttributes(html)).toEqual({ type: "button", "data-slot": `${prefix}-trigger`, command: "show-modal", commandfor: "x" });
      expect(readInnerMarkup(html)).toBe("Open");
    });

    it("closes the root outright from the Close, and through the cancelable close request when asked", async () => {
      expect(readAttributes(await render(<parts.Close for='x'>Done</parts.Close>))).toEqual({
        type: "button",
        "data-slot": `${prefix}-close`,
        command: "close",
        commandfor: "x",
      });
      expect(
        readAttributes(
          await render(
            <parts.Close for='x' request>
              Done
            </parts.Close>,
          ),
        ).command,
      ).toBe("request-close");
    });

    it("renders the Title at each level as its own tag, leaving the slot token, the derived id and the class untouched", async () => {
      const base = await render(<parts.Title for='x'>t</parts.Title>);

      for (const level of [1, 2, 3, 4, 5, 6] as const) {
        const html = await render(
          <parts.Title for='x' level={level}>
            t
          </parts.Title>,
        );

        expect(findElement(html, `h${level}`)).toBe(html);
        expect(readAttributes(html)).toEqual({ "data-slot": `${prefix}-title`, id: "x-title" });
        expect(readClasses(html)).toEqual(readClasses(base));
        expect(readInnerMarkup(html)).toBe("t");
      }
    });

    it("dresses the Content in the class it was built with, and lets a caller's conflicting token evict one of it", async () => {
      expect(readClasses(await render(<parts.Content>c</parts.Content>))).toEqual(["px-6", "overflow-y-auto"]);
      expect(readClasses(await render(<parts.Content class='px-2'>c</parts.Content>))).toEqual(["overflow-y-auto", "px-2"]);
    });

    it("rules the Header and Footer off with the shared panel bands", async () => {
      expect(readClasses(await render(<parts.Header>h</parts.Header>))).toEqual(PANEL_HEADER.split(" "));
      expect(readClasses(await render(<parts.Footer>f</parts.Footer>))).toEqual(PANEL_FOOTER.split(" "));
    });
  });
}
