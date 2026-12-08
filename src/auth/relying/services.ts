import { createContextVar } from "../../context/accessor";
import type { AppContext } from "../../context/types";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { createLogger } from "../../logging/logger";
import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { AuthBackChannelSession } from "../clients/types";
import { AUTH_SESSION_MAX_MS } from "../config";
import { AuthStoreError } from "../errors";
import { authLimit } from "../limits";
import type { AuthSessionResolved, AuthSessionStore } from "../types";
import { assertAuthClientId, authBackChannelClientFor, authBackChannelTimeout, logAuthBackChannelFailure } from "./back-channel";
import type { AuthBackChannelFailure, AuthRelyingGrant, AuthRelyingOptions, AuthRelyingServices } from "./types";

const OPERATION = "createAuthRelyingServices";

// `AUTH_CENTRAL.md` §6: the longest a revocation may lag in an app.
const CACHE_MAX_MS = 30_000;

const CACHE_ENTRIES_MAX = 1_000;

// The role a grant carries for an app's administrator (`AUTH_CENTRAL.md` §4).
const ADMIN_ROLE = "admin";

/** Per-request accessor for the grant the session `requireAuth` or `resolveAuth` resolved over the back channel was held under. @public */
export const authGrantCtx = createContextVar<AuthRelyingGrant>("auth.grant");

const fallbackLogger = createLogger("auth/relying");

interface CachedSession {
  readonly answer: AuthBackChannelSession;
  readonly until: number;
}

interface CacheTicket {
  readonly key: string;
  stale: boolean;
}

function toSessionResolved(answer: AuthBackChannelSession): AuthSessionResolved {
  return { session: answer.session, user: { id: answer.user.id, email: answer.user.email, isAdmin: answer.role === ADMIN_ROLE } };
}

function createSessionCache(cacheMs: number) {
  const held = new Map<string, CachedSession>();
  const pending = new Map<string, Set<CacheTicket>>();
  const settle = (ticket: CacheTicket): void => {
    const open = pending.get(ticket.key);
    open?.delete(ticket);
    if (open?.size === 0) pending.delete(ticket.key);
  };
  return {
    read(key: string, at: number): AuthBackChannelSession | null {
      const cached = held.get(key);
      if (cached === undefined) return null;
      if (at < cached.until) return cached.answer;
      held.delete(key);
      return null;
    },
    begin(key: string): CacheTicket {
      const ticket: CacheTicket = { key, stale: false };
      pending.set(key, (pending.get(key) ?? new Set()).add(ticket));
      return ticket;
    },
    abandon: settle,
    write(ticket: CacheTicket, answer: AuthBackChannelSession | null, at: number): void {
      settle(ticket);
      if (ticket.stale) return;
      const { key } = ticket;
      held.delete(key);
      if (answer === null || cacheMs === 0) return;
      if (held.size >= CACHE_ENTRIES_MAX) held.delete(held.keys().next().value ?? key);
      held.set(key, { answer, until: Math.min(at + cacheMs, answer.session.expiresAt) });
    },
    evict(key: string): void {
      held.delete(key);
      for (const ticket of pending.get(key) ?? []) ticket.stale = true;
    },
  };
}

// Logs the reason and code alone, never the input (`ERROR_HANDLING.md` §5c).
function backChannelFailed<Bindings>(c: AppContext<Bindings>, log: Logger, failure: AuthBackChannelFailure): AuthStoreError {
  logAuthBackChannelFailure(log, "resolve", failure);
  c.executionCtx.waitUntil(log.flush());
  return new AuthStoreError("unavailable", "relying.resolveSession");
}

// The store never throws on a failed call: the guards answer a store error with 503, where a throw
// would reach the error boundary as a 500 (`AUTH_CENTRAL.md` §6).
/** Builds the services the embedded guards read in a central-mode app: a session store resolving over the `AUTH` binding, reused for at most `cacheMs`, and a factor resolver owing nothing. @public */
export function createAuthRelyingServices<Bindings = Record<string, unknown>>(
  options: AuthRelyingOptions<Bindings>,
): AuthRelyingServices<Bindings> {
  assertAuthClientId(OPERATION, options.clientId);
  const cacheMs = authLimit(OPERATION, "cacheMs", options.cacheMs, {
    fallback: 0,
    min: 0,
    max: CACHE_MAX_MS,
    unit: "millisecond",
    floor: "a negative reuse window is no window",
    ceiling: "a revocation may lag in an app by no more than 30 seconds (AUTH_CENTRAL.md §6)",
  });
  const timeoutMs = authBackChannelTimeout(OPERATION, options.timeoutMs);
  const cache = createSessionCache(cacheMs);
  const logger = options.logger ?? (() => fallbackLogger);
  const client = { binding: options.binding, clientId: options.clientId, clientSecret: options.clientSecret };

  const sessions = async (c: AppContext<Bindings>): Promise<Pick<AuthSessionStore, "resolve">> => {
    const backChannel = await authBackChannelClientFor(c, client, OPERATION, timeoutMs);
    return {
      async resolve(tokenHash, at) {
        const key = base64urlEncode(tokenHash);
        let answer = cache.read(key, at);
        if (answer === null) {
          const ticket = cache.begin(key);
          const resolved = await backChannel.resolveSession(tokenHash);
          if (!resolved.ok) {
            cache.abandon(ticket);
            return err(backChannelFailed(c, logger(c), resolved.error));
          }
          answer = resolved.data;
          cache.write(ticket, answer, at);
        }
        if (answer === null) return ok(null);
        authGrantCtx.set(c, { role: answer.role });
        return ok(toSessionResolved(answer));
      },
    };
  };

  return {
    sessions,
    absoluteLifetimeMs: AUTH_SESSION_MAX_MS,
    factors: () => ({ resolve: async () => ok({ status: "satisfied" }) }),
    evictSession: (tokenHash) => cache.evict(base64urlEncode(tokenHash)),
    client,
  };
}
