import { beforeAll, describe, expect, it } from "bun:test";

import { base64urlDecode, base64urlEncode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_PASSKEY_ASSERTION_ID_MAX, AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import { AuthStoreError } from "../errors";
import type { AuthAlgorithm, AuthChallenge, AuthCredential, AuthUser, ChallengeStore, CredentialStore, UserStore } from "../types";
import { verifyPasskeyAuthentication } from "./authenticate";
import { PASSKEY_FLAG, ceremonyCborEncode, createPasskeyKeyPair, createFakeClientData, createFakePasskeyAssertion } from "./passkey.fixture";
import type { CeremonyCborValue, PasskeyKeyPair } from "./passkey.fixture";
import type { PasskeyAuthenticationVerifyOptions } from "./types";

const RP_ID = "example.com";
const ORIGIN = "https://example.com";
const SESSION_ID = "session-1";
const fixedUserId = generateUuidv7();
const credentialRowId = generateUuidv7();
const fixedCredentialId = base64urlEncode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
const fixedChallenge = base64urlEncode(new Uint8Array(32).fill(3));
const CHALLENGE_KEY = `passkey:authenticate:${SESSION_ID}`;
const fixedHandle = new Uint8Array(64).fill(0x5a) as Uint8Array<ArrayBuffer>;
const AT = 1_700_000_000_000;

const KEYS: Partial<Record<AuthAlgorithm, PasskeyKeyPair>> = {};

beforeAll(async () => {
  for (const algorithm of [-7, -8, -257, -48, -49, -50] as const) KEYS[algorithm] = await createPasskeyKeyPair(algorithm);
});

function keyFor(algorithm: AuthAlgorithm): PasskeyKeyPair {
  const key = KEYS[algorithm];
  if (!key) throw new Error(`no fixture key for ${algorithm}`);
  return key;
}

function createFakeChallenges(seed: AuthChallenge | null = { challenge: fixedChallenge, sessionId: SESSION_ID, userId: fixedUserId }) {
  const entries = new Map<string, AuthChallenge>(seed ? [[CHALLENGE_KEY, seed]] : []);
  const store: ChallengeStore = {
    put: (key, challenge) => {
      entries.set(key, challenge);
      return Promise.resolve(ok());
    },
    take: (key) => {
      const held = entries.get(key) ?? null;
      entries.delete(key);
      return Promise.resolve(ok(held));
    },
    peek: (key) => Promise.resolve(ok(entries.get(key) ?? null)),
  };
  return { store, entries };
}

function credentialRow(overrides: Partial<AuthCredential> = {}): AuthCredential {
  return {
    id: credentialRowId,
    userId: fixedUserId,
    credentialId: fixedCredentialId,
    publicKey: keyFor(-7).cosePublicKey,
    algorithm: -7,
    signCount: 0,
    transports: [],
    backupEligible: false,
    backedUp: false,
    label: null,
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const NO_ORIGIN = { sessionTokenHash: null };

interface RecordedUse {
  id: string;
  signCount: number;
  backedUp: boolean;
  at: number;
}

function createFakeCredentials(row: AuthCredential | null) {
  const uses: RecordedUse[] = [];
  let stored = row;
  const store: CredentialStore = {
    listByUser: () => Promise.resolve(ok(row ? [row] : [])),
    findByCredentialId: (credentialId) => Promise.resolve(ok(row && row.credentialId === credentialId ? row : null)),
    create: () => Promise.reject(new Error("not used")),
    recordUse: (id, signCount, backedUp, at) => {
      const current = stored;
      if (!current || current.id !== id) return Promise.resolve(ok({ used: false, guesses: null }));
      if (!(current.signCount < signCount || (current.signCount === 0 && signCount === 0)))
        return Promise.resolve(ok({ used: false, guesses: null }));
      stored = { ...current, signCount, backedUp, lastUsedAt: at };
      uses.push({ id, signCount, backedUp, at });
      return Promise.resolve(ok({ used: true, guesses: null }));
    },
    relabel: () => Promise.resolve(ok(true)),
    removeForUser: () => Promise.resolve(ok("changed" as const)),
  };
  return { store, uses, current: () => stored };
}

function userRow(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: fixedUserId,
    email: "person@example.com",
    emailKey: "person@example.com",
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: fixedHandle,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function createFakeUsers(rows: readonly AuthUser[]) {
  const store: UserStore = {
    findById: (id) => Promise.resolve(ok(rows.find((row) => row.id === id) ?? null)),
    findByEmailKey: () => Promise.resolve(ok(null)),
    findByWebAuthnId: (webauthnId) =>
      Promise.resolve(ok(rows.find((row) => row.webauthnId !== null && base64urlEncode(row.webauthnId) === base64urlEncode(webauthnId)) ?? null)),
    create: () => Promise.reject(new Error("not used")),
    setWebAuthnIdIfAbsent: () => Promise.resolve(ok(null)),
    markEmailVerified: () => Promise.resolve(ok(true)),
    claimEmailChange: () => Promise.resolve(ok(true)),
    changeEmail: () => Promise.resolve(ok(true)),
  };
  return store;
}

function verifyOptions(
  challenges: ChallengeStore,
  credentials: CredentialStore,
  users: UserStore,
  overrides: Partial<PasskeyAuthenticationVerifyOptions> = {},
): PasskeyAuthenticationVerifyOptions {
  return { rpId: RP_ID, origin: ORIGIN, challenges, credentials, users, ...overrides };
}

const base = () => ({ rpId: RP_ID, origin: ORIGIN, challenge: fixedChallenge, credentialId: fixedCredentialId });

describe("verifyPasskeyAuthentication — a signature per algorithm", () => {
  it("accepts an assertion signed over `authenticatorData ‖ SHA-256(clientDataJSON)` for -7 and -257", async () => {
    for (const algorithm of [-7, -257] as const) {
      const key = keyFor(algorithm);
      const credentials = createFakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm, signCount: 4 }));
      const assertion = await createFakePasskeyAssertion({ ...base(), key, signCount: 5 });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${algorithm}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${algorithm}: accepted`);
      expect(credentials.uses).toEqual([{ id: credentialRowId, signCount: 5, backedUp: false, at: AT }]);
    }
  });

  it("records the use from the input's origin under the authenticator app's default maxAttempts, and answers the wrong codes it cleared", async () => {
    const keep = new Uint8Array(32).fill(3);
    const key = keyFor(-7);
    const credentials = createFakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -7, signCount: 4 }));
    const handed: unknown[] = [];
    const store: CredentialStore = {
      ...credentials.store,
      recordUse: async (id, signCount, backedUp, at, guessFloor, origin) => {
        handed.push([guessFloor, origin]);
        const used = await credentials.store.recordUse(id, signCount, backedUp, at, guessFloor, origin);
        return used.ok ? ok({ ...used.data, guesses: 9 }) : used;
      },
    };
    const assertion = await createFakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: { sessionTokenHash: keep } },
      AT,
    );
    expect({ guesses: outcome.ok ? outcome.data.guesses : outcome.error, handed }).toEqual({
      guesses: 9,
      handed: [[AUTH_TOTP_MAX_ATTEMPTS, { sessionTokenHash: keep }]],
    });
  });

  it("refuses an Ed25519 assertion the default allowlist never advertised, and admits it once opted into", async () => {
    const key = keyFor(-8);
    const row = credentialRow({ publicKey: key.cosePublicKey, algorithm: -8, signCount: 4 });
    const assert = async (overrides: Partial<PasskeyAuthenticationVerifyOptions>) => {
      const credentials = createFakeCredentials(row);
      const assertion = await createFakePasskeyAssertion({ ...base(), key, signCount: 5 });
      return verifyPasskeyAuthentication(
        verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()]), overrides),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
    };

    expect(await assert({})).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect((await assert({ algorithms: [-7, -8, -257] })).ok).toBe(true);
  });

  it("throws on an empty `algorithms`, naming the option, before the challenge is taken", async () => {
    const challenges = createFakeChallenges();
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 5 });
    const outcome = verifyPasskeyAuthentication(
      verifyOptions(challenges.store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()]), { algorithms: [] }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    await expect(outcome).rejects.toThrow("verifyPasskeyAuthentication: `algorithms` is empty");
    expect(challenges.entries.size).toBe(1);
  });

  it("refuses a stored credential whose algorithm sits outside a narrowed allowlist", async () => {
    const key = keyFor(-257);
    const credentials = createFakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -257, signCount: 4 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()]), { algorithms: [-7] }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a credential whose algorithm column disagrees with its stored key", async () => {
    const key = keyFor(-7);
    const credentials = createFakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -257, signCount: 4 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a signature made over anything other than that concatenation", async () => {
    const credentials = createFakeCredentials(credentialRow());
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 5, signOver: new Uint8Array([1, 2, 3, 4]) });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a signature made by another credential's key", async () => {
    const credentials = createFakeCredentials(credentialRow({ publicKey: keyFor(-7).cosePublicKey }));
    const stranger = await createPasskeyKeyPair(-7);
    const assertion = await createFakePasskeyAssertion({ ...base(), key: stranger, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("verifyPasskeyAuthentication — ML-DSA, opted into", () => {
  async function signIn(algorithm: AuthAlgorithm, row: AuthCredential, overrides: Partial<PasskeyAuthenticationVerifyOptions>) {
    const credentials = createFakeCredentials(row);
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(algorithm), signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()]), overrides),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    return { outcome, uses: credentials.uses };
  }

  function akp(algorithm: number, pub: Uint8Array<ArrayBuffer>, kty = 7): Uint8Array<ArrayBuffer> {
    return ceremonyCborEncode(
      new Map<CeremonyCborValue, CeremonyCborValue>([
        [1, kty],
        [3, algorithm],
        [-1, pub],
      ]),
    );
  }

  it("accepts an assertion under each parameter set once its id is in `algorithms`, and records the use", async () => {
    for (const algorithm of [-48, -49, -50] as const) {
      const row = credentialRow({ publicKey: keyFor(algorithm).cosePublicKey, algorithm, signCount: 4 });
      const { outcome, uses } = await signIn(algorithm, row, { algorithms: [-7, -257, algorithm] });
      expect(`${algorithm}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${algorithm}: accepted`);
      expect(uses).toEqual([{ id: credentialRowId, signCount: 5, backedUp: false, at: AT }]);
    }
  });

  it("refuses the same assertion under the default allowlist, writing nothing", async () => {
    for (const algorithm of [-48, -49, -50] as const) {
      const row = credentialRow({ publicKey: keyFor(algorithm).cosePublicKey, algorithm, signCount: 4 });
      const { outcome, uses } = await signIn(algorithm, row, {});
      expect(`${algorithm}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${algorithm}: unsupported-algorithm`);
      expect(uses).toEqual([]);
    }
  });

  it("refuses an ML-DSA-65 key stored under the ML-DSA-44 column", async () => {
    const row = credentialRow({ publicKey: keyFor(-49).cosePublicKey, algorithm: -48, signCount: 4 });
    const { outcome, uses } = await signIn(-49, row, { algorithms: [-48, -49] });
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(uses).toEqual([]);
  });

  it("refuses a stored ML-DSA-65 key one byte short, and one under an EC2 key type", async () => {
    const rows = [
      { name: "1951 bytes", publicKey: akp(-49, new Uint8Array(1951).fill(0xa5)) },
      { name: "kty 2", publicKey: akp(-49, new Uint8Array(1952).fill(0xa5), 2) },
    ];
    for (const row of rows) {
      const { outcome, uses } = await signIn(-49, credentialRow({ publicKey: row.publicKey, algorithm: -49, signCount: 4 }), { algorithms: [-49] });
      expect(`${row.name}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.name}: unsupported-key`);
      expect(uses).toEqual([]);
    }
  });

  it("refuses an ML-DSA-65 assertion whose signature has one bit flipped, writing nothing", async () => {
    const credentials = createFakeCredentials(credentialRow({ publicKey: keyFor(-49).cosePublicKey, algorithm: -49, signCount: 4 }));
    const genuine = await createFakePasskeyAssertion({ ...base(), key: keyFor(-49), signCount: 5 });
    const signature = base64urlDecode(genuine.response.signature);
    signature[100] = (signature[100] ?? 0) ^ 0x01;
    const tampered = { ...genuine, response: { ...genuine.response, signature: base64urlEncode(signature) } };
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()]), { algorithms: [-49] }),
      { sessionId: SESSION_ID, credential: tampered, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(credentials.uses).toEqual([]);
  });
});

describe("verifyPasskeyAuthentication — the challenge", () => {
  it("refuses an assertion whose client data carries a challenge other than the one this session was issued, spending it and writing nothing", async () => {
    const challenges = createFakeChallenges();
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({
      ...base(),
      challenge: `${fixedChallenge.slice(0, -1)}${fixedChallenge.endsWith("A") ? "B" : "A"}`,
      key: keyFor(-7),
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    const retried = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 }), origin: NO_ORIGIN },
      AT,
    );
    expect({ outcome, retried, uses: credentials.uses }).toEqual({
      outcome: { ok: false, error: "challenge-mismatch" },
      retried: { ok: false, error: "challenge-not-found" },
      uses: [],
    });
  });
});

describe("verifyPasskeyAuthentication — the credential id an assertion may present", () => {
  async function presenting(id: string) {
    const challenges = createFakeChallenges();
    const credentials = createFakeCredentials(null);
    const lookups: string[] = [];
    const store: CredentialStore = {
      ...credentials.store,
      findByCredentialId: (credentialId) => {
        lookups.push(credentialId.slice(0, 12));
        return credentials.store.findByCredentialId(credentialId);
      },
    };
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: { ...assertion, id }, origin: NO_ORIGIN },
      AT,
    );
    return { outcome: outcome.ok ? "accepted" : outcome.error, lookups, challengeLeft: challenges.entries.size };
  }

  it("refuses an empty id, one past the cap, and one outside base64url, spending the challenge and never asking the credential store", async () => {
    for (const id of ["", "n".repeat(AUTH_PASSKEY_ASSERTION_ID_MAX + 1), "not base64url!"]) {
      expect({ id: id.slice(0, 12), ...(await presenting(id)) }).toEqual({
        id: id.slice(0, 12),
        outcome: "unrecognized",
        lookups: [],
        challengeLeft: 0,
      });
    }
  });

  it("admits an id at the cap exactly to the credential lookup", async () => {
    expect(await presenting("n".repeat(AUTH_PASSKEY_ASSERTION_ID_MAX))).toEqual({
      outcome: "unrecognized",
      lookups: ["nnnnnnnnnnnn"],
      challengeLeft: 0,
    });
  });
});

describe("verifyPasskeyAuthentication — the surface a caller sees", () => {
  it("answers an unknown credential id and a bad signature with the same reason", async () => {
    const unknown = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(null).store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: await createFakePasskeyAssertion({ ...base(), key: keyFor(-7) }), origin: NO_ORIGIN },
      AT,
    );
    const forged = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()])),
      {
        sessionId: SESSION_ID,
        credential: await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signOver: new Uint8Array([9]) }),
        origin: NO_ORIGIN,
      },
      AT,
    );
    expect(unknown).toEqual(forged);
    expect(unknown).toEqual({ ok: false, error: "unrecognized" });
  });

  it("answers a known and an unknown credential id alike for tampered authenticator data", async () => {
    const genuine = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const truncated = base64urlEncode(base64urlDecode(genuine.response.authenticatorData).slice(0, 20));
    const tampered = [
      {
        name: "another relying party",
        credential: await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), rpId: "evil.test", signCount: 2 }),
      },
      { name: "truncated", credential: { ...genuine, response: { ...genuine.response, authenticatorData: truncated } } },
      {
        name: "backup eligibility flipped, another key",
        credential: await createFakePasskeyAssertion({
          ...base(),
          key: await createPasskeyKeyPair(-7),
          flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.be,
          signCount: 2,
        }),
      },
    ];
    const answers = async (row: AuthCredential | null) => {
      const reasons: string[] = [];
      for (const { name, credential } of tampered) {
        const outcome = await verifyPasskeyAuthentication(
          verifyOptions(createFakeChallenges().store, createFakeCredentials(row).store, createFakeUsers([userRow()])),
          { sessionId: SESSION_ID, credential, origin: NO_ORIGIN },
          AT,
        );
        reasons.push(`${name}: ${outcome.ok ? "accepted" : outcome.error}`);
      }
      return reasons;
    };
    expect(await answers(credentialRow({ backupEligible: false, signCount: 1 }))).toEqual(await answers(null));
  });
});

describe("verifyPasskeyAuthentication — the sign count", () => {
  it("accepts a counter strictly above the stored one and records only the presented value", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 41 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credentials.uses).toEqual([{ id: credentialRowId, signCount: 42, backedUp: false, at: AT }]);
  });

  it("refuses a counter equal to the stored one and one below it, writing nothing", async () => {
    for (const presented of [41, 40, 0]) {
      const credentials = createFakeCredentials(credentialRow({ signCount: 41 }));
      const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: presented });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${presented}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${presented}: sign-count-reused`);
      expect(credentials.uses).toEqual([]);
    }
  });

  it("refuses a captured assertion replayed against the same stored row, leaving the counter as the first use left it", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 41 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const replay = () =>
      verifyPasskeyAuthentication(
        verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );

    expect((await replay()).ok).toBe(true);
    expect(await replay()).toEqual({ ok: false, error: "sign-count-reused" });
    expect(credentials.uses).toEqual([{ id: credentialRowId, signCount: 42, backedUp: false, at: AT }]);
    expect(credentials.current()?.signCount).toBe(42);
  });

  it("answers a credential deleted between the read and the write with the same reason", async () => {
    const present = createFakeCredentials(credentialRow({ signCount: 41 }));
    const deleted = createFakeCredentials(null);
    const store: CredentialStore = { ...present.store, recordUse: deleted.store.recordUse };
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "sign-count-reused" });
    expect(present.uses).toEqual([]);
    expect(deleted.uses).toEqual([]);
  });

  it("refuses a presented zero after a stored counter above zero, never reaching the write", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 4 }));
    const written: number[] = [];
    const store: CredentialStore = {
      ...credentials.store,
      recordUse: (_id, signCount) => {
        written.push(signCount);
        return Promise.resolve(ok({ used: true, guesses: null }));
      },
    };
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 0 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect({ outcome, written }).toEqual({ outcome: { ok: false, error: "sign-count-reused" }, written: [] });
  });

  it("skips the check entirely when the stored and presented counters are both zero", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 0 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 0 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credentials.uses).toEqual([{ id: credentialRowId, signCount: 0, backedUp: false, at: AT }]);
  });
});

describe("verifyPasskeyAuthentication — the backup flags", () => {
  it("writes the presented backup state on every success, so a synced key stops reading as local", async () => {
    const credentials = createFakeCredentials(credentialRow({ backupEligible: true, backedUp: false, signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.be | PASSKEY_FLAG.bs,
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.backedUp).toBe(true);
    expect(credentials.uses).toEqual([{ id: credentialRowId, signCount: 2, backedUp: true, at: AT }]);
  });

  it("refuses an assertion whose backup eligibility differs from the enrolled credential's, writing nothing", async () => {
    const credentials = createFakeCredentials(credentialRow({ backupEligible: false, signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.be,
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "invalid-backup-state" });
    expect(credentials.uses).toEqual([]);
  });
});

describe("verifyPasskeyAuthentication — resolving the user", () => {
  it("refuses an assertion against a challenge that names no user, even one carrying the account's own handle, writing nothing", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const outcomes = [];
    for (const userHandle of [undefined, base64urlEncode(fixedHandle)]) {
      const unbound = createFakeChallenges({ challenge: fixedChallenge, sessionId: SESSION_ID });
      const assertion = await createFakePasskeyAssertion({
        ...base(),
        key: keyFor(-7),
        signCount: 2,
        ...(userHandle === undefined ? {} : { userHandle }),
      });
      outcomes.push(
        await verifyPasskeyAuthentication(
          verifyOptions(unbound.store, credentials.store, createFakeUsers([userRow()])),
          { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
          AT,
        ),
      );
    }
    expect({ outcomes, uses: credentials.uses }).toEqual({
      outcomes: [
        { ok: false, error: "unrecognized" },
        { ok: false, error: "unrecognized" },
      ],
      uses: [],
    });
  });

  it("admits an assertion that carries no handle, which is the step-up shape", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.user.id).toBe(fixedUserId);
  });

  it("resolves the account from the authenticator's own handle, decoded once before the lookup", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2, userHandle: base64urlEncode(fixedHandle) });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.user.id).toBe(fixedUserId);
  });

  it("refuses a handle naming an account the credential does not belong to", async () => {
    const other = userRow({ id: generateUuidv7(), webauthnId: new Uint8Array(64).fill(0x7f) as Uint8Array<ArrayBuffer> });
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      signCount: 2,
      userHandle: base64urlEncode(other.webauthnId ?? new Uint8Array(0)),
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(
        createFakeChallenges({ challenge: fixedChallenge, sessionId: SESSION_ID, userId: other.id }).store,
        credentials.store,
        createFakeUsers([userRow(), other]),
      ),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a handle that is not base64url, writing nothing", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2, userHandle: "not*base64url" });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect({ outcome, uses: credentials.uses }).toEqual({ outcome: { ok: false, error: "unrecognized" }, uses: [] });
  });

  it("refuses an unverified account, however its credential row came to exist", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow({ emailVerifiedAt: null })])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "account-unverified" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a deactivated account under a reason of its own, writing nothing", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, credentials.store, createFakeUsers([userRow({ deactivatedAt: 1_650_000_000_000 })])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "account-deactivated" });
    expect(credentials.uses).toEqual([]);
  });

  it("keeps deactivation and unverified apart, so a log names which guard fired", async () => {
    const rows: readonly { user: AuthUser; reason: string }[] = [
      { user: userRow({ deactivatedAt: 1_650_000_000_000 }), reason: "account-deactivated" },
      { user: userRow({ emailVerifiedAt: null }), reason: "account-unverified" },
      { user: userRow({ deactivatedAt: 1_650_000_000_000, emailVerifiedAt: null }), reason: "account-deactivated" },
    ];
    for (const row of rows) {
      const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow({ signCount: 1 })).store, createFakeUsers([row.user])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${row.reason}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.reason}: ${row.reason}`);
    }
  });

  it("refuses when the challenge was bound to a different user than the ceremony resolved", async () => {
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const challenges = createFakeChallenges({ challenge: fixedChallenge, sessionId: SESSION_ID, userId: generateUuidv7() });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("verifyPasskeyAuthentication — the ceremony bindings", () => {
  it("refuses a missing challenge, another session's challenge, and mismatched client data", async () => {
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const missing = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges(null).store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(missing).toEqual({ ok: false, error: "challenge-not-found" });

    const foreign = await verifyPasskeyAuthentication(
      verifyOptions(
        createFakeChallenges({ challenge: fixedChallenge, sessionId: "other" }).store,
        createFakeCredentials(credentialRow()).store,
        createFakeUsers([]),
      ),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(foreign).toEqual({ ok: false, error: "session-mismatch" });

    const crossOrigin = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()])),
      {
        sessionId: SESSION_ID,
        credential: {
          ...assertion,
          response: {
            ...assertion.response,
            clientDataJSON: base64urlEncode(createFakeClientData({ type: "webauthn.get", challenge: fixedChallenge, origin: "https://evil.test" })),
          },
        },
        origin: NO_ORIGIN,
      },
      AT,
    );
    expect(crossOrigin).toEqual({ ok: false, error: "origin-mismatch" });
  });

  it("refuses authenticator data whose relying-party hash is another deployment's", async () => {
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), rpId: "evil.test", signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "rp-id-mismatch" });
  });

  it("refuses an unverified gesture when the deployment requires one", async () => {
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()]), {
        requireUserVerification: true,
      }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("refuses a presence-only assertion when the deployment configured nothing", async () => {
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("admits a presence-only assertion only where verification is explicitly waived", async () => {
    const assertion = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(createFakeChallenges().store, createFakeCredentials(credentialRow()).store, createFakeUsers([userRow()]), {
        requireUserVerification: false,
      }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
  });

  it("drops the challenge on the failure path, so a retry with it cannot pass", async () => {
    const challenges = createFakeChallenges();
    const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
    const forged = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2, signOver: new Uint8Array([0]) });
    const valid = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });

    expect(
      await verifyPasskeyAuthentication(
        verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: forged, origin: NO_ORIGIN },
        AT,
      ),
    ).toEqual({ ok: false, error: "unrecognized" });
    expect(challenges.entries.size).toBe(0);

    expect(
      await verifyPasskeyAuthentication(
        verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: valid, origin: NO_ORIGIN },
        AT,
      ),
    ).toEqual({ ok: false, error: "challenge-not-found" });
  });
});

describe("verifyPasskeyAuthentication — a store that cannot answer", () => {
  const outage = new AuthStoreError("unavailable", "store");
  const down = () => Promise.resolve(err(outage));

  const CALLS: { call: string; handle?: string; stores: { challenges?: object; credentials?: object; users?: object } }[] = [
    { call: "challenges.take", stores: { challenges: { take: down } } },
    { call: "credentials.findByCredentialId", stores: { credentials: { findByCredentialId: down } } },
    { call: "users.findById", stores: { users: { findById: down } } },
    { call: "users.findByWebAuthnId", handle: base64urlEncode(fixedHandle), stores: { users: { findByWebAuthnId: down } } },
    { call: "credentials.recordUse", stores: { credentials: { recordUse: down } } },
  ];

  for (const { call, handle, stores } of CALLS) {
    it(`answers the store's own error when ${call} fails, admitting nobody`, async () => {
      const credentials = createFakeCredentials(credentialRow({ signCount: 1 }));
      const assertion = await createFakePasskeyAssertion({
        ...base(),
        key: keyFor(-7),
        signCount: 2,
        ...(handle === undefined ? {} : { userHandle: handle }),
      });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(
          { ...createFakeChallenges().store, ...stores.challenges },
          { ...credentials.store, ...stores.credentials },
          { ...createFakeUsers([userRow()]), ...stores.users },
        ),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(outcome.ok ? "admitted" : outcome.error).toBe(outage);
      expect(credentials.uses).toEqual([]);
    });
  }
});

describe("verifyPasskeyAuthentication — a response it cannot read", () => {
  it.each(["clientDataJSON", "authenticatorData", "signature"] as const)(
    "refuses a %s that is not base64url as `malformed`, spending the challenge and writing nothing",
    async (field) => {
      const challenges = createFakeChallenges();
      const credentials = createFakeCredentials(credentialRow());
      const { id, response } = await createFakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 1 });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(challenges.store, credentials.store, createFakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: { id, response: { ...response, [field]: "not*base64url" } }, origin: NO_ORIGIN },
        AT,
      );
      expect({ outcome, open: challenges.entries.size, uses: credentials.uses }).toEqual({
        outcome: { ok: false, error: "malformed" },
        open: 0,
        uses: [],
      });
    },
  );
});
