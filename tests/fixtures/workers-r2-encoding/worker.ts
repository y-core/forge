import { createController } from "@remix-run/fetch-router";
import { createRoutes, Route } from "@remix-run/fetch-router/routes";

import { Forge } from "../../../src/app/forge-app";
import { setPendingHeader } from "../../../src/context/pending-headers";
import { getAppContext } from "../../../src/context/types";
import { createCors } from "../../../src/security/cors";
import { createSecurityHeaders } from "../../../src/security/headers";
import { createR2Backend } from "../../../src/storage/r2/r2-backend";
import { serveObject } from "../../../src/storage/r2/serve";
import type { R2Bucket } from "../../../src/storage/r2/types";

type Env = { ASSETS: R2Bucket };

const KEY = "notes.txt";

async function gzip(text: string): Promise<ArrayBuffer> {
  const compressed = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(compressed).arrayBuffer();
}

const routes = createRoutes({
  file: new Route("GET", "/app/serve"),
  rewrapped: new Route("GET", "/app/rewrapped"),
  cloned: new Route("GET", "/app/cloned"),
  failed: new Route("GET", "/app/failed"),
});

const app = new Forge<Env>();

app.setOnError((_error, context) => serveObject(createR2Backend(context.env.ASSETS), context.request, KEY));

app.use("*", createSecurityHeaders());
app.use("*", createCors({ origins: ["https://example.com"] }));
app.use("*", async (context, next) => {
  setPendingHeader(context, "x-chain", "seen");
  return next();
});
app.use("/app/rewrapped", async (_context, next) => {
  const res = await next();
  return new Response(res.body, { status: res.status, headers: res.headers, encodeBody: "manual" } as ResponseInit);
});

app.use("/app/cloned", async (_context, next) => {
  const res = await next();
  await res.clone().arrayBuffer();
  return res;
});

app.map(
  routes,
  createController(routes, {
    actions: {
      file: (context) => serveObject(createR2Backend(getAppContext<Env>(context).env.ASSETS), context.request, KEY),
      rewrapped: (context) => serveObject(createR2Backend(getAppContext<Env>(context).env.ASSETS), context.request, KEY),
      cloned: (context) => serveObject(createR2Backend(getAppContext<Env>(context).env.ASSETS), context.request, KEY),
      failed: () => {
        throw new Error("answered by onError");
      },
    },
  }),
);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/seed") {
      const text = url.searchParams.get("text") ?? "";
      await env.ASSETS.put(KEY, await gzip(text), { httpMetadata: { contentType: "text/plain", contentEncoding: "gzip" } });
      return new Response("seeded");
    }
    if (url.pathname.startsWith("/app/")) return app.fetch(request, env, ctx);
    return serveObject(createR2Backend(env.ASSETS), request, KEY);
  },
};
