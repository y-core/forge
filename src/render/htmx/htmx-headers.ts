import type { RequestContext } from "@remix-run/fetch-router";

import { setPendingHeader } from "../../context/pending-headers";
import { isHxRequest } from "./hx-request";
import type { HxRequest } from "./types";

// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
function readHxRequestType(c: RequestContext<any, any>): HxRequest["requestType"] {
  const value = c.request.headers.get("HX-Request-Type");
  return value === "full" || value === "partial" ? value : "";
}

/** Reads every `HX-*` header of a request into one object, queuing `Vary` on each header it reads. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant for header reading
export function readHxRequest(c: RequestContext<any, any>): HxRequest {
  const enabled = isHxRequest(c);
  for (const name of ["HX-Boosted", "HX-Source", "HX-Target", "HX-Request-Type", "HX-Current-URL"]) {
    setPendingHeader(c, "vary", name, { append: true });
  }
  return {
    enabled,
    boosted: c.request.headers.get("HX-Boosted") === "true",
    source: c.request.headers.get("HX-Source") ?? "",
    target: c.request.headers.get("HX-Target") ?? "",
    requestType: readHxRequestType(c),
    currentUrl: c.request.headers.get("HX-Current-URL") ?? "",
  };
}

/** True for an htmx request that asked for a fragment — a boosted navigation and a history restore ask for a page. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
export function isPartial(c: RequestContext<any, any>): boolean {
  const hx = isHxRequest(c);
  setPendingHeader(c, "vary", "HX-Request-Type", { append: true });
  return hx && c.request.headers.get("HX-Request-Type") === "partial";
}

/** True when the request came from an `hx-boost`ed element; queues `Vary: HX-Boosted`. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
export function isBoosted(c: RequestContext<any, any>): boolean {
  setPendingHeader(c, "vary", "HX-Boosted", { append: true });
  return c.request.headers.get("HX-Boosted") === "true";
}

/** The `tag#id` identifier of the element that issued the request, or `""`; queues `Vary: HX-Source`. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
export function readHxSource(c: RequestContext<any, any>): string {
  setPendingHeader(c, "vary", "HX-Source", { append: true });
  return c.request.headers.get("HX-Source") ?? "";
}

/** The `tag#id` identifier of the element the response is swapped into, or `""`; queues `Vary: HX-Target`. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
export function readHxTarget(c: RequestContext<any, any>): string {
  setPendingHeader(c, "vary", "HX-Target", { append: true });
  return c.request.headers.get("HX-Target") ?? "";
}

/** The browser URL the request was made from, or `""`; queues `Vary: HX-Current-URL`. @public */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings irrelevant
export function readHxCurrentUrl(c: RequestContext<any, any>): string {
  setPendingHeader(c, "vary", "HX-Current-URL", { append: true });
  return c.request.headers.get("HX-Current-URL") ?? "";
}
