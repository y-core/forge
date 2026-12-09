// `createFakeD1` answers what it is told to answer, so the issuer stores' joins, cascades and single-use take stay unproved until real D1 runs them.
import { expect, test } from "@playwright/test";

import { createAuthClientSessionStore } from "../../src/auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { deriveAuthCodeKey, createAuthCodeStore } from "../../src/auth/issuer/stores/codes";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { createAuthUserTombstoneStore } from "../../src/auth/issuer/stores/tombstones";
import type { AuthClientSessionStore } from "../../src/auth/issuer/types";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Client } from "../../src/storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../src/storage/db/uuid";
import type { TestD1 } from "../../src/testing/d1/types";
import { insertSession, openAuthD1, signedUp, tokenHash } from "./auth-d1.fixture";

const SIGNED_IN_AT = 1_000;
const BOUNDS = { absoluteLifetimeMs: 3_600_000, idleTimeoutMs: 600_000 };
const EXPIRES_AT = SIGNED_IN_AT + BOUNDS.absoluteLifetimeMs;
const TOUCH_INTERVAL_MS = 60_000;

let db: TestD1;
let client: D1Client;
let childSessions: AuthClientSessionStore;

test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  db = await openAuthD1({ issuer: true });
  client = createD1Client(db.binding);
  childSessions = createAuthClientSessionStore(client, BOUNDS);
});

test.afterAll(async () => {
  await db?.dispose();
});

test.beforeEach(() => db.reset());

async function registered(slug: string): Promise<string> {
  const created = await createAuthClientStore(client).create(
    { slug, name: slug, redirectUris: [`https://${slug}.example.test/cb`], postLogoutUris: [], secretHash: tokenHash() },
    SIGNED_IN_AT,
  );
  if (!created.ok) throw created.error;
  return created.data.id;
}

interface SignedIn {
  readonly userId: string;
  readonly parentId: string;
  readonly parentHash: Uint8Array<ArrayBuffer>;
}

async function signedIn(lastSeenAt = SIGNED_IN_AT): Promise<SignedIn> {
  const userId = await signedUp(db, SIGNED_IN_AT);
  const parentId = generateUuidv7();
  const parentHash = tokenHash();
  await insertSession(db, { tokenHash: parentHash, userId, signedInAt: SIGNED_IN_AT, expiresAt: EXPIRES_AT, id: parentId, lastSeenAt });
  return { userId, parentId, parentHash };
}

async function childOf(parent: SignedIn, clientId: string, role = "member"): Promise<Uint8Array<ArrayBuffer>> {
  const granted = await createAuthClientGrantStore(client).put({ userId: parent.userId, clientId }, role, SIGNED_IN_AT);
  if (!granted.ok) throw granted.error;
  const hash = tokenHash();
  const created = await childSessions.create({ parentId: parent.parentId, clientId, tokenHash: hash, signedInAt: SIGNED_IN_AT });
  if (!created.ok) throw created.error;
  return hash;
}

async function resolvedRole(hash: Uint8Array<ArrayBuffer>, clientId: string, at: number): Promise<string | null> {
  const found = await childSessions.resolveForClient(hash, clientId, at);
  if (!found.ok) throw found.error;
  return found.data?.role ?? null;
}

async function lastSeen(table: "auth_sessions" | "auth_client_sessions", hash: Uint8Array): Promise<number | undefined> {
  const row = await db.binding.prepare(`SELECT last_seen_at FROM ${table} WHERE token_hash = ?`).bind(hash).first<{ last_seen_at: number }>();
  return row?.last_seen_at;
}

async function childCount(clientId: string): Promise<number> {
  const row = await db.binding
    .prepare("SELECT count(*) AS n FROM auth_client_sessions WHERE client_id = ?")
    .bind(convertUuidToBytes(clientId))
    .first<{ n: number }>();
  return row?.n ?? -1;
}

test.describe("codes", () => {
  const grant = {
    clientId: generateUuidv7(),
    userId: generateUuidv7(),
    sessionId: generateUuidv7(),
    redirectUri: "https://notes.example.test/cb",
    codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  };

  test("a code redeemed twice answers its grant the first time and nothing the second", async () => {
    const codes = createAuthCodeStore(client);
    expect(await codes.put("c0de", grant)).toEqual({ ok: true, data: undefined });
    expect([await codes.take("c0de"), await codes.take("c0de")]).toEqual([
      { ok: true, data: grant },
      { ok: true, data: null },
    ]);
  });

  test("two redemptions racing for one code hand it to exactly one", async () => {
    const codes = createAuthCodeStore(client);
    await codes.put("c0de", grant);
    const taken = await Promise.all([codes.take("c0de"), codes.take("c0de")]);
    expect(taken.filter((outcome) => outcome.ok && outcome.data !== null)).toHaveLength(1);
  });

  test("a code past its sixty seconds is not redeemed", async () => {
    const codes = createAuthCodeStore(client);
    await codes.put("c0de", grant);
    await db.binding
      .prepare("UPDATE auth_challenges SET expires_at = ? WHERE key = ?")
      .bind(Date.now() - 1, await deriveAuthCodeKey("c0de"))
      .run();
    expect(await codes.take("c0de")).toEqual({ ok: true, data: null });
  });
});

test.describe("resolveForClient", () => {
  test("resolves a child for its own client, carrying the parent, the owner and the grant's role", async () => {
    const notes = await registered("notes");
    const parent = await signedIn();
    const hash = await childOf(parent, notes, "admin");
    const found = await childSessions.resolveForClient(hash, notes, SIGNED_IN_AT + 1);
    expect(found.ok && [found.data?.user.id, found.data?.session.id, found.data?.role]).toEqual([parent.userId, parent.parentId, "admin"]);
  });

  test("refuses a hash another client holds", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const parent = await signedIn();
    const hash = await childOf(parent, notes);
    await createAuthClientGrantStore(client).put({ userId: parent.userId, clientId: books }, "member", SIGNED_IN_AT);
    expect([await resolvedRole(hash, books, SIGNED_IN_AT + 1), await resolvedRole(hash, notes, SIGNED_IN_AT + 1)]).toEqual([null, "member"]);
  });

  test("refuses a child whose parent was removed, which the cascade deletes with it", async () => {
    const notes = await registered("notes");
    const parent = await signedIn();
    const hash = await childOf(parent, notes);
    const removed = await createAuthSessionStore(client, BOUNDS).remove(parent.parentHash);
    expect([removed, await resolvedRole(hash, notes, SIGNED_IN_AT + 1), await childCount(notes)]).toEqual([{ ok: true, data: true }, null, 0]);
  });

  test("refuses a child whose parent idled out, though the parent is unexpired", async () => {
    const notes = await registered("notes");
    const cutOff = SIGNED_IN_AT + BOUNDS.idleTimeoutMs;
    const [justInside, idledOut] = [await childOf(await signedIn(), notes), await childOf(await signedIn(), notes)];
    expect([await resolvedRole(justInside, notes, cutOff - 1), await resolvedRole(idledOut, notes, cutOff)]).toEqual(["member", null]);
  });

  test("refuses a child whose parent expired", async () => {
    const notes = await registered("notes");
    const parent = await signedIn(EXPIRES_AT - 1_000);
    const hash = await childOf(parent, notes);
    expect([await resolvedRole(hash, notes, EXPIRES_AT - 1), await resolvedRole(hash, notes, EXPIRES_AT)]).toEqual(["member", null]);
  });

  test("resolves a child only while the parent's own store would resolve the parent", async () => {
    const notes = await registered("notes");
    const parents = createAuthSessionStore(client, BOUNDS);
    const verdicts: [boolean, boolean][] = [];
    for (const at of [SIGNED_IN_AT + BOUNDS.idleTimeoutMs - 1, SIGNED_IN_AT + BOUNDS.idleTimeoutMs, EXPIRES_AT]) {
      const parent = await signedIn(at === EXPIRES_AT ? EXPIRES_AT - 1_000 : SIGNED_IN_AT);
      const child = await resolvedRole(await childOf(parent, notes), notes, at);
      const own = await parents.resolve(parent.parentHash, at);
      verdicts.push([child !== null, own.ok && own.data !== null]);
    }
    expect(verdicts).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });

  test("refuses a child once its client is disabled, or its owner's grant is gone", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const parent = await signedIn();
    const [notesHash, booksHash] = [await childOf(parent, notes), await childOf(parent, books)];
    await createAuthClientStore(client).setDisabled(notes, true, SIGNED_IN_AT);
    await db.binding
      .prepare("DELETE FROM auth_client_grants WHERE user_id = ? AND client_id = ?")
      .bind(convertUuidToBytes(parent.userId), convertUuidToBytes(books))
      .run();
    expect([await resolvedRole(notesHash, notes, SIGNED_IN_AT + 1), await resolvedRole(booksHash, books, SIGNED_IN_AT + 1)]).toEqual([null, null]);
  });

  test("enabling a disabled client again revives none of the sessions it held", async () => {
    const notes = await registered("notes");
    const hash = await childOf(await signedIn(), notes);
    const clients = createAuthClientStore(client);
    await clients.setDisabled(notes, true, SIGNED_IN_AT);
    await clients.setDisabled(notes, false, SIGNED_IN_AT + 1);
    expect(await resolvedRole(hash, notes, SIGNED_IN_AT + 2)).toBeNull();
  });

  test("a resolve past the touch interval moves both the parent's idle deadline and the child's last_seen_at, keeping the parent alive", async () => {
    const notes = await registered("notes");
    const parent = await signedIn();
    const hash = await childOf(parent, notes);
    const inside = SIGNED_IN_AT + TOUCH_INTERVAL_MS - 1;
    const past = SIGNED_IN_AT + TOUCH_INTERVAL_MS;
    await resolvedRole(hash, notes, inside);
    const untouched = [await lastSeen("auth_sessions", parent.parentHash), await lastSeen("auth_client_sessions", hash)];
    await resolvedRole(hash, notes, past);
    const touched = [await lastSeen("auth_sessions", parent.parentHash), await lastSeen("auth_client_sessions", hash)];
    const parents = createAuthSessionStore(client, BOUNDS);
    const lateParent = await parents.resolve(parent.parentHash, SIGNED_IN_AT + BOUNDS.idleTimeoutMs);
    expect({ untouched, touched, alive: lateParent.ok && lateParent.data !== null }).toEqual({
      untouched: [SIGNED_IN_AT, SIGNED_IN_AT],
      touched: [past, past],
      alive: true,
    });
  });
});

test.describe("removal", () => {
  test("revoking a grant drops that user's children for the client and spares their other clients and other users", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const ada = await signedIn();
    const grace = await signedIn();
    const adaNotes = await childOf(ada, notes);
    const adaBooks = await childOf(ada, books);
    const graceNotes = await childOf(grace, notes);
    const grants = createAuthClientGrantStore(client);
    const revoked = await grants.revoke({ userId: ada.userId, clientId: notes });
    expect({
      revoked,
      grant: await grants.find({ userId: ada.userId, clientId: notes }),
      roles: [
        await resolvedRole(adaNotes, notes, SIGNED_IN_AT + 1),
        await resolvedRole(adaBooks, books, SIGNED_IN_AT + 1),
        await resolvedRole(graceNotes, notes, SIGNED_IN_AT + 1),
      ],
      notesChildren: await childCount(notes),
    }).toEqual({ revoked: { ok: true, data: true }, grant: { ok: true, data: null }, roles: [null, "member", "member"], notesChildren: 1 });
  });

  test("removeForClient deletes every child the user holds for the client, across browsers", async () => {
    const notes = await registered("notes");
    const laptop = await signedIn();
    const phoneId = generateUuidv7();
    await insertSession(db, { tokenHash: tokenHash(), userId: laptop.userId, signedInAt: SIGNED_IN_AT, expiresAt: EXPIRES_AT, id: phoneId });
    await childOf(laptop, notes);
    await childSessions.create({ parentId: phoneId, clientId: notes, tokenHash: tokenHash(), signedInAt: SIGNED_IN_AT });
    expect([await childSessions.removeForClient({ userId: laptop.userId, clientId: notes }), await childCount(notes)]).toEqual([
      { ok: true, data: 2 },
      0,
    ]);
  });

  test("remove deletes a child only for the client that holds it", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const parent = await signedIn();
    const hash = await childOf(parent, notes);
    expect([await childSessions.remove(hash, books), await childSessions.remove(hash, notes), await childCount(notes)]).toEqual([
      { ok: true, data: false },
      { ok: true, data: true },
      0,
    ]);
  });

  test("create refuses a parent that does not exist as a reference failure", async () => {
    const notes = await registered("notes");
    const created = await childSessions.create({ parentId: generateUuidv7(), clientId: notes, tokenHash: tokenHash(), signedInAt: SIGNED_IN_AT });
    expect(!created.ok && created.error.code).toBe("reference");
  });
});

test.describe("secret rotation", () => {
  test("refuses a second rotation while the previous secret is live, leaving both hashes as the first wrote them, until it is retired", async () => {
    const clients = createAuthClientStore(client);
    const notes = await registered("notes");
    const first = await clients.rotateSecret(notes, tokenHash(), SIGNED_IN_AT);
    const afterFirst = await clients.findById(notes);
    const second = await clients.rotateSecret(notes, tokenHash(), SIGNED_IN_AT + 1);
    const afterSecond = await clients.findById(notes);
    await clients.retirePreviousSecret(notes, SIGNED_IN_AT + 2);
    const third = await clients.rotateSecret(notes, tokenHash(), SIGNED_IN_AT + 3);
    const unknown = await clients.rotateSecret(generateUuidv7(), tokenHash(), SIGNED_IN_AT);
    expect([first, second, afterSecond, third, unknown]).toEqual([
      { ok: true, data: "changed" },
      { ok: true, data: "previous-secret-live" },
      afterFirst,
      { ok: true, data: "changed" },
      { ok: true, data: "not-found" },
    ]);
  });
});

test.describe("tombstones", () => {
  test("listAfter pages the deletion feed forward from a cursor, oldest first", async () => {
    const users = [await signedUp(db, SIGNED_IN_AT), await signedUp(db, SIGNED_IN_AT), await signedUp(db, SIGNED_IN_AT)];
    for (const userId of users) await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(userId)).run();
    const tombstones = createAuthUserTombstoneStore(client);
    const first = await tombstones.listAfter(0, 2);
    if (!first.ok) throw first.error;
    const rest = await tombstones.listAfter(first.data.at(-1)?.seq ?? 0, 2);
    if (!rest.ok) throw rest.error;
    expect([...first.data, ...rest.data].map((tombstone) => tombstone.userId)).toEqual(users);
    expect([first.data.length, rest.data.length]).toEqual([2, 1]);
  });
});
