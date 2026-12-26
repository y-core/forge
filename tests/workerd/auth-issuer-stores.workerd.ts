// `createFakeD1` answers what it is told to answer, so the issuer stores' joins, cascades and single-use take stay unproved until real D1 runs them.
import { expect, test } from "@playwright/test";

import { createAuthClientSessionStore } from "../../src/auth/issuer/stores/client-sessions";
import { createAuthClientStore } from "../../src/auth/issuer/stores/clients";
import { deriveAuthCodeKey, createAuthCodeStore } from "../../src/auth/issuer/stores/codes";
import { createAuthIssuerConsoleStore } from "../../src/auth/issuer/stores/console";
import { createAuthClientEventStore, purgeAuthClientEvents } from "../../src/auth/issuer/stores/events";
import { createAuthClientGrantStore } from "../../src/auth/issuer/stores/grants";
import { buildAuthInvitationRemoval, createAuthClientInvitationStore } from "../../src/auth/issuer/stores/invitations";
import { createAuthUserTombstoneStore } from "../../src/auth/issuer/stores/tombstones";
import type { AuthClientAccess, AuthClientSessionStore, AuthClientWriteStamp } from "../../src/auth/issuer/types";
import { createAdminUserStore } from "../../src/auth/stores/admin-users";
import { createAuthSessionStore } from "../../src/auth/stores/sessions";
import { createD1Client } from "../../src/storage/db/client";
import type { D1Client, SqlFragment } from "../../src/storage/db/types";
import { convertUuidToBytes, createUuidv7Bytes, generateUuidv7 } from "../../src/storage/db/uuid";
import { explainPlan, hasIndexLookup, hasTableScan } from "../../src/testing/d1/plan";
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

async function registered(
  slug: string,
  access: AuthClientAccess = { policy: "invite" },
  stamp: AuthClientWriteStamp = { at: SIGNED_IN_AT, adminId: null },
): Promise<string> {
  const created = await createAuthClientStore(client).create(
    { slug, name: slug, redirectUris: [`https://${slug}.example.test/cb`], postLogoutUris: [], secretHash: tokenHash(), access },
    stamp,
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
  const userId = await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT });
  const parentId = generateUuidv7();
  const parentHash = tokenHash();
  await insertSession(db, { tokenHash: parentHash, userId, signedInAt: SIGNED_IN_AT, expiresAt: EXPIRES_AT, id: parentId, lastSeenAt });
  return { userId, parentId, parentHash };
}

async function childOf(parent: SignedIn, clientId: string, role = "member"): Promise<Uint8Array<ArrayBuffer>> {
  const granted = await createAuthClientGrantStore(client).put({ userId: parent.userId, clientId }, role, { at: SIGNED_IN_AT, adminId: null });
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

test.describe("the console's reads", () => {
  test("lists each account's apps and each session's apps in slug order, through an index and never a scan of grants or sessions", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const [ada, grace] = [await signedIn(), await signedIn()];
    for (const clientId of [notes, books, notes]) await childOf(ada, clientId, "editor");
    const store = createAuthIssuerConsoleStore(client, BOUNDS);
    const apps = await store.listSessionApps([ada.parentId, grace.parentId]);
    await createAuthClientStore(client).setDisabled(books, true, { at: SIGNED_IN_AT, adminId: null });
    const access = await store.listAccess([ada.userId, grace.userId]);
    expect([access.ok && [...access.data], apps.ok && [...apps.data]]).toEqual([
      [
        [
          ada.userId,
          [
            { app: "books", role: "editor", disabled: true },
            { app: "notes", role: "editor", disabled: false },
          ],
        ],
      ],
      [[ada.parentId, ["books", "notes"]]],
    ]);

    await registered("open", { policy: "open", defaultRole: "member" });
    const ungranted = await store.listAccess([grace.userId]);
    expect(ungranted.ok && ungranted.data.size).toBe(0);

    const fragments: SqlFragment[] = [];
    const recording = createAuthIssuerConsoleStore({ ...client, query: (fragment) => (fragments.push(fragment), client.query(fragment)) }, BOUNDS);
    await recording.listAccess([ada.userId]);
    await recording.listSessionApps([ada.parentId]);
    const plans = await Promise.all(fragments.map((fragment) => explainPlan(db, fragment.text, fragment.params)));
    expect([
      hasIndexLookup(plans[0] ?? [], "sqlite_autoindex_auth_client_grants_1"),
      hasTableScan(plans[0] ?? [], "auth_client_grants"),
      hasIndexLookup(plans[1] ?? [], "auth_client_sessions_parent_id"),
      hasTableScan(plans[1] ?? [], "auth_client_sessions"),
    ]).toEqual([true, false, true, false]);
  });
});

test.describe("the console's pages across the deployment", () => {
  test("counts and lists only the sessions a resolve admits, and pages one app's sessions", async () => {
    const notes = await registered("notes");
    const [ada, grace] = [await signedIn(), await signedIn(SIGNED_IN_AT + 5)];
    const at = SIGNED_IN_AT + BOUNDS.idleTimeoutMs;
    await childOf(ada, notes);
    await childOf(grace, notes);
    const store = createAuthIssuerConsoleStore(client, BOUNDS);
    const idsAt = async (when: number, page = {}) => {
      const listed = await store.listSessions(when, page);
      return listed.ok ? listed.data.map((session) => session.id) : listed.error;
    };
    const overview = await store.readOverview(at);
    expect([overview.ok && overview.data.liveSessions, await idsAt(at), await idsAt(at - 1)]).toEqual([
      1,
      [grace.parentId],
      [grace.parentId, ada.parentId],
    ]);
    expect(await idsAt(at - 1, { clientId: notes, after: grace.parentId })).toEqual([ada.parentId]);
  });

  test("counts each app's members and its live browser sessions once each", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const [ada, idle] = [await signedIn(SIGNED_IN_AT + 5), await signedIn()];
    for (const parent of [ada, ada, idle]) await childOf(parent, notes);
    const counted = await createAuthIssuerConsoleStore(client, BOUNDS).countClients(SIGNED_IN_AT + BOUNDS.idleTimeoutMs, [notes, books]);
    expect(counted.ok && [...counted.data]).toEqual([
      [notes, { members: 2, liveSessions: 1 }],
      [books, { members: 0, liveSessions: 0 }],
    ]);
  });

  test("lists deletions newest first with the administrator who made each, and never in the apps' feed", async () => {
    const adminId = await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT, isAdmin: true });
    const [ada, grace] = [
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
    ];
    expect(await createAdminUserStore(client).remove({ id: ada, adminId })).toEqual({ ok: true, data: "changed" });
    await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(grace)).run();
    const tombstones = createAuthUserTombstoneStore(client);
    const read = async (page = {}) => {
      const listed = await tombstones.list(page);
      return listed.ok ? listed.data.map((deletion) => [deletion.userId, deletion.adminId]) : listed.error;
    };
    expect([await read(), await read({ byAdmin: true })]).toEqual([
      [
        [grace, null],
        [ada, adminId],
      ],
      [[ada, adminId]],
    ]);
    const feed = await tombstones.listAfter(0);
    expect(feed.ok && feed.data.map((tombstone) => Object.keys(tombstone))).toEqual([
      ["seq", "userId", "deletedAt"],
      ["seq", "userId", "deletedAt"],
    ]);
  });
});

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
    await createAuthClientGrantStore(client).put({ userId: parent.userId, clientId: books }, "member", { at: SIGNED_IN_AT, adminId: null });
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
    await createAuthClientStore(client).setDisabled(notes, true, { at: SIGNED_IN_AT, adminId: null });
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
    await clients.setDisabled(notes, true, { at: SIGNED_IN_AT, adminId: null });
    await clients.setDisabled(notes, false, { at: SIGNED_IN_AT + 1, adminId: null });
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
    const revoked = await grants.revoke({ userId: ada.userId, clientId: notes }, { at: Date.now(), adminId: null });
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

  test("revoking a grant drops every child the user holds for the client, across browsers", async () => {
    const notes = await registered("notes");
    const laptop = await signedIn();
    const phoneId = generateUuidv7();
    await insertSession(db, { tokenHash: tokenHash(), userId: laptop.userId, signedInAt: SIGNED_IN_AT, expiresAt: EXPIRES_AT, id: phoneId });
    await childOf(laptop, notes);
    await childSessions.create({ parentId: phoneId, clientId: notes, tokenHash: tokenHash(), signedInAt: SIGNED_IN_AT });
    const revoked = await createAuthClientGrantStore(client).revoke({ userId: laptop.userId, clientId: notes }, { at: Date.now(), adminId: null });
    expect([revoked, await childCount(notes)]).toEqual([{ ok: true, data: true }, 0]);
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

  test("removeParent deletes the parent of the client's child and every child of it, recording sessions-revoked naming that parent", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const laptop = await signedIn();
    const phone = { ...laptop, parentId: generateUuidv7(), parentHash: tokenHash() };
    await insertSession(db, {
      tokenHash: phone.parentHash,
      userId: laptop.userId,
      signedInAt: SIGNED_IN_AT,
      expiresAt: EXPIRES_AT,
      id: phone.parentId,
    });
    const laptopNotes = await childOf(laptop, notes);
    const laptopBooks = await childOf(laptop, books);
    const phoneNotes = await childOf(phone, notes);
    const removed = await childSessions.removeParent(laptopNotes, notes, 5_000);
    const parents = await boundRows<{ id: Uint8Array }>("SELECT id FROM auth_sessions WHERE user_id = ?", convertUuidToBytes(laptop.userId));
    const events = await boundRows<{ type: string; session_id: Uint8Array; at: number }>(
      "SELECT type, session_id, at FROM auth_security_events WHERE user_id = ? AND type = 'sessions-revoked'",
      convertUuidToBytes(laptop.userId),
    );
    expect({
      removed,
      parents: parents.map((row) => [...row.id]),
      children: [
        await resolvedRole(laptopNotes, notes, SIGNED_IN_AT + 1),
        await resolvedRole(laptopBooks, books, SIGNED_IN_AT + 1),
        await resolvedRole(phoneNotes, notes, SIGNED_IN_AT + 1),
      ],
      childRows: [await childCount(notes), await childCount(books)],
      events: events.map((row) => [row.type, [...row.session_id], row.at]),
    }).toEqual({
      removed: { ok: true, data: true },
      parents: [[...convertUuidToBytes(phone.parentId)]],
      children: [null, null, "member"],
      childRows: [1, 0],
      events: [["sessions-revoked", [...convertUuidToBytes(laptop.parentId)], 5_000]],
    });
  });

  test("removeParent through a child another client holds, or no child, removes nothing and records nothing", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const parent = await signedIn();
    const hash = await childOf(parent, notes);
    const answers = [await childSessions.removeParent(hash, books, 5_000), await childSessions.removeParent(tokenHash(), notes, 5_000)];
    const events = await boundRows<{ n: number }>(
      "SELECT COUNT(*) AS n FROM auth_security_events WHERE user_id = ? AND type = 'sessions-revoked'",
      convertUuidToBytes(parent.userId),
    );
    expect([answers, await resolvedRole(hash, notes, SIGNED_IN_AT + 1), events[0]?.n]).toEqual([
      [
        { ok: true, data: false },
        { ok: true, data: false },
      ],
      "member",
      0,
    ]);
  });

  test("create refuses a parent that does not exist as a reference failure", async () => {
    const notes = await registered("notes");
    const created = await childSessions.create({ parentId: generateUuidv7(), clientId: notes, tokenHash: tokenHash(), signedInAt: SIGNED_IN_AT });
    expect(!created.ok && created.error.code).toBe("reference");
  });
});

async function boundRows<T>(statement: string, ...params: unknown[]): Promise<T[]> {
  return (
    await db.binding
      .prepare(statement)
      .bind(...params)
      .all<T>()
  ).results;
}

test.describe("access", () => {
  test("an open client created with a default role reads back open, holding that role", async () => {
    const clients = createAuthClientStore(client);
    const created = await clients.create(
      {
        slug: "notes",
        name: "Notes",
        redirectUris: ["https://notes.example.test/cb"],
        postLogoutUris: [],
        secretHash: tokenHash(),
        access: { policy: "open", defaultRole: "member" },
      },
      { at: SIGNED_IN_AT, adminId: null },
    );
    if (!created.ok) throw created.error;
    const found = await clients.findById(created.data.id);
    expect(found.ok && found.data?.access).toEqual({ policy: "open", defaultRole: "member" });
  });

  test("switching an open client to invite clears its default_role column, and it reads back invite", async () => {
    const clients = createAuthClientStore(client);
    const notes = await registered("notes");
    const opened = await clients.setAccess(notes, { policy: "open", defaultRole: "member" }, { at: 2_000, adminId: null });
    const closed = await clients.setAccess(notes, { policy: "invite" }, { at: 3_000, adminId: null });
    const found = await clients.findById(notes);
    expect([
      opened,
      closed,
      await boundRows("SELECT access_policy, default_role, updated_at FROM auth_clients WHERE id = ?", convertUuidToBytes(notes)),
      found.ok && found.data?.access,
    ]).toEqual([
      { ok: true, data: "written" },
      { ok: true, data: "written" },
      [{ access_policy: "invite", default_role: null, updated_at: 3_000 }],
      { policy: "invite" },
    ]);
  });
});

test.describe("secret rotation", () => {
  test("refuses a second rotation while the previous secret is live, leaving both hashes as the first wrote them, until it is retired", async () => {
    const clients = createAuthClientStore(client);
    const notes = await registered("notes");
    const first = await clients.rotateSecret(notes, tokenHash(), { at: SIGNED_IN_AT, adminId: null });
    const afterFirst = await clients.findById(notes);
    const second = await clients.rotateSecret(notes, tokenHash(), { at: SIGNED_IN_AT + 1, adminId: null });
    const afterSecond = await clients.findById(notes);
    await clients.retirePreviousSecret(notes, { at: SIGNED_IN_AT + 2, adminId: null });
    const third = await clients.rotateSecret(notes, tokenHash(), { at: SIGNED_IN_AT + 3, adminId: null });
    const unknown = await clients.rotateSecret(generateUuidv7(), tokenHash(), { at: SIGNED_IN_AT, adminId: null });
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
    const users = [
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
      await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }),
    ];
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

interface EventRow {
  readonly action: string;
  readonly client: string;
  readonly user: string | null;
  readonly admin: string | null;
  readonly at: number;
}

const hexOf = (uuid: string) => uuid.replaceAll("-", "");

async function eventRows(): Promise<EventRow[]> {
  return boundRows<EventRow>(
    `SELECT action, lower(hex(client_id)) AS client,
            CASE WHEN user_id IS NULL THEN NULL ELSE lower(hex(user_id)) END AS user,
            CASE WHEN admin_id IS NULL THEN NULL ELSE lower(hex(admin_id)) END AS admin, at
       FROM auth_client_events ORDER BY id`,
  );
}

function recorded(
  action: string,
  clientId: string,
  at: number,
  who: { readonly userId?: string; readonly adminId?: string | null } = {},
): EventRow {
  return {
    action,
    client: hexOf(clientId),
    user: who.userId === undefined ? null : hexOf(who.userId),
    admin: who.adminId === undefined || who.adminId === null ? null : hexOf(who.adminId),
    at,
  };
}

async function grantRowsOf(member: { readonly userId: string; readonly clientId: string }) {
  return boundRows<{ role: string }>(
    "SELECT role FROM auth_client_grants WHERE user_id = ? AND client_id = ?",
    convertUuidToBytes(member.userId),
    convertUuidToBytes(member.clientId),
  );
}

test.describe("client events", () => {
  let adminId: string;
  const byAdmin = (at: number): AuthClientWriteStamp => ({ at, adminId });

  test.beforeEach(async () => {
    adminId = await signedUp(db, SIGNED_IN_AT, { isAdmin: true });
  });

  test("create records client-created with the stamp's administrator, in the batch that wrote the client", async () => {
    const notes = await registered("notes", { policy: "invite" }, byAdmin(2_000));
    expect(await eventRows()).toEqual([recorded("client-created", notes, 2_000, { adminId })]);
  });

  const clientWrites: {
    readonly name: string;
    readonly write: (clients: ReturnType<typeof createAuthClientStore>, id: string) => Promise<unknown>;
    readonly actions: readonly string[];
  }[] = [
    {
      name: "setUris",
      write: (c, id) => c.setUris(id, { redirectUris: ["https://notes.example.test/new"], postLogoutUris: [] }, byAdmin(2_000)),
      actions: ["client-updated"],
    },
    { name: "rotateSecret", write: (c, id) => c.rotateSecret(id, tokenHash(), byAdmin(2_000)), actions: ["secret-rotated"] },
    {
      name: "retirePreviousSecret",
      write: async (c, id) => {
        await c.rotateSecret(id, tokenHash(), byAdmin(2_000));
        return c.retirePreviousSecret(id, byAdmin(2_000));
      },
      actions: ["secret-rotated", "secret-retired"],
    },
    { name: "setDisabled(true)", write: (c, id) => c.setDisabled(id, true, byAdmin(2_000)), actions: ["client-disabled"] },
    {
      name: "setDisabled(false)",
      write: async (c, id) => {
        await c.setDisabled(id, true, byAdmin(2_000));
        return c.setDisabled(id, false, byAdmin(2_000));
      },
      actions: ["client-disabled", "client-enabled"],
    },
    {
      name: "setAccess",
      write: (c, id) => c.setAccess(id, { policy: "open", defaultRole: "member" }, byAdmin(2_000)),
      actions: ["client-access-changed"],
    },
  ];

  for (const { name, write, actions } of clientWrites) {
    test(`${name} records ${actions.at(-1)} for the client with the stamp's administrator and no account`, async () => {
      const notes = await registered("notes");
      await write(createAuthClientStore(client), notes);
      expect(await eventRows()).toEqual([
        recorded("client-created", notes, SIGNED_IN_AT),
        ...actions.map((action) => recorded(action, notes, 2_000, { adminId })),
      ]);
    });
  }

  test("an update setting what the client already holds answers as written and records nothing", async () => {
    const notes = await registered("notes");
    expect([await createAuthClientStore(client).setAccess(notes, { policy: "invite" }, byAdmin(2_000)), await eventRows()]).toEqual([
      { ok: true, data: "written" },
      [recorded("client-created", notes, SIGNED_IN_AT)],
    ]);
  });

  test("put records grant-added for a new grant and grant-role-changed for a new role, naming the account and the administrator", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
    const grants = createAuthClientGrantStore(client);
    await grants.put(member, "member", byAdmin(2_000));
    await grants.put(member, "admin", byAdmin(3_000));
    expect((await eventRows()).slice(1)).toEqual([
      recorded("grant-added", member.clientId, 2_000, { userId: member.userId, adminId }),
      recorded("grant-role-changed", member.clientId, 3_000, { userId: member.userId, adminId }),
    ]);
  });

  test("revoke records grant-revoked, naming the account and the administrator", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
    const grants = createAuthClientGrantStore(client);
    await grants.put(member, "member", byAdmin(2_000));
    expect([await grants.revoke(member, byAdmin(3_000)), (await eventRows()).at(-1)]).toEqual([
      { ok: true, data: true },
      recorded("grant-revoked", member.clientId, 3_000, { userId: member.userId, adminId }),
    ]);
  });

  test.describe("records nothing for a write that changed nothing", () => {
    test("put at the role already held", async () => {
      const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
      const grants = createAuthClientGrantStore(client);
      await grants.put(member, "member", byAdmin(2_000));
      const before = await eventRows();
      expect([await grants.put(member, "member", byAdmin(3_000)), await eventRows()]).toEqual([{ ok: true, data: "written" }, before]);
    });

    test("revoke of a grant not held", async () => {
      const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
      const before = await eventRows();
      expect([await createAuthClientGrantStore(client).revoke(member, byAdmin(2_000)), await eventRows()]).toEqual([
        { ok: true, data: false },
        before,
      ]);
    });

    test("an update of a client that does not exist", async () => {
      expect([
        await createAuthClientStore(client).setUris(
          generateUuidv7(),
          { redirectUris: ["https://x.example.test/"], postLogoutUris: [] },
          byAdmin(2_000),
        ),
        await eventRows(),
      ]).toEqual([{ ok: true, data: false }, []]);
    });
  });

  test.describe("records nothing for a write that failed", () => {
    test("a create refused for a slug another client holds", async () => {
      const notes = await registered("notes");
      const second = await createAuthClientStore(client).create(
        {
          slug: "notes",
          name: "Again",
          redirectUris: ["https://notes.example.test/cb"],
          postLogoutUris: [],
          secretHash: tokenHash(),
          access: { policy: "invite" },
        },
        byAdmin(2_000),
      );
      expect([!second.ok && second.error.code, await eventRows()]).toEqual(["conflict", [recorded("client-created", notes, SIGNED_IN_AT)]]);
    });

    test("a put for an account deleted since", async () => {
      const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
      await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(member.userId)).run();
      const put = await createAuthClientGrantStore(client).put(member, "member", byAdmin(2_000));
      expect([!put.ok && put.error.code, await eventRows()]).toEqual(["reference", [recorded("client-created", member.clientId, SIGNED_IN_AT)]]);
    });

    test("a rotation refused while the previous secret is live", async () => {
      const notes = await registered("notes");
      const clients = createAuthClientStore(client);
      await clients.rotateSecret(notes, tokenHash(), byAdmin(2_000));
      const before = await eventRows();
      expect([await clients.rotateSecret(notes, tokenHash(), byAdmin(3_000)), await eventRows()]).toEqual([
        { ok: true, data: "previous-secret-live" },
        before,
      ]);
    });
  });

  test("an account's deletion removes its grant with no event, and keeps the grant events naming it", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await registered("notes") };
    await createAuthClientGrantStore(client).put(member, "member", byAdmin(2_000));
    const before = await eventRows();
    await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(member.userId)).run();
    expect([await grantRowsOf(member), await eventRows()]).toEqual([[], before]);
  });

  test("deleting a client deletes its events and leaves another client's", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    await db.binding.prepare("DELETE FROM auth_clients WHERE id = ?").bind(convertUuidToBytes(notes)).run();
    expect(await eventRows()).toEqual([recorded("client-created", books, SIGNED_IN_AT)]);
  });

  test("listByClient answers one client's events newest first, and pages past its limit through `after` to the end", async () => {
    const [notes, books] = [await registered("notes"), await registered("books")];
    const clients = createAuthClientStore(client);
    for (const at of [2_000, 3_000, 4_000, 5_000]) {
      await clients.setUris(notes, { redirectUris: [`https://notes.example.test/${at}`], postLogoutUris: [] }, byAdmin(at));
    }
    await clients.setUris(books, { redirectUris: ["https://books.example.test/x"], postLogoutUris: [] }, byAdmin(6_000));
    const events = createAuthClientEventStore(client);
    const pages: number[][] = [];
    let after: string | undefined;
    for (;;) {
      const page = await events.listByClient(notes, after === undefined ? { limit: 2 } : { limit: 2, after });
      if (!page.ok) throw page.error;
      if (page.data.length === 0) break;
      pages.push(page.data.map((event) => event.at));
      after = page.data.at(-1)?.id;
    }
    expect(pages).toEqual([[5_000, 4_000], [3_000, 2_000], [SIGNED_IN_AT]]);
  });

  test("listByClient reaches its rows through auth_client_events_client_id, in its order, with no scan or sort", async () => {
    const fragments: SqlFragment[] = [];
    const recording: D1Client = { ...client, query: (fragment) => (fragments.push(fragment), client.query(fragment)) };
    const events = createAuthClientEventStore(recording);
    await events.listByClient(generateUuidv7());
    await events.listByClient(generateUuidv7(), { after: generateUuidv7() });
    const plans = await Promise.all(fragments.map((fragment) => explainPlan(db, fragment.text, fragment.params)));
    expect(
      plans.map((plan) => ({
        index: hasIndexLookup(plan, "auth_client_events_client_id"),
        scan: hasTableScan(plan, "auth_client_events"),
        sorted: plan.some((step) => step.detail.includes("TEMP B-TREE")),
      })),
    ).toEqual([
      { index: true, scan: false, sorted: false },
      { index: true, scan: false, sorted: false },
    ]);
  });

  test("purgeAuthClientEvents deletes the events minted at or before the cutoff by their id, keeps a newer one, and reports the purge", async () => {
    const AT = 1_700_000_000_000;
    const TTL = 30 * 86_400_000;
    const notes = await registered("notes");
    await db.binding.prepare("DELETE FROM auth_client_events").run();
    for (const minted of [AT - TTL - 86_400_000, AT - TTL, AT - TTL + 1]) {
      await db.binding
        .prepare("INSERT INTO auth_client_events (id, client_id, action, at) VALUES (?, ?, 'client-updated', ?)")
        .bind(createUuidv7Bytes({ now: () => minted })(), convertUuidToBytes(notes), minted)
        .run();
    }
    expect([await purgeAuthClientEvents(client, AT, { eventTtlMs: TTL }), (await eventRows()).map((row) => row.at)]).toEqual([
      { ok: true, data: { deleted: 2, complete: true } },
      [AT - TTL + 1],
    ]);
  });
});

test.describe("grantOpenDefault", () => {
  async function openClient(defaultRole = "member"): Promise<string> {
    return registered("notes", { policy: "open", defaultRole });
  }

  async function grantAutos(): Promise<EventRow[]> {
    return (await eventRows()).filter((row) => row.action === "grant-auto");
  }

  test("grants an account with no grant the open client's default role, recording one grant-auto with no administrator", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient() };
    expect([await createAuthClientGrantStore(client).grantOpenDefault(member, 2_000), await grantRowsOf(member), await grantAutos()]).toEqual([
      { ok: true, data: { ...member, role: "member", createdAt: 2_000, updatedAt: 2_000 } },
      [{ role: "member" }],
      [recorded("grant-auto", member.clientId, 2_000, { userId: member.userId })],
    ]);
  });

  test("writes the default role the client holds at write time, not the one a request read before it changed", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient("member") };
    const read = await createAuthClientStore(client).findById(member.clientId);
    await createAuthClientStore(client).setAccess(member.clientId, { policy: "open", defaultRole: "editor" }, { at: 2_000, adminId: null });
    const granted = await createAuthClientGrantStore(client).grantOpenDefault(member, 3_000);
    expect([read.ok && read.data?.access, granted.ok && granted.data?.role, await grantRowsOf(member)]).toEqual([
      { policy: "open", defaultRole: "member" },
      "editor",
      [{ role: "editor" }],
    ]);
  });

  for (const { name, close, action } of [
    {
      name: "switched to invite",
      close: (id: string) => createAuthClientStore(client).setAccess(id, { policy: "invite" }, { at: 2_000, adminId: null }),
      action: "client-access-changed",
    },
    {
      name: "disabled",
      close: (id: string) => createAuthClientStore(client).setDisabled(id, true, { at: 2_000, adminId: null }),
      action: "client-disabled",
    },
  ]) {
    test(`writes no grant and no grant-auto for a client ${name} after a request read it open`, async () => {
      const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient() };
      const read = await createAuthClientStore(client).findById(member.clientId);
      await close(member.clientId);
      expect([
        read.ok && read.data?.access.policy,
        await createAuthClientGrantStore(client).grantOpenDefault(member, 3_000),
        await grantRowsOf(member),
        (await eventRows()).map((row) => row.action),
      ]).toEqual(["open", { ok: true, data: null }, [], ["client-created", action]]);
    });
  }

  test("answers a grant already held unchanged, recording nothing", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient() };
    await createAuthClientGrantStore(client).put(member, "admin", { at: 1_500, adminId: null });
    const before = await eventRows();
    expect([await createAuthClientGrantStore(client).grantOpenDefault(member, 2_000), await eventRows()]).toEqual([
      { ok: true, data: { ...member, role: "admin", createdAt: 1_500, updatedAt: 1_500 } },
      before,
    ]);
  });

  test("two calls racing for one account write one grant and one grant-auto, and both answer it", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient() };
    const grants = createAuthClientGrantStore(client);
    const raced = await Promise.all([grants.grantOpenDefault(member, 2_000), grants.grantOpenDefault(member, 2_001)]);
    const rows = await boundRows<{ created_at: number }>("SELECT created_at FROM auth_client_grants");
    expect([raced.map((outcome) => outcome.ok && outcome.data?.createdAt), rows.length, (await grantAutos()).length]).toEqual([
      [rows[0]?.created_at, rows[0]?.created_at],
      1,
      1,
    ]);
  });

  test("refuses an account deleted since as a reference failure, recording no grant-auto", async () => {
    const member = { userId: await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT }), clientId: await openClient() };
    await db.binding.prepare("DELETE FROM auth_users WHERE id = ?").bind(convertUuidToBytes(member.userId)).run();
    const granted = await createAuthClientGrantStore(client).grantOpenDefault(member, 2_000);
    expect([!granted.ok && granted.error.code, await grantRowsOf(member), await grantAutos()]).toEqual(["reference", [], []]);
  });
});

test.describe("role lists and invitations", () => {
  const system = { at: SIGNED_IN_AT, adminId: null };

  async function verifiedUser(): Promise<{ readonly userId: string; readonly email: string }> {
    const userId = await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT });
    const [row] = await boundRows<{ email: string }>("SELECT email FROM auth_users WHERE id = ?", convertUuidToBytes(userId));
    return { userId, email: row?.email ?? "" };
  }

  test("a role a grant or an invitation holds stays in the list, and one left out is granted to nobody", async () => {
    const clientId = await registered("notes");
    const clients = createAuthClientStore(client);
    const grants = createAuthClientGrantStore(client);
    const [ada, grace] = [await verifiedUser(), await verifiedUser()];
    await grants.put({ userId: ada.userId, clientId }, "editor", system);
    await createAuthClientInvitationStore(client).invite({ clientId, email: grace.email }, "viewer", system);
    expect([
      await clients.setRoles(clientId, ["admin"], system),
      await clients.setRoles(clientId, ["editor", "viewer"], system),
      await grants.put({ userId: ada.userId, clientId }, "admin", system),
      await createAuthClientInvitationStore(client).invite({ clientId, email: "new@example.test" }, "admin", system),
    ]).toEqual([
      { ok: true, data: { status: "roles-in-use", inUse: ["editor", "viewer"] } },
      { ok: true, data: { status: "written" } },
      { ok: true, data: "role-unlisted" },
      { ok: true, data: "role-unlisted" },
    ]);
  });

  test("two claims racing for one invitation write one grant and one event, and both answer it", async () => {
    const clientId = await registered("notes");
    const { userId, email } = await verifiedUser();
    await createAuthClientInvitationStore(client).invite({ clientId, email }, "editor", system);
    const claim = () => createAuthClientGrantStore(client).claimInvitation({ userId, clientId }, SIGNED_IN_AT + 1);
    const claimed = await Promise.all([claim(), claim()]);
    expect([
      claimed.map((outcome) => outcome.ok && outcome.data?.role),
      await boundRows("SELECT role FROM auth_client_grants"),
      await boundRows("SELECT count(*) AS n FROM auth_client_events WHERE action = 'invitation-claimed'"),
      await boundRows("SELECT id FROM auth_client_invitations"),
    ]).toEqual([["editor", "editor"], [{ role: "editor" }], [{ n: 1 }], []]);
  });

  test("an account invited, granted directly, then revoked has nothing left to claim", async () => {
    const clientId = await registered("notes");
    const { userId, email } = await verifiedUser();
    const grants = createAuthClientGrantStore(client);
    await createAuthClientInvitationStore(client).invite({ clientId, email }, "editor", system);
    await grants.put({ userId, clientId }, "viewer", system);
    await grants.revoke({ userId, clientId }, system);
    expect(await grants.claimInvitation({ userId, clientId }, SIGNED_IN_AT + 1)).toEqual({ ok: true, data: null });
  });

  test("removing an account deletes its invitations in the batch that stamps its tombstone", async () => {
    const clientId = await registered("notes");
    const { userId, email } = await verifiedUser();
    const adminId = await signedUp(db, SIGNED_IN_AT, { verifiedAt: SIGNED_IN_AT, isAdmin: true });
    await createAuthClientInvitationStore(client).invite({ clientId, email }, "editor", system);
    const removed = await createAdminUserStore(client).remove({ id: userId, adminId, alongside: buildAuthInvitationRemoval });
    expect([
      removed,
      await boundRows("SELECT id FROM auth_client_invitations"),
      await boundRows("SELECT count(*) AS n FROM auth_user_tombstones WHERE admin_id = ?", convertUuidToBytes(adminId)),
    ]).toEqual([{ ok: true, data: "changed" }, [], [{ n: 1 }]]);
  });
});
