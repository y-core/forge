import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { render } from "../../testing/render";
import { mount } from "../client/browser.fixture";
import { Tooltip } from "./tooltip";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
  }
}

const EXPOSE = { expose: { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" } };
const CSS = ["./ui/assets/css/forge-ui.css"];

const renderMarkup = (trigger: Partial<Parameters<typeof Tooltip.Trigger>[0]> = {}) =>
  // Wide and tall, and far from the trigger, so the pointer has real distance to cross — a tooltip
  // abutting its trigger would pass by accident.
  render(
    Tooltip({
      children: [
        Tooltip.Trigger({ for: "tip", children: "Help", ...trigger }),
        Tooltip.Content({ id: "tip", side: "bottom", children: "A long explanation the user may want to select and copy." }),
      ],
    }),
  );

function isOpen(page: Page): Promise<boolean | undefined> {
  return page.evaluate(() => document.querySelector("#tip")?.matches(":popover-open"));
}

test.describe("Tooltip — WCAG 2.1 SC 1.4.13 Hoverable", { tag: "@cross-engine" }, () => {
  test("stays open while the pointer travels from the trigger onto the tooltip", async ({ page }) => {
    await mount(page, await renderMarkup(), { ...EXPOSE, css: CSS });
    await page.evaluate(() => window.forgeResume.resume());

    await page.hover("[data-slot~='tooltip-trigger']");
    await expect.poll(() => isOpen(page)).toBe(true);

    await page.hover("#tip");
    // Well past the 100 ms hide delay the leave from the trigger armed.
    await page.waitForTimeout(400);

    expect(await isOpen(page)).toBe(true);
  });

  test("still closes when the pointer leaves both the trigger and the tooltip", async ({ page }) => {
    await mount(page, await renderMarkup(), { ...EXPOSE, css: CSS });
    await page.evaluate(() => window.forgeResume.resume());

    await page.hover("[data-slot~='tooltip-trigger']");
    await expect.poll(() => isOpen(page)).toBe(true);

    await page.mouse.move(5, 5);
    await expect.poll(() => isOpen(page)).toBe(false);
  });

  test("marks itself mounted, which is what retires the CSS-only fallback", async ({ page }) => {
    await mount(page, await renderMarkup(), { ...EXPOSE, css: CSS });
    await page.evaluate(() => window.forgeResume.resume());

    expect(await page.evaluate(() => document.querySelector("[data-slot~='tooltip']")?.hasAttribute("data-tooltip-mounted"))).toBe(true);
  });
});

// `mount`'s `css` option goes through `page.addStyleTag`, which is itself script — unusable in the
// very mode these tests cover, so the rules are inlined.
const inlineCss = readFileSync(fileURLToPath(new URL("../assets/css/forge-ui.css", import.meta.url)), "utf-8");

async function mountWithoutScript(page: Page, trigger: Partial<Parameters<typeof Tooltip.Trigger>[0]>): Promise<void> {
  await mount(page, `<style>${inlineCss}</style>${await renderMarkup(trigger)}`);
}

const FALLBACK_TRIGGERS: ReadonlyArray<{ name: string; trigger: Partial<Parameters<typeof Tooltip.Trigger>[0]> }> = [
  { name: "description kind", trigger: {} },
  { name: "label kind", trigger: { kind: "label" } },
  { name: "an aria-disabled trigger", trigger: { disabled: true } },
];

test.describe("Tooltip — with scripting off", { tag: "@cross-engine" }, () => {
  test.use({ javaScriptEnabled: false });

  for (const { name, trigger } of FALLBACK_TRIGGERS) {
    test(`${name}: the content is display:none until the trigger is hovered, then legible`, async ({ page }) => {
      await mountWithoutScript(page, trigger);

      const content = page.locator("#tip");
      await expect(content).toBeHidden();

      await page.hover("[data-slot~='tooltip-trigger']", { force: true });
      await expect(content).toBeVisible();
      await expect(content).toHaveCSS("opacity", "1");
      await expect(content).toHaveText("A long explanation the user may want to select and copy.");
    });

    test(`${name}: keyboard focus on the trigger reveals it too`, async ({ page }) => {
      await mountWithoutScript(page, trigger);

      await page.locator("[data-slot~='tooltip-trigger']").focus();

      await expect(page.locator("#tip")).toBeVisible();
      await expect(page.locator("#tip")).toHaveCSS("opacity", "1");
    });
  }
});
