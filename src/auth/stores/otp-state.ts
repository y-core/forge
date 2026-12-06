import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import type { OtpState, OtpStateStore } from "../types";
import { storeError, uuidKey } from "./rows";
import type { OtpStateRow } from "./types";

function readOtpState(row: OtpStateRow): OtpState {
  return { token: row.token, attempts: row.attempts, issuedAt: row.issued_at, expiresAt: row.expires_at };
}

const COLUMNS = sql`auth_otp_state.token AS token, auth_otp_budget.attempts AS attempts,
  auth_otp_state.issued_at AS issued_at, auth_otp_state.expires_at AS expires_at`;
const LIVE = sql`FROM auth_otp_state JOIN auth_otp_budget ON auth_otp_budget.user_id = auth_otp_state.user_id`;

/** Creates the `OtpStateStore` over a SQL database — both counters decided by the statement, never by a prior read. @public */
export function createOtpStateStore(db: D1Client): OtpStateStore {
  return {
    async issue(userId, state, cooldownMs, binding, maxPending) {
      const key = uuidKey(userId);
      if (!key) return ok(false);
      const outcome = await db.batch([
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key} AND expires_at <= ${state.issuedAt}`,
        sql`INSERT INTO auth_otp_budget (user_id, last_issued_at)
            SELECT ${key}, ${state.issuedAt}
            WHERE (SELECT COUNT(*) FROM auth_otp_state WHERE user_id = ${key} AND binding <> ${binding}) < ${maxPending}
            ON CONFLICT (user_id) DO UPDATE SET last_issued_at = excluded.last_issued_at
              WHERE auth_otp_budget.last_issued_at <= ${state.issuedAt - cooldownMs}`,
        sql`INSERT INTO auth_otp_state (user_id, binding, token, issued_at, expires_at)
            SELECT ${key}, ${binding}, ${state.token}, ${state.issuedAt}, ${state.expiresAt}
            WHERE changes() > 0
            ON CONFLICT (user_id, binding) DO UPDATE
              SET token = excluded.token, issued_at = excluded.issued_at, expires_at = excluded.expires_at`,
      ]);
      return outcome.ok ? ok((outcome.data[2]?.rowsWritten ?? 0) > 0) : err(storeError("otpState.issue", outcome.error));
    },

    async countAttempt(userId, maxAttempts, at, windowMs, binding) {
      const key = uuidKey(userId);
      if (!key) return ok(null);
      // The guess is spent in the statement that admits it, so N parallel guesses spend N of the
      // budget rather than each comparing against a count none of them has written yet.
      const lapsed = at - windowMs;
      const outcome = await db.batch<OtpStateRow>([
        sql`UPDATE auth_otp_budget
            SET attempts = CASE WHEN window_started_at > ${lapsed} THEN attempts + 1 ELSE 1 END,
                window_started_at = CASE WHEN window_started_at > ${lapsed} THEN window_started_at ELSE ${at} END
            WHERE user_id = ${key}
              AND (window_started_at IS NULL OR window_started_at <= ${lapsed} OR attempts < ${maxAttempts})
              AND EXISTS (SELECT 1 FROM auth_otp_state WHERE user_id = ${key} AND binding = ${binding} AND expires_at > ${at})`,
        sql`SELECT ${COLUMNS} ${LIVE}
            WHERE auth_otp_state.user_id = ${key} AND auth_otp_state.binding = ${binding}
              AND auth_otp_state.expires_at > ${at} AND changes() > 0`,
      ]);
      if (!outcome.ok) return err(storeError("otpState.countAttempt", outcome.error));
      const row = outcome.data[1]?.results[0];
      return ok(row ? readOtpState(row) : null);
    },

    async read(userId, at, binding) {
      const key = uuidKey(userId);
      if (!key) return ok(null);
      const outcome = await db.queryOne<OtpStateRow>(
        sql`SELECT ${COLUMNS} ${LIVE}
            WHERE auth_otp_state.user_id = ${key} AND auth_otp_state.binding = ${binding} AND auth_otp_state.expires_at > ${at}`,
      );
      return outcome.ok ? ok(outcome.data ? readOtpState(outcome.data) : null) : err(storeError("otpState.read", outcome.error));
    },

    async discard(userId, token) {
      const key = uuidKey(userId);
      if (!key) return ok();
      const outcome = await db.batch([
        sql`UPDATE auth_otp_budget SET last_issued_at = 0
            WHERE user_id = ${key}
              AND last_issued_at = (SELECT issued_at FROM auth_otp_state WHERE user_id = ${key} AND token = ${token})`,
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key} AND token = ${token}`,
      ]);
      return outcome.ok ? ok() : err(storeError("otpState.discard", outcome.error));
    },

    async clear(userId) {
      const key = uuidKey(userId);
      if (!key) return ok();
      const outcome = await db.batch([
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key}`,
        sql`DELETE FROM auth_otp_budget WHERE user_id = ${key}`,
      ]);
      return outcome.ok ? ok() : err(storeError("otpState.clear", outcome.error));
    },
  };
}
