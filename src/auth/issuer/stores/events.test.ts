import { describe, expect, it } from "bun:test";

import { sql } from "../../../storage/db/sql";
import { convertUuidToBytes, createUuidv7Bytes, generateUuidv7 } from "../../../storage/db/uuid";
import { authClientEventStatement, createAuthClientEventStore, purgeAuthClientEvents } from "./events";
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
