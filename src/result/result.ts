import type { Result } from "./types";

const UNCONVERTIBLE_MESSAGE = "a thrown value with no string form";

/** Converts any thrown value to an `Error` instance. @public */
export function convertToError(thrown: unknown): Error {
  if (thrown instanceof Error) return thrown;
  try {
    return new Error(String(thrown));
  } catch {
    return new Error(UNCONVERTIBLE_MESSAGE, { cause: thrown });
  }
}

/** Constructs a successful `Result`; call with no argument for a `Result<void>`. @public */
export function ok(): Result<void, never>;
export function ok<T>(data: T): Result<T, never>;
export function ok<T>(data?: T): Result<T, never> {
  return { ok: true, data: data as T };
}

/** Constructs a failed `Result` carrying `error` in the failure channel. @public */
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

/** Runs a function or awaits a promise, capturing a thrown value as a failed `Result`. @public */
function captureResult(fn: () => never): Result<never, Error>;
function captureResult<T>(fn: () => Promise<T>): Promise<Result<T, Error>>;
function captureResult<T>(promise: Promise<T>): Promise<Result<T, Error>>;
function captureResult<T>(fn: () => T): Result<T, Error>;
function captureResult<T>(arg: (() => T | Promise<T>) | Promise<T>): Result<T, Error> | Promise<Result<T, Error>> {
  if (typeof arg === "function") {
    let val: T | Promise<T>;
    try {
      val = (arg as () => T | Promise<T>)();
    } catch (thrown) {
      return { ok: false, error: convertToError(thrown) };
    }
    if (val instanceof Promise) {
      return val.then(
        (data) => ({ ok: true as const, data }),
        (thrown) => ({ ok: false as const, error: convertToError(thrown) }),
      );
    }
    return { ok: true, data: val };
  }
  return (arg as Promise<T>).then(
    (data) => ({ ok: true as const, data }),
    (thrown) => ({ ok: false as const, error: convertToError(thrown) }),
  );
}

export { captureResult };
