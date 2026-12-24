import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { TURNSTILE_STAND_IN_PREFIX } from "../../tests/fixtures/turnstile-stand-in";
import { harnessTest } from "../../tests/workerd/harness.fixture";
import type { ServedWorker } from "../testing/harness";
import { deriveTotpCodes } from "../testing/totp";
import { serveTurnstileStandIn } from "../testing/turnstile";
import { addVirtualAuthenticator } from "../testing/webauthn";
import { bundleModules, compiledCss, pasteText } from "../ui/client/browser.fixture";
import { readQrCode } from "../ui/core/qr-code.fixture";
import { AUTH_FACTOR_GUESS_CEILING, AUTH_OTP_GUESS_CEILING, AUTH_TOTP_MAX_ATTEMPTS } from "./config";
import { JOURNEY_NOTICE, JOURNEY_RESET, JOURNEY_SCRIPT, JOURNEY_SEED, JOURNEY_STYLES } from "./journey.fixture";
import type { JourneyNotice, JourneySeed } from "./journey.fixture";
import { AUTH_FACTOR_LOCKED_NOTICE } from "./web/resolve";

const configUrl = new URL("../../tests/fixtures/auth-web/wrangler.jsonc", import.meta.url).pathname;

// The emailed code's success redirects to the same `/auth/verify` over htmx, so the step-up is waited on by its prompt, not its URL.
const TOTP_PROMPT = "Open your authenticator app and enter the code it shows — nothing is sent by email.";

// `localhost` rather than the loopback address the harness binds: WebAuthn refuses an IP address as an RP ID.
const test = harnessTest({ config: configUrl, siteHost: "localhost", protocol: "https" }).extend<object, { schema: undefined }>({
  schema: [
    async ({ served }, use) => {
      const reset = await served.harness.fetch(JOURNEY_RESET, { method: "POST" });
      if (!reset.ok) throw new Error(`journey: schema reset answered ${reset.status}`);
      await use(undefined);
    },
    { scope: "worker", auto: true },
  ],
  baseURL: async ({ served }, use) => use(served.origin),
  context: async ({ context }, use) => {
    await serveTurnstileStandIn(context, { token: `${TURNSTILE_STAND_IN_PREFIX}{action}@{hostname}#{nonce}` });
    await use(context);
  },
  page: async ({ page }, use) => {
    const bundle = await bundleModules({
      forgeAuthClient: "./auth/client/mod.ts",
      forgeHtmx: "./ui/client/htmx.ts",
      forgeResume: "./ui/client/resume.ts",
    });
    // Without `sr-only` the announcer's spoken text is laid out, and its late arrival moves a control out from under a press.
    const styles = await compiledCss(["sr-only"]);
    await page.route(`**${JOURNEY_STYLES}`, (route) => route.fulfill({ contentType: "text/css", body: styles }));
    await page.route(`**${JOURNEY_SCRIPT}`, (route) =>
      route.fulfill({ contentType: "text/javascript", body: `${bundle}\nwindow.forgeResume.resume();` }),
    );
    await use(page);
  },
});

test.use({ ignoreHTTPSErrors: true });

function notices(served: ServedWorker, email: string): JourneyNotice[] {
  return served.harness
    .getLogs()
    .map((log) => log.message)
    .filter((line) => line.startsWith(JOURNEY_NOTICE))
    .map((line) => JSON.parse(line.slice(JOURNEY_NOTICE.length)) as JourneyNotice)
    .filter((notice) => notice.to === email);
}

async function awaitNotice<T>(served: ServedWorker, email: string, pick: (sent: JourneyNotice[]) => T | undefined, what: string): Promise<T> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const found = pick(notices(served, email));
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`no ${what} was printed for ${email}`);
}

async function emailedCode(served: ServedWorker, email: string, nth: number): Promise<string> {
  return awaitNotice(
    served,
    email,
    (sent) => sent.filter((notice) => notice.kind === "otp").flatMap((notice) => (notice.code === undefined ? [] : [notice.code]))[nth - 1],
    `code #${nth}`,
  );
}

function securityNotices(served: ServedWorker, email: string, type: string): Record<string, unknown>[] {
  return notices(served, email).flatMap(({ kind, notice }) =>
    kind !== "security-event" || notice?.type !== type
      ? []
      : [{ type: notice.type, factorKind: notice.factorKind, ...(notice.type === "factor-guesses" ? { guesses: notice.guesses } : {}) }],
  );
}

async function seed(served: ServedWorker, body: JourneySeed): Promise<void> {
  const answer = await served.harness.fetch(JOURNEY_SEED, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (answer.status !== 204) throw new Error(`journey: seed answered ${answer.status} ${await answer.text()}`);
}

function wrongCode(code: string): string {
  return code.replace(/\d/g, (digit) => String((Number(digit) + 1) % 10));
}

async function totpAfter(uri: string, usedAt: number): Promise<{ code: string; at: number }> {
  const at = Math.max((Math.floor(usedAt / 30_000) + 1) * 30_000, Date.now());
  const early = at - 30_000 - Date.now();
  if (early > 0) await new Promise((resolve) => setTimeout(resolve, early));
  return { code: (await deriveTotpCodes(uri, at)).current, at };
}

async function submitSignUp(page: Page, email: string): Promise<void> {
  await page.goto("/auth/signup");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/auth\/verify$/);
}

async function scannedTotpUri(page: Page): Promise<string> {
  const qr = page.getByRole("img", { name: "QR code that adds this account to your authenticator app" });
  const uri = readQrCode(await qr.evaluate((svg) => svg.outerHTML));
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  await expect(page.locator("[data-ref='totp-secret']")).toHaveText((secret.match(/.{1,4}/g) ?? []).join(" "));
  await expect(page.getByRole("button", { name: "Copy key" })).toHaveAttribute("data-copy-value", secret);
  await expect(page.getByRole("link", { name: "Open in authenticator app" })).toHaveAttribute("href", uri);
  expect([new URL(uri).protocol, secret.length > 0]).toEqual(["otpauth:", true]);
  return uri;
}

async function confirmCode(page: Page, label: string, code: string): Promise<void> {
  await page.getByLabel(label).fill(code);
  await page.getByRole("button", { name: /^(Verify code|Confirm the code)$/ }).click();
}

const POINTER_TRACE = "forgePointerTrace";

async function tracePointer(box: Locator): Promise<void> {
  await box.evaluate((input: HTMLInputElement, key) => {
    const trace: string[] = [];
    Object.assign(window, { [key]: trace });
    for (const type of ["invalid", "scroll", "pointerdown", "mousedown", "mouseup", "click", "change"]) {
      const record = (event: Event) => {
        const { x, y, width, height } = input.getBoundingClientRect();
        const target = event.target instanceof Element ? event.target.id || event.target.tagName : "document";
        const at = event instanceof MouseEvent ? ` at ${event.clientX},${event.clientY}` : "";
        trace.push(`${Math.round(event.timeStamp)}ms ${type} on ${target}${at}; box ${x},${y} ${width}x${height}, checked ${input.checked}`);
      };
      window.addEventListener(type, record, { capture: true });
    }
  }, POINTER_TRACE);
}

async function checkTraced(box: Locator): Promise<void> {
  try {
    await box.check();
  } catch (error) {
    // Playwright says only that the box stayed unticked; the trace says whether the click arrived, missed or was undone.
    const trace = await box
      .evaluate((input: HTMLInputElement, key) => {
        const events = (window as unknown as Record<string, string[] | undefined>)[key] ?? [];
        return [...events, `checked after the failure: ${input.checked}`].join("\n");
      }, POINTER_TRACE)
      .catch((unread: unknown) => `unreadable: ${String(unread)}`);
    throw new Error(`${String(error)}\nPointer trace:\n${trace}`, { cause: error });
  }
}

async function savedRecoveryCodes(page: Page): Promise<string[]> {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Save your recovery codes");
  await expect(page.getByRole("list", { name: "Step 3 of 3" })).toBeVisible();
  const codes = await page.locator("[data-ref='recovery-codes'] li").allTextContents();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download", exact: true }).click()]);
  const saved = await download.createReadStream().then((stream) => new Response(stream as unknown as ReadableStream).text());
  expect({ count: codes.length, file: download.suggestedFilename(), saved }).toEqual({
    count: 10,
    file: "localhost-recovery-codes.txt",
    saved: `${codes.join("\n")}\n`,
  });
  await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Print", exact: true })).toBeVisible();
  const box = page.getByLabel("I have saved my recovery codes");
  await expect(page.locator("[data-slot='announcer']")).toHaveCSS("position", "absolute");
  await tracePointer(box);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/recovery-codes$/);
  expect(await box.evaluate((input: HTMLInputElement) => input.validity.valueMissing)).toBe(true);
  await checkTraced(box);
  return codes;
}

async function enrollNewAccount(
  page: Page,
  served: ServedWorker,
  email: string,
): Promise<{ totpUri: string; recoveryCodes: string[]; totpUsedAt: number }> {
  await submitSignUp(page, email);
  await confirmCode(page, "Emailed code", await emailedCode(served, email, 1));
  await expect(page).toHaveURL(/\/auth\/enroll\/totp$/);
  await page.getByRole("button", { name: "Set up authenticator app" }).click();
  await expect(page).toHaveURL(/\/auth\/enroll\/totp$/);
  const totpUri = await scannedTotpUri(page);
  const t0 = Date.now();
  await confirmCode(page, "Enter the 6-digit code from the app", (await deriveTotpCodes(totpUri, t0)).current);
  await expect(page).toHaveURL(/\/account\/recovery-codes$/);
  await page.getByRole("button", { name: "Generate recovery codes" }).click();
  const recoveryCodes = await savedRecoveryCodes(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/account\/passkeys$/);
  return { totpUri, recoveryCodes, totpUsedAt: t0 };
}

async function requestCode(page: Page, email: string): Promise<void> {
  await page.goto("/auth/signin");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send a code" }).click();
  await expect(page).toHaveURL(/\/auth\/verify$/);
}

async function signIn(page: Page, served: ServedWorker, email: string, nth: number): Promise<void> {
  await requestCode(page, email);
  await confirmCode(page, "Emailed code", await emailedCode(served, email, nth));
}

async function guessCode(page: Page, label: "Emailed code" | "Authenticator app code", code: string): Promise<void> {
  const field = page.getByLabel(label);
  await field.fill(code);
  await Promise.all([
    page.waitForResponse((answer) => answer.request().method() === "POST" && new URL(answer.url()).pathname === "/auth/verify"),
    page.getByRole("button", { name: "Verify code" }).click(),
  ]);
  await expect(field).toHaveValue("");
}

async function pasteCode(page: Page, text: string, digits: string): Promise<void> {
  const field = page.getByLabel("Emailed code");
  await field.focus();
  await pasteText(page, text);
  await expect(field).toHaveValue(digits);
  const [request] = await Promise.all([
    page.waitForRequest((sent) => sent.method() === "POST" && new URL(sent.url()).pathname === "/auth/verify"),
    page.getByRole("button", { name: "Verify code" }).click(),
  ]);
  expect(new URLSearchParams(request.postData() ?? "").get("code")).toBe(digits);
}

test(
  "signs up onto the mandatory authenticator app, replaces it in place, cannot remove it, adds an optional passkey, signs back in with it, and removes it",
  { tag: "@cross-engine" },
  async ({ page, served, browserName }) => {
    test.skip(browserName !== "chromium", "the virtual authenticator needs CDP, which only Chromium speaks");
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { session, authenticatorId } = await addVirtualAuthenticator(page);
    const email = `journey-${Date.now()}@example.com`;
    const signout = page.locator("[data-ref='signout']");
    const removeTotp = page.getByRole("button", { name: "Remove authenticator app" });

    await submitSignUp(page, email);
    const signupCode = await emailedCode(served, email, 1);
    await pasteCode(page, `${signupCode.slice(0, 3)} ${signupCode.slice(3)}`, signupCode);

    await expect(page).toHaveURL(/\/auth\/enroll\/totp$/);
    await page.getByRole("button", { name: "Set up authenticator app" }).click();
    await expect(page).toHaveURL(/\/auth\/enroll\/totp$/);

    const totpUri = await scannedTotpUri(page);
    await confirmCode(page, "Enter the 6-digit code from the app", (await deriveTotpCodes(totpUri, Date.now())).current);
    await expect(page).toHaveURL(/\/account\/recovery-codes$/);
    await expect(signout).toHaveCount(1);

    await page.getByRole("button", { name: "Generate recovery codes" }).click();
    await savedRecoveryCodes(page);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/account\/passkeys$/);

    // Still inside the enrollment's fresh step-up, so the replacement page opens without another one. The replacement spends the current step, so
    // the sign-in takes the next one.
    await page.goto("/account/totp");
    await page.getByRole("link", { name: "Replace authenticator app" }).click();
    await expect(page).toHaveURL(/\/account\/totp\/replace$/);
    await page.getByRole("button", { name: "Set up the new app" }).click();
    await expect(page).toHaveURL(/\/account\/totp\/replace$/);
    const replacedUri = await scannedTotpUri(page);
    expect(replacedUri).not.toBe(totpUri);
    await confirmCode(page, "Enter the 6-digit code from the app", (await deriveTotpCodes(replacedUri, Date.now())).current);
    await expect(page).toHaveURL(/\/account\/totp$/);

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send a code" }).click();
    await expect(page).toHaveURL(/\/auth\/verify$/);
    const replacedSigninCode = await emailedCode(served, email, 2);
    await pasteCode(page, replacedSigninCode, replacedSigninCode);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await confirmCode(page, "Authenticator app code", (await deriveTotpCodes(totpUri, Date.now())).current);
    await expect(page.getByText("That code did not match. Enter the code your app shows now.")).toBeVisible();
    await confirmCode(page, "Authenticator app code", (await deriveTotpCodes(replacedUri, Date.now() + 30_000)).current);
    await expect(page).not.toHaveURL(/\/auth\//);
    await expect(signout).toHaveCount(1);

    await page.goto("/account/totp");
    await expect(removeTotp).toBeDisabled();
    await expect(removeTotp).toHaveAccessibleDescription("Your account requires an authenticator app, so it can't be removed. Replace it instead.");

    await page.goto("/account/passkeys");
    await page.locator("[data-ref='passkey-enroll']").click();
    await expect(page).toHaveURL(/\/account\/passkeys\/new$/);
    await page.getByLabel("Name this passkey").fill("virtual");
    await page.getByRole("button", { name: "Create a passkey" }).click();
    await expect(page).toHaveURL(/\/account\/passkeys$/);
    const [enrolled] = (await session.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
    expect(enrolled).toBeDefined();

    await page.goto("/account/totp");
    await expect(removeTotp).toBeDisabled();

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await expect(signout).toHaveCount(0);

    await page.getByLabel("Email address").fill(email);
    await page.getByRole("button", { name: "Send a code" }).click();
    await expect(page).toHaveURL(/\/auth\/verify$/);
    const signinCode = await emailedCode(served, email, 3);
    await pasteCode(page, `${signinCode.slice(0, 3)}-${signinCode.slice(3)}`, signinCode);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await page.getByRole("link", { name: "Use a passkey instead" }).click();
    await expect(page).toHaveURL(/\/auth\/verify\?factor=passkey$/);
    await page.getByRole("button", { name: "Confirm with a passkey" }).click();
    await expect(page).not.toHaveURL(/\/auth\//);
    await expect(signout).toHaveCount(1);

    const after = (await session.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
    expect(after.map((credential) => credential.credentialId)).toEqual([enrolled?.credentialId]);
    expect(after[0]?.signCount ?? 0).toBeGreaterThan(enrolled?.signCount ?? 0);

    await page.goto("/account/passkeys");
    const removePasskey = page.locator("[data-ref='credential-remove']");
    await expect(removePasskey).toBeEnabled();
    const removal = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/remove"));
    await removePasskey.click();
    const removed = await removal;
    expect([removed.method(), removed.headers()["content-type"]?.split(";")[0]]).toEqual(["POST", "application/x-www-form-urlencoded"]);
    await expect(removePasskey).toHaveCount(0);
    await page.reload();
    await expect(removePasskey).toHaveCount(0);
    expect(errors).toEqual([]);
  },
);

test(
  "holds the __Host- session from sign-up through the emailed code to the authenticator app's enrollment",
  { tag: "@cross-engine" },
  async ({ page, served }) => {
    const email = `session-${Date.now()}@example.com`;
    await submitSignUp(page, email);
    await confirmCode(page, "Emailed code", await emailedCode(served, email, 1));
    await expect(page).toHaveURL(/\/auth\/enroll\/totp$/);
    expect((await page.context().cookies()).find((cookie) => cookie.name === "__Host-session")).toMatchObject({ secure: true, path: "/" });
  },
);

test(
  "locks the authenticator app at its ceiling, says so and mails it, and a recovery-code step-up clears the lock",
  { tag: "@cross-engine" },
  async ({ page, served }) => {
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const email = `totp-lock-${Date.now()}@example.com`;
    const signout = page.locator("[data-ref='signout']");
    const locked = page.getByText(AUTH_FACTOR_LOCKED_NOTICE);
    const { totpUri, recoveryCodes, totpUsedAt } = await enrollNewAccount(page, served, email);

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await signIn(page, served, email, 2);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await seed(served, { email, totpFailedTotal: AUTH_FACTOR_GUESS_CEILING - AUTH_TOTP_MAX_ATTEMPTS + 1 });

    const wrong = wrongCode((await deriveTotpCodes(totpUri, Date.now())).current);
    for (let guess = 1; guess < AUTH_TOTP_MAX_ATTEMPTS; guess += 1) {
      await guessCode(page, "Authenticator app code", wrong);
      await expect(page.getByText("That code did not match. Enter the code your app shows now.")).toBeVisible();
    }
    await guessCode(page, "Authenticator app code", wrong);
    await expect(locked).toBeVisible();
    await guessCode(page, "Authenticator app code", (await totpAfter(totpUri, totpUsedAt)).code);
    await expect(locked).toBeVisible();

    await page.getByRole("link", { name: "Use a recovery code instead" }).click();
    await expect(page).toHaveURL(/\/auth\/verify\?factor=recovery-code$/);
    await confirmCode(page, "Recovery code", recoveryCodes[1] ?? "");
    await expect(page).toHaveURL(/\/account\/factors\?recovered=1&next=%2Faccount%2Fpasskeys$/);
    await expect(page.getByText("You signed in with a recovery code")).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue", exact: true })).toHaveAttribute("href", "/account/passkeys");

    const mailed = (type: string): Promise<Record<string, unknown>[]> =>
      awaitNotice(served, email, () => (securityNotices(served, email, type).length > 0 ? securityNotices(served, email, type) : undefined), type);
    expect(await mailed("factor-locked")).toEqual([{ type: "factor-locked", factorKind: "totp-app" }]);
    expect(await mailed("recovery-code-used")).toEqual([{ type: "recovery-code-used", factorKind: "recovery-code" }]);
    expect(await mailed("factor-guesses")).toEqual([{ type: "factor-guesses", factorKind: "totp-app", guesses: AUTH_FACTOR_GUESS_CEILING }]);

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await signIn(page, served, email, 3);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await expect(locked).toHaveCount(0);
    await confirmCode(page, "Authenticator app code", (await totpAfter(totpUri, totpUsedAt)).code);
    await expect(page).not.toHaveURL(/\/auth\//);
    await expect(signout).toHaveCount(1);
    expect(errors).toEqual([]);
  },
);

function unlockLinks(served: ServedWorker, email: string): string[] {
  return notices(served, email).flatMap((notice) => (notice.kind === "otp-unlock" && notice.url !== undefined ? [notice.url] : []));
}

function codesMailed(served: ServedWorker, email: string): number {
  return notices(served, email).filter((notice) => notice.kind === "otp").length;
}

test(
  "locks emailed codes on the first request at their ceiling, mails the unlock link in place of a code, and the link lets the owner sign in again",
  { tag: "@cross-engine" },
  async ({ page, served }) => {
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const email = `otp-lock-${Date.now()}@example.com`;
    const signout = page.locator("[data-ref='signout']");
    const { totpUri, totpUsedAt } = await enrollNewAccount(page, served, email);

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await requestCode(page, email);
    await emailedCode(served, email, 2);
    await seed(served, { email, otpFailedTotal: AUTH_OTP_GUESS_CEILING, otpCooldownLapsed: true });

    await requestCode(page, email);
    const url = await awaitNotice(served, email, () => unlockLinks(served, email)[0], "unlock link");
    expect({ path: new URL(url).pathname, token: new URL(url).searchParams.has("token"), codes: codesMailed(served, email) }).toEqual({
      path: "/auth/unlock",
      token: true,
      codes: 2,
    });

    await page.goto(`${new URL(url).pathname}${new URL(url).search}`);
    await page.getByRole("button", { name: "Unlock sign-in codes" }).click();
    await expect(page).toHaveURL(/\/auth\/signin\?unlocked=1$/);
    await expect(page.getByText("Sign-in codes unlocked")).toBeVisible();
    expect(
      await awaitNotice(
        served,
        email,
        () => (securityNotices(served, email, "locks-cleared").length > 0 ? securityNotices(served, email, "locks-cleared") : undefined),
        "locks-cleared",
      ),
    ).toEqual([{ type: "locks-cleared", factorKind: "email-otp" }]);

    // The locking request claimed the cooldown, and the unlock leaves it running.
    await seed(served, { email, otpCooldownLapsed: true });
    await signIn(page, served, email, 3);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await confirmCode(page, "Authenticator app code", (await totpAfter(totpUri, totpUsedAt)).code);
    await expect(page).not.toHaveURL(/\/auth\//);
    await expect(signout).toHaveCount(1);
    expect({ links: unlockLinks(served, email), errors }).toEqual({ links: [url], errors: [] });
  },
);

test(
  "signs in with an emailed code that was live when the count reached the ceiling, after a wrong one, mailing no unlock link",
  { tag: "@cross-engine" },
  async ({ page, served }) => {
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const email = `otp-live-${Date.now()}@example.com`;
    const signout = page.locator("[data-ref='signout']");
    const { totpUri, totpUsedAt } = await enrollNewAccount(page, served, email);

    await signout.click();
    await expect(page).toHaveURL(/\/auth\/signin$/);
    await requestCode(page, email);
    const sent = await emailedCode(served, email, 2);
    await seed(served, { email, otpFailedTotal: AUTH_OTP_GUESS_CEILING });

    await guessCode(page, "Emailed code", wrongCode(sent));
    await expect(page.getByText("That did not match. Ask for a new code and try again.")).toBeVisible();
    await confirmCode(page, "Emailed code", sent);
    await expect(page.getByText(TOTP_PROMPT)).toBeVisible();
    await confirmCode(page, "Authenticator app code", (await totpAfter(totpUri, totpUsedAt)).code);
    await expect(page).not.toHaveURL(/\/auth\//);
    await expect(signout).toHaveCount(1);
    expect({ links: unlockLinks(served, email), errors }).toEqual({ links: [], errors: [] });
  },
);
