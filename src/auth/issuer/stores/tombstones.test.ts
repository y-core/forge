import { describe, expect, it } from "bun:test";

import { convertUuidToBytes } from "../../../storage/db/uuid";
import { createFakeFailingStoreClient, createFakeStoreClient, statementsOf, storeFailureOf } from "./store-client.fixture";
import { createAuthUserTombstoneStore } from "./tombstones";

const USER_ID = "01920000-0000-7000-8000-000000000002";

describe("createAuthUserTombstoneStore — listAfter", () => {
  it("reads tombstones past the cursor in feed order, at most a page", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    await createAuthUserTombstoneStore(client).listAfter(7);
    expect([statementsOf(db), db.calls[0]?.params]).toEqual([
      ["SELECT seq, user_id, deleted_at FROM auth_user_tombstones WHERE seq > ? ORDER BY seq LIMIT ?"],
      [7, 50],
    ]);
  });

  it("clamps the page size into the bindable range", async () => {
    const [client, db] = createFakeStoreClient(() => []);
    const store = createAuthUserTombstoneStore(client);
    await store.listAfter(0, -1);
    await store.listAfter(0, 10_000);
    expect(db.calls.map((call) => call.params[1])).toEqual([1, 200]);
  });

  it("maps each row onto the feed's seq, user id and deletion time", async () => {
    const [client] = createFakeStoreClient(() => [{ seq: 8, user_id: convertUuidToBytes(USER_ID), deleted_at: 1_000 }]);
    expect(await createAuthUserTombstoneStore(client).listAfter(7)).toEqual({ ok: true, data: [{ seq: 8, userId: USER_ID, deletedAt: 1_000 }] });
  });

  it("reports a row whose user id will not decode as `unavailable`, rather than throwing", async () => {
    const [client] = createFakeStoreClient(() => [{ seq: 8, user_id: new Uint8Array([1]), deleted_at: 1_000 }]);
    expect(storeFailureOf(await createAuthUserTombstoneStore(client).listAfter(7))).toEqual(["unavailable", "tombstones.listAfter"]);
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthUserTombstoneStore(createFakeFailingStoreClient()).listAfter(0))).toEqual([
      "unavailable",
      "tombstones.listAfter",
    ]);
  });
});

describe("createAuthUserTombstoneStore — oldestSeq", () => {
  it("reads the lowest seq the log still holds", async () => {
    const [client, db] = createFakeStoreClient(() => [{ oldest: 41 }]);
    expect([await createAuthUserTombstoneStore(client).oldestSeq(), statementsOf(db)]).toEqual([
      { ok: true, data: 41 },
      ["SELECT MIN(seq) AS oldest FROM auth_user_tombstones LIMIT 1"],
    ]);
  });

  it("answers 0 for an empty log", async () => {
    const [client] = createFakeStoreClient(() => [{ oldest: null }]);
    expect(await createAuthUserTombstoneStore(client).oldestSeq()).toEqual({ ok: true, data: 0 });
  });

  it("surfaces a D1 failure as one AuthStoreError naming the operation", async () => {
    expect(storeFailureOf(await createAuthUserTombstoneStore(createFakeFailingStoreClient()).oldestSeq())).toEqual([
      "unavailable",
      "tombstones.oldestSeq",
    ]);
  });
});
