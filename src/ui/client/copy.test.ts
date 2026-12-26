import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { COPY_BUTTON_ATTRS, COPY_BUTTON_RESET_MS } from "../contracts/copy-button-contract";
import { copyToClipboard } from "./copy";
import { createFakeTree } from "./dom.fixture";
import type { FakeElement } from "./dom.fixture";

interface FakeClipboard {
  written: string[];
  writeText(text: string): Promise<void>;
}

function acceptingClipboard(): FakeClipboard {
  const written: string[] = [];
  return {
    written,
    writeText: (text) => {
      written.push(text);
      return Promise.resolve();
    },
  };
}

function refusingClipboard(): FakeClipboard {
  return { written: [], writeText: () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError")) };
}

function page(clipboard: FakeClipboard | undefined) {
  const { doc, el } = createFakeTree();
  const polite = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.polite });
  const assertive = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.assertive });
  const button = el("BUTTON", {
    [COPY_BUTTON_ATTRS.value]: "JBSWY3DPEHPK3PXP",
    [COPY_BUTTON_ATTRS.copied]: "Key copied",
    [COPY_BUTTON_ATTRS.failed]: "Key not copied",
  });
  doc.root.append(el("DIV", { "data-slot": "announcer" }).append(polite, assertive), button);
  if (clipboard) Object.assign(doc.defaultView.navigator, { clipboard });
  return { win: doc.defaultView, polite, assertive, button: button as unknown as HTMLElement };
}

function heldBy(region: FakeElement): string[] {
  return region.children.map((node) => node.textContent);
}

function spokenIn(region: FakeElement): string[] {
  const spoken: string[] = [];
  const append = region.append.bind(region);
  region.append = (...nodes: FakeElement[]) => {
    spoken.push(...nodes.map((node) => node.textContent));
    return append(...nodes);
  };
  return spoken;
}

const originalWarn = console.warn;

beforeEach(() => {
  console.warn = () => {};
});

afterEach(() => {
  console.warn = originalWarn;
});

describe("copyToClipboard", () => {
  it("writes the button's text to the clipboard and speaks the copied message politely", async () => {
    const clipboard = acceptingClipboard();
    const { win, polite, assertive, button } = page(clipboard);

    await copyToClipboard(button);
    win.flush();

    expect({ written: clipboard.written, polite: heldBy(polite), assertive: heldBy(assertive) }).toEqual({
      written: ["JBSWY3DPEHPK3PXP"],
      polite: ["Key copied"],
      assertive: [],
    });
  });

  it("speaks a second copy too, because pressing again is a new event", async () => {
    const { win, polite, button } = page(acceptingClipboard());
    const spoken = spokenIn(polite);

    await copyToClipboard(button);
    win.flush();
    await copyToClipboard(button);
    win.flush();

    expect(spoken).toEqual(["Key copied", "Key copied"]);
  });

  it("speaks the failed message when the browser refuses the write", async () => {
    const { win, polite, button } = page(refusingClipboard());

    await copyToClipboard(button);
    win.flush();

    expect(heldBy(polite)).toEqual(["Key not copied"]);
  });

  it("speaks the failed message where the page has no clipboard, as outside a secure context", async () => {
    const { win, polite, button } = page(undefined);

    await copyToClipboard(button);
    win.flush();

    expect(heldBy(polite)).toEqual(["Key not copied"]);
  });

  const outcomes = [
    { name: "copied when the write lands", clipboard: acceptingClipboard, state: "copied" },
    { name: "failed when the browser refuses the write", clipboard: refusingClipboard, state: "failed" },
    { name: "failed where the page has no clipboard", clipboard: () => undefined, state: "failed" },
  ];
  for (const { name, clipboard, state } of outcomes) {
    it(`shows ${name}, and returns to rest after 1.6 s`, async () => {
      const { win, button } = page(clipboard());

      await copyToClipboard(button);
      const shown = button.getAttribute("data-state");
      win.advance(COPY_BUTTON_RESET_MS - 1);
      const held = button.getAttribute("data-state");
      win.advance(1);

      expect({ reset: COPY_BUTTON_RESET_MS, shown, held, rest: button.hasAttribute("data-state") }).toEqual({
        reset: 1600,
        shown: state,
        held: state,
        rest: false,
      });
    });
  }

  it("restarts the full time on a second press", async () => {
    const { win, button } = page(acceptingClipboard());

    await copyToClipboard(button);
    win.advance(1000);
    await copyToClipboard(button);
    win.advance(COPY_BUTTON_RESET_MS - 1);
    const held = button.getAttribute("data-state");
    win.advance(1);

    expect({ held, rest: button.hasAttribute("data-state") }).toEqual({ held: "copied", rest: false });
  });

  it("shows only copied when a success follows a failure", async () => {
    const { win, button } = page(refusingClipboard());

    await copyToClipboard(button);
    const first = button.getAttribute("data-state");
    Object.assign(win.navigator, { clipboard: acceptingClipboard() });
    await copyToClipboard(button);

    expect({ first, second: button.getAttribute("data-state") }).toEqual({ first: "failed", second: "copied" });
  });

  it("leaves the button's label alone and claims no pressed state while it shows an outcome", async () => {
    const { button } = page(acceptingClipboard());
    button.setAttribute("aria-label", "Copy key");

    await copyToClipboard(button);

    expect({
      state: button.getAttribute("data-state"),
      label: button.getAttribute("aria-label"),
      pressed: button.hasAttribute("aria-pressed"),
    }).toEqual({ state: "copied", label: "Copy key", pressed: false });
  });
});
