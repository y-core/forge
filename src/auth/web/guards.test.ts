import { describe, expect, it, spyOn } from "bun:test";

import { RequestContext } from "@remix-run/fetch-router";
import { get, post, Route, route } from "@remix-run/fetch-router/routes";
import type { RouteMap } from "@remix-run/fetch-router/routes";
import { createSession } from "@remix-run/session";
import { createCookieSessionStorage } from "@remix-run/session/cookie-storage";

import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import type { MiddlewareContribution } from "../../app/types";
import { refuseHookCtx } from "../../context/refusal";
import { matchedRoutePattern } from "../../context/route-pattern";
import type { AppContext, Refusal, RefuseHook } from "../../context/types";
import { getAppContext } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import type { KeyRing } from "../../crypto/keyring/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { requestLog } from "../../logging/request-logger";
import { ok } from "../../result/result";
import { deriveRouteKeySuffix } from "../../security/rate-limit";
import { createRefusalAnswer } from "../../security/refusal";
import { requestIdCtx } from "../../security/request-id";
import type { RateLimit, RateLimitOptions } from "../../security/types";
import { createAnonymousSession } from "../../session/anonymous";
import { createSignedCookie } from "../../session/cookie";
import { sessionCtx, createSessionMiddleware } from "../../session/session";
import { createD1Client } from "../../storage/db/client";
import { createFakeAuthD1 } from "../../testing/auth-fakes";
import { createTestContext, nullLogger } from "../../testing/context";
import { captureLogs } from "../../testing/logs";
import { mapHandler } from "../../testing/route";
import { AUTH_FRESH_STEP_UP_MS, AUTH_SESSION_IDLE_MS, AUTH_SESSION_MAX_MS, AUTH_STEP_UP_MAX_MS } from "../config";
import { AuthStoreError } from "../errors";
import { createSharedFactorRegistry } from "../factors/registry";
import type { AuthFactorRegistry, AuthFactorResolution } from "../factors/types";
import { importAuthKeyRing } from "../keys/ring";
import { squashSql } from "../stores/events.fixture";
import { createFactorStore } from "../stores/factors";
import { createAuthSessionStore } from "../stores/sessions";
import { formatAccessToken } from "../tokens/codec";
import { createAccessTokenService } from "../tokens/service";
import type { AccessTokenStore, AuthAccessToken, AuthFactorKind, AuthSessionRecord, AuthSessionStore, AuthUser } from "../types";
import {
  accessTokenCtx,
  approvalCode,
  approvalCodeMatches,
  authFreshStepUpWindow,
  authStepUpOwed,
  createAuthGuards,
  requireAdmin,
  requireApproval,
  requireAuth,
  requireBearer,
  requireEnrollment,
  requireFreshStepUp,
  requirePendingEnrollment,
  resolveAuth,
  signApprovalCode,
  stepUpHolds,
} from "./guards";
import {
  APPROVAL_CODE_SESSION_KEY,
  APPROVAL_SESSION_KEY,
  authCtx,
  AUTH_SESSION_TOKEN_KEY,
  clearAuthSession,
  establishAuthSession,
  markApproval,
  markAuthStepUp,
  NO_SESSION,
} from "./identity";
import { listAuthEnrollmentPaths, createAuthPaths } from "./paths";
import { defineAccountRoutes, defineAdminRoutes, AUTH_ROUTE_GROUPS, defineAuthRoutes } from "./routes";
import { createAuthRequestServices } from "./services";
import type {
  AuthGuardChainOptions,
  AuthGuardServices,
  AuthIdentity,
  AuthMedium,
  AuthRequestServicesResolver,
  AuthRouteGroup,
  AuthRouteMaps,
} from "./types";
import {
  approvedSession,
  FAKE_APPROVAL_CODE,
  FAKE_RATE_LIMITS,
  FAKE_UNLIMITED_GROUPS,
  createFakeApproval,
  createFakeAuthServicesResolver,
  createFakeAuthSessionStore,
  createFakeFactorRegistry,
  createFakeFactorStore,
  fakeLimiterContribution,
  fakeSessionCookie,
  fakeWebRing,
} from "./web.fixture";

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const flatAccountMap = route("/account", { passkeys: get("/passkeys") });
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

function createFakeAuthUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: "u1",
    email: "ada@example.com",
    emailKey: "ada@example.com",
    emailVerifiedAt: 1,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

const guardSessionRows = new Map<string, AuthSessionRecord & { readonly userId: string }>();

const guardSeeder = createFakeAuthSessionStore([], guardSessionRows);

function createFakeSessions(users: readonly AuthUser[]): Pick<AuthSessionStore, "resolve"> {
  return createFakeAuthSessionStore(users, guardSessionRows);
}

const unavailableSessions: Pick<AuthSessionStore, "resolve"> = { resolve: async () => ({ ok: false, error: new Error("db down") as never }) };

type FakeRegistry = Pick<AuthFactorRegistry, "resolve">;

function createFakeFactors(resolution: AuthFactorResolution): FakeRegistry {
  return { resolve: async () => ok(resolution) };
}

const unavailableFactors: FakeRegistry = { resolve: async () => ({ ok: false, error: new Error("kv down") as never }) };

function recordingFactors(resolution: AuthFactorResolution): FakeRegistry & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    resolve: async (userId) => {
      calls.push(userId);
      return ok(resolution);
    },
  };
}

function servicesOver(sessions: Pick<AuthSessionStore, "resolve">): AuthRequestServicesResolver {
  return createFakeAuthServicesResolver({
    sessions: { ...createFakeAuthSessionStore([]), resolve: (tokenHash, at) => sessions.resolve(tokenHash, at) },
  });
}

function perRequest<T>(value: T): () => T {
  return () => value;
}

const satisfied = perRequest(createFakeFactors({ status: "satisfied" }));

const stepUpOwed = perRequest(createFakeFactors({ status: "step-up-required", kinds: ["totp-app"] }));

const enrollment = {
  enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
  stepUpPath: paths.auth.verify.show(),
  settledPath: paths.account.passkeys(),
};

function guardOptions(sessions: Pick<AuthSessionStore, "resolve">, factors: () => FakeRegistry = satisfied) {
  return { services: servicesOver(sessions), signinPath: paths.auth.signin(), factors, stepUpPath: paths.auth.verify.show() };
}

interface SessionSeed {
  readonly userId?: string;
  readonly signedInAt?: number;
  readonly stepUpAt?: number;
  readonly stepUpKind?: AuthFactorKind;
}

function guardedApp(guards: readonly Parameters<Forge["use"]>[1][], seed: SessionSeed = {}): Forge {
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", async (context, next) => {
    const session = sessionCtx.get(context);
    if (seed.userId !== undefined) {
      const signedInAt = seed.signedInAt ?? Date.now();
      await establishAuthSession(session, guardSeeder, seed.userId, signedInAt, signedInAt, { kind: "email-otp" });
      if (seed.stepUpAt !== undefined) await markAuthStepUp(session, guardSeeder, seed.stepUpAt, seed.stepUpAt, seed.stepUpKind ?? "email-otp");
    }
    return next();
  });
  for (const guard of guards) app.use("*", guard);
  mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));
  mapHandler(app, "POST", "/account/passkeys", () => new Response("enrolled"));
  mapHandler(app, "POST", "/auth/enroll/passkey/register/finish", () => new Response("finished"));
  mapHandler(app, "GET", "/admin/users", () => new Response("users"));
  mapHandler(app, "GET", "/auth/enroll/passkey", () => new Response("enroll"));
  return app;
}

function publishRefuseHook(hook: RefuseHook): Parameters<Forge["use"]>[1] {
  return (context, next) => {
    refuseHookCtx.set(context, hook);
    return next();
  };
}

const locationOf = (res: Response) => ({ status: res.status, location: res.headers.get("location") });

const hxAnswerOf = (res: Response) => ({ ...locationOf(res), redirect: res.headers.get("hx-redirect") });

const bodyOf = async (res: Response) => ({ status: res.status, body: await res.text() });

const UNAVAILABLE = { status: 503, body: "Service Unavailable" };

const AUTH_OUTAGE: Refusal = { guard: "auth", status: 503, reason: "unavailable" };

const JSON_OUTAGE = { status: 503, type: "application/json; charset=utf-8", body: '{"error":"Service Unavailable"}' };

const typedBodyOf = async (res: Response) => ({ status: res.status, type: res.headers.get("content-type"), body: await res.text() });

function recordingOutagePage(answer: "page" | "decline" = "page") {
  const refusals: Refusal[] = [];
  const hook: RefuseHook = (c, refusal) => {
    refusals.push(refusal);
    if (answer === "decline") return undefined;
    return new Response(`outage page for ${c.url.pathname}`, { status: refusal.status, headers: { "content-type": "text/html" } });
  };
  return { refusals, hook };
}

const OUTAGE_PAGE = { status: 503, type: "text/html", body: "outage page for /account/passkeys" };

function logInto(capture: ReturnType<typeof captureLogs>): Parameters<Forge["use"]>[1] {
  return (context, next) => {
    requestLog.set(context, capture.logger);
    requestIdCtx.set(context, "req-auth-1");
    return next();
  };
}

async function sessionOf(res: Response): Promise<Record<string, unknown>> {
  const pair =
    res.headers
      .getSetCookie()
      .find((header) => header.startsWith("__session="))
      ?.split(";")[0] ?? "";
  const decoded = JSON.parse((await fakeSessionCookie.parse(pair)) ?? "") as { d: [Record<string, unknown>, unknown] };
  return decoded.d[0];
}

describe("requireAuth", () => {
  it("redirects an anonymous request to the sign-in path with the return-to it came from", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/account/passkeys?tab=all");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/auth/signin?next=%2Faccount%2Fpasskeys%3Ftab%3Dall");
  });

  it("records no return-to off a mutation, and answers 303 so the method is not replayed against the sign-in page", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/account/passkeys?tab=all", { method: "POST" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin");
  });

  it("navigates an anonymous htmx request to sign-in with HX-Redirect, which fetch cannot follow into the page", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/account/passkeys", { method: "DELETE", headers: { "HX-Request": "true" } });
    expect({ ...locationOf(res), redirect: res.headers.get("hx-redirect") }).toEqual({ status: 204, location: null, redirect: "/auth/signin" });
  });

  it("varies the HX-Redirect answer on HX-Request and the HX-Current-URL it read, the plain redirect on HX-Request", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const answers = await Promise.all(
      [{ "HX-Request": "true" }, {}].map(async (headers) => {
        const res = await app.request("/account/passkeys", { headers });
        return { status: res.status, vary: res.headers.get("vary") };
      }),
    );
    expect(answers).toEqual([
      { status: 204, vary: "HX-Request, HX-Current-URL" },
      { status: 302, vary: "HX-Request" },
    ]);
  });

  it("records the page an htmx GET was sent from as the return-to, not the fragment endpoint it asked", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/admin/users", {
      headers: { "HX-Request": "true", "HX-Current-URL": "http://localhost/account/passkeys?tab=all" },
    });
    expect({ ...hxAnswerOf(res), vary: res.headers.get("vary") }).toEqual({
      status: 204,
      location: null,
      redirect: "/auth/signin?next=%2Faccount%2Fpasskeys%3Ftab%3Dall",
      vary: "HX-Request, HX-Current-URL",
    });
  });

  it("records `/` in place of a requested or sent-from path that would leave the origin", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const plain = await app.request("http://localhost//evil.example/x");
    const htmx = await app.request("/account/passkeys", {
      headers: { "HX-Request": "true", "HX-Current-URL": "http://localhost//evil.example/x" },
    });
    expect([locationOf(plain).location, hxAnswerOf(htmx).redirect]).toEqual(["/auth/signin?next=%2F", "/auth/signin?next=%2F"]);
  });

  it("records the page an htmx mutation was sent from, which the visitor can arrive back at by GET", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/account/passkeys", {
      method: "POST",
      headers: { "HX-Request": "true", "HX-Current-URL": "http://localhost/admin/users" },
    });
    expect(hxAnswerOf(res)).toEqual({ status: 204, location: null, redirect: "/auth/signin?next=%2Fadmin%2Fusers" });
  });

  it("records no return-to off an htmx request whose current URL is missing, cross-origin or unparseable", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([])))]);
    const currents = [undefined, "https://evil.example/account/passkeys", "not a url"];
    const redirects = await Promise.all(
      currents.map(async (current) => {
        const headers: Record<string, string> = { "HX-Request": "true", ...(current === undefined ? {} : { "HX-Current-URL": current }) };
        return (await app.request("/account/passkeys", { headers })).headers.get("hx-redirect");
      }),
    );
    expect(redirects).toEqual(["/auth/signin", "/auth/signin", "/auth/signin"]);
  });

  it("refuses a `json` group with a body rather than a sign-in redirect a controller cannot read", async () => {
    const app = guardedApp([requireAuth({ ...guardOptions(createFakeSessions([])), medium: "json" })]);
    const res = await app.request("/account/passkeys", { method: "POST" });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({ error: "Not signed in." });
  });

  it("establishes the identity and continues for a signed-in user", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()])))], { userId: "u1" });
    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("denies a deactivated user, leaving the session token as it was", async () => {
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([createFakeAuthUser({ deactivatedAt: 99 })])))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect([res.status, Object.keys(await sessionOf(res))]).toEqual([302, [AUTH_SESSION_TOKEN_KEY]]);
  });

  it("answers 503 when the session store is unavailable, keeping the session token so a transient outage signs nobody out", async () => {
    const app = guardedApp([requireAuth(guardOptions(unavailableSessions))], { userId: "u1", signedInAt: Date.now() });
    const res = await app.request("/account/passkeys");

    expect({ status: res.status, body: await res.text(), session: Object.keys(await sessionOf(res)) }).toEqual({
      status: 503,
      body: "Service Unavailable",
      session: [AUTH_SESSION_TOKEN_KEY],
    });
  });

  const outages = [
    { name: "an unreadable session store", sessions: unavailableSessions, factors: satisfied },
    { name: "an unreadable factor store", sessions: createFakeSessions([createFakeAuthUser()]), factors: perRequest(unavailableFactors) },
  ];

  for (const { name, sessions, factors } of outages) {
    it(`answers ${name} through its own \`onRefuse\` with the auth refusal`, async () => {
      const { refusals, hook } = recordingOutagePage();
      const app = guardedApp([requireAuth({ ...guardOptions(sessions, factors), onRefuse: hook })], { userId: "u1" });

      expect({ answer: await typedBodyOf(await app.request("/account/passkeys")), refusals }).toEqual({
        answer: OUTAGE_PAGE,
        refusals: [AUTH_OUTAGE],
      });
    });

    it(`answers ${name} on a \`json\` group in JSON, asking no hook and logging nothing`, async () => {
      const capture = captureLogs();
      const own = recordingOutagePage();
      const published = recordingOutagePage();
      const guard = requireAuth({ ...guardOptions(sessions, factors), medium: "json", onRefuse: own.hook });
      const app = guardedApp([logInto(capture), publishRefuseHook(published.hook), guard], { userId: "u1" });

      expect({
        answer: await typedBodyOf(await app.request("/account/passkeys")),
        asked: [...own.refusals, ...published.refusals],
        logged: capture.records,
      }).toEqual({ answer: JSON_OUTAGE, asked: [], logged: [] });
    });
  }

  it("sends a session unused for the whole idle bound to sign in, and admits one used inside it", async () => {
    const users = createFakeSessions([createFakeAuthUser()]);
    const idle = guardedApp([requireAuth(guardOptions(users))], { userId: "u1", signedInAt: Date.now() - AUTH_SESSION_IDLE_MS - 1 });
    const active = guardedApp([requireAuth(guardOptions(users))], { userId: "u1", signedInAt: Date.now() - AUTH_SESSION_IDLE_MS + 60_000 });

    expect(locationOf(await idle.request("/account/passkeys"))).toEqual({ status: 302, location: "/auth/signin?next=%2Faccount%2Fpasskeys" });
    expect(await (await active.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("throws when no session middleware ran, rather than reading as a correct denial", async () => {
    const guard = requireAuth(guardOptions(createFakeSessions([])));
    const context = new RequestContext(new Request("http://localhost/account/passkeys"));
    await expect(guard(context, async () => new Response("ok"))).rejects.toThrow(NO_SESSION);
  });
});

describe("requireAuth — a relying app's services, holding only a session store and no D1", () => {
  function sessionsOnly(users: readonly AuthUser[]): AuthGuardServices & { readonly asked: string[] } {
    const asked: string[] = [];
    const store = createFakeSessions(users);
    return {
      asked,
      sessions: () => ({
        resolve: async (tokenHash, at) => {
          asked.push(bytesToHex(tokenHash));
          return store.resolve(tokenHash, at);
        },
      }),
      absoluteLifetimeMs: AUTH_SESSION_MAX_MS,
    };
  }

  function sessionsOnlyApp(services: AuthGuardServices, seed: SessionSeed): Forge {
    return guardedApp([requireAuth({ ...guardOptions(createFakeSessions([])), services })], seed);
  }

  async function seededBy(request: () => Promise<Response>): Promise<{ readonly res: Response; readonly seeded: string[] }> {
    const before = new Set(guardSessionRows.keys());
    const res = await request();
    return { res, seeded: [...guardSessionRows.keys()].filter((key) => !before.has(key)) };
  }

  it("admits a session the store resolves, having asked the store for it", async () => {
    const services = sessionsOnly([createFakeAuthUser()]);
    const { res, seeded } = await seededBy(() => sessionsOnlyApp(services, { userId: "u1" }).request("/account/passkeys"));

    expect({ status: res.status, body: await res.text(), asked: services.asked }).toEqual({ status: 200, body: "passkeys", asked: seeded });
  });

  it("sends a session the store does not know to sign in", async () => {
    const services = sessionsOnly([]);
    const { res, seeded } = await seededBy(() => sessionsOnlyApp(services, { userId: "u1" }).request("/account/passkeys"));

    expect({ ...locationOf(res), asked: services.asked }).toEqual({
      status: 302,
      location: "/auth/signin?next=%2Faccount%2Fpasskeys",
      asked: seeded,
    });
  });
});

describe("requireAuth — the second factor a session still owes", () => {
  const users = createFakeSessions([createFakeAuthUser()]);

  it("sends a session owing a required second factor to the step-up page rather than admitting it", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, stepUpOwed))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("carries the whole refused request, query included, to verify as `next`", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, stepUpOwed))], { userId: "u1" });
    const res = await app.request("/account/passkeys?client_id=app&state=s1");

    expect(locationOf(res)).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys%3Fclient_id%3Dapp%26state%3Ds1" });
  });

  it("carries an htmx request's same-origin page as `next`, and no return-to off a mutation or a cross-origin page", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, stepUpOwed))], { userId: "u1" });
    const hx = (current: string) => ({ headers: { "HX-Request": "true", "HX-Current-URL": current } });
    const answers = [
      hxAnswerOf(await app.request("/account/passkeys", hx("http://localhost/account/passkeys?tab=all"))),
      hxAnswerOf(await app.request("/account/passkeys", hx("https://evil.example/account/passkeys"))),
      hxAnswerOf(await app.request("/account/passkeys", { method: "POST" })),
    ];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify?next=%2Faccount%2Fpasskeys%3Ftab%3Dall" },
      { status: 204, location: null, redirect: "/auth/verify" },
      { status: 303, location: "/auth/verify", redirect: null },
    ]);
  });

  it("admits the same session once it has completed the step-up", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, stepUpOwed))], { userId: "u1", stepUpAt: Date.now() });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("measures the mark against the clock it was given, not the wall clock", async () => {
    const injected = Date.now() + 86_400_000;
    const options = { ...guardOptions(users, stepUpOwed), stepUpMaxAgeMs: 30_000, now: () => injected };
    const app = guardedApp([requireAuth(options)], { userId: "u1", signedInAt: injected, stepUpAt: injected });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("demands it again once the completed step-up is older than the configured lifetime", async () => {
    const options = { ...guardOptions(users, stepUpOwed), stepUpMaxAgeMs: 30_000 };
    const app = guardedApp([requireAuth(options)], { userId: "u1", stepUpAt: Date.now() - 60_000 });

    expect((await app.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("demands it again past 24 hours when no lifetime is configured, and admits a moment before", async () => {
    const at = Date.now();
    const options = { ...guardOptions(users, stepUpOwed), now: () => at };
    const stale = guardedApp([requireAuth(options)], { userId: "u1", stepUpAt: at - 86_400_000 - 1 });
    const held = guardedApp([requireAuth(options)], { userId: "u1", stepUpAt: at - 86_400_000 + 1 });

    expect((await stale.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
    expect(await (await held.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("lets a completed step-up last the session when the lifetime is `null`", async () => {
    const options = { ...guardOptions(users, stepUpOwed), stepUpMaxAgeMs: null };
    const app = guardedApp([requireAuth(options)], { userId: "u1", stepUpAt: Date.now() - AUTH_STEP_UP_MAX_MS - 60_000 });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("answers a step-up by every kind alike, the kind owed or not, admitting each inside the lifetime and refusing each past it", async () => {
    const at = Date.now();
    const options = { ...guardOptions(users, stepUpOwed), stepUpMaxAgeMs: 60_000, now: () => at };
    const kinds = ["email-otp", "totp-app", "passkey", "recovery-code"] as const;
    const answers = async (stepUpAt: number) =>
      Promise.all(
        kinds.map(async (stepUpKind) =>
          locationOf(await guardedApp([requireAuth(options)], { userId: "u1", stepUpAt, stepUpKind }).request("/account/passkeys")),
        ),
      );
    expect({ held: await answers(at - 59_000), stale: await answers(at - 61_000) }).toEqual({
      held: kinds.map(() => ({ status: 200, location: null })),
      stale: kinds.map(() => ({ status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys" })),
    });
  });

  it("admits a session the policy demands no step-up of, which is every account without a second factor", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, satisfied))], { userId: "u1" });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("admits a session owing an enrollment, which is a page to visit and not a refusal", async () => {
    const owing = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }));
    const app = guardedApp([requireAuth(guardOptions(users, owing))], { userId: "u1" });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  const enrollmentBesideHeld = perRequest(
    createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: ["recovery-code"] }),
  );

  it("sends an owed enrollment to verify while the account holds a confirmed factor this session has not proved", async () => {
    const res = await guardedApp([requireAuth(guardOptions(users, enrollmentBesideHeld))], { userId: "u1" }).request("/account/passkeys");

    expect(locationOf(res)).toEqual({ status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys" });
  });

  it("navigates an htmx request owing a step-up to verify with HX-Redirect, and a plain one with 303", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, stepUpOwed))], { userId: "u1" });
    const answers = [
      hxAnswerOf(await app.request("/account/passkeys", { headers: { "HX-Request": "true" } })),
      hxAnswerOf(await app.request("/account/passkeys")),
    ];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify" },
      { status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys", redirect: null },
    ]);
  });

  it("admits that session once its step-up mark holds", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, enrollmentBesideHeld))], { userId: "u1", stepUpAt: Date.now() });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("admits a group declared `clearsStepUp`, which is how `/verify` stays reachable", async () => {
    const app = guardedApp([requireAuth({ ...guardOptions(users, stepUpOwed), clearsStepUp: true })], { userId: "u1" });

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("refuses a `json` group with a body rather than a redirect a controller cannot read", async () => {
    const app = guardedApp([requireAuth({ ...guardOptions(users, stepUpOwed), medium: "json" })], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This account owes a step-up verification." });
  });

  it("refuses rather than admits when the registry cannot read its store", async () => {
    const app = guardedApp([requireAuth(guardOptions(users, perRequest(unavailableFactors)))], { userId: "u1" });

    expect(await bodyOf(await app.request("/account/passkeys"))).toEqual(UNAVAILABLE);
  });

  it("resolves the demand once, so a later enrollment guard on the same request costs no second read", async () => {
    const factors = recordingFactors({ status: "step-up-required", kinds: ["totp-app"] });
    const app = guardedApp(
      [requireAuth(guardOptions(users, perRequest(factors))), requireEnrollment({ factors: perRequest(factors), ...enrollment })],
      { userId: "u1", stepUpAt: Date.now() },
    );

    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
    expect(factors.calls).toEqual(["u1"]);
  });
});

const SESSION_READ =
  "SELECT auth_users.id, auth_users.email, auth_users.is_admin, auth_sessions.id AS session_id, auth_sessions.signed_in_at, auth_sessions.expires_at, auth_sessions.step_up_at, auth_sessions.step_up_kind, auth_sessions.last_seen_at, auth_sessions.device, (SELECT json_group_array(kind) FROM auth_factors WHERE user_id = auth_users.id AND confirmed_at IS NOT NULL) AS factor_kinds FROM auth_sessions JOIN auth_users ON auth_users.id = auth_sessions.user_id WHERE auth_sessions.token_hash = ? AND auth_sessions.expires_at > ? AND auth_users.deactivated_at IS NULL AND auth_sessions.last_seen_at > ? LIMIT 1";
const SESSION_TOUCH = "UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ? AND last_seen_at <= ?";

type StatementChain = (deps: {
  readonly sessions: AuthSessionStore;
  readonly factors: AuthFactorRegistry;
  readonly now: () => number;
}) => Parameters<Forge["use"]>[1][];

const underRequireAuth: StatementChain = ({ sessions, factors, now }) => [requireAuth({ ...guardOptions(sessions, perRequest(factors)), now })];

async function statementsOfSignedInRequest(
  elapsedMs: number,
  chain: StatementChain = underRequireAuth,
  request: { readonly method?: "GET" | "POST"; readonly signedIn?: boolean } = {},
): Promise<{ readonly status: number; readonly statements: string[] }> {
  const userId = "018f0000-0000-7000-8000-000000000001";
  const db = createFakeAuthD1([{ id: userId, email: "ada@example.test", isAdmin: true, factors: [{ kind: "totp-app" }] }]);
  const client = createD1Client(db as never);
  const sessions = createAuthSessionStore(client);
  const factors = createFakeFactorRegistry(["totp-app"], [], createFactorStore(client), createSharedFactorRegistry);
  const signedInAt = 1_000_000;
  let issuedBefore = 0;
  const app = new Forge();
  app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
  app.use("*", async (context, next) => {
    if (request.signedIn !== false) {
      await establishAuthSession(sessionCtx.get(context), sessions, userId, signedInAt, signedInAt, { kind: "email-otp", steppedUp: true });
    }
    issuedBefore = db.calls.length;
    return next();
  });
  for (const guard of chain({ sessions, factors, now: () => signedInAt + elapsedMs })) app.use("*", guard);
  mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));
  mapHandler(app, "POST", "/account/passkeys", () => new Response("enrolled"));
  const res = await app.request("/account/passkeys", { method: request.method ?? "GET" });
  return { status: res.status, statements: db.calls.slice(issuedBefore).map((call) => squashSql(call.sql)) };
}

describe("requireAuth — the statements one signed-in request issues", () => {
  it("reads the session, its owner and the owner's confirmed factor kinds in one statement, touching the row only once the interval has passed", async () => {
    const touchIntervalMs = AUTH_SESSION_IDLE_MS / 12;
    const [inside, past] = [await statementsOfSignedInRequest(60_000), await statementsOfSignedInRequest(touchIntervalMs)];
    expect({ inside, past }).toEqual({
      inside: { status: 200, statements: [SESSION_READ] },
      past: { status: 200, statements: [SESSION_READ, SESSION_TOUCH] },
    });
  });

  it("reads nothing more for `requireEnrollment`, `requireFreshStepUp` and `requireAdmin` stacked behind `requireAuth`", async () => {
    const stacked: StatementChain = (deps) => [
      ...underRequireAuth(deps),
      requireEnrollment({ factors: perRequest(deps.factors), ...enrollment, now: deps.now }),
      requireFreshStepUp({ ...enrollment, now: deps.now }),
      requireAdmin(),
    ];
    expect(await statementsOfSignedInRequest(60_000, stacked, { method: "POST" })).toEqual({ status: 200, statements: [SESSION_READ] });
  });

  it("reads only the session under `resolveAuth`, and nothing at all for an anonymous request", async () => {
    const resolving: StatementChain = ({ sessions, now }) => [resolveAuth({ services: servicesOver(sessions), now })];
    expect({
      resolved: await statementsOfSignedInRequest(60_000, resolving),
      anonymous: await statementsOfSignedInRequest(60_000, resolving, { signedIn: false }),
      anonymousRequired: (await statementsOfSignedInRequest(60_000, underRequireAuth, { signedIn: false })).statements,
    }).toEqual({ resolved: { status: 200, statements: [SESSION_READ] }, anonymous: { status: 200, statements: [] }, anonymousRequired: [] });
  });
});

describe("requireAuth — a factor store of the host's own beside forge's session store", () => {
  it("demands the factor only that store holds, whatever kinds the session was read with", async () => {
    const userId = "018f0000-0000-7000-8000-000000000001";
    const client = createD1Client(createFakeAuthD1([{ id: userId, email: "ada@example.test" }]) as never);
    const sessions = createAuthSessionStore(client);
    const factors = createFakeFactorRegistry(["totp-app"], [], createFakeFactorStore(["totp-app"]));
    const at = 1_000_000;
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", async (context, next) => {
      await establishAuthSession(sessionCtx.get(context), sessions, userId, at, at, { kind: "email-otp", steppedUp: false });
      return next();
    });
    for (const guard of underRequireAuth({ sessions, factors, now: () => at + 1 })) app.use("*", guard);
    mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));
    const res = await app.request("/account/passkeys");
    expect([res.status, new URL(res.headers.get("location") ?? "", "http://localhost").pathname]).toEqual([303, "/auth/verify"]);
  });
});

function countingSessions(users: readonly AuthUser[]): Pick<AuthSessionStore, "resolve"> & { readonly calls: string[] } {
  const calls: string[] = [];
  const store = createFakeSessions(users);
  return {
    calls,
    resolve: async (tokenHash, at) => {
      calls.push(guardSessionRows.get(bytesToHex(tokenHash))?.userId ?? "");
      return store.resolve(tokenHash, at);
    },
  };
}

describe("resolveAuth", () => {
  it("admits an anonymous request unchanged rather than refusing it", async () => {
    const app = guardedApp([resolveAuth(guardOptions(createFakeSessions([])))]);
    const res = await app.request("/account/passkeys");

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("passkeys");
  });

  it("answers 503 when the session store is unavailable, rather than admitting a signed-in visitor as anonymous", async () => {
    const app = guardedApp([resolveAuth(guardOptions(unavailableSessions))], { userId: "u1", signedInAt: Date.now() });
    const res = await app.request("/account/passkeys");

    expect({ status: res.status, body: await res.text(), session: Object.keys(await sessionOf(res)) }).toEqual({
      status: 503,
      body: "Service Unavailable",
      session: [AUTH_SESSION_TOKEN_KEY],
    });
  });

  it("answers the outage through its own `onRefuse`, handed the request's app context and the auth refusal, keeping the session token", async () => {
    const { refusals, hook } = recordingOutagePage();
    const app = guardedApp([resolveAuth({ ...guardOptions(unavailableSessions), onRefuse: hook })], { userId: "u1", signedInAt: Date.now() });
    const res = await app.request("/account/passkeys");

    expect({ answer: await typedBodyOf(res), session: Object.keys(await sessionOf(res)), refusals }).toEqual({
      answer: OUTAGE_PAGE,
      session: [AUTH_SESSION_TOKEN_KEY],
      refusals: [AUTH_OUTAGE],
    });
  });

  it("answers the outage with no hook anywhere exactly as a plain-text `Service Unavailable` response would", async () => {
    const app = guardedApp([resolveAuth(guardOptions(unavailableSessions))], { userId: "u1", signedInAt: Date.now() });
    const plain = new Response("Service Unavailable", { status: 503 });

    expect(await typedBodyOf(await app.request("/account/passkeys"))).toEqual(await typedBodyOf(plain));
  });

  it("answers the outage through the hook published on the request when given none of its own", async () => {
    const published = recordingOutagePage();
    const app = guardedApp([publishRefuseHook(published.hook), resolveAuth(guardOptions(unavailableSessions))], { userId: "u1" });

    expect({ answer: await typedBodyOf(await app.request("/account/passkeys")), refusals: published.refusals }).toEqual({
      answer: OUTAGE_PAGE,
      refusals: [AUTH_OUTAGE],
    });
  });

  it("passes the outage its own `onRefuse` declines to the published hook, and to the plain default when that declines too", async () => {
    const outage = async (publishedAnswer: "page" | "decline") => {
      const own = recordingOutagePage("decline");
      const published = recordingOutagePage(publishedAnswer);
      const guards = [publishRefuseHook(published.hook), resolveAuth({ ...guardOptions(unavailableSessions), onRefuse: own.hook })];
      const answer = await bodyOf(await guardedApp(guards, { userId: "u1" }).request("/account/passkeys"));
      return { answer, asked: [own.refusals.length, published.refusals.length] };
    };

    expect([await outage("page"), await outage("decline")]).toEqual([
      { answer: { status: 503, body: "outage page for /account/passkeys" }, asked: [1, 1] },
      { answer: UNAVAILABLE, asked: [1, 1] },
    ]);
  });

  it('answers the outage with `medium: "json"` in JSON, asking no hook and logging nothing', async () => {
    const capture = captureLogs();
    const own = recordingOutagePage();
    const published = recordingOutagePage();
    const guard = resolveAuth({ ...guardOptions(unavailableSessions), medium: "json", onRefuse: own.hook });
    const app = guardedApp([logInto(capture), publishRefuseHook(published.hook), guard], { userId: "u1" });

    expect({
      answer: await typedBodyOf(await app.request("/account/passkeys")),
      asked: [...own.refusals, ...published.refusals],
      logged: capture.records,
    }).toEqual({ answer: JSON_OUTAGE, asked: [], logged: [] });
  });

  it("never asks its `onRefuse` for an anonymous request, which reads no store that could be down", async () => {
    const { refusals, hook } = recordingOutagePage();
    const app = guardedApp([resolveAuth({ ...guardOptions(unavailableSessions), onRefuse: hook })]);

    expect({ answer: await bodyOf(await app.request("/account/passkeys")), refusals }).toEqual({
      answer: { status: 200, body: "passkeys" },
      refusals: [],
    });
  });

  it("logs the HTML outage once as a security.auth.refused error naming the route and request id", async () => {
    const capture = captureLogs();
    const app = guardedApp([logInto(capture), resolveAuth(guardOptions(unavailableSessions))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect({ status: res.status, logged: capture.records.map(({ level, message, data }) => ({ level, message, data })) }).toEqual({
      status: 503,
      logged: [
        {
          level: "error",
          message: "security.auth.refused",
          data: {
            source: "security",
            refusedBy: "auth",
            status: 503,
            refusal: "unavailable",
            routePattern: "/account/passkeys",
            requestId: "req-auth-1",
          },
        },
      ],
    });
  });

  it("reads no user store for an anonymous request, whose session names nobody to look up", async () => {
    const users = countingSessions([createFakeAuthUser()]);
    const app = guardedApp([resolveAuth(guardOptions(users))]);
    await app.request("/account/passkeys");

    expect(users.calls).toEqual([]);
  });

  for (const [name, build] of [
    ["resolveAuth", resolveAuth],
    ["requireAuth", requireAuth],
  ] as const) {
    it(`never builds the session store for an anonymous request under \`${name}\`, and builds it once for a signed-in one`, async () => {
      const built: string[] = [];
      const options = {
        ...guardOptions(createFakeSessions([createFakeAuthUser()])),
        services: Object.assign(createFakeAuthServicesResolver(), {
          sessions: async () => {
            built.push("sessions");
            return { ...createFakeAuthSessionStore([]), ...createFakeSessions([createFakeAuthUser()]) };
          },
        }),
      };
      await guardedApp([build(options)]).request("/account/passkeys");
      const anonymous = [...built];
      await guardedApp([build(options)], { userId: "u1" }).request("/account/passkeys");
      expect({ anonymous, signedIn: built.length }).toEqual({ anonymous: [], signedIn: 1 });
    });
  }

  it("establishes the identity, so a `requireAuth` after it lets `requireAdmin` authorize without a lookup of its own", async () => {
    const users = createFakeSessions([createFakeAuthUser({ isAdmin: true })]);
    const app = guardedApp([resolveAuth(guardOptions(users)), requireAuth(guardOptions(users)), requireAdmin()], { userId: "u1" });
    expect(await (await app.request("/admin/users")).text()).toBe("users");
  });

  it("leaves a following `requireAuth` nothing to look up, so the store is read once per request", async () => {
    const users = countingSessions([createFakeAuthUser()]);
    const app = guardedApp([resolveAuth(guardOptions(users)), requireAuth(guardOptions(users))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect(await res.text()).toBe("passkeys");
    expect(users.calls).toEqual(["u1"]);
  });

  it("still lets `requireAuth` resolve for itself when it runs alone", async () => {
    const users = countingSessions([createFakeAuthUser()]);
    const app = guardedApp([requireAuth(guardOptions(users))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect(await res.text()).toBe("passkeys");
    expect(users.calls).toEqual(["u1"]);
  });

  it("costs a following `requireAuth` no second lookup when it refuses the identity", async () => {
    const users = countingSessions([createFakeAuthUser({ deactivatedAt: 99 })]);
    const app = guardedApp([resolveAuth(guardOptions(users)), requireAuth(guardOptions(users))], { userId: "u1" });
    const res = await app.request("/account/passkeys");

    expect(res.status).toBe(302);
    expect(users.calls).toEqual(["u1"]);
  });

  it("throws when no session middleware ran, rather than reading as an anonymous request", async () => {
    const guard = resolveAuth(guardOptions(createFakeSessions([])));
    const context = new RequestContext(new Request("http://localhost/account/passkeys"));
    await expect(guard(context, async () => new Response("ok"))).rejects.toThrow(NO_SESSION);
  });
});

describe("requireAdmin", () => {
  const member = () => requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()])));
  const administrator = () => requireAuth(guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })])));
  const answerOf = async (res: Response) => ({ status: res.status, type: res.headers.get("content-type"), body: await res.text() });

  it("refuses a signed-in non-administrator with a plain-text 403 when no hook is passed or published", async () => {
    const app = guardedApp([member(), requireAdmin()], { userId: "u1" });
    const res = await app.request("/admin/users");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "Forbidden" });
  });

  it("answers a signed-in non-administrator with the `onRefuse` response, handed the request's app context and the admin refusal", async () => {
    const refusals: Refusal[] = [];
    const onRefuse = (c: { readonly url: URL }, refusal: Refusal) => {
      refusals.push(refusal);
      return new Response(`page for ${c.url.pathname}`, { status: 403, headers: { "content-type": "text/html" } });
    };
    const app = guardedApp([member(), requireAdmin({ onRefuse })], { userId: "u1" });
    expect({ answer: await answerOf(await app.request("/admin/users")), refusals }).toEqual({
      answer: { status: 403, type: "text/html", body: "page for /admin/users" },
      refusals: [{ guard: "admin", status: 403 }],
    });
  });

  it("answers with what an async `onRefuse` resolves to", async () => {
    const app = guardedApp([member(), requireAdmin({ onRefuse: async () => new Response("later", { status: 451 }) })], { userId: "u1" });
    const res = await app.request("/admin/users");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 451, body: "later" });
  });

  it("answers through the hook published on the request when given none of its own", async () => {
    const refusals: Refusal[] = [];
    const app = guardedApp(
      [publishRefuseHook((_c, refusal) => (refusals.push(refusal), new Response("chain answer", { status: 403 }))), member(), requireAdmin()],
      { userId: "u1" },
    );
    const res = await app.request("/admin/users");
    expect({ status: res.status, body: await res.text(), refusals }).toEqual({
      status: 403,
      body: "chain answer",
      refusals: [{ guard: "admin", status: 403 }],
    });
  });

  it("answers through its own `onRefuse` rather than the hook published on the request", async () => {
    const published: Refusal[] = [];
    const app = guardedApp(
      [
        publishRefuseHook((_c, refusal) => (published.push(refusal), new Response("chain answer", { status: 403 }))),
        member(),
        requireAdmin({ onRefuse: () => new Response("own answer", { status: 403 }) }),
      ],
      { userId: "u1" },
    );
    const res = await app.request("/admin/users");
    expect({ status: res.status, body: await res.text(), published }).toEqual({ status: 403, body: "own answer", published: [] });
  });

  it("logs one security.admin.refused warning naming the route and request id, and no session, token or address", async () => {
    const capture = captureLogs();
    const app = guardedApp(
      [
        (context, next) => {
          requestLog.set(context, capture.logger);
          requestIdCtx.set(context, "req-admin-1");
          return next();
        },
        member(),
        requireAdmin(),
      ],
      { userId: "u1" },
    );
    const res = await app.request("/admin/users", { headers: { "CF-Connecting-IP": "203.0.113.9" } });
    expect({ status: res.status, logged: capture.records.map(({ level, message, data }) => ({ level, message, data })) }).toEqual({
      status: 403,
      logged: [
        {
          level: "warn",
          message: "security.admin.refused",
          data: { source: "security", refusedBy: "admin", status: 403, refusal: null, routePattern: "/admin/users", requestId: "req-admin-1" },
        },
      ],
    });
  });

  it("admits an administrator", async () => {
    const app = guardedApp([administrator(), requireAdmin()], { userId: "u1" });
    expect(await (await app.request("/admin/users")).text()).toBe("users");
  });

  it("admits an administrator without consulting the `onRefuse` it was passed, logging nothing", async () => {
    const consulted: string[] = [];
    const capture = captureLogs();
    const onRefuse = (c: { readonly url: URL }) => {
      consulted.push(c.url.pathname);
      return new Response("refused", { status: 403 });
    };
    const app = guardedApp(
      [
        (context, next) => {
          requestLog.set(context, capture.logger);
          return next();
        },
        administrator(),
        requireAdmin({ onRefuse }),
      ],
      { userId: "u1" },
    );
    expect({ body: await (await app.request("/admin/users")).text(), consulted, logged: capture.records }).toEqual({
      body: "users",
      consulted: [],
      logged: [],
    });
  });

  it("throws when no identity was established, rather than admitting the request", () => {
    const context = new RequestContext(new Request("http://localhost/admin/users"));
    expect(() => requireAdmin()(context, async () => new Response("ok"))).toThrow(
      "auth/web guard: no identity on this request — `requireAuth` must run before `requireAdmin`, which reads the identity it establishes.",
    );
  });

  it("throws on a missing identity before consulting `onRefuse`", () => {
    const consulted: string[] = [];
    const onRefuse = () => {
      consulted.push("called");
      return new Response("refused", { status: 403 });
    };
    const context = new RequestContext(new Request("http://localhost/admin/users"));
    expect(() => requireAdmin({ onRefuse })(context, async () => new Response("ok"))).toThrow(
      "auth/web guard: no identity on this request — `requireAuth` must run before `requireAdmin`, which reads the identity it establishes.",
    );
    expect(consulted).toEqual([]);
  });
});

const noAdmission = (guard: string) =>
  `auth/web guard: no identity on this request — \`requireAuth\` must run before \`${guard}\`, which reads the identity it establishes.`;

function adminRouteApp(guards: readonly Parameters<Forge["use"]>[1][], seed: SessionSeed) {
  const ran: string[] = [];
  const app = guardedApp(guards, seed);
  mapHandler(app, "GET", "/admin/audit", () => (ran.push("admin"), new Response("audit")));
  app.setOnError((err) => new Response(err.message, { status: 500 }));
  const answer = async () => {
    const res = await app.request("/admin/audit");
    return { status: res.status, location: res.headers.get("location"), body: await res.text(), ran };
  };
  return answer;
}

describe("requireAdmin — admitted only behind `requireAuth`, never behind `resolveAuth` alone", () => {
  const admins = createFakeSessions([createFakeAuthUser({ isAdmin: true })]);

  it("refuses `[resolveAuth, requireAdmin]` for an administrator owing a step-up, running no admin handler", async () => {
    const answer = adminRouteApp([resolveAuth(guardOptions(admins)), requireAdmin()], { userId: "u1" });
    expect(await answer()).toEqual({ status: 500, location: null, body: noAdmission("requireAdmin"), ran: [] });
  });

  it("refuses `[resolveAuth, requireAdmin]` even for an administrator owing nothing, since no `requireAuth` admitted the request", async () => {
    const answer = adminRouteApp([resolveAuth(guardOptions(admins)), requireAdmin()], { userId: "u1", stepUpAt: Date.now() });
    expect(await answer()).toEqual({ status: 500, location: null, body: noAdmission("requireAdmin"), ran: [] });
  });

  it("admits `[requireAuth, requireAdmin]` for an administrator who has completed the owed step-up", async () => {
    const answer = adminRouteApp([requireAuth(guardOptions(admins, stepUpOwed)), requireAdmin()], { userId: "u1", stepUpAt: Date.now() });
    expect(await answer()).toEqual({ status: 200, location: null, body: "audit", ran: ["admin"] });
  });

  it("refuses `[requireAuth, requireAdmin]` at `requireAuth` for an administrator owing a step-up, sending them to verify", async () => {
    const answer = adminRouteApp([requireAuth(guardOptions(admins, stepUpOwed)), requireAdmin()], { userId: "u1" });
    expect(await answer()).toEqual({ status: 303, location: "/auth/verify?next=%2Fadmin%2Faudit", body: "", ran: [] });
  });

  it("refuses an owed step-up at `requireAuth` even when a global `resolveAuth` established the identity first", async () => {
    const answer = adminRouteApp([resolveAuth(guardOptions(admins)), requireAuth(guardOptions(admins, stepUpOwed)), requireAdmin()], {
      userId: "u1",
    });
    expect(await answer()).toEqual({ status: 303, location: "/auth/verify?next=%2Fadmin%2Faudit", body: "", ran: [] });
  });
});

describe("the guards reading the identity, behind `resolveAuth` alone", () => {
  const owedEnrollment: AuthFactorResolution = { status: "enrollment-required", kinds: ["passkey"], stepUpKinds: [] };
  const cases = [
    {
      name: "requireEnrollment",
      build: requireEnrollment,
      resolution: { status: "satisfied" },
      method: "GET",
      path: "/account/passkeys",
      admitted: "passkeys",
    },
    {
      name: "requirePendingEnrollment",
      build: requirePendingEnrollment,
      resolution: owedEnrollment,
      method: "GET",
      path: "/auth/enroll/passkey",
      admitted: "enroll",
    },
    {
      name: "requireFreshStepUp",
      build: requireFreshStepUp,
      resolution: { status: "satisfied" },
      method: "POST",
      path: "/account/passkeys",
      admitted: "enrolled",
    },
  ] as const;

  for (const { name, build, resolution, method, path, admitted } of cases) {
    const factors = perRequest(createFakeFactors(resolution));
    const users = createFakeSessions([createFakeAuthUser()]);
    const answer = async (first: Parameters<Forge["use"]>[1]) => {
      const app = guardedApp([first, build({ factors, ...enrollment })], { userId: "u1", stepUpAt: Date.now() });
      app.setOnError((err) => new Response(err.message, { status: 500 }));
      const res = await app.request(path, { method });
      return { status: res.status, body: await res.text() };
    };

    it(`refuses \`${name}\` behind \`resolveAuth\` alone, an identity no \`requireAuth\` admitted`, async () => {
      expect(await answer(resolveAuth(guardOptions(users)))).toEqual({ status: 500, body: noAdmission(name) });
    });

    it(`admits the same request to \`${name}\` behind \`requireAuth\``, async () => {
      expect(await answer(requireAuth(guardOptions(users, factors)))).toEqual({ status: 200, body: admitted });
    });
  }
});

function protectedApp(resolution: AuthFactorResolution, seed: SessionSeed = {}, maxAgeMs?: number | null) {
  const window = maxAgeMs === undefined ? {} : { stepUpMaxAgeMs: maxAgeMs };
  const options = { factors: perRequest(createFakeFactors(resolution)), ...enrollment, ...window };
  return guardedApp(
    [requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), options.factors), ...window }), requireEnrollment(options)],
    { userId: "u1", ...seed },
  );
}

describe("requireEnrollment", () => {
  it("sends an enrollment owed in two kinds to the first owed kind's page, since each must be enrolled and there is nothing to choose", async () => {
    const locationFor = async (kinds: readonly AuthFactorKind[]) =>
      (await protectedApp({ status: "enrollment-required", kinds, stepUpKinds: [] }).request("/account/passkeys")).headers.get("location");
    expect([await locationFor(["totp-app", "passkey"]), await locationFor(["passkey", "totp-app"])]).toEqual([
      "/auth/enroll/totp?next=%2Faccount%2Fpasskeys",
      "/auth/enroll/passkey?next=%2Faccount%2Fpasskeys",
    ]);
  });

  it("redirects to the enrollment page rather than refusing, because owing an enrollment is a success", async () => {
    const res = await protectedApp({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }).request("/account/passkeys");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/enroll/totp?next=%2Faccount%2Fpasskeys");
  });

  it("sends an owed enrollment to verify first while the account holds a confirmed factor, and to the enroll page once it is proved", async () => {
    const owed: AuthFactorResolution = { status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: ["recovery-code"] };
    const locations = [
      (await protectedApp(owed).request("/account/passkeys")).headers.get("location"),
      (await protectedApp(owed, { stepUpAt: Date.now() }).request("/account/passkeys")).headers.get("location"),
    ];
    expect(locations).toEqual(["/auth/verify?next=%2Faccount%2Fpasskeys", "/auth/enroll/totp?next=%2Faccount%2Fpasskeys"]);
  });

  it("redirects a step-up demand to the verify page", async () => {
    const res = await protectedApp({ status: "step-up-required", kinds: ["email-otp"] }).request("/account/passkeys");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("answers its own step-up redirect with 303, behind a `clearsStepUp` require-auth", async () => {
    const factors = perRequest(createFakeFactors({ status: "step-up-required", kinds: ["totp-app"] }));
    const app = guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requireEnrollment({ factors, ...enrollment }),
      ],
      { userId: "u1" },
    );
    const res = await app.request("/account/passkeys");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("refuses a `json` group owing an enrollment or a step-up with 403 and a body rather than a redirect", async () => {
    const answers = [];
    for (const resolution of [
      { status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] },
      { status: "step-up-required", kinds: ["totp-app"] },
    ] as const satisfies readonly AuthFactorResolution[]) {
      const factors = perRequest(createFakeFactors(resolution));
      const app = guardedApp(
        [
          requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
          requireEnrollment({ factors, ...enrollment, medium: "json" }),
        ],
        { userId: "u1" },
      );
      answers.push(await typedBodyOf(await app.request("/account/passkeys")));
    }
    const type = "application/json; charset=utf-8";
    expect(answers).toEqual([
      { status: 403, type, body: '{"error":"This account still owes a factor enrollment."}' },
      { status: 403, type, body: '{"error":"This account owes a step-up verification."}' },
    ]);
  });

  it("carries the page it refused, query and all, under its own `returnParam`", async () => {
    const factors = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }));
    const app = guardedApp(
      [
        requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]), factors)),
        requireEnrollment({ factors, ...enrollment, returnParam: "return" }),
      ],
      { userId: "u1" },
    );
    expect((await app.request("/account/passkeys?tab=new")).headers.get("location")).toBe(
      "/auth/enroll/totp?return=%2Faccount%2Fpasskeys%3Ftab%3Dnew",
    );
  });

  it("continues when the demand is satisfied", async () => {
    expect(await (await protectedApp({ status: "satisfied" }).request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("refuses rather than redirects when the registry cannot read its store, because every remedy page asks the same store", async () => {
    const app = guardedApp(
      [
        requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]), perRequest(unavailableFactors))),
        requireEnrollment({ factors: perRequest(unavailableFactors), ...enrollment }),
      ],
      { userId: "u1" },
    );
    expect(await bodyOf(await app.request("/account/passkeys"))).toEqual(UNAVAILABLE);
  });
});

describe("the enrollment guards — a factor store that cannot be read", () => {
  const behindStepUpClearingAuth = (guard: Parameters<Forge["use"]>[1], published?: RefuseHook) =>
    guardedApp(
      [
        ...(published === undefined ? [] : [publishRefuseHook(published)]),
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), perRequest(unavailableFactors)), clearsStepUp: true }),
        guard,
      ],
      { userId: "u1" },
    );

  for (const [name, build] of [
    ["requireEnrollment", requireEnrollment],
    ["requirePendingEnrollment", requirePendingEnrollment],
  ] as const) {
    it(`answers \`${name}\`'s unknown demand through its own \`onRefuse\` with the auth refusal`, async () => {
      const { refusals, hook } = recordingOutagePage();
      const app = behindStepUpClearingAuth(build({ factors: perRequest(unavailableFactors), ...enrollment, onRefuse: hook }));

      expect({ answer: await typedBodyOf(await app.request("/account/passkeys")), refusals }).toEqual({
        answer: OUTAGE_PAGE,
        refusals: [AUTH_OUTAGE],
      });
    });

    it(`answers \`${name}\`'s unknown demand on a \`json\` group in JSON, asking no hook`, async () => {
      const own = recordingOutagePage();
      const published = recordingOutagePage();
      const guard = build({ factors: perRequest(unavailableFactors), ...enrollment, medium: "json", onRefuse: own.hook });
      const app = behindStepUpClearingAuth(guard, published.hook);

      expect({ answer: await typedBodyOf(await app.request("/account/passkeys")), asked: [...own.refusals, ...published.refusals] }).toEqual({
        answer: JSON_OUTAGE,
        asked: [],
      });
    });
  }
});

describe("requireEnrollment step-up memory", () => {
  const stepUp: AuthFactorResolution = { status: "step-up-required", kinds: ["totp-app"] };

  it("admits a session that already completed its step-up, so a standing demand is not an infinite redirect", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() });
    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("still demands a step-up from a session that has not completed one", async () => {
    expect((await protectedApp(stepUp, {}).request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("demands it again once the completed step-up is older than its configured lifetime", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() - 60_000 }, 30_000);
    expect((await app.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("keeps admitting while the completed step-up is inside that lifetime", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() - 5_000 }, 30_000);
    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("demands it again past `AUTH_STEP_UP_MAX_MS` when no lifetime is configured", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() - AUTH_STEP_UP_MAX_MS - 60_000 });
    expect((await app.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("lasts the session when the lifetime is `null`", async () => {
    const app = protectedApp(stepUp, { stepUpAt: 1 }, null);
    expect(await (await app.request("/account/passkeys")).text()).toBe("passkeys");
  });

  it("counts a mark dated into the future for nothing, rather than satisfying every window until the clock catches up", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() + 3_600_000 }, 30_000);
    expect((await app.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });

  it("counts a future mark for nothing even with no configured lifetime", async () => {
    const app = protectedApp(stepUp, { stepUpAt: Date.now() + 3_600_000 });
    expect((await app.request("/account/passkeys")).headers.get("location")).toBe("/auth/verify?next=%2Faccount%2Fpasskeys");
  });
});

function enrollmentApp(resolution: AuthFactorResolution, seed: SessionSeed = {}) {
  const factors = perRequest(createFakeFactors(resolution));
  return guardedApp(
    [requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]), factors)), requirePendingEnrollment({ factors, ...enrollment })],
    { userId: "u1", ...seed },
  );
}

describe("requirePendingEnrollment", () => {
  it("admits a user who genuinely owes an enrollment", async () => {
    expect(
      await (await enrollmentApp({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }).request("/auth/enroll/passkey")).text(),
    ).toBe("enroll");
  });

  it("sends a session owing a step-up to verify, so a compromised primary factor cannot mint the second one", async () => {
    const res = await enrollmentApp({ status: "step-up-required", kinds: ["totp-app"] }).request("/auth/enroll/passkey");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify?next=%2Fauth%2Fenroll%2Fpasskey");
  });

  it("answers its own step-up redirect with 303, behind a `clearsStepUp` require-auth", async () => {
    const factors = perRequest(createFakeFactors({ status: "step-up-required", kinds: ["totp-app"] }));
    const app = guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requirePendingEnrollment({ factors, ...enrollment }),
      ],
      { userId: "u1" },
    );
    const res = await app.request("/auth/enroll/passkey");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/verify");
  });

  it("sends a settled user off the enrollment page rather than leaving it reachable", async () => {
    const res = await enrollmentApp({ status: "satisfied" }).request("/auth/enroll/passkey");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/passkeys");
  });

  const offOrigin = ["https://evil.example/", "//evil.example/", "/\\evil.example/", "javascript:alert(1)"];

  it("sends a settled user on to the same-origin `next` the enrollment page carried, and to the settled path for an off-origin one", async () => {
    const at = async (next: string) =>
      (await enrollmentApp({ status: "satisfied" }).request(`/auth/enroll/passkey?next=${encodeURIComponent(next)}`)).headers.get("location");
    expect(await at("/app/dashboard?client_id=app&state=s1")).toBe("/app/dashboard?client_id=app&state=s1");
    for (const next of offOrigin) expect(await at(next)).toBe("/account/passkeys");
  });

  it("hands the same-origin `next` the enrollment page carried on to verify, and drops an off-origin one", async () => {
    const factors = perRequest(createFakeFactors({ status: "step-up-required", kinds: ["totp-app"] }));
    const app = guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requirePendingEnrollment({ factors, ...enrollment }),
      ],
      { userId: "u1" },
    );
    const at = async (next: string) => (await app.request(`/auth/enroll/passkey?next=${encodeURIComponent(next)}`)).headers.get("location");
    expect(await at("/app/dashboard?client_id=app&state=s1")).toBe("/auth/verify?next=%2Fapp%2Fdashboard%3Fclient_id%3Dapp%26state%3Ds1");
    for (const next of offOrigin) expect(await at(next)).toBe("/auth/verify");
  });

  it("admits a session that owes a step-up it has already completed and now owes an enrollment", async () => {
    const app = enrollmentApp({ status: "enrollment-required", kinds: ["passkey"], stepUpKinds: [] }, { stepUpAt: Date.now() });
    expect(await (await app.request("/auth/enroll/passkey")).text()).toBe("enroll");
  });

  const owedBesideHeld: AuthFactorResolution = { status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: ["recovery-code"] };

  it("sends an owed enrollment to verify while the account holds a confirmed factor this session has not proved", async () => {
    const res = await enrollmentApp(owedBesideHeld).request("/auth/enroll/passkey");
    expect({ status: res.status, location: res.headers.get("location"), body: await res.text() }).toEqual({
      status: 303,
      location: "/auth/verify?next=%2Fauth%2Fenroll%2Fpasskey",
      body: "",
    });
  });

  const pendingBehindWindow = (stepUpAt: number) => {
    const factors = perRequest(createFakeFactors(owedBesideHeld));
    return guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requirePendingEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: 30_000 }),
      ],
      { userId: "u1", stepUpAt },
    );
  };

  it("sends that enrollment to verify when the mark is older than the configured lifetime", async () => {
    const res = await pendingBehindWindow(Date.now() - 60_000).request("/auth/enroll/passkey");
    expect(locationOf(res)).toEqual({ status: 303, location: "/auth/verify" });
  });

  it("sends that enrollment to verify when the mark is dated into the future", async () => {
    const res = await pendingBehindWindow(Date.now() + 3_600_000).request("/auth/enroll/passkey");
    expect(locationOf(res)).toEqual({ status: 303, location: "/auth/verify" });
  });

  it("admits that enrollment while the mark is inside the configured lifetime", async () => {
    expect(await (await pendingBehindWindow(Date.now() - 5_000).request("/auth/enroll/passkey")).text()).toBe("enroll");
  });

  it("admits that enrollment once the session has proved the factor it holds", async () => {
    const app = enrollmentApp(owedBesideHeld, { stepUpAt: Date.now() });
    expect(await (await app.request("/auth/enroll/passkey")).text()).toBe("enroll");
  });

  it("refuses when the registry cannot read its store", async () => {
    const app = guardedApp(
      [
        requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]), perRequest(unavailableFactors))),
        requirePendingEnrollment({ factors: perRequest(unavailableFactors), ...enrollment }),
      ],
      { userId: "u1" },
    );
    expect((await app.request("/auth/enroll/passkey")).status).toBe(503);
  });

  it("refuses a `json` group owing a step-up, or owing nothing, with 403 and a body rather than a redirect", async () => {
    const answers = [];
    for (const factors of [stepUpOwed, satisfied]) {
      const app = guardedApp(
        [
          requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
          requirePendingEnrollment({ factors, ...enrollment, medium: "json" }),
        ],
        { userId: "u1" },
      );
      answers.push(await typedBodyOf(await app.request("/auth/enroll/passkey")));
    }
    const type = "application/json; charset=utf-8";
    expect(answers).toEqual([
      { status: 403, type, body: '{"error":"This account owes a step-up verification."}' },
      { status: 403, type, body: '{"error":"This account owes no factor enrollment."}' },
    ]);
  });

  it("reads the forwarded return-to under its own `returnParam`", async () => {
    const guard = requirePendingEnrollment({ factors: satisfied, ...enrollment, returnParam: "back" });
    const app = guardedApp([requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]))), guard], { userId: "u1" });
    expect(locationOf(await app.request("/auth/enroll/passkey?next=%2Fwrong&back=%2Fnotes"))).toEqual({ status: 303, location: "/notes" });
  });

  it("throws when no identity was established", () => {
    const context = new RequestContext(new Request("http://localhost/auth/enrol/passkey"));
    expect(requirePendingEnrollment({ factors: satisfied, ...enrollment })(context, async () => new Response("ok"))).rejects.toThrow(
      "auth/web guard: no identity on this request — `requireAuth` must run before `requirePendingEnrollment`, which reads the identity it establishes.",
    );
  });
});

describe("requireFreshStepUp", () => {
  const HOUR = 3_600_000;
  const owing: AuthFactorResolution = { status: "step-up-required", kinds: ["totp-app"] };

  it("takes only the window, clock, medium, step-up path, return parameter and refusal hook at bun check, so no caller wires a registry it never asks", () => {
    // @ts-expect-error — `factors` is not an option of this guard
    const withRegistry = () => requireFreshStepUp({ factors: satisfied, stepUpPath: enrollment.stepUpPath });
    // @ts-expect-error — `settledPath` is not an option of this guard
    const withSettled = () => requireFreshStepUp({ settledPath: enrollment.settledPath, stepUpPath: enrollment.stepUpPath });
    expect([withRegistry, withSettled]).toHaveLength(2);
  });

  function freshApp(seed: SessionSeed, freshStepUpMaxAgeMs?: number | null, resolution: AuthFactorResolution = owing) {
    const factors = perRequest(createFakeFactors(resolution));
    return guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })]), factors), clearsStepUp: true }),
        requireFreshStepUp({ ...enrollment, ...(freshStepUpMaxAgeMs === undefined ? {} : { freshStepUpMaxAgeMs }) }),
      ],
      seed,
    );
  }

  it("refuses a state-changing request whose mark is older than the window, and admits a fresh one", async () => {
    const stale = await freshApp({ userId: "u1", stepUpAt: Date.now() - 2 * HOUR }, HOUR).request("/account/passkeys", { method: "POST" });
    expect(stale.status).toBe(303);
    expect(stale.headers.get("location")).toBe("/auth/verify");

    const fresh = await freshApp({ userId: "u1", stepUpAt: Date.now() - 1_000 }, HOUR).request("/account/passkeys", { method: "POST" });
    expect(await fresh.text()).toBe("enrolled");
  });

  it("admits a recovery-code step-up exactly as a step-up by any other kind of the same age, and refuses every one once stale", async () => {
    const kinds = ["recovery-code", "passkey", "totp-app", "email-otp"] as const;
    const answers = async (stepUpAt: number) =>
      Promise.all(
        kinds.map(async (stepUpKind) =>
          locationOf(await freshApp({ userId: "u1", stepUpAt, stepUpKind }, HOUR).request("/account/passkeys", { method: "POST" })),
        ),
      );
    expect({ fresh: await answers(Date.now() - 1_000), stale: await answers(Date.now() - 2 * HOUR) }).toEqual({
      fresh: kinds.map(() => ({ status: 200, location: null })),
      stale: kinds.map(() => ({ status: 303, location: "/auth/verify" })),
    });
  });

  it("admits a safe method whatever the mark, so the page offering the action stays reachable", async () => {
    const unmarked = await freshApp({ userId: "u1" }, HOUR).request("/account/passkeys");
    expect(await unmarked.text()).toBe("passkeys");

    const stale = await freshApp({ userId: "u1", stepUpAt: Date.now() - 2 * HOUR }, HOUR).request("/account/passkeys", { method: "GET" });
    expect(await stale.text()).toBe("passkeys");
  });

  it("demands a step-up inside 15 minutes when no window is configured", async () => {
    const stale = await freshApp({ userId: "u1", stepUpAt: Date.now() - 900_000 - 1 }).request("/account/passkeys", { method: "POST" });
    expect(stale.status).toBe(303);
    const fresh = await freshApp({ userId: "u1", stepUpAt: Date.now() - 900_000 + 5_000 }).request("/account/passkeys", { method: "POST" });
    expect(await fresh.text()).toBe("enrolled");
  });

  it("demands nothing when the window is `null`, which is the one way to opt out", async () => {
    const res = await freshApp({ userId: "u1" }, null).request("/account/passkeys", { method: "POST" });
    expect(await res.text()).toBe("enrolled");
  });

  it("treats a session that never stepped up as stale, rather than as having nothing to be stale", async () => {
    const res = await freshApp({ userId: "u1" }, HOUR).request("/account/passkeys", { method: "POST" });
    expect(res.status).toBe(303);
  });

  it("holds a single-factor session to the window on email change, factor add and an admin mutation, and admits it after a fresh proof", async () => {
    const single = (seed: SessionSeed) => {
      const app = freshApp(seed, HOUR, { status: "satisfied" });
      mapHandler(app, "POST", "/account/email", () => new Response("email"));
      mapHandler(app, "POST", "/admin/users/:id", () => new Response("updated"));
      return app;
    };
    const requests = [
      ["/account/email", { method: "POST" }],
      ["/account/passkeys", { method: "POST" }],
      ["/admin/users/u2", { method: "POST" }],
    ] as const;
    const answers = async (seed: SessionSeed) =>
      Promise.all(requests.map(async ([path, init]) => locationOf(await single(seed).request(path, init))));

    expect(await answers({ userId: "u1", signedInAt: Date.now() - 2 * HOUR })).toEqual(
      requests.map(() => ({ status: 303, location: "/auth/verify" })),
    );
    expect(await answers({ userId: "u1", signedInAt: Date.now() - 2 * HOUR, stepUpAt: Date.now() - 2 * HOUR })).toEqual(
      requests.map(() => ({ status: 303, location: "/auth/verify" })),
    );
    expect(await answers({ userId: "u1", signedInAt: Date.now() - 2 * HOUR, stepUpAt: Date.now() - 1_000 })).toEqual(
      requests.map(() => ({ status: 200, location: null })),
    );
  });

  it("sends a stale mark to verify behind `requireEnrollment`, the one guard of the stack that asks the registry", async () => {
    const factors = recordingFactors(owing);
    const app = guardedApp(
      [
        requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]), perRequest(factors))),
        requireEnrollment({ factors: perRequest(factors), ...enrollment }),
        requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: HOUR }),
      ],
      { userId: "u1", stepUpAt: Date.now() - 2 * HOUR },
    );
    const res = await app.request("/account/passkeys", { method: "POST" });
    expect(res.status).toBe(303);
    expect(factors.calls).toEqual(["u1"]);
  });

  it("holds the admin group's `POST /admin/users/:id` to a fresh mark, and admits it once the session steps up", async () => {
    const app = (seed: SessionSeed) => {
      const built = guardedApp(
        [
          requireAuth(guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })]), perRequest(createFakeFactors(owing)))),
          requireEnrollment({ factors: perRequest(createFakeFactors(owing)), ...enrollment }),
          requireAdmin(),
          requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: HOUR }),
        ],
        seed,
      );
      mapHandler(built, "POST", "/admin/users/:id", () => new Response("updated"));
      return built;
    };

    const stale = await app({ userId: "u1", stepUpAt: Date.now() - 2 * HOUR }).request("/admin/users/u2", { method: "POST" });
    expect(stale.status).toBe(303);
    expect(stale.headers.get("location")).toBe("/auth/verify");

    const marked = await app({ userId: "u1", stepUpAt: Date.now() - 1_000 }).request("/admin/users/u2", { method: "POST" });
    expect(await marked.text()).toBe("updated");
  });

  it("refuses a `json` group with a body rather than a redirect a controller cannot read", async () => {
    const factors = perRequest(createFakeFactors(owing));
    const app = guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true, medium: "json" }),
        requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: HOUR, medium: "json" }),
      ],
      { userId: "u1" },
    );
    const res = await app.request("/account/passkeys", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This change needs a fresh verification." });
  });

  function hookedApp(onRefuse: RefuseHook | undefined, extra: readonly Parameters<Forge["use"]>[1][] = [], medium?: "json") {
    const factors = perRequest(createFakeFactors(owing));
    return guardedApp(
      [
        ...extra,
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requireFreshStepUp({
          ...enrollment,
          freshStepUpMaxAgeMs: HOUR,
          ...(onRefuse === undefined ? {} : { onRefuse }),
          ...(medium === undefined ? {} : { medium }),
        }),
      ],
      { userId: "u1", stepUpAt: Date.now() - 2 * HOUR },
    );
  }

  function recordingHook(answer: (c: { url: URL }) => Response | undefined): { readonly hook: RefuseHook; readonly seen: Refusal[] } {
    const seen: Refusal[] = [];
    return { seen, hook: (c, refusal) => (seen.push(refusal), answer(c)) };
  }

  it("hands its own onRefuse the step-up refusal, and answers with the page it renders in place of the redirect", async () => {
    const { hook, seen } = recordingHook((c) => new Response(`verify again from ${c.url.pathname}`, { status: 403 }));
    const res = await hookedApp(hook).request("/account/passkeys", { method: "POST" });
    expect([res.status, res.headers.get("location"), await res.text(), seen]).toEqual([
      403,
      null,
      "verify again from /account/passkeys",
      [{ guard: "step-up", status: 403, reason: "stale", returnTo: null }],
    ]);
  });

  it("hands an htmx request's page as returnTo, the path the redirect would return to", async () => {
    const { hook, seen } = recordingHook(() => undefined);
    const res = await hookedApp(hook).request("/account/passkeys", {
      method: "POST",
      headers: { "hx-request": "true", "hx-current-url": "http://localhost/account/passkeys?tab=keys" },
    });
    expect([hxAnswerOf(res), seen]).toEqual([
      { status: 204, location: null, redirect: "/auth/verify?next=%2Faccount%2Fpasskeys%3Ftab%3Dkeys" },
      [{ guard: "step-up", status: 403, reason: "stale", returnTo: "/account/passkeys?tab=keys" }],
    ]);
  });

  it("redirects to the step-up path as before when its onRefuse declines", async () => {
    const { hook, seen } = recordingHook(() => undefined);
    const res = await hookedApp(hook).request("/account/passkeys", { method: "POST" });
    expect([locationOf(res), seen.length]).toEqual([{ status: 303, location: "/auth/verify" }, 1]);
  });

  it("asks no chain hook, so one answering every refusal leaves the redirect alone", async () => {
    const { hook, seen } = recordingHook(() => new Response("generic refusal", { status: 403 }));
    const res = await hookedApp(undefined, [publishRefuseHook(hook)]).request("/account/passkeys", { method: "POST" });
    expect([locationOf(res), seen]).toEqual([{ status: 303, location: "/auth/verify" }, []]);
  });

  it("writes no security.step-up.refused line for a stale POST it redirects, under a published chain hook", async () => {
    const capture = captureLogs();
    const { hook } = recordingHook(() => new Response("generic refusal", { status: 403 }));
    const res = await hookedApp(undefined, [logInto(capture), publishRefuseHook(hook)]).request("/account/passkeys", { method: "POST" });
    expect([locationOf(res), capture.records]).toEqual([{ status: 303, location: "/auth/verify" }, []]);
  });

  it("answers a json group's body without asking its onRefuse", async () => {
    const { hook, seen } = recordingHook(() => new Response("page", { status: 403 }));
    const res = await hookedApp(hook, [], "json").request("/account/passkeys", { method: "POST" });
    expect([res.status, await res.json(), seen]).toEqual([403, { error: "This change needs a fresh verification." }, []]);
  });

  it("asks its onRefuse nothing for a fresh mark or a safe method", async () => {
    const { hook, seen } = recordingHook(() => new Response("page", { status: 403 }));
    const factors = perRequest(createFakeFactors(owing));
    const app = guardedApp(
      [
        requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }),
        requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: HOUR, onRefuse: hook }),
      ],
      { userId: "u1", stepUpAt: Date.now() - 1_000 },
    );
    const fresh = await app.request("/account/passkeys", { method: "POST" });
    const read = await hookedApp(hook).request("/account/passkeys");
    expect([await fresh.text(), await read.text(), seen]).toEqual(["enrolled", "passkeys", []]);
  });

  it("refuses a window no mark could be inside, at construction", () => {
    expect(() => requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: 999 })).toThrow(
      "requireFreshStepUp: freshStepUpMaxAgeMs is 999, below the 1000-millisecond floor",
    );
  });
});

const UNENTERABLE_CODE =
  "defineApproval: `code` answered a value the prompt can never accept — configure 1 to 512 characters with no line break and no space at either end; a secret read from a file often ends in a newline.";

describe("approvalCode", () => {
  it("answers the configured code, and nothing for an absent or empty one", async () => {
    const seen: (string | undefined)[] = [];
    for (const code of [undefined, "", "code"]) {
      const approval = createFakeApproval({ code: () => code });
      const capture: Parameters<Forge["use"]>[1] = (context, next) => {
        seen.push(approvalCode(context, approval));
        return next();
      };
      await guardedApp([capture]).request("/admin/users");
    }
    expect(seen).toEqual([undefined, undefined, "code"]);
  });

  it.each([
    ["a trailing newline", "code\n"],
    ["a leading space", " code"],
    ["only spaces", "   "],
    ["a line break inside it", "co\nde"],
    ["513 characters", "c".repeat(513)],
  ])("fails the approved route with an error naming `code` for a configured code of %s, which no one could enter", async (_label, code) => {
    const app = guardedApp([requireApproval(createFakeApproval({ code: () => code }))]);
    app.setOnError((error) => new Response(error instanceof Error ? error.message : "", { status: 500 }));
    expect(await bodyOf(await app.request("/admin/users"))).toEqual({ status: 500, body: UNENTERABLE_CODE });
  });

  it("admits a code of 512 characters, one holding an inner space, and one holding a non-ASCII letter", async () => {
    const codes = ["c".repeat(512), "two words", "clé"];
    const statuses = [];
    for (const code of codes) {
      statuses.push((await guardedApp([requireApproval(createFakeApproval({ code: () => code }))]).request("/admin/users")).status);
    }
    expect(statuses).toEqual([302, 302, 302]);
  });
});

const retiredSecret = "2e67c1fc3d0ec0a327d703be18be360021907809c836f6e5a6b543791c711e40";
const activeSecret = "e81cf59a0a3c12928819f5ddc4b0c634547b5f2de5fdb12d8153d69ab79b3b14";
const retiredRing = await importKeyRing([retiredSecret]);

function approvedUnder(ring: KeyRing): Parameters<Forge["use"]>[1] {
  return async (context, next) => {
    markApproval(sessionCtx.get(context), { presentedAt: Date.now(), digest: await signApprovalCode(ring, FAKE_APPROVAL_CODE) });
    return next();
  };
}

describe("authStepUpOwed", () => {
  it("holds a demanded step-up as owed where no guard set a window, however fresh the mark", () => {
    const demanded: AuthFactorResolution = { status: "step-up-required", kinds: ["totp-app"] };
    const at = Date.now();
    expect([
      authStepUpOwed(demanded, at, undefined),
      authStepUpOwed(demanded, at, { maxAgeMs: undefined, now: at }),
      authStepUpOwed({ status: "satisfied" }, null, undefined),
    ]).toEqual([true, false, false]);
  });
});

describe("requireApproval", () => {
  it("answers 404 on every method while no code is configured, an empty one included", async () => {
    const statuses = [];
    for (const code of [undefined, ""]) {
      const app = guardedApp([requireApproval(createFakeApproval({ code: () => code }))]);
      statuses.push(await bodyOf(await app.request("/admin/users")), await bodyOf(await app.request("/account/passkeys", { method: "POST" })));
    }
    const absent = { status: 404, body: "Not Found" };
    expect(statuses).toEqual([absent, absent, absent, absent]);
  });

  it("sends an unapproved GET to the prompt, carrying the path it asked for", async () => {
    const res = await guardedApp([requireApproval(createFakeApproval())]).request("/admin/users?q=ada");
    expect(locationOf(res)).toEqual({ status: 302, location: "/approve?next=%2Fadmin%2Fusers%3Fq%3Dada" });
  });

  it("sends an unapproved mutation to the prompt with a 303 and no return-to, since nothing answers a GET there", async () => {
    const res = await guardedApp([requireApproval(createFakeApproval())]).request("/account/passkeys", { method: "POST" });
    expect(locationOf(res)).toEqual({ status: 303, location: "/approve" });
  });

  it("returns an unapproved htmx mutation to the page it was sent from", async () => {
    const headers = { "HX-Request": "true", "HX-Current-URL": "http://localhost/account/passkeys?tab=2" };
    const res = await guardedApp([requireApproval(createFakeApproval())]).request("/account/passkeys", { method: "POST", headers });
    expect(hxAnswerOf(res)).toEqual({ status: 204, location: null, redirect: "/approve?next=%2Faccount%2Fpasskeys%3Ftab%3D2" });
  });

  it("refuses an unapproved request to a json group with a body rather than a redirect", async () => {
    const res = await guardedApp([requireApproval(createFakeApproval(), { medium: "json" })]).request("/account/passkeys", { method: "POST" });
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 403, body: { error: "This needs an administrator's approval." } });
  });

  it("answers a json group 404 with a JSON body while no code is configured", async () => {
    const app = guardedApp([requireApproval(createFakeApproval({ code: () => undefined }), { medium: "json" })]);
    expect(await typedBodyOf(await app.request("/admin/users"))).toEqual({
      status: 404,
      type: "application/json; charset=utf-8",
      body: '{"error":"Not Found"}',
    });
  });

  it("throws when no session middleware ran", async () => {
    const app = new Forge();
    app.setOnError((thrown) => new Response(thrown.message, { status: 500 }));
    app.use("*", requireApproval(createFakeApproval()));
    mapHandler(app, "GET", "/admin/users", () => new Response("users"));
    expect(await bodyOf(await app.request("/admin/users"))).toEqual({ status: 500, body: NO_SESSION });
  });

  it("admits a session approved inside the window, on both methods", async () => {
    const app = guardedApp([approvedSession(), requireApproval(createFakeApproval())]);
    expect([await (await app.request("/admin/users")).text(), await (await app.request("/account/passkeys", { method: "POST" })).text()]).toEqual([
      "users",
      "enrolled",
    ]);
  });

  it("refuses an approval once its window has run out", async () => {
    const app = guardedApp([approvedSession(Date.now() - 60_000), requireApproval(createFakeApproval({ ttlMs: 60_000 }))]);
    expect(locationOf(await app.request("/admin/users"))).toEqual({ status: 302, location: "/approve?next=%2Fadmin%2Fusers" });
  });

  it("refuses an approval dated into the future, which would otherwise outlast every window", async () => {
    const app = guardedApp([approvedSession(Date.now() + 60_000), requireApproval(createFakeApproval())]);
    expect(locationOf(await app.request("/admin/users"))).toEqual({ status: 302, location: "/approve?next=%2Fadmin%2Fusers" });
  });

  it("admits an approval signed under a key the ring has rotated off active but still holds", async () => {
    const rotated = await importKeyRing([activeSecret, retiredSecret]);
    const app = guardedApp([approvedUnder(retiredRing), requireApproval(createFakeApproval({ ring: () => rotated }))]);
    expect(await (await app.request("/admin/users")).text()).toBe("users");
  });

  it("refuses an approval signed under a key the ring no longer holds", async () => {
    const dropped = await importKeyRing([activeSecret]);
    const app = guardedApp([approvedUnder(retiredRing), requireApproval(createFakeApproval({ ring: () => dropped }))]);
    expect(locationOf(await app.request("/admin/users"))).toEqual({ status: 302, location: "/approve?next=%2Fadmin%2Fusers" });
  });

  it("refuses a session whose approval digest is malformed, sending it to the prompt rather than failing", async () => {
    const valid = await signApprovalCode(retiredRing, FAKE_APPROVAL_CODE);
    const [kid = "", mac = ""] = valid.split(".");
    const malformed = [
      "no-separator",
      `.${mac}`,
      `${kid}.`,
      // `!` is outside the base64url alphabet, so the MAC never decodes.
      `${kid}.!!!!`,
      `${kid}.${mac.slice(0, -4)}`,
      `${kid}.${mac}.${mac}`,
    ];
    const answers = [];
    for (const digest of malformed) {
      const stamp: Parameters<Forge["use"]>[1] = (context, next) => {
        sessionCtx.get(context).set(APPROVAL_SESSION_KEY, Date.now());
        sessionCtx.get(context).set(APPROVAL_CODE_SESSION_KEY, digest);
        return next();
      };
      const app = guardedApp([stamp, requireApproval(createFakeApproval({ ring: () => retiredRing }))]);
      answers.push(locationOf(await app.request("/admin/users")));
    }
    expect(answers).toEqual(malformed.map(() => ({ status: 302, location: "/approve?next=%2Fadmin%2Fusers" })));
  });
});

describe("the approval digest known answer", () => {
  const DIGEST = "iFsxdwVF.dtAKxJD4oi5avV9e-JQXRpgMTwNIn4B6zxrIf_Yvow4";

  it("accepts a kid.mac digest pinned from this release for its code, and refuses it for another", async () => {
    expect(retiredRing.activeKeyId).toBe("iFsxdwVF");
    expect([
      await approvalCodeMatches(retiredRing, DIGEST, "known-answer-code"),
      await approvalCodeMatches(retiredRing, DIGEST, "another-code"),
    ]).toEqual([true, false]);
  });
});

describe("authFreshStepUpWindow", () => {
  const CLOCK = 5_000_000;

  function windowApp(guards: readonly Parameters<Forge["use"]>[1][]) {
    const seen: unknown[] = [];
    const app = guardedApp(guards, { userId: "u1", stepUpAt: CLOCK - 1_000 });
    const record = (context: Parameters<typeof authFreshStepUpWindow>[0]) => {
      seen.push(authFreshStepUpWindow(getAppContext(context)));
      return new Response("recorded");
    };
    mapHandler(app, "GET", "/account/window", record);
    mapHandler(app, "POST", "/account/window", record);
    return { seen, app };
  }

  const stack = (fresh: { freshStepUpMaxAgeMs?: number | null }) => [
    requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()]))),
    requireFreshStepUp({ ...enrollment, now: () => CLOCK, ...fresh }),
  ];

  const cases: readonly { label: string; fresh: { freshStepUpMaxAgeMs?: number | null }; expected: unknown }[] = [
    { label: "the configured window", fresh: { freshStepUpMaxAgeMs: 60_000 }, expected: { maxAgeMs: 60_000, now: CLOCK } },
    { label: "fifteen minutes when none is configured", fresh: {}, expected: { maxAgeMs: 15 * 60_000, now: CLOCK } },
    { label: "an unbounded window for `null`", fresh: { freshStepUpMaxAgeMs: null }, expected: { maxAgeMs: undefined, now: CLOCK } },
  ];

  for (const { label, fresh, expected } of cases) {
    it(`returns ${label} on the guard's clock, for a safe and a state-changing request alike`, async () => {
      const { seen, app } = windowApp(stack(fresh));
      const answers = [
        await (await app.request("/account/window")).text(),
        await (await app.request("/account/window", { method: "POST" })).text(),
      ];
      expect({ answers, seen }).toStrictEqual({ answers: ["recorded", "recorded"], seen: [expected, expected] });
    });
  }

  it("returns `undefined` when `requireFreshStepUp` did not run", async () => {
    const { seen, app } = windowApp([requireAuth(guardOptions(createFakeSessions([createFakeAuthUser()])))]);
    await app.request("/account/window", { method: "POST" });
    expect(seen).toStrictEqual([undefined]);
  });
});

describe("stepUpHolds", () => {
  const cases: readonly { label: string; stepUpAt: number | null; maxAgeMs: number | undefined; expected: boolean }[] = [
    { label: "no mark, even under an unbounded window", stepUpAt: null, maxAgeMs: undefined, expected: false },
    { label: "a mark written this instant", stepUpAt: 10_000, maxAgeMs: 1_000, expected: true },
    { label: "a mark one millisecond inside the window", stepUpAt: 9_001, maxAgeMs: 1_000, expected: true },
    { label: "a mark exactly as old as the window", stepUpAt: 9_000, maxAgeMs: 1_000, expected: false },
    { label: "a mark dated into the future", stepUpAt: 10_001, maxAgeMs: 1_000, expected: false },
    { label: "a mark dated into the future under an unbounded window", stepUpAt: 10_001, maxAgeMs: undefined, expected: false },
    { label: "an arbitrarily old mark under an unbounded window", stepUpAt: 0, maxAgeMs: undefined, expected: true },
  ];

  for (const { label, stepUpAt, maxAgeMs, expected } of cases) {
    it(`answers ${expected} for ${label}`, () => {
      expect(stepUpHolds(stepUpAt, maxAgeMs, 10_000)).toBe(expected);
    });
  }
});

describe("the enrollment guards' redirects to an htmx request", () => {
  const HX = { "HX-Request": "true" };
  const stepUp: AuthFactorResolution = { status: "step-up-required", kinds: ["totp-app"] };

  function behindAuth(guard: Parameters<Forge["use"]>[1], factors: () => FakeRegistry, seed: SessionSeed = { userId: "u1" }): Forge {
    return guardedApp([requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()]), factors), clearsStepUp: true }), guard], seed);
  }

  it("navigates a stale `requireFreshStepUp` POST to verify with HX-Redirect, and a plain one with 303", async () => {
    const factors = perRequest(createFakeFactors(stepUp));
    const app = behindAuth(requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: 60_000 }), factors, {
      userId: "u1",
      stepUpAt: Date.now() - 120_000,
    });
    const answers = [
      hxAnswerOf(await app.request("/account/passkeys", { method: "POST", headers: HX })),
      hxAnswerOf(await app.request("/account/passkeys", { method: "POST" })),
    ];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify" },
      { status: 303, location: "/auth/verify", redirect: null },
    ]);
  });

  function staleStepUpApp(returnParam?: string): Forge {
    const factors = perRequest(createFakeFactors(stepUp));
    const guard = requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: 60_000, ...(returnParam === undefined ? {} : { returnParam }) });
    return behindAuth(guard, factors, { userId: "u1", stepUpAt: Date.now() - 120_000 });
  }

  it("returns a stale `requireFreshStepUp` htmx POST to the page it was sent from as `next`, and a plain one to a bare 303", async () => {
    const app = staleStepUpApp();
    const answers = [
      hxAnswerOf(
        await app.request("/account/passkeys", { method: "POST", headers: { ...HX, "HX-Current-URL": "http://localhost/notes/compose?draft=1" } }),
      ),
      hxAnswerOf(await app.request("/account/passkeys", { method: "POST" })),
    ];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify?next=%2Fnotes%2Fcompose%3Fdraft%3D1" },
      { status: 303, location: "/auth/verify", redirect: null },
    ]);
  });

  it("carries a stale `requireFreshStepUp` htmx POST's return-to under its own `returnParam`", async () => {
    const res = await staleStepUpApp("back").request("/account/passkeys", {
      method: "POST",
      headers: { ...HX, "HX-Current-URL": "http://localhost/notes" },
    });
    expect(hxAnswerOf(res)).toEqual({ status: 204, location: null, redirect: "/auth/verify?back=%2Fnotes" });
  });

  it("navigates a `requireEnrollment` owed enrollment to its enroll page with HX-Redirect, and a plain one with 303", async () => {
    const factors = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }));
    const app = behindAuth(requireEnrollment({ factors, ...enrollment }), factors);
    const answers = [hxAnswerOf(await app.request("/account/passkeys", { headers: HX })), hxAnswerOf(await app.request("/account/passkeys"))];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/enroll/totp" },
      { status: 303, location: "/auth/enroll/totp?next=%2Faccount%2Fpasskeys", redirect: null },
    ]);
  });

  it("navigates a `requireEnrollment` owed step-up to verify with HX-Redirect, and a plain one with 303", async () => {
    const factors = perRequest(createFakeFactors(stepUp));
    const app = behindAuth(requireEnrollment({ factors, ...enrollment }), factors);
    const answers = [hxAnswerOf(await app.request("/account/passkeys", { headers: HX })), hxAnswerOf(await app.request("/account/passkeys"))];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify" },
      { status: 303, location: "/auth/verify?next=%2Faccount%2Fpasskeys", redirect: null },
    ]);
  });

  it("navigates a settled user off `requirePendingEnrollment` with HX-Redirect, and a plain one with 303", async () => {
    const factors = satisfied;
    const app = behindAuth(requirePendingEnrollment({ factors, ...enrollment }), factors);
    const answers = [hxAnswerOf(await app.request("/auth/enroll/passkey", { headers: HX })), hxAnswerOf(await app.request("/auth/enroll/passkey"))];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/account/passkeys" },
      { status: 303, location: "/account/passkeys", redirect: null },
    ]);
  });

  it("navigates a `requirePendingEnrollment` owed step-up to verify with HX-Redirect, and a plain one with 303", async () => {
    const factors = perRequest(createFakeFactors(stepUp));
    const app = behindAuth(requirePendingEnrollment({ factors, ...enrollment }), factors);
    const answers = [hxAnswerOf(await app.request("/auth/enroll/passkey", { headers: HX })), hxAnswerOf(await app.request("/auth/enroll/passkey"))];
    expect(answers).toEqual([
      { status: 204, location: null, redirect: "/auth/verify" },
      { status: 303, location: "/auth/verify", redirect: null },
    ]);
  });

  it("still refuses an htmx request to a `json` group with a JSON 403 rather than HX-Redirect", async () => {
    const factors = perRequest(createFakeFactors(stepUp));
    const app = behindAuth(requireEnrollment({ factors, ...enrollment, medium: "json" }), factors);
    const res = await app.request("/account/passkeys", { headers: HX });
    expect(hxAnswerOf(res)).toEqual({ status: 403, location: null, redirect: null });
    expect(await res.json()).toEqual({ error: "This account owes a step-up verification." });
  });
});

describe("the enrollment guards taken together", () => {
  const stepUp: AuthFactorResolution = { status: "step-up-required", kinds: ["totp-app"] };

  it("leaves a step-up demand with exactly one way out, and it is not the enrollment page", async () => {
    const off = await protectedApp(stepUp).request("/account/passkeys");
    const enroll = await enrollmentApp(stepUp).request("/auth/enroll/passkey");
    expect([off.headers.get("location"), enroll.headers.get("location")]).toEqual([
      "/auth/verify?next=%2Faccount%2Fpasskeys",
      "/auth/verify?next=%2Fauth%2Fenroll%2Fpasskey",
    ]);
  });

  it("sends an owed enrollment to the one page that admits it, so the pair cannot loop", async () => {
    const owed: AuthFactorResolution = { status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] };
    expect((await protectedApp(owed).request("/account/passkeys")).headers.get("location")).toBe("/auth/enroll/totp?next=%2Faccount%2Fpasskeys");
    expect(await (await enrollmentApp(owed).request("/auth/enroll/passkey")).text()).toBe("enroll");
  });
});

describe("a mandatory factor against the real registry", () => {
  it("owes the same enrollment of an admin as of anyone, since no requirement is scoped to roles", async () => {
    const factors = createFakeFactorRegistry(["totp-app", "passkey"], ["totp-app"], createFakeFactorStore([]));
    const app = (isAdmin: boolean) =>
      guardedApp(
        [
          requireAuth(guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin })]), perRequest(factors))),
          requireEnrollment({ factors: perRequest(factors), ...enrollment }),
        ],
        { userId: "u1" },
      );

    const answers = await Promise.all(
      [true, false].map(async (isAdmin) => (await app(isAdmin).request("/account/passkeys")).headers.get("location")),
    );
    expect(answers).toEqual(["/auth/enroll/totp?next=%2Faccount%2Fpasskeys", "/auth/enroll/totp?next=%2Faccount%2Fpasskeys"]);
  });
});

function contextMatching(pattern: string): AppContext {
  const context = new RequestContext(new Request("http://localhost/"));
  matchedRoutePattern.set(context, pattern);
  return context as unknown as AppContext;
}

describe("createAuthGuards", () => {
  const origin = { allowedOrigins: ["https://app.example.com"] };

  const chain = {
    routes: { auth: authMap, account: accountMap, admin: adminMap },
    auth: guardOptions(createFakeSessions([createFakeAuthUser()])),
    enrollment: { factors: satisfied, ...enrollment },
    web: {},
    origin,
    rateLimit: FAKE_UNLIMITED_GROUPS,
  };

  const { origin: _omitted, ...rest } = chain;
  const chainWithoutOrigin = rest as typeof chain;

  function holdsOwnRoute(routes: AuthRouteMaps, path: readonly string[]): boolean {
    const [builder, ...segments] = path;
    let current: RouteMap | Route | undefined = routes[builder as keyof AuthRouteMaps];
    for (const key of segments) current = current instanceof Route ? undefined : current?.[key];
    return current !== undefined && !(current instanceof Route) && Object.values(current).some((value) => value instanceof Route);
  }

  function unlimited<Options extends { readonly routes: AuthRouteMaps; readonly groups?: readonly AuthRouteGroup[] }>(
    options: Options,
  ): Options & { readonly rateLimit: Readonly<Record<string, false>> } {
    const table = options.groups ?? AUTH_ROUTE_GROUPS;
    const keys = table.filter((group) => holdsOwnRoute(options.routes, group.path)).map((group) => [group.path.join("."), false] as const);
    return { ...options, rateLimit: Object.fromEntries(keys) };
  }

  it("throws when a group lists `require-admin` before the `require-auth` it reads", () => {
    expect(() =>
      createAuthGuards(unlimited({ ...chain, groups: [{ path: ["admin", "users"], guards: ["require-admin", "require-auth"], medium: "html" }] })),
    ).toThrow(
      "createAuthGuards: group `admin.users` lists `require-admin` without `require-auth` before it — that guard reads the identity `requireAuth` establishes, so in this order every request to the group fails instead of being authorized.",
    );
  });

  it("throws when a group lists `require-admin` with no `require-auth` at all", () => {
    expect(() =>
      createAuthGuards(unlimited({ ...chain, groups: [{ path: ["admin", "users"], guards: ["require-admin"], medium: "html" }] })),
    ).toThrow("createAuthGuards: group `admin.users` lists `require-admin` without `require-auth` before it");
  });

  it("lets a group list `require-approval` alone, because it reads the session and never the identity", () => {
    const { guards: groups } = createAuthGuards(
      unlimited({
        ...chain,
        approval: createFakeApproval(),
        routes: { account: flatAccountMap },
        groups: [{ path: ["account"], guards: ["require-approval"], medium: "html" }],
      }),
    );
    expect(groups.map((group) => group.guards?.length)).toEqual([2]);
  });

  function elevateApp(options: Partial<AuthGuardChainOptions>, seed: { readonly approved?: boolean; readonly anonymous?: boolean } = {}): Forge {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", async (context, next) => {
      if (seed.anonymous !== true)
        await establishAuthSession(sessionCtx.get(context), guardSeeder, "u1", Date.now(), Date.now(), { kind: "email-otp" });
      return next();
    });
    if (seed.approved === true) app.use("*", approvedSession());
    for (const group of createAuthGuards(unlimited({ ...chain, ...options })).guards) app.use([...group.paths], ...(group.guards ?? []));
    mapHandler(app, "GET", "/admin/elevate", () => new Response("elevate"));
    return app;
  }

  it("closes `admin.elevate` when no approval was passed: an anonymous visitor goes to sign-in, a signed-in one gets 404", async () => {
    const anonymous = await elevateApp({}, { anonymous: true }).request("/admin/elevate");
    const signedIn = await elevateApp({}).request("/admin/elevate");
    expect([locationOf(anonymous), { status: signedIn.status, body: await signedIn.text() }]).toEqual([
      { status: 302, location: "/auth/signin?next=%2Fadmin%2Felevate" },
      { status: 404, body: "Not Found" },
    ]);
  });

  it("hands `web.returnParam` to the enrollment guards, so an owed enrollment carries the return-to where the pages read it", async () => {
    const owed = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }));
    const app = elevateApp({ web: { returnParam: "return" }, enrollment: { factors: owed, ...enrollment } });
    expect(locationOf(await app.request("/admin/elevate"))).toEqual({ status: 303, location: "/auth/enroll/totp?return=%2Fadmin%2Felevate" });
  });

  describe("one return parameter, the web options'", () => {
    function backApp(factors: () => FakeRegistry, seed: { readonly anonymous?: boolean } = {}): Forge {
      const app = new Forge(nullLogger);
      app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
      app.use("*", async (context, next) => {
        const signedInAt = Date.now() - 7_200_000;
        if (seed.anonymous !== true)
          await establishAuthSession(sessionCtx.get(context), guardSeeder, "u1", signedInAt, signedInAt, { kind: "email-otp" });
        return next();
      });
      const options = { enrollment: { factors, ...enrollment }, web: { returnParam: "back" } };
      for (const group of createAuthGuards(unlimited({ ...chain, ...options })).guards) app.use([...group.paths], ...(group.guards ?? []));
      mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));
      mapHandler(app, "POST", "/account/sessions/revoke", () => new Response("revoked"));
      return app;
    }

    it("writes the return-to under it on every chain guard that writes one, and never under `next`", async () => {
      const owesEnrollment = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: [] }));
      const revoke = { method: "POST", headers: { origin: "https://app.example.com" } };
      expect({
        signin: locationOf(await backApp(satisfied, { anonymous: true }).request("/account/passkeys")),
        stepUp: locationOf(await backApp(stepUpOwed).request("/account/passkeys")),
        enrollment: locationOf(await backApp(owesEnrollment).request("/account/passkeys")),
        freshStepUp: locationOf(await backApp(satisfied).request("/account/sessions/revoke?back=%2Fnotes", revoke)),
        freshStepUpHx: hxAnswerOf(
          await backApp(satisfied).request("/account/sessions/revoke", {
            ...revoke,
            headers: { ...revoke.headers, "HX-Request": "true", "HX-Current-URL": "http://localhost/account/sessions" },
          }),
        ),
      }).toEqual({
        signin: { status: 302, location: "/auth/signin?back=%2Faccount%2Fpasskeys" },
        stepUp: { status: 303, location: "/auth/verify?back=%2Faccount%2Fpasskeys" },
        enrollment: { status: 303, location: "/auth/enroll/totp?back=%2Faccount%2Fpasskeys" },
        freshStepUp: { status: 303, location: "/auth/verify" },
        freshStepUpHx: { status: 204, location: null, redirect: "/auth/verify?back=%2Faccount%2Fsessions" },
      });
    });

    it("refuses a return parameter on `auth` or `enrollment`, and a chain without `web`, at bun check", () => {
      const { web: _web, ...withoutWeb } = chain;
      const { services } = chain.auth;
      // @ts-expect-error — the return parameter is the web options' alone
      const onAuth = (): AuthGuardChainOptions => ({ ...chain, auth: { services, signinPath: "/auth/signin", returnParam: "back" } });
      // @ts-expect-error — the return parameter is the web options' alone
      const onEnrollment = (): AuthGuardChainOptions => ({ ...chain, enrollment: { factors: satisfied, ...enrollment, returnParam: "back" } });
      // @ts-expect-error — `web` is required, so the guards cannot fall back to `next` apart from the pages
      const missing = (): AuthGuardChainOptions => ({ ...withoutWeb });
      const declared = (): AuthGuardChainOptions => ({ ...withoutWeb, web: { returnParam: "back" } });
      void [onAuth, onEnrollment, missing, declared];
    });
  });

  it("holds `admin.elevate` to the approval it was passed: the prompt first, the claim once approved", async () => {
    expect(locationOf(await elevateApp({ approval: createFakeApproval() }).request("/admin/elevate"))).toEqual({
      status: 302,
      location: "/approve?next=%2Fadmin%2Felevate",
    });
    expect(await (await elevateApp({ approval: createFakeApproval() }, { approved: true }).request("/admin/elevate")).text()).toBe("elevate");
  });

  it("ends an approval with the sign-out it was granted under: the pre-sign-out cookie, replayed, is sent to sign-in by `require-auth`", async () => {
    const sessions = createFakeAuthSessionStore([createFakeAuthUser()]);
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    for (const group of createAuthGuards(unlimited({ ...chain, auth: guardOptions(sessions), approval: createFakeApproval() })).guards) {
      app.use([...group.paths], ...(group.guards ?? []));
    }
    mapHandler(app, "GET", "/admin/elevate", () => new Response("elevate"));
    mapHandler(app, "GET", "/seed", async (context) => {
      const now = Date.now();
      await establishAuthSession(sessionCtx.get(context), sessions, "u1", now, now, { kind: "email-otp" });
      return approvedSession()(context, async () => new Response("seeded"));
    });
    mapHandler(app, "POST", "/signout", async (context) => {
      await clearAuthSession(sessionCtx.get(context), sessions);
      return new Response("signed out");
    });
    const cookieOf = (res: Response) => res.headers.getSetCookie()[0]?.split(";")[0] ?? "";

    const held = cookieOf(await app.request("/seed"));
    const approved = await app.request("/admin/elevate", { headers: { cookie: held } });
    const approvedAnswer = { status: approved.status, body: await approved.text() };
    await app.request("/signout", { method: "POST", headers: { cookie: held } });
    const replayed = await app.request("/admin/elevate", { headers: { cookie: held } });

    expect({ approved: approvedAnswer, replayed: locationOf(replayed) }).toEqual({
      approved: { status: 200, body: "elevate" },
      replayed: { status: 302, location: "/auth/signin?next=%2Fadmin%2Felevate" },
    });
  });

  function adminListApp(options: Partial<AuthGuardChainOptions>): Forge {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    app.use("*", async (context, next) => {
      const session = sessionCtx.get(context);
      const now = Date.now();
      await establishAuthSession(session, guardSeeder, "u1", now, now, { kind: "email-otp" });
      await markAuthStepUp(session, guardSeeder, now, now, "email-otp");
      return next();
    });
    for (const group of createAuthGuards(unlimited({ ...chain, ...options })).guards) app.use([...group.paths], ...(group.guards ?? []));
    mapHandler(app, "GET", "/admin/users", () => new Response("users"));
    return app;
  }

  it("refuses a non-administrator on `admin.users` with a plain-text 403 when the chain has no `onRefuse`", async () => {
    const res = await adminListApp({}).request("/admin/users");
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 403, body: "Forbidden" });
  });

  it("answers a non-administrator on `admin.users` with the chain's `onRefuse`, handed the admin refusal", async () => {
    const refusals: Refusal[] = [];
    const onRefuse = (c: { readonly url: URL }, refusal: Refusal) => (
      refusals.push(refusal),
      new Response(`admin only: ${c.url.pathname}`, { status: 403 })
    );
    const res = await adminListApp({ onRefuse }).request("/admin/users");
    expect({ status: res.status, body: await res.text(), refusals }).toEqual({
      status: 403,
      body: "admin only: /admin/users",
      refusals: [{ guard: "admin", status: 403 }],
    });
  });

  it("admits an administrator on `admin.users` past a chain carrying `onRefuse`", async () => {
    const onRefuse = () => new Response("admin only", { status: 403 });
    const res = await adminListApp({ auth: guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })])), onRefuse }).request(
      "/admin/users",
    );
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 200, body: "users" });
  });

  describe("`require-admin` on an `admin.users` group of each medium, behind a chain whose `onRefuse` renders an HTML page", () => {
    function adminGroupOf(medium: AuthMedium): Partial<AuthGuardChainOptions> {
      return {
        routes: { admin: { users: adminMap.users } },
        groups: [{ path: ["admin", "users"], guards: ["require-auth", "require-admin"], medium }],
      };
    }

    function recordingAdminPage() {
      const refusals: Refusal[] = [];
      const onRefuse: RefuseHook = (c, refusal) => (
        refusals.push(refusal),
        new Response(`<p>admin only: ${c.url.pathname}</p>`, { status: refusal.status, headers: { "content-type": "text/html" } })
      );
      return { refusals, onRefuse };
    }

    it("answers a non-administrator on the `json` group with a problem+json 403, never asking the HTML hook", async () => {
      const { refusals, onRefuse } = recordingAdminPage();
      const res = await adminListApp({ ...adminGroupOf("json"), onRefuse }).request("/admin/users");
      expect({ answer: await typedBodyOf(res), refusals }).toEqual({
        answer: { status: 403, type: "application/problem+json; charset=utf-8", body: '{"type":"about:blank","title":"Forbidden","status":403}' },
        refusals: [],
      });
    });

    it("answers a non-administrator on the `html` group through the HTML hook, handed the admin refusal", async () => {
      const { refusals, onRefuse } = recordingAdminPage();
      const res = await adminListApp({ ...adminGroupOf("html"), onRefuse }).request("/admin/users");
      expect({ answer: await typedBodyOf(res), refusals }).toEqual({
        answer: { status: 403, type: "text/html", body: "<p>admin only: /admin/users</p>" },
        refusals: [{ guard: "admin", status: 403 }],
      });
    });

    it("admits an administrator on the `json` group, never asking the HTML hook", async () => {
      const { refusals, onRefuse } = recordingAdminPage();
      const admin = guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })]));
      const res = await adminListApp({ ...adminGroupOf("json"), auth: admin, onRefuse }).request("/admin/users");
      expect({ answer: { status: res.status, body: await res.text() }, refusals }).toEqual({
        answer: { status: 200, body: "users" },
        refusals: [],
      });
    });
  });

  describe("a single-factor administrator on every state-changing account and admin route", () => {
    type Leaf = { readonly method: string; readonly pattern: { readonly source: string } };
    const leavesOf = (map: object): Leaf[] =>
      Object.values(map).flatMap((value: unknown) =>
        typeof value === "object" && value !== null && "method" in value ? [value as Leaf] : leavesOf(value as object),
      );
    const mutations = [...leavesOf(accountMap), ...leavesOf(adminMap)]
      .filter((leaf) => leaf.method !== "GET" && leaf !== accountMap.emailChangeConfirm.submit)
      .map((leaf) => ({ method: leaf.method as "POST" | "PATCH" | "DELETE", pattern: leaf.pattern.source }));
    const TO_VERIFY = { status: 303, location: "/auth/verify", body: "" };
    const STALE_JSON = { status: 403, location: null, body: JSON.stringify({ error: "This change needs a fresh verification." }) };

    function tableApp(stepUpAt: number | null, factors: () => FakeRegistry = satisfied) {
      const reached: string[] = [];
      const app = new Forge(nullLogger);
      app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
      app.use("*", async (context, next) => {
        const session = sessionCtx.get(context);
        const signedInAt = Date.now() - 7_200_000;
        await establishAuthSession(session, guardSeeder, "u1", signedInAt, signedInAt, { kind: "email-otp" });
        if (stepUpAt !== null) await markAuthStepUp(session, guardSeeder, stepUpAt, stepUpAt, "email-otp");
        return next();
      });
      app.use("*", approvedSession());
      const options = {
        auth: guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })]), factors),
        enrollment: { factors, ...enrollment },
        approval: createFakeApproval(),
      };
      for (const group of createAuthGuards(unlimited({ ...chain, ...options })).guards) app.use([...group.paths], ...(group.guards ?? []));
      for (const { method, pattern } of mutations) {
        mapHandler(app, method, pattern, () => (reached.push(`${method} ${pattern}`), new Response("reached")));
      }
      const answers = () =>
        Promise.all(
          mutations.map(async ({ method, pattern }) => {
            const res = await app.request(pattern.replace(":id", "x1"), { method, headers: { origin: "https://app.example.com" } });
            return [`${method} ${pattern}`, { status: res.status, location: res.headers.get("location"), body: await res.text() }] as const;
          }),
        );
      return { reached, answers };
    }

    const expectedRefusals = () =>
      mutations.map(({ method, pattern }) => [`${method} ${pattern}`, pattern.includes("/register/") ? STALE_JSON : TO_VERIFY] as const);

    it("refuses each one, reaching no handler, when the step-up is a minute past the window", async () => {
      const { reached, answers } = tableApp(Date.now() - AUTH_FRESH_STEP_UP_MS - 60_000);
      expect({ answers: await answers(), reached }).toEqual({ answers: expectedRefusals(), reached: [] });
    });

    it("refuses each one, reaching no handler, when the session never stepped up", async () => {
      const { reached, answers } = tableApp(null);
      expect({ answers: await answers(), reached }).toEqual({ answers: expectedRefusals(), reached: [] });
    });

    it("refuses each one, reaching no handler, while a mandatory factor is owed beside the one just stepped up with", async () => {
      const owed = perRequest(createFakeFactors({ status: "enrollment-required", kinds: ["totp-app"], stepUpKinds: ["recovery-code"] }));
      const { reached, answers } = tableApp(Date.now() - 1_000, owed);
      const OWED_JSON = { status: 403, location: null, body: '{"error":"This account still owes a factor enrollment."}' };
      const TO_ENROLL = { status: 303, location: "/auth/enroll/totp", body: "" };
      expect({ answers: await answers(), reached }).toEqual({
        answers: mutations.map(({ method, pattern }) => [`${method} ${pattern}`, pattern.includes("/register/") ? OWED_JSON : TO_ENROLL] as const),
        reached: [],
      });
    });

    it("reaches every handler once the step-up is fresh", async () => {
      const { reached, answers } = tableApp(Date.now() - 1_000);
      await answers();
      expect(reached.sort()).toEqual(mutations.map(({ method, pattern }) => `${method} ${pattern}`).sort());
    });
  });

  it("holds `users.clearLocks` behind `require-fresh-step-up`: a stale mark goes to verify unanswered, a fresh one reaches the handler", async () => {
    const HOUR = 3_600_000;
    const unlockAt = async (stepUpAt: number) => {
      const reached: string[] = [];
      const app = new Forge(nullLogger);
      app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
      app.use("*", async (context, next) => {
        const session = sessionCtx.get(context);
        const signedInAt = Date.now() - 3 * HOUR;
        await establishAuthSession(session, guardSeeder, "u1", signedInAt, signedInAt, { kind: "email-otp" });
        await markAuthStepUp(session, guardSeeder, stepUpAt, stepUpAt, "email-otp");
        return next();
      });
      const options = {
        auth: guardOptions(createFakeSessions([createFakeAuthUser({ isAdmin: true })])),
        enrollment: { ...chain.enrollment, freshStepUpMaxAgeMs: HOUR },
      };
      for (const group of createAuthGuards(unlimited({ ...chain, ...options })).guards) app.use([...group.paths], ...(group.guards ?? []));
      mapHandler(app, "POST", adminMap.users.clearLocks.pattern.source, () => (reached.push("cleared"), new Response("cleared")));
      const res = await app.request("/admin/users/u2/factors/unlock", { method: "POST", headers: { origin: "https://app.example.com" } });
      return { status: res.status, location: res.headers.get("location"), reached };
    };

    expect({ stale: await unlockAt(Date.now() - 2 * HOUR), fresh: await unlockAt(Date.now() - 1_000) }).toEqual({
      stale: { status: 303, location: "/auth/verify", reached: [] },
      fresh: { status: 200, location: null, reached: ["cleared"] },
    });
  });

  it("throws for every guard that reads the identity, not only `require-admin`", () => {
    for (const guard of ["require-enrollment", "require-pending-enrollment"] as const) {
      expect(() => createAuthGuards(unlimited({ ...chain, groups: [{ path: ["account"], guards: [guard], medium: "html" }] }))).toThrow(
        `createAuthGuards: group \`account\` lists \`${guard}\` without \`require-auth\` before it`,
      );
    }
  });

  it("throws when `resolve-auth` stands where `require-auth` must, before `require-admin`", () => {
    expect(() =>
      createAuthGuards(unlimited({ ...chain, groups: [{ path: ["admin", "users"], guards: ["resolve-auth", "require-admin"], medium: "html" }] })),
    ).toThrow("createAuthGuards: group `admin.users` lists `require-admin` without `require-auth` before it");
  });

  it("wires a group of `resolve-auth` alone, which needs no `require-auth` before it", () => {
    expect(() =>
      createAuthGuards(
        unlimited({ ...chain, routes: { account: flatAccountMap }, groups: [{ path: ["account"], guards: ["resolve-auth"], medium: "html" }] }),
      ),
    ).not.toThrow();
  });

  it("fails the request when the app mounted no session middleware ahead of the chain, rather than admitting it", async () => {
    const app = new Forge(nullLogger);
    app.setOnError((error) => new Response(error instanceof Error ? error.message : "", { status: 500 }));
    for (const group of createAuthGuards(chain).guards) app.use([...group.paths], ...(group.guards ?? []));
    mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));

    expect(await bodyOf(await app.request("/account/passkeys"))).toEqual({ status: 500, body: NO_SESSION });
  });

  it("emits one group per guarded route group, with paths read off the route map", () => {
    const { guards: groups } = createAuthGuards(chain);
    expect(groups.map((group) => group.paths.length > 0)).toEqual(groups.map(() => true));
    expect(groups.flatMap((group) => group.paths)).toContain("/admin/users/:id");
  });

  it("mounts the sign-in group for its origin check, carrying `resolve-auth` and the guarded marker", () => {
    const signin = createAuthGuards(chain).guards.find((group) => group.paths.includes("/auth/signin"));
    expect({ guards: signin?.guards?.length, origin: signin?.origin !== undefined }).toEqual({ guards: 2, origin: true });
  });

  it("registers a nested group's own leaves only, so a shared guard never runs twice", () => {
    const { guards: groups } = createAuthGuards(chain);
    const enroll = groups.find((group) => group.paths.includes("/auth/enroll/passkey"));
    expect(enroll?.paths).toEqual(["/auth/enroll/passkey", "/auth/enroll/totp", "/auth/enroll/totp/begin"]);
  });

  it("puts both account begin routes in the account group, behind its fresh step-up", () => {
    const { guards: groups } = createAuthGuards(chain);
    const account = groups.find((group) => group.paths.includes("/account/totp/begin"));
    expect({
      replaceBeginHere: account?.paths.includes("/account/totp/replace/begin"),
      sameAsPasskeys: account === groups.find((group) => group.paths.includes("/account/passkeys")),
      guards: account?.guards?.length,
    }).toEqual({ replaceBeginHere: true, sameAsPasskeys: true, guards: 4 });
  });

  it("throws when the admin map is missing, rather than mounting the admin write routes unguarded", () => {
    expect(() => createAuthGuards(unlimited({ ...chain, routes: { auth: authMap, account: accountMap } }))).toThrow(
      "createAuthGuards: group `admin.users` declares 4 guards but `routes` holds no `admin.users` map",
    );
  });

  it("throws when a builder a guarded group names was never called, rather than mounting its routes unguarded", () => {
    expect(() => createAuthGuards(unlimited({ ...chain, routes: { admin: adminMap } }))).toThrow(
      "createAuthGuards: group `auth` declares 1 guards but `routes` holds no `auth` map",
    );
  });

  it("still skips a group that declares no guard and has no map, which is not a wiring error", () => {
    const { guards: groups } = createAuthGuards(
      unlimited({
        ...chain,
        routes: { account: flatAccountMap },
        groups: [
          { path: ["admin"], guards: [], medium: "html" },
          { path: ["account"], guards: ["require-auth"], medium: "html" },
        ],
      }),
    );

    expect(groups.flatMap((group) => group.paths)).toContain("/account/passkeys");
    expect(groups.flatMap((group) => group.paths).some((path) => path.startsWith("/admin"))).toBe(false);
  });

  it("throws when a guarded group finds its map but the map holds no route of its own", () => {
    expect(() =>
      createAuthGuards(
        unlimited({ ...chain, routes: { admin: adminMap }, groups: [{ path: ["admin"], guards: ["require-auth"], medium: "html" }] }),
      ),
    ).toThrow("createAuthGuards: group `admin` declares 1 guards but its `routes` map holds no route of its own");
  });

  describe("every route under `auth`, `account` and `admin` falls in a group, and every admin route in an admin-gated one", () => {
    const withReports = { ...adminMap, ...route("/admin", { reports: get("/reports") }) };

    it("throws on an own leaf in the shipped `admin` group, which lists no `require-admin`, naming the route", () => {
      expect(() => createAuthGuards(unlimited({ ...chain, routes: { ...chain.routes, admin: withReports } }))).toThrow(
        "createAuthGuards: the admin route `admin.reports` (`/admin/reports`) falls in group `admin`, which lists no `require-admin`, so a non-administrator reaches it — move it into a group listing `require-admin`, or set `admitsNonAdmins: true` on `admin` if non-administrators are meant to.",
      );
    });

    for (const [builder, base] of [
      ["auth", authMap],
      ["account", accountMap],
      ["admin", adminMap],
    ] as const) {
      it(`throws on a nested map under \`${builder}\` that no group names, naming the route and the group to add`, () => {
        const routes = { ...chain.routes, [builder]: { ...base, ...route(`/${builder}`, { extra: { list: get("/extra") } }) } };
        expect(() => createAuthGuards(unlimited({ ...chain, routes }))).toThrow(
          `createAuthGuards: the route \`${builder}.extra.list\` (\`/${builder}/extra\`) sits in \`${builder}.extra\`, which no group in the table names, so it would mount with no guard at all — add a group with \`path: ["${builder}","extra"]\` to \`groups\`, or move the route into a grouped map.`,
        );
      });
    }

    it("registers the same admin leaf in a group that sets `admitsNonAdmins`", () => {
      const groups = AUTH_ROUTE_GROUPS.map((group) =>
        group.path.join(".") === "admin" ? { ...group, guards: ["require-auth" as const], admitsNonAdmins: true } : group,
      );
      const { guards } = createAuthGuards(unlimited({ ...chain, routes: { ...chain.routes, admin: withReports }, groups }));
      expect(guards.find((group) => group.paths.includes("/admin/reports"))?.guards).toHaveLength(2);
    });

    it("throws on the same admin leaf in a group setting `admitsNonAdmins: false`, which records no intent to admit", () => {
      const groups = AUTH_ROUTE_GROUPS.map((group) => (group.path.join(".") === "admin" ? { ...group, admitsNonAdmins: false } : group));
      expect(() => createAuthGuards(unlimited({ ...chain, routes: { ...chain.routes, admin: withReports }, groups }))).toThrow(
        "createAuthGuards: the admin route `admin.reports` (`/admin/reports`) falls in group `admin`, which lists no `require-admin`, so a non-administrator reaches it — move it into a group listing `require-admin`, or set `admitsNonAdmins: true` on `admin` if non-administrators are meant to.",
      );
    });

    it("exempts `admin.elevate` from `require-admin` by its approval guard, not its name, so a table that drops the approval throws", () => {
      const groups = AUTH_ROUTE_GROUPS.map((group) =>
        group.path.join(".") === "admin.elevate" ? { ...group, guards: ["require-auth" as const] } : group,
      );
      expect(() => createAuthGuards(unlimited({ ...chain, groups }))).toThrow(
        "createAuthGuards: the admin route `admin.elevate.show` (`/admin/elevate`) falls in group `admin.elevate`, which lists no `require-admin`, so a non-administrator reaches it — move it into a group listing `require-admin`, or set `admitsNonAdmins: true` on `admin.elevate` if non-administrators are meant to.",
      );
    });

    it("names the first own leaf of an admin map holding two", () => {
      const admin = { ...adminMap, ...route("/admin", { reports: get("/reports"), audit: get("/audit") }) };
      expect(() => createAuthGuards(unlimited({ ...chain, routes: { ...chain.routes, admin } }))).toThrow(
        "createAuthGuards: the admin route `admin.reports` (`/admin/reports`) falls in group `admin`, which lists no `require-admin`, so a non-administrator reaches it — move it into a group listing `require-admin`, or set `admitsNonAdmins: true` on `admin` if non-administrators are meant to.",
      );
    });

    for (const [builder, base] of [
      ["auth", authMap],
      ["account", accountMap],
    ] as const) {
      it(`registers an own leaf under \`${builder}\` in its shipped group, which needs no \`require-admin\``, () => {
        const routes = { ...chain.routes, [builder]: { ...base, ...route(`/${builder}`, { reports: get("/reports") }) } };
        const { guards } = createAuthGuards(unlimited({ ...chain, routes }));
        expect(guards.filter((group) => group.paths.includes(`/${builder}/reports`))).toHaveLength(1);
      });
    }

    it("registers an `admin` map holding only nested maps under a table naming no `admin` group", () => {
      const groups = AUTH_ROUTE_GROUPS.filter((group) => group.path.join(".") !== "admin");
      expect(() => createAuthGuards(unlimited({ ...chain, groups }))).not.toThrow();
    });

    it("registers `admin.elevate`, which `require-approval` gates in place of `require-admin`", () => {
      const elevate = AUTH_ROUTE_GROUPS.filter((group) => group.path.join(".") === "admin.elevate");
      const { guards } = createAuthGuards(unlimited({ ...chain, routes: { admin: { elevate: adminMap.elevate } }, groups: elevate }));
      expect(guards.flatMap((group) => group.paths)).toEqual(["/admin/elevate"]);
    });

    it("registers the shipped table over the shipped maps", () => {
      expect(() => createAuthGuards(chain)).not.toThrow();
    });
  });

  it("throws when a mutating group is wired with no origin policy, rather than accepting a cross-site POST", () => {
    expect(() => createAuthGuards(chainWithoutOrigin)).toThrow(
      "createAuthGuards: group `auth` answers a state-changing method but no `origin` policy was passed",
    );
  });

  it("hands each group its own medium down, so the JSON ceremony refuses in JSON while an HTML group still redirects", async () => {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    for (const group of createAuthGuards(chain).guards) app.use([...group.paths], ...(group.guards ?? []));
    mapHandler(app, "POST", "/auth/enroll/passkey/register/finish", () => new Response("finished"));
    mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));

    const ceremony = await app.request("/auth/enroll/passkey/register/finish", { method: "POST" });
    expect(ceremony.status).toBe(401);
    expect(await ceremony.json()).toEqual({ error: "Not signed in." });

    const account = await app.request("/account/passkeys");
    expect(account.status).toBe(302);
    expect(account.headers.get("location")).toBe("/auth/signin?next=%2Faccount%2Fpasskeys");
  });

  function emailChangeConfirmApp(): Forge {
    const app = new Forge();
    app.use("*", createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie));
    for (const group of createAuthGuards(chain).guards) app.use([...group.paths], ...(group.guards ?? []));
    mapHandler(app, "GET", "/account/email-change/confirm", () => new Response("link read"));
    mapHandler(app, "GET", "/account/passkeys", () => new Response("passkeys"));
    return app;
  }

  it("lets an anonymous visitor open an email-change link, while the rest of `account` still sends them to sign-in", async () => {
    const app = emailChangeConfirmApp();
    const confirm = await app.request("/account/email-change/confirm?token=T0k");
    const passkeys = await app.request("/account/passkeys");
    expect([
      { status: confirm.status, location: confirm.headers.get("location"), body: await confirm.text() },
      { status: passkeys.status, location: passkeys.headers.get("location") },
    ]).toEqual([
      { status: 200, location: null, body: "link read" },
      { status: 302, location: "/auth/signin?next=%2Faccount%2Fpasskeys" },
    ]);
  });

  it("hands `account`'s limit to the unkeyed email-change confirmation group, keyed per route rather than shared", () => {
    const limit = { binding: "LIMITER" };
    const { "account.emailChangeConfirm": _confirm, ...keyed } = FAKE_UNLIMITED_GROUPS;
    const { guards: groups } = createAuthGuards({ ...chain, rateLimit: { ...keyed, account: limit } });
    const on = (path: string) => groups.find((group) => group.paths.includes(path))?.rateLimit as RateLimitOptions;

    expect({
      account: on("/account/passkeys"),
      confirm: {
        binding: on("/account/email-change/confirm").binding,
        key: on("/account/email-change/confirm").key,
        keySuffix: on("/account/email-change/confirm").keySuffix?.(contextMatching("/account/email-change/confirm")),
      },
    }).toEqual({ account: limit, confirm: { binding: "LIMITER", key: undefined, keySuffix: "/account/email-change/confirm" } });
  });

  it("wires a stack for each of the ten groups the shipped table mounts a route for", () => {
    const { guards: groups } = createAuthGuards(chain);

    expect(groups).toHaveLength(10);
    expect(groups.flatMap((group) => group.paths)).toContain("/admin/users/:id");
    expect(groups.flatMap((group) => group.paths)).toContain("/admin/elevate");
    expect(groups.flatMap((group) => group.paths)).toContain("/auth/verify/passkey/finish");
  });

  it("collects a guard-less mutating group once an allowlist is configured, carrying origin protection and only the guarded marker", () => {
    const { guards: groups } = createAuthGuards(chain);
    const confirm = groups.find((group) => group.paths.includes("/account/email-change/confirm"));
    expect(confirm?.origin).toBe(origin);
    expect(confirm?.guards).toHaveLength(1);
    expect(groups.find((group) => group.paths.includes("/auth/signup"))?.origin).toBe(origin);
  });

  it("emits the rate limit named for a group, and none for a group set to `false`", () => {
    const limit = { binding: "LIMITER", required: false };
    const rateLimit = { ...FAKE_UNLIMITED_GROUPS, auth: limit };
    const { guards: groups } = createAuthGuards({ ...chain, rateLimit });

    expect(groups).toHaveLength(10);
    expect(groups.find((group) => group.paths.includes("/auth/signin"))?.rateLimit).toBe(limit);
    expect(groups.find((group) => group.paths.includes("/account/passkeys"))?.rateLimit).toBeUndefined();
  });

  it("refuses a map leaving groups with routes of their own and no keyed ancestor unkeyed, naming each but not `auth.verify`, which inherits `auth`", () => {
    const limit = { binding: "LIMITER", required: false };
    const { "auth.verify": _verify, "admin.users": _users, "admin.elevate": _elevate, ...keyed } = FAKE_UNLIMITED_GROUPS;

    expect(() => createAuthGuards({ ...chain, rateLimit: { ...keyed, auth: limit } })).toThrow(
      new Error(
        "createAuthGuards: `rateLimit` leaves `admin.users`, `admin.elevate` unlimited — key each group a limit, or set it to `false` to mount it without one.",
      ),
    );
  });

  it("refuses a chain passed no `rateLimit` rather than mounting every group unlimited", () => {
    const { rateLimit: _rateLimit, ...chainWithoutLimit } = chain;

    expect(() => createAuthGuards(chainWithoutLimit as typeof chain)).toThrow(
      new Error("createAuthGuards: no `rateLimit` was passed — key each group a limit, or set a group to `false` to mount it without one."),
    );
  });

  it("refuses `false` for the bare `admin` group when every subgroup under it keys its own, naming those subgroups", () => {
    expect(() => createAuthGuards({ ...chain, rateLimit: { ...FAKE_UNLIMITED_GROUPS, admin: false } })).toThrow(
      new Error(
        "createAuthGuards: `rateLimit` names `admin`, whose `routes` map holds no route of its own and which no group inherits, so the limit would cover nothing — every subgroup under it keys a limit of its own (`admin.users`, `admin.elevate`), so remove it or drop a subgroup's key to inherit it.",
      ),
    );
  });

  it("drops a guard-less read-only group set to `false`, as it drops one with no map passed", () => {
    const readOnly = route("/read", { show: get("/thing") });
    const { guards: groups } = createAuthGuards({
      ...chainWithoutOrigin,
      routes: { auth: readOnly },
      groups: [{ path: ["auth"], guards: [], medium: "html" }],
      rateLimit: { auth: false },
    });

    expect(groups).toEqual([]);
  });

  it("collects a guard-less group for a rate limit alone, on a read-only map that needs no allowlist", () => {
    const limit = { binding: "LIMITER", required: false };
    const readOnly = route("/read", { show: get("/thing") });
    const { guards: groups } = createAuthGuards({
      ...chainWithoutOrigin,
      routes: { auth: readOnly },
      groups: [{ path: ["auth"], guards: [], medium: "html" }],
      rateLimit: { auth: limit },
    });
    const unguarded = groups.find((group) => group.paths.includes("/read/thing"));

    expect(unguarded?.rateLimit).toBe(limit);
    expect(unguarded?.origin).toBeUndefined();
    expect(unguarded?.guards).toHaveLength(1);
  });

  it("hands a limit on the bare `admin` group to each unkeyed subgroup, keyed per route rather than shared", () => {
    const limit = { binding: "LIMITER" };
    const { "admin.users": _users, "admin.elevate": _elevate, ...keyed } = FAKE_UNLIMITED_GROUPS;
    const { guards: groups } = createAuthGuards({ ...chain, rateLimit: { ...keyed, admin: limit } });
    const inherited = (path: string) => groups.find((group) => group.paths.includes(path))?.rateLimit as RateLimitOptions;

    expect(
      ["/admin/users/:id", "/admin/elevate"].map((path) => ({
        binding: inherited(path).binding,
        key: inherited(path).key,
        keySuffix: inherited(path).keySuffix?.(contextMatching(path)),
      })),
    ).toEqual([
      { binding: "LIMITER", key: undefined, keySuffix: "/admin/users/:id" },
      { binding: "LIMITER", key: undefined, keySuffix: "/admin/elevate" },
    ]);
  });

  it("refuses a key naming no group in the table, listing every name a limit can be keyed by", () => {
    const limit = { binding: "LIMITER", required: false };

    expect(() => createAuthGuards({ ...chain, rateLimit: { auth: limit, acount: limit } })).toThrow(
      "createAuthGuards: `rateLimit` names `acount`, which is no group in the table — key a limit by a group's dotted path: `auth`, `auth.verify`, `auth.verify.ceremony`, `auth.enroll`, `auth.enroll.ceremony`, `account`, `account.passkeyCeremony`, `account.emailChangeConfirm`, `admin`, `admin.users`, `admin.elevate`.",
    );
  });

  it("refuses a limit for a guard-less group that has no map, rather than skipping it and the limit with it", () => {
    const limit = { binding: "LIMITER", required: false };

    expect(() =>
      createAuthGuards({
        ...chain,
        routes: { account: accountMap },
        groups: [
          { path: ["admin"], guards: [], medium: "html" },
          { path: ["account"], guards: ["require-auth"], medium: "html" },
        ],
        rateLimit: { admin: limit },
      }),
    ).toThrow(
      "createAuthGuards: `rateLimit` names `admin` but `routes` holds no `admin` map — pass the map that mounts those routes, or remove the limit.",
    );
  });

  it("refuses a limit for a group with no route of its own and no subgroup to name, telling the caller to remove it", () => {
    const limit = { binding: "LIMITER", required: false };

    expect(() =>
      createAuthGuards({
        ...chain,
        routes: { admin: adminMap },
        groups: [{ path: ["admin"], guards: [], medium: "html" }],
        rateLimit: { admin: limit },
      }),
    ).toThrow(
      new Error(
        "createAuthGuards: `rateLimit` names `admin`, whose `routes` map holds no route of its own and which no group inherits, so the limit would cover nothing — remove it.",
      ),
    );
  });

  it("names only the subgroups under a limit's own group, never one sharing a path segment with it", () => {
    const limit = { binding: "LIMITER", required: false };
    const ceremony = (path: string) => route(path, { ceremony: { begin: post("/begin") } });

    expect(() =>
      createAuthGuards({
        ...chain,
        routes: { auth: { verify: ceremony("/verify"), enroll: ceremony("/enroll") } } as unknown as AuthRouteMaps,
        groups: ["verify", "enroll"].flatMap((name) => [
          { path: ["auth", name], guards: [], medium: "html" } as const,
          { path: ["auth", name, "ceremony"], guards: ["require-auth"], medium: "json" } as const,
        ]),
        rateLimit: { "auth.verify": limit, "auth.verify.ceremony": limit, "auth.enroll.ceremony": limit },
      }),
    ).toThrow("every subgroup under it keys a limit of its own (`auth.verify.ceremony`), so remove it or drop a subgroup's key to inherit it.");
  });

  it("accepts a limit for each of the ten groups the shipped table emits, and puts each on its own group", () => {
    const representative = {
      auth: "/auth/signin",
      "auth.verify": "/auth/verify",
      "auth.verify.ceremony": "/auth/verify/passkey/finish",
      "auth.enroll": "/auth/enroll/passkey",
      "auth.enroll.ceremony": "/auth/enroll/passkey/register/finish",
      account: "/account/passkeys",
      "account.passkeyCeremony": "/account/passkeys/register/begin",
      "account.emailChangeConfirm": "/account/email-change/confirm",
      "admin.users": "/admin/users/:id",
      "admin.elevate": "/admin/elevate",
    };
    const limits = Object.fromEntries(Object.keys(representative).map((name) => [name, { binding: "LIMITER", required: false }]));
    const { guards: groups } = createAuthGuards({ ...chain, rateLimit: limits });

    expect(groups).toHaveLength(10);
    for (const [name, path] of Object.entries(representative)) {
      expect({ name, rateLimit: groups.find((group) => group.paths.includes(path))?.rateLimit }).toEqual({ name, rateLimit: limits[name] });
    }
  });

  describe("a nested group's limit inherited from its nearest keyed ancestor", () => {
    const nested = route("/r", { home: get("/home"), verify: { a: get("/verify/a"), b: get("/verify/b/:id") }, other: { c: get("/other/c") } });
    const nestedGroups = [
      { path: ["auth"], guards: [], medium: "html" },
      { path: ["auth", "verify"], guards: [], medium: "html" },
      { path: ["auth", "other"], guards: [], medium: "html" },
    ] as const;
    const visitor = { headers: { "CF-Connecting-IP": "203.0.113.7" } };
    const burstContribution: MiddlewareContribution = {
      bindings: [{ name: "BURST", methods: ["limit"], label: "a rate-limit binding", optional: true }],
    };

    function nestedGuards(rateLimit: NonNullable<AuthGuardChainOptions["rateLimit"]>) {
      return createAuthGuards({ ...chainWithoutOrigin, routes: { auth: nested }, groups: nestedGroups, rateLimit });
    }

    function limitOn(rateLimit: NonNullable<AuthGuardChainOptions["rateLimit"]>, path: string) {
      return nestedGuards(rateLimit).guards.find((group) => group.paths.includes(path))?.rateLimit;
    }

    async function spent(rateLimit: NonNullable<AuthGuardChainOptions["rateLimit"]>, requested: readonly string[]): Promise<string[]> {
      const calls: string[] = [];
      const recording = (name: string): RateLimit => ({
        limit: async ({ key }) => {
          calls.push(`${name} ${key}`);
          return { success: true };
        },
      });
      const app = new Forge();
      applyMiddlewareChain(app, {
        securityHeaders: {},
        trustCfHeaders: true,
        rateLimits: { ...FAKE_RATE_LIMITS, BURST: { limit: 3, period: 10 } },
        session: createAnonymousSession({ ring: () => fakeWebRing, storage: "cookie" }),
        csrf: { ring: () => fakeWebRing, subject: false },
        contributions: [fakeLimiterContribution, burstContribution, nestedGuards(rateLimit)],
      });
      for (const pattern of ["/r/home", "/r/verify/a", "/r/verify/b/:id", "/r/other/c"]) mapHandler(app, "GET", pattern, () => new Response("ok"));
      const env = { LIMITER: recording("LIMITER"), BURST: recording("BURST") };
      for (const path of requested) {
        const res = await app.request(path, visitor, env);
        expect({ path, status: res.status, body: await res.text() }).toEqual({ path, status: 200, body: "ok" });
      }
      return calls;
    }

    it("spends two sibling routes of an inheriting child on separate per-route budgets, each apart from the parent's own", async () => {
      expect(await spent({ auth: { binding: "LIMITER" } }, ["/r/home", "/r/verify/a", "/r/verify/b/42", "/r/verify/a"])).toEqual([
        "LIMITER 203.0.113.7",
        "LIMITER 203.0.113.7:/r/verify/a",
        "LIMITER 203.0.113.7:/r/verify/b/:id",
        "LIMITER 203.0.113.7:/r/verify/a",
      ]);
    });

    it("keys an inheriting child of a parent already keyed per route by `<ip>:<pattern>`, never the pattern twice", async () => {
      expect(await spent({ auth: { binding: "LIMITER", keySuffix: deriveRouteKeySuffix } }, ["/r/home", "/r/verify/b/42"])).toEqual([
        "LIMITER 203.0.113.7:/r/home",
        "LIMITER 203.0.113.7:/r/verify/b/:id",
      ]);
    });

    it("charges one request to an inheriting child once on each binding of a stacked limit", async () => {
      expect(await spent({ auth: [{ binding: "LIMITER" }, { binding: "BURST" }] }, ["/r/verify/a"])).toEqual([
        "LIMITER 203.0.113.7:/r/verify/a",
        "BURST 203.0.113.7:/r/verify/a",
      ]);
    });

    it("leaves a child under an ancestor keyed `false` unlimited, while a sibling keyed its own limit spends it unchanged", async () => {
      expect(await spent({ auth: false, "auth.other": { binding: "LIMITER" } }, ["/r/home", "/r/verify/a", "/r/other/c"])).toEqual([
        "LIMITER 203.0.113.7",
      ]);
    });

    it("emits no limit on the child of an ancestor keyed `false`", () => {
      expect(limitOn({ auth: false, "auth.other": { binding: "LIMITER" } }, "/r/verify/a")).toBeUndefined();
    });

    it("refuses at construction a group with routes of its own under no keyed ancestor, though a sibling is keyed", () => {
      expect(() => nestedGuards({ "auth.verify": { binding: "LIMITER" }, "auth.other": false })).toThrow(
        new Error("createAuthGuards: `rateLimit` leaves `auth` unlimited — key each group a limit, or set it to `false` to mount it without one."),
      );
    });

    it("passes a group's own limit through as the very options it was keyed", () => {
      const own = { binding: "LIMITER" };
      expect(limitOn({ auth: own, "auth.verify": own }, "/r/verify/a")).toBe(own);
    });

    it.each([
      {
        name: "a limit keying by client IP gains the route pattern as its suffix",
        limit: { binding: "LIMITER", methods: ["POST"] },
        expected: { binding: "LIMITER", methods: ["POST"], key: undefined, keySuffix: "/r/verify/b/:id" },
      },
      {
        name: "a custom `key` gains the route pattern after its own",
        limit: { binding: "LIMITER", key: () => "tenant-7" },
        expected: { binding: "LIMITER", methods: undefined, key: "tenant-7:/r/verify/b/:id", keySuffix: undefined },
      },
      {
        name: "a `keySuffix` gains the route pattern after its own",
        limit: { binding: "LIMITER", keySuffix: () => "signin" },
        expected: { binding: "LIMITER", methods: undefined, key: undefined, keySuffix: "signin:/r/verify/b/:id" },
      },
    ])("keys an inherited limit per route: $name", ({ limit, expected }) => {
      const inherited = limitOn({ auth: limit }, "/r/verify/b/:id") as RateLimitOptions;
      const context = contextMatching("/r/verify/b/:id");

      expect({
        binding: inherited.binding,
        methods: inherited.methods,
        key: inherited.key?.(context),
        keySuffix: inherited.keySuffix?.(context),
      }).toEqual(expected);
    });

    it("keys each limit of an inherited stack per route, in the order the ancestor stacked them", () => {
      const stack = [{ binding: "LIMITER", key: () => "tenant-7" }, { binding: "BURST" }];
      const inherited = limitOn({ auth: stack }, "/r/verify/a") as readonly RateLimitOptions[];
      const context = contextMatching("/r/verify/a");

      expect(inherited.map((each) => ({ binding: each.binding, key: each.key?.(context), keySuffix: each.keySuffix?.(context) }))).toEqual([
        { binding: "LIMITER", key: "tenant-7:/r/verify/a", keySuffix: undefined },
        { binding: "BURST", key: undefined, keySuffix: "/r/verify/a" },
      ]);
      expect(limitOn({ auth: stack }, "/r/home")).toBe(stack);
    });
  });

  it("leaves a group with no mutating leaf of its own unprotected, and a group with no direct leaf absent", () => {
    const readOnly = route("/read", { show: get("/thing") });
    const { guards: groups } = createAuthGuards(
      unlimited({ ...chain, routes: { auth: readOnly }, groups: [{ path: ["auth"], guards: ["require-auth"], medium: "html" }] }),
    );
    expect(groups.find((group) => group.paths.includes("/read/thing"))?.origin).toBeUndefined();
    expect(createAuthGuards(chain).guards.flatMap((group) => group.paths)).not.toContain("/admin");
  });

  it("gives every html group the one form Content-Type shape and leaves the json ceremony groups to their own 415", () => {
    const ceremony = (covered: readonly string[]) => covered.some((path) => path.includes("/begin") && path.includes("passkey"));
    const shapes = createAuthGuards(unlimited(chain)).guards.map((group) => [ceremony(group.paths) ? "json" : "html", group.shape?.length ?? 0]);
    expect(shapes.filter(([medium]) => medium === "json")).toEqual([
      ["json", 0],
      ["json", 0],
      ["json", 0],
    ]);
    expect(shapes.filter(([medium]) => medium === "html").every(([, count]) => count === 1)).toBe(true);
  });

  it("stamps one pattern per leaf of every route map under a non-default mount, nested and unguarded groups included, on every group it emits", () => {
    const members = {
      auth: defineAuthRoutes("/members"),
      account: defineAccountRoutes("/members/account"),
      admin: defineAdminRoutes("/members/admin"),
    };
    const auth = [
      "/signin",
      "/signup",
      "/signout",
      "/signout/site-data",
      "/unlock",
      "/verify",
      "/verify/resend",
      "/verify/passkey/begin",
      "/verify/passkey/finish",
    ];
    const enroll = ["/enroll/passkey", "/enroll/totp", "/enroll/totp/begin", "/enroll/passkey/register/begin", "/enroll/passkey/register/finish"];
    const account = [
      "",
      "/passkeys",
      "/passkeys/new",
      "/passkeys/register/begin",
      "/passkeys/register/finish",
      "/passkeys/:id",
      "/passkeys/:id/edit",
      "/passkeys/:id/remove",
    ];
    const accountRest = [
      "/totp",
      "/totp/begin",
      "/totp/remove",
      "/totp/replace",
      "/totp/replace/begin",
      "/factors",
      "/recovery-codes",
      "/recovery-codes/confirm",
      "/email-change",
      "/email-change/confirm",
    ];
    const sessions = ["/sessions", "/sessions/revoke", "/sessions/revoke-others", "/activity"];
    const admin = [
      "/users",
      "/users/:id",
      "/users/:id/edit",
      "/users/:id/factors",
      "/users/:id/factors/reset",
      "/users/:id/factors/unlock",
      "/users/:id/sessions/revoke",
      "/users/:id/sessions/revoke-all",
      "/users/:id/remove",
      "/elevate",
    ];

    const covers = [
      ...[...auth, ...enroll].map((path) => `/members${path}`),
      ...[...account, ...accountRest, ...sessions].map((path) => `/members/account${path}`),
      ...admin.map((path) => `/members/admin${path}`),
    ];
    const { guards: groups } = createAuthGuards(unlimited({ ...chain, routes: members }));

    expect(groups.length).toBeGreaterThan(1);
    expect(groups.map((group) => group.csrfCovers)).toEqual(groups.map(() => covers));
  });

  describe("the URLs its groups ask the csrf policy to cover, judged when applyMiddlewareChain registers it", () => {
    const ownGroup = [
      { path: ["auth"], guards: ["resolve-auth" as const], medium: "html" as const },
      { path: ["account"], guards: [], medium: "html" as const },
    ];

    function register(basePath: string, leaves: Record<string, ReturnType<typeof get>>, exclude: readonly string[]): void {
      const routes = { auth: route("/auth", { signin: get("/signin") }), account: route(basePath, leaves) };
      applyMiddlewareChain(new Forge(), {
        securityHeaders: {},
        session: createAnonymousSession({ ring: () => fakeWebRing, storage: "cookie" }),
        csrf: { ring: () => fakeWebRing, subject: false, exclude },
        contributions: [createAuthGuards(unlimited({ ...chain, routes, groups: ownGroup }))],
      });
    }

    const excluded = (path: string, entry: string) =>
      new Error(
        `applyMiddlewareChain: contribution 0's guard group \`/auth/signin\`'s route \`${path}\` mints a CSRF token, but the csrf policy's exclude entry \`${entry}\` skips it — narrow the entry so it leaves the route covered.`,
      );

    it("refuses an exclude matching a param leaf through the same param", () => {
      expect(() => register("/members", { passkey: get("/passkeys/:id") }, ["/members/passkeys/:id"])).toThrow(
        excluded("/members/passkeys/:id", "/members/passkeys/:id"),
      );
    });

    it("refuses an exclude matching a leaf whose segment holds two params", () => {
      expect(() => register("/members", { file: get("/files/:id.:ext") }, ["/members/files/*"])).toThrow(
        excluded("/members/files/:id.:ext", "/members/files/*"),
      );
    });

    it("refuses an exclude matching an optional segment's longer form", () => {
      expect(() => register("/members", { file: get("/files(/:name)") }, ["/members/files/:name"])).toThrow(
        excluded("/members/files/:name", "/members/files/:name"),
      );
    });

    it("refuses an exclude matching only an optional segment's shorter form, which the route also serves", () => {
      expect(() => register("/members", { file: get("/files(/:name)") }, ["/members/files"])).toThrow(/exclude entry `\/members\/files` skips it/);
    });

    it("refuses an exclude matching the unprefixed form of a mount whose base is an optional locale", () => {
      expect(() => register("(/:lang)/members", { signin: get("/signin") }, ["/members/*"])).toThrow(/exclude entry `\/members\/\*` skips it/);
    });

    it("refuses an exclude matching a leaf ending in a named wildcard", () => {
      expect(() => register("/members", { docs: get("/docs/*path") }, ["/members/docs/*"])).toThrow(/exclude entry `\/members\/docs\/\*` skips it/);
    });

    it("refuses an exclude matching a leaf ending in a nameless wildcard", () => {
      expect(() => register("/members", { raw: get("/raw/*") }, ["/members/raw/*"])).toThrow(/exclude entry `\/members\/raw\/\*` skips it/);
    });

    it("registers an exclude that only shares a param leaf's prefix", () => {
      expect(() => register("/members", { passkey: get("/passkeys/:id") }, ["/members/passkeys", "/members/passkeys/:id/edit"])).not.toThrow();
    });

    it("refuses an exclude skipping the auth routes when an app spreads the groups into its own contribution with no covers of its own", () => {
      const app = new Forge();
      const use = spyOn(app, "use");
      const { guards } = createAuthGuards(chain);

      expect(() =>
        applyMiddlewareChain(app, {
          securityHeaders: {},
          csrf: { ring: () => fakeWebRing, subject: false, exclude: ["/auth/*"] },
          contributions: [{ globals: [] }, { guards: [...guards] }],
        }),
      ).toThrow(
        /^applyMiddlewareChain: contribution 1's guard group `[^`]+`'s route `\/auth\/signin` mints a CSRF token, but the csrf policy's exclude entry `\/auth\/\*` skips it/,
      );
      expect(use).toHaveBeenCalledTimes(0);
    });

    it("refuses an exclude skipping the sign-out when an app spreads only an admin group, which carries every auth route", () => {
      const { guards } = createAuthGuards(chain);
      const admin = guards.find((group) => group.paths.every((path) => path.startsWith("/admin")));
      if (admin === undefined) throw new Error("no group holds only admin paths");

      expect(() =>
        applyMiddlewareChain(new Forge(), {
          securityHeaders: {},
          csrf: { ring: () => fakeWebRing, subject: false, exclude: ["/auth/signout"] },
          contributions: [{ guards: [admin] }],
        }),
      ).toThrow(
        new Error(
          `applyMiddlewareChain: contribution 0's guard group \`${admin.paths.join(", ")}\`'s route \`/auth/signout\` mints a CSRF token, but the csrf policy's exclude entry \`/auth/signout\` skips it — narrow the entry so it leaves the route covered.`,
        ),
      );
    });

    it("returns only the guards and the session lifetime, no top-level covers", () => {
      const result = createAuthGuards(chain);
      // @ts-expect-error -- the covers ride on the groups, so the return type has no `csrfCovers`
      const dropped: unknown = result.csrfCovers;

      expect({ keys: Object.keys(result).sort(), dropped }).toEqual({ keys: ["guards", "sessionMaxAgeAtLeastMs"], dropped: undefined });
    });
  });

  describe("the session cookie lifetime its contribution needs, checked when applyMiddlewareChain registers it", () => {
    const DAY_SECONDS = 86_400;
    const DAY_MS = 86_400_000;
    const sessionRing = () => fakeWebRing;

    function register(contribution: MiddlewareContribution, maxAge?: number): void {
      applyMiddlewareChain(new Forge(), {
        securityHeaders: {},
        session: createAnonymousSession({ ring: sessionRing, storage: "cookie", ...(maxAge === undefined ? {} : { maxAge }) }),
        csrf: { ring: sessionRing, subject: false },
        contributions: [contribution],
      });
    }

    function servicesLasting(absoluteLifetimeMs?: number): AuthRequestServicesResolver {
      return createAuthRequestServices({
        auth: { ring: () => importAuthKeyRing(["d4536f2555836b0b1bdc536c56e6f7245a2e89dd20ff8df68ade3cf0e7f39a65"]) },
        db: () => createD1Client(createFakeAuthD1([]) as never),
        notifier: () => ({ send: () => Promise.resolve(ok()) }),
        defer: () => () => {},
        confirmUrl: (_c, token) => `https://app.example.com/confirm?t=${token}`,
        unlockUrl: (_c, token) => `https://app.example.com/auth/unlock?token=${token}`,
        ...(absoluteLifetimeMs === undefined ? {} : { sessionOptions: { absoluteLifetimeMs } }),
      });
    }

    it("throws at registration on a 1-day cookie, naming the 7 days the auth session lasts, and registers nothing", () => {
      const app = new Forge();
      const use = spyOn(app, "use");

      expect(() =>
        applyMiddlewareChain(app, {
          securityHeaders: {},
          session: createAnonymousSession({ ring: sessionRing, storage: "cookie", maxAge: DAY_SECONDS }),
          contributions: [createAuthGuards(chain)],
        }),
      ).toThrow(
        new Error(
          "applyMiddlewareChain: the session slot's cookie maxAge is 86400 seconds (1 day), shorter than the 604800 seconds (7 days) a contribution needs it to last — set maxAge to at least 604800.",
        ),
      );
      expect(use).toHaveBeenCalledTimes(0);
    });

    it("throws at registration on a session cookie that sets no maxAge, naming the 7 days it must last", () => {
      const app = new Forge();
      const use = spyOn(app, "use");

      expect(() =>
        applyMiddlewareChain(app, {
          securityHeaders: {},
          session: createSessionMiddleware(createCookieSessionStorage(), fakeSessionCookie),
          contributions: [createAuthGuards(chain)],
        }),
      ).toThrow(
        new Error(
          "applyMiddlewareChain: a contribution needs the session cookie to last at least 604800 seconds (7 days), but the session slot's cookie sets no maxAge — set maxAge to at least 604800. A cookie's expires is a fixed date and does not count.",
        ),
      );
      expect(use).toHaveBeenCalledTimes(0);
    });

    it("throws at registration on a session cookie that sets only expires a year out, naming the 7 days its maxAge must last", () => {
      const app = new Forge();
      const use = spyOn(app, "use");
      const yearOut = new Date(Date.now() + 365 * DAY_SECONDS * 1000);

      expect(() =>
        applyMiddlewareChain(app, {
          securityHeaders: {},
          session: createSessionMiddleware(
            createCookieSessionStorage(),
            createSignedCookie("__session", { path: "/", ring: fakeWebRing, expires: yearOut }),
          ),
          contributions: [createAuthGuards(chain)],
        }),
      ).toThrow(
        new Error(
          "applyMiddlewareChain: a contribution needs the session cookie to last at least 604800 seconds (7 days), but the session slot's cookie sets no maxAge — set maxAge to at least 604800. A cookie's expires is a fixed date and does not count.",
        ),
      );
      expect(use).toHaveBeenCalledTimes(0);
    });

    it("throws at registration when no source supplies a session slot at all", () => {
      expect(() => applyMiddlewareChain(new Forge(), { securityHeaders: {}, contributions: [createAuthGuards(chain)] })).toThrow(
        new Error(
          "applyMiddlewareChain: a contribution needs the session cookie to last at least 604800 seconds (7 days), but no source supplies a session slot.",
        ),
      );
    });

    it("registers under a cookie lasting exactly 7 days and under the anonymous session's 365-day default", () => {
      expect(() => register(createAuthGuards(chain), 7 * DAY_SECONDS)).not.toThrow();
      expect(() => register(createAuthGuards(chain))).not.toThrow();
    });

    it("states the 7-day absolute lifetime of the real `createAuthRequestServices` resolver when no sessionOptions are configured", () => {
      expect(createAuthGuards(unlimited({ ...chain, auth: { ...chain.auth, services: servicesLasting() } })).sessionMaxAgeAtLeastMs).toBe(
        7 * DAY_MS,
      );
    });

    it("compares the cookie with a configured `absoluteLifetimeMs`: a 1-day session admits the 1-day cookie the default refuses, and refuses a 12-hour one", () => {
      const oneDay = { ...chain, auth: { ...chain.auth, services: servicesLasting(DAY_MS) } };

      expect(createAuthGuards(oneDay).sessionMaxAgeAtLeastMs).toBe(DAY_MS);
      expect(() => register(createAuthGuards(oneDay), DAY_SECONDS)).not.toThrow();
      expect(() => register(createAuthGuards(chain), DAY_SECONDS)).toThrow("shorter than the 604800 seconds (7 days)");
      expect(() => register(createAuthGuards(oneDay), DAY_SECONDS / 2)).toThrow(
        new Error(
          "applyMiddlewareChain: the session slot's cookie maxAge is 43200 seconds (12 hours), shorter than the 86400 seconds (1 day) a contribution needs it to last — set maxAge to at least 86400.",
        ),
      );
    });
  });
});

describe("the identity guards — the services resolver they hold at construction", () => {
  const unwired = (guard: string) =>
    `${guard}: no \`services\` resolver, so no session could be resolved and every visitor would pass as anonymous — pass the \`createAuthRequestServices\` resolver the pages use.`;
  const origin = { allowedOrigins: ["https://app.example.com"] };
  const { services: _omitted, ...withoutServices } = guardOptions(createFakeSessions([createFakeAuthUser()]));

  const MISWIRED: readonly { readonly name: string; readonly options: typeof withoutServices & Record<string, unknown> }[] = [
    { name: "no `services` at all", options: withoutServices },
    {
      name: "the retired `sessions` option in its place",
      options: { ...withoutServices, sessions: perRequest(createFakeSessions([createFakeAuthUser()])) },
    },
    {
      name: "a session store where the resolver belongs",
      options: { ...withoutServices, services: createFakeAuthSessionStore([createFakeAuthUser()]) },
    },
  ];

  for (const { name, options } of MISWIRED) {
    it(`refuses to build \`requireAuth\` given ${name}, so no request is ever sent to sign-in as anonymous`, () => {
      expect(() => guardedApp([requireAuth(options as unknown as Parameters<typeof requireAuth>[0])])).toThrow(unwired("requireAuth"));
    });

    it(`refuses to build \`resolveAuth\` given ${name}, so no request is ever admitted as anonymous`, () => {
      expect(() => guardedApp([resolveAuth(options as unknown as Parameters<typeof resolveAuth>[0])])).toThrow(unwired("resolveAuth"));
    });
  }

  for (const [guard, built] of [
    ["resolve-auth", "resolveAuth"],
    ["require-auth", "requireAuth"],
  ] as const) {
    it(`refuses to wire a group listing \`${guard}\` from an \`auth\` with no \`services\`, naming \`${built}\``, () => {
      expect(() =>
        createAuthGuards({
          routes: { auth: authMap, account: accountMap, admin: adminMap },
          auth: withoutServices as unknown as AuthGuardChainOptions["auth"],
          enrollment: { factors: satisfied, ...enrollment },
          web: {},
          origin,
          rateLimit: { account: false },
          groups: [{ path: ["account"], guards: [guard], medium: "html" }],
        }),
      ).toThrow(unwired(built));
    });
  }

  it("builds both guards, and a group listing both, once the resolver is passed", () => {
    const options = guardOptions(createFakeSessions([createFakeAuthUser()]));

    expect(() => requireAuth(options)).not.toThrow();
    expect(() => resolveAuth(options)).not.toThrow();
    expect(() =>
      createAuthGuards({
        routes: { account: flatAccountMap },
        auth: options,
        enrollment: { factors: satisfied, ...enrollment },
        web: {},
        origin,
        rateLimit: { account: false },
        groups: [{ path: ["account"], guards: ["resolve-auth", "require-auth"], medium: "html" }],
      }),
    ).not.toThrow();
  });
});

describe("the enrollment guards — the step-up window they hold at construction", () => {
  const FLOOR = "stepUpMaxAgeMs is 0, below the 1000-millisecond floor — a window no mark can be inside makes every step-up owe another one.";
  const factors = perRequest(createFakeFactors({ status: "satisfied" }));

  it("refuses a window no step-up mark could ever be inside, naming the guard that was built", () => {
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: 0 })).toThrow(`requireEnrollment: ${FLOOR}`);
    expect(() => requirePendingEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: 0 })).toThrow(`requirePendingEnrollment: ${FLOOR}`);
  });

  it("holds `requireAuth` to the enrollment pair's window floor, since it enforces the owed step-up itself", () => {
    const options = guardOptions(createFakeSessions([createFakeAuthUser()]));

    expect(() => requireAuth({ ...options, stepUpMaxAgeMs: 0 })).toThrow(`requireAuth: ${FLOOR}`);
    expect(() => requireAuth({ ...options, stepUpMaxAgeMs: 1_000 })).not.toThrow();
    expect(() => requireAuth(options)).not.toThrow();
  });

  it("holds `resolveAuth` to it too, since the verify page measures marks by the window it records", () => {
    const services = servicesOver(createFakeSessions([createFakeAuthUser()]));

    expect(() => resolveAuth({ services, stepUpMaxAgeMs: 0 })).toThrow(`resolveAuth: ${FLOOR}`);
    expect(() => resolveAuth({ services, stepUpMaxAgeMs: 1_000 })).not.toThrow();
  });

  it("holds the fresh window `requireAuth` and `resolveAuth` carry to the same bounds, and accepts `null`", () => {
    const options = guardOptions(createFakeSessions([createFakeAuthUser()]));
    const services = servicesOver(createFakeSessions([createFakeAuthUser()]));
    const builders = {
      requireAuth: (freshStepUpMaxAgeMs: number | null) => requireAuth({ ...options, freshStepUpMaxAgeMs }),
      resolveAuth: (freshStepUpMaxAgeMs: number | null) => resolveAuth({ services, freshStepUpMaxAgeMs }),
    };
    for (const [name, build] of Object.entries(builders)) {
      expect(() => build(0)).toThrow(`${name}: freshStepUpMaxAgeMs is 0, below the 1000-millisecond floor`);
      expect(() => build(AUTH_SESSION_MAX_MS + 1)).toThrow(`${name}: freshStepUpMaxAgeMs is ${AUTH_SESSION_MAX_MS + 1}, above the`);
      for (const accepted of [1_000, AUTH_SESSION_MAX_MS, null]) expect(() => build(accepted)).not.toThrow();
    }
  });

  it("refuses enrollment paths naming no page, under the guard that was built", () => {
    for (const [name, build] of Object.entries({ requireEnrollment, requirePendingEnrollment })) {
      expect(() => build({ factors, ...enrollment, enrollmentPaths: { kinds: {} } })).toThrow(
        `${name}: \`enrollmentPaths.kinds\` names no enrollment page, so every owed enrollment would be refused with nowhere to go`,
      );
    }
  });

  it("refuses a fraction", () => {
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: 1_000.5 })).toThrow(
      "requireEnrollment: stepUpMaxAgeMs is 1000.5, which is not a whole number.",
    );
  });

  it("accepts the floor and the ceiling themselves", () => {
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: 1_000 })).not.toThrow();
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: AUTH_SESSION_MAX_MS })).not.toThrow();
  });

  it("refuses a window longer than any session lasts, pointing at `null`", () => {
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: AUTH_SESSION_MAX_MS + 1 })).toThrow(
      `requireEnrollment: stepUpMaxAgeMs is ${AUTH_SESSION_MAX_MS + 1}, above the ${AUTH_SESSION_MAX_MS}-millisecond ceiling — no session outlives the longest absolute lifetime, so pass \`null\` for a step-up that lasts the session.`,
    );
  });

  it("holds `requireAuth` and the freshness window to the same ceiling, accepting the ceiling itself", () => {
    const options = guardOptions(createFakeSessions([createFakeAuthUser()]));
    const ceiling = `above the ${AUTH_SESSION_MAX_MS}-millisecond ceiling`;

    expect(() => requireAuth({ ...options, stepUpMaxAgeMs: AUTH_SESSION_MAX_MS + 1 })).toThrow(
      `requireAuth: stepUpMaxAgeMs is ${AUTH_SESSION_MAX_MS + 1}, ${ceiling}`,
    );
    expect(() => requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: AUTH_SESSION_MAX_MS + 1 })).toThrow(
      `requireFreshStepUp: freshStepUpMaxAgeMs is ${AUTH_SESSION_MAX_MS + 1}, ${ceiling}`,
    );
    expect(() => requireAuth({ ...options, stepUpMaxAgeMs: AUTH_SESSION_MAX_MS })).not.toThrow();
    expect(() => requireFreshStepUp({ ...enrollment, freshStepUpMaxAgeMs: AUTH_SESSION_MAX_MS })).not.toThrow();
  });

  it("accepts the window omitted, which means `AUTH_STEP_UP_MAX_MS`, and `null`, which means the mark lasts the session", () => {
    expect(() => requireEnrollment({ factors, ...enrollment })).not.toThrow();
    expect(() => requirePendingEnrollment({ factors, ...enrollment })).not.toThrow();
    expect(() => requireEnrollment({ factors, ...enrollment, stepUpMaxAgeMs: null })).not.toThrow();
    expect(() => requireAuth({ ...guardOptions(createFakeSessions([createFakeAuthUser()])), stepUpMaxAgeMs: null })).not.toThrow();
  });
});

describe("requireBearer", () => {
  const AT = 1_700_000_000_000;
  const EXPIRES_AT = AT + 86_400_000;

  function bearerService(down = false) {
    const rows: { hash: string; record: AuthAccessToken }[] = [];
    const store: AccessTokenStore = {
      create: async (input, at) => {
        const record = { ...input, id: `t${rows.length + 1}`, lastUsedAt: null, revokedAt: null, createdAt: at };
        rows.push({ hash: bytesToHex(input.tokenHash), record });
        return ok(record);
      },
      findByHash: async (tokenHash) =>
        down
          ? { ok: false, error: new AuthStoreError("unavailable", "accessTokens.findByHash") }
          : ok(rows.find((row) => row.hash === bytesToHex(tokenHash))?.record ?? null),
      listByUser: async () => ok([]),
      recordUse: async () => ok(true),
      revoke: async () => ok(true),
    };
    const service = createAccessTokenService({ store, prefix: "nt_", scopes: ["notes:read", "notes:write"] });
    const issue = async (change: Partial<AuthAccessToken> = {}) => {
      const outcome = await service.issue({ userId: "u1", label: "CLI", scopes: ["notes:read"], expiresAt: EXPIRES_AT }, AT);
      if (!outcome.ok) throw new Error("issue failed");
      const row = rows.at(-1);
      if (row) row.record = { ...row.record, ...change };
      return outcome.data.token;
    };
    return { service, issue };
  }

  function bearerApp(service: ReturnType<typeof bearerService>["service"], now = AT, seed: SessionSeed = {}, identity?: AuthIdentity): Forge {
    const preset: Parameters<Forge["use"]>[1] = (context, next) => {
      if (identity !== undefined) authCtx.set(context, identity);
      return next();
    };
    const guard = requireBearer({ tokens: perRequest(service), scopes: ["notes:read"], now: () => now });
    const app = guardedApp([preset, guard], seed);
    mapHandler(app, "GET", "/api/token", (context) => new Response(accessTokenCtx.get(context).id));
    return app;
  }

  it("admits a valid token holding the scope and puts its record on the request", async () => {
    const { service, issue } = bearerService();
    const res = await bearerApp(service).request("/api/token", { headers: { Authorization: `Bearer ${await issue()}` } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("t1");
  });

  it("refuses a valid token behind a scheme that only ends in Bearer", async () => {
    const { service, issue } = bearerService();
    const res = await bearerApp(service).request("/api/token", { headers: { Authorization: `xBearer ${await issue()}` } });
    expect({ ...(await bodyOf(res)), challenge: res.headers.get("WWW-Authenticate") }).toEqual({
      status: 401,
      body: '{"error":"Not signed in."}',
      challenge: "Bearer",
    });
  });

  it("reads the scheme name case-insensitively", async () => {
    const { service, issue } = bearerService();
    const res = await bearerApp(service).request("/api/token", { headers: { Authorization: `bearer ${await issue()}` } });
    expect(res.status).toBe(200);
  });

  it("challenges with a bare Bearer when no credentials were presented, whatever else the request carries", async () => {
    const { service, issue } = bearerService();
    const token = await issue();
    const identity = { userId: "u1", email: "ada@example.com", isAdmin: false, sessionId: "s1", stepUpAt: null, stepUpKind: null };
    const requests: [string, Forge, string, RequestInit][] = [
      ["no header", bearerApp(service), "/api/token", {}],
      ["Basic", bearerApp(service), "/api/token", { headers: { Authorization: "Basic dTE6cHc=" } }],
      ["a signed-in session", bearerApp(service, AT, { userId: "u1" }, identity), "/api/token", {}],
      ["a query parameter", bearerApp(service), `/api/token?access_token=${token}`, {}],
    ];
    for (const [name, app, path, init] of requests) {
      const res = await app.request(path, init);
      expect(`${name}: ${res.status} ${res.headers.get("WWW-Authenticate")}`).toBe(`${name}: 401 Bearer`);
    }
  });

  it("refuses a malformed, mismatched, unknown, revoked or expired token as invalid_token", async () => {
    const { service, issue } = bearerService();
    const valid = await issue();
    const presented = [
      "nt_short",
      `${valid.slice(0, -1)}${valid.endsWith("A") ? "B" : "A"}`,
      formatAccessToken("nt_", new Uint8Array(24)),
      await issue({ revokedAt: AT - 1 }),
    ];
    for (const token of presented) {
      const res = await bearerApp(service).request("/api/token", { headers: { Authorization: `Bearer ${token}` } });
      expect(`${res.status} ${res.headers.get("WWW-Authenticate")}`).toBe('401 Bearer error="invalid_token"');
      expect(await res.json()).toEqual({ error: "invalid_token" });
    }
    const expired = await bearerApp(service, EXPIRES_AT).request("/api/token", { headers: { Authorization: `Bearer ${valid}` } });
    expect(`${expired.status} ${expired.headers.get("WWW-Authenticate")}`).toBe('401 Bearer error="invalid_token"');
  });

  it("answers 403 insufficient_scope, naming the scope the route demands", async () => {
    const { service, issue } = bearerService();
    const token = await issue();
    const app = guardedApp([requireBearer({ tokens: perRequest(service), scopes: ["notes:write"], now: () => AT })]);
    const res = await app.request("/account/passkeys", { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBe('Bearer error="insufficient_scope", scope="notes:write"');
    expect(await res.json()).toEqual({ error: "insufficient_scope" });
  });

  it("answers 403 to a token holding one of two scopes, naming both", async () => {
    const { service, issue } = bearerService();
    const token = await issue();
    const app = guardedApp([requireBearer({ tokens: perRequest(service), scopes: ["notes:read", "notes:write"], now: () => AT })]);
    const res = await app.request("/account/passkeys", { headers: { Authorization: `Bearer ${token}` } });
    expect([res.status, res.headers.get("WWW-Authenticate")]).toEqual([403, 'Bearer error="insufficient_scope", scope="notes:read notes:write"']);
  });

  it("answers 503 with no challenge when the store cannot be read", async () => {
    const { service } = bearerService(true);
    const token = formatAccessToken("nt_", new Uint8Array(24));
    const res = await bearerApp(service).request("/api/token", { headers: { Authorization: `Bearer ${token}` } });
    expect({ ...(await bodyOf(res)), challenge: res.headers.get("WWW-Authenticate") }).toEqual({
      status: 503,
      body: JSON.stringify({ error: "Service Unavailable" }),
      challenge: null,
    });
  });

  it("throws at construction when `scopes` is missing or empty, naming the opt-out", () => {
    const { service } = bearerService();
    // @ts-expect-error — `scopes` is required.
    expect(() => requireBearer({ tokens: perRequest(service) })).toThrow("requireBearer: `scopes` names no scope");
    // @ts-expect-error — an empty list demands nothing, which only "any" may say.
    expect(() => requireBearer({ tokens: perRequest(service), scopes: [] })).toThrow('pass "any"');
  });

  it('admits a valid token of any scope under `scopes: "any"`, and still refuses an invalid one', async () => {
    const { service, issue } = bearerService();
    const app = guardedApp([requireBearer({ tokens: perRequest(service), scopes: "any", now: () => AT })]);
    mapHandler(app, "GET", "/api/token", (context) => new Response(accessTokenCtx.get(context).id));
    const statusOf = async (token: string) => (await app.request("/api/token", { headers: { Authorization: `Bearer ${token}` } })).status;
    expect([await statusOf(await issue()), await statusOf(await issue({ scopes: ["notes:write"] })), await statusOf("nt_short")]).toEqual([
      200, 200, 401,
    ]);
  });

  it("refuses at compile time a scope the service was not configured with", () => {
    const { service } = bearerService();
    // @ts-expect-error — "admin" is not one of the service's scopes.
    expect(() => requireBearer({ tokens: perRequest(service), scopes: ["admin"] })).not.toThrow();
  });
});

describe("createAuthGuards — the auth guards' outage", () => {
  const readable = createFakeSessions([createFakeAuthUser()]);
  const cases: readonly { guards: AuthRouteGroup["guards"]; sessions: Pick<AuthSessionStore, "resolve">; mediums: readonly AuthMedium[] }[] = [
    { guards: ["resolve-auth"], sessions: unavailableSessions, mediums: ["html", "json"] },
    { guards: ["require-auth"], sessions: unavailableSessions, mediums: ["html", "json"] },
    { guards: ["require-auth", "require-enrollment"], sessions: readable, mediums: ["html", "json"] },
    { guards: ["require-auth", "require-pending-enrollment"], sessions: readable, mediums: ["html", "json"] },
  ];

  function groupApp(guards: AuthRouteGroup["guards"], sessions: Pick<AuthSessionStore, "resolve">, medium: AuthMedium, onRefuse: RefuseHook) {
    const { guards: groups } = createAuthGuards({
      routes: { account: flatAccountMap },
      groups: [{ path: ["account"], guards, medium, clearsStepUp: true }],
      auth: guardOptions(sessions),
      enrollment: { factors: perRequest(unavailableFactors), ...enrollment },
      web: {},
      origin: { allowedOrigins: ["http://localhost"] },
      rateLimit: { account: false },
      onRefuse,
    });
    return guardedApp(
      groups.flatMap((group) => group.guards ?? []),
      { userId: "u1" },
    );
  }

  for (const { guards, sessions, mediums } of cases) {
    for (const medium of mediums) {
      it(`answers a ${medium} group's [${guards.join(", ")}] outage ${medium === "html" ? "through the chain options' `onRefuse`" : "in JSON, asking no hook"}`, async () => {
        const { refusals, hook } = recordingOutagePage();
        const res = await groupApp(guards, sessions, medium, hook).request("/account/passkeys");

        expect({ answer: await typedBodyOf(res), refusals }).toEqual(
          medium === "html" ? { answer: OUTAGE_PAGE, refusals: [AUTH_OUTAGE] } : { answer: JSON_OUTAGE, refusals: [] },
        );
      });
    }
  }
});

describe("createAuthGuards — the HTML groups' refusal hook", () => {
  const EXPIRED: Refusal = { guard: "csrf", status: 403, reason: "expired" };

  function chainAt(auth: typeof authMap | ReturnType<typeof defineAuthRoutes<"/login">>, onRefuse?: RefuseHook) {
    return createAuthGuards({
      routes: { auth, account: accountMap, admin: adminMap },
      auth: guardOptions(createFakeSessions([createFakeAuthUser()])),
      enrollment: { factors: satisfied, ...enrollment },
      web: {},
      origin: { allowedOrigins: ["http://localhost"] },
      rateLimit: FAKE_UNLIMITED_GROUPS,
      ...(onRefuse === undefined ? {} : { onRefuse }),
    }).guards;
  }

  function hookOf(groups: ReturnType<typeof chainAt>, path: string): RefuseHook | undefined {
    const group = groups.find((candidate) => candidate.paths.includes(path));
    if (group === undefined) throw new Error(`no group covers ${path}`);
    return group.onRefuse;
  }

  function recordingHook() {
    const seen: string[] = [];
    const hook: RefuseHook = (c, refusal) => {
      seen.push(`${c.method} ${c.url.pathname} ${refusal.guard}`);
      return new Response(`app answered ${refusal.guard}`, { status: refusal.status });
    };
    return { seen, hook };
  }

  async function ask(hook: RefuseHook | undefined, method: string, path: string, refusal: Refusal, headers: Record<string, string> = {}) {
    if (hook === undefined) return "no hook";
    const res = await hook(createTestContext(new Request(`http://localhost${path}`, { method, headers })), refusal);
    if (res === undefined) return "declined";
    return { status: res.status, location: res.headers.get("location"), hxRedirect: res.headers.get("hx-redirect"), body: await res.text() };
  }

  const toConfirm = { status: 303, location: "/auth/signout", hxRedirect: null, body: "" };

  const cases: Array<{ name: string; method: string; path: string; refusal: Refusal; answer: unknown; asked: boolean }> = [
    {
      name: "sends an expired-token sign-out POST to the confirm page",
      method: "POST",
      path: "/auth/signout",
      refusal: EXPIRED,
      answer: toConfirm,
      asked: false,
    },
    {
      name: "sends a missing-token sign-out POST to the confirm page",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "csrf", status: 403, reason: "missing-token" },
      answer: toConfirm,
      asked: false,
    },
    {
      name: "passes an unbound-subject CSRF refusal of a sign-out POST to the app's hook",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "csrf", status: 403, reason: "unbound-subject" },
      answer: { status: 403, location: null, hxRedirect: null, body: "app answered csrf" },
      asked: true,
    },
    {
      name: "passes a no-policy CSRF refusal of a sign-out POST to the app's hook, since no confirm page can carry a token",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "csrf", status: 403, reason: "no-policy" },
      answer: { status: 403, location: null, hxRedirect: null, body: "app answered csrf" },
      asked: true,
    },
    {
      name: "passes a CSRF refusal of the sign-in POST to the app's hook",
      method: "POST",
      path: "/auth/signin",
      refusal: EXPIRED,
      answer: { status: 403, location: null, hxRedirect: null, body: "app answered csrf" },
      asked: true,
    },
    {
      name: "passes an oversized sign-out POST's 413 to the app's hook",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "csrf", status: 413, reason: "too-large" },
      answer: { status: 413, location: null, hxRedirect: null, body: "app answered csrf" },
      asked: true,
    },
    {
      name: "passes an origin refusal of a sign-out POST to the app's hook",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "origin", status: 403, reason: "cross-site" },
      answer: { status: 403, location: null, hxRedirect: null, body: "app answered origin" },
      asked: true,
    },
    {
      name: "passes an absent limiter binding's 503 on a sign-out POST to the app's hook",
      method: "POST",
      path: "/auth/signout",
      refusal: { guard: "rate-limit", status: 503, reason: "binding-absent" },
      answer: { status: 503, location: null, hxRedirect: null, body: "app answered rate-limit" },
      asked: true,
    },
  ];

  for (const { name, method, path, refusal, answer, asked } of cases) {
    it(name, async () => {
      const { seen, hook } = recordingHook();
      const auth = hookOf(chainAt(authMap, hook), "/auth/signout");
      expect({ answer: await ask(auth, method, path, refusal), seen }).toEqual({
        answer,
        seen: asked ? [`${method} ${path} ${refusal.guard}`] : [],
      });
    });
  }

  it("answers an htmx sign-out POST's expired token with a 204 carrying HX-Redirect to the confirm page", async () => {
    const auth = hookOf(chainAt(authMap), "/auth/signout");
    expect(await ask(auth, "POST", "/auth/signout", EXPIRED, { "HX-Request": "true" })).toEqual({
      status: 204,
      location: null,
      hxRedirect: "/auth/signout",
      body: "",
    });
  });

  it("recovers a sign-out with no onRefuse passed, declining every other refusal to the chain's hook", async () => {
    const auth = hookOf(chainAt(authMap), "/auth/signout");
    expect({
      signout: await ask(auth, "POST", "/auth/signout", EXPIRED),
      unbound: await ask(auth, "POST", "/auth/signout", { guard: "csrf", status: 403, reason: "unbound-subject" }),
      signin: await ask(auth, "POST", "/auth/signin", EXPIRED),
    }).toEqual({ signout: toConfirm, unbound: "declined", signin: "declined" });
  });

  describe("a declining hook passed both here and as the chain's", () => {
    const groupsAsked = [
      { name: "behind the sign-out recovery", path: "/auth/signout", at: "/auth/signin" },
      { name: "with no sign-out recovery", path: "/account/sessions", at: "/account/sessions" },
    ];

    for (const { name, path, at } of groupsAsked) {
      it(`is asked once per refusal ${name}, the answer unchanged`, async () => {
        const asked: string[] = [];
        const both: RefuseHook = (c) => {
          asked.push(c.url.pathname);
          return undefined;
        };
        const context = createTestContext(new Request(`http://localhost${at}`, { method: "POST" }));
        requestLog.set(context, captureLogs().logger);
        refuseHookCtx.set(context, both);

        const res = await createRefusalAnswer(hookOf(chainAt(authMap, both), path))(context, EXPIRED);

        expect({ status: res.status, body: await res.text(), asked }).toEqual({ status: 403, body: "Forbidden", asked: [at] });
      });
    }

    it("still recovers the sign-out ahead of it, never asking it", async () => {
      const asked: string[] = [];
      const both: RefuseHook = (c) => {
        asked.push(c.url.pathname);
        return undefined;
      };
      const context = createTestContext(new Request("http://localhost/auth/signout", { method: "POST" }));
      requestLog.set(context, captureLogs().logger);
      refuseHookCtx.set(context, both);

      const res = await createRefusalAnswer(hookOf(chainAt(authMap, both), "/auth/signout"))(context, EXPIRED);

      expect({ status: res.status, location: res.headers.get("location"), asked }).toEqual({ status: 303, location: "/auth/signout", asked: [] });
    });
  });

  describe("an answering hook passed both here and as the chain's", () => {
    function answeringAt() {
      const asked: string[] = [];
      const both: RefuseHook = (c) => {
        asked.push(c.url.pathname);
        return new Response("app answered", { status: 409 });
      };
      return { asked, both };
    }

    function refusedAt(path: string, chainHook: RefuseHook) {
      const context = createTestContext(new Request(`http://localhost${path}`, { method: "POST" }));
      requestLog.set(context, captureLogs().logger);
      refuseHookCtx.set(context, chainHook);
      return context;
    }

    it("is asked once for a refusal the recovery does not own, its answer used", async () => {
      const { asked, both } = answeringAt();

      const res = await createRefusalAnswer(hookOf(chainAt(authMap, both), "/auth/signout"))(refusedAt("/auth/signin", both), EXPIRED);

      expect({ status: res.status, body: await res.text(), asked }).toEqual({ status: 409, body: "app answered", asked: ["/auth/signin"] });
    });

    it("is never asked for an expired sign-out, which the recovery answers first", async () => {
      const { asked, both } = answeringAt();

      const res = await createRefusalAnswer(hookOf(chainAt(authMap, both), "/auth/signout"))(refusedAt("/auth/signout", both), EXPIRED);

      expect({ status: res.status, location: res.headers.get("location"), asked }).toEqual({ status: 303, location: "/auth/signout", asked: [] });
    });
  });

  it("falls through to the chain's hook when the app's hook declines a refusal the recovery does not own", async () => {
    const auth = hookOf(
      chainAt(authMap, () => undefined),
      "/auth/signout",
    );
    expect({ signout: await ask(auth, "POST", "/auth/signout", EXPIRED), signin: await ask(auth, "POST", "/auth/signin", EXPIRED) }).toEqual({
      signout: toConfirm,
      signin: "declined",
    });
  });

  it("recovers the sign-out at the path the app mounted auth under, and not at the default one", async () => {
    const { seen, hook } = recordingHook();
    const auth = hookOf(chainAt(defineAuthRoutes("/login"), hook), "/login/signout");
    expect({
      mounted: await ask(auth, "POST", "/login/signout", EXPIRED),
      defaultPath: await ask(auth, "POST", "/auth/signout", EXPIRED),
      seen,
    }).toEqual({
      mounted: { status: 303, location: "/login/signout", hxRedirect: null, body: "" },
      defaultPath: { status: 403, location: null, hxRedirect: null, body: "app answered csrf" },
      seen: ["POST /auth/signout csrf"],
    });
  });

  it("leaves a group not holding the sign-out without the recovery: no hook with none passed, the app's own otherwise", async () => {
    const { seen, hook } = recordingHook();
    const unhooked = hookOf(chainAt(authMap), "/account/passkeys");
    const hooked = hookOf(chainAt(authMap, hook), "/account/passkeys");
    expect({
      unhooked: await ask(unhooked, "POST", "/auth/signout", EXPIRED),
      hooked: await ask(hooked, "POST", "/auth/signout", EXPIRED),
      seen,
    }).toEqual({
      unhooked: "no hook",
      hooked: { status: 403, location: null, hxRedirect: null, body: "app answered csrf" },
      seen: ["POST /auth/signout csrf"],
    });
  });

  describe("the stale sign-in recovery", () => {
    const STALE: Refusal = { guard: "csrf", status: 403, reason: "subject-mismatch" };
    const SIGNED_IN_TOKEN = base64urlEncode(new Uint8Array(32));

    function signinHook(web: { readonly returnParam?: string }, onRefuse?: RefuseHook) {
      const groups = createAuthGuards({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: guardOptions(createFakeSessions([createFakeAuthUser()])),
        enrollment: { factors: satisfied, ...enrollment },
        web,
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: FAKE_UNLIMITED_GROUPS,
        ...(onRefuse === undefined ? {} : { onRefuse }),
      }).guards;
      return hookOf(groups, "/auth/signout");
    }

    function customAuthHook(auth: RouteMap) {
      const groups = createAuthGuards({
        routes: { auth },
        auth: guardOptions(createFakeSessions([createFakeAuthUser()])),
        enrollment: { factors: satisfied, ...enrollment },
        web: {},
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: { auth: false },
        groups: [{ path: ["auth"], guards: ["resolve-auth"], medium: "html" }],
      }).guards;
      return hookOf(groups, "/auth/signout");
    }

    async function askHolding(hook: RefuseHook | undefined, path: string, refusal: Refusal, token: string | null = SIGNED_IN_TOKEN) {
      if (hook === undefined) return "no hook";
      const context = createTestContext(new Request(`http://localhost${path}`, { method: "POST" }));
      sessionCtx.set(context, createSession<Record<string, unknown>>("sid-1", [token === null ? {} : { [AUTH_SESSION_TOKEN_KEY]: token }, {}]));
      const res = await hook(context, refusal);
      if (res === undefined) return "declined";
      return { status: res.status, location: res.headers.get("location"), body: await res.text() };
    }

    it("sends a subject-mismatch sign-in POST from a token-holding session back to the sign-in page with its return-to", async () => {
      expect(await askHolding(signinHook({}), "/auth/signin?next=%2Fapp", STALE)).toEqual({
        status: 303,
        location: "/auth/signin?next=%2Fapp",
        body: "",
      });
    });

    it("carries the return-to under the web options' returnParam", async () => {
      const hook = signinHook({ returnParam: "return_to" });
      expect({
        named: await askHolding(hook, "/auth/signin?return_to=%2Fapp", STALE),
        next: await askHolding(hook, "/auth/signin?next=%2Fapp", STALE),
      }).toEqual({
        named: { status: 303, location: "/auth/signin?return_to=%2Fapp", body: "" },
        next: { status: 303, location: "/auth/signin", body: "" },
      });
    });

    it("composes no sign-in recovery for a custom auth map without `signinSubmit`, while the sign-out recovery still works", async () => {
      const custom = route("/auth", { signin: get("/signin"), signoutConfirm: get("/signout"), signout: post("/signout") });
      const hook = customAuthHook(custom);
      expect({
        signin: await askHolding(hook, "/auth/signin?next=%2Fapp", STALE),
        signout: await askHolding(hook, "/auth/signout", STALE),
      }).toEqual({ signin: "declined", signout: { status: 303, location: "/auth/signout", body: "" } });
    });

    it("recovers a signed-out session's subject-mismatch itself and leaves the refusals it declines to the consumer's onRefuse", async () => {
      const { seen, hook } = recordingHook();
      const auth = signinHook({}, hook);
      expect({
        signedOut: await askHolding(auth, "/auth/signin?next=%2Fapp", STALE, null),
        expired: await askHolding(auth, "/auth/signin?next=%2Fapp", EXPIRED),
        seen,
      }).toEqual({
        signedOut: { status: 303, location: "/auth/signin?next=%2Fapp", body: "" },
        expired: { status: 403, location: null, body: "app answered csrf" },
        seen: ["POST /auth/signin csrf"],
      });
    });

    it("sends a subject-mismatch sign-up POST back to the sign-up page with its return-to, signed in or not, and leaves an expired one to onRefuse", async () => {
      const { seen, hook } = recordingHook();
      const auth = signinHook({}, hook);
      expect({
        signedIn: await askHolding(auth, "/auth/signup?next=%2Fapp", STALE),
        signedOut: await askHolding(auth, "/auth/signup?next=%2Fapp", STALE, null),
        expired: await askHolding(auth, "/auth/signup?next=%2Fapp", EXPIRED, null),
        seen,
      }).toEqual({
        signedIn: { status: 303, location: "/auth/signup?next=%2Fapp", body: "" },
        signedOut: { status: 303, location: "/auth/signup?next=%2Fapp", body: "" },
        expired: { status: 403, location: null, body: "app answered csrf" },
        seen: ["POST /auth/signup csrf"],
      });
    });

    it("composes no sign-up recovery for a custom auth map without `signupSubmit`, while the sign-out recovery still works", async () => {
      const custom = route("/auth", { signup: get("/signup"), signoutConfirm: get("/signout"), signout: post("/signout") });
      const hook = customAuthHook(custom);
      expect({
        signup: await askHolding(hook, "/auth/signup?next=%2Fapp", STALE),
        signout: await askHolding(hook, "/auth/signout", STALE),
      }).toEqual({ signup: "declined", signout: { status: 303, location: "/auth/signout", body: "" } });
    });

    it("composes the sign-up recovery for a custom auth map holding only the sign-up routes", async () => {
      const groups = createAuthGuards({
        routes: { auth: route("/auth", { signup: get("/signup"), signupSubmit: post("/signup") }) },
        auth: guardOptions(createFakeSessions([createFakeAuthUser()])),
        enrollment: { factors: satisfied, ...enrollment },
        web: {},
        origin: { allowedOrigins: ["http://localhost"] },
        rateLimit: { auth: false },
        groups: [{ path: ["auth"], guards: ["resolve-auth"], medium: "html" }],
      }).guards;
      expect(await askHolding(hookOf(groups, "/auth/signup"), "/auth/signup?next=%2Fapp", STALE, null)).toEqual({
        status: 303,
        location: "/auth/signup?next=%2Fapp",
        body: "",
      });
    });
  });
});
