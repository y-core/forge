import { applyMiddlewareChain, createPageShell, Forge } from "@y-core/forge/app";
import { importAuthKeyRing } from "@y-core/forge/auth";
import type { AuthNotifier } from "@y-core/forge/auth";
import {
  createAuthBackChannelService,
  createAuthClientEventStore,
  createAuthClientGrantStore,
  createAuthClientInvitationStore,
  createAuthClientStore,
  createAuthCodeStore,
  createAuthIssuerAdminGuards,
  createAuthIssuerConsole,
  createAuthIssuerConsoleStore,
  createAuthIssuerGuards,
  createAuthIssuerJourney,
  createAuthUserTombstoneStore,
  defineAuthIssuerAdminRoutes,
  defineAuthIssuerRoutes,
  registerAuthIssuer,
  registerAuthIssuerAdmin,
} from "@y-core/forge/auth/issuer";
import {
  createAuthGuards,
  createAuthPaths,
  createAuthRequestServices,
  defineAccountRoutes,
  defineAdminRoutes,
  defineAuthRoutes,
  listAuthEnrollmentPaths,
  registerAccount,
  registerAdmin,
  registerAuth,
  resolveAuth,
  resolveThemeHint,
} from "@y-core/forge/auth/web";
import type { AuthWebOptions } from "@y-core/forge/auth/web";
import { createConfig } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import type { KeyRingResolver } from "@y-core/forge/crypto/keyring";
import { ok } from "@y-core/forge/result";
import type { RateLimit } from "@y-core/forge/security";
import { createAnonymousSession } from "@y-core/forge/session";
import { createD1Client } from "@y-core/forge/storage/db";
import type { D1DatabaseLike } from "@y-core/forge/storage/db";
import type { KVNamespace } from "@y-core/forge/storage/kv";
import { v } from "@y-core/forge/validation";

import { secrets } from "./secrets";

/** The bindings `issuer/wrangler.jsonc` declares: the stores, the limiter, each key root's two slots and selector, and the public origin. */
export interface IssuerEnv extends Record<string, unknown> {
  readonly DB: D1DatabaseLike;
  readonly KV: KVNamespace;
  readonly LIMITER: RateLimit;
  readonly APP_KEY_A: string;
  readonly APP_KEY_B: string;
  readonly APP_KEY_ACTIVE: "A" | "B";
  readonly AUTH_KEY_A: string;
  readonly AUTH_KEY_B: string;
  readonly AUTH_KEY_ACTIVE: "A" | "B";
  readonly AUTH_PUBLIC_ORIGIN: string;
  readonly TURNSTILE_SECRET_KEY: string;
}

const RATELIMITS = { LIMITER: { limit: 1000, period: 60 } } as const;

const appKey = secrets.secret("APP_KEY");
const authKey = secrets.secret("AUTH_KEY");
const keys = createConfig({ appKey, authKey }, v.object({ appKey: appKey.schema, authKey: authKey.schema }));
const appRing: KeyRingResolver<IssuerEnv> = (env) => importKeyRing(keys.get(env).appKey);

/** The auth host's session: the cookie names an id, and the data, the auth token included, stays in KV. */
export const issuerSession = createAnonymousSession<IssuerEnv>({ ring: appRing, kv: (env) => env.KV });

// A deployed auth host sends the sign-in codes and notices here; the fixture signs its visitor in through the stores.
const notifier: AuthNotifier = { send: () => Promise.resolve(ok()) };

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const issuerMap = defineAuthIssuerRoutes("/");
const issuerAdminMap = defineAuthIssuerAdminRoutes("/admin");
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

const resolveServices = createAuthRequestServices<IssuerEnv>({
  auth: { ring: (env) => importAuthKeyRing(keys.get(env).authKey) },
  db: (c) => createD1Client(c.env.DB),
  notifier: () => notifier,
  defer: (c) => (work) => c.executionCtx.waitUntil(work),
  confirmUrl: (c, token) => `${c.url.origin}${paths.account.emailChangeConfirm.show(null, { searchParams: { token } })}`,
  unlockUrl: (c, token) => `${c.url.origin}/auth/unlock?token=${token}`,
  secondFactors: { "totp-app": { issuer: "Auth central", requirement: "mandatory" } },
});

const issuerStores = (c: Parameters<typeof resolveServices>[0]) => {
  const db = createD1Client(c.env.DB);
  return { clients: createAuthClientStore(db), grants: createAuthClientGrantStore(db), codes: createAuthCodeStore(db) };
};

const issuerAdminStores = (c: Parameters<typeof resolveServices>[0]) => {
  const db = createD1Client(c.env.DB);
  return {
    ...issuerStores(c),
    invitations: createAuthClientInvitationStore(db),
    events: createAuthClientEventStore(db),
    tombstones: createAuthUserTombstoneStore(db),
    console: createAuthIssuerConsoleStore(db, resolveServices),
  };
};

const options: AuthWebOptions<IssuerEnv> = {
  resolveServices,
  paths,
  icon: () => null,
  turnstile: { keys: (c) => ({ siteKey: "auth-central-site-key", secretKey: c.env.TURNSTILE_SECRET_KEY }) },
  journey: createAuthIssuerJourney({ routes: issuerMap, stores: issuerStores }),
  console: createAuthIssuerConsole({ routes: issuerAdminMap, paths, store: (c) => issuerAdminStores(c).console, icon: () => null }),
};

const enrollment = {
  factors: async (c: Parameters<typeof resolveServices>[0]) => (await resolveServices(c)).factors,
  enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
  stepUpPath: paths.auth.verify.show(),
  settledPath: paths.account.passkeys(),
};

/** The auth host's public Worker: its own auth pages, `/account`, the admin console, `/authorize` and the global `/signout`, through one chain. */
export function createIssuerApp(): Forge<IssuerEnv> {
  const app = new Forge<IssuerEnv>();
  app.setShell(createPageShell<IssuerEnv>({ stylesheet: "/assets/app.css", theme: resolveThemeHint }));
  const auth = { services: resolveServices, signinPath: paths.auth.signin() };
  const origin = { allowedOrigins: (c: { url: URL }) => [c.url.origin] };
  const limit = { binding: "LIMITER" };
  applyMiddlewareChain<IssuerEnv>(app, {
    securityHeaders: { styleSrc: ["'self'"] },
    trustCfHeaders: true,
    rateLimits: RATELIMITS,
    session: issuerSession,
    csrf: { ring: appRing, subject: "session" },
    globals: [resolveAuth<IssuerEnv>({ services: resolveServices })],
    contributions: [
      { bindings: [{ name: "LIMITER", methods: ["limit"], label: "a rate-limit binding" }] },
      createAuthGuards<IssuerEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth,
        enrollment,
        web: options,
        origin,
        rateLimit: { auth: limit, account: limit, admin: limit },
      }),
      createAuthIssuerGuards<IssuerEnv>({ routes: issuerMap, auth, enrollment, web: options, origin, rateLimit: limit }),
      createAuthIssuerAdminGuards<IssuerEnv>({ routes: issuerAdminMap, auth, enrollment, web: options, origin, rateLimit: limit }),
    ],
  });
  registerAuth(app, authMap, options);
  registerAccount(app, accountMap, options);
  registerAdmin(app, adminMap, options);
  registerAuthIssuerAdmin(app, issuerAdminMap, { auth: options, stores: issuerAdminStores, icon: () => null });
  registerAuthIssuer(app, issuerMap, { auth: options, stores: issuerStores, publicOrigin: (c) => c.env.AUTH_PUBLIC_ORIGIN });
  return app;
}

/** The back channel, served only by the `AuthBackChannel` entrypoint's RPC methods the apps bind to. */
export const backChannel = createAuthBackChannelService<IssuerEnv>({ db: (env) => createD1Client(env.DB), services: resolveServices });
