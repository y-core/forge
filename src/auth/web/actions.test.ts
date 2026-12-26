import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from "bun:test";

import type { Middleware, RequestHandler } from "@remix-run/fetch-router";
import { createSession } from "@remix-run/session";
import type { Session } from "@remix-run/session";
import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { refuseHookCtx } from "../../context/refusal";
import { getAppContext } from "../../context/types";
import type { AppContext, Refusal, RefuseHook } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { hotpCode } from "../../crypto/primitives/hotp";
import { createCsrfToken, createCsrfMintStage, csrfMinterCtx } from "../../form/csrf";
import { csrfFieldCtx } from "../../form/csrf-context";
import { lostFormRequest } from "../../form/lost-body.fixture";
import { parseFormData } from "../../form/parse-form-data";
import { TURNSTILE_TEST_KEYS } from "../../form/turnstile-keys.dev";
import type { CsrfFailure, CsrfPolicyOptions } from "../../form/types";
import { requestLog } from "../../logging/request-logger";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { createSecurityHeaders } from "../../security/headers";
import { cfHeadersTrustedCtx } from "../../security/request-id";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { createFakeExecutionContext, createTestContext, nullLogger } from "../../testing/context";
import { mapHandler } from "../../testing/route";
import type { TestAction } from "../../testing/types";
import { AUTH_OTP_MAX_ATTEMPTS, AUTH_SESSION_MAX_MS } from "../config";
import { AuthStoreError } from "../errors";
import { createEmailOtpFactor } from "../factors/email-otp";
import { createFakeChallengeStore } from "../factors/factors.fixture";
import { createPasskeyFactor } from "../factors/passkey";
import { createRecoveryCodeFactor } from "../factors/recovery-code";
import { createFactorRegistry } from "../factors/registry";
import { createTotpAppFactor } from "../factors/totp-app";
import { sealTotpSecret } from "../factors/totp-secret";
import type {
  AuthFactorResolution,
  AuthSecondFactorKind,
  AuthSecondFactorRequirement,
  AuthSecondFactorService,
  RecoveryCodeFactorService,
} from "../factors/types";
import type { AuthFactorCaller, AuthFactorReason, TotpAppEnrollment, TotpAppFactorService, TotpReplaceableFactorService } from "../factors/types";
import { createEmailChangeFlow } from "../flows/email-change";
import { createSigninFlow } from "../flows/signin";
import type { AuthSigninFlow } from "../flows/types";
import { importAuthKeyRing } from "../keys/ring";
import { createPasskeyKeyPair, createFakePasskeyRegistration } from "../passkey/passkey.fixture";
import type { PasskeyKeyPair } from "../passkey/passkey.fixture";
import { createOtpStateStore } from "../stores/otp-state";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthSqlite } from "../stores/schema.fixture";
import type {
  AdminUserOutcome,
  AdminUserStore,
  AdminUserWrite,
  AuthChallenge,
  AuthCredential,
  AuthFactor,
  AuthFactorKind,
  AuthMessage,
  AuthSessionStore,
  AuthStoreResult,
  AuthUser,
  CredentialStore,
  FactorStore,
  OtpState,
  OtpStateStore,
  UserStore,
} from "../types";
import {
  createAuthCsrfRecovery,
  createAdminElevateActions,
  createAdminUserActions,
  createEmailChangeActions,
  createEmailChangeConfirmActions,
  createPasskeyAccountEnrollActions,
  createPasskeyEnrollActions,
  createPasskeyManageActions,
  createPasskeyStepUpActions,
  createRecoveryCodeActions,
  createSessionActions,
  AUTH_CEREMONY_MAX_BYTES,
  AUTH_FORM_MAX_BYTES,
  createSigninActions,
  createSignoutActions,
  createSignupActions,
  createTotpEnrollActions,
  createTotpManageActions,
  createUnlockActions,
  createVerifyActions,
} from "./actions";
import { APPROVAL_TURNSTILE_ACTION } from "./approval";
import { requireApproval, requireAuth, requireFreshStepUp, requirePendingEnrollment, resolveAuth } from "./guards";
import {
  AUTH_PENDING_SIGNIN_SESSION_KEY,
  AUTH_SESSION_TOKEN_KEY,
  authCtx,
  establishAuthSession,
  markAuthStepUp,
  NO_SESSION,
  resolveAuthIdentity,
} from "./identity";
import { loadAdminUserEdit } from "./loaders";
import { AUTH_TURNSTILE_ACTIONS } from "./options";
import { AUTH_NOTICE_SESSION_KEY, listAuthEnrollmentPaths, createAuthPaths } from "./paths";
import { AUTH_TOTP_SETUP_RESTARTED } from "./resolve";
import { defineAuthRoutes } from "./routes";
import type { AuthAdminGuardOptions, AuthIdentity, AuthRequestServices, AuthTurnstileOptions, AuthWebOptions } from "./types";
import type { AuthConsoleOptions, AuthJourneyOptions } from "./types";
import { AUTH_ADMIN_USER_EDIT_ID } from "./views/admin-user-edit";
import {
  admitAuthIdentity,
  approvedSession,
  attrOf,
  attrsOf,
  demoteAuthIdentity,
  elementOf,
  elementsOf,
  HOSTILE_TEXT,
  createFakeAdminGuardChain,
  createFakeAdminUserStore,
  createFakeApproval,
  createFakeAuthCredential,
  createFakeAuthCredentialStore,
  createFakeAuthEmailChangeFlow,
  createFakeOtpUnlockFlow,
  createFakeAuthServices,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthSigninFlow,
  createFakeAuthSignupFlow,
  createFakeAuthUser,
  createFakeAuthConsole,
  createFakeAuthUserStore,
  FAKE_TURNSTILE,
  FAKE_TURNSTILE_KEYS,
  createFakeAuthSiteverify,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  createFakeFactorService,
  createFakeFactorStore,
  createFakeRecoveryCodeStore,
  createFakeSecurityNotices,
  createFakeRecoveryCodeService,
  createFakeSecondFactorOffering,
  fakeSessionCookie,
  restoreAuthSiteverify,
  signedInSession,
  SOLVED_TURNSTILE_FIELD,
  solvedTurnstile,
  recoveryCodesOf,
  tagOf,
  textOf,
  totpSecretOf,
} from "./web.fixture";

afterEach(restoreAuthSiteverify);

interface Seed {
  readonly userId?: string;
  readonly email?: string;
  readonly admin?: boolean;
  readonly pendingEmail?: string;
  readonly stepUpWrites?: number[];
  readonly stepUpAt?: number;
  readonly stepUpAfter?: unknown[];
  readonly signedInAt?: number;
  readonly fresh?: boolean;
  readonly flashed?: unknown[];
}

const SEEDED_SESSION_ID = "0190f3a0-0000-7000-8000-000000000001";

const signedIn = createFakeAuthUser({ id: "u9", email: "grace@example.com" });

const actionStepUpLog: number[] = [];
const actionRows = createFakeAuthSessionStore([signedIn]);

const actionSessions: typeof actionRows = {
  ...actionRows,
  rotate: (replaces, tokenHash, stepUp) => {
    if (stepUp !== undefined) actionStepUpLog.push(stepUp.at);
    return actionRows.rotate(replaces, tokenHash, stepUp);
  },
};

async function actionRowStepUp(token: unknown): Promise<number | null> {
  if (typeof token !== "string") return null;
  return actionSessions.rows.get(bytesToHex(await sha256(token)))?.stepUpAt ?? null;
}

function seededRequireAuth(now: () => number): Middleware {
  return requireAuth({
    services: createFakeAuthServicesResolver({ sessions: actionSessions }),
    signinPath: "/auth/signin",
    factors: () => ({ resolve: async () => ok({ status: "satisfied" as const }) }),
    stepUpPath: "/auth/verify",
    now,
  });
}

function withFreshWindow(app: Forge, now: () => number = Date.now): Forge {
  app.use("*", seededRequireAuth(now), requireFreshStepUp({ stepUpPath: "/auth/verify", now }));
  return app;
}

const freshlySteppedUp = requireFreshStepUp({ stepUpPath: "/auth/verify" });

function actionApp(seed: Seed = {}): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", async (context, next) => {
    const session = sessionCtx.get(context);
    let identity: AuthIdentity | undefined;
    if (seed.userId !== undefined) {
      const now = seed.signedInAt ?? Date.now();
      await establishAuthSession(session, actionSessions, seed.userId, now, now, { kind: "email-otp" });
      if (seed.stepUpAt !== undefined) await markAuthStepUp(session, actionSessions, seed.stepUpAt, seed.stepUpAt, "email-otp");
      identity = {
        userId: seed.userId,
        email: seed.email ?? signedIn.email,
        isAdmin: seed.admin === true,
        sessionId: SEEDED_SESSION_ID,
        stepUpAt: seed.stepUpAt ?? (seed.fresh === true ? Date.now() : null),
        stepUpKind: seed.stepUpAt === undefined && seed.fresh !== true ? null : "email-otp",
      };
    }
    if (seed.pendingEmail !== undefined) session.set(AUTH_PENDING_SIGNIN_SESSION_KEY, seed.pendingEmail);
    const seeded = actionStepUpLog.length;
    csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
    csrfFieldCtx.set(context, "_csrf");
    const admitted = seed.fresh === true ? async () => freshlySteppedUp(context, next) : next;
    const response = await (identity === undefined ? next() : admitAuthIdentity(context, identity, admitted));
    seed.stepUpWrites?.push(...actionStepUpLog.slice(seeded));
    seed.stepUpAfter?.push(await actionRowStepUp(session.get(AUTH_SESSION_TOKEN_KEY)));
    seed.flashed?.push(session.destroyed ? undefined : (session.data[1] as Record<string, unknown>)[AUTH_NOTICE_SESSION_KEY]);
    return response;
  });
  return app;
}

function mounted(app: Forge, method: "POST" | "PATCH" | "DELETE", pattern: string, action: TestAction): Forge {
  mapHandler(app, method, pattern, action);
  return app;
}

function demotedBehindAdminChain(app: Forge, onRefuse: AuthAdminGuardOptions["onRefuse"]): Forge {
  app.use("*", ...createFakeAdminGuardChain(onRefuse), demoteAuthIdentity);
  return app;
}

function approved(app: Forge): Forge {
  app.use("*", approvedSession(), requireApproval(createFakeApproval()));
  return app;
}

function formBody(fields: Record<string, string>, method = "POST"): RequestInit {
  return { method, body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } };
}

function solvedBody(action: string, fields: Record<string, string>, method = "POST"): RequestInit {
  createFakeAuthSiteverify(solvedTurnstile(action));
  return formBody({ ...fields, ...SOLVED_TURNSTILE_FIELD }, method);
}

function postingOptions(overrides: Partial<AuthWebOptions> = {}): AuthWebOptions {
  return createFakeAuthWebOptions({ turnstile: FAKE_TURNSTILE, ...overrides });
}

function jsonBody(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } };
}

const HX_REQUEST = { "HX-Request": "true" };

function refusalIn(body: string): string {
  if (body.startsWith("{")) return (JSON.parse(body) as { error?: string }).error ?? "";
  const unsummarized = body.replace(elementOf(body, "div", 'data-ref="auth-error-summary"'), "");
  return textOf(unsummarized, "div", 'data-slot="alert-description"') || textOf(unsummarized, "p", 'data-slot="field-error"') || body;
}

async function adminRefusalOf(res: Response): Promise<{ status: number; reason: string }> {
  const body = await res.text();
  return { status: res.status, reason: textOf(body, "div", 'data-slot="alert-description"') || body };
}

const SELF_REFUSAL = "That would have locked you out of your own account, so nothing was changed.";

const GONE_REFUSAL = "That account no longer exists, so nothing was changed.";

function optionsWith(overrides: Partial<AuthRequestServices>): AuthWebOptions {
  const services = createFakeAuthServices({ sessions: actionSessions, ...overrides });
  return postingOptions({ resolveServices: () => services });
}

describe("createUnlockActions", () => {
  const NOW = 20_000_000;
  const TOKEN = "dW5sb2NrLXRva2Vu";

  async function unlockWith(
    confirm: AuthRequestServices["otpUnlock"]["confirm"],
    body: Record<string, string> = { token: TOKEN },
    users = [signedIn],
  ) {
    const notices = createFakeSecurityNotices();
    const confirmed: string[] = [];
    const services = createFakeAuthServices({
      sessions: actionSessions,
      notices,
      users: createFakeAuthUserStore(users),
      otpUnlock: createFakeOtpUnlockFlow({ confirm: async (token, at) => (confirmed.push(token), confirm(token, at)) }),
    });
    const options = postingOptions({ resolveServices: () => services, now: () => NOW });
    const app = mounted(actionApp(), "POST", "/auth/unlock", createUnlockActions(options).unlockSubmit);
    const res = await app.request("/auth/unlock", formBody(body));
    const html = await res.text();
    return {
      status: res.status,
      location: res.headers.get("location"),
      refused: elementsOf(html, "div", 'data-ref="unlock-refused"').length,
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      confirmed,
      sent: notices.sent,
    };
  }

  it("spends the posted link, lands on sign-in saying codes may be asked for again, and tells the holder the lock was cleared, once", async () => {
    expect(await unlockWith(async () => ok({ userId: signedIn.id }))).toEqual({
      status: 303,
      location: "/auth/signin?unlocked=1",
      refused: 0,
      forms: 0,
      confirmed: [TOKEN],
      sent: [{ to: signedIn.email, notice: { type: "locks-cleared", factorKind: "email-otp", at: NOW } }],
    });
  });

  for (const reason of ["consumed", "stale", "expired", "unrecognized"] as const) {
    it(`re-renders the refusal at 422, with no form and no notice, for a link refused as ${reason}`, async () => {
      expect(await unlockWith(async () => err(reason))).toEqual({
        status: 422,
        location: null,
        refused: 1,
        forms: 0,
        confirmed: [TOKEN],
        sent: [],
      });
    });
  }

  it("answers 503 and tells nobody where the stores behind the link are down", async () => {
    expect(await unlockWith(async () => err("unavailable" as const))).toEqual({
      status: 503,
      location: null,
      refused: 0,
      forms: 0,
      confirmed: [TOKEN],
      sent: [],
    });
  });

  it("refuses a body that is no token at the schema, spending nothing", async () => {
    const refusals = [
      await unlockWith(async () => ok({ userId: signedIn.id }), { token: "not a token!" }),
      await unlockWith(async () => ok({ userId: signedIn.id }), { token: TOKEN, extra: "1" }),
      await unlockWith(async () => ok({ userId: signedIn.id }), { token: "a".repeat(513) }),
    ];
    expect(refusals.map(({ status, refused, confirmed, sent }) => ({ status, refused, confirmed, sent }))).toEqual(
      refusals.map(() => ({ status: 422, refused: 1, confirmed: [], sent: [] })),
    );
  });

  it("still lands on sign-in when the cleared account's address cannot be read, telling nobody", async () => {
    expect(await unlockWith(async () => ok({ userId: "someone-gone" }))).toEqual({
      status: 303,
      location: "/auth/signin?unlocked=1",
      refused: 0,
      forms: 0,
      confirmed: [TOKEN],
      sent: [],
    });
  });
});

describe("createEmailChangeConfirmActions", () => {
  const NOW = 20_000_000;
  const TOKEN = "ZW1haWwtY2hhbmdlLXRva2Vu";

  async function confirmWith(confirm: AuthRequestServices["emailChange"]["confirm"], body: Record<string, string> = { token: TOKEN }) {
    const confirmed: [string, number][] = [];
    const emailChange = createFakeAuthEmailChangeFlow({
      inspect: async () => {
        throw new Error("the POST read the link instead of answering it");
      },
      confirm: async (token, at) => (confirmed.push([token, at]), confirm(token, at)),
    });
    const options = optionsWith({ emailChange });
    const app = mounted(
      actionApp(),
      "POST",
      "/account/email-change/confirm",
      createEmailChangeConfirmActions({ ...options, now: () => NOW }).submit,
    );
    const res = await app.request("/account/email-change/confirm", formBody(body));
    const html = await res.text();
    return {
      status: res.status,
      answer: attrsOf(html, 'data-slot="alert"')["data-ref"] ?? null,
      title: textOf(html, "div", 'data-slot="alert-title"'),
      description: textOf(html, "div", 'data-slot="alert-description"'),
      forms: elementsOf(html, "form", 'data-slot="form"').length,
      wayOff: attrOf(html, 'data-slot="link"', "href"),
      confirmed,
    };
  }

  it("answers an approve link with the second link's address, spending the posted token now, with the account as the way off", async () => {
    const answer = await confirmWith(async () => ok({ status: "forwarded", sentTo: "new@example.com", expiresAt: NOW + 3_600_000 }));
    expect(answer).toEqual({
      status: 200,
      answer: "email-change-forwarded",
      title: "One step left",
      description: "We sent a link to new@example.com. Your address changes only once you open it there.",
      forms: 0,
      wayOff: "/account",
      confirmed: [[TOKEN, NOW]],
    });
  });

  it("answers a move link with the address the account now signs in with, and the way back to sign-in", async () => {
    const user = createFakeAuthUser({ id: "u9", email: "new@example.com" });
    expect(await confirmWith(async () => ok({ status: "moved", user }))).toEqual({
      status: 200,
      answer: "email-change-moved",
      title: "Address changed",
      description: "You now sign in with new@example.com. Every session was signed out, so sign in again.",
      forms: 0,
      wayOff: "/auth/signin",
      confirmed: [[TOKEN, NOW]],
    });
  });

  for (const reason of ["consumed", "expired", "unrecognized", "deactivated"] as const) {
    it(`refuses a link the flow answers as ${reason} at 422, as unusable and with no form`, async () => {
      expect(await confirmWith(async () => err(reason))).toEqual({
        status: 422,
        answer: "email-change-refused",
        title: "This link can&#39;t be used",
        description: "It has expired or was already used. Ask for the change again from your account.",
        forms: 0,
        wayOff: "/auth/signin",
        confirmed: [[TOKEN, NOW]],
      });
    });
  }

  it("refuses a stale link at 422 as replaced, pointing at the latest email", async () => {
    expect(await confirmWith(async () => err("stale" as const))).toEqual({
      status: 422,
      answer: "email-change-refused",
      title: "This link was replaced",
      description: "A newer request replaced it. Use the link in the latest email we sent.",
      forms: 0,
      wayOff: "/auth/signin",
      confirmed: [[TOKEN, NOW]],
    });
  });

  it("answers 503 where the stores behind the link are down", async () => {
    const emailChange = createFakeAuthEmailChangeFlow({ confirm: async () => err("unavailable" as const) });
    const app = mounted(actionApp(), "POST", "/account/email-change/confirm", createEmailChangeConfirmActions(optionsWith({ emailChange })).submit);
    const res = await app.request("/account/email-change/confirm", formBody({ token: TOKEN }));
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 503, body: "Service Unavailable" });
  });

  it("refuses a body that is no token at the schema as unusable, spending nothing", async () => {
    const answered = async () => ok({ status: "forwarded" as const, sentTo: "new@example.com", expiresAt: NOW });
    const refusals = [
      await confirmWith(answered, { token: "not a token!" }),
      await confirmWith(answered, { token: TOKEN, extra: "1" }),
      await confirmWith(answered, { token: "a".repeat(4_097) }),
    ];
    expect(refusals.map(({ status, answer, title, forms, confirmed }) => ({ status, answer, title, forms, confirmed }))).toEqual(
      refusals.map(() => ({ status: 422, answer: "email-change-refused", title: "This link can&#39;t be used", forms: 0, confirmed: [] })),
    );
  });
});

describe("createSigninActions", () => {
  it("redirects to the verification page once the challenge is asked for", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "ada@example.com" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("re-renders the page at 422 for an address the schema refuses", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "not-an-address" }));
    expect(res.status).toBe(422);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("keeps the refused address in the field of the 422 re-render, so the visitor can correct it", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "ada@example" }));
    expect(res.status).toBe(422);
    expect(attrOf(await res.text(), 'id="field-email"', "value")).toBe("ada@example");
  });

  for (const [kind, name] of [
    ["another form's field", "role"],
    ["an inherited name", "__proto__"],
    ["an inherited method", "constructor"],
  ] as const) {
    it(`refuses ${kind} sent as an undeclared field at 422 with the generic copy, not a message looked up by its name`, async () => {
      const options = postingOptions();
      const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

      const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "ada@example.com", [name]: "x" }));
      expect(res.status).toBe(422);
      const html = await res.text();
      expect(elementsOf(html, "p", 'data-slot="field-error"')).toEqual([
        '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-email-error">We could not read that. Check the form and try again.</p>',
      ]);
    });
  }

  it("accepts the body a browser posts, CSRF field and all", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { _csrf: "csrf-for:/auth/signin", email: "ada@example.com" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("rethrows a body-cap conflict rather than turning it into a field refusal", async () => {
    const options = postingOptions();
    const app = actionApp();
    app.use("*", async (c, next) => {
      await parseFormData(c, { maxBytes: 4 }).catch(() => {});
      return next();
    });
    mounted(app, "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "ada@example.com" }));
    expect(res.status).toBe(500);
  });

  it("answers an oversize body at 413, re-rendering the form, which is the visitor's to fix", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signin", createSigninActions(options).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: `${"x".repeat(AUTH_FORM_MAX_BYTES)}@example.com` }));
    expect({ status: res.status, error: textOf(await res.text(), "p", 'id="field-email-error"') }).toEqual({
      status: 413,
      error: "That form was too large to read. Try again.",
    });
  });

  it("holds the body to the auth cap when an earlier parse admitted it under a larger one", async () => {
    const requested: string[] = [];
    const signin = createFakeAuthSigninFlow({
      request: (email, at) => {
        requested.push(email);
        return { kind: "email-otp", expiresAt: at };
      },
    });
    const app = actionApp();
    app.use("*", async (c, next) => {
      await parseFormData(c, { maxBytes: 1 << 20 });
      return next();
    });
    mounted(
      app,
      "POST",
      "/auth/signin",
      createSigninActions(postingOptions({ resolveServices: () => createFakeAuthServices({ signin }) })).signinSubmit,
    );

    const oversize = await app.request(
      "/auth/signin",
      solvedBody("auth-signin", { email: "ada@example.com", padding: "x".repeat(AUTH_FORM_MAX_BYTES) }),
    );
    const normal = await app.request("/auth/signin", solvedBody("auth-signin", { email: "grace@example.com" }));
    expect({ oversize: oversize.status, normal: normal.status, requested }).toEqual({
      oversize: 413,
      normal: 303,
      requested: ["grace@example.com"],
    });
  });

  it("fails the request with the shared no-session message when no session middleware ran, rather than starting a sign-in", async () => {
    const app = new Forge(nullLogger);
    app.setOnError((error) => new Response(error.message, { status: 500 }));
    mounted(app, "POST", "/auth/signin", createSigninActions(postingOptions()).signinSubmit);

    const res = await app.request("/auth/signin", solvedBody("auth-signin", { email: "ada@example.com" }));
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 500, body: NO_SESSION });
  });
});

describe("createSignupActions", () => {
  it("accepts the body a browser posts — the CSRF field is dropped and nothing else is injected", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signup", createSignupActions(options).signupSubmit);

    const res = await app.request("/auth/signup", solvedBody("auth-signup", { _csrf: "csrf-for:/auth/signup", email: "ada@example.com" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("still refuses a body carrying a field the schema never declared", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signup", createSignupActions(options).signupSubmit);

    const res = await app.request(
      "/auth/signup",
      solvedBody("auth-signup", { _csrf: "csrf-for:/auth/signup", email: "ada@example.com", stray: "" }),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("holds the posted address on the session for the verification page, and none in the redirect", async () => {
    const pending: unknown[] = [];
    const app = actionApp();
    app.use("*", async (context, next) => {
      const response = await next();
      pending.push(sessionCtx.get(context).get(AUTH_PENDING_SIGNIN_SESSION_KEY) ?? null);
      return response;
    });
    mounted(app, "POST", "/auth/signup", createSignupActions(postingOptions()).signupSubmit);

    const res = await app.request("/auth/signup", solvedBody("auth-signup", { email: "ada@example.com" }));
    expect({ status: res.status, location: res.headers.get("location"), pending }).toEqual({
      status: 303,
      location: "/auth/verify",
      pending: ["ada@example.com"],
    });
  });

  it("answers a new address and a known one alike, with the same redirect", async () => {
    const options = postingOptions();
    const app = mounted(actionApp(), "POST", "/auth/signup", createSignupActions(options).signupSubmit);

    for (const email of ["ada@example.com", "nobody@example.com"]) {
      const res = await app.request("/auth/signup", solvedBody("auth-signup", { email }));
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/auth/verify");
    }
  });
});

describe("createVerifyActions on the second half of a sign-in", () => {
  function completing(resolution: Parameters<typeof ok>[0]): AuthWebOptions {
    return optionsWith({
      signin: createFakeAuthSigninFlow({
        complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: resolution as never }),
      }),
    });
  }

  it("redirects an owed enrollment to the enrollment page rather than refusing the sign-in", async () => {
    const options = completing({ status: "enrollment-required", kinds: ["passkey"], stepUpKinds: [] });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/enroll/passkey");
  });

  it("carries the return-to onto the enrollment page an owed enrollment redirects to", async () => {
    const options = completing({ status: "enrollment-required", kinds: ["passkey"], stepUpKinds: [] });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify?next=%2Faccount%2Ftotp", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/enroll/passkey?next=%2Faccount%2Ftotp");
  });

  it("redirects an owed step-up back to the verification page", async () => {
    const options = completing({ status: "step-up-required", kinds: ["totp-app"] });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("parses the code at the width the presented factor asks for, not at a constant", async () => {
    const wide = { ...createFakeFactorService("email-otp"), codeDigits: 8 };
    const options = optionsWith({
      signin: createFakeAuthSigninFlow({
        complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" } }),
      }),
      factors: createFactorRegistry(createFakeFactorStore([]), { primary: wide }),
    });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    expect((await app.request("/auth/verify", solvedBody("auth-verify", { code: "12345678" }))).status).toBe(303);
    expect((await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }))).status).toBe(422);
  });

  it("redirects a settled sign-in to the same-origin return-to the request carried", async () => {
    const options = completing({ status: "satisfied" });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify?next=%2Faccount%2Ftotp", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/totp");
  });

  it("sends a request with no started sign-in back to the sign-in page", async () => {
    const options = completing({ status: "satisfied" });
    const app = mounted(actionApp(), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  const emailNotices = [
    ["unrecognized", "That did not match. Ask for a new code and try again."],
    ["too-many-attempts", "Too many attempts. Wait a while before asking for another code."],
  ] as const;

  for (const [reason, notice] of emailNotices) {
    it(`answers an emailed code refused as ${reason} by pointing at a new code`, async () => {
      const options = optionsWith({ signin: createFakeAuthSigninFlow({ complete: async () => err(reason) }) });
      const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

      const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      expect({ status: res.status, notice: textOf(await res.text(), "div", 'data-slot="alert-description"') }).toEqual({ status: 422, notice });
    });
  }

  describe("a primary-path code whose attempt budget is spent", () => {
    const member = createFakeAuthUser({ id: "u9", email: "grace@example.com", emailKey: "grace@example.com" });

    async function answer(reason: AuthFactorReason, checked: string[] = []) {
      const keys = await importAuthKeyRing(["5c1f0e2a9b7d4c3e8f6a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6a"]);
      const primary = { ...createFakeFactorService("email-otp"), verifyChallenge: async (userId: string) => (checked.push(userId), err(reason)) };
      const users = createFakeAuthUserStore([member]);
      const factors = createFactorRegistry(createFakeFactorStore([]), { primary });
      const state: OtpStateStore = {
        issue: async () => ok({ status: "issued" as const }),
        countAttempt: async () => ok({ state: null, ceilingReached: false }),
        read: async () => ok(null),
        discard: async () => ok(),
        clear: async () => ok(null),
        unlock: async () => ok(false),
      };
      const signin = createSigninFlow({ keys, users, state, factors, defer: () => undefined });
      const options = optionsWith({ users, factors, signin });
      const app = mounted(actionApp({ pendingEmail: member.email }), "POST", "/auth/verify", createVerifyActions(options).submit);

      const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      return { status: res.status, retryAfter: res.headers.get("retry-after"), body: await res.text() };
    }

    it("answers a member's code that did not match at 422 with the did-not-match notice and no Retry-After", async () => {
      const checked: string[] = [];
      const unrecognized = await answer("unrecognized", checked);
      expect({
        checked,
        status: unrecognized.status,
        retryAfter: unrecognized.retryAfter,
        notice: textOf(unrecognized.body, "div", 'data-slot="alert-description"'),
      }).toEqual({ checked: ["u9"], status: 422, retryAfter: null, notice: "That did not match. Ask for a new code and try again." });
    });

    for (const reason of ["too-many-attempts", "too-soon"] as const) {
      it(`answers a member's ${reason} with exactly what a code that did not match answers, so the status reveals no membership`, async () => {
        const checked: string[] = [];
        const throttled = await answer(reason, checked);
        expect({ checked, answer: throttled }).toEqual({ checked: ["u9"], answer: await answer("unrecognized") });
      });
    }
  });

  it("re-renders at 422 for a code the schema refuses, without reaching the flow", async () => {
    const options = completing({ status: "satisfied" });
    const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "12" }));
    expect(res.status).toBe(422);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("createVerifyActions on a step-up", () => {
  const stepUpServices: Partial<AuthRequestServices> = {
    users: createFakeAuthUserStore([signedIn]),
    factors: createFactorRegistry(createFakeFactorStore(["totp-app", "recovery-code"]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
    }),
  };

  it("sends a signed-in session owing an enrollment to the first owed kind's page, rather than asking for a code", async () => {
    const landing = async (mandatory: readonly AuthSecondFactorKind[]) => {
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: createFakeFactorRegistry(["passkey", "totp-app"], mandatory),
      });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      return { status: res.status, location: res.headers.get("location") };
    };
    expect({ app: await landing(["totp-app"]), both: await landing(["passkey", "totp-app"]) }).toEqual({
      app: { status: 303, location: "/auth/enroll/totp" },
      both: { status: 303, location: "/auth/enroll/passkey" },
    });
  });

  it("marks the step-up and redirects, and marks it nowhere else", async () => {
    const stepUpWrites: number[] = [];
    const options = optionsWith({
      ...stepUpServices,
      signin: createFakeAuthSigninFlow({ stepUp: async () => ok({ kind: "totp-app" as const, userId: "u9", verifiedAt: 1_000 }) }),
    });
    const app = mounted(actionApp({ userId: "u9", stepUpWrites }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/passkeys");
    expect(stepUpWrites).toEqual([1_000]);
  });

  it("leaves the step-up unmarked when the code is refused", async () => {
    const stepUpWrites: number[] = [];
    const options = optionsWith(stepUpServices);
    const app = mounted(actionApp({ userId: "u9", stepUpWrites }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    expect(res.status).toBe(422);
    expect(stepUpWrites).toEqual([]);
  });

  it("refuses an unreadable recovery code in a recovery code's words, never the digit-worded copy", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore(["totp-app", "recovery-code"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
      }),
    });
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify?factor=recovery-code", solvedBody("auth-verify", { code: "A".repeat(65) }));
    expect(res.status).toBe(422);
    expect(textOf(await res.text(), "p", 'id="field-code-error"')).toBe("That is not a recovery code. Enter one exactly as you saved it.");
  });

  function loggedApp(seed: Seed, options: AuthWebOptions, warnings: unknown[], route: "submit" | "resend" = "submit"): Forge {
    const app = actionApp(seed);
    const logger = { ...nullLogger, warn: (message: string, data?: Record<string, unknown>) => void warnings.push([message, data]) };
    app.use("*", (context, next) => {
      requestLog.set(context, logger);
      return next();
    });
    const path = route === "submit" ? "/auth/verify" : "/auth/verify/resend";
    return mounted(app, "POST", path, createVerifyActions(options)[route]);
  }

  const holdingBoth: Partial<AuthRequestServices> = {
    users: createFakeAuthUserStore([signedIn]),
    factors: createFactorRegistry(createFakeFactorStore(["totp-app", "recovery-code"]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
    }),
  };

  it("answers an unusable factor at 422 with a notice pointing at the others, and warns the operator which kind it was", async () => {
    const warnings: unknown[] = [];
    const stepUpWrites: number[] = [];
    const options = optionsWith({ ...holdingBoth, signin: createFakeAuthSigninFlow({ stepUp: async () => err("unusable" as const) }) });
    const app = loggedApp({ userId: "u9", stepUpWrites }, options, warnings);

    const res = await app.request("/auth/verify?factor=totp-app", solvedBody("auth-verify", { code: "123456" }));
    const html = await res.text();
    expect({
      status: res.status,
      notice: textOf(html, "div", 'data-slot="alert-description"'),
      choice: attrOf(html, 'data-ref="verify-choice"', "href"),
      warnings,
      stepUpWrites,
    }).toEqual({
      status: 422,
      notice: "This sign-in method can&#39;t be checked right now. Choose another method below.",
      choice: "/auth/verify?factor=recovery-code",
      warnings: [["auth.factor.unusable", { kind: "totp-app" }]],
      stepUpWrites: [],
    });
  });

  it("logs nothing for a code that simply did not match, which is the visitor's mistake and no operator's", async () => {
    const warnings: unknown[] = [];
    const options = optionsWith({ ...holdingBoth, signin: createFakeAuthSigninFlow({ stepUp: async () => err("unrecognized" as const) }) });
    const app = loggedApp({ userId: "u9" }, options, warnings);

    const res = await app.request("/auth/verify?factor=totp-app", solvedBody("auth-verify", { code: "123456" }));
    expect({ status: res.status, warnings }).toEqual({ status: 422, warnings: [] });
  });

  const stepUpNotices = [
    ["totp-app", "123456", "unrecognized", 422, "That code did not match. Enter the code your app shows now."],
    ["totp-app", "123456", "too-many-attempts", 429, "Too many attempts. Wait a while, then try again."],
    ["recovery-code", "ABCD-EFGH", "unrecognized", 422, "That recovery code did not match. Check it and try again."],
    ["recovery-code", "ABCD-EFGH", "too-many-attempts", 429, "Too many attempts. Wait a while, then try again."],
  ] as const;

  for (const [factor, code, reason, status, notice] of stepUpNotices) {
    it(`answers a ${factor} step-up refused as ${reason} at ${status} without offering a new code or a Retry-After the factor never states`, async () => {
      const options = optionsWith({ ...holdingBoth, signin: createFakeAuthSigninFlow({ stepUp: async () => err(reason) }) });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);

      const res = await app.request(`/auth/verify?factor=${factor}`, solvedBody("auth-verify", { code }));
      const html = await res.text();
      expect({
        status: res.status,
        retryAfter: res.headers.get("retry-after"),
        title: textOf(html, "div", 'data-slot="alert-title"'),
        notice: textOf(html, "div", 'data-slot="alert-description"'),
      }).toEqual({ status, retryAfter: null, title: "We could not confirm that", notice });
    });
  }

  describe("an authenticator app locked by wrong codes across windows", () => {
    const NOW = 10_000_000;
    const LOCKED_NOTICE =
      "Too many wrong codes, so this method is locked. Choose another method below, or ask an administrator to reset your account if you have none.";

    async function lockedStepUp(reason: "lock-started" | "locked") {
      const notices = createFakeSecurityNotices();
      const services = createFakeAuthServices({
        sessions: actionSessions,
        ...holdingBoth,
        notices,
        signin: createFakeAuthSigninFlow({ stepUp: async () => err(reason) }),
      });
      const options = postingOptions({ resolveServices: () => services, now: () => NOW });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      const res = await app.request("/auth/verify?factor=totp-app", solvedBody("auth-verify", { code: "123456" }));
      const html = await res.text();
      return {
        status: res.status,
        retryAfter: res.headers.get("retry-after"),
        notice: textOf(html, "div", 'data-slot="alert-description"'),
        choice: attrOf(html, 'data-ref="verify-choice"', "href"),
        sent: notices.sent,
      };
    }

    const page = { status: 422, retryAfter: null, notice: LOCKED_NOTICE, choice: "/auth/verify?factor=recovery-code" };

    it("answers the guess that began the lock at 422 with the locked notice, no Retry-After, and tells the account holder once", async () => {
      expect(await lockedStepUp("lock-started")).toEqual({
        ...page,
        sent: [{ to: signedIn.email, notice: { type: "factor-locked", factorKind: "totp-app", at: NOW } }],
      });
    });

    it("answers every later guess against the lock with the same page and tells nobody again", async () => {
      expect(await lockedStepUp("locked")).toEqual({ ...page, sent: [] });
    });

    it("says the method is locked once on a refused code against a row the store holds locked, the POST's notice standing alone", async () => {
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(createFakeFactorStore([{ kind: "totp-app", lockedAt: 1 }, "recovery-code"]), {
          primary: createFakeFactorService("email-otp"),
          second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
        }),
        signin: createFakeAuthSigninFlow({ stepUp: async () => err("locked" as const) }),
      });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      const res = await app.request("/auth/verify?factor=totp-app", solvedBody("auth-verify", { code: "123456" }));
      const html = await res.text();
      const notices = elementsOf(html, "div", 'data-slot="alert-description"').map((one) => textOf(one, "div", 'data-slot="alert-description"'));
      expect({ status: res.status, notices }).toEqual({ status: 422, notices: [LOCKED_NOTICE] });
    });
  });

  describe("an emailed step-up code whose attempt budget is spent", () => {
    function emailedStepUp(reason: AuthFactorReason, primary = createFakeFactorService("email-otp")): Forge {
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(createFakeFactorStore([]), { primary }),
        signin: createFakeAuthSigninFlow({ stepUp: async () => err(reason) }),
      });
      return mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
    }

    const THROTTLED_EMAIL = "Too many attempts. Wait a while before asking for another code.";

    const answers = [
      {
        window: "a fifteen-minute attempt window",
        primary: { ...createFakeFactorService("email-otp"), attemptWindowMs: 900_000 },
        retryAfter: "900",
      },
      {
        window: "an attempt window one millisecond past 90 seconds, rounded up",
        primary: { ...createFakeFactorService("email-otp"), attemptWindowMs: 90_001 },
        retryAfter: "91",
      },
      {
        window: "no attempt window, which leaves the header out",
        primary: { ...createFakeFactorService("email-otp"), reissueAfterMs: 60_000 },
        retryAfter: null,
      },
    ] as const;

    for (const { window, primary, retryAfter } of answers) {
      it(`re-renders the verify page and its failure panel at 429 for a factor stating ${window}, never its resend cooldown`, async () => {
        const res = await emailedStepUp("too-many-attempts", primary).request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
        const html = await res.text();
        expect({
          status: res.status,
          retryAfter: res.headers.get("retry-after"),
          location: res.headers.get("location"),
          contentType: res.headers.get("content-type"),
          title: textOf(html, "div", 'data-slot="alert-title"'),
          notice: textOf(html, "div", 'data-slot="alert-description"'),
          codeAutocomplete: attrOf(html, 'name="code"', "autocomplete"),
        }).toEqual({
          status: 429,
          retryAfter,
          location: null,
          contentType: "text/html; charset=utf-8",
          title: "We could not confirm that",
          notice: THROTTLED_EMAIL,
          codeAutocomplete: "one-time-code",
        });
      });
    }

    it("answers an emailed code that did not match at 422 with no Retry-After, though the factor states a window", async () => {
      const primary = { ...createFakeFactorService("email-otp"), attemptWindowMs: 900_000 };
      const res = await emailedStepUp("unrecognized", primary).request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      expect({
        status: res.status,
        retryAfter: res.headers.get("retry-after"),
        notice: textOf(await res.text(), "div", 'data-slot="alert-description"'),
      }).toEqual({ status: 422, retryAfter: null, notice: "That did not match. Ask for a new code and try again." });
    });
  });

  describe("a second factor whose attempt budget the real factor spends", () => {
    const TOTP_SECRET = new Uint8Array(20).fill(7);

    async function secondFactorStepUp(lockoutMs: number | undefined): Promise<Forge> {
      const keys = await importAuthKeyRing(["2c83943e16eb5c3741d74260b4751de91afeab397689cfd139f7263b21aec037"]);
      const row = (kind: AuthFactorKind, secret: Uint8Array<ArrayBuffer> | null): AuthFactor => ({
        id: `f-${kind}`,
        userId: signedIn.id,
        kind,
        secret,
        lastCounter: null,
        failedAttempts: 0,
        failedTotal: 0,
        lockedAt: null,
        lastVerifiedAt: null,
        confirmedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      });
      const rows = [row("totp-app", await sealTotpSecret(keys, signedIn.id, TOTP_SECRET)), row("recovery-code", null)];
      const held = (userId: string, kind: AuthFactorKind) => rows.findIndex((entry) => entry.userId === userId && entry.kind === kind);
      const store: FactorStore = {
        ...createFakeFactorStore([]),
        listByUser: async (userId) => ok(rows.filter((entry) => entry.userId === userId)),
        find: async (userId, kind) => ok(rows[held(userId, kind)] ?? null),
        listConfirmedKinds: async (userId, kinds) =>
          ok(rows.filter((entry) => entry.userId === userId && kinds.includes(entry.kind)).map((entry) => entry.kind)),
        countAttempt: async (userId, kind, at, { maxAttempts, lockoutMs: windowMs }) => {
          const index = held(userId, kind);
          const found = rows[index];
          if (found === undefined) return ok({ factor: null, lockStarted: false });
          if (found.failedAttempts >= maxAttempts && found.updatedAt > at - windowMs) return ok({ factor: null, lockStarted: false });
          const spent = { ...found, failedAttempts: found.failedAttempts >= maxAttempts ? 1 : found.failedAttempts + 1, updatedAt: at };
          rows[index] = spent;
          return ok({ factor: spent, lockStarted: false });
        },
      };
      const limits = { maxAttempts: 1, ...(lockoutMs === undefined ? {} : { lockoutMs }) };
      const totp = createTotpAppFactor({
        keys,
        factors: store,
        challenges: createFakeChallengeStore(),
        issuer: "Forge",
        account: () => signedIn.email,
        ...limits,
      });
      const recovery = createRecoveryCodeFactor({
        factors: store,
        codes: createFakeRecoveryCodeStore(),
        challenges: createFakeChallengeStore(),
        ...limits,
      });
      const users = createFakeAuthUserStore([signedIn]);
      const factors = createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp], [], recovery),
      });
      const state: OtpStateStore = {
        issue: async () => ok({ status: "issued" as const }),
        countAttempt: async () => ok({ state: null, ceilingReached: false }),
        read: async () => ok(null),
        discard: async () => ok(),
        clear: async () => ok(null),
        unlock: async () => ok(false),
      };
      const signin = createSigninFlow({ keys, users, state, factors, defer: () => undefined });
      return mounted(
        actionApp({ userId: signedIn.id }),
        "POST",
        "/auth/verify",
        createVerifyActions(optionsWith({ users, factors, signin })).submit,
      );
    }

    async function wrongTotpCode(): Promise<string> {
      const live = await Promise.all([0, 1].map((counter) => hotpCode(TOTP_SECRET, counter)));
      return ["000000", "111111", "222222"].find((candidate) => !live.includes(candidate)) ?? "";
    }

    const spent = [
      { factor: "totp-app", lockoutMs: undefined, window: "the default fifteen-minute lockout", retryAfter: "900" },
      { factor: "totp-app", lockoutMs: 90_001, window: "a lockout one millisecond past 90 seconds, rounded up", retryAfter: "91" },
      { factor: "recovery-code", lockoutMs: undefined, window: "the default fifteen-minute lockout", retryAfter: "900" },
      { factor: "recovery-code", lockoutMs: 90_001, window: "a lockout one millisecond past 90 seconds, rounded up", retryAfter: "91" },
    ] as const;

    for (const { factor, lockoutMs, window, retryAfter } of spent) {
      it(`answers the ${factor} guess past a spent budget at 429 with a Retry-After of ${window}`, async () => {
        const app = await secondFactorStepUp(lockoutMs);
        const code = factor === "totp-app" ? await wrongTotpCode() : "ABCD-EFGH-IJKL-MNOP-QRST-UVWX";
        const answers = [];
        for (let ordinal = 0; ordinal < 2; ordinal++) {
          const res = await app.request(`/auth/verify?factor=${factor}`, solvedBody("auth-verify", { code }));
          answers.push({ status: res.status, retryAfter: res.headers.get("retry-after") });
        }
        expect(answers).toEqual([
          { status: 422, retryAfter: null },
          { status: 429, retryAfter },
        ]);
      });
    }
  });

  it("hands the presented kind to the flow, so a recovery code is never checked as an app code", async () => {
    const presented: string[] = [];
    const signin = createFakeAuthSigninFlow({
      stepUp: async (userId, kind, code, at) => {
        presented.push(`${kind}:${code}`);
        return ok({ kind, userId, verifiedAt: at });
      },
    });
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(optionsWith({ ...holdingBoth, signin })).submit);

    await app.request("/auth/verify?factor=recovery-code", solvedBody("auth-verify", { code: " abcd-efgh " }));
    expect(presented).toEqual(["recovery-code:abcd-efgh"]);
  });

  it("lands a step-up by recovery code on the factors page flagged for repair, carrying its return-to, with the step-up marked", async () => {
    const stepUpWrites: number[] = [];
    const signin = createFakeAuthSigninFlow({ stepUp: async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at }) });
    const options = optionsWith({ ...holdingBoth, signin });
    const app = mounted(actionApp({ userId: "u9", stepUpWrites }), "POST", "/auth/verify", createVerifyActions(options).submit);

    const res = await app.request("/auth/verify?factor=recovery-code&next=%2Fapp", solvedBody("auth-verify", { code: "ABCD-EFGH" }));
    expect({ status: res.status, location: res.headers.get("location"), stepUpWrites }).toEqual({
      status: 303,
      location: "/account/factors?recovered=1&next=%2Fapp",
      stepUpWrites: [1_000],
    });
  });

  it("asks for another code and comes back to the verification page", async () => {
    const options = optionsWith({
      ...stepUpServices,
      signin: createFakeAuthSigninFlow({ requestStepUp: async (_userId, kind, at) => ok({ kind, expiresAt: at }) }),
    });
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);

    const res = await app.request("/auth/verify/resend", solvedBody("auth-resend", {}));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify?resent=1000");
  });

  describe("a step-up resend the flow refuses", () => {
    const reproving: Partial<AuthRequestServices> = {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: { ...createFakeFactorService("email-otp"), reissueAfterMs: 60_000, attemptWindowMs: 900_000 },
      }),
    };

    async function resendRefusedWith(reason: AuthFactorReason) {
      const warnings: unknown[] = [];
      const options = optionsWith({ ...reproving, signin: createFakeAuthSigninFlow({ requestStepUp: async () => err(reason) }) });
      const res = await loggedApp({ userId: "u9" }, options, warnings, "resend").request("/auth/verify/resend", solvedBody("auth-resend", {}));
      const html = await res.text();
      const notices = elementsOf(html, "div", 'data-slot="alert-description"').map((one) => textOf(one, "div", 'data-slot="alert-description"'));
      return { status: res.status, location: res.headers.get("location"), retryAfter: res.headers.get("retry-after"), notices, warnings };
    }

    it("answers a store outage at 503 and warns the operator, rather than claiming a code was sent", async () => {
      expect(await resendRefusedWith("unavailable")).toEqual({
        status: 503,
        location: null,
        retryAfter: null,
        notices: [],
        warnings: [["auth.resend.unavailable", { kind: "email-otp" }]],
      });
    });

    it("tells a signed-in user to wait at 429, with Retry-After from the factor's reissue cooldown", async () => {
      expect(await resendRefusedWith("too-soon")).toEqual({
        status: 429,
        location: null,
        retryAfter: "60",
        notices: ["Too many attempts. Wait a while before asking for another code."],
        warnings: [],
      });
    });

    it("answers a spent attempt budget at 429, with Retry-After from the factor's attempt window", async () => {
      expect(await resendRefusedWith("too-many-attempts")).toMatchObject({ status: 429, location: null, retryAfter: "900" });
    });

    it("sends a viewer who owes an enrollment and no code to that enrollment, asking for no code", async () => {
      const asked: string[] = [];
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: createFakeFactorRegistry(["totp-app"], ["totp-app"]),
        signin: createFakeAuthSigninFlow({ requestStepUp: async (userId) => (asked.push(userId), err("too-soon")) }),
      });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);
      const res = await app.request("/auth/verify/resend", solvedBody("auth-resend", {}));
      expect({ status: res.status, location: res.headers.get("location"), asked }).toEqual({
        status: 303,
        location: "/auth/enroll/totp",
        asked: [],
      });
    });

    it("answers 500 to a body an earlier, smaller cap already refused, which is the mount's mistake and no field's", async () => {
      const app = actionApp({ userId: "u9" });
      app.use("*", async (c, next) => {
        await parseFormData(c, { maxBytes: 4 }).catch(() => {});
        return next();
      });
      mounted(app, "POST", "/auth/verify/resend", createVerifyActions(optionsWith(reproving)).resend);
      expect((await app.request("/auth/verify/resend", solvedBody("auth-resend", {}))).status).toBe(500);
    });

    it("re-renders any other refusal at 422 with the redacted notice", async () => {
      expect(await resendRefusedWith("not-enrolled")).toEqual({
        status: 422,
        location: null,
        retryAfter: null,
        notices: ["That did not match. Ask for a new code and try again."],
        warnings: [],
      });
    });

    it("answers locked emailed codes with the redirect an open account's gets, the factor having mailed the unlock link", async () => {
      expect(await resendRefusedWith("locked")).toEqual({
        status: 303,
        location: "/auth/verify?resent=1000",
        retryAfter: null,
        notices: [],
        warnings: [],
      });
    });
  });

  it("answers a registered and an unknown address alike, so the resend tells nothing about either", async () => {
    const options = optionsWith(stepUpServices);
    const answer = async (pendingEmail: string) => {
      const app = mounted(actionApp({ pendingEmail }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);
      const res = await app.request("/auth/verify/resend", solvedBody("auth-resend", {}));
      return { status: res.status, location: res.headers.get("location"), body: await res.text() };
    };

    expect(await answer("grace@example.com")).toEqual(await answer("nobody@example.com"));
  });
});

describe("a step-up is recorded on a verified factor and on no other outcome", () => {
  const EARLIER = 400;
  const VERIFIED_AT = 1_000;
  const PRIMARY = createFakeFactorService("email-otp");

  async function marked(action: TestAction, route: string, url: string, init: RequestInit, seed: Seed = {}) {
    const stepUpWrites: number[] = [];
    const stepUpAfter: unknown[] = [];
    const app = mounted(actionApp({ ...seed, stepUpWrites, stepUpAfter }), "POST", route, action);
    const res = await app.request(url, init);
    const body = await res.text();
    return { status: res.status, location: res.headers.get("location"), refusal: refusalIn(body), stepUpWrites, stepUpAt: stepUpAfter[0] };
  }

  const TOTP_MISMATCH = "That code did not match. Enter the code your app shows now.";

  const acceptingStepUp = createFakeAuthSigninFlow({
    requestStepUp: async (_userId, kind, at) => ok({ kind, expiresAt: at }),
    stepUp: async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at }),
  });

  function secondFactor(enrolled: readonly AuthFactorKind[], requirement: AuthSecondFactorRequirement): Partial<AuthRequestServices> {
    return {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["totp-app"], requirement === "mandatory" ? ["totp-app"] : [], createFakeFactorStore(enrolled)),
    };
  }

  function verifySubmit(services: Partial<AuthRequestServices>): TestAction {
    return createVerifyActions(optionsWith(services)).submit;
  }

  const refusedStepUps = (
    [
      ["unrecognized", 422, TOTP_MISMATCH],
      ["too-many-attempts", 429, "Too many attempts. Wait a while, then try again."],
      ["unavailable", 422, "We could not reach the sign-in service. Try again in a moment."],
      ["unusable", 422, "This sign-in method can&#39;t be checked right now. Choose another method below."],
      ["expired", 422, TOTP_MISMATCH],
    ] as const
  ).map(([reason, status, refusal]) => ({
    outcome: `a step-up code the flow refuses as ${reason}`,
    services: { ...secondFactor(["totp-app"], "optional"), signin: createFakeAuthSigninFlow({ stepUp: async () => err(reason) }) },
    url: "/auth/verify",
    code: "123456",
    status,
    location: null,
    refusal,
  }));

  const refusedBeforeTheFlow = [
    {
      outcome: "a step-up code the schema refuses",
      services: { ...secondFactor(["totp-app"], "optional"), signin: acceptingStepUp },
      url: "/auth/verify",
      code: "12",
      status: 422,
      location: null,
      refusal: "That code is not the shape we sent. Enter the digits exactly as they appear.",
    },
    {
      outcome: "the enrollment detour, taken before an attempt is spent",
      services: { ...secondFactor([], "mandatory"), signin: acceptingStepUp },
      url: "/auth/verify",
      code: "123456",
      status: 303,
      location: "/auth/enroll/totp",
      refusal: "",
    },
    {
      outcome: "the detour of a session whose factor standing cannot be read",
      services: {
        ...secondFactor(["totp-app"], "optional"),
        factors: { ...createFakeFactorRegistry(["totp-app"]), resolve: async () => err(new AuthStoreError("unavailable", "resolve")) },
        signin: acceptingStepUp,
      },
      url: "/auth/verify",
      code: "123456",
      status: 503,
      location: null,
      refusal: "Service Unavailable",
    },
  ];

  for (const { outcome, services, url, code, status, location, refusal } of [...refusedStepUps, ...refusedBeforeTheFlow]) {
    for (const [held, stepUpAt] of [
      ["no earlier mark", null],
      ["an earlier mark", EARLIER],
    ] as const) {
      it(`leaves ${held} as it was on ${outcome}`, async () => {
        const seed: Seed = stepUpAt === null ? { userId: "u9" } : { userId: "u9", stepUpAt };
        expect(await marked(verifySubmit(services), "/auth/verify", url, solvedBody("auth-verify", { code }), seed)).toEqual({
          status,
          location,
          refusal,
          stepUpWrites: [],
          stepUpAt,
        });
      });
    }
  }

  it("replaces an earlier mark with the moment a step-up code verified", async () => {
    const services = { ...secondFactor(["totp-app"], "optional"), signin: acceptingStepUp };
    const result = await marked(verifySubmit(services), "/auth/verify", "/auth/verify", solvedBody("auth-verify", { code: "123456" }), {
      userId: "u9",
      stepUpAt: EARLIER,
    });
    expect({ status: result.status, stepUpWrites: result.stepUpWrites, stepUpAt: result.stepUpAt }).toEqual({
      status: 303,
      stepUpWrites: [VERIFIED_AT],
      stepUpAt: VERIFIED_AT,
    });
  });

  it("records the moment a user holding no second factor re-proved with the primary factor", async () => {
    const stepped: AuthFactorKind[] = [];
    const signin = createFakeAuthSigninFlow({
      stepUp: async (userId, kind, _code, at) => (stepped.push(kind), ok({ kind, userId, verifiedAt: at })),
    });
    const services = { ...secondFactor([], "optional"), signin };
    const result = await marked(verifySubmit(services), "/auth/verify", "/auth/verify?next=%2Fapp", solvedBody("auth-verify", { code: "123456" }), {
      userId: "u9",
      stepUpAt: EARLIER,
    });
    expect({ ...result, stepped }).toEqual({
      status: 303,
      location: "/app",
      refusal: "",
      stepUpWrites: [VERIFIED_AT],
      stepUpAt: VERIFIED_AT,
      stepped: ["email-otp"],
    });
  });

  it("leaves an earlier mark as it was when a step-up code is resent", async () => {
    const action = createVerifyActions(optionsWith({ ...secondFactor(["totp-app"], "optional"), signin: acceptingStepUp })).resend;
    const result = await marked(action, "/auth/verify/resend", "/auth/verify/resend", solvedBody("auth-resend", {}), {
      userId: "u9",
      stepUpAt: EARLIER,
    });
    expect({ status: result.status, stepUpWrites: result.stepUpWrites, stepUpAt: result.stepUpAt }).toEqual({
      status: 303,
      stepUpWrites: [],
      stepUpAt: EARLIER,
    });
  });

  for (const { outcome, signin, seed, status, location, refusal, stepUpAt } of [
    {
      outcome: "a sign-in code the flow refuses",
      signin: acceptingStepUp,
      seed: { pendingEmail: "grace@example.com" },
      status: 422,
      location: null,
      refusal: "That did not match. Ask for a new code and try again.",
      stepUpAt: null,
    },
    {
      outcome: "a sign-in code posted with no sign-in started",
      signin: acceptingStepUp,
      seed: {},
      status: 303,
      location: "/auth/signin",
      refusal: "",
      stepUpAt: null,
    },
    {
      outcome: "a completed sign-in that still owes a second factor, which clears a carried-over mark rather than recording one",
      signin: createFakeAuthSigninFlow({
        stepUp: acceptingStepUp.stepUp,
        complete: async () =>
          ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "step-up-required" as const, kinds: ["totp-app" as const] } }),
      }),
      seed: { pendingEmail: "grace@example.com", stepUpAt: EARLIER },
      status: 303,
      location: "/auth/verify?next=%2Fapp",
      refusal: "",
      stepUpAt: null,
    },
  ]) {
    it(`records no step-up on ${outcome}`, async () => {
      const services = { ...secondFactor(["totp-app"], "optional"), signin };
      expect(
        await marked(verifySubmit(services), "/auth/verify", "/auth/verify?next=%2Fapp", solvedBody("auth-verify", { code: "123456" }), seed),
      ).toEqual({ status, location, refusal, stepUpWrites: [], stepUpAt });
    });
  }

  it("records the sign-in code as the step-up of a user holding no second factor", async () => {
    const signin = createFakeAuthSigninFlow({
      complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } }),
    });
    const services = { ...secondFactor([], "optional"), signin };
    expect(
      await marked(verifySubmit(services), "/auth/verify", "/auth/verify?next=%2Fapp", solvedBody("auth-verify", { code: "123456" }), {
        pendingEmail: "grace@example.com",
      }),
    ).toEqual({ status: 303, location: "/app", refusal: "", stepUpWrites: [], stepUpAt: VERIFIED_AT });
  });

  const FINISH = "/auth/verify/passkey/finish";

  function passkeyFinish(verifies: boolean, offered = true): TestAction {
    const passkey = {
      ...createFakeFactorService("passkey"),
      verifyChallenge: async (userId: string, _presented: string, at: number) =>
        verifies ? ok({ kind: "passkey" as const, userId, verifiedAt: at }) : err("unrecognized" as const),
    } as AuthSecondFactorService;
    const factors = createFactorRegistry(
      createFakeFactorStore(offered ? ["passkey"] : []),
      offered ? { primary: PRIMARY, second: createFakeSecondFactorOffering([passkey]) } : { primary: PRIMARY },
    );
    return createPasskeyStepUpActions(optionsWith({ users: createFakeAuthUserStore([signedIn]), factors })).finish;
  }

  const assertion = { credential: { id: "c", response: {} } };

  it("replaces an earlier mark with the moment a passkey assertion verified", async () => {
    const result = await marked(passkeyFinish(true), FINISH, FINISH, jsonBody(assertion), { userId: "u9", stepUpAt: EARLIER });
    expect({ status: result.status, stepUpWrites: result.stepUpWrites, stepUpAt: result.stepUpAt }).toEqual({
      status: 200,
      stepUpWrites: [VERIFIED_AT],
      stepUpAt: VERIFIED_AT,
    });
  });

  const NOT_ACCEPTED = "The passkey was not accepted.";

  for (const { outcome, action, init, seed, status, refusal } of [
    {
      outcome: "a passkey assertion the factor refuses",
      action: passkeyFinish(false),
      init: jsonBody(assertion),
      seed: { userId: "u9" },
      status: 401,
      refusal: NOT_ACCEPTED,
    },
    {
      outcome: "a passkey finish carrying no credential",
      action: passkeyFinish(true),
      init: jsonBody({}),
      seed: { userId: "u9" },
      status: 400,
      refusal: NOT_ACCEPTED,
    },
    {
      outcome: "a passkey finish whose JSON does not parse",
      action: passkeyFinish(true),
      init: { method: "POST", body: '{"credential":', headers: { "content-type": "application/json" } },
      seed: { userId: "u9" },
      status: 400,
      refusal: NOT_ACCEPTED,
    },
    {
      outcome: "a passkey finish a cross-site form posted as text/plain",
      action: passkeyFinish(true),
      init: { method: "POST", body: JSON.stringify(assertion), headers: { "content-type": "text/plain;charset=UTF-8" } },
      seed: { userId: "u9" },
      status: 415,
      refusal: NOT_ACCEPTED,
    },
    {
      outcome: "a passkey finish past the ceremony cap",
      action: passkeyFinish(true),
      init: jsonBody({ credential: { id: "c", padding: "x".repeat(AUTH_CEREMONY_MAX_BYTES) } }),
      seed: { userId: "u9" },
      status: 413,
      refusal: "That request was too large.",
    },
    {
      outcome: "a passkey finish from a session signed in as nobody",
      action: passkeyFinish(true),
      init: jsonBody(assertion),
      seed: {},
      status: 401,
      refusal: NOT_ACCEPTED,
    },
    {
      outcome: "a passkey finish where the deployment offers no passkey",
      action: passkeyFinish(true, false),
      init: jsonBody(assertion),
      seed: { userId: "u9" },
      status: 401,
      refusal: NOT_ACCEPTED,
    },
  ]) {
    it(`leaves an earlier mark as it was on ${outcome}`, async () => {
      const result = await marked(action, FINISH, FINISH, init, { ...seed, stepUpAt: EARLIER });
      expect({ status: result.status, refusal: result.refusal, stepUpWrites: result.stepUpWrites, stepUpAt: result.stepUpAt }).toEqual({
        status,
        refusal,
        stepUpWrites: [],
        stepUpAt: "userId" in seed ? EARLIER : null,
      });
    });
  }
});

describe("createSignoutActions", () => {
  it("drops the session and returns to the sign-in page", async () => {
    const options = postingOptions();
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(options).signout);

    const res = await app.request("/auth/signout", formBody({}));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  it("sends no Clear-Site-Data by default", async () => {
    const options = postingOptions();
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(options).signout);

    const res = await app.request("/auth/signout", formBody({}));
    expect(res.headers.has("clear-site-data")).toBe(false);
  });

  const KEEP_VISITOR_DATA = { signOut: { keepVisitorData: true } } as const;
  const OWED_MARKED = "__Host-auth-site-data-owed=MQ==; HttpOnly; Max-Age=300; Path=/; SameSite=Lax; Secure";
  const OWED_CLEARED = "__Host-auth-site-data-owed=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure";
  const owedCookies = (res: Response) => res.headers.getSetCookie().filter((header) => header.startsWith("__Host-auth-site-data-owed="));

  for (const [mode, extra, owed] of [
    ["destroying the session", {}, [OWED_MARKED]],
    ["keeping visitor data", KEEP_VISITOR_DATA, []],
  ] as const) {
    it(`clears only the cache on the navigation when signoutClearsSiteData is set, ${mode}`, async () => {
      const options = { ...postingOptions(), signoutClearsSiteData: true, ...extra };
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(options).signout);

      const res = await app.request("/auth/signout", formBody({}));
      expect([res.status, res.headers.get("clear-site-data")]).toEqual([303, '"cache"']);
    });

    it(`clears only the cache on an htmx sign-out too, ${mode}`, async () => {
      const options = { ...postingOptions(), signoutClearsSiteData: true, ...extra };
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(options).signout);

      const res = await app.request("/auth/signout", {
        method: "POST",
        body: "",
        headers: { "content-type": "application/x-www-form-urlencoded", ...HX_REQUEST },
      });
      expect([res.status, res.headers.get("hx-redirect"), res.headers.get("clear-site-data")]).toEqual([204, "/auth/signin", '"cache"']);
    });

    it(`${owed.length === 0 ? "sets no owed-storage mark" : "sets the owed-storage mark"} when signoutClearsSiteData is set, ${mode}`, async () => {
      const options = { ...postingOptions(), signoutClearsSiteData: true, ...extra };
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(options).signout);

      expect(owedCookies(await app.request("/auth/signout", formBody({})))).toEqual([...owed]);
    });
  }

  it("sets no owed-storage mark by default", async () => {
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(postingOptions()).signout);

    expect(owedCookies(await app.request("/auth/signout", formBody({})))).toEqual([]);
  });

  function cookieJar() {
    const held = new Map<string, string>();
    return {
      header: () => [...held].map(([name, value]) => `${name}=${value}`).join("; "),
      keep(res: Response): Response {
        for (const set of res.headers.getSetCookie()) {
          const [pair = ""] = set.split(";");
          const at = pair.indexOf("=");
          const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
          if (/;\s*max-age=0\b/i.test(set) || value === "") held.delete(name);
          else held.set(name, value);
        }
        return res;
      },
    };
  }

  async function siteDataAfterSignout(options: AuthWebOptions, times: number): Promise<Response[]> {
    const actions = createSignoutActions(options);
    const app = mounted(actionApp(), "POST", "/auth/signout", actions.signout);
    mapHandler(app, "POST", "/auth/signout/site-data", actions.signoutSiteData);
    const jar = cookieJar();
    jar.keep(await app.request("/auth/signout", formBody({})));
    const answers: Response[] = [];
    for (let i = 0; i < times; i++) {
      answers.push(jar.keep(await app.request("/auth/signout/site-data", { method: "POST", headers: { cookie: jar.header() } })));
    }
    return answers;
  }

  const answerOf = (res: Response) => [res.status, res.headers.get("clear-site-data"), owedCookies(res)];

  it("clears the site's storage once after a sign-out that destroyed the session, expiring the mark it carried", async () => {
    const answers = await siteDataAfterSignout({ ...postingOptions(), signoutClearsSiteData: true }, 2);
    expect(answers.map(answerOf)).toEqual([
      [204, '"storage"', [OWED_CLEARED]],
      [204, null, []],
    ]);
  });

  it("with keepVisitorData, clears the site's storage once, on the first site-data post after a sign-out that owes it, touching no mark", async () => {
    const answers = await siteDataAfterSignout({ ...postingOptions(), signoutClearsSiteData: true, ...KEEP_VISITOR_DATA }, 2);
    expect(answers.map(answerOf)).toEqual([
      [204, '"storage"', []],
      [204, null, []],
    ]);
  });

  it("clears no storage on a site-data post after a sign-out that owes none", async () => {
    const answers = await siteDataAfterSignout(postingOptions(), 1);
    expect(answers.map(answerOf)).toEqual([[204, null, []]]);
  });

  it("clears no storage on a site-data post from a session that never signed out", async () => {
    const options = { ...postingOptions(), signoutClearsSiteData: true };
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout/site-data", createSignoutActions(options).signoutSiteData);

    const res = await app.request("/auth/signout/site-data", { method: "POST" });
    expect(answerOf(res)).toEqual([204, null, []]);
  });

  it("clears the site's storage on a site-data post carrying the mark on a session that never held the key", async () => {
    const options = { ...postingOptions(), signoutClearsSiteData: true };
    const app = mounted(actionApp(), "POST", "/auth/signout/site-data", createSignoutActions(options).signoutSiteData);

    const res = await app.request("/auth/signout/site-data", { method: "POST", headers: { cookie: "__Host-auth-site-data-owed=MQ==" } });
    expect(answerOf(res)).toEqual([204, '"storage"', [OWED_CLEARED]]);
  });

  async function signinAfterSignout(signOutFirst: boolean, sessions: AuthSessionStore = actionSessions) {
    const options = {
      ...optionsWith({
        sessions,
        signin: createFakeAuthSigninFlow({
          complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" } }),
        }),
      }),
      signoutClearsSiteData: true,
    };
    const signout = createSignoutActions(options);
    const app = mounted(actionApp(), "POST", "/auth/signout", signout.signout);
    mapHandler(app, "POST", "/auth/signout/site-data", signout.signoutSiteData);
    mapHandler(app, "POST", "/auth/signin", createSigninActions(options).signinSubmit);
    mapHandler(app, "POST", "/auth/verify", createVerifyActions(options).submit);

    const jar = cookieJar();
    const send = async (path: string, init: RequestInit): Promise<Response> =>
      jar.keep(await app.request(path, { ...init, headers: { ...init.headers, cookie: jar.header() } }));
    if (signOutFirst) await send("/auth/signout", formBody({}));
    await send("/auth/signin", solvedBody("auth-signin", { email: "grace@example.com" }));
    const verified = await send("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    const siteData = await send("/auth/signout/site-data", { method: "POST" });
    return { verified: [verified.status, verified.headers.get("location"), owedCookies(verified)], siteData: answerOf(siteData) };
  }

  it("expires the mark on a sign-in completed while carrying it, so a site-data post after it clears no storage", async () => {
    expect(await signinAfterSignout(true)).toEqual({ verified: [303, "/account/passkeys", [OWED_CLEARED]], siteData: [204, null, []] });
  });

  it("keeps the mark through a sign-in the session store failed to establish, so the site-data post after it still clears storage", async () => {
    const sessions = { ...createFakeAuthSessionStore([]), create: async () => err(new AuthStoreError("unavailable", "sessions.create")) };
    expect(await signinAfterSignout(true, sessions)).toEqual({ verified: [503, null, []], siteData: [204, '"storage"', [OWED_CLEARED]] });
  });

  it("answers the verify page's refusal, not an outage, when the account was deactivated or moved to another address after the code verified", async () => {
    const asked: unknown[] = [];
    const sessions: AuthSessionStore = {
      ...createFakeAuthSessionStore([]),
      create: async (input) => (asked.push(input.emailKey), err(new AuthStoreError("forbidden", "sessions.create"))),
    };
    const { verified } = await signinAfterSignout(false, sessions);
    expect({ verified, asked }).toEqual({ verified: [422, null, []], asked: [signedIn.emailKey] });
  });

  it("queues no mark expiry on a sign-in completed without the mark", async () => {
    expect(await signinAfterSignout(false)).toEqual({ verified: [303, "/account/passkeys", []], siteData: [204, null, []] });
  });
});

describe("createAuthCsrfRecovery", () => {
  const CSRF_SECRET = "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d";
  const MINTED_AT = 1_790_000_000_000;
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const AUTH = createAuthPaths(defineAuthRoutes("/auth"));

  let restore: (() => void)[] = [];
  afterEach(() => {
    for (const undo of restore) undo();
    restore = [];
  });

  function guarded(base: string, options: Partial<CsrfPolicyOptions> = {}, onRefuse?: RefuseHook) {
    const ran: string[] = [];
    const app = new Forge();
    if (onRefuse) {
      app.use("*", (context, next) => {
        refuseHookCtx.set(context, onRefuse);
        return next();
      });
    }
    app.use("*", createCsrfMintStage({ ring: () => importKeyRing([CSRF_SECRET]), subject: false, ...options }));
    for (const path of [`${base}/signout`, `${base}/signin`]) {
      mapHandler(app, "ANY", path, (c) => {
        ran.push(`${c.method} ${path}`);
        return new Response("ran");
      });
    }
    return { app, ran };
  }

  function refusing(base = "/auth", options: Partial<CsrfPolicyOptions> = {}) {
    return guarded(base, options, createAuthCsrfRecovery(createAuthPaths(defineAuthRoutes(base))));
  }

  async function mintedToken(path: string): Promise<string> {
    return createCsrfToken(await importKeyRing([CSRF_SECRET]), path, { at: MINTED_AT });
  }

  function agedBy(ageMs: number): Partial<CsrfPolicyOptions> {
    return { now: () => MINTED_AT + ageMs };
  }

  function post(fields: Record<string, string>, headers: Record<string, string> = {}, method = "POST"): RequestInit {
    return { method, body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded", ...headers } };
  }

  async function answerOf(res: Response) {
    return { status: res.status, location: res.headers.get("location"), hxRedirect: res.headers.get("hx-redirect"), body: await res.text() };
  }

  it("sends a sign-out whose token aged a minute past a day to the confirm page without running the sign-out", async () => {
    const { app, ran } = refusing("/auth", agedBy(DAY + MINUTE));
    const token = await mintedToken("/auth/signout");

    const res = await app.request("/auth/signout", post({ _csrf: token }));
    expect({ answer: await answerOf(res), ran }).toEqual({
      answer: { status: 303, location: "/auth/signout", hxRedirect: null, body: "" },
      ran: [],
    });
  });

  it("admits a sign-out whose token aged a minute short of a day to the sign-out handler", async () => {
    const { app, ran } = refusing("/auth", agedBy(DAY - MINUTE));
    const token = await mintedToken("/auth/signout");

    const res = await app.request("/auth/signout", post({ _csrf: token }));
    expect({ status: res.status, ran }).toEqual({ status: 200, ran: ["POST /auth/signout"] });
  });

  it("answers an htmx sign-out refused for its token with a 204 carrying HX-Redirect to the confirm page", async () => {
    const { app, ran } = refusing("/auth", agedBy(DAY + MINUTE));
    const token = await mintedToken("/auth/signout");

    const res = await app.request("/auth/signout", post({ _csrf: token }, HX_REQUEST));
    expect({ answer: await answerOf(res), ran }).toEqual({
      answer: { status: 204, location: null, hxRedirect: "/auth/signout", body: "" },
      ran: [],
    });
  });

  it("sends a tokenless sign-out POST to the confirm page", async () => {
    const { app, ran } = refusing();

    const res = await app.request("/auth/signout", post({}));
    expect({ status: res.status, location: res.headers.get("location"), ran }).toEqual({ status: 303, location: "/auth/signout", ran: [] });
  });

  it("refuses a sign-out at 403 when no session subject is there to bind a fresh token to", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    restore.push(() => warn.mockRestore());
    const { app, ran } = refusing("/auth", { subject: () => undefined });

    const res = await app.request("/auth/signout", post({}));
    expect({ answer: await answerOf(res), ran }).toEqual({ answer: { status: 403, location: null, hxRedirect: null, body: "Forbidden" }, ran: [] });
  });

  it("answers a refusal on any other path exactly as the guard's own default does", async () => {
    const token = await mintedToken("/auth/signin");
    const recovering = refusing("/auth", agedBy(DAY + MINUTE));
    const plain = guarded("/auth", agedBy(DAY + MINUTE));

    const recovered = await recovering.app.request("/auth/signin", post({ _csrf: token }));
    const fallback = await plain.app.request("/auth/signin", post({ _csrf: token }));
    expect({ recovered: { ...(await answerOf(recovered)), type: recovered.headers.get("content-type") }, ran: recovering.ran }).toEqual({
      recovered: { ...(await answerOf(fallback)), type: fallback.headers.get("content-type") },
      ran: [],
    });
    expect(fallback.status).toBe(403);
  });

  it("redirects a sign-out POST refused for every reason a token can fail", async () => {
    const refusal = createAuthCsrfRecovery(AUTH);
    const reasons: Record<CsrfFailure, true> = {
      expired: true,
      "future-timestamp": true,
      "invalid-format": true,
      "invalid-signature": true,
      "missing-token": true,
      "path-mismatch": true,
      "subject-mismatch": true,
      "unknown-key": true,
    };

    const answers = await Promise.all(
      (Object.keys(reasons) as CsrfFailure[]).map(async (reason) => {
        const res = await refusal(createTestContext(new Request("http://localhost/auth/signout", { method: "POST" })), {
          guard: "csrf",
          status: 403,
          reason,
        });
        return { reason, status: res?.status, location: res?.headers.get("location") };
      }),
    );
    expect(answers).toEqual(Object.keys(reasons).map((reason) => ({ reason, status: 303, location: "/auth/signout" })));
  });

  it("declines every other refusal of a sign-out POST, leaving it to the next hook out", async () => {
    const refusal = createAuthCsrfRecovery(AUTH);
    const refusals: Refusal[] = [
      { guard: "csrf", status: 403, reason: "unbound-subject" },
      { guard: "csrf", status: 413, reason: "too-large" },
      { guard: "csrf", status: 400, reason: "unreadable-body" },
      { guard: "origin", status: 403, reason: "cross-site" },
      { guard: "rate-limit", status: 429 },
      { guard: "rate-limit", status: 503, reason: "binding-failed" },
      { guard: "admin", status: 403 },
      { guard: "auth", status: 503, reason: "unavailable" },
    ];

    const answers = await Promise.all(
      refusals.map(async (refused) => refusal(createTestContext(new Request("http://localhost/auth/signout", { method: "POST" })), refused)),
    );
    expect(answers).toEqual(refusals.map(() => undefined));
  });

  it("refuses at 403 a DELETE to the sign-out path that the guard refused", async () => {
    const { app, ran } = refusing();

    const res = await app.request("/auth/signout", post({}, {}, "DELETE"));
    expect({ status: res.status, body: await res.text(), ran }).toEqual({ status: 403, body: "Forbidden", ran: [] });
  });

  it("follows the auth routes to a /login mount point and no longer recognizes /auth/signout", async () => {
    const login = refusing("/login", agedBy(DAY + MINUTE));
    const loginToken = await mintedToken("/login/signout");
    const atLogin = await login.app.request("/login/signout", post({ _csrf: loginToken }));

    const authAnswer = await createAuthCsrfRecovery(createAuthPaths(defineAuthRoutes("/login")))(
      createTestContext(new Request("http://localhost/auth/signout", { method: "POST" })),
      { guard: "csrf", status: 403, reason: "expired" },
    );

    expect({ atLogin: { status: atLogin.status, location: atLogin.headers.get("location"), ran: login.ran }, atAuth: authAnswer }).toEqual({
      atLogin: { status: 303, location: "/login/signout", ran: [] },
      atAuth: undefined,
    });
  });

  describe("a sign-in or sign-up POST refused as subject-mismatch, whatever the session holds", () => {
    const SIGNED_IN = createSession<Record<string, unknown>>("sid-signed-in", [
      { [AUTH_SESSION_TOKEN_KEY]: base64urlEncode(new Uint8Array(32)) },
      {},
    ]);
    const SIGNED_OUT = createSession<Record<string, unknown>>("sid-signed-out", [{}, {}]);
    const STALE: Refusal = { guard: "csrf", status: 403, reason: "subject-mismatch" };

    function contextAt(url: string, session: Session | undefined, init: RequestInit = { method: "POST" }) {
      const context = createTestContext(new Request(`http://localhost${url}`, init));
      if (session !== undefined) sessionCtx.set(context, session);
      return context;
    }

    async function recovered(hook: RefuseHook, url: string, session: Session | null = SIGNED_IN, init?: RequestInit) {
      const res = await hook(contextAt(url, session ?? undefined, init), STALE);
      return res === undefined ? undefined : answerOf(res);
    }

    it("sends it back to the sign-in page carrying the return-to it was posted with", async () => {
      expect(await recovered(createAuthCsrfRecovery(AUTH), "/auth/signin?next=%2Fauthorize%3Fclient_id%3Dx")).toEqual({
        status: 303,
        location: "/auth/signin?next=%2Fauthorize%3Fclient_id%3Dx",
        hxRedirect: null,
        body: "",
      });
    });

    it("answers it under htmx with a 204 carrying HX-Redirect to the sign-in page", async () => {
      const init = { method: "POST", headers: HX_REQUEST };
      expect(await recovered(createAuthCsrfRecovery(AUTH), "/auth/signin?next=%2Fapp", SIGNED_IN, init)).toEqual({
        status: 204,
        location: null,
        hxRedirect: "/auth/signin?next=%2Fapp",
        body: "",
      });
    });

    it("sends it to the bare sign-in page when it carried no return-to", async () => {
      expect((await recovered(createAuthCsrfRecovery(AUTH), "/auth/signin"))?.location).toBe("/auth/signin");
    });

    it("drops a return-to that leaves the origin, sending it to the bare sign-in page", async () => {
      const hook = createAuthCsrfRecovery(AUTH);
      const unsafe = ["https://evil.example/", "//evil.example", "/\\evil.example"];
      const locations = await Promise.all(
        unsafe.map(async (next) => (await recovered(hook, `/auth/signin?${new URLSearchParams({ next }).toString()}`))?.location),
      );
      expect(locations).toEqual(unsafe.map(() => "/auth/signin"));
    });

    it("carries the return-to under the web options' returnParam and ignores `next`", async () => {
      const hook = createAuthCsrfRecovery(AUTH, { returnParam: "return_to" });
      expect({
        named: (await recovered(hook, "/auth/signin?return_to=%2Fapp"))?.location,
        next: (await recovered(hook, "/auth/signin?next=%2Fapp"))?.location,
      }).toEqual({ named: "/auth/signin?return_to=%2Fapp", next: "/auth/signin" });
    });

    it("declines every other CSRF refusal of a sign-in or sign-up POST, signed in or not, leaving it at 403", async () => {
      const hook = createAuthCsrfRecovery(AUTH);
      const reasons: Record<Exclude<CsrfFailure, "subject-mismatch">, true> = {
        expired: true,
        "future-timestamp": true,
        "invalid-format": true,
        "invalid-signature": true,
        "missing-token": true,
        "path-mismatch": true,
        "unknown-key": true,
      };
      const refusals: Refusal[] = [
        ...(Object.keys(reasons) as CsrfFailure[]).map((reason): Refusal => ({ guard: "csrf", status: 403, reason })),
        { guard: "csrf", status: 403, reason: "unbound-subject" },
        { guard: "csrf", status: 403, reason: "no-policy" },
        { guard: "csrf", status: 413, reason: "too-large" },
        { guard: "csrf", status: 400, reason: "unreadable-body" },
        { guard: "origin", status: 403, reason: "missing" },
        { guard: "origin", status: 403, reason: "disallowed" },
        { guard: "origin", status: 403, reason: "cross-site" },
        { guard: "origin", status: 403, reason: "same-site" },
        { guard: "rate-limit", status: 429 },
        { guard: "rate-limit", status: 503, reason: "binding-failed" },
        { guard: "admin", status: 403 },
        { guard: "auth", status: 503, reason: "unavailable" },
        { guard: "step-up", status: 403, reason: "stale", returnTo: "/app" },
      ];

      const posts = ["/auth/signin?next=%2Fapp", "/auth/signup?next=%2Fapp"].flatMap((url) =>
        [SIGNED_IN, SIGNED_OUT].flatMap((session) => refusals.map((refused) => ({ url, session, refused }))),
      );

      const answers = await Promise.all(posts.map(async ({ url, session, refused }) => hook(contextAt(url, session), refused)));
      expect(answers).toEqual(posts.map(() => undefined));
    });

    it("recovers it when the session holds no signed-in token, and when there is no session", async () => {
      const hook = createAuthCsrfRecovery(AUTH);
      expect({
        signedOut: (await recovered(hook, "/auth/signin?next=%2Fapp", SIGNED_OUT))?.location,
        sessionless: (await recovered(hook, "/auth/signin?next=%2Fapp", null))?.location,
      }).toEqual({ signedOut: "/auth/signin?next=%2Fapp", sessionless: "/auth/signin?next=%2Fapp" });
    });

    it("declines a DELETE to the sign-in path and to the sign-up path, and sends a POST to the sign-up path back to the sign-up page", async () => {
      const hook = createAuthCsrfRecovery(AUTH);
      expect({
        deleted: await recovered(hook, "/auth/signin?next=%2Fapp", SIGNED_IN, { method: "DELETE" }),
        deletedSignup: await recovered(hook, "/auth/signup?next=%2Fapp", SIGNED_IN, { method: "DELETE" }),
        signup: (await recovered(hook, "/auth/signup?next=%2Fapp"))?.location,
      }).toEqual({ deleted: undefined, deletedSignup: undefined, signup: "/auth/signup?next=%2Fapp" });
    });

    it("follows the auth routes to a /login mount point and no longer recognizes /auth/signin", async () => {
      const hook = createAuthCsrfRecovery(createAuthPaths(defineAuthRoutes("/login")));
      expect({
        atLogin: (await recovered(hook, "/login/signin?next=%2Fapp"))?.location,
        atAuth: await recovered(hook, "/auth/signin?next=%2Fapp"),
      }).toEqual({ atLogin: "/login/signin?next=%2Fapp", atAuth: undefined });
    });

    describe("on the sign-up path", () => {
      it("sends it back to the sign-up page carrying the return-to it was posted with, signed in or not", async () => {
        const hook = createAuthCsrfRecovery(AUTH);
        const expected = { status: 303, location: "/auth/signup?next=%2Fauthorize%3Fprompt%3Dcreate", hxRedirect: null, body: "" };
        expect({
          signedIn: await recovered(hook, "/auth/signup?next=%2Fauthorize%3Fprompt%3Dcreate", SIGNED_IN),
          signedOut: await recovered(hook, "/auth/signup?next=%2Fauthorize%3Fprompt%3Dcreate", SIGNED_OUT),
          sessionless: await recovered(hook, "/auth/signup?next=%2Fauthorize%3Fprompt%3Dcreate", null),
        }).toEqual({ signedIn: expected, signedOut: expected, sessionless: expected });
      });

      it("answers it under htmx with a 204 carrying HX-Redirect to the sign-up page", async () => {
        const init = { method: "POST", headers: HX_REQUEST };
        expect(await recovered(createAuthCsrfRecovery(AUTH), "/auth/signup?next=%2Fapp", SIGNED_IN, init)).toEqual({
          status: 204,
          location: null,
          hxRedirect: "/auth/signup?next=%2Fapp",
          body: "",
        });
      });

      it("drops a return-to that leaves the origin, sending it to the bare sign-up page", async () => {
        const hook = createAuthCsrfRecovery(AUTH);
        const unsafe = ["https://evil.example/", "//evil.example", "/\\evil.example"];
        const locations = await Promise.all(
          unsafe.map(async (next) => (await recovered(hook, `/auth/signup?${new URLSearchParams({ next }).toString()}`))?.location),
        );
        expect(locations).toEqual(unsafe.map(() => "/auth/signup"));
      });

      it("carries the return-to under the web options' returnParam and ignores `next`", async () => {
        const hook = createAuthCsrfRecovery(AUTH, { returnParam: "return_to" });
        expect({
          named: (await recovered(hook, "/auth/signup?return_to=%2Fapp"))?.location,
          next: (await recovered(hook, "/auth/signup?next=%2Fapp"))?.location,
        }).toEqual({ named: "/auth/signup?return_to=%2Fapp", next: "/auth/signup" });
      });

      it("follows the auth routes to a /login mount point and no longer recognizes /auth/signup", async () => {
        const hook = createAuthCsrfRecovery(createAuthPaths(defineAuthRoutes("/login")));
        expect({
          atLogin: (await recovered(hook, "/login/signup?next=%2Fapp"))?.location,
          atAuth: await recovered(hook, "/auth/signup?next=%2Fapp"),
        }).toEqual({ atLogin: "/login/signup?next=%2Fapp", atAuth: undefined });
      });
    });
  });
});

describe("createPasskeyEnrollActions — the nickname the ceremony carries", () => {
  const RP_ID = "example.com";
  const ORIGIN = "https://example.com";
  const CREDENTIAL_ID = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]) as Uint8Array<ArrayBuffer>;

  let key: PasskeyKeyPair;

  beforeAll(async () => {
    key = await createPasskeyKeyPair(-7);
  });

  const enrolledRow = (userId: string, at: number): AuthFactor => ({
    id: "f1",
    userId,
    kind: "passkey",
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: at,
    createdAt: at,
    updatedAt: at,
  });

  function writableCredentials() {
    const rows: AuthCredential[] = [];
    const origins: (Uint8Array | null)[] = [];
    const store: CredentialStore = {
      ...createFakeAuthCredentialStore(rows),
      listByUser: async (userId) => ok(rows.filter((row) => row.userId === userId)),
      findByCredentialId: async (credentialId) => ok(rows.find((row) => row.credentialId === credentialId) ?? null),
      create: async (input, at, origin) => {
        const row = createFakeAuthCredential({
          ...input,
          label: input.label ?? null,
          transports: input.transports ?? [],
          createdAt: at,
          updatedAt: at,
        });
        rows.push(row);
        origins.push(origin.sessionTokenHash);
        return ok({ status: "created", credential: row, factor: enrolledRow(input.userId, at) });
      },
    };
    return { store, rows, origins };
  }

  function enrolling() {
    let held = signedIn;
    const minting: UserStore = {
      ...createFakeAuthUserStore([signedIn]),
      findById: async (id) => ok(id === held.id ? held : null),
      setWebAuthnIdIfAbsent: async (_id, webauthnId, at) => {
        held = { ...held, webauthnId, updatedAt: at };
        return ok(held);
      },
    };
    const credentials = writableCredentials();
    const challenges = new Map<string, AuthChallenge>();
    const enrollments = createFakeFactorStore([]);
    const passkey = createPasskeyFactor({
      rpId: RP_ID,
      rpName: "Forge Demo",
      origin: ORIGIN,
      sessionId: "s1",
      users: minting,
      factors: enrollments,
      credentials: credentials.store,
      challenges: {
        put: async (slot, challenge) => {
          challenges.set(slot, challenge);
          return ok(undefined);
        },
        take: async (slot) => {
          const stored = challenges.get(slot) ?? null;
          challenges.delete(slot);
          return ok(stored);
        },
        peek: async (slot) => ok(challenges.get(slot) ?? null),
      },
      subject: () => ({ name: signedIn.email, displayName: signedIn.email }),
    });
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: credentials.store,
      enrollments,
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey], ["passkey"]),
      }),
    });
    const actions = createPasskeyEnrollActions(options);
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", "/auth/enroll/passkey/register/begin", actions.begin);
    mapHandler(app, "POST", "/auth/enroll/passkey/register/finish", actions.finish);

    async function finish(nickname?: string) {
      const begun = await app.request("/auth/enroll/passkey/register/begin", jsonBody({}));
      expect(begun.status).toBe(200);
      const challenge = challenges.get("passkey:register:s1")?.challenge;
      if (challenge === undefined) throw new Error("the begin endpoint stored no registration challenge");
      const credential = await createFakePasskeyRegistration({ key, rpId: RP_ID, origin: ORIGIN, challenge, credentialId: CREDENTIAL_ID });
      return app.request("/auth/enroll/passkey/register/finish", jsonBody({ credential, nickname }));
    }

    return { credentials, finish };
  }

  it("stores the credential under the exact name the visitor typed", async () => {
    const scene = enrolling();
    expect((await scene.finish("Work laptop")).status).toBe(200);
    expect(scene.credentials.rows.map((row) => row.label)).toEqual(["Work laptop"]);
  });

  it("stores no name rather than an empty one for a blank field, so `Unnamed passkey` keeps meaning it", async () => {
    for (const nickname of [undefined, "   "]) {
      const scene = enrolling();
      expect((await scene.finish(nickname)).status).toBe(200);
      expect(scene.credentials.rows.map((row) => row.label)).toEqual([null]);
    }
  });

  it("names the request's own session to the store, whose write a `null` one would admit unguarded", async () => {
    const scene = enrolling();
    expect((await scene.finish()).status).toBe(200);
    expect(scene.credentials.origins).toEqual([expect.any(Uint8Array)]);
  });

  it("stores a hostile name verbatim, leaving the escaping to the view that renders it", async () => {
    const scene = enrolling();
    expect((await scene.finish(HOSTILE_TEXT)).status).toBe(200);
    expect(scene.credentials.rows.map((row) => row.label)).toEqual([HOSTILE_TEXT]);
  });

  it("refuses a nickname past the cap the rename path holds the same field to", async () => {
    const scene = enrolling();
    const res = await scene.finish("n".repeat(65));
    expect(res.status).toBe(400);
    expect(scene.credentials.rows).toEqual([]);
  });

  it("accepts the cap exactly", async () => {
    const scene = enrolling();
    expect((await scene.finish("n".repeat(64))).status).toBe(200);
    expect(scene.credentials.rows.map((row) => row.label)).toEqual(["n".repeat(64)]);
  });
});

describe("a passkey enrollment's finish", () => {
  const FINISH = "/account/passkeys/register/finish";

  const confirmedRow = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });

  function standing(reads: string[]): AuthWebOptions {
    let stored = false;
    const log = (read: string) => {
      if (stored) reads.push(read);
    };
    const listed = (kind: AuthFactorKind) => ({
      ...createFakeFactorService(kind),
      listEnrollments: async () => (log(`${kind} enrollments`), ok([])),
    });
    const passkey = {
      ...listed("passkey"),
      completeEnrollment: async () => ((stored = true), ok(confirmedRow("passkey"))),
    } as AuthSecondFactorService;
    const codes = Object.assign(listed("recovery-code"), { remaining: async () => (log("codes remaining"), ok(0)) }) as RecoveryCodeFactorService;
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([signedIn]),
      sessions: actionSessions,
      factors: createFactorRegistry(createFakeFactorStore([], { onRead: () => log("factor rows") }), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([listed("totp-app") as AuthSecondFactorService, passkey], ["passkey"], codes),
      }),
    });
    return postingOptions({ resolveServices: () => services, settledPath: "/app/home" });
  }

  for (const [build, notice] of [
    [createPasskeyEnrollActions, undefined],
    [createPasskeyAccountEnrollActions, "passkey-added"],
  ] as const) {
    it(`answers ${build.name}'s finish with an empty body, naming no onward target and reading nothing to find one`, async () => {
      const reads: string[] = [];
      const app = mounted(withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })), "POST", FINISH, build(standing(reads)).finish);
      const res = await app.request(FINISH, jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }));
      expect({ status: res.status, body: await res.json(), reads }).toEqual({ status: 200, body: {}, reads: [] });
    });

    it(`${notice === undefined ? "flashes no notice on" : `flashes ${notice} for the page the ceremony then opens, on`} ${build.name}'s finish`, async () => {
      const flashed: unknown[] = [];
      const app = mounted(withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now(), flashed })), "POST", FINISH, build(standing([])).finish);
      await app.request(FINISH, jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }));
      expect(flashed).toEqual([notice]);
    });
  }
});

describe("the passkey begin endpoints", () => {
  const offered = {
    challenge: "c",
    rpId: "example.com",
    extensions: { prf: { eval: { first: "-_8" }, evalByCredential: { "cred-a": { first: "AQID" } } }, credProps: true },
  };

  function passkeyServices(): Partial<AuthRequestServices> {
    const passkey = {
      ...createFakeFactorService("passkey"),
      createChallenge: async () => ok({ kind: "passkey" as const, expiresAt: 1_000, options: offered }),
      beginEnrollment: async () => ok({ kind: "passkey" as const, expiresAt: 1_000, options: offered }),
    } as AuthSecondFactorService;
    return {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey], ["passkey"]),
      }),
    };
  }

  it.each(["begin", "finish"] as const)(
    "refuses the step-up %s at 401 to nobody signed in, and on a deployment offering no passkey",
    async (half) => {
      const statuses = [];
      for (const [seed, services] of [
        [{}, passkeyServices()],
        [{ userId: "u9" }, { users: createFakeAuthUserStore([signedIn]) }],
      ] as const) {
        const app = mounted(actionApp(seed), "POST", "/step-up", createPasskeyStepUpActions(optionsWith(services))[half]);
        const res = await app.request("/step-up", jsonBody({ credential: { id: "c" } }));
        statuses.push([res.status, await res.json()]);
      }
      expect(statuses).toEqual([
        [401, { error: "The passkey was not accepted." }],
        [401, { error: "The passkey was not accepted." }],
      ]);
    },
  );

  it.each(["begin", "finish"] as const)("refuses the account enrollment %s at 401 on a deployment offering no passkey", async (half) => {
    const actions = createPasskeyAccountEnrollActions(optionsWith({ users: createFakeAuthUserStore([signedIn]) }));
    const app = mounted(withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })), "POST", "/enroll", actions[half]);
    expect((await app.request("/enroll", jsonBody({ credential: { id: "c" } }))).status).toBe(401);
  });

  it("answers the step-up begin with the factor's options verbatim, extensions included", async () => {
    const actions = createPasskeyStepUpActions(optionsWith(passkeyServices()));
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/passkey/begin", actions.begin);

    const res = await app.request("/auth/verify/passkey/begin", jsonBody({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(offered);
  });

  it("answers the enrollment begin with the factor's options verbatim, extensions included", async () => {
    const actions = createPasskeyEnrollActions(optionsWith(passkeyServices()));
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", "/auth/enroll/passkey/register/begin", actions.begin);

    const res = await app.request("/auth/enroll/passkey/register/begin", jsonBody({}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(offered);
  });

  it("answers the account enrollment begin with the factor's options verbatim, extensions included", async () => {
    const actions = createPasskeyAccountEnrollActions(optionsWith(passkeyServices()));
    const app = mounted(
      withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })),
      "POST",
      "/account/passkeys/register/begin",
      actions.begin,
    );

    const res = await app.request("/account/passkeys/register/begin", jsonBody({}));
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 200, body: offered });
  });

  it("refuses the account enrollment begin to a request no guard established an identity on", async () => {
    const actions = createPasskeyAccountEnrollActions(optionsWith(passkeyServices()));
    const app = mounted(actionApp(), "POST", "/account/passkeys/register/begin", actions.begin);

    expect((await app.request("/account/passkeys/register/begin", jsonBody({}))).status).toBe(401);
  });
});

describe("the account passkey enrollment ceremony's fresh step-up", () => {
  const STALE = { status: 403, body: { error: "This change needs a fresh verification." } };
  const FINISH_BODY = jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" });
  const ENROLLED: AuthFactor = {
    id: "f-passkey",
    userId: "u9",
    kind: "passkey",
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };

  function ceremonyOptions(calls: string[]): AuthWebOptions {
    const passkey = {
      ...createFakeFactorService("passkey"),
      beginEnrollment: async () => (calls.push("begin"), ok({ kind: "passkey" as const, expiresAt: 1_000, options: {} })),
      completeEnrollment: async () => (calls.push("complete"), ok(ENROLLED)),
    } as AuthSecondFactorService;
    return optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey], ["passkey"]),
      }),
    });
  }

  async function answered(app: Forge, step: "begin" | "finish", build = createPasskeyAccountEnrollActions) {
    const calls: string[] = [];
    const path = `/ceremony/${step}`;
    const res = await mounted(app, "POST", path, build(ceremonyOptions(calls))[step]).request(path, step === "begin" ? jsonBody({}) : FINISH_BODY);
    return { status: res.status, body: await res.json(), calls };
  }

  for (const step of ["begin", "finish"] as const) {
    it(`refuses the account ${step} where no \`requireFreshStepUp\` published a window, before any factor method runs`, async () => {
      expect(await answered(actionApp({ userId: "u9", stepUpAt: Date.now() }), step)).toEqual({ ...STALE, calls: [] });
    });

    it(`admits the account ${step} for a step-up inside the window`, async () => {
      const app = withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() }));
      expect(await answered(app, step)).toEqual({ status: 200, body: {}, calls: [step === "begin" ? "begin" : "complete"] });
    });

    it(`admits the sign-up ${step} on a sign-in inside the window, since an owed first enrollment holds no step-up`, async () => {
      const res = await answered(actionApp({ userId: "u9", signedInAt: 1_000 }), step, createPasskeyEnrollActions);
      expect(res).toEqual({ status: 200, body: {}, calls: [step === "begin" ? "begin" : "complete"] });
    });
  }
});

describe("the owed enrollment's fresh proof, behind `requirePendingEnrollment`", () => {
  const NOW = 50_000_000;
  const FRESH_MS = 900_000;
  const BEGIN = "/auth/enroll/passkey/register/begin";
  const TOTP_BEGIN = "/auth/enroll/totp/begin";
  const TOTP_CONFIRM = "/auth/enroll/totp";
  const STALE_PROOF = { status: 403, body: { error: "This change needs a fresh verification." } };
  const BEGUN = { status: 200, body: {} };

  function onboarding(
    confirmedKinds: readonly AuthFactorKind[],
    mandatoryKinds: readonly AuthSecondFactorKind[],
    unreadable?: "factors" | "sessions",
  ) {
    const calls: string[] = [];
    const passkey = {
      ...createFakeFactorService("passkey"),
      beginEnrollment: async () => (calls.push("passkey"), ok({ kind: "passkey" as const, expiresAt: NOW, options: {} })),
    } as AuthSecondFactorService;
    const totp = {
      ...createFakeFactorService("totp-app"),
      beginEnrollment: async () => (calls.push("totp-app"), ok({ kind: "totp-app" as const, expiresAt: NOW })),
      completeEnrollment: async () => (calls.push("totp-app confirm"), ok({})),
    } as unknown as AuthSecondFactorService;
    const registry = (down: boolean) =>
      createFactorRegistry(createFakeFactorStore(confirmedKinds, { down }), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey, totp], mandatoryKinds),
      });
    const factors = registry(false);
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([signedIn]),
      sessions:
        unreadable === "sessions"
          ? { ...actionSessions, resolve: async () => err(new AuthStoreError("unavailable", "sessions.resolve")) }
          : actionSessions,
      factors: registry(unreadable === "factors"),
    });
    const options = postingOptions({ resolveServices: () => services, now: () => NOW });
    const guard = (medium: "json" | "html") =>
      requirePendingEnrollment({
        factors: () => factors,
        enrollmentPaths: listAuthEnrollmentPaths(options.paths.auth),
        stepUpPath: "/auth/verify",
        settledPath: "/account",
        medium,
        now: () => NOW,
      });
    const begin = async (seed: Seed) => {
      const app = actionApp({ userId: "u9", ...seed });
      app.use("*", guard("json"));
      const res = await mounted(app, "POST", BEGIN, createPasskeyEnrollActions(options).begin).request(BEGIN, jsonBody({}));
      return { status: res.status, body: await res.json(), calls };
    };
    const beginTotp = async (seed: Seed) => {
      const app = actionApp({ userId: "u9", ...seed });
      app.use("*", guard("html"));
      const res = await mounted(app, "POST", TOTP_BEGIN, createTotpEnrollActions(options).totpBegin).request(TOTP_BEGIN, formBody({}));
      return { status: res.status, location: res.headers.get("location"), calls };
    };
    const confirmTotp = async (seed: Seed) => {
      const app = actionApp({ userId: "u9", ...seed });
      app.use("*", guard("html"));
      const { totpEnroll } = createTotpEnrollActions(options);
      const res = await mounted(app, "POST", TOTP_CONFIRM, totpEnroll).request(TOTP_CONFIRM, formBody({ code: "123456" }));
      return { status: res.status, location: res.headers.get("location"), calls };
    };
    return { begin, beginTotp, confirmTotp };
  }

  it("admits a user holding no factor whose sign-in is inside the window", async () => {
    expect(await onboarding([], ["passkey"]).begin({ signedInAt: NOW - FRESH_MS + 1 })).toEqual({ ...BEGUN, calls: ["passkey"] });
  });

  it("refuses a user holding no factor whose sign-in is as old as the window, before the factor begins", async () => {
    expect(await onboarding([], ["passkey"]).begin({ signedInAt: NOW - FRESH_MS })).toEqual({ ...STALE_PROOF, calls: [] });
  });

  it("admits a user holding a factor whose step-up is inside the window, however old the sign-in", async () => {
    const seed = { signedInAt: NOW - 2 * FRESH_MS, stepUpAt: NOW - FRESH_MS + 1 };
    expect(await onboarding(["totp-app"], ["passkey", "totp-app"]).begin(seed)).toEqual({ ...BEGUN, calls: ["passkey"] });
  });

  it("refuses a user holding a factor whose step-up is as old as the window, though it is inside `stepUpMaxAgeMs` and the sign-in is fresh", async () => {
    const seed = { signedInAt: NOW - 1, stepUpAt: NOW - FRESH_MS };
    expect(await onboarding(["totp-app"], ["passkey", "totp-app"]).begin(seed)).toEqual({ ...STALE_PROOF, calls: [] });
  });

  it("refuses a kind the account does not owe, while another one is owed", async () => {
    const refused = { status: 403, body: { error: "The passkey was not accepted." }, calls: [] };
    expect(await onboarding([], ["totp-app"]).begin({ signedInAt: NOW - 1 })).toEqual(refused);
  });

  it("sends a stale authenticator-app begin to renew its proof: a holder to verify and back, anyone else to sign in with the session ended", async () => {
    const back = `?next=${encodeURIComponent("/auth/enroll/totp")}`;
    expect({
      holder: await onboarding(["passkey"], ["passkey", "totp-app"]).beginTotp({ signedInAt: NOW - 1, stepUpAt: NOW - FRESH_MS - 1 }),
      none: await onboarding([], ["totp-app"]).beginTotp({ signedInAt: NOW - FRESH_MS - 1 }),
      notOwed: await onboarding([], ["passkey"]).beginTotp({ signedInAt: NOW - 1 }),
    }).toEqual({
      holder: { status: 303, location: `/auth/verify${back}`, calls: [] },
      none: { status: 303, location: "/auth/signin?expired=1", calls: [] },
      notOwed: { status: 404, location: null, calls: [] },
    });
  });

  it("confirms an authenticator app only on a fresh proof: a stale holder goes to verify and back, anyone else to sign in", async () => {
    const back = `?next=${encodeURIComponent("/auth/enroll/totp")}`;
    const holder = () => onboarding(["passkey"], ["passkey", "totp-app"]);
    expect({
      fresh: (await holder().confirmTotp({ signedInAt: NOW - 1, stepUpAt: NOW - FRESH_MS + 1 })).calls,
      freshSignin: (await onboarding([], ["totp-app"]).confirmTotp({ signedInAt: NOW - FRESH_MS + 1 })).calls,
      holder: await holder().confirmTotp({ signedInAt: NOW - 1, stepUpAt: NOW - FRESH_MS }),
      none: await onboarding([], ["totp-app"]).confirmTotp({ signedInAt: NOW - FRESH_MS }),
      notOwed: await onboarding([], ["passkey"]).confirmTotp({ signedInAt: NOW - 1 }),
    }).toEqual({
      fresh: ["totp-app confirm"],
      freshSignin: ["totp-app confirm"],
      holder: { status: 303, location: `/auth/verify${back}`, calls: [] },
      none: { status: 303, location: "/auth/signin?expired=1", calls: [] },
      notOwed: { status: 404, location: null, calls: [] },
    });
  });

  for (const unreadable of ["factors", "sessions"] as const) {
    it(`answers 503, enrolling nothing, when the ${unreadable} cannot be read after the guard admitted the request`, async () => {
      const seed = { signedInAt: NOW - 1 };
      expect({
        begin: await onboarding([], ["passkey"], unreadable).begin(seed),
        confirm: await onboarding([], ["totp-app"], unreadable).confirmTotp(seed),
      }).toEqual({
        begin: { status: 503, body: { error: "The passkey service is unavailable." }, calls: [] },
        confirm: { status: 503, location: null, calls: [] },
      });
    });
  }
});

describe("the ceremony endpoints cap what they read", () => {
  const oversized = JSON.stringify({ credential: { id: "c", padding: "x".repeat(AUTH_CEREMONY_MAX_BYTES) } });
  const CEREMONY_PATH = "/auth/enroll/passkey/register/finish";

  const TOO_LARGE = { status: 413, body: { error: "That request was too large." } };
  const UNSUPPORTED = { status: 415, body: { error: "The passkey was not accepted." } };

  function ceremonyApp() {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: createFakeFactorRegistry(["passkey"], ["passkey"]) });
    return mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", CEREMONY_PATH, createPasskeyEnrollActions(options).finish);
  }

  const answerOf = async (res: Response) => ({ status: res.status, body: await res.json() });

  it("answers 413 on a body whose Content-Length already says too much", async () => {
    const res = await ceremonyApp().request(CEREMONY_PATH, { method: "POST", body: oversized, headers: { "content-type": "application/json" } });
    expect(await answerOf(res)).toEqual(TOO_LARGE);
  });

  it("answers 413 to a declared 65,537 bytes without reading one of them", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulls += 1;
          throw new Error("the body was read");
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { "content-type": "application/json", "content-length": "65537" };
    const res = await ceremonyApp().request(CEREMONY_PATH, { method: "POST", body, headers, duplex: "half" } as RequestInit);
    expect({ ...(await answerOf(res)), pulls }).toEqual({ ...TOO_LARGE, pulls: 0 });
  });

  it("answers 413 to a stream whose first bytes are a whole ceremony and whose rest overruns the cap", async () => {
    const chunks = ['{"credential":{"id":"c"}}', " ".repeat(AUTH_CEREMONY_MAX_BYTES)];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const headers = { "content-type": "application/json" };
    const res = await ceremonyApp().request(CEREMONY_PATH, { method: "POST", body, headers, duplex: "half" } as RequestInit);
    expect(await answerOf(res)).toEqual(TOO_LARGE);
  });

  const ceremonyRequest = (body: BodyInit | null): Request =>
    new Request(`http://localhost${CEREMONY_PATH}`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
      duplex: "half",
    } as RequestInit);

  it("answers a bodyless 499 to a client that leaves while its body is read", async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("connection lost"));
      },
    });
    const res = await ceremonyApp().fetch(ceremonyRequest(broken), {}, createFakeExecutionContext());
    expect([res.status, res.body]).toEqual([499, null]);
  });

  it("answers 400 to a request with no body and to one that is not JSON", async () => {
    const answers = [];
    for (const body of [null, "{"])
      answers.push(await answerOf(await ceremonyApp().fetch(ceremonyRequest(body), {}, createFakeExecutionContext())));
    const refused = { status: 400, body: { error: "The passkey was not accepted." } };
    expect(answers).toEqual([refused, refused]);
  });

  it("answers 500 and logs the cause when something read the body first", async () => {
    const logged = spyOn(console, "log").mockImplementation(() => {});
    try {
      const spent = ceremonyRequest("{}");
      await spent.text();
      const res = await ceremonyApp().fetch(spent, {}, createFakeExecutionContext());
      expect(res.status).toBe(500);
      expect(JSON.stringify(logged.mock.calls)).toContain("readRequestBody: the body was already read");
    } finally {
      logged.mockRestore();
    }
  });

  it("answers 413 on a streamed body that overruns the cap with no Content-Length to declare it", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(oversized));
        controller.close();
      },
    });
    const res = await ceremonyApp().request(CEREMONY_PATH, {
      method: "POST",
      body,
      headers: { "content-type": "application/json" },
      duplex: "half",
    } as RequestInit);
    expect(await answerOf(res)).toEqual(TOO_LARGE);
  });

  it("still reads a body inside the cap, so the bound refuses nothing real", async () => {
    const res = await ceremonyApp().request(CEREMONY_PATH, jsonBody({ credential: { id: "c" } }));
    expect(res.status).toBe(400);
  });

  it("answers 415 to a JSON-shaped body a cross-site form declared as text/plain", async () => {
    const res = await ceremonyApp().request(CEREMONY_PATH, {
      method: "POST",
      body: JSON.stringify({ credential: { id: "c" } }),
      headers: { "content-type": "text/plain;charset=UTF-8" },
    });

    expect(await answerOf(res)).toEqual(UNSUPPORTED);
  });

  it("answers 415 to the other two enctypes a form may post without a preflight", async () => {
    const body = JSON.stringify({ credential: { id: "c" } });
    const post = (contentType: string) => ceremonyApp().request(CEREMONY_PATH, { method: "POST", body, headers: { "content-type": contentType } });

    expect([
      await answerOf(await post("application/x-www-form-urlencoded")),
      await answerOf(await post("multipart/form-data; boundary=x")),
    ]).toEqual([UNSUPPORTED, UNSUPPORTED]);
  });

  it("reads a Content-Type carrying a charset parameter, which is the same media type", async () => {
    const res = await ceremonyApp().request(CEREMONY_PATH, {
      method: "POST",
      body: JSON.stringify({ credential: { id: "c" } }),
      headers: { "content-type": "application/json; charset=utf-8" },
    });

    expect(res.status).toBe(400);
  });

  it("refuses malformed JSON rather than reading it as an absent body", async () => {
    const res = await ceremonyApp().request(CEREMONY_PATH, {
      method: "POST",
      body: '{"credential":',
      headers: { "content-type": "application/json" },
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "The passkey was not accepted." });
  });
});

describe("createPasskeyManageActions", () => {
  const credential = createFakeAuthCredential({ id: "c1", userId: "u9" });
  const options = optionsWith({
    users: createFakeAuthUserStore([signedIn]),
    credentials: createFakeAuthCredentialStore([credential]),
    factors: createFakeFactorRegistry(["passkey"]),
  });

  function renaming(rows: AuthCredential[]): CredentialStore {
    return {
      ...createFakeAuthCredentialStore(rows),
      relabel: async (id, userId, label, at) => {
        const index = rows.findIndex((row) => row.id === id && row.userId === userId);
        const row = rows[index];
        if (row === undefined) return ok(false);
        rows[index] = { ...row, label, updatedAt: at };
        return ok(true);
      },
    };
  }

  it("renames a credential and sends the visitor up to the passkey list, which confirms the rename", async () => {
    const rows = [createFakeAuthCredential({ id: "c1", userId: "u9", label: "Laptop" })];
    const renameOptions = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: renaming(rows),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const flashed: unknown[] = [];
    const app = mounted(
      actionApp({ fresh: true, userId: "u9", flashed }),
      "PATCH",
      "/account/passkeys/:id",
      createPasskeyManageActions(renameOptions).passkeyRename,
    );

    const res = await app.request("/account/passkeys/c1", formBody({ label: "Phone" }, "PATCH"));
    expect({ status: res.status, location: res.headers.get("location"), labels: rows.map((row) => row.label), flashed }).toEqual({
      status: 303,
      location: "/account/passkeys",
      labels: ["Phone"],
      flashed: ["passkey-renamed"],
    });
  });

  it("clears a name back to nothing rather than writing an empty one", async () => {
    const rows = [createFakeAuthCredential({ id: "c1", userId: "u9", label: "Laptop" })];
    const renameOptions = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: renaming(rows),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "PATCH",
      "/account/passkeys/:id",
      createPasskeyManageActions(renameOptions).passkeyRename,
    );

    await app.request("/account/passkeys/c1", formBody({ label: "   " }, "PATCH"));
    expect(rows.map((row) => row.label)).toEqual([null]);
  });

  it("changes nothing and answers 404 for another account's credential", async () => {
    const rows = [createFakeAuthCredential({ id: "c1", userId: "u1", label: "Laptop" })];
    const renameOptions = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: renaming(rows),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "PATCH",
      "/account/passkeys/:id",
      createPasskeyManageActions(renameOptions).passkeyRename,
    );

    const res = await app.request("/account/passkeys/c1", formBody({ label: "Phone" }, "PATCH"));
    expect(res.status).toBe(404);
    expect(rows.map((row) => row.label)).toEqual(["Laptop"]);
  });

  it("answers 404 for a credential the visitor does not own", async () => {
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "DELETE",
      "/account/passkeys/:id",
      createPasskeyManageActions(options).passkeyRemove,
    );

    const res = await app.request("/account/passkeys/other", { method: "DELETE" });
    expect(res.status).toBe(404);
  });

  const withdrawn = optionsWith({ users: createFakeAuthUserStore([signedIn]), credentials: createFakeAuthCredentialStore([credential]) });

  it("changes nothing and answers 404 to a rename when the deployment offers no passkey factor", async () => {
    const rows = [createFakeAuthCredential({ id: "c1", userId: "u9", label: "Laptop" })];
    const renameOptions = optionsWith({ users: createFakeAuthUserStore([signedIn]), credentials: renaming(rows) });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "PATCH",
      "/account/passkeys/:id",
      createPasskeyManageActions(renameOptions).passkeyRename,
    );

    const res = await app.request("/account/passkeys/c1", formBody({ label: "Phone" }, "PATCH"));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
    expect(rows.map((row) => row.label)).toEqual(["Laptop"]);
  });

  it("sends an anonymous rename to sign-in rather than reporting which factors this deployment offers", async () => {
    const app = mounted(actionApp(), "PATCH", "/account/passkeys/:id", createPasskeyManageActions(withdrawn).passkeyRename);

    const res = await app.request("/account/passkeys/c1", formBody({ label: "Phone" }, "PATCH"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  it("answers 404 to a removal when the deployment offers no passkey factor", async () => {
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "DELETE",
      "/account/passkeys/:id",
      createPasskeyManageActions(withdrawn).passkeyRemove,
    );

    const res = await app.request("/account/passkeys/c1", { method: "DELETE" });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
  });
});

function enrollingStore(): { readonly store: FactorStore; readonly confirm: () => void } {
  const before = createFakeFactorStore([]);
  const after = createFakeFactorStore(["totp-app"]);
  let confirmed = false;
  const current = () => (confirmed ? after : before) as unknown as Record<string, (...args: unknown[]) => unknown>;
  const store = Object.fromEntries(Object.keys(before).map((name) => [name, (...args: unknown[]) => current()[name]?.(...args)]));
  return { store: store as unknown as FactorStore, confirm: () => void (confirmed = true) };
}

describe("createTotpEnrollActions", () => {
  it("sends a confirmed enrollment on to the recovery codes it now owes, with no second code asked for", async () => {
    const confirmed: AuthFactor = {
      id: "f-totp-app",
      userId: "u9",
      kind: "totp-app",
      secret: null,
      lastCounter: null,
      failedAttempts: 0,
      failedTotal: 0,
      lockedAt: null,
      lastVerifiedAt: null,
      confirmedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    const enrolling = enrollingStore();
    const totp = {
      ...createFakeFactorService("totp-app"),
      completeEnrollment: async () => (enrolling.confirm(), ok(confirmed)),
    } as AuthSecondFactorService;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(enrolling.store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp], ["totp-app"]),
      }),
    });
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", "/auth/enroll/totp", createTotpEnrollActions(options).totpEnroll);

    const res = await app.request("/auth/enroll/totp", formBody({ code: "123456" }));
    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 303, location: "/account/recovery-codes" });
  });

  it.each([
    { label: "the app alone", stepUpKinds: ["totp-app"] },
    { label: "the app and recovery codes", stepUpKinds: ["totp-app", "recovery-code"] },
  ] as const)("sends a confirmed enrollment on to the passkey still owed, for a user now holding $label", async ({ stepUpKinds }) => {
    let resolution: AuthFactorResolution = { status: "enrollment-required", kinds: ["totp-app", "passkey"], stepUpKinds: [] };
    const totp = {
      ...createFakeFactorService("totp-app"),
      completeEnrollment: async () => {
        resolution = { status: "enrollment-required", kinds: ["passkey"], stepUpKinds };
        return ok({ userId: "u9", kind: "totp-app" } as AuthFactor);
      },
    } as AuthSecondFactorService;
    const registry = createFactorRegistry(createFakeFactorStore([]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([totp, "passkey"], ["totp-app", "passkey"]),
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: { ...registry, resolve: async () => ok(resolution) } });
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", "/auth/enroll/totp", createTotpEnrollActions(options).totpEnroll);
    const res = await app.request("/auth/enroll/totp", formBody({ code: "123456" }));
    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 303, location: "/auth/enroll/passkey" });
  });

  it("answers 503 when the factor demand cannot be read after the enrollment confirms, rather than guessing a page", async () => {
    const confirmed: AuthFactor = {
      id: "f-totp-app",
      userId: "u9",
      kind: "totp-app",
      secret: null,
      lastCounter: null,
      failedAttempts: 0,
      failedTotal: 0,
      lockedAt: null,
      lastVerifiedAt: null,
      confirmedAt: 1,
      createdAt: 1,
      updatedAt: 1,
    };
    let stored = false;
    const totp = {
      ...createFakeFactorService("totp-app"),
      completeEnrollment: async () => ((stored = true), ok(confirmed)),
    } as AuthSecondFactorService;
    const factors = createFactorRegistry(createFakeFactorStore([]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([totp], ["totp-app"]),
    });
    const down = {
      ...factors,
      resolve: async (userId: string) => (stored ? err(new AuthStoreError("unavailable", "factors.resolve")) : factors.resolve(userId)),
    };
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: down });
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", "/auth/enroll/totp", createTotpEnrollActions(options).totpEnroll);

    const res = await app.request("/auth/enroll/totp", formBody({ code: "123456" }));
    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 503, location: null });
  });

  it("tells the account holder only of a confirmed enrollment, sending nothing for any refusal, a lock's included", async () => {
    const answers: unknown[] = [];
    const outcomes: [string, Result<AuthFactor, AuthFactorReason>][] = [
      [
        "accepted",
        ok({
          id: "f-totp-app",
          userId: "u9",
          kind: "totp-app",
          secret: null,
          lastCounter: null,
          failedAttempts: 0,
          failedTotal: 0,
          lockedAt: null,
          lastVerifiedAt: null,
          confirmedAt: 1,
          createdAt: 1,
          updatedAt: 1,
        }),
      ],
      ...(["lock-started", "locked", "too-many-attempts", "unrecognized"] as const).map(
        (reason): [string, Result<AuthFactor, AuthFactorReason>] => [reason, err(reason)],
      ),
    ];
    for (const [name, outcome] of outcomes) {
      const notices = createFakeSecurityNotices();
      const enrolling = enrollingStore();
      const totp = {
        ...createFakeFactorService("totp-app"),
        completeEnrollment: async () => (outcome.ok && enrolling.confirm(), outcome),
      } as AuthSecondFactorService;
      const services = createFakeAuthServices({
        sessions: actionSessions,
        notices,
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(enrolling.store, {
          primary: createFakeFactorService("email-otp"),
          second: createFakeSecondFactorOffering([totp], ["totp-app"]),
        }),
      });
      const options = postingOptions({ resolveServices: () => services, now: () => 10_000_000 });
      const app = mounted(
        actionApp({ userId: "u9", signedInAt: 10_000_000 }),
        "POST",
        "/auth/enroll/totp",
        createTotpEnrollActions(options).totpEnroll,
      );
      const res = await app.request("/auth/enroll/totp", formBody({ code: "123456" }));
      answers.push([name, res.status, notices.sent.map((sent) => sent.notice.type)]);
    }
    expect(answers).toEqual([
      ["accepted", 303, ["factor-added"]],
      ["lock-started", 422, []],
      ["locked", 422, []],
      ["too-many-attempts", 422, []],
      ["unrecognized", 422, []],
    ]);
  });

  function enrollMount(peeked: TotpAppEnrollment | null, peeks = true) {
    const calls: string[] = [];
    const totp: Partial<TotpAppFactorService> = {
      ...createFakeFactorService("totp-app"),
      beginEnrollment: async (userId: string) => {
        calls.push(`begin:${userId}`);
        return ok({ kind: "totp-app" as const, expiresAt: 1_000 });
      },
      peekEnrollment: async () => ok(peeked === null ? null : { kind: "totp-app" as const, expiresAt: 1_000, options: peeked }),
    };
    if (!peeks) delete totp.peekEnrollment;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp as AuthSecondFactorService], ["totp-app"]),
      }),
    });
    const actions = createTotpEnrollActions(options);
    const app = (seed: Seed) => {
      const built = mounted(actionApp({ signedInAt: 1_000, ...seed }), "POST", "/auth/enroll/totp/begin", actions.totpBegin);
      return mounted(built, "POST", "/auth/enroll/totp", actions.totpEnroll);
    };
    return { calls, app };
  }

  it("begins the enrollment a sign-in owes and returns to its page, with no fresh step-up asked of the session", async () => {
    const { calls, app } = enrollMount(null);
    const res = await app({ userId: "u9" }).request("/auth/enroll/totp/begin", formBody({}));
    expect({ status: res.status, location: res.headers.get("location"), calls }).toEqual({
      status: 303,
      location: "/auth/enroll/totp",
      calls: ["begin:u9"],
    });
  });

  it("answers 404 to a begin, beginning nothing, where the offered app cannot show what it would leave pending", async () => {
    const { calls, app } = enrollMount(null, false);
    const res = await app({ userId: "u9" }).request("/auth/enroll/totp/begin", formBody({}));
    expect({ status: res.status, calls }).toEqual({ status: 404, calls: [] });
  });

  it("sends an anonymous begin to sign-in without beginning anything", async () => {
    const { calls, app } = enrollMount(null);
    const res = await app({}).request("/auth/enroll/totp/begin", formBody({}));
    expect({ status: res.status, location: res.headers.get("location"), calls }).toEqual({ status: 303, location: "/auth/signin", calls: [] });
  });

  it("re-renders a refused code at 422 beside the same pending secret, beginning nothing", async () => {
    const { calls, app } = enrollMount({ secret: "JBSWY3DP", uri: "otpauth://totp/x" });
    const res = await app({ userId: "u9" }).request("/auth/enroll/totp", formBody({ code: "123456" }));
    const html = await res.text();
    expect({ status: res.status, secret: totpSecretOf(html), error: textOf(html, "p", 'data-slot="field-error"'), calls }).toEqual({
      status: 422,
      secret: "JBSWY3DP",
      error: "That code did not match. Enter the code your app shows now.",
      calls: [],
    });
  });

  it("tells a refused code that finds nothing pending the setup expired and to remove the app's entry, never to enter a code", async () => {
    const { calls, app } = enrollMount(null);
    const res = await app({ userId: "u9" }).request("/auth/enroll/totp", formBody({ code: "123456" }));
    const html = await res.text();
    const restart = textOf(elementOf(html, "div", 'data-ref="totp-restart"'), "div", 'data-slot="alert-description"');
    expect({
      status: res.status,
      field: tagOf(html, 'name="code"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
      restart,
      asksForCode: /\benter\b/i.test(restart),
      calls,
    }).toEqual({
      status: 422,
      field: "",
      posts: "/auth/enroll/totp/begin",
      restart: "That setup expired. Remove the entry you just added to your app, then start again below.",
      asksForCode: false,
      calls: [],
    });
  });
});

describe("which enrollments record a step-up", () => {
  const scenes = [
    {
      kind: "totp-app",
      init: () => formBody({ code: "123456" }),
      owed: (options: AuthWebOptions) => createTotpEnrollActions(options).totpEnroll,
      account: (options: AuthWebOptions) => createTotpManageActions(options).totpEnroll,
      statuses: { accepted: 303, refused: 422, notOwed: 404 },
    },
    {
      kind: "passkey",
      init: () => jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }),
      owed: (options: AuthWebOptions) => createPasskeyEnrollActions(options).finish,
      account: (options: AuthWebOptions) => createPasskeyAccountEnrollActions(options).finish,
      statuses: { accepted: 200, refused: 400, notOwed: 403 },
    },
  ] as const;

  for (const { kind, init, owed, account, statuses } of scenes) {
    async function finishing(
      build: (options: AuthWebOptions) => RequestHandler,
      { accepts = true, mandatory = true }: { readonly accepts?: boolean; readonly mandatory?: boolean } = {},
    ) {
      let clock = Date.now();
      const checkedAt: number[] = [];
      const service = {
        ...createFakeFactorService(kind),
        completeEnrollment: async (userId: string, _presented: string, at: number) => {
          checkedAt.push(at);
          clock += 5_000;
          return accepts ? ok({ userId, kind } as AuthFactor) : err("unrecognized" as const);
        },
      } as AuthSecondFactorService;
      const services = createFakeAuthServices({
        sessions: actionSessions,
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(createFakeFactorStore([]), {
          primary: createFakeFactorService("email-otp"),
          second: createFakeSecondFactorOffering([service], mandatory ? [kind] : []),
        }),
      });
      const stepUpWrites: number[] = [];
      const app = withFreshWindow(actionApp({ userId: "u9", stepUpAt: clock, stepUpWrites }));
      const action = build(postingOptions({ resolveServices: () => services, now: () => clock }));
      const res = await mounted(app, "POST", "/enroll", action).request("/enroll", init());
      return { status: res.status, checkedAt, stepUpWrites };
    }

    it(`records a mandatory ${kind} at the time it was checked, not the time the store answered`, async () => {
      const { status, checkedAt, stepUpWrites } = await finishing(owed);
      expect({ status, checks: checkedAt.length, stepUpWrites }).toEqual({ status: statuses.accepted, checks: 1, stepUpWrites: checkedAt });
    });

    it(`records none for a mandatory ${kind} that is refused or not owed`, async () => {
      const refused = await finishing(owed, { accepts: false });
      const notOwed = await finishing(owed, { mandatory: false });
      expect([refused.status, refused.stepUpWrites, notOwed.status, notOwed.stepUpWrites]).toEqual([statuses.refused, [], statuses.notOwed, []]);
    });

    it(`records none for a ${kind} added from the account pages, so a session cannot renew itself with it`, async () => {
      const { status, checkedAt, stepUpWrites } = await finishing(account);
      expect({ status, checks: checkedAt.length, stepUpWrites }).toEqual({ status: statuses.accepted, checks: 1, stepUpWrites: [] });
    });
  }
});

describe("createTotpManageActions", () => {
  const HELD = { kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } };
  const totpService = {
    ...createFakeFactorService("totp-app"),
    beginEnrollment: async () => ok(HELD),
    peekEnrollment: async () => ok(HELD),
  } as AuthSecondFactorService;

  const totpServices: Partial<AuthRequestServices> = {
    users: createFakeAuthUserStore([signedIn]),
    factors: createFactorRegistry(createFakeFactorStore([]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([totpService]),
    }),
  };

  it("sends a confirmation whose step-up has gone stale to step up again, checking no code", async () => {
    const checked: string[] = [];
    const service = { ...totpService, completeEnrollment: async (userId: string) => (checked.push(userId), err("unrecognized" as const)) };
    const factors = createFactorRegistry(createFakeFactorStore([]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([service as AuthSecondFactorService]),
    });
    const { totpBegin, totpEnroll } = createTotpManageActions(optionsWith({ ...totpServices, factors }));
    const answers = [];
    for (const handler of [totpBegin, totpEnroll]) {
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/account/totp", handler);
      const res = await app.request("/account/totp", formBody({ code: "123456" }));
      answers.push([res.status, res.headers.get("location")]);
    }
    expect({ answers, checked }).toEqual({ answers: [answers[0], answers[0]], checked: [] });
    expect(answers[0]).toEqual([303, "/auth/verify?next=%2Faccount%2Ftotp"]);
  });

  it("re-renders at 422 when the confirmation code is refused", async () => {
    const options = optionsWith(totpServices);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);

    const res = await app.request("/account/totp", formBody({ code: "123456" }));
    expect(res.status).toBe(422);
    expect(res.headers.get("location")).toBeNull();
  });

  it("says a well-formed code that enrollment refused did not match, never that it was the wrong shape", async () => {
    const options = optionsWith(totpServices);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);

    const html = await (await app.request("/account/totp", formBody({ code: "123456" }))).text();
    expect(elementsOf(html, "p", 'data-slot="field-error"')).toEqual([
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-code-error">That code did not match. Enter the code your app shows now.</p>',
    ]);
  });

  it("says a malformed code was the wrong shape, never that it did not match", async () => {
    const options = optionsWith(totpServices);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);

    const html = await (await app.request("/account/totp", formBody({ code: "12ab" }))).text();
    expect(elementsOf(html, "p", 'data-slot="field-error"')).toEqual([
      '<p data-slot="field-error" class="text-sm font-normal text-destructive-text" id="field-code-error">That code is not the shape we sent. Enter the digits exactly as they appear.</p>',
    ]);
  });

  it("reads the code at the factor's own width, so an eight-digit app's six-digit code is the wrong shape", async () => {
    const wide = { ...totpService, codeDigits: 8 } as AuthSecondFactorService;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([wide]),
      }),
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);
    const refusalOf = async (code: string) =>
      textOf(await (await app.request("/account/totp", formBody({ code }))).text(), "p", 'data-slot="field-error"');
    expect({ eight: await refusalOf("12345678"), six: await refusalOf("123456") }).toEqual({
      eight: "That code did not match. Enter the code your app shows now.",
      six: "That code is not the shape we sent. Enter the digits exactly as they appear.",
    });
  });

  it("re-renders a refused code beside the pending secret it was read from", async () => {
    const options = optionsWith(totpServices);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);

    const html = await (await app.request("/account/totp", formBody({ code: "123456" }))).text();
    expect(totpSecretOf(html)).toBe("JBSWY3DP");
  });

  it("offers to start the setup again, saying it expired and to remove the app's entry, when a refused code finds nothing pending", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering(["totp-app"]),
      }),
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);

    const res = await app.request("/account/totp", formBody({ code: "123456" }));
    const html = await res.text();
    expect({
      status: res.status,
      secret: elementOf(html, "code", 'data-ref="totp-secret"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
      begin: textOf(html, "button", 'data-ref="totp-begin"'),
      restart: textOf(elementOf(html, "div", 'data-ref="totp-restart"'), "div", 'data-slot="alert-description"'),
    }).toEqual({
      status: 422,
      secret: "",
      posts: "/account/totp/begin",
      begin: "Set up authenticator app",
      restart: "That setup expired. Remove the entry you just added to your app, then start again below.",
    });
  });

  it("returns to the account home once every enrollment row is gone", async () => {
    const options = optionsWith(totpServices);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "DELETE", "/account/totp", createTotpManageActions(options).totpRemove);

    const res = await app.request("/account/totp", { method: "DELETE" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account");
  });
});

describe("createTotpManageActions — replacing the authenticator app", () => {
  const NOW = 10_000_000;
  const FRESH_MS = 900_000;
  const PENDING = { secret: "KRSXG5CT", uri: "otpauth://totp/replace" };
  const REPLACED: AuthFactor = {
    id: "f-totp-app",
    userId: "u9",
    kind: "totp-app",
    secret: null,
    lastCounter: 41,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: NOW,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: NOW,
  };
  const TO_VERIFY = "/auth/verify?next=%2Faccount%2Ftotp%2Freplace";

  function replacePost(
    answer: Awaited<ReturnType<TotpReplaceableFactorService["completeReplacement"]>>,
    guard: { readonly freshStepUpMaxAgeMs?: number | null; readonly mounted?: boolean } = {},
    peeked: TotpAppEnrollment | null = PENDING,
    service: Partial<TotpAppFactorService> = {},
  ) {
    const calls: string[] = [];
    const totp = {
      ...createFakeFactorService("totp-app"),
      ...service,
      beginReplacement: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: PENDING }),
      peekReplacement: async () => ok(peeked === null ? null : { kind: "totp-app" as const, expiresAt: NOW, options: peeked }),
      completeReplacement: async (userId: string, presented: string) => {
        calls.push(`complete:${userId}:${presented}`);
        return answer;
      },
    } as TotpReplaceableFactorService;
    const store = createFakeFactorStore(["totp-app"]);
    const notices = createFakeSecurityNotices();
    const services = createFakeAuthServices({
      sessions: actionSessions,
      notices,
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(store, { primary: createFakeFactorService("email-otp"), second: createFakeSecondFactorOffering([totp]) }),
      enrollments: store,
    });
    const options = postingOptions({ resolveServices: () => services, now: () => NOW });
    const freshStepUp = requireFreshStepUp({
      stepUpPath: options.paths.auth.verify.show(),
      now: () => NOW,
      ...(guard.freshStepUpMaxAgeMs === undefined ? {} : { freshStepUpMaxAgeMs: guard.freshStepUpMaxAgeMs }),
    });
    const request = async (seed: Seed, code = "123456") => {
      const app = actionApp(seed);
      if (guard.mounted !== false)
        app.use(
          "*",
          seededRequireAuth(() => NOW),
          freshStepUp,
        );
      mounted(app, "POST", "/account/totp/replace", createTotpManageActions(options).totpReplaceConfirm);
      return app.request("/account/totp/replace", formBody({ code }));
    };
    return { calls, notices, request };
  }

  const fresh: Seed = { userId: "u9", stepUpAt: NOW - 1 };
  const answerOf = (res: Response) => ({ status: res.status, location: res.headers.get("location") });

  it("returns to the authenticator page on a correct code, telling the holder once and confirming the replacement there", async () => {
    const { notices, request } = replacePost(ok(REPLACED));
    const flashed: unknown[] = [];
    expect({ answer: answerOf(await request({ ...fresh, flashed })), sent: notices.sent, flashed }).toEqual({
      answer: { status: 303, location: "/account/totp" },
      sent: [{ to: "grace@example.com", notice: { type: "factor-replaced", factorKind: "totp-app", at: NOW } }],
      flashed: ["totp-replaced"],
    });
  });

  it("reads the code at the width the factor asks for, not at a constant", async () => {
    const { calls, request } = replacePost(ok(REPLACED), {}, PENDING, { codeDigits: 8 });
    const statuses = [(await request(fresh, "123456")).status, (await request(fresh, "12345678")).status];
    expect({ statuses, calls }).toEqual({ statuses: [422, 303], calls: ["complete:u9:12345678"] });
  });

  it("answers 404 where the deployment's authenticator app replaces nothing", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["totp-app"], [], createFakeFactorStore(["totp-app"])),
    });
    const app = mounted(
      withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })),
      "POST",
      "/account/totp/replace",
      createTotpManageActions(options).totpReplaceConfirm,
    );
    expect((await app.request("/account/totp/replace", formBody({ code: "123456" }))).status).toBe(404);
  });

  it("flashes nothing on a refused code, which re-renders the page", async () => {
    const flashed: unknown[] = [];
    await replacePost(err("unrecognized")).request({ ...fresh, flashed });
    expect(flashed).toEqual([undefined]);
  });

  it("re-renders at 422 on a wrong code, with the same pending secret still shown and nothing sent", async () => {
    const { notices, request } = replacePost(err("unrecognized"));
    const res = await request(fresh);
    const html = await res.text();
    expect({ status: res.status, secret: totpSecretOf(html), error: textOf(html, "p", 'data-slot="field-error"'), sent: notices.sent }).toEqual({
      status: 422,
      secret: PENDING.secret,
      error: "That code did not match. Enter the code your app shows now.",
      sent: [],
    });
  });

  it("offers to start again, telling the user to drop the added entry, once the pending secret was spent or lapsed", async () => {
    const reasons: AuthFactorReason[] = ["too-many-attempts", "expired"];
    const answers = [];
    for (const reason of reasons) {
      const res = await replacePost(err(reason), {}, null).request(fresh);
      const html = await res.text();
      answers.push({
        status: res.status,
        secret: elementOf(html, "code", 'data-ref="totp-secret"'),
        posts: attrOf(html, 'data-slot="form"', "action"),
        begin: textOf(html, "button", 'data-ref="totp-begin"'),
        restart: textOf(elementOf(html, "div", 'data-ref="totp-restart"'), "div", 'data-slot="alert-description"'),
      });
    }
    const restarted = {
      status: 422,
      secret: "",
      posts: "/account/totp/replace/begin",
      begin: "Set up the new app",
      restart: "That setup expired. Remove the entry you just added to your app, then start again below.",
    };
    expect(answers).toEqual([restarted, restarted]);
  });

  it("offers to start again, not to retype, when a malformed code reaches a replacement whose pending secret lapsed", async () => {
    const res = await replacePost(err("unrecognized"), {}, null).request(fresh, "12345");
    const html = await res.text();
    expect({
      status: res.status,
      codeField: elementOf(html, "input", 'name="code"'),
      posts: attrOf(html, 'data-slot="form"', "action"),
      restart: textOf(elementOf(html, "div", 'data-ref="totp-restart"'), "div", 'data-slot="alert-description"'),
    }).toEqual({ status: 422, codeField: "", posts: "/account/totp/replace/begin", restart: AUTH_TOTP_SETUP_RESTARTED });
  });

  it("lands on the authenticator page flagged removed, sending nothing, when the row went before the commit", async () => {
    const { notices, request } = replacePost(err("not-enrolled"));
    expect({ answer: answerOf(await request(fresh)), sent: notices.sent }).toEqual({
      answer: { status: 303, location: "/account/totp?removed=1" },
      sent: [],
    });
  });

  it("answers 503 when the store behind the commit is down", async () => {
    const { notices, request } = replacePost(err("unavailable"));
    expect({ status: (await request(fresh)).status, sent: notices.sent }).toEqual({ status: 503, sent: [] });
  });

  it("sends a stale step-up to verify, returning to the replacement, wherever the guard does not refuse it first", async () => {
    const answers = [];
    const calls = [];
    for (const [guard, seed] of [
      [{ freshStepUpMaxAgeMs: null }, { userId: "u9" }],
      [{ mounted: false }, fresh],
    ] as const) {
      const post = replacePost(ok(REPLACED), guard);
      answers.push(answerOf(await post.request(seed)));
      calls.push(...post.calls);
    }
    expect({ answers, calls }).toEqual({
      answers: [
        { status: 303, location: TO_VERIFY },
        { status: 303, location: TO_VERIFY },
      ],
      calls: [],
    });
  });

  it("is refused by the guard itself for a step-up outside the default window", async () => {
    const { calls, request } = replacePost(ok(REPLACED));
    const res = await request({ userId: "u9", stepUpAt: NOW - FRESH_MS - 1 });
    expect({ status: res.status, location: res.headers.get("location"), calls }).toEqual({ status: 303, location: "/auth/verify", calls: [] });
  });
});

describe("createTotpManageActions — beginning a setup", () => {
  const NOW = 10_000_000;
  const FRESH_MS = 900_000;
  const BEGUN = { kind: "totp-app" as const, expiresAt: NOW };
  type Begin = "totpBegin" | "totpReplaceBegin";
  const PATHS: Readonly<Record<Begin, string>> = { totpBegin: "/account/totp/begin", totpReplaceBegin: "/account/totp/replace/begin" };

  function beginPost(
    begin: Begin,
    answers: { readonly enroll?: AuthFactorReason; readonly replace?: AuthFactorReason } = {},
    guard: { readonly freshStepUpMaxAgeMs?: number | null; readonly mounted?: boolean } = {},
    without: readonly ("peekEnrollment" | "peekReplacement")[] = [],
  ) {
    const calls: string[] = [];
    const totp = {
      ...createFakeFactorService("totp-app"),
      beginEnrollment: async (userId: string) => {
        calls.push(`enroll:${userId}`);
        return answers.enroll === undefined ? ok(BEGUN) : err(answers.enroll);
      },
      beginReplacement: async (userId: string, _at: number, caller: AuthFactorCaller) => {
        calls.push(`replace:${userId}:${caller.sessionTokenHash === null ? "no-keep" : "keep"}`);
        return answers.replace === undefined ? ok(BEGUN) : err(answers.replace);
      },
      peekReplacement: async () => ok(null),
      completeReplacement: async () => err("unavailable" as const),
    } as Partial<TotpReplaceableFactorService>;
    for (const member of without) delete totp[member];
    const store = createFakeFactorStore(["totp-app"]);
    const services = createFakeAuthServices({
      sessions: actionSessions,
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp as AuthSecondFactorService]),
      }),
      enrollments: store,
    });
    const options = postingOptions({ resolveServices: () => services, now: () => NOW });
    const freshStepUp = requireFreshStepUp({
      stepUpPath: options.paths.auth.verify.show(),
      now: () => NOW,
      ...(guard.freshStepUpMaxAgeMs === undefined ? {} : { freshStepUpMaxAgeMs: guard.freshStepUpMaxAgeMs }),
    });
    const request = async (seed: Seed) => {
      const app = actionApp(seed);
      if (guard.mounted !== false)
        app.use(
          "*",
          seededRequireAuth(() => NOW),
          freshStepUp,
        );
      mounted(app, "POST", PATHS[begin], createTotpManageActions(options)[begin]);
      const res = await app.request(PATHS[begin], formBody({}));
      return { status: res.status, location: res.headers.get("location") };
    };
    return { calls, request };
  }

  const fresh: Seed = { userId: "u9", stepUpAt: NOW - 1 };

  it("begins an enrollment once and returns to the authenticator page, an enrolled account included", async () => {
    const begun = beginPost("totpBegin");
    const enrolled = beginPost("totpBegin", { enroll: "already-enrolled" });
    expect([
      { answer: await begun.request(fresh), calls: begun.calls },
      { answer: await enrolled.request(fresh), calls: enrolled.calls },
    ]).toEqual([
      { answer: { status: 303, location: "/account/totp" }, calls: ["enroll:u9"] },
      { answer: { status: 303, location: "/account/totp" }, calls: ["enroll:u9"] },
    ]);
  });

  it("begins a replacement once for this session and returns to the replacement page", async () => {
    const { calls, request } = beginPost("totpReplaceBegin");
    expect({ answer: await request(fresh), calls }).toEqual({
      answer: { status: 303, location: "/account/totp/replace" },
      calls: ["replace:u9:keep"],
    });
  });

  it("sends a replacement begun with nothing enrolled to the authenticator page", async () => {
    expect(await beginPost("totpReplaceBegin", { replace: "not-enrolled" }).request(fresh)).toEqual({ status: 303, location: "/account/totp" });
  });

  it("answers 503 when either begin cannot reach its store", async () => {
    const answers = [
      await beginPost("totpBegin", { enroll: "unavailable" }).request(fresh),
      await beginPost("totpReplaceBegin", { replace: "unavailable" }).request(fresh),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([503, 503]);
  });

  it("answers 404 and begins nothing where the offered app cannot show what a begin would leave pending", async () => {
    const posts = [
      beginPost("totpBegin", {}, {}, ["peekEnrollment"]),
      beginPost("totpReplaceBegin", {}, {}, ["peekEnrollment"]),
      beginPost("totpReplaceBegin", {}, {}, ["peekReplacement"]),
    ];
    const answers = [];
    for (const post of posts) answers.push({ status: (await post.request(fresh)).status, calls: post.calls });
    expect(answers).toEqual([
      { status: 404, calls: [] },
      { status: 404, calls: [] },
      { status: 404, calls: [] },
    ]);
  });

  it("sends an anonymous begin to sign-in without beginning anything", async () => {
    const answers = [];
    const calls = [];
    for (const begin of ["totpBegin", "totpReplaceBegin"] as const) {
      const post = beginPost(begin, {}, { mounted: false });
      answers.push(await post.request({}));
      calls.push(...post.calls);
    }
    expect({ answers, calls }).toEqual({
      answers: [
        { status: 303, location: "/auth/signin" },
        { status: 303, location: "/auth/signin" },
      ],
      calls: [],
    });
  });

  it("sends a stale step-up to verify, returning to the page, wherever the guard does not refuse it first", async () => {
    const answers = [];
    const calls = [];
    for (const begin of ["totpBegin", "totpReplaceBegin"] as const) {
      for (const [guard, seed] of [
        [{ freshStepUpMaxAgeMs: null }, { userId: "u9" }],
        [{ mounted: false }, fresh],
      ] as const) {
        const post = beginPost(begin, {}, guard);
        answers.push(await post.request(seed));
        calls.push(...post.calls);
      }
    }
    const toTotp = { status: 303, location: "/auth/verify?next=%2Faccount%2Ftotp" };
    const toReplace = { status: 303, location: "/auth/verify?next=%2Faccount%2Ftotp%2Freplace" };
    expect({ answers, calls }).toEqual({ answers: [toTotp, toTotp, toReplace, toReplace], calls: [] });
  });

  it("is refused by the guard itself for a step-up outside the default window, and begins inside it", async () => {
    const answers = [];
    const calls = [];
    for (const begin of ["totpBegin", "totpReplaceBegin"] as const) {
      const stale = beginPost(begin);
      answers.push(await stale.request({ userId: "u9", stepUpAt: NOW - FRESH_MS - 1 }));
      calls.push(...stale.calls);
      const inside = beginPost(begin);
      answers.push(await inside.request({ userId: "u9", stepUpAt: NOW - FRESH_MS + 1 }));
      calls.push(...inside.calls);
    }
    expect({ answers, calls }).toEqual({
      answers: [
        { status: 303, location: "/auth/verify" },
        { status: 303, location: "/account/totp" },
        { status: 303, location: "/auth/verify" },
        { status: 303, location: "/account/totp/replace" },
      ],
      calls: ["enroll:u9", "replace:u9:keep"],
    });
  });
});

describe("removing a mandatory second factor", () => {
  const PASSKEY_REFUSAL = "Your account requires a passkey. Add another before you remove this one.";
  const TOTP_REFUSAL = "Your account requires an authenticator app, so it can&#39;t be removed. Replace it instead.";

  async function removeOnlyPasskey(mandatory: readonly AuthSecondFactorKind[]) {
    const held = new Set(["c1"]);
    const floors: unknown[] = [];
    const credentials: CredentialStore = {
      ...createFakeAuthCredentialStore([]),
      listByUser: async () => ok([...held].map((id) => createFakeAuthCredential({ id, userId: "u9" }))),
      removeForUser: async (id, _userId, _at, _origin, floor) => {
        floors.push(floor);
        if (!held.has(id)) return ok("not-found" as const);
        if (floor.includes("passkey")) return ok("second-factor-required" as const);
        held.delete(id);
        return ok("changed" as const);
      },
    };
    const enrollments = createFakeFactorStore(["passkey"]);
    const notices = createFakeSecurityNotices();
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials,
      enrollments,
      factors: createFakeFactorRegistry(["passkey", "totp-app"], mandatory, enrollments),
      notices,
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "DELETE",
      "/account/passkeys/:id",
      createPasskeyManageActions(options).passkeyRemove,
    );
    const res = await app.request("/account/passkeys/c1", { method: "DELETE" });
    const html = await res.text();
    return {
      status: res.status,
      held: [...held],
      floors,
      notices: notices.sent.length,
      error: textOf(html, "div", 'data-slot="alert-description"'),
    };
  }

  async function removeOnlyApp(mandatory: readonly AuthSecondFactorKind[]) {
    const store = createFakeFactorStore(["totp-app"]);
    let kept = true;
    const floors: unknown[] = [];
    const listed = async (userId: string) => (kept ? store.listByUser(userId) : ok([]));
    const totp = { ...createFakeFactorService("totp-app"), listEnrollments: listed } as AuthSecondFactorService;
    const notices = createFakeSecurityNotices();
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      enrollments: {
        ...store,
        listByUser: listed,
        remove: async ({ floor }) => {
          floors.push(floor);
          if (floor.includes("totp-app")) return ok("second-factor-required" as const);
          kept = false;
          return ok("changed" as const);
        },
      },
      factors: createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp, "passkey"], mandatory),
      }),
      notices,
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "DELETE", "/account/totp", createTotpManageActions(options).totpRemove);
    const res = await app.request("/account/totp", { method: "DELETE" });
    const html = await res.text();
    return {
      status: res.status,
      location: res.headers.get("location"),
      kept,
      floors,
      notices: notices.sent.length,
      error: textOf(html, "div", 'data-slot="alert-description"'),
    };
  }

  it("refuses the last passkey where passkeys are mandatory with a 409 re-render naming why, keeping the row and sending no notice", async () => {
    expect(await removeOnlyPasskey(["passkey"])).toEqual({ status: 409, held: ["c1"], floors: [["passkey"]], notices: 0, error: PASSKEY_REFUSAL });
  });

  it("removes the last passkey where only the authenticator app is mandatory, passing the store that floor", async () => {
    expect(await removeOnlyPasskey(["totp-app"])).toEqual({ status: 303, held: [], floors: [["totp-app"]], notices: 1, error: "" });
  });

  it("removes the last passkey where nothing is mandatory, passing the store an empty floor", async () => {
    expect(await removeOnlyPasskey([])).toEqual({ status: 303, held: [], floors: [[]], notices: 1, error: "" });
  });

  it("refuses a mandatory authenticator app with a 409 re-render naming why, keeping the row and sending no notice", async () => {
    expect(await removeOnlyApp(["totp-app"])).toEqual({
      status: 409,
      location: null,
      kept: true,
      floors: [["totp-app"]],
      notices: 0,
      error: TOTP_REFUSAL,
    });
  });

  it("removes an optional authenticator app, whether or not a passkey is mandatory beside it", async () => {
    expect([await removeOnlyApp([]), await removeOnlyApp(["passkey"])]).toEqual([
      { status: 303, location: "/account", kept: false, floors: [[]], notices: 1, error: "" },
      { status: 303, location: "/account", kept: false, floors: [["passkey"]], notices: 1, error: "" },
    ]);
  });
});

describe("createRecoveryCodeActions", () => {
  const NOW = 10_000_000;
  const FRESH_MS = 900_000;
  const ISSUED = ["AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", "GGGG-HHHH-IIII-JJJJ-KKKK-LLLL"];

  const confirmedRow = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });

  function codePages(
    holds: readonly AuthFactorKind[],
    guard: { readonly freshStepUpMaxAgeMs?: number | null; readonly mounted?: boolean } = {},
    returnParam?: string,
    refusal: AuthFactorReason = "unrecognized",
    mandatory: readonly AuthSecondFactorKind[] = [],
    codes: readonly unknown[] = ISSUED,
  ) {
    const calls: string[] = [];
    const store = createFakeFactorStore(holds);
    const recovery = {
      ...createFakeRecoveryCodeService(),
      beginEnrollment: async (userId: string, at: number) => {
        calls.push(`begin:${userId}`);
        return ok({ kind: "recovery-code" as const, expiresAt: at, options: { codes } });
      },
      completeEnrollment: async (userId: string, presented: string) => {
        calls.push(`complete:${userId}:${presented}`);
        return presented === ISSUED[1] ? ok(confirmedRow("recovery-code")) : err(refusal);
      },
    };
    const notices = createFakeSecurityNotices();
    const services = createFakeAuthServices({
      notices,
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([createFakeFactorService("totp-app"), createFakeFactorService("passkey")], mandatory, recovery),
      }),
      enrollments: store,
    });
    const options = postingOptions({ resolveServices: () => services, now: () => NOW, ...(returnParam === undefined ? {} : { returnParam }) });
    const actions = createRecoveryCodeActions(options);
    const freshStepUp = requireFreshStepUp({
      stepUpPath: options.paths.auth.verify.show(),
      now: () => NOW,
      ...(guard.freshStepUpMaxAgeMs === undefined ? {} : { freshStepUpMaxAgeMs: guard.freshStepUpMaxAgeMs }),
    });
    const app = (seed: Seed) => {
      const guardedApp = actionApp(seed);
      if (seed.userId !== undefined && guard.mounted !== false)
        guardedApp.use(
          "*",
          seededRequireAuth(() => NOW),
          freshStepUp,
        );
      const mountedApp = mounted(guardedApp, "POST", "/account/recovery-codes", actions.recoveryCodesGenerate);
      return mounted(mountedApp, "POST", "/account/recovery-codes/confirm", actions.recoveryCodesConfirm);
    };
    return { calls, app, notices };
  }

  it("answers 404 where the deployment offers no recovery codes", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const app = mounted(
      withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })),
      "POST",
      "/account/recovery-codes",
      createRecoveryCodeActions(options).recoveryCodesGenerate,
    );
    expect((await app.request("/account/recovery-codes", formBody({}))).status).toBe(404);
  });

  it("shows only the issued codes that are text", async () => {
    const { app } = codePages(["totp-app"], {}, undefined, "unrecognized", [], [...ISSUED, 7, null]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes", formBody({}));
    expect({ status: res.status, codes: recoveryCodesOf(await res.text()) }).toEqual({ status: 200, codes: ISSUED });
  });

  it("shows a freshly staged set once, uncached, to a holder of an authenticator who has just stepped up", async () => {
    const { calls, app } = codePages(["totp-app"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes", formBody({}));
    const html = await res.text();
    expect({ status: res.status, cache: res.headers.get("cache-control"), codes: recoveryCodesOf(html), calls }).toEqual({
      status: 200,
      cache: "no-store",
      codes: ISSUED,
      calls: ["begin:u9"],
    });
  });

  it.each([
    {
      label: "from the account pages lands on the account home, which confirms the saved codes",
      query: "",
      mandatory: [],
      expected: { status: 303, location: "/account", flashed: ["recovery-codes-saved"] },
    },
    {
      label: "with a `next` keeps its journey's target, flashing nothing",
      query: "?next=%2Fapp",
      mandatory: [],
      expected: { status: 303, location: "/app", flashed: [undefined] },
    },
    {
      label: "ending an onboarding keeps the settled path a sign-in lands on, flashing nothing",
      query: "",
      mandatory: ["totp-app"],
      expected: { status: 303, location: "/account/passkeys", flashed: [undefined] },
    },
  ] as const)("a confirmation $label", async ({ query, mandatory, expected }) => {
    const { app } = codePages(["totp-app"], {}, undefined, "unrecognized", mandatory);
    const flashed: unknown[] = [];
    const res = await app({ userId: "u9", stepUpAt: NOW - 1, flashed }).request(
      `/account/recovery-codes/confirm${query}`,
      formBody({ code: ISSUED[1] ?? "", saved: "yes" }),
    );
    expect({ status: res.status, location: res.headers.get("location"), flashed }).toEqual(expected);
  });

  it("issues codes to a passkey holder too, since a lost passkey needs recovering as much as a lost app", async () => {
    const { calls, app } = codePages(["passkey"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes", formBody({}));
    expect({ status: res.status, calls }).toEqual({ status: 200, calls: ["begin:u9"] });
  });

  it("accepts a step-up one millisecond inside the freshness window", async () => {
    const { calls, app } = codePages(["totp-app"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - FRESH_MS + 1 }).request("/account/recovery-codes", formBody({}));
    expect({ status: res.status, calls }).toEqual({ status: 200, calls: ["begin:u9"] });
  });

  const GUARD_REFUSAL = { status: 303, location: "/auth/verify" };

  const refusals: readonly {
    label: string;
    holds: readonly AuthFactorKind[];
    seed: Seed;
    expected: { status: number; location: string | null };
  }[] = [
    {
      label: "an account holding no authenticator, whose mailbox alone must not mint a way past a second factor",
      holds: [],
      seed: { userId: "u9", stepUpAt: NOW - 1 },
      expected: { status: 409, location: null },
    },
    {
      label: "an account holding only codes, which recover nothing",
      holds: ["recovery-code"],
      seed: { userId: "u9", stepUpAt: NOW - 1 },
      expected: { status: 409, location: null },
    },
    { label: "a session that never stepped up", holds: ["totp-app"], seed: { userId: "u9" }, expected: GUARD_REFUSAL },
    {
      label: "a step-up exactly as old as the freshness window",
      holds: ["totp-app"],
      seed: { userId: "u9", stepUpAt: NOW - FRESH_MS },
      expected: GUARD_REFUSAL,
    },
    { label: "a step-up dated into the future", holds: ["totp-app"], seed: { userId: "u9", stepUpAt: NOW + 1 }, expected: GUARD_REFUSAL },
    { label: "an anonymous request", holds: ["totp-app"], seed: {}, expected: { status: 303, location: "/auth/signin" } },
  ];

  for (const { label, holds, seed, expected } of refusals) {
    it(`refuses both code POSTs to ${label}, staging and confirming nothing`, async () => {
      const { calls, app } = codePages(holds);
      const mountedApp = app(seed);
      const answers = [];
      for (const [path, fields] of [
        ["/account/recovery-codes", {}],
        ["/account/recovery-codes/confirm", { code: ISSUED[1] ?? "", saved: "yes" }],
      ] as const) {
        const res = await mountedApp.request(path, formBody(fields));
        answers.push({ status: res.status, location: res.headers.get("location") });
      }
      expect({ answers, calls }).toEqual({ answers: [expected, expected], calls: [] });
    });
  }

  const TO_VERIFY = { status: 303, location: "/auth/verify?next=%2Faccount%2Frecovery-codes" };
  const ADMITTED = {
    answers: [
      { status: 200, location: null },
      { status: 303, location: "/app" },
    ],
    calls: ["begin:u9", `complete:u9:${ISSUED[1]}`],
  };
  const TO_VERIFY_KEEPING_NEXT = { status: 303, location: "/auth/verify?next=%2Faccount%2Frecovery-codes%3Fnext%3D%252Fapp" };
  const REFUSED = { answers: [TO_VERIFY, TO_VERIFY_KEEPING_NEXT], calls: [] };
  const GUARD_REFUSED = { answers: [GUARD_REFUSAL, GUARD_REFUSAL], calls: [] };
  const MINUTE = 60_000;

  const windows: readonly {
    label: string;
    guard: { readonly freshStepUpMaxAgeMs?: number | null; readonly mounted?: boolean };
    seed: Seed;
    expected: typeof ADMITTED | typeof REFUSED | typeof GUARD_REFUSED;
  }[] = [
    {
      label: "refuses a 10-minute-old step-up under a configured 60 s window",
      guard: { freshStepUpMaxAgeMs: MINUTE },
      seed: { userId: "u9", stepUpAt: NOW - 10 * MINUTE },
      expected: GUARD_REFUSED,
    },
    {
      label: "admits a step-up one millisecond inside a configured 60 s window",
      guard: { freshStepUpMaxAgeMs: MINUTE },
      seed: { userId: "u9", stepUpAt: NOW - MINUTE + 1 },
      expected: ADMITTED,
    },
    {
      label: "admits a step-up one millisecond inside the default 15-minute window",
      guard: {},
      seed: { userId: "u9", stepUpAt: NOW - FRESH_MS + 1 },
      expected: ADMITTED,
    },
    {
      label: "refuses a step-up one millisecond outside the default 15-minute window",
      guard: {},
      seed: { userId: "u9", stepUpAt: NOW - FRESH_MS - 1 },
      expected: GUARD_REFUSED,
    },
    {
      label: "admits a day-old step-up in this session when the window is `null`",
      guard: { freshStepUpMaxAgeMs: null },
      seed: { userId: "u9", stepUpAt: NOW - 24 * 60 * MINUTE },
      expected: ADMITTED,
    },
    {
      label: "refuses a session that never stepped up when the window is `null`",
      guard: { freshStepUpMaxAgeMs: null },
      seed: { userId: "u9" },
      expected: REFUSED,
    },
    {
      label: "refuses even a just-made step-up when `requireFreshStepUp` published no window",
      guard: { mounted: false },
      seed: { userId: "u9", stepUpAt: NOW - 1 },
      expected: REFUSED,
    },
  ];

  for (const { label, guard, seed, expected } of windows) {
    it(`${label}, on both code POSTs`, async () => {
      const { calls, app } = codePages(["totp-app"], guard);
      const mountedApp = app(seed);
      const answers = [];
      for (const [path, fields] of [
        ["/account/recovery-codes", {}],
        ["/account/recovery-codes/confirm?next=%2Fapp", { code: ISSUED[1] ?? "", saved: "yes" }],
      ] as const) {
        const res = await mountedApp.request(path, formBody(fields));
        answers.push({ status: res.status, location: res.headers.get("location") });
      }
      expect({ answers, calls }).toEqual(expected);
    });
  }

  it("carries the return-to onto verify under the parameter the mount renamed it to, on both code POSTs", async () => {
    const { calls, app } = codePages(["totp-app"], { mounted: false }, "back");
    const mountedApp = app({ userId: "u9", stepUpAt: NOW - 1 });
    const answers = [];
    for (const [path, fields] of [
      ["/account/recovery-codes", {}],
      ["/account/recovery-codes/confirm", { code: ISSUED[1] ?? "", saved: "yes" }],
    ] as const) {
      const res = await mountedApp.request(path, formBody(fields));
      answers.push({ status: res.status, location: res.headers.get("location") });
    }
    const toVerify = { status: 303, location: "/auth/verify?back=%2Faccount%2Frecovery-codes" };
    expect({ answers, calls }).toEqual({ answers: [toVerify, toVerify], calls: [] });
  });

  it.each([
    ["keeps the codes page's own `next` through verify", "?next=%2Fnotes", "/auth/verify?next=%2Faccount%2Frecovery-codes%3Fnext%3D%252Fnotes"],
    ["returns to the bare codes page when it carried no `next`", "", "/auth/verify?next=%2Faccount%2Frecovery-codes"],
    [
      "drops an off-origin `next` rather than carry it through verify",
      "?next=https%3A%2F%2Fevil.example",
      "/auth/verify?next=%2Faccount%2Frecovery-codes",
    ],
  ])("on a stale step-up, a generate POST %s", async (_label, query, location) => {
    const { calls, app } = codePages(["totp-app"], { mounted: false });
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request(`/account/recovery-codes${query}`, formBody({}));
    expect({ status: res.status, location: res.headers.get("location"), calls }).toEqual({ status: 303, location, calls: [] });
  });

  it("names why an account without an authenticator is refused codes", async () => {
    const { app } = codePages([]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes", formBody({}));
    expect(await res.text()).toBe("Recovery codes are issued only to an account holding an authenticator app or a passkey.");
  });

  it("confirms the staged set once the box is selected, by the code the page posted back, and follows the return-to", async () => {
    const { calls, app } = codePages(["totp-app"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request(
      "/account/recovery-codes/confirm?next=%2Fapp",
      formBody({ code: ISSUED[1] ?? "", saved: "yes" }),
    );
    expect({ status: res.status, location: res.headers.get("location"), calls }).toEqual({
      status: 303,
      location: "/app",
      calls: [`complete:u9:${ISSUED[1]}`],
    });
  });

  it("tells the account holder a new set was issued once it is confirmed, and nothing when the confirmation is refused", async () => {
    const accepted = codePages(["totp-app"]);
    await accepted
      .app({ userId: "u9", stepUpAt: NOW - 1 })
      .request("/account/recovery-codes/confirm", formBody({ code: ISSUED[1] ?? "", saved: "yes" }));
    const refused = codePages(["totp-app"]);
    await refused
      .app({ userId: "u9", stepUpAt: NOW - 1 })
      .request("/account/recovery-codes/confirm", formBody({ code: ISSUED[0] ?? "", saved: "yes" }));
    const cleared = codePages(["totp-app"]);
    await cleared.app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes/confirm", formBody({ code: ISSUED[1] ?? "" }));
    expect({ accepted: accepted.notices.sent, refused: refused.notices.sent, cleared: cleared.notices.sent }).toEqual({
      accepted: [{ to: signedIn.email, notice: { type: "recovery-codes-issued", factorKind: "recovery-code", at: NOW } }],
      refused: [],
      cleared: [],
    });
  });

  it("refuses Continue at 422 without the box selected, confirming nothing and showing no code again, and keeps the set named", async () => {
    const { calls, app } = codePages(["totp-app"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request(
      "/account/recovery-codes/confirm?next=%2Fapp",
      formBody({ code: ` ${ISSUED[1]} ` }),
    );
    const html = await res.text();
    const form = elementOf(html, "form", 'action="/account/recovery-codes/confirm?next=%2Fapp"');
    expect({
      status: res.status,
      error: textOf(html, "p", 'id="field-saved-error"').replace(/<[^>]*>/g, ""),
      named: attrOf(form, 'name="code"', "value"),
      codes: recoveryCodesOf(html),
      calls,
    }).toEqual({ status: 422, error: "Select the box once you have saved your recovery codes.", named: ISSUED[1], codes: [], calls: [] });
  });

  it("confirms the re-posted set once the box is selected after a refusal", async () => {
    const { calls, app } = codePages(["totp-app"]);
    const mountedApp = app({ userId: "u9", stepUpAt: NOW - 1 });
    const refused = await (await mountedApp.request("/account/recovery-codes/confirm", formBody({ code: ISSUED[1] ?? "" }))).text();
    const named = attrOf(elementOf(refused, "form", 'action="/account/recovery-codes/confirm"'), 'name="code"', "value");
    const res = await mountedApp.request("/account/recovery-codes/confirm", formBody({ code: named, saved: "yes" }));
    expect({ status: res.status, calls }).toEqual({ status: 303, calls: [`complete:u9:${ISSUED[1]}`] });
  });

  const LAPSED = "These codes are no longer waiting to be saved. Generate a new set.";

  it.each([
    ["a box carrying any value but yes", { code: ISSUED[1] ?? "", saved: "on" }],
    ["a confirmation naming no set", { saved: "yes" }],
    ["an over-long code, before the factor spends an attempt on it", { code: "A".repeat(65), saved: "yes" }],
  ])("refuses %s as unreadable at 422, confirming nothing and offering a new set", async (_label, fields) => {
    const { calls, app } = codePages(["totp-app"]);
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request("/account/recovery-codes/confirm", formBody(fields));
    const html = await res.text();
    expect({
      status: res.status,
      error: textOf(html, "div", 'data-slot="alert-description"'),
      confirm: elementsOf(html, "form", 'action="/account/recovery-codes/confirm"'),
      generate: elementsOf(html, "form", 'action="/account/recovery-codes"').length,
      calls,
    }).toEqual({ status: 422, error: LAPSED, confirm: [], generate: 1, calls: [] });
  });

  it.each(["unrecognized", "expired", "too-many-attempts", "not-enrolled"] as const)(
    "says the new codes were not saved, at 422 with no code and a new set offered, when the factor answers %s",
    async (reason) => {
      const { calls, app } = codePages(["totp-app"], {}, undefined, reason);
      const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request(
        "/account/recovery-codes/confirm",
        formBody({ code: ISSUED[0] ?? "", saved: "yes" }),
      );
      const html = await res.text();
      expect({
        status: res.status,
        title: textOf(html, "div", 'data-slot="alert-title"'),
        error: textOf(html, "div", 'data-slot="alert-description"'),
        codes: recoveryCodesOf(html),
        confirm: elementsOf(html, "form", 'action="/account/recovery-codes/confirm"'),
        generate: elementsOf(html, "form", 'action="/account/recovery-codes"').length,
        calls,
      }).toEqual({
        status: 422,
        title: "Your new codes were not saved",
        error: LAPSED,
        codes: [],
        confirm: [],
        generate: 1,
        calls: [`complete:u9:${ISSUED[0]}`],
      });
    },
  );

  it("answers 503 when the factor cannot be read, rather than tell the user a set they saved has lapsed", async () => {
    const { app } = codePages(["totp-app"], {}, undefined, "unavailable");
    const res = await app({ userId: "u9", stepUpAt: NOW - 1 }).request(
      "/account/recovery-codes/confirm",
      formBody({ code: ISSUED[0] ?? "", saved: "yes" }),
    );
    expect(res.status).toBe(503);
  });
});

describe("createAdminUserActions — resetFactors", () => {
  const target = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const actor = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });

  function resetApp(seed: Seed, outcome: "changed" | "not-found" = "changed", app: Forge = actionApp(seed)) {
    const resets: string[] = [];
    const actors: string[] = [];
    const notices = createFakeSecurityNotices();
    const admin = createFakeAdminUserStore([target, actor], {
      resetFactors: async ({ id, at, adminId }) => {
        resets.push(`${id}@${at}`);
        actors.push(adminId);
        return ok(outcome);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([target, actor]), admin, notices });
    return { resets, actors, notices, app: mounted(app, "POST", "/admin/users/:id/factors/reset", createAdminUserActions(options).resetFactors) };
  }

  const answerOf = async (res: Response) => ({ status: res.status, location: res.headers.get("location") });

  it("clears another account's factors and returns to its factors panel", async () => {
    const { resets, app } = resetApp({ fresh: true, userId: "u9", admin: true });
    const res = await app.request("/admin/users/u2/factors/reset", formBody({}));
    expect({ answer: await answerOf(res), resets }).toEqual({ answer: { status: 303, location: "/admin/users/u2/factors" }, resets: ["u2@1000"] });
  });

  it("resets the stored id where the route spells it in upper case", async () => {
    const { resets, app } = resetApp({ fresh: true, userId: "u9", admin: true });
    await app.request("/admin/users/U2/factors/reset", formBody({}));
    expect(resets).toEqual(["u2@1000"]);
  });

  it("records the acting administrator on the reset and tells the account's own address, and tells nobody of a reset that found no account", async () => {
    const done = resetApp({ fresh: true, userId: "u9", admin: true });
    await done.app.request("/admin/users/u2/factors/reset", formBody({}));
    const gone = resetApp({ fresh: true, userId: "u9", admin: true }, "not-found");
    await gone.app.request("/admin/users/u2/factors/reset", formBody({}));
    expect({ actors: done.actors, sent: done.notices.sent, gone: gone.notices.sent }).toEqual({
      actors: ["u9"],
      sent: [{ to: "member@example.com", notice: { type: "factors-reset", factorKind: null, at: 1_000 } }],
      gone: [],
    });
  });

  it("refuses a signed-in non-administrator with a plain-text 403 without resetting anything", async () => {
    const { resets, app } = resetApp({ userId: "u9", admin: false });
    const res = await app.request("/admin/users/u2/factors/reset", formBody({}));
    expect({ status: res.status, body: await res.text(), resets }).toEqual({ status: 403, body: "Forbidden", resets: [] });
  });

  it("refuses a non-administrator through the `onRefuse` given only to `createAuthGuards`, without resetting anything", async () => {
    const refusals: Refusal[] = [];
    const onRefuse = (c: AppContext, refusal: Refusal) => (refusals.push(refusal), new Response(`admin only: ${c.url.pathname}`, { status: 403 }));
    const seed = { userId: "u9", admin: true };
    const { resets, app } = resetApp(seed, "changed", demotedBehindAdminChain(actionApp(seed), onRefuse));
    const res = await app.request("/admin/users/u2/factors/reset", formBody({}));
    expect({ status: res.status, body: await res.text(), resets, refusals }).toEqual({
      status: 403,
      body: "admin only: /admin/users/u2/factors/reset",
      resets: [],
      refusals: [{ guard: "admin", status: 403 }],
    });
  });

  it("refuses an administrator resetting their own account at 409, whatever case the id is spelled in", async () => {
    const { resets, app } = resetApp({ fresh: true, userId: "u9", admin: true });
    const answers = [
      await adminRefusalOf(await app.request("/admin/users/u9/factors/reset", formBody({}))),
      await adminRefusalOf(await app.request("/admin/users/U9/factors/reset", formBody({}))),
    ];
    const self = { status: 409, reason: SELF_REFUSAL };
    expect({ answers, resets }).toEqual({ answers: [self, self], resets: [] });
  });

  it("answers 404 for an account that is not there, before any write, with the factors panel naming the refusal", async () => {
    const { resets, app } = resetApp({ fresh: true, userId: "u9", admin: true });
    const res = await app.request("/admin/users/u404/factors/reset", formBody({}));
    expect({ answer: await adminRefusalOf(res), resets }).toEqual({ answer: { status: 404, reason: GONE_REFUSAL }, resets: [] });
  });

  it("answers each refusal with the factors panel its forms target, never the account's edit card", async () => {
    const { app } = resetApp({ fresh: true, userId: "u9", admin: true });
    const bodies = await Promise.all(
      ["/admin/users/u404/factors/reset", "/admin/users/u9/factors/reset"].map(async (path) => (await app.request(path, formBody({}))).text()),
    );
    expect(bodies.map((html) => [elementsOf(html, "main", 'id="auth-factors"').length, tagOf(html, `id="${AUTH_ADMIN_USER_EDIT_ID}"`)])).toEqual([
      [1, ""],
      [1, ""],
    ]);
  });

  it("answers 404 when the account went between the read and the write", async () => {
    const { app } = resetApp({ fresh: true, userId: "u9", admin: true }, "not-found");
    expect(await adminRefusalOf(await app.request("/admin/users/u2/factors/reset", formBody({})))).toEqual({ status: 404, reason: GONE_REFUSAL });
  });

  it("sends an anonymous request to sign-in", async () => {
    const { resets, app } = resetApp({});
    const res = await app.request("/admin/users/u2/factors/reset", formBody({}));
    expect({ answer: await answerOf(res), resets }).toEqual({ answer: { status: 303, location: "/auth/signin" }, resets: [] });
  });
});

describe("createAdminUserActions — clearLocks", () => {
  const target = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const actor = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });

  function unlockApp(seed: Seed, outcome: AuthStoreResult<AdminUserOutcome> = ok("changed")) {
    const cleared: string[] = [];
    const notices = createFakeSecurityNotices();
    const admin = createFakeAdminUserStore([target, actor], {
      clearLocks: async ({ id, at, adminId }) => {
        cleared.push(`${id}@${at} by ${adminId}`);
        return outcome;
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([target, actor]), admin, notices });
    return {
      cleared,
      notices,
      app: mounted(actionApp(seed), "POST", "/admin/users/:id/factors/unlock", createAdminUserActions(options).clearLocks),
    };
  }

  const answerOf = async (res: Response) => ({ status: res.status, location: res.headers.get("location") });

  it("clears another account's locks as the acting administrator, tells its own address, and returns to its factors panel", async () => {
    const { cleared, notices, app } = unlockApp({ fresh: true, userId: "u9", admin: true });
    const res = await app.request("/admin/users/u2/factors/unlock", formBody({}));
    expect({ answer: await answerOf(res), cleared, sent: notices.sent }).toEqual({
      answer: { status: 303, location: "/admin/users/u2/factors" },
      cleared: ["u2@1000 by u9"],
      sent: [{ to: "member@example.com", notice: { type: "locks-cleared", factorKind: null, at: 1_000 } }],
    });
  });

  it("clears the locks of the stored id where the route spells it in upper case", async () => {
    const { cleared, app } = unlockApp({ fresh: true, userId: "u9", admin: true });
    await app.request("/admin/users/U2/factors/unlock", formBody({}));
    expect(cleared).toEqual(["u2@1000 by u9"]);
  });

  it("returns to the factors panel and tells nobody when the account held no lock", async () => {
    const { cleared, notices, app } = unlockApp({ fresh: true, userId: "u9", admin: true }, ok("unchanged"));
    const res = await app.request("/admin/users/u2/factors/unlock", formBody({}));
    expect({ answer: await answerOf(res), cleared, sent: notices.sent }).toEqual({
      answer: { status: 303, location: "/admin/users/u2/factors" },
      cleared: ["u2@1000 by u9"],
      sent: [],
    });
  });

  it("refuses an administrator clearing their own locks at 409, whatever case the id is spelled in, and admits another account's id", async () => {
    const { cleared, app } = unlockApp({ fresh: true, userId: "u9", admin: true });
    const answers = [
      await adminRefusalOf(await app.request("/admin/users/u9/factors/unlock", formBody({}))),
      await adminRefusalOf(await app.request("/admin/users/U9/factors/unlock", formBody({}))),
      await adminRefusalOf(await app.request("/admin/users/u2/factors/unlock", formBody({}))),
    ];
    const self = { status: 409, reason: SELF_REFUSAL };
    expect({ answers, cleared }).toEqual({ answers: [self, self, { status: 303, reason: "" }], cleared: ["u2@1000 by u9"] });
  });

  it("refuses a signed-in non-administrator with a plain-text 403 without clearing anything", async () => {
    const { cleared, notices, app } = unlockApp({ userId: "u9", admin: false });
    const res = await app.request("/admin/users/u2/factors/unlock", formBody({}));
    expect({ status: res.status, body: await res.text(), cleared, sent: notices.sent }).toEqual({
      status: 403,
      body: "Forbidden",
      cleared: [],
      sent: [],
    });
  });

  it("answers 404 for an account that is not there before any write, and for one that went between the read and the write", async () => {
    const absent = unlockApp({ fresh: true, userId: "u9", admin: true });
    const gone = unlockApp({ fresh: true, userId: "u9", admin: true }, ok("not-found"));
    expect({
      absent: await adminRefusalOf(await absent.app.request("/admin/users/u404/factors/unlock", formBody({}))),
      absentCleared: absent.cleared,
      gone: await adminRefusalOf(await gone.app.request("/admin/users/u2/factors/unlock", formBody({}))),
      goneSent: gone.notices.sent,
    }).toEqual({ absent: { status: 404, reason: GONE_REFUSAL }, absentCleared: [], gone: { status: 404, reason: GONE_REFUSAL }, goneSent: [] });
  });

  it("answers 503 and tells nobody when the store is down", async () => {
    const { notices, app } = unlockApp({ fresh: true, userId: "u9", admin: true }, err(new AuthStoreError("unavailable", "adminUsers.clearLocks")));
    const res = await app.request("/admin/users/u2/factors/unlock", formBody({}));
    expect({ status: res.status, body: await res.text(), sent: notices.sent }).toEqual({ status: 503, body: "Service Unavailable", sent: [] });
  });

  it("sends an anonymous request to sign-in", async () => {
    const { cleared, app } = unlockApp({});
    const res = await app.request("/admin/users/u2/factors/unlock", formBody({}));
    expect({ answer: await answerOf(res), cleared }).toEqual({ answer: { status: 303, location: "/auth/signin" }, cleared: [] });
  });
});

describe("createEmailChangeActions", () => {
  it("re-renders the page at 200 naming the address the confirmation actually went to", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      emailChange: createFakeAuthEmailChangeFlow({ request: async () => ok({ expiresAt: 2_000, sentTo: "current@example.com" }) }),
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "POST",
      "/account/email-change",
      createEmailChangeActions(options).emailChangeSubmit,
    );

    const res = await app.request("/account/email-change", solvedBody("auth-email-change", { email: "new@example.com" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(elementsOf(html, "div", 'data-slot="alert-description"').map((element) => element.replace(/^<div[^>]*>|<\/div>$/g, ""))).toEqual([
      "Open the link we sent to current@example.com. Until then you keep signing in with grace@example.com.",
    ]);
  });

  it("re-renders at 422 when the flow refuses the change", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "POST",
      "/account/email-change",
      createEmailChangeActions(options).emailChangeSubmit,
    );

    const res = await app.request("/account/email-change", solvedBody("auth-email-change", { email: "new@example.com" }));
    expect({ status: res.status, refusal: refusalIn(await res.text()) }).toEqual({
      status: 422,
      refusal: "We could not start that change. Check the address and try again.",
    });
  });

  it("refuses a second request inside the cooldown with the form and its notice, and mails nothing for it", async () => {
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const claims = new Map<string, number>();
    const users: UserStore = {
      ...createFakeAuthUserStore([signedIn]),
      claimEmailChange: async (id, at, cooldownMs) => {
        const last = claims.get(id);
        if (last !== undefined && last > at - cooldownMs) return ok(false);
        claims.set(id, at);
        return ok(true);
      },
    };
    const emailChange = createEmailChangeFlow({
      keys: await importAuthKeyRing(["0ebb4b947b8932ef8a3c1f23c024a2cdf4abcd964cc1d3d064e2c068e432f1cf"]),
      users,
      nonces: { markConsumed: async () => ok(true) },
      notifier: { send: async (message) => (sent.push(message), ok()) },
      defer: (work) => void deferred.push(work),
      confirmUrl: (token) => `https://app.example/account/email-change/confirm?token=${token}`,
    });
    const options = optionsWith({ users, emailChange });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "POST",
      "/account/email-change",
      createEmailChangeActions(options).emailChangeSubmit,
    );

    const first = await app.request("/account/email-change", solvedBody("auth-email-change", { email: "new@example.com" }));
    const second = await app.request("/account/email-change", solvedBody("auth-email-change", { email: "other@example.com" }));
    await Promise.all(deferred);
    const html = await second.text();

    expect({
      first: first.status,
      second: second.status,
      title: textOf(html, "div", 'data-slot="alert-title"'),
      notice: textOf(html, "div", 'data-slot="alert-description"'),
      typed: attrOf(html, 'name="email"', "value"),
      mailed: sent.map((message) => message.to),
    }).toEqual({
      first: 200,
      second: 422,
      title: "Your address was not changed",
      notice: "A change of address was requested recently. Try again in a few minutes.",
      typed: "other@example.com",
      mailed: ["grace@example.com"],
    });
  });
});

describe("createAdminUserActions", () => {
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });

  it("re-renders the account at 200 when the write went through", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([member]) });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST"));
    expect(res.status).toBe(200);
  });

  it("answers 409 with the account still rendered when the last-admin guard refuses", async () => {
    const admin = createFakeAuthUser({ id: "u2", email: "member@example.com", isAdmin: true });
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      admin: createFakeAdminUserStore([admin], { setAdmin: async () => ok("last-admin-demote" as const) }),
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "member", expectedRole: "admin" }, "POST"));
    expect(await adminRefusalOf(res)).toEqual({
      status: 409,
      reason: "This is the last admin who can still sign in — promote another admin before removing this role.",
    });
  });

  it("answers 404 for an account that is no longer there", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([]) });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "member", expectedRole: "admin" }, "POST"));
    expect(await adminRefusalOf(res)).toEqual({ status: 404, reason: "Not Found" });
  });

  it("returns to the listing once an account is deleted", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([member]) });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9", admin: true }),
      "DELETE",
      "/admin/users/:id",
      createAdminUserActions(options).remove,
    );

    const res = await app.request("/admin/users/u2", { method: "DELETE" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin/users");
  });

  it("navigates an htmx delete to the listing with HX-Redirect, which fetch cannot follow into the card", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([member]) });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9", admin: true }),
      "DELETE",
      "/admin/users/:id",
      createAdminUserActions(options).remove,
    );

    const res = await app.request("/admin/users/u2", { method: "DELETE", headers: HX_REQUEST });
    expect({ status: res.status, redirect: res.headers.get("hx-redirect"), location: res.headers.get("location") }).toEqual({
      status: 204,
      redirect: "/admin/users",
      location: null,
    });
  });

  it("refuses an administrator deactivating their own account, writing nothing", async () => {
    const self = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });
    const deactivated: string[] = [];
    const admin = createFakeAdminUserStore([self], { setDeactivated: async ({ id }) => (deactivated.push(id), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u9", formBody({ status: "deactivated", expectedStatus: "active" }, "POST"));
    expect({ answer: await adminRefusalOf(res), deactivated }).toEqual({ answer: { status: 409, reason: SELF_REFUSAL }, deactivated: [] });
  });

  it("refuses an administrator demoting their own account, writing nothing", async () => {
    const self = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });
    const demoted: string[] = [];
    const admin = createFakeAdminUserStore([self], { setAdmin: async ({ id }) => (demoted.push(id), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u9", formBody({ role: "member", expectedRole: "admin" }, "POST"));
    expect({ answer: await adminRefusalOf(res), demoted }).toEqual({ answer: { status: 409, reason: SELF_REFUSAL }, demoted: [] });
  });

  it("still lets an administrator demote somebody else", async () => {
    const self = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });
    const other = createFakeAuthUser({ id: "u2", email: "ada@example.com", isAdmin: true });
    const writes: unknown[] = [];
    const admin = createFakeAdminUserStore([self, other], { setAdmin: async (write) => (writes.push(write), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "member", expectedRole: "admin" }, "POST"));
    expect(res.status).toBe(200);
    expect(writes).toEqual([{ id: "u2", isAdmin: false, at: 1_000, adminId: "u9" }]);
  });

  it("refuses an administrator deleting their own account, which is not even reversible", async () => {
    const self = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });
    const removed: string[] = [];
    const admin = createFakeAdminUserStore([self], { remove: async ({ id }) => (removed.push(id), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9", admin: true }),
      "DELETE",
      "/admin/users/:id",
      createAdminUserActions(options).remove,
    );

    const res = await app.request("/admin/users/u9", { method: "DELETE" });
    expect({ answer: await adminRefusalOf(res), removed }).toEqual({ answer: { status: 409, reason: SELF_REFUSAL }, removed: [] });
  });

  it("still lets an administrator reactivate their own account, which locks nobody out", async () => {
    const self = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true, deactivatedAt: 1 });
    const writes: unknown[] = [];
    const admin = createFakeAdminUserStore([self], { setDeactivated: async (write) => (writes.push(write), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u9", formBody({ status: "active", expectedStatus: "deactivated" }, "POST"));
    expect(res.status).toBe(200);
    expect(writes).toEqual([{ id: "u9", deactivated: false, at: 1_000, adminId: "u9" }]);
  });

  it("refuses a self-delete whose route parameter is the acting administrator's own id uppercased", async () => {
    const self = createFakeAuthUser({ id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301", email: "grace@example.com", isAdmin: true });
    let removals = 0;
    const admin = createFakeAdminUserStore([self], {
      remove: async () => {
        removals += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([self]), admin });
    const app = mounted(
      actionApp({ fresh: true, userId: self.id, admin: true }),
      "DELETE",
      "/admin/users/:id",
      createAdminUserActions(options).remove,
    );

    const res = await app.request(`/admin/users/${self.id.toUpperCase()}`, { method: "DELETE" });
    expect({ answer: await adminRefusalOf(res), removals }).toEqual({ answer: { status: 409, reason: SELF_REFUSAL }, removals: 0 });
  });

  it("answers 409 with the account still rendered, not 503, when an app table still references the account", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      admin: createFakeAdminUserStore([member], { remove: async () => ok("referenced" as const) }),
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9", admin: true }),
      "DELETE",
      "/admin/users/:id",
      createAdminUserActions(options).remove,
    );

    const res = await app.request("/admin/users/u2", { method: "DELETE" });
    expect({
      status: res.status,
      location: res.headers.get("location"),
      reason: textOf(await res.text(), "div", 'data-slot="alert-description"'),
    }).toEqual({
      status: 409,
      location: null,
      reason: "This account still owns records in this app — remove or transfer them before deleting it.",
    });
  });
});

describe("createAdminUserActions — ending an account's sessions", () => {
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const SESSION = "01920000-0000-7000-8000-0000000000aa";
  const ONE = "/admin/users/u2/sessions/revoke";
  const ALL = "/admin/users/u2/sessions/revoke-all";

  function endingApp(
    seed: Seed = { fresh: true, userId: "u9", admin: true },
    answer: () => Promise<AuthStoreResult<AdminUserOutcome>> = async () => ok("changed"),
  ) {
    const writes: unknown[] = [];
    const notices = createFakeSecurityNotices();
    const admin = createFakeAdminUserStore([member, createFakeAuthUser({ id: "u9", email: signedIn.email, isAdmin: true })], {
      revokeSessions: async (write) => (writes.push(write), answer()),
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin, notices });
    const actions = createAdminUserActions({ ...options, now: () => 7_000 });
    const app = mounted(actionApp(seed), "POST", "/admin/users/:id/sessions/revoke", actions.revokeSession);
    return { app: mounted(app, "POST", "/admin/users/:id/sessions/revoke-all", actions.revokeSessions), writes, sent: notices.sent };
  }

  it("ends the one session its form names, or every one, returning to the account and mailing nobody", async () => {
    const { app, writes, sent } = endingApp();
    const answers = [await app.request(ONE, formBody({ session: SESSION })), await app.request(ALL, formBody({}))];
    expect({ answers: answers.map((res) => [res.status, res.headers.get("location")]), writes, sent }).toEqual({
      answers: [
        [303, "/admin/users/u2/edit"],
        [303, "/admin/users/u2/edit"],
      ],
      writes: [
        { id: "u2", at: 7_000, adminId: "u9", sessionId: SESSION },
        { id: "u2", at: 7_000, adminId: "u9" },
      ],
      sent: [],
    });
  });

  it("returns to the account where the session had already ended", async () => {
    expect((await endingApp(undefined, async () => ok("unchanged")).app.request(ONE, formBody({ session: SESSION }))).status).toBe(303);
  });

  it("refuses the administrator's own account at 409, saying where their sessions are", async () => {
    const { app } = endingApp(undefined, async () => ok("self"));
    expect(await adminRefusalOf(await app.request("/admin/users/u9/sessions/revoke-all", formBody({})))).toEqual({
      status: 409,
      reason: "These are your own sessions, so nothing was ended. End them from your account&#39;s session list.",
    });
  });

  it("refuses a session field that is no id at 422, writing nothing", async () => {
    const { app, writes } = endingApp();
    expect([(await app.request(ONE, formBody({ session: "all" }))).status, writes]).toEqual([422, []]);
  });

  it.each([
    { stored: "not-found", status: 404 },
    { stored: "actor-not-admin", status: 403 },
  ] as const)("answers $status when the store says $stored", async ({ stored, status }) => {
    const { app } = endingApp(undefined, async () => ok(stored));
    expect((await app.request(ALL, formBody({}))).status).toBe(status);
  });

  it("answers 503 when the store cannot say", async () => {
    const { app } = endingApp(undefined, async () => err(new AuthStoreError("unavailable", "test")));
    expect((await app.request(ALL, formBody({}))).status).toBe(503);
  });

  it.each([
    { who: "an anonymous visitor", seed: {}, status: 303, location: "/auth/signin" },
    { who: "a signed-in member", seed: { fresh: true, userId: "u9" }, status: 403, location: null },
    {
      who: "an administrator whose step-up is stale",
      seed: { userId: "u9", admin: true, signedInAt: Date.now() - 86_400_000, stepUpAt: Date.now() - 86_400_000 },
      status: 303,
      location: "/auth/verify?next=%2Fadmin%2Fusers%2Fu2%2Fedit",
    },
  ])("turns $who away from both writes", async ({ seed, status, location }) => {
    for (const [path, body] of [
      [ONE, { session: SESSION }],
      [ALL, {}],
    ] as const) {
      const { app, writes } = endingApp(seed);
      const res = await app.request(path, formBody(body));
      expect([res.status, res.headers.get("location"), writes]).toEqual([status, location, []]);
    }
  });
});

describe("createAdminUserActions — a page rendered before another administrator's change", () => {
  const STALE_REFUSAL = "This account changed since the page was loaded, so nothing was changed. Review it as it is now and try again.";

  function consoleOver(rendered: AuthUser) {
    const rows = [rendered];
    const writes: string[] = [];
    const notices = createFakeSecurityNotices();
    const admin = createFakeAdminUserStore(rows, {
      setAdmin: async ({ id, isAdmin }) => (writes.push(`setAdmin:${id}:${isAdmin}`), ok("changed" as const)),
      setDeactivated: async ({ id, deactivated }) => (writes.push(`setDeactivated:${id}:${deactivated}`), ok("changed" as const)),
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin, notices });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);
    mapHandler(app, "GET", "/admin/users/:id/edit", (context) => loadAdminUserEdit(getAppContext(context), options));
    return {
      app,
      writes,
      sent: notices.sent,
      changeElsewhere: (row: Partial<AuthUser>) => void (rows[0] = { ...rendered, ...row }),
      async formOf(submitRef: string): Promise<Record<string, string>> {
        const html = await (await app.request("/admin/users/u2/edit")).text();
        const form =
          elementsOf(html, "form", 'hx-post="/admin/users/u2"').find(
            (markup) => elementsOf(markup, "button", `data-ref="${submitRef}"`).length === 1,
          ) ?? "";
        const fields = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]);
        return Object.fromEntries(fields.filter(([name]) => name !== "_csrf"));
      },
    };
  }

  it("grants the role from a page rendered while the account was active, leaving another admin's deactivation in place", async () => {
    const page = consoleOver(createFakeAuthUser({ id: "u2", email: "member@example.com" }));
    const grant = await page.formOf("admin-role-submit");
    page.changeElsewhere({ deactivatedAt: 5 });

    const res = await page.app.request("/admin/users/u2", formBody(grant, "POST"));
    expect({ status: res.status, writes: page.writes, sent: page.sent.map((sent) => sent.notice.type) }).toEqual({
      status: 200,
      writes: ["setAdmin:u2:true"],
      sent: ["admin-granted"],
    });
  });

  it("deactivates from a page rendered while the account was an admin, leaving another admin's demotion in place", async () => {
    const page = consoleOver(createFakeAuthUser({ id: "u2", email: "member@example.com", isAdmin: true }));
    const deactivate = await page.formOf("admin-status-submit");
    page.changeElsewhere({ isAdmin: false });

    const res = await page.app.request("/admin/users/u2", formBody(deactivate, "POST"));
    expect({ status: res.status, writes: page.writes, sent: page.sent.map((sent) => sent.notice.type) }).toEqual({
      status: 200,
      writes: ["setDeactivated:u2:true"],
      sent: ["account-deactivated"],
    });
  });

  it("answers 409 with the account re-rendered, writing nothing, when the role changed since the page was rendered", async () => {
    const page = consoleOver(createFakeAuthUser({ id: "u2", email: "member@example.com", isAdmin: true }));
    const demote = await page.formOf("admin-role-submit");
    page.changeElsewhere({ isAdmin: false });

    const res = await page.app.request("/admin/users/u2", formBody(demote, "POST"));
    expect({ answer: await adminRefusalOf(res), writes: page.writes, sent: page.sent }).toEqual({
      answer: { status: 409, reason: STALE_REFUSAL },
      writes: [],
      sent: [],
    });
  });

  it("answers 409 with the account re-rendered, writing nothing, when the status changed since the page was rendered", async () => {
    const page = consoleOver(createFakeAuthUser({ id: "u2", email: "member@example.com" }));
    const deactivate = await page.formOf("admin-status-submit");
    page.changeElsewhere({ deactivatedAt: 5 });

    const res = await page.app.request("/admin/users/u2", formBody(deactivate, "POST"));
    expect({ answer: await adminRefusalOf(res), writes: page.writes, sent: page.sent }).toEqual({
      answer: { status: 409, reason: STALE_REFUSAL },
      writes: [],
      sent: [],
    });
  });

  it("refuses at 422 a body carrying both the role and the status, as a v0.8.4 form did, writing neither", async () => {
    const page = consoleOver(createFakeAuthUser({ id: "u2", email: "member@example.com", deactivatedAt: 5 }));

    const res = await page.app.request("/admin/users/u2", formBody({ role: "admin", status: "active" }, "POST"));
    expect({ status: res.status, writes: page.writes }).toEqual({ status: 422, writes: [] });
  });
});

describe("createAdminUserActions — the write path refuses an unprivileged request of its own accord", () => {
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });

  it("redirects an anonymous POST to sign-in rather than writing the role it carries", async () => {
    let writes = 0;
    const admin = createFakeAdminUserStore([member], {
      setAdmin: async () => {
        writes += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
    const app = mounted(actionApp(), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST"));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
    expect(writes).toBe(0);
  });

  it("redirects an anonymous DELETE to sign-in rather than deleting the account it names", async () => {
    let removals = 0;
    const admin = createFakeAdminUserStore([member], {
      remove: async () => {
        removals += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
    const app = mounted(actionApp(), "DELETE", "/admin/users/:id", createAdminUserActions(options).remove);

    const res = await app.request("/admin/users/u2", { method: "DELETE" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
    expect(removals).toBe(0);
  });

  it("navigates an anonymous htmx DELETE to sign-in with HX-Redirect, deleting nothing", async () => {
    let removals = 0;
    const admin = createFakeAdminUserStore([member], {
      remove: async () => {
        removals += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
    const app = mounted(actionApp(), "DELETE", "/admin/users/:id", createAdminUserActions(options).remove);

    const res = await app.request("/admin/users/u2", { method: "DELETE", headers: HX_REQUEST });
    expect({ status: res.status, redirect: res.headers.get("hx-redirect"), removals }).toEqual({
      status: 204,
      redirect: "/auth/signin",
      removals: 0,
    });
  });

  it("refuses a signed-in non-administrator's PATCH rather than writing the role it carries", async () => {
    let writes = 0;
    const admin = createFakeAdminUserStore([member], {
      setAdmin: async () => {
        writes += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([member]), admin });
    const app = mounted(actionApp({ userId: "u2", admin: false }), "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST"));
    expect({ status: res.status, body: await res.text(), writes }).toEqual({ status: 403, body: "Forbidden", writes: 0 });
  });

  it("answers a non-administrator's PATCH through the `onRefuse` given only to `createAuthGuards`, writing nothing", async () => {
    let writes = 0;
    const admin = createFakeAdminUserStore([member], {
      setAdmin: async () => {
        writes += 1;
        return ok("changed" as const);
      },
    });
    const onRefuse = (c: AppContext) => new Response(`admin only: ${c.url.pathname}`, { status: 403 });
    const options = optionsWith({ users: createFakeAuthUserStore([member]), admin });
    const guarded = demotedBehindAdminChain(actionApp({ userId: "u2", admin: true }), onRefuse);
    const app = mounted(guarded, "POST", "/admin/users/:id", createAdminUserActions(options).update);

    const res = await app.request("/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST"));
    expect({ status: res.status, body: await res.text(), writes }).toEqual({ status: 403, body: "admin only: /admin/users/u2", writes: 0 });
  });

  it("refuses a signed-in non-administrator's DELETE rather than deleting the account it names", async () => {
    const target = createFakeAuthUser({ id: "u3", email: "target@example.com" });
    let removals = 0;
    const admin = createFakeAdminUserStore([member, target], {
      remove: async () => {
        removals += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([member, target]), admin });
    const app = mounted(actionApp({ userId: "u2", admin: false }), "DELETE", "/admin/users/:id", createAdminUserActions(options).remove);

    const res = await app.request("/admin/users/u3", { method: "DELETE" });
    expect({ status: res.status, body: await res.text(), removals }).toEqual({ status: 403, body: "Forbidden", removals: 0 });
  });

  it("answers a non-administrator's DELETE through what an async `onRefuse` given only to `createAuthGuards` resolves to, deleting nothing", async () => {
    const target = createFakeAuthUser({ id: "u3", email: "target@example.com" });
    let removals = 0;
    const admin = createFakeAdminUserStore([member, target], {
      remove: async () => {
        removals += 1;
        return ok("changed" as const);
      },
    });
    const onRefuse = async (c: AppContext) => new Response(`admin only: ${c.url.pathname}`, { status: 403 });
    const options = optionsWith({ users: createFakeAuthUserStore([member, target]), admin });
    const guarded = demotedBehindAdminChain(actionApp({ userId: "u2", admin: true }), onRefuse);
    const app = mounted(guarded, "DELETE", "/admin/users/:id", createAdminUserActions(options).remove);

    const res = await app.request("/admin/users/u3", { method: "DELETE" });
    expect({ status: res.status, body: await res.text(), removals }).toEqual({ status: 403, body: "admin only: /admin/users/u3", removals: 0 });
  });
});

describe("createAdminElevateActions", () => {
  it("grants the claim while the deployment has no administrator", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([signedIn]) });
    const app = mounted(approved(actionApp({ fresh: true, userId: "u9" })), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/admin/users");
  });

  it("refuses the claim at 409 once an administrator exists", async () => {
    const admin = createFakeAuthUser({ id: "u1", isAdmin: true });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([admin]) });
    const app = mounted(approved(actionApp({ fresh: true, userId: "u9" })), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
    expect({ status: res.status, refusal: refusalIn(await res.text()) }).toEqual({
      status: 409,
      refusal: "This deployment already has an administrator, so the first-admin claim is closed. Ask one of them to grant you the role.",
    });
  });

  it("grants exactly one of two claims racing an empty deployment, because the write decides", async () => {
    let admins = 0;
    const service = createFakeAdminUserStore([signedIn], {
      countAdmins: async () => ok(admins),
      claimFirstAdmin: async () => {
        if (admins >= 1) return ok("admin-exists" as const);
        admins += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: service });
    const app = mounted(approved(actionApp({ fresh: true, userId: "u9" })), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    const statuses = await Promise.all([
      app.request("/admin/elevate", formBody({ confirm: "yes" })),
      app.request("/admin/elevate", formBody({ confirm: "yes" })),
    ]).then((responses) => responses.map((res) => res.status).sort());

    expect(statuses).toEqual([303, 409]);
    expect(admins).toBe(1);
  });

  it("reports a session naming a row that is gone as unavailable, rather than redirecting on it", async () => {
    const service = createFakeAdminUserStore([signedIn], { claimFirstAdmin: async () => ok("not-found" as const) });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: service });
    const app = mounted(approved(actionApp({ fresh: true, userId: "u9" })), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    expect((await app.request("/admin/elevate", formBody({ confirm: "yes" }))).status).toBe(503);
  });

  it("refuses a claim without the explicit confirmation at 422, without writing", async () => {
    let claims = 0;
    const admin = createFakeAdminUserStore([signedIn], {
      claimFirstAdmin: async () => {
        claims += 1;
        return ok("changed" as const);
      },
    });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
    const app = mounted(approved(actionApp({ fresh: true, userId: "u9" })), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    expect((await app.request("/admin/elevate", formBody({ confirm: "on" }))).status).toBe(422);
    expect(claims).toBe(0);
  });

  it("redirects an anonymous claim to sign-in", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([signedIn]) });
    const app = mounted(approved(actionApp()), "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  function countingClaims() {
    const claimed: string[] = [];
    const admin = createFakeAdminUserStore([signedIn], {
      countAdmins: async () => ok(claimed.length),
      claimFirstAdmin: async (id) => {
        claimed.push(id);
        return ok("changed" as const);
      },
    });
    return { claimed, admin, options: optionsWith({ users: createFakeAuthUserStore([signedIn]), admin }) };
  }

  const UNADMITTED: readonly { readonly label: string; readonly wire: (app: Forge) => void }[] = [
    { label: "mounted with nothing ahead of it", wire: () => undefined },
    { label: "behind an approved session that no `requireApproval` checked", wire: (app) => app.use("*", approvedSession()) },
  ];

  for (const { label, wire } of UNADMITTED) {
    it(`answers 404 to a signed-in claim on an empty deployment, and claims nothing, ${label}`, async () => {
      const { claimed, admin, options } = countingClaims();
      const app = actionApp({ userId: "u9" });
      wire(app);
      mounted(app, "POST", "/admin/elevate", createAdminElevateActions(options).submit);

      const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
      expect({ status: res.status, body: await res.text(), claimed, admins: await admin.countAdmins() }).toEqual({
        status: 404,
        body: "Not Found",
        claimed: [],
        admins: ok(0),
      });
    });
  }

  it("sends a claim to the prompt when `requireApproval` stands ahead of it over an unapproved session, and claims nothing", async () => {
    const { claimed, options } = countingClaims();
    const app = actionApp({ userId: "u9" });
    app.use("*", requireApproval(createFakeApproval()));
    mounted(app, "POST", "/admin/elevate", createAdminElevateActions(options).submit);

    const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
    expect({ status: res.status, location: res.headers.get("location"), claimed }).toEqual({ status: 303, location: "/approve", claimed: [] });
  });
});

describe("the Turnstile guard on the anonymous forms", () => {
  const HOST = "app.example";
  const KEYS = { siteKey: "site-key", secretKey: "secret-key" };

  const solvedFor = (action: string) => solvedTurnstile(action, HOST);

  function guarded(services: Partial<AuthRequestServices> = {}, turnstile: Partial<AuthTurnstileOptions> = {}): AuthWebOptions {
    const resolved = createFakeAuthServices(services);
    return createFakeAuthWebOptions({
      resolveServices: () => resolved,
      turnstile: { keys: () => KEYS, verify: () => ({ expectedHostname: HOST }), ...turnstile },
    });
  }

  function sessionApp(route: string, action: TestAction, seed: Seed = {}): { app: Forge; pending: unknown[] } {
    const pending: unknown[] = [];
    const app = actionApp(seed);
    app.use("*", async (context, next) => {
      const response = await next();
      pending.push(sessionCtx.get(context).get(AUTH_PENDING_SIGNIN_SESSION_KEY) ?? null);
      return response;
    });
    return { app: mounted(app, "POST", route, action), pending };
  }

  async function answered(res: Response) {
    const html = await res.text();
    return { status: res.status, location: res.headers.get("location"), html };
  }

  describe("on sign-in", () => {
    function signin(options: AuthWebOptions) {
      return sessionApp("/auth/signin", createSigninActions(options).signinSubmit);
    }

    function recordingSignin(requested: string[]) {
      return createFakeAuthSigninFlow({
        request: (email, at) => {
          requested.push(email);
          return { kind: "email-otp", expiresAt: at };
        },
      });
    }

    it("refuses a body with no token at 422 on the address field, blaming neither the address nor the challenge, and asks for nothing", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-signin"));
      const requested: string[] = [];
      const { app, pending } = signin(guarded({ signin: recordingSignin(requested) }));

      const refused = await answered(await app.request("/auth/signin", formBody({ email: "ada@example.com" })));

      expect({
        status: refused.status,
        error: textOf(refused.html, "p", 'id="field-email-error"'),
        kept: attrOf(refused.html, 'id="field-email"', "value"),
        requested,
        pending,
        sent,
      }).toEqual({
        status: 422,
        error: "The security check did not pass. Try again.",
        kept: "ada@example.com",
        requested: [],
        pending: [null],
        sent: [],
      });
    });

    it("keeps the address's own copy for a malformed address behind a solved token", async () => {
      createFakeAuthSiteverify(solvedFor("auth-signin"));
      const malformed = await answered(
        await signin(guarded()).app.request("/auth/signin", formBody({ email: "not-an-address", "cf-turnstile-response": "solved" })),
      );
      expect({ status: malformed.status, error: textOf(malformed.html, "p", 'id="field-email-error"') }).toEqual({
        status: 422,
        error: "Enter an email address in the form name@example.com.",
      });
    });

    it("admits a solved token, dropping its field before the strict schema reads the body", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-signin"));
      const requested: string[] = [];
      const { app, pending } = signin(guarded({ signin: recordingSignin(requested) }));

      const res = await app.request(
        "/auth/signin",
        formBody({ _csrf: "csrf-for:/auth/signin", email: "ada@example.com", "cf-turnstile-response": "solved" }),
      );

      expect({ status: res.status, location: res.headers.get("location"), requested, pending, sent }).toEqual({
        status: 303,
        location: "/auth/verify",
        requested: ["ada@example.com"],
        pending: ["ada@example.com"],
        sent: [{ secret: "secret-key", response: "solved" }],
      });
    });

    for (const { refusal, answer } of [
      { refusal: "a token solved for the sign-up form", answer: solvedFor("auth-signup") },
      { refusal: "a token siteverify could not be reached to check", answer: "unreachable" as const },
      { refusal: "a token siteverify rejected", answer: { success: false } },
    ]) {
      it(`refuses ${refusal} at 422 without asking for a code`, async () => {
        createFakeAuthSiteverify(answer);
        const requested: string[] = [];
        const { app } = signin(guarded({ signin: recordingSignin(requested) }));

        const res = await app.request("/auth/signin", formBody({ email: "ada@example.com", "cf-turnstile-response": "solved" }));
        expect({ status: res.status, refusal: refusalIn(await res.text()), requested }).toEqual({
          status: 422,
          refusal: "The security check did not pass. Try again.",
          requested: [],
        });
      });
    }

    it("holds a token to the cdata a consumer's verify sets, against siteverify's answer", async () => {
      const turnstile = { verify: () => ({ expectedHostname: HOST, expectedCData: "signin-form" }) };
      const statuses: number[] = [];
      for (const cdata of ["signin-form", "other-form"]) {
        createFakeAuthSiteverify({ ...solvedFor("auth-signin"), cdata });
        const { app } = signin(guarded({}, turnstile));
        const body = { _csrf: "csrf-for:/auth/signin", email: "ada@example.com", "cf-turnstile-response": "solved" };
        statuses.push((await app.request("/auth/signin", formBody(body))).status);
      }
      expect(statuses).toEqual([303, 422]);
    });

    it("lets a consumer's verify name neither the token field nor the action, which forge owns", () => {
      const hooks: Pick<AuthTurnstileOptions, "verify">[] = [
        // @ts-expect-error -- forge writes the token into its own field
        { verify: () => ({ tokenField: "other-field" }) },
        // @ts-expect-error -- forge binds each form's action itself
        { verify: () => ({ expectedAction: "auth-signup" }) },
      ];
      expect(hooks.length).toBe(2);
    });

    it("logs a refusal at warn with its reason, which is all that separates it from a mistyped address", async () => {
      createFakeAuthSiteverify(solvedFor("auth-signup"));
      const { app } = signin(guarded());
      const lines: string[] = [];
      const original = console.log;
      console.log = (line: string) => void lines.push(line);
      try {
        await app.request("/auth/signin", formBody({ email: "ada@example.com", "cf-turnstile-response": "solved" }));
      } finally {
        console.log = original;
      }

      const logged = lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((record) => record.message === "Submission refused by a bot guard")
        .map(({ level, message, refusedBy, refusal }) => ({ level, message, refusedBy, refusal }));
      expect(logged).toEqual([{ level: "warn", message: "Submission refused by a bot guard", refusedBy: "turnstile", refusal: "action-mismatch" }]);
    });

    describe("with forge's defaults", () => {
      const TESTING_SECRET = TURNSTILE_TEST_KEYS.secret.pass;
      // Siteverify's fixed answer under a testing secret names its own hostname and carries no action.
      const TESTING_ANSWER = { success: true, hostname: "example.com" };

      function defaulted(requested: string[]) {
        const resolved = createFakeAuthServices({ signin: recordingSignin(requested) });
        return signin(createFakeAuthWebOptions({ resolveServices: () => resolved, turnstile: {} })).app;
      }

      function postSignin(app: Forge, secret: string, headers: Record<string, string> = {}): Promise<Response> {
        const init = formBody({ _csrf: "csrf-for:/auth/signin", email: "ada@example.com", "cf-turnstile-response": "solved" });
        return app.request(
          `https://${HOST}/auth/signin`,
          { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } },
          { TURNSTILE_SITE_KEY: KEYS.siteKey, TURNSTILE_SECRET_KEY: secret },
        );
      }

      it("verifies under the bindings' secret against the request's own hostname, sending no remote address an untrusting chain cannot vouch for", async () => {
        const sent = createFakeAuthSiteverify(solvedFor("auth-signin"));
        const requested: string[] = [];

        const res = await postSignin(defaulted(requested), KEYS.secretKey, { "CF-Connecting-IP": "203.0.113.7" });

        expect({ status: res.status, location: res.headers.get("location"), requested, sent }).toEqual({
          status: 303,
          location: "/auth/verify",
          requested: ["ada@example.com"],
          sent: [{ secret: "secret-key", response: "solved" }],
        });
      });

      it("sends the request's remote address once the chain trusts Cloudflare headers", async () => {
        const sent = createFakeAuthSiteverify(solvedFor("auth-signin"));
        const app = defaulted([]);
        app.use("*", (context, next) => (cfHeadersTrustedCtx.set(context, true), next()));

        await postSignin(app, KEYS.secretKey, { "CF-Connecting-IP": "203.0.113.7" });

        expect(sent).toEqual([{ secret: "secret-key", response: "solved", remoteip: "203.0.113.7" }]);
      });

      it("answers 500 under a testing secret in a build not armed for development, asking neither siteverify nor for a code", async () => {
        const sent = createFakeAuthSiteverify(TESTING_ANSWER);
        const requested: string[] = [];

        const res = await postSignin(defaulted(requested), TESTING_SECRET);

        expect({ status: res.status, sent, requested }).toEqual({ status: 500, sent: [], requested: [] });
      });
    });

    it("answers a sign-in over the auth form cap at 413 behind a 1 MiB parse, asking siteverify nothing and starting no sign-in", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-signin"));
      const requested: string[] = [];
      const { app, pending } = sessionApp("/auth/signin", createSigninActions(guarded({ signin: recordingSignin(requested) })).signinSubmit);
      behindRaisedPolicy(app);

      const res = await app.request("/auth/signin", sizedForm({ email: "ada@example.com", "cf-turnstile-response": "solved" }, AUTH_FORM_CAP + 1));
      expect({ status: res.status, error: textOf(await res.text(), "p", 'data-slot="field-error"'), requested, sent, pending }).toEqual({
        status: 413,
        error: TOO_LARGE_COPY,
        requested: [],
        sent: [],
        pending: [null],
      });
    });
  });

  describe("on sign-up", () => {
    function signup(options: AuthWebOptions) {
      return mounted(actionApp(), "POST", "/auth/signup", createSignupActions(options).signupSubmit);
    }

    it("refuses a body with no token at 422 on the address field in the non-specific copy, without starting an account", async () => {
      createFakeAuthSiteverify(solvedFor("auth-signup"));
      const requested: string[] = [];
      const recording = createFakeAuthSignupFlow({
        request: (email, at) => {
          requested.push(email);
          return { kind: "email-otp", expiresAt: at };
        },
      });
      const invalid = await answered(
        await signup(guarded()).request("/auth/signup", formBody({ email: "not-an-address", "cf-turnstile-response": "solved" })),
      );

      const refused = await answered(await signup(guarded({ signup: recording })).request("/auth/signup", formBody({ email: "ada@example.com" })));

      expect({
        refused: { status: refused.status, error: textOf(refused.html, "p", 'id="field-email-error"') },
        invalid: { status: invalid.status, error: textOf(invalid.html, "p", 'id="field-email-error"') },
        requested,
      }).toEqual({
        refused: { status: 422, error: "The security check did not pass. Try again." },
        invalid: { status: 422, error: "Enter an email address in the form name@example.com." },
        requested: [],
      });
    });

    it("admits a token solved for the sign-up form and starts the account", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-signup"));
      const requested: string[] = [];
      const recording = createFakeAuthSignupFlow({
        request: (email, at) => {
          requested.push(email);
          return { kind: "email-otp", expiresAt: at };
        },
      });

      const res = await signup(guarded({ signup: recording })).request(
        "/auth/signup",
        formBody({ _csrf: "csrf-for:/auth/signup", email: "ada@example.com", "cf-turnstile-response": "solved" }),
      );

      expect({ status: res.status, location: res.headers.get("location"), requested, sent }).toEqual({
        status: 303,
        location: "/auth/verify",
        requested: ["ada@example.com"],
        sent: [{ secret: "secret-key", response: "solved" }],
      });
    });
  });

  describe("on the verification page", () => {
    const holdingBoth: Partial<AuthRequestServices> = {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore(["totp-app", "recovery-code"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
      }),
    };

    function recordingFlow(calls: string[]) {
      return createFakeAuthSigninFlow({
        request: (email, at) => {
          calls.push(`request:${email}`);
          return { kind: "email-otp", expiresAt: at };
        },
        complete: async () => {
          calls.push("complete");
          return ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } });
        },
        requestStepUp: async (_userId, kind, at) => {
          calls.push("requestStepUp");
          return ok({ kind, expiresAt: at });
        },
        stepUp: async (userId, kind, _code, at) => {
          calls.push("stepUp");
          return ok({ kind, userId, verifiedAt: at });
        },
      });
    }

    it("refuses a code with no token at 422 in the non-specific copy, keeping a malformed code's own words for a malformed code", async () => {
      createFakeAuthSiteverify(solvedFor("auth-verify"));
      const calls: string[] = [];
      const submit = (body: Record<string, string>) =>
        mounted(
          actionApp({ pendingEmail: "grace@example.com" }),
          "POST",
          "/auth/verify",
          createVerifyActions(guarded({ signin: recordingFlow(calls) })).submit,
        ).request("/auth/verify", formBody(body));
      const malformed = await answered(await submit({ code: "12", "cf-turnstile-response": "solved" }));

      const refused = await answered(await submit({ code: "123456" }));

      expect({
        refused: { status: refused.status, error: textOf(refused.html, "p", 'id="field-code-error"') },
        malformed: { status: malformed.status, error: textOf(malformed.html, "p", 'id="field-code-error"') },
        calls,
      }).toEqual({
        refused: { status: 422, error: "The security check did not pass. Try again." },
        malformed: { status: 422, error: "That code is not the shape we sent. Enter the digits exactly as they appear." },
        calls: [],
      });
    });

    it("refuses a recovery code with no token in the non-specific copy, never a recovery code's words, without stepping up", async () => {
      createFakeAuthSiteverify(solvedFor("auth-verify"));
      const calls: string[] = [];
      const app = mounted(
        actionApp({ userId: "u9" }),
        "POST",
        "/auth/verify",
        createVerifyActions(guarded({ ...holdingBoth, signin: recordingFlow(calls) })).submit,
      );

      const res = await app.request("/auth/verify?factor=recovery-code", formBody({ code: "ABCD-EFGH" }));
      expect({ status: res.status, error: textOf(await res.text(), "p", 'id="field-code-error"'), calls }).toEqual({
        status: 422,
        error: "The security check did not pass. Try again.",
        calls: [],
      });
    });

    it("keeps a recovery code's own words for a malformed recovery code behind a solved token, without stepping up", async () => {
      createFakeAuthSiteverify(solvedFor("auth-verify"));
      const calls: string[] = [];
      const app = mounted(
        actionApp({ userId: "u9" }),
        "POST",
        "/auth/verify",
        createVerifyActions(guarded({ ...holdingBoth, signin: recordingFlow(calls) })).submit,
      );

      const res = await app.request("/auth/verify?factor=recovery-code", formBody({ code: "A".repeat(65), "cf-turnstile-response": "solved" }));
      expect({ status: res.status, error: textOf(await res.text(), "p", 'id="field-code-error"'), calls }).toEqual({
        status: 422,
        error: "That is not a recovery code. Enter one exactly as you saved it.",
        calls: [],
      });
    });

    it("admits a token solved for the verification form and completes the sign-in", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-verify"));
      const calls: string[] = [];
      const app = mounted(
        actionApp({ pendingEmail: "grace@example.com" }),
        "POST",
        "/auth/verify",
        createVerifyActions(guarded({ signin: recordingFlow(calls) })).submit,
      );

      const res = await app.request("/auth/verify?next=%2Fapp", formBody({ code: "123456", "cf-turnstile-response": "solved" }));
      expect({ status: res.status, location: res.headers.get("location"), calls, sent }).toEqual({
        status: 303,
        location: "/app",
        calls: ["complete"],
        sent: [{ secret: "secret-key", response: "solved" }],
      });
    });

    it("admits a token solved for the verification form and steps up a signed-in session by app code", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-verify"));
      const calls: string[] = [];
      const app = mounted(
        actionApp({ userId: "u9" }),
        "POST",
        "/auth/verify",
        createVerifyActions(guarded({ ...holdingBoth, signin: recordingFlow(calls) })).submit,
      );

      const res = await app.request("/auth/verify?factor=totp-app&next=%2Fapp", formBody({ code: "123456", "cf-turnstile-response": "solved" }));
      expect({ status: res.status, location: res.headers.get("location"), calls, sent }).toEqual({
        status: 303,
        location: "/app",
        calls: ["stepUp"],
        sent: [{ secret: "secret-key", response: "solved" }],
      });
    });

    it("answers a refused resend with a 422 re-render rather than the redirect an admitted one gets, issuing no code", async () => {
      const resend = async (body: Record<string, string>) => {
        const calls: string[] = [];
        const options = guarded({ signin: recordingFlow(calls) });
        const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);
        const res = await app.request("/auth/verify/resend", formBody(body));
        const html = await res.text();
        return {
          status: res.status,
          location: res.headers.get("location"),
          calls,
          refusal: textOf(html, "div", 'data-slot="alert-description"'),
          resentNotice: tagOf(html, 'data-ref="verify-resent"'),
        };
      };
      createFakeAuthSiteverify(solvedFor("auth-resend"));

      const admitted = await resend({ "cf-turnstile-response": "solved" });
      const refused = await resend({});

      expect({ admitted, refused }).toEqual({
        admitted: { status: 303, location: "/auth/verify?resent=1000", calls: ["request:grace@example.com"], refusal: "", resentNotice: "" },
        refused: { status: 422, location: null, calls: [], refusal: "The security check did not pass. Try again.", resentNotice: "" },
      });
    });

    it("warns the operator when a resend body cannot be read at all, and refuses it without issuing a code", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-resend"));
      const calls: string[] = [];
      const warnings: unknown[] = [];
      const app = actionApp({ pendingEmail: "grace@example.com" });
      app.use("*", (context, next) => {
        requestLog.set(context, { ...nullLogger, warn: (message: string, data?: Record<string, unknown>) => void warnings.push([message, data]) });
        return next();
      });
      mounted(app, "POST", "/auth/verify/resend", createVerifyActions(guarded({ signin: recordingFlow(calls) })).resend);

      // A multipart content type whose body carries no boundary-delimited part, so no form can be parsed out of it.
      const res = await app.request("/auth/verify/resend", {
        method: "POST",
        body: "not a form",
        headers: { "content-type": "multipart/form-data; boundary=x" },
      });

      const refusal = textOf(await res.text(), "div", 'data-slot="alert-description"');
      expect({ status: res.status, location: res.headers.get("location"), refusal, warnings, calls, sent }).toEqual({
        status: 422,
        location: null,
        refusal: "We could not read that. Check the form and try again.",
        warnings: [["auth.resend.unreadable", undefined]],
        calls: [],
        sent: [],
      });
    });

    it.each(["submit", "resend"] as const)(
      "answers 499 to a client that leaves while %s reads its form, warning nobody and issuing no code",
      async (action) => {
        const calls: string[] = [];
        const warnings: string[] = [];
        const app = actionApp({ pendingEmail: "grace@example.com" });
        app.use("*", (context, next) => {
          requestLog.set(context, { ...nullLogger, warn: (message: string) => void warnings.push(message) });
          return next();
        });
        mounted(app, "POST", "/auth/verify", createVerifyActions(guarded({ signin: recordingFlow(calls) }))[action]);
        const res = await app.fetch(lostFormRequest("http://localhost/auth/verify", false), {}, createFakeExecutionContext());
        expect([res.status, res.body, warnings, calls]).toEqual([499, null, [], []]);
      },
    );

    it("answers a resend body over the auth form cap at 413, issuing no code and asking siteverify nothing", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-resend"));
      const calls: string[] = [];
      const options = guarded({ signin: recordingFlow(calls) });
      const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);

      const res = await app.request(
        "/auth/verify/resend",
        formBody({ "cf-turnstile-response": "solved", padding: "x".repeat(AUTH_FORM_MAX_BYTES) }),
      );
      const refusal = textOf(await res.text(), "div", 'data-slot="alert-description"');
      expect({ status: res.status, location: res.headers.get("location"), refusal, calls, sent }).toEqual({
        status: 413,
        location: null,
        refusal: "That form was too large to read. Try again.",
        calls: [],
        sent: [],
      });
    });

    it("answers a resend over the auth form cap at 413 behind a 1 MiB parse, issuing no code and asking siteverify nothing", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-resend"));
      const calls: string[] = [];
      const app = behindRaisedPolicy(actionApp({ pendingEmail: "grace@example.com" }));
      mounted(app, "POST", "/auth/verify/resend", createVerifyActions(guarded({ signin: recordingFlow(calls) })).resend);

      const res = await app.request("/auth/verify/resend", sizedForm({ "cf-turnstile-response": "solved" }, AUTH_FORM_CAP + 1));
      const refusal = textOf(await res.text(), "div", 'data-slot="alert-description"');
      expect({ status: res.status, location: res.headers.get("location"), refusal, calls, sent }).toEqual({
        status: 413,
        location: null,
        refusal: TOO_LARGE_COPY,
        calls: [],
        sent: [],
      });
    });

    it("answers a step-up resend over the auth form cap at 413, asking for no step-up code and asking siteverify nothing", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-resend"));
      const calls: string[] = [];
      const options = guarded({ ...holdingBoth, signin: recordingFlow(calls) });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);

      const res = await app.request("/auth/verify/resend", sizedForm({ "cf-turnstile-response": "solved" }, AUTH_FORM_CAP + 1));
      const refusal = textOf(await res.text(), "div", 'data-slot="alert-description"');
      expect({ status: res.status, location: res.headers.get("location"), refusal, calls, sent }).toEqual({
        status: 413,
        location: null,
        refusal: TOO_LARGE_COPY,
        calls: [],
        sent: [],
      });
    });

    it("answers a refused step-up resend with a 422 re-render, asking for no step-up code", async () => {
      createFakeAuthSiteverify(solvedFor("auth-resend"));
      const calls: string[] = [];
      const options = guarded({ ...holdingBoth, signin: recordingFlow(calls) });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/resend", createVerifyActions(options).resend);

      const res = await app.request("/auth/verify/resend", formBody({}));
      const html = await res.text();
      const refused = {
        status: res.status,
        location: res.headers.get("location"),
        calls: [...calls],
        refusal: textOf(html, "div", 'data-slot="alert-description"'),
        resentNotice: tagOf(html, 'data-ref="verify-resent"'),
      };
      const admittedRes = await app.request("/auth/verify/resend", formBody({ "cf-turnstile-response": "solved" }));

      expect({ refused, admitted: { status: admittedRes.status, location: admittedRes.headers.get("location"), calls } }).toEqual({
        refused: { status: 422, location: null, calls: [], refusal: "The security check did not pass. Try again.", resentNotice: "" },
        admitted: { status: 303, location: "/auth/verify?resent=1000", calls: ["requestStepUp"] },
      });
    });

    it("still sends a resend with no started sign-in back to sign-in", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-resend"));
      const app = mounted(actionApp(), "POST", "/auth/verify/resend", createVerifyActions(guarded()).resend);

      const res = await app.request("/auth/verify/resend", formBody({}));
      expect({ status: res.status, location: res.headers.get("location"), sent }).toEqual({ status: 303, location: "/auth/signin", sent: [] });
    });
  });

  describe("on the passkey ceremonies", () => {
    it("spends no siteverify call on a step-up begin or finish", async () => {
      const sent = createFakeAuthSiteverify(solvedFor("auth-verify"));
      const passkey = {
        ...createFakeFactorService("passkey"),
        createChallenge: async () => ok({ kind: "passkey" as const, expiresAt: 1_000, options: { challenge: "c" } }),
        verifyChallenge: async (userId: string, _presented: string, at: number) => ok({ kind: "passkey" as const, userId, verifiedAt: at }),
      } as AuthSecondFactorService;
      const options = guarded({
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(createFakeFactorStore(["passkey"]), {
          primary: createFakeFactorService("email-otp"),
          second: createFakeSecondFactorOffering([passkey]),
        }),
      });
      const actions = createPasskeyStepUpActions(options);
      const app = actionApp({ userId: "u9" });
      mounted(app, "POST", "/auth/verify/passkey/begin", actions.begin);
      mounted(app, "POST", "/auth/verify/passkey/finish", actions.finish);

      const begin = await app.request("/auth/verify/passkey/begin", jsonBody({}));
      const finish = await app.request("/auth/verify/passkey/finish", jsonBody({ credential: { id: "cred-1" } }));

      expect({ begin: begin.status, finish: finish.status, sent }).toEqual({ begin: 200, finish: 200, sent: [] });
    });
  });
});

describe("every auth form that mails or checks a code costs a challenge solved for that form", () => {
  interface GuardedForm {
    readonly form: string;
    readonly hole: string;
    readonly action: string;
    readonly path: string;
    readonly fields: Record<string, string>;
    readonly build: (calls: string[]) => Forge;
    readonly admitted: { readonly status: number; readonly location: string | null };
    readonly reached: string;
    readonly refusalOf: (html: string) => string;
  }

  const onEmail = (html: string) => textOf(html, "p", 'id="field-email-error"');

  const request = (calls: string[]) => (email: string, at: number) => (
    calls.push(`request:${email}`),
    { kind: "email-otp" as const, expiresAt: at }
  );

  const FORMS: readonly GuardedForm[] = [
    {
      form: "sign-in",
      hole: "mails no code to an address",
      action: "auth-signin",
      path: "/auth/signin",
      fields: { email: "ada@example.com" },
      build: (calls) =>
        mounted(
          actionApp(),
          "POST",
          "/auth/signin",
          createSigninActions(optionsWith({ signin: createFakeAuthSigninFlow({ request: request(calls) }) })).signinSubmit,
        ),
      admitted: { status: 303, location: "/auth/verify" },
      reached: "request:ada@example.com",
      refusalOf: onEmail,
    },
    {
      form: "sign-up",
      hole: "mails no code to an address",
      action: "auth-signup",
      path: "/auth/signup",
      fields: { email: "ada@example.com" },
      build: (calls) =>
        mounted(
          actionApp(),
          "POST",
          "/auth/signup",
          createSignupActions(optionsWith({ signup: createFakeAuthSignupFlow({ request: request(calls) }) })).signupSubmit,
        ),
      admitted: { status: 303, location: "/auth/verify" },
      reached: "request:ada@example.com",
      refusalOf: onEmail,
    },
    {
      form: "verify",
      hole: "spends no guess at a code",
      action: "auth-verify",
      path: "/auth/verify",
      fields: { code: "123456" },
      build: (calls) => {
        const signin = createFakeAuthSigninFlow({ complete: async () => (calls.push("complete"), err("unrecognized" as const)) });
        return mounted(
          actionApp({ pendingEmail: "grace@example.com" }),
          "POST",
          "/auth/verify",
          createVerifyActions(optionsWith({ signin })).submit,
        );
      },
      admitted: { status: 422, location: null },
      reached: "complete",
      refusalOf: (html) => textOf(html, "p", 'id="field-code-error"'),
    },
    {
      form: "resend",
      hole: "re-issues no code for an address",
      action: "auth-resend",
      path: "/auth/verify/resend",
      fields: {},
      build: (calls) => {
        const signin = createFakeAuthSigninFlow({ request: request(calls) });
        return mounted(
          actionApp({ pendingEmail: "grace@example.com" }),
          "POST",
          "/auth/verify/resend",
          createVerifyActions(optionsWith({ signin })).resend,
        );
      },
      admitted: { status: 303, location: "/auth/verify?resent=1000" },
      reached: "request:grace@example.com",
      refusalOf: (html) => textOf(html, "div", 'data-slot="alert-description"'),
    },
    {
      form: "email-change request",
      hole: "mails no confirmation link",
      action: "auth-email-change",
      path: "/account/email-change",
      fields: { email: "new@example.com" },
      build: (calls) => {
        const emailChange = createFakeAuthEmailChangeFlow({
          request: async (_userId, email) => (calls.push(`request:${email}`), ok({ expiresAt: 2_000, sentTo: email })),
        });
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), emailChange });
        return mounted(
          actionApp({ fresh: true, userId: "u9" }),
          "POST",
          "/account/email-change",
          createEmailChangeActions(options).emailChangeSubmit,
        );
      },
      admitted: { status: 200, location: null },
      reached: "request:new@example.com",
      refusalOf: onEmail,
    },
  ];

  const VERIFIED = { secret: FAKE_TURNSTILE_KEYS.secretKey, response: SOLVED_TURNSTILE_FIELD["cf-turnstile-response"] };
  const REFUSED = "The security check did not pass. Try again.";

  async function posted(row: GuardedForm, solvedFor: string | null, token: boolean) {
    const sent = createFakeAuthSiteverify(solvedTurnstile(solvedFor ?? row.action));
    const calls: string[] = [];
    const res = await row.build(calls).request(row.path, formBody({ ...row.fields, ...(token ? SOLVED_TURNSTILE_FIELD : {}) }));
    return { status: res.status, location: res.headers.get("location"), calls, sent, html: await res.text() };
  }

  async function refused(row: GuardedForm, solvedFor: string | null, token: boolean) {
    const { html, ...answer } = await posted(row, solvedFor, token);
    return { ...answer, refusal: row.refusalOf(html) };
  }

  for (const [index, row] of FORMS.entries()) {
    const foreign = [FORMS[(index + 1) % FORMS.length]?.action ?? "", APPROVAL_TURNSTILE_ACTION];

    it(`${row.hole} without a challenge solved for the ${row.form} form, answering 422 in the refusal copy and asking siteverify nothing`, async () => {
      expect(await refused(row, null, false)).toEqual({ status: 422, location: null, calls: [], sent: [], refusal: REFUSED });
    });

    for (const action of foreign) {
      it(`${row.hole} on a token solved for ${action}, answering 422 in the refusal copy after one siteverify call`, async () => {
        expect(await refused(row, action, true)).toEqual({ status: 422, location: null, calls: [], sent: [VERIFIED], refusal: REFUSED });
      });
    }

    it(`reaches the ${row.form} flow once on a token solved for its own action`, async () => {
      const { html: _, ...answer } = await posted(row, null, true);
      expect(answer).toEqual({ ...row.admitted, calls: [row.reached], sent: [VERIFIED] });
    });
  }

  it("re-renders a refused email-change challenge at 422 under the address field, keeping the typed address and mailing nothing", async () => {
    const row = FORMS.find((form) => form.form === "email-change request");
    if (row === undefined) throw new Error("no email-change row");
    createFakeAuthSiteverify(solvedTurnstile(AUTH_TURNSTILE_ACTIONS.signin));
    const calls: string[] = [];
    const res = await row.build(calls).request(row.path, formBody({ email: "new@example.com", ...SOLVED_TURNSTILE_FIELD }));
    const html = await res.text();
    expect({
      status: res.status,
      error: textOf(html, "p", 'id="field-email-error"'),
      typed: attrOf(html, 'id="field-email"', "value"),
      calls,
    }).toEqual({ status: 422, error: "The security check did not pass. Try again.", typed: "new@example.com", calls: [] });
  });

  for (const { factory, build } of [
    { factory: "createSigninActions", build: createSigninActions },
    { factory: "createSignupActions", build: createSignupActions },
    { factory: "createVerifyActions", build: createVerifyActions },
    { factory: "createEmailChangeActions", build: createEmailChangeActions },
  ] as const) {
    it(`${factory} throws at construction, naming itself and the option, given options cast past their missing turnstile`, () => {
      const { turnstile: _, ...untyped } = createFakeAuthWebOptions();
      expect(() => build(untyped as unknown as AuthWebOptions)).toThrow(`${factory}: no \`turnstile\` was passed`);
    });
  }
});

describe("the auth-session row each action acts on", () => {
  const CLOCK = 1_000;
  const OTHER = "u2";
  const assertion = { credential: { id: "c", response: {} } };
  const down = (operation: string) => async () => err(new AuthStoreError("unavailable", operation));

  function rowStore(failing: readonly ("create" | "remove" | "revoke" | "revokeOthers" | "rotate")[] = []) {
    const inner = createFakeAuthSessionStore([signedIn, createFakeAuthUser({ id: OTHER, email: "other@example.com" })]);
    const sessions: AuthSessionStore = {
      create: failing.includes("create") ? down("sessions.create") : inner.create,
      resolve: inner.resolve,
      rotate: failing.includes("rotate") ? down("sessions.rotate") : inner.rotate,
      remove: failing.includes("remove") ? down("sessions.remove") : inner.remove,
      listByUser: inner.listByUser,
      revoke: failing.includes("revoke") ? down("sessions.revoke") : inner.revoke,
      revokeOthers: failing.includes("revokeOthers") ? down("sessions.revokeOthers") : inner.revokeOthers,
    };
    return { sessions, inner, rows: inner.rows };
  }

  function rowApp(
    sessions: AuthSessionStore,
    services: Partial<AuthRequestServices>,
    method: "POST" | "DELETE",
    pattern: string,
    action: (options: AuthWebOptions, sessions: AuthSessionStore) => TestAction,
  ): Forge {
    const resolved = createFakeAuthServices({ ...services, sessions });
    const options = postingOptions({ resolveServices: () => resolved, now: () => CLOCK });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", resolveAuth({ services: createFakeAuthServicesResolver({ sessions }), now: () => CLOCK }));
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
      csrfFieldCtx.set(context, "_csrf");
      return next();
    });
    mapHandler(app, "POST", "/seed", async (context) => {
      const session = sessionCtx.get(context);
      const pending = context.url.searchParams.get("pending");
      if (pending !== null) session.set(AUTH_PENDING_SIGNIN_SESSION_KEY, pending);
      else
        await establishAuthSession(session, sessions, "u9", CLOCK, CLOCK, {
          kind: "email-otp",
          steppedUp: context.url.searchParams.has("stepped"),
        });
      return new Response("seeded");
    });
    mapHandler(app, "GET", "/whoami", (context) => new Response(authCtx.getOptional(context)?.userId ?? "anonymous"));
    const required = requireAuth({
      services: createFakeAuthServicesResolver({ sessions }),
      signinPath: "/auth/signin",
      factors: () => ({ resolve: async () => ok({ status: "satisfied" as const }) }),
      stepUpPath: "/auth/verify",
      now: () => CLOCK,
    });
    const fresh = requireFreshStepUp({ stepUpPath: "/auth/verify", now: () => CLOCK });
    const mountedAction = action(options, sessions);
    if (pattern.startsWith("/auth/")) mapHandler(app, method, pattern, mountedAction);
    else if (typeof mountedAction === "function") mapHandler(app, method, pattern, { middleware: [required, fresh], handler: mountedAction });
    else mapHandler(app, method, pattern, { ...mountedAction, middleware: [required, fresh, ...mountedAction.middleware] });
    return app;
  }

  const pairOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .find((header) => header.startsWith("__session="))
      ?.split(";")[0] ?? null;

  async function stored(pair: string | null): Promise<{ id: string; data: Record<string, unknown> }> {
    const decoded = JSON.parse((await fakeSessionCookie.parse(pair ?? "")) ?? "null") as { i: string; d: [Record<string, unknown>] } | null;
    return { id: decoded?.i ?? "", data: decoded?.d[0] ?? {} };
  }

  async function flashedIn(pair: string | null): Promise<unknown> {
    const decoded = JSON.parse((await fakeSessionCookie.parse(pair ?? "")) ?? "null") as { d: [unknown, Record<string, unknown>?] } | null;
    return decoded?.d[1]?.[AUTH_NOTICE_SESSION_KEY];
  }

  const keyOf = async (token: unknown) => bytesToHex(await sha256(String(token)));

  async function elsewhere(inner: AuthSessionStore, userId = "u9"): Promise<string> {
    const scratch = createCookieSessionStorage();
    const session = await scratch.read(null);
    await establishAuthSession(session, inner, userId, CLOCK, CLOCK, { kind: "email-otp" });
    return keyOf(session.get(AUTH_SESSION_TOKEN_KEY));
  }

  async function whoami(app: Forge, cookie: string | null): Promise<string> {
    return (await app.request("/whoami", { headers: { cookie: cookie ?? "" } })).text();
  }

  const answerOf = async (res: Response) => ({ status: res.status, body: await res.text() });

  describe("signing in", () => {
    const completing = {
      signin: createFakeAuthSigninFlow({
        complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } }),
      }),
    };
    const verify = (options: AuthWebOptions) => createVerifyActions(options).submit;

    it("creates exactly one row for the user, keyed by the SHA-256 of the token the response's session carries, which then resolves", async () => {
      const { sessions, rows } = rowStore();
      const app = rowApp(sessions, completing, "POST", "/auth/verify", verify);
      const pending = pairOf(await app.request("/seed?pending=grace%40example.com", { method: "POST" }));

      const res = await app.request("/auth/verify", {
        ...solvedBody("auth-verify", { code: "123456" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: pending ?? "" },
      });
      const token = (await stored(pairOf(res))).data[AUTH_SESSION_TOKEN_KEY];

      const held = [...rows].map(([key, { id: _id, ...row }]) => [key, row]);
      expect({ status: res.status, rows: held, who: await whoami(app, pairOf(res)) }).toEqual({
        status: 303,
        rows: [
          [
            await keyOf(token),
            {
              userId: "u9",
              signedInAt: CLOCK,
              expiresAt: CLOCK + AUTH_SESSION_MAX_MS,
              lastSeenAt: CLOCK,
              stepUpAt: CLOCK,
              stepUpKind: "email-otp",
              device: null,
            },
          ],
        ],
        who: "u9",
      });
    });

    it("labels the row with the coarse browser and platform the sign-in came from, never the user agent itself", async () => {
      const { sessions, rows } = rowStore();
      const app = rowApp(sessions, completing, "POST", "/auth/verify", verify);
      const pending = pairOf(await app.request("/seed?pending=grace%40example.com", { method: "POST" }));
      const agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:128.0) Gecko/20100101 Firefox/128.0";

      await app.request("/auth/verify", {
        ...solvedBody("auth-verify", { code: "123456" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: pending ?? "", "user-agent": agent },
      });

      expect([...rows.values()].map((row) => [row.device, JSON.stringify(row).includes("Gecko")])).toEqual([["Firefox on macOS", false]]);
    });

    it("tells nobody of a sign-in that lands", async () => {
      const { sessions, rows } = rowStore();
      const notices = createFakeSecurityNotices();
      const app = rowApp(sessions, { ...completing, notices }, "POST", "/auth/verify", verify);
      const pending = pairOf(await app.request("/seed?pending=grace%40example.com", { method: "POST" }));

      const res = await app.request("/auth/verify", {
        ...solvedBody("auth-verify", { code: "123456" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: pending ?? "" },
      });

      expect({ status: res.status, rows: rows.size, sent: notices.sent }).toEqual({ status: 303, rows: 1, sent: [] });
    });

    it("answers 503 when the row cannot be created, creating none and leaving the visitor's session holding no token", async () => {
      const { sessions, rows } = rowStore(["create"]);
      const app = rowApp(sessions, completing, "POST", "/auth/verify", verify);
      const pending = pairOf(await app.request("/seed?pending=grace%40example.com", { method: "POST" }));

      const res = await app.request("/auth/verify", {
        ...solvedBody("auth-verify", { code: "123456" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: pending ?? "" },
      });
      const held = await stored(pairOf(res) ?? pending);

      expect({
        answer: await answerOf(res),
        rows: rows.size,
        token: held.data[AUTH_SESSION_TOKEN_KEY],
        pending: held.data[AUTH_PENDING_SIGNIN_SESSION_KEY],
      }).toEqual({ answer: { status: 503, body: "Service Unavailable" }, rows: 0, token: undefined, pending: "grace@example.com" });
    });
  });

  describe("signing out", () => {
    const signout = (options: AuthWebOptions) => createSignoutActions(options).signout;

    const keeping = (options: AuthWebOptions) => createSignoutActions({ ...options, signOut: { keepVisitorData: true } }).signout;

    it("deletes the row and clears the session cookie, so the cookie held before it, replayed, resolves anonymous", async () => {
      const { sessions, rows } = rowStore();
      const app = rowApp(sessions, {}, "POST", "/auth/signout", signout);
      const held = pairOf(await app.request("/seed", { method: "POST" }));
      const before = await whoami(app, held);

      const res = await app.request("/auth/signout", { method: "POST", headers: { cookie: held ?? "" } });

      expect({
        before,
        status: res.status,
        location: res.headers.get("location"),
        rows: rows.size,
        cookie: res.headers.getSetCookie().filter((header) => header.startsWith("__session=")),
        replayed: await whoami(app, held),
      }).toEqual({
        before: "u9",
        status: 303,
        location: "/auth/signin",
        rows: 0,
        cookie: ["__session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure"],
        replayed: "anonymous",
      });
    });

    it("with keepVisitorData, deletes the row and rotates the session, so the cookie held before it, replayed, resolves anonymous", async () => {
      const { sessions, rows } = rowStore();
      const app = rowApp(sessions, {}, "POST", "/auth/signout", keeping);
      const held = pairOf(await app.request("/seed", { method: "POST" }));
      const before = await whoami(app, held);

      const res = await app.request("/auth/signout", { method: "POST", headers: { cookie: held ?? "" } });
      const after = await stored(pairOf(res));

      expect({
        before,
        status: res.status,
        location: res.headers.get("location"),
        rows: rows.size,
        rotated: after.id !== (await stored(held)).id,
        token: after.data[AUTH_SESSION_TOKEN_KEY],
        replayed: await whoami(app, held),
      }).toEqual({ before: "u9", status: 303, location: "/auth/signin", rows: 0, rotated: true, token: undefined, replayed: "anonymous" });
    });

    for (const [mode, action] of [
      ["", signout],
      [" with keepVisitorData", keeping],
    ] as const) {
      it(`answers 503 when the row cannot be deleted${mode}, keeping the row and the session as they were so the visitor can retry`, async () => {
        const { sessions, rows } = rowStore(["remove"]);
        const app = rowApp(sessions, {}, "POST", "/auth/signout", action);
        const held = pairOf(await app.request("/seed", { method: "POST" }));

        const res = await app.request("/auth/signout", { method: "POST", headers: { cookie: held ?? "" } });

        expect({ answer: await answerOf(res), cookie: pairOf(res), rows: rows.size, still: await whoami(app, held) }).toEqual({
          answer: { status: 503, body: "Service Unavailable" },
          cookie: null,
          rows: 1,
          still: "u9",
        });
      });
    }
  });

  describe("removing a factor signs every other session out", () => {
    function passkeyStore(inner: ReturnType<typeof rowStore>["inner"], failing: { revoke: boolean }) {
      const held = new Set(["c1"]);
      const credentials: CredentialStore = {
        ...createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
        listByUser: async (userId) => ok(held.has("c1") && userId === "u9" ? [createFakeAuthCredential({ id: "c1", userId: "u9" })] : []),
        removeForUser: async (id, userId, _at, origin) => {
          if (failing.revoke) return err(new AuthStoreError("unavailable", "credentials.removeForUser"));
          if (!held.has(id) || userId !== "u9" || origin.sessionTokenHash === null) return ok("not-found" as const);
          held.delete(id);
          await inner.revokeOthers(userId, CLOCK, origin);
          return ok("changed" as const);
        },
      };
      return { credentials, held };
    }
    const passkeyServices = (credentials: CredentialStore): Partial<AuthRequestServices> => ({
      users: createFakeAuthUserStore([signedIn]),
      credentials,
      factors: createFakeFactorRegistry(["passkey"]),
    });
    function totpServices(inner: ReturnType<typeof rowStore>["inner"], failing = false): Partial<AuthRequestServices> {
      const enrolled = createFakeFactorStore(["totp-app"]);
      const totp = {
        ...createFakeFactorService("totp-app"),
        listEnrollments: async (userId: string) => enrolled.listByUser(userId),
      } as AuthSecondFactorService;
      return {
        users: createFakeAuthUserStore([signedIn]),
        enrollments: {
          ...enrolled,
          remove: async ({ userId, at, origin }) => {
            if (failing) return err(new AuthStoreError("unavailable", "factors.remove"));
            await inner.revokeOthers(userId, at, origin);
            return ok("changed" as const);
          },
        },
        factors: createFactorRegistry(enrolled, { primary: createFakeFactorService("email-otp"), second: createFakeSecondFactorOffering([totp]) }),
      };
    }
    const passkeyRemove = (options: AuthWebOptions) => createPasskeyManageActions(options).passkeyRemove;

    it("deletes every other row the user holds on removing a passkey, spares the acting one and another user's, and keeps the visitor signed in", async () => {
      const { sessions, inner, rows } = rowStore();
      const { credentials, held } = passkeyStore(inner, { revoke: false });
      const app = rowApp(sessions, passkeyServices(credentials), "DELETE", "/account/passkeys/:id", passkeyRemove);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      await elsewhere(inner);
      await elsewhere(inner);
      const others = await elsewhere(inner, OTHER);

      const res = await app.request("/account/passkeys/c1", { method: "DELETE", headers: { cookie: cookie ?? "" } });

      expect({ status: res.status, held: [...held], rows: [...rows.keys()].sort(), still: await whoami(app, cookie) }).toEqual({
        status: 303,
        held: [],
        rows: [await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]), others].sort(),
        still: "u9",
      });
    });

    it("answers 404 for a passkey another user holds, asking the store as the visitor and signing out no session of either user", async () => {
      const { sessions, inner, rows } = rowStore();
      const asked: string[][] = [];
      const credentials: CredentialStore = {
        ...createFakeAuthCredentialStore([
          createFakeAuthCredential({ id: "c1", userId: "u9" }),
          createFakeAuthCredential({ id: "c2", userId: OTHER }),
        ]),
        removeForUser: async (id, userId, _at, origin) => {
          asked.push([id, userId, bytesToHex(origin.sessionTokenHash ?? new Uint8Array())]);
          return ok("not-found" as const);
        },
      };
      const app = rowApp(sessions, passkeyServices(credentials), "DELETE", "/account/passkeys/:id", passkeyRemove);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const acting = await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]);
      const before = [acting, await elsewhere(inner), await elsewhere(inner, OTHER)].sort();

      const res = await app.request("/account/passkeys/c2", { method: "DELETE", headers: { cookie: cookie ?? "" } });

      expect({ answer: await answerOf(res), asked, rows: [...rows.keys()].sort() }).toEqual({
        answer: { status: 404, body: "Not Found" },
        asked: [["c2", "u9", acting]],
        rows: before,
      });
    });

    it("keeps the passkey and every session when the revoke fails, and a retry then removes both", async () => {
      const { sessions, inner, rows } = rowStore();
      const failing = { revoke: true };
      const { credentials, held } = passkeyStore(inner, failing);
      const app = rowApp(sessions, passkeyServices(credentials), "DELETE", "/account/passkeys/:id", passkeyRemove);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const acting = await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]);
      const other = await elsewhere(inner);

      const refused = await app.request("/account/passkeys/c1", { method: "DELETE", headers: { cookie: cookie ?? "" } });
      const afterRefusal = { answer: await answerOf(refused), held: [...held], rows: [...rows.keys()].sort() };
      failing.revoke = false;
      const retried = await app.request("/account/passkeys/c1", { method: "DELETE", headers: { cookie: cookie ?? "" } });

      expect({ afterRefusal, retried: { status: retried.status, held: [...held], rows: [...rows.keys()] } }).toEqual({
        afterRefusal: { answer: { status: 503, body: "Service Unavailable" }, held: ["c1"], rows: [acting, other].sort() },
        retried: { status: 303, held: [], rows: [acting] },
      });
    });

    it("deletes every other row the user holds on removing the authenticator app, spares the acting one and another user's, and keeps the visitor signed in", async () => {
      const { sessions, inner, rows } = rowStore();
      const app = rowApp(sessions, totpServices(inner), "DELETE", "/account/totp", (options) => createTotpManageActions(options).totpRemove);
      const held = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      await elsewhere(inner);
      await elsewhere(inner);
      const others = await elsewhere(inner, OTHER);

      const res = await app.request("/account/totp", { method: "DELETE", headers: { cookie: held ?? "" } });

      expect({
        answer: { status: res.status, location: res.headers.get("location") },
        rows: [...rows.keys()].sort(),
        still: await whoami(app, held),
      }).toEqual({
        answer: { status: 303, location: "/account" },
        rows: [await keyOf((await stored(held)).data[AUTH_SESSION_TOKEN_KEY]), others].sort(),
        still: "u9",
      });
    });

    it("answers 503 on removing the authenticator app when its removal batch fails, signing no session out", async () => {
      const { sessions, inner, rows } = rowStore();
      const app = rowApp(sessions, totpServices(inner, true), "DELETE", "/account/totp", (options) => createTotpManageActions(options).totpRemove);
      const held = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      await elsewhere(inner);

      const res = await app.request("/account/totp", { method: "DELETE", headers: { cookie: held ?? "" } });

      expect({ answer: await answerOf(res), rows: rows.size }).toEqual({ answer: { status: 503, body: "Service Unavailable" }, rows: 2 });
    });
  });

  describe("the session list's sign-outs", () => {
    const services: Partial<AuthRequestServices> = { users: createFakeAuthUserStore([signedIn]) };
    const revoke = (options: AuthWebOptions) => createSessionActions(options).sessionRevoke;
    const revokeOthers = (options: AuthWebOptions) => createSessionActions(options).sessionsRevokeOthers;
    const posted = (fields: Record<string, string>, cookie: string | null): RequestInit => ({
      ...formBody(fields),
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookie ?? "" },
    });

    it("signs out everywhere else, leaving only the acting session and another user's, and keeps the visitor signed in", async () => {
      const { sessions, inner, rows } = rowStore();
      const app = rowApp(sessions, services, "POST", "/account/sessions/revoke-others", revokeOthers);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      await elsewhere(inner);
      await elsewhere(inner);
      const others = await elsewhere(inner, OTHER);

      const res = await app.request("/account/sessions/revoke-others", posted({}, cookie));

      expect({
        answer: { status: res.status, location: res.headers.get("location"), notice: await flashedIn(pairOf(res)) },
        rows: [...rows.keys()].sort(),
        still: await whoami(app, cookie),
      }).toEqual({
        answer: { status: 303, location: "/account/sessions", notice: "sessions-revoked" },
        rows: [await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]), others].sort(),
        still: "u9",
      });
    });

    it("sends an admitted visitor whose session holds no token to sign in, as removing a passkey does, revoking nothing", async () => {
      const revokedFor: string[] = [];
      const sessions: AuthSessionStore = {
        ...actionSessions,
        revokeOthers: (userId, at, origin) => (revokedFor.push(userId), actionSessions.revokeOthers(userId, at, origin)),
      };
      const options = optionsWith({ ...services, sessions });
      const app = new Forge();
      app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
      const identity: AuthIdentity = {
        userId: "u9",
        email: signedIn.email,
        isAdmin: false,
        sessionId: SEEDED_SESSION_ID,
        stepUpAt: null,
        stepUpKind: null,
      };
      app.use("*", (context, next) => admitAuthIdentity(context, identity, next));
      mapHandler(app, "POST", "/account/sessions/revoke-others", revokeOthers(options));

      const res = await app.request("/account/sessions/revoke-others", formBody({}));

      expect({ location: res.headers.get("location"), revokedFor }).toEqual({ location: options.paths.auth.signin(), revokedFor: [] });
    });

    it("signs out the one session the form names, and nothing else", async () => {
      const { sessions, inner, rows } = rowStore();
      const app = rowApp(sessions, services, "POST", "/account/sessions/revoke", revoke);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const doomed = await elsewhere(inner);
      const spared = await elsewhere(inner);

      const res = await app.request("/account/sessions/revoke", posted({ session: rows.get(doomed)?.id ?? "" }, cookie));

      expect({
        status: res.status,
        location: res.headers.get("location"),
        notice: await flashedIn(pairOf(res)),
        rows: [...rows.keys()].sort(),
      }).toEqual({
        status: 303,
        location: "/account/sessions",
        notice: "session-revoked",
        rows: [await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]), spared].sort(),
      });
    });

    it("answers 404 for the acting session's own id and for another user's, signing nothing out", async () => {
      const { sessions, inner, rows } = rowStore();
      const app = rowApp(sessions, services, "POST", "/account/sessions/revoke", revoke);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const acting = await keyOf((await stored(cookie)).data[AUTH_SESSION_TOKEN_KEY]);
      const theirs = await elsewhere(inner, OTHER);

      const own = await app.request("/account/sessions/revoke", posted({ session: rows.get(acting)?.id ?? "" }, cookie));
      const other = await app.request("/account/sessions/revoke", posted({ session: rows.get(theirs)?.id ?? "" }, cookie));

      expect({ statuses: [own.status, other.status], rows: rows.size }).toEqual({ statuses: [404, 404], rows: 2 });
    });

    it("refuses a session field that is not a UUID with 422, asking the store nothing", async () => {
      const { sessions, inner, rows } = rowStore(["revoke"]);
      const app = rowApp(sessions, services, "POST", "/account/sessions/revoke", revoke);
      const cookie = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      await elsewhere(inner);

      const res = await app.request("/account/sessions/revoke", posted({ session: "not-a-session" }, cookie));

      expect({ status: res.status, rows: rows.size }).toEqual({ status: 422, rows: 2 });
    });

    it("tells nobody of signing one session out or every other one", async () => {
      const { sessions, inner, rows } = rowStore();
      const notices = createFakeSecurityNotices();
      const one = rowApp(sessions, { ...services, notices }, "POST", "/account/sessions/revoke", revoke);
      const all = rowApp(sessions, { ...services, notices }, "POST", "/account/sessions/revoke-others", revokeOthers);
      const cookie = pairOf(await one.request("/seed?stepped", { method: "POST" }));
      const doomed = await elsewhere(inner);
      await elsewhere(inner);

      const statuses = [
        (await one.request("/account/sessions/revoke", posted({ session: rows.get(doomed)?.id ?? "" }, cookie))).status,
        (await all.request("/account/sessions/revoke-others", posted({}, cookie))).status,
      ];

      expect({ statuses, left: rows.size, sent: notices.sent }).toEqual({ statuses: [303, 303], left: 1, sent: [] });
    });

    it("answers 503 when either store write fails", async () => {
      const { sessions } = rowStore(["revoke", "revokeOthers"]);
      const one = rowApp(sessions, services, "POST", "/account/sessions/revoke", revoke);
      const all = rowApp(sessions, services, "POST", "/account/sessions/revoke-others", revokeOthers);
      const cookie = pairOf(await one.request("/seed?stepped", { method: "POST" }));

      const answers = [
        await answerOf(await one.request("/account/sessions/revoke", posted({ session: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b" }, cookie))),
        await answerOf(await all.request("/account/sessions/revoke-others", posted({}, cookie))),
      ];

      expect(answers).toEqual([
        { status: 503, body: "Service Unavailable" },
        { status: 503, body: "Service Unavailable" },
      ]);
    });
  });

  describe("a step-up lands on the row", () => {
    const stepUpServices: Partial<AuthRequestServices> = {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore(["totp-app"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([createFakeFactorService("totp-app")]),
      }),
      signin: createFakeAuthSigninFlow({ stepUp: async () => ok({ kind: "totp-app" as const, userId: "u9", verifiedAt: CLOCK }) }),
    };
    const passkey = {
      ...createFakeFactorService("passkey"),
      verifyChallenge: async (userId: string, _presented: string, at: number) => ok({ kind: "passkey" as const, userId, verifiedAt: at }),
    } as AuthSecondFactorService;
    const passkeyServices: Partial<AuthRequestServices> = {
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore(["passkey"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey]),
      }),
    };
    const enrolling = (kind: AuthSecondFactorKind): Partial<AuthRequestServices> => {
      const service = {
        ...createFakeFactorService(kind),
        completeEnrollment: async (userId: string) => ok({ userId, kind } as AuthFactor),
      } as AuthSecondFactorService;
      return {
        users: createFakeAuthUserStore([signedIn]),
        factors: createFactorRegistry(createFakeFactorStore([]), {
          primary: createFakeFactorService("email-otp"),
          second: createFakeSecondFactorOffering([service], [kind]),
        }),
      };
    };
    const pendingEnrollment = (
      sessions: AuthSessionStore,
      kind: AuthSecondFactorKind,
      medium: "html" | "json",
      handler: RequestHandler,
    ): TestAction => {
      const owing = { factors: () => createFakeFactorRegistry([kind], [kind]), stepUpPath: "/auth/verify", now: () => CLOCK };
      const enrollmentPaths = listAuthEnrollmentPaths(createFakeAuthWebOptions().paths.auth);
      return {
        middleware: [
          requireAuth({ ...owing, services: createFakeAuthServicesResolver({ sessions }), signinPath: "/auth/signin", clearsStepUp: true }),
          requirePendingEnrollment({ ...owing, enrollmentPaths, settledPath: "/account", medium }),
        ],
        handler,
      };
    };
    const steps = [
      {
        via: "a confirmed mandatory authenticator app",
        kind: "totp-app",
        services: enrolling("totp-app"),
        pattern: "/auth/enroll/totp",
        init: () => formBody({ code: "123456" }),
        action: (options: AuthWebOptions, sessions: AuthSessionStore) =>
          pendingEnrollment(sessions, "totp-app", "html", createTotpEnrollActions(options).totpEnroll),
        status: 303,
        refusal: { status: 503, body: "Service Unavailable" },
      },
      {
        via: "a registered mandatory passkey",
        kind: "passkey",
        services: enrolling("passkey"),
        pattern: "/auth/enroll/passkey/register/finish",
        init: () => jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }),
        action: (options: AuthWebOptions, sessions: AuthSessionStore) =>
          pendingEnrollment(sessions, "passkey", "json", createPasskeyEnrollActions(options).finish),
        status: 200,
        refusal: { status: 503, body: JSON.stringify({ error: "The passkey service is unavailable." }) },
      },
      {
        via: "a verified code",
        kind: "totp-app",
        services: stepUpServices,
        pattern: "/auth/verify",
        init: () => solvedBody("auth-verify", { code: "123456" }),
        action: (options: AuthWebOptions) => createVerifyActions(options).submit,
        status: 303,
        refusal: { status: 503, body: "Service Unavailable" },
      },
      {
        via: "a verified passkey assertion",
        kind: "passkey",
        services: passkeyServices,
        pattern: "/auth/verify/passkey/finish",
        init: () => jsonBody(assertion),
        action: (options: AuthWebOptions) => createPasskeyStepUpActions(options).finish,
        status: 200,
        refusal: { status: 503, body: JSON.stringify({ error: "The passkey service is unavailable." }) },
      },
    ] as const;

    for (const { via, kind, services, pattern, init, action, status, refusal } of steps) {
      it(`moves the row onto a new token carrying the step-up on ${via}, so the token held before it no longer resolves`, async () => {
        const { sessions, rows } = rowStore();
        const app = rowApp(sessions, services, "POST", pattern, action);
        const held = pairOf(await app.request("/seed", { method: "POST" }));
        const before = (await stored(held)).data[AUTH_SESSION_TOKEN_KEY];

        const body = init();
        const res = await app.request(pattern, { ...body, headers: { ...(body.headers as Record<string, string>), cookie: held ?? "" } });
        const after = (await stored(pairOf(res))).data[AUTH_SESSION_TOKEN_KEY];

        expect({
          status: res.status,
          rotated: typeof after === "string" && after !== before,
          rows: [...rows].map(([key, row]) => [key, row.stepUpAt, row.stepUpKind]),
          previous: await sessions.resolve(await sha256(String(before)), CLOCK),
        }).toEqual({ status, rotated: true, rows: [[await keyOf(after), CLOCK, kind]], previous: ok(null) });
      });

      it(`answers ${via} with 503 when the row cannot take the step-up`, async () => {
        const { sessions, rows } = rowStore(["rotate"]);
        const app = rowApp(sessions, services, "POST", pattern, action);
        const held = pairOf(await app.request("/seed", { method: "POST" }));

        const body = init();
        const res = await app.request(pattern, { ...body, headers: { ...(body.headers as Record<string, string>), cookie: held ?? "" } });

        expect({ answer: await answerOf(res), stepUps: [...rows.values()].map((row) => row.stepUpAt) }).toEqual({
          answer: refusal,
          stepUps: [null],
        });
      });
    }

    const kindCases = [
      ...(["email-otp", "totp-app", "recovery-code"] as const).map((kind) => ({
        kind,
        services: { ...stepUpServices, signin: createFakeAuthSigninFlow({ stepUp: async () => ok({ kind, userId: "u9", verifiedAt: CLOCK }) }) },
        pattern: "/auth/verify",
        url: "/auth/verify?factor=totp-app",
        init: () => solvedBody("auth-verify", { code: "123456" }),
        action: (options: AuthWebOptions) => createVerifyActions(options).submit,
        status: 303,
      })),
      {
        kind: "passkey" as const,
        services: passkeyServices,
        pattern: "/auth/verify/passkey/finish",
        url: "/auth/verify/passkey/finish",
        init: () => jsonBody(assertion),
        action: (options: AuthWebOptions) => createPasskeyStepUpActions(options).finish,
        status: 200,
      },
    ];

    for (const { kind, services, pattern, url, init, action, status } of kindCases) {
      it(`records ${kind} as the kind a step-up by ${kind} verified with, whatever kind the URL asked for`, async () => {
        const { sessions } = rowStore();
        const app = rowApp(sessions, services, "POST", pattern, action);
        const held = pairOf(await app.request("/seed", { method: "POST" }));

        const body = init();
        const res = await app.request(url, { ...body, headers: { ...(body.headers as Record<string, string>), cookie: held ?? "" } });
        const after = await createCookieSessionStorage().read(null);
        after.set(AUTH_SESSION_TOKEN_KEY, (await stored(pairOf(res))).data[AUTH_SESSION_TOKEN_KEY]);
        const resolved = await resolveAuthIdentity(after, sessions, CLOCK);
        const identity = resolved.ok ? resolved.data : null;

        expect({ status: res.status, stepUpAt: identity?.stepUpAt, stepUpKind: identity?.stepUpKind }).toEqual({
          status,
          stepUpAt: CLOCK,
          stepUpKind: kind,
        });
      });
    }
  });

  describe("a single-factor re-proof through the resend action", () => {
    async function reproofScene(guessWindowMs?: number, backing?: { readonly state: OtpStateStore; readonly user: AuthUser }) {
      const user = backing?.user ?? signedIn;
      let clock = CLOCK;
      const now = () => clock;
      const sent: AuthMessage[] = [];
      const codes = new Map<string, OtpState & { readonly binding: string }>();
      const live = (userId: string, at: number, binding: Uint8Array) => {
        const held = codes.get(userId);
        return held !== undefined && held.expiresAt > at && held.binding === bytesToHex(binding) ? held : undefined;
      };
      const state: OtpStateStore = backing?.state ?? {
        issue: async (userId, code, cooldownMs, binding) => {
          const held = codes.get(userId);
          if (held !== undefined && held.issuedAt > code.issuedAt - cooldownMs) return ok({ status: "refused" as const });
          codes.set(userId, { ...code, attempts: held?.attempts ?? 0, binding: bytesToHex(binding) });
          return ok({ status: "issued" as const });
        },
        countAttempt: async (userId, at, { maxAttempts }, binding) => {
          const held = live(userId, at, binding);
          if (held === undefined || held.attempts >= maxAttempts) return ok({ state: null, ceilingReached: false });
          const spent = { ...held, attempts: held.attempts + 1 };
          codes.set(userId, spent);
          return ok({ state: spent, ceilingReached: false });
        },
        read: async (userId, at, binding) => ok(live(userId, at, binding) ?? null),
        discard: async () => ok(),
        clear: async (userId) => (codes.delete(userId), ok(null)),
        unlock: async () => ok(false),
      };
      const consumed = new Set<string>();
      const nonces = {
        markConsumed: async (key: string) => {
          if (consumed.has(key)) return ok(false);
          consumed.add(key);
          return ok(true);
        },
      };
      const keys = await importAuthKeyRing(["17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162"]);
      const notifier = { send: async (message: AuthMessage) => (sent.push(message), ok()) };
      const emailOtp = createEmailOtpFactor({
        keys,
        state,
        nonces,
        notifier,
        address: async () => ok(user.email),
        unlockUrl: (token) => `https://app.example/auth/unlock?token=${token}`,
        ...(guessWindowMs === undefined ? {} : { guessWindowMs }),
      });
      const users = createFakeAuthUserStore([user]);
      const factors = createFactorRegistry(createFakeFactorStore([]), { primary: emailOtp });
      const sessions = createFakeAuthSessionStore([user]);
      const signin = createSigninFlow({ keys, users, state, factors, defer: () => undefined });
      const services = createFakeAuthServices({ users, factors, signin, sessions });
      const options = postingOptions({ resolveServices: () => services, now });

      const app = new Forge();
      app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
      app.use("*", resolveAuth({ services: createFakeAuthServicesResolver({ sessions }), now }));
      app.use("*", (context, next) => {
        csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
        csrfFieldCtx.set(context, "_csrf");
        return next();
      });
      mapHandler(app, "POST", "/seed", async (context) => {
        await establishAuthSession(sessionCtx.get(context), sessions, user.id, clock, clock, { kind: "email-otp" });
        return new Response("seeded");
      });
      const verify = createVerifyActions(options);
      mapHandler(app, "POST", "/auth/verify/resend", verify.resend);
      mapHandler(app, "POST", "/auth/verify", verify.submit);
      const fresh = requireFreshStepUp({ stepUpPath: "/auth/verify", now });
      const required = requireAuth({
        services: createFakeAuthServicesResolver({ sessions }),
        signinPath: "/auth/signin",
        factors: () => factors,
        stepUpPath: "/auth/verify",
        now,
      });
      mapHandler(app, "POST", "/account/email", { middleware: [required, fresh], handler: () => new Response("changed") });

      const browser = async () => {
        let cookie = "";
        const send = async (path: string, init: RequestInit = { method: "POST" }) => {
          const res = await app.request(path, { ...init, headers: { ...(init.headers as Record<string, string>), cookie } });
          cookie = pairOf(res) ?? cookie;
          return res;
        };
        await send("/seed");
        return send;
      };
      return { send: await browser(), browser, sent, advance: (ms: number) => void (clock += ms) };
    }

    const lastCode = (sent: readonly AuthMessage[]) => {
      const last = sent.at(-1);
      return last?.kind === "otp" ? last.code : "";
    };

    it("mails exactly one code, and presenting it lets a guarded mutation through that was refused before", async () => {
      const { send, sent } = await reproofScene();
      const before = await send("/account/email");
      const resent = await send("/auth/verify/resend", solvedBody("auth-resend", {}));
      const mailed = sent.length;
      const verified = await send("/auth/verify", solvedBody("auth-verify", { code: lastCode(sent) }));
      const after = await send("/account/email");

      expect({
        before: { status: before.status, location: before.headers.get("location") },
        resent: resent.status,
        mailed,
        to: sent.map((message) => message.to),
        verified: verified.status,
        after: { status: after.status, body: await after.text() },
      }).toEqual({
        before: { status: 303, location: "/auth/verify" },
        resent: 303,
        mailed: 1,
        to: [signedIn.email],
        verified: 303,
        after: { status: 200, body: "changed" },
      });
    });

    it("refuses the code in another browser of the same account, which leaves the asking browser its whole budget", async () => {
      const { send, browser, sent } = await reproofScene();
      const other = await browser();
      const submit = (from: typeof send, code: string) => from("/auth/verify", solvedBody("auth-verify", { code }));
      await send("/auth/verify/resend", solvedBody("auth-resend", {}));
      const code = lastCode(sent);
      const wrong = code === "000000" ? "111111" : "000000";

      const foreign: number[] = [];
      for (let ordinal = 0; ordinal <= AUTH_OTP_MAX_ATTEMPTS; ordinal++) foreign.push((await submit(other, code)).status);
      const own: number[] = [];
      for (let ordinal = 1; ordinal < AUTH_OTP_MAX_ATTEMPTS; ordinal++) own.push((await submit(send, wrong)).status);
      const right = await submit(send, code);
      const after = await send("/account/email");

      expect({ foreign, own, right: right.status, after: after.status, otherAfter: (await other("/account/email")).status }).toEqual({
        foreign: Array.from({ length: AUTH_OTP_MAX_ATTEMPTS + 1 }, () => 422),
        own: Array.from({ length: AUTH_OTP_MAX_ATTEMPTS - 1 }, () => 422),
        right: 303,
        after: 200,
        otherAfter: 303,
      });
    });

    const spentWindows = [
      { guessWindowMs: undefined, window: "the default fifteen-minute guess window", retryAfter: "900" },
      { guessWindowMs: 90_001, window: "a guess window one millisecond past 90 seconds, rounded up", retryAfter: "91" },
    ] as const;

    for (const { guessWindowMs, window, retryAfter } of spentWindows) {
      it(`answers the guess past a spent budget at 429 with a Retry-After of ${window}, not the minute's resend cooldown`, async () => {
        const { send, sent } = await reproofScene(guessWindowMs);
        await send("/auth/verify/resend", solvedBody("auth-resend", {}));
        const code = lastCode(sent);
        const wrong = code === "000000" ? "111111" : "000000";
        const answers = [];
        for (const presented of [...Array.from({ length: AUTH_OTP_MAX_ATTEMPTS }, () => wrong), code]) {
          const res = await send("/auth/verify", solvedBody("auth-verify", { code: presented }));
          answers.push({ status: res.status, retryAfter: res.headers.get("retry-after") });
        }
        expect(answers).toEqual([
          ...Array.from({ length: AUTH_OTP_MAX_ATTEMPTS }, () => ({ status: 422, retryAfter: null })),
          { status: 429, retryAfter },
        ]);
      });
    }

    it("mails again once the default minute's cooldown has run, and not the millisecond before", async () => {
      const { send, sent, advance } = await reproofScene();
      const counts: number[] = [];
      for (const wait of [0, 59_999, 1]) {
        advance(wait);
        await send("/auth/verify/resend", solvedBody("auth-resend", {}));
        counts.push(sent.length);
      }
      expect(counts).toEqual([1, 1, 2]);
    });

    describe("on an account whose emailed codes are locked, from the browser holding a live code", () => {
      const owner = createFakeAuthUser({ id: generateUuidv7(), email: "owner@example.com" });
      let sqlite: AuthSqlite;

      beforeAll(async () => {
        sqlite = await openAuthSqlite();
      });

      afterAll(async () => {
        await sqlite.dispose();
      });

      async function lockedScene() {
        await sqlite.d1.reset();
        await sqlite.signUp(owner.id);
        const scene = await reproofScene(undefined, { state: createOtpStateStore(sqlite.client), user: owner });
        await scene.send("/auth/verify/resend", solvedBody("auth-resend", {}));
        const code = lastCode(scene.sent);
        await sqlite.d1.binding
          .prepare("UPDATE auth_otp_budget SET failed_total = 30, locked_at = ? WHERE user_id = ?")
          .bind(CLOCK, convertUuidToBytes(owner.id))
          .run();
        return { ...scene, code };
      }

      it("answers a wrong code at 422 with the did-not-match notice, not a lock, and the guarded mutation stays refused", async () => {
        const { send, code } = await lockedScene();
        const res = await send("/auth/verify", solvedBody("auth-verify", { code: code === "000000" ? "111111" : "000000" }));
        const after = await send("/account/email");
        expect({
          status: res.status,
          notice: refusalIn(await res.text()),
          after: { status: after.status, location: after.headers.get("location") },
        }).toEqual({
          status: 422,
          notice: "That did not match. Ask for a new code and try again.",
          after: { status: 303, location: "/auth/verify" },
        });
      });

      it("lets the right code through, so the guarded mutation is admitted", async () => {
        const { send, code } = await lockedScene();
        const verified = await send("/auth/verify", solvedBody("auth-verify", { code }));
        const after = await send("/account/email");
        expect({ verified: verified.status, after: { status: after.status, body: await after.text() } }).toEqual({
          verified: 303,
          after: { status: 200, body: "changed" },
        });
      });
    });
  });

  describe("an admin claim moves the row onto a new token", () => {
    const claim = (options: AuthWebOptions): TestAction => ({
      middleware: [approvedSession(), requireApproval(createFakeApproval())],
      handler: createAdminElevateActions(options).submit,
    });

    function claimingStore(users: AuthUser[], inner: AuthSessionStore, failing: { rotation: boolean }): AdminUserStore {
      return createFakeAdminUserStore(users, {
        claimFirstAdmin: async (id, _at, rotation) => {
          if (failing.rotation) return err(new AuthStoreError("unavailable", "adminUsers.claimFirstAdmin"));
          const index = users.findIndex((user) => user.id === id);
          const user = users[index];
          if (user === undefined) return ok("not-found" as const);
          users[index] = { ...user, isAdmin: true };
          if (rotation !== undefined) await inner.rotate(rotation.replaces, rotation.tokenHash);
          return ok("changed" as const);
        },
      });
    }

    async function claimScene(failing: { rotation: boolean }) {
      const users = [signedIn];
      const inner = createFakeAuthSessionStore(users);
      const app = rowApp(
        inner,
        { users: createFakeAuthUserStore([signedIn]), admin: claimingStore(users, inner, failing) },
        "POST",
        "/admin/elevate",
        claim,
      );
      const held = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const before = (await stored(held)).data[AUTH_SESSION_TOKEN_KEY];
      const res = await app.request("/admin/elevate", {
        ...formBody({ confirm: "yes" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: held ?? "" },
      });
      return { users, inner, res, before };
    }

    it("retires the token held before the claim and sets a cookie carrying a different one that resolves", async () => {
      const { inner, res, before } = await claimScene({ rotation: false });
      const after = (await stored(pairOf(res))).data[AUTH_SESSION_TOKEN_KEY];
      const resolved = await inner.resolve(await sha256(String(after)), CLOCK);

      expect({
        answer: { status: res.status, location: res.headers.get("location") },
        rotated: typeof after === "string" && after !== before,
        previous: await inner.resolve(await sha256(String(before)), CLOCK),
        elevated: resolved.ok && resolved.data?.user.isAdmin,
      }).toEqual({ answer: { status: 303, location: "/admin/users" }, rotated: true, previous: ok(null), elevated: true });
    });

    it("lands no claim when the rotation fails, so the token held before it still resolves to an unelevated session", async () => {
      const { users, inner, res, before } = await claimScene({ rotation: true });
      const resolved = await inner.resolve(await sha256(String(before)), CLOCK);

      expect({
        answer: await answerOf(res),
        admin: users.map((user) => user.isAdmin),
        previous: resolved.ok && resolved.data ? { userId: resolved.data.user.id, isAdmin: resolved.data.user.isAdmin } : null,
      }).toEqual({ answer: { status: 503, body: "Service Unavailable" }, admin: [false], previous: { userId: "u9", isAdmin: false } });
    });

    it("leaves the session on the token it held when the claim arrives second, so a refused claim signs nobody out", async () => {
      const users = [signedIn];
      const inner = createFakeAuthSessionStore(users);
      const admin = createFakeAdminUserStore(users, { claimFirstAdmin: async () => ok("admin-exists" as const) });
      const app = rowApp(inner, { users: createFakeAuthUserStore([signedIn]), admin }, "POST", "/admin/elevate", claim);
      const held = pairOf(await app.request("/seed?stepped", { method: "POST" }));
      const before = (await stored(held)).data[AUTH_SESSION_TOKEN_KEY];

      const res = await app.request("/admin/elevate", {
        ...formBody({ confirm: "yes" }),
        headers: { "content-type": "application/x-www-form-urlencoded", cookie: held ?? "" },
      });
      const after = (await stored(pairOf(res) ?? held)).data[AUTH_SESSION_TOKEN_KEY];
      const resolved = await inner.resolve(await sha256(String(before)), CLOCK);

      expect({ status: res.status, token: after === before, previous: resolved.ok && resolved.data?.user.id }).toEqual({
        status: 409,
        token: true,
        previous: "u9",
      });
    });
  });
});

describe("the security notice each account-changing action sends", () => {
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const confirmed = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const offering = (service: AuthSecondFactorService) =>
    createFactorRegistry(createFakeFactorStore([service.kind]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([service]),
    });

  function adminUpdate(target: AuthUser, outcome: AdminUserOutcome = "changed") {
    const notices = createFakeSecurityNotices();
    const actors: string[] = [];
    const recorded = async ({ adminId }: AdminUserWrite) => (actors.push(adminId), ok(outcome));
    const admin = createFakeAdminUserStore([target], { setAdmin: recorded, setDeactivated: recorded });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin, notices });
    const app = mounted(actionApp({ fresh: true, userId: "u9", admin: true }), "POST", "/admin/users/:id", createAdminUserActions(options).update);
    return { app, notices, actors };
  }

  for (const { name, target, form, type } of [
    { name: "a grant", target: member, form: { role: "admin", expectedRole: "member" }, type: "admin-granted" },
    { name: "a revocation", target: { ...member, isAdmin: true }, form: { role: "member", expectedRole: "admin" }, type: "admin-revoked" },
    { name: "a deactivation", target: member, form: { status: "deactivated", expectedStatus: "active" }, type: "account-deactivated" },
    {
      name: "a reactivation",
      target: { ...member, deactivatedAt: 1 },
      form: { status: "active", expectedStatus: "deactivated" },
      type: "account-reactivated",
    },
  ] as const) {
    it(`records the acting administrator on ${name} and tells the account's own address`, async () => {
      const { app, notices, actors } = adminUpdate(target);
      await app.request("/admin/users/u2", formBody(form, "POST"));
      expect({ actors, sent: notices.sent }).toEqual({
        actors: ["u9"],
        sent: [{ to: "member@example.com", notice: { type, factorKind: null, at: 1_000 } }],
      });
    });
  }

  it("tells nobody of a role or status write that found the account already so, still answering it as done", async () => {
    const deactivated = adminUpdate(member, "unchanged");
    const deactivate = await deactivated.app.request("/admin/users/u2", formBody({ status: "deactivated", expectedStatus: "active" }, "POST"));
    const granted = adminUpdate(member, "unchanged");
    const grant = await granted.app.request("/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST"));
    expect({ statuses: [deactivate.status, grant.status], sent: [...deactivated.notices.sent, ...granted.notices.sent] }).toEqual({
      statuses: [200, 200],
      sent: [],
    });
  });

  it("tells nobody of a role or status change the last-admin guard refused", async () => {
    const demoted = adminUpdate({ ...member, isAdmin: true }, "last-admin-demote");
    await demoted.app.request("/admin/users/u2", formBody({ role: "member", expectedRole: "admin" }, "POST"));
    const deactivated = adminUpdate(member, "last-admin-deactivate");
    await deactivated.app.request("/admin/users/u2", formBody({ status: "deactivated", expectedStatus: "active" }, "POST"));
    expect([demoted.notices.sent, deactivated.notices.sent]).toEqual([[], []]);
  });

  it("tells the claimant's own address of a landed first-admin claim, and nobody of a refused one", async () => {
    const claimed = createFakeSecurityNotices();
    const claimOptions = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin: createFakeAdminUserStore([signedIn]), notices: claimed });
    await mounted(
      approved(actionApp({ fresh: true, userId: "u9" })),
      "POST",
      "/admin/elevate",
      createAdminElevateActions(claimOptions).submit,
    ).request("/admin/elevate", formBody({ confirm: "yes" }));
    const refused = createFakeSecurityNotices();
    const existing = createFakeAuthUser({ id: "u1", isAdmin: true });
    const refusedOptions = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      admin: createFakeAdminUserStore([existing]),
      notices: refused,
    });
    await mounted(
      approved(actionApp({ fresh: true, userId: "u9" })),
      "POST",
      "/admin/elevate",
      createAdminElevateActions(refusedOptions).submit,
    ).request("/admin/elevate", formBody({ confirm: "yes" }));
    expect({ claimed: claimed.sent, refused: refused.sent }).toEqual({
      claimed: [{ to: "grace@example.com", notice: { type: "admin-granted", factorKind: null, at: 1_000 } }],
      refused: [],
    });
  });

  it("tells the holder a passkey was removed, and nobody when the passkey was not theirs", async () => {
    const notices = createFakeSecurityNotices();
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["passkey"]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
      notices,
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "DELETE",
      "/account/passkeys/:id",
      createPasskeyManageActions(options).passkeyRemove,
    );
    const statuses = [
      (await app.request("/account/passkeys/c1", { method: "DELETE" })).status,
      (await app.request("/account/passkeys/c9", { method: "DELETE" })).status,
    ];
    expect({ statuses, sent: notices.sent }).toEqual({
      statuses: [303, 404],
      sent: [{ to: "grace@example.com", notice: { type: "factor-removed", factorKind: "passkey", at: 1_000 } }],
    });
  });

  it("tells the holder a passkey was added once the ceremony finishes, and nobody when it is refused", async () => {
    const sentFor = async (completed: boolean) => {
      const notices = createFakeSecurityNotices();
      const passkey = {
        ...createFakeFactorService("passkey"),
        completeEnrollment: async () => (completed ? ok(confirmed("passkey")) : err("unrecognized" as const)),
      } as AuthSecondFactorService;
      const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: offering(passkey), notices });
      const app = mounted(
        withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() })),
        "POST",
        "/account/passkeys/register/finish",
        createPasskeyAccountEnrollActions(options).finish,
      );
      await app.request("/account/passkeys/register/finish", jsonBody({ credential: { id: "c1" } }));
      return notices.sent;
    };
    expect({ finished: await sentFor(true), refused: await sentFor(false) }).toEqual({
      finished: [{ to: "grace@example.com", notice: { type: "factor-added", factorKind: "passkey", at: 1_000 } }],
      refused: [],
    });
  });

  it("tells the holder an authenticator app was added, from either enrollment page, and nobody when the code is refused", async () => {
    const sentFor = async (completed: boolean, actions: typeof createTotpEnrollActions | typeof createTotpManageActions) => {
      const notices = createFakeSecurityNotices();
      const totp = {
        ...createFakeFactorService("totp-app"),
        completeEnrollment: async () => (completed ? ok(confirmed("totp-app")) : err("unrecognized" as const)),
      } as AuthSecondFactorService;
      const factors =
        actions === createTotpEnrollActions
          ? createFactorRegistry(createFakeFactorStore([]), {
              primary: createFakeFactorService("email-otp"),
              second: createFakeSecondFactorOffering([totp], ["totp-app"]),
            })
          : offering(totp);
      const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors, notices });
      const app = mounted(
        actionApp({ fresh: actions === createTotpManageActions, userId: "u9", signedInAt: 1_000 }),
        "POST",
        "/totp",
        actions(options).totpEnroll,
      );
      await app.request("/totp", formBody({ code: "123456" }));
      return notices.sent;
    };
    const added = [{ to: "grace@example.com", notice: { type: "factor-added", factorKind: "totp-app", at: 1_000 } }];
    expect([
      await sentFor(true, createTotpEnrollActions),
      await sentFor(true, createTotpManageActions),
      await sentFor(false, createTotpEnrollActions),
    ]).toEqual([added, added, []]);
  });

  it("tells the holder an authenticator app was removed, and nobody when there was none or only an unfinished one", async () => {
    const sentFor = async (held: readonly AuthFactor[]) => {
      const notices = createFakeSecurityNotices();
      const totp = { ...createFakeFactorService("totp-app"), listEnrollments: async () => ok(held) } as AuthSecondFactorService;
      const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: offering(totp), notices });
      const app = mounted(actionApp({ fresh: true, userId: "u9" }), "DELETE", "/account/totp", createTotpManageActions(options).totpRemove);
      await app.request("/account/totp", { method: "DELETE" });
      return notices.sent;
    };
    expect({
      removed: await sentFor([confirmed("totp-app")]),
      unfinished: await sentFor([{ ...confirmed("totp-app"), confirmedAt: null }]),
      none: await sentFor([]),
    }).toEqual({
      removed: [{ to: "grace@example.com", notice: { type: "factor-removed", factorKind: "totp-app", at: 1_000 } }],
      unfinished: [],
      none: [],
    });
  });

  it("tells the holder a recovery code was spent on a step-up, and nobody for another factor's step-up or a refused code", async () => {
    const sentFor = async (stepUp: AuthSigninFlow["stepUp"]) => {
      const notices = createFakeSecurityNotices();
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: offering(createFakeFactorService("totp-app")),
        signin: createFakeAuthSigninFlow({ stepUp }),
        notices,
      });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      return notices.sent;
    };
    expect({
      recovery: await sentFor(async (userId, _kind, _code, at) => ok({ kind: "recovery-code" as const, userId, verifiedAt: at })),
      totp: await sentFor(async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at })),
      refused: await sentFor(async () => err("unrecognized" as const)),
    }).toEqual({
      recovery: [{ to: "grace@example.com", notice: { type: "recovery-code-used", factorKind: "recovery-code", at: 1_000 } }],
      totp: [],
      refused: [],
    });
  });

  it("tells the holder how many wrong codes went before a step-up that reports them, naming the factor they were entered against, and nobody of one that reports none", async () => {
    const sentFor = async (stepUp: AuthSigninFlow["stepUp"]) => {
      const notices = createFakeSecurityNotices();
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn]),
        factors: offering(createFakeFactorService("totp-app")),
        signin: createFakeAuthSigninFlow({ stepUp }),
        notices,
      });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      return notices.sent;
    };
    const guessed = { factorKind: "totp-app", guesses: 5 } as const;
    expect({
      totp: await sentFor(async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at, guessed })),
      recovery: await sentFor(async (userId, _kind, _code, at) => ok({ kind: "recovery-code" as const, userId, verifiedAt: at, guessed })),
      none: await sentFor(async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at })),
    }).toEqual({
      totp: [{ to: "grace@example.com", notice: { type: "factor-guesses", factorKind: "totp-app", at: 1_000, guesses: 5 } }],
      recovery: [
        { to: "grace@example.com", notice: { type: "recovery-code-used", factorKind: "recovery-code", at: 1_000 } },
        { to: "grace@example.com", notice: { type: "factor-guesses", factorKind: "totp-app", at: 1_000, guesses: 5 } },
      ],
      none: [],
    });
  });

  it("tells the signed-in address how many wrong emailed codes went before a completed sign-in, even where the session write then fails", async () => {
    const sentFor = async (guessed: { readonly factorKind: "email-otp"; readonly guesses: number } | undefined, sessionsFail: boolean) => {
      const notices = createFakeSecurityNotices();
      const completed = {
        user: signedIn,
        kind: "email-otp" as const,
        resolution: { status: "satisfied" as const },
        ...(guessed ? { guessed } : {}),
      };
      const options = optionsWith({
        signin: createFakeAuthSigninFlow({ complete: async () => ok(completed) }),
        notices,
        ...(sessionsFail ? { sessions: { ...actionSessions, create: async () => err(new AuthStoreError("unavailable", "sessions.create")) } } : {}),
      });
      const app = mounted(actionApp({ pendingEmail: "grace@example.com" }), "POST", "/auth/verify", createVerifyActions(options).submit);
      const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
      return { status: res.status, sent: notices.sent };
    };
    const told = [{ to: "grace@example.com", notice: { type: "factor-guesses", factorKind: "email-otp", at: 1_000, guesses: 3 } }];
    expect({
      counted: await sentFor({ factorKind: "email-otp", guesses: 3 }, false),
      failedSession: await sentFor({ factorKind: "email-otp", guesses: 3 }, true),
      uncounted: await sentFor(undefined, false),
    }).toEqual({ counted: { status: 303, sent: told }, failedSession: { status: 503, sent: told }, uncounted: { status: 303, sent: [] } });
  });

  it("tells the holder how many wrong authenticator-app codes a passkey step-up cleared, and nobody where it cleared none", async () => {
    const sentFor = async (guessed: { readonly factorKind: "totp-app"; readonly guesses: number } | undefined) => {
      const notices = createFakeSecurityNotices();
      const passkey = {
        ...createFakeFactorService("passkey"),
        verifyChallenge: async (userId: string, _presented: string, at: number) =>
          ok({ kind: "passkey" as const, userId, verifiedAt: at, ...(guessed ? { guessed } : {}) }),
      } as AuthSecondFactorService;
      const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: offering(passkey), notices });
      const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify/passkey/finish", createPasskeyStepUpActions(options).finish);
      await app.request("/auth/verify/passkey/finish", jsonBody({ credential: { id: "c", response: {} } }));
      return notices.sent;
    };
    expect({ counted: await sentFor({ factorKind: "totp-app", guesses: 7 }), uncounted: await sentFor(undefined) }).toEqual({
      counted: [{ to: "grace@example.com", notice: { type: "factor-guesses", factorKind: "totp-app", at: 1_000, guesses: 7 } }],
      uncounted: [],
    });
  });
});

describe("every onward redirect a confirmed factor earns answers 503 when the factor demand goes unreadable after it", () => {
  const confirmedRow = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });

  function goingDown(kind: "totp-app" | "passkey", held: readonly AuthFactorKind[]) {
    let down = false;
    const accepting = {
      ...createFakeFactorService(kind),
      verifyChallenge: async (userId: string, _presented: string, at: number) => {
        down = true;
        return ok({ kind, userId, verifiedAt: at });
      },
      completeEnrollment: async () => {
        down = true;
        return ok(confirmedRow(kind));
      },
    } as AuthSecondFactorService;
    const registry = createFactorRegistry(createFakeFactorStore(held), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([accepting], [kind]),
    });
    const factors = {
      ...registry,
      resolve: (...args: Parameters<typeof registry.resolve>) =>
        down ? Promise.resolve(err(new AuthStoreError("unavailable", "factors.resolve"))) : registry.resolve(...args),
    };
    const signin = createFakeAuthSigninFlow({
      stepUp: async (userId, stepped, _code, at) => {
        down = true;
        return ok({ kind: stepped, userId, verifiedAt: at });
      },
    });
    return optionsWith({ users: createFakeAuthUserStore([signedIn]), factors, signin });
  }

  const PLAIN = { status: 503, body: "Service Unavailable" };

  const ceremonies = [
    {
      label: "a step-up by passkey",
      route: "/auth/verify/passkey/finish",
      action: () => createPasskeyStepUpActions(goingDown("passkey", ["passkey", "recovery-code"])).finish,
      init: jsonBody({ credential: { id: "c", response: {} } }),
    },
    {
      label: "an owed passkey enrollment",
      route: "/auth/enroll/passkey/register/finish",
      action: () => createPasskeyEnrollActions(goingDown("passkey", [])).finish,
      init: jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }),
    },
    {
      label: "a passkey enrollment from the account pages",
      route: "/account/passkeys/register/finish",
      action: () => createPasskeyAccountEnrollActions(goingDown("passkey", [])).finish,
      init: jsonBody({ credential: { id: "cred-1" }, nickname: "Laptop" }),
    },
  ] as const;

  for (const { label, route, action, init } of ceremonies) {
    it(`answers ${label} with 200 and an empty body, since its page names where the browser goes and the finish reads no demand`, async () => {
      const app = withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() }));
      const res = await mounted(app, "POST", route, action()).request(route, init);
      expect({ status: res.status, body: await res.json() }).toEqual({ status: 200, body: {} });
    });
  }

  const callers = [
    {
      label: "an owed authenticator-app enrollment",
      route: "/auth/enroll/totp",
      action: () => createTotpEnrollActions(goingDown("totp-app", [])).totpEnroll,
      init: formBody({ code: "123456" }),
      expected: PLAIN,
    },
    {
      label: "an authenticator-app enrollment from the account pages",
      route: "/account/totp",
      action: () => createTotpManageActions(goingDown("totp-app", [])).totpEnroll,
      init: formBody({ code: "123456" }),
      expected: PLAIN,
    },
  ] as const;

  for (const { label, route, action, init, expected } of callers) {
    it(`answers ${label} with 503 and no redirect`, async () => {
      const res = await mounted(actionApp({ fresh: route === "/account/totp", userId: "u9", signedInAt: 1_000 }), "POST", route, action()).request(
        route,
        init,
      );
      expect({ answer: { status: res.status, body: await res.text() }, location: res.headers.get("location") }).toEqual({
        answer: expected,
        location: null,
      });
    });
  }
});

describe("the verify POST's onward redirect after a step-up by code", () => {
  function steppingUp(remaining: RecoveryCodeFactorService["remaining"]) {
    const reads: string[] = [];
    const codes = Object.assign(createFakeFactorService("recovery-code"), { remaining }) as RecoveryCodeFactorService;
    const registry = createFactorRegistry(createFakeFactorStore(["totp-app", "recovery-code"]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering(["totp-app"], ["totp-app"], codes),
    });
    const factors = {
      ...registry,
      resolve: (...args: Parameters<typeof registry.resolve>) => {
        reads.push(args[0]);
        return registry.resolve(...args);
      },
    };
    const signin = createFakeAuthSigninFlow({ stepUp: async (userId, kind, _code, at) => ok({ kind, userId, verifiedAt: at }) });
    return { reads, options: optionsWith({ users: createFakeAuthUserStore([signedIn]), factors, signin }) };
  }

  const answerTo = async (options: AuthWebOptions) => {
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/verify", createVerifyActions(options).submit);
    const res = await app.request("/auth/verify", solvedBody("auth-verify", { code: "123456" }));
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  };

  it("answers 503 and no redirect when the recovery codes it would weigh cannot be counted", async () => {
    const { options } = steppingUp(async () => err(new AuthStoreError("unavailable", "codes.remaining")));
    expect(await answerTo(options)).toEqual({ status: 503, location: null, body: "Service Unavailable" });
  });

  it("redirects onward when the codes are counted, having read the factor demand once", async () => {
    const { reads, options } = steppingUp(async () => ok(10));
    const answer = await answerTo(options);
    expect({ status: answer.status, location: answer.location, reads }).toEqual({ status: 303, location: "/account/passkeys", reads: ["u9"] });
  });
});

const AUTH_FORM_CAP = 100 * 1024;
const RAISED_POLICY_CAP = 1024 * 1024;
const TOO_LARGE_COPY = "That form was too large to read. Try again.";
const URLENCODED = { "content-type": "application/x-www-form-urlencoded" };

function formOfBytes(fields: Record<string, string>, bytes: number): string {
  const prefix = `${new URLSearchParams(fields).toString()}&_csrf=`;
  return `${prefix}${"x".repeat(bytes - prefix.length)}`;
}

function sizedForm(fields: Record<string, string>, bytes: number, method = "POST"): RequestInit {
  return { method, body: formOfBytes(fields, bytes), headers: URLENCODED };
}

function declaredForm(fields: Record<string, string>, bytes: number): RequestInit {
  return { method: "POST", body: formOfBytes(fields, bytes), headers: { ...URLENCODED, "content-length": String(bytes) } };
}

function chunkedForm(fields: Record<string, string>, bytes: number): RequestInit {
  const encoded = new TextEncoder().encode(formOfBytes(fields, bytes));
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < encoded.length; at += 16_384) controller.enqueue(encoded.slice(at, at + 16_384));
      controller.close();
    },
  });
  return { method: "POST", body, headers: URLENCODED, duplex: "half" } as RequestInit;
}

function multipartForm(fields: Record<string, string>, csrfPadding = 0): RequestInit {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (csrfPadding > 0) form.append("_csrf", "x".repeat(csrfPadding));
  return { method: "POST", body: form };
}

function behindRaisedPolicy(app: Forge): Forge {
  app.use("*", async (context, next) => {
    await parseFormData(context, { maxBytes: RAISED_POLICY_CAP });
    return next();
  });
  return app;
}

const firstParse = (app: Forge): Forge => app;

describe("every auth action that reads a form holds it to 100 KiB, whatever an earlier parse admitted", () => {
  const NOW = 10_000_000;
  const fieldError = (html: string) => textOf(html, "p", 'data-slot="field-error"');
  const confirmedTotp: AuthFactor = {
    id: "f-totp-app",
    userId: "u9",
    kind: "totp-app",
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  };

  function totpOffering(calls: string[], enrolled: boolean) {
    const totp = {
      ...createFakeFactorService("totp-app"),
      peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
      completeEnrollment: async (userId: string, code: string) => {
        calls.push(`enroll:${userId}:${code}`);
        return err("unrecognized" as const);
      },
      beginReplacement: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: { secret: "KRSXG5CT", uri: "otpauth://totp/r" } }),
      peekReplacement: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: { secret: "KRSXG5CT", uri: "otpauth://totp/r" } }),
      completeReplacement: async (userId: string, code: string) => {
        calls.push(`replace:${userId}:${code}`);
        return ok(confirmedTotp);
      },
    } as unknown as TotpReplaceableFactorService;
    const store = createFakeFactorStore(enrolled ? ["totp-app"] : []);
    return {
      enrollments: store,
      factors: createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp], ["totp-app"]),
      }),
    };
  }

  interface CappedAction {
    readonly action: string;
    readonly method: "POST" | "PATCH";
    readonly path: string;
    readonly fields: Record<string, string>;
    readonly acted: readonly string[];
    readonly refusal: string;
    readonly read: (html: string) => string;
    readonly build: (calls: string[], ahead: (app: Forge) => Forge) => Forge;
  }

  const actions: readonly CappedAction[] = [
    {
      action: "sign-in",
      method: "POST",
      path: "/auth/signin",
      fields: { email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD },
      acted: ["signin:ada@example.com"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
        const signin = createFakeAuthSigninFlow({ request: (email, at) => (calls.push(`signin:${email}`), { kind: "email-otp", expiresAt: at }) });
        return mounted(ahead(actionApp()), "POST", "/auth/signin", createSigninActions(optionsWith({ signin })).signinSubmit);
      },
    },
    {
      action: "sign-up",
      method: "POST",
      path: "/auth/signup",
      fields: { email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD },
      acted: ["signup:ada@example.com"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        createFakeAuthSiteverify(solvedTurnstile("auth-signup"));
        const signup = createFakeAuthSignupFlow({ request: (email, at) => (calls.push(`signup:${email}`), { kind: "email-otp", expiresAt: at }) });
        return mounted(ahead(actionApp()), "POST", "/auth/signup", createSignupActions(optionsWith({ signup })).signupSubmit);
      },
    },
    {
      action: "the verify code",
      method: "POST",
      path: "/auth/verify",
      fields: { code: "123456", ...SOLVED_TURNSTILE_FIELD },
      acted: ["complete"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        createFakeAuthSiteverify(solvedTurnstile("auth-verify"));
        const signin = createFakeAuthSigninFlow({ complete: async () => (calls.push("complete"), err("unrecognized" as const)) });
        const app = ahead(actionApp({ pendingEmail: "grace@example.com" }));
        return mounted(app, "POST", "/auth/verify", createVerifyActions(optionsWith({ signin })).submit);
      },
    },
    {
      action: "a passkey rename",
      method: "PATCH",
      path: "/account/passkeys/c1",
      fields: { label: "Phone" },
      acted: ["relabel:c1:Phone"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        const credentials: CredentialStore = {
          ...createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
          relabel: async (id, _userId, label) => (calls.push(`relabel:${id}:${label}`), ok(true)),
        };
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), credentials, factors: createFakeFactorRegistry(["passkey"]) });
        return mounted(
          ahead(actionApp({ fresh: true, userId: "u9" })),
          "PATCH",
          "/account/passkeys/:id",
          createPasskeyManageActions(options).passkeyRename,
        );
      },
    },
    {
      action: "the TOTP enrollment a sign-in owes",
      method: "POST",
      path: "/auth/enroll/totp",
      fields: { code: "123456" },
      acted: ["enroll:u9:123456"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), ...totpOffering(calls, false) });
        return mounted(
          ahead(actionApp({ userId: "u9", signedInAt: 1_000 })),
          "POST",
          "/auth/enroll/totp",
          createTotpEnrollActions(options).totpEnroll,
        );
      },
    },
    {
      action: "a TOTP enrollment from the account pages",
      method: "POST",
      path: "/account/totp",
      fields: { code: "123456" },
      acted: ["enroll:u9:123456"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), ...totpOffering(calls, false) });
        return mounted(ahead(actionApp({ fresh: true, userId: "u9" })), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);
      },
    },
    {
      action: "a TOTP replacement",
      method: "POST",
      path: "/account/totp/replace",
      fields: { code: "123456" },
      acted: ["replace:u9:123456"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        const services = createFakeAuthServices({
          sessions: actionSessions,
          users: createFakeAuthUserStore([signedIn]),
          ...totpOffering(calls, true),
        });
        const options = postingOptions({ resolveServices: () => services, now: () => NOW });
        const app = withFreshWindow(ahead(actionApp({ userId: "u9", stepUpAt: NOW - 1 })), () => NOW);
        return mounted(app, "POST", "/account/totp/replace", createTotpManageActions(options).totpReplaceConfirm);
      },
    },
    {
      action: "a recovery-code confirmation",
      method: "POST",
      path: "/account/recovery-codes/confirm",
      fields: { code: "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF", saved: "yes" },
      acted: ["complete:u9:AAAA-BBBB-CCCC-DDDD-EEEE-FFFF"],
      refusal: TOO_LARGE_COPY,
      read: (html) => textOf(html, "div", 'data-slot="alert-description"'),
      build: (calls, ahead) => {
        const recovery = {
          ...createFakeRecoveryCodeService(),
          completeEnrollment: async (userId: string, code: string) => (calls.push(`complete:${userId}:${code}`), err("unrecognized" as const)),
        };
        const store = createFakeFactorStore(["totp-app"]);
        const services = createFakeAuthServices({
          users: createFakeAuthUserStore([signedIn]),
          factors: createFactorRegistry(store, {
            primary: createFakeFactorService("email-otp"),
            second: createFakeSecondFactorOffering([createFakeFactorService("totp-app"), createFakeFactorService("passkey")], [], recovery),
          }),
          enrollments: store,
        });
        const options = postingOptions({ resolveServices: () => services, now: () => NOW });
        const app = withFreshWindow(ahead(actionApp({ userId: "u9", stepUpAt: NOW - 1 })), () => NOW);
        return mounted(app, "POST", "/account/recovery-codes/confirm", createRecoveryCodeActions(options).recoveryCodesConfirm);
      },
    },
    {
      action: "a session revoke",
      method: "POST",
      path: "/account/sessions/revoke",
      fields: { session: "0190f3a0-0000-7000-8000-000000000002" },
      acted: ["revoke:0190f3a0-0000-7000-8000-000000000002"],
      refusal: "",
      read: fieldError,
      build: (calls, ahead) => {
        const sessions: AuthSessionStore = { ...actionSessions, revoke: async (_userId, id) => (calls.push(`revoke:${id}`), ok(true)) };
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), sessions });
        return mounted(
          ahead(actionApp({ fresh: true, userId: "u9" })),
          "POST",
          "/account/sessions/revoke",
          createSessionActions(options).sessionRevoke,
        );
      },
    },
    {
      action: "an email change",
      method: "POST",
      path: "/account/email-change",
      fields: { email: "new@example.com", ...SOLVED_TURNSTILE_FIELD },
      acted: ["change:new@example.com"],
      refusal: TOO_LARGE_COPY,
      read: fieldError,
      build: (calls, ahead) => {
        createFakeAuthSiteverify(solvedTurnstile("auth-email-change"));
        const emailChange = createFakeAuthEmailChangeFlow({
          request: async (_userId, email) => (calls.push(`change:${email}`), err("unrecognized" as const)),
        });
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), emailChange });
        return mounted(
          ahead(actionApp({ fresh: true, userId: "u9" })),
          "POST",
          "/account/email-change",
          createEmailChangeActions(options).emailChangeSubmit,
        );
      },
    },
    {
      action: "an email-change link's confirmation",
      method: "POST",
      path: "/account/email-change/confirm",
      fields: { token: "ZW1haWwtY2hhbmdl" },
      acted: ["confirm:ZW1haWwtY2hhbmdl"],
      refusal: "This link can&#39;t be used",
      read: (html) => textOf(html, "div", 'data-slot="alert-title"'),
      build: (calls, ahead) => {
        const emailChange = createFakeAuthEmailChangeFlow({
          confirm: async (token) => (calls.push(`confirm:${token}`), err("unavailable" as const)),
        });
        return mounted(
          ahead(actionApp()),
          "POST",
          "/account/email-change/confirm",
          createEmailChangeConfirmActions(optionsWith({ emailChange })).submit,
        );
      },
    },
    {
      action: "an administrator's account update",
      method: "POST",
      path: "/admin/users/u2",
      fields: { role: "admin", expectedRole: "member" },
      acted: ["setAdmin:u2:true"],
      refusal: "",
      read: fieldError,
      build: (calls, ahead) => {
        const admin = createFakeAdminUserStore([createFakeAuthUser({ id: "u2", email: "member@example.com" })], {
          setAdmin: async ({ id, isAdmin }) => (calls.push(`setAdmin:${id}:${isAdmin}`), ok("changed" as const)),
        });
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
        return mounted(
          ahead(actionApp({ fresh: true, userId: "u9", admin: true })),
          "POST",
          "/admin/users/:id",
          createAdminUserActions(options).update,
        );
      },
    },
    {
      action: "the first administrator's claim",
      method: "POST",
      path: "/admin/elevate",
      fields: { confirm: "yes" },
      acted: ["claim:u9"],
      refusal: "",
      read: fieldError,
      build: (calls, ahead) => {
        const admin = createFakeAdminUserStore([signedIn], { claimFirstAdmin: async (id) => (calls.push(`claim:${id}`), ok("changed" as const)) });
        const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
        return mounted(
          approved(ahead(actionApp({ fresh: true, userId: "u9" }))),
          "POST",
          "/admin/elevate",
          createAdminElevateActions(options).submit,
        );
      },
    },
  ];

  async function submitted(row: CappedAction, ahead: (app: Forge) => Forge, init: RequestInit) {
    const calls: string[] = [];
    const res = await row.build(calls, ahead).request(row.path, init);
    return { status: res.status, location: res.headers.get("location"), refusal: row.read(await res.text()), calls };
  }

  for (const row of actions) {
    it(`answers ${row.action} at 413 over the cap, as the first parse and behind a 1 MiB one, acting on nothing`, async () => {
      const over = sizedForm(row.fields, AUTH_FORM_CAP + 1, row.method);
      expect({
        first: await submitted(row, firstParse, over),
        raised: await submitted(row, behindRaisedPolicy, sizedForm(row.fields, AUTH_FORM_CAP + 1, row.method)),
      }).toEqual({
        first: { status: 413, location: null, refusal: row.refusal, calls: [] },
        raised: { status: 413, location: null, refusal: row.refusal, calls: [] },
      });
    });

    it(`acts on ${row.action} padded to exactly the cap behind a 1 MiB parse`, async () => {
      const { calls } = await submitted(row, behindRaisedPolicy, sizedForm(row.fields, AUTH_FORM_CAP, row.method));
      expect(calls).toEqual([...row.acted]);
    });

    it(`still answers ${row.action} carrying an undeclared field at 422, acting on nothing`, async () => {
      const invalid = { ...row.fields, stray: "" };
      const res = await submitted(row, behindRaisedPolicy, formBody(invalid, row.method));
      expect({ status: res.status, calls: res.calls }).toEqual({ status: 422, calls: [] });
    });
  }
});

describe("the auth form cap on sign-in, by transport", () => {
  function signinApp(ahead: (app: Forge) => Forge) {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const requested: string[] = [];
    const signin = createFakeAuthSigninFlow({ request: (email, at) => (requested.push(email), { kind: "email-otp", expiresAt: at }) });
    const app = mounted(ahead(actionApp()), "POST", "/auth/signin", createSigninActions(optionsWith({ signin })).signinSubmit);
    return { app, requested };
  }

  async function answerTo(ahead: (app: Forge) => Forge, init: RequestInit) {
    const { app, requested } = signinApp(ahead);
    const res = await app.request("/auth/signin", init);
    return { status: res.status, location: res.headers.get("location"), requested };
  }

  const ADMITTED = { status: 303, location: "/auth/verify", requested: ["ada@example.com"] };
  const REFUSED = { status: 413, location: null, requested: [] };
  const ada = { email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD };

  const transports: readonly { readonly transport: string; readonly init: (bytes: number) => RequestInit }[] = [
    { transport: "a streamed body with no Content-Length", init: (bytes) => sizedForm(ada, bytes) },
    { transport: "a body declaring its Content-Length", init: (bytes) => declaredForm(ada, bytes) },
    { transport: "a chunked body with no Content-Length", init: (bytes) => chunkedForm(ada, bytes) },
  ];

  for (const { transport, init } of transports) {
    it(`admits ${transport} of exactly 100 KiB and refuses one a byte longer, as the first parse and behind a 1 MiB one`, async () => {
      expect({
        first: { at: await answerTo(firstParse, init(AUTH_FORM_CAP)), over: await answerTo(firstParse, init(AUTH_FORM_CAP + 1)) },
        raised: { at: await answerTo(behindRaisedPolicy, init(AUTH_FORM_CAP)), over: await answerTo(behindRaisedPolicy, init(AUTH_FORM_CAP + 1)) },
      }).toEqual({ first: { at: ADMITTED, over: REFUSED }, raised: { at: ADMITTED, over: REFUSED } });
    });
  }

  it("admits a small multipart sign-in and refuses one over the cap, as the first parse and behind a 1 MiB one", async () => {
    expect({
      first: { small: await answerTo(firstParse, multipartForm(ada)), over: await answerTo(firstParse, multipartForm(ada, AUTH_FORM_CAP)) },
      raised: {
        small: await answerTo(behindRaisedPolicy, multipartForm(ada)),
        over: await answerTo(behindRaisedPolicy, multipartForm(ada, AUTH_FORM_CAP)),
      },
    }).toEqual({ first: { small: ADMITTED, over: REFUSED }, raised: { small: ADMITTED, over: REFUSED } });
  });

  it("answers a small body no form can be read from at 422 with the unreadable copy, not the too-large one", async () => {
    const { app, requested } = signinApp(firstParse);
    // A multipart content type whose body carries no boundary-delimited part.
    const res = await app.request("/auth/signin", {
      method: "POST",
      body: "not multipart",
      headers: { "content-type": "multipart/form-data; boundary=x" },
    });
    expect({ status: res.status, error: textOf(await res.text(), "p", 'data-slot="field-error"'), requested }).toEqual({
      status: 422,
      error: "We could not read that. Check the form and try again.",
      requested: [],
    });
  });
});

describe("the passkey ceremony cap, which stays at 64 KiB beside the form cap", () => {
  const CEREMONY_CAP = 64 * 1024;
  const CEREMONY_PATH = "/auth/enroll/passkey/register/finish";

  function ceremonyOfBytes(bytes: number): string {
    const shell = JSON.stringify({ credential: { id: "c", padding: "" } });
    return JSON.stringify({ credential: { id: "c", padding: "x".repeat(bytes - shell.length) } });
  }

  async function answerTo(bytes: number, declared: boolean) {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: createFakeFactorRegistry(["passkey"], ["passkey"]) });
    const app = mounted(actionApp({ userId: "u9", signedInAt: 1_000 }), "POST", CEREMONY_PATH, createPasskeyEnrollActions(options).finish);
    const headers = { "content-type": "application/json", ...(declared ? { "content-length": String(bytes) } : {}) };
    const res = await app.request(CEREMONY_PATH, { method: "POST", body: ceremonyOfBytes(bytes), headers });
    return `${res.status} ${((await res.json()) as { error: string }).error}`;
  }

  it("reads a ceremony body of exactly 64 KiB and refuses one a byte longer, streamed or declared", async () => {
    const read = "400 The passkey was not accepted.";
    const refused = "413 That request was too large.";
    expect({
      streamed: [await answerTo(CEREMONY_CAP, false), await answerTo(CEREMONY_CAP + 1, false)],
      declared: [await answerTo(CEREMONY_CAP, true), await answerTo(CEREMONY_CAP + 1, true)],
    }).toEqual({ streamed: [read, refused], declared: [read, refused] });
  });
});

describe("every action a signed-in account reaches answers only a request `requireAuth` admitted", () => {
  const owner = createFakeAuthUser({ id: "u9", email: "grace@example.com" });
  const target = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const owing = { resolve: async () => ok({ status: "step-up-required" as const, kinds: ["totp-app" as const], stepUpKinds: [] }) };
  const confirmedRow = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });

  function recordingServices(sessions: AuthSessionStore, writes: string[], totpOwedUntilEnrolled = false) {
    const enrolling = enrollingStore();
    const write =
      <T>(name: string, answer: T) =>
      async (first: unknown) => {
        writes.push(`${name}:${String(first)}`);
        if (name === "totp-app.completeEnrollment") enrolling.confirm();
        return answer;
      };
    const enrollable = <kind extends "passkey" | "totp-app" | "recovery-code">(kind: kind) => ({
      ...createFakeFactorService(kind),
      beginEnrollment: write(`${kind}.beginEnrollment`, ok({ kind, expiresAt: 2_000, options: { codes: ["code-1"] } })),
      completeEnrollment: write(`${kind}.completeEnrollment`, ok(confirmedRow(kind))),
    });
    const totp = { ...enrollable("totp-app"), completeReplacement: write("totp-app.completeReplacement", ok(confirmedRow("totp-app"))) };
    const recovery = enrollable("recovery-code") as unknown as RecoveryCodeFactorService;
    const notices = createFakeSecurityNotices();
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([owner, target]),
      sessions: { ...sessions, revoke: write("sessions.revoke", ok(true)), revokeOthers: write("sessions.revokeOthers", ok(0)) },
      credentials: {
        ...createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
        relabel: write("credentials.relabel", ok(true)),
        removeForUser: write("credentials.removeForUser", ok("changed" as const)),
      },
      enrollments: { ...createFakeFactorStore([]), remove: write("enrollments.remove", ok("changed" as const)) },
      factors: createFactorRegistry(totpOwedUntilEnrolled ? enrolling.store : createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering(
          [enrollable("passkey") as AuthSecondFactorService, totp as AuthSecondFactorService],
          totpOwedUntilEnrolled ? ["totp-app"] : [],
          recovery,
        ),
      }),
      emailChange: createFakeAuthEmailChangeFlow({ request: write("emailChange.request", ok({ expiresAt: 2_000, sentTo: owner.email })) }),
      admin: createFakeAdminUserStore([target], {
        setAdmin: ({ id }: AdminUserWrite) => write("admin.setAdmin", ok("changed" as const))(id),
        setDeactivated: ({ id }: AdminUserWrite) => write("admin.setDeactivated", ok("changed" as const))(id),
        remove: write("admin.remove", ok("changed" as const)),
        resetFactors: write("admin.resetFactors", ok("changed" as const)),
        clearLocks: write("admin.clearLocks", ok("changed" as const)),
        claimFirstAdmin: write("admin.claimFirstAdmin", ok("changed" as const)),
      }),
      notices,
    });
    return { services, notices: notices.sent };
  }

  interface Row {
    readonly name: string;
    readonly method: "POST" | "PATCH" | "DELETE";
    readonly pattern: string;
    readonly path: string;
    readonly action: (options: AuthWebOptions) => RequestHandler;
    readonly body?: RequestInit;
    readonly challenge?: string;
    readonly admin?: boolean;
    readonly approval?: boolean;
    readonly ceremony?: boolean;
  }

  async function answerOf(row: Row, stepUpAt: number | undefined, required: boolean, owesTotp = false, fresh = true) {
    const user = row.admin === true ? { ...owner, isAdmin: true } : owner;
    const sessions = createFakeAuthSessionStore([user, target]);
    const writes: string[] = [];
    const { services, notices } = recordingServices(sessions, writes, owesTotp);
    const options = postingOptions({ resolveServices: () => services, ...(owesTotp ? { now: () => Date.now() } : {}) });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie), signedInSession(sessions, user.id, stepUpAt));
    app.use("*", resolveAuth({ services: createFakeAuthServicesResolver({ sessions }) }));
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
      csrfFieldCtx.set(context, "_csrf");
      return next();
    });
    if (row.approval === true) approved(app);
    const guard = requireAuth({
      services: createFakeAuthServicesResolver({ sessions }),
      signinPath: "/auth/signin",
      factors: () => owing,
      stepUpPath: "/auth/verify",
    });
    mapHandler(app, row.method, row.pattern, {
      middleware: required ? [guard, ...(fresh ? [freshlySteppedUp] : [])] : [],
      handler: row.action(options),
    });
    if (row.challenge !== undefined) createFakeAuthSiteverify(solvedTurnstile(row.challenge));
    const res = await app.request(row.path, row.body ?? { method: row.method });
    return {
      status: res.status,
      location: res.headers.get("location"),
      body: await res.text(),
      writes,
      notices: notices.map(({ to, notice }) => `${notice.type}:${to}`),
    };
  }

  const ceremony = jsonBody({ credential: { id: "cred-1" } });
  const ROWS: readonly Row[] = [
    {
      name: "admin user update",
      method: "POST",
      pattern: "/admin/users/:id",
      path: "/admin/users/u2",
      action: (o) => createAdminUserActions(o).update,
      body: formBody({ role: "admin", expectedRole: "member" }, "POST"),
      admin: true,
    },
    {
      name: "admin user remove",
      method: "DELETE",
      pattern: "/admin/users/:id",
      path: "/admin/users/u2",
      action: (o) => createAdminUserActions(o).remove,
      admin: true,
    },
    {
      name: "admin user factor reset",
      method: "POST",
      pattern: "/admin/users/:id/factors",
      path: "/admin/users/u2/factors",
      action: (o) => createAdminUserActions(o).resetFactors,
      admin: true,
    },
    {
      name: "admin user lock clearing",
      method: "POST",
      pattern: "/admin/users/:id/factors/unlock",
      path: "/admin/users/u2/factors/unlock",
      action: (o) => createAdminUserActions(o).clearLocks,
      admin: true,
    },
    {
      name: "admin elevate",
      method: "POST",
      pattern: "/admin/elevate",
      path: "/admin/elevate",
      action: (o) => createAdminElevateActions(o).submit,
      body: formBody({ confirm: "yes" }),
      approval: true,
    },
    {
      name: "passkey rename",
      method: "POST",
      pattern: "/account/passkeys/:id",
      path: "/account/passkeys/c1",
      action: (o) => createPasskeyManageActions(o).passkeyRename,
      body: formBody({ label: "Stolen" }),
    },
    {
      name: "passkey remove",
      method: "DELETE",
      pattern: "/account/passkeys/:id",
      path: "/account/passkeys/c1",
      action: (o) => createPasskeyManageActions(o).passkeyRemove,
    },
    {
      name: "authenticator-app remove",
      method: "POST",
      pattern: "/account/totp/remove",
      path: "/account/totp/remove",
      action: (o) => createTotpManageActions(o).totpRemove,
    },
    {
      name: "authenticator-app replace",
      method: "POST",
      pattern: "/account/totp/replace",
      path: "/account/totp/replace",
      action: (o) => createTotpManageActions(o).totpReplaceConfirm,
      body: formBody({ code: "123456" }),
    },
    {
      name: "session revoke",
      method: "POST",
      pattern: "/account/sessions/revoke",
      path: "/account/sessions/revoke",
      action: (o) => createSessionActions(o).sessionRevoke,
      body: formBody({ session: SEEDED_SESSION_ID }),
    },
    {
      name: "other sessions revoke",
      method: "POST",
      pattern: "/account/sessions/revoke-others",
      path: "/account/sessions/revoke-others",
      action: (o) => createSessionActions(o).sessionsRevokeOthers,
    },
    {
      name: "email change",
      method: "POST",
      pattern: "/account/email-change",
      path: "/account/email-change",
      action: (o) => createEmailChangeActions(o).emailChangeSubmit,
      body: formBody({ email: "attacker@example.com", ...SOLVED_TURNSTILE_FIELD }),
      challenge: "auth-email-change",
    },
    {
      name: "pending passkey enrollment begin",
      method: "POST",
      pattern: "/auth/enroll/passkey/begin",
      path: "/auth/enroll/passkey/begin",
      action: (o) => createPasskeyEnrollActions(o).begin,
      body: jsonBody({}),
      ceremony: true,
    },
    {
      name: "pending passkey enrollment finish",
      method: "POST",
      pattern: "/auth/enroll/passkey/finish",
      path: "/auth/enroll/passkey/finish",
      action: (o) => createPasskeyEnrollActions(o).finish,
      body: ceremony,
      ceremony: true,
    },
    {
      name: "account passkey enrollment begin",
      method: "POST",
      pattern: "/account/passkeys/enroll/begin",
      path: "/account/passkeys/enroll/begin",
      action: (o) => createPasskeyAccountEnrollActions(o).begin,
      body: jsonBody({}),
      ceremony: true,
    },
    {
      name: "account passkey enrollment finish",
      method: "POST",
      pattern: "/account/passkeys/enroll/finish",
      path: "/account/passkeys/enroll/finish",
      action: (o) => createPasskeyAccountEnrollActions(o).finish,
      body: ceremony,
      ceremony: true,
    },
    {
      name: "pending authenticator-app enrollment",
      method: "POST",
      pattern: "/auth/enroll/totp",
      path: "/auth/enroll/totp",
      action: (o) => createTotpEnrollActions(o).totpEnroll,
      body: formBody({ code: "123456" }),
    },
    {
      name: "account authenticator-app enrollment",
      method: "POST",
      pattern: "/account/totp",
      path: "/account/totp",
      action: (o) => createTotpManageActions(o).totpEnroll,
      body: formBody({ code: "123456" }),
    },
    {
      name: "recovery codes generate",
      method: "POST",
      pattern: "/account/recovery-codes",
      path: "/account/recovery-codes",
      action: (o) => createRecoveryCodeActions(o).recoveryCodesGenerate,
    },
    {
      name: "recovery codes confirm",
      method: "POST",
      pattern: "/account/recovery-codes/confirm",
      path: "/account/recovery-codes/confirm",
      action: (o) => createRecoveryCodeActions(o).recoveryCodesConfirm,
      body: formBody({ code: "code-1" }),
    },
  ];

  const signedOut = { status: 303, location: "/auth/signin", body: "", writes: [], notices: [] };
  const ceremonyRefused = { status: 401, location: null, body: '{"error":"The passkey was not accepted."}', writes: [], notices: [] };

  for (const row of ROWS) {
    it(`treats a session owing a step-up as signed out on the ${row.name} behind \`resolveAuth\` alone, writing nothing`, async () => {
      expect(await answerOf(row, undefined, false)).toEqual(row.ceremony === true ? ceremonyRefused : signedOut);
    });
  }

  const byName = (name: string): Row => ROWS.find((row) => row.name === name) as Row;

  const STEP_UP_HELD = [
    "admin user update",
    "admin user remove",
    "admin user factor reset",
    "admin user lock clearing",
    "admin elevate",
    "passkey rename",
    "passkey remove",
    "authenticator-app remove",
    "authenticator-app replace",
    "session revoke",
    "other sessions revoke",
    "email change",
  ];

  for (const name of STEP_UP_HELD) {
    it(`sends the ${name} to verify behind \`requireAuth\` when no \`requireFreshStepUp\` published a window, writing nothing`, async () => {
      const answer = await answerOf(byName(name), Date.now(), true, false, false);
      expect({ status: answer.status, target: answer.location?.split("?")[0], writes: answer.writes, notices: answer.notices }).toEqual({
        status: 303,
        target: "/auth/verify",
        writes: [],
        notices: [],
      });
    });
  }

  it("requests the address change behind `requireAuth` once the step-up is done", async () => {
    const answer = await answerOf(byName("email change"), Date.now(), true);
    expect({ status: answer.status, location: answer.location, writes: answer.writes, notices: answer.notices }).toEqual({
      status: 200,
      location: null,
      writes: ["emailChange.request:u9"],
      notices: [],
    });
  });

  it("grants the administrator role behind `requireAuth` to a stepped-up administrator", async () => {
    const answer = await answerOf(byName("admin user update"), Date.now(), true);
    expect({ status: answer.status, location: answer.location, writes: answer.writes, notices: answer.notices }).toEqual({
      status: 200,
      location: null,
      writes: ["admin.setAdmin:u2"],
      notices: ["admin-granted:member@example.com"],
    });
  });

  it("grants the first-admin claim behind `requireAuth` once the step-up is done", async () => {
    const answer = await answerOf(byName("admin elevate"), Date.now(), true);
    expect({ status: answer.status, location: answer.location, writes: answer.writes, notices: answer.notices }).toEqual({
      status: 303,
      location: "/admin/users",
      writes: ["admin.claimFirstAdmin:u9"],
      notices: ["admin-granted:grace@example.com"],
    });
  });

  it("confirms the owed authenticator app behind `requireAuth`, then sends the user on without asking for a second code", async () => {
    const answer = await answerOf(byName("pending authenticator-app enrollment"), Date.now(), true, true);
    expect({ status: answer.status, location: answer.location, writes: answer.writes, notices: answer.notices }).toEqual({
      status: 303,
      location: "/account/recovery-codes",
      writes: ["totp-app.completeEnrollment:u9"],
      notices: ["factor-added:grace@example.com"],
    });
  });
});

describe("each store call an action makes answers 503 when it fails, telling nobody", () => {
  const down = (operation: string) => async () => err(new AuthStoreError("unavailable", operation));
  const PLAIN = { status: 503, body: "Service Unavailable" };
  const CEREMONY_DOWN = { status: 503, body: JSON.stringify({ error: "The passkey service is unavailable." }) };
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });

  function offering(second: readonly AuthSecondFactorService[], holds: readonly AuthFactorKind[] = [], recovery?: RecoveryCodeFactorService) {
    const store = createFakeFactorStore(holds);
    const notices = createFakeSecurityNotices();
    const overrides: Partial<AuthRequestServices> = {
      notices,
      users: createFakeAuthUserStore([signedIn]),
      enrollments: store,
      factors: createFactorRegistry(store, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering(second, [], recovery),
      }),
    };
    return { overrides, sent: notices.sent };
  }

  async function answerOf(app: Forge, path: string, init: RequestInit) {
    const res = await app.request(path, init);
    return { status: res.status, body: await res.text() };
  }

  it("answers the passkey step-up begin with the ceremony's 503 when no challenge can be made", async () => {
    const passkey = { ...createFakeFactorService("passkey"), createChallenge: async () => err("unavailable" as const) } as AuthSecondFactorService;
    const { overrides } = offering([passkey], ["passkey"]);
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/begin", createPasskeyStepUpActions(optionsWith(overrides)).begin);
    expect(await answerOf(app, "/begin", jsonBody({}))).toEqual(CEREMONY_DOWN);
  });

  it("answers the passkey enrollment begin with the ceremony's 503 when the enrollment cannot begin", async () => {
    const passkey = { ...createFakeFactorService("passkey"), beginEnrollment: async () => err("unavailable" as const) } as AuthSecondFactorService;
    const { overrides } = offering([passkey]);
    const owed = createFactorRegistry(createFakeFactorStore([]), {
      primary: createFakeFactorService("email-otp"),
      second: createFakeSecondFactorOffering([passkey], ["passkey"]),
    });
    const app = mounted(
      actionApp({ userId: "u9", signedInAt: 1_000 }),
      "POST",
      "/begin",
      createPasskeyEnrollActions(optionsWith({ ...overrides, factors: owed })).begin,
    );
    expect(await answerOf(app, "/begin", jsonBody({}))).toEqual(CEREMONY_DOWN);
  });

  it("answers the passkey step-up finish with the ceremony's 503 when the assertion cannot be checked", async () => {
    const passkey = { ...createFakeFactorService("passkey"), verifyChallenge: async () => err("unavailable" as const) } as AuthSecondFactorService;
    const { overrides, sent } = offering([passkey], ["passkey"]);
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/finish", createPasskeyStepUpActions(optionsWith(overrides)).finish);
    expect({ answer: await answerOf(app, "/finish", jsonBody({ credential: { id: "c1" } })), sent }).toEqual({ answer: CEREMONY_DOWN, sent: [] });
  });

  it("answers the passkey enrollment finish with the ceremony's 503 when the credential cannot be registered", async () => {
    const passkey = {
      ...createFakeFactorService("passkey"),
      completeEnrollment: async () => err("unavailable" as const),
    } as AuthSecondFactorService;
    const { overrides, sent } = offering([passkey]);
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "POST",
      "/finish",
      createPasskeyAccountEnrollActions(optionsWith(overrides)).finish,
    );
    expect({ answer: await answerOf(app, "/finish", jsonBody({ credential: { id: "c1" } })), sent }).toEqual({ answer: CEREMONY_DOWN, sent: [] });
  });

  it("answers an authenticator-app confirmation with 503 when the code cannot be checked", async () => {
    const totp = { ...createFakeFactorService("totp-app"), completeEnrollment: async () => err("unavailable" as const) } as AuthSecondFactorService;
    const { overrides, sent } = offering([totp]);
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/totp", createTotpManageActions(optionsWith(overrides)).totpEnroll);
    expect({ answer: await answerOf(app, "/totp", formBody({ code: "123456" })), sent }).toEqual({ answer: PLAIN, sent: [] });
  });

  it("answers an email change with 503 when the request cannot be stored", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      emailChange: createFakeAuthEmailChangeFlow({ request: async () => err("unavailable" as const) }),
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/change", createEmailChangeActions(options).emailChangeSubmit);
    expect(await answerOf(app, "/change", solvedBody("auth-email-change", { email: "new@example.com" }))).toEqual(PLAIN);
  });

  it("answers a passkey rename with 503 when the relabel fails", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: {
        ...createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
        relabel: down("credentials.relabel"),
      },
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = mounted(
      actionApp({ fresh: true, userId: "u9" }),
      "PATCH",
      "/account/passkeys/:id",
      createPasskeyManageActions(options).passkeyRename,
    );
    expect(await answerOf(app, "/account/passkeys/c1", formBody({ label: "Phone" }, "PATCH"))).toEqual(PLAIN);
  });

  it("answers an authenticator-app removal with 503 when its enrollments cannot be listed, removing nothing", async () => {
    const removed: string[] = [];
    const totp = { ...createFakeFactorService("totp-app"), listEnrollments: down("factors.listByUser") } as AuthSecondFactorService;
    const { overrides, sent } = offering([totp], ["totp-app"]);
    const enrollments = overrides.enrollments as FactorStore;
    const options = optionsWith({
      ...overrides,
      enrollments: { ...enrollments, remove: async ({ id }) => (removed.push(id), ok("changed" as const)) },
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/account/totp/remove", createTotpManageActions(options).totpRemove);
    expect({ answer: await answerOf(app, "/account/totp/remove", formBody({})), removed, sent }).toEqual({ answer: PLAIN, removed: [], sent: [] });
  });

  it("answers either authenticator-app confirmation with 404, confirming nothing, where the deployment offers no such app", async () => {
    const confirmed: string[] = [];
    const passkey = {
      ...createFakeFactorService("passkey"),
      completeEnrollment: async (userId: string) => (confirmed.push(userId), err("unrecognized" as const)),
    } as AuthSecondFactorService;
    const { overrides, sent } = offering([passkey]);
    const options = optionsWith(overrides);
    const answers = [];
    for (const handler of [createTotpEnrollActions(options).totpEnroll, createTotpManageActions(options).totpEnroll]) {
      const app = mounted(actionApp({ fresh: true, userId: "u9" }), "POST", "/totp", handler);
      answers.push(await answerOf(app, "/totp", formBody({ code: "123456" })));
    }
    const absent = { status: 404, body: "Not Found" };
    expect({ answers, confirmed, sent }).toEqual({ answers: [absent, absent], confirmed: [], sent: [] });
  });

  describe("recovery codes generate", () => {
    const fresh = () => withFreshWindow(actionApp({ userId: "u9", stepUpAt: Date.now() }));
    const generate = (overrides: Partial<AuthRequestServices>) =>
      mounted(fresh(), "POST", "/account/recovery-codes", createRecoveryCodeActions(optionsWith(overrides)).recoveryCodesGenerate);
    const recoveryWith = (beginEnrollment: RecoveryCodeFactorService["beginEnrollment"]) =>
      ({ ...createFakeRecoveryCodeService(), beginEnrollment }) as RecoveryCodeFactorService;

    it("answers 503 when the enrollments its standing rests on cannot be read", async () => {
      const { overrides } = offering([createFakeFactorService("totp-app")], ["totp-app"], createFakeRecoveryCodeService());
      const enrollments = { ...(overrides.enrollments as FactorStore), listByUser: down("factors.listByUser") };
      expect(await answerOf(generate({ ...overrides, enrollments }), "/account/recovery-codes", formBody({}))).toEqual(PLAIN);
    });

    it("answers 503 when the new set cannot be staged", async () => {
      const recovery = recoveryWith(async () => err("unavailable" as const));
      const { overrides } = offering([createFakeFactorService("totp-app")], ["totp-app"], recovery);
      expect(await answerOf(generate(overrides), "/account/recovery-codes", formBody({}))).toEqual(PLAIN);
    });

    it("answers 503 when the staged set carries no codes to show", async () => {
      const recovery = recoveryWith(async (_userId, at) => ok({ kind: "recovery-code" as const, expiresAt: at, options: {} }));
      const { overrides } = offering([createFakeFactorService("totp-app")], ["totp-app"], recovery);
      expect(await answerOf(generate(overrides), "/account/recovery-codes", formBody({}))).toEqual(PLAIN);
    });
  });

  describe("the admin writes", () => {
    const writes: readonly {
      readonly name: string;
      readonly method: "PATCH" | "DELETE" | "POST";
      readonly path: string;
      readonly pattern: string;
      readonly body: RequestInit;
      readonly handler: (actions: ReturnType<typeof createAdminUserActions>) => RequestHandler;
    }[] = [
      {
        name: "update",
        method: "POST",
        pattern: "/admin/users/:id",
        path: "/admin/users/u2",
        body: formBody({ role: "admin", expectedRole: "member" }, "POST"),
        handler: (actions) => actions.update,
      },
      {
        name: "remove",
        method: "DELETE",
        pattern: "/admin/users/:id",
        path: "/admin/users/u2",
        body: { method: "DELETE" },
        handler: (actions) => actions.remove,
      },
      {
        name: "factor reset",
        method: "POST",
        pattern: "/admin/users/:id/factors/reset",
        path: "/admin/users/u2/factors/reset",
        body: formBody({}),
        handler: (actions) => actions.resetFactors,
      },
      {
        name: "lock clearing",
        method: "POST",
        pattern: "/admin/users/:id/factors/unlock",
        path: "/admin/users/u2/factors/unlock",
        body: formBody({}),
        handler: (actions) => actions.clearLocks,
      },
    ];

    function adminApp(store: Partial<AdminUserStore>, write: (typeof writes)[number], console?: AuthConsoleOptions) {
      const notices = createFakeSecurityNotices();
      const options = optionsWith({
        users: createFakeAuthUserStore([signedIn, member]),
        admin: createFakeAdminUserStore([member], store),
        notices,
      });
      const app = mounted(
        actionApp({ fresh: true, userId: "u9", admin: true }),
        write.method,
        write.pattern,
        write.handler(createAdminUserActions({ ...options, console })),
      );
      return { app, sent: notices.sent };
    }

    for (const write of writes) {
      it(`answers the ${write.name} with 503 when the account cannot be read, though a page re-rendered after it could read it`, async () => {
        let reads = 0;
        const readable = createFakeAdminUserStore([member]);
        const findById: AdminUserStore["findById"] = async (id) =>
          reads++ === 0 ? err(new AuthStoreError("unavailable", "adminUsers.findById")) : readable.findById(id);
        const { app, sent } = adminApp({ findById }, write);
        expect({ answer: await answerOf(app, write.path, write.body), sent }).toEqual({ answer: PLAIN, sent: [] });
      });
    }

    const byName = (name: string) => writes.find((write) => write.name === name) as (typeof writes)[number];

    it("answers a role change with 503 when the role cannot be written", async () => {
      const { app, sent } = adminApp({ setAdmin: down("adminUsers.setAdmin") }, byName("update"));
      expect({ answer: await answerOf(app, "/admin/users/u2", formBody({ role: "admin", expectedRole: "member" }, "POST")), sent }).toEqual({
        answer: PLAIN,
        sent: [],
      });
    });

    it("answers a deactivation with 503 when the status cannot be written", async () => {
      const { app, sent } = adminApp({ setDeactivated: down("adminUsers.setDeactivated") }, byName("update"));
      expect({
        answer: await answerOf(app, "/admin/users/u2", formBody({ status: "deactivated", expectedStatus: "active" }, "POST")),
        sent,
      }).toEqual({ answer: PLAIN, sent: [] });
    });

    it("answers a deletion with 503 when the account cannot be removed", async () => {
      const { app, sent } = adminApp({ remove: down("adminUsers.remove") }, byName("remove"));
      expect({ answer: await answerOf(app, "/admin/users/u2", { method: "DELETE" }), sent }).toEqual({ answer: PLAIN, sent: [] });
    });

    it("hands a deletion the statement the console runs alongside it, and none without a console", async () => {
      const passed: unknown[] = [];
      const alongsideRemoval: AuthConsoleOptions["alongsideRemoval"] = (_userKey, guard) => guard;
      for (const console of [{ ...createFakeAuthConsole(), alongsideRemoval }, undefined]) {
        const remove: AdminUserStore["remove"] = async ({ alongside }) => (passed.push(alongside), ok("changed"));
        const { app } = adminApp({ remove }, byName("remove"), console);
        await app.request("/admin/users/u2", { method: "DELETE" });
      }
      expect(passed).toEqual([alongsideRemoval, undefined]);
    });

    it("answers a factor reset with 503 when the reset cannot be written", async () => {
      const { app, sent } = adminApp({ resetFactors: down("adminUsers.resetFactors") }, byName("factor reset"));
      expect({ answer: await answerOf(app, "/admin/users/u2/factors/reset", formBody({})), sent }).toEqual({ answer: PLAIN, sent: [] });
    });
  });
});

describe("an admitted request whose session holds no token", () => {
  const identity: AuthIdentity = {
    userId: "u9",
    email: signedIn.email,
    isAdmin: false,
    sessionId: SEEDED_SESSION_ID,
    stepUpAt: Date.now(),
    stepUpKind: "email-otp",
  };

  function tokenless(method: "POST" | "DELETE", pattern: string, handler: RequestHandler, guards: readonly Middleware[] = []): Forge {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", (context, next) => admitAuthIdentity(context, identity, next));
    for (const guard of [freshlySteppedUp, ...guards]) app.use("*", guard);
    mapHandler(app, method, pattern, handler);
    return app;
  }

  it("is sent to sign in from a passkey removal, which removes nothing and tells nobody", async () => {
    const removed: string[] = [];
    const notices = createFakeSecurityNotices();
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: {
        ...createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
        removeForUser: async (id) => (removed.push(id), ok("changed" as const)),
      },
      factors: createFakeFactorRegistry(["passkey"]),
      notices,
    });
    const app = tokenless("DELETE", "/account/passkeys/:id", createPasskeyManageActions(options).passkeyRemove);
    const res = await app.request("/account/passkeys/c1", { method: "DELETE" });
    expect({ status: res.status, location: res.headers.get("location"), removed, sent: notices.sent }).toEqual({
      status: 303,
      location: "/auth/signin",
      removed: [],
      sent: [],
    });
  });

  it("is refused at 401 by a passkey finish, which registers nothing though the store would admit a write naming no session", async () => {
    const completed: string[] = [];
    const notices = createFakeSecurityNotices();
    const passkey = {
      ...createFakeFactorService("passkey"),
      completeEnrollment: async (userId: string) => (completed.push(userId), err("unavailable" as const)),
    } as AuthSecondFactorService;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey], ["passkey"]),
      }),
      notices,
    });
    const path = "/account/passkeys/register/finish";
    const app = tokenless("POST", path, createPasskeyAccountEnrollActions(options).finish);
    const res = await app.request(path, jsonBody({ credential: { id: "cred-1" } }));
    expect({ status: res.status, completed, sent: notices.sent }).toEqual({ status: 401, completed: [], sent: [] });
  });

  it("is sent to sign in from the first-admin claim, which claims nothing", async () => {
    const claimed: string[] = [];
    const admin = createFakeAdminUserStore([signedIn], { claimFirstAdmin: async (userId) => (claimed.push(userId), ok("changed" as const)) });
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), admin });
    const app = tokenless("POST", "/admin/elevate", createAdminElevateActions(options).submit, [
      approvedSession(),
      requireApproval(createFakeApproval()),
    ]);
    const res = await app.request("/admin/elevate", formBody({ confirm: "yes" }));
    expect({ status: res.status, location: res.headers.get("location"), claimed }).toEqual({ status: 303, location: "/auth/signin", claimed: [] });
  });
});

describe("a sign-in journey's refused submission declares its client in form-action", () => {
  const AUTHORIZE_NEXT = "/authorize?client_id=c1&redirect_uri=https%3A%2F%2Fnotes.example.test%2Fauth%2Fcallback&state=s";
  const withNext = (path: string) => `${path}?next=${encodeURIComponent(AUTHORIZE_NEXT)}`;

  function journeyApp(path: string, action: (options: AuthWebOptions) => TestAction, signin: AuthSigninFlow, seed: Seed = {}) {
    const asked: string[] = [];
    const journey: AuthJourneyOptions = {
      resolveClient: async (_c, next) => (asked.push(next), { name: "Notes", origin: "https://notes.example.test" }),
      resolveReturn: async () => null,
    };
    const services = createFakeAuthServices({ sessions: actionSessions, signin });
    const app = actionApp(seed);
    app.use("*", createSecurityHeaders());
    mapHandler(app, "POST", path, action(postingOptions({ resolveServices: () => services, journey })));
    return { app, asked };
  }

  async function answerOf(res: Response) {
    const body = await res.text();
    return {
      status: res.status,
      location: res.headers.get("location"),
      formAction: /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0],
      appName: textOf(body, "span", 'data-ref="journey-app-name"'),
    };
  }

  it("answers a wrong verify code at 422 naming the app, reading the client once and listing its origin", async () => {
    const signin = createFakeAuthSigninFlow({ complete: async () => err("unrecognized") });
    const { app, asked } = journeyApp("/auth/verify", (options) => createVerifyActions(options).submit, signin, {
      pendingEmail: "grace@example.com",
    });
    const res = await app.request(withNext("/auth/verify"), solvedBody("auth-verify", { code: "123456" }));
    expect({ answer: await answerOf(res), asked }).toEqual({
      answer: { status: 422, location: null, formAction: "form-action 'self' https://notes.example.test", appName: "Notes" },
      asked: [AUTHORIZE_NEXT],
    });
  });

  it("answers a refused sign-in address at 422 naming the app, reading the client once and listing its origin", async () => {
    const { app, asked } = journeyApp("/auth/signin", (options) => createSigninActions(options).signinSubmit, createFakeAuthSigninFlow());
    const res = await app.request(withNext("/auth/signin"), solvedBody("auth-signin", { email: "not-an-address" }));
    expect({ answer: await answerOf(res), asked }).toEqual({
      answer: { status: 422, location: null, formAction: "form-action 'self' https://notes.example.test", appName: "Notes" },
      asked: [AUTHORIZE_NEXT],
    });
  });

  it("reads no client when the verify code is accepted and the answer is a redirect", async () => {
    const signin = createFakeAuthSigninFlow({
      complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } }),
    });
    const { app, asked } = journeyApp("/auth/verify", (options) => createVerifyActions(options).submit, signin, {
      pendingEmail: "grace@example.com",
    });
    const res = await app.request(withNext("/auth/verify"), solvedBody("auth-verify", { code: "123456" }));
    expect({ answer: await answerOf(res), asked }).toEqual({
      answer: { status: 303, location: AUTHORIZE_NEXT, formAction: "form-action 'self'", appName: "" },
      asked: [],
    });
  });
});

describe("the parent each settled account write lands on, and the notice it flashes there", () => {
  const HX = { "HX-Request": "true" };
  const confirmedRow = (kind: AuthFactorKind): AuthFactor => ({
    id: `f-${kind}`,
    userId: "u9",
    kind,
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  const landing = async (res: Response, flashed: unknown[]) => ({
    status: res.status,
    location: res.headers.get("location"),
    hx: res.headers.get("hx-redirect"),
    flashed: flashed.at(-1),
  });

  function passkeyApp(flashed: unknown[], method: "DELETE" | "PATCH"): Forge {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["passkey"]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
    });
    const actions = createPasskeyManageActions(options);
    return mounted(
      actionApp({ fresh: true, userId: "u9", flashed }),
      method,
      "/account/passkeys/:id",
      method === "DELETE" ? actions.passkeyRemove : actions.passkeyRename,
    );
  }

  it.each([
    { label: "a plain request", headers: {}, expected: { status: 303, location: "/account/passkeys", hx: null } },
    { label: "an htmx request", headers: HX, expected: { status: 204, location: null, hx: "/account/passkeys" } },
  ])("sends a passkey removal from $label up to the passkey list, confirming the removal", async ({ headers, expected }) => {
    const flashed: unknown[] = [];
    const res = await passkeyApp(flashed, "DELETE").request("/account/passkeys/c1", { method: "DELETE", headers });
    expect(await landing(res, flashed)).toEqual({ ...expected, flashed: "passkey-removed" });
  });

  it("sends an htmx rename up to the passkey list by HX-Redirect, confirming the rename", async () => {
    const flashed: unknown[] = [];
    const body = formBody({ label: "Phone" }, "PATCH");
    const res = await passkeyApp(flashed, "PATCH").request("/account/passkeys/c1", { ...body, headers: { ...body.headers, ...HX } });
    expect(await landing(res, flashed)).toEqual({ status: 204, location: null, hx: "/account/passkeys", flashed: "passkey-renamed" });
  });

  it("flashes nothing on a refused removal, which answers where it stands", async () => {
    const flashed: unknown[] = [];
    const res = await passkeyApp(flashed, "DELETE").request("/account/passkeys/c9", { method: "DELETE" });
    expect(await landing(res, flashed)).toEqual({ status: 404, location: null, hx: null, flashed: undefined });
  });

  function totpEnrollApp(flashed: unknown[], held: readonly AuthFactorKind[]): Forge {
    const totp = {
      ...createFakeFactorService("totp-app"),
      completeEnrollment: async () => ok(confirmedRow("totp-app")),
    } as AuthSecondFactorService;
    const store = createFakeFactorStore(held);
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      enrollments: store,
      factors: createFactorRegistry(store, { primary: createFakeFactorService("email-otp"), second: createFakeSecondFactorOffering([totp]) }),
    });
    return mounted(actionApp({ fresh: true, userId: "u9", flashed }), "POST", "/account/totp", createTotpManageActions(options).totpEnroll);
  }

  it("lands an authenticator app added from the account pages on the account home, confirming it there", async () => {
    const flashed: unknown[] = [];
    const res = await totpEnrollApp(flashed, ["totp-app", "recovery-code"]).request("/account/totp", formBody({ code: "123456" }));
    expect(await landing(res, flashed)).toEqual({ status: 303, location: "/account", hx: null, flashed: "totp-added" });
  });

  it("sends an authenticator app added with no recovery codes held on to the codes it now owes, flashing nothing", async () => {
    const flashed: unknown[] = [];
    const res = await totpEnrollApp(flashed, ["totp-app"]).request("/account/totp", formBody({ code: "123456" }));
    expect(await landing(res, flashed)).toEqual({ status: 303, location: "/account/recovery-codes", hx: null, flashed: undefined });
  });

  it.each([
    { label: "a confirmed authenticator app", held: [confirmedRow("totp-app")], notice: "totp-removed" },
    { label: "only an unfinished setup", held: [{ ...confirmedRow("totp-app"), confirmedAt: null }], notice: undefined },
  ])("lands the removal of $label on the account home, confirming only a removal that took an app away", async ({ held, notice }) => {
    const flashed: unknown[] = [];
    const totp = { ...createFakeFactorService("totp-app"), listEnrollments: async () => ok(held) } as AuthSecondFactorService;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore(["totp-app"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totp]),
      }),
    });
    const app = mounted(actionApp({ fresh: true, userId: "u9", flashed }), "DELETE", "/account/totp", createTotpManageActions(options).totpRemove);
    const res = await app.request("/account/totp", { method: "DELETE" });
    expect(await landing(res, flashed)).toEqual({ status: 303, location: "/account", hx: null, flashed: notice });
  });

  it("clears __Host-auth-return on sign-out, so the next visitor's account pages link back to no app", async () => {
    const app = mounted(actionApp({ userId: "u9" }), "POST", "/auth/signout", createSignoutActions(postingOptions()).signout);
    const res = await app.request("/auth/signout", formBody({}));
    expect(res.headers.getSetCookie().filter((header) => header.startsWith("__Host-auth-return="))).toEqual([
      "__Host-auth-return=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure",
    ]);
  });
});
