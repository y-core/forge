import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { base32Decode } from "../../crypto/primitives/base32";
import { base64urlEncode } from "../../crypto/primitives/base64";
import { bytesToHex } from "../../crypto/primitives/bytes";
import { sha256 } from "../../crypto/primitives/digest";
import { hotpCode, totpCounter } from "../../crypto/primitives/hotp";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_FACTOR_GUESS_CEILING } from "../config";
import { AuthStoreError } from "../errors";
import { importAuthKeyRing } from "../keys/ring";
import { createChallengeStore } from "../stores/challenges";
import { createFactorStore } from "../stores/factors";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthSqlite } from "../stores/schema.fixture";
import type { AuthChallenge, AuthFactor, AuthFactorInput, ChallengeStore, FactorStore } from "../types";
import { createFakeChallengeStore, createFakeFactorCaller, installTimingProbe } from "./factors.fixture";
import type { TimingProbeHandle } from "./factors.fixture";
import { createFactorRegistry } from "./registry";
import { createTotpAppFactor } from "./totp-app";
import type {
  AuthFactorCaller,
  AuthFactorChallenge,
  AuthFactorReason,
  AuthSecondFactorRequirement,
  ImplicitFactorService,
  RecoveryCodeFactorService,
} from "./types";

const fixedUserId = generateUuidv7();
const PERIOD = 30;
const AT = 1_700_000_010_000;
const fixedCurrent = totpCounter(Math.floor(AT / 1000), { period: PERIOD });
const enroller = createFakeFactorCaller("browser-a", new Uint8Array(32).fill(4));

const ROOT_OLD = "2c83943e16eb5c3741d74260b4751de91afeab397689cfd139f7263b21aec037";
const ROOT_NEW = "9d1f4b6a0c27e8531fa4d90b6e2c7148ab35f0d962741ec8530b9af62d418c75";

let ring: KeyRing;
let rotated: KeyRing;

beforeAll(async () => {
  ring = await importAuthKeyRing([ROOT_OLD]);
  rotated = await importAuthKeyRing([ROOT_NEW, ROOT_OLD]);
});

interface StoreSpy {
  store: FactorStore;
  rows: AuthFactor[];
  advances: { id: string; counter: number; resealed: boolean }[];
  verifications: { guesses: number | null; sessionTokenHash: Uint8Array | null }[];
  removals: string[];
  spent: Map<string, number>;
  origins: [string, Uint8Array | null][];
  challenges: ChallengeStore;
  pending: Map<string, AuthChallenge>;
}

function createFakeFactors(seed: AuthFactor | null = null): StoreSpy {
  const rows: AuthFactor[] = seed ? [seed] : [];
  const advances: { id: string; counter: number; resealed: boolean }[] = [];
  const verifications: { guesses: number | null; sessionTokenHash: Uint8Array | null }[] = [];
  const removals: string[] = [];
  const origins: [string, Uint8Array | null][] = [];
  const spent = new Map<string, number>();
  const lastSpentAt = new Map<string, number>();
  const challenges = createFakeChallengeStore();
  const pending = challenges.held;

  const store: FactorStore = {
    listByUser: (userId) => Promise.resolve(ok(rows.filter((row) => row.userId === userId))),
    find: (userId, kind) => Promise.resolve(ok(rows.find((row) => row.userId === userId && row.kind === kind) ?? null)),
    listConfirmedKinds: (userId, kinds) =>
      Promise.resolve(
        ok(rows.filter((row) => row.userId === userId && kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
      ),
    enroll: (input: AuthFactorInput, at) => {
      const row: AuthFactor = {
        id: generateUuidv7(),
        userId: input.userId,
        kind: input.kind,
        secret: input.secret ?? null,
        lastCounter: null,
        failedAttempts: 0,
        failedTotal: 0,
        lockedAt: null,
        lastVerifiedAt: null,
        confirmedAt: input.confirmedAt ?? null,
        createdAt: at,
        updatedAt: at,
      };
      rows.push(row);
      return Promise.resolve(ok(row));
    },
    countAttempt: (userId, kind, at, { maxAttempts, lockoutMs }) => {
      const row = rows.find((held) => held.userId === userId && held.kind === kind);
      if (!row) return Promise.resolve(ok({ factor: null, lockStarted: false }));
      const used = spent.get(row.id) ?? 0;
      const lastSpent = lastSpentAt.get(row.id) ?? 0;
      if (used >= maxAttempts && lastSpent > at - lockoutMs) return Promise.resolve(ok({ factor: null, lockStarted: false }));
      spent.set(row.id, used >= maxAttempts ? 1 : used + 1);
      lastSpentAt.set(row.id, at);
      return Promise.resolve(ok({ factor: { ...row, failedAttempts: spent.get(row.id) ?? 0, updatedAt: at }, lockStarted: false }));
    },
    confirm: ({ id, at, origin }) => {
      origins.push(["confirm", origin.sessionTokenHash]);
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok(false));
      rows[index] = { ...row, confirmedAt: at, updatedAt: at };
      return Promise.resolve(ok(true));
    },
    recordVerification: ({ id, counter, at, frame, guesses, origin, resealed }) => {
      advances.push({ id, counter, resealed: resealed !== undefined });
      verifications.push({ guesses, sessionTokenHash: origin.sessionTokenHash });
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row || row.secret === null || bytesToHex(row.secret) !== bytesToHex(frame)) return Promise.resolve(ok(false));
      if (row.lastCounter !== null && row.lastCounter >= counter) return Promise.resolve(ok(false));
      rows[index] = { ...row, lastCounter: counter, lastVerifiedAt: at, updatedAt: at, ...(resealed === undefined ? {} : { secret: resealed }) };
      spent.set(id, 0);
      return Promise.resolve(ok(true));
    },
    replaceSecret: ({ id, userId, secret, counter, at, origin }) => {
      origins.push(["replace", origin.sessionTokenHash]);
      const index = rows.findIndex((row) => row.id === id && row.userId === userId && row.kind === "totp-app" && row.confirmedAt !== null);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok(false));
      rows[index] = { ...row, secret, lastCounter: counter, lastVerifiedAt: at, updatedAt: at };
      spent.set(id, 0);
      return Promise.resolve(ok(true));
    },
    countSecretsNotUnder: (kind, kid) =>
      Promise.resolve(
        ok(rows.filter((row) => row.kind === kind && row.secret !== null && base64urlEncode(row.secret.subarray(0, 6)) !== kid).length),
      ),
    remove: ({ id, origin }) => {
      removals.push(id);
      origins.push(["remove", origin.sessionTokenHash]);
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) return Promise.resolve(ok("not-found" as const));
      rows.splice(index, 1);
      return Promise.resolve(ok("changed" as const));
    },
  };
  return { store, rows, advances, verifications, removals, spent, origins, challenges, pending };
}

const refuse = () => Promise.resolve(err("unavailable" as const));

const EMAIL_OTP: ImplicitFactorService<"email-otp"> = {
  kind: "email-otp",
  enrollment: "implicit",
  capabilities: { stepUp: true },
  challengeTtlMs: 600_000,
  codeDigits: 6,
  codePeriodSeconds: null,
  reissueAfterMs: null,
  createChallenge: refuse,
  verifyChallenge: refuse,
  listEnrollments: () => Promise.resolve(ok([])),
};

const RECOVERY_CODE: RecoveryCodeFactorService = {
  ...EMAIL_OTP,
  kind: "recovery-code",
  enrollment: "explicit",
  codeDigits: null,
  beginEnrollment: refuse,
  completeEnrollment: refuse,
  remaining: () => Promise.resolve(ok(0)),
};

function resolveOver(spy: StoreSpy, requirement: AuthSecondFactorRequirement) {
  return createFactorRegistry(spy.store, {
    primary: EMAIL_OTP,
    second: { offered: [{ service: build(spy), requirement }], recovery: RECOVERY_CODE },
  }).resolve(fixedUserId);
}

function factor(spy: StoreSpy): AuthFactor {
  const row = spy.rows[0];
  if (!row) throw new Error("no factor row");
  return row;
}

function build(spy: StoreSpy, maxAttempts?: number, lockoutMs?: number, keys: KeyRing = ring) {
  return createTotpAppFactor({
    keys,
    factors: spy.store,
    challenges: spy.challenges,
    issuer: "Forge Demo",
    account: () => "person@example.com",
    period: PERIOD,
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    ...(lockoutMs === undefined ? {} : { lockoutMs }),
  });
}

async function wrongCode(secret: Uint8Array<ArrayBuffer>): Promise<string> {
  const live = await Promise.all([fixedCurrent - 1, fixedCurrent, fixedCurrent + 1].map((counter) => hotpCode(secret, counter)));
  for (let candidate = 0; ; candidate++) {
    const digits = String(candidate).padStart(6, "0");
    if (!live.includes(digits)) return digits;
  }
}

async function enrolled(spy: StoreSpy, at: number = AT, caller: AuthFactorCaller = enroller): Promise<Uint8Array<ArrayBuffer>> {
  const service = build(spy);
  const begun = await service.beginEnrollment(fixedUserId, at, caller);
  if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
  return base32Decode((begun.data.options as { secret: string }).secret);
}

async function insertSession(sqlite: AuthSqlite, caller: AuthFactorCaller): Promise<void> {
  await sqlite.d1.binding
    .prepare("INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 99)")
    .bind(convertUuidToBytes(generateUuidv7()), caller.sessionTokenHash, convertUuidToBytes(fixedUserId))
    .run();
}

async function confirmed(spy: StoreSpy): Promise<Uint8Array<ArrayBuffer>> {
  const secret = await enrolled(spy);
  const completed = await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
  if (!completed.ok) throw new Error(`confirmation refused: ${completed.error}`);
  spy.rows[0] = { ...factor(spy), lastCounter: null };
  return secret;
}

describe("createTotpAppFactor — the session an enrollment change names", () => {
  it("hands the store the acting session's hash on dropping an unfinished row and on the confirming write", async () => {
    const keep = new Uint8Array(32).fill(5);
    const spy = createFakeFactors({
      id: generateUuidv7(),
      userId: fixedUserId,
      kind: "totp-app",
      secret: null,
      lastCounter: null,
      failedAttempts: 0,
      failedTotal: 0,
      lockedAt: null,
      lastVerifiedAt: null,
      confirmedAt: null,
      createdAt: 1,
      updatedAt: 1,
    });
    const secret = await enrolled(spy, AT, createFakeFactorCaller("browser-a", keep));
    await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller("browser-a", keep));
    expect(spy.origins).toEqual([
      ["remove", keep],
      ["confirm", keep],
    ]);
  });
});

describe("createTotpAppFactor — the capability matrix", () => {
  it("offers step-up only, because an authenticator app proves possession and does not identify", () => {
    const service = build(createFakeFactors());
    expect(service.capabilities).toEqual({ stepUp: true });
    expect(service.enrollment).toBe("explicit");
    expect(service.kind).toBe("totp-app");
  });
});

describe("createTotpAppFactor — enrollment", () => {
  it("emits the base32 secret and an otpauth URI carrying the same bytes", async () => {
    const spy = createFakeFactors();
    const begun = await build(spy).beginEnrollment(fixedUserId, AT, enroller);
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    const emitted = begun.data.options as { secret: string; uri: string };
    expect(emitted.uri).toBe(
      `otpauth://totp/Forge%20Demo:person%40example.com?secret=${emitted.secret}&issuer=Forge%20Demo&algorithm=SHA1&digits=6&period=30`,
    );
  });

  it("stores no plaintext secret in the row it writes", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    const stored = factor(spy).secret;
    expect(stored).not.toBeNull();
    expect(bytesToHex(stored ?? new Uint8Array())).not.toContain(bytesToHex(secret));
  });

  it("leaves the row unconfirmed until a first correct code, so a half-finished ceremony grants nothing", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    expect(factor(spy).confirmedAt).toBeNull();
    expect(await build(spy).createChallenge(fixedUserId, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "not-enrolled" });
    expect(await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "not-enrolled",
    });

    const completed = await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
    expect(completed.ok && completed.data.confirmedAt).toBe(AT);
    expect(factor(spy).confirmedAt).toBe(AT);
  });

  it("refuses a wrong code at completion, leaving the row unconfirmed", async () => {
    const spy = createFakeFactors();
    await enrolled(spy);
    expect(await build(spy).completeEnrollment(fixedUserId, "000000", AT, enroller)).toEqual({ ok: false, error: "unrecognized" });
    expect(factor(spy).confirmedAt).toBeNull();
  });

  it("re-offers the unconfirmed row's own secret, so a re-render does not rotate it", async () => {
    const spy = createFakeFactors();
    const first = await enrolled(spy);
    const second = await enrolled(spy);
    expect(bytesToHex(second)).toBe(bytesToHex(first));
    expect(spy.removals).toHaveLength(0);
    expect(spy.rows).toHaveLength(1);
  });

  it("re-offers the unconfirmed row's secret up to a moment before 15 minutes from its creation", async () => {
    const spy = createFakeFactors();
    const first = await enrolled(spy);
    const second = await enrolled(spy, AT + 15 * 60_000 - 1);
    expect({ same: bytesToHex(second) === bytesToHex(first), removals: spy.removals.length, rows: spy.rows.length }).toEqual({
      same: true,
      removals: 0,
      rows: 1,
    });
  });

  it("replaces an unconfirmed row 15 minutes old with a new secret, so whoever began that enrollment does not know the one confirmed", async () => {
    const spy = createFakeFactors();
    const first = await enrolled(spy);
    const second = await enrolled(spy, AT + 15 * 60_000);
    expect({ same: bytesToHex(second) === bytesToHex(first), removals: spy.removals.length, rows: spy.rows.length }).toEqual({
      same: false,
      removals: 1,
      rows: 1,
    });
  });

  it("re-offers the same provisioning URI too, so the QR code a page renders does not change either", async () => {
    const spy = createFakeFactors();
    const service = build(spy);
    const first = await service.beginEnrollment(fixedUserId, AT, enroller);
    const second = await service.beginEnrollment(fixedUserId, AT, enroller);
    expect(first.ok && second.ok && second.data.options).toEqual(first.ok ? first.data.options : null);
  });

  it("replaces a row whose sealed secret no longer opens, rather than locking the user out of enrolling", async () => {
    const spy = createFakeFactors();
    const first = await enrolled(spy);
    spy.rows[0] = { ...(spy.rows[0] as AuthFactor), secret: new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer> };
    const second = await enrolled(spy);
    expect(spy.removals).toHaveLength(1);
    expect(spy.rows).toHaveLength(1);
    expect(bytesToHex(second)).not.toBe(bytesToHex(first));
  });

  it("reports a lost enrollment race as `already-enrolled`, the same reason the non-racing case gives", async () => {
    const spy = createFakeFactors();
    spy.store.enroll = () => Promise.resolve(err(new AuthStoreError("conflict", "factors.enroll")));
    expect(await build(spy).beginEnrollment(fixedUserId, AT, enroller)).toEqual({ ok: false, error: "already-enrolled" });
  });

  it("refuses to re-enroll over a confirmed factor, which would disable a working one", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
    expect(await build(spy).beginEnrollment(fixedUserId, AT, enroller)).toEqual({ ok: false, error: "already-enrolled" });
  });
});

describe("createTotpAppFactor — the attempt ceiling", () => {
  it("spends a guess on every wrong code, and refuses the correct one once the budget is gone", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, 2);
    const wrong = await wrongCode(secret);

    expect(await service.verifyChallenge(fixedUserId, wrong, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
    expect(await service.verifyChallenge(fixedUserId, wrong, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
    expect(await service.verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "too-many-attempts",
    });
  });

  it("clears the spent guesses on an accepted code, so a mistyped digit is not cumulative", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, 2);

    await service.verifyChallenge(fixedUserId, await wrongCode(secret), AT, createFakeFactorCaller());
    expect((await service.verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller())).ok).toBe(true);
    expect(spy.spent.get(factor(spy).id)).toBe(0);
  });

  it("lets the lockout expire, so a correct code after the window succeeds", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, 2, 60_000);
    const wrong = await wrongCode(secret);

    await service.verifyChallenge(fixedUserId, wrong, AT, createFakeFactorCaller());
    await service.verifyChallenge(fixedUserId, wrong, AT + 1, createFakeFactorCaller());
    expect(await service.verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT + 59_000, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "too-many-attempts",
    });
    const later = AT + 61_001;
    const code = await hotpCode(secret, totpCounter(Math.floor(later / 1000), { period: PERIOD }));
    expect((await service.verifyChallenge(fixedUserId, code, later, createFakeFactorCaller())).ok).toBe(true);
  });

  it("states its configured lockout as the attempt window, the span past the last counted guess that a spent budget refuses", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, 1, 90_000);
    await service.verifyChallenge(fixedUserId, await wrongCode(secret), AT, createFakeFactorCaller());

    const stated = service.attemptWindowMs ?? 0;
    const codeAt = async (at: number) => hotpCode(secret, totpCounter(Math.floor(at / 1000), { period: PERIOD }));
    const before = await service.verifyChallenge(fixedUserId, await codeAt(AT + stated - 1), AT + stated - 1, createFakeFactorCaller());
    const lapsed = await service.verifyChallenge(fixedUserId, await codeAt(AT + stated), AT + stated, createFakeFactorCaller());
    expect({ stated, before, lapsed: lapsed.ok }).toEqual({ stated: 90_000, before: { ok: false, error: "too-many-attempts" }, lapsed: true });
  });

  it("states TOTP's fifteen-minute lockout as the attempt window when none is configured", () => {
    expect(build(createFakeFactors()).attemptWindowMs).toBe(900_000);
  });

  it("holds the ceiling against the enrollment ceremony too, since that is a code the same secret answers", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    const service = build(spy, 1);

    expect(await service.completeEnrollment(fixedUserId, await wrongCode(secret), AT, enroller)).toEqual({ ok: false, error: "unrecognized" });
    expect(await service.completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller)).toEqual({
      ok: false,
      error: "too-many-attempts",
    });
    expect(factor(spy).confirmedAt).toBeNull();
  });
});

describe("createTotpAppFactor — the lock across guess windows", () => {
  const KEEP = new Uint8Array(32).fill(6);
  const refused = (spy: StoreSpy, after: (spy: StoreSpy) => void) => {
    spy.store.countAttempt = () => {
      after(spy);
      return Promise.resolve(ok({ factor: null, lockStarted: false }));
    };
  };

  it("spends each guess under the per-window budget and the library's ceiling, from the acting session", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const spends: unknown[] = [];
    const count = spy.store.countAttempt;
    spy.store.countAttempt = (...args) => {
      spends.push(args);
      return count(...args);
    };
    await build(spy, 4, 120_000).verifyChallenge(fixedUserId, await wrongCode(secret), AT, createFakeFactorCaller("browser-a", KEEP));
    expect(spends).toEqual([
      [fixedUserId, "totp-app", AT, { maxAttempts: 4, lockoutMs: 120_000, ceiling: AUTH_FACTOR_GUESS_CEILING }, { sessionTokenHash: KEEP }],
    ]);
  });

  it("answers `lock-started` for the guess that began the lock, comparing nothing and advancing no counter", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const advancedBefore = spy.advances.length;
    spy.store.countAttempt = () => Promise.resolve(ok({ factor: null, lockStarted: true }));
    const outcome = await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller());
    expect({ outcome, advanced: spy.advances.length - advancedBefore }).toEqual({ outcome: { ok: false, error: "lock-started" }, advanced: 0 });
  });

  it("hands recordVerification the wrong codes before this one and the acting session, once they reach maxAttempts", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const count = spy.store.countAttempt;
    const spentAt = async (failedTotal: number) => {
      spy.store.countAttempt = async (...args) => {
        const spent = await count(...args);
        return spent.ok && spent.data.factor ? ok({ ...spent.data, factor: { ...spent.data.factor, failedTotal } }) : spent;
      };
      spy.rows[0] = { ...factor(spy), lastCounter: null };
      return build(spy, 5).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller("browser-a", KEEP));
    };
    const outcomes = [await spentAt(8), await spentAt(6), await spentAt(5)];
    expect({ guessed: outcomes.map((outcome) => outcome.ok && outcome.data.guessed), handed: spy.verifications.slice(-3) }).toEqual({
      guessed: [{ factorKind: "totp-app", guesses: 7 }, { factorKind: "totp-app", guesses: 5 }, undefined],
      handed: [
        { guesses: 7, sessionTokenHash: KEEP },
        { guesses: 5, sessionTokenHash: KEEP },
        { guesses: null, sessionTokenHash: KEEP },
      ],
    });
  });

  const REFUSALS: { name: string; after: (spy: StoreSpy) => void; expected: string }[] = [
    { name: "a locked row", after: (spy) => (spy.rows[0] = { ...factor(spy), lockedAt: AT - 1 }), expected: "locked" },
    { name: "an unlocked row whose window is spent", after: () => {}, expected: "too-many-attempts" },
    { name: "a row removed before the spend", after: (spy) => spy.rows.splice(0), expected: "not-enrolled" },
  ];

  for (const { name, after, expected } of REFUSALS) {
    it(`answers \`${expected}\` to a refused spend against ${name}, even for the correct code, recording no verification`, async () => {
      const spy = createFakeFactors();
      const secret = await confirmed(spy);
      const advancedBefore = spy.advances.length;
      refused(spy, after);
      const outcome = await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller());
      expect({ outcome, advanced: spy.advances.length - advancedBefore }).toEqual({ outcome: { ok: false, error: expected }, advanced: 0 });
    });
  }
});

describe("createTotpAppFactor — the guess ceiling over the SQLite store", () => {
  const LOCKOUT = 60_000;
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    await insertSession(sqlite, enroller);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  function over(maxAttempts: number) {
    return createTotpAppFactor({
      keys: ring,
      factors: createFactorStore(sqlite.client),
      challenges: createFakeFactors().challenges,
      issuer: "Forge Demo",
      account: () => "person@example.com",
      period: PERIOD,
      maxAttempts,
      lockoutMs: LOCKOUT,
    });
  }

  const counterAt = (at: number) => totpCounter(Math.floor(at / 1000), { period: PERIOD });
  const codeAt = (secret: Uint8Array<ArrayBuffer>, at: number) => hotpCode(secret, counterAt(at));

  async function wrongAt(secret: Uint8Array<ArrayBuffer>, at: number): Promise<string> {
    const live = await Promise.all([-1, 0, 1].map((step) => hotpCode(secret, counterAt(at) + step)));
    for (let candidate = 0; ; candidate++) {
      const digits = String(candidate).padStart(6, "0");
      if (!live.includes(digits)) return digits;
    }
  }

  const guessAt = (index: number, maxAttempts: number) => AT + 60_000 + Math.floor(index / maxAttempts) * 2 * LOCKOUT + (index % maxAttempts);

  async function begun(service: ReturnType<typeof over>): Promise<Uint8Array<ArrayBuffer>> {
    const started = await service.beginEnrollment(fixedUserId, AT, enroller);
    if (!started.ok) throw new Error(`enrollment refused: ${started.error}`);
    return base32Decode((started.data.options as { secret: string }).secret);
  }

  async function confirmedOver(service: ReturnType<typeof over>): Promise<Uint8Array<ArrayBuffer>> {
    const secret = await begun(service);
    const completed = await service.completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
    if (!completed.ok) throw new Error(`confirmation refused: ${completed.error}`);
    return secret;
  }

  async function wrongGuesses(service: ReturnType<typeof over>, secret: Uint8Array<ArrayBuffer>, count: number, maxAttempts: number) {
    const answers: string[] = [];
    for (let index = 0; index < count; index++) {
      const at = guessAt(index, maxAttempts);
      const outcome = await service.verifyChallenge(fixedUserId, await wrongAt(secret, at), at, createFakeFactorCaller());
      answers.push(outcome.ok ? "accepted" : outcome.error);
    }
    return answers;
  }

  it("locks once a ceiling of wrong codes spans many windows, then refuses even the right code however many windows pass", async () => {
    const service = over(5);
    const secret = await confirmedOver(service);
    expect(await wrongGuesses(service, secret, AUTH_FACTOR_GUESS_CEILING, 5)).toEqual(Array(AUTH_FACTOR_GUESS_CEILING).fill("unrecognized"));

    const answers: string[] = [];
    for (const windows of [1, 2, 50]) {
      const at = guessAt(AUTH_FACTOR_GUESS_CEILING - 1, 5) + windows * 2 * LOCKOUT;
      const outcome = await service.verifyChallenge(fixedUserId, await codeAt(secret, at), at, createFakeFactorCaller());
      answers.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(answers).toEqual(["lock-started", "locked", "locked"]);
  });

  it("does not lock on one whole window of typos at the widest per-window budget, accepting the right code once it lapses", async () => {
    const service = over(20);
    const secret = await confirmedOver(service);
    expect(await wrongGuesses(service, secret, 20, 20)).toEqual(Array(20).fill("unrecognized"));
    const at = guessAt(19, 20) + LOCKOUT;
    expect((await service.verifyChallenge(fixedUserId, await codeAt(secret, at), at, createFakeFactorCaller())).ok).toBe(true);
  });

  async function guessEvents() {
    const listed = await sqlite.d1.binding
      .prepare("SELECT factor_kind, at FROM auth_security_events WHERE type = 'factor-guesses'")
      .all<{ factor_kind: string; at: number }>();
    return listed.results;
  }

  async function factorRow() {
    return sqlite.d1.binding.prepare("SELECT failed_total, failed_attempts, locked_at FROM auth_factors").first<Record<string, unknown>>();
  }

  it("answers the count of maxAttempts or more wrong codes since the last success with the code that follows, records one factor-guesses row and still clears the count", async () => {
    const service = over(5);
    const secret = await confirmedOver(service);
    expect(await wrongGuesses(service, secret, 5, 5)).toEqual(Array(5).fill("unrecognized"));
    const at = guessAt(4, 5) + LOCKOUT;
    expect({
      verified: await service.verifyChallenge(fixedUserId, await codeAt(secret, at), at, createFakeFactorCaller()),
      events: await guessEvents(),
      row: await factorRow(),
    }).toEqual({
      verified: { ok: true, data: { kind: "totp-app", userId: fixedUserId, verifiedAt: at, guessed: { factorKind: "totp-app", guesses: 5 } } },
      events: [{ factor_kind: "totp-app", at }],
      row: { failed_total: 0, failed_attempts: 0, locked_at: null },
    });
  });

  it("answers no count and records nothing for a code after fewer wrong ones than maxAttempts, and still clears the count", async () => {
    const service = over(5);
    const secret = await confirmedOver(service);
    await wrongGuesses(service, secret, 4, 5);
    const at = guessAt(4, 5);
    const verified = await service.verifyChallenge(fixedUserId, await codeAt(secret, at), at, createFakeFactorCaller());
    expect({ guessed: verified.ok && "guessed" in verified.data, events: await guessEvents(), row: await factorRow() }).toEqual({
      guessed: false,
      events: [],
      row: { failed_total: 0, failed_attempts: 0, locked_at: null },
    });
  });

  it("records nothing for a confirming code however many wrong ones went before it, since an unfinished enrollment has no last success", async () => {
    const service = over(5);
    const secret = await begun(service);
    for (let index = 0; index < 6; index++) {
      const at = guessAt(index, 5);
      await service.completeEnrollment(fixedUserId, await wrongAt(secret, at), at, enroller);
    }
    const at = guessAt(5, 5) + LOCKOUT;
    expect({
      completed: (await service.completeEnrollment(fixedUserId, await codeAt(secret, at), at, enroller)).ok,
      events: await guessEvents(),
    }).toEqual({ completed: true, events: [] });
  });

  it("refuses an unfinished enrollment at the ceiling as `too-many-attempts`, never starting a lock", async () => {
    const service = over(5);
    const secret = await begun(service);
    const answers: string[] = [];
    for (let index = 0; index <= AUTH_FACTOR_GUESS_CEILING; index++) {
      const at = guessAt(index, 5);
      const presented = index < AUTH_FACTOR_GUESS_CEILING ? await wrongAt(secret, at) : await codeAt(secret, at);
      const outcome = await service.completeEnrollment(fixedUserId, presented, at, enroller);
      answers.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(answers).toEqual([...Array(AUTH_FACTOR_GUESS_CEILING).fill("unrecognized"), "too-many-attempts"]);
  });
});

describe("createTotpAppFactor — the row a guess is spent on", () => {
  function spendLandsOnAnotherRow(spy: StoreSpy): void {
    spy.store.countAttempt = () => Promise.resolve(ok({ factor: { ...factor(spy), id: generateUuidv7() }, lockStarted: false }));
  }

  it("answers `unavailable` to a step-up, comparing nothing and advancing no counter", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const advancedBefore = spy.advances.length;
    spendLandsOnAnotherRow(spy);
    const outcome = await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller());
    expect({ outcome, advanced: spy.advances.length - advancedBefore }).toEqual({ outcome: { ok: false, error: "unavailable" }, advanced: 0 });
  });

  it("answers `unavailable` to a confirming code, leaving the row unconfirmed", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    spendLandsOnAnotherRow(spy);
    const outcome = await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
    expect({ outcome, confirmed: factor(spy).confirmedAt }).toEqual({ outcome: { ok: false, error: "unavailable" }, confirmed: null });
  });
});

describe("createTotpAppFactor — re-sealing a secret under the ring's active key", () => {
  function sealedUnder(spy: StoreSpy): string {
    return base64urlEncode((factor(spy).secret as Uint8Array<ArrayBuffer>).subarray(0, 6));
  }

  it("re-seals on an accepted code whose frame is under a retired key", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    expect(sealedUnder(spy)).toBe(ring.activeKeyId);
    expect(
      (
        await build(spy, undefined, undefined, rotated).verifyChallenge(
          fixedUserId,
          await hotpCode(secret, fixedCurrent),
          AT,
          createFakeFactorCaller(),
        )
      ).ok,
    ).toBe(true);
    expect(sealedUnder(spy)).toBe(rotated.activeKeyId);
    expect(spy.advances.at(-1)?.resealed).toBe(true);
  });

  it("leaves a frame already under the active key alone, so a verification spends no `totpWrap` nonce", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const before = bytesToHex(factor(spy).secret as Uint8Array<ArrayBuffer>);
    expect((await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller())).ok).toBe(true);
    expect(bytesToHex(factor(spy).secret as Uint8Array<ArrayBuffer>)).toBe(before);
    expect(spy.advances.at(-1)?.resealed).toBe(false);
  });

  it("re-seals to a secret that still opens, and still answers the same codes", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, undefined, undefined, rotated);
    await service.verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller());
    const later = AT + PERIOD * 1000;
    const code = await hotpCode(secret, totpCounter(Math.floor(later / 1000), { period: PERIOD }));
    expect((await service.verifyChallenge(fixedUserId, code, later, createFakeFactorCaller())).ok).toBe(true);
  });

  it("re-seals nothing on a replayed code, because the write it rides is the one the replay refuses", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const service = build(spy, undefined, undefined, rotated);
    const code = await hotpCode(secret, fixedCurrent);
    expect((await service.verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller())).ok).toBe(true);
    const resealedTo = bytesToHex(factor(spy).secret as Uint8Array<ArrayBuffer>);
    expect(await service.verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "consumed" });
    expect(bytesToHex(factor(spy).secret as Uint8Array<ArrayBuffer>)).toBe(resealedTo);
  });

  it("counts the rows a retiring key still holds, and stops counting the one it just re-sealed", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    expect(await spy.store.countSecretsNotUnder("totp-app", rotated.activeKeyId)).toEqual({ ok: true, data: 1 });
    await build(spy, undefined, undefined, rotated).verifyChallenge(
      fixedUserId,
      await hotpCode(secret, fixedCurrent),
      AT,
      createFakeFactorCaller(),
    );
    expect(await spy.store.countSecretsNotUnder("totp-app", rotated.activeKeyId)).toEqual({ ok: true, data: 0 });
  });
});

describe("createTotpAppFactor — a secret that will never open again", () => {
  async function stranded(spy: StoreSpy): Promise<void> {
    await confirmed(spy);
    spy.rows[0] = { ...factor(spy), secret: new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer> };
  }

  it("answers `unusable` and leaves the row confirmed with its bytes intact", async () => {
    const spy = createFakeFactors();
    await stranded(spy);
    const refused = await build(spy).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());
    expect({ refused, confirmed: factor(spy).confirmedAt !== null, secret: factor(spy).secret }).toEqual({
      refused: { ok: false, error: "unusable" },
      confirmed: true,
      secret: new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer>,
    });
  });

  it("spends no guess, since the code was never checked against anything", async () => {
    const spy = createFakeFactors();
    await stranded(spy);
    await build(spy, 2).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());
    expect(spy.spent.get(factor(spy).id) ?? 0).toBe(0);
  });

  it("verifies the same row again once the sealed bytes are restored", async () => {
    const spy = createFakeFactors();
    const held = await confirmed(spy);
    const sealed = factor(spy).secret;
    spy.rows[0] = { ...factor(spy), secret: new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer> };
    await build(spy).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());
    spy.rows[0] = { ...factor(spy), secret: sealed };
    expect(await build(spy).verifyChallenge(fixedUserId, await hotpCode(held, fixedCurrent), AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "totp-app", userId: fixedUserId, verifiedAt: AT },
    });
  });

  it("answers `already-enrolled` to `beginEnrollment` on the confirmed row, removing nothing", async () => {
    const spy = createFakeFactors();
    await stranded(spy);
    expect({ begun: await build(spy).beginEnrollment(fixedUserId, AT, enroller), removals: spy.removals.length }).toEqual({
      begun: { ok: false, error: "already-enrolled" },
      removals: 0,
    });
  });

  it("keeps demanding a step-up, and never answers `satisfied`, however often the unusable code is presented", async () => {
    const outcomes: Record<string, unknown> = {};
    for (const requirement of ["optional", "mandatory"] as const) {
      const spy = createFakeFactors();
      await stranded(spy);
      for (let presented = 0; presented < 3; presented++)
        await build(spy, 2).verifyChallenge(fixedUserId, "000000", AT + presented, createFakeFactorCaller());
      outcomes[requirement] = await resolveOver(spy, requirement);
    }
    expect(outcomes).toEqual({
      optional: { ok: true, data: { status: "step-up-required", kinds: ["totp-app"] } },
      mandatory: { ok: true, data: { status: "step-up-required", kinds: ["totp-app"] } },
    });
  });

  it("replaces an unconfirmed row whose secret will not open with a fresh enrollment", async () => {
    const spy = createFakeFactors();
    await enrolled(spy);
    spy.rows[0] = { ...factor(spy), secret: new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer> };
    const begun = await build(spy).beginEnrollment(fixedUserId, AT, enroller);
    expect({ ok: begun.ok, removals: spy.removals.length, confirmed: factor(spy).confirmedAt }).toEqual({ ok: true, removals: 1, confirmed: null });
  });
});

describe("createTotpAppFactor — a sealing key merely absent from the ring", () => {
  let strangers: KeyRing;

  beforeAll(async () => {
    strangers = await importAuthKeyRing([ROOT_NEW]);
  });

  it("leaves the factor confirmed and answers `unusable`, spending no guess", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);

    const refused = await build(spy, undefined, undefined, strangers).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());

    expect({ refused, confirmed: factor(spy).confirmedAt !== null, spent: spy.spent.get(factor(spy).id) ?? 0 }).toEqual({
      refused: { ok: false, error: "unusable" },
      confirmed: true,
      spent: 0,
    });
  });

  it("still resolves `step-up-required`, since the row it could not open stays confirmed", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    await build(spy, undefined, undefined, strangers).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());
    expect(await resolveOver(spy, "optional")).toEqual({ ok: true, data: { status: "step-up-required", kinds: ["totp-app"] } });
  });

  it("verifies the same row again once the key is back on the ring", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    await build(spy, undefined, undefined, strangers).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller());
    expect(await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "totp-app", userId: fixedUserId, verifiedAt: AT },
    });
  });

  it("replaces an unconfirmed row on `beginEnrollment`, since its ceremony was never finished", async () => {
    const spy = createFakeFactors();
    await enrolled(spy);

    const begun = await build(spy, undefined, undefined, strangers).beginEnrollment(fixedUserId, AT, enroller);

    expect({ ok: begun.ok, removals: spy.removals.length }).toEqual({ ok: true, removals: 1 });
  });
});

describe("createTotpAppFactor — the ranges it holds at construction", () => {
  function factory(overrides: Partial<Parameters<typeof createTotpAppFactor>[0]>) {
    return () =>
      createTotpAppFactor({
        keys: ring,
        factors: createFakeFactors().store,
        challenges: createFakeFactors().challenges,
        issuer: "Forge Demo",
        account: () => "person@example.com",
        ...overrides,
      });
  }

  it("refuses a secret below the 16-byte floor at construction, not at the first enrollment", () => {
    expect(factory({ secretBytes: 4 })).toThrow(
      "createTotpAppFactor: secretBytes is 4, below the 16-byte floor — the 128 bits RFC 4226 §4 R6 states for a shared secret.",
    );
  });

  it("accepts both ends of the secret range themselves", () => {
    expect(factory({ secretBytes: 16 })).not.toThrow();
    expect(factory({ secretBytes: 64 })).not.toThrow();
  });

  it("refuses a secret past the 64-byte ceiling, which HMAC would hash back down anyway", () => {
    expect(factory({ secretBytes: 65 })).toThrow(
      "createTotpAppFactor: secretBytes is 65, above the 64-byte ceiling — HMAC hashes a longer key down to its block size, so the extra bytes carry no entropy.",
    );
    expect(factory({ secretBytes: 4096 })).toThrow("above the 64-byte ceiling");
  });

  it("refuses a code narrower than RFC 4226 allows", () => {
    expect(factory({ digits: 5 })).toThrow("createTotpAppFactor: digits is 5, below the 6-digit floor — the shortest code RFC 4226 §5.3 allows.");
  });

  it("refuses a code wider than dynamic truncation fills uniformly", () => {
    expect(factory({ digits: 9 })).toThrow(
      "createTotpAppFactor: digits is 9, above the 8-digit ceiling — the widest code dynamic truncation fills uniformly from its 31 bits.",
    );
  });

  it("accepts both code widths themselves", () => {
    expect(factory({ digits: 6 })).not.toThrow();
    expect(factory({ digits: 8 })).not.toThrow();
  });

  it("refuses a step shorter than the drift window can carry", () => {
    expect(factory({ period: 14 })).toThrow(
      "createTotpAppFactor: period is 14, below the 15-second floor — below it the drift window is the only thing keeping a code answerable.",
    );
  });

  it("refuses a step that would keep one code live for longer than six minutes", () => {
    expect(factory({ period: 121 })).toThrow(
      "createTotpAppFactor: period is 121, above the 120-second ceiling — one step either side of it already keeps a code live for six minutes.",
    );
  });

  it("accepts both step bounds themselves", () => {
    expect(factory({ period: 15 })).not.toThrow();
    expect(factory({ period: 120 })).not.toThrow();
  });

  it("refuses a fraction, which the counter arithmetic would otherwise carry silently", () => {
    expect(factory({ period: 30.5 })).toThrow("createTotpAppFactor: period is 30.5, which is not a whole number.");
  });

  it("refuses a ceiling no mistyped digit could survive, and one wide enough to be none", () => {
    expect(factory({ maxAttempts: 0 })).toThrow(
      "createTotpAppFactor: maxAttempts is 0, below the 1-attempt floor — a single mistyped digit would otherwise lock the factor out.",
    );
    expect(factory({ maxAttempts: 21 })).toThrow(
      "createTotpAppFactor: maxAttempts is 21, above the 20-attempt ceiling — beyond it the drift window hands an attacker more of a six-digit space than it withholds.",
    );
  });

  it("refuses a lockout window shorter than a minute, and one past a day", () => {
    expect(factory({ lockoutMs: 59_999 })).toThrow(
      "createTotpAppFactor: lockoutMs is 59999, below the 60000-millisecond floor — a shorter window hands the spent budget back before an attacker has to slow down.",
    );
    expect(factory({ lockoutMs: 86_400_001 })).toThrow(
      "createTotpAppFactor: lockoutMs is 86400001, above the 86400000-millisecond ceiling — a window past a day is the permanent lock this exists to prevent.",
    );
  });

  it("accepts every knob omitted", () => {
    expect(factory({})).not.toThrow();
  });
});

describe("createTotpAppFactor — the drift window", () => {
  it("accepts the current step and both neighbors, and refuses ±2", async () => {
    for (const step of [-2, -1, 0, 1, 2]) {
      const spy = createFakeFactors();
      const secret = await confirmed(spy);
      const outcome = await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent + step), AT, createFakeFactorCaller());
      expect(`${step}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${step}: ${Math.abs(step) <= 1 ? "accepted" : "unrecognized"}`);
    }
  });
});

describe("createTotpAppFactor — replay inside one step", () => {
  it("refuses a code presented a second time within its step", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);

    const code = await hotpCode(secret, fixedCurrent);
    expect((await build(spy).verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller())).ok).toBe(true);
    expect(await build(spy).verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "consumed" });
    expect(factor(spy).lastCounter).toBe(fixedCurrent);
  });

  it("refuses the previous step's code once the current one has been accepted", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, createFakeFactorCaller());
    expect(await build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent - 1), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "consumed",
    });
  });

  it("refuses the confirming code itself as a step-up, because confirmation already spent that step", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    const code = await hotpCode(secret, fixedCurrent);
    expect((await build(spy).completeEnrollment(fixedUserId, code, AT, enroller)).ok).toBe(true);
    expect(await build(spy).verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "consumed" });
  });
});

describe("createTotpAppFactor — the challenge and the enrollment list", () => {
  it("names the step boundary the code the user is about to read stops working at", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
    const challenge = await build(spy).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    expect(challenge).toEqual({ ok: true, data: { kind: "totp-app", expiresAt: (fixedCurrent + 1) * PERIOD * 1000 } });
  });

  it("lists the one row this factor owns, and nothing when there is none", async () => {
    const spy = createFakeFactors();
    expect(await build(spy).listEnrollments(fixedUserId)).toEqual({ ok: true, data: [] });
    await enrolled(spy);
    const listed = await build(spy).listEnrollments(fixedUserId);
    expect(listed.ok && listed.data.map((row) => row.kind)).toEqual(["totp-app"]);
  });

  it("reports `not-enrolled` for a user who has no row at all", async () => {
    const spy = createFakeFactors();
    expect(await build(spy).verifyChallenge(fixedUserId, "000000", AT, createFakeFactorCaller())).toEqual({ ok: false, error: "not-enrolled" });
  });
});

describe("createTotpAppFactor — the code comparison is constant-time", () => {
  let handle: TimingProbeHandle | null = null;

  afterEach(() => {
    handle?.restore();
    handle = null;
  });

  it("asks the constant-time primitive once per drift step, and is told no by every one", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const wrong = await wrongCode(secret);
    handle = installTimingProbe();
    const outcome = await build(spy).verifyChallenge(fixedUserId, wrong, AT, createFakeFactorCaller());
    expect({ compared: handle.probe.compared, outcome }).toEqual({
      compared: [false, false, false],
      outcome: { ok: false, error: "unrecognized" },
    });
  });

  it("stops at the step it is told yes by, so the current code is answered by the primitive", async () => {
    const spy = createFakeFactors();
    const secret = await confirmed(spy);
    const code = await hotpCode(secret, fixedCurrent);
    handle = installTimingProbe();
    const outcome = await build(spy).verifyChallenge(fixedUserId, code, AT, createFakeFactorCaller());
    expect({ compared: handle.probe.compared, accepted: outcome.ok }).toEqual({ compared: [false, true], accepted: true });
  });
});

describe("createTotpAppFactor — replacing a confirmed app", () => {
  const ACTING = new Uint8Array(32).fill(5);
  const ELSEWHERE = new Uint8Array(32).fill(6);
  const NEXT = AT + PERIOD * 1000;

  async function replacing(spy: StoreSpy, keep = ACTING, at = AT): Promise<Uint8Array<ArrayBuffer>> {
    const begun = await build(spy).beginReplacement(fixedUserId, at, createFakeFactorCaller("browser-a", keep));
    if (!begun.ok) throw new Error(`replacement refused: ${begun.error}`);
    return base32Decode((begun.data.options as { secret: string }).secret);
  }

  it("refuses to begin for a user with no row, or with only an unconfirmed one", async () => {
    const spy = createFakeFactors();
    const begin = () => build(spy).beginReplacement(fixedUserId, AT, createFakeFactorCaller("browser-a", ACTING));
    const none = await begin();
    await enrolled(spy);
    const held = [...spy.pending.keys()];
    expect([none, await begin(), [...spy.pending.keys()]]).toEqual([
      { ok: false, error: "not-enrolled" },
      { ok: false, error: "not-enrolled" },
      held,
    ]);
  });

  it("resumes the same pending secret for the same session, and mints another for a different one", async () => {
    const spy = createFakeFactors();
    const live = await confirmed(spy);
    const first = await replacing(spy);
    const again = await replacing(spy, ACTING, AT + 60_000);
    const elsewhere = await replacing(spy, ELSEWHERE);
    expect({ resumed: bytesToHex(again) === bytesToHex(first), elsewhere: bytesToHex(elsewhere) === bytesToHex(first) }).toEqual({
      resumed: true,
      elsewhere: false,
    });
    expect([bytesToHex(first), bytesToHex(elsewhere)]).not.toContain(bytesToHex(live));
  });

  it("leaves the live secret verifying until the replacement commits", async () => {
    const spy = createFakeFactors();
    const live = await confirmed(spy);
    await replacing(spy);
    expect(await build(spy).verifyChallenge(fixedUserId, await hotpCode(live, fixedCurrent), AT, createFakeFactorCaller())).toMatchObject({
      ok: true,
    });
  });

  it("commits on a code from the new secret, after which the old one fails and the new one verifies", async () => {
    const spy = createFakeFactors();
    const live = await confirmed(spy);
    const enrollment = [...spy.pending.keys()];
    const next = await replacing(spy);
    const replaced = await build(spy).completeReplacement(
      fixedUserId,
      await hotpCode(next, fixedCurrent),
      AT,
      createFakeFactorCaller("browser-a", ACTING),
    );
    const caller = createFakeFactorCaller();
    expect({
      replaced: replaced.ok && { lastCounter: replaced.data.lastCounter, lastVerifiedAt: replaced.data.lastVerifiedAt },
      origin: spy.origins.at(-1),
      held: [...spy.pending.keys()],
      old: await build(spy).verifyChallenge(fixedUserId, await hotpCode(live, fixedCurrent + 1), NEXT, caller),
      fresh: (await build(spy).verifyChallenge(fixedUserId, await hotpCode(next, fixedCurrent + 1), NEXT, caller)).ok,
    }).toEqual({
      replaced: { lastCounter: fixedCurrent, lastVerifiedAt: AT },
      origin: ["replace", ACTING],
      held: enrollment,
      old: { ok: false, error: "unrecognized" },
      fresh: true,
    });
  });

  it("drops the pending secret at `maxAttempts` wrong codes, and never spends the live row's budget", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const next = await replacing(spy);
    const caller = createFakeFactorCaller("browser-a", ACTING);
    const wrong = await wrongCode(next);
    const outcomes = [];
    for (let attempt = 0; attempt < 3; attempt++) outcomes.push(await build(spy, 3).completeReplacement(fixedUserId, wrong, AT, caller));
    outcomes.push(await build(spy, 3).completeReplacement(fixedUserId, await hotpCode(next, fixedCurrent), AT, caller));
    expect({ outcomes, spent: spy.spent.get(factor(spy).id) ?? 0, failedAttempts: factor(spy).failedAttempts }).toEqual({
      outcomes: [
        { ok: false, error: "unrecognized" },
        { ok: false, error: "unrecognized" },
        { ok: false, error: "too-many-attempts" },
        { ok: false, error: "expired" },
      ],
      spent: 0,
      failedAttempts: 0,
    });
  });

  it("refuses a pending secret past its lifetime, or one held for another user", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const next = await replacing(spy);
    const later = AT + 15 * 60_000;
    const lapsed = await build(spy).completeReplacement(
      fixedUserId,
      await hotpCode(next, totpCounter(Math.floor(later / 1000), { period: PERIOD })),
      later,
      createFakeFactorCaller("browser-a", ACTING),
    );
    const foreign = await replacing(spy);
    const stranger = await build(spy).completeReplacement(
      generateUuidv7(),
      await hotpCode(foreign, fixedCurrent),
      AT,
      createFakeFactorCaller("browser-a", ACTING),
    );
    expect([lapsed, stranger]).toEqual([
      { ok: false, error: "expired" },
      { ok: false, error: "expired" },
    ]);
  });

  it("replaces an app whose live secret no longer opens under the ring, after which the new one verifies", async () => {
    const spy = createFakeFactors();
    const live = await confirmed(spy);
    const keyless = await importAuthKeyRing([ROOT_NEW]);
    const unopened = await build(spy, undefined, undefined, keyless).verifyChallenge(
      fixedUserId,
      await hotpCode(live, fixedCurrent),
      AT,
      createFakeFactorCaller(),
    );
    const begun = await build(spy, undefined, undefined, keyless).beginReplacement(fixedUserId, AT, createFakeFactorCaller("browser-a", ACTING));
    if (!begun.ok) throw new Error(`replacement refused: ${begun.error}`);
    const next = base32Decode((begun.data.options as { secret: string }).secret);
    const replaced = await build(spy, undefined, undefined, keyless).completeReplacement(
      fixedUserId,
      await hotpCode(next, fixedCurrent),
      AT,
      createFakeFactorCaller("browser-a", ACTING),
    );
    const fresh = await build(spy, undefined, undefined, keyless).verifyChallenge(
      fixedUserId,
      await hotpCode(next, fixedCurrent + 1),
      NEXT,
      createFakeFactorCaller(),
    );
    expect({ unopened, replaced: replaced.ok, fresh: fresh.ok }).toEqual({
      unopened: { ok: false, error: "unusable" },
      replaced: true,
      fresh: true,
    });
  });

  it("answers `not-enrolled` when the row was removed before the replacement committed", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const next = await replacing(spy);
    spy.rows.splice(0, 1);
    expect(
      await build(spy).completeReplacement(fixedUserId, await hotpCode(next, fixedCurrent), AT, createFakeFactorCaller("browser-a", ACTING)),
    ).toEqual({ ok: false, error: "not-enrolled" });
  });

  it("refuses a code from the old secret whose check raced the commit, as `consumed`", async () => {
    const spy = createFakeFactors();
    const live = await confirmed(spy);
    const next = await replacing(spy);
    const racing: FactorStore = {
      ...spy.store,
      countAttempt: async (...args) => {
        const spent = await spy.store.countAttempt(...args);
        await build(spy).completeReplacement(fixedUserId, await hotpCode(next, fixedCurrent - 1), AT, createFakeFactorCaller("browser-a", ACTING));
        return spent;
      },
    };
    // Under a rotated ring the old frame opens stale, so an unguarded write would re-seal it back over the new one.
    const service = createTotpAppFactor({ keys: rotated, factors: racing, challenges: spy.challenges, issuer: "Forge Demo", account: () => "a" });
    const caller = createFakeFactorCaller();
    expect({
      old: await service.verifyChallenge(fixedUserId, await hotpCode(live, fixedCurrent), AT, caller),
      resealed: spy.advances.at(-1)?.resealed,
      fresh: (await build(spy).verifyChallenge(fixedUserId, await hotpCode(next, fixedCurrent + 1), NEXT, caller)).ok,
    }).toEqual({ old: { ok: false, error: "consumed" }, resealed: true, fresh: true });
  });
});

describe("createTotpAppFactor — showing a pending enrollment without changing it", () => {
  const REUSE_MS = 15 * 60_000;

  const writesOf = (spy: StoreSpy) => ({ removals: spy.removals, origins: spy.origins, advances: spy.advances, spent: spy.spent.size });
  const NO_WRITES = { removals: [], origins: [], advances: [], spent: 0 };

  it("answers nothing for an account with no row, and writes nothing", async () => {
    const spy = createFakeFactors();
    expect({ peeked: await build(spy).peekEnrollment(fixedUserId, AT, enroller), rows: spy.rows, writes: writesOf(spy) }).toEqual({
      peeked: { ok: true, data: null },
      rows: [],
      writes: NO_WRITES,
    });
  });

  it("answers the secret and link the enrollment began with, and writes nothing", async () => {
    const spy = createFakeFactors();
    const begun = await build(spy).beginEnrollment(fixedUserId, AT, enroller);
    const before = structuredClone(spy.rows);
    const peeked = await build(spy).peekEnrollment(fixedUserId, AT + 1, enroller);
    expect({ same: peeked.ok && begun.ok && peeked.data?.options, rows: spy.rows, writes: writesOf(spy) }).toEqual({
      same: begun.ok ? begun.data.options : false,
      rows: before,
      writes: NO_WRITES,
    });
  });

  it("answers the secret up to the end of its reuse window and nothing from then on, leaving the row as it was", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    const before = structuredClone(spy.rows);
    const inside = await build(spy).peekEnrollment(fixedUserId, AT + REUSE_MS - 1, enroller);
    const past = await build(spy).peekEnrollment(fixedUserId, AT + REUSE_MS, enroller);
    expect({
      inside: inside.ok && inside.data !== null && base32Decode((inside.data.options as { secret: string }).secret),
      past,
      rows: spy.rows,
      writes: writesOf(spy),
    }).toEqual({ inside: secret, past: { ok: true, data: null }, rows: before, writes: NO_WRITES });
  });

  it("refuses a confirmed enrollment as already enrolled", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    expect(await build(spy).peekEnrollment(fixedUserId, AT, enroller)).toEqual({ ok: false, error: "already-enrolled" });
  });

  it("shows nothing and confirms nothing on an entry held for another user, though it names this user's row", async () => {
    const spy = createFakeFactors();
    const secret = await enrolled(spy);
    for (const [key, record] of spy.pending) spy.pending.set(key, { ...record, userId: generateUuidv7() });
    expect({
      peeked: await build(spy).peekEnrollment(fixedUserId, AT, enroller),
      completed: await build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller),
      confirmedAt: spy.rows[0]?.confirmedAt,
    }).toEqual({ peeked: { ok: true, data: null }, completed: { ok: false, error: "expired" }, confirmedAt: null });
  });
});

describe("createTotpAppFactor — showing a pending replacement without spending it", () => {
  const ACTING = new Uint8Array(32).fill(5);
  const caller = createFakeFactorCaller("browser-a", ACTING);

  async function replacing(spy: StoreSpy): Promise<Uint8Array<ArrayBuffer>> {
    const begun = await build(spy).beginReplacement(fixedUserId, AT, caller);
    if (!begun.ok) throw new Error(`replacement refused: ${begun.error}`);
    return base32Decode((begun.data.options as { secret: string }).secret);
  }

  const secretOf = (peeked: Awaited<ReturnType<ReturnType<typeof build>["peekReplacement"]>>) =>
    peeked.ok && peeked.data !== null ? bytesToHex(base32Decode((peeked.data.options as { secret: string }).secret)) : peeked;

  it("refuses a session with no token, answers not-enrolled with no confirmed app, and nothing with nothing pending", async () => {
    const none = createFakeFactors();
    const settled = createFakeFactors();
    await confirmed(settled);
    expect([
      await build(settled).peekReplacement(fixedUserId, AT, createFakeFactorCaller("browser-a", null)),
      await build(none).peekReplacement(fixedUserId, AT, caller),
      await build(settled).peekReplacement(fixedUserId, AT, caller),
    ]).toEqual([
      { ok: false, error: "unavailable" },
      { ok: false, error: "not-enrolled" },
      { ok: true, data: null },
    ]);
  });

  it("answers the pending secret as often as asked, leaving the entry exactly as it was held", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const next = await replacing(spy);
    const held = structuredClone([...spy.pending]);
    const peeks = [await build(spy).peekReplacement(fixedUserId, AT, caller), await build(spy).peekReplacement(fixedUserId, AT + 1, caller)];
    expect({ peeks: peeks.map(secretOf), pending: [...spy.pending] }).toEqual({ peeks: [bytesToHex(next), bytesToHex(next)], pending: held });
  });

  it("answers nothing for an entry held for another user under this session's key, or one past its lifetime", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const enrollment = new Set(spy.pending.keys());
    await replacing(spy);
    const lapsed = await build(spy).peekReplacement(fixedUserId, AT + 15 * 60_000, caller);
    const [key, record] = [...spy.pending].find(([held]) => !enrollment.has(held)) ?? ["", { challenge: "", sessionId: "" }];
    spy.pending.set(key, { ...record, userId: generateUuidv7() });
    const foreign = await build(spy).peekReplacement(fixedUserId, AT, caller);
    expect([lapsed, foreign]).toEqual([
      { ok: true, data: null },
      { ok: true, data: null },
    ]);
  });

  it("answers the same secret after a wrong code, and nothing once `maxAttempts` wrong codes spent it", async () => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const next = await replacing(spy);
    const wrong = await wrongCode(next);
    await build(spy, 2).completeReplacement(fixedUserId, wrong, AT, caller);
    const afterOne = await build(spy, 2).peekReplacement(fixedUserId, AT, caller);
    await build(spy, 2).completeReplacement(fixedUserId, wrong, AT, caller);
    const afterTwo = await build(spy, 2).peekReplacement(fixedUserId, AT, caller);
    expect([secretOf(afterOne), afterTwo]).toEqual([bytesToHex(next), { ok: true, data: null }]);
  });

  it.each<[string, (fields: [string, string, string]) => string]>([
    ["a fourth field", (fields) => [...fields, "0"].join(".")],
    ["no secret", ([expiresAt, attempts]) => `${expiresAt}.${attempts}`],
    ["a secret that is not base64url", ([expiresAt, attempts]) => `${expiresAt}.${attempts}.*`],
    ["attempts that are not a number", ([expiresAt, , sealed]) => `${expiresAt}.x.${sealed}`],
    ["no end to its lifetime", ([, attempts, sealed]) => `Infinity.${attempts}.${sealed}`],
  ])("shows nothing and replaces nothing on an entry with %s", async (_name, rewrite) => {
    const spy = createFakeFactors();
    await confirmed(spy);
    const settled = new Set(spy.pending.keys());
    const next = await replacing(spy);
    for (const [key, record] of spy.pending) {
      if (!settled.has(key)) spy.pending.set(key, { ...record, challenge: rewrite(record.challenge.split(".") as [string, string, string]) });
    }
    expect([
      await build(spy).peekReplacement(fixedUserId, AT, caller),
      await build(spy).completeReplacement(fixedUserId, await hotpCode(next, fixedCurrent), AT, caller),
    ]).toEqual([
      { ok: true, data: null },
      { ok: false, error: "expired" },
    ]);
  });
});

describe("createTotpAppFactor — a pending enrollment belongs to the session that began it, over SQLite", () => {
  const LAPSED = AT + 15 * 60_000;
  let sqlite: AuthSqlite;
  let A: AuthFactorCaller;
  let B: AuthFactorCaller;
  let C: AuthFactorCaller;

  beforeAll(async () => {
    sqlite = await openAuthSqlite();
    A = createFakeFactorCaller("browser-a", await sha256("a".repeat(43)));
    B = createFakeFactorCaller("browser-b", await sha256("b".repeat(43)));
    C = createFakeFactorCaller("browser-c", await sha256("c".repeat(43)));
  });

  beforeEach(async () => {
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  function over(stores: { factors?: FactorStore; challenges?: ChallengeStore } = {}) {
    return createTotpAppFactor({
      keys: ring,
      factors: stores.factors ?? createFactorStore(sqlite.client),
      challenges: stores.challenges ?? createChallengeStore(sqlite.client),
      issuer: "Forge Demo",
      account: () => "person@example.com",
      period: PERIOD,
    });
  }

  const challengesFailingOn = (method: "put" | "peek"): ChallengeStore => ({
    ...createChallengeStore(sqlite.client),
    [method]: () => Promise.resolve(err(new AuthStoreError("unavailable", `challenges.${method}`))),
  });

  const secretOf = (shown: Result<AuthFactorChallenge | null, AuthFactorReason>) =>
    shown.ok && shown.data !== null ? base32Decode((shown.data.options as { secret: string }).secret) : shown;

  async function begin(caller: AuthFactorCaller, at = AT): Promise<Uint8Array<ArrayBuffer>> {
    const begun = await over().beginEnrollment(fixedUserId, at, caller);
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    return base32Decode((begun.data.options as { secret: string }).secret);
  }

  async function factorRows() {
    const listed = await sqlite.d1.binding
      .prepare("SELECT hex(id) AS id, failed_total, confirmed_at FROM auth_factors")
      .all<{ id: string; failed_total: number; confirmed_at: number | null }>();
    return listed.results;
  }

  const signedIn = (caller: AuthFactorCaller) => insertSession(sqlite, caller);

  async function sessionKeeps() {
    const listed = await sqlite.d1.binding
      .prepare("SELECT lower(hex(token_hash)) AS session_token_hash FROM auth_sessions")
      .all<{ session_token_hash: string }>();
    return listed.results.map((row) => row.session_token_hash);
  }

  it("shows the session that began it the same secret again, and shows another session nothing", async () => {
    const secret = await begin(A);
    expect({
      again: secretOf(await over().peekEnrollment(fixedUserId, AT + 1, A)),
      elsewhere: await over().peekEnrollment(fixedUserId, AT + 1, B),
    }).toEqual({ again: secret, elsewhere: { ok: true, data: null } });
  });

  it("mints a fresh secret for another session's begin, after which only that session can confirm, and the first spends no guess", async () => {
    await signedIn(B);
    const first = await begin(A);
    const [before] = await factorRows();
    const second = await begin(B, AT + 1);
    const rowsAfter = await factorRows();
    const peekedByA = await over().peekEnrollment(fixedUserId, AT + 1, A);
    const confirmByA = await over().completeEnrollment(fixedUserId, await hotpCode(first, fixedCurrent), AT + 1, A);
    const spentByA = (await factorRows())[0]?.failed_total;
    const confirmByB = await over().completeEnrollment(fixedUserId, await hotpCode(second, fixedCurrent), AT + 1, B);
    expect({
      rotated: bytesToHex(second) !== bytesToHex(first),
      rows: rowsAfter.length,
      newRow: rowsAfter[0]?.id !== before?.id,
      peekedByA,
      confirmByA,
      spentByA,
      confirmByB: confirmByB.ok,
      confirmed: (await factorRows())[0]?.confirmed_at,
    }).toEqual({
      rotated: true,
      rows: 1,
      newRow: true,
      peekedByA: { ok: true, data: null },
      confirmByA: { ok: false, error: "expired" },
      spentByA: 0,
      confirmByB: true,
      confirmed: AT + 1,
    });
  });

  it("resumes the same secret and row for two begins from one session inside the window", async () => {
    const first = await begin(A);
    const [row] = await factorRows();
    const second = await begin(A, AT + 60_000);
    expect({ same: bytesToHex(second) === bytesToHex(first), rows: await factorRows() }).toEqual({ same: true, rows: [row] });
  });

  it("refuses a caller with no session as `unavailable` to begin, peek and confirm, writing no row", async () => {
    const signedOut = createFakeFactorCaller("browser-a", null);
    expect({
      begun: await over().beginEnrollment(fixedUserId, AT, signedOut),
      peeked: await over().peekEnrollment(fixedUserId, AT, signedOut),
      completed: await over().completeEnrollment(fixedUserId, "000000", AT, signedOut),
      rows: await factorRows(),
    }).toEqual({
      begun: { ok: false, error: "unavailable" },
      peeked: { ok: false, error: "unavailable" },
      completed: { ok: false, error: "unavailable" },
      rows: [],
    });
  });

  it("answers `unavailable` where the challenge store cannot bind a begin, or cannot be read on a peek or a confirm", async () => {
    const begunWithoutBinding = await over({ challenges: challengesFailingOn("put") }).beginEnrollment(fixedUserId, AT, A);
    await sqlite.d1.reset();
    await sqlite.signUp(fixedUserId);
    const secret = await begin(A);
    const unreadable = over({ challenges: challengesFailingOn("peek") });
    expect({
      begunWithoutBinding,
      peeked: await unreadable.peekEnrollment(fixedUserId, AT, A),
      completed: await unreadable.completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, A),
      spent: (await factorRows())[0]?.failed_total,
    }).toEqual({
      begunWithoutBinding: { ok: false, error: "unavailable" },
      peeked: { ok: false, error: "unavailable" },
      completed: { ok: false, error: "unavailable" },
      spent: 0,
    });
  });

  it("refuses a confirm from a session that never began the enrollment as `expired`, spending no guess", async () => {
    const secret = await begin(A);
    expect({
      completed: await over().completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, C),
      rows: (await factorRows()).map((row) => ({ failed: row.failed_total, confirmed: row.confirmed_at })),
    }).toEqual({ completed: { ok: false, error: "expired" }, rows: [{ failed: 0, confirmed: null }] });
  });

  it("keeps the factor and the confirming session when another session's begin confirms between its read and its delete", async () => {
    await signedIn(A);
    await signedIn(B);
    const secret = await begin(A);
    const factors = createFactorStore(sqlite.client);
    const raced: Result<AuthFactor, AuthFactorReason>[] = [];
    const racing: FactorStore = {
      ...factors,
      remove: async (...args) => {
        raced.push(await over().completeEnrollment(fixedUserId, await hotpCode(secret, totpCounter(LAPSED / 1000, { period: PERIOD })), LAPSED, A));
        return factors.remove(...args);
      },
    };
    const begun = await over({ factors: racing }).beginEnrollment(fixedUserId, LAPSED, B);
    expect({
      raced: raced.map((outcome) => outcome.ok),
      begun,
      rows: (await factorRows()).map((row) => row.confirmed_at),
      sessions: await sessionKeeps(),
    }).toEqual({
      raced: [true],
      begun: { ok: false, error: "already-enrolled" },
      rows: [LAPSED],
      sessions: [bytesToHex(await sha256("a".repeat(43)))],
    });
  });
});

describe("createTotpAppFactor — a store that cannot answer, or a write that does not land", () => {
  const down = () => Promise.resolve(err(new AuthStoreError("unavailable", "store")));
  const LAPSED_ROW_AT = AT - 16 * 60_000;

  type Fail = (spy: StoreSpy) => void;
  const find: Fail = (spy) => (spy.store.find = down);
  const countAttempt: Fail = (spy) => (spy.store.countAttempt = down);
  const recordVerification: Fail = (spy) => (spy.store.recordVerification = down);
  const put: Fail = (spy) => (spy.challenges.put = down);
  const take: Fail = (spy) => (spy.challenges.take = down);
  const peek: Fail = (spy) => (spy.challenges.peek = down);
  const findAfterSpentBudget: Fail = (spy) => {
    const read = spy.store.find;
    let reads = 0;
    spy.store.countAttempt = () => Promise.resolve(ok({ factor: null, lockStarted: false }));
    spy.store.find = (...args) => ((reads += 1) === 1 ? read(...args) : down());
  };

  type Step = (spy: StoreSpy, fail: () => void) => Promise<Result<unknown, unknown>>;
  const begin: Step = (spy, fail) => (fail(), build(spy).beginEnrollment(fixedUserId, AT, enroller));
  const resume: Step = async (spy, fail) => {
    await enrolled(spy);
    return begin(spy, fail);
  };
  const beginOverLapsed: Step = async (spy, fail) => {
    await enrolled(spy, LAPSED_ROW_AT);
    return begin(spy, fail);
  };
  const peekEnrollment: Step = async (spy, fail) => {
    await enrolled(spy);
    fail();
    return build(spy).peekEnrollment(fixedUserId, AT, enroller);
  };
  const complete: Step = async (spy, fail) => {
    const secret = await enrolled(spy);
    fail();
    return build(spy).completeEnrollment(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
  };
  const challenge: Step = async (spy, fail) => {
    await confirmed(spy);
    fail();
    return build(spy).createChallenge(fixedUserId, AT, enroller);
  };
  const verify: Step = async (spy, fail) => {
    const secret = await confirmed(spy);
    fail();
    return build(spy).verifyChallenge(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
  };
  const beginReplacement: Step = async (spy, fail) => {
    await confirmed(spy);
    fail();
    return build(spy).beginReplacement(fixedUserId, AT, enroller);
  };
  const pendingReplacement = async (spy: StoreSpy): Promise<Uint8Array<ArrayBuffer>> => {
    await confirmed(spy);
    const begun = await build(spy).beginReplacement(fixedUserId, AT, enroller);
    if (!begun.ok) throw new Error(`replacement refused: ${begun.error}`);
    return base32Decode((begun.data.options as { secret: string }).secret);
  };
  const resumeReplacement: Step = async (spy, fail) => {
    await pendingReplacement(spy);
    fail();
    return build(spy).beginReplacement(fixedUserId, AT, enroller);
  };
  const peekReplacement: Step = async (spy, fail) => {
    await pendingReplacement(spy);
    fail();
    return build(spy).peekReplacement(fixedUserId, AT, enroller);
  };
  const completeReplacement: Step = async (spy, fail) => {
    const secret = await pendingReplacement(spy);
    fail();
    return build(spy).completeReplacement(fixedUserId, await hotpCode(secret, fixedCurrent), AT, enroller);
  };
  const missReplacement: Step = async (spy, fail) => {
    const secret = await pendingReplacement(spy);
    fail();
    return build(spy).completeReplacement(fixedUserId, await wrongCode(secret), AT, enroller);
  };

  const CALLS: { step: string; call: string; fail: Fail; run: Step }[] = [
    { step: "beginEnrollment", call: "factors.find", fail: find, run: begin },
    { step: "beginEnrollment", call: "factors.enroll", fail: (spy) => (spy.store.enroll = down), run: begin },
    { step: "beginEnrollment", call: "challenges.put", fail: put, run: begin },
    { step: "beginEnrollment over an unfinished row", call: "challenges.peek", fail: peek, run: resume },
    { step: "beginEnrollment over a lapsed row", call: "factors.remove", fail: (spy) => (spy.store.remove = down), run: beginOverLapsed },
    { step: "peekEnrollment", call: "factors.find", fail: find, run: peekEnrollment },
    { step: "peekEnrollment", call: "challenges.peek", fail: peek, run: peekEnrollment },
    { step: "completeEnrollment", call: "challenges.peek", fail: peek, run: complete },
    { step: "completeEnrollment", call: "factors.find", fail: find, run: complete },
    { step: "completeEnrollment", call: "factors.countAttempt", fail: countAttempt, run: complete },
    { step: "completeEnrollment", call: "factors.recordVerification", fail: recordVerification, run: complete },
    { step: "completeEnrollment", call: "factors.confirm", fail: (spy) => (spy.store.confirm = down), run: complete },
    { step: "createChallenge", call: "factors.find", fail: find, run: challenge },
    { step: "verifyChallenge", call: "factors.find", fail: find, run: verify },
    { step: "verifyChallenge", call: "factors.countAttempt", fail: countAttempt, run: verify },
    { step: "verifyChallenge", call: "the second factors.find, over a spent budget,", fail: findAfterSpentBudget, run: verify },
    { step: "verifyChallenge", call: "factors.recordVerification", fail: recordVerification, run: verify },
    { step: "beginReplacement", call: "factors.find", fail: find, run: beginReplacement },
    { step: "beginReplacement", call: "challenges.take", fail: take, run: beginReplacement },
    { step: "beginReplacement", call: "challenges.put", fail: put, run: beginReplacement },
    { step: "beginReplacement over a pending one", call: "challenges.put", fail: put, run: resumeReplacement },
    { step: "peekReplacement", call: "factors.find", fail: find, run: peekReplacement },
    { step: "peekReplacement", call: "challenges.peek", fail: peek, run: peekReplacement },
    { step: "completeReplacement", call: "challenges.take", fail: take, run: completeReplacement },
    { step: "completeReplacement", call: "factors.find", fail: find, run: completeReplacement },
    { step: "completeReplacement", call: "factors.replaceSecret", fail: (spy) => (spy.store.replaceSecret = down), run: completeReplacement },
    { step: "completeReplacement with a wrong code", call: "challenges.put", fail: put, run: missReplacement },
  ];

  for (const { step, call, fail, run } of CALLS) {
    it(`answers \`unavailable\` from ${step} when ${call} fails`, async () => {
      const spy = createFakeFactors();
      expect(await run(spy, () => fail(spy))).toEqual({ ok: false, error: "unavailable" });
    });
  }

  for (const call of ["find", "replaceSecret"] as const) {
    it(`keeps the pending replacement when factors.${call} fails, so the same code completes it afterwards`, async () => {
      const spy = createFakeFactors();
      const code = await hotpCode(await pendingReplacement(spy), fixedCurrent);
      const working = { ...spy.store };
      spy.store[call] = down;
      const during = await build(spy).completeReplacement(fixedUserId, code, AT, enroller);
      Object.assign(spy.store, working);
      const after = await build(spy).completeReplacement(fixedUserId, code, AT, enroller);
      expect({ during, after: after.ok }).toEqual({ during: { ok: false, error: "unavailable" }, after: true });
    });
  }

  it("answers `expired` to a replacement whose pending secret no held key opens, leaving the live row as it was", async () => {
    const spy = createFakeFactors();
    const secret = await pendingReplacement(spy);
    const before = { ...factor(spy) };
    const foreign = await importAuthKeyRing([ROOT_NEW]);
    const replaced = await build(spy, undefined, undefined, foreign).completeReplacement(
      fixedUserId,
      await hotpCode(secret, fixedCurrent),
      AT,
      enroller,
    );
    expect({ replaced, row: factor(spy) }).toEqual({ replaced: { ok: false, error: "expired" }, row: before });
  });

  it("answers the store's error from listEnrollments, never an empty list", async () => {
    const spy = createFakeFactors();
    find(spy);
    expect(await build(spy).listEnrollments(fixedUserId)).toEqual({ ok: false, error: new AuthStoreError("unavailable", "store") });
  });

  it("answers `not-enrolled` when the confirming or the replacing write lands on no row", async () => {
    const missed = () => Promise.resolve(ok(false));
    const enrolling = createFakeFactors();
    const replacing = createFakeFactors();
    expect({
      confirm: await complete(enrolling, () => (enrolling.store.confirm = missed)),
      replaceSecret: await completeReplacement(replacing, () => (replacing.store.replaceSecret = missed)),
    }).toEqual({ confirm: { ok: false, error: "not-enrolled" }, replaceSecret: { ok: false, error: "not-enrolled" } });
  });
});
