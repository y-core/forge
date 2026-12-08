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
import { loadAdminUserEdit, loadAdminUserFactors } from "../loaders";
import type { AuthIdentity } from "../types";
import {
  admitAuthIdentity,
  fakeAdminUserStore,
  fakeAuthServicesResolver,
  fakeAuthUser,
  fakeAuthUserStore,
  fakeAuthWebOptions,
} from "../web.fixture";
import { AUTH_ADMIN_USER_EDIT_ID } from "./admin-user-edit";
import { AUTH_FACTORS_ID } from "./factors";

const ORIGIN = "http://forge.test";

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx" } };

const ADMIN = fakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });

const TARGET = fakeAuthUser({ id: "u2", email: "member@example.com" });

const GONE = "That account no longer exists, so nothing was changed.";

// The real loaders and the real reset action over stores that read `users` live, so deleting from it is the account going.
function adminConsole(users: ReturnType<typeof fakeAuthUser>[]): Forge {
  const resolveServices = fakeAuthServicesResolver({ admin: fakeAdminUserStore(users), users: fakeAuthUserStore(users) });
  const options = fakeAuthWebOptions({ resolveServices });
  const viewer: AuthIdentity = {
    userId: ADMIN.id,
    email: ADMIN.email,
    isAdmin: true,
    sessionId: "s9",
    stepUpAt: Date.now(),
    stepUpKind: "email-otp",
  };
  const app = new Forge();
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
    csrfFieldCtx.set(context, "_csrf");
    return admitAuthIdentity(context, viewer, next);
  });
  mapHandler(app, "GET", "/admin/users/:id/edit", (context) => loadAdminUserEdit(getAppContext(context), options));
  mapHandler(app, "GET", "/admin/users/:id/factors", (context) => loadAdminUserFactors(getAppContext(context), options));
  mapHandler(app, "POST", "/admin/users/:id/factors/reset", createAdminUserActions(options).resetFactors);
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

async function pressResetOnceTheAccountIsGone(page: Page, users: ReturnType<typeof fakeAuthUser>[]): Promise<void> {
  users.splice(users.indexOf(TARGET), 1);
  page.once("dialog", (dialog) => void dialog.accept());
  await settled(page, () => page.click("[data-ref='factors-reset']"));
}

test.describe("the admin factors panel — a reset after the account was deleted", () => {
  test("inside the edit card, re-renders the panel in place with the refusal, leaving one card and no duplicate id", async ({ page }) => {
    const users = [ADMIN, TARGET];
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
    const users = [ADMIN, TARGET];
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
