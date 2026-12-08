import { beforeAll, describe, expect, it } from "bun:test";

import { base64urlDecode, base64urlEncode } from "../../crypto/primitives/mod";
import { ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import type { AuthAlgorithm, AuthChallenge, AuthCredential, AuthUser, ChallengeStore, CredentialStore, UserStore } from "../types";
import { verifyPasskeyAuthentication } from "./authenticate";
import { PASSKEY_FLAG, ceremonyCborEncode, createPasskeyKeyPair, fakeClientData, fakePasskeyAssertion } from "./passkey.fixture";
import type { CeremonyCborValue, PasskeyAuthenticationVerifyOptions } from "./types";
import type { PasskeyKeyPair } from "./types";

const RP_ID = "example.com";
const ORIGIN = "https://example.com";
const SESSION_ID = "session-1";
const USER_ID = generateUuidv7();
const CREDENTIAL_ROW_ID = generateUuidv7();
const CREDENTIAL_ID = base64urlEncode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
const CHALLENGE = base64urlEncode(new Uint8Array(32).fill(3));
const CHALLENGE_KEY = `passkey:authenticate:${SESSION_ID}`;
const HANDLE = new Uint8Array(64).fill(0x5a) as Uint8Array<ArrayBuffer>;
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

// Bound to a subject by default — a step-up, where the session already names the account. The
// discoverable seed, which names none, is passed explicitly by the tests that are about it.
function fakeChallenges(seed: AuthChallenge | null = { challenge: CHALLENGE, sessionId: SESSION_ID, userId: USER_ID }) {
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
    id: CREDENTIAL_ROW_ID,
    userId: USER_ID,
    credentialId: CREDENTIAL_ID,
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

const NO_ORIGIN = { keep: null };

interface RecordedUse {
  id: string;
  signCount: number;
  backedUp: boolean;
  at: number;
}

function fakeCredentials(row: AuthCredential | null) {
  const uses: RecordedUse[] = [];
  // The read answers from the row as it was and the write from the row as it is: two requests may
  // both read the same stale counter, and only one of them may write.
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
    id: USER_ID,
    email: "person@example.com",
    emailKey: "person@example.com",
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: HANDLE,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function fakeUsers(rows: readonly AuthUser[]) {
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

const base = () => ({ rpId: RP_ID, origin: ORIGIN, challenge: CHALLENGE, credentialId: CREDENTIAL_ID });

describe("verifyPasskeyAuthentication — a signature per algorithm", () => {
  it("accepts an assertion signed over `authenticatorData ‖ SHA-256(clientDataJSON)` for -7 and -257", async () => {
    for (const algorithm of [-7, -257] as const) {
      const key = keyFor(algorithm);
      const credentials = fakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm, signCount: 4 }));
      const assertion = await fakePasskeyAssertion({ ...base(), key, signCount: 5 });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${algorithm}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${algorithm}: accepted`);
      expect(credentials.uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 5, backedUp: false, at: AT }]);
    }
  });

  it("records the use from the input's origin under the authenticator app's default maxAttempts, and answers the wrong codes it cleared", async () => {
    const keep = new Uint8Array(32).fill(3);
    const key = keyFor(-7);
    const credentials = fakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -7, signCount: 4 }));
    const handed: unknown[] = [];
    const store: CredentialStore = {
      ...credentials.store,
      recordUse: async (id, signCount, backedUp, at, guessFloor, origin) => {
        handed.push([guessFloor, origin]);
        const used = await credentials.store.recordUse(id, signCount, backedUp, at, guessFloor, origin);
        return used.ok ? ok({ ...used.data, guesses: 9 }) : used;
      },
    };
    const assertion = await fakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: { keep } },
      AT,
    );
    expect({ guesses: outcome.ok ? outcome.data.guesses : outcome.error, handed }).toEqual({
      guesses: 9,
      handed: [[AUTH_TOTP_MAX_ATTEMPTS, { keep }]],
    });
  });

  // `signature.ts` can verify Ed25519 but `AUTH_SUPPORTED_ALGORITHMS` does not advertise it, and
  // both doors judge against that set: no algorithm is enrollable by one and admissible by the other.
  it("refuses an Ed25519 assertion the default allowlist never advertised, and admits it once opted into", async () => {
    const key = keyFor(-8);
    const row = credentialRow({ publicKey: key.cosePublicKey, algorithm: -8, signCount: 4 });
    const assert = async (overrides: Partial<PasskeyAuthenticationVerifyOptions>) => {
      const credentials = fakeCredentials(row);
      const assertion = await fakePasskeyAssertion({ ...base(), key, signCount: 5 });
      return verifyPasskeyAuthentication(
        verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()]), overrides),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
    };

    expect(await assert({})).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect((await assert({ algorithms: [-7, -8, -257] })).ok).toBe(true);
  });

  it("throws on an empty `algorithms`, naming the option, before the challenge is taken", async () => {
    const challenges = fakeChallenges();
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 5 });
    const outcome = verifyPasskeyAuthentication(
      verifyOptions(challenges.store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()]), { algorithms: [] }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    await expect(outcome).rejects.toThrow("verifyPasskeyAuthentication: `algorithms` is empty");
    expect(challenges.entries.size).toBe(1);
  });

  it("refuses a stored credential whose algorithm sits outside a narrowed allowlist", async () => {
    const key = keyFor(-257);
    const credentials = fakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -257, signCount: 4 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()]), { algorithms: [-7] }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a credential whose algorithm column disagrees with its stored key", async () => {
    const key = keyFor(-7);
    const credentials = fakeCredentials(credentialRow({ publicKey: key.cosePublicKey, algorithm: -257, signCount: 4 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a signature made over anything other than that concatenation", async () => {
    const credentials = fakeCredentials(credentialRow());
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 5, signOver: new Uint8Array([1, 2, 3, 4]) });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(credentials.uses).toEqual([]);
  });

  it("refuses a signature made by another credential's key", async () => {
    const credentials = fakeCredentials(credentialRow({ publicKey: keyFor(-7).cosePublicKey }));
    const stranger = await createPasskeyKeyPair(-7);
    const assertion = await fakePasskeyAssertion({ ...base(), key: stranger, signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("verifyPasskeyAuthentication — ML-DSA, opted into", () => {
  async function signIn(algorithm: AuthAlgorithm, row: AuthCredential, overrides: Partial<PasskeyAuthenticationVerifyOptions>) {
    const credentials = fakeCredentials(row);
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(algorithm), signCount: 5 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()]), overrides),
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
      expect(uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 5, backedUp: false, at: AT }]);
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
    const credentials = fakeCredentials(credentialRow({ publicKey: keyFor(-49).cosePublicKey, algorithm: -49, signCount: 4 }));
    const genuine = await fakePasskeyAssertion({ ...base(), key: keyFor(-49), signCount: 5 });
    const signature = base64urlDecode(genuine.response.signature);
    signature[100] = (signature[100] ?? 0) ^ 0x01;
    const tampered = { ...genuine, response: { ...genuine.response, signature: base64urlEncode(signature) } };
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()]), { algorithms: [-49] }),
      { sessionId: SESSION_ID, credential: tampered, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
    expect(credentials.uses).toEqual([]);
  });
});

describe("verifyPasskeyAuthentication — the challenge", () => {
  it("refuses an assertion whose client data carries a challenge other than the one this session was issued, spending it and writing nothing", async () => {
    const challenges = fakeChallenges();
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({
      ...base(),
      challenge: `${CHALLENGE.slice(0, -1)}${CHALLENGE.endsWith("A") ? "B" : "A"}`,
      key: keyFor(-7),
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    const retried = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 }), origin: NO_ORIGIN },
      AT,
    );
    expect({ outcome, retried, uses: credentials.uses }).toEqual({
      outcome: { ok: false, error: "challenge-mismatch" },
      retried: { ok: false, error: "challenge-not-found" },
      uses: [],
    });
  });
});

describe("verifyPasskeyAuthentication — the surface a caller sees", () => {
  // The falsifiable criterion for this unit: a response that distinguishes these two answers
  // whether a given credential is registered here, to anyone who can post one.
  it("answers an unknown credential id and a bad signature with the same reason", async () => {
    const unknown = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(null).store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: await fakePasskeyAssertion({ ...base(), key: keyFor(-7) }), origin: NO_ORIGIN },
      AT,
    );
    const forged = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()])),
      {
        sessionId: SESSION_ID,
        credential: await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signOver: new Uint8Array([9]) }),
        origin: NO_ORIGIN,
      },
      AT,
    );
    expect(unknown).toEqual(forged);
    expect(unknown).toEqual({ ok: false, error: "unrecognized" });
  });

  it("answers a known and an unknown credential id alike for tampered authenticator data", async () => {
    const genuine = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const truncated = base64urlEncode(base64urlDecode(genuine.response.authenticatorData).slice(0, 20));
    const tampered = [
      { name: "another relying party", credential: await fakePasskeyAssertion({ ...base(), key: keyFor(-7), rpId: "evil.test", signCount: 2 }) },
      { name: "truncated", credential: { ...genuine, response: { ...genuine.response, authenticatorData: truncated } } },
      {
        name: "backup eligibility flipped, another key",
        credential: await fakePasskeyAssertion({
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
          verifyOptions(fakeChallenges().store, fakeCredentials(row).store, fakeUsers([userRow()])),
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
    const credentials = fakeCredentials(credentialRow({ signCount: 41 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credentials.uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 42, backedUp: false, at: AT }]);
  });

  it("refuses a counter equal to the stored one and one below it, writing nothing", async () => {
    for (const presented of [41, 40, 0]) {
      const credentials = fakeCredentials(credentialRow({ signCount: 41 }));
      const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: presented });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${presented}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${presented}: sign-count-reused`);
      expect(credentials.uses).toEqual([]);
    }
  });

  // KV's `take` is a read followed by a delete, so a captured assertion resubmitted inside the
  // consistency window reaches the counter check against the same stale row.
  it("refuses a captured assertion replayed against the same stored row, leaving the counter as the first use left it", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 41 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const replay = () =>
      verifyPasskeyAuthentication(
        verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );

    expect((await replay()).ok).toBe(true);
    expect(await replay()).toEqual({ ok: false, error: "sign-count-reused" });
    expect(credentials.uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 42, backedUp: false, at: AT }]);
    expect(credentials.current()?.signCount).toBe(42);
  });

  // The statement's other `ok(false)`: the row is gone rather than advanced, folded into one reason.
  it("answers a credential deleted between the read and the write with the same reason", async () => {
    const present = fakeCredentials(credentialRow({ signCount: 41 }));
    const deleted = fakeCredentials(null);
    // The read reaches the row and the write does not: the deletion lands between them.
    const store: CredentialStore = { ...present.store, recordUse: deleted.store.recordUse };
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 42 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "sign-count-reused" });
    expect(present.uses).toEqual([]);
    expect(deleted.uses).toEqual([]);
  });

  it("refuses a presented zero after a stored counter above zero, never reaching the write", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 4 }));
    const written: number[] = [];
    const store: CredentialStore = {
      ...credentials.store,
      recordUse: (_id, signCount) => {
        written.push(signCount);
        return Promise.resolve(ok({ used: true, guesses: null }));
      },
    };
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 0 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect({ outcome, written }).toEqual({ outcome: { ok: false, error: "sign-count-reused" }, written: [] });
  });

  it("skips the check entirely when the stored and presented counters are both zero", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 0 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 0 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credentials.uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 0, backedUp: false, at: AT }]);
  });
});

describe("verifyPasskeyAuthentication — the backup flags", () => {
  it("writes the presented backup state on every success, so a synced key stops reading as local", async () => {
    const credentials = fakeCredentials(credentialRow({ backupEligible: true, backedUp: false, signCount: 1 }));
    const assertion = await fakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.be | PASSKEY_FLAG.bs,
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.backedUp).toBe(true);
    expect(credentials.uses).toEqual([{ id: CREDENTIAL_ROW_ID, signCount: 2, backedUp: true, at: AT }]);
  });

  it("refuses an assertion whose backup eligibility differs from the enrolled credential's, writing nothing", async () => {
    const credentials = fakeCredentials(credentialRow({ backupEligible: false, signCount: 1 }));
    const assertion = await fakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.be,
      signCount: 2,
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "invalid-backup-state" });
    expect(credentials.uses).toEqual([]);
  });
});

describe("verifyPasskeyAuthentication — resolving the user", () => {
  it("refuses an assertion against a challenge that names no user, even one carrying the account's own handle, writing nothing", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const outcomes = [];
    for (const userHandle of [undefined, base64urlEncode(HANDLE)]) {
      const unbound = fakeChallenges({ challenge: CHALLENGE, sessionId: SESSION_ID });
      const assertion = await fakePasskeyAssertion({
        ...base(),
        key: keyFor(-7),
        signCount: 2,
        ...(userHandle === undefined ? {} : { userHandle }),
      });
      outcomes.push(
        await verifyPasskeyAuthentication(
          verifyOptions(unbound.store, credentials.store, fakeUsers([userRow()])),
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

  // The challenge names the subject, so no handle is owed.
  it("admits an assertion that carries no handle, which is the step-up shape", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.user.id).toBe(USER_ID);
  });

  it("resolves the account from the authenticator's own handle, decoded once before the lookup", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2, userHandle: base64urlEncode(HANDLE) });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok && outcome.data.user.id).toBe(USER_ID);
  });

  it("refuses a handle naming an account the credential does not belong to", async () => {
    const other = userRow({ id: generateUuidv7(), webauthnId: new Uint8Array(64).fill(0x7f) as Uint8Array<ArrayBuffer> });
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({
      ...base(),
      key: keyFor(-7),
      signCount: 2,
      userHandle: base64urlEncode(other.webauthnId ?? new Uint8Array(0)),
    });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow(), other])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
  });

  it("refuses an unverified account, however its credential row came to exist", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow({ emailVerifiedAt: null })])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "account-unverified" });
    expect(credentials.uses).toEqual([]);
  });

  // Deactivation is an access-revocation control: an operator who disables an account and watches
  // the user keep signing in has been told the control worked when it did not.
  it("refuses a deactivated account under a reason of its own, writing nothing", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, credentials.store, fakeUsers([userRow({ deactivatedAt: 1_650_000_000_000 })])),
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
      const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
      const outcome = await verifyPasskeyAuthentication(
        verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow({ signCount: 1 })).store, fakeUsers([row.user])),
        { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
        AT,
      );
      expect(`${row.reason}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.reason}: ${row.reason}`);
    }
  });

  it("refuses when the challenge was bound to a different user than the ceremony resolved", async () => {
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const challenges = fakeChallenges({ challenge: CHALLENGE, sessionId: SESSION_ID, userId: generateUuidv7() });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(challenges.store, credentials.store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("verifyPasskeyAuthentication — the ceremony bindings", () => {
  it("refuses a missing challenge, another session's challenge, and mismatched client data", async () => {
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });
    const missing = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges(null).store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(missing).toEqual({ ok: false, error: "challenge-not-found" });

    const foreign = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges({ challenge: CHALLENGE, sessionId: "other" }).store, fakeCredentials(credentialRow()).store, fakeUsers([])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(foreign).toEqual({ ok: false, error: "session-mismatch" });

    const crossOrigin = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()])),
      {
        sessionId: SESSION_ID,
        credential: {
          ...assertion,
          response: {
            ...assertion.response,
            clientDataJSON: base64urlEncode(fakeClientData({ type: "webauthn.get", challenge: CHALLENGE, origin: "https://evil.test" })),
          },
        },
        origin: NO_ORIGIN,
      },
      AT,
    );
    expect(crossOrigin).toEqual({ ok: false, error: "origin-mismatch" });
  });

  it("refuses authenticator data whose relying-party hash is another deployment's", async () => {
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), rpId: "evil.test", signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "rp-id-mismatch" });
  });

  it("refuses an unverified gesture when the deployment requires one", async () => {
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()]), { requireUserVerification: true }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("refuses a presence-only assertion when the deployment configured nothing", async () => {
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()])),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("admits a presence-only assertion only where verification is explicitly waived", async () => {
    const assertion = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), flags: PASSKEY_FLAG.up, signCount: 2 });
    const outcome = await verifyPasskeyAuthentication(
      verifyOptions(fakeChallenges().store, fakeCredentials(credentialRow()).store, fakeUsers([userRow()]), { requireUserVerification: false }),
      { sessionId: SESSION_ID, credential: assertion, origin: NO_ORIGIN },
      AT,
    );
    expect(outcome.ok).toBe(true);
  });

  it("drops the challenge on the failure path, so a retry with it cannot pass", async () => {
    const challenges = fakeChallenges();
    const credentials = fakeCredentials(credentialRow({ signCount: 1 }));
    const forged = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2, signOver: new Uint8Array([0]) });
    const valid = await fakePasskeyAssertion({ ...base(), key: keyFor(-7), signCount: 2 });

    expect(
      await verifyPasskeyAuthentication(
        verifyOptions(challenges.store, credentials.store, fakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: forged, origin: NO_ORIGIN },
        AT,
      ),
    ).toEqual({ ok: false, error: "unrecognized" });
    expect(challenges.entries.size).toBe(0);

    expect(
      await verifyPasskeyAuthentication(
        verifyOptions(challenges.store, credentials.store, fakeUsers([userRow()])),
        { sessionId: SESSION_ID, credential: valid, origin: NO_ORIGIN },
        AT,
      ),
    ).toEqual({ ok: false, error: "challenge-not-found" });
  });
});
