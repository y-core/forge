// Shared work that outlives the request that started it, run inside workerd because only workerd
// refuses to settle a promise for a request other than the one that created it.
import type { RequestHandler } from "@remix-run/fetch-router";

import { createApp } from "../../../src/app/app";
import { createHealthCheck } from "../../../src/app/health";
import { importAuthKeyRing, resolveAuthServices } from "../../../src/auth/keys/ring";
import { memoizePerEnv } from "../../../src/context/env-memo";
import { getAppContext } from "../../../src/context/types";
import { createSchemaHealthCheck } from "../../../src/storage/db/health";
import type { D1Database, D1DatabaseLike } from "../../../src/storage/db/types";
import { mapHandler } from "../../../src/testing/route";

interface Env {
  DB: D1Database;
  SELF: { fetch(input: string, init?: RequestInit): Promise<Response> };
}

const STALL_MS = 1_500;
const LEAVE_AFTER_MS = 300;

const stall = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, STALL_MS));

function stalled(db: D1Database): D1DatabaseLike {
  // Every statement waits before it reads, so the request that started the read can end while it is in flight.
  return {
    ...db,
    prepare(query: string) {
      const statement = db.prepare(query);
      return { ...statement, all: async <T>() => (await stall(), statement.all<T>()) };
    },
  };
}

const health = createHealthCheck<Env>(
  {
    slow: async () => {
      await stall();
      return true;
    },
  },
  { access: "allow-unauthenticated", timeoutMs: 8_000 },
);

let canceledRuns = 0;
let starterSignal: AbortSignal | undefined;

const canceled = createHealthCheck<Env>(
  {
    slow: async (c) => {
      canceledRuns += 1;
      starterSignal ??= c.request.signal;
      await stall();
      return true;
    },
  },
  { access: "allow-unauthenticated", timeoutMs: 8_000 },
);

let computes = 0;

const memo = memoizePerEnv(async (env: Env) => {
  computes += 1;
  await stall();
  return typeof env.DB;
});

let rings = 0;

const authOptions = {
  algorithms: [-7],
  ring: async (_env: Env) => {
    rings += 1;
    await stall();
    return importAuthKeyRing(["3e8f0241998536b82050a9b2cdb21c47ee4215e1bd4ec7a04ec2ad348757f370"]);
  },
} as const;

const schema = createSchemaHealthCheck<Env>((c) => stalled(c.env.DB));

function leaving(run: (context: Parameters<RequestHandler>[0]) => Promise<unknown>): RequestHandler {
  // Starts `run`, then answers before it settles, ending the request that owns the shared promise.
  return async (context) => {
    run(context).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, LEAVE_AFTER_MS));
    return new Response("left");
  };
}

function cancelingStarterOf(path: string): RequestHandler {
  return async (context) => {
    const starter = new AbortController();
    const started = getAppContext<Env>(context)
      .env.SELF.fetch(new URL(path, context.url).href, { signal: starter.signal })
      .then(
        () => "answered",
        () => "aborted",
      );
    await new Promise((resolve) => setTimeout(resolve, LEAVE_AFTER_MS));
    starter.abort();
    return new Response(await started);
  };
}

const app = createApp<Env>();
mapHandler(app, "GET", "/health", health);
mapHandler(
  app,
  "GET",
  "/health/leave",
  leaving(async (context) => health(context)),
);
mapHandler(app, "GET", "/canceled/health", canceled);
mapHandler(app, "GET", "/canceled/drop", cancelingStarterOf("/canceled/health"));
mapHandler(app, "GET", "/canceled/runs", () => Response.json({ runs: canceledRuns, starterAborted: starterSignal?.aborted ?? null }));
mapHandler(app, "GET", "/memo", async (context) => Response.json({ value: await memo(context), computes }));
mapHandler(app, "GET", "/memo/drop", cancelingStarterOf("/memo"));
mapHandler(app, "GET", "/services", async (context) => {
  const { algorithms } = await resolveAuthServices(context, authOptions);
  return Response.json({ algorithms, rings });
});
mapHandler(app, "GET", "/services/drop", cancelingStarterOf("/services"));
mapHandler(app, "GET", "/schema", async (context) => Response.json({ healthy: await schema(getAppContext<Env>(context)) }));
mapHandler(
  app,
  "GET",
  "/schema/leave",
  leaving((context) => schema(getAppContext<Env>(context))),
);

export default { fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx) };
