import { describe, expect, it } from "bun:test";

import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { sha256 } from "../../crypto/primitives/digest";
import { err, ok } from "../../result/result";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { captureLogs } from "../../testing/logs";
import { mapHandler } from "../../testing/route";
import type { AuthBackChannelResult, AuthBackChannelSession, AuthBackChannelSessionInput } from "../clients/types";
import { AUTH_SESSION_MAX_MS } from "../config";
import { requireAuth } from "../web/guards";
import { AUTH_SESSION_TOKEN_KEY, authCtx } from "../web/identity";
import { fakeSessionCookie } from "../web/web.fixture";
import { authGrantCtx, createAuthRelyingServices } from "./services";
import type { AuthBackChannelBinding, AuthRelyingOptions } from "./types";

const ISSUER = "https://auth.example.test";
const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";
const fixedClientSecret = base64urlEncode(new Uint8Array(32).fill(9));
const TOKEN = "t".repeat(43);
const AT = 1_765_000_000_000;

function sessionAnswer(role = "member"): AuthBackChannelSession {
  return {
    user: { id: "u1", email: "ada@example.com" },
    role,
    session: { id: "s1", signedInAt: AT, expiresAt: AT + AUTH_SESSION_MAX_MS, lastSeenAt: AT, stepUpAt: AT, stepUpKind: "passkey", device: null },
    clientSession: { id: "c1", signedInAt: AT, lastSeenAt: AT },
  };
}

function createFakeBinding(answer: () => unknown): AuthBackChannelBinding & { readonly sent: AuthBackChannelSessionInput[] } {
  const sent: AuthBackChannelSessionInput[] = [];
  const unused = () => Promise.reject(new Error("not called"));
  return {
    sent,
    resolve: async (input) => {
      sent.push(input);
      return answer() as AuthBackChannelResult<AuthBackChannelSession | null>;
    },
    token: unused,
    revoke: unused,
    deletions: unused,
    userExists: unused,
  };
}

function relyingOptions(binding: AuthBackChannelBinding, overrides: Partial<AuthRelyingOptions> = {}): AuthRelyingOptions {
  return { issuer: ISSUER, binding: () => binding, clientId: CLIENT_ID, clientSecret: () => fixedClientSecret, ...overrides };
}

function relyingApp(options: AuthRelyingOptions, clock: { now: number } = { now: AT }, services = createAuthRelyingServices(options)): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", (context, next) => {
    sessionCtx.get(context).set(AUTH_SESSION_TOKEN_KEY, TOKEN);
    return next();
  });
  app.use("*", requireAuth({ services, factors: services.factors, signinPath: "/auth/signin", stepUpPath: "/auth/verify", now: () => clock.now }));
  mapHandler(app, "GET", "/notes", (context) => Response.json({ identity: authCtx.get(context), grant: authGrantCtx.get(context) }));
  return app;
}

describe("createAuthRelyingServices — requireAuth over the back channel", () => {
  it("admits a session the auth host resolves, carrying its identity and the grant's role", async () => {
    const binding = createFakeBinding(() => ok(sessionAnswer()));
    const res = await relyingApp(relyingOptions(binding)).request("/notes");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      identity: { userId: "u1", email: "ada@example.com", isAdmin: false, sessionId: "s1", stepUpAt: AT, stepUpKind: "passkey" },
      grant: { role: "member" },
    });
  });

  it("asks the auth host by the token's hash, carrying the client's id and secret", async () => {
    const binding = createFakeBinding(() => ok(sessionAnswer()));
    await relyingApp(relyingOptions(binding)).request("/notes");

    expect(binding.sent).toEqual([{ clientId: CLIENT_ID, clientSecret: fixedClientSecret, tokenHash: await sha256(TOKEN) }]);
  });

  it("makes a user whose grant carries the role `admin` the app's administrator", async () => {
    const binding = createFakeBinding(() => ok(sessionAnswer("admin")));
    const res = await relyingApp(relyingOptions(binding)).request("/notes");

    expect(await res.json()).toMatchObject({ identity: { isAdmin: true }, grant: { role: "admin" } });
  });

  it("sends a session revoked on the auth host to sign in on the next request when cacheMs is 0", async () => {
    let revoked = false;
    const binding = createFakeBinding(() => ok(revoked ? null : sessionAnswer()));
    const app = relyingApp(relyingOptions(binding, { cacheMs: 0 }));

    const first = await app.request("/notes");
    revoked = true;
    const second = await app.request("/notes");

    expect({ first: first.status, second: second.status, location: second.headers.get("location"), asked: binding.sent.length }).toEqual({
      first: 200,
      second: 302,
      location: "/auth/signin?next=%2Fnotes",
      asked: 2,
    });
  });

  it("asks the auth host on every request when no cacheMs is given, even within one millisecond", async () => {
    const binding = createFakeBinding(() => ok(sessionAnswer()));
    const app = relyingApp(relyingOptions(binding));
    await app.request("/notes");
    await app.request("/notes");
    expect(binding.sent).toHaveLength(2);
  });

  it("reuses a resolved session for cacheMs, then asks the auth host again", async () => {
    let revoked = false;
    const binding = createFakeBinding(() => ok(revoked ? null : sessionAnswer()));
    const clock = { now: AT };
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), clock);

    const statuses = [(await app.request("/notes")).status];
    revoked = true;
    clock.now = AT + 9_999;
    statuses.push((await app.request("/notes")).status);
    clock.now = AT + 10_000;
    statuses.push((await app.request("/notes")).status);

    expect({ statuses, asked: binding.sent.length }).toEqual({ statuses: [200, 200, 302], asked: 2 });
  });

  it("reuses a resolved session no later than the parent session's own expiry, asking the auth host again from that instant", async () => {
    const expiresAt = AT + 5_000;
    const binding = createFakeBinding(() => ok({ ...sessionAnswer(), session: { ...sessionAnswer().session, expiresAt } }));
    const clock = { now: AT };
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), clock);

    await app.request("/notes");
    clock.now = expiresAt - 1;
    await app.request("/notes");
    const cachedUntilExpiry = binding.sent.length;
    clock.now = expiresAt;
    await app.request("/notes");

    expect([cachedUntilExpiry, binding.sent.length]).toEqual([1, 2]);
  });

  it("answers 503, never anonymous, when the binding throws, logging the failure by its kind", async () => {
    const logs = captureLogs();
    const binding = createFakeBinding(() => {
      throw new TypeError("binding down");
    });
    const res = await relyingApp(relyingOptions(binding, { logger: () => logs.logger })).request("/notes");

    expect({ status: res.status, location: res.headers.get("location") }).toEqual({ status: 503, location: null });
    expect(logs.records.map((record) => ({ message: record.message, reason: record.data?.["reason"], thrown: record.data?.["thrown"] }))).toEqual([
      { message: "auth relying back channel failure", reason: "unreachable", thrown: { type: "TypeError" } },
    ]);
  });

  it.each([
    ["an outage on the auth host", () => err("unavailable")],
    ["a server error on the auth host", () => err("server_error")],
    ["a refused client secret", () => err("invalid_client")],
    ["an error code this app does not know", () => err("not_found")],
    ["a result whose data is not a session", () => ok({ user: "u1" })],
    ["an answer that is not a result", () => "<html>"],
  ])("answers 503 for %s", async (_label, answer) => {
    const res = await relyingApp(relyingOptions(createFakeBinding(answer), { logger: () => captureLogs().logger })).request("/notes");

    expect(res.status).toBe(503);
  });

  it("answers 503 when the auth host hangs past timeoutMs, as when it fails", async () => {
    const logs = captureLogs();
    const binding = createFakeBinding(() => new Promise(() => {}));
    const res = await relyingApp(relyingOptions(binding, { timeoutMs: 100, logger: () => logs.logger })).request("/notes");

    expect({ status: res.status, reasons: logs.records.map((record) => record.data?.["reason"]) }).toEqual({ status: 503, reasons: ["timeout"] });
  });

  it("never serves a cached session past cacheMs when the auth host then fails", async () => {
    let down = false;
    const binding = createFakeBinding(() => (down ? err("unavailable") : ok(sessionAnswer())));
    const clock = { now: AT };
    const app = relyingApp(relyingOptions(binding, { cacheMs: 5_000, logger: () => captureLogs().logger }), clock);

    await app.request("/notes");
    down = true;
    clock.now = AT + 5_000;

    expect((await app.request("/notes")).status).toBe(503);
  });
});

describe("createAuthRelyingServices — the session cache's bound", () => {
  it("holds at most 1 000 sessions, dropping the oldest to make room for the next", async () => {
    const binding = createFakeBinding(() => ok(sessionAnswer()));
    const services = createAuthRelyingServices(relyingOptions(binding, { cacheMs: 10_000 }));
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", (context, next) => {
      sessionCtx.get(context).set(AUTH_SESSION_TOKEN_KEY, context.request.headers.get("x-token") ?? TOKEN);
      return next();
    });
    app.use("*", requireAuth({ services, factors: services.factors, signinPath: "/auth/signin", stepUpPath: "/auth/verify", now: () => AT }));
    mapHandler(app, "GET", "/notes", () => new Response("ok"));
    const visit = (index: number) => app.request("/notes", { headers: { "x-token": `${index}`.padStart(43, "t") } });

    for (let index = 0; index <= 1_000; index++) await visit(index);
    const filled = binding.sent.length;
    for (let index = 1; index <= 1_000; index++) await visit(index);
    const restKept = binding.sent.length;
    await visit(0);

    expect({ filled, restKept, oldestAskedAgain: binding.sent.length }).toEqual({ filled: 1_001, restKept: 1_001, oldestAskedAgain: 1_002 });
  });
});

describe("createAuthRelyingServices — evictSession", () => {
  it("stops reusing an evicted session inside cacheMs, asking the auth host again", async () => {
    let revoked = false;
    const binding = createFakeBinding(() => ok(revoked ? null : sessionAnswer()));
    const services = createAuthRelyingServices(relyingOptions(binding, { cacheMs: 10_000 }));
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), { now: AT }, services);

    const first = await app.request("/notes");
    revoked = true;
    services.evictSession(await sha256(TOKEN));
    const second = await app.request("/notes");

    expect({ first: first.status, second: second.status, location: second.headers.get("location"), asked: binding.sent.length }).toEqual({
      first: 200,
      second: 302,
      location: "/auth/signin?next=%2Fnotes",
      asked: 2,
    });
  });

  it("leaves another session's cached entry alone, and evicts a hash nothing is cached under without throwing", async () => {
    let revoked = false;
    const binding = createFakeBinding(() => ok(revoked ? null : sessionAnswer()));
    const services = createAuthRelyingServices(relyingOptions(binding, { cacheMs: 10_000 }));
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), { now: AT }, services);

    await app.request("/notes");
    revoked = true;
    services.evictSession(await sha256("x".repeat(43)));

    expect({ second: (await app.request("/notes")).status, asked: binding.sent.length }).toEqual({ second: 200, asked: 1 });
  });

  it("keeps a resolve that was in flight across the eviction from re-caching the revoked session", async () => {
    let revoked = false;
    let release = (): void => {};
    let gate: Promise<void> | null = new Promise((open) => {
      release = open;
    });
    const binding = createFakeBinding(async () => {
      const answer = revoked ? null : sessionAnswer();
      if (gate !== null) await gate;
      return ok(answer);
    });
    const services = createAuthRelyingServices(relyingOptions(binding, { cacheMs: 10_000 }));
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), { now: AT }, services);

    const inFlight = app.request("/notes");
    while (binding.sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    revoked = true;
    services.evictSession(await sha256(TOKEN));
    release();
    const first = await inFlight;
    gate = null;
    const after = await app.request("/notes");

    expect({ first: first.status, after: after.status, asked: binding.sent.length }).toEqual({ first: 200, after: 302, asked: 2 });
  });

  it("keeps every resolve in flight across the eviction from re-caching the revoked session, not the last one alone", async () => {
    const releases: (() => void)[] = [];
    let revoked = false;
    const binding = createFakeBinding(async () => {
      if (revoked) return ok(null);
      await new Promise<void>((open) => void releases.push(open));
      return ok(sessionAnswer());
    });
    const services = createAuthRelyingServices(relyingOptions(binding, { cacheMs: 10_000 }));
    const app = relyingApp(relyingOptions(binding, { cacheMs: 10_000 }), { now: AT }, services);

    const inFlight = [app.request("/notes"), app.request("/notes")];
    while (releases.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    revoked = true;
    services.evictSession(await sha256(TOKEN));
    for (const release of releases) release();
    const during = (await Promise.all(inFlight)).map((res) => res.status);

    expect({ during, after: (await app.request("/notes")).status }).toEqual({ during: [200, 200], after: 302 });
  });

  it("evicts only its own instance's cache, so another isolate serves the session until its entry lapses", async () => {
    let revoked = false;
    const binding = createFakeBinding(() => ok(revoked ? null : sessionAnswer()));
    const options = relyingOptions(binding, { cacheMs: 10_000 });
    const [servicesA, servicesB] = [createAuthRelyingServices(options), createAuthRelyingServices(options)];
    const [appA, appB] = [relyingApp(options, { now: AT }, servicesA), relyingApp(options, { now: AT }, servicesB)];

    await appA.request("/notes");
    await appB.request("/notes");
    revoked = true;
    servicesB.evictSession(await sha256(TOKEN));
    const a = await appA.request("/notes");
    const askedAfterA = binding.sent.length;
    const b = await appB.request("/notes");

    expect({ a: a.status, askedAfterA, b: b.status, asked: binding.sent.length }).toEqual({ a: 200, askedAfterA: 2, b: 302, asked: 3 });
  });
});

describe("createAuthRelyingServices — construction", () => {
  const binding = createFakeBinding(() => ok(sessionAnswer()));

  it("holds the session cookie to the longest a parent session can live, and owes no factor", async () => {
    const services = createAuthRelyingServices(relyingOptions(binding));
    const factors = await services.factors(undefined as never);

    expect({ lifetime: services.absoluteLifetimeMs, owed: await factors.resolve("u1") }).toEqual({
      lifetime: AUTH_SESSION_MAX_MS,
      owed: { ok: true, data: { status: "satisfied" } },
    });
  });

  it("accepts a cacheMs of 30 000 and refuses one above it", () => {
    expect(() => createAuthRelyingServices(relyingOptions(binding, { cacheMs: 30_000 }))).not.toThrow();
    expect(() => createAuthRelyingServices(relyingOptions(binding, { cacheMs: 30_001 }))).toThrow(
      /cacheMs is 30001, above the 30000-millisecond ceiling/,
    );
  });

  it.each([
    ["a negative cacheMs", { cacheMs: -1 }, /cacheMs is -1/],
    ["a timeoutMs above its ceiling", { timeoutMs: 10_001 }, /timeoutMs is 10001, above the 10000-millisecond ceiling/],
    ["a client slug in place of its UUID", { clientId: "notes" }, /`clientId` must be/],
  ])("refuses %s", (_label, overrides, message) => {
    expect(() => createAuthRelyingServices(relyingOptions(binding, overrides))).toThrow(message);
  });

  it.each([
    ["an http issuer", "http://auth.example.test"],
    ["an issuer with a trailing slash", "https://auth.example.test/"],
    ["an issuer with a path", "https://auth.example.test/auth"],
    ["a bare host", "auth.example.test"],
    ["a wildcard issuer", "https://*.example.com"],
  ])("refuses %s", (_label, issuer) => {
    expect(() => createAuthRelyingServices(relyingOptions(binding, { issuer }))).toThrow(
      new Error(
        "createAuthRelyingServices: `issuer` must be the auth host's https origin, such as \"https://auth.example.com\", with no path or trailing slash — a callback's `iss` is compared to it character for character.",
      ),
    );
  });

  it("exposes the issuer it was built for", () => {
    expect(createAuthRelyingServices(relyingOptions(binding)).issuer).toBe(ISSUER);
  });

  it("exposes the binding, client id and secret it was built over as client", async () => {
    const { client } = createAuthRelyingServices(relyingOptions(binding));

    expect([client.clientId, client.binding(undefined as never), await client.clientSecret(undefined as never)]).toEqual([
      CLIENT_ID,
      binding,
      fixedClientSecret,
    ]);
  });

  it("throws naming the binding when the app holds none, a deployment defect rather than an outage", async () => {
    const services = createAuthRelyingServices(relyingOptions(binding, { binding: () => undefined as never }));

    await expect(Promise.resolve().then(() => services.sessions(undefined as never))).rejects.toThrow(/`binding` returned no service binding/);
  });
});
