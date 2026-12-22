import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { render } from "../../testing/render";
import { compiledCss, mount, paintedRgb, pixelAt, renderedClasses, screenshotPixels } from "../client/browser.fixture";
import { Slider } from "./slider";

const SLIDER = "[data-slot~='slider']";

async function markup(html: string): Promise<string> {
  return `<style>body { background: rgb(255, 255, 255) }</style><style>${await compiledCss(renderedClasses(html))}</style>
    <div style="padding: 20px; width: 320px">${html}</div>`;
}

type Thickness = "vertical" | "horizontal";

async function measureTrack(page: Page, thickness: Thickness): Promise<number> {
  const trackPixel = await paintedRgb(page, "var(--track)");
  const rect = await page.evaluate((selector) => {
    const { left, top, right, bottom } = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
    return { left, top, right, bottom };
  }, SLIDER);
  const clip = {
    x: Math.floor(rect.left),
    y: Math.floor(rect.top),
    width: Math.ceil(rect.right) - Math.floor(rect.left),
    height: Math.ceil(rect.bottom) - Math.floor(rect.top),
  };
  const pixels = await screenshotPixels(page, clip);
  const isTrack = (x: number, y: number) =>
    pixelAt(pixels, Math.round((x - clip.x) * pixels.scale), Math.round((y - clip.y) * pixels.scale)) === trackPixel;

  const acrossVertically = thickness === "vertical";
  const [lengthFrom, lengthTo] = acrossVertically ? [rect.left, rect.right] : [rect.top, rect.bottom];
  const [thickFrom, thickTo] = acrossVertically ? [rect.top, rect.bottom] : [rect.left, rect.right];

  let longest = 0;
  for (let along = lengthFrom; along < lengthTo; along++) {
    let run = 0;
    for (let across = thickFrom; across < thickTo; across++) {
      const hit = acrossVertically ? isTrack(along, across) : isTrack(across, along);
      run = hit ? run + 1 : 0;
      if (run > longest) longest = run;
    }
  }
  return longest;
}

test("the track is the same thickness horizontal and vertical", { tag: "@cross-engine" }, async ({ page }) => {
  await mount(page, await markup(await render(Slider({ min: 0, max: 10, value: 0 }))));
  const horizontal = await measureTrack(page, "vertical");

  await mount(page, await markup(await render(Slider({ min: 0, max: 10, value: 0, orientation: "vertical" }))));
  const vertical = await measureTrack(page, "horizontal");

  expect(horizontal).toBe(8);
  expect(vertical).toBe(8);
  expect(vertical).toBe(horizontal);
});
