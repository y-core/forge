import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid } from "../../../storage/db/uuid";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, unknownOwner, uuidKey } from "../../stores/rows";
import type { ClientGrantRow } from "../../stores/types";
import type { AuthClientGrant, AuthClientGrantStore } from "../types";
import { buildAuthClientSessionSweep } from "./client-sessions";
import { clientAcceptsRole } from "./clients";
import { authClientEventStatement, runClientWrite } from "./events";
import { buildAuthClientInvitationDrop, buildAuthClientInvite } from "./invitations";

function readClientGrant(row: ClientGrantRow): AuthClientGrant {
  return {
    userId: convertBytesToUuid(blobBytes(row.user_id)),
    clientId: convertBytesToUuid(blobBytes(row.client_id)),
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface GrantRemoval {
  readonly clientKey: Uint8Array<ArrayBuffer>;
  readonly userKey: Uint8Array<ArrayBuffer>;
  readonly adminKey: Uint8Array<ArrayBuffer> | null;
  readonly at: number;
}

function buildGrantRemoval({ clientKey, userKey, adminKey, at }: GrantRemoval, guard: SqlFragment): SqlFragment[] {
  return [
    buildAuthClientSessionSweep(userKey, clientKey, guard),
    sql`DELETE FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey} AND ${guard}`,
    authClientEventStatement({ clientKey, userKey, adminKey, action: "grant-revoked", at }, sql`changes() > 0`),
  ];
}

/** Creates the `AuthClientGrantStore` over a SQL database — revoking a grant signs its user out of that client everywhere, and each write records its client event in the same batch. @public */
export function createAuthClientGrantStore(db: D1Client): AuthClientGrantStore {
  return {
    async put(member, role, stamp) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return err(unknownOwner("clientGrants.put"));
      const heldBeforeUpsert = sql`SELECT 1 FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`;
      const action = sql`CASE WHEN EXISTS (${heldBeforeUpsert}) THEN 'grant-role-changed' ELSE 'grant-added' END`;
      const accepted = clientAcceptsRole(clientKey, role);
      const unverified = sql`EXISTS (SELECT 1 FROM auth_users AS owner WHERE owner.id = ${userKey} AND owner.email_verified_at IS NULL)`;
      const { at } = stamp;
      const outcome = await runClientWrite(db, "clientGrants.put", stamp, (adminKey, guard) => {
        const granting = sql`${accepted} AND NOT ${unverified} AND ${guard}`;
        const inviting = sql`${accepted} AND ${unverified} AND ${guard}`;
        const emailKey = sql`(SELECT email_key FROM auth_users WHERE id = ${userKey})`;
        return [
          authClientEventStatement(
            { clientKey, userKey, adminKey, action, at },
            sql`NOT EXISTS (${heldBeforeUpsert} AND role = ${role}) AND ${granting}`,
          ),
          sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
              SELECT ${userKey}, ${clientKey}, ${role}, ${at}, ${at} WHERE ${granting}
              ON CONFLICT (user_id, client_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at
                WHERE auth_client_grants.role <> excluded.role`,
          sql`SELECT ${accepted} AS accepted, ${unverified} AS unverified`,
          ...buildAuthClientInvitationDrop({ clientKey, userKey, adminKey, at }, granting),
          ...buildAuthClientInvite({ clientKey, emailKey, role, adminKey, at }, inviting),
          ...buildGrantRemoval({ clientKey, userKey, adminKey, at }, inviting),
        ];
      });
      if (!outcome.ok) return outcome;
      const decided = outcome.data[2]?.results[0] as { accepted?: number; unverified?: number } | undefined;
      if (decided?.accepted !== 1) return ok("role-unlisted");
      return ok(decided.unverified === 1 ? "invited" : "written");
    },

    async find(member) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return ok(null);
      const outcome = await db.queryOne<ClientGrantRow>(
        sql`SELECT * FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
      );
      return outcome.ok ? readMaybe("clientGrants.find", outcome.data, readClientGrant) : err(storeError("clientGrants.find", outcome.error));
    },

    async grantOpenDefault(member, at) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return err(unknownOwner("clientGrants.grantOpenDefault"));
      const outcome = await db.batch<ClientGrantRow>([
        sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
            SELECT ${userKey}, id, default_role, ${at}, ${at} FROM auth_clients
            WHERE id = ${clientKey} AND access_policy = 'open' AND disabled_at IS NULL
            ON CONFLICT (user_id, client_id) DO NOTHING`,
        authClientEventStatement({ clientKey, userKey, adminKey: null, action: "grant-auto", at }, sql`changes() > 0`),
        sql`SELECT * FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
      ]);
      if (!outcome.ok) return err(storeError("clientGrants.grantOpenDefault", outcome.error));
      return readMaybe("clientGrants.grantOpenDefault", outcome.data[2]?.results[0], readClientGrant);
    },

    async claimInvitation(member, at) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return ok(null);
      const outcome = await db.batch<ClientGrantRow>([
        sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
            SELECT auth_users.id, auth_clients.id, auth_client_invitations.role, ${at}, ${at}
            FROM auth_client_invitations
              JOIN auth_users ON auth_users.email_key = auth_client_invitations.email_key
              JOIN auth_clients ON auth_clients.id = auth_client_invitations.client_id
            WHERE auth_client_invitations.client_id = ${clientKey} AND auth_client_invitations.expires_at > ${at}
              AND auth_users.id = ${userKey} AND auth_users.email_verified_at IS NOT NULL AND auth_clients.disabled_at IS NULL
            ON CONFLICT (user_id, client_id) DO NOTHING`,
        authClientEventStatement({ clientKey, userKey, adminKey: null, action: "invitation-claimed", at }, sql`changes() > 0`),
        sql`DELETE FROM auth_client_invitations
            WHERE client_id = ${clientKey} AND email_key = (SELECT email_key FROM auth_users WHERE id = ${userKey}) AND changes() > 0`,
        sql`SELECT * FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
      ]);
      if (!outcome.ok) return err(storeError("clientGrants.claimInvitation", outcome.error));
      return readMaybe("clientGrants.claimInvitation", outcome.data[3]?.results[0], readClientGrant);
    },

    async listByUser(userId, page = {}) {
      const userKey = uuidKey(userId);
      if (!userKey) return ok([]);
      const afterKey = page.after === undefined ? null : uuidKey(page.after);
      if (page.after !== undefined && !afterKey) return ok([]);
      const after = afterKey === null ? sql`` : sql` AND client_id > ${afterKey}`;
      const outcome = await db.query<ClientGrantRow>(
        sql`SELECT * FROM auth_client_grants WHERE user_id = ${userKey}${after} ORDER BY client_id LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("clientGrants.listByUser", () => outcome.data.map(readClientGrant))
        : err(storeError("clientGrants.listByUser", outcome.error));
    },

    async listByClient(clientId, page = {}) {
      const clientKey = uuidKey(clientId);
      if (!clientKey) return ok([]);
      const afterKey = page.after === undefined ? null : uuidKey(page.after);
      if (page.after !== undefined && !afterKey) return ok([]);
      const after = afterKey === null ? sql`` : sql` AND user_id > ${afterKey}`;
      const outcome = await db.query<ClientGrantRow>(
        sql`SELECT * FROM auth_client_grants WHERE client_id = ${clientKey}${after} ORDER BY user_id LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("clientGrants.listByClient", () => outcome.data.map(readClientGrant))
        : err(storeError("clientGrants.listByClient", outcome.error));
    },

    async revoke(member, stamp) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return ok(false);
      const outcome = await runClientWrite(db, "clientGrants.revoke", stamp, (adminKey, guard) => [
        ...buildGrantRemoval({ clientKey, userKey, adminKey, at: stamp.at }, guard),
        ...buildAuthClientInvitationDrop({ clientKey, userKey, adminKey, at: stamp.at }, guard),
      ]);
      return outcome.ok ? ok((outcome.data[1]?.rowsWritten ?? 0) > 0) : outcome;
    },
  };
}
