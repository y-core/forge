import type { RequestContext } from "@remix-run/fetch-router";

import { createContextVar } from "./accessor";

const pendingHeadersCtx = createContextVar<Headers>("__pendingResponseHeaders");

// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
function pendingHeaders(context: RequestContext<any, any>): Headers {
  const existing = pendingHeadersCtx.getOptional(context);
  if (existing) return existing;
  const headers = new Headers();
  pendingHeadersCtx.set(context, headers);
  return headers;
}

/** Queues a response header for this request, for `mergePendingHeaders` to fold in. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function setPendingHeader(context: RequestContext<any, any>, name: string, value: string, options?: { append?: boolean }): void {
  const headers = pendingHeaders(context);
  if (options?.append) {
    headers.append(name, value);
  } else {
    headers.set(name, value);
  }
}

/** Whether a header named `name` is queued for this request, for `mergePendingHeaders` to set at the flush. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function hasPendingHeader(context: RequestContext<any, any>, name: string): boolean {
  return pendingHeadersCtx.getOptional(context)?.has(name) ?? false;
}

/** The value of the last `Set-Cookie` queued for `name` this request, or `null` when none is. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function pendingCookieValue(context: RequestContext<any, any>, name: string): string | null {
  const headers = pendingHeadersCtx.getOptional(context);
  if (!headers) return null;
  const queued = headers.getSetCookie().findLast((header) => header.startsWith(`${name}=`));
  if (queued === undefined) return null;
  const end = queued.indexOf(";");
  return queued.slice(name.length + 1, end === -1 ? undefined : end);
}

/** Queues `setCookie` in place of every `Set-Cookie` already queued for the same cookie name this request. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant for header queuing
export function replacePendingCookie(context: RequestContext<any, any>, setCookie: string): void {
  const name = setCookie.slice(0, setCookie.indexOf("="));
  const headers = pendingHeaders(context);
  const kept = headers.getSetCookie().filter((header) => !header.startsWith(`${name}=`));
  headers.delete("set-cookie");
  for (const header of kept) headers.append("set-cookie", header);
  headers.append("set-cookie", setCookie);
}

function varyTokens(value: string | null): string[] {
  if (value === null) return [];
  return value
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token !== "");
}

function appendVaryTokens(headers: Headers, queued: string): void {
  const tokens = varyTokens(headers.get("vary"));
  const named = new Set(tokens.map((token) => token.toLowerCase()));
  for (const token of varyTokens(queued)) {
    if (named.has(token.toLowerCase())) continue;
    named.add(token.toLowerCase());
    tokens.push(token);
  }
  if (tokens.length > 0) headers.set("vary", tokens.join(", "));
}

function foldPendingHeaders(headers: Headers, pending: Headers, response: Response): void {
  // `getSetCookie()` yields each cookie individually; `entries()` may comma-join them into one value.
  for (const cookie of pending.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  for (const [name, value] of pending.entries()) {
    if (name === "set-cookie") continue;
    if (name === "vary") {
      appendVaryTokens(headers, value);
      continue;
    }
    const own = name === "content-security-policy" ? response.headers.get(name) : null;
    headers.set(name, value);
    if (own !== null) headers.append(name, own);
  }
}

const CSP_HEADERS = ["content-security-policy", "content-security-policy-report-only"] as const;

/** Deletes both CSP headers from a `304`'s `headers`, so the browser keeps the policy whose nonces its cached body carries. @internal */
export function dropNotModifiedCsp(status: number, headers: Headers): void {
  if (status !== 304) return;
  for (const name of CSP_HEADERS) headers.delete(name);
}

/** The response's headers with this request's queued ones folded in and a `304`'s CSP dropped, or `null` when neither changes them. @internal */
// eslint-disable-next-line typescript/no-explicit-any -- bindings are irrelevant
export function mergePendingHeaders(context: RequestContext<any, any>, response: Response): Headers | null {
  const pending = pendingHeadersCtx.getOptional(context);
  const carriesStaleCsp = response.status === 304 && CSP_HEADERS.some((name) => response.headers.has(name));
  if (!pending && !carriesStaleCsp) return null;
  const headers = new Headers(response.headers);
  if (pending) foldPendingHeaders(headers, pending, response);
  dropNotModifiedCsp(response.status, headers);
  return headers;
}
