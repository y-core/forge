import type { Middleware } from "@remix-run/fetch-router";

import { createContextVar } from "../context/accessor";
import { setPendingHeader } from "../context/pending-headers";

/** Typed accessor for the request ID variable set by `createRequestIdMiddleware`. @public */
export const requestIdCtx = createContextVar<string>("requestId");

/** Whether the chain declared the request transited Cloudflare, published for every rate limit's default key to read. @internal */
export const cfHeadersTrustedCtx = createContextVar<boolean>("cfHeadersTrusted");

/** Middleware that assigns a request ID and echoes it into the `x-request-id` response header. @public */
export function createRequestIdMiddleware(options?: { trustCfHeaders?: boolean }): Middleware {
  const trustCfHeaders = options?.trustCfHeaders === true;
  return (context, next) => {
    const forwarded = trustCfHeaders ? context.request.headers.get("CF-Ray") : null;
    // `||`, not `??`: an empty `CF-Ray` is absent, never adopted as the request id.
    const id = forwarded || crypto.randomUUID();
    requestIdCtx.set(context, id);
    setPendingHeader(context, "x-request-id", id);
    return next();
  };
}
