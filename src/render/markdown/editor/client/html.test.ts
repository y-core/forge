import { describe, expect, it } from "bun:test";

import { createHtmlSurface } from "./html";

interface FakeNode {
  readonly tag: string;
  readonly dataset: Record<string, string>;
  readonly ownerDocument: { readonly defaultView: null };
  innerHTML: string;
  appendChild(child: FakeNode): void;
}

function createFakeNode(tag: string): FakeNode {
  return { tag, dataset: {}, ownerDocument: { defaultView: null }, innerHTML: "", appendChild: () => undefined };
}

function createFakeHost(): HTMLElement {
  return { ownerDocument: { createElement: createFakeNode }, appendChild: () => undefined } as unknown as HTMLElement;
}

describe("createHtmlSurface → prepare", () => {
  it("renders the same text again after the dialect threw on it", () => {
    let failing = true;
    const html = (markdown: string): string => {
      if (failing) throw new Error("dialect failed");
      return `<p>${markdown}</p>`;
    };
    const surface = createHtmlSurface(createFakeHost(), createFakeNode("shadow") as unknown as ShadowRoot, html, undefined);

    expect(() => surface.prepare("a")).toThrow("dialect failed");
    failing = false;
    surface.prepare("a")();

    expect(surface.container.innerHTML).toBe("<p>a</p>");
  });
});
