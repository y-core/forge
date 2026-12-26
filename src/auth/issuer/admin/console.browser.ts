import { expect } from "@playwright/test";
import type { Browser, BrowserContext, Page } from "@playwright/test";

import { AUTH_CENTRAL_WORKER, authCentralTest, signInAtIssuer } from "../../../../tests/workerd/auth-central-browser.fixture";
import type { AuthCentralFleet } from "../../../../tests/workerd/auth-central-browser.fixture";
import { generateUuidv7 } from "../../../storage/db/uuid";

const test = authCentralTest;

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ timeout: 120_000 });

async function openConsole(context: BrowserContext, fleet: AuthCentralFleet): Promise<Page> {
  await signInAtIssuer(context, fleet, await fleet.account({}, { isAdmin: true }));
  const page = await context.newPage();
  await page.goto(`${fleet.issuer}/admin`);
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  return page;
}

async function openNotes(browser: Browser, fleet: AuthCentralFleet, userId: string): Promise<{ readonly page: Page; readonly status: number }> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await signInAtIssuer(context, fleet, userId);
  const page = await context.newPage();
  const answer = await page.goto(`${fleet.notes}/notes`);
  return { page, status: answer?.status() ?? 0 };
}

test("an administrator reaches every console page through its one navigation bar", async ({ context, fleet }) => {
  const page = await openConsole(context, fleet);
  for (const [link, path, heading] of [
    ["Users", "/admin/users", "Users"],
    ["Apps", "/admin/clients", "Apps"],
    ["Sessions", "/admin/sessions", "Sessions"],
    ["Activity", "/admin/activity", "Activity"],
    ["Overview", "/admin", "Overview"],
  ] as const) {
    const bar = page.getByRole("navigation", { name: "Administration" });
    // The fixture serves no stylesheet, so the bar keeps its links in the menu a narrow screen opens.
    await bar.getByLabel("Menu").click();
    await bar.getByRole("link", { name: link, exact: true }).click();
    await expect(page).toHaveURL(`${fleet.issuer}${path}`);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole("main")).toHaveCount(1);
  }
});

test("ending a person's session signs their browser out of the app", async ({ browser, context, fleet }) => {
  const email = `${generateUuidv7()}@example.com`;
  const visitor = await openNotes(browser, fleet, await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" }, { email }));
  expect([visitor.status, visitor.page.url()]).toEqual([200, `${fleet.notes}/notes`]);

  const page = await openConsole(context, fleet);
  await page.goto(`${fleet.issuer}/admin/sessions`);
  const row = page.locator("[data-ref='issuer-session-row']").filter({ hasText: email });
  await expect(row).toContainText(AUTH_CENTRAL_WORKER.notes);
  await row.getByRole("button", { name: "End session" }).click();
  await page.goto(`${fleet.issuer}/admin/sessions`);
  await expect(page.locator("[data-ref='issuer-session-row']").filter({ hasText: email })).toHaveCount(0);

  await visitor.page.goto(`${fleet.notes}/notes`);
  await expect(visitor.page).toHaveURL((url) => url.origin === fleet.issuer && url.pathname === "/auth/signin");
  await visitor.page.context().close();
});

test("a person invited before they had an account gets in with the invited role", async ({ browser, context, fleet }) => {
  const email = `${generateUuidv7()}@example.com`;
  const members = `${fleet.issuer}/admin/clients/${fleet.clients[AUTH_CENTRAL_WORKER.notes]}/members`;
  const page = await openConsole(context, fleet);
  await page.goto(members);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Role").fill("editor");
  await page.getByRole("button", { name: "Grant access" }).click();
  const pending = page.locator("[data-ref='issuer-invitation-row']").filter({ hasText: email });
  await expect(pending).toHaveCount(1);

  const visitor = await openNotes(browser, fleet, await fleet.account({}, { email }));
  expect([visitor.status, visitor.page.url()]).toEqual([200, `${fleet.notes}/notes`]);
  await visitor.page.context().close();

  await page.goto(members);
  await expect(pending).toHaveCount(0);
  await expect(page.locator("[data-ref='issuer-member-row']").filter({ hasText: email }).getByRole("cell")).toHaveText([
    email,
    "editor",
    "Manage access",
  ]);
});

test.describe("with script disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("deleting an account asks first, and deletes only once confirmed", async ({ context, fleet }) => {
    const email = `${generateUuidv7()}@example.com`;
    const account = `${fleet.issuer}/admin/users/${await fleet.account({}, { email })}`;
    const page = await openConsole(context, fleet);
    await page.goto(account);
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await page.locator("[data-ref='admin-delete-open']").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect((await page.goto(account))?.status()).toBe(200);

    await page.locator("[data-ref='admin-delete-open']").click();
    await page.locator("[data-ref='admin-delete-submit']").click();
    await expect(page).toHaveURL(`${fleet.issuer}/admin/users`);
    expect((await page.goto(account))?.status()).toBe(404);
  });
});
