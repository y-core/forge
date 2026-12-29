import type { RequestContext } from "@remix-run/fetch-router";

import { settleWithin } from "./settle";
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

const COMPUTE_SETTLE_MS = 10_000;

interface HeldCompute<T> {
  readonly at: number;
  readonly pending: Promise<{ readonly value: T }>;
  settled?: { readonly value: T };
}

/** `memoizePerEnv` over a stated wait for a compute that another request started. @internal */
export function buildEnvMemo<Bindings, T>(
  compute: (env: Bindings) => T | Promise<T>,
  settleMs: number,
  // eslint-disable-next-line typescript/no-explicit-any -- bindings vary per consumer
): (c: RequestContext<any, any>) => Promise<T> {
  const cache = new WeakMap<object, HeldCompute<T>>();

  async function start(env: Bindings & object): Promise<T> {
    const pending = Promise.resolve()
      .then(() => compute(env))
      .then((value) => ({ value }));
    const entry: HeldCompute<T> = { at: Date.now(), pending };
    cache.set(env, entry);
    entry.settled = await pending;
    return entry.settled.value;
  }

  async function join(env: Bindings & object, entry: HeldCompute<T>, retried: boolean): Promise<T> {
    let rejected = false;
    // The request that started this compute may have ended, which workerd answers by rejecting it or leaving it unsettled for
    // good, so a reader waits only so long and replaces the entry itself.
    const joined = await settleWithin(entry.pending, Math.max(1, entry.at + settleMs - Date.now())).catch((error: unknown) => {
      if (retried) throw error;
      rejected = true;
      return undefined;
    });
    if (joined !== undefined) return joined.value;
    const next = cache.get(env) ?? entry;
    return next === entry ? start(env) : join(env, next, rejected);
  }

  return async (c) => {
    const env = c.get(EnvKey) as Bindings;
    if (!env || typeof env !== "object") return compute(env);
    const held = cache.get(env);
    if (held === undefined) return start(env);
    return held.settled === undefined ? join(env, held, false) : held.settled.value;
  };
}

/** Computes `compute(env)` once per `env` object, again after a rejection or where the request that started it ended first. @public */
export function memoizePerEnv<Bindings, T>(
  compute: (env: Bindings) => T | Promise<T>,
  // eslint-disable-next-line typescript/no-explicit-any -- bindings vary per consumer
): (c: RequestContext<any, any>) => Promise<T> {
  return buildEnvMemo(compute, COMPUTE_SETTLE_MS);
}
