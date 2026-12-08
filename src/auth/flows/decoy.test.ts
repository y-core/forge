import { beforeAll, describe, expect, it } from "bun:test";

import type { KeyRing } from "../../crypto/keyring/types";
import { ok } from "../../result/result";
import { createD1Client } from "../../storage/db/client";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { AUTH_OTP_MAX_PENDING } from "../config";
import { createEmailOtpFactor } from "../factors/email-otp";
import { fakeFactorCaller } from "../factors/factors.fixture";
import { importAuthKeyRing } from "../keys/ring";
import { encodeAuthToken } from "../keys/token";
import { createOtpStateStore } from "../stores/otp-state";
import type { AuthNotifier, NonceStore, OtpState, OtpStateStore } from "../types";
import { issueAuthDecoy, verifyAuthDecoy } from "./decoy";
import type { AuthDecoyStores } from "./types";

const AT = 1_700_000_000_000;
const DECOY_USER_ID = "00000000-0000-7000-8000-000000000000";

const REAL_USER_ID = "0192f0c0-0000-7000-8000-000000000001";

const LIVE_CODE = "123456";

const NOTIFIER: AuthNotifier = { send: () => Promise.resolve(ok(undefined)) } as unknown as AuthNotifier;

let ring: KeyRing;
let liveState: OtpState;

beforeAll(async () => {
  ring = await importAuthKeyRing(["bdeb9ba22af8fa73e59fe7c4d3c48ae1165617dd76c720773cdf6cbc33a91dd7"]);
  const token = await encodeAuthToken(ring, "verify", [REAL_USER_ID, LIVE_CODE].join("\0"), 600_000, { now: AT });
  liveState = { token, attempts: 1, issuedAt: AT, expiresAt: AT + 600_000 };
});

// Thunks, because `liveState` is sealed in `beforeAll` and this table is built while the file loads.
interface Shape {
  readonly label: string;
  readonly counted: () => OtpState | null;
  readonly read: () => OtpState | null;
  readonly lockedAt?: number;
}

const SHAPES: readonly Shape[] = [
  { label: "a live row and the wrong code", counted: () => liveState, read: () => null },
  { label: "an absent or expired row", counted: () => null, read: () => null },
  { label: "a row whose attempts are exhausted", counted: () => null, read: () => liveState },
  { label: "a locked account", counted: () => null, read: () => liveState, lockedAt: AT - 1 },
];

const LIVE = SHAPES[0] as Shape;

function recording(shape: Shape, keys: KeyRing = ring): { stores: AuthDecoyStores; nonces: NonceStore; calls: string[] } {
  const calls: string[] = [];

  const state: OtpStateStore = {
    issue: (userId, _state, _cooldownMs, binding, maxPending) => {
      calls.push(`state.issue:${userId}:${binding.byteLength}:${maxPending}`);
      return Promise.resolve(
        ok(shape.lockedAt === undefined ? { status: "issued" as const } : { status: "locked" as const, lockedAt: shape.lockedAt }),
      );
    },
    countAttempt: (userId, _at, _budget, binding) => {
      calls.push(`state.countAttempt:${userId}:${binding.byteLength}`);
      return Promise.resolve(ok({ state: shape.counted(), lockStarted: false, lockedAt: shape.lockedAt ?? null }));
    },
    read: (userId, _at, binding) => {
      calls.push(`state.read:${userId}:${binding.byteLength}`);
      return Promise.resolve(ok(shape.read()));
    },
    discard: () => Promise.resolve(ok()),
    clear: (userId) => {
      calls.push(`state.clear:${userId}`);
      return Promise.resolve(ok(null));
    },
    unlock: (userId) => {
      calls.push(`state.unlock:${userId}`);
      return Promise.resolve(ok(false));
    },
  };

  const nonces: NonceStore = {
    markConsumed: () => {
      calls.push("nonces.markConsumed");
      return Promise.resolve(ok(true));
    },
  };

  return { stores: { keys, state }, nonces, calls };
}

const noKeys: KeyRing = { activeKeyId: "aaaaaaaa", keys: {} };

async function cryptoOps(work: () => Promise<unknown>): Promise<{ seals: number; opens: number; digests: number }> {
  const subtle = crypto.subtle;
  const { encrypt, decrypt, digest } = subtle;
  let seals = 0;
  let opens = 0;
  let digests = 0;
  subtle.digest = ((...args: Parameters<SubtleCrypto["digest"]>) => {
    digests += 1;
    return digest.apply(subtle, args);
  }) as SubtleCrypto["digest"];
  subtle.encrypt = ((...args: Parameters<SubtleCrypto["encrypt"]>) => {
    seals += 1;
    return encrypt.apply(subtle, args);
  }) as SubtleCrypto["encrypt"];
  subtle.decrypt = ((...args: Parameters<SubtleCrypto["decrypt"]>) => {
    opens += 1;
    return decrypt.apply(subtle, args);
  }) as SubtleCrypto["decrypt"];
  try {
    await work();
  } finally {
    subtle.encrypt = encrypt;
    subtle.decrypt = decrypt;
    subtle.digest = digest;
  }
  return { seals, opens, digests };
}

describe("issueAuthDecoy", () => {
  it("reports the branch it was, so a caller's deferred work says which path ran", async () => {
    expect(await issueAuthDecoy(recording(LIVE).stores, AT)).toBe("decoyed");
  });

  // The real branch claims the cooldown with one upsert before it mails anything. A decoy that
  // skipped the write returns a whole statement earlier, which is the latency oracle back again.
  it("spends the store write a real challenge spends, against the decoy id and a binding of a real one's width", async () => {
    const world = recording(LIVE);
    await issueAuthDecoy(world.stores, AT);
    const real = recording(LIVE);
    const factor = createEmailOtpFactor({
      keys: ring,
      state: real.stores.state,
      nonces: real.nonces,
      notifier: NOTIFIER,
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
    await factor.createChallenge(REAL_USER_ID, AT, fakeFactorCaller());
    expect({ decoy: world.calls, real: real.calls }).toEqual({
      decoy: [`state.issue:${DECOY_USER_ID}:32:${AUTH_OTP_MAX_PENDING}`],
      real: [`state.issue:${REAL_USER_ID}:32:${AUTH_OTP_MAX_PENDING}`],
    });
  });

  it("spends the store write a real challenge against a locked account spends, which mails the link in place of a code", async () => {
    const world = recording(LIVE);
    await issueAuthDecoy(world.stores, AT);
    const real = recording(SHAPES[3] as Shape);
    const sent: string[] = [];
    const factor = createEmailOtpFactor({
      keys: ring,
      state: real.stores.state,
      nonces: real.nonces,
      notifier: { send: (message) => (sent.push(message.kind), Promise.resolve(ok())) },
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
    const answered = await factor.createChallenge(REAL_USER_ID, AT, fakeFactorCaller());
    expect({ answered, sent, decoy: world.calls, real: real.calls }).toEqual({
      answered: { ok: false, error: "locked" },
      sent: ["otp-unlock"],
      decoy: [`state.issue:${DECOY_USER_ID}:32:${AUTH_OTP_MAX_PENDING}`],
      real: [`state.issue:${REAL_USER_ID}:32:${AUTH_OTP_MAX_PENDING}`],
    });
  });

  it("hashes a binding and seals a token as a real challenge does", async () => {
    const real = recording(LIVE);
    const factor = createEmailOtpFactor({
      keys: ring,
      state: real.stores.state,
      nonces: real.nonces,
      notifier: NOTIFIER,
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
    const decoyed = await cryptoOps(() => issueAuthDecoy(recording(LIVE).stores, AT));
    expect(decoyed).toEqual({ seals: 1, opens: 0, digests: 1 });
    expect(await cryptoOps(() => factor.createChallenge(REAL_USER_ID, AT, fakeFactorCaller()))).toEqual(decoyed);
  });

  it("does the sealing a real challenge does, rather than resolving immediately", async () => {
    await expect(issueAuthDecoy(recording(LIVE, noKeys).stores, AT)).rejects.toThrow("the key ring has no key for its active key id");
  });
});

describe("verifyAuthDecoy", () => {
  async function refusal(shape: Shape): Promise<{ calls: string[]; run: () => Promise<unknown> }> {
    const world = recording(shape);
    const factor = createEmailOtpFactor({
      keys: ring,
      state: world.stores.state,
      nonces: world.nonces,
      notifier: NOTIFIER,
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
    const run = (): Promise<unknown> => factor.verifyChallenge(REAL_USER_ID, "000000", AT, fakeFactorCaller());
    await run();
    return { calls: world.calls.map((call) => call.replace(REAL_USER_ID, "<user>")), run };
  }

  it("admits the live row's own code, so a wrong one against it is refused at the code comparison", async () => {
    const world = recording(LIVE);
    const factor = createEmailOtpFactor({
      keys: ring,
      state: world.stores.state,
      nonces: world.nonces,
      notifier: NOTIFIER,
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
    const accepted = await factor.verifyChallenge(REAL_USER_ID, LIVE_CODE, AT, fakeFactorCaller());
    expect(accepted.ok && accepted.data.userId).toBe(REAL_USER_ID);
  });

  for (const shape of SHAPES) {
    it(`spends exactly the store calls a refusal against ${shape.label} spends, in the same order`, async () => {
      const world = recording(shape);
      await verifyAuthDecoy(world.stores, AT);

      expect(world.calls.map((call) => call.replace(DECOY_USER_ID, "<user>"))).toEqual((await refusal(shape)).calls);
    });
  }

  it("spends the same AEAD seals and opens and binding digest every refusal spends, whatever row it was refused against", async () => {
    // Warmed first: the stand-in frame is sealed once per key ring, and that one-off is not what
    // either path costs on the request after it.
    await verifyAuthDecoy(recording(LIVE).stores, AT);

    const decoyed = await cryptoOps(() => verifyAuthDecoy(recording(LIVE).stores, AT));
    expect(decoyed).toEqual({ seals: 0, opens: 1, digests: 1 });

    for (const shape of SHAPES) {
      expect(await cryptoOps((await refusal(shape)).run)).toEqual(decoyed);
    }
  });

  it("opens a sealed token rather than resolving immediately", async () => {
    await expect(verifyAuthDecoy(recording(LIVE, noKeys).stores, AT)).rejects.toThrow("the key ring has no key for its active key id");
  });

  it("does not spend the clear a success spends, which is what made it slower", async () => {
    const world = recording(LIVE);
    await verifyAuthDecoy(world.stores, AT);

    expect(world.calls).not.toContain(`state.clear:${DECOY_USER_ID}`);
  });
});

describe("the decoy against the SQL store", () => {
  function overSql(
    rows: (sql: string) => unknown[],
    rowsWritten: (sql: string) => number = () => 1,
  ): { stores: AuthDecoyStores; nonces: NonceStore; statements: () => string[] } {
    const db = createFakeD1(rows, { rowsWritten });
    const state = createOtpStateStore(createD1Client(db, { logger: nullLogger }));
    return {
      stores: { keys: ring, state },
      nonces: recording(LIVE).nonces,
      statements: () => db.calls.map((call) => `${call.sql.replace(/\s+/g, " ").trim()} [${call.params.length}]`),
    };
  }

  function factorOver(over: { stores: AuthDecoyStores; nonces: NonceStore }) {
    return createEmailOtpFactor({
      keys: ring,
      state: over.stores.state,
      nonces: over.nonces,
      notifier: NOTIFIER,
      address: () => ok("ada@example.com"),
      defer: () => undefined,
      unlockUrl: (token) => token,
    });
  }

  it("issues the SQL a real challenge issues, statement for statement", async () => {
    const decoy = overSql(() => []);
    await issueAuthDecoy(decoy.stores, AT);
    const real = overSql(() => []);
    await factorOver(real).createChallenge(REAL_USER_ID, AT, fakeFactorCaller());
    expect(decoy.statements()).toHaveLength(4);
    expect(decoy.statements()).toEqual(real.statements());
  });

  it("issues the SQL a real challenge against a locked account issues, which writes no code", async () => {
    const decoy = overSql(() => []);
    await issueAuthDecoy(decoy.stores, AT);
    const locked = overSql(
      (sql) => (sql.includes("SELECT locked_at") ? [{ locked_at: AT - 1 }] : []),
      (sql) => (sql.includes("INSERT INTO auth_otp_state") ? 0 : 1),
    );
    const answered = await factorOver(locked).createChallenge(REAL_USER_ID, AT, fakeFactorCaller());
    expect({ answered, statements: locked.statements() }).toEqual({ answered: { ok: false, error: "locked" }, statements: decoy.statements() });
  });

  it("verifies with the SQL a refused verification spends", async () => {
    const decoy = overSql(() => []);
    await verifyAuthDecoy(decoy.stores, AT);
    const real = overSql(() => []);
    await factorOver(real).verifyChallenge(REAL_USER_ID, "000000", AT, fakeFactorCaller());
    expect(decoy.statements()).toHaveLength(5);
    expect(decoy.statements()).toEqual(real.statements());
  });

  it("verifies with the SQL a verification refused while locked spends, and one that starts the lock", async () => {
    const decoy = overSql(() => []);
    await verifyAuthDecoy(decoy.stores, AT);
    const locked = overSql(
      (sql) => (sql.includes("AS spent") ? [{ locked_at: AT - 1, spent: 0, token: null, attempts: 3 }] : []),
      () => 0,
    );
    const lockedAnswer = await factorOver(locked).verifyChallenge(REAL_USER_ID, "000000", AT, fakeFactorCaller());
    const starting = overSql(
      (sql) => (sql.includes("AS spent") ? [{ locked_at: AT, spent: 0, token: null, attempts: 3 }] : []),
      (sql) => (sql.includes("SET locked_at") ? 1 : 0),
    );
    const startingAnswer = await factorOver(starting).verifyChallenge(REAL_USER_ID, "000000", AT, fakeFactorCaller());
    expect({ lockedAnswer, startingAnswer, locked: locked.statements(), starting: starting.statements() }).toEqual({
      lockedAnswer: { ok: false, error: "locked" },
      startingAnswer: { ok: false, error: "lock-started" },
      locked: decoy.statements(),
      starting: decoy.statements(),
    });
  });

  it("hands the lock-starting guess's unlock mail to the deferral, unsent when the refusal answers", async () => {
    const starting = overSql(
      (sql) => (sql.includes("AS spent") ? [{ locked_at: AT, spent: 0, token: null, attempts: 3 }] : []),
      (sql) => (sql.includes("SET locked_at") ? 1 : 0),
    );
    const deferred: Promise<unknown>[] = [];
    const sent: string[] = [];
    const factor = createEmailOtpFactor({
      keys: ring,
      state: starting.stores.state,
      nonces: starting.nonces,
      notifier: { send: (message) => (sent.push(message.kind), Promise.resolve(ok())) },
      address: () => ok("ada@example.com"),
      defer: (work) => void deferred.push(work),
      unlockUrl: (token) => token,
    });
    await factor.verifyChallenge(REAL_USER_ID, "000000", AT, fakeFactorCaller());
    const onAnswer = [...sent];
    await Promise.all(deferred);
    expect({ handed: deferred.length, onAnswer, after: sent }).toEqual({ handed: 1, onAnswer: [], after: ["otp-unlock"] });
  });
});
