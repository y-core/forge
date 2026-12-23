import { err, ok } from "../../../result/result";
import { sql } from "../../../storage/db/sql";
import type { D1Client } from "../../../storage/db/types";
import { convertBytesToUuid } from "../../../storage/db/uuid";
import { blobBytes, pageLimit, readRow, storeError } from "../../stores/rows";
import type { UserTombstoneRow } from "../../stores/types";
import type { AuthUserTombstone, AuthUserTombstoneStore } from "../types";

function readUserTombstone(row: UserTombstoneRow): AuthUserTombstone {
  return { seq: row.seq, userId: convertBytesToUuid(blobBytes(row.user_id)), deletedAt: row.deleted_at };
}

/** Creates the read-only `AuthUserTombstoneStore` over the deletion log the base schema's trigger writes. @public */
export function createAuthUserTombstoneStore(db: D1Client): AuthUserTombstoneStore {
  return {
    async listAfter(after, limit) {
      const outcome = await db.query<UserTombstoneRow>(
        sql`SELECT seq, user_id, deleted_at FROM auth_user_tombstones WHERE seq > ${Math.trunc(after)} ORDER BY seq LIMIT ${pageLimit(limit)}`,
      );
      return outcome.ok
        ? readRow("tombstones.listAfter", () => outcome.data.map(readUserTombstone))
        : err(storeError("tombstones.listAfter", outcome.error));
    },

    async locate(seq) {
      const outcome = await db.queryOne<{ oldest: number | null; newest: number | null; deleted_at: number | null }>(
        sql`SELECT (SELECT MIN(seq) FROM auth_user_tombstones) AS oldest, (SELECT MAX(seq) FROM auth_user_tombstones) AS newest,
              (SELECT deleted_at FROM auth_user_tombstones WHERE seq = ${Math.trunc(seq)}) AS deleted_at`,
      );
      if (!outcome.ok) return err(storeError("tombstones.locate", outcome.error));
      const row = outcome.data;
      return ok({ oldest: row?.oldest ?? 0, newest: row?.newest ?? 0, deletedAt: row?.deleted_at ?? null });
    },
  };
}
