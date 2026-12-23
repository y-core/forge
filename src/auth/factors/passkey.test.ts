import { beforeAll, describe, expect, it } from "bun:test";

import { base64urlEncode } from "../../crypto/primitives/base64";
import { err, ok } from "../../result/result";
import type { Result } from "../../result/types";
import { generateUuidv7 } from "../../storage/db/uuid";
import { AUTH_PASSKEY_TTL_MAX_SECONDS, AUTH_KV_MIN_TTL_SECONDS, AUTH_PASSKEY_TTL_SECONDS, AUTH_TOTP_MAX_ATTEMPTS } from "../config";
import { AuthStoreError } from "../errors";
import { PASSKEY_FLAG, createPasskeyKeyPair, createFakePasskeyAssertion, createFakePasskeyRegistration } from "../passkey/passkey.fixture";
import type { PasskeyKeyPair } from "../passkey/passkey.fixture";
import { createCredentialStore } from "../stores/credentials";
import { createFactorStore } from "../stores/factors";
import { openAuthSqlite } from "../stores/schema.fixture";
import type { AuthCredential, AuthCredentialInput, AuthFactor, AuthUser, CredentialStore, FactorStore, UserStore } from "../types";
import { createFakeChallengeStore, createFakeFactorCaller } from "./factors.fixture";
import { createPasskeyFactor } from "./passkey";
import type { PasskeyFactorOptions, PasskeyPrfSalts } from "./types";

const RP_ID = "example.com";
const ORIGIN = "https://example.com";
const SESSION_ID = "session-1";
const fixedUserId = generateUuidv7();
const fixedCredentialId = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2]) as Uint8Array<ArrayBuffer>;
const fixedHandle = new Uint8Array(64).fill(0x33) as Uint8Array<ArrayBuffer>;
const AT = 1_700_000_000_000;

let ES256: PasskeyKeyPair;

beforeAll(async () => {
  ES256 = await createPasskeyKeyPair(-7);
});

function factorRow(userId: string, at: number): AuthFactor {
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

function createFakeCredentials(factors: AuthFactor[], seed: readonly AuthCredential[] = []) {
  const rows = [...seed];
  const origins: (Uint8Array | null)[] = [];
  const store: CredentialStore = {
    listByUser: (userId) => Promise.resolve(ok(rows.filter((row) => row.userId === userId))),
    findByCredentialId: (credentialId) => Promise.resolve(ok(rows.find((row) => row.credentialId === credentialId) ?? null)),
    create: (input: AuthCredentialInput, at, origin) => {
      origins.push(origin.sessionTokenHash);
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
      const held = factors.find((factor) => factor.userId === input.userId && factor.kind === "passkey");
      const factor = held ?? factorRow(input.userId, at);
      if (held === undefined) factors.push(factor);
      return Promise.resolve(ok({ status: "created" as const, credential: row, factor }));
    },
    recordUse: () => Promise.resolve(ok({ used: true, guesses: null })),
    relabel: () => Promise.resolve(ok(true)),
    removeForUser: () => Promise.resolve(ok("changed" as const)),
  };
  return { store, rows, origins };
}

function createFakeFactors() {
  const rows: AuthFactor[] = [];
  const store: FactorStore = {
    listByUser: (userId) => Promise.resolve(ok(rows.filter((row) => row.userId === userId))),
    find: (userId, kind) => Promise.resolve(ok(rows.find((row) => row.userId === userId && row.kind === kind) ?? null)),
    listConfirmedKinds: (userId, kinds) =>
      Promise.resolve(
        ok(rows.filter((row) => row.userId === userId && kinds.includes(row.kind) && row.confirmedAt !== null).map((row) => row.kind)),
      ),
    enroll: () => Promise.reject(new Error("not used")),
    confirm: () => Promise.reject(new Error("not used")),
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
    id: fixedUserId,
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

function createFakeUsers(seed: readonly AuthUser[]) {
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
  challenges: ReturnType<typeof createFakeChallengeStore>;
  credentials: ReturnType<typeof createFakeCredentials>;
  factors: ReturnType<typeof createFakeFactors>;
  users: ReturnType<typeof createFakeUsers>;
}

function world(users: readonly AuthUser[] = [userRow()], credentials: readonly AuthCredential[] = []): World {
  const factors = createFakeFactors();
  return {
    challenges: createFakeChallengeStore(),
    credentials: createFakeCredentials(factors.rows, credentials),
    factors,
    users: createFakeUsers(users),
  };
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
    challenges: scene.challenges,
    subject: () => ({ name: "person@example.com", displayName: "A Person" }),
    ...(prf === undefined ? {} : { prf }),
  };
  return createPasskeyFactor(options);
}

function issuedChallenge(scene: World, ceremony: "register" | "authenticate"): string {
  const held = scene.challenges.held.get(`passkey:${ceremony}:${SESSION_ID}`);
  if (!held) throw new Error(`no ${ceremony} challenge was stored`);
  return held.challenge;
}

async function enroll(scene: World, nickname?: string): Promise<string> {
  const completed = await offer(scene, nickname);
  if (!completed.ok) throw new Error(`completion refused: ${completed.error}`);
  return base64urlEncode(fixedCredentialId);
}

async function offer(scene: World, nickname?: string) {
  const begun = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
  if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
  const credential = await createFakePasskeyRegistration({
    key: ES256,
    rpId: RP_ID,
    origin: ORIGIN,
    challenge: issuedChallenge(scene, "register"),
    credentialId: fixedCredentialId,
  });
  return build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential, nickname }), AT, createFakeFactorCaller());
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
    const enrollment = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    const request = await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    const registration = enrollment.ok ? (enrollment.data.options as { authenticatorSelection: { userVerification: string } }) : undefined;
    const assertion = request.ok ? (request.data.options as { userVerification: string }) : undefined;
    expect(`${registration?.authenticatorSelection.userVerification} ${assertion?.userVerification}`).toBe("required required");
  });

  it("names `userVerification` in the ceremony it builds rather than inheriting whatever the default is", async () => {
    const scene = world();
    const enrollment = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    const request = await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    const registration = enrollment.ok ? (enrollment.data.options as { authenticatorSelection: Record<string, unknown> }) : undefined;
    const assertion = request.ok ? (request.data.options as Record<string, unknown>) : undefined;
    expect(Object.hasOwn(registration?.authenticatorSelection ?? {}, "userVerification")).toBe(true);
    expect(Object.hasOwn(assertion ?? {}, "userVerification")).toBe(true);
  });
});

describe("createPasskeyFactor — enrollment", () => {
  it("mints a 64-byte user handle on the first enrollment and reuses it on the next", async () => {
    const scene = world();
    await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect(scene.users.minted).toHaveLength(1);
    expect(scene.users.minted[0]?.byteLength).toBe(64);
    const handle = scene.users.rows[0]?.webauthnId;

    await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect(scene.users.minted).toHaveLength(1);
    expect(scene.users.rows[0]?.webauthnId).toBe(handle as Uint8Array<ArrayBuffer>);
  });

  it("offers the handle the account already carries, base64url, as the ceremony's user id", async () => {
    const scene = world([userRow({ webauthnId: fixedHandle })]);
    const begun = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect(begun.ok && (begun.data.options as { user: { id: string } }).user.id).toBe(base64urlEncode(fixedHandle));
    expect(scene.users.minted).toHaveLength(0);
  });

  it("refuses an enrollment for a user the store does not hold", async () => {
    expect(await build(world([])).beginEnrollment(fixedUserId, AT, createFakeFactorCaller())).toEqual({ ok: false, error: "unrecognized" });
  });

  it("hands the credential store the acting session's hash, which the event the registration records names", async () => {
    const keep = new Uint8Array(32).fill(5);
    const scene = world();
    const begun = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    const credential = await createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: fixedCredentialId,
    });
    await build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential }), AT, createFakeFactorCaller("browser-a", keep));
    expect(scene.credentials.origins).toEqual([keep]);
  });

  it("writes the credential and a confirmed factor row, because the ceremony is the confirmation", async () => {
    const scene = world();
    await enroll(scene);
    expect(scene.credentials.rows.map((row) => row.credentialId)).toEqual([base64urlEncode(fixedCredentialId)]);
    expect(scene.factors.rows.map((row) => `${row.kind}:${row.confirmedAt}`)).toEqual([`passkey:${AT}`]);
  });

  it("keeps exactly one factor row when a second credential is enrolled", async () => {
    const scene = world();
    await enroll(scene);
    const begun = await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect(begun.ok).toBe(true);
    const second = await createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: new Uint8Array([1, 1, 1, 1]) as Uint8Array<ArrayBuffer>,
    });
    expect((await build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential: second }), AT + 1, createFakeFactorCaller())).ok).toBe(
      true,
    );
    expect(scene.factors.rows).toHaveLength(1);
    expect(scene.credentials.rows).toHaveLength(2);
  });

  it("reports a spent challenge as `expired` and unparseable JSON as `unrecognized`", async () => {
    const scene = world();
    const credential = await createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: "c",
      credentialId: fixedCredentialId,
    });
    expect(await build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential }), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "expired",
    });
    expect(await build(scene).completeEnrollment(fixedUserId, "not json", AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
    expect(
      await build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential: { id: "x", response: {} } }), AT, createFakeFactorCaller()),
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
    const challenge = await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    expect(challenge.ok && challenge.data.kind).toBe("passkey");

    const assertion = await createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "passkey", userId: fixedUserId, verifiedAt: AT },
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
      await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
      const assertion = await createFakePasskeyAssertion({
        key: ES256,
        rpId: RP_ID,
        origin: ORIGIN,
        challenge: issuedChallenge(scene, "authenticate"),
        credentialId,
        signCount: 1,
      });
      const verified = await build(scene).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, createFakeFactorCaller("browser-a", keep));
      answers.push({ verified, uses });
    }
    expect(answers).toEqual([
      {
        verified: { ok: true, data: { kind: "passkey", userId: fixedUserId, verifiedAt: AT, guessed: { factorKind: "totp-app", guesses: 6 } } },
        uses: [[AUTH_TOTP_MAX_ATTEMPTS, { sessionTokenHash: keep }]],
      },
      {
        verified: { ok: true, data: { kind: "passkey", userId: fixedUserId, verifiedAt: AT } },
        uses: [[AUTH_TOTP_MAX_ATTEMPTS, { sessionTokenHash: keep }]],
      },
    ]);
  });

  it("refuses an assertion whose credential belongs to another user", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    const assertion = await createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(generateUuidv7(), JSON.stringify(assertion), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("refuses an assertion with no user-verified flag, because a step-up demands the gesture", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    const assertion = await createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      flags: PASSKEY_FLAG.up,
      signCount: 1,
    });
    expect(await build(scene).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "unrecognized",
    });
  });

  it("reports a spent challenge as `expired`", async () => {
    const scene = world();
    const credentialId = await enroll(scene);
    const assertion = await createFakePasskeyAssertion({ key: ES256, rpId: RP_ID, origin: ORIGIN, challenge: "c", credentialId, signCount: 1 });
    expect(await build(scene).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, createFakeFactorCaller())).toEqual({
      ok: false,
      error: "expired",
    });
  });
});

describe("createPasskeyFactor — what a browser may post", () => {
  const UNREADABLE: [string, (credential: Record<string, unknown>) => unknown][] = [
    ["that is null", () => null],
    ["that is text", () => "credential"],
    ["whose id is a number", (credential) => ({ ...credential, id: 7 })],
    ["with no response", ({ id }) => ({ id })],
    ["whose response is null", (credential) => ({ ...credential, response: null })],
    ["whose response is text", (credential) => ({ ...credential, response: "response" })],
  ];
  const withResponse = (field: string) => (credential: Record<string, unknown>) => ({
    ...credential,
    response: { ...(credential.response as object), [field]: 7 },
  });

  const registration = (scene: World) =>
    createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: fixedCredentialId,
    });
  const assertion = (scene: World, credentialId: string, userHandle?: string) =>
    createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
      ...(userHandle === undefined ? {} : { userHandle }),
    });

  it.each([
    ...UNREADABLE,
    ["whose clientDataJSON is a number", withResponse("clientDataJSON")] as const,
    ["whose attestationObject is a number", withResponse("attestationObject")] as const,
  ])("refuses a registration %s as `unrecognized`, storing nothing and leaving the ceremony open", async (_name, damage) => {
    const scene = world();
    await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    const credential = damage({ ...(await registration(scene)) });
    const outcome = await build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential }), AT, createFakeFactorCaller());
    expect({ outcome, stored: scene.credentials.rows, open: scene.challenges.held.size }).toEqual({
      outcome: { ok: false, error: "unrecognized" },
      stored: [],
      open: 1,
    });
  });

  it.each([
    ...UNREADABLE,
    ["whose clientDataJSON is a number", withResponse("clientDataJSON")] as const,
    ["whose authenticatorData is a number", withResponse("authenticatorData")] as const,
    ["whose signature is a number", withResponse("signature")] as const,
  ])("refuses an assertion %s as `unrecognized`, leaving the ceremony open", async (_name, damage) => {
    const scene = world();
    const credentialId = await enroll(scene);
    await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    const presented = JSON.stringify(damage({ ...(await assertion(scene, credentialId)) }));
    const outcome = await build(scene).verifyChallenge(fixedUserId, presented, AT, createFakeFactorCaller());
    expect({ outcome, open: scene.challenges.held.size }).toEqual({ outcome: { ok: false, error: "unrecognized" }, open: 1 });
  });

  it.each<[string, unknown, readonly string[]]>([
    ["keeps the names among", ["usb", 7, null, "nfc"], ["usb", "nfc"]],
    ["stores none for", "usb", []],
  ])("%s reported transports of %j", async (_name, transports, stored) => {
    const scene = world();
    await build(scene).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    const { id, response } = await registration(scene);
    const presented = JSON.stringify({ credential: { id, response: { ...response, transports } } });
    const outcome = await build(scene).completeEnrollment(fixedUserId, presented, AT, createFakeFactorCaller());
    expect([outcome.ok, scene.credentials.rows.map((row) => row.transports)]).toEqual([true, [stored]]);
  });

  it("accepts an assertion naming the credential's own account, refuses one naming another account, and ignores a handle that is not text", async () => {
    const strangerHandle = new Uint8Array(64).fill(0x44) as Uint8Array<ArrayBuffer>;
    const scene = world([userRow({ webauthnId: fixedHandle }), userRow({ id: generateUuidv7(), webauthnId: strangerHandle })]);
    const credentialId = await enroll(scene);
    const outcomes = [];
    for (const handle of [base64urlEncode(fixedHandle), base64urlEncode(strangerHandle), 7]) {
      await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
      const { id, response } = await assertion(scene, credentialId);
      const presented = JSON.stringify({ id, response: { ...response, userHandle: handle } });
      const outcome = await build(scene).verifyChallenge(fixedUserId, presented, AT, createFakeFactorCaller());
      outcomes.push(outcome.ok ? "accepted" : outcome.error);
    }
    expect(outcomes).toEqual(["accepted", "unrecognized", "accepted"]);
  });
});

describe("createPasskeyFactor — listing and store failures", () => {
  it("lists the one factor row this kind owns", async () => {
    const scene = world();
    expect(await build(scene).listEnrollments(fixedUserId)).toEqual({ ok: true, data: [] });
    await enroll(scene);
    const listed = await build(scene).listEnrollments(fixedUserId);
    expect(listed.ok && listed.data.map((row) => row.kind)).toEqual(["passkey"]);
  });

  it("reports a session that ended before the write as `expired`, and answers no factor", async () => {
    const scene = world();
    scene.credentials.store.create = () => Promise.resolve(ok({ status: "session-ended" }));
    expect(await offer(scene)).toEqual({ ok: false, error: "expired" });
  });

  it("reports a credential id already registered as `already-enrolled`", async () => {
    const scene = world();
    scene.credentials.store.create = () =>
      Promise.resolve(err(new AuthStoreError("conflict", "credentials.create", { constraint: "auth_credentials.credential_id" })));
    expect(await offer(scene)).toEqual({ ok: false, error: "already-enrolled" });
  });
});

describe("createPasskeyFactor — a store that cannot answer", () => {
  const down = () => Promise.resolve(err(new AuthStoreError("unavailable", "store")));
  const caller = createFakeFactorCaller();

  const begin = (scene: World) => build(scene).beginEnrollment(fixedUserId, AT, caller);
  const challenge = (scene: World) => build(scene).createChallenge(fixedUserId, AT, caller);

  async function complete(scene: World, fail: () => void) {
    if (!(await begin(scene)).ok) throw new Error("enrollment refused");
    const credential = await createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: fixedCredentialId,
    });
    fail();
    return build(scene).completeEnrollment(fixedUserId, JSON.stringify({ credential }), AT, caller);
  }

  async function stepUp(scene: World, fail: () => void) {
    const credentialId = await enroll(scene);
    if (!(await challenge(scene)).ok) throw new Error("challenge refused");
    const assertion = await createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    fail();
    return build(scene).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, caller);
  }

  type Broken = (scene: World) => void;
  const listCredentials: Broken = (scene) => (scene.credentials.store.listByUser = down);
  const findCredential: Broken = (scene) => (scene.credentials.store.findByCredentialId = down);
  const create: Broken = (scene) => (scene.credentials.store.create = down);
  const recordUse: Broken = (scene) => (scene.credentials.store.recordUse = down);
  const put: Broken = (scene) => (scene.challenges.put = down);
  const take: Broken = (scene) => (scene.challenges.take = down);
  const findUser: Broken = (scene) => (scene.users.store.findById = down);
  const mint: Broken = (scene) => (scene.users.store.setWebAuthnIdIfAbsent = down);

  const CALLS: { step: string; call: string; fail: Broken; run: (scene: World, fail: () => void) => Promise<Result<unknown, unknown>> }[] = [
    { step: "beginEnrollment", call: "users.findById", fail: findUser, run: (scene, fail) => (fail(), begin(scene)) },
    { step: "beginEnrollment", call: "users.setWebAuthnIdIfAbsent", fail: mint, run: (scene, fail) => (fail(), begin(scene)) },
    { step: "beginEnrollment", call: "credentials.listByUser", fail: listCredentials, run: (scene, fail) => (fail(), begin(scene)) },
    { step: "beginEnrollment", call: "challenges.put", fail: put, run: (scene, fail) => (fail(), begin(scene)) },
    { step: "completeEnrollment", call: "challenges.take", fail: take, run: complete },
    { step: "completeEnrollment", call: "credentials.create", fail: create, run: complete },
    { step: "createChallenge", call: "credentials.listByUser", fail: listCredentials, run: (scene, fail) => (fail(), challenge(scene)) },
    { step: "createChallenge", call: "challenges.put", fail: put, run: (scene, fail) => (fail(), challenge(scene)) },
    { step: "verifyChallenge", call: "challenges.take", fail: take, run: stepUp },
    { step: "verifyChallenge", call: "credentials.findByCredentialId", fail: findCredential, run: stepUp },
    { step: "verifyChallenge", call: "users.findById", fail: findUser, run: stepUp },
    { step: "verifyChallenge", call: "credentials.recordUse", fail: recordUse, run: stepUp },
  ];

  for (const { step, call, fail, run } of CALLS) {
    it(`answers \`unavailable\` from ${step} when ${call} fails`, async () => {
      const scene = world();
      expect(await run(scene, () => fail(scene))).toEqual({ ok: false, error: "unavailable" });
    });
  }

  it("answers the store's error from listEnrollments, never an empty list", async () => {
    const scene = world();
    scene.factors.store.find = down;
    expect(await build(scene).listEnrollments(fixedUserId)).toEqual({ ok: false, error: new AuthStoreError("unavailable", "store") });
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
        challenges: scene.challenges,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        ...(ttlSeconds === undefined ? {} : { ttlSeconds }),
      });
  }

  it("refuses a lifetime below the floor, naming the factory and not a ceremony builder", () => {
    expect(factory(1)).toThrow(
      `createPasskeyFactor: ttlSeconds is 1, below the ${AUTH_KV_MIN_TTL_SECONDS}-second floor — less time than an authenticator prompt takes to answer, so a slow one would lose the race.`,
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
    expect(factory(AUTH_KV_MIN_TTL_SECONDS)).not.toThrow();
    expect(factory(AUTH_PASSKEY_TTL_MAX_SECONDS)).not.toThrow();
  });

  it("spends the default on the browser timeout when no lifetime was configured", async () => {
    const scene = world();
    expect(factory()).not.toThrow();
    const begun = await build(scene).createChallenge(fixedUserId, AT, createFakeFactorCaller());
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
        challenges: scene.challenges,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        ttlSeconds: 1,
      });
    expect(wire).toThrow(Error);
    expect(scene.challenges.held.size).toBe(0);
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
        challenges: scene.challenges,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
        algorithms: [],
      });
    expect(wire).toThrow("createPasskeyFactor: `algorithms` is empty — name at least one COSE algorithm, or omit it for AUTH_SUPPORTED_ALGORITHMS");
    expect(scene.challenges.held.size).toBe(0);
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
      userId: fixedUserId,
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
    const begun = await build(scene, prf).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
    return begun.data.options as Record<string, unknown>;
  }

  async function challengeOptions(scene: World, prf?: PasskeyPrfSalts): Promise<Record<string, unknown>> {
    const challenge = await build(scene, prf).createChallenge(fixedUserId, AT, createFakeFactorCaller());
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
        asked: [fixedUserId],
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
    expect(seen).toEqual([{ userId: fixedUserId, ids: ["cred-b", "cred-a"] }]);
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
        build(scene, { registration: () => salt as Uint8Array<ArrayBuffer> }).beginEnrollment(fixedUserId, AT, createFakeFactorCaller()),
      ).rejects.toThrow(`createPasskeyFactor: prf.registration returned ${returned} — a PRF salt is a non-empty Uint8Array.`);
      expect(scene.challenges.held.size).toBe(0);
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
        build(scene, stepUpWith(new Map([["cred-a", salt as Uint8Array<ArrayBuffer>]]))).createChallenge(fixedUserId, AT, createFakeFactorCaller()),
      ).rejects.toThrow(`createPasskeyFactor: prf.stepUp returned ${returned} — a PRF salt is a non-empty Uint8Array.`);
    }
  });

  it("still enrolls and verifies a step-up end to end with both salts configured", async () => {
    const scene = world();
    const prf: PasskeyPrfSalts = { registration: () => SALT, stepUp: (_userId, ids) => new Map(ids.map((id) => [id, OTHER_SALT])) };
    const begun = await build(scene, prf).beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
    expect(begun.ok).toBe(true);
    const registration = await createFakePasskeyRegistration({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "register"),
      credentialId: fixedCredentialId,
    });
    expect(
      (await build(scene, prf).completeEnrollment(fixedUserId, JSON.stringify({ credential: registration }), AT, createFakeFactorCaller())).ok,
    ).toBe(true);

    const credentialId = base64urlEncode(fixedCredentialId);
    const challenge = await build(scene, prf).createChallenge(fixedUserId, AT, createFakeFactorCaller());
    expect(challenge.ok && (challenge.data.options as Record<string, unknown>).extensions).toEqual({
      prf: { evalByCredential: { [credentialId]: { first: OTHER_SALT_B64URL } } },
    });
    const assertion = await createFakePasskeyAssertion({
      key: ES256,
      rpId: RP_ID,
      origin: ORIGIN,
      challenge: issuedChallenge(scene, "authenticate"),
      credentialId,
      signCount: 1,
    });
    expect(await build(scene, prf).verifyChallenge(fixedUserId, JSON.stringify(assertion), AT, createFakeFactorCaller())).toEqual({
      ok: true,
      data: { kind: "passkey", userId: fixedUserId, verifiedAt: AT },
    });
  });
});

describe("createPasskeyFactor — an enrollment that fails halfway, over SQLite", () => {
  it("leaves no credential behind a failed factor write, and enrolls the same authenticator at a second ceremony", async () => {
    const sqlite = await openAuthSqlite();
    try {
      await sqlite.signUp(fixedUserId);
      const scene = world();
      const factor = createPasskeyFactor({
        rpId: RP_ID,
        rpName: "Forge Demo",
        origin: ORIGIN,
        sessionId: SESSION_ID,
        users: scene.users.store,
        factors: createFactorStore(sqlite.client),
        credentials: createCredentialStore(sqlite.client),
        challenges: scene.challenges,
        subject: () => ({ name: "person@example.com", displayName: "A Person" }),
      });
      const ceremony = async () => {
        const begun = await factor.beginEnrollment(fixedUserId, AT, createFakeFactorCaller());
        if (!begun.ok) throw new Error(`enrollment refused: ${begun.error}`);
        const credential = await createFakePasskeyRegistration({
          key: ES256,
          rpId: RP_ID,
          origin: ORIGIN,
          challenge: issuedChallenge(scene, "register"),
          credentialId: fixedCredentialId,
        });
        return factor.completeEnrollment(fixedUserId, JSON.stringify({ credential }), AT, createFakeFactorCaller());
      };
      const credentials = () => sqlite.d1.binding.prepare("SELECT COUNT(*) AS n FROM auth_credentials").first<number>("n");

      await sqlite.d1.binding
        .prepare("CREATE TRIGGER refuse_passkey BEFORE INSERT ON auth_factors BEGIN SELECT RAISE(ABORT, 'D1_ERROR: network'); END")
        .run();
      const failed = await ceremony();
      const left = await credentials();
      await sqlite.d1.binding.prepare("DROP TRIGGER refuse_passkey").run();
      const retried = await ceremony();

      expect({ failed, left, retried: retried.ok && retried.data.confirmedAt, held: await credentials() }).toEqual({
        failed: { ok: false, error: "unavailable" },
        left: 0,
        retried: AT,
        held: 1,
      });
    } finally {
      await sqlite.dispose();
    }
  });
});
