import { describe, expect, it } from "bun:test";

import { mountScrollSpy } from "./scroll-spy";
import { createFakeFragmentPage } from "./viewport.fixture";
import type { FakeFragmentDocument, FakeIntersectionObserver, FakePositionedElement } from "./viewport.fixture";

interface Fixture {
  doc: FakeFragmentDocument;
  root: Element;
  links: FakePositionedElement[];
  sections: FakePositionedElement[];
  observer: () => FakeIntersectionObserver;
  marked: () => string[];
}

function fixture(hrefs: string[], sectionIds: string[] = hrefs.map((href) => href.slice(1))): Fixture {
  const page = createFakeFragmentPage();
  let order = 0;

  const sections = sectionIds.map((id) => {
    const section = page.element(++order);
    page.doc.ids.set(id, section);
    return section;
  });

  const links = hrefs.map((href) => {
    const link = page.element(++order);
    link.setAttribute("href", href);
    return link;
  });

  const root = { nodeType: 1, ownerDocument: page.doc, querySelectorAll: () => links } as unknown as Element;

  return {
    doc: page.doc,
    root,
    links,
    sections,
    observer: () => page.observers.at(-1) as FakeIntersectionObserver,
    marked: () => hrefs.filter((_, i) => links[i]?.getAttribute("aria-current") === "location"),
  };
}

describe("mountScrollSpy", () => {
  it("marks the intersecting section's link with aria-current='location'", () => {
    const f = fixture(["#one", "#two"]);
    mountScrollSpy({ root: f.root });

    f.observer().emit([{ target: f.sections[1] as FakePositionedElement, isIntersecting: true }]);

    expect(f.marked()).toEqual(["#two"]);
  });

  it("marks the first intersecting section in document order, and only that one", () => {
    const f = fixture(["#one", "#two", "#three"]);
    mountScrollSpy({ root: f.root });

    f.observer().emit([
      { target: f.sections[2] as FakePositionedElement, isIntersecting: true },
      { target: f.sections[1] as FakePositionedElement, isIntersecting: true },
    ]);

    expect(f.marked()).toEqual(["#two"]);
  });

  it("hands the marker on, removing it from the previous link", () => {
    const f = fixture(["#one", "#two"]);
    mountScrollSpy({ root: f.root });

    f.observer().emit([{ target: f.sections[0] as FakePositionedElement, isIntersecting: true }]);
    expect(f.marked()).toEqual(["#one"]);

    f.observer().emit([
      { target: f.sections[0] as FakePositionedElement, isIntersecting: false },
      { target: f.sections[1] as FakePositionedElement, isIntersecting: true },
    ]);

    expect(f.marked()).toEqual(["#two"]);
  });

  it("hands an explicit rootMargin to the observer unchanged", () => {
    const f = fixture(["#one"]);

    mountScrollSpy({ root: f.root, rootMargin: "10px 0px 0px 0px" });

    expect(f.observer().init?.rootMargin).toBe("10px 0px 0px 0px");
  });

  it("marks nothing while no section intersects", () => {
    const f = fixture(["#one", "#two"]);
    mountScrollSpy({ root: f.root });

    f.observer().emit([{ target: f.sections[0] as FakePositionedElement, isIntersecting: true }]);
    f.observer().emit([{ target: f.sections[0] as FakePositionedElement, isIntersecting: false }]);

    expect(f.marked()).toEqual([]);
  });

  it("observes the sections in document order, whatever order the links are in", () => {
    const f = fixture(["#two", "#one"], ["one", "two"]);
    mountScrollSpy({ root: f.root });

    f.observer().emit([
      { target: f.sections[0] as FakePositionedElement, isIntersecting: true },
      { target: f.sections[1] as FakePositionedElement, isIntersecting: true },
    ]);

    expect(f.marked()).toEqual(["#one"]);
  });

  it("skips a link whose fragment resolves to nothing rather than throwing", () => {
    const f = fixture(["#one", "#missing"], ["one"]);
    mountScrollSpy({ root: f.root });

    expect(f.observer().observed).toHaveLength(1);

    f.observer().emit([{ target: f.sections[0] as FakePositionedElement, isIntersecting: true }]);

    expect(f.marked()).toEqual(["#one"]);
  });

  it("disconnects and clears every stamped attribute on dispose", () => {
    const f = fixture(["#one", "#two"]);
    const dispose = mountScrollSpy({ root: f.root });
    f.observer().emit([{ target: f.sections[0] as FakePositionedElement, isIntersecting: true }]);

    dispose();

    expect(f.observer().disconnects).toBe(1);
    expect(f.marked()).toEqual([]);
  });
});
