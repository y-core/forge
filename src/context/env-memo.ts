import type { RequestContext } from "@remix-run/fetch-router";

import { EnvKey } from "./types";

/** Caches a pending promise under `key`, evicting it on rejection so the next caller retries. @internal */
export function cachePendingUntilRejected<K, T>(
  cache: { get(key: K): Promise<T> | undefined; set(key: K, value: Promise<T>): unknown; delete(key: K): boolean },
  key: K,
  pending: Promise<T>,
): Promise<T> {
  cache.set(key, pending);
  pending.catch(() => {
    if (cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

/** Computes `compute(env)` once per `env` object, retrying after a rejection; it sees no request, so none can leak into the cache. @public */
export function memoizePerEnv<Bindings, T>(
  compute: (env: Bindings) => T | Promise<T>,
  // oxlint-disable-next-line typescript/no-explicit-any -- bindings vary per consumer
): (c: RequestContext<any, any>) => Promise<T> {
  const cache = new WeakMap<object, Promise<T>>();
  return async (c) => {
    const env = c.get(EnvKey) as Bindings;
    if (!env || typeof env !== "object") return compute(env);
    const held = cache.get(env);
    if (held) return held;
    return cachePendingUntilRejected(
      cache,
      env,
      Promise.resolve().then(() => compute(env)),
    );
  };
}
