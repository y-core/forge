import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, diffClasses } from "../../testing/markup";
import { render } from "../../testing/render";
import { Tabs } from "./tabs";

const textOf = (html: string) => html.replaceAll(/<[^>]*>/g, "");
const slotsOf = (html: string) => [...html.matchAll(/data-slot="([^"]+)"/g)].map((match) => match[1]);

describe("Tabs", () => {
  it("renders the whole root exactly, with spread data-* and aria-* values escaped", async () => {
    expect(await render(<Tabs data-note={`R&D's "views" <all>`} aria-label={`R&D's views`} />)).toBe(
      '<div data-slot="tabs" data-scope="tabs" data-activation="automatic" data-orientation="horizontal" class="flex flex-col gap-3" ' +
        'data-note="R&amp;D&#39;s &quot;views&quot; &lt;all&gt;" aria-label="R&amp;D&#39;s views"></div>',
    );
  });

  it("carries the scope, the activation mode and the axis the controller resumes on", async () => {
    expect(readAttributes(await render(<Tabs />))).toEqual({
      "data-slot": "tabs",
      "data-scope": "tabs",
      "data-activation": "automatic",
      "data-orientation": "horizontal",
    });
  });

  it("stacks a vertical root along the other axis rather than laying a second one across it", async () => {
    const vertical = await render(<Tabs orientation='vertical' />);

    expect(readAttribute(vertical, "data-orientation")).toBe("vertical");
    expect(diffClasses(vertical, await render(<Tabs />))).toEqual({ added: ["flex-row", "gap-4"], dropped: ["flex-col", "gap-3"] });
  });

  it("carries manual activation through to the attribute the controller reads", async () => {
    expect(readAttribute(await render(<Tabs activation='manual' />), "data-activation")).toBe("manual");
  });

  it("appends a caller class after its own and keeps its slot token ahead of an inherited one", async () => {
    const html = await render(<Tabs class='w-full' data-slot='settings-tabs' />);

    expect(readClasses(html).at(-1)).toBe("w-full");
    expect(readAttribute(html, "data-slot")).toBe("tabs settings-tabs");
  });

  it("renders list, tabs and panels as one tree, with only the unselected panel hidden", async () => {
    const html = await render(
      <Tabs>
        <Tabs.List label='Views'>
          <Tabs.Tab for='panel-a' selected>
            A
          </Tabs.Tab>
          <Tabs.Tab for='panel-b'>B</Tabs.Tab>
        </Tabs.List>
        <Tabs.Content id='panel-a' selected>
          First
        </Tabs.Content>
        <Tabs.Content id='panel-b'>Second</Tabs.Content>
      </Tabs>,
    );

    expect(slotsOf(html)).toEqual(["tabs", "tabs-list", "tab", "tab", "tabs-content", "tabs-content"]);
    expect([readAttributes(html, 'id="panel-a"'), readAttributes(html, 'id="panel-b"')]).toEqual([
      { id: "panel-a", role: "tabpanel", "data-slot": "tabs-content", tabindex: "0", "aria-labelledby": "panel-a-tab", "data-selected": "" },
      { id: "panel-b", role: "tabpanel", "data-slot": "tabs-content", tabindex: "-1", "aria-labelledby": "panel-b-tab", hidden: "until-found" },
    ]);
  });
});

describe("Tabs.List", () => {
  it("cannot be rendered unnamed", () => {
    // @ts-expect-error — one of `label` or `labelledby` is required.
    const unnamed = <Tabs.List />;
    void unnamed;
  });

  it("announces its axis to a screen reader as well as to the controller", async () => {
    expect(readAttributes(await render(<Tabs.List label='Views' />))).toEqual({
      role: "tablist",
      "aria-label": "Views",
      "data-slot": "tabs-list",
      "aria-orientation": "horizontal",
      "data-orientation": "horizontal",
    });
  });

  it("turns the rule down the side for a vertical strip instead of under it", async () => {
    const vertical = await render(<Tabs.List label='Views' orientation='vertical' />);

    expect(readAttributes(vertical)).toEqual({
      role: "tablist",
      "aria-label": "Views",
      "data-slot": "tabs-list",
      "aria-orientation": "vertical",
      "data-orientation": "vertical",
    });
    expect(diffClasses(vertical, await render(<Tabs.List label='Views' />))).toEqual({
      added: ["flex-col", "border-e", "pe-2"],
      dropped: ["border-b", "pb-1"],
    });
  });

  it("appends a caller class after its own and keeps its slot token ahead of an inherited one", async () => {
    const html = await render(<Tabs.List label='Views' class='px-2' data-slot='settings-tablist' />);

    expect(readClasses(html).at(-1)).toBe("px-2");
    expect(readAttribute(html, "data-slot")).toBe("tabs-list settings-tablist");
  });
});

describe("Tabs.Tab", () => {
  it("wires an unselected tab to the panel it controls and to the fragment that reveals it", async () => {
    expect(readAttributes(await render(<Tabs.Tab for='panel-a'>A</Tabs.Tab>))).toEqual({
      href: "#panel-a",
      role: "tab",
      "data-slot": "tab",
      "aria-selected": "false",
      "aria-controls": "panel-a",
      id: "panel-a-tab",
    });
  });

  it("stamps aria-selected, data-selected and the composite marker together when selected", async () => {
    expect(
      readAttributes(
        await render(
          <Tabs.Tab for='panel-a' selected>
            A
          </Tabs.Tab>,
        ),
      ),
    ).toEqual({
      href: "#panel-a",
      role: "tab",
      "data-slot": "tab",
      "aria-selected": "true",
      "aria-controls": "panel-a",
      id: "panel-a-tab",
      "data-selected": "",
      "data-composite-item-active": "",
    });
  });

  it("renders no href on a disabled tab, so the :target fallback cannot reveal its panel", async () => {
    const html = await render(
      <Tabs.Tab for='panel-c' class='grow' disabled>
        C
      </Tabs.Tab>,
    );

    expect(readAttributes(html)).toEqual({
      role: "tab",
      "data-slot": "tab",
      "aria-selected": "false",
      "aria-controls": "panel-c",
      id: "panel-c-tab",
      "aria-disabled": "true",
      "data-disabled": "",
    });
    expect(readClasses(html).at(-1)).toBe("grow");
  });

  it("names the panel it controls, and keeps the derived id when a caller supplies one of their own", async () => {
    const html = await render(
      <Tabs>
        <Tabs.List label='Views'>
          <Tabs.Tab for='panel-a' id='mine' selected>
            A
          </Tabs.Tab>
        </Tabs.List>
        <Tabs.Content id='panel-a' selected>
          First
        </Tabs.Content>
      </Tabs>,
    );

    expect(readAttribute(html, "id", 'role="tab"')).toBe("panel-a-tab");
    expect(readAttribute(html, "aria-labelledby", 'role="tabpanel"')).toBe("panel-a-tab");
  });

  it("keeps its own slot token ahead of an inherited one and escapes its children", async () => {
    const html = await render(<Tabs.Tab for='panel-a' data-slot='settings-tab'>{`R&D's <view>`}</Tabs.Tab>);

    expect(readAttribute(html, "data-slot")).toBe("tab settings-tab");
    expect(textOf(html)).toBe("R&amp;D&#39;s &lt;view&gt;");
  });
});

describe("Tabs.Content", () => {
  it("hides an unselected panel with the platform's own attribute, out of the tab sequence", async () => {
    expect(readAttributes(await render(<Tabs.Content id='panel-b'>Second</Tabs.Content>))).toEqual({
      id: "panel-b",
      role: "tabpanel",
      "data-slot": "tabs-content",
      tabindex: "-1",
      "aria-labelledby": "panel-b-tab",
      hidden: "until-found",
    });
  });

  it("hides a disabled tab's panel with a plain hidden that find-in-page never reveals", async () => {
    expect(
      readAttribute(
        await render(
          <Tabs.Content id='panel-c' disabled>
            Third
          </Tabs.Content>,
        ),
        "hidden",
      ),
    ).toBe("");
  });

  it("shows the selected panel and carries the CSS hook instead", async () => {
    expect(
      readAttributes(
        await render(
          <Tabs.Content id='panel-a' selected>
            First
          </Tabs.Content>,
        ),
      ),
    ).toEqual({
      id: "panel-a",
      role: "tabpanel",
      "data-slot": "tabs-content",
      tabindex: "0",
      "aria-labelledby": "panel-a-tab",
      "data-selected": "",
    });
  });

  it("lists a caller's aria-labelledby ahead of the tab reference rather than replacing it", async () => {
    expect(readAttribute(await render(<Tabs.Content id='p' aria-labelledby='extra' />), "aria-labelledby", 'role="tabpanel"')).toBe("extra p-tab");
  });

  it("appends a caller class, keeps its slot token ahead of an inherited one, and escapes children", async () => {
    const html = await render(
      <Tabs.Content id='panel-a' selected class='pt-2' data-slot='settings-panel'>
        {`R&D's <view>`}
      </Tabs.Content>,
    );

    expect(readClasses(html).at(-1)).toBe("pt-2");
    expect(readAttribute(html, "data-slot")).toBe("tabs-content settings-panel");
    expect(textOf(html)).toBe("R&amp;D&#39;s &lt;view&gt;");
  });
});

describe("Tabs — the root's orientation reaches its list", () => {
  it("renders a vertical list under a vertical root", async () => {
    const html = await render(
      <Tabs orientation='vertical'>
        <Tabs.List label='Views' />
      </Tabs>,
    );
    const list = 'role="tablist"';

    expect(readAttribute(html, "aria-orientation", list)).toBe("vertical");
    expect(readClasses(html, list)).toContain("flex-col");
  });
});
