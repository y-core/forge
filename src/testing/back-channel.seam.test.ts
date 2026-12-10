import { describe, expect, it } from "bun:test";

// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { applyMiddlewareChain, Forge } from "@y-core/forge/app";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import type { MiddlewareContribution } from "@y-core/forge/app";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { authGrantCtx, createAuthRelying, defineAuthRelyingRoutes } from "@y-core/forge/auth/relying";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { authCtx } from "@y-core/forge/auth/web";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { importKeyRing } from "@y-core/forge/crypto/keyring";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import type { RateLimit } from "@y-core/forge/security";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { createAnonymousSession } from "@y-core/forge/session";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { createD1Client } from "@y-core/forge/storage/db";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import { createFakeAuthBackChannel, createFakeD1, mapHandler, nullLogger } from "@y-core/forge/testing";
// oxlint-disable-next-line eslint/no-restricted-imports -- the subject is the published surface a relying app imports: only the package specifier proves the seam works through the export map
import type { FakeAuthBackChannel } from "@y-core/forge/testing";

interface Env extends Record<string, unknown> {
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
  readonly LIMITER: RateLimit;
}

const APP_ORIGIN = "https://notes.example.test";
const ISSUER = "https://auth.example.test";
const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";
const CLIENT_SECRET = "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk";
const ENV: Env = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};
const limiterContribution: MiddlewareContribution = {
  bindings: [{ name: "LIMITER", methods: ["limit"], label: "a rate-limit binding", optional: true }],
};

function mountNotes(fake: FakeAuthBackChannel) {
  const kit = createAuthRelying<Env>({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    binding: () => fake.binding,
    clientSecret: () => CLIENT_SECRET,
    routes: defineAuthRelyingRoutes("/auth"),
    origin: { allowedOrigins: [APP_ORIGIN] },
    rateLimit: { binding: "LIMITER" },
    logger: () => nullLogger,
    deletions: { db: () => createD1Client(createFakeD1(), { logger: nullLogger }), onDeletions: () => {}, logger: () => nullLogger },
  });
  const app = new Forge<Env>(nullLogger);
  applyMiddlewareChain<Env>(app, {
    securityHeaders: {},
    trustCfHeaders: true,
    rateLimits: { LIMITER: { limit: 10, period: 60 } },
    session: createAnonymousSession<Env>({ ring: (env) => importKeyRing([env.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (env) => importKeyRing([env.CSRF_SECRET]), subject: "session" },
    contributions: [limiterContribution, kit.contribution],
  });
  kit.register(app);
  const signedIn = kit.requireSignedIn();
  mapHandler(app, "GET", "/notes", {
    middleware: [signedIn],
    handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
  });
  mapHandler(app, "GET", "/admin", { middleware: [signedIn, kit.requireRole(["admin"])], handler: () => new Response("admin") });
  return app;
}

function browserOf(app: Forge<Env>) {
  const jar = new Map<string, string>();
  return async (path: string): Promise<Response> => {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const headers: Record<string, string> = { "cf-connecting-ip": "203.0.113.7", ...(cookie === "" ? {} : { cookie }) };
    const res = await app.request(`${APP_ORIGIN}${path}`, { headers }, ENV);
    for (const set of res.headers.getSetCookie()) {
      const [pair = ""] = set.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0\b/i.test(set)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
}

async function signIn(get: (path: string) => Promise<Response>) {
  const guarded = await get("/notes");
  const signinPath = guarded.headers.get("location") ?? "";
  const started = await get(signinPath);
  const authorize = new URL(started.headers.get("location") ?? "");
  const state = authorize.searchParams.get("state") ?? "";
  const callback = await get(`/auth/callback?${new URLSearchParams({ code: `c0de-${state}`, state, iss: ISSUER }).toString()}`);
  return { guarded, signinPath, started, authorize, state, callback };
}

describe("createFakeAuthBackChannel behind createAuthRelying, imported as a relying app does", () => {
  it("signs a visitor in from a guarded page and back to it, granting the fake's user and role", async () => {
    const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const get = browserOf(mountNotes(fake));
    const { guarded, signinPath, started, authorize, state, callback } = await signIn(get);
    const notes = await get("/notes");

    expect({
      guarded: [guarded.status, new URL(signinPath, APP_ORIGIN).pathname],
      started: [started.status, `${authorize.origin}${authorize.pathname}`, authorize.searchParams.get("client_id"), state.length > 0],
      callback: callback.status,
      notes: [notes.status, await notes.json()],
    }).toEqual({
      guarded: [302, "/auth/signin"],
      started: [302, `${ISSUER}/authorize`, CLIENT_ID, true],
      callback: 303,
      notes: [200, { userId: fake.state.user.id, role: "member" }],
    });
  });

  it("redeems the code once, with the configured client id, secret and callback URI", async () => {
    const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    await signIn(browserOf(mountNotes(fake)));
    const redeemed = fake.calls
      .filter((call) => call.method === "token")
      .map((call) => (call.method === "token" ? [call.input.clientId, call.input.clientSecret, call.input.redirectUri] : []));

    expect(redeemed).toEqual([[CLIENT_ID, CLIENT_SECRET, `${APP_ORIGIN}/auth/callback`]]);
  });

  it.each([
    { role: "admin", status: 200, body: "admin" },
    { role: "member", status: 403, body: "Forbidden" },
  ])("answers /admin $status once the auth host grants $role", async ({ role, status, body }) => {
    const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const get = browserOf(mountNotes(fake));
    await signIn(get);
    fake.state.role = role;
    const res = await get("/admin");

    expect({ status: res.status, body: await res.text() }).toEqual({ status, body });
  });

  it("answers a signed-in /notes 503 while the auth host cannot resolve the session", async () => {
    const fake = createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    const get = browserOf(mountNotes(fake));
    await signIn(get);
    fake.state.faults.resolve = "unavailable";
    const res = await get("/notes");

    expect({ status: res.status, body: await res.text() }).toEqual({ status: 503, body: "Service Unavailable" });
  });
});
