import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { devExtraOrigins } from "#relax/origin";

import { EnvKey } from "../context/types";
import { isWebSocketUpgrade } from "../http/upgrade";
import { err, ok } from "../result/result";
import { isSafeMethod } from "./content-type";
import { createRefusalAnswer } from "./refusal";
import type { OriginResult, RelaxExtraOrigins } from "./types";
import { assertOrigins, OPAQUE_ORIGIN } from "./url";

// A WebSocket handshake is a GET that opens a cookie-bearing channel, so it is never exempt.
/** True when an origin guard lets the request through without looking at it. @internal */
export function isExemptFromOriginCheck(request: Request): boolean {
  return isSafeMethod(request.method) && !isWebSocketUpgrade(request);
}

/** `allowedOrigins` with the origins `readExtra` finds in this request's bindings appended. @internal */
export function appendExtraOrigins(context: RequestContext, allowedOrigins: string[], readExtra: RelaxExtraOrigins = devExtraOrigins): string[] {
  const extra = readExtra(context.get(EnvKey));
  return extra.length === 0 ? allowedOrigins : [...allowedOrigins, ...extra];
}

function isListed(origin: string, allowedOrigins: string[]): boolean {
  return origin !== OPAQUE_ORIGIN && allowedOrigins.includes(origin);
}

/** Pure function: checks Origin/Referer headers against the allowed list; an origin of `null` is `disallowed` even when listed. @public */
export function verifyOrigin(request: Request, allowedOrigins: string[]): OriginResult {
  const origin = request.headers.get("Origin");

  if (origin !== null) {
    if (isListed(origin, allowedOrigins)) return ok();
    return err("disallowed");
  }

  // A browser always sends Origin on a WebSocket handshake (RFC 6455 §4.1), so a Referer cannot stand in for it.
  const referer = isWebSocketUpgrade(request) ? null : request.headers.get("Referer");
  if (referer !== null) {
    try {
      const refererOrigin = new URL(referer).origin;
      if (isListed(refererOrigin, allowedOrigins)) return ok();
      return err("disallowed");
    } catch {
      return err("disallowed");
    }
  }

  return err("missing");
}

/** Middleware that refuses a disallowed or missing origin, logging each refusal and answering with the chain's `onRefuse`, else a 403 "Forbidden"; safe methods are exempt unless they upgrade to a WebSocket. Throws on an entry that is not a serialized origin. @public */
export function createOriginGuard(allowedOrigins: string[]): Middleware {
  assertOrigins("createOriginGuard", "allowedOrigins", allowedOrigins);
  const refuse = createRefusalAnswer();
  return async (context, next) => {
    if (isExemptFromOriginCheck(context.request)) return next();
    const result = verifyOrigin(context.request, appendExtraOrigins(context, allowedOrigins));
    if (!result.ok) return refuse(context, { guard: "origin", status: 403, reason: result.error });
    return next();
  };
}
