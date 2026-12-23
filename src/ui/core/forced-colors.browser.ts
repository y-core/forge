import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { render } from "../../testing/render";
import { mount, paintedRgb, pixelAt, screenshotPixels, withCompiledCss } from "../client/browser.fixture";
import type { ScreenshotPixels } from "../client/browser.fixture";
import { Button } from "./button";
import { CheckboxGroup } from "./checkbox-group";
import { Filter } from "./filter";
import { Link } from "./link";
import { Menu } from "./menu";
import { Meter } from "./meter";
import { Progress } from "./progress";
import { RadioGroup } from "./radio-group";
import { Slider } from "./slider";
import { Switch } from "./switch";
import { Tabs } from "./tabs";
import { Toggle } from "./toggle";
import { ToggleGroup } from "./toggle-group";
import { Toolbar } from "./toolbar";

async function forced(page: Page, html: string): Promise<void> {
  await page.emulateMedia({ forcedColors: "active" });
  await mount(page, await withCompiledCss(html));
}

function systemColor(page: Page, keyword: string): Promise<string> {
  // Chromium's forced `Highlight` carries an alpha, so the comparison is between computed color
  // strings rather than painted hexes — a translucent value composites to something else on canvas.
  return page.evaluate((c) => {
    const probe = document.createElement("div");
    probe.style.color = c;
    document.body.append(probe);
    return getComputedStyle(probe).color;
  }, keyword);
}

function bg(page: Page, selector: string): Promise<string> {
  return page.evaluate((sel) => getComputedStyle(document.querySelector(sel) as Element).backgroundColor, selector);
}

test.describe("forced colors — author-painted controls keep a visible on/off state", { tag: "@cross-engine" }, () => {
  test("a checked switch track paints Highlight and an unchecked one paints Canvas", async ({ page }) => {
    await forced(page, `${await render(Switch({ id: "off" }))}${await render(Switch({ id: "on", checked: true }))}`);

    expect(await bg(page, "#on ~ [data-slot~='switch-track']")).toBe(await systemColor(page, "Highlight"));
    expect(await bg(page, "#off ~ [data-slot~='switch-track']")).toBe(await systemColor(page, "Canvas"));
  });

  test("a pressed toggle and a pressed toggle-group item both paint Highlight", async ({ page }) => {
    const html =
      `${await render(Toggle({ id: "t-off", children: "B" }))}` +
      `${await render(Toggle({ id: "t-on", pressed: true, children: "B" }))}` +
      `${await render(ToggleGroup({ label: "Alignment", children: [ToggleGroup.Item({ id: "g-on", name: "g", value: "a", pressed: true, children: "A" })] }))}`;
    await forced(page, html);

    const highlight = await systemColor(page, "Highlight");
    expect(await bg(page, "label:has(#t-on)")).toBe(highlight);
    expect(await bg(page, "label:has(#g-on)")).toBe(highlight);
    expect(await bg(page, "label:has(#t-off)")).toBe(await systemColor(page, "Canvas"));
  });

  test("a checked CheckboxGroup and RadioGroup box paint Highlight against a Canvas empty one", async ({ page }) => {
    const html =
      `${await render(CheckboxGroup({ name: "c", children: [CheckboxGroup.Item({ name: "c", value: "off", children: "Off" }), CheckboxGroup.Item({ name: "c", value: "on", checked: true, children: "On" })] }))}` +
      `${await render(RadioGroup({ name: "r", children: [RadioGroup.Item({ name: "r", value: "off", children: "Off" }), RadioGroup.Item({ name: "r", value: "on", checked: true, children: "On" })] }))}`;
    await forced(page, html);

    const highlight = await systemColor(page, "Highlight");
    const canvas = await systemColor(page, "Canvas");
    expect(await bg(page, "#field-c-on")).toBe(highlight);
    expect(await bg(page, "#field-c-off")).toBe(canvas);
    expect(await bg(page, "#field-r-on")).toBe(highlight);
    expect(await bg(page, "#field-r-off")).toBe(canvas);
  });

  test("a chosen Filter chip paints Highlight and a focused one gets an outline back", async ({ page }) => {
    const html = await render(
      Filter({
        children: Filter.Group({
          label: "Category",
          children: [Filter.Item({ name: "f", value: "a", children: "A" }), Filter.Item({ name: "f", value: "b", checked: true, children: "B" })],
        }),
      }),
    );
    await forced(page, html);

    expect(await bg(page, "label:has([value='b'])")).toBe(await systemColor(page, "Highlight"));

    await page.locator("[value='b']").focus();
    expect(
      await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector("label:has([value='b'])") as Element);
        return { width: style.outlineWidth, style: style.outlineStyle };
      }),
    ).toEqual({ width: "2px", style: "solid" });
  });

  test("a slider thumb is declared Highlight against a Canvas track under the active media", async ({ page }) => {
    // `getComputedStyle` cannot read a range input's vendor pseudo-elements, so the slider is checked
    // at the CSSOM instead.
    await forced(page, await render(Slider({ id: "s", value: 5 })));

    expect(
      await page.evaluate(() => {
        const declared: Record<string, string> = {};
        const walk = (rules: CSSRuleList, forcedScope: boolean): void => {
          for (const rule of rules) {
            if (rule instanceof CSSMediaRule) walk(rule.cssRules, forcedScope || rule.media.mediaText.includes("forced-colors: active"));
            else if (rule instanceof CSSLayerBlockRule) walk(rule.cssRules, forcedScope);
            else if (forcedScope && rule instanceof CSSStyleRule && rule.selectorText.startsWith('[data-slot~="slider"]::-webkit-slider-')) {
              declared[rule.selectorText] = rule.style.backgroundColor;
            }
          }
        };
        for (const sheet of document.styleSheets) walk(sheet.cssRules, false);
        return { active: matchMedia("(forced-colors: active)").matches, declared };
      }),
    ).toEqual({
      active: true,
      declared: { '[data-slot~="slider"]::-webkit-slider-runnable-track': "canvas", '[data-slot~="slider"]::-webkit-slider-thumb': "highlight" },
    });
  });
});

function outline(page: Page, selector: string): Promise<{ width: string; style: string }> {
  return page.evaluate((sel) => {
    const style = getComputedStyle(document.querySelector(sel) as Element);
    return { width: style.outlineWidth, style: style.outlineStyle };
  }, selector);
}

async function focusByKey(page: Page, id: string): Promise<void> {
  // Reached by key from `#before` rather than by `focus()`: the cue is `:focus-visible`, which a pointer
  // or a programmatic call does not reliably satisfy on a button.
  await page.locator("#before").focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe(id);
}

async function surround(page: Page, selector: string): Promise<ScreenshotPixels> {
  const box = await page.locator(selector).boundingBox();
  if (box === null) throw new Error(`${selector} has no box`);
  return screenshotPixels(page, { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 });
}

function strongestChange(before: ScreenshotPixels, after: ScreenshotPixels): number {
  if (before.data.length !== after.data.length) throw new Error("the two screenshots differ in size");
  return before.data.reduce((max, channel, i) => (i % 4 === 3 ? max : Math.max(max, Math.abs(channel - (after.data[i] ?? 0)))), 0);
}

const HALF_CHANNEL_RANGE = 128;

const NO_FORCED_PALETTE = "WebKit matches (forced-colors: active) but paints no forced palette";

const BEFORE = `<button id="before" style="margin:16px">before</button>`;

const pad = (html: string): string => `${BEFORE}<div style="padding:16px">${html}</div>`;

async function composites(): Promise<Record<"button" | "link" | "toolbar" | "tab", string>> {
  return {
    link: pad(await render(Link({ id: "l", href: "#x", children: "Docs" }))),
    button: pad(await render(Button({ id: "b", children: "Save" }))),
    toolbar: pad(await render(Toolbar({ label: "Formatting", children: Toolbar.Button({ id: "tb", children: "Bold" }) }))),
    tab: pad(
      await render(
        Tabs({
          children: [
            Tabs.List({ label: "Views", children: Tabs.Tab({ for: "p-a", selected: true, children: "Alpha" }) }),
            Tabs.Content({ id: "p-a", selected: true, children: "A" }),
          ],
        }),
      ),
    ),
  };
}

async function menuRow(page: Page): Promise<void> {
  await forced(
    page,
    `<style>#m { inset: 120px auto auto 120px; }</style>${pad(await render(Menu.Popup({ label: "Row actions", id: "m", children: Menu.Item({ id: "row", for: false, children: "Row" }) })))}`,
  );
  await page.evaluate(() => document.querySelector<HTMLElement & { showPopover(): void }>("#m")?.showPopover());
}

test.describe("composite items keep a focus indicator under forced colors", { tag: "@cross-engine" }, () => {
  test.use({ reducedMotion: "reduce" });

  test("a link gets a 2px outline back when it takes focus", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    await forced(page, (await composites()).link);
    await page.locator("#l").focus();

    expect(await outline(page, "#l")).toEqual({ width: "2px", style: "solid" });
  });

  test("a current toolbar link paints Highlight", async ({ page }) => {
    await forced(
      page,
      await render(Toolbar({ label: "Views", children: Toolbar.Link({ id: "tl", href: "/x", current: true, children: "List" }) })),
    );

    expect(await bg(page, "#tl")).toBe(await systemColor(page, "Highlight"));
  });

  test("a button, a toolbar button and a tab keep forge's own ring rather than losing it to outline-none", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    const html = await composites();
    const cases = [
      { markup: html.button, id: "b" },
      { markup: html.toolbar, id: "tb" },
      { markup: html.tab, id: "p-a-tab" },
    ];
    const rings: Record<string, { width: string; style: string }> = {};
    for (const { markup, id } of cases) {
      await forced(page, markup);
      await focusByKey(page, id);
      rings[id] = await outline(page, `#${id}`);
    }

    const ring = { width: "2px", style: "solid" };
    expect(rings).toEqual({ b: ring, tb: ring, "p-a-tab": ring });
  });

  test("a menu row keeps forge's own ring rather than losing it to outline-none", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    await menuRow(page);
    await focusByKey(page, "row");

    expect(await outline(page, "#row")).toEqual({ width: "2px", style: "solid" });
  });

  for (const [key, name, id] of [
    ["button", "button", "b"],
    ["toolbar", "toolbar button", "tb"],
    ["tab", "tab", "p-a-tab"],
  ] as const) {
    test(`a focused ${name} paints a full-contrast change around itself`, async ({ page, browserName }) => {
      test.skip(browserName === "webkit", NO_FORCED_PALETTE);
      await forced(page, (await composites())[key]);
      await page.locator("#before").focus();
      const unfocused = await surround(page, `#${id}`);
      await focusByKey(page, id);

      expect(strongestChange(unfocused, await surround(page, `#${id}`))).toBeGreaterThan(HALF_CHANNEL_RANGE);
    });
  }

  test("a focused menu row paints a full-contrast change around itself", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    await menuRow(page);
    await page.locator("#before").focus();
    const unfocused = await surround(page, "#row");
    await focusByKey(page, "row");

    expect(strongestChange(unfocused, await surround(page, "#row"))).toBeGreaterThan(HALF_CHANNEL_RANGE);
  });
});

function tabSet(id: string, selected: boolean): Promise<string> {
  return render(
    Tabs({
      children: [
        Tabs.List({ label: "Views", children: Tabs.Tab({ for: id, selected, children: "Alpha" }) }),
        Tabs.Content({ id, selected, children: "A" }),
      ],
    }),
  );
}

async function tabSets(): Promise<string> {
  return `<div style="padding:16px">${await tabSet("p-a", true)}</div><div style="padding:16px">${await tabSet("p-b", false)}</div>`;
}

test.describe("forced colors — a selected tab stays distinguishable from an unselected one", { tag: "@cross-engine" }, () => {
  test("a selected tab draws its bar in CanvasText and an unselected one draws it in Canvas", async ({ page }) => {
    await forced(page, await tabSets());

    const bars = await page.evaluate(() => {
      const bar = (selector: string) => {
        const style = getComputedStyle(document.querySelector(selector) as Element);
        return { width: style.borderBottomWidth, color: style.borderBottomColor };
      };
      return { selected: bar("#p-a-tab"), unselected: bar("#p-b-tab") };
    });
    expect(bars).toEqual({
      selected: { width: "2px", color: await systemColor(page, "CanvasText") },
      unselected: { width: "2px", color: await systemColor(page, "Canvas") },
    });
  });

  test("a selected tab whose panel another has replaced without script draws its bar in Canvas", async ({ page }) => {
    await forced(
      page,
      await render(
        Tabs({
          children: [
            Tabs.List({
              label: "Views",
              children: [Tabs.Tab({ for: "p-a", selected: true, children: "Alpha" }), Tabs.Tab({ for: "p-b", children: "Beta" })],
            }),
            Tabs.Content({ id: "p-a", selected: true, children: "A" }),
            Tabs.Content({ id: "p-b", children: "B" }),
          ],
        }),
      ),
    );

    await page.evaluate(() => document.querySelector("#p-b")?.removeAttribute("hidden"));

    const bar = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector("#p-a-tab") as Element);
      return { width: style.borderBottomWidth, color: style.borderBottomColor };
    });
    expect(bar).toEqual({ width: "2px", color: await systemColor(page, "Canvas") });
  });

  test("a selected tab whose panel another tab's fragment has replaced without script draws its bar in Canvas", async ({ page }) => {
    await forced(
      page,
      await render(
        Tabs({
          children: [
            Tabs.List({
              label: "Views",
              children: [Tabs.Tab({ for: "p-a", selected: true, children: "Alpha" }), Tabs.Tab({ for: "p-b", children: "Beta" })],
            }),
            Tabs.Content({ id: "p-a", selected: true, children: "A" }),
            Tabs.Content({ id: "p-b", children: "B" }),
          ],
        }),
      ),
    );

    await page.locator('[role="tab"][aria-controls="p-b"]').click();

    const bar = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector("#p-a-tab") as Element);
      return { width: style.borderBottomWidth, color: style.borderBottomColor };
    });
    expect(bar).toEqual({ width: "2px", color: await systemColor(page, "Canvas") });
  });

  test("a selected tab paints a full-contrast change against an unselected one", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    await forced(page, await tabSets());

    expect(strongestChange(await surround(page, "#p-a-tab"), await surround(page, "#p-b-tab"))).toBeGreaterThan(HALF_CHANNEL_RANGE);
  });
});

async function checkRows(page: Page): Promise<void> {
  await forced(
    page,
    `<style>#m { inset: 120px auto auto 120px; }</style>${pad(
      await render(
        Menu.Popup({
          label: "View",
          id: "m",
          children: [
            Menu.Item({ id: "above", for: false, children: "Refresh" }),
            Menu.CheckboxItem({ id: "on", for: false, checked: true, children: "Wrap lines" }),
            Menu.CheckboxItem({ id: "off", for: false, children: "Wrap lines" }),
            Menu.Item({ id: "below", for: false, children: "Refresh" }),
          ],
        }),
      ),
    )}`,
  );
  await page.evaluate(async () => {
    document.querySelector<HTMLElement>("#m")?.showPopover();
    await Promise.all(document.getAnimations().map((animation) => animation.finished));
  });
}

async function pressedPair(page: Page): Promise<void> {
  await forced(
    page,
    pad(
      await render(
        Toolbar({
          label: "Formatting",
          children: [
            Toolbar.Button({ id: "on", pressed: true, children: "Bold" }),
            Toolbar.Button({ id: "off", pressed: false, children: "Bold" }),
          ],
        }),
      ),
    ),
  );
}

test.describe("forced colors — a checked menu row and a pressed toolbar item stay distinguishable", { tag: "@cross-engine" }, () => {
  test.use({ reducedMotion: "reduce" });

  test("a checked row draws its tick in the row's own forced color and an unchecked row draws none", async ({ page }) => {
    await checkRows(page);

    const read = await page.evaluate(() => {
      const tick = (selector: string) => {
        const row = document.querySelector(selector) as Element;
        const before = getComputedStyle(row, "::before");
        return {
          bottom: before.borderBottomWidth,
          end: before.borderInlineEndWidth,
          color: before.borderBottomColor,
          text: getComputedStyle(row).color,
        };
      };
      return { on: tick("#on"), off: tick("#off") };
    });

    expect({
      on: { bottom: read.on.bottom, end: read.on.end, sameColor: read.on.color === read.on.text },
      off: { bottom: read.off.bottom, end: read.off.end },
    }).toEqual({ on: { bottom: "2px", end: "2px", sameColor: true }, off: { bottom: "0px", end: "0px" } });
  });

  test("a checked row paints a full-contrast change against an unchecked one of the same label", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", NO_FORCED_PALETTE);
    await checkRows(page);

    expect(strongestChange(await surround(page, "#on"), await surround(page, "#off"))).toBeGreaterThan(HALF_CHANNEL_RANGE);
  });

  test("a pressed toolbar item paints Highlight under HighlightText and an unpressed one does not", async ({ page }) => {
    await pressedPair(page);

    const highlight = await systemColor(page, "Highlight");
    const read = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
      return { onFill: style("#on").backgroundColor, onText: style("#on").color, offFill: style("#off").backgroundColor };
    });

    expect({ onFill: read.onFill, onText: read.onText, offIsHighlight: read.offFill === highlight }).toEqual({
      onFill: highlight,
      onText: await systemColor(page, "HighlightText"),
      offIsHighlight: false,
    });
  });

  test("a focused pressed toolbar item is outlined in CanvasText outside its Highlight fill", async ({ page }) => {
    await pressedPair(page);
    await focusByKey(page, "on");

    const read = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector("#on") as Element);
      return { width: style.outlineWidth, style: style.outlineStyle, color: style.outlineColor, offset: style.outlineOffset };
    });

    expect(read).toEqual({ width: "2px", style: "solid", color: await systemColor(page, "CanvasText"), offset: "2px" });
  });

  test("a pressed toolbar item opts out of forced color adjustment and an unpressed one keeps it", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", "WebKit does not implement forced-color-adjust, so it computes no value to read");
    await pressedPair(page);

    expect(
      await page.evaluate(() => ({
        on: getComputedStyle(document.querySelector("#on") as Element).forcedColorAdjust,
        off: getComputedStyle(document.querySelector("#off") as Element).forcedColorAdjust,
      })),
    ).toEqual({ on: "none", off: "auto" });
  });
});

test.describe("forced colors — a value bar shows how full it is", { tag: "@cross-engine" }, () => {
  for (const [name, bar] of [
    ["Progress", () => render(Progress({ id: "bar", label: "Upload", value: 50, max: 100 }))],
    ["Meter.Track", () => render(Meter.Track({ id: "bar", "aria-label": "Disk", value: 0.5 }))],
  ] as const) {
    test(`${name} paints its filled half in Highlight against a Canvas rest`, async ({ page }) => {
      await forced(page, `<div style="width:200px;padding:16px">${await bar()}</div>`);

      const box = await page.locator("#bar").boundingBox();
      if (box === null) throw new Error("#bar has no box");
      const pixels = await screenshotPixels(page, box);
      const at = (fraction: number) => pixelAt(pixels, Math.round(pixels.width * fraction), Math.floor(pixels.height / 2));

      expect({ filled: at(0.25), rest: at(0.75) }).toEqual({ filled: await paintedRgb(page, "Highlight"), rest: await paintedRgb(page, "Canvas") });
      expect(at(0.25)).not.toBe(at(0.75));
    });
  }
});
