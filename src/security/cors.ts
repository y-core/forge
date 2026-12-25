import type { Middleware, RequestContext } from "@remix-run/fetch-router";

import { memoizePerEnv } from "../context/env-memo";
import { rebuildResponse } from "../http/rebuild";
import type { CorsOptions } from "./types";
import { assertOrigins, OPAQUE_ORIGIN } from "./url";

/** The RFC 9110 token grammar a header name matches. @internal */
export const HEADER_NAME_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function compileOriginMatcher(patterns: readonly string[]): (origin: string) => boolean {
  const exact = new Set<string>();
  const regexes: RegExp[] = [];
  for (const pattern of patterns) {
    if (!pattern.includes("*")) {
      exact.add(pattern);
      continue;
    }
    // `?` must be escaped too — unescaped it makes the preceding character optional, silently
    // widening the pattern.
    const escaped = pattern.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
    // With `[^.]+`, `https://a/b.example.com` would match `https://*.example.com`. The bound is a DNS label's length:
    // without it, two wildcards in one label match a long Origin in quadratic time.
    regexes.push(new RegExp(`^${escaped.replace(/\*/g, "[^./:@?#]{1,63}")}$`));
  }
  return (origin) => exact.has(origin) || regexes.some((re) => re.test(origin));
}

/** Pure function: tests whether an origin matches an exact string or a subdomain wildcard pattern; `null` matches none. @public */
export function matchOrigin(origin: string, patterns: readonly string[]): boolean {
  return origin !== OPAQUE_ORIGIN && compileOriginMatcher(patterns)(origin);
}

interface OriginPolicy {
  readonly acaoConstant: "*" | undefined;
  readonly isAllowed: (origin: string) => boolean;
}

function compileOriginPolicy(origins: readonly string[], credentials: boolean): OriginPolicy {
  const wildcard = origins.includes("*");
  if (credentials && wildcard) {
    throw new Error('createCors: cannot use wildcard origin "*" with credentials: true');
  }
  assertOrigins("createCors", "origins", origins, { wildcards: true });
  const matchesOrigin = compileOriginMatcher(origins);
  return { acaoConstant: wildcard ? "*" : undefined, isAllowed: (origin) => wildcard || matchesOrigin(origin) };
}

function resolveOriginPolicySource<Bindings>(
  origins: CorsOptions<Bindings>["origins"],
  credentials: boolean,
): OriginPolicy | ((context: RequestContext) => Promise<OriginPolicy>) {
  if (typeof origins !== "function") return compileOriginPolicy(origins, credentials);
  return memoizePerEnv(async (env: Bindings) => compileOriginPolicy(await origins(env), credentials));
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get("Vary");
  if (existing == null || existing.trim() === "") {
    headers.set("Vary", token);
    return;
  }
  if (existing.trim() === "*") return; // Vary: * already means "varies on everything"
  const present = existing.split(",").some((t) => t.trim().toLowerCase() === token.toLowerCase());
  if (!present) headers.set("Vary", `${existing}, ${token}`);
}

function refuseNonTokens(option: string, values: readonly string[], kind: string, header: string): void {
  for (const value of values) {
    if (!HEADER_NAME_TOKEN.test(value)) {
      throw new Error(
        `createCors: ${option} entry ${JSON.stringify(value)} is not a ${kind} — an RFC 9110 token has no whitespace, comma or control character, and one that did would split or corrupt ${header}.`,
      );
    }
  }
}

function refuseNonUppercaseMethods(methods: readonly string[]): void {
  for (const method of methods) {
    const uppercase = method.toUpperCase();
    if (method !== uppercase) {
      throw new Error(
        `createCors: methods entry ${JSON.stringify(method)} is not uppercase — method names are case-sensitive, so it does not admit ${uppercase}. Write ${JSON.stringify(uppercase)}.`,
      );
    }
  }
}

function refuseInvalidMaxAge(maxAge: number): void {
  if (!Number.isSafeInteger(Math.floor(maxAge)) || maxAge < 0) {
    throw new Error(
      `createCors: maxAge is ${maxAge}, which a browser cannot read as a count of seconds — give the seconds a browser may cache a preflight, or 0 to disable caching.`,
    );
  }
}

function refuseCredentialedWildcard(option: string, values: readonly string[], kind: "header" | "method", consequence: string): void {
  if (values.includes("*")) {
    throw new Error(
      `createCors: cannot use wildcard ${option} "*" with credentials: true — a credentialed response reads "*" as a ${kind} named "*", so ${consequence}.`,
    );
  }
}

/** Middleware that adds CORS response headers for allowed origins. Throws on an option a browser would misread, such as a malformed origin or a lowercase method. @public */
export function createCors<Bindings = Record<string, unknown>>(options: CorsOptions<Bindings>): Middleware {
  const {
    origins,
    methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders = ["Content-Type"],
    exposedHeaders = [],
    credentials = false,
    maxAge = 86400,
  } = options;

  const policySource = resolveOriginPolicySource(origins, credentials);
  refuseNonTokens("methods", methods, "method", "Access-Control-Allow-Methods");
  refuseNonTokens("allowedHeaders", allowedHeaders, "header name", "Access-Control-Allow-Headers");
  refuseNonTokens("exposedHeaders", exposedHeaders, "header name", "Access-Control-Expose-Headers");
  refuseNonUppercaseMethods(methods);
  refuseInvalidMaxAge(maxAge);
  if (credentials) {
    refuseCredentialedWildcard("methods", methods, "method", "a preflight would allow only the CORS-safelisted GET, HEAD and POST");
    refuseCredentialedWildcard("allowedHeaders", allowedHeaders, "header", "a preflight would allow only the CORS-safelisted request headers");
    refuseCredentialedWildcard("exposedHeaders", exposedHeaders, "header", "it would expose nothing");
  }
  const exposeHeaderValue = exposedHeaders.length > 0 ? exposedHeaders.join(", ") : undefined;

  // A constant `*` answers every caller alike, so `Vary: Origin` would only shred the cache key.
  // Every other configuration answers per origin — including the refusal a cache could replay.
  const variesOnOrigin = typeof policySource === "function" || policySource.acaoConstant === undefined;

  const preflightHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": methods.join(", "),
    "Access-Control-Allow-Headers": allowedHeaders.join(", "),
    "Access-Control-Max-Age": String(Math.floor(maxAge)),
    ...(credentials ? { "Access-Control-Allow-Credentials": "true" } : {}),
    ...(variesOnOrigin ? { Vary: "Origin" } : {}),
  };

  return async (context, next) => {
    const { acaoConstant, isAllowed } = typeof policySource === "function" ? await policySource(context) : policySource;
    const origin = context.request.headers.get("Origin");

    if (context.method === "OPTIONS" && context.request.headers.get("Access-Control-Request-Method") != null) {
      if (origin != null && isAllowed(origin)) {
        return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": acaoConstant ?? origin, ...preflightHeaders } });
      }
      return new Response(null, { status: 204, headers: variesOnOrigin ? { Vary: "Origin" } : {} });
    }

    const res = await next();
    // A constant `*` goes to a request with no Origin too, or a cached copy of that answer blocks a later cross-origin read.
    const allowed = acaoConstant ?? (origin != null && isAllowed(origin) ? origin : undefined);

    // Rebuild rather than mutate: a downstream response's headers may be immutable.
    const headers = new Headers(res.headers);
    if (allowed !== undefined) {
      headers.set("Access-Control-Allow-Origin", allowed);
      if (credentials) headers.set("Access-Control-Allow-Credentials", "true");
      if (exposeHeaderValue !== undefined) headers.set("Access-Control-Expose-Headers", exposeHeaderValue);
    }
    if (variesOnOrigin) appendVary(headers, "Origin");
    return rebuildResponse(res, headers);
  };
}
