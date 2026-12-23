import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { jsx } from "../../render/jsx/jsx-runtime";
import { render } from "../../testing/render";
import { compiledCss, mount, renderedClasses } from "../client/browser.fixture";
import { createScopeAttrs } from "../contracts/scope-attrs";
import type { Align, PhysicalSide } from "../contracts/types";
import { Resumable } from "../server/resumable";
import { Button } from "./button";
import { createIcon } from "./icon";
import { Toolbar } from "./toolbar";
import { Tooltip } from "./tooltip";

declare global {
  interface Window {
    forgeResume: typeof import("../client/resume");
    forgeTooltip: typeof import("../client/tooltip");
  }
}

const EXPOSE = { expose: { forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" } };

async function start(page: Page): Promise<void> {
  await page.evaluate(() => window.forgeResume.resume());
}

function focusedId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.id ?? null);
}

test.describe("Tooltip", { tag: "@cross-engine" }, () => {
  const markup = () =>
    render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "save", for: "save-tip", children: "Save" }),
          Tooltip.Content({ id: "save-tip", children: "Writes the file to disk" }),
        ],
      }),
    );

  function isShown(page: Page): Promise<boolean> {
    return page.evaluate(() => document.querySelector("#save-tip")?.matches(":popover-open") ?? false);
  }

  test("describes its trigger rather than labeling it", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);

    const wiring = await page.evaluate(() => {
      const trigger = document.querySelector("#save");
      const tip = document.querySelector("#save-tip");
      return {
        describedby: trigger?.getAttribute("aria-describedby"),
        labelledby: trigger?.getAttribute("aria-labelledby"),
        role: tip?.getAttribute("role"),
      };
    });

    expect(wiring).toEqual({ describedby: "save-tip", labelledby: null, role: "tooltip" });
  });

  test("is never focusable", async ({ page }) => {
    await mount(page, `${await markup()}<button id="after">after</button>`, EXPOSE);
    await start(page);

    const hasTabindex = await page.evaluate(() => document.querySelector("#save-tip")?.hasAttribute("tabindex"));
    expect(hasTabindex).toBe(false);

    await page.focus("#save");
    await page.keyboard.press("Tab");
    expect(await focusedId(page)).toBe("after");
  });

  test("opens on keyboard focus", async ({ page }) => {
    await mount(page, `<button id="before">b</button>${await markup()}`, EXPOSE);
    await start(page);

    await page.focus("#before");
    await page.keyboard.press("Tab");

    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(true);
  });

  test("opens on hover and closes when the pointer leaves", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);
    await start(page);

    await page.hover("#save");
    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(true);

    await page.mouse.move(0, 0);
    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(false);
  });

  test("closes when focus leaves the trigger", async ({ page }) => {
    await mount(page, `${await markup()}<button id="after">after</button>`, EXPOSE);
    await start(page);

    await page.focus("#save");
    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(true);
    await page.focus("#after");

    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(false);
  });

  test("closes on Escape", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);
    await start(page);

    await page.hover("#save");
    await expect.poll(() => isShown(page), { timeout: 3000 }).toBe(true);

    await page.keyboard.press("Escape");

    await expect.poll(() => isShown(page)).toBe(false);
  });

  test("publishes its open state for CSS", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);
    await start(page);

    await page.hover("#save");
    await expect.poll(() => page.evaluate(() => document.querySelector("#save-tip")?.matches(":popover-open")), { timeout: 3000 }).toBe(true);
  });
});

test.describe("Tooltip — where popover=hint parses as manual", { tag: "@cross-engine" }, () => {
  const tip = (name: string) =>
    Tooltip({
      children: [
        Tooltip.Trigger({ id: name, for: `${name}-tip`, children: name }),
        Tooltip.Content({ id: `${name}-tip`, children: `About ${name}` }),
      ],
    });

  async function mountManual(page: Page): Promise<void> {
    const html = (await render([tip("save"), tip("open")])).replaceAll('popover="hint"', 'popover="manual"');
    await mount(page, `<button id="before">b</button>${html}`, EXPOSE);
    await start(page);
    expect(await page.evaluate(() => document.querySelector<HTMLElement>("#save-tip")?.popover)).toBe("manual");
  }

  test("closes on Escape", async ({ page }) => {
    await mountManual(page);

    await page.hover("#save");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
    await page.keyboard.press("Escape");

    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
  });

  test("Escape with the focus outside an open tip closes it and leaves the key's default to the page", async ({ page }) => {
    await mountManual(page);
    await page.evaluate(() => {
      window.addEventListener("keydown", (event) => document.body.setAttribute("data-escape-prevented", String(event.defaultPrevented)));
    });

    await page.focus("#before");
    await page.hover("#save");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
    await page.keyboard.press("Escape");

    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
    expect(await page.evaluate(() => document.body.getAttribute("data-escape-prevented"))).toBe("false");
  });

  test("Escape with the focus on the trigger is claimed by the tip", async ({ page }) => {
    await mountManual(page);
    await page.evaluate(() => {
      window.addEventListener("keydown", (event) => document.body.setAttribute("data-escape-prevented", String(event.defaultPrevented)));
    });

    await page.focus("#before");
    await page.keyboard.press("Tab");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
    await page.keyboard.press("Escape");

    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
    expect(await page.evaluate(() => document.body.getAttribute("data-escape-prevented"))).toBe("true");
  });

  test("Escape closes a tip inside a modal dialog and leaves the dialog open", async ({ page }) => {
    const html = (await render(tip("save"))).replaceAll('popover="hint"', 'popover="manual"');
    await mount(page, `<dialog id="dialog"><button id="before">b</button>${html}</dialog>`, EXPOSE);
    await start(page);
    await page.evaluate(() => document.querySelector<HTMLDialogElement>("#dialog")?.showModal());

    await page.focus("#before");
    await page.keyboard.press("Tab");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
    await page.keyboard.press("Escape");

    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
    expect(await page.evaluate(() => document.querySelector<HTMLDialogElement>("#dialog")?.open)).toBe(true);
  });

  test("closes on a pointerdown outside the trigger and the tip", async ({ page }) => {
    await mountManual(page);

    await page.evaluate(() => document.querySelector<HTMLElement>("#save-tip")?.showPopover());
    expect(await isOpen(page, "save-tip")).toBe(true);
    await page.mouse.click(1200, 650);

    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
  });

  test("a second tip opening closes the first rather than stacking on it", async ({ page }) => {
    await mountManual(page);

    await page.focus("#before");
    await page.keyboard.press("Tab");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
    await page.hover("#open");

    await expect.poll(() => isOpen(page, "open-tip"), { timeout: 3000 }).toBe(true);
    await expect.poll(() => isOpen(page, "save-tip")).toBe(false);
  });
});

test.describe("Tooltip — label kind", { tag: "@cross-engine" }, () => {
  test("names its trigger by the tooltip text and gives it no description", async ({ page }) => {
    const html = await render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "bold", for: "bold-tip", kind: "label", children: jsx("svg", { "aria-hidden": "true" }) }),
          Tooltip.Content({ id: "bold-tip", children: "Bold" }),
        ],
      }),
    );
    await mount(page, html, EXPOSE);

    await expect(page.locator("#bold")).toHaveAccessibleName("Bold");
    await expect(page.locator("#bold")).toHaveAccessibleDescription("");
  });

  test("still opens on hover, found by its slot rather than by aria-describedby", async ({ page }) => {
    const html = await render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "bold", for: "bold-tip", kind: "label", children: "B" }),
          Tooltip.Content({ id: "bold-tip", children: "Bold" }),
        ],
      }),
    );
    await mount(page, html, EXPOSE);
    await start(page);

    await page.hover("#bold");

    await expect.poll(() => page.evaluate(() => document.querySelector("#bold-tip")?.matches(":popover-open")), { timeout: 3000 }).toBe(true);
  });
});

function isOpen(page: Page, id: string): Promise<boolean> {
  return page.evaluate((target) => document.getElementById(target)?.matches(":popover-open") ?? false, id);
}

const pasteToolbar = () =>
  render(
    Toolbar({
      label: "Formatting",
      children: [
        Toolbar.Button({ id: "bold", children: "Bold" }),
        Tooltip({
          children: [
            Tooltip.Trigger({ for: "paste-tip", asChild: true, children: Toolbar.Button({ id: "paste", disabled: true, children: "Paste" }) }),
            Tooltip.Content({ id: "paste-tip", children: "Nothing to paste" }),
          ],
        }),
        Toolbar.Button({ id: "italic", children: "Italic" }),
      ],
    }),
  );

test.describe("Tooltip — an aria-disabled trigger still shows its tooltip", { tag: "@cross-engine" }, () => {
  test("opens on hover through the state-disabled styling a toolbar item carries", async ({ page }) => {
    const html = await pasteToolbar();
    await mount(page, `<style>${await compiledCss(renderedClasses(html))}</style>${html}`, EXPOSE);
    await start(page);
    const box = await page.locator("#paste").boundingBox();
    if (!box) throw new Error("#paste has no box to hover");

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    await expect.poll(() => isOpen(page, "paste-tip"), { timeout: 3000 }).toBe(true);
  });

  test("takes keyboard focus and opens on it", async ({ page }) => {
    const html = await render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "save", for: "save-tip", disabled: true, children: "Save" }),
          Tooltip.Content({ id: "save-tip", children: "Nothing to save" }),
        ],
      }),
    );
    await mount(page, `<button id="before">b</button>${html}`, EXPOSE);
    await start(page);

    await page.focus("#before");
    await page.keyboard.press("Tab");

    expect(await focusedId(page)).toBe("save");
    await expect.poll(() => isOpen(page, "save-tip"), { timeout: 3000 }).toBe(true);
  });

  test("stays in its toolbar's roving ring, opening as the arrows pass through it", async ({ page }) => {
    await mount(page, await pasteToolbar(), EXPOSE);
    await start(page);

    await page.focus("#bold");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("paste");
    await expect.poll(() => isOpen(page, "paste-tip"), { timeout: 3000 }).toBe(true);

    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("italic");
  });
});

test.describe("Tooltip — an aria-disabled trigger fires nothing", { tag: "@cross-engine" }, () => {
  const tip = (id: string, trigger: Parameters<typeof Tooltip.Trigger>[0]) =>
    Tooltip({ children: [Tooltip.Trigger(trigger), Tooltip.Content({ id: `${id}-tip`, children: `${id} hint` })] });

  const markup = async () =>
    (await render(
      Resumable({
        name: "editor",
        children: [
          tip("act", { id: "act", for: "act-tip", disabled: true, ...createScopeAttrs({ onClick: "act" }), children: "Act" }),
          tip("cmd", { id: "cmd", for: "cmd-tip", disabled: true, command: "toggle-popover", commandfor: "cmd-pop", children: "Cmd" }),
          tip("pt", { id: "pt", for: "pt-tip", disabled: true, popovertarget: "pt-pop", children: "Pt" }),
          jsx("form", { id: "form", children: tip("sub", { id: "sub", for: "sub-tip", disabled: true, type: "submit", children: "Sub" }) }),
          tip("nav", { for: "nav-tip", asChild: true, children: jsx("a", { id: "nav", href: "#moved", children: "Nav" }) }),
        ],
      }),
    )) + '<div id="cmd-pop" popover="manual">c</div><div id="pt-pop" popover="manual">p</div>';

  async function arm(page: Page): Promise<void> {
    await mount(page, await markup(), EXPOSE);
    await page.evaluate(() => {
      window.forgeResume.registerScope("editor", { on: { act: () => document.body.setAttribute("data-ran", "") } });
      document.getElementById("form")?.addEventListener("submit", (event) => {
        event.preventDefault();
        document.body.setAttribute("data-submitted", "");
      });
      document.getElementById("nav")?.setAttribute("aria-disabled", "true");
      window.forgeResume.resume();
    });
  }

  function outcome(page: Page) {
    return page.evaluate(() => ({
      action: document.body.hasAttribute("data-ran"),
      command: document.getElementById("cmd-pop")?.matches(":popover-open") ?? false,
      popovertarget: document.getElementById("pt-pop")?.matches(":popover-open") ?? false,
      submit: document.body.hasAttribute("data-submitted"),
      navigation: location.hash === "#moved",
    }));
  }

  const TRIGGERS = ["act", "cmd", "pt", "sub", "nav"];

  for (const input of ["click", "Enter"] as const) {
    test(`on ${input}: no action, command, popovertarget, submit or navigation until aria-disabled is lifted`, async ({ page }) => {
      await arm(page);
      const activate = async (id: string) => {
        if (input === "click") await page.click(`#${id}`, { force: true });
        else {
          await page.focus(`#${id}`);
          await page.keyboard.press("Enter");
        }
      };

      for (const id of TRIGGERS) await activate(id);
      const inert = await outcome(page);
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('[aria-disabled="true"]')) el.removeAttribute("aria-disabled");
      });
      for (const id of TRIGGERS) await activate(id);
      const live = await outcome(page);

      expect({ inert, live }).toEqual({
        inert: { action: false, command: false, popovertarget: false, submit: false, navigation: false },
        live: { action: true, command: true, popovertarget: true, submit: true, navigation: true },
      });
    });
  }
});

test.describe("Tooltip — a busy trigger still shows its tooltip", { tag: "@cross-engine" }, () => {
  const markup = () =>
    render(
      Resumable({
        name: "editor",
        children: jsx("form", {
          id: "form",
          children: Tooltip({
            children: [
              Tooltip.Trigger({
                for: "busy-tip",
                asChild: true,
                children: Button({
                  id: "busy",
                  type: "submit",
                  loading: true,
                  loadingIcon: createIcon("/sprite.svg", { "icon-spinner": "0 0 16 16" }),
                  ...createScopeAttrs({ onClick: "act" }),
                  children: "Save",
                }),
              }),
              Tooltip.Content({ id: "busy-tip", children: "Saving" }),
            ],
          }),
        }),
      }),
    );

  async function arm(page: Page): Promise<void> {
    const html = await markup();
    await mount(page, `<style>${await compiledCss(renderedClasses(html))}</style>${html}`, EXPOSE);
    await page.evaluate(() => {
      window.forgeResume.registerScope("editor", { on: { act: () => document.body.setAttribute("data-ran", "") } });
      document.getElementById("form")?.addEventListener("submit", (event) => {
        event.preventDefault();
        document.body.setAttribute("data-submitted", "");
      });
      window.forgeResume.resume();
    });
  }

  test("opens on hover through the state-busy styling a loading Button carries", async ({ page }) => {
    await arm(page);
    const box = await page.locator("#busy").boundingBox();
    if (!box) throw new Error("#busy has no box to hover");

    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

    await expect.poll(() => isOpen(page, "busy-tip"), { timeout: 3000 }).toBe(true);
  });

  test("a click on it runs no action and submits nothing", async ({ page }) => {
    await arm(page);

    await page.click("#busy", { force: true });

    expect(
      await page.evaluate(() => ({ action: document.body.hasAttribute("data-ran"), submit: document.body.hasAttribute("data-submitted") })),
    ).toEqual({ action: false, submit: false });
  });
});

type Tree = "light" | "shadow";

function isShownIn(page: Page, tree: Tree): Promise<boolean> {
  return page.evaluate((where) => {
    const root: ParentNode | null | undefined = where === "shadow" ? document.querySelector("#host")?.shadowRoot : document;
    if (!root) throw new Error("no tree to read: the shadow root was never attached");
    return root.querySelector("#save-tip")?.matches(":popover-open") ?? false;
  }, tree);
}

test.describe("Tooltip — inside a shadow root", { tag: "@cross-engine" }, () => {
  const markup = () =>
    render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "save", for: "save-tip", children: "Save" }),
          Tooltip.Content({ id: "save-tip", children: "Writes the file to disk" }),
        ],
      }),
    );

  async function attachAndResume(page: Page, hostSelector: string): Promise<void> {
    await page.evaluate((selector) => {
      const host = document.querySelector(selector);
      const template = document.querySelector<HTMLTemplateElement>("#source");
      if (!host || !template) return;
      host.attachShadow({ mode: "open" }).append(template.content.cloneNode(true));
      window.forgeResume.resume();
    }, hostSelector);
  }

  test("a tooltip inside an open shadow root still opens on hover and closes on Escape", async ({ page }) => {
    await mount(page, `<div id="host"></div><template id="source">${await markup()}</template>`, EXPOSE);
    await attachAndResume(page, "#host");

    expect(await page.evaluate(() => document.getElementById("save-tip") === null)).toBe(true);
    expect(await isShownIn(page, "shadow")).toBe(false);

    await page.hover("#save");
    await expect.poll(() => isShownIn(page, "shadow"), { timeout: 3000 }).toBe(true);

    await page.keyboard.press("Escape");

    await expect.poll(() => isShownIn(page, "shadow")).toBe(false);
  });

  test("the identical markup in the light DOM opens on hover and closes on Escape", async ({ page }) => {
    await mount(page, await markup(), EXPOSE);
    await start(page);

    expect(await isShownIn(page, "light")).toBe(false);

    await page.hover("#save");
    await expect.poll(() => isShownIn(page, "light"), { timeout: 3000 }).toBe(true);

    await page.keyboard.press("Escape");

    await expect.poll(() => isShownIn(page, "light")).toBe(false);
  });
});

const PLACEMENT_CSS = { css: ["./ui/assets/css/forge-ui.css"], expose: EXPOSE.expose };

const PLACEMENT_STYLE = `<style>
  body { margin: 0; }
  [data-slot~="tooltip-trigger"] { position: fixed; top: 300px; left: 300px; width: 100px; height: 40px; }
  [data-slot~="tooltip-content"] { width: 120px; height: 24px; }
</style>`;

const GAP = 6;

test.describe("Tooltip — anchored placement", { tag: "@cross-engine" }, () => {
  async function show(page: Page, side: PhysicalSide, align: Align) {
    const html = await render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "save", for: "save-tip", children: "Save" }),
          Tooltip.Content({ id: "save-tip", side, align, children: "Writes the file" }),
        ],
      }),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mount(page, `${PLACEMENT_STYLE}${html}`, PLACEMENT_CSS);
    await start(page);
    await page.hover("#save");
    await expect.poll(() => isShownAt(page), { timeout: 3000 }).toBe(true);
    return page.evaluate(() => {
      const round = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom) };
      };
      return { trigger: round(document.querySelector("#save") as Element), tip: round(document.querySelector("#save-tip") as Element) };
    });
  }

  function isShownAt(page: Page): Promise<boolean> {
    return page.evaluate(() => document.querySelector("#save-tip")?.matches(":popover-open") ?? false);
  }

  interface Box {
    top: number;
    left: number;
    right: number;
    bottom: number;
  }

  type Pair = (tip: Box, trigger: Box) => [number, number];

  const SIDES: ReadonlyArray<{ side: PhysicalSide; edge: Pair }> = [
    { side: "top", edge: (t, g) => [t.bottom, g.top - GAP] },
    { side: "bottom", edge: (t, g) => [t.top, g.bottom + GAP] },
    { side: "left", edge: (t, g) => [t.right, g.left - GAP] },
    { side: "right", edge: (t, g) => [t.left, g.right + GAP] },
  ];

  const ALIGNS: Record<PhysicalSide, { start: Pair; end: Pair }> = {
    top: { start: (t, g) => [t.left, g.left], end: (t, g) => [t.right, g.right] },
    bottom: { start: (t, g) => [t.left, g.left], end: (t, g) => [t.right, g.right] },
    left: { start: (t, g) => [t.top, g.top], end: (t, g) => [t.bottom, g.bottom] },
    right: { start: (t, g) => [t.top, g.top], end: (t, g) => [t.bottom, g.bottom] },
  };

  for (const { side, edge } of SIDES) {
    for (const align of ["start", "center", "end"] as const) {
      test(`side=${side} align=${align} meets the trigger on the named edges`, async ({ page }) => {
        const { trigger, tip } = await show(page, side, align);

        const [actual, expected] = edge(tip, trigger);
        expect(Math.abs(actual - expected), `side edge: ${actual} vs ${expected}`).toBeLessThanOrEqual(2);

        if (align === "center") {
          const block = side === "top" || side === "bottom";
          const tipMid = block ? (tip.left + tip.right) / 2 : (tip.top + tip.bottom) / 2;
          const triggerMid = block ? (trigger.left + trigger.right) / 2 : (trigger.top + trigger.bottom) / 2;
          expect(Math.abs(tipMid - triggerMid), `center: ${tipMid} vs ${triggerMid}`).toBeLessThanOrEqual(2);
        } else {
          const [a, b] = ALIGNS[side][align](tip, trigger);
          expect(Math.abs(a - b), `align edge: ${a} vs ${b}`).toBeLessThanOrEqual(2);
        }
      });
    }
  }
});

test.describe("Tooltip — show motion", { tag: "@cross-engine" }, () => {
  async function showAndRead(page: Page, padding = 120): Promise<{ transitions: string[]; opacity: number; flipped: boolean }> {
    const html = await render(
      Tooltip({
        children: [
          Tooltip.Trigger({ id: "save", for: "save-tip", children: "Save" }),
          Tooltip.Content({ id: "save-tip", children: "Writes the file" }),
        ],
      }),
    );
    await mount(page, `<div style="padding: ${padding}px">${html}</div>`, { css: PLACEMENT_CSS.css });
    return page.evaluate(() => {
      const tip = document.querySelector("#save-tip") as HTMLElement;
      const trigger = document.querySelector("#save") as HTMLElement;
      tip.showPopover();
      return {
        transitions: tip.getAnimations().map((animation) => (animation as CSSTransition).transitionProperty),
        opacity: Number(getComputedStyle(tip).opacity),
        flipped: tip.getBoundingClientRect().top > trigger.getBoundingClientRect().top,
      };
    });
  }

  test("a shown tip fades and scales in from below half opacity", async ({ page }) => {
    const frame = await showAndRead(page);

    expect(frame.flipped, JSON.stringify(frame)).toBe(false);
    expect(frame.transitions, JSON.stringify(frame)).toEqual(expect.arrayContaining(["opacity", "scale"]));
    expect(frame.opacity).toBeLessThan(0.5);
  });

  test("a tip flipped below its trigger still fades in", async ({ page, browserName }) => {
    test.skip(
      browserName === "firefox",
      "Firefox drops a running transition's value while a position-try fallback is applied, so a flipped tip shows at full opacity",
    );
    const frame = await showAndRead(page, 0);

    expect(frame.flipped, JSON.stringify(frame)).toBe(true);
    expect(frame.opacity).toBeLessThan(0.5);
  });

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("a shown tip fades in without scaling", async ({ page }) => {
      const frame = await showAndRead(page);

      expect(frame.transitions).toEqual(["opacity"]);
      expect(frame.opacity).toBeLessThan(0.5);
    });
  });
});

test.describe("Tooltip — a tip disposed while it is open", { tag: "@cross-engine" }, () => {
  test("does not warm the next tip, which waits its full delay", async ({ page }) => {
    const pair = (name: string) =>
      Tooltip({
        children: [
          Tooltip.Trigger({ id: name, for: `${name}-tip`, children: name }),
          Tooltip.Content({ id: `${name}-tip`, children: `About ${name}` }),
        ],
      });
    await mount(page, `<div id="a-root">${await render(pair("a"))}</div><div id="b-root">${await render(pair("b"))}</div>`, {
      expose: { forgeTooltip: "./ui/client/tooltip" },
    });

    const result = await page.evaluate(async () => {
      const find = (id: string) => document.querySelector<HTMLElement>(id) as HTMLElement;
      const [aTip, bTip] = [find("#a-tip"), find("#b-tip")];
      const dispose = window.forgeTooltip.mountTooltip(find("#a-root"), { showDelayMs: 0 });
      // Registered after the controller's own listener, which has then counted the tip as open.
      const opened = new Promise((resolve) => aTip.addEventListener("toggle", resolve, { once: true }));
      window.forgeTooltip.mountTooltip(find("#b-root"), { showDelayMs: 60_000 });
      find("#a").dispatchEvent(new PointerEvent("pointerenter"));
      await opened;
      dispose();
      find("#b").dispatchEvent(new PointerEvent("pointerenter"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { first: aTip.matches(":popover-open"), second: bTip.matches(":popover-open"), instant: bTip.hasAttribute("data-instant") };
    });

    expect(result).toEqual({ first: true, second: false, instant: false });
  });
});

test.describe("Tooltip — the warm window", { tag: "@cross-engine" }, () => {
  const tip = (name: string) =>
    Tooltip({
      children: [
        Tooltip.Trigger({ id: name, for: `${name}-tip`, children: name }),
        Tooltip.Content({ id: `${name}-tip`, children: `About ${name}` }),
      ],
    });

  async function mountRow(page: Page): Promise<void> {
    const html = await render([tip("a"), tip("b"), tip("c")]);
    await mount(page, `<div style="display: flex; gap: 40px; padding: 80px">${html}</div>`, { css: ["./ui/assets/css/forge-ui.css"], ...EXPOSE });
    await start(page);
  }

  const shown = (page: Page, id: string) => page.evaluate((target) => document.querySelector(target)?.matches(":popover-open") ?? false, id);

  test("the next tip opens at once with nothing running, and the delay returns after an idle gap", async ({ page }) => {
    await mountRow(page);
    await page.hover("#a");
    await expect.poll(() => shown(page, "#a-tip"), { timeout: 3000 }).toBe(true);

    await page.hover("#b");
    await expect.poll(() => shown(page, "#b-tip"), { timeout: 150 }).toBe(true);
    const warm = await page.evaluate(() => {
      const content = document.querySelector("#b-tip") as HTMLElement;
      return { instant: content.hasAttribute("data-instant"), transitions: content.getAnimations().length };
    });
    expect(warm).toEqual({ instant: true, transitions: 0 });

    await page.mouse.move(0, 0);
    await expect.poll(() => shown(page, "#b-tip"), { timeout: 3000 }).toBe(false);
    await page.waitForTimeout(600);
    await page.hover("#c");
    await page.waitForTimeout(200);
    expect(await shown(page, "#c-tip"), "a cold tip opened before its delay").toBe(false);
    await expect.poll(() => shown(page, "#c-tip"), { timeout: 3000 }).toBe(true);
    expect(await page.evaluate(() => document.querySelector("#c-tip")?.hasAttribute("data-instant"))).toBe(false);
  });
});

test.describe("Tooltip — inside a paragraph", { tag: "@cross-engine" }, () => {
  test("stays inside the paragraph instead of splitting it", async ({ page }) => {
    const tip = await render(
      Tooltip({
        children: [Tooltip.Trigger({ for: "para-tip", children: "Save" }), Tooltip.Content({ id: "para-tip", children: "Writes the file" })],
      }),
    );
    await mount(page, `<p>text ${tip} more</p>`);

    expect(
      await page.evaluate(() => {
        const paragraph = document.querySelector("p");
        return {
          paragraphs: document.querySelectorAll("p").length,
          keepsTail: paragraph?.textContent?.includes("more") ?? false,
          holdsRoot: paragraph?.querySelector("[data-slot~='tooltip']") !== null,
          holdsContent: paragraph?.querySelector("#para-tip") !== null,
        };
      }),
    ).toEqual({ paragraphs: 1, keepsTail: true, holdsRoot: true, holdsContent: true });
  });
});
