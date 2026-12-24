import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import { createPageShell } from "../../app/shell";
import type { MiddlewareGuardGroup } from "../../app/types";
import { createContextVar } from "../../context/accessor";
import type { AppContext, RefuseHook } from "../../context/types";
import { getAppContext } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { signKeyRingValue, verifyKeyRingValue } from "../../crypto/keyring/signature";
import { CSRF_HEADER_DEFAULT } from "../../form/constants";
import { issueCsrfToken } from "../../form/csrf";
import type { RequestLoggerOptions } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { RateLimit } from "../../security/types";
import { createAnonymousSession } from "../../session/anonymous";
import { sessionCtx } from "../../session/session";
import { createD1Client } from "../../storage/db/client";
import type { D1DatabaseLike } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import type { KVNamespace } from "../../storage/kv/types";
import { createFakeAuthD1 } from "../../testing/auth-fakes";
import { nullLogger } from "../../testing/context";
import { createFakeKV, createFakeRateLimit } from "../../testing/fakes";
import { captureLogs } from "../../testing/logs";
import { mapHandler } from "../../testing/route";
import { deriveTotpCodes } from "../../testing/totp";
import type { FakeAuthUser } from "../../testing/types";
import {
  AUTH_EMAIL_CHANGE_COOLDOWN_MS,
  AUTH_FRESH_STEP_UP_MS,
  AUTH_OTP_COOLDOWN_MS,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_UNLOCK_TTL_MS,
  AUTH_SESSION_IDLE_MS,
  AUTH_SESSION_MAX_MS,
} from "../config";
import { AuthStoreError } from "../errors";
import { createFactorRegistry } from "../factors/registry";
import type {
  AuthFactorService,
  AuthIdentifyingFactorService,
  AuthSecondFactorKind,
  AuthSecondFactorRequirement,
  AuthSecondFactorService,
} from "../factors/types";
import { createSigninFlow } from "../flows/signin";
import { createSignupFlow } from "../flows/signup";
import { createFakeIssuerStores, issuerRoutes, NOTES } from "../issuer/front/front.fixture";
import { createAuthIssuerJourney } from "../issuer/front/journey";
import { importAuthKeyRing, resolveAuthServices } from "../keys/ring";
import { decodeAuthToken, encodeAuthToken } from "../keys/token";
import type { AuthOptions } from "../keys/types";
import {
  PASSKEY_MODE_ATTR,
  PASSKEY_OPTIONS_PATH_ATTR,
  PASSKEY_OPTIONS_TOKEN_ATTR,
  PASSKEY_REDIRECT_ATTR,
  PASSKEY_VERIFY_PATH_ATTR,
  PASSKEY_VERIFY_TOKEN_ATTR,
} from "../passkey-contract";
import { createFakePasskeyRegistration, createPasskeyKeyPair } from "../passkey/passkey.fixture";
import type { PasskeyKeyPair } from "../passkey/passkey.fixture";
import { SITE_DATA_CSRF_HEADER_ATTR, SITE_DATA_PATH_ATTR, SITE_DATA_SCOPE, SITE_DATA_TOKEN_ATTR } from "../site-data-contract";
import { createAdminUserStore } from "../stores/admin-users";
import { createChallengeStore } from "../stores/challenges";
import { createCredentialStore } from "../stores/credentials";
import { createFactorStore } from "../stores/factors";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthSqlite } from "../stores/schema.fixture";
import { createAuthSessionStore } from "../stores/sessions";
import { createUserStore } from "../stores/users";
import type {
  AuthCredential,
  AuthFactor,
  AuthMessage,
  AuthFactorKind,
  AuthSessionStore,
  AuthUser,
  CredentialStore,
  FactorStore,
  OtpStateStore,
  UserStore,
} from "../types";
import { AUTH_FORM_MAX_BYTES } from "./actions";
import { registerApproval } from "./approval";
import { createAuthGuards, requireAuth, resolveAuth } from "./guards";
import { AUTH_PENDING_SIGNIN_SESSION_KEY, authCtx, hasAuthSessionToken } from "./identity";
import { listAuthEnrollmentPaths, createAuthPaths } from "./paths";
import { registerAccount, registerAdmin, registerAuth } from "./register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import { createAuthRequestServices } from "./services";
import type { AuthGuardChainOptions, AuthJourneyOptions, AuthRequestServices, AuthRequestServicesResolver, AuthWebOptions } from "./types";
import {
  AUTH_STEP_HEADING_CLASS,
  attrOf,
  attrsOf,
  elementOf,
  elementsOf,
  FAKE_APPROVAL_CODE,
  FAKE_RATE_LIMITS,
  FAKE_UNLIMITED_GROUPS,
  FAKE_TURNSTILE,
  createFakeApproval,
  fakeLimiterContribution,
  createFakeAuthCredential,
  createFakeAuthCredentialStore,
  createFakeAuthIcon,
  createFakeAuthServices,
  createFakeAuthSessionStore,
  createFakeAuthSigninFlow,
  createFakeAuthSiteverify,
  createFakeFactorRegistry,
  createFakeSecondFactorOffering,
  createFakeSecurityNotices,
  restoreAuthSiteverify,
  SOLVED_TURNSTILE_FIELD,
  solvedTurnstile,
  tagOf,
  textOf,
  totpSecretOf,
  totpUriOf,
} from "./web.fixture";

interface MountEnv extends Record<string, unknown> {
  readonly DB: D1DatabaseLike;
  readonly KV: KVNamespace;
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
  readonly LIMITER?: RateLimit;
}

afterEach(restoreAuthSiteverify);

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");

const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

function requestStores(c: AppContext<MountEnv>) {
  const db = createD1Client(c.env.DB as never);
  const enrollments = createFactorStore(db);
  return {
    users: createUserStore(db),
    sessions: createAuthSessionStore(db),
    credentials: createCredentialStore(db),
    enrollments,
    challenges: createChallengeStore(createD1Client(c.env.DB as never)),
    factors: createFakeFactorRegistry(["passkey"], ["passkey"], enrollments),
  };
}

function perRequestServices(
  build: (c: AppContext<MountEnv>) => AuthRequestServices | Promise<AuthRequestServices>,
): AuthRequestServicesResolver<MountEnv> {
  const memo = createContextVar<Promise<AuthRequestServices>>("mount.services");
  const resolve = (c: AppContext<MountEnv>): Promise<AuthRequestServices> => {
    const held = memo.getOptional(c);
    if (held !== undefined) return held;
    const building = Promise.resolve(build(c));
    memo.set(c, building);
    return building;
  };
  return Object.assign(resolve, {
    sessions: async (c: AppContext<MountEnv>) => (await resolve(c)).sessions,
    absoluteLifetimeMs: AUTH_SESSION_MAX_MS,
    idleTimeoutMs: AUTH_SESSION_IDLE_MS,
  });
}

const services = perRequestServices((c) => {
  const stores = requestStores(c);
  return createFakeAuthServices({
    users: stores.users,
    sessions: stores.sessions,
    credentials: stores.credentials,
    enrollments: stores.enrollments,
    factors: stores.factors,
  });
});

async function factorRegistryFor(c: AppContext<MountEnv>) {
  return (await services(c)).factors;
}

const options: AuthWebOptions<MountEnv> = { resolveServices: services, paths, icon: createFakeAuthIcon(), turnstile: FAKE_TURNSTILE };

const adminPage: RefuseHook<MountEnv> = (_c, refusal) =>
  refusal.guard === "admin"
    ? new Response("<p>Administrators only.</p>", { status: refusal.status, headers: { "content-type": "text/html; charset=utf-8" } })
    : undefined;

interface MountExtras {
  readonly guards?: readonly MiddlewareGuardGroup<MountEnv>[];
  readonly rateLimit?: AuthGuardChainOptions<MountEnv>["rateLimit"];
  readonly trustCfHeaders?: boolean;
  readonly onRefuse?: RefuseHook<MountEnv>;
  readonly authRefuse?: RefuseHook<MountEnv> | null;
  readonly csrfMaxBytes?: number;
  readonly csrfExclude?: readonly string[];
}

function mount(mounted: AuthWebOptions<MountEnv> = options, extras: MountExtras = {}): Forge<MountEnv> {
  const app = new Forge<MountEnv>(nullLogger);
  app.setShell(createPageShell({ stylesheet: "/assets/app.css", script: "/assets/auth.js" }));

  applyMiddlewareChain<MountEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
    ...(extras.trustCfHeaders === undefined ? {} : { trustCfHeaders: extras.trustCfHeaders }),
    rateLimits: FAKE_RATE_LIMITS,
    session: createAnonymousSession<MountEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: {
      ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]),
      subject: "session",
      ...(extras.csrfMaxBytes === undefined ? {} : { maxBytes: extras.csrfMaxBytes }),
      ...(extras.csrfExclude === undefined ? {} : { exclude: extras.csrfExclude }),
    },
    ...(extras.onRefuse === undefined ? {} : { onRefuse: extras.onRefuse }),
    guards: [...(extras.guards ?? [])],
    contributions: [
      fakeLimiterContribution,
      createAuthGuards<MountEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services, signinPath: paths.auth.signin() },
        web: mounted,
        enrollment: {
          factors: (c) => factorRegistryFor(c),
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.passkeys(),
        },
        origin: { allowedOrigins: ["http://localhost"] },
        ...(extras.authRefuse === null ? {} : { onRefuse: extras.authRefuse ?? adminPage }),
        rateLimit: extras.rateLimit ?? FAKE_UNLIMITED_GROUPS,
      }),
    ],
  });

  registerAuth(app, authMap, mounted);
  registerAccount(app, accountMap, mounted);
  registerAdmin(app, adminMap, mounted);
  return app;
}

function env(users: readonly FakeAuthUser[] = []): MountEnv {
  return {
    DB: createFakeAuthD1(users),
    KV: createFakeKV(),
    SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
    CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  };
}

describe("the AUTH_MOUNTING.md §1 mount, compiled", () => {
  it("serves the sign-in page as a complete document, through the shell the app registered", async () => {
    const res = await mount().request("/auth/signin", {}, env());
    expect(res.status).toBe(200);

    const html = await res.text();
    expect(html).toBe(`<!DOCTYPE html>${elementOf(html, "html", 'lang="en"')}`);
    expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toBe("Sign in");
    expect(attrsOf(html, 'rel="stylesheet"')).toEqual({ rel: "stylesheet", href: "/assets/app.css" });
    expect(attrsOf(html, 'type="module"')).toEqual({ type: "module", src: "/assets/auth.js", nonce: expect.any(String) });
  });

  it("sends an anonymous request for a guarded page to sign-in, carrying its return-to", async () => {
    const res = await mount().request("/account/passkeys", {}, env());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/auth/signin?next=%2Faccount%2Fpasskeys");
  });

  it("lets an anonymous visitor on a fresh profile complete the sign-up POST", async () => {
    createFakeAuthSiteverify(solvedTurnstile("auth-signup"));
    const app = mount();
    const bindings = env();

    const page = await app.request("/auth/signup", {}, bindings);
    expect(page.status).toBe(200);
    const html = await page.text();
    const token = html.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
    expect(token).not.toBe("");

    const cookie = page.headers.getSetCookie().find((c) => c.startsWith("__Host-session="));
    expect(cookie).toBeDefined();

    const body = new URLSearchParams({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token });
    const res = await app.request(
      "/auth/signup",
      {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie: cookie!.split(";")[0]! },
        body: body.toString(),
      },
      bindings,
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("answers a sign-in POST over the auth form cap at 413 with the policy's cap raised to 1 MiB, and admits a normal one", async () => {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const app = mount(options, { csrfMaxBytes: 1 << 20 });
    const bindings = env();
    const page = await app.request("/auth/signin", {}, bindings);
    const token = (await page.text()).match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
    const cookie =
      page.headers
        .getSetCookie()
        .find((c) => c.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";
    const signin = (fields: Record<string, string>) =>
      app.request(
        "/auth/signin",
        {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie },
          body: new URLSearchParams({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token, ...fields }).toString(),
        },
        bindings,
      );

    const oversize = await signin({ padding: "x".repeat(AUTH_FORM_MAX_BYTES) });
    const normal = await signin({});
    expect({ oversize: oversize.status, normal: [normal.status, normal.headers.get("location")] }).toEqual({
      oversize: 413,
      normal: [303, "/auth/verify"],
    });
  });

  it("answers sign-in under a 1 MiB policy by size: admitted to 100 KiB, the form's 413 past it, the policy's plain 413 past 1 MiB, starting no sign-in when refused", async () => {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const requested: string[] = [];
    const recording = perRequestServices((c) => {
      const stores = requestStores(c);
      const signin = createFakeAuthSigninFlow({ request: (email, at) => (requested.push(email), { kind: "email-otp", expiresAt: at }) });
      return createFakeAuthServices({ ...stores, signin });
    });
    const app = mount({ ...options, resolveServices: recording }, { csrfMaxBytes: 1024 * 1024 });
    const bindings = env();
    const page = await app.request("/auth/signin", {}, bindings);
    const token = /name="_csrf" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
    const cookie =
      page.headers
        .getSetCookie()
        .find((set) => set.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";

    async function signinOf(bytes: number) {
      const prefix = `${new URLSearchParams({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token }).toString()}&_csrf=`;
      const res = await app.request(
        "/auth/signin",
        {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie },
          body: `${prefix}${"x".repeat(bytes - prefix.length)}`,
        },
        bindings,
      );
      const html = await res.text();
      return {
        status: res.status,
        location: res.headers.get("location"),
        error: textOf(html, "p", 'data-slot="field-error"'),
        body: res.headers.get("content-type") === "text/html; charset=utf-8" ? "html" : html,
        requested: requested.splice(0),
      };
    }

    expect({
      atFormCap: await signinOf(100 * 1024),
      pastFormCap: await signinOf(100 * 1024 + 1),
      pastPolicyCap: await signinOf(1024 * 1024 + 1),
    }).toEqual({
      atFormCap: { status: 303, location: "/auth/verify", error: "", body: "", requested: ["ada@example.com"] },
      pastFormCap: { status: 413, location: null, error: "That form was too large to read. Try again.", body: "html", requested: [] },
      pastPolicyCap: { status: 413, location: null, error: "", body: "Payload Too Large", requested: [] },
    });
  });

  it("refuses a cross-origin POST to the sign-in endpoint, and still serves the page to a cross-origin GET", async () => {
    const posted = await mount().request(
      "/auth/signin",
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example.com" } },
      env(),
    );
    const page = await mount().request("/auth/signin", { headers: { origin: "https://evil.example.com" } }, env());
    expect({
      posted: { status: posted.status, body: await posted.text() },
      page: { status: page.status, title: /<title>([^<]*)<\/title>/.exec(await page.text())?.[1] },
    }).toEqual({ posted: { status: 403, body: "Forbidden" }, page: { status: 200, title: "Sign in" } });
  });

  it("refuses a cross-origin sign-in POST without reading its body", async () => {
    let bodyRead = false;
    const body = new ReadableStream(
      {
        pull() {
          bodyRead = true;
          throw new Error("the body of a cross-origin POST was read");
        },
      },
      { highWaterMark: 0 },
    );
    const res = await mount().request(
      "/auth/signin",
      {
        method: "POST",
        headers: { origin: "https://evil.example.com", "content-type": "application/x-www-form-urlencoded" },
        body,
        duplex: "half",
      } as RequestInit,
      env(),
    );

    expect({ status: res.status, body: await res.text(), bodyRead }).toEqual({ status: 403, body: "Forbidden", bodyRead: false });
  });

  it("answers an anonymous ceremony POST whose JSON body carries no token header a 400 problem+json, and the 401 JSON only once it carries a valid one", async () => {
    const ceremonyPath = "/auth/enroll/passkey/register/finish";
    const app = mount();
    mapHandler(app, "GET", "/test/mint", async (c) => new Response(await issueCsrfToken(c, ceremonyPath)));
    const bindings = env();
    const minted = await app.request("/test/mint", {}, bindings);
    const cookie =
      minted.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";
    const token = await minted.text();
    const post = (headers: Record<string, string>) =>
      app.request(
        ceremonyPath,
        { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json", cookie, ...headers }, body: "{}" },
        bindings,
      );

    const tokenless = await post({});
    const tokened = await post({ "x-csrf-token": token });

    expect({
      tokenless: [tokenless.status, tokenless.headers.get("content-type"), await tokenless.json()],
      tokened: [tokened.status, await tokened.json()],
    }).toEqual({
      tokenless: [400, "application/problem+json; charset=utf-8", { type: "about:blank", title: "Bad Request", status: 400 }],
      tokened: [401, { error: "Not signed in." }],
    });
  });
});

describe("the AUTH_MOUNTING.md §1 mount under a csrf exclude reaching into auth's route maps", () => {
  const refusalOf = (route: string, entry: string) =>
    new Error(
      `applyMiddlewareChain: contribution 1's guard group \`/auth/signin, /auth/signup, /auth/signout, /auth/signout/site-data, /auth/unlock\`'s route \`${route}\` mints a CSRF token, but the csrf policy's exclude entry \`${entry}\` skips it — narrow the entry so it leaves the route covered.`,
    );

  for (const { name, exclude, route, entry } of [
    { name: "the sign-out confirm page", exclude: ["/public/*", "/auth/signout"], route: "/auth/signout", entry: "/auth/signout" },
    { name: "the whole auth map, at its first leaf", exclude: ["/public/*", "/auth/*"], route: "/auth/signin", entry: "/auth/*" },
    {
      name: "a nested ceremony leaf of registerAuth",
      exclude: ["/auth/verify/passkey/finish"],
      route: "/auth/verify/passkey/finish",
      entry: "/auth/verify/passkey/finish",
    },
    {
      name: "one leaf of registerAccount",
      exclude: ["/public/*", "/account/recovery-codes/confirm"],
      route: "/account/recovery-codes/confirm",
      entry: "/account/recovery-codes/confirm",
    },
    {
      name: "a param leaf of registerAccount",
      exclude: ["/account/passkeys/:id/edit"],
      route: "/account/passkeys/:id/edit",
      entry: "/account/passkeys/:id/edit",
    },
    {
      name: "the elevation page registerAdmin maps outside the users group",
      exclude: ["/admin/elevate"],
      route: "/admin/elevate",
      entry: "/admin/elevate",
    },
    {
      name: "a param leaf of registerAdmin",
      exclude: ["/admin/users/:id/factors/reset"],
      route: "/admin/users/:id/factors/reset",
      entry: "/admin/users/:id/factors/reset",
    },
  ]) {
    it(`throws at registration on an exclude covering ${name}, naming the route and the entry`, () => {
      expect(() => mount(options, { csrfExclude: exclude })).toThrow(refusalOf(route, entry));
    });
  }

  it("mounts under an exclude beside the auth maps, and its sign-out confirm page mints a token the sign-out accepts", async () => {
    const app = mount(options, { csrfExclude: ["/public/*", "/authority/*", "/accounts", "/admin"] });
    const bindings = env();
    const confirm = await app.request("/auth/signout", {}, bindings);
    const html = await confirm.text();
    const cookie =
      confirm.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";
    const signout = await app.request(
      "/auth/signout",
      {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie },
        body: new URLSearchParams({ _csrf: attrOf(html, 'name="_csrf"', "value") }).toString(),
      },
      bindings,
    );

    expect({
      confirm: { status: confirm.status, title: /<title>([^<]*)<\/title>/.exec(html)?.[1] },
      signout: { status: signout.status, location: signout.headers.get("location") },
    }).toEqual({ confirm: { status: 200, title: "Sign out" }, signout: { status: 303, location: "/auth/signin" } });
  });
});

describe("the auth guard table under an app's overlapping `/account/*` group, with a csrf policy (BOUNDARIES §2c)", () => {
  const ceremonyPath = "/account/passkeys/register/begin";
  function ceremonyWorld(allowed = true) {
    const events: string[] = [];
    const counter: RateLimit = {
      limit: async ({ key }) => {
        events.push(`limit:${key}`);
        return { success: allowed };
      },
    };
    const slice: MiddlewareGuardGroup<MountEnv> = {
      paths: ["/account/*"],
      guards: [
        async (_context, next) => {
          events.push("slice-guard");
          return next();
        },
      ],
    };
    const app = mount(options, {
      guards: [slice],
      rateLimit: { ...FAKE_UNLIMITED_GROUPS, "account.passkeyCeremony": { binding: "LIMITER" } },
      trustCfHeaders: true,
    });
    mapHandler(app, "GET", "/test/mint", async (c) => new Response(await issueCsrfToken(c, ceremonyPath)));
    return { app, events, counter };
  }

  async function signedOutPost(world: ReturnType<typeof ceremonyWorld>, token: (minted: string) => string) {
    const bindings = { ...env(), LIMITER: world.counter };
    const minted = await world.app.request("/test/mint", {}, bindings);
    const cookie =
      minted.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";
    const csrf = token(await minted.text());
    const res = await world.app.request(
      ceremonyPath,
      {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          "CF-Connecting-IP": "203.0.113.7",
          "x-csrf-token": csrf,
          cookie,
        },
        body: "{}",
      },
      bindings,
    );
    return { status: res.status, body: await res.text(), events: world.events };
  }

  it("consults the passkey ceremony's limiter, then refuses a signed-out client's forged token 403 before any guard can answer 401", async () => {
    const res = await signedOutPost(ceremonyWorld(), () => "forged.token");
    expect({ ...res, body: JSON.parse(res.body) }).toEqual({
      status: 403,
      body: { type: "about:blank", title: "Forbidden", status: 403 },
      events: ["limit:203.0.113.7"],
    });
  });

  it("answers an over-limit ceremony POST a 429 problem+json before CSRF reads its forged token", async () => {
    const res = await signedOutPost(ceremonyWorld(false), () => "forged.token");
    expect({ ...res, body: JSON.parse(res.body) }).toEqual({
      status: 429,
      body: { type: "about:blank", title: "Too Many Requests", status: 429 },
      events: ["limit:203.0.113.7"],
    });
  });

  it("runs both groups' guards after verifying a valid token, so a signed-out client gets the 401 JSON", async () => {
    const res = await signedOutPost(ceremonyWorld(), (minted) => minted);
    expect({ status: res.status, body: JSON.parse(res.body), events: res.events }).toEqual({
      status: 401,
      body: { error: "Not signed in." },
      events: ["limit:203.0.113.7", "slice-guard"],
    });
  });
});

const CODE = "123456";

function memoryUsers(): UserStore & { readonly rows: readonly AuthUser[] } {
  const rows: AuthUser[] = [];
  return {
    rows,
    findById: async (id) => ok(rows.find((row) => row.id === id) ?? null),
    findByEmailKey: async (emailKey) => ok(rows.find((row) => row.emailKey === emailKey) ?? null),
    findByWebAuthnId: async () => ok(null),
    create: async (input, at) => {
      const row: AuthUser = {
        id: `018f0000-0000-7000-8000-${String(rows.length + 1).padStart(12, "0")}`,
        email: input.email,
        emailKey: input.emailKey,
        emailVerifiedAt: null,
        webauthnId: null,
        isAdmin: false,
        deactivatedAt: null,
        createdAt: at,
        updatedAt: at,
        emailChangeRequestedAt: null,
      };
      rows.push(row);
      return ok(row);
    },
    setWebAuthnIdIfAbsent: async () => ok(null),
    markEmailVerified: async (id, _emailKey, at) => {
      const row = rows.find((held) => held.id === id);
      if (row) rows[rows.indexOf(row)] = { ...row, emailVerifiedAt: at, updatedAt: at };
      return ok(row !== undefined);
    },
    claimEmailChange: () => Promise.resolve(ok(true)),
    changeEmail: async () => ok(true),
  };
}

function memoryFactors(): FactorStore {
  const rows: AuthFactor[] = [];
  return {
    listByUser: async (userId) => ok(rows.filter((row) => row.userId === userId)),
    find: async (userId, kind) => ok(rows.find((row) => row.userId === userId && row.kind === kind) ?? null),
    listConfirmedKinds: async (userId, kinds) =>
      ok(rows.filter((row) => row.userId === userId && kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
    enroll: async (input, at) => {
      const row: AuthFactor = {
        id: `f${rows.length + 1}`,
        userId: input.userId,
        kind: input.kind,
        secret: input.secret ?? null,
        lastCounter: null,
        failedAttempts: 0,
        failedTotal: 0,
        lockedAt: null,
        lastVerifiedAt: null,
        confirmedAt: input.confirmedAt ?? null,
        createdAt: at,
        updatedAt: at,
      };
      rows.push(row);
      return ok(row);
    },
    confirm: async ({ id, at }) => {
      const row = rows.find((held) => held.id === id);
      if (row) rows[rows.indexOf(row)] = { ...row, confirmedAt: at, updatedAt: at };
      return ok(row !== undefined);
    },
    countAttempt: async (userId, kind) =>
      ok({ factor: rows.find((row) => row.userId === userId && row.kind === kind) ?? null, lockStarted: false }),
    recordVerification: async () => ok(true),
    replaceSecret: async () => ok(true),
    countSecretsNotUnder: async () => ok(0),
    remove: async ({ id }) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index >= 0) rows.splice(index, 1);
      return index >= 0 ? ok("changed" as const) : ok("not-found" as const);
    },
  };
}

function memoryCredentials(credentials: AuthCredential[], enrollments: FactorStore): CredentialStore {
  const owned = (id: string, userId: string) => credentials.findIndex((held) => held.id === id && held.userId === userId);
  return {
    ...createFakeAuthCredentialStore(credentials),
    relabel: async (id, userId, label, at) => {
      const index = owned(id, userId);
      const row = credentials[index];
      if (row !== undefined) credentials[index] = { ...row, label, updatedAt: at };
      return ok(row !== undefined);
    },
    removeForUser: async (id, userId, at, origin) => {
      const index = owned(id, userId);
      if (index >= 0) credentials.splice(index, 1);
      const factor = await enrollments.find(userId, "passkey");
      if (factor.ok && factor.data !== null && !credentials.some((held) => held.userId === userId)) {
        await enrollments.remove({ id: factor.data.id, userId, at, origin, floor: [] });
      }
      return index >= 0 ? ok("changed" as const) : ok("not-found" as const);
    },
  };
}

function driveableFactor<kind extends AuthFactorKind>(kind: kind, store: FactorStore, credentials: AuthCredential[] = []): AuthFactorService<kind> {
  const base = {
    kind,
    capabilities: { stepUp: true },
    challengeTtlMs: 600_000,
    codeDigits: kind === "passkey" ? null : 6,
    codePeriodSeconds: null,
    reissueAfterMs: kind === "email-otp" ? 60_000 : null,
    createChallenge: async () => ok({ kind, expiresAt: 9_999_999 }),
    verifyChallenge: async (userId: string, presented: string, at: number) =>
      presented.includes(CODE) ? ok({ kind, userId, verifiedAt: at }) : err("unrecognized" as const),
    listEnrollments: async (userId: string) => {
      const found = await store.find(userId, kind);
      return found.ok ? ok(found.data ? [found.data] : []) : err(found.error);
    },
  };
  if (kind === "email-otp") return { ...base, enrollment: "implicit" };
  const challenge = { kind, expiresAt: 9_999_999, options: { secret: "JBSWY3DP", uri: `otpauth://totp/${kind}` } };
  const replacing = new Set<string>();
  const confirmedRow = async (userId: string) => {
    const held = await store.find(userId, kind);
    return held.ok ? held.data?.confirmedAt != null : null;
  };
  const app =
    kind === "totp-app"
      ? {
          peekEnrollment: async (userId: string) => {
            const held = await store.find(userId, kind);
            if (!held.ok) return err("unavailable" as const);
            if (held.data?.confirmedAt != null) return err("already-enrolled" as const);
            return ok(held.data === null ? null : challenge);
          },
          beginReplacement: async (userId: string) => {
            if (!(await confirmedRow(userId))) return err("not-enrolled" as const);
            replacing.add(userId);
            return ok(challenge);
          },
          peekReplacement: async (userId: string) => {
            if (!(await confirmedRow(userId))) return err("not-enrolled" as const);
            return ok(replacing.has(userId) ? challenge : null);
          },
          completeReplacement: async (userId: string, presented: string) => {
            const held = await store.find(userId, kind);
            if (!held.ok || held.data === null) return err("not-enrolled" as const);
            if (!replacing.has(userId)) return err("expired" as const);
            if (!presented.includes(CODE)) return err("unrecognized" as const);
            replacing.delete(userId);
            return ok(held.data);
          },
        }
      : {};
  return {
    ...base,
    ...app,
    enrollment: "explicit",
    beginEnrollment: async (userId: string, at: number) => {
      const held = await store.find(userId, kind);
      if (!held.ok) return err("unavailable" as const);
      if (!held.data) await store.enroll({ userId, kind, confirmedAt: null }, at);
      return ok(challenge);
    },
    completeEnrollment: async (userId: string, presented: string, at: number) => {
      if (!presented.includes(CODE)) return err("unrecognized" as const);
      const held = await store.find(userId, kind);
      if (!held.ok) return err("unavailable" as const);
      let row = held.data;
      if (row === null) {
        const created = await store.enroll({ userId, kind, confirmedAt: null }, at);
        if (!created.ok) return err("unavailable" as const);
        row = created.data;
      }
      await store.confirm({ id: row.id, userId, at, origin: { sessionTokenHash: null } });
      if (kind === "passkey") {
        const { nickname } = JSON.parse(presented) as { nickname: string | null };
        credentials.push(createFakeAuthCredential({ id: `c${credentials.length + 1}`, userId, label: nickname, createdAt: at, updatedAt: at }));
      }
      return ok({ ...row, confirmedAt: at });
    },
  };
}

async function enrollApp(ada: ReturnType<typeof visitor>): Promise<Response> {
  await ada.form("/auth/enroll/totp", {}, "/auth/enroll/totp/begin");
  return ada.form("/auth/enroll/totp", { code: CODE });
}

function urlOn(html: string, attr: "href" | "action", path: string): string {
  return (new RegExp(`\\s${attr}="(${path}[^"]*)"`).exec(html)?.[1] ?? "").replaceAll("&amp;", "&");
}

async function enrollAppFrom(ada: ReturnType<typeof visitor>, page: string): Promise<string> {
  const begun = await ada.form(page, {}, "/auth/enroll/totp/begin");
  const confirmed = await ada.form(begun.headers.get("location") ?? "", { code: CODE });
  return confirmed.headers.get("location") ?? "";
}

function flowMount(
  stepUp: AuthSecondFactorKind | null,
  {
    passkey = false,
    optionalApp = false,
    allMandatory = false,
    signOut,
    signoutClearsSiteData,
    returnParam,
    csrfNow,
    journey,
    windows = {},
  }: {
    readonly passkey?: boolean;
    readonly optionalApp?: boolean;
    readonly allMandatory?: boolean;
    readonly windows?: Pick<AuthGuardChainOptions["enrollment"], "stepUpMaxAgeMs" | "freshStepUpMaxAgeMs">;
    readonly signOut?: AuthWebOptions["signOut"];
    readonly signoutClearsSiteData?: boolean | undefined;
    readonly returnParam?: string | undefined;
    readonly csrfNow?: () => number;
    readonly journey?: AuthWebOptions["journey"];
  } = {},
): {
  readonly app: Forge<MountEnv>;
  readonly settle: () => Promise<void>;
  readonly advance: (ms: number) => void;
  readonly challenges: () => number;
  readonly sessions: ReturnType<typeof createFakeAuthSessionStore>;
  readonly holdFactor: (kind: AuthFactorKind) => Promise<void>;
  readonly factorRows: () => Promise<{ readonly kind: AuthFactorKind; readonly confirmed: boolean }[]>;
} {
  const users = memoryUsers();
  const sessions = createFakeAuthSessionStore(users.rows);
  const enrollments = memoryFactors();
  const credentials: AuthCredential[] = [];
  let clock = 1_750_000_000_000;
  const now = () => clock;
  const pending: Promise<unknown>[] = [];
  const defer = (work: Promise<unknown>) => void pending.push(work.catch(() => undefined));

  const kinds: readonly AuthSecondFactorKind[] = [
    ...(stepUp === null ? [] : [stepUp]),
    ...(passkey ? (["passkey"] as const) : []),
    ...(optionalApp ? (["totp-app"] as const) : []),
  ];
  const mandatory = allMandatory ? kinds : kinds.filter((kind) => kind === stepUp);
  const seconds = kinds.map((kind) => driveableFactor(kind, enrollments, credentials) as AuthSecondFactorService);
  const driven = driveableFactor("email-otp", enrollments) as AuthIdentifyingFactorService;
  let challenged = 0;
  const primary: AuthIdentifyingFactorService = {
    ...driven,
    createChallenge: (...args) => {
      challenged += 1;
      return driven.createChallenge(...args);
    },
  };
  const factors = createFactorRegistry(
    enrollments,
    seconds.length === 0 ? { primary } : { primary, second: createFakeSecondFactorOffering(seconds, mandatory) },
  );

  const otpState: OtpStateStore = {
    issue: () => Promise.resolve(ok({ status: "issued" as const })),
    countAttempt: () => Promise.resolve(ok({ state: null, ceilingReached: false })),
    read: () => Promise.resolve(ok(null)),
    discard: () => Promise.resolve(ok()),
    clear: () => Promise.resolve(ok(null)),
    unlock: () => Promise.resolve(ok(false)),
  };

  const flowServices = perRequestServices(async () => {
    const ring = await importAuthKeyRing(["d4536f2555836b0b1bdc536c56e6f7245a2e89dd20ff8df68ade3cf0e7f39a65"]);
    return createFakeAuthServices({
      users,
      sessions,
      credentials: memoryCredentials(credentials, enrollments),
      enrollments,
      factors,
      signin: createSigninFlow({ keys: ring, users, state: otpState, factors, defer }),
      signup: createSignupFlow({ users, factors, defer }),
    });
  });
  const flowOptions: AuthWebOptions<MountEnv> = {
    ...options,
    now,
    resolveServices: flowServices,
    signOut,
    signoutClearsSiteData,
    returnParam,
    ...(journey === undefined ? {} : { journey }),
  };

  const app = new Forge<MountEnv>(nullLogger);
  applyMiddlewareChain<MountEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
    session: createAnonymousSession<MountEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]), subject: "session", ...(csrfNow === undefined ? {} : { now: csrfNow }) },
    contributions: [
      createAuthGuards<MountEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services: flowServices, signinPath: paths.auth.signin(), now },
        web: flowOptions,
        enrollment: {
          factors: () => factors,
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.passkeys(),
          now,
          ...windows,
        },
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: FAKE_UNLIMITED_GROUPS,
        onRefuse: adminPage,
      }),
    ],
  });

  registerAuth(app, authMap, flowOptions);
  registerAccount(app, accountMap, flowOptions);
  registerAdmin(app, adminMap, flowOptions);

  app.use(
    "/app/*",
    requireAuth<MountEnv>({
      services: flowServices,
      signinPath: paths.auth.signin(),
      factors: () => factors,
      stepUpPath: paths.auth.verify.show(),
      now,
    }),
  );
  mapHandler(app, "GET", "/app/dashboard", () => new Response("dashboard"));

  return {
    app,
    settle: async () => {
      await Promise.all(pending.splice(0));
    },
    advance: (ms) => {
      clock += ms;
    },
    challenges: () => challenged,
    sessions,
    holdFactor: async (kind) => {
      for (const { id } of users.rows) await enrollments.enroll({ userId: id, kind, confirmedAt: clock }, clock);
    },
    factorRows: async () => {
      const listed = await Promise.all(users.rows.map(({ id }) => enrollments.listByUser(id)));
      return listed.flatMap((held) => (held.ok ? held.data.map(({ kind, confirmedAt }) => ({ kind, confirmed: confirmedAt !== null })) : []));
    },
  };
}

function visitor(mounted: ReturnType<typeof flowMount>, bindings: MountEnv) {
  const jar = new Map<string, string>();
  let cookie = "";

  function keep(res: Response): Response {
    for (const set of res.headers.getSetCookie()) {
      const [pair = ""] = set.split(";");
      const at = pair.indexOf("=");
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (/;\s*max-age=0\b/i.test(set) || value === "") jar.delete(name);
      else jar.set(name, value);
    }
    cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    return res;
  }

  const holds = (): readonly string[] => [...jar.keys()];

  async function get(path: string): Promise<Response> {
    const res = keep(await mounted.app.request(path, { headers: cookie === "" ? {} : { cookie } }, bindings));
    await mounted.settle();
    return res;
  }

  async function formOf(
    url: string,
    actionPath?: string,
  ): Promise<{ readonly action: string; readonly token: string; readonly challenge: string | undefined }> {
    const page = await get(url);
    const path = actionPath ?? new URL(url, "http://localhost").pathname;
    const html = await page.text();
    const block =
      html.split("<form").find((part) => new URL(/action="([^"]*)"/.exec(part)?.[1] ?? "/", "http://localhost").pathname === path) ?? "";
    const action = (/action="([^"]*)"/.exec(block)?.[1] ?? path).replaceAll("&amp;", "&");
    const token = /name="_csrf" value="([^"]+)"/.exec(block)?.[1] ?? "";
    const challenge = /data-action="([^"]+)"/.exec(block)?.[1];
    return { action, token, challenge };
  }

  async function post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}): Promise<Response> {
    const res = keep(
      await mounted.app.request(
        path,
        {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie, ...headers },
          body: new URLSearchParams(fields).toString(),
        },
        bindings,
      ),
    );
    await mounted.settle();
    return res;
  }

  async function form(url: string, fields: Record<string, string>, actionPath?: string): Promise<Response> {
    const { action, token, challenge } = await formOf(url, actionPath);
    if (challenge === undefined) return post(action, { ...fields, _csrf: token });
    createFakeAuthSiteverify(solvedTurnstile(challenge));
    return post(action, { ...fields, ...SOLVED_TURNSTILE_FIELD, _csrf: token });
  }

  async function json(path: string, token: string, payload: unknown): Promise<Response> {
    return keep(
      await mounted.app.request(
        path,
        {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/json", "x-csrf-token": token, cookie },
          body: JSON.stringify(payload),
        },
        bindings,
      ),
    );
  }

  async function contract(page: string) {
    const html = await (await get(page)).text();
    const attr = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1] ?? "";
    const [beginPath, beginToken, mode] = [attr(PASSKEY_OPTIONS_PATH_ATTR), attr(PASSKEY_OPTIONS_TOKEN_ATTR), attr(PASSKEY_MODE_ATTR)];
    const [finishPath, finishToken] = [attr(PASSKEY_VERIFY_PATH_ATTR), attr(PASSKEY_VERIFY_TOKEN_ATTR)];
    return {
      begin: () => json(beginPath, beginToken, { mode }),
      finish: (nickname?: string) => json(finishPath, finishToken, { credential: { id: CODE, response: { clientDataJSON: CODE } }, nickname }),
    };
  }

  async function ceremony(page: string, nickname?: string): Promise<Response> {
    const held = await contract(page);
    await held.begin();
    const res = await held.finish(nickname);
    await mounted.settle();
    return res;
  }

  async function hx(
    formHtml: string,
    method: "PATCH" | "POST",
    fields: Record<string, string> = {},
    contentType: string | null = "application/x-www-form-urlencoded",
  ): Promise<Response> {
    const headers = JSON.parse(attrOf(formHtml, 'data-slot="form"', "hx-headers").replaceAll("&quot;", '"')) as Record<string, string>;
    const typed = contentType === null ? {} : { "content-type": contentType };
    const res = keep(
      await mounted.app.request(
        attrOf(formHtml, 'data-slot="form"', `hx-${method.toLowerCase()}`),
        {
          method,
          headers: { ...headers, origin: "http://localhost", ...typed, "HX-Request": "true", cookie },
          body: new URLSearchParams(fields).toString(),
        },
        bindings,
      ),
    );
    await mounted.settle();
    return res;
  }

  async function beacon(html: string): Promise<Response> {
    const scope = `data-scope="${SITE_DATA_SCOPE}"`;
    const res = keep(
      await mounted.app.request(
        attrOf(html, scope, SITE_DATA_PATH_ATTR),
        {
          method: "POST",
          headers: {
            origin: "http://localhost",
            [attrOf(html, scope, SITE_DATA_CSRF_HEADER_ATTR)]: attrOf(html, scope, SITE_DATA_TOKEN_ATTR),
            cookie,
          },
          body: new URLSearchParams(),
        },
        bindings,
      ),
    );
    await mounted.settle();
    return res;
  }

  return { get, formOf, post, form, contract, ceremony, hx, beacon, holds, cookie: () => cookie };
}

describe("the form Content-Type every auth html route requires, driven through the mount", () => {
  type Leaf = { readonly method: string; readonly pattern: { readonly source: string } };
  const CEREMONY_MAPS = new Set(["ceremony", "passkeyCeremony"]);
  const formLeavesOf = (map: object): Leaf[] =>
    Object.entries(map).flatMap(([key, value]: [string, unknown]) => {
      if (typeof value === "object" && value !== null && "method" in value) return [value as Leaf];
      return CEREMONY_MAPS.has(key) ? [] : formLeavesOf(value as object);
    });
  const writes = [...formLeavesOf(authMap), ...formLeavesOf(accountMap), ...formLeavesOf(adminMap)]
    .filter((leaf) => leaf.method !== "GET")
    .map((leaf) => ({ method: leaf.method, url: leaf.pattern.source.replace(":id", "u1") }));
  const NON_FORM: Record<string, Record<string, string>> = {
    json: { "content-type": "application/json" },
    text: { "content-type": "text/plain" },
    untyped: {},
  };

  async function answers(headers: Record<string, string>) {
    const app = mount();
    return Promise.all(
      writes.map(async ({ method, url }) => {
        const res = await app.request(url, { method, headers: { origin: "http://localhost", ...headers }, body: "x" }, env());
        return [`${method} ${url}`, { status: res.status, body: await res.text() }] as const;
      }),
    );
  }

  it("walks a write on every html group, the three moved removes among them", () => {
    expect(writes.length).toBeGreaterThan(20);
    expect(writes.filter(({ url }) => url.endsWith("/remove"))).toEqual([
      { method: "POST", url: "/account/passkeys/u1/remove" },
      { method: "POST", url: "/account/totp/remove" },
      { method: "POST", url: "/admin/users/u1/remove" },
    ]);
  });

  for (const [kind, headers] of Object.entries(NON_FORM)) {
    it(`answers 415 to a ${kind} body on every one, before origin or CSRF reads it`, async () => {
      const refused = { status: 415, body: "Unsupported Media Type" };
      expect(await answers(headers)).toEqual(writes.map(({ method, url }) => [`${method} ${url}`, refused] as const));
    });
  }

  it("lets a urlencoded body past to the tokenless CSRF refusal on every one, which sign-out answers with its recovery redirect", async () => {
    const refusal = (write: string) => (write === "POST /auth/signout" ? { status: 303, body: "" } : { status: 403, body: "Forbidden" });
    expect(await answers({ "content-type": "application/x-www-form-urlencoded" })).toEqual(
      writes.map(({ method, url }) => [`${method} ${url}`, refusal(`${method} ${url}`)] as const),
    );
  });
});

describe("the auth groups' refusal hooks, driven through the mount (FORGE_ERRORS.md §3e)", () => {
  const CEREMONIES = ["/auth/verify/passkey/begin", "/auth/enroll/passkey/register/begin", "/account/passkeys/register/begin"];
  const PROBLEM = "application/problem+json; charset=utf-8";
  const htmlRefuse: RefuseHook<MountEnv> = (_c, refusal) =>
    new Response("<p>refused</p>", { status: refusal.status, headers: { "content-type": "text/html; charset=utf-8" } });
  const chainRefuse: RefuseHook<MountEnv> = (c, refusal) =>
    new Response(`chain refused ${c.url.pathname}`, { status: refusal.status, headers: { "content-type": "text/plain; charset=utf-8" } });

  function jsonPost(app: Forge<MountEnv>, path: string, bindings: MountEnv) {
    return app.request(
      path,
      {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          "CF-Connecting-IP": "203.0.113.7",
          "x-csrf-token": "forged.token",
        },
        body: "{}",
      },
      bindings,
    );
  }

  function formPost(app: Forge<MountEnv>, path: string, bindings: MountEnv, fields: Record<string, string>, cookie = "") {
    return app.request(
      path,
      {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/x-www-form-urlencoded",
          "CF-Connecting-IP": "203.0.113.7",
          ...(cookie === "" ? {} : { cookie }),
        },
        body: new URLSearchParams(fields).toString(),
      },
      bindings,
    );
  }

  async function answerOf(res: Response) {
    const type = res.headers.get("content-type");
    return { status: res.status, type, body: type === PROBLEM ? await res.json() : await res.text() };
  }

  it("answers a CSRF refusal on every JSON ceremony group with a 403 problem+json carrying no reason, though the auth groups were handed an HTML hook", async () => {
    const app = mount(options, { authRefuse: htmlRefuse });
    const bindings = env();

    const ceremonies = await Promise.all(CEREMONIES.map(async (path) => ({ path, ...(await answerOf(await jsonPost(app, path, bindings))) })));
    const signin = await answerOf(await formPost(app, "/auth/signin", bindings, { email: "ada@example.com", _csrf: "forged.token" }));

    expect({ ceremonies, signin }).toEqual({
      ceremonies: CEREMONIES.map((path) => ({ path, status: 403, type: PROBLEM, body: { type: "about:blank", title: "Forbidden", status: 403 } })),
      signin: { status: 403, type: "text/html; charset=utf-8", body: "<p>refused</p>" },
    });
  });

  it.each([
    {
      name: "an over-limit 429",
      counter: { limit: async () => ({ success: false }) } satisfies RateLimit,
      status: 429,
      title: "Too Many Requests",
    },
    {
      name: "a failed limiter's 503",
      counter: {
        limit: async () => {
          throw new Error("limiter down");
        },
      } satisfies RateLimit,
      status: 503,
      title: "Service Unavailable",
    },
  ])(
    "answers $name on every JSON ceremony group as problem+json carrying no reason, though the auth groups were handed an HTML hook",
    async ({ counter, status, title }) => {
      const limited = { binding: "LIMITER" };
      const app = mount(options, {
        authRefuse: htmlRefuse,
        rateLimit: {
          ...FAKE_UNLIMITED_GROUPS,
          auth: limited,
          "auth.verify.ceremony": limited,
          "auth.enroll.ceremony": limited,
          "account.passkeyCeremony": limited,
        },
        trustCfHeaders: true,
      });
      const bindings = { ...env(), LIMITER: counter };

      const ceremonies = await Promise.all(CEREMONIES.map(async (path) => ({ path, ...(await answerOf(await jsonPost(app, path, bindings))) })));
      const signin = await answerOf(await formPost(app, "/auth/signin", bindings, { email: "ada@example.com" }));

      expect({ ceremonies, signin }).toEqual({
        ceremonies: CEREMONIES.map((path) => ({ path, status, type: PROBLEM, body: { type: "about:blank", title, status } })),
        signin: { status, type: "text/html; charset=utf-8", body: "<p>refused</p>" },
      });
    },
  );

  it("sends a CSRF-refused sign-out POST to the confirm page when the auth groups were handed no hook, while the JSON groups still answer problem+json", async () => {
    const app = mount(options, { onRefuse: chainRefuse, authRefuse: null });
    const bindings = env();

    const signoutRes = await formPost(app, "/auth/signout", bindings, {});
    const signout = { ...(await answerOf(signoutRes)), location: signoutRes.headers.get("location") };
    const ceremony = await answerOf(await jsonPost(app, "/auth/verify/passkey/begin", bindings));

    expect({ signout, ceremony }).toEqual({
      signout: { status: 303, type: null, body: "", location: "/auth/signout" },
      ceremony: { status: 403, type: PROBLEM, body: { type: "about:blank", title: "Forbidden", status: 403 } },
    });
  });

  it("sends a CSRF-refused sign-out POST to the confirm page, while a POST no auth group covers is answered by the chain's hook", async () => {
    const app = mount(options, { onRefuse: chainRefuse });
    const ran: string[] = [];
    mapHandler(app, "POST", "/contact", (c) => {
      ran.push(c.url.pathname);
      return new Response("sent");
    });
    const bindings = env();
    const confirm = await app.request("/auth/signout", {}, bindings);
    const cookie =
      confirm.headers
        .getSetCookie()
        .find((value) => value.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";

    const signout = await formPost(app, "/auth/signout", bindings, {}, cookie);
    const contact = await formPost(app, "/contact", bindings, { message: "hello" }, cookie);

    expect({
      cookie: cookie !== "",
      signout: { status: signout.status, location: signout.headers.get("location"), body: await signout.text() },
      contact: { status: contact.status, location: contact.headers.get("location"), body: await contact.text() },
      ran,
    }).toEqual({
      cookie: true,
      signout: { status: 303, location: "/auth/signout", body: "" },
      contact: { status: 403, location: null, body: "chain refused /contact" },
      ran: [],
    });
  });

  it("passes an auth-group origin refusal the documented hook declines to the chain's hook, else to forge's plain-text default", async () => {
    const crossSite = { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example.com" } };

    const chained = await answerOf(await mount(options, { onRefuse: chainRefuse }).request("/auth/signin", crossSite, env()));
    const unhooked = await answerOf(await mount().request("/auth/signin", crossSite, env()));

    expect({ chained, unhooked }).toEqual({
      chained: { status: 403, type: "text/plain; charset=utf-8", body: "chain refused /auth/signin" },
      unhooked: { status: 403, type: null, body: "Forbidden" },
    });
  });

  it("keeps Retry-After on an over-limit 429 the documented hook declines", async () => {
    const app = mount(options, { rateLimit: { ...FAKE_UNLIMITED_GROUPS, auth: { binding: "LIMITER" } }, trustCfHeaders: true });
    const bindings = { ...env(), LIMITER: { limit: async () => ({ success: false }) } satisfies RateLimit };

    const res = await formPost(app, "/auth/signin", bindings, { email: "ada@example.com" });

    expect({ ...(await answerOf(res)), retryAfter: res.headers.get("retry-after") }).toEqual({
      status: 429,
      type: null,
      body: "Too many requests. Please try again later.",
      retryAfter: String(FAKE_RATE_LIMITS.LIMITER.period),
    });
  });

  it("passes a CSRF-refused sign-in POST the documented hook declines to the chain's hook, else to forge's plain-text default", async () => {
    const forged = { email: "ada@example.com", _csrf: "forged.token" };

    const chained = await answerOf(await formPost(mount(options, { onRefuse: chainRefuse }), "/auth/signin", env(), forged));
    const unhooked = await answerOf(await formPost(mount(), "/auth/signin", env(), forged));

    expect({ chained, unhooked }).toEqual({
      chained: { status: 403, type: "text/plain; charset=utf-8", body: "chain refused /auth/signin" },
      unhooked: { status: 403, type: null, body: "Forbidden" },
    });
  });

  it("answers the 503 of an absent limiter binding the documented hook declines with the chain's hook, else forge's default without Retry-After", async () => {
    const limited = { rateLimit: { ...FAKE_UNLIMITED_GROUPS, auth: { binding: "LIMITER" } }, trustCfHeaders: true };

    const chainedRes = await formPost(mount(options, { ...limited, onRefuse: chainRefuse }), "/auth/signin", env(), { email: "ada@example.com" });
    const unhookedRes = await formPost(mount(options, limited), "/auth/signin", env(), { email: "ada@example.com" });

    expect({
      chained: { ...(await answerOf(chainedRes)), retryAfter: chainedRes.headers.get("retry-after") },
      unhooked: { ...(await answerOf(unhookedRes)), retryAfter: unhookedRes.headers.get("retry-after") },
    }).toEqual({
      chained: { status: 503, type: "text/plain; charset=utf-8", body: "chain refused /auth/signin", retryAfter: null },
      unhooked: { status: 503, type: null, body: "Service Unavailable", retryAfter: null },
    });
  });
});

describe("a second factor, driven through the mount", () => {
  for (const stepUp of ["totp-app", "passkey"] as const) {
    it(`carries a visitor from sign-up to a guarded page with ${stepUp} as the second factor, without a loop`, async () => {
      const mounted = flowMount(stepUp);
      const bindings = env();
      const ada = visitor(mounted, bindings);

      expect((await ada.form("/auth/signup", { email: "ada@example.com" })).headers.get("location")).toBe("/auth/verify");
      const signedIn = await ada.form("/auth/verify", { code: CODE });
      expect(signedIn.status).toBe(303);
      const enrollAt = stepUp === "totp-app" ? "/auth/enroll/totp" : "/auth/enroll/passkey";
      expect(signedIn.headers.get("location")).toBe(enrollAt);

      expect((await ada.get("/account/factors")).headers.get("location")).toBe(`${enrollAt}?next=%2Faccount%2Ffactors`);

      const enrolled = stepUp === "totp-app" ? await enrollApp(ada) : await ada.ceremony(enrollAt);
      expect(enrolled.status).toBe(stepUp === "totp-app" ? 303 : 200);

      const settled = await ada.get("/account/factors");
      expect(settled.status).toBe(200);
      expect(/<title>([^<]*)<\/title>/.exec(await settled.text())?.[1]).toBe("Sign-in methods");

      const returning = visitor(mounted, bindings);
      await returning.form("/auth/signin", { email: "ada@example.com" });
      expect((await returning.form("/auth/verify", { code: CODE })).headers.get("location")).toBe("/auth/verify");
      expect((await returning.get("/account/factors")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Ffactors");
    });
  }

  it("returns a signed-in visitor to the page they were refused, not to the settled page", async () => {
    const mounted = flowMount("totp-app");
    const bindings = env();

    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);

    const returning = visitor(mounted, bindings);
    const refused = await returning.get("/app/dashboard");
    expect(refused.headers.get("location")).toBe("/auth/signin?next=%2Fapp%2Fdashboard");

    const started = await returning.form(refused.headers.get("location") ?? "", { email: "ada@example.com" });
    expect(started.headers.get("location")).toBe("/auth/verify?next=%2Fapp%2Fdashboard");

    const signedIn = await returning.form(started.headers.get("location") ?? "", { code: CODE });
    expect(signedIn.headers.get("location")).toBe("/auth/verify?next=%2Fapp%2Fdashboard");

    const stepped = await returning.form(signedIn.headers.get("location") ?? "", { code: CODE });
    expect(stepped.headers.get("location")).toBe("/account/recovery-codes?next=%2Fapp%2Fdashboard");
  });

  it("keeps the return-to across a resend", async () => {
    const mounted = flowMount("totp-app");
    const bindings = env();

    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);

    const returning = visitor(mounted, bindings);
    const refused = await returning.get("/app/dashboard");
    const started = await returning.form(refused.headers.get("location") ?? "", { email: "ada@example.com" });
    expect(started.headers.get("location")).toBe("/auth/verify?next=%2Fapp%2Fdashboard");

    const resent = await returning.form(started.headers.get("location") ?? "", {}, "/auth/verify/resend");
    expect(resent.headers.get("location")?.replace(/&resent=\d+$/, "&resent=<ms>")).toBe("/auth/verify?next=%2Fapp%2Fdashboard&resent=<ms>");

    const signedIn = await returning.form(resent.headers.get("location") ?? "", { code: CODE });
    const stepped = await returning.form(signedIn.headers.get("location") ?? "", { code: CODE });
    expect(stepped.headers.get("location")).toBe("/account/recovery-codes?next=%2Fapp%2Fdashboard");
  });

  it("sets no cookie answering a request that carries the token from before a step-up, so one answered late leaves the browser signed in", async () => {
    const mounted = flowMount("totp-app");
    const bindings = env();
    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    await ada.form("/auth/signout", {});
    await ada.form("/auth/signin", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const before = ada.cookie();
    expect((await ada.form("/auth/verify", { code: CODE })).status).toBe(303);

    const late = await mounted.app.request("/account/factors", { headers: { cookie: before } }, bindings);
    expect({
      late: [late.status, late.headers.get("location"), late.headers.getSetCookie()],
      browser: (await ada.get("/account/factors")).status,
    }).toEqual({ late: [302, "/auth/signin?next=%2Faccount%2Ffactors", []], browser: 200 });
  });

  it("sends a cookie copied before a sign-out or a revocation to sign-in each time it is presented, setting no cookie", async () => {
    const mounted = flowMount(null);
    const bindings = env();
    const present = async (cookie: string) => {
      const res = await mounted.app.request("/account/factors", { headers: { cookie } }, bindings);
      return [res.status, res.headers.get("location"), res.headers.getSetCookie()];
    };
    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const signedOut = ada.cookie();
    expect((await present(signedOut))[0]).toBe(200);
    await ada.form("/auth/signout", {});
    await ada.form("/auth/signin", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const revoked = ada.cookie();
    expect((await present(revoked))[0]).toBe(200);
    mounted.sessions.rows.clear();

    const refused = [302, "/auth/signin?next=%2Faccount%2Ffactors", []];
    expect([await present(signedOut), await present(signedOut), await present(revoked), await present(revoked)]).toEqual([
      refused,
      refused,
      refused,
      refused,
    ]);
  });

  it("refuses a `requireAuth`-only page to a session that signed in and ignored the step-up it owes", async () => {
    const mounted = flowMount("totp-app");
    const bindings = env();

    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);

    const returning = visitor(mounted, bindings);
    expect((await returning.form("/auth/signin", { email: "ada@example.com" })).headers.get("location")).toBe("/auth/verify");
    const signedIn = await returning.form("/auth/verify", { code: CODE });
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("location")).toBe("/auth/verify");

    const answerOf = async (res: Response) => ({ status: res.status, location: res.headers.get("location"), body: await res.text() });
    const refused = { status: 303, location: "/auth/verify?next=%2Fapp%2Fdashboard", body: "" };
    expect([await answerOf(await returning.get("/app/dashboard")), await answerOf(await returning.get("/app/dashboard"))]).toEqual([
      refused,
      refused,
    ]);
  });

  it("returns a session sent to verify by an owed step-up to the request it was refused, and refuses an off-origin `next`", async () => {
    const mounted = flowMount("totp-app");
    const bindings = env();

    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);

    const returning = visitor(mounted, bindings);
    await returning.form("/auth/signin", { email: "ada@example.com" });
    await returning.form("/auth/verify", { code: CODE });

    const authorize = "/app/dashboard?client_id=app&state=s1";
    const refused = await returning.get(authorize);
    const next = `next=${encodeURIComponent(authorize)}`;
    expect([refused.status, refused.headers.get("location")]).toEqual([303, `/auth/verify?${next}`]);

    const offOrigin = await returning.form("/auth/verify?next=https%3A%2F%2Fevil.example%2F", { code: CODE });
    expect(offOrigin.headers.get("location")).toBe("/account/recovery-codes");

    const stepped = await returning.form(refused.headers.get("location") ?? "", { code: CODE });
    expect(stepped.headers.get("location")).toBe(`/account/recovery-codes?${next}`);
  });

  for (const stepUp of ["passkey", "totp-app"] as const) {
    it(`carries a new account that must enroll ${stepUp} from the page it asked for, through sign-up, the emailed code and enrollment, back to that page`, async () => {
      const ada = visitor(flowMount(stepUp), env());
      const authorize = "/app/dashboard?client_id=app&state=s1";
      const next = `next=${encodeURIComponent(authorize)}`;
      const enrollAt = stepUp === "passkey" ? "/auth/enroll/passkey" : "/auth/enroll/totp";

      const refused = await ada.get(authorize);
      const signupAt = urlOn(await (await ada.get(refused.headers.get("location") ?? "")).text(), "href", "/auth/signup");
      const started = await ada.form(signupAt, { email: "ada@example.com" });
      const signedIn = await ada.form(started.headers.get("location") ?? "", { code: CODE });
      const enrollPage = signedIn.headers.get("location") ?? "";
      const detour = (await ada.get(`/auth/verify?${next}`)).headers.get("location");
      const landed =
        stepUp === "passkey"
          ? attrOf(await (await ada.get(enrollPage)).text(), PASSKEY_VERIFY_PATH_ATTR, PASSKEY_REDIRECT_ATTR).replaceAll("&amp;", "&")
          : await enrollAppFrom(ada, enrollPage);
      if (stepUp === "passkey") expect((await ada.ceremony(enrollPage)).status).toBe(200);
      const codesPage = await ada.get(landed);

      expect({
        signin: refused.headers.get("location"),
        signup: signupAt,
        verify: started.headers.get("location"),
        enroll: enrollPage,
        detour,
        landed,
        codes: [codesPage.status, urlOn(await codesPage.text(), "action", "/account/recovery-codes")],
        dashboard: await (await ada.get(authorize)).text(),
      }).toEqual({
        signin: `/auth/signin?${next}`,
        signup: `/auth/signup?${next}`,
        verify: `/auth/verify?${next}`,
        enroll: `${enrollAt}?${next}`,
        detour: `${enrollAt}?${next}`,
        landed: `/account/recovery-codes?${next}`,
        codes: [200, `/account/recovery-codes?${next}`],
        dashboard: "dashboard",
      });
    });
  }

  it.each([
    { first: "totp-app", second: "passkey", offered: { passkey: true } },
    { first: "passkey", second: "totp-app", offered: { optionalApp: true } },
  ] as const)("enrolls a mandatory $first and then a mandatory $second with no verify page between, keeping the return-to", async (scene) => {
    const mounted = flowMount(scene.first, { ...scene.offered, allMandatory: true });
    const ada = visitor(mounted, env());
    const next = "next=%2Fapp%2Fdashboard";
    const onwardFrom = async (kind: AuthSecondFactorKind, page: string): Promise<string> => {
      if (kind === "totp-app") return enrollAppFrom(ada, page);
      const html = await (await ada.get(page)).text();
      expect((await ada.ceremony(page)).status).toBe(200);
      return attrOf(html, PASSKEY_VERIFY_PATH_ATTR, PASSKEY_REDIRECT_ATTR).replaceAll("&amp;", "&");
    };

    const started = await ada.form(`/auth/signup?${next}`, { email: "ada@example.com" });
    const firstPage = (await ada.form(started.headers.get("location") ?? "", { code: CODE })).headers.get("location") ?? "";
    const secondPage = await onwardFrom(scene.first, firstPage);
    const landed = await onwardFrom(scene.second, secondPage);

    expect({ firstPage, secondPage, landed, codes: (await ada.get(landed)).status }).toEqual({
      firstPage: `${ENROLL_PAGES[scene.first]}?${next}`,
      secondPage: `${ENROLL_PAGES[scene.second]}?${next}`,
      landed: `/account/recovery-codes?${next}`,
      codes: 200,
    });
  });

  it("carries the return-to through an owed enrollment under a custom `AuthWebOptions.returnParam`, never under `next`", async () => {
    const ada = visitor(flowMount("totp-app", { returnParam: "back" }), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const back = "back=%2Faccount%2Fsessions";

    const refused = await ada.get("/account/sessions");
    const enrollPage = refused.headers.get("location") ?? "";
    const html = await (await ada.get(enrollPage)).text();
    const begun = await ada.form(enrollPage, {}, "/auth/enroll/totp/begin");
    const enrolled = await ada.form(begun.headers.get("location") ?? "", { code: CODE });

    expect({
      refused: [refused.status, enrollPage],
      begin: urlOn(html, "action", "/auth/enroll/totp/begin"),
      begun: begun.headers.get("location"),
      landed: enrolled.headers.get("location"),
    }).toEqual({
      refused: [303, `/auth/enroll/totp?${back}`],
      begin: `/auth/enroll/totp/begin?${back}`,
      begun: `/auth/enroll/totp?${back}`,
      landed: `/account/recovery-codes?${back}`,
    });
  });

  it("refuses an off-origin `next` at every hop of a new account's enrollment, landing it on the settled pages instead", async () => {
    const ada = visitor(flowMount("passkey"), env());

    for (const offOrigin of ["https://evil.example/", "//evil.example/", "/\\evil.example/"]) {
      const asked = `next=${encodeURIComponent(offOrigin)}`;
      const signupAt = urlOn(await (await ada.get(`/auth/signin?${asked}`)).text(), "href", "/auth/signup");
      expect(signupAt).toBe("/auth/signup");
    }

    const started = await ada.form("/auth/signup?next=https%3A%2F%2Fevil.example%2F", { email: "ada@example.com" });
    const signedIn = await ada.form(started.headers.get("location") ?? "", { code: CODE });
    const enrollPage = await (await ada.get("/auth/enroll/passkey?next=%2F%2Fevil.example%2F")).text();

    expect({
      verify: started.headers.get("location"),
      enroll: signedIn.headers.get("location"),
      enrolled: attrOf(enrollPage, PASSKEY_VERIFY_PATH_ATTR, PASSKEY_REDIRECT_ATTR),
      detour: (await ada.get("/auth/verify?next=https%3A%2F%2Fevil.example%2F")).headers.get("location"),
    }).toEqual({ verify: "/auth/verify", enroll: "/auth/enroll/passkey", enrolled: "/account/recovery-codes", detour: "/auth/enroll/passkey" });
  });

  it("presents the verify page as a step-up rather than a sign-in once a session owes one", async () => {
    const mounted = flowMount("totp-app");
    const ada = visitor(mounted, env());

    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    await ada.form("/auth/signout", {});
    await ada.form("/auth/signin", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });

    const page = await (await ada.get("/auth/verify")).text();
    expect(textOf(page, "p", 'data-slot="auth-step-description"')).toBe(
      "Open your authenticator app and enter the code it shows — nothing is sent by email.",
    );
  });
});

const ENROLL_PAGES = { "totp-app": "/auth/enroll/totp", passkey: "/auth/enroll/passkey" } as const;

async function follow(ada: ReturnType<typeof visitor>, from: string) {
  let at = from;
  for (let hop = 0; hop < 10; hop += 1) {
    const res = await ada.get(at);
    const location = res.headers.get("location");
    if (location === null) return { at, path: new URL(at, "http://localhost").pathname, status: res.status, html: await res.text() };
    at = location;
  }
  return { at, path: "a redirect loop", status: 0, html: "" };
}

describe("a sign-in gone stale before its first second factor, driven through the mount", () => {
  const EXPIRED = 'data-ref="signin-expired"';

  async function signedUp(mounted: ReturnType<typeof flowMount>) {
    mapHandler(mounted.app, "GET", "/cart", (c) => {
      const session = sessionCtx.get(c);
      const add = c.url.searchParams.get("add");
      if (add !== null) session.set("cart", add);
      return Response.json({ cart: session.get("cart") ?? null });
    });
    const bindings = env();
    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const cart = async (query = ""): Promise<unknown> => (await ada.get(`/cart${query}`)).json();
    await cart("?add=books");
    return { ada, bindings, cart };
  }

  for (const kind of ["totp-app", "passkey"] as const) {
    const enroll = ENROLL_PAGES[kind];

    for (const from of [`${enroll}?next=%2Fapp%2Fdashboard`, "/account", "/auth/verify", "/auth/signin", "/auth/signup"]) {
      it(`ends at a sign-in form from ${from}, owing ${kind}`, async () => {
        const mounted = flowMount(kind);
        const { ada, cart } = await signedUp(mounted);
        mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);

        const landed = await follow(ada, from);

        expect({
          page: [landed.path, landed.status],
          notice: elementsOf(landed.html, "div", EXPIRED).length,
          address: landed.html.includes("ada@example.com"),
          sessions: mounted.sessions.rows.size,
          cart: await cart(),
        }).toEqual({ page: ["/auth/signin", 200], notice: 1, address: false, sessions: 0, cart: { cart: "books" } });
      });
    }

    it(`carries a new sign-in through enrolling ${kind} to the page first asked for`, async () => {
      const mounted = flowMount(kind);
      const { ada } = await signedUp(mounted);
      mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);

      const signin = await follow(ada, `${enroll}?next=%2Fapp%2Fdashboard`);
      const started = await ada.form(signin.at, { email: "ada@example.com" });
      const signedIn = await ada.form(started.headers.get("location") ?? "", { code: CODE });
      const page = signedIn.headers.get("location") ?? "";
      const enrolled = kind === "passkey" ? (await ada.ceremony(page)).status : await enrollAppFrom(ada, page);

      expect({ page, enrolled, landed: (await follow(ada, "/app/dashboard")).html, rows: await mounted.factorRows() }).toEqual({
        page: `${enroll}?next=%2Fapp%2Fdashboard`,
        enrolled: kind === "passkey" ? 200 : "/account/recovery-codes?next=%2Fapp%2Fdashboard",
        landed: "dashboard",
        rows: [{ kind, confirmed: true }],
      });
    });

    it(`leaves the ended session's cookie dead, owing ${kind}`, async () => {
      const mounted = flowMount(kind);
      const { ada, bindings } = await signedUp(mounted);
      const held = ada.cookie();
      mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);
      await ada.get(enroll);

      const res = await mounted.app.request("/app/dashboard", { headers: { cookie: held } }, bindings);
      expect([res.status, res.headers.get("location")]).toEqual([302, "/auth/signin?next=%2Fapp%2Fdashboard"]);
    });

    it(`answers 503 and keeps the session when its row cannot be deleted, owing ${kind}`, async () => {
      const mounted = flowMount(kind);
      const { ada } = await signedUp(mounted);
      mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);
      const { remove } = mounted.sessions;
      mounted.sessions.remove = async () => err(new AuthStoreError("unavailable", "auth.sessions.remove"));

      const failed = (await ada.get(enroll)).status;
      const rows = mounted.sessions.rows.size;
      mounted.sessions.remove = remove;

      expect([failed, rows, (await ada.get("/auth/verify")).headers.get("location")]).toEqual([503, 1, enroll]);
    });

    it(`never ends a session inside the window, holding a factor or owing nothing, where ${kind} is offered`, async () => {
      const inside = flowMount(kind);
      const { ada: fresh } = await signedUp(inside);
      inside.advance(AUTH_FRESH_STEP_UP_MS - 1);
      const freshPage = await follow(fresh, enroll);

      const held = flowMount(kind);
      const { ada: holder } = await signedUp(held);
      await held.holdFactor("recovery-code");
      held.advance(AUTH_FRESH_STEP_UP_MS + 1);
      const holderPage = await follow(holder, enroll);

      const settled = flowMount(null, { passkey: kind === "passkey", optionalApp: kind === "totp-app" });
      const { ada: owesNothing } = await signedUp(settled);
      settled.advance(AUTH_FRESH_STEP_UP_MS + 1);
      await follow(owesNothing, enroll);

      expect({
        fresh: [freshPage.path, freshPage.status, inside.sessions.rows.size],
        holder: [holderPage.path, holderPage.status, held.sessions.rows.size],
        settled: settled.sessions.rows.size,
      }).toEqual({ fresh: [enroll, 200, 1], holder: ["/auth/verify", 200, 1], settled: 1 });
    });
  }

  it("ends the session from the authenticator-app begin and confirm POSTs too, back to the page first asked for", async () => {
    for (const action of ["/auth/enroll/totp/begin", "/auth/enroll/totp"]) {
      const mounted = flowMount("totp-app");
      const { ada } = await signedUp(mounted);
      const page = "/auth/enroll/totp?next=%2Fapp%2Fdashboard";
      if (action === "/auth/enroll/totp") await ada.form(page, {}, "/auth/enroll/totp/begin");
      const form = await ada.formOf(page, action);
      mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);
      const res = await ada.post(form.action, { code: CODE, _csrf: form.token });
      expect([action, res.status, res.headers.get("location"), mounted.sessions.rows.size]).toEqual([
        action,
        303,
        "/auth/signin?next=%2Fapp%2Fdashboard&expired=1",
        0,
      ]);
    }
  });

  it("ends the session from the passkey ceremony with its usual refusal, and answers 503 keeping it when the delete fails", async () => {
    const mounted = flowMount("passkey");
    const { ada } = await signedUp(mounted);
    const held = await ada.contract("/auth/enroll/passkey");
    mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);
    const { remove } = mounted.sessions;
    mounted.sessions.remove = async () => err(new AuthStoreError("unavailable", "auth.sessions.remove"));
    const failed = [(await held.begin()).status, mounted.sessions.rows.size];
    mounted.sessions.remove = remove;
    const refused = await held.begin();

    expect({ failed, refused: [refused.status, await refused.json()], rows: mounted.sessions.rows.size }).toEqual({
      failed: [503, 1],
      refused: [403, { error: "This change needs a fresh verification." }],
      rows: 0,
    });
  });
});

describe("one second factor held and another owed, driven through the mount", () => {
  const HOUR = 3_600_000;
  const scenes = [
    { held: "totp-app", owed: "passkey", options: { optionalApp: true } },
    { held: "passkey", owed: "totp-app", options: { passkey: true } },
  ] as const;
  const windows = [
    { name: "the default windows", windows: {}, wait: AUTH_FRESH_STEP_UP_MS + 1 },
    { name: "an ordinary window shorter than the fresh one", windows: { stepUpMaxAgeMs: 5 * 60_000 }, wait: 6 * 60_000 },
    { name: "a longer fresh window, once it passes", windows: { freshStepUpMaxAgeMs: HOUR }, wait: HOUR + 1 },
    { name: "a shorter fresh window", windows: { freshStepUpMaxAgeMs: 60_000 }, wait: 60_001 },
  ] as const;

  for (const { held, owed, options: offered } of scenes) {
    for (const window of windows) {
      it(`asks for the held ${held}, then renders the ${owed} enrollment, under ${window.name}`, async () => {
        const mounted = flowMount(owed, { ...offered, windows: window.windows });
        const ada = visitor(mounted, env());
        await ada.form("/auth/signup", { email: "ada@example.com" });
        await ada.form("/auth/verify", { code: CODE });
        await mounted.holdFactor(held);
        const prove = (page: string) => (held === "passkey" ? ada.ceremony(page) : ada.form(page, { code: CODE }));
        await prove("/auth/verify");
        const before = await follow(ada, ENROLL_PAGES[owed]);
        mounted.advance(window.wait);

        const asked = await follow(ada, `${ENROLL_PAGES[owed]}?next=%2Fapp%2Fdashboard`);
        const proved = await prove(asked.at);
        const onward =
          held === "passkey"
            ? attrOf(asked.html, PASSKEY_VERIFY_PATH_ATTR, PASSKEY_REDIRECT_ATTR).replaceAll("&amp;", "&")
            : (proved.headers.get("location") ?? "");
        const enrollment = await follow(ada, onward);

        expect({
          before: [before.path, before.status],
          asked: [asked.path, asked.status, attrOf(asked.html, PASSKEY_VERIFY_PATH_ATTR, PASSKEY_MODE_ATTR) !== ""],
          enrollment: [enrollment.at, enrollment.status],
          sessions: mounted.sessions.rows.size,
        }).toEqual({
          before: [ENROLL_PAGES[owed], 200],
          asked: ["/auth/verify", 200, held === "passkey"],
          enrollment: [`${ENROLL_PAGES[owed]}?next=%2Fapp%2Fdashboard`, 200],
          sessions: 1,
        });
      });
    }
  }

  it.each([
    { name: "a longer fresh window still holds", freshStepUpMaxAgeMs: HOUR },
    { name: "`null` leaves the fresh window unbounded", freshStepUpMaxAgeMs: null },
  ])("forwards verify to the enrollment while $name", async ({ freshStepUpMaxAgeMs }) => {
    const mounted = flowMount("passkey", { optionalApp: true, windows: { freshStepUpMaxAgeMs } });
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await mounted.holdFactor("totp-app");
    await ada.form("/auth/verify", { code: CODE });
    mounted.advance(AUTH_FRESH_STEP_UP_MS + 1);
    const landed = await follow(ada, "/auth/verify");
    expect([landed.path, landed.status]).toEqual(["/auth/enroll/passkey", 200]);
  });
});

describe("a sign-out whose token aged past the policy's day, driven through the mount", () => {
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const DASHBOARD = [200, null] as const;
  const SIGNED_OUT = [302, "/auth/signin?next=%2Fapp%2Fdashboard"] as const;

  function csrfClock(): { readonly now: () => number; readonly advance: (ms: number) => void } {
    const start = 1_750_000_000_000;
    let at = start;
    return { now: () => at, advance: (ms) => void (at = start + ms) };
  }

  function answerOf(res: Response): readonly [number, string | null] {
    return [res.status, res.headers.get("location")];
  }

  async function signedInAda(csrfNow = csrfClock().now) {
    const ada = visitor(flowMount("totp-app", { csrfNow }), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    expect(answerOf(await ada.get("/app/dashboard"))).toEqual(DASHBOARD);
    return ada;
  }

  it("sends a sign-out a minute past a day to the confirm page, keeps the session, and signs out from that page's form", async () => {
    const { now, advance } = csrfClock();
    const ada = await signedInAda(now);
    const { token } = await ada.formOf("/auth/signout");
    advance(DAY + MINUTE);

    const refused = answerOf(await ada.post("/auth/signout", { _csrf: token }));
    const kept = answerOf(await ada.get("/app/dashboard"));
    const confirm = await ada.get("/auth/signout");
    const confirmPage = { status: confirm.status, title: /<title>([^<]*)<\/title>/.exec(await confirm.text())?.[1] };
    const signedOut = answerOf(await ada.form("/auth/signout", {}));
    const after = answerOf(await ada.get("/app/dashboard"));

    expect({ refused, kept, confirmPage, signedOut, after }).toEqual({
      refused: [303, "/auth/signout"],
      kept: DASHBOARD,
      confirmPage: { status: 200, title: "Sign out" },
      signedOut: [303, "/auth/signin"],
      after: SIGNED_OUT,
    });
  });

  it("signs out directly a minute short of a day", async () => {
    const { now, advance } = csrfClock();
    const ada = await signedInAda(now);
    const { token } = await ada.formOf("/auth/signout");
    advance(DAY - MINUTE);

    const signedOut = answerOf(await ada.post("/auth/signout", { _csrf: token }));
    const after = answerOf(await ada.get("/app/dashboard"));

    expect({ signedOut, after }).toEqual({ signedOut: [303, "/auth/signin"], after: SIGNED_OUT });
  });

  it("answers an htmx sign-out a minute past a day with a 204 carrying HX-Redirect to the confirm page, and keeps the session", async () => {
    const { now, advance } = csrfClock();
    const ada = await signedInAda(now);
    const { token } = await ada.formOf("/auth/signout");
    advance(DAY + MINUTE);

    const res = await ada.post("/auth/signout", { _csrf: token }, { "HX-Request": "true" });
    const refused = { status: res.status, location: res.headers.get("location"), hxRedirect: res.headers.get("hx-redirect") };
    const kept = answerOf(await ada.get("/app/dashboard"));

    expect({ refused, kept }).toEqual({ refused: { status: 204, location: null, hxRedirect: "/auth/signout" }, kept: DASHBOARD });
  });

  it("answers a non-administrator's GET of an admin page with the documented hook's page", async () => {
    const ada = await signedInAda();

    const res = await ada.get("/admin/users");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "<p>Administrators only.</p>" });
  });

  it("never ends a session on a GET of the sign-out path", async () => {
    const ada = await signedInAda();

    const page = await ada.get("/auth/signout");
    const kept = answerOf(await ada.get("/app/dashboard"));

    expect({ status: page.status, kept }).toEqual({ status: 200, kept: DASHBOARD });
  });

  it("still refuses a stale or missing token on a POST other than the sign-out at 403", async () => {
    const { now, advance } = csrfClock();
    const anonymous = visitor(flowMount("totp-app", { csrfNow: now }), env());
    const { token } = await anonymous.formOf("/auth/signin");
    advance(DAY + MINUTE);

    const stale = await anonymous.post("/auth/signin", { email: "ada@example.com", _csrf: token });
    const missing = await anonymous.post("/auth/signin", { email: "ada@example.com" });

    expect([
      { status: stale.status, body: await stale.text() },
      { status: missing.status, body: await missing.text() },
    ]).toEqual([
      { status: 403, body: "Forbidden" },
      { status: 403, body: "Forbidden" },
    ]);
  });
});

describe("a sign-in form left open while another tab signed in, driven through the mount", () => {
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  const RETURNING = "/auth/signin?next=%2Fapp%2Fdashboard";
  const SIGNING_UP = "/auth/signup?next=%2Fapp%2Fdashboard";
  const SETTLED = paths.account.passkeys();

  function answerOf(res: Response): readonly [number, string | null] {
    return [res.status, res.headers.get("location")];
  }

  function probed(mounted: ReturnType<typeof flowMount>) {
    mapHandler(mounted.app, "GET", "/probe", (c) => {
      const session = sessionCtx.get(c);
      return Response.json({ pending: session.get(AUTH_PENDING_SIGNIN_SESSION_KEY) ?? null, signedIn: hasAuthSessionToken(session) });
    });
    mapHandler(mounted.app, "GET", "/mint", async (c) => new Response(await issueCsrfToken(c, "/auth/signin")));
    return mounted;
  }

  async function mintedFor(ada: ReturnType<typeof visitor>) {
    return { action: RETURNING, token: await (await ada.get("/mint")).text() };
  }

  async function signedUpThenOut(mounted: ReturnType<typeof flowMount>) {
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await ada.form("/auth/signout", {});
    return ada;
  }

  async function signedInAda(mounted = probed(flowMount(null))) {
    const ada = await signedUpThenOut(mounted);
    await ada.form("/auth/signin", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    return ada;
  }

  async function probeOf(ada: ReturnType<typeof visitor>) {
    return (await (await ada.get("/probe")).json()) as { pending: unknown; signedIn: boolean };
  }

  it("sends the stale form's POST back to the sign-in page, which forwards to where it was going, starting no sign-in", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedUpThenOut(mounted);
    const stale = await ada.formOf(RETURNING);
    await ada.form(RETURNING, { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const before = { probe: await probeOf(ada), challenges: mounted.challenges() };

    const posted = answerOf(await ada.post(stale.action, { email: "ada@example.com", _csrf: stale.token }));
    const after = { probe: await probeOf(ada), challenges: mounted.challenges() };
    const followed = answerOf(await ada.get(posted[1] ?? ""));
    const landed = answerOf(await ada.get(followed[1] ?? ""));

    expect({ action: stale.action, posted, followed, landed, unchanged: after, before }).toEqual({
      action: RETURNING,
      posted: [303, RETURNING],
      followed: [303, "/app/dashboard"],
      landed: [200, null],
      unchanged: before,
      before: { probe: { pending: null, signedIn: true }, challenges: before.challenges },
    });
  });

  it("answers a token minted by another visitor, posted by signed-in Ada, the same way, leaving her session as it was", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedInAda(mounted);
    const other = visitor(mounted, env());
    const foreign = await other.formOf(RETURNING);
    const before = { probe: await probeOf(ada), challenges: mounted.challenges() };

    const posted = answerOf(await ada.post(foreign.action, { email: "eve@example.com", _csrf: foreign.token }));

    expect({
      posted,
      after: { probe: await probeOf(ada), challenges: mounted.challenges() },
      dashboard: answerOf(await ada.get("/app/dashboard")),
    }).toEqual({ posted: [303, RETURNING], after: before, dashboard: [200, null] });
  });

  it("still refuses a cross-site sign-in POST from a signed-in visitor at the origin check", async () => {
    const ada = await signedInAda();
    const { action, token } = await mintedFor(ada);

    const foreignOrigin = await ada.post(action, { email: "ada@example.com", _csrf: token }, { origin: "https://evil.example" });
    const crossSite = await ada.post(action, { email: "ada@example.com", _csrf: token }, { "sec-fetch-site": "cross-site" });

    expect([
      { status: foreignOrigin.status, body: await foreignOrigin.text() },
      { status: crossSite.status, body: await crossSite.text() },
    ]).toEqual([
      { status: 403, body: "Forbidden" },
      { status: 403, body: "Forbidden" },
    ]);
  });

  it("still refuses a signed-in visitor's sign-in POST with a missing, expired or tampered token at 403", async () => {
    const start = 1_750_000_000_000;
    let at = start;
    const ada = await signedInAda(probed(flowMount(null, { csrfNow: () => at })));
    const { action, token } = await mintedFor(ada);
    const [payload = "", signature = ""] = token.split(".");
    const flipped = signature[0] === "A" ? "B" : "A";
    const tampered = `${payload}.${flipped}${signature.slice(1)}`;

    const missing = await ada.post(action, { email: "ada@example.com" });
    const forged = await ada.post(action, { email: "ada@example.com", _csrf: tampered });
    at = start + DAY + MINUTE;
    const expired = await ada.post(action, { email: "ada@example.com", _csrf: token });

    expect(await Promise.all([missing, forged, expired].map(async (res) => ({ status: res.status, body: await res.text() })))).toEqual([
      { status: 403, body: "Forbidden" },
      { status: 403, body: "Forbidden" },
      { status: 403, body: "Forbidden" },
    ]);
  });

  it("forwards a signed-in GET of the sign-in page asking for no return-to, an unsafe one, or itself to the settled page", async () => {
    const ada = await signedInAda();
    const asked = ["/auth/signin", "/auth/signin?next=https%3A%2F%2Fevil.example", "/auth/signin?next=%2Fauth%2Fsignin%3Fnext%3D%252Fapp"];

    const answers: (readonly [number, string | null])[] = [];
    for (const path of asked) answers.push(answerOf(await ada.get(path)));

    expect(answers).toEqual(asked.map(() => [303, SETTLED]));
  });

  it("renders the form to a GET whose session row was revoked", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedInAda(mounted);
    mounted.sessions.rows.clear();

    const res = await ada.get(RETURNING);

    expect({ status: res.status, title: /<title>([^<]*)<\/title>/.exec(await res.text())?.[1] }).toEqual({ status: 200, title: "Sign in" });
  });

  it("forwards a signed-in visitor's GET of the sign-up page to the settled page", async () => {
    const ada = await signedInAda();

    const res = await ada.get("/auth/signup");

    expect(answerOf(res)).toEqual([303, SETTLED]);
  });

  it("answers 503 on the sign-in page to a token holder while the session store is down", async () => {
    const { bindings } = hybridEnv();
    const stores = switchableSessionStores();
    const ada = browser(hybridMount("cookie", hybridServicesOver(stores.factory)), bindings);
    await ada.signIn("ada@example.com");
    stores.outage.down = true;

    const res = await ada.get("/auth/signin");

    expect({ status: res.status, body: await res.text(), asked: stores.outage.asked }).toEqual({
      status: 503,
      body: "Service Unavailable",
      asked: ["resolve"],
    });
  });

  it("refuses at the origin check a cross-site sign-in POST carrying another session's token, which a same-origin POST would recover", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedInAda(mounted);
    const foreign = await visitor(mounted, env()).formOf(RETURNING);
    const before = mounted.challenges();

    const answers: { status: number; location: string | null; body: string }[] = [];
    for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }, {}]) {
      const res = await ada.post(foreign.action, { email: "ada@example.com", _csrf: foreign.token }, headers);
      answers.push({ status: res.status, location: res.headers.get("location"), body: await res.text() });
    }

    expect({ answers, started: mounted.challenges() - before, probe: await probeOf(ada) }).toEqual({
      answers: [
        { status: 403, location: null, body: "Forbidden" },
        { status: 403, location: null, body: "Forbidden" },
        { status: 303, location: RETURNING, body: "" },
      ],
      started: 0,
      probe: { pending: null, signedIn: true },
    });
  });

  it("still refuses at 403 another session's token minted for the sign-up path, or aged past the policy's day, posted to sign-in", async () => {
    const start = 1_750_000_000_000;
    let at = start;
    const mounted = probed(flowMount(null, { csrfNow: () => at }));
    const ada = await signedInAda(mounted);
    const other = visitor(mounted, env());
    const signup = await other.formOf("/auth/signup");
    const signin = await other.formOf(RETURNING);
    const before = mounted.challenges();

    const misrouted = await ada.post(RETURNING, { email: "ada@example.com", _csrf: signup.token });
    at = start + DAY + MINUTE;
    const expired = await ada.post(signin.action, { email: "ada@example.com", _csrf: signin.token });

    expect({
      answers: await Promise.all(
        [misrouted, expired].map(async (res) => ({ status: res.status, location: res.headers.get("location"), body: await res.text() })),
      ),
      started: mounted.challenges() - before,
    }).toEqual({
      answers: [
        { status: 403, location: null, body: "Forbidden" },
        { status: 403, location: null, body: "Forbidden" },
      ],
      started: 0,
    });
  });

  it("sends a signed-in visitor's sign-up POST carrying another session's token back to the sign-up page, which forwards", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedInAda(mounted);
    const foreign = await visitor(mounted, env()).formOf(SIGNING_UP);
    const before = mounted.challenges();

    const posted = answerOf(await ada.post(foreign.action, { email: "eve@example.com", _csrf: foreign.token }));
    const followed = answerOf(await ada.get(posted[1] ?? ""));

    expect({ posted, followed, started: mounted.challenges() - before }).toEqual({
      posted: [303, SIGNING_UP],
      followed: [303, "/app/dashboard"],
      started: 0,
    });
  });

  it("sends a sign-up form left open while another tab signed in back to the sign-up page, which forwards, creating no account and sending no code", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedUpThenOut(mounted);
    const stale = await ada.formOf(SIGNING_UP);
    await ada.form(RETURNING, { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const before = { probe: await probeOf(ada), challenges: mounted.challenges() };

    const posted = answerOf(await ada.post(stale.action, { email: "eve@example.com", _csrf: stale.token }));
    const after = { probe: await probeOf(ada), challenges: mounted.challenges() };
    const followed = answerOf(await ada.get(posted[1] ?? ""));
    const landed = answerOf(await ada.get(followed[1] ?? ""));
    const eve = visitor(mounted, env());
    const eveSignup = answerOf(await eve.form("/auth/signup", { email: "eve@example.com" }));

    expect({ action: stale.action, posted, followed, landed, unchanged: after, before, eveSignup }).toEqual({
      action: SIGNING_UP,
      posted: [303, SIGNING_UP],
      followed: [303, "/app/dashboard"],
      landed: [200, null],
      unchanged: before,
      before: { probe: { pending: null, signedIn: true }, challenges: before.challenges },
      eveSignup: [303, "/auth/verify"],
    });
  });

  it("sends a sign-in form left open while another tab signed in and out back to the sign-in page, whose fresh form then signs in", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedUpThenOut(mounted);
    const stale = await ada.formOf(RETURNING);
    await ada.form(RETURNING, { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await ada.form("/auth/signout", {});
    const before = mounted.challenges();

    const posted = answerOf(await ada.post(stale.action, { email: "ada@example.com", _csrf: stale.token }));
    const started = mounted.challenges() - before;
    const page = await ada.get(posted[1] ?? "");
    const rendered = { status: page.status, title: /<title>([^<]*)<\/title>/.exec(await page.text())?.[1] };
    const resubmitted = answerOf(await ada.form(RETURNING, { email: "ada@example.com" }));
    const verified = answerOf(await ada.form(resubmitted[1] ?? "", { code: CODE }));

    expect({ posted, started, rendered, resubmitted, verified, probe: await probeOf(ada) }).toEqual({
      posted: [303, RETURNING],
      started: 0,
      rendered: { status: 200, title: "Sign in" },
      resubmitted: [303, "/auth/verify?next=%2Fapp%2Fdashboard"],
      verified: [303, "/app/dashboard"],
      probe: { pending: null, signedIn: true },
    });
  });

  it("refuses at the origin check a cross-site sign-up POST from a form left open while another tab signed in", async () => {
    const mounted = probed(flowMount(null));
    const ada = await signedUpThenOut(mounted);
    const stale = await ada.formOf(SIGNING_UP);
    await ada.form(RETURNING, { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const before = mounted.challenges();

    const answers: { status: number; location: string | null; body: string }[] = [];
    for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }]) {
      const res = await ada.post(stale.action, { email: "eve@example.com", _csrf: stale.token }, headers);
      answers.push({ status: res.status, location: res.headers.get("location"), body: await res.text() });
    }

    expect({ answers, started: mounted.challenges() - before }).toEqual({
      answers: [
        { status: 403, location: null, body: "Forbidden" },
        { status: 403, location: null, body: "Forbidden" },
      ],
      started: 0,
    });
  });
});

describe("a sign-out, driven through the mount", () => {
  const CLEARED = "__Host-session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure";

  interface CartView {
    readonly cart: string | null;
    readonly id: string;
    readonly token: string;
  }

  async function signedInWithCart(signOut?: AuthWebOptions["signOut"], signoutClearsSiteData?: boolean) {
    const mounted = flowMount(null, { signOut, signoutClearsSiteData });
    mapHandler(mounted.app, "GET", "/cart", async (c) => {
      const session = sessionCtx.get(c);
      const add = c.url.searchParams.get("add");
      if (add !== null) session.set("cart", add);
      return Response.json({ cart: session.get("cart") ?? null, id: session.id, token: await issueCsrfToken(c, "/auth/signin") });
    });
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const cart = async (query = ""): Promise<CartView> => (await (await ada.get(`/cart${query}`)).json()) as CartView;
    const before = await cart("?add=3+books");
    const dashboard = (await ada.get("/app/dashboard")).status;
    return { ada, cart, before, dashboard, challenges: mounted.challenges };
  }

  async function signinWith(ada: ReturnType<typeof visitor>, token: string) {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const res = await ada.post("/auth/signin", { email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token });
    return { status: res.status, location: res.headers.get("location") };
  }

  it("destroys the session: the response clears the cookie and the cart set before it is gone", async () => {
    const { ada, cart, before, dashboard } = await signedInWithCart();

    const res = await ada.form("/auth/signout", {});
    const after = await cart();

    expect({
      dashboard,
      before: before.cart,
      signedOut: [res.status, res.headers.get("location")],
      cookie: res.headers.getSetCookie().filter((header) => header.startsWith("__Host-session=")),
      after: after.cart,
      dashboardAfter: (await ada.get("/app/dashboard")).status,
    }).toEqual({ dashboard: 200, before: "3 books", signedOut: [303, "/auth/signin"], cookie: [CLEARED], after: null, dashboardAfter: 302 });
  });

  it("with keepVisitorData, keeps the cart set before it under a new session id, and signs the visitor out", async () => {
    const { ada, cart, before, dashboard } = await signedInWithCart({ keepVisitorData: true });

    const res = await ada.form("/auth/signout", {});
    const after = await cart();

    expect({
      dashboard,
      signedOut: [res.status, res.headers.get("location")],
      cleared: res.headers.getSetCookie().includes(CLEARED),
      after: after.cart,
      rotated: after.id !== before.id,
      dashboardAfter: (await ada.get("/app/dashboard")).status,
    }).toEqual({ dashboard: 200, signedOut: [303, "/auth/signin"], cleared: false, after: "3 books", rotated: true, dashboardAfter: 302 });
  });

  for (const [mode, signOut] of [
    ["by default", undefined],
    ["with keepVisitorData", { keepVisitorData: true } as const],
  ] as const) {
    it(`sends a session-bound token minted before the sign-out back to the sign-in page once it has run, ${mode}, while one minted after it passes`, async () => {
      const { ada, cart, before, challenges } = await signedInWithCart(signOut);

      await ada.form("/auth/signout", {});
      const challenged = challenges();
      const stale = await signinWith(ada, before.token);
      const started = challenges() - challenged;
      const page = await ada.get(stale.location ?? "");
      const rendered = { status: page.status, title: /<title>([^<]*)<\/title>/.exec(await page.text())?.[1] };
      const fresh = await signinWith(ada, (await cart()).token);

      expect({ stale, started, rendered, fresh }).toEqual({
        stale: { status: 303, location: "/auth/signin" },
        started: 0,
        rendered: { status: 200, title: "Sign in" },
        fresh: { status: 303, location: "/auth/verify" },
      });
    });
  }
});

describe("a sign-out clearing site data, driven through the mount", () => {
  const OWED = "__Host-auth-site-data-owed";
  const MARKED = `${OWED}=MQ==; HttpOnly; Max-Age=300; Path=/; SameSite=Lax; Secure`;
  const UNMARKED = `${OWED}=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure`;
  const SCOPE = 'data-scope="auth-site-data"';

  async function signedIn(signOut?: AuthWebOptions["signOut"]) {
    const mounted = flowMount(null, { signOut, signoutClearsSiteData: true });
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    return ada;
  }

  const owedOf = (res: Response) => res.headers.getSetCookie().filter((header) => header.startsWith(`${OWED}=`));
  const answerOf = (res: Response) => ({ status: res.status, clear: res.headers.get("clear-site-data"), owed: owedOf(res) });

  for (const [mode, signOut, owed] of [
    ["by default", undefined, [MARKED]],
    ["with keepVisitorData", { keepVisitorData: true } as const, []],
  ] as const) {
    it(`answers the sign-out with only the cache clear, ${mode}`, async () => {
      const ada = await signedIn(signOut);

      const navigation = answerOf(await ada.form("/auth/signout", {}));

      expect(navigation).toEqual({ status: 303, clear: '"cache"', owed: [...owed] });
    });

    it(`answers an htmx sign-out with only the cache clear, ${mode}`, async () => {
      const ada = await signedIn(signOut);
      const { token } = await ada.formOf("/auth/signout");

      const res = await ada.post("/auth/signout", { _csrf: token }, { "HX-Request": "true" });

      expect({ ...answerOf(res), hxRedirect: res.headers.get("hx-redirect") }).toEqual({
        status: 204,
        clear: '"cache"',
        owed: [...owed],
        hxRedirect: "/auth/signin",
      });
    });

    it(`renders the beacon on the next auth page, clears storage once on its post, and renders it no more, ${mode}`, async () => {
      const ada = await signedIn(signOut);
      await ada.form("/auth/signout", {});

      const owing = await (await ada.get("/auth/signin")).text();
      const first = await ada.beacon(owing);
      const held = ada.holds().includes(OWED);
      const second = await ada.beacon(owing);
      const after = await (await ada.get("/auth/signin")).text();

      expect({
        beacon: attrOf(owing, SCOPE, "data-site-data-path"),
        first: answerOf(first),
        held,
        second: answerOf(second),
        beaconAfter: elementsOf(after, "div", SCOPE).length,
      }).toEqual({
        beacon: "/auth/signout/site-data",
        first: { status: 204, clear: '"storage"', owed: owed.length === 0 ? [] : [UNMARKED] },
        held: false,
        second: { status: 204, clear: null, owed: [] },
        beaconAfter: 0,
      });
    });
  }

  it("by default, carries the owed clear on the mark alone: the page after it renders on a fresh session", async () => {
    const ada = await signedIn();

    const res = await ada.form("/auth/signout", {});
    const held = ada.holds();
    const page = await (await ada.get("/auth/signin")).text();

    expect({
      session: res.headers.getSetCookie().filter((header) => header.startsWith("__Host-session=")),
      held,
      beacon: elementsOf(page, "div", SCOPE).length,
    }).toEqual({ session: ["__Host-session=; HttpOnly; Max-Age=0; Path=/; SameSite=Lax; Secure"], held: [OWED], beacon: 1 });
  });

  it("wipes nothing for a visitor who never signed out, whether they follow a link to the endpoint or post to it with a token minted for it", async () => {
    const mounted = flowMount(null, { signoutClearsSiteData: true });
    mapHandler(mounted.app, "GET", "/mint", async (c) => new Response(await issueCsrfToken(c, "/auth/signout/site-data")));
    const stranger = visitor(mounted, env());
    const page = await (await stranger.get("/auth/signin")).text();
    const token = await (await stranger.get("/mint")).text();

    const link = await stranger.get("/auth/signout/site-data");
    const posted = await stranger.post("/auth/signout/site-data", {}, { "x-csrf-token": token });

    expect({
      beacon: elementsOf(page, "div", SCOPE).length,
      link: { clear: link.headers.get("clear-site-data"), owed: owedOf(link) },
      posted: answerOf(posted),
    }).toEqual({ beacon: 0, link: { clear: null, owed: [] }, posted: { status: 204, clear: null, owed: [] } });
  });

  it("expires the mark when the visitor signs in again before the beacon ran", async () => {
    const ada = await signedIn();
    await ada.form("/auth/signout", {});

    await ada.form("/auth/signin", { email: "ada@example.com" });
    const verified = await ada.form("/auth/verify", { code: CODE });

    expect({ owed: owedOf(verified), held: ada.holds().includes(OWED) }).toEqual({ owed: [UNMARKED], held: false });
  });

  it("queues no mark expiry on a sign-in by a visitor who carries no mark", async () => {
    const mounted = flowMount(null, { signoutClearsSiteData: true });
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });

    const verified = await ada.form("/auth/verify", { code: CODE });

    expect({ status: verified.status, owed: owedOf(verified) }).toEqual({ status: 303, owed: [] });
  });
});

describe("beginning an authenticator-app setup, driven through the mount", () => {
  const answerOf = (res: Response) => ({ status: res.status, location: res.headers.get("location") });

  async function signedUp(mounted: ReturnType<typeof flowMount>, { settled = false } = {}) {
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    if (settled) {
      await enrollApp(ada);
    }
    return ada;
  }

  it("refuses a tokenless begin as CSRF does for a visitor each route would otherwise admit, and leaves each page unstarted", async () => {
    const owed = await signedUp(flowMount("totp-app"));
    const optional = await signedUp(flowMount(null, { optionalApp: true }));
    const settled = await signedUp(flowMount("totp-app"), { settled: true });
    const refusals = [];
    const pages = [];
    for (const [ada, page, begin] of [
      [owed, "/auth/enroll/totp", "/auth/enroll/totp/begin"],
      [optional, "/account/totp", "/account/totp/begin"],
      [settled, "/account/totp/replace", "/account/totp/replace/begin"],
    ] as const) {
      const res = await ada.post(begin, {});
      refusals.push({ status: res.status, body: await res.text() });
      const html = await (await ada.get(page)).text();
      pages.push({ begins: attrOf(html, 'method="post"', "action"), secret: totpSecretOf(html) });
    }
    expect({ refusals, pages }).toEqual({
      refusals: [
        { status: 403, body: "Forbidden" },
        { status: 403, body: "Forbidden" },
        { status: 403, body: "Forbidden" },
      ],
      pages: [
        { begins: "/auth/enroll/totp/begin", secret: "" },
        { begins: "/account/totp/begin", secret: "" },
        { begins: "/account/totp/replace/begin", secret: "" },
      ],
    });
  });

  it("sends an account begin carrying the page's own token to verify once the step-up went stale, beginning nothing until it is proved again", async () => {
    const FRESH_STEP_UP_MS = 15 * 60_000;
    const STALE = { status: 303, location: "/auth/verify" };
    const answers = [];
    for (const [stepUp, settled, page] of [
      [null, false, "/account/totp"],
      ["totp-app", true, "/account/totp/replace"],
    ] as const) {
      const mounted = flowMount(stepUp, { optionalApp: stepUp === null });
      const ada = await signedUp(mounted, { settled });
      const held = await ada.formOf(page, `${page}/begin`);
      mounted.advance(FRESH_STEP_UP_MS);
      const stale = await ada.post(held.action, { _csrf: held.token });
      await ada.form("/auth/verify", { code: CODE });
      const unstarted = await (await ada.get(page)).text();
      const reproved = answerOf(await ada.form(page, {}, `${page}/begin`));
      const shown = await (await ada.get(page)).text();
      answers.push({
        stale: answerOf(stale),
        unstarted: { begins: attrOf(unstarted, 'method="post"', "action"), secret: totpSecretOf(unstarted) },
        reproved,
        secret: totpSecretOf(shown),
      });
    }
    expect(answers).toEqual([
      {
        stale: STALE,
        unstarted: { begins: "/account/totp/begin", secret: "" },
        reproved: { status: 303, location: "/account/totp" },
        secret: "JBSWY3DP",
      },
      {
        stale: STALE,
        unstarted: { begins: "/account/totp/replace/begin", secret: "" },
        reproved: { status: 303, location: "/account/totp/replace" },
        secret: "JBSWY3DP",
      },
    ]);
  });

  it("begins with the token each page rendered, returning to that page with its secret on it", async () => {
    const owed = await signedUp(flowMount("totp-app"));
    const enroll = answerOf(await owed.form("/auth/enroll/totp", {}, "/auth/enroll/totp/begin"));
    const enrollPage = await (await owed.get("/auth/enroll/totp")).text();

    const optional = await signedUp(flowMount(null, { optionalApp: true }));
    const account = answerOf(await optional.form("/account/totp", {}, "/account/totp/begin"));
    const accountPage = await (await optional.get("/account/totp")).text();

    const settled = await signedUp(flowMount("totp-app"), { settled: true });
    const replace = answerOf(await settled.form("/account/totp/replace", {}, "/account/totp/replace/begin"));
    const replacePage = await (await settled.get("/account/totp/replace")).text();

    expect({ answers: [enroll, account, replace], secrets: [enrollPage, accountPage, replacePage].map((html) => totpSecretOf(html)) }).toEqual({
      answers: [
        { status: 303, location: "/auth/enroll/totp" },
        { status: 303, location: "/account/totp" },
        { status: 303, location: "/account/totp/replace" },
      ],
      secrets: ["JBSWY3DP", "JBSWY3DP", "JBSWY3DP"],
    });
  });

  it("refuses a begin carrying the token minted for the confirmation, and takes the begin's own", async () => {
    const optional = await signedUp(flowMount(null, { optionalApp: true }));
    const begin = await optional.formOf("/account/totp", "/account/totp/begin");
    await optional.post(begin.action, { _csrf: begin.token });
    const confirm = await optional.formOf("/account/totp");
    const onBegin = await optional.post("/account/totp/begin", { _csrf: confirm.token });
    expect({
      confirmToken: confirm.token !== "" && confirm.token !== begin.token,
      onBegin: { status: onBegin.status, body: await onBegin.text() },
    }).toEqual({ confirmToken: true, onBegin: { status: 403, body: "Forbidden" } });
  });

  it("creates no enrollment however often the enroll page is opened", async () => {
    const owed = await signedUp(flowMount("totp-app"));
    const pages = [];
    for (let opened = 0; opened < 2; opened++) pages.push(await (await owed.get("/auth/enroll/totp")).text());
    expect({
      begins: pages.map((html) => attrOf(html, 'method="post"', "action")),
      secrets: pages.map((html) => tagOf(html, 'data-ref="totp-secret"')),
    }).toEqual({ begins: ["/auth/enroll/totp/begin", "/auth/enroll/totp/begin"], secrets: ["", ""] });
  });
});

describe("adding a passkey from the account pages, driven through the mount", () => {
  const FRESH_STEP_UP_MS = 15 * 60_000;
  const STALE = { status: 403, body: { error: "This change needs a fresh verification." } };

  async function settled(mounted: ReturnType<typeof flowMount>) {
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    expect((await ada.get("/account/factors")).status).toBe(200);
    return ada;
  }

  const labelsOn = async (ada: ReturnType<typeof visitor>) => {
    const html = await (await ada.get("/account/passkeys")).text();
    return elementsOf(html, "h3", 'data-ref="credential-label"').map((label) => textOf(label, "h3", 'data-ref="credential-label"'));
  };

  it("lets a settled visitor with a fresh step-up follow the list's enroll link, finish the ceremony, and see the passkey listed", async () => {
    const ada = await settled(flowMount("totp-app", { passkey: true }));

    const enrollAt = attrOf(await (await ada.get("/account/passkeys")).text(), 'data-ref="passkey-enroll"', "href");
    expect(enrollAt).toBe("/account/passkeys/new");
    const page = await ada.get(enrollAt);
    expect({ status: page.status, landing: attrOf(await page.text(), PASSKEY_VERIFY_PATH_ATTR, PASSKEY_REDIRECT_ATTR) }).toEqual({
      status: 200,
      landing: "/account/recovery-codes",
    });

    const finished = await ada.ceremony(enrollAt, "Work laptop");
    expect({ status: finished.status, body: await finished.json() }).toEqual({ status: 200, body: {} });
    expect(await labelsOn(ada)).toEqual(["Work laptop"]);
  });

  it("sends a stale step-up from the enrollment page to verify, and serves the page once it is proved again", async () => {
    const mounted = flowMount("totp-app", { passkey: true });
    const ada = await settled(mounted);
    mounted.advance(FRESH_STEP_UP_MS);

    const refused = await ada.get("/account/passkeys/new");
    expect({ status: refused.status, location: refused.headers.get("location") }).toEqual({
      status: 303,
      location: "/auth/verify?next=%2Faccount%2Fpasskeys%2Fnew",
    });

    await ada.form(refused.headers.get("location") ?? "", { code: CODE });
    expect((await ada.get("/account/passkeys/new")).status).toBe(200);
  });

  it("refuses both ceremony calls once the step-up goes stale after the page was opened, and lists no passkey", async () => {
    const mounted = flowMount("totp-app", { passkey: true });
    const ada = await settled(mounted);
    const held = await ada.contract("/account/passkeys/new");
    mounted.advance(FRESH_STEP_UP_MS);

    const begun = await held.begin();
    expect({ status: begun.status, body: await begun.json() }).toEqual(STALE);
    const finished = await held.finish("Work laptop");
    expect({ status: finished.status, body: await finished.json() }).toEqual(STALE);
    expect(await labelsOn(ada)).toEqual([]);
  });

  it("still sends a visitor who owes a passkey enrollment to the pending route, not the account page", async () => {
    const ada = visitor(flowMount("passkey"), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });

    const refused = await ada.get("/account/passkeys/new");
    expect({ status: refused.status, location: refused.headers.get("location") }).toEqual({
      status: 303,
      location: "/auth/enroll/passkey?next=%2Faccount%2Fpasskeys%2Fnew",
    });
  });
});

describe("the account home, driven through the mount", () => {
  const BOOKS = { ...NOTES, id: "01920000-0000-7000-8000-000000000002", slug: "books", name: "Books", disabledAt: 5 };
  const UNKNOWN_ID = "01920000-0000-7000-8000-0000000000ff";
  const journey = createAuthIssuerJourney({ routes: issuerRoutes, stores: () => createFakeIssuerStores([NOTES, BOOKS]) });

  async function settledAda(through: AuthJourneyOptions = journey) {
    const ada = visitor(flowMount("totp-app", { journey: through }), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    return ada;
  }

  const returnLinkOf = (html: string) =>
    elementsOf(html, "a", 'data-kind="app"').map((link) => ({
      href: attrOf(link, 'data-ref="auth-top-link"', "href"),
      text: textOf(link, "a", 'data-ref="auth-top-link"').replace(/<[^>]*>/g, ""),
    }));

  it("answers a signed-in visitor 200 with the way back to the enabled app its client names", async () => {
    const res = await (await settledAda()).get(`/account?client=${NOTES.id}`);
    const html = await res.text();
    expect({ status: res.status, title: /<title>([^<]*)<\/title>/.exec(html)?.[1], links: returnLinkOf(html) }).toEqual({
      status: 200,
      title: "Your account",
      links: [{ href: "https://notes.example.test", text: "‹ Back to Notes" }],
    });
  });

  it.each([
    { label: "no client", query: "" },
    { label: "an unknown client", query: `?client=${UNKNOWN_ID}` },
    { label: "a disabled client", query: `?client=${BOOKS.id}` },
    { label: "a malformed client", query: "?client=notes" },
    { label: "a repeated client", query: `?client=${NOTES.id}&client=${NOTES.id}` },
  ])("answers a signed-in visitor 200 with no way back for $label", async ({ query }) => {
    const res = await (await settledAda()).get(`/account${query}`);
    expect({ status: res.status, links: returnLinkOf(await res.text()) }).toEqual({ status: 200, links: [] });
  });

  it("sends an anonymous visitor to sign-in, carrying the client it asked with as the return-to", async () => {
    const res = await visitor(flowMount("totp-app", { journey }), env()).get(`/account?client=${NOTES.id}`);
    expect({ status: res.status, location: res.headers.get("location") }).toEqual({
      status: 302,
      location: `/auth/signin?next=${encodeURIComponent(`/account?client=${NOTES.id}`)}`,
    });
  });
  it("remembers the enabled app a client names, so a later visit to the account home with no client still links back to it", async () => {
    const ada = await settledAda();
    await ada.get(`/account?client=${NOTES.id}`);
    const later = await ada.get("/account");
    expect({ held: ada.holds().includes("__Host-auth-return"), links: returnLinkOf(await later.text()) }).toEqual({
      held: true,
      links: [{ href: "https://notes.example.test", text: "‹ Back to Notes" }],
    });
  });

  it("draws the way back only on the account home: a subpage's top bar goes up to the account", async () => {
    const ada = await settledAda();
    await ada.get(`/account?client=${NOTES.id}`);
    const html = await (await ada.get("/account/sessions")).text();
    expect({ app: returnLinkOf(html), up: attrsOf(html, 'data-ref="auth-top-link"') }).toEqual({
      app: [],
      up: expect.objectContaining({ href: "/account", "data-kind": "up" }),
    });
  });

  it("remembers the enabled app a client names on an account subpage, so the account home links back to it", async () => {
    const ada = await settledAda();
    await ada.get(`/account/sessions?client=${NOTES.id}`);
    const later = await ada.get("/account");
    expect({ held: ada.holds().includes("__Host-auth-return"), links: returnLinkOf(await later.text()) }).toEqual({
      held: true,
      links: [{ href: "https://notes.example.test", text: "‹ Back to Notes" }],
    });
  });

  it("looks up the remembered app on the account home alone, never on a subpage visited with no client", async () => {
    const asked: string[] = [];
    const ada = await settledAda({ ...journey, resolveReturn: async (c, clientId) => (asked.push(clientId), journey.resolveReturn(c, clientId)) });
    await ada.get(`/account?client=${NOTES.id}`);
    await ada.get("/account/sessions");
    await ada.get("/account");
    expect(asked).toEqual([NOTES.id, NOTES.id]);
  });

  it("remembers no disabled app, and links back to none", async () => {
    const ada = await settledAda();
    await ada.get(`/account?client=${BOOKS.id}`);
    const later = await ada.get("/account");
    expect({ held: ada.holds().includes("__Host-auth-return"), links: returnLinkOf(await later.text()) }).toEqual({ held: false, links: [] });
  });

  it("forgets the remembered app on sign-out", async () => {
    const ada = await settledAda();
    await ada.get(`/account?client=${NOTES.id}`);
    await ada.form("/auth/signout", {});
    expect(ada.holds().includes("__Host-auth-return")).toBe(false);
  });
});

describe("the recent activity page, driven through the mount", () => {
  it("answers a settled visitor 200 with the page, the top bar going up to the account", async () => {
    const ada = visitor(flowMount("totp-app"), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);

    const res = await ada.get("/account/activity");
    const html = await res.text();
    expect({
      status: res.status,
      title: /<title>([^<]*)<\/title>/.exec(html)?.[1],
      empty: elementsOf(html, "div", 'data-slot="empty-state"').length,
      up: attrOf(html, 'data-ref="auth-top-link"', "href"),
    }).toEqual({ status: 200, title: "Recent activity", empty: 1, up: "/account" });
  });

  it("sends an anonymous visitor to sign-in, returning to the page", async () => {
    const res = await visitor(flowMount("totp-app"), env()).get("/account/activity");
    expect({ status: res.status, location: res.headers.get("location") }).toEqual({
      status: 302,
      location: `/auth/signin?next=${encodeURIComponent("/account/activity")}`,
    });
  });
});

describe("managing several passkeys from the account list, driven through the mount", () => {
  async function holding(labels: readonly string[]) {
    const ada = visitor(flowMount("totp-app", { passkey: true }), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    for (const label of labels) expect((await ada.ceremony("/account/passkeys/new", label)).status).toBe(200);
    return ada;
  }

  const listOf = async (ada: ReturnType<typeof visitor>) => (await ada.get("/account/passkeys")).text();

  const labelsIn = (html: string) =>
    elementsOf(html, "h3", 'data-ref="credential-label"').map((label) => textOf(label, "h3", 'data-ref="credential-label"'));

  it("removes the second row with that row's own token and leaves the first", async () => {
    const ada = await holding(["Work laptop", "Phone"]);
    const [, second] = elementsOf(await listOf(ada), "li", 'data-ref="credential"');

    const res = await ada.hx(second ?? "", "POST");

    expect({ status: res.status, to: res.headers.get("hx-redirect"), left: labelsIn(await listOf(ada)) }).toEqual({
      status: 204,
      to: "/account/passkeys",
      left: ["Work laptop"],
    });
  });

  it("refuses a row's remove at 415 when its body is JSON, text or untyped, and keeps both", async () => {
    const ada = await holding(["Work laptop", "Phone"]);
    const [, second = ""] = elementsOf(await listOf(ada), "li", 'data-ref="credential"');

    const statuses = [
      (await ada.hx(second, "POST", {}, "application/json")).status,
      (await ada.hx(second, "POST", {}, "text/plain")).status,
      (await ada.hx(second, "POST", {}, null)).status,
    ];

    expect({ statuses, left: labelsIn(await listOf(ada)) }).toEqual({ statuses: [415, 415, 415], left: ["Work laptop", "Phone"] });
  });

  it("refuses the second row's remove at 403 when it carries the first row's token or none, and keeps both", async () => {
    const ada = await holding(["Work laptop", "Phone"]);
    const [first = "", second = ""] = elementsOf(await listOf(ada), "li", 'data-ref="credential"');
    const secondPath = attrOf(second, 'data-slot="form"', "hx-post");

    const borrowed = await ada.hx(first.replace(/hx-post="[^"]*"/, `hx-post="${secondPath}"`), "POST");
    const tokenless = await ada.hx(second.replace(/hx-headers="[^"]*"/, 'hx-headers="{}"'), "POST");

    expect({
      borrowed: { status: borrowed.status, body: await borrowed.text() },
      tokenless: { status: tokenless.status, body: await tokenless.text() },
      left: labelsIn(await listOf(ada)),
    }).toEqual({ borrowed: { status: 403, body: "Forbidden" }, tokenless: { status: 403, body: "Forbidden" }, left: ["Work laptop", "Phone"] });
  });

  it("sends each remove back to the list as it now stands, prompting once one passkey is left and not once none is", async () => {
    const ada = await holding(["Work laptop", "Phone"]);
    const removeLast = async () => {
      const rows = elementsOf(await listOf(ada), "li", 'data-ref="credential"');
      await ada.hx(rows.at(-1) ?? "", "POST");
      const html = await listOf(ada);
      return { labels: labelsIn(html), prompt: attrOf(html, 'data-ref="passkey-backup-enroll"', "href") };
    };

    expect([await removeLast(), await removeLast()]).toEqual([
      { labels: ["Work laptop"], prompt: "/account/passkeys/new" },
      { labels: [], prompt: "" },
    ]);
  });

  it("renames a passkey through the edit page's PATCH form, and the list shows the new name", async () => {
    const ada = await holding(["Work laptop", "Phone"]);
    const editAt = attrOf(await listOf(ada), 'data-ref="credential-rename"', "href");

    const res = await ada.hx(await (await ada.get(editAt)).text(), "PATCH", { label: "Home desktop" });

    expect({ status: res.status, to: res.headers.get("hx-redirect"), labels: labelsIn(await listOf(ada)) }).toEqual({
      status: 204,
      to: "/account/passkeys",
      labels: ["Home desktop", "Phone"],
    });
  });

  it("prompts for a backup passkey, linking to enrollment, only while the visitor holds exactly one", async () => {
    const prompts = async (labels: readonly string[]) => attrOf(await listOf(await holding(labels)), 'data-ref="passkey-backup-enroll"', "href");

    expect([await prompts([]), await prompts(["Work laptop"]), await prompts(["Work laptop", "Phone"])]).toEqual(["", "/account/passkeys/new", ""]);
  });
});

describe("removing the last passkey, driven through the mount", () => {
  async function signInAfterRemoval(mounted: ReturnType<typeof flowMount>, enrollAt: string): Promise<string | null> {
    const bindings = env();
    const ada = visitor(mounted, bindings);
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    expect((await ada.ceremony(enrollAt, "Work laptop")).status).toBe(200);
    const [row = ""] = elementsOf(await (await ada.get("/account/passkeys")).text(), "li", 'data-ref="credential"');
    expect((await ada.hx(row, "POST")).status).toBe(204);

    const returning = visitor(mounted, bindings);
    await returning.form("/auth/signin", { email: "ada@example.com" });
    return (await returning.form("/auth/verify", { code: CODE })).headers.get("location");
  }

  it("signs the user in on email alone where the passkey is optional and no recovery code was kept, owing no passkey step-up", async () => {
    expect(await signInAfterRemoval(flowMount(null, { passkey: true }), "/account/passkeys/new")).toBe("/account/passkeys");
  });

  it("sends the user to enroll again where the factor is mandatory, rather than to a step-up nothing can answer", async () => {
    expect(await signInAfterRemoval(flowMount("passkey"), "/auth/enroll/passkey")).toBe("/auth/enroll/passkey");
  });
});

describe("the session list, driven through the mount", () => {
  async function twoBrowsers() {
    const mounted = flowMount("totp-app");
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    await enrollApp(ada);
    const other = visitor(mounted, env());
    await other.form("/auth/signin", { email: "ada@example.com" });
    await other.form("/auth/verify", { code: CODE });
    await other.form("/auth/verify", { code: CODE });
    expect([(await ada.get("/account/sessions")).status, (await other.get("/account/sessions")).status]).toEqual([200, 200]);
    return { ada, other };
  }

  const rowsOn = async (who: ReturnType<typeof visitor>) => {
    const html = await (await who.get("/account/sessions")).text();
    return elementsOf(html, "tr", 'data-ref="session"').map((row) => textOf(row, "span", 'data-ref="session-current"').trim());
  };

  it("lists both browsers with only the reading one marked, and signs out everywhere else, leaving only the current session", async () => {
    const { ada, other } = await twoBrowsers();
    const listed = await rowsOn(ada);

    const res = await ada.form("/account/sessions", {}, "/account/sessions/revoke-others");

    expect({
      listed: listed.toSorted(),
      answer: { status: res.status, location: res.headers.get("location") },
      left: await rowsOn(ada),
      other: (await other.get("/account/sessions")).headers.get("location"),
    }).toEqual({
      listed: ["", "This device"],
      answer: { status: 303, location: "/account/sessions" },
      left: ["This device"],
      other: "/auth/signin?next=%2Faccount%2Fsessions",
    });
  });

  it("signs out the one other browser a row's form names, with the token the page minted once for every row", async () => {
    const { ada, other } = await twoBrowsers();
    const html = await (await ada.get("/account/sessions")).text();
    const row = elementsOf(html, "tr", 'data-ref="session"').find((held) => elementOf(held, "span", 'data-ref="session-current"') === "") ?? "";
    const session = attrOf(row, 'name="session"', "value");

    const res = await ada.form("/account/sessions", { session }, "/account/sessions/revoke");

    expect({ status: res.status, left: await rowsOn(ada), other: (await other.get("/account/sessions")).headers.get("location") }).toEqual({
      status: 303,
      left: ["This device"],
      other: "/auth/signin?next=%2Faccount%2Fsessions",
    });
  });
});

describe("the mount with Turnstile on the email-change form", () => {
  it("refuses a signed-in, stepped-up visitor's request without a token at 422 before the flow, and reaches the flow with the form's own", async () => {
    const mounted = flowMount(null);
    const ada = visitor(mounted, env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    await ada.form("/auth/verify", { code: CODE });
    const { action, token, challenge } = await ada.formOf("/account/email-change");
    const answerOf = async (res: Response) => {
      const html = await res.text();
      return {
        status: res.status,
        field: textOf(html, "p", 'id="field-email-error"'),
        notice: textOf(html.replace(elementOf(html, "div", 'data-ref="auth-error-summary"'), ""), "div", 'data-slot="alert-description"'),
      };
    };

    const refused = await answerOf(await ada.post(action, { email: "new@example.com", _csrf: token }));
    const reached = await answerOf(await ada.form("/account/email-change", { email: "new@example.com" }));

    expect({ challenge, refused, reached }).toEqual({
      challenge: "auth-email-change",
      refused: { status: 422, field: "The security check did not pass. Try again.", notice: "" },
      reached: { status: 422, field: "", notice: "We could not start that change. Check the address and try again." },
    });
  });
});

describe("the mount with Turnstile on the sign-in form", () => {
  const guarded: AuthWebOptions<MountEnv> = {
    ...options,
    turnstile: { keys: () => ({ siteKey: "site-key-public", secretKey: "secret-key-private" }), verify: () => ({ expectedHostname: "localhost" }) },
  };

  it("shows the widget, refuses a POST without a token at 422, and admits a solved one", async () => {
    const sent = createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const app = mount(guarded);
    const bindings = env();

    const page = await app.request("/auth/signin", {}, bindings);
    const html = await page.text();
    const token = attrOf(html, 'name="_csrf"', "value");
    const cookie =
      page.headers
        .getSetCookie()
        .find((c) => c.startsWith("__Host-session="))
        ?.split(";")[0] ?? "";
    const post = (fields: Record<string, string>) =>
      app.request(
        "/auth/signin",
        {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", cookie },
          body: new URLSearchParams({ email: "ada@example.com", _csrf: token, ...fields }).toString(),
        },
        bindings,
      );
    const widget = attrsOf(html, 'data-scope="turnstile"');

    const refused = await post({});
    const admitted = await post({ "cf-turnstile-response": "solved" });

    expect({
      widget: { sitekey: widget["data-sitekey"], action: widget["data-action"] },
      refused: { status: refused.status, fieldError: textOf(await refused.text(), "p", 'data-slot="field-error"') },
      admitted: { status: admitted.status, location: admitted.headers.get("location") },
      sent,
    }).toEqual({
      widget: { sitekey: "site-key-public", action: "auth-signin" },
      refused: { status: 422, fieldError: "The security check did not pass. Try again." },
      admitted: { status: 303, location: "/auth/verify" },
      sent: [{ secret: "secret-key-private", response: "solved" }],
    });
  });
});

const ROOT_ID = "018f0000-0000-7000-8000-0000000000a1";
const ADA_ID = "018f0000-0000-7000-8000-0000000000b2";
const HYBRID_ACCOUNTS: readonly FakeAuthUser[] = [
  { id: ROOT_ID, email: "root@example.com", isAdmin: true },
  { id: ADA_ID, email: "ada@example.com" },
];

function hybridServicesOver(
  sessionStore: (c: AppContext<MountEnv>) => AuthSessionStore = (c) => createAuthSessionStore(createD1Client(c.env.DB as never)),
): AuthRequestServicesResolver<MountEnv> {
  return perRequestServices((c) => {
    const db = createD1Client(c.env.DB as never);
    const users = createUserStore(db);
    const enrollments = createFactorStore(db);
    return createFakeAuthServices({
      users,
      sessions: sessionStore(c),
      enrollments,
      factors: createFakeFactorRegistry([], [], enrollments),
      signin: createFakeAuthSigninFlow({
        complete: async (email, presented) => {
          const found = await users.findByEmailKey(email.toLowerCase());
          if (presented !== CODE || !found.ok || found.data === null) return err("unrecognized" as const);
          return ok({ user: found.data, kind: "email-otp" as const, resolution: { status: "satisfied" as const } });
        },
      }),
      admin: createAdminUserStore(db),
    });
  });
}

function hybridMount(
  storage: "cookie" | "kv",
  hybridServices: AuthRequestServicesResolver<MountEnv> = hybridServicesOver(),
  now?: () => number,
  {
    clockGuards = false,
    logging,
    rateLimit = FAKE_UNLIMITED_GROUPS,
    csrfExclude,
  }: {
    readonly clockGuards?: boolean;
    readonly logging?: RequestLoggerOptions<MountEnv>;
    readonly rateLimit?: AuthGuardChainOptions<MountEnv>["rateLimit"];
    readonly csrfExclude?: readonly string[];
  } = {},
): Forge<MountEnv> {
  const guardClock = clockGuards && now !== undefined ? { now } : {};
  const app = new Forge<MountEnv>(nullLogger);
  const ring = (bindings: MountEnv) => importKeyRing([bindings.SESSION_SECRET]);
  const hybridOptions: AuthWebOptions<MountEnv> = {
    resolveServices: hybridServices,
    paths,
    icon: createFakeAuthIcon(),
    turnstile: FAKE_TURNSTILE,
    ...(now === undefined ? {} : { now }),
  };
  const approval = createFakeApproval({ origin: { allowedOrigins: ["http://localhost"] }, turnstile: FAKE_TURNSTILE });
  applyMiddlewareChain<MountEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
    ...(logging === undefined ? {} : { logging }),
    rateLimits: FAKE_RATE_LIMITS,
    session:
      storage === "cookie"
        ? createAnonymousSession<MountEnv>({ ring, storage: "cookie" })
        : createAnonymousSession<MountEnv>({ ring, kv: (bindings) => bindings.KV }),
    csrf: {
      ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]),
      subject: "session",
      ...(csrfExclude === undefined ? {} : { exclude: csrfExclude }),
    },
    globals: [resolveAuth<MountEnv>({ services: hybridServices })],
    contributions: [
      createAuthGuards<MountEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services: hybridServices, signinPath: paths.auth.signin(), ...guardClock },
        web: hybridOptions,
        enrollment: {
          factors: async (c) => (await hybridServices(c)).factors,
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.passkeys(),
          ...guardClock,
        },
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit,
        onRefuse: adminPage,
      }),
      approval.contribution,
      fakeLimiterContribution,
    ],
  });
  registerAuth(app, authMap, hybridOptions);
  registerAccount(app, accountMap, hybridOptions);
  registerAdmin(app, adminMap, hybridOptions);
  registerApproval(app, approval);
  mapHandler(app, "GET", "/fica", (context) => new Response(authCtx.getOptional(context)?.email ?? "anonymous"));
  return app;
}

function countingKV(): { readonly kv: KVNamespace; readonly calls: string[] } {
  const calls: string[] = [];
  const kv = createFakeKV();
  return {
    calls,
    kv: new Proxy(kv, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.push(String(prop));
          return (value as (...held: unknown[]) => unknown).apply(target, args);
        };
      },
    }),
  };
}

function hybridEnv() {
  const db = createFakeAuthD1(HYBRID_ACCOUNTS);
  const counted = countingKV();
  const bindings: MountEnv = { ...env(), DB: db, KV: counted.kv, LIMITER: { limit: async () => ({ success: true }) } };
  return {
    bindings,
    kvCalls: counted.calls,
    d1Calls: db.calls,
    d1Writes: () => db.calls.filter((call) => /^\s*(INSERT|UPDATE|DELETE)\b/.test(call.sql)).map((call) => call.sql.trim().split(/\s+/)[0]),
  };
}

function browser(app: Forge<MountEnv>, bindings: MountEnv) {
  let cookie = "";
  const cookies: string[] = [];

  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = { ...(init.headers as Record<string, string> | undefined), ...(cookie === "" ? {} : { cookie }) };
    const res = await app.request(path, { ...init, headers }, bindings);
    const set = res.headers.getSetCookie().find((value) => value.startsWith("__Host-session="));
    if (set !== undefined) {
      cookie = set.split(";")[0] ?? cookie;
      cookies.push(cookie);
    }
    return res;
  }

  async function form(url: string, fields: Record<string, string>, actionPath?: string): Promise<Response> {
    const html = await (await send(url)).text();
    const path = actionPath ?? new URL(url, "http://localhost").pathname;
    const block =
      html.split("<form").find((part) => new URL(/action="([^"]*)"/.exec(part)?.[1] ?? "/", "http://localhost").pathname === path) ?? "";
    const action = (/action="([^"]*)"/.exec(block)?.[1] ?? path).replaceAll("&amp;", "&");
    const token = /name="_csrf" value="([^"]+)"/.exec(block)?.[1] ?? "";
    const challenge = /data-action="([^"]+)"/.exec(block)?.[1];
    if (challenge !== undefined) createFakeAuthSiteverify(solvedTurnstile(challenge));
    return send(action, {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, ...(challenge === undefined ? {} : SOLVED_TURNSTILE_FIELD), _csrf: token }).toString(),
    });
  }

  async function editAccount(id: string, fields: Readonly<Record<string, string>>): Promise<Response> {
    const html = await (await send(`/admin/users/${id}/edit`)).text();
    const headers = JSON.parse(attrOf(html, 'data-slot="form"', "hx-headers").replaceAll("&quot;", '"')) as Record<string, string>;
    return send(attrOf(html, 'data-slot="form"', "hx-patch"), {
      method: "PATCH",
      headers: { ...headers, origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", "HX-Request": "true" },
      body: new URLSearchParams(fields).toString(),
    });
  }

  async function signIn(email: string): Promise<Response> {
    const started = await form("/auth/signin", { email });
    return form(started.headers.get("location") ?? "", { code: CODE });
  }

  return { get: (path: string) => send(path), send, form, editAccount, signIn, holding: () => cookie, cookies };
}

const LOCK_SECRET = "17bd3b2b6521b7cfde60fad521de43d2860704680c51641152e6e05aa786d162";

describe("an emailed-code lock and its unlock link, driven through the mount over SQLite", () => {
  const LOCKED_ID = generateUuidv7();
  const OPEN_ID = generateUuidv7();
  // The real time, not a fixed instant: the guards resolve a signed-in session against the wall clock.
  const START = Date.now();
  const COOLDOWN_MS = 60_000;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(LOCKED_ID);
    await sqlite.signUp(OPEN_ID);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const addressOf = (userId: string) => `${userId}@example.test`;

  function lockScene(logging?: RequestLoggerOptions<MountEnv>) {
    let clock = START;
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const lockServices = createAuthRequestServices<MountEnv>({
      auth: { ring: () => importAuthKeyRing([LOCK_SECRET]) },
      db: (c) => createD1Client(c.env.DB as never),
      notifier: () => ({ send: async (message: AuthMessage) => (sent.push(message), ok()) }),
      defer: () => (work) => void deferred.push(work),
      confirmUrl: (_c, token) => token,
      unlockUrl: (c, token) => `${c.url.origin}${paths.auth.unlock(null, { searchParams: { token } })}`,
    });
    const app = hybridMount("cookie", lockServices, () => clock, logging === undefined ? {} : { logging });
    const bindings: MountEnv = { ...env(), DB: sqlite.d1.binding as never, LIMITER: { limit: async () => ({ success: true }) } };
    const settle = async () => {
      while (deferred.length > 0) await Promise.all(deferred.splice(0));
    };
    return { app, bindings, sent, settle, at: () => clock, advance: (ms: number) => void (clock += ms), browser: () => browser(app, bindings) };
  }

  async function atCeiling(userId: string): Promise<void> {
    await sqlite.d1.binding
      .prepare(
        "INSERT INTO auth_otp_budget (user_id, last_issued_at, failed_total) VALUES (?, 0, ?) " +
          "ON CONFLICT (user_id) DO UPDATE SET failed_total = excluded.failed_total",
      )
      .bind(convertUuidToBytes(userId), AUTH_OTP_GUESS_CEILING)
      .run();
  }

  const lockOf = (userId: string) =>
    sqlite.d1.binding
      .prepare("SELECT failed_total, locked_at FROM auth_otp_budget WHERE user_id = ?")
      .bind(convertUuidToBytes(userId))
      .first<{ failed_total: number; locked_at: number | null }>();

  const mailsTo = (sent: readonly AuthMessage[], userId: string) => sent.filter((message) => message.to === addressOf(userId));

  async function lockThroughThePage(scene: ReturnType<typeof lockScene>, userId: string) {
    await atCeiling(userId);
    const asked = await scene.browser().form("/auth/signin", { email: addressOf(userId) });
    await scene.settle();
    const link = mailsTo(scene.sent, userId).findLast((message) => message.kind === "otp-unlock");
    return {
      asked: [asked.status, asked.headers.get("location")],
      url: link?.kind === "otp-unlock" ? link.url : "",
      expiresAt: link?.kind === "otp-unlock" ? link.expiresAt : 0,
    };
  }

  function pathAndQuery(url: string): string {
    const { pathname, search } = new URL(url);
    return `${pathname}${search}`;
  }

  async function pressUnlock(holder: ReturnType<typeof browser>, url: string, origin = "http://localhost") {
    const page = await (await holder.get(pathAndQuery(url))).text();
    const token = /name="token" value="([^"]+)"/.exec(page)?.[1] ?? "";
    const csrf = /name="_csrf" value="([^"]+)"/.exec(page)?.[1] ?? "";
    return sendUnlock(holder, token, csrf, origin);
  }

  function sendUnlock(holder: ReturnType<typeof browser>, token: string, csrf: string, origin: string) {
    return holder.send("/auth/unlock", {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, _csrf: csrf }).toString(),
    });
  }

  const masked = (html: string, ...addresses: string[]) =>
    addresses
      .reduce((text, address) => text.replaceAll(address, "<address>"), html)
      .replace(/value="[^"]{20,}"/g, 'value="<token>"')
      .replace(/&quot;X-CSRF-Token&quot;:&quot;[^&]+&quot;/g, "<csrf>");

  it("starts the lock on the first sign-in request at the ceiling with the redirect an unknown address gets, and mails the holder an absolute unlock link and no code", async () => {
    const scene = lockScene();
    const { asked, url, expiresAt } = await lockThroughThePage(scene, LOCKED_ID);
    const strangerAsked = await scene.browser().form("/auth/signin", { email: "nobody@example.test" });
    expect({
      asked,
      stranger: [strangerAsked.status, strangerAsked.headers.get("location")],
      mailed: mailsTo(scene.sent, LOCKED_ID).map((message) => message.kind),
      lock: await lockOf(LOCKED_ID),
      url: [new URL(url).pathname, new URL(url).searchParams.has("token")],
      expiresAt,
      events: (await sqlite.d1.rows<{ type: string }>("SELECT type FROM auth_security_events WHERE type = 'otp-locked'")).length,
    }).toEqual({
      asked: [303, "/auth/verify"],
      stranger: [303, "/auth/verify"],
      mailed: ["otp-unlock"],
      lock: { failed_total: AUTH_OTP_GUESS_CEILING, locked_at: START },
      url: ["/auth/unlock", true],
      expiresAt: START + AUTH_OTP_UNLOCK_TTL_MS,
      events: 1,
    });
  });

  it("answers a locked account's sign-in request and the verify page after it exactly as an open account's, mailing the link once per cooldown and no code", async () => {
    const scene = lockScene();
    await lockThroughThePage(scene, LOCKED_ID);
    scene.advance(COOLDOWN_MS);
    const before = scene.sent.length;
    const locked = scene.browser();
    const open = scene.browser();
    const lockedAsked = await locked.form("/auth/signin", { email: addressOf(LOCKED_ID) });
    const openAsked = await open.form("/auth/signin", { email: addressOf(OPEN_ID) });
    const lockedPage = masked(await (await locked.get(lockedAsked.headers.get("location") ?? "")).text(), addressOf(LOCKED_ID));
    const openPage = masked(await (await open.get(openAsked.headers.get("location") ?? "")).text(), addressOf(OPEN_ID));
    await scene.settle();
    const firstRound = scene.sent.slice(before).map((message) => [message.to === addressOf(LOCKED_ID) ? "locked" : "open", message.kind]);
    scene.advance(COOLDOWN_MS);
    await locked.form("/auth/signin", { email: addressOf(LOCKED_ID) });
    await scene.settle();
    expect({
      asked: [lockedAsked.status, lockedAsked.headers.get("location")],
      openAsked: [openAsked.status, openAsked.headers.get("location")],
      samePage: lockedPage === openPage,
      firstRound,
      afterCooldown: mailsTo(scene.sent, LOCKED_ID).map((message) => message.kind),
      codes: (await sqlite.d1.rows<{ held: number }>(`SELECT COUNT(*) AS held FROM auth_otp_state WHERE issued_at > ${START}`))[0]?.held,
    }).toEqual({
      asked: [303, "/auth/verify"],
      openAsked: [303, "/auth/verify"],
      samePage: true,
      firstRound: [
        ["locked", "otp-unlock"],
        ["open", "otp"],
      ],
      afterCooldown: ["otp-unlock", "otp-unlock", "otp-unlock"],
      codes: 1,
    });
  });

  it("answers a resend for a locked account with the redirect an open account's gets, mailing the link in place of a code, signed in or not", async () => {
    const scene = lockScene();
    const signedIn = { locked: scene.browser(), open: scene.browser() };
    for (const [holder, userId] of [
      [signedIn.locked, LOCKED_ID],
      [signedIn.open, OPEN_ID],
    ] as const) {
      const asked = await holder.form("/auth/signin", { email: addressOf(userId) });
      await scene.settle();
      const code = mailsTo(scene.sent, userId).findLast((message) => message.kind === "otp");
      await holder.form(asked.headers.get("location") ?? "", { code: code?.kind === "otp" ? code.code : "" });
    }
    const pending = { locked: scene.browser(), open: scene.browser() };
    await pending.locked.form("/auth/signin", { email: addressOf(LOCKED_ID) });
    scene.advance(1);
    await pending.open.form("/auth/signin", { email: addressOf(OPEN_ID) });
    await scene.settle();
    await sqlite.d1.binding
      .prepare("UPDATE auth_otp_budget SET failed_total = ?, locked_at = ? WHERE user_id = ?")
      .bind(AUTH_OTP_GUESS_CEILING, START, convertUuidToBytes(LOCKED_ID))
      .run();
    scene.advance(COOLDOWN_MS);
    const before = scene.sent.length;
    const resent = [];
    for (const holder of [pending.locked, pending.open, signedIn.locked, signedIn.open]) {
      const answer = await holder.form("/auth/verify", {}, "/auth/verify/resend");
      resent.push([answer.status, answer.headers.get("location")]);
      scene.advance(COOLDOWN_MS);
    }
    await scene.settle();
    const kinds = scene.sent.slice(before).map((message) => [message.to === addressOf(LOCKED_ID) ? "locked" : "open", message.kind]);
    const location = (answer: unknown[]) => String(answer[1]).replace(/resent=\d+/, "resent=<at>");
    expect({
      anonymous: location(resent[0] ?? []) === location(resent[1] ?? []),
      stepUp: location(resent[2] ?? []) === location(resent[3] ?? []),
      statuses: resent.map((answer) => answer[0]),
      kinds,
    }).toEqual({
      anonymous: true,
      stepUp: true,
      statuses: [303, 303, 303, 303],
      kinds: [
        ["locked", "otp-unlock"],
        ["open", "otp"],
        ["locked", "otp-unlock"],
        ["open", "otp"],
      ],
    });
  });

  it("carries the unlock token in the link's query, so the request log's `path` for the page it opens holds no token", async () => {
    const logs = captureLogs();
    const scene = lockScene({ channels: () => [logs.channel] });
    const { url } = await lockThroughThePage(scene, LOCKED_ID);
    const token = new URL(url).searchParams.get("token") ?? "";
    const opened = await (await scene.browser().get(pathAndQuery(url))).text();
    const logged = logs.records.filter((record) => record.message === "request.completed" && String(record.data?.path).startsWith("/auth/unlock"));

    expect({ form: attrOf(opened, 'name="token"', "value") === token, paths: logged.map((record) => record.data?.path) }).toEqual({
      form: true,
      paths: ["/auth/unlock"],
    });
  });

  it("opens the link on a page that spends nothing, clears the lock on the button, tells the holder once and lands on sign-in saying so", async () => {
    const scene = lockScene();
    const { url } = await lockThroughThePage(scene, LOCKED_ID);
    const holder = scene.browser();
    const opened = await holder.get(pathAndQuery(url));
    const page = await opened.text();
    const reopened = await (await holder.get(pathAndQuery(url))).text();
    const before = scene.sent.length;
    const pressed = await pressUnlock(holder, url);
    await scene.settle();
    const landed = await (await holder.get(pressed.headers.get("location") ?? "")).text();
    expect({
      opened: opened.status,
      form: [elementsOf(page, "form", 'data-slot="form"').length, attrOf(page, 'data-ref="unlock"', "type"), attrOf(page, 'name="token"', "value")],
      reopened: elementsOf(reopened, "div", 'data-ref="unlock-refused"').length,
      pressed: [pressed.status, pressed.headers.get("location")],
      landed: elementsOf(landed, "div", 'data-ref="signin-unlocked"').length,
      lock: await lockOf(LOCKED_ID),
      told: scene.sent.slice(before).map((message) => (message.kind === "security-event" ? [message.to, message.notice.type] : message.kind)),
      events: (await sqlite.d1.rows<{ type: string }>("SELECT type FROM auth_security_events WHERE type = 'locks-cleared'")).length,
    }).toEqual({
      opened: 200,
      form: [1, "submit", new URL(url).searchParams.get("token")],
      reopened: 0,
      pressed: [303, "/auth/signin?unlocked=1"],
      landed: 1,
      lock: { failed_total: 0, locked_at: null },
      told: [[addressOf(LOCKED_ID), "locks-cleared"]],
      events: 1,
    });
  });

  it("refuses a spent link, a lapsed one and garbage with the refusal page, telling nobody, and mails a code again once unlocked", async () => {
    const scene = lockScene();
    const { url } = await lockThroughThePage(scene, LOCKED_ID);
    const holder = scene.browser();
    await pressUnlock(holder, url);
    await scene.settle();
    const before = scene.sent.length;
    const signin = await holder.get("/auth/signin");
    const page = { status: signin.status, title: /<title>([^<]*)<\/title>/.exec(await signin.text())?.[1] };
    const csrfOfUnlock = await (await holder.get(pathAndQuery(url))).text();
    const spent = await sendUnlock(
      holder,
      new URL(url).searchParams.get("token") ?? "",
      /name="_csrf" value="([^"]+)"/.exec(csrfOfUnlock)?.[1] ?? "",
      "http://localhost",
    );
    const spentHtml = await spent.text();
    const garbageRes = await holder.get("/auth/unlock?token=bm90LWEtbGluaw");
    const garbage = await garbageRes.text();
    await scene.settle();
    const told = scene.sent.slice(before).map((message) => message.kind);
    scene.advance(COOLDOWN_MS);
    await holder.form("/auth/signin", { email: addressOf(LOCKED_ID) });
    await scene.settle();
    expect({
      page,
      spent: [
        spent.status,
        elementsOf(spentHtml, "div", 'data-ref="unlock-refused"').length,
        elementsOf(spentHtml, "form", 'data-slot="form"').length,
      ],
      garbage: [
        garbageRes.status,
        elementsOf(garbage, "div", 'data-ref="unlock-refused"').length,
        elementsOf(garbage, "form", 'data-slot="form"').length,
      ],
      told,
      next: mailsTo(scene.sent, LOCKED_ID).at(-1)?.kind,
    }).toEqual({ page: { status: 200, title: "Sign in" }, spent: [422, 1, 0], garbage: [422, 1, 0], told: [], next: "otp" });
  });

  const refusedPage = async (res: Response) => {
    const html = await res.text();
    return [res.status, elementsOf(html, "div", 'data-ref="unlock-refused"').length, elementsOf(html, "form", 'data-slot="form"').length];
  };

  it("refuses a link opened past its lifetime with 422 and no form", async () => {
    const scene = lockScene();
    const { url } = await lockThroughThePage(scene, LOCKED_ID);
    scene.advance(AUTH_OTP_UNLOCK_TTL_MS);
    expect(await refusedPage(await scene.browser().get(pathAndQuery(url)))).toEqual([422, 1, 0]);
  });

  it("refuses the page opened with no token with 422 and no form", async () => {
    const scene = lockScene();
    expect(await refusedPage(await scene.browser().get("/auth/unlock"))).toEqual([422, 1, 0]);
  });

  it("refuses the button pressed from another origin, clearing nothing, and admits the same press from this one", async () => {
    const scene = lockScene();
    const { url } = await lockThroughThePage(scene, LOCKED_ID);
    const holder = scene.browser();
    const crossed = await pressUnlock(holder, url, "https://evil.example");
    const held = await lockOf(LOCKED_ID);
    const same = await pressUnlock(holder, url);
    expect({
      crossed: { status: crossed.status, body: await crossed.text() },
      held: held?.locked_at,
      same: same.status,
      lock: await lockOf(LOCKED_ID),
    }).toEqual({ crossed: { status: 403, body: "Forbidden" }, held: START, same: 303, lock: { failed_total: 0, locked_at: null } });
  });
});

const CHANGE_SECRET = "5d0c8f3e1a7b29c4e6f8a0b2d4c6e8f01a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d";

describe("an address change and its confirmation links, driven through the mount over SQLite", () => {
  const OWNER_ID = generateUuidv7();
  const OTHER_ID = generateUuidv7();
  // The real time, not a fixed instant: the guards resolve a signed-in session against the wall clock.
  const START = Date.now();
  const AN_HOUR = 3_600_000;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(OWNER_ID);
    await sqlite.signUp(OTHER_ID);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  const addressOf = (userId: string) => `${userId}@example.test`;

  function changeScene(rateLimit?: AuthGuardChainOptions<MountEnv>["rateLimit"], limiter: RateLimit = { limit: async () => ({ success: true }) }) {
    let clock = START;
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const changeServices = createAuthRequestServices<MountEnv>({
      auth: { ring: () => importAuthKeyRing([CHANGE_SECRET]) },
      db: (c) => createD1Client(c.env.DB as never),
      notifier: () => ({ send: async (message: AuthMessage) => (sent.push(message), ok()) }),
      defer: () => (work) => void deferred.push(work),
      confirmUrl: (c, token) => `${c.url.origin}${paths.account.emailChangeConfirm.show(null, { searchParams: { token } })}`,
      unlockUrl: (c, token) => `${c.url.origin}${paths.auth.unlock(null, { searchParams: { token } })}`,
    });
    const app = hybridMount("cookie", changeServices, () => clock, rateLimit === undefined ? {} : { rateLimit });
    const bindings: MountEnv = { ...env(), DB: sqlite.d1.binding as never, LIMITER: limiter };
    const settle = async () => {
      while (deferred.length > 0) await Promise.all(deferred.splice(0));
    };
    return { sent, settle, advance: (ms: number) => void (clock += ms), at: () => clock, browser: () => browser(app, bindings) };
  }

  type Scene = ReturnType<typeof changeScene>;

  async function signedIn(scene: Scene, userId: string) {
    const holder = scene.browser();
    const asked = await holder.form("/auth/signin", { email: addressOf(userId) });
    await scene.settle();
    const code = scene.sent.findLast((message) => message.to === addressOf(userId) && message.kind === "otp");
    await holder.form(asked.headers.get("location") ?? "", { code: code?.kind === "otp" ? code.code : "" });
    return holder;
  }

  async function linkTo(scene: Scene, address: string): Promise<string> {
    await scene.settle();
    const mail = scene.sent.findLast((message) => message.to === address && message.kind === "email-change");
    if (mail?.kind !== "email-change") return "";
    const { pathname, search } = new URL(mail.url);
    return `${pathname}${search}`;
  }

  async function requestChange(scene: Scene, holder: ReturnType<typeof browser>, address: string) {
    const asked = await holder.form("/account/email-change", { email: address });
    return { status: asked.status, forms: elementsOf(await asked.text(), "form", 'action="/account/email-change"').length };
  }

  async function opened(holder: ReturnType<typeof browser>, link: string) {
    const res = await holder.get(link);
    const html = await res.text();
    return {
      status: res.status,
      heading: textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`),
      token: attrOf(html, 'name="token"', "value"),
      csrf: attrOf(html, 'name="_csrf"', "value"),
      refused: textOf(html, "div", 'data-slot="alert-title"'),
    };
  }

  async function posted(holder: ReturnType<typeof browser>, fields: { token: string; csrf: string }, origin = "http://localhost") {
    const res = await holder.send("/account/email-change/confirm", {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: fields.token, _csrf: fields.csrf }).toString(),
    });
    const html = await res.text();
    return {
      status: res.status,
      answer: attrsOf(html, 'data-slot="alert"')["data-ref"] ?? html,
      title: textOf(html, "div", 'data-slot="alert-title"'),
    };
  }

  async function answered(holder: ReturnType<typeof browser>, link: string) {
    return posted(holder, await opened(holder, link));
  }

  const rowOf = async (userId: string) =>
    (await sqlite.d1.binding
      .prepare("SELECT email, email_verified_at FROM auth_users WHERE id = ?")
      .bind(convertUuidToBytes(userId))
      .first<{ email: string; email_verified_at: number | null }>()) ?? null;

  it("forwards on the approve link and moves the account on the move link, each opened twice and answered from a browser with no session", async () => {
    const scene = changeScene();
    const owner = await signedIn(scene, OWNER_ID);
    const asked = await requestChange(scene, owner, "moved@example.test");
    const approve = await linkTo(scene, addressOf(OWNER_ID));
    const stranger = scene.browser();
    const first = await opened(stranger, approve);
    const second = await opened(stranger, approve);
    scene.advance(1);
    const forwarded = await posted(stranger, second);
    const move = await linkTo(scene, "moved@example.test");
    const newInbox = scene.browser();
    const moveOpened = await opened(newInbox, move);
    scene.advance(1);
    const movedAt = scene.at();
    const moved = await posted(newInbox, moveOpened);
    const ownerAfter = await owner.get("/account/passkeys");
    expect({
      asked,
      approve: new URL(approve, "http://localhost").pathname,
      opened: [first, second].map(({ status, heading, token, refused }) => ({ status, heading, token: token === first.token, refused })),
      forwarded,
      moveOpened: { status: moveOpened.status, heading: moveOpened.heading },
      moved,
      row: await rowOf(OWNER_ID),
      owner: [ownerAfter.status, ownerAfter.headers.get("location")],
    }).toEqual({
      asked: { status: 200, forms: 0 },
      approve: "/account/email-change/confirm",
      opened: [
        { status: 200, heading: "Approve the new email address", token: true, refused: "" },
        { status: 200, heading: "Approve the new email address", token: true, refused: "" },
      ],
      forwarded: { status: 200, answer: "email-change-forwarded", title: "One step left" },
      moveOpened: { status: 200, heading: "Confirm your new email address" },
      moved: { status: 200, answer: "email-change-moved", title: "Address changed" },
      row: { email: "moved@example.test", email_verified_at: movedAt },
      owner: [302, "/auth/signin?next=%2Faccount%2Fpasskeys"],
    });
  });

  it("refuses a move link answered a second time as unusable, though a GET of it still shows the form", async () => {
    const scene = changeScene();
    const owner = await signedIn(scene, OWNER_ID);
    await requestChange(scene, owner, "moved@example.test");
    await answered(scene.browser(), await linkTo(scene, addressOf(OWNER_ID)));
    const move = await linkTo(scene, "moved@example.test");
    const holder = scene.browser();
    const first = await answered(holder, move);
    scene.advance(1);
    const reopened = await opened(holder, move);
    expect({ first: first.answer, reopened: reopened.heading, reused: await posted(holder, reopened), row: await rowOf(OWNER_ID) }).toEqual({
      first: "email-change-moved",
      reopened: "Confirm your new email address",
      reused: { status: 422, answer: "email-change-refused", title: "This link can&#39;t be used" },
      row: { email: "moved@example.test", email_verified_at: START },
    });
  });

  it("refuses an approve link a later request replaced as replaced, while the later link still forwards", async () => {
    const scene = changeScene();
    const other = await signedIn(scene, OTHER_ID);
    await requestChange(scene, other, "first@example.test");
    const replaced = await linkTo(scene, addressOf(OTHER_ID));
    scene.advance(AUTH_EMAIL_CHANGE_COOLDOWN_MS + 1);
    await requestChange(scene, other, "second@example.test");
    const latest = await linkTo(scene, addressOf(OTHER_ID));
    const holder = scene.browser();
    expect({
      distinct: replaced !== latest,
      replaced: await answered(holder, replaced),
      latest: await answered(holder, latest),
      forwardedTo: scene.sent.filter((message) => message.kind === "email-change").map((message) => message.to),
      row: (await rowOf(OTHER_ID))?.email,
    }).toEqual({
      distinct: true,
      replaced: { status: 422, answer: "email-change-refused", title: "This link was replaced" },
      latest: { status: 200, answer: "email-change-forwarded", title: "One step left" },
      forwardedTo: [addressOf(OTHER_ID), addressOf(OTHER_ID), "second@example.test"],
      row: addressOf(OTHER_ID),
    });
  });

  it("refuses a link past its hour on the GET and on the POST, changing nothing", async () => {
    const scene = changeScene();
    const owner = await signedIn(scene, OWNER_ID);
    await requestChange(scene, owner, "moved@example.test");
    const approve = await linkTo(scene, addressOf(OWNER_ID));
    const holder = scene.browser();
    const fresh = await opened(holder, approve);
    scene.advance(AN_HOUR + 1);
    const lapsed = await opened(holder, approve);
    expect({
      lapsed: { status: lapsed.status, token: lapsed.token, refused: lapsed.refused },
      posted: await posted(holder, fresh),
      mails: scene.sent.filter((message) => message.kind === "email-change").length,
      row: await rowOf(OWNER_ID),
    }).toEqual({
      lapsed: { status: 422, token: "", refused: "This link can&#39;t be used" },
      posted: { status: 422, answer: "email-change-refused", title: "This link can&#39;t be used" },
      mails: 1,
      row: { email: addressOf(OWNER_ID), email_verified_at: START },
    });
  });

  it("refuses the answer posted from another origin or without its CSRF token, spending nothing, and admits it from this origin", async () => {
    const scene = changeScene();
    const owner = await signedIn(scene, OWNER_ID);
    await requestChange(scene, owner, "moved@example.test");
    const holder = scene.browser();
    const page = await opened(holder, await linkTo(scene, addressOf(OWNER_ID)));
    expect({
      crossed: await posted(holder, page, "https://evil.example"),
      tokenless: await posted(holder, { token: page.token, csrf: "" }),
      same: await posted(holder, page),
    }).toEqual({
      crossed: { status: 403, answer: "Forbidden", title: "" },
      tokenless: { status: 403, answer: "Forbidden", title: "" },
      same: { status: 200, answer: "email-change-forwarded", title: "One step left" },
    });
  });

  it("spends the confirmation route on `account`'s limit keyed per route, and refuses it at 429 once that budget is gone", async () => {
    const limiter = createFakeRateLimit({ limit: 2, period: 60, now: () => 0 });
    const { "account.emailChangeConfirm": _inherits, ...keyed } = FAKE_UNLIMITED_GROUPS;
    const scene = changeScene({ ...keyed, account: { binding: "LIMITER", key: () => "visitor" } }, limiter);
    const holder = scene.browser();
    const answers = [];
    for (let at = 0; at < 3; at++) {
      const res = await holder.get("/account/email-change/confirm");
      answers.push({ status: res.status, refused: res.status === 429 ? await res.text() : "" });
    }
    expect({ answers, keys: limiter.keys }).toEqual({
      answers: [
        { status: 422, refused: "" },
        { status: 422, refused: "" },
        { status: 429, refused: "Too many requests. Please try again later." },
      ],
      keys: ["visitor:/account/email-change/confirm", "visitor:/account/email-change/confirm", "visitor:/account/email-change/confirm"],
    });
  });
});

describe("one session mount serving a funnel and a signed-in area", () => {
  for (const storage of ["cookie", "kv"] as const) {
    it(`keeps a signed-in visitor's identity on a page outside every auth group, under ${storage} storage`, async () => {
      const { bindings } = hybridEnv();
      const app = hybridMount(storage);
      const ada = browser(app, bindings);

      const before = await (await ada.get("/fica")).text();
      const signedIn = await ada.signIn("ada@example.com");
      const funnel = await ada.get("/fica");
      const account = await ada.get("/account/factors");

      expect({
        before,
        signedIn: [signedIn.status, signedIn.headers.get("location")],
        funnel: [funnel.status, await funnel.text()],
        account: account.status,
      }).toEqual({ before: "anonymous", signedIn: [303, "/account/passkeys"], funnel: [200, "ada@example.com"], account: 200 });
    });

    it(`serves the same funnel page anonymously to another browser on the same mount, under ${storage} storage`, async () => {
      const { bindings } = hybridEnv();
      const app = hybridMount(storage);
      await browser(app, bindings).signIn("ada@example.com");
      const stranger = await browser(app, bindings).get("/fica");
      expect([stranger.status, await stranger.text()]).toEqual([200, "anonymous"]);
    });
  }
});

describe("what an anonymous visitor costs the deployment", () => {
  it('writes neither KV nor D1 for any anonymous request under `storage: "cookie"`, starting a sign-in and presenting an approval included', async () => {
    const { bindings, kvCalls, d1Writes } = hybridEnv();
    const stranger = browser(hybridMount("cookie"), bindings);

    const answers = [
      (await stranger.get("/fica")).status,
      (await stranger.get("/auth/signin")).status,
      (await stranger.get("/account/factors")).status,
      (await stranger.form("/auth/signin", { email: "ada@example.com" })).status,
      (await stranger.form("/approve", { code: FAKE_APPROVAL_CODE })).status,
    ];

    expect({ answers, kvCalls, d1Writes: d1Writes() }).toEqual({ answers: [200, 200, 302, 303, 303], kvCalls: [], d1Writes: [] });
  });

  for (const storage of ["cookie", "kv"] as const) {
    it(`makes no KV call, no D1 call and sets no cookie on an anonymous page view, under ${storage} storage`, async () => {
      const { bindings, kvCalls, d1Calls } = hybridEnv();
      const stranger = browser(hybridMount(storage), bindings);

      const funnel = await stranger.get("/fica");
      const guarded = await stranger.get("/account/factors");

      expect({ answers: [funnel.status, guarded.status, guarded.headers.get("location")], kvCalls, d1Calls, cookies: stranger.cookies }).toEqual({
        answers: [200, 302, "/auth/signin?next=%2Faccount%2Ffactors"],
        kvCalls: [],
        d1Calls: [],
        cookies: [],
      });
    });
  }
});

describe("an anonymous view of a page carrying a form", () => {
  for (const storage of ["cookie", "kv"] as const) {
    it(`writes no KV and calls no D1 for the sign-in page, under ${storage} storage`, async () => {
      const { bindings, kvCalls, d1Calls } = hybridEnv();
      const page = await browser(hybridMount(storage), bindings).get("/auth/signin");
      expect({ status: page.status, kvWrites: kvCalls.filter((call) => call === "put" || call === "delete"), d1Calls }).toEqual({
        status: 200,
        kvWrites: [],
        d1Calls: [],
      });
    });
  }
});

describe("deactivating a signed-in account from the admin page", () => {
  it("leaves the account's next request anonymous, and reactivating it revives no session, not even from a copied cookie", async () => {
    const { bindings } = hybridEnv();
    const app = hybridMount("cookie");
    const ada = browser(app, bindings);
    const root = browser(app, bindings);
    await ada.signIn("ada@example.com");
    await root.signIn("root@example.com");
    const before = await (await ada.get("/fica")).text();
    const copied = ada.holding();
    const replay = async () => (await app.request("/fica", { headers: { cookie: copied } }, bindings)).text();

    const deactivated = await root.editAccount(ADA_ID, { status: "deactivated", expectedStatus: "active" });
    const afterDeactivation = await (await ada.get("/fica")).text();
    const refused = await ada.get("/account/factors");
    const reactivated = await root.editAccount(ADA_ID, { status: "active", expectedStatus: "deactivated" });
    const afterReactivation = await (await ada.get("/fica")).text();
    const copiedAfterReactivation = await replay();

    expect({
      before,
      deactivated: deactivated.status,
      afterDeactivation,
      refused: [refused.status, refused.headers.get("location")],
      reactivated: reactivated.status,
      afterReactivation,
      copiedAfterReactivation,
      rootStill: await (await root.get("/fica")).text(),
    }).toEqual({
      before: "ada@example.com",
      deactivated: 200,
      afterDeactivation: "anonymous",
      refused: [302, "/auth/signin?next=%2Faccount%2Ffactors"],
      reactivated: 200,
      afterReactivation: "anonymous",
      copiedAfterReactivation: "anonymous",
      rootStill: "root@example.com",
    });
  });
});

describe("an account-console request held open across the demotion of its administrator, over SQLite", () => {
  const SECOND_ID = "018f0000-0000-7000-8000-0000000000c3";
  const CLOCK = Date.now();
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUpAdmin(ROOT_ID);
    await sqlite.signUpAdmin(SECOND_ID);
    await sqlite.signUp(ADA_ID);
    const factor = await createFactorStore(sqlite.client).enroll(
      { userId: ADA_ID, kind: "totp-app", secret: new Uint8Array([1]), confirmedAt: 1 },
      1,
    );
    expect(factor.ok).toBe(true);
    await sqlite.d1.binding.prepare("UPDATE auth_factors SET failed_total = 30, locked_at = 1").run();
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function rowsOf(table: string): Promise<unknown> {
    return (
      await sqlite.d1.binding
        .prepare(`SELECT * FROM ${table} WHERE ${table === "auth_users" ? "id" : "user_id"} = ? ORDER BY id`)
        .bind(convertUuidToBytes(ADA_ID))
        .all()
    ).results;
  }

  const heldRows = () => Promise.all(["auth_users", "auth_factors", "auth_security_events", "auth_sessions"].map(rowsOf));

  async function consoleScene() {
    const notices = createFakeSecurityNotices();
    const base = hybridServicesOver();
    const app = hybridMount(
      "cookie",
      Object.assign(async (c: AppContext<MountEnv>) => ({ ...(await base(c)), notices }), base),
    );
    const root = browser(app, { ...env(), DB: sqlite.d1.binding as never, LIMITER: { limit: async () => ({ success: true }) } });
    await root.signIn(`${ROOT_ID}@example.test`);
    return { notices, root };
  }

  // The CSRF token travels in the held body, so the identity is resolved before the body's first byte and the write runs after its last.
  async function postHeld(root: ReturnType<typeof browser>, write: HeldWrite, whileHeld: () => Promise<unknown>): Promise<Response> {
    const html = await (await root.get(`/admin/users/${ADA_ID}/${write.page}`)).text();
    const form = html.split("<form").find((part) => part.includes(`"${write.path}"`)) ?? "";
    const token = /name="_csrf" value="([^"]+)"/.exec(form)?.[1] ?? "";
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(controller) {
          await whileHeld();
          controller.enqueue(new TextEncoder().encode(new URLSearchParams({ ...write.fields, _csrf: token }).toString()));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" };
    return root.send(write.path, { method: write.method, headers, body, duplex: "half" } as RequestInit);
  }

  interface HeldWrite {
    readonly name: string;
    readonly method: "POST" | "PATCH";
    readonly page: "edit" | "factors";
    readonly path: string;
    readonly fields: Record<string, string>;
    readonly landed: number;
    readonly notices: readonly string[];
  }

  const at = `/admin/users/${ADA_ID}`;
  const writes: readonly HeldWrite[] = [
    {
      name: "grant",
      method: "PATCH",
      page: "edit",
      path: at,
      fields: { role: "admin", expectedRole: "member" },
      landed: 200,
      notices: ["admin-granted"],
    },
    {
      name: "deactivate",
      method: "PATCH",
      page: "edit",
      path: at,
      fields: { status: "deactivated", expectedStatus: "active" },
      landed: 200,
      notices: ["account-deactivated"],
    },
    { name: "remove", method: "POST", page: "edit", path: `${at}/remove`, fields: {}, landed: 303, notices: [] },
    { name: "reset factors", method: "POST", page: "factors", path: `${at}/factors/reset`, fields: {}, landed: 303, notices: ["factors-reset"] },
    { name: "clear locks", method: "POST", page: "factors", path: `${at}/factors/unlock`, fields: {}, landed: 303, notices: ["locks-cleared"] },
  ];

  const endings = [
    { name: "demoted", end: () => createAdminUserStore(sqlite.client).setAdmin({ id: ROOT_ID, isAdmin: false, at: CLOCK, adminId: SECOND_ID }) },
    {
      name: "deactivated",
      end: () => createAdminUserStore(sqlite.client).setDeactivated({ id: ROOT_ID, deactivated: true, at: CLOCK, adminId: SECOND_ID }),
    },
  ];

  for (const write of writes) {
    it.each(endings)(
      `refuses "${write.name}" with the app's 403 page once its administrator was $name, changing no row and telling nobody`,
      async ({ end }) => {
        const { notices, root } = await consoleScene();
        const before = await heldRows();
        const res = await postHeld(root, write, async () => expect(await end()).toEqual(ok("changed")));
        expect({ status: res.status, body: await res.text(), sent: notices.sent }).toEqual({
          status: 403,
          body: "<p>Administrators only.</p>",
          sent: [],
        });
        expect(await heldRows()).toEqual(before);
      },
    );

    it(`lands "${write.name}" held open while its administrator stays one`, async () => {
      const { notices, root } = await consoleScene();
      const before = await heldRows();
      const res = await postHeld(root, write, async () => {});
      expect({ status: res.status, sent: notices.sent.map((sent) => sent.notice.type as string) }).toEqual({
        status: write.landed,
        sent: [...write.notices],
      });
      expect(await heldRows()).not.toEqual(before);
    });
  }
});

describe("a csrf exclude naming one value of a parameterized auth route", () => {
  it("refuses at registration, naming the route and the entry", () => {
    expect(() => hybridMount("cookie", undefined, undefined, { csrfExclude: [`/admin/users/${ADA_ID}/edit`] })).toThrow(
      new RegExp(
        `route \`/admin/users/:id/edit\` mints a CSRF token, but the csrf policy's exclude entry \`/admin/users/${ADA_ID}/edit\` skips it`,
      ),
    );
  });
});

describe('the auth session stores one request builds, under `storage: "cookie"`', () => {
  function countingSessionStores() {
    const built: string[] = [];
    const factory = (c: AppContext<MountEnv>): AuthSessionStore => {
      built.push(`${c.method.toUpperCase()} ${c.url.pathname}`);
      return createAuthSessionStore(createD1Client(c.env.DB as never));
    };
    return { built, factory };
  }

  async function signedInOverCountedStores(email: string) {
    const { bindings } = hybridEnv();
    const stores = countingSessionStores();
    const who = browser(hybridMount("cookie", hybridServicesOver(stores.factory)), bindings);
    await who.signIn(email);
    stores.built.length = 0;
    return { who, built: stores.built };
  }

  it("builds one for a signed-in guarded account page, though the global resolver, the group's guards and the page all read it", async () => {
    const { who, built } = await signedInOverCountedStores("ada@example.com");

    const page = await who.get(paths.account.factors());

    expect({ status: page.status, built }).toEqual({ status: 200, built: [`GET ${paths.account.factors()}`] });
  });

  it("builds one for the guarded admin edit page and one for the PATCH action its form sends", async () => {
    const { who, built } = await signedInOverCountedStores("root@example.com");

    const saved = await who.editAccount(ADA_ID, { role: "member", expectedRole: "member" });

    expect({ status: saved.status, built }).toEqual({
      status: 200,
      built: [`GET ${paths.admin.users.edit({ id: ADA_ID })}`, `PATCH ${paths.admin.users.update({ id: ADA_ID })}`],
    });
  });
});

describe("a mandatory app beside an optional passkey, driven through the mount", () => {
  const answerOf = (res: Response) => ({ status: res.status, location: res.headers.get("location") });

  it("sends a sign-up owing the mandatory app straight to its page, with no choice page in between", async () => {
    const ada = visitor(flowMount("totp-app", { passkey: true }), env());
    await ada.form("/auth/signup", { email: "ada@example.com" });
    const signedIn = await ada.form("/auth/verify", { code: CODE });
    expect({ signedIn: answerOf(signedIn), choice: (await ada.get("/auth/enroll")).status }).toEqual({
      signedIn: { status: 303, location: "/auth/enroll/totp" },
      choice: 404,
    });
  });
});

function switchableSessionStores() {
  const outage = { down: false, asked: [] as string[] };
  const factory = (c: AppContext<MountEnv>): AuthSessionStore => {
    const live = createAuthSessionStore(createD1Client(c.env.DB as never));
    return new Proxy(live, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (!outage.down) return (value as (...held: unknown[]) => unknown).apply(target, args);
          outage.asked.push(String(prop));
          return err(new AuthStoreError("unavailable", String(prop)));
        };
      },
    });
  };
  return { outage, factory };
}

describe("the chain's session slot with the auth session store down (ROUTING_AND_MIDDLEWARE.md §3h)", () => {
  const answerOf = async (res: Response) => ({ status: res.status, location: res.headers.get("location"), body: await res.text() });

  it("serves a public page resolved anonymous, and sends a guarded one to sign-in, for a session holding no sign-in token", async () => {
    const { bindings } = hybridEnv();
    const stores = switchableSessionStores();
    const stranger = browser(hybridMount("cookie", hybridServicesOver(stores.factory)), bindings);
    const started = await stranger.form("/auth/signin", { email: "ada@example.com" });
    stores.outage.down = true;

    const funnel = await stranger.get("/fica");
    const guarded = await stranger.get(paths.account.factors());

    expect({
      started: {
        status: started.status,
        location: started.headers.get("location"),
        holdsSession: stranger.holding().startsWith("__Host-session="),
      },
      funnel: await answerOf(funnel),
      guarded: { status: guarded.status, location: guarded.headers.get("location") },
      asked: stores.outage.asked,
    }).toEqual({
      started: { status: 303, location: "/auth/verify", holdsSession: true },
      funnel: { status: 200, location: null, body: "anonymous" },
      guarded: { status: 302, location: "/auth/signin?next=%2Faccount%2Ffactors" },
      asked: [],
    });
  });

  it("answers 503 and never anonymous for a session holding a sign-in token, on a guarded and an unguarded path, and keeps it signed in", async () => {
    const { bindings } = hybridEnv();
    const stores = switchableSessionStores();
    const ada = browser(hybridMount("cookie", hybridServicesOver(stores.factory)), bindings);
    const signedIn = await ada.signIn("ada@example.com");
    stores.outage.down = true;

    const guarded = await answerOf(await ada.get(paths.account.factors()));
    const unguarded = await answerOf(await ada.get("/fica"));
    const asked = [...stores.outage.asked];
    stores.outage.down = false;
    const recovered = await answerOf(await ada.get("/fica"));

    expect({ signedIn: signedIn.status, guarded, unguarded, asked, recovered }).toEqual({
      signedIn: 303,
      guarded: { status: 503, location: null, body: "Service Unavailable" },
      unguarded: { status: 503, location: null, body: "Service Unavailable" },
      asked: ["resolve", "resolve"],
      recovered: { status: 200, location: null, body: "ada@example.com" },
    });
  });
});

interface RingEnv extends Record<string, unknown> {
  readonly DB: D1DatabaseLike;
  readonly SESSION_SECRETS: string;
  readonly CSRF_SECRETS: string;
  readonly AUTH_SECRETS: string;
  readonly APP_SECRETS: string;
}

type RingName = "session" | "csrf" | "auth" | "app";

const RING_VARIABLES = { session: "SESSION_SECRETS", csrf: "CSRF_SECRETS", auth: "AUTH_SECRETS", app: "APP_SECRETS" } as const;

const ORIGINAL_SECRETS: Record<RingName, string> = {
  session: "5d6c903ecd93afeb252bd967607746db2fdcb8551be0bd2eb1c13cc48f5ad64d",
  csrf: "16bbbb8bec48e45d6c0c9a55314bdf3afc6067371bce0f0c10c07e1395db59d8",
  auth: "ca1dfb40c29137a0ce6f91119eacab27a497b024825fc2fefcc179a61ede6ba4",
  app: "9d9311636c953143a3974810bb9960e78d0b85a4665b0ba987a57da7fe2dba9a",
};

const ROTATED_IN_SECRETS: Record<RingName, string> = {
  session: "de8c1410a5bfca985d3eb9ef1d723a35db511d765a5974f65aa769fcb613ccf3",
  csrf: "8fe0223c389a0b1eddd1d735f1a273ef783b434ed35a9272272ef0f53abd5f70",
  auth: "721f269bd8e3c55d4d5df4c9e133222594a539bb9c32703b55833d2f05ed39e2",
  app: "68851b07f2eed85cd75ace9f8e6e037361987729f2ada674d923d2c5405a6ef7",
};

const appRingOf = (secrets: string) => importKeyRing(secrets.split(",") as [string, ...string[]]);
const RING_AUTH: AuthOptions<RingEnv> = {
  ring: (bindings: RingEnv) => importAuthKeyRing(bindings.AUTH_SECRETS.split(",") as [string, ...string[]]),
};
const RECEIPT = { purpose: "receipt", value: "order-42" };

function ringEnv(): RingEnv {
  return {
    DB: createFakeAuthD1([]),
    SESSION_SECRETS: ORIGINAL_SECRETS.session,
    CSRF_SECRETS: ORIGINAL_SECRETS.csrf,
    AUTH_SECRETS: ORIGINAL_SECRETS.auth,
    APP_SECRETS: ORIGINAL_SECRETS.app,
  };
}

function rotated(bindings: RingEnv, ring: RingName): RingEnv {
  const variable = RING_VARIABLES[ring];
  return { ...bindings, [variable]: `${ROTATED_IN_SECRETS[ring]},${bindings[variable]}` };
}

function ringMount(): Forge<RingEnv> {
  const app = new Forge<RingEnv>(nullLogger);
  const ringServices = createAuthRequestServices<RingEnv>({
    auth: RING_AUTH,
    db: (c) => createD1Client(c.env.DB as never),
    notifier: () => ({ send: async () => ok() }),
    defer: () => () => undefined,
    confirmUrl: (_c, token) => token,
    unlockUrl: (_c, token) => token,
  });
  applyMiddlewareChain<RingEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"], scriptSrc: ["'self'"] },
    session: createAnonymousSession<RingEnv>({ ring: (bindings) => appRingOf(bindings.SESSION_SECRETS), storage: "cookie" }),
    csrf: { ring: (bindings) => appRingOf(bindings.CSRF_SECRETS), subject: "session" },
    guards: [{ paths: ["/submit"], origin: { allowedOrigins: ["http://localhost"] } }],
    contributions: [
      createAuthGuards<RingEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services: ringServices, signinPath: paths.auth.signin() },
        web: {},
        enrollment: {
          factors: async (c) => (await ringServices(c)).factors,
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.passkeys(),
        },
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: FAKE_UNLIMITED_GROUPS,
      }),
    ],
  });
  mapHandler(app, "GET", "/note", (context) => {
    const session = sessionCtx.get(context);
    const note = context.url.searchParams.get("set");
    if (note !== null) session.set("note", note);
    return new Response(String(session.get("note") ?? "none"));
  });
  mapHandler(app, "GET", "/csrf-token", async (context) => new Response(await issueCsrfToken(context, "/submit")));
  mapHandler(app, "POST", "/submit", () => new Response("submitted"));
  mapHandler(app, "GET", "/auth-token", async (context) => {
    const { keys } = await resolveAuthServices(context, RING_AUTH);
    return new Response(await encodeAuthToken(keys, "identity", "ada", 600_000));
  });
  mapHandler(app, "GET", "/auth-token/check", async (context) => {
    const { keys } = await resolveAuthServices(context, RING_AUTH);
    const decoded = await decodeAuthToken(keys, "identity", context.url.searchParams.get("token") ?? "");
    return new Response(decoded.ok ? "authentic" : decoded.error);
  });
  mapHandler(app, "GET", "/receipt", async (context) => {
    const ring = await appRingOf(getAppContext<RingEnv>(context).env.APP_SECRETS);
    return new Response(await signKeyRingValue(ring, RECEIPT));
  });
  mapHandler(app, "GET", "/receipt/check", async (context) => {
    const ring = await appRingOf(getAppContext<RingEnv>(context).env.APP_SECRETS);
    return new Response(await verifyKeyRingValue(ring, RECEIPT, context.url.searchParams.get("signature") ?? ""));
  });
  return app;
}

interface RingArtifacts {
  readonly cookie: string;
  readonly csrf: string;
  readonly auth: string;
  readonly app: string;
}

async function mintUnder(app: Forge<RingEnv>, bindings: RingEnv, note: string, held?: string): Promise<RingArtifacts> {
  const noted = await app.request(`/note?set=${note}`, held === undefined ? {} : { headers: { cookie: held } }, bindings);
  const cookie =
    noted.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-session="))
      ?.split(";")[0] ?? "";
  const text = async (path: string) => (await app.request(path, { headers: { cookie: held ?? cookie } }, bindings)).text();
  return { cookie, csrf: await text("/csrf-token"), auth: await text("/auth-token"), app: await text("/receipt") };
}

async function verdictsUnder(app: Forge<RingEnv>, bindings: RingEnv, artifacts: RingArtifacts, csrfCookie: string) {
  const text = async (path: string, init: RequestInit = {}) => (await app.request(path, init, bindings)).text();
  const submitted = await app.request(
    "/submit",
    {
      method: "POST",
      headers: { cookie: csrfCookie, origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: artifacts.csrf }).toString(),
    },
    bindings,
  );
  return {
    session: await text("/note", { headers: { cookie: artifacts.cookie } }),
    csrf: `${submitted.status} ${await submitted.text()}`,
    auth: await text(`/auth-token/check?token=${encodeURIComponent(artifacts.auth)}`),
    app: await text(`/receipt/check?signature=${encodeURIComponent(artifacts.app)}`),
  };
}

describe("the session, CSRF, auth and app rings rotate independently through the chain (ROUTING_AND_MIDDLEWARE.md §3h)", () => {
  const REFUSED_UNDER_ORIGINAL: Record<RingName, Partial<Record<RingName, string>>> = {
    session: { session: "none" },
    csrf: { csrf: "403 Forbidden" },
    auth: { auth: "unknown-key" },
    app: { app: "no-key" },
  };

  for (const ring of ["session", "csrf", "auth", "app"] as const) {
    it(`keeps every ring's existing cookie and tokens verifying after the ${ring} ring rotates, and signs under the new ${ring} secret alone`, async () => {
      const app = ringMount();
      const original = ringEnv();
      const rotation = rotated(original, ring);

      const before = await mintUnder(app, original, "before");
      const after = await mintUnder(app, rotation, "after", before.cookie);

      expect({
        beforeUnderRotation: await verdictsUnder(app, rotation, before, before.cookie),
        afterUnderOriginal: await verdictsUnder(app, original, after, before.cookie),
      }).toEqual({
        beforeUnderRotation: { session: "before", csrf: "200 submitted", auth: "authentic", app: "verified" },
        afterUnderOriginal: { session: "after", csrf: "200 submitted", auth: "authentic", app: "verified", ...REFUSED_UNDER_ORIGINAL[ring] },
      });
    });
  }

  it("refuses a CSRF token minted under the session ring's secret, so the policy never reads the session's ring", async () => {
    const app = ringMount();
    const original = ringEnv();
    const sharing = { ...original, CSRF_SECRETS: original.SESSION_SECRETS };

    const minted = await mintUnder(app, sharing, "shared");

    expect(await verdictsUnder(app, original, minted, minted.cookie)).toEqual({
      session: "shared",
      csrf: "403 Forbidden",
      auth: "authentic",
      app: "verified",
    });
  });
});

describe("a pending authenticator-app setup, driven through the mount over SQLite", () => {
  const USER_ID = generateUuidv7();
  const ADDRESS = `${USER_ID}@example.test`;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(USER_ID);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  function appScene(requirement: AuthSecondFactorRequirement) {
    let clock = Date.now();
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const appServices = createAuthRequestServices<MountEnv>({
      auth: { ring: () => importAuthKeyRing([LOCK_SECRET]) },
      db: (c) => createD1Client(c.env.DB as never),
      notifier: () => ({ send: async (message: AuthMessage) => (sent.push(message), ok()) }),
      defer: () => (work) => void deferred.push(work),
      confirmUrl: (_c, token) => token,
      unlockUrl: (c, token) => `${c.url.origin}${paths.auth.unlock(null, { searchParams: { token } })}`,
      secondFactors: { "totp-app": { requirement, issuer: "Forge" } },
    });
    const app = hybridMount("cookie", appServices, () => clock, { clockGuards: true });
    const bindings: MountEnv = { ...env(), DB: sqlite.d1.binding as never, LIMITER: { limit: async () => ({ success: true }) } };

    async function signedIn() {
      const holder = browser(app, bindings);
      const asked = await holder.form("/auth/signin", { email: ADDRESS });
      while (deferred.length > 0) await Promise.all(deferred.splice(0));
      const mailed = sent.findLast((message) => message.kind === "otp");
      const landed = await holder.form(asked.headers.get("location") ?? "", { code: mailed?.kind === "otp" ? mailed.code : "" });
      clock += AUTH_OTP_COOLDOWN_MS;
      return { holder, landed: landed.headers.get("location") ?? "" };
    }

    return { signedIn, at: () => clock, advance: (ms: number) => void (clock += ms) };
  }

  const setupOf = (html: string) => ({ secret: totpSecretOf(html), uri: totpUriOf(html) });

  const appRows = async () => {
    const listed = await sqlite.d1.binding
      .prepare("SELECT confirmed_at FROM auth_factors WHERE kind = 'totp-app'")
      .all<{ confirmed_at: number | null }>();
    return listed.results.map((row) => (row.confirmed_at === null ? "pending" : "confirmed"));
  };

  it("sends a stale session to verify while another session's setup is pending, shows a fresh one no secret, and lets the beginner confirm", async () => {
    const scene = appScene("optional");
    const stale = await scene.signedIn();
    scene.advance(AUTH_FRESH_STEP_UP_MS);
    const ada = await scene.signedIn();
    await ada.holder.form("/account/totp", {}, "/account/totp/begin");
    const begun = setupOf(await (await ada.holder.get("/account/totp")).text());

    const staleRes = await stale.holder.get("/account/totp");
    const staleBody = await staleRes.text();
    const other = await scene.signedIn();
    const otherRes = await other.holder.get("/account/totp");
    const otherHtml = await otherRes.text();

    const shown = setupOf(await (await ada.holder.get("/account/totp")).text());
    const { current } = await deriveTotpCodes(shown.uri, scene.at());
    const confirmed = await ada.holder.form("/account/totp", { code: current });

    expect({
      begun: begun.secret !== "",
      stale: { status: staleRes.status, location: staleRes.headers.get("location"), body: staleBody },
      other: { status: otherRes.status, begin: attrOf(otherHtml, 'method="post"', "action"), secret: setupOf(otherHtml).secret },
      resumed: shown.secret === begun.secret,
      confirmed: confirmed.status,
      rows: await appRows(),
    }).toEqual({
      begun: true,
      stale: { status: 303, location: "/auth/verify?next=%2Faccount%2Ftotp", body: "" },
      other: { status: 200, begin: "/account/totp/begin", secret: "" },
      resumed: true,
      confirmed: 303,
      rows: ["confirmed"],
    });
  });

  it("shows a second session owing the setup no secret another began, and lets the beginner confirm with no detour to verify first", async () => {
    const scene = appScene("mandatory");
    const first = await scene.signedIn();
    const second = await scene.signedIn();
    const owed = { first: new URL(first.landed, "http://localhost").pathname, second: new URL(second.landed, "http://localhost").pathname };
    const begun = await first.holder.form(first.landed, {}, "/auth/enroll/totp/begin");
    const page = begun.headers.get("location") ?? "";
    const shown = setupOf(await (await first.holder.get(page)).text());
    const elsewhere = setupOf(await (await second.holder.get(second.landed)).text());
    const { current } = await deriveTotpCodes(shown.uri, scene.at());
    const confirmed = (await first.holder.form(page, { code: current })).headers.get("location") ?? "";

    expect({
      owed,
      begunTo: new URL(page, "http://localhost").pathname,
      shown: shown.secret !== "",
      elsewhere: elsewhere.secret,
      confirmedTo: confirmed,
      rows: await appRows(),
    }).toEqual({
      owed: { first: "/auth/enroll/totp", second: "/auth/enroll/totp" },
      begunTo: "/auth/enroll/totp",
      shown: true,
      elsewhere: "",
      confirmedTo: "/account/recovery-codes",
      rows: ["confirmed"],
    });
  });

  it("refuses a replacement held open across the owner signing its session out, keeping the old secret and the owner signed in", async () => {
    const scene = appScene("optional");
    const taken = await scene.signedIn();
    await taken.holder.form("/account/totp", {}, "/account/totp/begin");
    const first = setupOf(await (await taken.holder.get("/account/totp")).text());
    await taken.holder.form("/account/totp", { code: (await deriveTotpCodes(first.uri, scene.at())).current });
    await taken.holder.form("/account/totp/replace", {}, "/account/totp/replace/begin");
    const html = await (await taken.holder.get("/account/totp/replace")).text();
    const code = (await deriveTotpCodes(setupOf(html).uri, scene.at())).current;
    const form = html.split("<form").find((part) => part.includes('action="/account/totp/replace"')) ?? "";
    const token = /name="_csrf" value="([^"]+)"/.exec(form)?.[1] ?? "";
    const owner = await scene.signedIn();
    const secretHeld = () => sqlite.d1.binding.prepare("SELECT hex(secret) AS s FROM auth_factors WHERE kind = 'totp-app'").first<string>("s");
    const before = await secretHeld();
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
      {
        async pull(controller) {
          await sqlite.d1.binding
            .prepare("DELETE FROM auth_sessions WHERE id NOT IN (SELECT id FROM auth_sessions ORDER BY id DESC LIMIT 1)")
            .run();
          controller.enqueue(new TextEncoder().encode(new URLSearchParams({ code, _csrf: token }).toString()));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" };
    const res = await taken.holder.send("/account/totp/replace", { method: "POST", headers, body, duplex: "half" } as RequestInit);
    expect({
      begun: setupOf(html).secret !== "",
      status: res.status,
      kept: (await secretHeld()) === before,
      taken: await (await taken.holder.get("/fica")).text(),
      owner: await (await owner.holder.get("/fica")).text(),
    }).toEqual({ begun: true, status: 422, kept: true, taken: "anonymous", owner: ADDRESS });
  });
});

describe("a passkey enrollment held open across an administrator's factor reset, driven through the mount over SQLite", () => {
  const USER_ID = generateUuidv7();
  const ADMIN_ID = generateUuidv7();
  const ADDRESS = `${USER_ID}@example.test`;
  const RP = { rpId: "localhost", origin: "http://localhost" };
  let sqlite: AuthSqlite;
  let key: PasskeyKeyPair;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
    key = await createPasskeyKeyPair(-7);
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(USER_ID);
    await sqlite.signUpAdmin(ADMIN_ID);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  function passkeyScene() {
    let clock = Date.now();
    const sent: AuthMessage[] = [];
    const deferred: Promise<unknown>[] = [];
    const passkeyServices = createAuthRequestServices<MountEnv>({
      auth: { ring: () => importAuthKeyRing([LOCK_SECRET]) },
      db: (c) => createD1Client(c.env.DB as never),
      notifier: () => ({ send: async (message: AuthMessage) => (sent.push(message), ok()) }),
      defer: () => (work) => void deferred.push(work),
      confirmUrl: (_c, token) => token,
      unlockUrl: (c, token) => `${c.url.origin}${paths.auth.unlock(null, { searchParams: { token } })}`,
      secondFactors: { passkey: { requirement: "optional", rpName: "Forge", ...RP } },
    });
    const app = hybridMount("cookie", passkeyServices, () => clock, { clockGuards: true });
    const bindings: MountEnv = { ...env(), DB: sqlite.d1.binding as never, LIMITER: { limit: async () => ({ success: true }) } };
    const settle = async () => {
      while (deferred.length > 0) await Promise.all(deferred.splice(0));
    };

    async function signedIn() {
      const holder = browser(app, bindings);
      const asked = await holder.form("/auth/signin", { email: ADDRESS });
      await settle();
      const mailed = sent.findLast((message) => message.kind === "otp");
      await holder.form(asked.headers.get("location") ?? "", { code: mailed?.kind === "otp" ? mailed.code : "" });
      clock += AUTH_OTP_COOLDOWN_MS;
      return holder;
    }

    async function enroll(holder: Awaited<ReturnType<typeof signedIn>>, whileHeld: () => Promise<void>): Promise<Response> {
      const html = await (await holder.get("/account/passkeys/new")).text();
      const on = (attr: string) => attrOf(html, PASSKEY_VERIFY_PATH_ATTR, attr);
      const headers = (token: string) => ({ origin: RP.origin, "content-type": "application/json", [CSRF_HEADER_DEFAULT]: token });
      const begun = await holder.send(on(PASSKEY_OPTIONS_PATH_ATTR), {
        method: "POST",
        headers: headers(on(PASSKEY_OPTIONS_TOKEN_ATTR)),
        body: "{}",
      });
      const { challenge } = (await begun.json()) as { challenge: string };
      const credential = await createFakePasskeyRegistration({ key, ...RP, challenge, credentialId: new Uint8Array([9, 8, 7, 6]) });
      const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          async pull(controller) {
            await whileHeld();
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ credential })));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      return holder.send(on(PASSKEY_VERIFY_PATH_ATTR), {
        method: "POST",
        headers: headers(on(PASSKEY_VERIFY_TOKEN_ATTR)),
        body,
        duplex: "half",
      } as RequestInit);
    }

    const noticesSent = async () => {
      await settle();
      return sent.filter((message) => message.kind !== "otp").length;
    };
    return { signedIn, enroll, noticesSent, at: () => clock };
  }

  const heldBy = async (table: string) =>
    sqlite.d1.binding.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(convertUuidToBytes(USER_ID)).first<number>("n");

  it("refuses the finish at 400, registering nothing, telling nobody and leaving the owner's new session signed in", async () => {
    const scene = passkeyScene();
    const taken = await scene.signedIn();
    let owner: Awaited<ReturnType<typeof scene.signedIn>> | undefined;
    const finished = await scene.enroll(taken, async () => {
      const reset = await createAdminUserStore(sqlite.client).resetFactors({ id: USER_ID, at: scene.at(), adminId: ADMIN_ID });
      expect(reset).toEqual(ok("changed"));
      owner = await scene.signedIn();
    });
    expect({
      status: finished.status,
      credentials: await heldBy("auth_credentials"),
      factors: await heldBy("auth_factors"),
      notices: await scene.noticesSent(),
      taken: await (await taken.get("/fica")).text(),
      owner: await (await owner?.get("/fica"))?.text(),
    }).toEqual({ status: 400, credentials: 0, factors: 0, notices: 0, taken: "anonymous", owner: ADDRESS });
  });

  it("registers the passkey a finish held open with no reset presents, and tells the owner", async () => {
    const scene = passkeyScene();
    const finished = await scene.enroll(await scene.signedIn(), async () => {});
    expect({
      status: finished.status,
      credentials: await heldBy("auth_credentials"),
      factors: await heldBy("auth_factors"),
      notices: await scene.noticesSent(),
    }).toEqual({ status: 200, credentials: 1, factors: 1, notices: 1 });
  });
});
