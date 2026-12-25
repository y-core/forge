import { createVouchedCheck, v } from "../validation/mod";
import type { BaseUrlConfig, DeriveAllowedOriginsOptions, ParsedUrl } from "./types";

/** The loopback exception every https requirement here states. @internal */
export const LOOPBACK_ALLOWANCE = "http://localhost and http://127.0.0.1 are allowed for local development";

/** What a browser sends as `Origin` for a sandboxed iframe, a `data:` document or a local file. @internal */
export const OPAQUE_ORIGIN = "null";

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

const HTTP_SCHEME = /^https?:/i;
// No page is served from `ws:`, `wss:`, `ftp:` or `file:`, so no browser sends one: a WebSocket handshake carries its page's http(s) origin.
const NON_HTTP_ORIGIN = /^(?!(?:wss?|ftp|file):)[a-z][a-z0-9+.-]*:\/\/[^\s/\\?#@]+$/;

function isSerializedOrigin(entry: string): boolean {
  // `URL.origin` answers "null" for a scheme such as `chrome-extension:`, so only an http(s) entry is compared with its own.
  return HTTP_SCHEME.test(entry) ? URL.canParse(entry) && new URL(entry).origin === entry : NON_HTTP_ORIGIN.test(entry);
}

function isOriginPattern(entry: string): boolean {
  // A port takes only a digit. A host label takes a letter, but a host of numbers is an IPv4 address, whose octets take a digit.
  const ported = entry.replace(/:[\d*]+$/, (port) => port.replaceAll("*", "1"));
  return entry === "*" || ["a", "1"].some((standIn) => isSerializedOrigin(ported.replaceAll("*", standIn)));
}

function quoteWithoutUserinfo(entry: string): string {
  // The message reaches a log record when a resolver's list is refused on a request, so a credential in an entry stays out of it.
  return JSON.stringify(entry.replace(/^(\s*(?:https?:[/\\]*|[a-z][a-z0-9+.-]*:[/\\]+))?.*@/is, "$1***@"));
}

function describeOriginFix(entry: string): string {
  const page = entry.replace(/^ws(?=s?:)/i, "http");
  const origin = URL.canParse(page) ? new URL(page).origin : OPAQUE_ORIGIN;
  return isSerializedOrigin(origin)
    ? `write ${JSON.stringify(origin)}`
    : 'write scheme://host, with a port only when it is not the default and no path, userinfo or whitespace, as in "https://app.example.com"';
}

/** Throws unless every entry of an allowlist is an origin as a browser serializes it, or with `wildcards` a pattern of one; an empty list passes. @internal */
export function assertOrigins(
  operation: string,
  option: string,
  origins: readonly string[],
  { wildcards = false }: { wildcards?: boolean } = {},
): void {
  for (const entry of origins) {
    const subject = `${operation}: ${option} entry ${quoteWithoutUserinfo(entry)}`;
    if (entry === OPAQUE_ORIGIN) {
      throw new Error(
        `${subject} would admit every sandboxed iframe and local file, since each sends \`Origin: null\` — remove it, and list the origin the caller is served from.`,
      );
    }
    const isPattern = entry.includes("*");
    if (isPattern && !wildcards) {
      throw new Error(`${subject} is a wildcard, which only createCors reads, so it would match no request — list each origin in full.`);
    }
    if (!(isPattern ? isOriginPattern(entry) : isSerializedOrigin(entry))) {
      throw new Error(`${subject} is not an origin as a browser sends it, so it would match no request — ${describeOriginFix(entry)}.`);
    }
  }
}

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
