import {
  AUTH_ACCESS_TOKEN_USE_INTERVAL_MS,
  AUTH_EMAIL_CHANGE_COOLDOWN_MS,
  AUTH_FACTOR_GUESS_CEILING,
  AUTH_OTP_COOLDOWN_MS,
  AUTH_OTP_GUESS_CEILING,
  AUTH_OTP_GUESS_WINDOW_MS,
  AUTH_OTP_MAX_ATTEMPTS,
  AUTH_OTP_MAX_PENDING,
  AUTH_OTP_TTL_MS,
  AUTH_TOTP_LOCKOUT_MS,
  AUTH_TOTP_MAX_ATTEMPTS,
} from "../src/auth/config";
import { buildAuthInvitationRemoval } from "../src/auth/issuer/stores/invitations";
import { createAccessTokenStore } from "../src/auth/stores/access-tokens";
import { createAdminUserStore } from "../src/auth/stores/admin-users";
import { createChallengeStore } from "../src/auth/stores/challenges";
import { createCredentialStore } from "../src/auth/stores/credentials";
import { purgeAuthEphemera } from "../src/auth/stores/ephemera";
import { createSecurityEventStore } from "../src/auth/stores/events";
import { createFactorStore, purgeStaleTotpSecrets } from "../src/auth/stores/factors";
import { createIdentityLinkStore } from "../src/auth/stores/identity-links";
import { createNonceStore } from "../src/auth/stores/nonces";
import { createOtpStateStore } from "../src/auth/stores/otp-state";
import { createRecoveryCodeStore } from "../src/auth/stores/recovery-codes";
import { DEFAULT_PAGE_LIMIT } from "../src/auth/stores/rows";
import { createAuthSessionStore } from "../src/auth/stores/sessions";
import { createUserStore } from "../src/auth/stores/users";
import type {
  AccessTokenStore,
  AdminUserFilter,
  AdminUserStore,
  AuthCredentialInput,
  AuthGuessBudget,
  AuthOtpGuessBudget,
  AuthSecurityEventStore,
  AuthSessionStore,
  AuthWriteOrigin,
  ChallengeStore,
  CredentialStore,
  FactorStore,
  IdentityLinkStore,
  NonceStore,
  OtpStateStore,
  RecoveryCodeStore,
  UserStore,
} from "../src/auth/types";
import type { Result } from "../src/result/types";
import { createD1Client } from "../src/storage/db/client";
import { convertUuidToBytes } from "../src/storage/db/uuid";
import type { QueryBudget } from "../src/testing/d1/types";
import {
  capPeaks,
  declareStoreOperations,
  expectAnswer,
  expectEveryId,
  expectFound,
  expectOutcome,
  expectPage,
  expectRows,
  expectWritten,
} from "./query-budget-operation.fixture";
import type { MethodMeasure, SeededOperation, SeededRun } from "./query-budget-operation.fixture";
import {
  accountGroups,
  activeKeyId,
  actors,
  CHALLENGE_KEY,
  deepCursor,
  EMAIL_CHANGE_REQUESTED_AT,
  factorId,
  LOCKED_AT,
  unusedHash,
  NOW,
  OTHERS_PREFIX,
  ownCredential,
  ownEventId,
  ownLink,
  ownSession,
  ownToken,
  range,
  recoveryCodeHash,
  sealedSecret,
  stagedCodeHash,
  SUBJECT_GUESSES,
  subjectOtp,
  webauthnHandle,
} from "./query-budget-seed.fixture";
import type { SeededAccount } from "./query-budget-seed.fixture";

const { subject, admin } = actors;

type OriginOf = (account: SeededAccount) => AuthWriteOrigin;

const fromSession: OriginOf = (account) => ({ sessionTokenHash: ownSession(account, 0).tokenHash });

const fromNoSession: OriginOf = () => ({ sessionTokenHash: null });

interface OriginMeasure<Store> {
  readonly variant?: string;
  readonly budget?: QueryBudget;
  /** The budget from no session, where that run costs more: with no session to spare, it signs every one out. */
  readonly sessionlessBudget?: QueryBudget;
  run(store: Store, at: SeededRun, originOf: OriginOf): Promise<Result<unknown, unknown>>;
}

function fromEitherOrigin<Store>({
  variant,
  run,
  budget = {},
  sessionlessBudget = budget,
  ...measure
}: OriginMeasure<Store>): readonly [MethodMeasure<Store>, MethodMeasure<Store>] {
  // With no session to come from, the SQL drops its origin checks and is another query to judge.
  return [
    { ...measure, ...(variant === undefined ? {} : { variant }), budget, run: (store, at) => run(store, at, fromSession) },
    {
      ...measure,
      variant: [variant, "from no session"].filter((part) => part !== undefined).join(", "),
      budget: sessionlessBudget,
      run: (store, at) => run(store, at, fromNoSession),
    },
  ];
}

const EVERY_USER_COLUMN = { fields: "`readUser` puts every column of `auth_users` in the account it answers." } as const;

const EVERY_FACTOR_COLUMN = { fields: "`readFactor` puts every column of `auth_factors` in the factor it answers." } as const;

const EVERY_CREDENTIAL_COLUMN = { fields: "`readCredential` puts every column of `auth_credentials` in the passkey it answers." } as const;

const EVERY_LINK_COLUMN = { fields: "`readIdentityLink` puts every column of `auth_identity_links` in the link it answers." } as const;

const EVERY_EVENT_COLUMN = { fields: "`readSecurityEvent` puts every column of `auth_security_events` in the event it answers." } as const;

const NEW_EMAIL = "moved@example.test";

const userOperations = declareStoreOperations<UserStore>("users", createUserStore, {
  findById: [{ budget: { allow: EVERY_USER_COLUMN }, run: (users) => expectFound(users.findById(subject.id)) }],
  findByEmailKey: [{ budget: { allow: EVERY_USER_COLUMN }, run: (users) => expectFound(users.findByEmailKey(subject.email)) }],
  findByWebAuthnId: [{ budget: { allow: EVERY_USER_COLUMN }, run: (users) => expectFound(users.findByWebAuthnId(webauthnHandle(subject))) }],
  create: [{ run: (users) => users.create({ email: NEW_EMAIL, emailKey: NEW_EMAIL }, NOW) }],
  setWebAuthnIdIfAbsent: [
    {
      budget: { allow: EVERY_USER_COLUMN },
      run: (users) =>
        expectAnswer(users.setWebAuthnIdIfAbsent(actors.plain.id, unusedHash(0), NOW), (user) => user?.webauthnId?.join() === unusedHash(0).join()),
    },
  ],
  markEmailVerified: [{ run: (users) => expectOutcome(users.markEmailVerified(actors.unverified.id, actors.unverified.email, NOW), true) }],
  changeEmail: [
    {
      budget: capPeaks({ read: 1058, written: 411 }),
      run: (users) =>
        expectOutcome(
          users.changeEmail(subject.id, NEW_EMAIL, NEW_EMAIL, NOW, { emailKey: subject.email, requestedAt: EMAIL_CHANGE_REQUESTED_AT }),
          true,
        ),
    },
  ],
  claimEmailChange: [{ run: (users) => expectOutcome(users.claimEmailChange(subject.id, NOW, AUTH_EMAIL_CHANGE_COOLDOWN_MS), true) }],
});

const APP_BUDGET: AuthGuessBudget = { maxAttempts: AUTH_TOTP_MAX_ATTEMPTS, lockoutMs: AUTH_TOTP_LOCKOUT_MS, ceiling: AUTH_FACTOR_GUESS_CEILING };

const subjectVerification = {
  id: factorId(subject, "totp-app"),
  userId: subject.id,
  counter: 2,
  at: NOW,
  frame: sealedSecret(subject),
  origin: fromSession(subject),
} as const;

const expectAbsent = <T>(answer: Promise<Result<T, unknown>>, at: SeededRun, table: string, account: SeededAccount) =>
  expectWritten(answer, at, {
    text: `SELECT 1 AS emptied WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE user_id = ?)`,
    params: [convertUuidToBytes(account.id)],
  });

const factorOperations = declareStoreOperations<FactorStore>("factors", createFactorStore, {
  listByUser: [
    {
      budget: {
        allow: {
          ...EVERY_FACTOR_COLUMN,
          sort: "An account holds one row of a kind at most, so the sort is over as many rows as there are kinds.",
          "fields:secret": "`AuthFactor` carries the sealed secret, and `listConfirmedKinds` is the list without it.",
        },
      },
      run: (factors) => expectRows(factors.listByUser(subject.id), 3),
    },
  ],
  find: [{ budget: { allow: EVERY_FACTOR_COLUMN }, run: (factors) => expectFound(factors.find(subject.id, "totp-app")) }],
  listConfirmedKinds: [{ run: (factors) => expectRows(factors.listConfirmedKinds(subject.id, ["totp-app", "passkey"]), 2) }],
  enroll: [{ run: (factors) => factors.enroll({ userId: actors.plain.id, kind: "totp-app", secret: sealedSecret(actors.plain) }, NOW) }],
  confirm: [
    ...fromEitherOrigin<FactorStore>({
      budget: capPeaks({ read: 564, written: 164 }),
      run: (factors, _, originOf) =>
        expectOutcome(
          factors.confirm({ id: factorId(actors.enrolling, "totp-app"), userId: actors.enrolling.id, at: NOW, origin: originOf(actors.enrolling) }),
          true,
        ),
    }),
  ],
  countAttempt: [
    ...fromEitherOrigin<FactorStore>({
      budget: { allow: EVERY_FACTOR_COLUMN },
      run: (factors, _, originOf) =>
        expectAnswer(factors.countAttempt(subject.id, "totp-app", NOW, APP_BUDGET, originOf(subject)), ({ factor }) => factor !== null),
    }),
    {
      variant: "with no ceiling",
      budget: { allow: EVERY_FACTOR_COLUMN },
      run: (factors) =>
        expectAnswer(
          factors.countAttempt(subject.id, "recovery-code", NOW, { ...APP_BUDGET, ceiling: null }, fromSession(subject)),
          ({ factor }) => factor !== null,
        ),
    },
    {
      variant: "starting the lock",
      budget: { allow: EVERY_FACTOR_COLUMN },
      run: (factors) =>
        expectAnswer(
          factors.countAttempt(accountGroups.locked(0).id, "totp-app", NOW, APP_BUDGET, fromNoSession(subject)),
          ({ lockStarted }) => lockStarted,
        ),
    },
  ],
  recordVerification: [
    { run: (factors) => expectOutcome(factors.recordVerification({ ...subjectVerification, guesses: null }), true) },
    {
      variant: "resealing the secret",
      run: (factors) => expectOutcome(factors.recordVerification({ ...subjectVerification, guesses: null, resealed: unusedHash(0) }), true),
    },
    ...fromEitherOrigin<FactorStore>({
      variant: "after wrong codes",
      run: (factors, _, originOf) =>
        expectOutcome(factors.recordVerification({ ...subjectVerification, guesses: SUBJECT_GUESSES, origin: originOf(subject) }), true),
    }),
  ],
  replaceSecret: [
    ...fromEitherOrigin<FactorStore>({
      budget: capPeaks({ read: 558, written: 163 }),
      sessionlessBudget: capPeaks({ read: 802, written: 245 }),
      run: (factors, _, originOf) =>
        expectOutcome(
          factors.replaceSecret({
            id: factorId(subject, "totp-app"),
            userId: subject.id,
            secret: unusedHash(0),
            counter: 2,
            at: NOW,
            origin: originOf(subject),
          }),
          true,
        ),
    }),
  ],
  countSecretsNotUnder: [
    {
      budget: capPeaks({ read: 901 }),
      run: (factors, { counts }) => expectOutcome(factors.countSecretsNotUnder("totp-app", activeKeyId), counts.others),
    },
  ],
  remove: [
    ...fromEitherOrigin<FactorStore>({
      budget: capPeaks({ read: 593, written: 162 }),
      sessionlessBudget: capPeaks({ read: 835, written: 244 }),
      run: (factors, _, originOf) =>
        expectOutcome(
          factors.remove({ id: factorId(subject, "totp-app"), userId: subject.id, at: NOW, origin: originOf(subject), floor: [] }),
          "changed",
        ),
    }),
    {
      variant: "with a mandatory kind",
      budget: capPeaks({ read: 599, written: 162 }),
      run: (factors) =>
        expectOutcome(
          factors.remove({ id: factorId(subject, "totp-app"), userId: subject.id, at: NOW, origin: fromSession(subject), floor: ["passkey"] }),
          "changed",
        ),
    },
    {
      variant: "the last one, with its recovery codes",
      budget: capPeaks({ read: 613, written: 183 }),
      run: (factors, at) =>
        expectAbsent(
          expectOutcome(
            factors.remove({
              id: factorId(actors.appOnly, "totp-app"),
              userId: actors.appOnly.id,
              at: NOW,
              origin: fromSession(actors.appOnly),
              floor: [],
            }),
            "changed",
          ),
          at,
          "auth_recovery_codes",
          actors.appOnly,
        ),
    },
  ],
});

const NEW_CREDENTIAL: AuthCredentialInput = {
  userId: subject.id,
  credentialId: "credential-new",
  publicKey: unusedHash(0),
  algorithm: -7,
  signCount: 0,
  transports: ["internal"],
  label: "Phone",
};

const credentialOperations = declareStoreOperations<CredentialStore>("credentials", createCredentialStore, {
  listByUser: [
    {
      budget: {
        allow: {
          ...EVERY_CREDENTIAL_COLUMN,
          unbounded: "A passkey ceremony names every passkey the account holds, so the list it is built from cannot stop at a page.",
          "fields:public_key": "`AuthCredential` carries the key a sign-in is verified against, and no list leaves it out.",
        },
        ...capPeaks({ read: 81, bytes: 53_021 }),
      },
      run: (credentials, { counts }) => expectRows(credentials.listByUser(subject.id), counts.own),
    },
  ],
  findByCredentialId: [
    {
      budget: { allow: EVERY_CREDENTIAL_COLUMN },
      run: (credentials) => expectFound(credentials.findByCredentialId(ownCredential(subject, 0).credentialId)),
    },
  ],
  create: [
    ...fromEitherOrigin<CredentialStore>({
      budget: { allow: EVERY_FACTOR_COLUMN, ...capPeaks({ read: 562, written: 165 }) },
      sessionlessBudget: { allow: EVERY_FACTOR_COLUMN, ...capPeaks({ read: 803, written: 247 }) },
      run: (credentials, _, originOf) =>
        expectAnswer(credentials.create(NEW_CREDENTIAL, NOW, originOf(subject)), ({ status }) => status === "created"),
    }),
  ],
  recordUse: [
    ...fromEitherOrigin<CredentialStore>({
      run: (credentials, _, originOf) =>
        expectAnswer(
          credentials.recordUse(ownCredential(subject, 0).id, 1, true, NOW, AUTH_TOTP_MAX_ATTEMPTS, originOf(subject)),
          ({ used, guesses }) => used && guesses === SUBJECT_GUESSES,
        ),
    }),
  ],
  relabel: [{ run: (credentials) => expectOutcome(credentials.relabel(ownCredential(subject, 0).id, subject.id, "Desk", NOW), true) }],
  removeForUser: [
    ...fromEitherOrigin<CredentialStore>({
      budget: capPeaks({ read: 597, written: 162 }),
      sessionlessBudget: capPeaks({ read: 837, written: 244 }),
      run: (credentials, _, originOf) =>
        expectOutcome(credentials.removeForUser(ownCredential(subject, 0).id, subject.id, NOW, originOf(subject), []), "changed"),
    }),
    {
      variant: "with a mandatory kind",
      budget: capPeaks({ read: 613, written: 162 }),
      run: (credentials) =>
        expectOutcome(credentials.removeForUser(ownCredential(subject, 0).id, subject.id, NOW, fromSession(subject), ["passkey"]), "changed"),
    },
    {
      variant: "the last one, with its recovery codes",
      budget: capPeaks({ read: 615, written: 184 }),
      run: (credentials, at) =>
        expectAbsent(
          expectOutcome(
            credentials.removeForUser(ownCredential(actors.passkeyOnly, 0).id, actors.passkeyOnly.id, NOW, fromSession(actors.passkeyOnly), []),
            "changed",
          ),
          at,
          "auth_recovery_codes",
          actors.passkeyOnly,
        ),
    },
  ],
});

const recoveryCodeOperations = declareStoreOperations<RecoveryCodeStore>("recoveryCodes", createRecoveryCodeStore, {
  stage: [
    {
      items: { few: 10, many: 40 },
      budget: capPeaks({ read: 31, written: 130 }),
      run: (codes, at) =>
        expectWritten(codes.stage(subject.id, range(at.items, unusedHash), NOW), at, {
          text: "SELECT 1 AS staged FROM auth_recovery_codes WHERE user_id = ? AND staged = 1 GROUP BY user_id HAVING count(*) = ?",
          params: [convertUuidToBytes(subject.id), at.items],
        }),
    },
  ],
  holdsStaged: [{ run: (codes) => expectOutcome(codes.holdsStaged(subject.id, stagedCodeHash(0)), true) }],
  commit: [
    ...fromEitherOrigin<RecoveryCodeStore>({
      budget: capPeaks({ read: 625, written: 182 }),
      sessionlessBudget: capPeaks({ read: 867, written: 264 }),
      run: (codes, _, originOf) =>
        expectOutcome(codes.commit(subject.id, factorId(subject, "recovery-code"), stagedCodeHash(0), NOW, originOf(subject)), true),
    }),
  ],
  consume: [
    ...fromEitherOrigin<RecoveryCodeStore>({
      budget: capPeaks({ read: 814, written: 327 }),
      sessionlessBudget: capPeaks({ read: 1057, written: 409 }),
      run: (codes, _, originOf) =>
        expectAnswer(
          codes.consume(subject.id, factorId(subject, "recovery-code"), recoveryCodeHash(0), NOW, AUTH_TOTP_MAX_ATTEMPTS, originOf(subject)),
          ({ consumed, guesses }) => consumed && guesses === SUBJECT_GUESSES,
        ),
    }),
  ],
  remaining: [{ budget: capPeaks({ read: 21 }), run: (codes, { counts }) => expectOutcome(codes.remaining(subject.id), counts.codes) }],
});

const OTP_BUDGET: AuthOtpGuessBudget = {
  maxAttempts: AUTH_OTP_MAX_ATTEMPTS,
  windowMs: AUTH_OTP_GUESS_WINDOW_MS,
  ceiling: AUTH_OTP_GUESS_CEILING,
  maxPending: AUTH_OTP_MAX_PENDING,
};

const NEW_OTP = { token: "otp-new", attempts: 0, issuedAt: NOW, expiresAt: NOW + AUTH_OTP_TTL_MS } as const;

const otpStateOperations = declareStoreOperations<OtpStateStore>("otpState", createOtpStateStore, {
  issue: [
    ...fromEitherOrigin<OtpStateStore>({
      budget: capPeaks({ read: 19 }),
      run: (codes, _, originOf) =>
        expectAnswer(
          codes.issue(subject.id, NEW_OTP, AUTH_OTP_COOLDOWN_MS, subjectOtp.binding, OTP_BUDGET, originOf(subject)),
          ({ status }) => status === "issued",
        ),
    }),
    {
      variant: "on a locked account",
      run: (codes) =>
        expectAnswer(
          codes.issue(accountGroups.locked(0).id, NEW_OTP, AUTH_OTP_COOLDOWN_MS, subjectOtp.binding, OTP_BUDGET, fromNoSession(subject)),
          ({ status }) => status === "locked",
        ),
    },
  ],
  countAttempt: [
    { run: (codes) => expectAnswer(codes.countAttempt(subject.id, NOW, OTP_BUDGET, subjectOtp.binding), ({ state }) => state !== null) },
  ],
  read: [{ run: (codes) => expectFound(codes.read(subject.id, NOW, subjectOtp.binding)) }],
  discard: [
    {
      budget: capPeaks({ read: 10 }),
      run: (codes, at) =>
        expectWritten(codes.discard(subject.id, subjectOtp.token), at, {
          text: "SELECT 1 AS dropped WHERE NOT EXISTS (SELECT 1 FROM auth_otp_state WHERE user_id = ? AND token = ?)",
          params: [convertUuidToBytes(subject.id), subjectOtp.token],
        }),
    },
  ],
  clear: [
    ...fromEitherOrigin<OtpStateStore>({
      budget: capPeaks({ read: 17, written: 10 }),
      run: (codes, _, originOf) => expectOutcome(codes.clear(subject.id, NOW, AUTH_OTP_MAX_ATTEMPTS, originOf(subject)), SUBJECT_GUESSES - 1),
    }),
  ],
  unlock: [{ run: (codes) => expectOutcome(codes.unlock(accountGroups.locked(0).id, LOCKED_AT, NOW), true) }],
});

const NEW_SESSION = {
  tokenHash: unusedHash(0),
  userId: subject.id,
  signedInAt: NOW,
  signedInWith: "email-otp",
  device: "Firefox on Linux",
} as const;

const sessionOperations = declareStoreOperations<AuthSessionStore>("sessions", createAuthSessionStore, {
  create: [
    { run: (sessions) => sessions.create(NEW_SESSION, null) },
    { variant: "proving an address", run: (sessions) => sessions.create({ ...NEW_SESSION, emailKey: subject.email }, null) },
    {
      variant: "replacing another",
      budget: capPeaks({ read: 249, written: 90 }),
      run: (sessions, at) =>
        expectWritten(sessions.create(NEW_SESSION, ownSession(subject, 0).tokenHash), at, {
          text: "SELECT 1 AS replaced WHERE NOT EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash = ?)",
          params: [ownSession(subject, 0).tokenHash],
        }),
    },
  ],
  resolve: [
    { run: (sessions) => expectFound(sessions.resolve(ownSession(subject, 0).tokenHash, NOW)) },
    {
      variant: "due a touch",
      run: (sessions, at) =>
        expectWritten(expectFound(sessions.resolve(ownSession(subject, 1).tokenHash, NOW)), at, {
          text: "SELECT 1 AS touched FROM auth_sessions WHERE token_hash = ? AND last_seen_at = ?",
          params: [ownSession(subject, 1).tokenHash, NOW],
        }),
    },
  ],
  rotate: [
    { run: (sessions) => expectOutcome(sessions.rotate(ownSession(subject, 0).tokenHash, unusedHash(0)), true) },
    {
      variant: "stepping up",
      run: (sessions) => expectOutcome(sessions.rotate(ownSession(subject, 0).tokenHash, unusedHash(0), { at: NOW, kind: "passkey" }), true),
    },
  ],
  remove: [
    { budget: capPeaks({ read: 246, written: 82 }), run: (sessions) => expectOutcome(sessions.remove(ownSession(subject, 0).tokenHash), true) },
  ],
  listByUser: [
    {
      budget: {
        allow: { sort: "No index holds a session's `signed_in_at`, so a page sorts every session the one account has." },
        ...capPeaks({ read: 161, bytes: 10_651 }),
      },
      run: (sessions, { counts }) => expectPage(sessions.listByUser(subject.id, NOW), counts.own),
    },
  ],
  revoke: [
    ...fromEitherOrigin<AuthSessionStore>({
      run: (sessions, _, originOf) => expectOutcome(sessions.revoke(subject.id, ownSession(subject, 2).id, NOW, originOf(subject)), true),
    }),
  ],
  revokeOthers: [
    ...fromEitherOrigin<AuthSessionStore>({
      budget: capPeaks({ read: 557, written: 161 }),
      sessionlessBudget: capPeaks({ read: 801, written: 243 }),
      run: (sessions, { counts }, originOf) =>
        expectAnswer(sessions.revokeOthers(subject.id, NOW, originOf(subject)), (revoked) => revoked >= counts.own - 1),
    }),
  ],
});

const securityEventOperations = declareStoreOperations<AuthSecurityEventStore>("securityEvents", createSecurityEventStore, {
  list: [
    {
      budget: {
        allow: { ...EVERY_EVENT_COLUMN, "scan:auth_security_events": "The newest page walks the primary key backwards and stops when it is full." },
        ...capPeaks({ read: 50, bytes: 11_743 }),
      },
      run: (events, { counts }) => expectPage(events.list(), counts.own),
    },
    {
      variant: "the next page",
      budget: { allow: EVERY_EVENT_COLUMN, ...capPeaks({ read: 50, bytes: 11_743 }) },
      run: (events, { counts }) => expectPage(events.list({ after: ownEventId(actors.unverified, counts.own - 1) }), counts.own),
    },
    {
      variant: "by administrators",
      budget: {
        allow: {
          ...EVERY_EVENT_COLUMN,
          "scan:auth_security_events": "The newest page walks `auth_security_events_admin` backwards and stops when it is full.",
        },
        ...capPeaks({ read: 50, bytes: 12_817 }),
      },
      run: (events, { counts }) => expectPage(events.list({ byAdmin: true }), counts.own),
    },
    {
      variant: "by administrators, the next page",
      budget: { allow: EVERY_EVENT_COLUMN, ...capPeaks({ read: 50, bytes: 12_817 }) },
      run: (events, { counts }) => expectPage(events.list({ byAdmin: true, after: ownEventId(actors.unverified, counts.own - 1) }), counts.own),
    },
  ],
  listByUser: [
    {
      budget: { allow: EVERY_EVENT_COLUMN, ...capPeaks({ read: 50, bytes: 11_601 }) },
      run: (events, { counts }) => expectPage(events.listByUser(subject.id), counts.own),
    },
    {
      variant: "the next page",
      budget: { allow: EVERY_EVENT_COLUMN, ...capPeaks({ read: 50, bytes: 11_601 }) },
      run: (events, { counts }) =>
        expectPage(events.listByUser(subject.id, { after: ownEventId(subject, counts.own - 1 - deepCursor(counts.own)) }), counts.own - 1),
    },
  ],
});

const accessTokenOperations = declareStoreOperations<AccessTokenStore>("accessTokens", createAccessTokenStore, {
  create: [
    {
      run: (tokens) =>
        tokens.create({ userId: subject.id, tokenHash: unusedHash(0), label: "Deploy key", scopes: ["deploy:write"], expiresAt: null }, NOW),
    },
  ],
  findByHash: [{ run: (tokens) => expectFound(tokens.findByHash(ownToken(subject, 0).tokenHash)) }],
  listByUser: [
    {
      budget: {
        allow: { unbounded: "Nothing caps the access tokens an account may hold, and the list its holder revokes them from answers them all." },
        ...capPeaks({ read: 81, bytes: 20_791 }),
      },
      run: (tokens, { counts }) => expectRows(tokens.listByUser(subject.id), counts.own),
    },
  ],
  recordUse: [{ run: (tokens) => expectOutcome(tokens.recordUse(ownToken(subject, 0).id, NOW, AUTH_ACCESS_TOKEN_USE_INTERVAL_MS), true) }],
  revoke: [{ run: (tokens) => expectOutcome(tokens.revoke(ownToken(subject, 0).id, subject.id, NOW), true) }],
});

const identityLinkOperations = declareStoreOperations<IdentityLinkStore>("identityLinks", createIdentityLinkStore, {
  find: [
    { budget: { allow: EVERY_LINK_COLUMN }, run: (links) => expectFound(links.find(ownLink(subject, 0).provider, ownLink(subject, 0).subject)) },
  ],
  listByUser: [
    {
      budget: {
        allow: { ...EVERY_LINK_COLUMN, unbounded: "Nothing caps the outside identities linked to an account, and the list answers them all." },
        ...capPeaks({ read: 81, bytes: 16_621 }),
      },
      run: (links, { counts }) => expectRows(links.listByUser(subject.id), counts.own),
    },
  ],
  link: [{ run: (links) => links.link({ userId: subject.id, provider: "provider", subject: "new" }, NOW) }],
  unlink: [{ run: (links) => expectOutcome(links.unlink(ownLink(subject, 0).id, subject.id), true) }],
});

const challengeOperations = declareStoreOperations<ChallengeStore>("challenges", createChallengeStore, {
  put: [{ run: (challenges) => challenges.put("new", { challenge: "challenge", sessionId: ownSession(subject, 0).id }, 300) }],
  take: [{ run: (challenges) => expectFound(challenges.take(CHALLENGE_KEY)) }],
  peek: [{ run: (challenges) => expectFound(challenges.peek(CHALLENGE_KEY)) }],
});

const nonceOperations = declareStoreOperations<NonceStore>("nonces", createNonceStore, {
  markConsumed: [{ run: (nonces) => expectOutcome(nonces.markConsumed("new", 300), true) }],
});

const acting = { adminId: admin.id, at: NOW } as const;

const LISTED_GROUPS = {
  admins: accountGroups.admins,
  deactivated: accountGroups.deactivated,
  locked: accountGroups.locked,
  unverified: accountGroups.unverified,
} as const;

const userPageBudget: QueryBudget = { allow: EVERY_USER_COLUMN, ...capPeaks({ read: DEFAULT_PAGE_LIMIT, bytes: 18_873 }) };

const lockedUserPageBudget: QueryBudget = {
  allow: {
    ...EVERY_USER_COLUMN,
    "scan:auth_factors":
      "`auth_factors_failed` holds only the factors with a wrong guess counted, and the filter reads them all to find the locked.",
    "scan:auth_otp_budget":
      "`auth_otp_budget_failed` holds only the accounts with a wrong emailed code counted, and the filter reads them all to find the locked.",
  },
  ...capPeaks({ read: 322, bytes: 18_507 }),
};

const firstPageOver = (index: string): QueryBudget => ({
  ...userPageBudget,
  allow: {
    ...EVERY_USER_COLUMN,
    "scan:auth_users": `The newest page walks \`${index}\`, which holds only the accounts the filter keeps, and stops when it is full.`,
  },
});

const listFiltered = (filter: AdminUserFilter, firstPage: QueryBudget, nextPage = userPageBudget) =>
  [
    { variant: filter, budget: firstPage, run: (users, { counts }) => expectPage(users.list({ filter }), counts.own) },
    {
      variant: `${filter}, the next page`,
      budget: nextPage,
      run: (users, { counts }) =>
        expectPage(users.list({ filter, after: LISTED_GROUPS[filter](counts.own - 1 - deepCursor(counts.own)).id }), counts.own - 1),
    },
  ] satisfies readonly MethodMeasure<AdminUserStore>[];

const COUNTS_ADMINS = {
  "scan:auth_users": "The last administrator cannot be lost, so taking one away counts them all, from an index that holds administrators only.",
} as const;

const SEEKS_AN_ADMIN = {
  "scan:auth_users": "The claim looks for an active administrator in an index that holds administrators only, and stops at the first.",
} as const;

const rotation = { replaces: ownSession(subject, 0).tokenHash, tokenHash: unusedHash(0) } as const;

const emptyOfAdmins = ({ unmeasured }: SeededRun) => unmeasured.prepare("UPDATE auth_users SET is_admin = 0").run();

const adminUserOperations = declareStoreOperations<AdminUserStore>("adminUsers", createAdminUserStore, {
  findById: [{ budget: { allow: EVERY_USER_COLUMN }, run: (users) => expectFound(users.findById(subject.id)) }],
  findByIds: [
    {
      items: { few: 2, many: DEFAULT_PAGE_LIMIT },
      budget: { allow: EVERY_USER_COLUMN, ...capPeaks({ read: 150, bytes: 18_402 }) },
      run: (users, { items }) => {
        const ids = [subject.id, admin.id, ...range(items, (index) => accountGroups.others(index).id)].slice(0, items);
        return expectEveryId(users.findByIds(ids), ids);
      },
    },
  ],
  list: [
    { budget: userPageBudget, run: (users, { counts }) => expectPage(users.list(), counts.others) },
    {
      variant: "the next page",
      budget: userPageBudget,
      run: (users, { counts }) => expectPage(users.list({ after: accountGroups.others(0).id }), counts.others),
    },
    ...listFiltered("admins", firstPageOver("auth_users_admin")),
    ...listFiltered("deactivated", firstPageOver("auth_users_deactivated")),
    ...listFiltered("locked", lockedUserPageBudget, lockedUserPageBudget),
    ...listFiltered("unverified", firstPageOver("auth_users_unverified")),
  ],
  listLocks: [{ run: (users) => expectRows(users.listLocks(accountGroups.locked(0).id), 2) }],
  search: [
    { budget: userPageBudget, run: (users, { counts }) => expectPage(users.search(OTHERS_PREFIX), counts.others) },
    {
      variant: "the next page",
      budget: { allow: EVERY_USER_COLUMN, ...capPeaks({ read: 300, bytes: 18_393 }) },
      run: (users, { counts }) =>
        expectPage(users.search(OTHERS_PREFIX, { after: accountGroups.others(deepCursor(counts.others)).email }), counts.others - 1),
    },
    { variant: "an empty query", budget: userPageBudget, run: (users, { counts }) => expectPage(users.search(""), counts.others) },
    {
      variant: "an empty query, the next page",
      budget: { allow: EVERY_USER_COLUMN, ...capPeaks({ read: 446, bytes: 18_400 }) },
      run: (users, { counts }) => expectPage(users.search("", { after: accountGroups.others(0).email }), counts.others - 1),
    },
  ],
  countAdmins: [
    {
      budget: {
        allow: { "scan:auth_users": "The count reads `auth_users_admin`, an index that holds administrators only." },
        ...capPeaks({ read: 82 }),
      },
      run: (users, { counts }) => expectOutcome(users.countAdmins(), counts.own + 2),
    },
  ],
  claimFirstAdmin: [
    {
      budget: { allow: SEEKS_AN_ADMIN },
      run: async (users, at) => {
        await emptyOfAdmins(at);
        return expectOutcome(users.claimFirstAdmin(subject.id, NOW), "changed");
      },
    },
    {
      variant: "rotating the claimant's session",
      budget: { allow: SEEKS_AN_ADMIN },
      run: async (users, at) => {
        await emptyOfAdmins(at);
        return expectWritten(expectOutcome(users.claimFirstAdmin(subject.id, NOW, rotation), "changed"), at, {
          text: "SELECT 1 AS rotated FROM auth_sessions WHERE token_hash = ?",
          params: [rotation.tokenHash],
        });
      },
    },
  ],
  setAdmin: [
    { variant: "granting", run: (users) => expectOutcome(users.setAdmin({ ...acting, id: subject.id, isAdmin: true }), "changed") },
    {
      variant: "revoking",
      budget: { allow: COUNTS_ADMINS, ...capPeaks({ read: 84 }) },
      run: (users) => expectOutcome(users.setAdmin({ ...acting, id: actors.secondAdmin.id, isAdmin: false }), "changed"),
    },
  ],
  setDeactivated: [
    {
      variant: "deactivating",
      budget: { allow: COUNTS_ADMINS, ...capPeaks({ read: 1048, written: 406 }) },
      run: (users) => expectOutcome(users.setDeactivated({ ...acting, id: subject.id, deactivated: true }), "changed"),
    },
    {
      variant: "reactivating",
      run: (users) => expectOutcome(users.setDeactivated({ ...acting, id: actors.deactivated.id, deactivated: false }), "changed"),
    },
  ],
  revokeSessions: [
    {
      budget: capPeaks({ read: 804, written: 244 }),
      run: (users) => expectOutcome(users.revokeSessions({ ...acting, id: subject.id }), "changed"),
    },
    {
      variant: "one session",
      budget: capPeaks({ read: 249, written: 86 }),
      run: (users) => expectOutcome(users.revokeSessions({ ...acting, id: subject.id, sessionId: ownSession(subject, 0).id }), "changed"),
    },
  ],
  remove: [
    {
      budget: { allow: COUNTS_ADMINS, ...capPeaks({ read: 2197, written: 675 }) },
      run: (users) => expectOutcome(users.remove({ id: subject.id, adminId: admin.id }), "changed"),
    },
    {
      variant: "with its invitations",
      budget: { allow: COUNTS_ADMINS, ...capPeaks({ read: 2601, written: 755 }) },
      run: (users, at) =>
        expectWritten(expectOutcome(users.remove({ id: subject.id, adminId: admin.id, alongside: buildAuthInvitationRemoval }), "changed"), at, {
          text: "SELECT 1 AS uninvited WHERE NOT EXISTS (SELECT 1 FROM auth_client_invitations WHERE email_key = ?)",
          params: [subject.email],
        }),
    },
  ],
  resetFactors: [
    { budget: capPeaks({ read: 1262, written: 508 }), run: (users) => expectOutcome(users.resetFactors({ ...acting, id: subject.id }), "changed") },
  ],
  clearLocks: [{ run: (users) => expectOutcome(users.clearLocks({ ...acting, id: accountGroups.locked(0).id }), "changed") }],
});

const purgeOperations: readonly SeededOperation[] = [
  {
    name: "purgeAuthEphemera",
    budget: {
      allow: {
        "scan:auth_user_tombstones": "The deletions are logged in `seq` order, so the scan ends at the first one still inside its lifetime.",
        "round-trips": "The purge sends one more bounded pass for each step's worth of lapsed rows, eight a table at most.",
        repeat: "Each pass deletes at most 1000 rows, or 100 accounts, so that no one statement holds the database for the whole backlog.",
        unbounded: "`RETURNING` answers one key per deleted row, and the `LIMIT` inside the delete holds a pass to 1000 of them.",
      },
      ...capPeaks({ read: 6457, written: 1350, bytes: 14_450 }),
    },
    run: ({ db }) =>
      expectAnswer(purgeAuthEphemera(createD1Client(db), NOW), ({ deleted, complete }) => complete && deleted.every(({ rows }) => rows > 0)),
  },
  {
    name: "purgeStaleTotpSecrets",
    budget: capPeaks({ read: 3154, written: 150 }),
    run: ({ db }) =>
      expectAnswer(
        purgeStaleTotpSecrets(createD1Client(db), NOW, {
          keys: { activeKeyId, keys: { [activeKeyId]: unusedHash(0) } },
          idleForMs: 30 * 86_400_000,
          factors: { offered: ["totp-app", "passkey"], mandatory: ["totp-app"] },
        }),
        ({ purged, kept }) => purged > 0 && kept > 0,
      ),
  },
];

/** Every method of every store `src/auth/stores` creates, and its two purges. */
export const authOperations: readonly SeededOperation[] = [
  ...userOperations,
  ...factorOperations,
  ...credentialOperations,
  ...recoveryCodeOperations,
  ...otpStateOperations,
  ...sessionOperations,
  ...securityEventOperations,
  ...accessTokenOperations,
  ...identityLinkOperations,
  ...challengeOperations,
  ...nonceOperations,
  ...adminUserOperations,
  ...purgeOperations,
];
