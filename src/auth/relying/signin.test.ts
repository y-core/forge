import { describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { sha256 } from "../../crypto/primitives/digest";
import { createHtmlResponse } from "../../http/response";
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
import type { RelyingEnv } from "./relying.fixture";
import type { AuthRelyingFailure, AuthRelyingFailureHook } from "./types";

const CALLBACK = `${APP_ORIGIN}/auth/callback`;

function authorizeOf(res: Response): URL {
  return new URL(res.headers.get("location") ?? "");
}

function signinCookieOf(res: Response): string | undefined {
  return res.headers.getSetCookie().find((set) => set.startsWith("__Host-auth-signin="));
}

async function signInAgainUnderCache(revoke: "unavailable" | undefined) {
  const { app, issuer } = mountRelying(createFakeIssuer(), {}, 30_000);
  const browser = relyingBrowser(app);
  await browser.signIn();
  const first = issuer.calls.find((call) => call.method === "token")?.tokenHash;
  const cached = (await browser.get("/notes")).status;
  const copy = copiedBrowser(app, browser);
  issuer.state.faults.revoke = revoke;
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

  it("keeps the state and verifier in an hour-long, host-only, httpOnly, Lax cookie", async () => {
    const set = signinCookieOf(await relyingBrowser(mountRelying().app).get("/auth/signin")) ?? "";
    const attributes = set
      .split(";")
      .slice(1)
      .map((part) => part.trim().toLowerCase())
      .sort();

    expect(attributes).toEqual(["httponly", "max-age=3600", "path=/", "samesite=lax", "secure"]);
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

  it("lands on a next of 2048 characters whole, and on the settled path in place of a longer one rather than on part of it", async () => {
    const landingOf = async (next: string) => {
      const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
      const state = authorizeOf(await browser.get(`/auth/signin?next=${encodeURIComponent(next)}`)).searchParams.get("state") ?? "";
      const res = await browser.get(`/auth/callback?code=c0de&state=${state}&iss=${encodeURIComponent(ISSUER)}`);
      return res.headers.get("location");
    };
    const longest = `/notes?q=${"x".repeat(2036)}END`;

    expect([longest.length, (await landingOf(longest)) === longest, await landingOf(`${longest}S`)]).toEqual([2048, true, "/home"]);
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

  it("finishes the callback of a sign-in a second one in the same browser started after it", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const first = authorizeOf(await browser.get("/auth/signin")).searchParams.get("state") ?? "";
    await browser.get("/auth/signin");
    const res = await browser.get(`/auth/callback?code=c0de&state=${encodeURIComponent(first)}&iss=${encodeURIComponent(ISSUER)}`);

    expect([res.status, (await browser.get("/notes")).status]).toEqual([303, 200]);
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

  it("refuses a callback naming no iss as missing-params before reading the sign-in, which then still finishes", async () => {
    const failures: AuthRelyingFailure[] = [];
    const onFailure: AuthRelyingFailureHook<RelyingEnv> = (_c, failure) => (failures.push(failure), undefined);
    const { app, issuer } = mountRelying(createFakeIssuer(), { onFailure });
    const browser = relyingBrowser(app);
    const state = stateOf(await browser.get("/auth/signin"));
    const res = await browser.get(`/auth/callback?code=c0de&state=${state}`);
    expect([res.status, failures.map((failure) => failure.reason), issuer.calls.length]).toEqual([400, ["missing-params"], 0]);
    expect((await browser.get(callbackPath(state))).status).toBe(303);
  });

  it("lands uncached on the sign-in's next, and on the settled path in place of one a planted cookie points off the origin", async () => {
    const landed = [];
    for (const next of ["/notes", "//evil.example/x", "/\\evil.example"]) {
      const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
      browser.jar.set("__Host-auth-signin", btoa(JSON.stringify([{ state: "s-planted", verifier: "v".repeat(43), next }])));
      const res = await browser.get(callbackPath("s-planted"));
      landed.push([res.status, res.headers.get("location"), res.headers.get("cache-control")]);
    }
    expect(landed).toEqual([
      [303, "/notes", "no-store"],
      [303, "/home", "no-store"],
      [303, "/home", "no-store"],
    ]);
  });

  it("answers 400 and sets no session when the auth host refuses the code", async () => {
    const issuer = createFakeIssuer();
    issuer.state.faults.token = "invalid_grant";
    const browser = relyingBrowser(mountRelying(issuer).app);
    const res = await browser.signIn();

    expect({ status: res.status, session: (await browser.get("/notes")).status }).toEqual({ status: 400, session: 302 });
  });

  it.each([
    ["is down", "unavailable"],
    ["refuses the client secret", "invalid_client"],
    ["hangs past timeoutMs", "hang"],
  ] as const)("answers 503 when the auth host %s, logging the failure", async (_label, answer) => {
    const logs = captureLogs();
    const issuer = createFakeIssuer();
    issuer.state.faults.token = answer;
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
      held: issuer.sessions.size,
      admitted: (await browser.get("/notes")).status,
    }).toEqual({ revoked: [first], held: 1, admitted: 200 });
  });
});

describe("the callback route replacing a session", () => {
  it.each([
    ["nothing when the auth host revoked it", undefined, []],
    ["the revocation the auth host failed, still signing in", "unavailable", ["revoke"]],
  ] as const)("logs %s", async (_label, fault, operations) => {
    const logs = captureLogs();
    const issuer = createFakeIssuer();
    const browser = relyingBrowser(mountRelying(issuer, { logger: () => logs.logger }).app);
    await browser.signIn();
    issuer.state.faults.revoke = fault;
    const again = await browser.signIn();
    expect([again.status, logs.records.map((record) => record.data?.["operation"])]).toEqual([303, [...operations]]);
  });
});

describe("the callback route under cacheMs", () => {
  it("stops the replaced session's copied cookie resolving right after the browser signs in again", async () => {
    const { browser, cached, again, replayed, resolvesOfFirst } = await signInAgainUnderCache(undefined);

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
    const { cached, again, replayed, resolvesOfFirst } = await signInAgainUnderCache("unavailable");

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

type PendingEntry = { readonly state: string; readonly verifier: string; readonly next: string };

function pendingOf(browser: ReturnType<typeof relyingBrowser>): readonly PendingEntry[] | undefined {
  const held = browser.jar.get("__Host-auth-signin");
  return held === undefined ? undefined : (JSON.parse(atob(decodeURIComponent(held))) as PendingEntry[]);
}

function stateOf(res: Response): string {
  return authorizeOf(res).searchParams.get("state") ?? "";
}

function callbackPath(state: string, iss = ISSUER): string {
  // A code per state, as the auth host mints one per sign-in: a second callback must not replay a spent one.
  return `/auth/callback?code=c0de-${encodeURIComponent(state)}&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(iss)}`;
}

const FAILED_HEADING = { 400: "Sign-in didn&#39;t finish", 503: "Sign-in is unavailable" } as const;

async function failurePageOf(res: Response) {
  const body = await res.text();
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    cache: res.headers.get("cache-control"),
    title: /<title>([^<]*)<\/title>/.exec(body)?.[1] ?? null,
    heading: /<h1[^>]*>([^<]*)<\/h1>/.exec(body)?.[1] ?? null,
    link: /<a href="([^"]*)"[^>]*>Sign in again<\/a>/.exec(body)?.[1] ?? null,
    script: /<script\b[^>]*>/.exec(body)?.[0] ?? null,
  };
}

// A failure after the callback matched its sign-in links back to that sign-in's next; `signIn` starts one returning to `/`.
const SIGNIN_AGAIN = "/auth/signin";
const SIGNIN_AGAIN_TO_ROOT = "/auth/signin?next=%2F";

function failurePage(status: 400 | 503, link: string = SIGNIN_AGAIN) {
  const heading = FAILED_HEADING[status];
  return { status, type: "text/html; charset=utf-8", cache: "no-store", title: heading, heading, link, script: null };
}

describe("the sign-up route", () => {
  it("sends the browser to /authorize as the sign-in route does, adding prompt=create", async () => {
    const res = await relyingBrowser(mountRelying().app).get("/auth/signup?next=%2Fnotes");
    const target = authorizeOf(res);

    expect({
      status: res.status,
      cache: res.headers.get("cache-control"),
      at: `${target.origin}${target.pathname}`,
      params: [...target.searchParams.keys()],
      prompt: target.searchParams.get("prompt"),
      redirectUri: target.searchParams.get("redirect_uri"),
    }).toEqual({
      status: 302,
      cache: "no-store",
      at: `${ISSUER}/authorize`,
      params: ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "prompt"],
      prompt: "create",
      redirectUri: CALLBACK,
    });
  });

  it("sends prompt from neither the sign-in route nor the step-up", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const prompts = [];
    for (const path of ["/auth/signin", "/auth/step-up"]) prompts.push(authorizeOf(await browser.get(path)).searchParams.get("prompt"));
    expect(prompts).toEqual([null, null]);
  });

  it("lands the sign-up's callback on its next", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const res = await browser.get(callbackPath(stateOf(await browser.get("/auth/signup?next=%2Fnotes"))));
    expect([res.status, res.headers.get("location")]).toEqual([303, "/notes"]);
  });
});

describe("sign-ins started side by side in one browser", () => {
  it("holds each started sign-in, newest first", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const first = stateOf(await browser.get("/auth/signin?next=%2Fa"));
    const second = stateOf(await browser.get("/auth/signup?next=%2Fb"));

    expect(pendingOf(browser)?.map((entry) => [entry.state, entry.next])).toEqual([
      [second, "/b"],
      [first, "/a"],
    ]);
  });

  it("finishes the first sign-in after a second one started, and the second one after it", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const first = stateOf(await browser.get("/auth/signin?next=%2Fa"));
    const second = stateOf(await browser.get("/auth/signin?next=%2Fb"));
    const landedFirst = await browser.get(callbackPath(first));
    const left = pendingOf(browser)?.map((entry) => entry.state);
    const landedSecond = await browser.get(callbackPath(second));

    expect({
      first: [landedFirst.status, landedFirst.headers.get("location")],
      left,
      second: [landedSecond.status, landedSecond.headers.get("location")],
      cleared: /max-age=0/i.test(signinCookieOf(landedSecond) ?? ""),
      session: (await browser.get("/notes")).status,
    }).toEqual({ first: [303, "/a"], left: [second], second: [303, "/b"], cleared: true, session: 200 });
  });

  it("consumes the matched sign-in alone, so a replay of its callback is refused and the other still finishes", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const first = stateOf(await browser.get("/auth/signin"));
    const second = stateOf(await browser.get("/auth/signin"));
    await browser.get(callbackPath(second));
    const replay = await browser.get(callbackPath(second));
    const landed = await browser.get(callbackPath(first));

    expect({ replay: replay.status, landed: landed.status, redeemed: issuer.calls.filter((call) => call.method === "token").length }).toEqual({
      replay: 400,
      landed: 303,
      redeemed: 2,
    });
  });

  it("drops the oldest sign-in once a fourth starts, refusing its callback before spending the code", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app);
    const states = [];
    for (let started = 0; started < 4; started++) states.push(stateOf(await browser.get("/auth/signin")));
    const held = pendingOf(browser)?.map((entry) => entry.state);
    const oldest = await browser.get(callbackPath(states[0] ?? ""));

    expect({ held, oldest: oldest.status, redeemed: issuer.calls.some((call) => call.method === "token") }).toEqual({
      held: [states[3], states[2], states[1]],
      oldest: 400,
      redeemed: false,
    });
  });

  it("leaves every pending sign-in in place on a state none of them sent", async () => {
    const browser = relyingBrowser(mountRelying().app);
    await browser.get("/auth/signin");
    await browser.get("/auth/signin");
    const before = pendingOf(browser);
    const res = await browser.get(callbackPath("s-forged"));

    expect({ status: res.status, cleared: signinCookieOf(res), held: pendingOf(browser) }).toEqual({
      status: 400,
      cleared: undefined,
      held: before,
    });
  });
});

describe("the failure page's Sign in again", () => {
  it.each([
    { label: "another iss", token: undefined, iss: "https://evil.test", status: 400 },
    { label: "a code the auth host refuses", token: "invalid_grant", iss: ISSUER, status: 400 },
    { label: "an auth host that is down", token: "unavailable", iss: ISSUER, status: 503 },
  ] as const)("returns to the matched sign-in's next after $label", async ({ token, iss, status }) => {
    const issuer = createFakeIssuer();
    issuer.state.faults.token = token;
    const browser = relyingBrowser(mountRelying(issuer).app);
    const started = await browser.get("/auth/signin?next=%2Fnotes%3Fpage%3D2");
    const res = await browser.get(callbackPath(stateOf(started), iss));

    expect(await failurePageOf(res)).toEqual(failurePage(status, "/auth/signin?next=%2Fnotes%3Fpage%3D2"));
  });

  it("carries next under the app's returnParam", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { returnParam: "to" }).app);
    const started = await browser.get("/auth/signin?to=%2Fnotes");
    const res = await browser.get(callbackPath(stateOf(started), "https://evil.test"));

    expect((await failurePageOf(res)).link).toBe("/auth/signin?to=%2Fnotes");
  });

  it("sanitizes again a next the sign-in cookie was made to hold, linking the settled path in its place", async () => {
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { settledPath: "/home" }).app);
    const planted = [{ state: "s-planted", verifier: "v".repeat(43), next: "//evil.example/x" }];
    browser.jar.set("__Host-auth-signin", btoa(JSON.stringify(planted)));
    const res = await browser.get(callbackPath("s-planted", "https://evil.test"));

    expect((await failurePageOf(res)).link).toBe("/auth/signin?next=%2Fhome");
  });

  it.each([
    ["no sign-in cookie", (browser: ReturnType<typeof relyingBrowser>, state: string) => (browser.jar.delete("__Host-auth-signin"), state)],
    ["a state no pending sign-in sent", () => "s-forged"],
  ] as const)("links the bare sign-in path for %s, which leaves no next to trust", async (_label, tamper) => {
    const browser = relyingBrowser(mountRelying().app);
    const state = stateOf(await browser.get("/auth/signin?next=%2Fnotes"));
    const res = await browser.get(callbackPath(tamper(browser, state)));

    expect(await failurePageOf(res)).toEqual(failurePage(400));
  });
});

const INTERNAL = "https://notes.internal:8787";

describe("the sign-in routes behind a proxy", () => {
  it.each(["/auth/signin", "/auth/step-up", "/auth/signup"])(
    "sends the public callback from %s, whatever origin the request reached",
    async (path) => {
      const res = await relyingBrowser(mountRelying(createFakeIssuer(), { publicOrigin: APP_ORIGIN }).app, { origin: INTERNAL }).get(path);
      expect([res.status, authorizeOf(res).searchParams.get("redirect_uri")]).toEqual([302, CALLBACK]);
    },
  );

  it("redeems the code with the public callback", async () => {
    const { app, issuer } = mountRelying(createFakeIssuer(), { publicOrigin: APP_ORIGIN });
    const res = await relyingBrowser(app, { origin: INTERNAL }).signIn();
    const redeemed = issuer.calls.filter((call) => call.method === "token").map((call) => call.input.redirectUri);

    expect([res.status, redeemed]).toEqual([303, [CALLBACK]]);
  });

  it("asks a publicOrigin function for the origin on every request, handing it the request's context", async () => {
    const publicOrigin = (c: { readonly request: Request }) => `https://${c.request.headers.get("x-forwarded-host") ?? "none"}`;
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { publicOrigin }).app, { origin: INTERNAL });
    const sent = await Promise.all(
      ["notes.example.test", "notes.example.test:8443"].map(async (host) =>
        authorizeOf(await browser.send("/auth/signin", { headers: { "x-forwarded-host": host } })).searchParams.get("redirect_uri"),
      ),
    );

    expect(sent).toEqual(["https://notes.example.test/auth/callback", "https://notes.example.test:8443/auth/callback"]);
  });

  it("builds the callback on the request's own origin without publicOrigin", async () => {
    const { app, issuer } = mountRelying();
    const browser = relyingBrowser(app, { origin: INTERNAL });
    const started = authorizeOf(await browser.get("/auth/signin")).searchParams.get("redirect_uri");
    await browser.signIn();
    const redeemed = issuer.calls.filter((call) => call.method === "token").map((call) => call.input.redirectUri);

    expect([started, redeemed]).toEqual([`${INTERNAL}/auth/callback`, [`${INTERNAL}/auth/callback`]]);
  });

  it("answers 500 and sends no one to /authorize when a publicOrigin function returns an http origin", async () => {
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { publicOrigin: () => "http://notes.example.test" }).app, {
      origin: INTERNAL,
    }).get("/auth/signin");

    expect([res.status, res.headers.get("location")]).toEqual([500, null]);
  });
});

const REASONS = ["missing-params", "unknown-state", "state-mismatch", "issuer-mismatch", "invalid-grant", "access-denied", "unavailable"];

const FAILED_PAGE = "<!DOCTYPE html><p>failed</p>";

function recordingHook(answer: (failure: AuthRelyingFailure) => Response | undefined | Promise<Response | undefined> = renderFailed) {
  const calls: { readonly path: string; readonly failure: AuthRelyingFailure }[] = [];
  const onFailure: AuthRelyingFailureHook<RelyingEnv> = (c, failure) => {
    calls.push({ path: c.url.pathname, failure });
    return answer(failure);
  };
  return { onFailure, calls };
}

function renderFailed(failure: AuthRelyingFailure): Response {
  return createHtmlResponse("<p>failed</p>", failure.status);
}

type Browser = ReturnType<typeof relyingBrowser>;

async function callbackStarted(browser: Browser, overrides: Record<string, string> = {}): Promise<string> {
  const state = stateOf(await browser.get("/auth/signin"));
  return `/auth/callback?${new URLSearchParams({ code: "c0de", state, iss: ISSUER, ...overrides }).toString()}`;
}

async function served(res: Response) {
  return { status: res.status, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), body: await res.text() };
}

describe("the callback's refusals without onFailure", () => {
  it.each([
    {
      reason: "missing-params",
      token: undefined,
      act: (b: Browser) => b.get(`/auth/callback?state=s&iss=${encodeURIComponent(ISSUER)}`),
      status: 400,
      logged: ["info", "auth relying callback refused", { operation: "callback", reason: "missing-params" }],
    },
    {
      reason: "unknown-state",
      token: undefined,
      act: (b: Browser) => b.get(callbackPath("s-123")),
      status: 400,
      logged: ["info", "auth relying callback refused", { operation: "callback", reason: "unknown-state" }],
    },
    {
      reason: "state-mismatch",
      token: undefined,
      act: (b: Browser) => b.signIn({ state: "s-forged" }),
      status: 400,
      logged: ["info", "auth relying callback refused", { operation: "callback", reason: "state-mismatch" }],
    },
    {
      reason: "issuer-mismatch",
      token: undefined,
      act: (b: Browser) => b.signIn({ iss: "https://evil.test" }),
      status: 400,
      link: SIGNIN_AGAIN_TO_ROOT,
      logged: ["warn", "auth relying callback refused", { operation: "callback", reason: "issuer-mismatch" }],
    },
    {
      reason: "invalid-grant",
      token: "invalid_grant",
      act: (b: Browser) => b.signIn(),
      status: 400,
      link: SIGNIN_AGAIN_TO_ROOT,
      logged: ["info", "auth relying callback refused", { operation: "callback", reason: "invalid-grant" }],
    },
    {
      reason: "unavailable",
      token: "unavailable",
      act: (b: Browser) => b.signIn(),
      status: 503,
      link: SIGNIN_AGAIN_TO_ROOT,
      logged: ["error", "auth relying back channel failure", { operation: "token", reason: "refused", error: "unavailable" }],
    },
  ] as const)("answers $reason with forge's uncached $status failure page, logging it", async (row) => {
    const { token, act, status, logged } = row;
    const logs = captureLogs();
    const issuer = createFakeIssuer();
    issuer.state.faults.token = token;
    const res = await act(relyingBrowser(mountRelying(issuer, { logger: () => logs.logger }).app));

    expect({ page: await failurePageOf(res), logged: logs.records.map((record) => [record.level, record.message, record.data]) }).toEqual({
      page: failurePage(status, "link" in row ? row.link : SIGNIN_AGAIN),
      logged: [logged],
    });
  });
});

describe("a denial returned to the callback", () => {
  const denialPath = (state: string, overrides: Record<string, string> = {}) =>
    `/auth/callback?${new URLSearchParams({ error: "access_denied", state, iss: ISSUER, ...overrides }).toString()}`;

  async function started(onFailure?: AuthRelyingFailureHook<RelyingEnv>) {
    const { app, issuer } = mountRelying(createFakeIssuer(), { returnDenials: true, onFailure });
    const browser = relyingBrowser(app);
    return { browser, issuer, state: stateOf(await browser.get("/auth/signin?next=%2Fnotes")) };
  }

  it("is asked for by every route under returnDenials, and by none without it", async () => {
    const asked = async (returnDenials?: boolean) => {
      const browser = relyingBrowser(mountRelying(createFakeIssuer(), { returnDenials }).app);
      const seen = [];
      for (const path of ["/auth/signin", "/auth/signup", "/auth/step-up"])
        seen.push(authorizeOf(await browser.get(path)).searchParams.get("denial"));
      return seen;
    };
    expect([await asked(true), await asked(false), await asked()]).toEqual([
      ["redirect", "redirect", "redirect"],
      [null, null, null],
      [null, null, null],
    ]);
  });

  it("reaches the hook as 403 access-denied, consuming the sign-in and redeeming nothing", async () => {
    const hook = recordingHook();
    const { browser, issuer, state } = await started(hook.onFailure);
    const first = await browser.get(denialPath(state));
    const replay = await browser.get(denialPath(state));
    expect([first.status, first.headers.get("cache-control"), replay.status, hook.calls.map((call) => call.failure), issuer.calls]).toEqual([
      403,
      "no-store",
      400,
      [
        { status: 403, reason: "access-denied" },
        { status: 400, reason: "unknown-state" },
      ],
      [],
    ]);
  });

  it("is served forge's 403 page without a hook, linking back to the sign-in's next", async () => {
    const { browser, state } = await started();
    const res = await browser.get(denialPath(state));
    const body = await res.text();
    expect([res.status, /<h1[^>]*>([^<]*)<\/h1>/.exec(body)?.[1], /<a href="([^"]*)"[^>]*>Try again<\/a>/.exec(body)?.[1]]).toEqual([
      403,
      "You do not have access",
      "/auth/signin?next=%2Fnotes",
    ]);
  });

  it.each([
    { name: "another state", overrides: { state: "s-forged" }, reason: "state-mismatch" },
    { name: "another iss", overrides: { iss: "https://evil.test" }, reason: "issuer-mismatch" },
    { name: "a code beside it", overrides: { code: "c0de" }, reason: "missing-params" },
    { name: "an error the routes never ask for", overrides: { error: "login_required" }, reason: "missing-params" },
  ] as const)("is not read as a denial with $name", async ({ overrides, reason }) => {
    const hook = recordingHook();
    const { browser, issuer, state } = await started(hook.onFailure);
    const res = await browser.get(denialPath(state, overrides));
    expect([res.status, hook.calls.map((call) => call.failure), issuer.calls]).toEqual([400, [{ status: 400, reason }], []]);
  });

  it("with a forged state leaves the pending sign-in, which then still finishes", async () => {
    const { browser, state } = await started();
    await browser.get(denialPath("s-forged"));
    const landed = await browser.get(callbackPath(state));
    expect([landed.status, landed.headers.get("location")]).toEqual([303, "/notes"]);
  });
});

describe("the callback's onFailure", () => {
  it.each([
    {
      label: "no code",
      token: undefined,
      act: (b: Browser) => b.get(`/auth/callback?state=s&iss=${encodeURIComponent(ISSUER)}`),
      status: 400,
      reason: "missing-params",
    },
    {
      label: "a repeated state",
      token: undefined,
      act: (b: Browser) => b.get(`/auth/callback?code=c0de&state=a&state=b&iss=${encodeURIComponent(ISSUER)}`),
      status: 400,
      reason: "missing-params",
    },
    { label: "no sign-in started", token: undefined, act: (b: Browser) => b.get(callbackPath("s-123")), status: 400, reason: "unknown-state" },
    {
      label: "a malformed sign-in cookie",
      token: undefined,
      act: (b: Browser) => (b.jar.set("__Host-auth-signin", "%%%"), b.get(callbackPath("s-123"))),
      status: 400,
      reason: "unknown-state",
    },
    { label: "another state", token: undefined, act: (b: Browser) => b.signIn({ state: "s-forged" }), status: 400, reason: "state-mismatch" },
    { label: "another iss", token: undefined, act: (b: Browser) => b.signIn({ iss: "https://evil.test" }), status: 400, reason: "issuer-mismatch" },
    { label: "a code the auth host refuses", token: "invalid_grant", act: (b: Browser) => b.signIn(), status: 400, reason: "invalid-grant" },
    { label: "an auth host that is down", token: "unavailable", act: (b: Browser) => b.signIn(), status: 503, reason: "unavailable" },
    {
      label: "an auth host refusing the client secret",
      token: "invalid_client",
      act: (b: Browser) => b.signIn(),
      status: 503,
      reason: "unavailable",
    },
    { label: "an auth host hanging past timeoutMs", token: "hang", act: (b: Browser) => b.signIn(), status: 503, reason: "unavailable" },
  ] as const)(
    "hands the hook $status $reason for $label, and serves its page with that status, uncached",
    async ({ token, act, status, reason }) => {
      const hook = recordingHook();
      const issuer = createFakeIssuer();
      issuer.state.faults.token = token;
      const res = await act(relyingBrowser(mountRelying(issuer, { onFailure: hook.onFailure, timeoutMs: 100 }).app));

      expect({ calls: hook.calls, ...(await served(res)) }).toEqual({
        calls: [{ path: "/auth/callback", failure: { status, reason } }],
        status,
        type: "text/html; charset=utf-8",
        cache: "no-store",
        body: FAILED_PAGE,
      });
    },
  );

  it.each([
    { label: "another iss", token: undefined, overrides: { iss: "https://evil.test" }, status: 400, reason: "issuer-mismatch" },
    { label: "a code the auth host refuses", token: "invalid_grant", overrides: {}, status: 400, reason: "invalid-grant" },
    { label: "an auth host that is down", token: "unavailable", overrides: {}, status: 503, reason: "unavailable" },
  ] as const)(
    "clears the sign-in before the hook for $label, so a replay reaches it as unknown-state",
    async ({ token, overrides, status, reason }) => {
      const hook = recordingHook();
      const issuer = createFakeIssuer();
      issuer.state.faults.token = token;
      const browser = relyingBrowser(mountRelying(issuer, { onFailure: hook.onFailure }).app);
      const path = await callbackStarted(browser, overrides);
      const first = await browser.get(path);
      const replay = await browser.get(path);

      expect({
        cleared: /max-age=0/i.test(signinCookieOf(first) ?? ""),
        replay: replay.status,
        reasons: hook.calls.map((call) => call.failure),
      }).toEqual({
        cleared: true,
        replay: 400,
        reasons: [
          { status, reason },
          { status: 400, reason: "unknown-state" },
        ],
      });
    },
  );

  it("keeps the sign-in on state-mismatch, so the real callback still signs in", async () => {
    const hook = recordingHook();
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app);
    const real = await callbackStarted(browser);
    const forged = await browser.get(callbackPath("s-forged"));
    const landed = await browser.get(real);

    expect({
      forged: forged.status,
      cleared: signinCookieOf(forged),
      landed: [landed.status, landed.headers.get("location")],
      session: (await browser.get("/notes")).status,
      reasons: hook.calls.map((call) => call.failure.reason),
    }).toEqual({ forged: 400, cleared: undefined, landed: [303, "/"], session: 200, reasons: ["state-mismatch"] });
  });

  it.each([
    ["400", undefined, { iss: "https://evil.test" }, { status: 400, reason: "issuer-mismatch" }],
    ["503", "unavailable", {}, { status: 503, reason: "unavailable" }],
  ] as const)("serves forge's %s failure page, uncached, when the hook declines with undefined", async (_label, token, overrides, failure) => {
    const hook = recordingHook(() => undefined);
    const issuer = createFakeIssuer();
    issuer.state.faults.token = token;
    const res = await relyingBrowser(mountRelying(issuer, { onFailure: hook.onFailure }).app).signIn(overrides);

    expect({ failures: hook.calls.map((call) => call.failure), page: await failurePageOf(res) }).toEqual({
      failures: [failure],
      page: failurePage(failure.status, SIGNIN_AGAIN_TO_ROOT),
    });
  });

  it("writes no reason into the body or any header without a hook", async () => {
    const answers: Response[] = [];
    for (const token of ["invalid_grant", "unavailable"] as const) {
      const issuer = createFakeIssuer();
      issuer.state.faults.token = token;
      answers.push(await relyingBrowser(mountRelying(issuer).app).signIn());
    }
    const browser = relyingBrowser(mountRelying().app);
    answers.push(await browser.get(`/auth/callback?state=s&iss=${encodeURIComponent(ISSUER)}`));
    answers.push(await browser.get(callbackPath("s-123")));
    answers.push(await browser.signIn({ state: "s-forged" }));
    answers.push(await browser.signIn({ iss: "https://evil.test" }));
    // The body is the one fixed page for its status whatever the reason, so only the headers can carry one.
    const leaked = await Promise.all(
      answers.map(async (res) => {
        const said = [...res.headers].map(([, value]) => value).join("\n");
        return [await failurePageOf(res), REASONS.filter((reason) => said.includes(reason))];
      }),
    );

    expect(leaked).toEqual([
      [failurePage(400, SIGNIN_AGAIN_TO_ROOT), []],
      [failurePage(503, SIGNIN_AGAIN_TO_ROOT), []],
      [failurePage(400), []],
      [failurePage(400), []],
      [failurePage(400), []],
      [failurePage(400, SIGNIN_AGAIN_TO_ROOT), []],
    ]);
  });

  it("serves a hook's 200 with forge's 400, keeping its body and headers", async () => {
    const hook = recordingHook(() => createHtmlResponse("<p>fine</p>", 200, { "x-app": "shell" }));
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app).get(callbackPath("s-123"));

    expect({ ...(await served(res)), app: res.headers.get("x-app") }).toEqual({
      status: 400,
      type: "text/html; charset=utf-8",
      cache: "no-store",
      body: "<!DOCTYPE html><p>fine</p>",
      app: "shell",
    });
  });

  it("serves a hook's redirect, whose headers are immutable, as an uncached 400", async () => {
    const hook = recordingHook(() => Response.redirect(`${APP_ORIGIN}/elsewhere`, 302));
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app).get(callbackPath("s-123"));

    expect([res.status, res.headers.get("cache-control")]).toEqual([400, "no-store"]);
  });

  it("serves a hook's 503 for invalid-grant with forge's 400", async () => {
    const hook = recordingHook(() => createHtmlResponse("<p>failed</p>", 503));
    const issuer = createFakeIssuer();
    issuer.state.faults.token = "invalid_grant";
    const res = await relyingBrowser(mountRelying(issuer, { onFailure: hook.onFailure }).app).signIn();

    expect([res.status, hook.calls.map((call) => call.failure)]).toEqual([400, [{ status: 400, reason: "invalid-grant" }]]);
  });

  it("serves a hook's cache-control: public as no-store", async () => {
    const hook = recordingHook((failure) => createHtmlResponse("<p>failed</p>", failure.status, { "cache-control": "public, max-age=3600" }));
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app).get(callbackPath("s-123"));

    expect([res.status, res.headers.get("cache-control")]).toEqual([400, "no-store"]);
  });

  it("awaits an async hook", async () => {
    const hook = recordingHook(async (failure) => (await Promise.resolve(), renderFailed(failure)));
    const res = await relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app).get(callbackPath("s-123"));

    expect(await served(res)).toEqual({ status: 400, type: "text/html; charset=utf-8", cache: "no-store", body: FAILED_PAGE });
  });

  it("never calls the hook on a callback that signs in", async () => {
    const hook = recordingHook();
    const browser = relyingBrowser(mountRelying(createFakeIssuer(), { onFailure: hook.onFailure }).app);
    const res = await browser.signIn();

    expect([res.status, hook.calls]).toEqual([303, []]);
  });

  it("logs the same failures with a hook as without one", async () => {
    const run = async (onFailure: AuthRelyingFailureHook<RelyingEnv> | undefined) => {
      const logs = captureLogs();
      const issuer = createFakeIssuer();
      const browser = relyingBrowser(mountRelying(issuer, { onFailure, logger: () => logs.logger }).app);
      await browser.signIn({ iss: "https://evil.test" });
      await browser.signIn({ state: "s-forged" });
      issuer.state.faults.token = "invalid_grant";
      await browser.signIn();
      issuer.state.faults.token = "unavailable";
      await browser.signIn();
      return logs.records.map((record) => [record.level, record.message, record.data]);
    };

    const logged = [
      ["warn", "auth relying callback refused", { operation: "callback", reason: "issuer-mismatch" }],
      ["info", "auth relying callback refused", { operation: "callback", reason: "state-mismatch" }],
      ["info", "auth relying callback refused", { operation: "callback", reason: "invalid-grant" }],
      ["error", "auth relying back channel failure", { operation: "token", reason: "refused", error: "unavailable" }],
    ];

    expect([await run(recordingHook().onFailure), await run(undefined)]).toEqual([logged, logged]);
  });
});

describe("the theme the app's page carries to /authorize", () => {
  it.each([
    ["/auth/signin", "dark"],
    ["/auth/step-up", "light"],
    ["/auth/signup", "system"],
  ] as const)("forwards %s?theme=%s onto /authorize, last, and keeps it out of the sign-in cookie", async (path, theme) => {
    const browser = relyingBrowser(mountRelying().app);
    const target = authorizeOf(await browser.get(`${path}?next=%2Fnotes&theme=${theme}`));

    expect({
      theme: target.searchParams.get("theme"),
      last: [...target.searchParams.keys()].at(-1),
      pending: Object.keys(pendingOf(browser)?.[0] ?? {}).sort(),
    }).toEqual({ theme, last: "theme", pending: ["next", "state", "verifier"] });
  });

  it("returns to next alone once the callback lands, the theme having gone no further than /authorize", async () => {
    const browser = relyingBrowser(mountRelying().app);
    const started = await browser.get("/auth/signin?next=%2Fnotes&theme=dark");
    const res = await browser.get(callbackPath(stateOf(started)));
    expect(res.headers.get("location")).toBe("/notes");
  });

  it.each(["sepia", "", "Dark", "dark%20"])("forwards no theme for theme=%p, which names no preference", async (theme) => {
    const target = authorizeOf(await relyingBrowser(mountRelying().app).get(`/auth/signin?theme=${theme}`));
    expect(target.searchParams.has("theme")).toBe(false);
  });

  it("forwards no theme when the page sent none", async () => {
    const target = authorizeOf(await relyingBrowser(mountRelying().app).get("/auth/signin?next=%2Fnotes"));
    expect(target.searchParams.has("theme")).toBe(false);
  });
});
