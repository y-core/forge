import type { BrowserContext } from "@playwright/test";

import notesSecrets from "../fixtures/auth-central/app/secrets.fixtures";
import { issuerSessionCookie, seedAuthCentralFleet } from "./auth-central.fixture";
import { harnessTest } from "./harness.fixture";

const fixture = new URL("../fixtures/auth-central/", import.meta.url);

/** The Worker names the auth-central fleet serves under. */
export const AUTH_CENTRAL_WORKER = { issuer: "auth-central-issuer", notes: "auth-central-notes" } as const;

// One harness port serves both: the auth host on `localhost`, and the app on `127.0.0.1`, which `notes/wrangler.jsonc` routes to it.
// Two hosts are two sites, so each keeps its own `__Host-` cookies and the auth host's COOP really splits a popup from its opener.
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
      const app = {
        worker: AUTH_CENTRAL_WORKER.notes,
        origin: notes,
        secret: notesSecrets.AUTH_CLIENT_SECRET,
        vars: { AUTH_ISSUER: served.origin },
      };
      const seeded = await seedAuthCentralFleet(served, AUTH_CENTRAL_WORKER.issuer, [app], { AUTH_PUBLIC_ORIGIN: served.origin });
      await use({ ...seeded, issuer: served.origin, notes });
    },
    { scope: "worker", timeout: 120_000 },
  ],
});

/** Seeds a notes member and sets their auth-host session cookie on `context`, stepped up at `stepUpAt`; answers the user's id. */
export async function signedInAtIssuer(context: BrowserContext, fleet: AuthCentralFleet, stepUpAt = Date.now() - 1_000): Promise<string> {
  const userId = await fleet.account({ [AUTH_CENTRAL_WORKER.notes]: "member" });
  const pair = await issuerSessionCookie(fleet.issuerEnv, fleet.issuer, userId, stepUpAt);
  const at = pair.indexOf("=");
  await context.addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), url: fleet.issuer }]);
  return userId;
}
