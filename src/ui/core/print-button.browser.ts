import { expect, test } from "@playwright/test";

import { render } from "../../testing/render";
import { mount, withCompiledCss } from "../client/browser.fixture";
import { PrintButton } from "./print-button";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
    printed: number;
  }
}

const EXPOSE = { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" };

test("pressing PrintButton calls window.print", async ({ page }) => {
  await mount(page, `<main>${await render(PrintButton({}))}</main>`, { expose: EXPOSE });
  await page.evaluate(() => {
    window.printed = 0;
    window.print = () => {
      window.printed += 1;
    };
    window.forgeResume.resume();
  });

  await page.getByRole("button", { name: "Print" }).click();

  expect(await page.evaluate(() => window.printed)).toBe(1);
});

test("PrintButton shows on screen and is left off the printed page", { tag: "@cross-engine" }, async ({ page }) => {
  await mount(page, await withCompiledCss(`<main>${await render(PrintButton({}))}</main>`));
  const button = page.locator("[data-slot~='print-button']");
  const display = () => button.evaluate((el) => getComputedStyle(el).display);

  const screen = await display();
  await page.emulateMedia({ media: "print" });

  expect({ screen, print: await display() }).toEqual({ screen: "inline-flex", print: "none" });
});
