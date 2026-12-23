import { expect, test } from "@playwright/test";

import { createElement } from "../../render/jsx/element";
import { render } from "../../testing/render";
import { mount } from "../client/browser.fixture";
import { Textarea } from "./textarea";

test("a value that starts with a newline is the value the browser reads back", async ({ page }) => {
  for (const value of ["\n  indented\nx", "\n\nfoo", "foo\n"]) {
    await mount(page, await render(createElement(Textarea, { value })));
    expect(await page.locator("textarea").inputValue()).toBe(value);
  }
});
