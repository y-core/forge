import type { Middleware } from "@remix-run/fetch-router";

import { createBindingSchema, validateBindings } from "../../context/env-validation";
import type { AppContext } from "../../context/types";
import { createR2Backend } from "./r2-backend";
import { createObjectStore } from "./store";
import type { ObjectStore, R2BindingOptions, R2Bucket, R2BucketLike } from "./types";

/** Middleware that validates an R2 bucket binding exists on first request. @public */
export function validateR2Binding(name: string): Middleware {
  return validateBindings(createBindingSchema(name, ["get", "put"], "an R2 bucket binding"));
}

/** Resolves an ObjectStore over an R2 backend from the current request context; `null` for an absent binding only under `required: false`. @public */
export function resolveObjectStore<Bindings = Record<string, unknown>, B extends R2BucketLike = R2Bucket>(
  c: AppContext<Bindings>,
  opts: R2BindingOptions<Bindings, B> & { required: false },
): ObjectStore | null;
export function resolveObjectStore<Bindings = Record<string, unknown>, B extends R2BucketLike = R2Bucket>(
  c: AppContext<Bindings>,
  opts: R2BindingOptions<Bindings, B> & { required?: true },
): ObjectStore;
export function resolveObjectStore<Bindings = Record<string, unknown>, B extends R2BucketLike = R2Bucket>(
  c: AppContext<Bindings>,
  opts: R2BindingOptions<Bindings, B>,
): ObjectStore | null {
  const bucket = opts.binding(c);
  if (bucket === undefined || bucket === null) {
    if (opts.required === false) return null;
    throw new Error("R2 bucket binding not available");
  }
  if (typeof bucket.get !== "function" || typeof bucket.put !== "function") throw new Error("R2 bucket binding has the wrong shape");
  return createObjectStore(createR2Backend(bucket), opts.store);
}
