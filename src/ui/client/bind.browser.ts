import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { render } from "../../testing/render";
import { Slider } from "../controls/slider";
import { ToggleGroup } from "../controls/toggle-group";
import { Resumable } from "../server/resumable";
import { mount } from "./browser.fixture";

declare global {
  interface Window {
    forgeBind: typeof import("./bind");
    forgeResume: typeof import("./resume");
    forgeSignal: typeof import("./signal");
    forgeSignals: typeof import("./signal-record");
    demoSignals: import("./types").SignalRecord<{ choice: unknown }>;
    nameSignals: import("./types").SignalRecord<{ name: string }>;
    lastValue?: unknown;
  }
}

const EXPOSE = {
  expose: {
    forgeBind: "./ui/client/bind",
    forgeResume: "./ui/client/resume",
    forgeSignal: "./ui/client/signal",
    forgeSignals: "./ui/client/signal-record",
  },
};

/** The real bound group: `controls/ToggleGroup` inside a `Resumable` scope. */
function groupMarkup(type: "single" | "multiple", pressed: number[] = []): Promise<string> {
  return render(
    Resumable({
      name: "demo",
      children: ToggleGroup({
        label: "Alignment",
        type,
        children: ["alpha", "beta", "gamma"].map((value, i) =>
          ToggleGroup.Item({ id: `i${i}`, bind: "choice", type, value, pressed: pressed.includes(i), children: value }),
        ),
      }),
    }),
  );
}

/** An eager scope whose whole setup is `bindControls`, then start the runtime. */
async function install(page: Page, initial: unknown): Promise<void> {
  await page.evaluate((seed) => {
    const signals = window.forgeSignals.createSignalRecord({ choice: seed });
    window.demoSignals = signals;
    window.forgeResume.registerScope("demo", { eager: true, setup: ({ root }) => window.forgeBind.bindControls(root, signals) });
    window.forgeResume.resume();
    window.forgeSignal.createEffect(() => {
      window.lastValue = signals.choice.value;
    });
  }, initial);
}

/** Whether each item's own input is checked — the state a native group actually carries. */
function pressedState(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>("[data-slot~='toggle-group-input']")].map((el) => el.checked));
}

/** `aria-pressed` and `data-pressed`, for the button surrogates the repaint test builds by hand. */
function surrogateState(page: Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-slot~='toggle-group-item']")].map((el) => ({
      aria: el.getAttribute("aria-pressed"),
      data: el.hasAttribute("data-pressed"),
    })),
  );
}

/** Clicks an item by its label: the input itself is `sr-only`, so it is the label a user hits. */
function clickItem(page: Page, index: number): Promise<void> {
  return page.click(`label:has(#i${index})`);
}

/** Moves the rendered group into a chain of `depth` open shadow roots hung under the scope root. */
async function intoShadow(page: Page, depth = 1): Promise<void> {
  await page.evaluate((levels) => {
    const group = document.querySelector("[data-slot~='toggle-group']") as HTMLElement;
    let parent: ParentNode = document.querySelector("[data-scope]") as HTMLElement;
    for (let i = 0; i < levels; i += 1) {
      const host = document.createElement("div");
      host.className = "host";
      parent.append(host);
      parent = host.attachShadow({ mode: "open" });
    }
    parent.append(group);
  }, depth);
}

/** `pressedState`, read through however many open shadow roots the fixture nested the group behind. */
function shadowPressedState(page: Page) {
  return page.evaluate(() => {
    let tree: ParentNode = document;
    for (let host = tree.querySelector<HTMLElement>(".host"); host?.shadowRoot; host = tree.querySelector<HTMLElement>(".host")) {
      tree = host.shadowRoot;
    }
    return [...tree.querySelectorAll<HTMLInputElement>("[data-slot~='toggle-group-input']")].map((el) => el.checked);
  });
}

/** Clicks an element that the shadow chain hides from `page.click`'s own retargeting. */
async function clickInShadow(page: Page, selector: string): Promise<void> {
  await page.evaluate((target) => {
    let tree: ParentNode = document;
    for (let host = tree.querySelector<HTMLElement>(".host"); host?.shadowRoot; host = tree.querySelector<HTMLElement>(".host")) {
      tree = host.shadowRoot;
    }
    tree.querySelector<HTMLElement>(target)?.click();
  }, selector);
}

test.describe("bindControls, on a button group — single selection", () => {
  test("a click presses the clicked item and clears the previously pressed one", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await install(page, "alpha");

    await clickItem(page, 2);

    expect(await pressedState(page)).toEqual([false, false, true]);
  });

  test("writes the clicked item's value into the signal", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await install(page, "alpha");

    await clickItem(page, 1);

    expect(await page.evaluate(() => window.lastValue)).toBe("beta");
  });

  test("leaves exactly one item checked, the one the signal names", async ({ page }) => {
    await mount(page, await groupMarkup("single", [1]), EXPOSE);
    await install(page, "beta");

    await clickItem(page, 0);

    expect(await pressedState(page)).toEqual([true, false, false]);
    expect(await page.evaluate(() => window.lastValue)).toBe("alpha");
  });

  test("a click on an inner child still resolves the item", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await page.evaluate(() => {
      const inner = document.createElement("span");
      inner.id = "inner";
      inner.textContent = "x";
      document.querySelector("#i2")?.closest("label")?.append(inner);
    });
    await install(page, "alpha");

    await page.click("#inner");

    expect(await page.evaluate(() => window.lastValue)).toBe("gamma");
  });
});

test.describe("bindControls, on a button group — multiple selection", () => {
  test("toggles only the clicked item and leaves its siblings alone", async ({ page }) => {
    await mount(page, await groupMarkup("multiple", [0]), EXPOSE);
    await install(page, ["alpha"]);

    await clickItem(page, 2);

    expect(await pressedState(page)).toEqual([true, false, true]);
  });

  test("un-presses an item that was already pressed", async ({ page }) => {
    await mount(page, await groupMarkup("multiple", [0, 1]), EXPOSE);
    await install(page, ["alpha", "beta"]);

    await clickItem(page, 0);

    expect(await page.evaluate(() => window.lastValue)).toEqual(["beta"]);
  });

  test("writes the full set of pressed values", async ({ page }) => {
    await mount(page, await groupMarkup("multiple", []), EXPOSE);
    await install(page, []);

    await clickItem(page, 0);
    await clickItem(page, 2);

    expect(await page.evaluate(() => window.lastValue)).toEqual(["alpha", "gamma"]);
  });
});

test.describe("bindControls, on a button group — scoping", () => {
  // Two groups over one field are two *views* of one value, so they cannot disagree. Under the old
  // design pressed state lived in the DOM, so each group kept its own answer and they could.
  test("two groups bound to one field stay in lockstep", async ({ page }) => {
    const two = await render(
      Resumable({
        name: "demo",
        children: [
          ToggleGroup({
            label: "Alignment",
            children: ["a1", "a2"].map((value, i) => ToggleGroup.Item({ id: `a${i}`, bind: "choice", value, pressed: i === 0, children: value })),
          }),
          // A distinct `name` over the same `bind`: two *views* of one field, which native radios
          // would otherwise collapse into a single group where only one item can be checked at all.
          ToggleGroup({
            label: "Alignment",
            children: ["a1", "a2"].map((value, i) =>
              ToggleGroup.Item({ id: `b${i}`, bind: "choice", name: "choice-b", value, pressed: i === 0, children: value }),
            ),
          }),
        ],
      }),
    );
    await mount(page, two, EXPOSE);
    await install(page, "a1");

    await page.click("label:has(#a1)");

    const pressedIds = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement>("[data-slot~='toggle-group-input']")]
        .filter((el) => el.checked)
        .map((el) => el.id)
        .sort(),
    );
    expect(pressedIds, "the second group kept a stale answer of its own").toEqual(["a1", "b1"]);
    expect(await page.evaluate(() => window.lastValue)).toBe("a2");
  });

  test("two groups bound to different fields move independently", async ({ page }) => {
    const two = await render(
      Resumable({
        name: "demo",
        children: [
          ToggleGroup({
            label: "Alignment",
            children: ["a1", "a2"].map((value, i) => ToggleGroup.Item({ id: `a${i}`, bind: "choice", value, pressed: i === 0, children: value })),
          }),
          ToggleGroup({
            label: "Alignment",
            children: ["b1", "b2"].map((value, i) => ToggleGroup.Item({ id: `b${i}`, bind: "other", value, pressed: i === 0, children: value })),
          }),
        ],
      }),
    );
    await mount(page, two, EXPOSE);
    await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ choice: "a1", other: "b1" });
      window.forgeResume.registerScope("demo", { eager: true, setup: ({ root }) => window.forgeBind.bindControls(root, signals) });
      window.forgeResume.resume();
    });

    await page.click("label:has(#a1)");

    const pressedIds = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement>("[data-slot~='toggle-group-input']")]
        .filter((el) => el.checked)
        .map((el) => el.id)
        .sort(),
    );
    expect(pressedIds, "moving `choice` disturbed the group bound to `other`").toEqual(["a1", "b0"]);
  });

  test("ignores a click that resolves no bound item", async ({ page }) => {
    await mount(page, `${await groupMarkup("single", [0])}<button id="outside">x</button>`, EXPOSE);
    await install(page, "alpha");

    await page.click("#outside");

    expect(await page.evaluate(() => window.lastValue)).toBe("alpha");
  });

  test("ignores a field the signal record does not declare", async ({ page }) => {
    const html = await render(
      Resumable({
        name: "demo",
        children: ToggleGroup({ label: "Alignment", children: ToggleGroup.Item({ id: "i0", bind: "unknown", value: "x", children: "x" }) }),
      }),
    );
    await mount(page, html, EXPOSE);
    await install(page, "alpha");

    await clickItem(page, 0);

    expect(await page.evaluate(() => window.lastValue)).toBe("alpha");
  });
});

test.describe("bindControls — realm and shadow safety", () => {
  test("binds a control that lives inside an open shadow root", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await intoShadow(page);
    await install(page, "alpha");

    await clickInShadow(page, "#i2");

    expect(await page.evaluate(() => window.lastValue), "the retargeted event resolved to the host, not the item").toBe("gamma");
  });

  test("repaints a control inside an open shadow root", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await intoShadow(page);
    await install(page, "alpha");

    await clickInShadow(page, "#i2");

    expect(await shadowPressedState(page)).toEqual([false, false, true]);
  });

  test("repaints a control nested two shadow roots deep", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await intoShadow(page, 2);
    await install(page, "alpha");

    await clickInShadow(page, "#i2");

    expect(await shadowPressedState(page)).toEqual([false, false, true]);
  });

  test("repaints a light-DOM control while a shadow host sits under the same root", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.className = "host";
      (document.querySelector("[data-scope]") as HTMLElement).append(host);
      host.attachShadow({ mode: "open" });
    });
    await install(page, "alpha");

    await clickItem(page, 2);

    expect(await pressedState(page)).toEqual([false, false, true]);
  });

  test("a signal write repaints a shadow-dwelling control that was never clicked", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await intoShadow(page);
    await install(page, "alpha");

    await page.evaluate(() => {
      window.demoSignals.choice.value = "gamma";
    });

    expect(await shadowPressedState(page)).toEqual([false, false, true]);
  });

  test("binds a control from another realm, which instanceof Node rejects", async ({ page }) => {
    await mount(page, `<iframe id="frame" srcdoc="<div id='root'></div>"></iframe>`, EXPOSE);

    // `resume()` scans the top document, so the frame's control is bound by calling `bindControls`
    // directly rather than through a registered scope.
    const result = await page.evaluate(async () => {
      const frame = document.querySelector<HTMLIFrameElement>("#frame");
      if (!frame) return null;
      if (!frame.contentDocument?.querySelector("#root")) {
        await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      }
      const frameDoc = frame.contentDocument;
      const root = frameDoc?.querySelector<HTMLElement>("#root");
      if (!frameDoc || !root) return null;

      const item = frameDoc.createElement("button");
      item.dataset.field = "choice";
      item.dataset.value = "gamma";
      root.append(item);

      const signals = window.forgeSignals.createSignalRecord({ choice: "alpha" });
      window.forgeBind.bindControls(root, signals);
      item.click();

      return { value: signals.choice.value, isNodeInThisRealm: item instanceof Node };
    });

    expect(result).toEqual({ value: "gamma", isNodeInThisRealm: false });
  });
});

test.describe("bindControls — controls whose value setter is not a plain string", () => {
  // The `value` setter on a file input throws `InvalidStateError` for anything but `""`, and
  // `createEffect` rethrows on its first run, which would leave every sibling control unbound.
  test("binds the siblings of a file input rather than aborting the whole scope", async ({ page }) => {
    await mount(
      page,
      `<div data-scope="demo"><input id="pick" type="file" data-field="upload"><input id="note" data-field="choice"></div>`,
      EXPOSE,
    );

    const bound = await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ choice: "alpha", upload: "" });
      const root = document.querySelector("[data-scope]") as HTMLElement;
      try {
        window.forgeBind.bindControls(root, signals);
      } catch (error) {
        return { threw: String(error), note: null };
      }
      const note = document.querySelector<HTMLInputElement>("#note");
      if (!note) return { threw: null, note: null };
      note.value = "beta";
      note.dispatchEvent(new Event("input", { bubbles: true }));
      return { threw: null, note: signals.choice.value };
    });

    expect(bound).toEqual({ threw: null, note: "beta" });
    expect(await page.evaluate(() => document.querySelector<HTMLInputElement>("#pick")?.value)).toBe("");
  });

  test("paints a multi-select per option, keeping the selection the array names", async ({ page }) => {
    const options = ["a", "b", "c"].map((value) => `<option value="${value}">${value}</option>`).join("");
    await mount(page, `<div data-scope="demo"><select id="pick" multiple data-field="choice">${options}</select></div>`, EXPOSE);

    const selected = await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ choice: ["a"] as string[] });
      window.forgeBind.bindControls(document.querySelector("[data-scope]") as HTMLElement, signals);
      signals.choice.value = ["b", "c"];
      const pick = document.querySelector<HTMLSelectElement>("#pick");
      return pick ? [...pick.selectedOptions].map((option) => option.value) : null;
    });

    expect(selected, "the array was assigned as one comma-joined value, matching no option").toEqual(["b", "c"]);
  });

  test("reads a multi-select's change back into the signal", async ({ page }) => {
    const options = ["a", "b", "c"].map((value) => `<option value="${value}">${value}</option>`).join("");
    await mount(page, `<div data-scope="demo"><select id="pick" multiple data-field="choice">${options}</select></div>`, EXPOSE);

    const read = await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ choice: ["a"] as string[] });
      window.forgeBind.bindControls(document.querySelector("[data-scope]") as HTMLElement, signals);
      const pick = document.querySelector<HTMLSelectElement>("#pick");
      if (!pick) return null;
      for (const option of pick.options) option.selected = option.value !== "a";
      pick.dispatchEvent(new Event("change", { bubbles: true }));
      return signals.choice.value;
    });

    expect(read).toEqual(["b", "c"]);
  });

  test("does not refill a numeric field the reader has cleared", async ({ page }) => {
    await mount(page, `<div data-scope="demo"><input id="qty" type="number" value="3" data-field="choice"></div>`, EXPOSE);

    const after = await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ choice: 3 });
      window.forgeBind.bindControls(document.querySelector("[data-scope]") as HTMLElement, signals);
      const qty = document.querySelector<HTMLInputElement>("#qty");
      if (!qty) return null;
      qty.value = "";
      qty.dispatchEvent(new Event("input", { bubbles: true }));
      return { field: qty.value, signal: signals.choice.value };
    });

    expect(after, "clearing the field wrote 0 into the signal, which painted a 0 straight back").toEqual({ field: "", signal: Number.NaN });
  });
});

test.describe("bindControls — the signal is the state and the DOM is a paint of it", () => {
  // Impossible under the old design: pressed state lived in the DOM, so a repaint that wiped the
  // markup destroyed the only copy of it. The signal now outlives the elements.
  test("a signal-driven repaint restores aria-pressed after replaceChildren wipes it", async ({ page }) => {
    await mount(page, await groupMarkup("single", [0]), EXPOSE);
    await install(page, "alpha");

    await clickItem(page, 2);
    expect(await page.evaluate(() => window.lastValue)).toBe("gamma");

    // Rebuild the group from scratch, exactly as an htmx swap or a template re-render would.
    await page.evaluate(() => {
      const group = document.querySelector("[data-slot~='toggle-group']") as HTMLElement;
      group.replaceChildren(
        ...["alpha", "beta", "gamma"].map((value, i) => {
          const button = document.createElement("button");
          button.id = `i${i}`;
          button.type = "button";
          button.setAttribute("data-slot", "toggle-group-item");
          button.dataset.field = "choice";
          button.dataset.value = value;
          button.setAttribute("aria-pressed", "false");
          button.textContent = value;
          return button;
        }),
      );
    });

    expect(await surrogateState(page), "the wipe left every item unpressed, as it must for this to mean anything").toEqual([
      { aria: "false", data: false },
      { aria: "false", data: false },
      { aria: "false", data: false },
    ]);

    // Nothing re-mounts and nothing reads the DOM back: touching the signal repaints from the
    // state, and the state still says gamma.
    await page.evaluate(() => window.forgeSignals);
    await page.click("#i1");
    expect(await page.evaluate(() => window.lastValue)).toBe("beta");
    expect(await surrogateState(page)).toEqual([
      { aria: "false", data: false },
      { aria: "true", data: true },
      { aria: "false", data: false },
    ]);
  });
});

/** Binds the `demo` scope's `name` field directly, keeping the signal on `window` for {@link nameAgreement}. */
function bindName(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.nameSignals = window.forgeSignals.createSignalRecord({ name: "ada" });
    window.forgeBind.bindControls(document.querySelector("[data-scope='demo']") as HTMLElement, window.nameSignals);
  });
}

function nameAgreement(page: Page): Promise<{ input: string | undefined; signal: string }> {
  return page.evaluate(() => ({ input: document.querySelector<HTMLInputElement>("#name")?.value, signal: window.nameSignals.name.value }));
}

test.describe("bindControls — the bound Slider's readout", () => {
  test("a signal write repaints the readout along with the range input", async ({ page }) => {
    const html = await render(Resumable({ name: "demo", children: Slider({ bind: "fov", min: 1, max: 120, value: 60, output: true }) }));
    await mount(page, html, EXPOSE);

    const painted = await page.evaluate(() => {
      const signals = window.forgeSignals.createSignalRecord({ fov: 60 });
      window.forgeBind.bindControls(document.querySelector("[data-scope='demo']") as HTMLElement, signals);
      signals.fov.value = 90;
      return {
        input: document.querySelector<HTMLInputElement>("[data-slot~='slider']")?.value,
        output: document.querySelector("[data-slot~='slider-output']")?.textContent,
      };
    });

    expect(painted).toEqual({ input: "90", output: "90" });
  });

  test("a drag moves the readout with no slider scope registered", async ({ page }) => {
    const html = await render(Resumable({ name: "demo", children: Slider({ bind: "fov", min: 1, max: 120, value: 60, output: true }) }));
    await mount(page, html, EXPOSE);
    await page.evaluate(() => {
      window.forgeBind.bindControls(
        document.querySelector("[data-scope='demo']") as HTMLElement,
        window.forgeSignals.createSignalRecord({ fov: 60 }),
      );
    });

    await page.fill("[data-slot~='slider']", "90");

    await expect.poll(() => page.locator("[data-slot~='slider-output']").textContent()).toBe("90");
  });
});

test.describe("bindControls — a scripted reset of a form the root wraps", () => {
  test("repaints the reverted control from the signal", async ({ page }) => {
    await mount(page, `<div data-scope="demo"><form id="f"><input id="name" value="ada" data-field="name"></form></div>`, EXPOSE);
    await bindName(page);
    await page.fill("#name", "edited");

    await page.evaluate(() => document.querySelector<HTMLFormElement>("#f")?.reset());

    await expect.poll(() => nameAgreement(page)).toEqual({ input: "edited", signal: "edited" });
  });
});

test.describe("bindControls — a reset the reader clicks", { tag: "@cross-engine" }, () => {
  test("repaints after the revert when the form wraps the root", async ({ page }) => {
    await mount(
      page,
      `<form id="f"><div data-scope="demo"><input id="name" value="ada" data-field="name"></div><button id="r" type="reset">Reset</button></form>`,
      EXPOSE,
    );
    await bindName(page);
    await page.fill("#name", "edited");

    await page.click("#r");

    await expect.poll(() => nameAgreement(page)).toEqual({ input: "edited", signal: "edited" });
  });

  test("repaints after the revert when the root wraps the form", async ({ page }) => {
    await mount(
      page,
      `<div data-scope="demo"><form id="f"><input id="name" value="ada" data-field="name"><button id="r" type="reset">Reset</button></form></div>`,
      EXPOSE,
    );
    await bindName(page);
    await page.fill("#name", "edited");

    await page.click("#r");

    await expect.poll(() => nameAgreement(page)).toEqual({ input: "edited", signal: "edited" });
  });
});

test.describe("bindControls — events that stay inside a shadow root", () => {
  test("a non-composed change on a shadow-root checkbox updates the signal", async ({ page }) => {
    await mount(page, `<div data-scope="demo"><div id="host"></div></div>`, EXPOSE);

    const value = await page.evaluate(() => {
      const shadow = document.querySelector("#host")?.attachShadow({ mode: "open" });
      if (!shadow) return null;
      shadow.innerHTML = `<input id="on" type="checkbox" data-field="on">`;
      const signals = window.forgeSignals.createSignalRecord({ on: false });
      window.forgeBind.bindControls(document.querySelector("[data-scope='demo']") as HTMLElement, signals);
      const box = shadow.querySelector<HTMLInputElement>("#on");
      if (!box) return null;
      box.checked = true;
      box.dispatchEvent(new Event("change", { bubbles: true }));
      return signals.on.value;
    });

    expect(value).toBe(true);
  });

  test("a scripted reset of a shadow-root form repaints the reverted control from the signal", async ({ page }) => {
    await mount(page, `<div data-scope="demo"><div id="host"></div></div>`, EXPOSE);
    await page.evaluate(() => {
      const shadow = document.querySelector("#host")?.attachShadow({ mode: "open" });
      if (!shadow) return;
      shadow.innerHTML = `<form id="f"><input id="name" value="ada" data-field="name"></form>`;
      window.nameSignals = window.forgeSignals.createSignalRecord({ name: "ada" });
      window.forgeBind.bindControls(document.querySelector("[data-scope='demo']") as HTMLElement, window.nameSignals);
      const input = shadow.querySelector<HTMLInputElement>("#name");
      if (!input) return;
      input.value = "edited";
      input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      shadow.querySelector<HTMLFormElement>("#f")?.reset();
    });

    await expect
      .poll(() =>
        page.evaluate(() => ({
          input: document.querySelector("#host")?.shadowRoot?.querySelector<HTMLInputElement>("#name")?.value,
          signal: window.nameSignals.name.value,
        })),
      )
      .toEqual({ input: "edited", signal: "edited" });
  });
});
