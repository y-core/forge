import { describe, expect, it } from "bun:test";

import { base64urlDecode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import { generateUuidv7 } from "../../storage/db/uuid";
import {
  AUTH_PASSKEY_CHALLENGE_MAX_BYTES,
  AUTH_PASSKEY_CHALLENGE_MIN_BYTES,
  AUTH_PASSKEY_TTL_MAX_SECONDS,
  AUTH_PASSKEY_TTL_MIN_SECONDS,
} from "../config";
import { AuthStoreError } from "../errors";
import type { AuthChallenge, AuthCredential, ChallengeStore, CredentialStore } from "../types";
import { createPasskeyRegistrationOptions, createPasskeyRequestOptions, derivePasskeyChallengeKey } from "./options";
import type { PasskeyCeremonyOptions } from "./types";

const fixedUserId = generateUuidv7();
const SESSION = "sess-42";

function credential(credentialId: string, transports: readonly string[] = []): AuthCredential {
  return {
    id: generateUuidv7(),
    userId: fixedUserId,
    credentialId,
    publicKey: new Uint8Array([1]),
    algorithm: -7,
    signCount: 0,
    transports,
    backupEligible: false,
    backedUp: false,
    label: null,
    lastUsedAt: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function credentialStore(existing: readonly AuthCredential[]): CredentialStore {
  return {
    listByUser: () => Promise.resolve(ok(existing)),
    findByCredentialId: () => Promise.resolve(ok(null)),
    create: () => Promise.resolve(err(new AuthStoreError("unavailable", "credentials.create"))),
    recordUse: () => Promise.resolve(ok({ used: true, guesses: null })),
    relabel: () => Promise.resolve(ok(true)),
    removeForUser: () => Promise.resolve(ok("changed" as const)),
  };
}

function recordingChallenges(): ChallengeStore & { puts: { key: string; challenge: AuthChallenge; ttl: number }[] } {
  const held = new Map<string, AuthChallenge>();
  const puts: { key: string; challenge: AuthChallenge; ttl: number }[] = [];
  return {
    puts,
    put: (key, challenge, ttl) => {
      puts.push({ key, challenge, ttl });
      held.set(key, challenge);
      return Promise.resolve(ok());
    },
    take: (key) => {
      const held_ = held.get(key) ?? null;
      held.delete(key);
      return Promise.resolve(ok(held_));
    },
    peek: (key) => Promise.resolve(ok(held.get(key) ?? null)),
  };
}

function ceremony(
  overrides: Partial<PasskeyCeremonyOptions> = {},
): PasskeyCeremonyOptions & { challenges: ReturnType<typeof recordingChallenges> } {
  return { rpId: "example.test", rpName: "Example", credentials: credentialStore([]), ...overrides, challenges: recordingChallenges() };
}

const SUBJECT = { userId: fixedUserId, userHandle: "dXNlci1oYW5kbGU", name: "aurora@example.test", displayName: "Aurora", sessionId: SESSION };

describe("createPasskeyRegistrationOptions", () => {
  it("emits the whole options object field for field", async () => {
    const options = ceremony();
    const built = await createPasskeyRegistrationOptions(options, SUBJECT);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.data).toEqual({
      rp: { id: "example.test", name: "Example" },
      user: { id: "dXNlci1oYW5kbGU", name: "aurora@example.test", displayName: "Aurora" },
      challenge: built.data.challenge,
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      timeout: 300_000,
      attestation: "none",
      excludeCredentials: [],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    });
  });

  it("demands user verification by default, and honors a consumer's own setting", async () => {
    const byDefault = await createPasskeyRegistrationOptions(ceremony(), SUBJECT);
    expect(byDefault.ok && byDefault.data.authenticatorSelection.userVerification).toBe("required");

    const relaxed = await createPasskeyRegistrationOptions(ceremony({ userVerification: "discouraged" }), SUBJECT);
    expect(relaxed.ok && relaxed.data.authenticatorSelection.userVerification).toBe("discouraged");
  });

  it("advertises exactly [-7, -257] by default", async () => {
    const built = await createPasskeyRegistrationOptions(ceremony(), SUBJECT);
    expect(built.ok && built.data.pubKeyCredParams).toEqual([
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ]);
  });

  it("advertises exactly [-8, -7, -257] when Ed25519 is opted into", async () => {
    const built = await createPasskeyRegistrationOptions(ceremony({ algorithms: [-8, -7, -257] }), SUBJECT);
    expect(built.ok && built.data.pubKeyCredParams).toEqual([
      { type: "public-key", alg: -8 },
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ]);
  });

  it("advertises exactly [-49, -7, -257], in that order, when ML-DSA-65 is opted into", async () => {
    const built = await createPasskeyRegistrationOptions(ceremony({ algorithms: [-49, -7, -257] }), SUBJECT);
    expect(built.ok && built.data.pubKeyCredParams).toEqual([
      { type: "public-key", alg: -49 },
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ]);
  });

  it("throws on an empty `algorithms`, naming the option, before any store is read", async () => {
    const options = ceremony({ algorithms: [] });
    await expect(createPasskeyRegistrationOptions(options, SUBJECT)).rejects.toThrow("createPasskeyRegistrationOptions: `algorithms` is empty");
    expect(options.challenges.puts).toEqual([]);
  });

  it("asks for no attestation, whatever else is configured", async () => {
    const built = await createPasskeyRegistrationOptions(ceremony({ userVerification: "required", residentKey: "required" }), SUBJECT);
    expect(built.ok && built.data.attestation).toBe("none");
    expect(built.ok && built.data.authenticatorSelection).toEqual({ residentKey: "required", userVerification: "required" });
  });

  it("excludes exactly the credentials the user already has, transports included", async () => {
    const options = ceremony({ credentials: credentialStore([credential("Y3JlZC1h", ["internal"]), credential("Y3JlZC1i")]) });
    const built = await createPasskeyRegistrationOptions(options, SUBJECT);
    expect(built.ok && built.data.excludeCredentials).toEqual([
      { type: "public-key", id: "Y3JlZC1h", transports: ["internal"] },
      { type: "public-key", id: "Y3JlZC1i" },
    ]);
  });

  it("stores the challenge under the session-bound key with the configured lifetime", async () => {
    const options = ceremony({ ttlSeconds: 120 });
    const built = await createPasskeyRegistrationOptions(options, SUBJECT);
    expect(options.challenges.puts).toEqual([
      {
        key: `passkey:register:${SESSION}`,
        challenge: { challenge: built.ok ? built.data.challenge : "", sessionId: SESSION, userId: fixedUserId },
        ttl: 120,
      },
    ]);
    expect(built.ok && built.data.timeout).toBe(120_000);
  });

  it("generates a fresh 32-byte challenge each time", async () => {
    const first = await createPasskeyRegistrationOptions(ceremony(), SUBJECT);
    const second = await createPasskeyRegistrationOptions(ceremony(), SUBJECT);
    expect(first.ok && base64urlDecode(first.data.challenge).byteLength).toBe(32);
    expect(first.ok && second.ok && first.data.challenge).not.toBe(second.ok && second.data.challenge);
  });

  it("passes a credential-store failure straight through", async () => {
    const failing: CredentialStore = {
      ...credentialStore([]),
      listByUser: () => Promise.resolve(err(new AuthStoreError("unavailable", "credentials.listByUser"))),
    };
    const built = await createPasskeyRegistrationOptions(ceremony({ credentials: failing }), SUBJECT);
    expect(built.ok).toBe(false);
    expect(built.ok === false && built.error).toBeInstanceOf(AuthStoreError);
  });
});

describe("createPasskeyRequestOptions", () => {
  it("emits the whole options object field for field", async () => {
    const options = ceremony();
    const built = await createPasskeyRequestOptions(options, { sessionId: SESSION, userId: fixedUserId });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.data).toEqual({
      rpId: "example.test",
      challenge: built.data.challenge,
      timeout: 300_000,
      userVerification: "required",
      allowCredentials: [],
    });
  });

  it("demands user verification by default, and honors a consumer's own setting", async () => {
    const byDefault = await createPasskeyRequestOptions(ceremony(), { sessionId: SESSION, userId: fixedUserId });
    expect(byDefault.ok && byDefault.data.userVerification).toBe("required");

    const relaxed = await createPasskeyRequestOptions(ceremony({ userVerification: "discouraged" }), { sessionId: SESSION, userId: fixedUserId });
    expect(relaxed.ok && relaxed.data.userVerification).toBe("discouraged");
  });

  it("allows exactly the user's credentials when a user is named", async () => {
    const options = ceremony({ credentials: credentialStore([credential("Y3JlZC1h", ["hybrid", "internal"])]) });
    const built = await createPasskeyRequestOptions(options, { sessionId: SESSION, userId: fixedUserId });
    expect(built.ok && built.data.allowCredentials).toEqual([{ type: "public-key", id: "Y3JlZC1h", transports: ["hybrid", "internal"] }]);
  });

  it("stores under a key distinct from the registration ceremony's", async () => {
    const options = ceremony();
    await createPasskeyRequestOptions(options, { sessionId: SESSION, userId: fixedUserId });
    expect(options.challenges.puts[0]?.key).toBe(`passkey:authenticate:${SESSION}`);
    expect(derivePasskeyChallengeKey("authenticate", SESSION)).not.toBe(derivePasskeyChallengeKey("register", SESSION));
  });

  it("passes a challenge-store failure straight through", async () => {
    const failing: ChallengeStore = {
      put: () => Promise.resolve(err(new AuthStoreError("unavailable", "challenges.put"))),
      take: () => Promise.resolve(ok(null)),
      peek: () => Promise.resolve(ok(null)),
    };
    const built = await createPasskeyRequestOptions({ ...ceremony(), challenges: failing } as PasskeyCeremonyOptions, {
      sessionId: SESSION,
      userId: fixedUserId,
    });
    expect(built.ok).toBe(false);
  });
});

describe("the challenge floor both builders hold", () => {
  const FLOOR = "challengeBytes is 4, below the 16-byte floor — the floor WebAuthn states for a ceremony challenge.";
  const REGISTRATION = `createPasskeyRegistrationOptions: ${FLOOR}`;
  const REQUEST = `createPasskeyRequestOptions: ${FLOOR}`;

  it("refuses a registration ceremony configured below the floor, naming the builder that was called", async () => {
    await expect(createPasskeyRegistrationOptions(ceremony({ challengeBytes: 4 }), SUBJECT)).rejects.toThrow(REGISTRATION);
  });

  it("refuses an authentication ceremony configured below the floor, naming the builder that was called", async () => {
    await expect(createPasskeyRequestOptions(ceremony({ challengeBytes: 4 }), { sessionId: SESSION, userId: fixedUserId })).rejects.toThrow(
      REQUEST,
    );
  });

  it("accepts the floor itself, at the byte length it was asked for", async () => {
    const built = await createPasskeyRequestOptions(ceremony({ challengeBytes: AUTH_PASSKEY_CHALLENGE_MIN_BYTES }), {
      sessionId: SESSION,
      userId: fixedUserId,
    });
    expect(built.ok && base64urlDecode(built.data.challenge).byteLength).toBe(AUTH_PASSKEY_CHALLENGE_MIN_BYTES);
  });

  it("refuses a challenge past the ceiling, which every ceremony would store and send", async () => {
    const over = AUTH_PASSKEY_CHALLENGE_MAX_BYTES + 1;
    await expect(createPasskeyRegistrationOptions(ceremony({ challengeBytes: over }), SUBJECT)).rejects.toThrow(
      `createPasskeyRegistrationOptions: challengeBytes is ${over}, above the 64-byte ceiling — a challenge is stored and sent on every ceremony, and no authenticator asks for more.`,
    );
    await expect(createPasskeyRequestOptions(ceremony({ challengeBytes: over }), { sessionId: SESSION, userId: fixedUserId })).rejects.toThrow(
      "above the 64-byte ceiling",
    );
  });

  it("accepts the ceiling itself, at the byte length it was asked for", async () => {
    const built = await createPasskeyRequestOptions(ceremony({ challengeBytes: AUTH_PASSKEY_CHALLENGE_MAX_BYTES }), {
      sessionId: SESSION,
      userId: fixedUserId,
    });
    expect(built.ok && base64urlDecode(built.data.challenge).byteLength).toBe(AUTH_PASSKEY_CHALLENGE_MAX_BYTES);
  });
});

describe("the ceremony lifetime range both builders hold", () => {
  const BELOW_REGISTRATION = `createPasskeyRegistrationOptions: ttlSeconds is 1, below the ${AUTH_PASSKEY_TTL_MIN_SECONDS}-second floor`;
  const BELOW_REQUEST = `createPasskeyRequestOptions: ttlSeconds is 1, below the ${AUTH_PASSKEY_TTL_MIN_SECONDS}-second floor`;
  const ABOVE_REGISTRATION = `createPasskeyRegistrationOptions: ttlSeconds is 86400, above the ${AUTH_PASSKEY_TTL_MAX_SECONDS}-second ceiling`;
  const ABOVE_REQUEST = `createPasskeyRequestOptions: ttlSeconds is 86400, above the ${AUTH_PASSKEY_TTL_MAX_SECONDS}-second ceiling`;

  it("refuses a registration ceremony configured below the floor", async () => {
    await expect(createPasskeyRegistrationOptions(ceremony({ ttlSeconds: 1 }), SUBJECT)).rejects.toThrow(BELOW_REGISTRATION);
  });

  it("refuses an authentication ceremony configured below the floor", async () => {
    await expect(createPasskeyRequestOptions(ceremony({ ttlSeconds: 1 }), { sessionId: SESSION, userId: fixedUserId })).rejects.toThrow(
      BELOW_REQUEST,
    );
  });

  it("refuses a registration ceremony configured above the ceiling", async () => {
    await expect(createPasskeyRegistrationOptions(ceremony({ ttlSeconds: 86_400 }), SUBJECT)).rejects.toThrow(ABOVE_REGISTRATION);
  });

  it("refuses an authentication ceremony configured above the ceiling", async () => {
    await expect(createPasskeyRequestOptions(ceremony({ ttlSeconds: 86_400 }), { sessionId: SESSION, userId: fixedUserId })).rejects.toThrow(
      ABOVE_REQUEST,
    );
  });

  it("accepts the floor and the ceiling themselves, spending each on the store TTL and the browser timeout", async () => {
    for (const seconds of [AUTH_PASSKEY_TTL_MIN_SECONDS, AUTH_PASSKEY_TTL_MAX_SECONDS]) {
      const options = ceremony({ ttlSeconds: seconds });
      const built = await createPasskeyRequestOptions(options, { sessionId: SESSION, userId: fixedUserId });
      expect(`${seconds}: ${built.ok ? built.data.timeout : "refused"}`).toBe(`${seconds}: ${seconds * 1000}`);
      expect(options.challenges.puts[0]?.ttl).toBe(seconds);
    }
  });
});
