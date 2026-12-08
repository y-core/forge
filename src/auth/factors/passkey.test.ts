import { beforeAll, describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/mod";
import { err, ok } from "../../result/result";
import { createD1Client } from "../../storage/db/client";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import {
  AUTH_PASSKEY_ASSERTION_ID_MAX,
  AUTH_PASSKEY_TTL_MAX_SECONDS,
  AUTH_PASSKEY_TTL_MIN_SECONDS,
  AUTH_PASSKEY_TTL_SECONDS,
  AUTH_TOTP_MAX_ATTEMPTS,
} from "../config";
import { AuthStoreError } from "../errors";
import { PASSKEY_FLAG, createPasskeyKeyPair, fakePasskeyAssertion, fakePasskeyRegistration } from "../passkey/passkey.fixture";
import type { PasskeyKeyPair } from "../passkey/types";
import { createCredentialStore } from "../stores/credentials";
import { createFactorStore } from "../stores/factors";
import type {
  AuthChallenge,
  AuthCredential,
  AuthCredentialInput,
  AuthFactor,
  AuthUser,
  ChallengeStore,
  CredentialStore,
  FactorStore,
  UserStore,
} from "../types";
import { fakeFactorCaller } from "./factors.fixture";
import { createPasskeyFactor } from "./passkey";
import type { PasskeyFactorOptions, PasskeyPrfSalts } from "./types";

const RP_ID = "example.com";
const ORIGIN = "https://example.com";
const SESSION_ID = "session-1";
const USER_ID = generateUuidv7();
const CREDENTIAL_ID = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]) as Uint8Array<ArrayBuffer>;
const HANDLE = new Uint8Array(64).fill(0x33) as Uint8Array<ArrayBuffer>;
const AT = 1_700_000_000_000;

let ES256: PasskeyKeyPair;

beforeAll(async () => {
  ES256 = await createPasskeyKeyPair(-7);
});

function fakeChallenges() {
  const entries = new Map<string, AuthChallenge>();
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

function fakeCredentials(seed: readonly AuthCredential[] = []) {
  const rows = [...seed];
  const origins: (Uint8Array | null)[] = [];
  const store: CredentialStore = {
    listByUser: (userId) => Promise.resolve(ok(rows.filter((row) => row.userId === userId))),
    findByCredentialId: (credentialId) => Promise.resolve(ok(rows.find((row) => row.credentialId === credentialId) ?? null)),
    create: (input: AuthCredentialInput, at, origin) => {
      origins.push(origin.keep);
      const row: AuthCredential = {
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
      rows.push(row);
      return Promise.resolve(ok(row));
    },
    recordUse: () => Promise.resolve(ok({ used: true, guesses: null })),
    relabel: () => Promise.resolve(ok(true)),
    removeForUser: () => Promise.resolve(ok("changed" as const)),
  };
  return { store, rows, origins };
}

function fakeFactors() {
  const rows: AuthFactor[] = [];
  const store: FactorStore = {
    listByUser: (userId) => Promise.resolve(ok(rows.filter((row) => row.userId === userId))),
    find: (userId, kind) => Promise.resolve(ok(rows.find((row) => row.userId === userId && row.kind === kind) ?? null)),
    listConfirmedKinds: (userId, kinds) =>
      Promise.resolve(
        ok(rows.filter((row) => row.userId === userId && kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
      ),
    enroll: (input, at) => {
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
    confirm: (id, _userId, at) => {
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok(false));
      rows[index] = { ...row, confirmedAt: at, updatedAt: at };
      return Promise.resolve(ok(true));
    },
    countAttempt: (userId, kind) =>
      Promise.resolve(ok({ factor: rows.find((row) => row.userId === userId && row.kind === kind) ?? null, lockStarted: false })),
    recordVerification: () => Promise.resolve(ok(true)),
    replaceSecret: () => Promise.resolve(ok(true)),
    countSecretsNotUnder: () => Promise.resolve(ok(0)),
    remove: () => Promise.resolve(ok("changed" as const)),
  };
  return { store, rows };
}

function userRow(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: USER_ID,
    email: "person@example.com",
    emailKey: "person@example.com",
    emailVerifiedAt: 1_600_000_000_000,
    webauthnId: null,
    isAdmin: false,
    deactivatedAt: null,
    createdAt: 1,
    updatedAt: 1,
    emailChangeRequestedAt: null,
    ...overrides,
  };
}

function fakeUsers(seed: readonly AuthUser[]) {
  const rows = [...seed];
  const minted: Uint8Array<ArrayBuffer>[] = [];
  const store: UserStore = {
    findById: (id) => Promise.resolve(ok(rows.find((row) => row.id === id) ?? null)),
    findByEmailKey: () => Promise.resolve(ok(null)),
    findByWebAuthnId: (webauthnId) =>
      Promise.resolve(ok(rows.find((row) => row.webauthnId !== null && base64urlEncode(row.webauthnId) === base64urlEncode(webauthnId)) ?? null)),
    create: () => Promise.reject(new Error("not used")),
    setWebAuthnIdIfAbsent: (id, webauthnId, at) => {
      minted.push(webauthnId);
      const index = rows.findIndex((row) => row.id === id);
      const row = rows[index];
      if (index < 0 || !row) return Promise.resolve(ok(null));
      if (row.webauthnId === null) rows[index] = { ...row, webauthnId, updatedAt: at };
      return Promise.resolve(ok(rows[index] ?? null));
    },
    markEmailVerified: () => Promise.resolve(ok(true)),
    claimEmailChange: () => Promise.resolve(ok(true)),
    changeEmail: () => Promise.resolve(ok(true)),
  };
  return { store, rows, minted };
}

interface World {
  challenges: ReturnType<typeof fakeChallenges>;
  credentials: ReturnType<typeof fakeCredentials>;
  factors: ReturnType<typeof fakeFactors>;
  users: ReturnType<typeof fakeUsers>;
}

function world(users: readonly AuthUser[] = [userRow()], credentials: readonly AuthCredential[] = []): World {
  return { challenges: fakeChallenges(), credentials: fakeCredentials(credentials), factors: fakeFactors(), users: fakeUsers(users) };
}

function build(scene: World, prf?: PasskeyPrfSalts) {
  const options: PasskeyFactorOptions = {
    rpId: RP_ID,
    rpName: "Forge Demo",
    origin: ORIGIN,
    sessionId: SESSION_ID,
    users: scene.users.store,
    factors: scene.factors.store,
    credentials: scene.credentials.store,
    challenges: scene.challenges.store,
    subject: () => ({ name: "person@example.com", displayName: "A Person" }),
    ...(prf === undefined ? {} : { prf }),
  };
  return createPasskeyFactor(options);
}

function issuedChallenge(scene: World, ceremony: "register" | "authenticate"): string {
  const held = scene.challenges.entries.get(`passkey:${ceremony}:${SESSION_ID}`);
  if (!held) throw new Error(`no ${ceremony} challenge was stored`);
  return held.challenge;
}

async function enroll(scene: World, nickname?: string): Promise<string> {
  const completed = await offer(scene, nickname);
  if (!completed.ok) throw new Error(`completion refused: ${completed.error}`);
  return base64urlEncode(CREDENTIAL_ID);
}

async function offer(scene: World, nickname?: string) {
  const begun = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
  if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
  const credential = await fakePasskeyRegistration({
    key: ES256,
    rpId: RP_ID,
    origin: ORIGIN,
    challenge: issuedChallenge(scene, "register"),
    credentialId: CREDENTIAL_ID,
  });
  return build(scene).completeEnrollment(USER_ID, JSON.stringify({ credential, nickname }), AT, fakeFactorCaller());
}

describe("createPasskeyFactor — the contract it implements", () => {
  it("identifies and steps up, and enrolls through a ceremony of its own", () => {
    const service = build(world());
    expect(service.kind).toBe("passkey");
    expect(service.enrollment).toBe("explicit");
    expect(service.capabilities).toEqual({ stepUp: true });
  });
});

describe("createPasskeyFactor — the user-verification posture", () => {
  it("asks for `required` in both ceremonies, with no configuration that weakens it", async () => {
    const scene = world();
    const enrollment = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    const request = await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    const registration = enrollment.ok ? (enrollment.data.options as { authenticatorSelection: { userVerification: string } }) : undefined;
    const assertion = request.ok ? (request.data.options as { userVerification: string }) : undefined;
    expect(`${registration?.authenticatorSelection.userVerification} ${assertion?.userVerification}`).toBe("required required");
  });

  // The primitives' default is a deployment-wide setting a consumer may lower, and a step-up must
  // not follow it down — so what is asserted is that the key is named, not what it is set to.
  it("names `userVerification` in the ceremony it builds rather than inheriting whatever the default is", async () => {
    const scene = world();
    const enrollment = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    const request = await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    const registration = enrollment.ok ? (enrollment.data.options as { authenticatorSelection: Record<string, unknown> }) : undefined;
    const assertion = request.ok ? (request.data.options as Record<string, unknown>) : undefined;
    expect(Object.hasOwn(registration?.authenticatorSelection ?? {}, "userVerification")).toBe(true);
    expect(Object.hasOwn(assertion ?? {}, "userVerification")).toBe(true);
  });
});

describe("createPasskeyFactor — the credential id an assertion may present", () => {
  async function verifying(id: string) {
    const scene = world();
    const presented = JSON.stringify({ id, response: { clientDataJSON: "e30", authenticatorData: "e30", signature: "e30" } });
    return await build(scene).verifyChallenge(USER_ID, presented, AT, fakeFactorCaller());
  }

  it("refuses an empty id, one past the cap, and one outside base64url, before any store is asked", async () => {
    for (const id of ["", "n".repeat(AUTH_PASSKEY_ASSERTION_ID_MAX + 1), "not base64url!"]) {
      expect(`${id.slice(0, 12)}: ${JSON.stringify(await verifying(id))}`).toBe(
        `${id.slice(0, 12)}: ${JSON.stringify({ ok: false, error: "unrecognized" })}`,
      );
    }
  });

  it("admits an id at the cap exactly, which then fails on the ceremony rather than on its shape", async () => {
    const refused = await verifying("n".repeat(AUTH_PASSKEY_ASSERTION_ID_MAX));
    expect(refused).toEqual({ ok: false, error: "expired" });
  });
});

describe("createPasskeyFactor — enrollment", () => {
  it("mints a 64-byte user handle on the first enrollment and reuses it on the next", async () => {
    const scene = world();
    await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    expect(scene.users.minted).toHaveLength(1);
    expect(scene.users.minted[0]?.byteLength).toBe(64);
    const handle = scene.users.rows[0]?.webauthnId;

    await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    expect(scene.users.minted).toHaveLength(1);
    expect(scene.users.rows[0]?.webauthnId).toBe(handle as Uint8Array<ArrayBuffer>);
  });

  it("offers the handle the account already carries, base64url, as the ceremony's user id", async () => {
    const scene = world([userRow({ webauthnId: HANDLE })]);
    const begun = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    expect(begun.ok && (begun.data.options as { user: { id: string } }).user.id).toBe(base64urlEncode(HANDLE));
    expect(scene.users.minted).toHaveLength(0);
  });

  it("refuses an enrollment for a user the store does not hold", async () => {
    expect(await build(world([])).beginEnrollment(USER_ID, AT, fakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
  });

  it("hands the credential store the acting session's hash, which the event the registration records names", async () => {
    const keep = new Uint8Array(32).fill(5);
    const scene = world();
    const begun = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    const credential = await fakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: CREDENTIAL_ID,
    });
    await build(scene).completeEnrollment(USER_ID, JSON.stringify({ credential }), AT, fakeFactorCaller("browser-a", keep));
    expect(scene.credentials.origins).toEqual([keep]);
  });

  it("writes the credential and a confirmed factor row, because the ceremony is the confirmation", async () => {
    const scene = world();
    await enroll(scene);
    expect(scene.credentials.rows.map((row) => row.credentialId)).toEqual([base64urlEncode(CREDENTIAL_ID)]);
    expect(scene.factors.rows.map((row) => `${row.kind}:${row.confirmedAt}`)).toEqual([`passkey:${AT}`]);
  });

  it("keeps exactly one factor row when a second credential is enrolled", async () => {
    const scene = world();
    await enroll(scene);
    const begun = await build(scene).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    expect(begun.ok).toBe(true);
    const second = await fakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: new Uint8Array([1, 1, 1, 1]) as Uint8Array<ArrayBuffer>,
    });
    expect((await build(scene).completeEnrollment(USER_ID, JSON.stringify({ credential: second }), AT + 1, fakeFactorCaller())).ok).toBe(true);
    expect(scene.factors.rows).toHaveLength(1);
    expect(scene.credentials.rows).toHaveLength(2);
  });

  it("reports a spent challenge as `expired` and unparseable JSON as `unrecognized`", async () => {
    const scene = world();
    const credential = await fakePasskeyRegistration({ key: ES256, rpId: RP_ID, origin: ORIGIN, challenge: "c", credentialId: CREDENTIAL_ID });
    expect(await build(scene).completeEnrollment(USER_ID, JSON.stringify({ credential }), AT, fakeFactorCaller())).toEqual({
      ok: false,
      error: "expired",
    });
    expect(await build(scene).completeEnrollment(USER_ID, "not json", AT, fakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
    expect(
      await build(scene).completeEnrollment(USER_ID, JSON.stringify({ credential: { id: "x", response: {} } }), AT, fakeFactorCaller()),
    ).toEqual({ ok: false, error: "unrecognized" });
  });
});

describe("createPasskeyFactor — the nickname a ceremony carries", () => {
  it("stores the credential under the name the ceremony carried", async () => {
    const scene = world();
    await enroll(scene, "Work laptop");
    expect(scene.credentials.rows.map((row) => row.label)).toEqual(["Work laptop"]);
  });

  it("stores no name at all when the ceremony carried none, and none for a blank one", async () => {
    for (const nickname of [undefined, "   "]) {
      const scene = world();
      await enroll(scene, nickname);
      expect(scene.credentials.rows.map((row) => row.label)).toEqual([null]);
    }
  });

  it("refuses a name past the 64-character bound the store is held to", async () => {
    const scene = world();
    expect(await offer(scene, "x".repeat(65))).toEqual({ ok: false, error: "unrecognized" });
    expect(scene.credentials.rows).toHaveLength(0);
  });
});

describe("createPasskeyFactor — verification", () => {
  it("accepts an assertion the enrolled credential signed, and names the user it establishes", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    const challenge = await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    expect(challenge.ok && challenge.data.kind).toBe("passkey");

    const assertion = await fakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(USER_ID, JSON.stringify(assertion), AT, fakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "passkey", userId: USER_ID, verifiedAt: AT },
    });
  });

  it("hands the use the authenticator app's default maxAttempts and the acting session, and answers the wrong codes it cleared as that factor's", async () => {
    const keep = new Uint8Array(32).fill(5);
    const answers = [];
    for (const guesses of [6, null]) {
      const scene = world();
      const credentialId = await enroll(scene);
      const uses: unknown[] = [];
      scene.credentials.store.recordUse = (...args) => {
        uses.push(args.slice(4));
        return Promise.resolve(ok({ used: true, guesses }));
      };
      await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
      const assertion = await fakePasskeyAssertion({
        key: ES256,
        rpId: RP_ID,
        origin: ORIGIN,
        challenge: issuedChallenge(scene, "authenticate"),
        credentialId,
        signCount: 1,
      });
      const verified = await build(scene).verifyChallenge(USER_ID, JSON.stringify(assertion), AT, fakeFactorCaller("browser-a", keep));
      answers.push({ verified, uses });
    }
    expect(answers).toEqual([
      {
        verified: { ok: true, data: { kind: "passkey", userId: USER_ID, verifiedAt: AT, guessed: { factorKind: "totp-app", guesses: 6 } } },
        uses: [[AUTH_TOTP_MAX_ATTEMPTS, { keep }]],
      },
      { verified: { ok: true, data: { kind: "passkey", userId: USER_ID, verifiedAt: AT } }, uses: [[AUTH_TOTP_MAX_ATTEMPTS, { keep }]] },
    ]);
  });

  it("refuses an assertion whose credential belongs to another user", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    const assertion = await fakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(generateUuidv7(), JSON.stringify(assertion), AT, fakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("refuses an assertion with no user-verified flag, because a step-up demands the gesture", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    const assertion = await fakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      flags: PASSKEY_FLAG.up,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(USER_ID, JSON.stringify(assertion), AT, fakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("reports a spent challenge as `expired`", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    const assertion = await fakePasskeyAssertion({ key: ES256, rpId: RP_ID, origin: ORIGIN, challenge: "c", credentialId, signCount: 1 });
    expect(await build(scene).verifyChallenge(USER_ID, JSON.stringify(assertion), AT, fakeFactorCaller())).toEqual({ ok: false, error: "expired" });
  });
});

describe("createPasskeyFactor — listing and store failures", () => {
  it("lists the one factor row this kind owns", async () => {
    const scene = world();
    expect(await build(scene).listEnrollments(USER_ID)).toEqual({ ok: true, data: [] });
    await enroll(scene);
    const listed = await build(scene).listEnrollments(USER_ID);
    expect(listed.ok && listed.data.map((row) => row.kind)).toEqual(["passkey"]);
  });

  it("reports a lost enrollment race as `already-enrolled`, since the account does hold the factor", async () => {
    const scene = world();
    scene.factors.store.enroll = () => Promise.resolve(err(new AuthStoreError("conflict", "factors.enroll")));
    expect(await offer(scene)).toEqual({ ok: false, error: "already-enrolled" });
  });

  it("still reports a store outage on that same write as `unavailable`", async () => {
    const scene = world();
    scene.factors.store.enroll = () => Promise.resolve(err(new AuthStoreError("unavailable", "factors.enroll")));
    expect(await offer(scene)).toEqual({ ok: false, error: "unavailable" });
  });

  it("reports an I/O failure as `unavailable`, never as a refused ceremony", async () => {
    const scene = world();
    const broken: UserStore = { ...scene.users.store, findById: () => Promise.resolve(err(new AuthStoreError("unavailable", "users.findById"))) };
    const service = createPasskeyFactor({
      rpId: RP_ID,
      rpName: "Forge Demo",
      origin: ORIGIN,
      sessionId: SESSION_ID,
      users: broken,
      factors: scene.factors.store,
      credentials: scene.credentials.store,
      challenges: scene.challenges.store,
      subject: () => ({ name: "person@example.com", displayName: "A Person" }),
    });
    expect(await service.beginEnrollment(USER_ID, AT, fakeFactorCaller())).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("createPasskeyFactor — the ceremony lifetime it holds at construction", () => {
  function factory(ttlSeconds?: number) {
    const scene = world();
    return () =>
      createPasskeyFactor({
        rpId: RP_ID,
        rpName: "Forge Demo",
        origin: ORIGIN,
        sessionId: SESSION_ID,
        users: scene.users.store,
        factors: scene.factors.store,
        credentials: scene.credentials.store,
        challenges: scene.challenges.store,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      });
  }

  it("refuses a lifetime below the floor, naming the factory and not a ceremony builder", () => {
    expect(factory(1)).toThrow(
      `createPasskeyFactor: ttlSeconds is 1, below the ${AUTH_PASSKEY_TTL_MIN_SECONDS}-second floor — less time than an authenticator prompt takes to answer, so a slow one would lose the race.`,
    );
  });

  it("refuses a lifetime above the ceiling", () => {
    expect(factory(86_400)).toThrow(
      `createPasskeyFactor: ttlSeconds is 86400, above the ${AUTH_PASSKEY_TTL_MAX_SECONDS}-second ceiling — a replayable ceremony challenge must not stay live longer than an emailed code.`,
    );
  });

  it("refuses a fraction the challenge store would refuse later and elsewhere", () => {
    expect(factory(120.5)).toThrow("createPasskeyFactor: ttlSeconds is 120.5, which is not a whole number.");
  });

  it("accepts both bounds themselves", () => {
    expect(factory(AUTH_PASSKEY_TTL_MIN_SECONDS)).not.toThrow();
    expect(factory(AUTH_PASSKEY_TTL_MAX_SECONDS)).not.toThrow();
  });

  it("spends the default on the browser timeout when no lifetime was configured", async () => {
    const scene = world();
    expect(factory()).not.toThrow();
    const begun = await build(scene).createChallenge(USER_ID, AT, fakeFactorCaller());
    expect(begun.ok && (begun.data.options as { timeout: number }).timeout).toBe(AUTH_PASSKEY_TTL_SECONDS * 1000);
  });

  it("throws in the wiring frame itself, so no ceremony is ever reached to refuse one", () => {
    const scene = world();
    const wire = () =>
      createPasskeyFactor({
        rpId: RP_ID,
        rpName: "Forge Demo",
        origin: ORIGIN,
        sessionId: SESSION_ID,
        users: scene.users.store,
        factors: scene.factors.store,
        credentials: scene.credentials.store,
        challenges: scene.challenges.store,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        ttlSeconds: 1,
      });
    expect(wire).toThrow(Error);
    expect(scene.challenges.entries.size).toBe(0);
  });
});

describe("createPasskeyFactor — the algorithms it holds at construction", () => {
  it("throws on an empty `algorithms`, naming the option, before any ceremony is built", () => {
    const scene = world();
    const wire = () =>
      createPasskeyFactor({
        rpId: RP_ID,
        rpName: "Forge Demo",
        origin: ORIGIN,
        sessionId: SESSION_ID,
        users: scene.users.store,
        factors: scene.factors.store,
        credentials: scene.credentials.store,
        challenges: scene.challenges.store,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        algorithms: [],
      });
    expect(wire).toThrow("createPasskeyFactor: `algorithms` is empty — name at least one COSE algorithm, or omit it for AUTH_SUPPORTED_ALGORITHMS");
    expect(scene.challenges.entries.size).toBe(0);
  });
});

describe("createPasskeyFactor — PRF salts", () => {
  const SALT = new Uint8Array([0xfb, 0xff]) as Uint8Array<ArrayBuffer>;
  const SALT_B64URL = "-_8";
  const OTHER_SALT = new Uint8Array([1, 2, 3]) as Uint8Array<ArrayBuffer>;
  const OTHER_SALT_B64URL = "AQID";

  function credentialRow(credentialId: string): AuthCredential {
    return {
      id: generateUuidv7(),
      userId: USER_ID,
      credentialId,
      publicKey: new Uint8Array(1) as Uint8Array<ArrayBuffer>,
      algorithm: -7,
      signCount: 0,
      transports: [],
      backupEligible: false,
      backedUp: false,
      label: null,
      lastUsedAt: null,
      createdAt: AT,
      updatedAt: AT,
    };
  }

  async function enrollmentOptions(scene: World, prf?: PasskeyPrfSalts): Promise<Record<string, unknown>> {
    const begun = await build(scene, prf).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    return begun.data.options as Record<string, unknown>;
  }

  async function challengeOptions(scene: World, prf?: PasskeyPrfSalts): Promise<Record<string, unknown>> {
    const challenge = await build(scene, prf).createChallenge(USER_ID, AT, fakeFactorCaller());
    if (!challenge.ok) throw new Error(`challenge refused: ${challenge.error}`);
    return challenge.data.options as Record<string, unknown>;
  }

  const stepUpWith = (salts: ReadonlyMap<string, Uint8Array<ArrayBuffer>>): PasskeyPrfSalts => ({ stepUp: () => salts });

  it("asks for no extension in either ceremony when no `prf` is configured", async () => {
    const scene = world([userRow()], [credentialRow("cred-a")]);
    expect(Object.hasOwn(await enrollmentOptions(scene), "extensions")).toBe(false);
    expect(Object.hasOwn(await challengeOptions(scene), "extensions")).toBe(false);
  });

  it("evaluates a new credential with the base64url of the salt `registration` returned for that user, sync or async", async () => {
    for (const returning of ["sync", "async"] as const) {
      const asked: string[] = [];
      const registration = (userId: string) => {
        asked.push(userId);
        return returning === "sync" ? SALT : Promise.resolve(SALT);
      };
      const options = await enrollmentOptions(world(), { registration });
      expect({ returning, asked, extensions: options.extensions }).toEqual({
        returning,
        asked: [USER_ID],
        extensions: { prf: { eval: { first: SALT_B64URL } } },
      });
    }
  });

  it("asks for no extension at enrollment when `registration` returns null", async () => {
    const options = await enrollmentOptions(world(), { registration: () => null });
    expect(Object.hasOwn(options, "extensions")).toBe(false);
  });

  it("hands `stepUp` the allow-list ids in order, and keys each salt by its credential id", async () => {
    const scene = world([userRow()], [credentialRow("cred-b"), credentialRow("cred-a")]);
    const seen: Array<{ userId: string; ids: readonly string[] }> = [];
    const options = await challengeOptions(scene, {
      stepUp: (userId, ids) => {
        seen.push({ userId, ids: [...ids] });
        return new Map([
          ["cred-a", OTHER_SALT],
          ["cred-b", SALT],
        ]);
      },
    });
    expect(seen).toEqual([{ userId: USER_ID, ids: ["cred-b", "cred-a"] }]);
    expect(options.extensions).toEqual({ prf: { evalByCredential: { "cred-b": { first: SALT_B64URL }, "cred-a": { first: OTHER_SALT_B64URL } } } });
  });

  it("drops a salt keyed by a credential the allow-list does not name, since the browser refuses one", async () => {
    const scene = world([userRow()], [credentialRow("cred-a")]);
    const options = await challengeOptions(
      scene,
      stepUpWith(
        new Map([
          ["cred-a", SALT],
          ["cred-elsewhere", OTHER_SALT],
        ]),
      ),
    );
    expect(options.extensions).toEqual({ prf: { evalByCredential: { "cred-a": { first: SALT_B64URL } } } });
  });

  it("asks for no extension when `stepUp` salts only unlisted credentials, or none at all", async () => {
    for (const salts of [new Map([["cred-elsewhere", SALT]]), new Map<string, Uint8Array<ArrayBuffer>>()]) {
      const scene = world([userRow()], [credentialRow("cred-a")]);
      const options = await challengeOptions(scene, stepUpWith(salts));
      expect(`${salts.size}: ${Object.hasOwn(options, "extensions")}`).toBe(`${salts.size}: false`);
    }
  });

  it("never asks `stepUp` for a user with no credentials, and asks for no extension, since an empty allow-list refuses one", async () => {
    let called = false;
    const options = await challengeOptions(world(), {
      stepUp: () => {
        called = true;
        return new Map([["cred-a", SALT]]);
      },
    });
    expect(called).toBe(false);
    expect(Object.hasOwn(options, "extensions")).toBe(false);
  });

  it("throws naming `prf.registration` for an empty salt or a non-Uint8Array, before any challenge is stored", async () => {
    const cases = [
      { salt: new Uint8Array(0), returned: "an empty salt" },
      { salt: "secret-salt-value" as unknown as Uint8Array<ArrayBuffer>, returned: "a value that is not a Uint8Array" },
    ];
    for (const { salt, returned } of cases) {
      const scene = world();
      await expect(
        build(scene, { registration: () => salt as Uint8Array<ArrayBuffer> }).beginEnrollment(USER_ID, AT, fakeFactorCaller()),
      ).rejects.toThrow(`createPasskeyFactor: prf.registration returned ${returned} — a PRF salt is a non-empty Uint8Array.`);
      expect(scene.challenges.entries.size).toBe(0);
    }
  });

  it("throws naming `prf.stepUp` for an empty salt or a non-Uint8Array keyed by a listed credential", async () => {
    const cases = [
      { salt: new Uint8Array(0), returned: "an empty salt" },
      { salt: [1, 2, 3] as unknown as Uint8Array<ArrayBuffer>, returned: "a value that is not a Uint8Array" },
    ];
    for (const { salt, returned } of cases) {
      const scene = world([userRow()], [credentialRow("cred-a")]);
      await expect(
        build(scene, stepUpWith(new Map([["cred-a", salt as Uint8Array<ArrayBuffer>]]))).createChallenge(USER_ID, AT, fakeFactorCaller()),
      ).rejects.toThrow(`createPasskeyFactor: prf.stepUp returned ${returned} — a PRF salt is a non-empty Uint8Array.`);
    }
  });

  it("still enrolls and verifies a step-up end to end with both salts configured", async () => {
    const scene = world();
    const prf: PasskeyPrfSalts = { registration: () => SALT, stepUp: (_userId, ids) => new Map(ids.map((id) => [id, OTHER_SALT])) };
    const begun = await build(scene, prf).beginEnrollment(USER_ID, AT, fakeFactorCaller());
    expect(begun.ok).toBe(true);
    const registration = await fakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: CREDENTIAL_ID,
    });
    expect((await build(scene, prf).completeEnrollment(USER_ID, JSON.stringify({ credential: registration }), AT, fakeFactorCaller())).ok).toBe(
      true,
    );

    const credentialId = base64urlEncode(CREDENTIAL_ID);
    const challenge = await build(scene, prf).createChallenge(USER_ID, AT, fakeFactorCaller());
    expect(challenge.ok && (challenge.data.options as Record<string, unknown>).extensions).toEqual({
      prf: { evalByCredential: { [credentialId]: { first: OTHER_SALT_B64URL } } },
    });
    const assertion = await fakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene, prf).verifyChallenge(USER_ID, JSON.stringify(assertion), AT, fakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "passkey", userId: USER_ID, verifiedAt: AT },
    });
  });
});

describe("createPasskeyFactor — the event one enrollment records", () => {
  it("records one `factor-added` for an enrollment that also confirms a leftover unconfirmed factor row", async () => {
    // Real credential and factor stores over a fake D1 that answers `changes()` from the write before it, as SQLite does.
    const leftover = {
      id: convertUuidToBytes(generateUuidv7()),
      user_id: convertUuidToBytes(USER_ID),
      kind: "passkey",
      secret: null,
      last_counter: null,
      last_verified_at: null,
      failed_attempts: 0,
      confirmed_at: null,
      created_at: 1,
      updated_at: 1,
    };
    let changed = 0;
    const recorded: unknown[] = [];
    const db = createFakeD1((sql) => (sql.startsWith("SELECT * FROM auth_factors") ? [leftover] : []), {
      rowsWritten: (sql, params) => {
        const flat = sql.replace(/\s+/g, " ");
        if (!flat.startsWith("INSERT INTO auth_security_events")) return (changed = 1);
        const guarded = flat.includes("changes() > 0");
        const excluded = flat.includes("!= ?") && params.at(-1) === leftover.kind;
        if (guarded && (changed === 0 || excluded)) return 0;
        recorded.push(params[2]);
        return 1;
      },
    });
    const client = createD1Client(db, { logger: nullLogger });
    const scene = world();
    const factor = createPasskeyFactor({
      rpId: RP_ID,
      rpName: "Forge Demo",
      origin: ORIGIN,
      sessionId: SESSION_ID,
      users: scene.users.store,
      factors: createFactorStore(client),
      credentials: createCredentialStore(client),
      challenges: scene.challenges.store,
      subject: () => ({ name: "person@example.com", displayName: "A Person" }),
    });
    const begun = await factor.beginEnrollment(USER_ID, AT, fakeFactorCaller());
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    const credential = await fakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: CREDENTIAL_ID,
    });
    const completed = await factor.completeEnrollment(USER_ID, JSON.stringify({ credential }), AT, fakeFactorCaller());
    expect({ completed: completed.ok && completed.data.confirmedAt, recorded }).toEqual({ completed: AT, recorded: ["factor-added"] });
  });
});
