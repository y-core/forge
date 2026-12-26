import { describe, expect, it } from "bun:test";

import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { getAppContext } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { csrfMinterCtx, verifyCsrfToken } from "../../form/csrf";
import { csrfHeaderCtx } from "../../form/csrf-context";
import { jsx } from "../../render/jsx/jsx-runtime";
import { err, ok } from "../../result/result";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { issueTestCsrfToken } from "../../testing/csrf";
import { mapHandler } from "../../testing/route";
import { AuthStoreError } from "../errors";
import { createFactorRegistry } from "../factors/registry";
import type { AuthSecondFactorRequirement, AuthSecondFactorService } from "../factors/types";
import type { AuthEmailChangeFlow } from "../flows/types";
import { SITE_DATA_CSRF_HEADER_ATTR, SITE_DATA_PATH_ATTR, SITE_DATA_SCOPE, SITE_DATA_TOKEN_ATTR } from "../site-data-contract";
import type { AdminUserStore } from "../types";
import { approvalCtx, requireFreshStepUp } from "./guards";
import { AUTH_SITE_DATA_OWED_SESSION_KEY } from "./identity";
import {
  loadAccountActivity,
  loadAccountPasskeyEnroll,
  loadAdminElevate,
  loadAccountHome,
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
  loadSignin,
  loadSignup,
  loadTotpEnroll,
  loadVerify,
} from "./loaders";
import { AUTH_UNLOCKED_PARAM } from "./paths";
import type { AuthConsoleOptions, AuthPageState, AuthRequestServices, AuthWebOptions } from "./types";
import {
  AUTH_STEP_HEADING_CLASS,
  admitAuthIdentity,
  admitSignedInIdentity,
  attrOf,
  attrsOf,
  elementOf,
  elementsOf,
  createFakeAdminUserStore,
  createFakeAuthCredential,
  createFakeAuthCredentialStore,
  createFakeAuthEmailChangeFlow,
  createFakeAuthServices,
  createFakeAuthSessionStore,
  createFakeAuthUser,
  createFakeAuthUserStore,
  createFakeAuthConsole,
  createFakeAuthWebOptions,
  createFakeFactorRegistry,
  createFakeFactorService,
  createFakeFactorStore,
  createFakeSecondFactorOffering,
  createFakeSecurityEventStore,
  fakeSessionCookie,
  tagOf,
  textOf,
  valuesOf,
  totpSecretOf,
} from "./web.fixture";

const signedIn = createFakeAuthUser({ id: "u9", email: "grace@example.com" });

const CSRF_SECRET = "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d";

interface CsrfHeaders {
  readonly "X-CSRF-Token": string;
}

type Loader = (c: never, options: AuthWebOptions, state?: AuthPageState) => Promise<Response>;

function loaderApp(load: Loader, options: AuthWebOptions, pattern = "/page", userId?: string, minter = createFakeMinter, admin = false): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, minter);
    if (userId === undefined) return next();
    approvalCtx.set(context, Date.now());
    return admitAuthIdentity(context, { userId, email: signedIn.email, isAdmin: admin, sessionId: "s1", stepUpAt: null, stepUpKind: null }, next);
  });
  mapHandler(app, "GET", pattern, (context) => load(getAppContext(context) as never, options));
  return app;
}

function owedPasskeyApp(minter = createFakeMinter): Forge {
  const sessions = createFakeAuthSessionStore([signedIn]);
  const options = optionsWith({
    users: createFakeAuthUserStore([signedIn]),
    sessions,
    factors: createFakeFactorRegistry(["passkey"], ["passkey"]),
  });
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, minter);
    const identity = { userId: signedIn.id, email: signedIn.email, isAdmin: false, sessionId: "s1", stepUpAt: null, stepUpKind: null };
    return admitSignedInIdentity(context, identity, sessions, next, options.now?.() ?? Date.now());
  });
  mapHandler(app, "GET", "/page", (context) => loadPasskeyEnroll(getAppContext(context) as never, options));
  return app;
}

const STEPPED_UP_AT = 10_000_000;

function freshAccountEnrollApp(options: AuthWebOptions, minter = createFakeMinter): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", (context, next) => {
    csrfMinterCtx.set(context, minter);
    const identity = {
      userId: "u9",
      email: signedIn.email,
      isAdmin: false,
      sessionId: "s1",
      stepUpAt: STEPPED_UP_AT,
      stepUpKind: "email-otp" as const,
    };
    return admitAuthIdentity(context, identity, next);
  });
  app.use("*", requireFreshStepUp({ stepUpPath: "/auth/verify", now: () => STEPPED_UP_AT }));
  mapHandler(app, "GET", "/page", (context) => loadAccountPasskeyEnroll(getAppContext(context) as never, options));
  return app;
}

const createFakeMinter = (path: string) => Promise.resolve(`csrf-for:${path}`);

const realMinter = (path: string) => issueTestCsrfToken(CSRF_SECRET, path);

function optionsWith(overrides: Partial<AuthRequestServices>): AuthWebOptions {
  const services = createFakeAuthServices(overrides);
  return createFakeAuthWebOptions({ resolveServices: () => services });
}

async function page(app: Forge, path = "/page"): Promise<string> {
  return (await app.request(path)).text();
}

describe("an auth page under a session that owes a storage clear", () => {
  function owing(options: AuthWebOptions, owed: boolean, header?: string): Forge {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", (context, next) => {
      if (owed) sessionCtx.get(context).set(AUTH_SITE_DATA_OWED_SESSION_KEY, true);
      csrfMinterCtx.set(context, createFakeMinter);
      if (header !== undefined) csrfHeaderCtx.set(context, header);
      return next();
    });
    mapHandler(app, "GET", "/page", (context) => loadSignin(getAppContext(context), options));
    return app;
  }

  const SCOPE = `data-scope="${SITE_DATA_SCOPE}"`;

  it("stamps the site-data scope with its own path, the token minted for it and the CSRF policy's default header", async () => {
    const html = await page(owing(createFakeAuthWebOptions(), true));

    expect(attrsOf(html, SCOPE)).toEqual({
      hidden: "",
      "data-scope": SITE_DATA_SCOPE,
      [SITE_DATA_PATH_ATTR]: "/auth/signout/site-data",
      [SITE_DATA_TOKEN_ATTR]: "csrf-for:/auth/signout/site-data",
      [SITE_DATA_CSRF_HEADER_ATTR]: "X-CSRF-Token",
    });
  });

  it("names the header the app renamed", async () => {
    const html = await page(owing(createFakeAuthWebOptions(), true, "X-Csrf"));

    expect(attrsOf(html, SCOPE)[SITE_DATA_CSRF_HEADER_ATTR]).toBe("X-Csrf");
  });

  it("stamps it beside a view the consumer replaced", async () => {
    const options = createFakeAuthWebOptions({ views: { signin: () => jsx("p", { "data-ref": "own", children: "own" }) } });
    const html = await page(owing(options, true));

    expect([elementOf(html, "p", 'data-ref="own"'), elementsOf(html, "div", SCOPE).length]).toEqual(['<p data-ref="own">own</p>', 1]);
  });

  it("stamps nothing under a session that owes none", async () => {
    const html = await page(owing(createFakeAuthWebOptions(), false));

    expect(elementsOf(html, "div", SCOPE)).toEqual([]);
  });

  for (const { cookie, path } of [
    { cookie: "__Host-auth-site-data-owed=MQ==", path: "/auth/signout/site-data" },
    // base64 of "0"
    { cookie: "__Host-auth-site-data-owed=MA==", path: undefined },
    // not base64 at all
    { cookie: "__Host-auth-site-data-owed=%%%", path: undefined },
    { cookie: "auth-site-data-owed=MQ==", path: undefined },
  ]) {
    it(`stamps ${path === undefined ? "nothing" : "the scope"} on a fresh session whose request carries Cookie: ${cookie}`, async () => {
      const res = await owing(createFakeAuthWebOptions(), false).request("/page", { headers: { cookie } });
      const html = await res.text();

      expect(attrsOf(html, SCOPE)[SITE_DATA_PATH_ATTR]).toBe(path);
    });
  }
});

describe("loadSignin", () => {
  it("posts to the sign-in submit path with the token minted for it", async () => {
    const options = createFakeAuthWebOptions();
    const html = await page(loaderApp(loadSignin, options));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signin");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/auth/signin");
  });

  it("renders no passkey scope for a deployment that offers none", async () => {
    const options = createFakeAuthWebOptions();
    const html = await page(loaderApp(loadSignin, options));

    expect(elementsOf(html, "div", 'data-scope="passkey"')).toEqual([]);
  });

  it("keeps the address and the refusal a failed submission hands back", async () => {
    const options = createFakeAuthWebOptions();
    const app = new Forge();
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, createFakeMinter);
      return next();
    });
    mapHandler(app, "GET", "/page", (context) =>
      loadSignin(getAppContext(context), options, { email: "ada@example.com", fieldError: "Try again.", status: 422 }),
    );

    const res = await app.request("/page");
    expect(res.status).toBe(422);
    const html = await res.text();
    expect(attrOf(html, 'name="email"', "value")).toBe("ada@example.com");
    expect(textOf(html, "p", 'data-slot="field-error"')).toBe("Try again.");
  });
});

describe("an auth page remembering the theme its return-to carries", () => {
  const DARK = `__Host-theme=${btoa("dark")}; HttpOnly; Max-Age=31536000; Path=/; SameSite=Lax; Secure`;
  const authorize = encodeURIComponent("/authorize?client_id=app&state=s&theme=dark");

  for (const { label, returnParam, query, expected } of [
    { label: "the configured returnParam", returnParam: "return", query: `?return=${authorize}`, expected: [DARK] },
    { label: "next once another returnParam is configured", returnParam: "return", query: `?next=${authorize}`, expected: [] },
    { label: "next when the options name no returnParam", returnParam: undefined, query: `?next=${authorize}`, expected: [DARK] },
  ]) {
    it(`sets __Host-theme from ${label} as ${expected.length === 0 ? "nothing" : "dark"}`, async () => {
      const options = createFakeAuthWebOptions(returnParam === undefined ? {} : { returnParam });
      const res = await loaderApp(loadSignin, options).request(`/page${query}`);

      expect(res.headers.getSetCookie().filter((cookie) => cookie.startsWith("__Host-theme="))).toEqual(expected);
    });
  }
});

describe("loadSignup", () => {
  it("posts to the sign-up submit path and links back to sign-in", async () => {
    const options = createFakeAuthWebOptions();
    const html = await page(loaderApp(loadSignup, options));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signup");
    expect(valuesOf(html, "href")).toEqual(["/auth/signin"]);
  });

  it("promises the enrollment step only where a second factor is mandatory", async () => {
    const described = async (requirement: AuthSecondFactorRequirement) => {
      const services = createFakeAuthServices({
        factors: createFakeFactorRegistry(["totp-app"], requirement === "mandatory" ? ["totp-app"] : [], createFakeFactorStore([])),
      });
      const html = await page(loaderApp(loadSignup, createFakeAuthWebOptions({ resolveServices: () => services })));
      return textOf(html, "p", 'data-slot="auth-step-description"');
    };

    expect({ mandatory: await described("mandatory"), optional: await described("optional") }).toEqual({
      mandatory: "We email you a six-digit code to confirm the address, then you add a second factor.",
      optional: "We email you a six-digit code to confirm the address.",
    });
  });

  it("states the length of the code the primary factor emails", async () => {
    const primary = { ...createFakeFactorService("email-otp"), codeDigits: 8 };
    const services = createFakeAuthServices({ factors: createFactorRegistry(createFakeFactorStore([]), { primary }) });
    const html = await page(loaderApp(loadSignup, createFakeAuthWebOptions({ resolveServices: () => services })));

    expect(textOf(html, "p", 'data-slot="auth-step-description"')).toBe("We email you an eight-digit code to confirm the address.");
  });
});

describe("loadVerify", () => {
  it("asks an anonymous visitor for the deployment's primary factor, with a resend affordance", async () => {
    const options = createFakeAuthWebOptions();
    const html = await page(loaderApp(loadVerify, options));

    expect(valuesOf(html, "action")).toEqual(["/auth/verify", "/auth/verify/resend"]);
  });

  it("asks a signed-in visitor who owes a step-up for the enrolled second factor", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["totp-app"], [], createFakeFactorStore(["totp-app"])),
    });
    const html = await page(loaderApp(loadVerify, options, "/page", "u9"));

    expect(valuesOf(html, "action")).toEqual(["/auth/verify?factor=totp-app"]);
  });
});

describe("loadPasskeyEnroll", () => {
  it("sends an anonymous request to the sign-in page", async () => {
    const options = createFakeAuthWebOptions();
    const res = await loaderApp(loadPasskeyEnroll, options).request("/page");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/auth/signin?next=%2Fpage");
  });

  it("carries both ceremony paths and two different tokens on the scope root", async () => {
    const html = await page(owedPasskeyApp());

    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-path")).toBe("/auth/enroll/passkey/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-path")).toBe("/auth/enroll/passkey/register/finish");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-token")).toBe("csrf-for:/auth/enroll/passkey/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-token")).toBe("csrf-for:/auth/enroll/passkey/register/finish");
  });

  it("answers 404 for a deployment that offers no passkey at all", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadPasskeyEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadAccountPasskeyEnroll", () => {
  it("sends an anonymous request to the sign-in page", async () => {
    const res = await loaderApp(loadAccountPasskeyEnroll, createFakeAuthWebOptions()).request("/page");

    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 302, location: "/auth/signin?next=%2Fpage" });
  });

  it("carries the account ceremony's own paths and tokens on the scope root, not the pending enrollment's", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: createFakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options));

    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-path")).toBe("/account/passkeys/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-path")).toBe("/account/passkeys/register/finish");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-token")).toBe("csrf-for:/account/passkeys/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-token")).toBe("csrf-for:/account/passkeys/register/finish");
  });

  it("offers a link back to the passkey list and no sign-out", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: createFakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options));

    expect(attrOf(html, 'data-slot="link"', "href")).toBe("/account/passkeys");
    expect(valuesOf(html, "action")).toEqual([]);
  });

  it("answers 404 for a deployment that offers no passkey at all", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadAccountPasskeyEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadPasskeyList", () => {
  it("renders one row per registered credential", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: createFakeAuthCredentialStore([
        createFakeAuthCredential({ id: "c1", userId: "u9" }),
        createFakeAuthCredential({ id: "c2", userId: "u9" }),
      ]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const html = await page(loaderApp(loadPasskeyList, options, "/page", "u9"));

    expect(elementsOf(html, "li", 'data-ref="credential"')).toHaveLength(2);
  });

  it("mints one token per row, each verifying against that row's own path", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: createFakeAuthCredentialStore([
        createFakeAuthCredential({ id: "c1", userId: "u9" }),
        createFakeAuthCredential({ id: "c2", userId: "u9" }),
      ]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const app = loaderApp(loadPasskeyList, options, "/page", "u9", realMinter);

    const tokens = valuesOf(await page(app), "hx-headers").map(
      (headers) => (JSON.parse(headers.replaceAll("&quot;", '"')) as CsrfHeaders)["X-CSRF-Token"],
    );
    const ring = await importKeyRing([CSRF_SECRET]);
    expect(tokens).toHaveLength(2);
    expect(new Set(tokens).size).toBe(2);
    expect(await verifyCsrfToken(ring, tokens[0] as string, "/account/passkeys/c1/remove")).toEqual(ok());
    expect(await verifyCsrfToken(ring, tokens[1] as string, "/account/passkeys/c2/remove")).toEqual(ok());
  });

  it("refuses with 503 when the credential store is down", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: { ...createFakeAuthCredentialStore([]), listByUser: async () => err(new Error("kv down") as never) },
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const res = await loaderApp(loadPasskeyList, options, "/page", "u9").request("/page");

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Service Unavailable");
  });
});

describe("loadPasskey", () => {
  it("answers 404 for a credential id nobody owns", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), credentials: createFakeAuthCredentialStore([]) });
    const res = await loaderApp(loadPasskey, options, "/page/:id", "u9").request("/page/nope");

    expect(res.status).toBe(404);
  });

  it("renders exactly the one credential it was asked for", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: createFakeAuthCredentialStore([
        createFakeAuthCredential({ id: "c1", userId: "u9" }),
        createFakeAuthCredential({ id: "c2", userId: "u9" }),
      ]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const html = await (await loaderApp(loadPasskey, options, "/page/:id", "u9").request("/page/c2")).text();

    expect(elementsOf(html, "li", 'data-ref="credential"')).toHaveLength(1);
  });
});

describe("loadAccountActivity", () => {
  const event = (id: string, userId: string, at: number) => ({
    id,
    userId,
    type: "signed-in" as const,
    factorKind: "email-otp" as const,
    sessionId: null,
    adminId: null,
    at,
  });

  it("lists the visitor's own events, and none of another account's", async () => {
    const events = createFakeSecurityEventStore([event("e2", "u9", 2_000), event("e1", "u9", 1_000), event("e0", "u2", 3_000)]);
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), events });
    const res = await loaderApp(loadAccountActivity, options, "/page", "u9").request("/page");

    expect({ status: res.status, rows: elementsOf(await res.text(), "tr", 'data-ref="security-event"').length }).toEqual({ status: 200, rows: 2 });
  });

  it("answers 503 when the events cannot be read, rather than an empty page", async () => {
    const events = {
      ...createFakeSecurityEventStore([]),
      listByUser: async () => err(new AuthStoreError("unavailable", "securityEvents.listByUser")),
    };
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), events });
    const res = await loaderApp(loadAccountActivity, options, "/page", "u9").request("/page");

    expect(res.status).toBe(503);
  });
});

describe("loadPasskeyEdit", () => {
  const options = optionsWith({
    users: createFakeAuthUserStore([signedIn]),
    credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9", label: "Work laptop" })]),
    factors: createFakeFactorRegistry(["passkey"]),
  });

  it("renders the rename form for the one credential, on the path the rename is sent to", async () => {
    const html = await (await loaderApp(loadPasskeyEdit, options, "/page/:id", "u9").request("/page/c1")).text();

    expect(attrOf(html, 'data-slot="form"', "hx-patch")).toBe("/account/passkeys/c1");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/account/passkeys/c1");
    expect(attrOf(html, 'name="label"', "value")).toBe("Work laptop");
  });

  it("answers 404 for a credential another account owns, rendering none of it", async () => {
    const owned = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c2", userId: "u1", label: "Ada's laptop" })]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const res = await loaderApp(loadPasskeyEdit, owned, "/page/:id", "u9").request("/page/c2");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 404, body: "Not Found" });
  });
});

describe("loadTotpEnroll", () => {
  const enrolling = {
    ...createFakeFactorService("totp-app"),
    peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
  } as AuthSecondFactorService;

  it("shows the secret exactly once, alongside the confirmation form", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([enrolling], []),
      }),
    });
    const html = await page(loaderApp(loadTotpEnroll, options, "/page", "u9"));

    expect(totpSecretOf(html)).toBe("JBSWY3DP");
    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/account/totp");
  });

  it("answers 404 for a deployment that offers no authenticator app", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadTotpEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadEmailChange", () => {
  it("names the address in force and posts the change to the account route", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]) });
    const html = await page(loaderApp(loadEmailChange, options, "/page", "u9"));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/account/email-change");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/account/email-change");
  });
});

describe("loadEmailChangeConfirm", () => {
  const CONFIRM_PATH = "/account/email-change/confirm";

  function createFakeLinkReader(answer: Awaited<ReturnType<AuthEmailChangeFlow["inspect"]>>) {
    const inspected: [string, number][] = [];
    const flow = createFakeAuthEmailChangeFlow({
      inspect: async (token, at) => {
        inspected.push([token, at]);
        return answer;
      },
      confirm: async () => {
        throw new Error("a GET of the link answered it");
      },
    });
    return { inspected, options: optionsWith({ emailChange: flow }) };
  }

  async function opened(path: string, reader: ReturnType<typeof createFakeLinkReader>) {
    const response = await loaderApp(loadEmailChangeConfirm, reader.options, CONFIRM_PATH).request(path);
    const html = await response.text();
    return {
      status: response.status,
      heading: textOf(html, "h1", `class="${AUTH_STEP_HEADING_CLASS}"`),
      action: attrOf(html, 'data-slot="form"', "action"),
      fields: valuesOf(elementOf(html, "form", 'data-slot="form"'), "name"),
      token: attrOf(html, 'name="token"', "value"),
      refused: textOf(elementOf(html, "div", 'data-ref="email-change-refused"'), "div", 'data-slot="alert-title"'),
      inspected: reader.inspected,
    };
  }

  for (const { stage, heading } of [
    { stage: "approve", heading: "Approve the new email address" },
    { stage: "move", heading: "Confirm your new email address" },
  ] as const) {
    it(`renders the ${stage} link's form to an anonymous visitor, reading the link and answering nothing`, async () => {
      const reader = createFakeLinkReader(ok({ stage, address: "grace.new@example.com" }));
      expect(await opened(`${CONFIRM_PATH}?token=T0k-en_1`, reader)).toEqual({
        status: 200,
        heading,
        action: CONFIRM_PATH,
        fields: ["_csrf", "token"],
        token: "T0k-en_1",
        refused: "",
        inspected: [["T0k-en_1", 1_000]],
      });
    });
  }

  it("refuses a link with no token, answering 422 as its POST does, without reading anything", async () => {
    const reader = createFakeLinkReader(ok({ stage: "approve", address: "grace.new@example.com" }));
    expect(await opened(CONFIRM_PATH, reader)).toEqual({
      status: 422,
      heading: "Change your email address",
      action: "",
      fields: [],
      token: "",
      refused: "This link can&#39;t be used",
      inspected: [],
    });
  });

  for (const reason of ["expired", "unrecognized"] as const) {
    it(`refuses a link the flow reads as ${reason}, with no form and a 422`, async () => {
      const reader = createFakeLinkReader(err(reason));
      expect(await opened(`${CONFIRM_PATH}?token=T0k`, reader)).toEqual({
        status: 422,
        heading: "Change your email address",
        action: "",
        fields: [],
        token: "",
        refused: "This link can&#39;t be used",
        inspected: [["T0k", 1_000]],
      });
    });
  }

  it("renders the answer a submit hands it in place of reading the link, at the status it was given", async () => {
    const reader = createFakeLinkReader(ok({ stage: "approve", address: "grace.new@example.com" }));
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, createFakeMinter);
      return next();
    });
    mapHandler(app, "GET", CONFIRM_PATH, (context) =>
      loadEmailChangeConfirm(getAppContext(context), reader.options, { emailChangeConfirm: { status: "replaced" }, status: 422 }),
    );
    const response = await app.request(`${CONFIRM_PATH}?token=T0k`);
    const html = await response.text();
    expect({
      status: response.status,
      title: textOf(elementOf(html, "div", 'data-ref="email-change-refused"'), "div", 'data-slot="alert-title"'),
      inspected: reader.inspected,
    }).toEqual({ status: 422, title: "This link was replaced", inspected: [] });
  });
});

describe("loadAdminUsers", () => {
  const roster = [createFakeAuthUser({ id: "u1", email: "ada@example.com" }), createFakeAuthUser({ id: "u2", email: "bob@example.com" })];

  it("lists every account with no cursor while the page is not full", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster) });
    const html = await page(loaderApp(loadAdminUsers, options, "/page", "u9", createFakeMinter, true));

    expect(elementsOf(html, "tr", 'data-ref="admin-user-row"')).toHaveLength(2);
    expect(elementsOf(html, "nav", 'aria-label="User pages"')).toEqual([]);
  });

  it("filters the listing by the search term the query string carries", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster) });
    const html = await page(loaderApp(loadAdminUsers, options, "/page", "u9", createFakeMinter, true), "/page?q=bob");

    expect(elementsOf(html, "tr", 'data-ref="admin-user-row"')).toHaveLength(1);
  });

  it("refuses with 503 when the administrative store is down", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore(roster, { list: async () => err(new Error("db down") as never) }) });
    const res = await loaderApp(loadAdminUsers, options, "/page", "u9", createFakeMinter, true).request("/page");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 503, body: "Service Unavailable" });
  });
});

describe("loadAdminUserEdit", () => {
  it("marks the last admin who could still sign in", async () => {
    const only = createFakeAuthUser({ id: "u2", email: "root@example.com", isAdmin: true });
    const options = optionsWith({ admin: createFakeAdminUserStore([only]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", createFakeMinter, true).request("/page/u2")).text();

    expect(textOf(html, "p", 'data-ref="admin-role-reason"')).toBe(
      "This is the last admin who can still sign in — promote another admin before removing this role.",
    );
  });

  it("answers 404 for an account that is not there", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([]) });
    const res = await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", createFakeMinter, true).request("/page/u2");

    expect(res.status).toBe(404);
  });
});

describe("the admin pages under `AuthWebOptions.console`", () => {
  const admin = createFakeAuthUser({ id: "u9", email: signedIn.email, isAdmin: true });
  const member = createFakeAuthUser({ id: "u2", email: "member@example.com" });
  const access = new Map([["u2", [{ app: "Notes", role: "editor", disabled: false }]]]);

  function consoleOptions(
    overrides: Partial<AuthConsoleOptions> = {},
    services: Partial<AuthRequestServices> = {},
    adminStore: Partial<AdminUserStore> = {},
  ): AuthWebOptions {
    const users = [admin, member];
    const base = optionsWith({ admin: createFakeAdminUserStore(users, adminStore), sessions: createFakeAuthSessionStore(users), ...services });
    return { ...base, console: createFakeAuthConsole({ listAccess: async () => ok(access), ...overrides }) };
  }

  const PAGES = [
    { name: "adminUsers", load: loadAdminUsers },
    { name: "adminUser", load: loadAdminUser },
    { name: "adminUserEdit", load: loadAdminUserEdit },
    { name: "adminUserFactors", load: loadAdminUserFactors },
  ] as const;

  const served = (load: Loader, options: AuthWebOptions, path = "/page/u2", init?: RequestInit) =>
    loaderApp(load, options, "/page/:id", "u9", createFakeMinter, true).request(path, init);

  it.each(PAGES)("frames $name as a Users page holding one <main> and one <h1>", async ({ load }) => {
    const html = await (await served(load, consoleOptions())).text();
    expect({
      section: attrOf(html, 'data-ref="console-frame"', "data-section"),
      mains: html.match(/<main[\s>]/g)?.length,
      headings: html.match(/<h1[\s>]/g)?.length,
    }).toEqual({ section: "users", mains: 1, headings: 1 });
  });

  it.each(PAGES)("serves the htmx fragment of $name without the frame", async ({ load }) => {
    const res = await served(load, consoleOptions(), "/page/u2", { headers: { "HX-Request": "true", "HX-Request-Type": "partial" } });
    expect(elementsOf(await res.text(), "main", 'data-ref="console-frame"')).toEqual([]);
  });

  it("never frames the first-admin claim", async () => {
    const html = await page(loaderApp(loadAdminElevate, consoleOptions(), "/page", "u9", createFakeMinter, true));
    expect(elementsOf(html, "main", 'data-ref="console-frame"')).toEqual([]);
  });

  it.each([
    { viewer: "an administrator", isAdmin: true, mounted: true, rows: ["/admin/users"] },
    { viewer: "a member", isAdmin: false, mounted: true, rows: [] },
    { viewer: "an administrator of a deployment without the console", isAdmin: true, mounted: false, rows: [] },
  ])("leads $viewer from the account home to $rows", async ({ isAdmin, mounted, rows }) => {
    const { console: drawn, ...bare } = consoleOptions();
    const html = await page(loaderApp(loadAccountHome, mounted ? { ...bare, console: drawn } : bare, "/page", "u9", createFakeMinter, isAdmin));
    expect(
      elementsOf(html, "a", 'data-ref="account-hub-row"')
        .filter((row) => row.includes("Administration"))
        .map((row) => attrOf(row, 'data-ref="account-hub-row"', "href")),
    ).toEqual(rows);
  });

  it("asks for every listed account's apps at once, and shows each row its own", async () => {
    const asked: (readonly string[])[] = [];
    const options = consoleOptions({ listAccess: async (_c, ids) => (asked.push(ids), ok(access)) });
    const html = await (await served(loadAdminUsers, options)).text();
    expect({
      asked,
      rows: elementsOf(html, "tr", 'data-ref="admin-user-row"').map((row) =>
        elementsOf(row, "ul", 'data-ref="admin-user-access"').map((list) => list.replace(/<[^>]*>/g, "")),
      ),
    }).toEqual({ asked: [["u9", "u2"]], rows: [[], ["Notes · editor"]] });
  });

  it("narrows the listing to the filter asked for, marks it current and keeps it on the next page's link", async () => {
    const pages: unknown[] = [];
    const roster = Array.from({ length: 26 }, (_, index) => createFakeAuthUser({ id: `m${index}` }));
    const options = consoleOptions({}, {}, { list: async (asked) => (pages.push(asked), ok(roster)) });
    const html = await (await served(loadAdminUsers, options, "/page/u2?filter=locked")).text();
    expect({
      pages,
      current: elementsOf(html, "a", 'data-ref="admin-user-filter"')
        .filter((link) => link.includes('aria-current="page"'))
        .map((link) => link.replace(/<[^>]*>/g, "")),
      next: attrOf(html, 'data-ref="admin-user-next"', "href").replaceAll("&amp;", "&"),
    }).toEqual({ pages: [{ limit: 26, filter: "locked" }], current: ["Locked"], next: "/admin/users?filter=locked&after=m24" });
  });

  it("searches every account whatever filter the address names, and answers an unknown filter with the whole listing", async () => {
    const searched = await (await served(loadAdminUsers, consoleOptions(), "/page/u2?q=member&filter=admins")).text();
    expect(elementsOf(searched, "a", 'data-ref="admin-user-filter"').filter((link) => link.includes("aria-current"))).toEqual([]);
    expect(elementsOf(searched, "tr", 'data-ref="admin-user-row"')).toHaveLength(1);
    const unknown = await served(loadAdminUsers, consoleOptions(), "/page/u2?filter=everyone");
    expect([unknown.status, unknown.headers.get("location")]).toEqual([302, "/admin/users"]);
  });

  it("neither filters nor lists apps where the deployment mounts no console", async () => {
    const pages: unknown[] = [];
    const { console: _console, ...bare } = consoleOptions({}, {}, { list: async (asked) => (pages.push(asked), ok([member])) });
    const html = await (await served(loadAdminUsers, bare, "/page/u2?filter=locked")).text();
    expect([pages, tagOf(html, 'data-ref="admin-user-filters"'), tagOf(html, 'data-ref="admin-user-access"')]).toEqual([[{ limit: 26 }], "", ""]);
  });

  const DOWN = async () => err(new AuthStoreError("unavailable", "test"));
  it.each([
    { read: "the apps of a listing", load: loadAdminUsers, options: () => consoleOptions({ listAccess: DOWN }) },
    { read: "the account's apps", load: loadAdminUserEdit, options: () => consoleOptions({ listAccess: DOWN }) },
    { read: "the sessions' apps", load: loadAdminUserEdit, options: () => consoleOptions({ listSessionApps: DOWN }) },
    { read: "the locks", load: loadAdminUserEdit, options: () => consoleOptions({}, {}, { listLocks: DOWN }) },
    {
      read: "the activity",
      load: loadAdminUserEdit,
      options: () => consoleOptions({}, { events: { ...createFakeSecurityEventStore([]), listByUser: DOWN } }),
    },
    {
      read: "the sessions",
      load: loadAdminUserEdit,
      options: () => consoleOptions({}, { sessions: { ...createFakeAuthSessionStore([admin]), listByUser: DOWN } }),
    },
  ])("answers 503 rather than an empty section when $read cannot be read", async ({ load, options }) => {
    expect((await served(load, options())).status).toBe(503);
  });

  it("binds each session form to its own path, and offers the administrator none on their own account", async () => {
    const sessions = createFakeAuthSessionStore([admin, member]);
    const row = { id: "s7", signedInAt: 1, expiresAt: 9_999, lastSeenAt: 1, stepUpAt: null, stepUpKind: null, device: "Firefox on Linux" };
    const options = consoleOptions(
      { listSessionApps: async (_c, ids) => ok(new Map(ids.map((id) => [id, ["Notes"]]))) },
      { sessions: { ...sessions, listByUser: async () => ok([row]) } },
    );
    const tokens = (html: string) =>
      ["revoke", "revoke-all"].map((name) =>
        elementsOf(html, "form", `action="/admin/users/u2/sessions/${name}"`).map((form) => attrOf(form, 'name="_csrf"', "value")),
      );
    const theirs = await (await served(loadAdminUserEdit, options)).text();
    const own = await (await served(loadAdminUserEdit, options, "/page/u9")).text();
    expect({
      theirs: tokens(theirs),
      apps: textOf(theirs, "td", 'data-ref="admin-user-session-apps"'),
      own: own.match(/action="[^"]*\/sessions\/revoke/g),
      link: attrOf(own, 'data-ref="admin-user-own-sessions"', "href"),
    }).toEqual({
      theirs: [["csrf-for:/admin/users/u2/sessions/revoke"], ["csrf-for:/admin/users/u2/sessions/revoke-all"]],
      apps: "Notes",
      own: null,
      link: "/account/sessions",
    });
  });
});

describe("loadAdminElevate", () => {
  it("leaves the claim open while the deployment has no administrator", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser()]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9"));

    expect(elementsOf(html, "div", 'data-ref="elevate-taken"')).toEqual([]);
    expect(Object.hasOwn(attrsOf(html, 'data-ref="elevate-submit"'), "disabled")).toBe(false);
  });

  it("closes the claim once an administrator exists", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser({ isAdmin: true })]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9"));

    expect(elementsOf(html, "div", 'data-ref="elevate-taken"')).toHaveLength(1);
  });
});

describe("the icon a page draws from", () => {
  it("draws a page's icons with a consumer-supplied sprite component, and none of forge's own", async () => {
    const options = createFakeAuthWebOptions({ icon: ({ name }) => jsx("i", { "data-ref": "consumer-icon", "data-name": name }) });
    const html = await page(loaderApp(loadSignin, options), `/page?${AUTH_UNLOCKED_PARAM}=1`);

    expect({
      consumer: elementsOf(html, "i", 'data-ref="consumer-icon"').map((icon) => attrOf(icon, 'data-ref="consumer-icon"', "data-name")),
      forge: elementsOf(html, "svg", 'data-slot="icon"'),
    }).toEqual({ consumer: ["mail"], forge: [] });
  });
});

describe("every token a page renders is bound to the path its own control submits to", () => {
  async function boundTo(html: string, selector: string, attr: string, expected: string): Promise<void> {
    const ring = await importKeyRing([CSRF_SECRET]);
    expect(await verifyCsrfToken(ring, attrOf(html, selector, attr), expected)).toEqual(ok());
  }

  function headerToken(html: string, selector: string): string {
    const headers = attrOf(html, selector, "hx-headers").replaceAll("&quot;", '"');
    return headers === "" ? "" : (JSON.parse(headers) as CsrfHeaders)["X-CSRF-Token"];
  }

  it("binds the sign-in form's token to the sign-in submit path", async () => {
    const html = await page(loaderApp(loadSignin, createFakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/signin");
  });

  it("binds the sign-up form's token to the sign-up submit path", async () => {
    const html = await page(loaderApp(loadSignup, createFakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/signup");
  });

  it("binds the verification form's token to the verification submit path", async () => {
    const html = await page(loaderApp(loadVerify, createFakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/verify");
  });

  it("binds the two enrollment ceremony tokens to their own two endpoints", async () => {
    const html = await page(owedPasskeyApp(realMinter));

    await boundTo(html, 'data-scope="passkey"', "data-passkey-options-token", "/auth/enroll/passkey/register/begin");
    await boundTo(html, 'data-scope="passkey"', "data-passkey-verify-token", "/auth/enroll/passkey/register/finish");
  });

  it("binds the two account enrollment ceremony tokens to their own two endpoints", async () => {
    const options = optionsWith({ users: createFakeAuthUserStore([signedIn]), factors: createFakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options, realMinter));

    await boundTo(html, 'data-scope="passkey"', "data-passkey-options-token", "/account/passkeys/register/begin");
    await boundTo(html, 'data-scope="passkey"', "data-passkey-verify-token", "/account/passkeys/register/finish");
  });

  it("binds the rename form's token to the credential's own path", async () => {
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      credentials: createFakeAuthCredentialStore([createFakeAuthCredential({ id: "c1", userId: "u9" })]),
      factors: createFakeFactorRegistry(["passkey"]),
    });
    const html = await (await loaderApp(loadPasskeyEdit, options, "/page/:id", "u9", realMinter).request("/page/c1")).text();

    await boundTo(html, 'data-slot="form-csrf"', "value", "/account/passkeys/c1");
  });

  it("binds the authenticator-app form's token to the authenticator-app path", async () => {
    const enrolling = {
      ...createFakeFactorService("totp-app"),
      peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
    } as AuthSecondFactorService;
    const options = optionsWith({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(createFakeFactorStore([]), {
        primary: createFakeFactorService("email-otp"),
        second: createFakeSecondFactorOffering([enrolling], []),
      }),
    });
    const html = await page(loaderApp(loadTotpEnroll, options, "/page", "u9", realMinter));

    await boundTo(html, 'data-slot="form-csrf"', "value", "/account/totp");
  });

  it("binds the administrative account form's token to that account's update path", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser({ id: "u2" })]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", realMinter, true).request("/page/u2")).text();

    const ring = await importKeyRing([CSRF_SECRET]);
    expect(await verifyCsrfToken(ring, headerToken(html, 'hx-post="/admin/users/u2"'), "/admin/users/u2")).toEqual(ok());
  });

  it("binds the administrative account's deletion form to its own remove path, which the update token does not cover", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser({ id: "u2" })]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", realMinter, true).request("/page/u2")).text();

    const ring = await importKeyRing([CSRF_SECRET]);
    const removeToken = headerToken(html, 'hx-post="/admin/users/u2/remove"');
    expect({
      remove: await verifyCsrfToken(ring, removeToken, "/admin/users/u2/remove"),
      update: await verifyCsrfToken(ring, headerToken(html, 'hx-post="/admin/users/u2"'), "/admin/users/u2/remove"),
    }).toEqual({ remove: ok(), update: err("path-mismatch") });
  });

  it("binds the administrative account form's token to the stored id the form posts to, on a mixed-case URL", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser({ id: "u2" })]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", realMinter, true).request("/page/U2")).text();

    const ring = await importKeyRing([CSRF_SECRET]);
    expect(await verifyCsrfToken(ring, headerToken(html, 'hx-post="/admin/users/u2"'), "/admin/users/u2")).toEqual(ok());
  });

  it("binds an email-change link's form token to the confirmation submit path", async () => {
    const options = optionsWith({
      emailChange: createFakeAuthEmailChangeFlow({ inspect: async () => ok({ stage: "approve", address: "grace.new@example.com" }) }),
    });
    const html = await page(loaderApp(loadEmailChangeConfirm, options, "/page", undefined, realMinter), "/page?token=T0k");
    await boundTo(html, 'data-slot="form-csrf"', "value", "/account/email-change/confirm");
  });

  it("binds the elevation form's token to the elevation submit path", async () => {
    const options = optionsWith({ admin: createFakeAdminUserStore([createFakeAuthUser()]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9", realMinter));

    await boundTo(html, 'data-slot="form-csrf"', "value", "/admin/elevate");
  });
});

describe("the loaders' Turnstile widgets", () => {
  const KEYS = { siteKey: "site-key-public", secretKey: "secret-key-private" };

  function guarded(): AuthWebOptions {
    return createFakeAuthWebOptions({ turnstile: { keys: () => KEYS, verify: () => ({ expectedHostname: "localhost" }) } });
  }

  const widgetsOf = (html: string) =>
    elementsOf(html, "div", 'data-scope="turnstile"').map((widget) => {
      const attrs = attrsOf(widget, 'data-scope="turnstile"');
      return { sitekey: attrs["data-sitekey"], action: attrs["data-action"] };
    });

  for (const { name, load, widgets } of [
    { name: "loadSignin", load: loadSignin, widgets: [{ sitekey: "site-key-public", action: "auth-signin" }] },
    { name: "loadSignup", load: loadSignup, widgets: [{ sitekey: "site-key-public", action: "auth-signup" }] },
    {
      name: "loadVerify",
      load: loadVerify,
      widgets: [
        { sitekey: "site-key-public", action: "auth-verify" },
        { sitekey: "site-key-public", action: "auth-resend" },
      ],
    },
  ]) {
    it(`${name} renders the site key the keys resolver gave, and the secret nowhere in the response`, async () => {
      const res = await loaderApp(load as Loader, guarded()).request("/page");
      const html = await res.text();
      expect({ widgets: widgetsOf(html), secret: html.includes(KEYS.secretKey) }).toEqual({ widgets, secret: false });
    });
  }

  it("renders the email-change form's own widget", async () => {
    const options = { ...guarded(), resolveServices: () => createFakeAuthServices({ users: createFakeAuthUserStore([signedIn]) }) };
    expect(widgetsOf(await page(loaderApp(loadEmailChange, options, "/page", "u9")))).toEqual([
      { sitekey: "site-key-public", action: "auth-email-change" },
    ]);
  });

  it("renders the code form's widget and no resend widget on a verify page that offers no resend", async () => {
    const services = createFakeAuthServices({
      users: createFakeAuthUserStore([signedIn]),
      factors: createFakeFactorRegistry(["totp-app"], [], createFakeFactorStore(["totp-app"])),
    });
    const options = { ...guarded(), resolveServices: () => services };
    expect(widgetsOf(await page(loaderApp(loadVerify, options, "/page", "u9")))).toEqual([{ sitekey: "site-key-public", action: "auth-verify" }]);
  });
});
