import type { SerializedError } from "./types";

// `type` and `detail`, not `name` and `message`, so an app's `also` cannot mask them (STRUCTURED_LOGGING.md §2e).
/** Converts any thrown value into a JSON-safe `{ type, detail, stack? }` object, never throwing. @public */
export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    return { type: err.name || "Error", detail: err.message, ...(err.stack ? { stack: err.stack } : {}) };
  }
  try {
    return { type: typeof err, detail: String(err) };
  } catch {
    return { type: typeof err, detail: "[unserializable thrown value]" };
  }
}
