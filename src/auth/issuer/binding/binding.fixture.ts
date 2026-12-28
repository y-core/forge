import { base64urlEncode } from "../../../crypto/primitives/base64";
import type { Logger } from "../../../logging/types";
import { err, ok } from "../../../result/result";
import { derivePkceChallenge, generatePkceVerifier } from "../../clients/pkce";
import { generateClientSecret, hashClientSecret } from "../../clients/secret";
import { AuthStoreError } from "../../errors";
import type { AuthUser } from "../../types";
import type { AuthClient, AuthClientSessionResolved, AuthCodeGrant, AuthUserTombstone } from "../types";
import { assembleAuthBackChannelService } from "./back-channel";
import type { AuthBackChannelCall, AuthBackChannelService, AuthBackChannelStores } from "./types";

export const AT = 1_700_000_000_000;
export const USER_ID = "01920000-0000-7000-8000-0000000000aa";
export const PARENT_ID = "01920000-0000-7000-8000-0000000000bb";
export const REDIRECT_URI = "https://notes.example.test/auth/callback";

/** What a host's `WorkerEntrypoint` hands every call; the fixture's flushes are dropped. @internal */
export const CALL: AuthBackChannelCall = { env: {}, waitUntil() {} };

interface BindingClient {
  readonly client: AuthClient;
  readonly secret: string;
  readonly previousSecret: string;
}

/** A registered client holding a current and a previous secret. */
export async function registeredClient(id: string, slug: string, disabledAt: number | null = null): Promise<BindingClient> {
  const secret = generateClientSecret();
  const previousSecret = generateClientSecret();
  const client: AuthClient = {
    id,
    slug,
    name: slug,
    redirectUris: [REDIRECT_URI],
    postLogoutUris: [],
    secretHash: await hashClientSecret(secret),
    previousSecretHash: await hashClientSecret(previousSecret),
    disabledAt,
    access: { policy: "invite" },
    roles: [],
    createdAt: AT,
    updatedAt: AT,
  };
  return { client, secret, previousSecret };
}

interface Child {
  readonly clientId: string;
  readonly parentId: string;
}

/** In-memory stores over one parent session, where a child resolves only for its own client and while `parentLive` holds. */
export function createFakeBindingStores(clients: readonly AuthClient[]) {
  const codes = new Map<string, AuthCodeGrant>();
  const children = new Map<string, Child>();
  const tombstones: AuthUserTombstone[] = [];
  const users = new Set<string>([USER_ID]);
  const revokedParents: { readonly parentId: string; readonly at: number }[] = [];
  const state = { parentLive: true, failClients: false, createFailure: null as AuthStoreError | null };
  const key = (hash: Uint8Array) => base64urlEncode(hash);

  const resolved = (child: Child, hash: Uint8Array): AuthClientSessionResolved => ({
    session: { id: child.parentId, signedInAt: AT, expiresAt: AT + 3_600_000, lastSeenAt: AT, stepUpAt: AT, stepUpKind: "passkey", device: null },
    user: { id: USER_ID, email: "ada@example.test", isAdmin: true },
    clientSession: { id: `child-${key(hash).slice(0, 8)}`, signedInAt: AT, lastSeenAt: AT },
    role: "member",
  });

  const stores: AuthBackChannelStores = {
    async readClientWithSession({ clientId, tokenHash, at }) {
      const client = await stores.clients.findById(clientId);
      return client.ok ? ok({ client: client.data, settleSession: () => stores.clientSessions.resolveForClient(tokenHash, clientId, at) }) : client;
    },
    clients: {
      async findById(clientId) {
        if (state.failClients) return err(new AuthStoreError("unavailable", "clients.findById"));
        return ok(clients.find((client) => client.id === clientId) ?? null);
      },
    },
    codes: {
      async put(code, grant) {
        codes.set(code, grant);
        return ok();
      },
      async take(code) {
        const grant = codes.get(code) ?? null;
        codes.delete(code);
        return ok(grant);
      },
    },
    clientSessions: {
      async create(input) {
        if (state.createFailure) return err(state.createFailure);
        children.set(key(input.tokenHash), { clientId: input.clientId, parentId: input.parentId });
        return ok();
      },
      async resolveForClient(tokenHash, clientId) {
        const child = children.get(key(tokenHash));
        return ok(child && child.clientId === clientId && state.parentLive ? resolved(child, tokenHash) : null);
      },
      async remove(tokenHash, clientId) {
        const child = children.get(key(tokenHash));
        if (!child || child.clientId !== clientId) return ok(false);
        children.delete(key(tokenHash));
        return ok(true);
      },
      async removeParent(tokenHash, clientId, at) {
        const child = children.get(key(tokenHash));
        if (!child || child.clientId !== clientId) return ok(false);
        for (const [hash, held] of children) if (held.parentId === child.parentId) children.delete(hash);
        revokedParents.push({ parentId: child.parentId, at });
        return ok(true);
      },
    },
    tombstones: {
      async listAfter(after, limit = 50) {
        return ok(tombstones.filter((tombstone) => tombstone.seq > after).slice(0, limit));
      },
      async locate(seq) {
        const deletedAt = tombstones.find((tombstone) => tombstone.seq === seq)?.deletedAt ?? null;
        return ok({ oldest: tombstones[0]?.seq ?? 0, newest: tombstones.at(-1)?.seq ?? 0, deletedAt });
      },
    },
    users: {
      async findById(id) {
        return ok(users.has(id) ? ({ id } as AuthUser) : null);
      },
    },
  };
  return { stores, state, codes, children, tombstones, revokedParents };
}

/** The back channel over `stores`, answering at `AT` and logging to `logger`. */
export function bindingService(stores: AuthBackChannelStores, logger: Logger = silentLogger): AuthBackChannelService {
  return assembleAuthBackChannelService({ stores: () => stores, now: () => AT, logger: () => logger });
}

const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  async flush() {},
  child() {
    return silentLogger;
  },
};

/** The credentials a client carries on every call. */
export function credentials(client: BindingClient, secret = client.secret): { readonly clientId: string; readonly clientSecret: string } {
  return { clientId: client.client.id, clientSecret: secret };
}

/** A code issued to `clientId`, with the verifier that redeems it. */
export async function issuedCode(
  codes: Map<string, AuthCodeGrant>,
  clientId: string,
  code = "c0de",
): Promise<{ readonly code: string; readonly verifier: string }> {
  const verifier = generatePkceVerifier();
  codes.set(code, {
    clientId,
    userId: USER_ID,
    sessionId: PARENT_ID,
    redirectUri: REDIRECT_URI,
    codeChallenge: await derivePkceChallenge(verifier),
  });
  return { code, verifier };
}

/** A fresh token hash, as an app sends it. */
export function freshTokenHash(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(32));
}
