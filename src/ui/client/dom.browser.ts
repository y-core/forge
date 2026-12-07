import { expect, test } from "@playwright/test";

import { mount } from "./browser.fixture";

declare global {
  interface Window {
    forgeDom: typeof import("./dom");
  }
}

const EXPOSE = { expose: { forgeDom: "./ui/client/dom" } };

/** A host element with an open shadow root containing a focusable button and a nested div. */
const SHADOW_FIXTURE = `
  <div id="host"></div>
  <script>
    const root = document.querySelector("#host").attachShadow({ mode: "open" });
    root.innerHTML = '<div id="inner-wrap"><button id="inner">inside</button></div>';
  </script>
`;

test.describe("readActiveElement", () => {
  test("reaches into an open shadow root where document.activeElement stops at the host", async ({ page }) => {
    await mount(page, SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      const host = document.querySelector("#host");
      const inner = host?.shadowRoot?.querySelector<HTMLElement>("#inner");
      inner?.focus();
      return { utility: window.forgeDom.readActiveElement(document)?.id ?? null, bareGlobal: document.activeElement?.id ?? null };
    });

    expect(result).toEqual({ utility: "inner", bareGlobal: "host" });
  });

  test("returns the plain focused element when no shadow root is involved", async ({ page }) => {
    await mount(page, '<button id="plain">go</button>', EXPOSE);

    const id = await page.evaluate(() => {
      document.querySelector<HTMLElement>("#plain")?.focus();
      return window.forgeDom.readActiveElement(document)?.id ?? null;
    });

    expect(id).toBe("plain");
  });
});

test.describe("readEventTarget", () => {
  test("returns the element actually hit, where event.target reports the retargeted host", async ({ page }) => {
    await mount(page, SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      return new Promise<{ utility: string | null; bareGlobal: string | null }>((resolve) => {
        document.addEventListener(
          "click",
          (event) => {
            resolve({
              utility: (window.forgeDom.readEventTarget(event) as Element | null)?.id ?? null,
              bareGlobal: (event.target as Element | null)?.id ?? null,
            });
          },
          { once: true },
        );
        const host = document.querySelector("#host");
        host?.shadowRoot?.querySelector<HTMLElement>("#inner")?.click();
      });
    });

    expect(result).toEqual({ utility: "inner", bareGlobal: "host" });
  });

  test("falls back to event.target for a non-composed event", async ({ page }) => {
    await mount(page, '<div id="plain"></div>', EXPOSE);

    const id = await page.evaluate(() => {
      return new Promise<string | null>((resolve) => {
        const el = document.querySelector("#plain");
        el?.addEventListener("ping", (event) => resolve((window.forgeDom.readEventTarget(event) as Element | null)?.id ?? null));
        el?.dispatchEvent(new CustomEvent("ping", { composed: false }));
      });
    });

    expect(id).toBe("plain");
  });
});

/** A shadow root holding a button and an `<a href>` whose `host` is a URL component, not a shadow host. */
const ANCHOR_SHADOW_FIXTURE = `
  <div data-scope="demo" id="scope"><div id="widget"></div></div>
  <script>
    const root = document.querySelector("#widget").attachShadow({ mode: "open" });
    root.innerHTML = '<button id="btn">go</button><a id="link" href="https://example.com/deep">link</a>';
  </script>
`;

test.describe("findClosestAcross", () => {
  test("resolves a delegated click on an <a href> instead of throwing on its URL host", async ({ page }) => {
    await mount(page, ANCHOR_SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      return new Promise<{ scope: string | null; anchorHost: string; error: string | null }>((resolve) => {
        const widget = document.querySelector("#widget");
        const link = widget?.shadowRoot?.querySelector<HTMLAnchorElement>("#link");
        document.addEventListener(
          "click",
          (event) => {
            event.preventDefault();
            const anchorHost = link?.host ?? "";
            try {
              const hit = window.forgeDom.findClosestAcross(window.forgeDom.readEventTarget(event) as Node, "[data-scope]");
              resolve({ scope: hit?.id ?? null, anchorHost, error: null });
            } catch (error) {
              resolve({ scope: null, anchorHost, error: String(error) });
            }
          },
          { once: true },
        );
        link?.click();
      });
    });

    expect(result).toEqual({ scope: "scope", anchorHost: "example.com", error: null });
  });

  test("crosses a shadow boundary where Element.closest is confined to its own tree", async ({ page }) => {
    await mount(page, ANCHOR_SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      const btn = document.querySelector("#widget")?.shadowRoot?.querySelector("#btn");
      if (!btn) return null;
      return { utility: window.forgeDom.findClosestAcross(btn, "[data-scope]")?.id ?? null, bareGlobal: btn.closest("[data-scope]")?.id ?? null };
    });

    expect(result).toEqual({ utility: "scope", bareGlobal: null });
  });

  test("returns null when the climb reaches the document without a match", async ({ page }) => {
    await mount(page, '<div id="wrap"><a id="link" href="https://example.com/deep">link</a></div>', EXPOSE);

    const isNull = await page.evaluate(() => window.forgeDom.findClosestAcross(document.querySelector("#link"), "[data-scope]") === null);

    expect(isNull).toBe(true);
  });

  test("terminates on a detached subtree rooted at an <a href> with an absolute URL", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const result = await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "https://example.com/deep";
      const leaf = document.createElement("span");
      link.append(leaf);
      try {
        const hit = window.forgeDom.findClosestAcross(leaf, "[data-scope]");
        return { hit: hit?.id ?? null, rootHost: link.host, connected: leaf.isConnected, error: null };
      } catch (error) {
        return { hit: null, rootHost: link.host, connected: leaf.isConnected, error: String(error) };
      }
    });

    expect(result).toEqual({ hit: null, rootHost: "example.com", connected: false, error: null });
  });

  // A detached anchor resolves a relative href against the document base and reports the page's own
  // origin, so a relative href is no safer here than an absolute one.
  test("terminates on a detached subtree rooted at an <a href> with a relative URL", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const result = await page.evaluate(() => {
      const link = document.createElement("a");
      link.setAttribute("href", "/relative");
      const leaf = document.createElement("span");
      link.append(leaf);
      try {
        const hit = window.forgeDom.findClosestAcross(leaf, "[data-scope]");
        return { hit: hit?.id ?? null, rootHostEmpty: link.host === "", error: null };
      } catch (error) {
        return { hit: null, rootHostEmpty: link.host === "", error: String(error) };
      }
    });

    expect(result).toEqual({ hit: null, rootHostEmpty: false, error: null });
  });
});

test.describe("contains", () => {
  test("climbs the shadow host where Node.contains stops at the boundary", async ({ page }) => {
    await mount(page, SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      const host = document.querySelector("#host");
      const inner = host?.shadowRoot?.querySelector("#inner");
      if (!host || !inner) return null;
      return { utility: window.forgeDom.hasDescendant(document.body, inner), bareGlobal: document.body.contains(inner) };
    });

    expect(result).toEqual({ utility: true, bareGlobal: false });
  });

  test("still answers no for an element that is genuinely outside", async ({ page }) => {
    await mount(page, `${SHADOW_FIXTURE}<div id="outside"></div>`, EXPOSE);

    const result = await page.evaluate(() => {
      const host = document.querySelector("#host");
      const outside = document.querySelector("#outside");
      return outside ? window.forgeDom.hasDescendant(host, outside) : null;
    });

    expect(result).toBe(false);
  });

  test("answers no for a detached subtree rooted at an <a href> rather than throwing", async ({ page }) => {
    await mount(page, '<div id="parent"></div>', EXPOSE);

    const result = await page.evaluate(() => {
      const parent = document.querySelector("#parent");
      const link = document.createElement("a");
      link.href = "https://example.com/deep";
      const leaf = document.createElement("span");
      link.append(leaf);
      try {
        return { contained: window.forgeDom.hasDescendant(parent, leaf), rootHost: link.host, error: null };
      } catch (error) {
        return { contained: null, rootHost: link.host, error: String(error) };
      }
    });

    expect(result).toEqual({ contained: false, rootHost: "example.com", error: null });
  });

  test("still answers yes within a detached subtree, where no boundary is crossed", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const contained = await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "https://example.com/deep";
      const leaf = document.createElement("span");
      link.append(leaf);
      return window.forgeDom.hasDescendant(link, leaf);
    });

    expect(contained).toBe(true);
  });

  test("answers no for a null parent or child rather than throwing", async ({ page }) => {
    await mount(page, '<div id="plain"></div>', EXPOSE);

    const result = await page.evaluate(() => {
      const el = document.querySelector("#plain");
      return [window.forgeDom.hasDescendant(null, el), window.forgeDom.hasDescendant(el, null), window.forgeDom.hasDescendant(el, el)];
    });

    expect(result).toEqual([false, false, true]);
  });
});

test.describe("readOwnerDocument / readOwnerWindow", () => {
  test("resolve an iframe's own realm, not the top-level one", async ({ page }) => {
    await mount(page, '<iframe id="frame" srcdoc="<button id=\'framed\'>go</button>"></iframe>', EXPOSE);

    const result = await page.evaluate(async () => {
      const frame = document.querySelector<HTMLIFrameElement>("#frame");
      if (!frame) return null;
      if (!frame.contentDocument?.querySelector("#framed")) {
        await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      }
      const framed = frame.contentDocument?.querySelector("#framed");
      if (!framed) return null;
      return {
        sameDocumentAsTop: window.forgeDom.readOwnerDocument(framed) === document,
        isFrameDocument: window.forgeDom.readOwnerDocument(framed) === frame.contentDocument,
        sameWindowAsTop: window.forgeDom.readOwnerWindow(framed) === window,
        isFrameWindow: window.forgeDom.readOwnerWindow(framed) === frame.contentWindow,
      };
    });

    expect(result).toEqual({ sameDocumentAsTop: false, isFrameDocument: true, sameWindowAsTop: false, isFrameWindow: true });
  });

  test("resolve a document argument to itself rather than delegating to the global", async ({ page }) => {
    await mount(page, '<iframe id="frame" srcdoc="<p>hi</p>"></iframe>', EXPOSE);

    const result = await page.evaluate(async () => {
      const frame = document.querySelector<HTMLIFrameElement>("#frame");
      if (!frame) return null;
      if (!frame.contentDocument?.body.firstChild) {
        await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      }
      const frameDoc = frame.contentDocument;
      // A Document's own `ownerDocument` is null; without the identity check this would silently
      // resolve to the top-level document.
      return frameDoc ? window.forgeDom.readOwnerDocument(frameDoc) === frameDoc : null;
    });

    expect(result).toBe(true);
  });

  test("fall back to the ambient realm for a null node", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const result = await page.evaluate(() => ({
      doc: window.forgeDom.readOwnerDocument(null) === document,
      win: window.forgeDom.readOwnerWindow(null) === window,
    }));

    expect(result).toEqual({ doc: true, win: true });
  });
});

test.describe("convertToElement", () => {
  test("accepts an element from another realm that instanceof HTMLElement rejects", async ({ page }) => {
    await mount(page, '<iframe id="frame" srcdoc="<button id=\'framed\'>go</button>"></iframe>', EXPOSE);

    const result = await page.evaluate(async () => {
      const frame = document.querySelector<HTMLIFrameElement>("#frame");
      if (!frame) return null;
      if (!frame.contentDocument?.querySelector("#framed")) {
        await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      }
      const framed = frame.contentDocument?.querySelector("#framed");
      if (!framed) return null;
      return { utility: window.forgeDom.convertToElement(framed)?.id ?? null, bareGlobal: framed instanceof HTMLElement };
    });

    expect(result).toEqual({ utility: "framed", bareGlobal: false });
  });

  test("rejects a non-element target", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const result = await page.evaluate(() => [
      window.forgeDom.convertToElement(null),
      window.forgeDom.convertToElement(document),
      window.forgeDom.convertToElement(document.createTextNode("x")),
    ]);

    expect(result).toEqual([null, null, null]);
  });
});

test.describe("findElementInTree", () => {
  test("resolves an id inside a shadow root, where document.getElementById cannot see it", async ({ page }) => {
    await mount(page, SHADOW_FIXTURE, EXPOSE);

    const result = await page.evaluate(() => {
      const wrap = document.querySelector("#host")?.shadowRoot?.querySelector("#inner-wrap");
      if (!wrap) return null;
      return { utility: window.forgeDom.findElementInTree(wrap, "inner")?.id ?? null, bareGlobal: document.getElementById("inner")?.id ?? null };
    });

    expect(result).toEqual({ utility: "inner", bareGlobal: null });
  });

  test("resolves a document-scoped id exactly as the document lookup would", async ({ page }) => {
    await mount(page, '<div id="wrap"><button id="target">go</button></div>', EXPOSE);

    const result = await page.evaluate(() => {
      const wrap = document.querySelector("#wrap");
      if (!wrap) return null;
      return { utility: window.forgeDom.findElementInTree(wrap, "target")?.id ?? null, bareGlobal: document.getElementById("target")?.id ?? null };
    });

    expect(result).toEqual({ utility: "target", bareGlobal: "target" });
  });

  // A detached subtree's `getRootNode()` is its topmost ancestor element, which has no
  // `getElementById` at all.
  test("falls back to the owner document for a detached subtree, whose root is an Element", async ({ page }) => {
    await mount(page, '<div id="wrap"><button id="target">go</button></div>', EXPOSE);

    const result = await page.evaluate(() => {
      const detachedRoot = document.createElement("div");
      const leaf = document.createElement("span");
      detachedRoot.append(leaf);
      const root = leaf.getRootNode() as Partial<Document> & { nodeType: number };
      const probe = { rootIsElement: root.nodeType === 1, rootHasLookup: typeof root.getElementById, connected: leaf.isConnected };
      try {
        return { ...probe, found: window.forgeDom.findElementInTree(leaf, "target")?.id ?? null, error: null };
      } catch (error) {
        return { ...probe, found: null, error: String(error) };
      }
    });

    expect(result).toEqual({ rootIsElement: true, rootHasLookup: "undefined", connected: false, found: "target", error: null });
  });

  test("answers null for an empty id rather than asking the tree for one", async ({ page }) => {
    await mount(page, '<div id="wrap"><button id="target">go</button></div>', EXPOSE);

    const result = await page.evaluate(() => {
      const wrap = document.querySelector("#wrap");
      return wrap ? window.forgeDom.findElementInTree(wrap, "") : "no wrap";
    });

    expect(result).toBe(null);
  });
});

const EXIT_FADE_FIXTURE = `
  <style>
    #menu { opacity: 0; transition: opacity 300ms, display 300ms allow-discrete, overlay 300ms allow-discrete; }
    #menu:popover-open { opacity: 1; }
  </style>
  <div id="menu" popover><p>old</p></div>
`;

test.describe("registerAfterTransitions", { tag: "@cross-engine" }, () => {
  // Only Chromium transitions `overlay`, so elsewhere the popover leaves the top layer at once, no fade runs, and nothing is pending.
  test("keeps a reopen's content when the handle settles the pending teardown first", async ({ page, browserName }) => {
    await mount(page, EXIT_FADE_FIXTURE, EXPOSE);

    const result = await page.evaluate(async () => {
      const menu = document.querySelector<HTMLElement>("#menu");
      if (!menu) return null;
      const reopen = async (settleFirst: boolean) => {
        menu.showPopover();
        await Promise.all(menu.getAnimations().map((animation) => animation.finished));
        menu.hidePopover();
        const fading = menu.getAnimations().length > 0;
        const settle = window.forgeDom.registerAfterTransitions(menu, () => menu.replaceChildren());
        if (settleFirst) settle();
        const row = document.createElement("p");
        row.textContent = "new";
        menu.replaceChildren(row);
        menu.showPopover();
        await Promise.allSettled(menu.getAnimations().map((animation) => animation.finished));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const rows = menu.textContent;
        menu.hidePopover();
        return { fading, rows };
      };
      const utility = await reopen(true);
      const bare = await reopen(false);
      return { fading: utility.fading && bare.fading, utility: utility.rows, bare: bare.rows };
    });

    const fades = browserName === "chromium";
    expect(result).toEqual({ fading: fades, utility: "new", bare: fades ? "" : "new" });
  });
});

test.describe("resume — shadow delegation", () => {
  test("dispatches an action for a trigger inside a shadow root", async ({ page }) => {
    await mount(
      page,
      `<div data-scope="demo" id="scope"></div>
       <script>
         const root = document.querySelector("#scope").attachShadow({ mode: "open" });
         root.innerHTML = '<button id="btn" data-on-click="act">go</button>';
       </script>`,
      { expose: { forgeDom: "./ui/client/dom", forgeResume: "./ui/client/resume" } },
    );

    const calls = await page.evaluate(() => {
      const seen: string[] = [];
      window.forgeResume.registerScope("demo", {
        on: {
          act: () => {
            seen.push("act");
          },
        },
      });
      window.forgeResume.resume();
      const scope = document.querySelector("#scope");
      scope?.shadowRoot?.querySelector<HTMLElement>("#btn")?.click();
      return seen;
    });

    expect(calls).toEqual(["act"]);
  });
});

declare global {
  interface Window {
    forgeResume: typeof import("./resume");
  }
}
