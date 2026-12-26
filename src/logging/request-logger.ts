import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import { matchedRoutePattern } from "../context/route-pattern";
import { getAppContext } from "../context/types";
import { createLogger } from "./logger";
import { serializeError } from "./serialize-error";
import type { Logger, LogLevel, RequestLoggerOptions } from "./types";

/** Typed accessor for the per-request logger that `createRequestLogger` sets on the context. @public */
export const requestLog = createContextVar<Logger>("logger");

/** Set where a `5xx` answer is planned rather than a fault, so its `request.completed` is a `warn`. @internal */
export const plannedRefusalCtx = createContextVar<true>("plannedRefusal");

/** The context's request logger bound to `source`, or `fallback` when no request logger is set. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for context-variable access
export function loggerFor(c: RequestContext<any, any>, source: string, fallback: Logger): Logger {
  return requestLog.getOptional(c)?.child({ source }) ?? fallback;
}

function levelForStatus(status: number): LogLevel {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

/** Middleware that creates a per-request child logger and emits one summary record per request. @public */
export function createRequestLogger<Bindings = Record<string, unknown>>(options: RequestLoggerOptions<Bindings>): Middleware {
  return async (context, next) => {
    const c = getAppContext<Bindings>(context);
    const minLevel = typeof options.minLevel === "function" ? options.minLevel(c) : options.minLevel;
    const base = createLogger(options.prefix ?? "request", {
      channels: options.channels(c),
      ...(minLevel !== undefined ? { minLevel } : {}),
      ...(options.onChannelError !== undefined ? { onChannelError: options.onChannelError } : {}),
      ...(options.redact !== undefined ? { redact: options.redact } : {}),
    });
    const log = base.child(options.bindings ? options.bindings(c) : {});
    requestLog.set(context, log);
    const method = c.request.method;
    const path = c.url.pathname;
    const start = Date.now();
    let res: Response | undefined;
    try {
      res = await next();
      const routePattern = matchedRoutePattern.getOptional(context) ?? null;
      const level = plannedRefusalCtx.getOptional(context) === true ? "warn" : levelForStatus(res.status);
      log[level]("request.completed", { method, path, routePattern, status: res.status, duration: Date.now() - start });
    } catch (err) {
      // A client that disconnected mid-request is cancellation, not an error worth a record.
      if (!c.request.signal.aborted) {
        const routePattern = matchedRoutePattern.getOptional(context) ?? null;
        log.error("request.failed", { method, path, routePattern, duration: Date.now() - start, thrown: serializeError(err) });
      }
      throw err;
    } finally {
      // A throw from this `finally` would replace the error or response (STRUCTURED_LOGGING.md §2f).
      const flush = log.flush().catch(() => {});
      try {
        c.executionCtx.waitUntil(flush);
      } catch {
        await flush;
      }
    }
    return res as Response;
  };
}
