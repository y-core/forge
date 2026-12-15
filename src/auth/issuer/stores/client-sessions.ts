import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { blobBytes, readAuthSession, readMaybe, storeError, unknownOwner, uuidKey } from "../../stores/rows";
import { authSessionResolvedColumns, authSessionBounds, authSessionLive, authSessionTouch, isAuthSessionTouchDue } from "../../stores/sessions";
import type { AuthSessionStoreOptions, ClientSessionResolvedRow } from "../../stores/types";
import type { AuthClientSessionResolved, AuthClientSessionStore } from "../types";

/** The statement deleting every child session the user `userKey` names holds for the client `clientKey` names. @internal */
export function buildAuthClientSessionSweep(userKey: Uint8Array<ArrayBuffer>, clientKey: Uint8Array<ArrayBuffer>): SqlFragment {
  return sql`DELETE FROM auth_client_sessions
             WHERE client_id = ${clientKey} AND parent_id IN (SELECT id FROM auth_sessions WHERE user_id = ${userKey})`;
}

function readClientSessionResolved(row: ClientSessionResolvedRow): AuthClientSessionResolved {
  return {
    ...readAuthSession(row),
    clientSession: {
      id: convertBytesToUuid(blobBytes(row.client_session_id)),
      signedInAt: row.client_signed_in_at,
      lastSeenAt: row.client_last_seen_at,
    },
    role: row.role,
  };
}

/** Creates the `AuthClientSessionStore` over a SQL database, holding each parent to the bounds `options` gives. @public */
export function createAuthClientSessionStore(db: D1Client, options: Required<AuthSessionStoreOptions>): AuthClientSessionStore {
  const bounds = authSessionBounds(options);
  return {
    async create(input) {
      const parentKey = uuidKey(input.parentId);
      const clientKey = uuidKey(input.clientId);
      if (!parentKey || !clientKey) return err(unknownOwner("clientSessions.create"));
      const outcome = await db.execute(
        sql`INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at)
            VALUES (${generateUuidv7Bytes()}, ${input.tokenHash}, ${clientKey}, ${parentKey}, ${input.signedInAt}, ${input.signedInAt})`,
      );
      return outcome.ok ? ok() : err(storeError("clientSessions.create", outcome.error));
    },

    async resolveForClient(tokenHash, clientId, at) {
      const clientKey = uuidKey(clientId);
      if (!clientKey) return ok(null);
      const outcome = await db.queryOne<ClientSessionResolvedRow>(
        sql`SELECT ${authSessionResolvedColumns}, auth_client_sessions.id AS client_session_id, auth_client_sessions.signed_in_at AS client_signed_in_at,
                   auth_client_sessions.last_seen_at AS client_last_seen_at, auth_client_grants.role
            FROM auth_client_sessions
            JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id
            JOIN auth_users ON auth_users.id = auth_sessions.user_id
            JOIN auth_clients ON auth_clients.id = auth_client_sessions.client_id
            JOIN auth_client_grants ON auth_client_grants.user_id = auth_sessions.user_id AND auth_client_grants.client_id = auth_client_sessions.client_id
            WHERE auth_client_sessions.token_hash = ${tokenHash} AND auth_client_sessions.client_id = ${clientKey}
              AND auth_clients.disabled_at IS NULL AND ${authSessionLive(bounds, at)}`,
      );
      if (!outcome.ok) return err(storeError("clientSessions.resolveForClient", outcome.error));
      const found = readMaybe("clientSessions.resolveForClient", outcome.data, readClientSessionResolved);
      if (!found.ok || found.data === null) return found;
      const parentDue = isAuthSessionTouchDue(bounds, found.data.session.lastSeenAt, at);
      const childDue = isAuthSessionTouchDue(bounds, found.data.clientSession.lastSeenAt, at);
      if (parentDue || childDue) {
        await db.batch([
          authSessionTouch(bounds, sql`id = ${uuidKey(found.data.session.id)}`, at),
          sql`UPDATE auth_client_sessions SET last_seen_at = ${at} WHERE token_hash = ${tokenHash} AND last_seen_at <= ${at - bounds.touchIntervalMs}`,
        ]);
      }
      return found;
    },

    async remove(tokenHash, clientId) {
      const clientKey = uuidKey(clientId);
      if (!clientKey) return ok(false);
      const outcome = await db.execute(sql`DELETE FROM auth_client_sessions WHERE token_hash = ${tokenHash} AND client_id = ${clientKey}`);
      return outcome.ok ? ok(outcome.data.rowsWritten > 0) : err(storeError("clientSessions.remove", outcome.error));
    },

    async removeParent(tokenHash, clientId, at) {
      const clientKey = uuidKey(clientId);
      if (!clientKey) return ok(false);
      const held = sql`auth_client_sessions.token_hash = ${tokenHash} AND auth_client_sessions.client_id = ${clientKey}`;
      // The event reads the parent through the child before the delete takes both, so it names the session and lands only where one goes.
      const outcome = await db.batch([
        sql`INSERT INTO auth_security_events (id, user_id, type, factor_kind, session_id, admin_id, at)
            SELECT ${generateUuidv7Bytes()}, auth_sessions.user_id, ${"sessions-revoked"}, NULL, auth_sessions.id, NULL, ${at}
            FROM auth_client_sessions JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id
            WHERE ${held}`,
        sql`DELETE FROM auth_sessions WHERE id = (SELECT parent_id FROM auth_client_sessions WHERE ${held})`,
      ]);
      return outcome.ok ? ok((outcome.data[1]?.rowsWritten ?? 0) > 0) : err(storeError("clientSessions.removeParent", outcome.error));
    },

    async removeForClient(member) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return ok(0);
      const outcome = await db.execute(buildAuthClientSessionSweep(userKey, clientKey));
      return outcome.ok ? ok(outcome.data.rowsWritten) : err(storeError("clientSessions.removeForClient", outcome.error));
    },
  };
}
