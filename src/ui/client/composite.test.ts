import { describe, expect, it } from "bun:test";

import { canTakeFocus, isDisabled, isNativeInput, mountRovingFocus } from "./composite";
import { FakeEvent, createFakeTree } from "./dom.fixture";
import type { FakeElement } from "./dom.fixture";

const target = (props: Record<string, unknown>) => ({ nodeType: 1, ...props }) as unknown as EventTarget;

describe("isNativeInput", () => {
  it("claims a textarea outright", () => {
    expect(isNativeInput(target({ tagName: "TEXTAREA" }))).toBe(true);
  });

  it("claims a text field whatever its type, including one with no selection API at all", () => {
    for (const type of ["text", "search", "email", "number", "date", "time", "range", undefined]) {
      expect([type, isNativeInput(target({ tagName: "INPUT", type }))]).toEqual([type, true]);
    }
  });

  it("leaves the arrows to the ring for the types that have no use for them", () => {
    for (const type of ["checkbox", "radio", "button", "submit", "reset", "image", "file", "hidden", "color"]) {
      expect([type, isNativeInput(target({ tagName: "INPUT", type }))]).toEqual([type, false]);
    }
  });

  it("rejects a non-input element, a text node and null", () => {
    expect(isNativeInput(target({ tagName: "DIV" }))).toBe(false);
    expect(isNativeInput({ nodeType: 3, tagName: "INPUT" } as unknown as EventTarget)).toBe(false);
    expect(isNativeInput(null)).toBe(false);
  });
});

describe("isDisabled", () => {
  it("is false for a plain enabled element", () => {
    const { el } = createFakeTree();
    expect(isDisabled(el("BUTTON") as unknown as HTMLElement)).toBe(false);
  });

  it("reads the disabled property", () => {
    const { el } = createFakeTree();
    const button = el("BUTTON");
    button.disabled = true;
    expect(isDisabled(button as unknown as HTMLElement)).toBe(true);
  });

  it("reads aria-disabled, so a focusable-but-inert item still counts", () => {
    const { el } = createFakeTree();
    expect(isDisabled(el("BUTTON", { "aria-disabled": "true" }) as unknown as HTMLElement)).toBe(true);
  });

  it("keeps an aria-disabled item in the ring while still calling it inert", () => {
    const { el } = createFakeTree();
    const item = el("BUTTON", { "aria-disabled": "true" }) as unknown as HTMLElement;

    expect(isDisabled(item)).toBe(true);
    expect(canTakeFocus(item)).toBe(true);
  });

  it("treats aria-disabled='false' as enabled", () => {
    const { el } = createFakeTree();
    expect(isDisabled(el("BUTTON", { "aria-disabled": "false" }) as unknown as HTMLElement)).toBe(false);
  });

  it("ignores a disabled property that is not exactly true", () => {
    const { el } = createFakeTree();
    const item = el("DIV");
    (item as unknown as { disabled: unknown }).disabled = "";
    expect(isDisabled(item as unknown as HTMLElement)).toBe(false);
  });
});

describe("canTakeFocus", () => {
  const item = (props: Record<string, unknown>, attrs: Record<string, string> = {}) => {
    const { el } = createFakeTree();
    return Object.assign(el("BUTTON", attrs), props) as unknown as HTMLElement;
  };

  it("refuses a natively disabled item", () => {
    expect(canTakeFocus(item({ disabled: true }))).toBe(false);
  });

  it("refuses an item that checkVisibility reports as not rendered", () => {
    expect(canTakeFocus(item({ checkVisibility: () => false }))).toBe(false);
  });

  it("admits an item in a realm with no checkVisibility at all", () => {
    expect(canTakeFocus(item({ checkVisibility: undefined }))).toBe(true);
  });
});

describe("mountRovingFocus — what the typeahead refuses to swallow", () => {
  function ring(extra: (el: (tag: string, attrs?: Record<string, string>) => FakeElement, root: FakeElement) => FakeElement) {
    const { doc, el } = createFakeTree();
    const root = el("DIV", { role: "menu" });
    for (const name of ["alpha", "beta"]) {
      const row = el("BUTTON", { role: "menuitem", id: name });
      row.textContent = name;
      root.append(row);
    }
    const focused = extra(el, root);
    doc.root.append(root);
    mountRovingFocus(root as never, { items: "[role='menuitem']", typeahead: true });
    return { root, focused };
  }

  const press = (root: FakeElement, on: FakeElement, key: string) => {
    const event = new FakeEvent("keydown", { key, target: on });
    root.dispatchEvent(event);
    return event.defaultPrevented;
  };

  const cases: Array<[string, Record<string, string>]> = [
    ["a <select>, which runs a typeahead of its own", { role: "menuitem" }],
    ["a contenteditable region", { role: "menuitem", contenteditable: "true" }],
  ];

  for (const [what, attrs] of cases) {
    const tag = attrs.contenteditable ? "DIV" : "SELECT";

    it(`leaves a printable key to ${what} rendered as an item`, () => {
      const { root, focused } = ring((el, parent) => {
        const item = el(tag, attrs);
        parent.append(item);
        return item;
      });

      expect(press(root, focused, "a")).toBe(false);
    });

    it(`leaves a printable key to ${what} nested inside an item`, () => {
      const { root, focused } = ring((el, parent) => {
        const row = el("BUTTON", { role: "menuitem", id: "host" });
        const inner = el(tag, attrs.contenteditable ? { contenteditable: "true" } : {});
        row.append(inner);
        parent.append(row);
        return inner;
      });

      expect(press(root, focused, "a")).toBe(false);
    });
  }

  it("consumes the key on an ordinary row whether or not a label matched", () => {
    const { root } = ring((_el, parent) => parent);
    const row = root.querySelector("#alpha") as FakeElement;

    expect([press(root, row, "b"), press(root, row, "z")]).toEqual([true, true]);
  });
});

describe("mountRovingFocus — the typeahead buffer timer", () => {
  function ring() {
    const { doc, el } = createFakeTree();
    const root = el("DIV", { role: "menu" });
    const rows = ["alpha", "beta"].map((name) => {
      const row = el("BUTTON", { role: "menuitem", id: name });
      row.textContent = name;
      root.append(row);
      return row;
    });
    doc.root.append(root);
    return { win: doc.defaultView, root, rows };
  }

  const mount = (root: FakeElement) => mountRovingFocus(root as never, { items: "[role='menuitem']", typeahead: true });

  it("arms one timer when a printable key reaches the typeahead", () => {
    const { win, root } = ring();
    mount(root);

    root.dispatchEvent(new FakeEvent("keydown", { key: "b" }));

    expect(win.timers.size).toBe(1);
  });

  it("clears that timer on dispose rather than leaving it pending", () => {
    const { win, root } = ring();
    const dispose = mount(root);

    root.dispatchEvent(new FakeEvent("keydown", { key: "b" }));
    dispose();

    expect(win.timers.size).toBe(0);
  });
});

describe("mountRovingFocus — a typeahead of more than one character", () => {
  function menu(...labels: string[]) {
    const { doc, el } = createFakeTree();
    const root = el("DIV", { role: "menu" });
    for (const label of labels) {
      const row = el("BUTTON", { role: "menuitem" });
      row.textContent = label;
      root.append(row);
    }
    doc.root.append(root);
    mountRovingFocus(root as never, { items: "[role='menuitem']", typeahead: true });
    root.children[0]?.focus();
    const type = (text: string) =>
      [...text].map((key) => {
        const on = doc.activeElement as FakeElement;
        const event = new FakeEvent("keydown", { key });
        on.dispatchEvent(event);
        return { at: doc.activeElement?.textContent, prevented: event.defaultPrevented };
      });
    return { win: doc.defaultView, type };
  }

  it("stays on the current item while the longer prefix still matches it", () => {
    const { type } = menu("Paste", "Save", "Save as");

    expect(type("save").map(({ at }) => at)).toEqual(["Save", "Save", "Save", "Save"]);
  });

  it("takes a space as a character of the search while one is pending", () => {
    const { type } = menu("Paste", "Save", "Save as");

    expect(type("save a").slice(-2)).toEqual([
      { at: "Save as", prevented: true },
      { at: "Save as", prevented: true },
    ]);
  });

  it("leaves a space to the focused item when no search is pending", () => {
    const { win, type } = menu("Paste", "Save");
    type("s");
    win.advance(500);

    expect(type(" ")).toEqual([{ at: "Save", prevented: false }]);
  });

  it("still moves on to the next match for a first character", () => {
    const { win, type } = menu("Save", "Send");
    expect(type("s")).toEqual([{ at: "Send", prevented: true }]);
    win.advance(500);

    expect(type("s")).toEqual([{ at: "Save", prevented: true }]);
  });
});
