import { applyMiddlewareChain, Forge } from "@y-core/forge/app";
import type { MiddlewareContribution } from "@y-core/forge/app";
import { AUTH_FRESH_STEP_UP_MS } from "@y-core/forge/auth";
import { authGrantCtx, createAuthRelying, defineAuthRelyingRoutes } from "@y-core/forge/auth/relying";
import type { AuthBackChannelBinding, AuthRelyingFailure, AuthRelyingKit, AuthRelyingKitOptions } from "@y-core/forge/auth/relying";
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
// A second mount over the same client, whose sign-out ends every app's session over the back channel and answers in place.
const hereRoutes = defineAuthRelyingRoutes("/here");
const pages = route("/", {
  home: get("/"),
  notes: get("/notes"),
  admin: get("/admin"),
  account: get("/account"),
  compose: get("/compose"),
  composeSubmit: post("/compose"),
  htmx: get("/htmx"),
  htmxNotes: get("/htmx/notes"),
  stepUpOffer: get("/step-up-offer"),
  stepUpOfferSubmit: post("/step-up-offer"),
  here: get("/here/page"),
  hereHtmx: get("/here/htmx"),
});

const HTMX_CLIENT_SCRIPT = "/htmx-client.js";

/** The id of the element `/htmx`'s requests swap into. */
export const HTMX_TARGET_ID = "notes-target";

/** The markup `/htmx`'s swap target holds as served. */
export const HTMX_TARGET_MARKUP = "<p>Nothing loaded yet.</p>";

function stepUpOfferPage(href: string): string {
  return `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<p><a href="${escapeHtml(href)}">Verify again</a></p>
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

function htmxSignoutPage(who: string, csrfToken: string, nonce: string): string {
  return `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<p id="who">${escapeHtml(who)}</p>
<form hx-post="${hereRoutes.signout.href()}">
  <input type="hidden" name="${CSRF_FIELD_DEFAULT}" value="${escapeHtml(csrfToken)}">
  <button>Sign out over htmx</button>
</form>
<script type="module" src="${HTMX_CLIENT_SCRIPT}" nonce="${nonce}"></script>
</body></html>`;
}

function authWithReturn(path: string, next: string): string {
  return `${path}?${new URLSearchParams({ next }).toString()}`;
}

async function navMarkup(nav: AuthRelyingKit<AppEnv>["nav"], context: AuthNavContext): Promise<string> {
  const { slots } = await nav(context);
  const rendered = await Promise.all(
    Object.values(slots).map((slot) => renderToString(typeof slot === "function" ? slot({ inMenu: false }) : slot)),
  );
  return rendered.join("");
}

function signinFailed(failure: AuthRelyingFailure): Response | undefined {
  // An expired sign-in is left to forge's own failure page.
  if (failure.reason === "unknown-state") return undefined;
  // The page names no reason: that is for the app's logs, never for the visitor.
  const page = `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body>
<h1>Sign-in did not finish</h1>
<p><a href="${authRoutes.signin.href()}">Try again</a></p>
</body></html>`;
  return new Response(page, { status: failure.status, headers: { "content-type": "text/html; charset=utf-8" } });
}

/** The notes app's central mode, mounted through `createAuthRelying`: its routes, guards, nav and deletion cron, under `routes` and `signOut`, `/auth` and the front-channel global sign-out by default. */
export function createNotesRelying(
  env: AppEnv,
  mount: Pick<AuthRelyingKitOptions<AppEnv>, "routes" | "signOut" | "nav"> = {
    routes: authRoutes,
    nav: { signout: { label: "Sign out everywhere" } },
  },
): AuthRelyingKit<AppEnv> {
  return createAuthRelying<AppEnv>({
    issuer: env.AUTH_ISSUER,
    clientId: env.AUTH_CLIENT_ID,
    binding: (bindings) => bindings.AUTH,
    clientSecret: (bindings) => config.get(bindings).clientSecret,
    cacheMs: 0,
    ...mount,
    origin: { allowedOrigins: (c) => [c.url.origin] },
    rateLimit: { binding: "LIMITER" },
    onFailure: (_c, failure) => signinFailed(failure),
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

/** A central-mode app: the sign-in routes under `/auth`, `/notes` and `/account` for any granted user, `/admin` for the `admin` role, `/compose` posting to a route that owes sign-in and a fresh step-up, `/step-up-offer` answering that step-up with a page of its own linking the step-up route, `/htmx` sending both requests over htmx, and `/here/page` and `/here/htmx` signing out over the back channel. */
export function createRelyingApp(env: AppEnv): Forge<AppEnv> {
  const relying = createNotesRelying(env);
  const here = createNotesRelying(env, { routes: hereRoutes, signOut: { global: "back-channel" } });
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
      {
        paths: [pages.stepUpOfferSubmit.pattern.source],
        origin: { allowedOrigins: (c) => [c.url.origin] },
        csrfCovers: [pages.stepUpOffer.href()],
      },
    ],
    contributions: [limiterContribution, relying.contribution, here.contribution],
  });
  relying.register(app);
  here.register(app);

  const signedIn = relying.requireSignedIn();
  app.map(pages.home, () => new Response("Signed out."));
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
  app.map(pages.stepUpOffer, async (context) => {
    const token = await issueCsrfToken(context, pages.stepUpOfferSubmit.href());
    const form = `<form method="post" action="${pages.stepUpOfferSubmit.href()}"><input type="hidden" name="${CSRF_FIELD_DEFAULT}" value="${token}"><button>Save</button></form>`;
    return new Response(form, { headers: { "content-type": "text/html; charset=utf-8" } });
  });
  app.map(pages.stepUpOfferSubmit, {
    middleware: [
      signedIn,
      requireFreshStepUp<AppEnv>({
        stepUpPath: authRoutes.stepUp.href(),
        freshStepUpMaxAgeMs: AUTH_FRESH_STEP_UP_MS,
        // A plain form's post returns to no page of its own, so the page that offers the form is the step-up's `next`.
        onRefuse: (_c, refusal) =>
          refusal.guard === "step-up"
            ? new Response(stepUpOfferPage(authWithReturn(authRoutes.stepUp.href(), refusal.returnTo ?? pages.stepUpOffer.href())), {
                status: refusal.status,
                headers: { "content-type": "text/html; charset=utf-8" },
              })
            : undefined,
      }),
    ],
    handler: () => new Response("Saved."),
  });
  app.map(pages.here, {
    middleware: [here.resolveSignedIn()],
    handler: async (context) => {
      const who = authCtx.getOptional(context)?.userId ?? "Nobody signed in.";
      const page = `<!DOCTYPE html><html lang="en"><head><title>Notes</title></head><body><p id="who">${escapeHtml(who)}</p>${await navMarkup(here.nav, context)}</body></html>`;
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  app.map(pages.hereHtmx, {
    middleware: [here.resolveSignedIn()],
    handler: async (context) => {
      const who = authCtx.getOptional(context)?.userId ?? "Nobody signed in.";
      const token = await issueCsrfToken(context, hereRoutes.signout.href());
      return new Response(htmxSignoutPage(who, token, getNonce(context)), { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  app.map(pages.composeSubmit, {
    middleware: [signedIn, requireFreshStepUp({ stepUpPath: authRoutes.stepUp.href(), freshStepUpMaxAgeMs: AUTH_FRESH_STEP_UP_MS })],
    handler: () => new Response("Saved."),
  });
  return app;
}
