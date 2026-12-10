import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client } from "../../../storage/db/types";
import { convertBytesToUuid } from "../../../storage/db/uuid";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, unknownOwner, uuidKey } from "../../stores/rows";
import type { ClientGrantRow } from "../../stores/types";
import type { AuthClientGrant, AuthClientGrantStore } from "../types";
import { buildAuthClientSessionSweep } from "./client-sessions";
import { authClientEventStatement, stampAdminKey } from "./events";

function readClientGrant(row: ClientGrantRow): AuthClientGrant {
  return {
    userId: convertBytesToUuid(blobBytes(row.user_id)),
    clientId: convertBytesToUuid(blobBytes(row.client_id)),
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Creates the `AuthClientGrantStore` over a SQL database — revoking a grant signs its user out of that client everywhere, and each write records its client event in the same batch. @public */
export function createAuthClientGrantStore(db: D1Client): AuthClientGrantStore {
  return {
    async put(member, role, stamp) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      const adminKey = stampAdminKey(stamp);
      if (!userKey || !clientKey || adminKey === undefined) return err(unknownOwner("clientGrants.put"));
      const heldBeforeUpsert = sql`SELECT 1 FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`;
      const action = sql`CASE WHEN EXISTS (${heldBeforeUpsert}) THEN 'grant-role-changed' ELSE 'grant-added' END`;
      const outcome = await db.batch([
        authClientEventStatement({ clientKey, userKey, adminKey, action, at: stamp.at }, sql`NOT EXISTS (${heldBeforeUpsert} AND role = ${role})`),
        sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
            VALUES (${userKey}, ${clientKey}, ${role}, ${stamp.at}, ${stamp.at})
            ON CONFLICT (user_id, client_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at`,
      ]);
      return outcome.ok ? ok() : err(storeError("clientGrants.put", outcome.error));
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

    async ensure(member, role, stamp) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      const adminKey = stampAdminKey(stamp);
      if (!userKey || !clientKey || adminKey === undefined) return err(unknownOwner("clientGrants.ensure"));
      const outcome = await db.batch<ClientGrantRow>([
        sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
            VALUES (${userKey}, ${clientKey}, ${role}, ${stamp.at}, ${stamp.at})
            ON CONFLICT (user_id, client_id) DO NOTHING`,
        authClientEventStatement({ clientKey, userKey, adminKey, action: "grant-added", at: stamp.at }, sql`changes() > 0`),
        sql`SELECT * FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
      ]);
      if (!outcome.ok) return err(storeError("clientGrants.ensure", outcome.error));
      const [written, , read] = outcome.data;
      return readRow("clientGrants.ensure", () => {
        const row = read?.results[0];
        if (row === undefined) throw new TypeError("client grant store: expected the ensured grant to read back");
        return { grant: readClientGrant(row), created: (written?.rowsWritten ?? 0) > 0 };
      });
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
      const adminKey = stampAdminKey(stamp);
      if (!userKey || !clientKey || adminKey === undefined) return ok(false);
      const outcome = await db.batch([
        buildAuthClientSessionSweep(userKey, clientKey),
        sql`DELETE FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
        authClientEventStatement({ clientKey, userKey, adminKey, action: "grant-revoked", at: stamp.at }, sql`changes() > 0`),
      ]);
      return outcome.ok ? ok((outcome.data[1]?.rowsWritten ?? 0) > 0) : err(storeError("clientGrants.revoke", outcome.error));
    },
  };
}
