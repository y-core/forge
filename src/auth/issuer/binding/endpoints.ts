import { err, ok } from "../../../result/result";
import { isDeletionFeedReset } from "../../clients/back-channel";
import { PKCE_METHOD, verifyPkceProof } from "../../clients/pkce";
import type {
  AuthBackChannelDeletions,
  AuthBackChannelErrorCode,
  AuthBackChannelResult,
  AuthBackChannelRevokeScope,
  AuthBackChannelRevoked,
  AuthBackChannelSession,
  AuthBackChannelUserExists,
} from "../../clients/types";
import { pageLimit } from "../../stores/rows";
import type { AuthStoreResult } from "../../types";
import type { AuthClientSessionResolved, AuthClientWithSession } from "../types";
import type { AuthBackChannelEndpoint } from "./types";

function refused(code: AuthBackChannelErrorCode) {
  return ok(err(code));
}

function describeChildSession(resolved: AuthClientSessionResolved): AuthBackChannelSession {
  // No `isAdmin`: it is the auth host's own flag, and an app's administrator is a grant role (`AUTH_CENTRAL.md` §4).
  return {
    user: { id: resolved.user.id, email: resolved.user.email },
    role: resolved.role,
    session: resolved.session,
    clientSession: resolved.clientSession,
  };
}

interface TokenInput {
  readonly code: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly tokenHash: Uint8Array<ArrayBuffer>;
}

// The code is taken before anything is checked, so a redemption that fails has spent it: a wrong verifier
// or redirect URI cannot be retried against the same code (RFC 9700 §4.5.3).
/** Serves `AuthBackChannelService.token`. @internal */
export const redeemAuthCode: AuthBackChannelEndpoint<TokenInput, AuthBackChannelSession> = async (input, { client, stores, at }) => {
  const taken = await stores.codes.take(input.code);
  if (!taken.ok) return taken;
  const grant = taken.data;
  if (grant === null || grant.clientId !== client.id || grant.redirectUri !== input.redirectUri) return refused("invalid_grant");
  const proof = await verifyPkceProof({ verifier: input.codeVerifier, challenge: grant.codeChallenge, method: PKCE_METHOD });
  if (!proof.ok) return refused("invalid_grant");

  const { tokenHash } = input;
  const created = await stores.clientSessions.create({ parentId: grant.sessionId, clientId: client.id, tokenHash, signedInAt: at });
  if (!created.ok) {
    // The parent ended, or the client was deleted, between the code's minting and its redemption.
    if (created.error.code === "reference") return refused("invalid_grant");
    if (created.error.code === "conflict") return refused("invalid_request");
    return created;
  }
  // Resolving the child just written holds it to every bound a later resolve will: the parent live, the client enabled, the grant held.
  const resolved = await stores.clientSessions.resolveForClient(tokenHash, client.id, at);
  if (!resolved.ok) return resolved;
  if (resolved.data === null || resolved.data.user.id !== grant.userId) {
    const removed = await stores.clientSessions.remove(tokenHash, client.id);
    return removed.ok ? refused("invalid_grant") : removed;
  }
  return ok(ok(describeChildSession(resolved.data)));
};

interface SessionInput {
  readonly tokenHash: Uint8Array<ArrayBuffer>;
}

/** Serves `AuthBackChannelService.resolve` from the session read beside the client. @internal */
export async function answerChildSession({
  settleSession,
}: Pick<AuthClientWithSession, "settleSession">): Promise<AuthStoreResult<AuthBackChannelResult<AuthBackChannelSession | null>>> {
  const resolved = await settleSession();
  if (!resolved.ok) return resolved;
  return ok(ok(resolved.data === null ? null : describeChildSession(resolved.data)));
}

interface RevokeInput extends SessionInput {
  readonly scope: AuthBackChannelRevokeScope;
}

/** Serves `AuthBackChannelService.revoke`: the child alone, or with `scope: "parent"` the parent and every child of it. @internal */
export const revokeSession: AuthBackChannelEndpoint<RevokeInput, AuthBackChannelRevoked> = async (input, { client, stores, at }) => {
  const removed =
    input.scope === "parent"
      ? await stores.clientSessions.removeParent(input.tokenHash, client.id, at)
      : await stores.clientSessions.remove(input.tokenHash, client.id);
  return removed.ok ? ok(ok({ revoked: removed.data })) : removed;
};

interface DeletionsInput {
  readonly after: number;
  readonly afterDeletedAt?: number | undefined;
  readonly limit?: number | undefined;
}

/** Serves `AuthBackChannelService.deletions`. @internal */
export const listDeletions: AuthBackChannelEndpoint<DeletionsInput, AuthBackChannelDeletions> = async (
  { after, afterDeletedAt, limit },
  { stores },
) => {
  const page = pageLimit(limit);
  const listed = await stores.tombstones.listAfter(after, page);
  if (!listed.ok) return listed;
  const position = await stores.tombstones.locate(after);
  if (!position.ok) return position;
  const deletions = listed.data;
  return ok(
    ok({
      deletions,
      cursor: deletions.at(-1)?.seq ?? after,
      more: deletions.length === page,
      oldest: position.data.oldest,
      reset: isDeletionFeedReset({ after, afterDeletedAt }, position.data),
    }),
  );
};

interface UserExistsInput {
  readonly userId: string;
}

// An account that is deactivated, or holds no grant for this client, still exists: an app removes a
// user's rows only for a tombstone (`AUTH_CENTRAL.md` §7), never because this answered `false` for a revoked grant.
/** Serves `AuthBackChannelService.userExists`. @internal */
export const findUserExists: AuthBackChannelEndpoint<UserExistsInput, AuthBackChannelUserExists> = async (input, { stores }) => {
  const found = await stores.users.findById(input.userId);
  return found.ok ? ok(ok({ exists: found.data !== null })) : err(found.error);
};
