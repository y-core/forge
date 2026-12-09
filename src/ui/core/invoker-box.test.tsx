/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import type { JSXNode } from "../../render/jsx/types";
import { readAttributes, readClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { Dialog } from "./dialog";
import { Drawer } from "./drawer";
import { Menu } from "./menu";
import { Popover } from "./popover";
import { Tooltip } from "./tooltip";

interface InvokerProps {
  class?: string;
  shape?: "default" | "icon" | "circle";
  children?: JSXNode;
}

const INVOKERS: { name: string; node: (props: InvokerProps) => JSXNode; cursor: string | undefined }[] = [
  { name: "Dialog.Trigger", node: (props) => <Dialog.Trigger for='x' {...props} />, cursor: undefined },
  { name: "Dialog.Close", node: (props) => <Dialog.Close for='x' {...props} />, cursor: undefined },
  { name: "Drawer.Trigger", node: (props) => <Drawer.Trigger for='x' {...props} />, cursor: undefined },
  { name: "Drawer.Close", node: (props) => <Drawer.Close for='x' {...props} />, cursor: undefined },
  { name: "Menu.Trigger", node: (props) => <Menu.Trigger for='x' {...props} />, cursor: "cursor-pointer" },
  { name: "Popover.Trigger", node: (props) => <Popover.Trigger for='x' {...props} />, cursor: "cursor-pointer" },
  { name: "Tooltip.Trigger", node: (props) => <Tooltip.Trigger for='x' aria-label='Go' {...props} />, cursor: "cursor-default" },
];

for (const { name, node, cursor } of INVOKERS) {
  describe(`${name} — the sm button box`, () => {
    it("clears the Floor bare, with the sm height, a focus ring, an unpainted border and its own cursor", async () => {
      const classes = readClasses(await render(node({ children: "Go" })));

      for (const token of ["h-control-sm", "focus-ring", "border-transparent", ...(cursor ? [cursor] : [])]) expect(classes).toContain(token);
    });

    it("lets a caller's conflicting padding and type size evict the box's own while the height stays", async () => {
      const classes = readClasses(await render(node({ class: "px-6 text-base", children: "Go" })));

      for (const token of ["px-6", "text-base", "h-control-sm"]) expect(classes).toContain(token);
      expect(classes).not.toContain("px-3");
      expect(classes).not.toContain("text-sm");
    });

    it('squares the box with no inline padding under shape="icon", and leaves no shape attribute on the button', async () => {
      const html = await render(node({ shape: "icon", children: <svg class='size-4' /> }));
      const classes = readClasses(html);

      for (const token of ["w-control-sm", "px-0", "h-control-sm", "focus-ring"]) expect(classes).toContain(token);
      expect(classes).not.toContain("px-3");
      expect(readAttributes(html)).not.toHaveProperty("shape");
    });

    it("keeps the sm height under every shape it accepts", async () => {
      for (const shape of ["default", "icon", "circle"] as const) {
        expect(readClasses(await render(node({ shape })))).toContain("h-control-sm");
      }
    });
  });
}

describe("the sm button box — refused shapes", () => {
  it("refuses the square on every invoker, which resolves to h-auto and would trade the Floor's height away", () => {
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Dialog.Trigger for='x' shape='square' />);
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Dialog.Close for='x' shape='square' />);
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Drawer.Close for='x' shape='square' />);
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Menu.Trigger for='x' shape='square' />);
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Popover.Trigger for='x' shape='square' />);
    // @ts-expect-error -- `square` is outside the invoker's shape union
    void (<Tooltip.Trigger for='x' shape='square' />);
  });
});
