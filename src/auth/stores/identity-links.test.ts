import { describe, expect, it } from "bun:test";

import { createD1Client } from "../../storage/db/client";
import type { D1Client } from "../../storage/db/types";
import { convertUuidToBytes, generateUuidv7 } from "../../storage/db/uuid";
import { nullLogger } from "../../testing/context";
import { createFakeD1 } from "../../testing/fakes";
import { createIdentityLinkStore } from "./identity-links";

const fixedUserId = generateUuidv7();
const otherId = generateUuidv7();

type FakeDb = ReturnType<typeof createFakeD1>;

function clientOf(rows: (sql: string, params: unknown[]) => unknown[] = () => []): [D1Client, FakeDb] {
  const db = createFakeD1(rows);
  return [createD1Client(db, { logger: nullLogger }), db];
}

describe("createIdentityLinkStore", () => {
  it("finds a link by provider and subject together", async () => {
    const [client, db] = clientOf(() => []);
    expect(await createIdentityLinkStore(client).find("github", "42")).toEqual({ ok: true, data: null });
    expect(db.calls[0]?.params).toEqual(["github", "42"]);
  });

  it("returns the link it wrote", async () => {
    const [client] = clientOf();
    const linked = await createIdentityLinkStore(client).link({ userId: fixedUserId, provider: "github", subject: "42" }, 3_000);
    expect(linked.ok && linked.data).toEqual({
      id: linked.ok ? linked.data.id : "",
      userId: fixedUserId,
      provider: "github",
      subject: "42",
      createdAt: 3_000,
      updatedAt: 3_000,
    });
  });

  it("scopes the delete to the owner, so a stranger's link id unlinks nothing", async () => {
    const [client, db] = clientOf(() => []);
    await createIdentityLinkStore(client).unlink(otherId, fixedUserId);
    expect(db.calls[0]?.sql.replace(/\s+/g, " ")).toBe("DELETE FROM auth_identity_links WHERE id = ? AND user_id = ?");
    expect(db.calls[0]?.params).toEqual([convertUuidToBytes(otherId), convertUuidToBytes(fixedUserId)]);
  });
});
