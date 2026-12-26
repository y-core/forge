import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { render } from "../../testing/render";
import { mount, paintedHex, SECURE_ORIGIN, withCompiledCss } from "../client/browser.fixture";
import { computeContrastRatio } from "../contracts/theme/color";
import { CRITERION } from "../contracts/theme/contrast-pairs";
import { APPEARANCES, TONES } from "../contracts/vocabulary";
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

interface Paint {
  state: string | null;
  bg: string;
  fg: string;
  border: string;
  mark: string;
  size: string;
}

function readPaint(page: Page, selector: string): Promise<Paint> {
  return page.evaluate((target) => {
    const button = document.querySelector(target) as HTMLElement;
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    return {
      state: button.getAttribute("data-state"),
      bg: style.backgroundColor,
      fg: style.color,
      border: style.borderTopColor,
      mark: getComputedStyle(button, "::after").clipPath,
      size: `${box.width}x${box.height}`,
    };
  }, selector);
}

test.describe("CopyButton — the shown outcome", { tag: "@cross-engine" }, () => {
  // Reduced motion drops the button's color transition, so a read never lands mid-fade.
  test.use({ reducedMotion: "reduce" });

  test("a press under the pointer recolors and marks the button by outcome, keeping its size and name, then clears", async ({ page }) => {
    const html = await render([Announcer({}), CopyButton({ value: "K", id: "copy", children: "Copy key" })]);
    await mount(page, await withCompiledCss(`<main>${html}</main>`), { expose: EXPOSE, origin: SECURE_ORIGIN });
    await page.evaluate(() => {
      const outcomes = [() => Promise.resolve(), () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"))];
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => outcomes.shift()?.() } });
      window.forgeResume.resume();
    });
    const button = page.getByRole("button", { name: "Copy key", exact: true });
    await button.hover();
    const rest = await readPaint(page, "#copy");

    await button.click();
    await expect(page.locator("#copy[data-state='copied']")).toHaveAccessibleName("Copy key");
    const copied = await readPaint(page, "#copy");
    await button.click();
    await expect(page.locator("#copy[data-state='failed']")).toHaveAccessibleName("Copy key");
    const failed = await readPaint(page, "#copy");

    for (const key of ["bg", "fg", "border", "mark"] as const) {
      expect(new Set([rest[key], copied[key], failed[key]]).size, key).toBe(3);
    }
    expect([copied.size, failed.size]).toEqual([rest.size, rest.size]);
    await expect(button).not.toHaveAttribute("data-state");
    expect(await readPaint(page, "#copy")).toEqual(rest);
  });

  test("forced colors keep the mark painted against the button", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const html = await render(CopyButton({ value: "K", id: "copy", "data-state": "copied" }));
    await mount(page, await withCompiledCss(html));

    const read = await page.evaluate(() => {
      const button = document.querySelector("#copy") as HTMLElement;
      return { button: getComputedStyle(button).backgroundColor, mark: getComputedStyle(button, "::after").backgroundColor };
    });
    // `paintedHex` reads through an element whose own color would be forced too.
    await page.emulateMedia({ forcedColors: "none" });

    expect(computeContrastRatio(await paintedHex(page, read.mark), await paintedHex(page, read.button))).toBeGreaterThanOrEqual(
      CRITERION["1.4.11"].floor,
    );
  });

  for (const dark of [false, true]) {
    test(`both outcomes clear the 1.4.3 floor on every tone and appearance while hovered, and their mark the 1.4.11 floor on the page, in ${dark ? "dark" : "light"}`, async ({
      page,
    }) => {
      const buttons = TONES.flatMap((tone) => APPEARANCES.map((appearance) => ({ id: `${appearance}-${tone}`, tone, appearance })));
      const html = (await Promise.all(buttons.map((props) => render(CopyButton({ ...props, value: "K" }))))).join("");
      await mount(page, await withCompiledCss(`<main class="bg-background">${html}</main>`));
      if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
      const expected = {
        copied: await paintedHex(page, "var(--status-success-subtle)"),
        failed: await paintedHex(page, "var(--status-danger-subtle)"),
      };

      // A circular button's mark overlaps its edge, so it is seen against the page too.
      const surface = await paintedHex(page, "var(--background)");

      const failing: string[] = [];
      for (const { id } of buttons) {
        await page.hover(`#${id}`);
        for (const state of ["copied", "failed"] as const) {
          await page.evaluate((args) => document.getElementById(args.id)?.setAttribute("data-state", args.state), { id, state });
          const paint = await readPaint(page, `#${id}`);
          const bg = await paintedHex(page, paint.bg);
          const mark = await page.evaluate((target) => getComputedStyle(document.getElementById(target) as Element, "::after").backgroundColor, id);
          const ratio = computeContrastRatio(await paintedHex(page, paint.fg), bg);
          const onPage = computeContrastRatio(await paintedHex(page, mark), surface);
          if (bg !== expected[state] || ratio < CRITERION["1.4.3"].floor || onPage < CRITERION["1.4.11"].floor)
            failing.push(`${id} ${state}: ${bg}, text ${ratio.toFixed(2)}, mark on page ${onPage.toFixed(2)}`);
        }
      }

      expect(failing).toEqual([]);
    });
  }
});
