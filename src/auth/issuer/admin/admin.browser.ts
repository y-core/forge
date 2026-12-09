import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { createFakeIssuerAdminStores, ISSUER_ADMIN_BINDINGS, mountIssuerAdmin } from "./admin.fixture";

const ORIGIN = "https://auth.example.test";

const SIGNIN = "/test/signin";

async function serve(page: Page): Promise<void> {
  const { app } = mountIssuerAdmin({ origin: ORIGIN, stores: createFakeIssuerAdminStores([]) });
  await page.route(`${ORIGIN}/**`, async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData();
    // HTTP/2 pseudo-headers (`:authority`) are no header a `Request` may carry.
    const sent = Object.entries(await request.allHeaders()).filter(([name]) => !name.startsWith(":"));
    const init: RequestInit = { method: request.method(), headers: { ...Object.fromEntries(sent), "cf-connecting-ip": "203.0.113.7" } };
    const res = await app.request(`${url.pathname}${url.search}`, body === null ? init : { ...init, body }, ISSUER_ADMIN_BINDINGS);
    // A navigation answered 204 is aborted, so the sign-in answers an empty page instead.
    const landed = url.pathname === SIGNIN && res.status === 204;
    // A fulfilled redirect is followed only to an absolute address.
    const location = res.headers.get("location");
    const headers = { ...Object.fromEntries(res.headers), ...(location === null ? {} : { location: new URL(location, ORIGIN).href }) };
    await route.fulfill({ status: landed ? 200 : res.status, headers, body: await res.text() });
  });
}

test("an administrator registers an app, copies its secret, and grants an account access to it", async ({ page }) => {
  await serve(page);
  await page.goto(`${ORIGIN}${SIGNIN}`);
  await page.goto(`${ORIGIN}/admin/clients`);

  await expect(page.getByRole("heading", { name: "No apps registered yet" })).toBeVisible();
  await page.getByRole("link", { name: "Register an app" }).click();

  await page.getByLabel("Name").fill("Tasks");
  await page.getByLabel("Slug").fill("tasks");
  await page.getByLabel("Sign-in return addresses").fill("https://tasks.example.test/auth/callback");
  await page.getByRole("button", { name: "Register the app" }).click();

  await expect(page.getByRole("heading", { name: "Tasks is registered" })).toBeVisible();
  await expect(page.locator("[data-ref='issuer-client-secret']")).toHaveText(/^[A-Za-z0-9_-]{43}$/);
  await page.getByRole("link", { name: "Continue to Tasks" }).click();
  await page.getByRole("link", { name: "Who has access" }).click();

  await expect(page.getByRole("heading", { name: "No one has access yet" })).toBeVisible();
  await page.getByLabel("Email address").fill("grace@example.com");
  await page.getByLabel("Role").fill("editor");
  await page.getByRole("button", { name: "Grant access" }).click();

  const row = page.locator("[data-ref='issuer-member-row']");
  await expect(row.getByRole("cell")).toHaveText(["grace@example.com", "editor", "Manage access"]);
  await row.getByRole("link", { name: "Manage access" }).click();

  await expect(page.getByRole("heading", { name: "Access for grace@example.com" })).toBeVisible();
  await expect(page.locator("[data-ref='issuer-grant-state']")).toHaveText(["Has access"]);
  await expect(page.getByLabel("Role in Tasks")).toHaveValue("editor");
});
