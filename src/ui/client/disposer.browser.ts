import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { mount } from "./browser.fixture";
import * as client from "./mod";

declare global {
  interface Window {
    forge: typeof import("./mod");
    dispose?: () => void;
  }
}

const EXPOSE = { expose: { forge: "./ui/client/mod" } };

/** Barrel exports that address no element of the consumer's, so there is no element to be gone. */
const NOT_CONTROLLERS = new Set([
  "readActiveElement",
  "registerAfterTransitions",
  "announce",
  "convertToElement",
  "findClosestAcross",
  "computed",
  "contains",
  "createSignal",
  "disposeScopesIn",
  "effect",
  "findElementInTree",
  "readEventTarget",
  "isRtl",
  "readOwnerDocument",
  "readOwnerWindow",
  "queryAcross",
  "queryTrees",
  "registerScope",
  "resumeScope",
  "readLocalStorage",
  "findShadowTrees",
  "createSignalRecord",
  "writeSignal",
]);

interface DisposerCase {
  readonly controller: string;
  readonly html: string;
  /** Runs in the page: mounts the controller on `#root` and stores its disposer on `window.dispose`. */
  readonly install: () => void;
}

const CASES: readonly DisposerCase[] = [
  {
    controller: "bindAttr",
    html: '<div id="root"><span data-bind-attr="title:name"></span></div>',
    install: () => {
      window.dispose = window.forge.bindAttr(
        document.querySelector<HTMLElement>("#root") as HTMLElement,
        window.forge.createSignalRecord({ name: "a" }),
      );
    },
  },
  {
    controller: "bindControls",
    html: '<form id="root"><input data-field="name" value="a"></form>',
    install: () => {
      window.dispose = window.forge.bindControls(
        document.querySelector<HTMLElement>("#root") as HTMLElement,
        window.forge.createSignalRecord({ name: "a" }),
      );
    },
  },
  {
    controller: "bindText",
    html: '<div id="root"><span data-bind-text="name"></span></div>',
    install: () => {
      window.dispose = window.forge.bindText(
        document.querySelector<HTMLElement>("#root") as HTMLElement,
        window.forge.createSignalRecord({ name: "a" }),
      );
    },
  },
  {
    controller: "lazy",
    html: '<div id="root" data-ref="widget" style="height: 40px">widget</div>',
    install: () => {
      window.dispose = window.forge.registerLazyImport({ ref: "widget", load: () => new Promise(() => {}), init: () => {} });
    },
  },
  {
    controller: "mountCarouselDots",
    html: `<nav id="root"><a href="#s1" data-selected class="on">1</a><a href="#s2" class="off">2</a></nav>
<div data-slot="carousel-strip"><div id="s1">one</div><div id="s2">two</div></div>`,
    install: () => {
      window.dispose = window.forge.mountCarouselDots({ root: document.querySelector<HTMLElement>("#root") as HTMLElement });
    },
  },
  {
    controller: "mountNavDrawer",
    html: '<details id="root" open><summary>Menu</summary><div><a href="#a">A</a></div></details>',
    install: () => {
      window.dispose = window.forge.mountNavDrawer({
        element: document.querySelector<HTMLElement>("#root") as HTMLElement,
        query: "(min-width: 0px)",
      });
    },
  },
  {
    controller: "mountRovingFocus",
    html: '<div id="root"><button data-item>a</button><button data-item>b</button></div>',
    install: () => {
      window.dispose = window.forge.mountRovingFocus(document.querySelector<HTMLElement>("#root") as HTMLElement, {
        items: "[data-item]",
        typeahead: true,
      });
    },
  },
  {
    controller: "mountScrollSpy",
    html: '<nav id="root"><a href="#one">One</a><a href="#two">Two</a></nav><section id="one">One</section><section id="two">Two</section>',
    install: () => {
      window.dispose = window.forge.mountScrollSpy({ root: document.querySelector<HTMLElement>("#root") as HTMLElement });
    },
  },
  {
    controller: "mountViewportCollapse",
    html: '<details id="root" open><summary>Menu</summary><a href="#a">A</a></details>',
    install: () => {
      window.dispose = window.forge.mountViewportCollapse({
        element: document.querySelector<HTMLElement>("#root") as HTMLElement,
        query: "(min-width: 0px)",
      });
    },
  },
  {
    controller: "openPopoverAt",
    html: '<div id="root" popover="auto">menu</div>',
    install: () => {
      window.dispose = window.forge.openPopoverAt(document.querySelector<HTMLElement>("#root") as HTMLElement, 10, 20);
    },
  },
  {
    controller: "openPopoverAt",
    html: '<div id="root" popover="auto">menu</div>',
    install: () => {
      window.dispose = window.forge.openPopoverAt(document.querySelector<HTMLElement>("#root") as HTMLElement, 10, 20, { afterPointerUp: true });
    },
  },
  {
    controller: "resume",
    html: '<div id="root" data-scope="disposer-probe"></div>',
    install: () => {
      window.forge.registerScope("disposer-probe", {
        eager: true,
        setup: () => {
          const timer = setInterval(() => {}, 1000);
          return () => clearInterval(timer);
        },
      });
      window.dispose = window.forge.resume();
    },
  },
];

/** Every warning, error and uncaught exception the page reports from here on. */
function complaints(page: Page): string[] {
  const seen: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") seen.push(message.text());
  });
  page.on("pageerror", (error) => seen.push(error.message));
  return seen;
}

test.describe("a disposer called after its element is gone", () => {
  test("has a case for every controller the barrel exports", () => {
    const controllers = Object.entries(client)
      .filter(([name, value]) => typeof value === "function" && !NOT_CONTROLLERS.has(name))
      .map(([name]) => name);

    expect([...new Set(CASES.map((entry) => entry.controller))].sort()).toEqual(controllers.sort());
  });

  for (const [index, entry] of CASES.entries()) {
    test(`${entry.controller} #${index} tears down without a throw or a report`, async ({ page }) => {
      await mount(page, entry.html, EXPOSE);
      const seen = complaints(page);
      await page.evaluate(entry.install);
      expect(seen).toEqual([]);

      await page.evaluate(() => document.querySelector("#root")?.remove());
      await page.evaluate(() => window.dispose?.());
      await page.evaluate(() => new Promise((settled) => requestAnimationFrame(settled)));

      expect(seen).toEqual([]);
    });
  }
});
