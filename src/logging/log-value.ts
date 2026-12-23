import { logKeySegments } from "./log-key";

const URL_KEY_SEGMENTS = new Set(["url", "uri", "href", "link", "location", "referer", "referrer", "returnto"]);

// `.invalid` is reserved (RFC 2606), so no real reference resolves to this host.
const RELATIVE_BASE = "http://log.invalid";
const RELATIVE_BASE_HOST = "log.invalid";

/** Whether `key` names a URL: a segment is a URL segment, or one plus a trailing `s`, or it says `returnTo`. @internal */
export function isUrlKey(key: string): boolean {
  const segments = logKeySegments(key);
  if (segments.some((segment, index) => segment === "return" && segments[index + 1] === "to")) return true;
  return segments.some((segment) => URL_KEY_SEGMENTS.has(segment) || (segment.endsWith("s") && URL_KEY_SEGMENTS.has(segment.slice(0, -1))));
}

/** Renders `url` as its origin and path, dropping the query and fragment. @internal */
export function logSafeUrl(url: URL): string {
  return `${url.origin === "null" ? url.protocol : url.origin}${url.pathname}`;
}

function cutUnparsed(value: string): string {
  return (value.split(/[?#]/, 1)[0] ?? "").replace(/^([^/\\]*[/\\]{2})[^/\\]*@/, "$1");
}

function hasDroppableParts(url: URL): boolean {
  return url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "";
}

function narrowRelative(value: string): string {
  if (!URL.canParse(value, RELATIVE_BASE)) return cutUnparsed(value);
  const url = new URL(value, RELATIVE_BASE);
  if (!hasDroppableParts(url)) return value;
  return url.host === RELATIVE_BASE_HOST ? url.pathname : `//${url.host}${url.pathname}`;
}

function isRelativeReference(value: string): boolean {
  // The URL parser skips leading C0 controls and spaces (every char up to U+0020), and reads `\` as `/` under a special scheme.
  for (const char of value) if (char > " ") return char === "/" || char === "\\";
  return false;
}

function narrowUrlString(value: string): string {
  if (isRelativeReference(value)) return narrowRelative(value);
  if (!URL.canParse(value)) return cutUnparsed(value);
  const url = new URL(value);
  return hasDroppableParts(url) ? logSafeUrl(url) : value;
}

/** `value` with its URL's droppable parts removed when `key` names a URL, cut at its first `?` or `#` and freed of any userinfo where it does not parse as one; `value` unchanged under any other key. @internal */
export function logSafeUrlString(key: string, value: string): string {
  return isUrlKey(key) ? narrowUrlString(value) : value;
}

/** Narrows each string or `URL` in an array held under a URL key, nested arrays included. @internal */
export function narrowUrlItems(items: readonly unknown[]): unknown[] {
  return items.map((item) => {
    if (typeof item === "string") return narrowUrlString(item);
    if (item instanceof URL) return logSafeUrl(item);
    return Array.isArray(item) ? narrowUrlItems(item) : item;
  });
}

function resolveToJson(item: unknown, index: number): unknown {
  // `JSON.stringify` calls an item's `toJSON` only after the replacer has seen the array, under its index key.
  const toJson = item instanceof URL ? undefined : (item as { toJSON?: (key: string) => unknown } | null | undefined)?.toJSON;
  const resolved = typeof toJson === "function" ? toJson.call(item, String(index)) : item;
  return Array.isArray(resolved) ? resolved.map(resolveToJson) : resolved;
}

/** `JSON.stringify` replacer that narrows every `URL` through `logSafeUrl` and renders a BigInt, which `JSON.stringify` refuses, as its digits. @internal */
export function logReplacer(this: unknown, key: string, value: unknown): unknown {
  // The replacer's `value` has already been through `toJSON`, so only the holder still tells a URL from a string.
  const held = (this as Record<string, unknown> | undefined)?.[key];
  if (held instanceof URL) return logSafeUrl(held);
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value) && isUrlKey(key)) return narrowUrlItems(value.map(resolveToJson));
  return typeof value === "string" ? logSafeUrlString(key, value) : value;
}
