import { afterEach, describe, expect, it } from "bun:test";

import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { createCsrfMintStage, csrfMinterCtx } from "../../form/csrf";
import { csrfFieldCtx } from "../../form/csrf-context";
import { ok } from "../../result/result";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { mapHandler } from "../../testing/route";
import { createFactorRegistry } from "../factors/registry";
import type { AuthSecondFactorService } from "../factors/types";
import {
  PASSKEY_CSRF_HEADER_ATTR,
  PASSKEY_CSRF_HEADER_DEFAULT,
  PASSKEY_MODE_ATTR,
  PASSKEY_OPTIONS_PATH_ATTR,
  PASSKEY_OPTIONS_TOKEN_ATTR,
  PASSKEY_SCOPE,
} from "../passkey-contract";
import type { AuthSessionStore } from "../types";
import { createSigninActions } from "./actions";
import { approvalCtx, createAuthGuards, requireFreshStepUp } from "./guards";
import { AUTH_PENDING_SIGNIN_SESSION_KEY, AUTH_SESSION_TOKEN_KEY, establishAuthSession } from "./identity";
import { loadSignin } from "./loaders";
import { registerAccount, registerAdmin, registerAuth } from "./register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type { AuthIdentity, AuthWebOptions } from "./types";
import {
  admitAuthIdentity,
  attrOf,
  attrsOf,
  createFakeAuthCredential,
  createFakeAuthCredentialStore,
  createFakeAuthServices,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthSigninFlow,
  createFakeAuthUser,
  createFakeAuthUserStore,
  FAKE_TURNSTILE,
  createFakeAuthSiteverify,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  createFakeFactorService,
  createFakeSecondFactorOffering,
  createFakeFactorStore,
  fakeSessionCookie,
  restoreAuthSiteverify,
  SOLVED_TURNSTILE_FIELD,
  solvedTurnstile,
  valuesOf,
} from "./web.fixture";

afterEach(restoreAuthSiteverify);

const CSRF_SECRET = "38f516127047072640d79f757593f8c971ed2324a5e1db688f6f129f9b0478db";

interface AppSeed {
  readonly userId?: string;
  readonly admin?: boolean;
  readonly pendingEmail?: string;
  readonly identityWrites?: string[];
  readonly fixedCsrf?: boolean;
  readonly csrfHeaderName?: string;
  readonly csrfTokenField?: string;
  readonly signedIn?: { readonly sessions: AuthSessionStore; readonly at: number };
  readonly fresh?: boolean;
}

const freshlySteppedUp = requireFreshStepUp({ stepUpPath: "/auth/verify" });

function authApp(seed: AppSeed = {}): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", async (context, next) => {
    const session = sessionCtx.get(context);
    let identity: AuthIdentity | undefined;
    if (seed.userId !== undefined) {
      const at = seed.signedIn?.at ?? Date.now();
      await establishAuthSession(session, seed.signedIn?.sessions ?? createFakeAuthSessionStore([]), seed.userId, at, at, { kind: "email-otp" });
      const stepUpAt = seed.fresh === true ? Date.now() : null;
      identity = {
        userId: seed.userId,
        email: "ada@example.com",
        isAdmin: seed.admin === true,
        sessionId: "s1",
        stepUpAt,
        stepUpKind: stepUpAt === null ? null : "email-otp",
      };
      approvalCtx.set(context, Date.now());
    }
    if (seed.pendingEmail !== undefined) session.set(AUTH_PENDING_SIGNIN_SESSION_KEY, seed.pendingEmail);
    const writes = seed.identityWrites;
    if (writes !== undefined) {
      const write = session.set.bind(session);
      session.set = ((key: string, value: unknown) => {
        if (key === AUTH_SESSION_TOKEN_KEY) writes.push(String(value));
        return write(key as never, value as never);
      }) as typeof session.set;
    }
    const admitted = seed.fresh === true ? async () => freshlySteppedUp(context, next) : next;
    return identity === undefined ? next() : admitAuthIdentity(context, identity, admitted);
  });

  if (seed.fixedCsrf === true) {
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, (path) => Promise.resolve(`csrf-for:${path}`));
      csrfFieldCtx.set(context, "_csrf");
      return next();
    });
  } else {
    const ring = importKeyRing([CSRF_SECRET]);
    app.use(
      "*",
      createCsrfMintStage({
        ring: () => ring,
        subject: false,
        ...(seed.csrfHeaderName === undefined ? {} : { headerName: seed.csrfHeaderName }),
        ...(seed.csrfTokenField === undefined ? {} : { tokenField: seed.csrfTokenField }),
      }),
    );
  }
  return app;
}

function client(app: Forge) {
  let cookie = "";
  return async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (cookie !== "") headers.set("cookie", cookie);
    const res = await app.request(path, { ...init, headers });
    const set = res.headers.get("set-cookie");
    if (set !== null) cookie = set.split(";")[0] ?? cookie;
    return res;
  };
}

function formBody(fields: Record<string, string>, method = "POST"): RequestInit {
  return { method, body: new URLSearchParams(fields).toString(), headers: { "content-type": "application/x-www-form-urlencoded" } };
}

describe("registerAuth — the public credential POSTs refuse to run outside `createAuthGuards`", () => {
  const CREDENTIAL_POSTS = ["/auth/signin", "/auth/signup", "/auth/verify", "/auth/verify/resend", "/auth/unlock"];

  async function answers(app: Forge) {
    app.setOnError((error) => new Response(error.message, { status: 500 }));
    return Promise.all(
      CREDENTIAL_POSTS.map(async (path) => {
        const res = await app.request(path, formBody({}));
        return { path, status: res.status, body: res.status === 500 ? await res.text() : "" };
      }),
    );
  }

  it("answers 500 on each, naming the route and both ways to guard it, when no `createAuthGuards` group covers it", async () => {
    const app = authApp({ fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), createFakeAuthWebOptions());
    expect(await answers(app)).toEqual(
      CREDENTIAL_POSTS.map((path) => ({
        path,
        status: 500,
        body: `registerAuth: \`POST ${path}\` ran without the origin check and rate limit \`createAuthGuards\` provides — pass its contribution to \`applyMiddlewareChain\`, or set \`guards: false\` on the options if the app guards this route itself.`,
      })),
    );
  });

  it("serves each behind the guards of a `createAuthGuards` group", async () => {
    const app = authApp({ fixedCsrf: true });
    const { guards } = createAuthGuards({
      routes: { auth: defineAuthRoutes("/auth"), account: defineAccountRoutes("/account"), admin: defineAdminRoutes("/admin") },
      auth: { services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([]) }), signinPath: "/auth/signin" },
      enrollment: {
        factors: () => createFakeFactorRegistry([]),
        enrollmentPaths: { kinds: { "totp-app": "/auth/enroll/totp" } },
        stepUpPath: "/auth/verify",
        settledPath: "/",
      },
      web: {},
      origin: { allowedOrigins: ["https://app.example"] },
      rateLimit: { auth: false, account: false, admin: false },
    });
    for (const group of guards) {
      const covered = group.paths.filter((path) => CREDENTIAL_POSTS.includes(path));
      for (const path of covered) app.use(path, ...(group.guards ?? []));
    }
    registerAuth(app, defineAuthRoutes("/auth"), createFakeAuthWebOptions());
    expect((await answers(app)).filter((answer) => answer.body.startsWith("registerAuth:"))).toEqual([]);
  });

  it("serves each under `guards: false`, for an app that guards them itself", async () => {
    const app = authApp({ fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), { ...createFakeAuthWebOptions(), guards: false });
    expect((await answers(app)).filter((answer) => answer.body.startsWith("registerAuth:"))).toEqual([]);
  });
});

describe("registerAccount — the email-change confirmation POST refuses to run outside `createAuthGuards`", () => {
  const CONFIRM_POST = "/account/email-change/confirm";

  async function answer(app: Forge) {
    app.setOnError((error) => new Response(error.message, { status: 500 }));
    const res = await app.request(CONFIRM_POST, formBody({}));
    return { status: res.status, body: res.status === 500 ? await res.text() : "" };
  }

  it("answers 500, naming the route and both ways to guard it, when no `createAuthGuards` group covers it", async () => {
    const app = authApp({ fixedCsrf: true });
    registerAccount(app, defineAccountRoutes("/account"), createFakeAuthWebOptions());
    expect(await answer(app)).toEqual({
      status: 500,
      body: `registerAccount: \`POST ${CONFIRM_POST}\` ran without the origin check and rate limit \`createAuthGuards\` provides — pass its contribution to \`applyMiddlewareChain\`, or set \`guards: false\` on the options if the app guards this route itself.`,
    });
  });

  it("serves it behind the guards of its own `createAuthGuards` group", async () => {
    const app = authApp({ fixedCsrf: true });
    const { guards } = createAuthGuards({
      routes: { auth: defineAuthRoutes("/auth"), account: defineAccountRoutes("/account"), admin: defineAdminRoutes("/admin") },
      auth: { services: createFakeAuthServicesResolver({ sessions: createFakeAuthSessionStore([]) }), signinPath: "/auth/signin" },
      enrollment: {
        factors: () => createFakeFactorRegistry([]),
        enrollmentPaths: { kinds: { "totp-app": "/auth/enroll/totp" } },
        stepUpPath: "/auth/verify",
        settledPath: "/",
      },
      web: {},
      origin: { allowedOrigins: ["https://app.example"] },
      rateLimit: { auth: false, account: false, admin: false },
    });
    for (const group of guards) {
      if (group.paths.includes(CONFIRM_POST)) app.use(CONFIRM_POST, ...(group.guards ?? []));
    }
    registerAccount(app, defineAccountRoutes("/account"), createFakeAuthWebOptions());
    expect(await answer(app)).toEqual({ status: 422, body: "" });
  });

  it("serves it under `guards: false`, for an app that guards it itself", async () => {
    const app = authApp({ fixedCsrf: true });
    registerAccount(app, defineAccountRoutes("/account"), { ...createFakeAuthWebOptions(), guards: false });
    expect(await answer(app)).toEqual({ status: 422, body: "" });
  });
});

describe("registerAuth mounted against the pieces on a custom route", () => {
  it("renders byte-identical markup for a page a consumer mounted itself", async () => {
    const options = createFakeAuthWebOptions();

    const registered = authApp({ fixedCsrf: true });
    registerAuth(registered, defineAuthRoutes("/auth"), options);

    const custom = authApp({ fixedCsrf: true });
    mapHandler(custom, "GET", "/mine/enter", (context) => loadSignin(getAppContext(context), options));
    const actions = createSigninActions(options);
    mapHandler(custom, "POST", "/mine/enter", actions.signinSubmit);

    const fromForge = await (await registered.request("/auth/signin")).text();
    const fromConsumer = await (await custom.request("/mine/enter")).text();

    expect(fromConsumer).toBe(fromForge);
    expect(attrOf(fromForge, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/auth/signin");
  });

  it("carries the same submit outcome through the consumer's own route", async () => {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const options = createFakeAuthWebOptions({ turnstile: FAKE_TURNSTILE });
    const custom = authApp({ fixedCsrf: true });
    mapHandler(custom, "POST", "/mine/enter", createSigninActions(options).signinSubmit);

    const res = await custom.request(
      "/mine/enter",
      formBody({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: "csrf-for:/auth/signin" }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });
});

describe("register* independence", () => {
  it("mounts the account routes with neither of the other two registered", async () => {
    const services = createFakeAuthServices({ factors: createFakeFactorRegistry(["passkey"]) });
    const options = createFakeAuthWebOptions({ resolveServices: () => services });
    const app = authApp({ userId: "u1", fixedCsrf: true });
    registerAccount(app, defineAccountRoutes("/account"), options);

    const fetch = client(app);
    expect((await fetch("/account/passkeys")).status).toBe(200);
    expect((await fetch("/account/email-change/confirm")).status).toBe(422);
    expect((await fetch("/auth/signin")).status).toBe(404);
    expect((await fetch("/admin/users")).status).toBe(404);
  });

  it("mounts the admin routes with neither of the other two registered", async () => {
    const options = createFakeAuthWebOptions();
    const app = authApp({ userId: "u1", admin: true, fixedCsrf: true });
    registerAdmin(app, defineAdminRoutes("/admin"), options);

    const fetch = client(app);
    expect((await fetch("/admin/users")).status).toBe(200);
    expect((await fetch("/admin/elevate")).status).toBe(200);
    expect((await fetch("/account/passkeys")).status).toBe(404);
  });

  it("mounts the auth routes with neither of the other two registered", async () => {
    const options = createFakeAuthWebOptions();
    const app = authApp({ fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const fetch = client(app);
    expect((await fetch("/auth/signin")).status).toBe(200);
    expect((await fetch("/auth/signup")).status).toBe(200);
    expect((await fetch("/auth/unlock")).status).toBe(422);
    expect((await fetch("/account/passkeys")).status).toBe(404);
  });
});

describe("register* without turnstile", () => {
  const { turnstile: _, ...untyped } = createFakeAuthWebOptions();
  const noTurnstile = untyped as unknown as AuthWebOptions;

  it("throws at registerAuth and registerAccount, naming the factory and the option, so no form mounts unchallenged", () => {
    expect(() => registerAuth(authApp(), defineAuthRoutes("/auth"), noTurnstile)).toThrow("createSigninActions: no `turnstile` was passed");
    expect(() => registerAccount(authApp(), defineAccountRoutes("/account"), noTurnstile)).toThrow(
      "createEmailChangeActions: no `turnstile` was passed",
    );
  });

  it("refuses options with no turnstile at bun check, and takes them with it", () => {
    const { turnstile: _turnstile, ...rest } = createFakeAuthWebOptions();
    // @ts-expect-error — turnstile is required
    const missing = (): AuthWebOptions => ({ ...rest });
    const declared = (): AuthWebOptions => ({ ...rest, turnstile: {} });
    void [missing, declared];
  });
});

describe("the CSRF policy over the registered routes", () => {
  it("refuses a submission carrying no token with the exact refusal", async () => {
    const options = createFakeAuthWebOptions();
    const app = authApp();
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const res = await app.request("/auth/signin", formBody({ email: "ada@example.com" }));
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  it("accepts a submission carrying the token the page rendered", async () => {
    createFakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const options = createFakeAuthWebOptions({ turnstile: FAKE_TURNSTILE, guards: false });
    const app = authApp();
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const fetch = client(app);
    const token = attrOf(await (await fetch("/auth/signin")).text(), 'data-slot="form-csrf"', "value");
    const res = await fetch("/auth/signin", formBody({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token }));

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });
});

describe("the CSRF policy over a passkey list of more than one row", () => {
  it("accepts the second row's own token on the second row's remove path", async () => {
    const services = createFakeAuthServices({
      credentials: createFakeAuthCredentialStore([
        createFakeAuthCredential({ id: "c1", userId: "u1" }),
        createFakeAuthCredential({ id: "c2", userId: "u1" }),
      ]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = authApp({ userId: "u1", fresh: true });
    registerAccount(app, defineAccountRoutes("/account"), createFakeAuthWebOptions({ resolveServices: () => services }));

    const fetch = client(app);
    const headers = valuesOf(await (await fetch("/account/passkeys")).text(), "hx-headers");
    expect(headers).toHaveLength(2);
    const second = JSON.parse((headers[1] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    const res = await fetch("/account/passkeys/c2/remove", { method: "POST", headers: second, body: new URLSearchParams() });
    expect(res.status).toBe(303);
  });
});

describe("the CSRF header a renamed deployment writes into an hx-post row", () => {
  const HEADER = "X-App-Csrf";

  function listApp() {
    const services = createFakeAuthServices({
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u1" })]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = authApp({ userId: "u1", csrfHeaderName: HEADER, fresh: true });
    registerAccount(app, defineAccountRoutes("/account"), createFakeAuthWebOptions({ resolveServices: () => services }));
    return app;
  }

  it("renders the row's token under the app's own header name", async () => {
    const html = await (await client(listApp())("/account/passkeys")).text();
    const headers = JSON.parse((valuesOf(html, "hx-headers")[0] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    expect(Object.keys(headers)).toEqual([HEADER]);
  });

  it("accepts that row's remove with the token in that header alone", async () => {
    const fetch = client(listApp());
    const html = await (await fetch("/account/passkeys")).text();
    const headers = JSON.parse((valuesOf(html, "hx-headers")[0] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    const res = await fetch("/account/passkeys/c1/remove", { method: "POST", headers, body: new URLSearchParams() });
    expect(res.status).toBe(303);
  });
});

describe("the CSRF field a renamed deployment names in a native form", () => {
  const FIELD = "app_csrf";

  it("renders the sign-out confirmation's token under the app's own field, and accepts a native POST carrying it there", async () => {
    const app = authApp({ userId: "u1", csrfTokenField: FIELD });
    registerAuth(app, defineAuthRoutes("/auth"), createFakeAuthWebOptions({ guards: false }));
    const fetch = client(app);
    const html = await (await fetch("/auth/signout")).text();
    const hidden = attrsOf(html, 'data-slot="form-csrf"');

    const res = await fetch("/auth/signout", formBody({ [hidden["name"] ?? ""]: hidden["value"] ?? "" }));
    expect({ field: hidden["name"], status: res.status }).toEqual({ field: FIELD, status: 303 });
  });
});

describe("the session identity a verification writes", () => {
  const signedIn = createFakeAuthUser({ id: "u9", email: "grace@example.com" });

  const sessions = createFakeAuthSessionStore([signedIn]);

  function verifyOptions(passes: boolean): AuthWebOptions {
    const services = createFakeAuthServices({
      sessions,
      signin: createFakeAuthSigninFlow(
        passes ? { complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } }) } : {},
      ),
    });
    return createFakeAuthWebOptions({ resolveServices: () => services, turnstile: FAKE_TURNSTILE, guards: false });
  }

  it("writes the identity exactly once on a passing verification, as the token of the one row it created", async () => {
    const identityWrites: string[] = [];
    const app = authApp({ pendingEmail: "grace@example.com", identityWrites, fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), verifyOptions(true));
    const before = new Set(sessions.rows.keys());

    createFakeAuthSiteverify(solvedTurnstile("auth-verify"));
    const res = await app.request("/auth/verify", formBody({ code: "123456", ...SOLVED_TURNSTILE_FIELD, _csrf: "x" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/passkeys");
    const written = await Promise.all(identityWrites.map(async (token) => bytesToHex(await sha256(token))));
    const created = [...sessions.rows.keys()].filter((key) => !before.has(key));
    expect({ written, created }).toEqual({ written: created, created: [expect.stringMatching(/^[0-9a-f]{64}$/)] });
  });

  it("writes no identity at all on a refused verification", async () => {
    const identityWrites: string[] = [];
    const app = authApp({ pendingEmail: "grace@example.com", identityWrites, fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), verifyOptions(false));

    createFakeAuthSiteverify(solvedTurnstile("auth-verify"));
    const res = await app.request("/auth/verify", formBody({ code: "123456", ...SOLVED_TURNSTILE_FIELD, _csrf: "x" }));
    expect(res.status).toBe(422);
    expect(identityWrites).toEqual([]);
  });
});

describe("the CSRF header name a renamed deployment stamps on the passkey scope", () => {
  const signedIn = createFakeAuthUser({ id: "u9", email: "grace@example.com" });
  const HEADER = "X-App-Csrf";
  const sessions = createFakeAuthSessionStore([signedIn]);
  const seed = { userId: "u9", csrfHeaderName: HEADER, signedIn: { sessions, at: 1_000 } };

  function passkeyOptions(): AuthWebOptions {
    const passkey = {
      ...createFakeFactorService("passkey"),
      beginEnrollment: async () => ok({ options: { rpId: "example.com" } }),
    } as AuthSecondFactorService;
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([signedIn]),
      sessions,
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([passkey], ["passkey"]),
      }),
    });
    return createFakeAuthWebOptions({ resolveServices: () => services });
  }

  it("renders the app's own header name on the enrollment scope root", async () => {
    const app = authApp(seed);
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const html = await (await client(app)("/auth/enroll/passkey")).text();
    const attrs = attrsOf(html, `data-scope="${PASSKEY_SCOPE}"`);

    expect(attrs[PASSKEY_CSRF_HEADER_ATTR]).toBe(HEADER);
    expect(attrs[PASSKEY_MODE_ATTR]).toBe("registration");
  });

  it("accepts the ceremony token on the header the page named", async () => {
    const app = authApp(seed);
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const fetch = client(app);
    const attrs = attrsOf(await (await fetch("/auth/enroll/passkey")).text(), `data-scope="${PASSKEY_SCOPE}"`);
    const res = await fetch(attrs[PASSKEY_OPTIONS_PATH_ATTR] as string, {
      method: "POST",
      headers: { [HEADER]: attrs[PASSKEY_OPTIONS_TOKEN_ATTR] as string, "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
  });

  it("still refuses that same token on the default header name, falling back to a JSON body it cannot read as a form", async () => {
    const app = authApp(seed);
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const fetch = client(app);
    const attrs = attrsOf(await (await fetch("/auth/enroll/passkey")).text(), `data-scope="${PASSKEY_SCOPE}"`);
    const res = await fetch(attrs[PASSKEY_OPTIONS_PATH_ATTR] as string, {
      method: "POST",
      headers: { [PASSKEY_CSRF_HEADER_DEFAULT]: attrs[PASSKEY_OPTIONS_TOKEN_ATTR] as string, "content-type": "application/json" },
      body: "{}",
    });

    expect([res.status, await res.text()]).toEqual([400, "Bad Request"]);
  });
});
