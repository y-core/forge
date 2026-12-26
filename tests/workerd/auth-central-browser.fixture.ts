import { expect } from "@playwright/test";
import type { BrowserContext, Page, Route } from "@playwright/test";

import { sealTotpSecret } from "../../src/auth/factors/totp-secret";
import { importAuthKeyRing } from "../../src/auth/keys/ring";
import { openAuthToken } from "../../src/auth/keys/token";
import { createFactorStore } from "../../src/auth/stores/factors";
import { base32Decode } from "../../src/crypto/primitives/base32";
import { TURNSTILE_FIELD_DEFAULT } from "../../src/form/constants";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Database } from "../../src/storage/db/types";
import { fixtures } from "../fixtures/auth-central/app/secrets.fixtures";
// warden-allow code-rules-import-alias — each secrets module exports `fixtures`
import { fixtures as issuerFixtures } from "../fixtures/auth-central/issuer/secrets.fixtures";
import { solveStandIn } from "../fixtures/turnstile-stand-in";
import { issuerSessionCookie, seedAuthCentralFleet } from "./auth-central.fixture";
import { harnessTest } from "./harness.fixture";

const fixture = new URL("../fixtures/auth-central/", import.meta.url);

// The authenticator-app secret `signedInWithKnownTotp` enrolls, as base32.
const TOTP_BASE32 = "JBSWY3DPEHPK3PXP";

/** The Worker names the auth-central fleet serves under. */
export const AUTH_CENTRAL_WORKER = { issuer: "auth-central-issuer", notes: "auth-central-notes" } as const;

// One harness port serves both: the auth host on `localhost`, and the app on `127.0.0.1`, which `notes/wrangler.jsonc` routes to it.
// Two hosts are two sites, so each keeps its own `__Host-` cookies and a sign-in really crosses from one site to the other.
/** The seeded fleet, with the auth host's and the notes app's origins. */
export type AuthCentralFleet = Awaited<ReturnType<typeof seedAuthCentralFleet>> & { readonly issuer: string; readonly notes: string };

/** A browser test over the auth-central fleet: the auth host and the notes app on one harness port, seeded once per worker. */
export const authCentralTest = harnessTest({
  config: new URL("issuer/wrangler.jsonc", fixture).pathname,
  secretsModule: "secrets.ts",
  siteHost: "localhost",
  protocol: "https",
  with: [{ config: new URL("notes/wrangler.jsonc", fixture).pathname, secretsModule: "../app/secrets.ts" }],
}).extend<object, { fleet: AuthCentralFleet }>({
  fleet: [
    async ({ served }, use) => {
      const notes = Object.assign(new URL(served.origin), { hostname: "127.0.0.1" }).origin;
      const app = { worker: AUTH_CENTRAL_WORKER.notes, origin: notes, secret: fixtures.AUTH_CLIENT_SECRET, vars: { AUTH_ISSUER: served.origin } };
      const seeded = await seedAuthCentralFleet(served, AUTH_CENTRAL_WORKER.issuer, [app], { AUTH_PUBLIC_ORIGIN: served.origin });
      await use({ ...seeded, issuer: served.origin, notes });
    },
    { scope: "worker", timeout: 120_000 },
  ],
});

/** Sets the auth-host session cookie of `userId` on `context`, stepped up at `stepUpAt`. */
export async function signInAtIssuer(
  context: BrowserContext,
  fleet: AuthCentralFleet,
  userId: string,
  stepUpAt = Date.now() - 1_000,
): Promise<void> {
  const pair = await issuerSessionCookie(fleet.issuerEnv, fleet.issuer, userId, stepUpAt);
  const at = pair.indexOf("=");
  await context.addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), url: fleet.issuer }]);
}

/** Seeds a notes member and sets their auth-host session cookie on `context`, stepped up at `stepUpAt`; answers the user's id. */
export async function signedInAtIssuer(context: BrowserContext, fleet: AuthCentralFleet, stepUpAt = Date.now() - 1_000): Promise<string> {
  const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" });
  await signInAtIssuer(context, fleet, userId, stepUpAt);
  return userId;
}

/** Seeds a notes member holding an authenticator app on a known secret, signs them in at the auth host stepped up at `stepUpAt`, and answers the app's `otpauth://` URI. */
export async function signedInWithKnownTotp(context: BrowserContext, fleet: AuthCentralFleet, stepUpAt: number): Promise<string> {
  const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" }, { enrolled: false });
  const ring = await importAuthKeyRing([issuerFixtures.AUTH_KEY_A, issuerFixtures.AUTH_KEY_B]);
  const secret = await sealTotpSecret(ring, userId, base32Decode(TOTP_BASE32));
  const enrolled = await createFactorStore(createD1Client(fleet.issuerEnv.DB as D1Database)).enroll(
    { userId, kind: "totp-app", secret, confirmedAt: Date.now() },
    Date.now(),
  );
  if (!enrolled.ok) throw enrolled.error;
  await signInAtIssuer(context, fleet, userId, stepUpAt);
  return `otpauth://totp/forge:${userId}?secret=${TOTP_BASE32}`;
}

/** The sign-in code the auth host last mailed `userId`, read off its sealed row, waiting out the `waitUntil` that writes it. */
export async function emailedCode(fleet: AuthCentralFleet, userId: string): Promise<string> {
  const ring = await importAuthKeyRing([issuerFixtures.AUTH_KEY_A, issuerFixtures.AUTH_KEY_B]);
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const { results } = await (fleet.issuerEnv.DB as D1Database)
      .prepare("SELECT token FROM auth_otp_state ORDER BY issued_at DESC")
      .all<{ token: string }>();
    for (const { token } of results) {
      const opened = await openAuthToken(ring, "verify", token);
      const [subject, code] = opened.ok ? opened.data.payload.split("\0") : [];
      if (subject === userId && code !== undefined) return code;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`emailedCode: no live code for ${userId}`);
}

const TURNSTILE_WIDGET = /<div\b[^>]*\bdata-ref="turnstile"[^>]*>/g;

/** A URL predicate matching every URL under `prefix`, for `toHaveURL` and `context.route`. */
export function startsWith(prefix: string): (url: URL) => boolean {
  return (url) => url.href.startsWith(prefix);
}

function withStandInTurnstile(html: string, hostname: string): string {
  return html.replace(TURNSTILE_WIDGET, (tag) => {
    const action = /\bdata-action="([^"]*)"/.exec(tag)?.[1] ?? "";
    return `${tag}<input type="hidden" name="${TURNSTILE_FIELD_DEFAULT}" value="${solveStandIn(action, hostname)}">`;
  });
}

/** Writes a stand-in Turnstile token into each auth-host page in `formPages` as served, its GET answered with the page itself; `rerender` arms the next submission's re-rendered page too. */
export async function standInTurnstile(
  context: BrowserContext,
  fleet: AuthCentralFleet,
  formPages: ReadonlySet<string>,
): Promise<{ rerender: () => void }> {
  let rerenderArmed = false;
  const hostname = new URL(fleet.issuer).hostname;
  const serve = async (route: Route): Promise<void> => {
    const request = route.request();
    const isFormPage = request.method() === "GET" && formPages.has(new URL(request.url()).pathname);
    // A submission is routed only when its case armed a re-render, so no redirect chain under test is.
    const isRerender = request.method() === "POST" && rerenderArmed;
    if (request.resourceType() !== "document" || (!isFormPage && !isRerender)) return route.continue();
    if (isRerender) rerenderArmed = false;
    const response = await route.fetch({ maxRedirects: 0 });
    await route.fulfill({ response, body: withStandInTurnstile(await response.text(), hostname) });
  };
  await context.route(startsWith(fleet.issuer), serve);
  return {
    rerender: () => {
      rerenderArmed = true;
    },
  };
}

/** Waits for `page` to reach a URL under `prefix`, then reloads it, so a form page reached by a redirect is served through `standInTurnstile`. */
export async function reloadAt(page: Page, prefix: string): Promise<void> {
  await expect(page).toHaveURL(startsWith(prefix));
  // Playwright routes no redirected hop, so a form page reached by one is fetched again to carry the stand-in token.
  await page.reload();
}
