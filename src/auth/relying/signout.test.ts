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

    const refused = await browser.signOut();
    expect([refused.status, refused.headers.get("cache-control"), (await browser.get("/notes")).status]).toEqual([503, "no-store", 200]);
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

describe("the back-channel global sign-out", () => {
  function signedInAt(issuer = createFakeIssuer(), overrides = {}) {
    const browser = relyingBrowser(mountRelying(issuer, { signOut: { global: "back-channel" }, signedOutPath: "/bye", ...overrides }).app);
    return { browser, issuer };
  }

  it("revokes the parent over the binding, ending every child it held, and clears the app's session", async () => {
    const { browser, issuer } = signedInAt();
    await browser.signIn();
    issuer.sessions.add("another-app-child");
    const child = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    const res = await browser.signOut(APP_ORIGIN, { referer: `${APP_ORIGIN}/notes?page=2` });
    const revokes = issuer.calls.filter((call) => call.method === "revoke").map((call) => [call.tokenHash, call.input.scope]);

    expect([res.status, revokes, issuer.sessions.size, (await browser.get("/notes")).status]).toEqual([303, [[child, "parent"]], 0, 302]);
  });

  it.each([
    ["the page the form was on, query included", `${APP_ORIGIN}/notes?page=2`, "/notes?page=2"],
    ["the signed-out path for a Referer on another origin", "https://evil.example.test/notes", "/bye"],
    ["the signed-out path for a Referer that is not a URL", "not a url", "/bye"],
    ["the signed-out path for a protocol-relative path", `${APP_ORIGIN}//evil.example.test/x`, "/bye"],
  ])("answers a plain form with a 303 to %s, uncached", async (_label, referer, location) => {
    const { browser } = signedInAt();
    await browser.signIn();
    const res = await browser.signOut(APP_ORIGIN, { referer });

    expect([res.status, res.headers.get("location"), res.headers.get("cache-control")]).toEqual([303, location, "no-store"]);
  });

  it("lands a browser holding no session on the signed-out path, asking the auth host nothing and never sending it there", async () => {
    const { browser, issuer } = signedInAt();
    const res = await browser.signOut();

    expect([res.status, res.headers.get("location"), issuer.calls.length]).toEqual([303, "/bye", 0]);
  });

  it("answers a plain form carrying no Referer with a 303 to the signed-out path", async () => {
    const { browser } = signedInAt();
    await browser.signIn();
    const res = await browser.signOut();

    expect([res.status, res.headers.get("location")]).toEqual([303, "/bye"]);
  });

  it("reads the Referer against publicOrigin, not the request's own origin, behind a proxy", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { signOut: { global: "back-channel" }, publicOrigin: APP_ORIGIN }).app, {
      origin: INTERNAL,
    });
    await browser.signIn();
    const res = await browser.signOut(APP_ORIGIN, { referer: `${APP_ORIGIN}/notes` });

    expect([res.status, res.headers.get("location")]).toEqual([303, "/notes"]);
  });

  it("answers an htmx request with a 204 carrying HX-Refresh, so the page reloads in place, uncached", async () => {
    const { browser } = signedInAt();
    await browser.signIn();
    const res = await browser.signOut(APP_ORIGIN, { "hx-request": "true", referer: `${APP_ORIGIN}/notes` });

    expect([res.status, res.headers.get("hx-refresh"), res.headers.get("location"), res.headers.get("cache-control")]).toEqual([
      204,
      "true",
      null,
      "no-store",
    ]);
  });

  const PLAIN = {};
  const HTMX = { "hx-request": "true" };
  const TO_SIGNOUT = { status: 303, location: `${ISSUER}/signout`, hxRedirect: null };
  const HX_TO_SIGNOUT = { status: 204, location: null, hxRedirect: `${ISSUER}/signout` };

  // The auth host no longer holding the child is what makes it answer `revoked: false`; the other app's child shows the parent outlived it.
  function revokeEndsNothing(issuer: ReturnType<typeof createFakeIssuer>, child: string) {
    issuer.sessions.delete(child);
    issuer.sessions.add("another-app-child");
  }
  function revokeFails(issuer: ReturnType<typeof createFakeIssuer>) {
    issuer.state.faults.revoke = "unavailable";
  }

  const CLEARED = { after: [302, "/auth/signin?next=%2Fnotes"], otherChild: true };
  const KEPT = { after: [200, null], otherChild: false };

  it.each([
    ["clears the session and sends a plain form whose parent revoke answers false", revokeEndsNothing, PLAIN, TO_SIGNOUT, CLEARED],
    ["clears the session and sends an htmx request whose parent revoke answers false", revokeEndsNothing, HTMX, HX_TO_SIGNOUT, CLEARED],
    ["keeps the session and sends a plain form whose parent revoke fails", revokeFails, PLAIN, TO_SIGNOUT, KEPT],
    ["keeps the session and sends an htmx request whose parent revoke fails", revokeFails, HTMX, HX_TO_SIGNOUT, KEPT],
  ])("%s on to the auth host's sign-out, naming no post-logout URI", async (_label, arrange, headers, expected, outcome) => {
    const { browser, issuer } = signedInAt();
    await browser.signIn();
    const child = issuer.calls.find((call) => call.method === "token")?.tokenHash ?? "";
    arrange(issuer, child);
    const res = await browser.signOut(APP_ORIGIN, { ...headers, referer: `${APP_ORIGIN}/notes` });
    const after = await browser.get("/notes");

    expect({
      status: res.status,
      location: res.headers.get("location"),
      hxRedirect: res.headers.get("hx-redirect"),
      revokes: issuer.calls.filter((call) => call.method === "revoke").map((call) => [call.tokenHash, call.input.scope]),
      after: [after.status, after.headers.get("location")],
      otherChild: issuer.sessions.has("another-app-child"),
    }).toEqual({ ...expected, revokes: [[child, "parent"]], ...outcome });
  });

  it("revokes the child alone for an app-only sign-out", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    await browser.signOut();

    expect(issuer.calls.filter((call) => call.method === "revoke").map((call) => call.input.scope)).toEqual(["child"]);
  });
});
