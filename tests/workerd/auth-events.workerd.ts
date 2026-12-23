import { expect, test } from "@playwright/test";

import { createTotpAppFactor } from "../../src/auth/factors/totp-app";
import { importAuthKeyRing } from "../../src/auth/keys/ring";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { createChallengeStore } from "../../src/auth/stores/challenges";
import { createCredentialStore } from "../../src/auth/stores/credentials";
import { purgeAuthEphemera } from "../../src/auth/stores/ephemera";
import { createSecurityEventStore } from "../../src/auth/stores/events";
import { createFactorStore, purgeStaleTotpSecrets } from "../../src/auth/stores/factors";
import { createRecoveryCodeStore } from "../../src/auth/stores/recovery-codes";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createUserStore } from "../../src/auth/stores/users";
import type { AuthFactorKind, AuthSecurityEventType, AuthUserPage } from "../../src/auth/types";
import type { KeyRing } from "../../src/crypto/keyring/types";
import { base32Decode } from "../../src/crypto/primitives/base32";
import { hotpCode, totpCounter } from "../../src/crypto/primitives/hotp";
import { createD1Client } from "../../src/storage/db/client";
import { convertUuidToBytes, createUuidv7, generateUuidv7 } from "../../src/storage/db/uuid";
import type { TestD1 } from "../../src/testing/d1/types";
import { claimedEmailChange, insertSession, openAuthD1, securityEvents, sessionCount, signedUp, tokenHash } from "./auth-d1.fixture";

const AT = 2_000_000;
const ARRANGED_AT = AT - 1_000;
const SESSION = { signedInAt: ARRANGED_AT, expiresAt: AT + 1_000_000 };

let db: TestD1;
let stores: ReturnType<typeof storesOver>;

function storesOver(d1: TestD1) {
  const client = createD1Client(d1.binding);
  return {
    client,
    admin: createAdminUserStore(client),
    credentials: createCredentialStore(client),
    events: createSecurityEventStore(client),
    factors: createFactorStore(client),
    recovery: createRecoveryCodeStore(client),
    sessions: createAuthSessionStore(client),
    users: createUserStore(client),
  };
}

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  db = await openAuthD1();
  stores = storesOver(db);
});

test.afterAll(async () => {
  await db?.dispose();
});

test.beforeEach(() => db.reset());

function verifiedAccount(account: { isAdmin?: boolean } = {}): Promise<string> {
  return signedUp(db, ARRANGED_AT, { verifiedAt: ARRANGED_AT, ...account });
}

async function liveIds(userId: string): Promise<string[]> {
  const listed = await stores.sessions.listByUser(userId, AT);
  if (!listed.ok) throw listed.error;
  return listed.data.map((session) => session.id);
}

async function eventIds(userId: string, page?: AuthUserPage): Promise<string[]> {
  const listed = await stores.events.listByUser(userId, page);
  if (!listed.ok) throw listed.error;
  return listed.data.map((event) => event.id);
}

async function insertEvent(userId: string, id: string, at: number): Promise<void> {
  await db.binding
    .prepare("INSERT INTO auth_security_events (id, user_id, type, at) VALUES (?, ?, ?, ?)")
    .bind(convertUuidToBytes(id), convertUuidToBytes(userId), "signed-in", at)
    .run();
}

function setColumn(userId: string, column: "is_admin" | "deactivated_at", value: number): Promise<unknown> {
  return db.binding.prepare(`UPDATE auth_users SET ${column} = ? WHERE id = ?`).bind(value, convertUuidToBytes(userId)).run();
}

async function enrolled(userId: string, kind: AuthFactorKind, confirmedAt: number | null = null): Promise<string> {
  const factor = await stores.factors.enroll({ userId, kind, confirmedAt }, ARRANGED_AT);
  if (!factor.ok) throw factor.error;
  return factor.data.id;
}

async function passkey(userId: string): Promise<string> {
  const created = await stores.credentials.create(
    { userId, credentialId: `credential-${generateUuidv7()}`, publicKey: new Uint8Array(65), algorithm: -7, signCount: 0 },
    ARRANGED_AT,
    { sessionTokenHash: null },
  );
  if (!created.ok) throw created.error;
  if (created.data.status !== "created") throw new Error(created.data.status);
  return created.data.credential.id;
}

async function stagedCodes(userId: string): Promise<{ factorId: string; hashes: Uint8Array<ArrayBuffer>[] }> {
  const factorId = await enrolled(userId, "recovery-code");
  const hashes = [tokenHash(), tokenHash()];
  const staged = await stores.recovery.stage(userId, hashes, ARRANGED_AT);
  if (!staged.ok) throw staged.error;
  return { factorId, hashes };
}

async function committedCodes(userId: string): Promise<{ factorId: string; hashes: Uint8Array<ArrayBuffer>[] }> {
  const codes = await stagedCodes(userId);
  const committed = await stores.recovery.commit(userId, codes.factorId, codes.hashes[0] as Uint8Array<ArrayBuffer>, ARRANGED_AT, {
    sessionTokenHash: null,
  });
  if (!committed.ok) throw committed.error;
  return codes;
}

interface Scene {
  owner: string;
  actor: string;
  sessionTokenHash: Uint8Array<ArrayBuffer>;
}

interface EventCase {
  title: string;
  prepare: (owner: string) => Promise<(scene: Scene) => Promise<unknown>>;
  outcome: unknown;
  event: { type: AuthSecurityEventType; factorKind: AuthFactorKind | null; session: "keep" | null; admin: "actor" | "owner" | null } | null;
  sessions?: "kept" | "all" | "none";
}

const cases: EventCase[] = [
  {
    title: "credentials.create records factor-added for a passkey and revokes the owner's other sessions",
    prepare: async () => async (scene) =>
      (
        await stores.credentials.create(
          { userId: scene.owner, credentialId: `credential-${generateUuidv7()}`, publicKey: new Uint8Array(65), algorithm: -7, signCount: 0 },
          AT,
          { sessionTokenHash: scene.sessionTokenHash },
        )
      ).ok,
    outcome: true,
    event: { type: "factor-added", factorKind: "passkey", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "credentials.removeForUser records factor-removed for a passkey and revokes the owner's other sessions",
    prepare: async (owner) => {
      const id = await passkey(owner);
      return (scene) => stores.credentials.removeForUser(id, scene.owner, AT, { sessionTokenHash: scene.sessionTokenHash }, []);
    },
    outcome: { ok: true, data: "changed" },
    event: { type: "factor-removed", factorKind: "passkey", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "factors.confirm records factor-added for the confirmed kind and revokes the owner's other sessions",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app");
      return (scene) => stores.factors.confirm({ id, userId: scene.owner, at: AT, origin: { sessionTokenHash: scene.sessionTokenHash } });
    },
    outcome: { ok: true, data: true },
    event: { type: "factor-added", factorKind: "totp-app", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "factors.confirm of a passkey row records nothing and revokes nothing, since its credential did both",
    prepare: async (owner) => {
      const id = await enrolled(owner, "passkey");
      return (scene) => stores.factors.confirm({ id, userId: scene.owner, at: AT, origin: { sessionTokenHash: scene.sessionTokenHash } });
    },
    outcome: { ok: true, data: true },
    event: null,
    sessions: "all",
  },
  {
    title: "factors.confirm of a factor already confirmed records nothing and revokes nothing",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app", ARRANGED_AT);
      return (scene) => stores.factors.confirm({ id, userId: scene.owner, at: AT, origin: { sessionTokenHash: scene.sessionTokenHash } });
    },
    outcome: { ok: true, data: false },
    event: null,
    sessions: "all",
  },
  {
    title: "factors.replaceSecret of a confirmed app records factor-replaced and revokes the owner's other sessions",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app", ARRANGED_AT);
      return (scene) =>
        stores.factors.replaceSecret({
          id,
          userId: scene.owner,
          secret: new Uint8Array([5]),
          counter: 77,
          at: AT,
          origin: { sessionTokenHash: scene.sessionTokenHash },
        });
    },
    outcome: { ok: true, data: true },
    event: { type: "factor-replaced", factorKind: "totp-app", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "factors.replaceSecret of an unconfirmed app records nothing and revokes nothing",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app");
      return (scene) =>
        stores.factors.replaceSecret({
          id,
          userId: scene.owner,
          secret: new Uint8Array([5]),
          counter: 77,
          at: AT,
          origin: { sessionTokenHash: scene.sessionTokenHash },
        });
    },
    outcome: { ok: true, data: false },
    event: null,
    sessions: "all",
  },
  {
    title: "factors.remove of a confirmed factor records factor-removed for its kind and revokes the owner's other sessions",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app", ARRANGED_AT);
      return (scene) => stores.factors.remove({ id, userId: scene.owner, at: AT, origin: { sessionTokenHash: scene.sessionTokenHash }, floor: [] });
    },
    outcome: { ok: true, data: "changed" },
    event: { type: "factor-removed", factorKind: "totp-app", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "factors.remove of an unconfirmed factor deletes it but records nothing and revokes nothing",
    prepare: async (owner) => {
      const id = await enrolled(owner, "totp-app");
      return (scene) => stores.factors.remove({ id, userId: scene.owner, at: AT, origin: { sessionTokenHash: scene.sessionTokenHash }, floor: [] });
    },
    outcome: { ok: true, data: "changed" },
    event: null,
    sessions: "all",
  },
  {
    title: "recoveryCodes.commit of a staged set records recovery-codes-issued and revokes the owner's other sessions",
    prepare: async (owner) => {
      const { factorId, hashes } = await stagedCodes(owner);
      return (scene) =>
        stores.recovery.commit(scene.owner, factorId, hashes[0] as Uint8Array<ArrayBuffer>, AT, { sessionTokenHash: scene.sessionTokenHash });
    },
    outcome: { ok: true, data: true },
    event: { type: "recovery-codes-issued", factorKind: "recovery-code", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "recoveryCodes.commit with nothing staged records nothing and revokes nothing",
    prepare: async (owner) => {
      const factorId = await enrolled(owner, "recovery-code");
      return (scene) => stores.recovery.commit(scene.owner, factorId, tokenHash(), AT, { sessionTokenHash: scene.sessionTokenHash });
    },
    outcome: { ok: true, data: false },
    event: null,
    sessions: "all",
  },
  {
    title: "recoveryCodes.consume of a live code records recovery-code-used and revokes the owner's other sessions",
    prepare: async (owner) => {
      const { factorId, hashes } = await committedCodes(owner);
      return (scene) =>
        stores.recovery.consume(scene.owner, factorId, hashes[0] as Uint8Array<ArrayBuffer>, AT, 5, { sessionTokenHash: scene.sessionTokenHash });
    },
    outcome: { ok: true, data: { consumed: true, guesses: null } },
    event: { type: "recovery-code-used", factorKind: "recovery-code", session: "keep", admin: null },
    sessions: "kept",
  },
  {
    title: "recoveryCodes.consume of a code the owner never held records nothing and revokes nothing",
    prepare: async (owner) => {
      const { factorId } = await committedCodes(owner);
      return (scene) => stores.recovery.consume(scene.owner, factorId, tokenHash(), AT, 5, { sessionTokenHash: scene.sessionTokenHash });
    },
    outcome: { ok: true, data: { consumed: false, guesses: null } },
    event: null,
    sessions: "all",
  },
  {
    title: "users.changeEmail records email-changed naming no session and revokes every session",
    prepare: async (owner) => {
      const held = await claimedEmailChange(db, owner, ARRANGED_AT);
      return (scene) => {
        const email = `${generateUuidv7()}@example.com`;
        return stores.users.changeEmail(scene.owner, email, email, AT, held);
      };
    },
    outcome: { ok: true, data: true },
    event: { type: "email-changed", factorKind: null, session: null, admin: null },
    sessions: "none",
  },
  {
    title: "adminUsers.claimFirstAdmin records admin-granted by the claimant",
    prepare: async () => async (scene) => {
      await setColumn(scene.actor, "is_admin", 0);
      return stores.admin.claimFirstAdmin(scene.owner, AT);
    },
    outcome: { ok: true, data: "changed" },
    event: { type: "admin-granted", factorKind: null, session: null, admin: "owner" },
    sessions: "all",
  },
  {
    title: "adminUsers.setAdmin granting records admin-granted by the acting administrator",
    prepare: async () => (scene) => stores.admin.setAdmin({ id: scene.owner, isAdmin: true, at: AT, adminId: scene.actor }),
    outcome: { ok: true, data: "changed" },
    event: { type: "admin-granted", factorKind: null, session: null, admin: "actor" },
    sessions: "all",
  },
  {
    title: "adminUsers.setAdmin revoking records admin-revoked by the acting administrator",
    prepare: async (owner) => {
      await setColumn(owner, "is_admin", 1);
      return (scene) => stores.admin.setAdmin({ id: scene.owner, isAdmin: false, at: AT, adminId: scene.actor });
    },
    outcome: { ok: true, data: "changed" },
    event: { type: "admin-revoked", factorKind: null, session: null, admin: "actor" },
    sessions: "all",
  },
  {
    title: "adminUsers.setAdmin granting an administrator records nothing",
    prepare: async (owner) => {
      await setColumn(owner, "is_admin", 1);
      return (scene) => stores.admin.setAdmin({ id: scene.owner, isAdmin: true, at: AT, adminId: scene.actor });
    },
    outcome: { ok: true, data: "unchanged" },
    event: null,
    sessions: "all",
  },
  {
    title: "adminUsers.setAdmin revoking from a non-administrator records nothing",
    prepare: async () => (scene) => stores.admin.setAdmin({ id: scene.owner, isAdmin: false, at: AT, adminId: scene.actor }),
    outcome: { ok: true, data: "unchanged" },
    event: null,
    sessions: "all",
  },
  {
    title: "adminUsers.setAdmin refusing to demote the last administrator records nothing",
    prepare: async (owner) => {
      await setColumn(owner, "is_admin", 1);
      return async (scene) => {
        await setColumn(scene.actor, "is_admin", 0);
        return stores.admin.setAdmin({ id: scene.owner, isAdmin: false, at: AT, adminId: scene.owner });
      };
    },
    outcome: { ok: true, data: "last-admin-demote" },
    event: null,
    sessions: "all",
  },
  {
    title: "adminUsers.setDeactivated(true) records account-deactivated by the acting administrator and revokes every session",
    prepare: async () => (scene) => stores.admin.setDeactivated({ id: scene.owner, deactivated: true, at: AT, adminId: scene.actor }),
    outcome: { ok: true, data: "changed" },
    event: { type: "account-deactivated", factorKind: null, session: null, admin: "actor" },
    sessions: "none",
  },
  {
    title: "adminUsers.setDeactivated(true) of a deactivated account records nothing",
    prepare: async (owner) => {
      await setColumn(owner, "deactivated_at", ARRANGED_AT);
      return (scene) => stores.admin.setDeactivated({ id: scene.owner, deactivated: true, at: AT, adminId: scene.actor });
    },
    outcome: { ok: true, data: "unchanged" },
    event: null,
  },
  {
    title: "adminUsers.setDeactivated(false) records account-reactivated by the acting administrator",
    prepare: async (owner) => {
      await setColumn(owner, "deactivated_at", ARRANGED_AT);
      return (scene) => stores.admin.setDeactivated({ id: scene.owner, deactivated: false, at: AT, adminId: scene.actor });
    },
    outcome: { ok: true, data: "changed" },
    event: { type: "account-reactivated", factorKind: null, session: null, admin: "actor" },
    sessions: "all",
  },
  {
    title: "adminUsers.setDeactivated(false) of an active account records nothing",
    prepare: async () => (scene) => stores.admin.setDeactivated({ id: scene.owner, deactivated: false, at: AT, adminId: scene.actor }),
    outcome: { ok: true, data: "unchanged" },
    event: null,
    sessions: "all",
  },
  {
    title: "adminUsers.resetFactors records factors-reset by the acting administrator and revokes every session",
    prepare: async () => (scene) => stores.admin.resetFactors({ id: scene.owner, at: AT, adminId: scene.actor }),
    outcome: { ok: true, data: "changed" },
    event: { type: "factors-reset", factorKind: null, session: null, admin: "actor" },
    sessions: "none",
  },
];

for (const { title, prepare, outcome, event, sessions } of cases) {
  test(title, async () => {
    const owner = await verifiedAccount();
    const bystander = await verifiedAccount();
    const actor = await verifiedAccount({ isAdmin: true });
    const act = await prepare(owner);
    const sessionTokenHash = tokenHash();
    const [keepId, firstId, secondId] = [generateUuidv7(), generateUuidv7(), generateUuidv7()];
    await insertSession(db, { tokenHash: sessionTokenHash, userId: owner, id: keepId, ...SESSION });
    await insertSession(db, { tokenHash: tokenHash(), userId: owner, id: firstId, ...SESSION });
    await insertSession(db, { tokenHash: tokenHash(), userId: owner, id: secondId, ...SESSION });
    await insertSession(db, { tokenHash: tokenHash(), userId: bystander, ...SESSION });
    const before = await securityEvents(db, owner);

    expect(await act({ owner, actor, sessionTokenHash })).toEqual(outcome);
    const admins = { actor, owner };
    const landed =
      event === null
        ? []
        : [
            {
              userId: owner,
              type: event.type,
              factorKind: event.factorKind,
              sessionId: event.session === null ? null : keepId,
              adminId: event.admin === null ? null : admins[event.admin],
              at: AT,
            },
          ];
    expect(await securityEvents(db, owner)).toEqual([...landed, ...before]);
    if (sessions !== undefined) {
      const survivors = { kept: [keepId], all: [keepId, firstId, secondId], none: [] }[sessions];
      expect((await liveIds(owner)).sort()).toEqual(survivors.sort());
    }
    expect(await sessionCount(db, bystander)).toBe(1);
  });
}

test("sessions.create records signed-in with the factor signed in with, naming the new session", async () => {
  const owner = await verifiedAccount();
  const created = await stores.sessions.create({ tokenHash: tokenHash(), userId: owner, signedInAt: AT, signedInWith: "passkey" }, null);
  expect(created.ok).toBe(true);
  const [sessionId] = await liveIds(owner);
  expect(await securityEvents(db, owner)).toEqual([{ userId: owner, type: "signed-in", factorKind: "passkey", sessionId, adminId: null, at: AT }]);
});

test.describe("claimFirstAdmin with a rotation", () => {
  test("on a deployment with no administrator grants, records admin-granted naming the session, and rotates it", async () => {
    const owner = await verifiedAccount();
    const replaces = tokenHash();
    const sessionId = generateUuidv7();
    await insertSession(db, { tokenHash: replaces, userId: owner, id: sessionId, ...SESSION });
    const rotated = tokenHash();
    expect(await stores.admin.claimFirstAdmin(owner, AT, { replaces, tokenHash: rotated })).toEqual({ ok: true, data: "changed" });
    expect(await securityEvents(db, owner)).toEqual([
      { userId: owner, type: "admin-granted", factorKind: null, sessionId, adminId: owner, at: AT },
    ]);
    expect(await stores.sessions.resolve(replaces, AT)).toEqual({ ok: true, data: null });
    const resolved = await stores.sessions.resolve(rotated, AT);
    expect(resolved.ok && [resolved.data?.session.id, resolved.data?.user.isAdmin]).toEqual([sessionId, true]);
  });

  test("once an administrator exists is refused, records nothing and leaves the claimant's session on its old token", async () => {
    const first = await verifiedAccount();
    expect(await stores.admin.claimFirstAdmin(first, AT)).toEqual({ ok: true, data: "changed" });
    const second = await verifiedAccount();
    const replaces = tokenHash();
    await insertSession(db, { tokenHash: replaces, userId: second, id: generateUuidv7(), ...SESSION });
    const rotated = tokenHash();
    expect(await stores.admin.claimFirstAdmin(second, AT, { replaces, tokenHash: rotated })).toEqual({ ok: true, data: "admin-exists" });
    expect(await securityEvents(db, second)).toEqual([]);
    expect(await stores.sessions.resolve(rotated, AT)).toEqual({ ok: true, data: null });
    const kept = await stores.sessions.resolve(replaces, AT);
    expect(kept.ok && [kept.data?.user.id, kept.data?.user.isAdmin]).toEqual([second, false]);
  });
});

test.describe("a mid-batch failure", () => {
  test("in a statement after the event rolls the event back with the mutation it records", async () => {
    const owner = await verifiedAccount();
    await insertSession(db, { tokenHash: tokenHash(), userId: owner, id: generateUuidv7(), ...SESSION });
    const held = await claimedEmailChange(db, owner, ARRANGED_AT);
    const before = await stores.users.findById(owner);
    await db.binding
      .prepare("CREATE TRIGGER auth_sessions_refuse_delete BEFORE DELETE ON auth_sessions BEGIN SELECT RAISE(ABORT, 'refused by the test'); END")
      .run();
    const email = `${generateUuidv7()}@example.com`;
    expect((await stores.users.changeEmail(owner, email, email, AT, held)).ok).toBe(false);
    expect(await stores.users.findById(owner)).toEqual(before);
    expect(await securityEvents(db, owner)).toEqual([]);
    expect(await sessionCount(db, owner)).toBe(1);
  });

  test("in the event insert itself rolls back the mutation it records", async () => {
    const owner = await verifiedAccount();
    const adminId = await verifiedAccount({ isAdmin: true });
    await db.binding
      .prepare(
        "CREATE TRIGGER auth_security_events_refuse BEFORE INSERT ON auth_security_events BEGIN SELECT RAISE(ABORT, 'refused by the test'); END",
      )
      .run();
    expect((await stores.admin.setAdmin({ id: owner, isAdmin: true, at: AT, adminId })).ok).toBe(false);
    const found = await stores.users.findById(owner);
    expect(found.ok && found.data?.isAdmin).toBe(false);
  });
});

test("auth_security_events holds exactly the seven columns the schema declares", async () => {
  expect(await db.rows("SELECT name FROM pragma_table_info('auth_security_events') ORDER BY cid")).toEqual(
    ["id", "user_id", "type", "factor_kind", "session_id", "admin_id", "at"].map((name) => ({ name })),
  );
});

test("the purge deletes an event at its lifetime's end and keeps one a millisecond younger", async () => {
  const securityEventTtlMs = 3_456_000_000;
  const purgeAt = 4_000_000_000;
  const owner = await verifiedAccount();
  // The purge reads an event's age from the instant its UUIDv7 id was minted, so each id is minted at its event's `at`.
  const [expired, young] = [
    createUuidv7({ now: () => purgeAt - securityEventTtlMs })(),
    createUuidv7({ now: () => purgeAt - securityEventTtlMs + 1 })(),
  ];
  await insertEvent(owner, expired, purgeAt - securityEventTtlMs);
  await insertEvent(owner, young, purgeAt - securityEventTtlMs + 1);
  expect((await purgeAuthEphemera(stores.client, purgeAt, { securityEventTtlMs })).ok).toBe(true);
  expect(await eventIds(owner)).toEqual([young]);
});

test("adminUsers.remove deletes the account's events and leaves another account's", async () => {
  const owner = await verifiedAccount();
  const other = await verifiedAccount();
  await insertEvent(owner, generateUuidv7(), AT);
  await insertEvent(owner, generateUuidv7(), AT);
  const kept = generateUuidv7();
  await insertEvent(other, kept, AT);
  expect(await stores.admin.remove({ id: owner, adminId: await verifiedAccount({ isAdmin: true }) })).toEqual({ ok: true, data: "changed" });
  expect(
    await db.binding.prepare("SELECT count(*) AS n FROM auth_security_events WHERE user_id = ?").bind(convertUuidToBytes(owner)).first(),
  ).toEqual({ n: 0 });
  expect(await eventIds(other)).toEqual([kept]);
});

async function recoveryCodeCount(userId: string): Promise<number> {
  const row = await db.binding
    .prepare("SELECT count(*) AS n FROM auth_recovery_codes WHERE user_id = ?")
    .bind(convertUuidToBytes(userId))
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function recoveryHeld(userId: string) {
  const kinds = await stores.factors.listConfirmedKinds(userId, ["passkey", "totp-app"]);
  const recoveryFactor = await stores.factors.find(userId, "recovery-code");
  return {
    kinds: kinds.ok ? [...kinds.data].sort() : kinds.error,
    recoveryFactor: recoveryFactor.ok ? recoveryFactor.data !== null : recoveryFactor.error,
    codes: await recoveryCodeCount(userId),
  };
}

test.describe("credentials.removeForUser on the passkey factor and the recovery codes", () => {
  async function afterRemovingOne(credentials: number, alsoTotp: boolean) {
    const owner = await verifiedAccount();
    await enrolled(owner, "passkey", ARRANGED_AT);
    if (alsoTotp) await enrolled(owner, "totp-app", ARRANGED_AT);
    const ids: string[] = [];
    for (let i = 0; i < credentials; i++) ids.push(await passkey(owner));
    await committedCodes(owner);
    expect(await stores.credentials.removeForUser(ids[0] as string, owner, AT, { sessionTokenHash: null }, [])).toEqual({
      ok: true,
      data: "changed",
    });
    return recoveryHeld(owner);
  }

  const removals = [
    {
      title: "removing the last passkey drops the passkey factor, the recovery-code factor and every recovery code",
      credentials: 1,
      alsoTotp: false,
      expected: { kinds: [], recoveryFactor: false, codes: 0 },
    },
    {
      title: "removing one passkey while another remains keeps the passkey factor and the recovery codes",
      credentials: 2,
      alsoTotp: false,
      expected: { kinds: ["passkey"], recoveryFactor: true, codes: 2 },
    },
    {
      title: "removing the last passkey beside a confirmed authenticator app drops the passkey factor and keeps the recovery codes",
      credentials: 1,
      alsoTotp: true,
      expected: { kinds: ["totp-app"], recoveryFactor: true, codes: 2 },
    },
  ];

  for (const { title, credentials, alsoTotp, expected } of removals) {
    test(title, async () => {
      expect(await afterRemovingOne(credentials, alsoTotp)).toEqual(expected);
    });
  }

  test("another user naming the holder's only passkey leaves the holder's passkey factor and recovery codes in place", async () => {
    const holder = await verifiedAccount();
    await enrolled(holder, "passkey", ARRANGED_AT);
    const credential = await passkey(holder);
    await committedCodes(holder);
    const intruder = await verifiedAccount();
    expect(await stores.credentials.removeForUser(credential, intruder, AT, { sessionTokenHash: null }, [])).toEqual({
      ok: true,
      data: "not-found",
    });
    const kinds = await stores.factors.listConfirmedKinds(holder, ["passkey", "totp-app"]);
    expect({ kinds: kinds.ok ? kinds.data : kinds.error, codes: await recoveryCodeCount(holder) }).toEqual({ kinds: ["passkey"], codes: 2 });
  });
});

test.describe("recoveryCodes.stage against D1's bound-parameter limit", () => {
  async function stagedRows(userId: string) {
    const listed = await db.binding
      .prepare("SELECT hex(code_hash) AS hash, staged, used_at, created_at FROM auth_recovery_codes WHERE user_id = ? ORDER BY hash")
      .bind(convertUuidToBytes(userId))
      .all<{ hash: string; staged: number; used_at: number | null; created_at: number }>();
    return listed.results;
  }

  const asRows = (hashes: Uint8Array<ArrayBuffer>[]) =>
    hashes
      .map((hash) => Array.from(hash, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(""))
      .sort()
      .map((hash) => ({ hash, staged: 1, used_at: null, created_at: AT }));

  test("stages 21 codes, more than one insert can bind, and reads every one back staged", async () => {
    const owner = await verifiedAccount();
    const hashes = Array.from({ length: 21 }, () => tokenHash());
    expect(await stores.recovery.stage(owner, hashes, AT)).toEqual({ ok: true, data: undefined });
    expect(await stagedRows(owner)).toEqual(asRows(hashes));
  });

  test("stages no codes, clearing the set staged before it and inserting nothing", async () => {
    const owner = await verifiedAccount();
    await stagedCodes(owner);
    expect(await stores.recovery.stage(owner, [], AT)).toEqual({ ok: true, data: undefined });
    expect(await stagedRows(owner)).toEqual([]);
  });
});

test("listByUser answers the account's events newest first, and a cursor pages past the ones already read", async () => {
  const owner = await verifiedAccount();
  const other = await verifiedAccount();
  const [oldest, middle, newest] = [generateUuidv7(), generateUuidv7(), generateUuidv7()];
  for (const id of [oldest, middle, newest]) await insertEvent(owner, id, AT);
  await insertEvent(other, generateUuidv7(), AT);
  expect(await eventIds(owner)).toEqual([newest, middle, oldest]);
  expect(await eventIds(owner, { after: newest })).toEqual([middle, oldest]);
  expect(await eventIds(owner, { after: middle, limit: 1 })).toEqual([oldest]);
});

test.describe("replacing an authenticator app's secret", () => {
  const ROOT_OLD = "2c83943e16eb5c3741d74260b4751de91afeab397689cfd139f7263b21aec037";
  const ROOT_NEW = "9d1f4b6a0c27e8531fa4d90b6e2c7148ab35f0d962741ec8530b9af62d418c75";
  const STEP = 30_000;
  const DAY = 86_400_000;
  const FLOOR = ["totp-app", "passkey"] as const;
  let ring: KeyRing;
  let rotated: KeyRing;

  test.beforeAll(async () => {
    ring = await importAuthKeyRing([ROOT_OLD]);
    rotated = await importAuthKeyRing([ROOT_NEW, ROOT_OLD]);
  });

  const factorOver = (keys: KeyRing = ring) =>
    createTotpAppFactor({ keys, factors: stores.factors, challenges: createChallengeStore(stores.client), issuer: "Forge", account: () => "a" });
  const codeAt = (secret: Uint8Array<ArrayBuffer>, at: number) => hotpCode(secret, totpCounter(Math.floor(at / 1000), { period: 30 }));
  const secretOf = (challenge: { options?: Readonly<Record<string, unknown>> }) => base32Decode((challenge.options as { secret: string }).secret);

  async function enrolledApp(owner: string, keys: KeyRing = ring, at = AT): Promise<Uint8Array<ArrayBuffer>> {
    const factor = factorOver(keys);
    const sessionTokenHash = tokenHash();
    await insertSession(db, { tokenHash: sessionTokenHash, userId: owner, id: generateUuidv7(), ...SESSION });
    const begun = await factor.beginEnrollment(owner, at, { binding: null, sessionTokenHash });
    if (!begun.ok) throw new Error(begun.error);
    const secret = secretOf(begun.data);
    const confirmed = await factor.completeEnrollment(owner, await codeAt(secret, at), at, { binding: null, sessionTokenHash });
    if (!confirmed.ok) throw new Error(confirmed.error);
    await db.binding.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").bind(sessionTokenHash).run();
    return secret;
  }

  async function replacement(
    owner: string,
    sessionTokenHash: Uint8Array<ArrayBuffer>,
    at: number,
    keys: KeyRing = ring,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const begun = await factorOver(keys).beginReplacement(owner, at, { binding: null, sessionTokenHash });
    if (!begun.ok) throw new Error(begun.error);
    return secretOf(begun.data);
  }

  const verifies = async (owner: string, secret: Uint8Array<ArrayBuffer>, at: number) =>
    (await factorOver().verifyChallenge(owner, await codeAt(secret, at), at, { binding: null, sessionTokenHash: null })).ok;

  test("a commit batch failing mid-way leaves the old secret, writes no event, keeps every session and keeps the pending one", async () => {
    const owner = await verifiedAccount();
    const live = await enrolledApp(owner);
    const sessionTokenHash = tokenHash();
    await insertSession(db, { tokenHash: sessionTokenHash, userId: owner, id: generateUuidv7(), ...SESSION });
    await insertSession(db, { tokenHash: tokenHash(), userId: owner, id: generateUuidv7(), ...SESSION });
    const next = await replacement(owner, sessionTokenHash, AT + STEP);
    const before = await securityEvents(db, owner);
    await db.binding
      .prepare("CREATE TRIGGER auth_sessions_refuse_delete BEFORE DELETE ON auth_sessions BEGIN SELECT RAISE(ABORT, 'refused by the test'); END")
      .run();
    const failed = await factorOver().completeReplacement(owner, await codeAt(next, AT + STEP), AT + STEP, { binding: null, sessionTokenHash });
    await db.binding.prepare("DROP TRIGGER auth_sessions_refuse_delete").run();

    expect({
      failed,
      events: await securityEvents(db, owner),
      sessions: await sessionCount(db, owner),
      old: await verifies(owner, live, AT + 2 * STEP),
    }).toEqual({ failed: { ok: false, error: "unavailable" }, events: before, sessions: 2, old: true });
    const retried = await factorOver().completeReplacement(owner, await codeAt(next, AT + 3 * STEP), AT + 3 * STEP, {
      binding: null,
      sessionTokenHash,
    });
    expect(retried.ok).toBe(true);
  });

  test("an abandoned replacement leaves the old secret verifying, and its pending secret lapses", async () => {
    const owner = await verifiedAccount();
    const live = await enrolledApp(owner);
    const sessionTokenHash = tokenHash();
    const beganAt = Date.now();
    const next = await replacement(owner, sessionTokenHash, AT + STEP);
    const pending = await db.rows<{ expires_at: number }>("SELECT expires_at FROM auth_challenges WHERE key LIKE '%totp-replace:%'");
    expect(await verifies(owner, live, AT + 2 * STEP)).toBe(true);
    expect(pending).toHaveLength(1);
    const expiresAt = pending[0]?.expires_at ?? 0;
    expect(expiresAt > beganAt && expiresAt <= Date.now() + 15 * 60_000).toBe(true);

    const lapsedAt = AT + STEP + 15 * 60_000;
    const lapsed = await factorOver().completeReplacement(owner, await codeAt(next, lapsedAt), lapsedAt, { binding: null, sessionTokenHash });
    expect(lapsed).toEqual({ ok: false, error: "expired" });
    expect(await verifies(owner, live, lapsedAt + STEP)).toBe(true);
  });

  async function raced<A, B>(replace: () => Promise<A>, remove: () => Promise<B>, replaceFirst: boolean): Promise<[A, B]> {
    if (replaceFirst) return Promise.all([replace(), remove()]);
    const [removed, replaced] = await Promise.all([remove(), replace()]);
    return [replaced, removed];
  }

  for (const replaceFirst of [true, false]) {
    test(`a replacement racing a removal at the minimum keeps the row with the new secret and one event (replace issued ${replaceFirst ? "first" : "second"})`, async () => {
      const owner = await verifiedAccount();
      const id = await enrolled(owner, "totp-app", ARRANGED_AT);
      const secret = new Uint8Array([5, 5, 5]);
      const [replaced, removed] = await raced(
        () => stores.factors.replaceSecret({ id, userId: owner, secret, counter: 77, at: AT, origin: { sessionTokenHash: null } }),
        () => stores.factors.remove({ id, userId: owner, at: AT, origin: { sessionTokenHash: null }, floor: FLOOR }),
        replaceFirst,
      );
      const row = await stores.factors.find(owner, "totp-app");
      expect({
        replaced,
        removed,
        secret: row.ok ? [...(row.data?.secret ?? [])] : null,
        events: (await securityEvents(db, owner)).map((event) => event.type),
      }).toEqual({
        replaced: { ok: true, data: true },
        removed: { ok: true, data: "second-factor-required" },
        secret: [5, 5, 5],
        events: ["factor-replaced"],
      });
    });

    test(`a replacement racing a removal under \`optional\` loses the row, and records its event only where it landed (replace issued ${replaceFirst ? "first" : "second"})`, async () => {
      const owner = await verifiedAccount();
      const id = await enrolled(owner, "totp-app", ARRANGED_AT);
      const [replaced, removed] = await raced(
        () =>
          stores.factors.replaceSecret({ id, userId: owner, secret: new Uint8Array([5]), counter: 77, at: AT, origin: { sessionTokenHash: null } }),
        () => stores.factors.remove({ id, userId: owner, at: AT, origin: { sessionTokenHash: null }, floor: [] }),
        replaceFirst,
      );
      const types = (await securityEvents(db, owner)).map((event) => event.type).sort();
      const landed = replaced.ok && replaced.data;
      expect({ removed, row: await stores.factors.find(owner, "totp-app"), types }).toEqual({
        removed: { ok: true, data: "changed" },
        row: { ok: true, data: null },
        types: landed ? ["factor-removed", "factor-replaced"] : ["factor-removed"],
      });
    });

    test(`a verification under the old frame racing a replacement never leaves the old secret (replace issued ${replaceFirst ? "first" : "second"})`, async () => {
      const owner = await verifiedAccount();
      const old = new Uint8Array([1, 1, 1]);
      const created = await stores.factors.enroll({ userId: owner, kind: "totp-app", secret: old, confirmedAt: ARRANGED_AT }, ARRANGED_AT);
      if (!created.ok) throw created.error;
      const fresh = new Uint8Array([2, 2, 2]);
      await raced(
        () =>
          stores.factors.replaceSecret({
            id: created.data.id,
            userId: owner,
            secret: fresh,
            counter: 70,
            at: AT,
            origin: { sessionTokenHash: null },
          }),
        () =>
          stores.factors.recordVerification({
            id: created.data.id,
            userId: owner,
            counter: 71,
            at: AT,
            frame: old,
            guesses: null,
            origin: { sessionTokenHash: null },
            resealed: new Uint8Array([3, 3, 3]),
          }),
        replaceFirst,
      );
      const row = await stores.factors.find(owner, "totp-app");
      expect(row.ok ? [...(row.data?.secret ?? [])] : null).toEqual([2, 2, 2]);
    });
  }

  test("a TOTP-only user the purge keeps on a retiring key leaves its kept count by replacing", async () => {
    const owner = await verifiedAccount();
    await enrolledApp(owner, ring, AT);
    const purge = (at: number) =>
      purgeStaleTotpSecrets(stores.client, at, { keys: rotated, idleForMs: DAY, factors: { offered: FLOOR, mandatory: ["totp-app"] } });
    const before = await purge(AT + 2 * DAY);

    const replacedAt = AT + 2 * DAY;
    const sessionTokenHash = tokenHash();
    await insertSession(db, { tokenHash: sessionTokenHash, userId: owner, id: generateUuidv7(), ...SESSION });
    const next = await replacement(owner, sessionTokenHash, replacedAt, rotated);
    const replaced = await factorOver(rotated).completeReplacement(owner, await codeAt(next, replacedAt), replacedAt, {
      binding: null,
      sessionTokenHash,
    });
    // Idle again by the second run, so only the key it is sealed under can be what spares it.
    const after = await purge(replacedAt + 2 * DAY);
    const row = await stores.factors.find(owner, "totp-app");
    expect({ before, replaced: replaced.ok, after, held: row.ok && row.data !== null }).toEqual({
      before: { ok: true, data: { purged: 0, kept: 1 } },
      replaced: true,
      after: { ok: true, data: { purged: 0, kept: 0 } },
      held: true,
    });
  });
});
