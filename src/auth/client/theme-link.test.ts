import { describe, expect, it } from "bun:test";

import { FakeEvent, createFakeTree } from "../../ui/client/dom.fixture";
import { THEME_ATTR } from "../../ui/contracts/theme-toggle-contract";
import { mountThemeLink, withThemeParam } from "./theme-link";

const BASE = "https://app.example/app/settings?tab=profile";

function page(theme?: string) {
  const { doc, el } = createFakeTree();
  Object.assign(doc, { documentElement: doc.root, baseURI: BASE });
  if (theme !== undefined) doc.root.setAttribute(THEME_ATTR, theme);
  return { doc, el };
}

describe("withThemeParam", () => {
  for (const { label, theme, href, expected } of [
    { label: "a same-origin path", theme: "dark", href: "/auth/signin?next=%2Fdash", expected: "/auth/signin?next=%2Fdash&theme=dark" },
    { label: "a path with no query", theme: "light", href: "/auth/signin", expected: "/auth/signin?theme=light" },
    { label: "a path with a fragment", theme: "system", href: "/a?b=c#top", expected: "/a?b=c&theme=system#top" },
    {
      label: "an absolute URL on another origin",
      theme: "dark",
      href: "https://auth.example/account?client=app",
      expected: "https://auth.example/account?client=app&theme=dark",
    },
    { label: "an href already naming a theme", theme: "dark", href: "/auth/signin?theme=light", expected: "/auth/signin?theme=dark" },
    { label: "a document-relative path", theme: "dark", href: "signin", expected: "/app/signin?theme=dark" },
    { label: "a query-only href", theme: "dark", href: "?tab=auth", expected: "/app/settings?tab=auth&theme=dark" },
    { label: "a fragment-only href", theme: "dark", href: "#top", expected: "/app/settings?tab=profile&theme=dark#top" },
    { label: "an absolute URL on the page's own origin", theme: "light", href: "https://app.example/auth", expected: "/auth?theme=light" },
  ]) {
    it(`sets the page's preference on ${label}`, () => {
      const { el } = page(theme);
      expect(withThemeParam(el("A") as unknown as Element, href)).toBe(expected);
    });
  }

  for (const { label, theme } of [
    { label: "no preference on <html>", theme: undefined },
    { label: "an empty preference", theme: "" },
    { label: "a preference forge does not know", theme: "sepia" },
    { label: "a preference in another case", theme: "Dark" },
  ]) {
    it(`leaves the href unchanged for ${label}`, () => {
      const { el } = page(theme);
      expect(withThemeParam(el("A") as unknown as Element, "/auth/signin?next=%2F")).toBe("/auth/signin?next=%2F");
    });
  }
});

describe("mountThemeLink", () => {
  const ACCOUNT = "https://auth.example/account?client=app";

  for (const type of ["click", "auxclick"]) {
    it(`writes the preference held when the link is followed by a ${type}, not the one at mount`, () => {
      const { doc, el } = page("light");
      const link = el("A", { href: ACCOUNT });
      mountThemeLink(link as unknown as HTMLElement, new AbortController().signal);
      doc.root.setAttribute(THEME_ATTR, "dark");
      link.dispatchEvent(new FakeEvent(type));
      expect(link.getAttribute("href")).toBe(`${ACCOUNT}&theme=dark`);
    });
  }

  it("replaces the preference a previous follow wrote, so the link carries one theme", () => {
    const { doc, el } = page("light");
    const link = el("A", { href: ACCOUNT });
    mountThemeLink(link as unknown as HTMLElement, new AbortController().signal);
    link.dispatchEvent(new FakeEvent("click"));
    doc.root.setAttribute(THEME_ATTR, "dark");
    link.dispatchEvent(new FakeEvent("click"));
    expect(link.getAttribute("href")).toBe(`${ACCOUNT}&theme=dark`);
  });

  it("mounts nothing on a root that is not a link", () => {
    const { el } = page("dark");
    const root = el("BUTTON", { href: ACCOUNT });
    mountThemeLink(root as unknown as HTMLElement, new AbortController().signal);
    root.dispatchEvent(new FakeEvent("click"));
    expect(root.getAttribute("href")).toBe(ACCOUNT);
  });

  it("stops writing once its signal aborts", () => {
    const { el } = page("dark");
    const link = el("A", { href: ACCOUNT });
    const controller = new AbortController();
    mountThemeLink(link as unknown as HTMLElement, controller.signal);
    controller.abort();
    link.dispatchEvent(new FakeEvent("click"));
    expect(link.getAttribute("href")).toBe(ACCOUNT);
  });
});
