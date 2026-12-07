import { expect, test } from "@playwright/test";

import { mount } from "../client/browser.fixture";

declare global {
  interface Window {
    forgeState: typeof import("./state-attrs");
  }
}

const EXPOSE = { expose: { forgeState: "./ui/contracts/state-attrs" } };

const STYLES = `
  <style>
    [data-pressed] { --matched: pressed; }
    [data-checked] { --matched: checked; }
    [data-orientation="vertical"] { --axis: vertical; }
  </style>
`;

test("a presence selector matches an empty-valued state attribute", { tag: "@cross-engine" }, async ({ page }) => {
  await mount(page, `${STYLES}<div id="panel" data-checked=""></div>`, EXPOSE);

  const value = await page.evaluate(() => {
    const el = document.querySelector("#panel");
    return el ? getComputedStyle(el).getPropertyValue("--matched").trim() : null;
  });

  expect(value).toBe("checked");
});

test("applyStateToElement moves a live element between states and the selectors follow", { tag: "@cross-engine" }, async ({ page }) => {
  await mount(page, `${STYLES}<div id="panel"></div>`, EXPOSE);

  const timeline = await page.evaluate(() => {
    const el = document.querySelector("#panel");
    if (!el) return [];
    const read = () => getComputedStyle(el).getPropertyValue("--matched").trim();
    const seen: string[] = [];
    window.forgeState.applyStateToElement(el, { pressed: true });
    seen.push(read());
    window.forgeState.applyStateToElement(el, { pressed: false });
    seen.push(read());
    return seen;
  });

  expect(timeline).toEqual(["pressed", ""]);
});

test("applyStateToElement leaves attributes owned by keys it was not given", { tag: "@cross-engine" }, async ({ page }) => {
  await mount(page, `${STYLES}<div id="panel"></div>`, EXPOSE);

  const result = await page.evaluate(() => {
    const el = document.querySelector("#panel");
    if (!el) return null;
    window.forgeState.applyStateToElement(el, { orientation: "vertical", pressed: true });
    window.forgeState.applyStateToElement(el, { pressed: false });
    return {
      axis: getComputedStyle(el).getPropertyValue("--axis").trim(),
      attributes: [...el.attributes].map((attribute) => attribute.name).sort(),
    };
  });

  expect(result).toEqual({ axis: "vertical", attributes: ["data-orientation", "id"] });
});

test("the SSR builder and the client mutator agree on every declared state", async ({ page }) => {
  await mount(page, '<div id="panel"></div>', EXPOSE);

  const agreement = await page.evaluate(() => {
    const state = {
      pressed: true,
      checked: true,
      selected: true,
      disabled: true,
      invalid: true,
      orientation: "vertical",
      side: "top",
      align: "end",
    } as const;
    const el = document.querySelector("#panel");
    if (!el) return null;
    window.forgeState.applyStateToElement(el, state);
    const fromDom: Record<string, string> = {};
    for (const attribute of el.attributes) {
      if (attribute.name.startsWith("data-")) fromDom[attribute.name] = attribute.value;
    }
    return { fromDom, fromBuilder: window.forgeState.createStateAttrs(state) };
  });

  expect(agreement?.fromDom).toEqual(agreement?.fromBuilder ?? {});
});
