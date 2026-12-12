/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import { describe, expect, it } from "bun:test";

import type { Middleware } from "@remix-run/fetch-router";
import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import type { AppContext } from "../../context/types";
import { sha256 } from "../../crypto/primitives/digest";
import { csrfMinterCtx } from "../../form/csrf";
import { TURNSTILE_TEST_KEYS } from "../../form/turnstile-keys.dev";
import { renderToString } from "../../render/jsx/render-to-string";
import type { FC, JSXElement } from "../../render/jsx/types";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { createSecurityHeaders } from "../../security/headers";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { createD1Client } from "../../storage/db/client";
import { createFakeAuthD1 } from "../../testing/auth-fakes";
import { createTestContext } from "../../testing/context";
import { diffClasses, readClasses } from "../../testing/markup";
import { mapHandler } from "../../testing/route";
import type { FakeAuthFactor } from "../../testing/types";
import { AuthStoreError } from "../errors";
import { createEmailOtpFactor } from "../factors/email-otp";
import { createFactorRegistry } from "../factors/registry";
import { createTotpAppFactor } from "../factors/totp-app";
import { sealTotpSecret } from "../factors/totp-secret";
import type { AuthSecondFactorKind, AuthSecondFactorService, EnrollableFactorService } from "../factors/types";
import type { TotpAppFactorService, TotpReplaceableFactorService } from "../factors/types";
import { createSigninFlow } from "../flows/signin";
import type { AuthEmailChangeFlow, AuthOtpUnlockFlow } from "../flows/types";
import { importAuthKeyRing } from "../keys/ring";
import { PASSKEY_OPTIONS_PATH_ATTR, PASSKEY_REDIRECT_ATTR, PASSKEY_SCOPE, PASSKEY_VERIFY_PATH_ATTR } from "../passkey-contract";
import { createCredentialStore } from "../stores/credentials";
import { squashSql } from "../stores/events.fixture";
import { createFactorStore } from "../stores/factors";
import type { AuthChallenge, AuthFactor, AuthFactorKind, AuthMessage, ChallengeStore, FactorStore, OtpStateStore } from "../types";
import { approvalCtx, requireAuth, requireFreshStepUp, resolveAuth } from "./guards";
import { AUTH_SESSION_TOKEN_KEY } from "./identity";
import {
  loadAccountFactors,
  loadAccountPasskeyEnroll,
  loadAccountSessions,
  loadAdminElevate,
  loadAdminUser,
  loadAdminUserEdit,
  loadAdminUserFactors,
  loadAdminUsers,
  loadEmailChange,
  loadEmailChangeConfirm,
  loadPasskey,
  loadPasskeyEdit,
  loadPasskeyEnroll,
  loadPasskeyList,
  loadRecoveryCodes,
  loadSignin,
  loadSignoutConfirm,
  loadSignup,
  loadEnrollTotp,
  loadUnlock,
  loadTotpEnroll,
  loadTotpReplace,
  loadVerify,
} from "./loaders";
import { authServices } from "./options";
import { AUTH_RESENT_PARAM } from "./paths";
import { AUTH_VIEWS } from "./render";
import {
  AUTH_FACTOR_LOCKED_NOTICE,
  AUTH_VIEW_GUARDS,
  authAfterEnrollTarget,
  authAfterStepUpTarget,
  resolveAuthReturn,
  resolveAuthView,
  resolveRecoveryStanding,
} from "./resolve";
import { AUTH_ROUTE_GROUPS } from "./routes";
import type { AuthAdminGuardOptions, AuthGuardName, AuthIdentity } from "./types";
import type { AuthJourneyClient, AuthJourneyOptions, AuthPageState, AuthRequestServices, AuthWebOptions } from "./types";
import type { AuthViewName, AuthViewProps } from "./types";
import type { AuthViewRequest } from "./types";
import { SigninView } from "./views/signin";
import type { SigninViewProps } from "./views/types";
import type { AuthReturnLink, AuthViewChrome } from "./views/types";
import {
  admitAuthIdentity,
  createFakeAdminGuardChain,
  createFakeAdminUserStore,
  createFakeAuthCredential,
  createFakeAuthCredentialStore,
  createFakeAuthEmailChangeFlow,
  createFakeAuthServices,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeOtpUnlockFlow,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  createFakeFactorService,
  createFakeFactorStore,
  createFakeRecoveryCodeService,
  createFakeSecondFactorOffering,
  fakeSessionCookie,
  HOSTILE_TEXT,
  HOSTILE_TEXT_ESCAPED,
  signedInSession,
  attrOf,
  attrsOf,
  demoteAuthIdentity,
  elementOf,
  elementsOf,
  tagOf,
  textOf,
} from "./web.fixture";

type Loader = (c: never, options: AuthWebOptions, state?: AuthPageState) => Promise<Response>;

const viewer = createFakeAuthUser({ id: "u9", email: "grace@example.com" });

const admin: AuthIdentity = { userId: "u9", email: "grace@example.com", isAdmin: true, sessionId: "s1", stepUpAt: 1, stepUpKind: "email-otp" };

const member: AuthIdentity = { ...admin, isAdmin: false };

function optionsWith(overrides: Partial<AuthRequestServices>): AuthWebOptions {
  const services = createFakeAuthServices(overrides);
  return createFakeAuthWebOptions({ resolveServices: () => services });
}

function guardedApp(
  handler: (c: AppContext) => Promise<Response>,
  identity: AuthIdentity | null,
  pattern = "/page",
  guards: readonly Middleware[] = [],
): Forge {
  const app = new Forge();
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
    if (identity === null) return next();
    approvalCtx.set(context, Date.now());
    return admitAuthIdentity(context, identity, next);
  });
  for (const guard of guards) app.use("*", guard);
  mapHandler(app, "GET", pattern, (context) => handler(getAppContext(context)));
  return app;
}

function loaderApp(
  load: Loader,
  options: AuthWebOptions,
  identity: AuthIdentity | null,
  pattern = "/page",
  state: AuthPageState = {},
  guards: readonly Middleware[] = [],
): Forge {
  return guardedApp((c) => load(c as never, options, state), identity, pattern, [
    createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie),
    ...guards,
  ]);
}

const roster = [
  createFakeAuthUser({ id: "u1", email: "ada@example.com" }),
  createFakeAuthUser({ id: "u2", email: "bob@example.com", isAdmin: true }),
];

const credentials = [
  createFakeAuthCredential({ id: "c1", userId: "u9", label: "Work laptop" }),
  createFakeAuthCredential({ id: "c2", userId: "u9" }),
];

const totpService = {
  ...createFakeFactorService("totp-app"),
  peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
} as TotpAppFactorService;

const totpRegistry = createFactorRegistry(createFakeFactorStore([]), {
  primary: createFakeFactorService("email-otp"),
  second: createFakeSecondFactorOffering([totpService]),
});

const stepUpRegistry = createFakeFactorRegistry(["totp-app"], [], createFakeFactorStore(["totp-app"]));

const owedTotpRegistry = createFactorRegistry(createFakeFactorStore([]), {
  primary: createFakeFactorService("email-otp"),
  second: createFakeSecondFactorOffering([totpService], ["totp-app"]),
});

const onboardingSessions = createFakeAuthSessionStore([viewer]);
const signedInJustNow = signedInSession(onboardingSessions, viewer.id, undefined, 1_000);

interface Case {
  readonly label: string;
  readonly name: AuthViewName;
  readonly load: Loader;
  readonly options: AuthWebOptions;
  readonly pattern?: string;
  readonly path?: string;
  readonly state?: AuthPageState;
  readonly identity?: AuthIdentity;
  readonly guards?: readonly Middleware[];
}

const freshForAdmin = requireFreshStepUp({ stepUpPath: "/auth/verify", now: () => admin.stepUpAt ?? 0 });

const replaceableTotp = {
  ...totpService,
  beginReplacement: async () => err("unavailable" as const),
  peekReplacement: async () => ok(null),
  completeReplacement: async () => err("unavailable" as const),
} as TotpReplaceableFactorService;

const CASES: readonly Case[] = [
  { label: "signin", name: "signin", load: loadSignin, options: createFakeAuthWebOptions() },
  {
    label: "signin+refusal",
    name: "signin",
    load: loadSignin,
    options: createFakeAuthWebOptions(),
    state: { email: "ada@example.com", fieldError: "Try again.", error: "Too many attempts.", status: 422 },
  },
  { label: "signup", name: "signup", load: loadSignup, options: createFakeAuthWebOptions() },
  { label: "signoutConfirm", name: "signoutConfirm", load: loadSignoutConfirm, options: createFakeAuthWebOptions() },
  {
    label: "unlock",
    name: "unlock",
    load: loadUnlock,
    options: optionsWith({ otpUnlock: createFakeOtpUnlockFlow({ inspect: async () => ok() }) }),
    path: "/page?token=t0k3n",
  },
  {
    label: "signup+refusal",
    name: "signup",
    load: loadSignup,
    options: createFakeAuthWebOptions(),
    state: { email: "ada@example.com", fieldError: "No." },
  },
  { label: "verify", name: "verify", load: loadVerify, options: createFakeAuthWebOptions(), state: { email: "ada@example.com" } },
  {
    label: "verify+stepup",
    name: "verify",
    load: loadVerify,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), factors: stepUpRegistry }),
    identity: admin,
  },
  {
    label: "enrollPasskey",
    name: "enrollPasskey",
    load: loadPasskeyEnroll,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      sessions: onboardingSessions,
      factors: createFakeFactorRegistry(["passkey"], ["passkey"]),
    }),
    identity: admin,
    guards: [signedInJustNow],
  },
  {
    label: "accountPasskeyEnroll",
    name: "accountPasskeyEnroll",
    load: loadAccountPasskeyEnroll,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), factors: createFakeFactorRegistry(["passkey"]) }),
    identity: admin,
    guards: [freshForAdmin],
  },
  {
    label: "accountPasskeys",
    name: "accountPasskeys",
    load: loadPasskeyList,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore(credentials),
      factors: createFakeFactorRegistry(["passkey"]),
    }),
    identity: admin,
  },
  {
    label: "accountPasskeys+empty",
    name: "accountPasskeys",
    load: loadPasskeyList,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore([]),
      factors: createFakeFactorRegistry(["passkey"]),
    }),
    identity: admin,
  },
  {
    label: "accountPasskey",
    name: "accountPasskey",
    load: loadPasskey,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore(credentials),
      factors: createFakeFactorRegistry(["passkey"]),
    }),
    pattern: "/page/:id",
    path: "/page/c2",
    identity: admin,
  },
  {
    label: "accountPasskeyEdit",
    name: "accountPasskeyEdit",
    load: loadPasskeyEdit,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore(credentials),
      factors: createFakeFactorRegistry(["passkey"]),
    }),
    pattern: "/page/:id",
    path: "/page/c1",
    identity: admin,
  },
  {
    label: "accountTotp",
    name: "accountTotp",
    load: loadTotpEnroll,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), factors: totpRegistry }),
    identity: admin,
  },
  {
    label: "enrollTotp",
    name: "enrollTotp",
    load: loadEnrollTotp,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), sessions: onboardingSessions, factors: owedTotpRegistry }),
    identity: admin,
    guards: [signedInJustNow],
  },
  {
    label: "accountTotpReplace",
    name: "accountTotpReplace",
    load: loadTotpReplace,
    options: optionsWith({
      users: createFakeAuthUserStore([viewer]),
      factors: createFactorRegistry(createFakeFactorStore(["totp-app"]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([replaceableTotp]),
      }),
    }),
    identity: admin,
    guards: [freshForAdmin],
  },
  {
    label: "accountEmailChange",
    name: "accountEmailChange",
    load: loadEmailChange,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]) }),
    identity: admin,
  },
  {
    label: "accountEmailChange+sent",
    name: "accountEmailChange",
    load: loadEmailChange,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]) }),
    state: { sentTo: "new@example.com" },
    identity: admin,
  },
  {
    label: "accountEmailChangeConfirm",
    name: "accountEmailChangeConfirm",
    load: loadEmailChangeConfirm,
    options: optionsWith({
      emailChange: createFakeAuthEmailChangeFlow({ inspect: async () => ok({ stage: "approve", address: "new@example.com" }) }),
    }),
    path: "/page?token=T",
  },
  {
    label: "adminUsers",
    name: "adminUsers",
    load: loadAdminUsers,
    options: optionsWith({ admin: createFakeAdminUserStore(roster) }),
    identity: admin,
  },
  {
    label: "adminUsers+search",
    name: "adminUsers",
    load: loadAdminUsers,
    options: optionsWith({ admin: createFakeAdminUserStore(roster) }),
    path: "/page?q=zz",
    identity: admin,
  },
  {
    label: "adminUser",
    name: "adminUser",
    load: loadAdminUser,
    options: optionsWith({ admin: createFakeAdminUserStore(roster) }),
    pattern: "/page/:id",
    path: "/page/u2",
    identity: admin,
  },
  {
    label: "adminUserEdit",
    name: "adminUserEdit",
    load: loadAdminUserEdit,
    options: optionsWith({ admin: createFakeAdminUserStore(roster) }),
    pattern: "/page/:id",
    path: "/page/u2",
    state: { outcome: "last-admin-demote", status: 409 },
    identity: admin,
  },
  {
    label: "accountFactors",
    name: "accountFactors",
    load: loadAccountFactors,
    options: optionsWith({ factors: totpRegistry, credentials: createFakeAuthCredentialStore(credentials) }),
    identity: member,
  },
  {
    label: "accountRecoveryCodes",
    name: "accountRecoveryCodes",
    load: loadRecoveryCodes,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), factors: createFakeFactorRegistry(["totp-app"]) }),
    identity: member,
  },
  {
    label: "accountRecoveryCodes+issued",
    name: "accountRecoveryCodes",
    load: loadRecoveryCodes,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]), factors: createFakeFactorRegistry(["totp-app"]) }),
    state: { issuedCodes: ["AAAA-BBBB"] },
    identity: member,
  },
  {
    label: "accountSessions",
    name: "accountSessions",
    load: loadAccountSessions,
    options: optionsWith({ users: createFakeAuthUserStore([viewer]) }),
    identity: member,
  },
  {
    label: "adminUserFactors",
    name: "adminUserFactors",
    load: loadAdminUserFactors,
    options: optionsWith({
      admin: createFakeAdminUserStore(roster),
      factors: totpRegistry,
      credentials: createFakeAuthCredentialStore(credentials),
    }),
    pattern: "/page/:id",
    path: "/page/u2",
    identity: admin,
  },
  {
    label: "adminElevate",
    name: "adminElevate",
    load: loadAdminElevate,
    options: optionsWith({ admin: createFakeAdminUserStore([viewer]) }),
    identity: admin,
  },
  {
    label: "adminElevate+taken",
    name: "adminElevate",
    load: loadAdminElevate,
    options: optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser({ isAdmin: true })]) }),
    identity: admin,
  },
];

const VIEW_GROUP: Readonly<Record<AuthViewName, readonly string[]>> = {
  signin: ["auth"],
  signup: ["auth"],
  signoutConfirm: ["auth"],
  unlock: ["auth"],
  verify: ["auth", "verify"],
  enrollPasskey: ["auth", "enroll"],
  enrollTotp: ["auth", "enroll"],
  accountPasskeys: ["account"],
  accountPasskeyEnroll: ["account"],
  accountPasskey: ["account"],
  accountPasskeyEdit: ["account"],
  accountTotp: ["account"],
  accountTotpReplace: ["account"],
  accountEmailChange: ["account"],
  accountEmailChangeConfirm: ["account", "emailChangeConfirm"],
  accountFactors: ["account"],
  accountRecoveryCodes: ["account"],
  accountSessions: ["account"],
  adminUsers: ["admin", "users"],
  adminUser: ["admin", "users"],
  adminUserEdit: ["admin", "users"],
  adminUserFactors: ["admin", "users"],
  adminElevate: ["admin", "elevate"],
};

describe("AUTH_VIEW_GUARDS", () => {
  it("names, for every page, exactly the guards its own route group runs", () => {
    for (const [name, path] of Object.entries(VIEW_GROUP)) {
      const group = AUTH_ROUTE_GROUPS.find((one) => one.path.length === path.length && one.path.every((part, i) => part === path[i]));
      expect(group).toBeDefined();
      expect(AUTH_VIEW_GUARDS[name as AuthViewName]).toEqual(group?.guards as never);
    }
  });

  it("covers every page name, so a new page cannot be added without declaring its guards", () => {
    expect(Object.keys(AUTH_VIEW_GUARDS).sort()).toEqual(Object.keys(VIEW_GROUP).sort());
  });

  it("has a resolved-page case for every page name, so the whole-document checks cannot skip one", () => {
    expect([...new Set(CASES.map((one) => one.name))].sort()).toEqual(Object.keys(AUTH_VIEW_GUARDS).sort());
  });
});

describe("resolveAuthView — a mailed link's page answers as its POST would", () => {
  const resolvedStatus: Loader = async (c: AppContext, options, state = {}) => {
    const name = c.url.searchParams.get("view") === "unlock" ? "unlock" : "accountEmailChangeConfirm";
    const view = await resolveAuthView(c, options, { name, state, guarded: AUTH_VIEW_GUARDS[name] });
    return new Response(null, { status: view.ok ? (view.data.status ?? 200) : 500 });
  };
  const unlockOptions = (inspect: AuthOtpUnlockFlow["inspect"]) => optionsWith({ otpUnlock: createFakeOtpUnlockFlow({ inspect }) });
  const changeOptions = (inspect: AuthEmailChangeFlow["inspect"]) => optionsWith({ emailChange: createFakeAuthEmailChangeFlow({ inspect }) });
  const statusOf = async (options: AuthWebOptions, path: string, state: AuthPageState = {}) =>
    (await loaderApp(resolvedStatus, options, null, "/page", state).request(path)).status;

  it("answers 422 for an unlock link with no token or a refused one, and 200 for a usable one", async () => {
    expect([
      await statusOf(
        unlockOptions(async () => ok()),
        "/page?view=unlock",
      ),
      await statusOf(
        unlockOptions(async () => err("expired")),
        "/page?view=unlock&token=T",
      ),
      await statusOf(
        unlockOptions(async () => ok()),
        "/page?view=unlock&token=T",
      ),
    ]).toEqual([422, 422, 200]);
  });

  it("answers 422 for an email-change link with no token or a refused one, and 200 for a usable one", async () => {
    const usable = changeOptions(async () => ok({ stage: "approve", address: "new@example.com" }));
    expect([
      await statusOf(usable, "/page"),
      await statusOf(
        changeOptions(async () => err("unrecognized")),
        "/page?token=T",
      ),
      await statusOf(usable, "/page?token=T"),
    ]).toEqual([422, 422, 200]);
  });

  it("keeps the status a submit's state names over the dead link's", async () => {
    expect(
      await statusOf(
        unlockOptions(async () => ok()),
        "/page?view=unlock",
        { status: 400 },
      ),
    ).toBe(400);
  });
});

describe("resolveAuthView — the page each loader resolves to", () => {
  async function pageOf(one: Case): Promise<{ status: number; body: string }> {
    const app = loaderApp(one.load, one.options, one.identity ?? null, one.pattern ?? "/page", one.state ?? {}, one.guards);
    const res = await app.request(one.path ?? "/page");
    return { status: res.status, body: await res.text() };
  }

  const titleOf = (body: string): string => /<title>([^<]*)<\/title>/.exec(body)?.[1] ?? "";

  for (const one of CASES) {
    it(`resolves ${one.label} to a whole document at the status its state asked for`, async () => {
      const { status, body } = await pageOf(one);

      expect(status).toBe(one.state?.status ?? 200);
      expect(body).toBe(`<!DOCTYPE html>${elementOf(body, "html", 'lang="en"')}`);
    });
  }

  it("keeps every auth page out of a search index, which the layout owes and no single view can supply", async () => {
    for (const one of CASES) {
      expect(tagOf((await pageOf(one)).body, 'name="robots"')).toBe('<meta name="robots" content="noindex">');
    }
  });

  it("titles a page by the view it resolved to, so two states of one page cannot read as two pages", async () => {
    const titles = new Map<AuthViewName, Set<string>>();
    for (const one of CASES) titles.set(one.name, (titles.get(one.name) ?? new Set()).add(titleOf((await pageOf(one)).body)));

    for (const [name, seen] of titles) {
      expect([name, seen.size]).toEqual([name, 1]);
      expect([name, [...seen][0]]).not.toEqual([name, ""]);
    }
  });

  it("renders the refusal a case's state carries rather than dropping it on the way through the resolver", async () => {
    for (const one of CASES) {
      const { fieldError, error } = one.state ?? {};
      if (fieldError === undefined && error === undefined) continue;
      const { body } = await pageOf(one);

      if (fieldError !== undefined) expect(textOf(body, "p", 'data-slot="field-error"')).toBe(fieldError);
      if (error !== undefined) expect(textOf(body, "div", 'data-slot="alert-description"')).toBe(error);
    }
  });
});

describe("resolveAuthView refusals", () => {
  async function refusalOf(load: Loader, options: AuthWebOptions, identity: AuthIdentity | null, pattern = "/page", path = "/page") {
    const res = await loaderApp(load, options, identity, pattern).request(path);
    return { status: res.status, location: res.headers.get("location"), body: await res.text() };
  }

  const signin = (path = "/page") => ({ status: 302, location: `/auth/signin?next=${encodeURIComponent(path)}`, body: "" });
  const absent = { status: 404, location: null, body: "Not Found" };
  const down = { status: 503, location: null, body: "Service Unavailable" };

  it("sends an anonymous request to sign-in on every page whose route runs `require-auth`", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), factors: createFakeFactorRegistry(["passkey"]) });
    expect(await refusalOf(loadPasskeyEnroll, options, null)).toEqual(signin());
    expect(await refusalOf(loadPasskeyList, options, null)).toEqual(signin());
    expect(await refusalOf(loadPasskey, options, null, "/page/:id", "/page/c1")).toEqual(signin("/page/c1"));
    expect(await refusalOf(loadPasskeyEdit, options, null, "/page/:id", "/page/c1")).toEqual(signin("/page/c1"));
    expect(await refusalOf(loadTotpEnroll, options, null)).toEqual(signin());
    expect(await refusalOf(loadEmailChange, options, null)).toEqual(signin());
    expect(await refusalOf(loadAccountSessions, options, null)).toEqual(signin());
    expect(await refusalOf(loadAdminUsers, options, null)).toEqual(signin());
    expect(await refusalOf(loadAdminUser, options, null, "/page/:id", "/page/u2")).toEqual(signin("/page/u2"));
    expect(await refusalOf(loadAdminElevate, options, null)).toEqual(signin());
  });

  it("navigates an anonymous htmx request to sign-in with HX-Redirect, and a plain one with 302", async () => {
    const app = loaderApp(loadPasskeyList, optionsWith({ users: createFakeAuthUserStore([viewer]) }), null);
    const answers = await Promise.all(
      [{ "HX-Request": "true" }, {}].map(async (headers) => {
        const res = await app.request("/page", { headers });
        return { status: res.status, location: res.headers.get("location"), redirect: res.headers.get("hx-redirect") };
      }),
    );
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/signin" },
      { status: 302, location: "/auth/signin?next=%2Fpage", redirect: null },
    ]);
  });

  it("answers 404 on the elevate page to a signed-in viewer that no `requireApproval` admitted", async () => {
    const identified: Middleware = (context, next) => admitAuthIdentity(context, member, next);
    const options = optionsWith({ admin: createFakeAdminUserStore([viewer]) });
    const res = await guardedApp((c) => loadAdminElevate(c as never, options), null, "/page", [identified]).request("/page");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 404, body: "Not Found" });
  });

  it("refuses an anonymous request before it reports that the passkey service is unconfigured", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]) });
    expect(await refusalOf(loadPasskeyEnroll, options, null)).toEqual(signin());
    expect(await refusalOf(loadPasskeyEnroll, options, admin)).toEqual(absent);
  });

  it("refuses an anonymous request before it reports that no authenticator app is offered", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]) });
    expect(await refusalOf(loadTotpEnroll, options, null)).toEqual(signin());
    expect(await refusalOf(loadTotpEnroll, options, admin)).toEqual(absent);
  });

  it("refuses an anonymous request before it reports that a credential is unknown", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), credentials: createFakeAuthCredentialStore([]) });
    expect(await refusalOf(loadPasskeyEdit, options, null, "/page/:id", "/page/c1")).toEqual(signin("/page/c1"));
    expect(await refusalOf(loadPasskeyEdit, options, admin, "/page/:id", "/page/c1")).toEqual(absent);
  });

  it("answers 503 for every store outage a page reads through", async () => {
    const downCredentials = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: { ...createFakeAuthCredentialStore([]), listByUser: async () => err(new Error("kv down") as never) },
      factors: createFakeFactorRegistry(["passkey"]),
    });
    expect(await refusalOf(loadPasskeyList, downCredentials, admin)).toEqual(down);
    expect(await refusalOf(loadPasskeyEdit, downCredentials, admin, "/page/:id", "/page/c1")).toEqual(down);

    const downAdmin = optionsWith({ admin: createFakeAdminUserStore(roster, { list: async () => err(new Error("db down") as never) }) });
    expect(await refusalOf(loadAdminUsers, downAdmin, admin)).toEqual(down);

    const downView = optionsWith({ admin: createFakeAdminUserStore(roster, { findById: async () => err(new Error("db down") as never) }) });
    expect(await refusalOf(loadAdminUser, downView, admin, "/page/:id", "/page/u2")).toEqual(down);

    const downCount = optionsWith({ admin: createFakeAdminUserStore(roster, { countAdmins: async () => err(new Error("db down") as never) }) });
    expect(await refusalOf(loadAdminUserEdit, downCount, admin, "/page/:id", "/page/u2")).toEqual(down);
    expect(await refusalOf(loadAdminElevate, downCount, admin)).toEqual(down);

    const downEnrollments = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      enrollments: createFakeFactorStore([], { down: true }),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([totpService]),
      }),
    });
    expect(await refusalOf(loadTotpEnroll, downEnrollments, admin)).toEqual(down);

    const downSessions = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      sessions: { ...createFakeAuthSessionStore([viewer]), listByUser: async () => err(new Error("db down") as never) },
    });
    expect(await refusalOf(loadAccountSessions, downSessions, admin)).toEqual(down);
  });

  it("answers 404 for an account, a credential and a path segment that are not there", async () => {
    const empty = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore([]),
      admin: createFakeAdminUserStore([]),
    });
    expect(await refusalOf(loadPasskey, empty, admin, "/page/:id", "/page/c1")).toEqual(absent);
    expect(await refusalOf(loadPasskey, empty, admin)).toEqual(absent);
    expect(await refusalOf(loadPasskeyEdit, empty, admin)).toEqual(absent);
    expect(await refusalOf(loadAdminUser, empty, admin, "/page/:id", "/page/u2")).toEqual(absent);
    expect(await refusalOf(loadAdminUserEdit, empty, admin)).toEqual(absent);
  });

  it("links a full search page onward by the last email key shown, and a full listing by the last id", async () => {
    const full = Array.from({ length: 25 }, (_, index) => {
      const key = `ada${String(index).padStart(2, "0")}@example.com`;
      return createFakeAuthUser({ id: `0190c7a4-0000-7000-8000-0000000000${String(index).padStart(2, "0")}`, email: key, emailKey: key });
    });
    const options = optionsWith({ admin: createFakeAdminUserStore(full) });
    const searched = await (await loaderApp(loadAdminUsers, options, admin).request("/page?q=ada")).text();
    const listed = await (await loaderApp(loadAdminUsers, options, admin).request("/page")).text();
    expect([attrOf(searched, 'data-ref="admin-user-next"', "href"), attrOf(listed, 'data-ref="admin-user-next"', "href")]).toEqual([
      "/admin/users?q=ada&amp;after=ada24%40example.com",
      "/admin/users?after=0190c7a4-0000-7000-8000-000000000024",
    ]);
  });

  it("accepts an email key as the cursor of a search", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster) });
    const res = await loaderApp(loadAdminUsers, options, admin).request("/page?q=ada&after=ada%40example.com");
    expect(res.status).toBe(200);
  });

  it("sends a malformed administrative query back to the plain listing", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster) });
    const res = await loaderApp(loadAdminUsers, options, admin).request(`/page?after=${"x".repeat(500)}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/admin/users");
  });

  it("navigates an htmx request with a malformed administrative query to the plain listing with HX-Redirect", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster) });
    const res = await loaderApp(loadAdminUsers, options, admin).request(`/page?after=${"x".repeat(500)}`, { headers: { "HX-Request": "true" } });
    expect({ status: res.status, location: res.headers.get("location"), redirect: res.headers.get("hx-redirect") }).toEqual({
      status: 204,
      location: null,
      redirect: "/admin/users",
    });
  });

  const signedInOnly = (Object.keys(AUTH_VIEW_GUARDS) as AuthViewName[]).filter((name) =>
    (AUTH_VIEW_GUARDS[name] as readonly AuthGuardName[]).includes("require-auth"),
  );

  for (const name of signedInOnly) {
    it(`navigates an anonymous htmx request for ${name} to sign-in with HX-Redirect, and a plain one with 302`, async () => {
      const app = guardedApp(
        async (c) => {
          const view = await resolveAuthView(c, createFakeAuthWebOptions(), { name, guarded: AUTH_VIEW_GUARDS[name] });
          return view.ok ? new Response("resolved") : view.error;
        },
        null,
        "/page/:id",
      );
      const answers = await Promise.all(
        [{ "HX-Request": "true" }, {}].map(async (headers) => {
          const res = await app.request("/page/c1", { headers });
          return { status: res.status, location: res.headers.get("location"), redirect: res.headers.get("hx-redirect") };
        }),
      );
      expect(answers).toEqual([
        { status: 204, location: null, redirect: "/auth/signin" },
        { status: 302, location: "/auth/signin?next=%2Fpage%2Fc1", redirect: null },
      ]);
    });
  }
});

describe("no configuration makes a passkey start a sign-in", () => {
  async function signinPage(options: AuthWebOptions): Promise<string> {
    return await (await loaderApp(loadSignin, options, null).request("/page")).text();
  }

  it("renders no passkey scope on the sign-in page, whether or not the passkey is offered", async () => {
    const seconds = createFakeFactorRegistry(["passkey"]);
    expect(tagOf(await signinPage(optionsWith({ factors: seconds })), `data-scope="${PASSKEY_SCOPE}"`)).toBe("");
    expect(tagOf(await signinPage(createFakeAuthWebOptions()), `data-scope="${PASSKEY_SCOPE}"`)).toBe("");
  });

  it("refuses at runtime to build a registry offering the passkey as primary", () => {
    expect(() =>
      createFactorRegistry(createFakeFactorStore([]), {
        // @ts-expect-error a passkey identifies nobody, so the offer does not typecheck either
        primary: createFakeFactorService("passkey"),
      }),
    ).toThrow(
      'createFactorRegistry: "passkey" cannot be a primary factor — a primary factor must identify the visitor, which only "email-otp" does',
    );
  });
});

describe("a deployment offering no passkey factor serves no passkey management page", () => {
  const withdrawn = optionsWith({ users: createFakeAuthUserStore([viewer]), credentials: createFakeAuthCredentialStore([]) });

  const gone = { status: 404, body: "Not Found" };

  async function answerOf(load: Loader, options: AuthWebOptions, pattern = "/page", path = "/page") {
    const res = await loaderApp(load, options, admin, pattern).request(path);
    return { status: res.status, body: await res.text() };
  }

  it("answers 404 for the list, where it rendered an empty `Your passkeys`", async () => {
    expect(await answerOf(loadPasskeyList, withdrawn)).toEqual(gone);
  });

  const holder = optionsWith({
    users: createFakeAuthUserStore([viewer]),
    credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
  });

  it("answers 404 for the list a visitor still holds a stored credential in", async () => {
    expect(await answerOf(loadPasskeyList, holder)).toEqual(gone);
  });

  it("answers 404 for the row of a credential the visitor still holds", async () => {
    expect(await answerOf(loadPasskey, holder, "/page/:id", "/page/c1")).toEqual(gone);
  });

  it("answers 404 for the rename page of a credential the visitor still holds", async () => {
    expect(await answerOf(loadPasskeyEdit, holder, "/page/:id", "/page/c1")).toEqual(gone);
  });
});

const ADMIN_VIEWS = ["adminUsers", "adminUser", "adminUserEdit", "adminUserFactors"] as const;

type AdminViewName = (typeof ADMIN_VIEWS)[number];

describe("resolveAuthView holds a host to the guards the page's data assumes", () => {
  const options = optionsWith({ admin: createFakeAdminUserStore(roster) });

  it("throws rather than resolving a guarded page for a route that claims no guards", async () => {
    const c = getAppContext(await contextOf());
    await expect(resolveAuthView(c, options, { name: "adminUsers" } as AuthViewRequest<"adminUsers">)).rejects.toThrow(
      /pass `guarded: AUTH_VIEW_GUARDS.adminUsers`/,
    );
  });

  it("serves no user list to an anonymous request on a route that claims the guards but never ran them", async () => {
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "adminUsers", guarded: AUTH_VIEW_GUARDS.adminUsers });
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    }, null);

    const res = await app.request("/page");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/auth/signin?next=%2Fpage");
  });

  it("refuses a signed-in non-admin with the status `requireAdmin` itself answers", async () => {
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "adminUsers", guarded: AUTH_VIEW_GUARDS.adminUsers });
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    }, member);

    const res = await app.request("/page");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  function adminViewApp(onRefuse: AuthAdminGuardOptions["onRefuse"], demoted: boolean, name: AdminViewName = "adminUsers"): Forge {
    const guards = [...createFakeAdminGuardChain(onRefuse), ...(demoted ? [demoteAuthIdentity] : [])];
    return guardedApp(
      async (c) => {
        const view = await resolveAuthView(c, options, { name, guarded: AUTH_VIEW_GUARDS[name] } as AuthViewRequest<typeof name>);
        return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
      },
      admin,
      "/page",
      guards,
    );
  }

  it("refuses a non-admin on every admin-gated view through the `onRefuse` given only to `createAuthGuards`, handed the request's app context", async () => {
    const onRefuse = (c: AppContext) => new Response(`admin only: ${c.url.pathname}`, { status: 403, headers: { "content-type": "text/html" } });
    const answers = [];
    for (const name of ADMIN_VIEWS) {
      const res = await adminViewApp(onRefuse, true, name).request("/page");
      answers.push({ name, status: res.status, type: res.headers.get("content-type"), body: await res.text() });
    }
    expect(answers).toEqual(ADMIN_VIEWS.map((name) => ({ name, status: 403, type: "text/html", body: "admin only: /page" })));
  });

  it("answers a non-admin with what an async `onRefuse` given to `createAuthGuards` resolves to", async () => {
    const res = await adminViewApp(async () => new Response("later", { status: 451 }), true).request("/page");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 451, body: "later" });
  });

  it("refuses a non-admin with a plain-text 403 behind a `createAuthGuards` chain given no `onRefuse`", async () => {
    const res = await adminViewApp(undefined, true).request("/page");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "Forbidden" });
  });

  it("serves an administrator the page without consulting `onRefuse`", async () => {
    const consulted: string[] = [];
    const onRefuse = (c: AppContext) => {
      consulted.push(c.url.pathname);
      return new Response("admin only", { status: 403 });
    };
    const res = await adminViewApp(onRefuse, false).request("/page");
    expect({ status: res.status, consulted }).toEqual({ status: 200, consulted: [] });
  });

  it("needs no claim for a page whose route runs no guards", async () => {
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, createFakeAuthWebOptions(), { name: "signin" });
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    }, null);

    expect((await app.request("/page")).status).toBe(200);
  });
});

describe("resolveAuthView admits a guarded page only for a request `requireAuth` admitted", () => {
  const owner = createFakeAuthUser({ id: "u9", email: "grace@example.com", isAdmin: true });
  const owing = { resolve: async () => ok({ status: "step-up-required" as const, kinds: ["totp-app" as const], stepUpKinds: [] }) };

  function sessionViewApp(name: "adminUsers" | "accountEmailChange", stepUpAt: number | undefined, required: boolean) {
    const sessions = createFakeAuthSessionStore([owner]);
    const listed: string[] = [];
    const options = optionsWith({
      users: createFakeAuthUserStore([owner]),
      sessions,
      admin: createFakeAdminUserStore(roster, { list: async () => (listed.push("list"), ok(roster)) }),
    });
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie), signedInSession(sessions, owner.id, stepUpAt));
    app.use("*", resolveAuth({ services: createFakeAuthServicesResolver({ sessions }) }));
    if (required) {
      app.use(
        "*",
        requireAuth({
          services: createFakeAuthServicesResolver({ sessions }),
          signinPath: "/auth/signin",
          factors: () => owing,
          stepUpPath: "/auth/verify",
        }),
      );
    }
    app.use("*", (context, next) => (csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`)), next()));
    mapHandler(app, "GET", "/page", async (context) => {
      const view = await resolveAuthView(getAppContext(context), options, { name, guarded: AUTH_VIEW_GUARDS[name] } as AuthViewRequest<
        typeof name
      >);
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    });
    const answer = async () => {
      const res = await app.request("/page");
      return { status: res.status, location: res.headers.get("location"), body: await res.text(), listed: [...listed] };
    };
    return { answer, options };
  }

  async function admittedPage(name: "adminUsers" | "accountEmailChange", options: AuthWebOptions): Promise<string> {
    const identity: AuthIdentity = { userId: owner.id, email: owner.email, isAdmin: true, sessionId: "s1", stepUpAt: 1, stepUpKind: "email-otp" };
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name, guarded: AUTH_VIEW_GUARDS[name] } as AuthViewRequest<typeof name>);
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    }, identity);
    return (await app.request("/page")).text();
  }

  it("sends an administrator owing a step-up to sign-in from the admin user list behind `resolveAuth` alone, reading no roster", async () => {
    const { answer } = sessionViewApp("adminUsers", undefined, false);
    expect(await answer()).toEqual({ status: 302, location: "/auth/signin?next=%2Fpage", body: "", listed: [] });
  });

  it("refuses the admin user list behind `resolveAuth` alone even to an administrator who has stepped up, since no `requireAuth` admitted the request", async () => {
    const { answer } = sessionViewApp("adminUsers", Date.now(), false);
    expect(await answer()).toEqual({ status: 302, location: "/auth/signin?next=%2Fpage", body: "", listed: [] });
  });

  it("renders the admin user list behind `requireAuth` for an administrator who has stepped up", async () => {
    const { answer, options } = sessionViewApp("adminUsers", Date.now(), true);
    const answered = await answer();
    expect(answered).toEqual({ status: 200, location: null, body: await admittedPage("adminUsers", options), listed: ["list"] });
  });

  it("sends a session owing a step-up to sign-in from the email-change page behind `resolveAuth` alone", async () => {
    const { answer } = sessionViewApp("accountEmailChange", undefined, false);
    expect(await answer()).toEqual({ status: 302, location: "/auth/signin?next=%2Fpage", body: "", listed: [] });
  });

  it("renders the email-change page behind `requireAuth` for a session that has stepped up", async () => {
    const { answer, options } = sessionViewApp("accountEmailChange", Date.now(), true);
    const answered = await answer();
    expect(answered).toEqual({ status: 200, location: null, body: await admittedPage("accountEmailChange", options), listed: [] });
  });
});

function contextOf(): Promise<Parameters<typeof getAppContext>[0]> {
  return new Promise((resolve) => {
    const app = new Forge();
    mapHandler(app, "GET", "/page", (context) => {
      resolve(context);
      return new Response("");
    });
    void app.request("/page");
  });
}

describe("resolveAuthView hands a host the props, the node and the status", () => {
  it("returns the same props forge's own loader renders from, and a node built off them", async () => {
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, createFakeAuthWebOptions(), { name: "signin", state: { email: "ada@example.com", status: 422 } });
      if (!view.ok) return view.error;
      return Response.json({
        name: view.data.name,
        submitPath: view.data.props.submitPath,
        csrfToken: view.data.props.csrfToken,
        status: view.data.status ?? null,
        node: String(await renderToString(view.data.node)),
      });
    }, null);

    const body = (await (await app.request("/page")).json()) as Record<string, string>;
    expect(body.name).toBe("signin");
    expect(body.submitPath).toBe("/auth/signin");
    expect(body.csrfToken).toBe("csrf-for:/auth/signin");
    expect(body.status).toBe(422 as never);
    expect(attrOf(body.node as string, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/auth/signin");
  });

  it("tells sign-up a second factor follows only where one is mandatory", async () => {
    const adds = async (factors: AuthRequestServices["factors"]): Promise<boolean | null> => {
      const app = guardedApp(async (c) => {
        const view = await resolveAuthView(c, optionsWith({ factors }), { name: "signup" });
        return view.ok ? Response.json(view.data.props.addsSecondFactor) : view.error;
      }, null);
      return (await (await app.request("/page")).json()) as boolean | null;
    };
    expect({
      none: await adds(createFakeFactorRegistry([])),
      optional: await adds(createFakeFactorRegistry(["totp-app", "passkey"], [])),
      app: await adds(createFakeFactorRegistry(["totp-app", "passkey"], ["totp-app"])),
      passkey: await adds(createFakeFactorRegistry(["totp-app", "passkey"], ["passkey"])),
    }).toEqual({ none: false, optional: false, app: true, passkey: true });
  });

  it("hands the email-change page the widget its form verifies under, at the site key the options read", async () => {
    const identity: AuthIdentity = {
      userId: viewer.id,
      email: viewer.email,
      isAdmin: false,
      sessionId: "s1",
      stepUpAt: 1,
      stepUpKind: "email-otp",
    };
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]) });
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "accountEmailChange", guarded: AUTH_VIEW_GUARDS.accountEmailChange });
      return view.ok ? Response.json(view.data.props.turnstile) : view.error;
    }, identity);

    expect(await (await app.request("/page")).json()).toEqual({ siteKey: TURNSTILE_TEST_KEYS.site.pass, action: "auth-email-change" });
  });

  it("builds the node off a consumer's own view when the mount replaced this page", async () => {
    const Own: FC<SigninViewProps> = ({ submitPath }) => <section data-view='consumer'>{submitPath}</section>;
    const options = createFakeAuthWebOptions({ views: { signin: Own } });
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "signin" });
      return view.ok ? new Response(String(await renderToString(view.data.node))) : view.error;
    }, null);

    expect(await (await app.request("/page")).text()).toBe('<section data-view="consumer">/auth/signin</section>');
  });
});

describe("AuthViewChrome", () => {
  async function chromed(chrome: { class?: string; level?: 2 }): Promise<string> {
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, createFakeAuthWebOptions(), { name: "signin" });
      if (!view.ok) return view.error;
      return new Response(String(await renderToString(<SigninView {...view.data.props} {...chrome} />)));
    }, null);
    return (await app.request("/page")).text();
  }

  it("leaves the root and the heading exactly as they are when the host passes neither", async () => {
    const html = await chromed({});
    expect({
      id: attrOf(html, 'data-slot="card"', "id"),
      widths: readClasses(html, 'data-slot="card"').filter((token) => token.startsWith("max-w-")),
    }).toEqual({ id: "auth-signin", widths: ["max-w-md"] });
    expect(elementOf(html, "h1", 'class="text-xl"')).toBe('<h1 class="text-xl">Sign in</h1>');
  });

  it("lets the host's own width win over the view's, and demotes the heading it asked to demote", async () => {
    const html = await chromed({ class: "max-w-none", level: 2 });
    expect(diffClasses(html, await chromed({}), 'data-slot="card"')).toEqual({ added: ["max-w-none"], dropped: ["max-w-md"] });
    expect(elementOf(html, "h2", 'class="text-xl"')).toBe('<h2 class="text-xl">Sign in</h2>');
    expect(elementsOf(html, "h1", 'class="text-xl"')).toEqual([]);
  });
});

describe("the factors page served as an htmx fragment", () => {
  const factorsCase = CASES.find((one) => one.label === "adminUserFactors");

  it("resolves at level 2, under the h1 of the edit page it is swapped into, varying the fragment and the page on both htmx headers", async () => {
    if (factorsCase === undefined) throw new Error("no adminUserFactors case");
    const levels = await Promise.all(
      [{ "HX-Request": "true", "HX-Request-Type": "partial" }, {}].map(async (headers) => {
        const app = guardedApp(
          async (c) => {
            const view = await resolveAuthView(c, factorsCase.options, { name: "adminUserFactors", guarded: AUTH_VIEW_GUARDS.adminUserFactors });
            return view.ok ? Response.json({ level: view.data.props.level ?? null }) : view.error;
          },
          admin,
          "/page/:id",
        );
        const res = await app.request("/page/u2", { headers });
        return { ...((await res.json()) as { level: number | null }), vary: res.headers.get("vary") };
      }),
    );
    expect(levels).toEqual([
      { level: 2, vary: "hx-request, hx-request-type" },
      { level: null, vary: "hx-request, hx-request-type" },
    ]);
  });
});

describe("every view places its heading where the host says", () => {
  const headingsOf = (html: string) => [...html.matchAll(/<(h[1-6])(?=[\s>])/g)].map((heading) => heading[1]);

  async function rendered<Name extends AuthViewName>(one: Case, name: Name, chrome: AuthViewChrome): Promise<string> {
    let html = "";
    const app = guardedApp(
      async (c) => {
        const view = await resolveAuthView(c, one.options, { name, state: one.state ?? {}, guarded: AUTH_VIEW_GUARDS[name] });
        if (!view.ok) return view.error;
        // Cast because `FC` intersects a `children` slot the compiler cannot place on an unresolved
        // `AuthViewProps[Name]`; no view here takes children.
        const View = AUTH_VIEWS[name] as (props: AuthViewProps[Name] & AuthViewChrome) => JSXElement | null;
        html = String(await renderToString(View({ ...view.data.props, ...chrome })));
        return new Response("");
      },
      one.identity ?? null,
      one.pattern ?? "/page",
      [createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie), ...(one.guards ?? [])],
    );
    await app.request(one.path ?? "/page");
    return html;
  }

  for (const one of CASES) {
    it(`opens ${one.label} on an h1 when its host asks for no level`, async () => {
      expect(headingsOf(await rendered(one, one.name, {}))[0]).toBe("h1");
    });

    it(`moves ${one.label}'s heading to the level its host asked for`, async () => {
      const headings = headingsOf(await rendered(one, one.name, { level: 2 }));
      expect({ first: headings[0], h1: headings.filter((heading) => heading === "h1") }).toEqual({ first: "h2", h1: [] });
    });

    it(`renders ${one.label} identically whether the chrome props are absent or undefined`, async () => {
      expect(await rendered(one, one.name, { class: undefined, level: undefined })).toBe(await rendered(one, one.name, {}));
    });
  }
});

describe("the passkey enrollment page's rendered redirect", () => {
  const owing = (seconds: readonly AuthSecondFactorKind[], mandatory: readonly AuthSecondFactorKind[]) =>
    optionsWith({ users: createFakeAuthUserStore([viewer]), sessions: onboardingSessions, factors: createFakeFactorRegistry(seconds, mandatory) });
  const redirectOf = async (options: AuthWebOptions) => {
    const html = await (await loaderApp(loadPasskeyEnroll, options, member, "/page", {}, [signedInJustNow]).request("/page")).text();
    return attrOf(html, `data-scope="${PASSKEY_SCOPE}"`, PASSKEY_REDIRECT_ATTR);
  };

  it("sends a first passkey straight on to generate recovery codes, since the account holds none", async () => {
    expect(await redirectOf(owing(["passkey"], ["passkey"]))).toBe("/account/recovery-codes");
  });

  it("sends it on to recovery codes and not to an optional authenticator app also offered", async () => {
    expect(await redirectOf(owing(["passkey", "totp-app"], ["passkey"]))).toBe("/account/recovery-codes");
  });

  it("sends it on to the authenticator app where that is mandatory too, since every mandatory factor is enrolled in turn", async () => {
    expect(await redirectOf(owing(["passkey", "totp-app"], ["passkey", "totp-app"]))).toBe("/auth/enroll/totp");
  });
});

interface Holding {
  readonly mandatory?: readonly AuthSecondFactorKind[];
  readonly passkey?: boolean;
  readonly remaining?: number;
  readonly storeDown?: boolean;
  readonly onRead?: () => void;
  readonly locked?: readonly AuthFactorKind[];
}

function holdingServices(
  held: readonly AuthFactorKind[],
  { mandatory = [], passkey = false, remaining = 10, storeDown = false, onRead = () => {}, locked = [] }: Holding = {},
): Pick<AuthRequestServices, "factors" | "enrollments"> {
  const rows = held.map((kind) => (locked.includes(kind) ? { kind, lockedAt: 1 } : kind));
  const store = createFakeFactorStore(rows, { down: storeDown, onRead });
  const codes = Object.assign(createFakeRecoveryCodeService(), {
    remaining: async () => {
      onRead();
      return ok(remaining);
    },
  });
  const factors = createFactorRegistry(store, {
    primary: createFakeFactorService("email-otp"),
    second: createFakeSecondFactorOffering(passkey ? ["totp-app", "passkey"] : ["totp-app"], mandatory, codes),
  });
  return { factors, enrollments: store };
}

const unproved: AuthIdentity = { ...member, stepUpAt: null };

const choicesOf = (html: string) =>
  elementsOf(html, "a", 'data-ref="verify-choice"').map((link) => [attrOf(link, "href", "href"), textOf(link, "a", 'data-ref="verify-choice"')]);

describe("the verify page's step-up picker", () => {
  const verifyOf = async (held: readonly AuthFactorKind[], path: string) => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(held) });
    const html = await (await loaderApp(loadVerify, options, unproved).request(path)).text();
    return {
      prompt: textOf(html, "div", 'data-slot="card-description"'),
      action: attrOf(html, "action", "action"),
      field: attrOf(html, 'name="code"', "data-slot"),
      choices: choicesOf(html),
    };
  };

  it("offers every other confirmed second factor by a link that keeps the return-to, and posts the one it asks for", async () => {
    expect(await verifyOf(["totp-app", "recovery-code"], "/page?next=%2Fapp")).toEqual({
      prompt: "Enter the current code from your authenticator app.",
      action: "/auth/verify?next=%2Fapp&amp;factor=totp-app",
      field: "otp-input",
      choices: [["/auth/verify?next=%2Fapp&amp;factor=recovery-code", "Use a recovery code instead"]],
    });
  });

  it("switches to the factor the query names when the account holds it, asking for it in a free-text field", async () => {
    expect(await verifyOf(["totp-app", "recovery-code"], "/page?next=%2Fapp&factor=recovery-code")).toEqual({
      prompt: "Enter one of your recovery codes.",
      action: "/auth/verify?next=%2Fapp&amp;factor=recovery-code",
      field: "input",
      choices: [["/auth/verify?next=%2Fapp&amp;factor=totp-app", "Use your authenticator app instead"]],
    });
  });

  for (const forged of ["passkey", "email-otp", "recovery-code", "nonsense", ""]) {
    it(`falls back to the first held factor for a query naming ${forged === "" ? "nothing" : `"${forged}"`}, which this account cannot step up with`, async () => {
      const page = await verifyOf(["totp-app"], `/page?factor=${forged}`);
      expect({ prompt: page.prompt, action: page.action }).toEqual({
        prompt: "Enter the current code from your authenticator app.",
        action: "/auth/verify?factor=totp-app",
      });
    });
  }

  it("offers no picker to an account holding a single second factor", async () => {
    expect((await verifyOf(["totp-app"], "/page")).choices).toEqual([]);
  });
});

describe("the verify page's step-up picker over a locked authenticator app", () => {
  const verifyOf = async (held: readonly AuthFactorKind[], path: string, locked: readonly AuthFactorKind[] = ["totp-app"]) => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(held, { passkey: true, locked }) });
    const res = await loaderApp(loadVerify, options, unproved).request(path);
    const html = await res.text();
    return {
      status: res.status,
      prompt: textOf(html, "div", 'data-slot="card-description"'),
      action: attrOf(html, "action", "action"),
      field: attrOf(html, 'name="code"', "data-slot"),
      ceremony: attrOf(html, `data-scope="${PASSKEY_SCOPE}"`, "data-scope"),
      notice: textOf(html, "div", 'data-slot="alert-description"'),
      choices: choicesOf(html),
    };
  };

  it("passes over the locked app for the passkey also held, saying nothing of the lock", async () => {
    expect(await verifyOf(["totp-app", "passkey", "recovery-code"], "/page?next=%2Fapp")).toEqual({
      status: 200,
      prompt: "Confirm with the passkey saved on this device.",
      action: "",
      field: "",
      ceremony: PASSKEY_SCOPE,
      notice: "",
      choices: [
        ["/auth/verify?next=%2Fapp&amp;factor=totp-app", "Use your authenticator app instead"],
        ["/auth/verify?next=%2Fapp&amp;factor=recovery-code", "Use a recovery code instead"],
      ],
    });
  });

  it("passes over the locked app for the passkey where the account holds no recovery codes", async () => {
    const page = await verifyOf(["totp-app", "passkey"], "/page");
    expect({ ceremony: page.ceremony, field: page.field, notice: page.notice }).toEqual({ ceremony: PASSKEY_SCOPE, field: "", notice: "" });
  });

  it("presents the locked app the query names, saying on the GET that it is locked, beside the other choices", async () => {
    expect(await verifyOf(["totp-app", "passkey", "recovery-code"], "/page?factor=totp-app")).toEqual({
      status: 200,
      prompt: "Enter the current code from your authenticator app.",
      action: "/auth/verify?factor=totp-app",
      field: "otp-input",
      ceremony: "",
      notice: AUTH_FACTOR_LOCKED_NOTICE,
      choices: [
        ["/auth/verify?factor=passkey", "Use a passkey instead"],
        ["/auth/verify?factor=recovery-code", "Use a recovery code instead"],
      ],
    });
  });

  it("presents a locked app held as the only second factor, never passing it over for recovery codes, and offers them as the choice", async () => {
    expect(await verifyOf(["totp-app", "recovery-code"], "/page")).toEqual({
      status: 200,
      prompt: "Enter the current code from your authenticator app.",
      action: "/auth/verify?factor=totp-app",
      field: "otp-input",
      ceremony: "",
      notice: AUTH_FACTOR_LOCKED_NOTICE,
      choices: [["/auth/verify?factor=recovery-code", "Use a recovery code instead"]],
    });
  });

  it("presents the app first in offer order, with no notice, where nothing is locked", async () => {
    const page = await verifyOf(["totp-app", "passkey", "recovery-code"], "/page", []);
    expect({ action: page.action, field: page.field, notice: page.notice }).toEqual({
      action: "/auth/verify?factor=totp-app",
      field: "otp-input",
      notice: "",
    });
  });
});

describe("the verify page's lock read", () => {
  const counted = (held: ReturnType<typeof holdingServices>, answer?: () => Promise<Result<never, AuthStoreError>>) => {
    let listed = 0;
    const listByUser: typeof held.enrollments.listByUser = async (userId) => {
      listed += 1;
      return answer === undefined ? held.enrollments.listByUser(userId) : answer();
    };
    return { services: { ...held, enrollments: { ...held.enrollments, listByUser } }, listed: () => listed };
  };

  it("reads no factor rows for a step-up by emailed code alone, which no row can lock", async () => {
    const { services, listed } = counted(holdingServices([]));
    const res = await loaderApp(loadVerify, optionsWith({ users: createFakeAuthUserStore([viewer]), ...services }), unproved).request("/page");
    expect({ status: res.status, listed: listed() }).toEqual({ status: 200, listed: 0 });
  });

  it("answers 503 when the factor rows behind a second-factor step-up cannot be read", async () => {
    const down = async () => err(new AuthStoreError("unavailable", "test"));
    const { services, listed } = counted(holdingServices(["totp-app", "recovery-code"]), down);
    const res = await loaderApp(loadVerify, optionsWith({ users: createFakeAuthUserStore([viewer]), ...services }), unproved).request("/page");
    expect({ status: res.status, listed: listed() }).toEqual({ status: 503, listed: 1 });
  });
});

describe("the verify page's recovery-standing lookup", () => {
  const verifyReading = async (held: readonly AuthFactorKind[], holding: Holding) => {
    let reads = 0;
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(held, { ...holding, onRead: () => (reads += 1) }) });
    const html = await (await loaderApp(loadVerify, options, unproved).request("/page?next=%2Fapp")).text();
    return { html, reads };
  };

  it("reads only the demand's own resolution and its factor rows' locks for an authenticator-app step-up, which renders no passkey ceremony", async () => {
    const { html, reads } = await verifyReading(["totp-app"], {});
    expect({ prompt: textOf(html, "div", 'data-slot="card-description"'), reads }).toEqual({
      prompt: "Enter the current code from your authenticator app.",
      reads: 2,
    });
  });

  const passkeyCases: readonly { label: string; held: readonly AuthFactorKind[]; remaining?: number; expected: string; reads: number }[] = [
    {
      label: "sends a passkey step-up by a holder who never confirmed codes on to generate them, return-to kept, counting no codes",
      held: ["passkey"],
      expected: "/account/recovery-codes?next=%2Fapp",
      reads: 2,
    },
    {
      label: "sends a passkey step-up by a holder with codes to spare on to the return-to, counting their codes",
      held: ["passkey", "recovery-code"],
      remaining: 2,
      expected: "/app",
      reads: 3,
    },
  ];

  for (const { label, held, remaining, expected, reads: expectedReads } of passkeyCases) {
    it(label, async () => {
      const { html, reads } = await verifyReading(held, { passkey: true, ...(remaining === undefined ? {} : { remaining }) });
      expect({ redirect: attrOf(html, `data-scope="${PASSKEY_SCOPE}"`, PASSKEY_REDIRECT_ATTR), reads }).toEqual({
        redirect: expected,
        reads: expectedReads,
      });
    });
  }
});

describe("the verify page's resend control after a `?resent` stamp", () => {
  const NOW = 10_000_000;
  const WINDOW_MS = 45_000;
  const ASKED = "If another code was due, it is on its way — check your inbox.";

  function signinWith(reissueAfterMs: number | null): AuthWebOptions {
    const primary = { ...createFakeFactorService("email-otp"), reissueAfterMs };
    const services = createFakeAuthServices({ factors: createFactorRegistry(createFakeFactorStore([]), { primary }) });
    return createFakeAuthWebOptions({ resolveServices: () => services, now: () => NOW });
  }

  async function resendControl(query: string, reissueAfterMs: number | null = WINDOW_MS) {
    const html = await (await loaderApp(loadVerify, signinWith(reissueAfterMs), null).request(`/page${query}`)).text();
    return { notice: textOf(html, "div", 'data-slot="alert-description"'), disabled: attrsOf(html, 'data-ref="verify-resend"')["disabled"] };
  }

  const STAMPS = [
    {
      label: "holds the control inside the window and names the wait still left",
      query: `?resent=${NOW - 15_000}`,
      expected: { notice: `${ASKED} You can ask again in 30 seconds.`, disabled: "" },
    },
    {
      label: "re-opens the control once the window has fully elapsed",
      query: `?resent=${NOW - WINDOW_MS}`,
      expected: { notice: ASKED, disabled: undefined },
    },
    { label: "re-opens the control long after the window", query: `?resent=${NOW - 3_600_000}`, expected: { notice: ASKED, disabled: undefined } },
    {
      label: "reads a stamp dated into the future as now, holding the control for one whole window",
      query: `?resent=${NOW + 3_600_000}`,
      expected: { notice: `${ASKED} You can ask again in 45 seconds.`, disabled: "" },
    },
    {
      label: "shows the notice with the control live for an unparseable stamp",
      query: "?resent=soon",
      expected: { notice: ASKED, disabled: undefined },
    },
    // A negative number, which the digits-only stamp refuses rather than reading as long ago.
    { label: "shows the notice with the control live for a signed stamp", query: "?resent=-5", expected: { notice: ASKED, disabled: undefined } },
    { label: "shows the notice with the control live for a bare `?resent`", query: "?resent", expected: { notice: ASKED, disabled: undefined } },
    { label: "says nothing and leaves the control live with no `?resent` at all", query: "", expected: { notice: "", disabled: undefined } },
  ] as const;

  for (const { label, query, expected } of STAMPS) {
    it(label, async () => {
      expect(await resendControl(query)).toEqual(expected);
    });
  }

  it("leaves the control live inside what would be a window when the factor enforces no reissue wait", async () => {
    expect(await resendControl(`?resent=${NOW - 1_000}`, null)).toEqual({ notice: ASKED, disabled: undefined });
  });
});

describe("the verify page for a session holding no second factor", () => {
  async function mailingOptions() {
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const state: OtpStateStore = {
      issue: async () => ok({ status: "issued" as const }),
      countAttempt: async () => ok({ state: null, lockStarted: false, lockedAt: null }),
      read: async () => ok(null),
      discard: async () => ok(),
      clear: async () => ok(null),
      unlock: async () => ok(false),
    };
    const keys = await importAuthKeyRing(["17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162"]);
    const nonces = { markConsumed: async () => ok(true) };
    const notifier = { send: async (message: AuthMessage) => (sent.push(message), ok()) };
    const emailOtp = createEmailOtpFactor({
      keys,
      state,
      nonces,
      notifier,
      address: () => ok(viewer.email),
      defer: (work) => void deferred.push(work),
      unlockUrl: (token) => token,
    });
    const users = createFakeAuthUserStore([viewer]);
    const factors = createFactorRegistry(createFakeFactorStore([]), { primary: emailOtp });
    const signin = createSigninFlow({ keys, users, state, factors, defer: (work) => void deferred.push(work) });
    return { options: optionsWith({ users, factors, signin }), sent, deferred };
  }

  const NO_CODE = { prompt: "Send yourself a code by email, then enter it here.", button: "Send a code", resends: true };
  const SITES = [{ "Sec-Fetch-Site": "same-origin" }, { "Sec-Fetch-Site": "none" }, { "Sec-Fetch-Site": "cross-site" }, {}];

  async function arrive(identity: AuthIdentity, path = "/page?next=%2Fapp") {
    const { options, sent, deferred } = await mailingOptions();
    const app = loaderApp(loadVerify, options, identity);
    const pages = [];
    for (const headers of SITES) {
      const html = await (await app.request(path, { headers })).text();
      pages.push({
        prompt: textOf(html, "div", 'data-slot="card-description"'),
        button: textOf(html, "button", 'data-ref="verify-resend"'),
        resends: tagOf(html, 'action="/auth/verify/resend?next=%2Fapp"') !== "",
      });
    }
    await Promise.all(deferred);
    return { mailed: sent.length, pages };
  }

  it("mails nothing to a stale arrival, whatever `Sec-Fetch-Site` says, and offers to send a code", async () => {
    expect(await arrive(unproved)).toEqual({ mailed: 0, pages: SITES.map(() => NO_CODE) });
  });

  it("mails nothing to a fresh arrival either, and offers to send a code", async () => {
    expect(await arrive({ ...member, stepUpAt: Date.now() - 1_000 })).toEqual({ mailed: 0, pages: SITES.map(() => NO_CODE) });
  });

  it("asks for the emailed code once the visitor is back from the resend action", async () => {
    const { pages } = await arrive(unproved, `/page?next=%2Fapp&${AUTH_RESENT_PARAM}=1`);
    expect(pages[0]).toEqual({ prompt: "Enter the code we emailed you.", button: "Send another code", resends: true });
  });

  it("mails nothing when the page re-renders a refused code, so the code being typed stays the live one", async () => {
    const { options, sent, deferred } = await mailingOptions();
    const app = guardedApp((c) => loadVerify(c as never, options, { error: "That did not match.", status: 422 }), unproved, "/page");
    mapHandler(app, "POST", "/page", (c) => loadVerify(c as never, options, { error: "That did not match.", status: 422 }));
    await app.request("/page", { method: "POST" });
    await Promise.all(deferred);
    expect(sent).toEqual([]);
  });
});

describe("the verify page for an owed enrollment beside a confirmed second factor", () => {
  const owing = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["recovery-code"], { mandatory: ["totp-app"] }) });

  const verifyMarked = async (stepUpAt: number | null) => {
    const guard = resolveAuth({
      services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([viewer]) }),
      stepUpMaxAgeMs: 30_000,
    });
    const res = await guardedApp((c) => loadVerify(c as never, owing), { ...member, stepUpAt }, "/page", [guard]).request("/page");
    return { status: res.status, location: res.headers.get("location"), prompt: textOf(await res.text(), "div", 'data-slot="card-description"') };
  };
  const asksForCode = { status: 200, location: null, prompt: "Enter one of your recovery codes." };

  it("asks a session that has not proved the held factor for it, rather than sending it to enroll on email alone", async () => {
    expect(await verifyMarked(null)).toEqual(asksForCode);
  });

  it("asks again for a mark older than the guard's window, as the enroll page's guard does", async () => {
    expect(await verifyMarked(Date.now() - 60_000)).toEqual(asksForCode);
  });

  it("asks again for a mark dated into the future", async () => {
    expect(await verifyMarked(Date.now() + 3_600_000)).toEqual(asksForCode);
  });

  it("sends a session whose mark holds on to the enrollment it still owes", async () => {
    expect(await verifyMarked(Date.now() - 5_000)).toEqual({ status: 303, location: "/auth/enroll/totp", prompt: "" });
  });

  it("navigates an htmx request on to the enrollment it still owes with HX-Redirect, and a plain one with 303", async () => {
    const guard = resolveAuth({
      services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([viewer]) }),
      stepUpMaxAgeMs: 30_000,
    });
    const app = guardedApp((c) => loadVerify(c as never, owing), { ...member, stepUpAt: Date.now() - 5_000 }, "/page", [guard]);
    const answers = await Promise.all(
      [{ "HX-Request": "true" }, {}].map(async (headers) => {
        const res = await app.request("/page", { headers });
        return { status: res.status, location: res.headers.get("location"), redirect: res.headers.get("hx-redirect") };
      }),
    );
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/enroll/totp" },
      { status: 303, location: "/auth/enroll/totp", redirect: null },
    ]);
  });

  it("asks for the held factor whatever the mark when no guard established the window to measure it by", async () => {
    const res = await loaderApp(loadVerify, owing, member).request("/page");
    expect({ status: res.status, prompt: textOf(await res.text(), "div", 'data-slot="card-description"') }).toEqual({
      status: 200,
      prompt: "Enter one of your recovery codes.",
    });
  });
});

describe("the account passkey enrollment page's step-up check", () => {
  const NOW = 10_000_000;
  const WINDOW_MS = 60_000;
  const TO_VERIFY = { status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys%2Fnew" };
  const RENDERED = { status: 200, location: null };

  const holding = (held: readonly AuthFactorKind[]) =>
    optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(held, { passkey: true }) });

  function enrollApp(options: AuthWebOptions, stepUpAt: number | null, guarded = true): Forge {
    const guard = requireFreshStepUp({ stepUpPath: "/auth/verify", freshStepUpMaxAgeMs: WINDOW_MS, now: () => NOW });
    return guardedApp((c) => loadAccountPasskeyEnroll(c as never, options), { ...member, stepUpAt }, "/page", guarded ? [guard] : []);
  }

  const answerOf = async (app: Forge) => {
    const res = await app.request("/page");
    return { status: res.status, location: res.headers.get("location") };
  };

  const STEP_UP_HELD = ["totp-app", "recovery-code"] as const;

  const MARKS = [
    { label: "sends a stale step-up to verify, returning here", held: STEP_UP_HELD, stepUpAt: NOW - WINDOW_MS, expected: TO_VERIFY },
    { label: "sends a session that never stepped up to verify", held: STEP_UP_HELD, stepUpAt: null, expected: TO_VERIFY },
    { label: "sends a mark dated into the future to verify", held: STEP_UP_HELD, stepUpAt: NOW + 1, expected: TO_VERIFY },
    { label: "renders for a step-up inside the window", held: STEP_UP_HELD, stepUpAt: NOW - WINDOW_MS + 1, expected: RENDERED },
    {
      label: "sends a stale single-factor session to verify, as the guard on the ceremony would",
      held: [],
      stepUpAt: NOW - WINDOW_MS,
      expected: TO_VERIFY,
    },
    { label: "renders for a single-factor step-up inside the window", held: [], stepUpAt: NOW - WINDOW_MS + 1, expected: RENDERED },
  ] as const;

  for (const { label, held, stepUpAt, expected } of MARKS) {
    it(label, async () => {
      expect(await answerOf(enrollApp(holding(held), stepUpAt))).toEqual(expected);
    });
  }

  it("sends even a just-made step-up to verify when no guard established the window, as its ceremony refuses one", async () => {
    expect(await answerOf(enrollApp(holding(STEP_UP_HELD), NOW, false))).toEqual(TO_VERIFY);
  });

  it("carries the return-to under the parameter the mount renamed it to", async () => {
    const services = createFakeAuthServices({ users: createFakeAuthUserStore([viewer]), ...holdingServices(STEP_UP_HELD, { passkey: true }) });
    const options = createFakeAuthWebOptions({ resolveServices: () => services, returnParam: "back" });
    expect(await answerOf(enrollApp(options, null))).toEqual({ status: 303, location: "/auth/verify?back=%2Faccount%2Fpasskeys%2Fnew" });
  });

  it("navigates an htmx request to verify with HX-Redirect", async () => {
    const res = await enrollApp(holding(STEP_UP_HELD), null).request("/page", { headers: { "HX-Request": "true" } });
    expect({ status: res.status, redirect: res.headers.get("hx-redirect") }).toEqual({
      status: 204,
      redirect: "/auth/verify?next=%2Faccount%2Fpasskeys%2Fnew",
    });
  });

  it("judges the mark alone, so a fresh one is not sent to verify while the factor demand cannot be read, and the page answers 503", async () => {
    const held = holdingServices(STEP_UP_HELD, { passkey: true });
    const down = { ...held.factors, resolve: async () => err(new Error("store down") as never) };
    expect(await answerOf(enrollApp(optionsWith({ users: createFakeAuthUserStore([viewer]), ...held, factors: down }), NOW))).toEqual({
      status: 503,
      location: null,
    });
  });

  const contractOf = async (held: readonly AuthFactorKind[]) => {
    const html = await (await enrollApp(holding(held), NOW).request("/page")).text();
    const scope = `data-scope="${PASSKEY_SCOPE}"`;
    return [
      attrOf(html, scope, PASSKEY_OPTIONS_PATH_ATTR),
      attrOf(html, scope, PASSKEY_VERIFY_PATH_ATTR),
      attrOf(html, scope, PASSKEY_REDIRECT_ATTR),
    ];
  };

  it("runs its ceremony on the account endpoints and renders a return to the passkey list once codes are in hand", async () => {
    expect(await contractOf(STEP_UP_HELD)).toEqual(["/account/passkeys/register/begin", "/account/passkeys/register/finish", "/account/passkeys"]);
  });

  it("renders a first recoverable passkey's redirect on to generate recovery codes", async () => {
    expect((await contractOf([]))[2]).toBe("/account/recovery-codes");
  });
});

describe("the passkey list's enrollment links", () => {
  it("point both the header action and the empty state at the account enrollment page, which a settled visitor can reach", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore([]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const html = await (await loaderApp(loadPasskeyList, options, admin).request("/page")).text();
    expect([attrOf(html, 'data-ref="passkey-enroll"', "href"), attrOf(html, 'data-ref="passkey-enroll-empty"', "href")]).toEqual([
      "/account/passkeys/new",
      "/account/passkeys/new",
    ]);
  });
});

describe("the passkey backup prompt", () => {
  it("is left off the one-passkey page, which shows a single row whatever the visitor holds", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = guardedApp(
      async (c) => {
        const view = await resolveAuthView(c, options, { name: "accountPasskey", guarded: AUTH_VIEW_GUARDS.accountPasskey });
        return view.ok ? Response.json(view.data.props.backupPrompt) : view.error;
      },
      member,
      "/page/:id",
    );
    expect(await (await app.request("/page/c1")).json()).toBe(false);
  });
});

describe("authAfterStepUpTarget", () => {
  const targetOf = async (held: ReturnType<typeof holdingServices>, verified: AuthFactorKind) => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...held });
    const app = guardedApp(async (c) => targetResponse(await authAfterStepUpTarget(c, options, member, verified, "/otherwise")), member);
    return (await app.request("/page?next=%2Fapp")).text();
  };

  const cases: readonly { label: string; held: ReturnType<typeof holdingServices>; verified: AuthFactorKind; expected: string }[] = [
    {
      label: "lands a step-up by recovery code on the repair page, ahead of any enrollment owed",
      held: holdingServices(["totp-app", "recovery-code"], { mandatory: ["totp-app", "passkey"], passkey: true, remaining: 4 }),
      verified: "recovery-code",
      expected: "/account/factors?recovered=1",
    },
    {
      label: "leaves a holder of the mandatory app on their page, owing no enrollment of the optional passkey",
      held: holdingServices(["totp-app", "recovery-code"], { mandatory: ["totp-app"], passkey: true, remaining: 4 }),
      verified: "totp-app",
      expected: "/otherwise",
    },
    {
      label: "sends a holder of an authenticator who never confirmed codes to generate them, return-to kept",
      held: holdingServices(["totp-app"]),
      verified: "totp-app",
      expected: "/account/recovery-codes?next=%2Fapp",
    },
    {
      label: "sends a holder whose every code is spent to generate a new set",
      held: holdingServices(["totp-app", "recovery-code"], { remaining: 0 }),
      verified: "totp-app",
      expected: "/account/recovery-codes?next=%2Fapp",
    },
    {
      label: "leaves a holder with codes to spare on the page they were going to",
      held: holdingServices(["totp-app", "recovery-code"], { remaining: 1 }),
      verified: "totp-app",
      expected: "/otherwise",
    },
  ];

  for (const { label, held, verified, expected } of cases) {
    it(label, async () => {
      expect(await targetOf(held, verified)).toBe(expected);
    });
  }

  it("answers 503 when the store cannot say where they stand, never the page they were going to", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["totp-app"], { storeDown: true }) });
    expect(await statusTo((c) => authAfterStepUpTarget(c, options, member, "totp-app", "/otherwise"))).toBe(503);
  });

  it("keeps an onward page that already carries its return-to as it is, rather than wrapping the page around itself", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["totp-app"]) });
    const otherwise = "/account/recovery-codes?next=%2Fsettings";
    const app = guardedApp(async (c) => targetResponse(await authAfterStepUpTarget(c, options, member, "totp-app", otherwise)), member);
    expect(await (await app.request("/page?next=%2Fapp")).text()).toBe(otherwise);
  });
});

describe("the recovery-code resolvers", () => {
  it("keeps a mandatory passkey's removal disabled however many recovery codes stand beside it", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
      ...holdingServices(["passkey", "recovery-code"], { passkey: true, mandatory: ["passkey"] }),
    });
    expect(await mandatoryOn("accountPasskeys", options)).toBe(true);
  });

  it("lists an implicit factor on the factors panel as always on, and an explicit one without a row as not set up", async () => {
    const options = optionsWith({ ...holdingServices([]), credentials: createFakeAuthCredentialStore([]) });
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "accountFactors", guarded: AUTH_VIEW_GUARDS.accountFactors });
      return view.ok ? Response.json(view.data.props.factors) : view.error;
    }, member);
    expect(await (await app.request("/page")).json()).toEqual([
      { kind: "email-otp", state: "always", at: null },
      { kind: "totp-app", state: "none", at: null },
      { kind: "recovery-code", state: "none", at: null },
    ]);
  });

  it("tells a visitor back from a recovery code how many codes they have left", async () => {
    const options = optionsWith({ ...holdingServices(["totp-app", "recovery-code"], { remaining: 3 }) });
    const html = await (await loaderApp(loadAccountFactors, options, member).request("/page?recovered=1")).text();
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe(
      "You have 3 unused codes left. If your authenticator app or passkey no longer works, add a new one below before you remove the old one, then generate a new set of codes.",
    );
  });

  it("says nothing about recovery on a factors page reached any other way", async () => {
    const options = optionsWith({ ...holdingServices(["totp-app", "recovery-code"], { remaining: 3 }) });
    const html = await (await loaderApp(loadAccountFactors, options, member).request("/page")).text();
    expect(tagOf(html, 'data-ref="factors-recovered"')).toBe("");
  });

  it("offers an administrator the reset of someone else's factors, posted with a token minted for that account's reset path", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([...roster, viewer]), ...holdingServices(["totp-app"]) });
    const html = await (await loaderApp(loadAdminUserFactors, options, admin, "/page/:id").request("/page/u2")).text();
    const form = elementOf(html, "form", 'action="/admin/users/u2/factors/reset"');
    expect(attrOf(form, 'name="_csrf"', "value")).toBe("csrf-for:/admin/users/u2/factors/reset");
  });

  it("offers an administrator the lock clearing of someone else's factors, on its own path and token beside the reset", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([...roster, viewer]), ...holdingServices(["totp-app"]) });
    const html = await (await loaderApp(loadAdminUserFactors, options, admin, "/page/:id").request("/page/u2")).text();
    const form = elementOf(html, "form", 'action="/admin/users/u2/factors/unlock"');
    expect({ token: attrOf(form, 'name="_csrf"', "value"), button: tagOf(form, 'data-ref="factors-clear-locks"') !== "" }).toEqual({
      token: "csrf-for:/admin/users/u2/factors/unlock",
      button: true,
    });
  });

  it("titles an administrator's view of someone else's factors by the same word the holder's own page uses", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([...roster, viewer]), ...holdingServices(["totp-app"]) });
    const html = await (await loaderApp(loadAdminUserFactors, options, admin, "/page/:id").request("/page/u2")).text();
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toBe("Factors");
  });

  it("offers neither the reset nor the lock clearing on an administrator's own factors", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([...roster, viewer]), ...holdingServices(["totp-app"]) });
    const html = await (await loaderApp(loadAdminUserFactors, options, admin, "/page/:id").request("/page/u9")).text();
    expect(elementsOf(html, "form", 'action="/admin/users/u9/factors/reset"')).toEqual([]);
    expect(tagOf(html, 'data-ref="factors-reset"')).toBe("");
    expect(elementsOf(html, "form", 'action="/admin/users/u9/factors/unlock"')).toEqual([]);
    expect(tagOf(html, 'data-ref="factors-clear-locks"')).toBe("");
  });

  it("counts the confirmed set's unused codes on the codes page, and posts each form on its own path and token", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["totp-app", "recovery-code"], { remaining: 3 }) });
    const html = await (
      await loaderApp(loadRecoveryCodes, options, member, "/page", { issuedCodes: ["AAAA-BBBB"] }).request("/page?next=%2Fapp")
    ).text();
    const tokenOf = (action: string) => attrOf(elementOf(html, "form", `action="${action}"`), 'name="_csrf"', "value");
    expect({
      standing: textOf(html, "span", 'data-ref="recovery-remaining"'),
      generate: tokenOf("/account/recovery-codes?next=%2Fapp"),
      confirm: tokenOf("/account/recovery-codes/confirm?next=%2Fapp"),
    }).toEqual({
      standing: "You have 3 unused recovery codes left.",
      generate: "csrf-for:/account/recovery-codes",
      confirm: "csrf-for:/account/recovery-codes/confirm",
    });
  });

  it("reports no codes for an account whose set was never confirmed, whatever a staged set holds", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["totp-app"], { remaining: 7 }) });
    const html = await (await loaderApp(loadRecoveryCodes, options, member).request("/page")).text();
    expect(textOf(html, "span", 'data-ref="recovery-remaining"')).toBe("You have no recovery codes yet.");
  });
});

describe("the factors panel's enrollment rows", () => {
  it("lists a begun enrollment that was never confirmed as pending since it began", async () => {
    const store = createFakeFactorStore([{ kind: "totp-app", confirmedAt: null, createdAt: 42 }]);
    const factors = createFakeFactorRegistry(["totp-app"], [], store);
    const options = optionsWith({ factors, enrollments: store, credentials: createFakeAuthCredentialStore([]) });
    const app = guardedApp(async (c) => {
      const view = await resolveAuthView(c, options, { name: "accountFactors", guarded: AUTH_VIEW_GUARDS.accountFactors });
      return view.ok ? Response.json(view.data.props.factors) : view.error;
    }, member);
    expect(await (await app.request("/page")).json()).toEqual([
      { kind: "email-otp", state: "always", at: null },
      { kind: "totp-app", state: "pending", at: 42 },
      { kind: "recovery-code", state: "none", at: null },
    ]);
  });

  it("answers 503 when the enrollment rows cannot be read", async () => {
    const options = optionsWith({ ...holdingServices(["totp-app"], { storeDown: true }), credentials: createFakeAuthCredentialStore([]) });
    expect((await loaderApp(loadAccountFactors, options, member).request("/page")).status).toBe(503);
  });
});

const STORED_USER = "018f0000-0000-7000-8000-000000000009";
const FACTORS_READ = "SELECT * FROM auth_factors WHERE user_id = ? ORDER BY id";
const CONFIRMED_KINDS_READ =
  "SELECT kind FROM auth_factors WHERE user_id = ? AND kind IN (SELECT value FROM json_each(?)) AND confirmed_at IS NOT NULL";
const CREDENTIALS_READ = "SELECT * FROM auth_credentials WHERE user_id = ? ORDER BY id";

interface Stored {
  readonly offered?: readonly ("passkey" | "totp-app")[];
  readonly refuseListing?: boolean;
}

function storedOptions(held: readonly FakeAuthFactor[], { offered = ["totp-app"], refuseListing = false }: Stored = {}) {
  const db = createFakeAuthD1([{ id: STORED_USER, email: "grace@example.com", factors: held }]);
  const client = createD1Client(db as never);
  const enrollments = createFactorStore(client);
  const listing = <kind extends AuthSecondFactorKind | "recovery-code">(kind: kind): EnrollableFactorService<kind> =>
    refuseListing
      ? {
          ...createFakeFactorService(kind),
          listEnrollments: () => {
            throw new Error(`listEnrollments consulted for "${kind}"`);
          },
        }
      : {
          ...createFakeFactorService(kind),
          listEnrollments: async (userId: string) => {
            const listed = await enrollments.listByUser(userId);
            return listed.ok ? ok(listed.data.filter((factor) => factor.kind === kind)) : listed;
          },
        };
  const codes = Object.assign(listing("recovery-code"), { remaining: async () => ok(4) });
  const factors = createFactorRegistry(enrollments, {
    primary: createFakeFactorService("email-otp"),
    second: createFakeSecondFactorOffering(offered.map(listing), [], codes),
  });
  const options = optionsWith({ factors, enrollments, credentials: createCredentialStore(client) });
  return { options, statements: () => db.calls.map((call) => squashSql(call.sql)).toSorted() };
}

const stored: AuthIdentity = { ...member, userId: STORED_USER };

describe("the factor resolvers over the real stores — the statements one page issues", () => {
  const HOLDS_CODES: readonly FakeAuthFactor[] = [{ kind: "totp-app" }, { kind: "recovery-code" }];

  for (const path of ["/page", "/page?recovered=1"]) {
    it(`reads the factor rows once beside the passkeys for the panel at \`${path}\``, async () => {
      const { options, statements } = storedOptions(HOLDS_CODES);
      const res = await loaderApp(loadAccountFactors, options, stored).request(path);
      expect({ status: res.status, statements: statements() }).toEqual({ status: 200, statements: [CREDENTIALS_READ, FACTORS_READ] });
    });
  }

  it("tells a visitor back from a recovery code their count from that same read", async () => {
    const { options } = storedOptions(HOLDS_CODES);
    const html = await (await loaderApp(loadAccountFactors, options, stored).request("/page?recovered=1")).text();
    expect(textOf(html, "div", 'data-slot="alert-description"')).toBe(
      "You have 4 unused codes left. If your authenticator app or passkey no longer works, add a new one below before you remove the old one, then generate a new set of codes.",
    );
  });

  it("reads the passkeys alone for the passkey page, and the factor rows alone for the authenticator-app page", async () => {
    const passkey = storedOptions(HOLDS_CODES, { offered: ["totp-app", "passkey"] });
    const totp = storedOptions(HOLDS_CODES, { offered: ["totp-app", "passkey"] });
    const statuses = [
      (await loaderApp(loadPasskeyList, passkey.options, stored).request("/page")).status,
      (await loaderApp(loadTotpEnroll, totp.options, stored).request("/page")).status,
    ];
    expect({ statuses, passkey: passkey.statements(), totp: totp.statements() }).toEqual({
      statuses: [200, 200],
      passkey: [CREDENTIALS_READ],
      totp: [FACTORS_READ],
    });
  });

  it("reads the factor rows once for the recovery-codes page", async () => {
    const { options, statements } = storedOptions(HOLDS_CODES);
    const html = await (await loaderApp(loadRecoveryCodes, options, stored).request("/page")).text();
    expect({ standing: textOf(html, "span", 'data-ref="recovery-remaining"'), statements: statements() }).toEqual({
      standing: "You have 4 unused recovery codes left.",
      statements: [FACTORS_READ],
    });
  });

  const targetOf = async (options: AuthWebOptions, target: (c: AppContext) => Promise<Result<string, Response>>) => {
    const app = guardedApp(async (c) => targetResponse(await target(c)), stored);
    return (await app.request("/page")).text();
  };

  it("judges the post-enrollment target from the registry's one resolution", async () => {
    const { options, statements } = storedOptions([]);
    const target = await targetOf(options, (c) => authAfterEnrollTarget(c, options, stored, "totp-app", "/otherwise"));
    expect({ target, statements: statements() }).toEqual({ target: "/account/recovery-codes", statements: [CONFIRMED_KINDS_READ] });
  });

  it("judges the post-step-up target from the registry's one resolution", async () => {
    const { options, statements } = storedOptions(HOLDS_CODES);
    const target = await targetOf(options, (c) => authAfterStepUpTarget(c, options, stored, "totp-app", "/otherwise"));
    expect({ target, statements: statements() }).toEqual({ target: "/otherwise", statements: [CONFIRMED_KINDS_READ] });
  });

  it("ignores a leftover row of a kind no longer offered, in the standing and on the panel", async () => {
    const { options } = storedOptions([{ kind: "passkey" }, { kind: "recovery-code" }]);
    const app = guardedApp(async (c) => {
      const standing = await resolveRecoveryStanding(await authServices(c, options), STORED_USER);
      const view = await resolveAuthView(c, options, { name: "accountFactors", guarded: AUTH_VIEW_GUARDS.accountFactors });
      return Response.json({ standing, factors: view.ok ? view.data.props.factors : null });
    }, stored);
    expect(await (await app.request("/page")).json()).toEqual({
      standing: { recoverable: false, confirmed: true, remaining: 4 },
      factors: [
        { kind: "email-otp", state: "always", at: null },
        { kind: "totp-app", state: "none", at: null },
        { kind: "recovery-code", state: "enrolled", at: 1 },
      ],
    });
  });

  it("never consults a factor's own `listEnrollments` on any of these pages", async () => {
    const { options } = storedOptions([{ kind: "passkey" }, ...HOLDS_CODES], { offered: ["totp-app", "passkey"], refuseListing: true });
    const statuses = await Promise.all(
      [
        loaderApp(loadAccountFactors, options, stored).request("/page?recovered=1"),
        loaderApp(loadRecoveryCodes, options, stored).request("/page"),
        loaderApp(loadPasskeyList, options, stored).request("/page"),
        loaderApp(loadTotpEnroll, options, stored).request("/page"),
      ].map(async (pending) => (await pending).status),
    );
    const target = await targetOf(options, (c) => authAfterEnrollTarget(c, options, stored, "passkey", "/otherwise"));
    expect({ statuses, target }).toEqual({ statuses: [200, 200, 200, 200], target: "/otherwise" });
  });
});

interface Laying {
  readonly seconds?: readonly ("totp-app" | "passkey")[];
  readonly mandatory?: readonly AuthSecondFactorKind[];
  readonly remaining?: number | "down";
  readonly storeDown?: boolean;
  readonly credentialsDown?: boolean;
}

function laidOut(
  rows: Parameters<typeof createFakeFactorStore>[0],
  { seconds = ["totp-app", "passkey"], mandatory = [], remaining = 5, storeDown = false, credentialsDown = false }: Laying = {},
): AuthWebOptions {
  const store = createFakeFactorStore(rows, { down: storeDown });
  const codes = Object.assign(createFakeRecoveryCodeService(), {
    remaining: async () => (remaining === "down" ? err(new AuthStoreError("unavailable", "remaining")) : ok(remaining)),
  });
  const factors = createFactorRegistry(store, {
    primary: createFakeFactorService("email-otp"),
    second: createFakeSecondFactorOffering(seconds, mandatory, codes),
  });
  const listed = createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]);
  const passkeys = credentialsDown
    ? { ...listed, listByUser: async () => err(new AuthStoreError("unavailable", "credentials.listByUser")) }
    : listed;
  return optionsWith({ users: createFakeAuthUserStore([viewer]), factors, enrollments: store, credentials: passkeys });
}

async function panelFactorsOf(options: AuthWebOptions): Promise<unknown> {
  const app = guardedApp(async (c) => {
    const view = await resolveAuthView(c, options, { name: "accountFactors", guarded: AUTH_VIEW_GUARDS.accountFactors });
    return view.ok ? Response.json(view.data.props.factors) : view.error;
  }, member);
  return (await app.request("/page")).json();
}

async function mandatoryOn(
  name: "accountPasskeys" | "accountTotp",
  options: AuthWebOptions,
  identity: AuthIdentity = member,
): Promise<boolean | number> {
  const app = guardedApp(async (c) => {
    const view = await resolveAuthView(c, options, { name, guarded: AUTH_VIEW_GUARDS[name] });
    return view.ok ? Response.json(view.data.props.mandatory) : view.error;
  }, identity);
  const res = await app.request("/page");
  return res.ok ? ((await res.json()) as boolean) : res.status;
}

async function standingOf(options: AuthWebOptions): Promise<unknown> {
  const app = guardedApp(async (c) => Response.json(await resolveRecoveryStanding(await authServices(c, options), member.userId)), member);
  return (await app.request("/page")).json();
}

function targetResponse(target: Result<string, Response>): Response {
  return target.ok ? new Response(target.data) : target.error;
}

async function answerTo(options: AuthWebOptions, target: (c: AppContext) => Promise<Result<string, Response>>): Promise<string> {
  const app = guardedApp(async (c) => targetResponse(await target(c)), member);
  return (await app.request("/page?next=%2Fapp")).text();
}

async function statusTo(target: (c: AppContext) => Promise<Result<string, Response>>): Promise<number> {
  const app = guardedApp(async (c) => targetResponse(await target(c)), member);
  return (await app.request("/page?next=%2Fapp")).status;
}

describe("the passkey and authenticator-app pages disable removing a mandatory factor", () => {
  const pageOptions = (mandatory: readonly AuthSecondFactorKind[], held: readonly AuthFactorKind[], passkeys = 1) =>
    optionsWith({
      users: createFakeAuthUserStore([viewer]),
      credentials: createFakeAuthCredentialStore(
        Array.from({ length: passkeys }, (_, index) => createFakeAuthCredential({ id: `c${index + 1}`, userId: "u9" })),
      ),
      ...holdingServices(held, { passkey: true, mandatory }),
    });
  const cases: readonly {
    label: string;
    page: "accountPasskeys" | "accountTotp";
    mandatory: readonly AuthSecondFactorKind[];
    held: readonly AuthFactorKind[];
    passkeys?: number;
    identity?: AuthIdentity;
    expected: boolean;
  }[] = [
    { label: "the one passkey, passkeys mandatory", page: "accountPasskeys", mandatory: ["passkey"], held: ["passkey"], expected: true },
    {
      label: "one of two passkeys, passkeys mandatory",
      page: "accountPasskeys",
      mandatory: ["passkey"],
      held: ["passkey"],
      passkeys: 2,
      expected: false,
    },
    {
      label: "the one passkey beside an app, both mandatory",
      page: "accountPasskeys",
      mandatory: ["totp-app", "passkey"],
      held: ["passkey", "totp-app"],
      expected: true,
    },
    {
      label: "the one passkey beside a mandatory app, passkeys optional",
      page: "accountPasskeys",
      mandatory: ["totp-app"],
      held: ["passkey", "totp-app"],
      expected: false,
    },
    { label: "the one passkey, nothing mandatory", page: "accountPasskeys", mandatory: [], held: ["passkey"], expected: false },
    { label: "the app, the app mandatory", page: "accountTotp", mandatory: ["totp-app"], held: ["totp-app"], expected: true },
    {
      label: "the app beside a passkey, the app mandatory",
      page: "accountTotp",
      mandatory: ["totp-app"],
      held: ["totp-app", "passkey"],
      expected: true,
    },
    {
      label: "the app beside a mandatory passkey, the app optional",
      page: "accountTotp",
      mandatory: ["passkey"],
      held: ["totp-app", "passkey"],
      expected: false,
    },
    { label: "the app, nothing mandatory", page: "accountTotp", mandatory: [], held: ["totp-app"], expected: false },
    { label: "an admin's app, nothing mandatory", page: "accountTotp", mandatory: [], held: ["totp-app"], identity: admin, expected: false },
  ];

  for (const { label, page, mandatory, held, passkeys, identity, expected } of cases) {
    it(`${expected ? "disables" : "leaves live"} removing ${label}`, async () => {
      expect(await mandatoryOn(page, pageOptions(mandatory, held, passkeys), identity)).toBe(expected);
    });
  }
});

describe("the factor resolvers reading one account's rows at once", () => {
  const orderings: readonly { label: string; seconds: readonly ("totp-app" | "passkey")[]; expected: readonly unknown[] }[] = [
    {
      label: "authenticator app before passkey",
      seconds: ["totp-app", "passkey"],
      expected: [
        { kind: "email-otp", state: "always", at: null },
        { kind: "totp-app", state: "enrolled", at: 10 },
        { kind: "passkey", state: "enrolled", at: 20 },
        { kind: "recovery-code", state: "enrolled", at: 30 },
      ],
    },
    {
      label: "passkey before authenticator app",
      seconds: ["passkey", "totp-app"],
      expected: [
        { kind: "email-otp", state: "always", at: null },
        { kind: "passkey", state: "enrolled", at: 20 },
        { kind: "totp-app", state: "enrolled", at: 10 },
        { kind: "recovery-code", state: "enrolled", at: 30 },
      ],
    },
  ];

  for (const { label, seconds, expected } of orderings) {
    it(`lists the panel in the offered order, ${label}, whatever order the rows come back in`, async () => {
      const rows = [
        { kind: "recovery-code" as const, confirmedAt: 30 },
        { kind: "passkey" as const, confirmedAt: 20 },
        { kind: "totp-app" as const, confirmedAt: 10 },
      ];
      expect(await panelFactorsOf(laidOut(rows, { seconds }))).toEqual(expected);
    });
  }

  it("answers 503 on the authenticator-app page when the enrollments cannot be read, never the app as though it were not held", async () => {
    expect(await mandatoryOn("accountTotp", laidOut([{ kind: "totp-app" }], { mandatory: ["totp-app"], storeDown: true }))).toBe(503);
  });

  it("counts neither begun factors nor a staged code set towards the recovery standing", async () => {
    const rows = [
      { kind: "totp-app" as const, confirmedAt: null },
      { kind: "passkey" as const, confirmedAt: null },
      { kind: "recovery-code" as const, confirmedAt: null },
    ];
    expect(await standingOf(laidOut(rows))).toEqual({ recoverable: false, confirmed: false, remaining: null });
  });

  it("holds no standing on rows left behind by a deployment that has stopped offering second factors", async () => {
    const store = createFakeFactorStore(["totp-app", "passkey", "recovery-code"]);
    const factors = createFakeFactorRegistry([], [], store);
    expect(await standingOf(optionsWith({ factors, enrollments: store }))).toEqual({ recoverable: false, confirmed: false, remaining: null });
  });

  it("reports no codes on the codes page while the only set is staged and never typed back", async () => {
    const options = laidOut([{ kind: "totp-app" }, { kind: "recovery-code", confirmedAt: null }], { remaining: 7 });
    const html = await (await loaderApp(loadRecoveryCodes, options, member).request("/page")).text();
    expect(textOf(html, "span", 'data-ref="recovery-remaining"')).toBe("You have no recovery codes yet.");
  });

  it("sends an authenticator holder whose code set is only staged on to generate one after a step-up", async () => {
    const options = laidOut([{ kind: "totp-app" }, { kind: "recovery-code", confirmedAt: null }]);
    expect(await answerTo(options, (c) => authAfterStepUpTarget(c, options, member, "totp-app", "/otherwise"))).toBe(
      "/account/recovery-codes?next=%2Fapp",
    );
  });

  it("answers 503 after an enrollment when the factor demand cannot be read, rather than guessing a page", async () => {
    const store = createFakeFactorStore([]);
    const factors = createFakeFactorRegistry(["totp-app"], [], store);
    const down = { ...factors, resolve: async () => err(new AuthStoreError("unavailable", "factors.resolve")) };
    const failing = optionsWith({ users: createFakeAuthUserStore([viewer]), factors: down, enrollments: store });
    expect(await statusTo((c) => authAfterEnrollTarget(c, failing, member, "totp-app", "/otherwise"))).toBe(503);
  });

  it("answers 503 after a step-up when the remaining codes cannot be counted", async () => {
    const options = laidOut([{ kind: "totp-app" }, { kind: "recovery-code" }], { remaining: "down" });
    expect(await statusTo((c) => authAfterStepUpTarget(c, options, member, "totp-app", "/otherwise"))).toBe(503);
  });

  const refusals: readonly { label: string; load: Loader; path: string; laying: Laying }[] = [
    { label: "the panel, when the passkeys cannot be listed", load: loadAccountFactors, path: "/page", laying: { credentialsDown: true } },
    {
      label: "the panel back from a recovery code, when the codes cannot be counted",
      load: loadAccountFactors,
      path: "/page?recovered=1",
      laying: { remaining: "down" },
    },
    { label: "the passkey page, when the passkeys cannot be listed", load: loadPasskeyList, path: "/page", laying: { credentialsDown: true } },
    { label: "the authenticator-app page, when the rows cannot be read", load: loadTotpEnroll, path: "/page", laying: { storeDown: true } },
    { label: "the codes page, when the rows cannot be read", load: loadRecoveryCodes, path: "/page", laying: { storeDown: true } },
    { label: "the codes page, when the codes cannot be counted", load: loadRecoveryCodes, path: "/page", laying: { remaining: "down" } },
  ];

  for (const { label, load, path, laying } of refusals) {
    it(`answers 503 for ${label}`, async () => {
      const res = await loaderApp(load, laidOut([{ kind: "totp-app" }, { kind: "recovery-code" }], laying), member).request(path);
      expect({ status: res.status, body: await res.text() }).toEqual({ status: 503, body: "Service Unavailable" });
    });
  }

  it("renders the panel reached any other way without counting codes, so an uncountable set refuses nothing", async () => {
    const res = await loaderApp(
      loadAccountFactors,
      laidOut([{ kind: "totp-app" }, { kind: "recovery-code" }], { remaining: "down" }),
      member,
    ).request("/page");
    expect({ status: res.status, recovered: tagOf(await res.text(), 'data-ref="factors-recovered"') }).toEqual({ status: 200, recovered: "" });
  });
});

describe("the pages rendering a passkey's onward redirect answer 503 when the factor demand cannot be read for it", () => {
  const answerOf = async (res: Response) => ({ status: res.status, location: res.headers.get("location"), body: await res.text() });

  it("answers the owed passkey enrollment page with 503", async () => {
    const registry = createFakeFactorRegistry(["passkey"], ["passkey"]);
    const down = { ...registry, resolve: async () => err(new AuthStoreError("unavailable", "factors.resolve")) };
    const res = await loaderApp(loadPasskeyEnroll, optionsWith({ users: createFakeAuthUserStore([viewer]), factors: down }), member).request(
      "/page",
    );
    expect(await answerOf(res)).toEqual({ status: 503, location: null, body: "Service Unavailable" });
  });

  it("answers the passkey step-up page with 503 when the recovery codes it would weigh cannot be counted", async () => {
    const options = laidOut([{ kind: "passkey" }, { kind: "recovery-code" }], { remaining: "down" });
    const res = await loaderApp(loadVerify, options, unproved).request("/page?factor=passkey");
    expect(await answerOf(res)).toEqual({ status: 503, location: null, body: "Service Unavailable" });
  });
});

describe("the authenticator-app replacement page", () => {
  const NOW = 50_000_000;
  const FRESH_MS = 900_000;
  const PENDING = { secret: "KRSXG5CT", uri: "otpauth://totp/replace" };
  const replaceable = {
    ...totpService,
    beginReplacement: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: PENDING }),
    peekReplacement: async () => ok({ kind: "totp-app" as const, expiresAt: NOW, options: PENDING }),
    completeReplacement: async () => err("unavailable" as const),
  } as TotpReplaceableFactorService;

  function replaceOptions(service: AuthSecondFactorService = replaceable): AuthWebOptions {
    const store = createFakeFactorStore(["totp-app"]);
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([viewer]),
      factors: createFactorRegistry(store, { primary: createFakeFactorService("email-otp"), second: createFakeSecondFactorOffering([service]) }),
      enrollments: store,
    });
    return createFakeAuthWebOptions({ resolveServices: () => services, now: () => NOW });
  }

  function page(load: Loader, options: AuthWebOptions, stepUpAt: number | null, path = "/page"): Promise<Response> {
    const guard = requireFreshStepUp({ stepUpPath: "/auth/verify", now: () => NOW });
    const session = createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie);
    return guardedApp((c) => load(c as never, options), { ...member, stepUpAt }, "/page", [session, guard]).request(path);
  }

  it("shows the new secret and its link, posting to the replacement's own confirmation, after a fresh step-up", async () => {
    const res = await page(loadTotpReplace, replaceOptions(), NOW - 1);
    const html = await res.text();
    expect({
      status: res.status,
      heading: textOf(html, "h1", 'class="text-xl"'),
      secret: textOf(html, "code", 'data-ref="totp-secret"'),
      uri: textOf(html, "code", 'data-ref="totp-uri"'),
      posts: attrOf(html, 'method="post"', "action"),
      keeps: textOf(html, "span", 'data-ref="totp-replacing"'),
    }).toEqual({
      status: 200,
      heading: "Replace your authenticator app",
      secret: PENDING.secret,
      uri: PENDING.uri,
      posts: "/account/totp/replace",
      keeps: "Your current app keeps working until you confirm a code from the new one.",
    });
  });

  it("sends a stale step-up to verify, returning here, before reading anything", async () => {
    let peeked = 0;
    const counted = {
      ...replaceable,
      peekReplacement: async (...args: Parameters<TotpReplaceableFactorService["peekReplacement"]>) => {
        peeked++;
        return replaceable.peekReplacement(...args);
      },
    } as TotpReplaceableFactorService;
    const answers = [];
    for (const stepUpAt of [NOW - FRESH_MS - 1, null]) {
      const res = await page(loadTotpReplace, replaceOptions(counted), stepUpAt);
      answers.push(res.headers.get("location"));
    }
    expect({ answers, peeked }).toEqual({
      answers: ["/auth/verify?next=%2Faccount%2Ftotp%2Freplace", "/auth/verify?next=%2Faccount%2Ftotp%2Freplace"],
      peeked: 0,
    });
  });

  it("returns to the authenticator page when there is no confirmed app to replace", async () => {
    const none = { ...replaceable, peekReplacement: async () => err("not-enrolled" as const) } as TotpReplaceableFactorService;
    const res = await page(loadTotpReplace, replaceOptions(none), NOW - 1);
    expect(res.headers.get("location")).toBe("/account/totp");
  });

  it("answers 503 when the pending secret cannot be read", async () => {
    const down = { ...replaceable, peekReplacement: async () => err("unavailable" as const) } as TotpReplaceableFactorService;
    expect((await page(loadTotpReplace, replaceOptions(down), NOW - 1)).status).toBe(503);
  });

  it("links the settled app to its replacement on the account page, and not on the owed-enrollment page or without a replaceable factor", async () => {
    const linkOn = async (load: Loader, options: AuthWebOptions) => {
      const html = await (await page(load, options, NOW - 1)).text();
      return attrOf(html, 'data-ref="totp-replace"', "href") || null;
    };
    expect([
      await linkOn(loadTotpEnroll, replaceOptions()),
      await linkOn(loadEnrollTotp, replaceOptions()),
      await linkOn(loadTotpEnroll, replaceOptions(totpService)),
    ]).toEqual(["/account/totp/replace", null, null]);
  });

  it("treats an app that can begin a replacement but not show one pending as not replaceable: no link, and 404 on the page", async () => {
    const blind: Partial<TotpReplaceableFactorService> = { ...replaceable };
    delete blind.peekReplacement;
    const answerOf = async (service: AuthSecondFactorService) => ({
      link: attrOf(await (await page(loadTotpEnroll, replaceOptions(service), NOW - 1)).text(), 'data-ref="totp-replace"', "href") || null,
      replace: (await page(loadTotpReplace, replaceOptions(service), NOW - 1)).status,
    });
    expect([await answerOf(replaceable), await answerOf(blind as AuthSecondFactorService)]).toEqual([
      { link: "/account/totp/replace", replace: 200 },
      { link: null, replace: 404 },
    ]);
  });

  it("sends a visitor back from a recovery code to replace their app, rather than to add a second one", async () => {
    const html = await (await page(loadAccountFactors, replaceOptions(), NOW - 1, "/page?recovered=1")).text();
    expect({
      description: textOf(html, "div", 'data-slot="alert-description"').replace(/<a [^>]*>|<\/a>/g, ""),
      href: attrOf(html, 'data-ref="factors-replace-app"', "href"),
    }).toEqual({
      description:
        "You have 0 unused codes left. If your authenticator app no longer works, replace it. If a passkey no longer works, add a new one below before you remove the old one. Then generate a new set of codes.",
      href: "/account/totp/replace",
    });
  });

  it("says the app went first when a replacement lands back on the authenticator page flagged so", async () => {
    const html = await (await page(loadTotpEnroll, replaceOptions(), NOW - 1, "/page?removed=1")).text();
    expect(textOf(elementOf(html, "div", 'data-ref="totp-error"'), "div", 'data-slot="alert-description"')).toBe(
      "Your authenticator app was removed before the replacement finished. Add one again below.",
    );
  });
});

describe("the authenticator-app pages on a GET, over the real factor", () => {
  const T = 60_000_000;
  const REUSE_MS = 15 * 60_000;
  const FRESH_MS = 900_000;
  const SECRET = new Uint8Array(20).fill(7);
  const SESSION_TOKEN = "t".repeat(43);
  type Seeded = "none" | { readonly confirmedAt: number | null; readonly createdAt: number };

  async function totpPages(seeded: Seeded, at: number, service?: (real: TotpReplaceableFactorService) => AuthSecondFactorService) {
    const keys = await importAuthKeyRing(["2c83943e16eb5c3741d74260b4751de91afeab397689cfd139f7263b21aec037"]);
    const rows: AuthFactor[] =
      seeded === "none"
        ? []
        : [
            {
              id: "f-totp-app",
              userId: member.userId,
              kind: "totp-app",
              secret: await sealTotpSecret(keys, member.userId, SECRET),
              lastCounter: null,
              failedAttempts: 0,
              failedTotal: 0,
              lockedAt: null,
              lastVerifiedAt: null,
              confirmedAt: seeded.confirmedAt,
              createdAt: seeded.createdAt,
              updatedAt: seeded.createdAt,
            },
          ];
    const writes: string[] = [];
    const base = createFakeFactorStore([]);
    const factorStore: FactorStore = {
      ...base,
      listByUser: async (userId) => ok(rows.filter((row) => row.userId === userId)),
      find: async (userId, kind) => ok(rows.find((row) => row.userId === userId && row.kind === kind) ?? null),
      listConfirmedKinds: async (userId, kinds) =>
        ok(rows.filter((row) => row.userId === userId && row.confirmedAt !== null && kinds.includes(row.kind)).map((row) => row.kind)),
      enroll: async (input, enrolledAt) => {
        writes.push("enroll");
        const row: AuthFactor = {
          id: `f-enrolled-${rows.length}`,
          userId: input.userId,
          kind: input.kind,
          secret: input.secret ?? null,
          lastCounter: null,
          failedAttempts: 0,
          failedTotal: 0,
          lockedAt: null,
          lastVerifiedAt: null,
          confirmedAt: input.confirmedAt ?? null,
          createdAt: enrolledAt,
          updatedAt: enrolledAt,
        };
        rows.push(row);
        return ok(row);
      },
      remove: (...args) => (writes.push("remove"), base.remove(...args)),
      confirm: (...args) => (writes.push("confirm"), base.confirm(...args)),
      countAttempt: (...args) => (writes.push("countAttempt"), base.countAttempt(...args)),
      recordVerification: (...args) => (writes.push("recordVerification"), base.recordVerification(...args)),
      replaceSecret: (...args) => (writes.push("replaceSecret"), base.replaceSecret(...args)),
    };
    const held = new Map<string, AuthChallenge>();
    const spends: string[] = [];
    const challenges: ChallengeStore = {
      put: async (key, challenge) => (spends.push("put"), ok(void held.set(key, challenge))),
      take: async (key) => {
        spends.push("take");
        const taken = held.get(key) ?? null;
        held.delete(key);
        return ok(taken);
      },
      peek: async (key) => ok(held.get(key) ?? null),
    };
    const real = createTotpAppFactor({ keys, factors: factorStore, challenges, issuer: "Forge", account: () => viewer.email });
    const sessions = createFakeAuthSessionStore([viewer]);
    await sessions.create({ tokenHash: await sha256(SESSION_TOKEN), userId: member.userId, signedInAt: at - 1, signedInWith: "email-otp" }, null);
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([viewer]),
      sessions,
      factors: createFactorRegistry(factorStore, {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([service === undefined ? real : service(real)], ["totp-app"]),
      }),
      enrollments: factorStore,
    });
    const options = createFakeAuthWebOptions({ resolveServices: () => services, now: () => at });
    const guard = requireFreshStepUp({ stepUpPath: "/auth/verify", now: () => at });
    const session = createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie);
    const signedInToken: Middleware = (context, next) => {
      sessionCtx.get(context).set(AUTH_SESSION_TOKEN_KEY, SESSION_TOKEN);
      return next();
    };
    const get = async (load: Loader, stepUpAt: number | null = at - 1) => {
      const app = guardedApp((c) => load(c as never, options), { ...member, stepUpAt }, "/page", [session, signedInToken, guard]);
      const res = await app.request("/page");
      return { status: res.status, location: res.headers.get("location"), html: await res.text() };
    };
    const begin = async (sessionTokenHash: Uint8Array<ArrayBuffer>) => real.beginEnrollment(member.userId, at, { binding: null, sessionTokenHash });
    const beginReplacement = async () => real.beginReplacement(member.userId, at, { binding: null, sessionTokenHash: await sha256(SESSION_TOKEN) });
    return { writes, held, spends, get, begin, beginReplacement };
  }

  const pageOf = (html: string) => ({
    begin: textOf(html, "button", 'data-ref="totp-begin"'),
    posts: attrOf(html, 'method="post"', "action"),
    token: attrOf(html, 'data-slot="form-csrf"', "value"),
    secret: textOf(html, "code", 'data-ref="totp-secret"'),
  });

  it("offers a button posting to each mount's begin route, with a token bound to it, and writes nothing", async () => {
    const answers = [];
    const writes = [];
    for (const load of [loadTotpEnroll, loadEnrollTotp]) {
      const pages = await totpPages("none", T);
      const { status, html } = await pages.get(load);
      answers.push({ status, ...pageOf(html) });
      writes.push(...pages.writes);
    }
    const offered = { status: 200, begin: "Set up authenticator app", secret: "" };
    expect({ answers, writes }).toEqual({
      answers: [
        { ...offered, posts: "/account/totp/begin", token: "csrf-for:/account/totp/begin" },
        { ...offered, posts: "/auth/enroll/totp/begin", token: "csrf-for:/auth/enroll/totp/begin" },
      ],
      writes: [],
    });
  });

  it("leaves an unfinished enrollment past its reuse window exactly as it was, offering to begin again", async () => {
    const answers = [];
    for (const load of [loadTotpEnroll, loadEnrollTotp]) {
      const pages = await totpPages({ confirmedAt: null, createdAt: T }, T + REUSE_MS + 1);
      const { status, html } = await pages.get(load);
      answers.push({ status, begin: pageOf(html).begin, writes: pages.writes });
    }
    expect(answers).toEqual([
      { status: 200, begin: "Set up authenticator app", writes: [] },
      { status: 200, begin: "Set up authenticator app", writes: [] },
    ]);
  });

  const secretOf = (begun: Awaited<ReturnType<Awaited<ReturnType<typeof totpPages>>["begin"]>>) =>
    begun.ok ? (begun.data.options as { secret: string }).secret : begun.error;

  it("shows the session that began an unfinished enrollment its secret on both mounts, and writes nothing after the begin", async () => {
    const answers = [];
    for (const load of [loadTotpEnroll, loadEnrollTotp]) {
      const pages = await totpPages("none", T);
      const secret = secretOf(await pages.begin(await sha256(SESSION_TOKEN)));
      const written = pages.writes.splice(0);
      const { status, html } = await pages.get(load);
      answers.push({ status, shown: pageOf(html).secret === secret, written, writes: pages.writes });
    }
    const shown = { status: 200, shown: true, written: ["enroll"], writes: [] };
    expect(answers).toEqual([shown, shown]);
  });

  it("shows another session of the account no secret on either mount, offering to begin instead", async () => {
    const answers = [];
    for (const load of [loadTotpEnroll, loadEnrollTotp]) {
      const pages = await totpPages("none", T);
      await pages.begin(await sha256("o".repeat(43)));
      const { status, html } = await pages.get(load);
      answers.push({ status, begin: pageOf(html).begin, secret: pageOf(html).secret });
    }
    const unstarted = { status: 200, begin: "Set up authenticator app", secret: "" };
    expect(answers).toEqual([unstarted, unstarted]);
  });

  it("sends a stale step-up to verify on the account page while an enrollment is pending, showing no secret", async () => {
    const pages = await totpPages("none", T);
    await pages.begin(await sha256("o".repeat(43)));
    expect(await pages.get(loadTotpEnroll, T - FRESH_MS - 1)).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Ftotp", html: "" });
  });

  it("shows the owed-enrollment page its own pending secret on a session holding no step-up", async () => {
    const pages = await totpPages("none", T);
    const secret = secretOf(await pages.begin(await sha256(SESSION_TOKEN)));
    const { status, html } = await pages.get(loadEnrollTotp, null);
    expect({ status, shown: pageOf(html).secret === secret }).toEqual({ status: 200, shown: true });
  });

  it("renders the account page for a stale step-up with nothing pending, offering to begin", async () => {
    const pages = await totpPages("none", T);
    const { status, html } = await pages.get(loadTotpEnroll, T - FRESH_MS - 1);
    expect({ status, begin: pageOf(html).begin, secret: pageOf(html).secret }).toEqual({
      status: 200,
      begin: "Set up authenticator app",
      secret: "",
    });
  });

  it("offers the replacement's begin with nothing pending, and shows a pending secret without spending it", async () => {
    const pages = await totpPages({ confirmedAt: 1, createdAt: 1 }, T);
    const unstarted = await pages.get(loadTotpReplace);
    const begun = await pages.beginReplacement();
    const spentToBegin = pages.spends.splice(0);
    const pending = await pages.get(loadTotpReplace);
    expect({
      unstarted: { status: unstarted.status, ...pageOf(unstarted.html) },
      begun: begun.ok ? (begun.data.options as { secret: string }).secret : null,
      pending: { status: pending.status, secret: pageOf(pending.html).secret, posts: pageOf(pending.html).posts },
      spentToBegin,
      spentByGets: pages.spends,
      held: pages.held.size,
      writes: pages.writes,
    }).toEqual({
      unstarted: {
        status: 200,
        begin: "Set up the new app",
        posts: "/account/totp/replace/begin",
        token: "csrf-for:/account/totp/replace/begin",
        secret: "",
      },
      begun: pageOf(pending.html).secret,
      pending: { status: 200, secret: pageOf(pending.html).secret, posts: "/account/totp/replace" },
      spentToBegin: ["take", "put"],
      spentByGets: [],
      held: 1,
      writes: [],
    });
    expect(pageOf(pending.html).secret).not.toBe("");
  });

  it("offers a confirmed app's removal on the account page, and none on the owed-enrollment page a sign-up is sent to", async () => {
    const removalOn = async (load: Loader) => {
      const { html } = await (await totpPages({ confirmedAt: 1, createdAt: 1 }, T)).get(load);
      return { removes: attrOf(html, 'data-slot="form"', "hx-post"), button: textOf(html, "button", 'data-ref="totp-remove"').trim() };
    };
    expect({ account: await removalOn(loadTotpEnroll), owed: await removalOn(loadEnrollTotp) }).toEqual({
      account: { removes: "/account/totp/remove", button: "Remove authenticator app" },
      owed: { removes: "", button: "" },
    });
  });

  it("renders a confirmed app as enrolled, and writes nothing", async () => {
    const pages = await totpPages({ confirmedAt: 1, createdAt: 1 }, T);
    const { status, html } = await pages.get(loadTotpEnroll);
    expect({ status, badge: textOf(html, "span", 'data-ref="totp-status"'), writes: pages.writes }).toEqual({
      status: 200,
      badge: "Enrolled",
      writes: [],
    });
  });

  it("answers 404 on every page for an offered authenticator app that cannot show what it has pending", async () => {
    const withoutPeek = (real: TotpReplaceableFactorService) => {
      const bare: Partial<TotpReplaceableFactorService> = { ...real };
      delete bare.peekEnrollment;
      return bare as AuthSecondFactorService;
    };
    const statuses = [];
    for (const load of [loadTotpEnroll, loadEnrollTotp, loadTotpReplace]) {
      const pages = await totpPages({ confirmedAt: null, createdAt: T }, T, withoutPeek);
      statuses.push((await pages.get(load)).status);
    }
    expect(statuses).toEqual([404, 404, 404]);
  });
});

describe("resolveAuthView names the registered app a sign-in journey continues to", () => {
  const AUTHORIZE_NEXT = "/authorize?client_id=c1&redirect_uri=https%3A%2F%2Fnotes.example.test%2Fauth%2Fcallback&state=s";
  const NOTES_CLIENT: AuthJourneyClient = { name: "Notes", origin: "https://notes.example.test" };

  function recordingJourney(answer: AuthJourneyClient | null = NOTES_CLIENT) {
    const asked: string[] = [];
    const journey: AuthJourneyOptions = { resolveClient: async (_c, next) => (asked.push(next), answer), resolveReturn: async () => null };
    return { journey, asked };
  }

  function caseOf(label: string): Case {
    const found = CASES.find((one) => one.label === label);
    if (found === undefined) throw new Error(`caseOf: no case labelled ${label}`);
    return found;
  }

  const withNext = (one: Case, next: string, param = "next") => {
    const path = one.path ?? "/page";
    return `${path}${path.includes("?") ? "&" : "?"}${param}=${encodeURIComponent(next)}`;
  };

  interface Resolved {
    readonly status: number;
    readonly props: Readonly<Record<string, unknown>>;
    readonly html: string;
    readonly formAction: string | undefined;
    readonly error: string | undefined;
  }

  async function resolvedWith(one: Case, path: string, extra: Partial<AuthWebOptions> = {}, method: "GET" | "POST" = "GET"): Promise<Resolved> {
    const options: AuthWebOptions = { ...one.options, ...extra };
    let props: Readonly<Record<string, unknown>> = {};
    let html = "";
    const handler = async (c: AppContext): Promise<Response> => {
      const view = await resolveAuthView(c, options, { name: one.name, state: one.state ?? {}, guarded: AUTH_VIEW_GUARDS[one.name] });
      if (!view.ok) return view.error;
      props = Object.fromEntries(Object.entries(view.data.props));
      html = String(await renderToString(view.data.node));
      return new Response("");
    };
    const app = guardedApp(handler, one.identity ?? null, one.pattern ?? "/page", [
      createSecurityHeaders(),
      createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie),
      ...(one.guards ?? []),
    ]);
    mapHandler(app, "POST", one.pattern ?? "/page", (context) => handler(getAppContext(context)));
    let error: string | undefined;
    app.setOnError((thrown) => ((error = thrown.message), new Response("error", { status: 500 })));
    const res = await app.request(path, { method });
    const formAction = /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
    return { status: res.status, props, html, formAction, error };
  }

  const SELF_ONLY = "form-action 'self'";
  const NOTES_LISTED = "form-action 'self' https://notes.example.test";

  const nameIn = (html: string) => textOf(html, "span", 'data-ref="journey-app-name"');

  it("hands the sign-in page the app's name on a GET, asking the resolver once with the sanitized return-to", async () => {
    const { journey, asked } = recordingJourney();
    const one = caseOf("signin");
    const { props, html } = await resolvedWith(one, withNext(one, `/x/..${AUTHORIZE_NEXT}`), { journey });
    expect({ asked, appName: props.appName, named: nameIn(html) }).toEqual({ asked: [AUTHORIZE_NEXT], appName: "Notes", named: "Notes" });
  });

  it.each(["signup", "verify", "enrollPasskey", "enrollTotp"])("hands the %s page the app's name on a GET", async (label) => {
    const { journey, asked } = recordingJourney();
    const one = caseOf(label);
    const { status, props, html } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ status, asked, appName: props.appName, named: nameIn(html) }).toEqual({
      status: 200,
      asked: [AUTHORIZE_NEXT],
      appName: "Notes",
      named: "Notes",
    });
  });

  it.each(["signoutConfirm", "unlock", "accountTotp", "accountPasskeyEnroll"])(
    "asks once and sets no appName on the %s page, which is no step of the journey",
    async (label) => {
      const { journey, asked } = recordingJourney();
      const one = caseOf(label);
      const { status, props } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
      expect({ status, asked, keyed: Object.hasOwn(props, "appName") }).toStrictEqual({ status: 200, asked: [AUTHORIZE_NEXT], keyed: false });
    },
  );

  it("asks once and keeps the app's name when a POST re-renders the sign-in page", async () => {
    const { journey, asked } = recordingJourney();
    const one = caseOf("signin+refusal");
    const { props } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey }, "POST");
    expect({ asked, appName: props.appName, csrf: props.csrfToken }).toStrictEqual({
      asked: [AUTHORIZE_NEXT],
      appName: "Notes",
      csrf: "csrf-for:/auth/signin",
    });
  });

  it("sets no appName when the mount configured no journey", async () => {
    const one = caseOf("signin");
    const { props, html } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT));
    expect({ keyed: Object.hasOwn(props, "appName"), line: elementsOf(html, "div", 'data-ref="journey-app"') }).toStrictEqual({
      keyed: false,
      line: [],
    });
  });

  it("asks nothing when the request carries no return-to", async () => {
    const { journey, asked } = recordingJourney();
    const { props } = await resolvedWith(caseOf("signin"), "/page", { journey });
    expect({ asked, keyed: Object.hasOwn(props, "appName") }).toStrictEqual({ asked: [], keyed: false });
  });

  it.each(["//evil.example", `https://evil.example${AUTHORIZE_NEXT}`])("asks nothing for the off-site return-to %s", async (next) => {
    const { journey, asked } = recordingJourney();
    const one = caseOf("signin");
    const { props } = await resolvedWith(one, withNext(one, next), { journey });
    expect({ asked, keyed: Object.hasOwn(props, "appName") }).toStrictEqual({ asked: [], keyed: false });
  });

  it("asks nothing when the verify page detours to an owed enrollment instead of rendering", async () => {
    const { journey, asked } = recordingJourney();
    const guard = resolveAuth({
      services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([viewer]) }),
      stepUpMaxAgeMs: 30_000,
    });
    const owing: Case = {
      label: "verify+owed",
      name: "verify",
      load: loadVerify,
      options: optionsWith({ users: createFakeAuthUserStore([viewer]), ...holdingServices(["recovery-code"], { mandatory: ["totp-app"] }) }),
      identity: { ...member, stepUpAt: Date.now() - 5_000 },
      guards: [guard],
    };
    const { status } = await resolvedWith(owing, withNext(owing, AUTHORIZE_NEXT), { journey });
    expect({ status, asked }).toEqual({ status: 303, asked: [] });
  });

  it("sets no appName and renders no journey line when the resolver vouches for no client", async () => {
    const { journey, asked } = recordingJourney(null);
    const one = caseOf("signin");
    const { props, html } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ asked, keyed: Object.hasOwn(props, "appName"), line: elementsOf(html, "div", 'data-ref="journey-app"') }).toStrictEqual({
      asked: [AUTHORIZE_NEXT],
      keyed: false,
      line: [],
    });
  });

  it("reads the return-to from the mount's own returnParam, not from next", async () => {
    const { journey, asked } = recordingJourney();
    const path = `/page?next=${encodeURIComponent("/elsewhere")}&return=${encodeURIComponent(AUTHORIZE_NEXT)}`;
    const { props } = await resolvedWith(caseOf("signin"), path, { journey, returnParam: "return" });
    expect({ asked, appName: props.appName }).toEqual({ asked: [AUTHORIZE_NEXT], appName: "Notes" });
  });

  it("hands a views.signin override the app's name", async () => {
    const { journey } = recordingJourney();
    const seen: (string | undefined)[] = [];
    const Own: FC<SigninViewProps> = ({ appName }) => (seen.push(appName), (<p data-view='consumer'>{appName}</p>));
    const one = caseOf("signin");
    const { html } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey, views: { signin: Own } });
    expect({ seen, html }).toEqual({ seen: ["Notes"], html: '<p data-view="consumer">Notes</p>' });
  });

  it("escapes an administrator-chosen name on the page", async () => {
    const { journey } = recordingJourney({ name: HOSTILE_TEXT, origin: "https://notes.example.test" });
    const one = caseOf("signin");
    expect(nameIn((await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey })).html)).toBe(HOSTILE_TEXT_ESCAPED);
  });

  it("lists the client origin in form-action on a sign-in GET whose return-to resolves, reading once and naming the app", async () => {
    const { journey, asked } = recordingJourney();
    const one = caseOf("signin");
    const { status, props, formAction } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ status, asked, appName: props.appName, formAction }).toEqual({
      status: 200,
      asked: [AUTHORIZE_NEXT],
      appName: "Notes",
      formAction: NOTES_LISTED,
    });
  });

  it("lists the client origin on a verify POST re-rendered with an error, reading once and naming the app", async () => {
    const { journey, asked } = recordingJourney();
    const one: Case = { ...caseOf("verify"), state: { email: "ada@example.com", error: "That did not match.", status: 422 } };
    const { status, props, formAction } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey }, "POST");
    expect({ status, asked, appName: props.appName, error: props.error, formAction }).toEqual({
      status: 200,
      asked: [AUTHORIZE_NEXT],
      appName: "Notes",
      error: "That did not match.",
      formAction: NOTES_LISTED,
    });
  });

  it("lists the client origin on the recovery-code page a journey passes through, without naming the app", async () => {
    const { journey, asked } = recordingJourney();
    const one = caseOf("accountRecoveryCodes");
    const { status, props, formAction } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ status, asked, keyed: Object.hasOwn(props, "appName"), formAction }).toStrictEqual({
      status: 200,
      asked: [AUTHORIZE_NEXT],
      keyed: false,
      formAction: NOTES_LISTED,
    });
  });

  it.each([
    { label: "the request carries no return-to", answer: NOTES_CLIENT, next: null, asked: [] },
    { label: "the resolver vouches for no client", answer: null, next: AUTHORIZE_NEXT, asked: [AUTHORIZE_NEXT] },
  ])("keeps form-action at 'self' alone when $label", async ({ answer, next, asked: expectedAsked }) => {
    const { journey, asked } = recordingJourney(answer);
    const one = caseOf("signin");
    const { status, formAction } = await resolvedWith(one, next === null ? "/page" : withNext(one, next), { journey });
    expect({ status, asked, formAction }).toEqual({ status: 200, asked: expectedAsked, formAction: SELF_ONLY });
  });

  it("keeps form-action at 'self' alone when the mount configured no journey", async () => {
    const one = caseOf("signin");
    const { status, formAction } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT));
    expect({ status, formAction }).toEqual({ status: 200, formAction: SELF_ONLY });
  });

  it.each([
    { label: "redirects an anonymous visitor to sign in", identity: undefined, status: 302 },
    { label: "refuses an account that is no administrator", identity: member, status: 403 },
  ])("reads nothing and lists no origin when the page's guard $label", async ({ identity, status: expectedStatus }) => {
    const { journey, asked } = recordingJourney();
    const { identity: _admin, ...anonymous } = caseOf("adminUsers");
    const one: Case = identity === undefined ? anonymous : { ...anonymous, identity };
    const { status, formAction } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ status, asked, formAction }).toEqual({ status: expectedStatus, asked: [], formAction: SELF_ONLY });
  });

  it("fails the render when the resolver answers an origin that is not https", async () => {
    const { journey } = recordingJourney({ name: "Notes", origin: "http://x" });
    const one = caseOf("signin");
    const { status, error } = await resolvedWith(one, withNext(one, AUTHORIZE_NEXT), { journey });
    expect({ status, error }).toEqual({
      status: 500,
      error: 'addFormActionOrigin: "http://x" is not a serialized https origin, such as "https://app.example.com" with no path or trailing slash',
    });
  });
});

describe("resolveAuthReturn", () => {
  const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
  const NOTES_RETURN: AuthReturnLink = { name: "Notes", href: "https://notes.example.test" };

  function recordingReturn() {
    const asked: string[] = [];
    const journey: AuthJourneyOptions = {
      resolveClient: async () => null,
      resolveReturn: async (_c, clientId) => (asked.push(clientId), NOTES_RETURN),
    };
    return { journey, asked };
  }

  async function returnFor(query: string, { journey, method = "GET" }: { journey?: AuthJourneyOptions; method?: string } = {}) {
    const c = createTestContext(new Request(`https://auth.example.test/account${query}`, { method }));
    return resolveAuthReturn(c, { ...createFakeAuthWebOptions(), journey });
  }

  it("asks the journey once with the client id and answers its link", async () => {
    const { journey, asked } = recordingReturn();
    expect({ returnTo: await returnFor(`?client=${CLIENT_ID}`, { journey }), asked }).toEqual({ returnTo: NOTES_RETURN, asked: [CLIENT_ID] });
  });

  it("answers null without a journey", async () => {
    expect(await returnFor(`?client=${CLIENT_ID}`)).toBeNull();
  });

  it("answers null on a POST, asking nothing", async () => {
    const { journey, asked } = recordingReturn();
    expect({ returnTo: await returnFor(`?client=${CLIENT_ID}`, { journey, method: "POST" }), asked }).toEqual({ returnTo: null, asked: [] });
  });

  it.each([
    { label: "no client", query: "" },
    { label: "an empty client", query: "?client=" },
    { label: "a repeated client", query: `?client=${CLIENT_ID}&client=${CLIENT_ID}` },
    { label: "a client that is no UUID", query: "?client=notes" },
    { label: "a javascript: URL as the client", query: `?client=${encodeURIComponent("javascript:alert(1)")}` },
    { label: "a UUID with a trailing character", query: `?client=${CLIENT_ID}x` },
  ])("answers null for $label, asking nothing", async ({ query }) => {
    const { journey, asked } = recordingReturn();
    expect({ returnTo: await returnFor(query, { journey }), asked }).toEqual({ returnTo: null, asked: [] });
  });

  it("answers null when the journey vouches for no client", async () => {
    const asked: string[] = [];
    const journey: AuthJourneyOptions = { resolveClient: async () => null, resolveReturn: async (_c, clientId) => (asked.push(clientId), null) };
    expect({ returnTo: await returnFor(`?client=${CLIENT_ID}`, { journey }), asked }).toEqual({ returnTo: null, asked: [CLIENT_ID] });
  });
});
