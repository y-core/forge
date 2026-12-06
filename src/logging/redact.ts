import { cloneLogValue } from "./log-clone";
import { logKeySegments, normalizeLogKey } from "./log-key";
import type { LogKeyMatcher, LogKeyVerdict, LogRedactionOptions, LogRedactionPolicy } from "./types";

/** The stems that carry a `BOUNDARIES.md` §4a field class; an application's own field names are its `also`. */
const BUILT_IN_STEMS: readonly string[] = [
  "email",
  "displayname",
  "username",
  "firstname",
  "lastname",
  "givenname",
  "familyname",
  "fullname",
  "nickname",
  "password",
  "passwd",
  "passphrase",
  "passcode",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "privatekey",
  "credential",
  "signature",
  "hmac",
  "otp",
  "body",
  "payload",
  "formdata",
  "authorization",
  "bearer",
  "cookie",
  "session",
  "sessid",
  "csrf",
  "recoverycode",
  "assertion",
  "clientdatajson",
  "sid",
  "jwt",
  "ip",
  "pin",
  "mac",
  "sig",
  "auth",
  "ipv",
];

const ESCAPE = /[.*+?^${}()|[\]\\]/g;
const WORD = /^[\p{L}\p{N}]+$/u;
const SEGMENT_STEMS = new Set(["auth", "key"]);
// `otp` is a substring stem: a passcode under `smsotp` or `otpcode` outranks the `footprint` it also masks.
const SUBSTRING_STEMS = new Set(["otp"]);

interface Stem {
  readonly normalized: string;
  readonly bySegment: boolean;
}

// Only a stem whose raw spelling is one segment equal to the whole stem takes the segment pass; `x-id`,
// `dOB` or `a-a` takes the substring pass, which still masks the key spelled as the stem.
function bySegment(raw: string, normalized: string): boolean {
  if (!WORD.test(normalized) || SUBSTRING_STEMS.has(normalized)) return false;
  const segments = logKeySegments(raw);
  if (segments.length !== 1 || segments[0] !== normalized) return false;
  return normalized.length <= 3 || SEGMENT_STEMS.has(normalized);
}

// Normalized before the empty test, not after: `"-"` and `"_"` normalize to nothing, and an empty
// alternative matches every key — silently disabling the pass from `allow`.
/** The stems that can match something, each classified for the segment or the substring pass. */
function usableStems(stems: readonly string[]): Stem[] {
  return stems
    .map((raw) => ({ raw, normalized: normalizeLogKey(raw) }))
    .filter(({ normalized }) => normalized !== "")
    .map(({ raw, normalized }) => ({ normalized, bySegment: bySegment(raw, normalized) }));
}

/** Escaped, so a consumer's `a.b` must not match `axb`. */
function alternation(stems: readonly string[]): RegExp | null {
  if (stems.length === 0) return null;
  return new RegExp(stems.map((stem) => stem.replace(ESCAPE, "\\$&")).join("|"));
}

function matcher(stems: readonly Stem[]): LogKeyMatcher {
  return {
    substring: alternation(stems.filter((stem) => !stem.bySegment).map((stem) => stem.normalized)),
    segments: new Set(stems.filter((stem) => stem.bySegment).map((stem) => stem.normalized)),
  };
}

function matches(keyMatcher: LogKeyMatcher, normalized: string, segments: readonly string[]): boolean {
  if (keyMatcher.substring?.test(normalized) === true) return true;
  return segments.some((segment) => keyMatcher.segments.has(segment) || (segment.endsWith("s") && keyMatcher.segments.has(segment.slice(0, -1))));
}

/** Compiles a redaction policy; the matchers are built once here, never per record. @public */
export function defineLogRedaction(options?: LogRedactionOptions): LogRedactionPolicy {
  const allow = usableStems(options?.allow ?? []);
  return {
    mode: options?.mode ?? "mask",
    deny: matcher(usableStems([...BUILT_IN_STEMS, ...(options?.also ?? [])])),
    allow: allow.length > 0 ? matcher(allow) : null,
  };
}

/** The policy applied when `redact` is omitted: `"mask"`, the built-in stems, nothing allowed back. @public */
export const DEFAULT_LOG_REDACTION: LogRedactionPolicy = defineLogRedaction();

/** `allow` is consulted first, so it wins over both the built-in set and a consumer's own `also`. */
function verdict(key: string, policy: LogRedactionPolicy): LogKeyVerdict {
  const normalized = normalizeLogKey(key);
  const segments = logKeySegments(key);
  if (policy.allow !== null && matches(policy.allow, normalized, segments)) return "keep";
  return matches(policy.deny, normalized, segments) ? policy.mode : "keep";
}

/** Applies `policy` to a record's `data`, returning a fresh JSON-stable clone. @internal */
export function applyLogRedaction(data: Record<string, unknown>, policy: LogRedactionPolicy): Record<string, unknown> {
  return cloneLogValue(data, (key) => verdict(key, policy)) as Record<string, unknown>;
}
