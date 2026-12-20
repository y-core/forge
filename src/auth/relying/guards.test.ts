import { describe, expect, it } from "bun:test";

import type { RefuseHook } from "../../context/types";
import { CSRF_FIELD_DEFAULT } from "../../form/constants";
import { AUTH_SESSION_MAX_MS } from "../config";
import { createAuthRelyingGuards } from "./guards";
import { APP_ORIGIN, createFakeIssuer, ISSUER, mountRelying, relyingRoutes, relyingBrowser } from "./relying.fixture";

const onRefuse: RefuseHook = () => undefined;

function contribution(withRefuse = false) {
  return createAuthRelyingGuards({
    routes: relyingRoutes,
    services: { issuer: ISSUER },
    origin: { allowedOrigins: ["https://notes.example.test"] },
    rateLimit: { binding: "LIMITER" },
    ...(withRefuse ? { onRefuse } : {}),
  });
}

describe("createAuthRelyingGuards", () => {
  it("limits the four navigations, and holds the sign-out to the origin check and CSRF as well", () => {
    const [navigations, signout] = contribution().guards;
    expect([
      [navigations?.paths, navigations?.origin, navigations?.rateLimit, navigations?.csrfCovers],
      [signout?.paths, signout?.origin, signout?.rateLimit, signout?.csrfCovers],
    ]).toEqual([
      [["/auth/signin", "/auth/signup", "/auth/callback", "/auth/step-up"], undefined, { binding: "LIMITER" }, undefined],
      [["/auth/signout"], { allowedOrigins: ["https://notes.example.test"] }, { binding: "LIMITER" }, ["/auth/signout"]],
    ]);
  });

  it("holds the session cookie to the longest a parent session can live", () => {
    expect(contribution().sessionMaxAgeAtLeastMs).toBe(AUTH_SESSION_MAX_MS);
  });

  it("contributes the issuer origin to every page's form-action", () => {
    expect(contribution().formAction).toEqual([ISSUER]);
  });

  it("hands the refusal hook to both groups, and none where none was passed", () => {
    expect([contribution(true).guards.map((group) => group.onRefuse), contribution().guards.map((group) => group.onRefuse)]).toEqual([
      [onRefuse, onRefuse],
      [undefined, undefined],
    ]);
  });
});

describe("the per-IP limit, mounted", () => {
  it.each(["/auth/signin", "/auth/signup", "/auth/step-up", "/auth/callback?code=a&state=b&iss=c"])(
    "refuses %s with 429 once the limit is spent",
    async (path) => {
      const browser = relyingBrowser(mountRelying().app, { limiter: { limit: async () => ({ success: false }) } });
      expect((await browser.get(path)).status).toBe(429);
    },
  );

  it("refuses the sign-out with 429 once the limit is spent", async () => {
    const browser = relyingBrowser(mountRelying().app, { limiter: { limit: async () => ({ success: false }) } });
    expect((await browser.signOut()).status).toBe(429);
  });
});

describe("the sign-out's form encoding, mounted", () => {
  async function signedIn() {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    return { browser, issuer };
  }

  it("lets a urlencoded sign-out through to revoke the child and clear the session", async () => {
    const { browser, issuer } = await signedIn();
    const res = await browser.signOut();

    expect([res.status, issuer.calls.filter((call) => call.method === "revoke").length, (await browser.get("/notes")).status]).toEqual([
      303, 1, 302,
    ]);
  });

  it.each([
    ["a JSON body", { "content-type": "application/json" }],
    ["a text/plain body", { "content-type": "text/plain" }],
    ["no Content-Type", {}],
  ])("answers 415 to %s carrying a valid token, revoking nothing and keeping the session", async (_kind, typed) => {
    const { browser, issuer } = await signedIn();
    const token = await (await browser.get("/page")).text();
    const res = await browser.send("/auth/signout", {
      method: "POST",
      headers: { ...typed, origin: APP_ORIGIN },
      body: new URLSearchParams({ [CSRF_FIELD_DEFAULT]: token }).toString(),
    });

    expect([res.status, await res.text(), issuer.calls.some((call) => call.method === "revoke"), (await browser.get("/notes")).status]).toEqual([
      415,
      "Unsupported Media Type",
      false,
      200,
    ]);
  });
});

describe("the issuer origin in a mounted app's form-action", () => {
  it.each([
    ["a page of the app's own", "/page", 200],
    ["a requireAuth route redirecting to sign in", "/notes", 302],
    ["the sign-in redirecting to the issuer", "/auth/signin", 302],
  ])("lists it on %s", async (_name, path, status) => {
    const res = await relyingBrowser(mountRelying().app).get(path);
    const formAction = /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
    expect({ status: res.status, formAction }).toEqual({ status, formAction: `form-action 'self' ${ISSUER}` });
  });
});

describe("the issuer, stated once on the services", () => {
  it("is the origin both the form-action lists and the sign-in is sent to", async () => {
    const issuer = "https://login.example.test";
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), {}, 0, undefined, { issuer }).app);
    const res = await browser.get("/auth/signin");
    const formAction = /form-action [^;]*/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
    expect({ formAction, authorize: res.headers.get("location")?.startsWith(`${issuer}/authorize?`) }).toEqual({
      formAction: `form-action 'self' ${issuer}`,
      authorize: true,
    });
  });
});

describe("the issuer the callback and the global sign-out read off the services", () => {
  const issuer = "https://login.example.test";

  it.each([
    ["accepts a callback whose iss is the services' issuer", issuer, 303],
    ["refuses one carrying the fixture's default issuer", ISSUER, 400],
  ])("%s", async (_label, iss, status) => {
    const { app, issuer: fake } = mountRelying(createFakeIssuer(), {}, 0, undefined, { issuer });
    const res = await relyingBrowser(app).signIn({ iss });

    expect([res.status, fake.calls.some((call) => call.method === "token")]).toEqual([status, status === 303]);
  });

  it("sends the global sign-out to the services' issuer", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { signOut: { global: true } }, 0, undefined, { issuer }).app);
    await browser.signIn({ iss: issuer });
    const target = new URL((await browser.signOut()).headers.get("location") ?? "");

    expect(`${target.origin}${target.pathname}`).toBe(`${issuer}/signout`);
  });

  it("takes no issuer of its own on the guard options", () => {
    const builds = [
      () =>
        createAuthRelyingGuards({
          routes: relyingRoutes,
          services: { issuer: ISSUER },
          // @ts-expect-error — the guards read the issuer off `services`, the one place it is stated
          issuer: ISSUER,
          origin: { allowedOrigins: [APP_ORIGIN] },
          rateLimit: { binding: "L" },
        }),
    ];
    expect(builds).toHaveLength(1);
  });
});
