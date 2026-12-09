import type { Middleware } from "@remix-run/fetch-router";

import { createBindingSchema, validateBindings } from "../../context/env-validation";
import type { AppContext, BindingSpec } from "../../context/types";
import { createLogger } from "../../logging/logger";
import { loggerFor } from "../../logging/request-logger";
import type { Logger } from "../../logging/types";
import { readQueryTally } from "./budget";
import { createCountingClient } from "./client";
import { resolveQueryable } from "./session";
import type { D1BindingOptions, D1Client, D1DatabaseLike } from "./types";

const fallbackLogger = createLogger("storage/db");

function filterWarnAndAbove(logger: Logger): Logger {
  return {
    debug: () => {},
    info: () => {},
    warn: (message, data) => logger.warn(message, data),
    error: (message, data) => logger.error(message, data),
    flush: () => logger.flush(),
    child: (bindings) => filterWarnAndAbove(logger.child(bindings)),
  };
}

/** The binding spec a D1 database under `name` is held to: it must carry `prepare`. @internal */
export function createD1BindingSpec(name: string): BindingSpec {
  return { name, methods: ["prepare"], label: "a D1 database binding" };
}

/** Middleware that validates a D1 database binding exists on first request. @public */
export function validateD1Binding(name: string): Middleware {
  const spec = createD1BindingSpec(name);
  return validateBindings(createBindingSchema(spec.name, spec.methods, spec.label));
}

/** Resolves a D1Client from the current request context; `null` for an absent binding only under `required: false`. @public */
export function resolveD1Client<Bindings = Record<string, unknown>, DB extends D1DatabaseLike = D1DatabaseLike>(
  c: AppContext<Bindings>,
  opts: D1BindingOptions<Bindings, DB> & { required: false },
): D1Client | null;
export function resolveD1Client<Bindings = Record<string, unknown>, DB extends D1DatabaseLike = D1DatabaseLike>(
  c: AppContext<Bindings>,
  opts: D1BindingOptions<Bindings, DB> & { required?: true },
): D1Client;
export function resolveD1Client<Bindings = Record<string, unknown>, DB extends D1DatabaseLike = D1DatabaseLike>(
  c: AppContext<Bindings>,
  opts: D1BindingOptions<Bindings, DB>,
): D1Client | null {
  const db = opts.binding(c);
  if (db === undefined || db === null) {
    if (opts.required === false) return null;
    throw new Error("D1 database binding not available");
  }
  if (typeof db.prepare !== "function") throw new Error("D1 database binding has the wrong shape");
  const client =
    opts.client?.logger === undefined ? { ...opts.client, logger: filterWarnAndAbove(loggerFor(c, "storage/db", fallbackLogger)) } : opts.client;
  return createCountingClient(resolveQueryable(c as never, db), client, readQueryTally(c as never));
}
