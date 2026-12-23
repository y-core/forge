import type { Middleware } from "@remix-run/fetch-router";

import { settleWithin } from "../../context/settle";
import { getAppContext } from "../../context/types";
import type { AppContext } from "../../context/types";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { createLogger } from "../../logging/logger";
import { loggerFor } from "../../logging/request-logger";
import { serializeError } from "../../logging/serialize-error";
import { INVENTORY_SELECT, RECORDED_FINGERPRINT_SELECT, buildSchemaFingerprintInput, toSchemaObjects } from "./schema";
import type { D1DatabaseLike, SchemaHealth, SchemaHealthMemo, SchemaHealthMonitorOptions, SchemaHealthState, SchemaRecheckOptions } from "./types";

const NO_SUCH_TABLE = /no such table/i;

const fallbackLogger = createLogger("storage/db");

/** Compares the fingerprint the last applied migration certified against the schema as it stands. @public */
export async function checkSchemaHealth(db: D1DatabaseLike): Promise<SchemaHealth> {
  let rows: Record<string, unknown>[];
  try {
    rows = (await db.prepare(RECORDED_FINGERPRINT_SELECT).all<Record<string, unknown>>()).results;
  } catch (error) {
    if (NO_SUCH_TABLE.test(error instanceof Error ? error.message : String(error))) {
      return { state: "unavailable", recorded: null, actual: null };
    }
    throw error;
  }
  const inventory = await db.prepare(INVENTORY_SELECT).all<Record<string, unknown>>();
  const actual = bytesToHex(await sha256(buildSchemaFingerprintInput(toSchemaObjects(inventory.results))));
  const last = rows[0];
  if (last === undefined || last.fingerprint === null || last.fingerprint === undefined) {
    return { state: "unrecorded", recorded: null, actual };
  }
  const recorded = String(last.fingerprint);
  return { state: recorded === actual ? "match" : "mismatch", recorded, actual };
}

/** How long a schema verdict is trusted before the next request reads it again. @internal */
export const SCHEMA_RECHECK_MS = 60_000;

const SCHEMA_READ_SETTLE_MS = 10_000;

interface HeldRead {
  readonly env: unknown;
  readonly at: number;
  readonly health: Promise<SchemaHealth>;
  state?: SchemaHealthState;
}

/** Creates the schema read a binding's monitor and health check share. @internal */
export function createSchemaHealthMemo(recheckMs: number, settleMs: number = SCHEMA_READ_SETTLE_MS): SchemaHealthMemo {
  let held: HeldRead | undefined;

  function readAfresh(db: D1DatabaseLike, env: unknown, at: number): Promise<SchemaHealth> {
    const entry: HeldRead = { env, at, health: checkSchemaHealth(db) };
    held = entry;
    entry.health.then(
      (health) => {
        entry.state = health.state;
      },
      () => {
        if (held === entry) held = undefined;
      },
    );
    return entry.health;
  }

  function join(entry: HeldRead, db: D1DatabaseLike, env: unknown, at: number): Promise<SchemaHealth> {
    const reread = (): Promise<SchemaHealth> => {
      // The first reader to lose the read starts the next one, and every other reader joins that.
      return held === undefined || held === entry || held.env !== env ? readAfresh(db, env, at) : join(held, db, env, at);
    };
    // The request that started this read may have ended, which workerd answers by rejecting it or leaving it unsettled for
    // good; the clean-up above was that request's, so it never runs, and a reader replaces the entry itself.
    return settleWithin(entry.health, Math.max(1, entry.at + settleMs - at)).then((health) => health ?? reread(), reread);
  }

  return {
    read(db, env, at, reuseMismatch) {
      const shared = held;
      if (shared === undefined || shared.env !== env || at - shared.at >= recheckMs || (!reuseMismatch && shared.state === "mismatch")) {
        return readAfresh(db, env, at);
      }
      return join(shared, db, env, at);
    },
  };
}

/** The schema `createHealthCheck` predicate over a given memo, reusing only a healthy verdict. @internal */
export function buildSchemaHealthCheck<Bindings = Record<string, unknown>>(
  binding: (c: AppContext<Bindings>) => D1DatabaseLike | undefined,
  memo: SchemaHealthMemo,
  now: () => number,
): (c: AppContext<Bindings>) => Promise<boolean> {
  return async (c) => {
    const db = binding(c);
    if (!db) return false;
    return (await memo.read(db, c.env, now(), false)).state !== "mismatch";
  };
}

/** A `createHealthCheck` predicate that fails only on a fingerprint mismatch, re-reading after `recheckMs`; an absent binding also fails. @public */
export function createSchemaHealthCheck<Bindings = Record<string, unknown>>(
  binding: (c: AppContext<Bindings>) => D1DatabaseLike | undefined,
  options: SchemaRecheckOptions = {},
): (c: AppContext<Bindings>) => Promise<boolean> {
  return buildSchemaHealthCheck(binding, createSchemaHealthMemo(options.recheckMs ?? SCHEMA_RECHECK_MS), options.now ?? Date.now);
}

/** Middleware that logs the schema health once per isolate and again after each `recheckMs`, at `warn` on a mismatch, and always calls `next()`. @public */
export function createSchemaHealthMonitor<Bindings = Record<string, unknown>>(options: SchemaHealthMonitorOptions<Bindings>): Middleware {
  return buildSchemaHealthMonitor(options, createSchemaHealthMemo(options.recheckMs ?? SCHEMA_RECHECK_MS));
}

/** The schema-health monitor over a given memo, logging once per window whichever caller started the read. @internal */
export function buildSchemaHealthMonitor<Bindings = Record<string, unknown>>(
  options: SchemaHealthMonitorOptions<Bindings>,
  memo: SchemaHealthMemo,
): Middleware {
  const recheckMs = options.recheckMs ?? SCHEMA_RECHECK_MS;
  const now = options.now ?? Date.now;
  let cachedEnvRef: unknown;
  let observedAt = 0;
  let observed: Promise<void> | undefined;

  async function observe(c: AppContext<Bindings>, at: number): Promise<void> {
    const logger = options.logger ?? loggerFor(c, "storage/db", fallbackLogger);
    try {
      const db = options.binding(c);
      if (!db) {
        logger.warn("d1.schema.health.skipped", { cause: "binding absent" });
        return;
      }
      try {
        const { state, recorded, actual } = await memo.read(db, c.env, at, true);
        logger[state === "mismatch" || state === "unavailable" ? "warn" : "info"]("d1.schema.health", { state, recorded, actual });
      } catch (error) {
        logger.warn("d1.schema.health.failed", { thrown: serializeError(error) });
      }
    } finally {
      await logger.flush();
    }
  }

  return async (context, next) => {
    const c = getAppContext<Bindings>(context);
    const at = now();
    if (c.env !== cachedEnvRef || observed === undefined || at - observedAt >= recheckMs) {
      cachedEnvRef = c.env;
      observedAt = at;
      observed = observe(c, at);
      c.executionCtx.waitUntil(observed);
    }
    return next();
  };
}
