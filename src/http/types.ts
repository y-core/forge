import type { Result } from "../result/types";

/** `Set-Cookie` attributes, as defaults at construction or as a per-call override on `serialize`. @public */
export interface CookieAttributes {
  domain?: string;
  /** An override naming `expires` or `maxAge` replaces both defaults. */
  expires?: Date;
  httpOnly?: boolean;
  /** Seconds, rounded down to a whole number. */
  maxAge?: number;
  partitioned?: boolean;
  path?: string;
  sameSite?: "Strict" | "Lax" | "None";
  secure?: boolean;
}

/** A cookie whose value is carried verbatim, base64-encoded but unauthenticated. @public */
export interface UnsignedCookie {
  readonly name: string;
  /** Reads this cookie's value out of a `Cookie` header, answering `null` when it is absent or malformed; never throws. */
  parse(header: string | null): Promise<string | null>;
  /** Builds the `Set-Cookie` header value, merging `attributes` over the construction-time defaults. */
  serialize(value: string, attributes?: CookieAttributes): Promise<string>;
}

/** @public */
export interface UnsignedCookieOptions extends CookieAttributes {}

/** Every cookie attribute resolved to the one value a call settled on, `undefined` where neither side named it. @internal */
export type ResolvedAttributes = { [field in keyof Required<CookieAttributes>]: CookieAttributes[field] | undefined };

/** Options for `readRequestBody`. @public */
export interface RequestBodyOptions {
  /** The largest body read, in bytes: a whole number of at least 1. */
  maxBytes: number;
}

/** Why `readRequestBody` returned no bytes: the body passed the cap, or the client left before it had all arrived. @public */
export type RequestBodyFailure =
  | { readonly reason: "too-large"; readonly status: 413 }
  | { readonly reason: "lost"; readonly status: 499; readonly cause: unknown };

/** A body read chunk by chunk against a cap, answering `null` at its end; the caller cancels it after a refusal. @internal */
export interface BodyMeter {
  size(): number;
  read(): Promise<Result<Uint8Array | null, RequestBodyFailure>>;
  cancel(reason: unknown): Promise<void>;
}
