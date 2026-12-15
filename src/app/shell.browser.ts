import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { RequestContext } from "@remix-run/fetch-router";

import { jsx } from "../render/jsx/jsx-runtime";
import { compiledCss, mount, renderedClasses } from "../ui/client/browser.fixture";
import { THEME_ATTR } from "../ui/contracts/theme-toggle-contract";
import { createPageShell, renderShell, shellCtx } from "./shell";
import type { ShellDocument } from "./types";

const SLOT = { mount: "app", page: "home", meta: { title: "Home" } };

async function mountShell(page: Page, shell: ShellDocument, root: Record<string, string> = {}): Promise<void> {
  const c = new RequestContext(new Request("http://localhost/"));
  shellCtx.set(c, createPageShell(shell));
  const html = await (await renderShell(c, jsx("p", { id: "probe", class: "dark:font-bold" }), SLOT)).text();
  await mount(page, html.replace("</head>", `<style>${await compiledCss(renderedClasses(html))}</style></head>`));
  await page.evaluate((attrs) => {
    for (const [name, value] of Object.entries(attrs)) document.documentElement.setAttribute(name, value);
  }, root);
}

function painted(page: Page): Promise<{ scheme: string; weight: string }> {
  return page.evaluate(() => ({
    scheme: getComputedStyle(document.documentElement).colorScheme,
    weight: getComputedStyle(document.getElementById("probe") as Element).fontWeight,
  }));
}

const DARK = { scheme: "dark", weight: "700" };
const LIGHT = { scheme: "light", weight: "400" };

test.describe("createPageShell colorScheme — the page follows the OS with no theme script", { tag: "@cross-engine" }, () => {
  test("a `system` page under a dark OS preference computes color-scheme dark and applies a dark: utility", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await mountShell(page, { colorScheme: "system" });
    expect(await painted(page)).toEqual(DARK);
  });

  test("a `system` page under a light OS preference stays light", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await mountShell(page, { colorScheme: "system" });
    expect(await painted(page)).toEqual(LIGHT);
  });

  test("a `light` page stays light under a dark OS preference", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await mountShell(page, { colorScheme: "light" });
    expect(await painted(page)).toEqual(LIGHT);
  });

  test("a root whose stored preference is `light` stays light under a dark OS preference", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await mountShell(page, { colorScheme: "system" }, { [THEME_ATTR]: "light" });
    expect(await painted(page)).toEqual(LIGHT);
  });
});
