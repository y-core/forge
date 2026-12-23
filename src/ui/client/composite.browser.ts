import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { mount } from "./browser.fixture";

declare global {
  interface Window {
    forgeComposite: typeof import("./composite");
    disposeComposite?: () => void;
    /** Elements `getComputedStyle` was asked about, recorded by the direction-read instrumentation. */
    styleReads: string[];
    /** Selectors `Element.prototype.querySelectorAll` was asked for, recorded by the item-scan instrumentation. */
    itemScans: string[];
    /** Elements `checkVisibility()` was called on, recorded by the observer-cost instrumentation. */
    visibilityChecks: number;
    /** `defaultPrevented` of each keydown once it has bubbled past the composite, recorded at the document. */
    keyPrevented: boolean[];
    revealDeliveries: boolean[];
  }
}

const EXPOSE = { expose: { forgeComposite: "./ui/client/composite" } };

interface ToolbarOptions {
  count?: number;
  labels?: string[];
  disabled?: number[];
  dir?: "ltr" | "rtl";
  activeMarker?: number;
}

function toolbar(options: ToolbarOptions = {}): string {
  const { count = 3, labels, disabled = [], dir = "ltr", activeMarker } = options;
  const names = labels ?? Array.from({ length: count }, (_, i) => `item-${i}`);
  const buttons = names
    .map((label, i) => {
      const flags = [disabled.includes(i) ? "disabled" : "", activeMarker === i ? 'data-composite-item-active=""' : ""].filter(Boolean).join(" ");
      return `<button id="b${i}" data-item ${flags}>${label}</button>`;
    })
    .join("");
  return `<div id="root" dir="${dir}">${buttons}</div>`;
}

async function install(page: Page, options: Record<string, unknown> = {}): Promise<void> {
  await page.evaluate((opts) => {
    const root = document.querySelector<HTMLElement>("#root");
    if (root) window.disposeComposite = window.forgeComposite.mountRovingFocus(root, { items: "[data-item]", ...opts });
  }, options);
}

function focusedId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.id ?? null);
}

function tabIndexes(page: Page): Promise<number[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-item]")].map((el) => el.tabIndex));
}

test.describe("roving tabindex", () => {
  test("makes the whole composite exactly one tab stop", async ({ page }) => {
    await mount(page, toolbar({ count: 4 }), EXPOSE);
    await install(page);

    expect(await tabIndexes(page)).toEqual([0, -1, -1, -1]);
  });

  test("Tab enters the composite once and Tab again leaves it entirely", async ({ page }) => {
    await mount(page, `<button id="before">before</button>${toolbar({ count: 3 })}<button id="after">after</button>`, EXPOSE);
    await install(page);

    await page.focus("#before");
    await page.keyboard.press("Tab");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("Tab");
    expect(await focusedId(page)).toBe("after");
  });

  test("moves the tab stop to the item the user last used", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");
    expect(await tabIndexes(page)).toEqual([-1, 0, -1]);
  });

  test("starts on the item the server marked active rather than the first", async ({ page }) => {
    await mount(page, toolbar({ count: 3, activeMarker: 2 }), EXPOSE);
    await install(page);

    expect(await tabIndexes(page)).toEqual([-1, -1, 0]);
  });
});

test.describe("orientation", () => {
  test("horizontal answers Left/Right and ignores Up/Down", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page, { orientation: "horizontal" });

    await page.focus("#b0");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b1");
  });

  test("vertical answers Up/Down and ignores Left/Right", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page, { orientation: "vertical" });

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("b1");
  });

  test("both answers all four arrows", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page, { orientation: "both" });

    await page.focus("#b0");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("b1");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b2");
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("RTL", () => {
  test("ArrowLeft moves forward and ArrowRight moves back under dir=rtl", async ({ page }) => {
    await mount(page, toolbar({ count: 3, dir: "rtl" }), EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b1");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b0");
  });

  test("reads the direction from the element, not from the page", async ({ page }) => {
    await mount(page, `<div dir="ltr">${toolbar({ count: 3, dir: "rtl" })}</div>`, EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b1");
  });

  test("mirrors under orientation:both too, where the vertical arrows keep their meaning", async ({ page }) => {
    await mount(page, toolbar({ count: 3, dir: "rtl" }), EXPOSE);
    await install(page, { orientation: "both", loop: false });

    await page.focus("#b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b1");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("b2");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b1");
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("b0");
  });

  test("a vertical composite is unmirrored, and its Up/Down still navigate under dir=rtl", async ({ page }) => {
    await mount(page, toolbar({ count: 3, dir: "rtl" }), EXPOSE);
    await install(page, { orientation: "vertical" });

    await page.focus("#b0");
    await page.keyboard.press("ArrowDown");
    expect(await focusedId(page)).toBe("b1");
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b0");
  });

  test("Home, End and typeahead are unaffected by direction", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Apple", "Banana", "Cherry", "Date"], dir: "rtl" }), EXPOSE);
    await install(page, { orientation: "both", typeahead: true });

    await page.focus("#b1");
    await page.keyboard.press("End");
    expect(await focusedId(page)).toBe("b3");
    await page.keyboard.press("Home");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("c");
    expect(await focusedId(page)).toBe("b2");
  });
});

test.describe("the direction read is narrowed to the keys that can consume it", { tag: "@cross-engine" }, () => {
  async function instrumentStyleReads(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.styleReads = [];
      const real = window.getComputedStyle.bind(window);
      window.getComputedStyle = ((el: Element, pseudo?: string | null) => {
        window.styleReads.push((el as HTMLElement).id || el.tagName);
        return real(el, pseudo);
      }) as typeof window.getComputedStyle;
    });
  }

  async function readsWhilePressing(page: Page, key: string): Promise<string[]> {
    await page.evaluate(() => {
      window.styleReads = [];
    });
    await page.keyboard.press(key);
    return page.evaluate(() => window.styleReads);
  }

  test("a horizontal arrow reads it once; Up, Down, Home, End and typeahead never do", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Apple", "Banana", "Cherry"], dir: "rtl" }), EXPOSE);
    await install(page, { orientation: "both", typeahead: true });
    await instrumentStyleReads(page);

    await page.focus("#b0");
    const reads: Record<string, string[]> = {};
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "c", "ArrowLeft", "ArrowRight"]) {
      reads[key] = await readsWhilePressing(page, key);
    }

    expect(reads).toEqual({ ArrowDown: [], ArrowUp: [], Home: [], End: [], c: [], ArrowLeft: ["root"], ArrowRight: ["root"] });
  });

  test("a vertical composite never reads it, not even for a horizontal arrow", async ({ page }) => {
    await mount(page, toolbar({ count: 3, dir: "rtl" }), EXPOSE);
    await install(page, { orientation: "vertical" });
    await instrumentStyleReads(page);

    await page.focus("#b0");
    const reads = { ArrowLeft: await readsWhilePressing(page, "ArrowLeft"), ArrowDown: await readsWhilePressing(page, "ArrowDown") };

    expect(reads).toEqual({ ArrowLeft: [], ArrowDown: [] });
    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("the item scan is narrowed to the keys that can consume it", () => {
  async function instrumentItemScans(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.itemScans = [];
      const real = Element.prototype.querySelectorAll;
      Element.prototype.querySelectorAll = function (this: Element, selector: string) {
        window.itemScans.push(selector);
        return real.call(this, selector);
      } as typeof Element.prototype.querySelectorAll;
    });
  }

  async function scansWhilePressing(page: Page, key: string): Promise<string[]> {
    await page.evaluate(() => {
      window.itemScans = [];
    });
    await page.keyboard.press(key);
    return page.evaluate(() => window.itemScans);
  }

  test("a key outside the claimed set, and a modified arrow, scan nothing; a plain arrow scans on the key and again on focusin", async ({
    page,
  }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b0");
    await instrumentItemScans(page);

    const scans: Record<string, string[]> = {};
    for (const key of ["PageDown", "Escape", "Control+ArrowRight", "ArrowRight"]) {
      scans[key] = await scansWhilePressing(page, key);
    }

    expect(scans).toEqual({ PageDown: [], Escape: [], "Control+ArrowRight": [], ArrowRight: ["[data-item]", "[data-item]"] });
    expect(await focusedId(page)).toBe("b1");
  });

  test("an ordinary character typed into a toolbar's text field scans nothing", async ({ page }) => {
    await mount(
      page,
      '<div id="root"><button id="b0" data-item>Apple</button><input id="field" data-item value="hello"><button id="b2" data-item>Cherry</button></div>',
      EXPOSE,
    );
    await install(page, { typeahead: true });

    await page.focus("#field");
    await page.evaluate(() => document.querySelector<HTMLInputElement>("#field")?.setSelectionRange(0, 0));
    await instrumentItemScans(page);

    expect(await scansWhilePressing(page, "c")).toEqual([]);
    expect(await focusedId(page)).toBe("field");
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>("#field")?.value)).toBe("chello");
  });

  test("a character typed outside a text field still scans, and still jumps", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Apple", "Banana", "Cherry"] }), EXPOSE);
    await install(page, { typeahead: true });

    await page.focus("#b0");
    await instrumentItemScans(page);

    expect(await scansWhilePressing(page, "c")).toEqual(["[data-item]", "[data-item]"]);
    expect(await focusedId(page)).toBe("b2");
  });
});

test.describe("Home / End", () => {
  test("jump to the first and last items", async ({ page }) => {
    await mount(page, toolbar({ count: 4 }), EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.keyboard.press("End");
    expect(await focusedId(page)).toBe("b3");
    await page.keyboard.press("Home");
    expect(await focusedId(page)).toBe("b0");
  });

  test("jump to the first and last ENABLED items", async ({ page }) => {
    await mount(page, toolbar({ count: 4, disabled: [0, 3] }), EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.keyboard.press("End");
    expect(await focusedId(page)).toBe("b2");
    await page.keyboard.press("Home");
    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("disabled items", () => {
  test("skips a natively disabled item", async ({ page }) => {
    await mount(page, toolbar({ count: 3, disabled: [1] }), EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b2");
  });

  test("keeps an aria-disabled item in the ring, where it is focusable but inert", async ({ page }) => {
    await mount(
      page,
      '<div id="root"><button id="b0" data-item>a</button><button id="b1" data-item aria-disabled="true">b</button><button id="b2" data-item>c</button></div>',
      EXPOSE,
    );
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b1");
  });

  test("does not hang when every item is disabled", async ({ page }) => {
    await mount(page, toolbar({ count: 3, disabled: [0, 1, 2] }), EXPOSE);
    await install(page);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("End");
    await page.keyboard.press("Home");
    expect(await focusedId(page)).toBe("");
  });

  test("gives the tab stop to the first enabled item when the first item is disabled", async ({ page }) => {
    await mount(page, toolbar({ count: 3, disabled: [0] }), EXPOSE);
    await install(page);

    expect(await tabIndexes(page)).toEqual([-1, 0, -1]);
  });

  for (const viaAttribute of [false, true]) {
    test(`moves the tab stop off an item disabled at runtime through ${viaAttribute ? "the attribute" : "the property"}`, async ({ page }) => {
      await mount(page, toolbar({ count: 3 }), EXPOSE);
      await install(page);

      await page.evaluate(async (attribute) => {
        const item = document.querySelector<HTMLButtonElement>("#b0");
        if (attribute) item?.setAttribute("disabled", "");
        else if (item) item.disabled = true;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }, viaAttribute);

      expect(await tabIndexes(page)).toEqual([-1, 0, -1]);
    });
  }
});

test.describe("loop", () => {
  test("wraps at both ends when loop is true", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page, { loop: true });

    await page.focus("#b2");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b2");
  });

  test("stops at the ends when loop is false", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page, { loop: false });

    await page.focus("#b2");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b2");
    await page.focus("#b0");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedId(page)).toBe("b0");
  });
});

test.describe("typeahead", () => {
  test("jumps to the item whose text starts with what was typed", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Apple", "Banana", "Cherry"] }), EXPOSE);
    await install(page, { typeahead: true });

    await page.focus("#b0");
    await page.keyboard.press("c");
    expect(await focusedId(page)).toBe("b2");
  });

  test('accumulates a multi-character buffer: "c" lands on Cut, then "co" on Copy', async ({ page }) => {
    await mount(page, toolbar({ labels: ["Cut", "Copy", "Paste"] }), EXPOSE);
    await install(page, { typeahead: true });

    await page.focus("#b2");
    await page.keyboard.press("c");
    expect(await focusedId(page)).toBe("b0");
    await page.keyboard.press("o");
    expect(await focusedId(page)).toBe("b1");
  });

  test("clears the buffer after the timeout so a repeated letter cycles", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Cut", "Copy", "Paste"] }), EXPOSE);
    await install(page, { typeahead: true, typeaheadTimeout: 40 });

    await page.focus("#b2");
    await page.keyboard.press("c");
    expect(await focusedId(page)).toBe("b0");
    await page.waitForTimeout(80);
    await page.keyboard.press("c");
    expect(await focusedId(page)).toBe("b1");
  });

  test("skips disabled items", async ({ page }) => {
    await mount(page, toolbar({ labels: ["Apple", "Apricot", "Cherry"], disabled: [1] }), EXPOSE);
    await install(page, { typeahead: true });

    await page.focus("#b2");
    await page.keyboard.press("a");
    expect(await focusedId(page)).toBe("b0");
  });
});

test.describe("native inputs are never stolen from", () => {
  test("leaves an arrow on a non-ring control inside a plain item container, with no nested composite, to that control", async ({ page }) => {
    const html =
      '<div id="root"><button id="b0" data-item>a</button><div id="group"><select id="pick"><option>x</option><option>y</option></select></div><button id="b2" data-item>c</button></div>';
    await mount(page, html, EXPOSE);
    await install(page, { orientation: "vertical" });

    await page.evaluate(() => {
      window.keyPrevented = [];
      document.addEventListener("keydown", (event) => window.keyPrevented.push(event.defaultPrevented));
    });
    await page.focus("#pick");
    await page.keyboard.press("ArrowDown");

    expect({ prevented: await page.evaluate(() => window.keyPrevented), focused: await focusedId(page) }).toEqual({
      prevented: [false],
      focused: "pick",
    });
  });

  test("leaves an arrow on a control that is not one of the ring's items to that control", async ({ page }) => {
    const html =
      '<div id="root"><button id="b0" data-item>a</button><select id="pick"><option>x</option><option>y</option></select><button id="b2" data-item>c</button></div>';
    await mount(page, html, EXPOSE);
    await install(page, { orientation: "vertical" });

    await page.evaluate(() => {
      window.keyPrevented = [];
      document.addEventListener("keydown", (event) => window.keyPrevented.push(event.defaultPrevented));
    });
    await page.focus("#pick");
    await page.keyboard.press("ArrowDown");

    expect({ prevented: await page.evaluate(() => window.keyPrevented), focused: await focusedId(page) }).toEqual({
      prevented: [false],
      focused: "pick",
    });
  });

  const WITH_INPUT =
    '<div id="root"><button id="b0" data-item>a</button><input id="field" data-item value="hello"><button id="b2" data-item>c</button></div>';

  test("ArrowRight moves the caret inside a text field rather than leaving it", async ({ page }) => {
    await mount(page, WITH_INPUT, EXPOSE);
    await install(page);

    await page.focus("#field");
    await page.evaluate(() => document.querySelector<HTMLInputElement>("#field")?.setSelectionRange(0, 0));
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("field");
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>("#field")?.selectionStart)).toBe(1);
  });

  for (const type of ["email", "number"]) {
    test(`both arrows stay inside a type=${type} field, which has no selection API to consult`, async ({ page }) => {
      const html = `<div id="root"><button id="b0" data-item>a</button><input id="field" type="${type}" data-item><button id="b2" data-item>c</button></div>`;
      await mount(page, html, EXPOSE);
      await install(page);

      await page.focus("#field");
      await page.keyboard.press("ArrowLeft");
      expect(await focusedId(page)).toBe("field");
      await page.keyboard.press("ArrowRight");
      expect(await focusedId(page)).toBe("field");
    });
  }

  test("a type=color swatch leaves the arrows to the ring, having no use for them", async ({ page }) => {
    const html =
      '<div id="root"><button id="b0" data-item>a</button><input id="field" type="color" data-item><button id="b2" data-item>c</button></div>';
    await mount(page, html, EXPOSE);
    await install(page);

    await page.focus("#field");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b2");
  });

  test("ArrowRight at the end of the text leaves the field", async ({ page }) => {
    await mount(page, WITH_INPUT, EXPOSE);
    await install(page);

    await page.focus("#field");
    await page.evaluate(() => {
      const field = document.querySelector<HTMLInputElement>("#field");
      field?.setSelectionRange(field.value.length, field.value.length);
    });
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b2");
  });

  test("Shift+Arrow keeps making a selection instead of navigating", async ({ page }) => {
    await mount(page, WITH_INPUT, EXPOSE);
    await install(page);

    await page.focus("#field");
    await page.evaluate(() => {
      const field = document.querySelector<HTMLInputElement>("#field");
      field?.setSelectionRange(field.value.length, field.value.length);
    });
    await page.keyboard.press("Shift+ArrowLeft");

    expect(await focusedId(page)).toBe("field");
  });

  test("typeahead never fires while a text field has focus", async ({ page }) => {
    await mount(page, WITH_INPUT, EXPOSE);
    await install(page, { typeahead: true });

    await page.focus("#field");
    await page.evaluate(() => {
      const field = document.querySelector<HTMLInputElement>("#field");
      field?.setSelectionRange(field.value.length, field.value.length);
    });
    await page.keyboard.press("c");

    expect(await focusedId(page)).toBe("field");
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>("#field")?.value)).toBe("helloc");
  });

  test("a checkbox is not a text field, so arrows still navigate", async ({ page }) => {
    await mount(
      page,
      '<div id="root"><button id="b0" data-item>a</button><input id="check" type="checkbox" data-item><button id="b2" data-item>c</button></div>',
      EXPOSE,
    );
    await install(page);

    await page.focus("#check");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b2");
  });
});

test.describe("focus restoration", () => {
  test("removing the focused item moves focus to whatever took its place, not to <body>", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.evaluate(() => document.querySelector("#b1")?.remove());
    await expect.poll(() => focusedId(page)).toBe("b2");
  });

  test("removing the last item falls back to the item before it", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b2");
    await page.evaluate(() => document.querySelector("#b2")?.remove());
    await expect.poll(() => focusedId(page)).toBe("b1");
  });

  test("leaves focus in a field inside the root that took it as the last item was removed", async ({ page }) => {
    await mount(page, '<div id="root"><button id="b0" data-item>a</button><button id="b1" data-item>b</button><input id="field"></div>', EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.evaluate(() => {
      document.querySelector("#b1")?.remove();
      document.querySelector<HTMLElement>("#field")?.focus();
    });
    await expect.poll(() => page.evaluate(() => document.querySelector("#b0")?.getAttribute("tabindex"))).toBe("0");
    expect(await focusedId(page)).toBe("field");
  });

  test("leaves focus alone when an unfocused item is removed", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.evaluate(() => document.querySelector("#b2")?.remove());
    expect(await focusedId(page)).toBe("b0");
  });

  test("leaves focus where the user put it when the composite mutates after they left it", async ({ page }) => {
    await mount(page, `${toolbar({ count: 3 })}<input id="editor">`, EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.focus("#editor");
    await page.evaluate(async () => {
      const added = document.createElement("button");
      added.id = "b3";
      added.setAttribute("data-item", "");
      document.querySelector("#root")?.append(added);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await focusedId(page)).toBe("editor");
  });

  test("leaves focus on <body> when the user clicked blank background before the mutation", async ({ page }) => {
    await mount(page, `${toolbar({ count: 3 })}<div id="blank" style="height:200px"></div>`, EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.click("#blank");
    expect(await focusedId(page)).toBe("");
    await page.evaluate(async () => {
      const added = document.createElement("button");
      added.id = "b3";
      added.setAttribute("data-item", "");
      document.querySelector("#root")?.append(added);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  for (const [name, remove] of [
    ["the last-focused item", "#b1"],
    ["every item", "[data-item]"],
  ] as const) {
    test(`leaves focus in an outside input when a swap replaces ${name} after a click on blank background`, async ({ page }) => {
      await mount(page, `${toolbar({ count: 3 })}<div id="blank" style="height:200px"></div><input id="editor">`, EXPOSE);
      await install(page);

      await page.focus("#b1");
      await page.click("#blank");
      await page.focus("#editor");
      await page.evaluate(async (selector) => {
        for (const item of document.querySelectorAll(selector)) item.replaceWith(item.cloneNode(true));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }, remove);

      expect(await focusedId(page)).toBe("editor");
    });
  }

  for (const [name, flag, replace, next] of [
    ["disabled and then removed", "disabled", false, "b2"],
    ["disabled and then replaced by an enabled one", "disabled", true, "b1"],
    ["hidden and then removed", "hidden", false, "b2"],
  ] as const) {
    test(`hands focus on when the focused item is ${name}`, async ({ page }) => {
      await mount(page, toolbar({ count: 3 }), EXPOSE);
      await install(page);

      await page.focus("#b1");
      await page.evaluate((attribute) => document.querySelector("#b1")?.setAttribute(attribute, ""), flag);
      await page.waitForTimeout(100);
      await page.evaluate(
        ([attribute, swap]) => {
          const item = document.querySelector("#b1");
          const fresh = item?.cloneNode(true) as Element;
          fresh.removeAttribute(attribute);
          if (swap) item?.replaceWith(fresh);
          else item?.remove();
        },
        [flag, replace] as const,
      );

      await expect.poll(() => focusedId(page)).toBe(next);
    });
  }

  test("leaves focus on <body> when the last-focused item is removed after a click on blank background", async ({ page }) => {
    await mount(page, `${toolbar({ count: 3 })}<div id="blank" style="height:200px"></div>`, EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.click("#blank");
    await page.evaluate(async () => {
      document.querySelector("#b1")?.remove();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  });

  test("leaves focus in an outside input that took it in the same task that removed the item", async ({ page }) => {
    await mount(page, `${toolbar({ count: 3 })}<input id="editor">`, EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.evaluate(async () => {
      document.querySelector("#b1")?.remove();
      document.querySelector<HTMLElement>("#editor")?.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await focusedId(page)).toBe("editor");
  });

  for (const [name, disable] of [
    ["was removed", false],
    ["was disabled and then removed", true],
  ] as const) {
    test(`forgets an item that ${name} once focus moves outside, so a later change does not pull focus back`, async ({ page }) => {
      await mount(page, `${toolbar({ count: 3 })}<div id="blank" style="height:200px"></div><input id="editor">`, EXPOSE);
      await install(page);

      await page.focus("#b1");
      if (disable) {
        await page.evaluate(() => document.querySelector("#b1")?.setAttribute("disabled", ""));
        await page.waitForTimeout(100);
        await page.focus("#editor");
      } else {
        await page.evaluate(() => {
          document.querySelector("#b1")?.remove();
          document.querySelector<HTMLElement>("#editor")?.focus();
        });
      }
      await page.click("#blank");
      await page.evaluate(async () => {
        document.querySelector("#b1")?.remove();
        const added = document.createElement("button");
        added.setAttribute("data-item", "");
        document.querySelector("#root")?.append(added);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });
  }

  for (const [name, removeFirst] of [
    ["the user left before it was removed", false],
    ["was removed as the user left", true],
  ] as const) {
    test(`forgets an item in a shadow root that ${name}, when focus moved to a sibling there`, async ({ page }) => {
      await mount(page, '<div id="host"></div><div id="blank" style="height:200px"></div>', EXPOSE);
      await page.evaluate(
        (markup) => {
          const shadow = document.querySelector("#host")?.attachShadow({ mode: "open" });
          if (!shadow) return;
          shadow.innerHTML = `${markup}<input id="editor">`;
          window.forgeComposite.mountRovingFocus(shadow.querySelector("#root") as HTMLElement, { items: "[data-item]" });
        },
        toolbar({ count: 3 }),
      );

      await page.evaluate((first) => {
        const shadow = document.querySelector("#host")?.shadowRoot;
        const item = shadow?.querySelector<HTMLElement>("#b1");
        item?.focus();
        if (first) item?.remove();
        shadow?.querySelector<HTMLElement>("#editor")?.focus();
      }, removeFirst);
      await page.click("#blank");
      await page.evaluate(async () => {
        const shadow = document.querySelector("#host")?.shadowRoot;
        shadow?.querySelector("#b1")?.remove();
        const added = document.createElement("button");
        added.setAttribute("data-item", "");
        shadow?.querySelector("#root")?.append(added);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });
  }

  test("adopts items added after mount, because items are resolved live", async ({ page }) => {
    await mount(page, toolbar({ count: 2 }), EXPOSE);
    await install(page);

    await page.evaluate(() => {
      const added = document.createElement("button");
      added.id = "b2";
      added.setAttribute("data-item", "");
      added.textContent = "added";
      document.querySelector("#root")?.append(added);
    });

    await page.focus("#b1");
    await page.keyboard.press("ArrowRight");
    expect(await focusedId(page)).toBe("b2");
  });
});

test.describe("items that are in the DOM but not rendered", () => {
  test("skips a hidden item entirely", async ({ page }) => {
    await mount(
      page,
      '<div id="root"><button id="b0" data-item>0</button><button id="b1" data-item hidden>1</button><button id="b2" data-item>2</button></div>',
      EXPOSE,
    );
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b2");
  });

  test("skips items inside a display:none subtree", async ({ page }) => {
    const html =
      '<div id="root"><button id="b0" data-item>0</button>' +
      '<div style="display:none"><button id="nested" data-item>nested</button></div>' +
      '<button id="b2" data-item>2</button></div>';
    await mount(page, html, EXPOSE);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("End");

    expect(await focusedId(page)).toBe("b2");
  });

  test("adopts an item the moment it becomes visible", async ({ page }) => {
    await mount(page, '<div id="root"><button id="b0" data-item>0</button><button id="b1" data-item hidden>1</button></div>', EXPOSE);
    await install(page);

    await page.evaluate(() => document.querySelector("#b1")?.removeAttribute("hidden"));
    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("exactly one tab stop survives a change of membership, with no focus move to repair it", { tag: "@cross-engine" }, () => {
  async function instrumentReveals(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.revealDeliveries = [];
      const Real = window.IntersectionObserver;
      window.IntersectionObserver = class extends Real {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super((entries, observer) => {
            callback(entries, observer);
            window.revealDeliveries.push(entries.at(-1)?.isIntersecting ?? false);
          }, options);
        }
      };
    });
  }

  function revealDeliveries(page: Page): Promise<boolean[]> {
    return page.evaluate(() => window.revealDeliveries);
  }

  test("re-normalizes the ring when an item is appended with focus outside", async ({ page }) => {
    await mount(page, toolbar({ count: 2 }), EXPOSE);
    await install(page);

    await page.evaluate(async () => {
      const added = document.createElement("button");
      added.id = "b2";
      added.setAttribute("data-item", "");
      document.querySelector("#root")?.append(added);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await tabIndexes(page)).toEqual([0, -1, -1]);
  });

  test("writes the designated stop when the reveal happens above the root, where no mutation reaches", async ({ page }) => {
    const items =
      '<button id="b0" data-item>0</button><button id="b1" data-item>1</button><button id="b2" data-item data-composite-item-active>2</button>';
    await mount(page, `<details id="panel"><summary>more</summary><div id="root">${items}</div></details>`, EXPOSE);
    await install(page);
    expect(await tabIndexes(page)).toEqual([0, 0, 0]);

    await page.evaluate(() => document.querySelector<HTMLDetailsElement>("#panel")?.setAttribute("open", ""));

    await expect.poll(() => tabIndexes(page)).toEqual([-1, -1, 0]);
  });

  test("an intersection change never takes the stop back off the item the user arrowed to", async ({ page }) => {
    await mount(page, '<div id="root"></div><div style="height:200vh"></div>', EXPOSE);
    await instrumentReveals(page);
    await install(page);
    await expect.poll(() => revealDeliveries(page)).not.toHaveLength(0);

    await page.evaluate(async () => {
      const root = document.querySelector("#root");
      for (let i = 0; i < 3; i += 1) {
        const item = document.createElement("button");
        item.id = `b${i}`;
        item.setAttribute("data-item", "");
        root?.append(item);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await page.focus("#b2");
    await page.evaluate(() => {
      window.revealDeliveries = [];
      window.scrollTo(0, document.body.scrollHeight);
    });
    await expect.poll(() => revealDeliveries(page)).toContain(false);

    expect(await tabIndexes(page)).toEqual([-1, -1, 0]);
  });

  test("writes the ring's first stop when a composite hidden at mount is revealed", async ({ page }) => {
    await mount(page, '<div id="root" hidden><button id="b0" data-item>0</button><button id="b1" data-item>1</button></div>', EXPOSE);
    await install(page);

    await page.evaluate(async () => {
      document.querySelector("#root")?.removeAttribute("hidden");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await tabIndexes(page)).toEqual([0, -1]);
  });

  test("keeps the stop on the item focused before a reveal from above the root is observed", async ({ page }) => {
    await mount(
      page,
      '<div id="panel" hidden><div id="root"><button id="b0" data-item>0</button><button id="b1" data-item>1</button><button id="b2" data-item>2</button></div></div>',
      EXPOSE,
    );
    await instrumentReveals(page);
    await install(page, { orientation: "vertical" });

    await page.evaluate(() => {
      window.revealDeliveries = [];
      document.querySelector("#panel")?.removeAttribute("hidden");
      document.querySelector<HTMLElement>("#b2")?.focus();
    });
    await expect.poll(() => revealDeliveries(page)).not.toHaveLength(0);

    expect(await tabIndexes(page)).toEqual([-1, -1, 0]);
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("b1");
  });

  test("keeps the stop on the item focused before the root's own reveal is observed", async ({ page }) => {
    await mount(
      page,
      '<div id="root" hidden><button id="b0" data-item>0</button><button id="b1" data-item>1</button><button id="b2" data-item>2</button></div>',
      EXPOSE,
    );
    await instrumentReveals(page);
    await install(page, { orientation: "vertical" });

    await page.evaluate(() => {
      window.revealDeliveries = [];
      document.querySelector("#root")?.removeAttribute("hidden");
      document.querySelector<HTMLElement>("#b2")?.focus();
    });
    await expect.poll(() => revealDeliveries(page)).not.toHaveLength(0);

    expect(await tabIndexes(page)).toEqual([-1, -1, 0]);
    await page.keyboard.press("ArrowUp");
    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("nested composites", () => {
  const NESTED =
    '<div id="root"><button id="o0" data-item>o0</button>' +
    '<div id="inner"><button id="i0" data-inner>i0</button><button id="i1" data-inner>i1</button></div>' +
    '<button id="o1" data-item>o1</button></div>';

  async function installBoth(page: Page): Promise<void> {
    await install(page, { orientation: "both" });
    await page.evaluate(() => {
      const inner = document.querySelector<HTMLElement>("#inner");
      if (inner) window.forgeComposite.mountRovingFocus(inner, { items: "[data-inner]", orientation: "vertical" });
    });
  }

  test("the inner composite keeps the key its outer parent would also have claimed", async ({ page }) => {
    await mount(page, NESTED, EXPOSE);
    await installBoth(page);

    await page.focus("#i0");
    await page.keyboard.press("ArrowDown");

    expect(await focusedId(page)).toBe("i1");
  });

  test("a key the inner composite does not claim still reaches the outer one", async ({ page }) => {
    await mount(page, NESTED, EXPOSE);
    await installBoth(page);

    await page.focus("#i0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("o1");
  });
});

test.describe("disposer", () => {
  test("removes every listener it installed", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.evaluate(() => window.disposeComposite?.());
    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b0");
  });

  test("stops restoring focus after disposal", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);

    await page.focus("#b1");
    await page.evaluate(() => {
      window.disposeComposite?.();
      document.querySelector("#b1")?.remove();
    });

    expect(await focusedId(page)).toBe("");
  });
});

test.describe("idempotence per root", () => {
  test("a second mount on the same root moves focus once, not twice", async ({ page }) => {
    await mount(page, toolbar({ count: 4 }), EXPOSE);
    await install(page);
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b1");
  });

  test("the disposer from a repeat mount tears down the one controller there is", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);
    await install(page);

    await page.evaluate(() => window.disposeComposite?.());
    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b0");
  });

  test("mounting again after disposal installs a live controller", async ({ page }) => {
    await mount(page, toolbar({ count: 3 }), EXPOSE);
    await install(page);
    await page.evaluate(() => window.disposeComposite?.());
    await install(page);

    await page.focus("#b0");
    await page.keyboard.press("ArrowRight");

    expect(await focusedId(page)).toBe("b1");
  });
});

test.describe("the observer defers the visibility scan behind a membership test", { tag: "@cross-engine" }, () => {
  async function instrumentVisibility(page: Page): Promise<void> {
    await page.evaluate(() => {
      window.visibilityChecks = 0;
      const real = Element.prototype.checkVisibility;
      Element.prototype.checkVisibility = function (this: Element, options?: CheckVisibilityOptions) {
        window.visibilityChecks += 1;
        return real.call(this, options);
      } as typeof Element.prototype.checkVisibility;
    });
  }

  test("costs nothing per mutation that cannot have changed the ring's membership", async ({ page }) => {
    await mount(page, toolbar({ count: 20 }), EXPOSE);
    await install(page);
    await page.focus("#b0");
    await instrumentVisibility(page);

    await page.evaluate(async () => {
      const root = document.querySelector("#root") as HTMLElement;
      for (let write = 0; write < 10; write += 1) {
        root.appendChild(document.createElement("span"));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    expect(await page.evaluate(() => window.visibilityChecks)).toBe(0);
  });

  test("still runs the full scan for the removal it exists for", async ({ page }) => {
    await mount(page, toolbar({ count: 20 }), EXPOSE);
    await install(page);
    await page.focus("#b0");
    await instrumentVisibility(page);

    await page.evaluate(async () => {
      document.querySelector("#b0")?.remove();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await page.evaluate(() => window.visibilityChecks)).toBeGreaterThan(0);
    expect(await focusedId(page)).toBe("b1");
  });
});
