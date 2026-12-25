import type { Middleware } from "@remix-run/fetch-router";

import { admitsMissingFetchMetadata } from "#relax/cop";

import { getAppContext } from "../context/types";
import { isWebSocketUpgrade } from "../http/upgrade";
import { err, ok } from "../result/result";
import { isExemptFromOriginCheck, verifyOrigin, appendExtraOrigins } from "./origin";
import { createRefusalAnswer } from "./refusal";
import type { CrossOriginResult, OriginProtectionOptions, OriginRefusal } from "./types";
import { assertOrigins } from "./url";

/** The Fetch Metadata verdict, with the missing-header allowance passed in. @internal */
export function judgeCrossOrigin(request: Request, allowMissingHeader: boolean): CrossOriginResult {
  if (isExemptFromOriginCheck(request)) {
    return ok();
  }

  const secFetchSite = request.headers.get("Sec-Fetch-Site");

  if (secFetchSite === null) {
    return allowMissingHeader ? ok() : err("missing-fetch-metadata");
  }

  // Allowlist, not denylist: only `same-origin` and `none` carry no cross-origin initiator, so
  // `same-site` (any sibling subdomain) is rejected rather than treated as trusted.
  if (secFetchSite === "same-site") {
    return err("same-site");
  }
  if (secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return err("cross-site");
  }

  return ok();
}

/** Pure function: inspects Sec-Fetch-Site to detect cross-site mutations. @public */
export function checkCrossOriginProtection(request: Request): CrossOriginResult {
  return judgeCrossOrigin(request, admitsMissingFetchMetadata());
}

function toOriginRefusal(error: Extract<CrossOriginResult, { ok: false }>["error"]): OriginRefusal {
  return error === "missing-fetch-metadata" ? "missing" : error;
}

/** Middleware that refuses cross-site mutation requests via Fetch Metadata, logging each refusal and answering with the chain's `onRefuse`, else a 403 "Forbidden". @public */
export function createCrossOriginProtection(): Middleware {
  const refuse = createRefusalAnswer();
  return async (context, next) => {
    const result = checkCrossOriginProtection(context.request);
    if (!result.ok) return refuse(context, { guard: "origin", status: 403, reason: toOriginRefusal(result.error) });
    return next();
  };
}

/** Combined cross-origin guard for mutating routes: Fetch Metadata and an Origin/Referer allowlist. Throws on a static entry that is not a serialized origin. @public */
export function createOriginProtection<Bindings = Record<string, unknown>>(options: OriginProtectionOptions<Bindings>): Middleware {
  if (typeof options.allowedOrigins !== "function") assertOrigins("createOriginProtection", "allowedOrigins", options.allowedOrigins);
  const refuse = createRefusalAnswer<Bindings>(options.onRefuse);
  const admitsSignalless = options.missing === "allow";
  const allowedFor = (context: Parameters<Middleware>[0]): string[] => {
    const allowed =
      typeof options.allowedOrigins === "function" ? options.allowedOrigins(getAppContext<Bindings>(context)) : options.allowedOrigins;
    return appendExtraOrigins(context, allowed);
  };
  return async (context, next) => {
    if (isExemptFromOriginCheck(context.request)) return next();
    const upgrade = isWebSocketUpgrade(context.request);
    // A browser sets a handshake's `Origin` itself and sends `Sec-Fetch-Site: cross-site` from every other origin, so a listed one decides first.
    if (upgrade && verifyOrigin(context.request, allowedFor(context)).ok) return next();
    const cop = judgeCrossOrigin(context.request, true);
    if (!cop.ok) return refuse(context, { guard: "origin", status: 403, reason: toOriginRefusal(cop.error) });
    // `Sec-Fetch-Site` is a veto, not a pass: a good value must not short-circuit the allowlist,
    // or a non-browser client skips it by forging one `Sec-Fetch-Site: same-origin` header.
    const origin = verifyOrigin(context.request, allowedFor(context));
    if (origin.ok) return next();
    // The allowlist had nothing to judge, so fall back to the tier `SECURITY_HARDENING.md` §3e names:
    // the veto above admits only `same-origin` and `none`, values page content cannot forge.
    const vouchedByFetchMetadata = context.request.headers.get("Sec-Fetch-Site") !== null;
    if (origin.error === "missing" && !upgrade && (vouchedByFetchMetadata || admitsSignalless)) return next();
    return refuse(context, { guard: "origin", status: 403, reason: origin.error });
  };
}
