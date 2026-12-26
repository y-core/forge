// The unit specs run the back channel over in-memory stores; this one runs it over real D1, so the code store's
// single-use take, the child session's foreign keys and the deletion trigger are the database's, not a fake's.
import { expect, test } from "@playwright/test";

import { derivePkceChallenge, generatePkceVerifier } from "../../src/auth/clients/pkce";
import { generateClientSecret, hashClientSecret } from "../../src/auth/clients/secret";
import { AUTH_USER_TOMBSTONE_TTL_MS } from "../../src/auth/config";
import { createAuthBackChannelService } from "../../src/auth/issuer/binding/back-channel";
import type { AuthBackChannelCall, AuthBackChannelService } from "../../src/auth/issuer/binding/types";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { createAuthCodeStore } from "../../src/auth/issuer/stores/codes";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { importAuthKeyRing } from "../../src/auth/keys/ring";
import { purgeAuthEphemera } from "../../src/auth/stores/ephemera";
import { createAuthRequestServices } from "../../src/auth/web/services";
import type { AuthRequestServicesResolver } from "../../src/auth/web/types";
import { base64urlEncode } from "../../src/crypto/primitives/base64";
import { ok } from "../../src/result/result";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Client } from "../../src/storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../src/storage/db/uuid";
import type { TestD1 } from "../../src/testing/d1/types";
import { insertSession, openAuthD1, signedUp, tokenHash } from "./auth-d1.fixture";

const SIGNED_IN_AT = 1_000;
const BOUNDS = { absoluteLifetimeMs: 3_600_000, idleTimeoutMs: 600_000 };
const REDIRECT_URI = "https://notes.example.test/auth/callback";
const CALL: AuthBackChannelCall = { env: {}, waitUntil() {} };

let db: TestD1;
let client: D1Client;
let hostServices: AuthRequestServicesResolver;
let service: AuthBackChannelService;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  db = await openAuthD1({ issuer: true });
  client = createD1Client(db.binding);
  hostServices = createAuthRequestServices({
    auth: { ring: () => importAuthKeyRing(["d4536f2555836b0b1bdc536c56e6f7245a2e89dd20ff8df68ade3cf0e7f39a65"]) },
    db: () => client,
    notifier: () => ({ send: () => Promise.resolve(ok()) }),
    defer: () => () => {},
    confirmUrl: (_c, token) => `https://auth.example.test/confirm?t=${token}`,
    unlockUrl: (_c, token) => `https://auth.example.test/auth/unlock?token=${token}`,
    sessionOptions: BOUNDS,
  });
  service = createAuthBackChannelService({ db: () => client, services: hostServices, now: () => SIGNED_IN_AT + 1 });
});

test.afterAll(async () => {
  await db?.dispose();
});

test.beforeEach(() => db.reset());

interface Registered {
  readonly id: string;
  readonly secret: string;
}

async function registered(slug: string): Promise<Registered> {
  const secret = generateClientSecret();
  const created = await createAuthClientStore(client).create(
    {
      slug,
      name: slug,
      redirectUris: [REDIRECT_URI],
      postLogoutUris: [],
      secretHash: await hashClientSecret(secret),
      access: { policy: "invite" },
    },
    { at: SIGNED_IN_AT, adminId: null },
  );
  if (!created.ok) throw created.error;
  return { id: created.data.id, secret };
}

async function issued(clientId: string): Promise<{ userId: string; code: string; verifier: string }> {
  const userId = await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT });
  const sessionId = generateUuidv7();
  await insertSession(db, {
    tokenHash: tokenHash(),
    userId,
    signedInAt: SIGNED_IN_AT,
    expiresAt: SIGNED_IN_AT + BOUNDS.absoluteLifetimeMs,
    id: sessionId,
  });
  const granted = await createAuthClientGrantStore(client).put({ userId, clientId }, "member", { at: SIGNED_IN_AT, adminId: null });
  if (!granted.ok) throw granted.error;
  const verifier = generatePkceVerifier();
  const code = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const put = await createAuthCodeStore(client).put(code, {
    clientId,
    userId,
    sessionId,
    redirectUri: REDIRECT_URI,
    codeChallenge: await derivePkceChallenge(verifier),
  });
  if (!put.ok) throw put.error;
  return { userId, code, verifier };
}

function as(entry: Registered, secret = entry.secret): { clientId: string; clientSecret: string } {
  return { clientId: entry.id, clientSecret: secret };
}

async function childCount(): Promise<number> {
  const row = await db.binding.prepare("SELECT count(*) AS n FROM auth_client_sessions").first<{ n: number }>();
  return row?.n ?? -1;
}

test.describe("client authentication", () => {
  test("refuses a wrong secret with invalid_client and admits the previous one after a rotation", async () => {
    const notes = await registered("notes");
    const wrong = await service.deletions(as(notes, generateClientSecret()), CALL);
    const rotated = await createAuthClientStore(client).rotateSecret(notes.id, await hashClientSecret(generateClientSecret()), {
      at: SIGNED_IN_AT,
      adminId: null,
    });
    const previous = await service.deletions(as(notes), CALL);
    expect([wrong, rotated.ok, previous.ok]).toEqual([{ ok: false, error: "invalid_client" }, true, true]);
  });
});

test.describe("token", () => {
  test("redeems the code once, writing a child that then resolves for its client", async () => {
    const notes = await registered("notes");
    const { userId, code, verifier } = await issued(notes.id);
    const hash = tokenHash();
    const redemption = { ...as(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: hash };
    const first = await service.token(redemption, CALL);
    const second = await service.token({ ...redemption, tokenHash: tokenHash() }, CALL);
    const resolved = await service.resolve({ ...as(notes), tokenHash: hash }, CALL);
    expect([
      first.ok && first.data.user.id,
      first.ok && first.data.role,
      second,
      resolved.ok && resolved.data?.user.id,
      await childCount(),
    ]).toEqual([userId, "member", { ok: false, error: "invalid_grant" }, userId, 1]);
  });

  test("a wrong verifier fails and burns the code", async () => {
    const notes = await registered("notes");
    const { code, verifier } = await issued(notes.id);
    const redemption = { ...as(notes), code, codeVerifier: generatePkceVerifier(), redirectUri: REDIRECT_URI, tokenHash: tokenHash() };
    const wrong = await service.token(redemption, CALL);
    const retried = await service.token({ ...redemption, codeVerifier: verifier }, CALL);
    expect([wrong, retried, await childCount()]).toEqual([{ ok: false, error: "invalid_grant" }, { ok: false, error: "invalid_grant" }, 0]);
  });

  test("a wrong redirect URI fails and burns the code", async () => {
    const notes = await registered("notes");
    const { code, verifier } = await issued(notes.id);
    const redemption = { ...as(notes), code, codeVerifier: verifier, redirectUri: "https://notes.example.test/elsewhere", tokenHash: tokenHash() };
    const wrong = await service.token(redemption, CALL);
    const retried = await service.token({ ...redemption, redirectUri: REDIRECT_URI }, CALL);
    expect([wrong.ok, retried.ok, await childCount()]).toEqual([false, false, 0]);
  });

  test("stores the code only as its hash", async () => {
    const notes = await registered("notes");
    const { code } = await issued(notes.id);
    const row = await db.binding.prepare("SELECT count(*) AS n FROM auth_challenges WHERE instr(key, ?) > 0").bind(code).first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});

test.describe("sessions", () => {
  test("resolve with another client's hash finds none, and revoke by another client deletes nothing", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const { userId, code, verifier } = await issued(notes.id);
    await createAuthClientGrantStore(client).put({ userId, clientId: books.id }, "member", { at: SIGNED_IN_AT, adminId: null });
    const hash = tokenHash();
    await service.token({ ...as(notes), code, codeVerifier: verifier, redirectUri: REDIRECT_URI, tokenHash: hash }, CALL);
    const crossResolve = await service.resolve({ ...as(books), tokenHash: hash }, CALL);
    const crossRevoke = await service.revoke({ ...as(books), tokenHash: hash }, CALL);
    const ownRevoke = await service.revoke({ ...as(notes), tokenHash: hash }, CALL);
    expect([crossResolve, crossRevoke, ownRevoke, await childCount()]).toEqual([
      { ok: true, data: null },
      { ok: true, data: { revoked: false } },
      { ok: true, data: { revoked: true } },
      0,
    ]);
  });
});

test.describe("deletions and userExists", () => {
  test("pages the tombstone feed by cursor, and a deleted account no longer exists", async () => {
    const notes = await registered("notes");
    const users = [
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
    ];
    const before = await service.userExists({ ...as(notes), userId: users[0] }, CALL);
    for (const userId of users) {
      await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(userId)).run();
    }
    const first = await service.deletions({ ...as(notes), after: 0, limit: 2 }, CALL);
    if (!first.ok) throw new Error(`deletions refused: ${first.error}`);
    const second = await service.deletions({ ...as(notes), after: first.data.cursor, limit: 2 }, CALL);
    if (!second.ok) throw new Error(`deletions refused: ${second.error}`);
    const after = await service.userExists({ ...as(notes), userId: users[0] }, CALL);
    expect([...first.data.deletions, ...second.data.deletions].map((tombstone) => tombstone.userId)).toEqual(users);
    expect([first.data.more, second.data.more, second.data.deletions.length, before, after]).toEqual([
      true,
      false,
      1,
      { ok: true, data: { exists: true } },
      { ok: true, data: { exists: false } },
    ]);
  });

  test("answers the oldest seq a purge kept, so a cursor below it reads as a gap and one at it pages on", async () => {
    const notes = await registered("notes");
    const users = [
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
    ];
    for (const userId of users) {
      await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(userId)).run();
    }
    await db.binding.prepare("UPDATE auth_user_tombstones SET deleted_at = ?").bind(SIGNED_IN_AT).run();
    const purged = await purgeAuthEphemera(client, SIGNED_IN_AT + AUTH_USER_TOMBSTONE_TTL_MS + 1);
    if (!purged.ok) throw purged.error;
    const behind = await service.deletions({ ...as(notes), after: 0 }, CALL);
    if (!behind.ok) throw new Error(`deletions refused: ${behind.error}`);
    const { oldest } = behind.data;
    const resumed = await service.deletions({ ...as(notes), after: oldest - 1 }, CALL);
    expect([
      purged.data.deleted.find((entry) => entry.table === "tombstones")?.rows,
      oldest > 1,
      behind.data.deletions.map((tombstone) => tombstone.userId),
    ]).toEqual([2, true, [users[2]]]);
    expect(resumed).toEqual({ ok: true, data: { deletions: behind.data.deletions, cursor: oldest, more: false, oldest, reset: false } });
  });
});
