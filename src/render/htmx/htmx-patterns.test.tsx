import { describe, expect, it } from "bun:test";

import { readAttributes } from "../../testing/markup";
import { render } from "../../testing/render";
import { Dialog } from "../../ui/core/dialog";
import { jsx } from "../jsx/jsx-runtime";
import {
  createAsyncDialogTriggerAttrs,
  createDependentSelectAttrs,
  createFormSubmitAttrs,
  createInfiniteScrollAttrs,
  createInlineValidationAttrs,
  createLiveSearchAttrs,
  createOobAppendAttrs,
  createOobSwapAttrs,
  createPaginatedTableLinkAttrs,
  SWAP,
} from "./htmx-patterns";

describe("SWAP", () => {
  it("has correct string values", () => {
    expect(SWAP.innerHtml).toBe("innerHTML");
    expect(SWAP.outerHtml).toBe("outerHTML");
    expect(SWAP.beforeEnd).toBe("beforeend");
    expect(SWAP.afterEnd).toBe("afterend");
    expect(SWAP.beforeBegin).toBe("beforebegin");
    expect(SWAP.delete).toBe("delete");
    expect(SWAP.none).toBe("none");
  });
});

describe("createLiveSearchAttrs", () => {
  it("defaults: swap=innerHTML, trigger includes 300ms delay", () => {
    const attrs = createLiveSearchAttrs({ get: "/search", target: "#results" });
    expect(attrs).toEqual({
      "hx-get": "/search",
      "hx-target": "#results",
      "hx-swap": "innerHTML",
      "hx-trigger": "input changed delay:300ms, search",
    });
  });

  it("overrides swap and trigger", () => {
    const attrs = createLiveSearchAttrs({ get: "/s", target: "#r", swap: "outerHTML", trigger: "keyup" });
    expect(attrs["hx-swap"]).toBe("outerHTML");
    expect(attrs["hx-trigger"]).toBe("keyup");
  });

  it("includes pushUrl when provided", () => {
    const attrs = createLiveSearchAttrs({ get: "/s", target: "#r", pushUrl: "/search" });
    expect(attrs["hx-push-url"]).toBe("/search");
  });

  it("omits pushUrl when absent", () => {
    const attrs = createLiveSearchAttrs({ get: "/s", target: "#r" });
    expect(attrs).not.toHaveProperty("hx-push-url");
  });
});

describe("createInlineValidationAttrs", () => {
  it("defaults: swap=outerHTML, trigger=change+blur, sync=this", () => {
    const attrs = createInlineValidationAttrs({ get: "/validate", target: "#field" });
    expect(attrs["hx-get"]).toBe("/validate");
    expect(attrs["hx-swap"]).toBe("outerHTML");
    expect(attrs["hx-trigger"]).toBe("change delay:200ms, blur");
    expect(attrs["hx-sync"]).toBe("this:abort");
  });

  it("keeps the default sync form-independent, so a field outside a form still resolves", () => {
    const attrs = createInlineValidationAttrs({ get: "/validate", target: "#field" });
    expect(attrs).toEqual({
      "hx-get": "/validate",
      "hx-target": "#field",
      "hx-swap": "outerHTML",
      "hx-trigger": "change delay:200ms, blur",
      "hx-sync": "this:abort",
    });
  });

  it("overrides all defaults", () => {
    const attrs = createInlineValidationAttrs({ get: "/v", target: "#t", swap: "innerHTML", trigger: "input", sync: "closest form:abort" });
    expect(attrs["hx-swap"]).toBe("innerHTML");
    expect(attrs["hx-trigger"]).toBe("input");
    expect(attrs["hx-sync"]).toBe("closest form:abort");
  });
});

describe("createPaginatedTableLinkAttrs", () => {
  it("builds correct URL with default pageParam", () => {
    const attrs = createPaginatedTableLinkAttrs({ get: "/items", target: "#table", page: 3 });
    expect(attrs["hx-get"]).toBe("/items?page=3");
    expect(attrs["hx-swap"]).toBe("outerHTML");
  });

  it("preserves existing query params on the path", () => {
    const attrs = createPaginatedTableLinkAttrs({ get: "/items?sort=asc", target: "#t", page: 2 });
    expect(attrs).toEqual({ "hx-get": "/items?sort=asc&page=2", "hx-target": "#t", "hx-swap": "outerHTML" });
  });

  it("merges extra query map and page param overrides last (appears once)", () => {
    const attrs = createPaginatedTableLinkAttrs({ get: "/items", target: "#t", page: 2, query: { filter: "active", page: "99" } });
    expect(attrs).toEqual({ "hx-get": "/items?filter=active&page=2", "hx-target": "#t", "hx-swap": "outerHTML" });
  });

  it("uses custom pageParam", () => {
    const attrs = createPaginatedTableLinkAttrs({ get: "/items", target: "#t", page: 5, pageParam: "p" });
    expect(attrs["hx-get"]).toBe("/items?p=5");
  });

  it("keeps the scheme and host of an absolute get URL", () => {
    const attrs = createPaginatedTableLinkAttrs({ get: "https://api.example.com/items", target: "#t", page: 2 });
    expect(attrs).toEqual({ "hx-get": "https://api.example.com/items?page=2", "hx-target": "#t", "hx-swap": "outerHTML" });
  });

  it("keeps an absolute URL's existing query and non-default port while appending the page param", () => {
    const attrs = createPaginatedTableLinkAttrs({
      get: "https://api.example.com:8443/items?sort=asc",
      target: "#t",
      page: 4,
      query: { filter: "active" },
    });
    expect(attrs).toEqual({
      "hx-get": "https://api.example.com:8443/items?sort=asc&filter=active&page=4",
      "hx-target": "#t",
      "hx-swap": "outerHTML",
    });
  });

  const paged = (get: string): string | undefined => createPaginatedTableLinkAttrs({ get, target: "#t", page: 2 })["hx-get"];

  it("keeps a query-only get relative to the current path rather than repointing it at the root", () => {
    expect(paged("?q=1")).toBe("?q=1&page=2");
  });

  it("keeps a dot-relative get as written, so it resolves against the page that carries the link", () => {
    expect(paged("../items")).toBe("../items?page=2");
    expect(paged("items?sort=asc")).toBe("items?sort=asc&page=2");
  });

  it("keeps the fragment of a relative and an absolute get, after the query it edits", () => {
    expect(paged("/items?sort=asc#results")).toBe("/items?sort=asc&page=2#results");
    expect(paged("https://api.example.com/items#results")).toBe("https://api.example.com/items?page=2#results");
  });

  it("keeps a scheme-relative get on its own host", () => {
    expect(paged("//api.example.com/items")).toBe("//api.example.com/items?page=2");
  });
});

describe("createAsyncDialogTriggerAttrs", () => {
  it("emits exactly the hx-* loader, the show-modal invoker and the ARIA wiring, with swap defaulting to innerHTML", () => {
    expect(createAsyncDialogTriggerAttrs({ get: "/modal", target: "#modal-host", dialogId: "my-dialog" })).toEqual({
      "hx-get": "/modal",
      "hx-target": "#modal-host",
      "hx-swap": "innerHTML",
      command: "show-modal",
      commandfor: "my-dialog",
      "aria-haspopup": "dialog",
      "aria-controls": "my-dialog",
    });
  });

  it("gives a plain button the same invoker command Dialog.Trigger opens its dialog with", async () => {
    const spread = await render(
      jsx("button", { type: "button", ...createAsyncDialogTriggerAttrs({ get: "/m", target: "#t", dialogId: "confirm" }), children: "Open" }),
    );
    const trigger = await render(Dialog.Trigger({ for: "confirm", children: "Open" }));
    const invoker = (attrs: Record<string, string>) => ({ command: attrs["command"], commandfor: attrs["commandfor"] });

    expect(invoker(readAttributes(spread))).toEqual(invoker(readAttributes(trigger)));
    expect(invoker(readAttributes(spread))).toEqual({ command: "show-modal", commandfor: "confirm" });
  });

  it("overrides swap", () => {
    const attrs = createAsyncDialogTriggerAttrs({ get: "/m", target: "#t", dialogId: "d", swap: "outerHTML" });
    expect(attrs["hx-swap"]).toBe("outerHTML");
  });
});

describe("createDependentSelectAttrs", () => {
  it("defaults: swap=outerHTML, trigger=change", () => {
    const attrs = createDependentSelectAttrs({ get: "/options", target: "#select" });
    expect(attrs["hx-swap"]).toBe("outerHTML");
    expect(attrs["hx-trigger"]).toBe("change");
  });
});

describe("createInfiniteScrollAttrs", () => {
  it("default swap is beforeend", () => {
    const attrs = createInfiniteScrollAttrs({ get: "/more", target: "#list" });
    expect(attrs["hx-swap"]).toBe("beforeend");
    expect(attrs["hx-trigger"]).toBe("revealed");
  });

  it("always uses hx-trigger=revealed even with custom swap", () => {
    const attrs = createInfiniteScrollAttrs({ get: "/more", target: "#list", swap: "outerHTML" });
    expect(attrs["hx-trigger"]).toBe("revealed");
    expect(attrs["hx-swap"]).toBe("outerHTML");
  });

  it("includes select when provided", () => {
    const attrs = createInfiniteScrollAttrs({ get: "/more", target: "#list", select: ".item" });
    expect(attrs["hx-select"]).toBe(".item");
  });
});

describe("createFormSubmitAttrs", () => {
  it("defaults: swap=outerHTML, disable=this", () => {
    const attrs = createFormSubmitAttrs({ post: "/submit", target: "#form" });
    expect(attrs["hx-post"]).toBe("/submit");
    expect(attrs["hx-swap"]).toBe("outerHTML");
    expect(attrs["hx-disable"]).toBe("this");
    expect(attrs).not.toHaveProperty("hx-disabled-elt");
  });

  it("drops a second submit while the first is inflight, since hx-disable on a <form> disables no control", () => {
    expect(createFormSubmitAttrs({ post: "/submit", target: "#form" })["hx-sync"]).toBe("this:drop");
  });

  it("overrides disable and includes encoding/pushUrl", () => {
    const attrs = createFormSubmitAttrs({ post: "/submit", target: "#form", disable: ".btn", encoding: "multipart/form-data", pushUrl: "/done" });
    expect(attrs["hx-disable"]).toBe(".btn");
    expect(attrs["hx-encoding"]).toBe("multipart/form-data");
    expect(attrs["hx-push-url"]).toBe("/done");
  });
});

describe("createOobSwapAttrs", () => {
  it("no props → hx-swap-oob=true", () => {
    expect(createOobSwapAttrs({})).toEqual({ "hx-swap-oob": "true" });
  });

  it("selector only → upgrades value to outerHTML and appends selector", () => {
    expect(createOobSwapAttrs({ selector: "#target" })).toEqual({ "hx-swap-oob": "outerHTML:#target" });
  });

  it("strategy + selector → strategy:selector", () => {
    expect(createOobSwapAttrs({ strategy: "beforeend", selector: "#list" })).toEqual({ "hx-swap-oob": "beforeend:#list" });
  });

  it("strategy alone (no selector) → strategy string", () => {
    expect(createOobSwapAttrs({ strategy: "outerHTML" })).toEqual({ "hx-swap-oob": "outerHTML" });
  });
});

describe("createOobAppendAttrs", () => {
  it("returns beforeend:<selector>", () => {
    expect(createOobAppendAttrs("#flash")).toEqual({ "hx-swap-oob": "beforeend:#flash" });
  });
});

describe("an out-of-band selector htmx would split at its own colon", () => {
  const oob = (selector: string, strategy = "beforeend") => createOobSwapAttrs({ strategy, selector })["hx-swap-oob"];

  it("is quoted as htmx's target config, in the quote the selector does not hold", () => {
    expect(createOobAppendAttrs("#rows>tr:last-child")).toEqual({ "hx-swap-oob": 'beforeend target:"#rows>tr:last-child"' });
    expect(oob("#user\\:42")).toBe('beforeend target:"#user\\:42"');
    expect(oob('[data-x="a:b"]')).toBe(`beforeend target:'[data-x="a:b"]'`);
    expect(oob(`[data-x="a:b"][data-y='c']`)).toBe(`beforeend target:<[data-x="a:b"][data-y='c']/>`);
    expect(createOobSwapAttrs({ selector: "#list:not(.x)" })).toEqual({ "hx-swap-oob": 'outerHTML target:"#list:not(.x)"' });
  });

  it("is quoted too when the strategy carries a modifier", () => {
    expect(oob("#rows", "beforeend settle:1s")).toBe('beforeend settle:1s target:"#rows"');
  });
});
