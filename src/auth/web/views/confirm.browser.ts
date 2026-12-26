import { expect, test } from "@playwright/test";

import { Forge } from "../../../app/forge-app";
import { getAppContext } from "../../../context/types";
import { csrfMinterCtx } from "../../../form/csrf";
import { csrfFieldCtx } from "../../../form/csrf-context";
import { ok } from "../../../result/result";
import { mapHandler } from "../../../testing/route";
import { requireFreshStepUp } from "../guards";
import { loadAdminUserEdit, loadAdminUserFactors } from "../loaders";
import {
  admitAuthIdentity,
  createFakeAdminUserStore,
  createFakeAuthConsole,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthWebOptions,
} from "../web.fixture";

const ORIGIN = "http://forge.test";

const fixedAdmin = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });

const target = createFakeAuthUser({ id: "u2", email: "member@example.com" });

const session = { id: "s2", signedInAt: 1, expiresAt: 9_999, lastSeenAt: 1, stepUpAt: null, stepUpKind: null, device: "Firefox on Linux" };

const freshlySteppedUp = requireFreshStepUp({ stepUpPath: "/auth/verify" });

function adminConsole(): Forge {
  const users = [fixedAdmin, target];
  const sessions = { ...createFakeAuthSessionStore(users), listByUser: async () => ok([session]) };
  const resolveServices = createFakeAuthServicesResolver({
    admin: createFakeAdminUserStore(users),
    users: createFakeAuthUserStore(users),
    sessions,
  });
  const options = createFakeAuthWebOptions({ resolveServices, console: createFakeAuthConsole() });
  const app = new Forge();
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
    csrfFieldCtx.set(context, "_csrf");
    const viewer = {
      userId: "u9",
      email: fixedAdmin.email,
      isAdmin: true,
      sessionId: "s9",
      stepUpAt: Date.now(),
      stepUpKind: "email-otp" as const,
    };
    return admitAuthIdentity(context, viewer, async () => freshlySteppedUp(context, next));
  });
  mapHandler(app, "GET", "/admin/users/:id/edit", (context) => loadAdminUserEdit(getAppContext(context), options));
  mapHandler(app, "GET", "/admin/users/:id/factors", (context) => loadAdminUserFactors(getAppContext(context), options));
  return app;
}

test.describe("a confirmation with script disabled", () => {
  test.use({ javaScriptEnabled: false });

  for (const { name, page: from, control, path } of [
    { name: "deleting the account", page: "/admin/users/u2/edit", control: "admin-delete", path: "/admin/users/u2/remove" },
    { name: "resetting its factors", page: "/admin/users/u2/factors", control: "factors-reset", path: "/admin/users/u2/factors/reset" },
    {
      name: "ending every session",
      page: "/admin/users/u2/edit",
      control: "admin-user-sessions-revoke",
      path: "/admin/users/u2/sessions/revoke-all",
    },
  ]) {
    test(`${name} is asked about in a dialog, and posted only from it`, async ({ page }) => {
      const app = adminConsole();
      const posts: { url: string; token: string | null }[] = [];
      await page.route(`${ORIGIN}/**`, async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
          posts.push({ url: request.url(), token: new URLSearchParams(request.postData() ?? "").get("_csrf") });
          return route.fulfill({ contentType: "text/html", body: "<p>done</p>" });
        }
        const res = await app.request(request.url(), { headers: request.headers() });
        await route.fulfill({ status: res.status, contentType: "text/html", body: await res.text() });
      });
      await page.goto(`${ORIGIN}${from}`);
      const submit = page.locator(`[data-ref='${control}-submit']`);
      await expect(submit).toBeHidden();

      await page.click(`[data-ref='${control}-open']`);
      await expect(submit).toBeVisible();
      expect(posts).toEqual([]);

      await submit.click();
      await expect(page.getByText("done")).toBeVisible();
      expect(posts).toEqual([{ url: `${ORIGIN}${path}`, token: `csrf-for:${path}` }]);
    });
  }
});
