import { describe, expect, it } from "bun:test";

import { APP_ORIGIN, CLIENT_ID, fixedClientSecret, copiedBrowser, ISSUER, mountRelying, relyingBrowser, createFakeIssuer } from "./relying.fixture";

const INTERNAL = "https://notes.internal:8787";

describe("the sign-out route", () => {
  it("revokes this app's child over the binding, clears the session and lands on the signed-out path", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const child = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    const res = await browser.signOut();

    expect({
      status: res.status,
      location: res.headers.get("location"),
      revoked: issuer.calls.filter((call) => call.method === "revoke").map((call) => call.tokenHash),
      held: issuer.sessions.size,
      after: (await browser.get("/notes")).status,
    }).toEqual({ status: 303, location: "/", revoked: [child], held: 0, after: 302 });
  });

  it("sends the browser on to the auth host's sign-out with the exact post-logout URI when signOut.global is set", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { signOut: { global: true }, signedOutPath: "/bye" }).app);
    await browser.signIn();
    const target = new URL((await browser.signOut()).headers.get("location") ?? "");

    expect([`${target.origin}${target.pathname}`, Object.fromEntries(target.searchParams)]).toEqual([
      `${ISSUER}/signout`,
      { client_id: CLIENT_ID, post_logout_redirect_uri: "https://notes.example.test/bye" },
    ]);
  });

  it("revokes over the client the services were built with", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    await browser.signOut();
    const revoked = issuer.calls.filter((call) => call.method === "revoke").map(({ input }) => [input.clientId, input.clientSecret]);

    expect(revoked).toEqual([[CLIENT_ID, fixedClientSecret]]);
  });

  it("answers 503 and keeps the session when the auth host cannot revoke the child", async () => {
    const issuer = createFakeIssuer();
    const browser = relyingBrowser(mountRelying(issuer).app);
    await browser.signIn();
    issuer.state.faults.revoke = "unavailable";

    expect([(await browser.signOut()).status, (await browser.get("/notes")).status]).toEqual([503, 200]);
  });

  it("signs out a browser holding no session without calling the auth host", async () => {
    const { app, issuer } = mountRelying();
    const res = await relyingBrowser(app).signOut();
    expect({ status: res.status, calls: issuer.calls }).toEqual({ status: 303, calls: [] });
  });

  it("refuses a cross-origin sign-out with 403, revoking nothing", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.signOut("https://evil.example.test");

    expect({ status: res.status, revoked: issuer.calls.some((call) => call.method === "revoke") }).toEqual({ status: 403, revoked: false });
  });

  it("refuses a sign-out without its CSRF token with 403", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.send("/auth/signout", {
      method: "POST",
      headers: { origin: "https://notes.example.test", "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });

    expect({ status: res.status, revoked: issuer.calls.some((call) => call.method === "revoke") }).toEqual({ status: 403, revoked: false });
  });

  it("answers a GET with 404, never signing out", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.get("/auth/signout");

    expect({ status: res.status, revoked: issuer.calls.some((call) => call.method === "revoke") }).toEqual({ status: 404, revoked: false });
  });

  it("stops a copied session cookie resolving right after sign-out while cacheMs would still hold it", async () => {
    const { app, issuer } = mountRelying(createFakeIssuer(), {}, 30_000);
    const browser = relyingBrowser(app);
    await browser.signIn();
    const child = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    const cached = await browser.get("/notes");
    const copy = copiedBrowser(app, browser);
    const signedOut = await browser.signOut();
    const replayed = await copy.get("/notes");

    expect({
      cached: cached.status,
      signedOut: signedOut.status,
      replayed: replayed.status,
      location: replayed.headers.get("location"),
      resolves: issuer.calls.filter((call) => call.method === "resolve" && call.tokenHash === child).length,
    }).toEqual({ cached: 200, signedOut: 303, replayed: 302, location: "/auth/signin?next=%2Fnotes", resolves: 2 });
  });

  it("keeps the session when the auth host cannot revoke it under cacheMs, resolving it live on the next request", async () => {
    const { app, issuer } = mountRelying(createFakeIssuer(), {}, 30_000);
    const browser = relyingBrowser(app);
    await browser.signIn();
    const child = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    await browser.get("/notes");
    issuer.state.faults.revoke = "unavailable";
    const signedOut = await browser.signOut();
    const next = await browser.get("/notes");

    expect({
      signedOut: signedOut.status,
      next: next.status,
      resolves: issuer.calls.filter((call) => call.method === "resolve" && call.tokenHash === child).length,
    }).toEqual({ signedOut: 503, next: 200, resolves: 2 });
  });
});

describe("the global sign-out behind a proxy", () => {
  it.each([
    ["the public origin with publicOrigin", { publicOrigin: APP_ORIGIN }, `${APP_ORIGIN}/`],
    ["the request's own origin without it", {}, `${INTERNAL}/`],
  ])("sends %s as the post-logout URI", async (_label, overrides, expected) => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { signOut: { global: true }, ...overrides }).app, { origin: INTERNAL });
    await browser.signIn();
    const res = await browser.signOut();

    expect([res.status, new URL(res.headers.get("location") ?? "").searchParams.get("post_logout_redirect_uri")]).toEqual([303, expected]);
  });
});
