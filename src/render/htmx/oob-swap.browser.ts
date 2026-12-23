import { expect, test } from "@playwright/test";

import { render } from "../../testing/render";
import { mount } from "../../ui/client/browser.fixture";
import { FlashOob } from "../../ui/server/flash";
import { jsx } from "../jsx/jsx-runtime";
import { createHxAttrs } from "./htmx-attrs";
import { createOobAppendAttrs, createOobSwapAttrs } from "./htmx-patterns";

declare global {
  interface Window {
    forgeHtmx: typeof import("../../ui/client/htmx");
    htmxDone: Promise<void>;
  }
}

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx" } };

function list(id: string, last: string): unknown {
  return jsx("ul", { id, children: [jsx("li", { children: "first" }), jsx("li", { "data-key": last, children: "last" })] });
}

test("an out-of-band fragment reaches a target its selector names past a colon, through every helper", async ({ page }) => {
  const markup = await render([
    jsx("button", { type: "button", id: "go", ...createHxAttrs({ get: "/rows", target: "#main" }), children: "Go" }),
    jsx("div", { id: "main" }),
    list("appended", "a"),
    list("replaced", "a:b"),
    list("notifications", "b"),
    jsx("div", { id: "user:42" }),
  ]);
  const response = await render([
    jsx("p", { id: "done", children: "Done" }),
    jsx("div", { ...createOobAppendAttrs("#appended>li:last-child"), children: jsx("b", { children: "more" }) }),
    jsx("ul", { ...createOobAppendAttrs("#notifications"), children: jsx("li", { children: "New message" }) }),
    jsx("li", { ...createOobSwapAttrs({ selector: '#replaced>[data-key="a:b"]' }), children: "swapped" }),
    FlashOob({ messages: [{ type: "info", text: "Saved" }], selector: "#user\\:42" }),
  ]);
  await mount(page, markup, EXPOSE);
  await page.route("http://forge.test/rows", (route) => route.fulfill({ contentType: "text/html", body: response }));
  await page.evaluate(() => {
    window.forgeHtmx.htmx.process(document.body);
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:after:swap", () => resolve(), { once: true }));
  });

  await page.click("#go");
  await page.evaluate(() => window.htmxDone);

  await expect(page.locator("#main #done")).toHaveText("Done");
  await expect(page.locator("#appended > li:last-child > b")).toHaveText("more");
  await expect(page.locator("#replaced > li")).toHaveText(["first", "swapped"]);
  await expect(page.locator("#notifications > *")).toHaveText(["first", "last", "New message"]);
  await expect(page.locator("#notifications > li")).toHaveCount(3);
  await expect(page.locator('[id="user:42"]')).toContainText("Saved");
});
