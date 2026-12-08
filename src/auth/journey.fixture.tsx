/** @jsxRuntime automatic */
/** @jsxImportSource @y-core/forge/render/jsx */

import journeySecrets from "../../tests/fixtures/auth-web/src/app/secrets";
import { answerSiteverify } from "../../tests/fixtures/turnstile-stand-in";
import { Forge } from "../app/forge-app";
import { renderMetaTags } from "../app/meta";
import { applyMiddlewareChain } from "../app/middleware-chain";
import type { PageShell } from "../app/types";
import { createConfig } from "../config/config";
import { importKeyRing } from "../crypto/keyring/ring";
import type { KeyRingResolver } from "../crypto/keyring/types";
import type { JSXNode } from "../render/jsx/types";
import { ok } from "../result/result";
import { TURNSTILE_CSP } from "../security/nonce";
import { createAnonymousSession } from "../session/anonymous";
import { createD1Client } from "../storage/db/client";
import type { D1DatabaseLike } from "../storage/db/types";
import type { KVNamespace } from "../storage/kv/types";
import type { NavState } from "../ui/chrome/types";
import { Announcer } from "../ui/core/announcer";
import { v } from "../validation/validation";
import { importAuthKeyRing } from "./keys/ring";
import type { AuthMessage, AuthNotifier, AuthSecurityNotice } from "./types";
import { createAuthGuards, resolveAuth } from "./web/guards";
import { AUTH_NAV_SIGNOUT_SLOT, renderAuthNav } from "./web/nav";
import { listAuthEnrollmentPaths, createAuthPaths } from "./web/paths";
import { registerAccount, registerAdmin, registerAuth } from "./web/register";
import { defineAccountRoutes, defineAdminRoutes, defineAuthRoutes } from "./web/routes";
import { createAuthRequestServices } from "./web/services";
import type { AuthWebOptions } from "./web/types";

// The real mount a deployment writes, every factor live, so `journey.browser.ts` drives what ships;
// `web/mount.test.ts` is the same composition with the ceremonies stubbed.

/** The bindings `tests/fixtures/auth-web/wrangler.jsonc` declares: the stores, and each key root's two slots and selector, served from its committed fixtures. @internal */
export interface JourneyEnv extends Record<string, unknown> {
  readonly DB: D1DatabaseLike;
  readonly KV: KVNamespace;
  readonly APP_KEY_A: string;
  readonly APP_KEY_B: string;
  readonly APP_KEY_ACTIVE: "A" | "B";
  readonly AUTH_KEY_A: string;
  readonly AUTH_KEY_B: string;
  readonly AUTH_KEY_ACTIVE: "A" | "B";
}

/** The path the shell loads the client bundle from, which the spec answers itself. @internal */
export const JOURNEY_SCRIPT = "/assets/journey.js";

/** Drops every table the DDL creates and applies it again, so a run never meets an earlier run's rows. @internal */
export const JOURNEY_RESET = "/__reset";

/** The prefix every notification line starts with, followed by its JSON. @internal */
export const JOURNEY_NOTICE = "auth.notify ";

/** Writes the guesses an account has already spent, so a spec reaches a lock in a few wrong codes. @internal */
export const JOURNEY_SEED = "/__seed";

/** One line the journey's notifier printed, as the spec reads it back. @internal */
export interface JourneyNotice {
  readonly kind: AuthMessage["kind"];
  readonly to: string;
  readonly code?: string;
  readonly url?: string;
  readonly notice?: AuthSecurityNotice;
}

/** What `POST JOURNEY_SEED` writes for the account at `email`: the guesses already spent, and the email-code cooldown lapsed. @internal */
export interface JourneySeed {
  readonly email: string;
  readonly totpFailedTotal?: number;
  readonly otpFailedTotal?: number;
  readonly otpCooldownLapsed?: true;
}

// Ordinary keys, since the spec runs unarmed, where a Cloudflare testing secret throws.
const JOURNEY_SITE_KEY = "journey-site-key";
const JOURNEY_SECRET_KEY = "journey-secret-key";

const authMap = defineAuthRoutes("/auth");
const accountMap = defineAccountRoutes("/account");
const adminMap = defineAdminRoutes("/admin");
const paths = { auth: createAuthPaths(authMap), account: createAuthPaths(accountMap), admin: createAuthPaths(adminMap) };

const appKey = journeySecrets.secret("APP_KEY");
const authKey = journeySecrets.secret("AUTH_KEY");
const journeyKeys = createConfig({ appKey, authKey }, v.object({ appKey: appKey.schema, authKey: authKey.schema }));

const appRing: KeyRingResolver<JourneyEnv> = (env) => importKeyRing(journeyKeys.get(env).appKey);

// wrangler prints a logged object across several lines, so the notice is one line of JSON instead.
const notifier: AuthNotifier = {
  send(message) {
    const line: JourneyNotice = {
      kind: message.kind,
      to: message.to,
      ...(message.kind === "otp" ? { code: message.code } : {}),
      ...(message.kind === "otp-unlock" ? { url: message.url } : {}),
      ...(message.kind === "security-event" ? { notice: message.notice } : {}),
    };
    console.log(`${JOURNEY_NOTICE}${JSON.stringify(line)}`);
    return Promise.resolve(ok());
  },
};

const resolveServices = createAuthRequestServices<JourneyEnv>({
  auth: { ring: (env) => importAuthKeyRing(journeyKeys.get(env).authKey) },
  db: (c) => createD1Client(c.env.DB as never),
  notifier: () => notifier,
  defer: (c) => (work) => c.executionCtx.waitUntil(work),
  confirmUrl: (c, token) => `${c.url.origin}/?token=${token}`,
  unlockUrl: (c, token) => `${c.url.origin}/auth/unlock/${token}`,
  // The starter's shape: the authenticator app mandatory, a passkey optional.
  secondFactors: {
    "totp-app": { issuer: "Forge journey", requirement: "mandatory" },
    passkey: { rpId: (c) => c.url.hostname, rpName: "Forge journey", origin: (c) => c.url.origin, requirement: "optional" },
  },
});

const nav = renderAuthNav({ signoutPath: paths.auth.signout() });

function signoutControl(state: NavState): JSXNode {
  const slot = state.slots[AUTH_NAV_SIGNOUT_SLOT];
  return typeof slot === "function" ? slot({ inMenu: false }) : slot;
}

const shell: PageShell<JourneyEnv> = async (c, content, slot) => (
  <html lang='en'>
    <head>
      <meta charset='utf-8' />
      {renderMetaTags(slot.meta)}
      <script type='module' src={JOURNEY_SCRIPT} />
    </head>
    <body>
      <Announcer />
      <nav>{signoutControl(await nav(c))}</nav>
      <main>{content}</main>
    </body>
  </html>
);

function tablesOf(ddl: string): string[] {
  return [...ddl.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((match) => match[1] ?? "");
}

function statementsOf(ddl: string): string[] {
  const statements: string[] = [];
  const parts = ddl
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const part of parts) {
    const last = statements.at(-1);
    if (last !== undefined && /^CREATE TRIGGER\b/i.test(last) && !/\bEND$/i.test(last)) statements[statements.length - 1] = `${last};\n${part}`;
    else statements.push(part);
  }
  return statements;
}

async function resetSchema(db: D1DatabaseLike, ddl: string): Promise<Response> {
  for (const table of tablesOf(ddl).reverse()) await db.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  for (const statement of statementsOf(ddl)) await db.prepare(statement).run();
  return new Response(null, { status: 204 });
}

const OWNER = "(SELECT id FROM auth_users WHERE email_key = ?)";

async function seedGuesses(db: D1DatabaseLike, seed: JourneySeed): Promise<Response> {
  const writes = [
    seed.totpFailedTotal === undefined
      ? undefined
      : db
          .prepare(`UPDATE auth_factors SET failed_total = ? WHERE kind = 'totp-app' AND user_id = ${OWNER}`)
          .bind(seed.totpFailedTotal, seed.email),
    seed.otpFailedTotal === undefined
      ? undefined
      : db.prepare(`UPDATE auth_otp_budget SET failed_total = ? WHERE user_id = ${OWNER}`).bind(seed.otpFailedTotal, seed.email),
    seed.otpCooldownLapsed === undefined
      ? undefined
      : db.prepare(`UPDATE auth_otp_budget SET last_issued_at = 0 WHERE user_id = ${OWNER}`).bind(seed.email),
  ];
  const changed: number[] = [];
  for (const write of writes) if (write !== undefined) changed.push((await write.run()).meta.changes ?? 0);
  return changed.every((count) => count === 1) ? new Response(null, { status: 204 }) : Response.json({ changed }, { status: 409 });
}

/** The whole auth mount over real D1 and KV, in the order `web/mount.test.ts` holds it to. @internal */
export function journeyWorker(ddl: string): { fetch(request: Request, env: JourneyEnv, ctx: ExecutionContext): Promise<Response> } {
  globalThis.fetch = answerSiteverify(globalThis.fetch);
  const options: AuthWebOptions<JourneyEnv> = {
    resolveServices,
    paths,
    icon: () => null,
    turnstile: { keys: () => ({ siteKey: JOURNEY_SITE_KEY, secretKey: JOURNEY_SECRET_KEY }) },
  };
  const app = new Forge<JourneyEnv>();
  app.setShell(shell);

  applyMiddlewareChain<JourneyEnv>(app, {
    securityHeaders: { scriptSrc: ["'self'", TURNSTILE_CSP] },
    session: createAnonymousSession<JourneyEnv>({ ring: appRing, kv: (env) => env.KV }),
    csrf: { ring: appRing, subject: "session" },
    globals: [resolveAuth<JourneyEnv>({ services: resolveServices })],
    contributions: [
      createAuthGuards<JourneyEnv>({
        routes: { auth: authMap, account: accountMap, admin: adminMap },
        auth: { services: resolveServices, signinPath: paths.auth.signin() },
        web: options,
        enrollment: {
          factors: async (c) => (await resolveServices(c)).factors,
          enrollmentPaths: listAuthEnrollmentPaths(paths.auth),
          stepUpPath: paths.auth.verify.show(),
          settledPath: paths.account.passkeys(),
        },
        origin: { allowedOrigins: (c) => [c.url.origin] },
      }),
    ],
  });

  registerAuth(app, authMap, options);
  registerAccount(app, accountMap, options);
  registerAdmin(app, adminMap, options);

  return {
    async fetch(request, env, ctx) {
      const { pathname } = new URL(request.url);
      if (pathname === JOURNEY_RESET && request.method === "POST") return resetSchema(env.DB, ddl);
      if (pathname === JOURNEY_SEED && request.method === "POST") return seedGuesses(env.DB, (await request.json()) as JourneySeed);
      return app.fetch(request, env, ctx);
    },
  };
}
