import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAuthClientSessionStore } from "../auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../auth/issuer/stores/clients";
import { createAuthClientEventStore } from "../auth/issuer/stores/events";
import { createAuthClientGrantStore } from "../auth/issuer/stores/grants";
import { createAuthClientInvitationStore } from "../auth/issuer/stores/invitations";
import { createAccessTokenStore } from "../auth/stores/access-tokens";
import { createAdminUserStore } from "../auth/stores/admin-users";
import { createChallengeStore } from "../auth/stores/challenges";
import { createCredentialStore } from "../auth/stores/credentials";
import { createSecurityEventStore } from "../auth/stores/events";
import { createFactorStore } from "../auth/stores/factors";
import { createIdentityLinkStore } from "../auth/stores/identity-links";
import { createNonceStore } from "../auth/stores/nonces";
import { createOtpStateStore } from "../auth/stores/otp-state";
import { createRecoveryCodeStore } from "../auth/stores/recovery-codes";
import { createAuthSessionStore } from "../auth/stores/sessions";
import { createUserStore } from "../auth/stores/users";
import { createD1Client } from "../storage/db/client";
import type { D1Database, D1DatabaseStatement, D1PreparedStatement } from "../storage/db/types";
import { convertUuidToBytes } from "../storage/db/uuid";
import type { AuthStoreConformanceFixture } from "./auth-stores";
import { nullLogger } from "./context";
import { openBunD1 } from "./d1/bun";

const SESSION_OPTIONS = { absoluteLifetimeMs: 604_800_000, idleTimeoutMs: 86_400_000 };
const APP_TABLE = "CREATE TABLE app_notes (id INTEGER PRIMARY KEY, author_id BLOB NOT NULL REFERENCES auth_users (id))";

function isWrite(query: string): boolean {
  return !/^\s*SELECT\b/i.test(query);
}

function createWriteOutage(inner: D1Database, rewrite: (query: string) => string): { readonly binding: D1Database; fail(failing: boolean): void } {
  const state = { failing: false };
  const queries = new WeakMap<D1PreparedStatement, { readonly query: string; readonly inner: D1PreparedStatement }>();
  const refuse = (query: string) => {
    if (state.failing && isWrite(query)) throw new Error("D1_ERROR: Network connection lost.");
  };
  const wrap = (query: string, statement: D1DatabaseStatement): D1DatabaseStatement => {
    const wrapped: D1DatabaseStatement = {
      bind: (...values) => wrap(query, statement.bind(...values)),
      run: async () => (refuse(query), statement.run()),
      all: async <T>() => (refuse(query), statement.all<T>()),
      first: async <T>(column?: string) => (refuse(query), statement.first<T>(column)),
    };
    queries.set(wrapped, { query, inner: statement });
    return wrapped;
  };
  const binding: D1Database = {
    prepare: (query) => wrap(query, inner.prepare(rewrite(query))),
    batch: async (statements) => {
      const steps = statements.map((statement) => queries.get(statement));
      for (const step of steps) refuse(step?.query ?? "");
      return inner.batch(steps.map((step) => step?.inner as D1PreparedStatement));
    },
    exec: (query) => inner.exec(query),
  };
  return { binding, fail: (failing) => void (state.failing = failing) };
}

interface Sabotage {
  readonly schema?: (ddl: string) => string;
  readonly query?: (query: string) => string;
}

const unchanged = (text: string): string => text;

/** The shipped D1 auth stores over a fresh database, with its schema or its queries edited where a test breaks a rule. @internal */
export async function openD1AuthStores({ schema = unchanged, query = unchanged }: Sabotage = {}): Promise<AuthStoreConformanceFixture> {
  const ddl = (path: string): string => schema(readFileSync(new URL(path, import.meta.url), "utf8"));
  const root = mkdtempSync(join(tmpdir(), "forge-auth-conformance-"));
  mkdirSync(join(root, "migrations"));
  writeFileSync(join(root, "migrations", "0001_auth.sql"), ddl("../auth/schema.sql"));
  writeFileSync(join(root, "migrations", "0002_auth_issuer.sql"), ddl("../auth/issuer/schema.sql"));
  writeFileSync(join(root, "migrations", "0003_app.sql"), `${APP_TABLE};\n`);
  const d1 = await openBunD1({ root, migrations: "migrations" });
  const outage = createWriteOutage(d1.binding, query);
  const db = createD1Client(outage.binding, { logger: nullLogger });
  return {
    stores: {
      users: createUserStore(db),
      adminUsers: createAdminUserStore(db),
      sessions: createAuthSessionStore(db, SESSION_OPTIONS),
      securityEvents: createSecurityEventStore(db),
      factors: createFactorStore(db),
      credentials: createCredentialStore(db),
      recoveryCodes: createRecoveryCodeStore(db),
      accessTokens: createAccessTokenStore(db),
      identityLinks: createIdentityLinkStore(db),
      challenges: createChallengeStore(db),
      nonces: createNonceStore(db),
      otpState: createOtpStateStore(db),
    },
    issuer: {
      clients: createAuthClientStore(db),
      clientGrants: createAuthClientGrantStore(db),
      clientInvitations: createAuthClientInvitationStore(db),
      clientEvents: createAuthClientEventStore(db),
      clientSessions: createAuthClientSessionStore(db, SESSION_OPTIONS),
    },
    sessionOptions: SESSION_OPTIONS,
    failWrites: outage.fail,
    async referenceUser(userId) {
      await d1.binding.prepare("INSERT INTO app_notes (author_id) VALUES (?)").bind(convertUuidToBytes(userId)).run();
    },
    async ageEphemera(ms) {
      for (const table of ["auth_challenges", "auth_nonces"])
        await d1.binding.prepare(`UPDATE ${table} SET expires_at = expires_at - ?`).bind(ms).run();
    },
    async dispose() {
      await d1.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
