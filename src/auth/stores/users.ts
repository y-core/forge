import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import { generateUuidv7Bytes } from "../../storage/db/uuid";
import type { UserStore } from "../types";
import { accessTokenRevocation } from "./access-tokens";
import { authSecurityEventStatement } from "./events";
import { readMaybe, readUser, storeError, uuidKey } from "./rows";
import { authSessionRevocation } from "./sessions";
import type { UserRow } from "./types";

/** Creates the `UserStore` over a SQL database. @public */
export function createUserStore(db: D1Client): UserStore {
  return {
    async findById(id) {
      const key = uuidKey(id);
      if (!key) return ok(null);
      const outcome = await db.queryOne<UserRow>(sql`SELECT * FROM auth_users WHERE id = ${key}`);
      return outcome.ok ? readMaybe("users.findById", outcome.data, readUser) : err(storeError("users.findById", outcome.error));
    },

    async findByEmailKey(emailKey) {
      const outcome = await db.queryOne<UserRow>(sql`SELECT * FROM auth_users WHERE email_key = ${emailKey}`);
      return outcome.ok ? readMaybe("users.findByEmailKey", outcome.data, readUser) : err(storeError("users.findByEmailKey", outcome.error));
    },

    async findByWebAuthnId(webauthnId) {
      const outcome = await db.queryOne<UserRow>(sql`SELECT * FROM auth_users WHERE webauthn_id = ${webauthnId}`);
      return outcome.ok ? readMaybe("users.findByWebAuthnId", outcome.data, readUser) : err(storeError("users.findByWebAuthnId", outcome.error));
    },

    async create(input, at) {
      const idBytes = generateUuidv7Bytes();
      const row: UserRow = {
        id: idBytes,
        email: input.email,
        email_key: input.emailKey,
        email_verified_at: input.emailVerifiedAt ?? null,
        webauthn_id: null,
        is_admin: input.isAdmin ? 1 : 0,
        deactivated_at: null,
        created_at: at,
        updated_at: at,
        email_change_requested_at: null,
      };
      const outcome = await db.execute(
        sql`INSERT INTO auth_users (id, email, email_key, email_verified_at, is_admin, created_at, updated_at)
            VALUES (${idBytes}, ${row.email}, ${row.email_key}, ${row.email_verified_at}, ${row.is_admin}, ${at}, ${at})`,
      );
      return outcome.ok ? ok(readUser(row)) : err(storeError("users.create", outcome.error));
    },

    async setWebAuthnIdIfAbsent(id, webauthnId, at) {
      const key = uuidKey(id);
      if (!key) return ok(null);
      // Whichever request won, the row now carries a handle, so the read reports one rather than
      // deciding anything: a concurrent minter's handle is the answer, not a conflict.
      const outcome = await db.batch<UserRow>([
        sql`UPDATE auth_users SET webauthn_id = ${webauthnId}, updated_at = ${at} WHERE id = ${key} AND webauthn_id IS NULL`,
        sql`SELECT * FROM auth_users WHERE id = ${key}`,
      ]);
      return outcome.ok
        ? readMaybe("users.setWebAuthnIdIfAbsent", outcome.data[1]?.results[0], readUser)
        : err(storeError("users.setWebAuthnIdIfAbsent", outcome.error));
    },

    async markEmailVerified(id, emailKey, at) {
      const key = uuidKey(id);
      if (!key) return ok(false);
      const outcome = await db.execute(
        sql`UPDATE auth_users SET email_verified_at = ${at}, updated_at = ${at} WHERE id = ${key} AND email_key = ${emailKey} AND deactivated_at IS NULL`,
      );
      return outcome.ok ? ok(outcome.data.rowsWritten > 0) : err(storeError("users.markEmailVerified", outcome.error));
    },

    async changeEmail(id, email, emailKey, at, held) {
      const key = uuidKey(id);
      if (!key) return ok(false);
      const moved = sql`EXISTS (SELECT 1 FROM auth_users WHERE id = ${key} AND email_key = ${emailKey} AND email_change_requested_at = ${held.requestedAt} AND email_verified_at = ${at})`;
      const outcome = await db.batch([
        sql`UPDATE auth_users SET email = ${email}, email_key = ${emailKey}, email_verified_at = ${at}, updated_at = ${at}
            WHERE id = ${key} AND email_key = ${held.emailKey} AND email_change_requested_at = ${held.requestedAt} AND deactivated_at IS NULL`,
        authSecurityEventStatement(
          { userKey: key, type: "email-changed", factorKind: null, sessionTokenHash: null, adminKey: null, at },
          sql`changes() > 0`,
        ),
        authSessionRevocation(key, null, sql`changes() > 0`),
        accessTokenRevocation(key, at, moved),
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key} AND ${moved}`,
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError("users.changeEmail", outcome.error));
    },

    async claimEmailChange(id, at, cooldownMs) {
      const key = uuidKey(id);
      if (!key) return ok(false);
      const outcome = await db.execute(
        sql`UPDATE auth_users SET email_change_requested_at = ${at}
            WHERE id = ${key} AND deactivated_at IS NULL AND (email_change_requested_at IS NULL OR email_change_requested_at <= ${at - cooldownMs})`,
      );
      return outcome.ok ? ok(outcome.data.rowsWritten > 0) : err(storeError("users.claimEmailChange", outcome.error));
    },
  };
}
