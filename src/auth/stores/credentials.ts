import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client } from "../../storage/db/types";
import { convertBytesToUuid, generateUuidv7Bytes } from "../../storage/db/uuid";
import type { CredentialStore } from "../types";
import { authSecurityEventStatement } from "./events";
import { authFactorGuessesRecorded, authFactorGuessStatements, authRecoveryCascade, authSecondFactorRemains } from "./factors";
import { authGuardedDeleteOutcome, readCredential, readFactor, readMaybe, readRow, storeError, unknownOwner, uuidKey } from "./rows";
import { authOriginSessionLives, authSessionRevocation } from "./sessions";
import type { CredentialRow, FactorRow } from "./types";

/** Creates the `CredentialStore` over a SQL database — every write scoped to the credential's owner. @public */
export function createCredentialStore(db: D1Client): CredentialStore {
  return {
    async listByUser(userId) {
      const key = uuidKey(userId);
      if (!key) return ok([]);
      const outcome = await db.query<CredentialRow>(sql`SELECT * FROM auth_credentials WHERE user_id = ${key} ORDER BY id`);
      return outcome.ok
        ? readRow("credentials.listByUser", () => outcome.data.map(readCredential))
        : err(storeError("credentials.listByUser", outcome.error));
    },

    async findByCredentialId(credentialId) {
      const outcome = await db.queryOne<CredentialRow>(sql`SELECT * FROM auth_credentials WHERE credential_id = ${credentialId}`);
      return outcome.ok
        ? readMaybe("credentials.findByCredentialId", outcome.data, readCredential)
        : err(storeError("credentials.findByCredentialId", outcome.error));
    },

    async create(input, at, origin) {
      const owner = uuidKey(input.userId);
      if (!owner) return err(unknownOwner("credentials.create"));
      const idBytes = generateUuidv7Bytes();
      const transports = input.transports ?? [];
      // Read by every statement of the one batch, so a reset that ended the session first leaves this whole enrollment unwritten.
      const live = authOriginSessionLives(owner, origin.sessionTokenHash);
      const outcome = await db.batch<FactorRow>([
        sql`INSERT INTO auth_credentials (id, user_id, credential_id, public_key, algorithm, sign_count, transports, backup_eligible, backed_up, label, last_used_at, created_at, updated_at)
            SELECT ${idBytes}, ${owner}, ${input.credentialId}, ${input.publicKey}, ${input.algorithm}, ${input.signCount},
                   ${JSON.stringify(transports)}, ${input.backupEligible ? 1 : 0}, ${input.backedUp ? 1 : 0}, ${input.label ?? null}, ${null}, ${at}, ${at}
            WHERE ${live}`,
        authSecurityEventStatement(
          { userKey: owner, type: "factor-added", factorKind: "passkey", sessionTokenHash: origin.sessionTokenHash, adminKey: null, at },
          live,
        ),
        sql`INSERT INTO auth_factors (id, user_id, kind, confirmed_at, created_at, updated_at)
            SELECT ${generateUuidv7Bytes()}, ${owner}, ${"passkey"}, ${at}, ${at}, ${at}
            WHERE ${live}
            ON CONFLICT (user_id, kind) DO UPDATE SET confirmed_at = excluded.confirmed_at, updated_at = excluded.updated_at
            WHERE auth_factors.confirmed_at IS NULL`,
        authSessionRevocation(owner, origin.sessionTokenHash, live),
        sql`SELECT * FROM auth_factors WHERE user_id = ${owner} AND kind = ${"passkey"}`,
      ]);
      if (!outcome.ok) return err(storeError("credentials.create", outcome.error));
      if ((outcome.data[0]?.rowsWritten ?? 0) === 0) return ok({ status: "session-ended" });
      const credential = {
        id: convertBytesToUuid(idBytes),
        userId: input.userId,
        credentialId: input.credentialId,
        publicKey: input.publicKey,
        algorithm: input.algorithm,
        signCount: input.signCount,
        transports,
        backupEligible: input.backupEligible ?? false,
        backedUp: input.backedUp ?? false,
        label: input.label ?? null,
        lastUsedAt: null,
        createdAt: at,
        updatedAt: at,
      };
      return readRow("credentials.create", () => ({ status: "created", credential, factor: readFactor(outcome.data[4]?.results[0] as FactorRow) }));
    },

    async recordUse(id, signCount, backedUp, at, guessFloor, origin) {
      const key = uuidKey(id);
      if (!key) return ok({ used: false, guesses: null });
      const owner = sql`(SELECT user_id FROM auth_credentials WHERE id = ${key})`;
      const advances = sql`(sign_count < ${signCount} OR (sign_count = 0 AND ${signCount} = 0))`;
      const guessed = authFactorGuessStatements(
        owner,
        guessFloor,
        origin,
        at,
        sql`EXISTS (SELECT 1 FROM auth_credentials WHERE id = ${key} AND ${advances})`,
      );
      const outcome = await db.batch<{ guesses: number }>([
        ...guessed,
        sql`UPDATE auth_credentials SET sign_count = ${signCount}, backed_up = ${backedUp ? 1 : 0}, last_used_at = ${at}, updated_at = ${at}
            WHERE id = ${key} AND ${advances}`,
        sql`UPDATE auth_factors SET failed_total = 0, locked_at = NULL
            WHERE user_id = ${owner} AND (failed_total > 0 OR locked_at IS NOT NULL) AND changes() > 0`,
      ]);
      if (!outcome.ok) return err(storeError("credentials.recordUse", outcome.error));
      const used = (outcome.data[2]?.rowsWritten ?? 0) > 0;
      return ok({ used, guesses: authFactorGuessesRecorded(outcome.data[0]?.results[0], outcome.data[1]?.rowsWritten ?? 0) });
    },

    async relabel(id, userId, label, at) {
      const key = uuidKey(id);
      const owner = uuidKey(userId);
      if (!key || !owner) return ok(false);
      const outcome = await db.execute(
        sql`UPDATE auth_credentials SET label = ${label}, updated_at = ${at}
            WHERE id = ${key} AND user_id = ${owner}`,
      );
      return outcome.ok ? ok(outcome.data.rowsWritten > 0) : err(storeError("credentials.relabel", outcome.error));
    },

    async removeForUser(id, userId, at, origin, floor) {
      const key = uuidKey(id);
      const owner = uuidKey(userId);
      if (!key || !owner) return ok("not-found");
      const target = sql`id = ${key} AND user_id = ${owner} AND ${authOriginSessionLives(owner, origin.sessionTokenHash)}`;
      const lastPasskey = sql`kind = ${"passkey"} AND NOT EXISTS (SELECT 1 FROM auth_credentials WHERE user_id = ${owner} AND id != ${key})`;
      const removable = authSecondFactorRemains(owner, floor, lastPasskey);
      const held = sql`EXISTS (SELECT 1 FROM auth_credentials WHERE ${target}) AND ${removable}`;
      const outcome = await db.batch<{ present: number; removable: number }>([
        sql`SELECT (SELECT COUNT(*) FROM auth_credentials WHERE ${target}) AS present, ${removable} AS removable`,
        authSessionRevocation(owner, origin.sessionTokenHash, held),
        authSecurityEventStatement(
          { userKey: owner, type: "factor-removed", factorKind: "passkey", sessionTokenHash: origin.sessionTokenHash, adminKey: null, at },
          held,
        ),
        sql`DELETE FROM auth_credentials WHERE ${target} AND ${removable}`,
        sql`DELETE FROM auth_factors WHERE user_id = ${owner} AND kind = ${"passkey"}
            AND NOT EXISTS (SELECT 1 FROM auth_credentials WHERE user_id = ${owner})`,
        ...authRecoveryCascade(owner),
      ]);
      if (!outcome.ok) return err(storeError("credentials.removeForUser", outcome.error));
      return authGuardedDeleteOutcome(
        "credentials.removeForUser",
        outcome.data[0]?.results[0],
        outcome.data[3]?.rowsWritten ?? 0,
        "second-factor-required",
      );
    },
  };
}
