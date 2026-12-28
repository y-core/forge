import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client } from "../../../storage/db/types";
import { convertBytesToUuid } from "../../../storage/db/uuid";
import { authLockedUserIds } from "../../stores/admin-users";
import { blobBytes, pageLimit, readRow, storeError, uuidKey, uuidKeySet } from "../../stores/rows";
import { authSessionBounds, authSessionLive } from "../../stores/sessions";
import type { AuthRequestServicesResolver } from "../../web/types";
import type { AuthIssuerConsoleStore } from "../types";

/** The most live sessions the console counts, of the deployment or of one app; a count of one more says there are more than this. @public */
export const AUTH_LIVE_SESSION_COUNT_CAP = 1000;

interface AccessRow {
  readonly user_id: unknown;
  readonly name: string;
  readonly role: string;
  readonly disabled_at: number | null;
}

interface SessionAppRow {
  readonly parent_id: unknown;
  readonly name: string;
}

interface OverviewRow {
  readonly users: number;
  readonly admins: number;
  readonly apps: number;
  readonly live_sessions: number;
  readonly pending_invitations: number;
  readonly locked_users: number;
}

interface FlaggedAppRow {
  readonly id: unknown;
  readonly name: string;
  readonly disabled: number;
  readonly previous_secret_live: number;
}

interface CountRow {
  readonly client_id: unknown;
  readonly held: number;
}

interface SessionRow {
  readonly id: unknown;
  readonly user_id: unknown;
  readonly email: string;
  readonly device: string | null;
  readonly last_seen_at: number;
}

function groupRows<Row, Entry>(
  rows: readonly Row[],
  keyOf: (row: Row) => unknown,
  entryOf: (row: Row) => Entry,
): ReadonlyMap<string, readonly Entry[]> {
  const grouped = new Map<string, Entry[]>();
  for (const row of rows) {
    const id = convertBytesToUuid(blobBytes(keyOf(row)));
    const held = grouped.get(id);
    if (held === undefined) grouped.set(id, [entryOf(row)]);
    else held.push(entryOf(row));
  }
  return grouped;
}

function readCounts(rows: readonly CountRow[] | undefined): ReadonlyMap<string, number> {
  if (rows === undefined) throw new TypeError("console store: expected a row of counts per app");
  return new Map(rows.map((row) => [convertBytesToUuid(blobBytes(row.client_id)), row.held]));
}

/** Creates the read-only `AuthIssuerConsoleStore`; `sessions` is the resolver the host's own pages use, so a session counts as live exactly where they admit it. @public */
export function createAuthIssuerConsoleStore(
  db: D1Client,
  sessions: Pick<AuthRequestServicesResolver, "absoluteLifetimeMs" | "idleTimeoutMs">,
): AuthIssuerConsoleStore {
  const bounds = authSessionBounds({ absoluteLifetimeMs: sessions.absoluteLifetimeMs, idleTimeoutMs: sessions.idleTimeoutMs });
  const countLimit = AUTH_LIVE_SESSION_COUNT_CAP + 1;
  return {
    async readOverview(at) {
      const outcome = await db.batch([
        sql`SELECT (SELECT COUNT(*) FROM auth_users) AS users,
              (SELECT COUNT(*) FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL) AS admins,
              (SELECT COUNT(*) FROM auth_clients) AS apps,
              (SELECT COUNT(*) FROM (SELECT 1 FROM auth_sessions JOIN auth_users ON auth_users.id = auth_sessions.user_id
                                     WHERE ${authSessionLive(bounds, at)} LIMIT ${countLimit})) AS live_sessions,
              (SELECT COUNT(*) FROM auth_client_invitations WHERE expires_at > ${at}) AS pending_invitations,
              (SELECT COUNT(DISTINCT user_id) FROM (${authLockedUserIds})) AS locked_users`,
        sql`SELECT id, name, disabled_at IS NOT NULL AS disabled, previous_secret_hash IS NOT NULL AS previous_secret_live
            FROM auth_clients WHERE disabled_at IS NOT NULL OR previous_secret_hash IS NOT NULL ORDER BY slug`,
      ]);
      if (!outcome.ok) return err(storeError("console.readOverview", outcome.error));
      return readRow("console.readOverview", () => {
        const counts = outcome.data[0]?.results[0] as OverviewRow | undefined;
        const flagged = outcome.data[1]?.results as FlaggedAppRow[] | undefined;
        if (counts === undefined || flagged === undefined) throw new TypeError("console store: expected a row of counts and a list of apps");
        return {
          users: counts.users,
          admins: counts.admins,
          apps: counts.apps,
          liveSessions: counts.live_sessions,
          pendingInvitations: counts.pending_invitations,
          lockedUsers: counts.locked_users,
          flaggedApps: flagged.map((row) => ({
            id: convertBytesToUuid(blobBytes(row.id)),
            name: row.name,
            disabled: row.disabled === 1,
            previousSecretLive: row.previous_secret_live === 1,
          })),
        };
      });
    },

    async listSessions(at, page = {}) {
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      const app = page.clientId === undefined ? null : uuidKey(page.clientId);
      if ((page.after !== undefined && !cursor) || (page.clientId !== undefined && !app)) return ok([]);
      const before = cursor === null ? sql`` : sql` AND auth_sessions.id < ${cursor}`;
      const under = app === null ? sql`` : sql` AND auth_sessions.id IN (SELECT parent_id FROM auth_client_sessions WHERE client_id = ${app})`;
      // `CROSS JOIN` holds SQLite to `auth_sessions` as the outer loop, whose id index already gives the order asked for.
      const outcome = await db.query<SessionRow>(
        sql`SELECT auth_sessions.id, auth_sessions.user_id, auth_users.email, auth_sessions.device, auth_sessions.last_seen_at
            FROM auth_sessions CROSS JOIN auth_users ON auth_users.id = auth_sessions.user_id
            WHERE ${authSessionLive(bounds, at)}${before}${under} ORDER BY auth_sessions.id DESC LIMIT ${pageLimit(page.limit)}`,
      );
      if (!outcome.ok) return err(storeError("console.listSessions", outcome.error));
      return readRow("console.listSessions", () =>
        outcome.data.map((row) => ({
          id: convertBytesToUuid(blobBytes(row.id)),
          userId: convertBytesToUuid(blobBytes(row.user_id)),
          email: row.email,
          device: row.device,
          lastSeenAt: row.last_seen_at,
        })),
      );
    },

    async countClients(at, clientIds) {
      const keys = uuidKeySet(clientIds);
      if (keys === null) return ok(new Map());
      // `CROSS JOIN` holds SQLite to the app's own sessions as the outer loop; table statistics can otherwise make it read every session.
      const outcome = await db.batch([
        sql`SELECT client_id, COUNT(*) AS held FROM auth_client_grants WHERE client_id IN ${keys} GROUP BY client_id`,
        sql`SELECT auth_clients.id AS client_id,
              (SELECT COUNT(*) FROM (SELECT DISTINCT auth_client_sessions.parent_id
                 FROM auth_client_sessions CROSS JOIN auth_sessions ON auth_sessions.id = auth_client_sessions.parent_id
                   CROSS JOIN auth_users ON auth_users.id = auth_sessions.user_id
                 WHERE auth_client_sessions.client_id = auth_clients.id AND ${authSessionLive(bounds, at)} LIMIT ${countLimit})) AS held
            FROM auth_clients WHERE auth_clients.id IN ${keys}`,
      ]);
      if (!outcome.ok) return err(storeError("console.countClients", outcome.error));
      return readRow("console.countClients", () => {
        const [members, live] = [0, 1].map((index) => readCounts(outcome.data[index]?.results as CountRow[] | undefined));
        return new Map(clientIds.map((id) => [id, { members: members?.get(id) ?? 0, liveSessions: live?.get(id) ?? 0 }]));
      });
    },

    async listAccess(userIds) {
      const keys = uuidKeySet(userIds);
      if (keys === null) return ok(new Map());
      const outcome = await db.query<AccessRow>(
        sql`SELECT auth_client_grants.user_id, auth_client_grants.role, auth_clients.name, auth_clients.disabled_at
            FROM auth_client_grants JOIN auth_clients ON auth_clients.id = auth_client_grants.client_id
            WHERE auth_client_grants.user_id IN ${keys} ORDER BY auth_clients.slug`,
      );
      if (!outcome.ok) return err(storeError("console.listAccess", outcome.error));
      return readRow("console.listAccess", () =>
        groupRows(
          outcome.data,
          (row) => row.user_id,
          (row) => ({ app: row.name, role: row.role, disabled: row.disabled_at !== null }),
        ),
      );
    },

    async listSessionApps(sessionIds) {
      const keys = uuidKeySet(sessionIds);
      if (keys === null) return ok(new Map());
      const outcome = await db.query<SessionAppRow>(
        sql`SELECT DISTINCT auth_client_sessions.parent_id, auth_clients.slug, auth_clients.name
            FROM auth_client_sessions JOIN auth_clients ON auth_clients.id = auth_client_sessions.client_id
            WHERE auth_client_sessions.parent_id IN ${keys} ORDER BY auth_clients.slug`,
      );
      if (!outcome.ok) return err(storeError("console.listSessionApps", outcome.error));
      return readRow("console.listSessionApps", () =>
        groupRows(
          outcome.data,
          (row) => row.parent_id,
          (row) => row.name,
        ),
      );
    },
  };
}
