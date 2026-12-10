import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { sha256 } from "../../crypto/primitives/digest";
import { captureLogs } from "../../testing/logs";
import {
  APP_ORIGIN,
  CLIENT_ID,
  fixedClientSecret,
  copiedBrowser,
  ISSUER,
  mountRelying,
  relyingRoutes,
  relyingBrowser,
  createFakeIssuer,
} from "./relying.fixture";

const CALLBACK = `${APP_ORIGIN}/auth/callback`;

function authorizeOf(res: Response): URL {
  return new URL(res.headers.get("location") ?? "");
}

function signinCookieOf(res: Response): string | undefined {
  return res.headers.getSetCookie().find((set) => set.startsWith("__Host-auth-signin="));
}

async function signInAgainUnderCache(revoke: "ok" | "down") {
  const { app, issuer } = mountRelying(createFakeIssuer(), {}, 30_000);
  const browser = relyingBrowser(app);
  await browser.signIn();
  const first = issuer.calls.find((call) => call.method === "token")?.tokenHash;
  const cached = (await browser.get("/notes")).status;
  const copy = copiedBrowser(app, browser);
  issuer.state.revoke = revoke;
  const again = (await browser.signIn()).status;
  const replayed = await copy.get("/notes");
  const resolvesOfFirst = issuer.calls.filter((call) => call.method === "resolve" && call.tokenHash === first).length;
  return { browser, cached, again, replayed, resolvesOfFirst };
}

describe("the sign-in route", () => {
  it("sends the browser to /authorize with the client, the exact callback, a state and an S256 challenge, and no max_age", async () => {
    const res = await relyingBrowser(mountRelying().app).get("/auth/signin");
    const target = authorizeOf(res);

    expect({
      status: res.status,
      cache: res.headers.get("cache-control"),
      at: `${target.origin}${target.pathname}`,
      params: [...target.searchParams.keys()],
      clientId: target.searchParams.get("client_id"),
      redirectUri: target.searchParams.get("redirect_uri"),
      method: target.searchParams.get("code_challenge_method"),
      challenge: /^[A-Za-z0-9_-]{43}$/.test(target.searchParams.get("code_challenge") ?? ""),
      state: /^[A-Za-z0-9_-]{43}$/.test(target.searchParams.get("state") ?? ""),
    }).toEqual({
      status: 302,
      cache: "no-store",
      at: `${ISSUER}/authorize`,
      params: ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method"],
      clientId: CLIENT_ID,
      redirectUri: CALLBACK,
      method: "S256",
      challenge: true,
      state: true,
    });
  });

  it("keeps the state and verifier in a short-lived, host-only, httpOnly, Lax cookie", async () => {
    const set = signinCookieOf(await relyingBrowser(mountRelying().app).get("/auth/signin")) ?? "";
    const attributes = set
      .split(";")
      .slice(1)
      .map((part) => part.trim().toLowerCase())
      .sort();

    expect(attributes).toEqual(["httponly", "max-age=900", "path=/", "samesite=lax", "secure"]);
  });

  it("mints a fresh state and challenge on every sign-in", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const [first, second] = [authorizeOf(await browser.get("/auth/signin")), authorizeOf(await browser.get("/auth/signin"))];

    expect(first.searchParams.get("state")).not.toBe(second.searchParams.get("state"));
    expect(first.searchParams.get("code_challenge")).not.toBe(second.searchParams.get("code_challenge"));
  });

  it("honors an issuerPaths.authorize the auth host mounted elsewhere", async () => {
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { issuerPaths: { authorize: "/oauth/authorize" } }).app).get("/auth/signin");
    expect(authorizeOf(res).pathname).toBe("/oauth/authorize");
  });
});

describe("the step-up route", () => {
  it("asks /authorize for a step-up inside the app's window, the 15-minute fresh window by default", async () => {
    const res = await relyingBrowser(mountRelying().app).get("/auth/step-up");
    expect(authorizeOf(res).searchParams.get("max_age")).toBe("900");
  });

  it.each([
    [3_600_000, "3600"],
    [1_500, "1"],
    [0, "0"],
  ])("sends a stepUpMaxAgeMs of %p as max_age=%p", async (stepUpMaxAgeMs, maxAge) => {
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { stepUpMaxAgeMs }).app).get("/auth/step-up");
    expect(authorizeOf(res).searchParams.get("max_age")).toBe(maxAge);
  });
});

describe("the callback route", () => {
  it("redeems the code with the verifier, the exact callback and the hash of a token minted here, and sets __Host-session", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const started = await browser.get("/auth/signin");
    const challenge = authorizeOf(started).searchParams.get("code_challenge");
    const state = authorizeOf(started).searchParams.get("state") ?? "";
    const res = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);

    const token = issuer.calls.find((call) => call.method === "token");
    const verifier = String(token?.input.codeVerifier);
    const digest = base64urlEncode(await sha256(verifier));
    expect({
      status: res.status,
      location: res.headers.get("location"),
      session: res.headers.getSetCookie().some((set) => set.startsWith("__Host-session=")),
      signinCleared: /max-age=0/i.test(signinCookieOf(res) ?? ""),
      code: token?.input.code,
      redirectUri: token?.input.redirectUri,
      proves: digest === challenge,
    }).toEqual({ status: 303, location: "/", session: true, signinCleared: true, code: "c0de", redirectUri: CALLBACK, proves: true });
  });

  it("holds in __Host-session the token whose hash the auth host received", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const res = await browser.get("/notes");

    const redeemed = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    const resolved = issuer.calls.find((call) => call.method === "resolve")?.tokenHash;
    expect({ status: res.status, redeemed: typeof redeemed, same: resolved === redeemed }).toEqual({ status: 200, redeemed: "string", same: true });
  });

  it("returns to the sign-in's sanitized next", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const started = await browser.get("/auth/signin?next=%2Fnotes%3Fpage%3D2");
    const state = authorizeOf(started).searchParams.get("state") ?? "";
    const res = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);

    expect(res.headers.get("location")).toBe("/notes?page=2");
  });

  it.each(["//evil.example/x", "https://evil.example/", "/\\evil.example"])("lands on the settled path in place of next=%p", async (next) => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
    const started = await browser.get(`/auth/signin?next=${encodeURIComponent(next)}`);
    const state = authorizeOf(started).searchParams.get("state") ?? "";
    const res = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);

    expect(res.headers.get("location")).toBe("/home");
  });

  it("lands on the settled path in place of a next whose backslashes JSON escapes past the cookie's size, rather than failing to write it", async () => {
    const next = `/?${"\\".repeat(2100)}`;
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
    const started = await browser.get(`/auth/signin?next=${encodeURIComponent(next)}`);
    const state = authorizeOf(started).searchParams.get("state") ?? "";
    const res = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);

    expect([started.status, res.headers.get("location")]).toEqual([302, "/home"]);
  });

  it("refuses a state other than the one this browser sent, before spending the code, and keeps its sign-in", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const res = await browser.signIn({ state: "s-forged" });

    expect({
      status: res.status,
      redeemed: issuer.calls.some((call) => call.method === "token"),
      cleared: signinCookieOf(res),
      kept: browser.jar.has("__Host-auth-signin"),
    }).toEqual({ status: 400, redeemed: false, cleared: undefined, kept: true });
  });

  it("refuses the callback of a sign-in a second one in the same browser replaced, before spending the code", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const first = authorizeOf(await browser.get("/auth/signin")).searchParams.get("state") ?? "";
    await browser.get("/auth/signin");
    const res = await browser.get(`/auth/callback?code=c0de&state=${encodeURIComponent(first)}&iss=${encodeURIComponent(ISSUER)}`);

    expect({ status: res.status, redeemed: issuer.calls.some((call) => call.method === "token") }).toEqual({ status: 400, redeemed: false });
  });

  it("refuses a callback in a browser that started no sign-in", async () => {
    const { app, issuer } = mountRelying();
    const res = await relyingBrowser(app).get(`/auth/callback?code=c0de&state=s-123&iss=${encodeURIComponent(ISSUER)}`);

    expect({ status: res.status, calls: issuer.calls }).toEqual({ status: 400, calls: [] });
  });

  it.each([`${ISSUER}/`, "https://evil.example.test", "http://auth.example.test"])(
    "refuses an iss of %p before spending the code, logging it",
    async (iss) => {
      const logs = captureLogs();
      const { app, issuer } = mountRelying(createFakeIssuer(), { logger: () => logs.logger });
      const res = await relyingBrowser(app).signIn({ iss });

      expect({ status: res.status, redeemed: issuer.calls.some((call) => call.method === "token"), logged: logs.records[0]?.data }).toEqual({
        status: 400,
        redeemed: false,
        logged: { operation: "callback", reason: "issuer-mismatch" },
      });
    },
  );

  it.each([
    ["no code", "/auth/callback?state=s&iss=x"],
    ["a repeated code", "/auth/callback?code=a&code=b&state=s&iss=x"],
    ["an empty state", "/auth/callback?code=a&state=&iss=x"],
  ])("refuses a callback with %s", async (_label, path) => {
    expect((await relyingBrowser(mountRelying().app).get(path)).status).toBe(400);
  });

  it("answers 400 and sets no session when the auth host refuses the code", async () => {
    const issuer = createFakeIssuer();
    issuer.state.token = "invalid_grant";
    const browser = relyingBrowser(mountRelying(issuer).app);
    const res = await browser.signIn();

    expect({ status: res.status, session: (await browser.get("/notes")).status }).toEqual({ status: 400, session: 302 });
  });

  it.each([
    ["is down", "down"],
    ["refuses the client secret", "invalid_client"],
    ["hangs past timeoutMs", "hang"],
  ] as const)("answers 503 when the auth host %s, logging the failure", async (_label, answer) => {
    const logs = captureLogs();
    const issuer = createFakeIssuer();
    issuer.state.token = answer;
    const res = await relyingBrowser(mountRelying(issuer, { timeoutMs: 100, logger: () => logs.logger }).app).signIn();

    expect({ status: res.status, logged: logs.records.map((record) => record.data?.["operation"]) }).toEqual({ status: 503, logged: ["token"] });
  });

  it("revokes the child this browser held when it signs in again", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    await browser.signIn();
    const first = issuer.calls.find((call) => call.method === "token")?.tokenHash;
    await browser.signIn();

    expect({
      revoked: issuer.calls.filter((call) => call.method === "revoke").map((call) => call.tokenHash),
      held: issuer.children.size,
      admitted: (await browser.get("/notes")).status,
    }).toEqual({ revoked: [first], held: 1, admitted: 200 });
  });
});

describe("the callback route under cacheMs", () => {
  it("stops the replaced session's copied cookie resolving right after the browser signs in again", async () => {
    const { browser, cached, again, replayed, resolvesOfFirst } = await signInAgainUnderCache("ok");

    expect({
      cached,
      again,
      replayed: replayed.status,
      location: replayed.headers.get("location"),
      resolvesOfFirst,
      current: (await browser.get("/notes")).status,
    }).toEqual({ cached: 200, again: 303, replayed: 302, location: "/auth/signin?next=%2Fnotes", resolvesOfFirst: 2, current: 200 });
  });

  it("leaves the replaced session resolving, live, when the auth host cannot revoke it", async () => {
    const { cached, again, replayed, resolvesOfFirst } = await signInAgainUnderCache("down");

    expect({ cached, again, replayed: replayed.status, resolvesOfFirst }).toEqual({ cached: 200, again: 303, replayed: 200, resolvesOfFirst: 2 });
  });
});

describe("the sign-in routes over the services' client", () => {
  it("signs in and redeems over the client the services were built with", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const started = authorizeOf(await browser.get("/auth/signin")).searchParams.get("client_id");
    await browser.signIn();
    const redeemed = issuer.calls.filter((call) => call.method === "token").map(({ input }) => [input.clientId, input.clientSecret]);

    expect({ started, redeemed }).toEqual({ started: CLIENT_ID, redeemed: [[CLIENT_ID, fixedClientSecret]] });
  });
});

describe("the callback route without a binding", () => {
  it("names the misconfiguration after registerAuthRelying, as every other relying route does", async () => {
    const logs = captureLogs();
    const unbound = { ...createFakeIssuer(), binding: undefined as never };
    const res = await relyingBrowser(mountRelying(unbound, {}, 0, logs.logger).app).signIn();
    const thrown = logs.records.map((record) => (record.data?.["thrown"] as { detail?: string } | undefined)?.detail);
    expect({ status: res.status, thrown }).toEqual({
      status: 500,
      thrown: [
        "registerAuthRelying: `binding` returned no service binding — bind the auth host's back-channel entrypoint as `AUTH` in wrangler.jsonc.",
      ],
    });
  });
});

describe("the sign-in routes behind requireAuth", () => {
  it("sends an anonymous visitor to the sign-in route carrying next, which /authorize then starts from", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const refused = await browser.get("/notes?page=2");
    const started = await browser.get(refused.headers.get("location") ?? "");
    const state = authorizeOf(started).searchParams.get("state") ?? "";
    const landed = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);

    expect([refused.headers.get("location"), landed.headers.get("location"), (await browser.get("/notes")).status]).toEqual([
      `${relyingRoutes.signin.href()}?next=%2Fnotes%3Fpage%3D2`,
      "/notes?page=2",
      200,
    ]);
  });
});

function pendingModeOf(browser: ReturnType<typeof relyingBrowser>): unknown {
  const held = browser.jar.get("__Host-auth-signin");
  return held === undefined ? undefined : (JSON.parse(atob(decodeURIComponent(held))) as { mode: unknown }).mode;
}

function stateOf(res: Response): string {
  return authorizeOf(res).searchParams.get("state") ?? "";
}

function callbackPath(state: string): string {
  return `/auth/callback?code=c0de&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(ISSUER)}`;
}

const SIGNAL = [
  'const channel = new BroadcastChannel("forge:auth-signin-popup");',
  'channel.postMessage({"kind":"signed-in"});',
  "channel.close();",
  "window.close();",
];

function statementsOf(body: string): string[] | null {
  return (
    /<script nonce="[^"]*">([\s\S]*?)<\/script>/
      .exec(body)?.[1]
      ?.trim()
      .split(/\s*\n\s*/) ?? null
  );
}

async function signalOf(res: Response): Promise<string[] | null> {
  return statementsOf(await res.text());
}

async function linkOf(res: Response): Promise<string | null> {
  return /<a href="([^"]*)">Continue in this window<\/a>/.exec(await res.text())?.[1] ?? null;
}

describe("the popup sign-in route", () => {
  it("sends the browser to /authorize exactly as the sign-in route does, and marks its sign-in for a popup", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const res = await browser.get("/auth/signin/popup");
    const target = authorizeOf(res);

    expect({
      status: res.status,
      cache: res.headers.get("cache-control"),
      at: `${target.origin}${target.pathname}`,
      params: [...target.searchParams.keys()],
      clientId: target.searchParams.get("client_id"),
      redirectUri: target.searchParams.get("redirect_uri"),
      method: target.searchParams.get("code_challenge_method"),
      challenge: /^[A-Za-z0-9_-]{43}$/.test(target.searchParams.get("code_challenge") ?? ""),
      mode: pendingModeOf(browser),
    }).toEqual({
      status: 302,
      cache: "no-store",
      at: `${ISSUER}/authorize`,
      params: ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method"],
      clientId: CLIENT_ID,
      redirectUri: CALLBACK,
      method: "S256",
      challenge: true,
      mode: "popup",
    });
  });

  it("marks the full-page sign-in and the step-up as page sign-ins", async () => {
    const browser = relyingBrowser(mountRelying().app);
    await browser.get("/auth/signin");
    const signin = pendingModeOf(browser);
    await browser.get("/auth/step-up");
    expect([signin, pendingModeOf(browser)]).toEqual(["page", "page"]);
  });

  it.each(["//evil.example/x", "https://evil.example/"])("sanitizes next=%p to the settled path, as the sign-in route does", async (next) => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
    const started = await browser.get(`/auth/signin/popup?next=${encodeURIComponent(next)}`);
    const res = await browser.get(callbackPath(stateOf(started)));
    expect(await linkOf(res)).toBe("/home");
  });
});

describe("the callback of a popup sign-in", () => {
  it("answers the page that signals the opener in place of the redirect, with the session set", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const started = await browser.get("/auth/signin/popup?next=%2Fnotes");
    const res = await browser.get(callbackPath(stateOf(started)));
    const body = await res.text();
    const signal = statementsOf(body);
    const link = /<a href="([^"]*)">Continue in this window<\/a>/.exec(body)?.[1];

    expect({
      status: res.status,
      type: res.headers.get("content-type"),
      cache: res.headers.get("cache-control"),
      location: res.headers.get("location"),
      signal,
      link,
      session: (await browser.get("/notes")).status,
    }).toEqual({ status: 200, type: "text/html; charset=utf-8", cache: "no-store", location: null, signal: SIGNAL, link: "/notes", session: 200 });
  });

  it("still redirects a page sign-in to its next", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const res = await browser.signIn();
    expect([res.status, res.headers.get("location")]).toEqual([303, "/"]);
  });

  it("refuses an iss mismatch with 400 and no signal", async () => {
    const res = await relyingBrowser(mountRelying().app).signInPopup({ iss: "https://evil.example.test" });
    expect([res.status, await signalOf(res)]).toEqual([400, null]);
  });

  it("refuses a code the auth host refuses with 400 and no signal", async () => {
    const issuer = createFakeIssuer();
    issuer.state.token = "invalid_grant";
    const res = await relyingBrowser(mountRelying(issuer).app).signInPopup();
    expect([res.status, await signalOf(res)]).toEqual([400, null]);
  });

  it("answers 503 and no signal when the auth host is down", async () => {
    const issuer = createFakeIssuer();
    issuer.state.token = "down";
    const res = await relyingBrowser(mountRelying(issuer).app).signInPopup();
    expect([res.status, await signalOf(res)]).toEqual([503, null]);
  });

  it("refuses another state with 400, keeping the popup sign-in it holds", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const res = await browser.signInPopup({ state: "s-forged" });
    expect([res.status, await signalOf(res), pendingModeOf(browser)]).toEqual([400, null, "popup"]);
  });
});

describe("a popup sign-in racing a page sign-in in the same browser", () => {
  it("refuses the popup's callback once a page sign-in replaced it, and lands the page sign-in", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const popup = stateOf(await browser.get("/auth/signin/popup"));
    const page = stateOf(await browser.get("/auth/signin"));
    const refused = await browser.get(callbackPath(popup));
    const refusedSignal = await signalOf(refused);
    const landed = await browser.get(callbackPath(page));

    expect([refused.status, refusedSignal, landed.status]).toEqual([400, null, 303]);
  });

  it("refuses the page's callback once a popup sign-in replaced it, and signals the popup's", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const page = stateOf(await browser.get("/auth/signin"));
    const popup = stateOf(await browser.get("/auth/signin/popup"));
    const refused = await browser.get(callbackPath(page));
    const landed = await browser.get(callbackPath(popup));

    expect([refused.status, landed.status, await signalOf(landed)]).toEqual([400, 200, SIGNAL]);
  });
});
