import { applyMiddlewareChain, Forge } from "@y-core/forge/app";
import { SIGNIN_POPUP, SIGNIN_POPUP_PATH_ATTR, SIGNIN_POPUP_SCOPE } from "@y-core/forge/auth";
import {
  authGrantCtx,
  createAuthRelyingGuards,
  createAuthRelyingServices,
  defineAuthRelyingRoutes,
  registerAuthRelying,
  requireClientRole,
  syncAuthDeletions,
} from "@y-core/forge/auth/relying";
import type { AuthBackChannelBinding, AuthDeletionSyncReport, AuthRelyingOptions } from "@y-core/forge/auth/relying";
import { authCtx, requireAuth } from "@y-core/forge/auth/web";
import { createConfig } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import type { KeyRingResolver } from "@y-core/forge/crypto/keyring";
import { CSRF_FIELD_DEFAULT, issueCsrfToken } from "@y-core/forge/form";
import { get, route } from "@y-core/forge/router";
import { getNonce } from "@y-core/forge/security";
import type { RateLimit } from "@y-core/forge/security";
import { createAnonymousSession } from "@y-core/forge/session";
import { createD1Client, sql } from "@y-core/forge/storage/db";
import type { D1DatabaseLike } from "@y-core/forge/storage/db";
import { v } from "@y-core/forge/validation";

import secrets from "./secrets";

/** The bindings `notes/wrangler.jsonc` and `books/wrangler.jsonc` declare, the `AUTH` service binding among them. */
export interface AppEnv extends Record<string, unknown> {
  readonly DB: D1DatabaseLike;
  readonly AUTH: AuthBackChannelBinding;
  readonly LIMITER: RateLimit;
  readonly APP_KEY_A: string;
  readonly APP_KEY_B: string;
  readonly APP_KEY_ACTIVE: "A" | "B";
  readonly AUTH_CLIENT_SECRET: string;
  /** This app's client id on the auth host, the UUID it was registered under. */
  readonly AUTH_CLIENT_ID: string;
  /** The auth host's public origin, where a sign-in is sent and the `iss` every callback carries. */
  readonly AUTH_ISSUER: string;
}

const RATELIMITS = { LIMITER: { limit: 1000, period: 60 } } as const;

const appKey = secrets.secret("APP_KEY");
const clientSecret = secrets.secret("AUTH_CLIENT_SECRET");
const config = createConfig({ appKey, clientSecret }, v.object({ appKey: appKey.schema, clientSecret: clientSecret.schema }));
const appRing: KeyRingResolver<AppEnv> = (env) => importKeyRing(config.get(env).appKey);

const authRoutes = defineAuthRelyingRoutes("/auth");
const pages = route("/", { home: get("/"), notes: get("/notes"), admin: get("/admin"), account: get("/account"), popup: get("/popup") });

/** Where the popup page loads `@y-core/forge/auth/client` from; a browser spec serves the bundle there. */
export const POPUP_CLIENT_SCRIPT = "/popup-client.js";

function popupPage(nonce: string): string {
  const popupPath = `${authRoutes.signinPopup.href()}?next=%2Fpopup`;
  const signinPath = `${authRoutes.signin.href()}?next=%2Fpopup`;
  return `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<div data-scope="${SIGNIN_POPUP_SCOPE}" ${SIGNIN_POPUP_PATH_ATTR}="${popupPath}">
  <a data-ref="${SIGNIN_POPUP.trigger}" href="${signinPath}">Sign in</a>
  <dialog data-ref="${SIGNIN_POPUP.dialog}" aria-labelledby="signin-popup-title">
    <h2 id="signin-popup-title">Finish signing in</h2>
    <button type="button" data-ref="${SIGNIN_POPUP.retry}">Open the sign-in window again</button>
    <form method="dialog"><button>Cancel</button></form>
  </dialog>
</div>
<script type="module" src="${POPUP_CLIENT_SCRIPT}" nonce="${nonce}"></script>
</body></html>`;
}

function relyingOptions(env: AppEnv): AuthRelyingOptions<AppEnv> {
  return { binding: (c) => c.env.AUTH, clientId: env.AUTH_CLIENT_ID, clientSecret: (c) => config.get(c.env).clientSecret, cacheMs: 0 };
}

/** A central-mode app: the sign-in routes under `/auth`, `/notes` and `/account` for any granted user, `/admin` for the `admin` role, and `/popup` signing in through a popup. */
export function createRelyingApp(env: AppEnv): Forge<AppEnv> {
  const services = createAuthRelyingServices<AppEnv>(relyingOptions(env));
  const app = new Forge<AppEnv>();
  applyMiddlewareChain<AppEnv>(app, {
    securityHeaders: {},
    trustCfHeaders: true,
    rateLimits: RATELIMITS,
    // The auth host holds what can be revoked, so the app's session cookie carries only its own token.
    session: createAnonymousSession<AppEnv>({ ring: appRing, storage: "cookie" }),
    csrf: { ring: appRing, subject: "session" },
    contributions: [
      { bindings: [{ name: "LIMITER", methods: ["limit"], label: "a rate-limit binding" }] },
      createAuthRelyingGuards<AppEnv>({ routes: authRoutes, origin: { allowedOrigins: (c) => [c.url.origin] }, rateLimit: { binding: "LIMITER" } }),
    ],
  });
  registerAuthRelying(app, authRoutes, { issuer: env.AUTH_ISSUER, services, signOut: { global: true } });

  const signedIn = requireAuth<AppEnv>({
    services,
    factors: services.factors,
    signinPath: authRoutes.signin.href(),
    stepUpPath: authRoutes.stepUp.href(),
  });
  app.map(pages.home, () => new Response("Signed out."));
  app.map(pages.popup, (context) => new Response(popupPage(getNonce(context)), { headers: { "content-type": "text/html; charset=utf-8" } }));
  app.map(pages.notes, {
    middleware: [signedIn],
    handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
  });
  app.map(pages.admin, { middleware: [signedIn, requireClientRole(["admin"])], handler: () => new Response("Administration.") });
  app.map(pages.account, {
    middleware: [signedIn],
    handler: async (context) => {
      const token = await issueCsrfToken(context, authRoutes.signout.href());
      const form = `<form method="post" action="${authRoutes.signout.href()}"><input type="hidden" name="${CSRF_FIELD_DEFAULT}" value="${token}"><button>Sign out everywhere</button></form>`;
      return new Response(form, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  return app;
}

/** Pulls the auth host's deletion feed from the app's cursor, removing each deleted user's notes before the cursor moves past them. */
export function pullDeletions(env: AppEnv): Promise<AuthDeletionSyncReport> {
  const db = createD1Client(env.DB);
  return syncAuthDeletions({
    binding: env.AUTH,
    clientId: env.AUTH_CLIENT_ID,
    clientSecret: config.get(env).clientSecret,
    db,
    onDeletions: async (deletions) => {
      const removed = await db.batch(deletions.map((deletion) => sql`DELETE FROM notes WHERE user_id = ${deletion.userId}`));
      if (!removed.ok) throw removed.error;
    },
  });
}
