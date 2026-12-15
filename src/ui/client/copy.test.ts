import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { COPY_BUTTON_ATTRS } from "../contracts/copy-button-contract";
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
});
