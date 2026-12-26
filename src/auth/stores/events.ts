import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../storage/db/types";
import { generateUuidv7Bytes } from "../../storage/db/uuid";
import type { AuthFleetEventPage, AuthSecurityEventStore, AuthUserPage } from "../types";
import { pageLimit, readRow, readSecurityEvent, storeError, uuidKey } from "./rows";
import type { AuthSecurityEventWrite, SecurityEventRow } from "./types";

/** The statement recording `event`, inserting its row only where `guard` holds. @internal */
export function authSecurityEventStatement(event: AuthSecurityEventWrite, guard: SqlFragment = sql`1`): SqlFragment {
  const session = event.sessionTokenHash === null ? sql`NULL` : sql`(SELECT id FROM auth_sessions WHERE token_hash = ${event.sessionTokenHash})`;
  return sql`INSERT INTO auth_security_events (id, user_id, type, factor_kind, session_id, admin_id, at)
             SELECT ${event.id ?? generateUuidv7Bytes()}, ${event.userKey}, ${event.type}, ${event.factorKind}, ${session}, ${event.adminKey}, ${event.at}
             WHERE ${guard}`;
}

/** The rows of an event table a fleet-wide `page` holds, its `after` already read into `cursor`. @internal */
export function authFleetEventMatch(page: AuthFleetEventPage, cursor: Uint8Array<ArrayBuffer> | null): SqlFragment {
  const before = cursor === null ? sql`1` : sql`id < ${cursor}`;
  return page.byAdmin ? sql`admin_id IS NOT NULL AND ${before}` : before;
}

/** Creates the `AuthSecurityEventStore` over a SQL database — the reading half; each mutation's own batch writes the rows. @public */
export function createSecurityEventStore(db: D1Client): AuthSecurityEventStore {
  return {
    async list(page = {}) {
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (page.after !== undefined && !cursor) return ok([]);
      const outcome = await db.query<SecurityEventRow>(
        sql`SELECT * FROM auth_security_events WHERE ${authFleetEventMatch(page, cursor)} ORDER BY id DESC LIMIT ${pageLimit(page.limit)}`,
      );
      return outcome.ok
        ? readRow("securityEvents.list", () => outcome.data.map(readSecurityEvent))
        : err(storeError("securityEvents.list", outcome.error));
    },

    async listByUser(userId, page: AuthUserPage = {}) {
      const key = uuidKey(userId);
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (!key || (page.after !== undefined && !cursor)) return ok([]);
      const limit = pageLimit(page.limit);
      const fragment = cursor
        ? sql`SELECT * FROM auth_security_events WHERE user_id = ${key} AND id < ${cursor} ORDER BY id DESC LIMIT ${limit}`
        : sql`SELECT * FROM auth_security_events WHERE user_id = ${key} ORDER BY id DESC LIMIT ${limit}`;
      const outcome = await db.query<SecurityEventRow>(fragment);
      return outcome.ok
        ? readRow("securityEvents.listByUser", () => outcome.data.map(readSecurityEvent))
        : err(storeError("securityEvents.listByUser", outcome.error));
    },
  };
}
