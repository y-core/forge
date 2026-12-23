import { createVouchedCheck, v } from "../validation/mod";
import type { BaseUrlConfig, DeriveAllowedOriginsOptions, ParsedUrl } from "./types";

/** The loopback exception every https requirement here states. @internal */
export const LOOPBACK_ALLOWANCE = "http://localhost and http://127.0.0.1 are allowed for local development";

/** Valibot schema transforming an https URL string (or an http loopback URL) into a `BaseUrlConfig`; the origin set it feeds: SECURITY_HARDENING.md §3f. @public */
export const BaseUrlConfigSchema = v.pipe(
  v.string(),
  v.url(),
  createVouchedCheck((urlStr: string) => {
    try {
      return isHttpsOrLoopback(new URL(urlStr));
    } catch {
      return false;
    }
  }, `must use https: (${LOOPBACK_ALLOWANCE})`),
  v.transform((urlStr): BaseUrlConfig => {
    const parsed = parseUrl(urlStr);
    return { ...parsed, allowedOrigins: deriveAllowedOrigins(parsed) };
  }),
);

/** Derives the allowed origins for a parsed URL, optionally adding the www-prefixed variant. @public */
export function deriveAllowedOrigins(parsed: ParsedUrl, options: DeriveAllowedOriginsOptions = {}): string[] {
  const origins: string[] = [];
  const add = (origin: string): void => {
    if (!origins.includes(origin)) origins.push(origin);
  };
  add(parsed.origin);
  if (options.includeWww && !parsed.hostname.startsWith("www.")) {
    add(parsed.origin.replace("://", "://www."));
  }
  return origins;
}

/** Whether `url` is https, or http on a loopback host. @internal */
export function isHttpsOrLoopback(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));
}

// `URL` also keeps `;`, `,`, `$` and quotes in a host, and in a CSP the first two start a new directive or policy.
const SERIALIZED_HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/;

/** Whether `source` is a serialized https origin whose host is letters, digits, `.`, `-` and `_` or a bracketed IPv6 address, with no wildcard, path or trailing slash. @internal */
export function isSerializedHttpsOrigin(source: string): boolean {
  if (source.includes("*") || !URL.canParse(source)) return false;
  const url = new URL(source);
  return url.protocol === "https:" && url.origin === source && SERIALIZED_HOST.test(url.hostname);
}

/** Parses a URL string into its origin, hostname and protocol; throws on invalid input. @public */
export function parseUrl(input: string): ParsedUrl {
  const url = new URL(input);
  return { origin: url.origin, hostname: url.hostname, protocol: url.protocol };
}
