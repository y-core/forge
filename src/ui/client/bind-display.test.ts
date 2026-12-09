import { describe, expect, it } from "bun:test";

import { bindAttr, bindText } from "./bind-display";
import { createSignal } from "./signal";
import type { SignalRecord } from "./types";

class FakeElement {
  readonly nodeType = 1;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  textContent: string | null = null;
  shadowRoot: FakeElement | null = null;
  writes = 0;

  readonly localName: string;

  constructor(attrs: Record<string, string> = {}, localName = "div") {
    this.localName = localName;
    for (const [name, value] of Object.entries(attrs)) this.attrs.set(name, value);
  }

  getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }

  append(...kids: FakeElement[]): this {
    this.children.push(...kids);
    return this;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.writes += 1;
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.writes += 1;
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  toggleAttribute(name: string, force: boolean): boolean {
    if (name === "" || /[\s/=>]/.test(name)) throw new DOMException(`"${name}" is not a valid attribute name`, "InvalidCharacterError");
    if (force && !this.attrs.has(name)) this.setAttribute(name, "");
    if (!force && this.attrs.has(name)) this.removeAttribute(name);
    return force;
  }

  matches(selector: string): boolean {
    return this.attrs.has(selector.slice(1, -1));
  }

  querySelectorAll(_selector: "*"): FakeElement[] {
    const out: FakeElement[] = [];
    for (const kid of this.children) out.push(kid, ...kid.querySelectorAll("*"));
    return out;
  }
}

function watchText(el: FakeElement): { get: () => string | null; writes: () => number } {
  let value: string | null = null;
  let writes = 0;
  Object.defineProperty(el, "textContent", {
    get: () => value,
    set: (next: string | null) => {
      writes += 1;
      value = next;
    },
  });
  return { get: () => value, writes: () => writes };
}

function root(...children: FakeElement[]): HTMLElement {
  return new FakeElement().append(...children) as unknown as HTMLElement;
}

function signals<T extends Record<string, unknown>>(values: T): SignalRecord<T> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, createSignal(value)])) as SignalRecord<T>;
}

describe("bindText", () => {
  it("writes the signal's value on bind and again on every change", () => {
    const el = new FakeElement({ "data-bind-text": "count" });
    const state = signals({ count: 1 });

    bindText(root(el), state);
    expect(el.textContent).toBe("1");

    state.count.value = 2;
    expect(el.textContent).toBe("2");
  });

  it.each([null, undefined])("writes an unset %p signal as empty text by default, matching bindAttr's removal", (unset) => {
    const el = new FakeElement({ "data-bind-text": "note" });
    const state = signals({ note: unset as string | null | undefined });

    bindText(root(el), state);
    expect(el.textContent).toBe("");

    state.note.value = "hi";
    expect(el.textContent).toBe("hi");
  });

  it("renders through the caller's formatter rather than String", () => {
    const el = new FakeElement({ "data-bind-text": "on" });
    const state = signals({ on: true });

    bindText(root(el), state, { format: (value) => (value === true ? "yes" : "no") });

    expect(el.textContent).toBe("yes");
  });

  it("skips a write that would not change the text, so a selection inside it survives", () => {
    const el = new FakeElement({ "data-bind-text": "count" });
    const text = watchText(el);
    const state = signals({ count: 1 });

    bindText(root(el), state);
    expect(text.writes()).toBe(1);

    state.count.value = 1;
    expect(text.writes()).toBe(1);

    state.count.value = 2;
    expect(text.writes()).toBe(2);
  });

  it("stops writing once disposed", () => {
    const el = new FakeElement({ "data-bind-text": "count" });
    const state = signals({ count: 1 });

    bindText(root(el), state)();
    state.count.value = 9;

    expect(el.textContent).toBe("1");
  });

  it("binds several elements to one signal, and each element to its own", () => {
    const a = new FakeElement({ "data-bind-text": "count" });
    const b = new FakeElement({ "data-bind-text": "count" });
    const c = new FakeElement({ "data-bind-text": "name" });
    const state = signals({ count: 1, name: "ada" });

    bindText(root(a, b, c), state);
    state.count.value = 7;

    expect([a.textContent, b.textContent, c.textContent]).toEqual(["7", "7", "ada"]);
  });

  it("reaches an element inside an open shadow root", () => {
    const inner = new FakeElement({ "data-bind-text": "count" });
    const host = new FakeElement();
    host.shadowRoot = new FakeElement().append(inner);
    const state = signals({ count: 3 });

    bindText(root(host), state);

    expect(inner.textContent).toBe("3");
  });

  it("reports an element naming no signal, and leaves the rest bound", () => {
    const bad = new FakeElement({ "data-bind-text": "nope" });
    const good = new FakeElement({ "data-bind-text": "count" });
    const state = signals({ count: 1 });

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindText(root(bad, good), state);
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-text] "nope" names no signal in this scope']);
    expect(good.textContent).toBe("1");
  });

  it("reports an element naming an Object.prototype key as naming no signal", () => {
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindText(root(new FakeElement({ "data-bind-text": "constructor" })), signals({ count: 1 }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-text] "constructor" names no signal in this scope']);
  });
});

describe("bindAttr", () => {
  it("writes the named attribute on bind and again on every change", () => {
    const el = new FakeElement({ "data-bind-attr": "aria-valuenow:level" });
    const state = signals({ level: 40 });

    bindAttr(root(el), state);
    expect(el.getAttribute("aria-valuenow")).toBe("40");

    state.level.value = 55;
    expect(el.getAttribute("aria-valuenow")).toBe("55");
  });

  it("spells a boolean attribute by presence: true writes empty, false removes", () => {
    const el = new FakeElement({ "data-bind-attr": "hidden:closed" });
    const state = signals({ closed: true });

    bindAttr(root(el), state);
    expect(el.getAttribute("hidden")).toBe("");

    state.closed.value = false;
    expect(el.attrs.has("hidden")).toBe(false);
  });

  it('spells a bound aria-* boolean as "true" and "false", never removed or empty', () => {
    const el = new FakeElement({ "aria-disabled": "false", "data-bind-attr": "aria-disabled:locked" });
    const state = signals({ locked: false });

    bindAttr(root(el), state);
    const painted = [el.getAttribute("aria-disabled")];
    state.locked.value = true;
    painted.push(el.getAttribute("aria-disabled"));
    state.locked.value = false;
    painted.push(el.getAttribute("aria-disabled"));

    expect(painted).toEqual(["false", "true", "false"]);
  });

  for (const [attribute, trueSpelling, falseSpelling] of [
    ["draggable", "true", "false"],
    ["contenteditable", "true", "false"],
    ["spellcheck", "true", "false"],
    ["Draggable", "true", "false"],
    ["translate", "yes", "no"],
    ["Autocapitalize", "on", "off"],
  ] as const) {
    it(`spells a bound ${attribute} boolean as "${trueSpelling}" and "${falseSpelling}"`, () => {
      const el = new FakeElement({ "data-bind-attr": `${attribute}:on` });
      const state = signals({ on: true });

      bindAttr(root(el), state);
      const painted = [el.getAttribute(attribute)];
      state.on.value = false;
      painted.push(el.getAttribute(attribute));

      expect(painted).toEqual([trueSpelling, falseSpelling]);
    });
  }

  it("removes the attribute for null and undefined too", () => {
    for (const empty of [null, undefined]) {
      const el = new FakeElement({ "data-bind-attr": "title:label" });
      const state = signals({ label: "set" as unknown });

      bindAttr(root(el), state);
      expect(el.getAttribute("title")).toBe("set");

      state.label.value = empty;
      expect(el.attrs.has("title")).toBe(false);
    }
  });

  it("splits on the last colon, so a namespaced attribute stays addressable", () => {
    const el = new FakeElement({ "data-bind-attr": "xlink:href:target" });
    const state = signals({ target: "#a" });

    bindAttr(root(el), state);

    expect(el.getAttribute("xlink:href")).toBe("#a");
  });

  it("reports a malformed pair instead of binding it", () => {
    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(new FakeElement({ "data-bind-attr": "novalue" }), new FakeElement({ "data-bind-attr": ":field" })), signals({ field: 1 }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([
      '[data-bind-attr] "novalue" is not an "attribute:field" pair',
      '[data-bind-attr] ":field" is not an "attribute:field" pair',
    ]);
  });

  it("stops writing once disposed", () => {
    const el = new FakeElement({ "data-bind-attr": "title:label" });
    const state = signals({ label: "first" });

    bindAttr(root(el), state)();
    state.label.value = "second";

    expect(el.getAttribute("title")).toBe("first");
  });

  it("neutralizes a javascript: scheme a signal carries into href", () => {
    const el = new FakeElement({ "data-bind-attr": "href:next" });
    const state = signals({ next: "javascript:alert(1)" });

    bindAttr(root(el), state);
    expect(el.getAttribute("href")).toBe("#");

    state.next.value = "/safe";
    expect(el.getAttribute("href")).toBe("/safe");
  });

  it("neutralizes a javascript: scheme on src and on a namespaced xlink:href", () => {
    const src = new FakeElement({ "data-bind-attr": "src:url" });
    const xlink = new FakeElement({ "data-bind-attr": "xlink:href:url" });

    bindAttr(root(src, xlink), signals({ url: "javascript:alert(1)" }));

    expect([src.getAttribute("src"), xlink.getAttribute("xlink:href")]).toEqual(["#", "#"]);
  });

  for (const attribute of ["hx-get", "data-hx-post:inherited"]) {
    it(`removes ${attribute} with one warning while its bound value is a js: URL, and restores it for a safe one`, () => {
      const el = new FakeElement({ "data-bind-attr": `${attribute}:url`, [attribute]: "/seed" });
      const state = signals({ url: "/items?id=1" });

      const warnings: unknown[] = [];
      const original = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(args[0]);
      try {
        bindAttr(root(el), state);
        const painted = [el.getAttribute(attribute)];
        state.url.value = "js:alert(1)";
        painted.push(el.getAttribute(attribute));
        state.url.value = "javascript:alert(2)";
        painted.push(el.getAttribute(attribute));
        state.url.value = "/next";
        painted.push(el.getAttribute(attribute));

        expect(painted).toEqual(["/items?id=1", null, null, "/next"]);
      } finally {
        console.warn = original;
      }

      expect(warnings).toEqual([`[data-bind-attr] "${attribute}" was removed: its bound value is a script URL`]);
    });
  }

  it("reports a name the platform refuses as an attribute, and binds the elements after it", () => {
    const bad = new FakeElement({ "data-bind-attr": "data bad:payload" });
    const good = new FakeElement({ "data-bind-attr": "title:payload" });

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(bad, good), signals({ payload: "kept" }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-attr] "data bad" is not an attribute name']);
    expect(good.getAttribute("title")).toBe("kept");
  });

  it("refuses a handler name, srcdoc and style, and leaves the rest bound", () => {
    const handler = new FakeElement({ "data-bind-attr": "onclick:payload" });
    const frame = new FakeElement({ "data-bind-attr": "srcdoc:payload" });
    const styled = new FakeElement({ "data-bind-attr": "style:payload" });
    const good = new FakeElement({ "data-bind-attr": "title:payload" });

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(handler, frame, styled, good), signals({ payload: "alert(1)" }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual([
      '[data-bind-attr] "onclick" may not be bound to a signal',
      '[data-bind-attr] "srcdoc" may not be bound to a signal',
      '[data-bind-attr] "style" may not be bound to a signal',
    ]);
    expect([handler.attrs.has("onclick"), frame.attrs.has("srcdoc"), styled.attrs.has("style")]).toEqual([false, false, false]);
    expect(good.getAttribute("title")).toBe("alert(1)");
  });

  for (const tag of ["animate", "set"]) {
    it(`neutralizes a javascript: scheme in to, from and values on a <${tag}> animating href`, () => {
      const els = ["to", "from", "values"].map(
        (attribute) => new FakeElement({ attributeName: "href", "data-bind-attr": `${attribute}:url` }, tag),
      );

      bindAttr(root(...els), signals({ url: "javascript:alert(1)" }));

      expect(els.map((el, index) => el.getAttribute(["to", "from", "values"][index] ?? ""))).toEqual(["#", "#", "#"]);
    });
  }

  it("neutralizes each entry of values, and an animation naming no target, as the renderer does", () => {
    const values = new FakeElement({ attributeName: "xlink:href", "data-bind-attr": "values:url" }, "animate");
    const untargeted = new FakeElement({ "data-bind-attr": "to:script" }, "set");

    bindAttr(root(values, untargeted), signals({ url: "/a;javascript:alert(1);https://example.org/b", script: "javascript:alert(1)" }));

    expect(values.getAttribute("values")).toBe("/a;#;https://example.org/b");
    expect(untargeted.getAttribute("to")).toBe("#");
  });

  it("leaves an animation of any other attribute, and to on an ordinary element, unsanitized", () => {
    const fill = new FakeElement({ attributeName: "fill", "data-bind-attr": "to:value" }, "animate");
    const plain = new FakeElement({ "data-bind-attr": "to:value" });

    bindAttr(root(fill, plain), signals({ value: "javascript:red" }));

    expect([fill.getAttribute("to"), plain.getAttribute("to")]).toEqual(["javascript:red", "javascript:red"]);
  });

  it("refuses attributeName on an animation, which would carry an unjudged value into href", () => {
    const el = new FakeElement({ attributeName: "fill", to: "javascript:alert(1)", "data-bind-attr": "attributeName:target" }, "set");

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(el), signals({ target: "href" }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-attr] "attributeName" may not be bound to a signal']);
    expect(el.getAttribute("attributeName")).toBe("fill");
  });

  it("refuses hx-target, whose selector a seeded signal could aim at any element", () => {
    const el = new FakeElement({ "data-bind-attr": "hx-target:selector", "hx-target": "#results" });

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(el), signals({ selector: "body" }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-attr] "hx-target" may not be bound to a signal']);
    expect(el.getAttribute("hx-target")).toBe("#results");
  });

  it("refuses hx-vals, whose value htmx evaluates as script", () => {
    const el = new FakeElement({ "data-bind-attr": "hx-vals:payload" });

    const warnings: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args[0]);
    try {
      bindAttr(root(el), signals({ payload: "js:alert(1)" }));
    } finally {
      console.warn = original;
    }

    expect(warnings).toEqual(['[data-bind-attr] "hx-vals" may not be bound to a signal']);
    expect(el.attrs.has("hx-vals")).toBe(false);
  });
});
