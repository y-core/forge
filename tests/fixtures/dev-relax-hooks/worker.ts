/* dead-code-allow: unreachable-file — dev-bundle.test.ts bundles it by path as `ENTRY` */
import { createApp, createErrorPage } from "../../../src/app/mod";
import type { Forge } from "../../../src/app/mod";
import { verifyTurnstile } from "../../../src/form/mod";
import { TURNSTILE_TESTING_SECRETS } from "../../../src/form/turnstile-testing-secrets";
import {
  checkCrossOriginProtection,
  createCrossOriginProtection,
  createOriginGuard,
  createOriginProtection,
  createRateLimiter,
} from "../../../src/security/mod";
import { mapHandler } from "../../../src/testing/mod";

const APP_ORIGIN = "https://app.example";
const TESTING_SECRET = TURNSTILE_TESTING_SECRETS.pass;

function guarded(middleware: ReturnType<typeof createCrossOriginProtection>) {
  return createApp({
    middleware: (forge) => forge.use("*", middleware),
    routes: (forge) => mapHandler(forge, "ANY", "/", () => new Response("ok")),
  });
}

function throwing(onError?: ReturnType<typeof createErrorPage>) {
  return createApp({
    ...(onError === undefined ? {} : { onError }),
    routes: (forge) =>
      mapHandler(forge, "GET", "/", () => {
        throw new Error("refused");
      }),
  });
}

export default {
  fetch: async (_request: Request, env: Record<string, unknown>): Promise<Response> => {
    const post = (headers: Record<string, string> = {}): RequestInit => ({ method: "POST", headers });
    const status = async (app: Forge, init: RequestInit) => (await app.request("/", init, env)).status;
    const fromPreview = post({ Origin: String(env.PREVIEW_ORIGIN) });
    const token = new FormData();
    token.append("cf-turnstile-response", "solved");

    return Response.json({
      createRateLimiter: await status(guarded(createRateLimiter({ binding: "LIMITER" })), post()),
      checkCrossOriginProtection: checkCrossOriginProtection(new Request(APP_ORIGIN, post())).ok,
      createCrossOriginProtection: await status(guarded(createCrossOriginProtection()), post()),
      createOriginGuard: await status(guarded(createOriginGuard([APP_ORIGIN])), fromPreview),
      createOriginProtection: await status(guarded(createOriginProtection({ allowedOrigins: [APP_ORIGIN] })), fromPreview),
      verifyTurnstile: await verifyTurnstile(token, TESTING_SECRET, { expectedHostname: new URL(APP_ORIGIN).hostname }).then(
        (verdict) => verdict.ok,
        () => "thrown",
      ),
      createErrorPage: await (await throwing(createErrorPage()).request("/", {}, env)).text(),
      fallback: await (await throwing().request("/", {}, env)).text(),
    });
  },
};
