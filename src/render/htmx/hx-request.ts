import type { RequestContext } from "@remix-run/fetch-router";

import { setPendingHeader } from "../../context/pending-headers";

/** Returns true when the request carries an `HX-Request: true` header. @public */
// Client-supplied and trivially forged: a routing hint only, never an access gate.
// oxlint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header inspection
export function isHxRequest(c: RequestContext<any, any>): boolean {
  setPendingHeader(c, "vary", "HX-Request", { append: true });
  return c.request.headers.get("HX-Request") === "true";
}
