import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { isIsoInstant } from "../config/iso-instant";
import type { ProvidedSecretDefinition } from "../config/types";
import { setPendingHeader } from "../context/pending-headers";
import { matchedRoutePattern } from "../context/route-pattern";
import { getAppContext } from "../context/types";
import { isWebSocketUpgrade } from "../http/upgrade";
import { createLogger } from "../logging/logger";
import { loggerFor, plannedRefusalCtx } from "../logging/request-logger";
import { convertToError } from "../result/result";
import { createRefusalAnswer, MAINTENANCE_BODY } from "../security/refusal";
import { v } from "../validation/validation";
import { assetsRouteCtx, compileGuardMatcher, unhandledErrorCtx, withoutCdnCaching } from "./forge-app";
import type { Forge } from "./forge-app";
import { hardenedText } from "./hardened-response";
import type { MiddlewareMaintenance } from "./types";

type MaintenanceEnv = { readonly MAINTENANCE_MODE?: string | undefined };

const DEFAULT_RETRY_AFTER_SECONDS = 600;

/** The definition an app declares as `MAINTENANCE_MODE` in `defineSecrets`: `on`, or the ISO instant maintenance is expected to end. @public */
export const MAINTENANCE_SECRET: ProvidedSecretDefinition & { readonly optional: true } = Object.freeze({
  kind: "provided",
  source: "the operator: `on`, or the ISO instant maintenance is expected to end",
  // Any string: a schema refusing a mistyped value would fail the app's config on the open pages too.
  schema: v.string(),
  optional: true,
});

/** Whether `MAINTENANCE_MODE` holds any value, a passed instant included, for work the request gate cannot cover: `scheduled`, alarms, service entrypoints. A queue consumer that returns early loses its batch, so pause the queue instead. @public */
export function isUnderMaintenance(env: MaintenanceEnv): boolean {
  return Boolean(env.MAINTENANCE_MODE);
}

function secondsUntilEnd(value: string | undefined): number | undefined {
  const instant = String(value).trim();
  if (!isIsoInstant(instant)) return undefined;
  const seconds = Math.ceil((Date.parse(instant) - Date.now()) / 1000);
  return seconds > 0 ? seconds : undefined;
}

function compileOpenPaths(open: readonly string[]): (context: RequestContext) => boolean {
  if (open.length === 0) {
    throw new Error(
      "applyMiddlewareChain: maintenance.open lists no paths, so the landing page would close too — list the paths that stay open, or drop maintenance.",
    );
  }
  const matcher = compileGuardMatcher(open);
  if (matcher === null) {
    throw new Error(
      "applyMiddlewareChain: maintenance.open holds a catch-all, which would leave every page open — list only the paths that stay open; the applyAssets route is open already.",
    );
  }
  return (context) => {
    if (context.method !== "GET" && context.method !== "HEAD") return false;
    if (isWebSocketUpgrade(context.request)) return false;
    return assetsRouteCtx.getOptional(context) === true || matcher.match(context.url) !== null;
  };
}

function assertRetryAfter(seconds: number): void {
  if (Number.isSafeInteger(seconds) && seconds > 0) return;
  throw new Error(`applyMiddlewareChain: maintenance.retryAfterSeconds is ${seconds} — pass a positive whole number of seconds.`);
}

/** Makes `app` answer an unhandled error with the maintenance `503` while `MAINTENANCE_MODE` is set, after the error is logged. @internal */
export function answerFailuresAsMaintenance<Bindings extends object>(app: Forge<Bindings>, retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS): void {
  app.replaceFailures((context) => {
    const env: MaintenanceEnv = context.env ?? {};
    if (!isUnderMaintenance(env)) return null;
    const retryAfter = String(secondsUntilEnd(env.MAINTENANCE_MODE) ?? retryAfterSeconds);
    return hardenedText(context, MAINTENANCE_BODY, 503, { "cache-control": "no-store", "retry-after": retryAfter });
  });
}

/** Refuses every request but an open one while `MAINTENANCE_MODE` is set, and an open one that throws or answers `500`. @internal */
export function createMaintenanceGate<Bindings extends object>(app: Forge<Bindings>, options: MiddlewareMaintenance<Bindings>): Middleware {
  const { open, retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS, onRefuse } = options;
  assertRetryAfter(retryAfterSeconds);
  const isOpen = compileOpenPaths(open);
  const answerRefusal = createRefusalAnswer<Bindings>(onRefuse);
  const fallbackLogger = createLogger("app");
  const retryAfterFor = (env: MaintenanceEnv): number => secondsUntilEnd(env.MAINTENANCE_MODE) ?? retryAfterSeconds;

  answerFailuresAsMaintenance(app, retryAfterSeconds);

  const runOpen: Middleware = async (context, next) => {
    try {
      return await next();
    } catch (error) {
      return app.handleError(convertToError(error), getAppContext<Bindings>(context));
    }
  };

  return async (context, next) => {
    const { env } = getAppContext<MaintenanceEnv>(context);
    if (!isUnderMaintenance(env)) return next();

    if (isOpen(context)) {
      const response = (await runOpen(context, next)) as Response;
      const thrown = unhandledErrorCtx.getOptional(context) === true;
      if (!thrown && response.status !== 500) return response;
      if (!thrown) {
        const routePattern = matchedRoutePattern.getOptional(context) ?? null;
        loggerFor(context, "app", fallbackLogger).error("app.maintenance.open-failed", { status: response.status, routePattern });
      }
      // The visitor gets the maintenance answer whether or not the abandoned body cancels.
      await response.body?.cancel().catch(() => {});
    } else {
      plannedRefusalCtx.set(context, true);
    }

    setPendingHeader(context, "Cache-Control", "no-store");
    return withoutCdnCaching(await answerRefusal(context, { guard: "maintenance", status: 503, retryAfter: retryAfterFor(env) }));
  };
}
