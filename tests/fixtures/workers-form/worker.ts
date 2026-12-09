// A consuming app's contact-form chain, run inside workerd because the co-located suites run it
// only under Bun, whose `Request` parses bodies workerd may not.
import { createController } from "@remix-run/fetch-router";
import { createRoutes, Route } from "@remix-run/fetch-router/routes";

import { Forge } from "../../../src/app/forge-app";
import { createHandlerFactory } from "../../../src/app/handler-factory";
import { importKeyRing } from "../../../src/crypto/keyring/ring";
import { createCsrfMintStage, issueCsrfToken } from "../../../src/form/csrf";
import { escapeHtml } from "../../../src/html/escape";
import { v } from "../../../src/validation/validation";

interface Env {
  CSRF_SECRET: string;
}

const { defineAction } = createHandlerFactory<Env>();

const MAX_BYTES = 4096;

const ContactSchema = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1)),
  email: v.pipe(v.string(), v.email()),
  message: v.pipe(v.string(), v.minLength(1)),
});

const thank = (name: string): Response => new Response(`<p>Thanks, ${escapeHtml(name)}.</p>`, { headers: { "content-type": "text/html" } });

const routes = createRoutes({
  token: new Route("GET", "/api/contact"),
  contact: new Route("POST", "/api/contact"),
  guardedToken: new Route("GET", "/api/guarded"),
  guarded: new Route("POST", "/api/guarded"),
});

const app = new Forge<Env>();

app.use("/api/*", createCsrfMintStage({ ring: (bindings: Env) => importKeyRing([bindings.CSRF_SECRET]), subject: false, maxBytes: MAX_BYTES }));

app.map(
  routes,
  createController(routes, {
    actions: {
      token: (context) => issueCsrfToken(context, "/api/contact").then((token) => new Response(token)),
      contact: defineAction(routes.contact, { schema: ContactSchema, maxBytes: MAX_BYTES, handle: (data) => thank(data.name) }),
      guardedToken: (context) => issueCsrfToken(context, "/api/guarded").then((token) => new Response(token)),
      guarded: defineAction(routes.guarded, {
        schema: ContactSchema,
        maxBytes: MAX_BYTES,
        turnstile: { action: "guarded", secretKey: () => "workers-form-secret", verify: () => ({ expectedHostname: "example.com" }) },
        handle: (data) => thank(data.name),
      }),
    },
  }),
);

export default { fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx) };
