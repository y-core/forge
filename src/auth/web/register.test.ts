import { afterEach, describe, expect, it } from "bun:test";

import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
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
import { createSigninActions } from "./actions";
import { approvalCtx } from "./guards";
import { AUTH_PENDING_SIGNIN_SESSION_KEY, AUTH_SESSION_TOKEN_KEY, establishAuthSession } from "./identity";
import { loadSignin } from "./loaders";
import { registerAccount, registerAdmin, registerAuth } from "./register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./routes";
import type { AuthIdentity, AuthWebOptions } from "./types";
import {
  admitAuthIdentity,
  attrOf,
  attrsOf,
  fakeAuthCredential,
  fakeAuthCredentialStore,
  fakeAuthServices,
  fakeAuthSessionStore,
  fakeAuthSigninFlow,
  fakeAuthUser,
  fakeAuthUserStore,
  FAKE_TURNSTILE,
  fakeAuthSiteverify,
  fakeAuthWebOptions,
  fakeFactorRegistry,
  fakeFactorService,
  fakeSecondFactorOffering,
  fakeFactorStore,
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
  /** Whether the seeded identity is an administrator, as `requireAdmin` would have found it. */
  readonly admin?: boolean;
  readonly pendingEmail?: string;
  /** Every token written under the signed-in session key, in order. */
  readonly identityWrites?: string[];
  /** Mint deterministic tokens instead of the CSRF policy's, so two renders can be compared byte for byte. */
  readonly fixedCsrf?: boolean;
  /** The header the app's CSRF policy checks the token on, when the app renames it. */
  readonly csrfHeaderName?: string;
}

function authApp(seed: AppSeed = {}): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", async (context, next) => {
    const session = sessionCtx.get(context);
    // These files mount the routes without `createAuthGuards`, so the identity the guards would have
    // established is seeded here instead — a page reads `authCtx` and never the session.
    let identity: AuthIdentity | undefined;
    if (seed.userId !== undefined) {
      await establishAuthSession(session, fakeAuthSessionStore([]), seed.userId, Date.now(), Date.now(), { kind: "email-otp" });
      identity = { userId: seed.userId, email: "ada@example.com", isAdmin: seed.admin === true, sessionId: "s1", stepUpAt: null, stepUpKind: null };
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
    return identity === undefined ? next() : admitAuthIdentity(context, identity, next);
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
      createCsrfMintStage({ ring: () => ring, subject: false, ...(seed.csrfHeaderName === undefined ? {} : { headerName: seed.csrfHeaderName }) }),
    );
  }
  return app;
}

/** One app plus a cookie jar, so a redirect chain keeps the session it was given. */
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

describe("registerAuth mounted against the pieces on a custom route", () => {
  it("renders byte-identical markup for a page a consumer mounted itself", async () => {
    const options = fakeAuthWebOptions();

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
    fakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const options = fakeAuthWebOptions({ turnstile: FAKE_TURNSTILE });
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
    const services = fakeAuthServices({ factors: fakeFactorRegistry(["passkey"]) });
    const options = fakeAuthWebOptions({ resolveServices: () => services });
    const app = authApp({ userId: "u1", fixedCsrf: true });
    registerAccount(app, defineAccountRoutes("/account"), options);

    const fetch = client(app);
    expect((await fetch("/account/passkeys")).status).toBe(200);
    expect((await fetch("/auth/signin")).status).toBe(404);
    expect((await fetch("/admin/users")).status).toBe(404);
  });

  it("mounts the admin routes with neither of the other two registered", async () => {
    const options = fakeAuthWebOptions();
    const app = authApp({ userId: "u1", admin: true, fixedCsrf: true });
    registerAdmin(app, defineAdminRoutes("/admin"), options);

    const fetch = client(app);
    expect((await fetch("/admin/users")).status).toBe(200);
    expect((await fetch("/admin/elevate")).status).toBe(200);
    expect((await fetch("/account/passkeys")).status).toBe(404);
  });

  it("mounts the auth routes with neither of the other two registered", async () => {
    const options = fakeAuthWebOptions();
    const app = authApp({ fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const fetch = client(app);
    expect((await fetch("/auth/signin")).status).toBe(200);
    expect((await fetch("/auth/signup")).status).toBe(200);
    expect((await fetch("/account/passkeys")).status).toBe(404);
  });
});

describe("register* without turnstile", () => {
  const { turnstile: _, ...untyped } = fakeAuthWebOptions();
  const noTurnstile = untyped as unknown as AuthWebOptions;

  it("throws at registerAuth and registerAccount, naming the factory and the option, so no form mounts unchallenged", () => {
    expect(() => registerAuth(authApp(), defineAuthRoutes("/auth"), noTurnstile)).toThrow("createSigninActions: no `turnstile` was passed");
    expect(() => registerAccount(authApp(), defineAccountRoutes("/account"), noTurnstile)).toThrow(
      "createEmailChangeActions: no `turnstile` was passed",
    );
  });

  it("refuses options with no turnstile at bun check, and takes them with it", () => {
    const { turnstile: _turnstile, ...rest } = fakeAuthWebOptions();
    // @ts-expect-error — turnstile is required
    const missing = (): AuthWebOptions => ({ ...rest });
    const declared = (): AuthWebOptions => ({ ...rest, turnstile: {} });
    void [missing, declared];
  });
});

describe("the CSRF policy over the registered routes", () => {
  it("refuses a submission carrying no token with the exact refusal", async () => {
    const options = fakeAuthWebOptions();
    const app = authApp();
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const res = await app.request("/auth/signin", formBody({ email: "ada@example.com" }));
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  it("accepts a submission carrying the token the page rendered", async () => {
    fakeAuthSiteverify(solvedTurnstile("auth-signin"));
    const options = fakeAuthWebOptions({ turnstile: FAKE_TURNSTILE });
    const app = authApp();
    registerAuth(app, defineAuthRoutes("/auth"), options);

    const fetch = client(app);
    const token = attrOf(await (await fetch("/auth/signin")).text(), 'data-slot="form-csrf"', "value");
    const res = await fetch("/auth/signin", formBody({ email: "ada@example.com", ...SOLVED_TURNSTILE_FIELD, _csrf: token }));

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });
});

// The assertion that would have caught the original defect: a page-level token was minted for the
// first row, so every other Remove button posted a token bound to another row's path and got a 403.
describe("the CSRF policy over a passkey list of more than one row", () => {
  it("accepts the second row's own token on the second row's remove path", async () => {
    const services = fakeAuthServices({
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u1" }), fakeAuthCredential({ id: "c2", userId: "u1" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const app = authApp({ userId: "u1" });
    registerAccount(app, defineAccountRoutes("/account"), fakeAuthWebOptions({ resolveServices: () => services }));

    const fetch = client(app);
    const headers = valuesOf(await (await fetch("/account/passkeys")).text(), "hx-headers");
    expect(headers).toHaveLength(2);
    const second = JSON.parse((headers[1] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    const res = await fetch("/account/passkeys/c2", { method: "DELETE", headers: second });
    expect(res.status).toBe(200);
  });
});

// The defect this covers: `Form` wrote the literal `"X-CSRF-Token"` into every `hx-headers`, and an
// `hx-delete` row sends no body, so under a renamed header the Remove button had no token at all.
describe("the CSRF header a renamed deployment writes into an hx-delete row", () => {
  const HEADER = "X-App-Csrf";

  function listApp() {
    const services = fakeAuthServices({
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u1" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const app = authApp({ userId: "u1", csrfHeaderName: HEADER });
    registerAccount(app, defineAccountRoutes("/account"), fakeAuthWebOptions({ resolveServices: () => services }));
    return app;
  }

  it("renders the row's token under the app's own header name", async () => {
    const html = await (await client(listApp())("/account/passkeys")).text();
    const headers = JSON.parse((valuesOf(html, "hx-headers")[0] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    expect(Object.keys(headers)).toEqual([HEADER]);
  });

  it("accepts that row's remove with no body, which is the only carrier it has", async () => {
    const fetch = client(listApp());
    const html = await (await fetch("/account/passkeys")).text();
    const headers = JSON.parse((valuesOf(html, "hx-headers")[0] as string).replaceAll("&quot;", '"')) as Record<string, string>;

    const res = await fetch("/account/passkeys/c1", { method: "DELETE", headers });
    expect(res.status).toBe(200);
  });
});

describe("the session identity a verification writes", () => {
  const signedIn = fakeAuthUser({ id: "u9", email: "grace@example.com" });

  function verifyOptions(passes: boolean): AuthWebOptions {
    const services = fakeAuthServices({
      signin: fakeAuthSigninFlow(
        passes ? { complete: async () => ok({ user: signedIn, kind: "email-otp" as const, resolution: { status: "satisfied" as const } }) } : {},
      ),
    });
    return fakeAuthWebOptions({ resolveServices: () => services, turnstile: FAKE_TURNSTILE });
  }

  it("writes the identity exactly once on a passing verification", async () => {
    const identityWrites: string[] = [];
    const app = authApp({ pendingEmail: "grace@example.com", identityWrites, fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), verifyOptions(true));

    fakeAuthSiteverify(solvedTurnstile("auth-verify"));
    const res = await app.request("/auth/verify", formBody({ code: "123456", ...SOLVED_TURNSTILE_FIELD, _csrf: "x" }));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/passkeys");
    expect(identityWrites).toHaveLength(1);
  });

  it("writes no identity at all on a refused verification", async () => {
    const identityWrites: string[] = [];
    const app = authApp({ pendingEmail: "grace@example.com", identityWrites, fixedCsrf: true });
    registerAuth(app, defineAuthRoutes("/auth"), verifyOptions(false));

    fakeAuthSiteverify(solvedTurnstile("auth-verify"));
    const res = await app.request("/auth/verify", formBody({ code: "123456", ...SOLVED_TURNSTILE_FIELD, _csrf: "x" }));
    expect(res.status).toBe(422);
    expect(identityWrites).toEqual([]);
  });
});

// The defect this covers: the controller sent the CSRF policy's default header against an app that
// had renamed it, so both halves of every ceremony 403-ed with nothing on the page to explain it.
describe("the CSRF header name a renamed deployment stamps on the passkey scope", () => {
  const signedIn = fakeAuthUser({ id: "u9", email: "grace@example.com" });
  const HEADER = "X-App-Csrf";

  function passkeyOptions(): AuthWebOptions {
    const passkey = {
      ...fakeFactorService("passkey"),
      beginEnrolment: async () => ok({ options: { rpId: "example.com" } }),
    } as AuthSecondFactorService;
    const services = fakeAuthServices({
      users: fakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(fakeFactorStore([]), {
        primary: fakeFactorService("email-otp"),
        second: fakeSecondFactorOffering([passkey], ["passkey"]),
      }),
    });
    return fakeAuthWebOptions({ resolveServices: () => services });
  }

  it("renders the app's own header name on the enrolment scope root", async () => {
    const app = authApp({ userId: "u9", csrfHeaderName: HEADER });
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const html = await (await client(app)("/auth/enrol/passkey")).text();
    const attrs = attrsOf(html, `data-scope="${PASSKEY_SCOPE}"`);

    expect(attrs[PASSKEY_CSRF_HEADER_ATTR]).toBe(HEADER);
    expect(attrs[PASSKEY_MODE_ATTR]).toBe("registration");
  });

  it("accepts the ceremony token on the header the page named", async () => {
    const app = authApp({ userId: "u9", csrfHeaderName: HEADER });
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const fetch = client(app);
    const attrs = attrsOf(await (await fetch("/auth/enrol/passkey")).text(), `data-scope="${PASSKEY_SCOPE}"`);
    const res = await fetch(attrs[PASSKEY_OPTIONS_PATH_ATTR] as string, {
      method: "POST",
      headers: { [HEADER]: attrs[PASSKEY_OPTIONS_TOKEN_ATTR] as string, "content-type": "application/json" },
      body: "{}",
    });

    expect(res.status).toBe(200);
  });

  it("still refuses that same token on the default header name, falling back to a JSON body it cannot read as a form", async () => {
    const app = authApp({ userId: "u9", csrfHeaderName: HEADER });
    registerAuth(app, defineAuthRoutes("/auth"), passkeyOptions());

    const fetch = client(app);
    const attrs = attrsOf(await (await fetch("/auth/enrol/passkey")).text(), `data-scope="${PASSKEY_SCOPE}"`);
    const res = await fetch(attrs[PASSKEY_OPTIONS_PATH_ATTR] as string, {
      method: "POST",
      headers: { [PASSKEY_CSRF_HEADER_DEFAULT]: attrs[PASSKEY_OPTIONS_TOKEN_ATTR] as string, "content-type": "application/json" },
      body: "{}",
    });

    expect([res.status, await res.text()]).toEqual([400, "Bad Request"]);
  });
});
