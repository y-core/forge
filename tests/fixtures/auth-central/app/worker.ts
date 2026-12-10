import type { Forge } from "@y-core/forge/app";

import { createNotesRelying, createRelyingApp } from "./app";
import type { AppEnv } from "./app";

// The client id and the issuer are the app's vars, so the app is built once per isolate from the first request's env.
let app: Forge<AppEnv> | undefined;

export default {
  fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    app ??= createRelyingApp(env);
    return app.fetch(request, env, ctx);
  },
  // A failed pull throws, so the cron run reads as failed; its cursor stays where the last handled page left it.
  async scheduled(_controller: unknown, env: AppEnv): Promise<void> {
    const report = await createNotesRelying(env).scheduled(env);
    if (report.status === "failed") throw new Error(`deletion pull failed at ${report.failedAt ?? "an unknown stage"}`);
  },
};
