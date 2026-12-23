import { isUrlKey, logSafeUrl, logSafeUrlString, narrowUrlItems } from "./log-value";
import type { LogKeyVerdict } from "./types";

const CIRCULAR_MARKER = "[circular]";

/** Replaces a redacted value; a fixed literal, never derived from the value. @public */
export const LOG_REDACTED = "[redacted]";

/** The sole field of a record whose `data` could not be redacted and was withheld. @public */
export const LOG_REDACTION_FAILED = "redactionFailed";

/** Deep-clones `value` into a JSON-stable shape, marking cycles, applying `decide` to every own key it meets. @internal */
export function cloneLogValue(value: unknown, decide: (key: string) => LogKeyVerdict): unknown {
  const openPath = new WeakSet<object>();

  function walk(input: unknown): unknown {
    if (typeof input === "bigint") return input.toString();
    if (input === null || typeof input !== "object") return input;
    // An invalid Date has no representable instant, and `toISOString` would throw on the log path.
    if (input instanceof Date) return Number.isNaN(input.getTime()) ? null : input.toISOString();
    // Ahead of the `toJSON` consult: `URL.prototype.toJSON` returns the full href, query string included.
    if (input instanceof URL) return logSafeUrl(input);
    if (openPath.has(input)) return CIRCULAR_MARKER;

    openPath.add(input);
    try {
      const toJson = (input as { toJSON?: () => unknown }).toJSON;
      if (typeof toJson === "function") return walk(toJson.call(input));
      if (Array.isArray(input)) return input.map((item) => walk(item));
      if (input instanceof Map) return { type: "Map", entries: [...input].flatMap(entry) };
      if (input instanceof Set) return { type: "Set", values: [...input].map((item) => walk(item)) };
      return Object.fromEntries(
        Object.entries(input as Record<string, unknown>).flatMap(([key, val]) => {
          const verdict = decide(key);
          if (verdict === "remove") return [];
          return [[key, verdict === "mask" ? LOG_REDACTED : field(key, val)]];
        }),
      );
    } finally {
      openPath.delete(input);
    }
  }

  function entry([key, val]: [unknown, unknown]): unknown[][] {
    if (typeof key !== "string") return [[walk(key), walk(val)]];
    const verdict = decide(key);
    if (verdict === "remove") return [];
    return [[key, verdict === "mask" ? LOG_REDACTED : field(key, val)]];
  }

  function field(key: string, input: unknown): unknown {
    const walked = walk(input);
    if (Array.isArray(walked) && isUrlKey(key)) return narrowUrlItems(walked);
    return typeof walked === "string" ? logSafeUrlString(key, walked) : walked;
  }

  return walk(value);
}
