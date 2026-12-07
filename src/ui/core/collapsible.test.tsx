import { describe, expect, it } from "bun:test";

import { readAttribute, readAttributes, readClasses, findTag } from "../../testing/markup";
import { render } from "../../testing/render";
import { Collapsible } from "./collapsible";
import { createIcon } from "./icon";

const icon = createIcon("/sprite.svg");
const slotsOf = (html: string) => [...html.matchAll(/data-slot="([^"]*)"/g)].map((match) => match[1]);
const textNodes = (html: string) => html.split(/<[^>]+>/).filter(Boolean);

describe("Collapsible", () => {
  it("renders the whole disclosure exactly, with arbitrary data-* and aria-* values escaped", async () => {
    expect(await render(<Collapsible data-note={`R&D's "advanced" <opts>`} aria-label={`R&D's options`} />)).toBe(
      '<details data-slot="collapsible" data-note="R&amp;D&#39;s &quot;advanced&quot; &lt;opts&gt;" aria-label="R&amp;D&#39;s options"></details>',
    );
  });

  it("stays closed unless it was told to open, carrying nothing but its slot", async () => {
    expect(readAttributes(await render(<Collapsible />))).toEqual({ "data-slot": "collapsible" });
  });

  it("stamps the platform `open` attribute, which is what actually holds it open", async () => {
    expect(readAttributes(await render(<Collapsible open />))).toEqual({ "data-slot": "collapsible", open: "" });
  });

  it("treats an explicit open={false} exactly as the default", async () => {
    expect(await render(<Collapsible open={false} />)).toBe(await render(<Collapsible />));
  });

  it("appends a caller class after its own, so the caller's wins a conflict", async () => {
    expect(readClasses(await render(<Collapsible class='rounded-md border' />)).slice(-2)).toEqual(["rounded-md", "border"]);
  });

  it("keeps its own slot token ahead of one handed down through props", async () => {
    expect(readAttribute(await render(<Collapsible data-slot='filters' />), "data-slot")).toBe("collapsible filters");
  });

  it("leaves a nested disclosure no ancestor group to rotate its chevron by", async () => {
    const html = await render(
      <Collapsible open class='rounded-md'>
        <Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>
      </Collapsible>,
    );
    const groupClasses = (selector: string) => readClasses(html, selector).filter((name) => name.startsWith("group"));

    expect({ root: groupClasses('data-slot="collapsible"'), chevron: groupClasses('data-slot="icon"') }).toEqual({ root: [], chevron: [] });
  });

  it("nests the trigger and the panel as siblings of the one details element", async () => {
    const html = await render(
      <Collapsible open>
        <Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>
        <Collapsible.Content>Nothing here yet.</Collapsible.Content>
      </Collapsible>,
    );

    expect(slotsOf(html)).toEqual(["collapsible", "collapsible-trigger", "icon", "collapsible-content"]);
    expect(textNodes(html)).toEqual(["Advanced", "Nothing here yet."]);
  });
});

describe("Collapsible.Trigger", () => {
  it("renders a summary, which is what makes the disclosure work without script", async () => {
    const html = await render(<Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>);

    expect(findTag(html).startsWith("<summary ")).toBe(true);
    expect(readAttributes(html)).toEqual({ "data-slot": "collapsible-trigger" });
  });

  it("takes its focus ring from focus-ring alone, with no outline-none of its own beside it", async () => {
    const classes = readClasses(await render(<Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>));

    expect(classes).toContain("focus-ring");
    expect(classes.filter((name) => name === "outline-none")).toEqual([]);
  });

  it("puts the chevron after the label rather than before it", async () => {
    const html = await render(<Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>);

    expect(slotsOf(html)).toEqual(["collapsible-trigger", "icon"]);
    expect(textNodes(html)).toEqual(["Advanced"]);
  });

  it("merges a caller class and appends an inherited slot token", async () => {
    const html = await render(
      <Collapsible.Trigger icon={icon} class='justify-between' data-slot='filters-trigger'>
        Advanced
      </Collapsible.Trigger>,
    );

    expect(readAttribute(html, "data-slot")).toBe("collapsible-trigger filters-trigger");
    expect(readClasses(html).at(-1)).toBe("justify-between");
  });

  it("accepts a sheet narrowed to the glyphs it renders, uncast", async () => {
    const narrowIcon = createIcon("/sprite.svg", { "icon-chevron-down": "0 0 24 24", "icon-plus": "0 0 24 24" });

    expect(await render(<Collapsible.Trigger icon={narrowIcon}>Advanced</Collapsible.Trigger>)).toBe(
      await render(<Collapsible.Trigger icon={icon}>Advanced</Collapsible.Trigger>),
    );
  });

  it("escapes the label without disturbing the chevron beside it", async () => {
    const html = await render(<Collapsible.Trigger icon={icon}>{`R&D's <options>`}</Collapsible.Trigger>);

    expect(textNodes(html)).toEqual(["R&amp;D&#39;s &lt;options&gt;"]);
    expect(slotsOf(html)).toEqual(["collapsible-trigger", "icon"]);
  });
});

describe("Collapsible.Content", () => {
  it("renders the panel as a plain div carrying only its slot", async () => {
    const html = await render(<Collapsible.Content>Nothing here yet.</Collapsible.Content>);

    expect(findTag(html).startsWith("<div ")).toBe(true);
    expect(readAttributes(html)).toEqual({ "data-slot": "collapsible-content" });
  });

  it("merges a caller class, appends an inherited slot token, and escapes children", async () => {
    const html = await render(
      <Collapsible.Content class='pt-1' data-slot='filters-panel'>
        {`R&D's <options>`}
      </Collapsible.Content>,
    );

    expect(readAttribute(html, "data-slot")).toBe("collapsible-content filters-panel");
    expect(readClasses(html).at(-1)).toBe("pt-1");
    expect(textNodes(html)).toEqual(["R&amp;D&#39;s &lt;options&gt;"]);
  });
});
