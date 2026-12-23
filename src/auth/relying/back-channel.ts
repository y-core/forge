import type { AppContext } from "../../context/types";
import { createLogger } from "../../logging/logger";
import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { v } from "../../validation/validation";
import {
  createDeletionsAnswerSchema,
  createResultSchema,
  createRevokedAnswerSchema,
  createSessionAnswerSchema,
  createUserExistsAnswerSchema,
} from "../clients/back-channel";
import type { AuthBackChannelDeletions } from "../clients/types";
import { AUTH_UUID_SHAPE } from "../config";
import { summarizeAuthFailure } from "../errors";
import { resolveAuthLimit } from "../limits";
import type { AuthBackChannelClient, AuthBackChannelClientOptions, AuthBackChannelFailure, AuthRelyingOptions } from "./types";

/** The `auth/relying` logger every relying-party builder falls back to when it is passed no `logger`. @internal */
export const relyingFallbackLogger = createLogger("auth/relying");

const AUTH_BACK_CHANNEL_TIMEOUT_MS = 5_000;

const TIMEOUT_MIN_MS = 100;

// A request that waits longer than this holds the visitor's page for longer than an outage page would.
const TIMEOUT_MAX_MS = 10_000;

/** Throws, naming the option, on a client id no back-channel call could be made with. @internal */
export function assertAuthClientId(operation: string, clientId: string): void {
  if (!AUTH_UUID_SHAPE.test(clientId)) {
    throw new Error(`${operation}: \`clientId\` must be this app's client UUID on the auth host, not its slug or name.`);
  }
}

/** The configured per-call timeout, refused outside its range. @internal */
export function resolveAuthBackChannelTimeout(operation: string, requested: number | undefined): number {
  return resolveAuthLimit(operation, "timeoutMs", requested, {
    fallback: AUTH_BACK_CHANNEL_TIMEOUT_MS,
    min: TIMEOUT_MIN_MS,
    max: TIMEOUT_MAX_MS,
    unit: "millisecond",
    floor: "a binding call inside the same account still needs time to be answered",
    ceiling: "a hung auth host must turn into a 503 before the visitor gives up on the page",
  });
}

/** This request's back-channel client, over the binding and secret `options` reads from it; an absent binding throws, as a deployment defect. @internal */
export async function resolveAuthBackChannelClient<Bindings>(
  c: AppContext<Bindings>,
  options: Pick<AuthRelyingOptions<Bindings>, "binding" | "clientId" | "clientSecret">,
  operation: string,
  timeoutMs: number,
): Promise<AuthBackChannelClient> {
  const binding = options.binding(c);
  if (typeof binding?.resolve !== "function") {
    throw new Error(
      `${operation}: \`binding\` returned no service binding — bind the auth host's back-channel entrypoint as \`AUTH\` in wrangler.jsonc.`,
    );
  }
  const clientSecret = await options.clientSecret(c);
  return createAuthBackChannelClient({ binding, clientId: options.clientId, clientSecret, timeoutMs });
}

/** Logs a back-channel failure by the call, its reason and code alone. @internal */
export function logAuthBackChannelFailure(log: Logger, operation: string, failure: AuthBackChannelFailure): void {
  log.error("auth relying back channel failure", { operation, ...failure });
}

const timedOut = Symbol("timed out");

async function within<T>(timeoutMs: number, work: Promise<T>): Promise<T | typeof timedOut> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof timedOut>((resolve) => {
    timer = setTimeout(() => resolve(timedOut), timeoutMs);
  });
  try {
    // An RPC call takes no `AbortSignal`, so a hung auth host's call runs on; the race only frees the request.
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function call<T>(
  options: AuthBackChannelClientOptions,
  schema: v.GenericSchema<unknown, T>,
  invoke: () => Promise<unknown>,
): Promise<Result<T, AuthBackChannelFailure>> {
  let answer: unknown;
  try {
    // `invoke` runs inside the race's promise, so a binding that throws synchronously is read as one that rejects.
    answer = await within(options.timeoutMs, Promise.resolve().then(invoke));
  } catch (thrown) {
    return err({ reason: "unreachable", thrown: summarizeAuthFailure(thrown) });
  }
  if (answer === timedOut) return err({ reason: "timeout" });
  const read = v.safeParse(createResultSchema(schema), answer);
  if (!read.success) return err({ reason: "malformed" });
  return read.output.ok ? ok(read.output.data) : err({ reason: "refused", error: read.output.error });
}

function followsCursor(page: AuthBackChannelDeletions, after: number): boolean {
  let previous = after;
  for (const deletion of page.deletions) {
    if (deletion.seq <= previous) return false;
    previous = deletion.seq;
  }
  return page.cursor === previous;
}

/** A client for the back-channel calls an app makes, each carrying its client id and secret and bounded by `timeoutMs`. @internal */
export function createAuthBackChannelClient(options: AuthBackChannelClientOptions): AuthBackChannelClient {
  const { binding, clientId, clientSecret } = options;
  const sessionAnswer = createSessionAnswerSchema();
  return {
    resolveSession(tokenHash) {
      return call(options, v.nullable(sessionAnswer), () => binding.resolve({ clientId, clientSecret, tokenHash }));
    },

    redeemCode(redemption) {
      return call(options, sessionAnswer, () => binding.token({ clientId, clientSecret, ...redemption }));
    },

    async revokeSession(tokenHash, scope) {
      const input = { clientId, clientSecret, tokenHash, scope: scope ?? "child" };
      const revoked = await call(options, createRevokedAnswerSchema(), () => binding.revoke(input));
      return revoked.ok ? ok(revoked.data.revoked) : revoked;
    },

    async listDeletions(after, afterDeletedAt) {
      const cursor = afterDeletedAt === null ? { after } : { after, afterDeletedAt };
      const page = await call(options, createDeletionsAnswerSchema(), () => binding.deletions({ clientId, clientSecret, ...cursor }));
      // A page that steps back, or a cursor that skips a tombstone, would move the app's cursor past a deletion it never saw.
      if (page.ok && !followsCursor(page.data, after)) return err({ reason: "malformed" });
      return page;
    },

    async userExists(userId) {
      const answer = await call(options, createUserExistsAnswerSchema(), () => binding.userExists({ clientId, clientSecret, userId }));
      return answer.ok ? ok(answer.data.exists) : answer;
    },
  };
}
