import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import type { RefuseHook } from "../../context/types";
import { importKeyRing } from "../../crypto/keyring/ring";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { CSRF_FIELD_DEFAULT } from "../../form/constants";
import { issueCsrfToken } from "../../form/csrf";
import type { Logger } from "../../logging/types";
import type { RateLimit } from "../../security/types";
import { createAnonymousSession } from "../../session/anonymous";
import { createD1Client } from "../../storage/db/client";
import { createFakeAuthBackChannel } from "../../testing/back-channel";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { mapHandler } from "../../testing/route";
import type { FakeAuthBackChannel } from "../../testing/types";
import { requireAuth } from "../web/guards";
import { authCtx } from "../web/identity";
import { FAKE_RATE_LIMITS, fakeLimiterContribution } from "../web/web.fixture";
import { createAuthRelyingGuards } from "./guards";
import { createAuthRelying } from "./kit";
import { registerAuthRelying } from "./register";
import { requireClientRole } from "./roles";
import { defineAuthRelyingRoutes } from "./routes";
import { authGrantCtx, createAuthRelyingServices } from "./services";
import type { AuthBackChannelBinding, AuthRelyingKitOptions, AuthRelyingOptions, AuthRelyingRouteOptions } from "./types";

/** The bindings the relying mount reads. @internal */
export interface RelyingEnv extends Record<string, unknown> {
  readonly SESSION_SECRET: string;
  readonly CSRF_SECRET: string;
  readonly LIMITER: RateLimit;
}

/** The app's own origin, which its callback and post-logout URIs are registered under. @internal */
export const APP_ORIGIN = "https://notes.example.test";

/** The auth host's origin, the `iss` every callback must carry. @internal */
export const ISSUER = "https://auth.example.test";

/** The app's client id on the auth host. @internal */
export const CLIENT_ID = "01920000-0000-7000-8000-0000000000c1";

/** The app's client secret on the auth host. @internal */
export const fixedClientSecret = base64urlEncode(new Uint8Array(32).fill(9));

/** The routes every test mounts, under `/auth`. @internal */
export const relyingRoutes = defineAuthRelyingRoutes("/auth");

/** A stand-in for the auth host's back channel holding this app's client, granting `role` with a step-up at `1`. @internal */
export function createFakeIssuer(role = "member"): FakeAuthBackChannel {
  return createFakeAuthBackChannel({ clientId: CLIENT_ID, clientSecret: fixedClientSecret, role, stepUpAt: 1 });
}

/** The service options a test builds `createAuthRelyingServices` from, over `binding`, each replaceable. @internal */
export function relyingOptions(
  binding: AuthBackChannelBinding,
  overrides: Partial<AuthRelyingOptions<RelyingEnv>> = {},
): AuthRelyingOptions<RelyingEnv> {
  return {
    issuer: ISSUER,
    binding: () => binding,
    clientId: CLIENT_ID,
    clientSecret: () => fixedClientSecret,
    logger: () => nullLogger,
    ...overrides,
  };
}

/** The route options a test mounts with, over `binding`, each replaceable. @internal */
export function relyingRouteOptions(
  binding: AuthBackChannelBinding,
  overrides: Partial<AuthRelyingRouteOptions<RelyingEnv>> = {},
): AuthRelyingRouteOptions<RelyingEnv> {
  return { logger: () => nullLogger, services: createAuthRelyingServices<RelyingEnv>(relyingOptions(binding)), ...overrides };
}

/** An app in central mode as one mounts it: the routes under `/auth`, `/notes` behind `requireAuth`, `/admin` behind `requireClientRole(["admin"])`, and `/page` rendering a sign-out token. @internal */
export function mountRelying(
  issuer = createFakeIssuer(),
  overrides: Partial<AuthRelyingRouteOptions<RelyingEnv>> = {},
  cacheMs = 0,
  appLogger: Logger = nullLogger,
  serviceOverrides: Partial<AuthRelyingOptions<RelyingEnv>> = {},
) {
  const services = createAuthRelyingServices<RelyingEnv>({ ...relyingOptions(issuer.binding, serviceOverrides), cacheMs });
  const options: AuthRelyingRouteOptions<RelyingEnv> = { ...relyingRouteOptions(issuer.binding, overrides), services };
  const app = new Forge<RelyingEnv>(appLogger);
  applyMiddlewareChain<RelyingEnv>(app, {
    securityHeaders: {},
    trustCfHeaders: true,
    rateLimits: FAKE_RATE_LIMITS,
    session: createAnonymousSession<RelyingEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]), subject: "session" },
    contributions: [
      fakeLimiterContribution,
      createAuthRelyingGuards<RelyingEnv>({
        routes: relyingRoutes,
        services,
        origin: { allowedOrigins: [APP_ORIGIN] },
        rateLimit: { binding: "LIMITER" },
      }),
    ],
  });
  registerAuthRelying(app, relyingRoutes, options);
  const signedIn = requireAuth<RelyingEnv>({
    services,
    factors: services.factors,
    signinPath: relyingRoutes.signin.href(),
    stepUpPath: relyingRoutes.stepUp.href(),
  });
  mapHandler(app, "GET", "/notes", {
    middleware: [signedIn],
    handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
  });
  mapHandler(app, "GET", "/admin", { middleware: [signedIn, requireClientRole(["admin"])], handler: () => new Response("admin") });
  mapHandler(app, "GET", "/page", async (context) => new Response(await issueCsrfToken(context, relyingRoutes.signout.href())));
  return { app, issuer };
}

/** The kit options a test builds `createAuthRelying` from, over the fake `issuer` and a D1 stub holding no cursor, each replaceable. @internal */
export function relyingKitOptions(
  issuer: FakeAuthBackChannel,
  overrides: Partial<AuthRelyingKitOptions<RelyingEnv>> = {},
): AuthRelyingKitOptions<RelyingEnv> {
  return {
    issuer: ISSUER,
    clientId: CLIENT_ID,
    binding: () => issuer.binding,
    clientSecret: () => fixedClientSecret,
    routes: relyingRoutes,
    origin: { allowedOrigins: [APP_ORIGIN] },
    rateLimit: { binding: "LIMITER" },
    logger: () => nullLogger,
    deletions: { db: () => createD1Client(createFakeD1(), { logger: nullLogger }), onDeletions: () => {}, logger: () => nullLogger },
    ...overrides,
  };
}

/** An app in central mode mounted through `createAuthRelying`: the routes under `/auth`, `/notes` behind `requireSignedIn`, `/admin` behind `requireRole(["admin"])`, and `/page` rendering a sign-out token. @internal */
export function mountRelyingKit(
  options: {
    readonly issuer?: FakeAuthBackChannel;
    readonly overrides?: Partial<AuthRelyingKitOptions<RelyingEnv>>;
    readonly onRefuse?: RefuseHook<RelyingEnv>;
  } = {},
) {
  const issuer = options.issuer ?? createFakeIssuer();
  const kit = createAuthRelying<RelyingEnv>(relyingKitOptions(issuer, options.overrides));
  const app = new Forge<RelyingEnv>(nullLogger);
  applyMiddlewareChain<RelyingEnv>(app, {
    securityHeaders: {},
    trustCfHeaders: true,
    rateLimits: FAKE_RATE_LIMITS,
    session: createAnonymousSession<RelyingEnv>({ ring: (bindings) => importKeyRing([bindings.SESSION_SECRET]), storage: "cookie" }),
    csrf: { ring: (bindings) => importKeyRing([bindings.CSRF_SECRET]), subject: "session" },
    contributions: [fakeLimiterContribution, kit.contribution],
    ...(options.onRefuse === undefined ? {} : { onRefuse: options.onRefuse }),
  });
  kit.register(app);
  const signedIn = kit.requireSignedIn();
  mapHandler(app, "GET", "/notes", {
    middleware: [signedIn],
    handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
  });
  mapHandler(app, "GET", "/admin", { middleware: [signedIn, kit.requireRole(["admin"])], handler: () => new Response("admin") });
  mapHandler(app, "GET", "/page", async (context) => new Response(await issueCsrfToken(context, relyingRoutes.signout.href())));
  return { app, kit, issuer };
}

const BINDINGS: RelyingEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};

/** One browser on the app's origin, or on the `origin` a proxy in front of the app forwards to, keeping every cookie the app sets and dropping one it expires. @internal */
export function relyingBrowser(app: Forge<RelyingEnv>, client: { readonly limiter?: RateLimit; readonly origin?: string } = {}) {
  const bindings = { ...BINDINGS, ...(client.limiter === undefined ? {} : { LIMITER: client.limiter }) };
  const jar = new Map<string, string>();
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const headers = {
      "cf-connecting-ip": "203.0.113.7",
      ...(init.headers as Record<string, string> | undefined),
      ...(cookie === "" ? {} : { cookie }),
    };
    const res = await app.request(`${client.origin ?? APP_ORIGIN}${path}`, { ...init, headers }, bindings);
    for (const set of res.headers.getSetCookie()) {
      const [pair = ""] = set.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0\b/i.test(set)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  }
  async function complete(startPath: string, overrides: Record<string, string>): Promise<Response> {
    const started = await send(startPath);
    const authorize = new URL(started.headers.get("location") ?? "");
    const query = new URLSearchParams({
      code: `c0de-${authorize.searchParams.get("state") ?? ""}`,
      state: authorize.searchParams.get("state") ?? "",
      iss: ISSUER,
      ...overrides,
    });
    return send(`${relyingRoutes.callback.href()}?${query.toString()}`);
  }
  const signIn = (overrides: Record<string, string> = {}) => complete(relyingRoutes.signin.href(), overrides);
  const signInPopup = (overrides: Record<string, string> = {}) => complete(relyingRoutes.signinPopup.href(), overrides);
  async function signOut(origin = APP_ORIGIN): Promise<Response> {
    const token = await (await send("/page")).text();
    return send(relyingRoutes.signout.href(), {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ [CSRF_FIELD_DEFAULT]: token }).toString(),
    });
  }
  return { get: (path: string) => send(path), send, signIn, signInPopup, signOut, jar };
}

/** A second browser holding a copy of every cookie `browser` holds. @internal */
export function copiedBrowser(app: Forge<RelyingEnv>, browser: ReturnType<typeof relyingBrowser>) {
  const copy = relyingBrowser(app);
  for (const [name, value] of browser.jar) copy.jar.set(name, value);
  return copy;
}
