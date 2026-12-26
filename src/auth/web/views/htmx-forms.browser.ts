import { expect, test } from "@playwright/test";
import type { Page, Request } from "@playwright/test";

import { jsx } from "../../../render/jsx/jsx-runtime";
import { render } from "../../../testing/render";
import { mount } from "../../../ui/client/browser.fixture";
import { TURNSTILE_SCRIPT_SRC } from "../../../ui/contracts/turnstile-contract";
import { Announcer } from "../../../ui/core/announcer";
import { createFakeAuthCredential, createFakeAuthIcon, createFakeAuthUser, createFakeAuthWebPaths } from "../web.fixture";
import { AdminUserEditView, AUTH_ADMIN_USER_EDIT_ID } from "./admin-user-edit";
import { ApprovalView, AUTH_APPROVAL_ID } from "./approval";
import { AUTH_EMAIL_CHANGE_ID, EmailChangeView } from "./email-change";
import { AUTH_PASSKEY_EDIT_ID, PasskeyEditView } from "./passkey-edit";
import { AUTH_PASSKEY_LIST_ID, PasskeyListView } from "./passkey-list";
import { AUTH_SIGNIN_ID, SigninView } from "./signin";
import { AUTH_TOTP_ID, TotpEnrollView } from "./totp-enroll";

declare global {
  interface Window {
    forgeHtmx: typeof import("../../../ui/client/htmx");
    forgeResume: typeof import("../../../ui/client/resume");
    htmxDone: Promise<void>;
    /** Recorder installed by the stand-in Cloudflare script. */
    authTurnstileCalls: { renders: number; executes: number; removes: number; callback: ((token: string) => void) | null };
  }
}

const EXPOSE = { expose: { forgeHtmx: "./ui/client/htmx" } };

const ORIGIN = "http://forge.test";

const fixedPaths = createFakeAuthWebPaths();

const TOKEN = "csrf-live-7";

const ANSWERED = "answered";

const fixedCredential = createFakeAuthCredential({ id: "c1", label: "Laptop" });

const target = createFakeAuthUser({ id: "u2", email: "grace@example.com", isAdmin: true });

const ENROLLED = { status: "enrolled", enrolledAt: 1 } as const;

const PASSKEY_MANDATORY = "Your account requires a passkey. Add another before you remove this one.";
const TOTP_MANDATORY = "Your account requires an authenticator app, so it can't be removed. Replace it instead.";

type Chrome = { readonly class?: string };

interface AuthHtmxForm {
  readonly name: string;
  readonly root: string;
  readonly method: "PATCH" | "POST";
  readonly path: string;
  readonly open?: string;
  readonly submit: string;
  readonly view: (chrome: Chrome) => unknown;
  readonly refusal: 409 | 422;
  readonly refused: (chrome: Chrome) => unknown;
}

const passkeyEdit = (chrome: Chrome, fieldError?: string) =>
  PasskeyEditView({
    credential: fixedCredential,
    renamePath: fixedPaths.account.passkeyRename({ id: fixedCredential.id }),
    cancelPath: fixedPaths.account.passkeys(),
    csrfToken: TOKEN,
    fieldError,
    icon: createFakeAuthIcon(),
    ...chrome,
  });

const passkeyList = (chrome: Chrome, refused = false) =>
  PasskeyListView({
    rows: [{ credential: fixedCredential, csrfToken: TOKEN }],
    mandatory: refused,
    paths: fixedPaths.account,
    enrollPath: fixedPaths.account.passkeyEnroll(),
    backupPrompt: false,
    error: refused ? PASSKEY_MANDATORY : undefined,
    icon: createFakeAuthIcon(),
    ...chrome,
  });

const adminEdit = (chrome: Chrome, outcome: "last-admin-demote" | null = null) =>
  AdminUserEditView({
    user: target,
    lastAdmin: false,
    self: false,
    outcome,
    paths: fixedPaths.admin,
    csrfToken: TOKEN,
    removeToken: TOKEN,
    icon: createFakeAuthIcon(),
    ...chrome,
  });

const totp = (chrome: Chrome, refused = false) =>
  TotpEnrollView({
    state: ENROLLED,
    enrollPath: fixedPaths.account.totpEnroll(),
    removePath: fixedPaths.account.totpRemove(),
    csrfToken: TOKEN,
    mandatory: refused,
    error: refused ? TOTP_MANDATORY : undefined,
    icon: createFakeAuthIcon(),
    ...chrome,
  });

const FORMS: readonly AuthHtmxForm[] = [
  {
    name: "passkey rename",
    root: AUTH_PASSKEY_EDIT_ID,
    method: "PATCH",
    path: "/account/passkeys/c1",
    submit: "[data-ref='credential-rename-submit']",
    view: (chrome) => passkeyEdit(chrome),
    refusal: 422,
    refused: (chrome) => passkeyEdit(chrome, "Use a shorter name for this passkey."),
  },
  {
    name: "admin update",
    root: AUTH_ADMIN_USER_EDIT_ID,
    method: "POST",
    path: "/admin/users/u2",
    submit: "[data-ref='admin-role-submit']",
    view: (chrome) => adminEdit(chrome),
    refusal: 409,
    refused: (chrome) => adminEdit(chrome, "last-admin-demote"),
  },
  {
    name: "passkey remove",
    root: AUTH_PASSKEY_LIST_ID,
    method: "POST",
    path: "/account/passkeys/c1/remove",
    submit: "[data-ref='credential-remove']",
    view: (chrome) => passkeyList(chrome),
    refusal: 409,
    refused: (chrome) => passkeyList(chrome, true),
  },
  {
    name: "TOTP remove",
    root: AUTH_TOTP_ID,
    method: "POST",
    path: "/account/totp/remove",
    submit: "[data-ref='totp-remove']",
    view: (chrome) => totp(chrome),
    refusal: 409,
    refused: (chrome) => totp(chrome, true),
  },
];

async function mountView(page: Page, view: unknown): Promise<void> {
  await mount(page, await render(jsx("main", { children: [view, Announcer({})] })), EXPOSE);
  await page.evaluate(() => window.forgeHtmx.htmx.process(document.body));
}

async function answer(
  page: Page,
  form: Pick<AuthHtmxForm, "method" | "path">,
  respond: { status: number; contentType?: string; body?: string; headers?: Record<string, string> },
): Promise<Request[]> {
  const seen: Request[] = [];
  await page.route(`${ORIGIN}${form.path}**`, async (route) => {
    if (route.request().method() !== form.method) return route.fallback();
    seen.push(route.request());
    await route.fulfill(respond);
  });
  return seen;
}

async function submitAndFinish(page: Page, submit: string): Promise<void> {
  await page.evaluate(() => {
    window.htmxDone = new Promise((resolve) => document.addEventListener("htmx:finally:request", () => resolve(), { once: true }));
  });
  await page.click(submit);
  await page.evaluate(() => window.htmxDone);
}

for (const form of FORMS) {
  test.describe(`auth htmx form — ${form.name}`, () => {
    for (const [status, answered] of [
      [200, form.view],
      [form.refusal, form.refused],
    ] as const) {
      test(`swaps the ${status} re-render over the view, leaving exactly one #${form.root}`, async ({ page }) => {
        await mountView(page, form.view({}));
        await answer(page, form, { status, contentType: "text/html", body: await render(answered({ class: ANSWERED })) });

        await submitAndFinish(page, form.submit);

        await expect(page.locator(`#${form.root}`)).toHaveCount(1);
        await expect(page.locator(`#${form.root}.${ANSWERED}`)).toHaveCount(1);
      });
    }

    test("leaves the card as it was on a text/plain 403", async ({ page }) => {
      await mountView(page, form.view({}));
      const before = await page.locator(`#${form.root}`).evaluate((card) => card.outerHTML);
      await answer(page, form, { status: 403, contentType: "text/plain", body: "Forbidden" });

      await submitAndFinish(page, form.submit);

      await expect(page.locator(`#${form.root}`)).toHaveCount(1);
      expect(await page.locator(`#${form.root}`).evaluate((card) => card.outerHTML)).toBe(before);
    });
  });
}

const REMOVES: readonly Pick<AuthHtmxForm, "name" | "method" | "path" | "open" | "submit" | "view">[] = [
  ...FORMS.filter((form) => form.path.endsWith("/remove")),
  {
    name: "admin remove",
    method: "POST",
    path: "/admin/users/u2/remove",
    open: "[data-ref='admin-delete-open']",
    submit: "[data-ref='admin-delete-submit']",
    view: (chrome) => adminEdit(chrome),
  },
];

test.describe("auth htmx remove — a urlencoded POST that passes the form Content-Type guard", () => {
  for (const form of REMOVES) {
    test(`${form.name} posts a urlencoded body carrying the token, with the token in x-csrf-token and none in the URL`, async ({ page }) => {
      await mountView(page, form.view({}));
      const seen = await answer(page, form, { status: 204 });
      if (form.open !== undefined) await page.click(form.open);

      await submitAndFinish(page, form.submit);

      expect(
        seen.map((request) => ({
          url: request.url(),
          type: request.headers()["content-type"],
          header: request.headers()["x-csrf-token"],
          field: new URLSearchParams(request.postData() ?? "").get("_csrf"),
        })),
      ).toEqual([{ url: `${ORIGIN}${form.path}`, type: "application/x-www-form-urlencoded;charset=UTF-8", header: TOKEN, field: TOKEN }]);
    });
  }
});

test.describe("auth htmx remove — a redirect answer", () => {
  test("admin remove answered with 204 and HX-Redirect navigates the page to the listing", async ({ page }) => {
    await mountView(page, adminEdit({}));
    await answer(page, { method: "POST", path: "/admin/users/u2/remove" }, { status: 204, headers: { "HX-Redirect": "/admin/users" } });
    await page.route(`${ORIGIN}/admin/users`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><h1 id='listing'>Users</h1>" }),
    );

    await page.click("[data-ref='admin-delete-open']");
    await page.click("[data-ref='admin-delete-submit']");

    await page.waitForURL(`${ORIGIN}/admin/users`);
    await expect(page.locator("#listing")).toHaveText("Users");
  });
});

const FAKE_TURNSTILE_SCRIPT = `
  window.authTurnstileCalls = { renders: 0, executes: 0, removes: 0, callback: null };
  window.turnstile = {
    render: function (el, params) {
      window.authTurnstileCalls.renders += 1;
      window.authTurnstileCalls.callback = params.callback;
      return "widget-" + window.authTurnstileCalls.renders;
    },
    execute: function () { window.authTurnstileCalls.executes += 1; },
    reset: function () {
      var input = document.querySelector("[name='cf-turnstile-response']");
      if (input) input.value = "";
    },
    remove: function () { window.authTurnstileCalls.removes += 1; },
  };
`;

const EXPOSE_SCOPED = { expose: { forgeHtmx: "./ui/client/htmx", forgeCoreClient: "./ui/core/client", forgeResume: "./ui/client/resume" } };

const SIGNIN_WIDGET = { siteKey: "site-key", action: "auth-signin" };

const signin = (fieldError?: string) =>
  SigninView({
    submitPath: fixedPaths.auth.signinSubmit(),
    signupPath: fixedPaths.auth.signup(),
    csrfToken: TOKEN,
    fieldError,
    turnstile: SIGNIN_WIDGET,
    icon: createFakeAuthIcon(),
  });

const completeChallenge = (page: Page, token: string, rootId = AUTH_SIGNIN_ID) =>
  page.evaluate(
    ({ value, root }) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = "cf-turnstile-response";
      input.value = value;
      document.querySelector(`#${root} [data-ref='turnstile']`)?.appendChild(input);
      window.authTurnstileCalls.callback?.(value);
    },
    { value: token, root: rootId },
  );

const challengeCounts = (page: Page) =>
  page.evaluate(() => {
    const { renders, executes, removes } = window.authTurnstileCalls;
    return { renders, executes, removes };
  });

test.describe("auth htmx form — sign-in under Turnstile", () => {
  async function mountGuarded(page: Page, respond: () => Promise<string>, status: number): Promise<string[]> {
    const posts: string[] = [];
    await page.route(
      (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
      (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_TURNSTILE_SCRIPT }),
    );
    await mount(page, await render(jsx("main", { children: [signin(), Announcer({})] })), EXPOSE_SCOPED);
    await page.route(`${ORIGIN}/auth/signin`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts.push(route.request().postData() ?? "");
      await route.fulfill({ status, contentType: "text/html", body: await respond() });
    });
    await page.evaluate(() => {
      window.forgeResume.resume();
      window.forgeHtmx.htmx.process(document.body);
    });
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls?.renders ?? 0)).toBe(1);
    return posts;
  }

  test("holds the press until the challenge issues a token, then posts the form once with it", async ({ page }) => {
    const posts = await mountGuarded(page, () => render(signin()), 200);
    await page.locator("#field-email").fill("ada@example.com");

    await page.locator(`#${AUTH_SIGNIN_ID} button[type='submit']`).click();
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls.executes)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page, "token-1");
    await expect.poll(() => posts.length).toBe(1);

    const body = new URLSearchParams(posts[0]);
    expect({ token: body.get("cf-turnstile-response"), email: body.get("email"), csrf: body.get("_csrf") }).toEqual({
      token: "token-1",
      email: "ada@example.com",
      csrf: TOKEN,
    });
  });

  test("swaps a refusal's card back in and remounts its widget, which holds the next press too", async ({ page }) => {
    const refusal = "Enter an email address in the form name@example.com.";
    const posts = await mountGuarded(page, () => render(signin(refusal)), 422);
    await page.locator("#field-email").fill("ada@example.com");
    await page.locator(`#${AUTH_SIGNIN_ID} button[type='submit']`).click();
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls.executes)).toBe(1);

    await completeChallenge(page, "token-1");
    await expect(page.locator(`#${AUTH_SIGNIN_ID} #field-email-error`)).toHaveText(refusal);
    await expect(page.locator(`#${AUTH_SIGNIN_ID}`)).toHaveCount(1);
    await expect.poll(() => challengeCounts(page)).toEqual({ renders: 2, executes: 1, removes: 1 });

    await page.locator("#field-email").fill("ada@example.com");
    await page.locator(`#${AUTH_SIGNIN_ID} button[type='submit']`).click();
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls.executes)).toBe(2);
    expect(posts).toHaveLength(1);
  });
});

const emailChange = (fieldError?: string) =>
  EmailChangeView({
    currentEmail: "ada@example.com",
    submitPath: fixedPaths.account.emailChangeSubmit(),
    accountPath: fixedPaths.account.passkeys(),
    csrfToken: TOKEN,
    fieldError,
    turnstile: { siteKey: "site-key", action: "auth-email-change" },
    icon: createFakeAuthIcon(),
  });

test.describe("auth htmx form — email change under Turnstile", () => {
  test("holds the press until the challenge issues a token, then swaps the 422 re-render over the card", async ({ page }) => {
    const refusal = "The security check did not pass. Try again.";
    const posts: string[] = [];
    await page.route(
      (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
      (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_TURNSTILE_SCRIPT }),
    );
    await mount(page, await render(jsx("main", { children: [emailChange(), Announcer({})] })), EXPOSE_SCOPED);
    await page.route(`${ORIGIN}${fixedPaths.account.emailChangeSubmit()}`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts.push(route.request().postData() ?? "");
      await route.fulfill({ status: 422, contentType: "text/html", body: await render(emailChange(refusal)) });
    });
    await page.evaluate(() => {
      window.forgeResume.resume();
      window.forgeHtmx.htmx.process(document.body);
    });
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls?.renders ?? 0)).toBe(1);
    await page.locator("#field-email").fill("new@example.com");

    await page.locator(`#${AUTH_EMAIL_CHANGE_ID} button[type='submit']`).click();
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls.executes)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page, "token-1", AUTH_EMAIL_CHANGE_ID);
    await expect(page.locator(`#${AUTH_EMAIL_CHANGE_ID} #field-email-error`)).toHaveText(refusal);
    await expect(page.locator(`#${AUTH_EMAIL_CHANGE_ID}`)).toHaveCount(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
  });
});

const APPROVAL_PATH = "/approve";

const approval = (fieldError?: string) =>
  ApprovalView({
    submitPath: APPROVAL_PATH,
    csrfToken: TOKEN,
    fieldError,
    turnstile: { siteKey: "site-key", action: "approval" },
    icon: createFakeAuthIcon(),
  });

test.describe("auth htmx form — administrator approval under Turnstile", () => {
  test("holds the press until the challenge issues a token, then swaps the 422 re-render over the card", async ({ page }) => {
    const refusal = "That approval did not go through. Try again.";
    const posts: string[] = [];
    await page.route(
      (url) => url.href.startsWith(TURNSTILE_SCRIPT_SRC),
      (route) => route.fulfill({ contentType: "application/javascript", body: FAKE_TURNSTILE_SCRIPT }),
    );
    await mount(page, await render(jsx("main", { children: [approval(), Announcer({})] })), EXPOSE_SCOPED);
    await page.route(`${ORIGIN}${APPROVAL_PATH}`, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts.push(route.request().postData() ?? "");
      await route.fulfill({ status: 422, contentType: "text/html", body: await render(approval(refusal)) });
    });
    await page.evaluate(() => {
      window.forgeResume.resume();
      window.forgeHtmx.htmx.process(document.body);
    });
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls?.renders ?? 0)).toBe(1);
    await page.locator("#field-code").fill("not-the-code");

    await page.locator(`#${AUTH_APPROVAL_ID} button[type='submit']`).click();
    await expect.poll(() => page.evaluate(() => window.authTurnstileCalls.executes)).toBe(1);
    expect(posts).toEqual([]);

    await completeChallenge(page, "token-1", AUTH_APPROVAL_ID);
    await expect(page.locator(`#${AUTH_APPROVAL_ID} #field-code-error`)).toHaveText(refusal);
    await expect(page.locator(`#${AUTH_APPROVAL_ID}`)).toHaveCount(1);
    expect(new URLSearchParams(posts[0]).get("cf-turnstile-response")).toBe("token-1");
  });
});
