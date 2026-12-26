import { describe, expect, it } from "bun:test";

import { mountNavDrawer } from "./drawer";
import { MD_DOWN_QUERY } from "./viewport-disclosure";
import { createFakeMediaQueryList } from "./viewport.fixture";
import type { FakeMediaQueryList } from "./viewport.fixture";

class FakeStyle {
  readonly properties = new Map<string, string>();
  // A CSSOM write creates the `style` attribute, and removing the last property leaves it behind as `style=""`.
  hasAttribute = false;

  getPropertyValue(name: string): string {
    return this.properties.get(name) ?? "";
  }

  setProperty(name: string, value: string): void {
    this.properties.set(name, value);
    this.hasAttribute = true;
  }

  attribute(): string | null {
    return this.hasAttribute ? [...this.properties].map(([name, value]) => `${name}: ${value};`).join(" ") : null;
  }

  dropAttribute(): void {
    this.properties.clear();
    this.hasAttribute = false;
  }

  removeProperty(name: string): void {
    this.properties.delete(name);
  }
}

class FakeFrames {
  private nextId = 1;
  readonly pending = new Map<number, (time: number) => void>();

  readonly request = (callback: (time: number) => void): number => {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, callback);
    return id;
  };

  readonly cancel = (id: number): void => {
    this.pending.delete(id);
  };

  run(time: number): void {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const callback of due) callback(time);
  }
}

class FakeNode {
  readonly nodeType = 1;
  popover: string | null = null;
  ownerDocument: FakeDocument | null = null;
  refusesFocus = false;
  inert = false;
  parentElement: FakeNode | null = null;
  readonly children: FakeNode[] = [];
  tag = "div";
  readonly attributes = new Map<string, string>();
  rect = { top: 0, bottom: 0 };

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  closest(selector: string): FakeNode | null {
    if (selector !== "a[href]") throw new Error(`the fake answers closest("a[href]") only, not ${selector}`);
    if (this.tag === "a" && this.hasAttribute("href")) return this;
    return this.parentElement?.closest(selector) ?? null;
  }

  getBoundingClientRect(): { top: number; bottom: number } {
    return { ...this.rect };
  }

  focus(): void {
    if (this.refusesFocus) return;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  rendered = true;

  checkVisibility(): boolean {
    return this.rendered;
  }

  getRootNode(): FakeDocument | FakeNode {
    return this.ownerDocument ?? this;
  }

  contains(other: FakeNode | null): boolean {
    return other === this || this.children.some((child) => child.contains(other));
  }

  descendants(): FakeNode[] {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
}

interface FakeTransition {
  transitionProperty: string;
  finished: Promise<undefined>;
}

class FakePanel extends FakeNode {
  readonly items: FakeNode[] = [];
  queried: string[] = [];
  openSurface: FakeNode | null = null;
  readonly style = new FakeStyle();
  running: FakeTransition[] = [];

  override getAttribute(name: string): string | null {
    return name === "style" ? this.style.attribute() : super.getAttribute(name);
  }

  removeAttribute(name: string): void {
    if (name === "style") this.style.dropAttribute();
    else this.attributes.delete(name);
  }

  getAnimations(): FakeTransition[] {
    return this.running;
  }

  querySelectorAll(selector: string): FakeNode[] {
    if (selector.includes(":popover-open")) return this.openSurface === null ? [] : [this.openSurface];
    this.queried.push(selector);
    return this.items;
  }

  querySelector(_selector: string): FakeNode | null {
    return this.items[0] ?? null;
  }

  override contains(other: FakeNode | null): boolean {
    return other === this || (other !== null && this.items.includes(other));
  }

  readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void, options?: { signal?: AbortSignal }): void {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const set = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    set.add(listener);
    this.listeners.set(type, set);
    signal?.addEventListener("abort", () => this.listeners.get(type)?.delete(listener), { once: true });
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }

  fire(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

class FakeListeners {
  readonly byType = new Map<string, Set<(event: unknown) => void>>();
  private readonly once = new Set<(event: unknown) => void>();

  add(type: string, listener: (event: unknown) => void, options?: { signal?: AbortSignal; once?: boolean }): void {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const set = this.byType.get(type) ?? new Set<(event: unknown) => void>();
    set.add(listener);
    this.byType.set(type, set);
    if (options?.once === true) this.once.add(listener);
    signal?.addEventListener("abort", () => this.remove(type, listener), { once: true });
  }

  remove(type: string, listener: (event: unknown) => void): void {
    this.byType.get(type)?.delete(listener);
    this.once.delete(listener);
  }

  count(): number {
    return [...this.byType.values()].reduce((total, set) => total + set.size, 0);
  }

  fire(type: string, event: unknown): void {
    for (const listener of this.byType.get(type) ?? []) {
      if (this.once.has(listener)) this.remove(type, listener);
      listener(event);
    }
  }
}

class FakeDocument {
  readonly nodeType = 9;
  readonly documentElement = { style: new FakeStyle(), clientHeight: 700 };
  private readonly registry = new FakeListeners();
  readonly listeners = this.registry.byType;
  readonly windowListeners = new FakeListeners();
  activeElement: FakeNode | null = null;
  readonly body = new FakeNode();

  readonly frames = new FakeFrames();
  panelTransition = { transitionDuration: "0s", transitionDelay: "0s" };
  detailsContentTransition = { transitionDuration: "0s", transitionDelay: "0s" };

  readonly defaultView: {
    matchMedia?: ((query: string) => FakeMediaQueryList) | undefined;
    requestAnimationFrame: (callback: (time: number) => void) => number;
    cancelAnimationFrame: (id: number) => void;
    getComputedStyle: (element: unknown, pseudo?: string) => { transitionDuration: string; transitionDelay: string };
    addEventListener: FakeListeners["add"];
    removeEventListener: FakeListeners["remove"];
  };

  constructor(media: FakeMediaQueryList, queries: string[]) {
    this.defaultView = {
      matchMedia: (query: string) => {
        queries.push(query);
        return media;
      },
      requestAnimationFrame: this.frames.request,
      cancelAnimationFrame: this.frames.cancel,
      getComputedStyle: (_element: unknown, pseudo?: string) =>
        pseudo === "::details-content" ? this.detailsContentTransition : this.panelTransition,
      addEventListener: (type, listener, options) => this.windowListeners.add(type, listener, options),
      removeEventListener: (type, listener) => this.windowListeners.remove(type, listener),
    };
  }

  addEventListener(type: string, listener: (event: unknown) => void, options?: { signal?: AbortSignal; once?: boolean }): void {
    this.registry.add(type, listener, options);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.registry.remove(type, listener);
  }

  listenerCount(): number {
    return this.registry.count();
  }

  querySelectorAll(selector: string): FakeNode[] {
    const scope = /^\[data-scope="([^"]+)"\]$/.exec(selector)?.[1];
    if (scope === undefined) throw new Error(`the fake answers [data-scope="…"] only, not ${selector}`);
    return this.body.descendants().filter((node) => node.getAttribute("data-scope") === scope);
  }

  fire(type: string, event: unknown): void {
    this.registry.fire(type, event);
  }

  press(key: string, shiftKey = false): { defaultPrevented: boolean } {
    return this.dispatch(key, shiftKey, false);
  }

  pressConsumed(key: string): { defaultPrevented: boolean } {
    return this.dispatch(key, false, true);
  }

  private dispatch(key: string, shiftKey: boolean, defaultPrevented: boolean): { defaultPrevented: boolean } {
    const event = {
      key,
      shiftKey,
      defaultPrevented,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
    };
    for (const listener of this.listeners.get("keydown") ?? []) listener(event);
    return event;
  }
}

class FakeDetails extends FakeNode {
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  private isOpen: boolean;

  readonly summary = new FakeNode();
  readonly panel = new FakePanel();
  readonly selectors: string[] = [];

  constructor(open: boolean, doc: FakeDocument, links: number) {
    super();
    this.isOpen = open;
    this.ownerDocument = doc;
    this.summary.ownerDocument = doc;
    this.panel.ownerDocument = doc;
    for (let i = 0; i < links; i += 1) {
      const link = new FakeNode();
      link.ownerDocument = doc;
      link.tag = "a";
      link.attributes.set("href", `#item-${i}`);
      this.panel.items.push(link);
    }
  }

  get open(): boolean {
    return this.isOpen;
  }

  set open(value: boolean) {
    if (this.isOpen === value) return;
    this.isOpen = value;
    this.fire("toggle", {});
  }

  fire(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  userToggle(): void {
    this.open = !this.isOpen;
  }

  querySelector(selector: string): FakeNode | null {
    this.selectors.push(selector);
    return selector === "summary" ? this.summary : this.panel;
  }

  addEventListener(type: string, listener: (event: unknown) => void, options?: { signal?: AbortSignal }): void {
    const signal = options?.signal;
    if (signal?.aborted) return;
    const set = this.listeners.get(type) ?? new Set<(event: unknown) => void>();
    set.add(listener);
    this.listeners.set(type, set);
    signal?.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(): number {
    return [...this.listeners.values()].reduce((total, set) => total + set.size, 0);
  }
}

interface Fixture {
  el: FakeDetails;
  doc: FakeDocument;
  media: FakeMediaQueryList;
  queries: string[];
  element: Element;
  overflow: () => string | undefined;
}

function fixture(matches: boolean, open = false, links = 3): Fixture {
  const media = createFakeMediaQueryList(matches);
  const queries: string[] = [];
  const doc = new FakeDocument(media, queries);
  const el = new FakeDetails(open, doc, links);
  return { el, doc, media, queries, element: el as unknown as Element, overflow: () => doc.documentElement.style.properties.get("overflow") };
}

function captureWarnings(run: () => void): string[] {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    run();
  } finally {
    console.warn = original;
  }
  return warnings;
}

function siblingDrawer(f: Fixture, open = false): { el: FakeDetails; element: Element } {
  const el = new FakeDetails(open, f.doc, 3);
  return { el, element: el as unknown as Element };
}

function nest(parent: FakeNode, ...kids: FakeNode[]): FakeNode {
  for (const kid of kids) {
    kid.parentElement = parent;
    parent.children.push(kid);
  }
  return parent;
}

describe("mountNavDrawer — the page outside an open drawer", () => {
  function page() {
    const f = fixture(true);
    const [header, main, aside, footer] = [new FakeNode(), new FakeNode(), new FakeNode(), new FakeNode()];
    footer.inert = true;
    nest(main, f.el, aside);
    nest(f.doc.body, header, main, footer);
    const inertness = () => ({ header: header.inert, main: main.inert, drawer: f.el.inert, aside: aside.inert, footer: footer.inert });
    return { f, inertness };
  }

  it("makes every sibling up the ancestor chain inert while open, and never the chain itself", () => {
    const { f, inertness } = page();
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect(inertness()).toEqual({ header: true, main: false, drawer: false, aside: true, footer: true });
  });

  it("leaves the Announcer out, whether it is a sibling on the chain or sits inside one", () => {
    const f = fixture(true);
    const [main, aside, announcer, shell, content, nested] = [
      new FakeNode(),
      new FakeNode(),
      new FakeNode(),
      new FakeNode(),
      new FakeNode(),
      new FakeNode(),
    ];
    announcer.attributes.set("data-scope", "announcer");
    nested.attributes.set("data-scope", "announcer");
    nest(main, f.el, aside);
    nest(shell, content, nested);
    nest(f.doc.body, main, announcer, shell);
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect({ aside: aside.inert, announcer: announcer.inert, shell: shell.inert, content: content.inert, nested: nested.inert }).toEqual({
      aside: true,
      announcer: false,
      shell: false,
      content: true,
      nested: false,
    });
  });

  it("un-inerts on close only what it marked, leaving a sibling that was already inert as it was", () => {
    const { f, inertness } = page();
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.userToggle();

    expect(inertness()).toEqual({ header: false, main: false, drawer: false, aside: false, footer: true });
  });

  it("releases what it marked when disposed while open", () => {
    const { f, inertness } = page();
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();

    dispose();

    expect(inertness()).toEqual({ header: false, main: false, drawer: false, aside: false, footer: true });
  });

  it("isolates a main region a swap put in while the drawer is open, and releases it on close", () => {
    const f = fixture(true);
    const [bar, main, replacement] = [new FakeNode(), new FakeNode(), new FakeNode()];
    nest(bar, f.el);
    nest(f.doc.body, bar, main);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    replacement.parentElement = f.doc.body;
    f.doc.body.children.splice(1, 1, replacement);

    f.doc.fire("htmx:finally:swap", {});
    const whileOpen = replacement.inert;
    f.el.userToggle();

    expect({ whileOpen, afterClose: replacement.inert }).toEqual({ whileOpen: true, afterClose: false });
  });

  it("isolates nothing after a swap while the drawer is closed", () => {
    const { f, inertness } = page();
    mountNavDrawer({ element: f.element });

    f.doc.fire("htmx:finally:swap", {});

    expect(inertness()).toEqual({ header: false, main: false, drawer: false, aside: false, footer: true });
  });

  it("keeps the page inert when an open drawer is disposed after its open replacement mounted", () => {
    const f = fixture(true, true);
    const main = new FakeNode();
    nest(f.doc.body, f.el, main);
    const disposeOld = mountNavDrawer({ element: f.element });
    const next = siblingDrawer(f, true);
    f.doc.body.children.splice(0, 1, next.el);
    next.el.parentElement = f.doc.body;
    const disposeNew = mountNavDrawer({ element: next.element });

    disposeOld();
    const whileOpen = { main: main.inert, overflow: f.overflow() };
    disposeNew();

    expect({ whileOpen, after: main.inert }).toEqual({ whileOpen: { main: true, overflow: "hidden" }, after: false });
  });

  it("neither locks, isolates nor answers Escape once disposed", () => {
    const { f, inertness } = page();
    mountNavDrawer({ element: f.element })();

    f.el.userToggle();
    f.media.set(true);
    const escape = f.doc.press("Escape");

    expect({ overflow: f.overflow(), inert: inertness(), open: f.el.open, escapeSwallowed: escape.defaultPrevented }).toEqual({
      overflow: undefined,
      inert: { header: false, main: false, drawer: false, aside: false, footer: true },
      open: true,
      escapeSwallowed: false,
    });
  });
});

describe("mountNavDrawer — two drawers sharing one document", () => {
  it("keeps the page locked while either drawer is open and restores it when both close", () => {
    const f = fixture(true);
    const b = siblingDrawer(f);
    mountNavDrawer({ element: f.element });
    mountNavDrawer({ element: b.element });

    f.el.userToggle();
    b.el.userToggle();
    expect(f.overflow()).toBe("hidden");

    f.el.userToggle();
    expect(f.overflow()).toBe("hidden");

    b.el.userToggle();
    expect(f.overflow()).toBeUndefined();
    expect(f.doc.documentElement.style.properties.size).toBe(0);
  });

  it("restores the page's own overflow, not the value the first drawer wrote", () => {
    const f = fixture(true);
    f.doc.documentElement.style.setProperty("overflow", "clip");
    const b = siblingDrawer(f);
    mountNavDrawer({ element: f.element });
    mountNavDrawer({ element: b.element });

    f.el.userToggle();
    b.el.userToggle();
    f.el.userToggle();
    b.el.userToggle();

    expect(f.overflow()).toBe("clip");
  });

  it("releases only its own hold when one of the two is disposed while open", () => {
    const f = fixture(true);
    const b = siblingDrawer(f);
    const disposeA = mountNavDrawer({ element: f.element });
    mountNavDrawer({ element: b.element });

    f.el.userToggle();
    b.el.userToggle();
    disposeA();
    expect(f.overflow()).toBe("hidden");

    b.el.userToggle();
    expect(f.overflow()).toBeUndefined();
  });
});

describe("mountNavDrawer", () => {
  it("locks the document's scroll when the drawer opens at drawer width", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    expect(f.overflow()).toBeUndefined();

    f.el.userToggle();

    expect(f.overflow()).toBe("hidden");
  });

  it("leaves the scroll alone for a disclosure opened above the breakpoint", () => {
    const f = fixture(false);
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect(f.overflow()).toBeUndefined();
  });

  it("restores the page's own overflow exactly, rather than merely removing the property", () => {
    const f = fixture(true);
    f.doc.documentElement.style.setProperty("overflow", "clip");
    mountNavDrawer({ element: f.element });

    f.el.userToggle();
    expect(f.overflow()).toBe("hidden");

    f.el.userToggle();

    expect(f.overflow()).toBe("clip");
  });

  it("restores the scroll on dispose, from a drawer left open", () => {
    const f = fixture(true);
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();
    expect(f.overflow()).toBe("hidden");

    dispose();

    expect(f.overflow()).toBeUndefined();
    expect(f.doc.documentElement.style.properties.size).toBe(0);
  });

  it("unlocks when the viewport widens past the breakpoint under an open drawer", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.media.set(false);

    expect(f.overflow()).toBeUndefined();
  });

  it("moves focus to the first focusable in the panel on open", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect(f.doc.activeElement).toBe(f.el.panel.items[0] as FakeNode);
  });

  it("returns focus to the summary on close", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.userToggle();

    expect(f.doc.activeElement).toBe(f.el.summary);
  });

  it("leaves focus where it is when the reader is no longer inside the panel", () => {
    const f = fixture(true);
    const elsewhere = new FakeNode();
    elsewhere.ownerDocument = f.doc;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    elsewhere.focus();
    f.el.userToggle();

    expect(f.doc.activeElement).toBe(elsewhere);
  });

  it("returns focus to the summary when the panel dropped focus to the body before the toggle fired", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    (f.el.panel.items[1] as FakeNode).focus();

    f.el.fire("focusout", { composedPath: () => [f.el.panel], relatedTarget: null });
    f.doc.activeElement = f.doc.body;
    f.el.userToggle();

    expect(f.doc.activeElement).toBe(f.el.summary);
  });

  it("leaves focus on the node it moved to when the panel lost it to a real target", () => {
    const f = fixture(true);
    const elsewhere = new FakeNode();
    elsewhere.ownerDocument = f.doc;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.fire("focusout", { composedPath: () => [f.el.panel], relatedTarget: elsewhere });
    elsewhere.focus();
    f.el.userToggle();

    expect(f.doc.activeElement).toBe(elsewhere);
  });

  it("leaves the body focused when focus landed somewhere else after the panel dropped it", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.fire("focusout", { composedPath: () => [f.el.panel], relatedTarget: null });
    f.doc.fire("focusin", {});
    f.doc.activeElement = f.doc.body;
    f.el.userToggle();

    expect(f.doc.activeElement).toBe(f.doc.body);
  });

  it("closes on Escape", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.doc.press("Escape");

    expect(f.el.open).toBe(false);
  });

  it("leaves an Escape to a popover or dialog still open inside the panel, so the drawer stays open", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    f.el.panel.openSurface = new FakeNode();

    f.doc.press("Escape");

    expect(f.el.open).toBe(true);
  });

  it("closes on the next Escape once the surface inside the panel has shut", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    f.el.panel.openSurface = new FakeNode();
    f.doc.press("Escape");

    f.el.panel.openSurface = null;
    f.doc.press("Escape");

    expect(f.el.open).toBe(false);
  });

  it("closes past a manual popover open inside the panel, which Escape never dismisses", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    const pinned = new FakeNode();
    pinned.popover = "manual";
    f.el.panel.openSurface = pinned;

    f.doc.press("Escape");

    expect(f.el.open).toBe(false);
  });

  it("leaves an Escape a handler nearer the target already consumed", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.doc.pressConsumed("Escape");

    expect(f.el.open).toBe(true);
  });

  it("ignores Escape while the drawer is shut, and above the breakpoint", () => {
    const shut = fixture(true);
    mountNavDrawer({ element: shut.element });
    shut.doc.press("Escape");
    expect(shut.el.open).toBe(false);

    const wide = fixture(false, true);
    mountNavDrawer({ element: wide.element });

    wide.doc.press("Escape");

    expect(wide.el.open).toBe(true);
  });

  it("cycles Tab from the last panel item onto the summary", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    (f.el.panel.items.at(-1) as FakeNode).focus();

    const event = f.doc.press("Tab");

    expect(event.defaultPrevented).toBe(true);
    expect(f.doc.activeElement).toBe(f.el.summary);
  });

  it("cycles Shift+Tab from the summary back to the last panel item", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    f.el.summary.focus();

    const event = f.doc.press("Tab", true);

    expect(event.defaultPrevented).toBe(true);
    expect(f.doc.activeElement).toBe(f.el.panel.items.at(-1) as FakeNode);
  });

  it("leaves a Shift+Tab from the first panel item to the browser, which reaches the summary natively", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    const event = f.doc.press("Tab", true);

    expect(event.defaultPrevented).toBe(false);
  });

  it("leaves a Tab in the middle of the panel to the browser", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    (f.el.panel.items[1] as FakeNode).focus();

    const event = f.doc.press("Tab");

    expect(event.defaultPrevented).toBe(false);
    expect(f.doc.activeElement).toBe(f.el.panel.items[1] as FakeNode);
  });

  it("traps nothing when focus is outside the panel", () => {
    const f = fixture(true);
    const elsewhere = new FakeNode();
    elsewhere.ownerDocument = f.doc;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    elsewhere.focus();

    const event = f.doc.press("Tab");

    expect(event.defaultPrevented).toBe(false);
    expect(f.doc.activeElement).toBe(elsewhere);
  });

  it("uses the default `md` breakpoint query, and honors an override", () => {
    const a = fixture(true);
    mountNavDrawer({ element: a.element });
    const b = fixture(true);
    mountNavDrawer({ element: b.element, query: "(max-width: 30rem)" });

    expect(a.queries).toEqual([MD_DOWN_QUERY]);
    expect(b.queries).toEqual(["(max-width: 30rem)"]);
  });

  it("is idempotent per element — a second mount returns the same disposer", () => {
    const f = fixture(true);

    const first = mountNavDrawer({ element: f.element });
    const second = mountNavDrawer({ element: f.element });

    expect(second).toBe(first);
    expect(f.media.listeners.size).toBe(1);
  });

  it("removes every listener it added on dispose, and re-mounts after one", () => {
    const f = fixture(true);
    const first = mountNavDrawer({ element: f.element });

    first();

    expect(f.media.listeners.size).toBe(0);
    expect(f.el.listenerCount()).toBe(0);
    expect(f.el.panel.listenerCount()).toBe(0);
    expect(f.doc.listenerCount()).toBe(0);
    expect(f.doc.windowListeners.count()).toBe(0);
    expect(mountNavDrawer({ element: f.element })).not.toBe(first);
  });

  it("warns once when the resolved panel holds no focusable item", () => {
    const warnings = captureWarnings(() => mountNavDrawer({ element: fixture(true, true, 0).element }));

    expect(warnings).toEqual(["[nav-drawer] no panel with a focusable item resolved; Tab will cycle on the summary alone"]);
  });

  it("does not warn when the resolved panel holds a focusable item", () => {
    const warnings = captureWarnings(() => mountNavDrawer({ element: fixture(true, true).element }));

    expect(warnings).toEqual([]);
  });

  it("throws when there is no element", () => {
    expect(() => mountNavDrawer({ element: null })).toThrow("did not resolve to a disclosure");
  });

  it("throws when the element is not a disclosure", () => {
    expect(() => mountNavDrawer({ element: { nodeType: 1 } as unknown as Element })).toThrow("did not resolve to a disclosure");
  });

  it("no-ops when the realm has no matchMedia", () => {
    const f = fixture(true, true);
    f.doc.defaultView.matchMedia = undefined;

    const dispose = mountNavDrawer({ element: f.element });

    expect(f.overflow()).toBeUndefined();
    expect(f.doc.listenerCount()).toBe(0);
    expect(() => dispose()).not.toThrow();
  });

  it("locks a drawer that was already open at mount, and unlocks it on dispose", () => {
    const f = fixture(true, true);

    const dispose = mountNavDrawer({ element: f.element });
    expect(f.overflow()).toBe("hidden");
    expect(f.doc.activeElement).toBeNull();

    dispose();

    expect(f.overflow()).toBeUndefined();
  });
});

describe("mountNavDrawer — a panel still hidden when it opens", () => {
  it("retries a refused focus on the next frame, once the panel has become visible", () => {
    const f = fixture(true);
    const first = f.el.panel.items[0] as FakeNode;
    first.refusesFocus = true;
    mountNavDrawer({ element: f.element });

    f.el.userToggle();
    expect(f.doc.activeElement).toBeNull();

    first.refusesFocus = false;
    f.doc.frames.run(16);

    expect(f.doc.activeElement).toBe(first);
    expect(f.doc.frames.pending.size).toBe(0);
  });

  it("asks for no frame when the first focus lands", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect(f.doc.frames.pending.size).toBe(0);
  });

  it("gives up once the panel's transition duration and delay have both run out", () => {
    const f = fixture(true);
    f.doc.panelTransition = { transitionDuration: "0s, 150ms", transitionDelay: "0.05s" };
    (f.el.panel.items[0] as FakeNode).refusesFocus = true;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.doc.frames.run(1000);
    f.doc.frames.run(1199);
    expect(f.doc.frames.pending.size).toBe(1);

    f.doc.frames.run(1200);

    expect(f.doc.frames.pending.size).toBe(0);
    expect(f.doc.activeElement).toBeNull();
  });

  it("keeps retrying for the disclosure's ::details-content transition when the panel itself has none", () => {
    const f = fixture(true);
    f.doc.detailsContentTransition = { transitionDuration: "200ms", transitionDelay: "0s" };
    (f.el.panel.items[0] as FakeNode).refusesFocus = true;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.doc.frames.run(1000);
    f.doc.frames.run(1199);
    expect(f.doc.frames.pending.size).toBe(1);

    f.doc.frames.run(1200);

    expect(f.doc.frames.pending.size).toBe(0);
  });

  it("focuses an item that was not yet rendered when the disclosure opened, once it renders", () => {
    const f = fixture(true);
    const items = f.el.panel.items;
    for (const item of items) item.rendered = false;
    mountNavDrawer({ element: f.element });

    f.el.userToggle();
    expect(f.doc.activeElement).toBeNull();

    for (const item of items) item.rendered = true;
    f.doc.frames.run(16);

    expect(f.doc.activeElement).toBe(items[0]);
    expect(f.doc.frames.pending.size).toBe(0);
  });

  it("drops a pending retry when the drawer closes before it lands", () => {
    const f = fixture(true);
    f.doc.panelTransition = { transitionDuration: "200ms", transitionDelay: "0s" };
    (f.el.panel.items[0] as FakeNode).refusesFocus = true;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.userToggle();

    expect(f.doc.frames.pending.size).toBe(0);
  });

  it("drops a pending retry on dispose", () => {
    const f = fixture(true);
    f.doc.panelTransition = { transitionDuration: "200ms", transitionDelay: "0s" };
    (f.el.panel.items[0] as FakeNode).refusesFocus = true;
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();

    dispose();

    expect(f.doc.frames.pending.size).toBe(0);
  });
});

describe("mountNavDrawer — items the browser renders nothing of", () => {
  it("cycles Tab onto the summary from the last rendered item, past links a closed disclosure holds", () => {
    const f = fixture(true);
    (f.el.panel.items.at(-1) as FakeNode).rendered = false;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    (f.el.panel.items[1] as FakeNode).focus();

    const event = f.doc.press("Tab");

    expect(event.defaultPrevented).toBe(true);
    expect(f.doc.activeElement).toBe(f.el.summary);
  });

  it("cycles Shift+Tab from the summary to the last rendered item, never one a closed disclosure holds", () => {
    const f = fixture(true);
    (f.el.panel.items.at(-1) as FakeNode).rendered = false;
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    f.el.summary.focus();

    const event = f.doc.press("Tab", true);

    expect(event.defaultPrevented).toBe(true);
    expect(f.doc.activeElement).toBe(f.el.panel.items[1] as FakeNode);
  });

  it("moves focus on open to the first rendered item, past a copy hidden at this width", () => {
    const f = fixture(true);
    (f.el.panel.items[0] as FakeNode).rendered = false;
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect(f.doc.activeElement).toBe(f.el.panel.items[1] as FakeNode);
  });
});

interface ClickInit {
  button?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
}

function clickIn(f: Fixture, target: FakeNode, init: ClickInit = {}): void {
  f.el.fire("click", {
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    ...init,
    target,
    composedPath: () => [target],
  });
}

function panelLink(f: Fixture, attributes: Record<string, string> = {}): FakeNode {
  const link = f.el.panel.items[0] as FakeNode;
  for (const [name, value] of Object.entries(attributes)) link.attributes.set(name, value);
  return link;
}

describe("mountNavDrawer — a link followed from the open panel", () => {
  it.each([
    { title: "a plain primary click", init: {} },
    { title: "a click a client router already prevented", init: { defaultPrevented: true } },
  ])("closes the drawer on $title", ({ init }) => {
    const f = fixture(true, true);
    mountNavDrawer({ element: f.element });

    clickIn(f, panelLink(f), init);

    expect(f.el.open).toBe(false);
  });

  it.each([
    { title: "an empty target", target: "" },
    { title: "_self in any case", target: "_SELF" },
  ])("closes the drawer on a link with $title, which opens in this tab", ({ target }) => {
    const f = fixture(true, true);
    mountNavDrawer({ element: f.element });

    clickIn(f, panelLink(f, { target }));

    expect(f.el.open).toBe(false);
  });

  it("closes the drawer on a click landing on an element inside the link", () => {
    const f = fixture(true, true);
    const label = new FakeNode();
    label.tag = "span";
    label.parentElement = panelLink(f);
    mountNavDrawer({ element: f.element });

    clickIn(f, label);

    expect(f.el.open).toBe(false);
  });

  it.each([
    { title: "a Ctrl click, which opens a background tab", init: { ctrlKey: true } },
    { title: "a Meta click, which opens a background tab", init: { metaKey: true } },
    { title: "a Shift click, which opens a new window", init: { shiftKey: true } },
    { title: "an Alt click, which downloads", init: { altKey: true } },
    { title: "a middle click", init: { button: 1 } },
  ])("leaves the drawer open on $title", ({ init }) => {
    const f = fixture(true, true);
    mountNavDrawer({ element: f.element });

    clickIn(f, panelLink(f), init);

    expect(f.el.open).toBe(true);
  });

  it.each([
    { title: 'target="_blank"', attributes: { target: "_blank" } },
    { title: "a named target frame", attributes: { target: "preview" } },
    { title: "download", attributes: { download: "" } },
    { title: 'role="button"', attributes: { role: "button" } },
  ])("leaves the drawer open on a link carrying $title, which takes the reader nowhere in this tab", ({ attributes }) => {
    const f = fixture(true, true);
    mountNavDrawer({ element: f.element });

    clickIn(f, panelLink(f, attributes));

    expect(f.el.open).toBe(true);
  });

  it("leaves the drawer open on a click that lands on no link", () => {
    const f = fixture(true, true);
    const button = new FakeNode();
    button.tag = "button";
    f.el.panel.items.push(button);
    mountNavDrawer({ element: f.element });

    clickIn(f, button);

    expect(f.el.open).toBe(true);
  });

  it("leaves the drawer open on a click whose nearest link encloses the panel rather than sitting inside it", () => {
    const f = fixture(true, true);
    const outer = new FakeNode();
    outer.tag = "a";
    outer.attributes.set("href", "#outside");
    const inner = new FakeNode();
    inner.parentElement = outer;
    mountNavDrawer({ element: f.element });

    clickIn(f, inner);

    expect(f.el.open).toBe(true);
  });

  it("leaves a disclosure open above the breakpoint, where it is no drawer", () => {
    const f = fixture(false, true);
    mountNavDrawer({ element: f.element });

    clickIn(f, panelLink(f));

    expect(f.el.open).toBe(true);
  });

  it("closes nothing once disposed", () => {
    const f = fixture(true, true);
    const dispose = mountNavDrawer({ element: f.element });

    dispose();
    clickIn(f, panelLink(f));

    expect(f.el.open).toBe(true);
  });
});

const CLEAR_TOP = "--forge-nav-drawer-clear-top";
const CLEAR_BOTTOM = "--forge-nav-drawer-clear-bottom";

function clearance(f: Fixture): { top: string | undefined; bottom: string | undefined; style: string | null } {
  const { properties } = f.el.panel.style;
  return { top: properties.get(CLEAR_TOP), bottom: properties.get(CLEAR_BOTTOM), style: f.el.panel.getAttribute("style") };
}

const CLEARED = { top: undefined, bottom: undefined, style: null };

function runningExit(f: Fixture): () => Promise<void> {
  const { promise: finished, resolve } = Promise.withResolvers<undefined>();
  f.el.panel.running = [{ transitionProperty: "translate", finished }];
  return async () => {
    resolve(undefined);
    await finished;
    await Promise.resolve();
  };
}

describe("mountNavDrawer — the open panel's clearance of its toggle", () => {
  it.each([
    { title: "a toggle at the top edge clears its own row", rect: { top: 0, bottom: 56 }, top: "56px", bottom: "700px" },
    { title: "a toggle under a 24px banner clears the banner too", rect: { top: 24, bottom: 80 }, top: "80px", bottom: "676px" },
    {
      title: "a fractional toggle edge rounds the top clearance up, never under the toggle",
      rect: { top: 23.5, bottom: 79.5 },
      top: "80px",
      bottom: "676.5px",
    },
    { title: "a bottom toggle above a 24px footer clears the footer too", rect: { top: 620, bottom: 676 }, top: "676px", bottom: "80px" },
    { title: "a toggle reaching past the bottom edge is clamped to the viewport", rect: { top: 680, bottom: 736 }, top: "700px", bottom: "20px" },
    { title: "a toggle scrolled above the top edge is clamped to the viewport", rect: { top: -60, bottom: -4 }, top: "0px", bottom: "700px" },
  ])("writes on open how far the toggle reaches in from each edge of a 700px viewport: $title", ({ rect, top, bottom }) => {
    const f = fixture(true);
    f.el.summary.rect = rect;
    mountNavDrawer({ element: f.element });

    f.el.userToggle();

    expect([clearance(f).top, clearance(f).bottom]).toEqual([top, bottom]);
  });

  it("measures a drawer that was already open at mount", () => {
    const f = fixture(true, true);
    f.el.summary.rect = { top: 24, bottom: 80 };

    mountNavDrawer({ element: f.element });

    expect(clearance(f)).toEqual({ top: "80px", bottom: "676px", style: `${CLEAR_TOP}: 80px; ${CLEAR_BOTTOM}: 676px;` });
  });

  it("measures when the viewport narrows under a disclosure already open, so it becomes a drawer", () => {
    const f = fixture(false, true);
    f.el.summary.rect = { top: 24, bottom: 80 };
    mountNavDrawer({ element: f.element });

    f.media.set(true);

    expect([clearance(f).top, clearance(f).bottom]).toEqual(["80px", "676px"]);
  });

  it("re-measures on a window resize while open", () => {
    const f = fixture(true);
    f.el.summary.rect = { top: 24, bottom: 80 };
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.doc.documentElement.clientHeight = 500;
    f.el.summary.rect = { top: 0, bottom: 56 };
    f.doc.windowListeners.fire("resize", {});

    expect([clearance(f).top, clearance(f).bottom]).toEqual(["56px", "500px"]);
  });

  it("writes nothing on a window resize while shut", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });

    f.doc.windowListeners.fire("resize", {});

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("writes nothing above the breakpoint, on open or on resize", () => {
    const f = fixture(false);
    mountNavDrawer({ element: f.element });

    f.el.userToggle();
    f.doc.windowListeners.fire("resize", {});

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("removes the properties and the style attribute they created on close, at once when nothing is transitioning", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.el.userToggle();

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("keeps the clearance through the panel's exit transition, and removes it once the transition ends", async () => {
    const f = fixture(true);
    f.el.summary.rect = { top: 24, bottom: 80 };
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    const finishExit = runningExit(f);

    f.el.userToggle();
    const during = clearance(f);
    await finishExit();

    expect({ during, after: clearance(f) }).toEqual({
      during: { top: "80px", bottom: "676px", style: `${CLEAR_TOP}: 80px; ${CLEAR_BOTTOM}: 676px;` },
      after: CLEARED,
    });
  });

  it("removes the clearance at once when an htmx swap arrives during the exit transition, and listens for no later swap", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    const listening = f.doc.listenerCount();
    f.el.userToggle();
    runningExit(f);
    f.el.userToggle();

    f.doc.fire("htmx:before:swap", {});

    expect({ clearance: clearance(f), listeners: f.doc.listenerCount() }).toEqual({ clearance: CLEARED, listeners: listening });
  });

  it("stops listening for an htmx swap once the exit transition ends", async () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    const listening = f.doc.listenerCount();
    f.el.userToggle();
    const finishExit = runningExit(f);
    f.el.userToggle();
    const during = f.doc.listenerCount();

    await finishExit();

    expect({ during, after: f.doc.listenerCount() }).toEqual({ during: listening + 1, after: listening });
  });

  it("keeps a reopened drawer's clearance when the previous close's exit transition ends", async () => {
    const f = fixture(true);
    f.el.summary.rect = { top: 0, bottom: 56 };
    mountNavDrawer({ element: f.element });
    f.el.userToggle();
    const finishExit = runningExit(f);
    f.el.userToggle();

    f.el.summary.rect = { top: 24, bottom: 80 };
    f.el.userToggle();
    await finishExit();

    expect([clearance(f).top, clearance(f).bottom]).toEqual(["80px", "676px"]);
  });

  it("removes the clearance when the viewport widens under an open drawer", () => {
    const f = fixture(true);
    mountNavDrawer({ element: f.element });
    f.el.userToggle();

    f.media.set(false);

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("removes the clearance at once on dispose, even mid exit transition", () => {
    const f = fixture(true);
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();
    runningExit(f);
    f.el.userToggle();

    dispose();

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("removes the clearance on dispose from a drawer left open", () => {
    const f = fixture(true);
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();

    dispose();

    expect(clearance(f)).toEqual(CLEARED);
  });

  it("leaves the panel's own inline style, and so its style attribute, when it removes the clearance", () => {
    const f = fixture(true);
    f.el.panel.style.setProperty("color", "red");
    const dispose = mountNavDrawer({ element: f.element });
    f.el.userToggle();

    dispose();

    expect(clearance(f)).toEqual({ top: undefined, bottom: undefined, style: "color: red;" });
  });
});
