import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client } from "../../../storage/db/types";
import { convertBytesToUuid } from "../../../storage/db/uuid";
import { blobBytes, pageLimit, readMaybe, readRow, storeError, unknownOwner, uuidKey } from "../../stores/rows";
import type { ClientGrantRow } from "../../stores/types";
import type { AuthClientGrant, AuthClientGrantStore } from "../types";
import { buildAuthClientSessionSweep } from "./client-sessions";

function readClientGrant(row: ClientGrantRow): AuthClientGrant {
  return {
    userId: convertBytesToUuid(blobBytes(row.user_id)),
    clientId: convertBytesToUuid(blobBytes(row.client_id)),
    role: row.role,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Creates the `AuthClientGrantStore` over a SQL database — revoking a grant signs its user out of that client everywhere. @public */
export function createAuthClientGrantStore(db: D1Client): AuthClientGrantStore {
  return {
    async put(member, role, at) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return err(unknownOwner("clientGrants.put"));
      const outcome = await db.execute(
        sql`INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at)
            VALUES (${userKey}, ${clientKey}, ${role}, ${at}, ${at})
            ON CONFLICT (user_id, client_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at`,
      );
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

    async revoke(member) {
      const userKey = uuidKey(member.userId);
      const clientKey = uuidKey(member.clientId);
      if (!userKey || !clientKey) return ok(false);
      const outcome = await db.batch([
        buildAuthClientSessionSweep(userKey, clientKey),
        sql`DELETE FROM auth_client_grants WHERE user_id = ${userKey} AND client_id = ${clientKey}`,
      ]);
      return outcome.ok ? ok((outcome.data[1]?.rowsWritten ?? 0) > 0) : err(storeError("clientGrants.revoke", outcome.error));
    },
  };
}
