/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */
import { describe, expect, it } from "bun:test";

import type { FC, JSX } from "../../render/jsx/types";
import { findTag, readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { Button } from "./button";
import { Link } from "./link";
import { Toolbar } from "./toolbar";
import { CONTROL_PADDING } from "./utils/recipes";

const defaultItem = () => render(<Toolbar.Button>Bold</Toolbar.Button>);

describe("Toolbar", () => {
  it("renders the root with the scope, the role and the orientation pair", async () => {
    expect(readAttributes(await render(<Toolbar label='Formatting'>x</Toolbar>))).toEqual({
      role: "toolbar",
      "aria-label": "Formatting",
      "data-slot": "toolbar",
      "data-scope": "toolbar",
      "data-orientation": "horizontal",
      "aria-orientation": "horizontal",
    });
  });

  it("stacks a vertical toolbar and says so to both readers", async () => {
    const vertical = await render(
      <Toolbar orientation='vertical' label='Formatting'>
        x
      </Toolbar>,
    );

    expect(readAttributes(vertical)).toEqual({
      role: "toolbar",
      "aria-label": "Formatting",
      "data-slot": "toolbar",
      "data-scope": "toolbar",
      "data-orientation": "vertical",
      "aria-orientation": "vertical",
    });
    expect(diffClasses(vertical, await render(<Toolbar label='Formatting'>x</Toolbar>))).toEqual({ added: ["flex-col"], dropped: [] });
  });
});

describe("Toolbar — the name it must be given", () => {
  it("cannot be rendered unnamed, and takes a reference where there is a heading to point at", async () => {
    // @ts-expect-error — one of `label` or `labelledby` is required.
    const unnamed = <Toolbar>x</Toolbar>;
    void unnamed;

    expect(readAttribute(await render(<Toolbar labelledby='editor-heading'>x</Toolbar>), "aria-labelledby")).toBe("editor-heading");
  });
});

describe("Toolbar.Button", () => {
  it("renders the whole ghost item exactly at the small size, children escaped", async () => {
    expect(await render(<Toolbar.Button>{`R&D's`}</Toolbar.Button>)).toBe(
      '<button type="button" data-slot="toolbar-button" class="state-busy state-disabled inline-flex items-center justify-center gap-2' +
        " rounded-field border-field font-medium whitespace-nowrap focus-ring motion-safe:transition-colors h-control-sm px-3 text-sm" +
        " [--tone-fg:var(--color-background)] [--tone-soft-border:var(--color-border)] [--tone-soft-fg:var(--color-foreground)]" +
        " [--tone-soft:var(--color-muted)] [--tone-text:var(--color-foreground)] [--tone:var(--color-foreground)]" +
        ' border-transparent bg-transparent [--focus-ring:var(--color-ring)] text-foreground hover:bg-accent hover:text-accent-foreground"' +
        ' data-toolbar-item="">R&amp;D&#39;s</button>',
    );
  });

  it("omits the pressed pair entirely for a one-state item, and marks it as an item all the same", async () => {
    expect(readAttributes(await defaultItem())).toEqual({ type: "button", "data-slot": "toolbar-button", "data-toolbar-item": "" });
  });

  it("takes core/Button's variant and size, the outline border replacing the ghost one", async () => {
    expect(
      diffClasses(
        await render(
          <Toolbar.Button tone='neutral' appearance='outline' shape='icon'>
            B
          </Toolbar.Button>,
        ),
        await defaultItem(),
      ),
    ).toEqual({ added: ["px-0", "w-control-sm", "border-input"], dropped: ["px-3", "border-transparent"] });
  });

  it("sizes to its container with `square`", async () => {
    expect(diffClasses(await render(<Toolbar.Button shape='square'>B</Toolbar.Button>), await defaultItem())).toEqual({
      added: ["aspect-square", "h-auto", "w-full", "p-0"],
      dropped: ["h-control-sm", "px-3"],
    });
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Toolbar.Button class='my-item'>B</Toolbar.Button>)).at(-1)).toBe("my-item");
  });

  it("stamps the pressed pair and claims no tab stop", async () => {
    expect(readAttributes(await render(<Toolbar.Button pressed>Bold</Toolbar.Button>))).toEqual({
      type: "button",
      "data-slot": "toolbar-button",
      "data-toolbar-item": "",
      "aria-pressed": "true",
      "data-pressed": "",
    });
  });

  it("lets the app mark the tab stop explicitly, on an item pressed or not", async () => {
    expect(readAttributes(await render(<Toolbar.Button data-composite-item-active=''>Save</Toolbar.Button>))).toEqual({
      type: "button",
      "data-slot": "toolbar-button",
      "data-toolbar-item": "",
      "data-composite-item-active": "",
    });
  });

  it("announces an explicitly unpressed item without claiming the tab stop", async () => {
    expect(readAttributes(await render(<Toolbar.Button pressed={false}>Bold</Toolbar.Button>))).toEqual({
      type: "button",
      "data-slot": "toolbar-button",
      "data-toolbar-item": "",
      "aria-pressed": "false",
    });
  });

  it("renders onto the caller's element with asChild, carrying the marks and the recipe with it", async () => {
    const html = await render(
      <Toolbar.Button asChild pressed>
        <button type='submit'>Go</button>
      </Toolbar.Button>,
    );

    expect(readAttributes(html)).toEqual({
      type: "submit",
      "data-toolbar-item": "",
      "aria-pressed": "true",
      "data-pressed": "",
      "data-slot": "toolbar-button",
    });
    expect(readClasses(html)).toEqual([
      ...readClasses(await defaultItem()),
      "data-pressed:bg-accent",
      "data-pressed:text-accent-foreground",
      "data-pressed:inset-shadow-[0_-2px_0_0_currentColor]",
    ]);
  });

  it("strips both the native disabled attribute and the href from a non-button asChild child", async () => {
    expect(
      readAttributes(
        await render(
          <Toolbar.Button asChild disabled>
            <a href='/x'>Go</a>
          </Toolbar.Button>,
        ),
      ),
    ).toEqual({
      "data-toolbar-item": "",
      "aria-disabled": "true",
      "data-disabled": "",
      role: "link",
      tabindex: "0",
      "data-slot": "toolbar-button",
    });
  });

  it("models a caller's aria-disabled rather than passing it through unread", async () => {
    expect(readAttributes(await render(<Toolbar.Button aria-disabled='true'>Paste</Toolbar.Button>))).toEqual({
      type: "button",
      "data-toolbar-item": "",
      "aria-disabled": "true",
      "data-disabled": "",
      "data-slot": "toolbar-button",
    });
  });

  it("drops the href of an aria-disabled link, which the platform would follow regardless", async () => {
    expect(readAttributes(await render(<Toolbar.Link href='/x' aria-disabled='true' />))).toEqual({
      "data-toolbar-item": "",
      "aria-disabled": "true",
      "data-disabled": "",
      role: "link",
      tabindex: "0",
      "data-slot": "toolbar-link",
    });
  });

  it("throws when asked to press an anchor through asChild, whichever way it is pressed, and names the prop to use", () => {
    for (const pressed of [true, false]) {
      expect(() =>
        render(
          <Toolbar.Button asChild pressed={pressed}>
            <a href='/x'>Go</a>
          </Toolbar.Button>,
        ),
      ).toThrow(/Toolbar\.Link with `current`/);
    }
  });

  it("throws for a component child with an href, which renders the anchor", () => {
    expect(() =>
      render(
        <Toolbar.Button asChild pressed>
          <Link href='/x'>Go</Link>
        </Toolbar.Button>,
      ),
    ).toThrow(/Toolbar\.Link with `current`/);
  });

  it("throws rather than degrading when asChild has no single element child", () => {
    expect(() => render(<Toolbar.Button asChild>text</Toolbar.Button>)).toThrow(/exactly one JSX element child/);
  });

  it("keeps its own slot token ahead of one handed down through props, on its own element or the caller's", async () => {
    expect(readAttribute(await render(<Toolbar.Button data-slot='toolbar-action'>B</Toolbar.Button>), "data-slot")).toBe(
      "toolbar-button toolbar-action",
    );
    expect(
      readAttribute(
        await render(
          <Toolbar.Button asChild data-slot='toolbar-action'>
            <a href='/x'>Go</a>
          </Toolbar.Button>,
        ),
        "data-slot",
      ),
    ).toBe("toolbar-button toolbar-action");
  });

  it("treats an empty inherited token as none rather than emitting a trailing space", async () => {
    expect(readAttribute(await render(<Toolbar.Button data-slot=''>B</Toolbar.Button>), "data-slot")).toBe("toolbar-button");
  });
});

describe("Toolbar.Link", () => {
  it("shares the item base and adds its own underline affordance", async () => {
    const html = await render(<Toolbar.Link href='/docs'>Docs</Toolbar.Link>);

    expect(readAttributes(html)).toEqual({ "data-slot": "toolbar-link", "data-toolbar-item": "", href: "/docs" });
    expect(diffClasses(html, await defaultItem())).toEqual({ added: ["underline-offset-4", "hover:underline"], dropped: [] });
  });

  it("keeps its own slot token ahead of one handed down through props, on its own element or the caller's", async () => {
    expect(
      readAttribute(
        await render(
          <Toolbar.Link href='/docs' data-slot='rail-tool'>
            Docs
          </Toolbar.Link>,
        ),
        "data-slot",
      ),
    ).toBe("toolbar-link rail-tool");
    expect(
      readAttribute(
        await render(
          <Toolbar.Link asChild data-slot='rail-tool'>
            <button type='button'>Docs</button>
          </Toolbar.Link>,
        ),
        "data-slot",
      ),
    ).toBe("toolbar-link rail-tool");
  });
});

describe("Toolbar.Link — the current destination", () => {
  it("announces it with aria-current and never aria-pressed, on its own element or the caller's", async () => {
    const own = await render(
      <Toolbar.Link href='/docs' current>
        Docs
      </Toolbar.Link>,
    );
    const callers = await render(
      <Toolbar.Link asChild current>
        <a href='/docs'>Docs</a>
      </Toolbar.Link>,
    );

    const attributes = { href: "/docs", "data-slot": "toolbar-link", "data-toolbar-item": "", "aria-current": "page", "data-selected": "" };
    expect([readAttributes(own), readAttributes(callers)]).toEqual([attributes, attributes]);
  });

  it("claims nothing when it is not current", async () => {
    const html = await render(
      <Toolbar.Link href='/docs' current={false}>
        Docs
      </Toolbar.Link>,
    );

    expect(readAttributes(html)).toEqual({ href: "/docs", "data-slot": "toolbar-link", "data-toolbar-item": "" });
  });

  it("says `location` for a link within the page, on the current link alone", async () => {
    const link = (current: boolean) =>
      render(
        <Toolbar.Link href='#list' current={current} currentAs='location'>
          List
        </Toolbar.Link>,
      );
    const attributes = { href: "#list", "data-slot": "toolbar-link", "data-toolbar-item": "" };

    expect([readAttributes(await link(true)), readAttributes(await link(false))]).toEqual([
      { ...attributes, "aria-current": "location", "data-selected": "" },
      attributes,
    ]);
  });

  it("paints the cue a pressed button paints, keyed to its own state", async () => {
    const cue = (html: string, state: string) =>
      readClasses(html)
        .filter((token) => token.startsWith(`${state}:`))
        .map((token) => token.slice(state.length + 1));
    const link = await render(
      <Toolbar.Link href='/docs' current>
        Docs
      </Toolbar.Link>,
    );
    const button = await render(<Toolbar.Button pressed>Bold</Toolbar.Button>);

    expect(cue(link, "data-selected")).toEqual(cue(button, "data-pressed"));
    expect(cue(link, "data-selected")).not.toEqual([]);
  });
});

describe("Toolbar — the pressed cue", () => {
  it("paints no pressed cue on an item that declares no pressed axis", async () => {
    const items = [await defaultItem(), await render(<Toolbar.Link href='/docs'>Docs</Toolbar.Link>)];

    expect(items.map((html) => readClasses(html).filter((token) => token.startsWith("data-pressed:")))).toEqual([[], []]);
  });
});

describe("Toolbar.Input", () => {
  it("is a focus stop like any other item", async () => {
    const html = await render(<Toolbar.Input placeholder='Search' />);

    expect(readAttributes(html)).toEqual({ "data-slot": "toolbar-input", "data-toolbar-item": "", placeholder: "Search" });
    expect(readClasses(html)).toEqual(["field-chrome", "w-auto", "focus-ring", "h-control-sm", "text-sm", "px-3"]);
  });

  it("takes a size like the toolbar's buttons, never as the native size attribute", async () => {
    const html = await render(<Toolbar.Input size='lg' aria-label='Find' />);

    expect(readAttributes(html)).toEqual({ "data-slot": "toolbar-input", "data-toolbar-item": "", "aria-label": "Find" });
    expect(diffClasses(html, await render(<Toolbar.Input aria-label='Find' />))).toEqual({
      added: ["h-control-lg", "text-base", "px-6"],
      dropped: ["h-control-sm", "text-sm", "px-3"],
    });
  });

  it("pads at each size with the class Button takes at that size, both read from one scale", async () => {
    const sizes = ["sm", "md", "lg"] as const;
    const padded = (html: string, size: (typeof sizes)[number]) => readClasses(html).includes(CONTROL_PADDING[size]);

    for (const size of sizes) {
      expect(padded(await render(<Toolbar.Input size={size} aria-label='Find' />), size)).toBe(true);
      expect(padded(await render(<Button size={size}>Go</Button>), size)).toBe(true);
    }
  });
});

describe("Toolbar.Separator", () => {
  it("defaults to the axis across a horizontal toolbar", async () => {
    const html = await render(<Toolbar.Separator />);

    expect(readAttributes(html)).toEqual({ "data-slot": "toolbar-separator", "aria-orientation": "vertical" });
    expect(diffClasses(html, await render(<Toolbar.Separator orientation='horizontal' />))).toEqual({
      added: ["h-5", "w-px"],
      dropped: ["h-px", "w-full"],
    });
  });

  it("takes a caller class for the margins a rail needs", async () => {
    const html = await render(<Toolbar.Separator orientation='horizontal' class='my-1' />);

    expect(readAttribute(html, "aria-orientation")).toBe("horizontal");
    expect(readClasses(html).at(-1)).toBe("my-1");
  });
});

describe("Toolbar — exactly one tab stop, whatever is pressed", () => {
  it("marks only the item the app marked, across two pressed siblings", async () => {
    const html = await render(
      <Toolbar label='Formatting'>
        <Toolbar.Button pressed>Bold</Toolbar.Button>
        <Toolbar.Button pressed>Italic</Toolbar.Button>
        <Toolbar.Button data-composite-item-active=''>Save</Toolbar.Button>
      </Toolbar>,
    );

    const marked = [...html.matchAll(/<button[^>]*data-composite-item-active[^>]*>([^<]*)</g)].map((match) => match[1]);
    expect(marked).toEqual(["Save"]);
  });
});

const BareButton: FC<JSX.IntrinsicElements["button"]> = (props) => <button {...props} />;

describe("Toolbar.Button asChild — a component child's type", () => {
  it("keeps a Button child's own type='submit', so it still submits its form", async () => {
    expect(
      readAttributes(
        await render(
          <Toolbar.Button asChild>
            <Button type='submit'>Save</Button>
          </Toolbar.Button>,
        ),
      ),
    ).toEqual({ type: "submit", "data-slot": "button toolbar-button", "data-toolbar-item": "" });
  });

  it("gives no type to a component child that sets none, since it cannot see what the child renders", async () => {
    expect(
      readAttributes(
        await render(
          <Toolbar.Button asChild>
            <BareButton>Save</BareButton>
          </Toolbar.Button>,
        ),
      ),
    ).toEqual({ "data-slot": "toolbar-button", "data-toolbar-item": "" });
  });

  it("gives no type to a Link child, adding only its slot token and the roving-focus marker", async () => {
    const bare = readAttributes(await render(<Link href='/x'>Docs</Link>));

    expect(
      readAttributes(
        await render(
          <Toolbar.Button asChild>
            <Link href='/x'>Docs</Link>
          </Toolbar.Button>,
        ),
      ),
    ).toEqual({ ...bare, "data-slot": "link toolbar-button", "data-toolbar-item": "" });
  });
});

describe("Toolbar.Button asChild — an intrinsic button child's type", () => {
  it("keeps a child <button type='submit'> a submit button inside its form", async () => {
    const html = await render(
      <form>
        <Toolbar.Button asChild>
          <button type='submit'>Save</button>
        </Toolbar.Button>
      </form>,
    );

    expect(readAttributes(html, "data-toolbar-item")).toEqual({ type: "submit", "data-slot": "toolbar-button", "data-toolbar-item": "" });
  });

  it("lets the caller's own type override the child's", async () => {
    expect(
      readAttributes(
        await render(
          <Toolbar.Button type='submit' asChild>
            <button type='button'>Save</button>
          </Toolbar.Button>,
        ),
      ),
    ).toEqual({ type: "submit", "data-slot": "toolbar-button", "data-toolbar-item": "" });
  });
});

describe("Toolbar — a separator runs across the toolbar's own axis", () => {
  it("lays a vertical toolbar's separator horizontally", async () => {
    const html = await render(
      <Toolbar label='Tools' orientation='vertical'>
        <Toolbar.Button>Bold</Toolbar.Button>
        <Toolbar.Separator />
      </Toolbar>,
    );
    const separator = 'data-slot="toolbar-separator"';

    expect(readAttribute(html, "aria-orientation", separator)).toBe("horizontal");
    expect(readClasses(html, separator).slice(0, 2)).toEqual(["h-px", "w-full"]);
  });
});

describe("Toolbar — a group stacks along the toolbar's own axis", () => {
  const group = 'data-slot="toolbar-group"';
  const inToolbar = (orientation: "horizontal" | "vertical", part = <Toolbar.Group>x</Toolbar.Group>) =>
    render(
      <Toolbar label='Tools' orientation={orientation}>
        {part}
      </Toolbar>,
    );

  it("stacks a vertical toolbar's group into a column", async () => {
    expect(diffClasses(await inToolbar("vertical"), await inToolbar("horizontal"), group)).toEqual({ added: ["flex-col"], dropped: [] });
  });

  it("reaches a separator inside a vertical toolbar's group and lays it across the column", async () => {
    const html = await inToolbar(
      "vertical",
      <Toolbar.Group>
        <Toolbar.Button>Bold</Toolbar.Button>
        <Toolbar.Separator />
      </Toolbar.Group>,
    );
    expect(readAttribute(html, "aria-orientation", 'data-slot="toolbar-separator"')).toBe("horizontal");
  });

  it("keeps a group the caller set horizontal as a row, inside a vertical toolbar", async () => {
    const html = await inToolbar("vertical", <Toolbar.Group orientation='horizontal'>x</Toolbar.Group>);
    expect(readClasses(html, group)).not.toContain("flex-col");
  });

  it("lays a separator inside a caller-horizontal group upright, across that row rather than the toolbar's column", async () => {
    const html = await inToolbar(
      "vertical",
      <Toolbar.Group orientation='horizontal'>
        <Toolbar.Button>Bold</Toolbar.Button>
        <Toolbar.Separator />
      </Toolbar.Group>,
    );
    expect(findTag(html, 'data-slot="toolbar-separator"')).toBe(findTag(await render(<Toolbar.Separator orientation='vertical' />)));
  });

  it("keeps a separator's own orientation over the group's", async () => {
    const html = await inToolbar(
      "vertical",
      <Toolbar.Group orientation='horizontal'>
        <Toolbar.Separator orientation='horizontal' />
      </Toolbar.Group>,
    );
    expect(readAttribute(html, "aria-orientation", 'data-slot="toolbar-separator"')).toBe("horizontal");
  });

  it("leaves a horizontal toolbar's group a row", async () => {
    expect(readClasses(await inToolbar("horizontal"), group)).not.toContain("flex-col");
  });
});

describe("Toolbar.Group — a fieldset only when it has a name", () => {
  const tagOf = async (group: JSX.Element) => /^<([a-z]+)/.exec(await render(group))?.[1];

  it("renders a plain div without a name, so no unnamed group is announced", async () => {
    expect([
      await tagOf(<Toolbar.Group>x</Toolbar.Group>),
      await tagOf(<Toolbar.Group aria-label={undefined}>x</Toolbar.Group>),
      await tagOf(<Toolbar.Group aria-label=' '>x</Toolbar.Group>),
    ]).toEqual(["div", "div", "div"]);
  });

  it("renders a fieldset when aria-label or aria-labelledby names it", async () => {
    expect([
      await tagOf(<Toolbar.Group aria-label='Style'>x</Toolbar.Group>),
      await tagOf(<Toolbar.Group aria-labelledby='style-heading'>x</Toolbar.Group>),
    ]).toEqual(["fieldset", "fieldset"]);
  });

  it("refuses disabled on an unnamed group at the type level, since a div disables nothing", async () => {
    // @ts-expect-error -- `disabled` needs a name
    const unnamed = <Toolbar.Group disabled>x</Toolbar.Group>;
    const named = (
      <Toolbar.Group aria-label='Style' disabled>
        x
      </Toolbar.Group>
    );

    expect([await tagOf(unnamed), readAttribute(await render(named), "disabled")]).toEqual(["div", ""]);
  });
});
