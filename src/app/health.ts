import type { RequestHandler } from "@remix-run/fetch-router";

import type { AppContext } from "../context/types";
import { getAppContext } from "../context/types";
import type { HealthCheckAccess, HealthCheckFn, HealthCheckOptions, HealthCheckResult, HealthChecks } from "./types";

/** How long a deep health result is answered from the handler's cache before the checks run again. @internal */
export const HEALTH_RESULT_HOLD_MS = 30_000;

function settleWithin<T>(pending: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  return Promise.race([pending, expired]).finally(() => clearTimeout(timer));
}

async function checkWithin(run: () => boolean | Promise<boolean>, timeoutMs: number): Promise<boolean> {
  return (await settleWithin(Promise.resolve().then(run), timeoutMs)) ?? false;
}

async function runHealthChecks<Bindings>(
  checks: Record<string, HealthCheckFn<Bindings>>,
  c: AppContext<Bindings>,
  timeoutMs: number,
): Promise<HealthCheckResult> {
  const entries = Object.entries(checks);
  const settled = await Promise.allSettled(entries.map(([, fn]) => checkWithin(() => fn(c), timeoutMs)));
  const results: Record<string, boolean> = {};
  entries.forEach(([name], i) => {
    const outcome = settled[i];
    results[name] = outcome?.status === "fulfilled" ? outcome.value : false;
  });

  const allOk = Object.values(results).every(Boolean);
  const payload: HealthCheckResult = { ok: allOk, checks: results };
  return payload;
}

function isHealthCheckAccess(value: unknown): value is HealthCheckAccess<never> {
  return typeof value === "function" || value === "allow-unauthenticated";
}

/** Answers a constant `200` liveness probe that runs no check and reads nothing from the request. @public */
export function serveLiveness(): Response {
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}

/** Returns a RequestHandler that admits a request through `access`, then answers the named checks' JSON status, running them at most once per 30 s per env. @public */
export function createHealthCheck<Bindings = Record<string, unknown>>(
  checks: Record<string, HealthCheckFn<Bindings>>,
  options: HealthCheckOptions<Bindings>,
): RequestHandler {
  if (!isHealthCheckAccess(options?.access)) {
    throw new Error(
      'createHealthCheck: options.access is required — pass an access check, such as createSharedSecretCheck from @y-core/forge/security, or "allow-unauthenticated".',
    );
  }
  const timeoutMs = Math.max(1, options.timeoutMs ?? 5_000);
  const access = options.access;
  const held = new WeakMap<object, { at: number; result: Promise<HealthCheckResult> }>();

  const runAndHold = (c: AppContext<Bindings>, env: object, at: number): Promise<HealthCheckResult> => {
    const fresh = { at, result: runHealthChecks(checks, c, timeoutMs) };
    held.set(env, fresh);
    return fresh.result;
  };

  const heldResult = (c: AppContext<Bindings>): Promise<HealthCheckResult> => {
    const env: unknown = c.env;
    if (!env || typeof env !== "object") return runHealthChecks(checks, c, timeoutMs);
    const at = Date.now();
    const entry = held.get(env);
    if (entry === undefined || at - entry.at >= HEALTH_RESULT_HOLD_MS) return runAndHold(c, env, at);
    const rerun = (): Promise<HealthCheckResult> => {
      if (held.get(env) === entry) held.delete(env);
      return runAndHold(c, env, at);
    };
    // A held run belongs to the request that started it; once that request is gone, workerd may reject it or leave it unsettled.
    return settleWithin(entry.result, Math.max(1, entry.at + 2 * timeoutMs - at)).then((result) => result ?? rerun(), rerun);
  };

  return async (context) => {
    const c = getAppContext<Bindings>(context);
    if (access !== "allow-unauthenticated" && !(await access(c))) {
      return new Response("Forbidden", { status: 403, headers: { "cache-control": "no-store" } });
    }
    const result = await heldResult(c);
    return Response.json(result, { status: result.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
  };
}

/** Merges each slice's checks, in array order, into one frozen health route; throws on a check name two contributions share. @public */
export function createHealthChecks<Bindings = Record<string, unknown>>(
  contributions: readonly Record<string, HealthCheckFn<Bindings>>[],
): HealthChecks<Bindings> {
  const merged: Record<string, HealthCheckFn<Bindings>> = {};
  for (const checks of contributions) {
    const taken = Object.keys(checks).find((name) => Object.hasOwn(merged, name));
    if (taken !== undefined) throw new Error(`createHealthChecks: the check "${taken}" is already contributed.`);
    Object.assign(merged, checks);
  }
  const held = Object.freeze(merged);

  return Object.freeze({ checks: () => held, handler: (options: HealthCheckOptions<Bindings>) => createHealthCheck<Bindings>(held, options) });
}
