import { base64urlEncode } from "../../../crypto/primitives/base64";
import { sha256 } from "../../../crypto/primitives/digest";
import { err, ok } from "../../../result/result";
import type { D1Client } from "../../../storage/db/types";
import { challengePutStatement, challengeTakeStatement } from "../../stores/challenges";
import { ephemeralKey } from "../../stores/ephemera";
import { readRow, storeError } from "../../stores/rows";
import type { AuthCodeGrant, AuthCodeStore } from "../types";

/** How long an authorization code stays redeemable, in seconds; a hand-built `AuthCodeStore` holds its codes to the same. @public */
export const AUTH_CODE_TTL_SECONDS = 60;

const CODE_PREFIX = "auth:code";

// Keyed by the code's SHA-256, as a token is (`AUTH_FLOWS.md` §10), so a row read out of D1 or a backup
// names no code anyone could redeem.
/** The `auth_challenges` key a code is stored under: the base64url of its SHA-256 after the `auth:code` prefix. @internal */
export async function deriveAuthCodeKey(code: string): Promise<string> {
  return ephemeralKey(CODE_PREFIX, base64urlEncode(await sha256(code)));
}

/** Creates the `AuthCodeStore` over the `auth_challenges` table, keyed by each code's SHA-256 — `take` reads and spends in one statement. @public */
export function createAuthCodeStore(db: D1Client): AuthCodeStore {
  return {
    async put(code, grant) {
      const outcome = await db.execute(challengePutStatement(await deriveAuthCodeKey(code), JSON.stringify(grant), AUTH_CODE_TTL_SECONDS));
      return outcome.ok ? ok() : err(storeError("codes.put", outcome.error));
    },

    async take(code) {
      const outcome = await db.queryOne<{ value: string }>(challengeTakeStatement(await deriveAuthCodeKey(code)));
      if (!outcome.ok) return err(storeError("codes.take", outcome.error));
      const row = outcome.data;
      return row === null ? ok(null) : readRow("codes.take", () => JSON.parse(row.value) as AuthCodeGrant);
    },
  };
}
