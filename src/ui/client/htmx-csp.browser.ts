import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { bundleModules } from "./browser.fixture";

declare global {
  interface Window {
    forgeHtmx: typeof import("./htmx");
    styleViolations: string[];
  }
}

const ORIGIN = "http://forge.test";

const INDEX = `<!doctype html><html><head><script src="/bundle.js"></script></head>
<body>
<button id="swap" hx-get="/panel" hx-target="#out">Swap</button>
<button id="morph" hx-get="/panel" hx-target="#out" hx-swap="innerMorph">Morph</button>
<button id="styled" hx-get="/styled" hx-target="#out">Styled</button>
<button id="template" hx-get="/template" hx-target="#sink">Template</button>
<button id="boxes" hx-get="/boxes" hx-target="#sink">Boxes</button>
<div id="sink"></div>
<div id="box-a" class="box"><p id="a">a</p></div>
<div id="box-b" class="box"><p id="b">b</p></div>
<div id="out"><div id="panel" hx-get="/before">Panel</div></div>
</body></html>`;

const PANEL = `<div id="panel" hx-get="/after">Panel</div>`;

const FRAGMENTS: Readonly<Record<string, string>> = {
  "/panel": PANEL,
  "/styled": `<div id="panel" hx-get="/after" style="height: 9px">Panel</div>`,
  "/template": `<template hx-swap-oob="innerHTML:#out">${PANEL}</template>`,
  "/boxes": `<template hx-swap-oob="innerHTML:.box"><p id="a">a</p><p id="b">b</p></template>`,
};

async function openSite(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.styleViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => window.styleViolations.push(event.violatedDirective));
  });
  const bundle = await bundleModules({ forgeHtmx: "./ui/client/htmx" });
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/bundle.js") return route.fulfill({ contentType: "text/javascript", body: bundle });
    const fragment = FRAGMENTS[path];
    if (fragment !== undefined) return route.fulfill({ contentType: "text/html", body: fragment });
    return route.fulfill({ contentType: "text/html", headers: { "Content-Security-Policy": "style-src 'self'" }, body: INDEX });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => "forgeHtmx" in window);
}

async function swapSizedPanel(page: Page, selector: string): Promise<void> {
  await page.locator("#panel").evaluate((panel: HTMLElement) => (panel.style.width = "120px"));
  await page.evaluate(() => {
    (window as unknown as { settled: Promise<void> }).settled = new Promise((resolve) =>
      document.addEventListener("htmx:after:settle", () => resolve(), { once: true }),
    );
  });
  await page.click(selector);
  await page.evaluate(() => (window as unknown as { settled: Promise<void> }).settled);
}

const panelWidth = (page: Page): Promise<string> => page.locator("#panel").evaluate((panel: HTMLElement) => panel.style.width);

test.describe("htmx swaps under a style-src CSP", () => {
  test("settles an innerHTML swap over a CSSOM-sized element without a violation", async ({ page }) => {
    await openSite(page);

    await swapSizedPanel(page, "#swap");
    await swapSizedPanel(page, "#swap");

    expect(await page.evaluate(() => window.styleViolations)).toEqual([]);
  });

  test("leaves no style of the outgoing element on the one an innerHTML swap puts in its place", async ({ page }) => {
    await openSite(page);

    await swapSizedPanel(page, "#swap");

    await expect(page.locator("#panel")).toHaveAttribute("hx-get", "/after");
    await expect(page.locator("#panel")).not.toHaveAttribute("style");
  });

  test("leaves no style and no violation where an out-of-band template replaces a CSSOM-sized element", async ({ page }) => {
    await openSite(page);

    await swapSizedPanel(page, "#template");

    await expect(page.locator("#panel")).toHaveAttribute("hx-get", "/after");
    await expect(page.locator("#panel")).not.toHaveAttribute("style");
    expect(await page.evaluate(() => window.styleViolations)).toEqual([]);
  });

  test("keeps the style attribute the response gives an element", async ({ page }) => {
    await openSite(page);

    await page.click("#styled");

    await expect(page.locator("#panel")).toHaveAttribute("hx-get", "/after");
    await expect(page.locator("#panel")).toHaveAttribute("style", "height: 9px");
  });

  test("skips the settle for the target that pairs a styled element, and not for its sibling target", async ({ page }) => {
    await openSite(page);
    await page.locator("#a").evaluate((el) => el.style.setProperty("width", "120px"));
    await page.evaluate(() => {
      (window as unknown as { settles: Promise<Record<string, number>> }).settles = new Promise((resolve) => {
        const counts: Record<string, number> = {};
        document.addEventListener("htmx:before:settle", (event) => {
          const { task, settleTasks } = (event as CustomEvent<{ task: { target: Element }; settleTasks: unknown[] }>).detail;
          counts[task.target.id] = settleTasks.length;
          if (Object.keys(counts).length === 2) resolve(counts);
        });
      });
    });

    await page.click("#boxes");

    const settles = await page.evaluate(() => (window as unknown as { settles: Promise<Record<string, number>> }).settles);
    expect(settles).toEqual({ "box-a": 0, "box-b": 1 });
  });

  test("still settles a class change on an element no style is set on", async ({ page }) => {
    await openSite(page);
    await page.locator("#panel").evaluate((panel) => panel.classList.add("before"));
    await page.evaluate(() => {
      (window as unknown as { settling: Promise<string> }).settling = new Promise((resolve) =>
        document.addEventListener("htmx:before:settle", () => resolve(document.querySelector("#panel")?.className ?? ""), { once: true }),
      );
    });

    await page.click("#swap");

    expect(await page.evaluate(() => (window as unknown as { settling: Promise<string> }).settling)).toBe("before");
    await expect(page.locator("#panel")).not.toHaveClass(/before/);
  });

  test("morphs a CSSOM-sized element without a violation and keeps its width", async ({ page }) => {
    await openSite(page);

    await swapSizedPanel(page, "#morph");

    expect(await page.evaluate(() => window.styleViolations)).toEqual([]);
    expect(await panelWidth(page)).toBe("120px");
  });

  test("still morphs a changed hx- attribute onto the element", async ({ page }) => {
    await openSite(page);

    await swapSizedPanel(page, "#morph");

    await expect(page.locator("#panel")).toHaveAttribute("hx-get", "/after");
  });
});
