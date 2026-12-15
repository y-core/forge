import { createLogger } from "../../../logging/logger";
import { err, ok } from "../../../result/result";
import { v } from "../../../validation/validation";
import {
  createCredentialsSchema,
  createDeletionsInputSchema,
  createRevokeInputSchema,
  createSessionInputSchema,
  createTokenInputSchema,
  createUserExistsInputSchema,
} from "../../clients/back-channel";
import { verifyClientSecret } from "../../clients/secret";
import type { AuthBackChannelResult } from "../../clients/types";
import { summarizeAuthFailure } from "../../errors";
import { createUserStore } from "../../stores/users";
import { createAuthClientSessionStore } from "../stores/client-sessions";
import { createAuthClientStore } from "../stores/clients";
import { createAuthCodeStore } from "../stores/codes";
import { createAuthUserTombstoneStore } from "../stores/tombstones";
import { findUserExists, listDeletions, redeemAuthCode, resolveChildSession, revokeSession } from "./endpoints";
import type {
  AuthBackChannelAssembly,
  AuthBackChannelCall,
  AuthBackChannelEndpoint,
  AuthBackChannelHeld,
  AuthBackChannelOptions,
  AuthBackChannelService,
} from "./types";

const fallbackLogger = createLogger("auth/issuer");

function logFailure<Bindings>(
  assembly: AuthBackChannelAssembly<Bindings>,
  call: AuthBackChannelCall<Bindings>,
  details: Record<string, unknown>,
): void {
  const log = assembly.logger(call.env);
  log.error("auth back channel failure", details);
  call.waitUntil(log.flush());
}

async function authenticate<Bindings>(
  assembly: AuthBackChannelAssembly<Bindings>,
  input: unknown,
  call: AuthBackChannelCall<Bindings>,
): Promise<AuthBackChannelResult<AuthBackChannelHeld>> {
  const credentials = v.safeParse(createCredentialsSchema(), input);
  if (!credentials.success) return err("invalid_client");
  const stores = assembly.stores(call.env);
  const found = await stores.clients.findById(credentials.output.clientId);
  if (!found.ok) {
    logFailure(assembly, call, { code: found.error.code, operation: found.error.operation });
    return err("unavailable");
  }
  const client = found.data;
  // An unknown and a disabled client are refused as a wrong secret is, so the answer names no client.
  if (client === null || client.disabledAt !== null) return err("invalid_client");
  const verified = await verifyClientSecret(credentials.output.clientSecret, client);
  if (!verified.ok) return err("invalid_client");
  return ok({ client, stores, at: assembly.now() });
}

function serve<Bindings, Input, Output>(
  assembly: AuthBackChannelAssembly<Bindings>,
  name: string,
  schema: v.GenericSchema<unknown, Input>,
  endpoint: AuthBackChannelEndpoint<Input, Output>,
): (input: unknown, call: AuthBackChannelCall<Bindings>) => Promise<AuthBackChannelResult<Output>> {
  return async (input, call) => {
    try {
      const authenticated = await authenticate(assembly, input, call);
      if (!authenticated.ok) return authenticated;
      const parsed = v.safeParse(schema, input);
      if (!parsed.success) return err("invalid_request");
      const answered = await endpoint(parsed.output, authenticated.data);
      if (answered.ok) return answered.data;
      logFailure(assembly, call, { code: answered.error.code, operation: answered.error.operation });
      return err("unavailable");
    } catch (thrown) {
      // A throw left to cross RPC would read, in the app, as the auth host being unreachable.
      logFailure(assembly, call, { operation: name, thrown: summarizeAuthFailure(thrown) });
      return err("server_error");
    }
  };
}

/** Builds the back channel over `assembly`. @internal */
export function assembleAuthBackChannelService<Bindings>(assembly: AuthBackChannelAssembly<Bindings>): AuthBackChannelService<Bindings> {
  return {
    token: serve(assembly, "token", createTokenInputSchema(), redeemAuthCode),
    resolve: serve(assembly, "resolve", createSessionInputSchema(), resolveChildSession),
    revoke: serve(assembly, "revoke", createRevokeInputSchema(), revokeSession),
    deletions: serve(assembly, "deletions", createDeletionsInputSchema(), listDeletions),
    userExists: serve(assembly, "userExists", createUserExistsInputSchema(), findUserExists),
  };
}

/** Builds the back channel as a service the host's `WorkerEntrypoint` delegates each RPC method to. @public */
export function createAuthBackChannelService<Bindings = Record<string, unknown>>(
  options: AuthBackChannelOptions<Bindings>,
): AuthBackChannelService<Bindings> {
  const sessionOptions = { absoluteLifetimeMs: options.services.absoluteLifetimeMs, idleTimeoutMs: options.services.idleTimeoutMs };
  return assembleAuthBackChannelService<Bindings>({
    now: options.now ?? Date.now,
    logger: options.logger ?? (() => fallbackLogger),
    stores: (env) => {
      const db = options.db(env);
      return {
        clients: createAuthClientStore(db),
        codes: createAuthCodeStore(db),
        clientSessions: createAuthClientSessionStore(db, sessionOptions),
        tombstones: createAuthUserTombstoneStore(db),
        users: createUserStore(db),
      };
    },
  });
}
