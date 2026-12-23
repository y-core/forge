import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";
import { post } from "@remix-run/fetch-router/routes";

import { Forge } from "../../app/forge-app";
import { createHandlerFactory } from "../../app/handler-factory";
import { refuseAsFragment } from "../../app/refusal";
import type { Refusal } from "../../context/types";
import { CSRF_FIELD_DEFAULT, CSRF_HEADER_DEFAULT } from "../../form/constants";
import { jsx } from "../../render/jsx/jsx-runtime";
import type { JSXNode } from "../../render/jsx/types";
import { createTestContext } from "../../testing/context";
import { render } from "../../testing/render";
import { mapHandler } from "../../testing/route";
import { v } from "../../validation/validation";
import { ANNOUNCE_FAILURE_ATTR, ANNOUNCER_REGION_SLOTS } from "../contracts/announcer-contract";
import { Alert } from "../core/alert";
import { Announcer } from "../core/announcer";
import { Button } from "../core/button";
import { FieldError } from "../core/field";
import { Form } from "../core/form";
import { createIcon } from "../core/icon";
import { Spinner } from "../core/spinner";
import { Tabs } from "../core/tabs";
import { Tooltip } from "../core/tooltip";
import { mount } from "./browser.fixture";

declare global {
  interface Window {
    forgeHtmx: typeof import("./htmx");
    forgeAnnounce: typeof import("./announce");
    forgeResume: typeof import("./resume");
    setUps: string[];
    politeWrites: string[];
    assertiveWrites: string[];
    htmxDone: Promise<void>;
    htmxAnswered: Promise<void>;
  }
}

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx", forgeAnnounce: "./ui/client/announce" } };

const POLITE = `[data-slot='${ANNOUNCER_REGION_SLOTS.polite}']`;
const ASSERTIVE = `[data-slot='${ANNOUNCER_REGION_SLOTS.assertive}']`;
const PAUSE_HORIZON_MS = 86_400_000;

const icon = createIcon("/sprite.svg", { "icon-spinner": "0 0 24 24" });

function markup(): Promise<string> {
  return render(
    jsx("div", {
      children: [
        jsx("button", { id: "load", "hx-get": "/results", "hx-target": "#out", "hx-indicator": "#busy", children: "Load" }),
        jsx("span", { id: "busy", class: "htmx-indicator", children: Spinner({ icon, label: "Loading results" }) }),
        jsx("div", { id: "out" }),
        Announcer({}),
      ],
    }),
  );
}

async function mountPage(page: Page, html: string, options: { expose: Record<string, string> } = EXPOSE): Promise<void> {
  await mount(page, html, options);
  await page.evaluate(
    ({ polite, assertive }) => {
      window.forgeHtmx.htmx.process(document.body);
      window.politeWrites = [];
      window.assertiveWrites = [];
      for (const [selector, writes] of [
        [polite, window.politeWrites],
        [assertive, window.assertiveWrites],
      ] as const) {
        const region = document.querySelector(selector);
        if (!region) throw new Error(`no region at ${selector}`);
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) writes.push(node.textContent ?? "");
        }).observe(region, { childList: true });
      }
    },
    { polite: POLITE, assertive: ASSERTIVE },
  );
}

async function answer(page: Page, respond: (route: Route) => Promise<void>): Promise<void> {
  await page.route("http://forge.test/results", respond);
}

async function clickWithinSettle(page: Page, answered: string): Promise<void> {
  await page.clock.install();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + PAUSE_HORIZON_MS);
  await page.evaluate((event) => {
    window.htmxAnswered = new Promise((resolve) => document.addEventListener(event, () => resolve(), { once: true }));
    document.querySelector<HTMLElement>("#load")?.click();
  }, answered);
  await page.evaluate(() => window.htmxAnswered);
  await page.clock.resume();
}

async function interruptWithinSettle(page: Page, interrupt: () => unknown): Promise<void> {
  await page.evaluate(() => {
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:finally:request", () => resolve(), { once: true }));
  });
  await page.clock.install();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + PAUSE_HORIZON_MS);
  await page.evaluate(() => {
    window.htmxAnswered = new Promise((resolve) => document.addEventListener("htmx:before:request", () => resolve(), { once: true }));
    document.querySelector<HTMLElement>("#load")?.click();
  });
  await page.evaluate(() => window.htmxAnswered);
  await page.evaluate(interrupt);
  await page.evaluate(() => window.htmxDone);
  await page.clock.resume();
}

async function loadAndSettle(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:after:swap", () => resolve(), { once: true }));
  });
  await clickWithinSettle(page, "htmx:after:request");
  await page.evaluate(() => window.htmxDone);
}

async function requestAndFinish(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:finally:request", () => resolve(), { once: true }));
  });
  await page.click("#load");
  await page.evaluate(() => window.htmxDone);
}

async function politeWritesSettled(page: Page): Promise<string[]> {
  await page.evaluate(() => window.forgeAnnounce.announce("probe", { channel: "probe" }));
  await expect(page.locator(POLITE)).toContainText("probe");
  return page.evaluate(() => window.politeWrites);
}

async function assertiveWritesSettled(page: Page): Promise<string[]> {
  await page.evaluate(() => window.forgeAnnounce.announce("probe", { channel: "probe", politeness: "assertive" }));
  await expect(page.locator(ASSERTIVE)).toContainText("probe");
  return page.evaluate(() => window.assertiveWrites);
}

async function fulfillWith(route: Route, response: Response): Promise<void> {
  await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
}

test.describe("htmx — a request's busy indicator", () => {
  test("never speaks the spinner when the response arrives before the settle", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, (route) => route.fulfill({ contentType: "text/html", body: "<p>Done</p>" }));

    await loadAndSettle(page);

    expect(await politeWritesSettled(page)).toEqual(["probe"]);
    await expect(page.locator("#out")).toHaveText("Done");
  });

  test("never speaks the spinner when the request fails on the network before the settle", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, (route) => route.abort());

    await clickWithinSettle(page, "htmx:error");

    expect(await politeWritesSettled(page)).toEqual(["probe"]);
  });

  test("never speaks the spinner when the request is aborted before the settle", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, () => new Promise(() => {}));

    await interruptWithinSettle(page, () => document.querySelector("#load")?.dispatchEvent(new CustomEvent("htmx:abort")));

    expect(await politeWritesSettled(page)).toEqual(["probe"]);
  });

  for (const { name, spinner, spoken } of [
    { name: "speaks only the replacing request's spinner", spinner: Spinner({ icon, label: "Loading more" }), spoken: ["Loading more", "probe"] },
    { name: "speaks nothing where the replacing request shows no spinner", spinner: "", spoken: ["probe"] },
  ]) {
    test(`${name} when hx-sync replaces a request before the settle`, async ({ page }) => {
      const button = (id: string, indicator: string) =>
        jsx("button", {
          id,
          "hx-get": "/results",
          "hx-target": "#out",
          "hx-sync": "closest section:replace",
          "hx-indicator": indicator,
          children: id,
        });
      const html = await render(
        jsx("section", {
          children: [
            button("load", "#busy"),
            button("more", "#more-busy"),
            jsx("span", { id: "busy", class: "htmx-indicator", children: Spinner({ icon, label: "Loading results" }) }),
            jsx("span", { id: "more-busy", class: "htmx-indicator", children: spinner }),
            jsx("div", { id: "out" }),
            Announcer({}),
          ],
        }),
      );
      await mountPage(page, html);
      await answer(page, () => new Promise(() => {}));

      await interruptWithinSettle(page, () => document.querySelector<HTMLElement>("#more")?.click());

      expect(await politeWritesSettled(page)).toEqual(spoken);
    });
  }

  test("speaks the indicator's spinner label while a slow request is still waiting", async ({ page }) => {
    await mountPage(page, await markup());
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await answer(page, async (route) => {
      await released;
      await route.fulfill({ contentType: "text/html", body: "<p>Done</p>" });
    });

    await page.click("#load");

    await expect(page.locator(POLITE)).toHaveText("Loading results");
    release();
    await expect(page.locator("#out")).toHaveText("Done");
  });
});

test.describe("htmx — content a swap introduces", () => {
  async function swapIn(page: Page, body: JSXNode): Promise<void> {
    await mountPage(page, await markup());
    const html = await render(body);
    await answer(page, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await loadAndSettle(page);
  }

  test("interrupts with the first field error the response holds", async ({ page }) => {
    await swapIn(
      page,
      jsx("form", {
        children: [
          FieldError({ name: "email", children: "Enter an email address" }),
          FieldError({ name: "password", children: "Choose a password" }),
        ],
      }),
    );

    await expect(page.locator(ASSERTIVE)).toHaveText("Enter an email address");
  });

  test("interrupts with a failure panel's message, as a failed request's swapped-in panel is", async ({ page }) => {
    const message = "Could not read the log stream. The channel did not answer.";
    await swapIn(
      page,
      Alert({
        tone: "destructive",
        [ANNOUNCE_FAILURE_ATTR]: message,
        children: [Alert.Title({ children: "Could not read the log stream" }), jsx("button", { children: "Retry" })],
      }),
    );

    await expect(page.locator(ASSERTIVE)).toHaveText(message);
  });

  test("speaks a spinner the response shows, as a swapped-in pending state is", async ({ page }) => {
    await swapIn(page, jsx("div", { children: Spinner({ icon, label: "Preparing export" }) }));

    await expect(page.locator(POLITE)).toHaveText("Preparing export");
  });

  test("sets up its eager scopes past one whose setup throws, leaves a lazy scope for its first interaction, and still announces", async ({
    page,
  }) => {
    await mountPage(page, await markup(), { expose: { ...EXPOSE.expose, forgeResume: "./ui/client/resume" } });
    await page.evaluate(() => {
      window.setUps = [];
      window.forgeResume.registerScope("swap-lazy", { setup: () => void window.setUps.push("lazy") });
      window.forgeResume.registerScope("swap-throws", {
        eager: true,
        setup: () => {
          throw new Error("swap-throws");
        },
      });
      window.forgeResume.registerScope("swap-after", { eager: true, setup: () => void window.setUps.push("after") });
    });
    const html = await render(
      jsx("form", {
        children: [
          jsx("div", { "data-scope": "swap-lazy" }),
          jsx("div", { "data-scope": "swap-throws" }),
          jsx("div", { "data-scope": "swap-after" }),
          FieldError({ name: "email", children: "Enter an email address" }),
        ],
      }),
    );
    await answer(page, (route) => route.fulfill({ contentType: "text/html", body: html }));

    await loadAndSettle(page);

    await expect(page.locator(ASSERTIVE)).toHaveText("Enter an email address");
    expect(await page.evaluate(() => window.setUps)).toEqual(["after"]);
  });

  for (const [what, wrapper] of [
    ["inside an htmx indicator", { class: "htmx-indicator" }],
    ["inside a hidden element", { hidden: true }],
  ] as const) {
    test(`says nothing for a swapped-in spinner ${what}, which no one can see`, async ({ page }) => {
      await swapIn(page, jsx("div", { ...wrapper, children: Spinner({ icon, label: "Preparing export" }) }));

      expect(await politeWritesSettled(page)).toEqual(["probe"]);
    });
  }
});

test.describe("htmx — the configured module", () => {
  test("drops htmx's own unlayered indicator sheet, so forge-ui's layered rules govern", async ({ page }) => {
    await mount(page, "<div></div>", EXPOSE);

    const adopted = await page.evaluate(() =>
      document.adoptedStyleSheets.some((sheet) => {
        const first = sheet.cssRules[0];
        return first instanceof CSSStyleRule && first.selectorText === ".htmx-indicator";
      }),
    );

    expect(adopted).toBe(false);
  });

  test("swaps a 422 fragment into the target and interrupts with its field error", async ({ page }) => {
    await mountPage(page, await markup());
    const html = await render(jsx("form", { children: FieldError({ name: "email", children: "Enter an email address" }) }));
    await answer(page, (route) => route.fulfill({ status: 422, contentType: "text/html", body: html }));

    await loadAndSettle(page);

    await expect(page.locator("#out")).toContainText("Enter an email address");
    await expect(page.locator(ASSERTIVE)).toHaveText("Enter an email address");
  });

  test("leaves the target unchanged on an unmarked 500", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, (route) => route.fulfill({ status: 500, contentType: "text/html", body: "<p>Server error</p>" }));

    await requestAndFinish(page);

    await expect(page.locator("#out")).toBeEmpty();
  });

  test("leaves the target unchanged on an unmarked 503 whose server asks for a swap with HX-Reswap", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, (route) =>
      route.fulfill({ status: 503, contentType: "text/html", headers: { "HX-Reswap": "innerHTML" }, body: "<p>Unavailable</p>" }),
    );

    await requestAndFinish(page);

    await expect(page.locator("#out")).toBeEmpty();
  });

  test("leaves the target untouched on a text/plain 403 and interrupts with its text exactly once", async ({ page }) => {
    await mountPage(page, await markup());
    await page.evaluate(() => {
      const out = document.querySelector("#out");
      if (out) out.textContent = "Kept";
    });
    await answer(page, (route) => route.fulfill({ status: 403, contentType: "text/plain", body: "Forbidden" }));

    await requestAndFinish(page);

    await expect(page.locator("#out")).toHaveText("Kept");
    expect(await assertiveWritesSettled(page)).toEqual(["Forbidden", "probe"]);
  });

  test("leaves the target untouched on a text/plain 403 whose server asks for a swap with HX-Reswap", async ({ page }) => {
    await mountPage(page, await markup());
    await answer(page, (route) =>
      route.fulfill({ status: 403, contentType: "text/plain", headers: { "HX-Reswap": "innerHTML" }, body: "Forbidden" }),
    );

    await requestAndFinish(page);

    await expect(page.locator("#out")).toBeEmpty();
  });

  test("interrupts with a problem+json 403's title rather than its JSON", async ({ page }) => {
    await mountPage(page, await markup());
    const problem = JSON.stringify({ type: "about:blank", title: "Forbidden", status: 403 });
    await answer(page, (route) => route.fulfill({ status: 403, contentType: "application/problem+json", body: problem }));

    await requestAndFinish(page);

    await expect(page.locator("#out")).toBeEmpty();
    expect(await assertiveWritesSettled(page)).toEqual(["Forbidden", "probe"]);
  });

  test("still swaps a text/plain 403 where the element asks for it with hx-status", async ({ page }) => {
    const html = await render(
      jsx("div", {
        children: [
          jsx("button", { id: "load", "hx-get": "/results", "hx-target": "#out", "hx-status:403": "swap:innerHTML", children: "Load" }),
          jsx("div", { id: "out" }),
          Announcer({}),
        ],
      }),
    );
    await mountPage(page, html);
    await answer(page, (route) => route.fulfill({ status: 403, contentType: "text/plain", body: "Forbidden" }));

    await requestAndFinish(page);

    await expect(page.locator("#out")).toHaveText("Forbidden");
  });

  test("swaps an unmarked 500 where the element asks for it with hx-status:5xx", async ({ page }) => {
    const html = await render(
      jsx("div", {
        children: [
          jsx("button", { id: "load", "hx-get": "/results", "hx-target": "#out", "hx-status:5xx": "swap:innerHTML", children: "Load" }),
          jsx("div", { id: "out" }),
          Announcer({}),
        ],
      }),
    );
    await mountPage(page, html);
    await answer(page, (route) => route.fulfill({ status: 500, contentType: "text/html", body: "<p>Server error</p>" }));

    await requestAndFinish(page);

    await expect(page.locator("#out")).toHaveText("Server error");
  });

  test("never speaks the spinner for a fast request whose button swaps itself away", async ({ page }) => {
    const html = await render(
      jsx("div", {
        children: [
          jsx("button", {
            id: "load",
            "hx-get": "/results",
            "hx-target": "this",
            "hx-swap": "outerHTML",
            "hx-indicator": "#busy",
            children: "Load",
          }),
          jsx("span", { id: "busy", class: "htmx-indicator", children: Spinner({ icon, label: "Loading results" }) }),
          Announcer({}),
        ],
      }),
    );
    await mountPage(page, html);
    await answer(page, (route) => route.fulfill({ contentType: "text/html", body: '<p id="done">Done</p>' }));

    await loadAndSettle(page);

    await expect(page.locator("#done")).toHaveText("Done");
    expect(await politeWritesSettled(page)).toEqual(["probe"]);
  });
});

test.describe("htmx — a failure fragment forge answers", () => {
  function failureMarkup(): Promise<string> {
    return render(
      jsx("div", {
        children: [
          jsx("button", { id: "load", "hx-get": "/results", "hx-target": "#out", children: "Send" }),
          jsx("div", { id: "out" }),
          jsx("div", { id: "notice" }),
          Announcer({}),
        ],
      }),
    );
  }

  const refusals: Refusal[] = [
    { guard: "csrf", status: 400, reason: "unreadable-body" },
    { guard: "origin", status: 403, reason: "cross-site" },
    { guard: "csrf", status: 413, reason: "too-large" },
    { guard: "rate-limit", status: 429 },
    { guard: "rate-limit", status: 503, reason: "binding-absent" },
    { guard: "auth", status: 503, reason: "unavailable" },
  ];

  for (const refusal of refusals) {
    test(`swaps refuseAsFragment's ${refusal.guard} ${refusal.status} panel into its HX-Retarget and announces it once on failure`, async ({
      page,
    }) => {
      const message = `Refused with ${refusal.status}.`;
      const hook = refuseAsFragment({ target: "#notice", render: () => ({ message, panel: jsx("p", { children: "Try again later." }) }) });
      const response = await hook(createTestContext(new Request("http://forge.test/results", { headers: { "HX-Request": "true" } })), refusal);
      if (!response) throw new Error("refuseAsFragment declined a refusal");
      await mountPage(page, await failureMarkup());
      await answer(page, (route) => fulfillWith(route, response));

      await loadAndSettle(page);

      await expect(page.locator("#notice")).toHaveText("Try again later.");
      await expect(page.locator("#out")).toBeEmpty();
      expect(await assertiveWritesSettled(page)).toEqual([message, "probe"]);
    });
  }

  test("swaps a 503 an app marks itself into the request's own target and announces it once on failure", async ({ page }) => {
    const message = "Search is down for maintenance.";
    const panel = await render(jsx("div", { [ANNOUNCE_FAILURE_ATTR]: message, children: jsx("p", { children: "Try again in an hour." }) }));
    await mountPage(page, await failureMarkup());
    await answer(page, (route) =>
      route.fulfill({ status: 503, contentType: "text/html", headers: { "forge-failure-fragment": "1" }, body: panel }),
    );

    await loadAndSettle(page);

    await expect(page.locator("#out")).toHaveText("Try again in an hour.");
    await expect(page.locator("#notice")).toBeEmpty();
    expect(await assertiveWritesSettled(page)).toEqual([message, "probe"]);
  });

  const { defineAction } = createHandlerFactory();
  const NameSchema = v.strictObject({ name: v.pipe(v.string(), v.minLength(1, "Name required.")) });

  function submitAction(handle: () => Response, body: string): Promise<Response> {
    const app = new Forge();
    mapHandler(app, "POST", "/test", defineAction(post("/test"), { schema: NameSchema, handle }));
    return app.request("/test", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" }, body });
  }

  const actions: Array<{ status: number; handle: () => Response; body: string; spoken: string }> = [
    { status: 422, handle: () => new Response("ok"), body: "name=", spoken: "Please correct the following fields." },
    {
      status: 500,
      handle: () => {
        throw new Error("downstream failure");
      },
      body: "name=Jane",
      spoken: "Something went wrong. Please try again.",
    },
  ];

  for (const action of actions) {
    test(`swaps defineAction's ${action.status} fragment into the request's own target and announces it once on failure`, async ({ page }) => {
      const response = await submitAction(action.handle, action.body);
      expect(response.status).toBe(action.status);
      await mountPage(page, await failureMarkup());
      await answer(page, (route) => fulfillWith(route, response));

      await loadAndSettle(page);

      await expect(page.locator("#out")).toContainText(action.spoken);
      expect(await assertiveWritesSettled(page)).toEqual([action.spoken, "probe"]);
    });
  }
});

test.describe("htmx — a no-JS DELETE form whose button carries the verb", () => {
  const token = "csrf-token-7f3a";

  type SentDelete = { method: string; url: string; csrfHeader: string | null };

  async function submitDelete(page: Page, button: Record<string, unknown>): Promise<SentDelete> {
    const html = await render(
      Form({
        csrfToken: token,
        action: "/items/1",
        children: Button({ id: "load", type: "submit", "hx-delete": "/items/1", ...button, children: "Remove" }),
      }),
    );
    await mount(page, html, EXPOSE);
    await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
    let sent: SentDelete | undefined;
    await page.route("http://forge.test/items/1**", async (route) => {
      const request = route.request();
      sent = { method: request.method(), url: request.url(), csrfHeader: await request.headerValue(CSRF_HEADER_DEFAULT) };
      await route.fulfill({ contentType: "text/html", body: "" });
    });

    await requestAndFinish(page);

    if (!sent) throw new Error("no request reached /items/1");
    return sent;
  }

  test("sends the CSRF header from the button's own hx-headers, and no field in the URL", async ({ page }) => {
    const sent = await submitDelete(page, { "hx-headers": JSON.stringify({ [CSRF_HEADER_DEFAULT]: token }) });

    expect(sent).toEqual({ method: "DELETE", url: "http://forge.test/items/1", csrfHeader: token });
    await expect(page.locator(`form input[type='hidden'][name='${CSRF_FIELD_DEFAULT}']`)).toHaveValue(token);
  });

  test("sends no CSRF header when only the form carries hx-headers, since the button inherits none", async ({ page }) => {
    const sent = await submitDelete(page, {});

    expect(sent).toEqual({ method: "DELETE", url: "http://forge.test/items/1", csrfHeader: null });
    expect(JSON.parse((await page.locator("form").getAttribute("hx-headers")) ?? "{}")).toEqual({ [CSRF_HEADER_DEFAULT]: token });
  });
});

test.describe("htmx — a <Form> htmx submits by hx-method", () => {
  const token = "csrf-token-9c1e";

  test("sends a DELETE whose URL carries the form's fields but no CSRF field, with the token as a header", async ({ page }) => {
    const html = await render(
      Form({
        csrfToken: token,
        ...{ "hx-action": "/items/1", "hx-method": "delete" },
        children: [jsx("input", { name: "title", value: "Old" }), Button({ id: "load", type: "submit", children: "Remove" })],
      }),
    );
    await mount(page, html, EXPOSE);
    await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
    let sent: { method: string; url: string; csrfHeader: string | null } | undefined;
    await page.route("http://forge.test/items/1**", async (route) => {
      const request = route.request();
      sent = { method: request.method(), url: request.url(), csrfHeader: await request.headerValue(CSRF_HEADER_DEFAULT) };
      await route.fulfill({ contentType: "text/html", body: "" });
    });

    await requestAndFinish(page);

    expect(sent).toEqual({ method: "DELETE", url: "http://forge.test/items/1?title=Old", csrfHeader: token });
  });
});

test.describe("htmx — a morph over mounted Tabs and Tooltip", () => {
  test("keeps both mounted markers and the tab list's single tab stop on the same nodes", async ({ page }) => {
    const parts = await render(
      jsx("div", {
        children: [
          Tabs({
            id: "tabs",
            children: [
              Tabs.List({
                label: "Views",
                children: [Tabs.Tab({ for: "p-a", selected: true, children: "A" }), Tabs.Tab({ for: "p-b", children: "B" })],
              }),
              Tabs.Content({ id: "p-a", selected: true, children: "A" }),
              Tabs.Content({ id: "p-b", children: "B" }),
            ],
          }),
          Tooltip({
            id: "tip-root",
            children: [Tooltip.Trigger({ for: "tip", children: "Save" }), Tooltip.Content({ id: "tip", children: "Save the draft" })],
          }),
        ],
      }),
    );
    const load = await render(jsx("button", { id: "load", "hx-get": "/results", "hx-target": "#out", "hx-swap": "innerMorph", children: "Load" }));
    await mount(page, `${load}<div id="out">${parts}</div>`, {
      expose: { ...EXPOSE.expose, forgeResume: "./ui/client/resume", forgeCoreClient: "./ui/core/client" },
    });
    await page.evaluate(() => {
      window.forgeHtmx.htmx.process(document.body);
      window.forgeResume.resume();
      Object.assign(window, { before: document.querySelector("#tabs") });
    });
    const state = () =>
      page.evaluate(() => ({
        same: document.querySelector("#tabs") === (window as unknown as { before: Element }).before,
        tabs: document.querySelector("#tabs")?.hasAttribute("data-tabs-mounted"),
        tooltip: document.querySelector("#tip-root")?.hasAttribute("data-tooltip-mounted"),
        stops: [...document.querySelectorAll("[role='tab']")].map((tab) => tab.getAttribute("tabindex")),
      }));
    const mounted = { same: true, tabs: true, tooltip: true, stops: ["0", "-1"] };
    expect(await state()).toEqual(mounted);
    await answer(page, (route) => route.fulfill({ contentType: "text/html", body: parts }));

    await requestAndFinish(page);

    await expect.poll(state).toEqual(mounted);
  });
});
