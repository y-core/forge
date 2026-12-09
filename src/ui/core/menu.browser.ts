import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { jsx } from "../../render/jsx/jsx-runtime";
import type { JSXNode } from "../../render/jsx/types";
import { render } from "../../testing/render";
import { compiledCss, mount, paintedHex, renderedClasses } from "../client/browser.fixture";
import { createScopeAttrs } from "../contracts/scope-attrs";
import { computeContrastRatio } from "../contracts/theme/color";
import { CRITERION } from "../contracts/theme/contrast-pairs";
import { Menu } from "./menu";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
    activations: string[];
    keyClaims: { key: string; prevented: boolean }[];
    triggerClicks: number;
  }
}

const EXPOSE = { expose: { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" } };

interface Row {
  id: string;
  label: string;
  disabled?: boolean;
  keepOpen?: boolean;
}

async function menuMarkup(rows: Row[]): Promise<string> {
  const popup = Menu.Popup({
    triggered: true,
    id: "file-menu",
    children: rows.map((row) =>
      Menu.Item({
        id: row.id,
        for: row.keepOpen ? false : "file-menu",
        ...(row.disabled ? { disabled: true } : {}),
        ...createScopeAttrs({ onClick: "pick" }),
        children: row.label,
      }),
    ),
  });
  const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
  return `<button id="before">before</button>${html}`;
}

async function start(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.activations = [];
    window.forgeResume.registerScope("demo", { on: { pick: (ctx) => window.activations.push(ctx.el.id) } });
    window.forgeResume.resume();
  });
}

async function mountMenu(page: Page, rows: Row[]): Promise<void> {
  const inner = await menuMarkup(rows);
  await mount(page, `<div data-scope="demo">${inner}</div>`, EXPOSE);
  await start(page);
}

function focusedId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.id ?? null);
}

function isOpen(page: Page): Promise<boolean> {
  return page.evaluate(() => document.querySelector("#file-menu")?.matches(":popover-open") ?? false);
}

const ROWS: Row[] = [
  { id: "new", label: "New" },
  { id: "open", label: "Open" },
  { id: "save", label: "Save", disabled: true },
  { id: "quit", label: "Quit" },
];

test.describe("Menu — anatomy", { tag: "@cross-engine" }, () => {
  test("announces the menu and its items with the ARIA menu roles", async ({ page }) => {
    await mountMenu(page, ROWS);

    const roles = await page.evaluate(() => ({
      popup: document.querySelector("#file-menu")?.getAttribute("role"),
      trigger: document.querySelector("[data-slot~='menu-trigger']")?.getAttribute("aria-haspopup"),
      items: [...document.querySelectorAll("[data-slot~='menu-item']")].map((el) => el.getAttribute("role")),
    }));

    expect(roles).toEqual({ popup: "menu", trigger: "menu", items: ["menuitem", "menuitem", "menuitem", "menuitem"] });
  });

  test("carries the closed state before it is ever opened", async ({ page }) => {
    await mountMenu(page, ROWS);

    const state = await page.evaluate(() => {
      const el = document.querySelector("#file-menu");
      return { open: el?.matches(":popover-open") };
    });

    expect(state).toEqual({ open: false });
  });

  test("a closed popup is actually not rendered, not merely marked closed", async ({ page }) => {
    await mountMenu(page, ROWS);

    const closed = await page.evaluate(() => {
      const el = document.querySelector("#file-menu") as HTMLElement;
      return { popoverOpen: el.matches(":popover-open"), display: getComputedStyle(el).display };
    });
    expect(closed.popoverOpen).toBe(false);
    expect(closed.display, "a closed popup still has a display — an author `display` is beating the UA rule").toBe("none");

    await page.click("[data-slot~='menu-trigger']");
    await page.keyboard.press("Escape");
    await expect.poll(() => isOpen(page)).toBe(false);
    const reclosed = await page.evaluate(() => {
      const el = document.querySelector("#file-menu") as HTMLElement;
      return { popoverOpen: el.matches(":popover-open"), display: getComputedStyle(el).display };
    });
    expect(reclosed).toEqual({ popoverOpen: false, display: "none" });
  });

  test("renders checkbox and radio items with their own roles and checked state", async ({ page }) => {
    const html = await render(
      Menu.Popup({
        label: "View options",
        id: "m",
        children: [
          Menu.CheckboxItem({ id: "wrap", checked: true, for: false, children: "Wrap" }),
          Menu.RadioItem({ id: "dark", checked: false, for: false, children: "Dark" }),
        ],
      }),
    );
    await mount(page, html, EXPOSE);

    const items = await page.evaluate(() =>
      [...document.querySelectorAll("#m > *")].map((el) => ({
        role: el.getAttribute("role"),
        aria: el.getAttribute("aria-checked"),
        data: el.hasAttribute("data-checked"),
      })),
    );

    expect(items).toEqual([
      { role: "menuitemcheckbox", aria: "true", data: true },
      { role: "menuitemradio", aria: "false", data: false },
    ]);
  });
});

test.describe("Menu — the platform opens and closes it", { tag: "@cross-engine" }, () => {
  test("the trigger's native command opens the popup and publishes the open state", async ({ page }) => {
    await mountMenu(page, ROWS);

    await page.click("[data-slot~='menu-trigger']");

    expect(await isOpen(page)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.querySelector("#file-menu")?.matches(":popover-open"))).toBe(true);
  });

  test("Escape closes it", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");

    await page.keyboard.press("Escape");

    await expect.poll(() => isOpen(page)).toBe(false);
  });

  test("a click outside light-dismisses it", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");

    await page.click("#before");

    await expect.poll(() => isOpen(page)).toBe(false);
  });
});

test.describe("Menu — keyboard", { tag: "@cross-engine" }, () => {
  test("focuses the first item when it opens", async ({ page }) => {
    await mountMenu(page, ROWS);

    await page.click("[data-slot~='menu-trigger']");

    await expect.poll(() => focusedId(page)).toBe("new");
  });

  test("arrow keys navigate and skip a disabled item", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("open");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("quit");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("new");
  });

  test("ArrowUp walks back up the rows and wraps to the last", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("quit");
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("open");
  });

  test("leaves exactly one row a tab stop while the menu is open", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    const stops = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#file-menu [role='menuitem']")].map((el) => el.tabIndex));

    expect(stops).toEqual([0, -1, -1, -1]);
  });

  test("Space on the trigger opens the menu, as Enter does", async ({ page }) => {
    await mountMenu(page, ROWS);

    await page.focus("[data-slot~='menu-trigger']");
    await page.keyboard.press(" ");

    await expect.poll(() => isOpen(page)).toBe(true);
    await expect.poll(() => focusedId(page)).toBe("new");
  });

  test("Home and End jump to the ends", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("End");
    expect(await focusedId(page)).toBe("quit");
    await page.keyboard.press("Home");
    expect(await focusedId(page)).toBe("new");
  });

  test("typeahead jumps to an item by its label", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("q");

    expect(await focusedId(page)).toBe("quit");
  });
});

test.describe("Menu — activation", { tag: "@cross-engine" }, () => {
  test("Enter activates the focused item and the platform closes the menu", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");

    expect(await page.evaluate(() => window.activations)).toEqual(["open"]);
    await expect.poll(() => isOpen(page)).toBe(false);
  });

  test("Space activates too", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press(" ");

    expect(await page.evaluate(() => window.activations)).toEqual(["new"]);
  });

  test("an item that opted out of closing runs its action and leaves the menu open", async ({ page }) => {
    await mountMenu(page, [{ id: "wrap", label: "Wrap", keepOpen: true }, ...ROWS]);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("wrap");

    await page.keyboard.press("Enter");

    expect(await page.evaluate(() => window.activations)).toEqual(["wrap"]);
    expect(await isOpen(page)).toBe(true);
  });

  test("a disabled item activates nothing", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.evaluate(() => document.querySelector<HTMLElement>("#save")?.click());

    expect(await page.evaluate(() => window.activations)).toEqual([]);
  });

  test("a row that opts out of its disabled group still activates, and the group's other rows do not", async ({ page }) => {
    const row = (id: string, disabled?: boolean) =>
      jsx(Menu.Item as never, {
        id,
        for: "file-menu",
        ...(disabled === undefined ? {} : { disabled }),
        ...createScopeAttrs({ onClick: "pick" }),
        children: id,
      });
    const popup = Menu.Popup({
      triggered: true,
      id: "file-menu",
      children: jsx(Menu.Group as never, { disabled: true, children: [row("plain"), row("kept", false)] }),
    });
    const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
    await mount(page, `<div data-scope="demo">${html}</div>`, EXPOSE);
    await start(page);
    await page.click("[data-slot~='menu-trigger']");

    await page.evaluate(() => {
      document.querySelector<HTMLElement>("#plain")?.click();
      document.querySelector<HTMLElement>("#kept")?.click();
    });

    expect(await page.evaluate(() => window.activations)).toEqual(["kept"]);
  });
});

test.describe("Menu — focus restoration", () => {
  test("Escape returns focus to the trigger", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.focus("[data-slot~='menu-trigger']");
    await page.keyboard.press("Enter");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("Escape");

    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? [])).toEqual(["menu-trigger"]);
  });

  test("selecting an item returns focus to the trigger", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.focus("[data-slot~='menu-trigger']");
    await page.keyboard.press("Enter");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("Enter");

    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? [])).toEqual(["menu-trigger"]);
  });

  test("a click elsewhere keeps the focus the user chose", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.click("#before");

    await expect.poll(() => focusedId(page)).toBe("before");
  });
});

// APG's Menu pattern makes Tab an exit that closes the menu; `popover="auto"` light-dismisses on
// pointer-down outside and on Escape only, so nothing in the platform closes a menu focus has left.
test.describe("Menu — Tab leaves and closes", { tag: "@cross-engine" }, () => {
  async function mountWithTrailingStop(page: Page): Promise<void> {
    const inner = await menuMarkup(ROWS);
    await mount(page, `<div data-scope="demo">${inner}<button id="after">after</button></div>`, EXPOSE);
    await start(page);
  }

  test("Tab out of an open menu closes it and leaves the trigger collapsed", async ({ page }) => {
    await mountWithTrailingStop(page);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("Tab");

    await expect.poll(() => focusedId(page)).toBe("after");
    expect(await isOpen(page)).toBe(false);
    expect(await page.evaluate(() => document.querySelector("[data-slot~='menu-trigger']")?.getAttribute("aria-expanded"))).toBe("false");
  });

  test("Shift+Tab from the first row onto the trigger closes the menu", async ({ page }) => {
    await mountWithTrailingStop(page);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("Shift+Tab");

    await expect.poll(() => isOpen(page)).toBe(false);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? [])).toEqual(["menu-trigger"]);
  });
});

test.describe("Menu — the trigger toggles it", { tag: "@cross-engine" }, () => {
  function expanded(page: Page): Promise<string | null | undefined> {
    return page.evaluate(() => document.querySelector("[data-slot~='menu-trigger']")?.getAttribute("aria-expanded"));
  }

  test("a second click on the trigger closes the menu, and a third opens it again", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.click("[data-slot~='menu-trigger']");

    await expect.poll(() => isOpen(page)).toBe(false);
    await expect.poll(() => expanded(page)).toBe("false");

    await page.click("[data-slot~='menu-trigger']");

    await expect.poll(() => isOpen(page)).toBe(true);
    await expect.poll(() => expanded(page)).toBe("true");
  });

  test("a press on the trigger dragged off and released elsewhere closes the menu", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    const box = await page.locator("[data-slot~='menu-trigger']").boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error("the trigger has no layout box");

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(viewport.width - 5, viewport.height - 5);
    await page.mouse.up();

    await expect.poll(() => isOpen(page)).toBe(false);
    await expect.poll(() => expanded(page)).toBe("false");
  });

  test("a touch press on the trigger lifted off it closes the menu, though its pointerup targets the trigger", async ({ page }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    const viewport = page.viewportSize();
    if (!viewport) throw new Error("the page has no viewport");

    await page.evaluate(
      ({ x, y }) => {
        const trigger = document.querySelector<HTMLElement>("[data-slot~='menu-trigger']");
        if (!trigger) throw new Error("no trigger");
        const init = { bubbles: true, composed: true, pointerType: "touch", pointerId: 7 };
        trigger.dispatchEvent(new PointerEvent("pointerdown", init));
        trigger.focus();
        trigger.dispatchEvent(new PointerEvent("pointerup", { ...init, clientX: x, clientY: y }));
      },
      { x: viewport.width - 5, y: viewport.height - 5 },
    );

    await expect.poll(() => isOpen(page)).toBe(false);
    await expect.poll(() => expanded(page)).toBe("false");
  });

  test("a press dragged off a trigger that captures the pointer closes the menu once, and its captured click does not reopen it", async ({
    page,
  }) => {
    await mountMenu(page, ROWS);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    await page.evaluate(() => {
      const trigger = document.querySelector<HTMLElement>("[data-slot~='menu-trigger']");
      if (!trigger) throw new Error("no trigger");
      window.triggerClicks = 0;
      trigger.addEventListener("pointerdown", (event) => trigger.setPointerCapture(event.pointerId));
      trigger.addEventListener("click", () => (window.triggerClicks += 1));
    });
    const box = await page.locator("[data-slot~='menu-trigger']").boundingBox();
    const viewport = page.viewportSize();
    if (!box || !viewport) throw new Error("the trigger has no layout box");

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(viewport.width - 5, viewport.height - 5);
    await page.mouse.up();

    await expect.poll(() => isOpen(page)).toBe(false);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.waitForTimeout(50);
    expect({ open: await isOpen(page), expanded: await expanded(page), clicks: await page.evaluate(() => window.triggerClicks) }).toEqual({
      open: false,
      expanded: "false",
      clicks: 1,
    });
  });
});

test.describe("Menu — opening focuses a row the ring can reach", () => {
  test("skips a natively disabled first row and still leaves exactly one tab stop", async ({ page }) => {
    await mountMenu(page, [{ id: "undo", label: "Undo", disabled: true }, ...ROWS]);

    await page.click("[data-slot~='menu-trigger']");

    await expect.poll(() => focusedId(page)).toBe("new");
    const stops = await page.evaluate(
      () => [...document.querySelectorAll<HTMLElement>("#file-menu [role='menuitem']")].filter((el) => el.getAttribute("tabindex") === "0").length,
    );
    expect(stops).toBe(1);
  });

  test("skips a hidden first row, and ArrowDown moves on from the row it chose", async ({ page }) => {
    await mountMenu(page, [{ id: "undo", label: "Undo" }, ...ROWS]);
    await page.evaluate(() => document.querySelector("#undo")?.setAttribute("hidden", ""));

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("open");
  });
});

test.describe("Menu — link items", { tag: "@cross-engine" }, () => {
  test("a link row is a menu item and stays a real anchor", async ({ page }) => {
    const html = await render(
      Menu.Popup({
        label: "File actions",
        id: "m",
        children: [Menu.Item({ id: "save", for: "m", children: "Save" }), Menu.LinkItem({ id: "docs", href: "/docs", children: "Docs" })],
      }),
    );
    await mount(page, html, EXPOSE);

    const link = await page.evaluate(() => {
      const el = document.querySelector("#docs");
      return { tag: el?.tagName, role: el?.getAttribute("role"), href: el?.getAttribute("href"), command: el?.hasAttribute("command") };
    });

    expect(link).toEqual({ tag: "A", role: "menuitem", href: "/docs", command: false });
  });

  test("activating a same-document link row closes the menu, and `for={false}` leaves it open", async ({ page }) => {
    // A cross-document href unloads the page, so the menu goes with it; a hash link does not, and the
    // panel would be left standing open with focus gone to the document.
    const popup = Menu.Popup({
      triggered: true,
      id: "file-menu",
      children: [
        Menu.LinkItem({ id: "docs", href: "#docs", children: "Docs" }),
        Menu.LinkItem({ id: "stay", href: "#stay", for: false, children: "Stay" }),
      ],
    });
    const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
    await mount(page, html, EXPOSE);
    await start(page);

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("docs");
    await page.keyboard.press("Enter");
    await expect.poll(() => isOpen(page)).toBe(false);

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => isOpen(page)).toBe(true);
    await page.click("#stay");
    expect(await isOpen(page)).toBe(true);
  });

  test("arrow navigation reaches a link row, because the ring is role-based", async ({ page }) => {
    const popup = Menu.Popup({
      triggered: true,
      id: "file-menu",
      children: [Menu.Item({ id: "save", for: "file-menu", children: "Save" }), Menu.LinkItem({ id: "docs", href: "#docs", children: "Docs" })],
    });
    const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
    await mount(page, html, EXPOSE);
    await start(page);

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("save");
    await page.keyboard.press("ArrowDown");

    expect(await focusedId(page)).toBe("docs");
  });
});

test.describe("Menu — submenus", { tag: "@cross-engine" }, () => {
  async function nestedMarkup(): Promise<string> {
    const submenu = Menu.Popup({
      triggered: true,
      id: "recent-menu",
      children: [Menu.Item({ id: "r0", for: "recent-menu", children: "alpha" }), Menu.Item({ id: "r1", for: "recent-menu", children: "beta" })],
    });
    const popup = Menu.Popup({
      triggered: true,
      id: "file-menu",
      children: [
        Menu.Item({ id: "new", for: "file-menu", children: "New" }),
        Menu.Item({ id: "open", for: "file-menu", children: "Open" }),
        Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }),
        submenu,
        Menu.Item({ id: "quit", for: "file-menu", children: "Quit" }),
      ],
    });
    return render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
  }

  async function openParent(page: Page): Promise<void> {
    await mount(page, await nestedMarkup(), EXPOSE);
    await start(page);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
  }

  test("a typeahead key the submenu cannot place is consumed there, not answered by the parent", async ({ page }) => {
    // An open submenu's rows are visible, so they are in the parent's ring too — an unmatched key that
    // bubbles finds a parent row and moves focus out of the panel the reader is in.
    await openParent(page);
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("r0");

    await page.keyboard.press("q");

    expect(await focusedId(page)).toBe("r0");
    expect(await page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open") ?? false)).toBe(true);
  });

  for (const key of ["Enter", " "] as const) {
    test(`${key === " " ? "Space" : key} on a submenu trigger opens it and lands on its first row`, async ({ page }) => {
      await openParent(page);

      await page.focus("[data-slot~='menu-submenu-trigger']");
      await page.keyboard.press(key);

      await expect.poll(() => focusedId(page)).toBe("r0");
      expect(await page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open") ?? false)).toBe(true);
    });
  }

  test("the submenu trigger is itself a menu item in the parent's ring", async ({ page }) => {
    await openParent(page);

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");

    const row = await page.evaluate(() => ({
      focused: document.activeElement?.getAttribute("data-slot")?.split(" ") ?? [],
      haspopup: document.activeElement?.getAttribute("aria-haspopup"),
    }));
    expect(row).toEqual({ focused: ["menu-submenu-trigger"], haspopup: "menu" });
  });

  test("a closed submenu's items are not in the parent's ring", async ({ page }) => {
    await openParent(page);

    await page.keyboard.press("End");

    expect(await focusedId(page)).toBe("quit");
  });

  test("opening the submenu leaves the parent open and moves focus into it", async ({ page }) => {
    await openParent(page);

    await page.click("[data-slot~='menu-submenu-trigger']");

    await expect.poll(() => focusedId(page)).toBe("r0");
    expect(await isOpen(page)).toBe(true);
  });

  test("arrow keys inside the submenu do not also move the parent", async ({ page }) => {
    await openParent(page);
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("r0");

    await page.keyboard.press("ArrowDown");

    expect(await focusedId(page)).toBe("r1");
  });

  test("ArrowRight on a submenu trigger opens it and lands on its first row", async ({ page }) => {
    await openParent(page);

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? []))
      .toEqual(["menu-submenu-trigger"]);

    await page.keyboard.press("ArrowRight");

    await expect.poll(() => page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(true);
    await expect.poll(() => focusedId(page)).toBe("r0");
  });

  test("ArrowRight never closes a submenu that is already open", async ({ page }) => {
    await openParent(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? []))
      .toEqual(["menu-submenu-trigger"]);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(true);

    await page.evaluate(() => document.querySelector<HTMLElement>("[data-slot~='menu-submenu-trigger']")?.focus());
    await page.keyboard.press("ArrowRight");

    expect(await page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(true);
  });

  test("ArrowRight on an ordinary row does nothing", async ({ page }) => {
    await openParent(page);
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("new");
    expect(await page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(false);
  });

  test("ArrowLeft inside a submenu closes it and returns focus to its trigger", async ({ page }) => {
    await openParent(page);
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("r0");

    await page.keyboard.press("ArrowLeft");

    await expect.poll(() => page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(false);
    expect(await isOpen(page)).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? []))
      .toEqual(["menu-submenu-trigger"]);
  });

  test("ArrowLeft in a top-level menu leaves it open", async ({ page }) => {
    await openParent(page);
    await expect.poll(() => focusedId(page)).toBe("new");

    await page.keyboard.press("ArrowLeft");

    expect(await isOpen(page)).toBe(true);
    expect(await focusedId(page)).toBe("new");
  });

  test("ArrowLeft in a submenu does not also close the parent", async ({ page }) => {
    await openParent(page);
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("r0");

    await page.keyboard.press("ArrowLeft");

    await expect.poll(() => page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(false);
    expect(await isOpen(page)).toBe(true);
  });

  test("Escape closes only the submenu and returns focus to its trigger", async ({ page }) => {
    await openParent(page);
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("r0");

    await page.keyboard.press("Escape");

    await expect.poll(() => page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open"))).toBe(false);
    expect(await isOpen(page)).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? []))
      .toEqual(["menu-submenu-trigger"]);
  });
});

test.describe("Menu — Tab out of a submenu closes the whole chain", { tag: "@cross-engine" }, () => {
  async function chainMarkup(placement: "nested" | "detached"): Promise<string> {
    const submenu = Menu.Popup({ triggered: true, id: "recent-menu", children: submenuRows() });
    const popup = Menu.Popup({
      triggered: true,
      id: "file-menu",
      children: [
        Menu.Item({ id: "new", for: "file-menu", children: "New" }),
        Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }),
        ...(placement === "nested" ? [submenu] : []),
      ],
    });
    const html = await render(
      Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup, ...(placement === "detached" ? [submenu] : [])] }),
    );
    return `<div data-scope="demo">${html}<button id="after">after</button></div>`;
  }

  for (const placement of ["nested", "detached"] as const) {
    test(`${placement}: opening the submenu keeps the parent open, and Tab out of it closes both`, async ({ page }) => {
      await mount(page, await chainMarkup(placement), EXPOSE);
      await start(page);
      await page.click("[data-slot~='menu-trigger']");
      await expect.poll(() => focusedId(page)).toBe("new");
      await page.click("[data-slot~='menu-submenu-trigger']");
      await expect.poll(() => focusedId(page)).toBe("r0");
      expect(await isOpen(page)).toBe(true);

      await page.keyboard.press("Tab");

      await expect.poll(() => submenuOpen(page)).toBe(false);
      await expect.poll(() => isOpen(page)).toBe(false);
    });
  }
});

function submenuRows(): JSXNode[] {
  return [Menu.Item({ id: "r0", for: "recent-menu", children: "alpha" }), Menu.Item({ id: "r1", for: "recent-menu", children: "beta" })];
}

async function submenuMarkup(dir: "ltr" | "rtl", dirOn: "wrapper" | "popup"): Promise<string> {
  const popup = Menu.Popup({
    triggered: true,
    id: "file-menu",
    ...(dirOn === "popup" ? { dir } : {}),
    children: [
      Menu.Item({ id: "new", for: "file-menu", children: "New" }),
      Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }),
      Menu.Popup({ triggered: true, id: "recent-menu", children: submenuRows() }),
      Menu.Item({ id: "quit", for: "file-menu", children: "Quit" }),
    ],
  });
  const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
  return `<div dir="${dirOn === "popup" ? "ltr" : dir}">${html}</div>`;
}

function submenuOpen(page: Page): Promise<boolean> {
  return page.evaluate(() => document.querySelector("#recent-menu")?.matches(":popover-open") ?? false);
}

function focusedSlots(page: Page): Promise<string[]> {
  return page.evaluate(() => document.activeElement?.getAttribute("data-slot")?.split(" ") ?? []);
}

const DIRECTIONS = [
  { dir: "ltr", toward: "ArrowRight", away: "ArrowLeft" },
  { dir: "rtl", toward: "ArrowLeft", away: "ArrowRight" },
] as const;

test.describe("Menu — submenu keys mirror with the writing direction", { tag: "@cross-engine" }, () => {
  async function openParentIn(page: Page, dir: "ltr" | "rtl", dirOn: "wrapper" | "popup" = "wrapper"): Promise<void> {
    await mount(page, await submenuMarkup(dir, dirOn), EXPOSE);
    await start(page);
    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
  }

  async function focusSubmenuRow(page: Page): Promise<void> {
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => focusedSlots(page)).toEqual(["menu-submenu-trigger"]);
  }

  for (const { dir, toward, away } of DIRECTIONS) {
    test(`dir=${dir}: ${toward} — the key pointing at the submenu — opens it`, async ({ page }) => {
      await openParentIn(page, dir);
      await focusSubmenuRow(page);

      await page.keyboard.press(toward);

      await expect.poll(() => submenuOpen(page)).toBe(true);
      await expect.poll(() => focusedId(page)).toBe("r0");
    });

    test(`dir=${dir}: ${away} — the key pointing away — closes the open nested panel`, async ({ page }) => {
      await openParentIn(page, dir);
      await focusSubmenuRow(page);
      await page.keyboard.press(toward);
      await expect.poll(() => focusedId(page)).toBe("r0");

      await page.keyboard.press(away);

      await expect.poll(() => submenuOpen(page)).toBe(false);
      expect(await isOpen(page)).toBe(true);
      await expect.poll(() => focusedSlots(page)).toEqual(["menu-submenu-trigger"]);
    });

    test(`dir=${dir}: ${away} does NOT open the submenu`, async ({ page }) => {
      await openParentIn(page, dir);
      await focusSubmenuRow(page);

      await page.keyboard.press(away);

      expect(await submenuOpen(page)).toBe(false);
      expect(await focusedSlots(page)).toEqual(["menu-submenu-trigger"]);
    });
  }

  test("an RTL panel inside an LTR page mirrors, because direction is read off the popup", async ({ page }) => {
    await openParentIn(page, "rtl", "popup");

    const directions = await page.evaluate(() => ({
      document: getComputedStyle(document.documentElement).direction,
      popup: getComputedStyle(document.querySelector("#file-menu") as Element).direction,
      submenu: getComputedStyle(document.querySelector("#recent-menu") as Element).direction,
    }));
    expect(directions).toEqual({ document: "ltr", popup: "rtl", submenu: "rtl" });

    await page.keyboard.press("ArrowDown");
    await expect.poll(() => focusedSlots(page)).toEqual(["menu-submenu-trigger"]);
    await page.keyboard.press("ArrowLeft");

    await expect.poll(() => submenuOpen(page)).toBe(true);
    await expect.poll(() => focusedId(page)).toBe("r0");
  });

  test("in RTL the toward-key over a row with no submenu opens nothing and leaves the key unclaimed", async ({ page }) => {
    await openParentIn(page, "rtl");
    await page.evaluate(() => {
      window.keyClaims = [];
      document.addEventListener("keydown", (event) => window.keyClaims.push({ key: event.key, prevented: event.defaultPrevented }));
    });

    expect(await focusedId(page)).toBe("new");
    await page.keyboard.press("ArrowLeft");
    const afterPlainRow = { submenu: await submenuOpen(page), parent: await isOpen(page), focused: await focusedId(page) };

    await page.keyboard.press("ArrowDown");
    await expect.poll(() => focusedSlots(page)).toEqual(["menu-submenu-trigger"]);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => submenuOpen(page)).toBe(true);

    expect(afterPlainRow).toEqual({ submenu: false, parent: true, focused: "new" });
    const claims = await page.evaluate(() => window.keyClaims.filter((c) => c.key === "ArrowLeft").map((c) => c.prevented));
    expect(claims).toEqual([false, true]);
  });
});

async function shadowMenuMarkup(): Promise<string> {
  const popup = Menu.Popup({
    triggered: true,
    id: "file-menu",
    children: [
      Menu.Item({ id: "new", for: "file-menu", children: "New" }),
      Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }),
      Menu.Popup({ triggered: true, id: "recent-menu", children: submenuRows() }),
      Menu.Item({ id: "quit", for: "file-menu", children: "Quit" }),
    ],
  });
  const html = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
  return `<div id="host"></div><template id="source">${html}</template>`;
}

async function lightParentShadowSubmenuMarkup(): Promise<string> {
  const popup = Menu.Popup({
    triggered: true,
    id: "file-menu",
    children: [Menu.Item({ id: "new", for: "file-menu", children: "New" }), Menu.Item({ id: "quit", for: "file-menu", children: "Quit" })],
  });
  const outer = await render(Menu({ children: [Menu.Trigger({ for: "file-menu", children: "File" }), popup] }));
  const inner = await render(Menu.SubmenuTrigger({ for: "recent-menu", children: "Recent" }));
  const panel = await render(Menu.Popup({ triggered: true, id: "recent-menu", children: submenuRows() }));
  return `${outer}<template id="source">${inner}${panel}</template>`;
}

test.describe("Menu — a submenu across a shadow boundary", { tag: "@cross-engine" }, () => {
  async function attachAndResume(page: Page, hostSelector: string): Promise<void> {
    await page.evaluate((selector) => {
      const host = document.querySelector(selector);
      const template = document.querySelector<HTMLTemplateElement>("#source");
      if (!host || !template) return;
      host.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
      window.activations = [];
      window.forgeResume.resume();
    }, hostSelector);
  }

  function shadowFocusedId(page: Page): Promise<string | null> {
    return page.evaluate(() => document.querySelector("#host")?.shadowRoot?.activeElement?.id ?? null);
  }

  function shadowFocusedSlots(page: Page): Promise<string[]> {
    return page.evaluate(() => document.querySelector("#host")?.shadowRoot?.activeElement?.getAttribute("data-slot")?.split(" ") ?? []);
  }

  function shadowSubmenuOpen(page: Page): Promise<boolean> {
    return page.evaluate(() => document.querySelector("#host")?.shadowRoot?.querySelector("#recent-menu")?.matches(":popover-open") ?? false);
  }

  test("a nested popup whose parent panel is outside its shadow root still reports nested", async ({ page }) => {
    await mount(page, await lightParentShadowSubmenuMarkup(), EXPOSE);
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "host";
      document.querySelector("#quit")?.before(host);
    });
    await attachAndResume(page, "#host");

    const shape = await page.evaluate(() => {
      const popup = document.querySelector("#host")?.shadowRoot?.querySelector("#recent-menu");
      return {
        parentIsShadowRoot: popup?.parentNode?.nodeType === 11,
        parentElementIsNull: popup?.parentElement === null,
        hostIsInsidePanel: document.querySelector("#host")?.closest("[data-slot~='menu-popup']")?.id ?? null,
      };
    });
    expect(shape).toEqual({ parentIsShadowRoot: true, parentElementIsNull: true, hostIsInsidePanel: "file-menu" });

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    await page.click("[data-slot~='menu-submenu-trigger']");
    await expect.poll(() => shadowSubmenuOpen(page)).toBe(true);
    expect(await isOpen(page)).toBe(true);
    await expect.poll(() => shadowFocusedId(page)).toBe("r0");

    await page.keyboard.press("ArrowLeft");

    await expect.poll(() => shadowSubmenuOpen(page)).toBe(false);
    await expect.poll(() => shadowFocusedSlots(page)).toEqual(["menu-submenu-trigger"]);
  });

  test("a top-level panel still reports NOT nested", async ({ page }) => {
    await mount(page, await submenuMarkup("ltr", "wrapper"), EXPOSE);
    await start(page);

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    // Not nested, so the toward-key must not close it — the one behavior `isNested` still decides.
    await page.keyboard.press("ArrowLeft");

    expect(await isOpen(page)).toBe(true);
    expect(await focusedId(page)).toBe("new");
  });

  test("a second press on a trigger inside a shadow root closes the menu it opened", async ({ page }) => {
    await mount(page, await shadowMenuMarkup(), EXPOSE);
    await attachAndResume(page, "#host");
    const trigger = page.locator("#host [data-slot~='menu-trigger']");
    const popupOpen = () =>
      page.evaluate(() => document.querySelector("#host")?.shadowRoot?.querySelector("#file-menu")?.matches(":popover-open") ?? false);

    await trigger.click();
    await expect.poll(() => shadowFocusedId(page)).toBe("new");
    await trigger.click();

    await expect.poll(popupOpen).toBe(false);
  });

  test("the toward-key never closes an already-open submenu inside a shadow root", async ({ page }) => {
    await mount(page, await shadowMenuMarkup(), EXPOSE);
    await attachAndResume(page, "#host");

    await page.evaluate(() => document.querySelector("#host")?.shadowRoot?.querySelector<HTMLElement>("[data-slot~='menu-trigger']")?.click());
    await expect.poll(() => shadowFocusedId(page)).toBe("new");
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => shadowFocusedSlots(page)).toEqual(["menu-submenu-trigger"]);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => shadowSubmenuOpen(page)).toBe(true);

    await page.evaluate(() =>
      document.querySelector("#host")?.shadowRoot?.querySelector<HTMLElement>("[data-slot~='menu-submenu-trigger']")?.focus(),
    );
    await page.keyboard.press("ArrowRight");

    expect(await shadowSubmenuOpen(page)).toBe(true);
    expect(await page.evaluate(() => document.getElementById("recent-menu") === null)).toBe(true);
  });
});

test.describe("Menu — items replaced between openings", { tag: "@cross-engine" }, () => {
  test("navigates a rebuilt item set without re-mounting", async ({ page }) => {
    await mountMenu(page, ROWS);

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("new");
    await page.keyboard.press("Escape");
    await expect.poll(() => isOpen(page)).toBe(false);

    await page.evaluate(() => {
      const popup = document.querySelector("#file-menu");
      if (!popup) return;
      popup.replaceChildren();
      for (const [id, label] of [
        ["cut", "Cut"],
        ["copy", "Copy"],
        ["paste", "Paste"],
      ]) {
        const item = document.createElement("button");
        item.type = "button";
        item.id = id ?? "";
        item.setAttribute("role", "menuitem");
        item.setAttribute("data-on-click", "pick");
        item.textContent = label ?? "";
        popup.append(item);
      }
    });

    await page.click("[data-slot~='menu-trigger']");
    await expect.poll(() => focusedId(page)).toBe("cut");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("copy");
    await page.keyboard.press("p");
    expect(await focusedId(page)).toBe("paste");

    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.activations)).toEqual(["paste"]);
  });
});

async function mountStateRows(page: Page, dark: boolean): Promise<void> {
  const html =
    `<button id="before">before</button>` +
    (await render(
      Menu.Popup({
        label: "View",
        id: "m",
        children: [
          Menu.Item({ id: "plain", for: false, children: "Refresh" }),
          Menu.CheckboxItem({ id: "on", for: false, checked: true, children: "Wrap lines" }),
          Menu.CheckboxItem({ id: "off", for: false, children: "Wrap lines" }),
          Menu.RadioItem({ id: "radio", for: false, checked: true, children: "Compact" }),
          Menu.LinkItem({ id: "here", for: false, href: "/here", "aria-current": "page", children: "Here" }),
          Menu.LinkItem({ id: "there", for: false, href: "/there", children: "There" }),
        ],
      }),
    ));
  await mount(page, `<style>${await compiledCss([...renderedClasses(html), "bg-background"])}</style><main class="bg-background">${html}</main>`);
  if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.evaluate(() => document.querySelector<HTMLElement>("#m")?.showPopover());
}

function opaqueness(page: Page, color: string): Promise<number> {
  return page.evaluate((value) => {
    const context = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return context.getImageData(0, 0, 1, 1).data[3] ?? 0;
  }, color);
}

async function ratioFailures(page: Page, label: string, color: string, behind: Record<string, string>, floor: number): Promise<string[]> {
  const painted = await paintedHex(page, color);
  const failing: string[] = [];
  for (const [against, value] of Object.entries(behind)) {
    const backdrop = await paintedHex(page, value);
    const ratio = Number(computeContrastRatio(painted, backdrop).toFixed(2));
    if (ratio < floor) failing.push(`${label} ${painted} on ${against} ${backdrop} = ${ratio}`);
  }
  return failing;
}

const INSET_RING = /(\S+\([^)]*\)|#[0-9a-f]+|[a-z]+) 0px 0px 0px 2px inset/i;

test.describe("Menu — a row's focus and state cues are not color alone", { tag: "@cross-engine" }, () => {
  for (const dark of [false, true]) {
    const scheme = dark ? "dark" : "light";

    test(`a keyboard-focused row draws a ring clearing 1.4.11 against its fill and the popup in ${scheme}`, async ({ page }) => {
      await mountStateRows(page, dark);
      await page.locator("#before").focus();
      const unfocused = await page.evaluate(() => getComputedStyle(document.querySelector("#plain") as Element).boxShadow);
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const row = document.querySelector("#plain") as Element;
        const style = getComputedStyle(row);
        return {
          id: document.activeElement?.id,
          focusVisible: row.matches(":focus-visible"),
          shadow: style.boxShadow,
          fill: style.backgroundColor,
          popup: getComputedStyle(document.querySelector("#m") as Element).backgroundColor,
        };
      });

      expect(unfocused).not.toContain("2px inset");
      expect({ id: focused.id, focusVisible: focused.focusVisible }).toEqual({ id: "plain", focusVisible: true });
      const ring = INSET_RING.exec(focused.shadow)?.[1];
      const failing =
        ring === undefined
          ? [`no 2px inset ring in ${focused.shadow}`]
          : await ratioFailures(page, "ring", ring, { fill: focused.fill, popup: focused.popup }, CRITERION["1.4.11"].floor);
      expect(failing).toEqual([]);
    });

    test(`a checked row draws an opaque tick an unchecked one leaves out, clearing 1.4.11 against the popup in ${scheme}`, async ({ page }) => {
      await mountStateRows(page, dark);
      const read = await page.evaluate(() => {
        const tick = (selector: string) => {
          const style = getComputedStyle(document.querySelector(selector) as Element, "::before");
          return { bottom: style.borderBottomWidth, end: style.borderInlineEndWidth, color: style.borderBottomColor };
        };
        return {
          on: tick("#on"),
          radio: tick("#radio"),
          off: tick("#off"),
          popup: getComputedStyle(document.querySelector("#m") as Element).backgroundColor,
        };
      });

      const width = (one: { bottom: string; end: string }) => ({ bottom: one.bottom, end: one.end });
      expect({ on: width(read.on), radio: width(read.radio), off: width(read.off) }).toEqual({
        on: { bottom: "2px", end: "2px" },
        radio: { bottom: "2px", end: "2px" },
        off: { bottom: "0px", end: "0px" },
      });
      expect([await opaqueness(page, read.on.color), await opaqueness(page, read.radio.color)]).toEqual([255, 255]);
      expect([
        ...(await ratioFailures(page, "#on tick", read.on.color, { popup: read.popup }, CRITERION["1.4.11"].floor)),
        ...(await ratioFailures(page, "#radio tick", read.radio.color, { popup: read.popup }, CRITERION["1.4.11"].floor)),
      ]).toEqual([]);
    });
  }

  test("the current link row is set heavier than its sibling, its text clearing 1.4.3 against its fill", async ({ page }) => {
    await mountStateRows(page, false);
    const read = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector) as Element);
      return {
        here: style("#here").fontWeight,
        there: style("#there").fontWeight,
        color: style("#here").color,
        fill: style("#here").backgroundColor,
      };
    });

    expect({ here: read.here, there: read.there }).toEqual({ here: "600", there: "400" });
    expect(await ratioFailures(page, "#here text", read.color, { fill: read.fill }, CRITERION["1.4.3"].floor)).toEqual([]);
  });

  test("a checked row's label starts where an unchecked one's does", async ({ page }) => {
    await mountStateRows(page, false);
    const starts = await page.evaluate(() => {
      const labelStart = (selector: string) => {
        const walker = document.createTreeWalker(document.querySelector(selector) as Element, NodeFilter.SHOW_TEXT);
        let last: Node | null = null;
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node;
        const range = document.createRange();
        range.selectNodeContents(last as Node);
        return range.getBoundingClientRect().left;
      };
      return { on: labelStart("#on"), off: labelStart("#off") };
    });

    expect(starts.on).toBe(starts.off);
  });
});

test.describe("Menu — inside a paragraph", { tag: "@cross-engine" }, () => {
  async function inParagraph(trigger: JSXNode, popup: JSXNode): Promise<string> {
    return `<p>text ${await render(trigger)} more</p>${await render(popup)}`;
  }

  const paragraphState = (id: string) => ({
    paragraphs: document.querySelectorAll("p").length,
    keepsTail: document.querySelector("p")?.textContent?.includes("more") ?? false,
    holdsTrigger: document.querySelector("p")?.querySelector(`#${id}-trigger`) !== null,
    popupOpen: document.querySelector(`#${id}`)?.matches(":popover-open") ?? false,
  });

  test("a trigger in the paragraph leaves it whole and opens the panel placed after it", async ({ page }) => {
    await mount(
      page,
      await inParagraph(
        Menu.Trigger({ for: "para-menu", children: "File" }),
        Menu.Popup({
          triggered: true,
          id: "para-menu",
          children: [Menu.GroupLabel({ children: "Recent" }), Menu.Item({ for: "para-menu", children: "Open" })],
        }),
      ),
      EXPOSE,
    );
    await start(page);
    await page.locator("#para-menu-trigger").click();

    await expect
      .poll(() => page.evaluate(paragraphState, "para-menu"))
      .toEqual({ paragraphs: 1, keepsTail: true, holdsTrigger: true, popupOpen: true });
  });

  test("a group and a separator in the panel after the paragraph leave it whole, and the group keeps its name", async ({ page }) => {
    await mount(
      page,
      await inParagraph(
        Menu.Trigger({ for: "grouped-menu", children: "View" }),
        Menu.Popup({
          triggered: true,
          id: "grouped-menu",
          children: [
            Menu.Group({
              "aria-labelledby": "g",
              children: [
                Menu.GroupLabel({ id: "g", children: "Recent" }),
                Menu.RadioItem({ for: "grouped-menu", checked: true, children: "Small" }),
                Menu.RadioItem({ for: "grouped-menu", children: "Large" }),
              ],
            }),
            Menu.Separator({}),
          ],
        }),
      ),
      EXPOSE,
    );
    await start(page);
    await page.locator("#grouped-menu-trigger").click();

    await expect
      .poll(() => page.evaluate(paragraphState, "grouped-menu"))
      .toEqual({ paragraphs: 1, keepsTail: true, holdsTrigger: true, popupOpen: true });
    await expect(page.getByRole("group", { name: "Recent" })).toBeVisible();
  });
});
