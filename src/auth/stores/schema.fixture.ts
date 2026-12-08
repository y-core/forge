import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { openBunD1 } from "../../testing/d1/bun";
import type { TestD1 } from "../../testing/d1/bun";

/** The auth schema on a private `bun:sqlite` database, foreign keys enforced, with a way to sign a user up. @internal */
export interface AuthSqlite {
  readonly client: D1Client;
  readonly d1: TestD1;
  signUp(userId: string): Promise<void>;
  dispose(): Promise<void>;
}

/** Opens `schema.sql` as the one migration of a fresh in-memory D1, so a store runs its own statements against the shipped DDL. @internal */
export async function openAuthSqlite(): Promise<AuthSqlite> {
  const root = mkdtempSync(join(tmpdir(), "forge-auth-schema-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth.sql"), readFileSync(new URL("../schema.sql", import.meta.url)));
  const d1 = await openBunD1({ root, migrations: "migrations" });
  const client = createD1Client(d1.binding, { logger: nullLogger });
  return {
    client,
    d1,
    async signUp(userId) {
      const email = `${userId}@example.test`;
      await d1.binding
        .prepare("INSERT INTO auth_users (id, email, email_key, created_at, updated_at) VALUES (?, ?, ?, 0, 0)")
        .bind(convertUuidToBytes(userId), email, email)
        .run();
    },
    async dispose() {
      await d1.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
