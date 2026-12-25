import type { Middleware } from "@remix-run/fetch-router";

import { Forge } from "../app/forge-app";
import { refuseHookCtx } from "../context/refusal";
import type { RefuseHook } from "../context/types";
import { requestLog } from "../logging/request-logger";
import { captureLogs } from "../testing/logs";
import { mapHandler } from "../testing/route";
import type { OriginRefusal } from "./types";

export function loggedApp(guard: Middleware, published?: RefuseHook) {
  const capture = captureLogs();
  const handled: string[] = [];
  const app = new Forge();
  app.use("*", (context, next) => {
    requestLog.set(context, capture.logger);
    if (published !== undefined) refuseHookCtx.set(context, published);
    return next();
  });
  app.use("*", guard);
  mapHandler(app, "ANY", "/test", ({ request }) => (handled.push(request.method), new Response("ok")));
  return {
    app,
    handled,
    get warnings() {
      return capture.records.map(({ level, message, data }) => [level, message, data]);
    },
  };
}

export const originLine = (reason: OriginRefusal) => [
  "warn",
  "security.origin.refused",
  { source: "security", refusedBy: "origin", status: 403, refusal: reason, routePattern: "/test", requestId: null },
];
