import { expect, test } from "@playwright/test";

import { render } from "../../testing/render";
import { mount } from "../../ui/client/browser.fixture";
import { jsx } from "../jsx/jsx-runtime";
import { createFormSubmitAttrs } from "./htmx-patterns";

declare global {
  interface Window {
    forgeHtmx: typeof import("../../ui/client/htmx");
    htmxDone: Promise<void>;
  }
}

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx" } };

function markup(disable?: string): Promise<string> {
  return render([
    jsx("form", {
      ...createFormSubmitAttrs({ post: "/subscribe", target: "#result", ...(disable === undefined ? {} : { disable }) }),
      children: [
        jsx("input", { name: "email", value: "a@example.org" }),
        jsx("button", { type: "submit", id: "subscribe", children: "Subscribe" }),
      ],
    }),
    jsx("div", { id: "result" }),
  ]);
}

test.describe("createFormSubmitAttrs", () => {
  test("sends one POST when the submit button is double-clicked", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);
    let posts = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("http://forge.test/subscribe", async (route) => {
      posts++;
      await held;
      await route.fulfill({ contentType: "text/html", body: "<p id='done'>Subscribed</p>" });
    });
    await page.evaluate(() => {
      window.forgeHtmx.htmx.process(document.body);
      window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:after:swap", () => resolve(), { once: true }));
    });

    await page.dblclick("#subscribe");
    await expect.poll(() => posts).toBe(1);
    release();
    await page.evaluate(() => window.htmxDone);
    await page.waitForTimeout(200);

    expect(posts).toBe(1);
  });

  test("disables the submit button while inflight when disable names it", async ({ page }) => {
    await mount(page, await markup("find [type=submit]"), EXPOSE);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("http://forge.test/subscribe", async (route) => {
      await held;
      await route.fulfill({ contentType: "text/html", body: "<p id='done'>Subscribed</p>" });
    });
    await page.evaluate(() => {
      window.forgeHtmx.htmx.process(document.body);
      window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:after:swap", () => resolve(), { once: true }));
    });

    await page.click("#subscribe");
    await expect(page.locator("#subscribe")).toBeDisabled();
    release();
    await page.evaluate(() => window.htmxDone);
    await expect(page.locator("#subscribe")).toBeEnabled();
  });
});
