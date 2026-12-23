import type { Middleware } from "@remix-run/fetch-router";

import type { KeyRing, KeyRingResolver } from "../crypto/keyring/types";
import type { CookieAttributes } from "../http/types";

declare const kSessionMiddleware: unique symbol;

/** A middleware that puts the visitor's `Session` on `sessionCtx`, as `createAnonymousSession` and `createSessionMiddleware` return it; the chain's `session` slot takes nothing else. @public */
export type SessionMiddleware = Middleware & {
  /** The session cookie's `maxAge` in seconds, or `undefined` where it sets none. */
  readonly maxAge: number | undefined;
  readonly [kSessionMiddleware]: true;
};

/** Options for `createSessionMiddleware`. @public */
export interface SessionCookieOptions {
  /** Re-issues the cookie on every request that carries one, pushing changed attributes to clients holding a valid session; makes every such response uncacheable. */
  reissue?: boolean;
  /** Overrides the cookie's own `rotating`: on, an unchanged session whose cookie the active key did not sign is re-issued; off, a retired signature is left in place. */
  rotating?: boolean;
}

interface AnonymousSessionShared<Bindings> extends SessionCookieOptions {
  cookieName?: string;
  /** Resolves the key ring that signs the cookie from the request env; its active key signs and every key on it verifies. */
  ring: KeyRingResolver<Bindings>;
  /** Cookie lifetime in seconds, enforced by the signature as well as announced by `Max-Age`; also the default KV TTL when `ttlSeconds` is not set. */
  maxAge?: number;
}

/** One branch per storage mode, so the KV-only `prefix` and `ttlSeconds` are refused under cookie storage. @public */
export type AnonymousSessionOptions<Bindings = Record<string, unknown>> =
  | (AnonymousSessionShared<Bindings> &
      KVSessionStorageOptions & {
        /** Resolves the KV binding that holds the session data from the request env. */
        kv: (env: Bindings) => SessionKVBinding;
        storage?: never;
      })
  | (AnonymousSessionShared<Bindings> & {
      /** Serializes all session data into the cookie itself, accepting that it rides on every request and cannot be revoked before its expiry. */
      storage: "cookie";
      kv?: never;
      prefix?: never;
      ttlSeconds?: never;
    });

/** Minimal structural KV surface the session store needs; any Workers `KVNamespace` satisfies it. @public */
export interface SessionKVBinding {
  get(key: string, options: { type: "text" }): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/** @public */
export interface KVSessionStorageOptions {
  /** KV key prefix; the stored key is `${prefix}:${session.id}`. */
  prefix?: string;
  /** KV expiration TTL in seconds, refreshed (sliding) on every save. */
  ttlSeconds?: number;
}

/** Per-call `Set-Cookie` attributes a signed cookie takes, minus the attributes it fixes itself. @public */
export type SignedCookieAttributes = Omit<CookieAttributes, "httpOnly" | "sameSite" | "secure">;

/** A cookie whose value is HMAC-signed, verified on the way in under the key its key id names. @public */
export interface SignedCookie {
  readonly name: string;
  /** Reads this cookie's verified value out of a `Cookie` header, answering `null` when it is absent or malformed; rejects on a ring `importKeyRing` did not build. */
  parse(header: string | null): Promise<string | null>;
  /** Builds the `Set-Cookie` header value, merging `attributes` over the construction-time defaults. */
  serialize(value: string, attributes?: SignedCookieAttributes): Promise<string>;
  /** True when the ring holds more than one key. */
  readonly rotating: boolean;
  /** The construction-time `maxAge` in whole seconds, or `undefined` where none was given. */
  readonly maxAge: number | undefined;
  /** Reads this cookie off a `Cookie` header, answering `null` where it is absent — which `parse` cannot tell apart from a value that failed to verify. */
  read(header: string | null): Promise<SignedCookieReading | null>;
}

/** What a `Cookie` header carried for a signed cookie, once the signature has been checked. @public */
export interface SignedCookieReading {
  /** The payload `parse` would answer, or `null` where the value was tampered with, has passed its embedded expiry, or was signed by a key the ring no longer holds. */
  readonly value: string | null;
  /** Whether the ring's active key signed this value; false is what a rotation has left to finish. */
  readonly current: boolean;
}

interface SignedCookieShared extends Omit<CookieAttributes, "expires" | "httpOnly" | "maxAge" | "path" | "sameSite" | "secure"> {
  /** The active key signs and every key on the ring verifies; an `importKeyRing` ring only. */
  ring: KeyRing;
  /** `/` when absent or `undefined`. */
  path?: string | undefined;
  /** `Lax` when absent or `undefined`. */
  sameSite?: "Strict" | "Lax" | undefined;
}

/** Options for `createSignedCookie`, minus the flags it fixes itself. @public */
export type SignedCookieOptions =
  | (SignedCookieShared & { maxAge: number; expires?: never; lifetime?: never })
  | (SignedCookieShared & { expires: Date; maxAge?: never; lifetime?: never })
  | (SignedCookieShared & { lifetime: number; maxAge?: never; expires?: never });
