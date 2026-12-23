import { describe, expect, it } from "bun:test";

import { FakeEvent, createFakeTree } from "./dom.fixture";
import { resolveAxisOffset, clamp, openPopoverAt } from "./popover-anchor";

describe("clamp", () => {
  it("passes a value already inside the range through", () => {
    expect(clamp(50, 8, 392)).toBe(50);
  });

  it("pins to each bound in turn", () => {
    expect(clamp(2, 8, 392)).toBe(8);
    expect(clamp(500, 8, 392)).toBe(392);
  });

  it("resolves an inverted range to its high bound", () => {
    expect(clamp(5, 10, 2)).toBe(2);
  });
});

describe("resolveAxisOffset", () => {
  it("leaves a point that fits where it is", () => {
    expect(resolveAxisOffset(50, 100, 500, 8, false)).toBe(50);
  });

  it("holds the popup off each viewport edge by the margin", () => {
    expect(resolveAxisOffset(2, 100, 500, 8, false)).toBe(8);
    expect(resolveAxisOffset(450, 100, 500, 8, false)).toBe(392);
  });

  it("keeps a popup larger than the viewport at the margin, even where extent - size - margin is negative", () => {
    expect(resolveAxisOffset(100, 500, 300, 8, false)).toBe(8);
  });

  it("opens away from the point when the popup would not fit after it", () => {
    expect(resolveAxisOffset(450, 100, 500, 8, true)).toBe(350);
  });

  it("declines the flip when there is no room before the point either", () => {
    expect(resolveAxisOffset(450, 500, 500, 8, true)).toBe(8);
  });

  it("clamps instead of flipping when flip is off", () => {
    expect(resolveAxisOffset(450, 100, 500, 8, false)).toBe(392);
  });
});

describe("openPopoverAt — the deferred arm, its one listener outside the element", () => {
  function panel() {
    const { doc, el } = createFakeTree();
    const popup = el("DIV", { popover: "auto" });
    doc.root.append(popup);
    return { doc, popup };
  }

  const armed = (doc: { listeners: Map<string, unknown[]> }): number => doc.listeners.get("pointerup")?.length ?? 0;

  it("arms one capture listener on the document when the show is deferred", () => {
    const { doc, popup } = panel();

    openPopoverAt(popup as never, 10, 20, { afterPointerUp: true });

    expect(armed(doc)).toBe(1);
  });

  it("removes that listener when the returned disposer cancels the arm", () => {
    const { doc, popup } = panel();

    openPopoverAt(popup as never, 10, 20, { afterPointerUp: true })();

    expect(armed(doc)).toBe(0);
  });

  it("drops the pending show on pointercancel, so the next unrelated release opens nothing", () => {
    const { doc, popup } = panel();
    openPopoverAt(popup as never, 10, 20, { afterPointerUp: true });

    doc.dispatchEvent(new FakeEvent("pointercancel"));

    expect({ up: armed(doc), cancel: doc.listeners.get("pointercancel")?.length ?? 0 }).toEqual({ up: 0, cancel: 0 });
  });

  it("supersedes an earlier arm rather than stacking a second one on the document", () => {
    const { doc, popup } = panel();

    openPopoverAt(popup as never, 10, 20, { afterPointerUp: true });
    const second = openPopoverAt(popup as never, 30, 40, { afterPointerUp: true });

    expect(armed(doc)).toBe(1);
    second();
    expect(armed(doc)).toBe(0);
  });

  it("keeps a newer arm cancellable after a superseded call's disposer runs", () => {
    const { doc, popup } = panel();

    const first = openPopoverAt(popup as never, 10, 20, { afterPointerUp: true });
    openPopoverAt(popup as never, 30, 40, { afterPointerUp: true });
    first();
    openPopoverAt(popup as never, 50, 60, { afterPointerUp: true });

    expect(armed(doc)).toBe(1);
  });
});
