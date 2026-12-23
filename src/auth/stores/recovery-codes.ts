import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import { generateUuidv7Bytes } from "../../storage/db/uuid";
import type { RecoveryCodeStore } from "../types";
import { accessTokenRevocation } from "./access-tokens";
import { authSecurityEventStatement } from "./events";
import { authFactorGuessesRecorded, authFactorGuessStatements } from "./factors";
import { storeError, unknownOwner, uuidKey } from "./rows";
import { authOriginSessionLives, authSessionRevocation } from "./sessions";

// D1 binds at most 100 params per statement, and each staged row binds five.
const RECOVERY_CODE_INSERT_ROWS = 20;

/** Creates the `RecoveryCodeStore` over a SQL database — codes held only as their SHA-256, matched within their owner. @public */
export function createRecoveryCodeStore(db: D1Client): RecoveryCodeStore {
  return {
    async stage(userId, hashes, at) {
      const owner = uuidKey(userId);
      if (!owner) return err(unknownOwner("recoveryCodes.stage"));
      const chunks = Array.from({ length: Math.ceil(hashes.length / RECOVERY_CODE_INSERT_ROWS) }, (_, index) =>
        hashes.slice(index * RECOVERY_CODE_INSERT_ROWS, (index + 1) * RECOVERY_CODE_INSERT_ROWS),
      );
      const outcome = await db.batch([
        sql`DELETE FROM auth_recovery_codes WHERE user_id = ${owner} AND staged = 1`,
        ...chunks.map((chunk) => {
          const values = chunk
            .map((hash) => sql`(${generateUuidv7Bytes()}, ${owner}, ${hash}, 1, ${null}, ${at})`)
            .reduce((list, row) => sql`${list}, ${row}`);
          return sql`INSERT INTO auth_recovery_codes (id, user_id, code_hash, staged, used_at, created_at)
                VALUES ${values}`;
        }),
      ]);
      return outcome.ok ? ok(undefined) : err(storeError("recoveryCodes.stage", outcome.error));
    },

    async holdsStaged(userId, hash) {
      const owner = uuidKey(userId);
      if (!owner) return ok(false);
      const outcome = await db.queryOne<{ held: number }>(
        sql`SELECT 1 AS held FROM auth_recovery_codes WHERE user_id = ${owner} AND code_hash = ${hash} AND staged = 1`,
      );
      return outcome.ok ? ok(outcome.data !== null && outcome.data !== undefined) : err(storeError("recoveryCodes.holdsStaged", outcome.error));
    },

    async commit(userId, factorId, hash, at, origin) {
      const owner = uuidKey(userId);
      const key = uuidKey(factorId);
      if (!owner || !key) return err(unknownOwner("recoveryCodes.commit"));
      // Every write is conditioned on the staged set still holding the confirmed code, so a re-stage between the check and this batch
      // promotes nothing; the factor reset follows only a promotion that happened.
      const confirmed = sql`EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id = ${owner} AND staged = 1 AND code_hash = ${hash})
        AND ${authOriginSessionLives(owner, origin.sessionTokenHash)}`;
      const outcome = await db.batch([
        authSecurityEventStatement(
          {
            userKey: owner,
            type: "recovery-codes-issued",
            factorKind: "recovery-code",
            sessionTokenHash: origin.sessionTokenHash,
            adminKey: null,
            at,
          },
          confirmed,
        ),
        authSessionRevocation(owner, origin.sessionTokenHash, sql`changes() > 0`),
        sql`DELETE FROM auth_recovery_codes WHERE user_id = ${owner} AND staged = 0 AND ${confirmed}`,
        sql`UPDATE auth_recovery_codes SET staged = 0 WHERE user_id = ${owner} AND staged = 1 AND ${confirmed}`,
        sql`UPDATE auth_factors SET confirmed_at = COALESCE(confirmed_at, ${at}), failed_attempts = 0, updated_at = ${at}
            WHERE id = ${key} AND user_id = ${owner} AND changes() > 0`,
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError("recoveryCodes.commit", outcome.error));
    },

    async consume(userId, factorId, hash, at, guessFloor, origin) {
      const owner = uuidKey(userId);
      const key = uuidKey(factorId);
      if (!owner || !key) return ok({ consumed: false, guesses: null });
      const used = generateUuidv7Bytes();
      const spentHere = sql`EXISTS (SELECT 1 FROM auth_security_events WHERE id = ${used})`;
      const outcome = await db.batch<{ guesses: number }>([
        sql`UPDATE auth_recovery_codes SET used_at = ${at}
            WHERE user_id = ${owner} AND code_hash = ${hash} AND staged = 0 AND used_at IS NULL
              AND ${authOriginSessionLives(owner, origin.sessionTokenHash)}`,
        authSecurityEventStatement(
          {
            id: used,
            userKey: owner,
            type: "recovery-code-used",
            factorKind: "recovery-code",
            sessionTokenHash: origin.sessionTokenHash,
            adminKey: null,
            at,
          },
          sql`changes() > 0`,
        ),
        authSessionRevocation(owner, origin.sessionTokenHash, sql`changes() > 0`),
        sql`UPDATE auth_factors SET failed_attempts = 0 WHERE id = ${key} AND user_id = ${owner} AND ${spentHere}`,
        ...authFactorGuessStatements(owner, guessFloor, origin, at, spentHere),
        sql`UPDATE auth_factors SET failed_total = 0, locked_at = NULL
            WHERE user_id = ${owner} AND (failed_total > 0 OR locked_at IS NOT NULL) AND ${spentHere}`,
        accessTokenRevocation(owner, at, spentHere),
      ]);
      if (!outcome.ok) return err(storeError("recoveryCodes.consume", outcome.error));
      const guesses = authFactorGuessesRecorded(outcome.data[4]?.results[0], outcome.data[5]?.rowsWritten ?? 0);
      return ok({ consumed: outcome.data[0]?.rowsWritten === 1, guesses });
    },

    async remaining(userId) {
      const owner = uuidKey(userId);
      if (!owner) return ok(0);
      const outcome = await db.queryOne<{ remaining: number }>(
        sql`SELECT COUNT(*) AS remaining FROM auth_recovery_codes WHERE user_id = ${owner} AND staged = 0 AND used_at IS NULL`,
      );
      return outcome.ok ? ok(outcome.data?.remaining ?? 0) : err(storeError("recoveryCodes.remaining", outcome.error));
    },
  };
}
