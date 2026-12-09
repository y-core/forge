import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "../../context/accessor";
import { getAppContext } from "../../context/types";
import { assertUnwrappedKeyRing, createKeyRingResolver } from "../../crypto/keyring/resolver";
import { createLogger } from "../../logging/logger";
import { requestLog } from "../../logging/request-logger";
import { verifySignedObjectUrl } from "./signing";
import type { SignedObjectLinkOptions, SignedUrlFailure } from "./types";

/** Typed accessor for the object key `createSignedObjectGuard` verified on this request. @public */
export const signedObjectKey = createContextVar<string>("signedObjectKey");

/** Middleware that admits only a valid signed object URL and exposes its verified key through `signedObjectKey`. @public */
export function createSignedObjectGuard<Bindings = Record<string, unknown>>(options: SignedObjectLinkOptions<Bindings>): Middleware {
  assertUnwrappedKeyRing("createSignedObjectGuard", options.ring);
  if (options.scope === "")
    throw new RangeError("createSignedObjectGuard: scope must not be empty — omit it to bind each link to its request path");
  const resolveRing = createKeyRingResolver(options.ring);
  const fallbackLogger = createLogger("storage");
  const refuse = (context: RequestContext, refusal: SignedUrlFailure): Response | Promise<Response> => {
    (requestLog.getOptional(context) ?? fallbackLogger).warn("storage.signed-link.refused", { refusal });
    return options.onRefuse ? options.onRefuse(getAppContext<Bindings>(context), refusal) : new Response("Forbidden", { status: 403 });
  };
  return async (context, next) => {
    const ring = await resolveRing(context);
    const verdict = await verifySignedObjectUrl(ring, context.request.url, options);
    if (!verdict.ok) return refuse(context, verdict.error);
    signedObjectKey.set(context, verdict.data);
    return next();
  };
}
