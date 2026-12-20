import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import type { OtpState, OtpStateStore } from "../types";
import { authSecurityEventStatement } from "./events";
import { storeError, uuidKey } from "./rows";
import type { OtpBudgetLockRow, OtpGuessRow, OtpStateRow } from "./types";

function readOtpState(row: OtpStateRow): OtpState {
  return { token: row.token, attempts: row.attempts, issuedAt: row.issued_at, expiresAt: row.expires_at };
}

function spentState(row: OtpGuessRow | undefined): OtpState | null {
  if (row === undefined || row.spent === 0 || row.token === null || row.issued_at === null || row.expires_at === null) return null;
  return { token: row.token, attempts: row.attempts, issuedAt: row.issued_at, expiresAt: row.expires_at };
}

const columns = sql`auth_otp_state.token AS token, auth_otp_state.attempts AS attempts,
  auth_otp_state.issued_at AS issued_at, auth_otp_state.expires_at AS expires_at`;
const live = sql`FROM auth_otp_state JOIN auth_otp_budget ON auth_otp_budget.user_id = auth_otp_state.user_id`;

/** Creates the `OtpStateStore` over a SQL database. @public */
export function createOtpStateStore(db: D1Client): OtpStateStore {
  return {
    async issue(userId, state, cooldownMs, binding, budget, origin) {
      const key = uuidKey(userId);
      if (!key) return ok({ status: "refused" });
      const outcome = await db.batch<OtpBudgetLockRow>([
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key} AND expires_at <= ${state.issuedAt}`,
        sql`INSERT INTO auth_otp_budget (user_id, last_issued_at)
            SELECT ${key}, ${state.issuedAt}
            WHERE (SELECT COUNT(*) FROM auth_otp_state WHERE user_id = ${key} AND binding <> ${binding}) < ${budget.maxPending}
            ON CONFLICT (user_id) DO UPDATE SET last_issued_at = excluded.last_issued_at
              WHERE auth_otp_budget.last_issued_at <= ${state.issuedAt - cooldownMs}`,
        sql`INSERT INTO auth_otp_state (user_id, binding, token, issued_at, expires_at)
            SELECT ${key}, ${binding}, ${state.token}, ${state.issuedAt}, ${state.expiresAt}
            WHERE changes() > 0
              AND NOT EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ${key}
                              AND (locked_at IS NOT NULL OR failed_total >= ${budget.ceiling}))
            ON CONFLICT (user_id, binding) DO UPDATE
              SET token = excluded.token, issued_at = excluded.issued_at, expires_at = excluded.expires_at`,
        sql`UPDATE auth_otp_budget SET locked_at = ${state.issuedAt}
            WHERE user_id = ${key} AND locked_at IS NULL AND failed_total >= ${budget.ceiling} AND last_issued_at = ${state.issuedAt}`,
        authSecurityEventStatement(
          {
            userKey: key,
            type: "otp-locked",
            factorKind: "email-otp",
            sessionTokenHash: origin.sessionTokenHash,
            adminKey: null,
            at: state.issuedAt,
          },
          sql`changes() > 0`,
        ),
        sql`SELECT locked_at FROM auth_otp_budget WHERE user_id = ${key}`,
      ]);
      if (!outcome.ok) return err(storeError("otpState.issue", outcome.error));
      if ((outcome.data[2]?.rowsWritten ?? 0) > 0) return ok({ status: "issued" });
      const lockedAt = outcome.data[5]?.results[0]?.locked_at;
      return (outcome.data[1]?.rowsWritten ?? 0) > 0 && typeof lockedAt === "number"
        ? ok({ status: "locked", lockedAt })
        : ok({ status: "refused" });
    },

    async countAttempt(userId, at, budget, binding) {
      const key = uuidKey(userId);
      if (!key) return ok({ state: null, ceilingReached: false });
      const lapsed = at - budget.windowMs;
      const cap = budget.ceiling + (budget.maxPending + 1) * budget.maxAttempts;
      const outcome = await db.batch<OtpGuessRow>([
        sql`UPDATE auth_otp_budget SET failed_total = failed_total + 1
            WHERE user_id = ${key} AND failed_total < ${cap}
              AND EXISTS (SELECT 1 FROM auth_otp_state WHERE user_id = ${key} AND binding = ${binding} AND expires_at > ${at}
                          AND (window_started_at IS NULL
                               OR (window_started_at > ${lapsed} AND attempts < ${budget.maxAttempts})
                               OR (window_started_at <= ${lapsed} AND auth_otp_budget.failed_total < ${budget.ceiling})))`,
        sql`UPDATE auth_otp_state
            SET attempts = CASE WHEN window_started_at > ${lapsed} THEN attempts + 1 ELSE 1 END,
                window_started_at = CASE WHEN window_started_at > ${lapsed} THEN window_started_at ELSE ${at} END
            WHERE user_id = ${key} AND binding = ${binding} AND changes() > 0`,
        sql`SELECT changes() AS spent, token, attempts, issued_at, expires_at,
                   (SELECT failed_total >= ${budget.ceiling} FROM auth_otp_budget WHERE user_id = ${key}) AS ceiling_reached
            FROM auth_otp_state WHERE user_id = ${key} AND binding = ${binding} AND expires_at > ${at}`,
      ]);
      if (!outcome.ok) return err(storeError("otpState.countAttempt", outcome.error));
      const row = outcome.data[2]?.results[0];
      const state = spentState(row);
      return ok({ state, ceilingReached: state === null && row?.ceiling_reached === 1 });
    },

    async read(userId, at, binding) {
      const key = uuidKey(userId);
      if (!key) return ok(null);
      const outcome = await db.queryOne<OtpStateRow>(
        sql`SELECT ${columns} ${live}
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

    // Every admitted guess, the correct one included, added one to `failed_total`, so the wrong ones are one fewer.
    async clear(userId, at, guessFloor, origin) {
      const key = uuidKey(userId);
      if (!key) return ok(null);
      const outcome = await db.batch<{ guesses: number }>([
        sql`SELECT failed_total - 1 AS guesses FROM auth_otp_budget WHERE user_id = ${key}`,
        authSecurityEventStatement(
          { userKey: key, type: "factor-guesses", factorKind: "email-otp", sessionTokenHash: origin.sessionTokenHash, adminKey: null, at },
          sql`EXISTS (SELECT 1 FROM auth_otp_budget WHERE user_id = ${key} AND failed_total - 1 >= ${guessFloor})`,
        ),
        sql`DELETE FROM auth_otp_state WHERE user_id = ${key}`,
        sql`DELETE FROM auth_otp_budget WHERE user_id = ${key}`,
      ]);
      if (!outcome.ok) return err(storeError("otpState.clear", outcome.error));
      const guesses = outcome.data[0]?.results[0]?.guesses;
      return ok((outcome.data[1]?.rowsWritten ?? 0) > 0 && typeof guesses === "number" ? guesses : null);
    },

    async unlock(userId, lockedAt, at) {
      const key = uuidKey(userId);
      if (!key) return ok(false);
      const outcome = await db.batch([
        sql`UPDATE auth_otp_budget SET failed_total = 0, locked_at = NULL WHERE user_id = ${key} AND locked_at = ${lockedAt}`,
        authSecurityEventStatement(
          { userKey: key, type: "locks-cleared", factorKind: "email-otp", sessionTokenHash: null, adminKey: null, at },
          sql`changes() > 0`,
        ),
      ]);
      return outcome.ok ? ok((outcome.data[0]?.rowsWritten ?? 0) > 0) : err(storeError("otpState.unlock", outcome.error));
    },
  };
}
