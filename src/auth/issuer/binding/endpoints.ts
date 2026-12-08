import { err, ok } from "../../../result/result";
import { PKCE_METHOD, verifyPkceProof } from "../../clients/pkce";
import type {
  AuthBackChannelDeletions,
  AuthBackChannelErrorCode,
  AuthBackChannelRevoked,
  AuthBackChannelSession,
  AuthBackChannelUserExists,
} from "../../clients/types";
import { pageLimit } from "../../stores/rows";
import type { AuthClientSessionResolved } from "../types";
import type { AuthBackChannelEndpoint } from "./types";

function refused(code: AuthBackChannelErrorCode) {
  return ok(err(code));
}

// The owner's `isAdmin` is the auth host's own flag, never an app's: an app's administrator is a grant
// whose role is `admin` (`AUTH_CENTRAL.md` §4), so the flag is left out of the answer rather than misread there.
function describeChildSession(resolved: AuthClientSessionResolved): AuthBackChannelSession {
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
/** `token` — redeems a code with its verifier and redirect URI, and writes the app's child session under the code's parent. @internal */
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
  if (resolved.data === null) {
    const removed = await stores.clientSessions.remove(tokenHash, client.id);
    return removed.ok ? refused("invalid_grant") : removed;
  }
  return ok(ok(describeChildSession(resolved.data)));
};

interface SessionInput {
  readonly tokenHash: Uint8Array<ArrayBuffer>;
}

/** `resolve` — the child the hash names, only when this client holds it and its parent is live; `null` otherwise. @internal */
export const resolveChildSession: AuthBackChannelEndpoint<SessionInput, AuthBackChannelSession | null> = async (input, { client, stores, at }) => {
  const resolved = await stores.clientSessions.resolveForClient(input.tokenHash, client.id, at);
  if (!resolved.ok) return resolved;
  return ok(ok(resolved.data === null ? null : describeChildSession(resolved.data)));
};

/** `revoke` — deletes the child the hash names when this client holds it, answering whether one went. @internal */
export const revokeChildSession: AuthBackChannelEndpoint<SessionInput, AuthBackChannelRevoked> = async (input, { client, stores }) => {
  const removed = await stores.clientSessions.remove(input.tokenHash, client.id);
  return removed.ok ? ok(ok({ revoked: removed.data })) : removed;
};

interface DeletionsInput {
  readonly after: number;
  readonly limit?: number | undefined;
}

// `more` means a full page came back, so a feed that ends on a page boundary costs one empty pull. `oldest` is read
// after the page: a purge between the two can only raise it, which reports a gap that was not there, never hides one.
/** `deletions` — the tombstones after `after`, oldest first, with the cursor to pull from next and the oldest `seq` still held. @internal */
export const listDeletions: AuthBackChannelEndpoint<DeletionsInput, AuthBackChannelDeletions> = async ({ after, limit }, { stores }) => {
  const page = pageLimit(limit);
  const listed = await stores.tombstones.listAfter(after, page);
  if (!listed.ok) return listed;
  const oldest = await stores.tombstones.oldestSeq();
  if (!oldest.ok) return oldest;
  const deletions = listed.data;
  return ok(ok({ deletions, cursor: deletions.at(-1)?.seq ?? after, more: deletions.length === page, oldest: oldest.data }));
};

interface UserExistsInput {
  readonly userId: string;
}

// An account that is deactivated, or holds no grant for this client, still exists: an app removes a
// user's rows only for a tombstone (`AUTH_CENTRAL.md` §7), never because this answered `false` for a revoked grant.
/** `userExists` — whether the account the id names exists on the auth host. @internal */
export const findUserExists: AuthBackChannelEndpoint<UserExistsInput, AuthBackChannelUserExists> = async (input, { stores }) => {
  const found = await stores.users.findById(input.userId);
  return found.ok ? ok(ok({ exists: found.data !== null })) : err(found.error);
};
