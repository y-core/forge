import { describe, expect, it } from "bun:test";

import type { RefuseHook } from "../../context/types";
import { AUTH_SESSION_MAX_MS } from "../config";
import { createAuthRelyingGuards } from "./guards";
import { mountRelying, relyingRoutes, relyingBrowser } from "./relying.fixture";

const onRefuse: RefuseHook = () => undefined;

function contribution(withRefuse = false) {
  return createAuthRelyingGuards({
    routes: relyingRoutes,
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
      [["/auth/signin", "/auth/signin/popup", "/auth/callback", "/auth/step-up"], undefined, { binding: "LIMITER" }, undefined],
      [["/auth/signout"], { allowedOrigins: ["https://notes.example.test"] }, { binding: "LIMITER" }, ["/auth/signout"]],
    ]);
  });

  it("holds the session cookie to the longest a parent session can live", () => {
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
  it.each(["/auth/signin", "/auth/signin/popup", "/auth/step-up", "/auth/callback?code=a&state=b&iss=c"])(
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
