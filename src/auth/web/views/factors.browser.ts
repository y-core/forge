import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { Forge } from "../../../app/forge-app";
import { getAppContext } from "../../../context/types";
import { csrfMinterCtx } from "../../../form/csrf";
import { csrfFieldCtx } from "../../../form/csrf-context";
import { render } from "../../../testing/render";
import { mapHandler } from "../../../testing/route";
import { mount } from "../../../ui/client/browser.fixture";
import { Announcer } from "../../../ui/core/announcer";
import { createAdminUserActions } from "../actions";
import { requireFreshStepUp } from "../guards";
import { loadAdminUserEdit, loadAdminUserFactors } from "../loaders";
import type { AuthIdentity } from "../types";
import {
  admitAuthIdentity,
  createFakeAdminUserStore,
  createFakeAuthServicesResolver,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthWebOptions,
} from "../web.fixture";
import { AUTH_ADMIN_USER_EDIT_ID } from "./admin-user-edit";
import { AUTH_FACTORS_ID } from "./factors";

const ORIGIN = "http://forge.test";

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx" } };

const fixedAdmin = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });

const target = createFakeAuthUser({ id: "u2", email: "member@example.com" });

const GONE = "That account no longer exists, so nothing was changed.";

const freshlySteppedUp = requireFreshStepUp({ stepUpPath: "/auth/verify" });

function adminConsole(users: ReturnType<typeof createFakeAuthUser>[]): Forge {
  const resolveServices = createFakeAuthServicesResolver({ admin: createFakeAdminUserStore(users), users: createFakeAuthUserStore(users) });
  const options = createFakeAuthWebOptions({ resolveServices });
  const viewer: AuthIdentity = {
    userId: fixedAdmin.id,
    email: fixedAdmin.email,
    isAdmin: true,
    sessionId: "s9",
    stepUpAt: Date.now(),
    stepUpKind: "email-otp",
  };
  const app = new Forge();
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
    csrfFieldCtx.set(context, "_csrf");
    return admitAuthIdentity(context, viewer, async () => freshlySteppedUp(context, next));
  });
  mapHandler(app, "GET", "/admin/users/:id/edit", (context) => loadAdminUserEdit(getAppContext(context), options));
  mapHandler(app, "GET", "/admin/users/:id/factors", (context) => loadAdminUserFactors(getAppContext(context), options));
  mapHandler(app, "POST", "/admin/users/:id/factors/reset", createAdminUserActions(options).resetFactors);
  mapHandler(app, "POST", "/admin/users/:id/factors/unlock", createAdminUserActions(options).clearLocks);
  return app;
}

async function fragment(app: Forge, path: string): Promise<string> {
  return (await app.request(`${ORIGIN}${path}`, { headers: { "HX-Request": "true" } })).text();
}

async function serve(page: Page, app: Forge): Promise<void> {
  await page.route(`${ORIGIN}/admin/**`, async (route) => {
    const request = route.request();
    const body = request.postData();
    const res = await app.request(request.url(), { method: request.method(), headers: request.headers(), ...(body === null ? {} : { body }) });
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  });
}

async function settled(page: Page, act: () => Promise<void>): Promise<void> {
  await page.evaluate(() => {
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:finally:request", () => resolve(), { once: true }));
  });
  await act();
  await page.evaluate(() => window.htmxDone);
}

async function duplicateIds(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map((element) => element.id);
    return [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  });
}

async function pressResetOnceTheAccountIsGone(page: Page, users: ReturnType<typeof createFakeAuthUser>[]): Promise<void> {
  users.splice(users.indexOf(target), 1);
  await page.click("[data-ref='factors-reset-open']");
  await settled(page, () => page.click("[data-ref='factors-reset-submit']"));
}

test.describe("the admin factors panel — a reset after the account was deleted", () => {
  test("inside the edit card, re-renders the panel in place with the refusal, leaving one card and no duplicate id", async ({ page }) => {
    const users = [fixedAdmin, target];
    const app = adminConsole(users);
    await mount(page, `<main>${await fragment(app, "/admin/users/u2/edit")}${await render(Announcer({}))}</main>`, EXPOSE);
    await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
    await serve(page, app);
    await settled(page, () => page.click("[data-ref='factors-trigger']"));

    await pressResetOnceTheAccountIsGone(page, users);

    await expect(page.locator(`#${AUTH_ADMIN_USER_EDIT_ID}`)).toHaveCount(1);
    await expect(page.locator(`#${AUTH_ADMIN_USER_EDIT_ID} #${AUTH_FACTORS_ID}`)).toHaveCount(1);
    await expect(page.locator(`#${AUTH_FACTORS_ID} [data-ref='factors-refusal']`)).toContainText(GONE);
    expect(await duplicateIds(page)).toEqual([]);
  });

  test("on the standalone factors page, re-renders the panel in place with the refusal and no duplicate id", async ({ page }) => {
    const users = [fixedAdmin, target];
    const app = adminConsole(users);
    await mount(page, `<main>${await fragment(app, "/admin/users/u2/factors")}${await render(Announcer({}))}</main>`, EXPOSE);
    await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
    await serve(page, app);

    await pressResetOnceTheAccountIsGone(page, users);

    await expect(page.locator(`#${AUTH_FACTORS_ID}`)).toHaveCount(1);
    await expect(page.locator(`#${AUTH_FACTORS_ID} [data-ref='factors-refusal']`)).toContainText(GONE);
    expect(await duplicateIds(page)).toEqual([]);
  });
});

test.describe("the admin factors page served whole — an htmx form after the account was deleted", () => {
  for (const { form, open, press } of [
    { form: "Reset", open: "[data-ref='factors-reset-open']", press: "[data-ref='factors-reset-submit']" },
    { form: "Clear locks", open: null, press: "[data-ref='factors-clear-locks']" },
  ]) {
    test(`${form} keeps the page's <main> and puts the refusal in it`, async ({ page }) => {
      const users = [fixedAdmin, target];
      const app = adminConsole(users);
      await mount(page, await (await app.request(`${ORIGIN}/admin/users/u2/factors`)).text(), EXPOSE);
      await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
      await serve(page, app);
      users.splice(users.indexOf(target), 1);
      if (open !== null) await page.click(open);

      await settled(page, () => page.click(press));

      expect({
        root: await page.locator(`#${AUTH_FACTORS_ID}`).evaluateAll((roots) => roots.map((root) => root.tagName)),
        mains: await page.locator("main").count(),
        duplicates: await duplicateIds(page),
      }).toEqual({ root: ["MAIN"], mains: 1, duplicates: [] });
      await expect(page.locator(`main#${AUTH_FACTORS_ID} [data-ref='factors-refusal']`)).toContainText(GONE);
    });
  }
});
