import { expect, test } from "@playwright/test";

import { render } from "../../testing/render";
import { mount } from "../client/browser.fixture";
import { Announcer } from "./announcer";
import { DownloadButton } from "./download-button";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
  }
}

const EXPOSE = { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" };

async function readDownload(stream: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  return text + decoder.decode();
}

const CODES = "AAAA-BBBB\nCCCC-DDDD\nÉÉÉÉ-✓✓✓✓\n";

test("pressing DownloadButton saves its exact text under its filename and speaks the started message", async ({ page }) => {
  const html = await render([
    Announcer({}),
    DownloadButton({ value: CODES, filename: "recovery-codes.txt", startedMessage: "Codes downloaded", children: "Download codes" }),
  ]);
  await mount(page, `<main>${html}</main>`, { expose: EXPOSE });
  await page.evaluate(() => window.forgeResume.resume());

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download codes" }).click()]);

  expect({ name: download.suggestedFilename(), text: await readDownload(await download.createReadStream()) }).toEqual({
    name: "recovery-codes.txt",
    text: CODES,
  });
  await expect.poll(() => page.locator("[data-slot~='announcer-polite']").textContent()).toBe("Codes downloaded");
  expect(await page.locator("a[download]").count()).toBe(0);
});
