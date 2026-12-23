import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../../context/accessor";
import { getAppContext } from "../../context/types";
import { assertUnwrappedKeyRing, createKeyRingResolver } from "../../crypto/keyring/resolver";
import { createLogger } from "../../logging/logger";
import { requestLog } from "../../logging/request-logger";
import { verifySignedObjectUrl } from "./signing";
import type { SignedObjectLinkOptions, SignedObjectRefusal } from "./types";

/** Typed accessor for the object key `createSignedObjectGuard` verified on this request. @public */
export const signedObjectKey = createContextVar<string>("signedObjectKey");

const LINK_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

function answerRefusal(refusal: SignedObjectRefusal): Response {
  if (refusal !== "method-not-allowed") return new Response("Forbidden", { status: 403 });
  return new Response("Method Not Allowed", { status: 405, headers: { Allow: [...LINK_METHODS].join(", ") } });
}

/** Middleware that admits only a GET or HEAD of a valid signed object URL and exposes its verified key through `signedObjectKey`. @public */
export function createSignedObjectGuard<Bindings = Record<string, unknown>>(options: SignedObjectLinkOptions<Bindings>): Middleware {
  assertUnwrappedKeyRing("createSignedObjectGuard", options.ring);
  if (options.scope === "")
    throw new RangeError("createSignedObjectGuard: scope must not be empty — omit it to bind each link to its request path");
  const resolveRing = createKeyRingResolver(options.ring);
  const fallbackLogger = createLogger("storage");
  const refuse = (context: RequestContext, refusal: SignedObjectRefusal): Response | Promise<Response> => {
    (requestLog.getOptional(context) ?? fallbackLogger).warn("storage.signed-link.refused", { refusal });
    return options.onRefuse ? options.onRefuse(getAppContext<Bindings>(context), refusal) : answerRefusal(refusal);
  };
  return async (context, next) => {
    if (!LINK_METHODS.has(context.method)) return refuse(context, "method-not-allowed");
    const ring = await resolveRing(context);
    const verdict = await verifySignedObjectUrl(ring, context.request.url, options);
    if (!verdict.ok) return refuse(context, verdict.error);
    signedObjectKey.set(context, verdict.data);
    return next();
  };
}
