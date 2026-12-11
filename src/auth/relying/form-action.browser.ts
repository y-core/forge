import { expect } from "@playwright/test";
import type { BrowserContext, Page, Route } from "@playwright/test";

import issuerSecrets from "../../../tests/fixtures/auth-central/issuer/secrets.fixtures";
import { TURNSTILE_STAND_IN_PREFIX } from "../../../tests/fixtures/turnstile-stand-in";
import { AUTH_CENTRAL_WORKER, authCentralTest, signedInAtIssuer } from "../../../tests/workerd/auth-central-browser.fixture";
import type { AuthCentralFleet } from "../../../tests/workerd/auth-central-browser.fixture";
import { TURNSTILE_FIELD_DEFAULT } from "../../form/constants";
import { createD1Client } from "../../storage/db/client";
import type { D1Database } from "../../storage/db/types";
import { deriveTotpCodes } from "../../testing/totp";
import { AUTH_FRESH_STEP_UP_MS } from "../config";
import { importAuthKeyRing } from "../keys/ring";
import { openAuthToken } from "../keys/token";
import { createUserStore } from "../stores/users";

// The issuer pages a case submits a form from; each answers its GET with the page itself, never a redirect.
const ISSUER_FORM_PAGES: ReadonlySet<string> = new Set(["/auth/signin", "/auth/verify", "/auth/enroll/totp", "/account/recovery-codes"]);

const TURNSTILE_WIDGET = /<div\b[^>]*\bdata-ref="turnstile"[^>]*>/g;

const test = authCentralTest;

test.use({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
test.describe.configure({ mode: "serial", timeout: 120_000 });

function startsWith(prefix: string): (url: URL) => boolean {
  return (url) => url.href.startsWith(prefix);
}

function collectFormActionRefusals(context: BrowserContext): string[] {
  const messages: string[] = [];
  context.on("console", (message) => {
    if (/form-action/i.test(message.text())) messages.push(message.text());
  });
  return messages;
}

function withStandInTurnstile(html: string, hostname: string): string {
  return html.replace(TURNSTILE_WIDGET, (tag) => {
    const action = /\bdata-action="([^"]*)"/.exec(tag)?.[1] ?? "";
    return `${tag}<input type="hidden" name="${TURNSTILE_FIELD_DEFAULT}" value="${TURNSTILE_STAND_IN_PREFIX}${action}@${hostname}">`;
  });
}

async function standInTurnstile(context: BrowserContext, fleet: AuthCentralFleet): Promise<{ rerender: () => void }> {
  let rerenderArmed = false;
  const hostname = new URL(fleet.issuer).hostname;
  const serve = async (route: Route): Promise<void> => {
    const request = route.request();
    const isFormPage = request.method() === "GET" && ISSUER_FORM_PAGES.has(new URL(request.url()).pathname);
    // A submission is routed only when its case armed a re-render, so no redirect chain under test is.
    const isRerender = request.method() === "POST" && rerenderArmed;
    if (request.resourceType() !== "document" || (!isFormPage && !isRerender)) return route.continue();
    if (isRerender) rerenderArmed = false;
    const response = await route.fetch({ maxRedirects: 0 });
    await route.fulfill({ response, body: withStandInTurnstile(await response.text(), hostname) });
  };
  await context.route(startsWith(fleet.issuer), serve);
  return {
    rerender: () => {
      rerenderArmed = true;
    },
  };
}

async function reloadAt(page: Page, prefix: string): Promise<void> {
  await expect(page).toHaveURL(startsWith(prefix));
  // Playwright routes no redirected hop, so a form page reached by one is fetched again to carry the stand-in token.
  await page.reload();
}

async function emailOf(fleet: AuthCentralFleet, userId: string): Promise<string> {
  const found = await createUserStore(createD1Client(fleet.issuerEnv.DB as D1Database)).findById(userId);
  if (!found.ok || found.data === null) throw new Error(`emailOf: no user ${userId}`);
  return found.data.email;
}

async function emailedCode(fleet: AuthCentralFleet, userId: string): Promise<string> {
  const ring = await importAuthKeyRing([issuerSecrets.AUTH_KEY_A, issuerSecrets.AUTH_KEY_B]);
  const { results } = await (fleet.issuerEnv.DB as D1Database)
    .prepare("SELECT token FROM auth_otp_state ORDER BY issued_at DESC")
    .all<{ token: string }>();
  for (const { token } of results) {
    const opened = await openAuthToken(ring, "verify", token);
    const [subject, code] = opened.ok ? opened.data.payload.split("\0") : [];
    if (subject === userId && code !== undefined) return code;
  }
  throw new Error(`emailedCode: no live code for ${userId}`);
}

function wrongCode(code: string): string {
  return code.replace(/\d/g, (digit) => String((Number(digit) + 1) % 10));
}

async function confirmCode(page: Page, label: string, code: string): Promise<void> {
  await page.getByLabel(label).fill(code);
  await page.getByRole("button", { name: "Confirm" }).click();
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
  "signs in with an emailed code from the app, through a wrong code, the authenticator app and the recovery codes, back to the app",
  { tag: "@cross-engine" },
  async ({ context, fleet }) => {
    const csp = collectFormActionRefusals(context);
    const turnstile = await standInTurnstile(context, fleet);
    const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" }, { enrolled: false });
    const page = await context.newPage();

    await page.goto(`${fleet.notes}/notes`);
    await reloadAt(page, `${fleet.issuer}/auth/signin`);
    await page.getByLabel("Email address").fill(await emailOf(fleet, userId));
    await page.getByRole("button", { name: "Sign in" }).click();
    await reloadAt(page, `${fleet.issuer}/auth/verify`);
    const verifyUrl = page.url();
    const code = await emailedCode(fleet, userId);

    turnstile.rerender();
    const [refused] = await Promise.all([
      page.waitForResponse((answer) => answer.request().method() === "POST" && answer.url() === verifyUrl),
      confirmCode(page, "Verification code", wrongCode(code)),
    ]);
    expect([refused.status(), page.url()]).toEqual([422, verifyUrl]);
    await confirmCode(page, "Verification code", code);

    await reloadAt(page, `${fleet.issuer}/auth/enroll/totp`);
    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    const totpUri = (await page.locator("[data-ref='totp-uri']").textContent())?.trim() ?? "";
    const t0 = Date.now();
    await confirmCode(page, "Code from your app", (await deriveTotpCodes(totpUri, t0)).current);
    await reloadAt(page, `${fleet.issuer}/auth/verify`);
    await confirmCode(page, "Verification code", (await deriveTotpCodes(totpUri, t0 + 30_000)).current);

    await expect(page).toHaveURL(startsWith(`${fleet.issuer}/account/recovery-codes`));
    await page.getByRole("button", { name: "Generate recovery codes" }).click();
    const recoveryCodes = ((await page.locator("[data-ref='recovery-codes']").textContent()) ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    await page.getByLabel("Recovery code").fill(recoveryCodes[0] ?? "");
    await page.getByRole("button", { name: "Confirm the new codes" }).click();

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
