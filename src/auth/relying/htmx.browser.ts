import { expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";

import { HTMX_TARGET_ID, HTMX_TARGET_MARKUP } from "../../../tests/fixtures/auth-central/app/app";
import { fixtures } from "../../../tests/fixtures/auth-central/issuer/secrets.fixtures";
import {
  AUTH_CENTRAL_WORKER,
  authCentralTest,
  reloadAt,
  signedInAtIssuer,
  standInTurnstile,
  startsWith,
} from "../../../tests/workerd/auth-central-browser.fixture";
import type { AuthCentralFleet } from "../../../tests/workerd/auth-central-browser.fixture";
import { issuerSessionCookie } from "../../../tests/workerd/auth-central.fixture";
import { base32Decode } from "../../crypto/primitives/base32";
import { createD1Client } from "../../storage/db/client";
import { sql } from "../../storage/db/sql";
import type { D1Database } from "../../storage/db/types";
import { convertUuidToBytes } from "../../storage/db/uuid";
import { deriveTotpCodes } from "../../testing/totp";
import { bundleModules } from "../../ui/client/browser.fixture";
import { AUTH_FRESH_STEP_UP_MS } from "../config";
import { sealTotpSecret } from "../factors/totp-secret";
import { importAuthKeyRing } from "../keys/ring";
import { createFactorStore } from "../stores/factors";

const TARGET = `#${HTMX_TARGET_ID}`;
const TOTP_BASE32 = "JBSWY3DPEHPK3PXP";
// The auth-host pages the step-up passes a form through; each answers its GET with the page itself.
const ISSUER_FORM_PAGES: ReadonlySet<string> = new Set(["/auth/verify", "/account/recovery-codes"]);

declare global {
  interface Window {
    recordSwap: (markup: string) => void;
  }
}

const test = authCentralTest.extend<{ swaps: string[] }>({
  context: async ({ context, fleet }, use) => {
    const bundle = await bundleModules({ forgeHtmx: "./ui/client/htmx.ts" });
    await context.route(`${fleet.notes}/htmx-client.js`, (route) => route.fulfill({ contentType: "text/javascript", body: bundle }));
    await use(context);
  },
  // Recorded outside the page, so a swap made just before the page navigates away is not lost with it.
  swaps: async ({ context }, use) => {
    const swaps: string[] = [];
    await context.exposeFunction("recordSwap", (markup: string) => swaps.push(markup));
    await use(swaps);
  },
});

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ timeout: 120_000 });

function collectCspRefusals(context: BrowserContext): string[] {
  const messages: string[] = [];
  context.on("console", (message) => {
    if (/content security policy|trusted type/i.test(message.text())) messages.push(message.text());
  });
  return messages;
}

async function signedInWithKnownTotp(context: BrowserContext, fleet: AuthCentralFleet, stepUpAt: number): Promise<string> {
  const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" }, { enrolled: false });
  const ring = await importAuthKeyRing([fixtures.AUTH_KEY_A, fixtures.AUTH_KEY_B]);
  const secret = await sealTotpSecret(ring, userId, base32Decode(TOTP_BASE32));
  const enrolled = await createFactorStore(createD1Client(fleet.issuerEnv.DB as D1Database)).enroll(
    { userId, kind: "totp-app", secret, confirmedAt: Date.now() },
    Date.now(),
  );
  if (!enrolled.ok) throw enrolled.error;
  const pair = await issuerSessionCookie(fleet.issuerEnv, fleet.issuer, userId, stepUpAt);
  const at = pair.indexOf("=");
  await context.addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), url: fleet.issuer }]);
  return `otpauth://totp/forge:${userId}?secret=${TOTP_BASE32}`;
}

async function signInThroughNotes(page: Page, fleet: AuthCentralFleet): Promise<void> {
  await page.goto(`${fleet.notes}/notes`);
  await expect(page).toHaveURL(`${fleet.notes}/notes`);
}

async function openHtmxPage(page: Page, fleet: AuthCentralFleet): Promise<void> {
  await page.goto(`${fleet.notes}/htmx`);
  await page.waitForFunction(() => "htmx" in ((window as unknown as { forgeHtmx?: object }).forgeHtmx ?? {}));
  await page.evaluate((selector) => {
    const target = document.querySelector(selector);
    if (target === null) throw new Error(`no swap target at ${selector}`);
    new MutationObserver(() => window.recordSwap(target.innerHTML)).observe(target, { childList: true, subtree: true, characterData: true });
  }, TARGET);
  expect(await page.locator(TARGET).innerHTML()).toBe(HTMX_TARGET_MARKUP);
}

async function expireIssuerSessions(fleet: AuthCentralFleet, userId: string): Promise<void> {
  const removed = await createD1Client(fleet.issuerEnv.DB as D1Database).execute(
    sql`DELETE FROM auth_sessions WHERE user_id = ${convertUuidToBytes(userId)}`,
  );
  if (!removed.ok || removed.data.rowsWritten === 0) throw new Error(`expireIssuerSessions: no session of ${userId} was deleted`);
}

test(
  "navigates an htmx request on the app to the auth host's sign-in once the session has expired, swapping nothing into the page",
  { tag: "@cross-engine" },
  async ({ context, fleet, swaps }) => {
    const userId = await signedInAtIssuer(context, fleet);
    const page = await context.newPage();
    await signInThroughNotes(page, fleet);
    // Not before: WebKit's JSON viewer styles `/notes` against the app's own style-src.
    const csp = collectCspRefusals(context);
    await openHtmxPage(page, fleet);
    await expireIssuerSessions(fleet, userId);

    const [answer] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${fleet.notes}/htmx/notes`),
      page.getByRole("button", { name: "Load notes" }).click(),
    ]);
    expect([answer.status(), answer.headers()["hx-redirect"]]).toEqual([204, "/auth/signin?next=%2Fhtmx"]);

    await expect(page).toHaveURL(startsWith(`${fleet.issuer}/auth/signin`));
    await expect(page.getByLabel("Email address")).toBeVisible();
    expect([swaps, csp]).toEqual([[], []]);
  },
);

test(
  "navigates an htmx action owing a step-up to the auth host's verify page, and once stepped up back to the page that sent it",
  { tag: "@cross-engine" },
  async ({ browserName, context, fleet, swaps }) => {
    test.skip(
      browserName === "webkit",
      "Playwright 1.65's WebKit closes the context when a POST's 303 sends the page back to another site that sent COOP same-origin (https://github.com/microsoft/playwright/issues/44254)",
    );
    await standInTurnstile(context, fleet, ISSUER_FORM_PAGES);
    const totpUri = await signedInWithKnownTotp(context, fleet, Date.now() - AUTH_FRESH_STEP_UP_MS - 60_000);
    const page = await context.newPage();
    await signInThroughNotes(page, fleet);
    const csp = collectCspRefusals(context);
    await openHtmxPage(page, fleet);

    const [answer] = await Promise.all([
      page.waitForResponse((res) => res.url() === `${fleet.notes}/compose` && res.request().method() === "POST"),
      page.getByRole("button", { name: "Save over htmx" }).click(),
    ]);
    expect([answer.status(), answer.headers()["hx-redirect"]]).toEqual([204, "/auth/step-up?next=%2Fhtmx"]);

    await reloadAt(page, `${fleet.issuer}/auth/verify`);
    await page.getByLabel("Verification code").fill((await deriveTotpCodes(totpUri, Date.now())).current);
    await page.getByRole("button", { name: "Confirm" }).click();
    // An account holding an authenticator app and no recovery codes owes a set once its step-up holds.
    await reloadAt(page, `${fleet.issuer}/account/recovery-codes`);
    await page.getByRole("button", { name: "Generate recovery codes" }).click();
    const recoveryCodes = ((await page.locator("[data-ref='recovery-codes']").textContent()) ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    await page.getByLabel("Recovery code").fill(recoveryCodes[0] ?? "");
    await page.getByRole("button", { name: "Confirm the new codes" }).click();

    await expect(page).toHaveURL(`${fleet.notes}/htmx`);
    expect(await page.locator(TARGET).innerHTML()).toBe(HTMX_TARGET_MARKUP);
    expect([swaps, csp]).toEqual([[], []]);
  },
);
