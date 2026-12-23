import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../storage/db/types";
import { AUTH_FACTOR_GUESS_CEILING, AUTH_OTP_GUESS_CEILING } from "../config";
import type { AdminUserOutcome, AdminUserStore, AuthStoreResult, AuthUserPage } from "../types";
import { accessTokenRevocation } from "./access-tokens";
import { normalizeEmail } from "./email";
import { authSecurityEventStatement } from "./events";
import {
  actingAdmin,
  adminRefusal,
  authGuardedDeleteOutcome,
  isAppKeyDeleteRefusal,
  noAdminYet,
  notLastAdmin,
  pageLimit,
  readMaybe,
  readRow,
  readUser,
  storeError,
  uuidKey,
} from "./rows";
import { authSessionRevocation, authSessionRotation } from "./sessions";
import type { UserRow } from "./types";

function upperBound(prefix: string): string | null {
  const points = Array.from(prefix, (char) => char.codePointAt(0) ?? 0);
  while (points.length > 0) {
    const last = points.pop() ?? 0;
    if (last < 0x10ffff) return String.fromCodePoint(...points, last === 0xd7ff ? 0xe000 : last + 1);
  }
  return null;
}

interface GuardedWrite {
  readonly operation: string;
  readonly key: Uint8Array<ArrayBuffer>;
  readonly acting: SqlFragment;
}

async function stateRefusal(
  db: D1Client,
  { operation, key, acting }: GuardedWrite,
  held: SqlFragment,
  refused: AdminUserOutcome,
): Promise<AuthStoreResult<AdminUserOutcome>> {
  const found = await db.queryOne<{ acting: number; held: number | null }>(
    sql`SELECT ${acting} AS acting, (SELECT ${held} FROM auth_users WHERE id = ${key}) AS held`,
  );
  if (!found.ok) return err(storeError(operation, found.error));
  if (found.data?.acting === 0) return ok("actor-not-admin");
  if (!found.data || found.data.held === null) return ok("not-found");
  return ok(found.data.held === 1 ? "unchanged" : refused);
}

/** Creates the `AdminUserStore` over a SQL database — the surface that lists, searches, elevates, deactivates and deletes. @public */
export function createAdminUserStore(db: D1Client): AdminUserStore {
  return {
    async findById(id) {
      const key = uuidKey(id);
      if (!key) return ok(null);
      const outcome = await db.queryOne<UserRow>(sql`SELECT * FROM auth_users WHERE id = ${key}`);
      return outcome.ok ? readMaybe("adminUsers.findById", outcome.data, readUser) : err(storeError("adminUsers.findById", outcome.error));
    },

    async list(page: AuthUserPage = {}) {
      // Bytewise order on a UUIDv7 primary key *is* time order, so the cursor is the key itself and
      // no `created_at` index has to exist for a newest-first page to be cheap.
      const limit = pageLimit(page.limit);
      const cursor = page.after === undefined ? null : uuidKey(page.after);
      if (page.after !== undefined && !cursor) return ok([]);
      const fragment = cursor
        ? sql`SELECT * FROM auth_users WHERE id < ${cursor} ORDER BY id DESC LIMIT ${limit}`
        : sql`SELECT * FROM auth_users ORDER BY id DESC LIMIT ${limit}`;
      const outcome = await db.query<UserRow>(fragment);
      return outcome.ok ? readRow("adminUsers.list", () => outcome.data.map(readUser)) : err(storeError("adminUsers.list", outcome.error));
    },

    async search(query, page: AuthUserPage = {}) {
      const limit = pageLimit(page.limit);
      const from = normalizeEmail(query);
      const to = upperBound(from);
      const range = to === null ? sql`email_key >= ${from}` : sql`email_key >= ${from} AND email_key < ${to}`;
      const fragment =
        page.after === undefined
          ? sql`SELECT * FROM auth_users WHERE ${range} ORDER BY email_key LIMIT ${limit}`
          : sql`SELECT * FROM auth_users WHERE ${range} AND email_key > ${page.after} ORDER BY email_key LIMIT ${limit}`;
      const outcome = await db.query<UserRow>(fragment);
      return outcome.ok ? readRow("adminUsers.search", () => outcome.data.map(readUser)) : err(storeError("adminUsers.search", outcome.error));
    },

    async countAdmins() {
      const outcome = await db.queryOne<{ total: number }>(
        sql`SELECT COUNT(*) AS total FROM auth_users WHERE is_admin = 1 AND deactivated_at IS NULL`,
      );
      return outcome.ok ? ok(outcome.data?.total ?? 0) : err(storeError("adminUsers.countAdmins", outcome.error));
    },

    async claimFirstAdmin(id, at, rotation) {
      const key = uuidKey(id);
      if (!key) return ok("not-found");
      const written = await db.batch([
        sql`UPDATE auth_users SET is_admin = 1, updated_at = ${at} WHERE id = ${key} AND ${noAdminYet}`,
        authSecurityEventStatement(
          { userKey: key, type: "admin-granted", factorKind: null, sessionTokenHash: rotation?.replaces ?? null, adminKey: key, at },
          sql`changes() > 0`,
        ),
        ...(rotation === undefined ? [] : authSessionRotation(rotation, undefined, sql`changes() > 0`)),
      ]);
      if (!written.ok) return err(storeError("adminUsers.claimFirstAdmin", written.error));
      if ((written.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
      return adminRefusal(db, "adminUsers.claimFirstAdmin", key, "admin-exists");
    },

    async setAdmin({ id, isAdmin, at, adminId }) {
      const key = uuidKey(id);
      const admin = uuidKey(adminId);
      if (!key) return ok("not-found");
      if (!admin) return ok("actor-not-admin");
      const acting = actingAdmin(admin);
      const fragment = isAdmin
        ? sql`UPDATE auth_users SET is_admin = 1, updated_at = ${at} WHERE id = ${key} AND is_admin = 0 AND ${acting}`
        : sql`UPDATE auth_users SET is_admin = 0, updated_at = ${at} WHERE id = ${key} AND is_admin = 1 AND ${notLastAdmin} AND ${acting}`;
      const written = await db.batch([
        fragment,
        authSecurityEventStatement(
          { userKey: key, type: isAdmin ? "admin-granted" : "admin-revoked", factorKind: null, sessionTokenHash: null, adminKey: admin, at },
          sql`changes() > 0`,
        ),
      ]);
      if (!written.ok) return err(storeError("adminUsers.setAdmin", written.error));
      if ((written.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
      const write = { operation: "adminUsers.setAdmin", key, acting };
      return isAdmin ? stateRefusal(db, write, sql`is_admin = 1`, "unchanged") : stateRefusal(db, write, sql`is_admin = 0`, "last-admin-demote");
    },

    async setDeactivated({ id, deactivated, at, adminId }) {
      const key = uuidKey(id);
      const admin = uuidKey(adminId);
      if (!key) return ok("not-found");
      if (!admin) return ok("actor-not-admin");
      const acting = actingAdmin(admin);
      const write = { operation: "adminUsers.setDeactivated", key, acting };
      const event = authSecurityEventStatement(
        {
          userKey: key,
          type: deactivated ? "account-deactivated" : "account-reactivated",
          factorKind: null,
          sessionTokenHash: null,
          adminKey: admin,
          at,
        },
        sql`changes() > 0`,
      );
      if (!deactivated) {
        const written = await db.batch([
          sql`UPDATE auth_users SET deactivated_at = NULL, updated_at = ${at} WHERE id = ${key} AND deactivated_at IS NOT NULL AND ${acting}`,
          event,
        ]);
        if (!written.ok) return err(storeError("adminUsers.setDeactivated", written.error));
        if ((written.data[0]?.rowsWritten ?? 0) > 0) return ok("changed");
        return stateRefusal(db, write, sql`deactivated_at IS NULL`, "unchanged");
      }
      // The revocations run first, on the state the update is judged on: an administrator deactivating
      // their own account is no longer an acting one once the update has landed.
      const deactivates = sql`user_id IN (SELECT id FROM auth_users WHERE id = ${key} AND ${notLastAdmin} AND ${acting})`;
      const outcome = await db.batch([
        authSessionRevocation(key, null, deactivates),
        accessTokenRevocation(key, at, deactivates),
        sql`UPDATE auth_users SET deactivated_at = ${at}, updated_at = ${at} WHERE id = ${key} AND deactivated_at IS NULL AND ${notLastAdmin} AND ${acting}`,
        event,
      ]);
      if (!outcome.ok) return err(storeError("adminUsers.setDeactivated", outcome.error));
      if ((outcome.data[2]?.rowsWritten ?? 0) > 0) return ok("changed");
      return stateRefusal(db, write, sql`deactivated_at IS NOT NULL`, "last-admin-deactivate");
    },

    async remove({ id, adminId }) {
      const key = uuidKey(id);
      const admin = uuidKey(adminId);
      if (!key) return ok("not-found");
      if (!admin) return ok("actor-not-admin");
      const acting = actingAdmin(admin);
      const outcome = await db.batch<{ acting: number; present: number; removable: number }>([
        sql`SELECT ${acting} AS acting, (SELECT COUNT(*) FROM auth_users WHERE id = ${key}) AS present,
                   (SELECT COUNT(*) FROM auth_users WHERE id = ${key} AND ${notLastAdmin}) AS removable`,
        sql`DELETE FROM auth_users WHERE id = ${key} AND ${notLastAdmin} AND ${acting}`,
      ]);
      if (!outcome.ok) return isAppKeyDeleteRefusal(outcome.error) ? ok("referenced") : err(storeError("adminUsers.remove", outcome.error));
      const probe = outcome.data[0]?.results[0];
      if (probe?.acting === 0) return ok("actor-not-admin");
      return authGuardedDeleteOutcome("adminUsers.remove", probe, outcome.data.at(-1)?.rowsWritten ?? 0, "last-admin-delete");
    },

    async resetFactors({ id, at, adminId }) {
      const key = uuidKey(id);
      const admin = uuidKey(adminId);
      if (!key) return ok("not-found");
      if (!admin) return ok("actor-not-admin");
      const acting = actingAdmin(admin);
      const outcome = await db.batch<{ acting: number; present: number }>([
        sql`SELECT ${acting} AS acting, (SELECT COUNT(*) FROM auth_users WHERE id = ${key}) AS present`,
        authSecurityEventStatement(
          { userKey: key, type: "factors-reset", factorKind: null, sessionTokenHash: null, adminKey: admin, at },
          sql`EXISTS (SELECT 1 FROM auth_users WHERE id = ${key}) AND ${acting}`,
        ),
        sql`DELETE FROM auth_credentials WHERE user_id = ${key} AND ${acting}`,
        sql`DELETE FROM auth_factors WHERE user_id = ${key} AND ${acting}`,
        sql`DELETE FROM auth_recovery_codes WHERE user_id = ${key} AND ${acting}`,
        sql`UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ${key} AND ${acting}`,
        accessTokenRevocation(key, at, acting),
        authSessionRevocation(key, null, acting),
      ]);
      if (!outcome.ok) return err(storeError("adminUsers.resetFactors", outcome.error));
      const probe = outcome.data[0]?.results[0];
      if (probe?.acting === 0) return ok("actor-not-admin");
      return probe === undefined || probe.present === 0 ? ok("not-found") : ok("changed");
    },

    async clearLocks({ id, at, adminId }) {
      const key = uuidKey(id);
      const admin = uuidKey(adminId);
      if (!key) return ok("not-found");
      if (!admin) return ok("actor-not-admin");
      const acting = actingAdmin(admin);
      const otpLocked = sql`(locked_at IS NOT NULL OR failed_total >= ${AUTH_OTP_GUESS_CEILING})`;
      // The lock is stamped by the attempt after the one that reached the ceiling, so an app at the ceiling is locked already.
      const appLocked = sql`(locked_at IS NOT NULL
        OR (kind = ${"totp-app"} AND confirmed_at IS NOT NULL AND failed_total >= ${AUTH_FACTOR_GUESS_CEILING}))`;
      const locked = sql`(EXISTS (SELECT 1 FROM auth_factors WHERE user_id = ${key} AND ${appLocked})
        OR EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ${key} AND ${otpLocked}))`;
      const outcome = await db.batch<{ acting: number; present: number }>([
        sql`SELECT ${acting} AS acting, (SELECT COUNT(*) FROM auth_users WHERE id = ${key}) AS present`,
        authSecurityEventStatement(
          { userKey: key, type: "locks-cleared", factorKind: null, sessionTokenHash: null, adminKey: admin, at },
          sql`${locked} AND ${acting}`,
        ),
        sql`UPDATE auth_factors SET failed_total = 0, locked_at = NULL WHERE user_id = ${key} AND ${appLocked} AND ${acting}`,
        sql`UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ${key} AND ${otpLocked} AND ${acting}`,
      ]);
      if (!outcome.ok) return err(storeError("adminUsers.clearLocks", outcome.error));
      const probe = outcome.data[0]?.results[0];
      if (probe?.acting === 0) return ok("actor-not-admin");
      if (probe === undefined || probe.present === 0) return ok("not-found");
      return (outcome.data[1]?.rowsWritten ?? 0) > 0 ? ok("changed") : ok("unchanged");
    },
  };
}
