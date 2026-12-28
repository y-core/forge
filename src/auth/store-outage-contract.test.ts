import { describe, expect, it } from "bun:test";

import { createD1Client } from "../storage/db/client";
import type { D1Client, D1DatabaseLike, D1PreparedStatement } from "../storage/db/types";
import { nullLogger } from "../testing/context";
import { createFakeD1 } from "../testing/fakes";
import { AuthStoreError } from "./errors";
import { createAuthClientSessionStore, readAuthClientWithSession } from "./issuer/stores/client-sessions";
import { createAuthClientStore } from "./issuer/stores/clients";
import { createAuthCodeStore } from "./issuer/stores/codes";
import { createAuthClientEventStore } from "./issuer/stores/events";
import { createAuthClientGrantStore } from "./issuer/stores/grants";
import { createAuthClientInvitationStore } from "./issuer/stores/invitations";
import { createAuthUserTombstoneStore } from "./issuer/stores/tombstones";
import type {
  AuthClientEventStore,
  AuthClientGrantStore,
  AuthClientInvitationStore,
  AuthClientSessionStore,
  AuthClientStore,
  AuthCodeStore,
  AuthUserTombstoneStore,
} from "./issuer/types";
import { createAccessTokenStore } from "./stores/access-tokens";
import { createAdminUserStore } from "./stores/admin-users";
import { createChallengeStore } from "./stores/challenges";
import { createCredentialStore } from "./stores/credentials";
import { createSecurityEventStore } from "./stores/events";
import { createFactorStore } from "./stores/factors";
import { createIdentityLinkStore } from "./stores/identity-links";
import { createNonceStore } from "./stores/nonces";
import { createOtpStateStore } from "./stores/otp-state";
import { createRecoveryCodeStore } from "./stores/recovery-codes";
import { createAuthSessionStore } from "./stores/sessions";
import { createUserStore } from "./stores/users";
import type {
  AccessTokenStore,
  AdminUserStore,
  AuthSecurityEventStore,
  AuthSessionStore,
  AuthStoreResult,
  ChallengeStore,
  CredentialStore,
  FactorStore,
  IdentityLinkStore,
  NonceStore,
  OtpStateStore,
  RecoveryCodeStore,
  UserStore,
} from "./types";

const ID = "01920000-0000-7000-8000-000000000001";
const USER = "01920000-0000-7000-8000-00000000000a";
const ADMIN = "01920000-0000-7000-8000-00000000000b";
const AT = 1_760_000_000_000;
const hash = new Uint8Array(32).fill(1);
const otherHash = new Uint8Array(32).fill(2);
const origin = { sessionTokenHash: hash };
const stamp = { at: AT, adminId: ADMIN };
const member = { userId: USER, clientId: ID };
const write = { id: USER, adminId: ADMIN, at: AT };
const factorWrite = { id: ID, userId: USER, at: AT, origin };
const floor = ["totp-app"] as const;
const otpBudget = { maxAttempts: 5, windowMs: 60_000, ceiling: 30, maxPending: 5 };

type Calls<Store> = { readonly [Method in keyof Store]-?: (store: Store) => Promise<AuthStoreResult<unknown>> };
type Case = readonly [call: string, operation: string, run: (db: D1Client) => Promise<AuthStoreResult<unknown>>];

function casesOf<Store>(prefix: string, create: (db: D1Client) => Store, calls: Calls<Store>): Case[] {
  return (Object.keys(calls) as (keyof Store & string)[]).map((method) => {
    const operation = `${prefix}.${method}`;
    return [operation, operation, (db) => calls[method](create(db))];
  });
}

const CASES: readonly Case[] = [
  ...casesOf<UserStore>("users", createUserStore, {
    findById: (store) => store.findById(USER),
    findByEmailKey: (store) => store.findByEmailKey("ada@example.test"),
    findByWebAuthnId: (store) => store.findByWebAuthnId(hash),
    create: (store) => store.create({ email: "ada@example.test", emailKey: "ada@example.test" }, AT),
    setWebAuthnIdIfAbsent: (store) => store.setWebAuthnIdIfAbsent(USER, hash, AT),
    markEmailVerified: (store) => store.markEmailVerified(USER, "ada@example.test", AT),
    changeEmail: (store) => store.changeEmail(USER, "a@example.test", "a@example.test", AT, { emailKey: "ada@example.test", requestedAt: AT }),
    claimEmailChange: (store) => store.claimEmailChange(USER, AT, 60_000),
  }),
  ...casesOf<AdminUserStore>("adminUsers", createAdminUserStore, {
    findById: (store) => store.findById(USER),
    findByIds: (store) => store.findByIds([USER]),
    listLocks: (store) => store.listLocks(USER),
    list: (store) => store.list(),
    search: (store) => store.search("ada"),
    countAdmins: (store) => store.countAdmins(),
    claimFirstAdmin: (store) => store.claimFirstAdmin(USER, AT),
    setAdmin: (store) => store.setAdmin({ ...write, isAdmin: true }),
    setDeactivated: (store) => store.setDeactivated({ ...write, deactivated: true }),
    revokeSessions: (store) => store.revokeSessions(write),
    remove: (store) => store.remove(write),
    resetFactors: (store) => store.resetFactors(write),
    clearLocks: (store) => store.clearLocks(write),
  }),
  [
    "adminUsers.setDeactivated, reactivating,",
    "adminUsers.setDeactivated",
    (db) => createAdminUserStore(db).setDeactivated({ ...write, deactivated: false }),
  ],
  ...casesOf<FactorStore>("factors", createFactorStore, {
    listByUser: (store) => store.listByUser(USER),
    find: (store) => store.find(USER, "totp-app"),
    listConfirmedKinds: (store) => store.listConfirmedKinds(USER, ["totp-app"]),
    enroll: (store) => store.enroll({ userId: USER, kind: "totp-app", secret: hash, confirmedAt: null }, AT),
    confirm: (store) => store.confirm(factorWrite),
    countAttempt: (store) => store.countAttempt(USER, "totp-app", AT, { maxAttempts: 5, lockoutMs: 60_000, ceiling: 30 }, origin),
    recordVerification: (store) => store.recordVerification({ ...factorWrite, counter: 1, frame: hash, guesses: 9 }),
    replaceSecret: (store) => store.replaceSecret({ ...factorWrite, secret: hash, counter: 1 }),
    countSecretsNotUnder: (store) => store.countSecretsNotUnder("totp-app", "abcdefgh"),
    remove: (store) => store.remove({ ...factorWrite, floor }),
  }),
  [
    "factors.recordVerification with no guesses to record",
    "factors.recordVerification",
    (db) => createFactorStore(db).recordVerification({ ...factorWrite, counter: 1, frame: hash, guesses: null }),
  ],
  ...casesOf<RecoveryCodeStore>("recoveryCodes", createRecoveryCodeStore, {
    stage: (store) => store.stage(USER, [hash], AT),
    holdsStaged: (store) => store.holdsStaged(USER, hash),
    commit: (store) => store.commit(USER, ID, hash, AT, origin),
    consume: (store) => store.consume(USER, ID, hash, AT, 5, origin),
    remaining: (store) => store.remaining(USER),
  }),
  ...casesOf<CredentialStore>("credentials", createCredentialStore, {
    listByUser: (store) => store.listByUser(USER),
    findByCredentialId: (store) => store.findByCredentialId("Y3JlZA"),
    create: (store) => store.create({ userId: USER, credentialId: "Y3JlZA", publicKey: hash, algorithm: -7, signCount: 0 }, AT, origin),
    recordUse: (store) => store.recordUse(ID, 1, false, AT, 5, origin),
    relabel: (store) => store.relabel(ID, USER, "Phone", AT),
    removeForUser: (store) => store.removeForUser(ID, USER, AT, origin, floor),
  }),
  ...casesOf<AccessTokenStore>("accessTokens", createAccessTokenStore, {
    create: (store) => store.create({ userId: USER, tokenHash: hash, label: "CI", scopes: [], expiresAt: null }, AT),
    findByHash: (store) => store.findByHash(hash),
    listByUser: (store) => store.listByUser(USER),
    recordUse: (store) => store.recordUse(ID, AT, 60_000),
    revoke: (store) => store.revoke(ID, USER, AT),
  }),
  ...casesOf<AuthSessionStore>("sessions", createAuthSessionStore, {
    create: (store) => store.create({ tokenHash: hash, userId: USER, signedInAt: AT, signedInWith: "email-otp" }, null),
    resolve: (store) => store.resolve(hash, AT),
    rotate: (store) => store.rotate(hash, otherHash, { at: AT, kind: "totp-app" }),
    remove: (store) => store.remove(hash),
    listByUser: (store) => store.listByUser(USER, AT),
    revoke: (store) => store.revoke(USER, ID, AT, origin),
    revokeOthers: (store) => store.revokeOthers(USER, AT, origin),
  }),
  ...casesOf<IdentityLinkStore>("identityLinks", createIdentityLinkStore, {
    find: (store) => store.find("github", "7"),
    listByUser: (store) => store.listByUser(USER),
    link: (store) => store.link({ userId: USER, provider: "github", subject: "7" }, AT),
    unlink: (store) => store.unlink(ID, USER),
  }),
  ...casesOf<ChallengeStore>("challenges", createChallengeStore, {
    put: (store) => store.put("k", { challenge: "c", sessionId: "s" }, 60),
    take: (store) => store.take("k"),
    peek: (store) => store.peek("k"),
  }),
  ...casesOf<NonceStore>("nonces", createNonceStore, { markConsumed: (store) => store.markConsumed("k", 60) }),
  ...casesOf<OtpStateStore>("otpState", createOtpStateStore, {
    issue: (store) => store.issue(USER, { token: "t", attempts: 0, issuedAt: AT, expiresAt: AT + 60_000 }, 1_000, hash, otpBudget, origin),
    countAttempt: (store) => store.countAttempt(USER, AT, otpBudget, hash),
    read: (store) => store.read(USER, AT, hash),
    discard: (store) => store.discard(USER, "t"),
    clear: (store) => store.clear(USER, AT, 5, origin),
    unlock: (store) => store.unlock(USER, AT, AT),
  }),
  ...casesOf<AuthSecurityEventStore>("securityEvents", createSecurityEventStore, {
    list: (store) => store.list(),
    listByUser: (store) => store.listByUser(USER),
  }),
  ...casesOf<AuthClientStore>("clients", createAuthClientStore, {
    create: (store) =>
      store.create({ slug: "notes", name: "Notes", redirectUris: [], postLogoutUris: [], secretHash: hash, access: { policy: "invite" } }, stamp),
    findById: (store) => store.findById(ID),
    findBySlug: (store) => store.findBySlug("notes"),
    list: (store) => store.list(),
    setUris: (store) => store.setUris(ID, { redirectUris: [], postLogoutUris: [] }, stamp),
    rotateSecret: (store) => store.rotateSecret(ID, hash, stamp),
    retirePreviousSecret: (store) => store.retirePreviousSecret(ID, stamp),
    setDisabled: (store) => store.setDisabled(ID, true, stamp),
    setAccess: (store) => store.setAccess(ID, { policy: "invite" }, stamp),
    setRoles: (store) => store.setRoles(ID, ["member"], stamp),
  }),
  [
    "clients.rotateSecret, by no administrator,",
    "clients.rotateSecret",
    (db) => createAuthClientStore(db).rotateSecret(ID, hash, { at: AT, adminId: null }),
  ],
  ...casesOf<AuthClientGrantStore>("clientGrants", createAuthClientGrantStore, {
    put: (store) => store.put(member, "member", stamp),
    find: (store) => store.find(member),
    claimInvitation: (store) => store.claimInvitation(member, AT),
    grantOpenDefault: (store) => store.grantOpenDefault(member, AT),
    listByUser: (store) => store.listByUser(USER),
    listByClient: (store) => store.listByClient(ID),
    revoke: (store) => store.revoke(member, stamp),
  }),
  ...casesOf<AuthClientInvitationStore>("clientInvitations", createAuthClientInvitationStore, {
    invite: (store) => store.invite({ clientId: ID, email: "ada@example.com" }, "member", stamp),
    listByClient: (store) => store.listByClient(ID, AT),
    cancel: (store) => store.cancel({ clientId: ID, id: ID }, stamp),
  }),
  ...casesOf<AuthClientEventStore>("clientEvents", createAuthClientEventStore, {
    list: (store) => store.list(),
    listByClient: (store) => store.listByClient(ID),
  }),
  ...casesOf<AuthCodeStore>("codes", createAuthCodeStore, {
    put: (store) => store.put("code", { clientId: ID, userId: USER, sessionId: ID, redirectUri: "https://a.example.test/cb", codeChallenge: "c" }),
    take: (store) => store.take("code"),
  }),
  ...casesOf<AuthUserTombstoneStore>("tombstones", createAuthUserTombstoneStore, {
    list: (store) => store.list(),
    listAfter: (store) => store.listAfter(0),
    locate: (store) => store.locate(0),
  }),
  ...casesOf<AuthClientSessionStore>(
    "clientSessions",
    (db) => createAuthClientSessionStore(db, { absoluteLifetimeMs: 86_400_000, idleTimeoutMs: 3_600_000 }),
    {
      create: (store) => store.create({ parentId: ID, clientId: ID, tokenHash: hash, signedInAt: AT }),
      resolveForClient: (store) => store.resolveForClient(hash, ID, AT),
      remove: (store) => store.remove(hash, ID),
      removeParent: (store) => store.removeParent(hash, ID, AT),
    },
  ),
  [
    "readAuthClientWithSession",
    "clientSessions.readWithClient",
    (db) => readAuthClientWithSession(db, { absoluteLifetimeMs: 86_400_000, idleTimeoutMs: 3_600_000 }, { clientId: ID, tokenHash: hash, at: AT }),
  ],
];

const d1Down = new Error("D1 is down");

function rootOf(error: Error): unknown {
  let root: unknown = error;
  while (root instanceof Error && root.cause !== undefined) root = root.cause;
  return root;
}

function failingAt(failing: number): { readonly client: D1Client; readonly dispatched: () => number } {
  const empty = createFakeD1();
  let dispatched = 0;
  const dispatch = <T>(answer: () => Promise<T>): Promise<T> => (dispatched++ === failing ? Promise.reject(d1Down) : answer());
  const guarded = (statement: D1PreparedStatement): D1PreparedStatement => ({
    ...statement,
    bind: (...values) => guarded(statement.bind(...values)),
    all: () => dispatch(() => statement.all()),
    run: () => dispatch(() => statement.run()),
  });
  const binding: D1DatabaseLike = {
    ...empty,
    prepare: (query) => guarded(empty.prepare(query)),
    batch: (statements) => dispatch(() => empty.batch(statements)),
  };
  return { client: createD1Client(binding, { logger: nullLogger }), dispatched: () => dispatched };
}

describe("every method of every auth store while D1 is down", () => {
  it.each(CASES)(
    "%s answers an unavailable AuthStoreError naming its method and holding D1's own error, whichever of its statements fails",
    async (_call, operation, run) => {
      const answers: unknown[] = [];
      for (let failing = 0; ; failing++) {
        const db = failingAt(failing);
        const answer = await run(db.client);
        if (db.dispatched() <= failing) break;
        answers.push(
          answer.ok ? answer : [answer.error instanceof AuthStoreError, answer.error.code, answer.error.operation, rootOf(answer.error)],
        );
      }
      expect(answers.length).toBeGreaterThan(0);
      expect(answers).toEqual(answers.map(() => [true, "unavailable", operation, d1Down]));
    },
  );
});
