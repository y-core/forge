import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1BatchResult, D1Client, SqlFragment } from "../../../storage/db/types";
import { convertBytesToUuid, deriveUuidv7Floor, generateUuidv7Bytes } from "../../../storage/db/uuid";
import { AUTH_SECURITY_EVENT_TTL_MS } from "../../config";
import { AuthStoreError } from "../../errors";
import { resolveAuthLimit } from "../../limits";
import { AUTH_EVENT_TTL_MIN_MS, AUTH_PURGE_STEP_ROWS, purgeAuthStep } from "../../stores/ephemera";
import { authFleetEventMatch } from "../../stores/events";
import { actingAdmin, blobBytes, pageLimit, readRow, storeError, toUuidOrNull, uuidKey } from "../../stores/rows";
import type { ClientEventRow } from "../../stores/types";
import type { AuthStoreResult } from "../../types";
import type {
  AuthClientEvent,
  AuthClientEventAction,
  AuthClientEventPurgeOptions,
  AuthClientEventPurgeReport,
  AuthClientEventStore,
  AuthClientEventWrite,
  AuthClientWriteStamp,
} from "../types";

const AUTH_CLIENT_EVENT_ACTIONS: ReadonlySet<string> = new Set<AuthClientEventAction>([
  "client-created",
  "client-updated",
  "client-disabled",
  "client-enabled",
  "client-access-changed",
  "client-roles-changed",
  "secret-rotated",
  "secret-retired",
  "grant-added",
  "grant-role-changed",
  "grant-revoked",
  "grant-auto",
  "invitation-added",
  "invitation-canceled",
  "invitation-claimed",
]);

function readAction(value: string): AuthClientEventAction {
  if (!AUTH_CLIENT_EVENT_ACTIONS.has(value)) throw new TypeError("client event store: expected a known client event action");
  return value as AuthClientEventAction;
}

function readClientEvent(row: ClientEventRow): AuthClientEvent {
  return {
    id: convertBytesToUuid(blobBytes(row.id)),
    clientId: convertBytesToUuid(blobBytes(row.client_id)),
    userId: toUuidOrNull(row.user_id),
    adminId: toUuidOrNull(row.admin_id),
    action: readAction(row.action),
    at: row.at,
  };
}

/** Runs the batch `build` answers for a client, grant or invitation write, handing it the stamp's administrator and a guard every statement carries, and answers `forbidden` where that administrator no longer is one. @internal */
export async function runClientWrite(
  db: D1Client,
  operation: string,
  stamp: AuthClientWriteStamp,
  build: (adminKey: Uint8Array<ArrayBuffer> | null, guard: SqlFragment) => SqlFragment[],
): Promise<AuthStoreResult<readonly D1BatchResult[]>> {
  if (stamp.adminId === null) {
    const outcome = await db.batch(build(null, sql`1`));
    return outcome.ok ? ok(outcome.data) : err(storeError(operation, outcome.error));
  }
  const adminKey = uuidKey(stamp.adminId);
  if (adminKey === null) return err(new AuthStoreError("forbidden", operation));
  const acting = actingAdmin(adminKey);
  const outcome = await db.batch<{ acting: number }>([...build(adminKey, acting), sql`SELECT ${acting} AS acting`]);
  if (!outcome.ok) return err(storeError(operation, outcome.error));
  return outcome.data.at(-1)?.results[0]?.acting === 1 ? ok(outcome.data) : err(new AuthStoreError("forbidden", operation));
}

/** The statement recording `event`, inserting its row only where `guard` holds. @internal */
export function authClientEventStatement(event: AuthClientEventWrite, guard: SqlFragment = sql`1`): SqlFragment {
  return sql`INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at)
             SELECT ${generateUuidv7Bytes()}, ${event.clientKey}, ${event.userKey}, ${event.adminKey}, ${event.action}, ${event.at}
             WHERE ${guard}`;
}

/** Creates the `AuthClientEventStore` over a SQL database — the reading half; each client, grant and invitation write's own batch writes the rows. @public */
export function createAuthClientEventStore(db: D1Client): AuthClientEventStore {
  return {
    async list(page = {}) {
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (page.after !== undefined && !cursor) return ok([]);
      const outcome = await db.query<ClientEventRow & { readonly client_name: string }>(
        sql`SELECT *, (SELECT name FROM auth_clients WHERE auth_clients.id = client_id) AS client_name
            FROM auth_client_events WHERE ${authFleetEventMatch(page, cursor)} ORDER BY id DESC LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("clientEvents.list", () => outcome.data.map((row) => ({ ...readClientEvent(row), clientName: row.client_name })))
        : err(storeError("clientEvents.list", outcome.error));
    },

    async listByClient(clientId, page = {}) {
      const key = uuidKey(clientId);
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (!key || (page.after !== undefined && !cursor)) return ok([]);
      const after = cursor === null ? sql`` : sql` AND id < ${cursor}`;
      const outcome = await db.query<ClientEventRow>(
        sql`SELECT * FROM auth_client_events WHERE client_id = ${key}${after} ORDER BY id DESC LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("clientEvents.listByClient", () => outcome.data.map(readClientEvent))
        : err(storeError("clientEvents.listByClient", outcome.error));
    },
  };
}

/** Deletes, in bounded steps, every client event older than `eventTtlMs`, reporting how many went and whether any lapsed row remains. @public */
export async function purgeAuthClientEvents(
  db: D1Client,
  at: number,
  options: AuthClientEventPurgeOptions = {},
): Promise<AuthStoreResult<AuthClientEventPurgeReport>> {
  const eventTtlMs = resolveAuthLimit("purgeAuthClientEvents", "eventTtlMs", options.eventTtlMs, {
    fallback: AUTH_SECURITY_EVENT_TTL_MS,
    min: AUTH_EVENT_TTL_MIN_MS,
    unit: "millisecond",
    floor: "a record kept under thirty days is gone before an administrator reviews a change they did not make",
  });
  const floor = deriveUuidv7Floor(Math.max(0, at - eventTtlMs + 1));
  const purged = await purgeAuthStep(db, {
    table: "clientEvents",
    operation: "clientEvents.purge",
    rows: AUTH_PURGE_STEP_ROWS,
    statement: (limit) =>
      sql`DELETE FROM auth_client_events WHERE rowid IN (SELECT rowid FROM auth_client_events WHERE id < ${floor} ORDER BY id LIMIT ${limit}) RETURNING rowid`,
  });
  return purged.ok ? ok({ deleted: purged.data.deleted, complete: purged.data.complete }) : purged;
}
