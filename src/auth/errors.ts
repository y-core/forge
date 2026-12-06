import type { AuthStoreErrorCode } from "./types";

/** The one I/O failure an auth store reports, carried in a `Result`'s error channel. @public */
export class AuthStoreError extends Error {
  readonly code: AuthStoreErrorCode;
  readonly operation: string;
  readonly constraint?: string | undefined;

  constructor(code: AuthStoreErrorCode, operation: string, options?: { constraint?: string | undefined; cause?: unknown }) {
    super(`auth store ${code} during "${operation}"`, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AuthStoreError";
    this.code = code;
    this.operation = operation;
    this.constraint = options?.constraint;
  }
}

// A provider's message routinely echoes the recipient address, and a stack can carry it too, so a failure
// from a consumer-supplied notifier or store is logged by its kind alone.
/** Reduces any thrown or returned failure to `{ type }` — its constructor name, or `typeof` for a non-`Error` — never throwing. @internal */
export function summarizeAuthFailure(error: unknown): { type: string } {
  if (!(error instanceof Error)) return { type: typeof error };
  try {
    const name: unknown = error.constructor?.name;
    return { type: typeof name === "string" && name.length > 0 ? name : "Error" };
  } catch {
    return { type: "Error" };
  }
}
