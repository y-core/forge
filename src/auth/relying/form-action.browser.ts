import { expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

import {
  AUTH_CENTRAL_WORKER,
  authCentralTest,
  emailedCode,
  reloadAt,
  signedInAtIssuer,
  standInTurnstile,
  startsWith,
} from "../../../tests/workerd/auth-central-browser.fixture";
import type { AuthCentralFleet } from "../../../tests/workerd/auth-central-browser.fixture";
import { createD1Client } from "../../storage/db/client";
import type { D1Database } from "../../storage/db/types";
import { deriveTotpCodes } from "../../testing/totp";
import { readQrCode } from "../../ui/core/qr-code.fixture";
import { AUTH_FRESH_STEP_UP_MS } from "../config";
import { createUserStore } from "../stores/users";

// The issuer pages a case submits a form from; each answers its GET with the page itself, never a redirect.
const ISSUER_FORM_PAGES: ReadonlySet<string> = new Set(["/auth/signin", "/auth/verify", "/auth/enroll/totp", "/account/recovery-codes"]);

const test = authCentralTest;

test.use({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
test.describe.configure({ mode: "serial", timeout: 120_000 });

function collectFormActionRefusals(context: BrowserContext): string[] {
  const messages: string[] = [];
  context.on("console", (message) => {
    if (/form-action/i.test(message.text())) messages.push(message.text());
  });
  return messages;
}

async function emailOf(fleet: AuthCentralFleet, userId: string): Promise<string> {
  const found = await createUserStore(createD1Client(fleet.issuerEnv.DB as D1Database)).findById(userId);
  if (!found.ok || found.data === null) throw new Error(`emailOf: no user ${userId}`);
  return found.data.email;
}

function wrongCode(code: string): string {
  return code.replace(/\d/g, (digit) => String((Number(digit) + 1) % 10));
}

async function confirmCode(page: Page, label: string, code: string, button: string): Promise<void> {
  await page.getByLabel(label).fill(code);
  await page.getByRole("button", { name: button, exact: true }).click();
}

async function signInThroughNotes(page: Page, fleet: AuthCentralFleet): Promise<void> {
  await page.goto(`${fleet.notes}/notes`);
  await expect(page).toHaveURL(`${fleet.notes}/notes`);
}

async function submitCompose(page: Page, fleet: AuthCentralFleet): Promise<void> {
  await page.goto(`${fleet.notes}/compose`);
  await page.getByRole("button", { name: "Save" }).click();
}

test("sends the app's global sign-out form to the auth host's confirm page", { tag: "@cross-engine" }, async ({ context, fleet }) => {
  const csp = collectFormActionRefusals(context);
  await signedInAtIssuer(context, fleet);
  const page = await context.newPage();
  await signInThroughNotes(page, fleet);

  await page.goto(`${fleet.notes}/account`);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await expect(page).toHaveURL(startsWith(`${fleet.issuer}/signout?`));
  expect(csp).toEqual([]);
});

test(
  "ends the parent session through a global sign-out, from the app to the auth host's confirm page and back to the app",
  { tag: "@cross-engine" },
  async ({ browserName, context, fleet }) => {
    test.skip(
      browserName === "webkit",
      "Playwright 1.65's WebKit closes the context when a POST's 303 sends the page back to another site that sent COOP same-origin (https://github.com/microsoft/playwright/issues/44254)",
    );
    const csp = collectFormActionRefusals(context);
    await signedInAtIssuer(context, fleet);
    const page = await context.newPage();
    await signInThroughNotes(page, fleet);

    await page.goto(`${fleet.notes}/account`);
    await page.getByRole("button", { name: "Sign out everywhere" }).click();
    await expect(page).toHaveURL(startsWith(`${fleet.issuer}/signout?`));
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(`${fleet.notes}/`);
    await expect(page.getByText("Signed out.")).toBeVisible();

    const fresh = await context.newPage();
    await fresh.goto(`${fleet.notes}/notes`);
    await expect(fresh).toHaveURL(startsWith(`${fleet.issuer}/auth/signin`));
    expect(csp).toEqual([]);
  },
);

test(
  "ends every app's session through the back-channel sign-out, whose form returns to its own page without leaving the app",
  { tag: "@cross-engine" },
  async ({ context, fleet }) => {
    const csp = collectFormActionRefusals(context);
    const userId = await signedInAtIssuer(context, fleet);
    const page = await context.newPage();
    await signInThroughNotes(page, fleet);
    const navigated: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigated.push(request.url());
    });

    await page.goto(`${fleet.notes}/here/page`);
    await expect(page.locator("#who")).toHaveText(userId);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.locator("#who")).toHaveText("Nobody signed in.");

    expect([page.url(), navigated]).toEqual([
      `${fleet.notes}/here/page`,
      [`${fleet.notes}/here/page`, `${fleet.notes}/here/signout`, `${fleet.notes}/here/page`],
    ]);
    const fresh = await context.newPage();
    await fresh.goto(`${fleet.notes}/notes`);
    await expect(fresh).toHaveURL(startsWith(`${fleet.issuer}/auth/signin`));
    expect(csp).toEqual([]);
  },
);

test(
  "signs in with an emailed code from the app, through a wrong code, the authenticator app and the recovery codes, back to the app",
  { tag: "@cross-engine" },
  async ({ context, fleet }) => {
    const csp = collectFormActionRefusals(context);
    const turnstile = await standInTurnstile(context, fleet, ISSUER_FORM_PAGES);
    const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" }, { enrolled: false });
    const page = await context.newPage();

    await page.goto(`${fleet.notes}/notes`);
    await reloadAt(page, `${fleet.issuer}/auth/signin`);
    await page.getByLabel("Email address").fill(await emailOf(fleet, userId));
    await page.getByRole("button", { name: "Send a code" }).click();
    await reloadAt(page, `${fleet.issuer}/auth/verify`);
    const verifyUrl = page.url();
    const code = await emailedCode(fleet, userId);

    turnstile.rerender();
    const [refused] = await Promise.all([
      page.waitForResponse((answer) => answer.request().method() === "POST" && answer.url() === verifyUrl),
      confirmCode(page, "Emailed code", wrongCode(code), "Verify code"),
    ]);
    expect([refused.status(), page.url()]).toEqual([422, verifyUrl]);
    await confirmCode(page, "Emailed code", code, "Verify code");

    await reloadAt(page, `${fleet.issuer}/auth/enroll/totp`);
    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    const totpUri = readQrCode(await page.locator("[data-ref='totp-qr']").evaluate((svg) => svg.outerHTML));
    const t0 = Date.now();
    await confirmCode(page, "Enter the 6-digit code from the app", (await deriveTotpCodes(totpUri, t0)).current, "Confirm the code");
    await reloadAt(page, `${fleet.issuer}/auth/verify`);
    await confirmCode(page, "Authenticator app code", (await deriveTotpCodes(totpUri, t0 + 30_000)).current, "Verify code");

    await expect(page).toHaveURL(startsWith(`${fleet.issuer}/account/recovery-codes`));
    await page.getByRole("button", { name: "Generate recovery codes" }).click();
    await page.getByLabel("I have saved my recovery codes").check();
    await page.getByRole("button", { name: "Continue", exact: true }).click();

    await expect(page).toHaveURL(`${fleet.notes}/notes`);
    expect(JSON.parse((await page.locator("body").textContent()) ?? "null")).toMatchObject({ userId });
    expect(csp).toEqual([]);
  },
);

test("sends an anonymous form submission on the app to the auth host's sign-in", { tag: "@cross-engine" }, async ({ context, fleet }) => {
  const csp = collectFormActionRefusals(context);
  const page = await context.newPage();

  await submitCompose(page, fleet);

  await expect(page).toHaveURL(startsWith(`${fleet.issuer}/auth/signin`));
  expect(csp).toEqual([]);
});

test("sends a form submission owing a step-up on the app to the auth host's verify page", { tag: "@cross-engine" }, async ({ context, fleet }) => {
  const csp = collectFormActionRefusals(context);
  await signedInAtIssuer(context, fleet, Date.now() - AUTH_FRESH_STEP_UP_MS - 60_000);
  const page = await context.newPage();
  await signInThroughNotes(page, fleet);

  await submitCompose(page, fleet);

  await expect(page).toHaveURL(startsWith(`${fleet.issuer}/auth/verify`));
  expect(csp).toEqual([]);
});

test("lists the auth host on the app's form-action, and only 'self' on an auth-host page with no return-to", async ({ context, fleet }) => {
  const page = await context.newPage();
  const formAction = async (url: string): Promise<string | undefined> =>
    /(?:^|;\s*)form-action ([^;]*)/.exec((await page.goto(url))?.headers()["content-security-policy"] ?? "")?.[1];

  expect([await formAction(`${fleet.notes}/compose`), await formAction(`${fleet.issuer}/auth/signin`)]).toEqual([
    `'self' ${fleet.issuer}`,
    "'self'",
  ]);
});
