import { expect } from "bun:test";

import { AUTH_FACTOR_GUESS_CEILING, AUTH_OTP_GUESS_CEILING } from "../auth/config";
import { AuthStoreError } from "../auth/errors";
import type { AuthClient, AuthClientWriteStamp } from "../auth/issuer/types";
import type {
  AdminUserPage,
  AuthFactor,
  AuthFactorKind,
  AuthFleetEventPage,
  AuthGuessBudget,
  AuthOtpGuessBudget,
  AuthSecurityEventType,
  AuthStoreResult,
  AuthUser,
  AuthWriteOrigin,
  OtpState,
} from "../auth/types";
import type { AuthIssuerConformanceStores, AuthStoreConformanceFixture, AuthStoreConformanceStores } from "./auth-stores";

interface AuthStoreRule<Subject> {
  readonly rule: string;
  readonly check: (subject: Subject) => Promise<void>;
}

interface IssuerSubject {
  readonly fixture: AuthStoreConformanceFixture;
  readonly issuer: AuthIssuerConformanceStores;
}

const T0 = 1_700_000_000_000;
const KID_ONE = "AQEBAQEB";
const KID_TWO = "AgICAgIC";
const UNSPENT_BUDGET: AuthGuessBudget = { maxAttempts: 1_000, lockoutMs: 60_000, ceiling: null };
const NO_ORIGIN: AuthWriteOrigin = { sessionTokenHash: null };

function must<T>(outcome: AuthStoreResult<T>): T {
  if (!outcome.ok) throw new Error(`the store answered an error where the rule expects a value: ${String(outcome.error)}`);
  return outcome.data;
}

function hashOf(seed: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(32).fill(seed);
}

function secretUnder(kidByte: number, seed: number): Uint8Array<ArrayBuffer> {
  const secret = new Uint8Array(32).fill(seed);
  secret.fill(kidByte, 0, 6);
  return secret;
}

function originOf(tokenHash: Uint8Array<ArrayBuffer>): AuthWriteOrigin {
  return { sessionTokenHash: tokenHash };
}

function otpState(token: string, issuedAt: number): OtpState {
  return { token, attempts: 0, issuedAt, expiresAt: issuedAt + 600_000 };
}

function otpBudget(overrides: Partial<AuthOtpGuessBudget> = {}): AuthOtpGuessBudget {
  return { maxAttempts: 5, windowMs: 60_000, ceiling: 30, maxPending: 3, ...overrides };
}

async function signUp(stores: AuthStoreConformanceStores, name: string, isAdmin = false): Promise<AuthUser> {
  const email = `${name}@example.test`;
  return must(await stores.users.create({ email, emailKey: email, isAdmin, emailVerifiedAt: T0 }, T0));
}

async function signIn(stores: AuthStoreConformanceStores, userId: string, tokenHash: Uint8Array<ArrayBuffer>, at = T0): Promise<void> {
  must(await stores.sessions.create({ tokenHash, userId, signedInAt: at, signedInWith: "email-otp", device: "Firefox on macOS" }, null));
}

async function isLive(stores: AuthStoreConformanceStores, tokenHash: Uint8Array<ArrayBuffer>, at = T0 + 1): Promise<boolean> {
  return must(await stores.sessions.resolve(tokenHash, at)) !== null;
}

async function countEvents(stores: AuthStoreConformanceStores, userId: string, type: AuthSecurityEventType): Promise<number> {
  return must(await stores.securityEvents.listByUser(userId, { limit: 200 })).filter((event) => event.type === type).length;
}

async function enrollConfirmed(
  stores: AuthStoreConformanceStores,
  userId: string,
  kind: AuthFactorKind,
  secret: Uint8Array<ArrayBuffer> | null = null,
): Promise<AuthFactor> {
  return must(await stores.factors.enroll({ userId, kind, secret, confirmedAt: T0 }, T0));
}

async function readFactor(stores: AuthStoreConformanceStores, userId: string, kind: AuthFactorKind): Promise<AuthFactor | null> {
  return must(await stores.factors.find(userId, kind));
}

async function spendTotpGuesses(stores: AuthStoreConformanceStores, userId: string, count: number): Promise<void> {
  for (const offset of Array.from({ length: count }, (_, index) => index)) {
    must(await stores.factors.countAttempt(userId, "totp-app", T0 + offset, UNSPENT_BUDGET, NO_ORIGIN));
  }
}

async function issueRecoveryCodes(stores: AuthStoreConformanceStores, userId: string, hashes: readonly Uint8Array<ArrayBuffer>[]): Promise<string> {
  const factor = must(await stores.factors.enroll({ userId, kind: "recovery-code" }, T0));
  must(await stores.recoveryCodes.stage(userId, hashes, T0));
  expect(must(await stores.recoveryCodes.commit(userId, factor.id, hashes[0] ?? hashOf(0), T0, NO_ORIGIN))).toBe(true);
  return factor.id;
}

async function registerPasskey(stores: AuthStoreConformanceStores, userId: string, credentialId: string, origin = NO_ORIGIN) {
  const input = { userId, credentialId, publicKey: hashOf(60), algorithm: -7, signCount: 5 } as const;
  const enrolled = must(await stores.credentials.create(input, T0, origin));
  if (enrolled.status !== "created") throw new Error(`the store answered ${enrolled.status} where the rule expects a registered credential`);
  return enrolled.credential;
}

async function withWritesFailing<T>(fixture: AuthStoreConformanceFixture, write: () => Promise<T>): Promise<T> {
  fixture.failWrites(true);
  try {
    return await write();
  } finally {
    fixture.failWrites(false);
  }
}

async function guessOtp(
  stores: AuthStoreConformanceStores,
  userId: string,
  at: number,
  budget: AuthOtpGuessBudget,
  binding: Uint8Array<ArrayBuffer>,
) {
  const spent = must(await stores.otpState.countAttempt(userId, at, budget, binding));
  return [spent.state !== null, spent.ceilingReached] as const;
}

async function checkSessionResolve(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const { absoluteLifetimeMs, idleTimeoutMs } = fixture.sessionOptions;
  const step = Math.floor((idleTimeoutMs ?? absoluteLifetimeMs) / 2);
  const kept = await signUp(stores, "kept");
  await signIn(stores, kept.id, hashOf(1));
  const keepAlive = Array.from({ length: Math.ceil(absoluteLifetimeMs / step) - 1 }, (_, index) => T0 + step * (index + 1));
  for (const at of keepAlive) expect(await isLive(stores, hashOf(1), at)).toBe(true);
  expect(await isLive(stores, hashOf(1), T0 + absoluteLifetimeMs)).toBe(false);

  if (idleTimeoutMs !== null) {
    const idle = await signUp(stores, "idle");
    await signIn(stores, idle.id, hashOf(2));
    expect(await isLive(stores, hashOf(2), T0 + idleTimeoutMs)).toBe(false);
  }

  const admin = await signUp(stores, "admin", true);
  const deactivated = await signUp(stores, "deactivated");
  await signIn(stores, deactivated.id, hashOf(3), T0);
  expect(must(await stores.adminUsers.setDeactivated({ id: deactivated.id, adminId: admin.id, deactivated: true, at: T0 + 1 }))).toBe("changed");
  expect(await isLive(stores, hashOf(3), T0 + 2)).toBe(false);

  const touched = await signUp(stores, "touched");
  await signIn(stores, touched.id, hashOf(4));
  expect(await withWritesFailing(fixture, () => isLive(stores, hashOf(4), T0 + step))).toBe(true);
}

async function checkSessionCreate(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const user = await signUp(stores, "ada");
  await signIn(stores, user.id, hashOf(1));
  must(await stores.sessions.create({ tokenHash: hashOf(2), userId: user.id, signedInAt: T0 + 10, signedInWith: "passkey" }, hashOf(1)));
  expect([await isLive(stores, hashOf(1), T0 + 20), await isLive(stores, hashOf(2), T0 + 20)]).toEqual([false, true]);
  const [record] = must(await stores.sessions.listByUser(user.id, T0 + 20));
  expect({ expiresAt: record?.expiresAt, lastSeenAt: record?.lastSeenAt }).toEqual({
    expiresAt: T0 + 10 + fixture.sessionOptions.absoluteLifetimeMs,
    lastSeenAt: T0 + 10,
  });

  const refused = await withWritesFailing(fixture, () =>
    stores.sessions.create({ tokenHash: hashOf(3), userId: user.id, signedInAt: T0 + 30, signedInWith: "passkey" }, hashOf(2)),
  );
  expect(refused.ok).toBe(false);
  expect([await isLive(stores, hashOf(2), T0 + 40), await isLive(stores, hashOf(3), T0 + 40)]).toEqual([true, false]);

  await signIn(stores, user.id, hashOf(4), T0 + 50);
  const ids = must(await stores.sessions.listByUser(user.id, T0 + 60)).map((session) => session.id);
  expect(new Set(ids).size).toBe(2);
  expect(await countEvents(stores, user.id, "signed-in")).toBe(3);
}

async function checkOwnerAdmitted({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  const signInto = (seed: number, userId: string, emailKey?: string) =>
    stores.sessions.create({ tokenHash: hashOf(seed), userId, signedInAt: T0 + 2, signedInWith: "email-otp", emailKey }, hashOf(9));
  const issue = (seed: number) =>
    stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(seed), label: "ci", scopes: [], expiresAt: null }, T0 + 2);
  await signIn(stores, admin.id, hashOf(9));

  expect(refusalOf(await signInto(1, user.id, "old@example.test"))).toBe("forbidden");
  expect([await isLive(stores, hashOf(1), T0 + 3), await isLive(stores, hashOf(9), T0 + 3)]).toEqual([false, true]);
  expect(must(await stores.users.markEmailVerified(user.id, "old@example.test", T0 + 2))).toBe(false);

  expect(must(await stores.users.claimEmailChange(user.id, T0, 60_000))).toBe(true);
  const setDeactivated = (deactivated: boolean) => stores.adminUsers.setDeactivated({ id: user.id, adminId: admin.id, deactivated, at: T0 + 1 });
  expect(must(await setDeactivated(true))).toBe("changed");
  const before = must(await stores.users.findById(user.id));
  expect([refusalOf(await signInto(1, user.id)), refusalOf(await signInto(1, user.id, user.emailKey)), refusalOf(await issue(50))]).toEqual([
    "forbidden",
    "forbidden",
    "forbidden",
  ]);
  const moved = "moved@example.test";
  expect([
    must(await stores.users.markEmailVerified(user.id, user.emailKey, T0 + 2)),
    must(await stores.users.changeEmail(user.id, moved, moved, T0 + 2, { emailKey: user.emailKey, requestedAt: T0 })),
    must(await stores.users.claimEmailChange(user.id, T0 + 120_000, 60_000)),
  ]).toEqual([false, false, false]);
  expect(must(await stores.users.findById(user.id))).toEqual(before);
  expect(await isLive(stores, hashOf(9), T0 + 3)).toBe(true);

  expect(must(await setDeactivated(false))).toBe("changed");
  expect(must(await stores.sessions.listByUser(user.id, T0 + 3))).toEqual([]);
  expect(must(await stores.accessTokens.listByUser(user.id))).toEqual([]);
  expect(await countEvents(stores, user.id, "signed-in")).toBe(0);

  must(await signInto(1, user.id, user.emailKey));
  expect([await isLive(stores, hashOf(1), T0 + 3), await isLive(stores, hashOf(9), T0 + 3)]).toEqual([true, false]);
}

async function checkSessionRotate({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  await signIn(stores, user.id, hashOf(1));
  const [before] = must(await stores.sessions.listByUser(user.id, T0 + 1));
  expect(must(await stores.sessions.rotate(hashOf(1), hashOf(2), { at: T0 + 5, kind: "totp-app" }))).toBe(true);
  const [after] = must(await stores.sessions.listByUser(user.id, T0 + 6));
  expect(after).toEqual({ ...before, stepUpAt: T0 + 5, stepUpKind: "totp-app" });
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(2))]).toEqual([false, true]);

  expect(must(await stores.sessions.rotate(hashOf(1), hashOf(3), { at: T0 + 7, kind: "passkey" }))).toBe(false);
  expect(must(await stores.sessions.rotate(hashOf(2), hashOf(4)))).toBe(true);
  expect(await countEvents(stores, user.id, "stepped-up")).toBe(1);
}

async function checkSessionRevokeOthers({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const other = await signUp(stores, "grace");
  for (const seed of [1, 2, 3]) await signIn(stores, user.id, hashOf(seed));
  await signIn(stores, other.id, hashOf(9));

  expect(must(await stores.sessions.revokeOthers(user.id, T0 + 1, originOf(hashOf(1))))).toBe(2);
  expect(await Promise.all([1, 2, 3].map((seed) => isLive(stores, hashOf(seed))))).toEqual([true, false, false]);
  expect(must(await stores.sessions.revokeOthers(user.id, T0 + 2, NO_ORIGIN))).toBe(1);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(9))]).toEqual([false, true]);
  expect(must(await stores.sessions.revokeOthers(user.id, T0 + 3, NO_ORIGIN))).toBe(0);
  expect(await countEvents(stores, user.id, "sessions-revoked")).toBe(2);

  const [othersSession] = must(await stores.sessions.listByUser(other.id, T0 + 4));
  expect(must(await stores.sessions.revoke(user.id, othersSession?.id ?? "", T0 + 4, NO_ORIGIN))).toBe(false);
  expect(await isLive(stores, hashOf(9))).toBe(true);
}

async function checkChangeEmail({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  expect(must(await stores.users.claimEmailChange(user.id, T0, 60_000))).toBe(true);
  await signIn(stores, user.id, hashOf(1));
  must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));
  const moved = "moved@example.test";
  const revokedAt = async () => must(await stores.accessTokens.listByUser(user.id))[0]?.revokedAt;

  expect(must(await stores.users.changeEmail(user.id, moved, moved, T0 + 5, { emailKey: user.emailKey, requestedAt: T0 - 1 }))).toBe(false);
  expect([must(await stores.users.findById(user.id))?.email, await isLive(stores, hashOf(1)), await revokedAt()]).toEqual([user.email, true, null]);
  expect(await countEvents(stores, user.id, "email-changed")).toBe(0);

  const held = { emailKey: user.emailKey, requestedAt: T0 };
  expect(must(await stores.users.changeEmail(user.id, moved, moved, T0 + 5, held))).toBe(true);
  const changed = must(await stores.users.findById(user.id));
  expect([changed?.email, changed?.emailVerifiedAt, await isLive(stores, hashOf(1)), await revokedAt()]).toEqual([moved, T0 + 5, false, T0 + 5]);

  expect(must(await stores.users.changeEmail(user.id, "again@example.test", "again@example.test", T0 + 6, held))).toBe(false);
  expect(await countEvents(stores, user.id, "email-changed")).toBe(1);
}

async function checkClaimEmailChange({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const claims = await Promise.all(Array.from({ length: 5 }, () => stores.users.claimEmailChange(user.id, T0, 60_000)));
  expect(claims.map(must).filter(Boolean)).toHaveLength(1);
  expect(must(await stores.users.claimEmailChange(user.id, T0 + 59_999, 60_000))).toBe(false);
  expect(must(await stores.users.claimEmailChange(user.id, T0 + 60_000, 60_000))).toBe(true);
}

async function checkListConfirmedKinds({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  await enrollConfirmed(stores, user.id, "recovery-code");
  must(await stores.factors.enroll({ userId: user.id, kind: "passkey" }, T0));
  const kinds = must(await stores.factors.listConfirmedKinds(user.id, ["totp-app", "passkey", "recovery-code"]));
  expect([...kinds].sort()).toEqual(["recovery-code", "totp-app"]);
  expect(must(await stores.factors.listConfirmedKinds(user.id, ["passkey"]))).toEqual([]);
}

async function checkSessionKinds({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, bare] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  await enrollConfirmed(stores, user.id, "recovery-code");
  must(await stores.factors.enroll({ userId: user.id, kind: "passkey" }, T0));
  const kindsOf = async (userId: string, seed: number) => {
    await signIn(stores, userId, hashOf(seed));
    return must(await stores.sessions.resolve(hashOf(seed), T0 + 1))?.confirmedKinds;
  };
  const [held, none] = [await kindsOf(user.id, 1), await kindsOf(bare.id, 2)];
  if (held !== undefined) expect([...held].sort()).toEqual(["recovery-code", "totp-app"]);
  if (none !== undefined) expect(none).toEqual([]);
}

async function checkFactorConfirm({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const other = await signUp(stores, "grace");
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));
  const totp = must(await stores.factors.enroll({ userId: user.id, kind: "totp-app", secret: secretUnder(1, 9) }, T0));
  const write = { id: totp.id, userId: user.id, at: T0 + 1, origin: originOf(hashOf(1)) };

  expect(must(await stores.factors.confirm({ ...write, userId: other.id }))).toBe(false);
  expect(must(await stores.factors.confirm(write))).toBe(true);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(2))]).toEqual([true, false]);
  expect(must(await stores.factors.confirm({ ...write, at: T0 + 2 }))).toBe(false);

  await signIn(stores, user.id, hashOf(3));
  const passkey = must(await stores.factors.enroll({ userId: user.id, kind: "passkey" }, T0));
  expect(must(await stores.factors.confirm({ ...write, id: passkey.id, at: T0 + 3 }))).toBe(true);
  expect(await isLive(stores, hashOf(3))).toBe(true);
  expect(await countEvents(stores, user.id, "factor-added")).toBe(1);
}

async function checkFactorCountAttempt({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  const budget: AuthGuessBudget = { maxAttempts: 100, lockoutMs: 60_000, ceiling: 3 };
  const answers: (readonly [boolean, boolean])[] = [];
  for (const offset of [0, 1, 2, 3, 4]) {
    const spent = must(await stores.factors.countAttempt(user.id, "totp-app", T0 + offset, budget, NO_ORIGIN));
    answers.push([spent.factor !== null, spent.lockStarted]);
  }
  expect(answers).toEqual([
    [true, false],
    [true, false],
    [true, false],
    [false, true],
    [false, false],
  ]);
  const locked = await readFactor(stores, user.id, "totp-app");
  expect([locked?.lockedAt, locked?.failedTotal]).toEqual([T0 + 3, 3]);
  expect(await countEvents(stores, user.id, "factor-locked")).toBe(1);
}

async function checkFactorRecordVerification({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const totp = await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 11));
  await spendTotpGuesses(stores, user.id, 2);
  const verify = { id: totp.id, userId: user.id, origin: NO_ORIGIN };

  expect(
    must(
      await stores.factors.recordVerification({
        ...verify,
        at: T0 + 10,
        counter: 5,
        frame: secretUnder(1, 11),
        guesses: 2,
        resealed: secretUnder(2, 12),
      }),
    ),
  ).toBe(true);
  const advanced = await readFactor(stores, user.id, "totp-app");
  expect([advanced?.secret, advanced?.lastCounter, advanced?.failedTotal, advanced?.lastVerifiedAt]).toEqual([secretUnder(2, 12), 5, 0, T0 + 10]);

  expect(
    must(
      await stores.factors.recordVerification({
        ...verify,
        at: T0 + 11,
        counter: 5,
        frame: secretUnder(2, 12),
        guesses: 1,
        resealed: secretUnder(2, 13),
      }),
    ),
  ).toBe(false);
  expect(
    must(
      await stores.factors.recordVerification({
        ...verify,
        at: T0 + 12,
        counter: 6,
        frame: secretUnder(1, 11),
        guesses: 1,
        resealed: secretUnder(2, 14),
      }),
    ),
  ).toBe(false);
  expect((await readFactor(stores, user.id, "totp-app"))?.secret).toEqual(secretUnder(2, 12));
  expect(await countEvents(stores, user.id, "factor-guesses")).toBe(1);

  expect(must(await stores.factors.recordVerification({ ...verify, at: T0 + 13, counter: 6, frame: secretUnder(2, 12), guesses: null }))).toBe(
    true,
  );
  expect(await countEvents(stores, user.id, "factor-guesses")).toBe(1);
}

async function checkFactorReplaceSecret({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const totp = await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 11));
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));

  const replacing = stores.factors.replaceSecret({
    id: totp.id,
    userId: user.id,
    at: T0 + 5,
    origin: originOf(hashOf(1)),
    secret: secretUnder(2, 12),
    counter: 7,
  });
  const reads = await Promise.all(Array.from({ length: 4 }, () => stores.factors.listConfirmedKinds(user.id, ["totp-app"])));
  expect(must(await replacing)).toBe(true);
  expect(reads.map(must)).toEqual(Array.from({ length: 4 }, () => ["totp-app"]));

  const rows = must(await stores.factors.listByUser(user.id)).filter((factor) => factor.kind === "totp-app");
  expect(rows.map((factor) => [factor.id, factor.secret, factor.lastCounter, factor.confirmedAt !== null])).toEqual([
    [totp.id, secretUnder(2, 12), 7, true],
  ]);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(2))]).toEqual([true, false]);
  expect(await countEvents(stores, user.id, "factor-replaced")).toBe(1);

  const other = await signUp(stores, "grace");
  const pending = must(await stores.factors.enroll({ userId: other.id, kind: "totp-app", secret: secretUnder(1, 13) }, T0));
  const replacePending = { id: pending.id, userId: other.id, at: T0 + 6, origin: NO_ORIGIN, secret: secretUnder(2, 14), counter: 1 };
  expect(must(await stores.factors.replaceSecret(replacePending))).toBe(false);
  expect(must(await stores.factors.replaceSecret({ ...replacePending, id: totp.id }))).toBe(false);
  expect([(await readFactor(stores, other.id, "totp-app"))?.secret, await countEvents(stores, other.id, "factor-replaced")]).toEqual([
    secretUnder(1, 13),
    0,
  ]);
}

async function checkCountSecretsNotUnder({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const holders = await Promise.all(["ada", "grace", "edsger"].map((name) => signUp(stores, name)));
  for (const [index, holder] of holders.entries())
    await enrollConfirmed(stores, holder.id, "totp-app", secretUnder(index === 2 ? 2 : 1, 20 + index));
  await enrollConfirmed(stores, holders[0]?.id ?? "", "email-otp", secretUnder(2, 30));
  expect(must(await stores.factors.countSecretsNotUnder("totp-app", KID_ONE))).toBe(1);
  expect(must(await stores.factors.countSecretsNotUnder("totp-app", KID_TWO))).toBe(2);
}

async function checkFloorRemovals({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const first = await registerPasskey(stores, user.id, "credential-1");
  const second = await registerPasskey(stores, user.id, "credential-2");
  const removals = await Promise.all(
    [first, second].map((credential) => stores.credentials.removeForUser(credential.id, user.id, T0 + 1, NO_ORIGIN, ["passkey"])),
  );
  expect(removals.map(must).sort()).toEqual(["changed", "second-factor-required"]);
  expect(must(await stores.credentials.listByUser(user.id))).toHaveLength(1);
  expect(must(await stores.factors.listConfirmedKinds(user.id, ["passkey"]))).toEqual(["passkey"]);

  const holder = await signUp(stores, "grace");
  const totp = await enrollConfirmed(stores, holder.id, "totp-app", secretUnder(1, 9));
  await signIn(stores, holder.id, hashOf(1));
  await signIn(stores, holder.id, hashOf(2));
  const refusals = await Promise.all(
    [1, 2].map(() => stores.factors.remove({ id: totp.id, userId: holder.id, at: T0 + 2, origin: originOf(hashOf(1)), floor: ["totp-app"] })),
  );
  expect(refusals.map(must)).toEqual(["second-factor-required", "second-factor-required"]);
  expect([(await readFactor(stores, holder.id, "totp-app"))?.id, await isLive(stores, hashOf(2))]).toEqual([totp.id, true]);
  expect(await countEvents(stores, holder.id, "factor-removed")).toBe(0);
}

async function checkFactorRemoveRecovery({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const alone = await signUp(stores, "ada");
  const totp = await enrollConfirmed(stores, alone.id, "totp-app", secretUnder(1, 9));
  await issueRecoveryCodes(stores, alone.id, [hashOf(41), hashOf(42)]);
  await signIn(stores, alone.id, hashOf(1));
  await signIn(stores, alone.id, hashOf(2));
  expect(must(await stores.factors.remove({ id: totp.id, userId: alone.id, at: T0 + 1, origin: originOf(hashOf(1)), floor: [] }))).toBe("changed");
  expect([must(await stores.recoveryCodes.remaining(alone.id)), await readFactor(stores, alone.id, "recovery-code")]).toEqual([0, null]);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(2))]).toEqual([true, false]);
  expect(await countEvents(stores, alone.id, "factor-removed")).toBe(1);

  const covered = await signUp(stores, "grace");
  const coveredTotp = await enrollConfirmed(stores, covered.id, "totp-app", secretUnder(1, 10));
  await enrollConfirmed(stores, covered.id, "passkey");
  await issueRecoveryCodes(stores, covered.id, [hashOf(43), hashOf(44)]);
  expect(must(await stores.factors.remove({ id: coveredTotp.id, userId: covered.id, at: T0 + 2, origin: NO_ORIGIN, floor: [] }))).toBe("changed");
  expect(must(await stores.recoveryCodes.remaining(covered.id))).toBe(2);
  expect(await readFactor(stores, covered.id, "recovery-code")).not.toBeNull();
}

async function checkCredentialCreate({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const pending = must(await stores.factors.enroll({ userId: user.id, kind: "passkey" }, T0 - 1));
  await signIn(stores, user.id, hashOf(1));
  await registerPasskey(stores, user.id, "credential-1", originOf(hashOf(1)));
  expect(await readFactor(stores, user.id, "passkey")).toEqual({ ...pending, confirmedAt: T0, updatedAt: T0 });
  await registerPasskey(stores, user.id, "credential-2", originOf(hashOf(1)));
  expect(must(await stores.factors.listByUser(user.id))).toHaveLength(1);
}

async function checkCredentialCreateSession({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  await signIn(stores, admin.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));
  expect(must(await stores.adminUsers.resetFactors({ id: user.id, adminId: admin.id, at: T0 }))).toBe("changed");
  await signIn(stores, user.id, hashOf(3));

  const passkey = { userId: user.id, credentialId: "credential-1", publicKey: hashOf(60), algorithm: -7, signCount: 0 } as const;
  for (const ended of [hashOf(1), hashOf(2)]) {
    expect(must(await stores.credentials.create(passkey, T0 + 1, originOf(ended)))).toEqual({ status: "session-ended" });
  }
  expect([must(await stores.credentials.listByUser(user.id)), must(await stores.factors.listByUser(user.id))]).toEqual([[], []]);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(3))]).toEqual([true, true]);
  expect(await countEvents(stores, user.id, "factor-added")).toBe(0);
}

async function checkConfirmationSession({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const other = await signUp(stores, "grace");
  const user = await signUp(stores, "ada");
  await signIn(stores, other.id, hashOf(1));
  await signIn(stores, user.id, hashOf(3));
  const app = must(await stores.factors.enroll({ userId: user.id, kind: "totp-app", secret: secretUnder(1, 9) }, T0));
  const codes = must(await stores.factors.enroll({ userId: user.id, kind: "recovery-code" }, T0));
  must(await stores.recoveryCodes.stage(user.id, [hashOf(41)], T0));

  for (const ended of [hashOf(1), hashOf(2)]) {
    const origin = originOf(ended);
    expect(must(await stores.factors.confirm({ id: app.id, userId: user.id, at: T0 + 1, origin }))).toBe(false);
    expect(must(await stores.recoveryCodes.commit(user.id, codes.id, hashOf(41), T0 + 1, origin))).toBe(false);
  }
  expect(must(await stores.factors.listConfirmedKinds(user.id, ["totp-app", "recovery-code"]))).toEqual([]);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(3))]).toEqual([true, true]);
  expect([await countEvents(stores, user.id, "factor-added"), await countEvents(stores, user.id, "recovery-codes-issued")]).toEqual([0, 0]);
}

async function checkEndedSessionChanges({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const other = await signUp(stores, "grace");
  const user = await signUp(stores, "ada");
  const passkey = await registerPasskey(stores, user.id, "credential-1");
  const app = await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  const codes = await issueRecoveryCodes(stores, user.id, [hashOf(41)]);
  await signIn(stores, other.id, hashOf(1));
  await signIn(stores, user.id, hashOf(3));
  const [live] = must(await stores.sessions.listByUser(user.id, T0 + 1));
  const held = async () => [
    must(await stores.factors.listByUser(user.id)),
    must(await stores.credentials.listByUser(user.id)),
    must(await stores.recoveryCodes.remaining(user.id)),
    must(await stores.securityEvents.listByUser(user.id, { limit: 200 })),
    [await isLive(stores, hashOf(1)), await isLive(stores, hashOf(3))],
  ];
  const before = await held();

  for (const ended of [hashOf(1), hashOf(2)]) {
    const origin = originOf(ended);
    const change = { id: app.id, userId: user.id, at: T0 + 1, origin };
    expect([
      must(await stores.factors.replaceSecret({ ...change, secret: secretUnder(1, 8), counter: 9 })),
      must(await stores.factors.remove({ ...change, floor: [] })),
      must(await stores.credentials.removeForUser(passkey.id, user.id, T0 + 1, origin, [])),
      must(await stores.recoveryCodes.consume(user.id, codes, hashOf(41), T0 + 1, 5, origin)),
      must(await stores.sessions.revoke(user.id, live?.id ?? "", T0 + 1, origin)),
      must(await stores.sessions.revokeOthers(user.id, T0 + 1, origin)),
    ]).toEqual([false, "not-found", "not-found", { consumed: false, guesses: null }, false, 0]);
  }
  expect(await held()).toEqual(before);
}

async function checkCredentialRemoveForUser({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));
  const first = await registerPasskey(stores, user.id, "credential-1", originOf(hashOf(1)));
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(2))]).toEqual([true, false]);
  expect(await countEvents(stores, user.id, "factor-added")).toBe(1);
  const second = await registerPasskey(stores, user.id, "credential-2", originOf(hashOf(1)));
  await issueRecoveryCodes(stores, user.id, [hashOf(41), hashOf(42)]);
  await signIn(stores, user.id, hashOf(1));

  expect(must(await stores.credentials.removeForUser(first.id, user.id, T0 + 1, originOf(hashOf(1)), []))).toBe("changed");
  expect([(await readFactor(stores, user.id, "passkey"))?.kind, must(await stores.recoveryCodes.remaining(user.id))]).toEqual(["passkey", 2]);

  await signIn(stores, user.id, hashOf(3));
  expect(must(await stores.credentials.removeForUser(second.id, user.id, T0 + 2, originOf(hashOf(1)), []))).toBe("changed");
  expect([await readFactor(stores, user.id, "passkey"), await readFactor(stores, user.id, "recovery-code")]).toEqual([null, null]);
  expect(must(await stores.recoveryCodes.remaining(user.id))).toBe(0);
  expect([await isLive(stores, hashOf(1)), await isLive(stores, hashOf(3))]).toEqual([true, false]);
  expect(await countEvents(stores, user.id, "factor-removed")).toBe(2);
}

async function checkCredentialRecordUse({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const credential = await registerPasskey(stores, user.id, "credential-1");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  await spendTotpGuesses(stores, user.id, 3);
  expect(must(await stores.credentials.recordUse(credential.id, 6, false, T0 + 10, 2, NO_ORIGIN))).toEqual({ used: true, guesses: 3 });
  expect((await readFactor(stores, user.id, "totp-app"))?.failedTotal).toBe(0);

  await spendTotpGuesses(stores, user.id, 3);
  expect(must(await stores.credentials.recordUse(credential.id, 6, false, T0 + 20, 2, NO_ORIGIN))).toEqual({ used: false, guesses: null });
  expect((await readFactor(stores, user.id, "totp-app"))?.failedTotal).toBe(3);
  expect(await countEvents(stores, user.id, "factor-guesses")).toBe(1);
}

async function checkRecoveryConsume({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const other = await signUp(stores, "grace");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  const factorId = await issueRecoveryCodes(stores, user.id, [hashOf(41), hashOf(42)]);
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));
  await spendTotpGuesses(stores, user.id, 3);
  must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));
  const consume = (hash: Uint8Array<ArrayBuffer>, at: number) => stores.recoveryCodes.consume(user.id, factorId, hash, at, 2, originOf(hashOf(1)));

  expect(must(await consume(hashOf(41), T0 + 10))).toEqual({ consumed: true, guesses: 3 });
  expect([(await readFactor(stores, user.id, "totp-app"))?.failedTotal, await isLive(stores, hashOf(2))]).toEqual([0, false]);
  expect(must(await stores.accessTokens.findByHash(hashOf(50)))?.revokedAt).toBe(T0 + 10);

  await spendTotpGuesses(stores, user.id, 3);
  must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(51), label: "ci", scopes: [], expiresAt: null }, T0 + 11));
  await signIn(stores, user.id, hashOf(3), T0 + 11);
  expect(must(await consume(hashOf(41), T0 + 20))).toEqual({ consumed: false, guesses: null });
  expect([(await readFactor(stores, user.id, "totp-app"))?.failedTotal, await isLive(stores, hashOf(3), T0 + 21)]).toEqual([3, true]);
  expect(must(await stores.accessTokens.findByHash(hashOf(51)))?.revokedAt).toBeNull();
  expect([await countEvents(stores, user.id, "recovery-code-used"), await countEvents(stores, user.id, "factor-guesses")]).toEqual([1, 1]);

  must(await stores.recoveryCodes.stage(user.id, [hashOf(45)], T0 + 30));
  expect(must(await consume(hashOf(45), T0 + 31)).consumed).toBe(false);
  expect(must(await stores.recoveryCodes.consume(other.id, factorId, hashOf(42), T0 + 32, 2, NO_ORIGIN)).consumed).toBe(false);
  expect(must(await stores.recoveryCodes.remaining(user.id))).toBe(1);
}

async function checkRecoveryCommit(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const user = await signUp(stores, "ada");
  const factorId = await issueRecoveryCodes(stores, user.id, [hashOf(41), hashOf(42), hashOf(43)]);
  must(await stores.recoveryCodes.stage(user.id, [hashOf(51), hashOf(52)], T0 + 1));
  const consume = async (hash: Uint8Array<ArrayBuffer>, at: number) =>
    must(await stores.recoveryCodes.consume(user.id, factorId, hash, at, 2, NO_ORIGIN)).consumed;

  const failed = await withWritesFailing(fixture, () => stores.recoveryCodes.commit(user.id, factorId, hashOf(51), T0 + 2, NO_ORIGIN));
  expect(!failed.ok && failed.error instanceof AuthStoreError).toBe(true);
  expect([must(await stores.recoveryCodes.remaining(user.id)), must(await stores.recoveryCodes.holdsStaged(user.id, hashOf(51)))]).toEqual([
    3,
    true,
  ]);
  expect(await consume(hashOf(41), T0 + 3)).toBe(true);

  expect(must(await stores.recoveryCodes.commit(user.id, factorId, hashOf(51), T0 + 4, NO_ORIGIN))).toBe(true);
  expect([await consume(hashOf(42), T0 + 5), await consume(hashOf(52), T0 + 6)]).toEqual([false, true]);
  expect(must(await stores.recoveryCodes.commit(user.id, factorId, hashOf(51), T0 + 7, NO_ORIGIN))).toBe(false);
  expect(await countEvents(stores, user.id, "recovery-codes-issued")).toBe(2);
}

async function checkClaimFirstAdmin({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const claimants = await Promise.all(["ada", "grace", "edsger", "barbara"].map((name) => signUp(stores, name)));
  for (const [index, claimant] of claimants.entries()) await signIn(stores, claimant.id, hashOf(index + 1));
  const outcomes = (
    await Promise.all(
      claimants.map((claimant, index) =>
        stores.adminUsers.claimFirstAdmin(claimant.id, T0 + 1, { replaces: hashOf(index + 1), tokenHash: hashOf(index + 11) }),
      ),
    )
  ).map(must);
  expect([...outcomes].sort()).toEqual(["admin-exists", "admin-exists", "admin-exists", "changed"]);
  expect(must(await stores.adminUsers.countAdmins())).toBe(1);

  const granted = await Promise.all(claimants.map((claimant) => countEvents(stores, claimant.id, "admin-granted")));
  expect(granted.reduce((total, count) => total + count, 0)).toBe(1);
  const sessions = await Promise.all(
    outcomes.map(async (_, index) => [await isLive(stores, hashOf(index + 1)), await isLive(stores, hashOf(index + 11))]),
  );
  expect(sessions).toEqual(outcomes.map((outcome) => (outcome === "changed" ? [false, true] : [true, false])));
}

async function checkSetDeactivated({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  await signIn(stores, admin.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2));
  const deactivate = (id: string) => stores.adminUsers.setDeactivated({ id, adminId: admin.id, deactivated: true, at: T0 + 1 });

  expect(must(await deactivate(admin.id))).toBe("last-admin-deactivate");
  expect([await isLive(stores, hashOf(1)), await countEvents(stores, admin.id, "account-deactivated")]).toEqual([true, 0]);

  expect(must(await deactivate(user.id))).toBe("changed");
  expect(must(await deactivate(user.id))).toBe("unchanged");
  expect(await isLive(stores, hashOf(2))).toBe(false);
  const events = must(await stores.securityEvents.listByUser(user.id)).filter((event) => event.type === "account-deactivated");
  expect(events.map((event) => event.adminId)).toEqual([admin.id]);

  const promoted = await signUp(stores, "grace");
  const promote = () => stores.adminUsers.setAdmin({ id: promoted.id, adminId: admin.id, isAdmin: true, at: T0 + 2 });
  expect([must(await promote()), must(await promote())]).toEqual(["changed", "unchanged"]);
  expect(await countEvents(stores, promoted.id, "admin-granted")).toBe(1);
}

async function checkResetFactors({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  await registerPasskey(stores, user.id, "credential-1");
  await issueRecoveryCodes(stores, user.id, [hashOf(41)]);
  await signIn(stores, user.id, hashOf(1));
  must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));
  const budget = otpBudget({ ceiling: 2, maxPending: 1 });
  const issue = (at: number) => stores.otpState.issue(user.id, otpState(`code-${at}`, at), 1_000, hashOf(70), budget, NO_ORIGIN);
  must(await issue(T0));
  await guessOtp(stores, user.id, T0 + 1, budget, hashOf(70));
  await guessOtp(stores, user.id, T0 + 2, budget, hashOf(70));
  expect(must(await issue(T0 + 2_000)).status).toBe("locked");
  const before = must(await stores.securityEvents.listByUser(user.id)).length;

  expect(must(await stores.adminUsers.resetFactors({ id: user.id, adminId: admin.id, at: T0 + 3_000 }))).toBe("changed");
  expect([
    must(await stores.factors.listByUser(user.id)),
    must(await stores.credentials.listByUser(user.id)),
    must(await stores.recoveryCodes.remaining(user.id)),
    must(await stores.accessTokens.listByUser(user.id))[0]?.revokedAt,
    await isLive(stores, hashOf(1), T0 + 3_001),
  ]).toEqual([[], [], 0, T0 + 3_000, false]);
  expect(must(await issue(T0 + 4_000)).status).toBe("issued");
  const after = must(await stores.securityEvents.listByUser(user.id));
  expect([after.length, after.filter((event) => event.type === "factors-reset").length]).toEqual([before + 1, 1]);
}

async function checkClearLocks({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  const clear = () => stores.adminUsers.clearLocks({ id: user.id, adminId: admin.id, at: T0 + 10 });

  expect(must(await clear())).toBe("unchanged");
  expect(await countEvents(stores, user.id, "locks-cleared")).toBe(0);
  const budget: AuthGuessBudget = { maxAttempts: 100, lockoutMs: 60_000, ceiling: 1 };
  for (const offset of [0, 1]) must(await stores.factors.countAttempt(user.id, "totp-app", T0 + offset, budget, NO_ORIGIN));
  expect((await readFactor(stores, user.id, "totp-app"))?.lockedAt).toBe(T0 + 1);

  expect(must(await clear())).toBe("changed");
  const cleared = await readFactor(stores, user.id, "totp-app");
  expect([cleared?.lockedAt, cleared?.failedTotal]).toEqual([null, 0]);
  expect(must(await clear())).toBe("unchanged");
  expect(await countEvents(stores, user.id, "locks-cleared")).toBe(1);

  // The last guess the ceiling admits leaves no lock stamped, yet the attempt after it would be refused.
  const real: AuthGuessBudget = { ...UNSPENT_BUDGET, ceiling: AUTH_FACTOR_GUESS_CEILING };
  const guess = async (offset: number) => must(await stores.factors.countAttempt(user.id, "totp-app", T0 + offset, real, NO_ORIGIN));
  for (let count = 1; count < AUTH_FACTOR_GUESS_CEILING; count++) await guess(20 + count);
  expect(must(await clear())).toBe("unchanged");
  await guess(100);
  expect((await readFactor(stores, user.id, "totp-app"))?.lockedAt).toBeNull();
  expect(must(await clear())).toBe("changed");
  const next = await guess(101);
  expect([next.factor?.failedTotal, next.lockStarted]).toEqual([1, false]);
}

async function checkAdminList({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const former = await signUp(stores, "former", true);
  const locked = await signUp(stores, "ada");
  const mailLocked = await signUp(stores, "grace");
  const guessed = await signUp(stores, "alan");
  const unverified = must(await stores.users.create({ email: "new@example.test", emailKey: "new@example.test" }, T0));
  must(await stores.adminUsers.setDeactivated({ id: former.id, adminId: admin.id, deactivated: true, at: T0 }));
  for (const user of [locked, guessed]) await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  await spendTotpGuesses(stores, locked.id, AUTH_FACTOR_GUESS_CEILING);
  await spendTotpGuesses(stores, guessed.id, AUTH_FACTOR_GUESS_CEILING - 1);
  const budget = otpBudget({ maxAttempts: AUTH_OTP_GUESS_CEILING, ceiling: AUTH_OTP_GUESS_CEILING });
  must(await stores.otpState.issue(mailLocked.id, otpState("c2VhbGVk", T0), 60_000, hashOf(1), budget, NO_ORIGIN));
  for (const offset of Array.from({ length: AUTH_OTP_GUESS_CEILING }, (_, index) => index)) {
    must(await stores.otpState.countAttempt(mailLocked.id, T0 + offset, budget, hashOf(1)));
  }

  const listed = async (page: AdminUserPage) => must(await stores.adminUsers.list(page)).map((user) => user.id);
  expect(await listed({ filter: "admins" })).toEqual([former.id, admin.id]);
  expect(await listed({ filter: "deactivated" })).toEqual([former.id]);
  expect(await listed({ filter: "locked" })).toEqual([mailLocked.id, locked.id]);
  expect(await listed({ filter: "unverified" })).toEqual([unverified.id]);
  const locks = async (id: string) => must(await stores.adminUsers.listLocks(id));
  expect([await locks(locked.id), await locks(mailLocked.id), await locks(guessed.id)]).toEqual([["totp-app"], ["email-otp"], []]);
  expect(await listed({ filter: "locked", limit: 1 })).toEqual([mailLocked.id]);
  expect(await listed({ filter: "locked", after: mailLocked.id })).toEqual([locked.id]);
  expect(must(await stores.adminUsers.clearLocks({ id: guessed.id, adminId: admin.id, at: T0 }))).toBe("unchanged");
  for (const user of [locked, mailLocked]) {
    expect(must(await stores.adminUsers.clearLocks({ id: user.id, adminId: admin.id, at: T0 }))).toBe("changed");
  }
  expect(await listed({ filter: "locked" })).toEqual([]);
}

async function checkEventList({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const [ada, grace] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  must(await stores.adminUsers.setDeactivated({ id: ada.id, adminId: admin.id, deactivated: true, at: T0 }));
  await signIn(stores, grace.id, hashOf(1));
  must(await stores.adminUsers.setAdmin({ id: grace.id, adminId: admin.id, isAdmin: true, at: T0 }));

  const listed = async (page: AuthFleetEventPage) => must(await stores.securityEvents.list(page)).map((event) => [event.userId, event.type]);
  const [promoted, signedIn, deactivated] = [
    [grace.id, "admin-granted"],
    [grace.id, "signed-in"],
    [ada.id, "account-deactivated"],
  ];
  expect((await listed({ limit: 200 })).slice(0, 3)).toEqual([promoted, signedIn, deactivated]);
  expect((await listed({ byAdmin: true, limit: 200 })).slice(0, 2)).toEqual([promoted, deactivated]);
  const [first] = must(await stores.securityEvents.list({ byAdmin: true, limit: 1 }));
  expect((await listed({ byAdmin: true, after: first?.id ?? "", limit: 1 })).slice(0, 1)).toEqual([deactivated]);
}

async function checkAdminFindByIds({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [ada, grace] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  const missing = Array.from({ length: 150 }, () => crypto.randomUUID());
  const shouted = ada.id.toUpperCase();
  const found = must(await stores.adminUsers.findByIds([ada.id, shouted, ...missing, "not-a-uuid", grace.id, ada.id]));
  expect([found.size, found.get(ada.id), found.get(shouted), found.get(grace.id)]).toEqual([missing.length + 4, ada, ada, grace]);
  expect([...missing, "not-a-uuid"].filter((id) => found.get(id) !== null)).toEqual([]);
  expect(must(await stores.adminUsers.findByIds([])).size).toBe(0);
}

async function checkAdminRevokeSessions(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const admin = await signUp(stores, "admin", true);
  const [ada, grace] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  await signIn(stores, admin.id, hashOf(9));
  await signIn(stores, grace.id, hashOf(8));
  for (const seed of [1, 2, 3]) await signIn(stores, ada.id, hashOf(seed), T0 + seed);
  const sessionId = must(await stores.sessions.listByUser(ada.id, T0 + 4)).at(-1)?.id ?? "";
  const write = { id: ada.id, adminId: admin.id, at: T0 + 5 };
  const live = () => Promise.all([1, 2, 3, 8, 9].map((seed) => isLive(stores, hashOf(seed), T0 + 6)));

  expect(must(await stores.adminUsers.revokeSessions({ ...write, id: grace.id, sessionId }))).toBe("unchanged");
  expect(must(await stores.adminUsers.revokeSessions({ ...write, sessionId: "not-a-uuid" }))).toBe("unchanged");
  expect(must(await stores.adminUsers.revokeSessions({ ...write, id: admin.id }))).toBe("self");
  expect(must(await stores.adminUsers.revokeSessions({ ...write, id: admin.id.toUpperCase() }))).toBe("self");
  expect(must(await stores.adminUsers.revokeSessions({ ...write, id: crypto.randomUUID() }))).toBe("not-found");
  expect((await withWritesFailing(fixture, () => stores.adminUsers.revokeSessions(write))).ok).toBe(false);
  expect([await live(), await countEvents(stores, ada.id, "sessions-revoked")]).toEqual([[true, true, true, true, true], 0]);

  expect(must(await stores.adminUsers.revokeSessions({ ...write, sessionId }))).toBe("changed");
  expect(must(await stores.adminUsers.revokeSessions({ ...write, sessionId }))).toBe("unchanged");
  expect([await live(), await countEvents(stores, ada.id, "sessions-revoked")]).toEqual([[false, true, true, true, true], 1]);

  expect(must(await stores.adminUsers.revokeSessions(write))).toBe("changed");
  expect(must(await stores.adminUsers.revokeSessions(write))).toBe("unchanged");
  expect(await live()).toEqual([false, false, false, true, true]);
  const revoked = must(await stores.securityEvents.listByUser(ada.id)).filter((event) => event.type === "sessions-revoked");
  expect(revoked.map((event) => [event.adminId, event.sessionId, event.at])).toEqual([
    [admin.id, null, T0 + 5],
    [admin.id, null, T0 + 5],
  ]);
}

async function checkAdminRemove(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const admin = await signUp(stores, "admin", true);
  const kept = await signUp(stores, "ada");
  await signIn(stores, kept.id, hashOf(1));
  await enrollConfirmed(stores, kept.id, "totp-app", secretUnder(1, 9));
  await fixture.referenceUser(kept.id);

  expect(must(await stores.adminUsers.remove({ id: kept.id, adminId: admin.id }))).toBe("referenced");
  expect([
    must(await stores.adminUsers.findById(kept.id))?.id,
    await isLive(stores, hashOf(1)),
    must(await stores.factors.listByUser(kept.id)).length,
    await countEvents(stores, kept.id, "signed-in"),
  ]).toEqual([kept.id, true, 1, 1]);

  const removed = await signUp(stores, "grace");
  await signIn(stores, removed.id, hashOf(2));
  expect(must(await stores.adminUsers.remove({ id: removed.id, adminId: admin.id }))).toBe("changed");
  expect([must(await stores.adminUsers.findById(removed.id)), await isLive(stores, hashOf(2))]).toEqual([null, false]);
  expect(must(await stores.securityEvents.listByUser(removed.id))).toEqual([]);
}

async function endAdministrators(stores: AuthStoreConformanceStores): Promise<readonly string[]> {
  const admin = await signUp(stores, "admin", true);
  const demoted = await signUp(stores, "demoted", true);
  const deactivated = await signUp(stores, "deactivated", true);
  expect([
    must(await stores.adminUsers.setAdmin({ id: demoted.id, adminId: admin.id, isAdmin: false, at: T0 })),
    must(await stores.adminUsers.setDeactivated({ id: deactivated.id, adminId: admin.id, deactivated: true, at: T0 })),
  ]).toEqual(["changed", "changed"]);
  return [demoted.id, deactivated.id, crypto.randomUUID()];
}

async function checkActingAdmin({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const ended = await endAdministrators(stores);
  const user = await signUp(stores, "ada");
  await signIn(stores, user.id, hashOf(1));
  await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  must(await stores.factors.countAttempt(user.id, "totp-app", T0, { ...UNSPENT_BUDGET, ceiling: 1 }, NO_ORIGIN));
  must(await stores.factors.countAttempt(user.id, "totp-app", T0 + 1, { ...UNSPENT_BUDGET, ceiling: 1 }, NO_ORIGIN));
  const held = async () => [
    must(await stores.adminUsers.findById(user.id)),
    must(await stores.factors.listByUser(user.id)),
    must(await stores.securityEvents.listByUser(user.id, { limit: 200 })),
    await isLive(stores, hashOf(1)),
  ];
  const before = await held();

  for (const adminId of ended) {
    const write = { id: user.id, adminId, at: T0 + 2 };
    const answers = [
      await stores.adminUsers.setAdmin({ ...write, isAdmin: true }),
      await stores.adminUsers.setDeactivated({ ...write, deactivated: true }),
      await stores.adminUsers.resetFactors(write),
      await stores.adminUsers.clearLocks(write),
      await stores.adminUsers.revokeSessions(write),
      await stores.adminUsers.remove({ id: user.id, adminId }),
    ];
    expect(answers.map(must)).toEqual(answers.map(() => "actor-not-admin"));
  }
  for (const adminId of ended.slice(0, 2)) {
    expect(must(await stores.adminUsers.revokeSessions({ id: adminId, adminId, at: T0 + 2 }))).toBe("actor-not-admin");
    expect(must(await stores.adminUsers.revokeSessions({ id: user.id, sessionId: "not-a-uuid", adminId, at: T0 + 2 }))).toBe("actor-not-admin");
  }
  expect(await held()).toEqual(before);
}

async function checkIdentityUnlink({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const owner = await signUp(stores, "ada");
  const other = await signUp(stores, "grace");
  const link = must(await stores.identityLinks.link({ userId: owner.id, provider: "github", subject: "1912" }, T0));
  expect(must(await stores.identityLinks.unlink(link.id, other.id))).toBe(false);
  expect(must(await stores.identityLinks.find("github", "1912"))?.id).toBe(link.id);
  expect(must(await stores.identityLinks.unlink(link.id, owner.id))).toBe(true);
  expect(must(await stores.identityLinks.find("github", "1912"))).toBeNull();
}

async function checkOtpDiscard({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const budget = otpBudget();
  const issue = async (token: string, at: number, binding: number) =>
    must(await stores.otpState.issue(user.id, otpState(token, at), 30_000, hashOf(binding), budget, NO_ORIGIN)).status;
  const tokenAt = async (binding: number, at: number) => must(await stores.otpState.read(user.id, at, hashOf(binding)))?.token ?? null;

  expect([await issue("first", T0, 1), await issue("second", T0 + 30_000, 2)]).toEqual(["issued", "issued"]);
  must(await stores.otpState.discard(user.id, "first"));
  expect([await tokenAt(1, T0 + 30_001), await tokenAt(2, T0 + 30_001)]).toEqual([null, "second"]);
  expect(await issue("third", T0 + 30_001, 3)).toBe("refused");

  must(await stores.otpState.discard(user.id, "second"));
  expect(await issue("third", T0 + 30_002, 3)).toBe("issued");
}

async function checkOtpIssue({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const racing = await signUp(stores, "ada");
  const wide = otpBudget({ maxPending: 4 });
  const statuses = await Promise.all(
    [1, 2, 3, 4].map((binding) => stores.otpState.issue(racing.id, otpState(`code-${binding}`, T0), 30_000, hashOf(binding), wide, NO_ORIGIN)),
  );
  expect(statuses.map((outcome) => must(outcome).status).sort()).toEqual(["issued", "refused", "refused", "refused"]);

  const locked = await signUp(stores, "grace");
  const budget = otpBudget({ ceiling: 2, maxPending: 1 });
  const issue = async (at: number) =>
    must(await stores.otpState.issue(locked.id, otpState(`code-${at}`, at), 30_000, hashOf(9), budget, NO_ORIGIN));
  expect(await issue(T0)).toEqual({ status: "issued" });
  await guessOtp(stores, locked.id, T0 + 1, budget, hashOf(9));
  await guessOtp(stores, locked.id, T0 + 2, budget, hashOf(9));
  expect(await issue(T0 + 30_000)).toEqual({ status: "locked", lockedAt: T0 + 30_000 });
  expect(await issue(T0 + 30_001)).toEqual({ status: "refused" });
  expect(await issue(T0 + 60_000)).toEqual({ status: "locked", lockedAt: T0 + 30_000 });
  expect(await countEvents(stores, locked.id, "otp-locked")).toBe(1);
}

async function checkOtpCountAttempt({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const budget = otpBudget({ maxAttempts: 2, windowMs: 1_000, ceiling: 3, maxPending: 1 });
  must(await stores.otpState.issue(user.id, otpState("code", T0), 30_000, hashOf(1), budget, NO_ORIGIN));
  const answers: (readonly [boolean, boolean])[] = [];
  for (const offset of [1, 2, 3, 1_001, 1_002, 1_003, 5_000]) answers.push(await guessOtp(stores, user.id, T0 + offset, budget, hashOf(1)));
  expect(answers).toEqual([
    [true, false],
    [true, false],
    [false, false],
    [true, false],
    [true, false],
    [false, true],
    [false, true],
  ]);
  expect(must(await stores.otpState.read(user.id, T0 + 5_001, hashOf(1)))?.attempts).toBe(2);
  expect(must(await stores.securityEvents.listByUser(user.id))).toEqual([]);
  expect(must(await stores.otpState.issue(user.id, otpState("next", T0 + 40_000), 30_000, hashOf(1), budget, NO_ORIGIN))).toEqual({
    status: "locked",
    lockedAt: T0 + 40_000,
  });
}

async function checkOtpUnlock({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const budget = otpBudget({ ceiling: 1, maxPending: 1 });
  const issue = async (at: number) => must(await stores.otpState.issue(user.id, otpState(`code-${at}`, at), 30_000, hashOf(1), budget, NO_ORIGIN));
  expect(await issue(T0)).toEqual({ status: "issued" });
  await guessOtp(stores, user.id, T0 + 1, budget, hashOf(1));
  const lockedAt = T0 + 30_000;
  expect(await issue(lockedAt)).toEqual({ status: "locked", lockedAt });

  expect(must(await stores.otpState.unlock(user.id, lockedAt - 1, T0 + 30_001))).toBe(false);
  expect(await countEvents(stores, user.id, "locks-cleared")).toBe(0);
  expect(await issue(T0 + 60_000)).toEqual({ status: "locked", lockedAt });

  expect(must(await stores.otpState.unlock(user.id, lockedAt, T0 + 60_001))).toBe(true);
  expect(must(await stores.otpState.unlock(user.id, lockedAt, T0 + 60_002))).toBe(false);
  expect(await countEvents(stores, user.id, "locks-cleared")).toBe(1);
  expect(await issue(T0 + 90_000)).toEqual({ status: "issued" });
}

async function checkOtpBindings({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const budget = otpBudget({ maxAttempts: 2, maxPending: 2 });
  const issue = async (token: string, at: number, binding: number) =>
    must(await stores.otpState.issue(user.id, otpState(token, at), 0, hashOf(binding), budget, NO_ORIGIN)).status;
  const read = async (binding: number) => {
    const state = must(await stores.otpState.read(user.id, T0 + 100, hashOf(binding)));
    return [state?.token, state?.attempts];
  };

  expect([await issue("first", T0, 1), await issue("second", T0 + 1, 2)]).toEqual(["issued", "issued"]);
  const spent: (readonly [boolean, boolean])[] = [];
  for (const offset of [2, 3, 4]) spent.push(await guessOtp(stores, user.id, T0 + offset, budget, hashOf(1)));
  spent.push(await guessOtp(stores, user.id, T0 + 5, budget, hashOf(2)));
  expect(spent.map(([admitted]) => admitted)).toEqual([true, true, false, true]);
  expect([await read(1), await read(2)]).toEqual([
    ["first", 2],
    ["second", 1],
  ]);

  expect(await issue("resent", T0 + 6, 1)).toBe("issued");
  expect([await read(1), await read(2)]).toEqual([
    ["resent", 2],
    ["second", 1],
  ]);
  expect(await issue("third", T0 + 7, 3)).toBe("refused");
}

async function checkAccessTokenRecordUse({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const token = must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));
  const stamps = await Promise.all(Array.from({ length: 5 }, () => stores.accessTokens.recordUse(token.id, T0 + 1, 60_000)));
  expect(stamps.map(must).filter(Boolean)).toHaveLength(1);
  expect(must(await stores.accessTokens.recordUse(token.id, T0 + 60_000, 60_000))).toBe(false);
  expect(must(await stores.accessTokens.recordUse(token.id, T0 + 60_001, 60_000))).toBe(true);
  expect(must(await stores.accessTokens.listByUser(user.id))[0]?.lastUsedAt).toBe(T0 + 60_001);
}

async function checkAccessTokenFindByHash({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  const token = must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));
  const setDeactivated = (deactivated: boolean) => stores.adminUsers.setDeactivated({ id: user.id, adminId: admin.id, deactivated, at: T0 + 1 });
  expect(must(await stores.accessTokens.findByHash(hashOf(50)))?.id).toBe(token.id);

  expect(must(await setDeactivated(true))).toBe("changed");
  expect(must(await stores.accessTokens.findByHash(hashOf(50)))).toBeNull();
  expect(must(await stores.accessTokens.listByUser(user.id))[0]?.revokedAt).toBe(T0 + 1);
  expect(must(await setDeactivated(false))).toBe("changed");
  expect(must(await stores.accessTokens.findByHash(hashOf(50)))?.revokedAt).toBe(T0 + 1);
}

async function checkStoreContract(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const unknown = crypto.randomUUID();
  const user = await signUp(stores, "ada");
  const admin = await signUp(stores, "admin", true);
  const found = [
    await stores.users.findById(unknown),
    await stores.users.findByEmailKey("nobody@example.test"),
    await stores.adminUsers.findById(unknown),
    await stores.sessions.resolve(hashOf(99), T0),
    await stores.factors.find(user.id, "totp-app"),
    await stores.credentials.findByCredentialId("missing"),
    await stores.accessTokens.findByHash(hashOf(98)),
    await stores.identityLinks.find("github", "missing"),
    await stores.challenges.peek("missing"),
  ];
  expect(found.map((outcome) => (outcome.ok ? outcome.data : outcome.error))).toEqual(found.map(() => null));

  const written = [
    await stores.users.markEmailVerified(unknown, user.emailKey, T0),
    await stores.users.claimEmailChange(unknown, T0, 0),
    await stores.sessions.remove(hashOf(99)),
    await stores.sessions.rotate(hashOf(99), hashOf(98)),
    await stores.factors.confirm({ id: unknown, userId: user.id, at: T0, origin: NO_ORIGIN }),
    await stores.credentials.relabel(unknown, user.id, "laptop", T0),
    await stores.accessTokens.revoke(unknown, user.id, T0),
    await stores.identityLinks.unlink(unknown, user.id),
    await stores.otpState.unlock(user.id, T0, T0),
  ];
  expect(written.map((outcome) => (outcome.ok ? outcome.data : outcome.error))).toEqual(written.map(() => false));
  expect(must(await stores.adminUsers.setAdmin({ id: unknown, adminId: admin.id, isAdmin: true, at: T0 }))).toBe("not-found");

  const failures = await withWritesFailing(fixture, async () => [
    await stores.users.create({ email: "grace@example.test", emailKey: "grace@example.test" }, T0),
    await stores.sessions.create({ tokenHash: hashOf(1), userId: user.id, signedInAt: T0, signedInWith: "email-otp" }, null),
    await stores.factors.enroll({ userId: user.id, kind: "totp-app" }, T0),
    await stores.users.markEmailVerified(user.id, user.emailKey, T0 + 1),
  ]);
  expect(failures.map((outcome) => !outcome.ok && outcome.error instanceof AuthStoreError)).toEqual([true, true, true, true]);
  expect([must(await stores.users.findByEmailKey("grace@example.test")), await isLive(stores, hashOf(1))]).toEqual([null, false]);
  expect(must(await stores.securityEvents.listByUser(user.id))).toEqual([]);
}

async function checkChallengesAndNonces({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const challenge = { challenge: "c2lnbi1pbg", sessionId: "session-1" };
  must(await stores.challenges.put("ceremony", challenge, 60));
  expect([must(await stores.challenges.peek("ceremony")), must(await stores.challenges.peek("ceremony"))]).toEqual([challenge, challenge]);
  expect(must(await stores.challenges.take("ceremony"))).toEqual(challenge);
  expect([must(await stores.challenges.take("ceremony")), must(await stores.challenges.peek("ceremony"))]).toEqual([null, null]);

  must(await stores.challenges.put("raced", challenge, 60));
  const takes = await Promise.all(Array.from({ length: 4 }, () => stores.challenges.take("raced")));
  expect(takes.map(must).filter((taken) => taken !== null)).toEqual([challenge]);

  const marks = await Promise.all(Array.from({ length: 4 }, () => stores.nonces.markConsumed("nonce", 60)));
  expect(marks.map(must).filter(Boolean)).toHaveLength(1);
  expect(must(await stores.nonces.markConsumed("nonce", 60))).toBe(false);
}

function refusalOf(outcome: AuthStoreResult<unknown>): string {
  return outcome.ok ? "written" : outcome.error.code;
}

async function expectOneWritten(raced: readonly Promise<AuthStoreResult<unknown>>[]): Promise<void> {
  const answers = (await Promise.all(raced)).map(refusalOf);
  expect(answers.sort()).toEqual([...raced.slice(1).map(() => "conflict"), "written"]);
}

async function checkEphemeraLifetime(fixture: AuthStoreConformanceFixture): Promise<void> {
  const { stores } = fixture;
  const challenge = { challenge: "c2lnbi1pbg", sessionId: "session-1" };
  for (const key of ["peeked", "taken"]) must(await stores.challenges.put(key, challenge, 60));
  expect(must(await stores.nonces.markConsumed("nonce", 60))).toBe(true);

  await fixture.ageEphemera(50_000);
  expect(must(await stores.challenges.peek("peeked"))).toEqual(challenge);
  expect(must(await stores.nonces.markConsumed("nonce", 60))).toBe(false);

  await fixture.ageEphemera(11_000);
  expect([must(await stores.challenges.peek("peeked")), must(await stores.challenges.take("taken"))]).toEqual([null, null]);
}

async function checkUniqueEmailCreate({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const again = { email: "Ada@example.test", emailKey: user.emailKey };
  expect(refusalOf(await stores.users.create(again, T0 + 1))).toBe("conflict");
  expect(must(await stores.adminUsers.list()).map(({ id, email }) => [id, email])).toEqual([[user.id, user.email]]);

  const raced = { email: "grace@example.test", emailKey: "grace@example.test" };
  await expectOneWritten(Array.from({ length: 4 }, () => stores.users.create(raced, T0)));
}

async function checkUniqueEmailChange({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, holder] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  expect(must(await stores.users.claimEmailChange(user.id, T0, 60_000))).toBe(true);
  await signIn(stores, user.id, hashOf(1));
  must(await stores.accessTokens.create({ userId: user.id, tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null }, T0));

  const held = { emailKey: user.emailKey, requestedAt: T0 };
  expect(refusalOf(await stores.users.changeEmail(user.id, holder.email, holder.emailKey, T0 + 5, held))).toBe("conflict");
  expect([must(await stores.users.findById(user.id))?.emailKey, must(await stores.users.findByEmailKey(holder.emailKey))?.id]).toEqual([
    user.emailKey,
    holder.id,
  ]);
  expect([await isLive(stores, hashOf(1)), must(await stores.accessTokens.listByUser(user.id))[0]?.revokedAt]).toEqual([true, null]);
  expect(await countEvents(stores, user.id, "email-changed")).toBe(0);

  expect(must(await stores.users.claimEmailChange(holder.id, T0, 60_000))).toBe(true);
  const free = "free@example.test";
  await expectOneWritten([user, holder].map(({ id, emailKey }) => stores.users.changeEmail(id, free, free, T0 + 6, { emailKey, requestedAt: T0 })));
}

async function checkUniqueWebAuthnId({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, other] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  must(await stores.users.setWebAuthnIdIfAbsent(user.id, hashOf(30), T0));
  expect(refusalOf(await stores.users.setWebAuthnIdIfAbsent(other.id, hashOf(30), T0 + 1))).toBe("conflict");
  expect([must(await stores.users.findByWebAuthnId(hashOf(30)))?.id, must(await stores.users.findById(other.id))?.webauthnId]).toEqual([
    user.id,
    null,
  ]);

  const unset = [await signUp(stores, "edsger"), await signUp(stores, "barbara")];
  await expectOneWritten(unset.map(({ id }) => stores.users.setWebAuthnIdIfAbsent(id, hashOf(31), T0)));
}

async function checkUniqueFactorKind({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const totp = await enrollConfirmed(stores, user.id, "totp-app", secretUnder(1, 9));
  const again = { userId: user.id, kind: "totp-app", secret: secretUnder(1, 10) } as const;
  expect(refusalOf(await stores.factors.enroll(again, T0 + 1))).toBe("conflict");
  expect(must(await stores.factors.listByUser(user.id))).toEqual([totp]);

  await expectOneWritten([1, 2].map(() => stores.factors.enroll({ userId: user.id, kind: "recovery-code" }, T0)));
}

async function checkUniqueCredentialId({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, other] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  await registerPasskey(stores, user.id, "credential");
  await signIn(stores, other.id, hashOf(1));
  const again = { userId: other.id, credentialId: "credential", publicKey: hashOf(61), algorithm: -7, signCount: 0 } as const;
  expect(refusalOf(await stores.credentials.create(again, T0 + 1, originOf(hashOf(1))))).toBe("conflict");
  expect([must(await stores.credentials.findByCredentialId("credential"))?.userId, await readFactor(stores, other.id, "passkey")]).toEqual([
    user.id,
    null,
  ]);
  expect([await isLive(stores, hashOf(1)), await countEvents(stores, other.id, "factor-added")]).toEqual([true, 0]);

  await expectOneWritten(
    [user, other].map(({ id }) => stores.credentials.create({ ...again, userId: id, credentialId: "raced" }, T0 + 2, NO_ORIGIN)),
  );
}

async function checkUniqueIdentity({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, other] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  const identity = { provider: "github", subject: "42" };
  must(await stores.identityLinks.link({ userId: user.id, ...identity }, T0));
  expect(refusalOf(await stores.identityLinks.link({ userId: other.id, ...identity }, T0 + 1))).toBe("conflict");
  expect([must(await stores.identityLinks.find("github", "42"))?.userId, must(await stores.identityLinks.listByUser(other.id))]).toEqual([
    user.id,
    [],
  ]);
  expect(refusalOf(await stores.identityLinks.link({ userId: other.id, provider: "gitlab", subject: "42" }, T0 + 2))).toBe("written");
  await expectOneWritten([user, other].map(({ id }) => stores.identityLinks.link({ userId: id, provider: "github", subject: "43" }, T0)));
}

async function checkUniqueAccessToken({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, other] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  const token = { tokenHash: hashOf(50), label: "ci", scopes: [], expiresAt: null };
  must(await stores.accessTokens.create({ userId: user.id, ...token }, T0));
  expect(refusalOf(await stores.accessTokens.create({ userId: other.id, ...token }, T0 + 1))).toBe("conflict");
  expect([must(await stores.accessTokens.findByHash(hashOf(50)))?.userId, must(await stores.accessTokens.listByUser(other.id))]).toEqual([
    user.id,
    [],
  ]);
  await expectOneWritten([user, other].map(({ id }) => stores.accessTokens.create({ userId: id, ...token, tokenHash: hashOf(51) }, T0)));
}

async function checkUniqueSession({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const [user, other] = [await signUp(stores, "ada"), await signUp(stores, "grace")];
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, other.id, hashOf(2));
  const taken = { tokenHash: hashOf(1), userId: other.id, signedInAt: T0 + 1, signedInWith: "email-otp" } as const;
  expect([
    refusalOf(await stores.sessions.create(taken, hashOf(2))),
    refusalOf(await stores.sessions.rotate(hashOf(2), hashOf(1), { at: T0 + 1, kind: "passkey" })),
  ]).toEqual(["conflict", "conflict"]);
  const owners = await Promise.all([1, 2].map(async (seed) => must(await stores.sessions.resolve(hashOf(seed), T0 + 2))?.user.id));
  expect(owners).toEqual([user.id, other.id]);
  expect([await countEvents(stores, other.id, "signed-in"), await countEvents(stores, other.id, "stepped-up")]).toEqual([1, 0]);
  await expectOneWritten([user, other].map(({ id }) => stores.sessions.create({ ...taken, userId: id, tokenHash: hashOf(3) }, null)));
}

async function checkUniqueRecoveryCode({ stores }: AuthStoreConformanceFixture): Promise<void> {
  const user = await signUp(stores, "ada");
  const factor = must(await stores.factors.enroll({ userId: user.id, kind: "recovery-code" }, T0));
  expect(refusalOf(await stores.recoveryCodes.stage(user.id, [hashOf(20), hashOf(20)], T0))).toBe("conflict");
  expect(must(await stores.recoveryCodes.commit(user.id, factor.id, hashOf(20), T0 + 1, NO_ORIGIN))).toBe(false);
}

async function registerClient(issuer: AuthIssuerConformanceStores, stamp: AuthClientWriteStamp, slug: string): Promise<AuthClient> {
  const origin = `https://${slug}.example.test`;
  return must(
    await issuer.clients.create(
      {
        slug,
        name: slug,
        redirectUris: [`${origin}/auth/callback`],
        postLogoutUris: [`${origin}/`],
        secretHash: hashOf(70),
        access: { policy: "invite" },
      },
      stamp,
    ),
  );
}

async function checkClientSetAccess({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const stamp = { at: T0, adminId: admin.id };
  const client = await registerClient(issuer, stamp, "notes");
  const accessOf = async () => must(await issuer.clients.findById(client.id))?.access;

  expect(must(await issuer.clients.setAccess(client.id, { policy: "open", defaultRole: "reader" }, stamp))).toBe("written");
  expect(await accessOf()).toEqual({ policy: "open", defaultRole: "reader" });
  expect(must(await issuer.clients.setAccess(client.id, { policy: "invite" }, stamp))).toBe("written");
  expect(await accessOf()).toEqual({ policy: "invite" });
  expect(must(await issuer.clientGrants.grantOpenDefault({ userId: admin.id, clientId: client.id }, T0 + 1))).toBeNull();

  expect(must(await issuer.clients.setAccess(crypto.randomUUID(), { policy: "open", defaultRole: "reader" }, stamp))).toBe("not-found");
  const changes = must(await issuer.clientEvents.listByClient(client.id)).filter((event) => event.action === "client-access-changed");
  expect(changes).toHaveLength(2);
}

async function checkClientRoles({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const user = await signUp(fixture.stores, "ada");
  const stamp = { at: T0, adminId: admin.id };
  const { clients, clientGrants } = issuer;
  const { id } = await registerClient(issuer, stamp, "notes");
  const member = { userId: user.id, clientId: id };
  const actionsOf = async () => must(await issuer.clientEvents.listByClient(id)).map((event) => event.action);

  expect(must(await clientGrants.put(member, "reader", stamp))).toBe("written");
  must(await clients.setAccess(id, { policy: "open", defaultRole: "guest" }, stamp));
  const before = [must(await clients.findById(id)), await actionsOf()];
  expect(must(await clients.setRoles(id, ["writer"], stamp))).toEqual({ status: "roles-in-use", inUse: ["guest", "reader"] });
  expect([must(await clients.findById(id)), await actionsOf()]).toEqual(before);

  expect(must(await clients.setRoles(id, ["guest", "reader"], stamp))).toEqual({ status: "written" });
  const listed = [must(await clients.findById(id)), must(await clientGrants.find(member)), await actionsOf()];
  expect(must(await clients.setAccess(id, { policy: "open", defaultRole: "writer" }, stamp))).toBe("role-unlisted");
  expect(must(await clientGrants.put(member, "writer", stamp))).toBe("role-unlisted");
  expect(must(await clientGrants.put({ userId: admin.id, clientId: id }, "writer", stamp))).toBe("role-unlisted");
  expect(must(await clientGrants.find({ userId: admin.id, clientId: id }))).toBeNull();
  expect([must(await clients.findById(id)), must(await clientGrants.find(member)), await actionsOf()]).toEqual(listed);

  must(await clients.setRoles(id, [], stamp));
  expect(must(await clientGrants.put(member, "writer", stamp))).toBe("written");
  expect(must(await clients.setRoles(crypto.randomUUID(), ["reader"], stamp))).toEqual({ status: "not-found" });
}

async function checkUniqueSlug({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const stamp = { at: T0, adminId: admin.id };
  const client = await registerClient(issuer, stamp, "notes");
  const again = {
    slug: "notes",
    name: "Other",
    redirectUris: [],
    postLogoutUris: [],
    secretHash: hashOf(74),
    access: { policy: "invite" },
  } as const;
  expect(refusalOf(await issuer.clients.create(again, stamp))).toBe("conflict");
  expect([must(await issuer.clients.list()), must(await issuer.clientEvents.listByClient(client.id)).length]).toEqual([[client], 1]);
  await expectOneWritten([1, 2].map(() => issuer.clients.create({ ...again, slug: "raced" }, stamp)));
}

async function checkUniqueClientSession({ fixture, issuer }: IssuerSubject): Promise<void> {
  const { stores } = fixture;
  const admin = await signUp(stores, "admin", true);
  const stamp = { at: T0, adminId: admin.id };
  const [notes, books] = [await registerClient(issuer, stamp, "notes"), await registerClient(issuer, stamp, "books")];
  for (const client of [notes, books]) must(await issuer.clientGrants.put({ userId: admin.id, clientId: client.id }, "reader", stamp));
  await signIn(stores, admin.id, hashOf(1));
  const parentId = must(await stores.sessions.listByUser(admin.id, T0 + 1))[0]?.id ?? "";
  const child = { parentId, tokenHash: hashOf(81), signedInAt: T0 };
  must(await issuer.clientSessions.create({ ...child, clientId: notes.id }));
  expect(refusalOf(await issuer.clientSessions.create({ ...child, clientId: books.id }))).toBe("conflict");
  const resolved = await Promise.all([notes, books].map(({ id }) => issuer.clientSessions.resolveForClient(hashOf(81), id, T0 + 1)));
  expect(resolved.map((outcome) => must(outcome) !== null)).toEqual([true, false]);
  await expectOneWritten([notes, books].map(({ id }) => issuer.clientSessions.create({ ...child, tokenHash: hashOf(82), clientId: id })));
}

async function checkGrantOpenDefault({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const [first, second, third] = await Promise.all(["ada", "grace", "edsger"].map((name) => signUp(fixture.stores, name)));
  const stamp = { at: T0, adminId: admin.id };
  const client = await registerClient(issuer, stamp, "notes");
  const grant = async (userId: string, at: number) =>
    must(await issuer.clientGrants.grantOpenDefault({ userId, clientId: client.id }, at))?.role ?? null;

  must(await issuer.clients.setAccess(client.id, { policy: "open", defaultRole: "reader" }, stamp));
  expect([await grant(first?.id ?? "", T0 + 1), await grant(first?.id ?? "", T0 + 2)]).toEqual(["reader", "reader"]);
  must(await issuer.clients.setAccess(client.id, { policy: "invite" }, stamp));
  expect(await grant(second?.id ?? "", T0 + 3)).toBeNull();

  must(await issuer.clients.setAccess(client.id, { policy: "open", defaultRole: "writer" }, stamp));
  must(await issuer.clients.setDisabled(client.id, true, stamp));
  expect(await grant(third?.id ?? "", T0 + 4)).toBeNull();
  must(await issuer.clients.setDisabled(client.id, false, stamp));
  expect([await grant(third?.id ?? "", T0 + 5), await grant(first?.id ?? "", T0 + 6)]).toEqual(["writer", "reader"]);

  const autos = must(await issuer.clientEvents.listByClient(client.id)).filter((event) => event.action === "grant-auto");
  expect(autos.map((event) => [event.userId, event.adminId]).sort()).toEqual(
    [
      [first?.id, null],
      [third?.id, null],
    ].sort(),
  );
}

const INVITED_MS = 30 * 24 * 60 * 60 * 1000;

async function checkInvitationClaim({ fixture, issuer }: IssuerSubject): Promise<void> {
  const { users } = fixture.stores;
  const { clients, clientGrants, clientInvitations } = issuer;
  const admin = await signUp(fixture.stores, "admin", true);
  const stamp = { at: T0, adminId: admin.id };
  const { id: clientId } = await registerClient(issuer, stamp, "notes");
  const invite = async (email: string, role = "reader") => must(await clientInvitations.invite({ clientId, email }, role, stamp));
  const claim = async (userId: string, at = T0 + 1) => must(await clientGrants.claimInvitation({ userId, clientId }, at))?.role ?? null;
  const pending = async (at = T0 + 1) => must(await clientInvitations.listByClient(clientId, at)).map((invitation) => invitation.email);

  const ada = await signUp(fixture.stores, "ada");
  expect([await invite(" ADA@example.test "), await invite("ada@example.test"), await pending()]).toEqual([
    "written",
    "written",
    ["ada@example.test"],
  ]);
  must(await clients.setDisabled(clientId, true, stamp));
  expect(await claim(ada.id)).toBeNull();
  must(await clients.setDisabled(clientId, false, stamp));
  expect([await claim(ada.id, T0 + INVITED_MS), await claim(admin.id), await pending(T0 + INVITED_MS)]).toEqual([null, null, []]);
  expect(await Promise.all([claim(ada.id), claim(ada.id)])).toEqual(["reader", "reader"]);
  expect(await pending()).toEqual([]);

  const unverified = "grace@example.test";
  const grace = must(await users.create({ email: unverified, emailKey: unverified, isAdmin: false, emailVerifiedAt: null }, T0));
  await invite(unverified);
  expect(await claim(grace.id)).toBeNull();
  must(await users.markEmailVerified(grace.id, unverified, T0 + 1));
  expect(await claim(grace.id, T0 + 2)).toBe("reader");

  const edsgerKey = "edsger@example.test";
  const edsger = must(await users.create({ email: edsgerKey, emailKey: edsgerKey, isAdmin: false, emailVerifiedAt: null }, T0));
  const member = { userId: edsger.id, clientId };
  expect(must(await clientGrants.put(member, "writer", stamp))).toBe("invited");
  expect([must(await clientGrants.find(member)), await claim(edsger.id), await pending()]).toEqual([null, null, [edsgerKey]]);
  must(await users.markEmailVerified(edsger.id, edsgerKey, T0 + 1));
  expect(await claim(edsger.id, T0 + 2)).toBe("writer");

  const events = must(await issuer.clientEvents.listByClient(clientId, { limit: 200 })).filter((event) => event.action.startsWith("invitation-"));
  expect(events.map((event) => [event.action, event.userId, event.adminId]).sort()).toEqual(
    [
      ["invitation-added", null, admin.id],
      ["invitation-added", null, admin.id],
      ["invitation-added", null, admin.id],
      ["invitation-claimed", ada.id, null],
      ["invitation-claimed", edsger.id, null],
      ["invitation-claimed", grace.id, null],
    ].sort(),
  );
}

async function checkInvitationDrop({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const user = await signUp(fixture.stores, "ada");
  const stamp = { at: T0, adminId: admin.id };
  const { clients, clientGrants, clientInvitations } = issuer;
  const { id: clientId } = await registerClient(issuer, stamp, "notes");
  const member = { userId: user.id, clientId };
  const invitee = { clientId, email: "ada@example.test" };
  const pending = async () => must(await clientInvitations.listByClient(clientId, T0 + 1));

  must(await clientInvitations.invite(invitee, "reader", stamp));
  expect(must(await clients.setRoles(clientId, ["writer"], stamp))).toEqual({ status: "roles-in-use", inUse: ["reader"] });
  must(await clientGrants.put(member, "writer", stamp));
  expect(await pending()).toEqual([]);
  must(await clientInvitations.invite(invitee, "writer", stamp));
  must(await clientGrants.put(member, "writer", { ...stamp, at: T0 + 1 }));
  expect([await pending(), must(await clientGrants.find(member))?.updatedAt]).toEqual([[], T0]);
  must(await clientInvitations.invite(invitee, "reader", stamp));
  expect(must(await clientGrants.revoke(member, stamp))).toBe(true);
  expect([await pending(), must(await clientGrants.claimInvitation(member, T0 + 1))]).toEqual([[], null]);

  must(await clientInvitations.invite(invitee, "reader", stamp));
  const [held] = await pending();
  const cancel = async () => must(await clientInvitations.cancel({ clientId, id: held?.id ?? "" }, stamp));
  expect([await cancel(), await cancel(), must(await clientGrants.claimInvitation(member, T0 + 1))]).toEqual([true, false, null]);
  must(await clients.setRoles(clientId, ["writer"], stamp));
  expect([must(await clientInvitations.invite(invitee, "reader", stamp)), await pending()]).toEqual(["role-unlisted", []]);
}

async function checkClientEvents({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const user = await signUp(fixture.stores, "ada");
  const stamp = { at: T0, adminId: admin.id };
  const client = await registerClient(issuer, stamp, "notes");
  const member = { userId: user.id, clientId: client.id };
  const uris = { redirectUris: ["https://notes.example.test/callback"], postLogoutUris: ["https://notes.example.test/"] };
  const missing = crypto.randomUUID();

  expect([
    must(await issuer.clients.setUris(client.id, uris, stamp)),
    must(await issuer.clients.rotateSecret(client.id, hashOf(71), stamp)),
    must(await issuer.clients.rotateSecret(client.id, hashOf(72), stamp)),
    must(await issuer.clients.retirePreviousSecret(client.id, stamp)),
    must(await issuer.clients.setDisabled(client.id, true, stamp)),
    must(await issuer.clients.setDisabled(client.id, false, stamp)),
    must(await issuer.clients.setRoles(client.id, ["reader", "writer"], stamp)),
  ]).toEqual([true, "changed", "previous-secret-live", true, true, true, { status: "written" }]);
  must(await issuer.clientGrants.put(member, "reader", stamp));
  must(await issuer.clientGrants.put(member, "reader", stamp));
  must(await issuer.clientGrants.put(member, "writer", stamp));
  expect([must(await issuer.clientGrants.revoke(member, stamp)), must(await issuer.clientGrants.revoke(member, stamp))]).toEqual([true, false]);
  expect([
    must(await issuer.clients.setUris(missing, uris, stamp)),
    must(await issuer.clients.rotateSecret(missing, hashOf(73), stamp)),
    must(await issuer.clients.setDisabled(missing, true, stamp)),
  ]).toEqual([false, "not-found", false]);
  const failed = await withWritesFailing(fixture, () => issuer.clients.setUris(client.id, { ...uris, postLogoutUris: [] }, stamp));
  expect(failed.ok).toBe(false);

  const events = must(await issuer.clientEvents.listByClient(client.id, { limit: 200 }));
  expect(events.map((event) => event.action).sort()).toEqual(
    [
      "client-created",
      "client-updated",
      "secret-rotated",
      "secret-retired",
      "client-disabled",
      "client-enabled",
      "client-roles-changed",
      "grant-added",
      "grant-role-changed",
      "grant-revoked",
    ].sort(),
  );
  expect(events.every((event) => event.adminId === admin.id)).toBe(true);

  const other = await registerClient(issuer, { at: T0, adminId: null }, "books");
  const [latest, second] = must(await issuer.clientEvents.list({ limit: 2 }));
  expect([latest?.clientId, latest?.clientName, latest?.adminId, second?.id]).toEqual([other.id, other.name, null, events[0]?.id]);
  expect(must(await issuer.clientEvents.list({ after: second?.id ?? "", limit: 200 })).map((event) => event.id)).toEqual(
    events.slice(1).map((event) => event.id),
  );
  expect(must(await issuer.clientEvents.list({ byAdmin: true, limit: 200 })).map((event) => event.id)).toEqual(events.map((event) => event.id));
}

async function checkClientUnchanged({ fixture, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(fixture.stores, "admin", true);
  const stamp = { at: T0, adminId: admin.id };
  const { clients } = issuer;
  const { id } = await registerClient(issuer, stamp, "notes");
  const uris = { redirectUris: ["https://notes.example.test/callback"], postLogoutUris: [] };
  const access = { policy: "open", defaultRole: "reader" } as const;
  const actionsOf = async () => must(await issuer.clientEvents.listByClient(id)).map((event) => event.action);
  const clientOf = async () => must(await clients.findById(id));
  const expectNothingWritten = async (write: (at: number) => Promise<AuthStoreResult<unknown>>, answer: unknown = true) => {
    const before = [await clientOf(), await actionsOf()];
    expect(must(await write(T0 + 10))).toEqual(answer);
    expect([await clientOf(), await actionsOf()]).toEqual(before);
  };

  await expectNothingWritten((at) => clients.retirePreviousSecret(id, { ...stamp, at }));
  await expectNothingWritten((at) => clients.setDisabled(id, false, { ...stamp, at }));
  must(await clients.setUris(id, uris, stamp));
  await expectNothingWritten((at) => clients.setUris(id, uris, { ...stamp, at }));
  must(await clients.setAccess(id, access, stamp));
  await expectNothingWritten((at) => clients.setAccess(id, access, { ...stamp, at }), "written");
  must(await clients.setRoles(id, ["reader"], stamp));
  await expectNothingWritten((at) => clients.setRoles(id, ["reader"], { ...stamp, at }), { status: "written" });
  must(await clients.setDisabled(id, true, stamp));
  await expectNothingWritten((at) => clients.setDisabled(id, true, { ...stamp, at }));
}

async function checkClientActingAdmin({ fixture, issuer }: IssuerSubject): Promise<void> {
  const ended = await endAdministrators(fixture.stores);
  const user = await signUp(fixture.stores, "ada");
  const other = await signUp(fixture.stores, "grace");
  const client = await registerClient(issuer, { at: T0, adminId: null }, "notes");
  const member = { userId: user.id, clientId: client.id };
  must(await issuer.clientGrants.put(member, "reader", { at: T0, adminId: null }));
  must(await issuer.clients.rotateSecret(client.id, hashOf(71), { at: T0, adminId: null }));
  must(await issuer.clientInvitations.invite({ clientId: client.id, email: "invited@example.test" }, "reader", { at: T0, adminId: null }));
  const [invited] = must(await issuer.clientInvitations.listByClient(client.id, T0 + 1));
  const uris = { redirectUris: ["https://moved.example.test/callback"], postLogoutUris: [] };
  const held = async () => [
    must(await issuer.clients.findById(client.id)),
    must(await issuer.clientGrants.find(member)),
    must(await issuer.clientInvitations.listByClient(client.id, T0 + 1)),
    must(await issuer.clientEvents.listByClient(client.id, { limit: 200 })),
  ];
  const before = await held();

  for (const adminId of ended) {
    const stamp = { at: T0 + 1, adminId };
    const created = { slug: "second", name: "second", ...uris, secretHash: hashOf(74), access: { policy: "invite" } } as const;
    const answers = [
      await issuer.clients.create(created, stamp),
      await issuer.clients.setUris(client.id, uris, stamp),
      await issuer.clients.setAccess(client.id, { policy: "open", defaultRole: "reader" }, stamp),
      await issuer.clients.setRoles(client.id, ["reader"], stamp),
      await issuer.clients.rotateSecret(client.id, hashOf(72), stamp),
      await issuer.clients.retirePreviousSecret(client.id, stamp),
      await issuer.clients.setDisabled(client.id, true, stamp),
      await issuer.clientGrants.put(member, "writer", stamp),
      await issuer.clientGrants.put({ userId: other.id, clientId: client.id }, "reader", stamp),
      await issuer.clientGrants.revoke(member, stamp),
      await issuer.clientInvitations.invite({ clientId: client.id, email: "other@example.test" }, "reader", stamp),
      await issuer.clientInvitations.cancel({ clientId: client.id, id: invited?.id ?? "" }, stamp),
    ];
    expect(answers.map((answer) => (answer.ok ? answer.data : answer.error.code))).toEqual(answers.map(() => "forbidden"));
  }
  expect(await held()).toEqual(before);
  expect(must(await issuer.clientGrants.find({ userId: other.id, clientId: client.id }))).toBeNull();
}

async function checkAdminRevokeCascade({ fixture: { stores }, issuer }: IssuerSubject): Promise<void> {
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  const stamp = { at: T0, adminId: admin.id };
  const notes = await registerClient(issuer, stamp, "notes");
  must(await issuer.clientGrants.put({ userId: user.id, clientId: notes.id }, "member", stamp));
  await signIn(stores, user.id, hashOf(1));
  await signIn(stores, user.id, hashOf(2), T0 + 1);
  const [second, first] = must(await stores.sessions.listByUser(user.id, T0 + 2)).map((session) => session.id);
  must(await issuer.clientSessions.create({ parentId: first ?? "", clientId: notes.id, tokenHash: hashOf(81), signedInAt: T0 + 1 }));
  must(await issuer.clientSessions.create({ parentId: second ?? "", clientId: notes.id, tokenHash: hashOf(82), signedInAt: T0 + 1 }));
  const resolves = async (seed: number) => must(await issuer.clientSessions.resolveForClient(hashOf(seed), notes.id, T0 + 3)) !== null;
  expect([await resolves(81), await resolves(82)]).toEqual([true, true]);
  expect(must(await stores.adminUsers.revokeSessions({ id: user.id, sessionId: first ?? "", adminId: admin.id, at: T0 + 2 }))).toBe("changed");
  expect([await resolves(81), await resolves(82)]).toEqual([false, true]);
}

async function checkRemoveParent({ fixture, issuer }: IssuerSubject): Promise<void> {
  const { stores } = fixture;
  const admin = await signUp(stores, "admin", true);
  const user = await signUp(stores, "ada");
  const stamp = { at: T0, adminId: admin.id };
  const [notes, books] = [await registerClient(issuer, stamp, "notes"), await registerClient(issuer, stamp, "books")];
  for (const client of [notes, books]) must(await issuer.clientGrants.put({ userId: user.id, clientId: client.id }, "reader", stamp));
  await signIn(stores, user.id, hashOf(1));
  const parentId = must(await stores.sessions.listByUser(user.id, T0 + 1))[0]?.id ?? "";
  must(await issuer.clientSessions.create({ parentId, clientId: notes.id, tokenHash: hashOf(81), signedInAt: T0 }));
  must(await issuer.clientSessions.create({ parentId, clientId: books.id, tokenHash: hashOf(82), signedInAt: T0 }));
  const revocations = async () => must(await stores.securityEvents.listByUser(user.id)).filter((event) => event.type === "sessions-revoked");

  expect(must(await issuer.clientSessions.removeParent(hashOf(81), books.id, T0 + 1))).toBe(false);
  expect([await isLive(stores, hashOf(1), T0 + 1), await revocations()]).toEqual([true, []]);

  expect(must(await issuer.clientSessions.removeParent(hashOf(81), notes.id, T0 + 2))).toBe(true);
  expect([await isLive(stores, hashOf(1), T0 + 3), must(await issuer.clientSessions.resolveForClient(hashOf(82), books.id, T0 + 3))]).toEqual([
    false,
    null,
  ]);
  expect(must(await issuer.clientSessions.removeParent(hashOf(81), notes.id, T0 + 4))).toBe(false);
  expect((await revocations()).map((event) => event.sessionId)).toEqual([parentId]);
}

/** The rules every embedded store is held to. @internal */
export const storeRules: readonly AuthStoreRule<AuthStoreConformanceFixture>[] = [
  {
    rule: "AuthSessionStore.resolve refuses an expired, idle or deactivated row in the read, and resolves when the touch fails",
    check: checkSessionResolve,
  },
  { rule: "AuthSessionStore.create replaces the old row and records signed-in in one batch", check: checkSessionCreate },
  {
    rule: "a session, an access token and an address write write nothing for a deactivated account, nor a sign-in for an address it no longer holds",
    check: checkOwnerAdmitted,
  },
  { rule: "AuthSessionStore.rotate carries every column over and records stepped-up only where a row moved", check: checkSessionRotate },
  { rule: "AuthSessionStore.revokeOthers with a null token hash deletes every session of the user", check: checkSessionRevokeOthers },
  { rule: "UserStore.changeEmail answers false and writes nothing once the held request has moved", check: checkChangeEmail },
  { rule: "UserStore.claimEmailChange refuses inside cooldownMs under concurrent claims", check: checkClaimEmailChange },
  { rule: "AuthSessionStore.resolve answers exactly the owner's confirmed factor kinds, or leaves them out", check: checkSessionKinds },
  { rule: "FactorStore.listConfirmedKinds returns confirmed kinds and no secret", check: checkListConfirmedKinds },
  { rule: "FactorStore.confirm answers false on a confirmed row and records factor-added for non-passkey kinds", check: checkFactorConfirm },
  {
    rule: "FactorStore.countAttempt stamps the lock before the spend, so the lock never falls on an admitted guess",
    check: checkFactorCountAttempt,
  },
  { rule: "FactorStore.recordVerification re-seals nothing on a replayed code or a swapped secret", check: checkFactorRecordVerification },
  { rule: "FactorStore.replaceSecret keeps the user at one confirmed totp-app row throughout", check: checkFactorReplaceSecret },
  { rule: "FactorStore.countSecretsNotUnder counts by the key id in the secret's frame", check: checkCountSecretsNotUnder },
  { rule: "concurrent removals cannot take a user's last two floor factors", check: checkFloorRemovals },
  { rule: "FactorStore.remove deletes the recovery codes with the last factor that needs them", check: checkFactorRemoveRecovery },
  {
    rule: "CredentialStore.create writes the credential and one confirmed passkey factor row together or not at all",
    check: checkCredentialCreate,
  },
  { rule: "CredentialStore.create writes nothing once its origin's session has ended", check: checkCredentialCreateSession },
  { rule: "FactorStore.confirm and RecoveryCodeStore.commit write nothing once their origin's session has ended", check: checkConfirmationSession },
  {
    rule: "a factor change, a recovery code's use and a session revocation write nothing once their origin's session has ended",
    check: checkEndedSessionChanges,
  },
  { rule: "CredentialStore.removeForUser drops the passkey factor row before the recovery codes", check: checkCredentialRemoveForUser },
  { rule: "CredentialStore.recordUse records and clears nothing on a replayed assertion", check: checkCredentialRecordUse },
  { rule: "RecoveryCodeStore.consume of a used code clears and revokes nothing", check: checkRecoveryConsume },
  { rule: "RecoveryCodeStore.commit leaves the old set working on failure and answers false with none staged", check: checkRecoveryCommit },
  { rule: "AdminUserStore.claimFirstAdmin grants once under concurrent claims", check: checkClaimFirstAdmin },
  { rule: "AdminUserStore.setDeactivated signs nobody out on a refused deactivation", check: checkSetDeactivated },
  { rule: "AdminUserStore.resetFactors keeps the user's security events", check: checkResetFactors },
  {
    rule: "AdminUserStore.clearLocks clears an authenticator app at the guess ceiling as well as a stamped lock, and answers unchanged and records nothing where neither is",
    check: checkClearLocks,
  },
  {
    rule: "AdminUserStore.list narrows to administrators, deactivated, locked or unverified accounts, and listLocks names each lock, calling locked what clearLocks unlocks",
    check: checkAdminList,
  },
  {
    rule: "AdminUserStore.findByIds maps every id asked for, whatever their number, with null for one no account holds",
    check: checkAdminFindByIds,
  },
  {
    rule: "AdminUserStore.revokeSessions ends one session or all, naming the administrator only where one went, and refuses their own account",
    check: checkAdminRevokeSessions,
  },
  { rule: "AdminUserStore.remove answers referenced and leaves every child when a constraint refuses", check: checkAdminRemove },
  { rule: "every AdminUserStore write by an account that is no active administrator changes and records nothing", check: checkActingAdmin },
  { rule: "AuthSecurityEventStore.list answers every account's events newest first, and administrators' alone where asked", check: checkEventList },
  { rule: "IdentityLinkStore.unlink of another user's link unlinks nothing", check: checkIdentityUnlink },
  { rule: "OtpStateStore.discard drops only the named code and frees the cooldown only for the last issue", check: checkOtpDiscard },
  { rule: "OtpStateStore.issue hands one code to parallel requests and answers issued, locked or refused", check: checkOtpIssue },
  { rule: "OtpStateStore.countAttempt stamps no lock and opens no window past the ceiling", check: checkOtpCountAttempt },
  { rule: "OtpStateStore.unlock with a stale stamp clears and records nothing", check: checkOtpUnlock },
  { rule: "OtpStateStore keys codes by binding and spends no other browser's window", check: checkOtpBindings },
  { rule: "AccessTokenStore.recordUse stamps once per intervalMs under concurrency", check: checkAccessTokenRecordUse },
  { rule: "AccessTokenStore.findByHash answers null for a deactivated owner's token", check: checkAccessTokenFindByHash },
  {
    rule: "every store answers not-found as data null, I/O as AuthStoreError, and reports whether a write changed a row",
    check: checkStoreContract,
  },
  { rule: "ChallengeStore.take reads and deletes; NonceStore.markConsumed is true only once", check: checkChallengesAndNonces },
  {
    rule: "ChallengeStore.peek and take answer null past the lifetime, and NonceStore refuses a key for the whole of it",
    check: checkEphemeraLifetime,
  },
  {
    rule: "UserStore.create conflicts on an email key another account holds, and lets one of several concurrent creates in",
    check: checkUniqueEmailCreate,
  },
  { rule: "UserStore.changeEmail conflicts on an email key another account holds, and ends no session", check: checkUniqueEmailChange },
  { rule: "UserStore.setWebAuthnIdIfAbsent conflicts on a handle another account holds", check: checkUniqueWebAuthnId },
  { rule: "FactorStore.enroll conflicts on a kind the user already holds, and leaves that row as it was", check: checkUniqueFactorKind },
  { rule: "CredentialStore.create conflicts on a credential id already registered", check: checkUniqueCredentialId },
  { rule: "IdentityLinkStore.link conflicts on a provider and subject already linked", check: checkUniqueIdentity },
  { rule: "AccessTokenStore.create conflicts on a token hash already stored", check: checkUniqueAccessToken },
  { rule: "AuthSessionStore.create and rotate conflict on a token hash already stored, and end no session", check: checkUniqueSession },
  { rule: "RecoveryCodeStore.stage conflicts on a set naming one code twice, and stages none of it", check: checkUniqueRecoveryCode },
];

/** The rules the auth host's stores are held to beside them. @internal */
export const issuerRules: readonly AuthStoreRule<IssuerSubject>[] = [
  {
    rule: "AuthClientStore's writes answer as written, move no stamp and record nothing where the client already holds what they ask",
    check: checkClientUnchanged,
  },
  { rule: "AuthClientStore.setAccess never leaves open without a role or invite with one", check: checkClientSetAccess },
  { rule: "no role outside a client's list is granted, made its default or left held by a new list", check: checkClientRoles },
  { rule: "AuthClientStore.create conflicts on a slug another client holds", check: checkUniqueSlug },
  { rule: "AuthClientSessionStore.create conflicts on a token hash already stored", check: checkUniqueClientSession },
  { rule: "AuthClientGrantStore.grantOpenDefault grants nothing after a switch to invite or a disable", check: checkGrantOpenDefault },
  {
    rule: "AuthClientGrantStore.claimInvitation grants only a live invitation's role, to its verified address, once, while the client is enabled",
    check: checkInvitationClaim,
  },
  {
    rule: "an invitation holds its role in the client's list and goes with a grant given, repeated or revoked, a repeated grant keeping its stamp",
    check: checkInvitationDrop,
  },
  { rule: "every AuthClientStore and AuthClientGrantStore write records one event only where it matched", check: checkClientEvents },
  {
    rule: "every AuthClientStore, AuthClientGrantStore and AuthClientInvitationStore write by an account that is no active administrator answers forbidden",
    check: checkClientActingAdmin,
  },
  { rule: "AdminUserStore.revokeSessions deletes every app session under the session it ends, and no other", check: checkAdminRevokeCascade },
  { rule: "AuthClientSessionStore.removeParent records only where a parent goes, and deletes its children", check: checkRemoveParent },
];
