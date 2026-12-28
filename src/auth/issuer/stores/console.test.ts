import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { convertUuidToBytes, generateUuidv7 } from "../../../storage/db/uuid";
import { openAuthSqlite } from "../../stores/schema.fixture";
import type { AuthSqlite } from "../../stores/schema.fixture";
import type { AuthIssuerConsoleStore } from "../types";
import { AUTH_LIVE_SESSION_COUNT_CAP, createAuthIssuerConsoleStore } from "./console";
import { createFakeFailingStoreClient, createFakeStoreClient, storeFailureOf } from "./store-client.fixture";

const BOUNDS = { absoluteLifetimeMs: 3_600_000, idleTimeoutMs: 600_000 };

const ADA = "01920000-0000-7000-8000-00000000000a";
const GRACE = "01920000-0000-7000-8000-00000000000b";

const READS: readonly { name: string; read: (store: AuthIssuerConsoleStore, ids: readonly string[]) => Promise<unknown>; row: object }[] = [
  { name: "listAccess", read: (store, ids) => store.listAccess(ids), row: { user_id: "nope", name: "Notes", role: "member", disabled_at: null } },
  { name: "listSessionApps", read: (store, ids) => store.listSessionApps(ids), row: { parent_id: "nope", name: "Notes" } },
];

describe("createAuthIssuerConsoleStore", () => {
  it("groups each account's apps under its id, telling a disabled one apart", async () => {
    const [client] = createFakeStoreClient(() => [
      { user_id: convertUuidToBytes(GRACE), name: "Books", role: "member", disabled_at: 5 },
      { user_id: convertUuidToBytes(ADA), name: "Books", role: "editor", disabled_at: null },
      { user_id: convertUuidToBytes(GRACE), name: "Notes", role: "member", disabled_at: null },
    ]);
    const outcome = await createAuthIssuerConsoleStore(client, BOUNDS).listAccess([ADA, GRACE]);
    expect(outcome.ok && [...outcome.data]).toEqual([
      [
        GRACE,
        [
          { app: "Books", role: "member", disabled: true },
          { app: "Notes", role: "member", disabled: false },
        ],
      ],
      [ADA, [{ app: "Books", role: "editor", disabled: false }]],
    ]);
  });

  it.each(READS)("$name reads every id in one statement binding one value, whatever their number", async ({ read }) => {
    const [client, db] = createFakeStoreClient();
    await read(
      createAuthIssuerConsoleStore(client, BOUNDS),
      Array.from({ length: 200 }, () => crypto.randomUUID()),
    );
    expect(db.calls.map((call) => call.params.length)).toEqual([1]);
  });

  it.each(READS)("$name asks nothing where no id is a UUID", async ({ read }) => {
    const [client, db] = createFakeStoreClient();
    expect([await read(createAuthIssuerConsoleStore(client, BOUNDS), ["nope"]), db.calls.length]).toEqual([{ ok: true, data: new Map() }, 0]);
  });

  it.each(READS)("$name reports a failed read and a row that will not decode as `unavailable`", async ({ name, read, row }) => {
    const [client] = createFakeStoreClient(() => [row]);
    for (const failing of [client, createFakeFailingStoreClient()]) {
      expect(storeFailureOf((await read(createAuthIssuerConsoleStore(failing, BOUNDS), [ADA])) as { ok: boolean })).toEqual([
        "unavailable",
        `console.${name}`,
      ]);
    }
  });
});

describe("createAuthIssuerConsoleStore — what the whole deployment holds, against SQLite", () => {
  const AT = 10_000_000;
  const NOTES = "01920000-0000-7000-8000-000000000001";
  const BOOKS = "01920000-0000-7000-8000-000000000002";
  let sqlite: AuthSqlite;
  let store: AuthIssuerConsoleStore;
  let seed = 0;

  beforeAll(async () => {
    sqlite = await openAuthSqlite({ issuer: true });
    store = createAuthIssuerConsoleStore(sqlite.client, BOUNDS);
  });

  afterAll(() => sqlite.dispose());

  beforeEach(() => sqlite.d1.reset());

  const write = (text: string, ...params: unknown[]) =>
    sqlite.d1.binding
      .prepare(text)
      .bind(...params)
      .run();

  const register = (id: string, slug: string, row: { previousSecret?: Uint8Array; disabledAt?: number } = {}) =>
    write(
      "INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, previous_secret_hash, disabled_at, created_at, updated_at) VALUES (?, ?, ?, '[]', '[]', ?, ?, ?, 0, 0)",
      convertUuidToBytes(id),
      slug,
      slug.toUpperCase(),
      new Uint8Array(32),
      row.previousSecret ?? null,
      row.disabledAt ?? null,
    );

  async function signIn(userId: string, row: { lastSeenAt?: number; expiresAt?: number; device?: string } = {}): Promise<string> {
    const id = generateUuidv7();
    await write(
      "INSERT INTO auth_sessions (id, token_hash, user_id, device, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, 1, ?, ?)",
      convertUuidToBytes(id),
      new Uint8Array(32).fill(++seed),
      convertUuidToBytes(userId),
      row.device ?? null,
      row.lastSeenAt ?? AT - 1,
      row.expiresAt ?? AT + 1,
    );
    return id;
  }

  const enter = (sessionId: string, clientId: string) =>
    write(
      "INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 1)",
      convertUuidToBytes(generateUuidv7()),
      new Uint8Array(32).fill(++seed),
      convertUuidToBytes(clientId),
      convertUuidToBytes(sessionId),
    );

  const idsOf = (listed: Awaited<ReturnType<AuthIssuerConsoleStore["listSessions"]>>) =>
    listed.ok ? listed.data.map((session) => session.id) : listed.error;

  async function deadSessions(): Promise<void> {
    const gone = generateUuidv7();
    await sqlite.signUp(gone);
    await signIn(gone);
    await write("UPDATE auth_users SET deactivated_at = 1 WHERE id = ?", convertUuidToBytes(gone));
    await signIn(GRACE, { expiresAt: AT });
    await signIn(GRACE, { lastSeenAt: AT - BOUNDS.idleTimeoutMs });
  }

  it("counts nothing in an empty deployment", async () => {
    expect(await store.readOverview(AT)).toEqual({
      ok: true,
      data: { users: 0, admins: 0, apps: 0, liveSessions: 0, pendingInvitations: 0, lockedUsers: 0, flaggedApps: [] },
    });
  });

  it("counts every account, the administrators who can sign in, the apps, the live sessions and invitations, and each locked account once", async () => {
    await sqlite.signUpAdmin(ADA);
    await sqlite.signUp(GRACE);
    await signIn(ADA);
    await signIn(GRACE);
    await deadSessions();
    const former = generateUuidv7();
    await sqlite.signUpAdmin(former);
    await write("UPDATE auth_users SET deactivated_at = 1 WHERE id = ?", convertUuidToBytes(former));
    await write(
      "INSERT INTO auth_factors (id, user_id, kind, created_at, updated_at, failed_total, locked_at) VALUES (?, ?, 'totp-app', 0, 0, 1, 5)",
      convertUuidToBytes(generateUuidv7()),
      convertUuidToBytes(GRACE),
    );
    await write("INSERT INTO auth_otp_budget (user_id, last_issued_at, failed_total, locked_at) VALUES (?, 0, 1, 5)", convertUuidToBytes(GRACE));
    await register(NOTES, "notes");
    for (const [email, expiresAt] of [
      ["live@example.test", AT + 1],
      ["expired@example.test", AT],
    ] as const)
      await write(
        "INSERT INTO auth_client_invitations (id, client_id, email_key, role, created_at, expires_at) VALUES (?, ?, ?, 'member', 0, ?)",
        convertUuidToBytes(generateUuidv7()),
        convertUuidToBytes(NOTES),
        email,
        expiresAt,
      );
    const overview = await store.readOverview(AT);
    expect(overview).toEqual({
      ok: true,
      data: { users: 4, admins: 1, apps: 1, liveSessions: 2, pendingInvitations: 1, lockedUsers: 1, flaggedApps: [] },
    });
  });

  it("names the disabled apps and those whose previous secret still works, in slug order", async () => {
    await register(NOTES, "notes", { disabledAt: 5 });
    await register(BOOKS, "books", { previousSecret: new Uint8Array(32).fill(1) });
    await register(generateUuidv7(), "tasks");
    const overview = await store.readOverview(AT);
    expect(overview.ok && overview.data.flaggedApps).toEqual([
      { id: BOOKS, name: "BOOKS", disabled: false, previousSecretLive: true },
      { id: NOTES, name: "NOTES", disabled: true, previousSecretLive: false },
    ]);
  });

  it("lists the live sessions newest first with their owner and device, leaving out expired, idle and deactivated owners' ones", async () => {
    await sqlite.signUp(ADA);
    await sqlite.signUp(GRACE);
    const first = await signIn(ADA, { device: "Firefox on Linux" });
    const second = await signIn(GRACE);
    await deadSessions();
    expect(await store.listSessions(AT)).toEqual({
      ok: true,
      data: [
        { id: second, userId: GRACE, email: `${GRACE}@example.test`, device: null, lastSeenAt: AT - 1 },
        { id: first, userId: ADA, email: `${ADA}@example.test`, device: "Firefox on Linux", lastSeenAt: AT - 1 },
      ],
    });
  });

  it("holds no session to an idle bound where the host sets none", async () => {
    await sqlite.signUp(ADA);
    const id = await signIn(ADA, { lastSeenAt: 1 });
    const unbounded = createAuthIssuerConsoleStore(sqlite.client, { ...BOUNDS, idleTimeoutMs: null });
    expect(idsOf(await unbounded.listSessions(AT))).toEqual([id]);
  });

  it("pages on the last session shown, across every app or within one", async () => {
    await sqlite.signUp(ADA);
    await register(NOTES, "notes");
    await register(BOOKS, "books");
    const [first, second, third] = [await signIn(ADA), await signIn(ADA), await signIn(ADA)];
    for (const id of [first, third]) await enter(id, NOTES);
    await enter(second, BOOKS);
    expect([
      idsOf(await store.listSessions(AT, { limit: 2 })),
      idsOf(await store.listSessions(AT, { limit: 2, after: second })),
      idsOf(await store.listSessions(AT, { limit: 1, clientId: NOTES })),
      idsOf(await store.listSessions(AT, { limit: 1, clientId: NOTES, after: third })),
      idsOf(await store.listSessions(AT, { clientId: generateUuidv7() })),
    ]).toEqual([[third, second], [first], [third], [first], []]);
  });

  it("counts each app's members and the live browsers signed in to it once each, answering zeros for an app with neither", async () => {
    await sqlite.signUp(ADA);
    await sqlite.signUp(GRACE);
    await register(NOTES, "notes");
    await register(BOOKS, "books");
    for (const userId of [ADA, GRACE]) {
      await write(
        "INSERT INTO auth_client_grants (user_id, client_id, role, created_at, updated_at) VALUES (?, ?, 'member', 1, 1)",
        convertUuidToBytes(userId),
        convertUuidToBytes(NOTES),
      );
    }
    const [live, idle] = [await signIn(ADA), await signIn(GRACE, { lastSeenAt: AT - BOUNDS.idleTimeoutMs })];
    for (const id of [live, live, idle]) await enter(id, NOTES);
    const counted = await store.countClients(AT, [NOTES, BOOKS]);
    expect(counted.ok && [...counted.data]).toEqual([
      [NOTES, { members: 2, liveSessions: 1 }],
      [BOOKS, { members: 0, liveSessions: 0 }],
    ]);
  });

  it("counts live sessions up to one past the cap and no further, and every one of them at the cap", async () => {
    await sqlite.signUp(ADA);
    await register(NOTES, "notes");
    const seedLive = async (from: number, to: number) => {
      const numbered = `WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})`;
      await write(
        `${numbered} INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at)
         SELECT unhex(printf('%032x', i)), unhex(printf('%064x', i)), ?, 1, ?, ? FROM n`,
        convertUuidToBytes(ADA),
        AT - 1,
        AT + 1,
      );
      await write(
        `${numbered} INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at)
         SELECT unhex(printf('%032x', i)), unhex(printf('%064x', i)), ?, unhex(printf('%032x', i)), 1, 1 FROM n`,
        convertUuidToBytes(NOTES),
      );
    };
    const counted = async () => {
      const [overview, clients] = [await store.readOverview(AT), await store.countClients(AT, [NOTES])];
      return [overview.ok && overview.data.liveSessions, clients.ok && clients.data.get(NOTES)?.liveSessions];
    };
    await seedLive(1, AUTH_LIVE_SESSION_COUNT_CAP);
    const atCap = await counted();
    await seedLive(AUTH_LIVE_SESSION_COUNT_CAP + 1, AUTH_LIVE_SESSION_COUNT_CAP + 50);
    expect([atCap, await counted()]).toEqual([
      [1000, 1000],
      [1001, 1001],
    ]);
  });

  it("counts any number of apps in one batch of two statements, and asks nothing where none is named by a UUID", async () => {
    const [client, db] = createFakeStoreClient();
    const asked = createAuthIssuerConsoleStore(client, BOUNDS);
    await asked.countClients(
      AT,
      Array.from({ length: 200 }, () => crypto.randomUUID()),
    );
    expect([db.calls.length, await asked.countClients(AT, ["nope"]), db.calls.length]).toEqual([2, { ok: true, data: new Map() }, 2]);
  });

  it("asks nothing where the cursor or the app is no UUID", async () => {
    const [client, db] = createFakeStoreClient();
    const asked = createAuthIssuerConsoleStore(client, BOUNDS);
    expect([await asked.listSessions(AT, { after: "x" }), await asked.listSessions(AT, { clientId: "x" }), db.calls.length]).toEqual([
      { ok: true, data: [] },
      { ok: true, data: [] },
      0,
    ]);
  });

  it("reports a lost connection, a missing row of counts and a session that will not decode as `unavailable`", async () => {
    const failing = createAuthIssuerConsoleStore(createFakeFailingStoreClient(), BOUNDS);
    const [empty] = createFakeStoreClient();
    const [uncounted] = createFakeStoreClient(() => [{ client_id: "nope", held: 1 }]);
    const [garbled] = createFakeStoreClient(() => [{ id: "nope", user_id: "nope" }]);
    expect([
      storeFailureOf(await failing.readOverview(AT)),
      storeFailureOf(await failing.listSessions(AT)),
      storeFailureOf(await failing.countClients(AT, [NOTES])),
      storeFailureOf(await createAuthIssuerConsoleStore(uncounted, BOUNDS).countClients(AT, [NOTES])),
      storeFailureOf(await createAuthIssuerConsoleStore(empty, BOUNDS).readOverview(AT)),
      storeFailureOf(await createAuthIssuerConsoleStore(garbled, BOUNDS).listSessions(AT)),
    ]).toEqual([
      ["unavailable", "console.readOverview"],
      ["unavailable", "console.listSessions"],
      ["unavailable", "console.countClients"],
      ["unavailable", "console.countClients"],
      ["unavailable", "console.readOverview"],
      ["unavailable", "console.listSessions"],
    ]);
  });
});
