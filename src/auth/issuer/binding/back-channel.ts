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
import type { AuthBackChannelResult, AuthBackChannelSession } from "../../clients/types";
import { summarizeAuthFailure } from "../../errors";
import { createUserStore } from "../../stores/users";
import type { AuthStoreResult } from "../../types";
import { createAuthClientSessionStore, readAuthClientWithSession } from "../stores/client-sessions";
import { createAuthClientStore } from "../stores/clients";
import { createAuthCodeStore } from "../stores/codes";
import { createAuthUserTombstoneStore } from "../stores/tombstones";
import type { AuthClient } from "../types";
import { answerChildSession, findUserExists, listDeletions, redeemAuthCode, revokeSession } from "./endpoints";
import type {
  AuthBackChannelAssembly,
  AuthBackChannelCall,
  AuthBackChannelEndpoint,
  AuthBackChannelHeld,
  AuthBackChannelOptions,
  AuthBackChannelService,
  AuthBackChannelStores,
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

type ClientRead<Found> = (stores: AuthBackChannelStores, clientId: string, at: number) => Promise<AuthStoreResult<Found>>;

async function authenticate<Bindings, Found extends { readonly client: AuthClient | null }>(
  assembly: AuthBackChannelAssembly<Bindings>,
  input: unknown,
  call: AuthBackChannelCall<Bindings>,
  read: ClientRead<Found>,
): Promise<AuthBackChannelResult<{ readonly held: AuthBackChannelHeld; readonly found: Found }>> {
  const credentials = v.safeParse(createCredentialsSchema(), input);
  if (!credentials.success) return err("invalid_client");
  const stores = assembly.stores(call.env);
  const at = assembly.now();
  const found = await read(stores, credentials.output.clientId, at);
  if (!found.ok) {
    logFailure(assembly, call, { code: found.error.code, operation: found.error.operation });
    return err("unavailable");
  }
  const { client } = found.data;
  // An unknown and a disabled client are refused as a wrong secret is, so the answer names no client.
  if (client === null || client.disabledAt !== null) return err("invalid_client");
  const verified = await verifyClientSecret(credentials.output.clientSecret, client);
  if (!verified.ok) return err("invalid_client");
  return ok({ held: { client, stores, at }, found: found.data });
}

const readClientAlone: ClientRead<{ readonly client: AuthClient | null }> = async (stores, clientId) => {
  const found = await stores.clients.findById(clientId);
  return found.ok ? ok({ client: found.data }) : found;
};

function guarded<Bindings, Output>(
  assembly: AuthBackChannelAssembly<Bindings>,
  name: string,
  answer: (input: unknown, call: AuthBackChannelCall<Bindings>) => Promise<AuthStoreResult<AuthBackChannelResult<Output>>>,
): (input: unknown, call: AuthBackChannelCall<Bindings>) => Promise<AuthBackChannelResult<Output>> {
  return async (input, call) => {
    try {
      const answered = await answer(input, call);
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

function serve<Bindings, Input, Output>(
  assembly: AuthBackChannelAssembly<Bindings>,
  name: string,
  schema: v.GenericSchema<unknown, Input>,
  endpoint: AuthBackChannelEndpoint<Input, Output>,
) {
  return guarded<Bindings, Output>(assembly, name, async (input, call) => {
    const authenticated = await authenticate(assembly, input, call, readClientAlone);
    if (!authenticated.ok) return ok(authenticated);
    const parsed = v.safeParse(schema, input);
    return parsed.success ? endpoint(parsed.output, authenticated.data.held) : ok(err("invalid_request"));
  });
}

function serveResolve<Bindings>(assembly: AuthBackChannelAssembly<Bindings>) {
  return guarded<Bindings, AuthBackChannelSession | null>(assembly, "resolve", async (input, call) => {
    const parsed = v.safeParse(createSessionInputSchema(), input);
    if (!parsed.success) {
      const refused = await authenticate(assembly, input, call, readClientAlone);
      return ok(refused.ok ? err("invalid_request") : refused);
    }
    const { tokenHash } = parsed.output;
    const authenticated = await authenticate(assembly, input, call, (stores, clientId, at) =>
      stores.readClientWithSession({ clientId, tokenHash, at }),
    );
    return authenticated.ok ? answerChildSession(authenticated.data.found) : ok(authenticated);
  });
}

/** Builds the back channel over `assembly`. @internal */
export function assembleAuthBackChannelService<Bindings>(assembly: AuthBackChannelAssembly<Bindings>): AuthBackChannelService<Bindings> {
  return {
    token: serve(assembly, "token", createTokenInputSchema(), redeemAuthCode),
    resolve: serveResolve(assembly),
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
        readClientWithSession: (input) => readAuthClientWithSession(db, sessionOptions, input),
        tombstones: createAuthUserTombstoneStore(db),
        users: createUserStore(db),
      };
    },
  });
}
