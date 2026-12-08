import { err, ok } from "../../result/result";
import { AUTH_OTP_UNLOCK_TTL_MS } from "../config";
import { decodeAuthOtpUnlockToken } from "../factors/email-otp-unlock";
import { authNonceTtlSeconds, deriveAuthNonceKey } from "../keys/token";
import type { AuthOtpUnlockFlow, AuthOtpUnlockOptions } from "./types";

/** Builds the email-code unlock flow. It produces no `Response` and touches no `Session` — `auth/web` owns both. @public */
export function createOtpUnlockFlow(options: AuthOtpUnlockOptions): AuthOtpUnlockFlow {
  return {
    async inspect(token, at) {
      const link = await decodeAuthOtpUnlockToken(options.keys, token, at);
      return link.ok ? ok() : link;
    },

    async confirm(token, at) {
      const link = await decodeAuthOtpUnlockToken(options.keys, token, at);
      if (!link.ok) return link;

      const nonce = await deriveAuthNonceKey(options.keys, token);
      if (!nonce.ok) return err("unrecognized");
      const fresh = await options.nonces.markConsumed(nonce.data, authNonceTtlSeconds(AUTH_OTP_UNLOCK_TTL_MS));
      if (!fresh.ok) return err("unavailable");
      if (!fresh.data) return err("consumed");

      const unlocked = await options.state.unlock(link.data.userId, link.data.lockedAt, at);
      if (!unlocked.ok) return err("unavailable");
      return unlocked.data ? ok({ userId: link.data.userId }) : err("stale");
    },
  };
}
