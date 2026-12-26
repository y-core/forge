import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";

import { convertUuidToBytes, generateUuidv7 } from "../../../storage/db/uuid";
import { createAdminUserStore } from "../../stores/admin-users";
import { purgeAuthEphemera } from "../../stores/ephemera";
import { openAuthSqlite } from "../../stores/schema.fixture";
import type { AuthSqlite } from "../../stores/schema.fixture";
import type { AuthClientGrantStore, AuthClientInvitationStore } from "../types";
import { createAuthClientStore } from "./clients";
import { createAuthClientEventStore } from "./events";
import { createAuthClientGrantStore } from "./grants";
import {
  AUTH_CLIENT_INVITATION_TTL_MS,
  buildAuthInvitationRemoval,
  createAuthClientInvitationStore,
  purgeAuthClientInvitations,
} from "./invitations";
import { createFakeFailingStoreClient, createFakeStoreClient, storeFailureOf } from "./store-client.fixture";

const NOTES = "01920000-0000-7000-8000-000000000001";
const BOOKS = "01920000-0000-7000-8000-000000000002";
const AT = 1_000_000;
const EXPIRES_AT = AT + AUTH_CLIENT_INVITATION_TTL_MS;
const SYSTEM = { at: AT, adminId: null };

let sqlite: AuthSqlite;
let invitations: AuthClientInvitationStore;
let grants: AuthClientGrantStore;

beforeAll(async () => {
  sqlite = await openAuthSqlite({ issuer: true });
  invitations = createAuthClientInvitationStore(sqlite.client);
  grants = createAuthClientGrantStore(sqlite.client);
});

afterAll(() => sqlite.dispose());

beforeEach(async () => {
  await sqlite.d1.reset();
  for (const [id, slug] of [
    [NOTES, "notes"],
    [BOOKS, "books"],
  ] as const)
    await createAuthClientStore(sqlite.client).create(
      { id, slug, name: slug, redirectUris: [], postLogoutUris: [], secretHash: new Uint8Array(32), access: { policy: "invite" } },
      { at: 1, adminId: null },
    );
});

const write = (text: string, ...params: unknown[]) =>
  sqlite.d1.binding
    .prepare(text)
    .bind(...params)
    .run();

const emailOf = (userId: string) => `${userId}@example.test`;

async function verified(): Promise<string> {
  const userId = generateUuidv7();
  await sqlite.signUp(userId);
  await write("UPDATE auth_users SET email_verified_at = 1 WHERE id = ?", convertUuidToBytes(userId));
  return userId;
}

async function rolesAt(at: number, clientId = NOTES): Promise<unknown> {
  const listed = await invitations.listByClient(clientId, at);
  return listed.ok ? listed.data.map((invitation) => [invitation.email, invitation.role]) : listed.error;
}

async function claimedRole(userId: string, at = AT + 1, clientId = NOTES): Promise<unknown> {
  const claimed = await grants.claimInvitation({ userId, clientId }, at);
  return claimed.ok ? (claimed.data?.role ?? null) : claimed.error;
}

async function eventsOf(clientId = NOTES) {
  const listed = await createAuthClientEventStore(sqlite.client).listByClient(clientId);
  if (!listed.ok) throw listed.error;
  return listed.data.filter((event) => event.action !== "client-created");
}

const actionsOf = async (clientId = NOTES) => (await eventsOf(clientId)).map((event) => event.action).reverse();

describe("createAuthClientInvitationStore — invite", () => {
  it("holds the address as an account's would be held, for thirty days, naming who invited it", async () => {
    const adminId = generateUuidv7();
    await sqlite.signUpAdmin(adminId);
    const invited = await invitations.invite({ clientId: NOTES, email: " Grace@Example.TEST " }, "editor", { at: AT, adminId });
    expect([invited, await invitations.listByClient(NOTES, AT)]).toEqual([
      { ok: true, data: "written" },
      {
        ok: true,
        data: [
          {
            id: expect.any(String),
            clientId: NOTES,
            email: "grace@example.test",
            role: "editor",
            adminId,
            createdAt: AT,
            expiresAt: AT + 2_592_000_000,
          },
        ],
      },
    ]);
  });

  it("changes nothing when repeated while live, replaces it in another role, and replaces it once expired", async () => {
    const invitee = { clientId: NOTES, email: "grace@example.test" };
    const held = async () => (await sqlite.d1.binding.prepare("SELECT * FROM auth_client_invitations").all()).results;
    await invitations.invite(invitee, "editor", SYSTEM);
    const first = await held();
    expect(await invitations.invite(invitee, "editor", { at: EXPIRES_AT - 1, adminId: null })).toEqual({ ok: true, data: "written" });
    expect([await held(), await actionsOf()]).toEqual([first, ["invitation-added"]]);

    await invitations.invite(invitee, "viewer", { at: AT + 1, adminId: null });
    expect([await rolesAt(AT + 1), await actionsOf()]).toEqual([[["grace@example.test", "viewer"]], ["invitation-added", "invitation-added"]]);

    const renewedAt = EXPIRES_AT + 1;
    await invitations.invite(invitee, "viewer", { at: renewedAt, adminId: null });
    expect([(await held()).length, await rolesAt(renewedAt), (await actionsOf()).length]).toEqual([1, [["grace@example.test", "viewer"]], 3]);
  });

  it("refuses a role the app does not list, writing nothing", async () => {
    await createAuthClientStore(sqlite.client).setRoles(NOTES, ["reader"], SYSTEM);
    expect(await invitations.invite({ clientId: NOTES, email: "grace@example.test" }, "editor", SYSTEM)).toEqual({
      ok: true,
      data: "role-unlisted",
    });
    expect([await rolesAt(AT), await actionsOf()]).toEqual([[], ["client-roles-changed"]]);
  });

  it.each([generateUuidv7(), "notes"])("fails as `reference` for %s, which names no app", async (clientId) => {
    const outcome = await invitations.invite({ clientId, email: "grace@example.test" }, "editor", SYSTEM);
    expect(storeFailureOf(outcome)).toEqual(["reference", "clientInvitations.invite"]);
  });
});

describe("createAuthClientInvitationStore — listByClient and cancel", () => {
  it("lists one app's live invitations newest first, paged on the last one shown", async () => {
    for (const name of ["ada", "grace", "edsger"]) await invitations.invite({ clientId: NOTES, email: `${name}@example.test` }, "editor", SYSTEM);
    await invitations.invite({ clientId: BOOKS, email: "ada@example.test" }, "reader", SYSTEM);
    const first = await invitations.listByClient(NOTES, AT, { limit: 2 });
    const after = first.ok ? first.data.at(-1)?.id : undefined;
    const second = await invitations.listByClient(NOTES, AT, { limit: 2, after: after ?? "" });
    expect([first, second].map((page) => page.ok && page.data.map((invitation) => invitation.email))).toEqual([
      ["edsger@example.test", "grace@example.test"],
      ["ada@example.test"],
    ]);
    expect([await rolesAt(EXPIRES_AT - 1).then((held) => (held as unknown[]).length), await rolesAt(EXPIRES_AT)]).toEqual([3, []]);
  });

  it("asks nothing where the app or the cursor is no UUID", async () => {
    const [client, db] = createFakeStoreClient();
    const store = createAuthClientInvitationStore(client);
    const answers = [await store.listByClient("notes", AT), await store.listByClient(NOTES, AT, { after: "x" })];
    const canceled = [await store.cancel({ clientId: "notes", id: NOTES }, SYSTEM), await store.cancel({ clientId: NOTES, id: "x" }, SYSTEM)];
    expect([answers, canceled, db.calls.length]).toEqual([
      [
        { ok: true, data: [] },
        { ok: true, data: [] },
      ],
      [
        { ok: true, data: false },
        { ok: true, data: false },
      ],
      0,
    ]);
  });

  it("cancels an invitation once, only for the app holding it and only while live, leaving nothing to claim", async () => {
    const userId = await verified();
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
    const listed = await invitations.listByClient(NOTES, AT);
    const id = (listed.ok && listed.data[0]?.id) || "";
    const answers = [
      await invitations.cancel({ clientId: BOOKS, id }, SYSTEM),
      await invitations.cancel({ clientId: NOTES, id }, { at: EXPIRES_AT, adminId: null }),
      await invitations.cancel({ clientId: NOTES, id }, SYSTEM),
      await invitations.cancel({ clientId: NOTES, id }, SYSTEM),
    ];
    expect([answers.map((answer) => answer.ok && answer.data), await claimedRole(userId), await actionsOf(), await actionsOf(BOOKS)]).toEqual([
      [false, false, true, false],
      null,
      ["invitation-added", "invitation-canceled"],
      [],
    ]);
  });

  it("reports a lost connection as `unavailable`, naming the operation", async () => {
    const store = createAuthClientInvitationStore(createFakeFailingStoreClient());
    expect([
      storeFailureOf(await store.invite({ clientId: NOTES, email: "a@example.test" }, "editor", SYSTEM)),
      storeFailureOf(await store.listByClient(NOTES, AT)),
      storeFailureOf(await store.cancel({ clientId: NOTES, id: NOTES }, SYSTEM)),
    ]).toEqual([
      ["unavailable", "clientInvitations.invite"],
      ["unavailable", "clientInvitations.listByClient"],
      ["unavailable", "clientInvitations.cancel"],
    ]);
  });
});

describe("AuthClientGrantStore.claimInvitation", () => {
  it("grants the invited role once, recording the claim with the account and no administrator", async () => {
    const adminId = generateUuidv7();
    await sqlite.signUpAdmin(adminId);
    const userId = await verified();
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", { at: AT, adminId });
    const claimed = await grants.claimInvitation({ userId, clientId: NOTES }, AT + 1);
    expect(claimed).toEqual({ ok: true, data: { userId, clientId: NOTES, role: "editor", createdAt: AT + 1, updatedAt: AT + 1 } });
    expect([await claimedRole(userId, AT + 2), await rolesAt(AT)]).toEqual(["editor", []]);
    expect((await eventsOf()).map((event) => [event.action, event.userId, event.adminId])).toEqual([
      ["invitation-claimed", userId, null],
      ["invitation-added", null, adminId],
    ]);
  });

  it("claims until the invitation expires and not from then on", async () => {
    const [inside, late] = [await verified(), await verified()];
    for (const userId of [inside, late]) await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
    expect([await claimedRole(inside, EXPIRES_AT - 1), await claimedRole(late, EXPIRES_AT)]).toEqual(["editor", null]);
  });

  it.each<{ name: string; prepare: (userId: string) => Promise<unknown> }>([
    { name: "another address", prepare: () => invitations.invite({ clientId: NOTES, email: "other@example.test" }, "editor", SYSTEM) },
    { name: "another app", prepare: (userId) => invitations.invite({ clientId: BOOKS, email: emailOf(userId) }, "editor", SYSTEM) },
    {
      name: "an address the account has not verified",
      prepare: async (userId) => {
        await write("UPDATE auth_users SET email_verified_at = NULL WHERE id = ?", convertUuidToBytes(userId));
        await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
      },
    },
    {
      name: "an address the account has since left",
      prepare: async (userId) => {
        await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
        await write("UPDATE auth_users SET email = 'new@example.test', email_key = 'new@example.test' WHERE id = ?", convertUuidToBytes(userId));
      },
    },
    {
      name: "a disabled app",
      prepare: async (userId) => {
        await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
        await createAuthClientStore(sqlite.client).setDisabled(NOTES, true, SYSTEM);
      },
    },
  ])("claims nothing through an invitation to $name, and leaves it pending", async ({ prepare }) => {
    const userId = await verified();
    await prepare(userId);
    const before = [await rolesAt(AT), await rolesAt(AT, BOOKS), await eventsOf()];
    expect(await claimedRole(userId)).toBeNull();
    expect([await rolesAt(AT), await rolesAt(AT, BOOKS), await eventsOf()]).toEqual(before);
    expect((before[0] as unknown[]).length + (before[1] as unknown[]).length).toBe(1);
  });

  it("leaves one grant and one record of it when two sign-ins claim at once", async () => {
    const userId = await verified();
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
    expect(await Promise.all([claimedRole(userId), claimedRole(userId)])).toEqual(["editor", "editor"]);
    expect(await actionsOf()).toEqual(["invitation-added", "invitation-claimed"]);
  });

  it("keeps the role of a grant already held", async () => {
    const userId = await verified();
    await grants.put({ userId, clientId: NOTES }, "reader", SYSTEM);
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "admin", SYSTEM);
    expect([await claimedRole(userId), await actionsOf()]).toEqual(["reader", ["grant-added", "invitation-added"]]);
  });

  it("answers nothing for an id that is no UUID", async () => {
    expect([await claimedRole("ada"), await claimedRole(generateUuidv7(), AT, "notes")]).toEqual([null, null]);
  });
});

describe("a grant given or revoked directly", () => {
  it("takes the invitation with it, so an account invited, granted and revoked stays out", async () => {
    const userId = await verified();
    const member = { userId, clientId: NOTES };
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
    await grants.put(member, "reader", SYSTEM);
    expect(await rolesAt(AT)).toEqual([]);
    await grants.revoke(member, SYSTEM);
    expect([await claimedRole(userId), await actionsOf()]).toEqual([
      null,
      ["invitation-added", "grant-added", "invitation-canceled", "grant-revoked"],
    ]);
  });

  it("drops an invitation made after the grant when it is revoked, and spares other addresses and apps", async () => {
    const userId = await verified();
    const member = { userId, clientId: NOTES };
    await grants.put(member, "reader", SYSTEM);
    for (const [clientId, email] of [
      [NOTES, emailOf(userId)],
      [NOTES, "other@example.test"],
      [BOOKS, emailOf(userId)],
    ] as const)
      await invitations.invite({ clientId, email }, "editor", SYSTEM);
    await grants.revoke(member, SYSTEM);
    expect([await claimedRole(userId), await rolesAt(AT), await rolesAt(AT, BOOKS)]).toEqual([
      null,
      [["other@example.test", "editor"]],
      [[emailOf(userId), "editor"]],
    ]);
  });

  it("keeps the invitation where the role was refused", async () => {
    const userId = await verified();
    await createAuthClientStore(sqlite.client).setRoles(NOTES, ["editor"], SYSTEM);
    await invitations.invite({ clientId: NOTES, email: emailOf(userId) }, "editor", SYSTEM);
    expect(await grants.put({ userId, clientId: NOTES }, "admin", SYSTEM)).toEqual({ ok: true, data: "role-unlisted" });
    expect(await rolesAt(AT)).toEqual([[emailOf(userId), "editor"]]);
  });
});

describe("access given to an account whose address is unverified", () => {
  const member = async () => {
    const userId = generateUuidv7();
    await sqlite.signUp(userId);
    return { userId, clientId: NOTES };
  };

  it("outlives the account: purged and signed up again, the person is admitted in the same role", async () => {
    const first = await member();
    const emailKey = emailOf(first.userId);
    expect(await grants.put(first, "editor", SYSTEM)).toEqual({ ok: true, data: "invited" });
    await purgeAuthEphemera(sqlite.client, AT + 3_600_000, { unverifiedUserTtlMs: 3_600_000 });
    expect((await sqlite.d1.binding.prepare("SELECT id FROM auth_users").all()).results).toEqual([]);

    const again = await member();
    await write("UPDATE auth_users SET email = ?, email_key = ? WHERE id = ?", emailKey, emailKey, convertUuidToBytes(again.userId));
    expect(await claimedRole(again.userId)).toBeNull();
    await sqlite.verify(again.userId);
    expect([await claimedRole(again.userId), await actionsOf()]).toEqual(["editor", ["invitation-added", "invitation-claimed"]]);
  });

  it("turns a grant already held into an invitation in the new role, ending the sessions it admitted", async () => {
    const held = await member();
    const key = convertUuidToBytes(held.userId);
    await sqlite.verify(held.userId);
    await grants.put(held, "reader", SYSTEM);
    await write("UPDATE auth_users SET email_verified_at = NULL WHERE id = ?", key);
    const [parent, app] = [convertUuidToBytes(NOTES), convertUuidToBytes(BOOKS)];
    await write(
      "INSERT INTO auth_sessions (id, token_hash, user_id, signed_in_at, last_seen_at, expires_at) VALUES (?, ?, ?, 1, 1, 9)",
      parent,
      new Uint8Array(32),
      key,
    );
    await write(
      "INSERT INTO auth_client_sessions (id, token_hash, client_id, parent_id, signed_in_at, last_seen_at) VALUES (?, ?, ?, ?, 1, 1)",
      app,
      new Uint8Array(32),
      convertUuidToBytes(NOTES),
      parent,
    );
    expect(await grants.put(held, "editor", SYSTEM)).toEqual({ ok: true, data: "invited" });
    expect([
      await grants.find(held),
      await rolesAt(AT),
      await actionsOf(),
      (await sqlite.d1.binding.prepare("SELECT id FROM auth_client_sessions").all()).results,
    ]).toEqual([{ ok: true, data: null }, [[emailOf(held.userId), "editor"]], ["grant-added", "invitation-added", "grant-revoked"], []]);
  });

  it("changes nothing where the app does not list the role", async () => {
    await createAuthClientStore(sqlite.client).setRoles(NOTES, ["reader"], SYSTEM);
    expect([await grants.put(await member(), "editor", SYSTEM), await rolesAt(AT)]).toEqual([{ ok: true, data: "role-unlisted" }, []]);
  });
});

describe("a role an invitation holds", () => {
  it("stays in the app's list until the invitation expires", async () => {
    const clients = createAuthClientStore(sqlite.client);
    await invitations.invite({ clientId: NOTES, email: "grace@example.test" }, "editor", SYSTEM);
    expect([
      await clients.setRoles(NOTES, ["reader"], { at: EXPIRES_AT - 1, adminId: null }),
      await clients.setRoles(NOTES, ["reader"], { at: EXPIRES_AT, adminId: null }),
    ]).toEqual([
      { ok: true, data: { status: "roles-in-use", inUse: ["editor"] } },
      { ok: true, data: { status: "written" } },
    ]);
  });
});

describe("the record of an invitation", () => {
  it("holds the address in no event, whichever write made it", async () => {
    const userId = await verified();
    const invite = (role: string) => invitations.invite({ clientId: NOTES, email: emailOf(userId) }, role, SYSTEM);
    await invite("editor");
    const listed = await invitations.listByClient(NOTES, AT);
    await invitations.cancel({ clientId: NOTES, id: (listed.ok && listed.data[0]?.id) || "" }, SYSTEM);
    await invite("viewer");
    await claimedRole(userId);
    const { results } = await sqlite.d1.binding.prepare("SELECT * FROM auth_client_events").all<Record<string, unknown>>();
    const texts = results.flatMap((row) => Object.values(row)).filter((value) => typeof value === "string");
    expect(texts.sort()).toEqual([
      "client-created",
      "client-created",
      "invitation-added",
      "invitation-added",
      "invitation-canceled",
      "invitation-claimed",
    ]);
  });
});

describe("purgeAuthClientInvitations", () => {
  it("deletes what expired at or before the moment given, keeps the rest, and reports the purge", async () => {
    await invitations.invite({ clientId: NOTES, email: "ada@example.test" }, "editor", SYSTEM);
    await invitations.invite({ clientId: NOTES, email: "grace@example.test" }, "editor", { at: AT + 1, adminId: null });
    expect(await purgeAuthClientInvitations(sqlite.client, EXPIRES_AT)).toEqual({ ok: true, data: { deleted: 1, complete: true } });
    expect(await rolesAt(AT)).toEqual([["grace@example.test", "editor"]]);
  });

  it("surfaces a D1 failure as a `clientInvitations.purge` AuthStoreError", async () => {
    expect(storeFailureOf(await purgeAuthClientInvitations(createFakeFailingStoreClient(), AT))).toEqual([
      "unavailable",
      "clientInvitations.purge",
    ]);
  });
});

describe("buildAuthInvitationRemoval", () => {
  const removeBy = (adminId: string, id: string) =>
    createAdminUserStore(sqlite.client).remove({ id, adminId, alongside: buildAuthInvitationRemoval });

  async function administrator(): Promise<string> {
    const adminId = generateUuidv7();
    await sqlite.signUpAdmin(adminId);
    return adminId;
  }

  async function invitedTwice(userId: string): Promise<void> {
    for (const clientId of [NOTES, BOOKS]) await invitations.invite({ clientId, email: emailOf(userId) }, "editor", SYSTEM);
    await invitations.invite({ clientId: NOTES, email: "other@example.test" }, "viewer", SYSTEM);
  }

  it("deletes a removed account's invitations to every app and nobody else's, so signing up again at the address claims nothing", async () => {
    const [adminId, userId] = [await administrator(), await verified()];
    await invitedTwice(userId);
    expect(await removeBy(adminId, userId)).toEqual({ ok: true, data: "changed" });
    const again = generateUuidv7();
    await sqlite.signUp(again);
    await write("UPDATE auth_users SET email_key = ?, email_verified_at = 1 WHERE id = ?", emailOf(userId), convertUuidToBytes(again));
    expect([await rolesAt(AT + 1), await rolesAt(AT + 1, BOOKS), await claimedRole(again)]).toEqual([[["other@example.test", "viewer"]], [], null]);
  });

  it("leaves the invitations to an address the removed account never verified", async () => {
    const [adminId, userId] = [await administrator(), generateUuidv7()];
    await sqlite.signUp(userId);
    await invitedTwice(userId);
    expect(await removeBy(adminId, userId)).toEqual({ ok: true, data: "changed" });
    expect(await rolesAt(AT + 1, BOOKS)).toEqual([[emailOf(userId), "editor"]]);
  });

  it("leaves the invitations to the address of an unverified account the purge deletes", async () => {
    const userId = generateUuidv7();
    await sqlite.signUp(userId);
    await invitedTwice(userId);
    const purged = await purgeAuthEphemera(sqlite.client, Date.now() + 365 * 24 * 60 * 60 * 1000);
    const left = await sqlite.d1.binding.prepare("SELECT id FROM auth_users").all();
    expect([purged.ok, left.results, await rolesAt(AT + 1, BOOKS)]).toEqual([true, [], [[emailOf(userId), "editor"]]]);
  });

  it("deletes no invitation where the removal is refused, for the last administrator or by someone who is not one", async () => {
    const [adminId, userId] = [await administrator(), await verified()];
    await write("UPDATE auth_users SET email_verified_at = 1 WHERE id = ?", convertUuidToBytes(adminId));
    for (const id of [adminId, userId]) await invitations.invite({ clientId: BOOKS, email: emailOf(id) }, "editor", SYSTEM);
    expect([await removeBy(adminId, adminId), await removeBy(userId, userId)]).toEqual([
      { ok: true, data: "last-admin-delete" },
      { ok: true, data: "actor-not-admin" },
    ]);
    expect(await rolesAt(AT + 1, BOOKS)).toHaveLength(2);
  });
});
