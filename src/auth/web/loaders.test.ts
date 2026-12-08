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
import { createFactorRegistry } from "../factors/registry";
import type { AuthSecondFactorRequirement, AuthSecondFactorService } from "../factors/types";
import { SITE_DATA_CSRF_HEADER_ATTR, SITE_DATA_PATH_ATTR, SITE_DATA_SCOPE, SITE_DATA_TOKEN_ATTR } from "../site-data-contract";
import { approvalCtx, requireFreshStepUp } from "./guards";
import { AUTH_SITE_DATA_OWED_SESSION_KEY } from "./identity";
import {
  loadAccountPasskeyEnroll,
  loadAdminElevate,
  loadAdminUserEdit,
  loadAdminUsers,
  loadEmailChange,
  loadPasskey,
  loadPasskeyEdit,
  loadPasskeyEnroll,
  loadPasskeyList,
  loadSignin,
  loadSignup,
  loadTotpEnroll,
  loadVerify,
} from "./loaders";
import type { AuthPageState, AuthRequestServices, AuthWebOptions } from "./types";
import {
  admitAuthIdentity,
  admitSignedInIdentity,
  attrOf,
  attrsOf,
  elementOf,
  elementsOf,
  fakeAdminUserStore,
  fakeAuthCredential,
  fakeAuthCredentialStore,
  fakeAuthServices,
  fakeAuthSessionStore,
  fakeAuthUser,
  fakeAuthUserStore,
  fakeAuthWebOptions,
  fakeFactorRegistry,
  fakeFactorService,
  fakeFactorStore,
  fakeSecondFactorOffering,
  fakeSessionCookie,
  textOf,
  valuesOf,
} from "./web.fixture";

const signedIn = fakeAuthUser({ id: "u9", email: "grace@example.com" });

const CSRF_SECRET = "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d";

interface CsrfHeaders {
  readonly "X-CSRF-Token": string;
}

type Loader = (c: never, options: AuthWebOptions, state?: AuthPageState) => Promise<Response>;

function loaderApp(load: Loader, options: AuthWebOptions, pattern = "/page", userId?: string, minter = stubMinter, admin = false): Forge {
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

// A first passkey enrollment as the onboarding page sees it: owed, on a session signed in just now.
function owedPasskeyApp(minter = stubMinter): Forge {
  const sessions = fakeAuthSessionStore([signedIn]);
  const options = optionsWith({ users: fakeAuthUserStore([signedIn]), sessions, factors: fakeFactorRegistry(["passkey"], ["passkey"]) });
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

function freshAccountEnrollApp(options: AuthWebOptions, minter = stubMinter): Forge {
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
  app.use(
    "*",
    requireFreshStepUp({
      factors: () => ({ resolve: async () => ok({ status: "satisfied" as const }) }),
      enrollmentPaths: { kinds: {} },
      stepUpPath: "/auth/verify",
      settledPath: "/account",
      now: () => STEPPED_UP_AT,
    }),
  );
  mapHandler(app, "GET", "/page", (context) => loadAccountPasskeyEnroll(getAppContext(context) as never, options));
  return app;
}

const stubMinter = (path: string) => Promise.resolve(`csrf-for:${path}`);

const realMinter = (path: string) => issueTestCsrfToken(CSRF_SECRET, path);

function optionsWith(overrides: Partial<AuthRequestServices>): AuthWebOptions {
  const services = fakeAuthServices(overrides);
  return fakeAuthWebOptions({ resolveServices: () => services });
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
      csrfMinterCtx.set(context, stubMinter);
      if (header !== undefined) csrfHeaderCtx.set(context, header);
      return next();
    });
    mapHandler(app, "GET", "/page", (context) => loadSignin(getAppContext(context), options));
    return app;
  }

  const SCOPE = `data-scope="${SITE_DATA_SCOPE}"`;

  it("stamps the site-data scope with its own path, the token minted for it and the CSRF policy's default header", async () => {
    const html = await page(owing(fakeAuthWebOptions(), true));

    expect(attrsOf(html, SCOPE)).toEqual({
      hidden: "",
      "data-scope": SITE_DATA_SCOPE,
      [SITE_DATA_PATH_ATTR]: "/auth/signout/site-data",
      [SITE_DATA_TOKEN_ATTR]: "csrf-for:/auth/signout/site-data",
      [SITE_DATA_CSRF_HEADER_ATTR]: "X-CSRF-Token",
    });
  });

  it("names the header the app renamed", async () => {
    const html = await page(owing(fakeAuthWebOptions(), true, "X-Csrf"));

    expect(attrsOf(html, SCOPE)[SITE_DATA_CSRF_HEADER_ATTR]).toBe("X-Csrf");
  });

  it("stamps it beside a view the consumer replaced", async () => {
    const options = fakeAuthWebOptions({ views: { signin: () => jsx("p", { "data-ref": "own", children: "own" }) } });
    const html = await page(owing(options, true));

    expect([elementOf(html, "p", 'data-ref="own"'), elementsOf(html, "div", SCOPE).length]).toEqual(['<p data-ref="own">own</p>', 1]);
  });

  it("stamps nothing under a session that owes none", async () => {
    const html = await page(owing(fakeAuthWebOptions(), false));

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
      const res = await owing(fakeAuthWebOptions(), false).request("/page", { headers: { cookie } });
      const html = await res.text();

      expect(attrsOf(html, SCOPE)[SITE_DATA_PATH_ATTR]).toBe(path);
    });
  }
});

describe("loadSignin", () => {
  it("posts to the sign-in submit path with the token minted for it", async () => {
    const options = fakeAuthWebOptions();
    const html = await page(loaderApp(loadSignin, options));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signin");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/auth/signin");
  });

  it("renders no passkey scope for a deployment that offers none", async () => {
    const options = fakeAuthWebOptions();
    const html = await page(loaderApp(loadSignin, options));

    expect(elementsOf(html, "div", 'data-scope="passkey"')).toEqual([]);
  });

  it("keeps the address and the refusal a failed submission hands back", async () => {
    const options = fakeAuthWebOptions();
    const app = new Forge();
    app.use("*", (context, next) => {
      csrfMinterCtx.set(context, stubMinter);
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

describe("loadSignup", () => {
  it("posts to the sign-up submit path and links back to sign-in", async () => {
    const options = fakeAuthWebOptions();
    const html = await page(loaderApp(loadSignup, options));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/auth/signup");
    expect(valuesOf(html, "href")).toEqual(["/auth/signin"]);
  });

  it("promises the enrollment step only where a second factor is mandatory", async () => {
    const described = async (requirement: AuthSecondFactorRequirement) => {
      const services = fakeAuthServices({
        factors: fakeFactorRegistry(["totp-app"], requirement === "mandatory" ? ["totp-app"] : [], fakeFactorStore([])),
      });
      const html = await page(loaderApp(loadSignup, fakeAuthWebOptions({ resolveServices: () => services })));
      return textOf(html, "div", 'data-slot="card-description"');
    };

    expect({ mandatory: await described("mandatory"), optional: await described("optional") }).toEqual({
      mandatory: "We email you a six-digit code to confirm the address. You then add a second factor.",
      optional: "We email you a six-digit code to confirm the address.",
    });
  });

  it("states the length of the code the primary factor emails", async () => {
    const primary = { ...fakeFactorService("email-otp"), codeDigits: 8 };
    const services = fakeAuthServices({ factors: createFactorRegistry(fakeFactorStore([]), { primary }) });
    const html = await page(loaderApp(loadSignup, fakeAuthWebOptions({ resolveServices: () => services })));

    expect(textOf(html, "div", 'data-slot="card-description"')).toBe("We email you an eight-digit code to confirm the address.");
  });
});

describe("loadVerify", () => {
  it("asks an anonymous visitor for the deployment's primary factor, with a resend affordance", async () => {
    const options = fakeAuthWebOptions();
    const html = await page(loaderApp(loadVerify, options));

    expect(valuesOf(html, "action")).toEqual(["/auth/verify", "/auth/verify/resend"]);
  });

  it("asks a signed-in visitor who owes a step-up for the enrolled second factor", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      factors: fakeFactorRegistry(["totp-app"], [], fakeFactorStore(["totp-app"])),
    });
    const html = await page(loaderApp(loadVerify, options, "/page", "u9"));

    expect(valuesOf(html, "action")).toEqual(["/auth/verify?factor=totp-app"]);
  });
});

describe("loadPasskeyEnroll", () => {
  it("sends an anonymous request to the sign-in page", async () => {
    const options = fakeAuthWebOptions();
    const res = await loaderApp(loadPasskeyEnroll, options).request("/page");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  it("carries both ceremony paths and two different tokens on the scope root", async () => {
    const html = await page(owedPasskeyApp());

    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-path")).toBe("/auth/enroll/passkey/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-path")).toBe("/auth/enroll/passkey/register/finish");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-token")).toBe("csrf-for:/auth/enroll/passkey/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-token")).toBe("csrf-for:/auth/enroll/passkey/register/finish");
  });

  it("answers 404 for a deployment that offers no passkey at all", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadPasskeyEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadAccountPasskeyEnroll", () => {
  it("sends an anonymous request to the sign-in page", async () => {
    const res = await loaderApp(loadAccountPasskeyEnroll, fakeAuthWebOptions()).request("/page");

    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 302, location: "/auth/signin" });
  });

  it("carries the account ceremony's own paths and tokens on the scope root, not the pending enrollment's", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]), factors: fakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options));

    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-path")).toBe("/account/passkeys/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-path")).toBe("/account/passkeys/register/finish");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-options-token")).toBe("csrf-for:/account/passkeys/register/begin");
    expect(attrOf(html, 'data-scope="passkey"', "data-passkey-verify-token")).toBe("csrf-for:/account/passkeys/register/finish");
  });

  it("offers a link back to the passkey list and no sign-out", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]), factors: fakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options));

    expect(attrOf(html, 'data-slot="link"', "href")).toBe("/account/passkeys");
    expect(valuesOf(html, "action")).toEqual([]);
  });

  it("answers 404 for a deployment that offers no passkey at all", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadAccountPasskeyEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadPasskeyList", () => {
  it("renders one row per registered credential", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u9" }), fakeAuthCredential({ id: "c2", userId: "u9" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const html = await page(loaderApp(loadPasskeyList, options, "/page", "u9"));

    expect(elementsOf(html, "li", 'data-ref="credential"')).toHaveLength(2);
  });

  it("mints one token per row, each verifying against that row's own path", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u9" }), fakeAuthCredential({ id: "c2", userId: "u9" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const app = loaderApp(loadPasskeyList, options, "/page", "u9", realMinter);

    const tokens = valuesOf(await page(app), "hx-headers").map(
      (headers) => (JSON.parse(headers.replaceAll("&quot;", '"')) as CsrfHeaders)["X-CSRF-Token"],
    );
    const ring = await importKeyRing([CSRF_SECRET]);
    expect(tokens).toHaveLength(2);
    expect(new Set(tokens).size).toBe(2);
    expect(await verifyCsrfToken(ring, tokens[0] as string, "/account/passkeys/c1")).toEqual(ok());
    expect(await verifyCsrfToken(ring, tokens[1] as string, "/account/passkeys/c2")).toEqual(ok());
  });

  it("refuses with 503 when the credential store is down", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: { ...fakeAuthCredentialStore([]), listByUser: async () => err(new Error("kv down") as never) },
      factors: fakeFactorRegistry(["passkey"]),
    });
    const res = await loaderApp(loadPasskeyList, options, "/page", "u9").request("/page");

    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Service Unavailable");
  });
});

describe("loadPasskey", () => {
  it("answers 404 for a credential id nobody owns", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]), credentials: fakeAuthCredentialStore([]) });
    const res = await loaderApp(loadPasskey, options, "/page/:id", "u9").request("/page/nope");

    expect(res.status).toBe(404);
  });

  it("renders exactly the one credential it was asked for", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u9" }), fakeAuthCredential({ id: "c2", userId: "u9" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const html = await (await loaderApp(loadPasskey, options, "/page/:id", "u9").request("/page/c2")).text();

    expect(elementsOf(html, "li", 'data-ref="credential"')).toHaveLength(1);
  });
});

describe("loadPasskeyEdit", () => {
  const options = optionsWith({
    users: fakeAuthUserStore([signedIn]),
    credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u9", label: "Work laptop" })]),
    factors: fakeFactorRegistry(["passkey"]),
  });

  it("renders the rename form for the one credential, on the path the rename is sent to", async () => {
    const html = await (await loaderApp(loadPasskeyEdit, options, "/page/:id", "u9").request("/page/c1")).text();

    expect(attrOf(html, 'data-slot="form"', "hx-patch")).toBe("/account/passkeys/c1");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/account/passkeys/c1");
    expect(attrOf(html, 'name="label"', "value")).toBe("Work laptop");
  });

  it("answers 404 for a credential another account owns, rendering none of it", async () => {
    const owned = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c2", userId: "u1", label: "Ada's laptop" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const res = await loaderApp(loadPasskeyEdit, owned, "/page/:id", "u9").request("/page/c2");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 404, body: "Not Found" });
  });
});

describe("loadTotpEnroll", () => {
  const enrolling = {
    ...fakeFactorService("totp-app"),
    peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
  } as AuthSecondFactorService;

  it("shows the secret exactly once, alongside the confirmation form", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(fakeFactorStore([]), {
        primary: fakeFactorService("email-otp"),
        second: fakeSecondFactorOffering([enrolling], []),
      }),
    });
    const html = await page(loaderApp(loadTotpEnroll, options, "/page", "u9"));

    expect(textOf(html, "code", 'data-ref="totp-secret"')).toBe("JBSWY3DP");
    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/account/totp");
  });

  it("answers 404 for a deployment that offers no authenticator app", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]) });
    const res = await loaderApp(loadTotpEnroll, options, "/page", "u9").request("/page");

    expect(res.status).toBe(404);
  });
});

describe("loadEmailChange", () => {
  it("names the address in force and posts the change to the account route", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]) });
    const html = await page(loaderApp(loadEmailChange, options, "/page", "u9"));

    expect(attrOf(html, 'data-slot="form"', "action")).toBe("/account/email-change");
    expect(attrOf(html, 'data-slot="form-csrf"', "value")).toBe("csrf-for:/account/email-change");
  });
});

describe("loadAdminUsers", () => {
  const roster = [fakeAuthUser({ id: "u1", email: "ada@example.com" }), fakeAuthUser({ id: "u2", email: "bob@example.com" })];

  it("lists every account with no cursor while the page is not full", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore(roster) });
    const html = await page(loaderApp(loadAdminUsers, options, "/page", "u9", stubMinter, true));

    expect(elementsOf(html, "tr", 'data-ref="admin-user-row"')).toHaveLength(2);
    expect(elementsOf(html, "nav", 'aria-label="User pages"')).toEqual([]);
  });

  it("filters the listing by the search term the query string carries", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore(roster) });
    const html = await page(loaderApp(loadAdminUsers, options, "/page", "u9", stubMinter, true), "/page?q=bob");

    expect(elementsOf(html, "tr", 'data-ref="admin-user-row"')).toHaveLength(1);
  });

  it("refuses with 503 when the administrative store is down", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore(roster, { list: async () => err(new Error("db down") as never) }) });
    const res = await loaderApp(loadAdminUsers, options, "/page", "u9", stubMinter, true).request("/page");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 503, body: "Service Unavailable" });
  });
});

describe("loadAdminUserEdit", () => {
  it("marks the last admin who could still sign in", async () => {
    const only = fakeAuthUser({ id: "u2", email: "root@example.com", isAdmin: true });
    const options = optionsWith({ admin: fakeAdminUserStore([only]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", stubMinter, true).request("/page/u2")).text();

    expect(textOf(html, "p", 'data-ref="admin-role-reason"')).toBe(
      "This is the last admin who can still sign in — promote another admin before removing this role.",
    );
  });

  it("answers 404 for an account that is not there", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore([]) });
    const res = await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", stubMinter, true).request("/page/u2");

    expect(res.status).toBe(404);
  });
});

describe("loadAdminElevate", () => {
  it("leaves the claim open while the deployment has no administrator", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore([fakeAuthUser()]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9"));

    expect(elementsOf(html, "div", 'data-ref="elevate-taken"')).toEqual([]);
    expect(Object.hasOwn(attrsOf(html, 'data-ref="elevate-submit"'), "disabled")).toBe(false);
  });

  it("closes the claim once an administrator exists", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore([fakeAuthUser({ isAdmin: true })]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9"));

    expect(elementsOf(html, "div", 'data-ref="elevate-taken"')).toHaveLength(1);
  });
});

describe("the icon a page draws from", () => {
  it("draws a page's icons with a consumer-supplied sprite component, and none of forge's own", async () => {
    const options = fakeAuthWebOptions({ icon: ({ name }) => jsx("i", { "data-ref": "consumer-icon", "data-name": name }) });
    const html = await page(loaderApp(loadSignin, options));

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
    const html = await page(loaderApp(loadSignin, fakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/signin");
  });

  it("binds the sign-up form's token to the sign-up submit path", async () => {
    const html = await page(loaderApp(loadSignup, fakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/signup");
  });

  it("binds the verification form's token to the verification submit path", async () => {
    const html = await page(loaderApp(loadVerify, fakeAuthWebOptions(), "/page", undefined, realMinter));
    await boundTo(html, 'data-slot="form-csrf"', "value", "/auth/verify");
  });

  it("binds the two enrollment ceremony tokens to their own two endpoints", async () => {
    const html = await page(owedPasskeyApp(realMinter));

    await boundTo(html, 'data-scope="passkey"', "data-passkey-options-token", "/auth/enroll/passkey/register/begin");
    await boundTo(html, 'data-scope="passkey"', "data-passkey-verify-token", "/auth/enroll/passkey/register/finish");
  });

  it("binds the two account enrollment ceremony tokens to their own two endpoints", async () => {
    const options = optionsWith({ users: fakeAuthUserStore([signedIn]), factors: fakeFactorRegistry(["passkey"]) });
    const html = await page(freshAccountEnrollApp(options, realMinter));

    await boundTo(html, 'data-scope="passkey"', "data-passkey-options-token", "/account/passkeys/register/begin");
    await boundTo(html, 'data-scope="passkey"', "data-passkey-verify-token", "/account/passkeys/register/finish");
  });

  it("binds the rename form's token to the credential's own path", async () => {
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      credentials: fakeAuthCredentialStore([fakeAuthCredential({ id: "c1", userId: "u9" })]),
      factors: fakeFactorRegistry(["passkey"]),
    });
    const html = await (await loaderApp(loadPasskeyEdit, options, "/page/:id", "u9", realMinter).request("/page/c1")).text();

    await boundTo(html, 'data-slot="form-csrf"', "value", "/account/passkeys/c1");
  });

  it("binds the authenticator-app form's token to the authenticator-app path", async () => {
    const enrolling = {
      ...fakeFactorService("totp-app"),
      peekEnrollment: async () => ok({ kind: "totp-app" as const, expiresAt: 1_000, options: { secret: "JBSWY3DP", uri: "otpauth://totp/x" } }),
    } as AuthSecondFactorService;
    const options = optionsWith({
      users: fakeAuthUserStore([signedIn]),
      factors: createFactorRegistry(fakeFactorStore([]), {
        primary: fakeFactorService("email-otp"),
        second: fakeSecondFactorOffering([enrolling], []),
      }),
    });
    const html = await page(loaderApp(loadTotpEnroll, options, "/page", "u9", realMinter));

    await boundTo(html, 'data-slot="form-csrf"', "value", "/account/totp");
  });

  it("binds the administrative account form's token to that account's update path", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore([fakeAuthUser({ id: "u2" })]) });
    const html = await (await loaderApp(loadAdminUserEdit, options, "/page/:id", "u9", realMinter, true).request("/page/u2")).text();

    const ring = await importKeyRing([CSRF_SECRET]);
    expect(await verifyCsrfToken(ring, headerToken(html, "hx-patch"), "/admin/users/u2")).toEqual(ok());
  });

  it("binds the elevation form's token to the elevation submit path", async () => {
    const options = optionsWith({ admin: fakeAdminUserStore([fakeAuthUser()]) });
    const html = await page(loaderApp(loadAdminElevate, options, "/page", "u9", realMinter));

    await boundTo(html, 'data-slot="form-csrf"', "value", "/admin/elevate");
  });
});

describe("the loaders' Turnstile widgets", () => {
  const KEYS = { siteKey: "site-key-public", secretKey: "secret-key-private" };

  function guarded(): AuthWebOptions {
    return fakeAuthWebOptions({ turnstile: { keys: () => KEYS, verify: () => ({ expectedHostname: "localhost" }) } });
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
    const options = { ...guarded(), resolveServices: () => fakeAuthServices({ users: fakeAuthUserStore([signedIn]) }) };
    expect(widgetsOf(await page(loaderApp(loadEmailChange, options, "/page", "u9")))).toEqual([
      { sitekey: "site-key-public", action: "auth-email-change" },
    ]);
  });

  it("renders the code form's widget and no resend widget on a verify page that offers no resend", async () => {
    const services = fakeAuthServices({
      users: fakeAuthUserStore([signedIn]),
      factors: fakeFactorRegistry(["totp-app"], [], fakeFactorStore(["totp-app"])),
    });
    const options = { ...guarded(), resolveServices: () => services };
    expect(widgetsOf(await page(loaderApp(loadVerify, options, "/page", "u9")))).toEqual([{ sitekey: "site-key-public", action: "auth-verify" }]);
  });
});
