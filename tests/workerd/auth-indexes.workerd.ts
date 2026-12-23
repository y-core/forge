import { expect, test } from "@playwright/test";

import { createAccessTokenStore } from "../../src/auth/stores/access-tokens";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { createCredentialStore } from "../../src/auth/stores/credentials";
import { purgeAuthEphemera } from "../../src/auth/stores/ephemera";
import { createSecurityEventStore } from "../../src/auth/stores/events";
import { createFactorStore } from "../../src/auth/stores/factors";
import { createIdentityLinkStore } from "../../src/auth/stores/identity-links";
import { createRecoveryCodeStore } from "../../src/auth/stores/recovery-codes";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createUserStore } from "../../src/auth/stores/users";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Client, SqlFragment } from "../../src/storage/db/types";
import { generateUuidv7 } from "../../src/storage/db/uuid";
import { explainPlan, hasTableScan, hasIndexLookup } from "../../src/testing/d1/plan";
import { type TestD1 } from "../../src/testing/d1/types";
import { openAuthD1 } from "./auth-d1.fixture";

let db: TestD1;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  db = await openAuthD1();
});

test.afterAll(async () => {
  await db?.dispose();
});

function recordingClient(inner: D1Client): { client: D1Client; fragments: SqlFragment[] } {
  const fragments: SqlFragment[] = [];
  const client: D1Client = {
    batch(batch, options) {
      fragments.push(...batch);
      return inner.batch(batch, options);
    },
    execute(fragment, options) {
      fragments.push(fragment);
      return inner.execute(fragment, options);
    },
    query(fragment) {
      fragments.push(fragment);
      return inner.query(fragment);
    },
    queryOne(fragment) {
      fragments.push(fragment);
      return inner.queryOne(fragment);
    },
  };
  return { client, fragments };
}

async function preparedBy(d1: TestD1, run: (client: D1Client) => Promise<unknown>): Promise<SqlFragment[]> {
  const { client, fragments } = recordingClient(createD1Client(d1.binding));
  await run(client);
  return fragments;
}

const lookups: { title: string; run: (client: D1Client) => Promise<unknown>; at: number; index: string; ordered?: true }[] = [
  {
    title: "users.findByEmailKey reaches its row through auth_users_email_key",
    run: (c) => createUserStore(c).findByEmailKey("ada@example.com"),
    at: 0,
    index: "auth_users_email_key",
  },
  {
    title: "users.findById reaches its row through sqlite_autoindex_auth_users_1",
    run: (c) => createUserStore(c).findById(generateUuidv7()),
    at: 0,
    index: "sqlite_autoindex_auth_users_1",
  },
  {
    title: "adminUsers.findById reaches its row through sqlite_autoindex_auth_users_1",
    run: (c) => createAdminUserStore(c).findById(generateUuidv7()),
    at: 0,
    index: "sqlite_autoindex_auth_users_1",
  },
  {
    title: "adminUsers.search reaches its rows in page order through auth_users_email_key",
    run: (c) => createAdminUserStore(c).search("ada"),
    at: 0,
    index: "auth_users_email_key",
    ordered: true,
  },
  {
    title: "adminUsers.search with an empty term reaches its rows in page order through auth_users_email_key",
    run: (c) => createAdminUserStore(c).search(""),
    at: 0,
    index: "auth_users_email_key",
    ordered: true,
  },
  {
    title: "adminUsers.search under a cursor reaches its rows in page order through auth_users_email_key",
    run: (c) => createAdminUserStore(c).search("ada", { after: "ada@example.com" }),
    at: 0,
    index: "auth_users_email_key",
    ordered: true,
  },
  {
    title: "credentials.listByUser reaches the owner's rows in order through auth_credentials_user_id",
    run: (c) => createCredentialStore(c).listByUser(generateUuidv7()),
    at: 0,
    index: "auth_credentials_user_id",
    ordered: true,
  },
  {
    title: "identityLinks.listByUser reaches the owner's rows in order through auth_identity_links_user_id",
    run: (c) => createIdentityLinkStore(c).listByUser(generateUuidv7()),
    at: 0,
    index: "auth_identity_links_user_id",
    ordered: true,
  },
  {
    title: "accessTokens.listByUser reaches the owner's rows in order through auth_access_tokens_user_id",
    run: (c) => createAccessTokenStore(c).listByUser(generateUuidv7()),
    at: 0,
    index: "auth_access_tokens_user_id",
    ordered: true,
  },
  {
    title: "factors.find reaches its row through auth_factors_user_kind",
    run: (c) => createFactorStore(c).find(generateUuidv7(), "totp-app"),
    at: 0,
    index: "auth_factors_user_kind",
  },
  {
    title: "factors.listConfirmedKinds reaches the owner's rows through auth_factors_user_kind",
    run: (c) => createFactorStore(c).listConfirmedKinds(generateUuidv7(), ["totp-app", "passkey"]),
    at: 0,
    index: "auth_factors_user_kind",
  },
  {
    title: "sessions.listByUser reaches the owner's rows through auth_sessions_user_id",
    run: (c) => createAuthSessionStore(c).listByUser(generateUuidv7(), 1),
    at: 0,
    index: "auth_sessions_user_id",
  },
  {
    title: "securityEvents.listByUser reaches the account's rows through auth_security_events_user_id",
    run: (c) => createSecurityEventStore(c).listByUser(generateUuidv7()),
    at: 0,
    index: "auth_security_events_user_id",
  },
  {
    title: "securityEvents.listByUser under a cursor reaches the account's rows through auth_security_events_user_id",
    run: (c) => createSecurityEventStore(c).listByUser(generateUuidv7(), { after: generateUuidv7() }),
    at: 0,
    index: "auth_security_events_user_id",
  },
  {
    title: "sessions.resolve reaches its row through sqlite_autoindex_auth_sessions_1",
    run: (c) => createAuthSessionStore(c).resolve(new Uint8Array(32), 1),
    at: 0,
    index: "sqlite_autoindex_auth_sessions_1",
  },
  {
    title: "sessions.revokeOthers reaches the owner's rows through auth_sessions_user_id",
    run: (c) => createAuthSessionStore(c).revokeOthers(generateUuidv7(), 1, { sessionTokenHash: new Uint8Array(32) }),
    at: 0,
    index: "auth_sessions_user_id",
  },
  {
    title: "users.findByWebAuthnId reaches its row through auth_users_webauthn_id",
    run: (c) => createUserStore(c).findByWebAuthnId(new Uint8Array(16)),
    at: 0,
    index: "auth_users_webauthn_id",
  },
  {
    title: "credentials.findByCredentialId reaches its row through auth_credentials_credential_id",
    run: (c) => createCredentialStore(c).findByCredentialId("credential-id"),
    at: 0,
    index: "auth_credentials_credential_id",
  },
  {
    title: "recoveryCodes.consume reaches the code through auth_recovery_codes_user_hash",
    run: (c) => createRecoveryCodeStore(c).consume(generateUuidv7(), generateUuidv7(), new Uint8Array(32), 1, 5, { sessionTokenHash: null }),
    at: 0,
    index: "auth_recovery_codes_user_hash",
  },
  {
    title: "adminUsers.claimFirstAdmin checks for an existing admin through auth_users_active_admin",
    run: (c) => createAdminUserStore(c).claimFirstAdmin(generateUuidv7(), 1),
    at: 0,
    index: "auth_users_active_admin",
  },
  {
    title: "adminUsers.countAdmins counts the active admins through auth_users_active_admin",
    run: (c) => createAdminUserStore(c).countAdmins(),
    at: 0,
    index: "auth_users_active_admin",
  },
  {
    title: "adminUsers.setAdmin's demotion counts the remaining admins through auth_users_active_admin",
    run: (c) => createAdminUserStore(c).setAdmin({ id: generateUuidv7(), isAdmin: false, at: 1, adminId: generateUuidv7() }),
    at: 0,
    index: "auth_users_active_admin",
  },
  {
    title: "adminUsers.setDeactivated counts the remaining admins through auth_users_active_admin",
    run: (c) => createAdminUserStore(c).setDeactivated({ id: generateUuidv7(), deactivated: true, at: 1, adminId: generateUuidv7() }),
    at: 0,
    index: "auth_users_active_admin",
  },
  {
    title: "adminUsers.remove's guarded delete counts the remaining admins through auth_users_active_admin",
    run: (c) => createAdminUserStore(c).remove({ id: generateUuidv7(), adminId: generateUuidv7() }),
    at: 1,
    index: "auth_users_active_admin",
  },
];

for (const { title, run, at, index, ordered } of lookups) {
  test(title, async () => {
    const fragment = (await preparedBy(db, run))[at] as SqlFragment;
    expect(fragment).toBeDefined();
    const plan = await explainPlan(db, fragment.text, fragment.params);
    expect(hasIndexLookup(plan, index)).toBe(true);
    // The index hands the rows back in the order asked for, so no step sorts them afterwards.
    if (ordered) expect(plan.filter((step) => step.detail.includes("TEMP B-TREE"))).toEqual([]);
  });
}

const purges: { title: string; table: string; index: string }[] = [
  { title: "expired challenges", table: "auth_challenges", index: "auth_challenges_expires_at" },
  { title: "expired nonces", table: "auth_nonces", index: "auth_nonces_expires_at" },
  { title: "expired sessions", table: "auth_sessions", index: "auth_sessions_expires_at" },
  { title: "lapsed unverified accounts", table: "auth_users", index: "auth_users_unverified_created_at" },
  { title: "lapsed security events", table: "auth_security_events", index: "sqlite_autoindex_auth_security_events_1" },
  { title: "lapsed access tokens", table: "auth_access_tokens", index: "auth_access_tokens_lapsed" },
];

for (const { title, table, index } of purges) {
  test(`purgeAuthEphemera reaches ${title} through ${index} and never scans ${table}`, async () => {
    const fragment = (await preparedBy(db, (c) => purgeAuthEphemera(c, 1))).find((prepared) =>
      prepared.text.startsWith(`DELETE FROM ${table} `),
    ) as SqlFragment;
    expect(fragment).toBeDefined();
    const plan = await explainPlan(db, fragment.text, fragment.params);
    expect(hasIndexLookup(plan, index)).toBe(true);
    expect(hasTableScan(plan, table)).toBe(false);
  });
}
