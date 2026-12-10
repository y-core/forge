import { Forge } from "../../app/forge-app";
import { applyMiddlewareChain } from "../../app/middleware-chain";
import { importKeyRing } from "../../crypto/keyring/ring";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { CSRF_FIELD_DEFAULT } from "../../form/constants";
import { issueCsrfToken } from "../../form/csrf";
import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { RateLimit } from "../../security/types";
import { createAnonymousSession } from "../../session/anonymous";
import { nullLogger } from "../../testing/context";
import { mapHandler } from "../../testing/route";
import type {
  AuthBackChannelDeletionsInput,
  AuthBackChannelSession,
  AuthBackChannelTokenInput,
  AuthBackChannelUserExistsInput,
} from "../clients/types";
import { requireAuth } from "../web/guards";
import { authCtx } from "../web/identity";
import { FAKE_RATE_LIMITS, fakeLimiterContribution } from "../web/web.fixture";
import { createAuthRelyingGuards } from "./guards";
import { registerAuthRelying } from "./register";
import { requireClientRole } from "./roles";
import { defineAuthRelyingRoutes } from "./routes";
import { authGrantCtx, createAuthRelyingServices } from "./services";
import type { AuthBackChannelBinding, AuthRelyingOptions, AuthRelyingRouteOptions } from "./types";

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

/** What the stub auth host answers `/token` with in place of a session. @internal */
export type StubTokenAnswer = "session" | "invalid_grant" | "invalid_client" | "down" | "hang";

/** One call the stub auth host received: its method, the `tokenHash` it carried as base64url, and its input. @internal */
export interface StubCall {
  readonly method: keyof AuthBackChannelBinding;
  readonly tokenHash: string | null;
  readonly input: StubInput;
}

type StubInput = Partial<AuthBackChannelTokenInput & AuthBackChannelDeletionsInput & AuthBackChannelUserExistsInput>;

/** A stand-in for the auth host's back channel: it redeems any code for a child under the presented hash, resolves and revokes the children it holds, and records every call. @internal */
export function createFakeIssuer(role = "member") {
  const calls: StubCall[] = [];
  const children = new Set<string>();
  const state = { token: "session" as StubTokenAnswer, revoke: "ok" as "ok" | "down" };
  const answer = (tokenHash: string): AuthBackChannelSession => ({
    user: { id: "01920000-0000-7000-8000-00000000000a", email: "ada@example.com" },
    role,
    session: { id: "s1", signedInAt: 1, expiresAt: 4_102_444_800_000, lastSeenAt: 1, stepUpAt: 1, stepUpKind: "passkey", device: null },
    clientSession: { id: `child-${tokenHash.slice(0, 6)}`, signedInAt: 1, lastSeenAt: 1 },
  });
  const record = (method: keyof AuthBackChannelBinding, input: StubInput): string | null => {
    const tokenHash = input.tokenHash === undefined ? null : base64urlEncode(input.tokenHash);
    calls.push({ method, tokenHash, input });
    return tokenHash;
  };
  const binding: AuthBackChannelBinding = {
    async token(input) {
      const tokenHash = record("token", input) ?? "";
      if (state.token === "hang") return new Promise(() => {});
      if (state.token === "down") return err("unavailable");
      if (state.token === "invalid_client") return err("invalid_client");
      if (state.token === "invalid_grant") return err("invalid_grant");
      children.add(tokenHash);
      return ok(answer(tokenHash));
    },
    async resolve(input) {
      const tokenHash = record("resolve", input) ?? "";
      return ok(children.has(tokenHash) ? answer(tokenHash) : null);
    },
    async revoke(input) {
      const tokenHash = record("revoke", input) ?? "";
      if (state.revoke === "down") return err("unavailable");
      return ok({ revoked: children.delete(tokenHash) });
    },
    async deletions(input) {
      record("deletions", input);
      return ok({ deletions: [], cursor: input.after, more: false, oldest: 0 });
    },
    async userExists(input) {
      record("userExists", input);
      return ok({ exists: true });
    },
  };
  return { binding, calls, children, state };
}

/** The service options a test builds `createAuthRelyingServices` from, over `binding`, each replaceable. @internal */
export function relyingOptions(
  binding: AuthBackChannelBinding,
  overrides: Partial<AuthRelyingOptions<RelyingEnv>> = {},
): AuthRelyingOptions<RelyingEnv> {
  return { binding: () => binding, clientId: CLIENT_ID, clientSecret: () => fixedClientSecret, logger: () => nullLogger, ...overrides };
}

/** The route options a test mounts with, over `binding`, each replaceable. @internal */
export function relyingRouteOptions(
  binding: AuthBackChannelBinding,
  overrides: Partial<AuthRelyingRouteOptions<RelyingEnv>> = {},
): AuthRelyingRouteOptions<RelyingEnv> {
  return { issuer: ISSUER, logger: () => nullLogger, services: createAuthRelyingServices<RelyingEnv>(relyingOptions(binding)), ...overrides };
}

/** An app in central mode as one mounts it: the routes under `/auth`, `/notes` behind `requireAuth`, `/admin` behind `requireClientRole(["admin"])`, and `/page` rendering a sign-out token. @internal */
export function mountRelying(
  issuer = createFakeIssuer(),
  overrides: Partial<AuthRelyingRouteOptions<RelyingEnv>> = {},
  cacheMs = 0,
  appLogger: Logger = nullLogger,
) {
  const services = createAuthRelyingServices<RelyingEnv>({ ...relyingOptions(issuer.binding), cacheMs });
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
      createAuthRelyingGuards<RelyingEnv>({ routes: relyingRoutes, origin: { allowedOrigins: [APP_ORIGIN] }, rateLimit: { binding: "LIMITER" } }),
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

const BINDINGS: RelyingEnv = {
  SESSION_SECRET: "c15f22e5e9af45d15e1068ac2186b479735f5c60e4fc302f8916ab67aaf6b2c6",
  CSRF_SECRET: "8b7680f6f106e5235091e5cdcc23ed1f2bd06cd47e14022ec96f670b87a7157d",
  LIMITER: { limit: async () => ({ success: true }) },
};

/** One browser on the app's origin, keeping every cookie the app sets and dropping one it expires. @internal */
export function relyingBrowser(app: Forge<RelyingEnv>, client: { readonly limiter?: RateLimit } = {}) {
  const bindings = { ...BINDINGS, ...(client.limiter === undefined ? {} : { LIMITER: client.limiter }) };
  const jar = new Map<string, string>();
  async function send(path: string, init: RequestInit = {}): Promise<Response> {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const headers = {
      "cf-connecting-ip": "203.0.113.7",
      ...(init.headers as Record<string, string> | undefined),
      ...(cookie === "" ? {} : { cookie }),
    };
    const res = await app.request(`${APP_ORIGIN}${path}`, { ...init, headers }, bindings);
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
    const query = new URLSearchParams({ code: "c0de", state: authorize.searchParams.get("state") ?? "", iss: ISSUER, ...overrides });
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
