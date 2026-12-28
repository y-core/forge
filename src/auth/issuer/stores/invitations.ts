import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { normalizeEmail } from "../../stores/email";
import { AUTH_PURGE_STEP_ROWS, purgeAuthStep } from "../../stores/ephemera";
import { blobBytes, pageLimit, readRow, storeError, toUuidOrNull, unknownOwner, uuidKey } from "../../stores/rows";
import type { ClientInvitationRow } from "../../stores/types";
import type { AuthStoreResult } from "../../types";
import type { AuthClientEventPurgeReport, AuthClientInvitation, AuthClientInvitationStore } from "../types";
import { clientAcceptsRole } from "./clients";
import { authClientEventStatement, runClientWrite } from "./events";

/** How long an invitation can be claimed, from when it was made: thirty days. @public */
export const AUTH_CLIENT_INVITATION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function readInvitation(row: ClientInvitationRow): AuthClientInvitation {
  return {
    id: convertBytesToUuid(blobBytes(row.id)),
    clientId: convertBytesToUuid(blobBytes(row.client_id)),
    email: row.email_key,
    role: row.role,
    adminId: toUuidOrNull(row.admin_id),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

interface InvitationDrop {
  readonly clientKey: Uint8Array<ArrayBuffer>;
  readonly userKey: Uint8Array<ArrayBuffer>;
  readonly adminKey: Uint8Array<ArrayBuffer> | null;
  readonly at: number;
}

/** The statements deleting the invitation to the client that the account's address holds and recording that, each only where `guard` holds, so a grant given or revoked directly leaves nothing to claim. @internal */
export function buildAuthClientInvitationDrop({ clientKey, userKey, adminKey, at }: InvitationDrop, guard: SqlFragment): SqlFragment[] {
  return [
    sql`DELETE FROM auth_client_invitations
        WHERE client_id = ${clientKey} AND email_key = (SELECT email_key FROM auth_users WHERE id = ${userKey}) AND ${guard}`,
    authClientEventStatement({ clientKey, userKey: null, adminKey, action: "invitation-canceled", at }, sql`changes() > 0`),
  ];
}

interface InvitationWrite {
  readonly clientKey: Uint8Array<ArrayBuffer>;
  /** The normalized address, or the subquery reading it off an account. */
  readonly emailKey: SqlFragment;
  readonly role: string;
  readonly adminKey: Uint8Array<ArrayBuffer> | null;
  readonly at: number;
}

/** The statements inviting an address in a role and recording that, each only where `guard` holds, leaving a live invitation in that role as it was. @internal */
export function buildAuthClientInvite({ clientKey, emailKey, role, adminKey, at }: InvitationWrite, guard: SqlFragment): SqlFragment[] {
  return [
    sql`INSERT INTO auth_client_invitations (id, client_id, email_key, role, admin_id, created_at, expires_at)
        SELECT ${generateUuidv7Bytes()}, ${clientKey}, ${emailKey}, ${role}, ${adminKey}, ${at}, ${at + AUTH_CLIENT_INVITATION_TTL_MS}
        WHERE NOT EXISTS (SELECT 1 FROM auth_client_invitations
                          WHERE client_id = ${clientKey} AND email_key = ${emailKey} AND role = ${role} AND expires_at > ${at})
          AND ${guard}
        ON CONFLICT (client_id, email_key) DO UPDATE SET id = excluded.id, role = excluded.role, admin_id = excluded.admin_id,
          created_at = excluded.created_at, expires_at = excluded.expires_at`,
    authClientEventStatement({ clientKey, userKey: null, adminKey, action: "invitation-added", at }, sql`changes() > 0`),
  ];
}

// An unverified account never proved it holds the address, so its deletion leaves whoever does their invitation.
/** The statement deleting every invitation the account's verified address holds, only where `guard` holds, so a deleted person who signs up again claims nothing. @internal */
export function buildAuthInvitationRemoval(userKey: Uint8Array<ArrayBuffer>, guard: SqlFragment): SqlFragment {
  // Naming every app lets SQLite search the unique `(client_id, email_key)` index, which `email_key` alone cannot.
  return sql`DELETE FROM auth_client_invitations
             WHERE client_id IN (SELECT id FROM auth_clients)
               AND email_key = (SELECT email_key FROM auth_users WHERE id = ${userKey} AND email_verified_at IS NOT NULL) AND ${guard}`;
}

/** Creates the `AuthClientInvitationStore` over a SQL database, recording each write's client event in the write's own batch; `AuthClientGrantStore.claimInvitation` is what turns an invitation into a grant. @public */
export function createAuthClientInvitationStore(db: D1Client): AuthClientInvitationStore {
  return {
    async invite({ clientId, email }, role, stamp) {
      const clientKey = uuidKey(clientId);
      if (!clientKey) return err(unknownOwner("clientInvitations.invite"));
      const { at } = stamp;
      const emailKey = sql`${normalizeEmail(email)}`;
      const accepted = clientAcceptsRole(clientKey, role);
      const outcome = await runClientWrite(db, "clientInvitations.invite", stamp, (adminKey, guard) => [
        ...buildAuthClientInvite({ clientKey, emailKey, role, adminKey, at }, sql`${accepted} AND ${guard}`),
        sql`SELECT ${accepted} AS accepted`,
      ]);
      if (!outcome.ok) return outcome;
      return ok((outcome.data[2]?.results[0] as { accepted?: number } | undefined)?.accepted === 1 ? "written" : "role-unlisted");
    },

    async listByClient(clientId, at, page = {}) {
      const clientKey = uuidKey(clientId);
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (!clientKey || (page.after !== undefined && !cursor)) return ok([]);
      const after = cursor === null ? sql`` : sql` AND id < ${cursor}`;
      const outcome = await db.query<ClientInvitationRow>(
        sql`SELECT * FROM auth_client_invitations
            WHERE client_id = ${clientKey} AND expires_at > ${at}${after} ORDER BY id DESC LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("clientInvitations.listByClient", () => outcome.data.map(readInvitation))
        : err(storeError("clientInvitations.listByClient", outcome.error));
    },

    async cancel({ clientId, id }, stamp) {
      const clientKey = uuidKey(clientId);
      const key = uuidKey(id);
      if (!clientKey || !key) return ok(false);
      const { at } = stamp;
      const outcome = await runClientWrite(db, "clientInvitations.cancel", stamp, (adminKey, guard) => [
        sql`DELETE FROM auth_client_invitations WHERE id = ${key} AND client_id = ${clientKey} AND expires_at > ${at} AND ${guard}`,
        authClientEventStatement({ clientKey, userKey: null, adminKey, action: "invitation-canceled", at }, sql`changes() > 0`),
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : outcome;
    },
  };
}

/** Deletes, in bounded steps, every invitation that expired at or before `at`, reporting how many went and whether any expired row remains. @public */
export async function purgeAuthClientInvitations(db: D1Client, at: number): Promise<AuthStoreResult<AuthClientEventPurgeReport>> {
  const purged = await purgeAuthStep(db, {
    table: "clientInvitations",
    operation: "clientInvitations.purge",
    rows: AUTH_PURGE_STEP_ROWS,
    statement: (limit) =>
      sql`DELETE FROM auth_client_invitations WHERE rowid IN
          (SELECT rowid FROM auth_client_invitations WHERE expires_at <= ${at} ORDER BY expires_at LIMIT ${limit}) RETURNING rowid`,
  });
  return purged.ok ? ok({ deleted: purged.data.deleted, complete: purged.data.complete }) : purged;
}
