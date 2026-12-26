import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createD1Client } from "../../../storage/db/client";
import { convertUuidToBytes } from "../../../storage/db/uuid";
import { nullLogger } from "../../../testing/context";
import { openBunD1 } from "../../../testing/d1/bun";
import type { TestD1 } from "../../../testing/d1/bun";
import type { AuthClientInput, AuthClientStore } from "../types";
import { createAuthClientStore, isSameClientList } from "./clients";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
const CLIENT_EVENT = "INSERT INTO auth_client_events (id, client_id, user_id, admin_id, action, at) SELECT ?, ?, ?, ?, ?, ? WHERE";
const ACTING = "EXISTS (SELECT 1 FROM auth_users AS acting WHERE acting.id = ? AND acting.is_admin = 1 AND acting.deactivated_at IS NULL)";
const PRESENT = "SELECT id FROM auth_clients WHERE id = ?";
const URIS_DIFFER = "(redirect_uris != ? OR post_logout_uris != ?)";
const ACCESS_DIFFERS = "(access_policy != ? OR default_role IS NOT ?)";
const ACCEPTED =
  "NOT EXISTS (SELECT 1 FROM auth_clients AS listing WHERE listing.id = ? AND listing.roles <> '[]' AND NOT EXISTS (SELECT 1 FROM json_each(listing.roles) WHERE value = ?))";
const PROBE = `SELECT ${ACTING} AS acting`;
const admitted = () => [{ acting: 1 }];
const clientFound = () => [{ id: convertUuidToBytes(CLIENT_ID) }];

function stampAt(at: number) {
  return { at, adminId: null };
}
const fixedSecret = new Uint8Array(32).fill(3);
const fixedPrevious = new Uint8Array(32).fill(4);
const INPUT: AuthClientInput = {
  slug: "notes",
  name: "Notes",
  redirectUris: ["https://notes.example.test/auth/callback"],
  postLogoutUris: ["https://notes.example.test/"],
  secretHash: fixedSecret,
  access: { policy: "invite" },
};

function clientRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(CLIENT_ID),
    slug: "notes",
    name: "Notes",
    redirect_uris: JSON.stringify(INPUT.redirectUris),
    post_logout_uris: JSON.stringify(INPUT.postLogoutUris),
    secret_hash: fixedSecret,
    previous_secret_hash: fixedPrevious,
    disabled_at: null,
    access_policy: "invite",
    default_role: null,
    roles: "[]",
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

describe("createAuthClientStore — create", () => {
  it("inserts the client with a fresh 16-byte id and its URI lists as JSON, answering the client it wrote", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create(INPUT, stampAt(1_000));
    const params = db.calls[0]?.params ?? [];
    expect([statementsOf(db), (params[0] as Uint8Array).length, params.slice(1)]).toEqual([
      [
        "INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, access_policy, default_role, roles, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE 1",
        `${CLIENT_EVENT} 1`,
      ],
      16,
      ["notes", "Notes", JSON.stringify(INPUT.redirectUris), JSON.stringify(INPUT.postLogoutUris), fixedSecret, "invite", null, "[]", 1_000, 1_000],
    ]);
    expect(created.ok && { ...created.data, id: "" }).toEqual({
      id: "",
      slug: "notes",
      name: "Notes",
      redirectUris: INPUT.redirectUris,
      postLogoutUris: INPUT.postLogoutUris,
      secretHash: fixedSecret,
      previousSecretHash: null,
      disabledAt: null,
      access: { policy: "invite" },
      roles: [],
      createdAt: 1_000,
      updatedAt: 1_000,
    });
  });

  it("binds an open client's policy and default role, answering the access it wrote", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create({ ...INPUT, access: { policy: "open", defaultRole: "member" } }, stampAt(1_000));
    expect([db.calls[0]?.params.slice(6), created.ok && created.data.access]).toEqual([
      ["open", "member", "[]", 1_000, 1_000],
      { policy: "open", defaultRole: "member" },
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(createFakeFailingStoreClient()).create(INPUT, stampAt(1_000)))).toEqual([
      "unavailable",
      "clients.create",
    ]);
  });

  it("registers under the id the input names, binding its bytes and answering it", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create({ ...INPUT, id: CLIENT_ID }, stampAt(1_000));
    expect([db.calls[0]?.params[0], created.ok && created.data.id]).toEqual([convertUuidToBytes(CLIENT_ID), CLIENT_ID]);
  });

  it.each(["not-a-uuid", "", "01920000-0000-7000-8000-00000000000", "01920000000070008000000000000001"])(
    "refuses the id %p as `invalid`, issuing no statement",
    async (id) => {
      const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
      const created = await createAuthClientStore(client).create({ ...INPUT, id }, stampAt(1_000));
      expect([storeFailureOf(created), db.calls]).toEqual([["invalid", "clients.create"], []]);
    },
  );

  describe("over the issuer schema in SQLite", () => {
    let sqlite: TestD1;
    let root: string;

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), "forge-issuer-clients-"));
      mkdirSync(join(root, "migrations"));
      writeFileSync(join(root, "migrations", "0001_auth.sql"), readFileSync(new URL("../../schema.sql", import.meta.url)));
      writeFileSync(join(root, "migrations", "0002_auth_issuer.sql"), readFileSync(new URL("../schema.sql", import.meta.url)));
      sqlite = await openBunD1({ root, migrations: "migrations" });
    });

    afterAll(async () => {
      await sqlite.dispose();
      rmSync(root, { recursive: true, force: true });
    });

    it("refuses a second client under a held id as a `conflict` on the primary key, keeping the first", async () => {
      await sqlite.reset();
      const store = createAuthClientStore(createD1Client(sqlite.binding, { logger: nullLogger }));
      const first = await store.create({ ...INPUT, id: CLIENT_ID }, stampAt(1_000));
      const second = await store.create({ ...INPUT, id: CLIENT_ID, slug: "books" }, stampAt(2_000));
      expect([
        first.ok,
        !second.ok && [second.error.code, second.error.operation, second.error.constraint],
        await sqlite.rows("SELECT slug FROM auth_clients"),
      ]).toEqual([true, ["conflict", "clients.create", "auth_clients.id"], [{ slug: "notes" }]]);
    });

    const OPEN = { policy: "open", defaultRole: "member" } as const;
    const URIS = { redirectUris: ["https://moved.example.test/cb"], postLogoutUris: [] };

    it.each([
      { name: "setUris", action: "client-updated", write: (store: AuthClientStore, at: number) => store.setUris(CLIENT_ID, URIS, stampAt(at)) },
      {
        name: "setAccess",
        action: "client-access-changed",
        write: (store: AuthClientStore, at: number) => store.setAccess(CLIENT_ID, OPEN, stampAt(at)),
        answer: "written",
      },
      {
        name: "setRoles",
        action: "client-roles-changed",
        write: (store: AuthClientStore, at: number) => store.setRoles(CLIENT_ID, ["admin", "member"], stampAt(at)),
        answer: { status: "written" },
      },
      {
        name: "setDisabled(true)",
        action: "client-disabled",
        write: (store: AuthClientStore, at: number) => store.setDisabled(CLIENT_ID, true, stampAt(at)),
      },
      {
        name: "setDisabled(false)",
        action: "client-enabled",
        write: (store: AuthClientStore, at: number) => store.setDisabled(CLIENT_ID, false, stampAt(at)),
        before: (store: AuthClientStore) => store.setDisabled(CLIENT_ID, true, stampAt(1_500)),
      },
      {
        name: "retirePreviousSecret",
        action: "secret-retired",
        write: (store: AuthClientStore, at: number) => store.retirePreviousSecret(CLIENT_ID, stampAt(at)),
        before: (store: AuthClientStore) => store.rotateSecret(CLIENT_ID, fixedPrevious, stampAt(1_500)),
      },
    ])("$name repeated answers as the first did, recording no second `$action` and keeping the client as the first left it", async (row) => {
      await sqlite.reset();
      const store = createAuthClientStore(createD1Client(sqlite.binding, { logger: nullLogger }));
      await store.create({ ...INPUT, id: CLIENT_ID }, stampAt(1_000));
      await row.before?.(store);
      const first = await row.write(store, 2_000);
      const held = await store.findById(CLIENT_ID);
      const second = await row.write(store, 3_000);
      expect({
        outcomes: [first, second],
        stamped: held.ok && held.data?.updatedAt,
        after: await store.findById(CLIENT_ID),
        events: await sqlite.rows(`SELECT at FROM auth_client_events WHERE action = '${row.action}'`),
      }).toEqual({
        outcomes: [
          { ok: true, data: row.answer ?? true },
          { ok: true, data: row.answer ?? true },
        ],
        stamped: 2_000,
        after: held,
        events: [{ at: 2_000 }],
      });
    });

    const register = async (access: AuthClientInput["access"], roles: readonly string[]) => {
      await sqlite.reset();
      const store = createAuthClientStore(createD1Client(sqlite.binding, { logger: nullLogger }));
      const created = await store.create({ ...INPUT, id: CLIENT_ID, access, roles }, stampAt(1_000));
      return { store, created };
    };
    const rolesOf = async (store: AuthClientStore) => {
      const found = await store.findById(CLIENT_ID);
      return found.ok && found.data?.roles;
    };
    const changesOf = () => sqlite.rows("SELECT action FROM auth_client_events WHERE action <> 'client-created'");

    it("registers the roles named, and refuses a default role they leave out as `invalid`", async () => {
      const listed = await register(OPEN, ["admin", "member"]);
      expect([listed.created.ok && listed.created.data.roles, await rolesOf(listed.store)]).toEqual([
        ["admin", "member"],
        ["admin", "member"],
      ]);
      const refused = await register(OPEN, ["admin"]);
      expect([storeFailureOf(refused.created), await sqlite.rows("SELECT slug FROM auth_clients")]).toEqual([["invalid", "clients.create"], []]);
    });

    it("keeps a list leaving out the default role, naming it and recording nothing, and takes one holding it or none", async () => {
      const { store } = await register(OPEN, []);
      const refused = await store.setRoles(CLIENT_ID, ["admin"], stampAt(2_000));
      expect([refused, await rolesOf(store), await changesOf()]).toEqual([
        { ok: true, data: { status: "roles-in-use", inUse: ["member"] } },
        [],
        [],
      ]);
      const outcomes = [
        await store.setRoles(CLIENT_ID, ["admin", "member"], stampAt(2_000)),
        await store.setRoles(CLIENT_ID, [], stampAt(3_000)),
        await store.setRoles(crypto.randomUUID(), ["admin"], stampAt(3_000)),
        await store.setRoles("notes", ["admin"], stampAt(3_000)),
      ];
      expect([outcomes.map((outcome) => outcome.ok && outcome.data.status), await rolesOf(store), await changesOf()]).toEqual([
        ["written", "written", "not-found", "not-found"],
        [],
        [{ action: "client-roles-changed" }, { action: "client-roles-changed" }],
      ]);
    });

    it("answers `true` and records nothing when a client holding no previous secret has it retired", async () => {
      await sqlite.reset();
      const store = createAuthClientStore(createD1Client(sqlite.binding, { logger: nullLogger }));
      await store.create({ ...INPUT, id: CLIENT_ID }, stampAt(1_000));
      const retired = await store.retirePreviousSecret(CLIENT_ID, stampAt(2_000));
      expect([retired, await sqlite.rows("SELECT action FROM auth_client_events")]).toEqual([
        { ok: true, data: true },
        [{ action: "client-created" }],
      ]);
    });
  });
});

describe("createAuthClientStore — reads", () => {
  it("maps every column of a row, both secret slots included", async () => {
    const [client] = createFakeStoreClient(() => [clientRow()]);
    expect(await createAuthClientStore(client).findById(CLIENT_ID)).toEqual({
      ok: true,
      data: {
        id: CLIENT_ID,
        slug: "notes",
        name: "Notes",
        redirectUris: INPUT.redirectUris,
        postLogoutUris: INPUT.postLogoutUris,
        secretHash: fixedSecret,
        previousSecretHash: fixedPrevious,
        disabledAt: null,
        access: { policy: "invite" },
        roles: [],
        createdAt: 1_000,
        updatedAt: 2_000,
      },
    });
  });

  it.each([
    { name: "an invite client", columns: { access_policy: "invite", default_role: null }, access: { policy: "invite" } },
    { name: "an invite client holding a stray role", columns: { access_policy: "invite", default_role: "member" }, access: { policy: "invite" } },
    { name: "an open client", columns: { access_policy: "open", default_role: "member" }, access: { policy: "open", defaultRole: "member" } },
  ])("reads $name's access", async ({ columns, access }) => {
    const [client] = createFakeStoreClient(() => [clientRow(columns)]);
    const found = await createAuthClientStore(client).findById(CLIENT_ID);
    expect(found.ok && found.data?.access).toEqual(access);
  });

  it.each([
    { name: "an open client with no default role", columns: { access_policy: "open", default_role: null } },
    { name: "a policy neither open nor invite", columns: { access_policy: "public", default_role: "member" } },
  ])("reports $name as `unavailable` rather than guessing who may sign in", async ({ columns }) => {
    const [client] = createFakeStoreClient(() => [clientRow(columns)]);
    expect(storeFailureOf(await createAuthClientStore(client).findById(CLIENT_ID))).toEqual(["unavailable", "clients.findById"]);
  });

  it("answers `null` for an id that is not a UUID without reading", async () => {
    const [client, db] = createFakeStoreClient(() => [clientRow()]);
    expect([await createAuthClientStore(client).findById("notes"), db.calls.length]).toEqual([{ ok: true, data: null }, 0]);
  });

  it("finds a client by its slug", async () => {
    const [client, db] = createFakeStoreClient(() => [clientRow({ previous_secret_hash: null })]);
    const found = await createAuthClientStore(client).findBySlug("notes");
    expect([statementsOf(db), found.ok && found.data?.previousSecretHash]).toEqual([["SELECT * FROM auth_clients WHERE slug = ? LIMIT 1"], null]);
  });

  it("reports a URI list that is not a JSON array of strings as `unavailable`", async () => {
    const [client] = createFakeStoreClient(() => [clientRow({ redirect_uris: "[1]" })]);
    expect(storeFailureOf(await createAuthClientStore(client).findBySlug("notes"))).toEqual(["unavailable", "clients.findBySlug"]);
  });

  it("lists by slug, after the slug a page names", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    const store = createAuthClientStore(client);
    await store.list();
    await store.list({ after: "notes", limit: 5 });
    expect([statementsOf(db), db.calls.map((call) => call.params)]).toEqual([
      ["SELECT * FROM auth_clients ORDER BY slug LIMIT ?", "SELECT * FROM auth_clients WHERE slug > ? ORDER BY slug LIMIT ?"],
      [[50], ["notes", 5]],
    ]);
  });
});

describe("createAuthClientStore — updates", () => {
  it("rotates by moving the current hash into the previous slot in the same statement, only while that slot is empty", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientStore(client).rotateSecret(CLIENT_ID, fixedSecret, stampAt(3_000))).toEqual({ ok: true, data: "changed" });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      [
        "UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ?, updated_at = ? WHERE id = ? AND previous_secret_hash IS NULL AND 1",
        `${CLIENT_EVENT} changes() > 0`,
      ],
      [fixedSecret, 3_000, convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("refuses a rotation as `previous-secret-live` when the guarded update matched nothing but the client exists", async () => {
    const [client, db] = createFakeStoreClient(() => [{ id: convertUuidToBytes(CLIENT_ID) }], { rowsWritten: () => 0 });
    expect([await createAuthClientStore(client).rotateSecret(CLIENT_ID, fixedSecret, stampAt(3_000)), statementsOf(db).slice(2)]).toEqual([
      { ok: true, data: "previous-secret-live" },
      ["SELECT id FROM auth_clients WHERE id = ? LIMIT 1"],
    ]);
  });

  it("answers a rotation of an unknown client `not-found`, and of an id that is not a UUID without reading", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    const outcomes = [await store.rotateSecret(CLIENT_ID, fixedSecret, stampAt(1)), await store.rotateSecret("notes", fixedSecret, stampAt(1))];
    expect([...outcomes, db.calls.filter((call) => !call.sql.includes("auth_client_events")).map((call) => call.params.at(-1))]).toEqual([
      { ok: true, data: "not-found" },
      { ok: true, data: "not-found" },
      [convertUuidToBytes(CLIENT_ID), convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("retires the previous slot, replaces the URI lists, and stamps or clears `disabled_at`", async () => {
    const [client, db] = createFakeStoreClient(clientFound, { rowsWritten: () => 1 });
    const store = createAuthClientStore(client);
    await store.retirePreviousSecret(CLIENT_ID, stampAt(3_000));
    await store.setUris(CLIENT_ID, { redirectUris: ["https://a.test/cb"], postLogoutUris: [] }, stampAt(3_000));
    await store.setDisabled(CLIENT_ID, false, stampAt(4_000));
    const updates = db.calls.filter((call) => call.sql.startsWith("UPDATE"));
    const key = convertUuidToBytes(CLIENT_ID);
    expect([statementsOf(db), updates.map((call) => call.params)]).toEqual([
      [
        "UPDATE auth_clients SET previous_secret_hash = NULL, updated_at = ? WHERE id = ? AND previous_secret_hash IS NOT NULL AND 1",
        `${CLIENT_EVENT} changes() > 0`,
        PRESENT,
        `UPDATE auth_clients SET redirect_uris = ?, post_logout_uris = ?, updated_at = ? WHERE id = ? AND ${URIS_DIFFER} AND 1`,
        `${CLIENT_EVENT} changes() > 0`,
        PRESENT,
        "UPDATE auth_clients SET disabled_at = NULL, updated_at = ? WHERE id = ? AND disabled_at IS NOT NULL AND 1",
        `${CLIENT_EVENT} changes() > 0`,
        PRESENT,
      ],
      [
        [3_000, key],
        ['["https://a.test/cb"]', "[]", 3_000, key, '["https://a.test/cb"]', "[]"],
        [4_000, key],
      ],
    ]);
  });

  it("replaces an app's access, binding an open client's role and NULL for an invite client", async () => {
    const [client, db] = createFakeStoreClient(() => [{ accepted: 1 }], { rowsWritten: () => 1 });
    const store = createAuthClientStore(client);
    const outcomes = [
      await store.setAccess(CLIENT_ID, { policy: "open", defaultRole: "member" }, stampAt(5_000)),
      await store.setAccess(CLIENT_ID, { policy: "invite" }, stampAt(6_000)),
    ];
    const updates = db.calls.filter((call) => call.sql.trimStart().startsWith("UPDATE"));
    expect([outcomes, updates.map((call) => call.sql.replace(/\s+/g, " ").trim()), updates.map((call) => call.params)]).toEqual([
      [
        { ok: true, data: "written" },
        { ok: true, data: "written" },
      ],
      [
        `UPDATE auth_clients SET access_policy = ?, default_role = ?, updated_at = ? WHERE id = ? AND ${ACCESS_DIFFERS} AND ${ACCEPTED} AND 1`,
        `UPDATE auth_clients SET access_policy = ?, default_role = ?, updated_at = ? WHERE id = ? AND ${ACCESS_DIFFERS} AND 1 AND 1`,
      ],
      [
        ["open", "member", 5_000, convertUuidToBytes(CLIENT_ID), "open", "member", convertUuidToBytes(CLIENT_ID), "member"],
        ["invite", null, 6_000, convertUuidToBytes(CLIENT_ID), "invite", null],
      ],
    ]);
  });

  it("answers `not-found` to an access change for an unknown client, and for an id that is not a UUID without writing", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    const outcomes = [
      await store.setAccess(CLIENT_ID, { policy: "invite" }, stampAt(1)),
      await store.setAccess("notes", { policy: "invite" }, stampAt(1)),
    ];
    expect([...outcomes, db.calls.length]).toEqual([{ ok: true, data: "not-found" }, { ok: true, data: "not-found" }, 4]);
  });

  it("surfaces a D1 failure of an access change as one AuthStoreError naming the operation", async () => {
    expect(
      storeFailureOf(await createAuthClientStore(createFakeFailingStoreClient()).setAccess(CLIENT_ID, { policy: "invite" }, stampAt(1))),
    ).toEqual(["unavailable", "clients.setAccess"]);
  });

  it("deletes every session the client holds in the batch that disables it, so enabling it again revives none", async () => {
    const [client, db] = createFakeStoreClient(clientFound, { rowsWritten: () => 1 });
    const batch = spyOn(db, "batch");
    expect(await createAuthClientStore(client).setDisabled(CLIENT_ID, true, stampAt(3_000))).toEqual({ ok: true, data: true });
    const writes = db.calls.filter((call) => !call.sql.includes("auth_client_events"));
    expect([statementsOf(db), writes.map((call) => call.params), batch.mock.calls.map(([statements]) => statements.length)]).toEqual([
      [
        "UPDATE auth_clients SET disabled_at = ?, updated_at = ? WHERE id = ? AND disabled_at IS NULL AND 1",
        `${CLIENT_EVENT} changes() > 0`,
        PRESENT,
        "DELETE FROM auth_client_sessions WHERE client_id = ? AND 1",
      ],
      [[3_000, 3_000, convertUuidToBytes(CLIENT_ID)], [convertUuidToBytes(CLIENT_ID)], [convertUuidToBytes(CLIENT_ID)]],
      [4],
    ]);
  });

  it("answers `false` for an unknown client, and for an id that is not a UUID without writing", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    const outcomes = [await store.setDisabled(CLIENT_ID, true, stampAt(1)), await store.setDisabled("notes", true, stampAt(1))];
    const writes = db.calls.filter((call) => !call.sql.includes("auth_client_events"));
    expect([...outcomes, writes.map((call) => call.params.at(-1))]).toEqual([
      { ok: true, data: false },
      { ok: true, data: false },
      [convertUuidToBytes(CLIENT_ID), convertUuidToBytes(CLIENT_ID), convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(createFakeFailingStoreClient()).rotateSecret(CLIENT_ID, fixedSecret, stampAt(1)))).toEqual([
      "unavailable",
      "clients.rotateSecret",
    ]);
  });
});

describe("createAuthClientStore — client events", () => {
  const ADMIN_ID = "01920000-0000-7000-8000-00000000000a";
  const adminKey = convertUuidToBytes(ADMIN_ID);
  const clientKey = convertUuidToBytes(CLIENT_ID);
  const byAdmin = { at: 7_000, adminId: ADMIN_ID };
  const URIS = { redirectUris: ["https://a.test/cb"], postLogoutUris: [] };
  const MALFORMED = { at: 1, adminId: "ada" };

  it("records `client-created` beside the insert, naming the id it wrote and the stamp's administrator, under the insert's own guard", async () => {
    const [client, db] = createFakeStoreClient(admitted, { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create(INPUT, byAdmin);
    const [insert, event] = db.calls;
    expect([statementsOf(db)[1], event?.params, event?.params[1] === insert?.params[0], created.ok && created.data.id]).toEqual([
      `${CLIENT_EVENT} ${ACTING}`,
      [expect.any(Uint8Array), insert?.params[0], null, adminKey, "client-created", 7_000, adminKey],
      true,
      expect.any(String),
    ]);
  });

  it.each([
    {
      name: "setUris",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setUris(CLIENT_ID, URIS, byAdmin),
      action: "client-updated",
      update: `UPDATE auth_clients SET redirect_uris = ?, post_logout_uris = ?, updated_at = ? WHERE id = ? AND ${URIS_DIFFER} AND ${ACTING}`,
    },
    {
      name: "rotateSecret",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.rotateSecret(CLIENT_ID, fixedSecret, byAdmin),
      action: "secret-rotated",
      update: `UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ?, updated_at = ? WHERE id = ? AND previous_secret_hash IS NULL AND ${ACTING}`,
    },
    {
      name: "retirePreviousSecret",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.retirePreviousSecret(CLIENT_ID, byAdmin),
      action: "secret-retired",
      update: `UPDATE auth_clients SET previous_secret_hash = NULL, updated_at = ? WHERE id = ? AND previous_secret_hash IS NOT NULL AND ${ACTING}`,
    },
    {
      name: "setDisabled(false)",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setDisabled(CLIENT_ID, false, byAdmin),
      action: "client-enabled",
      update: `UPDATE auth_clients SET disabled_at = NULL, updated_at = ? WHERE id = ? AND disabled_at IS NOT NULL AND ${ACTING}`,
    },
    {
      name: "setAccess",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setAccess(CLIENT_ID, { policy: "invite" }, byAdmin),
      action: "client-access-changed",
      update: `UPDATE auth_clients SET access_policy = ?, default_role = ?, updated_at = ? WHERE id = ? AND ${ACCESS_DIFFERS} AND 1 AND ${ACTING}`,
    },
  ])("$name records `$action` directly after its update, guarded on the update having changed a row", async ({ name, write, action, update }) => {
    const [client, db] = createFakeStoreClient(admitted, { rowsWritten: () => 1 });
    const batch = spyOn(db, "batch");
    await write(createAuthClientStore(client));
    expect([statementsOf(db), db.calls[1]?.params, batch.mock.calls.length]).toEqual([
      [
        update,
        `${CLIENT_EVENT} changes() > 0`,
        ...(name === "rotateSecret" ? [] : [PRESENT]),
        ...(name === "setAccess" ? ["SELECT 1 AS accepted"] : []),
        PROBE,
      ],
      [expect.any(Uint8Array), clientKey, null, adminKey, action, 7_000],
      1,
    ]);
  });

  it("setDisabled(true) records `client-disabled` between the update and the session sweep, so its guard reads the update", async () => {
    const [client, db] = createFakeStoreClient(admitted, { rowsWritten: () => 1 });
    await createAuthClientStore(client).setDisabled(CLIENT_ID, true, byAdmin);
    expect([statementsOf(db), db.calls[1]?.params]).toEqual([
      [
        `UPDATE auth_clients SET disabled_at = ?, updated_at = ? WHERE id = ? AND disabled_at IS NULL AND ${ACTING}`,
        `${CLIENT_EVENT} changes() > 0`,
        PRESENT,
        `DELETE FROM auth_client_sessions WHERE client_id = ? AND ${ACTING}`,
        PROBE,
      ],
      [expect.any(Uint8Array), clientKey, null, adminKey, "client-disabled", 7_000],
    ]);
  });

  it.each([
    { name: "create", write: (store: ReturnType<typeof createAuthClientStore>) => store.create(INPUT, MALFORMED), operation: "clients.create" },
    {
      name: "setUris",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setUris(CLIENT_ID, URIS, MALFORMED),
      operation: "clients.setUris",
    },
    {
      name: "rotateSecret",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.rotateSecret(CLIENT_ID, fixedSecret, MALFORMED),
      operation: "clients.rotateSecret",
    },
    {
      name: "retirePreviousSecret",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.retirePreviousSecret(CLIENT_ID, MALFORMED),
      operation: "clients.retirePreviousSecret",
    },
    {
      name: "setDisabled(true)",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setDisabled(CLIENT_ID, true, MALFORMED),
      operation: "clients.setDisabled",
    },
    {
      name: "setDisabled(false)",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setDisabled(CLIENT_ID, false, MALFORMED),
      operation: "clients.setDisabled",
    },
    {
      name: "setAccess",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setAccess(CLIENT_ID, { policy: "invite" }, MALFORMED),
      operation: "clients.setAccess",
    },
    {
      name: "setRoles",
      write: (store: ReturnType<typeof createAuthClientStore>) => store.setRoles(CLIENT_ID, [], MALFORMED),
      operation: "clients.setRoles",
    },
  ])("$name answers a stamp whose administrator id is not a UUID as `forbidden`, sending no statement", async ({ write, operation }) => {
    const [client, db] = createFakeStoreClient(() => [{ id: clientKey }], { rowsWritten: () => 1 });
    const outcome = await write(createAuthClientStore(client));
    expect([storeFailureOf(outcome), db.calls]).toEqual([["forbidden", operation], []]);
  });
});

describe("isSameClientList", () => {
  const [a, b] = ["https://a.test/cb", "https://b.test/cb"] as const;
  it.each([
    ["the same entries in order", [a, b], true],
    ["one entry changed", [a, `${b}2`], false],
    ["the same entries in another order", [b, a], false],
    ["an entry fewer", [a], false],
    ["an entry more", [a, b, a], false],
  ])("answers for %s", (_label, wanted, expected) => {
    expect(isSameClientList([a, b], wanted)).toBe(expected);
  });
});
