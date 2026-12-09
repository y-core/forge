import type { Middleware } from "@remix-run/fetch-router";

import { createBindingSchema, validateBindings } from "../../context/env-validation";
import type { AppContext } from "../../context/types";
import { createKVStore } from "./store";
import type { KVBindingOptions, KVNamespace, KVNamespaceLike, KVStore } from "./types";

/** Middleware that validates a KV namespace binding exists on first request. @public */
export function validateKVBinding(name: string): Middleware {
  return validateBindings(createBindingSchema(name, ["get", "put"], "a KV namespace binding"));
}

/** Resolves a KVStore from the current request context; `null` for an absent binding only under `required: false`. @public */
export function resolveKVStore<Bindings = Record<string, unknown>, T = unknown, NS extends KVNamespaceLike = KVNamespace>(
  c: AppContext<Bindings>,
  opts: KVBindingOptions<Bindings, T, NS> & { required: false },
): KVStore<T> | null;
export function resolveKVStore<Bindings = Record<string, unknown>, T = unknown, NS extends KVNamespaceLike = KVNamespace>(
  c: AppContext<Bindings>,
  opts: KVBindingOptions<Bindings, T, NS> & { required?: true },
): KVStore<T>;
export function resolveKVStore<Bindings = Record<string, unknown>, T = unknown, NS extends KVNamespaceLike = KVNamespace>(
  c: AppContext<Bindings>,
  opts: KVBindingOptions<Bindings, T, NS>,
): KVStore<T> | null {
  const ns = opts.binding(c);
  if (ns === undefined || ns === null) {
    if (opts.required === false) return null;
    throw new Error("KV namespace binding not available");
  }
  if (typeof ns.get !== "function" || typeof ns.put !== "function") throw new Error("KV namespace binding has the wrong shape");
  return createKVStore<T>(ns, opts.store);
}
