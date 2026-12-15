import { expect, test } from "@playwright/test";

import { render } from "../../testing/render";
import { mount, SECURE_ORIGIN } from "../client/browser.fixture";
import { Announcer } from "./announcer";
import { CopyButton } from "./copy-button";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
  }
}

const EXPOSE = { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" };

test("pressing CopyButton puts its text on the clipboard and speaks the copied message in the polite region", async ({ page }) => {
  const html = await render([Announcer({}), CopyButton({ value: "JBSWY3DPEHPK3PXP", copiedMessage: "Key copied", children: "Copy key" })]);
  await mount(page, `<main>${html}</main>`, { expose: EXPOSE, origin: SECURE_ORIGIN });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(SECURE_ORIGIN).origin });
  await page.evaluate(() => window.forgeResume.resume());

  await page.getByRole("button", { name: "Copy key" }).click();

  await expect.poll(() => page.locator("[data-slot~='announcer-polite']").textContent()).toBe("Key copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("JBSWY3DPEHPK3PXP");
});
