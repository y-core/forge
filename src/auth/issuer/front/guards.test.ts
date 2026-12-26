import { describe, expect, it } from "bun:test";

import type { Refusal, RefuseHook } from "../../../context/types";
import { err } from "../../../result/result";
import { AUTH_SESSION_MAX_MS } from "../../config";
import { AuthStoreError } from "../../errors";
import type { AuthSessionStore } from "../../types";
import {
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeAuthWebPaths,
  createFakeFactorRegistry,
  createFakeFactorStore,
} from "../../web/web.fixture";
import { authorizeUrl, createFakeIssuerStores, issuerBrowser, issuerRoutes, mountIssuer, NOTES } from "./front.fixture";
import type { IssuerMountOptions } from "./front.fixture";
import { createAuthIssuerGuards } from "./guards";
import type { AuthIssuerGuardOptions } from "./types";

const onRefuse: RefuseHook = () => undefined;

function contributionOptions(): AuthIssuerGuardOptions {
  return {
    routes: issuerRoutes,
    auth: { services: createFakeAuthServicesResolver(), signinPath: "/auth/signin" },
    enrollment: {
      factors: () => createFakeFactorRegistry([]),
      enrollmentPaths: { kinds: { passkey: "/auth/enroll/passkey" } },
      stepUpPath: "/auth/verify",
      settledPath: "/",
    },
    web: { paths: createFakeAuthWebPaths() },
    origin: { allowedOrigins: ["https://auth.example.test"] },
    rateLimit: { binding: "LIMITER" },
  };
}

function contribution(withRefuse = false) {
  return createAuthIssuerGuards({ ...contributionOptions(), ...(withRefuse ? { onRefuse } : {}) });
}

describe("createAuthIssuerGuards", () => {
  it("guards /authorize with requireAuth and requireEnrollment and the sign-out pair with the origin check alone, both under the limit", () => {
    const [authorize, signout] = contribution().guards;
    expect([
      [authorize?.paths, authorize?.guards?.length, authorize?.origin, authorize?.rateLimit],
      [signout?.paths, signout?.guards, signout?.origin, signout?.rateLimit, signout?.csrfCovers],
    ]).toEqual([
      [["/authorize"], 2, undefined, { binding: "LIMITER" }],
      [["/signout"], undefined, { allowedOrigins: ["https://auth.example.test"] }, { binding: "LIMITER" }, ["/signout"]],
    ]);
  });

  it("holds the session cookie to the services' absolute lifetime", () => {
    expect(contribution().sessionMaxAgeAtLeastMs).toBe(AUTH_SESSION_MAX_MS);
  });

  it("hands the refusal hook to both groups, and none where none was passed", () => {
    expect([contribution(true).guards.map((group) => group.onRefuse), contribution().guards.map((group) => group.onRefuse)]).toEqual([
      [onRefuse, onRefuse],
      [undefined, undefined],
    ]);
  });
});

describe("the per-IP limit, mounted", () => {
  it("keys every front-channel request by the client IP", async () => {
    const keys: string[] = [];
    const browser = issuerBrowser(mountIssuer().app, {
      ip: "198.51.100.4",
      limiter: { limit: async ({ key }) => (keys.push(key), { success: true }) },
    });
    await browser.get(authorizeUrl());
    await browser.get("/signout");
    expect(keys).toEqual(["198.51.100.4", "198.51.100.4"]);
  });

  it.each([authorizeUrl(), "/signout"])("refuses %s with 429 once the limit is spent", async (path) => {
    const browser = issuerBrowser(mountIssuer().app, { limiter: { limit: async () => ({ success: false }) } });
    expect((await browser.get(path)).status).toBe(429);
  });
});

describe("the sign-out submission, mounted — its Content-Type", () => {
  const bindings = {
    SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
    CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
    LIMITER: { limit: async () => ({ success: true }) },
  };

  async function signedIn() {
    const mounted = mountIssuer();
    const browser = issuerBrowser(mounted.app);
    expect((await browser.signIn()).status).toBe(204);
    return { ...mounted, browser };
  }

  it.each([
    ["a JSON body", { "content-type": "application/json" }],
    ["a text/plain body", { "content-type": "text/plain" }],
    ["no Content-Type", {}],
  ])("answers 415 to %s before origin or CSRF reads it, keeping the session", async (_kind, typed) => {
    const { app, sessions } = await signedIn();
    const res = await app.request("/signout", { method: "POST", headers: { ...typed, origin: "http://localhost" }, body: "x" }, bindings);
    expect([res.status, await res.text(), sessions.rows.size]).toEqual([415, "Unsupported Media Type", 1]);
  });

  it("signs out on the urlencoded form the page submits", async () => {
    const { browser, sessions } = await signedIn();
    const res = await browser.submit("/signout");
    expect([res.status, sessions.rows.size]).toEqual([303, 0]);
  });
});

describe("createAuthIssuerGuards — construction", () => {
  it("refuses enrollment paths that name no page, since every owed enrollment would have nowhere to go", () => {
    expect(() =>
      createAuthIssuerGuards({
        routes: issuerRoutes,
        auth: { services: createFakeAuthServicesResolver(), signinPath: "/auth/signin" },
        enrollment: { factors: () => createFakeFactorRegistry([]), enrollmentPaths: { kinds: {} }, stepUpPath: "/auth/verify", settledPath: "/" },
        web: { paths: createFakeAuthWebPaths() },
        origin: { allowedOrigins: ["https://auth.example.test"] },
        rateLimit: { binding: "LIMITER" },
      }),
    ).toThrow("`enrollmentPaths.kinds` names no enrollment page");
  });
});

async function signedInWith(options: Omit<IssuerMountOptions<AuthSessionStore>, "sessions" | "userId">) {
  const stores = createFakeIssuerStores();
  const browser = issuerBrowser(mountIssuer({ ...options, stores }).app);
  expect((await browser.signIn()).status).toBe(204);
  return { browser, stores };
}

function redirectOf(res: Response): [number, string, Record<string, string>] {
  const location = new URL(res.headers.get("location") ?? "", "http://localhost");
  return [res.status, location.pathname, Object.fromEntries(location.searchParams)];
}

describe("/authorize — a signed-in user who owes a second-factor enrollment", () => {
  const owesTotp = () => createFakeFactorRegistry(["totp-app"], ["totp-app"]);

  it("is refused a code and sent to enroll, returning to the same /authorize request", async () => {
    const { browser, stores } = await signedInWith({ factors: owesTotp() });
    const res = await browser.get(authorizeUrl());
    expect([redirectOf(res), stores.codes.issued.size]).toEqual([[303, "/auth/enroll/totp", { next: authorizeUrl() }], 0]);
  });

  it("carries the /authorize query through the detour exactly, max_age included", async () => {
    const url = authorizeUrl({ state: "a&b=c%2F d+é/?#", max_age: "0" });
    const { browser } = await signedInWith({ factors: owesTotp() });
    const next = new URL(redirectOf(await browser.get(url))[2]["next"] ?? "", "http://localhost");
    expect([`${next.pathname}${next.search}`, [...next.searchParams]]).toEqual([url, [...new URL(url, "http://localhost").searchParams]]);
  });

  it("writes the return-to under the web options' return parameter", async () => {
    const { browser } = await signedInWith({ factors: owesTotp(), returnParam: "return" });
    expect(redirectOf(await browser.get(authorizeUrl()))).toEqual([303, "/auth/enroll/totp", { return: authorizeUrl() }]);
  });

  it("who holds another second factor verifies first, and enrolls once stepped up, returning to /authorize each time", async () => {
    const factors = createFakeFactorRegistry(["passkey", "totp-app"], ["totp-app"], createFakeFactorStore(["passkey"]));
    const stale = await signedInWith({ factors });
    const fresh = await signedInWith({ factors, stepUpAt: Date.now() });
    expect([
      redirectOf(await stale.browser.get(authorizeUrl())),
      redirectOf(await fresh.browser.get(authorizeUrl())),
      stale.stores.codes.issued.size + fresh.stores.codes.issued.size,
    ]).toEqual([[303, "/auth/verify", { next: authorizeUrl() }], [303, "/auth/enroll/totp", { next: authorizeUrl() }], 0]);
  });

  it("is refused with 503 and no redirect when the factor store cannot say what is owed", async () => {
    const { browser, stores } = await signedInWith({
      factors: createFakeFactorRegistry(["totp-app"], ["totp-app"], createFakeFactorStore([], { down: true })),
    });
    const res = await browser.get(authorizeUrl());
    expect([res.status, res.headers.get("location"), await res.text(), stores.codes.issued.size]).toEqual([503, null, "Service Unavailable", 0]);
  });
});

describe("/authorize — a signed-in user whose session store cannot be read", () => {
  async function authorizeDuringOutage(url: string, options: Pick<IssuerMountOptions<AuthSessionStore>, "onRefuse"> = {}) {
    const stores = createFakeIssuerStores();
    const sessions: AuthSessionStore = {
      ...createFakeAuthSessionStore([]),
      resolve: async () => err(new AuthStoreError("unavailable", "sessions.resolve")),
    };
    const browser = issuerBrowser(mountIssuer({ ...options, sessions, stores }).app);
    expect((await browser.signIn()).status).toBe(204);
    const res = await browser.get(url);
    return { res, issued: stores.codes.issued.size };
  }

  const REQUESTS = [
    ["no prompt", authorizeUrl()],
    ["prompt=none", authorizeUrl({ prompt: "none" })],
  ] as const;

  it.each(REQUESTS)("with %s is answered through the guards' `onRefuse`, handed the auth refusal, and issued no code", async (_name, url) => {
    const refusals: Refusal[] = [];
    const outagePage: RefuseHook = (c, refusal) => {
      refusals.push(refusal);
      return new Response(`outage page for ${c.url.pathname}`, { status: refusal.status, headers: { "content-type": "text/html" } });
    };
    const { res, issued } = await authorizeDuringOutage(url, { onRefuse: outagePage });
    expect([res.status, res.headers.get("content-type"), await res.text(), refusals, issued]).toEqual([
      503,
      "text/html",
      "outage page for /authorize",
      [{ guard: "auth", status: 503, reason: "unavailable" }],
      0,
    ]);
  });

  it.each(REQUESTS)("with %s is answered a plain-text 503 with no redirect when no hook was passed", async (_name, url) => {
    const { res, issued } = await authorizeDuringOutage(url);
    expect([res.status, res.headers.get("location"), await res.text(), issued]).toEqual([503, null, "Service Unavailable", 0]);
  });
});

describe("createAuthIssuerGuards — one return parameter", () => {
  it("sends an anonymous /authorize to sign in under the web options' return parameter, writing no `next`", async () => {
    const res = await issuerBrowser(mountIssuer({ returnParam: "back" }).app).get(authorizeUrl());
    expect(redirectOf(res)).toEqual([302, "/auth/signin", { back: authorizeUrl() }]);
  });

  it("refuses a return parameter on `auth` or `enrollment`, and options without `web`, at bun check", () => {
    const { auth, enrollment, web, ...rest } = contributionOptions();
    // @ts-expect-error — the return parameter is the web options' alone
    const onAuth = (): AuthIssuerGuardOptions => ({ ...rest, web, enrollment, auth: { ...auth, returnParam: "back" } });
    // @ts-expect-error — the return parameter is the web options' alone
    const onEnrollment = (): AuthIssuerGuardOptions => ({ ...rest, web, auth, enrollment: { ...enrollment, returnParam: "back" } });
    // @ts-expect-error — `web` is required, so the guards cannot fall back to `next` apart from the pages
    const missing = (): AuthIssuerGuardOptions => ({ ...rest, auth, enrollment });
    const declared = (): AuthIssuerGuardOptions => ({ ...rest, auth, enrollment, web: { ...web, returnParam: "back" } });
    void [onAuth, onEnrollment, missing, declared];
  });
});

describe("/authorize — prompt=create", () => {
  it("sends an anonymous visitor to sign-up, carrying the whole /authorize request back", async () => {
    const url = authorizeUrl({ prompt: "create" });
    const res = await issuerBrowser(mountIssuer().app).get(url);
    expect(redirectOf(res)).toEqual([302, "/auth/signup", { next: url }]);
  });

  it.each([
    ["no prompt", authorizeUrl()],
    ["another prompt", authorizeUrl({ prompt: "login" })],
    ["create among other prompts, which the handler then refuses", authorizeUrl({ prompt: "consent create" })],
    ["a value only containing create", authorizeUrl({ prompt: "created" })],
  ])("sends an anonymous visitor with %s to sign-in", async (_name, url) => {
    const res = await issuerBrowser(mountIssuer().app).get(url);
    expect(redirectOf(res)).toEqual([302, "/auth/signin", { next: url }]);
  });

  it("writes the sign-up return-to under the web options' return parameter", async () => {
    const url = authorizeUrl({ prompt: "create" });
    expect(redirectOf(await issuerBrowser(mountIssuer({ returnParam: "back" }).app).get(url))).toEqual([302, "/auth/signup", { back: url }]);
  });

  it("issues a signed-in visitor a code as without the prompt, sending nobody to sign-up", async () => {
    const { browser, stores } = await signedInWith({ stepUpAt: Date.now() });
    const res = await browser.get(authorizeUrl({ prompt: "create" }));
    const location = new URL(res.headers.get("location") ?? "");
    expect([res.status, `${location.origin}${location.pathname}`, location.searchParams.get("state"), stores.codes.issued.size]).toEqual([
      302,
      "https://notes.example.test/auth/callback",
      "s-123",
      1,
    ]);
  });

  it("holds a signed-in visitor who owes an enrollment to it, returning to the prompt=create request", async () => {
    const url = authorizeUrl({ prompt: "create" });
    const { browser, stores } = await signedInWith({ factors: createFakeFactorRegistry(["totp-app"], ["totp-app"]) });
    expect([redirectOf(await browser.get(url)), stores.codes.issued.size]).toEqual([[303, "/auth/enroll/totp", { next: url }], 0]);
  });
});

describe("/authorize — a signed-in user who owes no enrollment", () => {
  it.each([
    ["has enrolled every mandatory factor", createFakeFactorRegistry(["totp-app"], ["totp-app"], createFakeFactorStore(["totp-app"]))],
    ["is offered no mandatory factor", undefined],
  ])("receives a code when the user %s", async (_name, factors) => {
    const { browser, stores } = await signedInWith({ stepUpAt: Date.now(), ...(factors === undefined ? {} : { factors }) });
    const res = await browser.get(authorizeUrl());
    const location = new URL(res.headers.get("location") ?? "");
    expect([
      res.status,
      `${location.origin}${location.pathname}`,
      location.searchParams.get("state"),
      location.searchParams.get("iss"),
      [...stores.codes.issued.keys()],
    ]).toEqual([302, NOTES.redirectUris[0], "s-123", "http://localhost", [location.searchParams.get("code")]]);
  });
});
