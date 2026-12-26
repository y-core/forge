import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import {
  PASSKEY,
  PASSKEY_MODE_ATTR,
  PASSKEY_OPTIONS_PATH_ATTR,
  PASSKEY_OPTIONS_TOKEN_ATTR,
  PASSKEY_SCOPE,
  PASSKEY_VERIFY_PATH_ATTR,
  PASSKEY_VERIFY_TOKEN_ATTR,
} from "../../auth/passkey-contract";
import { jsx } from "../../render/jsx/jsx-runtime";
import type { JSXNode } from "../../render/jsx/types";
import { render } from "../../testing/render";
import { Navbar } from "../chrome/navbar";
import { TURNSTILE } from "../contracts/turnstile-contract";
import { createIcon } from "../core/icon";
import { NumberField } from "../core/number-field";
import { OtpInput } from "../core/otp-input";
import { Tabs } from "../core/tabs";
import { Toolbar } from "../core/toolbar";
import { Tooltip } from "../core/tooltip";
import { Turnstile } from "../core/turnstile";
import { compiledCss, mount, renderedClasses, SECURE_ORIGIN } from "./browser.fixture";

declare global {
  interface Window {
    forgeHtmx: typeof import("./htmx");
    forgeResume: typeof import("./resume");
    forgeSignal: typeof import("./signal");
    swapLog: string[];
  }
}

const EXPOSE = {
  expose: {
    forgeHtmx: "./ui/client/htmx",
    forgeResume: "./ui/client/resume",
    forgeSignal: "./ui/client/signal",
    forgeChromeClient: "./ui/chrome/client",
    forgeAuthClient: "./auth/client/scopes",
  },
};

const icon = createIcon("/sprite.svg", {
  "icon-chevron-down": "0 0 16 16",
  "icon-hamburger": "0 0 22 22",
  "icon-close": "0 0 22 22",
  "icon-panel-open": "0 0 24 24",
  "icon-panel-close": "0 0 24 24",
});

async function mountLive(page: Page, html: string, options: { readonly origin?: string } = {}): Promise<void> {
  await mount(page, html, { ...EXPOSE, ...options });
  await page.evaluate(() => {
    window.forgeHtmx.htmx.process(document.body);
    window.forgeResume.resume();
  });
}

async function swapOuter(page: Page, target: string, content: string): Promise<void> {
  await page.route("**/part", (route) => route.fulfill({ contentType: "text/html", body: content }));
  await page.evaluate(async (selector) => {
    const outgoing = document.querySelector(selector);
    const swapped = new Promise<void>((resolve) => document.addEventListener("htmx:finally:swap", () => resolve(), { once: true }));
    await window.forgeHtmx.htmx.ajax("GET", "/part", { target: selector, swap: "outerHTML" });
    await swapped;
    if (outgoing === null || outgoing.isConnected) throw new Error(`the swap left the element at ${selector} in place`);
  }, target);
}

const markup = (node: JSXNode) => render(jsx("div", { children: node }));

const isTipOpen = (page: Page) => page.evaluate(() => document.querySelector("#tip")?.matches(":popover-open") ?? false);

test.describe("a swap that replaces only an element inside a mounted control", { tag: "@cross-engine" }, () => {
  const trigger = () => Tooltip.Trigger({ for: "tip", id: "trigger", children: "Save" });
  const content = () => Tooltip.Content({ id: "tip", children: "Save the draft" });

  for (const [part, target, fresh] of [
    ["trigger", "#trigger", trigger],
    ["content", "#tip", content],
  ] as const) {
    test(`a tooltip still opens and closes after its ${part} is replaced`, async ({ page }) => {
      await mountLive(page, await markup(Tooltip({ children: [trigger(), content()] })));

      await swapOuter(page, target, await render(fresh()));

      await page.hover("#trigger");
      await expect.poll(() => isTipOpen(page)).toBe(true);
      await page.mouse.move(600, 500);
      await expect.poll(() => isTipOpen(page)).toBe(false);
    });
  }

  test("a number field steps the input that replaced its own", async ({ page }) => {
    const input = (value: string) => NumberField.Input({ id: "count", name: "count", value, min: "0", max: "20", step: "1" });
    await mountLive(
      page,
      await markup(NumberField({ children: [NumberField.Decrement({ id: "dec" }), input("5"), NumberField.Increment({ id: "inc" })] })),
    );

    await swapOuter(page, "#count", await render(input("10")));
    await page.click("#inc");

    await expect(page.locator("#count")).toHaveValue("11");
  });

  test("an OTP field keeps filtering the input that replaced its own", async ({ page }) => {
    const field = await render(OtpInput({ id: "code", name: "code" }));
    await mountLive(page, field);

    await swapOuter(page, "#code", field.slice(field.indexOf("<input"), field.lastIndexOf("</div>")));
    await page.locator("#code").pressSequentially("12a3");

    await expect(page.locator("#code")).toHaveValue("123");
  });

  const tab = (name: string, selected: boolean) => Tabs.Tab({ for: `p-${name}`, selected, children: name });
  const list = (selected: string) => Tabs.List({ id: "list", label: "Views", children: [tab("a", selected === "a"), tab("b", selected === "b")] });
  const panel = (name: string, selected: boolean) => Tabs.Content({ id: `p-${name}`, selected, children: `Panel ${name}` });
  const TAB_B = "[role='tab'][aria-controls='p-b']";
  const tabs = () => markup(Tabs({ id: "tabs", children: [list("a"), panel("a", true), panel("b", false)] }));

  test("tabs select from the tab list that replaced their own", async ({ page }) => {
    await mountLive(page, await tabs());

    await swapOuter(page, "#list", await render(list("a")));
    await page.click(TAB_B);

    await expect(page.locator("#p-b")).toBeVisible();
    await expect(page.locator("#p-a")).toBeHidden();
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#p-a")).toBeVisible();
  });

  test("tabs open a replaced panel when find-in-page reveals it", async ({ page }) => {
    await mountLive(page, await tabs());

    await swapOuter(page, "#p-b", await render(panel("b", false)));
    await page.evaluate(() => document.querySelector("#p-b")?.dispatchEvent(new Event("beforematch", { bubbles: true })));

    await expect(page.locator(TAB_B)).toHaveAttribute("aria-selected", "true");
  });

  test("tabs open the panel of a replaced tab when find-in-page reveals it", async ({ page }) => {
    await mountLive(page, await tabs());

    await swapOuter(page, TAB_B, await render(tab("b", false)));
    await page.evaluate(() => document.querySelector("#p-b")?.dispatchEvent(new Event("beforematch", { bubbles: true })));

    await expect(page.locator(TAB_B)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#p-b")).toBeVisible();
  });

  test("a toolbar keeps aria-expanded in step with the popover that replaced its own", async ({ page }) => {
    const popover = () => jsx("div", { id: "more", popover: "manual", children: "More" });
    const toolbar = Toolbar({
      label: "Text",
      children: [Toolbar.Button({ id: "open", "aria-controls": "more", "aria-expanded": "false", children: "More" }), popover()],
    });
    await mountLive(page, await markup(toolbar));

    await swapOuter(page, "#more", await render(popover()));
    await page.evaluate(() => document.querySelector<HTMLElement>("#more")?.showPopover());

    await expect(page.locator("#open")).toHaveAttribute("aria-expanded", "true");
  });

  test("a Turnstile widget renders again in the frame that replaced its own", async ({ page }) => {
    const form = jsx("form", { children: Turnstile({ siteKey: "site-key", size: "normal", load: "eager" }) });
    // In the markup, because htmx mounts the widget as the bundle loads, before any later script could install a fake.
    const fake = `<script>
      window.swapLog = [];
      window.turnstile = {
        render: (el) => (window.swapLog.push("render " + el.isConnected), "widget"),
        remove: () => window.swapLog.push("remove"),
        reset() {},
        execute() {},
      };
    </script>`;
    await mountLive(page, fake + (await render(form)));
    const frame = `[data-ref='${TURNSTILE.frame}']`;

    await swapOuter(page, frame, await page.locator(frame).evaluate((el) => el.outerHTML));

    expect(await page.evaluate(() => window.swapLog)).toEqual(["render true", "remove", "render true"]);
  });

  test("sets a scope up once more over the signals it already held, after disposing the first controller", async ({ page }) => {
    await mount(page, `<div data-scope="counter" data-island-state='{"count":1}'><output id="out"></output></div>`, EXPOSE);
    await page.evaluate(() => {
      window.swapLog = [];
      window.forgeResume.registerScope("counter", {
        eager: true,
        setup: ({ root, state, follow }) => {
          const out = root.querySelector<HTMLElement>("#out");
          follow(out);
          window.swapLog.push("setup");
          window.forgeSignal.createEffect(() => {
            if (out) out.textContent = String(state.count?.value);
          });
          return () => window.swapLog.push("disposed");
        },
      });
      window.forgeResume.resume();
      const root = document.querySelector<HTMLElement>("[data-scope='counter']");
      const count = root ? window.forgeResume.resumeScope(root)?.count : undefined;
      if (count) count.value = 7;
      Object.assign(window, { count });
    });

    await swapOuter(page, "#out", `<output id="out"></output>`);

    await expect(page.locator("#out")).toHaveText("7");
    await page.evaluate(() => {
      (window as unknown as { count: { value: number } }).count.value = 8;
    });
    await expect(page.locator("#out")).toHaveText("8");
    expect(await page.evaluate(() => window.swapLog)).toEqual(["setup", "disposed", "setup"]);
  });
});

test.describe("a swap that replaces only a passkey trigger", () => {
  test("a passkey button that replaced its own still starts the ceremony", async ({ page }) => {
    const button = `<button type="button" data-ref="${PASSKEY.trigger}">Add a passkey</button>`;
    await mountLive(
      page,
      `<div data-scope="${PASSKEY_SCOPE}" ${PASSKEY_MODE_ATTR}="registration" ${PASSKEY_OPTIONS_PATH_ATTR}="/options" ${PASSKEY_OPTIONS_TOKEN_ATTR}="a" ${PASSKEY_VERIFY_PATH_ATTR}="/verify" ${PASSKEY_VERIFY_TOKEN_ATTR}="b">${button}</div>`,
      { origin: SECURE_ORIGIN },
    );
    let asked = 0;
    await page.route("**/options", (route) => ((asked += 1), route.fulfill({ status: 500 })));

    await swapOuter(page, `[data-ref='${PASSKEY.trigger}']`, button);
    await page.click(`[data-ref='${PASSKEY.trigger}']`);

    await expect.poll(() => asked).toBe(1);
  });
});

test.describe("a swap inside an open Navbar drawer", { tag: "@cross-engine" }, () => {
  const BAR = "[data-slot~='navbar']";
  const TOGGLE = "[data-slot~='navbar-toggle']";
  const PANEL = "[data-slot~='navbar-backdrop'] + div";

  const isOpen = (page: Page) => page.evaluate((bar) => document.querySelector<HTMLDetailsElement>(bar)?.open ?? null, BAR);
  const isPageInert = (page: Page) => page.evaluate(() => document.getElementById("page")?.inert ?? null);
  const focusedText = (page: Page) => page.evaluate(() => document.activeElement?.textContent?.trim());

  async function openDrawer(page: Page): Promise<void> {
    const config = {
      sections: [
        {
          items: [
            { label: "Home", href: "home" },
            { label: "About", href: "about" },
          ],
        },
      ],
    };
    const html = await render(Navbar({ config, resolveHref: (key: string) => `#${key}`, icon, collapsedAs: "drawer" }));
    await page.setViewportSize({ width: 390, height: 700 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mountLive(page, `<style>${await compiledCss(renderedClasses(html))}</style>${html}<div id="page" style="height: 3000px">page</div>`);
    await page.click(TOGGLE);
    await expect.poll(() => focusedText(page)).toBe("Home");
    expect(await isPageInert(page)).toBe(true);
  }

  const served = (page: Page, selector: string) =>
    page.locator(selector).evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.removeAttribute("open");
      return copy.outerHTML;
    });

  async function expectTrapped(page: Page): Promise<void> {
    await expect.poll(() => isPageInert(page)).toBe(true);
    await page.locator(`${PANEL} a[href]`).last().focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate((toggle) => document.activeElement?.matches(toggle), TOGGLE)).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => isOpen(page)).toBe(false);
    await expect.poll(() => isPageInert(page)).toBe(false);
  }

  async function expectScrolls(page: Page): Promise<void> {
    await page.mouse.move(200, 500);
    const wheelThenScrollY = async () => {
      await page.mouse.wheel(0, 100);
      return page.evaluate(() => window.scrollY);
    };
    await expect.poll(wheelThenScrollY).toBeGreaterThan(0);
  }

  test("gives the page its scroll back when the drawer is replaced, and drives the new one", async ({ page }) => {
    await openDrawer(page);

    await swapOuter(page, BAR, await served(page, BAR));

    expect(await isOpen(page)).toBe(false);
    expect(await isPageInert(page)).toBe(false);
    await expectScrolls(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click(TOGGLE);
    await expect.poll(() => focusedText(page)).toBe("Home");
    await expectTrapped(page);
    await expectScrolls(page);
  });

  test("keeps the drawer open and traps focus in a panel that replaced its own", async ({ page }) => {
    await openDrawer(page);

    await swapOuter(page, PANEL, await served(page, PANEL));

    expect(await isOpen(page)).toBe(true);
    await expectTrapped(page);
    await expectScrolls(page);
  });
});
