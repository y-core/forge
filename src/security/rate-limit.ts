import type { Middleware } from "@remix-run/fetch-router";

import { admitsAbsentLimiter } from "#relax/rate-limit";

import { createContextVar } from "../context/accessor";
import { matchedRoutePattern } from "../context/route-pattern";
import type { AppContext } from "../context/types";
import { getAppContext } from "../context/types";
import { createRefusalAnswer } from "./refusal";
import { cfHeadersTrustedCtx } from "./request-id";
import type { RateLimit, RateLimitCheck, RateLimitOptions, RateLimitTable, RelaxAbsentLimiter } from "./types";

/** The rate-limit windows the chain declared, published for every limit on the request to check its binding name against. @internal */
export const rateLimitsCtx = createContextVar<RateLimitTable>("rateLimits");

function deriveDefaultKey(c: AppContext<object>): string {
  if (cfHeadersTrustedCtx.getOptional(c) !== true) {
    throw new Error(
      "createRateLimiter: refusing to key by CF-Connecting-IP, since no chain declared trust in Cloudflare headers. " +
        "Set `trustCfHeaders: true` on `applyMiddlewareChain` when running behind Cloudflare, or pass a `key` option for non-Cloudflare deployments.",
    );
  }
  const ip = c.request.headers.get("CF-Connecting-IP");
  if (!ip) throw new Error("createRateLimiter: CF-Connecting-IP header is absent and no custom key function was provided.");
  return ip.includes(":") ? deriveIpv6Key(ip) : ip;
}

const HEXTET = /^[0-9a-f]{1,4}$/i;
const DECIMAL_OCTET = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function deriveIpv6Key(ip: string): string {
  const hextets = parseIpv6(ip);
  if (hextets === undefined) {
    throw new Error(
      "createRateLimiter: CF-Connecting-IP holds a colon but is not a well-formed IPv6 address, so no rate-limit key can be derived.",
    );
  }
  const isIpv4Mapped = hextets.slice(0, 5).every((hextet) => hextet === 0) && hextets[5] === 0xffff;
  if (isIpv4Mapped) {
    return hextets
      .slice(6)
      .flatMap((hextet) => [hextet >> 8, hextet & 0xff])
      .join(".");
  }
  return `${hextets
    .slice(0, 4)
    .map((hextet) => hextet.toString(16))
    .join(":")}::/64`;
}

function parseIpv6(address: string): number[] | undefined {
  const hexOnly = rewriteTrailingIpv4AsHex(address);
  if (hexOnly === undefined) return undefined;
  const halves = hexOnly.split("::").map((half) => (half === "" ? [] : half.split(":")));
  const [head = [], tail] = halves;
  if (halves.length > 2 || (tail !== undefined && head.length + tail.length > 7)) return undefined;
  const groups = tail === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((group) => HEXTET.test(group))) return undefined;
  return groups.map((group) => Number.parseInt(group, 16));
}

function rewriteTrailingIpv4AsHex(address: string): string | undefined {
  const lastColon = address.lastIndexOf(":");
  const dotted = address.slice(lastColon + 1);
  if (!dotted.includes(".")) return address;
  const octets = dotted.split(".");
  if (octets.length !== 4 || !octets.every((octet) => DECIMAL_OCTET.test(octet))) return undefined;
  const [a = 0, b = 0, c = 0, d = 0] = octets.map(Number);
  return `${address.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

/** Middleware enforcing a Cloudflare rate-limit binding, refusing 429 past the limit and 503 when the binding is absent unless a development build admits its absence. @public */
export function createRateLimiter<Bindings = Record<string, unknown>>(options: RateLimitOptions<Bindings>): Middleware {
  return limitRequests(options, admitsAbsentLimiter);
}

/** A `keySuffix` that keys per route rather than per URL: the matched pattern source, or one constant for every request no route matches. @public */
export function deriveRouteKeySuffix<Bindings>(c: AppContext<Bindings>): string {
  return matchedRoutePattern.getOptional(c) ?? "<unmatched>";
}

/** `createRateLimiter` as a route's guard-step check rather than a middleware. @internal */
export function createRateLimitCheck<Bindings = Record<string, unknown>>(options: RateLimitOptions<Bindings>): RateLimitCheck {
  return createLimitCheck(options, admitsAbsentLimiter);
}

/** `createRateLimiter` with the absent-binding relaxation passed in. @internal */
export function limitRequests<Bindings = Record<string, unknown>>(
  options: RateLimitOptions<Bindings>,
  admitsAbsent: RelaxAbsentLimiter,
): Middleware {
  const check = createLimitCheck(options, admitsAbsent);
  return async (context, next) => (await check(context)) ?? next();
}

function createLimitCheck<Bindings>(options: RateLimitOptions<Bindings>, admitsAbsent: RelaxAbsentLimiter): RateLimitCheck {
  const { binding: name } = options;
  const counted = options.methods === undefined ? null : new Set(options.methods.map((method) => method.toUpperCase()));
  if (counted?.has("HEAD")) {
    throw new Error(
      "createRateLimiter: `methods` cannot list HEAD, since a HEAD request reaches the chain as GET. List `GET`, which already counts HEAD requests.",
    );
  }
  const trustedIpKey = deriveDefaultKey as (c: AppContext<Bindings>) => string;
  const { keySuffix } = options;
  if (keySuffix && options.key) {
    throw new Error(
      "createRateLimiter: `key` and `keySuffix` are exclusive. Pass `keySuffix` to extend the client-IP key, or `key` to replace it.",
    );
  }
  const key: (c: AppContext<Bindings>) => string = options.key ?? (keySuffix ? (c) => `${trustedIpKey(c)}:${keySuffix(c)}` : trustedIpKey);
  const refuse = createRefusalAnswer<Bindings>(options.onRefuse);

  return async (context) => {
    const table = rateLimitsCtx.getOptional(context);
    if (table !== undefined && !Object.hasOwn(table, name)) {
      throw new Error(
        `createRateLimiter: the binding "${name}" is not in the chain's \`rateLimits\` — declare it in wrangler.jsonc's \`ratelimits\` and regenerate RATELIMITS, or correct the name.`,
      );
    }
    if (counted !== null && !counted.has(context.method)) return undefined;
    const c = getAppContext<Bindings>(context);
    const binding = (c.env as Record<string, RateLimit | undefined>)[name];
    if (!binding) {
      if (admitsAbsent()) return undefined;
      return refuse(context, { guard: "rate-limit", status: 503, reason: "binding-absent" });
    }
    let resolvedKey: string;
    try {
      resolvedKey = key(c);
    } catch (error) {
      return refuse(context, { guard: "rate-limit", status: 503, reason: "key-failed" }, error);
    }
    let outcome: { success: boolean };
    try {
      outcome = await binding.limit({ key: resolvedKey });
    } catch (error) {
      return refuse(context, { guard: "rate-limit", status: 503, reason: "binding-failed" }, error);
    }
    if (!outcome.success) {
      const period = table?.[name]?.period;
      return refuse(context, { guard: "rate-limit", status: 429, ...(period === undefined ? {} : { retryAfter: period }) });
    }
    return undefined;
  };
}
