import { describe, expect, it } from "bun:test";

import { FakeEvent, createFakeTree, installCssEscape } from "./dom.fixture";
import { mountExpandedState, mountExpandedStates } from "./popover-expanded";

function scene(popupId = "p") {
  installCssEscape();
  const { doc, el } = createFakeTree();
  const popup = el("DIV", { id: popupId, popover: "auto" });
  const invoker = el("BUTTON", { "aria-controls": popupId, "aria-expanded": "false", id: "invoker" });
  const other = el("BUTTON", { "aria-controls": "elsewhere", "aria-expanded": "false", id: "other" });
  doc.root.append(popup, invoker, other);
  return { doc, popup, invoker, other };
}

const toggle = (state: "open" | "closed") => new FakeEvent("toggle", { newState: state });

describe("mountExpandedState", () => {
  it("flips every invoker naming the popup when it opens, and back when it closes", () => {
    const { popup, invoker } = scene();
    mountExpandedState(popup as never);

    popup.dispatchEvent(toggle("open"));
    expect(invoker.getAttribute("aria-expanded")).toBe("true");

    popup.dispatchEvent(toggle("closed"));
    expect(invoker.getAttribute("aria-expanded")).toBe("false");
  });

  it("leaves an invoker naming a different popup alone", () => {
    const { popup, other } = scene();
    mountExpandedState(popup as never);

    popup.dispatchEvent(toggle("open"));

    expect(other.getAttribute("aria-expanded")).toBe("false");
  });

  it("finds the invokers of a popup whose id is no CSS identifier", () => {
    const { popup, invoker, other } = scene('1"x');
    mountExpandedState(popup as never);

    popup.dispatchEvent(new FakeEvent("beforetoggle", { newState: "open" }));

    expect([invoker.getAttribute("aria-expanded"), other.getAttribute("aria-expanded")]).toEqual(["true", "false"]);
  });

  it("acts on beforetoggle too, so the attribute lands in the click's own event", () => {
    const { popup, invoker } = scene();
    mountExpandedState(popup as never);

    popup.dispatchEvent(new FakeEvent("beforetoggle", { newState: "open" }));

    expect(invoker.getAttribute("aria-expanded")).toBe("true");
  });

  it("writes the open state back after a morph swap restored the server's false, and leaves a closed popup's alone", () => {
    const { doc, popup, invoker } = scene();
    let open = true;
    popup.matches = (selector: string) => selector === ":popover-open" && open;
    const dispose = mountExpandedState(popup as never);
    const swap = () => {
      invoker.setAttribute("aria-expanded", "false");
      doc.dispatchEvent(new FakeEvent("htmx:finally:swap"));
      return invoker.getAttribute("aria-expanded");
    };

    const whileOpen = swap();
    open = false;
    const whileClosed = swap();
    open = true;
    dispose();

    expect({ whileOpen, whileClosed, disposed: swap() }).toEqual({ whileOpen: "true", whileClosed: "false", disposed: "false" });
  });

  it("reads only the invokers that name the toggled popup", () => {
    const { doc, popup, other } = scene();
    const selectors: string[] = [];
    const query = doc.querySelectorAll.bind(doc);
    Object.assign(doc, {
      querySelectorAll: (selector: string) => {
        selectors.push(selector);
        return query(selector);
      },
    });
    const reads: string[] = [];
    const read = other.getAttribute.bind(other);
    Object.assign(other, {
      getAttribute: (name: string) => {
        reads.push(name);
        return read(name);
      },
    });
    mountExpandedState(popup as never);

    popup.dispatchEvent(new FakeEvent("beforetoggle", { newState: "open" }));
    popup.dispatchEvent(toggle("open"));

    expect({ selectors, reads }).toEqual({ selectors: ['[aria-controls="p"]', '[aria-controls="p"]'], reads: [] });
  });

  it("does nothing for a popup with no id, which no invoker could name", () => {
    const { doc, el } = createFakeTree();
    const popup = el("DIV", { popover: "auto" });
    const invoker = el("BUTTON", { "aria-controls": "", "aria-expanded": "false" });
    doc.root.append(popup, invoker);

    mountExpandedState(popup as never);
    popup.dispatchEvent(toggle("open"));

    expect(invoker.getAttribute("aria-expanded")).toBe("false");
  });

  it("removes both listeners on dispose, the `beforetoggle` one included", () => {
    const { popup } = scene();

    mountExpandedState(popup as never)();

    expect({ before: popup.listeners.get("beforetoggle")?.length ?? 0, toggle: popup.listeners.get("toggle")?.length ?? 0 }).toEqual({
      before: 0,
      toggle: 0,
    });
  });

  it("stops writing on a `beforetoggle` once disposed", () => {
    const { popup, invoker } = scene();
    mountExpandedState(popup as never)();

    popup.dispatchEvent(new FakeEvent("beforetoggle", { newState: "open" }));

    expect(invoker.getAttribute("aria-expanded")).toBe("false");
  });

  it("stops writing once disposed", () => {
    const { popup, invoker } = scene();
    mountExpandedState(popup as never)();

    popup.dispatchEvent(toggle("open"));

    expect(invoker.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("mountExpandedStates", () => {
  it("mounts every popover inside the root, and the root itself when it is one", () => {
    installCssEscape();
    const { doc, el } = createFakeTree();
    const rail = el("NAV");
    const first = el("DIV", { id: "f1", popover: "auto" });
    const second = el("DIV", { id: "f2", popover: "auto" });
    const a = el("BUTTON", { "aria-controls": "f1", "aria-expanded": "false" });
    const b = el("BUTTON", { "aria-controls": "f2", "aria-expanded": "false" });
    rail.append(a, first, b, second);
    doc.root.append(rail);

    mountExpandedStates(rail as never);
    first.dispatchEvent(toggle("open"));
    second.dispatchEvent(toggle("open"));

    expect([a.getAttribute("aria-expanded"), b.getAttribute("aria-expanded")]).toEqual(["true", "true"]);
  });

  it("skips a root that carries no popover attribute of its own", () => {
    const { doc, el } = createFakeTree();
    const rail = el("NAV", { id: "rail" });
    doc.root.append(rail);

    const dispose = mountExpandedStates(rail as never);

    expect({ before: rail.listeners.get("beforetoggle")?.length ?? 0, toggle: rail.listeners.get("toggle")?.length ?? 0 }).toEqual({
      before: 0,
      toggle: 0,
    });
    expect(dispose).not.toThrow();
  });
});
