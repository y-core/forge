import type { Middleware } from "@remix-run/fetch-router";

import { getAppContext } from "../context/types";
import { assertUnwrappedKeyRing } from "../crypto/keyring/resolver";
import { createSignedCookie } from "./cookie";
import { createCookieSessionStorage } from "./cookie-storage";
import { assertKVSessionTtl, createKVSessionStorage } from "./kv-storage";
import { brandSessionMiddleware, createSessionMiddleware } from "./session";
import type { AnonymousSessionOptions, SessionMiddleware } from "./types";

/** How long an anonymous session cookie lives by default, in seconds: 180 days. @public */
export const ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT = 60 * 60 * 24 * 180;

/** Anonymous per-visitor session middleware over a signed id cookie, with data in KV or in the cookie. @public */
export function createAnonymousSession<Bindings = Record<string, unknown>>(options: AnonymousSessionOptions<Bindings>): SessionMiddleware {
  assertUnwrappedKeyRing("createAnonymousSession", options.ring);
  const cookieName = options.cookieName ?? "__Host-session";
  const maxAge = options.maxAge ?? ANONYMOUS_SESSION_MAX_AGE_SECONDS_DEFAULT;
  // An empty name is the one path to `SetCookie.toString()` returning `""`, i.e. an empty header.
  if (cookieName === "") {
    throw new Error("createAnonymousSession: cookieName must not be empty");
  }
  // Cookie storage is a stated choice, never what omitting `kv` falls back to: its session data rides
  // on every request and cannot be revoked before the cookie expires, which nobody opts into silently.
  if (options.kv === undefined && options.storage === undefined) {
    throw new Error('createAnonymousSession: pass `kv` to hold session data server-side, or `storage: "cookie"` to serialize it into the cookie');
  }
  if (options.kv !== undefined && options.storage !== undefined) {
    throw new Error('createAnonymousSession: pass either `kv` or `storage: "cookie"`, not both');
  }
  if (options.storage === "cookie" && (options.prefix !== undefined || options.ttlSeconds !== undefined)) {
    throw new Error(
      'createAnonymousSession: `prefix` and `ttlSeconds` configure KV storage, and `storage: "cookie"` would ignore them — drop them, or pass `kv` instead of `storage`',
    );
  }
  const ttlSeconds = options.ttlSeconds ?? maxAge;
  if (options.kv !== undefined)
    assertKVSessionTtl({ operation: "createAnonymousSession", knob: options.ttlSeconds === undefined ? "maxAge" : "ttlSeconds", ttlSeconds });
  if (!Number.isFinite(maxAge)) throw new Error(`createAnonymousSession: maxAge is ${maxAge}, which is not a finite number.`);
  if (maxAge < 1)
    throw new Error(
      `createAnonymousSession: maxAge is ${maxAge}, below the 1-second floor — a cookie signed under it would expire as it is minted.`,
    );
  // Keyed on `env` identity, never on `(cookieName, secure, ring)`: the cached middleware closes
  // over one tenant's KV namespace, so a value-keyed cache would serve tenant A's sessions to B.
  const cache = new WeakMap<object, Middleware>();

  return brandSessionMiddleware(async (context, next) => {
    const c = getAppContext<Bindings>(context);
    const envObj: unknown = c.env;
    const cacheKey = envObj !== null && typeof envObj === "object" ? (envObj as object) : null;

    const hit = cacheKey ? cache.get(cacheKey) : undefined;
    if (hit) return hit(context, next);

    const env = c.env;
    const ring = await options.ring(env);
    const cookie = createSignedCookie(cookieName, { ring, sameSite: "Lax", maxAge });
    const storage = options.kv
      ? createKVSessionStorage(options.kv(env), { ...(options.prefix !== undefined ? { prefix: options.prefix } : {}), ttlSeconds })
      : createCookieSessionStorage();
    const mw = createSessionMiddleware(storage, cookie, options);
    // No env to key on: build per request rather than share one instance across unrelated envs.
    if (cacheKey) cache.set(cacheKey, mw);
    return mw(context, next);
  }, Math.floor(maxAge));
}
