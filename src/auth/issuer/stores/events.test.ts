import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { sql } from "../../../storage/db/sql";
import { convertUuidToBytes, createUuidv7Bytes, generateUuidv7 } from "../../../storage/db/uuid";
import { openAuthSqlite } from "../../stores/schema.fixture";
import type { AuthSqlite } from "../../stores/schema.fixture";
import { createAuthClientStore } from "./clients";
import { authClientEventStatement, createAuthClientEventStore, purgeAuthClientEvents } from "./events";
import { createAuthClientGrantStore } from "./grants";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
const USER_ID = "01920000-0000-7000-8000-000000000002";
const ADMIN_ID = "01920000-0000-7000-8000-00000000000a";
const clientKey = convertUuidToBytes(CLIENT_ID);
const AT = 1_700_000_000_000;
const DAY_MS = 86_400_000;
const PURGE =
  "DELETE FROM auth_client_events WHERE rowid IN (SELECT rowid FROM auth_client_events WHERE id < ? ORDER BY id LIMIT ?) RETURNING rowid";

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function eventRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(generateUuidv7()),
    client_id: clientKey,
    user_id: null,
    admin_id: null,
    action: "client-created",
    at: 9_000,
    ...overrides,
  };
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);
  return a.length - b.length;
}

describe("authClientEventStatement", () => {
  it("writes a fresh id, the client, the account, the administrator, the action and the time, inserting unguarded by default", () => {
    const statement = authClientEventStatement({ clientKey, userKey: null, adminKey: null, action: "client-created", at: 9_000 });
    expect([squash(statement.text), statement.params]).toEqual([
      "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, ?, ? WHERE 1",
      [expect.any(Uint8Array), clientKey, null, null, "client-created", 9_000],
    ]);
  });

  it("embeds an action only the statement knows, and inserts only where the guard holds", () => {
    const userKey = convertUuidToBytes(USER_ID);
    const adminKey = convertUuidToBytes(ADMIN_ID);
    const statement = authClientEventStatement(
      { clientKey, userKey, adminKey, action: sql`CASE WHEN ${1} THEN 'grant-role-changed' ELSE 'grant-added' END`, at: 9_000 },
      sql`changes() > 0`,
    );
    expect([squash(statement.text), statement.params]).toEqual([
      "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, CASE WHEN ? THEN 'grant-role-changed' ELSE 'grant-added' END, ? WHERE changes() > 0",
      [expect.any(Uint8Array), clientKey, userKey, adminKey, 1, 9_000],
    ]);
  });

  it("mints a fresh 16-byte id for every event", () => {
    const write = { clientKey, userKey: null, adminKey: null, action: "client-created", at: 1 } as const;
    const [first, second] = [authClientEventStatement(write).params[0], authClientEventStatement(write).params[0]] as Uint8Array[];
    expect({ length: first?.length, repeated: compareBytes(first ?? new Uint8Array(), second ?? new Uint8Array()) === 0 }).toEqual({
      length: 16,
      repeated: false,
    });
  });
});

describe("client and grant writes by an administrator who no longer is one, against SQLite", () => {
  const TABLES = ["auth_clients", "auth_client_grants", "auth_client_sessions", "auth_client_events"];
  const URIS = { redirectUris: ["https://evil.example.test/cb"], postLogoutUris: [] };
  const hashOf = (seed: number) => new Uint8Array(32).fill(seed);
  let sqlite: AuthSqlite;

  beforeAll(async () => {
    sqlite = await openAuthSqlite({ issuer: true });
  });

  afterAll(async () => {
    await sqlite.dispose();
  });

  async function cast() {
    await sqlite.d1.reset();
    const ids = {
      demoted: generateUuidv7(),
      deactivated: generateUuidv7(),
      admin: generateUuidv7(),
      member: generateUuidv7(),
      other: generateUuidv7(),
    };
    for (const id of [ids.demoted, ids.member, ids.other]) await sqlite.signUp(id);
    for (const id of [ids.deactivated, ids.admin]) await sqlite.signUpAdmin(id);
    await sqlite.d1.binding.prepare("UPDATE auth_users SET deactivated_at = 1 WHERE id = ?").bind(convertUuidToBytes(ids.deactivated)).run();
    const clients = createAuthClientStore(sqlite.client);
    const system = { at: 1, adminId: null };
    const input = { redirectUris: ["https://a.example.test/cb"], postLogoutUris: [], secretHash: hashOf(1), access: { policy: "invite" } as const };
    const [fresh, rotated] = [generateUuidv7(), generateUuidv7()];
    for (const [id, slug] of [
      [fresh, "fresh"],
      [rotated, "rotated"],
    ] as const)
      await clients.create({ ...input, id, slug, name: slug }, system);
    await clients.rotateSecret(rotated, hashOf(2), system);
    await clients.setDisabled(rotated, true, system);
    await createAuthClientGrantStore(sqlite.client).put({ userId: ids.member, clientId: fresh }, "reader", system);
    const parent = convertUuidToBytes(generateUuidv7());
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 99)")
      .bind(parent, hashOf(3), convertUuidToBytes(ids.member))
      .run();
    await sqlite.d1.binding
      .prepare("INSERT INTO auth_client_sessions (id, parent_id, client_id, token_hash, signed_in_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 1)")
      .bind(convertUuidToBytes(generateUuidv7()), parent, convertUuidToBytes(fresh), hashOf(4))
      .run();
    return { ...ids, fresh, rotated, input };
  }
  type Cast = Awaited<ReturnType<typeof cast>>;

  async function everyRow() {
    const tables = TABLES.map(
      async (table) => [table, (await sqlite.d1.binding.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results] as const,
    );
    return Object.fromEntries(await Promise.all(tables));
  }

  type Stamp = { readonly at: number; readonly adminId: string | null };
  const clientsOf = () => createAuthClientStore(sqlite.client);
  const grantsOf = () => createAuthClientGrantStore(sqlite.client);
  const writes: readonly { name: string; operation: string; run: (ids: Cast, stamp: Stamp) => Promise<{ ok: boolean; error?: unknown }> }[] = [
    { name: "create", operation: "clients.create", run: (ids, stamp) => clientsOf().create({ ...ids.input, slug: "new", name: "New" }, stamp) },
    {
      name: "create under a held slug",
      operation: "clients.create",
      run: (ids, stamp) => clientsOf().create({ ...ids.input, slug: "fresh", name: "New" }, stamp),
    },
    { name: "setUris", operation: "clients.setUris", run: (ids, stamp) => clientsOf().setUris(ids.fresh, URIS, stamp) },
    { name: "rotateSecret", operation: "clients.rotateSecret", run: (ids, stamp) => clientsOf().rotateSecret(ids.fresh, hashOf(9), stamp) },
    {
      name: "retirePreviousSecret",
      operation: "clients.retirePreviousSecret",
      run: (ids, stamp) => clientsOf().retirePreviousSecret(ids.rotated, stamp),
    },
    { name: "setDisabled(true)", operation: "clients.setDisabled", run: (ids, stamp) => clientsOf().setDisabled(ids.fresh, true, stamp) },
    { name: "setDisabled(false)", operation: "clients.setDisabled", run: (ids, stamp) => clientsOf().setDisabled(ids.rotated, false, stamp) },
    {
      name: "setAccess",
      operation: "clients.setAccess",
      run: (ids, stamp) => clientsOf().setAccess(ids.fresh, { policy: "open", defaultRole: "admin" }, stamp),
    },
    {
      name: "put for a new member",
      operation: "clientGrants.put",
      run: (ids, stamp) => grantsOf().put({ userId: ids.other, clientId: ids.fresh }, "admin", stamp),
    },
    {
      name: "put over a held grant",
      operation: "clientGrants.put",
      run: (ids, stamp) => grantsOf().put({ userId: ids.member, clientId: ids.fresh }, "admin", stamp),
    },
    {
      name: "revoke",
      operation: "clientGrants.revoke",
      run: (ids, stamp) => grantsOf().revoke({ userId: ids.member, clientId: ids.fresh }, stamp),
    },
  ];
  const actors: readonly { actor: string; idOf: (ids: Cast) => string }[] = [
    { actor: "a demoted administrator", idOf: (ids) => ids.demoted },
    { actor: "a deactivated administrator", idOf: (ids) => ids.deactivated },
    { actor: "a deleted administrator", idOf: () => generateUuidv7() },
    { actor: "an id that is not a UUID", idOf: () => "ada" },
  ];

  it.each(writes.flatMap((write) => actors.map((actor) => ({ ...write, ...actor }))))(
    "$name by $actor is refused as `forbidden` and changes no row",
    async ({ operation, run, idOf }) => {
      const ids = await cast();
      const before = await everyRow();
      const outcome = await run(ids, { at: 9, adminId: idOf(ids) });
      expect({ failure: storeFailureOf(outcome), after: await everyRow() }).toEqual({ failure: ["forbidden", operation], after: before });
    },
  );

  it.each(writes.filter((write) => write.name !== "create under a held slug"))(
    "$name lands for an active administrator and for the system",
    async ({ run }) => {
      for (const actor of ["admin", null] as const) {
        const ids = await cast();
        const before = await everyRow();
        const outcome = await run(ids, { at: 9, adminId: actor === null ? null : ids[actor] });
        expect(outcome.ok).toBe(true);
        expect(await everyRow()).not.toEqual(before);
      }
    },
  );
});

describe("createAuthClientEventStore — listByClient", () => {
  it("pages one client's events newest first off the time-ordered key, under the default limit or the one asked for", async () => {
    const [client, db] = createFakeStoreClient();
    const cursor = generateUuidv7();
    const events = createAuthClientEventStore(client);
    await events.listByClient(CLIENT_ID);
    await events.listByClient(CLIENT_ID, { after: cursor, limit: 10 });
    expect([statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      [
        "SELECT * FROM auth_client_events WHERE client_id = ? ORDER BY id DESC LIMIT ?",
        "SELECT * FROM auth_client_events WHERE client_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
      ],
      [
        [clientKey, 50],
        [clientKey, convertUuidToBytes(cursor), 10],
      ],
    ]);
  });

  it("reads each row back with its ids as UUIDs, and an absent account or administrator as null", async () => {
    const [first, second] = [generateUuidv7(), generateUuidv7()];
    const [client] = createFakeStoreClient(() => [
      eventRow({
        id: convertUuidToBytes(second),
        action: "grant-revoked",
        user_id: convertUuidToBytes(USER_ID),
        admin_id: convertUuidToBytes(ADMIN_ID),
      }),
      eventRow({ id: convertUuidToBytes(first) }),
    ]);
    expect(await createAuthClientEventStore(client).listByClient(CLIENT_ID)).toEqual({
      ok: true,
      data: [
        { id: second, clientId: CLIENT_ID, userId: USER_ID, adminId: ADMIN_ID, action: "grant-revoked", at: 9_000 },
        { id: first, clientId: CLIENT_ID, userId: null, adminId: null, action: "client-created", at: 9_000 },
      ],
    });
  });

  it.each([
    { name: "a client id", clientId: "notes", page: {} },
    { name: "a cursor", clientId: CLIENT_ID, page: { after: "e9" } },
  ])("answers no events, sending no statement, for $name that is not a UUID", async ({ clientId, page }) => {
    const [client, db] = createFakeStoreClient(() => [eventRow()]);
    expect([await createAuthClientEventStore(client).listByClient(clientId, page), db.calls]).toEqual([{ ok: true, data: [] }, []]);
  });

  it.each([
    { name: "an action outside the closed set", row: eventRow({ action: "client-deleted" }) },
    { name: "an id that is not bytes", row: eventRow({ id: "not-bytes" }) },
  ])("reports a row holding $name as `unavailable`, naming the operation", async ({ row }) => {
    const [client] = createFakeStoreClient(() => [row]);
    expect(storeFailureOf(await createAuthClientEventStore(client).listByClient(CLIENT_ID))).toEqual(["unavailable", "clientEvents.listByClient"]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientEventStore(createFakeFailingStoreClient()).listByClient(CLIENT_ID))).toEqual([
      "unavailable",
      "clientEvents.listByClient",
    ]);
  });
});

describe("purgeAuthClientEvents", () => {
  const mintedAt = (at: number) => createUuidv7Bytes({ now: () => at })();

  function purgingClient(held: { name: string; id: Uint8Array }[]) {
    return createFakeStoreClient((statement, params) => {
      if (squash(statement) !== PURGE) return [];
      const doomed = held.filter((event) => compareBytes(event.id, params[0] as Uint8Array) < 0).slice(0, params[1] as number);
      for (const event of doomed) held.splice(held.indexOf(event), 1);
      return doomed.map((_, index) => ({ rowid: index + 1 }));
    });
  }

  it("deletes an event a year old when no lifetime is configured, and keeps one a moment newer, in one bounded statement", async () => {
    const held = [
      { name: "expired", id: mintedAt(AT - 365 * DAY_MS) },
      { name: "kept", id: mintedAt(AT - 365 * DAY_MS + 1) },
    ];
    const [client, db] = purgingClient(held);
    expect([await purgeAuthClientEvents(client, AT), held.map((event) => event.name), statementsOf(db), db.calls[0]?.params[1]]).toEqual([
      { ok: true, data: { deleted: 1, complete: true } },
      ["kept"],
      [PURGE],
      1000,
    ]);
  });

  it("measures the lifetime by eventTtlMs, accepting thirty days", async () => {
    const held = [
      { name: "expired", id: mintedAt(AT - 30 * DAY_MS) },
      { name: "kept", id: mintedAt(AT - 30 * DAY_MS + 1) },
    ];
    const [client] = purgingClient(held);
    expect([await purgeAuthClientEvents(client, AT, { eventTtlMs: 30 * DAY_MS }), held.map((event) => event.name)]).toEqual([
      { ok: true, data: { deleted: 1, complete: true } },
      ["kept"],
    ]);
  });

  it("refuses an eventTtlMs a millisecond under thirty days before any statement", async () => {
    const [client, db] = createFakeStoreClient();
    await expect(purgeAuthClientEvents(client, AT, { eventTtlMs: 2_591_999_999 })).rejects.toThrow(
      "purgeAuthClientEvents: eventTtlMs is 2591999999, below the 2592000000-millisecond floor — a record kept under thirty days is gone before an administrator reviews a change they did not make.",
    );
    expect(db.calls).toEqual([]);
  });

  it("purges a backlog larger than one step in further steps of the same bound, until a step comes back short", async () => {
    const held = Array.from({ length: 2_500 }, (_, index) => ({ name: `e${index}`, id: mintedAt(AT - 400 * DAY_MS + index) }));
    const [client, db] = purgingClient(held);
    expect([await purgeAuthClientEvents(client, AT), held.length, db.calls.length]).toEqual([
      { ok: true, data: { deleted: 2_500, complete: true } },
      0,
      3,
    ]);
  });

  it("stops at eight full steps and reports the purge incomplete, leaving the rest for the next run", async () => {
    const [client, db] = createFakeStoreClient(() => Array.from({ length: 1000 }, (_, index) => ({ rowid: index + 1 })));
    expect([await purgeAuthClientEvents(client, AT), db.calls.length]).toEqual([{ ok: true, data: { deleted: 8_000, complete: false } }, 8]);
  });

  it("surfaces a D1 failure as a `clientEvents.purge` AuthStoreError, not an ephemera one, rather than throwing into a scheduled handler", async () => {
    expect(storeFailureOf(await purgeAuthClientEvents(createFakeFailingStoreClient(), AT))).toEqual(["unavailable", "clientEvents.purge"]);
  });
});
