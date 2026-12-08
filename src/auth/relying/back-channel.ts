import type { AppContext } from "../../context/types";
import type { Logger } from "../../logging/types";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { v } from "../../validation/validation";
import { createDeletionsAnswerSchema, createResultSchema, createRevokedAnswerSchema, createSessionAnswerSchema } from "../clients/back-channel";
import type { AuthBackChannelDeletions } from "../clients/types";
import { summarizeAuthFailure } from "../errors";
import { authLimit } from "../limits";
import type { AuthBackChannelClient, AuthBackChannelClientOptions, AuthBackChannelFailure, AuthRelyingOptions } from "./types";

const CLIENT_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long one back-channel call may take, answer included, before the app treats the auth host as down. @internal */
export const AUTH_BACK_CHANNEL_TIMEOUT_MS = 5_000;

const TIMEOUT_MIN_MS = 100;

// A request that waits longer than this holds the visitor's page for longer than an outage page would.
const TIMEOUT_MAX_MS = 10_000;

/** Throws, naming the option, on a client id no back-channel call could be made with. @internal */
export function assertAuthClientId(operation: string, clientId: string): void {
  if (!CLIENT_ID_SHAPE.test(clientId)) {
    throw new Error(`${operation}: \`clientId\` must be this app's client UUID on the auth host, not its slug or name.`);
  }
}

/** The configured per-call timeout, refused outside its range. @internal */
export function authBackChannelTimeout(operation: string, requested: number | undefined): number {
  return authLimit(operation, "timeoutMs", requested, {
    fallback: AUTH_BACK_CHANNEL_TIMEOUT_MS,
    min: TIMEOUT_MIN_MS,
    max: TIMEOUT_MAX_MS,
    unit: "millisecond",
    floor: "a binding call inside the same account still needs time to be answered",
    ceiling: "a hung auth host must turn into a 503 before the visitor gives up on the page",
  });
}

/** This request's back-channel client, over the binding and secret `options` reads from it; an absent binding throws, as a deployment defect. @internal */
export async function authBackChannelClientFor<Bindings>(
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

/** Logs a back-channel failure by the call, its reason and code alone — never a token, an address or the secret (`BOUNDARIES.md` §4). @internal */
export function logAuthBackChannelFailure(log: Logger, operation: string, failure: AuthBackChannelFailure): void {
  log.error("auth relying back channel failure", { operation, ...failure });
}

const TIMED_OUT = Symbol("timed out");

// An RPC call takes no `AbortSignal`, so the deadline is raced rather than handed over: a hung auth host
// leaves its call running, but never holds the request past `timeoutMs`.
async function within<T>(timeoutMs: number, work: Promise<T>): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs);
  });
  try {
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
  if (answer === TIMED_OUT) return err({ reason: "timeout" });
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

    async revokeSession(tokenHash) {
      const revoked = await call(options, createRevokedAnswerSchema(), () => binding.revoke({ clientId, clientSecret, tokenHash }));
      return revoked.ok ? ok(revoked.data.revoked) : revoked;
    },

    async listDeletions(after) {
      const page = await call(options, createDeletionsAnswerSchema(), () => binding.deletions({ clientId, clientSecret, after }));
      // A page that steps back, or a cursor that skips a tombstone, would move the app's cursor past a deletion it never saw.
      if (page.ok && !followsCursor(page.data, after)) return err({ reason: "malformed" });
      return page;
    },
  };
}
