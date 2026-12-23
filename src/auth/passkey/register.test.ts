import { beforeAll, describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AuthStoreError } from "../errors";
import type { AuthChallenge, AuthCredential, AuthCredentialInput, AuthFactor, AuthWriteOrigin, ChallengeStore, CredentialStore } from "../types";
import {
  PASSKEY_FLAG,
  ceremonyCborEncode,
  createPasskeyKeyPair,
  createFakeAuthenticatorData,
  createFakeClientData,
  createFakePasskeyRegistration,
} from "./passkey.fixture";
import type { CeremonyCborValue, PasskeyKeyPair } from "./passkey.fixture";
import { verifyPasskeyRegistration } from "./register";
import type { PasskeyRegistrationVerifyOptions } from "./types";

const RP_ID = "example.com";
const ORIGIN = "https://example.com";
const SESSION_ID = "session-1";
const fixedUserId = generateUuidv7();
const fixedChallenge = base64urlEncode(new Uint8Array(32).fill(9));
const fixedCredentialId = new Uint8Array([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x00, 0x11]);
const CHALLENGE_KEY = `passkey:register:${SESSION_ID}`;
const AT = 1_700_000_000_000;

let ES256: PasskeyKeyPair;
let RS256: PasskeyKeyPair;

beforeAll(async () => {
  ES256 = await createPasskeyKeyPair(-7);
  RS256 = await createPasskeyKeyPair(-257);
});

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

function credentialRow(input: AuthCredentialInput, at: number): AuthCredential {
  return {
    id: generateUuidv7(),
    userId: input.userId,
    credentialId: input.credentialId,
    publicKey: input.publicKey,
    algorithm: input.algorithm,
    signCount: input.signCount,
    transports: input.transports ?? [],
    backupEligible: input.backupEligible ?? false,
    backedUp: input.backedUp ?? false,
    label: input.label ?? null,
    lastUsedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}

const ORIGIN_OF_TEST: AuthWriteOrigin = { sessionTokenHash: new Uint8Array(32).fill(7) };

function createFakePasskeyFactorRow(userId: string, at: number): AuthFactor {
  return {
    id: generateUuidv7(),
    userId,
    kind: "passkey",
    secret: null,
    lastCounter: null,
    failedAttempts: 0,
    failedTotal: 0,
    lockedAt: null,
    lastVerifiedAt: null,
    confirmedAt: at,
    createdAt: at,
    updatedAt: at,
  };
}

function createFakeCredentials(options: { conflict?: boolean; ended?: boolean } = {}) {
  const created: AuthCredentialInput[] = [];
  const origins: AuthWriteOrigin[] = [];
  const store: CredentialStore = {
    listByUser: () => Promise.resolve(ok([])),
    findByCredentialId: () => Promise.resolve(ok(null)),
    create: (input, at, origin) => {
      origins.push(origin);
      if (options.conflict) {
        return Promise.resolve(err(new AuthStoreError("conflict", "credentials.create", { constraint: "auth_credentials.credential_id" })));
      }
      created.push(input);
      if (options.ended) return Promise.resolve(ok({ status: "session-ended" as const }));
      return Promise.resolve(
        ok({ status: "created" as const, credential: credentialRow(input, at), factor: createFakePasskeyFactorRow(input.userId, at) }),
      );
    },
    recordUse: () => Promise.resolve(ok({ used: true, guesses: null })),
    relabel: () => Promise.resolve(ok(true)),
    removeForUser: () => Promise.resolve(ok("changed" as const)),
  };
  return { store, created, origins };
}

function verifyOptions(
  challenges: ChallengeStore,
  credentials: CredentialStore,
  overrides: Partial<PasskeyRegistrationVerifyOptions> = {},
): PasskeyRegistrationVerifyOptions {
  return { rpId: RP_ID, origin: ORIGIN, challenges, credentials, ...overrides };
}

const base = () => ({ rpId: RP_ID, origin: ORIGIN, challenge: fixedChallenge, credentialId: fixedCredentialId });

describe("verifyPasskeyRegistration — a ceremony that passes", () => {
  it("stores exactly the credential row the attested data describes", async () => {
    const challenges = createFakeChallenges();
    const credentials = createFakeCredentials();
    const credential = await createFakePasskeyRegistration({
      ...base(),
      key: ES256,
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.at | PASSKEY_FLAG.be | PASSKEY_FLAG.bs,
      signCount: 7,
      transports: ["internal", "hybrid"],
    });

    const outcome = await verifyPasskeyRegistration(
      verifyOptions(challenges.store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential, label: "Phone" },
      AT,
    );

    expect(outcome).toMatchObject({ ok: true, data: { credential: { label: "Phone" }, factor: { kind: "passkey", confirmedAt: AT } } });
    expect(credentials.created).toEqual([
      {
        userId: fixedUserId,
        credentialId: base64urlEncode(fixedCredentialId),
        publicKey: ES256.cosePublicKey,
        algorithm: -7,
        signCount: 7,
        transports: ["internal", "hybrid"],
        backupEligible: true,
        backedUp: true,
        label: "Phone",
      },
    ]);
    expect(credentials.origins).toEqual([ORIGIN_OF_TEST]);
  });

  it("answers `session-ended` where the store found the acting session gone", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256 });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials({ ended: true }).store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "session-ended" });
  });

  it("stores an RS256 credential when the algorithm list admits it", async () => {
    const credentials = createFakeCredentials();
    const credential = await createFakePasskeyRegistration({ ...base(), key: RS256 });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credentials.created[0]?.algorithm).toBe(-257);
  });

  it("refuses a client `id` that disagrees with the attested credential id, storing nothing", async () => {
    const credentials = createFakeCredentials();
    const built = await createFakePasskeyRegistration({ ...base(), key: ES256 });
    const presented = { ...built, id: "an-id-the-client-chose" };
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential: presented },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "credential-id-mismatch" });
    expect(credentials.created).toEqual([]);
  });

  it("enrolls the attested credential id when the client reports the same one", async () => {
    const credentials = createFakeCredentials();
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256 });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome.ok).toBe(true);
    expect(credential.id).toBe(base64urlEncode(fixedCredentialId));
    expect(credentials.created[0]?.credentialId).toBe(base64urlEncode(fixedCredentialId));
  });
});

describe("verifyPasskeyRegistration — the attestation format", () => {
  it("refuses every format other than the exact string `none`", async () => {
    for (const fmt of ["packed", "tpm", "android-key", "apple", "None", "none "]) {
      const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, fmt });
      const outcome = await verifyPasskeyRegistration(
        verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
        { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
        AT,
      );
      expect(`${fmt}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${fmt}: unsupported-attestation`);
    }
  });

  it("refuses a populated attStmt under `none` rather than ignoring it", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, attStmt: new Map<string, number>([["alg", -7]]) as never });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "attestation-not-empty" });
  });

  it("refuses bytes trailing the attestation object, which no check would ever read", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, trailing: new Uint8Array([0x01, 0x02]) });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "malformed" });
  });

  it("refuses an attestation object that is not decodable CBOR at all", async () => {
    const built = await createFakePasskeyRegistration({ ...base(), key: ES256 });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
      {
        sessionId: SESSION_ID,
        userId: fixedUserId,
        origin: ORIGIN_OF_TEST,
        credential: { ...built, response: { ...built.response, attestationObject: "ff" } },
      },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "malformed" });
  });
});

describe("verifyPasskeyRegistration — authenticator extensions", () => {
  const CRED_PROTECT = new Map<CeremonyCborValue, CeremonyCborValue>([["credProtect", 2]]);

  async function register(credential: Awaited<ReturnType<typeof createFakePasskeyRegistration>>) {
    const credentials = createFakeCredentials();
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    return { outcome, created: credentials.created };
  }

  it("stores a credential whose data flags and carries an extensions map, keeping the map out of the key", async () => {
    const { outcome, created } = await register(await createFakePasskeyRegistration({ ...base(), key: ES256, extensions: CRED_PROTECT }));
    expect(outcome.ok).toBe(true);
    expect(created.map((row) => row.publicKey)).toEqual([ES256.cosePublicKey]);
  });

  it("refuses an extensions map the ED flag does not declare, storing nothing", async () => {
    const credential = await createFakePasskeyRegistration({
      ...base(),
      key: ES256,
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.at,
      extensions: CRED_PROTECT,
    });
    expect(await register(credential)).toEqual({ outcome: { ok: false, error: "malformed" }, created: [] });
  });

  it("refuses an ED flag with no extensions map behind it, storing nothing", async () => {
    const credential = await createFakePasskeyRegistration({
      ...base(),
      key: ES256,
      flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.at | PASSKEY_FLAG.ed,
    });
    expect(await register(credential)).toEqual({ outcome: { ok: false, error: "malformed" }, created: [] });
  });
});

describe("verifyPasskeyRegistration — the algorithm list", () => {
  it("refuses an algorithm outside the configured set, whatever the key is", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: RS256 });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store, { algorithms: [-7] }),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
  });

  it("throws on an empty `algorithms`, naming the option, before the challenge is taken", async () => {
    const challenges = createFakeChallenges();
    const credential = await createFakePasskeyRegistration({ ...base(), key: RS256 });
    await expect(
      verifyPasskeyRegistration(
        verifyOptions(challenges.store, createFakeCredentials().store, { algorithms: [] }),
        { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
        AT,
      ),
    ).rejects.toThrow("verifyPasskeyRegistration: `algorithms` is empty");
    expect(challenges.entries.size).toBe(1);
  });
});

describe("verifyPasskeyRegistration — the ceremony bindings", () => {
  it("refuses a session with no stored challenge", async () => {
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges(null).store, createFakeCredentials().store),
      {
        sessionId: SESSION_ID,
        userId: fixedUserId,
        origin: ORIGIN_OF_TEST,
        credential: await createFakePasskeyRegistration({ ...base(), key: ES256 }),
      },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "challenge-not-found" });
  });

  it("refuses a challenge issued to another session, and one issued to another user", async () => {
    const rows: readonly { seed: AuthChallenge; reason: string }[] = [
      { seed: { challenge: fixedChallenge, sessionId: "other", userId: fixedUserId }, reason: "session-mismatch" },
      { seed: { challenge: fixedChallenge, sessionId: SESSION_ID, userId: generateUuidv7() }, reason: "subject-mismatch" },
      { seed: { challenge: fixedChallenge, sessionId: SESSION_ID }, reason: "subject-mismatch" },
    ];
    for (const row of rows) {
      const outcome = await verifyPasskeyRegistration(
        verifyOptions(createFakeChallenges(row.seed).store, createFakeCredentials().store),
        {
          sessionId: SESSION_ID,
          userId: fixedUserId,
          origin: ORIGIN_OF_TEST,
          credential: await createFakePasskeyRegistration({ ...base(), key: ES256 }),
        },
        AT,
      );
      expect(`${row.reason}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.reason}: ${row.reason}`);
    }
  });

  it("refuses client data from another origin, another challenge or the wrong ceremony", async () => {
    const rows: readonly { fields: { type: string; challenge: string; origin: string }; reason: string }[] = [
      { fields: { type: "webauthn.create", challenge: fixedChallenge, origin: "https://example.com.evil.test" }, reason: "origin-mismatch" },
      { fields: { type: "webauthn.create", challenge: "another-challenge", origin: ORIGIN }, reason: "challenge-mismatch" },
      { fields: { type: "webauthn.get", challenge: fixedChallenge, origin: ORIGIN }, reason: "type-mismatch" },
    ];
    for (const row of rows) {
      const built = await createFakePasskeyRegistration({ ...base(), key: ES256 });
      const outcome = await verifyPasskeyRegistration(
        verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
        {
          sessionId: SESSION_ID,
          userId: fixedUserId,
          origin: ORIGIN_OF_TEST,
          credential: { ...built, response: { ...built.response, clientDataJSON: base64urlEncode(createFakeClientData(row.fields)) } },
        },
        AT,
      );
      expect(`${row.reason}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.reason}: ${row.reason}`);
    }
  });

  it("refuses authenticator data minted for another relying party, and one with no user present", async () => {
    const rows: readonly { fixture: { rpId?: string; flags?: number }; reason: string }[] = [
      { fixture: { rpId: "evil.test" }, reason: "rp-id-mismatch" },
      { fixture: { flags: PASSKEY_FLAG.at }, reason: "user-not-present" },
    ];
    for (const row of rows) {
      const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, ...row.fixture });
      const outcome = await verifyPasskeyRegistration(
        verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
        { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
        AT,
      );
      expect(`${row.reason}: ${outcome.ok ? "accepted" : outcome.error}`).toBe(`${row.reason}: ${row.reason}`);
    }
  });

  it("refuses an unverified user when the deployment requires verification", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, flags: PASSKEY_FLAG.up | PASSKEY_FLAG.at });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store, { requireUserVerification: true }),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("refuses a presence-only enrollment when the deployment configured nothing", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, flags: PASSKEY_FLAG.up | PASSKEY_FLAG.at });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome).toEqual({ ok: false, error: "user-not-verified" });
  });

  it("admits a presence-only enrollment only where verification is explicitly waived", async () => {
    const credential = await createFakePasskeyRegistration({ ...base(), key: ES256, flags: PASSKEY_FLAG.up | PASSKEY_FLAG.at });
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials().store, { requireUserVerification: false }),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    expect(outcome.ok).toBe(true);
  });
});

describe("verifyPasskeyRegistration — a credential id already registered", () => {
  it("surfaces the store's conflict as the AuthStoreError it was", async () => {
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, createFakeCredentials({ conflict: true }).store),
      {
        sessionId: SESSION_ID,
        userId: fixedUserId,
        origin: ORIGIN_OF_TEST,
        credential: await createFakePasskeyRegistration({ ...base(), key: ES256 }),
      },
      AT,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("the conflict was accepted");
    expect(outcome.error).toBeInstanceOf(AuthStoreError);
    expect((outcome.error as AuthStoreError).code).toBe("conflict");
  });
});

describe("verifyPasskeyRegistration — the challenge on the failure path", () => {
  it("drops the challenge when the ceremony fails, so an immediate retry with it cannot pass", async () => {
    const challenges = createFakeChallenges();
    const credentials = createFakeCredentials();
    const rejected = await createFakePasskeyRegistration({ ...base(), key: ES256, fmt: "packed" });
    const valid = await createFakePasskeyRegistration({ ...base(), key: ES256 });

    const first = await verifyPasskeyRegistration(
      verifyOptions(challenges.store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential: rejected },
      AT,
    );
    expect(first).toEqual({ ok: false, error: "unsupported-attestation" });
    expect(challenges.entries.size).toBe(0);

    const retry = await verifyPasskeyRegistration(
      verifyOptions(challenges.store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential: valid },
      AT,
    );
    expect(retry).toEqual({ ok: false, error: "challenge-not-found" });
    expect(credentials.created).toEqual([]);
  });

  it("drops it on a store failure too, because the take precedes every check", async () => {
    const challenges = createFakeChallenges();
    await verifyPasskeyRegistration(
      verifyOptions(challenges.store, createFakeCredentials({ conflict: true }).store),
      {
        sessionId: SESSION_ID,
        userId: fixedUserId,
        origin: ORIGIN_OF_TEST,
        credential: await createFakePasskeyRegistration({ ...base(), key: ES256 }),
      },
      AT,
    );
    expect(challenges.entries.size).toBe(0);
  });
});

describe("verifyPasskeyRegistration — a key no sign-in could ever use", () => {
  function keyed(cosePublicKey: Uint8Array<ArrayBuffer>): PasskeyKeyPair {
    return { algorithm: -7, cosePublicKey, sign: () => Promise.reject(new Error("not used")) };
  }

  function coseEc2(x: Uint8Array<ArrayBuffer>, y: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    return ceremonyCborEncode(
      new Map<CeremonyCborValue, CeremonyCborValue>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, x],
        [-3, y],
      ]),
    );
  }

  function coseRsa(modulus: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    return ceremonyCborEncode(
      new Map<CeremonyCborValue, CeremonyCborValue>([
        [1, 3],
        [3, -257],
        [-1, modulus],
        [-2, new Uint8Array([1, 0, 1])],
      ]),
    );
  }

  async function registerWith(key: PasskeyKeyPair) {
    const credentials = createFakeCredentials();
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential: await createFakePasskeyRegistration({ ...base(), key }) },
      AT,
    );
    return { outcome, created: credentials.created };
  }

  it("refuses a P-256 point that is not on the curve, storing nothing", async () => {
    const offCurve = keyed(coseEc2(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)));
    const { outcome, created } = await registerWith(offCurve);
    expect(outcome).toEqual({ ok: false, error: "unsupported-key" });
    expect(created).toEqual([]);
  });

  it("refuses an RSA modulus far below the size any signature under it would need", async () => {
    const { outcome, created } = await registerWith(keyed(coseRsa(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 9]))));
    expect(outcome).toEqual({ ok: false, error: "unsupported-key" });
    expect(created).toEqual([]);
  });
});

describe("verifyPasskeyRegistration — ML-DSA", () => {
  async function registerWith(key: PasskeyKeyPair, overrides: Partial<PasskeyRegistrationVerifyOptions>) {
    const credentials = createFakeCredentials();
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store, overrides),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential: await createFakePasskeyRegistration({ ...base(), key }) },
      AT,
    );
    return { outcome, created: credentials.created };
  }

  function akp(pub: Uint8Array<ArrayBuffer>, kty = 7): PasskeyKeyPair {
    const cosePublicKey = ceremonyCborEncode(
      new Map<CeremonyCborValue, CeremonyCborValue>([
        [1, kty],
        [3, -49],
        [-1, pub],
      ]),
    );
    return { algorithm: -49, cosePublicKey, sign: () => Promise.reject(new Error("not used")) };
  }

  it("stores an ML-DSA-65 credential under -49 with its COSE key, once -49 is in `algorithms`", async () => {
    const key = await createPasskeyKeyPair(-49);
    const { outcome, created } = await registerWith(key, { algorithms: [-7, -257, -49] });
    expect(outcome.ok).toBe(true);
    expect(created.map((row) => ({ algorithm: row.algorithm, publicKey: row.publicKey }))).toEqual([
      { algorithm: -49, publicKey: key.cosePublicKey },
    ]);
  });

  it("refuses an ML-DSA-65 credential under the default allowlist, storing nothing", async () => {
    const { outcome, created } = await registerWith(await createPasskeyKeyPair(-49), {});
    expect(outcome).toEqual({ ok: false, error: "unsupported-algorithm" });
    expect(created).toEqual([]);
  });

  it("refuses an AKP key one byte short, and -49 under an EC2 key type, storing nothing", async () => {
    const rows = [
      { name: "1951 bytes", key: akp(new Uint8Array(1951).fill(0xa5) as Uint8Array<ArrayBuffer>) },
      { name: "kty 2", key: akp(new Uint8Array(1952).fill(0xa5) as Uint8Array<ArrayBuffer>, 2) },
    ];
    for (const row of rows) {
      const { outcome, created } = await registerWith(row.key, { algorithms: [-7, -257, -49] });
      expect(`${row.name}: ${outcome.ok ? "stored" : outcome.error}`).toBe(`${row.name}: unsupported-key`);
      expect(created).toEqual([]);
    }
  });
});

describe("verifyPasskeyRegistration — the bounds on what reaches the store", () => {
  async function register(overrides: { credentialId?: Uint8Array<ArrayBuffer>; label?: string; transports?: readonly string[] }) {
    const credentials = createFakeCredentials();
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      {
        sessionId: SESSION_ID,
        userId: fixedUserId,
        origin: ORIGIN_OF_TEST,
        credential: await createFakePasskeyRegistration({
          ...base(),
          key: ES256,
          ...(overrides.credentialId ? { credentialId: overrides.credentialId } : {}),
          ...(overrides.transports ? { transports: overrides.transports } : {}),
        }),
        ...(overrides.label === undefined ? {} : { label: overrides.label }),
      },
      AT,
    );
    return { outcome, created: credentials.created };
  }

  it("refuses a credential id of zero bytes and one past 1023", async () => {
    for (const length of [0, 1024]) {
      const { outcome, created } = await register({ credentialId: new Uint8Array(length).fill(7) as Uint8Array<ArrayBuffer> });
      expect(`${length}: ${outcome.ok ? "stored" : outcome.error}`).toBe(`${length}: malformed`);
      expect(created).toEqual([]);
    }
  });

  it("stores a credential id at the 1023-byte ceiling", async () => {
    const { outcome } = await register({ credentialId: new Uint8Array(1023).fill(7) as Uint8Array<ArrayBuffer> });
    expect(outcome.ok).toBe(true);
  });

  it("refuses a label longer than the rename schema admits, so the store never sees one", async () => {
    expect((await register({ label: "x".repeat(65) })).outcome).toEqual({ ok: false, error: "malformed" });
    expect((await register({ label: "x".repeat(64) })).outcome.ok).toBe(true);
  });

  it("refuses a transport list longer than eight, and one entry longer than 32 characters", async () => {
    expect((await register({ transports: Array.from({ length: 9 }, () => "usb") })).outcome).toEqual({ ok: false, error: "malformed" });
    expect((await register({ transports: ["x".repeat(33)] })).outcome).toEqual({ ok: false, error: "malformed" });
    for (const transports of [["usb", "nfc"], Array.from({ length: 8 }, () => "usb"), ["x".repeat(32)]]) {
      expect((await register({ transports })).created[0]?.transports).toEqual(transports);
    }
  });
});

describe("verifyPasskeyRegistration — a response it cannot read", () => {
  const readable = async (): Promise<Map<CeremonyCborValue, CeremonyCborValue>> =>
    new Map<CeremonyCborValue, CeremonyCborValue>([
      ["fmt", "none"],
      ["attStmt", new Map()],
      [
        "authData",
        await createFakeAuthenticatorData({
          rpId: RP_ID,
          flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv | PASSKEY_FLAG.at,
          credentialId: fixedCredentialId,
          cosePublicKey: ES256.cosePublicKey,
        }),
      ],
    ]);

  async function register(response: { clientDataJSON?: string; attestationObject?: string }) {
    const credentials = createFakeCredentials();
    const whole = await createFakePasskeyRegistration({ ...base(), key: ES256 });
    const credential = { id: whole.id, response: { ...whole.response, ...response } };
    const outcome = await verifyPasskeyRegistration(
      verifyOptions(createFakeChallenges().store, credentials.store),
      { sessionId: SESSION_ID, userId: fixedUserId, origin: ORIGIN_OF_TEST, credential },
      AT,
    );
    return { outcome: outcome.ok ? "stored" : outcome.error, stored: credentials.created.length };
  }

  it.each(["clientDataJSON", "attestationObject"])("refuses a %s that is not base64url, storing nothing", async (field) => {
    expect(await register({ [field]: "not*base64url" })).toEqual({ outcome: "malformed", stored: 0 });
  });

  it("stores the attestation object the refusals below each damage in one place", async () => {
    expect(await register({ attestationObject: base64urlEncode(ceremonyCborEncode(await readable())) })).toEqual({ outcome: "stored", stored: 1 });
  });

  it.each<[string, CeremonyCborValue]>([
    ["fmt", 7],
    ["attStmt", "none"],
    ["authData", "text"],
  ])("refuses an attestation object whose %s is of another type", async (field, value) => {
    const object = (await readable()).set(field, value);
    expect(await register({ attestationObject: base64urlEncode(ceremonyCborEncode(object)) })).toEqual({ outcome: "malformed", stored: 0 });
  });

  it("refuses an attestation object that is not a map, and authenticator data that attests no credential", async () => {
    const none = await createFakeAuthenticatorData({ rpId: RP_ID, flags: PASSKEY_FLAG.up | PASSKEY_FLAG.uv });
    const object = (await readable()).set("authData", none);
    expect([
      await register({ attestationObject: base64urlEncode(ceremonyCborEncode("none")) }),
      await register({ attestationObject: base64urlEncode(ceremonyCborEncode(object)) }),
    ]).toEqual([
      { outcome: "malformed", stored: 0 },
      { outcome: "malformed", stored: 0 },
    ]);
  });
});
