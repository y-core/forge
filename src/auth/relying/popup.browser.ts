import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { authCentralTest, signedInAtIssuer } from "../../../tests/workerd/auth-central-browser.fixture";
import type { AuthCentralFleet } from "../../../tests/workerd/auth-central-browser.fixture";
import { bundleModules } from "../../ui/client/browser.fixture";
import { SIGNIN_POPUP, SIGNIN_POPUP_OUTCOME_EVENT } from "../signin-popup-contract";

const TRIGGER = `[data-ref="${SIGNIN_POPUP.trigger}"]`;
const DIALOG = `[data-ref="${SIGNIN_POPUP.dialog}"]`;

const test = authCentralTest.extend({
  context: async ({ context, fleet }, use) => {
    const bundle = await bundleModules({ forgeAuthClient: "./auth/client/mod.ts", forgeResume: "./ui/client/resume.ts" });
    await context.route(`${fleet.notes}/popup-client.js`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: `${bundle}\nwindow.forgeResume.resume();` }),
    );
    await use(context);
  },
});

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ mode: "serial", timeout: 120_000 });

function notesFromOpener(page: Page): Promise<{ status: number; type: string; body: unknown }> {
  return page.evaluate(async () => {
    const res = await fetch("/notes", { redirect: "manual" });
    return { status: res.status, type: res.type, body: res.status === 200 ? await res.json() : null };
  });
}

async function openPopupPage(page: Page, fleet: AuthCentralFleet, prevent: boolean): Promise<void> {
  await page.goto(`${fleet.notes}/popup`);
  await page.evaluate(
    ({ event, preventing }) => {
      const record = window as unknown as { outcomes: string[]; marker: string };
      record.outcomes = [];
      record.marker = "kept";
      document.addEventListener(event, (e) => {
        record.outcomes.push((e as CustomEvent<{ outcome: string }>).detail.outcome);
        if (preventing) e.preventDefault();
      });
    },
    { event: SIGNIN_POPUP_OUTCOME_EVENT, preventing: prevent },
  );
}

const outcomesOf = (page: Page) => page.evaluate(() => (window as unknown as { outcomes: string[] }).outcomes);

test("signs in through the popup while the opener stays on its page, and the auth host keeps its framing headers", async ({
  page,
  context,
  fleet,
}) => {
  const userId = await signedInAtIssuer(context, fleet);
  const csp: string[] = [];
  context.on("console", (message) => {
    if (/content security policy/i.test(message.text())) csp.push(message.text());
  });
  // The popup closes itself once signed in, taking its responses with it, so the headers are read as they arrive.
  const authorized = context
    .waitForEvent("response", (answer) => answer.url().startsWith(`${fleet.issuer}/authorize?`))
    .then((answer) => answer.allHeaders());
  await openPopupPage(page, fleet, true);
  const before = page.url();

  const opened = context.waitForEvent("page");
  await page.click(TRIGGER);
  const popup = await opened;
  await expect.poll(() => outcomesOf(page), { timeout: 15_000 }).toEqual(["signed-in"]);
  await expect.poll(() => popup.isClosed()).toBe(true);

  expect([page.url(), await page.evaluate(() => (window as unknown as { marker: string }).marker)]).toEqual([before, "kept"]);
  expect(await notesFromOpener(page)).toEqual({ status: 200, type: "basic", body: { userId, role: "member" } });
  expect(await page.evaluate((selector) => document.querySelector<HTMLDialogElement>(selector)?.open, DIALOG)).toBe(false);
  expect(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), TRIGGER)).toBe(true);
  expect(csp).toEqual([]);

  const headers = await authorized;
  expect([
    headers["x-frame-options"],
    headers["content-security-policy"]?.includes("frame-ancestors 'none'"),
    headers["cross-origin-opener-policy"],
  ]).toEqual(["DENY", true, "same-origin"]);
});

test("reloads the opener once signed in, when the app leaves the outcome's default alone", async ({ page, context, fleet }) => {
  const userId = await signedInAtIssuer(context, fleet);
  await openPopupPage(page, fleet, false);

  const reloaded = page.waitForEvent("load", { timeout: 15_000 });
  await page.click(TRIGGER);
  await reloaded;

  expect([page.url(), await page.evaluate(() => (window as unknown as { marker?: string }).marker)]).toEqual([`${fleet.notes}/popup`, undefined]);
  expect(await notesFromOpener(page)).toEqual({ status: 200, type: "basic", body: { userId, role: "member" } });
});

test(
  "holds the page inert under the dialog until the visitor cancels, then returns focus to the trigger signed out",
  { tag: "@cross-engine" },
  async ({ page, context, fleet }) => {
    await openPopupPage(page, fleet, true);

    const opened = context.waitForEvent("page");
    await page.click(TRIGGER);
    await opened;
    await expect(page.locator(DIALOG)).toBeVisible();
    const modal = await page.evaluate((selector) => document.querySelector(selector)?.matches(":modal"), DIALOG);
    await page.keyboard.press("Tab");
    const trapped = await page.evaluate((selector) => document.querySelector(selector)?.contains(document.activeElement), DIALOG);
    await page.keyboard.press("Escape");
    await expect.poll(() => outcomesOf(page)).toEqual(["canceled"]);

    expect([modal, trapped]).toEqual([true, true]);
    expect(await page.evaluate((selector) => document.activeElement === document.querySelector(selector), TRIGGER)).toBe(true);
    expect(await notesFromOpener(page)).toEqual({ status: 0, type: "opaqueredirect", body: null });
  },
);

test("falls back to the full-page sign-in when the browser blocks the popup", async ({ page, context, fleet }) => {
  const userId = await signedInAtIssuer(context, fleet);
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await openPopupPage(page, fleet, true);
  const navigated: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigated.push(request.url());
  });

  await Promise.all([
    page.waitForRequest((request) => request.url().startsWith(`${fleet.issuer}/authorize?`), { timeout: 15_000 }),
    page.click(TRIGGER),
  ]);
  await page.waitForURL(`${fleet.notes}/popup`, { waitUntil: "load", timeout: 15_000 });

  expect(context.pages()).toEqual([page]);
  expect(navigated.map((url) => url.split("?")[0])).toEqual([
    `${fleet.notes}/auth/signin`,
    `${fleet.issuer}/authorize`,
    `${fleet.notes}/auth/callback`,
    `${fleet.notes}/popup`,
  ]);
  expect(await notesFromOpener(page)).toEqual({ status: 200, type: "basic", body: { userId, role: "member" } });
});
