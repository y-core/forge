import { applyMiddlewareChain, Forge } from "@y-core/forge/app";
import type { MiddlewareContribution } from "@y-core/forge/app";
import { AUTH_FRESH_STEP_UP_MS } from "@y-core/forge/auth";
import { authGrantCtx, createAuthRelying, defineAuthRelyingRoutes } from "@y-core/forge/auth/relying";
import type { AuthBackChannelBinding, AuthRelyingFailure, AuthRelyingKit, AuthRelyingSigninPopupMarkup } from "@y-core/forge/auth/relying";
import { authCtx, requireFreshStepUp } from "@y-core/forge/auth/web";
import type { AuthNavContext } from "@y-core/forge/auth/web";
import { createConfig } from "@y-core/forge/config";
import { importKeyRing } from "@y-core/forge/crypto/keyring";
import type { KeyRingResolver } from "@y-core/forge/crypto/keyring";
import { CSRF_FIELD_DEFAULT, issueCsrfToken } from "@y-core/forge/form";
import { escapeHtml } from "@y-core/forge/html";
import { renderToString } from "@y-core/forge/render/jsx";
import { get, post, route } from "@y-core/forge/router";
import { getNonce } from "@y-core/forge/security";
import type { RateLimit } from "@y-core/forge/security";
import { createAnonymousSession } from "@y-core/forge/session";
import { createD1Client, sql } from "@y-core/forge/storage/db";
import type { D1DatabaseLike } from "@y-core/forge/storage/db";
import { v } from "@y-core/forge/validation";

import { secrets } from "./secrets";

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
const limiterContribution: MiddlewareContribution<AppEnv> = { bindings: [{ name: "LIMITER", methods: ["limit"], label: "a rate-limit binding" }] };

const appKey = secrets.secret("APP_KEY");
const clientSecret = secrets.secret("AUTH_CLIENT_SECRET");
const config = createConfig({ appKey, clientSecret }, v.object({ appKey: appKey.schema, clientSecret: clientSecret.schema }));
const appRing: KeyRingResolver<AppEnv> = (env) => importKeyRing(config.get(env).appKey);

const authRoutes = defineAuthRelyingRoutes("/auth");
const pages = route("/", {
  home: get("/"),
  notes: get("/notes"),
  admin: get("/admin"),
  account: get("/account"),
  popup: get("/popup"),
  compose: get("/compose"),
  composeSubmit: post("/compose"),
  htmx: get("/htmx"),
  htmxNotes: get("/htmx/notes"),
});

const POPUP_CLIENT_SCRIPT = "/popup-client.js";
const HTMX_CLIENT_SCRIPT = "/htmx-client.js";

/** The id of the element `/htmx`'s requests swap into. */
export const HTMX_TARGET_ID = "notes-target";

/** The markup `/htmx`'s swap target holds as served. */
export const HTMX_TARGET_MARKUP = "<p>Nothing loaded yet.</p>";

function attributes(record: Readonly<Record<string, string>>): string {
  return Object.entries(record)
    .map(([name, value]) => `${name}="${escapeHtml(value)}"`)
    .join(" ");
}

function popupPage(markup: AuthRelyingSigninPopupMarkup, nonce: string): string {
  return `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<div ${attributes(markup.root)}>
  <a ${attributes(markup.trigger)}>Sign in</a>
  <dialog ${attributes(markup.dialog)} aria-labelledby="signin-popup-title">
    <h2 id="signin-popup-title">Finish signing in</h2>
    <button type="button" ${attributes(markup.retry)}>Open the sign-in window again</button>
    <form method="dialog"><button>Cancel</button></form>
  </dialog>
</div>
<script type="module" src="${POPUP_CLIENT_SCRIPT}" nonce="${nonce}"></script>
</body></html>`;
}

function htmxPage(csrfToken: string, nonce: string): string {
  return `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<section id="${HTMX_TARGET_ID}">${HTMX_TARGET_MARKUP}</section>
<button type="button" hx-get="${pages.htmxNotes.href()}" hx-target="#${HTMX_TARGET_ID}">Load notes</button>
<form hx-post="${pages.composeSubmit.href()}" hx-target="#${HTMX_TARGET_ID}">
  <input type="hidden" name="${CSRF_FIELD_DEFAULT}" value="${escapeHtml(csrfToken)}">
  <button>Save over htmx</button>
</form>
<script type="module" src="${HTMX_CLIENT_SCRIPT}" nonce="${nonce}"></script>
</body></html>`;
}

async function navMarkup(nav: AuthRelyingKit<AppEnv>["nav"], context: AuthNavContext): Promise<string> {
  const { slots } = await nav(context);
  const rendered = await Promise.all(
    Object.values(slots).map((slot) => renderToString(typeof slot === "function" ? slot({ inMenu: false }) : slot)),
  );
  return rendered.join("");
}

function signinFailed(failure: AuthRelyingFailure): Response {
  // The page names no reason: that is for the app's logs, never for the visitor.
  const page = `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<h1>Sign-in did not finish</h1>
<p><a href="${authRoutes.signin.href()}">Try again</a></p>
</body></html>`;
  return new Response(page, { status: failure.status, headers: { "content-type": "text/html; charset=utf-8" } });
}

/** The notes app's central mode, mounted through `createAuthRelying`: its routes, guards, nav and deletion cron. */
export function createNotesRelying(env: AppEnv): AuthRelyingKit<AppEnv> {
  return createAuthRelying<AppEnv>({
    issuer: env.AUTH_ISSUER,
    clientId: env.AUTH_CLIENT_ID,
    binding: (bindings) => bindings.AUTH,
    clientSecret: (bindings) => config.get(bindings).clientSecret,
    cacheMs: 0,
    routes: authRoutes,
    origin: { allowedOrigins: (c) => [c.url.origin] },
    rateLimit: { binding: "LIMITER" },
    onFailure: (_c, failure) => signinFailed(failure),
    nav: { signout: { label: "Sign out everywhere" } },
    deletions: {
      db: (bindings) => createD1Client(bindings.DB),
      onDeletions: async (deletions, bindings) => {
        const removed = await createD1Client(bindings.DB).batch(
          deletions.map((deletion) => sql`DELETE FROM notes WHERE user_id = ${deletion.userId}`),
        );
        if (!removed.ok) throw removed.error;
      },
    },
  });
}

/** A central-mode app: the sign-in routes under `/auth`, `/notes` and `/account` for any granted user, `/admin` for the `admin` role, `/popup` signing in through a popup, `/compose` posting to a route that owes sign-in and a fresh step-up, and `/htmx` sending both requests over htmx. */
export function createRelyingApp(env: AppEnv): Forge<AppEnv> {
  const relying = createNotesRelying(env);
  const app = new Forge<AppEnv>();
  applyMiddlewareChain<AppEnv>(app, {
    securityHeaders: {},
    trustCfHeaders: true,
    rateLimits: RATELIMITS,
    // The auth host holds what can be revoked, so the app's session cookie carries only its own token.
    session: createAnonymousSession<AppEnv>({ ring: appRing, storage: "cookie" }),
    csrf: { ring: appRing, subject: "session" },
    guards: [
      {
        paths: [pages.composeSubmit.pattern.source],
        origin: { allowedOrigins: (c) => [c.url.origin] },
        csrfCovers: [pages.compose.href(), pages.htmx.href()],
      },
    ],
    contributions: [limiterContribution, relying.contribution],
  });
  const { signinPopup } = relying.register(app);

  const signedIn = relying.requireSignedIn();
  app.map(pages.home, () => new Response("Signed out."));
  app.map(
    pages.popup,
    (context) =>
      new Response(popupPage(signinPopup(pages.popup.href()), getNonce(context)), { headers: { "content-type": "text/html; charset=utf-8" } }),
  );
  app.map(pages.notes, {
    middleware: [signedIn],
    handler: (context) => Response.json({ userId: authCtx.get(context).userId, role: authGrantCtx.get(context).role }),
  });
  app.map(pages.admin, { middleware: [signedIn, relying.requireRole(["admin"])], handler: () => new Response("Administration.") });
  app.map(pages.account, {
    middleware: [signedIn],
    handler: async (context) => new Response(await navMarkup(relying.nav, context), { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  app.map(pages.compose, async (context) => {
    const token = await issueCsrfToken(context, pages.composeSubmit.href());
    const form = `<form method="post" action="${pages.composeSubmit.href()}"><input type="hidden" name="${CSRF_FIELD_DEFAULT}" value="${token}"><button>Save</button></form>`;
    return new Response(form, { headers: { "content-type": "text/html; charset=utf-8" } });
  });
  app.map(pages.htmx, async (context) => {
    const token = await issueCsrfToken(context, pages.composeSubmit.href());
    return new Response(htmxPage(token, getNonce(context)), { headers: { "content-type": "text/html; charset=utf-8" } });
  });
  app.map(pages.htmxNotes, {
    middleware: [signedIn],
    handler: () => new Response("<p>Your notes.</p>", { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  app.map(pages.composeSubmit, {
    middleware: [signedIn, requireFreshStepUp({ stepUpPath: authRoutes.stepUp.href(), freshStepUpMaxAgeMs: AUTH_FRESH_STEP_UP_MS })],
    handler: () => new Response("Saved."),
  });
  return app;
}
