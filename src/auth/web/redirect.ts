import type { RequestContext } from "../../context/types";
import { createRedirectResponse } from "../../http/response";
import { createHxHeaders } from "../../render/htmx/htmx-response";
import { isHxRequest } from "../../render/htmx/hx-request";

/** The status an auth write redirects a plain request with. @internal */
export const AUTH_REDIRECT_STATUS = 303;

// `fetch` follows a 3xx transparently, so an htmx request answered with one swaps the other page
// into the form and leaves the address bar behind; `HX-Redirect` makes htmx navigate instead.
/** Sends the visitor to `location`: a 204 carrying `HX-Redirect` for an htmx request, else a redirect with `status`. @internal */
export function createAuthRedirect(context: RequestContext, location: string, status: number = AUTH_REDIRECT_STATUS): Response {
  // warden-allow forge-htmx-partial-by-request-type — `HX-Redirect` in place of a 3xx htmx would follow inside the swap
  if (isHxRequest(context)) return new Response(null, { status: 204, headers: createHxHeaders({ redirect: location }) });
  return createRedirectResponse(location, status);
}

/** Answers on the page the visitor is on: a 204 carrying `HX-Refresh` for an htmx request, else a `303` to `location`, the page itself. @internal */
export function createAuthReload(context: RequestContext, location: string): Response {
  // warden-allow forge-htmx-partial-by-request-type — `HX-Refresh` in place of a 3xx htmx would follow inside the swap
  if (isHxRequest(context)) return new Response(null, { status: 204, headers: createHxHeaders({ refresh: true }) });
  return createRedirectResponse(location, AUTH_REDIRECT_STATUS);
}
