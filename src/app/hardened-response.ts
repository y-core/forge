import type { RequestContext } from "@remix-run/fetch-router";

import { hasPendingHeader } from "../context/pending-headers";

/** The headers, and the only headers, on a response built out of the security chain's reach: an out-of-chain throw or a no-match. @internal */
export const BASELINE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'",
  "referrer-policy": "no-referrer",
} as const;

/** The {@link BASELINE_HEADERS} this request has queued no header of its own for, since a queued one replaces its name at the flush. @internal */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function baselineHeadersFor(context: RequestContext<any, any>): Record<string, string> {
  return Object.fromEntries(Object.entries(BASELINE_HEADERS).filter(([name]) => !hasPendingHeader(context, name)));
}

/** A plain-text answer carrying {@link baselineHeadersFor} this request, with `extra` set last. @internal */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function hardenedText(context: RequestContext<any, any>, body: string, status: number, extra?: Record<string, string>): Response {
  return new Response(body, { status, headers: { ...baselineHeadersFor(context), "content-type": "text/plain; charset=utf-8", ...extra } });
}

/** `res` with each {@link baselineHeadersFor} name it lacks filled in, leaving every header it already carries as it was. @internal */
// oxlint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function withBaselineHeaders(context: RequestContext<any, any>, res: Response): Response {
  const missing = Object.entries(baselineHeadersFor(context)).filter(([name]) => !res.headers.has(name));
  if (missing.length === 0) return res;
  const headers = new Headers(res.headers);
  for (const [name, value] of missing) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
