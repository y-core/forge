import { describe, expect, it } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import type { AuthClientInput } from "../types";
import { createAuthClientStore } from "./clients";
import { failingStoreClient, fakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";

const CLIENT_ID = "01920000-0000-7000-8000-000000000001";
const SECRET = new Uint8Array(32).fill(3);
const PREVIOUS = new Uint8Array(32).fill(4);
const INPUT: AuthClientInput = {
  slug: "notes",
  name: "Notes",
  redirectUris: ["https://notes.example.test/auth/callback"],
  postLogoutUris: ["https://notes.example.test/"],
  secretHash: SECRET,
};

function clientRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: convertUuidToBytes(CLIENT_ID),
    slug: "notes",
    name: "Notes",
    redirect_uris: JSON.stringify(INPUT.redirectUris),
    post_logout_uris: JSON.stringify(INPUT.postLogoutUris),
    secret_hash: SECRET,
    previous_secret_hash: PREVIOUS,
    disabled_at: null,
    created_at: 1_000,
    updated_at: 2_000,
    ...overrides,
  };
}

describe("createAuthClientStore — create", () => {
  it("inserts the client with a fresh 16-byte id and its URI lists as JSON, answering the client it wrote", async () => {
    const [client, db] = fakeStoreClient(() => [], { rowsWritten: () => 1 });
    const created = await createAuthClientStore(client).create(INPUT, 1_000);
    const params = db.calls[0]?.params ?? [];
    expect([statementsOf(db), (params[0] as Uint8Array).length, params.slice(1)]).toEqual([
      [
        "INSERT INTO auth_clients (id, slug, name, redirect_uris, post_logout_uris, secret_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ],
      16,
      ["notes", "Notes", JSON.stringify(INPUT.redirectUris), JSON.stringify(INPUT.postLogoutUris), SECRET, 1_000, 1_000],
    ]);
    expect(created.ok && { ...created.data, id: "" }).toEqual({
      id: "",
      slug: "notes",
      name: "Notes",
      redirectUris: INPUT.redirectUris,
      postLogoutUris: INPUT.postLogoutUris,
      secretHash: SECRET,
      previousSecretHash: null,
      disabledAt: null,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(failingStoreClient()).create(INPUT, 1_000))).toEqual(["unavailable", "clients.create"]);
  });
});

describe("createAuthClientStore — reads", () => {
  it("maps every column of a row, both secret slots included", async () => {
    const [client] = fakeStoreClient(() => [clientRow()]);
    expect(await createAuthClientStore(client).findById(CLIENT_ID)).toEqual({
      ok: true,
      data: {
        id: CLIENT_ID,
        slug: "notes",
        name: "Notes",
        redirectUris: INPUT.redirectUris,
        postLogoutUris: INPUT.postLogoutUris,
        secretHash: SECRET,
        previousSecretHash: PREVIOUS,
        disabledAt: null,
        createdAt: 1_000,
        updatedAt: 2_000,
      },
    });
  });

  it("answers `null` for an id that is not a UUID without reading", async () => {
    const [client, db] = fakeStoreClient(() => [clientRow()]);
    expect([await createAuthClientStore(client).findById("notes"), db.calls.length]).toEqual([{ ok: true, data: null }, 0]);
  });

  it("finds a client by its slug", async () => {
    const [client, db] = fakeStoreClient(() => [clientRow({ previous_secret_hash: null })]);
    const found = await createAuthClientStore(client).findBySlug("notes");
    expect([statementsOf(db), found.ok && found.data?.previousSecretHash]).toEqual([["SELECT * FROM auth_clients WHERE slug = ? LIMIT 1"], null]);
  });

  it("reports a URI list that is not a JSON array of strings as `unavailable`", async () => {
    const [client] = fakeStoreClient(() => [clientRow({ redirect_uris: "[1]" })]);
    expect(storeFailureOf(await createAuthClientStore(client).findBySlug("notes"))).toEqual(["unavailable", "clients.findBySlug"]);
  });

  it("lists by slug, after the slug a page names", async () => {
    const [client, db] = fakeStoreClient(() => []);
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
    const [client, db] = fakeStoreClient(() => [], { rowsWritten: () => 1 });
    expect(await createAuthClientStore(client).rotateSecret(CLIENT_ID, SECRET, 3_000)).toEqual({ ok: true, data: "changed" });
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      ["UPDATE auth_clients SET previous_secret_hash = secret_hash, secret_hash = ?, updated_at = ? WHERE id = ? AND previous_secret_hash IS NULL"],
      [SECRET, 3_000, convertUuidToBytes(CLIENT_ID)],
    ]);
  });

  it("refuses a rotation as `previous-secret-live` when the guarded update matched nothing but the client exists", async () => {
    const [client, db] = fakeStoreClient(() => [{ id: convertUuidToBytes(CLIENT_ID) }], { rowsWritten: () => 0 });
    expect([await createAuthClientStore(client).rotateSecret(CLIENT_ID, SECRET, 3_000), statementsOf(db).slice(1)]).toEqual([
      { ok: true, data: "previous-secret-live" },
      ["SELECT id FROM auth_clients WHERE id = ? LIMIT 1"],
    ]);
  });

  it("answers a rotation of an unknown client `not-found`, and of an id that is not a UUID without reading", async () => {
    const [client, db] = fakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    expect([await store.rotateSecret(CLIENT_ID, SECRET, 1), await store.rotateSecret("notes", SECRET, 1), db.calls.length]).toEqual([
      { ok: true, data: "not-found" },
      { ok: true, data: "not-found" },
      2,
    ]);
  });

  it("retires the previous slot, replaces the URI lists, and stamps or clears `disabled_at`", async () => {
    const [client, db] = fakeStoreClient(() => [], { rowsWritten: () => 1 });
    const store = createAuthClientStore(client);
    await store.retirePreviousSecret(CLIENT_ID, 3_000);
    await store.setUris(CLIENT_ID, { redirectUris: ["https://a.test/cb"], postLogoutUris: [] }, 3_000);
    await store.setDisabled(CLIENT_ID, true, 3_000);
    await store.setDisabled(CLIENT_ID, false, 4_000);
    expect([statementsOf(db), db.calls.map((call) => call.params.slice(0, -1))]).toEqual([
      [
        "UPDATE auth_clients SET previous_secret_hash = NULL, updated_at = ? WHERE id = ?",
        "UPDATE auth_clients SET redirect_uris = ?, post_logout_uris = ?, updated_at = ? WHERE id = ?",
        "UPDATE auth_clients SET disabled_at = ?, updated_at = ? WHERE id = ?",
        "UPDATE auth_clients SET disabled_at = ?, updated_at = ? WHERE id = ?",
      ],
      [[3_000], ['["https://a.test/cb"]', "[]", 3_000], [3_000, 3_000], [null, 4_000]],
    ]);
  });

  it("answers `false` for an unknown client, and for an id that is not a UUID without writing", async () => {
    const [client, db] = fakeStoreClient(() => [], { rowsWritten: () => 0 });
    const store = createAuthClientStore(client);
    expect([await store.setDisabled(CLIENT_ID, true, 1), await store.setDisabled("notes", true, 1), db.calls.length]).toEqual([
      { ok: true, data: false },
      { ok: true, data: false },
      1,
    ]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthClientStore(failingStoreClient()).rotateSecret(CLIENT_ID, SECRET, 1))).toEqual([
      "unavailable",
      "clients.rotateSecret",
    ]);
  });
});
