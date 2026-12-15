import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { DOWNLOAD_BUTTON_ATTRS } from "../contracts/download-button-contract";
import { createFakeTree } from "./dom.fixture";
import type { FakeElement } from "./dom.fixture";
import { downloadValue } from "./download";

interface Clicked {
  href: string;
  download: string;
  hidden: boolean;
  inBody: boolean;
}

function page() {
  const { doc, el } = createFakeTree();
  const polite = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.polite });
  const assertive = el("DIV", { "data-slot": ANNOUNCER_REGION_SLOTS.assertive });
  const button = el("BUTTON", {
    [DOWNLOAD_BUTTON_ATTRS.value]: "AAAA-BBBB\nCCCC-DDDD",
    [DOWNLOAD_BUTTON_ATTRS.filename]: "recovery-codes.txt",
    [DOWNLOAD_BUTTON_ATTRS.mediaType]: "text/plain;charset=utf-8",
    [DOWNLOAD_BUTTON_ATTRS.started]: "Codes downloaded",
    [DOWNLOAD_BUTTON_ATTRS.failed]: "Codes not downloaded",
  });
  doc.root.append(el("DIV", { "data-slot": "announcer" }).append(polite, assertive), button);
  const clicks: Clicked[] = [];
  const createElement = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const link = createElement(tag) as FakeElement & { href: string; download: string; hidden: boolean; click(): void };
    link.click = () => clicks.push({ href: link.href, download: link.download, hidden: link.hidden, inBody: doc.body.children.includes(link) });
    return link;
  };
  return { doc, win: doc.defaultView, polite, button: button as unknown as HTMLElement, clicks };
}

function heldBy(region: FakeElement): string[] {
  return region.children.map((node) => node.textContent);
}

const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL, warn: console.warn };
let blobs: Blob[] = [];
let revoked: string[] = [];

beforeEach(() => {
  blobs = [];
  revoked = [];
  console.warn = () => {};
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return `blob:https://forge.test/${blobs.length}`;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
});

afterEach(() => {
  URL.createObjectURL = originals.create;
  URL.revokeObjectURL = originals.revoke;
  console.warn = originals.warn;
});

describe("downloadValue", () => {
  it("clicks a hidden blob link named for the file, holding the text as the given type, then removes it", async () => {
    const { doc, button, clicks } = page();

    downloadValue(button);

    expect({ clicks, blob: { text: await blobs[0]?.text(), type: blobs[0]?.type }, linksLeft: doc.body.children.length }).toEqual({
      clicks: [{ href: "blob:https://forge.test/1", download: "recovery-codes.txt", hidden: true, inBody: true }],
      blob: { text: "AAAA-BBBB\nCCCC-DDDD", type: "text/plain;charset=utf-8" },
      linksLeft: 0,
    });
  });

  it("revokes the object URL only once its delay has passed, so a slower engine can still read it", () => {
    const { win, button } = page();

    downloadValue(button);
    const before = [...revoked];
    win.flush();

    expect({ before, after: revoked }).toEqual({ before: [], after: ["blob:https://forge.test/1"] });
  });

  it("speaks the started message, and again on a second press", () => {
    const { win, polite, button } = page();
    const spoken: string[] = [];
    const append = polite.append.bind(polite);
    polite.append = (...nodes: FakeElement[]) => {
      spoken.push(...nodes.map((node) => node.textContent));
      return append(...nodes);
    };

    downloadValue(button);
    win.flush();
    downloadValue(button);
    win.flush();

    expect(spoken).toEqual(["Codes downloaded", "Codes downloaded"]);
  });

  it("speaks the failed message and clicks nothing when the browser cannot build the file", () => {
    URL.createObjectURL = () => {
      throw new DOMException("Blob URLs are disabled.", "SecurityError");
    };
    const { win, polite, button, clicks } = page();

    downloadValue(button);
    win.flush();

    expect({ clicks, held: heldBy(polite) }).toEqual({ clicks: [], held: ["Codes not downloaded"] });
  });
});
