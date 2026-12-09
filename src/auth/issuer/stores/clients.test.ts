import { describe, expect, it, spyOn } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import type { AuthClientInput } from "../types";
import { createAuthClientStore } from "./clients";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
const fixedSecret = new Uint8Array(32).fill(3);
const fixedPrevious = new Uint8Array(32).fill(4);
const INPUT: AuthClientInput = {
  slug: "notes",
  name: "Notes",
  redirectUris: ["https://notes.example.test/auth/callback"],
  postLogoutUris: ["https://notes.example.test/"],
  secretHash: fixedSecret,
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
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

describe("createAuthClientStore — create", () => {
  it("inserts the client with a fresh 16-byte id and its URI lists as JSON, answering the client it wrote", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create(INPUT, 1_000);
    const params = db.calls[0]?.params ?? [];
    expect([statementsOf(db), (params[0] as Uint8Array).length, params.slice(1)]).toEqual([
      [
        "INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ],
      16,
      ["notes", "Notes", JSON.stringify(INPUT.redirectUris), JSON.stringify(INPUT.postLogoutUris), fixedSecret, 1_000, 1_000],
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
      createdAt: 1_000,
      updatedAt: 1_000,
    });
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(createFakeFailingStoreClient()).create(INPUT, 1_000))).toEqual([
      "unavailable",
      "clients.create",
    ]);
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
        createdAt: 1_000,
        updatedAt: 2_000,
      },
    });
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
    expect(await createAuthClientStore(client).rotateSecret(CLIENT_ID, fixedSecret, 3_000)).toEqual({ ok: true, data: "changed" });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      ["UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ?, updated_at = ? WHERE id = ? AND previous_secret_hash IS NULL"],
      [fixedSecret, 3_000, convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("refuses a rotation as `previous-secret-live` when the guarded update matched nothing but the client exists", async () => {
    const [client, db] = createFakeStoreClient(() => [{ id: convertUuidToBytes(CLIENT_ID) }], { rowsWritten: () => 0 });
    expect([await createAuthClientStore(client).rotateSecret(CLIENT_ID, fixedSecret, 3_000), statementsOf(db).slice(1)]).toEqual([
      { ok: true, data: "previous-secret-live" },
      ["SELECT id FROM auth_clients WHERE id = ? LIMIT 1"],
    ]);
  });

  it("answers a rotation of an unknown client `not-found`, and of an id that is not a UUID without reading", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    const outcomes = [await store.rotateSecret(CLIENT_ID, fixedSecret, 1), await store.rotateSecret("notes", fixedSecret, 1)];
    expect([...outcomes, db.calls.map((call) => call.params.at(-1))]).toEqual([
      { ok: true, data: "not-found" },
      { ok: true, data: "not-found" },
      [convertUuidToBytes(CLIENT_ID), convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("retires the previous slot, replaces the URI lists, and stamps or clears `disabled_at`", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const store = createAuthClientStore(client);
    await store.retirePreviousSecret(CLIENT_ID, 3_000);
    await store.setUris(CLIENT_ID, { redirectUris: ["https://a.test/cb"], postLogoutUris: [] }, 3_000);
    await store.setDisabled(CLIENT_ID, false, 4_000);
    expect([statementsOf(db), db.calls.map((call) => call.params.slice(0, -1))]).toEqual([
      [
        "UPDATE auth_clients SET previous_secret_hash = NULL, updated_at = ? WHERE id = ?",
        "UPDATE auth_clients SET redirect_uris = ?, post_logout_uris = ?, updated_at = ? WHERE id = ?",
        "UPDATE auth_clients SET disabled_at = NULL, updated_at = ? WHERE id = ?",
      ],
      [[3_000], ['["https://a.test/cb"]', "[]", 3_000], [4_000]],
    ]);
  });

  it("deletes every session the client holds in the batch that disables it, so enabling it again revives none", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 1 });
    const batch = spyOn(db, "batch");
    expect(await createAuthClientStore(client).setDisabled(CLIENT_ID, true, 3_000)).toEqual({ ok: true, data: true });
    expect([statementsOf(db), db.calls.map((call) => call.params), batch.mock.calls.map(([statements]) => statements.length)]).toEqual([
      ["UPDATE auth_clients SET disabled_at = ?, updated_at = ? WHERE id = ?", "DELETE FROM auth_client_sessions WHERE client_id = ?"],
      [[3_000, 3_000, convertUuidToBytes(CLIENT_ID)], [convertUuidToBytes(CLIENT_ID)]],
      [2],
    ]);
  });

  it("answers `false` for an unknown client, and for an id that is not a UUID without writing", async () => {
    const [client, db] = createFakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    const outcomes = [await store.setDisabled(CLIENT_ID, true, 1), await store.setDisabled("notes", true, 1)];
    expect([...outcomes, db.calls.map((call) => call.params.at(-1))]).toEqual([
      { ok: true, data: false },
      { ok: true, data: false },
      [convertUuidToBytes(CLIENT_ID), convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(createFakeFailingStoreClient()).rotateSecret(CLIENT_ID, fixedSecret, 1))).toEqual([
      "unavailable",
      "clients.rotateSecret",
    ]);
  });
});
