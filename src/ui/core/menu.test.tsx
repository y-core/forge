/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, findElement, readInnerMarkup } from "../../testing/markup";
import { render } from "../../testing/render";
import { createMenuItemAttrs } from "../contracts/menu-contract";
import { POPOVER_COORDS_ATTR } from "../contracts/overlay-contract";
import { Menu } from "./menu";

describe("Menu.Trigger — data-slot", () => {
  it("emits its own token alone when none was inherited", async () => {
    expect(readAttributes(await render(<Menu.Trigger for='m' />))).toEqual({
      type: "button",
      "data-slot": "menu-trigger",
      command: "toggle-popover",
      commandfor: "m",
      "aria-haspopup": "menu",
      "aria-controls": "m",
      "aria-expanded": "false",
      id: "m-trigger",
    });
  });

  it("keeps its own token ahead of one handed down through props", async () => {
    expect(readAttribute(await render(<Menu.Trigger for='m' data-slot='rail-tool' />), "data-slot")).toBe("menu-trigger rail-tool");
  });

  it("treats an empty inherited token as none rather than emitting a trailing space", async () => {
    expect(readAttribute(await render(<Menu.Trigger for='m' data-slot='' />), "data-slot")).toBe("menu-trigger");
  });
});

describe("Menu.Trigger — the sm button box", () => {
  it("clears the Floor bare, with the sm height, a focus ring and an unpainted border", async () => {
    const classes = readClasses(await render(<Menu.Trigger for='m' />));

    for (const token of ["h-control-sm", "focus-ring", "border-transparent", "cursor-pointer"]) expect(classes).toContain(token);
  });

  it("lets a caller's padding evict the box's own while the height stays", async () => {
    const classes = readClasses(await render(<Menu.Trigger for='m' class='px-6' />));

    for (const token of ["px-6", "h-control-sm"]) expect(classes).toContain(token);
    expect(classes).not.toContain("px-3");
  });

  it("keeps the sm height under every shape it accepts, and refuses the square that would trade it away", async () => {
    for (const shape of ["default", "icon", "circle"] as const) {
      expect(readClasses(await render(<Menu.Trigger for='m' shape={shape} />))).toContain("h-control-sm");
    }
    // @ts-expect-error -- `square` resolves to `h-auto`, so the box would no longer hold the Floor
    void (<Menu.Trigger for='m' shape='square' />);
  });

  it('squares the box with no inline padding under shape="icon", so an icon child keeps its size', async () => {
    const html = await render(
      <Menu.Trigger for='m' shape='icon'>
        <svg class='size-4' />
      </Menu.Trigger>,
    );
    const classes = readClasses(html);

    for (const token of ["w-control-sm", "px-0", "h-control-sm", "focus-ring"]) expect(classes).toContain(token);
    expect(classes).not.toContain("px-3");
    expect(readAttributes(html)).not.toHaveProperty("shape");
  });
});

describe("Menu.SubmenuTrigger — data-slot", () => {
  it("emits its own token alone when none was inherited, and calls itself a menu item", async () => {
    expect(readAttributes(await render(<Menu.SubmenuTrigger for='s' />))).toEqual({
      type: "button",
      role: "menuitem",
      "data-slot": "menu-submenu-trigger",
      command: "toggle-popover",
      commandfor: "s",
      "aria-haspopup": "menu",
      "aria-controls": "s",
      "aria-expanded": "false",
      id: "s-trigger",
    });
  });

  it("keeps its own token ahead of one handed down through props", async () => {
    expect(readAttribute(await render(<Menu.SubmenuTrigger for='s' data-slot='rail-tool' />), "data-slot")).toBe("menu-submenu-trigger rail-tool");
  });

  it("wears the row chrome rather than the trigger chrome, so it lines up with its siblings", async () => {
    expect(readClasses(await render(<Menu.SubmenuTrigger for='s' />))).toEqual(readClasses(await render(<Menu.Item for='s' />)));
  });
});

// APG requires a name on `role="menu"`, and the trigger is the only thing on the page that has one —
// so the pair is wired off the single popup id, in both directions.
describe("Menu.Popup — the name it takes from its trigger", () => {
  it("points at the trigger, which carries the matching derived id", async () => {
    const html = await render(
      <Menu>
        <Menu.Trigger for='m'>File</Menu.Trigger>
        <Menu.Popup triggered id='m' />
      </Menu>,
    );

    expect(readAttribute(html, "aria-labelledby", 'role="menu"')).toBe("m-trigger");
    expect(readAttribute(html, "id", 'data-slot="menu-trigger"')).toBe("m-trigger");
  });

  it("lists a caller's aria-labelledby ahead of the trigger reference rather than replacing it", async () => {
    expect(readAttribute(await render(<Menu.Popup triggered id='m' aria-labelledby='extra' />), "aria-labelledby", 'role="menu"')).toBe(
      "extra m-trigger",
    );
  });

  it("lists a caller's aria-labelledby ahead of its labelledby rather than replacing it, as Dialog does", async () => {
    expect(readAttribute(await render(<Menu.Popup id='m' labelledby='own' aria-labelledby='extra' />), "aria-labelledby", 'role="menu"')).toBe(
      "extra own",
    );
  });

  it("keeps the derived id when a caller supplies their own, which would break the pairing", async () => {
    expect(readAttribute(await render(<Menu.Trigger for='m' id='mine' />), "id")).toBe("m-trigger");
  });

  // Forge's invoker contract invites a caller to open a popup from any `commandfor` element, and no
  // forge trigger then carries the derived id — so the reference is reachable only by asserting one.
  it("cannot be rendered unnamed, and emits its own name where no forge trigger exists to point at", async () => {
    // @ts-expect-error — one of `triggered`, `label` or `labelledby` is required.
    const unnamed = <Menu.Popup id='m' />;
    void unnamed;

    const attrs = readAttributes(await render(<Menu.Popup id='m' label='Actions' />));

    expect(attrs["aria-label"]).toBe("Actions");
    expect(attrs).not.toHaveProperty("aria-labelledby");
  });
});

describe("Menu.Popup — placement attributes", () => {
  it("defaults to the bottom-start placement a top-level menu wants", async () => {
    expect(readAttributes(await render(<Menu.Popup triggered id='m' />))).toEqual({
      id: "m",
      role: "menu",
      "aria-labelledby": "m-trigger",
      "data-slot": "menu-popup",
      "data-scope": "menu",
      popover: "auto",
      "data-side": "bottom",
      "data-align": "start",
    });
  });

  it("emits the side it was given, which is what places a submenu and its mirrored twin", async () => {
    const sides = await Promise.all((["right", "left"] as const).map((side) => render(<Menu.Popup triggered id='m' side={side} />)));

    expect(sides.map((html) => readAttribute(html, "data-side"))).toEqual(["right", "left"]);
  });

  it("still emits side and align alongside data-coords, as a styling hook that no longer places it", async () => {
    expect(readAttributes(await render(<Menu.Popup triggered id='m' coords side='top' align='end' />))).toEqual({
      id: "m",
      role: "menu",
      "aria-labelledby": "m-trigger",
      "data-slot": "menu-popup",
      "data-scope": "menu",
      popover: "auto",
      [POPOVER_COORDS_ATTR]: "",
      "data-side": "top",
      "data-align": "end",
    });
  });
});

// `STATE_ATTRIBUTES.md` §1b forbids emitting `aria-checked` without `data-checked`, so each tier is
// pinned exactly — the SSR half by a whole-element assertion, because order is part of the claim.
describe("a checkable row carries both halves of its state, in both tiers", () => {
  it("the published client-built attributes name data-checked beside aria-checked", () => {
    expect(createMenuItemAttrs({ closes: "m", role: "menuitemcheckbox", checked: true })).toEqual({
      role: "menuitemcheckbox",
      "data-slot": "menu-checkbox-item",
      "aria-checked": "true",
      "data-checked": "",
      "data-on-click": "check",
      command: "hide-popover",
      commandfor: "m",
    });
  });

  it("and the SSR row renders exactly those, in that order", async () => {
    expect(
      await render(
        <Menu.CheckboxItem for='m' checked>
          Wrap
        </Menu.CheckboxItem>,
      ),
    ).toBe(
      '<button type="button" role="menuitemcheckbox" data-slot="menu-checkbox-item" aria-checked="true" data-checked="" ' +
        'data-on-click="check" command="hide-popover" commandfor="m" class="flex w-full items-center gap-2 rounded-field px-2 py-1.5' +
        " text-start text-sm text-popover-foreground bg-transparent border-0 cursor-pointer focus-ring hover:bg-accent" +
        " hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground" +
        " aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground" +
        " [&amp;:is([role=menuitemcheckbox],[role=menuitemradio]):not([data-checked])]:before:size-4 [&amp;:is([role=menuitemcheckbox],[role=menuitemradio])]:before:shrink-0" +
        " data-checked:before:mx-1.25 data-checked:before:mb-1 data-checked:before:h-2.5 data-checked:before:w-1.5" +
        " data-checked:before:rotate-45 rtl:data-checked:before:-scale-x-100 data-checked:before:border-e-2 data-checked:before:border-b-2" +
        ' state-disabled">Wrap</button>',
    );
  });

  it("an unchecked row carries neither half's positive value", () => {
    expect(createMenuItemAttrs({ role: "menuitemradio" })).toEqual({
      role: "menuitemradio",
      "data-slot": "menu-radio-item",
      "aria-checked": "false",
      "data-on-click": "select",
    });
  });
});

describe("a trigger's aria-haspopup names the role its target actually carries", () => {
  it("pairs a menu trigger with the popup its aria-controls resolves to", async () => {
    const html = await render(
      <Menu>
        <Menu.Trigger for='menu-file'>File</Menu.Trigger>
        <Menu.Popup triggered id='menu-file'>
          <Menu.Item for='menu-file'>Open</Menu.Item>
        </Menu.Popup>
      </Menu>,
    );
    const target = readAttribute(html, "aria-controls", 'data-slot="menu-trigger"');

    expect(readAttribute(html, "role", `id="${target}"`)).toBe("menu");
    expect(readAttribute(html, "aria-haspopup", 'data-slot="menu-trigger"')).toBe(readAttribute(html, "role", `id="${target}"`));
  });
});

describe("Menu — content model", () => {
  it("renders its root and its popup as divs, and a group label, which holds only text, as a span", async () => {
    const root = await render(<Menu />);
    const popup = await render(
      <Menu.Popup id='m' label='File'>
        Open
      </Menu.Popup>,
    );
    const label = await render(<Menu.GroupLabel>Recent</Menu.GroupLabel>);

    expect([findElement(root, "div"), findElement(popup, "div"), findElement(label, "span")]).toEqual([root, popup, label]);
  });

  it("renders a trigger as a button, which a paragraph holds without the root around it", async () => {
    const html = await render(
      <p>
        Open the <Menu.Trigger for='m'>file menu</Menu.Trigger>.
      </p>,
    );

    expect(findElement(html, "p")).toBe(html);
    expect(readInnerMarkup(html)).toBe(`Open the ${findElement(html, "button")}.`);
  });

  it("lays a group label out as a block, so its padding holds directly inside the popup", async () => {
    expect(readClasses(await render(<Menu.GroupLabel>Recent</Menu.GroupLabel>))).toContain("block");
  });

  it("renders a group as a div carrying its role, and a separator as an hr, whose separator role is native", async () => {
    const group = await render(<Menu.Group aria-labelledby='g' />);
    const separator = await render(<Menu.Separator />);

    expect(findElement(group, "div")).toBe(group);
    expect(readAttribute(group, "role", 'data-slot="menu-group"')).toBe("group");
    expect(findElement(separator, "hr")).toBe(separator);
    expect(separator).not.toContain("role=");
  });

  it("disables every row of a disabled group unless a row sets its own disabled", async () => {
    const html = await render(
      <Menu.Group disabled>
        <Menu.Item id='plain'>Open</Menu.Item>
        <Menu.CheckboxItem id='check'>Wrap</Menu.CheckboxItem>
        <Menu.RadioItem id='radio'>Small</Menu.RadioItem>
        <Menu.SubmenuTrigger for='sub'>More</Menu.SubmenuTrigger>
        <Menu.Item id='kept' disabled={false}>
          Keep
        </Menu.Item>
      </Menu.Group>,
    );

    const disabled = (id: string) => "disabled" in readAttributes(html, `id="${id}"`);
    expect(["plain", "check", "radio", "sub-trigger", "kept"].map(disabled)).toEqual([true, true, true, true, false]);
  });

  // The client's inert guard walks ancestors: `aria-disabled` on the group would swallow the row that opted out.
  it("leaves aria-disabled off a disabled group, and marks its link rows inert unless a row sets its own", async () => {
    const html = await render(
      <Menu.Group disabled>
        <Menu.LinkItem id='link' href='/x'>
          Go
        </Menu.LinkItem>
        <Menu.LinkItem id='live-link' href='/y' aria-disabled='false'>
          Stay
        </Menu.LinkItem>
      </Menu.Group>,
    );

    expect(readAttributes(html, 'data-slot="menu-group"')).not.toHaveProperty("aria-disabled");
    expect(readAttribute(html, "aria-disabled", 'id="link"')).toBe("true");
    expect(readAttribute(html, "aria-disabled", 'id="live-link"')).toBe("false");
  });
});
