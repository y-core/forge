import { err, ok } from "../../result/result";
import { sql } from "../../storage/db/sql";
import type { D1Client, SqlFragment } from "../../storage/db/types";
import type { AuthChallenge, ChallengeStore } from "../types";
import { assertEphemeralPrefix, ephemeralExpiry, ephemeralKey } from "./ephemera";
import { readRow, storeError } from "./rows";
import type { ChallengeStoreOptions } from "./types";

const DEFAULT_PREFIX = "auth:challenge";

/** The statement storing `value` under the prefixed `key` in `auth_challenges` for `ttlSeconds`, replacing any value already there. @internal */
export function challengePutStatement(key: string, value: string, ttlSeconds: number): SqlFragment {
  return sql`INSERT INTO auth_challenges (key, value, expires_at)
            VALUES (${key}, ${value}, ${ephemeralExpiry(ttlSeconds)})
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`;
}

// One statement, so two requests cannot each be handed the same value: whichever `DELETE`
// matches the row is the only one `RETURNING` answers a value to.
/** The statement deleting the unexpired row under the prefixed `key` and answering its `value`, so only one caller ever reads it. @internal */
export function challengeTakeStatement(key: string): SqlFragment {
  return sql`DELETE FROM auth_challenges WHERE key = ${key} AND expires_at > ${Date.now()} RETURNING value`;
}

/** Creates the `ChallengeStore` over a SQL database — `take` reads and spends in one statement. @public */
export function createChallengeStore(db: D1Client, options: ChallengeStoreOptions = {}): ChallengeStore {
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  assertEphemeralPrefix("createChallengeStore", prefix);

  return {
    async put(key, challenge, ttlSeconds) {
      const outcome = await db.execute(challengePutStatement(ephemeralKey(prefix, key), JSON.stringify(challenge), ttlSeconds));
      return outcome.ok ? ok() : err(storeError("challenges.put", outcome.error));
    },

    async take(key) {
      const outcome = await db.queryOne<{ value: string }>(challengeTakeStatement(ephemeralKey(prefix, key)));
      if (!outcome.ok) return err(storeError("challenges.take", outcome.error));
      const row = outcome.data;
      return row === null ? ok(null) : readRow("challenges.take", () => JSON.parse(row.value) as AuthChallenge);
    },

    async peek(key) {
      const outcome = await db.queryOne<{ value: string }>(
        sql`SELECT value FROM auth_challenges WHERE key = ${ephemeralKey(prefix, key)} AND expires_at > ${Date.now()}`,
      );
      if (!outcome.ok) return err(storeError("challenges.peek", outcome.error));
      const row = outcome.data;
      return row === null ? ok(null) : readRow("challenges.peek", () => JSON.parse(row.value) as AuthChallenge);
    },
  };
}
